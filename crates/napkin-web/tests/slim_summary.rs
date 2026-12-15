// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Slim step 2, the summary computed on read (features/slim-raw-copy S1-S6):
//! with `slim_summary` on, a save of a Brief, Research, Ideation or Deck
//! document stores no `projection`, and every reader computes it from the
//! members as the save would have written it. So what a view, an agent, the
//! data route and a download see is the same with the flag on as with it off;
//! a save that leaves the data alone no longer moves the data's hash, so a
//! link and Production's Brief node say "changed" only when the data did; and
//! Production keeps storing its own summary.

mod support;

use std::sync::{Mutex, MutexGuard};

use axum::http::StatusCode;
use clan_sdk::{
    create, make_template, AppInfo, AttachSpec, ClanBuilder, ClanFile, CreateOptions, Decision,
    MakeTemplateOptions,
};
use napkin_host::frame::Reach;
use napkin_host::library::linked_status;
use napkin_host::ops::assemble::{assemble, Members};
use napkin_host::view;
use napkin_host::{install_app, Change, DocId, DocStore, Version};
use napkin_web::flags::Flags;
use napkin_web::state::Workspace;
use parking_lot::RwLock;
use serde_json::{json, Value};
use support::server::{call, server, sign_in, Person, Server};

const BRIEF: &str = "ie.napkin.brief-maker";
const RESEARCH: &str = "ie.napkin.campaign-research";
const IDEATION: &str = "ie.napkin.ideation";
const DECK: &str = "ie.napkin.deck-maker";
const PRODUCTION: &str = "ie.napkin.production";
const PAGE: &str = "human/index.html";
const DATA: &str = "shared/data.yaml";
const NOW: &str = "2026-12-09T10:00:00Z";
/// When the fact below was pinned: a save then writes a summary built then,
/// and a computed one says the same (its `built_at` is when the members last
/// changed).
const PINNED: &str = "2026-09-21T09:00:04Z";
/// A later save of the same members.
const LATER: &str = "2026-12-01T12:00:00Z";

/// The slim apps, each with its own schema: what a save projects (sources or
/// not) is read from it.
const APPS: [(&str, &str, &str); 4] = [
    (
        BRIEF,
        "Brief Maker",
        include_str!("../../../app/templates/brief-maker/schema.json"),
    ),
    (
        RESEARCH,
        "Campaign Research",
        include_str!("../../../app/templates/campaign-research/schema.json"),
    ),
    (
        IDEATION,
        "Ideation",
        include_str!("../../../app/templates/ideation/schema.json"),
    ),
    (
        DECK,
        "Deck Maker",
        include_str!("../../../app/templates/deck-maker/schema.json"),
    ),
];

// ── Fixtures ─────────────────────────────────────────────────────────────────

/// `slim_summary` is process-wide: every test here runs alone.
static SERIAL: Mutex<()> = Mutex::new(());

fn serial() -> MutexGuard<'static, ()> {
    let held = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    view::set_slim_summary(false);
    held
}

/// Turn `slim_summary` on or off as the flags file does (`slim_page` stays
/// off: this is step 2 alone).
fn summary(flags: &RwLock<Flags>, on: bool) {
    let mut f = flags.write();
    f.slim_page = false;
    f.slim_summary = on;
    napkin_web::flags::apply_process_wide(&f);
}

