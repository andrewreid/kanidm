//! Reconstruct the actual service over its unchanged database and keys. This
//! models a new process over retained/restored state, not a copied running VM.
use super::super::super::bound::BoundTokenError;
use super::endpoint::submit;
use super::*;

async fn decode_code(server: &IdmServer, code: &str) -> Code {
    let tx = server.proxy_read().await.unwrap();
    let rs = tx.oauth2rs.inner.rs_from_uuid(&SERVICE).unwrap();
    rs.key_object
        .jwe_decrypt(&JweCompact::from_str(code).unwrap())
        .unwrap()
        .from_json()
        .unwrap()
}

// Alter only synthetic protected test material, through the same established
// serialization and resource-server encryption used for approval.
async fn with_process(
    server: &IdmServer,
    code: &str,
    process: Option<serde_json::Value>,
    ct: Duration,
) -> String {
    let tx = server.proxy_read().await.unwrap();
    let rs = tx.oauth2rs.inner.rs_from_uuid(&SERVICE).unwrap();
    let mut payload: serde_json::Value = rs
        .key_object
        .jwe_decrypt(&JweCompact::from_str(code).unwrap())
        .unwrap()
        .from_json()
        .unwrap();
    let fields = payload.as_object_mut().unwrap();
    match process {
        Some(process) => fields.insert("approval_process".to_string(), process),
        None => fields.remove("approval_process"),
    };
    rs.key_object
        .jwe_a256gcm_encrypt(&JweBuilder::into_json(&payload).unwrap().build(), ct)
        .unwrap()
        .to_string()
}

async fn endpoint(server: &IdmServer) -> Url {
    server
        .proxy_read()
        .await
        .unwrap()
        .oauth2rs
        .inner
        .rs_from_uuid(&SERVICE)
        .unwrap()
        .token_endpoint
        .clone()
}

async fn nonce(
    server: &IdmServer,
    client: &str,
    request: GrantTypeReq,
    key: &dpop::TestKey,
    ct: Duration,
) -> String {
    let proof = key.proof(&endpoint(server).await, ct, "challenge", None);
    let result = submit(server, client, request, &[proof.into_bytes()], ct).await;
    let Err(BoundTokenError::UseDpopNonce(nonce)) = result else {
        panic!("expected nonce challenge")
    };
    nonce
}

