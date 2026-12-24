// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! What each person has seen of the guided tours (features/guided-tours.clan;
//! `docs/contracts/os-layer.md` section 14). Per person, not per tenant, and
//! outside every workspace: `<root>/_prefs/<sha256(person)[..32]>.json`.
//! Every route answers `404` while the runtime flag `tours` is off.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use axum::body::Bytes;
use axum::extract::State;
use axum::routing::get;
use axum::{Extension, Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::error::{ApiError, ApiResult};
use crate::state::AppCtx;
use crate::tenant::{Identity, Mode, Person};

/// The most keys one person keeps, and the largest body a POST may carry.
const MAX_KEYS: usize = 200;
const MAX_BODY: usize = 2048;
const TOOLS: [&str; 5] = ["brief", "research", "ideation", "deck", "prod"];
const SINCE: &str = "tours-since";

/// One writer at a time in this process: read, merge and replace under it.
static WRITE: Mutex<()> = Mutex::new(());

pub fn router() -> Router<Arc<AppCtx>> {
    Router::new().route("/me/tours", get(read).post(mark))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Seen {
    Offered,
    Skipped,
    Done,
}

#[derive(Debug, Serialize, Deserialize)]
struct Mark {
    state: Seen,
    at: String,
}

#[derive(Debug, Serialize, Deserialize)]
struct Prefs {
    v: u32,
    person: String,
    existing: bool,
    created_at: String,
    #[serde(default)]
    tours: BTreeMap<String, Mark>,
}

#[derive(Deserialize)]
struct Body {
    key: String,
    state: Seen,
}

fn off() -> ApiError {
    ApiError::new(404, "Tours are off on this server.")
}

fn now() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

/// `welcome`, `quick:<tool>` or `pro:<tool>:<chapter>` (chapter `[a-z0-9-]{1,40}`).
fn key_ok(k: &str) -> bool {
    if k == "welcome" {
        return true;
    }
    if let Some(t) = k.strip_prefix("quick:") {
        return TOOLS.contains(&t);
    }
    let Some(rest) = k.strip_prefix("pro:") else {
        return false;
    };
    let Some((tool, chapter)) = rest.split_once(':') else {
        return false;
    };
    TOOLS.contains(&tool)
        && (1..=40).contains(&chapter.len())
        && chapter
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// The file's name is a hash of the person, never the person.
fn file_for(root: &Path, person: &str) -> PathBuf {
    let digest = Sha256::digest(person.as_bytes());
    let hex: String = digest.iter().take(16).map(|b| format!("{b:02x}")).collect();
    root.join("_prefs").join(format!("{hex}.json"))
}

/// When tours first ran here; written once, the first time a route runs with the flag on.
fn since(root: &Path) -> std::io::Result<String> {
    let path = root.join("_prefs").join(SINCE);
    if let Ok(s) = std::fs::read_to_string(&path) {
        let s = s.trim();
        if !s.is_empty() {
            return Ok(s.to_string());
        }
    }
    let at = now();
    replace(&path, at.as_bytes())?;
    tracing::info!(target: "napkin_web::tours", at = %at, "tours since");
    Ok(at)
}

/// Write beside, then rename over: a reader sees the old file or the new one.
fn replace(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let dir = path.parent().expect("a file under _prefs");
    std::fs::create_dir_all(dir)?;
    let tmp = dir.join(format!(".tmp-{}-{}", std::process::id(), now_nanos()));
    std::fs::write(&tmp, bytes)?;
    std::fs::rename(&tmp, path).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })
}

fn now_nanos() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos())
}

/// Decided once, when the person's file is made: someone who was already
/// here before tours began must not be ambushed by the welcome.
fn existing(identity: &Identity, person: &str, since: &str) -> bool {
    let Mode::Accounts { provider, .. } = &identity.mode else {
        return false;
    };
    // Accounts with no list to tell new from old: never ambush.
    let Some(people) = provider.people() else {
        return true;
    };
    let book = people.book();
    // Not on the list (an admin, say): they were here.
    let Some(rec) = book.person(person) else {
        return true;
    };
    if rec.claimable {
        return false;
    }
    let (Ok(added), Ok(since)) = (
        chrono::DateTime::parse_from_rfc3339(&rec.added_at),
        chrono::DateTime::parse_from_rfc3339(since),
    ) else {
        return true;
    };
    added < since
}