/// An installed app with `schema`, a page that shows its data, and the
/// attachments `accepts` names.
fn template(app_id: &str, name: &str, schema: &str, accepts: &[&str]) -> Vec<u8> {
    let base = create(CreateOptions {
        title: name.into(),
        brief: "fixture".into(),
        document_type: None,
        no_render: false,
        schema: Some(schema.into()),
    })
    .unwrap();
    let clan = ClanFile::from_bytes(base).unwrap();
    let mut b = ClanBuilder::new(clan.manifest().clone());
    b.carry(&clan, |p| p != PAGE).unwrap();
    b.add_entry(
        PAGE,
        format!(
            "<!doctype html><html><head><title>t</title></head>\
             <body><h1>{name}</h1></body></html>"
        )
        .into_bytes(),
    );
    let with_view = ClanFile::from_bytes(b.build().unwrap()).unwrap();
    make_template(
        &with_view,
        AppInfo {
            home: None,
            name: name.into(),
            app_id: app_id.into(),
            version: "1.0.0".into(),
            icon: None,
            entry: PAGE.into(),
            schema: Some("agent/output-schema.json".into()),
            prompt_templates: vec![],
            data_seed: None,
            spinoff: None,
            attach: (!accepts.is_empty()).then(|| AttachSpec {
                accepts: accepts.iter().map(|a| a.to_string()).collect(),
                ..Default::default()
            }),
        },
        MakeTemplateOptions::default(),
    )
    .unwrap()
}

/// The four slim apps (the Deck attaches a Brief) and Production.
fn install(store: &dyn DocStore) {
    for (app, name, schema) in APPS {
        let accepts: &[&str] = if app == DECK { &[BRIEF] } else { &[] };
        install_app(store, template(app, name, schema, accepts)).unwrap();
    }
    install_app(store, template(PRODUCTION, "Production", APPS[0].2, &[])).unwrap();
}

fn yaml(v: Value) -> serde_yaml::Value {
    serde_yaml::to_value(v).unwrap()
}

fn fact(id: &str, key: &str, value: f64) -> serde_yaml::Value {
    yaml(json!({
        "id": id, "entity": "brand/lunasa", "key": key,
        "value": value, "unit": "proportion", "as_of": "2026-06-30",
        "retrieved_at": "2026-09-12", "sources": ["src_4f2a"], "confidence": "high",
        "licence": "client-confidential", "status": "active", "version": 2,
        "supersedes": null, "origin": format!("fact://brand/lunasa/{key}@2"),
        "decision": "d_01JA0D02EXT", "pinned_at": PINNED,
        "pin_reason": "cited in the problem", "layer": "brand", "market": "IE",
        "method": "measurement",
    }))
}

/// One pinned fact and one verified finding citing it.
fn members() -> Members {
    Members {
        facts: vec![fact("f_01JA0B1A2B", "awareness.prompted", 0.41)],
        findings: vec![yaml(json!({
            "id": "fi_01JA0C1A2B", "statement": "Prompted awareness is high",
            "status": "verified", "confidence": "high", "cites": ["f_01JA0B1A2B"],
        }))],
        sources: vec![],
        edits: vec![],
    }
}

/// A members save of `id` at `now`, writing `m`, as the middleware's apply
/// does: the stored data, with the members and (when the flag lets it) the
/// summary built from them.
fn save_at(store: &dyn DocStore, id: &DocId, m: Members, now: &str) {
    let stored = store.read(id).unwrap();
    let clan = clan(&stored);
    let data: Value = serde_yaml::from_slice(&clan.read_entry(DATA).unwrap()).unwrap();
    let bytes = assemble(
        &clan,
        data,
        m,
        vec![Decision::new("tester", "pinned", "the rationale", NOW)],
        "members",
        now,
        true,
    )
    .unwrap();
    store
        .apply(&Change::replace(
            id.clone(),
            Version::of_archive(&stored),
            bytes,
        ))
        .unwrap();
}

/// The members save the fact was pinned in.
fn save(store: &dyn DocStore, id: &DocId) {
    save_at(store, id, members(), PINNED);
}

fn clan(bytes: &[u8]) -> ClanFile {
    ClanFile::from_bytes(bytes.to_vec()).unwrap()
}

fn data_of(bytes: &[u8]) -> Value {
    serde_yaml::from_slice(&clan(bytes).read_entry(DATA).unwrap()).unwrap()
}

/// Whether the stored form of `id` holds a summary.
fn stores_projection(ws: &Workspace, id: &DocId) -> bool {
    data_of(&ws.store.read(id).unwrap())
        .get("projection")
        .is_some()
}

