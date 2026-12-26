//! Tests of the endpoints that the web client administers people and groups with.

use crate::testkit::session::{create_person, recorded_sessions, Browser, SAME_ORIGIN};
use kanidm_client::{KanidmClient, StatusCode};
use kanidmd_testkit::{
    IDM_ADMIN_TEST_PASSWORD, IDM_ADMIN_TEST_USER, NOT_ADMIN_TEST_PASSWORD, NOT_ADMIN_TEST_USERNAME,
};
use reqwest::Method;
use serde_json::{json, Value};

/// The browser of the test person, who is a member of some of the built-in groups.
struct Administrator<'a> {
    rsclient: &'a KanidmClient,
    browser: Browser<'a>,
    bearer: String,
}

impl<'a> Administrator<'a> {
    async fn new(rsclient: &'a KanidmClient, groups: &[&str]) -> Self {
        create_person(rsclient).await;
        rsclient
            .auth_simple_password(IDM_ADMIN_TEST_USER, IDM_ADMIN_TEST_PASSWORD)
            .await
            .expect("Failed to authenticate as idm_admin");
        for group in groups {
            rsclient
                .idm_group_add_members(group, &[NOT_ADMIN_TEST_USERNAME])
                .await
                .expect("Failed to add the member");
        }

        let browser = Browser::new(rsclient);
        let bearer = browser
            .cookie_login(NOT_ADMIN_TEST_USERNAME, NOT_ADMIN_TEST_PASSWORD)
            .await;
        recorded_sessions(&browser, &bearer, 1).await;
        Administrator {
            rsclient,
            browser,
            bearer,
        }
    }

    async fn unlock(&mut self) {
        self.bearer = self
            .browser
            .cookie_reauth(&self.bearer, NOT_ADMIN_TEST_PASSWORD)
            .await;
    }

    async fn send(&self, method: Method, path: &str, body: Option<Value>) -> (StatusCode, Value) {
        let request = self
            .browser
            .bare(method, path, Some(&self.bearer))
            .header(SAME_ORIGIN.0, SAME_ORIGIN.1);
        let response = match body {
            Some(body) => request.json(&body),
            None => request,
        }
        .send()
        .await
        .expect("Failed to send request");
        let status = response.status();
        assert_eq!(
            response.headers()["cache-control"],
            "no-store, no-cache, max-age=0"
        );
        let body = response.text().await.expect("Failed to read response");
        (
            status,
            serde_json::from_str(&body).unwrap_or(Value::String(body)),
        )
    }

    async fn get(&self, path: &str) -> (StatusCode, Value) {
        self.send(Method::GET, path, None).await
    }

    async fn post(&self, path: &str, body: Value) -> (StatusCode, Value) {
        self.send(Method::POST, path, Some(body)).await
    }

    async fn put(&self, body: Value) -> (StatusCode, Value) {
        self.send(Method::PUT, "/scim/v1/Entry", Some(body)).await
    }

    /// The names of the entries in the list, sorted.
    async fn list(&self, path: &str, filter: &str) -> Vec<String> {
        let mut url = self.rsclient.make_url(path);
        url.query_pairs_mut()
            .append_pair("sortBy", "name")
            .append_pair("filter", filter);
        let path = format!("{}?{}", url.path(), url.query().unwrap_or_default());
        let (status, list) = self.get(&path).await;
        assert_eq!(status, StatusCode::OK, "{list}");
        list["resources"]
            .as_array()
            .expect("No resources")
            .iter()
            .map(|entry| entry["name"].as_str().expect("No name").to_string())
            .collect()
    }

    async fn access(&self) -> Value {
        let (status, access) = self.get("/v1/self/_administration").await;
        assert_eq!(status, StatusCode::OK);
        access
    }
}

const NO_ACCESS: (bool, bool) = (false, false);
const ALL_ACCESS: (bool, bool) = (true, true);

fn access(person: (bool, bool), group: (bool, bool)) -> Value {
    json!({
        "person": { "view": person.0, "create": person.1 },
        "group": { "view": group.0, "create": group.1 }
    })
}

