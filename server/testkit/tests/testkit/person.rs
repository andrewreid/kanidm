use crate::testkit::session::{create_person, recorded_sessions, Browser, SAME_ORIGIN};
use kanidm_client::{ClientError, KanidmClient, StatusCode};
use kanidm_proto::constants::ATTR_MAIL;
use kanidm_proto::internal::Filter;
use kanidm_proto::v1::Entry;
use kanidmd_testkit::{
    create_user, ADMIN_TEST_PASSWORD, ADMIN_TEST_USER, IDM_ADMIN_TEST_PASSWORD,
    IDM_ADMIN_TEST_USER, NOT_ADMIN_TEST_PASSWORD, NOT_ADMIN_TEST_USERNAME,
};
use reqwest::Method;
use serde_json::{json, Value};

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
    let mut active: Value = serde_json::from_str(
        &rsclient
            .idm_domain_get_schema_manifest()
            .await
            .unwrap()
            .unwrap(),
    )
    .unwrap();
    let published_hash = active["hash"].as_str().unwrap().to_string();
    assert_eq!(published_hash.len(), 64);
    assert_eq!(
        active["document"]["personAttributes"]
            .as_array()
            .unwrap()
            .len(),
        3
    );

    // Reordering or changing the case of the submitted field names leaves the
    // active document, field UUIDs and canonical hash identical.
    let mut reordered: Value = serde_json::from_str(manifest).unwrap();
    let fields = reordered["personAttributes"].as_array_mut().unwrap();
    fields.reverse();
    fields[0]["name"] = "EXT_FAVOURITEDESSERT".into();
    rsclient
        .idm_domain_apply_schema_manifest(&reordered.to_string())
        .await
        .unwrap();
    let after_retry: Value = serde_json::from_str(
        &rsclient
            .idm_domain_get_schema_manifest()
            .await
            .unwrap()
            .unwrap(),
    )
    .unwrap();
    assert_eq!(active, after_retry);
    reordered["revision"] = 2.into();
    reordered["expectedHash"] = "0".repeat(64).into();
    reordered["personAttributes"]
        .as_array_mut()
        .unwrap()
        .push(serde_json::json!({"name": "ext_coffeepreference", "syntax": "string"}));
    assert!(matches!(
        rsclient
            .idm_domain_apply_schema_manifest(&reordered.to_string())
            .await,
        Err(ClientError::Http(StatusCode::BAD_REQUEST, _, _))
    ));
    reordered["expectedHash"] = published_hash.into();
    rsclient
        .idm_domain_apply_schema_manifest(&reordered.to_string())
        .await
        .unwrap();
    active = serde_json::from_str(
        &rsclient
            .idm_domain_get_schema_manifest()
            .await
            .unwrap()
            .unwrap(),
    )
    .unwrap();
    assert_eq!(active["document"]["revision"], 2);

    rsclient
        .auth_simple_password(IDM_ADMIN_TEST_USER, IDM_ADMIN_TEST_PASSWORD)
        .await
        .unwrap();
    let eye_colour = "ext_eyecolour";
    assert!(matches!(
        rsclient
            .idm_person_account_set_attr("schema-person", eye_colour, &["green"])
            .await,
        Err(ClientError::Http(
            StatusCode::NOT_FOUND | StatusCode::FORBIDDEN,
            _,
            _
        ))
    ));

    let field_names = [eye_colour, "ext_dogsname", "ext_favouritedessert"];
    let profile: Entry = serde_json::from_value(serde_json::json!({
        "attrs": {
            "class": [
                "access_control_profile", "access_control_search", "access_control_modify",
                "access_control_receiver_group", "access_control_target_scope"
            ],
            "name": ["schema_example_people_fields"],
            "description": ["Explicit access to the example extension fields on the test person"],
            "acp_receiver_group": ["idm_people_admins"],
            "acp_targetscope": [serde_json::to_string(&Filter::And(vec![
                Filter::Eq("class".into(), "person".into()),
                Filter::Eq("name".into(), "schema-person".into()),
            ])).unwrap()],
            "acp_search_attr": field_names,
            "acp_modify_presentattr": field_names,
            "acp_modify_removedattr": field_names
        }
    }))
    .unwrap();
    assert!(matches!(
        rsclient.create(vec![profile.clone()]).await,
        Err(ClientError::Http(StatusCode::FORBIDDEN, _, _))
    ));
    rsclient
        .auth_simple_password(ADMIN_TEST_USER, ADMIN_TEST_PASSWORD)
        .await
        .unwrap();
    rsclient.create(vec![profile]).await.unwrap();

    rsclient
        .auth_simple_password(IDM_ADMIN_TEST_USER, IDM_ADMIN_TEST_PASSWORD)
        .await
        .unwrap();
    for (attr, value) in field_names.into_iter().zip(["green", "Scout", "Custard"]) {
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
    let eye_colour_filter = Filter::Eq(eye_colour.into(), "green".into());
    assert_eq!(
        rsclient
            .search(eye_colour_filter.clone())
            .await
            .unwrap()
            .len(),
        1
    );
    assert!(matches!(
        rsclient
            .idm_person_account_set_attr("schema-person", eye_colour, &["green", "blue"])
            .await,
        Err(ClientError::Http(StatusCode::BAD_REQUEST, _, _))
    ));

    rsclient.auth_anonymous().await.unwrap();
    assert!(rsclient
        .idm_person_account_get_attr("schema-person", eye_colour)
        .await
        .unwrap()
        .is_none());
    assert!(rsclient.search(eye_colour_filter).await.unwrap().is_empty());
}

