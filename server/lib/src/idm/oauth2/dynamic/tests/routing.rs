//! In-process rehearsal only. The fixture supplies trusted server handles.
//! Replication membership alone would not authenticate a delivery channel or
//! establish that the owner is fenced against a restored copy.

use super::*;

mod ordering;

type Peer<'a> = (Uuid, Option<&'a IdmServer>);

// Keep the original request bound to the decision. Never forward a decoded
// proof or a client-selected destination, even in the fixture.
struct Delivery {
    route: GrantRoute,
    person: Uuid,
    auth: ClientAuthInfo,
    request: AccessTokenRequest,
}

impl Delivery {
    async fn prepare(
        ingress: &IdmServer,
        client_id: &str,
        grant_type: GrantTypeReq,
        ct: Duration,
    ) -> Result<Self, Oauth2Error> {
        let request = AccessTokenRequest {
            grant_type,
            client_post_auth: (client_id, None).into(),
        };
        let auth = ClientAuthInfo::none();
        let credentials = get_client_auth(&auth, &request.client_post_auth)?;
        let mut tx = ingress
            .proxy_read()
            .await
            .map_err(Oauth2Error::ServerError)?;
        let (client, server) =
            Client::for_token(&mut tx.qs_read, &tx.oauth2rs.inner, &auth, &credentials, ct)?;
        // Only the owner can detect reuse. Let it do so before evaluating
        // requested refresh scopes, just as it does for a direct submission.
        let (route, live, _) = client.check_grant(&mut tx, &server, &request.grant_type, ct)?;
        Ok(Self {
            route,
            person: live.entry.get_uuid(),
            auth,
            request,
        })
    }

