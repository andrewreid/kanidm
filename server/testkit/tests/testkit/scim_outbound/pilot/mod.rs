//! The pilot contract, played by an independent provider and replayed from the captured exchange.
//!
//! [`provider`] answers the exporter in every case. What both sides did is compared with the records
//! in `golden/pilot`. Then [`exchange::Replay`] answers the same exporter from those records alone, and
//! the exporter must send the same requests and reach the same results.
//!
//! The contract is `book/src/developers/designs/scim_outbound_pilot_contract.md`.

macro_rules! scene {
    ($name:ident) => {
        (
            stringify!($name),
            |lab| Box::pin($name(lab)),
            Setup::default,
        )
    };
    ($name:ident, $setup:expr) => {
        (stringify!($name), |lab| Box::pin($name(lab)), || $setup)
    };
}

mod exchange;
mod provider;
mod sign_in;

use super::{
    golden::{
        activate_writer, attempt_record, check_golden, modify, normalise_record, status_record,
        DESTINATION,
    },
    tls::TestCa,
    STAFF_DOMAIN,
};
use exchange::Replay;
use hyper::Method;
use kanidm_proto::scim_outbound::{
    AddressPolicy, Command, EmailMode, Mapping, Mutation, Proposal, Query, Reply, RuleConfig,
    Source, UsernameFormat,
};
use kanidmd_core::scim_outbound::Writer;
use kanidmd_lib::{
    entry::EntryInitNew,
    idm::scim_outbound::{
        admin,
        storage::{Assignment, Config, Outcome},
    },
    prelude::*,
    testkit::{setup_test, TestConfiguration},
};
use provider::{Act, DateForm, Delivery, Ingress, Provider};
use serde_json::{json, Map, Value as Json};
use sign_in::{claims, Refusal, RelyingParty, Tokens};
use std::{
    collections::{BTreeMap, BTreeSet},
    future::Future,
    pin::Pin,
    rc::Rc,
};

// Every combination is a published vector of the assignment identifier. The replacement rule gives
// the second vector, and the second person the fourth.
const RULE: Uuid = uuid!("67c8ce9e-3668-4a84-9f9e-7164b0c877db");
const REPLACEMENT_RULE: Uuid = uuid!("aeeb55b3-9dee-4222-8103-1acaf381a4fd");
const SAM: Uuid = uuid!("4ad544d0-46bb-4a62-82cb-1bc68bb9c27d");
const KAI: Uuid = uuid!("00000001-0203-4405-8607-08090a0b0c0d");
const SAM_ID: &str = "0a4550af-9b12-5cc1-841f-60ba20c50cfd";
const KAI_ID: &str = "4347ac0b-1164-59d9-8a05-994c35263756";
const SAM_REPLACEMENT_ID: &str = "60d7df29-56a5-58ef-815c-dc27c6bd6563";
/// Two paths through the one rule.
const STAFF: Uuid = uuid!("5f7e7a2c-6d3c-4c43-9d65-1c1c8f0f4b01");
const PROJECT: Uuid = uuid!("5f7e7a2c-6d3c-4c43-9d65-1c1c8f0f4b02");

const TOKEN: &str = "synthetic-pilot-credential";
/// The first two accounts that the provider makes.
const FIRST: &str = "acct-1";
const SECOND: &str = "acct-2";
/// Longer than the directory keeps an entry in each state after its deletion.
const RETENTION: Duration = Duration::from_secs(8 * 86400);

fn person(id: Uuid, name: &str, display_name: &str) -> EntryInitNew {
    let mut person = EntryInitNew::new();
    for (attribute, value) in [
        (Attribute::Class, EntryClass::Object.to_value()),
        (Attribute::Class, EntryClass::Person.to_value()),
        (Attribute::Class, EntryClass::Account.to_value()),
        (Attribute::Uuid, Value::Uuid(id)),
        (Attribute::Name, Value::new_iname(name)),
        (Attribute::DisplayName, Value::new_utf8s(display_name)),
    ] {
        person.add_ava(attribute, value);
    }
    person
}

fn group(id: Uuid, name: &str) -> EntryInitNew {
    let mut group = EntryInitNew::new();
    for (attribute, value) in [
        (Attribute::Class, EntryClass::Object.to_value()),
        (Attribute::Class, EntryClass::Group.to_value()),
        (Attribute::Uuid, Value::Uuid(id)),
        (Attribute::Name, Value::new_iname(name)),
    ] {
        group.add_ava(attribute, value);
    }
    group
}

fn directory() -> Vec<EntryInitNew> {
    vec![
        person(SAM, "sam", "Sam Example"),
        person(KAI, "kai", "Kai Example"),
        group(STAFF, "pilot_staff"),
        group(PROJECT, "pilot_project"),
    ]
}

/// The contacts profile, with full addresses as logins in one domain.
fn policy() -> AddressPolicy {
    AddressPolicy {
        username_format: UsernameFormat::Email,
        allowed_domains: BTreeSet::from([STAFF_DOMAIN.to_string()]),
        email_mode: EmailMode::Contacts,
        one_per_person_per_domain: false,
    }
}

fn rule(retired: bool) -> RuleConfig {
    RuleConfig {
        name: None,
        sources: BTreeSet::from([Source::Group(STAFF), Source::Group(PROJECT)]),
        primary: Mapping::LowercaseName {
            suffix: format!("@{STAFF_DOMAIN}"),
        },
        display_name: true,
        display_mapping: None,
        display_ownership: Default::default(),
        aliases: BTreeMap::new(),
        retired,
    }
}

fn command(tx: &mut QueryServerWriteTransaction<'_>, operator: &Identity, command: Command) {
    let destination = Some(DESTINATION);
    let mutation = Mutation {
        destination,
        command,
    };
    admin::mutate(tx, operator, mutation, |_| None).unwrap();
}

