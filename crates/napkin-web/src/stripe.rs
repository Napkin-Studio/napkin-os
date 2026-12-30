// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Card payments for Nap Credits, through Stripe Checkout
//! (features/nap-credits.clan).
//!
//! Dormant until Napkin's Stripe account exists: with no
//! `NAPKIN_STRIPE_SECRET_KEY` the server builds no [`Stripe`], and Recharge
//! says card payments are not set up yet. Turning it on is configuration only
//! (docs/runbooks/stripe-card-payments.md): the secret key, the webhook's
//! signing secret and `NAPKIN_STUDIO_URL`.
//!
//! Two calls, Stripe's REST API with no SDK (reqwest and hmac are already
//! here):
//!
//! - [`Stripe::checkout`] makes a Checkout Session in `payment` mode for one
//!   pack. The amount is worked out on the server from the pack and today's
//!   rate (`usage::credits`), never taken from the browser, and the session
//!   carries who to credit in its metadata.
//! - [`Stripe::verify`] checks a webhook's `Stripe-Signature` (HMAC-SHA256 of
//!   `t.payload` with the endpoint's signing secret, within 5 minutes) and
//!   reads a paid `checkout.session.completed` (or
//!   `checkout.session.async_payment_succeeded`). Credits come only from here,
//!   once per session (`Usage::card_paid`); the page Stripe returns the
//!   person to only reads their balance.
//!
//! VAT: the total charged is the pack's price plus VAT, or the price when it
//! already includes VAT (credits settings). Stripe Tax is not used.

use hmac::{Hmac, Mac};
use serde_json::Value;
use sha2::Sha256;

/// How old a webhook's signature may be.
pub const TOLERANCE_S: u64 = 300;
const API: &str = "https://api.stripe.com";

pub struct Stripe {
    key: String,
    hook: Vec<u8>,
    site: String,
    api: String,
    http: reqwest::Client,
}

/// One pack bought for one person's seat.
#[derive(Clone, Debug, PartialEq)]
pub struct Order {
    pub person: String,
    pub pack: String,
    pub credits: u32,
    pub net_eur: f64,
    pub vat_eur: f64,
    pub total_eur: f64,
    pub eur_per_credit: f64,
}

/// A paid session, read from a verified webhook.
#[derive(Clone, Debug, PartialEq)]
pub struct Paid {
    pub session: String,
    pub payment: Option<String>,
    pub person: String,
    pub credits: u32,
    pub net_eur: f64,
    pub vat_eur: f64,
}

