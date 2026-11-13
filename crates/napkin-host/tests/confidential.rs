// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Confidential (features/align-confidential-prices.clan): one host function says whether an address is
//! confidential, and every Napkin-side reader calls it. Three sources of the mark (`confidential_fields`, a
//! classify decision with `corpus: false`, a material with licence `client-confidential`) are each found; each
//! reader (Judge, the search index, the layer feed, harvest, the run log's bodies) runs on a document with a canary in a
//! confidential part and never holds it; a run's cost and a point's tag follow the rule.

use std::sync::Arc;

use clan_sdk::decision::Licence;
use clan_sdk::{ClanBuilder, ClanFile, Decision, DecisionChain};
use napkin_host::confidential::{self, Marks};
use napkin_host::jobindex::JobIndex;
use napkin_host::ops::client_pieces;
use napkin_host::ops::judge::{self, RunCost};
use napkin_host::searchindex::SearchIndex;
use napkin_host::{Actor, Ctx, DocId, Document, FsStore, Session};
use serde_json::{json, Value};

const SCRIPT_EDITOR: &str = "ie.napkin.script-editor";
const BRIEF_MAKER: &str = "ie.napkin.brief-maker";
const PIPELINE: &[u8] = b"pipeline: napkin-script-editor\nversion: 1\nrequest_kind: middleware\ntasks:\n  judge_work:\n    handler: judge_work@1\n    kind: script\n";

const CANARY_BEAT: &str = "CANARY-beat-the-launch-is-the-third-of-march";
const CANARY_AUDIENCE: &str = "CANARY-audience-people-who-drink-at-the-golf-club";
const CANARY_MARKED: &str = "CANARY-marked-the-second-flavour-is-peat";
const CANARY_MATERIAL: &str = "CANARY-material.pdf";

fn clan(
    title: &str,
    app: &str,
    job: Option<&str>,
    data: &Value,
    chain: Option<DecisionChain>,
    assets: &[(&str, &[u8])],
) -> Vec<u8> {
    let base = ClanFile::from_bytes(
        clan_sdk::create(clan_sdk::CreateOptions {
            title: title.into(),
            brief: "a document".into(),
            document_type: None,
            no_render: false,
            schema: None,
        })
        .unwrap(),
    )
    .unwrap();
    let mut m = base.manifest().clone();
    m.app = Some(clan_sdk::AppInfo {
        home: None,
        name: title.into(),
        app_id: app.into(),
        version: "0.1.0".into(),
        icon: None,
        entry: "human/index.html".into(),
        schema: None,
        prompt_templates: vec![],
        data_seed: None,
        spinoff: None,
        attach: None,
    });
    m.job = job.map(String::from);
    let mut b = ClanBuilder::new(m);
    for (path, bytes) in base.read_all_entries().unwrap() {
        if path != clan_sdk::MANIFEST_PATH
            && path != "shared/data.yaml"
            && path != "agent/decision-chain.yaml"
        {
            b.add_entry(path, bytes);
        }
    }
    b.add_entry(
        "shared/data.yaml",
        serde_yaml::to_string(data).unwrap().into_bytes(),
    );
    if let Some(c) = chain {
        b.add_entry("agent/decision-chain.yaml", c.to_yaml().unwrap());
    }
    if app == SCRIPT_EDITOR {
        b.add_entry("app/pipeline.yaml", PIPELINE.to_vec());
    }
    for (name, bytes) in assets {
        b.add_entry(format!("human/assets/{name}"), bytes.to_vec());
    }
    b.build().unwrap()
}

/// A classify mark on `address`: it may not enter the corpus.
fn classified(address: &str) -> DecisionChain {
    let d = Decision {
        id: Some("d_01TESTCLASSIFY".into()),
        kind: Some("classify".into()),
        agent: "human:maeve@wk".into(),
        action: "classify".into(),
        targets: vec![address.into()],
        rationale: "Under NDA".into(),
        timestamp: "2026-11-13T09:00:00Z".into(),
        licence: Some(Licence {
            model: Some(true),
            export: Some(true),
            corpus: Some(false),
            ..Default::default()
        }),
        ..Default::default()
    };
    DecisionChain { decisions: vec![d] }
}

