//! The contract runner's own SCIM client.
//!
//! This is independent of the exporter's client so that a mistake there can't hide in both. It
//! reports only what a client can observe.

use hyper::{
    header::{
        AGE, AUTHORIZATION, CACHE_CONTROL, CONTENT_TYPE, DATE, ETAG, IF_MATCH, LOCATION,
        RETRY_AFTER,
    },
    Method, StatusCode,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    fmt,
    path::Path,
    time::{Duration, SystemTime},
};
use time::{
    format_description::well_known::{Rfc2822, Rfc3339},
    OffsetDateTime,
};
use url::Url;
use uuid::Uuid;

pub const CORRELATION_ID: &str = "x-correlation-id";
pub const SCIM_JSON: &str = "application/scim+json";
pub const USER_SCHEMA: &str = "urn:ietf:params:scim:schemas:core:2.0:User";
pub const LIST_SCHEMA: &str = "urn:ietf:params:scim:api:messages:2.0:ListResponse";
pub const PATCH_SCHEMA: &str = "urn:ietf:params:scim:api:messages:2.0:PatchOp";

const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);
/// This includes the TLS handshake. It must be shorter, because only a failure to connect proves
/// that a request was never sent.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
/// Stop reading a provider that never finishes its pages.
const MAX_PAGES: usize = 1000;

/// A bearer token that may only be sent to the endpoint it was approved for.
#[derive(Clone)]
pub struct Credential {
    endpoint: Url,
    token: String,
}

impl Credential {
    /// `endpoint` is the SCIM base URL, such as `https://scim.example.org/scim/v2`. It can also be
    /// a whole origin.
    pub fn bind(endpoint: Url, token: String) -> Self {
        assert_eq!(endpoint.scheme(), "https", "The endpoint must use HTTPS");
        assert!(
            endpoint.path() == "/" || !endpoint.path().ends_with('/'),
            "The endpoint must not have a trailing slash"
        );
        assert!(
            endpoint.query().is_none()
                && endpoint.fragment().is_none()
                && endpoint.username().is_empty()
                && endpoint.password().is_none(),
            "The endpoint must only have an origin and path"
        );
        Credential { endpoint, token }
    }

    pub fn endpoint(&self) -> &Url {
        &self.endpoint
    }

    /// The URL of a path below the endpoint, which starts with a slash.
    pub fn url(&self, path: &str) -> Url {
        format!("{}{path}", self.endpoint.as_str().trim_end_matches('/'))
            .parse()
            .expect("Invalid URL")
    }

    /// The token itself, to check that it doesn't appear or work anywhere else.
    pub fn expose(&self) -> &str {
        &self.token
    }

    /// The `Authorization` value for a URL, or nothing if it is outside the approved endpoint.
    pub fn authorization_for(&self, url: &Url) -> Option<String> {
        let within = url.origin() == self.endpoint.origin()
            && url
                .path()
                .strip_prefix(self.endpoint.path().trim_end_matches('/'))
                .is_some_and(|rest| rest.starts_with('/') && !has_dot_segments(rest));
        within.then(|| format!("Bearer {}", self.token))
    }
}

impl fmt::Debug for Credential {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Credential")
            .field("endpoint", &self.endpoint.as_str())
            .field("token", &"<redacted>")
            .finish()
    }
}

/// An HTTP client that never repeats, redirects or reuses anything by itself, because each of
/// those would change what a failed request proves.
pub fn http_client(ca: Option<&Path>) -> reqwest::Client {
    let mut builder = reqwest::Client::builder()
        .no_proxy()
        .no_gzip()
        .http1_only()
        .pool_max_idle_per_host(0)
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(REQUEST_TIMEOUT);
    if let Some(ca) = ca {
        let pem = std::fs::read(ca).expect("Failed to read CA certificate");
        builder = builder
            .tls_certs_only([reqwest::Certificate::from_pem(&pem).expect("Invalid certificate")]);
    }
    builder.build().expect("Failed to build client")
}

/// Whether a server that decodes separators first could resolve this path to a different parent.
fn has_dot_segments(path: &str) -> bool {
    path.to_ascii_lowercase()
        .replace("%2e", ".")
        .replace("%2f", "/")
        .replace("%5c", "/")
        .split('/')
        .any(|segment| segment == "." || segment == "..")
}

