// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Read the environment, build the service, serve it.

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;

use napkin_host::FsConfig;
use napkin_web::auth::{Cognito, Gate, Local, Provider, Roster, Sessions};
use napkin_web::people::People;
use napkin_web::state::AppCtx;
use napkin_web::tenant::{Identity, Mode};

struct Settings {
    addr: SocketAddr,
    data_root: PathBuf,
    config_dir: PathBuf,
    static_dir: Option<PathBuf>,
    seed_dir: Option<PathBuf>,
    sandbox_origin: Option<String>,
    agent_cap: u32,
    secure_cookie: bool,
}

/// Who checks passwords, from the environment:
///   NAPKIN_AUTH=none     anonymous sessions (the default: tests and demos)
///   NAPKIN_AUTH=local    accounts in NAPKIN_AUTH_USERS (default <data>/accounts.json)
///   NAPKIN_AUTH=cognito  a Cognito user pool: NAPKIN_COGNITO_REGION, NAPKIN_COGNITO_CLIENT_ID
///   NAPKIN_AUTH=roster   no passwords: a user name and agency in the people store
///                        (<data>/_people), seeded once from NAPKIN_AUTH_ROSTER
///                        (`user@agency<TAB>Display name` lines)
/// Under local or cognito, NAPKIN_AUTH_ROSTER keeps the same people store as a
/// gate: a password signs in only a person active on it, and the People page
/// and the agencies' looks stay (features/uat-password-sign-in.clan). The
/// first such start flags everyone on it to claim their account once with a
/// blank password, which needs NAPKIN_CLAIM_SECRET (32+ bytes; unset, no claims).
/// Without NAPKIN_AUTH_ROSTER, local and cognito keep no list.
/// With accounts, NAPKIN_SESSION_SECRET (32+ bytes) signs the session cookies;
/// every server behind one load balancer gets the same one.
fn identity(data_root: &std::path::Path, secure: bool) -> Identity {
    let mode = env_string("NAPKIN_AUTH").unwrap_or_else(|| "none".into());
    if mode == "none" {
        return Identity::anonymous(secure);
    }
    let secret = env_string("NAPKIN_SESSION_SECRET").unwrap_or_default();
    let sessions = Sessions::new(secret.as_bytes()).unwrap_or_else(|e| panic!("{e}"));
    let provider = match mode.as_str() {
        "local" => {
            let local = Local::new(local_users(data_root));
            Provider::Local(match people_gate(data_root) {
                Some(gate) => {
                    let directory = Arc::new(napkin_web::invites::LocalDirectory(Arc::new(
                        Local::new(local_users(data_root)),
                    )));
                    local.listed(with_invites(gate, directory, data_root))
                }
                None => local,
            })
        }
        "cognito" => {
            let cognito = Cognito::new(
                &env_string("NAPKIN_COGNITO_REGION")
                    .expect("NAPKIN_COGNITO_REGION is required with NAPKIN_AUTH=cognito"),
                &env_string("NAPKIN_COGNITO_CLIENT_ID")
                    .expect("NAPKIN_COGNITO_CLIENT_ID is required with NAPKIN_AUTH=cognito"),
            );
            Provider::Cognito(match people_gate(data_root) {
                Some(gate) => match env_string("NAPKIN_COGNITO_POOL_ID") {
                    Some(pool) => {
                        let aws = Arc::new(napkin_web::aws::Aws::new(
                            &env_string("NAPKIN_COGNITO_REGION").unwrap_or_default(),
                        ));
                        let directory =
                            Arc::new(napkin_web::invites::CognitoAdmin::new(aws, &pool));
                        cognito.listed(with_invites(gate, directory, data_root))
                    }
                    None => {
                        tracing::warn!(target: "napkin_web::people", "NAPKIN_COGNITO_POOL_ID is unset: no welcome emails or password links");
                        cognito.listed(gate)
                    }
                },
                None => cognito,
            })
        }
        // The people store on the data volume, seeded once from the roster file (features/people-admin.clan).
        "roster" => Provider::Roster(
            Roster::open(
                data_root.join(PEOPLE_DIR),
                &PathBuf::from(
                    env_string("NAPKIN_AUTH_ROSTER")
                        .expect("NAPKIN_AUTH_ROSTER is required with NAPKIN_AUTH=roster"),
                ),
            )
            .unwrap_or_else(|e| panic!("{e}")),
        ),
        other => panic!("NAPKIN_AUTH must be none, local, cognito or roster (got {other:?})"),
    };
    Identity {
        mode: Mode::Accounts { provider, sessions },
        secure,
    }
}

