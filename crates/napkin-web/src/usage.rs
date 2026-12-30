// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! What each agency spends on AI each month, and its cap (features/spend-caps.clan).
//!
//! The middleware prices every job's model calls and searches and reports each
//! job's running total here (`POST /internal/usage`, the shared key as a bearer
//! token). It cannot say on its own whose job it was: the web server signs the
//! agency and the person into the `X-Napkin-Scope` header of every middleware
//! request it sends, and the middleware hands that token back with the job's
//! figures. A token whose signature fails is not counted.
//!
//! On the data volume, outside every workspace:
//!
//! ```text
//! <data>/_usage/caps.json                   each agency's monthly cap and the month's top-ups
//! <data>/_usage/<YYYY-MM>/<agency>.jsonl    one line per report: job, person, task, usd, at
//! <data>/_usage/changes.jsonl               one line per cap or top-up change: when, who, what
//! ```
//!
//! A job's figure is its running total, so a job counts once at its highest
//! figure however many times it is reported; it counts in the month it
//! started. An agency with no cap is not limited. At its cap (plus the
//! month's top-ups) it can start nothing new: every new AI job is refused
//! and running ones finish. No cap ever applies to an admin or to anyone in
//! the Napkin agency ([`exempt`]). Money is shown to the admin only;
//! everyone else is told the state of their allowance in words.

use std::collections::{BTreeMap, HashMap};
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use axum::extract::{Path as UrlPath, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Extension, Json, Router};
use base64::Engine;
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::Sha256;

mod credits;
pub use credits::{
    out_message, Addition, Pack, Rate, Settings as CreditSettings, Wallet, LOW_CREDITS,
};

use crate::auth::Account;
use crate::people::is_admin;
use crate::state::AppCtx;

const B64URL: base64::engine::GeneralPurpose = base64::engine::general_purpose::URL_SAFE_NO_PAD;

/// The agency whose people are never capped.
pub const NAPKIN_AGENCY: &str = "napkin";
/// The share of the limit at which everyone in the agency is told it is near.
pub const NEAR: f64 = 0.8;
/// The header the web server signs the scope into.
pub const SCOPE_HEADER: &str = "x-napkin-scope";
/// How long a scope token is accepted after it was signed: a long job reports
/// for as long as it runs (a deck may take an hour), and a little after.
pub const SCOPE_SECS: u64 = 7 * 24 * 3600;
/// The largest single cap or top-up, in dollars: a typo is not a budget.
pub const MAX_USD: f64 = 100_000.0;
/// Who to ask when the allowance runs out.
pub const ASK: &str = "Sai at sai@napkin.ie";

/// Whether caps never apply to this person: an admin, or anyone in Napkin.
pub fn exempt(username: &str) -> bool {
    is_admin(username) || agency_of(username) == Some(NAPKIN_AGENCY)
}

/// The agency of `user@agency`.
pub fn agency_of(username: &str) -> Option<&str> {
    username
        .rsplit_once('@')
        .map(|(_, a)| a)
        .filter(|a| !a.is_empty())
}

fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