#[kanidmd_testkit::test]
async fn test_administration_of_nothing(rsclient: &KanidmClient) {
    let mut user = Administrator::new(rsclient, &[]).await;
    assert_eq!(user.access().await, access(NO_ACCESS, NO_ACCESS));
    user.unlock().await;
    assert_eq!(user.access().await, access(NO_ACCESS, NO_ACCESS));

    // The user sees only themself.
    assert_eq!(
        user.list("/scim/v1/Person", "name pr").await,
        [NOT_ADMIN_TEST_USERNAME]
    );
    for (path, body) in [
        (
            "/scim/v1/Person",
            json!({ "name": "lena", "displayname": "Lena" }),
        ),
        ("/scim/v1/Group", json!({ "name": "team" })),
    ] {
        let (status, body) = user.post(path, body).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(body, "accessdenied");
    }

    // Nobody can use these without an account.
    for path in [
        "/v1/self/_administration",
        "/scim/v1/Person",
        "/scim/v1/Group",
        "/scim/v1/Group/idm_admins",
    ] {
        let response = user.browser.send(Method::GET, path, None).await;
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED, "{path}");
    }
}

#[kanidmd_testkit::test]
async fn test_administration_of_people(rsclient: &KanidmClient) {
    let mut user = Administrator::new(rsclient, &["idm_people_admins"]).await;
    let lena = json!({
        "name": "lena",
        "displayname": "Lena Fischer",
        "mail": [{ "value": "lena@example.com", "primary": true }]
    });

    // What is offered does not depend on whether editing is unlocked, but what is permitted does.
    assert_eq!(user.access().await["person"]["create"], true);
    let (status, _) = user.post("/scim/v1/Person", lena.clone()).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(
        user.get("/scim/v1/Person/lena").await.0,
        StatusCode::NOT_FOUND
    );

    user.unlock().await;
    let (status, created) = user.post("/scim/v1/Person", lena.clone()).await;
    assert_eq!(status, StatusCode::OK, "{created}");
    assert_eq!(created["displayname"], "Lena Fischer");
    assert_eq!(
        created["class"],
        json!(["account", "memberof", "object", "person"])
    );
    assert_eq!(user.access().await, access(ALL_ACCESS, NO_ACCESS));

    let path = format!("/scim/v1/Person/{}", created["id"].as_str().expect("No id"));
    let (status, person) = user.get(&path).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(person["mail"][0]["value"], "lena@example.com");

    // The classes can't be chosen.
    let (status, robot) = user
        .post(
            "/scim/v1/Person",
            json!({ "name": "robot", "displayname": "Robot", "class": ["service_account"] }),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{robot}");
    assert_eq!(robot["class"], created["class"]);
    let (status, body) = user.post("/scim/v1/Entry", lena.clone()).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body, "sc0027classsetinvalid");

    let (status, body) = user.post("/scim/v1/Person", lena).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert!(body["conflicting_attributes"]
        .as_array()
        .expect("No attributes")
        .contains(&json!("name")));

    // Dates are stored in UTC.
    let id = &created["id"];
    let (status, person) = user
        .put(json!({ "id": id, "account_expire": "2031-03-01T11:00:00+10:30" }))
        .await;
    assert_eq!(status, StatusCode::OK, "{person}");
    assert_eq!(person["account_expire"], "2031-03-01T00:30:00Z");
    for date in ["", "tomorrow", "9999-12-31T23:59:59-01:00"] {
        let (status, body) = user.put(json!({ "id": id, "account_expire": date })).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{date}");
        assert_eq!(body, "sc0010datetimesyntaxinvalid");
    }
    let (_, person) = user.get(&path).await;
    assert_eq!(person["account_expire"], "2031-03-01T00:30:00Z");

    // This user can't see groups, and a group is not a person.
    assert_eq!(
        user.list("/scim/v1/Group", "name pr").await,
        Vec::<String>::new()
    );
    for path in [
        "/scim/v1/Group/test_group",
        "/scim/v1/Person/test_group",
        "/scim/v1/Group/lena",
    ] {
        assert_eq!(user.get(path).await.0, StatusCode::NOT_FOUND, "{path}");
    }
    let (status, _) = user.post("/scim/v1/Group", json!({ "name": "team" })).await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    let (status, body) = user.get("/scim/v1/Person?count=5&startIndex=999").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body, "sc0029paginationoutofbounds");

    // A deleted person is gone from the list.
    let (status, _) = user
        .send(
            Method::DELETE,
            &format!("/scim/v1/Entry/{}", id.as_str().expect("No id")),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(user.get(&path).await.0, StatusCode::NOT_FOUND);
    assert!(!user
        .list("/scim/v1/Person", "name pr")
        .await
        .contains(&"lena".to_string()));
}

