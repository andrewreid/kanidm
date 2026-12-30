use super::super::{
    adfs::tests::{
        apple, at, code, code_grant, consent, exchange, is_active, modify, refresh_grant, setup,
        standard_exchange, APPLE_MAIL, APPLE_REDIRECT, NOW,
    },
    tests::UUID_TESTGROUP,
    AccessTokenResponse, AuthoriseTransaction, GrantTypeReq, PkceS256Secret, TokenRevokeRequest,
    OAUTH2_ACCESS_TOKEN_EXPIRY,
};
use super::*;
use crate::{
    credential::Credential,
    idm::{
        account::DestroySessionTokenEvent,
        server::{IdmServer, IdmServerTransaction},
    },
    repl::proto::ConsumerState,
    testkit::{setup_idm_test, TestConfiguration},
    value::{AuthType, Session, SessionScope},
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use kanidm_lib_crypto::CryptoPolicy;
use kanidm_proto::internal::UserAuthToken;
use serde_json::json;
use std::sync::{Arc, Mutex};

const HOUR: u64 = 3600;
const DAY: u64 = 24 * HOUR;
/// Every session that approves something here ends then.
const LOGIN_END: u64 = NOW + HOUR;
const REDIRECT: &str = "https://demo.example.com/oauth2/result";

#[derive(Clone, Copy, Debug, PartialEq)]
enum Endpoints {
    Standard,
    Adfs,
}
use Endpoints::*;

/// How long grants last, and how long the applications may be idle. That is long enough here not to
/// matter, except in the test for it.
fn client_settings(lifetime: Option<u64>, idle: u64) -> Vec<Modify> {
    let mut changes = vec![
        Modify::Purged(Attribute::OAuth2GrantLifetime),
        Modify::Purged(Attribute::OAuth2RefreshTokenExpiry),
        Modify::Present(
            Attribute::OAuth2RefreshTokenExpiry,
            Value::Uint32(idle as u32),
        ),
    ];
    changes.extend(lifetime.map(|seconds| {
        Modify::Present(
            Attribute::OAuth2GrantLifetime,
            Value::Uint32(seconds as u32),
        )
    }));
    changes
}

fn policy(limit: Option<u64>) -> Vec<Modify> {
    let mut changes = vec![Modify::Purged(Attribute::OAuth2GrantLifetimeLimit)];
    changes.extend(limit.map(|seconds| {
        Modify::Present(
            Attribute::OAuth2GrantLifetimeLimit,
            Value::Uint32(seconds as u32),
        )
    }));
    changes
}

struct Test<'a> {
    idms: &'a IdmServer,
    /// The session that approved the last grant.
    uat: Mutex<UserAuthToken>,
    client: Uuid,
}

impl<'a> Test<'a> {
    async fn new(idms: &'a IdmServer, lifetime: Option<u64>, limit: Option<u64>) -> Self {
        let (uat, client) = setup(idms).await;
        let mut changes = client_settings(lifetime, 365 * DAY);
        let scopes = ["mail", "email"].map(String::from).into();
        changes.push(Modify::Present(
            Attribute::OAuth2RsScopeMap,
            Value::new_oauthscopemap(UUID_IDM_ALL_PERSONS, scopes).unwrap(),
        ));
        modify(idms, client, changes).await;
        modify(idms, UUID_IDM_ALL_ACCOUNTS, policy(limit)).await;
        Test {
            idms,
            uat: Mutex::new(uat),
            client,
        }
    }

    fn uat(&self) -> UserAuthToken {
        self.uat.lock().unwrap().clone()
    }

