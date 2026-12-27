//! This host's own record of the destinations that it may write to.
//!
//! It is a file beside the database, so it is never replicated or part of a backup. A database that
//! was copied to another host has a matching designation, but no matching record.
//!
//! A copy of the whole host has both. Clear its record before it can reach a provider.

use kanidmd_lib::{idm::scim_outbound::storage::Designation, prelude::Uuid};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File, OpenOptions},
    io::{ErrorKind, Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, PoisonError},
};

const VERSION: u8 = 1;

/// Why the record can't be used. The host then isn't active for any destination.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ActivationError {
    Io(ErrorKind),
    Invalid,
    /// The generation was in a database that this host restored. It needs a new designation.
    Retired,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Record {
    version: u8,
    active: BTreeMap<Uuid, Designation>,
    /// A restored database may contain designations that aren't in `retired` yet.
    restored: bool,
    /// Generations that must never be activated on this host again.
    retired: BTreeSet<Uuid>,
}

impl Record {
    fn retirement_history(mut self) -> BTreeSet<Uuid> {
        // The local record can be newer than the restored database. Its active generations
        // must not become eligible again if their designations arrive after startup.
        self.retired.extend(
            self.active
                .values()
                .map(|designation| designation.generation),
        );
        self.retired
    }
}

#[derive(Clone)]
pub struct ActivationStore {
    path: PathBuf,
    /// Changes read the file, then replace it.
    lock: Arc<Mutex<()>>,
}

impl ActivationStore {
    pub fn for_database(database: &Path) -> Self {
        let mut path = database.as_os_str().to_owned();
        path.push(".scim-outbound.json");
        ActivationStore {
            path: path.into(),
            lock: Arc::default(),
        }
    }

    fn load(&self) -> Result<Record, ActivationError> {
        let saved = match fs::read(&self.path) {
            Ok(saved) => saved,
            Err(err) if err.kind() == ErrorKind::NotFound => {
                return Ok(Record {
                    version: VERSION,
                    ..Record::default()
                })
            }
            Err(err) => return Err(ActivationError::Io(err.kind())),
        };
        serde_json::from_slice(&saved)
            .ok()
            .filter(|record: &Record| record.version == VERSION)
            .ok_or(ActivationError::Invalid)
    }

