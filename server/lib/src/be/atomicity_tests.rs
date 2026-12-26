//! Regression tests for the shared durable database/cache publication boundary.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use super::{
    idl_arc_sqlite::IdlArcSqliteTransaction,
    idl_sqlite::{commit_failure_is_unknown, IdlSqliteTransaction},
    Backend, BackendConfig, BackendTransaction, IdList, IdxKey,
};
use crate::{
    entry::Entry,
    prelude::*,
    repl::{cid::Cid, ruv::ReplicationUpdateVectorTransaction},
    value::IndexType,
};
use idlset::v2::IDLBitRange;
use kanidm_proto::internal::{FsType, OperationError};
use std::{
    path::Path,
    process::Command,
    sync::{mpsc, Arc},
    time::Duration,
};

fn config(path: &Path, pool_size: u32) -> BackendConfig {
    BackendConfig::new(Some(path), pool_size, FsType::Generic, Some(2048))
}

fn index_key() -> IdxKey {
    IdxKey {
        attr: Attribute::TestAttr.into(),
        itype: IndexType::Equality,
    }
}

fn backend(cfg: BackendConfig) -> Backend {
    sketching::test_init();
    let backend = Backend::new(cfg, vec![index_key()], false).unwrap();
    let mut writer = backend.write().unwrap();
    writer.set_db_ts_max(Duration::from_secs(10)).unwrap();
    writer.idxmeta_wr.idxkeys.insert(index_key(), 10);
    writer.commit().unwrap();
    backend
}

fn entry() -> EntrySealedNew {
    let mut entry: Entry<EntryInit, EntryNew> = Entry::new();
    entry.add_ava(Attribute::Uuid, Value::Uuid(Uuid::new_v4()));
    entry.add_ava(Attribute::UserId, Value::from("atomicity-fixture"));
    entry.into_sealed_new()
}

fn observed(backend: &Backend) -> (u8, Option<Duration>) {
    let mut reader = backend.read().unwrap();
    (
        *reader.idxmeta.idxkeys.get(&index_key()).unwrap(),
        reader.get_idlayer().get_db_ts_max().unwrap(),
    )
}

#[test]
fn rejected_sqlite_commit_rolls_back_backend_state_and_preserves_pool_one() {
    let directory = tempfile::tempdir().unwrap();
    let cfg = config(&directory.path().join("commit-rejection.db"), 1);
    let backend = backend(cfg.clone());
    // SQLite ignores changes to foreign_keys within an active transaction.
    // Configure the checked-out connection before ordinary write construction.
    backend
        .idlayer
        .test_sqlite()
        .test_with_connection(|conn| {
            conn.execute_batch(
                "PRAGMA foreign_keys=ON;
                 CREATE TABLE atomicity_parent (id INTEGER PRIMARY KEY);
                 CREATE TABLE atomicity_child (
                   parent_id INTEGER REFERENCES atomicity_parent(id)
                     DEFERRABLE INITIALLY DEFERRED
                 );",
            )
            .unwrap();
            assert!(conn.is_autocommit());
            assert_eq!(
                conn.pragma_query_value(None, "foreign_keys", |row| row.get::<_, i64>(0))
                    .unwrap(),
                1
            );
        })
        .unwrap();

    let mut writer = backend.write().unwrap();
    writer.set_db_ts_max(Duration::from_secs(20)).unwrap();
    writer.idxmeta_wr.idxkeys.insert(index_key(), 20);
    writer.create(&Cid::new_zero(), vec![entry()]).unwrap();
    writer
        .idlayer
        .db
        .get_conn()
        .unwrap()
        .execute("INSERT INTO atomicity_child VALUES (99)", [])
        .unwrap();
    assert!(matches!(
        writer.commit(),
        Err(OperationError::BackendEngine)
    ));

    assert_eq!(observed(&backend), (10, Some(Duration::from_secs(10))));
    let mut reader = backend.read().unwrap();
    assert!(reader
        .get_idlayer()
        .get_identry(&IdList::AllIds)
        .unwrap()
        .is_empty());
    assert!(reader.ruv.ruv_snapshot().is_empty());
    assert_eq!(
        reader
            .idlayer
            .test_sqlite()
            .get_conn()
            .unwrap()
            .query_row("SELECT count(*) FROM atomicity_child", [], |row| row
                .get::<_, i64>(0))
            .unwrap(),
        0
    );
    drop(reader);

    // The rejected COMMIT was followed by a confirmed rollback, so the one
    // connection must be available and healthy for the next normal transaction.
    let mut writer = backend.write().unwrap();
    writer.create(&Cid::new_zero(), vec![entry()]).unwrap();
    writer.set_db_ts_max(Duration::from_secs(30)).unwrap();
    writer
        .idlayer
        .db
        .get_conn()
        .unwrap()
        .execute_batch(
            "INSERT INTO atomicity_parent VALUES (99);
             INSERT INTO atomicity_child VALUES (99);",
        )
        .unwrap();
    writer.commit().unwrap();
    drop(backend);

    let restarted = Backend::new(cfg, vec![index_key()], false).unwrap();
    let mut reader = restarted.read().unwrap();
    assert_eq!(
        reader
            .get_idlayer()
            .get_identry(&IdList::AllIds)
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        reader.get_idlayer().get_db_ts_max().unwrap(),
        Some(Duration::from_secs(30))
    );
    assert_eq!(reader.ruv.ruv_snapshot().len(), 1);
}