/// Whether two logins or addresses are the same. SCIM ignores their case. This doesn't apply any
/// other Unicode normalisation, so a provider that does can cause a hold.
pub fn same_ignoring_case(left: &str, right: &str) -> bool {
    left.to_lowercase() == right.to_lowercase()
}

/// Make attribute names lower case, because SCIM ignores their case. Values stay the same. An
/// object that repeats a name is ambiguous, so it becomes null.
pub fn normalise(value: Value) -> Value {
    match value {
        Value::Object(attributes) => {
            let count = attributes.len();
            let attributes: Map<_, _> = attributes
                .into_iter()
                .map(|(name, value)| (name.to_ascii_lowercase(), normalise(value)))
                .collect();
            if attributes.len() == count {
                attributes.into()
            } else {
                Value::Null
            }
        }
        Value::Array(values) => values.into_iter().map(normalise).collect(),
        value => value,
    }
}

/// A User as the provider returned it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ObservedUser {
    /// The provider's opaque identifier.
    pub id: String,
    pub external_id: Option<String>,
    pub user_name: String,
    pub display_name: Option<String>,
    pub active: Option<bool>,
    /// The addresses in `emails` other than the primary address.
    pub aliases: BTreeSet<String>,
    /// Whether `emails` also contains the primary address.
    pub lists_primary: bool,
    /// Seconds since the epoch by the provider's clock, when reported.
    pub created: Option<i64>,
    /// `meta.version`. For a conditional update use [`Reply::etag`] instead.
    pub version: Option<String>,
}

impl ObservedUser {
    /// This expects the result of [`normalise`].
    fn parse(value: &Value) -> Option<Self> {
        let text = |value: &Value| value.as_str().map(str::to_string);
        let user_name = text(&value["username"])?;
        let meta = &value["meta"];
        let (primary, aliases): (BTreeSet<_>, BTreeSet<_>) = value["emails"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|email| text(&email["value"]))
            .partition(|email| same_ignoring_case(email, &user_name));
        Some(ObservedUser {
            id: text(&value["id"]).filter(|id| !id.is_empty())?,
            external_id: text(&value["externalid"]),
            display_name: text(&value["displayname"]),
            active: value["active"].as_bool(),
            aliases,
            lists_primary: !primary.is_empty(),
            created: meta["created"]
                .as_str()
                .and_then(|created| OffsetDateTime::parse(created, &Rfc3339).ok())
                .map(OffsetDateTime::unix_timestamp),
            version: text(&meta["version"]),

            user_name,
        })
    }
}

/// The result of reading every page of a query.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Lookup {
    pub matches: Vec<ObservedUser>,
    /// Every page arrived and was consistent, and every match satisfies the filter. If there were
    /// several pages then reading them again gave the same result. Without this an empty result
    /// proves nothing.
    pub complete: bool,
    pub pages: usize,
    /// The `Date` of the first page, in seconds since the epoch.
    pub provider_time: Option<i64>,
}

#[derive(Clone, Copy, Debug)]
pub enum Query<'a> {
    ExternalId(&'a str),
    UserName(&'a str),
    All,
}

impl Query<'_> {
    fn filter(self) -> Option<String> {
        // SCIM filters use JSON strings.
        match self {
            Query::ExternalId(value) => Some(format!("externalId eq {}", json!(value))),
            Query::UserName(value) => Some(format!("userName eq {}", json!(value))),
            Query::All => None,
        }
    }

    fn accepts(self, user: &ObservedUser) -> bool {
        match self {
            Query::ExternalId(value) => user.external_id.as_deref() == Some(value),
            Query::UserName(value) => same_ignoring_case(&user.user_name, value),
            Query::All => true,
        }
    }
}

/// What the client knows after attempting to create a User.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum CreateOutcome {
    /// No connection was established, so the request was never sent.
    NotSent,
    /// The provider refused the request.
    Rejected {
        status: u16,
        scim_type: Option<String>,
        /// How many seconds the provider asked the client to wait.
        retry_after: Option<u64>,
    },
    /// The request may have been applied, or may still be.
    Uncertain,
    /// The provider created a User, but it couldn't be read from its location yet.
    Unverified { location: Url },
    /// The provider returned the User that was requested.
    Created { id: String },
}