#[qs_pair_test(oauth2_dcr_test_fixture = true)]
async fn restart_abandons_pending_codes_but_preserves_settled_refresh_and_manual_codes(
    server_a: &QueryServer,
    server_b: &QueryServer,
) {
    let ct = duration_from_epoch_now();
    let (a, b, logins) = replicas(server_a, server_b, ct).await;
    enable(&a, &logins, SERVICE, [SAM], ct).await;
    let client = register(&a, ct).await;
    let pkce = PkceS256Secret::default();
    let unbound = approve(&a, &logins.sam, &client, "read", &pkce, ct).await;
    let bound = service::bound_code(&a, &logins, &client, &pkce, ct).await;
    let unbound_code = decode_code(&a, &unbound).await;
    let bound_code = decode_code(&a, &bound).await;
    let unbound_pending = stored_session(&a, unbound_code.grant).await;
    let bound_pending = stored_session(&a, bound_code.grant).await;
    let manual = manual_code(&a, &logins.sam, ct).await;
    let settled_code = service::bound_code(&a, &logins, &client, &pkce, ct).await;
    let settled_id = decode_code(&a, &settled_code).await.grant;
    let key = dpop::TestKey::new();
    let old_nonce = nonce(&a, &client, code_grant(&settled_code, &pkce), &key, ct).await;
    let endpoint = endpoint(&a).await;
    let proof = key.proof(&endpoint, ct, "settle", Some(&old_nonce));
    let tokens = submit(
        &a,
        &client,
        code_grant(&settled_code, &pkce),
        &[proof.into_bytes()],
        ct,
    )
    .await
    .unwrap();
    let active = stored_session(&a, settled_id).await;
    let host = a.proxy_write(ct).await.unwrap().qs_write.get_server_uuid();
    drop(a);

    // Same database, writer SID and persisted RS key; only service-lifetime
    // state is reconstructed. Decryption still works but cannot authorize use.
    let a = replica(server_a).await;
    assert_eq!(
        a.proxy_write(ct).await.unwrap().qs_write.get_server_uuid(),
        host
    );
    assert_eq!(
        decode_code(&a, &bound).await.approval_process,
        bound_code.approval_process
    );
    let fresh = service::bound_code(&a, &logins, &client, &pkce, ct).await;
    assert_ne!(
        decode_code(&a, &fresh).await.approval_process,
        bound_code.approval_process
    );
    assert!(matches!(
        token(&a, &client, code_grant(&unbound, &pkce), ct).await,
        Err(Oauth2Error::InvalidGrant)
    ));
    // Old approval is denied even before a nonce challenge.
    assert!(matches!(
        submit(&a, &client, code_grant(&bound, &pkce), &[], ct).await,
        Err(BoundTokenError::OAuth2(Oauth2Error::InvalidGrant))
    ));
    let fresh_nonce = nonce(&a, &client, code_grant(&fresh, &pkce), &key, ct).await;
    assert_ne!(fresh_nonce, old_nonce);
    let proof = key.proof(&endpoint, ct, "fresh-process", Some(&fresh_nonce));
    assert!(matches!(
        submit(
            &a,
            &client,
            code_grant(&unbound, &pkce),
            &[proof.as_bytes().to_vec()],
            ct
        )
        .await,
        Err(BoundTokenError::OAuth2(Oauth2Error::InvalidGrant))
    ));
    assert!(matches!(
        submit(
            &a,
            &client,
            code_grant(&bound, &pkce),
            &[proof.as_bytes().to_vec()],
            ct
        )
        .await,
        Err(BoundTokenError::OAuth2(Oauth2Error::InvalidGrant))
    ));
    assert_eq!(
        stored_session(&a, unbound_code.grant).await,
        unbound_pending
    );
    assert_eq!(stored_session(&a, bound_code.grant).await, bound_pending);
    // Rejection never reserves this fresh proof. New-process approval works.
    submit(
        &a,
        &client,
        code_grant(&fresh, &pkce),
        &[proof.into_bytes()],
        ct,
    )
    .await
    .unwrap();
    let fresh = approve(&a, &logins.sam, &client, "read", &pkce, ct).await;
    token(&a, &client, code_grant(&fresh, &pkce), ct)
        .await
        .unwrap();
    token(&a, "service", manual, ct).await.unwrap();

    let proof = key.proof(&endpoint, ct, "restart-refresh", Some(&fresh_nonce));
    let renewed = submit(
        &a,
        &client,
        refresh_request(&tokens),
        &[proof.into_bytes()],
        ct,
    )
    .await
    .unwrap();
    assert!(renewed.refresh_token == tokens.refresh_token);
    assert_eq!(stored_session(&a, settled_id).await, active);
    replicate(&a, &b, ct).await;
    let peer_nonce = nonce(&b, &client, refresh_request(&tokens), &key, ct).await;
    let proof = key.proof(&endpoint, ct, "peer-refresh", Some(&peer_nonce));
    let renewed = submit(
        &b,
        &client,
        refresh_request(&tokens),
        &[proof.into_bytes()],
        ct,
    )
    .await
    .unwrap();
    assert!(renewed.refresh_token == tokens.refresh_token);
    assert_eq!(stored_session(&b, settled_id).await, active);
}