    /// Start a new session, and approve the application with it.
    async fn sign_in(&self, endpoints: Endpoints) -> AccessTokenResponse {
        let mut uat = self.uat();
        uat.session_id = Uuid::new_v4();
        *self.uat.lock().unwrap() = uat.clone();
        let cred_id = self
            .person()
            .await
            .get_ava_single_credential(Attribute::PrimaryCredential)
            .unwrap()
            .uuid;
        let session = Session {
            label: "label".to_string(),
            state: SessionState::ExpiresAt(uat.expiry.unwrap()),
            issued_at: OffsetDateTime::UNIX_EPOCH + at(NOW),
            issued_by: IdentityId::Internal(UUID_SYSTEM),
            cred_id,
            scope: SessionScope::ReadWrite,
            type_: AuthType::Passkey,
            ext_metadata: Default::default(),
        };
        let changes = vec![
            Modify::Present(
                Attribute::UserAuthTokenSession,
                Value::Session(uat.session_id, session),
            ),
            Modify::Purged(Attribute::OAuth2ConsentScopeMap),
        ];
        self.change_person(NOW, changes).await;

        match endpoints {
            Adfs => {
                let code = code(self.idms, &uat, &apple(&[])).await;
                exchange(
                    self.idms,
                    APPLE_MAIL,
                    code_grant(&code, APPLE_REDIRECT, None),
                    at(NOW),
                )
                .await
            }
            Standard => {
                let secret = PkceS256Secret::default();
                let request = serde_json::from_value(json!({
                    "response_type": "code",
                    "client_id": "test_resource_server",
                    "redirect_uri": REDIRECT,
                    "scope": "openid groups email mail",
                    "code_challenge": URL_SAFE_NO_PAD.encode(secret.to_challenge()),
                    "code_challenge_method": "S256",
                }))
                .unwrap();
                let transaction = AuthoriseTransaction::new(request, at(NOW));
                let (_, _, location) = consent(self.idms, &uat, &transaction).await;
                let code = location
                    .query_pairs()
                    .find_map(|(key, value)| (key == "code").then(|| value.into_owned()))
                    .unwrap();
                standard_exchange(
                    self.idms,
                    "test_resource_server",
                    code_grant(&code, REDIRECT, Some(secret.verifier())),
                    at(NOW),
                )
                .await
            }
        }
        .unwrap()
    }

    async fn refresh(
        &self,
        endpoints: Endpoints,
        tokens: &AccessTokenResponse,
        ct: u64,
    ) -> Result<AccessTokenResponse, Oauth2Error> {
        let grant = refresh_grant(tokens);
        match endpoints {
            Adfs => exchange(self.idms, APPLE_MAIL, grant, at(ct)).await,
            Standard => standard_exchange(self.idms, "test_resource_server", grant, at(ct)).await,
        }
    }

    async fn assert_ended(&self, endpoints: Endpoints, tokens: &AccessTokenResponse, ct: u64) {
        assert_eq!(
            self.refresh(endpoints, tokens, ct).await.unwrap_err(),
            Oauth2Error::InvalidGrant,
            "{endpoints:?}"
        );
    }

    async fn person(&self) -> Arc<EntrySealedCommitted> {
        self.idms
            .proxy_read()
            .await
            .unwrap()
            .qs_read
            .internal_search_uuid(UUID_TESTPERSON_1)
            .unwrap()
    }

    async fn login_state(&self) -> Option<SessionState> {
        self.person()
            .await
            .get_ava_as_session_map(Attribute::UserAuthTokenSession)
            .and_then(|sessions| sessions.get(&self.uat().session_id))
            .map(|session| session.state.clone())
    }

    /// Change the person, which also cleans up their sessions.
    async fn touch(&self, ct: u64) {
        self.change_person(
            ct,
            vec![
                Modify::Purged(Attribute::Description),
                Modify::Present(Attribute::Description, Value::new_utf8s("changed")),
            ],
        )
        .await
    }

    async fn change_person(&self, ct: u64, changes: Vec<Modify>) {
        let mut tx = self.idms.proxy_write(at(ct)).await.unwrap();
        tx.qs_write
            .internal_modify_uuid(UUID_TESTPERSON_1, &ModifyList::new_list(changes))
            .unwrap();
        tx.commit().unwrap();
    }
}

/// Without the setting, a grant still ends with the session, and nothing new is stored.
#[idm_test]
async fn default_is_unchanged(idms: &IdmServer, _idms_delayed: &mut IdmServerDelayed) {
    // The policy alone allows nothing.
    let test = Test::new(idms, None, Some(90 * DAY)).await;
    let mut grants = Vec::new();
    for endpoints in [Standard, Adfs] {
        let tokens = test.sign_in(endpoints).await;
        let tokens = test.refresh(endpoints, &tokens, LOGIN_END - 60).await;
        grants.push((endpoints, tokens.unwrap()));
    }
    let person = test.person().await;
    let sessions = person
        .get_ava_as_oauth2session_map(Attribute::OAuth2Session)
        .unwrap();
    assert_eq!(sessions.len(), 2);
    assert!(sessions.values().all(|s| s.authorised_at.is_none()));

    // A setting from later doesn't extend them either.
    let changes = client_settings(Some(90 * DAY), 365 * DAY);
    modify(idms, test.client, changes).await;
    test.touch(LOGIN_END).await;
    assert!(matches!(
        test.login_state().await,
        Some(SessionState::RevokedAt(_))
    ));
    for (endpoints, tokens) in grants {
        test.assert_ended(endpoints, &tokens, LOGIN_END).await;
    }
}