/// Apply rules as an operator does, with the exact review of what would be lost.
fn apply_rules(
    tx: &mut QueryServerWriteTransaction<'_>,
    operator: &Identity,
    rules: BTreeMap<Uuid, RuleConfig>,
) {
    let proposal = Proposal {
        revision: Config::read(tx, DESTINATION).unwrap().revision,
        rules,
        loss_threshold: None,
    };
    let now = duration_from_epoch_now();
    let query = Query::Preview(proposal.clone());
    let Reply::Impact {
        review,
        confirmation_required,
    } = admin::query(tx, operator, DESTINATION, query, now).unwrap()
    else {
        panic!("Expected a review");
    };
    let confirmation = confirmation_required.then_some(review);
    command(
        tx,
        operator,
        Command::Apply {
            proposal,
            confirmation,
        },
    );
}

/// How a scene starts.
struct Setup {
    ingress: Ingress,
    page_limit: usize,
}

impl Default for Setup {
    fn default() -> Self {
        Setup {
            ingress: Ingress::default(),
            page_limit: 50,
        }
    }
}

fn ingress(ingress: Ingress) -> Setup {
    Setup {
        ingress,
        ..Setup::default()
    }
}

enum Peer {
    Provider(Provider, Ingress),
    Replay(Replay),
}

/// The exporter with its activated writer, connected to the provider or to a replay.
struct Lab {
    server: QueryServer,
    operator: Identity,
    writer: Writer,
    peer: Peer,
    rows: BTreeMap<Uuid, Assignment>,
    /// The delay that a provider asked for in this scene, in seconds.
    retry_after: Option<u64>,
    steps: Vec<Json>,
    /// The correlation UUID of every request in this scene.
    requests: BTreeSet<Uuid>,
    tokens: Rc<Tokens>,
    _ca: TestCa,
}

impl Lab {
    async fn start(setup: Setup, replay: Option<Vec<Json>>) -> Self {
        let server = setup_test(TestConfiguration {
            domain_level: 18,
            ..Default::default()
        })
        .await;
        let ca = tokio::task::spawn_blocking(TestCa::generate).await.unwrap();
        Self::start_on(server, ca, setup, replay).await
    }

    async fn start_on(
        server: QueryServer,
        ca: TestCa,
        setup: Setup,
        replay: Option<Vec<Json>>,
    ) -> Self {
        let (peer, endpoint) = match replay {
            Some(exchange) => {
                let replay = Replay::start(&ca, TOKEN, exchange).await;
                let endpoint = replay.endpoint();
                (Peer::Replay(replay), endpoint)
            }
            None => {
                let ingress = setup.ingress;
                let provider = Provider::start(&ca, TOKEN, ingress.clone(), setup.page_limit).await;
                let endpoint = provider.endpoint();
                (Peer::Provider(provider, ingress), endpoint)
            }
        };
        let (operator, writer) = activate_writer(
            &server,
            &ca,
            (&endpoint, TOKEN),
            policy(),
            directory(),
            |tx, operator| apply_rules(tx, operator, BTreeMap::from([(RULE, rule(false))])),
        )
        .await;
        Lab {
            server,
            operator,
            writer,
            peer,
            rows: BTreeMap::new(),
            retry_after: None,
            steps: Vec::new(),
            requests: BTreeSet::new(),
            tokens: Rc::default(),
            _ca: ca,
        }
    }

    // What happens at the provider. A replay already has the result.

    fn act(&self, act: Act) {
        match &self.peer {
            Peer::Provider(provider, _) => provider.act(act),
            Peer::Replay(replay) => replay.act(&act),
        }
    }

    fn plan(&self, method: Method, target: &'static str, delivery: Delivery) {
        if let Peer::Provider(provider, _) = &self.peer {
            provider.plan(method, target, delivery);
        }
    }

    fn deliver_late(&self) {
        match &self.peer {
            Peer::Provider(provider, _) => provider.deliver_late(),
            Peer::Replay(replay) => replay.deliver_late(),
        }
    }

    // What happens in the directory.

