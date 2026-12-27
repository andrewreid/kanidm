//! Removal must survive unresolved writes and only follow the assignment's own User.
use super::*;

#[qs_test]
async fn uncertain_alias_update_does_not_block_observed_removal(server: &QueryServer) {
    let mut lab = Lab::start(server, Behaviour::default()).await;
    lab.only_staff().await;
    assert_eq!(lab.pass().await[&STAFF_ID], Status::Settled);
    let original = lab.row(STAFF_ID).await.unwrap();
    let id = original.link().unwrap().provider_id.to_owned();
    set_staff_alias(server, "staff@example.org").await;
    lab.proxy.inject(Fault::LoseUpdateResponse);
    let held = Status::Held(Hold::Issues(vec![Issue::UnmanagedAlias]));
    assert_eq!(lab.pass().await[&STAFF_ID], held);
    let uncertain = lab.row(STAFF_ID).await.unwrap();
    assert!(matches!(
        uncertain.attempts[1].request,
        Request::UpdateAliases { .. }
    ));
    assert_eq!(uncertain.attempts[1].outcome, Outcome::Uncertain);
    assert!(uncertain.managed_aliases.is_empty());

    // Repeating the alias mutation remains unsafe, including after restart.
    lab.restart();
    assert_eq!(lab.pass().await[&STAFF_ID], held);
    assert_eq!(lab.row(STAFF_ID).await.unwrap(), uncertain);
    assert_eq!(lab.forwarded("PATCH"), 1);

    // A real directory removal permits only active=false on the linked ID.
    let mut tx = write(server).await;
    tx.internal_delete_uuid(SAM).unwrap();
    tx.commit().unwrap();
    lab.restart();
    assert_eq!(lab.pass().await[&STAFF_ID], Status::Settled);
    let done = lab.row(STAFF_ID).await.unwrap();
    assert_eq!(done.link().unwrap().provider_id, id);
    assert!(done.attempts.starts_with(&uncertain.attempts));
    assert!(
        matches!(&done.attempts[2].request, Request::Suspend { id: target, .. } if target == &id)
    );
    assert_eq!(done.confirmed.as_ref().unwrap().active, Some(false));
    assert_eq!(done.completed_revision, Some(done.revision));
    assert_eq!((lab.forwarded("POST"), lab.forwarded("PATCH")), (1, 2));
    assert_eq!(lab.count(STAFF_ID), 1);
}

async fn recover_after_purge(server: &QueryServer, delayed: bool) {
    let mut lab = Lab::start(server, Behaviour::default()).await;
    lab.only_staff().await;
    if delayed {
        lab.proxy.inject(Fault::DelayRequest);
        assert_eq!(lab.pass().await[&STAFF_ID], OUTSTANDING);
    } else {
        lab.proxy.inject(Fault::StallResponse);
        tokio::select! {
            report = lab.writer.reconcile(DEST) => panic!("The pass wasn't interrupted: {report:?}"),
            () = lab.proxy.stalled() => {}
        }
        assert_eq!(lab.count(STAFF_ID), 1);
    }
    let original = lab.row(STAFF_ID).await.unwrap();
    assert!(original.link().is_none());
    let mut tx = write(server).await;
    tx.internal_delete_uuid(SAM).unwrap();
    let (snapshot, changed) =
        Snapshot::read_and_record_removals(&mut tx, DEST, duration_from_epoch_now(), None).unwrap();
    assert!(snapshot.assignments[&STAFF_ID].link().is_none());
    tx.commit().unwrap();
    purge_sam(server).await;
    lab.restart();
    if delayed {
        assert_eq!(
            lab.proxy.release_delayed().await,
            hyper::StatusCode::CREATED
        );
    }
    let created = lab.proxy.forwarded_creates();
    let id = created[0].resource_id.as_deref().unwrap();
    assert_eq!(lab.pass().await[&STAFF_ID], Status::Settled);
    assert!(changed);
    let done = lab.row(STAFF_ID).await.unwrap();
    assert_eq!(done.link().unwrap().provider_id, id);
    assert!(done.confirmed_removal());
    assert!(!done.pending_suspension());
    assert_eq!(done.confirmed.as_ref().unwrap().active, Some(false));
    assert!(done.attempts[0].recovery.is_some());
    assert_eq!(
        done.attempts[0].correlation_id,
        original.attempts[0].correlation_id
    );
    assert_eq!(done.attempts.len(), 2);
    lab.restart();
    assert_eq!(lab.pass().await[&STAFF_ID], Status::Settled);
    assert_eq!(lab.row(STAFF_ID).await.unwrap(), done);
    assert_eq!((lab.forwarded("POST"), lab.forwarded("PATCH")), (1, 1));
    assert_eq!(lab.count(STAFF_ID), 1);
}

#[qs_test]
async fn late_create_recovers_after_observed_removal_and_purge(server: &QueryServer) {
    recover_after_purge(server, true).await;
}

#[qs_test]
async fn lost_response_recovers_original_user_after_removal_and_purge(server: &QueryServer) {
    recover_after_purge(server, false).await;
}

#[qs_test]
async fn requalification_clears_unlinked_create_removal_before_recovery(server: &QueryServer) {
    let mut lab = Lab::start(server, Behaviour::default()).await;
    lab.only_staff().await;
    lab.proxy.inject(Fault::DelayRequest);
    assert_eq!(lab.pass().await[&STAFF_ID], OUTSTANDING);
    let mut tx = write(server).await;
    tx.internal_delete_uuid(SAM).unwrap();
    let (_, changed) =
        Snapshot::read_and_record_removals(&mut tx, DEST, duration_from_epoch_now(), None).unwrap();
    assert!(changed);
    tx.commit().unwrap();
    let mut tx = write(server).await;
    tx.internal_revive_uuid(SAM).unwrap();
    let (_, changed) =
        Snapshot::read_and_record_removals(&mut tx, DEST, duration_from_epoch_now(), None).unwrap();
    assert!(changed);
    tx.commit().unwrap();
    lab.restart();
    assert_eq!(
        lab.proxy.release_delayed().await,
        hyper::StatusCode::CREATED
    );
    assert_eq!(lab.pass().await[&STAFF_ID], Status::Settled);
    let linked = lab.row(STAFF_ID).await.unwrap();
    assert!(!linked.confirmed_removal());
    assert_eq!(linked.confirmed.as_ref().unwrap().active, Some(true));

    // If the later removal was never observed, purge alone supplies no proof.
    let mut tx = write(server).await;
    tx.internal_delete_uuid(SAM).unwrap();
    tx.commit().unwrap();
    purge_sam(server).await;
    lab.restart();
    assert_eq!(
        lab.pass().await[&STAFF_ID],
        Status::Held(Hold::Issues(vec![Issue::UnknownPerson]))
    );
    assert_eq!(lab.row(STAFF_ID).await.unwrap(), linked);
    assert_eq!((lab.forwarded("POST"), lab.forwarded("PATCH")), (1, 0));
}
