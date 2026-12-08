// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Agents wait (features/multi-user-sync.clan; docs/analysis/multi-user-sync/
//! 03-fix-options.md §3 "Agents"; owner decision 2; test plan L7, L8, L11).
//!
//! When a Brief draft's or a Research job's result reaches a field someone is
//! editing, the host lands the rest and keeps the reply
//! (`napkin_host::ops::agent_wait`). This takes it from the session, and
//! watches the edit-lock table ([`crate::edit_locks`], its injectable clock):
//!
//! - when the person lets go, the waiting value lands as a second version in
//!   the picker, labelled with the agent's handler (the host's job-contest
//!   path; never over what the person saved);
//! - after [`crate::edit_locks::Timings::agent_cap`] (10 minutes) it lands in
//!   the picker anyway, and the job is told as `done (waiting for a choice)`.
//!
//! The landing re-applies the reply the middleware already sent: no model is
//! asked again, and what already landed is not added twice. Kept in memory,
//! as the locks are: a server restart in those minutes loses a waiting result
//! (the job's other fields have landed; the person can redraft the one field).

use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::{Arc, Mutex};

use napkin_host::ops::agent_wait::{under, Waiting};
use napkin_host::ops::field_contest::person_name;
use napkin_host::{DocId, FieldWaits, HostEvent, Session};
use serde_json::{json, Value};

use crate::state::AppCtx;
use crate::tenant::TenantId;

/// What a job that waited ends as when its cap passes: done, its value in the
/// picker for a person to choose.
pub const DONE_WAITING_FOR_A_CHOICE: &str = "done (waiting for a choice)";

#[derive(Clone, Debug)]
struct Pending {
    job: String,
    handler: String,
    /// Who started it: the landing is in their scope.
    person: String,
    fields: BTreeSet<String>,
    reply: Value,
    deadline_ms: u64,
}

type DocKey = (TenantId, String);

/// The results waiting on fields, per agency and document.
#[derive(Default)]
pub struct Waits {
    pending: Mutex<HashMap<DocKey, Vec<Pending>>>,
    watching: Mutex<HashSet<DocKey>>,
}

fn overlaps(a: &str, b: &str) -> bool {
    under(a, b) || under(b, a)
}

impl Waits {
    /// The fields results wait on for `doc` that nobody holds now.
    pub fn free_fields(&self, tenant: &TenantId, doc: &str, held: &[String]) -> Vec<String> {
        let pending = self.pending.lock().unwrap();
        let mut out: Vec<String> = pending
            .get(&(tenant.clone(), doc.to_string()))
            .into_iter()
            .flatten()
            .flat_map(|p| p.fields.iter())
            .filter(|f| !held.iter().any(|h| overlaps(h, f)))
            .cloned()
            .collect();
        out.sort();
        out.dedup();
        out
    }

    /// Keep `w` (its job's newest reply, its fields added) until it lands.
    /// True when this job was not waiting before.
    fn register(
        &self,
        tenant: &TenantId,
        doc: &str,
        person: &str,
        w: Waiting,
        deadline_ms: u64,
    ) -> bool {
        let mut pending = self.pending.lock().unwrap();
        let list = pending
            .entry((tenant.clone(), doc.to_string()))
            .or_default();
        if let Some(p) = list.iter_mut().find(|p| p.job == w.job) {
            p.fields.extend(w.fields);
            p.reply = w.reply;
            return false;
        }
        list.push(Pending {
            job: w.job,
            handler: w.handler,
            person: person.to_string(),
            fields: w.fields.into_iter().collect(),
            reply: w.reply,
            deadline_ms,
        });
        true
    }

    /// How many results wait on `doc`.
    pub fn count(&self, tenant: &TenantId, doc: &str) -> usize {
        self.pending
            .lock()
            .unwrap()
            .get(&(tenant.clone(), doc.to_string()))
            .map_or(0, Vec::len)
    }
}

fn agent_event(state: &str, doc: &str, p: &Pending, fields: &[String], job_state: &str) -> Value {
    json!({
        "path": doc, "doc": doc, "field": fields.first().cloned().unwrap_or_default(),
        "fields": fields, "state": state, "handler": p.handler,
        "name": person_name(&p.handler), "job": p.job, "job_state": job_state,
    })
}

/// After a middleware call through the sandbox: take what the session kept
/// waiting, tell the document's tabs, and start watching it.
pub fn after_proxy(
    ctx: &Arc<AppCtx>,
    tenant: &TenantId,
    person: &str,
    doc: &DocId,
    session: &Session,
) {
    let waiting = session.drain_waiting();
    if waiting.is_empty() {
        return;
    }
    let locks = &ctx.edit_locks;
    let deadline = locks.now_ms() + locks.timings().agent_cap.as_millis() as u64;
    for w in waiting {
        let fields = w.fields.clone();
        let p = Pending {
            job: w.job.clone(),
            handler: w.handler.clone(),
            person: person.to_string(),
            fields: Default::default(),
            reply: Value::Null,
            deadline_ms: deadline,
        };
        if locks
            .waits
            .register(tenant, doc.as_str(), person, w, deadline)
        {
            ctx.events.publish(
                tenant,
                &HostEvent::EditLock(agent_event(
                    "agent_waiting",
                    doc.as_str(),
                    &p,
                    &fields,
                    "waiting",
                )),
            );
        }
    }
    watch(ctx.clone(), tenant.clone(), doc.clone());
}

