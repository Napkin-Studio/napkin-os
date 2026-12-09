// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `/api/healthz` as a readiness check (features/phase-0a.clan).
//!
//! The load balancer probes it on the traffic port, so answering at all proves the runtime and the accept
//! loop are alive. It answers `503` when the process cannot do its work even though it is up:
//!
//! - the oldest running blocking job has run longer than [`STUCK_JOB_MS`] (a PDF takes at most about 20 s
//!   today, and background work yields per document), or
//! - the EFS sentinel has not succeeded for [`STALE_SENTINEL_MS`]: a dedicated OS thread opens and stats
//!   `<data>/.napkin/sentinel` every [`SENTINEL_EVERY`], so a hung hard mount shows up as staleness instead of
//!   a blocked request.
//!
//! Every `503` is logged. With no sentinel started (tests, tools), only the job check applies.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};

/// A blocking job older than this means the pool is stuck.
pub const STUCK_JOB_MS: u128 = 120_000;
/// A sentinel this stale means the data mount is not answering.
pub const STALE_SENTINEL_MS: u64 = 60_000;
/// How often the sentinel checks the mount.
pub const SENTINEL_EVERY: Duration = Duration::from_secs(10);

static STARTED: AtomicBool = AtomicBool::new(false);
/// Milliseconds since [`epoch`] of the sentinel's last success.
static LAST_OK_MS: AtomicU64 = AtomicU64::new(0);

fn epoch() -> Instant {
    static EPOCH: OnceLock<Instant> = OnceLock::new();
    *EPOCH.get_or_init(Instant::now)
}

fn now_ms() -> u64 {
    epoch().elapsed().as_millis() as u64
}

/// The sentinel file under the data root.
pub fn sentinel_path(data_root: &Path) -> PathBuf {
    data_root.join(".napkin").join("sentinel")
}

/// One check: open and stat the sentinel, creating it the first time.
pub fn check_once(path: &Path) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let f = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)?;
    f.metadata().map(|_| ())
}

/// Start the sentinel thread (once per process).
pub fn start_sentinel(data_root: &Path) {
    if STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    let path = sentinel_path(data_root);
    LAST_OK_MS.store(now_ms(), Ordering::SeqCst);
    std::thread::Builder::new()
        .name("efs-sentinel".into())
        .spawn(move || loop {
            match check_once(&path) {
                Ok(()) => LAST_OK_MS.store(now_ms(), Ordering::SeqCst),
                Err(e) => tracing::warn!(path = %path.display(), error = %e, "efs sentinel failed"),
            }
            std::thread::sleep(SENTINEL_EVERY);
        })
        .expect("cannot start the efs sentinel thread");
}

/// Why the process is not ready, if it is not.
pub fn not_ready() -> Option<String> {
    if let Some(ms) = crate::timing::jobs::oldest_ms() {
        if ms > STUCK_JOB_MS {
            return Some(format!("a blocking job has run {ms} ms"));
        }
    }
    if STARTED.load(Ordering::SeqCst) {
        let stale = now_ms().saturating_sub(LAST_OK_MS.load(Ordering::SeqCst));
        if stale > STALE_SENTINEL_MS {
            return Some(format!("the data mount has not answered for {stale} ms"));
        }
    }
    None
}

/// `GET /api/healthz`.
pub async fn healthz() -> Response {
    match not_ready() {
        None => "ok".into_response(),
        Some(why) => {
            tracing::warn!(reason = %why, "healthz: not ready");
            (StatusCode::SERVICE_UNAVAILABLE, why).into_response()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_sentinel_creates_and_stats_its_file() {
        let dir = tempfile::tempdir().unwrap();
        let p = sentinel_path(dir.path());
        check_once(&p).unwrap();
        assert!(p.is_file());
        check_once(&p).unwrap();
    }

    #[test]
    fn a_fresh_process_is_ready() {
        assert!(not_ready().is_none());
    }
}
