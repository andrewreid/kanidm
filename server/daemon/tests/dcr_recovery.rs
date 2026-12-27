//! Actual offline CLI processes over disposable, synthetic databases.
use rusqlite::{types::Value as SqlValue, Connection};
use serde_json::{json, Value};
use std::{
    fs::{self, File},
    io::ErrorKind,
    net::TcpListener,
    path::Path,
    process::{Output, Stdio},
};
use tempfile::TempDir;

mod common;
use common::{cli, run, setup, start_server};

const STATUS: [&str; 3] = ["database", "dcr-recovery", "status"];
const MARK: [&str; 4] = ["database", "dcr-recovery", "mark-copy", "--attest-isolated"];
const OTHER_ID: &str = "00000000-0000-4000-8000-000000000099";

fn fixture() -> TempDir {
    let dir = setup();
    Connection::open(dir.path().join("kanidm.db"))
        .unwrap()
        .execute_batch("CREATE TABLE db_version (id TEXT PRIMARY KEY, version INTEGER NOT NULL)")
        .unwrap();
    dir
}

fn success(output: Output) -> Value {
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let envelope: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(envelope["status"], "ok");
    assert_eq!(envelope.as_object().unwrap().len(), 2);
    let inspection = envelope["output"].clone();
    assert_eq!(inspection.as_object().unwrap().len(), 5);
    for field in ["hold_id", "previous_hold_id", "reason", "last_recovery"] {
        assert!(inspection.get(field).is_some());
    }
    inspection
}

fn status(path: &Path) -> Value {
    success(cli(path).args(STATUS).output().unwrap())
}

fn mark(path: &Path) -> Value {
    success(cli(path).args(MARK).output().unwrap())
}

fn release_args<'a>(id: &'a str, reference: &'a str, resolution: &'a str) -> [&'a str; 11] {
    [
        "database",
        "dcr-recovery",
        "release",
        "--hold-id",
        id,
        "--evidence-ref",
        reference,
        "--attest-isolated",
        "--resolution",
        resolution,
        "--attest-recovery-complete",
    ]
}

fn assert_error(output: Output, reason: &str) {
    assert!(!output.status.success());
    let result: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(result, json!({"status":"error", "reason":reason}));
}

fn bytes(path: &Path) -> Vec<u8> {
    fs::read(path.join("kanidm.db")).unwrap()
}