/// Equal without telling how much of it matched.
fn same_secret(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// `YYYY-MM` of a unix time, UTC.
pub fn month_of(unix: u64) -> String {
    let days = (unix / 86_400) as i64;
    // civil-from-days (Howard Hinnant), enough for a month name
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!("{y:04}-{m:02}")
}

fn valid_month(m: &str) -> bool {
    m.len() == 7
        && m.as_bytes()[4] == b'-'
        && m[..4].bytes().all(|b| b.is_ascii_digit())
        && m[5..].bytes().all(|b| b.is_ascii_digit())
}

fn valid_agency(a: &str) -> bool {
    !a.is_empty()
        && a.len() <= 64
        && a.bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_')
}

// ── The scope token ─────────────────────────────────────────────────────────

fn scope_mac(key: &[u8], body: &str) -> Vec<u8> {
    let mut m = Hmac::<Sha256>::new_from_slice(key).expect("hmac takes any key");
    m.update(b"napkin spend scope\0");
    m.update(body.as_bytes());
    m.finalize().into_bytes().to_vec()
}

/// The signed scope of one middleware request: who it is for, and when.
pub fn scope_token(key: &[u8], person: &str, at: u64) -> String {
    let body = B64URL.encode(format!("{person}\n{at}"));
    let sig = B64URL.encode(scope_mac(key, &body));
    format!("{body}.{sig}")
}

/// The person a token names, when its signature holds and it is not too old.
pub fn read_scope(key: &[u8], token: &str, now: u64) -> Option<String> {
    let (body, sig) = token.split_once('.')?;
    let sig = B64URL.decode(sig).ok()?;
    let mut m = Hmac::<Sha256>::new_from_slice(key).ok()?;
    m.update(b"napkin spend scope\0");
    m.update(body.as_bytes());
    m.verify_slice(&sig).ok()?;
    let plain = String::from_utf8(B64URL.decode(body).ok()?).ok()?;
    let (person, at) = plain.split_once('\n')?;
    let at = at.parse::<u64>().ok()?;
    (at <= now + 300 && now.saturating_sub(at) <= SCOPE_SECS).then(|| person.to_string())
}

// ── The record ──────────────────────────────────────────────────────────────

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct CapRec {
    /// Dollars a month; absent: not limited.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cap_usd: Option<f64>,
    /// Extra dollars for one month, by `YYYY-MM`.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub topups: BTreeMap<String, f64>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct CapsFile {
    /// The cap every agency has unless it has its own; absent: none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    default_cap_usd: Option<f64>,
    #[serde(default)]
    agencies: BTreeMap<String, CapRec>,
}

/// One job's figure, as reported.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct JobLine {
    pub job: String,
    pub person: String,
    #[serde(default)]
    pub task: String,
    pub usd: f64,
    pub at: u64,
    /// When the job started (unix seconds): the rate its credits are worked
    /// out at. Older lines have none and use `at`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started: Option<u64>,
    /// `production` for a Production job the web's proxy saw; absent: a
    /// middleware report.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
}

/// One agency's month: each job at its highest figure.
#[derive(Default)]
struct Month {
    jobs: HashMap<String, JobLine>,
}

impl Month {
    fn take(&mut self, line: JobLine) -> bool {
        match self.jobs.get(&line.job) {
            Some(old) if old.usd >= line.usd => false,
            _ => {
                self.jobs.insert(line.job.clone(), line);
                true
            }
        }
    }
    fn spent(&self) -> f64 {
        self.jobs.values().map(|l| l.usd).sum()
    }
}

/// Where an agency stands against its allowance this month.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Allowance {
    /// No cap set, or the person is exempt.
    None,
    Ok,
    /// At or past [`NEAR`] of the limit.
    Near,
    /// At or past the limit: nothing new starts.
    Reached,
}

/// One agency's figures for a month, for the admin.
#[derive(Clone, Debug, Serialize)]
pub struct AgencyMonth {
    pub agency: String,
    pub spent_usd: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cap_usd: Option<f64>,
    pub topup_usd: f64,
    /// Its own cap, not the default.
    pub own_cap: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub limit_usd: Option<f64>,
    pub allowance: Allowance,
    /// No cap applies to its people (Napkin).
    pub exempt: bool,
    pub people: Vec<(String, f64)>,
    pub tasks: Vec<(String, f64)>,
    pub jobs: usize,
}

pub struct Usage {
    dir: PathBuf,
    key: Vec<u8>,
    state: Mutex<St>,
}

struct St {
    caps: CapsFile,
    /// (month, agency) → its jobs, read from disk at first touch.
    months: HashMap<(String, String), Month>,
    /// Nap Credits: rates, packs and every addition (credits.rs).
    book: credits::Book,
}

fn round(usd: f64) -> f64 {
    (usd * 10_000.0).round() / 10_000.0
}

impl Usage {
    /// The record under `dir` (`<data>/_usage`), with the key the middleware
    /// shares (`NAPKIN_USAGE_KEY`, 32+ bytes).
    pub fn open(dir: PathBuf, key: Vec<u8>) -> Result<Arc<Self>, String> {
        if key.len() < 32 {
            return Err("NAPKIN_USAGE_KEY must be at least 32 bytes".into());
        }
        std::fs::create_dir_all(&dir).map_err(|e| format!("cannot make {}: {e}", dir.display()))?;
        let caps = match std::fs::read(dir.join("caps.json")) {
            Ok(b) => serde_json::from_slice(&b)
                .map_err(|e| format!("cannot read {}/caps.json: {e}", dir.display()))?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => CapsFile::default(),
            Err(e) => return Err(format!("cannot read {}/caps.json: {e}", dir.display())),
        };
        let book = credits::Book::load(&dir)?;
        Ok(Arc::new(Self {
            dir,
            key,
            state: Mutex::new(St {
                caps,
                months: HashMap::new(),
                book,
            }),
        }))
    }

