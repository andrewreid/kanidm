//! Node-local DCR serving veto. This metadata is neither replicated nor included
//! in logical backups. Every full content replacement, including a fresh join,
//! holds DCR atomically with replacement. Normal startup never creates a hold.
//!
//! A fresh join therefore has the same recovery cost as an established replica.
//! Offline recovery records only the isolated operator's assertions. An intact
//! physical rollback can also roll back this metadata: external
//! isolation and reconciliation remain necessary for physical copies.

use super::{
    idl_sqlite::{
        sqlite_error, IdlSqliteReadTransaction, IdlSqliteTransaction, IdlSqliteWriteTransaction,
    },
    Backend, BackendWriteTransaction,
};
use kanidm_proto::internal::OperationError;
use rusqlite::{types::ValueRef, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::{
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum DcrRestoreReason {
    FullContentReplacement,
    PhysicalCopy,
}

/// `Unheld` describes only absence of a local veto, never global freshness.
/// Invalid metadata must deny DCR but must not block ordinary replacement.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DcrRestoreStatus {
    Unheld,
    Held {
        hold_id: Uuid,
        previous_hold_id: Option<Uuid>,
        reason: DcrRestoreReason,
    },
    Invalid,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum DcrRestoreInspectionState {
    Unheld,
    Held,
    Invalid,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum DcrRecoveryResolution {
    Reconciled,
    Invalidated,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DcrRestoreInspection {
    pub state: DcrRestoreInspectionState,
    pub hold_id: Option<Uuid>,
    pub previous_hold_id: Option<Uuid>,
    pub reason: Option<DcrRestoreReason>,
    pub last_recovery: Option<DcrRecoveryReceipt>,
}

/// The operator's assertion, not certification of remote reconciliation. The
/// observed process UID is generally the service account, not a person's identity.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DcrRecoveryReceipt {
    pub released_hold_id: Uuid,
    #[serde(deserialize_with = "Option::deserialize")]
    pub previous_hold_id: Option<Uuid>,
    pub reason: DcrRestoreReason,
    pub evidence_ref: String,
    pub resolution: DcrRecoveryResolution,
    #[serde(deserialize_with = "Option::deserialize")]
    pub operator_uid: Option<u32>,
    pub released_at_unix_seconds: u64,
}

pub struct DcrCopyDeclaration {
    pub isolated: bool,
}

pub struct DcrRecoveryAttestation {
    pub isolated: bool,
    pub recovery_complete: bool,
    pub evidence_ref: String,
    pub resolution: DcrRecoveryResolution,
    pub operator_uid: Option<u32>,
}

/// Local recovery errors only. Callers must not log supplied request values or
/// expose wrapped storage errors in the command's public error envelope.
#[derive(Debug, PartialEq)]
pub enum DcrRecoveryError {
    InvalidArguments,
    InvalidMetadata,
    NotHeld,
    HoldMismatch,
    StorageFailure(OperationError),
}

impl From<OperationError> for DcrRecoveryError {
    fn from(error: OperationError) -> Self {
        Self::StorageFailure(error)
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct RecordV1 {
    version: u32,
    hold_id: Uuid,
    #[serde(deserialize_with = "Option::deserialize")]
    previous_hold_id: Option<Uuid>,
    reason: DcrRestoreReason,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct HoldRecord {
    hold_id: Uuid,
    #[serde(deserialize_with = "Option::deserialize")]
    previous_hold_id: Option<Uuid>,
    reason: DcrRestoreReason,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
enum RecoveryState {
    Held(HoldRecord),
    Released(DcrRecoveryReceipt),
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct RecordV2 {
    version: u32,
    state: RecoveryState,
}

impl DcrRestoreInspection {
    fn empty(state: DcrRestoreInspectionState) -> Self {
        Self {
            state,
            hold_id: None,
            previous_hold_id: None,
            reason: None,
            last_recovery: None,
        }
    }

    fn from_record(record: &RecordV2) -> Self {
        match &record.state {
            RecoveryState::Held(hold) => Self {
                state: DcrRestoreInspectionState::Held,
                hold_id: Some(hold.hold_id),
                previous_hold_id: hold.previous_hold_id,
                reason: Some(hold.reason),
                last_recovery: None,
            },
            RecoveryState::Released(receipt) => Self {
                last_recovery: Some(receipt.clone()),
                ..Self::empty(DcrRestoreInspectionState::Unheld)
            },
        }
    }
}

fn valid_ids(current: Uuid, previous: Option<Uuid>) -> bool {
    !current.is_nil() && previous.is_none_or(|id| !id.is_nil() && id != current)
}

fn valid_evidence_ref(reference: &str) -> bool {
    (1..=256).contains(&reference.len())
        && reference.bytes().all(|byte| (0x21..=0x7e).contains(&byte))
}

/// One strict classifier owns serving, offline inspection and every mutation.
/// Version 1 is read-only compatibility; inspection never upgrades metadata.
fn inspect(tx: &impl IdlSqliteTransaction) -> Result<DcrRestoreInspection, OperationError> {
    let invalid = || DcrRestoreInspection::empty(DcrRestoreInspectionState::Invalid);
    let conn = tx.get_conn()?;
    let db = tx.get_db_name();
    let marker: Option<Option<u32>> = conn
        .query_row(
            &format!("SELECT version FROM {db}.db_version WHERE id='dcr_restore_hold'"),
            [],
            |row| {
                Ok(match row.get_ref(0)? {
                    ValueRef::Integer(1) => Some(1),
                    ValueRef::Integer(2) => Some(2),
                    _ => None,
                })
            },
        )
        .optional()
        .map_err(sqlite_error)?;
    let table: Option<String> = conn
        .query_row(
            &format!(
                "SELECT type FROM {db}.sqlite_master WHERE name='dcr_restore_hold' COLLATE NOCASE"
            ),
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(sqlite_error)?;
    let version = match (marker, table.as_deref()) {
        (None, None) => {
            return Ok(DcrRestoreInspection::empty(
                DcrRestoreInspectionState::Unheld,
            ));
        }
        (Some(Some(version)), Some("table")) => version,
        _ => return Ok(invalid()),
    };
    // SELECT * permits malformed column layouts to be classified without a SQL
    // missing-column error. Keep actual SQLite failures distinct from bad metadata.
    let mut statement = conn
        .prepare(&format!("SELECT * FROM {db}.dcr_restore_hold"))
        .map_err(sqlite_error)?;
    if statement.column_names() != ["id", "record"] {
        return Ok(invalid());
    }
    let mut rows = statement.query([]).map_err(sqlite_error)?;
    let Some(row) = rows.next().map_err(sqlite_error)? else {
        return Ok(invalid());
    };
    if !matches!(row.get_ref(0).map_err(sqlite_error)?, ValueRef::Integer(1)) {
        return Ok(invalid());
    }
    let ValueRef::Blob(bytes) = row.get_ref(1).map_err(sqlite_error)? else {
        return Ok(invalid());
    };
    let record = if version == 1 {
        let Ok(record) = serde_cbor::from_slice::<RecordV1>(bytes) else {
            return Ok(invalid());
        };
        if record.version != 1 || record.reason != DcrRestoreReason::FullContentReplacement {
            return Ok(invalid());
        }
        RecordV2 {
            version: 2,
            state: RecoveryState::Held(HoldRecord {
                hold_id: record.hold_id,
                previous_hold_id: record.previous_hold_id,
                reason: record.reason,
            }),
        }
    } else {
        let Ok(record) = serde_cbor::from_slice::<RecordV2>(bytes) else {
            return Ok(invalid());
        };
        if record.version != 2 {
            return Ok(invalid());
        }
        record
    };
    if rows.next().map_err(sqlite_error)?.is_some() {
        return Ok(invalid());
    }
    let valid = match &record.state {
        RecoveryState::Held(hold) => valid_ids(hold.hold_id, hold.previous_hold_id),
        RecoveryState::Released(receipt) => {
            valid_ids(receipt.released_hold_id, receipt.previous_hold_id)
                && valid_evidence_ref(&receipt.evidence_ref)
        }
    };
    Ok(if valid {
        DcrRestoreInspection::from_record(&record)
    } else {
        invalid()
    })
}

pub(super) fn read(tx: &impl IdlSqliteTransaction) -> Result<DcrRestoreStatus, OperationError> {
    let inspection = inspect(tx)?;
    Ok(
        match (inspection.state, inspection.hold_id, inspection.reason) {
            (DcrRestoreInspectionState::Unheld, _, _) => DcrRestoreStatus::Unheld,
            (DcrRestoreInspectionState::Held, Some(hold_id), Some(reason)) => {
                DcrRestoreStatus::Held {
                    hold_id,
                    previous_hold_id: inspection.previous_hold_id,
                    reason,
                }
            }
            _ => DcrRestoreStatus::Invalid,
        },
    )
}

/// Called only after classification of valid/absent metadata in the owning
/// transaction. Every writer updates both the marker and singleton to version 2.
fn write_record(tx: &impl IdlSqliteTransaction, record: &RecordV2) -> Result<(), OperationError> {
    let bytes = serde_cbor::to_vec(record).map_err(|_| OperationError::InvalidState)?;
    let conn = tx.get_conn()?;
    let db = tx.get_db_name();
    conn.execute(
        &format!("CREATE TABLE IF NOT EXISTS {db}.dcr_restore_hold (id INTEGER PRIMARY KEY CHECK(id=1), record BLOB NOT NULL)"),
        [],
    ).map_err(sqlite_error)?;
    conn.execute(
        &format!(
            "INSERT OR REPLACE INTO {db}.db_version (id, version) VALUES ('dcr_restore_hold', 2)"
        ),
        [],
    )
    .map_err(sqlite_error)?;
    // Classification accepts a structurally valid singleton even if an older
    // table lacks a primary key. Delete+insert preserves exactly one row in that
    // case; INSERT OR REPLACE alone would append another row and become Invalid.
    conn.execute(&format!("DELETE FROM {db}.dcr_restore_hold"), [])
        .map_err(sqlite_error)?;
    conn.execute(
        &format!("INSERT INTO {db}.dcr_restore_hold (id, record) VALUES (1, ?)"),
        [&bytes],
    )
    .map_err(sqlite_error)?;
    Ok(())
}

fn held_record(inspection: &DcrRestoreInspection, reason: DcrRestoreReason) -> RecordV2 {
    RecordV2 {
        version: 2,
        state: RecoveryState::Held(HoldRecord {
            hold_id: Uuid::new_v4(),
            previous_hold_id: inspection.hold_id,
            reason,
        }),
    }
}

impl Backend {
    /// Existing-file inspection only, under the caller's daemon owner/exclusive
    /// `.klock` boundary. Does not bootstrap, migrate, or initialize identity/keys.
    pub fn dcr_restore_inspection_at_path(
        path: &Path,
    ) -> Result<DcrRestoreInspection, OperationError> {
        let tx = IdlSqliteReadTransaction::open_existing_local_metadata(path)?;
        inspect(&tx)
    }

    /// Declare an externally isolated physical copy, including an already Held
    /// copy. The caller must hold the daemon owner/exclusive `.klock` boundary.
    pub fn mark_dcr_copy_at_path(
        path: &Path,
        declaration: &DcrCopyDeclaration,
    ) -> Result<DcrRestoreInspection, DcrRecoveryError> {
        if !declaration.isolated {
            return Err(DcrRecoveryError::InvalidArguments);
        }
        let tx = IdlSqliteWriteTransaction::open_existing_local_metadata(path)?;
        let inspection = inspect(&tx)?;
        if inspection.state == DcrRestoreInspectionState::Invalid {
            return Err(DcrRecoveryError::InvalidMetadata);
        }
        let record = held_record(&inspection, DcrRestoreReason::PhysicalCopy);
        write_record(&tx, &record)?;
        tx.commit()?;
        // Return exactly the committed record; optional postcommit reads must
        // never conceal a successful mutation. Lost output requires status first.
        Ok(DcrRestoreInspection::from_record(&record))
    }

    /// Accept the operator's recovery assertions and exactly release the current
    /// hold. No reconciliation is performed here. Requires the daemon owner and
    /// exclusive `.klock`; there is no automatic retry after an unknown outcome.
    pub fn release_dcr_restore_at_path(
        path: &Path,
        expected_hold_id: Uuid,
        attestation: &DcrRecoveryAttestation,
    ) -> Result<DcrRestoreInspection, DcrRecoveryError> {
        if expected_hold_id.is_nil()
            || !attestation.isolated
            || !attestation.recovery_complete
            || !valid_evidence_ref(&attestation.evidence_ref)
        {
            return Err(DcrRecoveryError::InvalidArguments);
        }
        let tx = IdlSqliteWriteTransaction::open_existing_local_metadata(path)?;
        let inspection = inspect(&tx)?;
        match inspection.state {
            DcrRestoreInspectionState::Invalid => return Err(DcrRecoveryError::InvalidMetadata),
            DcrRestoreInspectionState::Unheld => return Err(DcrRecoveryError::NotHeld),
            DcrRestoreInspectionState::Held => {}
        }
        if inspection.hold_id != Some(expected_hold_id) {
            return Err(DcrRecoveryError::HoldMismatch);
        }
        let reason = inspection.reason.ok_or(OperationError::InvalidState)?;
        let released_at_unix_seconds = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| OperationError::InvalidState)?
            .as_secs();
        let record = RecordV2 {
            version: 2,
            state: RecoveryState::Released(DcrRecoveryReceipt {
                released_hold_id: expected_hold_id,
                previous_hold_id: inspection.previous_hold_id,
                reason,
                evidence_ref: attestation.evidence_ref.clone(),
                resolution: attestation.resolution,
                operator_uid: attestation.operator_uid,
                released_at_unix_seconds,
            }),
        };
        write_record(&tx, &record)?;
        tx.commit()?;
        Ok(DcrRestoreInspection::from_record(&record))
    }
}

impl BackendWriteTransaction<'_> {
    /// Explicitly construct clean synthetic test state after fixture imports.
    /// This is not recovery authority and is unavailable in production builds.
    #[cfg(any(test, feature = "test"))]
    pub(crate) fn reset_dcr_restore_hold_for_synthetic_fixture(
        &mut self,
    ) -> Result<(), OperationError> {
        let sql = &self.idlayer.db;
        match read(sql)? {
            DcrRestoreStatus::Unheld => return Ok(()),
            DcrRestoreStatus::Invalid => return Err(OperationError::InvalidState),
            DcrRestoreStatus::Held { .. } => {}
        }
        let db = sql.get_db_name();
        let conn = sql.get_conn()?;
        conn.execute(&format!("DROP TABLE {db}.dcr_restore_hold"), [])
            .map_err(sqlite_error)?;
        conn.execute(
            &format!("DELETE FROM {db}.db_version WHERE id='dcr_restore_hold'"),
            [],
        )
        .map_err(sqlite_error)?;
        Ok(())
    }

    pub(super) fn hold_dcr_for_content_replacement(&mut self) -> Result<(), OperationError> {
        let sql = &self.idlayer.db;
        let inspection = inspect(sql)?;
        // Preserve malformed evidence byte-for-byte. Replacement remains
        // available, while the status continues to veto DCR.
        if inspection.state == DcrRestoreInspectionState::Invalid {
            return Ok(());
        }
        write_record(
            sql,
            &held_record(&inspection, DcrRestoreReason::FullContentReplacement),
        )?;
        Ok(())
    }
}

#[cfg(test)]
impl BackendWriteTransaction<'_> {
    /// Exercise the real hold writer while retaining synthetic owner identity.
    /// Real imports always use the full content replacement path.
    pub(crate) fn hold_dcr_restore_for_synthetic_fixture(&mut self) -> Result<(), OperationError> {
        self.hold_dcr_for_content_replacement()
    }

    /// Deliberately break the version lookup inside a disposable transaction.
    /// The caller must roll this transaction back after observing the failure.
    pub(crate) fn fail_dcr_restore_read_for_synthetic_fixture(
        &mut self,
    ) -> Result<(), OperationError> {
        let sql = &self.idlayer.db;
        sql.get_conn()?
            .execute(&format!("DROP TABLE {}.db_version", sql.get_db_name()), [])
            .map_err(sqlite_error)?;
        Ok(())
    }

    /// Construct deliberately partial DCR metadata for synthetic serving tests.
    pub(crate) fn invalidate_dcr_restore_hold_for_synthetic_fixture(
        &mut self,
    ) -> Result<(), OperationError> {
        let sql = &self.idlayer.db;
        let status = read(sql)?;
        if status == DcrRestoreStatus::Invalid {
            return Err(OperationError::InvalidState);
        }
        let conn = sql.get_conn()?;
        let db = sql.get_db_name();
        if status == DcrRestoreStatus::Unheld {
            conn.execute(
                &format!(
                    "INSERT INTO {db}.db_version (id, version) VALUES ('dcr_restore_hold', 1)"
                ),
                [],
            )
            .map_err(sqlite_error)?;
        } else {
            conn.execute(&format!("DROP TABLE {db}.dcr_restore_hold"), [])
                .map_err(sqlite_error)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        be::{
            dbentry::DbBackup, idl_arc_sqlite::IdlArcSqliteTransaction, Backend, BackendConfig,
            BackendTransaction, IdList,
        },
        prelude::*,
    };
    use kanidm_proto::{backup::BackupCompression, internal::FsType};
    use std::{path::Path, time::Duration};

    fn open(path: Option<&Path>) -> Backend {
        Backend::new(
            BackendConfig::new(path, 1, FsType::Generic, Some(2048)),
            vec![],
            false,
        )
        .unwrap()
    }

    fn fixture(path: Option<&Path>) -> Backend {
        let backend = open(path);
        let mut tx = backend.write().unwrap();
        tx.get_db_s_uuid().unwrap();
        tx.get_db_d_uuid().unwrap();
        tx.set_db_ts_max(Duration::from_secs(1)).unwrap();
        let mut entry: Entry<EntryInit, EntryNew> = Entry::new();
        entry.add_ava(Attribute::Uuid, Value::Uuid(Uuid::new_v4()));
        entry.add_ava(Attribute::Name, Value::new_iname("synthetic-dcr-restore"));
        tx.create(&Cid::new_zero(), vec![entry.into_sealed_new()])
            .unwrap();
        tx.commit().unwrap();
        backend
    }

    fn status(backend: &Backend) -> DcrRestoreStatus {
        backend.read().unwrap().dcr_restore_status().unwrap()
    }

    fn backup(backend: &Backend) -> Vec<u8> {
        let mut output = Vec::new();
        backend
            .read()
            .unwrap()
            .backup(&mut output, BackupCompression::NoCompression)
            .unwrap();
        output
    }

    fn restore(backend: &Backend, input: &[u8]) {
        let mut tx = backend.write().unwrap();
        tx.restore(input, BackupCompression::NoCompression).unwrap();
        tx.commit().unwrap();
    }

    fn isolated() -> DcrCopyDeclaration {
        DcrCopyDeclaration { isolated: true }
    }

    fn attestation() -> DcrRecoveryAttestation {
        DcrRecoveryAttestation {
            isolated: true,
            recovery_complete: true,
            evidence_ref: "SYNTHETIC-CASE-42".to_string(),
            resolution: DcrRecoveryResolution::Reconciled,
            operator_uid: Some(501),
        }
    }

    fn minimal_database(path: &Path) {
        // A pre-feature file without any identity/key tables. The path methods
        // must neither bootstrap a Backend nor try to initialize those tables.
        let connection = rusqlite::Connection::open(path).unwrap();
        connection
            .execute_batch("CREATE TABLE db_version (id TEXT PRIMARY KEY, version INTEGER)")
            .unwrap();
    }

    fn install_record(path: &Path, marker: u32, bytes: &[u8]) {
        let tx = IdlSqliteWriteTransaction::open_existing_local_metadata(path).unwrap();
        let conn = tx.get_conn().unwrap();
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS dcr_restore_hold (id INTEGER PRIMARY KEY CHECK(id=1), record BLOB NOT NULL)",
        ).unwrap();
        conn.execute(
            "INSERT OR REPLACE INTO db_version VALUES ('dcr_restore_hold', ?)",
            [marker],
        )
        .unwrap();
        conn.execute(
            "INSERT OR REPLACE INTO dcr_restore_hold VALUES (1, ?)",
            [bytes],
        )
        .unwrap();
        tx.commit().unwrap();
    }

    fn record_at_path(path: &Path) -> (u32, Vec<u8>) {
        let tx = IdlSqliteReadTransaction::open_existing_local_metadata(path).unwrap();
        let conn = tx.get_conn().unwrap();
        (
            conn.query_row(
                "SELECT version FROM db_version WHERE id='dcr_restore_hold'",
                [],
                |row| row.get(0),
            )
            .unwrap(),
            conn.query_row("SELECT record FROM dcr_restore_hold", [], |row| row.get(0))
                .unwrap(),
        )
    }

    fn assert_v2_at_path(path: &Path) {
        let (marker, bytes) = record_at_path(path);
        assert_eq!(marker, 2);
        let record: RecordV2 = serde_cbor::from_slice(&bytes).unwrap();
        assert_eq!(record.version, 2);
    }

    #[test]
    fn offline_pre_feature_copy_releases_receipt_and_reholds_without_initialization() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("pre-feature.db");
        minimal_database(&path);
        assert_eq!(
            Backend::dcr_restore_inspection_at_path(&path).unwrap(),
            DcrRestoreInspection::empty(DcrRestoreInspectionState::Unheld)
        );
        // Discarding a successful return models lost stdout after a durable
        // commit. Observe current status before performing any subsequent action.
        drop(Backend::mark_dcr_copy_at_path(&path, &isolated()).unwrap());
        let first = Backend::dcr_restore_inspection_at_path(&path).unwrap();
        assert_eq!(first.state, DcrRestoreInspectionState::Held);
        assert_eq!(first.reason, Some(DcrRestoreReason::PhysicalCopy));
        assert_eq!(first.previous_hold_id, None);
        assert_eq!(first.last_recovery, None);
        assert_v2_at_path(&path);
        let second = Backend::mark_dcr_copy_at_path(&path, &isolated()).unwrap();
        assert_ne!(second.hold_id, first.hold_id);
        assert_eq!(second.previous_hold_id, first.hold_id);
        assert_eq!(
            Backend::release_dcr_restore_at_path(&path, first.hold_id.unwrap(), &attestation()),
            Err(DcrRecoveryError::HoldMismatch)
        );
        assert_eq!(
            Backend::dcr_restore_inspection_at_path(&path).unwrap(),
            second
        );
        let before = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs();
        drop(
            Backend::release_dcr_restore_at_path(&path, second.hold_id.unwrap(), &attestation())
                .unwrap(),
        );
        let released = Backend::dcr_restore_inspection_at_path(&path).unwrap();
        assert_eq!(released.state, DcrRestoreInspectionState::Unheld);
        assert_eq!(released.hold_id, None);
        assert_eq!(released.previous_hold_id, None);
        assert_eq!(released.reason, None);
        let receipt = released.last_recovery.as_ref().unwrap();
        assert_eq!(receipt.released_hold_id, second.hold_id.unwrap());
        assert_eq!(receipt.previous_hold_id, first.hold_id);
        assert_eq!(receipt.reason, DcrRestoreReason::PhysicalCopy);
        assert_eq!(receipt.evidence_ref, attestation().evidence_ref);
        assert_eq!(receipt.resolution, DcrRecoveryResolution::Reconciled);
        assert_eq!(receipt.operator_uid, Some(501));
        assert!(receipt.released_at_unix_seconds >= before);
        assert_v2_at_path(&path);
        let raw = record_at_path(&path);
        assert_eq!(
            Backend::release_dcr_restore_at_path(&path, second.hold_id.unwrap(), &attestation()),
            Err(DcrRecoveryError::NotHeld)
        );
        assert_eq!(record_at_path(&path), raw);
        let read_tx = IdlSqliteReadTransaction::open_existing_local_metadata(&path).unwrap();
        assert_eq!(read(&read_tx).unwrap(), DcrRestoreStatus::Unheld);
        let tables: Vec<String> = read_tx
            .get_conn()
            .unwrap()
            .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .map(Result::unwrap)
            .collect();
        assert_eq!(tables, ["db_version", "dcr_restore_hold"]);
        drop(read_tx);
        let new_hold = Backend::mark_dcr_copy_at_path(&path, &isolated()).unwrap();
        assert_ne!(new_hold.hold_id, second.hold_id);
        assert_eq!(new_hold.previous_hold_id, None);
        assert_eq!(new_hold.last_recovery, None);
        assert_eq!(
            Backend::dcr_restore_inspection_at_path(&path).unwrap(),
            new_hold
        );
        assert_v2_at_path(&path);
    }

    #[test]
    fn offline_recovery_does_not_read_or_repair_identity_keys_or_grants() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("opaque-identity.db");
        minimal_database(&path);
        let connection = rusqlite::Connection::open(&path).unwrap();
        // Deliberately undecodable synthetic identity/key data proves that the
        // narrow operation neither reads, certifies nor initializes it.
        for table in ["db_sid", "db_did", "keyhandles", "id2entry"] {
            connection.execute_batch(&format!("CREATE TABLE {table} (id INTEGER, data BLOB); INSERT INTO {table} VALUES (1, x'ff00ff')")).unwrap();
        }
        drop(connection);
        let held = Backend::mark_dcr_copy_at_path(&path, &isolated()).unwrap();
        Backend::release_dcr_restore_at_path(&path, held.hold_id.unwrap(), &attestation()).unwrap();
        let tx = IdlSqliteReadTransaction::open_existing_local_metadata(&path).unwrap();
        for table in ["db_sid", "db_did", "keyhandles", "id2entry"] {
            let data: Vec<u8> = tx
                .get_conn()
                .unwrap()
                .query_row(&format!("SELECT data FROM {table} WHERE id=1"), [], |row| {
                    row.get(0)
                })
                .unwrap();
            assert_eq!(data, [0xff, 0, 0xff]);
        }
    }

    #[test]
    fn sqlite_classification_failures_remain_storage_errors() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("missing-version-table.db");
        drop(rusqlite::Connection::open(&path).unwrap());
        assert!(Backend::dcr_restore_inspection_at_path(&path).is_err());
        assert!(matches!(
            Backend::mark_dcr_copy_at_path(&path, &isolated()),
            Err(DcrRecoveryError::StorageFailure(_))
        ));
        assert!(matches!(
            Backend::release_dcr_restore_at_path(&path, Uuid::new_v4(), &attestation()),
            Err(DcrRecoveryError::StorageFailure(_))
        ));
    }

    #[test]
    fn version_one_inspection_is_read_only_and_all_writers_upgrade_atomically() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("v1.db");
        let backend = fixture(Some(&path));
        let content = backup(&backend);
        drop(backend);
        let id = Uuid::new_v4();
        let bytes = serde_cbor::to_vec(&RecordV1 {
            version: 1,
            hold_id: id,
            previous_hold_id: None,
            reason: DcrRestoreReason::FullContentReplacement,
        })
        .unwrap();
        for writer in ["copy", "release", "replacement"] {
            install_record(&path, 1, &bytes);
            let initial = record_at_path(&path);
            let inspected = Backend::dcr_restore_inspection_at_path(&path).unwrap();
            assert_eq!(inspected.state, DcrRestoreInspectionState::Held);
            assert_eq!(inspected.hold_id, Some(id));
            assert_eq!(record_at_path(&path), initial);
            let tx = IdlSqliteReadTransaction::open_existing_local_metadata(&path).unwrap();
            assert!(
                matches!(read(&tx).unwrap(), DcrRestoreStatus::Held { hold_id, .. } if hold_id == id)
            );
            drop(tx);
            match writer {
                "copy" => {
                    let marked = Backend::mark_dcr_copy_at_path(&path, &isolated()).unwrap();
                    assert_eq!(marked.previous_hold_id, Some(id));
                }
                "release" => {
                    let released =
                        Backend::release_dcr_restore_at_path(&path, id, &attestation()).unwrap();
                    assert_eq!(released.last_recovery.unwrap().released_hold_id, id);
                }
                _ => {
                    let backend = open(Some(&path));
                    restore(&backend, &content);
                    assert!(
                        matches!(status(&backend), DcrRestoreStatus::Held { previous_hold_id: Some(previous), .. } if previous == id)
                    );
                }
            }
            assert_v2_at_path(&path);
        }
    }

    #[test]
    fn release_and_mark_validate_before_opening_and_preserve_denied_states() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("missing.db");
        let random = Uuid::new_v4();
        assert_eq!(
            Backend::mark_dcr_copy_at_path(&path, &DcrCopyDeclaration { isolated: false }),
            Err(DcrRecoveryError::InvalidArguments)
        );
        assert_eq!(
            Backend::release_dcr_restore_at_path(&path, Uuid::nil(), &attestation()),
            Err(DcrRecoveryError::InvalidArguments)
        );
        assert!(!path.exists());
        assert!(Backend::dcr_restore_inspection_at_path(&path).is_err());
        assert!(matches!(
            Backend::mark_dcr_copy_at_path(&path, &isolated()),
            Err(DcrRecoveryError::StorageFailure(_))
        ));
        assert!(matches!(
            Backend::release_dcr_restore_at_path(&path, random, &attestation()),
            Err(DcrRecoveryError::StorageFailure(_))
        ));
        assert!(!path.exists());
        minimal_database(&path);
        for state in ["unheld", "held", "invalid"] {
            if state == "held" {
                Backend::mark_dcr_copy_at_path(&path, &isolated()).unwrap();
            } else if state == "invalid" {
                let tx = IdlSqliteWriteTransaction::open_existing_local_metadata(&path).unwrap();
                tx.get_conn()
                    .unwrap()
                    .execute(
                        "UPDATE db_version SET version=99 WHERE id='dcr_restore_hold'",
                        [],
                    )
                    .unwrap();
                tx.commit().unwrap();
            }
            let inspected = Backend::dcr_restore_inspection_at_path(&path).unwrap();
            let raw = if state == "unheld" {
                None
            } else {
                Some(record_at_path(&path))
            };
            for invalid_reference in [
                "".to_string(),
                " ".to_string(),
                "two words".to_string(),
                "A\nB".to_string(),
                "\u{7f}".to_string(),
                "é".to_string(),
                "a".repeat(257),
            ] {
                let mut invalid = attestation();
                invalid.evidence_ref = invalid_reference;
                assert_eq!(
                    Backend::release_dcr_restore_at_path(&path, random, &invalid),
                    Err(DcrRecoveryError::InvalidArguments)
                );
            }
            for (isolated, recovery_complete) in [(false, true), (true, false), (false, false)] {
                let invalid = DcrRecoveryAttestation {
                    isolated,
                    recovery_complete,
                    ..attestation()
                };
                assert_eq!(
                    Backend::release_dcr_restore_at_path(&path, random, &invalid),
                    Err(DcrRecoveryError::InvalidArguments)
                );
            }
            assert_eq!(
                Backend::release_dcr_restore_at_path(&path, Uuid::nil(), &attestation()),
                Err(DcrRecoveryError::InvalidArguments)
            );
            assert_eq!(
                Backend::mark_dcr_copy_at_path(&path, &DcrCopyDeclaration { isolated: false }),
                Err(DcrRecoveryError::InvalidArguments)
            );
            assert_eq!(
                Backend::release_dcr_restore_at_path(&path, random, &attestation()),
                Err(match state {
                    "invalid" => DcrRecoveryError::InvalidMetadata,
                    "unheld" => DcrRecoveryError::NotHeld,
                    _ => DcrRecoveryError::HoldMismatch,
                })
            );
            if state == "invalid" {
                assert_eq!(
                    Backend::mark_dcr_copy_at_path(&path, &isolated()),
                    Err(DcrRecoveryError::InvalidMetadata)
                );
            }
            assert_eq!(
                Backend::dcr_restore_inspection_at_path(&path).unwrap(),
                inspected
            );
            if let Some(raw) = raw {
                assert_eq!(record_at_path(&path), raw);
            }
        }
    }

    #[test]
    fn release_accepts_ascii_reference_boundaries_and_both_resolutions() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("refs.db");
        minimal_database(&path);
        for (reference, resolution, uid) in [
            (
                "!".to_string(),
                DcrRecoveryResolution::Reconciled,
                Some(501),
            ),
            ("~".repeat(256), DcrRecoveryResolution::Invalidated, None),
        ] {
            let held = Backend::mark_dcr_copy_at_path(&path, &isolated()).unwrap();
            let assertion = DcrRecoveryAttestation {
                evidence_ref: reference,
                resolution,
                operator_uid: uid,
                ..attestation()
            };
            let released =
                Backend::release_dcr_restore_at_path(&path, held.hold_id.unwrap(), &assertion)
                    .unwrap();
            assert_eq!(
                Backend::dcr_restore_inspection_at_path(&path).unwrap(),
                released
            );
            let receipt = released.last_recovery.unwrap();
            assert_eq!(receipt.evidence_ref, assertion.evidence_ref);
            assert_eq!(receipt.resolution, resolution);
            assert_eq!(receipt.operator_uid, uid);
        }
    }

    #[test]
    fn replacement_after_release_reholds_without_copying_receipt_or_identity() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("replacement.db");
        let backend = fixture(Some(&path));
        let content = backup(&backend);
        let mut tx = backend.read().unwrap();
        let server_id = tx.idlayer.get_db_s_uuid().unwrap();
        let domain_id = tx.idlayer.get_db_d_uuid().unwrap();
        let keys = serde_cbor::to_vec(&tx.idlayer.get_key_handles().unwrap()).unwrap();
        drop(tx);
        drop(backend);
        let hold = Backend::mark_dcr_copy_at_path(&path, &isolated()).unwrap();
        let backend = open(Some(&path));
        let mut tx = backend.read().unwrap();
        assert_eq!(tx.idlayer.get_db_s_uuid().unwrap(), server_id);
        assert_eq!(tx.idlayer.get_db_d_uuid().unwrap(), domain_id);
        assert_eq!(
            serde_cbor::to_vec(&tx.idlayer.get_key_handles().unwrap()).unwrap(),
            keys
        );
        drop(tx);
        assert_eq!(backup(&backend), content);
        drop(backend);
        Backend::release_dcr_restore_at_path(&path, hold.hold_id.unwrap(), &attestation()).unwrap();
        let backend = open(Some(&path));
        assert_eq!(status(&backend), DcrRestoreStatus::Unheld);
        assert_eq!(backup(&backend), content);
        restore(&backend, &content);
        assert!(
            matches!(status(&backend), DcrRestoreStatus::Held { hold_id, previous_hold_id: None, reason: DcrRestoreReason::FullContentReplacement } if Some(hold_id) != hold.hold_id)
        );
        assert_eq!(backup(&backend), content);
        drop(backend);
        assert_eq!(
            Backend::dcr_restore_inspection_at_path(&path)
                .unwrap()
                .last_recovery,
            None
        );
        assert_v2_at_path(&path);
    }

    #[test]
    fn narrow_writer_failures_roll_back_creation_marker_upgrade_and_receipt() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("rollback.db");
        minimal_database(&path);
        {
            let tx = IdlSqliteWriteTransaction::open_existing_local_metadata(&path).unwrap();
            tx.get_conn().unwrap().execute_batch("CREATE TRIGGER synthetic_creation_failure BEFORE INSERT ON db_version BEGIN SELECT RAISE(ABORT, 'synthetic write failure'); END").unwrap();
            tx.commit().unwrap();
        }
        assert!(matches!(
            Backend::mark_dcr_copy_at_path(&path, &isolated()),
            Err(DcrRecoveryError::StorageFailure(_))
        ));
        assert_eq!(
            Backend::dcr_restore_inspection_at_path(&path)
                .unwrap()
                .state,
            DcrRestoreInspectionState::Unheld
        );
        {
            let tx = IdlSqliteWriteTransaction::open_existing_local_metadata(&path).unwrap();
            tx.get_conn()
                .unwrap()
                .execute_batch("DROP TRIGGER synthetic_creation_failure")
                .unwrap();
            tx.commit().unwrap();
        }
        let id = Uuid::new_v4();
        install_record(
            &path,
            1,
            &serde_cbor::to_vec(&RecordV1 {
                version: 1,
                hold_id: id,
                previous_hold_id: None,
                reason: DcrRestoreReason::FullContentReplacement,
            })
            .unwrap(),
        );
        {
            let tx = IdlSqliteWriteTransaction::open_existing_local_metadata(&path).unwrap();
            tx.get_conn().unwrap().execute_batch("CREATE TRIGGER synthetic_record_failure BEFORE INSERT ON dcr_restore_hold BEGIN SELECT RAISE(ABORT, 'synthetic write failure'); END").unwrap();
            tx.commit().unwrap();
        }
        let raw = record_at_path(&path);
        assert!(matches!(
            Backend::mark_dcr_copy_at_path(&path, &isolated()),
            Err(DcrRecoveryError::StorageFailure(_))
        ));
        assert_eq!(record_at_path(&path), raw);
        assert!(matches!(
            Backend::release_dcr_restore_at_path(&path, id, &attestation()),
            Err(DcrRecoveryError::StorageFailure(_))
        ));
        assert_eq!(record_at_path(&path), raw);
        // Also drop a successful helper write before commit, using the owning
        // transaction's ordinary rollback rather than a production failpoint.
        {
            let tx = IdlSqliteWriteTransaction::open_existing_local_metadata(&path).unwrap();
            tx.get_conn()
                .unwrap()
                .execute_batch("DROP TRIGGER synthetic_record_failure")
                .unwrap();
            let current = inspect(&tx).unwrap();
            write_record(&tx, &held_record(&current, DcrRestoreReason::PhysicalCopy)).unwrap();
            assert_ne!(inspect(&tx).unwrap(), current);
        }
        assert_eq!(record_at_path(&path), raw);
    }

    #[test]
    fn malformed_v2_records_are_invalid_and_preserved_without_inline_repair() {
        use serde_cbor::Value as Cbor;
        fn change_field(value: &mut Cbor, key: &str, replacement: Cbor) {
            let Cbor::Map(map) = value else {
                unreachable!()
            };
            map.insert(Cbor::Text(key.to_string()), replacement);
        }
        fn state_payload<'a>(value: &'a mut Cbor, tag: &str) -> &'a mut Cbor {
            let Cbor::Map(outer) = value else {
                unreachable!()
            };
            let Cbor::Map(state) = outer.get_mut(&Cbor::Text("state".to_string())).unwrap() else {
                unreachable!()
            };
            state.get_mut(&Cbor::Text(tag.to_string())).unwrap()
        }
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("invalid-v2.db");
        let backend = fixture(Some(&path));
        let content = backup(&backend);
        drop(backend);
        let held = Backend::mark_dcr_copy_at_path(&path, &isolated()).unwrap();
        let valid_hold: Cbor = serde_cbor::from_slice(&record_at_path(&path).1).unwrap();
        let released =
            Backend::release_dcr_restore_at_path(&path, held.hold_id.unwrap(), &attestation())
                .unwrap();
        let valid_release: Cbor = serde_cbor::from_slice(&record_at_path(&path).1).unwrap();
        assert_eq!(held.state, DcrRestoreInspectionState::Held);
        assert_eq!(released.state, DcrRestoreInspectionState::Unheld);
        assert!(released.last_recovery.is_some());
        // Prove the unmodified Value re-encoding remains valid before using it
        // to construct malformed cases; encoding alone must not explain Invalid.
        for (value, expected) in [(&valid_hold, &held), (&valid_release, &released)] {
            install_record(&path, 2, &serde_cbor::to_vec(value).unwrap());
            assert_eq!(
                Backend::dcr_restore_inspection_at_path(&path).unwrap(),
                *expected
            );
        }
        let mut corruptions = Vec::new();
        // Nullable fields must still be present. Remove every outer/state key
        // individually, including previous_hold_id and operator_uid.
        for (tag, valid) in [("Held", &valid_hold), ("Released", &valid_release)] {
            let Cbor::Map(fields) = state_payload(&mut valid.clone(), tag).clone() else {
                unreachable!()
            };
            for key in fields.keys() {
                let mut missing = valid.clone();
                let Cbor::Map(payload) = state_payload(&mut missing, tag) else {
                    unreachable!()
                };
                payload.remove(key);
                corruptions.push(missing);
            }
            for key in ["version", "state"] {
                let mut missing = valid.clone();
                let Cbor::Map(outer) = &mut missing else {
                    unreachable!()
                };
                outer.remove(&Cbor::Text(key.to_string()));
                corruptions.push(missing);
            }
        }
        for valid in [&valid_hold, &valid_release] {
            let mut unknown_version = valid.clone();
            change_field(&mut unknown_version, "version", Cbor::Integer(99));
            corruptions.push(unknown_version);
            let mut unknown_field = valid.clone();
            change_field(&mut unknown_field, "extra", Cbor::Bool(true));
            corruptions.push(unknown_field);
            let mut unknown_tag = valid.clone();
            change_field(
                &mut unknown_tag,
                "state",
                Cbor::Map([(Cbor::Text("Unknown".to_string()), Cbor::Null)].into()),
            );
            corruptions.push(unknown_tag);
        }
        for (tag, valid, id_field) in [
            ("Held", &valid_hold, "hold_id"),
            ("Released", &valid_release, "released_hold_id"),
        ] {
            let Cbor::Map(fields) = state_payload(&mut valid.clone(), tag).clone() else {
                unreachable!()
            };
            let original_id = fields.get(&Cbor::Text(id_field.to_string())).unwrap();
            let nil_id_value = serde_cbor::value::to_value(Uuid::nil()).unwrap();
            let same_id_value = serde_cbor::value::to_value(held.hold_id.unwrap()).unwrap();
            for replacement in [&nil_id_value, &same_id_value] {
                assert_eq!(
                    std::mem::discriminant(replacement),
                    std::mem::discriminant(original_id)
                );
            }
            assert_eq!(&same_id_value, original_id);
            for field in [id_field, "previous_hold_id"] {
                let mut nil_id = valid.clone();
                change_field(state_payload(&mut nil_id, tag), field, nil_id_value.clone());
                corruptions.push(nil_id);
            }
            let mut same_ids = valid.clone();
            change_field(
                state_payload(&mut same_ids, tag),
                "previous_hold_id",
                same_id_value,
            );
            corruptions.push(same_ids);
            let mut unknown_field = valid.clone();
            change_field(
                state_payload(&mut unknown_field, tag),
                "unknown",
                Cbor::Bool(true),
            );
            corruptions.push(unknown_field);
            let mut unknown_reason = valid.clone();
            change_field(
                state_payload(&mut unknown_reason, tag),
                "reason",
                Cbor::Text("Unknown".to_string()),
            );
            corruptions.push(unknown_reason);
        }
        for invalid_reference in ["", "contains space", "\n", "é", &"a".repeat(257)] {
            let mut invalid = valid_release.clone();
            change_field(
                state_payload(&mut invalid, "Released"),
                "evidence_ref",
                Cbor::Text(invalid_reference.to_string()),
            );
            corruptions.push(invalid);
        }
        let mut unknown_resolution = valid_release.clone();
        change_field(
            state_payload(&mut unknown_resolution, "Released"),
            "resolution",
            Cbor::Text("Unknown".to_string()),
        );
        corruptions.push(unknown_resolution);
        let mut invalid_uid = valid_release.clone();
        change_field(
            state_payload(&mut invalid_uid, "Released"),
            "operator_uid",
            Cbor::Integer(-1),
        );
        corruptions.push(invalid_uid);
        let mut invalid_time = valid_release.clone();
        change_field(
            state_payload(&mut invalid_time, "Released"),
            "released_at_unix_seconds",
            Cbor::Integer(-1),
        );
        corruptions.push(invalid_time);
        let mut cases: Vec<(u32, Vec<u8>)> = corruptions
            .into_iter()
            .map(|value| (2, serde_cbor::to_vec(&value).unwrap()))
            .collect();
        // Marker/payload mismatches and legacy-only reason/required lineage.
        cases.push((1, serde_cbor::to_vec(&valid_hold).unwrap()));
        let legacy = RecordV1 {
            version: 1,
            hold_id: Uuid::new_v4(),
            previous_hold_id: None,
            reason: DcrRestoreReason::FullContentReplacement,
        };
        cases.push((2, serde_cbor::to_vec(&legacy).unwrap()));
        let legacy_physical_copy = RecordV1 {
            reason: DcrRestoreReason::PhysicalCopy,
            ..legacy
        };
        cases.push((1, serde_cbor::to_vec(&legacy_physical_copy).unwrap()));
        let mut legacy_missing_lineage = serde_cbor::value::to_value(RecordV1 {
            reason: DcrRestoreReason::FullContentReplacement,
            ..legacy_physical_copy
        })
        .unwrap();
        let Cbor::Map(map) = &mut legacy_missing_lineage else {
            unreachable!()
        };
        map.remove(&Cbor::Text("previous_hold_id".to_string()));
        cases.push((1, serde_cbor::to_vec(&legacy_missing_lineage).unwrap()));
        for (marker, bytes) in cases {
            install_record(&path, marker, &bytes);
            let before = record_at_path(&path);
            assert_eq!(
                Backend::dcr_restore_inspection_at_path(&path).unwrap(),
                DcrRestoreInspection::empty(DcrRestoreInspectionState::Invalid)
            );
            assert_eq!(
                Backend::mark_dcr_copy_at_path(&path, &isolated()),
                Err(DcrRecoveryError::InvalidMetadata)
            );
            assert_eq!(
                Backend::release_dcr_restore_at_path(&path, held.hold_id.unwrap(), &attestation()),
                Err(DcrRecoveryError::InvalidMetadata)
            );
            let backend = open(Some(&path));
            restore(&backend, &content);
            assert_eq!(status(&backend), DcrRestoreStatus::Invalid);
            assert_eq!(backup(&backend), content);
            drop(backend);
            assert_eq!(record_at_path(&path), before);
        }
    }

    #[test]
    fn structurally_valid_singleton_without_primary_key_stays_single_through_writes() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("no-primary-key.db");
        minimal_database(&path);
        let connection = rusqlite::Connection::open(&path).unwrap();
        connection
            .execute_batch("CREATE TABLE dcr_restore_hold (id INTEGER, record BLOB)")
            .unwrap();
        drop(connection);
        let original_id = Uuid::new_v4();
        install_record(
            &path,
            1,
            &serde_cbor::to_vec(&RecordV1 {
                version: 1,
                hold_id: original_id,
                previous_hold_id: None,
                reason: DcrRestoreReason::FullContentReplacement,
            })
            .unwrap(),
        );
        assert_eq!(
            Backend::dcr_restore_inspection_at_path(&path)
                .unwrap()
                .hold_id,
            Some(original_id)
        );
        let marked = Backend::mark_dcr_copy_at_path(&path, &isolated()).unwrap();
        assert_eq!(marked.previous_hold_id, Some(original_id));
        assert_eq!(
            Backend::dcr_restore_inspection_at_path(&path).unwrap(),
            marked
        );
        let released =
            Backend::release_dcr_restore_at_path(&path, marked.hold_id.unwrap(), &attestation())
                .unwrap();
        assert_eq!(
            Backend::dcr_restore_inspection_at_path(&path).unwrap(),
            released
        );
        assert_eq!(
            released.last_recovery.unwrap().released_hold_id,
            marked.hold_id.unwrap()
        );
        let reheld = Backend::mark_dcr_copy_at_path(&path, &isolated()).unwrap();
        assert_eq!(
            Backend::dcr_restore_inspection_at_path(&path).unwrap(),
            reheld
        );
        assert_eq!(reheld.previous_hold_id, None);
        assert_v2_at_path(&path);
        let tx = IdlSqliteReadTransaction::open_existing_local_metadata(&path).unwrap();
        let count: u32 = tx
            .get_conn()
            .unwrap()
            .query_row("SELECT count(*) FROM dcr_restore_hold", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn valid_uppercase_table_is_inspected_and_written_in_the_same_namespace() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("uppercase-table.db");
        minimal_database(&path);
        let connection = rusqlite::Connection::open(&path).unwrap();
        connection.execute_batch("CREATE TABLE DCR_RESTORE_HOLD (id INTEGER PRIMARY KEY CHECK(id=1), record BLOB NOT NULL)").unwrap();
        drop(connection);
        let id = Uuid::new_v4();
        install_record(
            &path,
            1,
            &serde_cbor::to_vec(&RecordV1 {
                version: 1,
                hold_id: id,
                previous_hold_id: None,
                reason: DcrRestoreReason::FullContentReplacement,
            })
            .unwrap(),
        );
        let raw = record_at_path(&path);
        assert_eq!(
            Backend::dcr_restore_inspection_at_path(&path)
                .unwrap()
                .hold_id,
            Some(id)
        );
        assert_eq!(record_at_path(&path), raw);
        let marked = Backend::mark_dcr_copy_at_path(&path, &isolated()).unwrap();
        assert_eq!(marked.previous_hold_id, Some(id));
        let released =
            Backend::release_dcr_restore_at_path(&path, marked.hold_id.unwrap(), &attestation())
                .unwrap();
        assert_eq!(
            Backend::dcr_restore_inspection_at_path(&path).unwrap(),
            released
        );
        assert_v2_at_path(&path);
    }

    #[test]
    fn modelled_old_tool_preservation_requires_fresh_mark_for_held_and_released() {
        for released in [false, true] {
            let directory = tempfile::tempdir().unwrap();
            let path = directory.path().join("old-replacement.db");
            drop(fixture(Some(&path)));
            let original = Backend::mark_dcr_copy_at_path(&path, &isolated()).unwrap();
            if released {
                Backend::release_dcr_restore_at_path(
                    &path,
                    original.hold_id.unwrap(),
                    &attestation(),
                )
                .unwrap();
            }
            let before = Backend::dcr_restore_inspection_at_path(&path).unwrap();
            let bytes = record_at_path(&path);
            // Model the relevant older-tool preservation behavior; no older
            // binary was run. A v1-only marker/record parser rejects v2, and
            // this model preserves local metadata while replacing content.
            // No new local marker can detect an older-tool opening or rollback.
            let tx = IdlSqliteWriteTransaction::open_existing_local_metadata(&path).unwrap();
            let conn = tx.get_conn().unwrap();
            let old_accepts_marker: bool = conn
                .query_row(
                    "SELECT version FROM db_version WHERE id='dcr_restore_hold'",
                    [],
                    |row| Ok(matches!(row.get_ref(0)?, ValueRef::Integer(1))),
                )
                .unwrap();
            assert!(!old_accepts_marker);
            assert!(serde_cbor::from_slice::<RecordV1>(&bytes.1).is_err());
            let removed = conn.execute("DELETE FROM id2entry", []).unwrap();
            assert_eq!(removed, 1);
            tx.commit().unwrap();
            assert_eq!(record_at_path(&path), bytes);
            assert_eq!(
                Backend::dcr_restore_inspection_at_path(&path).unwrap(),
                before
            );
            // The retained Released is Unheld; retained Held still has its old
            // release UUID. External isolation and an explicit v2 mark are
            // mandatory before returning either database to a v2 service.
            let marked = Backend::mark_dcr_copy_at_path(&path, &isolated()).unwrap();
            assert_eq!(marked.state, DcrRestoreInspectionState::Held);
            assert_ne!(marked.hold_id, original.hold_id);
            assert_eq!(
                marked.previous_hold_id,
                if released { None } else { original.hold_id }
            );
            assert_eq!(marked.last_recovery, None);
            assert_eq!(
                Backend::release_dcr_restore_at_path(
                    &path,
                    original.hold_id.unwrap(),
                    &attestation()
                ),
                Err(DcrRecoveryError::HoldMismatch)
            );
            assert_v2_at_path(&path);
        }
    }

    #[test]
    fn direct_restore_rotates_hold_and_backup_excludes_local_metadata() {
        let backend = fixture(None);
        assert_eq!(status(&backend), DcrRestoreStatus::Unheld);
        let output = backup(&backend);
        restore(&backend, &output);
        let DcrRestoreStatus::Held {
            hold_id: first,
            previous_hold_id: None,
            ..
        } = status(&backend)
        else {
            panic!("successful restore must hold");
        };
        // Logical backup is byte-identical after a replacement: its content does
        // not include either the local marker or the hold record.
        assert_eq!(backup(&backend), output);
        restore(&backend, &output);
        let DcrRestoreStatus::Held {
            hold_id: second,
            previous_hold_id: Some(previous),
            ..
        } = status(&backend)
        else {
            panic!("second restore must retain immediate predecessor");
        };
        assert_ne!(first, second);
        assert_eq!(previous, first);
        // A backup from a held database also holds a fresh destination using a
        // fresh local identifier, without copying the source's veto metadata.
        let destination = fixture(None);
        restore(&destination, &backup(&backend));
        let DcrRestoreStatus::Held {
            hold_id,
            previous_hold_id: None,
            ..
        } = status(&destination)
        else {
            panic!("fresh logical restore must hold locally");
        };
        assert_ne!(hold_id, second);
        // Only synthetic tests can explicitly discard the local veto.
        let mut tx = destination.write().unwrap();
        tx.reset_dcr_restore_hold_for_synthetic_fixture().unwrap();
        tx.commit().unwrap();
        assert_eq!(status(&destination), DcrRestoreStatus::Unheld);
        let mut tx = destination.write().unwrap();
        tx.invalidate_dcr_restore_hold_for_synthetic_fixture()
            .unwrap();
        tx.commit().unwrap();
        assert_eq!(status(&destination), DcrRestoreStatus::Invalid);
    }

    #[test]
    fn failed_atomic_restore_preserves_data_and_prior_status() {
        let backend = fixture(None);
        let output = backup(&backend);
        let mut invalid: DbBackup = serde_json::from_slice(&output).unwrap();
        let DbBackup::V5 { version, .. } = &mut invalid else {
            unreachable!()
        };
        *version = "not-the-current-series".to_string();
        let invalid = serde_json::to_vec(&invalid).unwrap();
        for held in [false, true] {
            if held {
                restore(&backend, &output);
            }
            let before = status(&backend);
            {
                let mut tx = backend.write().unwrap();
                assert_eq!(
                    tx.restore(invalid.as_slice(), BackupCompression::NoCompression),
                    Err(OperationError::DB0001MismatchedRestoreVersion)
                );
                // This failure occurs after deletion and tentative hold rotation.
                assert_ne!(tx.dcr_restore_status().unwrap(), before);
            }
            assert_eq!(status(&backend), before);
            assert_eq!(backup(&backend), output);
            let mut tx = backend.write().unwrap();
            assert!(tx
                .restore(&b"invalid JSON"[..], BackupCompression::NoCompression)
                .is_err());
            drop(tx);
            assert_eq!(status(&backend), before);
            assert_eq!(backup(&backend), output);
        }
    }

    #[test]
    fn restart_preserves_unheld_and_held() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("synthetic.db");
        let backend = fixture(Some(&path));
        let output = backup(&backend);
        assert_eq!(status(&backend), DcrRestoreStatus::Unheld);
        drop(backend);
        let backend = open(Some(&path));
        assert_eq!(status(&backend), DcrRestoreStatus::Unheld);
        restore(&backend, &output);
        let held = status(&backend);
        drop(backend);
        let backend = open(Some(&path));
        assert_eq!(status(&backend), held);
        assert_eq!(
            backend
                .read()
                .unwrap()
                .get_idlayer()
                .get_identry_raw(&IdList::AllIds)
                .unwrap()
                .len(),
            1
        );
    }

    #[test]
    fn invalid_metadata_is_preserved_and_does_not_block_restore() {
        let corruptions = [
            "INSERT INTO main.db_version (id, version) VALUES ('dcr_restore_hold',1)",
            "CREATE TABLE main.dcr_restore_hold (id INTEGER, record BLOB)",
            "CREATE TABLE main.DCR_RESTORE_HOLD (id INTEGER, record BLOB)",
            "CREATE TABLE main.dcr_restore_hold (id INTEGER, record BLOB); INSERT INTO main.db_version (id, version) VALUES ('dcr_restore_hold',2)",
            "CREATE TABLE main.dcr_restore_hold (id INTEGER, record BLOB); INSERT INTO main.db_version (id, version) VALUES ('dcr_restore_hold',1)",
            "CREATE TABLE main.dcr_restore_hold (id INTEGER, record BLOB); INSERT INTO main.db_version (id, version) VALUES ('dcr_restore_hold',1); INSERT INTO main.dcr_restore_hold VALUES (1,x'ffff')",
            "CREATE TABLE main.dcr_restore_hold (id INTEGER, record TEXT); INSERT INTO main.db_version (id, version) VALUES ('dcr_restore_hold',1); INSERT INTO main.dcr_restore_hold VALUES (1,'invalid')",
            "CREATE TABLE main.dcr_restore_hold (wrong INTEGER); INSERT INTO main.db_version (id, version) VALUES ('dcr_restore_hold',1)",
            "CREATE VIEW main.dcr_restore_hold AS SELECT 1; INSERT INTO main.db_version (id, version) VALUES ('dcr_restore_hold',1)",
            "INSERT INTO main.db_version (id, version) VALUES ('dcr_restore_hold',CAST(x'ff' AS TEXT))",
            "CREATE TABLE main.dcr_restore_hold (id INTEGER, record BLOB); INSERT INTO main.db_version (id, version) VALUES ('dcr_restore_hold',1); INSERT INTO main.dcr_restore_hold VALUES (1,CAST(x'ff' AS TEXT))",
            "CREATE TABLE main.dcr_restore_hold (id INTEGER, record BLOB); INSERT INTO main.db_version (id, version) VALUES ('dcr_restore_hold',1); INSERT INTO main.dcr_restore_hold VALUES (CAST(x'ff' AS TEXT),x'ffff')",
        ];
        for corruption in corruptions {
            let directory = tempfile::tempdir().unwrap();
            let path = directory.path().join("malformed.db");
            let backend = fixture(Some(&path));
            let output = backup(&backend);
            let tx = backend.write().unwrap();
            tx.idlayer
                .db
                .get_conn()
                .unwrap()
                .execute_batch(corruption)
                .unwrap();
            tx.commit().unwrap();
            assert_eq!(status(&backend), DcrRestoreStatus::Invalid);
            // Preserve raw storage classes and bytes without converting SQLite
            // TEXT into Rust strings: TEXT itself can contain invalid UTF-8.
            fn raw_cell(
                row: &rusqlite::Row<'_>,
                index: usize,
            ) -> rusqlite::Result<(&'static str, Vec<u8>)> {
                Ok(match row.get_ref(index)? {
                    ValueRef::Null => ("null", Vec::new()),
                    ValueRef::Integer(value) => ("integer", value.to_be_bytes().to_vec()),
                    ValueRef::Real(value) => ("real", value.to_bits().to_be_bytes().to_vec()),
                    ValueRef::Text(bytes) => ("text", bytes.to_vec()),
                    ValueRef::Blob(bytes) => ("blob", bytes.to_vec()),
                })
            }
            let evidence = |backend: &Backend| {
                let tx = backend.write().unwrap();
                let conn = tx.idlayer.db.get_conn().unwrap();
                let marker = conn
                    .query_row(
                        "SELECT version FROM main.db_version WHERE id='dcr_restore_hold'",
                        [],
                        |row| raw_cell(row, 0),
                    )
                    .optional()
                    .unwrap();
                let mut evidence = conn
                    .prepare(
                        "SELECT type,sql FROM main.sqlite_master WHERE name='dcr_restore_hold' COLLATE NOCASE",
                    )
                    .unwrap();
                let objects: Vec<(String, String)> = evidence
                    .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
                    .unwrap()
                    .map(Result::unwrap)
                    .collect();
                let rows = if objects.first().is_some_and(|(kind, _)| kind == "table") {
                    let mut statement =
                        conn.prepare("SELECT * FROM main.dcr_restore_hold").unwrap();
                    let columns = statement.column_count();
                    statement
                        .query_map([], |row| {
                            (0..columns)
                                .map(|i| raw_cell(row, i))
                                .collect::<rusqlite::Result<Vec<_>>>()
                        })
                        .unwrap()
                        .map(Result::unwrap)
                        .collect::<Vec<_>>()
                } else {
                    Vec::new()
                };
                (marker, objects, rows)
            };
            let before = evidence(&backend);
            assert_eq!(
                Backend::dcr_restore_inspection_at_path(&path).unwrap(),
                DcrRestoreInspection::empty(DcrRestoreInspectionState::Invalid)
            );
            assert_eq!(
                Backend::mark_dcr_copy_at_path(&path, &isolated()),
                Err(DcrRecoveryError::InvalidMetadata)
            );
            assert_eq!(
                Backend::release_dcr_restore_at_path(&path, Uuid::new_v4(), &attestation()),
                Err(DcrRecoveryError::InvalidMetadata)
            );
            assert_eq!(evidence(&backend), before);
            let mut tx = backend.write().unwrap();
            assert_eq!(
                tx.reset_dcr_restore_hold_for_synthetic_fixture(),
                Err(OperationError::InvalidState)
            );
            drop(tx);
            restore(&backend, &output);
            assert_eq!(status(&backend), DcrRestoreStatus::Invalid);
            assert_eq!(evidence(&backend), before);
            assert_eq!(backup(&backend), output);
        }
    }

    #[qs_pair_test]
    async fn full_refresh_holds_fresh_join_and_both_refresh_modes(
        server_a: &QueryServer,
        server_b: &QueryServer,
    ) {
        let mut supplier = server_a.read().await.unwrap();
        assert_eq!(
            supplier.dcr_restore_status().unwrap(),
            DcrRestoreStatus::Unheld
        );
        let mut previous = None;
        for backup_refresh in [false, false, true] {
            let context = supplier.supplier_provide_refresh().unwrap();
            let mut consumer = server_b.write(duration_from_epoch_now()).await.unwrap();
            if backup_refresh {
                consumer.consumer_apply_backup_refresh(context).unwrap();
            } else {
                consumer.consumer_apply_refresh(context).unwrap();
            }
            let DcrRestoreStatus::Held {
                hold_id,
                previous_hold_id,
                ..
            } = consumer.dcr_restore_status().unwrap()
            else {
                panic!("all full replacements must hold, including first join");
            };
            assert_eq!(previous_hold_id, previous);
            assert_ne!(Some(hold_id), previous);
            previous = Some(hold_id);
            consumer.commit().unwrap();
            assert!(
                matches!(server_b.read().await.unwrap().dcr_restore_status().unwrap(), DcrRestoreStatus::Held { hold_id: id, .. } if id == hold_id)
            );
        }
        // The supplier's local status was not imported, nor modified by supplying.
        assert_eq!(
            supplier.dcr_restore_status().unwrap(),
            DcrRestoreStatus::Unheld
        );

        // The receiver's local hold also never enters the replicated refresh
        // payload: compare supplying before and after a local-only rotation.
        drop(supplier);
        let before = server_b
            .read()
            .await
            .unwrap()
            .supplier_provide_refresh()
            .unwrap();
        let mut tx = server_b.write(duration_from_epoch_now()).await.unwrap();
        tx.get_be_txn().hold_dcr_for_content_replacement().unwrap();
        tx.commit().unwrap();
        let after = server_b
            .read()
            .await
            .unwrap()
            .supplier_provide_refresh()
            .unwrap();
        assert_eq!(before, after);
    }

    #[qs_pair_test]
    async fn failed_full_refresh_rolls_back_hold_and_entries(
        server_a: &QueryServer,
        server_b: &QueryServer,
    ) {
        use crate::repl::proto::ReplRefreshContext;
        let mut supplier = server_a.read().await.unwrap();
        for held in [false, true] {
            if held {
                let mut tx = server_b.write(duration_from_epoch_now()).await.unwrap();
                tx.consumer_apply_refresh(supplier.supplier_provide_refresh().unwrap())
                    .unwrap();
                tx.commit().unwrap();
            }
            let mut read = server_b.read().await.unwrap();
            let prior = read.dcr_restore_status().unwrap();
            let entries = read
                .internal_search(filter_all!(f_pres(Attribute::Class)))
                .unwrap();
            drop(read);
            let mut context =
                serde_json::to_value(supplier.supplier_provide_refresh().unwrap()).unwrap();
            let data = context
                .as_object_mut()
                .unwrap()
                .values_mut()
                .next()
                .unwrap();
            // A valid envelope with the metadata removed reaches destructive
            // replacement, then cannot reload domain info.
            *data.get_mut("meta_entries").unwrap() = serde_json::json!([]);
            let context: ReplRefreshContext = serde_json::from_value(context).unwrap();
            let mut tx = server_b.write(duration_from_epoch_now()).await.unwrap();
            assert!(tx.consumer_apply_refresh(context).is_err());
            assert_ne!(tx.dcr_restore_status().unwrap(), prior);
            drop(tx);
            let mut read = server_b.read().await.unwrap();
            assert_eq!(read.dcr_restore_status().unwrap(), prior);
            assert_eq!(
                read.internal_search(filter_all!(f_pres(Attribute::Class)))
                    .unwrap(),
                entries
            );
        }
    }
}