/// The grant outlives the session, but not its own end.
#[idm_test]
async fn outlives_the_session(idms: &IdmServer, _idms_delayed: &mut IdmServerDelayed) {
    let test = Test::new(idms, Some(30 * DAY), Some(90 * DAY)).await;
    for endpoints in [Standard, Adfs] {
        let mut tokens = test.sign_in(endpoints).await;
        for day in 1..30 {
            // Every change of the person cleans up their sessions.
            test.touch(NOW + day * DAY).await;
            tokens = test
                .refresh(endpoints, &tokens, NOW + day * DAY + 1)
                .await
                .unwrap();
            assert_eq!(tokens.expires_in, OAUTH2_ACCESS_TOKEN_EXPIRY);
            assert!(is_active(idms, &tokens, at(NOW + day * DAY + 2)).await);
        }
        // Nobody can use the expired session to sign in.
        assert_eq!(
            test.login_state().await,
            Some(SessionState::ExpiresAt(
                OffsetDateTime::UNIX_EPOCH + at(LOGIN_END)
            ))
        );
        let mut tx = idms.proxy_read().await.unwrap();
        assert!(tx
            .process_uat_to_identity(&test.uat(), at(LOGIN_END + 1), Source::Internal)
            .is_err());
        drop(tx);

        // The last tokens end with the grant.
        let end = NOW + 30 * DAY;
        let last = test.refresh(endpoints, &tokens, end - 60).await.unwrap();
        assert_eq!(last.expires_in, 60);
        if endpoints == Adfs {
            assert_eq!(last.refresh_token_expires_in, Some(60));
        }
        assert!(is_active(idms, &last, at(end - 1)).await);
        assert!(!is_active(idms, &last, at(end)).await);
        test.assert_ended(endpoints, &last, end).await;
    }
    // Nothing needs the session now.
    test.touch(NOW + 30 * DAY + HOUR).await;
    assert!(matches!(
        test.login_state().await,
        Some(SessionState::RevokedAt(_))
    ));
}

/// The policy of the person decides how long a grant may outlive the session.
#[idm_test]
async fn stricter_policy_wins(idms: &IdmServer, _idms_delayed: &mut IdmServerDelayed) {
    let test = Test::new(idms, Some(30 * DAY), None).await;
    for endpoints in [Standard, Adfs] {
        // The default policy limits sessions, so it doesn't allow more.
        modify(idms, UUID_IDM_ALL_ACCOUNTS, policy(None)).await;
        let tokens = test.sign_in(endpoints).await;
        let tokens = test
            .refresh(endpoints, &tokens, LOGIN_END - 60)
            .await
            .unwrap();
        assert_eq!(tokens.expires_in, 60);
        test.assert_ended(endpoints, &tokens, LOGIN_END).await;

        // A policy can allow less than the client, and counts from the approval.
        modify(idms, UUID_IDM_ALL_ACCOUNTS, policy(Some(3 * DAY))).await;
        let tokens = test.sign_in(endpoints).await;
        let end = NOW + 3 * DAY;
        let tokens = test.refresh(endpoints, &tokens, end - 60).await.unwrap();
        assert_eq!(tokens.expires_in, 60);
        test.assert_ended(endpoints, &tokens, end).await;

        // It never shortens a grant to less than the session.
        modify(idms, UUID_IDM_ALL_ACCOUNTS, policy(Some(HOUR / 2))).await;
        let tokens = test.sign_in(endpoints).await;
        assert!(test
            .refresh(endpoints, &tokens, LOGIN_END - 60)
            .await
            .is_ok());
    }

    // Another group with a limit for sessions and none for grants stops this for its members.
    modify(idms, UUID_IDM_ALL_ACCOUNTS, policy(Some(90 * DAY))).await;
    let tokens = test.sign_in(Standard).await;
    let mut strict = policy(None);
    strict.extend([
        Modify::Present(Attribute::Class, EntryClass::AccountPolicy.to_value()),
        Modify::Present(Attribute::AuthSessionExpiry, Value::Uint32(7 * 86400)),
    ]);
    modify(idms, UUID_TESTGROUP, strict).await;
    test.assert_ended(Standard, &tokens, LOGIN_END).await;
}