    pub fn key(&self) -> &[u8] {
        &self.key
    }

    /// The header value for a middleware request made for `person`.
    pub fn scope_for(&self, person: &str) -> String {
        scope_token(&self.key, person, now())
    }

    fn month_file(&self, month: &str, agency: &str) -> PathBuf {
        self.dir.join(month).join(format!("{agency}.jsonl"))
    }

    fn month<'a>(&self, st: &'a mut St, month: &str, agency: &str) -> &'a mut Month {
        let file = self.month_file(month, agency);
        st.months
            .entry((month.to_string(), agency.to_string()))
            .or_insert_with(|| {
                let mut m = Month::default();
                if let Ok(text) = std::fs::read_to_string(&file) {
                    for line in text.lines() {
                        if let Ok(l) = serde_json::from_str::<JobLine>(line) {
                            m.take(l);
                        }
                    }
                }
                m
            })
    }

    /// Count one job's running total. `started` names the month it counts in.
    /// False when nothing changed (an older or equal figure).
    pub fn record(&self, agency: &str, line: JobLine, started: u64) -> bool {
        if !valid_agency(agency) || !line.usd.is_finite() || line.usd < 0.0 {
            return false;
        }
        let month = month_of(started);
        let mut st = self.state.lock().unwrap_or_else(|p| p.into_inner());
        let took = self.month(&mut st, &month, agency).take(line.clone());
        if took {
            let file = self.month_file(&month, agency);
            let r = std::fs::create_dir_all(file.parent().expect("a month dir"))
                .and_then(|_| {
                    std::fs::OpenOptions::new()
                        .create(true)
                        .append(true)
                        .open(&file)
                })
                .and_then(|mut f| writeln!(f, "{}", json!(line)));
            if let Err(e) = r {
                tracing::error!(target: "napkin_web::usage", error = %e, "a spend line could not be written");
            }
        }
        took
    }

    fn limit(caps: &CapsFile, agency: &str, month: &str) -> (Option<f64>, f64, Option<f64>) {
        if agency == NAPKIN_AGENCY {
            return (None, 0.0, None);
        }
        let rec = caps.agencies.get(agency);
        let cap = rec.and_then(|r| r.cap_usd).or(caps.default_cap_usd);
        let topup = rec
            .and_then(|r| r.topups.get(month))
            .copied()
            .unwrap_or(0.0);
        (cap, topup, cap.map(|c| c + topup))
    }

    fn standing(spent: f64, limit: Option<f64>) -> Allowance {
        match limit {
            None => Allowance::None,
            Some(l) if spent >= l => Allowance::Reached,
            Some(l) if spent >= l * NEAR => Allowance::Near,
            Some(_) => Allowance::Ok,
        }
    }

    /// Where this person's agency stands this month ([`Allowance::None`] for
    /// the exempt, and for anyone outside an agency).
    pub fn allowance(&self, username: &str) -> Allowance {
        let Some(agency) = agency_of(username) else {
            return Allowance::None;
        };
        if exempt(username) || !valid_agency(agency) {
            return Allowance::None;
        }
        let month = month_of(now());
        let mut st = self.state.lock().unwrap_or_else(|p| p.into_inner());
        let (_, _, limit) = Self::limit(&st.caps, agency, &month);
        if limit.is_none() {
            return Allowance::None;
        }
        let spent = self.month(&mut st, &month, agency).spent();
        Self::standing(spent, limit)
    }

    /// Whether this person may start new AI work now. A person with a credit
    /// wallet is held to it alone (features/nap-credits.clan); anyone else to
    /// their agency's cap, as before.
    pub fn may_start(&self, username: &str) -> bool {
        if let Some(w) = self.wallet(username) {
            return w.exempt || !w.out;
        }
        self.allowance(username) != Allowance::Reached
    }

    /// The refusal for a person who may not start: credits or the cap.
    pub fn refusal_message(&self, username: &str) -> String {
        if self.wallet(username).is_some() {
            out_message()
        } else {
            reached_message()
        }
    }

    /// Every agency with spend or a cap in `month`.
    pub fn report(&self, month: &str) -> Vec<AgencyMonth> {
        let mut agencies: Vec<String> = std::fs::read_dir(self.dir.join(month))
            .map(|rd| {
                rd.flatten()
                    .filter_map(|e| {
                        e.file_name()
                            .to_str()?
                            .strip_suffix(".jsonl")
                            .map(str::to_string)
                    })
                    .collect()
            })
            .unwrap_or_default();
        let mut st = self.state.lock().unwrap_or_else(|p| p.into_inner());
        agencies.extend(st.caps.agencies.keys().cloned());
        agencies.sort();
        agencies.dedup();
        agencies
            .into_iter()
            .filter(|a| valid_agency(a))
            .map(|agency| {
                let (cap, topup, limit) = Self::limit(&st.caps, &agency, month);
                let own_cap = st
                    .caps
                    .agencies
                    .get(&agency)
                    .is_some_and(|r| r.cap_usd.is_some());
                let m = self.month(&mut st, month, &agency);
                let mut people: BTreeMap<String, f64> = BTreeMap::new();
                let mut tasks: BTreeMap<String, f64> = BTreeMap::new();
                for l in m.jobs.values() {
                    *people.entry(l.person.clone()).or_default() += l.usd;
                    let t = if l.task.is_empty() { "other" } else { &l.task };
                    *tasks.entry(t.to_string()).or_default() += l.usd;
                }
                let spent = m.spent();
                let exempt = agency == NAPKIN_AGENCY;
                let mut people: Vec<_> = people.into_iter().map(|(p, u)| (p, round(u))).collect();
                people.sort_by(|a, b| b.1.total_cmp(&a.1));
                let mut tasks: Vec<_> = tasks.into_iter().map(|(t, u)| (t, round(u))).collect();
                tasks.sort_by(|a, b| b.1.total_cmp(&a.1));
                AgencyMonth {
                    allowance: if exempt {
                        Allowance::None
                    } else {
                        Self::standing(spent, limit)
                    },
                    agency,
                    spent_usd: round(spent),
                    cap_usd: cap,
                    topup_usd: round(topup),
                    own_cap,
                    limit_usd: limit.map(round),
                    exempt,
                    people,
                    tasks,
                    jobs: m.jobs.len(),
                }
            })
            .collect()
    }

    /// The months with any spend, newest first.
    pub fn months(&self) -> Vec<String> {
        let mut ms: Vec<String> = std::fs::read_dir(&self.dir)
            .map(|rd| {
                rd.flatten()
                    .filter(|e| e.path().is_dir())
                    .filter_map(|e| e.file_name().to_str().map(str::to_string))
                    .filter(|m| valid_month(m))
                    .collect()
            })
            .unwrap_or_default();
        ms.sort();
        ms.reverse();
        ms
    }

    fn save_caps(&self, st: &St) -> std::io::Result<()> {
        let tmp = self
            .dir
            .join(format!("caps.json.{}.tmp", uuid::Uuid::new_v4().simple()));
        std::fs::write(&tmp, serde_json::to_vec_pretty(&st.caps)?)?;
        std::fs::rename(tmp, self.dir.join("caps.json"))
    }

    fn log(&self, by: &str, agency: &str, what: serde_json::Value) {
        let line = json!({ "at": now_iso(), "by": by, "agency": agency, "what": what });
        let r = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(self.dir.join("changes.jsonl"))
            .and_then(|mut f| writeln!(f, "{line}"));
        if let Err(e) = r {
            tracing::error!(target: "napkin_web::usage", error = %e, "the spend change log could not be written");
        }
    }

    fn change(
        &self,
        by: &str,
        agency: &str,
        what: serde_json::Value,
        f: impl FnOnce(&mut CapRec),
    ) -> Result<CapRec, String> {
        if !valid_agency(agency) {
            return Err("There is no such agency.".into());
        }
        let mut st = self.state.lock().unwrap_or_else(|p| p.into_inner());
        let before = st.caps.clone();
        let rec = st.caps.agencies.entry(agency.to_string()).or_default();
        f(rec);
        let rec = rec.clone();
        if rec == CapRec::default() {
            st.caps.agencies.remove(agency);
        }
        if let Err(e) = self.save_caps(&st) {
            st.caps = before;
            return Err(format!("The cap could not be saved: {e}"));
        }
        drop(st);
        self.log(by, agency, what);
        Ok(rec)
    }

    /// Set or clear (`None`) an agency's monthly cap.
    pub fn set_cap(&self, by: &str, agency: &str, cap: Option<f64>) -> Result<CapRec, String> {
        if let Some(c) = cap {
            if !c.is_finite() || !(0.0..=MAX_USD).contains(&c) {
                return Err(format!("A cap is between $0 and ${MAX_USD:.0} a month."));
            }
        }
        if agency == NAPKIN_AGENCY {
            return Err("Napkin is never capped.".into());
        }
        let cap = cap.map(round);
        self.change(by, agency, json!({ "cap_usd": cap }), |r| r.cap_usd = cap)
    }

    /// The default cap: every agency's, unless it has its own. `None`: no default.
    pub fn default_cap(&self) -> Option<f64> {
        self.state
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .caps
            .default_cap_usd
    }

    pub fn set_default_cap(&self, by: &str, cap: Option<f64>) -> Result<(), String> {
        if let Some(c) = cap {
            if !c.is_finite() || !(0.0..=MAX_USD).contains(&c) {
                return Err(format!("A cap is between $0 and ${MAX_USD:.0} a month."));
            }
        }
        let cap = cap.map(round);
        let mut st = self.state.lock().unwrap_or_else(|p| p.into_inner());
        let before = st.caps.default_cap_usd;
        st.caps.default_cap_usd = cap;
        if let Err(e) = self.save_caps(&st) {
            st.caps.default_cap_usd = before;
            return Err(format!("The cap could not be saved: {e}"));
        }
        drop(st);
        self.log(by, "*", json!({ "default_cap_usd": cap }));
        Ok(())
    }

    /// Add `usd` to an agency's allowance for this month only.
    pub fn top_up(&self, by: &str, agency: &str, usd: f64) -> Result<CapRec, String> {
        if !usd.is_finite() || usd <= 0.0 || usd > MAX_USD {
            return Err(format!(
                "A top-up is more than $0 and at most ${MAX_USD:.0}."
            ));
        }
        if agency == NAPKIN_AGENCY {
            return Err("Napkin is never capped.".into());
        }
        let month = month_of(now());
        let usd = round(usd);
        self.change(
            by,
            agency,
            json!({ "topup_usd": usd, "month": month }),
            |r| *r.topups.entry(month.clone()).or_default() += usd,
        )
    }

    /// The newest `max` changes, newest first.
    pub fn changes(&self, max: usize) -> Vec<serde_json::Value> {
        let text = std::fs::read_to_string(self.dir.join("changes.jsonl")).unwrap_or_default();
        let mut v: Vec<serde_json::Value> = text
            .lines()
            .filter_map(|l| serde_json::from_str(l).ok())
            .collect();
        v.reverse();
        v.truncate(max);
        v
    }
}

