//! Normal service entry points select profiles from trusted policy and signed metadata.
use super::super::bound::{BoundTokenError, ProofReservations};
use super::*;

async fn enable_profiles(
    idms: &IdmServer,
    logins: &Logins,
    profiles: BTreeSet<DynamicProfile>,
    ct: Duration,
) -> Uuid {
    match mutate(
        idms,
        &logins.admin,
        SERVICE,
        Command::Enable {
            allowed_profiles: profiles,
            scopes: scopes("openid read offline_access"),
            eligible: set([SAM]),
        },
        ct,
    )
    .await
    .unwrap()
    {
        Reply::Applied {
            generation: Some(generation),
        } => generation,
        reply => panic!("unexpected reply {reply:?}"),
    }
}

async fn registration(
    idms: &IdmServer,
    request: &RegistrationRequest,
    ct: Duration,
) -> Result<RegistrationResponse, RegistrationError> {
    idms.proxy_read()
        .await
        .unwrap()
        .oauth2_register("service", request, ct)
}

async fn captured(
    idms: &IdmServer,
    logins: &Logins,
    request: &AuthorisationRequest,
    capture: Option<&DpopJktCapture>,
    ct: Duration,
) -> Result<AuthoriseResponse, Oauth2Error> {
    let ident = ident(idms, &logins.sam, ct).await;
    idms.proxy_read()
        .await
        .unwrap()
        .check_oauth2_dynamic_authorisation_with_capture(
            Some(&ident),
            request,
            &AuthorisationRequestContext::default(),
            capture,
            ct,
        )
}

async fn approve_captured(
    idms: &IdmServer,
    logins: &Logins,
    request: &AuthorisationRequest,
    capture: &DpopJktCapture,
    ct: Duration,
) -> String {
    let consent = consent_token(captured(idms, logins, request, Some(capture), ct).await);
    permit(idms, &logins.sam, &consent, ct).await.unwrap()
}

fn writer_sessions(tx: &mut IdmServerProxyWriteTransaction<'_>) -> BTreeMap<Uuid, OAuth2Session> {
    tx.qs_write
        .internal_search_uuid(SAM)
        .unwrap()
        .get_ava_as_oauth2session_map(Attribute::OAuth2Session)
        .cloned()
        .unwrap_or_default()
}

async fn issue(
    idms: &IdmServer,
    client: &str,
    grant_type: GrantTypeReq,
    proofs: &[&str],
    deciding: &ProofReservations,
    ct: Duration,
) -> Result<AccessTokenResponse, BoundTokenError> {
    let mut tx = idms.proxy_write(ct).await.unwrap();
    let before = writer_sessions(&mut tx);
    let result = tx.check_oauth2_bound_token_response(
        &ClientAuthInfo::none(),
        &AccessTokenRequest {
            grant_type,
            client_post_auth: (client, None).into(),
        },
        proofs,
        deciding,
        ct,
    );
    if matches!(
        &result,
        Err(BoundTokenError::InvalidDpopProof | BoundTokenError::UseDpopNonce(_))
    ) {
        // Prove failure paths made no session changes before rollback can hide them.
        assert_eq!(writer_sessions(&mut tx), before);
    }
    // Match execute_oauth2_token_local in core/actors/v1_write.rs: InvalidGrant
    // commits, because ordinary code/refresh reuse may revoke its grant.
    if matches!(
        &result,
        Ok(_) | Err(BoundTokenError::OAuth2(Oauth2Error::InvalidGrant))
    ) {
        tx.commit().unwrap();
    }
    result
}

