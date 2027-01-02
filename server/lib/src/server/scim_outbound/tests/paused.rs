//! Local suspension evidence while provider dispatch is stopped.
use super::*;
use crate::constants::RECYCLEBIN_MAX_AGE;
use kanidm_proto::backup::BackupCompression;

#[derive(Clone, Copy, Debug)]
enum Dispatch {
    Paused,
    Disabled,
    Outage,
}

impl Dispatch {
    async fn stop(self, lab: &Lab) {
        let mut tx = write(&lab.server).await;
        match self {
            Self::Paused => change(&mut tx, Change::Paused(true)),
            Self::Disabled => change(&mut tx, Change::Credential(None)),
            Self::Outage => return lab.proxy.fence(true),
        };
        tx.commit().unwrap();
    }

    async fn pass(self, lab: &Lab) {
        match self {
            Self::Paused => assert_silent(lab, Stopped::Paused).await,
            Self::Disabled => assert_silent(lab, Stopped::Disabled).await,
            Self::Outage => {
                let report = lab.writer.reconcile(DEST).await;
                assert_eq!(report.stopped, Some(Stopped::Unreachable));
            }
        }
    }

    async fn resume(self, lab: &Lab) {
        let mut tx = write(&lab.server).await;
        match self {
            Self::Paused => change(&mut tx, Change::Paused(false)),
            Self::Disabled => change(
                &mut tx,
                Change::Credential(Some(lab.proxy.credential().expose().to_owned())),
            ),
            Self::Outage => return lab.proxy.fence(false),
        };
        tx.commit().unwrap();
        if matches!(self, Self::Disabled) {
            enable_if_disabled(&lab.server, &lab.writer, DEST).await;
        }
    }
}

async fn assert_pending(lab: &Lab, id: Uuid, original: &Assignment) -> Assignment {
    let row = lab.row(id).await.unwrap();
    assert!(row.pending_suspension() && row.confirmed_removal());
    assert!(row.suspension_due_at.is_some());
    assert_eq!(row.confirmed, original.confirmed);
    assert_eq!(row.attempts, original.attempts);
    row
}

async fn assert_reported_suspensions(lab: &Lab, actor: &Identity, expected: &[Uuid]) {
    let status = lab.status(actor).await;
    assert_eq!(status.pending_suspensions, expected.len());
    assert_eq!(
        status.health.suspension_due_since.is_some(),
        !expected.is_empty()
    );
    let mut tx = lab.server.read().await.unwrap();
    let Reply::Details(Some(details)) = admin::query(
        &mut tx,
        actor,
        DEST,
        Query::Details,
        duration_from_epoch_now(),
    )
    .unwrap() else {
        panic!("Expected visible assignment details");
    };
    let listed: BTreeSet<_> = details
        .pending_suspensions
        .unwrap()
        .iter()
        .map(|row| row.assignment)
        .collect();
    assert_eq!(listed, expected.iter().copied().collect());
    assert_eq!(details.outstanding.unwrap().len(), 2);
}

async fn requalification(server: &QueryServer, dispatch: Dispatch) {
    let lab = Lab::start(server, Behaviour::default()).await;
    let actor = lab.operator().await;
    lab.pass().await;
    let staff = lab.row(STAFF_ID).await.unwrap();
    let consulting = lab.row(CONSULTING_ID).await.unwrap();
    // Staff is still active. Consulting was independently suspended at the provider.
    lab.fixture.hold(consulting.link().unwrap().provider_id);

    dispatch.stop(&lab).await;
    lab.leave_staff().await;
    lab.modify(CONTRACTORS, m_purge(Attribute::Member)).await;
    dispatch.pass(&lab).await;
    for (id, original) in [(STAFF_ID, &staff), (CONSULTING_ID, &consulting)] {
        assert_pending(&lab, id, original).await;
    }
    assert_reported_suspensions(&lab, &actor, &[STAFF_ID, CONSULTING_ID]).await;
    for group in [STAFF_GROUP, CONTRACTORS] {
        lab.modify(group, m_pres(Attribute::Member, &Value::ReferN(SAM)))
            .await;
    }
    dispatch.pass(&lab).await;
    for id in [STAFF_ID, CONSULTING_ID] {
        let row = lab.row(id).await.unwrap();
        assert!(row.pending_suspension());
        assert!(!row.confirmed_removal());
        assert_eq!(row.suspension_due_at, None);
    }
    assert_reported_suspensions(&lab, &actor, &[]).await;
    dispatch.resume(&lab).await;
    let report = lab.pass().await;
    assert_eq!(report[&STAFF_ID], Status::Settled);
    assert_eq!(
        report[&CONSULTING_ID],
        Status::Held(Hold::PendingReinstatement)
    );
    for (id, original, active) in [(STAFF_ID, staff, true), (CONSULTING_ID, consulting, false)] {
        let row = lab.row(id).await.unwrap();
        assert!(!row.confirmed_removal());
        assert_eq!(row.suspension_due_at, None);
        assert_eq!(row.attempts, original.attempts);
        assert_eq!(row.confirmed.unwrap().active, Some(active));
    }
    assert_eq!((lab.forwarded("POST"), lab.forwarded("PATCH")), (2, 0));
}

