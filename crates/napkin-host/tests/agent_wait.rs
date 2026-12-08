// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Agents wait, and a take-over is a recorded decision (features/
//! multi-user-sync.clan; docs/analysis/multi-user-sync/03-fix-options.md §3;
//! test plan L3, L5, L6, L7, L8, L10, L11):
//!
//! - a job's result on a field someone is editing waits: neither written nor
//!   contested, while its other fields apply; the session keeps the reply;
//! - once the person lets go, it lands as a second version in the picker,
//!   labelled with the agent's handler, never over what the person saved (and
//!   never over what they left as it was); on an app without the picker it is
//!   the chain contest Research keeps;
//! - landing it again adds nothing;
//! - a take-over is a pinned `lease` decision, action `lock_takeover`;
//! - the previous holder's unsaved words (`hold`) go to the picker even when
//!   the field did not change since they read it.
//!
//! The host keeps no locks: what is held comes in on the Ctx, as napkin-web's
//! lock table says. Invented people and words only.

#![recursion_limit = "256"]

use std::sync::Arc;

use clan_sdk::{ClanFile, DecisionChain};
use napkin_host::ops::edit_lock::{record_takeover, Takeover, Why, LEASE, LOCK_TAKEOVER};
use napkin_host::{handle, Actor, Ctx, DocId, FieldWaits, FsStore, HostRequest, NoConfig, Session};
use serde_json::{json, Value};

const BRIEF_SCHEMA: &str = include_str!("../../../app/templates/brief-maker/schema.json");

struct Fixture {
    _dir: tempfile::TempDir,
    session: Session,
    id: DocId,
    doc: String,
}

