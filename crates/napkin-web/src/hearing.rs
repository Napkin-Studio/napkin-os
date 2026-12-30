// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A recording in a document, written down (features/brief-audio.clan).
//!
//! `POST /s/{token}/hear-asset?name=&seconds=&try=` starts it: the file goes to the relay as an
//! upload, then as a `read` job with `hear`. `GET` with the same `name` and `try` says how it is
//! going. A hearing can take minutes, so neither waits for it. When the relay has the words they are
//! kept as the file's extracted text ([`napkin_host::ops::edit::set_asset_text`]), where every agent
//! already reads a file's words; the page never sends them.
//!
//! Who may: the token names one document, its tenant and the person, so only a file in that document
//! can be named, and the relay is asked as that person of that agency.
//!
//! Nothing is kept here. The job's id is made from the document, the file's bytes and the try, so
//! the same question is the same job after a restart or in another tab, and the relay never pays
//! twice for one id. Every answer is a 200 with a `state` the page can show:
//!
//! * `heard`: `{text, about}`, the words now in the document (a person's own words count).
//! * `listening`: ask again in `poll_s`. `lost: true` when the relay could not be asked just now.
//! * `refused`: `message` says why, in words for a person. The file stays.
//! * `off`: no relay here, or nobody signed in. `message` says so.
//! * `none`: nothing has been started for this try.

use std::sync::Arc;

use axum::body::Bytes;
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode};
use napkin_host::routes::query_param;
use napkin_host::{Ctx, HostResponse, Session};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::auth::Account;
use crate::production::Relay;
use crate::relay_client::Answer;
use crate::timing::{blocking, Lane};
use crate::tokens::Grant;

/// The largest file the relay takes (relay-api `UploadRequest.bytes`).
pub const MAX_BYTES: usize = 32 * 1024 * 1024;
/// The longest recording the relay has written down.
const MAX_SECONDS: f64 = 3600.0;
/// The most names sent, and the longest one (relay-api `hear.names`).
const MAX_NAMES: usize = 50;
const MAX_NAME_CHARS: usize = 50;

const OFF: &str = "Listening is not set up here. Type what was said.";
const NOT_NOW: &str = "Listening is not available right now. Try again, or type what was said.";
const NOT_ALLOWED: &str = "Listening is not turned on for your agency. Type what was said.";
const NO_WORDS: &str = "No words were heard in it. Type what matters in it.";
const TOO_BIG: &str = "This recording is over 32 MB, too big to listen to. Add a shorter or smaller one, or type what was said.";
const TOO_LONG: &str = "This recording is longer than 1 hour, the most that can be listened to. Cut it into shorter parts and add those, or type what was said.";

fn say(state: &str, message: &str) -> HostResponse {
    HostResponse::json(
        200,
        &json!({"ok": true, "state": state, "message": message}),
    )
}

fn listening(poll_s: u64, lost: bool) -> HostResponse {
    HostResponse::json(
        200,
        &json!({"ok": true, "state": "listening", "poll_s": poll_s.clamp(1, 30), "lost": lost}),
    )
}

/// `words` is `asset_text`'s answer, with text in it.
fn heard(words: &Value) -> HostResponse {
    HostResponse::json(
        200,
        &json!({"ok": true, "state": "heard", "text": words["text"], "about": words["about"]}),
    )
}

/// What the relay is asked as: the ids of one hearing, all made from what it is about.
struct Ask {
    name: String,
    mime: &'static str,
    seconds: f64,
    job: String,
    project: String,
    media: String,
    nonce: String,
}

/// `<prefix>_` and 26 characters of the relay's id alphabet, from a hash of `parts`.
fn made_id(prefix: &str, parts: &[&str]) -> String {
    const ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
    let hash = Sha256::digest(parts.join("\n").as_bytes());
    let tail: String = hash[..26]
        .iter()
        .map(|b| ALPHABET[(b & 31) as usize] as char)
        .collect();
    format!("{prefix}_{tail}")
}