/// Current settings count, also for a grant from before a change.
#[idm_test]
async fn settings_change(idms: &IdmServer, _idms_delayed: &mut IdmServerDelayed) {
    let test = Test::new(idms, Some(30 * DAY), Some(90 * DAY)).await;
    for endpoints in [Standard, Adfs] {
        let set =
            async |lifetime| modify(idms, test.client, client_settings(lifetime, 365 * DAY)).await;
        set(Some(30 * DAY)).await;
        let first = test.sign_in(endpoints).await;
        let second = test.sign_in(endpoints).await;

        set(Some(2 * DAY)).await;
        let first = test
            .refresh(endpoints, &first, NOW + 2 * DAY - 60)
            .await
            .unwrap();
        assert_eq!(first.expires_in, 60);
        test.assert_ended(endpoints, &first, NOW + 2 * DAY).await;

        // Without the setting, the session counts again.
        set(None).await;
        test.assert_ended(endpoints, &second, LOGIN_END).await;
        // Zero is the same as none.
        set(Some(0)).await;
        test.assert_ended(endpoints, &second, LOGIN_END).await;
        // It can also be shorter than the session.
        set(Some(HOUR / 2)).await;
        let third = test.sign_in(endpoints).await;
        test.assert_ended(endpoints, &third, NOW + HOUR / 2).await;
    }
}

/// The idle limit is separate.
#[idm_test]
async fn idle_applications(idms: &IdmServer, _idms_delayed: &mut IdmServerDelayed) {
    let test = Test::new(idms, Some(30 * DAY), Some(90 * DAY)).await;
    modify(idms, test.client, client_settings(Some(30 * DAY), 2 * DAY)).await;
    for endpoints in [Standard, Adfs] {
        let tokens = test.sign_in(endpoints).await;
        let tokens = test
            .refresh(endpoints, &tokens, NOW + 2 * DAY - 1)
            .await
            .unwrap();
        test.assert_ended(endpoints, &tokens, NOW + 4 * DAY).await;
    }
}

/// Everything that ends a grant before its time, also after the session has expired.
#[idm_test]
async fn early_ends(idms: &IdmServer, _idms_delayed: &mut IdmServerDelayed) {
    let test = Test::new(idms, Some(30 * DAY), Some(90 * DAY)).await;
    let late = NOW + 5 * DAY;
    let sign_in = async |endpoints| {
        let tokens = test.sign_in(endpoints).await;
        test.touch(late).await;
        test.refresh(endpoints, &tokens, late).await.unwrap()
    };
    let assert_ended = async |endpoints, tokens: &AccessTokenResponse| {
        assert!(!is_active(idms, tokens, at(late + 2)).await);
        test.assert_ended(endpoints, tokens, late + 2).await;
    };

    for endpoints in [Standard, Adfs] {
        // The application gives it back.
        let tokens = sign_in(endpoints).await;
        let mut tx = idms.proxy_write(at(late + 1)).await.unwrap();
        tx.oauth2_token_revoke(
            &TokenRevokeRequest {
                token: tokens.access_token.clone(),
                token_type_hint: None,
                client_post_auth: Default::default(),
            },
            at(late + 1),
        )
        .unwrap();
        tx.commit().unwrap();
        assert_ended(endpoints, &tokens).await;

        // The account expires.
        let tokens = sign_in(endpoints).await;
        let expire = Value::new_datetime_epoch(at(late + 1));
        test.change_person(
            late + 1,
            vec![Modify::Present(Attribute::AccountExpire, expire)],
        )
        .await;
        assert_ended(endpoints, &tokens).await;
        test.change_person(late + 1, vec![Modify::Purged(Attribute::AccountExpire)])
            .await;
        assert!(test.refresh(endpoints, &tokens, late + 3).await.is_ok());

        // Somebody ends the session, long after it expired.
        let tokens = sign_in(endpoints).await;
        let mut tx = idms.proxy_write(at(late + 1)).await.unwrap();
        tx.account_destroy_session_token(&DestroySessionTokenEvent::new_internal(
            UUID_TESTPERSON_1,
            test.uat().session_id,
        ))
        .unwrap();
        tx.commit().unwrap();
        assert_ended(endpoints, &tokens).await;
    }
}

