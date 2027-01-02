//! A SCIM service provider for the pilot contract, written from RFC 7643, RFC 7644 and RFC 9110.
//!
//! This shares no provider behaviour with [`super::super::fixture`], and nothing with the exporter.
//! It only reuses the HTTPS listener. It is strict: a request that the contract doesn't describe is
//! refused, so an unexpected form can't pass unnoticed. An ingress in front of it sets `Date`.
//!
//! The clock is real, because what the exporter concludes depends on how long it waited.

use super::super::tls::{Server, TestCa};
use hyper::{body::Bytes, Method, Request, Response, StatusCode};
use serde_json::{json, Map, Value};
use std::{
    sync::{Arc, Mutex, MutexGuard},
    time::{Duration, SystemTime},
};
use time::{OffsetDateTime, Weekday};
use url::{form_urlencoded, Url};

pub const BASE_PATH: &str = "/scim/v2/pilot";
const USER: &str = "urn:ietf:params:scim:schemas:core:2.0:User";
const LIST: &str = "urn:ietf:params:scim:api:messages:2.0:ListResponse";
const PATCH: &str = "urn:ietf:params:scim:api:messages:2.0:PatchOp";
const ERROR: &str = "urn:ietf:params:scim:api:messages:2.0:Error";
const MEDIA_TYPE: &str = "application/scim+json";
/// How old the accounts are that exist before the exporter connects.
pub const EXISTING_AGE: Duration = Duration::from_secs(3600);

/// The three forms of an HTTP date in RFC 9110 section 5.6.7. A sender may only use the first.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DateForm {
    Imf,
    Rfc850,
    Asctime,
}

impl DateForm {
    pub const ALL: [DateForm; 3] = [DateForm::Imf, DateForm::Rfc850, DateForm::Asctime];

    pub fn name(self) -> &'static str {
        match self {
            DateForm::Imf => "IMF-fixdate",
            DateForm::Rfc850 => "rfc850-date",
            DateForm::Asctime => "asctime-date",
        }
    }

    pub fn write(self, at: SystemTime) -> String {
        let at = OffsetDateTime::from(at);
        let day = match at.weekday() {
            Weekday::Monday => "Monday",
            Weekday::Tuesday => "Tuesday",
            Weekday::Wednesday => "Wednesday",
            Weekday::Thursday => "Thursday",
            Weekday::Friday => "Friday",
            Weekday::Saturday => "Saturday",
            Weekday::Sunday => "Sunday",
        };
        let month = &at.month().to_string()[..3];
        let (date, year) = (at.day(), at.year());
        let time = format!("{:02}:{:02}:{:02}", at.hour(), at.minute(), at.second());
        match self {
            DateForm::Imf => format!("{}, {date:02} {month} {year:04} {time} GMT", &day[..3]),
            DateForm::Rfc850 => format!("{day}, {date:02}-{month}-{:02} {time} GMT", year % 100),
            DateForm::Asctime => format!("{} {month} {date:2} {time} {year:04}", &day[..3]),
        }
    }
}

/// The `dateTime` of RFC 7643 section 2.3.5, in UTC with whole seconds.
pub fn timestamp(at: SystemTime) -> String {
    let at = OffsetDateTime::from(at);
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z",
        at.year(),
        u8::from(at.month()),
        at.day(),
        at.hour(),
        at.minute(),
        at.second()
    )
}

/// What the ingress adds to every response. The contract wants one current date from a clock that
/// agrees with the provider's, and no cache.
#[derive(Clone, Debug)]
pub struct Ingress {
    pub dates: Vec<DateForm>,
    /// How far the ingress clock is ahead of the provider's, in seconds.
    pub ahead: i64,
    pub age: Option<u32>,
}

impl Default for Ingress {
    fn default() -> Self {
        Ingress {
            dates: vec![DateForm::Imf],
            ahead: 0,
            age: None,
        }
    }
}

pub fn shift(at: SystemTime, seconds: i64) -> SystemTime {
    let by = Duration::from_secs(seconds.unsigned_abs());
    if seconds < 0 {
        at - by
    } else {
        at + by
    }
}