#[qs_pair_test(oauth2_dcr_test_fixture = true)]
async fn restart_preserves_settled_unbound_code_reuse_revocation(
    server_a: &QueryServer,
    server_b: &QueryServer,
) {
    let ct = duration_from_epoch_now();
    let (a, _, logins) = replicas(server_a, server_b, ct).await;
    enable(&a, &logins, SERVICE, [SAM], ct).await;
    let client = register(&a, ct).await;
    let pkce = PkceS256Secret::default();
    let code = approve(&a, &logins.sam, &client, "read", &pkce, ct).await;
    let grant = decode_code(&a, &code).await.grant;
    let tokens = token(&a, &client, code_grant(&code, &pkce), ct)
        .await
        .unwrap();
    assert!(!stored_session(&a, grant).await.dynamic.unwrap().pending);
    drop(a);

    let a = replica(server_a).await;
    assert!(is_active(&a, &tokens, ct).await);
    assert!(matches!(
        token(&a, &client, code_grant(&code, &pkce), ct).await,
        Err(Oauth2Error::InvalidGrant)
    ));
    assert!(matches!(
        stored_session(&a, grant).await.state,
        SessionState::RevokedAt(_)
    ));
    assert!(!is_active(&a, &tokens, ct).await);
}

#[qs_pair_test(oauth2_dcr_test_fixture = true)]
async fn required_process_field_denies_legacy_and_wrong_codes_without_consuming_proof(
    server_a: &QueryServer,
    server_b: &QueryServer,
) {
    let ct = duration_from_epoch_now();
    let (a, _, logins) = replicas(server_a, server_b, ct).await;
    enable(&a, &logins, SERVICE, [SAM], ct).await;
    let client = register(&a, ct).await;
    let pkce = PkceS256Secret::default();
    let unbound = approve(&a, &logins.sam, &client, "read", &pkce, ct).await;
    let bound = service::bound_code(&a, &logins, &client, &pkce, ct).await;
    let unbound_id = decode_code(&a, &unbound).await.grant;
    let bound_id = decode_code(&a, &bound).await.grant;
    let unbound_pending = stored_session(&a, unbound_id).await;
    let bound_pending = stored_session(&a, bound_id).await;
    let key = dpop::TestKey::new();
    let nonce = nonce(&a, &client, code_grant(&bound, &pkce), &key, ct).await;
    let proof = key.proof(&endpoint(&a).await, ct, "unchanged-proof", Some(&nonce));
    // Reloading policy must not abandon approval in the same service lifetime.
    let mut tx = a.proxy_write(ct).await.unwrap();
    tx.qs_write
        .internal_modify_uuid(
            SERVICE,
            &ModifyList::new_purge_and_set(
                Attribute::DisplayName,
                Value::new_utf8s("Renamed service"),
            ),
        )
        .unwrap();
    assert!(tx.qs_write.get_changed_oauth2());
    tx.commit().unwrap();
    for (process, expected) in [
        (None, Oauth2Error::InvalidRequest),
        (Some(serde_json::Value::Null), Oauth2Error::InvalidRequest),
        (
            Some(serde_json::json!(Uuid::new_v4())),
            Oauth2Error::InvalidGrant,
        ),
    ] {
        let unbound = with_process(&a, &unbound, process.clone(), ct).await;
        let bound = with_process(&a, &bound, process, ct).await;
        assert!(matches!(
            token(&a, &client, code_grant(&unbound, &pkce), ct).await,
            Err(error) if error == expected
        ));
        for headers in [vec![], vec![proof.as_bytes().to_vec()]] {
            assert!(matches!(
                submit(&a, &client, code_grant(&bound, &pkce), &headers, ct).await,
                Err(BoundTokenError::OAuth2(error)) if error == expected
            ));
        }
        assert_eq!(stored_session(&a, unbound_id).await, unbound_pending);
        assert_eq!(stored_session(&a, bound_id).await, bound_pending);
    }
    // Positive controls use the same re-encryption helper as the denials.
    let process = decode_code(&a, &bound).await.approval_process;
    let bound = with_process(&a, &bound, Some(serde_json::json!(process)), ct).await;
    submit(
        &a,
        &client,
        code_grant(&bound, &pkce),
        &[proof.into_bytes()],
        ct,
    )
    .await
    .unwrap();
    let process = decode_code(&a, &unbound).await.approval_process;
    let unbound = with_process(&a, &unbound, Some(serde_json::json!(process)), ct).await;
    token(&a, &client, code_grant(&unbound, &pkce), ct)
        .await
        .unwrap();
}