    /// Replace the file, so that a crash leaves either the old record or the new one.
    fn save(&self, record: &Record) -> Result<(), ActivationError> {
        let mut temporary = self.path.clone().into_os_string();
        temporary.push(".tmp");
        let saved = serde_json::to_vec(record).map_err(|_| ActivationError::Invalid)?;
        let mut options = OpenOptions::new();
        options.write(true).create(true).truncate(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        options
            .open(&temporary)
            .and_then(|mut file| {
                file.write_all(&saved)?;
                file.sync_all()
            })
            .and_then(|()| fs::rename(&temporary, &self.path))
            .and_then(|()| match self.path.parent() {
                // Otherwise a power failure could bring the old record back.
                Some(parent) if cfg!(unix) && !parent.as_os_str().is_empty() => {
                    File::open(parent)?.sync_all()
                }
                _ => Ok(()),
            })
            .map_err(|err| ActivationError::Io(err.kind()))
    }

    fn change(
        &self,
        change: impl FnOnce(&mut Record) -> Result<(), ActivationError>,
    ) -> Result<(), ActivationError> {
        let _guard = self.lock.lock().unwrap_or_else(PoisonError::into_inner);
        let mut record = self.load()?;
        change(&mut record)?;
        self.save(&record)
    }

    /// The designation that this host was activated for. This always reads the file, because
    /// another process can invalidate it.
    pub fn get(&self, destination: Uuid) -> Result<Option<Designation>, ActivationError> {
        let record = self.load()?;
        if record.restored {
            return Ok(None);
        }
        Ok(record.active.get(&destination).copied())
    }

    /// The caller must check that the designation is committed and names this server.
    pub(super) fn activate(
        &self,
        destination: Uuid,
        designation: Designation,
    ) -> Result<(), ActivationError> {
        self.change(|record| {
            if record.restored || record.retired.contains(&designation.generation) {
                return Err(ActivationError::Retired);
            }
            record.active.insert(destination, designation);
            Ok(())
        })
    }

    /// A fresh activation could have replaced the old one after the drain committed.
    pub(super) fn drain(&self, destination: Uuid, old: Designation) -> Result<(), ActivationError> {
        self.change(|record| {
            record.retired.insert(old.generation);
            if record.active.get(&destination) == Some(&old) {
                record.active.remove(&destination);
            }
            Ok(())
        })
    }

    pub fn deactivate(&self, destination: Uuid) -> Result<(), ActivationError> {
        self.change(|record| {
            record.active.remove(&destination);
            Ok(())
        })
    }

    /// Deactivate every destination, because this server is about to get a new identity.
    pub fn invalidate(&self) -> Result<(), ActivationError> {
        let _guard = self.lock.lock().unwrap_or_else(PoisonError::into_inner);
        if !fs::exists(&self.path).map_err(|err| ActivationError::Io(err.kind()))? {
            return Ok(());
        }
        // Nothing can be kept from a damaged record, so treat it like a restore.
        let mut record = self.load().unwrap_or(Record {
            version: VERSION,
            restored: true,
            ..Record::default()
        });
        record.active.clear();
        self.save(&record)
    }

    /// Deactivate every destination before a database restore. A host without a record was never
    /// active, so it doesn't get one. If the backup has destinations, also call
    /// [`Self::mark_restored`].
    pub fn invalidate_for_restore(&self) -> Result<(), ActivationError> {
        if fs::exists(&self.path).map_err(|err| ActivationError::Io(err.kind()))? {
            self.mark_restored()
        } else {
            Ok(())
        }
    }

    /// Prepare a stopped, isolated host copy before opening the database. The caller must
    /// hold the daemon's exclusive database lock. A matching local activation would otherwise
    /// survive first boot. Never discard the history of retired generations on a read error.
    pub fn mark_host_copy_restored(database: &Path) -> Result<(), ActivationError> {
        let io = |err: std::io::Error| ActivationError::Io(err.kind());
        if !fs::symlink_metadata(database).map_err(io)?.is_file() {
            return Err(ActivationError::Invalid);
        }
        // Check the configured path without starting SQLite or changing the copied database.
        let mut header = [0; 16];
        File::open(database)
            .and_then(|mut file| file.read_exact(&mut header))
            .map_err(io)?;
        if &header != b"SQLite format 3\0" {
            return Err(ActivationError::Invalid);
        }

        let store = Self::for_database(database);
        let _guard = store.lock.lock().unwrap_or_else(PoisonError::into_inner);
        let retired = store.load()?.retirement_history();
        store.save_restored(retired.clone())?;
        let saved = store.load()?;
        if !saved.restored || !saved.active.is_empty() || saved.retired != retired {
            return Err(ActivationError::Invalid);
        }
        Ok(())
    }

    /// Deactivate every destination, and require that the designations in the database are retired.
    /// A restored database keeps its server's identity. This therefore applies to a new host too,
    /// because the original one may still be active.
    pub fn mark_restored(&self) -> Result<(), ActivationError> {
        let _guard = self.lock.lock().unwrap_or_else(PoisonError::into_inner);
        let retired = self.load()?.retirement_history();
        self.save_restored(retired)
    }

    fn save_restored(&self, retired: BTreeSet<Uuid>) -> Result<(), ActivationError> {
        self.save(&Record {
            version: VERSION,
            active: BTreeMap::new(),
            restored: true,
            retired,
        })
    }

    pub(super) fn is_restored(&self) -> Result<bool, ActivationError> {
        self.load().map(|record| record.restored)
    }

    /// Finish a restore, by retiring every generation that the database contains.
    pub(super) fn retire(
        &self,
        generations: impl IntoIterator<Item = Uuid>,
    ) -> Result<(), ActivationError> {
        self.change(|record| {
            record.retired.extend(generations);
            record.restored = false;
            Ok(())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn designation() -> Designation {
        Designation {
            replica: Uuid::new_v4(),
            generation: Uuid::new_v4(),
        }
    }

    #[test]
    fn activation_survives_a_restart_but_not_invalidation() {
        let dir = tempfile::tempdir().unwrap();
        let database = dir.path().join("kanidm.db");
        let store = ActivationStore::for_database(&database);
        let (first, second) = (Uuid::new_v4(), Uuid::new_v4());
        let current = designation();

        // An inactive host never gets a file.
        assert_eq!(store.get(first), Ok(None));
        store.invalidate().unwrap();
        store.invalidate_for_restore().unwrap();
        assert!(fs::read_dir(dir.path()).unwrap().next().is_none());

        store.activate(first, current).unwrap();
        store.activate(second, designation()).unwrap();
        let restarted = ActivationStore::for_database(&database);
        assert_eq!(restarted.get(first), Ok(Some(current)));
        restarted.deactivate(second).unwrap();
        assert_eq!(store.get(second), Ok(None));
        assert_eq!(store.get(first), Ok(Some(current)));

        store.invalidate().unwrap();
        assert_eq!(restarted.get(first), Ok(None));
    }

    #[test]
    fn drain_never_removes_a_new_activation() {
        let dir = tempfile::tempdir().unwrap();
        let store = ActivationStore::for_database(&dir.path().join("kanidm.db"));
        let (destination, old, new) = (Uuid::new_v4(), designation(), designation());
        store.activate(destination, new).unwrap();
        store.drain(destination, old).unwrap();
        assert_eq!(
            store.activate(destination, old),
            Err(ActivationError::Retired)
        );
        assert_eq!(store.get(destination), Ok(Some(new)));
    }

    #[test]
    fn restored_generations_are_never_activated_again() {
        let dir = tempfile::tempdir().unwrap();
        let store = ActivationStore::for_database(&dir.path().join("kanidm.db"));
        let (destination, old, new) = (Uuid::new_v4(), designation(), designation());
        store.activate(destination, old).unwrap();

        store.invalidate_for_restore().unwrap();
        assert_eq!(store.get(destination), Ok(None));
        // Until the restored generations are known, nothing can be activated.
        for designation in [old, new] {
            assert_eq!(
                store.activate(destination, designation),
                Err(ActivationError::Retired)
            );
        }
        store.retire([old.generation]).unwrap();
        assert_eq!(
            store.activate(destination, old),
            Err(ActivationError::Retired)
        );
        store.activate(destination, new).unwrap();
        assert_eq!(store.get(destination), Ok(Some(new)));

        // A second restore still remembers the first one.
        store.invalidate_for_restore().unwrap();
        store.retire([]).unwrap();
        assert_eq!(
            store.activate(destination, old),
            Err(ActivationError::Retired)
        );
    }

    /// The backup of an active host, restored on one that never had a record.
    #[test]
    fn new_host_retires_the_generations_of_a_backup() {
        let dir = tempfile::tempdir().unwrap();
        let store = ActivationStore::for_database(&dir.path().join("kanidm.db"));
        let (destination, old) = (Uuid::new_v4(), designation());
        store.invalidate_for_restore().unwrap();
        store.mark_restored().unwrap();
        assert_eq!(store.is_restored(), Ok(true));
        store.retire([old.generation]).unwrap();
        assert_eq!(
            store.activate(destination, old),
            Err(ActivationError::Retired)
        );
        assert_eq!(store.get(destination), Ok(None));
    }

    #[test]
    fn damaged_record_fails_closed() {
        let dir = tempfile::tempdir().unwrap();
        let store = ActivationStore::for_database(&dir.path().join("kanidm.db"));
        let destination = Uuid::new_v4();
        for damaged in [
            "",
            "{}",
            r#"{"version":2,"active":{},"restored":false,"retired":[]}"#,
        ] {
            fs::write(&store.path, damaged).unwrap();
            assert_eq!(store.get(destination), Err(ActivationError::Invalid));
            assert_eq!(
                store.activate(destination, designation()),
                Err(ActivationError::Invalid)
            );
        }
        store.invalidate().unwrap();
        assert_eq!(store.get(destination), Ok(None));
        assert_eq!(
            store.activate(destination, designation()),
            Err(ActivationError::Retired)
        );
    }

    #[test]
    fn restore_never_discards_unreadable_history() {
        let dir = tempfile::tempdir().unwrap();
        let store = ActivationStore::for_database(&dir.path().join("kanidm.db"));
        for damaged in [
            "",
            "{}",
            r#"{"version":2,"active":{},"restored":false,"retired":[]}"#,
        ] {
            fs::write(&store.path, damaged).unwrap();
            assert_eq!(store.mark_restored(), Err(ActivationError::Invalid));
            assert_eq!(fs::read_to_string(&store.path).unwrap(), damaged);
        }
        fs::remove_file(&store.path).unwrap();
        fs::create_dir(&store.path).unwrap();
        assert!(matches!(store.mark_restored(), Err(ActivationError::Io(_))));
        assert!(store.path.is_dir());
    }
}
