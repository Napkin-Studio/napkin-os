// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `GET /api/t/{tenant}/desk?paths=a,b,c` (features/catalog-push §6): what
//! the desk and the tool pages show of each document, in one call, without
//! minting a frame token or opening a frame. It replaces the shell's
//! `Host.docOps(path)` + `/decisions` + `/upstream` + `entry/data` per
//! document (`useDeskFacts.ts`, `useDocCounts.ts`, `lenses.ts`,
//! `useProductionBlank.ts`). The shape is in docs/contracts/os-layer.md
//! ("The desk route").
//!
//! Each answer is worked out from the decision view for no viewer (what
//! `Session::decisions_view` caches), the stored data (`data_raw`) and the upstream
//! status (from the catalog's memo when the catalog is on), and kept per
//! document version. With the catalog on and ready, a document whose version
//! and parents have not moved is answered inline from what was kept; anything
//! else is read once, transiently (never through the session cache), in the
//! Scan lane. With it off, every path is read that way. `you` is the shell's: the editor
//! carries the actor, and the shell compares it with its own.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use axum::extract::{Query, State};
use axum::{Extension, Json};
use napkin_host::catalog::Catalog;
use napkin_host::{Ctx, DocId, Document};
use serde::Deserialize;
use serde_json::{json, Map, Value};

use crate::error::{ApiError, ApiResult};
use crate::state::{AppCtx, Workspace};
use crate::tenant::{Person, Tenant, TenantId};
use crate::timing::{blocking, Lane};

/// The most paths one call may name.
pub const MAX_PATHS: usize = 200;

/// How many documents' answers are kept, over every tenant.
const MEMO: usize = 4096;

/// What is kept of one document at one version: everything the answer
/// carries but `upstreamChanged`, which moves with its parents.
#[derive(Default)]
pub struct DeskMemo {
    inner: parking_lot::Mutex<Lru>,
}

/// When it was last used, the version it is for, and what was worked out.
type Kept = (u64, String, Arc<Map<String, Value>>);

#[derive(Default)]
struct Lru {
    tick: u64,
    map: HashMap<(TenantId, String), Kept>,
}

impl DeskMemo {
    fn get(&self, tenant: &TenantId, path: &str, version: &str) -> Option<Arc<Map<String, Value>>> {
        let mut lru = self.inner.lock();
        lru.tick += 1;
        let tick = lru.tick;
        let e = lru.map.get_mut(&(tenant.clone(), path.to_string()))?;
        if e.1 != version {
            return None;
        }
        e.0 = tick;
        Some(e.2.clone())
    }

    /// Work out `doc`'s answer now, unless it is kept for this version already: the catalog's deriver
    /// calls this as it builds each card (Background lane), so `GET /desk` finds it waiting.
    pub fn warm(&self, tenant: &TenantId, path: &str, doc: &Document) {
        let version = doc.version().as_str();
        if self.get(tenant, path, version).is_some() {
            return;
        }
        if let Ok(f) = facts_of(doc) {
            self.put(tenant, path, version, Arc::new(f));
        }
    }

    /// Keep `tenant`'s answers at `<root>/.napkin/desk.v1.json`, stamped with [`facts_stamp`], so a restart
    /// answers from them at once.
    pub fn save(&self, tenant: &TenantId, root: &std::path::Path) {
        let docs: Vec<Value> = {
            let lru = self.inner.lock();
            lru.map
                .iter()
                .filter(|((t, _), _)| t == tenant)
                .map(|((_, path), (_, version, facts))| {
                    json!({ "path": path, "version": version, "facts": &**facts })
                })
                .collect()
        };
        let body = json!({ "facts": facts_stamp(), "docs": docs });
        let Ok(bytes) = serde_json::to_vec(&body) else {
            return;
        };
        let dir = root.join(".napkin");
        if std::fs::create_dir_all(&dir).is_ok() {
            if let Err(e) = crate::store::write_durably(&dir, &desk_file(root), &bytes) {
                tracing::warn!(error = %e.message, "desk answers not kept");
            }
        }
    }