/// A script whose second beat is confidential (listed), whose third is marked by a classify decision, with the work's own material.
fn script() -> Value {
    json!({
        "format": "radio", "slot_s": 30, "proposition": "The easy way in.",
        "script": { "beats": [
            { "id": "b1", "kind": "voice", "role": "FVO", "text": "Tonight, try something new." },
            { "id": "b2", "kind": "voice", "role": "MVO", "text": CANARY_BEAT },
            { "id": "b3", "kind": "voice", "role": "FVO", "text": CANARY_MARKED },
        ], "proposals": [], "seq": 1 },
        "checks": { "mandatory": [], "banned": [] },
        "confidential_fields": ["script.beats[b2]"],
        "materials": { "m1": { "licence": "client-confidential", "file": CANARY_MATERIAL, "text": "CANARY-material-text" },
                       "m2": { "licence": "open", "file": "logo.png", "text": "open words" } },
    })
}

fn brief() -> Value {
    json!({
        "single_minded_proposition": "The easy way into Irish whiskey.",
        "insight": "Younger drinkers think Irish whiskey is for someone else.",
        "objectives": { "commercial": "Grow bar sales by 8%.", "behavioural": "CANARY-behaviour-a-second-visit" },
        "audience": CANARY_AUDIENCE,
        "confidential_fields": ["audience", "objectives.behavioural"],
        "signers": [{ "role": "creative_director", "person": "dara@wk" }],
    })
}

struct Rig {
    dir: tempfile::TempDir,
}

impl Rig {
    fn new() -> Self {
        Self {
            dir: tempfile::tempdir().unwrap(),
        }
    }
    fn write(&self, file: &str, bytes: Vec<u8>) -> DocId {
        std::fs::create_dir_all(self.dir.path().join("documents")).unwrap();
        let id = DocId::from(self.dir.path().join("documents").join(file));
        std::fs::write(id.as_str(), bytes).unwrap();
        id
    }
    fn store(&self) -> Arc<FsStore> {
        Arc::new(FsStore::new(self.dir.path().to_path_buf()))
    }
    fn doc(&self, id: &DocId) -> Document {
        Document::from_bytes(id.clone(), std::fs::read(id.as_str()).unwrap()).unwrap()
    }
}

/// The job: a script (beat b2 listed, beat b3 under a classify mark) and its brief (audience, behavioural).
fn job_rig() -> (Rig, DocId, DocId) {
    let rig = Rig::new();
    let b = rig.write(
        "brief.clan",
        clan("Brief", BRIEF_MAKER, Some("J001"), &brief(), None, &[]),
    );
    // the script's own id is the document's id; the classify mark names beat b3 under it
    let probe = rig.write(
        "probe.clan",
        clan("Script", SCRIPT_EDITOR, Some("J001"), &script(), None, &[]),
    );
    let sid = rig.doc(&probe).clan().document_id().to_string();
    std::fs::remove_file(probe.as_str()).unwrap();
    let s = rig.write(
        "script.clan",
        clan(
            "Script",
            SCRIPT_EDITOR,
            Some("J001"),
            &script(),
            Some(classified("script.beats[b3]")),
            &[("CANARY-material.pdf", b"x"), ("logo.png", b"y")],
        ),
    );
    (rig, s, b)
}

#[test]
fn the_three_sources_of_the_mark_are_each_found_by_the_one_function() {
    let (rig, s, b) = job_rig();
    let script = rig.doc(&s);
    // 1. a part in confidential_fields
    assert!(confidential::is_confidential(&script, "script.beats[b2]"));
    assert!(confidential::is_confidential(&rig.doc(&b), "audience"));
    assert!(confidential::is_confidential(
        &rig.doc(&b),
        "objectives.behavioural"
    ));
    assert!(!confidential::is_confidential(
        &rig.doc(&b),
        "objectives.commercial"
    ));
    // 2. a part under a classify mark with corpus false
    assert!(confidential::is_confidential(&script, "script.beats[b3]"));
    // a mark that names another document is not this document's
    assert!(!confidential::is_confidential(
        &script,
        "other_doc#script.beats[b1]"
    ));
    assert!(!confidential::is_confidential(&script, "script.beats[b1]"));
    // 3. a material with licence client-confidential
    assert!(confidential::is_confidential(&script, "materials[m1]"));
    assert!(confidential::is_confidential(
        &script,
        &format!("human/assets/{CANARY_MATERIAL}")
    ));
    assert!(!confidential::is_confidential(&script, "materials[m2]"));
    assert!(!confidential::is_confidential(
        &script,
        "human/assets/logo.png"
    ));
    // a document with no mark has nothing confidential
    let plain = rig.write(
        "plain.clan",
        clan(
            "Plain",
            SCRIPT_EDITOR,
            None,
            &json!({ "format": "radio" }),
            None,
            &[],
        ),
    );
    assert!(!confidential::is_confidential(&rig.doc(&plain), "format"));
}

