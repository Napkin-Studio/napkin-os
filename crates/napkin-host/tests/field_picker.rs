// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Two or more people on one field of a Brief (features/multi-user-sync.clan,
//! docs/analysis/multi-user-sync/03-fix-options.md §1, test plan phase P):
//! a write that says what it read is held for a person to pick when the
//! field changed meanwhile — both versions, each with who wrote it and when —
//! and picking one writes it and keeps the other on record. A write that
//! says nothing about what it read (an old page, a script) still applies.
//!
//! Invented people and words only.

#![recursion_limit = "256"]

use std::sync::Arc;

use clan_sdk::{ClanFile, DecisionChain};
use napkin_host::ops::review::{self, Resolve};
use napkin_host::{handle, Actor, Ctx, DocId, FsStore, HostEvent, HostRequest, NoConfig, Session};
use serde_json::{json, Value};

const BRIEF_SCHEMA: &str = include_str!("../../../app/templates/brief-maker/schema.json");
const BRIEF_PIPELINE: &str = include_str!("../../../app/templates/brief-maker/app/pipeline.yaml");

struct Fixture {
    _dir: tempfile::TempDir,
    session: Session,
    id: DocId,
    doc: String,
}

/// A brief on Brief Maker's own schema (the picker is on), holding `insight`
/// as everyone first read it. With `picker: false` the same document on a
/// schema without the flag.
fn fixture_with(picker: bool) -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let id = DocId::from(dir.path().join("brief.clan"));
    let mut schema: Value = serde_json::from_str(BRIEF_SCHEMA).unwrap();
    if !picker {
        schema
            .as_object_mut()
            .unwrap()
            .remove("x-clan-field-picker");
    }
    let mut bytes = clan_sdk::create(clan_sdk::CreateOptions {
        title: "Harbour Oat brief".into(),
        brief: "an invented brief".into(),
        document_type: None,
        no_render: false,
        schema: Some(schema.to_string()),
    })
    .unwrap();
    // Brief Maker's pipeline rides along, as its documents carry it.
    let clan = ClanFile::from_bytes(bytes).unwrap();
    let mut b = clan_sdk::ClanBuilder::new(clan.manifest().clone());
    for (path, entry) in clan.read_all_entries().unwrap() {
        if path != clan_sdk::MANIFEST_PATH {
            b.add_entry(path, entry);
        }
    }
    b.add_entry("app/pipeline.yaml", BRIEF_PIPELINE.as_bytes().to_vec());
    bytes = b.build().unwrap();
    std::fs::write(id.as_str(), bytes).unwrap();
    let session = Session::new(Arc::new(FsStore::new(dir.path().to_path_buf())));
    session.open(id.clone()).unwrap();
    let doc = session.clan_context_for_agent()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let f = Fixture {
        _dir: dir,
        session,
        id,
        doc,
    };
    write(
        &f,
        "human:owner@wk",
        json!({ "patch": { "insight": "Base words", "project_name": "Harbour Oat" },
                "agent": "human", "action": "edit insight" }),
    );
    f
}

fn fixture() -> Fixture {
    fixture_with(true)
}

fn person(id: &str) -> Ctx {
    Ctx::new(Actor::parse(id).unwrap())
}

/// `POST /patch-data` as `who`: the reply and the events it fans out.
fn write_full(f: &Fixture, who: &str, body: Value) -> (Value, Vec<HostEvent>) {
    let done = f
        .session
        .patch_data_as(&person(who), &body.to_string())
        .unwrap_or_else(|e| panic!("{who}: {} {}", e.status, e.message));
    (done.reply, done.events)
}

fn write(f: &Fixture, who: &str, body: Value) -> Value {
    write_full(f, who, body).0
}

/// A person's save of `insight` from what their page read.
fn save(f: &Fixture, who: &str, read: &str, words: &str) -> Value {
    write(
        f,
        who,
        json!({ "patch": { "insight": words }, "agent": "human", "action": "edit insight",
                "rationale": format!("Changed from \"{read}\" to \"{words}\""),
                "read": { "insight": read } }),
    )
}