/// The credential of the session is replaced after the session has expired.
#[idm_test]
async fn changed_credential(idms: &IdmServer, _idms_delayed: &mut IdmServerDelayed) {
    let test = Test::new(idms, Some(30 * DAY), Some(90 * DAY)).await;
    let tokens = [
        (Standard, test.sign_in(Standard).await),
        (Adfs, test.sign_in(Adfs).await),
    ];
    test.touch(LOGIN_END + HOUR).await;
    let new = Credential::new_password_only(
        &CryptoPolicy::minimum(),
        "another_password",
        OffsetDateTime::UNIX_EPOCH,
    )
    .unwrap();
    test.change_person(
        LOGIN_END + HOUR,
        vec![
            Modify::Purged(Attribute::PrimaryCredential),
            Modify::Present(
                Attribute::PrimaryCredential,
                Value::Cred("primary".to_string(), new),
            ),
        ],
    )
    .await;
    for (endpoints, tokens) in tokens {
        test.assert_ended(endpoints, &tokens, LOGIN_END + HOUR + 1)
            .await;
    }
}

/// Refresh tokens still work once, also if the refresh is in the same second or the
/// limits became shorter in between.
#[idm_test]
async fn reuse_is_detected(idms: &IdmServer, _idms_delayed: &mut IdmServerDelayed) {
    let test = Test::new(idms, Some(30 * DAY), Some(90 * DAY)).await;
    for endpoints in [Standard, Adfs] {
        for (seconds, idle) in [
            (0, 365 * DAY),
            (60, 365 * DAY),
            (5 * DAY, 365 * DAY),
            (0, HOUR),
            (60, HOUR),
        ] {
            modify(
                idms,
                test.client,
                client_settings(Some(30 * DAY), 365 * DAY),
            )
            .await;
            let first = test.sign_in(endpoints).await;
            modify(idms, test.client, client_settings(Some(30 * DAY), idle)).await;
            let second = test
                .refresh(endpoints, &first, NOW + seconds)
                .await
                .unwrap();
            let third = test
                .refresh(endpoints, &second, NOW + seconds)
                .await
                .unwrap();
            // The ADFS endpoints accept the previous one for a short time, but not the one before.
            test.assert_ended(endpoints, &first, NOW + seconds + 1)
                .await;
            // Somebody else may have used it, so the grant has ended.
            test.assert_ended(endpoints, &third, NOW + seconds + 1)
                .await;
        }
    }
}

/// A code from the ADFS endpoints still works once, and using it again ends the grant.
#[idm_test]
async fn code_reuse_is_detected(idms: &IdmServer, _idms_delayed: &mut IdmServerDelayed) {
    let test = Test::new(idms, Some(30 * DAY), Some(90 * DAY)).await;
    let code = code(idms, &test.uat(), &apple(&[])).await;
    let grant = || code_grant(&code, APPLE_REDIRECT, None);
    let tokens = exchange(idms, APPLE_MAIL, grant(), at(NOW)).await.unwrap();
    assert_eq!(
        exchange(idms, APPLE_MAIL, grant(), at(NOW + 1))
            .await
            .unwrap_err(),
        Oauth2Error::InvalidGrant
    );
    test.assert_ended(Adfs, &tokens, NOW + 2).await;
}

/// A grant can't keep access that came from a group that the person has left.
#[idm_test]
async fn lost_groups(idms: &IdmServer, _idms_delayed: &mut IdmServerDelayed) {
    let test = Test::new(idms, Some(30 * DAY), Some(90 * DAY)).await;
    let member = PartialValue::Refer(UUID_TESTPERSON_1);
    for endpoints in [Standard, Adfs] {
        let first = test.sign_in(endpoints).await;
        assert!(first.scope.contains("groups"));
        assert!(first.scope.contains("mail"));

        modify(
            idms,
            UUID_TESTGROUP,
            vec![Modify::Removed(Attribute::Member, member.clone())],
        )
        .await;
        let second = test
            .refresh(endpoints, &first, NOW + 2 * DAY)
            .await
            .unwrap();
        assert!(!second.scope.contains("groups"), "{:?}", second.scope);
        assert!(second.scope.contains("mail"));

        // It doesn't come back by itself.
        modify(
            idms,
            UUID_TESTGROUP,
            vec![Modify::Present(
                Attribute::Member,
                Value::ReferN(UUID_TESTPERSON_1),
            )],
        )
        .await;
        let third = test
            .refresh(endpoints, &second, NOW + 3 * DAY)
            .await
            .unwrap();
        assert_eq!(second.scope, third.scope);

        // Asking for it again doesn't help. An application can still ask for less, also for only a
        // supplementary scope, and refresh that.
        if endpoints == Standard {
            let narrow = async |tokens: &AccessTokenResponse, scope: &str| {
                let GrantTypeReq::RefreshToken { refresh_token, .. } = refresh_grant(tokens) else {
                    panic!("expected a refresh");
                };
                let grant = GrantTypeReq::RefreshToken {
                    refresh_token,
                    resource: Vec::new(),
                    scope: Some([scope.to_string()].into()),
                };
                standard_exchange(idms, "test_resource_server", grant, at(NOW + 3 * DAY)).await
            };
            assert_eq!(
                narrow(&third, "groups").await.unwrap_err(),
                Oauth2Error::InvalidScope
            );
            let fourth = narrow(&third, "supplement").await.unwrap();
            let fifth = test
                .refresh(endpoints, &fourth, NOW + 4 * DAY)
                .await
                .unwrap();
            assert_eq!(fifth.scope, ["supplement".to_string()].into());
        }
    }

    // Without any scope there is no access.
    let tokens = [
        (Standard, test.sign_in(Standard).await),
        (Adfs, test.sign_in(Adfs).await),
    ];
    modify(
        idms,
        test.client,
        vec![Modify::Purged(Attribute::OAuth2RsScopeMap)],
    )
    .await;
    for (endpoints, tokens) in tokens {
        test.assert_ended(endpoints, &tokens, NOW + DAY).await;
    }
}