#[idm_test(oauth2_dcr_test_fixture = true)]
async fn trusted_profile_selection_clamps_without_upgrading_code_only(
    idms: &IdmServer,
    _delayed: &mut IdmServerDelayed,
) {
    let ct = duration_from_epoch_now();
    let logins = setup(idms, ct).await;
    for allowed in [
        set([DynamicProfile::Interactive]),
        set([DynamicProfile::BackgroundDpop]),
        set([DynamicProfile::Interactive, DynamicProfile::BackgroundDpop]),
    ] {
        let generation = enable_profiles(idms, &logins, allowed.clone(), ct).await;
        for grants in [
            None,
            Some(vec!["authorization_code".to_string()]),
            Some(vec![
                "authorization_code".to_string(),
                "refresh_token".to_string(),
            ]),
        ] {
            for dpop in [None, Some(false), Some(true)] {
                let background = grants
                    .as_ref()
                    .is_some_and(|grants| grants.iter().any(|grant| grant == "refresh_token"))
                    && dpop == Some(true)
                    && allowed.contains(&DynamicProfile::BackgroundDpop);
                let response = registration(
                    idms,
                    &RegistrationRequest {
                        grant_types: grants.clone(),
                        dpop_bound_access_tokens: dpop,
                        ..metadata()
                    },
                    ct,
                )
                .await;
                if !background && !allowed.contains(&DynamicProfile::Interactive) {
                    assert!(matches!(
                        response,
                        Err(RegistrationError::InvalidClientMetadata(_))
                    ));
                } else {
                    let response = response.unwrap();
                    assert_eq!(
                        response.grant_types,
                        if background {
                            vec!["authorization_code", "refresh_token"]
                        } else {
                            vec!["authorization_code"]
                        }
                    );
                    assert_eq!(response.dpop_bound_access_tokens, dpop.unwrap_or(false));
                    assert_eq!(response.scope.contains("offline_access"), background);
                    let mut tx = idms.proxy_read().await.unwrap();
                    let client = Client::resolve(&mut tx.qs_read, &response.client_id, ct, true)
                        .unwrap()
                        .unwrap();
                    assert_eq!(client.registration.format, 2);
                    assert_eq!(
                        client.registration.profile,
                        Some(if background {
                            DynamicProfile::BackgroundDpop
                        } else {
                            DynamicProfile::Interactive
                        })
                    );
                }
            }
        }
        let policy = status(idms, &logins, ct).await.policy.unwrap();
        assert_eq!(policy.allowed_profiles, Some(allowed));
        mutate(
            idms,
            &logins.admin,
            SERVICE,
            Command::Disable { generation },
            ct,
        )
        .await
        .unwrap();
    }
}