fn on_disk(f: &Fixture) -> ClanFile {
    ClanFile::open(f.id.as_str()).unwrap()
}

fn data(f: &Fixture) -> Value {
    let y: serde_yaml::Value =
        serde_yaml::from_slice(&on_disk(f).read_entry("shared/data.yaml").unwrap()).unwrap();
    serde_json::to_value(y).unwrap()
}

fn chain(f: &Fixture) -> DecisionChain {
    DecisionChain::from_yaml(&on_disk(f).read_entry("agent/decision-chain.yaml").unwrap()).unwrap()
}

fn entries(f: &Fixture) -> Vec<Value> {
    data(f)["selection"]["contested"]
        .as_array()
        .cloned()
        .unwrap_or_default()
}

fn resolve(f: &Fixture, who: &str, contest: &str, chosen: &str, why: &str) -> Result<Value, u16> {
    let input = Resolve::parse(
        &json!({ "contest": contest, "chosen": chosen, "rationale": why }).to_string(),
    )
    .unwrap();
    f.session
        .perform(&person(who), |c, d| review::resolve(c, d, input))
        .map(|d| d.reply)
        .map_err(|e| e.status)
}

fn blockers(f: &Fixture) -> Vec<(String, Option<String>, String)> {
    f.session
        .read(napkin_host::ops::decisions::decisions)
        .unwrap()
        .attention
        .into_iter()
        .filter(|a| a.blocks_lock)
        .map(|a| (a.code.to_string(), a.address, a.text))
        .collect()
}

// P1 · Two people, one field: the second save is not applied; both versions
// are kept, each with the writer's name and time.
#[test]
fn two_writers_on_one_field_open_a_contest_with_both_names() {
    let f = fixture();
    let first = save(&f, "human:strat1@wk", "Base words", "Strat's insight");
    assert_eq!(first["applied"], true, "{first}");
    assert_eq!(first["contested"], json!([]));

    let (second, events) = write_full(
        &f,
        "human:creative1@wk",
        json!({ "patch": { "insight": "Creative's insight" }, "agent": "human",
                "action": "edit insight", "read": { "insight": "Base words" } }),
    );
    assert_eq!(second["ok"], true);
    assert_eq!(second["applied"], false, "{second}");
    assert_eq!(second["contested"], json!(["insight"]));
    let ct = second["contests"][0].as_str().unwrap().to_string();
    assert!(ct.starts_with("ct_"));
    // Everyone's page hears of it, so the badge shows for a third person too.
    assert!(matches!(events.as_slice(), [HostEvent::DataChanged(_)]));

    let d = data(&f);
    assert_eq!(d["insight"], "Strat's insight", "the first save stands");
    let e = &entries(&f)[0];
    assert_eq!(e["id"], ct.as_str());
    assert_eq!(e["kind"], "field");
    assert_eq!(e["key"], "insight");
    assert_eq!(e["status"], "open");
    let vs = e["values"].as_array().unwrap();
    assert_eq!(vs.len(), 2);
    assert_eq!(vs[0]["value"], "Strat's insight");
    assert_eq!(vs[0]["by"], "human:strat1@wk");
    assert_eq!(vs[0]["name"], "Strat1");
    assert_eq!(vs[1]["value"], "Creative's insight");
    assert_eq!(vs[1]["by"], "human:creative1@wk");
    assert_eq!(vs[1]["name"], "Creative1");
    for v in vs {
        assert!(
            !v["at"].as_str().unwrap_or("").is_empty(),
            "each with a time: {v}"
        );
        assert!(v["id"].is_string());
    }

    // The held save is recorded as the contest it opened, as the person.
    let top = &chain(&f).decisions[0];
    assert_eq!(top.kind.as_deref(), Some("contest"));
    assert_eq!(top.actor.as_deref(), Some("human:creative1@wk"));
    assert_eq!(e["opened_by"].as_str(), top.id.as_deref());
    assert_eq!(
        top.targets,
        vec![format!("{}#selection.contested[{ct}]", f.doc)]
    );

    // It blocks the lock once, named as two versions of the field.
    let b = blockers(&f);
    let open: Vec<_> = b.iter().filter(|(c, _, _)| c == "open_contest").collect();
    assert_eq!(open.len(), 1, "{b:?}");
    assert!(
        open[0].2.starts_with("Two versions of Insight"),
        "{}",
        open[0].2
    );
    let report = clan_sdk::validate(&on_disk(&f));
    assert!(report.is_valid(), "{}", report.display());
}