/// What the profile page does. The person can change one field, only read another, and doesn't
/// learn that the third exists.
#[kanidmd_testkit::test]
async fn test_person_own_schema_fields(rsclient: &KanidmClient) {
    create_person(rsclient).await;
    rsclient
        .auth_simple_password(ADMIN_TEST_USER, ADMIN_TEST_PASSWORD)
        .await
        .unwrap();
    rsclient
        .idm_domain_apply_schema_manifest(include_str!(
            "../../../../examples/person-schema-manifest.json"
        ))
        .await
        .unwrap();
    let (changeable, readable, hidden) = ("ext_eyecolour", "ext_dogsname", "ext_favouritedessert");
    let profile = |name: &str, group: &str, target: Filter, search: &[&str], modify: &[&str]| {
        serde_json::from_value::<Entry>(json!({
            "attrs": {
                "class": [
                    "access_control_profile", "access_control_search", "access_control_modify",
                    "access_control_receiver_group", "access_control_target_scope"
                ],
                "name": [name],
                "description": ["Access to custom fields"],
                "acp_receiver_group": [group],
                "acp_targetscope": [serde_json::to_string(&target).unwrap()],
                "acp_search_attr": search,
                "acp_modify_presentattr": modify,
                "acp_modify_removedattr": modify
            }
        }))
        .unwrap()
    };
    let all = [changeable, readable, hidden];
    let people = Filter::Eq("class".into(), "person".into());
    rsclient
        .create(vec![
            profile(
                "fields_self",
                "idm_all_persons",
                Filter::SelfUuid,
                &[changeable, readable],
                &[changeable],
            ),
            profile("fields_admin", "idm_people_admins", people, &all, &all),
        ])
        .await
        .unwrap();
    rsclient
        .auth_simple_password(IDM_ADMIN_TEST_USER, IDM_ADMIN_TEST_PASSWORD)
        .await
        .unwrap();
    for (field, value) in all.into_iter().zip(["green", "Scout", "Custard"]) {
        rsclient
            .idm_person_account_set_attr(NOT_ADMIN_TEST_USERNAME, field, &[value])
            .await
            .unwrap();
    }

    let browser = Browser::new(rsclient);
    let bearer = browser
        .cookie_login(NOT_ADMIN_TEST_USERNAME, NOT_ADMIN_TEST_PASSWORD)
        .await;
    recorded_sessions(&browser, &bearer, 1).await;
    let uuid = browser.session(Some(&bearer)).await["uuid"].clone();
    let path = format!(
        "/scim/v1/Person/{}?extAccessCheck=true",
        uuid.as_str().unwrap()
    );
    let read = |bearer: String| {
        let (browser, path) = (&browser, &path);
        async move {
            let response = browser.send(Method::GET, path, Some(&bearer)).await;
            assert_eq!(response.status(), StatusCode::OK);
            response.json::<Value>().await.unwrap()
        }
    };
    let write = |bearer: String, field: &str, value: Value| {
        let request = browser
            .bare(Method::PUT, "/scim/v1/Entry", Some(&bearer))
            .header(SAME_ORIGIN.0, SAME_ORIGIN.1)
            .json(&json!({ "id": uuid, field: value }));
        async move { request.send().await.unwrap().status() }
    };

    // Changing anything needs an elevated session.
    assert_eq!(
        write(bearer.clone(), changeable, json!("blue")).await,
        StatusCode::FORBIDDEN
    );
    let bearer = browser
        .cookie_reauth(&bearer, NOT_ADMIN_TEST_PASSWORD)
        .await;

    let entry = read(bearer.clone()).await;
    assert_eq!(entry[changeable], "green");
    assert_eq!(entry[readable], "Scout");
    assert!(entry.get(hidden).is_none());
    let access = &entry["extAccessCheck"];
    let allowed = |access: &Value| access["Allow"].as_array().unwrap().clone();
    assert!(allowed(&access["search"]).contains(&json!(readable)));
    assert!(!access.to_string().contains(hidden));
    for changes in [&access["modifyPresent"], &access["modifyRemove"]] {
        assert!(allowed(changes).contains(&json!(changeable)));
        assert!(!allowed(changes).contains(&json!(readable)));
    }

    assert_eq!(
        write(bearer.clone(), changeable, json!("blue")).await,
        StatusCode::OK
    );
    for field in [readable, hidden] {
        for value in [json!("changed"), Value::Null] {
            assert_eq!(
                write(bearer.clone(), field, value).await,
                StatusCode::FORBIDDEN
            );
        }
    }
    let entry = read(bearer.clone()).await;
    assert_eq!(entry[changeable], "blue");
    assert_eq!(entry[readable], "Scout");
    assert_eq!(
        rsclient
            .idm_person_account_get_attr(NOT_ADMIN_TEST_USERNAME, hidden)
            .await
            .unwrap(),
        Some(vec!["Custard".to_string()])
    );

    // Null removes the value.
    assert_eq!(
        write(bearer.clone(), changeable, Value::Null).await,
        StatusCode::OK
    );
    assert!(read(bearer).await.get(changeable).is_none());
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