    async fn directory(&self, change: impl FnOnce(&mut QueryServerWriteTransaction<'_>)) {
        let mut tx = self.server.write(duration_from_epoch_now()).await.unwrap();
        change(&mut tx);
        tx.commit().unwrap();
    }

    async fn join(&self, group: Uuid, person: Uuid) {
        let change = ModifyList::new_append(Attribute::Member, Value::ReferN(person));
        self.directory(|tx| modify(tx, group, change)).await;
    }

    async fn leave(&self, group: Uuid, person: Uuid) {
        let member = PartialValue::Refer(person);
        let change = ModifyList::new_remove(Attribute::Member, member);
        self.directory(|tx| modify(tx, group, change)).await;
    }

    async fn set(&self, person: Uuid, attribute: Attribute, value: Value) {
        let change = ModifyList::new_purge_and_set(attribute, value);
        self.directory(|tx| modify(tx, person, change)).await;
    }

    async fn operate(&self, change: impl FnOnce(Uuid) -> Command) {
        self.directory(|tx| {
            let config = Config::read(tx, DESTINATION).unwrap();
            let mutation = Mutation {
                destination: Some(DESTINATION),
                command: change(config.revision),
            };
            admin::mutate(tx, &self.operator, mutation, |_| config.designation).unwrap();
        })
        .await;
    }

    async fn stop(&self, stop: Stop) {
        match stop {
            Stop::Pause => self.operate(|revision| Command::Pause { revision }).await,
            Stop::Disable => {
                self.operate(|revision| Command::ClearCredential { revision })
                    .await;
            }
        }
    }

    async fn resume(&self, stop: Stop) {
        match stop {
            Stop::Pause => self.operate(|revision| Command::Resume { revision }).await,
            Stop::Disable => {
                let token = TOKEN.to_string();
                self.operate(|revision| Command::SetCredential { revision, token })
                    .await;
                let mut tx = self.server.read().await.unwrap();
                let config = Config::read(&mut tx, DESTINATION).unwrap();
                drop(tx);
                let generation = config.designation.unwrap().generation;
                self.operate(|revision| Command::Enable {
                    revision,
                    generation,
                })
                .await;
            }
        }
    }

    /// A pass while the destination is stopped. It finishes without any request.
    async fn stopped_pass(&mut self, stop: Stop, step: &str) {
        self.pass(step).await;
        let exchange = self.last()["exchange"].as_array().unwrap();
        assert!(exchange.iter().all(|entry| entry.get("request").is_none()));
        assert_eq!(self.last()["exporter"]["stopped"], format!("{stop:?}d"));
    }

    // What the exporter does.

    /// Run one pass of the writer, and record what both sides did since the last one.
    async fn pass(&mut self, step: &str) {
        let report = self.writer.reconcile(DESTINATION).await;
        let (exchange, requests) = match &self.peer {
            Peer::Replay(replay) => replay.take_played(),
            Peer::Provider(provider, ingress) => {
                let seen = provider.take_seen();
                let requests = exchange::requests(&seen);
                let exchange = seen
                    .into_iter()
                    .map(|seen| exchange::record(seen, TOKEN, ingress))
                    .collect();
                (exchange, requests)
            }
        };
        // The record has no correlation UUIDs, so check them here.
        for (id, _) in &requests {
            assert!(self.requests.insert(*id), "Two requests have the UUID {id}");
        }
        let mut sent: Vec<_> = requests
            .into_iter()
            .filter_map(|(id, is_mutation)| is_mutation.then_some(id))
            .collect();
        let mut tx = self.server.read().await.unwrap();
        let rows = Config::assignments(&mut tx, DESTINATION).unwrap();
        let now = duration_from_epoch_now();
        let reply = admin::query(&mut tx, &self.operator, DESTINATION, Query::Status, now).unwrap();
        drop(tx);
        // The record must say the same as the administration.
        let is_due = |row: &Assignment| row.pending_suspension() && row.suspension_due_at.is_some();
        let Reply::Status(status) = reply else {
            panic!("No status");
        };
        let due = rows.values().filter(|row| is_due(row)).count();
        assert_eq!(status.pending_suspensions, due);

        let mut assignments = Map::new();
        let mut attempted = Vec::new();
        for (id, row) in &rows {
            let before = self.rows.get(id);
            let earlier = before.map_or(0, |row| row.attempts.len());
            attempted.extend(
                row.attempts[earlier..]
                    .iter()
                    .filter(|attempt| attempt.outcome != Outcome::NotSent)
                    .map(|attempt| attempt.correlation_id),
            );
            // A later pass can settle an earlier attempt. It can also store the same evidence again with a
            // later time, which depends on the clock and is no change.
            let record = |attempt| {
                let mut record = attempt_record(attempt, self.retry_after);
                normalise_record(&mut record);
                record
            };
            let attempts: Map<_, _> = row
                .attempts
                .iter()
                .enumerate()
                .map(|(index, attempt)| (index, record(attempt)))
                .filter(|(index, attempt)| {
                    let earlier = before.and_then(|row| row.attempts.get(*index));
                    earlier.map(record).as_ref() != Some(attempt)
                })
                .map(|(index, attempt)| ((index + 1).to_string(), attempt))
                .collect();
            let status = report
                .assignments
                .get(id)
                .map(|status| status_record(status, row.attempts.last(), self.retry_after));
            let mut record = json!({
                "person": row.person,
                "rule": row.rule,
                "revision": row.revision,
                "completed_revision": row.completed_revision,
                "desired": row.desired,
                // What an operator sees. If the person returns while the destination is stopped, this is
                // false, and `desired` has the stored intent until the next permitted pass.
                "suspension_due": is_due(row),
                "confirmed": row.confirmed,
            });
            normalise_record(&mut record);
            record["changed_attempts"] = json!(attempts);
            record["status"] = json!(status);
            assignments.insert(id.to_string(), record);
        }
        // An assignment can be held before anything is stored for it.
        for (id, status) in &report.assignments {
            assignments
                .entry(id.to_string())
                .or_insert_with(|| json!({"status": status_record(status, None, None)}));
        }
        sent.sort_unstable();
        attempted.sort_unstable();
        assert_eq!(sent, attempted, "Each change must match a stored attempt");
        self.rows = rows;
        self.steps.push(json!({
            "step": step,
            "exchange": exchange,
            "exporter": {
                "stopped": report.stopped.map(|reason| format!("{reason:?}")),
                "inventory_complete": report.complete,
                "unresolved": report.unresolved,
                "assignments": assignments,
            },
        }));
    }

    fn last(&self) -> &Json {
        self.steps.last().expect("No step")
    }

    fn status(&self, id: &str) -> &Json {
        &self.last()["exporter"]["assignments"][id]["status"]
    }

    /// Whether the exporter has a record of a suspension that is due.
    fn suspension_recorded(&self, id: &str) -> bool {
        self.last()["exporter"]["assignments"][id]["suspension_due"] == true
    }

    /// The accounts with this `externalId` and whether each is active, as far as the exchange shows.
    /// A replay has nothing else, and the provider must agree.
    fn reservations(&self, external_id: &str) -> Vec<(String, bool)> {
        let mut accounts = BTreeMap::new();
        for step in &self.steps {
            for entry in step["exchange"].as_array().unwrap() {
                exchange::note_accounts(entry, &mut accounts);
            }
        }
        let found: Vec<_> = accounts
            .into_iter()
            .filter(|(_, (found, _))| found.as_deref() == Some(external_id))
            .map(|(id, (_, active))| (id, active))
            .collect();
        if let Peer::Provider(provider, _) = &self.peer {
            assert_eq!(found, provider.reservations(external_id));
        }
        found
    }

    /// Someone uses a token now. Record its claims, and what a relying party decides.
    fn sign_in(&mut self, token: &str, party: &RelyingParty) -> Result<String, Refusal> {
        let tokens = self.tokens.clone();
        let token = &tokens[token];
        let decision = party.account(token, |id| self.reservations(id));
        let record = json!({
            "configured_issuer": party.issuer,
            "configured_client": party.client,
            "claims": claims(token),
            "decision": match &decision {
                Ok(account) => json!({"account": account}),
                Err(refusal) => json!({"refused": format!("{refusal:?}")}),
            },
        });
        let step = self.steps.last_mut().expect("No step");
        match step["sign_ins"].as_array_mut() {
            Some(sign_ins) => sign_ins.push(record),
            None => step["sign_ins"] = json!([record]),
        }
        decision
    }

    /// The requests of the last pass that could change something.
    fn sent(&self) -> Vec<String> {
        let exchange = self.last()["exchange"].as_array().unwrap();
        exchange
            .iter()
            .map(|entry| &entry["request"])
            .filter(|request| request["method"].as_str().is_some_and(|name| name != "GET"))
            .map(|request| {
                let text = |name: &str| request[name].as_str().unwrap();
                let path = text("target").trim_start_matches(provider::BASE_PATH);
                let payload = &request["payload"];
                let what = match &payload["Operations"][0] {
                    Json::Null => payload["userName"].as_str().unwrap().to_string(),
                    change => format!("{}={}", change["path"].as_str().unwrap(), change["value"]),
                };
                format!("{} {path} {what}", text("method"))
            })
            .collect()
    }

    /// Start a scene with one confirmed account for each of these people.
    async fn provision(&mut self, people: &[Uuid]) {
        for person in people {
            self.join(STAFF, *person).await;
        }
        self.pass("create").await;
        for person in people {
            let id = if *person == SAM { SAM_ID } else { KAI_ID };
            assert_eq!(self.status(id), "Settled");
        }
    }
}

/// The two states in which the exporter sends nothing because an operator said so.
#[derive(Clone, Copy, Debug)]
enum Stop {
    Pause,
    /// Without a credential, a destination is also disabled.
    Disable,
}

const SUSPEND_FIRST: &str = "PATCH /Users/acct-1 active=false";
const CREATE_SAM: &str = "POST /Users sam@example.org";
const CREATE_KAI: &str = "POST /Users kai@example.org";
const NOTHING: [&str; 0] = [];

fn refused(status: u16) -> Json {
    json!({"Refused": status})
}

fn issues(issue: &str) -> Json {
    json!({"Issues": [issue]})
}

type Scene = for<'a> fn(&'a mut Lab) -> Pin<Box<dyn Future<Output = ()> + 'a>>;