// P2 · Pick either one; the loser is kept.
#[test]
fn picking_either_value_keeps_it_and_records_the_other() {
    for (pick, kept, lost) in [
        ("v2", "Creative's insight", "Strat's insight"),
        ("v1", "Strat's insight", "Creative's insight"),
    ] {
        let f = fixture();
        save(&f, "human:strat1@wk", "Base words", "Strat's insight");
        let held = save(&f, "human:creative1@wk", "Base words", "Creative's insight");
        let ct = held["contests"][0].as_str().unwrap().to_string();

        let reply = resolve(
            &f,
            "human:acct1@wk",
            &ct,
            pick,
            "Says it in the client's words",
        )
        .unwrap();
        let d = data(&f);
        assert_eq!(d["insight"], kept);
        let e = &entries(&f)[0];
        assert_eq!(e["status"], "resolved");
        assert_eq!(e["chosen"], pick);
        assert_eq!(e["reason"], "Says it in the client's words");
        assert_eq!(e["decided_by"], reply["decision"]);
        let vals: Vec<&str> = e["values"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v["value"].as_str().unwrap())
            .collect();
        assert!(
            vals.contains(&lost),
            "the other version stays on record: {vals:?}"
        );

        let r = &chain(&f).decisions[0];
        assert_eq!(r.kind.as_deref(), Some("resolve"));
        assert_eq!(r.actor.as_deref(), Some("human:acct1@wk"));
        assert!(r
            .targets
            .contains(&format!("{}#selection.contested[{ct}]", f.doc)));
        assert!(r.targets.contains(&format!("{}#insight", f.doc)));
        assert!(r.fields_changed.contains(&"insight".to_string()));
        let before = serde_json::to_value(&r.extra["before"]).unwrap();
        assert_eq!(
            before["insight"], "Strat's insight",
            "what the field held before the pick"
        );
        // Nothing open is left to block the lock.
        assert!(!blockers(&f).iter().any(|(c, _, _)| c == "open_contest"));

        // A second pick of a settled entry is refused, and a value it does not hold too.
        assert_eq!(resolve(&f, "human:prod1@wk", &ct, "v1", "again"), Err(409));
        let clan_ok = clan_sdk::validate(&on_disk(&f));
        assert!(clan_ok.is_valid(), "{}", clan_ok.display());
    }
    let f = fixture();
    save(&f, "human:strat1@wk", "Base words", "Strat's");
    let held = save(&f, "human:creative1@wk", "Base words", "Creative's");
    let ct = held["contests"][0].as_str().unwrap().to_string();
    assert_eq!(
        resolve(&f, "human:acct1@wk", &ct, "v9", "no such"),
        Err(400)
    );
}