/// The plain words a refused start shows.
pub fn reached_message() -> String {
    format!(
        "Your agency has used this month's AI allowance, so nothing new can start. \
         Work already running will finish. To get more, ask {ASK}."
    )
}

/// The 429 a start at the cap gets: the app shows `error`; `cap` says why.
pub fn reached_response() -> Response {
    refused_response(reached_message())
}

/// The 429 a refused start gets, with its words (the cap's or the credits').
pub fn refused_response(message: String) -> Response {
    (
        StatusCode::TOO_MANY_REQUESTS,
        [
            (header::ACCESS_CONTROL_ALLOW_ORIGIN, "*".to_string()),
            (header::CONTENT_TYPE, "application/json".to_string()),
        ],
        json!({ "ok": false, "error": message, "cap": true }).to_string(),
    )
        .into_response()
}

// ── Routes ──────────────────────────────────────────────────────────────────

type U = State<Arc<AppCtx>>;
type Who = Option<Extension<Account>>;

pub fn router() -> Router<Arc<AppCtx>> {
    Router::new()
        .route("/allowance", get(allowance))
        .route("/admin/usage", get(admin_report))
        .route("/admin/usage/default-cap", put(put_default_cap))
        .route("/admin/usage/{agency}/cap", put(put_cap))
        .route("/admin/usage/{agency}/top-up", post(top_up))
        .route("/internal/usage", post(report_usage))
        .merge(credits::routes())
}