impl Ask {
    fn new(grant: &Grant, name: &str, sha: &str, seconds: f64, attempt: u32) -> Self {
        let (tenant, doc) = (grant.tenant.as_str(), grant.doc.as_str());
        let attempt = attempt.to_string();
        let job = made_id("job", &[tenant, doc, name, sha, &attempt]);
        Self {
            name: name.to_string(),
            mime: match name.rsplit('.').next().map(str::to_ascii_lowercase) {
                Some(e) if e == "wav" => "audio/wav",
                Some(e) if e == "m4a" => "audio/mp4",
                _ => "audio/mpeg",
            },
            seconds,
            nonce: job.clone(),
            job,
            project: made_id("proj", &[tenant, doc]),
            media: made_id("media", &[tenant, doc, name, sha]),
        }
    }

    fn request(&self, sha: &str, url: &Value, names: &[String]) -> Value {
        json!({
            "contractVersion": "3",
            "jobId": self.job,
            "op": "read",
            "parentIds": [],
            "projectId": self.project,
            "nonce": self.nonce,
            "purpose": "read",
            "node": {"kind": "media", "id": self.media},
            "input": {"media": [{
                "id": self.media,
                "kind": "audio",
                "asset": {"sha256": sha, "url": url, "mime": self.mime},
                "fileName": self.name.chars().take(200).collect::<String>(),
                "durationS": self.seconds,
                "hear": {"names": names},
            }]},
        })
    }
}

/// The names a listener should spell right, from what the document already knows: its client, the
/// name it was given, and the brands attached to it.
fn names(session: &Session) -> Vec<String> {
    let data = session
        .document_now()
        .map(|d| d["data"].clone())
        .unwrap_or_default();
    names_in(session.open_client().map(|c| c.name), &data)
}

fn names_in(client: Option<String>, data: &Value) -> Vec<String> {
    // a field may be plain or in the {value, status} envelope
    let plain = |v: &Value| v.get("value").unwrap_or(v).as_str().map(str::to_string);
    let mut found = vec![client, plain(&data["client"]), plain(&data["project_name"])];
    for up in data["upstream"]
        .as_object()
        .into_iter()
        .flat_map(|m| m.values())
    {
        found.push(plain(&up["name"]));
        found.push(plain(&up["client"]));
        found.push(plain(&up["brand"]).or_else(|| plain(&up["brand"]["name"])));
    }
    let mut out: Vec<String> = Vec::new();
    for n in found.into_iter().flatten() {
        let n = n.split_whitespace().collect::<Vec<_>>().join(" ");
        let fits = !n.is_empty() && n.chars().count() <= MAX_NAME_CHARS;
        if fits && !out.iter().any(|o| o.eq_ignore_ascii_case(&n)) {
            out.push(n);
        }
    }
    out.truncate(MAX_NAMES);
    out
}

/// Why the relay said no, for the person who added the recording. Its own words where they are
/// about the recording (too long, over the cap, ElevenLabs turned off); ours where they would be
/// about Production, a setting or this server.
fn refused(error: &Value) -> HostResponse {
    let said = error["message"].as_str().unwrap_or("").trim();
    let words = match error["code"].as_str().unwrap_or("") {
        "flag_off" => NOT_ALLOWED,
        "unauthorised" | "timeout" | "internal" | "conflict" => NOT_NOW,
        "provider_unavailable" if error["retryable"].as_bool() != Some(false) => NOT_NOW,
        // a relay of another build: its words name fields, not the recording
        "invalid_input" if said.starts_with("Invalid ") => NOT_NOW,
        _ if said.is_empty() => NOT_NOW,
        _ => said,
    };
    say("refused", words)
}

fn error_of(a: &Answer) -> Value {
    a.json().map(|v| v["error"].clone()).unwrap_or_default()
}