/// Look at `doc`'s waiting results every `agent_poll` until none is left.
fn watch(ctx: Arc<AppCtx>, tenant: TenantId, doc: DocId) {
    let key = (tenant.clone(), doc.as_str().to_string());
    if !ctx
        .edit_locks
        .waits
        .watching
        .lock()
        .unwrap()
        .insert(key.clone())
    {
        return;
    }
    let Ok(handle) = tokio::runtime::Handle::try_current() else {
        ctx.edit_locks.waits.watching.lock().unwrap().remove(&key);
        return;
    };
    handle.spawn(async move {
        loop {
            tokio::time::sleep(ctx.edit_locks.timings().agent_poll).await;
            if !tick(&ctx, &tenant, &doc) {
                break;
            }
        }
        ctx.edit_locks.waits.watching.lock().unwrap().remove(&key);
    });
}

/// Land what can land now on `doc`: each result's fields nobody holds any
/// more, or all of them once its cap has passed. True while some still wait.
pub fn tick(ctx: &AppCtx, tenant: &TenantId, doc: &DocId) -> bool {
    let locks = &ctx.edit_locks;
    let key = (tenant.clone(), doc.as_str().to_string());
    let now = locks.now_ms();
    let held = locks.held_fields(tenant, doc.as_str());
    let due: Vec<(Pending, Vec<String>, bool)> = {
        let pending = locks.waits.pending.lock().unwrap();
        pending
            .get(&key)
            .into_iter()
            .flatten()
            .filter_map(|p| {
                let capped = now >= p.deadline_ms;
                let land: Vec<String> = p
                    .fields
                    .iter()
                    .filter(|f| capped || !held.iter().any(|h| overlaps(h, f)))
                    .cloned()
                    .collect();
                (!land.is_empty()).then(|| (p.clone(), land, capped))
            })
            .collect()
    };
    for (p, land, capped) in due {
        let still: Vec<String> = if capped { Vec::new() } else { held.clone() };
        let host_ctx = ctx.names.ctx_for(tenant, &p.person).with_waits(FieldWaits {
            held: still,
            settle: land.clone(),
        });
        let landed = ctx
            .workspace(tenant)
            .session(doc)
            .and_then(|s| s.apply_middleware_as(&host_ctx, &p.reply));
        match landed {
            Ok(a) => {
                for mut e in a.events {
                    if let HostEvent::DataChanged(v) = &mut e {
                        v["path"] = doc.as_str().into();
                    }
                    ctx.events.publish(tenant, &e);
                }
            }
            Err(e) => {
                tracing::warn!(target: "napkin_web::agent_wait", job = %p.job, status = e.status,
                "a waiting result did not land: {}", e.message)
            }
        }
        // Landed, or refused for good: either way it no longer waits.
        {
            let mut pending = locks.waits.pending.lock().unwrap();
            if let Some(list) = pending.get_mut(&key) {
                for q in list.iter_mut().filter(|q| q.job == p.job) {
                    if capped {
                        q.fields.clear();
                    } else {
                        q.fields.retain(|f| !land.contains(f));
                    }
                }
                list.retain(|q| !q.fields.is_empty());
                if list.is_empty() {
                    pending.remove(&key);
                }
            }
        }
        let job_state = if capped {
            DONE_WAITING_FOR_A_CHOICE
        } else {
            "done"
        };
        ctx.events.publish(
            tenant,
            &HostEvent::EditLock(agent_event(
                "agent_landed",
                doc.as_str(),
                &p,
                &land,
                job_state,
            )),
        );
    }
    locks.waits.count(tenant, doc.as_str()) > 0
}

#[cfg(test)]
mod tests {
    use super::*;

    fn w(job: &str, fields: &[&str]) -> Waiting {
        Waiting {
            job: job.into(),
            handler: "draft_brief@1.0".into(),
            fields: fields.iter().map(|s| s.to_string()).collect(),
            reply: json!({ "job": { "id": job } }),
        }
    }

    #[test]
    fn a_job_waits_once_and_its_fields_add_up() {
        let waits = Waits::default();
        let t = TenantId::of_agency("wk");
        assert!(waits.register(&t, "doc", "ann@wk", w("job_1", &["insight"]), 10));
        assert!(!waits.register(&t, "doc", "ann@wk", w("job_1", &["audience"]), 99));
        assert_eq!(waits.count(&t, "doc"), 1);
        assert_eq!(
            waits.free_fields(&t, "doc", &["insight".into()]),
            vec!["audience"]
        );
        assert_eq!(
            waits.free_fields(&t, "doc", &[]),
            vec!["audience", "insight"]
        );
        // A held parent or child keeps it waiting too.
        assert!(waits
            .free_fields(&t, "doc", &["insight.text".into(), "audience".into()])
            .is_empty());
        assert!(waits
            .free_fields(&TenantId::of_agency("tbwa"), "doc", &[])
            .is_empty());
    }
}
