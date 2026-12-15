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
use crate::session::Session;

/// How long a proxied call may take to connect, and in all.
pub const CONNECT_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);
pub const CALL_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(120);

/// POST `payload` verbatim to the endpoint resolved for `request_kind`, add
/// host-side auth, return a structured envelope. RAG, model choice, prompt
/// assembly — all backend concerns behind the endpoint.
pub async fn proxy_call(cfg: &dyn HostConfig, request_kind: &str, payload: Value) -> Value {
    proxy_call_with(cfg, request_kind, payload, &[]).await
}

/// [`proxy_call`] with extra request headers the host adds (the web server's
/// signed spend scope, features/spend-caps.clan): never anything the app sent.
pub async fn proxy_call_with(
    cfg: &dyn HostConfig,
    request_kind: &str,
    payload: Value,
    headers: &[(&str, String)],
) -> Value {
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
    // A middleware or agent that never answers must not hold the app for ever.
    // A task's submit returns quickly (a long job is polled, each poll its own
    // call), so two minutes in all is generous; a connection gets ten seconds.
    let client = match reqwest::Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(CALL_TIMEOUT)
        .build()
    {
        Ok(c) => c,
        Err(e) => {
            return serde_json::json!({ "ok": false, "status": 0, "endpoint": url, "error": format!("could not set up the call: {e}") })
        }
    };
    let mut rb = client.post(&url).json(&payload);
    for (name, value) in headers {
        rb = rb.header(*name, value);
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
    let prepared = proxy_prepare(session, body)?;
    let reply = proxy_send(cfg, &prepared).await;
    Ok(proxy_finish(ctx, session, &prepared, reply))
}

/// An `/api-proxy` call made ready to send: what [`proxy_prepare`] built from the document, owned, so the
/// network wait holds no lock and no borrow (features/phase-0a.clan: a server runs the two synchronous
/// halves on its blocking pool and only the wait on its runtime).
#[derive(Debug, Clone)]
pub struct Prepared {
    kind: String,
    outgoing: Value,
}

impl Prepared {
    /// The request kind (`middleware`, `agent`, …).
    pub fn kind(&self) -> &str {
        &self.kind
    }

    /// Whether the reply is acted on ([`proxy_finish`] writes the document): a write, not a read.
    pub fn writes(&self) -> bool {
        self.kind == middleware::REQUEST_KIND
    }
}

/// The synchronous first half of [`api_proxy`]: parse the body and build the outgoing call with the open
/// artifact's intelligence layer (chain, data, schema, members, extracted text, attached deck files).
pub fn proxy_prepare(session: &Session, body: &str) -> HostResult<Prepared> {
    let req: Value = serde_json::from_str(body)
        .map_err(|e| HostError::bad_request(format!("invalid JSON: {e}")))?;
    let kind = req
        .get("request_kind")
        .and_then(|v| v.as_str())
        .unwrap_or("agent")
        .to_string();
    let mut payload = req.get("payload").cloned().unwrap_or(Value::Null);
    // Splice each attachment's cached extracted text (the `.extracted/` sidecar)
    // into the payload so the agent reads document contents, not just filenames.
    session.attach_extracted_text(&mut payload);
    let mut clan_ctx = session.clan_context_for_agent();
    // A Deck's build reads the files the person attached: their bytes go with
    // that one task, never with its polls (middleware-api §12).
    if kind == middleware::REQUEST_KIND {
        session.attach_deck_documents(&payload, &mut clan_ctx);
    }
    // The open document's client's model settings (features/ideation-fable-consent.clan): the host's word, never
    // the page's, so a page cannot claim a client agreed to a model.
    if clan_ctx.is_object() {
        clan_ctx["client_models"] = session.client_models();
    }
    let outgoing =
        serde_json::json!({ "request_kind": kind, "payload": payload, "clan": clan_ctx });
    Ok(Prepared { kind, outgoing })
}

/// The network half of [`api_proxy`]: send the prepared call and wait for the answer.
pub async fn proxy_send(cfg: &dyn HostConfig, prepared: &Prepared) -> Value {
    proxy_call(cfg, &prepared.kind, prepared.outgoing.clone()).await
}

/// [`proxy_send`] with extra headers for a middleware request only: the agent
/// endpoint is sent none of them.
pub async fn proxy_send_with(
    cfg: &dyn HostConfig,
    prepared: &Prepared,
    middleware_headers: &[(&str, String)],
) -> Value {
    let headers = if prepared.writes() {
        middleware_headers
    } else {
        &[]
    };
    proxy_call_with(cfg, &prepared.kind, prepared.outgoing.clone(), headers).await
}

/// The synchronous last half of [`api_proxy`]: a middleware reply is settled into the document
/// ([`Session::settle_middleware`]); any other reply goes back to the app as the endpoint answered.
pub fn proxy_finish(
    ctx: &Ctx,
    session: &Session,
    prepared: &Prepared,
    reply: Value,
) -> (Value, Vec<HostEvent>) {
    if prepared.writes() {
        return session.settle_middleware(ctx, reply);
    }
    (reply, Vec::new())
}

/// Home-screen prompt → the unified proxy with `request_kind = "agent"`.
pub async fn agent_prompt(cfg: &dyn HostConfig, text: &str) -> Value {
    proxy_call(cfg, "agent", serde_json::json!({ "input": text })).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::NoConfig;

    #[test]
    fn a_proxied_call_is_bounded_in_time() {
        assert_eq!(CONNECT_TIMEOUT.as_secs(), 10);
        assert!(CALL_TIMEOUT.as_secs() >= 60 && CALL_TIMEOUT.as_secs() <= 300);
    }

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
