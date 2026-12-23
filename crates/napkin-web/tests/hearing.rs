// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A recording in a document, written down (features/brief-audio.clan): the real router in roster
//! mode, in front of a stub relay that takes the upload and hears the file. No test calls a paid
//! service.

mod support;

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::body::{Body, Bytes};
use axum::http::{header, HeaderMap, Request, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::{Extension, Router};
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use base64::Engine as _;
use http_body_util::BodyExt;
use napkin_web::production::{Config, Relay};
use serde_json::{json, Value};
use support::server::{instance, send, server, sign_in, Person, Reply, Server};

const KEY: &str = "a-dev-service-key-of-32-bytes-or-more-xx";
const BRIEF: &str = "ie.napkin.brief-maker";
const NAME: &str = "audio-1700000000000-0.mp3";
const TAPE: &[u8] = b"ID3 not really a recording";
const WORDS: &str =
    "Speaker 1: We want people to pick it on a Tuesday.\nSpeaker 2: And no price cuts.";

#[derive(Default)]
struct Stub {
    base: Mutex<String>,
    /// (method, path, headers, body) of every call, the upload's PUT included.
    seen: Mutex<Vec<(String, String, HeaderMap, Bytes)>>,
    /// What each job has come to; a job made while `next` is set takes it.
    jobs: Mutex<HashMap<String, Value>>,
    next: Mutex<Option<Value>>,
    /// Refuses every call with this.
    refuse: Mutex<Option<(u16, Value)>>,
}

impl Stub {
    fn count(&self, method: &str, path: &str) -> usize {
        let seen = self.seen.lock().unwrap();
        seen.iter()
            .filter(|(m, p, _, _)| m == method && p.starts_with(path))
            .count()
    }
    fn sent(&self, path: &str) -> Value {
        let seen = self.seen.lock().unwrap();
        let (_, _, _, body) = seen
            .iter()
            .rfind(|(m, p, _, _)| m == "POST" && p == path)
            .expect("a call");
        serde_json::from_slice(body).unwrap()
    }
    fn finish(&self, with: Value) {
        for job in self.jobs.lock().unwrap().values_mut() {
            *job = with.clone();
        }
    }
}

fn heard(text: &str) -> Value {
    json!({"state": "completed", "media": {"kind": "audio", "durationS": 125.2, "stills": [],
        "heard": {"text": text, "sheet": "125 s, 2 speakers", "speakers": 2, "language": "en", "check": ["Larkmore"]}}})
}

async fn relay() -> (Arc<Relay>, Arc<Stub>) {
    let stub: Arc<Stub> = Arc::default();
    let s = stub.clone();
    let app = Router::new().fallback(move |req: Request<Body>| {
        let s = s.clone();
        async move { answer(&s, req).await }
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    *stub.base.lock().unwrap() = base.clone();
    (client(&base), stub)
}

fn client(base: &str) -> Arc<Relay> {
    let config = Config::from_vars(true, Some(base), Some(KEY), Some(KEY), None)
        .unwrap()
        .unwrap();
    Arc::new(Relay::with_timeout(config, Duration::from_secs(5)))
}

async fn answer(s: &Stub, req: Request<Body>) -> Response {
    let (parts, body) = req.into_parts();
    let body = body.collect().await.unwrap().to_bytes();
    let (method, path) = (parts.method.to_string(), parts.uri.path().to_string());
    let call = (method.clone(), path.clone(), parts.headers, body.clone());
    s.seen.lock().unwrap().push(call);
    let say = |status: u16, v: Value| {
        (StatusCode::from_u16(status).unwrap(), axum::Json(v)).into_response()
    };
    if path.starts_with("/put/") {
        return StatusCode::OK.into_response();
    }
    if let Some((status, v)) = s.refuse.lock().unwrap().clone() {
        return say(status, v);
    }
    let job = |id: &str, v: &Value| {
        let mut j = json!({"jobId": id, "op": "read", "nextPollS": 2});
        j.as_object_mut()
            .unwrap()
            .extend(v.as_object().unwrap().clone());
        j
    };
    match (method.as_str(), path.as_str()) {
        ("POST", "/api/uploads") => {
            let base = s.base.lock().unwrap().clone();
            say(
                200,
                json!({"exists": false, "putUrl": format!("{base}/put/x"),
                "putHeaders": {"x-amz-checksum-sha256": "sum"}, "url": "https://cdn.test/in/x"}),
            )
        }
        ("POST", "/api/jobs") => {
            let sent: Value = serde_json::from_slice(&body).unwrap();
            let id = sent["jobId"].as_str().unwrap().to_string();
            let first = s.next.lock().unwrap().clone();
            let mut jobs = s.jobs.lock().unwrap();
            let state = jobs
                .entry(id.clone())
                .or_insert(first.unwrap_or(json!({"state": "submitted"})));
            say(201, job(&id, state))
        }
        ("GET", p) => {
            let found = p
                .strip_prefix("/api/jobs/")
                .and_then(|id| Some((id, s.jobs.lock().unwrap().get(id)?.clone())));
            match found {
                Some((id, state)) => say(200, job(id, &state)),
                None => say(
                    404,
                    json!({"error": {"code": "invalid_input", "message": "No job.", "retryable": false}}),
                ),
            }
        }
        _ => say(404, json!({})),
    }
}

/// `relay` mounted as `router_full` mounts it.
fn with(mut s: Server, relay: Option<Arc<Relay>>) -> Server {
    if let Some(r) = relay {
        s.app = s.app.layer(Extension(r));
    }
    s
}

async fn token(s: &Server, p: &Person, doc: &str) -> String {
    let r = p.get(s, &format!("/d/{doc}")).await;
    assert_eq!(r.status, StatusCode::OK);
    r.json()["token"].as_str().unwrap().to_string()
}

async fn ask(s: &Server, token: &str, method: &str, rest: &str, body: &[u8]) -> Reply {
    send(
        s,
        Request::builder()
            .method(method)
            .uri(format!("/s/{token}/{rest}"))
            .header(header::HOST, "studio.test")
            .body(Body::from(body.to_vec()))
            .unwrap(),
    )
    .await
}

async fn hear(s: &Server, token: &str, method: &str, query: &str) -> Value {
    let path = format!("hear-asset?name={NAME}{query}");
    let r = ask(s, token, method, &path, b"").await;
    assert_eq!(r.status, StatusCode::OK, "{:?}", r.body);
    r.json()
}

struct Desk {
    s: Server,
    who: Person,
    doc: String,
    token: String,
}

/// A brief of `visionary@napkin` with the recording uploaded.
async fn desk(relay: Option<Arc<Relay>>) -> Desk {
    let s = with(server(), relay);
    let who = sign_in(&s, "visionary", "napkin").await;
    let doc = instance(&s, &who, BRIEF, "A brief");
    let token = token(&s, &who, &doc).await;
    let up = format!("upload-asset?name={NAME}&agent=human");
    let up = ask(&s, &token, "POST", &up, TAPE).await;
    assert_eq!(up.status, StatusCode::OK);
    Desk { s, who, doc, token }
}

/// The text the middleware would be sent for the recording.
fn sent_to_agents(d: &Desk) -> Value {
    let ws = d.s.ctx.workspace(&d.who.tenant);
    let session = ws
        .session(&napkin_host::DocId::new(d.doc.as_str()))
        .unwrap();
    let mut payload = json!({"task": "draft_brief", "input": {"attachments": [{"name": NAME}]}});
    session.attach_extracted_text(&mut payload);
    payload["input"]["attachments"][0]["text"].clone()
}

#[tokio::test]
async fn a_recording_is_started_then_polled_and_its_words_land_as_the_files_text() {
    let (relay, stub) = relay().await;
    let d = desk(Some(relay)).await;
    assert_eq!(hear(&d.s, &d.token, "GET", "").await["state"], "none");

    let v = hear(&d.s, &d.token, "POST", "&seconds=125.2").await;
    assert_eq!(v["state"], "listening", "{v}");
    assert_eq!(v["poll_s"], 2);
    assert_eq!(hear(&d.s, &d.token, "GET", "").await["state"], "listening");
    assert!(sent_to_agents(&d).is_null());

    // the relay was given the bytes, then asked to hear them, as this person about this document
    let place = stub.sent("/api/uploads");
    assert_eq!(place["mime"], "audio/mpeg");
    assert_eq!(place["bytes"], TAPE.len());
    {
        let seen = stub.seen.lock().unwrap();
        let (_, _, h, body) = seen.iter().find(|(m, ..)| m == "PUT").unwrap();
        assert_eq!(&body[..], TAPE);
        assert_eq!(h["x-amz-checksum-sha256"], "sum");
        assert!(h.get("authorization").is_none() && h.get("x-napkin-user").is_none());
        let (_, _, h, _) = seen.iter().find(|(_, p, ..)| p == "/api/jobs").unwrap();
        let user = h["x-napkin-user"].to_str().unwrap();
        let claims = B64.decode(user.split('.').next().unwrap()).unwrap();
        let c: Value = serde_json::from_slice(&claims).unwrap();
        assert_eq!(c["u"], "visionary@napkin");
        assert_eq!(c["a"], "napkin");
        assert_eq!(c["doc"], d.doc.as_str());
    }
    let job = stub.sent("/api/jobs");
    assert_eq!(job["op"], "read");
    let media = &job["input"]["media"][0];
    assert_eq!(media["kind"], "audio");
    assert_eq!(media["durationS"], 125.2);
    assert_eq!(media["asset"]["sha256"], place["sha256"]);
    assert!(media["hear"]["names"].is_array());

    stub.finish(heard(WORDS));
    let v = hear(&d.s, &d.token, "GET", "").await;
    assert_eq!(v["state"], "heard", "{v}");
    assert_eq!(v["text"], WORDS);
    assert_eq!(v["about"]["seconds"], 125.2);
    assert_eq!(v["about"]["speakers"], 2);
    assert_eq!(v["about"]["check"], json!(["Larkmore"]));
    assert_eq!(sent_to_agents(&d), WORDS);

    // From here the document answers: nothing more is asked of the relay, or paid.
    let asked = stub.seen.lock().unwrap().len();
    assert_eq!(hear(&d.s, &d.token, "GET", "").await["text"], WORDS);
    assert_eq!(hear(&d.s, &d.token, "POST", "").await["state"], "heard");
    assert_eq!(stub.seen.lock().unwrap().len(), asked);
}

#[tokio::test]
async fn starting_twice_is_one_job_and_another_try_is_another() {
    let (relay, stub) = relay().await;
    let d = desk(Some(relay)).await;
    hear(&d.s, &d.token, "POST", "").await;
    hear(&d.s, &d.token, "POST", "").await;
    assert_eq!(stub.jobs.lock().unwrap().len(), 1);
    hear(&d.s, &d.token, "POST", "&try=2").await;
    assert_eq!(stub.jobs.lock().unwrap().len(), 2);
}

#[tokio::test]
async fn the_names_the_document_knows_go_with_it() {
    let (relay, stub) = relay().await;
    let d = desk(Some(relay)).await;
    let ws = d.s.ctx.workspace(&d.who.tenant);
    let session = ws
        .session(&napkin_host::DocId::new(d.doc.as_str()))
        .unwrap();
    let patch = json!({"patch": {"client": "Larkmoor Foods", "project_name": {"value": "Weeknight", "status": "fact"}}, "agent": "human"});
    session.patch_data(&patch.to_string()).unwrap();
    hear(&d.s, &d.token, "POST", "").await;
    assert_eq!(
        stub.sent("/api/jobs")["input"]["media"][0]["hear"]["names"],
        json!(["Larkmoor Foods", "Weeknight"])
    );
}

#[tokio::test]
async fn a_refusal_is_said_and_the_file_and_typing_still_work() {
    let (relay, stub) = relay().await;
    let d = desk(Some(relay)).await;
    // over an hour: said at once, nothing is sent
    let v = hear(&d.s, &d.token, "POST", "&seconds=3700").await;
    assert_eq!(v["state"], "refused");
    assert!(v["message"].as_str().unwrap().contains("1 hour"), "{v}");
    assert_eq!(stub.count("POST", "/"), 0);

    let why = "Your agency has reached its spend limit for this month.";
    *stub.refuse.lock().unwrap() = Some((
        402,
        json!({"error": {"code": "limit_reached", "message": why, "retryable": false}}),
    ));
    let v = hear(&d.s, &d.token, "POST", "").await;
    assert_eq!(
        (&v["state"], &v["message"]),
        (&json!("refused"), &json!(why))
    );
    *stub.refuse.lock().unwrap() = None;

    // a job that failed later says why too, and a recording with no words says that
    *stub.next.lock().unwrap() = Some(json!({"state": "failed", "error":
        {"code": "not_allowed", "message": "Your agency has turned ElevenLabs off.", "retryable": false}}));
    let v = hear(&d.s, &d.token, "POST", "&try=2").await;
    assert_eq!(v["message"], "Your agency has turned ElevenLabs off.");
    *stub.next.lock().unwrap() = Some(heard("  "));
    let v = hear(&d.s, &d.token, "POST", "&try=3").await;
    assert_eq!(v["state"], "refused");
    assert!(v["message"].as_str().unwrap().contains("No words"));

    let file = ask(&d.s, &d.token, "GET", &format!("assets/{NAME}"), b"").await;
    assert_eq!(file.body, TAPE);
    let set = format!("set-asset-text?name={NAME}");
    let typed = br#"{"text": "They want it on a Tuesday."}"#;
    let r = ask(&d.s, &d.token, "POST", &set, typed).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(sent_to_agents(&d), "They want it on a Tuesday.");
}

#[tokio::test]
async fn words_a_person_typed_are_never_replaced_by_a_hearing() {
    let (relay, stub) = relay().await;
    let d = desk(Some(relay)).await;
    hear(&d.s, &d.token, "POST", "").await;
    let set = format!("set-asset-text?name={NAME}");
    ask(
        &d.s,
        &d.token,
        "POST",
        &set,
        br#"{"text": "My own words."}"#,
    )
    .await;
    stub.finish(heard(WORDS));
    let v = hear(&d.s, &d.token, "GET", "").await;
    assert_eq!(v["text"], "My own words.");
    assert_eq!(v["about"]["by"], "person");
    assert_eq!(sent_to_agents(&d), "My own words.");
}

#[tokio::test]
async fn with_no_relay_it_says_so_and_a_relay_that_is_down_is_not_a_failed_hearing() {
    let d = desk(None).await;
    for method in ["POST", "GET"] {
        let v = hear(&d.s, &d.token, method, "").await;
        assert_eq!(v["state"], "off");
        assert!(v["message"]
            .as_str()
            .unwrap()
            .contains("Type what was said"));
    }
    let d = desk(Some(client("http://127.0.0.1:9"))).await;
    let v = hear(&d.s, &d.token, "GET", "").await;
    assert_eq!(
        (&v["state"], &v["lost"]),
        (&json!("listening"), &json!(true))
    );
    let v = hear(&d.s, &d.token, "POST", "").await;
    assert_eq!(v["state"], "refused");
    assert!(!v["message"].as_str().unwrap().contains("Production"));
}

#[tokio::test]
async fn only_a_recording_of_this_document_can_be_heard_and_only_by_its_agency() {
    let (relay, stub) = relay().await;
    let d = desk(Some(relay)).await;
    // another agency cannot open the document, so it has no token for it
    let other = sign_in(&d.s, "planner", "javelin").await;
    let r = other.get(&d.s, &format!("/d/{}", d.doc)).await;
    assert_ne!(r.status, StatusCode::OK);
    // its own document does not hold the file, whatever name it asks for
    let own = instance(&d.s, &other, BRIEF, "Theirs");
    let own = token(&d.s, &other, &own).await;
    // nor does another document of the same agency
    let next = instance(&d.s, &d.who, BRIEF, "Another");
    let next = token(&d.s, &d.who, &next).await;
    for t in [&own, &next] {
        for method in ["POST", "GET"] {
            let r = ask(&d.s, t, method, &format!("hear-asset?name={NAME}"), b"").await;
            assert_eq!(r.status, StatusCode::NOT_FOUND);
        }
        let read = ask(&d.s, t, "GET", &format!("asset-text?name={NAME}"), b"").await;
        assert_eq!(read.status, StatusCode::NOT_FOUND);
    }
    for bad in ["../x.mp3", "notes.pdf", ""] {
        let path = format!("hear-asset?name={bad}");
        let r = ask(&d.s, &d.token, "POST", &path, b"").await;
        assert_eq!(r.status, StatusCode::BAD_REQUEST, "{bad}");
    }
    let r = ask(
        &d.s,
        "nope",
        "POST",
        &format!("hear-asset?name={NAME}"),
        b"",
    )
    .await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    assert_eq!(stub.count("POST", "/"), 0, "the relay was never asked");
}