/// Play a case with the provider, compare it with its record, and replay the record.
async fn play(case: &str, scenes: &[(&str, Scene, fn() -> Setup)]) {
    play_with(case, scenes, async || Tokens::default()).await;
}

/// As [`play`], for scenes in which people sign in. The replay gets tokens of its own.
async fn play_with(
    case: &str,
    scenes: &[(&str, Scene, fn() -> Setup)],
    issue: impl AsyncFn() -> Tokens,
) {
    let tokens = Rc::new(issue().await);
    let file = format!("pilot/{case}.json");
    let observed = futures::future::join_all(scenes.iter().map(async |(_, scene, setup)| {
        let mut lab = Lab::start(setup(), None).await;
        lab.tokens = tokens.clone();
        scene(&mut lab).await;
        let Peer::Provider(provider, _) = &lab.peer else {
            unreachable!()
        };
        provider.assert_done();
        json!({"steps": lab.steps, "provider_accounts": provider.accounts()})
    }))
    .await;
    let record: Map<_, _> = scenes
        .iter()
        .zip(observed)
        .map(|((name, ..), observed)| (name.to_string(), observed))
        .collect();
    check_golden(&file, json!(record));

    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/testkit/scim_outbound/golden")
        .join(file);
    let recorded: Json = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    let recorded = &recorded;
    let tokens = Rc::new(issue().await);
    futures::future::join_all(scenes.iter().map(async |(name, scene, setup)| {
        let steps = recorded[*name]["steps"].as_array().unwrap();
        let exchange = steps
            .iter()
            .flat_map(|step| step["exchange"].as_array().unwrap())
            .cloned()
            .collect();
        let mut lab = Lab::start(setup(), Some(exchange)).await;
        lab.tokens = tokens.clone();
        scene(&mut lab).await;
        let Peer::Replay(replay) = &lab.peer else {
            unreachable!()
        };
        replay.assert_done();
        for (replayed, recorded) in lab.steps.iter().zip(steps) {
            assert_eq!(replayed, recorded, "{case}: {name}");
        }
        assert_eq!(lab.steps.len(), steps.len());
    }))
    .await;
}

// Two people, and every request that the exporter makes.

/// From two creates to a reviewed return. An account that was there before is never touched.
async fn two_people(lab: &mut Lab) {
    lab.act(Act::Add {
        user_name: "local@example.org",
        active: true,
    });
    lab.join(STAFF, SAM).await;
    lab.join(PROJECT, KAI).await;
    lab.pass("create both").await;
    // In the order of the assignment identifiers.
    assert_eq!(lab.sent(), [CREATE_SAM, CREATE_KAI]);
    assert_eq!(
        (lab.status(SAM_ID), lab.status(KAI_ID)),
        (&json!("Settled"), &json!("Settled"))
    );

    lab.pass("nothing to do").await;
    assert_eq!(lab.sent(), NOTHING);

    let name = Value::new_utf8s("Sam Updated");
    lab.set(SAM, Attribute::DisplayName, name).await;
    lab.pass("edit with a fresh version").await;
    assert_eq!(
        lab.sent(),
        ["PATCH /Users/acct-2 displayName=\"Sam Updated\""]
    );

    lab.leave(STAFF, SAM).await;
    lab.pass("suspend one of them").await;
    assert_eq!(lab.sent(), ["PATCH /Users/acct-2 active=false"]);

    lab.join(STAFF, SAM).await;
    lab.pass("the person returns").await;
    assert_eq!(lab.sent(), NOTHING);
    assert_eq!(lab.status(SAM_ID), "PendingReinstatement");

    lab.act(Act::Reinstate(SECOND));
    lab.pass("an operator reinstated the account").await;
    assert_eq!(lab.sent(), NOTHING);
    assert_eq!(lab.status(SAM_ID), "Settled");
}

#[tokio::test]
async fn pilot_two_people() {
    play("two_people", &[scene!(two_people)]).await;
}

// Paging.

const PAGES: fn() -> Setup = || Setup {
    page_limit: 2,
    ..Setup::default()
};