// P3 · Three writers (baseline B8, H3): one entry with three values, three
// names, no duplicates; the first save applies.
#[test]
fn three_writers_hold_three_values() {
    let f = fixture();
    assert_eq!(
        save(&f, "human:strat1@wk", "Base words", "One")["applied"],
        true
    );
    let two = save(&f, "human:creative1@wk", "Base words", "Two");
    let three = save(&f, "human:acct1@wk", "Base words", "Three");
    assert_eq!(two["applied"], false);
    assert_eq!(three["applied"], false);
    assert_eq!(
        two["contests"], three["contests"],
        "one entry for the field"
    );

    let es = entries(&f);
    assert_eq!(es.len(), 1);
    let vs = es[0]["values"].as_array().unwrap();
    let got: Vec<(&str, &str)> = vs
        .iter()
        .map(|v| (v["value"].as_str().unwrap(), v["by"].as_str().unwrap()))
        .collect();
    assert_eq!(
        got,
        vec![
            ("One", "human:strat1@wk"),
            ("Two", "human:creative1@wk"),
            ("Three", "human:acct1@wk"),
        ]
    );
    let ids: std::collections::BTreeSet<&str> =
        vs.iter().map(|v| v["id"].as_str().unwrap()).collect();
    assert_eq!(ids.len(), 3, "each value its own id");
    assert_eq!(data(&f)["insight"], "One");

    // The same words again add nothing.
    save(&f, "human:acct1@wk", "Base words", "Three");
    assert_eq!(entries(&f)[0]["values"].as_array().unwrap().len(), 3);
}

// P5 · An open entry, then someone else edits (baseline H5): their text joins
// the same entry; no second entry; the lock list still counts one.
#[test]
fn a_fourth_edit_on_an_open_field_joins_the_entry() {
    let f = fixture();
    save(&f, "human:strat1@wk", "Base words", "One");
    save(&f, "human:creative1@wk", "Base words", "Two");
    // prod1's page read what the document holds now: still held, not written.
    let r = save(&f, "human:prod1@wk", "One", "Four");
    assert_eq!(r["applied"], false, "{r}");
    assert_eq!(r["contested"], json!(["insight"]));
    assert_eq!(data(&f)["insight"], "One");
    let es = entries(&f);
    assert_eq!(es.len(), 1);
    assert_eq!(es[0]["values"].as_array().unwrap().len(), 3);
    assert_eq!(
        blockers(&f)
            .iter()
            .filter(|(c, _, _)| c == "open_contest")
            .count(),
        1
    );
}

// An unchanged field applies as before, and the decision keeps what it
// replaced as data (`before`), not only in its rationale (baseline B1, A1).
#[test]
fn an_unchanged_field_applies_as_before() {
    let f = fixture();
    let r = save(&f, "human:strat1@wk", "Base words", "Sharper words");
    assert_eq!(r["applied"], true);
    assert_eq!(r["applied_fields"], json!(["insight"]));
    assert_eq!(r["contested"], json!([]));
    let d = data(&f);
    assert_eq!(d["insight"], "Sharper words");
    assert!(
        d.get("selection").is_none(),
        "no entry for an unchanged field"
    );
    let top = &chain(&f).decisions[0];
    assert_eq!(top.kind.as_deref(), Some("edit"));
    assert_eq!(top.actor.as_deref(), Some("human:strat1@wk"));
    let before = serde_json::to_value(&top.extra["before"]).unwrap();
    assert_eq!(before, json!({ "insight": "Base words" }));

    // A different field from a stale page still merges (P6): nobody touched it.
    let other = write(
        &f,
        "human:creative1@wk",
        json!({ "patch": { "audience": "Night-shift nurses" }, "agent": "human",
                "action": "edit audience", "read": { "audience": null } }),
    );
    assert_eq!(other["applied"], true);
    assert_eq!(data(&f)["audience"], "Night-shift nurses");
    assert_eq!(data(&f)["insight"], "Sharper words");

    // Saving what is already there is no write at all.
    let same = save(&f, "human:acct1@wk", "Base words", "Sharper words");
    assert_eq!(same["noop"], true);
}