fn view(p: &Prefs) -> Value {
    let seen: BTreeMap<&str, Seen> = p.tours.iter().map(|(k, m)| (k.as_str(), m.state)).collect();
    json!({ "on": true, "existing": p.existing, "seen": seen })
}

fn io(e: std::io::Error) -> ApiError {
    tracing::warn!(target: "napkin_web::tours", error = %e, "the tours store failed");
    ApiError::new(500, "Could not keep that. Try again.")
}

/// The person's prefs: read, or made now (and written) when there are none.
/// Caller holds [`WRITE`].
fn load(root: &Path, identity: &Identity, person: &str) -> ApiResult<(PathBuf, Prefs, bool)> {
    let since = since(root).map_err(io)?;
    let path = file_for(root, person);
    // A file we cannot read is treated as lost: they were here, so never ambush.
    let found = std::fs::read(&path)
        .ok()
        .and_then(|b| serde_json::from_slice::<Prefs>(&b).ok());
    match found {
        Some(p) => Ok((path, p, false)),
        None => {
            let existing = path.exists() || existing(identity, person, &since);
            let p = Prefs {
                v: 1,
                person: person.to_string(),
                existing,
                created_at: now(),
                tours: BTreeMap::new(),
            };
            Ok((path, p, true))
        }
    }
}

fn save(path: &Path, p: &Prefs) -> ApiResult<()> {
    let bytes = serde_json::to_vec(p).expect("prefs serialise");
    replace(path, &bytes).map_err(io)
}

async fn read(
    State(ctx): State<Arc<AppCtx>>,
    Extension(identity): Extension<Arc<Identity>>,
    Extension(Person(person)): Extension<Person>,
) -> ApiResult<Json<Value>> {
    if !ctx.flags.read().tours {
        return Err(off());
    }
    let root = ctx.root().to_path_buf();
    crate::timing::blocking(crate::timing::Lane::Free, move || {
        let _g = WRITE.lock().unwrap_or_else(|e| e.into_inner());
        let (path, p, fresh) = load(&root, &identity, &person)?;
        if fresh {
            save(&path, &p)?;
        }
        Ok(Json(view(&p)))
    })
    .await
}

async fn mark(
    State(ctx): State<Arc<AppCtx>>,
    Extension(identity): Extension<Arc<Identity>>,
    Extension(Person(person)): Extension<Person>,
    body: Bytes,
) -> ApiResult<Json<Value>> {
    if !ctx.flags.read().tours {
        return Err(off());
    }
    if body.len() > MAX_BODY {
        return Err(ApiError::new(400, "That request is too large."));
    }
    let b: Body = serde_json::from_slice(&body).map_err(|_| {
        ApiError::new(
            400,
            "Send {key, state}, with a state of offered, skipped or done.",
        )
    })?;
    if !key_ok(&b.key) {
        return Err(ApiError::new(400, "That is not a tour key."));
    }
    let root = ctx.root().to_path_buf();
    crate::timing::blocking(crate::timing::Lane::Free, move || {
        let _g = WRITE.lock().unwrap_or_else(|e| e.into_inner());
        let (path, mut p, _) = load(&root, &identity, &person)?;
        match p.tours.get_mut(&b.key) {
            Some(m) => {
                if b.state > m.state {
                    *m = Mark {
                        state: b.state,
                        at: now(),
                    };
                }
            }
            None => {
                if p.tours.len() >= MAX_KEYS {
                    return Err(ApiError::new(
                        400,
                        "Too many tours are kept for one person.",
                    ));
                }
                p.tours.insert(
                    b.key,
                    Mark {
                        state: b.state,
                        at: now(),
                    },
                );
            }
        }
        save(&path, &p)?;
        Ok(Json(view(&p)))
    })
    .await
}