async fn paged_inventory(lab: &mut Lab) {
    lab.provision(&[SAM]).await;
    for (user_name, active) in [
        ("former@example.org", false),
        ("local-a@example.org", true),
        ("local-b@example.org", true),
        ("local-c@example.org", true),
    ] {
        lab.act(Act::Add { user_name, active });
    }
    lab.pass("three short pages, read twice").await;
    assert_eq!(lab.last()["exporter"]["inventory_complete"], true);
    let requests = lab.last()["exchange"].as_array().unwrap().iter();
    assert_eq!(
        requests.filter(|entry| !entry["request"].is_null()).count(),
        6
    );

    let added = Act::Add {
        user_name: "local-d@example.org",
        active: true,
    };
    lab.plan(Method::GET, "startIndex=3", Delivery::After(added));
    lab.leave(STAFF, SAM).await;
    lab.join(STAFF, KAI).await;
    // The suspension doesn't wait for a complete list. A create does.
    lab.pass("the list changes between two pages").await;
    assert_eq!(lab.last()["exporter"]["inventory_complete"], false);
    assert_eq!(lab.sent(), [SUSPEND_FIRST]);

    lab.pass("the list is stable again").await;
    assert_eq!(lab.last()["exporter"]["inventory_complete"], true);
    assert_eq!(lab.sent(), [CREATE_KAI]);
}

/// Both readings are complete and have the same length, but not the same accounts.
async fn inventories_disagree(lab: &mut Lab) {
    for user_name in [
        "local-a@example.org",
        "local-b@example.org",
        "local-c@example.org",
    ] {
        let active = true;
        lab.act(Act::Add { user_name, active });
    }
    let replaced = Act::Replace {
        id: FIRST,
        user_name: "local-d@example.org",
    };
    const START: &str = "startIndex=1&count=100";
    lab.plan(Method::GET, START, Delivery::Normal);
    lab.plan(Method::GET, START, Delivery::After(replaced));
    lab.join(STAFF, KAI).await;
    lab.pass("an account is replaced between the two readings")
        .await;
    let read = lab.last()["exchange"].as_array().unwrap().iter();
    let read = read.filter(|entry| entry["response"]["body"]["totalResults"] == 3);
    assert_eq!(read.count(), 4);
    assert_eq!(lab.last()["exporter"]["inventory_complete"], false);
    assert_eq!(lab.sent(), NOTHING);

    lab.pass("the readings agree again").await;
    assert_eq!(lab.last()["exporter"]["inventory_complete"], true);
    assert_eq!(lab.sent(), [CREATE_KAI]);
}

#[tokio::test]
async fn pilot_paging() {
    play(
        "paging",
        &[
            scene!(paged_inventory, PAGES()),
            scene!(inventories_disagree, PAGES()),
        ],
    )
    .await;
}

// Conditional edits.

async fn edit_after(lab: &mut Lab, step: &str, act: Act) {
    lab.provision(&[SAM]).await;
    lab.plan(Method::PATCH, FIRST, Delivery::After(act));
    let name = Value::new_utf8s("Sam Updated");
    lab.set(SAM, Attribute::DisplayName, name).await;
    lab.pass(step).await;
}

const EDIT_FIRST: &str = "PATCH /Users/acct-1 displayName=\"Sam Updated\"";

async fn another_attribute_changed(lab: &mut Lab) {
    let act = Act::SetNickname(FIRST, "Sammy");
    edit_after(lab, "refused as stale, then sent with the new version", act).await;
    assert_eq!(lab.sent(), [EDIT_FIRST, EDIT_FIRST]);
    assert_eq!(lab.status(SAM_ID), "Settled");
}

async fn same_attribute_changed(lab: &mut Lab) {
    let act = Act::SetDisplayName(FIRST, "Sam Local");
    edit_after(lab, "refused as stale, then the directory wins", act).await;
    assert_eq!(lab.sent(), [EDIT_FIRST, EDIT_FIRST]);
    assert_eq!(lab.status(SAM_ID), "Settled");
}

/// A hold that the provider's operator set in between ends the edit.
async fn suspended_in_between(lab: &mut Lab) {
    edit_after(lab, "refused as stale, then held", Act::Suspend(FIRST)).await;
    assert_eq!(lab.sent(), [EDIT_FIRST]);
    assert_eq!(lab.status(SAM_ID), "PendingReinstatement");
}

#[tokio::test]
async fn pilot_stale_edits() {
    play(
        "stale_edits",
        &[
            scene!(another_attribute_changed),
            scene!(same_attribute_changed),
            scene!(suspended_in_between),
        ],
    )
    .await;
}

// Dropped delivery.

async fn create_request_dropped(lab: &mut Lab) {
    lab.join(STAFF, SAM).await;
    lab.plan(Method::POST, "/Users", Delivery::LoseRequest);
    lab.pass("the request is lost").await;
    assert_eq!(lab.sent(), [CREATE_SAM]);
    lab.pass("it stays open").await;
    assert_eq!(lab.sent(), NOTHING);
    assert_eq!(lab.status(SAM_ID), "AttemptOutstanding");
}

async fn create_response_dropped(lab: &mut Lab) {
    lab.join(STAFF, SAM).await;
    lab.plan(Method::POST, "/Users", Delivery::LoseResponse);
    lab.pass("the response is lost, and both lookups find the account")
        .await;
    assert_eq!(lab.sent(), [CREATE_SAM]);
    assert_eq!(lab.status(SAM_ID), "Settled");
}

async fn suspension_request_dropped(lab: &mut Lab) {
    lab.provision(&[SAM]).await;
    lab.leave(STAFF, SAM).await;
    lab.plan(Method::PATCH, FIRST, Delivery::LoseRequest);
    lab.pass("the request is lost").await;
    assert_eq!(lab.sent(), [SUSPEND_FIRST]);
    assert_eq!(lab.status(SAM_ID), "AttemptOutstanding");
    lab.pass("it is sent again").await;
    assert_eq!(lab.sent(), [SUSPEND_FIRST]);
    assert_eq!(lab.status(SAM_ID), "Settled");
}

