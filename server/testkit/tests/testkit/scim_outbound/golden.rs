//! PIL-01 records from the writer's HTTP requests and committed assignment history.

use super::{
    fixture::{Behaviour, Etags, Fixture, RetryAfterFormat},
    local, local_minimal,
    proxy::{Fault, FaultProxy},
    suite::probe_provider,
    tls::TestCa,
    STAFF_DOMAIN,
};
use hyper::{
    body::Bytes,
    header::{AUTHORIZATION, HOST},
    http::uri::Authority,
    Method, Request,
};
use kanidm_client::{KanidmClient, KanidmClientBuilder};
use kanidm_proto::scim_outbound::{
    AddressPolicy, AliasConfig, Command, EmailMode, Mapping, Mutation, Proposal, Reply, RuleConfig,
    Source, UsernameFormat, WriterBlock,
};
use kanidmd_core::{
    config::{Configuration, IntegrationTestConfig, ServerRole, TlsConfiguration},
    create_server_core,
    scim_outbound::{ActivationStore, Hold, Status, Stopped, Writer},
    CoreHandle,
};
use kanidmd_lib::{
    be::{Backend, BackendConfig},
    entry::EntryInitNew,
    filter,
    idm::scim_outbound::{
        admin, assignment_id,
        storage::{self, Attempt, Change, Config, Health, Outcome},
    },
    prelude::*,
    schema::Schema,
    testkit::{setup_test, TestConfiguration},
};
use kanidmd_testkit::{
    ADMIN_TEST_PASSWORD, ADMIN_TEST_USER, IDM_ADMIN_TEST_PASSWORD, IDM_ADMIN_TEST_USER,
};
use serde_json::{json, Value as Json};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    net::{SocketAddr, TcpListener},
    path::Path,
    process::Command as ProcessCommand,
    sync::{Arc, Mutex},
    time::Instant,
};
use tempfile::NamedTempFile;

pub(super) const DESTINATION: Uuid = uuid!("20b251c4-f496-4b05-9429-71296e73ce05");
const PERSON: Uuid = uuid!("4ad544d0-46bb-4a62-82cb-1bc68bb9c27d");
const RULE: Uuid = uuid!("67c8ce9e-3668-4a84-9f9e-7164b0c877db");
const GROUP: Uuid = uuid!("5f7e7a2c-6d3c-4c43-9d65-1c1c8f0f4a01");
const ALIAS: Uuid = uuid!("5f7e7a2c-6d3c-4c43-9d65-1c1c8f0f4a02");

pub(super) fn check_golden(name: &str, mut record: Json) {
    record.sort_all_objects();
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/testkit/scim_outbound/golden")
        .join(name);
    let actual = format!("{}\n", serde_json::to_string_pretty(&record).unwrap());
    if std::env::var("UPDATE_SCIM_USERS_BASELINE").as_deref() == Ok("1") {
        assert!(
            std::env::var_os("CI").is_none(),
            "Golden regeneration is disabled in CI"
        );
        fs::write(&path, actual).expect("Could not write SCIM Users golden record");
        return;
    }
    let expected = fs::read_to_string(&path).expect("Could not read SCIM Users golden record");
    if expected == actual {
        return;
    }
    let candidate = NamedTempFile::new().expect("Could not create diff input");
    fs::write(candidate.path(), actual).expect("Could not write diff input");
    let diff = ProcessCommand::new("diff")
        .args(["-u", "-L", name, "-L", "observed"])
        .arg(&path)
        .arg(candidate.path())
        .output()
        .expect("Could not run diff for mismatched SCIM Users golden record");
    panic!(
        "SCIM Users golden mismatch:\n{}",
        String::from_utf8_lossy(&diff.stdout)
    );
}

struct Wire {
    at: Instant,
    method: Method,
    target: String,
    headers: BTreeMap<String, Vec<String>>,
    payload: Json,
    correlation_id: Uuid,
}