// ── the readers ─────────────────────────────────────────────────────────────

#[test]
fn judge_never_reads_a_confidential_part_and_the_verdict_counts_what_it_left_out() {
    let (rig, s, _b) = job_rig();
    let store = rig.store();
    let ctx = Ctx::new(Actor::human("maeve@wk").unwrap());
    let doc = rig.doc(&s);
    let p = judge::prepare(&*store, &ctx, &doc, None).unwrap();
    let request = p.request(doc.version().as_str()).to_string();
    for canary in [
        CANARY_BEAT,
        CANARY_MARKED,
        CANARY_AUDIENCE,
        "CANARY-behaviour",
        "CANARY-material",
    ] {
        assert!(!request.contains(canary), "{canary} left in the request");
    }
    assert!(
        request.contains("Tonight, try something new."),
        "the rest of the work still leaves"
    );
    assert!(
        request.contains("The easy way into Irish whiskey."),
        "and the brief's open fields"
    );
    // the beats b2 and b3 and the brief's audience and behavioural part: four left out
    assert_eq!(
        p.not_read, 4,
        "work {} + brief {}",
        p.piece.not_read, p.brief.not_read
    );
    // the card says how many, and holds no words from them
    let me = Session::with_ctx(store.clone(), Ctx::new(Actor::human("maeve@wk").unwrap()));
    me.open(s.clone()).unwrap();
    let a = judge::Answered {
        handler: "judge_work@1.0".into(),
        backend: "fixture".into(),
        model: None,
        prompt_hash: None,
        rubric_version: judge::rubric().version.clone(),
        price_eur: 0.0,
        not_read: 0,
    };
    let tests: Vec<Value> = judge::rubric()
        .tests_for(p.piece.kind.id())
        .iter()
        .map(|t| json!({ "id": t.id, "value": "pass", "evidence": "ok" }))
        .collect();
    let t = judge::tally(p.piece.kind, &tests).unwrap();
    let by = Ctx::new(Actor::process("judge").unwrap())
        .with_handler(&a.handler)
        .with_backend(&a.backend);
    me.perform(&by, |c, d| judge::score_outcome(c, d, &p, &t, &a, "none"))
        .unwrap();
    let card = me.read(|d| judge::card(&*store, &ctx, d, None)).unwrap();
    assert_eq!(card["score"]["not_read"], 4);
    assert_eq!(
        card["score"]["not_read_line"],
        "Judge did not read 4 confidential parts"
    );
    assert!(
        !card.to_string().contains("CANARY"),
        "no words from a confidential part on the card"
    );
}

#[test]
fn the_search_index_lists_no_file_of_a_confidential_material() {
    let (rig, _s, _b) = job_rig();
    let store = rig.store();
    let jobs = JobIndex::build(&*store, chrono::Utc::now()).unwrap();
    let index = SearchIndex::build(&*store, &jobs).unwrap();
    let all = serde_json::to_string(
        &index
            .entries
            .iter()
            .map(|e| (&e.title, &e.line, &e.title_tokens, &e.fact_tokens))
            .collect::<Vec<_>>(),
    )
    .unwrap();
    assert!(
        !all.to_lowercase().contains("canary"),
        "a confidential part is in the index: {all}"
    );
    assert!(
        all.contains("logo.png"),
        "the open asset is listed, so the index was really built"
    );
}

/// A script that carries a brief (`upstream.brief_x`) whose audience is marked only by a classify decision in the
/// carrying chain (`brief_x#audience`, corpus false), as a spin-off keeps it.
fn carrying_rig() -> (Rig, DocId) {
    let rig = Rig::new();
    let mut data = script();
    data["upstream"] = json!({ "brief_x": brief_without_list() });
    let id = rig.write(
        "carrier.clan",
        clan(
            "Script",
            SCRIPT_EDITOR,
            Some("J001"),
            &data,
            Some(classified("brief_x#audience")),
            &[],
        ),
    );
    (rig, id)
}

fn brief_without_list() -> Value {
    let mut b = brief();
    b.as_object_mut().unwrap().remove("confidential_fields");
    b
}