#[qs_test]
async fn requalification_after_outage(server: &QueryServer) {
    requalification(server, Dispatch::Outage).await;
}

#[qs_test]
async fn requalification_while_paused(server: &QueryServer) {
    requalification(server, Dispatch::Paused).await;
}

#[qs_test]
async fn requalification_while_disabled(server: &QueryServer) {
    requalification(server, Dispatch::Disabled).await;
}

async fn refused_edit_after_requalification(server: &QueryServer, dispatch: Dispatch) {
    let lab = Lab::start(server, Behaviour::default()).await;
    lab.only_staff().await;
    lab.pass().await;
    lab.modify(
        SAM,
        Modify::Set(
            Attribute::DisplayName,
            ValueSetUtf8::new("Sam Changed".into()),
        ),
    )
    .await;
    lab.proxy.inject(Fault::RefuseUpdate);
    let refused = Status::Held(Hold::Refused(403));
    assert_eq!(lab.pass().await[&STAFF_ID], refused);
    let rejected = lab.row(STAFF_ID).await.unwrap();
    assert!(rejected.first_failure_at.is_some());
    assert_eq!(lab.pass().await[&STAFF_ID], refused);
    assert_eq!(lab.row(STAFF_ID).await.as_ref(), Some(&rejected));

    dispatch.stop(&lab).await;
    lab.leave_staff().await;
    dispatch.pass(&lab).await;
    lab.modify(STAFF_GROUP, m_pres(Attribute::Member, &Value::ReferN(SAM)))
        .await;
    dispatch.pass(&lab).await;
    let returned = lab.row(STAFF_ID).await.unwrap();
    assert_eq!(returned.desired, Desired::Suspended);
    assert_eq!(returned.revision, rejected.revision + 1);
    assert_eq!(returned.first_failure_at, None);
    assert!(!returned.confirmed_removal());
    assert_eq!(returned.suspension_due_at, None);
    assert_eq!(returned.attempts, rejected.attempts);

    dispatch.resume(&lab).await;
    assert_eq!(lab.pass().await[&STAFF_ID], Status::Settled);
    let edited = lab.row(STAFF_ID).await.unwrap();
    assert_eq!(edited.revision, rejected.revision + 2);
    assert!(edited.attempts.starts_with(&rejected.attempts));
    assert_eq!(edited.attempts.len(), rejected.attempts.len() + 1);
    assert!(matches!(
        &edited.attempts.last().unwrap().request,
        Request::UpdateDisplayName { display_name, .. } if display_name == "Sam Changed"
    ));
    let confirmed = edited.confirmed.unwrap();
    assert_eq!(confirmed.active, Some(true));
    assert_eq!(confirmed.display_name.as_deref(), Some("Sam Changed"));
    assert_eq!((lab.forwarded("POST"), lab.forwarded("PATCH")), (1, 1));
}

#[qs_test]
async fn refused_edit_can_retry_after_requalification_during_outage(server: &QueryServer) {
    refused_edit_after_requalification(server, Dispatch::Outage).await;
}

#[qs_test]
async fn refused_edit_can_retry_after_requalification_during_pause(server: &QueryServer) {
    refused_edit_after_requalification(server, Dispatch::Paused).await;
}

async fn delete_sam(lab: &Lab) {
    let mut tx = write(&lab.server).await;
    tx.internal_delete_uuid(SAM).unwrap();
    tx.commit().unwrap();
}