async fn replicate(from: &IdmServer, to: &IdmServer, ct: u64) {
    let mut tx = to.proxy_write(at(ct)).await.unwrap();
    let state = tx.qs_write.consumer_get_state().unwrap();
    let changes = from
        .proxy_read()
        .await
        .unwrap()
        .qs_read
        .supplier_provide_changes(state)
        .unwrap();
    assert!(matches!(
        tx.qs_write.consumer_apply_changes(changes).unwrap(),
        ConsumerState::Ok
    ));
    tx.commit().unwrap();
}

/// Any replica can continue a grant, also when it can't have seen the session before it expired.
#[idm_test]
async fn replicas(idms: &IdmServer, _idms_delayed: &mut IdmServerDelayed) {
    let (replica, _delayed, _audit) = setup_idm_test(TestConfiguration::default()).await;
    let test = Test::new(idms, Some(30 * DAY), Some(90 * DAY)).await;
    let uat = test.uat();
    let on_replica = Test {
        idms: &replica,
        client: test.client,
        uat: Mutex::new(uat),
    };
    let first = [
        (Standard, test.sign_in(Standard).await),
        (Adfs, test.sign_in(Adfs).await),
    ];
    let late = NOW + 5 * DAY;
    test.touch(late).await;

    let refresh = idms
        .proxy_read()
        .await
        .unwrap()
        .qs_read
        .supplier_provide_refresh()
        .unwrap();
    let mut tx = replica.proxy_write(at(late)).await.unwrap();
    tx.qs_write.consumer_apply_refresh(refresh).unwrap();
    tx.commit().unwrap();

    let mut second = Vec::new();
    for (endpoints, tokens) in &first {
        let tokens = on_replica.refresh(*endpoints, tokens, late + 1).await;
        second.push((*endpoints, tokens.unwrap()));
    }
    replicate(&replica, idms, late + 2).await;
    let sessions = async |test: &Test<'_>| {
        test.person()
            .await
            .get_ava_as_oauth2session_map(Attribute::OAuth2Session)
            .cloned()
            .unwrap()
    };
    assert_eq!(sessions(&test).await, sessions(&on_replica).await);
    let mut third = Vec::new();
    for (endpoints, tokens) in &second {
        let tokens = test.refresh(*endpoints, tokens, late + 60).await;
        third.push((*endpoints, tokens.unwrap()));
    }

    // Both know which refresh tokens were used.
    replicate(idms, &replica, late + 61).await;
    on_replica
        .assert_ended(Standard, &second[0].1, late + 120)
        .await;
    on_replica
        .assert_ended(Standard, &third[0].1, late + 121)
        .await;

    // Someone ends the last session on one of them, so the grant ends on both.
    let tokens = &third[1].1;
    on_replica.refresh(Adfs, tokens, late + 122).await.unwrap();
    let mut tx = idms.proxy_write(at(late + 123)).await.unwrap();
    tx.account_destroy_session_token(&DestroySessionTokenEvent::new_internal(
        UUID_TESTPERSON_1,
        test.uat().session_id,
    ))
    .unwrap();
    tx.commit().unwrap();
    replicate(idms, &replica, late + 124).await;
    on_replica.assert_ended(Adfs, tokens, late + 125).await;
}
