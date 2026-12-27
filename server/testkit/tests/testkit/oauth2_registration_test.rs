//! Dynamic client registration over HTTP, in the only state that a release has. No domain level
//! installs its schema, so it must be unavailable and leave everything else as it was. The enabled
//! behaviour is tested separately in the library and core immutable synthetic fixtures.
use super::oauth2_test::get_reqwest_client;
use kanidm_client::{KanidmClient, StatusCode};
use kanidm_proto::{
    constants::uri::{OAUTH2_AUTHORISE, OAUTH2_AUTHORISE_PERMIT, OAUTH2_TOKEN_ENDPOINT},
    oauth2::OidcDiscoveryResponse,
    oauth2_registration::Command,
};
use kanidmd_core::config::ServerRole;
use kanidmd_testkit::{assert_no_cache, ADMIN_TEST_PASSWORD, ADMIN_TEST_USER};
use reqwest::header::{CONTENT_TYPE, RETRY_AFTER};
use std::collections::BTreeSet;

const SERVICE: &str = "service";
const REGISTER: &str = "/oauth2/openid/service/register";
const DYNAMIC_ID: &str = "dcr~e30.e30.e30";

async fn setup(rsclient: &KanidmClient) {
    rsclient
        .auth_simple_password(ADMIN_TEST_USER, ADMIN_TEST_PASSWORD)
        .await
        .expect("Failed to authenticate");
    rsclient
        .idm_oauth2_rs_public_create(SERVICE, "Service", "https://service.example.com/cb")
        .await
        .expect("Failed to create the resource server");
}

#[kanidmd_testkit::test]
async fn registration_is_unavailable(rsclient: &KanidmClient) {
    setup(rsclient).await;
    let client = get_reqwest_client();
    let register = |body: String| {
        client
            .post(rsclient.make_url(REGISTER))
            .header(CONTENT_TYPE, "application/json")
            .body(body)
            .send()
    };
    let valid = r#"{"redirect_uris":["com.example.mail:/callback"]}"#;

    let response = register(valid.to_string()).await.unwrap();
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
    // An invalid request has the standard error, and never a decoder message.
    let response = register("{".to_string()).await.unwrap();
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    let error: serde_json::Value = response.json().await.unwrap();
    assert_eq!(error["error"], "invalid_client_metadata");
    assert_eq!(error["error_description"], "The request isn't valid");
    let response = register(" ".repeat(17 * 1024)).await.unwrap();
    assert_eq!(response.status(), StatusCode::PAYLOAD_TOO_LARGE);

    // Those were three of the thirty requests that one address can make.
    for _ in 3..30 {
        let response = register(valid.to_string()).await.unwrap();
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
    }
    let response = register(valid.to_string()).await.unwrap();
    assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
    assert!(response.headers().contains_key(RETRY_AFTER));

    // That doesn't limit anything else.
    let discovery: OidcDiscoveryResponse = client
        .get(rsclient.make_url("/oauth2/openid/service/.well-known/openid-configuration"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(discovery.registration_endpoint.is_none());

    let command = Command::Enable {
        allowed_profiles: kanidm_proto::oauth2_registration::default_allowed_profiles(),
        scopes: BTreeSet::from(["read".to_string()]),
        eligible: BTreeSet::new(),
    };
    let token = rsclient.get_token().await.expect("No token");
    let response = client
        .post(rsclient.make_url("/v1/oauth2/service/_registration"))
        .bearer_auth(token)
        .json(&command)
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
}

#[kanidmd_testkit::test(role = ServerRole::WriteReplica)]
async fn dynamic_clients_are_refused(rsclient: &KanidmClient) {
    setup(rsclient).await;
    let client = get_reqwest_client();
    let token = rsclient.get_token().await.expect("No token");
    let request = [
        ("response_type", "code"),
        ("client_id", DYNAMIC_ID),
        ("redirect_uri", "com.example.mail:/callback"),
        ("scope", "read"),
        ("state", "123"),
        (
            "code_challenge",
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
        ),
        ("code_challenge_method", "S256"),
    ];

    // The new browser flow must not begin a transaction while registration is unavailable.
    let response = client
        .get(rsclient.make_url(OAUTH2_AUTHORISE))
        .query(&request)
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::SEE_OTHER);
    assert!(response.headers()["location"]
        .to_str()
        .unwrap()
        .starts_with("/ui/authorise/failed?opid="));
    assert!(!response.headers().contains_key("set-cookie"));

    // The old web interface can't show who is asking, so it never redirects or asks for consent.
    let response = client
        .get(rsclient.make_url("/ui/oauth2"))
        .bearer_auth(&token)
        .query(&request)
        .send()
        .await
        .unwrap();
    assert!(!response.status().is_redirection());
    let page = response.text().await.unwrap();
    assert!(!page.contains("consent_token") && !page.contains("com.example.mail"));

    let response = client
        .get(rsclient.make_url(OAUTH2_AUTHORISE))
        .bearer_auth(&token)
        .query(&request)
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    // Following a link can't give consent.
    let response = client
        .get(rsclient.make_url(OAUTH2_AUTHORISE_PERMIT))
        .bearer_auth(&token)
        .query(&[("token", DYNAMIC_ID)])
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::METHOD_NOT_ALLOWED);

    let response = client
        .post(rsclient.make_url(OAUTH2_TOKEN_ENDPOINT))
        .form(&[
            ("grant_type", "refresh_token"),
            ("refresh_token", "invalid"),
            ("client_id", DYNAMIC_ID),
        ])
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
}

