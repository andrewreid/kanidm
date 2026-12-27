use super::super::bound::ProofReservations;
use super::*;

mod endpoint;
mod incarnation;
pub(super) mod service;

async fn deciding(idms: &IdmServer, ct: Duration) -> ProofReservations {
    ProofReservations::new(
        idms.proxy_write(ct)
            .await
            .unwrap()
            .qs_write
            .get_server_uuid(),
    )
}

async fn issue(
    server: &IdmServer,
    deciding: &ProofReservations,
    client: &str,
    grant_type: GrantTypeReq,
    proofs: &[&str],
    ct: Duration,
) -> Result<AccessTokenResponse, Oauth2Error> {
    let request = AccessTokenRequest {
        grant_type,
        client_post_auth: (client, None).into(),
    };
    let mut tx = server.proxy_write(ct).await.unwrap();
    let result =
        tx.check_oauth2_bound_token(&ClientAuthInfo::none(), &request, proofs, deciding, ct);
    if matches!(result, Ok(_) | Err(Oauth2Error::InvalidGrant)) {
        tx.commit().unwrap();
    }
    result
}

pub(super) fn refresh_request(tokens: &AccessTokenResponse) -> GrantTypeReq {
    GrantTypeReq::RefreshToken {
        resource: Vec::new(),
        refresh_token: tokens.refresh_token.clone().unwrap(),
        scope: None,
    }
}

#[qs_pair_test(oauth2_dcr_test_fixture = true)]
async fn bound_refresh_with_preselected_key(server_a: &QueryServer, server_b: &QueryServer) {
    exercise(server_a, server_b, true).await;
}

#[qs_pair_test(oauth2_dcr_test_fixture = true)]
async fn bound_refresh_with_key_at_exchange(server_a: &QueryServer, server_b: &QueryServer) {
    exercise(server_a, server_b, false).await;
}