/// Welcome emails and password links on a gate with claims
/// (features/welcome-invites.clan). NAPKIN_MAIL_FROM set: they go out through
/// Amazon SES in NAPKIN_MAIL_REGION (else NAPKIN_COGNITO_REGION, else
/// eu-west-1). Unset: they are kept as .eml files in <data>/_people/outbox, to
/// open and check, and none is sent. NAPKIN_STUDIO_URL is the address the
/// emails link to.
fn with_invites(
    gate: Gate,
    directory: Arc<dyn napkin_web::invites::Directory>,
    data_root: &std::path::Path,
) -> Gate {
    let Some(secret) = gate.claim_secret().map(<[u8]>::to_vec) else {
        tracing::warn!(target: "napkin_web::people", "NAPKIN_CLAIM_SECRET is unset: no welcome emails or password links");
        return gate;
    };
    let url = env_string("NAPKIN_STUDIO_URL").unwrap_or_else(|| {
        tracing::warn!(target: "napkin_web::people", "NAPKIN_STUDIO_URL is unset: emails link to http://localhost:8080");
        "http://localhost:8080".into()
    });
    let mailer: Arc<dyn napkin_web::invites::Mailer> = match env_string("NAPKIN_MAIL_FROM") {
        Some(from) => {
            let region = env_string("NAPKIN_MAIL_REGION")
                .or_else(|| env_string("NAPKIN_COGNITO_REGION"))
                .unwrap_or_else(|| "eu-west-1".into());
            tracing::info!(target: "napkin_web::people", from = %from, region = %region, "emails go out through SES");
            Arc::new(napkin_web::invites::Ses::new(
                Arc::new(napkin_web::aws::Aws::new(&region)),
                &from,
            ))
        }
        None => {
            let dir = data_root.join(PEOPLE_DIR).join("outbox");
            tracing::info!(target: "napkin_web::people", dir = %dir.display(), "NAPKIN_MAIL_FROM is unset: emails are kept in the outbox, not sent");
            Arc::new(napkin_web::invites::Outbox::new(dir, "sai@napkin.ie"))
        }
    };
    gate.invites(Arc::new(napkin_web::invites::Invites::new(
        directory, mailer, &url, &secret,
    )))
}

/// The people store kept as a password provider's gate, when NAPKIN_AUTH_ROSTER
/// is set: the same store and the same refusal to start as the roster's. Its
/// first start opens the claims (once ever); NAPKIN_CLAIM_SECRET, when set,
/// lets a flagged person's blank password claim their account.
fn people_gate(data_root: &std::path::Path) -> Option<Gate> {
    let seed = PathBuf::from(env_string("NAPKIN_AUTH_ROSTER")?);
    let store = data_root.join(PEOPLE_DIR);
    let people = People::open(store, &seed).unwrap_or_else(|e| panic!("{e}"));
    match people.open_claims() {
        Ok(0) => {}
        Ok(n) => {
            tracing::info!(
                target: "napkin_web::people",
                people = n,
                "claims opened: everyone on the list may sign in once with a blank password"
            );
        }
        Err(e) => panic!("the people store could not be changed: {e:?}"),
    }
    let gate = Gate::new(Arc::new(people));
    Some(match env_string("NAPKIN_CLAIM_SECRET") {
        Some(secret) if secret.len() < 32 => {
            panic!("NAPKIN_CLAIM_SECRET must be at least 32 bytes")
        }
        Some(secret) => gate.claims(secret.as_bytes()),
        None => gate,
    })
}