    /// Take `tenant`'s kept answers. `false` when there were none made by this code ([`facts_stamp`]): a
    /// file made by other code is left unread, since what it worked out may have changed.
    pub fn load(&self, tenant: &TenantId, root: &std::path::Path) -> bool {
        let Ok(bytes) = std::fs::read(desk_file(root)) else {
            return false;
        };
        let Ok(kept) = serde_json::from_slice::<Value>(&bytes) else {
            return false;
        };
        if kept["facts"].as_str() != Some(facts_stamp()) {
            return false;
        }
        for d in kept["docs"].as_array().into_iter().flatten() {
            if let (Some(path), Some(version), Some(facts)) = (
                d["path"].as_str(),
                d["version"].as_str(),
                d["facts"].as_object(),
            ) {
                self.put(tenant, path, version, Arc::new(facts.clone()));
            }
        }
        true
    }

    fn put(&self, tenant: &TenantId, path: &str, version: &str, facts: Arc<Map<String, Value>>) {
        let mut lru = self.inner.lock();
        lru.tick += 1;
        let tick = lru.tick;
        lru.map.insert(
            (tenant.clone(), path.to_string()),
            (tick, version.to_string(), facts),
        );
        if lru.map.len() > MEMO {
            if let Some(oldest) = lru
                .map
                .iter()
                .min_by_key(|(_, (t, _, _))| *t)
                .map(|(k, _)| k.clone())
            {
                lru.map.remove(&oldest);
            }
        }
    }
}

/// What made the kept answers: a hash of the source that works them out ([`facts_of`] and what it calls).
/// A deploy that leaves that code alone keeps them; one that changes it re-derives them (UAT, 2026-12-09:
/// stamped with the whole binary, every deploy threw them away and the first desk call took 39 s).
pub fn facts_stamp() -> &'static str {
    use sha2::{Digest, Sha256};
    static STAMP: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    STAMP.get_or_init(|| {
        let mut h = Sha256::new();
        for src in [
            include_str!("desk.rs"),
            include_str!("../../napkin-host/src/ops/decisions.rs"),
            include_str!("../../napkin-host/src/ops/decisions/card.rs"),
            include_str!("../../napkin-host/src/ops/read.rs"),
        ] {
            h.update(src.as_bytes());
            h.update([0]);
        }
        h.finalize()[..8]
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect()
    })
}

/// Where a tenant's desk answers are kept between restarts.
fn desk_file(root: &std::path::Path) -> std::path::PathBuf {
    root.join(".napkin").join("desk.v1.json")
}

#[derive(Deserialize)]
pub struct DeskQuery {
    #[serde(default)]
    paths: String,
}

/// The route. `{"docs": {"<path>": <answer>}}`, one answer per distinct path.
pub async fn desk(
    State(ctx): State<Arc<AppCtx>>,
    Tenant(tenant): Tenant,
    Extension(Person(person)): Extension<Person>,
    Query(q): Query<DeskQuery>,
) -> ApiResult<Json<Value>> {
    let mut seen = HashSet::new();
    let paths: Vec<String> = q
        .paths
        .split(',')
        .map(str::trim)
        .filter(|p| !p.is_empty() && seen.insert(p.to_string()))
        .map(String::from)
        .collect();
    if paths.len() > MAX_PATHS {
        return Err(ApiError::new(
            400,
            format!("at most {MAX_PATHS} paths per call, {} given", paths.len()),
        ));
    }
    let ws = ctx.workspace(&tenant);
    crate::api::catalog_settled(&ctx, &ws).await;
    let actx = tenant.ctx_for(&person);
    let mut docs = Map::new();
    let mut misses = Vec::new();
    for p in paths {
        match answered(&ctx, &ws, &tenant, &actx, &p) {
            Some(v) => {
                docs.insert(p, v);
            }
            None => misses.push(p),
        }
    }
    if !misses.is_empty() {
        let worked = {
            let (ctx, ws, tenant) = (ctx.clone(), ws.clone(), tenant.clone());
            // A miss loads whole documents: the Graph lane, so the shell's polled listings (Scan) never
            // wait behind it (UAT, 2026-12-09: /library waited 5 s behind desk misses).
            blocking(Lane::Graph, move || {
                misses
                    .into_iter()
                    .map(|p| {
                        let v = work_out(&ctx, &ws, &tenant, &actx, &p);
                        (p, v)
                    })
                    .collect::<Vec<_>>()
            })
            .await
        };
        docs.extend(worked);
    }
    Ok(Json(json!({ "docs": docs })))
}

/// A path the shell could not have been given by the library.
fn bad_path(p: &str) -> bool {
    p.contains('/') || p.contains('\\') || p.contains("..") || p.starts_with('.')
}

fn refused(path: &str, why: impl Into<String>) -> Value {
    json!({ "path": path, "error": why.into() })
}