#[kanidmd_testkit::test]
async fn test_administration_of_groups(rsclient: &KanidmClient) {
    let mut user = Administrator::new(rsclient, &["idm_group_admins"]).await;
    assert_eq!(user.access().await, access(NO_ACCESS, ALL_ACCESS));

    let ops = json!({ "name": "operations", "description": "Runs the Servers" });
    assert_eq!(
        user.post("/scim/v1/Group", ops.clone()).await.0,
        StatusCode::FORBIDDEN
    );
    user.unlock().await;
    let (status, created) = user.post("/scim/v1/Group", ops).await;
    assert_eq!(status, StatusCode::OK, "{created}");
    assert_eq!(created["description"], "Runs the Servers");
    let (status, _) = user
        .post(
            "/scim/v1/Group",
            json!({ "name": "server_owners", "description": "Decides" }),
        )
        .await;
    assert_eq!(status, StatusCode::OK);

    let (status, group) = user.get("/scim/v1/Group/operations").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(group["id"], created["id"]);

    // Search the name and description, with and without the built-in groups.
    let own = ["operations", "server_owners", "test_group"];
    assert_eq!(
        user.list("/scim/v1/Group", r#"not (class eq "builtin")"#)
            .await,
        own
    );
    assert!(user.list("/scim/v1/Group", "name pr").await.len() > own.len());
    let search = r#"(name co "server" or description co "server")"#;
    assert_eq!(
        user.list("/scim/v1/Group", search).await,
        ["idm_mail_servers", "operations", "server_owners"]
    );
    let without = format!(r#"{search} and not (class eq "builtin")"#);
    assert_eq!(user.list("/scim/v1/Group", &without).await, own[..2]);
    assert_eq!(
        user.list(
            "/scim/v1/Group",
            r#"(name co "idm" or description co "idm") and not (class eq "builtin")"#
        )
        .await,
        Vec::<String>::new()
    );

    // This user can't see other people, but can add them.
    let members = "/v1/group/operations/_attr/member";
    let add = |name: &'static str| user.post(members, json!([name]));
    assert_eq!(add(NOT_ADMIN_TEST_USERNAME).await.0, StatusCode::OK);
    assert_eq!(add("server_owners").await.0, StatusCode::OK);
    let (status, body) = add("nobody_has_this_name").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(body["plugin"]["referentialintegrity"].is_string(), "{body}");
    let (_, group) = user.get("/scim/v1/Group/operations").await;
    assert_eq!(group["member"].as_array().map(Vec::len), Some(2));

    let (status, body) = user
        .put(json!({ "id": created["id"], "entry_managed_by": "nobody_has_this_name" }))
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(body["plugin"]["referentialintegrity"].is_string(), "{body}");
    let (status, group) = user
        .put(json!({ "id": created["id"], "entry_managed_by": "server_owners" }))
        .await;
    assert_eq!(status, StatusCode::OK, "{group}");
}

#[kanidmd_testkit::test]
async fn test_administration_credential_reset(rsclient: &KanidmClient) {
    let mut user = Administrator::new(rsclient, &["idm_service_desk"]).await;
    rsclient
        .idm_person_account_create("lena", "Lena")
        .await
        .expect("Failed to create the person");
    assert_eq!(user.access().await, access((true, false), NO_ACCESS));

    let reset = "/v1/person/lena/_credential/_update_intent/3600";
    let (status, body) = user.get(reset).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(body, "accessdenied");

    user.unlock().await;
    let (status, link) = user.get(reset).await;
    assert_eq!(status, StatusCode::OK);
    assert!(link["token"].is_string());

    // The service desk has no access to the credentials of an administrator.
    rsclient
        .idm_group_add_members("idm_people_admins", &["lena"])
        .await
        .expect("Failed to add the member");
    let (status, body) = user.get(reset).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(body, "notauthorised");
}