fn local_users(data_root: &std::path::Path) -> PathBuf {
    env_string("NAPKIN_AUTH_USERS")
        .map(PathBuf::from)
        .unwrap_or_else(|| data_root.join("accounts.json"))
}

/// `napkin-web add-user <user@agency> [--name "Full Name"]`: an account for
/// NAPKIN_AUTH=local, with a temporary password printed once; the first
/// sign-in asks for a new one. (On AWS, infra/scripts/create-users.sh makes
/// the same accounts in the Cognito pool.)
fn add_user(args: &[String], data_root: &std::path::Path) {
    let Some(username) = args.first() else {
        eprintln!("usage: napkin-web add-user <user@agency> [--name \"Full Name\"]");
        std::process::exit(2);
    };
    let name = args
        .iter()
        .position(|a| a == "--name")
        .and_then(|i| args.get(i + 1))
        .map(String::as_str);
    let temporary = format!(
        "Napkin-{}",
        &uuid::Uuid::new_v4().simple().to_string()[..10]
    );
    let path = local_users(data_root);
    match Local::new(path.clone()).add(username, &temporary, name) {
        Ok(()) => println!(
            "{username}\t{temporary}\t(temporary; changed at first sign-in) -> {}",
            path.display()
        ),
        Err(e) => {
            eprintln!("{username}: {e}");
            std::process::exit(1);
        }
    }
}

/// Where the people store lives (crate people.rs), under the data root and outside every workspace.
const PEOPLE_DIR: &str = "_people";
/// Where the dogfood record lives, under the data root and outside every workspace.
const DOGFOOD_DIR: &str = "_dogfood";
/// Where the middleware writes its run log when it shares this volume (staging).
const RUNLOG_DIR: &str = "_runlog";

/// `NAPKIN_USAGE_KEY` (32+ bytes, shared with the middleware as its
/// `NAPKIN_USAGE_KEY`): keep each agency's AI spend under <data>/_usage and
/// hold it to its cap (features/spend-caps.clan). Unset: no spend record, no caps.
fn usage(data_root: &std::path::Path) -> Option<Arc<napkin_web::usage::Usage>> {
    let key = env_string("NAPKIN_USAGE_KEY")?;
    match napkin_web::usage::Usage::open(napkin_web::usage::dir_in(data_root), key.into_bytes()) {
        Ok(u) => Some(u),
        Err(e) => {
            eprintln!("spend caps: {e}");
            std::process::exit(1);
        }
    }
}

/// `NAPKIN_STRIPE_SECRET_KEY` and `NAPKIN_STRIPE_WEBHOOK_SECRET` (with
/// `NAPKIN_STUDIO_URL` for the pages Stripe returns to): card recharge of Nap
/// Credits (features/nap-credits.clan). Unset: Recharge says card payments are
/// not set up yet, and admins add credits by hand.
fn stripe() -> Option<Arc<napkin_web::stripe::Stripe>> {
    let key = env_string("NAPKIN_STRIPE_SECRET_KEY")?;
    let Some(hook) = env_string("NAPKIN_STRIPE_WEBHOOK_SECRET") else {
        eprintln!("card payments: NAPKIN_STRIPE_SECRET_KEY is set without NAPKIN_STRIPE_WEBHOOK_SECRET; cards stay off");
        return None;
    };
    let site = env_string("NAPKIN_STUDIO_URL").unwrap_or_else(|| "http://localhost:8080".into());
    match napkin_web::stripe::Stripe::new(key, hook, site) {
        Ok(s) => Some(Arc::new(s)),
        Err(e) => {
            eprintln!("card payments: {e}; cards stay off");
            None
        }
    }
}