/// The inline answer: catalog on and ready, the document's version kept,
/// and its upstream memo current. `None` sends it to the Scan lane.
fn answered(
    ctx: &AppCtx,
    ws: &Workspace,
    tenant: &TenantId,
    actx: &Ctx,
    path: &str,
) -> Option<Value> {
    if bad_path(path) {
        return Some(refused(path, "not a document path"));
    }
    let cat = ws.store.catalog().filter(|c| c.ready())?;
    let card = cat.card(path)?;
    let facts = ctx.desk.get(tenant, path, &card.version)?;
    let up = if card.carried.is_none() && card.attached.is_empty() {
        Value::Null
    } else {
        upstream_from_memo(cat, path, &card.version, actx)?
    };
    Some(assemble(path, &card.version, &facts, up))
}

/// `upstreamChanged` from the catalog's upstream memo, when it is for this
/// version and every parent it names is still at the version it was.
fn upstream_from_memo(cat: &Catalog, path: &str, version: &str, actx: &Ctx) -> Option<Value> {
    let memo = cat.upstream_memo(path)?;
    if memo.version != version || memo.org != actx.scope.org {
        return None;
    }
    for (id, parent) in memo.ids.iter().zip(&memo.parents) {
        match parent {
            Some((p, v)) => {
                if cat.card(p).map(|c| c.version.clone()).as_deref() != Some(v.as_str()) {
                    return None;
                }
            }
            // Missing then: still missing, or the lane looks again.
            None => {
                if !cat.by_document_id(id).is_empty() {
                    return None;
                }
            }
        }
    }
    Some(upstream_changed(&memo.value))
}

/// Read the document as it stands now and work its answer out (the Scan lane).
fn work_out(ctx: &AppCtx, ws: &Workspace, tenant: &TenantId, actx: &Ctx, path: &str) -> Value {
    if bad_path(path) {
        return refused(path, "not a document path");
    }
    // A transient read, as the scan does: the workspace's session cache (32
    // open documents, with their own caches) is neither filled nor reordered
    // by a desk, whatever the flag.
    let doc = match Document::load(ws.store.parts(), DocId::new(path)) {
        Ok(d) => d,
        Err(e) => return refused(path, e.message),
    };
    let version = doc.version().as_str().to_string();
    let facts = match ctx.desk.get(tenant, path, &version) {
        Some(f) => f,
        None => match facts_of(&doc) {
            Ok(f) => {
                let f = Arc::new(f);
                ctx.desk.put(tenant, path, &version, f.clone());
                f
            }
            Err(e) => return refused(path, e),
        },
    };
    let up = if facts.contains_key("problem") {
        Value::Null
    } else {
        upstream_changed(&napkin_host::library::upstream_status(
            &*ws.store, actx, &doc,
        ))
    };
    assemble(path, &version, &facts, up)
}

fn assemble(path: &str, version: &str, facts: &Map<String, Value>, up: Value) -> Value {
    let mut out = facts.clone();
    out.insert("path".into(), json!(path));
    out.insert("version".into(), json!(version));
    if !out.contains_key("problem") {
        out.insert("upstreamChanged".into(), up);
    }
    Value::Object(out)
}

/// The first direct parent whose status is `changed`, as `useDeskFacts`
/// picks it: `{title, path}`, either null when the entry has none.
fn upstream_changed(up: &Value) -> Value {
    up["upstream"]
        .as_array()
        .and_then(|l| {
            l.iter()
                .find(|u| u["direct"] == true && u["status"] == "changed")
        })
        .map_or(Value::Null, |u| {
            let title = u["title"].as_str().filter(|t| !t.is_empty());
            json!({ "title": title, "path": u["path"].as_str() })
        })
}

