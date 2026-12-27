//! Moves a destination from one server to another without creating anyone twice.
//!
//! **Planned.** Drain the old writer. Once that has replicated, designate and activate the new one.
//! The new one then has every record of the old one, including its uncertain requests.
//!
//! **Unplanned.** Isolate the old writer, then designate and activate the new one. It suspends and
//! updates the Users that it has links to, but creates nobody. A lookup can't show what the old
//! writer sent, because the provider may still apply that. An operator has to make sure that this
//! is no longer possible, and then accept the Users that nothing links to.
//!
//! The same applies after a restore, because the backup can predate what was sent.

use super::*;
use base64::Engine;
use crypto_glue::{s256::Sha256, traits::Digest};
use kanidm_proto::scim_outbound::RecoveryReview as ManagedRecoveryReview;
use kanidmd_lib::prelude::QueryServerTransaction;
use kanidmd_lib::server::scim_outbound::Unresolved;

/// What an operator has to accept before the writer may create Users again.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RecoveryReview {
    pub generation: Uuid,
    /// The configuration that this applies to.
    pub revision: Uuid,
    /// These Users stay as they are, and their assignments stay on hold. Those who don't qualify,
    /// or that nobody can be found for, may be overdue for suspension at the provider.
    pub unresolved: BTreeSet<Unresolved>,
}

impl Writer {
    /// Let a new designation create Users if the records prove that nothing is missing.
    pub(super) async fn begin(&self, destination: Uuid, purpose: Purpose) -> Result<(), Stopped> {
        let mut tx = self.server.read().await?;
        let snapshot = Snapshot::read(&mut tx, destination)?;
        drop(tx);
        if snapshot.handover() != Handover::Proven {
            return Ok(());
        }
        let mut tx = self.write().await?;
        let mut snapshot = Snapshot::read(&mut tx, destination)?;
        let replica = tx.scim_outbound_replica();
        let designation = self.authorise(replica, &snapshot.config, &snapshot.health, purpose)?;
        if snapshot.handover() == Handover::Proven {
            snapshot.health.begin(designation.generation);
            snapshot.health.save(&mut tx, destination)?;
            tx.commit()?;
        }
        Ok(())
    }

    /// Stop this designation for good, so that another server can take over. This waits for a
    /// request in flight.
    ///
    /// The caller must check the operator's authority over the destination and audit this. Another
    /// server can only rely on this once it has replicated there.
    #[cfg(test)]
    pub async fn drain(&self, destination: Uuid) -> Result<(), Stopped> {
        let _pass = self.lock(destination).await;
        self.drain_locked(destination, self.write().await?)
    }

    pub(super) fn drain_locked(
        &self,
        destination: Uuid,
        mut tx: QueryServerWriteTransaction,
    ) -> Result<(), Stopped> {
        let mut snapshot = Snapshot::read(&mut tx, destination)?;
        let designation = self.designation(tx.scim_outbound_replica(), &snapshot.config)?;
        match snapshot.handover() {
            Handover::Ready | Handover::Proven => {
                snapshot.health.begin(designation.generation);
                snapshot.health.drained = true;
                snapshot.health.save(&mut tx, destination)?;
                tx.commit()?;
            }
            Handover::Drained => {}
            Handover::Required => return Err(Stopped::RecoveryRequired),
        }
        // The record above already prevents any request, so this order can't lose it.
        self.activation.drain(destination, designation)?;
        info!(%destination, generation = %designation.generation, "Drained outbound SCIM");
        Ok(())
    }

    /// Compare the provider with the records. Returns nothing if no recovery is needed.
    #[cfg(test)]
    pub async fn review_recovery(
        &self,
        destination: Uuid,
    ) -> Result<Option<RecoveryReview>, Stopped> {
        let _pass = self.lock(destination).await;
        let session = self.open(destination, Purpose::Reconcile).await?;
        self.review(&session).await
    }

    #[cfg(test)]
    async fn review(&self, session: &Session) -> Result<Option<RecoveryReview>, Stopped> {
        drop(self.check(session).await?);
        let lookup = session
            .client
            .lookup_checked(Query::All, || async { self.check(session).await.map(drop) })
            .await?;
        if let Err(error) = &lookup.users {
            check_read(error)?;
        }
        // An incomplete inventory can't show what is missing.
        let inventory = evidence::users(&session.policy, &lookup).ok_or(Stopped::Unavailable)?;
        let mut tx = self.check(session).await?;
        let snapshot = Snapshot::read(&mut tx, session.destination)?;
        let designation = snapshot.config.designation.ok_or(Stopped::NotDesignated)?;
        if snapshot.handover() != Handover::Required {
            return Ok(None);
        }
        Ok(Some(RecoveryReview {
            generation: designation.generation,
            revision: snapshot.config.revision,
            unresolved: snapshot.identify(&mut tx, snapshot.read_at, &inventory)?,
        }))
    }