/// A signed-in person of the `napkin` agency, with the apps installed in
/// their workspace.
async fn person(s: &Server) -> (Person, std::sync::Arc<Workspace>) {
    let p = sign_in(s, "visionary", "napkin").await;
    let ws = s.ctx.workspace(&p.tenant);
    install(&*ws.store);
    (p, ws)
}

/// A new document of `app` with the members saved, the summary stored or
/// not as the flag now says.
fn doc(ws: &Workspace, app: &str) -> DocId {
    let id = napkin_host::create_instance(&*ws.store, app, Some("Acme".into())).unwrap();
    save(&*ws.store, &id);
    id
}

/// `window.__CLAN__` as the frame page sets it.
fn frame_clan(page: &str) -> Value {
    const AT: &str = "window.__CLAN__ = ";
    let start = page.find(AT).expect("the frame sets window.__CLAN__") + AT.len();
    let end = start + page[start..].find(";</script>").unwrap();
    serde_json::from_str(&page[start..end]).unwrap()
}

/// What each reader of `id` is given, read as the server reads it now.
#[derive(Debug, PartialEq)]
struct Reads {
    /// The frame's `window.__CLAN__.data`.
    frame: Value,
    /// `document_now`'s `data`: what rides back beside a reply.
    now: Value,
    /// The agent's context, less what names this revision (its id, version,
    /// chain and lineage move on every save).
    agent: Value,
    /// `GET /d/{doc}/data`'s `data`.
    route: Value,
    /// `shared/data.yaml` of the download, byte for byte.
    download: Vec<u8>,
}

async fn reads(s: &Server, p: &Person, ws: &Workspace, id: &DocId) -> Reads {
    let (session, _) = ws.open(id).unwrap();
    let frame = frame_clan(&session.frame_page("", Reach::Relative).unwrap())["data"].clone();
    let now = session.document_now().unwrap()["data"].clone();
    let mut agent = session.clan_context_for_agent();
    for k in ["revision", "version", "decision_chain", "lineage"] {
        agent.as_object_mut().unwrap().remove(k);
    }
    let route = data_route(s, p, id).await["data"].clone();
    let download = clan(&session.raw_bytes().unwrap())
        .read_entry(DATA)
        .unwrap();
    Reads {
        frame,
        now,
        agent,
        route,
        download,
    }
}

/// `GET /d/{doc}/data`, the route Production's Brief node reads.
async fn data_route(s: &Server, p: &Person, id: &DocId) -> Value {
    let r = p.get(s, &format!("/d/{id}/data")).await;
    assert_eq!(
        r.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&r.body)
    );
    r.json()
}

/// The hash a link and Production's Brief node compare.
async fn data_sha256(s: &Server, p: &Person, id: &DocId) -> String {
    data_route(s, p, id).await["data_sha256"]
        .as_str()
        .unwrap()
        .to_string()
}

/// The deck page's `ownResearch` (deck-maker/index.html): the deck has
/// research of its own when its summary pins a fact or holds a finding that
/// was not rejected. `canBuild` builds from that with no prompt.
fn own_research(projection: &Value) -> bool {
    let pins = match &projection["pins"] {
        Value::Object(m) => m.len(),
        Value::Array(a) => a.len(),
        _ => 0,
    };
    let findings: Vec<&Value> = match &projection["findings"] {
        Value::Array(a) => a.iter().collect(),
        Value::Object(m) => m.values().collect(),
        _ => vec![],
    };
    let usable = findings
        .iter()
        .filter(|f| f["status"] != "rejected")
        .count();
    pins > 0 || usable > 0
}

// ── Every reader sees the same ───────────────────────────────────────────────

