// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The shell API — what the React app calls, in place of Tauri commands.
//!
//! Every route is tenant-addressed (`/api/t/{tenant}/…`) and every handler
//! takes [`Tenant`], which is the session's identity rather than the path's.
//! The two agreeing is checked once, in the extractor.

use std::sync::Arc;
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::{Path, Query, RawQuery, State};
use axum::http::{header, StatusCode};
use axum::middleware::from_fn;
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch as patch_method, post};
use axum::{Extension, Json, Router};
use futures_core::Stream;
use napkin_host::{
    clients, export, library, proxy, Change, DocId, InstalledApp, LibraryFilter, OpenResult,
    RecentDoc, SpinoffTarget,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{ApiError, ApiResult};
use crate::state::{AppCtx, Workspace};
use crate::store::doc_id;
use crate::tenant::{Acting, Person, Tenant, TenantId};

type Ctx = State<Arc<AppCtx>>;

pub fn router() -> Router<Arc<AppCtx>> {
    Router::new()
        // Unauthenticated on purpose: a platform health check has no session,
        // and this must answer before the first visitor ever arrives.
        .route("/healthz", get(crate::health::healthz))
        // Signing in: answered without a session (the identity layer lets
        // `/auth/*` through), and off in anonymous mode.
        .route("/auth/sign-in", post(sign_in))
        .route("/auth/new-password", post(new_password))
        .route("/auth/sign-out", post(sign_out))
        .route("/auth/forgot", post(forgot))
        .route("/auth/reset/check", post(reset_check))
        .route("/auth/reset", post(reset_password))
        .route("/session", get(session))
        .route("/dogfood/events", post(crate::dogfood::post_events))
        .route("/dogfood/consent", post(crate::dogfood::post_consent))
        .route("/dogfood/export", get(crate::dogfood::get_export))
        .route("/dogfood/runlog", get(crate::dogfood::get_runlog))
        .route("/dogfood/purge", post(crate::dogfood::post_purge))
        // The three lists the shell polls answer 304 when nothing changed (etag.rs).
        .route(
            "/t/{tenant}/apps",
            get(list_apps).layer(from_fn(crate::etag::revalidate)),
        )
        .route("/t/{tenant}/apps/from/{doc}", post(install_from_document))
        .route("/t/{tenant}/recent", get(recent))
        .route(
            "/t/{tenant}/library",
            get(library_listing).layer(from_fn(crate::etag::revalidate)),
        )
        .route(
            "/t/{tenant}/clients",
            get(list_clients)
                .layer(from_fn(crate::etag::revalidate))
                .post(create_client),
        )
        .route("/t/{tenant}/clients/legacy", get(legacy_clients))
        .route("/t/{tenant}/clients/adopt", post(adopt_clients))
        .route("/t/{tenant}/clients/{id}", patch_method(update_client))
        .route("/t/{tenant}/clients/{id}/archive", post(archive_client))
        .route("/t/{tenant}/clients/{id}/restore", post(restore_client))
        .route("/t/{tenant}/home", get(home))
        .route("/t/{tenant}/documents", post(new_document))
        .route("/t/{tenant}/documents/upload", post(upload_document))
        .route("/t/{tenant}/d/{doc}", get(open_document))
        .route("/t/{tenant}/d/{doc}/human-html", get(human_html))
        .route("/t/{tenant}/d/{doc}/entry/{which}", get(entry))
        .route("/t/{tenant}/d/{doc}/data", get(document_data))
        .route("/t/{tenant}/d/{doc}/materials", get(document_materials))
        .route(
            "/t/{tenant}/d/{doc}/materials/{id}/file",
            get(document_material_file),
        )
        .route("/t/{tenant}/d/{doc}/edit-mode", post(edit_mode))
        .route("/t/{tenant}/d/{doc}/preview-html", post(preview_html_gone))
        .route("/t/{tenant}/d/{doc}/patch", post(patch))
        .route("/t/{tenant}/d/{doc}/title", post(set_title))
        .route("/t/{tenant}/d/{doc}/spinoff-targets", get(spinoff_targets))
        .route("/t/{tenant}/d/{doc}/spinoff", post(spinoff_document))
        .route("/t/{tenant}/d/{doc}/jobs/{job}/settle", post(settle_job))
        .route("/t/{tenant}/d/{doc}/download", get(download))
        .route("/t/{tenant}/d/{doc}/export", post(export_document))
        .route("/t/{tenant}/export/{handle}", get(export_download))
        .route("/t/{tenant}/agent/endpoint", get(agent_endpoint))
        .route("/t/{tenant}/agent/prompt", post(agent_prompt))
        .route("/t/{tenant}/events", get(events))
        // What the desk shows of many documents at once, no frame opened (desk.rs)
        .route("/t/{tenant}/desk", get(crate::desk::desk))
        // The People page: who signs in, and their agencies (admin only; admin.rs)
        .merge(crate::admin::router())
        .merge(crate::usage::router())
        // Production's calls to the relay, and its landing inbox (production.rs)
        .merge(crate::production::api_router())
        .merge(crate::blobs::router())
        .merge(crate::slim_admin::router())
        .merge(crate::brand_clan::router())
        .merge(crate::save::router())
        .merge(crate::trash::router())
        // What each person has seen of the guided tours (tours.rs)
        .merge(crate::tours::router())
}

/// An opened document, plus what the shell needs to render it: the capability
/// token for its app frame, and the origin that frame should load from
/// (`null` = this one, until the sandbox moves to its own hostname).
#[derive(Serialize)]
struct OpenView {
    #[serde(flatten)]
    open: OpenResult,
    token: String,
    /// The frame's public name (`tokens::frame_id`): an app's export event
    /// carries it, so each tab acts only on its own.
    frame: String,
    sandbox_origin: Option<String>,
}

fn view(ctx: &AppCtx, tenant: &TenantId, person: &str, doc: &DocId, open: OpenResult) -> OpenView {
    let token = ctx.tokens.mint(tenant, person, doc);
    OpenView {
        open,
        frame: crate::tokens::frame_id(&token),
        token,
        sandbox_origin: ctx.sandbox_origin.clone(),
    }
}

/// Open `doc` and describe it. The session is cached, so every tab of the same
/// document shares one archive; a cold open reads the archive once
/// ([`Workspace::open`]), a warm one re-reads it as it stands now.
fn open_view(
    ctx: &AppCtx,
    tenant: &TenantId,
    person: &str,
    ws: &Workspace,
    doc: DocId,
) -> ApiResult<OpenView> {
    let (_session, open) = crate::timing::phase("session", || ws.open(&doc))?;
    Ok(crate::timing::phase("token", || {
        view(ctx, tenant, person, &doc, open)
    }))
}

// ── Session ──────────────────────────────────────────────────────────────────

#[derive(Serialize)]
struct SessionInfo {
    tenant: String,
    sandbox_origin: Option<String>,
    quota: crate::meter::Usage,
    /// The signed-in person, when this server runs with accounts.
    #[serde(skip_serializing_if = "Option::is_none")]
    user: Option<crate::auth::Account>,
    /// This build records everything (features/dogfood-telemetry.clan), and
    /// whether this person has acknowledged that.
    dogfood: bool,
    consented: bool,
    /// The Production Tool is at `/production` for this person: a relay is
    /// configured and they are signed in (features/os-sign-in.clan).
    production: bool,
    /// Where Production's pictures live (`NAPKIN_PRODUCTION_MEDIA_BASE`), or
    /// null. An address base only, never a secret (features/production-in-library).
    media_base: Option<String>,
    /// The Decisions panel reads the story (features/decisions-panel-plain.clan).
    decisions_story: bool,
}

/// The shell's first call: who am I, and where do app frames live.
async fn session(
    State(ctx): Ctx,
    Tenant(tenant): Tenant,
    user: Option<Extension<crate::auth::Account>>,
    production: Option<Extension<crate::production::Enabled>>,
) -> Json<SessionInfo> {
    let user = user.map(|Extension(a)| a);
    let production = production.is_some() && user.is_some();
    let dogfood = ctx.dogfood.is_some() && user.is_some();
    let consented = match (&ctx.dogfood, &user) {
        (Some(d), Some(a)) => d.consented(&a.username),
        _ => false,
    };
    Json(SessionInfo {
        tenant: tenant.to_string(),
        sandbox_origin: ctx.sandbox_origin.clone(),
        quota: ctx.meter.usage(&tenant),
        user,
        dogfood,
        consented,
        production,
        media_base: ctx.media_base.clone(),
        decisions_story: ctx.flags().decisions_story,
    })
}

// ── Signing in ───────────────────────────────────────────────────────────────

/// `{user, agency}` (the sign-in screen), or `{username: "user@agency"}` as
/// before. `password` is ignored where the provider has none.
#[derive(serde::Deserialize)]
struct SignInBody {
    #[serde(default)]
    username: Option<String>,
    #[serde(default)]
    user: Option<String>,
    #[serde(default)]
    agency: Option<String>,
    #[serde(default)]
    password: String,
}

impl SignInBody {
    fn sign_in_name(&self) -> String {
        match (&self.user, &self.agency) {
            (Some(u), Some(a)) => format!("{}@{}", u.trim(), a.trim()),
            _ => self.username.clone().unwrap_or_default(),
        }
    }
}

#[derive(serde::Deserialize)]
struct NewPasswordBody {
    username: String,
    session: String,
    password: String,
}

fn signed_in(identity: &crate::tenant::Identity, account: crate::auth::Account) -> Response {
    let crate::tenant::Mode::Accounts { sessions, provider } = &identity.mode else {
        return refused(StatusCode::NOT_FOUND, "sign-in is off on this server");
    };
    // marked when a password proved it: a password server takes no other cookie
    let cookie = identity.cookie(
        crate::auth::SESSION_COOKIE,
        &sessions.issue(&account, provider.uses_passwords()),
        crate::auth::SESSION_SECS,
    );
    let mut r = Json(serde_json::json!({ "ok": true, "user": account })).into_response();
    if let Ok(v) = header::HeaderValue::from_str(&cookie) {
        r.headers_mut().append(header::SET_COOKIE, v);
    }
    r
}

fn refused(status: StatusCode, msg: &str) -> Response {
    (
        status,
        Json(serde_json::json!({ "ok": false, "error": msg })),
    )
        .into_response()
}

fn answer(identity: &crate::tenant::Identity, out: crate::auth::SignIn) -> Response {
    match out {
        crate::auth::SignIn::Done(a) => signed_in(identity, a),
        // the first sign-in: the person chooses their own password next
        crate::auth::SignIn::NewPassword { session } => {
            Json(serde_json::json!({ "ok": false, "step": "new_password", "session": session }))
                .into_response()
        }
        crate::auth::SignIn::Refused(why) => refused(StatusCode::UNAUTHORIZED, &why),
    }
}

async fn sign_in(
    Extension(identity): Extension<Arc<crate::tenant::Identity>>,
    headers: header::HeaderMap,
    Json(b): Json<SignInBody>,
) -> Response {
    let crate::tenant::Mode::Accounts { provider, .. } = &identity.mode else {
        return refused(StatusCode::NOT_FOUND, "sign-in is off on this server");
    };
    let name = b.sign_in_name();
    let account = name.trim().to_ascii_lowercase();
    let ip = crate::auth::client_ip(&headers);
    let blank = b.password.is_empty();
    // Every attempt, with where it came from: under the roster nothing else
    // proves who signed in, so this log is how a misuse would be traced.
    // Never the password.
    let log = |outcome: &str| {
        tracing::info!(
            target: "napkin_web::sign_in",
            account = %account,
            ip = %ip,
            outcome,
            "sign-in"
        );
    };
    let limiter = provider.limiter();
    if limiter.is_some_and(|l| l.blocked(&account, &ip)) {
        log("too many");
        return refused(StatusCode::TOO_MANY_REQUESTS, crate::auth::TOO_MANY);
    }
    let out = provider.sign_in(&name, &b.password, &ip).await;
    log(match &out {
        crate::auth::SignIn::Done(_) => "signed in",
        crate::auth::SignIn::NewPassword { .. } if blank => "claim asked",
        crate::auth::SignIn::NewPassword { .. } => "new password asked",
        crate::auth::SignIn::Refused(_) => "refused",
    });
    // refused tries count (a blank one that reaches the password step is not
    // refused); one that goes through clears this account's from this address
    if let Some(l) = limiter {
        match &out {
            crate::auth::SignIn::Done(_) => l.succeeded(&account, &ip),
            crate::auth::SignIn::NewPassword { .. } => {}
            crate::auth::SignIn::Refused(_) => l.failed(&account, &ip),
        }
    }
    answer(&identity, out)
}

/// The one answer "Forgot password?" gives, whether or not the name is known.
pub const FORGOT_SENT: &str = "If that name is on our list with an email, a link to choose a new password is on its way. It works for 30 minutes. No email from us? Email Sai at sai@napkin.ie.";

#[derive(serde::Deserialize)]
struct ForgotBody {
    /// The sign-in name (name@agency) or the email on file.
    #[serde(default)]
    name: String,
}

/// "Forgot password?" (features/welcome-invites.clan): emails a password link
/// to the person the name or email belongs to. The answer is the same either
/// way, and the work happens after it, so neither the words nor the time say
/// whether the name is known. Each ask counts as a try against the limiter.
async fn forgot(
    Extension(identity): Extension<Arc<crate::tenant::Identity>>,
    headers: header::HeaderMap,
    Json(b): Json<ForgotBody>,
) -> Response {
    let crate::tenant::Mode::Accounts { provider, .. } = &identity.mode else {
        return refused(StatusCode::NOT_FOUND, "sign-in is off on this server");
    };
    let (Some(invites), Some(people)) = (provider.invites(), provider.people_arc()) else {
        return refused(
            StatusCode::NOT_FOUND,
            "Password links are off on this server.",
        );
    };
    let asked = b.name.trim().to_ascii_lowercase();
    if asked.is_empty() {
        return refused(
            StatusCode::BAD_REQUEST,
            "Type your sign-in name or your email.",
        );
    }
    let ip = crate::auth::client_ip(&headers);
    let key = format!("forgot:{asked}");
    if let Some(l) = provider.limiter() {
        if l.blocked(&key, &ip) {
            return refused(StatusCode::TOO_MANY_REQUESTS, crate::auth::TOO_MANY);
        }
        l.failed(&key, &ip);
    }
    tracing::info!(target: "napkin_web::sign_in", asked = %asked, ip = %ip, "password link asked");
    tokio::spawn(async move {
        let Some(id) = people.find(&asked).map(|p| p.id) else {
            return;
        };
        match invites.send_link(&people, &id, &id).await {
            Ok(crate::invites::Sent::Ok(_)) => {}
            other => {
                tracing::warn!(target: "napkin_web::people", person = %id, outcome = ?other, "password link not sent");
            }
        }
    });
    Json(serde_json::json!({ "ok": true, "message": FORGOT_SENT })).into_response()
}

#[derive(serde::Deserialize)]
struct ResetBody {
    #[serde(default)]
    token: String,
    #[serde(default)]
    password: String,
}

/// Whether a password link still works, and whose it is, for the page that
/// opens it.
async fn reset_check(
    Extension(identity): Extension<Arc<crate::tenant::Identity>>,
    Json(b): Json<ResetBody>,
) -> Response {
    let crate::tenant::Mode::Accounts { provider, .. } = &identity.mode else {
        return refused(StatusCode::NOT_FOUND, "sign-in is off on this server");
    };
    let username = provider
        .invites()
        .and_then(|i| i.link_person(&b.token))
        .filter(|id| {
            provider
                .people()
                .and_then(|p| p.active(id))
                .is_some_and(|p| p.reset.is_some())
        });
    match username {
        Some(u) => Json(serde_json::json!({ "ok": true, "username": u })).into_response(),
        None => refused(
            StatusCode::GONE,
            "This link has expired or was already used. Ask for a new one on the sign-in page.",
        ),
    }
}

/// Choose a new password with an emailed link, and be signed in with it.
async fn reset_password(
    Extension(identity): Extension<Arc<crate::tenant::Identity>>,
    headers: header::HeaderMap,
    Json(b): Json<ResetBody>,
) -> Response {
    let crate::tenant::Mode::Accounts { provider, .. } = &identity.mode else {
        return refused(StatusCode::NOT_FOUND, "sign-in is off on this server");
    };
    let (Some(invites), Some(people)) = (provider.invites(), provider.people_arc()) else {
        return refused(
            StatusCode::NOT_FOUND,
            "Password links are off on this server.",
        );
    };
    let ip = crate::auth::client_ip(&headers);
    match invites.use_link(&people, &b.token, &b.password).await {
        Ok(id) => {
            tracing::info!(target: "napkin_web::sign_in", account = %id, ip = %ip, "password chosen by link");
            let out = provider.sign_in(&id, &b.password, &ip).await;
            if let (crate::auth::SignIn::Done(a), Some(l)) = (&out, provider.limiter()) {
                l.succeeded(&a.username, &ip);
            }
            answer(&identity, out)
        }
        Err(why) => refused(StatusCode::BAD_REQUEST, &why),
    }
}

async fn new_password(
    Extension(identity): Extension<Arc<crate::tenant::Identity>>,
    headers: header::HeaderMap,
    Json(b): Json<NewPasswordBody>,
) -> Response {
    let crate::tenant::Mode::Accounts { provider, .. } = &identity.mode else {
        return refused(StatusCode::NOT_FOUND, "sign-in is off on this server");
    };
    if !provider.uses_passwords() {
        return refused(StatusCode::NOT_FOUND, "this studio has no passwords");
    }
    // a claim closed here records the address, as the sign-in log names it
    let ip = crate::auth::client_ip(&headers);
    let out = provider
        .new_password(&b.username, &b.session, &b.password, &ip)
        .await;
    if let (crate::auth::SignIn::Done(a), Some(l)) = (&out, provider.limiter()) {
        l.succeeded(&a.username, &ip);
    }
    answer(&identity, out)
}

async fn sign_out(Extension(identity): Extension<Arc<crate::tenant::Identity>>) -> Response {
    let mut r = Json(serde_json::json!({ "ok": true })).into_response();
    if let Ok(v) =
        header::HeaderValue::from_str(&identity.cookie(crate::auth::SESSION_COOKIE, "", 0))
    {
        r.headers_mut().append(header::SET_COOKIE, v);
    }
    r
}

// ── The app library ──────────────────────────────────────────────────────────

async fn list_apps(
    State(ctx): Ctx,
    Tenant(tenant): Tenant,
    headers: axum::http::HeaderMap,
) -> Response {
    let ws = ctx.workspace(&tenant);
    if let (true, Some(t)) = (ctx.flags().gen_etag, ws.tenant_store.clone()) {
        // Templates change only when one is installed or removed (features/phase-0b-gens.clan).
        let base = format!("a{}", t.gens().apps());
        let store = ws.store.clone();
        return crate::gen_etag::serve(
            ws.gen_cache.clone(),
            "apps".into(),
            base,
            &headers,
            crate::timing::Lane::Scan,
            move || {
                let apps = library::scan_apps(&*store);
                (serde_json::to_vec(&apps).unwrap_or_default(), None)
            },
        )
        .await;
    }
    crate::timing::blocking(crate::timing::Lane::Scan, move || {
        Json(library::scan_apps(&*ws.store))
    })
    .await
    .into_response()
}

async fn recent(State(ctx): Ctx, Tenant(tenant): Tenant) -> Json<Vec<RecentDoc>> {
    crate::timing::blocking(crate::timing::Lane::Scan, move || {
        Json(library::scan_recent(&*ctx.workspace(&tenant).store))
    })
    .await
}

/// Every piece of work in the tenant, by client (`?client=<id>&app=<app_id>`).
/// Uncapped and additive: `/recent` above is unchanged.
async fn library_listing(
    State(ctx): Ctx,
    Tenant(tenant): Tenant,
    RawQuery(query): RawQuery,
    headers: axum::http::HeaderMap,
) -> Response {
    use crate::timing::{blocking, single_flight, Lane};
    let ws = ctx.workspace(&tenant);
    catalog_settled(&ctx, &ws).await;
    // With generation tags on, a poll that finds nothing changed costs no scan at all
    // (features/phase-0b-gens.clan).
    if let (true, Some(base)) = (ctx.flags().gen_etag, ws.library_base()) {
        let filter_text = query.as_deref().unwrap_or("").to_string();
        let w = ws.clone();
        return crate::gen_etag::serve(
            ws.gen_cache.clone(),
            format!("library:{filter_text}"),
            base,
            &headers,
            Lane::Scan,
            move || {
                let filter = LibraryFilter::from_query(&filter_text);
                let listing = napkin_host::scan_library(&*w.store, &w.library, &filter);
                let until = crate::gen_etag::library_valid_until(&listing, &w.library.runs());
                (serde_json::to_vec(&listing).unwrap_or_default(), until)
            },
        )
        .await;
    }
    // One scan for every tab that asks while it runs (features/phase-0a.clan): ten polling tabs cost one
    // computation, in the scan lane, never a runtime worker.
    // Keyed by the tenant's write count: a request that comes after a write never joins a scan that began
    // before it.
    let (root, writes) = ws
        .tenant_store
        .as_ref()
        .map(|t| (t.root().display().to_string(), t.generation()))
        .unwrap_or_else(|| (format!("{:p}", Arc::as_ptr(&ws)), 0));
    let key = format!("library:{root}:{writes}:{}", query.as_deref().unwrap_or(""));
    let json = single_flight(Lane::Scan, key, move || {
        let filter = LibraryFilter::from_query(query.as_deref().unwrap_or(""));
        let listing = napkin_host::scan_library(&*ws.store, &ws.library, &filter);
        Arc::new(serde_json::to_vec(&listing).unwrap_or_default())
    })
    .await;
    let gzip = crate::precompress::accepts_gzip(&headers);
    let mut resp = blocking(Lane::Free, move || {
        crate::precompress::body(json.as_ref().clone(), gzip)
    })
    .await;
    resp.headers_mut().insert(
        header::CONTENT_TYPE,
        header::HeaderValue::from_static("application/json"),
    );
    resp
}

/// With the `catalog` flag on and the tenant's catalog still starting (a deploy's first requests), wait for
/// it, up to 60 s, rather than read every document a second time beside its boot. Starting from the kept
/// catalog only `fstat`s the files, so this is seconds (UAT, 2026-12-09: the first `/library` after a deploy
/// scanned for 145 s beside the boot and readiness failed). Only while a boot runs: a catalog whose boot
/// failed is not waited on, and a boot that runs past 60 s falls back to the scan.
pub(crate) async fn catalog_settled(ctx: &AppCtx, ws: &crate::state::Workspace) {
    if !ctx.flags().catalog {
        return;
    }
    let Some(ts) = ws.tenant_store.as_ref() else {
        return;
    };
    for _ in 0..600 {
        match ts.catalog_store() {
            Some(c) if !c.catalog().ready() && c.is_booting() => {
                tokio::time::sleep(std::time::Duration::from_millis(100)).await
            }
            _ => return,
        }
    }
}

// ── Clients ──────────────────────────────────────────────────────────────────

async fn list_clients(
    State(ctx): Ctx,
    Tenant(tenant): Tenant,
    RawQuery(query): RawQuery,
    headers: axum::http::HeaderMap,
) -> ApiResult<Response> {
    let archived = napkin_host::routes::query_param(query.as_deref().unwrap_or(""), "archived")
        .is_some_and(|v| v == "1" || v == "true");
    let ws = ctx.workspace(&tenant);
    if let (true, Some(t)) = (ctx.flags().gen_etag, ws.tenant_store.clone()) {
        // The client list changes only with the registry (features/phase-0b-gens.clan). An unreadable
        // registry takes the slow path, which answers its error.
        let base = format!("r{}", t.gens().registry());
        let store = ws.store.clone();
        let probe = store.clone();
        let readable = crate::timing::blocking(crate::timing::Lane::Free, move || {
            clients::list(&*probe, archived).is_ok()
        })
        .await;
        if readable {
            return Ok(crate::gen_etag::serve(
                ws.gen_cache.clone(),
                format!("clients:{archived}"),
                base,
                &headers,
                crate::timing::Lane::Free,
                move || {
                    let list = clients::list(&*store, archived).unwrap_or_default();
                    (serde_json::to_vec(&list).unwrap_or_default(), None)
                },
            )
            .await);
        }
    }
    crate::timing::blocking(crate::timing::Lane::Free, move || {
        Ok(Json(clients::list(&*ws.store, archived)?).into_response())
    })
    .await
}

#[derive(Deserialize)]
struct NewClient {
    name: String,
    #[serde(default)]
    material: Option<String>,
}

async fn create_client(
    State(ctx): Ctx,
    Acting(acting): Acting,
    Tenant(tenant): Tenant,
    Json(body): Json<NewClient>,
) -> ApiResult<(StatusCode, Json<clients::ClientRecord>)> {
    crate::timing::blocking(crate::timing::Lane::Write, move || {
        let ws = ctx.workspace(&tenant);
        let c = clients::create_client(&*ws.store, &acting, &body.name, body.material.as_deref())?;
        Ok((StatusCode::CREATED, Json(c)))
    })
    .await
}

async fn update_client(
    State(ctx): Ctx,
    Acting(acting): Acting,
    Tenant(tenant): Tenant,
    Path((_t, id)): Path<(String, String)>,
    Json(body): Json<clients::ClientPatch>,
) -> ApiResult<Json<clients::ClientRecord>> {
    crate::timing::blocking(crate::timing::Lane::Write, move || {
        let ws = ctx.workspace(&tenant);
        Ok(Json(clients::update_client(
            &*ws.store, &acting, &id, body,
        )?))
    })
    .await
}

async fn archive_client(
    State(ctx): Ctx,
    Acting(acting): Acting,
    Tenant(tenant): Tenant,
    Path((_t, id)): Path<(String, String)>,
) -> ApiResult<Json<clients::ClientRecord>> {
    crate::timing::blocking(crate::timing::Lane::Write, move || {
        let ws = ctx.workspace(&tenant);
        Ok(Json(clients::set_archived(&*ws.store, &acting, &id, true)?))
    })
    .await
}

async fn restore_client(
    State(ctx): Ctx,
    Acting(acting): Acting,
    Tenant(tenant): Tenant,
    Path((_t, id)): Path<(String, String)>,
) -> ApiResult<Json<clients::ClientRecord>> {
    crate::timing::blocking(crate::timing::Lane::Write, move || {
        let ws = ctx.workspace(&tenant);
        Ok(Json(clients::set_archived(
            &*ws.store, &acting, &id, false,
        )?))
    })
    .await
}

/// The free-text client names the documents carry that no client has yet:
/// what "Adopt clients" offers.
async fn legacy_clients(
    State(ctx): Ctx,
    Tenant(tenant): Tenant,
) -> ApiResult<Json<Vec<clients::LegacyName>>> {
    crate::timing::blocking(crate::timing::Lane::Scan, move || {
        Ok(Json(clients::legacy_offer(&*ctx.workspace(&tenant).store)?))
    })
    .await
}

#[derive(Deserialize)]
struct Adopt {
    names: Vec<String>,
}

/// Turn the free-text client names a person picked into clients, and link
/// the documents that name them.
async fn adopt_clients(
    State(ctx): Ctx,
    Acting(acting): Acting,
    Tenant(tenant): Tenant,
    Json(body): Json<Adopt>,
) -> ApiResult<Json<clients::Adopted>> {
    crate::timing::blocking(crate::timing::Lane::Write, move || {
        let ws = ctx.workspace(&tenant);
        Ok(Json(clients::adopt(&*ws.store, &acting, &body.names)?))
    })
    .await
}

/// Install a template the user has already uploaded — the web's answer to
/// "open a .clan, then install it", where the desktop passes a file path.
async fn install_from_document(
    State(ctx): Ctx,
    Tenant(tenant): Tenant,
    Path((_t, doc)): Path<(String, String)>,
) -> ApiResult<Json<InstalledApp>> {
    crate::timing::blocking(crate::timing::Lane::Write, move || {
        let ws = ctx.workspace(&tenant);
        let bytes = ws.store.read(&DocId::new(doc))?;
        Ok(Json(library::install_app(&*ws.store, bytes)?))
    })
    .await
}

#[derive(Deserialize)]
struct NewDocument {
    app_id: String,
    #[serde(default)]
    title: Option<String>,
    /// The client the document is for: a registry id. Unknown ids (and ids of
    /// another tenant's clients, which this tenant's registry does not hold)
    /// are `404`.
    #[serde(default)]
    client_id: Option<String>,
}

async fn new_document(
    State(ctx): Ctx,
    Tenant(tenant): Tenant,
    Extension(Person(person)): Extension<Person>,
    Json(body): Json<NewDocument>,
) -> ApiResult<Json<OpenView>> {
    crate::timing::blocking(crate::timing::Lane::Write, move || {
        let ws = ctx.workspace(&tenant);
        let client = clients::get_named(&*ws.store, body.client_id.as_deref())?;
        let doc =
            library::create_instance_for(&*ws.store, &body.app_id, body.title, client.as_ref())?;
        Ok(Json(open_view(&ctx, &tenant, &person, &ws, doc)?))
    })
    .await
}

/// Which installed apps will take this document as a spin-off source.
async fn spinoff_targets(
    State(ctx): Ctx,
    Tenant(tenant): Tenant,
    Path((_t, doc)): Path<(String, String)>,
) -> ApiResult<Json<Vec<SpinoffTarget>>> {
    crate::timing::blocking(crate::timing::Lane::Scan, move || {
        let (ws, session, id) = doc_session(&ctx, &tenant, &doc)?;
        // The session may not have this document open yet; opening is what makes
        // `app_id` answerable.
        session.open(id)?;
        Ok(Json(library::spinoff_targets(
            &*ws.store,
            session.app_id().as_deref(),
        )))
    })
    .await
}

#[derive(Deserialize)]
struct Spinoff {
    app_id: String,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    map: Option<String>,
}

/// Branch this document into another app, carrying its data and its decisions,
/// and open the result. As the tenant: a source that says it is another
/// tenant's is refused (`403`, Contract 4 §5.1).
async fn spinoff_document(
    State(ctx): Ctx,
    Acting(acting): Acting,
    Tenant(tenant): Tenant,
    Extension(Person(person)): Extension<Person>,
    Path((_t, doc)): Path<(String, String)>,
    Json(body): Json<Spinoff>,
) -> ApiResult<Json<OpenView>> {
    crate::timing::blocking(crate::timing::Lane::Write, move || {
        let ws = ctx.workspace(&tenant);
        let out = library::spinoff_document_as(
            &*ws.store,
            &acting,
            &DocId::new(doc),
            &body.app_id,
            body.title,
            body.map,
        )?;
        Ok(Json(open_view(&ctx, &tenant, &person, &ws, out)?))
    })
    .await
}

/// Accept an uploaded `.clan` as a document of this tenant and open it.
///
/// Templates are stored the same way: the shell sees `is_template` and offers
/// to install, exactly as the desktop does when a template is opened.
async fn upload_document(
    State(ctx): Ctx,
    Tenant(tenant): Tenant,
    Extension(Person(person)): Extension<Person>,
    body: Bytes,
) -> ApiResult<Json<OpenView>> {
    crate::timing::blocking(crate::timing::Lane::Write, move || {
        if body.is_empty() {
            return Err(ApiError::new(400, "empty upload"));
        }
        let ws = ctx.workspace(&tenant);
        let doc = doc_id(&format!("upload-{}", uuid::Uuid::new_v4().simple()));
        // Refuse anything that is not a readable archive, rather than leaving a
        // corrupt document in the library — so check before writing, not after.
        if let Err(e) = clan_sdk::ClanFile::from_bytes(body.to_vec()) {
            return Err(ApiError::new(400, format!("not a readable .clan: {e}")));
        }
        // A fresh uuid: this is a new document, never a replacement. A Production
        // project also gets a new identity of its own (save.rs).
        let bytes = crate::save::with_fresh_identity(&body);
        // Stored as handed in, never slimmed on the way: it downloads byte
        // for byte as it came until its first save (features/slim-raw-copy).
        let change = Change::create(doc.clone(), bytes);
        match &ws.tenant_store {
            Some(store) => store.apply_as_given(&change)?,
            None => ws.store.apply(&change)?,
        };
        Ok(Json(open_view(&ctx, &tenant, &person, &ws, doc)?))
    })
    .await
}

async fn home(
    State(ctx): Ctx,
    Tenant(tenant): Tenant,
    Extension(Person(person)): Extension<Person>,
) -> ApiResult<Json<OpenView>> {
    crate::timing::blocking(crate::timing::Lane::Write, move || {
        let ws = ctx.workspace(&tenant);
        let doc = library::ensure_home(&*ws.store)?;
        Ok(Json(open_view(&ctx, &tenant, &person, &ws, doc)?))
    })
    .await
}

// ── One document ─────────────────────────────────────────────────────────────

/// Resolve `{doc}` for this tenant, giving back its workspace and session.
pub(crate) fn doc_session(
    ctx: &AppCtx,
    tenant: &TenantId,
    doc: &str,
) -> ApiResult<(Arc<Workspace>, Arc<napkin_host::Session>, DocId)> {
    let ws = ctx.workspace(tenant);
    let id = DocId::new(doc);
    let session = crate::timing::phase("session", || ws.session(&id))?;
    Ok((ws, session, id))
}

async fn open_document(
    State(ctx): Ctx,
    Tenant(tenant): Tenant,
    Extension(Person(person)): Extension<Person>,
    Path((_t, doc)): Path<(String, String)>,
) -> ApiResult<Json<OpenView>> {
    // An open reads and verifies the archive: blocking work, off the runtime's workers.
    let lane = ctx.workspace(&tenant).open_lane(&DocId::new(doc.as_str()));
    let open = crate::timing::blocking(lane, move || {
        let ws = ctx.workspace(&tenant);
        open_view(&ctx, &tenant, &person, &ws, DocId::new(doc))
    })
    .await?;
    Ok(Json(open))
}

async fn human_html(
    State(ctx): Ctx,
    Tenant(tenant): Tenant,
    Path((_t, doc)): Path<(String, String)>,
) -> ApiResult<Response> {
    let lane = ctx.workspace(&tenant).open_lane(&DocId::new(doc.as_str()));
    crate::timing::blocking(lane, move || {
        let (_ws, session, _) = doc_session(&ctx, &tenant, &doc)?;
        let html = session.human_html()?;
        Ok(([(header::CONTENT_TYPE, "text/html; charset=utf-8")], html).into_response())
    })
    .await
}

async fn entry(
    State(ctx): Ctx,
    Tenant(tenant): Tenant,
    Path((_t, doc, which)): Path<(String, String, String)>,
) -> ApiResult<Response> {
    let lane = ctx.workspace(&tenant).open_lane(&DocId::new(doc.as_str()));
    crate::timing::blocking(lane, move || {
        let path = match which.as_str() {
            "data" => "shared/data.yaml",
            "chain" => "agent/decision-chain.yaml",
            "state" => "agent/state.yaml",
            "context" => "agent/context.md",
            other => return Err(ApiError::new(404, format!("no such entry: {other}"))),
        };
        let (_ws, session, _) = doc_session(&ctx, &tenant, &doc)?;
        let text = session.entry_string(path)?;
        Ok(([(header::CONTENT_TYPE, "text/plain; charset=utf-8")], text).into_response())
    })
    .await
}

/// One document's data as JSON, read as it stands now, with the hash the OS's
/// links compare (`clan_sdk::Carried.data_sha256`: sha256 of its
/// `shared/data.yaml`). Read-only. The Production Tool at `/production`, a
/// page of this origin on the same session, reads a Brief Maker brief through
/// it to freeze the brief's spine on a Brief node, and reads it again to say
/// "Brief changed: update?" (features/brief-node.clan). The tool is not an OS
/// document, so it keeps its own frozen copy rather than `data.upstream`.
async fn document_data(
    State(ctx): Ctx,
    Tenant(tenant): Tenant,
    Path((_t, doc)): Path<(String, String)>,
) -> ApiResult<Json<Value>> {
    let lane = ctx.workspace(&tenant).open_lane(&DocId::new(doc.as_str()));
    crate::timing::blocking(lane, move || {
        let ws = ctx.workspace(&tenant);
        let (session, _) = crate::timing::phase("session", || ws.open(&DocId::new(doc.clone())))?;
        let now = session
            .document_now()
            .ok_or_else(|| ApiError::new(404, "no such document"))?;
        let yaml = session.entry_string("shared/data.yaml")?;
        // The approvals count, as Brief Maker counts them for its "v2" (a person's
        // version of the brief); `revision` is not that.
        let approvals = session.decisions_view().map(|v| v.approvals()).unwrap_or(0);
        Ok(Json(serde_json::json!({
            "document_id": now["id"],
            "approvals": approvals,
            "version": approvals.max(1),
            "path": doc,
            "app_id": session.app_id(),
            "title": session.title()?,
            "revision": now["revision"],
            "data": now["data"],
            "data_sha256": clan_sdk::hash::sha256_prefixed(yaml.as_bytes()),
        })))
    })
    .await
}

/// Every file attached to a document, with its words (`ops::materials`). The
/// Production Tool reads a linked brief's own files through it, so a Set's
/// Producer reads the tender and the schedule and not only the brief written
/// from them (features/producer-reads-all.clan). Read-only, in the caller's
/// workspace only, like [`document_data`]; kept by nobody on the way.
async fn document_materials(
    State(ctx): Ctx,
    Tenant(tenant): Tenant,
    Path((_t, doc)): Path<(String, String)>,
) -> ApiResult<Response> {
    let lane = ctx.workspace(&tenant).open_lane(&DocId::new(doc.as_str()));
    crate::timing::blocking(lane, move || {
        let (_ws, session, _) = doc_session(&ctx, &tenant, &doc)?;
        let list = session.materials()?;
        Ok(([(header::CACHE_CONTROL, "no-store")], Json(list)).into_response())
    })
    .await
}

/// One attached PDF or picture as itself (a site plan has few words to read).
async fn document_material_file(
    State(ctx): Ctx,
    Tenant(tenant): Tenant,
    Path((_t, doc, id)): Path<(String, String, String)>,
) -> ApiResult<Response> {
    let lane = ctx.workspace(&tenant).open_lane(&DocId::new(doc.as_str()));
    crate::timing::blocking(lane, move || {
        let (_ws, session, _) = doc_session(&ctx, &tenant, &doc)?;
        let (mime, bytes) = session.material_file(&id)?;
        Ok((
            [
                (header::CONTENT_TYPE, mime),
                (header::CACHE_CONTROL, "no-store".to_string()),
                (header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_string()),
                (header::CONTENT_DISPOSITION, "attachment".to_string()),
            ],
            bytes,
        )
            .into_response())
    })
    .await
}

#[derive(Deserialize)]
struct EditMode {
    active: bool,
}

async fn edit_mode(
    State(ctx): Ctx,
    Tenant(tenant): Tenant,
    Path((_t, doc)): Path<(String, String)>,
    Json(body): Json<EditMode>,
) -> ApiResult<Json<Value>> {
    crate::timing::blocking(crate::timing::Lane::Free, move || {
        let (_ws, session, _) = doc_session(&ctx, &tenant, &doc)?;
        session.set_edit_mode(body.active);
        Ok::<_, ApiError>(())
    })
    .await?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

/// The page the shell used to compose and post, for the frame to fetch back.
///
/// Gone (features/doc-open-direct.clan): the frame loads `/s/{token}/document`,
/// composed by this server. Answered `410` for one release so a shell from
/// before the change says why its frame stays empty instead of failing quietly.
async fn preview_html_gone() -> ApiResult<Json<Value>> {
    Err(ApiError::new(
        410,
        "preview-html is gone: the server composes the frame's page now \
         (GET /s/{token}/document). Reload the page to get the current shell.",
    ))
}

#[derive(Deserialize)]
struct PatchBody {
    id: String,
    content: String,
}

async fn patch(
    State(ctx): Ctx,
    Tenant(tenant): Tenant,
    Acting(acting): Acting,
    Path((_t, doc)): Path<(String, String)>,
    Json(body): Json<PatchBody>,
) -> ApiResult<Json<Value>> {
    crate::timing::blocking(crate::timing::Lane::Write, move || {
        let (_ws, session, _) = doc_session(&ctx, &tenant, &doc)?;
        session.save_patch_as(&acting, &body.id, &body.content)?;
        Ok(Json(serde_json::json!({ "ok": true })))
    })
    .await
}

#[derive(Deserialize)]
struct TitleBody {
    title: String,
}

/// Rename a document the person may not have open (UAT round 4: Production's Home renamed a film only in the
/// browser's own list, so the library and the Trash kept the old name). The same host operation as an open
/// document's `/set-title`: the manifest's title, a decision recorded as the person. 400 for an empty title.
async fn set_title(
    State(ctx): Ctx,
    Tenant(tenant): Tenant,
    Acting(acting): Acting,
    Path((_t, doc)): Path<(String, String)>,
    Json(body): Json<TitleBody>,
) -> ApiResult<Json<Value>> {
    crate::timing::blocking(crate::timing::Lane::Write, move || {
        let title = body.title.trim();
        if title.is_empty() {
            return Err(ApiError::new(400, "missing title"));
        }
        let (_ws, session, _) = doc_session(&ctx, &tenant, &doc)?;
        let done = session.set_title_as(&acting, title)?;
        Ok(Json(done.reply))
    })
    .await
}

/// Poll one middleware job of a document the person may not have open, the
/// way its page polls it (`clan://api-proxy`, task `job_status`), so a job
/// that finished after the page closed still lands: the host applies its
/// change exactly as for the page, once (a change it already holds is
/// `already applied`). The shell's library watcher calls this for every job
/// the listing says is unsettled (`LibraryItem.jobs`). A job the middleware
/// no longer knows is forgotten. Not metered: `job_status` waits on work
/// already charged.
async fn settle_job(
    State(ctx): Ctx,
    Tenant(tenant): Tenant,
    Extension(Person(person)): Extension<Person>,
    account: Option<Extension<crate::auth::Account>>,
    relay: Option<Extension<Arc<crate::production::Relay>>>,
    Path((_t, doc, job)): Path<(String, String, String)>,
) -> ApiResult<Response> {
    if job.is_empty()
        || job.len() > 128
        || !job
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Err(ApiError::new(400, "not a job id"));
    }
    let (ws, session, id) = {
        let (c, t, d) = (ctx.clone(), tenant.clone(), doc.clone());
        let lane = ctx.workspace(&tenant).open_lane(&DocId::new(doc.as_str()));
        crate::timing::blocking(lane, move || doc_session(&c, &t, &d)).await?
    };
    // A job id names one document's job. One the host heard on another document is refused before
    // anything is asked or applied (UAT 2026-12-01: a Halden job was settled from the Tidewell tab;
    // the middleware scopes job_status to the document as well, `server/napkin/jobs.py` JobStore.get).
    if let Some(owner) = ws.library.runs().doc_of(&job) {
        if owner != id {
            return Err(ApiError::new(
                409,
                "That job belongs to another document; nothing was changed",
            ));
        }
    }
    // A Production document's jobs run in the relay, not the middleware: the host reads
    // the job there and keeps a finished one's outcome in the document's inbox.
    if session.app_id().as_deref() == Some(crate::save::PRODUCTION_APP_ID) {
        return Ok(match (relay, account) {
            (Some(Extension(relay)), Some(Extension(account))) => {
                crate::production::settle(&ctx, &tenant, &relay, &account, &doc, &job).await
            }
            _ => ApiError::new(404, "Production is not set up on this server.").into_response(),
        });
    }
    let body = serde_json::json!({
        "request_kind": "middleware",
        "payload": { "task": "job_status", "input": { "job_id": job } },
    });
    let resp = crate::sandbox::api_proxy(
        ctx.config.clone(),
        tenant.ctx_for(&person),
        session.clone(),
        body.to_string(),
        None, // a poll starts nothing: no scope
    )
    .await;
    for e in &resp.events {
        ctx.events.publish_for_doc(&tenant, e, id.as_str());
    }
    let reply: Value = serde_json::from_slice(&resp.body).unwrap_or(Value::Null);
    let lost = reply["data"]["error"]["type"] == "unknown_job"
        || (reply["ok"] == false && reply["status"] == 404);
    if lost {
        ws.library.runs().forget_job(&id, &job);
    }
    Ok((
        StatusCode::OK,
        [(header::CONTENT_TYPE, "application/json")],
        resp.body,
    )
        .into_response())
}

/// The single-file handoff: the packed archive, exactly as stored.
async fn download(
    State(ctx): Ctx,
    Tenant(tenant): Tenant,
    Path((_t, doc)): Path<(String, String)>,
) -> ApiResult<Response> {
    crate::timing::blocking(crate::timing::Lane::Export, move || {
        let (ws, session, id) = doc_session(&ctx, &tenant, &doc)?;
        // A Production project is handed out exactly as stored: the tool saves
        // these bytes back, and the version it names is their hash.
        let bytes = if session.app_id().as_deref() == Some(crate::save::PRODUCTION_APP_ID) {
            session.stored_bytes()?
        } else {
            session.raw_bytes()?
        };
        let name = format!(
            "{}.clan",
            filename_stem(&session.title().unwrap_or_default())
        );
        let mut resp = attachment("application/zip", &name, bytes);
        // The version a save names in If-Match (contract 2.2): the stored one.
        if let Some(v) = session.current_version() {
            if let Ok(h) = header::HeaderValue::from_str(&format!("\"{v}\"")) {
                resp.headers_mut().insert(header::ETAG, h);
            }
        }
        if let Some(ms) = ws.tenant_store.as_ref().and_then(|t| t.saved_at_ms(&id)) {
            if let Some(at) = chrono::DateTime::from_timestamp_millis(ms as i64) {
                if let Ok(h) = header::HeaderValue::from_str(
                    &at.to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
                ) {
                    resp.headers_mut().insert("x-saved-at", h);
                }
            }
        }
        Ok(resp)
    })
    .await
}

#[derive(Deserialize)]
struct ExportRequestBody {
    #[serde(default = "default_kind")]
    kind: String,
    #[serde(default)]
    provenance: bool,
    #[serde(default)]
    no_brand: bool,
}

fn default_kind() -> String {
    "pdf".into()
}

/// Compose an export and hand its handle back to the tab that asked.
///
/// Only in this reply: the tenant's event stream reaches every tab (in
/// accounts mode, the whole agency), and a single-use handle broadcast there
/// was claimed by whichever tab got to it first (features/pdf-export.clan).
async fn export_document(
    State(ctx): Ctx,
    Tenant(tenant): Tenant,
    Path((_t, doc)): Path<(String, String)>,
    Json(body): Json<ExportRequestBody>,
) -> ApiResult<Json<Value>> {
    crate::timing::blocking(crate::timing::Lane::Export, move || {
        let kind = if body.kind == "pdf" { "pdf" } else { "html" };
        let composed = doc_session(&ctx, &tenant, &doc).and_then(|(_ws, session, _)| {
            let (html, filename) = session.compose_export(body.provenance, body.no_brand)?;
            Ok::<_, ApiError>((export::write_temp_html(&html)?, filename))
        });
        let (tmp, filename) = composed.inspect_err(|e| {
            tracing::warn!(tenant = %tenant, doc = %doc, error = %e.0.message, "export could not be composed");
        })?;
        let handle = ctx.exports.stash(&tenant, tmp, filename.clone(), None);
        Ok(Json(serde_json::json!({
            "ok": true, "handle": handle, "filename": filename, "kind": kind,
        })))
    })
    .await
}

#[derive(Deserialize)]
struct ExportKind {
    #[serde(default = "default_kind")]
    kind: String,
    /// The asking frame's token, for an export an app made itself.
    #[serde(default)]
    token: Option<String>,
}

/// Claim a composed export, rendering it on the way out. Single use.
async fn export_download(
    State(ctx): Ctx,
    Tenant(tenant): Tenant,
    Path((_t, handle)): Path<(String, String)>,
    Query(q): Query<ExportKind>,
) -> ApiResult<Response> {
    crate::timing::blocking(crate::timing::Lane::Export, move || {
        let kind = match q.kind.as_str() {
            "pdf" => "pdf",
            "pptx" => "pptx",
            "json" => "json",
            _ => "html",
        };
        let (tmp, filename) = ctx
            .exports
            .take(&tenant, &handle, q.token.as_deref())
            .ok_or_else(|| ApiError::new(404, "no such export (already claimed, or expired)"))?;

        // finish_export writes to a destination and consumes the source; give it a
        // temp destination and hand the bytes to the browser.
        let dest = std::env::temp_dir().join(format!("napkin-export-{handle}.{kind}"));
        let dest_str = dest.display().to_string();
        export::finish_export(kind, &tmp, &dest_str).inspect_err(|e| {
            tracing::warn!(tenant = %tenant, export = %filename, kind, error = %e.message, "export failed");
        })?;
        let bytes = std::fs::read(&dest).map_err(|e| ApiError::new(500, e.to_string()))?;
        let _ = std::fs::remove_file(&dest);

        let ct = match kind {
            "pdf" => "application/pdf",
            "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            "json" => "application/json",
            _ => "text/html; charset=utf-8",
        };
        Ok(attachment(ct, &format!("{filename}.{kind}"), bytes))
    })
    .await
}

// ── The agent ────────────────────────────────────────────────────────────────

async fn agent_endpoint(State(ctx): Ctx, Tenant(_t): Tenant) -> Json<Value> {
    let (url, _, _) = napkin_host::resolve_proxy(&*ctx.config, "agent");
    Json(serde_json::json!({ "endpoint": url }))
}

#[derive(Deserialize)]
struct Prompt {
    text: String,
}

async fn agent_prompt(
    State(ctx): Ctx,
    Tenant(tenant): Tenant,
    who: Option<axum::Extension<crate::auth::Account>>,
    Json(body): Json<Prompt>,
) -> ApiResult<Json<Value>> {
    if let (Some(u), Some(axum::Extension(a))) = (&ctx.usage, &who) {
        if !u.may_start(&a.username) {
            return Err(ApiError::new(429, crate::usage::reached_message()));
        }
    }
    spend(&ctx, &tenant)?;
    Ok(Json(proxy::agent_prompt(&*ctx.config, &body.text).await))
}

/// Charge one agent call to the tenant, or refuse with a 429 the shell shows.
pub fn spend(ctx: &AppCtx, tenant: &TenantId) -> ApiResult<()> {
    ctx.meter.try_spend(tenant).map(|_| ()).map_err(|u| {
        ApiError::new(
            429,
            format!(
                "agent quota reached for this session ({}/{})",
                u.used, u.cap
            ),
        )
    })
}

// ── Host → shell ─────────────────────────────────────────────────────────────

/// One SSE stream per tenant, carrying the same events the desktop delivers
/// as Tauri events, each with id `<boot>.<seq>`. A reconnect's
/// `Last-Event-ID` is replayed what it missed, or told `resync`; every stream
/// opens with `hello` and ends when the process stops (`events::EventBus::sse`).
async fn events(
    State(ctx): Ctx,
    Tenant(tenant): Tenant,
    headers: axum::http::HeaderMap,
) -> Sse<impl Stream<Item = Result<Event, std::convert::Infallible>>> {
    let last = headers.get("last-event-id").and_then(|v| v.to_str().ok());
    let stream = ctx.events.sse(&tenant, last);
    Sse::new(stream).keep_alive(KeepAlive::new().interval(Duration::from_secs(15)))
}

// ── Helpers ──────────────────────────────────────────────────────────────────

fn filename_stem(title: &str) -> String {
    let t = title.trim();
    let base: String = (if t.is_empty() { "document" } else { t })
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '.' || c == '-' {
                c
            } else {
                '-'
            }
        })
        .collect();
    base
}

fn attachment(content_type: &str, filename: &str, bytes: Vec<u8>) -> Response {
    (
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, content_type.to_string()),
            (
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"{filename}\""),
            ),
        ],
        bytes,
    )
        .into_response()
}