/// `/hear-asset`: see the module's words.
pub async fn hear(
    method: &Method,
    query: &str,
    grant: &Grant,
    relay: Option<Arc<Relay>>,
    acting: Ctx,
    session: Arc<Session>,
) -> HostResponse {
    let name = query_param(query, "name").unwrap_or_default();
    // Only a recording in this document; a person's words, or an earlier hearing's, are the answer.
    let now = {
        let (session, name) = (session.clone(), name.clone());
        blocking(Lane::Free, move || {
            let words = session.asset_text(&name)?;
            Ok::<_, napkin_host::HostError>((session.recording_sha(&name), words))
        })
        .await
    };
    let (sha, words) = match now {
        Ok((sha, words)) => (sha.unwrap_or_default(), words),
        Err(e) => return e.into(),
    };
    if words["text"].is_string() {
        return heard(&words);
    }
    let name = words["name"].as_str().unwrap_or_default().to_string();
    // The person the grant names, if that is an account of the grant's own agency.
    let account = Account::parse_username(&grant.person)
        .filter(|(_, agency)| crate::tenant::TenantId::of_agency(agency) == grant.tenant)
        .map(|(username, agency)| Account {
            username,
            agency,
            name: None,
        });
    let (Some(relay), Some(account)) = (relay, account) else {
        return say("off", OFF);
    };
    let number = |key: &str| query_param(query, key).and_then(|v| v.parse::<f64>().ok());
    let seconds = number("seconds")
        .filter(|s| s.is_finite() && *s > 0.0)
        .unwrap_or(0.0);
    if seconds > MAX_SECONDS && *method == Method::POST {
        return say("refused", TOO_LONG);
    }
    let attempt = number("try").unwrap_or(1.0).clamp(1.0, 99.0) as u32;
    let ask = Ask::new(grant, &name, &sha, seconds, attempt);
    let job_id = ask.job.clone();
    let asked = if *method == Method::POST {
        start(&relay, &account, grant, ask, session.clone()).await
    } else {
        let path = format!("/api/jobs/{job_id}");
        Ok(call(&relay, &account, grant, Method::GET, &path, None).await)
    };
    let a = match asked {
        Ok(a) => a,
        Err(said) => return said,
    };
    if !a.status.is_success() {
        if *method == Method::GET {
            if a.status == StatusCode::NOT_FOUND {
                return HostResponse::json(200, &json!({"ok": true, "state": "none"}));
            }
            // The hearing itself may be going well: only this question went unanswered.
            if a.status.is_server_error() || a.status == StatusCode::TOO_MANY_REQUESTS {
                return listening(5, true);
            }
        }
        return refused(&error_of(&a));
    }
    let job = a.json().unwrap_or_default();
    if job["jobId"].as_str() != Some(job_id.as_str()) {
        return say("refused", NOT_NOW);
    }
    match job["state"].as_str().unwrap_or("") {
        "completed" => land(&job["media"], &name, acting, session).await,
        "failed" | "cancelled" | "uncertain" => refused(&job["error"]),
        _ => listening(job["nextPollS"].as_u64().unwrap_or(3), false),
    }
}

async fn call(
    relay: &Relay,
    account: &Account,
    grant: &Grant,
    method: Method,
    path: &str,
    body: Option<Value>,
) -> Answer {
    let mut headers = HeaderMap::new();
    if body.is_some() {
        headers.insert("content-type", HeaderValue::from_static("application/json"));
    }
    let body = body.map_or_else(Bytes::new, |b| Bytes::from(b.to_string()));
    let doc = Some(grant.doc.as_str());
    relay
        .client
        .call(account, doc, method, path, &headers, body)
        .await
}

/// About how long a file is, when the page could not say: a WAV names its bytes a second; an MP3 or
/// M4A is taken as 64 kbit/s, a voice note's rate, so a guess is long rather than short.
fn guess_seconds(bytes: &[u8], mime: &str) -> f64 {
    let rate = match (mime, bytes.get(28..32)) {
        ("audio/wav", Some(r)) => u32::from_le_bytes([r[0], r[1], r[2], r[3]]).max(8000),
        _ => 8000,
    };
    (bytes.len() as f64 / f64::from(rate)).clamp(1.0, MAX_SECONDS)
}