/// S6: a document saved with the summary stored, then saved again with the
/// same members and the flag on, so none is stored. Its frame, its
/// `document_now`, the agent's context, the data route and the download read
/// the same both times, for each slim app. The download's data is the file
/// the save with the flag off stored, byte for byte (S4).
#[tokio::test]
async fn every_reader_sees_the_same_summary_with_it_left_out() {
    let _serial = serial();
    let s = server();
    let (p, ws) = person(&s).await;
    for (app, _, _) in APPS {
        summary(&s.ctx.flags, false);
        let id = doc(&ws, app);
        assert!(
            stores_projection(&ws, &id),
            "{app}: stored with the flag off"
        );
        let stored = clan(&ws.store.read(&id).unwrap()).read_entry(DATA).unwrap();
        let before = reads(&s, &p, &ws, &id).await;
        assert!(
            own_research(&before.frame["projection"]),
            "{app}: the fixture has a summary to compare"
        );
        assert_eq!(before.download, stored, "{app}");

        summary(&s.ctx.flags, true);
        save(&*ws.store, &id);
        assert!(
            !stores_projection(&ws, &id),
            "{app}: the save with the flag on leaves it out"
        );
        let after = reads(&s, &p, &ws, &id).await;
        assert_eq!(after.frame, before.frame, "{app}: window.__CLAN__.data");
        assert_eq!(after.now, before.now, "{app}: document_now");
        assert_eq!(after.agent, before.agent, "{app}: the agent's context");
        assert_eq!(after.route, before.route, "{app}: GET /d/{{doc}}/data");
        assert_eq!(
            after.download, stored,
            "{app}: the download carries the summary as the save wrote it"
        );
    }
}

/// UAT round 4 F26 was a deck with no summary: `canBuild` saw no research
/// and asked for a prompt. A deck saved with the flag on is shown its summary
/// computed, so it still sees its own research. (What it carries from a
/// research document, `data.upstream`, never held the source's summary:
/// spin-off and attach leave it out of the frozen copy.)
#[tokio::test]
async fn the_deck_still_sees_its_research_with_the_summary_left_out() {
    let _serial = serial();
    let s = server();
    let (p, ws) = person(&s).await;
    summary(&s.ctx.flags, true);
    let deck = doc(&ws, DECK);
    assert!(!stores_projection(&ws, &deck));

    let read = reads(&s, &p, &ws, &deck).await;
    let projection = &read.frame["projection"];
    assert!(own_research(projection), "{projection}");
    assert_eq!(projection["pins"].as_object().unwrap().len(), 1);
    assert_eq!(projection["findings"].as_object().unwrap().len(), 1);
    assert_eq!(read.agent["data"]["projection"], *projection);
}

// ── The data's hash ──────────────────────────────────────────────────────────

