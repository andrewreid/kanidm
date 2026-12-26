use super::*;
use crate::idm::credupdatesession::InitCredentialUpdateEvent;
use crate::idm::event::LdapApplicationAuthEvent;

fn new_person(uuid: Uuid) -> Entry<EntryInit, EntryNew> {
    entry_init!(
        (Attribute::Class, EntryClass::Object.to_value()),
        (Attribute::Class, EntryClass::Account.to_value()),
        (Attribute::Class, EntryClass::Person.to_value()),
        (Attribute::Name, Value::new_iname("atomicity_person")),
        (Attribute::DisplayName, Value::new_utf8s("Atomicity person")),
        (Attribute::Uuid, Value::Uuid(uuid))
    )
}

#[idm_test]
async fn failed_prepare_preserves_outer_maps(idms: &IdmServer, _: &mut IdmServerDelayed) {
    let ct = duration_from_epoch_now();
    let uuid = Uuid::new_v4();
    let mut tx = idms.proxy_write(ct).await.unwrap();
    tx.qs_write.internal_create(vec![new_person(uuid)]).unwrap();
    let entry = tx.qs_write.internal_search_uuid(uuid).unwrap();
    tx.init_credential_update(&InitCredentialUpdateEvent::new_impersonate_entry(entry), ct)
        .unwrap();
    tx.commit().unwrap();
    assert_eq!(idms.cred_update_sessions.read().len(), 1);

    let before_domain = (*idms.domain_read()).clone();
    let before_providers = idms.oauth2_client_providers.read().len();
    let provider = OAuth2ClientProvider::new_test(
        "unpublished-client",
        "https://provider.example.com",
        ["openid"],
        "https://provider.example.com/introspect",
    );
    let provider_uuid = provider.uuid;
    let mut tx = idms.proxy_write(ct).await.unwrap();
    tx.oauth2_client_providers.insert(provider_uuid, provider);
    tx.cred_update_sessions.clear();
    tx.qs_write
        .internal_modify_uuid(
            uuid,
            &ModifyList::new_set(
                Attribute::DisplayName,
                crate::valueset::ValueSetUtf8::new("Unpublished person".into()),
            ),
        )
        .unwrap();
    // Force an actual SQLite dirty-cache write failure after outer preparation.
    tx.qs_write
        .be_txn
        .test_execute_batch(
            "CREATE TEMP TRIGGER reject_idm_atomicity_flush BEFORE INSERT ON id2entry \
         BEGIN SELECT RAISE(ABORT, 'synthetic IDM flush failure'); END;",
        )
        .unwrap();
    assert_eq!(tx.commit(), Err(OperationError::SqliteError));
    assert_eq!(*idms.domain_read(), before_domain);
    assert_eq!(idms.cred_update_sessions.read().len(), 1);
    let auth = idms.auth().await.unwrap();
    assert_eq!(auth.oauth2_client_providers.len(), before_providers);
    assert!(auth.oauth2_client_providers.get(&provider_uuid).is_none());
    drop(auth);
    let mut read = idms.proxy_read().await.unwrap();
    assert_eq!(
        read.qs_read
            .internal_search_uuid(uuid)
            .unwrap()
            .get_ava_single_utf8(Attribute::DisplayName),
        Some("Atomicity person")
    );
    drop(read);
    idms.proxy_write(ct).await.unwrap().commit().unwrap();
}

#[idm_test]
async fn outer_reload_failure_aborts_actual_commit_and_outer_maps(
    idms: &IdmServer,
    _: &mut IdmServerDelayed,
) {
    let ct = duration_from_epoch_now();
    let person = Uuid::new_v4();
    let application = Uuid::new_v4();
    let mut tx = idms.proxy_write(ct).await.unwrap();
    tx.qs_write
        .internal_create(vec![new_person(person)])
        .unwrap();
    tx.commit().unwrap();

    let mut tx = idms.proxy_write(ct).await.unwrap();
    tx.qs_write
        .internal_create(vec![entry_init!(
            (Attribute::Class, EntryClass::Object.to_value()),
            (Attribute::Class, EntryClass::Account.to_value()),
            (Attribute::Class, EntryClass::ServiceAccount.to_value()),
            (Attribute::Class, EntryClass::Application.to_value()),
            (Attribute::Name, Value::new_iname("aborted_application")),
            (
                Attribute::DisplayName,
                Value::new_utf8s("Aborted application")
            ),
            (Attribute::Uuid, Value::Uuid(application)),
            (Attribute::LinkedGroup, Value::Refer(UUID_IDM_ADMINS))
        )])
        .unwrap();
    tx.oauth2_client_providers.insert(
        application,
        OAuth2ClientProvider::new_test(
            "aborted-provider",
            "https://provider.example.com",
            ["openid"],
            "https://provider.example.com/introspect",
        ),
    );
    // Fail inside the actual commit, after the application reload has staged
    // its new map and before the remaining outer reloads/publication.
    tx.test_fail_outer_reload = true;
    assert_eq!(tx.commit(), Err(OperationError::InvalidEntryState));
    let mut read = idms.proxy_read().await.unwrap();
    assert!(matches!(
        read.qs_read.internal_search_uuid(application),
        Err(OperationError::NoMatchingEntries)
    ));
    drop(read);
    let mut auth = idms.auth().await.unwrap();
    assert!(auth.oauth2_client_providers.get(&application).is_none());
    let event = LdapApplicationAuthEvent::new(
        "aborted_application",
        person,
        "synthetic-invalid-password".into(),
    )
    .unwrap();
    // The person is committed and valid. Missing application, rather than an
    // authorization denial on a leaked application, proves no outer publication.
    assert!(matches!(
        auth.application_auth_ldap(&event, ct).await,
        Err(OperationError::NoMatchingEntries)
    ));
    drop(auth);
    idms.proxy_write(ct).await.unwrap().commit().unwrap();
}