/// The response to a request that isn't a query.
#[derive(Debug)]
pub struct Reply {
    pub status: StatusCode,
    /// The header, if it is a valid entity tag. Anything else, such as `*`, would change what a
    /// conditional update means.
    pub etag: Option<String>,
    pub location: Option<String>,
    pub retry_after: Option<u64>,
    pub scim_type: Option<String>,
    pub user: Option<ObservedUser>,
    /// With lower case attribute names.
    pub body: Value,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct NewUser {
    pub external_id: String,
    pub login: String,
    pub display_name: String,
    pub aliases: Vec<String>,
}

/// Whether this is exactly one entity tag. In a list, any of them could match.
pub fn is_entity_tag(value: &str) -> bool {
    let opaque = value.strip_prefix("W/").unwrap_or(value);
    opaque
        .strip_prefix('"')
        .and_then(|rest| rest.strip_suffix('"'))
        .is_some_and(|tag| tag.bytes().all(|byte| matches!(byte, 0x21 | 0x23..=0x7e)))
}

/// `Retry-After` is a number of seconds or an HTTP date. This rounds up, so that it never ends
/// early.
pub fn parse_retry_after(value: &str, now: OffsetDateTime) -> Option<u64> {
    value.parse().ok().or_else(|| {
        let date = OffsetDateTime::parse(value, &Rfc2822).ok()?;
        let wait = date - now + Duration::from_nanos(999_999_999);
        Some(wait.whole_seconds().try_into().unwrap_or(0))
    })
}

fn confirm(created: &ObservedUser, external_id: &str, login: &str) -> CreateOutcome {
    if created.external_id.as_deref() == Some(external_id)
        && same_ignoring_case(&created.user_name, login)
    {
        CreateOutcome::Created {
            id: created.id.clone(),
        }
    } else {
        CreateOutcome::Uncertain
    }
}

#[derive(Clone, Debug)]
pub struct ScimClient {
    http: reqwest::Client,
    credential: Credential,
}

impl ScimClient {
    pub fn new(credential: Credential, ca: Option<&Path>) -> Self {
        ScimClient {
            http: http_client(ca),
            credential,
        }
    }

    pub fn endpoint(&self) -> &Url {
        self.credential.endpoint()
    }

    fn url(&self, path: &str) -> Url {
        self.credential.url(path)
    }

    fn request(&self, method: Method, url: Url, correlation_id: Uuid) -> reqwest::RequestBuilder {
        let authorization = self
            .credential
            .authorization_for(&url)
            .expect("The credential is not approved for this URL");
        self.http
            .request(method, url)
            .header(AUTHORIZATION, authorization)
            // An old response proves nothing about the present.
            .header(CACHE_CONTROL, "no-cache")
            .header(CORRELATION_ID, correlation_id.to_string())
    }

    async fn reply(request: reqwest::RequestBuilder) -> Result<Reply, reqwest::Error> {
        // The URL can contain addresses, which must not reach the output.
        let response = request.send().await.map_err(reqwest::Error::without_url)?;
        let header = |name| {
            response
                .headers()
                .get(name)
                .and_then(|value| value.to_str().ok())
                .map(str::to_string)
        };
        let status = response.status();
        let etag = header(ETAG).filter(|etag| is_entity_tag(etag));
        let retry_after = header(RETRY_AFTER)
            .and_then(|value| parse_retry_after(&value, SystemTime::now().into()));
        let location = header(LOCATION);
        // A body that can't be read leaves the user empty.
        let body = normalise(response.json().await.unwrap_or_default());
        Ok(Reply {
            status,
            etag,
            location,
            retry_after,
            scim_type: body["scimtype"].as_str().map(str::to_string),
            user: ObservedUser::parse(&body),
            body,
        })
    }

