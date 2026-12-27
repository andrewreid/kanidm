//! In-process service experiment, not a network transport or public endpoint.
//! Configured handles and their opaque process nonces model an authenticated
//! peer directory. Production needs reviewed channel authentication and fencing.
use super::super::super::bound::BoundTokenError;
use super::*;

const MAX_PEERS: usize = 4;

#[derive(Clone, Copy)]
struct Peer<'a> {
    host: Uuid,
    server: Option<&'a IdmServer>,
    process: &'a ProofReservations,
}

async fn peer<'a>(server: &'a IdmServer, process: &'a ProofReservations, ct: Duration) -> Peer<'a> {
    Peer {
        host: server
            .proxy_write(ct)
            .await
            .unwrap()
            .qs_write
            .get_server_uuid(),
        server: Some(server),
        process,
    }
}

#[derive(Debug)]
enum Failure {
    Token(BoundTokenError),
    Challenge {
        error: &'static str,
        header: (&'static str, String),
    },
    // Dispatch has happened. Neither the ingress nor client fixture retries it.
    Ambiguous,
}

impl From<Oauth2Error> for Failure {
    fn from(error: Oauth2Error) -> Self {
        Self::Token(error.into())
    }
}

fn challenge(process: &ProofReservations) -> Failure {
    Failure::Challenge {
        error: "use_dpop_nonce",
        header: ("DPoP-Nonce", process.nonce().to_string()),
    }
}

fn invalid_proof() -> Failure {
    Failure::Token(BoundTokenError::InvalidDpopProof)
}

fn directory<'a>(peers: &'a [Peer<'a>], host: Uuid) -> Result<Option<Peer<'a>>, Failure> {
    // Bounded work, no arbitrary destinations, and no ambiguous configured ID
    // or process nonce. None is confirmed absence from this fixture directory.
    if peers.len() > MAX_PEERS
        || peers.iter().any(|peer| peer.host != peer.process.host())
        || peers.iter().enumerate().any(|(i, p)| {
            peers[..i]
                .iter()
                .any(|other| other.host == p.host || other.process.nonce() == p.process.nonce())
        })
    {
        return Err(Oauth2Error::TemporarilyUnavailable.into());
    }
    Ok(peers.iter().find(|p| p.host == host).copied())
}

fn usable_ingress(ingress: Peer<'_>, peers: &[Peer<'_>]) -> Result<(), Failure> {
    let listed = directory(peers, ingress.host)?.ok_or(Oauth2Error::TemporarilyUnavailable)?;
    if listed.server.is_none()
        || ingress.server.is_none()
        || listed.process.nonce() != ingress.process.nonce()
    {
        return Err(Oauth2Error::TemporarilyUnavailable.into());
    }
    Ok(())
}

// Owned request and raw HTTP field values, never a decoded proof or live DB
// snapshot. Not Clone: a plan authorises one dispatch, never a retry loop.
struct Delivery {
    request: AccessTokenRequest,
    auth: ClientAuthInfo,
    headers: Vec<(String, String)>,
    issuer: Uuid,
    process_nonce: String,
    code: bool,
}

impl Delivery {
    async fn prepare(
        ingress: Peer<'_>,
        peers: &[Peer<'_>],
        client_id: &str,
        grant_type: GrantTypeReq,
        headers: &[(&str, &str)],
        ct: Duration,
    ) -> Result<Self, Failure> {
        usable_ingress(ingress, peers)?;
        let request = AccessTokenRequest {
            grant_type,
            client_post_auth: (client_id, None).into(),
        };
        let auth = ClientAuthInfo::none();
        let credentials = get_client_auth(&auth, &request.client_post_auth)?;
        let mut tx = ingress
            .server
            .ok_or(Oauth2Error::TemporarilyUnavailable)?
            .proxy_read()
            .await
            .map_err(Oauth2Error::ServerError)?;
        let (client, rs) =
            Client::for_token(&mut tx.qs_read, &tx.oauth2rs.inner, &auth, &credentials, ct)?;
        // A locally denied, revoked or unknown grant cannot use routing as an
        // escape hatch. Unknown state is not evidence of transient failure.
        let (route, live, token) = client.check_grant(&mut tx, &rs, &request.grant_type, ct)?;
        let binding = live.grant.binding.ok_or(Oauth2Error::InvalidGrant)?;
        if token.binding() != Some(binding) || binding.deadline <= ct.as_secs() {
            return Err(Oauth2Error::InvalidGrant.into());
        }
        let code = matches!(token, TokenProof::Code(_));
        match &token {
            TokenProof::Code(_) if !live.grant.pending => {
                return Err(Oauth2Error::InvalidGrant.into())
            }
            TokenProof::Refresh(token, scope) => {
                if binding.jkt.is_none()
                    || token.exp != binding.deadline as i64
                    || live.session.state.expires().map(|t| t.unix_timestamp()) != Some(token.exp)
                    || live.session.issued_at.unix_timestamp() != token.iat
                    || token.scopes != live.grant.scopes
                {
                    return Err(Oauth2Error::InvalidGrant.into());
                }
                if scope.is_some_and(|scope| !scope.is_subset(&token.scopes)) {
                    return Err(Oauth2Error::InvalidScope.into());
                }
            }
            _ => {}
        }
        let endpoint = rs.token_endpoint.clone();
        drop(tx); // No transaction or reservation mutex crosses a roundtrip.
        let proofs: Vec<_> = headers
            .iter()
            .filter(|(name, _)| name.eq_ignore_ascii_case("dpop"))
            .map(|(_, value)| *value)
            .collect();
        let issuer = if code {
            directory(peers, route.writer)?.ok_or(Oauth2Error::InvalidGrant)?
        } else {
            // Verify signature, method, public URI, freshness and nonce before
            // trusting a routing match. Never read an unverified nonce claim.
            match dpop::verify(&proofs, &endpoint, ct, Some(ingress.process.nonce())) {
                Ok(proof) => {
                    if binding.jkt != Some(proof.jkt) {
                        return Err(invalid_proof());
                    }
                    ingress
                }
                Err(dpop::InvalidProof::Invalid) => return Err(invalid_proof()),
                Err(dpop::InvalidProof::Nonce) => {
                    let mut matching = None;
                    for candidate in peers {
                        if let Ok(proof) =
                            dpop::verify(&proofs, &endpoint, ct, Some(candidate.process.nonce()))
                        {
                            if binding.jkt != Some(proof.jkt) {
                                return Err(invalid_proof());
                            }
                            matching = Some(*candidate);
                            break;
                        }
                    }
                    matching.ok_or_else(|| challenge(ingress.process))?
                }
            }
        };
        // Code routing comes only from the verified grant. The approving
        // writer must revalidate and issue its own challenge, not ingress.
        if code {
            match dpop::verify(&proofs, &endpoint, ct, Some(issuer.process.nonce())) {
                Ok(proof) if binding.jkt.is_none_or(|jkt| jkt == proof.jkt) => {}
                Ok(_) | Err(dpop::InvalidProof::Invalid) => return Err(invalid_proof()),
                Err(dpop::InvalidProof::Nonce) => {}
            }
        }
        Ok(Self {
            request,
            auth,
            headers: headers
                .iter()
                .map(|(name, value)| (name.to_string(), value.to_string()))
                .collect(),
            issuer: issuer.host,
            process_nonce: issuer.process.nonce().to_string(),
            code,
        })
    }

    async fn dispatch(
        self,
        ingress: Peer<'_>,
        peers: &[Peer<'_>],
        ct: Duration,
        lose_response: bool,
    ) -> Result<AccessTokenResponse, Failure> {
        usable_ingress(ingress, peers)?;
        let target = directory(peers, self.issuer)?;
        let target = target.filter(|target| {
            target.server.is_some() && target.process.nonce() == self.process_nonce
        });
        let Some(target) = target else {
            // Only a confirmed failure BEFORE dispatch permits a new local
            // challenge. An unfinished code never elects a replacement owner.
            return Err(if self.code {
                Oauth2Error::InvalidGrant.into()
            } else if self.process_nonce == ingress.process.nonce() {
                // Reoffering the same unusable local nonce cannot make progress.
                Oauth2Error::TemporarilyUnavailable.into()
            } else {
                challenge(ingress.process)
            });
        };
        let proofs: Vec<_> = self
            .headers
            .iter()
            .filter(|(name, _)| name.eq_ignore_ascii_case("dpop"))
            .map(|(_, value)| value.as_str())
            .collect();
        let mut tx = target
            .server
            .unwrap()
            .proxy_write(ct)
            .await
            .map_err(Oauth2Error::ServerError)?;
        // The receiver independently checks its host, live grant, caller,
        // scopes, key and raw proof. It cannot forward again.
        let result = tx.check_oauth2_bound_token_response(
            &self.auth,
            &self.request,
            &proofs,
            target.process,
            ct,
        );
        if matches!(
            result,
            Ok(_) | Err(BoundTokenError::OAuth2(Oauth2Error::InvalidGrant))
        ) {
            tx.commit().map_err(Oauth2Error::ServerError)?;
        } else {
            drop(tx);
        }
        if lose_response {
            return Err(Failure::Ambiguous);
        }
        result.map_err(|error| match error {
            BoundTokenError::UseDpopNonce(nonce) => Failure::Challenge {
                error: "use_dpop_nonce",
                header: ("DPoP-Nonce", nonce),
            },
            other => Failure::Token(other),
        })
    }
}

fn nonce(error: Failure) -> String {
    match error {
        Failure::Challenge {
            error: "use_dpop_nonce",
            header: ("DPoP-Nonce", nonce),
        } => nonce,
        other => panic!("expected nonce challenge, got {other:?}"),
    }
}

pub(in crate::idm::oauth2::dynamic::tests) async fn bound_code(
    server: &IdmServer,
    logins: &Logins,
    client: &str,
    pkce: &PkceS256Secret,
    ct: Duration,
) -> String {
    let ident = ident(server, &logins.sam, ct).await;
    let mut tx = server.proxy_read().await.unwrap();
    let consent = consent_token(tx.check_oauth2_bound_authorisation(
        &ident,
        &authorisation(client, "read", pkce),
        &[],
        ct,
    ));
    drop(tx);
    permit(server, &logins.sam, &consent, ct).await.unwrap()
}

#[qs_pair_test(oauth2_dcr_test_fixture = true)]
async fn service_routes_nonce_retries_once_across_replicas(
    server_a: &QueryServer,
    server_b: &QueryServer,
) {
    let ct = duration_from_epoch_now();
    let (a, b, logins) = replicas(server_a, server_b, ct).await;
    let owner = deciding(&a, ct).await;
    let replica = deciding(&b, ct).await;
    let pa = peer(&a, &owner, ct).await;
    let pb = peer(&b, &replica, ct).await;
    let peers = [pa, pb];
    enable(&a, &logins, SERVICE, [SAM], ct).await;
    let client = register(&a, ct).await;
    replicate(&a, &b, ct).await;
    let pkce = PkceS256Secret::default();
    let code = bound_code(&a, &logins, &client, &pkce, ct).await;
    // B has policy and registration keys but has not received this grant.
    assert!(matches!(
        Delivery::prepare(pb, &peers, &client, code_grant(&code, &pkce), &[], ct).await,
        Err(Failure::Token(BoundTokenError::OAuth2(
            Oauth2Error::InvalidGrant
        )))
    ));
    replicate(&a, &b, ct).await;
    let endpoint = a
        .proxy_read()
        .await
        .unwrap()
        .oauth2rs
        .inner
        .rs_from_uuid(&SERVICE)
        .unwrap()
        .token_endpoint
        .clone();
    let key = dpop::TestKey::new();
    let exchange = || code_grant(&code, &pkce);
    let grant = list(
        &b,
        &logins.admin,
        Some(registration_of(&client)),
        false,
        None,
        2,
        ct,
    )
    .await
    .grants[0]
        .grant;
    let pending = stored_session(&a, grant).await;

    for headers in [
        vec![],
        vec![("DPoP", "bad")],
        vec![("DPoP", "bad"), ("dpop", "bad")],
    ] {
        assert!(matches!(
            Delivery::prepare(pb, &peers, &client, exchange(), &headers, ct).await,
            Err(Failure::Token(BoundTokenError::InvalidDpopProof))
        ));
    }
    let initial = key.proof(&endpoint, ct, "exchange", None);
    let received_nonce = nonce(
        Delivery::prepare(pb, &peers, &client, exchange(), &[("DPoP", &initial)], ct)
            .await
            .unwrap()
            .dispatch(pb, &peers, ct, false)
            .await
            .err()
            .unwrap(),
    );
    assert_eq!(received_nonce, owner.nonce()); // B relays A's challenge.
    assert_eq!(stored_session(&a, grant).await, pending);
    assert_eq!(stored_session(&b, grant).await, pending);
    let proof = key.proof(&endpoint, ct, "exchange", Some(&received_nonce));
    let unavailable = [Peer { server: None, ..pa }, pb];
    let stopped = Delivery::prepare(pb, &peers, &client, exchange(), &[("DPoP", &proof)], ct)
        .await
        .unwrap();
    assert!(matches!(
        stopped.dispatch(pb, &unavailable, ct, false).await,
        Err(Failure::Token(BoundTokenError::OAuth2(
            Oauth2Error::InvalidGrant
        )))
    ));
    assert_eq!(stored_session(&a, grant).await, pending);
    assert_eq!(stored_session(&b, grant).await, pending);
    let plan = Delivery::prepare(pb, &peers, &client, exchange(), &[("dPoP", &proof)], ct)
        .await
        .unwrap();
    assert_eq!(plan.issuer, pa.host);
    // Preparing a route leaves neither replica's transaction open.
    drop(
        tokio::time::timeout(Duration::from_secs(1), a.proxy_write(ct))
            .await
            .unwrap()
            .unwrap(),
    );
    drop(
        tokio::time::timeout(Duration::from_secs(1), b.proxy_write(ct))
            .await
            .unwrap()
            .unwrap(),
    );
    let tokens = plan.dispatch(pb, &peers, ct, false).await.unwrap();
    let active = stored_session(&a, grant).await;
    assert!(!active.dynamic.as_ref().unwrap().pending);
    assert_eq!(stored_session(&b, grant).await, pending);
    assert!(matches!(
        Delivery::prepare(
            pb,
            &peers,
            &client,
            refresh_request(&tokens),
            &[("DPoP", &proof)],
            ct
        )
        .await,
        Err(Failure::Token(BoundTokenError::OAuth2(
            Oauth2Error::InvalidGrant
        )))
    ));
    replicate(&a, &b, ct).await;

    let untrusted = key.proof(&endpoint, ct, "routing-validation", Some(owner.nonce()));
    let malformed = format!("{untrusted}x");
    let wrong_key = dpop::TestKey::new().proof(&endpoint, ct, "wrong-key", Some(owner.nonce()));
    let wrong_uri = key.proof(
        &Url::parse("https://attacker.invalid/token").unwrap(),
        ct,
        "wrong-uri",
        Some(owner.nonce()),
    );
    for headers in [
        vec![("DPoP", malformed.as_str())],
        vec![("DPoP", wrong_key.as_str())],
        vec![("DPoP", wrong_uri.as_str())],
        vec![("DPoP", untrusted.as_str()), ("dpop", untrusted.as_str())],
    ] {
        assert!(matches!(
            Delivery::prepare(pb, &peers, &client, refresh_request(&tokens), &headers, ct).await,
            Err(Failure::Token(BoundTokenError::InvalidDpopProof))
        ));
    }

    // The deciding transaction uses the same wrong-key classification as ingress.
    let request = AccessTokenRequest {
        grant_type: refresh_request(&tokens),
        client_post_auth: (client.as_str(), None).into(),
    };
    let mut tx = a.proxy_write(ct).await.unwrap();
    assert!(matches!(
        tx.check_oauth2_bound_token_response(
            &ClientAuthInfo::none(),
            &request,
            &[&wrong_key],
            &owner,
            ct
        ),
        Err(BoundTokenError::InvalidDpopProof)
    ));
    drop(tx);
    assert_eq!(stored_session(&a, grant).await, active);

    // Alternating ingress does not create a recurring approving-host dependency.
    for (i, (challenger, ingress)) in [(pa, pb), (pb, pa), (pb, pa), (pa, pb)]
        .into_iter()
        .enumerate()
    {
        let id = format!("refresh-{i}");
        let initial = key.proof(&endpoint, ct, &id, None);
        let received_nonce = nonce(
            Delivery::prepare(
                challenger,
                &peers,
                &client,
                refresh_request(&tokens),
                &[("DPoP", &initial)],
                ct,
            )
            .await
            .err()
            .unwrap(),
        );
        assert_eq!(received_nonce, challenger.process.nonce());
        let proof = key.proof(&endpoint, ct, &id, Some(&received_nonce));
        let headers = [
            ("DPoP", proof.as_str()),
            ("X-Client-Peer", "https://unconfigured.invalid"),
        ];
        let plan = Delivery::prepare(
            ingress,
            &peers,
            &client,
            refresh_request(&tokens),
            &headers,
            ct,
        )
        .await
        .unwrap();
        assert_eq!(plan.issuer, challenger.host);
        let renewed = plan.dispatch(ingress, &peers, ct, false).await.unwrap();
        assert!(renewed.refresh_token == tokens.refresh_token);
        assert!(is_active(challenger.server.unwrap(), &renewed, ct).await);
        for receiving in [pa, pb] {
            let replay = Delivery::prepare(
                receiving,
                &peers,
                &client,
                refresh_request(&tokens),
                &headers,
                ct,
            )
            .await
            .unwrap();
            assert!(matches!(
                replay.dispatch(receiving, &peers, ct, false).await,
                Err(Failure::Token(BoundTokenError::InvalidDpopProof))
            ));
        }
    }
    assert_eq!(stored_session(&a, grant).await, active);
    assert_eq!(stored_session(&b, grant).await, active);

    let proof = key.proof(&endpoint, ct, "stopping", Some(owner.nonce()));
    let plan = Delivery::prepare(
        pb,
        &peers,
        &client,
        refresh_request(&tokens),
        &[("DPoP", &proof)],
        ct,
    )
    .await
    .unwrap();
    let down = [Peer { server: None, ..pa }, pb];
    let received_nonce = nonce(plan.dispatch(pb, &down, ct, false).await.err().unwrap());
    assert_eq!(received_nonce, replica.nonce());
    let fresh = key.proof(&endpoint, ct, "survivor", Some(&received_nonce));
    let renewed = Delivery::prepare(
        pb,
        &down,
        &client,
        refresh_request(&tokens),
        &[("DPoP", &fresh)],
        ct,
    )
    .await
    .unwrap()
    .dispatch(pb, &down, ct, false)
    .await
    .unwrap();
    assert!(renewed.refresh_token == tokens.refresh_token);

    // Restart between route selection and dispatch fences the old process.
    let plan = Delivery::prepare(
        pb,
        &peers,
        &client,
        refresh_request(&tokens),
        &[("DPoP", &proof)],
        ct,
    )
    .await
    .unwrap();
    let restarted = deciding(&a, ct).await;
    let new_pa = peer(&a, &restarted, ct).await;
    let current = [new_pa, pb];
    assert_eq!(
        nonce(plan.dispatch(pb, &current, ct, false).await.err().unwrap()),
        replica.nonce()
    );
    assert_eq!(
        nonce(
            Delivery::prepare(
                pb,
                &current,
                &client,
                refresh_request(&tokens),
                &[("DPoP", &proof)],
                ct
            )
            .await
            .err()
            .unwrap()
        ),
        replica.nonce()
    );
    assert_eq!(stored_session(&a, grant).await, active);
    assert_eq!(stored_session(&b, grant).await, active);

    // Bad configuration is bounded and cannot silently select another peer.
    let duplicates = [pb, pb];
    assert!(matches!(
        Delivery::prepare(
            pb,
            &duplicates,
            &client,
            refresh_request(&tokens),
            &[("DPoP", &fresh)],
            ct
        )
        .await,
        Err(Failure::Token(BoundTokenError::OAuth2(
            Oauth2Error::TemporarilyUnavailable
        )))
    ));
    let extra_processes: Vec<_> = (0..MAX_PEERS - 1)
        .map(|_| ProofReservations::new(Uuid::new_v4()))
        .collect();
    let mut too_many = vec![pa, pb];
    too_many.extend(extra_processes.iter().map(|process| Peer {
        host: process.host(),
        server: Some(&a),
        process,
    }));
    assert_eq!(too_many.len(), MAX_PEERS + 1);
    assert!(matches!(
        Delivery::prepare(
            pb,
            &too_many,
            &client,
            refresh_request(&tokens),
            &[("DPoP", &fresh)],
            ct
        )
        .await,
        Err(Failure::Token(BoundTokenError::OAuth2(
            Oauth2Error::TemporarilyUnavailable
        )))
    ));

    // An omitted, stopped or stale ingress cannot offer its own nonce forever.
    let old_pb = pb;
    let current_pb_process = deciding(&b, ct).await;
    let stale_directory = [pa, peer(&b, &current_pb_process, ct).await];
    for unusable in [
        vec![pa],
        vec![pa, Peer { server: None, ..pb }],
        stale_directory.to_vec(),
    ] {
        assert!(matches!(
            Delivery::prepare(
                old_pb,
                &unusable,
                &client,
                refresh_request(&tokens),
                &[("DPoP", &fresh)],
                ct
            )
            .await,
            Err(Failure::Token(BoundTokenError::OAuth2(
                Oauth2Error::TemporarilyUnavailable
            )))
        ));
        let plan = Delivery::prepare(
            pb,
            &peers,
            &client,
            refresh_request(&tokens),
            &[("DPoP", &fresh)],
            ct,
        )
        .await
        .unwrap();
        assert!(matches!(
            plan.dispatch(old_pb, &unusable, ct, false).await,
            Err(Failure::Token(BoundTokenError::OAuth2(
                Oauth2Error::TemporarilyUnavailable
            )))
        ));
    }
    // A local plan absent from the new dispatch directory cannot challenge
    // with the same unusable nonce, even if ingress configuration was valid.
    let local = Delivery {
        request: AccessTokenRequest {
            grant_type: refresh_request(&tokens),
            client_post_auth: (client.as_str(), None).into(),
        },
        auth: ClientAuthInfo::none(),
        headers: vec![("DPoP".to_string(), fresh.clone())],
        issuer: Uuid::new_v4(),
        process_nonce: replica.nonce().to_string(),
        code: false,
    };
    assert!(matches!(
        local.dispatch(pb, &peers, ct, false).await,
        Err(Failure::Token(BoundTokenError::OAuth2(
            Oauth2Error::TemporarilyUnavailable
        )))
    ));

    // An ingress-observed revocation wins even if the other peer remains live.
    mutate(
        &b,
        &logins.admin,
        SERVICE,
        Command::RevokeGrant { person: SAM, grant },
        ct,
    )
    .await
    .unwrap();
    let proof = key.proof(&endpoint, ct, "revoked", Some(restarted.nonce()));
    assert!(matches!(
        Delivery::prepare(
            pb,
            &current,
            &client,
            refresh_request(&tokens),
            &[("DPoP", &proof)],
            ct
        )
        .await,
        Err(Failure::Token(BoundTokenError::OAuth2(
            Oauth2Error::InvalidGrant
        )))
    ));
    assert_eq!(stored_session(&a, grant).await, active);
}

#[qs_pair_test(oauth2_dcr_test_fixture = true)]
async fn service_never_replays_after_ambiguous_dispatch(
    server_a: &QueryServer,
    server_b: &QueryServer,
) {
    let ct = duration_from_epoch_now();
    let (a, b, logins) = replicas(server_a, server_b, ct).await;
    let owner = deciding(&a, ct).await;
    let replica = deciding(&b, ct).await;
    let pa = peer(&a, &owner, ct).await;
    let pb = peer(&b, &replica, ct).await;
    let peers = [pa, pb];
    enable(&a, &logins, SERVICE, [SAM], ct).await;
    let client = register(&a, ct).await;
    let pkce = PkceS256Secret::default();
    let code = bound_code(&a, &logins, &client, &pkce, ct).await;
    replicate(&a, &b, ct).await;
    let endpoint = a
        .proxy_read()
        .await
        .unwrap()
        .oauth2rs
        .inner
        .rs_from_uuid(&SERVICE)
        .unwrap()
        .token_endpoint
        .clone();
    let key = dpop::TestKey::new();
    let grant = list(
        &b,
        &logins.admin,
        Some(registration_of(&client)),
        false,
        None,
        2,
        ct,
    )
    .await
    .grants[0]
        .grant;
    let pending = stored_session(&b, grant).await;
    let proof = key.proof(&endpoint, ct, "lost-code", Some(owner.nonce()));
    let plan = Delivery::prepare(
        pb,
        &peers,
        &client,
        code_grant(&code, &pkce),
        &[("DPoP", &proof)],
        ct,
    )
    .await
    .unwrap();
    assert!(matches!(
        plan.dispatch(pb, &peers, ct, true).await,
        Err(Failure::Ambiguous)
    ));
    // Exactly one owner consumption, no retry on the receiving peer.
    let active = stored_session(&a, grant).await;
    assert!(!active.dynamic.as_ref().unwrap().pending);
    assert_eq!(stored_session(&b, grant).await, pending);
    let retry = Delivery::prepare(
        pb,
        &peers,
        &client,
        code_grant(&code, &pkce),
        &[("DPoP", &proof)],
        ct,
    )
    .await
    .unwrap();
    assert!(matches!(
        retry.dispatch(pb, &peers, ct, false).await,
        Err(Failure::Token(BoundTokenError::OAuth2(
            Oauth2Error::InvalidGrant
        )))
    ));
    assert_eq!(stored_session(&a, grant).await, active);
    assert_eq!(stored_session(&b, grant).await, pending);

    // Independent established flow proves the same rule for stable refresh.
    let pkce = PkceS256Secret::default();
    let code = bound_code(&a, &logins, &client, &pkce, ct).await;
    replicate(&a, &b, ct).await;
    let proof = key.proof(&endpoint, ct, "second-code", Some(owner.nonce()));
    let tokens = Delivery::prepare(
        pb,
        &peers,
        &client,
        code_grant(&code, &pkce),
        &[("DPoP", &proof)],
        ct,
    )
    .await
    .unwrap()
    .dispatch(pb, &peers, ct, false)
    .await
    .unwrap();
    replicate(&a, &b, ct).await;
    let proof = key.proof(&endpoint, ct, "lost-refresh", Some(owner.nonce()));
    let plan = Delivery::prepare(
        pb,
        &peers,
        &client,
        refresh_request(&tokens),
        &[("DPoP", &proof)],
        ct,
    )
    .await
    .unwrap();
    assert!(matches!(
        plan.dispatch(pb, &peers, ct, true).await,
        Err(Failure::Ambiguous)
    ));
    let replay = Delivery::prepare(
        pb,
        &peers,
        &client,
        refresh_request(&tokens),
        &[("DPoP", &proof)],
        ct,
    )
    .await
    .unwrap();
    assert!(matches!(
        replay.dispatch(pb, &peers, ct, false).await,
        Err(Failure::Token(BoundTokenError::InvalidDpopProof))
    ));
    // A new application decision may submit a fresh proof; the fixture never
    // manufactures that retry on the client's behalf.
    let fresh = key.proof(&endpoint, ct, "client-new-refresh", Some(replica.nonce()));
    let renewed = Delivery::prepare(
        pb,
        &peers,
        &client,
        refresh_request(&tokens),
        &[("DPoP", &fresh)],
        ct,
    )
    .await
    .unwrap()
    .dispatch(pb, &peers, ct, false)
    .await
    .unwrap();
    assert!(renewed.refresh_token == tokens.refresh_token);

    // A target-side denial after preparation is relayed, never challenged away.
    let proof = key.proof(&endpoint, ct, "revalidated", Some(owner.nonce()));
    let plan = Delivery::prepare(
        pb,
        &peers,
        &client,
        refresh_request(&tokens),
        &[("DPoP", &proof)],
        ct,
    )
    .await
    .unwrap();
    let grant = introspect(&a, &tokens, ct).await.jti;
    mutate(
        &a,
        &logins.admin,
        SERVICE,
        Command::RevokeGrant { person: SAM, grant },
        ct,
    )
    .await
    .unwrap();
    let before = stored_session(&b, grant).await;
    let revoked = stored_session(&a, grant).await;
    assert!(matches!(revoked.state, SessionState::RevokedAt(_)));
    assert!(matches!(
        plan.dispatch(pb, &peers, ct, false).await,
        Err(Failure::Token(BoundTokenError::OAuth2(
            Oauth2Error::InvalidGrant
        )))
    ));
    assert_eq!(stored_session(&b, grant).await, before);
    assert_eq!(stored_session(&a, grant).await, revoked);
}