    /// Read a complete inventory under the original caller's current authority. No transaction
    /// survives network I/O, and every page repeats the session/permission checks.
    pub(super) async fn review_managed(
        &self,
        session: &Session,
    ) -> Result<(Option<ManagedRecoveryReview>, Vec<User>), Stopped> {
        drop(self.check(session).await?);
        let lookup = session
            .client
            .lookup_checked(Query::All, || async { self.check(session).await.map(drop) })
            .await?;
        if let Err(error) = &lookup.users {
            check_read(error)?;
        }
        let mut inventory =
            evidence::users(&session.policy, &lookup).ok_or(Stopped::Unavailable)?;
        inventory.sort_by(|a, b| a.id.cmp(&b.id));
        let mut tx = self.check(session).await?;
        let snapshot = Snapshot::read(&mut tx, session.destination)?;
        let review = self.managed_review(&mut tx, &snapshot, &inventory)?;
        Ok((review, inventory))
    }

    /// Recompute this in the final write transaction as well: changes to membership, removal
    /// evidence or assignment history must not be accepted by an earlier provider review.
    pub(super) fn managed_review<'a>(
        &self,
        tx: &mut impl QueryServerTransaction<'a>,
        snapshot: &Snapshot,
        inventory: &[User],
    ) -> Result<Option<ManagedRecoveryReview>, Stopped> {
        if snapshot.handover() != Handover::Required {
            return Ok(None);
        }
        let designation = snapshot.config.designation.ok_or(Stopped::NotDesignated)?;
        let unresolved = snapshot.identify(tx, snapshot.read_at, inventory)?;
        let resources: Vec<_> = unresolved
            .iter()
            .map(|resource| {
                (
                    &resource.provider_id,
                    resource.external_id,
                    resource.active,
                    resource.assignment,
                    resource.qualifies,
                )
            })
            .collect();
        let qualifications = snapshot.evaluate(snapshot.read_at, &BTreeMap::new(), None, |all| {
            all.into_iter()
                .map(|(id, value)| {
                    (
                        id,
                        (
                            value.eligibility,
                            value.paths,
                            value.action,
                            value.issues,
                            value.warnings,
                        ),
                    )
                })
                .collect::<BTreeMap<_, _>>()
        });
        let encoded = serde_json::to_vec(&(
            "scim-recovery-v1",
            snapshot.config.id,
            snapshot.config.revision,
            designation.generation,
            inventory,
            &snapshot.assignments,
            resources,
            qualifications,
        ))
        .map_err(|_| OperationError::InvalidState)?;
        let evidence =
            base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(Sha256::digest(&encoded));
        Ok(Some(ManagedRecoveryReview {
            destination: snapshot.config.id,
            revision: snapshot.config.revision,
            generation: designation.generation,
            evidence,
            unresolved: unresolved.len(),
        }))
    }

    /// Permit the writer to create Users again.
    ///
    /// The caller must check the operator's authority over the destination and audit this. The
    /// operator must first make sure that the previous writer is isolated, and that the provider
    /// can no longer apply its requests. Nothing here can find that out. Only then does the
    /// inventory, which this reads again, show everything that the previous writer created.
    #[cfg(test)]
    pub async fn finish_recovery(
        &self,
        destination: Uuid,
        accepted: &RecoveryReview,
    ) -> Result<(), Stopped> {
        let _pass = self.lock(destination).await;
        let session = self.open(destination, Purpose::Reconcile).await?;
        if self.review(&session).await?.as_ref() != Some(accepted) {
            return Err(Stopped::Changed);
        }
        let mut tx = self.write().await?;
        let mut snapshot = Snapshot::read(&mut tx, destination)?;
        let replica = tx.scim_outbound_replica();
        self.check_config(&session, replica, &snapshot.config, &snapshot.health)?;
        snapshot.health.begin(accepted.generation);
        snapshot.health.save(&mut tx, destination)?;
        tx.commit()?;
        let unresolved = accepted.unresolved.len();
        info!(%destination, generation = %accepted.generation, unresolved, "Finished the recovery of outbound SCIM");
        self.server.scim_outbound_wake().notify_one();
        Ok(())
    }
}