    /// Send one create request. The body never contains an `id`.
    pub async fn post_user(
        &self,
        user: &NewUser,
        correlation_id: Uuid,
    ) -> Result<Reply, reqwest::Error> {
        let mut body = json!({
            "schemas": [USER_SCHEMA],
            "externalId": user.external_id,
            "userName": user.login,
            "displayName": user.display_name,
            "active": true,
        });
        if !user.aliases.is_empty() {
            body["emails"] = user
                .aliases
                .iter()
                .map(|value| json!({"value": value}))
                .collect();
        }
        Self::reply(
            self.request(Method::POST, self.url("/Users"), correlation_id)
                .header(CONTENT_TYPE, SCIM_JSON)
                .body(body.to_string()),
        )
        .await
    }

    /// Send one create request and reduce the response to what it proves.
    pub async fn create(&self, user: &NewUser, correlation_id: Uuid) -> CreateOutcome {
        match self.post_user(user, correlation_id).await {
            Err(error) if error.is_connect() => CreateOutcome::NotSent,
            Err(_) => CreateOutcome::Uncertain,
            Ok(reply)
                if reply.status.is_client_error()
                    && reply.status != StatusCode::REQUEST_TIMEOUT =>
            {
                CreateOutcome::Rejected {
                    status: reply.status.as_u16(),
                    scim_type: reply.scim_type,
                    retry_after: reply.retry_after,
                }
            }
            Ok(reply) if reply.status == StatusCode::CREATED => {
                match (&reply.user, self.approved_location(&reply)) {
                    (Some(created), _) => confirm(created, &user.external_id, &user.login),
                    (None, Some(location)) => {
                        self.verify(location, &user.external_id, &user.login).await
                    }
                    (None, None) => CreateOutcome::Uncertain,
                }
            }
            Ok(_) => CreateOutcome::Uncertain,
        }
    }

    /// Read a User that the provider created, to find out whether it is the requested one.
    pub async fn verify(&self, location: Url, external_id: &str, login: &str) -> CreateOutcome {
        match self.read_location(location.clone()).await {
            Some(created) => confirm(&created, external_id, login),
            None => CreateOutcome::Unverified { location },
        }
    }

    /// A location elsewhere must not receive the credential.
    fn approved_location(&self, reply: &Reply) -> Option<Url> {
        let location = self.url("/Users").join(reply.location.as_ref()?).ok()?;
        self.credential.authorization_for(&location)?;
        Some(location)
    }

    async fn read_location(&self, location: Url) -> Option<ObservedUser> {
        let reply = Self::reply(self.request(Method::GET, location, Uuid::new_v4()))
            .await
            .ok()?;
        reply.user.filter(|_| reply.status == StatusCode::OK)
    }

    /// The User from a successful create response. The body is optional, but `Location` isn't.
    pub async fn created_user(&self, reply: &Reply) -> Option<ObservedUser> {
        if reply.status != StatusCode::CREATED {
            return None;
        }
        if reply.user.is_some() {
            return reply.user.clone();
        }
        self.read_location(self.approved_location(reply)?).await
    }

    pub async fn get(&self, id: &str) -> Reply {
        Self::reply(self.request(Method::GET, self.user_url(id), Uuid::new_v4()))
            .await
            .expect("Failed to read user")
    }

    fn user_url(&self, id: &str) -> Url {
        // The identifier is opaque, so it must be encoded.
        let mut url = self.url("/Users");
        url.path_segments_mut().expect("Invalid URL").push(id);
        url
    }

    pub async fn patch(&self, id: &str, version: Option<&str>, operations: Value) -> Reply {
        let mut request = self
            .request(Method::PATCH, self.user_url(id), Uuid::new_v4())
            .header(CONTENT_TYPE, SCIM_JSON)
            .body(json!({"schemas": [PATCH_SCHEMA], "Operations": operations}).to_string());
        if let Some(version) = version {
            request = request.header(IF_MATCH, version);
        }
        Self::reply(request).await.expect("Failed to update user")
    }

    async fn filter(&self, filter: &str) -> reqwest::Response {
        let mut url = self.url("/Users");
        url.query_pairs_mut().append_pair("filter", filter);
        self.request(Method::GET, url, Uuid::new_v4())
            .send()
            .await
            .map_err(reqwest::Error::without_url)
            .expect("Failed to query users")
    }