async fn tombstone_sam(lab: &Lab) {
    lab.clock
        .advance(Duration::from_secs(RECYCLEBIN_MAX_AGE + 1));
    let mut tx = write(&lab.server).await;
    assert_eq!(tx.purge_recycled().unwrap(), 1);
    tx.commit().unwrap();
}

async fn forget_sam(lab: &Lab) {
    let mut tx = write(&lab.server).await;
    assert_eq!(tx.purge_tombstones().unwrap(), 1);
    assert!(matches!(
        tx.internal_search_all_uuid(SAM),
        Err(OperationError::NoMatchingEntries)
    ));
    tx.commit().unwrap();
}

#[derive(Clone, Copy)]
enum Retention {
    Tombstone,
    Purged,
    NearlyPurgedBeforeStop,
}

async fn deletion(server: &QueryServer, dispatch: Dispatch, retention: Retention) {
    let mut lab = Lab::start(server, Behaviour::default()).await;
    lab.only_staff().await;
    if matches!(retention, Retention::Tombstone) {
        // A direct assignment blocks enablement while the person is a tombstone. Use a group
        // source here, then exercise the saved direct assignment in the cases that purge it.
        let mut tx = write(server).await;
        apply_rule(
            &mut tx,
            STAFF,
            rule([Source::Group(STAFF_GROUP)], "@example.org"),
        );
        tx.commit().unwrap();
    }
    assert_eq!(lab.pass().await[&STAFF_ID], Status::Settled);
    let original = lab.row(STAFF_ID).await.unwrap();
    let short_stop = matches!(retention, Retention::NearlyPurgedBeforeStop);
    if short_stop {
        delete_sam(&lab).await;
        tombstone_sam(&lab).await;
        // The earlier deletion had no worker pass. The stop only covers the very end of
        // tombstone retention, so evaluation must still work from a tombstone alone.
        lab.clock
            .advance(Duration::from_secs(CHANGELOG_MAX_AGE - 30));
    }
    dispatch.stop(&lab).await;
    if !short_stop {
        delete_sam(&lab).await;
    }
    assert_eq!(lab.row(STAFF_ID).await.as_ref(), Some(&original));
    dispatch.pass(&lab).await;
    let pending = assert_pending(&lab, STAFF_ID, &original).await;
    if !short_stop {
        tombstone_sam(&lab).await;
    }
    match retention {
        Retention::Tombstone => {
            let mut tx = lab.server.read().await.unwrap();
            let entry = tx.internal_search_all_uuid(SAM).unwrap();
            assert!(entry.attribute_equality(Attribute::Class, &EntryClass::Tombstone.into()));
        }
        Retention::Purged | Retention::NearlyPurgedBeforeStop => {
            let elapsed = if short_stop {
                31
            } else {
                CHANGELOG_MAX_AGE + 1
            };
            lab.clock.advance(Duration::from_secs(elapsed));
            forget_sam(&lab).await;
        }
    }

    // Reopening the writer uses the same saved activation and evidence, including after purge.
    let activation = lab.activation().get(DEST).unwrap().unwrap();
    lab.restart();
    assert_eq!(lab.activation().get(DEST), Ok(Some(activation)));
    dispatch.pass(&lab).await;
    assert_eq!(lab.row(STAFF_ID).await.as_ref(), Some(&pending));
    dispatch.resume(&lab).await;
    assert_eq!(lab.pass().await[&STAFF_ID], Status::Settled);
    let done = lab.row(STAFF_ID).await.unwrap();
    let id = original.link().unwrap().provider_id;
    assert!(
        matches!(&done.attempts[1].request, Request::Suspend { id: target, .. } if target == id)
    );
    assert!(done.is_suspended());
    assert_eq!((lab.forwarded("POST"), lab.forwarded("PATCH")), (1, 1));
}

#[qs_test]
async fn deletion_while_paused_resume_with_tombstone(server: &QueryServer) {
    deletion(server, Dispatch::Paused, Retention::Tombstone).await;
}

#[qs_test]
async fn deletion_while_disabled_resume_with_tombstone(server: &QueryServer) {
    deletion(server, Dispatch::Disabled, Retention::Tombstone).await;
}

#[qs_test]
async fn deletion_while_paused_resume_after_purge(server: &QueryServer) {
    deletion(server, Dispatch::Paused, Retention::Purged).await;
}