// Old pages and scripts send no read-set: they write as they always did, and
// their decision records what they replaced (A1's empty rationale).
#[test]
fn old_pages_without_read_still_work() {
    let f = fixture();
    let r = write(
        &f,
        "human:strat1@wk",
        json!({ "patch": { "insight": "Old page words" }, "agent": "human", "action": "edit insight" }),
    );
    assert_eq!(r["ok"], true);
    assert!(r.get("applied").is_none(), "the old reply shape: {r}");
    assert_eq!(data(&f)["insight"], "Old page words");
    let before = serde_json::to_value(&chain(&f).decisions[0].extra["before"]).unwrap();
    assert_eq!(before, json!({ "insight": "Base words" }));

    // A script with no agent named writes with no decision, as before.
    let r = write(
        &f,
        "human:strat1@wk",
        json!({ "patch": { "client": "Harbour Oat Co" } }),
    );
    assert_eq!(r["ok"], true);
    assert_eq!(data(&f)["client"], "Harbour Oat Co");

    // With an entry open on the field, an old page's write still lands, and
    // the entry takes it as one more version, so it never goes stale (H5).
    save(&f, "human:creative1@wk", "Base words", "Creative's");
    let r = write(
        &f,
        "human:prod1@wk",
        json!({ "patch": { "insight": "Prod's from an old tab" }, "agent": "human", "action": "edit insight" }),
    );
    assert_eq!(r["applied"], true);
    assert_eq!(r["contested"], json!(["insight"]), "the reply warns: {r}");
    assert_eq!(data(&f)["insight"], "Prod's from an old tab");
    let vs = entries(&f)[0]["values"].clone();
    assert_eq!(vs.as_array().unwrap().len(), 3);
    assert_eq!(vs[2]["value"], "Prod's from an old tab");
    assert_eq!(vs[2]["by"], "human:prod1@wk");
}

// A document whose app has no picker cannot hold a second version: a stale
// write is refused whole (the page keeps its words), and nothing is written.
#[test]
fn an_app_without_the_picker_refuses_a_stale_write() {
    let f = fixture_with(false);
    save(&f, "human:strat1@wk", "Base words", "One");
    let before = std::fs::read(f.id.as_str()).unwrap();
    let e = f
        .session
        .patch_data_as(
            &person("human:creative1@wk"),
            &json!({ "patch": { "insight": "Two" }, "agent": "human", "read": { "insight": "Base words" } })
                .to_string(),
        )
        .unwrap_err();
    assert_eq!(e.status, 409);
    assert_eq!(std::fs::read(f.id.as_str()).unwrap(), before);
}

// P8 · Whole-array person fields (baseline A3, C4, 50/50 lost): locks are a
// keyed map, so each person's write touches only their own key, and
// dismissed proposals append. Eight people from the same stale page copy,
// on eight threads: every lock and every dismissal survives.
#[test]
fn array_fields_keep_every_item_under_parallel_writes() {
    let f = fixture();
    // An older brief's array form, which the page keeps reading.
    write(
        &f,
        "human:owner@wk",
        json!({ "patch": { "locked_fields": ["client"] }, "agent": "human", "action": "lock client" }),
    );
    let keys = [
        "background",
        "objectives",
        "audience",
        "insight",
        "job",
        "barrier",
        "objection",
        "tone_and_world",
    ];
    std::thread::scope(|s| {
        for (i, k) in keys.iter().enumerate() {
            let f = &f;
            s.spawn(move || {
                let who = format!("human:p{i}@wk");
                let mut lock = serde_json::Map::new();
                lock.insert(
                    k.to_string(),
                    json!({ "on": true, "by": who, "at": "2026-12-08T10:00:00Z" }),
                );
                write(
                    f,
                    &who,
                    json!({ "patch": { "field_locks": lock },
                            "agent": "human", "pinned": true, "action": format!("lock {k}") }),
                );
                write(
                    f,
                    &who,
                    json!({ "patch": { "dismissed_proposals": [format!("d_PROPOSAL{i}")] },
                            "append_keys": ["dismissed_proposals"],
                            "agent": "human", "action": format!("dismiss proposal {k}") }),
                );
            });
        }
    });
    let d = data(&f);
    let locks = d["field_locks"].as_object().unwrap();
    for k in keys {
        assert_eq!(locks[k]["on"], true, "{k} kept its lock: {d}");
    }
    assert_eq!(
        d["locked_fields"],
        json!(["client"]),
        "the older array is still read"
    );
    let dismissed = d["dismissed_proposals"].as_array().unwrap();
    assert_eq!(dismissed.len(), 8, "{dismissed:?}");
    assert!(entries(&f).is_empty(), "no picker entry for different keys");

    // Unlocking is the same key turned off; the other seven stay.
    write(
        &f,
        "human:p0@wk",
        json!({ "patch": { "field_locks": { "background": { "on": false } } }, "agent": "human", "action": "unlock background" }),
    );
    let d = data(&f);
    assert_eq!(d["field_locks"]["background"]["on"], false);
    assert_eq!(d["field_locks"]["insight"]["on"], true);
}