#[idm_test]
async fn successful_application_reload_visible_to_auth(idms: &IdmServer, _: &mut IdmServerDelayed) {
    let ct = duration_from_epoch_now();
    let uuid = Uuid::new_v4();
    let app_uuid = Uuid::new_v4();
    let mut tx = idms.proxy_write(ct).await.unwrap();
    tx.qs_write
        .internal_create(vec![
            new_person(uuid),
            entry_init!(
                (Attribute::Class, EntryClass::Object.to_value()),
                (Attribute::Class, EntryClass::Application.to_value()),
                (Attribute::Class, EntryClass::Account.to_value()),
                (Attribute::Class, EntryClass::ServiceAccount.to_value()),
                (Attribute::Name, Value::new_iname("atomicity_application")),
                (
                    Attribute::DisplayName,
                    Value::new_utf8s("Atomicity application")
                ),
                (Attribute::Uuid, Value::Uuid(app_uuid)),
                (Attribute::LinkedGroup, Value::Refer(UUID_IDM_ADMINS))
            ),
        ])
        .unwrap();
    tx.commit().unwrap();
    let mut auth = idms.auth().await.unwrap();
    let event = LdapApplicationAuthEvent::new(
        "atomicity_application",
        uuid,
        "synthetic-invalid-password".into(),
    )
    .unwrap();
    // The application exists in the auth snapshot; the unlinked caller is denied.
    // Missing outer publication would instead return NoMatchingEntries.
    assert!(matches!(
        auth.application_auth_ldap(&event, ct).await,
        Ok(None)
    ));
}

#[idm_test]
async fn manual_oauth_and_domain_reload_publish_together_or_abort(
    idms: &IdmServer,
    _: &mut IdmServerDelayed,
) {
    let ct = duration_from_epoch_now();
    let uuid = Uuid::new_v4();
    let mut tx = idms.proxy_write(ct).await.unwrap();
    tx.qs_write
        .internal_create(vec![entry_init!(
            (Attribute::Class, EntryClass::Object.to_value()),
            (Attribute::Class, EntryClass::Account.to_value()),
            (
                Attribute::Class,
                EntryClass::OAuth2ResourceServer.to_value()
            ),
            (
                Attribute::Class,
                EntryClass::OAuth2ResourceServerBasic.to_value()
            ),
            (Attribute::Uuid, Value::Uuid(uuid)),
            (Attribute::Name, Value::new_iname("atomicity_resource")),
            (
                Attribute::DisplayName,
                Value::new_utf8s("Atomicity resource")
            ),
            (
                Attribute::OAuth2RsOriginLanding,
                Value::new_url_s("https://resource.example.com").unwrap()
            ),
            (
                Attribute::OAuth2RsOrigin,
                Value::new_urln_s("https://resource.example.com/callback").unwrap()
            )
        )])
        .unwrap();
    tx.commit().unwrap();

    let mut tx = idms.proxy_write(ct).await.unwrap();
    tx.qs_write
        .internal_modify_uuid(
            UUID_DOMAIN_INFO,
            &ModifyList::new_purge_and_set(
                Attribute::DomainDisplayName,
                Value::new_utf8s("Atomicity domain"),
            ),
        )
        .unwrap();
    tx.qs_write
        .internal_modify_uuid(
            uuid,
            &ModifyList::new_purge_and_set(Attribute::Name, Value::new_iname("published_resource")),
        )
        .unwrap();
    tx.commit().unwrap();
    let read = idms.proxy_read().await.unwrap();
    assert_eq!(read.qs_read.get_domain_display_name(), "Atomicity domain");
    assert!(read.oauth2_openid_discovery("published_resource").is_ok());
    assert!(matches!(
        read.oauth2_openid_discovery("atomicity_resource"),
        Err(OperationError::NoMatchingEntries)
    ));
    drop(read);

    // The actual dirty entry flush rejects the write after outer cache loading.
    let mut tx = idms.proxy_write(ct).await.unwrap();
    tx.qs_write
        .internal_modify_uuid(
            UUID_DOMAIN_INFO,
            &ModifyList::new_purge_and_set(
                Attribute::DomainDisplayName,
                Value::new_utf8s("Aborted domain"),
            ),
        )
        .unwrap();
    tx.qs_write
        .internal_modify_uuid(
            uuid,
            &ModifyList::new_purge_and_set(Attribute::Name, Value::new_iname("aborted_resource")),
        )
        .unwrap();
    tx.qs_write
        .be_txn
        .test_execute_batch(
            "CREATE TEMP TRIGGER reject_combined_atomicity_flush BEFORE INSERT ON id2entry \
             BEGIN SELECT RAISE(ABORT, 'synthetic combined flush failure'); END;",
        )
        .unwrap();
    assert_eq!(tx.commit(), Err(OperationError::SqliteError));
    let mut read = idms.proxy_read().await.unwrap();
    assert_eq!(read.qs_read.get_domain_display_name(), "Atomicity domain");
    assert!(read.oauth2_openid_discovery("published_resource").is_ok());
    assert!(matches!(
        read.oauth2_openid_discovery("aborted_resource"),
        Err(OperationError::NoMatchingEntries)
    ));
    assert_eq!(
        read.qs_read
            .internal_search_uuid(uuid)
            .unwrap()
            .get_ava_single_iname(Attribute::Name),
        Some("published_resource")
    );
}