#[idm_test(oauth2_dcr_test_fixture = true)]
async fn interactive_capture_scopes_and_consumption_are_effective(
    idms: &IdmServer,
    _delayed: &mut IdmServerDelayed,
) {
    let ct = duration_from_epoch_now();
    let logins = setup(idms, ct).await;
    enable_profiles(idms, &logins, set([DynamicProfile::Interactive]), ct).await;
    let client = registration(idms, &metadata(), ct).await.unwrap().client_id;
    let pkce = PkceS256Secret::default();
    let request = authorisation(&client, "read offline_access", &pkce);
    for capture in [
        None,
        Some(DpopJktCapture::Invalid),
        Some(DpopJktCapture::Duplicate),
        Some(DpopJktCapture::Single("bad".into())),
    ] {
        assert!(matches!(
            captured(idms, &logins, &request, capture.as_ref(), ct).await,
            Err(Oauth2Error::InvalidRequest)
        ));
    }
    assert!(matches!(
        captured(
            idms,
            &logins,
            &authorisation(&client, "offline_access", &pkce),
            Some(&DpopJktCapture::Absent),
            ct
        )
        .await,
        Err(Oauth2Error::InvalidRequest)
    ));
    let response = captured(idms, &logins, &request, Some(&DpopJktCapture::Absent), ct)
        .await
        .unwrap();
    let AuthoriseResponse::DynamicConsentRequested {
        scopes: effective,
        background_access,
        consent_token,
        ..
    } = response
    else {
        panic!("consent expected")
    };
    assert!(!background_access);
    assert_eq!(effective, scopes("read"));
    let code = permit(idms, &logins.sam, &consent_token, ct).await.unwrap();
    // Exercise access expiry before code expiry with a synthetic longer-lived protected code.
    // The production constants currently put access expiry after the ordinary code lifetime.
    let extended_code_expiry = ct.as_secs() + u64::from(OAUTH2_ACCESS_TOKEN_EXPIRY) + 60;
    let code = recode(
        idms,
        &code,
        |code| code.code_expiry = extended_code_expiry,
        ct,
    )
    .await;
    let (grant_id, mut pending) = sessions(idms).await.into_iter().next().unwrap();
    pending.state = SessionState::ExpiresAt(
        OffsetDateTime::UNIX_EPOCH + Duration::from_secs(extended_code_expiry),
    );
    modify(
        idms,
        SAM,
        Modify::Present(
            Attribute::OAuth2Session,
            Value::OAuth2Session(grant_id, pending.clone()),
        ),
        ct,
    )
    .await;
    assert!(pending.dynamic.as_ref().unwrap().binding.is_none());
    let tokens = token(idms, &client, code_grant(&code, &pkce), ct)
        .await
        .unwrap();
    assert!(tokens.refresh_token.is_none());
    assert_eq!(tokens.scope, scopes("read"));
    let consumed = sessions(idms).await.into_values().next().unwrap();
    assert!(!consumed.dynamic.as_ref().unwrap().pending);
    assert!(consumed.state.expires().unwrap() > pending.state.expires().unwrap());
    assert_eq!(
        introspect(idms, &tokens, ct).await.exp,
        Some((ct.as_secs() + u64::from(tokens.expires_in)) as i64)
    );
    assert_eq!(
        token(
            idms,
            &client,
            GrantTypeReq::RefreshToken {
                resource: Vec::new(),
                refresh_token: "not even a token".into(),
                scope: None
            },
            ct
        )
        .await
        .err(),
        Some(Oauth2Error::UnauthorizedClient)
    );
    let after_access_expiry = ct + Duration::from_secs(u64::from(tokens.expires_in) + 1);
    assert!(after_access_expiry.as_secs() < extended_code_expiry);
    let mut merged = ValueSetOauth2Session::new(grant_id, pending.clone());
    merged
        .merge(
            &(ValueSetOauth2Session::new(grant_id, consumed.clone()) as crate::valueset::ValueSet),
        )
        .unwrap();
    assert_eq!(
        merged.as_oauth2session_map().unwrap().get(&grant_id),
        Some(&consumed)
    );
    let mut merged = ValueSetOauth2Session::new(grant_id, consumed.clone());
    merged
        .merge(&(ValueSetOauth2Session::new(grant_id, pending) as crate::valueset::ValueSet))
        .unwrap();
    assert_eq!(
        merged.as_oauth2session_map().unwrap().get(&grant_id),
        Some(&consumed)
    );
    assert_eq!(
        token(idms, &client, code_grant(&code, &pkce), after_access_expiry)
            .await
            .err(),
        Some(Oauth2Error::InvalidGrant)
    );
}

