// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The one network primitive the sandbox may reach: a host-authenticated POST
//! to whatever endpoint a logical `request_kind` resolves to.

use serde_json::Value;

use crate::config::{configured, resolve_proxy, HostConfig};
use crate::ctx::Ctx;
use crate::error::{HostError, HostResult};
use crate::event::HostEvent;
use crate::ops::middleware;
use crate::outgoing::Outgoing;
use crate::session::Session;

/// POST `payload` verbatim to the endpoint resolved for `request_kind`, add
/// host-side auth, return a structured envelope. RAG, model choice, prompt
/// assembly — all backend concerns behind the endpoint.
///
/// `agency` is the signed-in person's agency; a middleware request carries it
/// in the `x-napkin-agency` header, and the middleware takes its scope from
/// it, never from the body (ADR-004, M3).
pub async fn proxy_call(
    cfg: &dyn HostConfig,
    request_kind: &str,
    outgoing: Outgoing,
    agency: Option<&str>,
) -> Value {
    let payload = outgoing.into_body();
    // The middleware never falls back to the agent URL: that endpoint does not
    // speak napkin.middleware/1, and sending it the request (and the document)
    // to refuse its answer afterwards is the fall-through M4 forbids. The app
    // is told plainly that none is configured.
    if let Some(refused) = unconfigured(cfg, request_kind) {
        return refused;
    }
    let (url, auth_kind, key) = resolve_proxy(cfg, request_kind);
    if url.trim().is_empty() {
        return serde_json::json!({ "ok": false, "status": 0, "error": format!("no endpoint configured for kind '{request_kind}'") });
    }
    let client = reqwest::Client::new();
    let mut rb = client.post(&url).json(&payload);
    if let Some(a) = agency.filter(|_| request_kind == middleware::REQUEST_KIND) {
        rb = rb.header(middleware::AGENCY_HEADER, a);
    }
    if let Some(k) = &key {
        rb = match auth_kind.as_deref() {
            Some("bearer") => rb.bearer_auth(k),
            _ => rb.header("x-api-key", k),
        };
    }
    match rb.send().await {
        Ok(resp) => {
            let status = resp.status().as_u16();
            let body = resp.text().await.unwrap_or_default();
            reply_envelope(request_kind, &url, status, body)
        }
        Err(e) => serde_json::json!({
            "ok": false, "status": 0, "endpoint": url,
            "error": format!("could not reach {url}: {e}"),
        }),
    }
}

/// The envelope for a request this host will not send: a middleware request
/// with no middleware configured.
pub fn unconfigured(cfg: &dyn HostConfig, request_kind: &str) -> Option<Value> {
    (request_kind == middleware::REQUEST_KIND && !configured(cfg, request_kind))
        .then(middleware::no_middleware)
}

/// The envelope the app gets for an upstream answer with `status` and `body`.
///
/// Upstream error bodies are not surfaced verbatim to the sandbox: on a
/// non-2xx the app sees the status and `upstream returned <status>`. The one
/// exception is `request_kind: "middleware"`, whose error bodies are part of
/// `napkin.middleware/1` (§4) and carry no request content: its
/// `{error: {type, message}}` is passed through as the envelope's `error`,
/// those two strings and nothing else, so the app can tell `invalid_input`
/// from `unknown_job`. A middleware error body that is not that shape falls
/// back to the generic message.
pub fn reply_envelope(request_kind: &str, url: &str, status: u16, body: String) -> Value {
    let ok = (200..300).contains(&status);
    let data: Value = serde_json::from_str(&body).unwrap_or(Value::String(body));
    let error = if ok {
        Value::Null
    } else {
        (request_kind == middleware::REQUEST_KIND)
            .then(|| middleware_error(&data))
            .flatten()
            .unwrap_or_else(|| Value::String(format!("upstream returned {status}")))
    };
    serde_json::json!({
        "ok": ok,
        "status": status,
        "endpoint": url,
        "data": if ok { data } else { Value::Null },
        "error": error,
    })
}

/// `{type, message}` out of a middleware error body, when it is one.
fn middleware_error(body: &Value) -> Option<Value> {
    let e = body.get("error")?;
    let kind = e.get("type")?.as_str()?;
    let message = e.get("message").and_then(Value::as_str).unwrap_or("");
    Some(serde_json::json!({ "type": kind, "message": message }))
}

/// `POST /api-proxy {request_kind, payload}` — the single, uniform network
/// route. Keys stay host-side; `payload` is forwarded verbatim, enriched with
/// the open artifact's intelligence layer so lineage, decisions, schema and
/// context travel to the agent — not just what the iframe sent.
///
/// `request_kind: "middleware"` is the one kind whose reply the host acts on:
/// see [`Session::settle_middleware`]. Every other kind comes back to the app
/// exactly as the endpoint answered, with no events.
pub async fn api_proxy(
    ctx: &Ctx,
    session: &Session,
    cfg: &dyn HostConfig,
    body: &str,
) -> HostResult<(Value, Vec<HostEvent>)> {
    let req: Value = serde_json::from_str(body)
        .map_err(|e| HostError::bad_request(format!("invalid JSON: {e}")))?;
    let kind = req
        .get("request_kind")
        .and_then(|v| v.as_str())
        .unwrap_or("agent")
        .to_string();
    let payload = req.get("payload").cloned().unwrap_or(Value::Null);
    // Humans first (features/idea-room.clan): an Idea room model task is not proxied until the team's cards
    // (or the creative director) have opened the room. Checked here, where the call is made, never in the page.
    if kind == middleware::REQUEST_KIND {
        if let Some(task) = payload.get("task").and_then(Value::as_str) {
            if crate::ops::ideas::MODEL_TASKS.contains(&task) {
                // The team goes first, whatever else is switched on or off.
                session.read(crate::ops::ideas::allow_model_task)?;
                if !crate::ops::ideas::ai_switch_on() {
                    return Err(HostError::new(
                        403,
                        "ai_off: the Idea room's AI methods are switched off",
                    ));
                }
            }
        }
    }
    // The request is built by name from the open document and the task's slots (outgoing.rs), and is the only thing
    // `proxy_call` accepts.
    let outgoing = session.outgoing(&kind, &payload)?;
    let reply = proxy_call(cfg, &kind, outgoing, ctx.scope.agency.as_deref()).await;
    if kind == middleware::REQUEST_KIND {
        return Ok(session.settle_middleware(ctx, reply));
    }
    Ok((reply, Vec::new()))
}