/// `NAPKIN_DOGFOOD=1`: record everything consenting accounts do (staging only).
/// `NAPKIN_DOGFOOD_BODY_CAP` bytes of each body are kept (default 64 KiB).
fn dogfood(data_root: &std::path::Path) -> Option<Arc<napkin_web::dogfood::Dogfood>> {
    if env_string("NAPKIN_DOGFOOD").as_deref() != Some("1") {
        return None;
    }
    let cap = env_string("NAPKIN_DOGFOOD_BODY_CAP")
        .and_then(|v| v.parse().ok())
        .unwrap_or(napkin_web::dogfood::DEFAULT_BODY_CAP);
    Some(napkin_web::dogfood::Dogfood::start(
        data_root.join(DOGFOOD_DIR),
        Some(data_root.join(RUNLOG_DIR)),
        cap,
    ))
}

/// The Production Tool at `/production` (features/os-sign-in.clan):
///   NAPKIN_PRODUCTION_RELAY_URL     the relay (unset: no /production, no card)
///   NAPKIN_PRODUCTION_RELAY_SECRET  32+ bytes; signs the read-only assets pass a deck
///                                   build is given (the first of `new,old` in a rotation)
///   NAPKIN_PRODUCTION_SERVICE_KEY   32+ bytes; napkin-web's credential for every other
///                                   relay call (Authorization: Bearer, plus a signed user
///                                   claim; the first of `new,old`)
///   NAPKIN_PRODUCTION_STATIC        the tool's build (default /srv/napkin/production)
///   NAPKIN_PRODUCTION_MEDIA_BASE    https base of Production's pictures; told to the
///                                   tool in /api/session as `media_base` (unset: null)
///   NAPKIN_PRODUCTION_UPLOAD_ORIGIN the S3 origin the relay's presigned upload links point at;
///                                   the page's CSP connect-src names it (unset: not named)
/// Refuses to start with a relay and no sign-in, or with a short secret.
fn production(identity: &Identity) -> Option<Arc<napkin_web::production::Relay>> {
    let accounts = matches!(identity.mode, Mode::Accounts { .. });
    napkin_web::production::Config::from_vars(
        accounts,
        env_string("NAPKIN_PRODUCTION_RELAY_URL").as_deref(),
        env_string("NAPKIN_PRODUCTION_RELAY_SECRET").as_deref(),
        env_string("NAPKIN_PRODUCTION_SERVICE_KEY").as_deref(),
        env_string("NAPKIN_PRODUCTION_STATIC").as_deref(),
    )
    .unwrap_or_else(|e| panic!("{e}"))
    .map(|c| {
        Arc::new(
            napkin_web::production::Relay::new(c)
                .with_media_base(napkin_web::media::from_env())
                .with_upload_origin(napkin_web::media::upload_origin_from_env()),
        )
    })
}

fn env_string(key: &str) -> Option<String> {
    std::env::var(key).ok().filter(|v| !v.trim().is_empty())
}

/// Where to listen.
///
/// `NAPKIN_WEB_ADDR` wins when set. Otherwise `PORT` — which every container
/// platform injects — means "you are in a container", so bind every interface
/// rather than loopback, where nothing outside the container could reach us.
fn listen_addr() -> SocketAddr {
    if let Some(addr) = env_string("NAPKIN_WEB_ADDR") {
        return addr.parse().expect("NAPKIN_WEB_ADDR must be host:port");
    }
    match env_string("PORT") {
        Some(port) => format!("0.0.0.0:{port}")
            .parse()
            .expect("PORT must be a port number"),
        None => "127.0.0.1:8080".parse().unwrap(),
    }
}

