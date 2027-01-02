//! Sign-in for the people that the writer provisioned, and the operator's side of both stop
//! procedures.
//!
//! The exporter takes no part in a sign-in. This shows what a relying party gets from Kanidm: the
//! pinned issuer, client and subject, and an identifier derived from them that names the right
//! account. [`RelyingParty`] is a model of the check that the contract asks of the consumer. It is no
//! evidence of what a consumer does.
//!
//! The recorded case keeps the verified claims and the decision, and never a token. Its replay gets
//! tokens of its own.

use super::{
    super::{
        golden::{disk_server, free_address, recover_idm_admin, serve, Serve, DESTINATION},
        tls::TestCa,
    },
    directory, exchange, play_with,
    provider::Act,
    Lab, Peer, Scene, Setup, Stop, CREATE_SAM, FIRST, KAI, KAI_ID, NOTHING, RULE, SAM, SAM_ID,
    SECOND, STAFF,
};
use crate::testkit::{
    authorise::Window,
    credential_log::{in_own_process, Log},
    session::Browser,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use compact_jwt::{JwkKeySet, JwsEs256Verifier, JwsVerifier, OidcToken, OidcUnverified};
use crypto_glue::{sha1::Sha1, traits::Digest};
use kanidm_client::{KanidmClient, StatusCode};
use kanidm_proto::{
    oauth2::{AccessTokenRequest, AccessTokenResponse, GrantTypeReq, OidcDiscoveryResponse},
    scim_outbound::{Command, Mutation, Query, Reply, Status, WriterBlock},
};
use kanidmd_core::CoreHandle;
use kanidmd_lib::{
    idm::oauth2::PkceS256Secret,
    prelude::{duration_from_epoch_now, uuid, CreateEvent, Uuid},
};
use reqwest::Method;
use serde_json::{json, Value};
use sketching::{
    tracing_forest::{printer::Printer, tag::NoTag, ForestLayer},
    tracing_subscriber::{prelude::*, EnvFilter, Registry},
};
use std::{
    collections::{BTreeMap, BTreeSet},
    str::FromStr,
    time::Duration,
};
use url::Url;

const ORIGIN: &str = "https://idm.example.org";
const CLIENT: &str = "pilot-app";
const ISSUER: &str = "https://idm.example.org/oauth2/openid/pilot-app";
const OTHER_CLIENT: &str = "other-app";
const OTHER_ISSUER: &str = "https://idm.example.org/oauth2/openid/other-app";
const REDIRECT: &str = "https://app.example.org/callback";
const NONCE: &str = "synthetic-nonce";
/// The same client at another identity provider, which has the same people.
const OTHER_ORIGIN: &str = "https://idm.example.net";
const FOREIGN_ISSUER: &str = "https://idm.example.net/oauth2/openid/pilot-app";
const PASSWORD: &str = "synthetic pilot password 7Qx";
/// Version 1 of the assignment identifier, from its specification. This uses neither the exporter's
/// function nor its UUID library.
fn derive(destination: Uuid, subject: &str, rule: Uuid) -> String {
    const NAMESPACE: Uuid = uuid!("99858a72-5bb0-46c7-8fb0-aedd398852dc");
    let mut hash = Sha1::new();
    for id in [NAMESPACE, destination] {
        hash.update(id.as_bytes());
    }
    hash.update(hex::decode(subject.replace('-', "")).expect("The subject isn't a UUID"));
    hash.update(rule.as_bytes());
    let mut id = hash.finalize().to_vec();
    id.truncate(16);
    id[6] = id[6] & 0x0f | 0x50;
    id[8] = id[8] & 0x3f | 0x80;
    let id = hex::encode(id);
    format!(
        "{}-{}-{}-{}-{}",
        &id[..8],
        &id[8..12],
        &id[12..16],
        &id[16..20],
        &id[20..]
    )
}

#[derive(Debug, PartialEq)]
pub enum Refusal {
    Issuer,
    Client,
    Nonce,
    NoAccount,
    Suspended,
    Ambiguous,
}

/// What the consumer pins.
pub struct RelyingParty {
    pub issuer: &'static str,
    pub client: &'static str,
}

const CONSUMER: RelyingParty = RelyingParty {
    issuer: ISSUER,
    client: CLIENT,
};

impl RelyingParty {
    /// The one account that this sign-in may be bound to. The token's signature and lifetime have
    /// been checked. No name or address is used.
    pub fn account(
        &self,
        token: &OidcToken,
        reservations: impl FnOnce(&str) -> Vec<(String, bool)>,
    ) -> Result<String, Refusal> {
        if token.iss.as_str() != self.issuer {
            return Err(Refusal::Issuer);
        }
        if token.aud != self.client || token.azp.as_ref().is_some_and(|azp| azp != self.client) {
            return Err(Refusal::Client);
        }
        if token.nonce.as_deref() != Some(NONCE) {
            return Err(Refusal::Nonce);
        }
        let external_id = derive(DESTINATION, &token.sub.to_string(), RULE);
        match reservations(&external_id).as_slice() {
            [] => Err(Refusal::NoAccount),
            [(id, true)] => Ok(id.clone()),
            [_] => Err(Refusal::Suspended),
            _ => Err(Refusal::Ambiguous),
        }
    }
}

/// The claims that the decision uses. All of them are the same for every token of one kind.
pub fn claims(token: &OidcToken) -> Value {
    json!({
        "iss": token.iss,
        "aud": token.aud,
        "azp": token.azp,
        "sub": token.sub.to_string(),
        "nonce": token.nonce,
    })
}

/// Verified tokens, by a name for each.
pub type Tokens = BTreeMap<&'static str, OidcToken>;

/// Let Sam and Kai sign in to these clients of a disposable server.
async fn sign_ins(admin: &KanidmClient, wanted: &[(&'static str, &str, &str)]) -> Tokens {
    // Passwords are enough for synthetic people.
    admin
        .group_account_policy_credential_type_minimum_set("idm_all_persons", "any")
        .await
        .unwrap();
    for person in ["sam", "kai"] {
        admin
            .idm_person_account_primary_credential_set_password(person, PASSWORD)
            .await
            .unwrap();
    }
    let mut secrets = BTreeMap::new();
    let mut tokens = Tokens::new();
    for (name, client, person) in wanted {
        if !secrets.contains_key(client) {
            secrets.insert(*client, register(admin, client).await);
        }
        let token = sign_in(admin, client, &secrets[client], person).await;
        tokens.insert(*name, token);
    }
    tokens
}

/// Tokens from a server that has only the pinned people.
async fn issue(origin: &str, wanted: &[(&'static str, &str, &str)]) -> Tokens {
    let ca = tokio::task::spawn_blocking(TestCa::generate).await.unwrap();
    let origin = Url::parse(origin).unwrap();
    let server = disk_server(&ca, &origin).await;
    let mut tx = server.write(duration_from_epoch_now()).await.unwrap();
    tx.create(&CreateEvent::new_internal(directory())).unwrap();
    tx.commit().unwrap();
    drop(server);
    let (mut core, admin) = start(&ca, &origin, Serve::WebClient).await;
    let tokens = sign_ins(&admin, wanted).await;
    core.shutdown().await;
    tokens
}

/// Start a core. Another process can take a free address first, so try others.
async fn start(ca: &TestCa, origin: &Url, purpose: Serve) -> (CoreHandle, KanidmClient) {
    for _ in 0..5 {
        if let Ok(started) = serve(ca, free_address(), origin.clone(), purpose).await {
            return started;
        }
    }
    panic!("No core could start");
}

async fn register(admin: &KanidmClient, client: &str) -> String {
    admin
        .idm_oauth2_rs_basic_create(client, client, "https://app.example.org")
        .await
        .unwrap();
    admin
        .idm_oauth2_client_add_origin(client, &Url::parse(REDIRECT).unwrap())
        .await
        .unwrap();
    admin
        .idm_oauth2_rs_update_scope_map(client, "idm_all_persons", vec!["openid"])
        .await
        .unwrap();
    admin
        .idm_oauth2_rs_get_basic_secret(client)
        .await
        .unwrap()
        .unwrap()
}

async fn discover(admin: &KanidmClient, client: &str) -> Option<OidcDiscoveryResponse> {
    let path = format!("/oauth2/openid/{client}/.well-known/openid-configuration");
    let browser = Browser::new(admin);
    let response = browser.bare(Method::GET, &path, None).send().await.unwrap();
    if response.status() == StatusCode::OK {
        Some(response.json().await.unwrap())
    } else {
        None
    }
}

/// Complete an authorisation code flow, and return the ID token after checking its signature with
/// the key that Kanidm publishes for this client.
async fn sign_in(admin: &KanidmClient, client: &str, secret: &str, person: &str) -> OidcToken {
    let session = admin.new_session().unwrap();
    session
        .auth_simple_password(person, PASSWORD)
        .await
        .unwrap();
    let bearer = session.get_token().await.unwrap();
    let browser = Browser::new(&session);

    let pkce = PkceS256Secret::default();
    let challenge = URL_SAFE_NO_PAD.encode(pkce.to_challenge());
    let request = [
        ("response_type", "code"),
        ("client_id", client),
        ("code_challenge", &challenge),
        ("code_challenge_method", "S256"),
        ("redirect_uri", REDIRECT),
        ("scope", "openid"),
        ("nonce", NONCE),
    ];
    let mut window = Window::with_token(&browser, &bearer);
    let (_, returned) = window.give_consent(&request).await;
    let (_, code) = returned
        .query_pairs()
        .find(|(name, _)| name == "code")
        .unwrap();
    let request: AccessTokenRequest = GrantTypeReq::AuthorizationCode {
        resource: Vec::new(),
        code: code.to_string(),
        redirect_uri: Url::parse(REDIRECT).unwrap(),
        code_verifier: Some(pkce.to_verifier()),
    }
    .into();
    let response = browser
        .bare(Method::POST, "/oauth2/token", None)
        .basic_auth(client, Some(secret))
        .form(&request)
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let tokens: AccessTokenResponse = response.json().await.unwrap();

    let path = format!("/oauth2/openid/{client}/public_key.jwk");
    let response = browser.bare(Method::GET, &path, None).send().await.unwrap();
    let keys: JwkKeySet = response.json().await.unwrap();
    let verifier = JwsEs256Verifier::try_from(keys.keys.first().unwrap()).unwrap();
    let unverified = OidcUnverified::from_str(&tokens.id_token.unwrap()).unwrap();
    let now = duration_from_epoch_now().as_secs() as i64;
    verifier
        .verify(&unverified)
        .unwrap()
        .verify_exp(now)
        .unwrap()
}

/// Wait for something that the background writer does.
async fn eventually(what: &str, done: impl Fn() -> bool) {
    for _ in 0..600 {
        if done() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("Never happened: {what}");
}

async fn status(admin: &KanidmClient) -> Status {
    let path = format!("/v1/scim_outbound/{DESTINATION}/_query");
    match admin.perform_post_request(&path, Query::Status).await {
        Ok(Reply::Status(status)) => *status,
        _ => panic!("Expected a status"),
    }
}

/// Send an operator's command, and again while the writer is busy.
async fn operate(admin: &KanidmClient, command: impl Fn(Uuid) -> Command) -> Reply {
    loop {
        let mutation = Mutation {
            destination: Some(DESTINATION),
            command: command(status(admin).await.revision),
        };
        let reply = admin
            .perform_post_request("/v1/scim_outbound", mutation)
            .await
            .unwrap();
        if !matches!(reply, Reply::WriterBlocked(WriterBlock::Busy)) {
            return reply;
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
}

#[test]
fn derivation_matches_the_published_vectors() {
    let id = |id: &str| id.parse::<Uuid>().unwrap();
    for (destination, person, rule, expected) in [
        (DESTINATION, SAM, RULE, SAM_ID),
        (
            DESTINATION,
            SAM,
            super::REPLACEMENT_RULE,
            super::SAM_REPLACEMENT_ID,
        ),
        (
            SAM,
            DESTINATION,
            RULE,
            "55555d13-8fdd-59b0-be15-afa80abe6bce",
        ),
        (DESTINATION, KAI, RULE, KAI_ID),
        (
            id("00000000-0000-0000-0000-000000000000"),
            id("00000000-0000-0000-0000-000000000000"),
            id("00000000-0000-0000-0000-000000000000"),
            "9e6bc08a-f764-5963-a1e1-c342106b36e9",
        ),
    ] {
        assert_eq!(derive(destination, &person.to_string(), rule), expected);
    }
}

// The recorded case.

/// Two people, a sign-in before the first synchronisation, and tokens from elsewhere.
async fn assigned_people(lab: &mut Lab) {
    lab.pass("nobody is assigned").await;
    assert_eq!(lab.sign_in("sam", &CONSUMER), Err(Refusal::NoAccount));
    lab.provision(&[SAM, KAI]).await;
    assert_eq!(lab.sign_in("sam", &CONSUMER).as_deref(), Ok(FIRST));
    assert_eq!(lab.sign_in("kai", &CONSUMER).as_deref(), Ok(SECOND));

    // Only the issuer differs between these two, so it alone decides.
    let (own, foreign) = (claims(&lab.tokens["sam"]), claims(&lab.tokens["foreign"]));
    let mut expected = own;
    expected["iss"] = json!(FOREIGN_ISSUER);
    assert_eq!(foreign, expected);
    assert_eq!(lab.sign_in("foreign", &CONSUMER), Err(Refusal::Issuer));
    let elsewhere = RelyingParty {
        issuer: FOREIGN_ISSUER,
        ..CONSUMER
    };
    assert_eq!(lab.sign_in("foreign", &elsewhere).as_deref(), Ok(FIRST));

    // Another client of the pinned server has its own issuer and audience, and the same subject.
    let other = claims(&lab.tokens["other client"]);
    assert_eq!(
        (&other["iss"], &other["aud"], &other["sub"]),
        (
            &json!(OTHER_ISSUER),
            &json!(OTHER_CLIENT),
            &json!(SAM.to_string())
        )
    );
    assert_eq!(lab.sign_in("other client", &CONSUMER), Err(Refusal::Issuer));
    let careless = RelyingParty {
        issuer: OTHER_ISSUER,
        ..CONSUMER
    };
    assert_eq!(lab.sign_in("other client", &careless), Err(Refusal::Client));
}

/// The procedure of the contract: while the exporter is stopped, the consumer's operator denies
/// access. After that the exporter only has to confirm it.
async fn denied_locally(lab: &mut Lab, stop: Stop) {
    lab.join(STAFF, SAM).await;
    lab.pass("create").await;
    assert_eq!(lab.sent(), [CREATE_SAM]);
    lab.stop(stop).await;
    lab.leave(STAFF, SAM).await;
    lab.stopped_pass(stop, "stopped").await;
    // The departure is recorded, but the person keeps the access.
    assert!(lab.suspension_recorded(SAM_ID));
    assert_eq!(lab.sign_in("sam", &CONSUMER).as_deref(), Ok(FIRST));
    lab.act(Act::Suspend(FIRST));
    lab.stopped_pass(stop, "denied at the consumer").await;
    assert_eq!(lab.sign_in("sam", &CONSUMER), Err(Refusal::Suspended));
    lab.resume(stop).await;
    lab.pass("continued").await;
    assert_eq!(lab.sent(), NOTHING);
    assert_eq!(lab.status(SAM_ID), "Settled");
    assert_eq!(lab.sign_in("sam", &CONSUMER), Err(Refusal::Suspended));
}

async fn paused_and_denied_locally(lab: &mut Lab) {
    denied_locally(lab, Stop::Pause).await;
}

async fn disabled_and_denied_locally(lab: &mut Lab) {
    denied_locally(lab, Stop::Disable).await;
}

#[tokio::test]
async fn pilot_sign_in() {
    // The log of a serving core needs its own kind of subscriber.
    sketching::test_init();
    let scenes: &[(&str, Scene, fn() -> Setup)] = &[
        scene!(assigned_people),
        scene!(paused_and_denied_locally),
        scene!(disabled_and_denied_locally),
    ];
    play_with("sign_in", scenes, async || {
        let (mut tokens, foreign) = tokio::join!(
            issue(
                ORIGIN,
                &[
                    ("sam", CLIENT, "sam"),
                    ("kai", CLIENT, "kai"),
                    ("other client", OTHER_CLIENT, "sam"),
                ]
            ),
            issue(OTHER_ORIGIN, &[("foreign", CLIENT, "sam")]),
        );
        tokens.extend(foreign);
        tokens
    })
    .await;
}

// The running server.

/// The passes that the background writer has finished, from its log.
fn passes(log: &Log) -> Vec<String> {
    log.text()
        .lines()
        .filter(|line| line.contains("Reconciled outbound SCIM"))
        .map(str::to_string)
        .collect()
}

/// Wait until the writer has finished a pass that started after this call, and return its log line.
async fn next_pass(admin: &KanidmClient, log: &Log) -> String {
    // The first pass to finish can have started before. Every commit starts another one.
    for _ in 0..2 {
        let before = passes(log).len();
        admin
            .idm_group_set_description("pilot_project", &Uuid::new_v4().to_string())
            .await
            .unwrap();
        eventually("a pass", || passes(log).len() > before).await;
    }
    passes(log).pop().unwrap()
}

/// The pinned client on the exporter's own database, the background writer, and the API.
#[test]
fn pilot_operator_procedures() {
    if !in_own_process("testkit::scim_outbound::pilot::sign_in::pilot_operator_procedures") {
        return;
    }
    let log = Log::default();
    let writer = log.clone();
    Registry::default()
        .with(
            ForestLayer::new(Printer::new().writer(move || writer.clone()), NoTag)
                .with_filter(EnvFilter::new("off,kanidmd_core=info")),
        )
        .init();
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(operator_procedures(&log));
}

async fn operator_procedures(log: &Log) {
    let ca = tokio::task::spawn_blocking(TestCa::generate).await.unwrap();
    let origin = Url::parse(ORIGIN).unwrap();
    let server = disk_server(&ca, &origin).await;
    let lab = Lab::start_on(server, ca, Setup::default(), None).await;
    recover_idm_admin(&lab.server, &origin).await;
    let Lab {
        server,
        writer,
        peer,
        _ca: ca,
        ..
    } = lab;
    drop((server, writer));
    let Peer::Provider(provider, _) = peer else {
        unreachable!()
    };
    let account = |token: &OidcToken| CONSUMER.account(token, |id| provider.reservations(id));

    // This core has no writer, so nobody is provisioned yet.
    let (mut core, admin) = start(&ca, &origin, Serve::WebClient).await;
    let wanted = [("sam", CLIENT, "sam"), ("kai", CLIENT, "kai")];
    let tokens = sign_ins(&admin, &wanted).await;
    let (sam, kai) = (&tokens["sam"], &tokens["kai"]);
    assert_eq!(
        discover(&admin, CLIENT).await.unwrap().issuer.as_str(),
        ISSUER
    );
    assert_eq!(account(sam), Err(Refusal::NoAccount));
    core.shutdown().await;
    drop(admin);

    let (mut core, admin) = start(&ca, &origin, Serve::OutboundWriter).await;
    let staff = "pilot_staff";
    admin.idm_group_add_members(staff, &["sam"]).await.unwrap();
    eventually("Sam's account", || account(sam).as_deref() == Ok(FIRST)).await;

    // First procedure. The provider refuses grants, and still accepts departures.
    provider.act(Act::CloseGrants);
    admin.idm_group_add_members(staff, &["kai"]).await.unwrap();
    eventually("the refusal of Kai's account", || provider.refusals() == 1).await;
    assert_eq!(account(kai), Err(Refusal::NoAccount));
    admin
        .idm_group_remove_members(staff, &["sam"])
        .await
        .unwrap();
    // The token says nothing about the assignment. Only the account does.
    eventually("Sam's suspension", || {
        account(sam) == Err(Refusal::Suspended)
    })
    .await;

    // Opening grants isn't enough for the same request. An operator retries each refused person.
    provider.act(Act::OpenGrants);
    let pass = next_pass(&admin, log).await;
    assert!(pass.contains("stopped: None"), "{pass}");
    assert_eq!(account(kai), Err(Refusal::NoAccount));
    assert_eq!(provider.refusals(), 1);
    let retry = operate(&admin, |revision| Command::Retry {
        revision,
        person: KAI,
        rule: RULE,
    })
    .await;
    assert!(matches!(retry, Reply::Reconciled));
    assert_eq!(account(kai).as_deref(), Ok(SECOND));

    // Second procedure. The paused exporter sends nothing, so the consumer's operator denies access.
    let paused = operate(&admin, |revision| Command::Pause { revision }).await;
    assert!(matches!(paused, Reply::Applied { .. }));
    let mut seen = provider.take_seen();
    admin
        .idm_group_remove_members(staff, &["kai"])
        .await
        .unwrap();
    let pass = next_pass(&admin, log).await;
    assert!(pass.contains("Paused"), "{pass}");
    assert_eq!(status(&admin).await.pending_suspensions, 1);
    assert_eq!(account(kai).as_deref(), Ok(SECOND));
    provider.act(Act::Suspend(SECOND));
    assert_eq!(account(kai), Err(Refusal::Suspended));
    let pass = next_pass(&admin, log).await;
    assert!(pass.contains("Paused"), "{pass}");
    assert!(exchange::requests(&provider.take_seen()).is_empty());

    let resumed = operate(&admin, |revision| Command::Resume { revision }).await;
    assert!(matches!(resumed, Reply::Applied { .. }));
    let pass = next_pass(&admin, log).await;
    assert!(pass.contains("stopped: None"), "{pass}");
    let status = status(&admin).await;
    assert_eq!((status.pending_suspensions, status.active_people), (0, 0));
    assert_eq!(account(kai), Err(Refusal::Suspended));
    let after = provider.take_seen();
    assert!(exchange::requests(&after).iter().all(|(_, change)| !change));
    seen.extend(after);
    let requests = exchange::requests(&seen);
    let distinct: BTreeSet<_> = requests.iter().map(|(id, _)| id).collect();
    assert_eq!(distinct.len(), requests.len());

    // The client's name is part of the issuer.
    admin
        .idm_oauth2_rs_update(CLIENT, Some("renamed-app"), None, None, false)
        .await
        .unwrap();
    assert!(discover(&admin, CLIENT).await.is_none());
    let renamed = discover(&admin, "renamed-app").await.unwrap();
    assert_ne!(renamed.issuer.as_str(), ISSUER);
    core.shutdown().await;
}