fn rows(path: &Path, table: &str) -> Vec<Vec<SqlValue>> {
    let connection = Connection::open(path.join("kanidm.db")).unwrap();
    let mut statement = connection
        .prepare(&format!("SELECT * FROM {table} ORDER BY rowid"))
        .unwrap();
    let columns = statement.column_count();
    statement
        .query_map([], |row| (0..columns).map(|index| row.get(index)).collect())
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

#[test]
fn mark_rotates_copied_holds_and_release_persists_exact_receipt() {
    let dir = fixture();
    let path = dir.path();
    let before = bytes(path);
    assert_eq!(
        status(path),
        json!({"state":"Unheld", "hold_id":null,
        "previous_hold_id":null, "reason":null, "last_recovery":null})
    );
    assert_eq!(bytes(path), before);
    let first = mark(path);
    assert_eq!(first["state"], "Held");
    assert_eq!(first["reason"], "PhysicalCopy");
    assert_eq!(first["previous_hold_id"], Value::Null);
    assert_eq!(first["last_recovery"], Value::Null);
    let copy = fixture();
    fs::copy(path.join("kanidm.db"), copy.path().join("kanidm.db")).unwrap();
    let copied = mark(copy.path());
    assert_ne!(copied["hold_id"], first["hold_id"]);
    assert_eq!(copied["previous_hold_id"], first["hold_id"]);
    assert_eq!(status(path), first);
    let second = mark(path);
    assert_ne!(second["hold_id"], first["hold_id"]);
    assert_eq!(second["previous_hold_id"], first["hold_id"]);
    let old = first["hold_id"].as_str().unwrap();
    assert_error(
        cli(path)
            .args(release_args(old, "CASE-42", "reconciled"))
            .output()
            .unwrap(),
        "HoldMismatch",
    );
    assert_eq!(status(path), second);
    let current = second["hold_id"].as_str().unwrap();
    let released = success(
        cli(path)
            .args(release_args(current, "CASE-42", "reconciled"))
            .output()
            .unwrap(),
    );
    assert_eq!(released["state"], "Unheld");
    assert_eq!(released["hold_id"], Value::Null);
    assert_eq!(released["previous_hold_id"], Value::Null);
    assert_eq!(released["reason"], Value::Null);
    let receipt = &released["last_recovery"];
    assert_eq!(receipt.as_object().unwrap().len(), 7);
    assert_eq!(receipt["released_hold_id"], second["hold_id"]);
    assert_eq!(receipt["previous_hold_id"], first["hold_id"]);
    assert_eq!(receipt["evidence_ref"], "CASE-42");
    assert_eq!(receipt["resolution"], "Reconciled");
    assert_eq!(receipt["reason"], "PhysicalCopy");
    assert!(receipt["released_at_unix_seconds"].as_u64().unwrap() > 0);
    #[cfg(unix)]
    assert_eq!(
        receipt["operator_uid"],
        kanidm_utils_users::get_effective_uid()
    );
    assert_eq!(status(path), released);
    let before = bytes(path);
    assert_error(
        cli(path)
            .args(release_args(current, "CASE-43", "invalidated"))
            .output()
            .unwrap(),
        "NotHeld",
    );
    assert_eq!(bytes(path), before);
    let next = mark(path);
    assert_eq!(next["previous_hold_id"], Value::Null);
    assert_eq!(next["last_recovery"], Value::Null);
    let released = success(
        cli(path)
            .args(release_args(
                next["hold_id"].as_str().unwrap(),
                "CASE-44",
                "invalidated",
            ))
            .output()
            .unwrap(),
    );
    assert_eq!(released["last_recovery"]["resolution"], "Invalidated");
}

#[test]
fn invalid_arguments_are_redacted_and_do_not_change_state() {
    let dir = fixture();
    let path = dir.path();
    let held = mark(path);
    let current = held["hold_id"].as_str().unwrap();
    let before = bytes(path);
    for reference in [
        "",
        "SECRET REF",
        "SECRET\nREF",
        "SECRETéREF",
        &"S".repeat(257),
    ] {
        let output = cli(path)
            .args(release_args(current, reference, "reconciled"))
            .output()
            .unwrap();
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert!(!stderr.contains("SECRET"));
        assert!(!stderr.contains(reference) || reference.is_empty());
        assert_error(output, "InvalidArguments");
        assert_eq!(bytes(path), before);
    }
    for id in [
        "00000000-0000-0000-0000-000000000000",
        "SECRET-MALFORMED-UUID",
    ] {
        let output = cli(path)
            .args(release_args(id, "CASE-42", "reconciled"))
            .output()
            .unwrap();
        assert!(!String::from_utf8_lossy(&output.stderr).contains(id));
        assert_error(output, "InvalidArguments");
        assert_eq!(bytes(path), before);
    }
    // Required booleans cannot be supplied by an environment value.
    for flag in ["--attest-isolated", "--attest-recovery-complete"] {
        let args = release_args(current, "CASE-42", "reconciled");
        let args: Vec<_> = args.into_iter().filter(|value| *value != flag).collect();
        let output = cli(path)
            .env("KANIDM_ATTEST_ISOLATED", "true")
            .env("KANIDM_ATTEST_RECOVERY_COMPLETE", "true")
            .args(args)
            .output()
            .unwrap();
        assert!(!output.status.success());
        assert!(output.stdout.is_empty());
        assert_eq!(bytes(path), before);
    }
    assert!(!run(path, &["database", "dcr-recovery", "mark-copy"]));
    assert_eq!(bytes(path), before);
}

#[test]
fn invalid_metadata_is_successfully_classified_and_preserved() {
    let dir = fixture();
    let path = dir.path();
    let connection = Connection::open(path.join("kanidm.db")).unwrap();
    connection
        .execute_batch(
            "INSERT INTO db_version VALUES ('dcr_restore_hold',2);
        CREATE TABLE dcr_restore_hold (id INTEGER PRIMARY KEY, record BLOB NOT NULL);
        INSERT INTO dcr_restore_hold VALUES (1,X'00FF534543524554')",
        )
        .unwrap();
    drop(connection);
    let before = bytes(path);
    assert_eq!(
        status(path),
        json!({"state":"Invalid", "hold_id":null,
        "previous_hold_id":null, "reason":null, "last_recovery":null})
    );
    assert_error(cli(path).args(MARK).output().unwrap(), "InvalidMetadata");
    assert_error(
        cli(path)
            .args(release_args(OTHER_ID, "CASE-42", "reconciled"))
            .output()
            .unwrap(),
        "InvalidMetadata",
    );
    assert_error(
        cli(path)
            .args(release_args(OTHER_ID, "SECRET REF", "reconciled"))
            .output()
            .unwrap(),
        "InvalidArguments",
    );
    assert_eq!(bytes(path), before);
    let connection = Connection::open(path.join("kanidm.db")).unwrap();
    connection
        .execute_batch("DROP TABLE dcr_restore_hold")
        .unwrap();
    drop(connection);
    let before = bytes(path);
    assert_eq!(status(path)["state"], "Invalid");
    assert_error(cli(path).args(MARK).output().unwrap(), "InvalidMetadata");
    assert_eq!(bytes(path), before);
}

#[test]
fn existing_regular_database_and_persistent_exclusive_lock_are_required() {
    let dir = setup();
    let path = dir.path();
    let release = release_args(OTHER_ID, "CASE-42", "reconciled");
    for args in [&STATUS[..], &MARK[..], &release[..]] {
        assert!(!run(path, args));
        assert!(!path.join("kanidm.db").exists());
        assert!(!path.join("kanidm.klock").exists());
    }
    fs::create_dir(path.join("kanidm.db")).unwrap();
    for args in [&STATUS[..], &MARK[..], &release[..]] {
        assert!(!run(path, args));
    }
    assert!(!path.join("kanidm.klock").exists());
    fs::remove_dir(path.join("kanidm.db")).unwrap();
    fs::write(path.join("kanidm.db"), b"Not SQLite SECRET").unwrap();
    for args in [&STATUS[..], &MARK[..], &release[..]] {
        assert_error(cli(path).args(args).output().unwrap(), "StorageFailure");
        assert_eq!(bytes(path), b"Not SQLite SECRET");
    }
    assert!(path.join("kanidm.klock").is_file());
    let lock = File::options()
        .write(true)
        .open(path.join("kanidm.klock"))
        .unwrap();
    lock.try_lock().unwrap();
    for args in [&STATUS[..], &MARK[..], &release[..]] {
        let output = cli(path).args(args).output().unwrap();
        assert!(!output.status.success());
        assert!(output.stdout.is_empty());
    }
    drop(lock);
    assert!(path.join("kanidm.klock").is_file());
}

#[test]
fn metadata_only_commands_preserve_damaged_identity_and_start_no_services() {
    let dir = fixture();
    let path = dir.path();
    let connection = Connection::open(path.join("kanidm.db")).unwrap();
    connection.execute_batch("CREATE TABLE db_sid(id INTEGER PRIMARY KEY,data BLOB);
        INSERT INTO db_sid VALUES(2,X'00'); CREATE TABLE db_did(id INTEGER PRIMARY KEY,data BLOB);
        INSERT INTO db_did VALUES(2,X'FF'); CREATE TABLE keyhandles(id INTEGER PRIMARY KEY,data BLOB);
        INSERT INTO keyhandles VALUES(1,X'00FF')").unwrap();
    drop(connection);
    let before_identity: Vec<_> = ["db_sid", "db_did", "keyhandles"]
        .map(|table| rows(path, table))
        .into();
    let occupied = TcpListener::bind("127.0.0.1:0").unwrap();
    let telemetry = TcpListener::bind("127.0.0.1:0").unwrap();
    telemetry.set_nonblocking(true).unwrap();
    let base = fs::read_to_string(path.join("server.toml")).unwrap();
    let config = base.replace("127.0.0.1:0", &occupied.local_addr().unwrap().to_string());
    fs::write(path.join("server.toml"), format!("{config}\notel_grpc_endpoint = \"http://{}\"\n[replication]\norigin = \"repl://localhost:8444\"\nbindaddress = \"{}\"\n", telemetry.local_addr().unwrap(), occupied.local_addr().unwrap())).unwrap();
    let invoke = |args: &[&str]| {
        cli(path)
            .env("OTEL_EXPORTER_OTLP_ENDPOINT", "invalid-SECRET-telemetry")
            .env("OTEL_RESOURCE_ATTRIBUTES", "invalid-SECRET-resource")
            .args(args)
            .output()
            .unwrap()
    };
    assert_eq!(success(invoke(&STATUS))["state"], "Unheld");
    let held = success(invoke(&MARK));
    let released = success(invoke(&release_args(
        held["hold_id"].as_str().unwrap(),
        "CASE-42",
        "reconciled",
    )));
    assert_eq!(released["state"], "Unheld");
    assert_eq!(status(path), released);
    assert_eq!(
        telemetry.accept().unwrap_err().kind(),
        ErrorKind::WouldBlock
    );
    assert!(!path.join("admin.sock").exists());
    assert!(!path.join("chain.pem").exists());
    assert!(!path.join("key.pem").exists());
    for (table, before) in ["db_sid", "db_did", "keyhandles"]
        .into_iter()
        .zip(before_identity)
    {
        assert_eq!(rows(path, table), before);
    }
}

#[test]
fn live_daemon_lock_is_respected_and_sid_and_keys_survive_recovery() {
    let dir = setup();
    let path = dir.path();
    assert!(run(path, &["cert-generate"]));
    assert!(run(path, &["configtest"]));
    let server = start_server(path);
    let before_identity: Vec<_> = ["db_sid", "db_did", "keyhandles"]
        .map(|table| rows(path, table))
        .into();
    let release = release_args(OTHER_ID, "CASE-42", "reconciled");
    for args in [&STATUS[..], &MARK[..], &release[..]] {
        assert!(!run(path, args));
    }
    drop(server);
    let held = mark(path);
    success(
        cli(path)
            .args(release_args(
                held["hold_id"].as_str().unwrap(),
                "CASE-42",
                "reconciled",
            ))
            .output()
            .unwrap(),
    );
    let before = status(path);
    let server = start_server(path);
    assert!(run(path, &["domain", "show"]));
    drop(server);
    assert_eq!(status(path), before);
    for (table, identity) in ["db_sid", "db_did", "keyhandles"]
        .into_iter()
        .zip(before_identity)
    {
        assert_eq!(rows(path, table), identity);
    }
}

#[test]
fn broken_stdout_requires_status_before_retrying_committed_mutations() {
    let dir = fixture();
    let path = dir.path();
    let mut child = cli(path)
        .args(MARK)
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    drop(child.stdout.take());
    assert!(!child.wait().unwrap().success());
    let held = status(path);
    assert_eq!(held["state"], "Held");
    let current = held["hold_id"].as_str().unwrap();
    let mut child = cli(path)
        .args(release_args(current, "CASE-LOST", "invalidated"))
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    drop(child.stdout.take());
    assert!(!child.wait().unwrap().success());
    let released = status(path);
    assert_eq!(released["state"], "Unheld");
    assert_eq!(released["last_recovery"]["released_hold_id"], current);
    assert_eq!(released["last_recovery"]["evidence_ref"], "CASE-LOST");
    let before = bytes(path);
    assert_error(
        cli(path)
            .args(release_args(current, "CASE-LOST", "invalidated"))
            .output()
            .unwrap(),
        "NotHeld",
    );
    assert_eq!(bytes(path), before);
}

#[test]
fn precommit_storage_failure_never_reports_mutation_success() {
    let dir = fixture();
    let path = dir.path();
    let held = mark(path);
    let connection = Connection::open(path.join("kanidm.db")).unwrap();
    connection
        .execute_batch(
            "CREATE TRIGGER fail_recovery_write BEFORE INSERT ON dcr_restore_hold
        BEGIN SELECT RAISE(ABORT,'synthetic precommit failure'); END",
        )
        .unwrap();
    drop(connection);
    let before = bytes(path);
    assert_error(cli(path).args(MARK).output().unwrap(), "StorageFailure");
    assert_eq!(bytes(path), before);
    assert_error(
        cli(path)
            .args(release_args(
                held["hold_id"].as_str().unwrap(),
                "CASE-42",
                "reconciled",
            ))
            .output()
            .unwrap(),
        "StorageFailure",
    );
    assert_eq!(bytes(path), before);
    assert_eq!(status(path), held);
}

#[cfg(unix)]
#[test]
fn normal_server_restarts_preserve_the_lock_inode() {
    use std::os::unix::fs::MetadataExt;
    let dir = setup();
    let path = dir.path();
    let config = fs::read_to_string(path.join("server.toml"))
        .unwrap()
        .replace("./kanidm.db", "kanidm.db");
    fs::write(path.join("server.toml"), config).unwrap();
    assert!(run(path, &["cert-generate"]));
    assert!(run(path, &["configtest"]));
    let lock = path.join("kanidm.klock");
    let inode = fs::metadata(&lock).unwrap().ino();
    for _ in 0..2 {
        let server = start_server(path);
        assert_eq!(fs::metadata(&lock).unwrap().ino(), inode);
        assert!(!run(path, &MARK));
        drop(server);
        assert_eq!(fs::metadata(&lock).unwrap().ino(), inode);
    }
}

#[test]
fn unavailable_restore_input_fails_without_replacing_data_or_dcr_metadata() {
    let dir = setup();
    let path = dir.path();
    for existing in [false, true] {
        if existing {
            assert!(run(path, &["cert-generate"]));
            assert!(run(path, &["configtest"]));
            mark(path);
        }
        for input in [path.join("missing.json.gz"), path.to_path_buf()] {
            let database = path.join("kanidm.db");
            let before = fs::read(&database).ok();
            let held = existing.then(|| status(path));
            let output = cli(path)
                .args(["database", "restore"])
                .arg(input)
                .output()
                .unwrap();
            assert!(!output.status.success());
            assert_eq!(fs::read(&database).ok(), before);
            if let Some(held) = held {
                assert_eq!(status(path), held);
            }
        }
    }
}

/// Compile on normal Unix CI; execute explicitly in a disposable root test job.
#[cfg(unix)]
#[test]
#[ignore = "requires root and changes only disposable fixture ownership"]
fn root_pre_database_lock_requires_explicit_service_user_handoff() {
    use std::os::unix::{
        fs::{chown, MetadataExt, PermissionsExt},
        process::CommandExt,
    };
    assert_eq!(kanidm_utils_users::get_effective_uid(), 0);
    let dir = setup();
    let path = dir.path();
    let service_uid = 65534;
    chown(path, Some(service_uid), Some(service_uid)).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
    assert!(cli(path)
        .arg("cert-generate")
        .uid(service_uid)
        .gid(service_uid)
        .output()
        .unwrap()
        .status
        .success());
    let base = fs::read_to_string(path.join("server.toml"))
        .unwrap()
        .replace("./kanidm.db", "kanidm.db");
    // A structurally valid relay row is rejected by startup validation, before DB setup.
    let chain = fs::read_to_string(path.join("chain.pem")).unwrap();
    let certificate = chain
        .split("-----BEGIN CERTIFICATE-----")
        .nth(1)
        .unwrap()
        .split("-----END CERTIFICATE-----")
        .next()
        .unwrap()
        .split_whitespace()
        .collect::<String>()
        .replace('+', "-")
        .replace('/', "_")
        .trim_end_matches('=')
        .to_owned();
    fs::write(path.join("server.toml"), format!("{base}\n[replication]\norigin = \"repl://localhost:8444\"\nbindaddress = \"127.0.0.1:0\"\n[[oauth2_relay.peers]]\nendpoint = \"repl://127.0.0.1:8444\"\npeer_cert = \"{certificate}\"\n")).unwrap();
    assert!(!run(path, &["configtest"]));
    assert!(!path.join("kanidm.db").exists());
    let lock = path.join("kanidm.klock");
    assert_eq!(fs::metadata(&lock).unwrap().uid(), 0);
    let inode = fs::metadata(&lock).unwrap().ino();
    fs::write(path.join("server.toml"), base).unwrap();
    assert!(!cli(path)
        .arg("configtest")
        .uid(service_uid)
        .gid(service_uid)
        .output()
        .unwrap()
        .status
        .success());
    // Explicit stopped-process operator handoff; never remove the lock inode.
    chown(&lock, Some(service_uid), Some(service_uid)).unwrap();
    assert!(cli(path)
        .arg("configtest")
        .uid(service_uid)
        .gid(service_uid)
        .output()
        .unwrap()
        .status
        .success());
    assert_eq!(fs::metadata(&lock).unwrap().ino(), inode);
    // An existing foreign-owned DB still does not authorize root DCR maintenance.
    assert!(!run(path, &MARK));
    assert!(run(path, &["database", "verify"]));
    assert_eq!(fs::metadata(&lock).unwrap().uid(), service_uid);
}

/// A second service uid with write access through the database's group must
/// leave a lock that the database owner can use for offline recovery.
#[cfg(unix)]
#[test]
#[ignore = "requires root and changes only disposable fixture ownership"]
fn group_server_lock_preserves_database_owner_recovery_access() {
    use std::os::unix::{
        fs::{chown, MetadataExt, PermissionsExt},
        process::CommandExt,
    };
    assert_eq!(kanidm_utils_users::get_effective_uid(), 0);
    let dir = setup();
    let path = dir.path();
    let owner = 65534;
    let service = 65533;
    chown(path, Some(owner), Some(owner)).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o770)).unwrap();
    for command in ["cert-generate", "configtest"] {
        assert!(cli(path)
            .arg(command)
            .uid(owner)
            .gid(owner)
            .output()
            .unwrap()
            .status
            .success());
    }
    fs::set_permissions(path.join("kanidm.db"), fs::Permissions::from_mode(0o660)).unwrap();
    fs::set_permissions(path.join("key.pem"), fs::Permissions::from_mode(0o640)).unwrap();
    let lock = path.join("kanidm.klock");
    fs::remove_file(&lock).unwrap(); // Quiescent disposable pre-upgrade fixture only.
    assert!(cli(path)
        .args(STATUS)
        .uid(owner)
        .gid(owner)
        .output()
        .unwrap()
        .status
        .success());
    let owner_first = fs::metadata(&lock).unwrap();
    assert_eq!(owner_first.uid(), owner);
    assert_eq!(owner_first.gid(), owner);
    assert_eq!(owner_first.mode() & 0o660, 0o660);
    let mut child = common::Server(
        cli(path)
            .arg("server")
            .uid(service)
            .gid(owner)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap(),
    );
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
    while !path.join("admin.sock").exists() {
        assert!(child.0.try_wait().unwrap().is_none());
        assert!(std::time::Instant::now() < deadline);
        std::thread::sleep(std::time::Duration::from_millis(25));
    }
    let metadata = fs::metadata(&lock).unwrap();
    assert_eq!(metadata.gid(), owner);
    assert_eq!(metadata.mode() & 0o660, 0o660);
    let inode = metadata.ino();
    drop(child);
    assert!(cli(path)
        .args(MARK)
        .uid(owner)
        .gid(owner)
        .output()
        .unwrap()
        .status
        .success());
    assert_eq!(fs::metadata(&lock).unwrap().ino(), inode);
    // Model a failed root handoff. Retrying does not bypass or repair it.
    chown(&lock, Some(0), Some(0)).unwrap();
    for _ in 0..2 {
        assert!(!run(path, &["configtest"]));
    }
    assert_eq!(fs::metadata(&lock).unwrap().uid(), 0);
    assert_eq!(fs::metadata(&lock).unwrap().ino(), inode);
}