#[idm_test(oauth2_dcr_test_fixture = true)]
async fn interactive_proof_requirements_validate_unsolicited_proofs_without_refresh(
    idms: &IdmServer,
    _delayed: &mut IdmServerDelayed,
) {
    let ct = duration_from_epoch_now();
    let logins = setup(idms, ct).await;
    enable_profiles(idms, &logins, set([DynamicProfile::Interactive]), ct).await;
    let key = dpop::TestKey::new();
    let other = dpop::TestKey::new();
    let tx = idms.proxy_read().await.unwrap();
    let endpoint = tx
        .oauth2rs
        .inner
        .rs_from_uuid(&SERVICE)
        .unwrap()
        .token_endpoint
        .clone();
    let deciding = ProofReservations::new(tx.qs_read.s_uuid);
    drop(tx);
    for (index, signed_dpop, capture) in [
        (0, false, DpopJktCapture::Absent),
        (1, true, DpopJktCapture::Absent),
        (
            2,
            false,
            DpopJktCapture::Single(general_purpose::URL_SAFE_NO_PAD.encode(key.jkt())),
        ),
        (
            3,
            true,
            DpopJktCapture::Single(general_purpose::URL_SAFE_NO_PAD.encode(key.jkt())),
        ),
    ] {
        let client = registration(
            idms,
            &RegistrationRequest {
                dpop_bound_access_tokens: Some(signed_dpop),
                ..metadata()
            },
            ct,
        )
        .await
        .unwrap()
        .client_id;
        let pkce = PkceS256Secret::default();
        let code = approve_captured(
            idms,
            &logins,
            &authorisation(&client, "read", &pkce),
            &capture,
            ct,
        )
        .await;
        let initial = sessions(idms).await;
        if index != 0 {
            assert!(token(idms, &client, code_grant(&code, &pkce), ct)
                .await
                .is_err());
        }
        assert!(matches!(
            issue(
                idms,
                &client,
                code_grant(&code, &pkce),
                &["bad"],
                &deciding,
                ct
            )
            .await,
            Err(BoundTokenError::InvalidDpopProof)
        ));
        let no_nonce = key.proof(&endpoint, ct, &format!("n{index}"), None);
        assert!(matches!(
            issue(
                idms,
                &client,
                code_grant(&code, &pkce),
                &[&no_nonce],
                &deciding,
                ct
            )
            .await,
            Err(BoundTokenError::UseDpopNonce(_))
        ));
        if index >= 2 {
            let wrong = other.proof(
                &endpoint,
                ct,
                &format!("wrong{index}"),
                Some(deciding.nonce()),
            );
            assert!(matches!(
                issue(
                    idms,
                    &client,
                    code_grant(&code, &pkce),
                    &[&wrong],
                    &deciding,
                    ct
                )
                .await,
                Err(BoundTokenError::InvalidDpopProof)
            ));
        }
        assert_eq!(sessions(idms).await, initial);
        let proof = key.proof(
            &endpoint,
            ct,
            &format!("proof{index}"),
            Some(deciding.nonce()),
        );
        let result = issue(
            idms,
            &client,
            code_grant(&code, &pkce),
            &[&proof],
            &deciding,
            ct,
        )
        .await
        .unwrap();
        assert!(result.refresh_token.is_none());
        assert!(sessions(idms).await.values().all(|session| session
            .dynamic
            .as_ref()
            .unwrap()
            .binding
            .is_none()));
        // Same accepted proof cannot spend another code, even for the same key and client.
        let second = approve_captured(
            idms,
            &logins,
            &authorisation(&client, "read", &pkce),
            &capture,
            ct,
        )
        .await;
        assert!(matches!(
            issue(
                idms,
                &client,
                code_grant(&second, &pkce),
                &[&proof],
                &deciding,
                ct
            )
            .await,
            Err(BoundTokenError::InvalidDpopProof)
        ));
    }
}

#[idm_test(oauth2_dcr_test_fixture = true)]
async fn profile_enable_denials_leave_policy_and_grants_unchanged(
    idms: &IdmServer,
    _delayed: &mut IdmServerDelayed,
) {
    let ct = duration_from_epoch_now();
    let logins = setup(idms, ct).await;
    let before = serde_json::to_value(status(idms, &logins, ct).await).unwrap();
    for (user, allowed, expected) in [
        (
            &logins.sam,
            set([DynamicProfile::BackgroundDpop]),
            OperationError::AccessDenied,
        ),
        (
            &logins.admin,
            BTreeSet::new(),
            OperationError::InvalidValueState,
        ),
    ] {
        let result = mutate(
            idms,
            user,
            SERVICE,
            Command::Enable {
                allowed_profiles: allowed,
                scopes: scopes("read"),
                eligible: set([SAM]),
            },
            ct,
        )
        .await;
        assert_eq!(result.err(), Some(expected));
        assert_eq!(
            serde_json::to_value(status(idms, &logins, ct).await).unwrap(),
            before
        );
        assert!(sessions(idms).await.is_empty());
    }
    let legacy = enable(idms, &logins, SERVICE, [SAM], ct).await;
    assert!(status(idms, &logins, ct)
        .await
        .policy
        .unwrap()
        .allowed_profiles
        .is_none());
    assert_eq!(
        registration(idms, &metadata(), ct).await.err(),
        Some(RegistrationError::Unavailable)
    );
    let old_client = register(idms, ct).await;
    assert!(connect(idms, &logins.sam, &old_client, ct)
        .await
        .refresh_token
        .is_some());
    mutate(
        idms,
        &logins.admin,
        SERVICE,
        Command::Disable { generation: legacy },
        ct,
    )
    .await
    .unwrap();
    enable_profiles(idms, &logins, set([DynamicProfile::Interactive]), ct).await;
    assert!(authorise(
        idms,
        &logins.sam,
        &authorisation(&old_client, "read", &PkceS256Secret::default()),
        ct
    )
    .await
    .is_err());
}

