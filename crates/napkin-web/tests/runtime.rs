// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Blocking work off the runtime, its lanes, readiness and shutdown (features/phase-0a.clan).

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use http_body_util::BodyExt;
use napkin_host::NoConfig;
use napkin_web::state::AppCtx;
use napkin_web::timing::{blocking, single_flight, Lane};
use tower::ServiceExt;

/// The lanes and their counts are process-wide, and every workspace boots its catalog in the Background
/// lane: the tests that count a lane's queue, or open a workspace, take turns.
static LANES: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn app() -> (tempfile::TempDir, Arc<AppCtx>, axum::Router) {
    let dir = tempfile::tempdir().unwrap();
    let ctx = Arc::new(AppCtx::new(
        dir.path().to_path_buf(),
        Arc::new(NoConfig),
        None,
        1,
    ));
    let app = napkin_web::router(ctx.clone(), None, false);
    (dir, ctx, app)
}

async fn get(
    app: &axum::Router,
    uri: &str,
    cookie: Option<&str>,
) -> (StatusCode, String, Option<String>) {
    let mut b = Request::get(uri);
    if let Some(c) = cookie {
        b = b.header(header::COOKIE, c);
    }
    let resp = app
        .clone()
        .oneshot(b.body(Body::empty()).unwrap())
        .await
        .unwrap();
    let status = resp.status();
    let cookie = resp
        .headers()
        .get(header::SET_COOKIE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.split(';').next().unwrap().to_string());
    let body = resp.into_body().collect().await.unwrap().to_bytes();
    (status, String::from_utf8_lossy(&body).into_owned(), cookie)
}

/// On a runtime with ONE worker, a job that blocks for a second runs on the blocking pool: healthz and the
/// session answer while it runs. Before phase 0a, a slow scan held the worker and the load balancer's probe
/// timed out.
#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn a_slow_blocking_job_does_not_hold_up_healthz_or_the_session() {
    let (_dir, _ctx, app) = app();
    let slow = tokio::spawn(blocking(Lane::Scan, || {
        std::thread::sleep(Duration::from_millis(1500))
    }));
    tokio::time::sleep(Duration::from_millis(50)).await;

    let started = Instant::now();
    let (status, body, _) = get(&app, "/api/healthz", None).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let (status, _, _) = get(&app, "/api/session", None).await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        started.elapsed() < Duration::from_millis(500),
        "healthz and session waited {:?} behind a blocking job",
        started.elapsed()
    );
    slow.await.unwrap();
}

/// A lane never runs more jobs at once than its permits.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_lane_bounds_how_many_jobs_run_at_once() {
    let running = Arc::new(AtomicUsize::new(0));
    let most = Arc::new(AtomicUsize::new(0));
    let jobs: Vec<_> = (0..6)
        .map(|_| {
            let (running, most) = (running.clone(), most.clone());
            tokio::spawn(blocking(Lane::Export, move || {
                let now = running.fetch_add(1, Ordering::SeqCst) + 1;
                most.fetch_max(now, Ordering::SeqCst);
                std::thread::sleep(Duration::from_millis(40));
                running.fetch_sub(1, Ordering::SeqCst);
            }))
        })
        .collect();
    for j in jobs {
        j.await.unwrap();
    }
    assert_eq!(most.load(Ordering::SeqCst), Lane::Export.permits());
}

/// Ten callers asking the same thing at once cause one computation, and all get its answer.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn single_flight_computes_once_for_concurrent_callers() {
    let runs = Arc::new(AtomicUsize::new(0));
    let callers: Vec<_> = (0..10)
        .map(|_| {
            let runs = runs.clone();
            tokio::spawn(single_flight(Lane::Scan, "test:same".into(), move || {
                runs.fetch_add(1, Ordering::SeqCst);
                std::thread::sleep(Duration::from_millis(200));
                42u32
            }))
        })
        .collect();
    for c in callers {
        assert_eq!(c.await.unwrap(), 42);
    }
    assert_eq!(runs.load(Ordering::SeqCst), 1);

    // Once it has finished, the next request computes afresh.
    let again = single_flight(Lane::Scan, "test:same".into(), || 7u32).await;
    assert_eq!(again, 7);
}