#[cfg(unix)]
#[test]
#[ignore = "requires root and changes only disposable fixture ownership"]
fn first_start_lock_uses_creator_and_existing_database_owner() {
    use std::os::unix::{
        fs::{chown, MetadataExt, PermissionsExt},
        process::CommandExt,
    };
    assert_eq!(kanidm_utils_users::get_effective_uid(), 0);
    let service = 65534;
    // A: a root-created DB remains root-owned even in another uid's directory.
    let dir = setup();
    let path = dir.path();
    chown(path, Some(service), Some(service)).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o777)).unwrap();
    assert!(run(path, &["cert-generate"]));
    for _ in 0..2 {
        drop(start_server(path));
    }
    assert_eq!(fs::metadata(path.join("kanidm.db")).unwrap().uid(), 0);
    assert_eq!(fs::metadata(path.join("kanidm.klock")).unwrap().uid(), 0);
    // B: a non-root new DB in a root-owned writable directory keeps its creator.
    let dir = setup();
    let path = dir.path();
    fs::set_permissions(path, fs::Permissions::from_mode(0o777)).unwrap();
    for command in ["cert-generate", "configtest", "configtest"] {
        assert!(cli(path)
            .arg(command)
            .uid(service)
            .gid(service)
            .output()
            .unwrap()
            .status
            .success());
    }
    assert_eq!(fs::metadata(path.join("kanidm.db")).unwrap().uid(), service);
    assert_eq!(
        fs::metadata(path.join("kanidm.klock")).unwrap().uid(),
        service
    );
    // C: owning an existing DB does not require membership in its stored gid.
    chown(path.join("kanidm.db"), None, Some(0)).unwrap();
    fs::remove_file(path.join("kanidm.klock")).unwrap(); // Stopped disposable pre-upgrade fixture.
    for _ in 0..2 {
        assert!(cli(path)
            .arg("configtest")
            .uid(service)
            .gid(service)
            .output()
            .unwrap()
            .status
            .success());
    }
    assert_eq!(fs::metadata(path.join("kanidm.db")).unwrap().gid(), 0);
    assert_eq!(
        fs::metadata(path.join("kanidm.klock")).unwrap().uid(),
        service
    );
}