async fn exercise(server_a: &QueryServer, server_b: &QueryServer, prebound: bool) {
    let ct = duration_from_epoch_now();
    let (a, b, logins) = replicas(server_a, server_b, ct).await;
    let owner = deciding(&a, ct).await;
    let peer = deciding(&b, ct).await;
    enable(&a, &logins, SERVICE, [SAM], ct).await;
    let client = register(&a, ct).await;
    let pkce = PkceS256Secret::default();
    let request = authorisation(&client, "read", &pkce);
    let key = dpop::TestKey::new();
    let other = dpop::TestKey::new();
    let encoded = general_purpose::URL_SAFE_NO_PAD.encode(key.jkt());
    let jkt = prebound.then_some(encoded.as_str());
    let ident = ident(&a, &logins.sam, ct).await;
    let mut tx = a.proxy_read().await.unwrap();
    let rs = tx.oauth2rs.inner.rs_from_uuid(&SERVICE).unwrap();
    let endpoint = rs.token_endpoint.clone();
    let deadline = ct.as_secs() + u64::from(rs.refresh_token_expiry);
    for malformed in [&["bad"][..], &[encoded.as_str(), encoded.as_str()][..]] {
        assert!(matches!(
            tx.check_oauth2_bound_authorisation(&ident, &request, malformed, ct),
            Err(Oauth2Error::InvalidRequest)
        ));
    }
    let consent =
        consent_token(tx.check_oauth2_bound_authorisation(&ident, &request, jkt.as_slice(), ct));
    drop(tx);
    let code = permit(&a, &logins.sam, &consent, ct).await.unwrap();
    replicate(&a, &b, ct).await;
    let page = list(
        &b,
        &logins.admin,
        Some(registration_of(&client)),
        false,
        None,
        2,
        ct,
    )
    .await;
    let grant = page.grants[0].grant;
    let pending = stored_session(&a, grant).await;
    let binding = pending.dynamic.as_ref().unwrap().binding.unwrap();
    assert_eq!(binding.deadline, deadline);
    assert_eq!(binding.jkt, prebound.then_some(key.jkt()));
    assert_eq!(stored_session(&b, grant).await, pending);

    let ct = ct + Duration::from_secs(7);
    let exchange = || code_grant(&code, &pkce);
    let proof = key.proof(&endpoint, ct, "exchange", Some(owner.nonce()));
    let wrong = other.proof(&endpoint, ct, "exchange", Some(owner.nonce()));
    assert!(token(&a, &client, exchange(), ct).await.is_err());
    assert!(issue(&a, &owner, &client, exchange(), &[], ct)
        .await
        .is_err());
    if prebound {
        assert!(issue(&a, &owner, &client, exchange(), &[&wrong], ct)
            .await
            .is_err());
    }
    assert_eq!(stored_session(&a, grant).await, pending);
    let peer_code = key.proof(&endpoint, ct, "peer-code", Some(peer.nonce()));
    assert!(issue(&b, &peer, &client, exchange(), &[&peer_code], ct)
        .await
        .is_err());
    assert_eq!(stored_session(&b, grant).await, pending);

    // Lose the database transaction after generating a response. The code
    // remains pending but its proof is already spent outside that transaction.
    let aborted = key.proof(&endpoint, ct, "aborted", Some(owner.nonce()));
    let mut tx = a.proxy_write(ct).await.unwrap();
    let token_request = AccessTokenRequest {
        grant_type: exchange(),
        client_post_auth: (client.as_str(), None).into(),
    };
    tx.check_oauth2_bound_token(
        &ClientAuthInfo::none(),
        &token_request,
        &[&aborted],
        &owner,
        ct,
    )
    .unwrap();
    drop(tx);
    assert!(issue(&a, &owner, &client, exchange(), &[&aborted], ct)
        .await
        .is_err());
    assert_eq!(stored_session(&a, grant).await, pending);

    // Target indicators are denied before code/proof consumption until an
    // audience policy exists. The following request reuses this exact proof.
    let mut targeted = exchange();
    let GrantTypeReq::AuthorizationCode { resource, .. } = &mut targeted else {
        unreachable!();
    };
    *resource = vec![
        "https://resource.invalid".to_string(),
        "malformed".to_string(),
    ];
    assert!(matches!(
        issue(&a, &owner, &client, targeted, &[&proof], ct).await,
        Err(Oauth2Error::InvalidTarget)
    ));
    assert_eq!(stored_session(&a, grant).await, pending);

    let tokens = issue(&a, &owner, &client, exchange(), &[&proof], ct)
        .await
        .unwrap();
    let active = stored_session(&a, grant).await;
    let settled = active.dynamic.as_ref().unwrap();
    assert!(!settled.pending);
    assert_eq!(settled.binding.unwrap().jkt, Some(key.jkt()));
    assert_eq!(
        active.state.expires().unwrap().unix_timestamp(),
        deadline as i64
    );
    let again = key.proof(&endpoint, ct, "second", Some(owner.nonce()));
    assert!(issue(&a, &owner, &client, exchange(), &[&again], ct)
        .await
        .is_err());
    assert_eq!(stored_session(&a, grant).await, active);

    let refresh = || refresh_request(&tokens);
    let proof = key.proof(&endpoint, ct, "refresh", Some(peer.nonce()));
    assert!(issue(&b, &peer, &client, refresh(), &[&proof], ct)
        .await
        .is_err());
    assert_eq!(stored_session(&b, grant).await, pending);
    replicate(&a, &b, ct).await;
    assert_eq!(stored_session(&b, grant).await, active);
    let wrong = other.proof(&endpoint, ct, "refresh", Some(peer.nonce()));
    assert!(token(&a, &client, refresh(), ct).await.is_err());
    assert!(issue(&b, &peer, &client, refresh(), &[], ct).await.is_err());
    assert!(issue(&b, &peer, &client, refresh(), &[&wrong], ct)
        .await
        .is_err());
    assert_eq!(stored_session(&b, grant).await, active);
    assert!(issue(&a, &owner, &client, refresh(), &[&proof], ct)
        .await
        .is_err());
    assert!(issue(&a, &peer, &client, refresh(), &[&proof], ct)
        .await
        .is_err());
    let no_nonce = key.proof(&endpoint, ct, "no-nonce", None);
    assert!(issue(&b, &peer, &client, refresh(), &[&no_nonce], ct)
        .await
        .is_err());
    let mut targeted = refresh();
    let GrantTypeReq::RefreshToken { resource, .. } = &mut targeted else {
        unreachable!();
    };
    *resource = vec!["https://resource.invalid".to_string()];
    assert!(matches!(
        issue(&b, &peer, &client, targeted, &[&proof], ct).await,
        Err(Oauth2Error::InvalidTarget)
    ));
    assert_eq!(stored_session(&b, grant).await, active);
    // Same stable refresh token and exact proof still succeed afterward.
    let renewed = issue(&b, &peer, &client, refresh(), &[&proof], ct)
        .await
        .unwrap();
    assert!(renewed.refresh_token == tokens.refresh_token);
    assert!(is_active(&b, &renewed, ct).await);
    assert!(issue(&b, &peer, &client, refresh(), &[&proof], ct)
        .await
        .is_err());
    assert_eq!(stored_session(&b, grant).await, active);
    assert_eq!(stored_session(&a, grant).await, active);

    let restarted = deciding(&b, ct).await;
    assert!(issue(&b, &restarted, &client, refresh(), &[&proof], ct)
        .await
        .is_err());
    let late = Duration::from_secs(deadline - 2);
    let fresh = key.proof(&endpoint, late, "late", Some(restarted.nonce()));
    let last = issue(&b, &restarted, &client, refresh(), &[&fresh], late)
        .await
        .unwrap();
    assert_eq!(last.expires_in, 2);
    assert!(last.refresh_token == tokens.refresh_token);
    let expired = Duration::from_secs(deadline);
    let fresh = key.proof(&endpoint, expired, "expired", Some(restarted.nonce()));
    assert!(
        issue(&b, &restarted, &client, refresh(), &[&fresh], expired)
            .await
            .is_err()
    );
    assert_eq!(stored_session(&b, grant).await, active);
    assert_eq!(stored_session(&a, grant).await, active);
}