#[test]
fn a_carried_briefs_classify_mark_is_honoured_by_judge_the_feed_and_the_agent_context() {
    let (rig, id) = carrying_rig();
    let store = rig.store();
    let doc = rig.doc(&id);
    let ctx = Ctx::new(Actor::human("maeve@wk").unwrap());
    // Judge
    let p = judge::prepare(&*store, &ctx, &doc, None).unwrap();
    let request = p.request(doc.version().as_str()).to_string();
    assert!(
        !request.contains(CANARY_AUDIENCE),
        "the carried audience left in the request"
    );
    assert!(request.contains("The easy way into Irish whiskey."));
    assert!(p.brief.not_read >= 1);
    // the feed view and the agent context
    let (view, n) = confidential::feed_view(&doc);
    assert!(!view.to_string().contains(CANARY_AUDIENCE), "{view}");
    assert!(n >= 1);
    let context = napkin_host::ops::read::clan_context_for_agent(&doc).to_string();
    assert!(
        !context.contains(CANARY_AUDIENCE),
        "the carried audience is in the agent's context"
    );
    assert!(
        context.contains("Tonight, try something new."),
        "the open parts still go"
    );
}

/// The agent context and the payload the proxy sends are built from one document: a brief with a confidential audience,
/// a run's cost and a recorded budget in its chain, and an app that put the audience in its own request.
#[test]
fn the_proxy_path_sends_no_confidential_part_no_cost_and_no_budget() {
    let rig = Rig::new();
    let mut chain = classified("x#nothing");
    chain.decisions.clear();
    for kind in ["run_cost", "set_budget", "edit"] {
        chain.decisions.push(Decision {
            id: Some(format!("d_{kind}")),
            kind: Some(kind.into()),
            agent: "judge".into(),
            action: kind.into(),
            rationale: format!("a {kind} line"),
            timestamp: "2026-11-13T09:00:00Z".into(),
            ..Default::default()
        });
    }
    let mut data = brief();
    data["materials"] = json!({ "m1": { "licence": "client-confidential", "file": CANARY_MATERIAL, "text": "CANARY-material-text" } });
    let id = rig.write(
        "b.clan",
        clan(
            "Brief",
            BRIEF_MAKER,
            Some("J001"),
            &data,
            Some(chain),
            &[(CANARY_MATERIAL, b"x")],
        ),
    );
    let session = Session::with_ctx(rig.store(), Ctx::new(Actor::human("maeve@wk").unwrap()));
    session.open(id).unwrap();
    let context = session.clan_context_for_agent().to_string();
    assert!(
        !context.contains(CANARY_AUDIENCE),
        "the audience is in the context the proxy sends"
    );
    assert!(!context.contains("CANARY-behaviour") && !context.contains("CANARY-material-text"));
    assert!(
        context.contains("The easy way into Irish whiskey."),
        "the open fields still go"
    );
    assert!(
        !context.contains("a run_cost line") && !context.contains("a set_budget line"),
        "cost and budget stay out"
    );
    assert!(
        context.contains("a edit line"),
        "the rest of the chain goes"
    );
    // an app's own request: the audience typed into the payload and a confidential file attached are taken out
    let payload = json!({
        "task": "draft_brief",
        "input": { "ask": format!("Write it for: {CANARY_AUDIENCE}"), "prompt": format!("Write it for: {CANARY_AUDIENCE}"),
                   "attachments": [{ "name": CANARY_MATERIAL }, { "name": "logo.png" }] },
    });
    let sent = session.outgoing("middleware", &payload).unwrap().inspect()["payload"].to_string();
    assert!(!sent.contains(CANARY_AUDIENCE), "{sent}");
    assert!(
        !sent.contains(CANARY_MATERIAL),
        "the confidential file is still attached: {sent}"
    );
    assert!(sent.contains("logo.png"));
}

#[test]
fn the_readers_on_the_list_are_the_ones_that_exist_and_the_rest_say_so() {
    let names: Vec<&str> = confidential::READERS.iter().map(|r| r.name).collect();
    for want in [
        "judge",
        "search index",
        "agent context",
        "app request to the middleware",
        "judge request to the middleware",
    ] {
        assert!(names.contains(&want), "{want}: {names:?}");
    }
    // a store with no reader on this branch is listed as such, with its reason, and is not claimed as tested
    let none: Vec<&str> = confidential::NO_READER_YET
        .iter()
        .map(|(n, _)| *n)
        .collect();
    for want in ["layer feed", "harvest", "run log bodies"] {
        assert!(none.contains(&want) && !names.contains(&want), "{want}");
    }
}

// ── the client and the cost ─────────────────────────────────────────────────