    /// The status of a query with an arbitrary filter.
    pub async fn filter_status(&self, filter: &str) -> StatusCode {
        self.filter(filter).await.status()
    }

    /// The provider's `totalResults` for an arbitrary filter, if it accepted the query.
    pub async fn count_matches(&self, filter: &str) -> Option<u64> {
        let response = self.filter(filter).await;
        if response.status() != StatusCode::OK {
            return None;
        }
        let page = normalise(response.json().await.ok()?);
        page["totalresults"].as_u64()
    }

    /// Read all pages of a query, `page_size` users at a time.
    ///
    /// Pages are offsets into a result that can change between requests. A User can then be
    /// skipped while the total stays the same, so several pages must read the same twice.
    pub async fn lookup(&self, query: Query<'_>, page_size: usize) -> Lookup {
        let mut lookup = self.read_pages(query, page_size).await;
        if lookup.complete && lookup.pages > 1 {
            let again = self.read_pages(query, page_size).await;
            // The order may differ, because SCIM doesn't define one.
            let by_id = |lookup: &Lookup| -> BTreeMap<_, _> {
                let users = lookup.matches.iter().cloned();
                users.map(|user| (user.id.clone(), user)).collect()
            };
            lookup.complete = again.complete && by_id(&again) == by_id(&lookup);
        }
        lookup
    }

    async fn read_pages(&self, query: Query<'_>, page_size: usize) -> Lookup {
        let mut lookup = Lookup {
            matches: Vec::new(),
            complete: false,
            pages: 0,
            provider_time: None,
        };
        let mut ids = BTreeSet::new();
        let mut expected_total = None;

        while lookup.pages < MAX_PAGES {
            let mut url = self.url("/Users");
            {
                let mut pairs = url.query_pairs_mut();
                if let Some(filter) = query.filter() {
                    pairs.append_pair("filter", &filter);
                }
                pairs
                    .append_pair("startIndex", &(lookup.matches.len() + 1).to_string())
                    .append_pair("count", &page_size.to_string());
            }
            let Ok(response) = self.request(Method::GET, url, Uuid::new_v4()).send().await else {
                return lookup;
            };
            // `Age` means that a cache answered without asking the provider.
            if response.status() != StatusCode::OK || response.headers().contains_key(AGE) {
                return lookup;
            }
            if lookup.pages == 0 {
                lookup.provider_time = response
                    .headers()
                    .get(DATE)
                    .and_then(|date| date.to_str().ok())
                    .and_then(|date| OffsetDateTime::parse(date, &Rfc2822).ok())
                    .map(OffsetDateTime::unix_timestamp);
            }
            let Ok(page) = response.json::<Value>().await.map(normalise) else {
                return lookup;
            };
            if !page["schemas"]
                .as_array()
                .is_some_and(|schemas| schemas.iter().any(|schema| schema == LIST_SCHEMA))
            {
                return lookup;
            }
            lookup.pages += 1;

            let Some(total) = page["totalresults"].as_u64() else {
                return lookup;
            };
            if *expected_total.get_or_insert(total) != total {
                return lookup;
            }
            // RFC 7644 allows Resources to be missing only when there are none.
            let resources = match &page["resources"] {
                Value::Array(resources) => resources.as_slice(),
                Value::Null if total == 0 => &[],
                _ => return lookup,
            };
            let received = resources.len();
            // It also requires these two when a page isn't the whole result.
            let start = lookup.matches.len() + 1;
            for (name, expected) in [("startindex", start), ("itemsperpage", received)] {
                match &page[name] {
                    // An empty result can have either start.
                    _ if total == 0 => {}
                    Value::Null if received as u64 == total => {}
                    value if value.as_u64() == Some(expected as u64) => {}
                    _ => return lookup,
                }
            }
            for resource in resources {
                let Some(user) = ObservedUser::parse(resource) else {
                    return lookup;
                };
                if !query.accepts(&user) || !ids.insert(user.id.clone()) {
                    return lookup;
                }
                lookup.matches.push(user);
            }
            if lookup.matches.len() as u64 >= total {
                lookup.complete = lookup.matches.len() as u64 == total;
                return lookup;
            }
            if received == 0 {
                return lookup;
            }
        }
        lookup
    }
}