async fn suspension_response_dropped(lab: &mut Lab) {
    lab.provision(&[SAM]).await;
    lab.leave(STAFF, SAM).await;
    lab.plan(Method::PATCH, FIRST, Delivery::LoseResponse);
    lab.pass("the response is lost, and a read shows the result")
        .await;
    assert_eq!(lab.sent(), [SUSPEND_FIRST]);
    assert_eq!(lab.status(SAM_ID), "Settled");
}

#[tokio::test]
async fn pilot_dropped_delivery() {
    play(
        "dropped_delivery",
        &[
            scene!(create_request_dropped),
            scene!(create_response_dropped),
            scene!(suspension_request_dropped),
            scene!(suspension_response_dropped),
        ],
    )
    .await;
}

// Delayed delivery.

/// The person leaves before the create arrives.
async fn create_arrives_after_departure(lab: &mut Lab) {
    lab.join(STAFF, SAM).await;
    lab.plan(Method::POST, "/Users", Delivery::Late);
    lab.pass("the request is delayed").await;
    assert_eq!(lab.status(SAM_ID), "AttemptOutstanding");
    lab.leave(STAFF, SAM).await;
    lab.pass("the person has left").await;
    assert_eq!(lab.sent(), NOTHING);
    lab.deliver_late();
    lab.pass("it arrived, so it is linked and suspended").await;
    assert_eq!(lab.sent(), [SUSPEND_FIRST]);
    assert_eq!(lab.status(SAM_ID), "Settled");
}

async fn edit_arrives_after_suspension(lab: &mut Lab) {
    lab.provision(&[SAM]).await;
    let name = Value::new_utf8s("Sam Updated");
    lab.set(SAM, Attribute::DisplayName, name).await;
    lab.plan(Method::PATCH, FIRST, Delivery::Late);
    lab.pass("the edit is delayed").await;
    assert_eq!(lab.sent(), [EDIT_FIRST]);
    lab.leave(STAFF, SAM).await;
    lab.pass("the suspension overtakes it").await;
    assert_eq!(lab.sent(), [SUSPEND_FIRST]);
    lab.deliver_late();
    lab.pass("the edit was refused as stale").await;
    assert_eq!(lab.sent(), NOTHING);
    assert_eq!(lab.status(SAM_ID), "Settled");
}

/// A suspension has no version, so a late one also applies after a reviewed return.
async fn suspension_arrives_after_return(lab: &mut Lab) {
    lab.provision(&[SAM]).await;
    lab.leave(STAFF, SAM).await;
    lab.plan(Method::PATCH, FIRST, Delivery::Late);
    lab.pass("the suspension is delayed").await;
    lab.pass("it is sent again").await;
    assert_eq!(lab.sent(), [SUSPEND_FIRST]);
    lab.join(STAFF, SAM).await;
    lab.act(Act::Reinstate(FIRST));
    lab.pass("the person returned and was reinstated").await;
    assert_eq!(lab.status(SAM_ID), "Settled");
    lab.deliver_late();
    lab.pass("the late suspension applied").await;
    assert_eq!(lab.sent(), NOTHING);
    assert_eq!(lab.status(SAM_ID), "PendingReinstatement");
}

#[tokio::test]
async fn pilot_delayed_delivery() {
    play(
        "delayed_delivery",
        &[
            scene!(create_arrives_after_departure),
            scene!(edit_arrives_after_suspension),
            scene!(suspension_arrives_after_return),
        ],
    )
    .await;
}

// Dates at the ingress.

async fn lose_create_response(lab: &mut Lab) {
    lab.join(STAFF, SAM).await;
    lab.plan(Method::POST, "/Users", Delivery::LoseResponse);
    lab.pass("the response is lost").await;
    assert_eq!(lab.sent(), [CREATE_SAM]);
}

/// The account seems older than the lookups that didn't find it.
async fn ingress_clock_ahead(lab: &mut Lab) {
    lose_create_response(lab).await;
    lab.pass("the account can't be linked").await;
    assert_eq!(lab.sent(), NOTHING);
    assert_eq!(lab.status(SAM_ID), "AttemptOutstanding");
}

/// This passes, although the check is weaker by the difference.
async fn ingress_clock_behind(lab: &mut Lab) {
    lose_create_response(lab).await;
    assert_eq!(lab.status(SAM_ID), "Settled");
}

/// Without a date that the exporter can use, or with a cache in between, it creates nothing.
async fn no_create(lab: &mut Lab) {
    lab.join(STAFF, SAM).await;
    lab.pass("no create").await;
    assert_eq!(lab.sent(), NOTHING);
    assert_ne!(lab.status(SAM_ID), "Settled");
}

async fn rfc850_date(lab: &mut Lab) {
    no_create(lab).await;
}

async fn asctime_date(lab: &mut Lab) {
    no_create(lab).await;
}

async fn missing_date(lab: &mut Lab) {
    no_create(lab).await;
}

async fn repeated_date(lab: &mut Lab) {
    no_create(lab).await;
}

async fn cached_reads(lab: &mut Lab) {
    no_create(lab).await;
}

#[tokio::test]
async fn pilot_ingress_dates() {
    fn dates<const N: usize>(dates: [DateForm; N]) -> Setup {
        ingress(Ingress {
            dates: dates.into(),
            ..Ingress::default()
        })
    }
    fn ahead(ahead: i64) -> Setup {
        ingress(Ingress {
            ahead,
            ..Ingress::default()
        })
    }
    play(
        "ingress_dates",
        &[
            scene!(ingress_clock_ahead, ahead(60)),
            scene!(ingress_clock_behind, ahead(-60)),
            scene!(rfc850_date, dates([DateForm::Rfc850])),
            scene!(asctime_date, dates([DateForm::Asctime])),
            scene!(missing_date, dates([])),
            scene!(repeated_date, dates([DateForm::Imf, DateForm::Imf])),
            scene!(
                cached_reads,
                ingress(Ingress {
                    age: Some(0),
                    ..Ingress::default()
                })
            ),
        ],
    )
    .await;
}

// Names and rules.