/// With the summary left out, the data's hash moves only when the data does:
/// not on a title change, and not on a members save, whether it writes the
/// same members again later or new ones. A link to the brief reads "current"
/// until its members change (they have their own hash), and Production's
/// Brief node (`freshness`: the hash it froze, against `data_sha256` now)
/// says "same" until a field of the brief changes.
#[tokio::test]
async fn the_data_hash_moves_only_when_the_data_does() {
    let _serial = serial();
    let s = server();
    let (p, ws) = person(&s).await;
    summary(&s.ctx.flags, true);
    let brief = doc(&ws, BRIEF);
    let ctx = p.tenant.ctx();

    // A deck links the brief: the link holds the hashes it took.
    let deck = napkin_host::create_instance(&*ws.store, DECK, Some("Pitch".into())).unwrap();
    let link = clan_sdk::attach(
        &clan(&ws.store.read(&deck).unwrap()),
        &clan(&ws.store.read(&brief).unwrap()),
    )
    .unwrap()
    .record;
    let status = |ws: &Workspace| {
        let (session, _) = ws.open(&brief).unwrap();
        session.read(|d| Ok(linked_status(&link, d))).unwrap()
    };
    let frozen = data_sha256(&s, &p, &brief).await;
    assert_eq!(frozen, link.carried.data_sha256);
    assert_eq!(status(&ws), "current");

    // A title change writes the manifest alone.
    let (session, _) = ws.open(&brief).unwrap();
    session.set_title_as(&ctx, "Acme, renamed").unwrap();
    assert_eq!(data_sha256(&s, &p, &brief).await, frozen);
    assert_eq!(status(&ws), "current");

    // The same members saved again later: with the summary stored, its
    // `built_at` would move and the data with it.
    save_at(&*ws.store, &brief, members(), LATER);
    assert_eq!(data_sha256(&s, &p, &brief).await, frozen);
    assert_eq!(status(&ws), "current");

    // A new fact: the data is untouched, and the link says the facts moved.
    let mut more = members();
    more.facts
        .push(fact("f_01JA0B1A2C", "awareness.spontaneous", 0.12));
    save_at(&*ws.store, &brief, more, LATER);
    assert_eq!(data_sha256(&s, &p, &brief).await, frozen);
    assert_eq!(status(&ws), "changed");

    // A field of the brief: the data moves, and the Brief node says so.
    let (session, _) = ws.open(&brief).unwrap();
    session
        .patch_data_as(
            &ctx,
            &json!({
                "patch": { "project_name": "Lúnasa 0.0 launch" },
                "agent": "human:tester", "action": "edit", "rationale": "named",
            })
            .to_string(),
        )
        .unwrap();
    let moved = data_sha256(&s, &p, &brief).await;
    assert_ne!(moved, frozen);
    assert_eq!(
        data_route(&s, &p, &brief).await["data"]["project_name"],
        "Lúnasa 0.0 launch"
    );
}

// ── What is stored as before ─────────────────────────────────────────────────

/// Production is never slimmed: with the flag on its saves still store the
/// summary, and so does a template.
#[tokio::test]
async fn production_keeps_storing_its_summary() {
    let _serial = serial();
    let s = server();
    let (_, ws) = person(&s).await;
    summary(&s.ctx.flags, true);
    let project = doc(&ws, PRODUCTION);
    assert!(stores_projection(&ws, &project));
    assert!(view::stores_summary(&clan(
        &ws.store.read(&project).unwrap()
    )));
    let brief = doc(&ws, BRIEF);
    assert!(!stores_projection(&ws, &brief));
}

/// S4: an upload is stored as it came, and downloads byte for byte so: a
/// whole document and the download of one saved with the flag on, whose
/// summary the download put back.
#[tokio::test]
async fn an_upload_then_a_download_is_byte_identical() {
    let _serial = serial();
    let s = server();
    let (p, ws) = person(&s).await;

    summary(&s.ctx.flags, false);
    let whole = doc(&ws, RESEARCH);
    let whole_bytes = ws.session(&whole).unwrap().raw_bytes().unwrap();
    summary(&s.ctx.flags, true);
    let slim = doc(&ws, RESEARCH);
    assert!(!stores_projection(&ws, &slim));
    let slim_download = ws.session(&slim).unwrap().raw_bytes().unwrap();
    assert!(data_of(&slim_download).get("projection").is_some());

    for given in [whole_bytes, slim_download] {
        let before: std::collections::BTreeSet<String> = ws
            .store
            .documents()
            .into_iter()
            .map(|d| d.to_string())
            .collect();
        let r = call(
            &s,
            Some(&p),
            &p.tenant,
            "POST",
            "/documents/upload",
            &[("content-type", "application/octet-stream".into())],
            given.clone(),
        )
        .await;
        assert_eq!(
            r.status,
            StatusCode::OK,
            "{}",
            String::from_utf8_lossy(&r.body)
        );
        let up = ws
            .store
            .documents()
            .into_iter()
            .find(|d| !before.contains(d.as_str()))
            .expect("the upload is a new document");
        assert_eq!(ws.store.read(&up).unwrap(), given, "stored as it came");
        let (download, _) = p.download(&s, up.as_str()).await;
        assert_eq!(download, given, "downloads byte for byte");
    }
}
