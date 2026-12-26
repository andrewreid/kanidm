//! Exercise the offline command with a disposable database and no inherited configuration.
use serde_json::{json, Value};
use std::fs;

mod common;
use common::{run, setup, start_server};

const MARK: [&str; 2] = ["database", "mark-scim-restored"];
const RECORD: &str = "kanidm.db.scim-outbound.json";

#[test]
fn invalid_database_paths_leave_no_marker() {
    let dir = setup();
    let path = dir.path();
    let db = path.join("kanidm.db");
    assert!(!run(path, &MARK));
    assert!(!db.exists());
    assert!(!path.join("kanidm.klock").exists());
    fs::write(&db, b"Not a copied database").unwrap();
    assert!(!run(path, &MARK));
    fs::remove_file(&db).unwrap();
    fs::create_dir(&db).unwrap();
    assert!(!run(path, &MARK));
    assert!(!path.join(RECORD).exists());
}

#[test]
fn unavailable_restore_input_reports_failure_and_preserves_host() {
    let dir = setup();
    let path = dir.path();
    assert!(run(path, &["cert-generate"]));
    assert!(run(path, &["configtest"]));
    let database = path.join("kanidm.db");
    let original_database = fs::read(&database).unwrap();
    let record = path.join(RECORD);
    let active = json!({
        "version": 1,
        "active": {
            "59c27da5-82ec-4aef-b14f-bc51117ea286": {
                "replica": "99948b42-aeda-4bfb-b8ad-e61311510533",
                "generation": "c07283ff-a94e-491c-b696-2890c57e8228"
            }
        },
        "restored": false,
        "retired": [],
    })
    .to_string();
    fs::write(&record, &active).unwrap();
    let backup_directory = path.join("backups");
    fs::create_dir(&backup_directory).unwrap();
    for (input, message) in [
        (path.join("missing.json.gz"), "File::open error reading"),
        (backup_directory, "Backup input is a directory"),
    ] {
        let output = common::cli(path)
            .args(["database", "restore", input.to_str().unwrap()])
            .output()
            .unwrap();
        assert_eq!(output.status.code(), Some(1));
        let diagnostics = format!(
            "{}{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(diagnostics.contains(message));
        assert_eq!(fs::read(&database).unwrap(), original_database);
        assert_eq!(fs::read_to_string(&record).unwrap(), active);
    }
}

#[test]
fn restore_with_damaged_activation_history_leaves_database_unchanged() {
    let source = setup();
    assert!(run(source.path(), &["cert-generate"]));
    assert!(run(source.path(), &["configtest"]));
    let backup = source.path().join("backup.json.gz");
    assert!(run(
        source.path(),
        &["database", "backup", backup.to_str().unwrap()]
    ));

    // This independently initialised host has its own identity, unlike the backup.
    let target = setup();
    let path = target.path();
    assert!(run(path, &["cert-generate"]));
    assert!(run(path, &["configtest"]));
    let database = path.join("kanidm.db");
    let original = fs::read(&database).unwrap();
    let record = path.join(RECORD);
    let damaged = "invalid retirement history";
    fs::write(&record, damaged).unwrap();

    let restore = ["database", "restore", backup.to_str().unwrap()];
    assert!(!run(path, &restore));
    assert_eq!(fs::read(&database).unwrap(), original);
    assert_eq!(fs::read_to_string(&record).unwrap(), damaged);

    // The same backup is valid. A host without a record can restore it successfully.
    fs::remove_file(record).unwrap();
    assert!(run(path, &restore));
    assert_ne!(fs::read(database).unwrap(), original);
}

#[test]
fn mark_scim_restored_requires_a_stopped_host() {
    let dir = setup();
    let path = dir.path();
    assert!(run(path, &["cert-generate"]));
    assert!(run(path, &["configtest"]));
    let lock = path.join("kanidm.klock");
    assert!(lock.is_file());
    // The release schema cannot activate a destination. Seed a synthetic copied record.
    let retired = json!(["d7616f5e-7416-4e97-9434-bd141adb7209"]);
    let record = path.join(RECORD);
    let active = json!({
        "version": 1,
        "active": {
            "59c27da5-82ec-4aef-b14f-bc51117ea286": {
                "replica": "99948b42-aeda-4bfb-b8ad-e61311510533",
                "generation": "c07283ff-a94e-491c-b696-2890c57e8228"
            }
        },
        "restored": false,
        "retired": retired,
    })
    .to_string();
    fs::write(&record, &active).unwrap();
    let server = start_server(path);
    assert!(run(path, &["domain", "show"]));
    assert!(!run(path, &MARK));
    assert_eq!(fs::read_to_string(&record).unwrap(), active);
    drop(server);
    assert!(lock.is_file());

    let db = path.join("kanidm.db");
    let original = fs::read(&db).unwrap();
    let temporary = path.join(format!("{RECORD}.tmp"));
    fs::create_dir(&temporary).unwrap();
    assert!(!run(path, &MARK));
    assert_eq!(fs::read_to_string(&record).unwrap(), active);
    fs::remove_dir(temporary).unwrap();
    for _ in 0..2 {
        assert!(run(path, &MARK));
        assert!(lock.is_file());
        let saved: Value = serde_json::from_slice(&fs::read(&record).unwrap()).unwrap();
        assert_eq!(
            saved,
            json!({
                "version": 1,
                "active": {},
                "restored": true,
                "retired": [
                    "c07283ff-a94e-491c-b696-2890c57e8228",
                    "d7616f5e-7416-4e97-9434-bd141adb7209",
                ],
            })
        );
        assert_eq!(fs::read(&db).unwrap(), original);
    }

    // A damaged record may contain retired generations. Don't silently forget them.
    fs::write(&record, "invalid").unwrap();
    assert!(!run(path, &MARK));
    assert_eq!(fs::read_to_string(&record).unwrap(), "invalid");

    // A copy that lacks the original sidecar still needs to retire database generations.
    fs::remove_file(&record).unwrap();
    assert!(run(path, &MARK));
    let saved: Value = serde_json::from_slice(&fs::read(&record).unwrap()).unwrap();
    assert_eq!(
        saved,
        json!({"version": 1, "active": {}, "restored": true, "retired": []})
    );
}

/// Persistent locks must keep the same inode across normal service restarts.
#[cfg(unix)]
#[test]
fn server_restarts_reuse_the_persistent_lock() {
    use std::os::unix::fs::MetadataExt;

    let dir = setup();
    let path = dir.path();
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

/// Rehearse a root container using an existing volume owned by a service UID.
/// Run explicitly as root: cargo test --locked -p daemon --test scim_restore
/// server_can_create_a_lock_for_a_foreign_owned_database -- --ignored --exact
#[cfg(unix)]
#[test]
#[ignore = "requires root to change the disposable database owner to another UID"]
fn server_can_create_a_lock_for_a_foreign_owned_database() {
    use std::os::unix::fs::{chown, MetadataExt};

    assert_eq!(kanidm_utils_users::get_effective_uid(), 0);
    let dir = setup();
    let path = dir.path();
    assert!(run(path, &["cert-generate"]));
    assert!(run(path, &["configtest"]));
    let database = path.join("kanidm.db");
    chown(&database, Some(65534), None).unwrap();
    assert_ne!(fs::metadata(&database).unwrap().uid(), 0);
    let lock = path.join("kanidm.klock");
    // Simulate the previous version, which removed the lock after a clean stop.
    fs::remove_file(&lock).unwrap();
    let original = fs::read(&database).unwrap();
    assert!(!run(path, &MARK));
    assert!(!lock.exists());
    assert!(!path.join(RECORD).exists());
    assert_eq!(fs::read(&database).unwrap(), original);

    let server = start_server(path);
    let inode = fs::metadata(&lock).unwrap().ino();
    assert!(run(path, &["domain", "show"]));
    assert!(!run(path, &MARK));
    drop(server);
    assert_eq!(fs::metadata(&lock).unwrap().ino(), inode);
    // An existing lock must not relax the offline ownership check either.
    assert!(!run(path, &MARK));
    assert!(!path.join(RECORD).exists());
    let server = start_server(path);
    assert_eq!(fs::metadata(&lock).unwrap().ino(), inode);
    drop(server);
}