async fn renamed_in_the_directory(lab: &mut Lab) {
    lab.provision(&[SAM]).await;
    lab.set(SAM, Attribute::Name, Value::new_iname("samuel"))
        .await;
    lab.pass("the login stays").await;
    assert_eq!(lab.sent(), NOTHING);
    assert_eq!(lab.status(SAM_ID), "Settled");
    lab.leave(STAFF, SAM).await;
    lab.pass("the same account is suspended").await;
    assert_eq!(lab.sent(), [SUSPEND_FIRST]);
}

async fn renamed_at_the_provider(lab: &mut Lab) {
    lab.provision(&[SAM]).await;
    lab.act(Act::Rename(FIRST, "samuel@example.org"));
    let name = Value::new_utf8s("Sam Updated");
    lab.set(SAM, Attribute::DisplayName, name).await;
    lab.pass("edits are held").await;
    assert_eq!(lab.sent(), NOTHING);
    assert_eq!(lab.status(SAM_ID), &issues("DisputedLogin"));
    lab.leave(STAFF, SAM).await;
    lab.pass("the same account is suspended").await;
    assert_eq!(lab.sent(), [SUSPEND_FIRST]);
}

#[tokio::test]
async fn pilot_renamed_login() {
    play(
        "renamed_login",
        &[
            scene!(renamed_in_the_directory),
            scene!(renamed_at_the_provider),
        ],
    )
    .await;
}

/// The replacement has the same content, and so the same login, but another identifier.
async fn recreated_rule(lab: &mut Lab) {
    lab.provision(&[SAM]).await;
    lab.directory(|tx| {
        let rules = BTreeMap::from([(RULE, rule(true)), (REPLACEMENT_RULE, rule(false))]);
        apply_rules(tx, &lab.operator, rules);
    })
    .await;
    lab.pass("the old account is suspended").await;
    assert_eq!(lab.sent(), [SUSPEND_FIRST]);
    lab.pass("the new assignment stays held").await;
    assert_eq!(lab.sent(), NOTHING);
    assert_eq!(lab.status(SAM_ID), "Settled");
    assert_ne!(lab.status(SAM_REPLACEMENT_ID), "Settled");
}

#[tokio::test]
async fn pilot_recreated_rule() {
    play("recreated_rule", &[scene!(recreated_rule)]).await;
}

async fn several_paths(lab: &mut Lab) {
    lab.join(PROJECT, SAM).await;
    lab.provision(&[SAM]).await;
    assert_eq!(lab.sent(), [CREATE_SAM]);
    lab.leave(STAFF, SAM).await;
    lab.pass("one path is left").await;
    assert_eq!(lab.sent(), NOTHING);
    assert_eq!(lab.status(SAM_ID), "Settled");
    lab.leave(PROJECT, SAM).await;
    lab.pass("no path is left").await;
    assert_eq!(lab.sent(), [SUSPEND_FIRST]);
}

#[tokio::test]
async fn pilot_several_paths() {
    play("several_paths", &[scene!(several_paths)]).await;
}

// Refusals.

/// The provider's own policy refuses a departure. Only an operator makes the exporter try again.
async fn departure_forbidden(lab: &mut Lab) {
    lab.provision(&[SAM]).await;
    lab.leave(STAFF, SAM).await;
    lab.act(Act::CloseDepartures);
    lab.pass("refused").await;
    assert_eq!(lab.sent(), [SUSPEND_FIRST]);
    assert_eq!(lab.status(SAM_ID), &refused(403));
    lab.act(Act::OpenDepartures);
    lab.pass("the limit is lifted, and the suspension is still due")
        .await;
    assert_eq!(lab.sent(), NOTHING);
    assert_eq!(lab.status(SAM_ID), &refused(403));
}

async fn refuse_create(lab: &mut Lab, status: u16, retry_after: Option<u32>) {
    lab.join(STAFF, SAM).await;
    let refusal = Delivery::Refuse {
        status,
        retry_after,
    };
    lab.plan(Method::POST, "/Users", refusal);
    lab.pass("the create is answered").await;
    assert_eq!(lab.sent(), [CREATE_SAM]);
}

/// This isn't a refusal to the exporter. It tries again by itself.
/// Another request is a new decision for the provider, so a refusal doesn't hold it.
async fn refused_then_changed(lab: &mut Lab) {
    lab.act(Act::CloseGrants);
    lab.join(STAFF, KAI).await;
    lab.pass("refused").await;
    assert_eq!(lab.sent(), [CREATE_KAI]);
    lab.act(Act::OpenGrants);
    lab.pass("the same request stays held").await;
    assert_eq!(lab.sent(), NOTHING);
    assert_eq!(lab.status(KAI_ID), &refused(403));
    let name = Value::new_utf8s("Kai Updated");
    lab.set(KAI, Attribute::DisplayName, name).await;
    lab.pass("another name is another request").await;
    assert_eq!(lab.sent(), [CREATE_KAI]);
    assert_eq!(lab.status(KAI_ID), "Settled");
}

async fn create_throttled(lab: &mut Lab) {
    lab.retry_after = Some(8);
    refuse_create(lab, 429, Some(8)).await;
    lab.pass("before the delay").await;
    assert_eq!(lab.sent(), NOTHING);
    tokio::time::sleep(Duration::from_secs(9)).await;
    lab.pass("after the delay").await;
    assert_eq!(lab.sent(), [CREATE_SAM]);
    assert_eq!(lab.status(SAM_ID), "Settled");
}

/// The exporter can't know that nothing was created, so it never tries again.
async fn stays_uncertain(lab: &mut Lab, status: u16) {
    refuse_create(lab, status, None).await;
    lab.pass("the provider works again").await;
    assert_eq!(lab.sent(), NOTHING);
    lab.leave(STAFF, SAM).await;
    lab.pass("the person leaves").await;
    lab.join(STAFF, SAM).await;
    lab.pass("and returns").await;
    assert_eq!(lab.sent(), NOTHING);
    assert_eq!(lab.status(SAM_ID), "AttemptOutstanding");
}

async fn create_timed_out(lab: &mut Lab) {
    stays_uncertain(lab, 408).await;
}