#[test]
fn dirty_flush_failure_drops_preparation_without_publishing_or_losing_connection() {
    let backend = backend(BackendConfig::new_test("main"));
    let mut writer = backend.write().unwrap();
    writer.create(&Cid::new_zero(), vec![entry()]).unwrap();
    writer.set_db_ts_max(Duration::from_secs(20)).unwrap();
    writer.idxmeta_wr.idxkeys.insert(index_key(), 20);
    // This DDL is itself transactional. It makes the real dirty entry flush
    // fail after RUV preparation, and rollback must restore the original table.
    writer
        .idlayer
        .db
        .get_conn()
        .unwrap()
        .execute("DROP TABLE id2entry", [])
        .unwrap();
    assert!(writer.prepare().is_err());
    assert_eq!(observed(&backend), (10, Some(Duration::from_secs(10))));
    let mut reader = backend.read().unwrap();
    assert!(reader
        .get_idlayer()
        .get_identry(&IdList::AllIds)
        .unwrap()
        .is_empty());
    assert!(reader.ruv.ruv_snapshot().is_empty());
    drop(reader);
    let mut writer = backend.write().unwrap();
    writer.create(&Cid::new_zero(), vec![entry()]).unwrap();
    writer.commit().unwrap();
    assert_eq!(
        backend
            .read()
            .unwrap()
            .get_idlayer()
            .get_identry(&IdList::AllIds)
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn failed_snapshot_pin_returns_connection_before_next_pool_one_transaction() {
    let backend = backend(BackendConfig::new_test("main"));
    assert!(backend
        .idlayer
        .test_sqlite()
        .test_read_with_pin("SELECT invalid syntax FROM")
        .is_err());
    assert_eq!(observed(&backend), (10, Some(Duration::from_secs(10))));
    backend.write().unwrap().commit().unwrap();
}

#[test]
fn deque_mutex_poison_cannot_report_failure_after_durable_commit() {
    let backend = backend(BackendConfig::new_test("main"));
    backend.idlayer.test_sqlite().test_poison_pool();
    let mut writer = backend.write().unwrap();
    writer.set_db_ts_max(Duration::from_secs(20)).unwrap();
    writer.commit().unwrap();
    assert_eq!(observed(&backend), (10, Some(Duration::from_secs(20))));
}

#[test]
fn old_reader_first_business_select_after_commit_uses_pinned_wal_snapshot() {
    let directory = tempfile::tempdir().unwrap();
    let backend = backend(config(&directory.path().join("pinned-reader.db"), 2));
    let mut writer = backend.write().unwrap();
    let created = writer.create(&Cid::new_zero(), vec![entry()]).unwrap();
    let id = created.first().unwrap().get_id();
    writer.commit().unwrap();
    let mut writer = backend.write().unwrap();
    writer.clear_cache().unwrap();
    writer.commit().unwrap();

    // No business SELECT occurs on this reader before the writer commits. The
    // cache was explicitly emptied, so its first entry lookup must use SQLite.
    let mut old = backend.read().unwrap();
    let mut writer = backend.write().unwrap();
    let pre = Arc::new(created.first().unwrap().clone());
    let mut post = pre.as_ref().clone().into_invalid();
    post.add_ava(Attribute::TestAttr, Value::from("new-value"));
    writer
        .modify(&Cid::new_zero(), &[pre], &[post.into_sealed_committed()])
        .unwrap();
    writer.set_db_ts_max(Duration::from_secs(20)).unwrap();
    writer.commit().unwrap();

    let old_entries = old
        .get_idlayer()
        .get_identry(&IdList::Indexed(IDLBitRange::from_u64(id)))
        .unwrap();
    assert!(!old_entries
        .first()
        .unwrap()
        .attribute_pres(Attribute::TestAttr));
    assert_eq!(
        old.get_idlayer().get_db_ts_max().unwrap(),
        Some(Duration::from_secs(10))
    );
    // AllIds is an explicit database path, even after the first lookup filled
    // the read cache, and must agree with the captured entry snapshot.
    assert!(!old
        .get_idlayer()
        .get_identry(&IdList::AllIds)
        .unwrap()
        .first()
        .unwrap()
        .attribute_pres(Attribute::TestAttr));
    drop(old);
    let mut new = backend.read().unwrap();
    assert!(new
        .get_idlayer()
        .get_identry(&IdList::Indexed(IDLBitRange::from_u64(id)))
        .unwrap()
        .first()
        .unwrap()
        .attribute_pres(Attribute::TestAttr));
    assert_eq!(
        new.get_idlayer().get_db_ts_max().unwrap(),
        Some(Duration::from_secs(20))
    );
}

#[test]
fn paused_prepare_allows_new_reader_to_capture_old_state() {
    let directory = tempfile::tempdir().unwrap();
    let backend = backend(config(&directory.path().join("prepared-reader.db"), 2));
    std::thread::scope(|scope| {
        let backend = &backend;
        let (prepared_tx, prepared_rx) = mpsc::sync_channel(0);
        let (release_tx, release_rx) = mpsc::sync_channel(0);
        let writer = scope.spawn(move || {
            let mut writer = backend.write().unwrap();
            writer.set_db_ts_max(Duration::from_secs(20)).unwrap();
            writer.idxmeta_wr.idxkeys.insert(index_key(), 20);
            writer.idlayer.test_before_dirty_flush(move || {
                prepared_tx.send(()).unwrap();
                release_rx.recv().unwrap();
            });
            writer.prepare().unwrap().commit_with(|| {}).unwrap();
        });
        prepared_rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert_eq!(observed(&backend), (10, Some(Duration::from_secs(10))));
        release_tx.send(()).unwrap();
        writer.join().unwrap();
    });
    assert_eq!(observed(&backend), (20, Some(Duration::from_secs(20))));
}

#[test]
fn post_commit_outer_publication_blocks_new_snapshot_capture() {
    let directory = tempfile::tempdir().unwrap();
    let backend = backend(config(&directory.path().join("publication-reader.db"), 2));
    std::thread::scope(|scope| {
        let backend = &backend;
        let (committed_tx, committed_rx) = mpsc::sync_channel(0);
        let (release_tx, release_rx) = mpsc::sync_channel(0);
        let writer = scope.spawn(move || {
            let mut writer = backend.write().unwrap();
            writer.set_db_ts_max(Duration::from_secs(20)).unwrap();
            writer.idxmeta_wr.idxkeys.insert(index_key(), 20);
            writer
                .prepare()
                .unwrap()
                .commit_with(|| {
                    committed_tx.send(()).unwrap();
                    release_rx.recv().unwrap();
                })
                .unwrap();
        });
        committed_rx.recv_timeout(Duration::from_secs(5)).unwrap();
        let (started_tx, started_rx) = mpsc::sync_channel(0);
        let (captured_tx, captured_rx) = mpsc::sync_channel(0);
        let reader = scope.spawn(move || {
            started_tx.send(()).unwrap();
            captured_tx.send(observed(&backend)).unwrap();
        });
        started_rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(matches!(
            captured_rx.recv_timeout(Duration::from_millis(100)),
            Err(mpsc::RecvTimeoutError::Timeout)
        ));
        release_tx.send(()).unwrap();
        assert_eq!(
            captured_rx.recv_timeout(Duration::from_secs(5)).unwrap(),
            (20, Some(Duration::from_secs(20)))
        );
        writer.join().unwrap();
        reader.join().unwrap();
    });
}

#[test]
fn publication_panic_denies_new_work_while_pinned_reader_finishes() {
    let directory = tempfile::tempdir().unwrap();
    let cfg = config(&directory.path().join("atomicity-restart.db"), 2);
    let backend = backend(cfg.clone());
    let mut old = backend.read().unwrap();
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let mut writer = backend.write().unwrap();
        writer.create(&Cid::new_zero(), vec![entry()]).unwrap();
        writer.set_db_ts_max(Duration::from_secs(20)).unwrap();
        writer
            .prepare()
            .unwrap()
            .commit_with(|| panic!("transaction-local publication panic"))
            .unwrap();
    }));
    assert!(result.is_err());
    assert!(matches!(backend.read(), Err(OperationError::BackendEngine)));
    assert!(matches!(
        backend.write(),
        Err(OperationError::BackendEngine)
    ));
    assert!(old
        .get_idlayer()
        .get_identry(&IdList::AllIds)
        .unwrap()
        .is_empty());
    assert_eq!(
        old.get_idlayer().get_db_ts_max().unwrap(),
        Some(Duration::from_secs(10))
    );
    drop(old);
    drop(backend);

    assert_process_restart(
        directory.path(),
        "be::atomicity_tests::restarted_process_reads_durable_state",
        1,
    );
}