#[cfg(unix)]
#[test]
fn owner_first_metadata_lock_preserves_database_group_permissions() {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};
    let dir = fixture();
    let path = dir.path();
    let database = path.join("kanidm.db");
    fs::set_permissions(&database, fs::Permissions::from_mode(0o660)).unwrap();
    let owner = fs::metadata(&database).unwrap();
    assert_eq!(status(path)["state"], "Unheld");
    let lock = path.join("kanidm.klock");
    let created = fs::metadata(&lock).unwrap();
    assert_eq!(created.uid(), owner.uid());
    assert_eq!(created.gid(), owner.gid());
    assert_eq!(created.mode() & 0o660, 0o660);
    mark(path);
    assert_eq!(fs::metadata(&lock).unwrap().ino(), created.ino());
}

#[cfg(unix)]
#[test]
fn owner_can_reopen_lock_after_repairing_readonly_database() {
    use std::os::unix::fs::PermissionsExt;
    // Root bypasses owner write bits; this is an unprivileged-owner regression.
    if kanidm_utils_users::get_effective_uid() == 0 {
        return;
    }
    let dir = fixture();
    let path = dir.path();
    let database = path.join("kanidm.db");
    fs::set_permissions(&database, fs::Permissions::from_mode(0o400)).unwrap();
    let _ = cli(path).args(STATUS).output().unwrap();
    assert!(path.join("kanidm.klock").is_file());
    fs::set_permissions(&database, fs::Permissions::from_mode(0o600)).unwrap();
    assert_eq!(mark(path)["state"], "Held");
}
