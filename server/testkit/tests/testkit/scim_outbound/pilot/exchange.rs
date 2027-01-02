//! The captured exchange: what is kept of each request and response, and a peer that plays it back.
//!
//! Times, the bearer, correlation UUIDs and the local address differ between runs, so the record has
//! placeholders for them. [`Replay`] has no provider behaviour. It answers each recorded request with
//! the recorded response, puts current times in the placeholders, and accepts no other request.

use super::{
    super::tls::{Server, TestCa},
    provider::{shift, timestamp, Act, Answer, DateForm, Ingress, Seen, BASE_PATH, EXISTING_AGE},
};
use hyper::{body::Bytes, Method, Request, Response};
use serde_json::{json, Map, Value};
use std::{
    collections::{BTreeMap, VecDeque},
    sync::{Arc, Mutex},
    time::SystemTime,
};
use url::Url;
use uuid::Uuid;

const ORIGIN: &str = "<origin>";
const CREATED: &str = "<created>";
const MODIFIED: &str = "<modified>";

/// What is kept of a request. Headers that every request must have are checked and left out.
pub fn request_record(request: &Request<Bytes>, token: &str) -> Value {
    let mut headers: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for (name, value) in request.headers() {
        headers
            .entry(name.to_string())
            .or_default()
            .push(value.to_str().expect("Not text").to_string());
    }
    let mut common = |name: &str| {
        let values = headers.remove(name).unwrap_or_default();
        assert_eq!(values.len(), 1, "{name}");
        values.concat()
    };
    assert_eq!(common("authorization"), format!("Bearer {token}"));
    assert_eq!(common("accept"), "application/scim+json");
    assert_eq!(common("cache-control"), "no-cache");
    assert!(common("host").starts_with("localhost:"));
    assert!(Uuid::parse_str(&common("x-correlation-id")).is_ok());
    let payload = match request.body() {
        body if body.is_empty() => Value::Null,
        body => serde_json::from_slice(body).expect("Not JSON"),
    };
    json!({
        "method": request.method().as_str(),
        "target": request.uri().to_string(),
        "headers": headers,
        "payload": payload,
    })
}

pub fn correlation_id(request: &Request<Bytes>) -> Uuid {
    request.headers()["x-correlation-id"]
        .to_str()
        .ok()
        .and_then(|value| value.parse().ok())
        .expect("No correlation ID")
}

/// Whether a request changes something.
pub fn is_mutation(request: &Request<Bytes>) -> bool {
    request.method() != Method::GET
}

/// The correlation UUID of each request, and whether it could change something.
pub fn requests(seen: &[Seen]) -> Vec<(Uuid, bool)> {
    seen.iter()
        .filter_map(|seen| match seen {
            Seen::Request { request, .. } => Some((correlation_id(request), is_mutation(request))),
            _ => None,
        })
        .collect()
}

/// Update what is known of each account, by its `id`, from one recorded event.
pub fn note_accounts(entry: &Value, accounts: &mut BTreeMap<String, (Option<String>, bool)>) {
    for name in ["response", "withheld_response", "delayed_request_processed"] {
        let body = &entry[name]["body"];
        let users = match body["Resources"].as_array() {
            Some(users) => users.as_slice(),
            None => std::slice::from_ref(body),
        };
        for user in users.iter().filter(|user| user["id"].is_string()) {
            let id = user["id"].as_str().expect("No ID").to_string();
            let external_id = user["externalId"].as_str().map(str::to_string);
            accounts.insert(id, (external_id, user["active"] == true));
        }
    }
    for (act, active) in [("suspends", false), ("reinstates", true)] {
        let account = entry["operator"][act].as_str();
        if let Some(account) = account.and_then(|id| accounts.get_mut(id)) {
            account.1 = active;
        }
    }
}

/// Visit every string, with the name of its attribute.
fn visit(value: &mut Value, name: &str, change: &mut dyn FnMut(&str, &mut String)) {
    match value {
        Value::String(text) => change(name, text),
        Value::Array(values) => values
            .iter_mut()
            .for_each(|value| visit(value, name, change)),
        Value::Object(values) => values
            .iter_mut()
            .for_each(|(name, value)| visit(value, name, change)),
        _ => {}
    }
}