#[test]
fn rejected_commit_in_autocommit_state_quarantines_durable_outcome_until_restart() {
    let directory = tempfile::tempdir().unwrap();
    let cfg = config(&directory.path().join("atomicity-restart.db"), 1);
    let backend = backend(cfg.clone());
    let mut writer = backend.write().unwrap();
    writer.set_db_ts_max(Duration::from_secs(20)).unwrap();
    // End the underlying transaction through a transaction-local connection
    // hook. The ordinary final COMMIT will reject with autocommit=true, which
    // must never be interpreted as proof that the durable write rolled back.
    writer
        .idlayer
        .db
        .get_conn()
        .unwrap()
        .execute("COMMIT TRANSACTION", [])
        .unwrap();
    assert!(matches!(
        writer.commit(),
        Err(OperationError::BackendEngine)
    ));
    assert!(matches!(backend.read(), Err(OperationError::BackendEngine)));
    assert!(matches!(
        backend.write(),
        Err(OperationError::BackendEngine)
    ));
    drop(backend);
    assert_process_restart(
        directory.path(),
        "be::atomicity_tests::restarted_process_reads_durable_state",
        0,
    );
}

#[test]
fn failed_commit_classification_requires_confirmed_explicit_rollback() {
    assert!(!commit_failure_is_unknown(false, true));
    assert!(commit_failure_is_unknown(false, false));
    assert!(commit_failure_is_unknown(true, false));
    assert!(commit_failure_is_unknown(true, true));
}