fn capture(request: &Request<Bytes>) -> Wire {
    let at = Instant::now();
    let headers = request.headers();
    let correlation_id = Uuid::parse_str(headers["x-correlation-id"].to_str().unwrap()).unwrap();
    let mut recorded = BTreeMap::new();
    for name in headers.keys() {
        let values = headers
            .get_all(name)
            .iter()
            .map(|value| match name {
                &AUTHORIZATION => {
                    // The proxy has already matched the exact fixture credential.
                    let auth = value.to_str().unwrap();
                    let token = auth
                        .strip_prefix("Bearer ")
                        .expect("Expected bearer authentication");
                    assert!(Uuid::parse_str(token).is_ok());
                    "<authenticated bearer>".to_string()
                }
                &HOST => {
                    let authority: Authority = value.to_str().unwrap().parse().unwrap();
                    assert_eq!(authority.host(), "localhost");
                    assert!(authority.port_u16().is_some_and(|port| port > 0));
                    "<fixture host:port>".to_string()
                }
                name if name == "x-correlation-id" => {
                    assert!(Uuid::parse_str(value.to_str().unwrap()).is_ok());
                    "<uuid>".to_string()
                }
                _ => value.to_str().map_or_else(
                    |_| value.as_bytes().escape_ascii().to_string(),
                    str::to_string,
                ),
            })
            .collect();
        recorded.insert(name.to_string(), values);
    }
    assert_eq!(headers.get_all(AUTHORIZATION).iter().count(), 1);
    assert_eq!(headers.get_all(HOST).iter().count(), 1);
    assert_eq!(headers.get_all("x-correlation-id").iter().count(), 1);
    assert!(request.uri().authority().is_none());
    let payload = if request.body().is_empty() {
        Json::Null
    } else {
        serde_json::from_slice(request.body()).expect("Expected a JSON payload")
    };
    Wire {
        at,
        method: request.method().clone(),
        target: request.uri().path_and_query().unwrap().to_string(),
        headers: recorded,
        payload,
        correlation_id,
    }
}

impl Wire {
    fn record(self) -> Json {
        json!({
            "method": self.method.as_str(),
            "target": self.target,
            "headers": self.headers,
            "payload": self.payload,
        })
    }
}

pub(super) fn normalise_record(record: &mut Json) {
    match record {
        Json::Object(fields) => {
            for (key, value) in fields {
                if value.is_null() {
                    continue;
                }
                match key.as_str() {
                    "endpoint" | "location" => {
                        let url = Url::parse(value.as_str().unwrap()).unwrap();
                        assert_eq!(url.scheme(), "https");
                        assert_eq!(url.host_str(), Some("localhost"));
                        assert!(url.username().is_empty() && url.password().is_none());
                        assert!(url.query().is_none() && url.fragment().is_none());
                        *value = json!(url.path());
                    }
                    "correlation_id" | "config_revision" => {
                        assert!(Uuid::parse_str(value.as_str().unwrap()).is_ok());
                        *value = json!("<uuid>");
                    }
                    "created" | "provider_time" | "observed_at" | "started_at" => {
                        assert!(value.is_i64() || value.is_u64());
                        *value = json!("<time>");
                    }
                    _ => normalise_record(value),
                }
            }
        }
        Json::Array(elements) => elements.iter_mut().for_each(normalise_record),
        _ => {}
    }
}

fn retry_delay(observed_at: Option<u64>, retry_at: u64, expected: Option<u64>) -> u64 {
    let delay = retry_at
        .checked_sub(observed_at.expect("Retry has no observation time"))
        .unwrap();
    expected
        .filter(|expected| delay.abs_diff(*expected) <= 1)
        .unwrap_or(delay)
}

pub(super) fn attempt_record(attempt: &Attempt, expected_delay: Option<u64>) -> Json {
    let mut record = json!(attempt);
    if let Outcome::Rejected {
        retry_at: Some(retry_at),
        ..
    } = attempt.outcome
    {
        let rejected = record["outcome"]["Rejected"].as_object_mut().unwrap();
        rejected.remove("retry_at");
        rejected.insert(
            "retry_delay_seconds".to_string(),
            json!(retry_delay(attempt.observed_at, retry_at, expected_delay)),
        );
    }
    record
}

