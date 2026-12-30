// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Napkin Studio OS, served over HTTP.
//!
//! The same `napkin-host` the desktop shell runs, behind two front doors:
//!
//!   * `/api/t/{tenant}/…` — the shell API, in place of Tauri commands. Cookie
//!     session, one workspace per tenant, events over SSE.
//!   * `/s/{token}/…` — the app sandbox: the `clan://` table verbatim, reached
//!     with a capability token instead of a custom URI scheme.
//!   * `/production/…` — the Production Tool and its relay proxy, when one is
//!     configured ([`production`]).
//!
//! Everything else is the built React app.

pub mod admin;
pub mod api;
pub mod auth;
pub mod aws;
pub mod blobs;
pub mod brand_clan;
pub mod catalog_change;
pub mod catalog_store;
pub mod desk;
pub mod dogfood;
pub mod error;
pub mod etag;
pub mod events;
pub mod exports;
pub mod flags;
pub mod frame_cache;
pub mod gen_etag;
pub mod health;
pub mod hearing;
pub mod invites;
pub mod media;
pub mod meter;
pub mod people;
pub mod precompress;
pub mod production;
pub mod relay_client;
pub mod sandbox;
pub mod save;
pub mod slim_admin;
pub mod snapshots;
pub mod state;
pub mod store;
pub mod stripe;
pub mod svg_sanitise;
pub mod tenant;
pub mod timing;
pub mod tokens;
pub mod tours;
pub mod trash;
pub mod usage;

use std::path::Path;
use std::sync::Arc;

use axum::extract::DefaultBodyLimit;
use axum::response::Html;
use axum::Router;
use tower_http::compression::predicate::{DefaultPredicate, NotForContentType, Predicate};
use tower_http::compression::{CompressionLayer, CompressionLevel};
use tower_http::services::{ServeDir, ServeFile};
use tower_http::trace::TraceLayer;

use crate::state::AppCtx;