/// The middleware's reply for a Brief job that read `insight` as `read` at
/// `version`, and writes `words`.
fn job_reply(f: &Fixture, version: &Value, read: &str, words: &str) -> Value {
    let doc = f.doc.as_str();
    json!({ "ok": true, "status": 200, "endpoint": "http://middleware.test/v1/tasks", "error": null,
        "data": {
            "api": "napkin.middleware/1", "task": "regenerate_field", "handler": "regenerate_field@1.0",
            "job": { "id": "job_1", "state": "done" }, "result": {},
            "change": {
                "doc": doc, "base_version": version,
                "read": { "insight": read },
                "data_patch": { "insight": words },
                "decisions": [ { "id": "d_01JOBINSIGHT", "kind": "edit", "agent": "regenerate_field@1.0",
                    "action": "redrafted insight", "rationale": "redrafted",
                    "targets": [format!("{doc}#insight")],
                    "reasoning": { "decided": "Redrafted the insight.",
                        "because": [{ "point": "the brief asked for it", "cites": [format!("{doc}#insight")] }],
                        "rejected": [{ "option": "keep it", "why": "it was asked again" }],
                        "certainty": { "level": "medium", "why": "a draft" },
                        "would_change_if": "a person edits it" } } ]
            },
            "trace": {}
        }
    })
}

// G1 relabelled, and moved into the one picker: a job's value that meets a
// person's newer edit is held in `selection.contested` with the person named.
#[test]
fn a_job_contest_names_the_person_and_lands_in_the_same_picker() {
    let f = fixture();
    let ctx_at_start = f.session.clan_context_for_agent();
    save(&f, "human:strat1@wk", "Base words", "Strat's insight");

    let (out, _) = f.session.settle_middleware(
        f.session.ctx(),
        job_reply(
            &f,
            &ctx_at_start["version"],
            "Base words",
            "The agent's insight",
        ),
    );
    let settled = &out["data"]["change"];
    assert_eq!(settled["contested_fields"], json!(["insight"]), "{out}");
    assert_eq!(
        data(&f)["insight"],
        "Strat's insight",
        "an agent never overwrites a person"
    );

    // The chain's contest names who wrote each side.
    let c = chain(&f);
    let contest = c
        .decisions
        .iter()
        .find(|d| d.kind.as_deref() == Some("contest"))
        .unwrap();
    let values = serde_json::to_value(&contest.extra["values"]).unwrap();
    assert_eq!(values[0]["from"], "document", "older readers still find it");
    assert_eq!(values[0]["by"], "human:strat1@wk");
    assert_eq!(values[0]["name"], "Strat1");
    assert_eq!(values[1]["by"], "regenerate_field@1.0");

    // And the picker holds it, as an entry the person can pick on.
    let e = &entries(&f)[0];
    assert_eq!(e["kind"], "field");
    assert_eq!(e["values"][0]["by"], "human:strat1@wk");
    assert_eq!(e["values"][1]["by"], "regenerate_field@1.0");
    assert_eq!(e["values"][1]["value"], "The agent's insight");
    assert_eq!(e["values"][1]["decision"].as_str(), contest.id.as_deref());
    // One blocker, not one for the chain's contest and one for the entry.
    assert_eq!(
        blockers(&f)
            .iter()
            .filter(|(c, _, _)| c == "open_contest")
            .count(),
        1,
        "{:?}",
        blockers(&f)
    );
    // Picking the agent's version writes it.
    let ct = e["id"].as_str().unwrap().to_string();
    resolve(&f, "human:acct1@wk", &ct, "v2", "The agent's reads better").unwrap();
    assert_eq!(data(&f)["insight"], "The agent's insight");
    assert!(!blockers(&f).iter().any(|(c, _, _)| c == "open_contest"));
}