/// Everything kept per version: from the decision view (no viewer marked),
/// the stored data and the manifest.
fn facts_of(doc: &Document) -> Result<Map<String, Value>, String> {
    // What `Session::decisions_view` caches: the view for no viewer.
    let view = napkin_host::ops::decisions::decisions_for(doc, None).map_err(|e| e.message)?;
    let view = serde_json::to_value(&view).map_err(|e| e.to_string())?;
    let data = napkin_host::ops::read::data_raw(doc);
    let file_count = doc.clan().manifest().files.len();
    let mut out = Map::new();
    out.insert("fileCount".into(), json!(file_count));
    out.insert("board".into(), board_count(&data));
    out.insert("lenses".into(), lenses(&data));
    out.insert("dataBlank".into(), json!(production_data_blank(&data)));
    if let Some(p) = view["problem"].as_str() {
        out.insert("problem".into(), json!(p));
        return Ok(out);
    }
    let empty = Vec::new();
    let decisions = view["decisions"].as_array().unwrap_or(&empty);
    let attention = view["attention"].as_array().unwrap_or(&empty);
    let newest = decisions
        .iter()
        .find(|b| b["superseded"] != true)
        .or_else(|| decisions.first());
    out.insert(
        "editor".into(),
        newest.map_or(Value::Null, |b| {
            json!({
                "id": b["who"]["id"],
                "kind": b["who"]["kind"],
                "name": b["who"]["name"],
                "actor": b["decision"]["actor"],
                "at": b["decision"]["timestamp"],
            })
        }),
    );
    out.insert("calls".into(), Value::Array(needs_of(decisions, attention)));
    out.insert("thin".into(), Value::Array(thin_of(attention)));
    let lock = &view["lock"];
    let reopened = lock["reopened"].as_array().is_some_and(|r| !r.is_empty());
    out.insert("locked".into(), json!(lock["locked"] == true && !reopened));
    out.insert("canLock".into(), json!(lock["can_lock"] == true));
    out.insert("decisions".into(), json!(decisions.len()));
    Ok(out)
}

/// `needsOf` (app/src/shell/decisions/needs.ts): what blocks the lock, once
/// per `code:address` (or `code:text`), with `by` the kind of whoever made
/// its decision when that decision is in the view.
fn needs_of(decisions: &[Value], attention: &[Value]) -> Vec<Value> {
    let by: HashMap<&str, &Value> = decisions
        .iter()
        .filter_map(|b| Some((b["decision"]["id"].as_str()?, &b["who"]["kind"])))
        .collect();
    let mut seen = HashSet::new();
    attention
        .iter()
        .filter(|a| a["blocks_lock"] == true)
        // Left out as the listing's count leaves it out (library.rs `recent_state_of`).
        .filter(|a| a["code"] != napkin_host::ops::decisions::UNFINISHED_DRAFT)
        .filter(|a| {
            let at = a["address"]
                .as_str()
                .or_else(|| a["text"].as_str())
                .unwrap_or("");
            seen.insert(format!("{}:{at}", a["code"].as_str().unwrap_or("")))
        })
        .map(|a| {
            let mut a = a.clone();
            if let Some(kind) = a["decision"].as_str().and_then(|d| by.get(d)) {
                a["by"] = (*kind).clone();
            }
            a
        })
        .collect()
}

/// `thinOf` (app/src/shell/nui/deskData.ts): unverified findings and
/// whatever a low-certainty decision is about, once each, with its kind.
fn thin_of(attention: &[Value]) -> Vec<Value> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for a in attention {
        let code = a["code"].as_str().unwrap_or("");
        if code != "unverified_finding" && code != "low_certainty" {
            continue;
        }
        let address = a["address"].as_str().unwrap_or("");
        let at = address.split('#').nth(1).unwrap_or("");
        let kind = if code == "unverified_finding" || at.starts_with("findings[") {
            "finding"
        } else if at.starts_with("facts[") {
            "fact"
        } else {
            "point"
        };
        let key = if address.is_empty() {
            format!(
                "{code}:{}:{}",
                a["decision"].as_str().unwrap_or(""),
                a["text"].as_str().unwrap_or("")
            )
        } else {
            address.to_string()
        };
        if !seen.insert(key) {
            continue;
        }
        let text = a["label"]
            .as_str()
            .filter(|l| !l.is_empty())
            .or_else(|| a["text"].as_str())
            .unwrap_or("");
        out.push(json!({ "text": text, "kind": kind }));
    }
    out
}

/// `boardCount` (app/src/shell/nui/boardCounts.ts) on the parsed data: an
/// Ideation board's cards not set aside, its themes, its greenlit campaigns.
fn board_count(data: &Value) -> Value {
    let ideas: Vec<&Value> = match &data["board"]["ideas"] {
        Value::Object(m) => m.values().collect(),
        Value::Array(a) => a.iter().collect(),
        _ => Vec::new(),
    };
    let themes = match &data["board"]["themes"] {
        Value::Object(m) => m.len(),
        Value::Array(a) => a.len(),
        _ => 0,
    };
    json!({
        "cards": ideas.iter().filter(|i| i["state"] != "aside").count(),
        "themes": themes,
        "greenlit": data["greenlit"].as_array().map_or(0, Vec::len),
    })
}