fn answer_record(answer: &Answer, ingress: &Ingress) -> Value {
    let hide = |name: &str, text: &mut String| match name {
        "created" => *text = CREATED.to_string(),
        "lastModified" => *text = MODIFIED.to_string(),
        "location" => {
            let path = text.find(BASE_PATH).expect("Another location");
            assert!(text.starts_with("https://localhost:"));
            text.replace_range(..path, ORIGIN);
        }
        _ => {}
    };
    let mut headers: Map<String, Value> = answer
        .headers
        .iter()
        .map(|(name, value)| (name.to_string(), json!(value)))
        .collect();
    headers.insert("date".into(), json!(describe_dates(ingress)));
    if let Some(age) = ingress.age {
        headers.insert("age".into(), json!(age.to_string()));
    }
    let mut record = json!({"status": answer.status, "headers": headers, "body": answer.body});
    visit(&mut record, "", &mut |name, text| hide(name, text));
    record
}

pub fn record(seen: Seen, token: &str, ingress: &Ingress) -> Value {
    match seen {
        Seen::Request {
            request,
            delivery,
            answer,
            received,
        } => {
            let answer = answer.map(|answer| answer_record(&answer, ingress));
            let name = if received {
                "response"
            } else {
                // Nobody but the provider knows this.
                "withheld_response"
            };
            json!({
                "request": request_record(&request, token),
                "delivery": delivery,
                name: answer,
            })
        }
        Seen::Interleaved(act) => json!({"operator": act.record(), "during_next_request": true}),
        Seen::Act(act) => json!({"operator": act.record()}),
        Seen::DeliveredLate(answer) => {
            json!({"delayed_request_processed": answer_record(&answer, ingress)})
        }
    }
}

/// The dates that the ingress sends, such as `IMF-fixdate +60s` or `IMF-fixdate, IMF-fixdate`.
fn describe_dates(ingress: &Ingress) -> String {
    let skew = if ingress.ahead == 0 {
        String::new()
    } else {
        format!(" {:+}s", ingress.ahead)
    };
    let forms: Vec<_> = ingress
        .dates
        .iter()
        .map(|form| format!("{}{skew}", form.name()))
        .collect();
    forms.join(", ")
}

/// The dates that [`describe_dates`] describes.
fn current_dates(described: &str) -> Vec<String> {
    described
        .split(", ")
        .filter(|date| !date.is_empty())
        .map(|date| {
            let (name, skew) = date.split_once(' ').unwrap_or((date, "0s"));
            let form = DateForm::ALL
                .into_iter()
                .find(|form| form.name() == name)
                .expect("Unknown date form");
            let ahead = skew.trim_end_matches('s').parse().expect("Invalid skew");
            form.write(shift(SystemTime::now(), ahead))
        })
        .collect()
}

struct Script {
    token: String,
    next: VecDeque<Value>,
    played: Vec<Value>,
    /// When the accounts that nobody created here are from. It stays the same in every response.
    existing: SystemTime,
    /// When the replay saw the request that created each account.
    created: BTreeMap<String, SystemTime>,
    requests: Vec<(Uuid, bool)>,
    failure: Option<String>,
}

pub struct Replay {
    server: Server,
    script: Arc<Mutex<Script>>,
}

impl Script {
    /// A successful create counts from when the provider processed it, even if nobody was told.
    fn note_created(&mut self, answer: &Value) {
        if answer["status"] == 201 {
            let id = answer["body"]["id"].as_str().expect("No ID");
            self.created.insert(id.to_string(), SystemTime::now());
        }
    }