async fn signed_registration(
    idms: &IdmServer,
    registration: &Registration,
    ct: Duration,
) -> String {
    let tx = idms.proxy_read().await.unwrap();
    let jws = JwsBuilder::into_json(registration)
        .unwrap()
        .set_typ(Some(TOKEN_TYPE))
        .build();
    let token = tx
        .qs_read
        .get_key_providers()
        .get_key_object_handle(registration.generation)
        .unwrap()
        .jws_es256_sign(&jws, ct)
        .unwrap();
    format!("{PREFIX}{token}")
}

fn decoded_registration(client: &str) -> Registration {
    serde_json::from_slice(
        &general_purpose::URL_SAFE_NO_PAD
            .decode(client.split('.').nth(1).unwrap())
            .unwrap(),
    )
    .unwrap()
}

async fn recode(
    idms: &IdmServer,
    encoded: &str,
    change: impl FnOnce(&mut Code),
    ct: Duration,
) -> String {
    let tx = idms.proxy_read().await.unwrap();
    let rs = tx.oauth2rs.inner.rs_from_uuid(&SERVICE).unwrap();
    let mut code: Code = rs
        .key_object
        .jwe_decrypt(&JweCompact::from_str(encoded).unwrap())
        .unwrap()
        .from_json()
        .unwrap();
    change(&mut code);
    rs.key_object
        .jwe_a256gcm_encrypt(&JweBuilder::into_json(&code).unwrap().build(), ct)
        .unwrap()
        .to_string()
}

#[idm_test(oauth2_dcr_test_fixture = true)]
async fn signed_registration_and_code_evidence_never_enter_legacy_fallback(
    idms: &IdmServer,
    _delayed: &mut IdmServerDelayed,
) {
    let ct = duration_from_epoch_now();
    let logins = setup(idms, ct).await;
    enable_profiles(idms, &logins, set([DynamicProfile::Interactive]), ct).await;
    let client = registration(idms, &metadata(), ct).await.unwrap().client_id;
    for mutation in 0..5 {
        let mut claims = decoded_registration(&client);
        match mutation {
            0 => claims.profile = None,
            1 => claims.dpop_bound_access_tokens = None,
            2 => {
                claims.format = 1;
                claims.profile = None;
                claims.dpop_bound_access_tokens = None;
            }
            3 => claims.profile = Some(DynamicProfile::BackgroundDpop),
            _ => claims.format = 3,
        }
        let damaged = signed_registration(idms, &claims, ct).await;
        let mut tx = idms.proxy_read().await.unwrap();
        assert!(Client::resolve(&mut tx.qs_read, &damaged, ct, true)
            .unwrap()
            .is_none());
    }
    let pkce = PkceS256Secret::default();
    let code = approve_captured(
        idms,
        &logins,
        &authorisation(&client, "read", &pkce),
        &DpopJktCapture::Absent,
        ct,
    )
    .await;
    let original = sessions(idms).await;
    for mutation in 0..4 {
        let damaged = recode(
            idms,
            &code,
            |code| match mutation {
                0 => code.profile = None,
                1 => code.code_proof = None,
                2 => code.profile.as_mut().unwrap().registration_format = 1,
                _ => {
                    code.binding = Some(OAuth2ProofBinding {
                        jkt: Some([1; 32]),
                        deadline: ct.as_secs() + 3600,
                    })
                }
            },
            ct,
        )
        .await;
        assert!(token(idms, &client, code_grant(&damaged, &pkce), ct)
            .await
            .is_err());
        assert_eq!(sessions(idms).await, original);
    }
    let result = token(idms, &client, code_grant(&code, &pkce), ct)
        .await
        .unwrap();
    assert!(is_active(idms, &result, ct).await);
    // A missing profile on a grant is denied even while the signed registration remains valid.
    let (id, mut damaged) = sessions(idms).await.into_iter().next().unwrap();
    damaged.dynamic.as_mut().unwrap().profile = None;
    damaged.state =
        SessionState::ExpiresAt(damaged.state.expires().unwrap() + Duration::from_secs(1));
    modify(
        idms,
        SAM,
        Modify::Present(Attribute::OAuth2Session, Value::OAuth2Session(id, damaged)),
        ct,
    )
    .await;
    assert!(!is_active(idms, &result, ct).await);
}