/// What an operator does in the provider's own administration.
#[derive(Clone, Debug)]
pub enum Act {
    /// An account that was there before.
    Add {
        user_name: &'static str,
        active: bool,
    },
    /// Remove an account that Kanidm didn't create, and add another one.
    Replace {
        id: &'static str,
        user_name: &'static str,
    },
    Rename(&'static str, &'static str),
    SetDisplayName(&'static str, &'static str),
    /// An attribute that Kanidm never sends.
    SetNickname(&'static str, &'static str),
    Suspend(&'static str),
    Reinstate(&'static str),
    /// Refuse new and returning accounts. Departures are still accepted.
    CloseGrants,
    OpenGrants,
    /// Refuse suspensions too, such as at a limit for departures.
    CloseDepartures,
    OpenDepartures,
}

impl Act {
    pub fn record(&self) -> Value {
        match self {
            Act::Add { user_name, active } => json!({"adds": user_name, "active": active}),
            Act::Replace { id, user_name } => json!({"removes": id, "adds": user_name}),
            Act::Rename(id, to) => json!({"renames": id, "to": to}),
            Act::SetDisplayName(id, to) => json!({"sets displayName of": id, "to": to}),
            Act::SetNickname(id, to) => json!({"sets nickName of": id, "to": to}),
            Act::Suspend(id) => json!({"suspends": id}),
            Act::Reinstate(id) => json!({"reinstates": id}),
            Act::CloseGrants => json!("closes grants"),
            Act::OpenGrants => json!("opens grants"),
            Act::CloseDepartures => json!("closes departures"),
            Act::OpenDepartures => json!("opens departures"),
        }
    }
}

/// What happens to one request on its way.
#[derive(Clone, Debug)]
pub enum Delivery {
    /// Nothing happens to it. A plan for a later request with the same target can follow.
    Normal,
    /// It never arrives.
    LoseRequest,
    /// The provider commits it, but its response is lost.
    LoseResponse,
    /// The sender gives up, and it arrives when [`Provider::deliver_late`] is called.
    Late,
    /// It is refused before the provider looks at it.
    Refuse {
        status: u16,
        retry_after: Option<u32>,
    },
    /// An operator acts just before it is processed.
    After(Act),
}

/// A planned delivery for the next request with this method and text in its target.
struct Plan {
    method: Method,
    target: &'static str,
    delivery: Delivery,
}

#[derive(Clone)]
struct Resource {
    id: String,
    external_id: Option<String>,
    user_name: String,
    display_name: Option<String>,
    nickname: Option<String>,
    active: bool,
    created: SystemTime,
    modified: SystemTime,
    revision: u32,
}

impl Resource {
    /// A strong entity tag. `meta.version` has the same value, RFC 7643 section 3.1.
    fn version(&self) -> String {
        format!("\"{}.{}\"", self.id, self.revision)
    }

    fn touch(&mut self) {
        self.revision += 1;
        self.modified = SystemTime::now();
    }

    /// Attributes without a value are omitted, RFC 7643 section 2.5.
    fn json(&self, origin: &str) -> Value {
        let mut user = Map::new();
        user.insert("schemas".into(), json!([USER]));
        user.insert("id".into(), json!(self.id));
        for (name, value) in [
            ("externalId", &self.external_id),
            ("displayName", &self.display_name),
            ("nickName", &self.nickname),
        ] {
            if let Some(value) = value {
                user.insert(name.into(), json!(value));
            }
        }
        user.insert("userName".into(), json!(self.user_name));
        user.insert("active".into(), json!(self.active));
        user.insert(
            "meta".into(),
            json!({
                "resourceType": "User",
                "created": timestamp(self.created),
                "lastModified": timestamp(self.modified),
                "location": format!("{origin}{BASE_PATH}/Users/{}", self.id),
                "version": self.version(),
            }),
        );
        Value::Object(user)
    }
}

/// A response before the ingress.
#[derive(Clone, Debug)]
pub struct Answer {
    pub status: u16,
    /// Names in lower case.
    pub headers: Vec<(&'static str, String)>,
    pub body: Option<Value>,
}

impl Answer {
    /// The error response of RFC 7644 section 3.12. `status` is a string there.
    fn error(status: u16, scim_type: Option<&str>) -> Self {
        let mut body = json!({
            "schemas": [ERROR],
            "status": status.to_string(),
            "detail": "synthetic detail",
        });
        if let Some(scim_type) = scim_type {
            body["scimType"] = json!(scim_type);
        }
        Answer {
            status,
            headers: Vec::new(),
            body: Some(body),
        }
    }

    fn user(status: u16, user: &Resource, origin: &str) -> Self {
        Answer {
            status,
            headers: vec![("etag", user.version())],
            body: Some(user.json(origin)),
        }
    }

    pub fn into_http(self) -> Response<Bytes> {
        let mut response = Response::builder().status(self.status);
        for (name, value) in self.headers {
            response = response.header(name, value);
        }
        let mut body = Bytes::new();
        if let Some(value) = self.body {
            response = response.header("content-type", MEDIA_TYPE);
            body = value.to_string().into();
        }
        response.body(body).expect("Invalid response")
    }
}

/// What the provider and its ingress saw, in order.
pub enum Seen {
    Request {
        request: Box<Request<Bytes>>,
        delivery: &'static str,
        /// What the provider answered, whether or not the exporter received it.
        answer: Option<Answer>,
        received: bool,
    },
    /// An operator acted while a request was on its way.
    Interleaved(Act),
    Act(Act),
    DeliveredLate(Answer),
}

type Change = Box<dyn Fn(&mut Resource)>;

struct State {
    users: Vec<Resource>,
    /// How many accounts there ever were. An `id` is never used again, RFC 7643 section 3.1.
    added: usize,
    ingress: Ingress,
    /// RFC 7644 section 3.4.2.4 permits fewer than `count` on a page.
    page_limit: usize,
    grants: bool,
    departures: bool,
    plans: Vec<Plan>,
    late: Option<Request<Bytes>>,
    seen: Vec<Seen>,
}

pub struct Provider {
    server: Server,
    state: Arc<Mutex<State>>,
}

fn lock(state: &Mutex<State>) -> MutexGuard<'_, State> {
    state.lock().expect("The provider panicked")
}

impl Provider {
    pub async fn start(ca: &TestCa, token: &str, ingress: Ingress, page_limit: usize) -> Self {
        let state = Arc::new(Mutex::new(State {
            users: Vec::new(),
            added: 0,
            ingress,
            page_limit,
            grants: true,
            departures: true,
            plans: Vec::new(),
            late: None,
            seen: Vec::new(),
        }));
        let handler = state.clone();
        let authorization = format!("Bearer {token}");
        let server = Server::start(
            ca,
            || true,
            move |request| {
                let response = lock(&handler).receive(request, &authorization);
                async move { response }
            },
        )
        .await;
        Provider { server, state }
    }

    pub fn endpoint(&self) -> Url {
        self.server.url(BASE_PATH)
    }

    pub fn plan(&self, method: Method, target: &'static str, delivery: Delivery) {
        lock(&self.state).plans.push(Plan {
            method,
            target,
            delivery,
        });
    }

    pub fn act(&self, act: Act) {
        let mut state = lock(&self.state);
        state.apply(&act);
        state.seen.push(Seen::Act(act));
    }

    /// A request that the exporter gave up on arrives now.
    pub fn deliver_late(&self) {
        let mut state = lock(&self.state);
        let request = state.late.take().expect("No request is late");
        let answer = state.process(&request);
        state.seen.push(Seen::DeliveredLate(answer));
    }

    pub fn take_seen(&self) -> Vec<Seen> {
        std::mem::take(&mut lock(&self.state).seen)
    }

    /// Every planned delivery happened, and nothing is still late.
    pub fn assert_done(&self) {
        let state = lock(&self.state);
        assert!(state.plans.is_empty(), "A planned delivery never happened");
        assert!(state.late.is_none(), "A late request never arrived");
    }

    /// Every account as the provider has it, without times and locations.
    pub fn accounts(&self) -> Value {
        lock(&self.state)
            .users
            .iter()
            .map(|user| {
                let mut user = user.json("");
                let version = user["meta"]["version"].take();
                if let Some(user) = user.as_object_mut() {
                    user.remove("schemas");
                    user.remove("meta");
                    user.insert("version".into(), version);
                }
                user
            })
            .collect()
    }

    /// How many requests the provider's own policy refused, since [`Self::take_seen`].
    pub fn refusals(&self) -> usize {
        lock(&self.state)
            .seen
            .iter()
            .filter(|seen| {
                matches!(seen, Seen::Request { answer: Some(answer), .. } if answer.status == 403)
            })
            .count()
    }

    /// The accounts with this `externalId`, and whether each is active.
    pub fn reservations(&self, external_id: &str) -> Vec<(String, bool)> {
        lock(&self.state)
            .users
            .iter()
            .filter(|user| user.external_id.as_deref() == Some(external_id))
            .map(|user| (user.id.clone(), user.active))
            .collect()
    }
}

impl State {
    fn find(&mut self, id: &str) -> Option<&mut Resource> {
        self.users.iter_mut().find(|user| user.id == id)
    }

    fn add(
        &mut self,
        external_id: Option<String>,
        user_name: String,
        display_name: Option<String>,
        active: bool,
        created: SystemTime,
    ) -> Resource {
        self.added += 1;
        let user = Resource {
            id: format!("acct-{}", self.added),
            external_id,
            user_name,
            display_name,
            nickname: None,
            active,
            created,
            modified: created,
            revision: 1,
        };
        self.users.push(user.clone());
        user
    }

    fn apply(&mut self, act: &Act) {
        let (id, change): (&str, Change) = match act.clone() {
            Act::Add { user_name, active } => {
                let created = SystemTime::now() - EXISTING_AGE;
                self.add(None, user_name.to_string(), None, active, created);
                return;
            }
            Act::Replace { id, user_name } => {
                let count = self.users.len();
                self.users
                    .retain(|user| user.id != id || user.external_id.is_some());
                assert_eq!(self.users.len() + 1, count, "No such local account");
                let add = Act::Add {
                    user_name,
                    active: true,
                };
                return self.apply(&add);
            }
            Act::CloseGrants => return self.grants = false,
            Act::OpenGrants => return self.grants = true,
            Act::CloseDepartures => return self.departures = false,
            Act::OpenDepartures => return self.departures = true,
            Act::Rename(id, to) => (id, Box::new(move |user| user.user_name = to.to_string())),
            Act::SetDisplayName(id, to) => (
                id,
                Box::new(move |user| user.display_name = Some(to.to_string())),
            ),
            Act::SetNickname(id, to) => (
                id,
                Box::new(move |user| user.nickname = Some(to.to_string())),
            ),
            Act::Suspend(id) => (id, Box::new(|user| user.active = false)),
            Act::Reinstate(id) => (id, Box::new(|user| user.active = true)),
        };
        let user = self.find(id).expect("No such account");
        change(user);
        user.touch();
    }

    fn receive(&mut self, request: Request<Bytes>, authorization: &str) -> Option<Response<Bytes>> {
        let authorized = request
            .headers()
            .get("authorization")
            .is_some_and(|value| value.as_bytes() == authorization.as_bytes());
        if !authorized {
            let mut answer = Answer::error(401, None);
            answer
                .headers
                .push(("www-authenticate", "Bearer".to_string()));
            return Some(answer.into_http());
        }
        let target = request.uri().to_string();
        let planned = self
            .plans
            .iter()
            .position(|plan| plan.method == request.method() && target.contains(plan.target))
            .map(|index| self.plans.remove(index).delivery);
        let (delivery, answer, received) = match planned {
            Some(Delivery::Normal) | None => ("answered", Some(self.process(&request)), true),
            Some(Delivery::LoseRequest) => ("request lost", None, false),
            Some(Delivery::Late) => {
                self.late = Some(request.clone());
                ("request delayed", None, false)
            }
            Some(Delivery::LoseResponse) => ("response lost", Some(self.process(&request)), false),
            Some(Delivery::Refuse {
                status,
                retry_after,
            }) => {
                let mut answer = Answer::error(status, None);
                if let Some(seconds) = retry_after {
                    answer.headers.push(("retry-after", seconds.to_string()));
                }
                ("answered", Some(answer), true)
            }
            Some(Delivery::After(act)) => {
                self.apply(&act);
                self.seen.push(Seen::Interleaved(act));
                ("answered", Some(self.process(&request)), true)
            }
        };
        let response = answer.clone().filter(|_| received).map(|mut answer| {
            let now = shift(SystemTime::now(), self.ingress.ahead);
            for form in &self.ingress.dates {
                answer.headers.push(("date", form.write(now)));
            }
            if let Some(age) = self.ingress.age {
                answer.headers.push(("age", age.to_string()));
            }
            answer.into_http()
        });
        self.seen.push(Seen::Request {
            request: Box::new(request),
            delivery,
            answer,
            received,
        });
        response
    }

    fn process(&mut self, request: &Request<Bytes>) -> Answer {
        let header = |name: &str| {
            let mut values = request.headers().get_all(name).iter();
            let value = values.next().and_then(|value| value.to_str().ok());
            // A repeated header is never what the contract describes.
            value.filter(|_| values.next().is_none())
        };
        let origin = format!("https://{}", header("host").unwrap_or_default());
        let Some(path) = request.uri().path().strip_prefix(BASE_PATH) else {
            return Answer::error(404, None);
        };
        if header("accept") != Some(MEDIA_TYPE) {
            return Answer::error(406, None);
        }
        let body = if request.method() == Method::GET {
            None
        } else {
            if header("content-type") != Some(MEDIA_TYPE) {
                return Answer::error(415, None);
            }
            match serde_json::from_slice::<Value>(request.body()) {
                Ok(Value::Object(body)) => Some(body),
                _ => return Answer::error(400, Some("invalidSyntax")),
            }
        };
        match (request.method(), path, body) {
            (&Method::GET, "/Users", None) => {
                self.list(request.uri().query().unwrap_or_default(), &origin)
            }
            (&Method::POST, "/Users", Some(body)) => self.create(&body, &origin),
            (method, path, body) => {
                let Some(id) = path.strip_prefix("/Users/").map(str::to_string) else {
                    return Answer::error(404, None);
                };
                match (method, self.find(&id).cloned(), body) {
                    (_, None, _) => Answer::error(404, None),
                    (&Method::GET, Some(user), None) => Answer::user(200, &user, &origin),
                    (&Method::PATCH, Some(user), Some(body)) => {
                        self.patch(&user, header("if-match"), &body, &origin)
                    }
                    _ => Answer::error(405, None),
                }
            }
        }
    }

    /// RFC 7644 section 3.4.2, for the filters and the paging of the contract.
    fn list(&self, query: &str, origin: &str) -> Answer {
        let (mut filter, mut start, mut count) = (None, 1_usize, self.page_limit);
        for (name, value) in form_urlencoded::parse(query.as_bytes()) {
            // A negative count means zero, and a start below one means one.
            let number = value.parse::<i64>().ok().map(|n| n.max(0) as usize);
            match (name.as_ref(), number) {
                ("filter", _) => match equality(&value) {
                    Some(found) => filter = Some(found),
                    None => return Answer::error(400, Some("invalidFilter")),
                },
                ("startIndex", Some(number)) => start = number.max(1),
                ("count", Some(number)) => count = number.min(self.page_limit),
                _ => return Answer::error(400, Some("invalidValue")),
            }
        }
        let matches: Vec<_> = self
            .users
            .iter()
            .filter(|user| match &filter {
                None => true,
                Some((Attribute::ExternalId, value)) => user.external_id.as_ref() == Some(value),
                Some((Attribute::UserName, value)) => user.user_name.eq_ignore_ascii_case(value),
            })
            .collect();
        let page: Vec<_> = matches
            .iter()
            .skip(start - 1)
            .take(count)
            .map(|user| user.json(origin))
            .collect();
        let mut body = json!({
            "schemas": [LIST],
            "totalResults": matches.len(),
            "startIndex": start,
            "itemsPerPage": page.len(),
        });
        // `Resources` is only required if there are results.
        if !page.is_empty() {
            body["Resources"] = json!(page);
        }
        Answer {
            status: 200,
            headers: Vec::new(),
            body: Some(body),
        }
    }

    /// RFC 7644 section 3.3.
    fn create(&mut self, body: &Map<String, Value>, origin: &str) -> Answer {
        let known = ["schemas", "externalId", "userName", "displayName", "active"];
        let text = |name: &str| body.get(name).and_then(Value::as_str).map(str::to_string);
        let (Some(external_id), Some(user_name), Some(true)) = (
            text("externalId"),
            text("userName"),
            body.get("active").and_then(Value::as_bool),
        ) else {
            return Answer::error(400, Some("invalidValue"));
        };
        let display_name = match body.get("displayName") {
            None => None,
            Some(Value::String(name)) => Some(name.clone()),
            Some(_) => return Answer::error(400, Some("invalidValue")),
        };
        if body.get("schemas") != Some(&json!([USER]))
            || !body.keys().all(|name| known.contains(&name.as_str()))
        {
            return Answer::error(400, Some("invalidSyntax"));
        }
        if !self.grants {
            return Answer::error(403, None);
        }
        if self.users.iter().any(|user| {
            user.external_id.as_ref() == Some(&external_id)
                || user.user_name.eq_ignore_ascii_case(&user_name)
        }) {
            return Answer::error(409, Some("uniqueness"));
        }
        let user = self.add(
            Some(external_id),
            user_name,
            display_name,
            true,
            SystemTime::now(),
        );
        let mut answer = Answer::user(201, &user, origin);
        answer
            .headers
            .push(("location", format!("{origin}{BASE_PATH}/Users/{}", user.id)));
        answer
    }

    /// RFC 7644 section 3.5.2, for one replacement of `active` or `displayName`.
    fn patch(
        &mut self,
        user: &Resource,
        if_match: Option<&str>,
        body: &Map<String, Value>,
        origin: &str,
    ) -> Answer {
        let operation = match body.get("Operations").and_then(Value::as_array) {
            Some(operations) if body.get("schemas") == Some(&json!([PATCH])) => {
                match operations.as_slice() {
                    [operation] if operation["op"] == "replace" => operation,
                    _ => return Answer::error(400, Some("invalidSyntax")),
                }
            }
            _ => return Answer::error(400, Some("invalidSyntax")),
        };
        // Only a suspension may come without a version, whatever state the account is in.
        let is_suspension = operation["path"] == "active" && operation["value"] == false;
        let mut next = user.clone();
        match (operation["path"].as_str(), &operation["value"]) {
            (Some("active"), Value::Bool(active)) => next.active = *active,
            (Some("displayName"), Value::String(value)) => next.display_name = Some(value.clone()),
            (Some("active" | "displayName"), _) => return Answer::error(400, Some("invalidValue")),
            _ => return Answer::error(400, Some("invalidPath")),
        }
        // RFC 9110 section 13.1.1 compares entity tags exactly. A weak one never matches.
        if if_match.is_some_and(|tag| tag != user.version()) {
            return Answer::error(412, None);
        }
        if if_match.is_none() && !is_suspension {
            return Answer::error(428, None);
        }
        let allowed = match (user.active, next.active) {
            (false, true) => self.grants,
            (true, false) => self.departures,
            _ => true,
        };
        if !allowed {
            return Answer::error(403, None);
        }
        if (next.active, &next.display_name) != (user.active, &user.display_name) {
            next.touch();
        }
        *self.find(&user.id).expect("The account is gone") = next.clone();
        Answer::user(200, &next, origin)
    }
}

enum Attribute {
    ExternalId,
    UserName,
}

/// An `eq` expression of RFC 7644 section 3.4.2.2. Names and operators ignore case, and the value is
/// a JSON string.
fn equality(filter: &str) -> Option<(Attribute, String)> {
    let mut parts = filter.splitn(3, ' ');
    let attribute = match parts.next()?.to_ascii_lowercase().as_str() {
        "externalid" => Attribute::ExternalId,
        "username" => Attribute::UserName,
        _ => return None,
    };
    parts.next().filter(|op| op.eq_ignore_ascii_case("eq"))?;
    Some((attribute, serde_json::from_str(parts.next()?).ok()?))
}

/// The examples of RFC 9110 section 5.6.7, which are one instant in three forms.
#[test]
fn dates_match_the_standard() {
    let at = SystemTime::UNIX_EPOCH + Duration::from_secs(784_111_777);
    for (form, expected) in [
        (DateForm::Imf, "Sun, 06 Nov 1994 08:49:37 GMT"),
        (DateForm::Rfc850, "Sunday, 06-Nov-94 08:49:37 GMT"),
        (DateForm::Asctime, "Sun Nov  6 08:49:37 1994"),
    ] {
        assert_eq!(form.write(at), expected);
    }
    assert_eq!(timestamp(at), "1994-11-06T08:49:37Z");
}

/// What the contract asks of a provider, checked with a plain HTTP client. Neither the exporter nor
/// the client of the other provider tests is involved.
#[tokio::test]
async fn provider_meets_the_contract() {
    let ca = tokio::task::spawn_blocking(TestCa::generate)
        .await
        .expect("Failed to generate CA");
    let provider = Provider::start(&ca, "synthetic", Ingress::default(), 2).await;
    let pem = std::fs::read(ca.certificate_path()).expect("Failed to read CA");
    let http = reqwest::Client::builder()
        .no_proxy()
        .tls_certs_only([reqwest::Certificate::from_pem(&pem).expect("Invalid CA")])
        .build()
        .expect("Failed to build client");
    let call = async |method: Method, target: &str, if_match: Option<&str>, body: Value| {
        let mut request = http
            .request(method, format!("{}{target}", provider.endpoint()))
            .bearer_auth("synthetic")
            .header("accept", MEDIA_TYPE);
        if let Some(tag) = if_match {
            request = request.header("if-match", tag);
        }
        if !body.is_null() {
            request = request
                .header("content-type", MEDIA_TYPE)
                .body(body.to_string());
        }
        let response = request.send().await.expect("No response");
        let status = response.status().as_u16();
        let header = |name: &str| {
            response
                .headers()
                .get(name)
                .and_then(|value| value.to_str().ok())
                .map(str::to_string)
        };
        let headers = (header("etag"), header("location"), header("date"));
        let body: Value = response.json().await.expect("Not JSON");
        (status, headers, body)
    };
    let user = |external_id: &str, user_name: &str| json!({"schemas": [USER], "externalId": external_id, "userName": user_name, "active": true});
    let replace = |path: &str, value: Value| json!({"schemas": [PATCH], "Operations": [{"op": "replace", "path": path, "value": value}]});
    let get = async |target: &str| call(Method::GET, target, None, Value::Null).await;

    // An empty list has no `Resources`, and is a success.
    let (status, _, list) = get("/Users?startIndex=1&count=1").await;
    assert_eq!((status, &list["totalResults"]), (200, &json!(0)));
    assert!(list.get("Resources").is_none());

    let (status, (etag, location, date), created) =
        call(Method::POST, "/Users", None, user("One", "one@example.org")).await;
    assert_eq!(status, 201);
    assert_eq!(created["meta"]["version"], json!(etag));
    assert_eq!(created["meta"]["location"], json!(location));
    assert!(date.is_some_and(|date| date.ends_with(" GMT")));
    let etag = etag.expect("No ETag");
    assert!(etag.starts_with('"') && etag.ends_with('"'));
    for duplicate in [
        user("One", "other@example.org"),
        user("Two", "ONE@example.org"),
    ] {
        let (status, _, error) = call(Method::POST, "/Users", None, duplicate).await;
        assert_eq!((status, &error["scimType"]), (409, &json!("uniqueness")));
        assert_eq!(error["status"], "409");
    }

    // `externalId` is compared exactly, and a login without regard to case.
    for (filter, expected) in [
        ("externalId+eq+%22One%22", 1),
        ("externalId+eq+%22one%22", 0),
        ("userName+eq+%22ONE%40example.org%22", 1),
    ] {
        let (status, _, list) = get(&format!("/Users?filter={filter}")).await;
        assert_eq!((status, &list["totalResults"]), (200, &json!(expected)));
    }
    let (status, _, error) = get("/Users?filter=title+pr").await;
    assert_eq!((status, &error["scimType"]), (400, &json!("invalidFilter")));
    assert_eq!(get("/Users/missing").await.0, 404);
    assert_eq!(get("/Groups").await.0, 404);

    let path = "/Users/acct-1";
    let name = replace("displayName", json!("One"));
    let (status, (fresh, ..), _) = call(Method::PATCH, path, Some(&etag), name.clone()).await;
    assert_eq!(status, 200);
    let fresh = fresh.expect("No ETag");
    assert_ne!(fresh, etag);
    // Neither an old version, a weak one nor none permits an edit, and none of them changes anything.
    let before = provider.accounts();
    let other = replace("displayName", json!("Other"));
    for (tag, expected) in [
        (Some(etag.clone()), 412),
        (Some(format!("W/{fresh}")), 412),
        (None, 428),
    ] {
        let (status, ..) = call(Method::PATCH, path, tag.as_deref(), other.clone()).await;
        assert_eq!(status, expected);
    }
    assert_eq!(provider.accounts(), before);

    // A suspension needs no version, and repeating it changes nothing.
    let suspend = replace("active", json!(false));
    for _ in 0..2 {
        let (status, (etag, ..), body) = call(Method::PATCH, path, None, suspend.clone()).await;
        assert_eq!((status, &body["active"]), (200, &json!(false)));
        assert_eq!(etag.as_deref(), Some("\"acct-1.3\""));
    }

    // Any other change needs one, also while the account is suspended.
    let before = provider.accounts();
    for change in [other, replace("active", json!(true))] {
        assert_eq!(call(Method::PATCH, path, None, change).await.0, 428);
    }
    // A value of the wrong type is an error. So is an account that can't be assigned.
    let mut unnamed = user("Four", "four@example.org");
    unnamed["displayName"] = json!(4);
    let mut unassigned = user("Four", "four@example.org");
    unassigned["externalId"].take();
    for invalid in [unnamed, unassigned] {
        let (status, _, error) = call(Method::POST, "/Users", None, invalid).await;
        assert_eq!((status, &error["scimType"]), (400, &json!("invalidValue")));
    }
    assert_eq!(provider.accounts(), before);

    // Pages are at most two long, and include the suspended account.
    call(Method::POST, "/Users", None, user("Two", "two@example.org")).await;
    // A local account has no `externalId`, and is in the list too.
    provider.act(Act::Add {
        user_name: "local@example.org",
        active: true,
    });
    for (start, expected) in [(1, 2), (3, 1)] {
        let (_, _, list) = get(&format!("/Users?startIndex={start}&count=100")).await;
        assert_eq!(list["totalResults"], 3);
        assert_eq!(
            (&list["startIndex"], &list["itemsPerPage"]),
            (&json!(start), &json!(expected))
        );
        let users = list["Resources"].as_array().expect("No users");
        let local = users.iter().filter(|user| user.get("externalId").is_none());
        assert_eq!(local.count(), usize::from(start == 3));
    }
    let response = http.get(format!("{}/Users", provider.endpoint())).send();
    assert_eq!(
        response.await.expect("No response").status(),
        StatusCode::UNAUTHORIZED
    );
}