#[kanidmd_testkit::test(role = ServerRole::WriteReplica)]
async fn capture_does_not_replace_unavailable_registration_errors(rsclient: &KanidmClient) {
    setup(rsclient).await;
    let client = get_reqwest_client();
    let token = rsclient.get_token().await.expect("No token");
    let request = serde_json::json!({
        "response_type":"code", "client_id":DYNAMIC_ID,
        "redirect_uri":"com.example.mail:/callback", "scope":"read",
        "code_challenge":"E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
        "code_challenge_method":"S256"
    });
    let mut address = rsclient.make_url(OAUTH2_AUTHORISE);
    address.query_pairs_mut().extend_pairs(
        request
            .as_object()
            .unwrap()
            .iter()
            .map(|(key, value)| (key, value.as_str().unwrap())),
    );
    let query = address.query().unwrap();
    let baseline = client
        .get(format!("{}?{query}", rsclient.make_url(OAUTH2_AUTHORISE)))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert_eq!(baseline.status(), StatusCode::BAD_REQUEST);
    let baseline = baseline.text().await.unwrap();
    for extension in ["&dpop_jkt=", "&dpop_jkt=bad", "&dpop_jkt=x&dpop_jkt=x"] {
        let response = client
            .get(format!(
                "{}?{query}{extension}",
                rsclient.make_url(OAUTH2_AUTHORISE)
            ))
            .bearer_auth(&token)
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        assert!(response.text().await.unwrap() == baseline);
    }
    let baseline = client
        .post(rsclient.make_url(OAUTH2_AUTHORISE))
        .bearer_auth(&token)
        .json(&request)
        .send()
        .await
        .unwrap();
    assert_eq!(baseline.status(), StatusCode::BAD_REQUEST);
    let baseline = baseline.text().await.unwrap();
    for members in [
        r#", "dpop_jkt":null"#,
        r#", "dpop_jkt":{}"#,
        r#", "dpop_jkt":"x", "dpop_jkt":"x""#,
    ] {
        let mut body = request.to_string();
        body.pop();
        body.push_str(members);
        body.push('}');
        let response = client
            .post(rsclient.make_url(OAUTH2_AUTHORISE))
            .bearer_auth(&token)
            .header(CONTENT_TYPE, "application/json")
            .body(body)
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        assert!(response.text().await.unwrap() == baseline);
    }
}

// Exercise the real form extractor, token handler, actor and dynamic dispatch
// without installing the draft schema or enabling a grant.
#[kanidmd_testkit::test(role = ServerRole::WriteReplica)]
async fn dynamic_resource_indicators_are_refused(rsclient: &KanidmClient) {
    let client = get_reqwest_client();
    for grant in ["authorization_code", "refresh_token"] {
        for resources in [
            vec!["imaps://mail.example.com"],
            vec!["imaps://mail.example.com", "https://mail.example.com/jmap/"],
            vec![""],
            vec!["relative#fragment", "not a URI"],
        ] {
            let mut form = vec![
                ("grant_type", grant),
                ("client_id", DYNAMIC_ID),
                ("code", "invalid"),
                ("redirect_uri", "com.example.mail:/callback"),
                ("refresh_token", "invalid"),
            ];
            form.extend(resources.into_iter().map(|value| ("resource", value)));
            let response = client
                .post(rsclient.make_url(OAUTH2_TOKEN_ENDPOINT))
                .form(&form)
                .send()
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::BAD_REQUEST);
            let error: serde_json::Value = response.json().await.unwrap();
            assert_eq!(error["error"], "invalid_target");
        }
    }
}

// Exercise the actual router and token actor with an unresolved dynamic client.
// Opaque proof fields preserve its existing error. This cannot establish that a
// bound client's proof values reach its validator or that installed() denies it.
#[kanidmd_testkit::test(role = ServerRole::WriteReplica)]
async fn proof_headers_do_not_change_unresolved_dynamic_client_errors(rsclient: &KanidmClient) {
    let client = get_reqwest_client();
    let response = client
        .request(
            reqwest::Method::OPTIONS,
            rsclient.make_url(OAUTH2_TOKEN_ENDPOINT),
        )
        .header("Origin", "https://client.example.com")
        .header("Access-Control-Request-Method", "POST")
        .header("Access-Control-Request-Headers", "DPoP")
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert!(response.headers()["access-control-allow-headers"]
        .to_str()
        .unwrap()
        .split(',')
        .any(|name| name.trim().eq_ignore_ascii_case("dpop")));
    use reqwest::header::{HeaderMap, HeaderValue};
    let mut duplicate = HeaderMap::new();
    duplicate.append("DPoP", HeaderValue::from_static("first"));
    duplicate.append("dpop", HeaderValue::from_static("second"));
    let mut binary = HeaderMap::new();
    binary.append("dpop", HeaderValue::from_bytes(&[0xff]).unwrap());
    for headers in [
        HeaderMap::new(),
        HeaderMap::from_iter([(
            "dpop".parse().unwrap(),
            HeaderValue::from_static("invalid-proof"),
        )]),
        duplicate,
        binary,
    ] {
        let response = client
            .post(rsclient.make_url(OAUTH2_TOKEN_ENDPOINT))
            .headers(headers)
            .form(&[
                ("grant_type", "refresh_token"),
                ("refresh_token", "invalid"),
                ("client_id", DYNAMIC_ID),
            ])
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        assert!(!response.headers().contains_key("dpop-nonce"));
        assert_no_cache!(&response);
        assert!(response.bytes().await.unwrap().is_empty());
    }
}