async fn create_unavailable(lab: &mut Lab) {
    stays_uncertain(lab, 503).await;
}

#[tokio::test]
async fn pilot_refusals() {
    play(
        "refusals",
        &[
            scene!(departure_forbidden),
            scene!(refused_then_changed),
            scene!(create_throttled),
            scene!(create_timed_out),
            scene!(create_unavailable),
        ],
    )
    .await;
}

// The two ways to stop.

/// Stop new grants at the provider. Departures still arrive.
async fn stop_grants_at_the_provider(lab: &mut Lab) {
    lab.provision(&[SAM]).await;
    lab.act(Act::CloseGrants);
    lab.join(STAFF, KAI).await;
    lab.pass("a new account is refused").await;
    assert_eq!(lab.sent(), [CREATE_KAI]);
    assert_eq!(lab.status(KAI_ID), &refused(403));
    lab.leave(STAFF, SAM).await;
    lab.pass("a departure is delivered").await;
    assert_eq!(lab.sent(), [SUSPEND_FIRST]);
    assert_eq!(lab.status(SAM_ID), "Settled");
    lab.act(Act::OpenGrants);
    lab.pass("grants are open again, and nothing is sent").await;
    assert_eq!(lab.sent(), NOTHING);
    assert_eq!(lab.status(KAI_ID), &refused(403));
}

/// The exporter sends nothing at all. It records the departure, and delivers it when it continues.
async fn stop_the_exporter(lab: &mut Lab, stop: Stop) {
    lab.provision(&[SAM]).await;
    lab.stop(stop).await;
    lab.leave(STAFF, SAM).await;
    lab.join(STAFF, KAI).await;
    lab.stopped_pass(stop, "stopped").await;
    assert!(lab.suspension_recorded(SAM_ID));
    lab.resume(stop).await;
    lab.pass("continued").await;
    assert_eq!(lab.sent(), [SUSPEND_FIRST, CREATE_KAI]);
}

async fn pause_the_exporter(lab: &mut Lab) {
    stop_the_exporter(lab, Stop::Pause).await;
}

async fn disable_the_exporter(lab: &mut Lab) {
    stop_the_exporter(lab, Stop::Disable).await;
}

/// Returning removes a suspension that was never sent, so the person keeps the account without a review.
async fn membership_changes_while_stopped(lab: &mut Lab, stop: Stop) {
    lab.provision(&[SAM]).await;
    lab.stop(stop).await;
    lab.leave(STAFF, SAM).await;
    lab.stopped_pass(stop, "first change").await;
    assert!(lab.suspension_recorded(SAM_ID));
    lab.join(STAFF, SAM).await;
    lab.stopped_pass(stop, "second change").await;
    assert!(!lab.suspension_recorded(SAM_ID));
    lab.resume(stop).await;
    lab.pass("continued").await;
    assert_eq!(lab.sent(), NOTHING);
    assert_eq!(lab.status(SAM_ID), "Settled");
}

async fn membership_changes_while_paused(lab: &mut Lab) {
    membership_changes_while_stopped(lab, Stop::Pause).await;
}

async fn membership_changes_while_disabled(lab: &mut Lab) {
    membership_changes_while_stopped(lab, Stop::Disable).await;
}

/// The directory's own clean-up, at a later time.
async fn clean_up(lab: &Lab, later: Duration) {
    let now = duration_from_epoch_now() + later;
    let mut tx = lab.server.write(now).await.unwrap();
    let cleaned = tx.purge_recycled().unwrap() + tx.purge_tombstones().unwrap();
    assert_eq!(cleaned, 1);
    tx.commit().unwrap();
}

async fn entry_changes_while_paused(lab: &mut Lab) {
    lab.provision(&[SAM]).await;
    lab.stop(Stop::Pause).await;
    lab.directory(|tx| tx.internal_delete_uuid(SAM).unwrap())
        .await;
    lab.stopped_pass(Stop::Pause, "first change").await;
    assert!(lab.suspension_recorded(SAM_ID));
    clean_up(lab, RETENTION).await;
}

/// The person is only a tombstone when the exporter continues.
async fn first_clean_up_while_paused(lab: &mut Lab) {
    entry_changes_while_paused(lab).await;
    lab.resume(Stop::Pause).await;
    lab.pass("continued").await;
    assert_eq!(lab.sent(), [SUSPEND_FIRST]);
    assert_eq!(lab.status(SAM_ID), "Settled");
}

/// Nothing in the directory shows that the person left, but the exporter has recorded it.
async fn second_clean_up_while_paused(lab: &mut Lab) {
    entry_changes_while_paused(lab).await;
    clean_up(lab, 2 * RETENTION).await;
    lab.resume(Stop::Pause).await;
    lab.pass("continued").await;
    assert_eq!(lab.sent(), [SUSPEND_FIRST]);
    assert_eq!(lab.status(SAM_ID), "Settled");
}

/// No pass runs between the departure and the last clean-up, as while the server is down. So nothing was
/// recorded, and the account stays active. The contract has the operators compare their own list for this.
async fn clean_ups_without_a_writer(lab: &mut Lab) {
    lab.provision(&[SAM]).await;
    lab.directory(|tx| tx.internal_delete_uuid(SAM).unwrap())
        .await;
    clean_up(lab, RETENTION).await;
    clean_up(lab, 2 * RETENTION).await;
    lab.pass("the writer runs again").await;
    assert_eq!(lab.sent(), NOTHING);
    assert_eq!(lab.status(SAM_ID), &issues("UnknownPerson"));
    assert!(!lab.suspension_recorded(SAM_ID));
}

#[tokio::test]
async fn pilot_stop_procedures() {
    play(
        "stop_procedures",
        &[
            scene!(stop_grants_at_the_provider),
            scene!(pause_the_exporter),
            scene!(disable_the_exporter),
            scene!(membership_changes_while_paused),
            scene!(membership_changes_while_disabled),
            scene!(first_clean_up_while_paused),
            scene!(second_clean_up_while_paused),
            scene!(clean_ups_without_a_writer),
        ],
    )
    .await;
}