#[test]
fn failed_explicit_rollback_quarantines_owner_instead_of_shrinking_healthy_pool() {
    let directory = tempfile::tempdir().unwrap();
    let backend = backend(config(&directory.path().join("rollback-failure.db"), 1));
    backend
        .idlayer
        .test_sqlite()
        .test_with_connection(|conn| {
            conn.execute_batch(
                "PRAGMA foreign_keys=ON;
             CREATE TABLE atomicity_parent (id INTEGER PRIMARY KEY);
             CREATE TABLE atomicity_child (
               parent_id INTEGER REFERENCES atomicity_parent(id)
                 DEFERRABLE INITIALLY DEFERRED
             );",
            )
            .unwrap();
        })
        .unwrap();
    let mut writer = backend.write().unwrap();
    writer.set_db_ts_max(Duration::from_secs(20)).unwrap();
    writer.create(&Cid::new_zero(), vec![entry()]).unwrap();
    writer
        .idlayer
        .db
        .get_conn()
        .unwrap()
        .execute("INSERT INTO atomicity_child VALUES (99)", [])
        .unwrap();
    writer.idlayer.db.test_fail_rollback();
    assert!(matches!(
        writer.commit(),
        Err(OperationError::BackendEngine)
    ));
    // The suspect connection was discarded, but no subsequent caller is allowed
    // to consume a ticket and discover an empty, supposedly healthy pool.
    assert!(matches!(backend.read(), Err(OperationError::BackendEngine)));
    assert!(matches!(
        backend.write(),
        Err(OperationError::BackendEngine)
    ));
    drop(backend);
    assert_process_restart(
        directory.path(),
        "be::atomicity_tests::restarted_process_reads_aborted_state",
        0,
    );
}

fn assert_process_restart(directory: &Path, child_test: &str, expected_entries: usize) {
    let output = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", child_test, "--nocapture"])
        .current_dir(directory)
        .output()
        .unwrap();
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(
        output.status.success(),
        "restart child failed: {stdout} {stderr}"
    );
    assert!(stdout.contains(&format!("ATOMICITY_RESTART_ENTRIES={expected_entries}")));
}

fn read_restarted_fixture(path: &Path, expected_timestamp: u64) {
    // The ordinary suite runs these child entry points without a fixture. The
    // parent invokes one in a separate process with its isolated temp directory
    // as cwd; no environment switch or production recovery path is introduced.
    if !path.is_file() {
        return;
    }
    let restarted = Backend::new(config(path, 1), vec![index_key()], false).unwrap();
    let mut reader = restarted.read().unwrap();
    assert_eq!(
        reader.get_idlayer().get_db_ts_max().unwrap(),
        Some(Duration::from_secs(expected_timestamp))
    );
    let count = reader
        .get_idlayer()
        .get_identry(&IdList::AllIds)
        .unwrap()
        .len();
    drop(reader);
    restarted.write().unwrap().commit().unwrap();
    println!("ATOMICITY_RESTART_ENTRIES={count}");
}

#[test]
fn restarted_process_reads_durable_state() {
    read_restarted_fixture(Path::new("atomicity-restart.db"), 20);
}

#[test]
fn restarted_process_reads_aborted_state() {
    read_restarted_fixture(Path::new("rollback-failure.db"), 10);
}