/// `application/x-www-form-urlencoded`, as Stripe's API takes it.
fn form(pairs: &[(String, String)]) -> String {
    fn enc(s: &str) -> String {
        let mut o = String::with_capacity(s.len());
        for b in s.bytes() {
            match b {
                b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                    o.push(b as char)
                }
                b' ' => o.push('+'),
                _ => o.push_str(&format!("%{b:02X}")),
            }
        }
        o
    }
    pairs
        .iter()
        .map(|(k, v)| format!("{}={}", enc(k), enc(v)))
        .collect::<Vec<_>>()
        .join("&")
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Equal without telling how much of it matched.
fn same(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn eur_cents(eur: f64) -> i64 {
    (eur * 100.0).round() as i64
}

impl Stripe {
    /// `key`: the secret (`sk_…`) or restricted (`rk_…`) key. `hook`: the
    /// webhook endpoint's signing secret (`whsec_…`). `site`: where people
    /// open the studio (`NAPKIN_STUDIO_URL`), for the pages Stripe returns to.
    pub fn new(key: String, hook: String, site: String) -> Result<Self, String> {
        if !(key.starts_with("sk_") || key.starts_with("rk_")) {
            return Err("NAPKIN_STRIPE_SECRET_KEY must be a Stripe secret key (sk_…) or restricted key (rk_…)".into());
        }
        if !hook.starts_with("whsec_") {
            return Err(
                "NAPKIN_STRIPE_WEBHOOK_SECRET must be the webhook's signing secret (whsec_…)"
                    .into(),
            );
        }
        if !(site.starts_with("https://") || site.starts_with("http://")) {
            return Err("NAPKIN_STUDIO_URL must be an http(s) address".into());
        }
        let http = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(20))
            .build()
            .map_err(|e| e.to_string())?;
        Ok(Self {
            key,
            hook: hook.into_bytes(),
            site: site.trim_end_matches('/').to_string(),
            api: API.into(),
            http,
        })
    }

    /// Talk to another address than api.stripe.com (tests).
    pub fn with_api(mut self, api: &str) -> Self {
        self.api = api.trim_end_matches('/').to_string();
        self
    }

    /// Whether these are Stripe's test-mode keys.
    pub fn test_mode(&self) -> bool {
        self.key.starts_with("sk_test_") || self.key.starts_with("rk_test_")
    }

    /// The form of the Checkout Session for one order.
    pub fn session_form(&self, o: &Order) -> Vec<(String, String)> {
        let p = |k: &str, v: String| (k.to_string(), v);
        let what = format!("{} Nap Credits", o.credits);
        let detail = if o.vat_eur > 0.0 {
            format!("€{:.2} + VAT €{:.2}", o.net_eur, o.vat_eur)
        } else {
            format!("€{:.2}", o.net_eur)
        };
        vec![
            p("mode", "payment".into()),
            p("success_url", format!("{}/?credits=paid", self.site)),
            p("cancel_url", format!("{}/?credits=cancelled", self.site)),
            p("client_reference_id", o.person.clone()),
            p("line_items[0][quantity]", "1".into()),
            p("line_items[0][price_data][currency]", "eur".into()),
            p(
                "line_items[0][price_data][unit_amount]",
                eur_cents(o.total_eur).to_string(),
            ),
            p(
                "line_items[0][price_data][product_data][name]",
                what.clone(),
            ),
            p(
                "line_items[0][price_data][product_data][description]",
                detail,
            ),
            p("metadata[napkin_person]", o.person.clone()),
            p("metadata[napkin_pack]", o.pack.clone()),
            p("metadata[napkin_credits]", o.credits.to_string()),
            p("metadata[napkin_net_eur]", format!("{:.2}", o.net_eur)),
            p("metadata[napkin_vat_eur]", format!("{:.2}", o.vat_eur)),
            p(
                "metadata[napkin_eur_per_credit]",
                o.eur_per_credit.to_string(),
            ),
            p(
                "payment_intent_data[description]",
                format!("{what} for {}", o.person),
            ),
            p(
                "payment_intent_data[metadata][napkin_person]",
                o.person.clone(),
            ),
        ]
    }

    /// Make the Checkout Session; answers the page to send the person to.
    pub async fn checkout(&self, o: &Order) -> Result<String, String> {
        if o.credits == 0 || eur_cents(o.total_eur) < 50 {
            return Err("an order is at least 1 credit and €0.50".into());
        }
        let r = self
            .http
            .post(format!("{}/v1/checkout/sessions", self.api))
            .bearer_auth(&self.key)
            .header("Idempotency-Key", uuid::Uuid::new_v4().to_string())
            .header(
                reqwest::header::CONTENT_TYPE,
                "application/x-www-form-urlencoded",
            )
            .body(form(&self.session_form(o)))
            .send()
            .await
            .map_err(|e| format!("Stripe could not be reached: {e}"))?;
        let status = r.status();
        let v: Value = r
            .json()
            .await
            .map_err(|e| format!("Stripe's answer was not JSON: {e}"))?;
        if !status.is_success() {
            let msg = v
                .pointer("/error/message")
                .and_then(Value::as_str)
                .unwrap_or("no message");
            return Err(format!("Stripe answered {status}: {msg}"));
        }
        v.get("url")
            .and_then(Value::as_str)
            .map(str::to_string)
            .ok_or_else(|| "Stripe's session has no url".into())
    }

    fn sign(&self, t: &str, body: &[u8]) -> String {
        let mut mac = Hmac::<Sha256>::new_from_slice(&self.hook).expect("HMAC takes any key");
        mac.update(t.as_bytes());
        mac.update(b".");
        mac.update(body);
        hex(&mac.finalize().into_bytes())
    }

    /// Check a webhook and read a paid Checkout Session from it. `Ok(None)`:
    /// a genuine event this server does not act on (another type, or a
    /// session not paid yet).
    pub fn verify(&self, body: &[u8], signature: &str, now: u64) -> Result<Option<Paid>, String> {
        let mut t = None;
        let mut v1 = Vec::new();
        for part in signature.split(',') {
            match part.trim().split_once('=') {
                Some(("t", x)) => t = Some(x.to_string()),
                Some(("v1", x)) => v1.push(x.to_string()),
                _ => {}
            }
        }
        let t = t.ok_or("no timestamp")?;
        let at: u64 = t.parse().map_err(|_| "a bad timestamp")?;
        if now.abs_diff(at) > TOLERANCE_S {
            return Err("the signature is too old".into());
        }
        let want = self.sign(&t, body);
        if !v1.iter().any(|s| same(s.as_bytes(), want.as_bytes())) {
            return Err("the signature does not match".into());
        }
        let ev: Value = serde_json::from_slice(body).map_err(|e| format!("not JSON: {e}"))?;
        let kind = ev.get("type").and_then(Value::as_str).unwrap_or("");
        if !matches!(
            kind,
            "checkout.session.completed" | "checkout.session.async_payment_succeeded"
        ) {
            return Ok(None);
        }
        let o = ev
            .pointer("/data/object")
            .ok_or("no session in the event")?;
        if o.get("payment_status").and_then(Value::as_str) != Some("paid") {
            return Ok(None);
        }
        if o.get("currency").and_then(Value::as_str) != Some("eur") {
            return Err("a session not in euros".into());
        }
        let meta = |k: &str| o.pointer(&format!("/metadata/{k}")).and_then(Value::as_str);
        let Some(person) = meta("napkin_person") else {
            // Paid, but not one of ours (another integration on the account).
            return Ok(None);
        };
        let credits: u32 = meta("napkin_credits")
            .and_then(|c| c.parse().ok())
            .ok_or("a session with no credits")?;
        let num = |k: &str| meta(k).and_then(|x| x.parse::<f64>().ok()).unwrap_or(0.0);
        let session = o
            .get("id")
            .and_then(Value::as_str)
            .ok_or("a session with no id")?
            .to_string();
        Ok(Some(Paid {
            session,
            payment: o
                .get("payment_intent")
                .and_then(Value::as_str)
                .map(str::to_string),
            person: person.to_string(),
            credits,
            net_eur: num("napkin_net_eur"),
            vat_eur: num("napkin_vat_eur"),
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stripe() -> Stripe {
        Stripe::new(
            "sk_test_x".into(),
            "whsec_test".into(),
            "https://studio.example/".into(),
        )
        .unwrap()
    }

    fn order() -> Order {
        Order {
            person: "maya@acme".into(),
            pack: "pilot".into(),
            credits: 750,
            net_eur: 99.0,
            vat_eur: 22.77,
            total_eur: 121.77,
            eur_per_credit: 0.15,
        }
    }

    fn event(kind: &str, status: &str) -> Vec<u8> {
        serde_json::json!({
            "id": "evt_1", "type": kind,
            "data": { "object": {
                "id": "cs_test_1", "payment_status": status, "currency": "eur", "amount_total": 12177,
                "payment_intent": "pi_1",
                "metadata": { "napkin_person": "maya@acme", "napkin_credits": "750", "napkin_net_eur": "99.00", "napkin_vat_eur": "22.77" }
            } }
        })
        .to_string()
        .into_bytes()
    }

    #[test]
    fn keys_are_checked() {
        assert!(Stripe::new("pk_live_x".into(), "whsec_x".into(), "https://a".into()).is_err());
        assert!(Stripe::new("sk_live_x".into(), "secret".into(), "https://a".into()).is_err());
        assert!(Stripe::new("sk_live_x".into(), "whsec_x".into(), "studio".into()).is_err());
        assert!(stripe().test_mode());
    }

    #[test]
    fn the_session_charges_the_total_and_names_the_seat() {
        let f = stripe().session_form(&order());
        let get = |k: &str| {
            f.iter()
                .find(|(a, _)| a == k)
                .map(|(_, v)| v.clone())
                .unwrap()
        };
        assert_eq!(get("mode"), "payment");
        assert_eq!(get("line_items[0][price_data][unit_amount]"), "12177");
        assert_eq!(get("line_items[0][price_data][currency]"), "eur");
        assert_eq!(get("metadata[napkin_person]"), "maya@acme");
        assert_eq!(get("metadata[napkin_credits]"), "750");
        assert_eq!(get("success_url"), "https://studio.example/?credits=paid");
        assert!(form(&f).contains("line_items%5B0%5D%5Bquantity%5D=1"));
    }

    #[test]
    fn a_signed_paid_session_is_read() {
        let s = stripe();
        let body = event("checkout.session.completed", "paid");
        let sig = format!("t=1000,v1={}", s.sign("1000", &body));
        let paid = s.verify(&body, &sig, 1100).unwrap().unwrap();
        assert_eq!(paid.session, "cs_test_1");
        assert_eq!(paid.person, "maya@acme");
        assert_eq!(paid.credits, 750);
        assert_eq!(paid.payment.as_deref(), Some("pi_1"));
        assert_eq!((paid.net_eur, paid.vat_eur), (99.0, 22.77));
    }

    #[test]
    fn forged_old_or_unpaid_events_add_nothing() {
        let s = stripe();
        let body = event("checkout.session.completed", "paid");
        assert!(
            s.verify(&body, "t=1000,v1=deadbeef", 1000).is_err(),
            "wrong signature"
        );
        let sig = format!("t=1000,v1={}", s.sign("1000", &body));
        assert!(
            s.verify(&body, &sig, 1000 + TOLERANCE_S + 1).is_err(),
            "too old"
        );
        let mut changed = body.clone();
        changed.extend_from_slice(b" ");
        assert!(s.verify(&changed, &sig, 1000).is_err(), "a changed body");
        let unpaid = event("checkout.session.completed", "unpaid");
        let sig = format!("t=1000,v1={}", s.sign("1000", &unpaid));
        assert_eq!(s.verify(&unpaid, &sig, 1000).unwrap(), None);
        let other = event("payment_intent.created", "paid");
        let sig = format!("t=1000,v1={}", s.sign("1000", &other));
        assert_eq!(s.verify(&other, &sig, 1000).unwrap(), None);
    }

    #[tokio::test]
    async fn checkout_posts_the_form_and_returns_stripes_page() {
        use axum::{routing::post, Router};
        use std::sync::{Arc, Mutex};
        let seen: Arc<Mutex<Option<(String, String)>>> = Arc::default();
        let s2 = seen.clone();
        let app = Router::new().route(
            "/v1/checkout/sessions",
            post(move |headers: axum::http::HeaderMap, body: String| {
                let s2 = s2.clone();
                async move {
                    let auth = headers.get("authorization").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
                    *s2.lock().unwrap() = Some((auth, body));
                    axum::Json(serde_json::json!({ "id": "cs_test_1", "url": "https://checkout.stripe.com/c/pay/cs_test_1" }))
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let s = stripe().with_api(&format!("http://{addr}"));
        let url = s.checkout(&order()).await.unwrap();
        assert_eq!(url, "https://checkout.stripe.com/c/pay/cs_test_1");
        let (auth, body) = seen.lock().unwrap().clone().unwrap();
        assert_eq!(auth, "Bearer sk_test_x");
        assert!(body.contains("unit_amount%5D=12177"));
        assert!(body.contains("napkin_person%5D=maya%40acme"));
    }
}