fn answer(status: StatusCode, msg: &str) -> Response {
    (status, Json(json!({ "ok": false, "error": msg }))).into_response()
}

fn off() -> Response {
    answer(StatusCode::NOT_FOUND, "This server keeps no spend record.")
}

/// Everyone: where their agency stands, in words: never money.
async fn allowance(u: U, who: Who) -> Response {
    let Some(u) = u.0.usage.clone() else {
        return Json(json!({ "allowance": Allowance::None })).into_response();
    };
    let Some(Extension(a)) = who else {
        return Json(json!({ "allowance": Allowance::None })).into_response();
    };
    let (state, wallet) = crate::timing::blocking(crate::timing::Lane::Free, move || {
        (u.allowance(&a.username), u.wallet(&a.username))
    })
    .await;
    Json(json!({ "allowance": state, "ask": ASK, "credits": wallet })).into_response()
}

fn admin_of(who: &Who) -> Result<String, Response> {
    let name = who
        .as_ref()
        .map(|Extension(a)| a.username.clone())
        .unwrap_or_default();
    if is_admin(&name) {
        Ok(name)
    } else {
        tracing::warn!(target: "napkin_web::usage", account = %name, "refused: not an admin");
        Err(answer(
            StatusCode::FORBIDDEN,
            "Only a Napkin admin can see spend or change caps.",
        ))
    }
}

