# Backup and Restore

With any Identity Management (IDM) software, it's important you have the capability to restore in case of a disaster -
be that physical damage or a mistake. Kanidm supports backup and restore of the database with three methods.

It is important that you only attempt to restore data with the same version of the server that the backup originated
from.

## Offline database access

Stop all processes using the database before offline work. Run initial setup and maintenance as the service user. The
daemon and offline commands hold an exclusive operating system lock on a persistent file beside the database (for
example, `kanidm.klock` for `kanidm.db`). Its presence after shutdown is normal. Never delete it to bypass contention.
Older binaries may have released the lock early, so check that the service has stopped independently.

A command run as root before a database exists can leave a root-owned lock even when it fails. Before starting under a
different service user, stop every process using the database and explicitly transfer the database and lock ownership
and permissions together. Keep the same lock inode; never delete it. Shared group metadata does not prove that a user
belongs to that group; verify the database owner's access during an operator handoff.

When changing service accounts, transfer ownership of the stopped database, its lock, any outbound SCIM activation file
and any SQLite `-wal`, `-shm` or `-journal` files together. Never delete these files to clear an error. For a host copy,
[isolate the copy before boot](developers/designs/scim_outbound.md#full-host-copy-rehearsal) to prevent a second writer
from contacting an outbound provider.

## Method 1 - Automatic Backup

Automatic backups can be generated online by a `kanidmd server` instance by including the `[online_backup]` section in
the `server.toml`. This allows you to run regular backups, defined by a cron schedule, and maintain the number of backup
versions to keep. An example is located in
[examples/server.toml](https://github.com/kanidm/kanidm/blob/master/examples/server.toml).

## Method 2 - Manual Backup

This method uses the same process as the automatic process, but is manually invoked. This can be useful for pre-upgrade
backups

To take the backup (assuming our docker environment) you first need to stop the instance:

```bash
docker stop <container name>
docker run --rm -i -t -v kanidmd:/data -v kanidmd_backups:/backup \
    kanidm/server:latest /sbin/kanidmd database backup -c /data/server.toml \
    /backup/kanidm.backup.json
docker start <container name>
```

You can then restart your instance. DO NOT modify the backup.json as it may introduce data errors into your instance.

To restore from the backup, first externally isolate the installation from DCR traffic before starting any service.
Complete the [DCR recovery procedure](#dcr-recovery-after-restore-or-a-physical-copy) before reopening DCR:

```bash
docker stop <container name>
docker run --rm -i -t -v kanidmd:/data -v kanidmd_backups:/backup \
    kanidm/server:latest /sbin/kanidmd database restore -c /data/server.toml \
    /backup/kanidm.backup.json
# Complete the isolated DCR recovery procedure below before restoring DCR traffic.
docker start <container name>
```

## Method 3 - Manual Database Copy

This is a simple backup of the data volume containing the database files. Ensure you copy the whole folder, rather than
individual files in the volume!

```bash
docker stop <container name>
# Backup your docker's volume folder
# cp -a /path/to/my/volume /path/to/my/backup-volume
docker start <container name>
```

Restoration is the reverse process where you copy the entire folder back into place. Isolate the restored copy before
starting any service. With all database processes stopped, run `database mark-scim-restored` as the database owner
and follow the [outbound SCIM copy-isolation procedure](developers/designs/scim_outbound.md#full-host-copy-rehearsal).
Also [mark the physical copy for DCR](#dcr-recovery-after-restore-or-a-physical-copy) with `database dcr-recovery mark-copy
--attest-isolated` before its first boot. These are separate containment steps; neither command replaces the other.

## DCR recovery after restore or a physical copy

Keep every restored installation and physical copy externally isolated from DCR traffic **before starting any service**.
Logical restore and full replication refresh, including a first join, create a local DCR hold. A physical copy retains
its source's metadata: stop it and declare the copy before its first boot, even when it is already Held. Run these
commands as the existing database owner with all database processes stopped. They use the persistent exclusive lock and
an existing regular database; they do not start TLS, listeners, actors or telemetry exporters. The configuration is
still parsed first: malformed TOML or typed values can fail before a recovery JSON envelope. If unrelated service
configuration cannot be parsed, select a separate minimal valid recovery configuration pointing to the same database.
These commands do not repair service configuration.

Clap syntax errors, configuration errors and existing database preflight failures may exit nonzero with empty stdout and
diagnostics on stderr. Preflight includes a missing `db_path`, owner or regular-file checks, and lock contention with a
running daemon. Automation must check the exit status before parsing stdout.

```bash
kanidmd --config-path /data/server.toml database dcr-recovery status
# Physical copies only, including copies of Held installations:
kanidmd --config-path /data/server.toml database dcr-recovery mark-copy --attest-isolated
```

`status` reports one JSON envelope containing `Unheld`, `Held` or `Invalid`. It changes no recovery metadata, although
lock or SQLite sidecar files may be touched. `Unheld` means only that this database has no local DCR veto. It does not
prove global freshness, reconciled revocations, complete replication membership or permission to enable production DCR.
Ordinary database recovery, outbound SCIM activation and profile coordination recovery remain independent.

`mark-copy` creates a fresh hold UUID and retains the immediate predecessor if the database was Held. Repeating it
rotates the UUID again; after a released receipt the predecessor is null. It preserves the server identity and keys and
does not repair or certify optional identity metadata. Never replicate a copied identity alongside its original: retire
or isolate the original, or use the existing supported replacement/full-refresh workflow. Controlled recovery
replication may run behind isolation using unique identities while DCR stays held.

Before release, reconcile the relevant surviving/operator evidence and revocations, **or** invalidate every uncertain
grant and generation. This is the operator's responsibility; the command performs neither operation and cannot certify
remote state. Stop all database processes again before running the offline command. Take the exact current `hold_id`
from `status`:

```bash
kanidmd --config-path /data/server.toml database dcr-recovery release \
  --hold-id CURRENT-HOLD-UUID --evidence-ref CASE-42 --attest-isolated \
  --resolution reconciled --attest-recovery-complete
# Use --resolution invalidated instead when uncertain grants/generations were invalidated.
```

Both attestation flags must be supplied explicitly; environment values cannot supply them. The reference is an opaque,
nonsecret incident/change reference of 1–256 printable non-space ASCII bytes. The tool never fetches it. Arguments can
appear in shell history and process listings: never pass credentials, tokens or evidence documents. The receipt's
`operator_uid` is the observed process UID (usually the service account), not proof of a person's identity; its backend
wall-clock timestamp is informational.

Release accepts only the current Held UUID, atomically records one bounded receipt in the existing local singleton, and
removes only the local veto. It does not change ordinary authorisation, containment or production activation gates. A
stale UUID returns `HoldMismatch`; repeat release returns `NotHeld`. The receipt survives reopening, but a subsequent
mark or content replacement overwrites it. This is not a history ledger, and a physical rollback can roll back receipts.

A nonzero exit or lost output is **not** proof that a mutation did not commit. Run `status` before considering another
command: compare `last_recovery.released_hold_id` for release, or use the currently observed Held UUID after marking.
Never automatically retry a mutation. There is no force, wildcard, standalone clear or Invalid override.

`Invalid` is a successful classification, without exposing malformed bytes. Mutations refuse it unchanged. Preserve the
isolated original and forensic evidence, then rebuild a **fresh**, isolated database from a trustworthy compatible
logical backup and complete reconciliation/invalidation before releasing its new hold. Restoring over the malformed
database deliberately preserves Invalid. Never delete corrupt recovery metadata to clear it. Genuine SQLite/open
failures are errors and follow normal database repair/recovery procedures.

After any older write-capable server or restore tooling has opened the database, isolate it and run this version's
`mark-copy` **before starting this version's service**, even if the older tool reported no change. Older parsers can
preserve a v2 receipt or a stale Held UUID through replacement. Only binaries with the serving veto deny Invalid;
downgrade requires DCR disabled and compatibility review. Version-1 holds remain readable without upgrading them on
inspection; every valid metadata write emits version 2.