/// Give the relay the file and ask for it to be read. `Err` is an answer for the page.
async fn start(
    relay: &Relay,
    account: &Account,
    grant: &Grant,
    ask: Ask,
    session: Arc<Session>,
) -> Result<Answer, HostResponse> {
    let (bytes, sha, names) = {
        let name = ask.name.clone();
        blocking(Lane::Free, move || {
            let (_, bytes) = session.serve_asset(&name)?;
            let sha = format!("sha256:{}", crate::relay_client::body_hash(&bytes));
            Ok::<_, napkin_host::HostError>((bytes, sha, names(&session)))
        })
        .await
        .map_err(HostResponse::from)?
    };
    if bytes.len() > MAX_BYTES {
        return Err(say("refused", TOO_BIG));
    }
    // The relay holds money for the length it is told, so a page that could not measure it never says 0.
    let ask = Ask {
        seconds: if ask.seconds > 0.0 {
            ask.seconds
        } else {
            guess_seconds(&bytes, ask.mime)
        },
        ..ask
    };
    let want = json!({"sha256": sha, "mime": ask.mime, "bytes": bytes.len()});
    let place = call(
        relay,
        account,
        grant,
        Method::POST,
        "/api/uploads",
        Some(want),
    )
    .await;
    if !place.status.is_success() {
        return Err(refused(&error_of(&place)));
    }
    let place = place.json().unwrap_or_default();
    if place["exists"].as_bool() != Some(true) {
        let sent = match place["putUrl"].as_str() {
            Some(url) => {
                let client = &relay.client;
                client.put(url, ask.mime, &place["putHeaders"], bytes).await
            }
            None => false,
        };
        if !sent {
            return Err(say("refused", NOT_NOW));
        }
    }
    let job = ask.request(&sha, &place["url"], &names);
    Ok(call(relay, account, grant, Method::POST, "/api/jobs", Some(job)).await)
}