#[qs_pair_test(oauth2_dcr_test_fixture = true)]
async fn background_profile_uses_stable_refresh_and_replicated_fixed_deadline(
    server_a: &QueryServer,
    server_b: &QueryServer,
) {
    let ct = duration_from_epoch_now();
    let (a, b, logins) = replicas(server_a, server_b, ct).await;
    enable_profiles(
        &a,
        &logins,
        set([DynamicProfile::Interactive, DynamicProfile::BackgroundDpop]),
        ct,
    )
    .await;
    for (index, prebound) in [false, true].into_iter().enumerate() {
        let client = registration(
            &a,
            &RegistrationRequest {
                grant_types: Some(vec!["authorization_code".into(), "refresh_token".into()]),
                dpop_bound_access_tokens: Some(true),
                ..metadata()
            },
            ct,
        )
        .await
        .unwrap()
        .client_id;
        let pkce = PkceS256Secret::default();
        let key = dpop::TestKey::new();
        let capture = if prebound {
            DpopJktCapture::Single(general_purpose::URL_SAFE_NO_PAD.encode(key.jkt()))
        } else {
            DpopJktCapture::Absent
        };
        let code = approve_captured(
            &a,
            &logins,
            &authorisation(&client, "read", &pkce),
            &capture,
            ct,
        )
        .await;
        let tx = a.proxy_read().await.unwrap();
        let endpoint = tx
            .oauth2rs
            .inner
            .rs_from_uuid(&SERVICE)
            .unwrap()
            .token_endpoint
            .clone();
        let deadline = ct.as_secs()
            + u64::from(
                tx.oauth2rs
                    .inner
                    .rs_from_uuid(&SERVICE)
                    .unwrap()
                    .refresh_token_expiry,
            );
        let owner = ProofReservations::new(tx.qs_read.s_uuid);
        drop(tx);
        let later = ct + Duration::from_secs(7);
        let proof = key.proof(
            &endpoint,
            later,
            &format!("code-{index}"),
            Some(owner.nonce()),
        );
        let tokens = issue(
            &a,
            &client,
            code_grant(&code, &pkce),
            &[&proof],
            &owner,
            later,
        )
        .await
        .unwrap();
        let info = introspect(&a, &tokens, later).await;
        let settled = stored_session(&a, info.jti).await;
        assert_eq!(
            settled.dynamic.as_ref().unwrap().binding.unwrap(),
            OAuth2ProofBinding {
                jkt: Some(key.jkt()),
                deadline
            }
        );
        assert_eq!(
            settled.state.expires().unwrap().unix_timestamp(),
            deadline as i64
        );
        replicate(&a, &b, later).await;
        assert_eq!(stored_session(&b, info.jti).await, settled);
        let peer = ProofReservations::new(b.proxy_read().await.unwrap().qs_read.s_uuid);
        let refresh_time = later + Duration::from_secs(10);
        let proof = key.proof(
            &endpoint,
            refresh_time,
            &format!("refresh-{index}"),
            Some(peer.nonce()),
        );
        let refreshed = issue(
            &b,
            &client,
            bound::refresh_request(&tokens),
            &[&proof],
            &peer,
            refresh_time,
        )
        .await
        .unwrap();
        assert_eq!(refreshed.refresh_token, tokens.refresh_token);
        assert_eq!(stored_session(&b, info.jti).await, settled);
        // Session expiry equals the fixed binding deadline. Exercise their combined boundary.
        let just_before = Duration::from_secs(deadline - 1);
        let proof = key.proof(
            &endpoint,
            just_before,
            &format!("last-valid-{index}"),
            Some(peer.nonce()),
        );
        let final_tokens = issue(
            &b,
            &client,
            bound::refresh_request(&tokens),
            &[&proof],
            &peer,
            just_before,
        )
        .await
        .unwrap();
        assert_eq!(final_tokens.expires_in, 1);
        assert_eq!(final_tokens.refresh_token, tokens.refresh_token);
        assert_eq!(stored_session(&b, info.jti).await, settled);
        let proof = key.proof(
            &endpoint,
            Duration::from_secs(deadline),
            &format!("expired-{index}"),
            Some(peer.nonce()),
        );
        assert!(matches!(
            issue(
                &b,
                &client,
                bound::refresh_request(&tokens),
                &[&proof],
                &peer,
                Duration::from_secs(deadline)
            )
            .await,
            Err(BoundTokenError::OAuth2(Oauth2Error::InvalidGrant))
        ));
        assert_eq!(stored_session(&b, info.jti).await, settled);
    }
}