#[test]
fn a_comment_may_be_tagged_to_a_confidential_brief_point() {
    let (rig, _s, b) = job_rig();
    let doc = rig.doc(&b);
    assert!(
        client_pieces::point_allowed(&doc, "audience"),
        "confidential, and the client sees it"
    );
    assert!(client_pieces::point_allowed(&doc, "insight"));
    assert!(
        !client_pieces::point_allowed(&doc, "planner_notes"),
        "a field the spec does not show is still refused"
    );
    assert!(!client_pieces::point_allowed(&doc, "confidential_fields"));
}

#[test]
fn a_run_writes_one_run_cost_decision_with_numbers_and_ids_only() {
    let (rig, s, _b) = job_rig();
    let store = rig.store();
    let me = Session::with_ctx(store, Ctx::new(Actor::human("maeve@wk").unwrap()));
    me.open(s.clone()).unwrap();
    let by = Ctx::new(Actor::process("judge").unwrap()).with_handler("judge_work@1.0");
    let ok = RunCost::from_usage(
        Some(&json!({ "estimate_eur": 0.05, "charged_eur": 0.02, "route": "eu.model" })),
        0.0,
    );
    me.perform(&by, |c, d| judge::run_cost_outcome(c, d, &ok))
        .unwrap();
    let no = RunCost::refused(0.05);
    me.perform(&by, |c, d| judge::run_cost_outcome(c, d, &no))
        .unwrap();
    let chain = DecisionChain::from_yaml(
        &ClanFile::open(s.as_str())
            .unwrap()
            .read_entry("agent/decision-chain.yaml")
            .unwrap(),
    )
    .unwrap();
    let costs: Vec<&Decision> = chain
        .decisions
        .iter()
        .filter(|d| d.kind.as_deref() == Some("run_cost"))
        .collect();
    assert_eq!(costs.len(), 2);
    for d in &costs {
        assert_eq!(d.agent, "judge", "attributed to the task's agent");
        assert_eq!(d.action, "run_cost");
        let rc = serde_json::to_value(&d.extra["run_cost"]).unwrap();
        for k in [
            "document",
            "version",
            "task",
            "route",
            "estimate_eur",
            "charged_eur",
            "guard",
            "at",
        ] {
            assert!(rc.get(k).is_some(), "{k}");
        }
        assert_eq!(
            rc.as_object().unwrap().len(),
            8,
            "nothing else rides along: {rc}"
        );
        assert!(!serde_json::to_string(d).unwrap().contains("CANARY"));
    }
    let refused = serde_json::to_value(&costs[0].extra["run_cost"]).unwrap();
    assert_eq!(
        (refused["guard"].clone(), refused["charged_eur"].clone()),
        (json!("refused"), json!(0.0))
    );
    let allowed = serde_json::to_value(&costs[1].extra["run_cost"]).unwrap();
    assert_eq!(
        (
            allowed["guard"].clone(),
            allowed["charged_eur"].clone(),
            allowed["route"].clone()
        ),
        (json!("allowed"), json!(0.02), json!("eu.model"))
    );
}

#[test]
fn marks_read_from_a_carried_brief_use_its_own_confidential_list() {
    let m = Marks::from_data(brief());
    assert!(m.covers("audience") && m.covers("objectives.behavioural") && !m.covers("insight"));
}

// ── structural filtering: members, projections, chain, attachments ──────────

/// `bytes` with extra entries (a member file, a context): `clan()` knows only the data and the assets.
fn with_entries(bytes: Vec<u8>, entries: &[(&str, &str)]) -> Vec<u8> {
    let c = ClanFile::from_bytes(bytes).unwrap();
    let mut b = ClanBuilder::new(c.manifest().clone());
    for (p, x) in c.read_all_entries().unwrap() {
        if p != clan_sdk::MANIFEST_PATH && !entries.iter().any(|(e, _)| *e == p) {
            b.add_entry(p, x);
        }
    }
    for (p, x) in entries {
        b.add_entry(*p, x.as_bytes().to_vec());
    }
    b.build().unwrap()
}

const FACT_CANARY: &str = "CANARY-fact-the-price-floor-is-eleven-euro";
const SRC_CANARY: &str = "CANARY-source-the-private-panel-of-client-a";
const WHY_CANARY: &str = "CANARY-why-under-NDA-until-launch";

