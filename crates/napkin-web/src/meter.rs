// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Per-tenant agent quota.
//!
//! The keys are the server's, so the bill is too: a draft is roughly $0.30–0.40.
//! An uncapped demo link is a real invoice, so every call through the inference
//! proxy passes here first. The counter is in-process and resets on restart —
//! deliberately the simplest thing that makes the seam exist; a hosted
//! deployment swaps the body for a durable counter without moving the call site.

use std::collections::HashMap;
use std::sync::Mutex;

use crate::tenant::TenantId;

pub struct Meter {
    cap: u32,
    used: Mutex<HashMap<TenantId, u32>>,
}

#[derive(Clone, Copy, serde::Serialize)]
pub struct Usage {
    pub used: u32,
    pub cap: u32,
}

impl Meter {
    pub fn new(cap: u32) -> Self {
        Self {
            cap,
            used: Mutex::new(HashMap::new()),
        }
    }

    /// Charge one call, or refuse. Refusal is a 429 the shell can show.
    pub fn try_spend(&self, tenant: &TenantId) -> Result<Usage, Usage> {
        let mut used = self.used.lock().unwrap();
        let n = used.entry(tenant.clone()).or_insert(0);
        if *n >= self.cap {
            return Err(Usage {
                used: *n,
                cap: self.cap,
            });
        }
        *n += 1;
        Ok(Usage {
            used: *n,
            cap: self.cap,
        })
    }

    /// Give back one charge: the call was refused before any work started
    /// ([`refused_as_busy`]). Never below zero.
    pub fn refund(&self, tenant: &TenantId) {
        if let Some(n) = self.used.lock().unwrap().get_mut(tenant) {
            *n = n.saturating_sub(1);
        }
    }

    pub fn usage(&self, tenant: &TenantId) -> Usage {
        Usage {
            used: self.used.lock().unwrap().get(tenant).copied().unwrap_or(0),
            cap: self.cap,
        }
    }
}

/// Whether an `/api-proxy` body is charged to the quota.
///
/// Only work is charged: every call is, except a `request_kind: middleware`
/// call whose `payload.task` is `job_status` — the poll of a job already
/// paid for when it was submitted (owner decision, chat intake) — or
/// `cancel_job`, which stops one and starts nothing. A long job
/// such as `start_campaign` is polled for minutes; charging each poll would
/// spend a session's budget on waiting. `start_campaign`, `answer_question`,
/// `compose_report` and every other task are submissions and are charged.
///
/// The body is peeked the way the host will read it (`serde_json` over the
/// same bytes), and anything short of an unambiguous poll is charged: a body
/// that is not JSON, not an object, names no kind or another kind, or has no
/// `payload.task`. A malformed request is never free.
pub fn charged(body: &[u8]) -> bool {
    let Ok(req) = serde_json::from_slice::<serde_json::Value>(body) else {
        return true;
    };
    let kind = req.get("request_kind").and_then(|v| v.as_str());
    let task = req
        .get("payload")
        .and_then(|p| p.get("task"))
        .and_then(|v| v.as_str());
    !(kind == Some(napkin_host::ops::middleware::REQUEST_KIND)
        && (task == Some(napkin_host::ops::middleware::JOB_STATUS)
            || task == Some(napkin_host::ops::middleware::CANCEL_JOB)))
}

/// True when an `/api-proxy` reply says the middleware refused to start the
/// task because the document already has one running (`409 job_state`: a
/// second press of Draft or Build). No job started and nothing was spent, so
/// the charge taken before the call is given back (baseline D3: both presses
/// were charged, 2 units, while one job ran). Every other answer keeps its
/// charge, a refusal for want of a middleware or a malformed body included.
pub fn refused_as_busy(reply: &[u8]) -> bool {
    let Ok(v) = serde_json::from_slice::<serde_json::Value>(reply) else {
        return false;
    };
    v.get("ok").and_then(|o| o.as_bool()) == Some(false)
        && v.pointer("/error/type").and_then(|t| t.as_str()) == Some(JOB_STATE)
}

/// The middleware's error type for a task refused because of the state of a
/// job on the document (`server/napkin/app.py`, `TaskError(409, "job_state")`).
pub const JOB_STATE: &str = "job_state";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tenant_spends_its_own_budget_only() {
        let meter = Meter::new(2);
        let a = TenantId::mint();
        let b = TenantId::mint();

        assert!(meter.try_spend(&a).is_ok());
        assert!(meter.try_spend(&a).is_ok());
        assert!(meter.try_spend(&a).is_err(), "the cap must bite");
        assert!(meter.try_spend(&b).is_ok(), "another tenant is unaffected");
        assert_eq!(meter.usage(&a).used, 2);
    }

    #[test]
    fn a_refund_gives_back_one_charge_and_never_goes_below_zero() {
        let meter = Meter::new(3);
        let a = TenantId::mint();
        meter.refund(&a);
        assert_eq!(meter.usage(&a).used, 0);
        assert!(meter.try_spend(&a).is_ok());
        assert!(meter.try_spend(&a).is_ok());
        meter.refund(&a);
        assert_eq!(meter.usage(&a).used, 1);
    }

    #[test]
    fn only_a_busy_refusal_is_given_back() {
        let busy = br#"{"ok":false,"status":409,"data":null,"error":{"type":"job_state","message":"a start_campaign job on this document is still running"}}"#;
        assert!(refused_as_busy(busy));
        for other in [
            &br#"{"ok":true,"status":200,"data":{"job":{"id":"job_1"}},"error":null}"#[..],
            br#"{"ok":false,"status":0,"error":{"type":"no_middleware","message":"none"}}"#,
            br#"{"ok":false,"status":502,"error":"upstream returned 502"}"#,
            br#"{"ok":false,"error":"invalid JSON"}"#,
            b"not json",
        ] {
            assert!(
                !refused_as_busy(other),
                "{}",
                String::from_utf8_lossy(other)
            );
        }
    }

    #[test]
    fn only_a_job_status_poll_or_a_cancel_is_free() {
        let free = br#"{"request_kind":"middleware","payload":{"task":"job_status","input":{"job_id":"job_1"}}}"#;
        assert!(!charged(free));
        let cancel = br#"{"request_kind":"middleware","payload":{"task":"cancel_job","input":{"job_id":"job_1"}}}"#;
        assert!(!charged(cancel));
        for body in [
            &br#"{"request_kind":"middleware","payload":{"task":"start_campaign","input":{}}}"#[..],
            br#"{"request_kind":"middleware","payload":{"task":"answer_question","input":{}}}"#,
            br#"{"request_kind":"middleware","payload":{"task":"compose_report","input":{}}}"#,
            br#"{"request_kind":"agent","payload":{"task":"job_status"}}"#,
            br#"{"payload":{"task":"job_status"}}"#,
            br#"{"request_kind":"middleware","payload":{}}"#,
            br#"{"request_kind":"middleware","payload":{"task":["job_status"]}}"#,
            br#"{"request_kind":"middleware","task":"job_status"}"#,
            br#"["job_status"]"#,
            br#"{"request_kind":"middleware","payload":{"task":"job_status"}"#,
            b"",
        ] {
            assert!(charged(body), "{}", String::from_utf8_lossy(body));
        }
    }
}