/// Shown instead of the shell when there is no build to serve — the mistake is
/// forgetting `npm run build`, and a blank 404 does not say so.
const NO_BUILD: &str = r#"<!doctype html><meta charset=utf-8>
<title>Napkin Studio OS — no build</title>
<style>body{font:15px/1.6 system-ui;margin:10vh auto;max-width:34rem;padding:0 1.5rem;color:#e2e8f0;background:#0f1117}
code{background:#1e2d45;padding:.15em .4em;border-radius:4px}</style>
<h1>No shell build found</h1>
<p>The API is running, but there is no built React app to serve.</p>
<p>Build it, then reload:</p>
<pre><code>cd app &amp;&amp; npm install &amp;&amp; npm run build</code></pre>
<p>Or point the server at an existing build with <code>NAPKIN_WEB_STATIC</code>.</p>"#;

fn shell_service(static_dir: Option<&Path>) -> Router<Arc<AppCtx>> {
    match static_dir {
        // Any unknown path falls back to index.html: the shell owns its routes.
        Some(dir) => Router::new()
            // The public viewer: anyone with a .clan, no account. It is the
            // shell, answered as a page that exists — the installed app's
            // `file_handlers` launch here — and, like every shell path, outside
            // the session layer: no tenant is minted for a visitor to it.
            .route_service("/view", ServeFile::new(dir.join("index.html")))
            .route_service("/view/", ServeFile::new(dir.join("index.html")))
            .fallback_service(
                ServeDir::new(dir).not_found_service(ServeFile::new(dir.join("index.html"))),
            )
            .layer(axum::middleware::from_fn(shell_cache)),
        None => Router::new().fallback(|| async { Html(NO_BUILD) }),
    }
}

/// How long a browser may keep a shell file. The build's `/assets/` names carry a
/// content hash, so they never change and are kept for a year. Everything else
/// (index.html, the manifest, the worker, the icons) is revalidated on every load:
/// without a Cache-Control a browser guesses a lifetime from Last-Modified and kept
/// running the previous shell against a new server after a deploy (UAT round 3,
/// 2026-11-12: the old shell posted to a route the new server had removed).
async fn shell_cache(
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    let hashed = req.uri().path().starts_with("/assets/");
    let mut res = next.run(req).await;
    // A shell route the build has no file for is answered with index.html (status 404), so
    // every non-asset answer is marked; an asset only when it was really served.
    let ok = res.status().is_success() || res.status() == axum::http::StatusCode::NOT_MODIFIED;
    let v = match (hashed, ok) {
        (true, true) => Some("public, max-age=31536000, immutable"),
        (true, false) => None,
        (false, _) => Some("no-cache"),
    };
    if let Some(v) = v {
        res.headers_mut().insert(
            axum::http::header::CACHE_CONTROL,
            axum::http::HeaderValue::from_static(v),
        );
    }
    res
}

/// Assemble the whole service. Kept separate from `main` so tests can drive the
/// real router rather than a rehearsal of it.
/// The largest request body: a client's deck or PDF attached to a brief or a research is
/// often several megabytes, and axum's own default (2 MB) refused a 4.7 MB file — the browser
/// reported it as a CORS error, the refusal carrying no CORS header (the owner, 2026-10-01).
pub const UPLOAD_MAX: usize = 64 * 1024 * 1024;

/// The service with anonymous sessions (tests, demos).
pub fn router(ctx: Arc<AppCtx>, static_dir: Option<&Path>, secure_cookie: bool) -> Router {
    router_with(
        ctx,
        static_dir,
        Arc::new(tenant::Identity::anonymous(secure_cookie)),
    )
}

/// The service, knowing people as `identity` says (anonymous, or accounts).
pub fn router_with(
    ctx: Arc<AppCtx>,
    static_dir: Option<&Path>,
    identity: Arc<tenant::Identity>,
) -> Router {
    router_full(ctx, static_dir, identity, None)
}

/// The service with the Production Tool at `/production` when `production` is
/// given. It is mounted only with accounts: anonymous mode never reaches a
/// relay that spends money (`main.rs` refuses that configuration outright).
pub fn router_full(
    ctx: Arc<AppCtx>,
    static_dir: Option<&Path>,
    identity: Arc<tenant::Identity>,
    production: Option<Arc<production::Relay>>,
) -> Router {
    let production = production.filter(|_| matches!(identity.mode, tenant::Mode::Accounts { .. }));
    let mut api = api::router()
        // inside the tenant layer, so it knows the signed-in account
        .layer(axum::middleware::from_fn_with_state(
            ctx.clone(),
            dogfood::capture_api,
        ))
        .layer(DefaultBodyLimit::max(UPLOAD_MAX))
        .layer(axum::middleware::from_fn_with_state(
            identity.clone(),
            tenant::layer,
        ))
        .layer(axum::Extension(identity.clone()));
    if let Some(relay) = &production {
        api = api
            .layer(axum::Extension(production::Enabled))
            .layer(axum::Extension(relay.clone()));
    }
    // The sandbox signs a read-only assets pass for a deck build (sandbox.rs).
    let mut sandbox = sandbox::router().layer(DefaultBodyLimit::max(UPLOAD_MAX));
    if let Some(relay) = &production {
        sandbox = sandbox.layer(axum::Extension(relay.clone()));
    }
    let mut app = Router::new()
        // The shell API is the only part that runs on a cookie session.
        .nest("/api", api)
        // The sandbox authenticates with its token and nothing else, so the
        // session layer deliberately does not apply to it.
        .nest("/s", sandbox);
    if let Some(relay) = production {
        app = app.merge(production::router(relay));
    }
    app.merge(shell_service(static_dir))
        // one timing line per routed request, by route template (timing.rs)
        .route_layer(axum::middleware::from_fn(timing::layer))
        .layer(compression())
        .layer(TraceLayer::new_for_http())
        .with_state(ctx)
}

/// Responses go out gzip- or brotli-compressed when the browser says it takes
/// them: an app's page is about 1 MB of HTML and the shell's script half a
/// megabyte, and the ALB in front compresses nothing. Level 5 is most of the
/// saving for a fraction of brotli's top level's time. Already-compressed
/// bodies (images, media, a `.clan`, a PDF) and the event stream are left alone.
fn compression() -> CompressionLayer<impl Predicate> {
    CompressionLayer::new()
        .quality(CompressionLevel::Precise(5))
        .compress_when(
            DefaultPredicate::new()
                .and(NotForContentType::const_new("application/zip"))
                .and(NotForContentType::const_new("application/pdf"))
                .and(NotForContentType::const_new("application/octet-stream"))
                .and(NotForContentType::const_new("font/"))
                // a whole video or sound file sent compressed loses its byte ranges, so seeking
                .and(NotForContentType::const_new("video/"))
                .and(NotForContentType::const_new("audio/")),
        )
}

/// Find the built shell without being told: next to the working directory in a
/// deployment, or up the tree in a checkout.
pub fn find_static() -> Option<std::path::PathBuf> {
    ["dist", "app/dist", "../app/dist", "../../app/dist"]
        .into_iter()
        .map(std::path::PathBuf::from)
        .find(|p| p.join("index.html").is_file())
}