    async fn deliver(
        self,
        peers: &[Peer<'_>],
        ct: Duration,
    ) -> Result<AccessTokenResponse, Oauth2Error> {
        let mut matches = peers.iter().filter(|(id, _)| *id == self.route.writer);
        let (Some((_, Some(owner))), None) = (matches.next(), matches.next()) else {
            return Err(Oauth2Error::InvalidGrant);
        };
        let tx = owner
            .proxy_write(ct)
            .await
            .map_err(Oauth2Error::ServerError)?;
        self.commit_on(tx, ct)
    }

    fn commit_on(
        self,
        mut tx: IdmServerProxyWriteTransaction<'_>,
        ct: Duration,
    ) -> Result<AccessTokenResponse, Oauth2Error> {
        if tx.qs_write.get_server_uuid() != self.route.writer {
            return Err(Oauth2Error::InvalidGrant);
        }
        // Exactly one hop. The owner checks its own state and time, including
        // the writer, before any reuse revocation. Match the actor's commit rule.
        let result = tx.check_oauth2_token_exchange(&self.auth, &self.request, ct);
        if matches!(result, Ok(_) | Err(Oauth2Error::InvalidGrant)) {
            tx.commit().map_err(Oauth2Error::ServerError)?;
        }
        result
    }
}

fn refresh_grant(tokens: &AccessTokenResponse) -> GrantTypeReq {
    GrantTypeReq::RefreshToken {
        resource: Vec::new(),
        refresh_token: tokens.refresh_token.clone().unwrap(),
        scope: None,
    }
}

#[qs_pair_test(oauth2_dcr_test_fixture = true)]
async fn ingress_delivers_only_to_the_approving_replica(
    server_a: &QueryServer,
    server_b: &QueryServer,
) {
    let ct = duration_from_epoch_now();
    let (a, b, logins) = replicas(server_a, server_b, ct).await;
    enable(&a, &logins, SERVICE, [SAM], ct).await;
    let client = register(&a, ct).await;
    replicate(&a, &b, ct).await;
    let pkce = PkceS256Secret::default();
    let code = approve(&b, &logins.sam, &client, "read", &pkce, ct).await;
    let prepare = || Delivery::prepare(&a, &client, code_grant(&code, &pkce), ct);
    // A knows the registration, but not the approval.
    assert!(matches!(prepare().await, Err(Oauth2Error::InvalidGrant)));
    replicate(&b, &a, ct).await;
    let writer = b.proxy_write(ct).await.unwrap().qs_write.get_server_uuid();
    let peer = a.proxy_write(ct).await.unwrap().qs_write.get_server_uuid();
    assert_ne!(writer, peer);
    let delivery = prepare().await.unwrap();
    assert_eq!(delivery.route.writer, writer);
    let grant = delivery.route.grant;
    let pending = stored_session(&a, grant).await;
    assert!(pending.dynamic.as_ref().unwrap().pending);
    let wrong_pkce = PkceS256Secret::default();
    assert!(matches!(
        Delivery::prepare(&a, &client, code_grant(&code, &wrong_pkce), ct).await,
        Err(Oauth2Error::InvalidRequest)
    ));
    let other = register(&a, ct).await;
    assert!(matches!(
        Delivery::prepare(&a, &other, code_grant(&code, &pkce), ct).await,
        Err(Oauth2Error::InvalidGrant)
    ));

    let owner = (writer, Some(&b));
    let ingress = (peer, Some(&a));
    for directory in [
        vec![ingress],
        vec![ingress, (writer, None)],
        vec![owner, owner],
        vec![(writer, Some(&a))],
    ] {
        assert!(matches!(
            prepare().await.unwrap().deliver(&directory, ct).await,
            Err(Oauth2Error::InvalidGrant)
        ));
        assert_eq!(stored_session(&a, grant).await, pending);
        assert_eq!(stored_session(&b, grant).await, pending);
    }

    let peers = [ingress, owner];
    let tokens = delivery.deliver(&peers, ct).await.unwrap();
    assert!(is_active(&b, &tokens, ct).await);
    assert_eq!(stored_session(&a, grant).await, pending);
    assert!(matches!(
        Delivery::prepare(&a, &client, refresh_grant(&tokens), ct).await,
        Err(Oauth2Error::InvalidGrant)
    ));
    replicate(&b, &a, ct).await;
    let active = stored_session(&a, grant).await;
    let ct = ct + Duration::from_secs(5);
    let renewed = Delivery::prepare(&a, &client, refresh_grant(&tokens), ct)
        .await
        .unwrap()
        .deliver(&peers, ct)
        .await
        .unwrap();
    assert!(is_active(&b, &renewed, ct).await);
    assert!(stored_session(&b, grant).await.issued_at > active.issued_at);
    assert_eq!(stored_session(&a, grant).await, active);
    replicate(&b, &a, ct).await;
    assert!(is_active(&a, &renewed, ct).await);

    // Revocation already visible at ingress takes precedence even though
    // the approving replica has not received it.
    let before = stored_session(&b, grant).await;
    mutate(
        &a,
        &logins.admin,
        SERVICE,
        Command::RevokeGrant { person: SAM, grant },
        ct,
    )
    .await
    .unwrap();
    assert!(matches!(
        Delivery::prepare(&a, &client, refresh_grant(&renewed), ct).await,
        Err(Oauth2Error::InvalidGrant)
    ));
    assert_eq!(stored_session(&b, grant).await, before);
}

#[qs_pair_test(oauth2_dcr_test_fixture = true)]
async fn delivery_rechecks_revocation_and_owner_identity(
    server_a: &QueryServer,
    server_b: &QueryServer,
) {
    let ct = duration_from_epoch_now();
    let (a, b, logins) = replicas(server_a, server_b, ct).await;
    enable(&a, &logins, SERVICE, [SAM], ct).await;
    let client = register(&a, ct).await;
    let tokens = connect(&a, &logins.sam, &client, ct).await;
    let other = connect(&a, &logins.sam, &client, ct).await;
    replicate(&a, &b, ct).await;
    let writer = a.proxy_write(ct).await.unwrap().qs_write.get_server_uuid();
    let peers = [(writer, Some(&a))];
    let delivery = Delivery::prepare(&b, &client, refresh_grant(&tokens), ct)
        .await
        .unwrap();
    let grant = delivery.route.grant;
    let before = stored_session(&b, grant).await;
    mutate(
        &a,
        &logins.admin,
        SERVICE,
        Command::RevokeGrant { person: SAM, grant },
        ct,
    )
    .await
    .unwrap();
    let revoked = stored_session(&a, grant).await;
    assert!(matches!(revoked.state, SessionState::RevokedAt(_)));
    assert!(matches!(
        delivery.deliver(&peers, ct).await,
        Err(Oauth2Error::InvalidGrant)
    ));
    assert_eq!(stored_session(&a, grant).await, revoked);
    assert_eq!(stored_session(&b, grant).await, before);

    let delivery = Delivery::prepare(&b, &client, refresh_grant(&other), ct)
        .await
        .unwrap();
    let grant = delivery.route.grant;
    let before = stored_session(&a, grant).await;
    let mut tx = a.proxy_write(ct).await.unwrap();
    tx.qs_write.reset_server_uuid().unwrap();
    tx.commit().unwrap();
    assert!(matches!(
        delivery.deliver(&peers, ct).await,
        Err(Oauth2Error::InvalidGrant)
    ));
    assert_eq!(stored_session(&a, grant).await, before);
    assert_eq!(stored_session(&b, grant).await, before);
}

#[qs_pair_test(oauth2_dcr_test_fixture = true)]
async fn direct_and_delivered_redemptions_share_one_owner(
    server_a: &QueryServer,
    server_b: &QueryServer,
) {
    let ct = duration_from_epoch_now();
    let (a, b, logins) = replicas(server_a, server_b, ct).await;
    enable(&a, &logins, SERVICE, [SAM], ct).await;
    let client = register(&a, ct).await;
    let pkce = PkceS256Secret::default();
    let code = approve(&a, &logins.sam, &client, "read", &pkce, ct).await;
    replicate(&a, &b, ct).await;
    let writer = a.proxy_write(ct).await.unwrap().qs_write.get_server_uuid();
    let peers = [(writer, Some(&a))];
    let prepare = || Delivery::prepare(&b, &client, code_grant(&code, &pkce), ct);
    let delivery = prepare().await.unwrap();
    let grant = delivery.route.grant;
    let pending = stored_session(&b, grant).await;

    // A decision taken before the deadline cannot extend it on the owner.
    let expiry = ct + Duration::from_secs(CODE_LIFETIME);
    assert!(matches!(
        prepare().await.unwrap().deliver(&peers, expiry).await,
        Err(Oauth2Error::InvalidRequest)
    ));
    assert_eq!(stored_session(&a, grant).await, pending);

    let results = tokio::join!(
        token(&a, &client, code_grant(&code, &pkce), ct),
        delivery.deliver(&peers, ct),
    );
    assert!(matches!(
        results,
        (Ok(_), Err(Oauth2Error::InvalidGrant)) | (Err(Oauth2Error::InvalidGrant), Ok(_))
    ));
    // The owner's existing code reuse rule commits revocation on the second
    // attempt. The ingress never commits either transition.
    let revoked = stored_session(&a, grant).await;
    assert!(matches!(revoked.state, SessionState::RevokedAt(_)));
    assert_eq!(stored_session(&b, grant).await, pending);
    replicate(&a, &b, ct).await;
    assert_eq!(stored_session(&b, grant).await, revoked);
}

#[qs_pair_test(oauth2_dcr_test_fixture = true)]
async fn refresh_reuse_precedes_scope_validation_on_both_paths(
    server_a: &QueryServer,
    server_b: &QueryServer,
) {
    let ct = duration_from_epoch_now();
    let (a, b, logins) = replicas(server_a, server_b, ct).await;
    enable(&a, &logins, SERVICE, [SAM], ct).await;
    let client = register(&a, ct).await;
    let direct = connect(&a, &logins.sam, &client, ct).await;
    let routed = connect(&a, &logins.sam, &client, ct).await;
    replicate(&a, &b, ct).await;
    let writer = a.proxy_write(ct).await.unwrap().qs_write.get_server_uuid();
    let peers = [(writer, Some(&a))];
    let wider = |tokens: &AccessTokenResponse| GrantTypeReq::RefreshToken {
        resource: Vec::new(),
        refresh_token: tokens.refresh_token.clone().unwrap(),
        scope: Some(scopes("read write")),
    };

    for (tokens, via_peer) in [(&direct, false), (&routed, true)] {
        let grant = introspect(&a, tokens, ct).await.jti;
        let original = stored_session(&b, grant).await;
        let submit = async |now| {
            if via_peer {
                Delivery::prepare(&b, &client, wider(tokens), now)
                    .await?
                    .deliver(&peers, now)
                    .await
            } else {
                token(&a, &client, wider(tokens), now).await
            }
        };

        // Widening the scope alone cannot change a live grant.
        assert!(matches!(submit(ct).await, Err(Oauth2Error::InvalidScope)));
        assert_eq!(stored_session(&a, grant).await, original);

        // Only the owner knows that the old token has been superseded.
        let later = ct + Duration::from_secs(5);
        let renewed = refresh(&a, &client, tokens, later).await.unwrap();
        assert!(is_active(&a, &renewed, later).await);
        assert!(matches!(
            submit(later).await,
            Err(Oauth2Error::InvalidGrant)
        ));
        assert!(matches!(
            stored_session(&a, grant).await.state,
            SessionState::RevokedAt(_)
        ));
        assert!(!is_active(&a, &renewed, later).await);
        assert_eq!(stored_session(&b, grant).await, original);
    }
}