/// The library listing is served from the scan lane, compressed where it was made when the browser takes
/// gzip, and still revalidates with its ETag.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_library_listing_leaves_compressed_and_revalidates() {
    let _lanes = LANES.lock().await;
    let (_dir, _ctx, app) = app();
    let (_, session, cookie) = get(&app, "/api/session", None).await;
    let tenant = serde_json::from_str::<serde_json::Value>(&session).unwrap()["tenant"]
        .as_str()
        .unwrap()
        .to_string();
    let cookie = cookie.unwrap();
    let req = |etag: Option<&str>| {
        let mut b = Request::get(format!("/api/t/{tenant}/library"))
            .header(header::COOKIE, &cookie)
            .header(header::ACCEPT_ENCODING, "gzip");
        if let Some(t) = etag {
            b = b.header(header::IF_NONE_MATCH, t);
        }
        b.body(Body::empty()).unwrap()
    };
    let first = app.clone().oneshot(req(None)).await.unwrap();
    assert_eq!(first.status(), StatusCode::OK);
    let etag = first.headers()[header::ETAG].to_str().unwrap().to_string();
    let again = app.clone().oneshot(req(Some(&etag))).await.unwrap();
    assert_eq!(again.status(), StatusCode::NOT_MODIFIED);
}

/// When shutdown begins, an open event stream ends, so it does not hold the drain open.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_event_stream_ends_when_shutdown_begins() {
    let (_dir, ctx, app) = app();
    let (_, session, cookie) = get(&app, "/api/session", None).await;
    let tenant = serde_json::from_str::<serde_json::Value>(&session).unwrap()["tenant"]
        .as_str()
        .unwrap()
        .to_string();
    let resp = app
        .clone()
        .oneshot(
            Request::get(format!("/api/t/{tenant}/events"))
                .header(header::COOKIE, cookie.unwrap())
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let body = resp.into_body();
    let reader = tokio::spawn(async move { body.collect().await.map(|_| ()) });
    tokio::time::sleep(Duration::from_millis(50)).await;
    ctx.begin_shutdown();
    tokio::time::timeout(Duration::from_secs(2), reader)
        .await
        .expect("the event stream did not end on shutdown")
        .unwrap()
        .unwrap();
}

/// Shutdown hooks run once each, in order, even when one of them panics.
#[test]
fn shutdown_hooks_run_once_in_order() {
    let (_dir, ctx, _app) = app();
    let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
    for i in 0..3 {
        let seen = seen.clone();
        ctx.on_shutdown(Box::new(move || {
            if i == 1 {
                panic!("a hook that fails");
            }
            seen.lock().unwrap().push(i);
        }));
    }
    ctx.run_shutdown_hooks();
    ctx.run_shutdown_hooks();
    assert_eq!(*seen.lock().unwrap(), vec![0, 2]);
}

/// An app's tenant-wide reads (Graph) fill their own lane, not the one the shell's polls use: with both Graph
/// permits held by slow jobs, a Scan job still runs at once (UAT, 2026-12-09: `/apps` waited 16 s).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_full_graph_lane_does_not_hold_up_the_scan_lane() {
    let _lanes = LANES.lock().await;
    let slow: Vec<_> = (0..Lane::Graph.permits() + 1)
        .map(|_| {
            tokio::spawn(blocking(Lane::Graph, || {
                std::thread::sleep(Duration::from_millis(800))
            }))
        })
        .collect();
    tokio::time::sleep(Duration::from_millis(50)).await;
    let started = Instant::now();
    blocking(Lane::Scan, || ()).await;
    assert!(
        started.elapsed() < Duration::from_millis(300),
        "a scan waited {:?} behind graph jobs",
        started.elapsed()
    );
    for j in slow {
        j.await.unwrap();
    }
}

/// A request dropped while it queues for a lane is no longer counted as waiting.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_request_dropped_while_queued_stops_counting_as_waiting() {
    let _lanes = LANES.lock().await;
    use napkin_web::timing::lane_stats;
    let holders: Vec<_> = (0..Lane::Background.permits())
        .map(|_| {
            tokio::spawn(blocking(Lane::Background, || {
                std::thread::sleep(Duration::from_millis(400))
            }))
        })
        .collect();
    tokio::time::sleep(Duration::from_millis(50)).await;
    let queued = tokio::spawn(blocking(Lane::Background, || ()));
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(lane_stats::waiting(Lane::Background), 1);
    queued.abort();
    let _ = queued.await;
    assert_eq!(lane_stats::waiting(Lane::Background), 0);
    for h in holders {
        h.await.unwrap();
    }
}