/// The lenses a research ran and skipped (`lenses.ts` `lensDots`), each lens
/// once, in the order first named: the first `lenses_run` / `lenses_skipped`
/// list found in the data (`selection.lenses_run` in Research).
fn lenses(data: &Value) -> Value {
    fn first<'a>(v: &'a Value, key: &str) -> Option<&'a Value> {
        match v {
            Value::Object(m) => m
                .get(key)
                .or_else(|| m.values().find_map(|c| first(c, key))),
            Value::Array(a) => a.iter().find_map(|c| first(c, key)),
            _ => None,
        }
    }
    let names = |key: &str| -> Vec<String> {
        let mut seen = HashSet::new();
        first(data, key)
            .and_then(Value::as_array)
            .map(|l| {
                l.iter()
                    .filter_map(|e| e["lens"].as_str())
                    .filter(|n| seen.insert(n.to_string()))
                    .map(String::from)
                    .collect()
            })
            .unwrap_or_default()
    };
    json!({ "run": names("lenses_run"), "skipped": names("lenses_skipped") })
}

/// `productionDataBlank` (app/src/shell/nui/productionBlank.ts) on the parsed
/// data: every top-level key but the ones that are not work is empty. The
/// shell adds the file count (`productionFilmBlank`).
fn production_data_blank(data: &Value) -> bool {
    const NOT_WORK: &[&str] = &["contract_version", "app", "project", "upstream", "$schema"];
    let Value::Object(m) = data else {
        return false;
    };
    !m.is_empty()
        && m.iter().all(|(k, v)| {
            NOT_WORK.contains(&k.as_str())
                || match v {
                    Value::Null => true,
                    Value::Array(a) => a.is_empty(),
                    Value::Object(o) => o.is_empty(),
                    _ => false,
                }
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn upstream_changed_is_the_first_direct_parent_that_changed() {
        let up = json!({ "upstream": [
            { "direct": false, "status": "changed", "title": "Grandparent", "path": "doc-g" },
            { "direct": true, "status": "current", "title": "Linked", "path": "doc-l" },
            { "direct": true, "status": "changed", "title": "", "path": "doc-p" },
            { "direct": true, "status": "changed", "title": "Later", "path": "doc-q" },
        ]});
        assert_eq!(
            upstream_changed(&up),
            json!({ "title": null, "path": "doc-p" })
        );
        assert_eq!(upstream_changed(&json!({ "upstream": [] })), Value::Null);
    }

    #[test]
    fn calls_and_thin_are_worked_out_as_the_shell_does() {
        let decisions = vec![json!({ "decision": { "id": "d1" }, "who": { "kind": "agent" } })];
        let attention = vec![
            json!({ "code": "flagged", "address": "x#a", "text": "A", "blocks_lock": true, "decision": "d1" }),
            json!({ "code": "flagged", "address": "x#a", "text": "again", "blocks_lock": true }),
            json!({ "code": "open_contest", "text": "B", "blocks_lock": true }),
            json!({ "code": "low_certainty", "address": "x#facts[f1]", "text": "F", "blocks_lock": false }),
            json!({ "code": "unverified_finding", "address": "x#findings[g]", "text": "G", "label": "Gl", "blocks_lock": false }),
            json!({ "code": "low_certainty", "address": "x#facts[f1]", "text": "dup", "blocks_lock": false }),
            json!({ "code": "low_certainty", "address": "x#data.tone", "text": "P", "blocks_lock": false }),
        ];
        let calls = needs_of(&decisions, &attention);
        assert_eq!(calls.len(), 2);
        assert_eq!(calls[0]["by"], "agent");
        assert!(calls[1].get("by").is_none());
        assert_eq!(
            thin_of(&attention),
            vec![
                json!({ "text": "F", "kind": "fact" }),
                json!({ "text": "Gl", "kind": "finding" }),
                json!({ "text": "P", "kind": "point" }),
            ]
        );
    }

    #[test]
    fn a_production_film_with_only_empty_maps_is_blank() {
        let blank = json!({ "contract_version": 1, "project": { "name": "x" }, "shots": {}, "assets": [], "notes": null });
        assert!(production_data_blank(&blank));
        assert!(!production_data_blank(
            &json!({ "project": {}, "shots": { "s1": {} } })
        ));
        assert!(!production_data_blank(&json!({ "title": "" })));
        assert!(!production_data_blank(&Value::Null));
    }
}