    fn respond(&mut self, request: &Request<Bytes>) -> Option<Response<Bytes>> {
        while self
            .next
            .front()
            .is_some_and(|entry| entry["during_next_request"] == true)
        {
            self.played.extend(self.next.pop_front());
        }
        let actual = request_record(request, &self.token);
        match self.next.front() {
            Some(entry) if entry["request"] == actual => {}
            expected => {
                let expected = expected.map_or(&Value::Null, |entry| &entry["request"]);
                self.failure.get_or_insert_with(|| {
                    format!("The exporter sent\n{actual:#}\nwhere the record has\n{expected:#}")
                });
                return None;
            }
        }
        self.requests
            .push((correlation_id(request), is_mutation(request)));
        let entry = self.next.pop_front()?;
        for name in ["response", "withheld_response"] {
            self.note_created(&entry[name]);
        }
        let response = entry.get("response").map(|response| {
            let host = request.headers()["host"].to_str().expect("Not text");
            self.fill(response.clone(), host)
        });
        self.played.push(entry);
        response
    }

    fn fill(&self, mut response: Value, host: &str) -> Response<Bytes> {
        fill_times(&mut response["body"], &|id| {
            timestamp(match id.and_then(|id| self.created.get(id)) {
                Some(created) => *created,
                None => self.existing,
            })
        });
        visit(&mut response, "", &mut |_, text| {
            *text = text.replace(ORIGIN, &format!("https://{host}"));
        });
        let mut http =
            Response::builder().status(response["status"].as_u64().expect("No status") as u16);
        for (name, value) in response["headers"].as_object().expect("No headers") {
            let value = value.as_str().expect("Not text");
            let values = if name == "date" {
                current_dates(value)
            } else {
                vec![value.to_string()]
            };
            for value in values {
                http = http.header(name, value);
            }
        }
        http.header("content-type", "application/scim+json")
            .body(response["body"].to_string().into())
            .expect("Invalid response")
    }
}

/// Fill the times of one account or of a list.
fn fill_times(body: &mut Value, created: &dyn Fn(Option<&str>) -> String) {
    if let Some(users) = body.get_mut("Resources").and_then(Value::as_array_mut) {
        users.iter_mut().for_each(|user| fill_times(user, created));
    } else if body.get("meta").is_some() {
        let time = created(body["id"].as_str());
        body["meta"]["created"] = json!(time);
        body["meta"]["lastModified"] = json!(timestamp(SystemTime::now()));
    }
}

impl Replay {
    pub async fn start(ca: &TestCa, token: &str, exchange: Vec<Value>) -> Self {
        let script = Arc::new(Mutex::new(Script {
            token: token.to_string(),
            next: exchange.into(),
            played: Vec::new(),
            existing: SystemTime::now() - EXISTING_AGE,
            created: BTreeMap::new(),
            requests: Vec::new(),
            failure: None,
        }));
        let handler = script.clone();
        let server = Server::start(
            ca,
            || true,
            move |request| {
                let response = handler
                    .lock()
                    .expect("The replay panicked")
                    .respond(&request);
                async move { response }
            },
        )
        .await;
        Replay { server, script }
    }

    pub fn endpoint(&self) -> Url {
        self.server.url(BASE_PATH)
    }

    fn event(&self, name: &str, expected: Option<Value>) {
        let mut script = self.script.lock().expect("The replay panicked");
        let entry = script.next.pop_front().expect("The record has ended");
        if let Some(expected) = expected {
            assert_eq!(entry[name], expected);
        }
        script.note_created(&entry[name]);
        script.played.push(entry);
    }

    pub fn act(&self, act: &Act) {
        self.event("operator", Some(act.record()));
    }

    pub fn deliver_late(&self) {
        self.event("delayed_request_processed", None);
    }

    /// What was played since the last call, and the correlation UUID of each request with whether it
    /// was a change.
    pub fn take_played(&self) -> (Vec<Value>, Vec<(Uuid, bool)>) {
        let mut script = self.script.lock().expect("The replay panicked");
        if let Some(failure) = &script.failure {
            panic!("{failure}");
        }
        (
            std::mem::take(&mut script.played),
            std::mem::take(&mut script.requests),
        )
    }

    pub fn assert_done(&self) {
        let script = self.script.lock().expect("The replay panicked");
        assert!(script.next.is_empty(), "The exporter stopped too early");
    }
}
