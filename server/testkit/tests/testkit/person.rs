use kanidm_client::{ClientError, KanidmClient, StatusCode};
use kanidm_proto::constants::ATTR_MAIL;
use kanidm_proto::internal::Filter;
use kanidmd_testkit::{
    create_user, ADMIN_TEST_PASSWORD, ADMIN_TEST_USER, IDM_ADMIN_TEST_PASSWORD, IDM_ADMIN_TEST_USER,
};
use serde_json::Value;

#[kanidmd_testkit::test]
async fn test_person_schema_manifest_api(rsclient: &KanidmClient) {
    let manifest = include_str!("../../../../examples/person-schema-manifest.json");
    rsclient
        .auth_simple_password(IDM_ADMIN_TEST_USER, IDM_ADMIN_TEST_PASSWORD)
        .await
        .unwrap();
    rsclient
        .idm_person_account_create("schema-person", "Schema Person")
        .await
        .unwrap();
    assert!(matches!(
        rsclient.idm_domain_apply_schema_manifest(manifest).await,
        Err(ClientError::Http(StatusCode::NOT_FOUND, _, _))
    ));

    rsclient
        .auth_simple_password(ADMIN_TEST_USER, ADMIN_TEST_PASSWORD)
        .await
        .unwrap();
    assert!(matches!(
        rsclient.idm_domain_apply_schema_manifest("{}").await,
        Err(ClientError::Http(StatusCode::BAD_REQUEST, _, _))
    ));
    assert!(rsclient
        .idm_domain_get_schema_manifest()
        .await
        .unwrap()
        .is_none());
    rsclient
        .idm_domain_apply_schema_manifest(manifest)
        .await
        .unwrap();
    rsclient
        .idm_domain_apply_schema_manifest(manifest)
        .await
        .unwrap();
    assert!(rsclient
        .idm_domain_get_schema_manifest()
        .await
        .unwrap()
        .is_some());

    rsclient
        .auth_simple_password(IDM_ADMIN_TEST_USER, IDM_ADMIN_TEST_PASSWORD)
        .await
        .unwrap();
    for (attr, value) in [("firstName", "Ada"), ("lastName", "Example")] {
        assert!(rsclient
            .idm_person_account_get_attr("schema-person", attr)
            .await
            .unwrap()
            .is_none());
        rsclient
            .idm_person_account_set_attr("schema-person", attr, &[value])
            .await
            .unwrap();
        assert_eq!(
            rsclient
                .idm_person_account_get_attr("schema-person", attr)
                .await
                .unwrap(),
            Some(vec![value.to_string()])
        );
    }
    let first_name_filter = Filter::Eq("firstName".into(), "Ada".into());
    assert_eq!(
        rsclient
            .search(first_name_filter.clone())
            .await
            .unwrap()
            .len(),
        1
    );
    assert!(matches!(
        rsclient
            .idm_person_account_set_attr("schema-person", "firstName", &["Ada", "Other"])
            .await,
        Err(ClientError::Http(StatusCode::BAD_REQUEST, _, _))
    ));

    rsclient.auth_anonymous().await.unwrap();
    assert!(rsclient
        .idm_person_account_get_attr("schema-person", "firstName")
        .await
        .unwrap()
        .is_none());
    assert!(rsclient.search(first_name_filter).await.unwrap().is_empty());
}

#[kanidmd_testkit::test]
async fn test_v1_person_id_patch(rsclient: &KanidmClient) {
    let res = rsclient
        .auth_simple_password(ADMIN_TEST_USER, ADMIN_TEST_PASSWORD)
        .await;
    assert!(res.is_ok());

    create_user(rsclient, "foo", "foogroup").await;

    let post_body = serde_json::json!({"attrs": { ATTR_MAIL : ["crab@example.com"]}});

    let response: Value = match rsclient
        .perform_patch_request("/v1/person/foo", post_body)
        .await
    {
        Ok(val) => val,
        Err(err) => panic!("Failed to patch person: {err:?}"),
    };
    eprintln!("response: {response:#?}");
}

#[kanidmd_testkit::test]
async fn test_v1_person_id_ssh_pubkeys_post(rsclient: &KanidmClient) {
    let res = rsclient
        .auth_simple_password(ADMIN_TEST_USER, ADMIN_TEST_PASSWORD)
        .await;
    assert!(res.is_ok());

    create_user(rsclient, "foo", "foogroup").await;

    let post_body = serde_json::json!([
        "ssh-key-tag-goes-here",
        "ed25519 im_a_real_ssh_public_key_just_trust_me comment"
    ]);

    let response: ClientError = match rsclient
        .perform_post_request::<serde_json::Value, String>("/v1/person/foo/_ssh_pubkeys", post_body)
        .await
    {
        Ok(val) => panic!("Expected failure to post person ssh pubkeys: {val:?}"),
        Err(err) => err,
    };
    eprintln!("response: {response:#?}");
    assert!(matches!(
        response,
        ClientError::Http(StatusCode::BAD_REQUEST, _, _)
    ));
}