/// Home-screen prompt → the unified proxy with `request_kind = "agent"`.
pub async fn agent_prompt(cfg: &dyn HostConfig, text: &str) -> Value {
    proxy_call(cfg, "agent", Outgoing::prompt(text), None).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::NoConfig;

    #[test]
    fn a_middleware_request_never_falls_back_to_the_agent_url() {
        assert!(unconfigured(&NoConfig, "agent").is_none());
        let env = unconfigured(&NoConfig, "middleware").unwrap();
        assert_eq!(env["ok"], false);
        assert_eq!(env["error"]["type"], middleware::NO_MIDDLEWARE);
        assert_eq!(env["endpoint"], Value::Null, "nothing was sent anywhere");
    }

    #[test]
    fn a_middleware_error_body_reaches_the_app() {
        let body = r#"{"error":{"type":"unknown_job","message":"no such job","detail":"x"}}"#;
        let env = reply_envelope("middleware", "http://m/v1/tasks", 404, body.into());
        assert_eq!(env["ok"], false);
        assert_eq!(env["status"], 404);
        assert_eq!(
            env["error"],
            serde_json::json!({ "type": "unknown_job", "message": "no such job" }),
            "type and message only"
        );
        assert_eq!(env["data"], Value::Null);
    }

    #[test]
    fn other_kinds_and_other_bodies_stay_hidden() {
        let body = r#"{"error":{"type":"invalid_input","message":"secret prompt text"}}"#;
        let env = reply_envelope("agent", "http://a", 400, body.into());
        assert_eq!(env["error"], "upstream returned 400");
        assert_eq!(env["data"], Value::Null);

        let env = reply_envelope("middleware", "http://m", 502, "<html>bad gateway".into());
        assert_eq!(env["error"], "upstream returned 502");

        let ok = reply_envelope("middleware", "http://m", 200, r#"{"api":"x"}"#.into());
        assert_eq!(ok["ok"], true);
        assert_eq!(ok["error"], Value::Null);
        assert_eq!(ok["data"]["api"], "x");
    }
}

#[cfg(test)]
mod agency_header_tests {
    //! ADR-004 (features/client-wall.clan): the middleware takes its scope from the signed-in person's agency on
    //! every request. The host sends it in the `x-napkin-agency` header, and only to the middleware. (Here, not in an
    //! integration test: an `Outgoing` cannot be made outside the crate.)
    use super::*;
    fn run<F: std::future::Future>(f: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(f)
    }
    use crate::config::{HostConfig, ProxyConfig, WorkspaceConfig};
    use std::collections::HashMap;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    struct Cfg(String);

    impl HostConfig for Cfg {
        fn workspace(&self) -> Option<WorkspaceConfig> {
            let mut proxies = HashMap::new();
            for kind in ["middleware", "agent"] {
                proxies.insert(
                    kind.to_string(),
                    ProxyConfig {
                        endpoint: self.0.clone(),
                        auth_kind: None,
                        secret_ref: None,
                    },
                );
            }
            Some(WorkspaceConfig {
                proxies,
                agent_url: None,
            })
        }
        fn secret(&self, _: &str) -> Option<String> {
            None
        }
    }

    /// One request's raw head, as a server saw it.
    fn serve_once() -> (String, std::thread::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/v1/tasks", listener.local_addr().unwrap());
        let t = std::thread::spawn(move || {
            let (mut s, _) = listener.accept().unwrap();
            let mut buf = vec![0u8; 8192];
            let n = s.read(&mut buf).unwrap();
            let _ = s.write_all(
                b"HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{}",
            );
            String::from_utf8_lossy(&buf[..n]).to_ascii_lowercase()
        });
        (url, t)
    }

    #[test]
    fn a_middleware_request_carries_the_signed_in_persons_agency() {
        let (url, seen) = serve_once();
        run(proxy_call(
            &Cfg(url),
            "middleware",
            Outgoing::prompt("hello"),
            Some("javelin"),
        ));
        assert!(seen.join().unwrap().contains("x-napkin-agency: javelin"));
    }

    #[test]
    fn no_agency_no_header_and_no_other_kind_gets_one() {
        let (url, seen) = serve_once();
        run(proxy_call(
            &Cfg(url),
            "middleware",
            Outgoing::prompt("hello"),
            None,
        ));
        assert!(!seen.join().unwrap().contains("x-napkin-agency"));

        // The agent endpoint is not the middleware: it never learns the agency.
        let (url, seen) = serve_once();
        run(proxy_call(
            &Cfg(url),
            "agent",
            Outgoing::prompt("hello"),
            Some("javelin"),
        ));
        assert!(!seen.join().unwrap().contains("x-napkin-agency"));
    }
}