// H3 · Two people and a job on one field: the entry holds all three.
#[test]
fn two_people_and_a_job_hold_three_values() {
    let f = fixture();
    let ctx_at_start = f.session.clan_context_for_agent();
    save(&f, "human:strat1@wk", "Base words", "One");
    save(&f, "human:creative1@wk", "Base words", "Two");
    f.session.settle_middleware(
        f.session.ctx(),
        job_reply(&f, &ctx_at_start["version"], "Base words", "Three"),
    );
    let es = entries(&f);
    assert_eq!(es.len(), 1);
    let by: Vec<&str> = es[0]["values"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v["by"].as_str().unwrap())
        .collect();
    assert_eq!(
        by,
        vec![
            "human:strat1@wk",
            "human:creative1@wk",
            "regenerate_field@1.0"
        ]
    );
    assert_eq!(data(&f)["insight"], "One");
}

// H4 · A late write after a job's contest: told, not applied, kept.
#[test]
fn a_late_write_joins_the_open_contest_and_says_so() {
    let f = fixture();
    let ctx_at_start = f.session.clan_context_for_agent();
    save(&f, "human:strat1@wk", "Base words", "Strat's");
    f.session.settle_middleware(
        f.session.ctx(),
        job_reply(&f, &ctx_at_start["version"], "Base words", "Agent's"),
    );
    // creative1 was offline since before both, and presses Done now.
    let late = save(
        &f,
        "human:creative1@wk",
        "Base words",
        "Creative's from the train",
    );
    assert_eq!(late["applied"], false);
    assert_eq!(late["contested"], json!(["insight"]));
    assert_eq!(data(&f)["insight"], "Strat's");
    let es = entries(&f);
    let vals: Vec<&str> = es[0]["values"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v["value"].as_str().unwrap())
        .collect();
    assert_eq!(
        vals,
        vec!["Strat's", "Agent's", "Creative's from the train"]
    );
}

// A job that read the field as it stands still does not land over an open
// person contest: its value joins the entry.
#[test]
fn a_job_never_lands_over_an_open_choice() {
    let f = fixture();
    save(&f, "human:strat1@wk", "Base words", "One");
    save(&f, "human:creative1@wk", "Base words", "Two");
    let now = f.session.clan_context_for_agent();
    let (out, _) = f.session.settle_middleware(
        f.session.ctx(),
        job_reply(&f, &now["version"], "One", "Agent's"),
    );
    assert_eq!(out["data"]["change"]["applied_fields"], json!([]), "{out}");
    assert_eq!(data(&f)["insight"], "One");
    assert_eq!(entries(&f)[0]["values"].as_array().unwrap().len(), 3);
}

// The page re-reads the document after someone else's write (baseline C1).
#[test]
fn the_document_now_route_answers_the_current_data() {
    let f = fixture();
    save(&f, "human:strat1@wk", "Base words", "Fresh words");
    let resp = handle(
        &f.session,
        &NoConfig,
        HostRequest::new("/document-now", "", Vec::new()),
    );
    assert_eq!(resp.status, 200);
    let v: Value = serde_json::from_slice(&resp.body).unwrap();
    assert_eq!(v["data"]["insight"], "Fresh words");
    assert_eq!(v["id"], f.doc.as_str());
    assert!(v["version"].is_string());
}
