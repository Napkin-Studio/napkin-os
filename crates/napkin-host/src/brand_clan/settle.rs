// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Saving a brand_build job's result as its reply settles
//! (features/brand-build-host-save.clan; `docs/contracts/brand-clan.md` §7).
//!
//! The job reads the brand book and answers with a write plan in
//! `result.write`; it writes nothing itself, so it needs no address or
//! credential for the host. Whoever polls the finished job (the page, or the
//! shell's job watcher for a document nobody has open) brings that reply
//! through [`crate::session::Session::settle_middleware`], which calls
//! [`settle_build`] here: the plan is carried out once, as
//! `process:brand_build`, through the same `create`, `asset.put` and
//! `proposal.set` a build has always used.
//!
//! Once: a write names its job on its decision (`job`), and a second reply of
//! the same job finds that decision and writes nothing. The lock keeps two
//! replies that arrive together in this process from both looking before
//! either writes.

use std::sync::Mutex;

use base64::Engine;
use clan_sdk::{ClanFile, DecisionChain};
use serde_json::{json, Value};

use super::{asset_put, client_ref, create, data_of, list, load, proposal_set, view, JOB};
use crate::ctx::{Actor, Ctx};
use crate::error::{HostError, HostResult};
use crate::store::DocStore;

static WRITING: Mutex<()> = Mutex::new(());

/// One file of the plan: its name, its type, its bytes and the path the
/// candidate already gives it (`human/assets/<sha10>-<name>`).
struct File {
    name: String,
    bytes: Vec<u8>,
    path: String,
}

fn str_of<'a>(v: &'a Value, k: &str) -> HostResult<&'a str> {
    v.get(k)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| HostError::bad_request(format!("the build's result has no {k}")))
}

fn files_of(write: &Value) -> HostResult<Vec<File>> {
    let b64 = base64::engine::general_purpose::STANDARD;
    write
        .get("files")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default()
        .iter()
        .map(|f| {
            Ok(File {
                name: str_of(f, "name")?.to_string(),
                path: str_of(f, "path")?.to_string(),
                bytes: b64
                    .decode(str_of(f, "data_b64")?)
                    .map_err(|_| HostError::bad_request("a file of the build is not base64"))?,
            })
        })
        .collect()
}

/// The Brand Clan this job already wrote, if it did: `{document_id, path, pending}`.
fn written_by(store: &dyn DocStore, client: &str, job: &str) -> HostResult<Option<Value>> {
    let items = list(store, client)?;
    for row in items["items"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default()
    {
        let Some(path) = row.get("path").and_then(Value::as_str) else {
            continue;
        };
        let Ok(doc) = load(store, path) else { continue };
        let mine = decisions(doc.clan()).into_iter().find(|d| {
            d.extra.get(JOB).and_then(|j| j.as_str()) == Some(job)
                && matches!(
                    d.action.as_str(),
                    "brand_clan.create" | "brand_clan.proposal"
                )
        });
        if let Some(d) = mine {
            return Ok(Some(json!({
                "document_id": row.get("document_id").cloned().unwrap_or(Value::Null),
                "path": path,
                "pending": d.action == "brand_clan.proposal",
            })));
        }
    }
    Ok(None)
}

fn decisions(clan: &ClanFile) -> Vec<clan_sdk::Decision> {
    clan.read_entry("agent/decision-chain.yaml")
        .ok()
        .and_then(|b| DecisionChain::from_yaml(&b).ok())
        .map(|c| c.decisions)
        .unwrap_or_default()
}

fn put_all(store: &dyn DocStore, ctx: &Ctx, path: &str, files: Vec<File>) -> HostResult<()> {
    for f in files {
        let got = asset_put(store, ctx, path, &f.name, f.bytes)?;
        if got.get("path").and_then(Value::as_str) != Some(f.path.as_str()) {
            return Err(HostError::internal(format!(
                "the host named {} differently from the Brand Clan",
                f.name
            )));
        }
    }
    Ok(())
}

/// Carry out a finished build's write plan once, as `process:brand_build`.
///
/// `write`: `{mode: new | update, client, name?, path?, candidate, source,
/// from, files: [{name, media, data_b64, path}]}`. A first build creates the
/// Brand Clan (the candidate already names its files), then puts each file
/// into it; an update puts the files into the existing one, then sets a
/// proposal that waits for a person. Answers `{document_id, path, pending}`,
/// with `already: true` when this job had written it before, and
/// `unchanged: true` when an update brought the very file the Brand Clan holds.
pub fn settle_build(store: &dyn DocStore, job: &str, write: &Value) -> HostResult<Value> {
    let _held = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    let client = str_of(write, "client")?;
    if let Some(mut done) = written_by(store, client, job)? {
        done["already"] = json!(true);
        return Ok(done);
    }
    let ctx = Ctx::new(Actor::process("brand_build")?);
    let files = files_of(write)?;
    let body = |extra: Value| {
        let mut b = json!({
            "candidate": write.get("candidate").cloned().unwrap_or(Value::Null),
            "source": write.get("source").cloned().unwrap_or(Value::Null),
            "from": write.get("from").cloned().unwrap_or(Value::Null),
            JOB: job,
        });
        if let (Some(o), Some(e)) = (b.as_object_mut(), extra.as_object()) {
            o.extend(e.clone());
        }
        b
    };
    match str_of(write, "mode")? {
        "new" => {
            let made = create(
                store,
                &ctx,
                client,
                &body(json!({ "name": str_of(write, "name")? })),
            )?;
            let path = str_of(&made, "path")?.to_string();
            put_all(store, &ctx, &path, files)?;
            Ok(json!({ "document_id": made["document_id"], "path": path, "pending": false }))
        }
        "update" => {
            let path = str_of(write, "path")?;
            let doc = load(store, path)?;
            if client_ref(doc.clan()).get("id").and_then(Value::as_str) != Some(client) {
                return Err(HostError::new(
                    403,
                    "that Brand Clan belongs to another client; nothing was changed",
                ));
            }
            // The very file it was built from (named by its bytes): nothing to propose, and a version already
            // waiting is left as it is (UAT 2026-12-13: a re-upload proposed "10 changes" and replaced one).
            let had = data_of(doc.clan())?;
            let asset = |v: &Value| {
                v.pointer("/source/asset")
                    .and_then(Value::as_str)
                    .map(str::to_string)
            };
            if asset(write).is_some() && asset(write) == asset(&had) {
                let now = view(store, path, None)?;
                return Ok(
                    json!({ "document_id": now["document_id"], "path": path, "pending": false, "unchanged": true }),
                );
            }
            put_all(store, &ctx, path, files)?;
            proposal_set(store, &ctx, path, &body(json!({})))?;
            let now = view(store, path, None)?;
            Ok(json!({ "document_id": now["document_id"], "path": path, "pending": true }))
        }
        other => Err(HostError::bad_request(format!(
            "the build's result has the mode {other}, not new or update"
        ))),
    }
}