/// A brief spun off from a research (`research_x`): its facts file holds f1 (marked corpus false by the research's own
/// classify decision, carried verbatim with the research's id) and f2 (open), src_c is a client-confidential source,
/// and the projection holds a copy of each by id.
fn spun_off() -> (Rig, DocId) {
    let rig = Rig::new();
    let mut data = brief_without_list();
    data["projection"] = json!({
        "pins": { "f1": { "value": FACT_CANARY, "quotes": { "src_c": SRC_CANARY } },
                  "f2": { "value": "an open value", "quotes": { "src_c": SRC_CANARY, "src_o": "an open quote" } } },
        "findings": {},
        "sources": { "src_c": { "title": SRC_CANARY, "licence": "client-confidential" }, "src_o": { "title": "an open source" } },
    });
    let mut chain = classified("research_x#facts[f1]");
    chain.decisions[0].rationale = WHY_CANARY.into();
    chain.decisions.push(Decision {
        id: Some("d_about".into()),
        kind: Some("verdict".into()),
        agent: "human:maeve@wk".into(),
        action: "mark".into(),
        targets: vec!["research_x#facts[f1]".into()],
        rationale: WHY_CANARY.into(),
        timestamp: "2026-11-13T09:00:00Z".into(),
        ..Default::default()
    });
    let bytes = clan("Brief", BRIEF_MAKER, Some("J001"), &data, Some(chain), &[]);
    let bytes = with_entries(
        bytes,
        &[
            ("shared/facts.yaml", &format!("facts:\n- {{id: f1, value: '{FACT_CANARY}', licence: open}}\n- {{id: f2, value: an open value, licence: open, sources: [src_o], quotes: {{src_o: an open quote}}}}\n")),
            ("shared/sources.yaml", &format!("sources:\n- {{id: src_c, title: '{SRC_CANARY}', licence: client-confidential}}\n- {{id: src_o, title: an open source, licence: open}}\n")),
            ("agent/context.md", &format!("Notes: {WHY_CANARY}\n")),
        ],
    );
    let id = rig.write("child.clan", bytes);
    (rig, id)
}

#[test]
fn a_spun_off_briefs_carried_marks_licences_and_projections_keep_a_fact_out_of_every_reader() {
    let (rig, id) = spun_off();
    let doc = rig.doc(&id);
    // the mark names the research's id: it still holds on the member wherever it lands, and a source's licence holds
    assert!(confidential::is_confidential(&doc, "facts[f1]"));
    assert!(confidential::is_confidential(&doc, "sources[src_c]"));
    assert!(!confidential::is_confidential(&doc, "facts[f2]"));
    assert!(confidential::is_confidential(&doc, "projection.pins.f1"));
    assert!(confidential::is_confidential(
        &doc,
        "projection.pins.f2.quotes.src_c"
    ));
    assert!(!confidential::is_confidential(&doc, "projection.pins.f2"));
    let context = napkin_host::ops::read::clan_context_for_agent(&doc).to_string();
    for canary in [FACT_CANARY, SRC_CANARY, WHY_CANARY] {
        assert!(
            !context.contains(canary),
            "{canary} is in the agent context"
        );
    }
    assert!(
        context.contains("an open value")
            && context.contains("an open source")
            && context.contains("an open quote")
    );
    let (feed, n) = confidential::feed_view(&doc);
    for canary in [FACT_CANARY, SRC_CANARY] {
        assert!(!feed.to_string().contains(canary), "{canary}: {feed}");
    }
    assert!(n >= 2);
}

#[test]
fn a_request_keeps_its_technical_strings_and_a_file_is_found_by_either_spelling() {
    // "image/png" and "another" are in a dropped record too; they stay in the request
    let rig = Rig::new();
    let mut data = brief();
    data["materials"] = json!({ "m1": { "licence": "client-confidential", "file": "deck one.pdf", "media_type": "image/png", "text": "another" } });
    let id = rig.write(
        "b.clan",
        clan(
            "Brief",
            BRIEF_MAKER,
            None,
            &data,
            None,
            &[("deck one.pdf", b"x")],
        ),
    );
    let session = Session::with_ctx(rig.store(), Ctx::new(Actor::human("maeve@wk").unwrap()));
    session.open(id).unwrap();
    let payload = json!({ "task": "extract_ask", "input": { "prompt": "another way in", "attachments": [
        { "name": "deck%20one.pdf" }, { "name": "deck one.pdf" }, { "name": "logo.png", "media_type": "image/png" } ] } });
    let sent = session.outgoing("middleware", &payload).unwrap().inspect()["payload"].to_string();
    assert!(
        !sent.contains("deck"),
        "a confidential file is attached in one spelling: {sent}"
    );
    assert!(
        sent.contains("image/png") && sent.contains("another way in"),
        "{sent}"
    );
}