#[derive(Deserialize)]
struct MonthQ {
    month: Option<String>,
}

async fn admin_report(u: U, who: Who, Query(q): Query<MonthQ>) -> Response {
    if let Err(r) = admin_of(&who) {
        return r;
    }
    let Some(u) = u.0.usage.clone() else {
        return off();
    };
    let month = q.month.unwrap_or_else(|| month_of(now()));
    if !valid_month(&month) {
        return answer(StatusCode::BAD_REQUEST, "A month is written YYYY-MM.");
    }
    crate::timing::blocking(crate::timing::Lane::Free, move || {
        let mut months = u.months();
        let this = month_of(now());
        if !months.contains(&this) {
            months.insert(0, this.clone());
        }
        Json(json!({
            "month": month,
            "current": this,
            "months": months,
            "agencies": u.report(&month),
            "default_cap_usd": u.default_cap(),
            "changes": u.changes(50),
            "near": NEAR,
        }))
        .into_response()
    })
    .await
}

#[derive(Deserialize)]
struct CapBody {
    cap_usd: Option<f64>,
}

async fn put_cap(
    u: U,
    who: Who,
    UrlPath(agency): UrlPath<String>,
    Json(b): Json<CapBody>,
) -> Response {
    let by = match admin_of(&who) {
        Ok(b) => b,
        Err(r) => return r,
    };
    let Some(u) = u.0.usage.clone() else {
        return off();
    };
    crate::timing::blocking(crate::timing::Lane::Free, move || {
        match u.set_cap(&by, &agency, b.cap_usd) {
            Ok(rec) => Json(json!({ "ok": true, "agency": agency, "cap": rec })).into_response(),
            Err(e) => answer(StatusCode::BAD_REQUEST, &e),
        }
    })
    .await
}

async fn put_default_cap(u: U, who: Who, Json(b): Json<CapBody>) -> Response {
    let by = match admin_of(&who) {
        Ok(b) => b,
        Err(r) => return r,
    };
    let Some(u) = u.0.usage.clone() else {
        return off();
    };
    crate::timing::blocking(crate::timing::Lane::Free, move || {
        match u.set_default_cap(&by, b.cap_usd) {
            Ok(()) => Json(json!({ "ok": true, "default_cap_usd": b.cap_usd })).into_response(),
            Err(e) => answer(StatusCode::BAD_REQUEST, &e),
        }
    })
    .await
}

#[derive(Deserialize)]
struct TopUpBody {
    usd: f64,
}

async fn top_up(
    u: U,
    who: Who,
    UrlPath(agency): UrlPath<String>,
    Json(b): Json<TopUpBody>,
) -> Response {
    let by = match admin_of(&who) {
        Ok(b) => b,
        Err(r) => return r,
    };
    let Some(u) = u.0.usage.clone() else {
        return off();
    };
    crate::timing::blocking(crate::timing::Lane::Free, move || {
        match u.top_up(&by, &agency, b.usd) {
            Ok(rec) => Json(json!({ "ok": true, "agency": agency, "cap": rec })).into_response(),
            Err(e) => answer(StatusCode::BAD_REQUEST, &e),
        }
    })
    .await
}