/// The words came back: keep them in the document, once.
async fn land(media: &Value, name: &str, acting: Ctx, session: Arc<Session>) -> HostResponse {
    let Some(got) = media.get("heard").filter(|h| h.is_object()) else {
        return say("refused", NOT_NOW);
    };
    let text = got["text"].as_str().unwrap_or("").trim().to_string();
    if text.is_empty() {
        return say("refused", NO_WORDS);
    }
    let about = json!({
        "seconds": media["durationS"],
        "speakers": got["speakers"],
        "language": got["language"],
        "check": got["check"],
    });
    let name = name.to_string();
    let kept = blocking(Lane::Write, move || {
        session.set_asset_text_as(&acting, &name, &text, Some(&about))
    })
    .await;
    match kept {
        Ok(done) => heard(&done.reply),
        // Something else wrote the document at the same moment: the next look lands it.
        Err(e) if e.status == 409 => listening(1, false),
        Err(e) => e.into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn grant(agency: &str, doc: &str) -> Grant {
        Grant {
            tenant: crate::tenant::TenantId::of_agency(agency),
            person: format!("planner@{agency}"),
            doc: napkin_host::DocId::new(doc),
        }
    }

    #[test]
    fn a_hearing_is_the_same_job_for_the_same_file_and_try_and_no_other() {
        let id = |agency, doc, name, sha, n| Ask::new(&grant(agency, doc), name, sha, 0.0, n).job;
        let one = id("napkin", "d1", "a.mp3", "x", 1);
        assert_eq!(one, id("napkin", "d1", "a.mp3", "x", 1));
        assert_eq!(one.len(), "job_".len() + 26);
        assert!(!one["job_".len()..].contains(['I', 'L', 'O', 'U']));
        for other in [
            id("javelin", "d1", "a.mp3", "x", 1),
            id("napkin", "d2", "a.mp3", "x", 1),
            id("napkin", "d1", "b.mp3", "x", 1),
            id("napkin", "d1", "a.mp3", "y", 1),
            id("napkin", "d1", "a.mp3", "x", 2),
        ] {
            assert_ne!(one, other);
        }
    }

    /// The request is the contract's: the same keys as its example, at every level that matters.
    #[test]
    fn the_job_is_asked_for_as_the_contract_shows() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../production-tool/contracts/examples/job-request.read-hear.json");
        let example: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        let ask = Ask::new(&grant("napkin", "d1"), "a.m4a", "x", 12.0, 1);
        let ours = ask.request("sha256:00", &json!("https://cdn.test/x"), &["Maya".into()]);
        let keys = |v: &Value| {
            let mut k: Vec<String> = v.as_object().unwrap().keys().cloned().collect();
            k.retain(|k| k != "title"); // optional
            k.sort();
            k
        };
        assert_eq!(keys(&ours), keys(&example));
        for at in [
            "/node",
            "/input",
            "/input/media/0",
            "/input/media/0/asset",
            "/input/media/0/hear",
        ] {
            assert_eq!(
                keys(ours.pointer(at).unwrap()),
                keys(example.pointer(at).unwrap()),
                "{at}"
            );
        }
        for at in [
            "/op",
            "/contractVersion",
            "/purpose",
            "/node/kind",
            "/input/media/0/kind",
        ] {
            assert_eq!(ours.pointer(at), example.pointer(at), "{at}");
        }
    }

    #[test]
    fn the_names_are_the_client_the_project_and_the_brands_attached_each_once() {
        let data = json!({
            "client": {"value": "larkmoor foods", "status": "fact"},
            "project_name": "Weeknight",
            "upstream": {
                "b1": {"name": "Original", "brand": {"name": "Tern Tea"}},
                "b2": {"client": "x".repeat(51)},
            },
        });
        assert_eq!(
            names_in(Some("Larkmoor Foods".into()), &data),
            ["Larkmoor Foods", "Weeknight", "Original", "Tern Tea"]
        );
        assert!(names_in(None, &Value::Null).is_empty());
    }

    #[test]
    fn a_length_nobody_measured_is_guessed_never_zero() {
        let mut wav = vec![0u8; 44 + 64_000];
        wav[28..32].copy_from_slice(&32_000u32.to_le_bytes());
        assert_eq!(guess_seconds(&wav, "audio/wav").round(), 2.0);
        assert_eq!(guess_seconds(&[0; 80_000], "audio/mpeg"), 10.0);
        assert_eq!(guess_seconds(b"x", "audio/mp4"), 1.0);
    }

    #[test]
    fn a_refusal_is_in_words_for_the_person_who_added_the_recording() {
        let said = |code: &str, message: &str, retryable: bool| {
            let r = refused(&json!({"code": code, "message": message, "retryable": retryable}));
            let v: Value = serde_json::from_slice(&r.body).unwrap();
            assert_eq!(v["state"], "refused");
            v["message"].as_str().unwrap().to_string()
        };
        let long = "This recording is longer than an hour. Cut it and add it again.";
        assert_eq!(said("invalid_input", long, false), long);
        assert_eq!(
            said(
                "not_allowed",
                "Your agency has turned ElevenLabs off.",
                false
            ),
            "Your agency has turned ElevenLabs off."
        );
        assert_eq!(
            said(
                "invalid_input",
                "Invalid JobRequest: input.media.0: 'hear' was unexpected",
                false
            ),
            NOT_NOW
        );
        assert_eq!(
            said(
                "provider_unavailable",
                "The Production Tool could not be reached.",
                true
            ),
            NOT_NOW
        );
        assert_eq!(said("flag_off", "Production is off.", false), NOT_ALLOWED);
        assert_eq!(said("", "", false), NOT_NOW);
    }
}