#[idm_test(oauth2_dcr_test_fixture = true)]
async fn interactive_unsolicited_proof_header_dispatcher_never_bypasses_validation(
    idms: &IdmServer,
    _delayed: &mut IdmServerDelayed,
) {
    let ct = duration_from_epoch_now();
    let logins = setup(idms, ct).await;
    enable_profiles(idms, &logins, set([DynamicProfile::Interactive]), ct).await;
    let client = registration(idms, &metadata(), ct).await.unwrap().client_id;
    let pkce = PkceS256Secret::default();
    let request = authorisation(&client, "read", &pkce);
    let code = approve_captured(idms, &logins, &request, &DpopJktCapture::Absent, ct).await;
    let token_request = AccessTokenRequest {
        client_post_auth: (client.as_str(), None).into(),
        grant_type: code_grant(&code, &pkce),
    };
    let initial = sessions(idms).await;
    let mut tx = idms.proxy_write(ct).await.unwrap();
    assert!(matches!(
        tx.check_oauth2_token_exchange_with_dpop(
            &ClientAuthInfo::none(),
            &token_request,
            &[b"malformed".to_vec()],
            ct
        ),
        Err(BoundTokenError::InvalidDpopProof)
    ));
    assert_eq!(writer_sessions(&mut tx), initial);
    drop(tx);
    assert_eq!(sessions(idms).await, initial);
    let tx = idms.proxy_read().await.unwrap();
    let endpoint = tx
        .oauth2rs
        .inner
        .rs_from_uuid(&SERVICE)
        .unwrap()
        .token_endpoint
        .clone();
    let nonce = tx.oauth2_relay_identity().dpop_nonce.unwrap();
    drop(tx);
    let key = dpop::TestKey::new();
    let proof = key.proof(&endpoint, ct, "unsolicited-dispatch", Some(&nonce));
    let mut tx = idms.proxy_write(ct).await.unwrap();
    let tokens = tx
        .check_oauth2_token_exchange_with_dpop(
            &ClientAuthInfo::none(),
            &token_request,
            &[proof.into_bytes()],
            ct,
        )
        .unwrap();
    assert!(tokens.refresh_token.is_none());
    tx.commit().unwrap();
    let code = approve_captured(idms, &logins, &request, &DpopJktCapture::Absent, ct).await;
    let mut tx = idms.proxy_write(ct).await.unwrap();
    let tokens = tx
        .check_oauth2_token_exchange_with_dpop(
            &ClientAuthInfo::none(),
            &AccessTokenRequest {
                client_post_auth: (client.as_str(), None).into(),
                grant_type: code_grant(&code, &pkce),
            },
            &[],
            ct,
        )
        .unwrap();
    assert!(tokens.refresh_token.is_none());
    tx.commit().unwrap();
    assert!(sessions(idms).await.values().all(|session| session
        .dynamic
        .as_ref()
        .unwrap()
        .binding
        .is_none()));
}