#[derive(Deserialize)]
struct Report {
    jobs: Vec<ReportedJob>,
}

#[derive(Deserialize)]
struct ReportedJob {
    /// The `X-Napkin-Scope` the job's submit carried, handed back unread.
    scope: String,
    job: String,
    #[serde(default)]
    task: String,
    usd: f64,
    /// When the job started (unix seconds): the month it counts in.
    started: u64,
}

/// The middleware's report: each job's running total. Bearer: the shared key.
async fn report_usage(u: U, headers: HeaderMap, Json(r): Json<Report>) -> Response {
    let Some(u) = u.0.usage.clone() else {
        return off();
    };
    let given = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .unwrap_or("");
    if !same_secret(given.as_bytes(), u.key()) {
        return answer(StatusCode::UNAUTHORIZED, "wrong key");
    }
    if r.jobs.len() > 1000 {
        return answer(StatusCode::PAYLOAD_TOO_LARGE, "at most 1000 jobs a report");
    }
    let counted = crate::timing::blocking(crate::timing::Lane::Free, move || {
        let t = now();
        let mut counted = 0usize;
        let mut refused = 0usize;
        for j in r.jobs {
            let Some(person) = read_scope(u.key(), &j.scope, t) else {
                refused += 1;
                continue;
            };
            let Some(agency) = agency_of(&person).map(str::to_string) else {
                refused += 1;
                continue;
            };
            if j.job.is_empty() || j.job.len() > 128 || j.task.len() > 64 {
                refused += 1;
                continue;
            }
            let line = JobLine {
                job: j.job,
                person,
                task: j.task,
                usd: j.usd,
                at: t,
                started: Some(j.started.min(t)),
                source: None,
            };
            if u.record(&agency, line, j.started.min(t)) {
                counted += 1;
            }
        }
        if refused > 0 {
            tracing::warn!(target: "napkin_web::usage", refused, "spend lines with a bad scope were not counted");
        }
        (counted, refused)
    })
    .await;
    Json(json!({ "ok": true, "counted": counted.0, "refused": counted.1 })).into_response()
}