impl Settings {
    fn from_env() -> Self {
        let data_root = env_string("NAPKIN_WEB_DATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("napkin-web-data"));
        Self {
            addr: listen_addr(),
            config_dir: env_string("NAPKIN_CONFIG_DIR")
                .map(PathBuf::from)
                .unwrap_or_else(|| data_root.join("config")),
            static_dir: env_string("NAPKIN_WEB_STATIC")
                .map(PathBuf::from)
                .or_else(napkin_web::find_static),
            // Unset means "same origin as the shell". Setting it is what moves
            // app frames onto their own hostname; nothing else changes.
            sandbox_origin: env_string("NAPKIN_SANDBOX_ORIGIN"),
            seed_dir: env_string("NAPKIN_WEB_SEED").map(PathBuf::from),
            agent_cap: env_string("NAPKIN_AGENT_CAP")
                .and_then(|v| v.parse().ok())
                .unwrap_or(40),
            secure_cookie: env_string("NAPKIN_WEB_SECURE_COOKIE").is_some(),
            data_root,
        }
    }
}

/// How long SIGTERM waits for requests in flight before the process exits anyway. ECS gives 30 s before
/// SIGKILL; the rest is for the shutdown hooks.
const DRAIN: std::time::Duration = std::time::Duration::from_secs(20);

/// An explicit runtime (features/phase-0a.clan): `TOKIO_WORKER_THREADS` workers (default: the CPUs the
/// container may use), and at most 32 blocking threads, so blocking work queues in its lanes instead of
/// growing threads without bound on one vCPU.
fn main() {
    let mut rt = tokio::runtime::Builder::new_multi_thread();
    rt.enable_all().max_blocking_threads(32);
    if let Some(n) = std::env::var("TOKIO_WORKER_THREADS")
        .ok()
        .and_then(|v| v.parse::<usize>().ok())
        .filter(|n| *n > 0)
    {
        rt.worker_threads(n);
    }
    rt.build()
        .expect("cannot start the tokio runtime")
        .block_on(run());
}

/// Resolves on SIGTERM (ECS stopping the task) or Ctrl-C.
async fn terminated() {
    #[cfg(unix)]
    {
        let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
            .expect("cannot listen for SIGTERM");
        tokio::select! {
            _ = term.recv() => {}
            _ = tokio::signal::ctrl_c() => {}
        }
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
    }
}

async fn run() {
    // Every target through the ordinary formatter, but the per-request
    // timing lines, which go out as bare JSON objects (timing.rs).
    use tracing_subscriber::prelude::*;
    tracing_subscriber::registry()
        .with(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "napkin_web=info,tower_http=warn".into()),
        )
        .with(
            tracing_subscriber::fmt::layer().with_filter(tracing_subscriber::filter::filter_fn(
                |m| m.target() != napkin_web::timing::TARGET,
            )),
        )
        .with(napkin_web::timing::Lines)
        .init();

    let settings = Settings::from_env();
    std::fs::create_dir_all(&settings.data_root).expect("cannot create the data directory");

    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().map(String::as_str) == Some("add-user") {
        add_user(&args[1..], &settings.data_root);
        return;
    }
    if args.first().map(String::as_str) == Some("dogfood-purge") {
        // the end of the dogfood: the whole record goes, in one command
        let root = settings.data_root.join(DOGFOOD_DIR);
        let n = napkin_web::dogfood::purge_dir(&root);
        println!("purged {n} file(s) from {}", root.display());
        // the run log's directory is the middleware's mount: empty it, keep it
        let runlog = settings.data_root.join(RUNLOG_DIR);
        let n = napkin_web::dogfood::purge_contents(&runlog);
        println!("purged {n} file(s) from {}", runlog.display());
        return;
    }
    let identity = std::sync::Arc::new(identity(&settings.data_root, settings.secure_cookie));
    let (auth, claims) = match &identity.mode {
        Mode::Anonymous => ("anonymous", false),
        Mode::Accounts { provider, .. } => (
            match (provider, provider.people().is_some()) {
                (Provider::Local(_), false) => "local accounts",
                (Provider::Local(_), true) => "local accounts + people list",
                (Provider::Cognito(_), false) => "cognito",
                (Provider::Cognito(_), true) => "cognito + people list",
                (Provider::Roster(_), _) => "roster (no passwords)",
            },
            provider.takes_claims(),
        ),
    };