pub(super) fn status_record(
    status: &Status,
    last: Option<&Attempt>,
    expected_delay: Option<u64>,
) -> Json {
    match status {
        Status::Settled => json!("Settled"),
        Status::Held(hold) => match hold {
            Hold::Issues(issues) => json!({"Issues": issues}),
            Hold::Refused(code) => json!({"Refused": code}),
            Hold::RateLimited(retry_at) => {
                let last = last.expect("Rate limit has no attempt");
                assert!(
                    matches!(last.outcome, Outcome::Rejected { retry_at: Some(at), .. } if at == *retry_at)
                );
                json!({"RateLimited": {"retry_delay_seconds": retry_delay(last.observed_at, *retry_at, expected_delay)}})
            }
            Hold::Storage(error) => json!({"Storage": error}),
            Hold::AttemptOutstanding => json!("AttemptOutstanding"),
            Hold::NoVersion => json!("NoVersion"),
            Hold::PendingReinstatement => json!("PendingReinstatement"),
            Hold::RecoveryRequired => json!("RecoveryRequired"),
            Hold::Unsettled => json!("Unsettled"),
        },
    }
}

fn person_and_group() -> [EntryInitNew; 2] {
    let mut person = EntryInitNew::new();
    for (attribute, value) in [
        (Attribute::Class, EntryClass::Object.to_value()),
        (Attribute::Class, EntryClass::Person.to_value()),
        (Attribute::Class, EntryClass::Account.to_value()),
        (Attribute::Uuid, Value::Uuid(PERSON)),
        (Attribute::Name, Value::new_iname("sam")),
        (Attribute::DisplayName, Value::new_utf8s("Sam Example")),
    ] {
        person.add_ava(attribute, value);
    }
    let mut group = EntryInitNew::new();
    for (attribute, value) in [
        (Attribute::Class, EntryClass::Object.to_value()),
        (Attribute::Class, EntryClass::Group.to_value()),
        (Attribute::Uuid, Value::Uuid(GROUP)),
        (Attribute::Name, Value::new_iname("scim_fixture_group")),
        (Attribute::Member, Value::ReferN(PERSON)),
    ] {
        group.add_ava(attribute, value);
    }
    [person, group]
}

pub(super) fn modify(
    tx: &mut QueryServerWriteTransaction<'_>,
    id: Uuid,
    changes: ModifyList<ModifyInvalid>,
) {
    let filter = filter!(f_eq(Attribute::Uuid, PartialValue::Uuid(id)));
    let event = ModifyEvent::new_internal(
        filter.validate(tx.get_schema()).unwrap(),
        changes.validate(tx.get_schema()).unwrap(),
    );
    tx.modify(&event).unwrap();
}

fn apply_rule(tx: &mut QueryServerWriteTransaction<'_>, operator: &Identity, alias: Option<&str>) {
    let revision = Config::read(tx, DESTINATION).unwrap().revision;
    let rule = RuleConfig {
        name: None,
        sources: BTreeSet::from([Source::Group(GROUP)]),
        primary: Mapping::LowercaseName {
            suffix: alias.map_or_else(String::new, |_| format!("@{STAFF_DOMAIN}")),
        },
        display_name: true,
        display_mapping: None,
        display_ownership: Default::default(),
        aliases: alias
            .map(|alias| {
                (
                    ALIAS,
                    AliasConfig {
                        value: Mapping::Fixed(alias.to_string()),
                        required: true,
                        sources: None,
                    },
                )
            })
            .into_iter()
            .collect(),
        retired: false,
    };
    admin::mutate(
        tx,
        operator,
        Mutation {
            destination: Some(DESTINATION),
            command: Command::Apply {
                proposal: Proposal {
                    revision,
                    rules: BTreeMap::from([(RULE, rule)]),
                    loss_threshold: None,
                },
                confirmation: None,
            },
        },
        |_| None,
    )
    .unwrap();
}