/// `<data>/_usage`.
pub fn dir_in(data_root: &Path) -> PathBuf {
    data_root.join("_usage")
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: &[u8] = b"0123456789abcdef0123456789abcdef";

    fn line(job: &str, person: &str, usd: f64) -> JobLine {
        JobLine {
            job: job.into(),
            person: person.into(),
            task: "build_deck".into(),
            usd,
            at: 0,
            started: None,
            source: None,
        }
    }

    #[test]
    fn months_are_named_from_unix_time() {
        assert_eq!(month_of(0), "1970-01");
        assert_eq!(month_of(1_796_947_200), "2026-12"); // 2026-12-10
        assert_eq!(month_of(1_798_761_599), "2026-12"); // 2026-12-31 23:59:59
        assert_eq!(month_of(1_798_761_600), "2027-01");
    }

    #[test]
    fn a_scope_holds_only_its_own_signature_and_age() {
        let t = scope_token(KEY, "ann@acme", 1000);
        assert_eq!(read_scope(KEY, &t, 1000).as_deref(), Some("ann@acme"));
        assert_eq!(read_scope(KEY, &t, 1000 + SCOPE_SECS + 1), None, "too old");
        assert_eq!(
            read_scope(b"another key another key another k", &t, 1000),
            None
        );
        let (_, sig) = t.split_once('.').unwrap();
        let forged = format!("{}.{sig}", B64URL.encode("bob@acme\n1000"));
        assert_eq!(read_scope(KEY, &forged, 1000), None);
    }

    #[test]
    fn admins_and_napkin_are_never_capped() {
        assert!(exempt("engineer@napkin"));
        assert!(exempt("ann@napkin"));
        assert!(!exempt("ann@acme"));
    }

    #[test]
    fn a_job_counts_once_at_its_highest_figure_and_survives_a_restart() {
        let d = tempfile::tempdir().unwrap();
        let u = Usage::open(d.path().join("_usage"), KEY.to_vec()).unwrap();
        let t = now();
        assert!(u.record("acme", line("j1", "ann@acme", 1.0), t));
        assert!(u.record("acme", line("j1", "ann@acme", 2.5), t));
        assert!(
            !u.record("acme", line("j1", "ann@acme", 2.0), t),
            "an older figure"
        );
        assert!(u.record("acme", line("j2", "bob@acme", 0.5), t));
        let r = u.report(&month_of(t));
        assert_eq!(r.len(), 1);
        assert_eq!(r[0].spent_usd, 3.0);
        assert_eq!(r[0].jobs, 2);
        assert_eq!(r[0].people[0], ("ann@acme".to_string(), 2.5));

        let again = Usage::open(d.path().join("_usage"), KEY.to_vec()).unwrap();
        assert_eq!(again.report(&month_of(t))[0].spent_usd, 3.0);
    }

    #[test]
    fn the_cap_stops_new_work_and_a_top_up_restarts_it() {
        let d = tempfile::tempdir().unwrap();
        let u = Usage::open(d.path().join("_usage"), KEY.to_vec()).unwrap();
        let t = now();
        assert_eq!(
            u.allowance("ann@acme"),
            Allowance::None,
            "no cap: not limited"
        );
        u.set_cap("engineer@napkin", "acme", Some(10.0)).unwrap();
        assert_eq!(u.allowance("ann@acme"), Allowance::Ok);
        u.record("acme", line("j1", "ann@acme", 8.0), t);
        assert_eq!(u.allowance("ann@acme"), Allowance::Near);
        u.record("acme", line("j2", "bob@acme", 2.0), t);
        assert_eq!(u.allowance("ann@acme"), Allowance::Reached);
        assert!(!u.may_start("bob@acme"));
        assert!(u.may_start("engineer@napkin"), "an admin is never capped");
        u.top_up("engineer@napkin", "acme", 5.0).unwrap();
        assert_eq!(u.allowance("ann@acme"), Allowance::Ok);
        let r = u.report(&month_of(t));
        assert_eq!(r[0].limit_usd, Some(15.0));
        assert_eq!(u.changes(10).len(), 2);
        u.set_cap("engineer@napkin", "acme", None).unwrap();
        assert_eq!(u.allowance("ann@acme"), Allowance::None);
    }

    #[test]
    fn the_default_cap_holds_every_agency_but_napkin() {
        let d = tempfile::tempdir().unwrap();
        let u = Usage::open(d.path().join("_usage"), KEY.to_vec()).unwrap();
        let t = now();
        u.set_default_cap("engineer@napkin", Some(5.0)).unwrap();
        u.record("acme", line("j1", "ann@acme", 5.0), t);
        u.record("napkin", line("j2", "ann@napkin", 500.0), t);
        assert_eq!(u.allowance("ann@acme"), Allowance::Reached);
        assert_eq!(
            u.allowance("new@pluto"),
            Allowance::Ok,
            "an agency with no spend yet"
        );
        assert!(u.may_start("ann@napkin"), "Napkin is never capped");
        u.set_cap("engineer@napkin", "acme", Some(50.0)).unwrap();
        assert_eq!(u.allowance("ann@acme"), Allowance::Ok, "its own cap wins");
        let r = u.report(&month_of(t));
        let napkin = r.iter().find(|a| a.agency == "napkin").unwrap();
        assert!(napkin.exempt && napkin.limit_usd.is_none());
        assert!(r.iter().find(|a| a.agency == "acme").unwrap().own_cap);
    }

    #[test]
    fn napkin_cannot_be_capped_and_nonsense_is_refused() {
        let d = tempfile::tempdir().unwrap();
        let u = Usage::open(d.path().join("_usage"), KEY.to_vec()).unwrap();
        assert!(u.set_cap("engineer@napkin", "napkin", Some(1.0)).is_err());
        assert!(u.set_cap("engineer@napkin", "acme", Some(-1.0)).is_err());
        assert!(u.set_cap("engineer@napkin", "../x", Some(1.0)).is_err());
        assert!(u.top_up("engineer@napkin", "acme", 0.0).is_err());
        assert!(u.top_up("engineer@napkin", "acme", f64::NAN).is_err());
        assert!(!u.record("acme", line("j", "a@acme", f64::INFINITY), now()));
    }
}