    // The people list is refreshed by its own thread, never inside a request (features/phase-0b-gens.clan).
    if let Mode::Accounts { provider, .. } = &identity.mode {
        if let Some(people) = provider.people() {
            people.keep_fresh();
            let id = identity.clone();
            std::thread::Builder::new()
                .name("people-refresh".into())
                .spawn(move || loop {
                    if let Mode::Accounts { provider, .. } = &id.mode {
                        if let Some(p) = provider.people() {
                            p.recheck();
                        }
                    }
                    std::thread::sleep(napkin_web::people::RECHECK);
                })
                .expect("cannot start the people refresh thread");
        }
    }

    let dogfood = dogfood(&settings.data_root);
    let ctx = Arc::new(
        AppCtx::new(
            settings.data_root.clone(),
            Arc::new(FsConfig::new(settings.config_dir.clone())),
            settings.sandbox_origin.clone(),
            settings.agent_cap,
        )
        .with_seed(settings.seed_dir.clone())
        .with_dogfood(dogfood.clone())
        .with_token_secret(env_string("NAPKIN_SESSION_SECRET").map(String::into_bytes))
        .with_media_base(napkin_web::media::from_env())
        .with_usage(usage(&settings.data_root))
        .with_stripe(stripe()),
    );

    let production = production(&identity);
    napkin_web::health::start_sentinel(&settings.data_root);
    napkin_web::health::boot_line(&settings.data_root, &ctx.boot);
    tokio::spawn(napkin_web::health::runtime_lines());
    // Runtime flags: read now, then every 10 s, off the runtime's workers.
    ctx.reload_flags();
    {
        let ctx = ctx.clone();
        tokio::spawn(async move {
            let mut every = tokio::time::interval(std::time::Duration::from_secs(10));
            loop {
                every.tick().await;
                let c = ctx.clone();
                let _ = tokio::task::spawn_blocking(move || c.reload_flags()).await;
            }
        });
    }
    let shutdown_ctx = ctx.clone();
    let app = napkin_web::router_full(
        ctx.clone(),
        settings.static_dir.as_deref(),
        identity,
        production.clone(),
    );

    let listener = tokio::net::TcpListener::bind(settings.addr)
        .await
        .unwrap_or_else(|e| panic!("cannot bind {}: {e}", settings.addr));

    tracing::info!(
        addr = %settings.addr,
        data = %settings.data_root.display(),
        shell = %settings.static_dir.as_ref().map(|p| p.display().to_string()).unwrap_or_else(|| "(none built)".into()),
        agent_cap = settings.agent_cap,
        auth,
        claims,
        dogfood = dogfood.is_some(),
        production = %production.as_ref().map(|p| p.config.relay_url.clone()).unwrap_or_else(|| "(off)".into()),
        seed = %settings.seed_dir.as_ref().map(|p| p.display().to_string()).unwrap_or_else(|| "(none)".into()),
        "Napkin Studio OS — web",
    );

    let drain_ctx = shutdown_ctx.clone();
    axum::serve(listener, app)
        .with_graceful_shutdown(async move {
            terminated().await;
            tracing::info!(
                drain_s = DRAIN.as_secs(),
                "shutting down: draining requests in flight"
            );
            // Event streams end now, so they do not hold the drain open.
            drain_ctx.begin_shutdown();
            // A drain that outlives its budget still runs the hooks and exits cleanly.
            let late = drain_ctx.clone();
            tokio::spawn(async move {
                tokio::time::sleep(DRAIN).await;
                tracing::warn!("drain took too long: exiting with requests still in flight");
                late.run_shutdown_hooks();
                std::process::exit(0);
            });
        })
        .await
        .expect("server error");
    shutdown_ctx.run_shutdown_hooks();
    tracing::info!("shut down");
}