/// A brief on Brief Maker's schema (picker on), or the same schema without
/// the flag (`picker: false`: a Research-shaped app keeps chain contests).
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
    let bytes = clan_sdk::create(clan_sdk::CreateOptions {
        title: "Harbour Oat brief".into(),
        brief: "an invented brief".into(),
        document_type: None,
        no_render: false,
        schema: Some(schema.to_string()),
    })
    .unwrap();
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
        json!({ "patch": { "insight": "Base words", "background": "Old background" },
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

fn holding(id: &str, held: &[&str], settle: &[&str]) -> Ctx {
    person(id).with_waits(FieldWaits {
        held: held.iter().map(|s| s.to_string()).collect(),
        settle: settle.iter().map(|s| s.to_string()).collect(),
    })
}

fn write(f: &Fixture, who: &str, body: Value) -> Value {
    f.session
        .patch_data_as(&person(who), &body.to_string())
        .unwrap_or_else(|e| panic!("{who}: {} {}", e.status, e.message))
        .reply
}

fn save(f: &Fixture, who: &str, read: &str, words: &str) -> Value {
    write(
        f,
        who,
        json!({ "patch": { "insight": words }, "agent": "human", "action": "edit insight",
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

/// A Brief draft's result: it read `insight` and `background` as they were
/// first written, and rewrites both.
fn draft_reply(f: &Fixture, version: &Value) -> Value {
    let doc = f.doc.as_str();
    json!({ "ok": true, "status": 200, "endpoint": "http://middleware.test/v1/tasks", "error": null,
        "data": {
            "api": "napkin.middleware/1", "task": "draft_brief", "handler": "draft_brief@1.0",
            "job": { "id": "job_draft_1", "state": "done" }, "result": {},
            "change": {
                "doc": doc, "base_version": version,
                "read": { "insight": "Base words", "background": "Old background" },
                "data_patch": { "insight": "The agent's insight", "background": "The agent's background" },
                "decisions": [
                    { "id": "d_01JOBINSIGHT", "kind": "edit", "agent": "draft_brief@1.0",
                      "action": "drafted insight", "rationale": "drafted",
                      "targets": [format!("{doc}#insight")] },
                    { "id": "d_01JOBBACKGROUND", "kind": "edit", "agent": "draft_brief@1.0",
                      "action": "drafted background", "rationale": "drafted",
                      "targets": [format!("{doc}#background")] } ]
            },
            "trace": {}
        }
    })
}

// L7 · The job's write to `insight` waits; its other field applies; the
// session keeps the reply to land the rest.
#[test]
fn a_result_on_a_field_someone_is_editing_waits_and_the_rest_applies() {
    let f = fixture();
    let v = f.session.clan_context_for_agent()["version"].clone();
    let (out, _) = f.session.settle_middleware(
        &holding("human:strat1@wk", &["insight"], &[]),
        draft_reply(&f, &v),
    );
    let settled = &out["data"]["change"];
    assert_eq!(settled["applied"], true, "{out}");
    assert_eq!(settled["applied_fields"], json!(["background"]));
    assert_eq!(settled["waiting_fields"], json!(["insight"]));
    assert_eq!(settled["contested_fields"], json!([]));
    let d = data(&f);
    assert_eq!(
        d["background"], "The agent's background",
        "other fields still apply"
    );
    assert_eq!(d["insight"], "Base words", "the held field is not written");
    assert!(entries(&f).is_empty(), "and not contested yet");
    // The decision about the waiting field is not recorded yet; the other is.
    let ids: Vec<String> = chain(&f)
        .decisions
        .iter()
        .filter_map(|d| d.id.clone())
        .collect();
    assert!(ids.iter().any(|i| i == "d_01JOBBACKGROUND"));
    assert!(!ids.iter().any(|i| i == "d_01JOBINSIGHT"));

    let waiting = f.session.drain_waiting();
    assert_eq!(waiting.len(), 1);
    assert_eq!(waiting[0].job, "job_draft_1");
    assert_eq!(waiting[0].handler, "draft_brief@1.0");
    assert_eq!(waiting[0].fields, vec!["insight"]);
    assert!(f.session.drain_waiting().is_empty(), "handed out once");
}

// L7 · After strat1 saves and lets go, the agent's value is a second version
// labelled with the agent; strat1's text is not overwritten.
#[test]
fn once_free_it_lands_in_the_picker_by_the_agent_never_over_the_person() {
    let f = fixture();
    let v = f.session.clan_context_for_agent()["version"].clone();
    f.session.settle_middleware(
        &holding("human:strat1@wk", &["insight"], &[]),
        draft_reply(&f, &v),
    );
    let waiting = f.session.drain_waiting().remove(0);
    save(&f, "human:strat1@wk", "Base words", "Strat's insight");

    let landed = f
        .session
        .apply_middleware_as(
            &holding("human:strat1@wk", &[], &["insight"]),
            &waiting.reply,
        )
        .unwrap();
    assert_eq!(
        landed.reply["contested_fields"],
        json!(["insight"]),
        "{}",
        landed.reply
    );
    assert_eq!(
        data(&f)["insight"],
        "Strat's insight",
        "never over the person"
    );
    let es = entries(&f);
    assert_eq!(es.len(), 1);
    assert_eq!(es[0]["key"], "insight");
    assert_eq!(es[0]["values"][0]["by"], "human:strat1@wk");
    assert_eq!(es[0]["values"][0]["value"], "Strat's insight");
    assert_eq!(es[0]["values"][1]["by"], "draft_brief@1.0");
    assert_eq!(es[0]["values"][1]["name"], "Draft Brief agent");
    assert_eq!(es[0]["values"][1]["value"], "The agent's insight");
    // The job's decision about it is kept inside the contest, not as a write.
    let c = chain(&f);
    let contest = c
        .decisions
        .iter()
        .find(|d| d.kind.as_deref() == Some("contest"))
        .expect("a contest is recorded");
    assert!(contest.cites.iter().any(|x| x == "d_01JOBINSIGHT"));

    // Landing it again (another poll, the cap) adds nothing.
    let again = f
        .session
        .apply_middleware_as(
            &holding("human:strat1@wk", &[], &["insight"]),
            &waiting.reply,
        )
        .unwrap();
    assert!(
        again.noop || again.reply["applied"] == false,
        "{}",
        again.reply
    );
    assert_eq!(entries(&f).len(), 1);
    assert_eq!(entries(&f)[0]["values"].as_array().unwrap().len(), 2);
}

// The person let go without saving: the agent still does not write the field
// (owner decision: it lands as a second version), beside what it holds.
#[test]
fn a_field_left_as_it_was_still_gets_the_agents_version_in_the_picker() {
    let f = fixture();
    let v = f.session.clan_context_for_agent()["version"].clone();
    f.session.settle_middleware(
        &holding("human:strat1@wk", &["insight"], &[]),
        draft_reply(&f, &v),
    );
    let waiting = f.session.drain_waiting().remove(0);
    f.session
        .apply_middleware_as(
            &holding("human:strat1@wk", &[], &["insight"]),
            &waiting.reply,
        )
        .unwrap();
    assert_eq!(data(&f)["insight"], "Base words");
    let es = entries(&f);
    assert_eq!(es[0]["values"][0]["value"], "Base words");
    assert_eq!(es[0]["values"][1]["value"], "The agent's insight");
}

// L8 · A result that only touches the held field lands nothing now and says
// it waits (the job does not hang: the shell lands it at the cap).
#[test]
fn a_result_entirely_on_held_fields_lands_nothing_and_says_it_waits() {
    let f = fixture();
    let v = f.session.clan_context_for_agent()["version"].clone();
    let mut reply = draft_reply(&f, &v);
    reply["data"]["change"]["data_patch"] = json!({ "insight": "The agent's insight" });
    reply["data"]["change"]["decisions"] = json!([]);
    let before = data(&f);
    let (out, _) = f
        .session
        .settle_middleware(&holding("human:strat1@wk", &["insight"], &[]), reply);
    let settled = &out["data"]["change"];
    assert_eq!(settled["noop"], true, "{out}");
    assert_eq!(settled["waiting_fields"], json!(["insight"]));
    assert_eq!(data(&f), before);
    assert_eq!(f.session.drain_waiting().len(), 1);
}

// L11 · Whoever holds it (a take-over moved it from A to B), the job keeps
// waiting while it is held: the host asks only "is it held".
#[test]
fn a_job_keeps_waiting_while_the_field_stays_held_by_anyone() {
    let f = fixture();
    let v = f.session.clan_context_for_agent()["version"].clone();
    f.session.settle_middleware(
        &holding("human:strat1@wk", &["insight"], &[]),
        draft_reply(&f, &v),
    );
    let waiting = f.session.drain_waiting().remove(0);
    // creative1 took over and is typing: a later landing still finds it held.
    let again = f
        .session
        .apply_middleware_as(
            &holding("human:creative1@wk", &["insight"], &[]),
            &waiting.reply,
        )
        .unwrap();
    assert_eq!(
        again.reply["waiting_fields"],
        json!(["insight"]),
        "{}",
        again.reply
    );
    assert_eq!(data(&f)["insight"], "Base words");
    assert!(entries(&f).is_empty());
}

// Research keeps its own contest shape (package 2): on an app without the
// picker the waited value settles as a chain contest, the field untouched.
#[test]
fn on_an_app_without_the_picker_it_settles_as_a_chain_contest() {
    let f = fixture_with(false);
    let v = f.session.clan_context_for_agent()["version"].clone();
    let (out, _) = f.session.settle_middleware(
        &holding("human:strat1@wk", &["insight"], &[]),
        draft_reply(&f, &v),
    );
    assert_eq!(
        out["data"]["change"]["waiting_fields"],
        json!(["insight"]),
        "{out}"
    );
    let waiting = f.session.drain_waiting().remove(0);
    f.session
        .apply_middleware_as(
            &holding("human:strat1@wk", &[], &["insight"]),
            &waiting.reply,
        )
        .unwrap();
    assert_eq!(data(&f)["insight"], "Base words");
    assert!(entries(&f).is_empty(), "no picker entry on this app");
    let c = chain(&f);
    let contest = c
        .decisions
        .iter()
        .find(|d| d.kind.as_deref() == Some("contest"))
        .expect("a chain contest");
    let values = serde_json::to_value(&contest.extra["values"]).unwrap();
    assert_eq!(values[1]["by"], "draft_brief@1.0");
    assert_eq!(values[1]["value"], "The agent's insight");
}

// L3 · A take-over is a recorded decision, the taker its actor.
#[test]
fn a_take_over_is_a_pinned_lease_decision_naming_both_people() {
    let f = fixture();
    let before = data(&f);
    let done = f
        .session
        .perform(&person("human:strat1@wk"), |c, d| {
            record_takeover(
                c,
                d,
                &Takeover {
                    field: "insight".into(),
                    from: "creative1@wk".into(),
                    why: Why::Idle,
                },
            )
        })
        .unwrap();
    assert_eq!(done.reply["action"], LOCK_TAKEOVER);
    let c = chain(&f);
    let d = c
        .decisions
        .iter()
        .find(|d| d.action == LOCK_TAKEOVER)
        .expect("recorded");
    assert_eq!(d.kind.as_deref(), Some(LEASE));
    assert!(d.pinned);
    assert_eq!(d.actor.as_deref(), Some("human:strat1@wk"));
    assert_eq!(d.targets, vec![format!("{}#insight", f.doc)]);
    let extra = serde_json::to_value(&d.extra).unwrap();
    assert_eq!(extra["from"], "human:creative1@wk");
    assert_eq!(extra["to"], "human:strat1@wk");
    assert_eq!(extra["why"], "idle");
    assert!(
        d.rationale
            .contains("Strat1 took over editing insight from Creative1"),
        "{}",
        d.rationale
    );
    assert_eq!(data(&f), before, "a take-over writes no field");
    // Only a person takes over.
    let job = Ctx::new(Actor::process("middleware").unwrap());
    assert!(f
        .session
        .perform(&job, |c, d| record_takeover(
            c,
            d,
            &Takeover {
                field: "insight".into(),
                from: "a@wk".into(),
                why: Why::Stale
            }
        ))
        .is_err());
}

// L3, L10 · The previous holder's unsaved words go to the picker, even when
// the field still holds what they read; never over the new holder's value.
#[test]
fn the_previous_holders_unsaved_words_are_a_second_version() {
    let f = fixture();
    let r = write(
        &f,
        "human:creative1@wk",
        json!({ "patch": { "insight": "Creative's unsaved words" }, "agent": "human",
                "action": "edit insight", "read": { "insight": "Base words" }, "hold": true }),
    );
    assert_eq!(r["applied"], false, "{r}");
    assert_eq!(r["contested"], json!(["insight"]));
    assert_eq!(data(&f)["insight"], "Base words");
    let es = entries(&f);
    assert_eq!(es[0]["values"][1]["by"], "human:creative1@wk");
    assert_eq!(es[0]["values"][1]["value"], "Creative's unsaved words");
    // The new holder's save later joins the same entry: nothing written over anyone.
    let r = save(&f, "human:strat1@wk", "Base words", "Strat's words");
    assert_eq!(r["applied"], false);
    assert_eq!(entries(&f)[0]["values"].as_array().unwrap().len(), 3);

    // `hold` with nothing read is refused.
    let e = f
        .session
        .patch_data_as(
            &person("human:creative1@wk"),
            &json!({ "patch": { "insight": "x" }, "agent": "human", "hold": true }).to_string(),
        )
        .unwrap_err();
    assert_eq!(e.status, 400);
}

// A host with nobody else in it answers the lock routes as "yours".
#[test]
fn a_host_alone_answers_the_lock_routes() {
    let f = fixture();
    let resp = handle(
        &f.session,
        &NoConfig,
        HostRequest::new(
            "/edit-lock/take",
            "",
            br#"{"field":"insight","tab":"t1"}"#.to_vec(),
        ),
    );
    assert_eq!(resp.status, 200);
    let v: Value = serde_json::from_slice(&resp.body).unwrap();
    assert_eq!(v["held"], true);
    assert_eq!(v["solo"], true);
    let resp = handle(
        &f.session,
        &NoConfig,
        HostRequest::new("/edit-lock/nonsense", "", Vec::new()),
    );
    assert_eq!(resp.status, 404);
}