#[qs_test]
async fn deletion_while_disabled_resume_after_purge(server: &QueryServer) {
    deletion(server, Dispatch::Disabled, Retention::Purged).await;
}

#[qs_test]
async fn deletion_captured_in_short_pause_before_purge(server: &QueryServer) {
    deletion(server, Dispatch::Paused, Retention::NearlyPurgedBeforeStop).await;
}

#[qs_test]
async fn deletion_captured_while_briefly_disabled_before_purge(server: &QueryServer) {
    deletion(
        server,
        Dispatch::Disabled,
        Retention::NearlyPurgedBeforeStop,
    )
    .await;
}

async fn pending_grants(server: &QueryServer, dispatch: Dispatch) {
    let lab = Lab::start(server, Behaviour::default()).await;
    lab.only_staff().await;
    lab.pass().await;
    let staff = lab.row(STAFF_ID).await.unwrap();
    dispatch.stop(&lab).await;
    lab.modify(CONTRACTORS, m_pres(Attribute::Member, &Value::ReferN(SAM)))
        .await;
    lab.modify(
        SAM,
        Modify::Set(
            Attribute::DisplayName,
            ValueSetUtf8::new("Sam Changed".into()),
        ),
    )
    .await;
    dispatch.pass(&lab).await;
    assert_eq!(lab.row(STAFF_ID).await.as_ref(), Some(&staff));
    assert_eq!(lab.row(CONSULTING_ID).await, None);
    dispatch.resume(&lab).await;
    assert_eq!(lab.pass().await[&CONSULTING_ID], Status::Settled);
    assert_eq!((lab.forwarded("POST"), lab.forwarded("PATCH")), (2, 1));
}

#[qs_test]
async fn grants_and_edits_wait_while_paused(server: &QueryServer) {
    pending_grants(server, Dispatch::Paused).await;
}

#[qs_test]
async fn grants_and_edits_wait_while_disabled(server: &QueryServer) {
    pending_grants(server, Dispatch::Disabled).await;
}

#[qs_test]
async fn restore_during_pause_keeps_only_backed_up_evidence(server: &QueryServer) {
    let mut lab = Lab::start(server, Behaviour::default()).await;
    lab.pass().await;
    let staff = lab.row(STAFF_ID).await.unwrap();
    let consulting = lab.row(CONSULTING_ID).await.unwrap();
    let dispatch = Dispatch::Paused;
    dispatch.stop(&lab).await;
    lab.leave_staff().await;
    dispatch.pass(&lab).await;
    let pending_staff = assert_pending(&lab, STAFF_ID, &staff).await;
    let mut backup = Vec::new();
    lab.server
        .read()
        .await
        .unwrap()
        .get_be_txn()
        .backup(&mut backup, BackupCompression::NoCompression)
        .unwrap();

    lab.modify(CONTRACTORS, m_purge(Attribute::Member)).await;
    dispatch.pass(&lab).await;
    assert_pending(&lab, CONSULTING_ID, &consulting).await;
    let old = lab.activation().get(DEST).unwrap().unwrap();
    restore_backup(&mut lab, &backup).await;
    assert_eq!(lab.activation().get(DEST), Ok(None));
    assert_eq!(lab.row(STAFF_ID).await.as_ref(), Some(&pending_staff));
    assert_eq!(lab.row(CONSULTING_ID).await.as_ref(), Some(&consulting));
    assert_eq!(
        lab.writer.activate(DEST, old.generation).await,
        Err(Stopped::Activation(ActivationError::Retired))
    );
    // Restore cannot reproduce a post-backup observation. Once the directory change is
    // reapplied, only a freshly activated writer can record it again.
    lab.modify(CONTRACTORS, m_purge(Attribute::Member)).await;
    dispatch.pass(&lab).await;
    assert_eq!(lab.row(CONSULTING_ID).await.as_ref(), Some(&consulting));
    lab.designate_and_activate().await;
    dispatch.pass(&lab).await;
    assert_pending(&lab, CONSULTING_ID, &consulting).await;
    assert_eq!(lab.row(STAFF_ID).await.as_ref(), Some(&pending_staff));
    dispatch.resume(&lab).await;
    assert_eq!(lab.pass().await[&STAFF_ID], Status::Settled);
    assert_eq!((lab.forwarded("POST"), lab.forwarded("PATCH")), (2, 2));
}