/// Configure, enable and activate the one destination of a disposable server.
pub(super) async fn activate_writer(
    server: &QueryServer,
    ca: &TestCa,
    (endpoint, token): (&Url, &str),
    policy: AddressPolicy,
    entries: Vec<EntryInitNew>,
    apply_rules: impl FnOnce(&mut QueryServerWriteTransaction<'_>, &Identity),
) -> (Identity, Writer) {
    let mut tx = server.write(duration_from_epoch_now()).await.unwrap();
    assert_eq!(
        (tx.get_domain_version(), tx.get_domain_patch_level()),
        (18, 11)
    );
    storage::check_schema(&tx).unwrap();
    let create = CreateEvent::new_internal(entries);
    tx.create(&create).unwrap();
    // This operator already has directory visibility. Give it the separate outbound role.
    modify(
        &mut tx,
        UUID_IDM_SCIM_ADMINS,
        ModifyList::new_append(Attribute::Member, Value::ReferN(UUID_IDM_ADMIN)),
    );
    tx.commit().unwrap();
    let mut tx = server.write(duration_from_epoch_now()).await.unwrap();
    let filter = filter!(f_eq(Attribute::Uuid, PartialValue::Uuid(UUID_IDM_ADMIN)))
        .validate(tx.get_schema())
        .unwrap();
    let operator = tx
        .search(&SearchEvent {
            ident: create.ident,
            filter: filter.clone(),
            filter_orig: filter,
            attrs: None,
            effective_access_check: false,
        })
        .unwrap()
        .pop()
        .unwrap();
    let operator = Identity::from_impersonate_entry_readwrite(operator);
    let config = Config::create(&mut tx, DESTINATION, endpoint.clone(), policy).unwrap();
    let config = config
        .change(&mut tx, Change::Credential(Some(token.into())))
        .unwrap();
    let replica = tx.scim_outbound_replica();
    let config = config.change(&mut tx, Change::Designate(replica)).unwrap();
    let designation = config.designation.unwrap();
    apply_rules(&mut tx, &operator);

    // Seed the saved activation of this one disposable writer. Administration and
    // handover have their own tests. The writer still reads and checks the actual record.
    fs::write(
        ca.dir.path().join("kanidm.db.scim-outbound.json"),
        json!({"version": 1, "active": {(DESTINATION.to_string()): designation}, "restored": false, "retired": []}).to_string(),
    )
    .unwrap();
    let activation = ActivationStore::for_database(&ca.dir.path().join("kanidm.db"));
    let revision = Config::read(&mut tx, DESTINATION).unwrap().revision;
    admin::mutate(
        &mut tx,
        &operator,
        Mutation {
            destination: Some(DESTINATION),
            command: Command::Enable {
                revision,
                generation: designation.generation,
            },
        },
        |id| activation.get(id).unwrap(),
    )
    .unwrap();
    tx.commit().unwrap();
    let writer = Writer::new(
        server.clone(),
        activation,
        BTreeMap::from([(DESTINATION, fs::read(ca.certificate_path()).unwrap())]),
    );
    (operator, writer)
}

pub(super) fn free_address() -> SocketAddr {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.local_addr().unwrap()
}

/// A server with a database on disk, which [`serve`] can open once this one is dropped.
pub(super) async fn disk_server(ca: &TestCa, origin: &Url) -> QueryServer {
    let schema = Schema::new().unwrap();
    let indexes = schema.write().reload_idxmeta();
    let backend = Backend::new(
        BackendConfig::new(
            Some(&ca.dir.path().join("kanidm.db")),
            1,
            kanidm_proto::internal::FsType::Generic,
            Some(2048),
        ),
        indexes,
        false,
    )
    .unwrap();
    let now = duration_from_epoch_now();
    let domain = origin.host_str().unwrap().to_string();
    let server = QueryServer::new(backend, schema, domain, now).unwrap();
    server.initialise_helper(now, 18).await.unwrap();
    server
}

pub(super) async fn recover_idm_admin(server: &QueryServer, origin: &Url) {
    let now = duration_from_epoch_now();
    let (idm, _, _) = IdmServer::new(server.clone(), origin, true, now)
        .await
        .unwrap();
    let mut tx = idm.proxy_write(now).await.unwrap();
    tx.recover_account(IDM_ADMIN_TEST_USER, Some(IDM_ADMIN_TEST_PASSWORD))
        .unwrap();
    tx.commit().unwrap();
}

/// What a serving core is for. The test copy of the web client needs the integration-test mode, which
/// disables the outbound writer, so one core can't have both.
#[derive(Clone, Copy)]
pub(super) enum Serve {
    OutboundWriter,
    WebClient,
}

/// Run a serving core on the database of [`disk_server`], and connect to it as an administrator.
/// This fails if the core can't start, such as when something else took the address.
pub(super) async fn serve(
    ca: &TestCa,
    address: SocketAddr,
    origin: Url,
    purpose: Serve,
) -> Result<(CoreHandle, KanidmClient), ()> {
    let mut config = Configuration::new_for_test();
    config.address = vec![address.to_string()];
    config.adminbindpath = ca
        .dir
        .path()
        .join("admin.sock")
        .to_str()
        .unwrap()
        .to_string();
    config.db_path = Some(ca.dir.path().join("kanidm.db"));
    config.migration_path = Some(ca.dir.path().join("migrations"));
    config.domain = origin.host_str().unwrap().to_string();
    config.origin = origin;
    config.tls_config = Some(TlsConfiguration {
        chain: ca.dir.path().join("chain.pem"),
        key: ca.dir.path().join("key.pem"),
        client_ca: None,
    });
    config.scim_outbound_ca = BTreeMap::from([(DESTINATION, ca.certificate_path())]);
    if matches!(purpose, Serve::WebClient) {
        config.role = ServerRole::WriteReplica;
        config.integration_test_config = Some(Box::new(IntegrationTestConfig {
            admin_user: ADMIN_TEST_USER.to_string(),
            admin_password: ADMIN_TEST_PASSWORD.to_string(),
            idm_admin_user: IDM_ADMIN_TEST_USER.to_string(),
            idm_admin_password: IDM_ADMIN_TEST_PASSWORD.to_string(),
            web_client_path: concat!(env!("CARGO_MANIFEST_DIR"), "/web-client").into(),
        }));
    }
    let core = create_server_core(config, false).await?;
    let client = KanidmClientBuilder::new()
        .address(format!("https://localhost:{}", address.port()))
        .enable_native_ca_roots(false)
        .no_proxy()
        .add_root_certificate_filepath(ca.certificate_path().to_str().unwrap())
        .unwrap()
        .build()
        .unwrap();
    client
        .auth_simple_password(IDM_ADMIN_TEST_USER, IDM_ADMIN_TEST_PASSWORD)
        .await
        .unwrap();
    Ok((core, client))
}

struct Lab {
    server: QueryServer,
    operator: Identity,
    fixture: Arc<Fixture>,
    proxy: FaultProxy,
    writer: Writer,
    wire: Arc<Mutex<Vec<Wire>>>,
    _ca: TestCa,
}

impl Lab {
    async fn new(behaviour: Behaviour) -> Self {
        Self::start(behaviour, EmailMode::ManagedAliases, |_, _| {}).await
    }

    async fn start(
        behaviour: Behaviour,
        mode: EmailMode,
        before_forward: impl Fn(&Fixture, &Request<Bytes>) + Send + Sync + 'static,
    ) -> Self {
        let server = setup_test(TestConfiguration {
            domain_level: 18,
            ..Default::default()
        })
        .await;
        // Other scenarios may already be serving requests on this runtime.
        let ca = tokio::task::spawn_blocking(TestCa::generate).await.unwrap();
        Self::start_on(server, ca, behaviour, mode, before_forward).await
    }

    async fn start_on(
        server: QueryServer,
        ca: TestCa,
        behaviour: Behaviour,
        mode: EmailMode,
        before_forward: impl Fn(&Fixture, &Request<Bytes>) + Send + Sync + 'static,
    ) -> Self {
        let fixture = Arc::new(
            Fixture::start(
                &ca,
                Behaviour {
                    emails_are_aliases: mode == EmailMode::ManagedAliases,
                    ..behaviour
                },
            )
            .await,
        );
        let wire_log = Arc::new(Mutex::new(Vec::new()));
        let observed = Arc::clone(&wire_log);
        let provider = Arc::clone(&fixture);
        let proxy = FaultProxy::start_observed(
            &ca,
            fixture.credential(),
            Some(&ca.certificate_path()),
            Some(Arc::new(move |request| {
                let record = capture(request);
                observed.lock().unwrap().push(record);
                before_forward(&provider, request);
            })),
        )
        .await;
        let credential = proxy.credential();

        let policy = match mode {
            EmailMode::ManagedAliases => AddressPolicy {
                username_format: UsernameFormat::Email,
                email_mode: mode,
                allowed_domains: BTreeSet::from([STAFF_DOMAIN.to_string()]),
                one_per_person_per_domain: false,
            },
            EmailMode::Contacts => AddressPolicy::default(),
        };
        let (operator, writer) = activate_writer(
            &server,
            &ca,
            (credential.endpoint(), credential.expose()),
            policy,
            person_and_group().into(),
            |tx, operator| {
                apply_rule(
                    tx,
                    operator,
                    (mode == EmailMode::ManagedAliases).then_some("fixture-old@example.org"),
                )
            },
        )
        .await;
        Self {
            server,
            operator,
            fixture,
            proxy,
            writer,
            wire: wire_log,
            _ca: ca,
        }
    }

    async fn modify(&self, id: Uuid, changes: ModifyList<ModifyInvalid>) {
        let mut tx = self.server.write(duration_from_epoch_now()).await.unwrap();
        modify(&mut tx, id, changes);
        tx.commit().unwrap();
    }

    async fn pass(&self) -> Json {
        self.record_pass(None, false).await
    }

    async fn record_pass(&self, expected_delay: Option<u64>, check_create_wait: bool) -> Json {
        let id = assignment_id(DESTINATION, PERSON, RULE);
        let previous_attempts = {
            let mut tx = self.server.read().await.unwrap();
            Config::assignments(&mut tx, DESTINATION)
                .unwrap()
                .get(&id)
                .map_or(0, |row| row.attempts.len())
        };
        let report = self.writer.reconcile(DESTINATION).await;
        let mut tx = self.server.read().await.unwrap();
        let assignments = Config::assignments(&mut tx, DESTINATION).unwrap();
        let requests = std::mem::take(&mut *self.wire.lock().unwrap());
        let row = assignments.get(&id);
        let attempts = row.map_or(&[][..], |row| &row.attempts[previous_attempts..]);
        assert!(
            requests
                .iter()
                .filter(|request| matches!(request.method, Method::POST | Method::PATCH))
                .map(|request| request.correlation_id)
                .eq(attempts
                    .iter()
                    .filter(|attempt| attempt.outcome != Outcome::NotSent)
                    .map(|attempt| attempt.correlation_id)),
            "Wire mutation correlation IDs must match the committed attempts in order"
        );
        let create_wait =
            check_create_wait.then(|| {
                let post = requests
                    .iter()
                    .position(|request| request.method == Method::POST)
                    .expect("Missing create");
                let login_lookup = requests[..post]
                    .iter()
                    .rev()
                    .find(|request| request.target.contains("?filter=userName+eq+"))
                    .expect("Missing login preflight before create");
                let elapsed = requests[post].at.duration_since(login_lookup.at);
                assert!((Duration::from_secs(3)..Duration::from_millis(4750)).contains(&elapsed),
                "Expected a 3-second create wait after the login preflight, observed {elapsed:?}");
                3
            });
        let last = row.and_then(|row| row.attempts.last());
        let mut row = json!(row.map(|row| json!({
            "revision": row.revision,
            "completed_revision": row.completed_revision,
            "desired": row.desired,
            "suspension_pending": row.pending_suspension(),
            "managed_aliases": row.managed_aliases,
            "confirmed": row.confirmed,
            "attempt_count": row.attempts.len(),
            "last_attempt": last.map(|attempt| attempt_record(attempt, expected_delay)),
        })));
        normalise_record(&mut row);
        let stopped = report.stopped.map(|reason| match reason {
            Stopped::Quarantined(_) => json!({"Quarantined": "<time>"}),
            _ => json!(format!("{reason:?}")),
        });
        let mut record = json!({
            "domain_level": tx.get_domain_version(),
            "patch_level": tx.get_domain_patch_level(),
            "status": report.assignments.get(&id).map(|status| status_record(status, last, expected_delay)),
            "stopped": stopped,
            "inventory_complete": report.complete,
            "incomplete_read": report.incomplete_read,
            "unresolved": report.unresolved,
            "assignment": row,
            "requests": requests.into_iter().map(Wire::record).collect::<Vec<_>>(),
        });
        if let Some(seconds) = create_wait {
            record["create_wait_seconds"] = json!(seconds);
        }
        record
    }
}

#[tokio::test]
async fn users_baseline_lifecycle() {
    let lab = Lab::new(Behaviour::default()).await;
    let created = lab.pass().await;

    lab.modify(
        PERSON,
        ModifyList::new_purge_and_set(
            Attribute::DisplayName,
            Value::new_utf8s("Sam Example Updated"),
        ),
    )
    .await;
    lab.fixture
        .set_behaviour(|behaviour| behaviour.etags = Etags::None);
    let no_version = lab.pass().await;
    lab.fixture
        .set_behaviour(|behaviour| behaviour.etags = Etags::Strong);
    let display_name = lab.pass().await;

    let mut tx = lab.server.write(duration_from_epoch_now()).await.unwrap();
    apply_rule(&mut tx, &lab.operator, Some("fixture-new@example.org"));
    tx.commit().unwrap();
    let aliases = lab.pass().await;

    lab.fixture
        .set_behaviour(|behaviour| behaviour.etags = Etags::None);
    lab.modify(GROUP, ModifyList::new_purge(Attribute::Member))
        .await;
    let suspended = lab.pass().await;
    lab.modify(
        GROUP,
        ModifyList::new_append(Attribute::Member, Value::ReferN(PERSON)),
    )
    .await;
    let reinstatement = lab.pass().await;

    check_golden(
        "lifecycle.json",
        json!({
            "created": created,
            "no_version": no_version,
            "display_name": display_name,
            "aliases": aliases,
            "suspended": suspended,
            "reinstatement": reinstatement,
        }),
    );
}

#[tokio::test]
async fn users_baseline_outcomes() {
    async fn pass(behaviour: Behaviour, fault: Option<Fault>) -> Json {
        let lab = Lab::new(behaviour).await;
        if let Some(fault) = fault {
            lab.proxy.inject(fault);
        }
        lab.pass().await
    }

    let default = Behaviour::default();
    async fn throttled(format: RetryAfterFormat, delay: u64) -> Json {
        let lab = Lab::new(Behaviour {
            rate_limit: Some(3600),
            retry_after_format: format,
            ..Behaviour::default()
        })
        .await;
        lab.record_pass(Some(delay), false).await
    }

    let (uncertain, rejected, rate_limited, rate_default, rate_date, unverified, storage, issues) = tokio::join!(
        pass(default.clone(), Some(Fault::LoseRequest)),
        pass(
            Behaviour {
                domains: vec!["other.invalid".to_string()],
                ..default.clone()
            },
            None
        ),
        throttled(RetryAfterFormat::Seconds, 3600),
        throttled(RetryAfterFormat::Absent, 60),
        throttled(RetryAfterFormat::Date, 3600),
        pass(
            Behaviour {
                return_created_user: false,
                fail_reads: true,
                hidden_lists: 100,
                ..default.clone()
            },
            None
        ),
        pass(
            Behaviour {
                report_date: false,
                ..default.clone()
            },
            None
        ),
        async {
            let lab = Lab::new(default.clone()).await;
            lab.fixture.add_local_user("sam@example.org", None);
            lab.pass().await
        },
    );

    let lab = Lab::new(default.clone()).await;
    let (not_sent, ()) = tokio::join!(lab.pass(), async {
        tokio::time::timeout(Duration::from_secs(10), lab.proxy.login_lookup())
            .await
            .expect("The writer did not send the login preflight");
        lab.proxy.inject(Fault::RefuseConnection);
    });
    let lab = Lab::new(default.clone()).await;
    let mut tx = lab.server.write(duration_from_epoch_now()).await.unwrap();
    let mut health = Health::read(&mut tx, DESTINATION).unwrap();
    health.restored = true;
    health.save(&mut tx, DESTINATION).unwrap();
    tx.commit().unwrap();
    let recovery_required = lab.pass().await;

    let lab = Lab::start(default, EmailMode::ManagedAliases, |fixture, request| {
        if request.method() == Method::PATCH {
            // A simultaneous provider edit advances the ETag without changing routing.
            let external_id = assignment_id(DESTINATION, PERSON, RULE);
            fixture.rename(
                "fixture:1",
                "sam@example.org",
                Some(&external_id.to_string()),
            );
        }
    })
    .await;
    assert_eq!(lab.pass().await["status"], "Settled");
    lab.modify(
        PERSON,
        ModifyList::new_purge_and_set(
            Attribute::DisplayName,
            Value::new_utf8s("Sam Example Updated"),
        ),
    )
    .await;
    let unsettled = lab.pass().await;

    check_golden(
        "outcomes.json",
        json!({
            "uncertain": uncertain,
            "rejected": rejected,
            "rate_limited": rate_limited,
            "rate_limited_default": rate_default,
            "rate_limited_date": rate_date,
            "unverified": unverified,
            "issues": issues,
            "storage": storage,
            "not_sent": not_sent,
            "recovery_required": recovery_required,
            "unsettled": unsettled,
        }),
    );
}

#[tokio::test]
async fn users_baseline_contacts() {
    async fn location_only() -> Json {
        let lab = Lab::start(
            Behaviour {
                base_path: "",
                return_created_user: false,
                ..Behaviour::default()
            },
            EmailMode::Contacts,
            |_, _| {},
        )
        .await;
        lab.pass().await
    }

    async fn lifecycle() -> Json {
        let lab = Lab::start(Behaviour::default(), EmailMode::Contacts, |_, _| {}).await;
        let created = lab.record_pass(None, true).await;
        lab.modify(
            PERSON,
            ModifyList::new_purge_and_set(
                Attribute::DisplayName,
                Value::new_utf8s("Sam Example Updated"),
            ),
        )
        .await;
        let display_name = lab.pass().await;
        lab.modify(GROUP, ModifyList::new_purge(Attribute::Member))
            .await;
        let suspended = lab.pass().await;
        for entry in 0..100 {
            lab.fixture
                .add_local_user(&format!("fixture-person-{entry}"), None);
        }
        let paginated_inventory = lab.pass().await;
        json!({
            "created": created,
            "display_name": display_name,
            "suspended": suspended,
            "paginated_inventory": paginated_inventory,
        })
    }

    let (lifecycle, location_only) = tokio::join!(lifecycle(), location_only());
    check_golden(
        "contacts.json",
        json!({
            "lifecycle": lifecycle,
            "location_only": location_only,
        }),
    );
}

#[tokio::test]
async fn users_baseline_credential_probe() {
    sketching::test_init();
    let ca = TestCa::generate();
    let address = free_address();
    let origin = Url::parse(&format!("https://localhost:{}", address.port())).unwrap();
    // Integration-test server mode disables the outbound writer.
    let server = disk_server(&ca, &origin).await;
    let lab = Lab::start_on(
        server,
        ca,
        Behaviour::default(),
        EmailMode::Contacts,
        |_, _| {},
    )
    .await;
    lab.modify(GROUP, ModifyList::new_purge(Attribute::Member))
        .await;
    recover_idm_admin(&lab.server, &origin).await;
    let mut tx = lab.server.read().await.unwrap();
    let revision = Config::read(&mut tx, DESTINATION).unwrap().revision;
    drop(tx);
    let Lab {
        server,
        writer,
        proxy,
        _ca: ca,
        fixture,
        wire,
        ..
    } = lab;
    drop((server, writer));

    let (mut core, client) = serve(&ca, address, origin, Serve::OutboundWriter)
        .await
        .unwrap();
    let reply = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let reply = client
                .perform_post_request::<_, Reply>(
                    "/v1/scim_outbound",
                    Mutation {
                        destination: Some(DESTINATION),
                        command: Command::TestCredential { revision },
                    },
                )
                .await?;
            // The worker starts a pass when the server comes up.
            if !matches!(reply, Reply::WriterBlocked(WriterBlock::Busy)) {
                break Ok::<_, kanidm_client::ClientError>(reply);
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await;
    core.shutdown().await;
    assert!(matches!(reply.unwrap().unwrap(), Reply::CredentialVerified));

    // The background writer may read an empty inventory. The admin probe has its own request.
    let probes: Vec<_> = std::mem::take(&mut *wire.lock().unwrap())
        .into_iter()
        .filter(|request| request.target != "/scim/v2/Users?startIndex=1&count=100")
        .map(Wire::record)
        .collect();
    assert_eq!(probes.len(), 1);
    check_golden(
        "credential-probe.json",
        json!({"verified": true, "requests": probes}),
    );
    drop((proxy, fixture));
}

#[tokio::test]
async fn users_baseline_provider_checks() {
    let managed = local(Behaviour::default()).await;
    let minimal = local_minimal().await;
    let (managed, minimal) = tokio::join!(
        probe_provider(&managed.harness, EmailMode::ManagedAliases),
        probe_provider(&minimal.harness, EmailMode::Contacts),
    );
    check_golden(
        "provider.json",
        json!({"managed_aliases": managed, "contacts": minimal}),
    );
}
