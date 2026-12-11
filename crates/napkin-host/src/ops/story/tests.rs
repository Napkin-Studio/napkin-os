// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A brief shaped like the UAT one the mock was built from, with made-up
//! words: the person writes the ask, agents draft and a reviewer sends parts
//! back, the person answers questions (one twice), locks, unlocks, agents fix
//! two parts (one comes back the same) and the person locks again.

use super::*;
use crate::ops::decisions::decisions;
use crate::store::DocId;
use clan_sdk::{ClanBuilder, ClanFile, CreateOptions};

const DOC: &str = "9b2c4e10-1a2b-4c3d-8e9f-0a1b2c3d4e5f";
const ME: &str = "human:sam@agency";

fn doc_with(entries: &[(&str, &str)]) -> Document {
    doc_as(DOC, entries)
}

fn doc_as(id: &str, entries: &[(&str, &str)]) -> Document {
    let bytes = clan_sdk::create(CreateOptions {
        title: "Story".into(),
        brief: "test".into(),
        document_type: None,
        no_render: true,
        schema: None,
    })
    .unwrap();
    let clan = ClanFile::from_bytes(bytes).unwrap();
    let mut manifest = clan.manifest().clone();
    manifest.document_id = Some(id.into());
    let mut b = ClanBuilder::new(manifest);
    for (path, bytes) in clan.read_all_entries().unwrap() {
        if path != clan_sdk::MANIFEST_PATH {
            b.add_entry(path, bytes);
        }
    }
    for (path, body) in entries {
        b.add_entry(*path, body.as_bytes().to_vec());
    }
    Document::from_bytes(DocId::new("t.clan"), b.build().unwrap()).unwrap()
}

/// One decision as YAML. `extra` is more YAML lines at the entry's indent.
fn d(
    id: &str,
    ts: &str,
    actor: &str,
    kind: &str,
    action: &str,
    targets: &[&str],
    rationale: &str,
    extra: &str,
) -> String {
    let (agent, actor) = if actor.starts_with("human:") {
        ("human".to_string(), actor.to_string())
    } else {
        (actor.to_string(), "process:middleware".to_string())
    };
    let t: Vec<String> = targets.iter().map(|t| format!("\"{DOC}#{t}\"")).collect();
    let mut s = format!(
        "  - id: {id}\n    kind: {kind}\n    agent: \"{agent}\"\n    actor: \"{actor}\"\n    action: \"{action}\"\n    targets: [{}]\n    rationale: \"{rationale}\"\n    timestamp: \"2026-11-24T{ts}Z\"\n",
        t.join(", ")
    );
    for line in extra.lines().filter(|l| !l.trim().is_empty()) {
        s.push_str("    ");
        s.push_str(line);
        s.push('\n');
    }
    s
}

fn claims(text: &str) -> String {
    format!("claims:\n  - {{kind: to_confirm, by: writer, text: \"To confirm: {text}\"}}\nbasis: assumption\nreasoning:\n  decided: \"Wrote it.\"\n  because:\n    - {{point: \"A planner's proposal\"}}\n  certainty: {{level: low, why: \"nothing given supports it\"}}\n  would_change_if: \"the client says otherwise\"\n")
}

fn rewrite(text: &str) -> String {
    format!("claims:\n  - {{kind: to_confirm, by: writer, text: \"To confirm: {text}\"}}\nreasoning:\n  decided: \"Rewrote it on the Review agent's note.\"\n  because:\n    - {{point: \"The Review agent's note\"}}\n  certainty: {{level: low, why: \"nothing given supports it\"}}\n  would_change_if: \"the client says otherwise\"\n")
}

fn verdict(good: bool, decided: &str) -> String {
    format!("polarity: {}\nreasoning:\n  decided: \"{decided}\"\n  because:\n    - {{point: \"Keep one thought.\"}}\n  certainty: {{level: medium, why: \"a model judged it\"}}\n  would_change_if: \"the part is rewritten\"\n", if good { "good" } else { "bad" })
}

/// Oldest first here; written newest first, as a chain is.
fn chain() -> String {
    let a = "draft_brief@1.0/drafter";
    let j = "fix_parts@1.0/judge";
    let mut v = vec![
        d("d_ask", "05:31:42", ME, "edit", "edit brief_input", &["brief_input"], "The ask, in the planner's words", "fields_changed: [brief_input]"),
        d("d_x1", "05:32:03", "draft_brief@1.0/extract", "edit", "extract", &["audience"], "Wrote the audience from the client's own words.", "reasoning:\n  decided: \"Wrote the audience from the client's own words.\"\n  because:\n    - {point: \"The client wrote: anyone who cleans\"}\n  certainty: {level: high, why: \"quoted\"}\n  would_change_if: \"the client says otherwise\""),
        d("d_p1", "05:34:35", a, "edit", "draft", &["proposition"], "Wrote it.", &claims("A cleaner beautiful enough to keep out, and easy to refill.")),
        d("d_b1", "05:34:35", a, "edit", "draft", &["barrier"], "Wrote it.", &claims("Doubt plus habit.")),
        d("d_v1", "05:34:35", j, "verdict", "judge", &["proposition"], "The and joins two thoughts.", &verdict(false, "The and joins two thoughts.")),
        d("d_p2", "05:34:35", a, "edit", "draft", &["proposition"], "Rewrote it.", &rewrite("A cleaner handsome enough to leave out.")),
        d("d_q1", "05:34:36", a, "edit", "propose", &["open_questions"], "Gathered 3 question(s) only the client can answer.", "proposed_value:\n  - \"What is the budget? — Answer: 200k\"\n  - \"Which audience leads? — Answer: Renters\"\n  - \"What is the budget, again? — Answer: 200k\""),
        d("d_a1", "05:35:32", ME, "edit", "answer an open question", &["open_questions"], "Answered: 200k", "fields_changed: [open_questions]"),
        d("d_a2", "05:35:37", ME, "edit", "answer an open question", &["open_questions"], "Answered: Renters", "fields_changed: [open_questions]"),
        d("d_a3", "05:35:42", ME, "edit", "answer an open question", &["open_questions"], "Answered: 200k", "fields_changed: [open_questions]"),
        d("d_lock", "05:41:09", ME, "approve", "lock", &[], "Brief locked for handoff", ""),
        d("d_un", "05:48:11", ME, "unlock", "unlock_doc", &[], "Brief unlocked to change it", ""),
        d("d_v2", "05:53:14", j, "verdict", "judge", &["barrier"], "It holds two beliefs.", &verdict(false, "It holds two beliefs.")),
        d("d_b2", "05:53:14", a, "edit", "draft", &["barrier"], "Rewrote it.", &rewrite("Doubt plus habit.")),
        d("d_v3", "05:53:15", j, "verdict", "judge", &["proposition"], "A chain of actions.", &verdict(false, "A chain of actions.")),
        d("d_p3", "05:53:15", a, "edit", "draft", &["proposition"], "Rewrote it.", &rewrite("Watch one tablet fizz into a cleaner.")),
        d("d_ok", "05:53:16", j, "verdict", "judge", &["barrier", "proposition"], "Checked the fix.", &verdict(true, "Checked the fix.")),
        d("d_lock2", "05:53:27", ME, "approve", "lock", &[], "Brief locked for handoff", ""),
    ];
    v.reverse();
    format!("decisions:\n{}", v.concat())
}

const DATA: &str = r#"
brief_input: "From: Marketing\nSubject: refill launch\n\nHi team, a rough brief."
proposition: "Watch one tablet fizz into a cleaner."
barrier: "Doubt plus habit."
audience: "Renters"
open_questions: []
"#;

fn brief() -> Document {
    doc_with(&[
        ("agent/decision-chain.yaml", &chain()),
        ("shared/data.yaml", DATA),
    ])
}

fn built() -> (Document, DecisionsView, Built) {
    let doc = brief();
    let dv = decisions(&doc).unwrap();
    assert!(dv.problem.is_none(), "{:?}", dv.problem);
    let b = build(&doc, &dv);
    (doc, dv, b)
}

#[test]
fn rows_tell_the_story_oldest_first() {
    let (_, _, b) = built();
    let v = b.for_viewer(Some(ME));
    let steps: Vec<(&str, &str, usize)> =
        v.rows.iter().map(|r| (r.who.kind, r.step, r.n)).collect();
    assert_eq!(
        steps,
        vec![
            ("person", "start", 1),
            ("agent", "draft", 6),
            ("person", "answer", 3),
            ("person", "lock", 1),
            ("person", "unlock", 1),
            ("agent", "rewrite", 5),
            ("person", "lock", 1),
        ]
    );
    assert_eq!(v.rows[0].who.name, "You");
    assert!(v.rows[0].prompt);
    // The first agent run drafted; the later one only rewrote.
    assert_eq!(v.rows[1].run, 0);
    assert_eq!(v.rows[5].run, 1);
    assert_eq!(v.rows[5].written, 2);
    // One answer given twice.
    assert_eq!(v.rows[2].repeats, 1);
    // The barrier's rewrite came back word for word the same.
    assert_eq!(v.rows[5].flags, vec!["same_words"]);
}

#[test]
fn no_row_carries_ids_or_vague_words() {
    let (_, _, b) = built();
    let v = b.for_viewer(None);
    let json = serde_json::to_string(&v.rows).unwrap();
    assert!(!json.contains("changed the document"));
    for r in &v.rows {
        assert!(!r.text.contains("sha256:"));
        assert!(!r.parts.iter().any(|p| p.label.starts_with("d_")));
    }
}

#[test]
fn a_row_opens_to_steps_changes_answers_and_prompt() {
    let (doc, dv, b) = built();
    let rows = b.for_viewer(Some(ME)).rows;

    let ask = b.row(&doc, &dv, &rows[0].id, Some(ME)).unwrap();
    let p = ask.prompt.unwrap();
    assert_eq!(p.source, "brief_input");
    assert!(p.text.starts_with("From: Marketing"));

    let draft = b.row(&doc, &dv, &rows[1].id, None).unwrap();
    let kinds: Vec<&str> = draft.steps.iter().map(|s| s.step).collect();
    assert_eq!(
        kinds,
        vec!["extract", "draft", "flag", "rewrite", "questions"]
    );
    assert_eq!(draft.changes.len(), 1);
    assert_eq!(
        draft.changes[0].was,
        "A cleaner beautiful enough to keep out, and easy to refill."
    );
    assert_eq!(
        draft.changes[0].why.as_deref(),
        Some("The and joins two thoughts.")
    );

    let answers = b.row(&doc, &dv, &rows[2].id, None).unwrap();
    let qa: Vec<(Option<&str>, &str)> = answers
        .qa
        .iter()
        .map(|q| (q.q.as_deref(), q.a.as_str()))
        .collect();
    assert_eq!(
        qa,
        vec![
            (Some("What is the budget?"), "200k"),
            (Some("Which audience leads?"), "Renters"),
            (Some("What is the budget, again?"), "200k")
        ]
    );

    let fix = b.row(&doc, &dv, &rows[5].id, None).unwrap();
    let barrier = fix.changes.iter().find(|c| c.path == "barrier").unwrap();
    assert!(barrier.same);
    let prop = fix
        .changes
        .iter()
        .find(|c| c.path == "proposition")
        .unwrap();
    assert_eq!(prop.was, "A cleaner handsome enough to leave out.");
    assert_eq!(prop.now, "Watch one tablet fizz into a cleaner.");
    assert_eq!(prop.why.as_deref(), Some("A chain of actions."));
}

#[test]
fn a_part_shows_its_history_and_why() {
    let (_, dv, b) = built();
    let parts = b.for_viewer(None).parts;
    let prop = parts.iter().find(|p| p.path == "proposition").unwrap();
    assert_eq!((prop.agents, prop.flags, prop.you), (3, 2, 0));
    assert!(prop.confirm);
    assert_eq!(
        prop.now.as_deref(),
        Some("Watch one tablet fizz into a cleaner.")
    );

    let h = b.part(&dv, "proposition", None).unwrap();
    let seq: Vec<&str> = h.events.iter().map(|e| e.step).collect();
    assert_eq!(
        seq,
        vec!["draft", "flag", "rewrite", "flag", "rewrite", "pass"]
    );
    let now = h.now.unwrap();
    assert_eq!(now.basis, None);
    assert_eq!(now.certainty.as_ref().map(|c| c.0.as_str()), Some("low"));
    assert_eq!(
        now.would_change_if.as_deref(),
        Some("the client says otherwise")
    );
    let pass = h.events.last().unwrap();
    assert_eq!(pass.together, vec!["Barrier".to_string()]);

    let barrier = b.part(&dv, "barrier", None).unwrap();
    assert!(barrier.events.iter().any(|e| e.same));
    assert!(b.part(&dv, "nowhere", None).is_none());
}

#[test]
fn cost_shows_only_when_recorded() {
    let (_, _, b) = built();
    assert!(b.view.cost.is_none());

    let data = format!(
        "{DATA}\nboard:\n  world:\n    usage: {{model: claude-opus-5-5, calls: 1, usd: 0.25}}\n  judge:\n    usage: {{model: claude-sonnet-5-5, calls: 2, usd: 0.05, usd_estimated: true}}\n  total:\n    usd: 0\nupstream:\n  {DOC}x:\n    run:\n      usage: {{model: claude-opus-5-5, usd: 1.5}}\n"
    );
    let doc = doc_with(&[
        ("agent/decision-chain.yaml", &chain()),
        ("shared/data.yaml", &data),
    ]);
    let dv = decisions(&doc).unwrap();
    let c = build(&doc, &dv).view.cost.unwrap();
    assert_eq!(c.total, 0.3);
    assert_eq!(c.calls, 3);
    assert!(c.estimated);
    assert_eq!(c.by_model[0].name, "claude-opus-5-5");
    assert_eq!(
        c.by_step
            .iter()
            .map(|l| l.name.as_str())
            .collect::<Vec<_>>(),
        vec!["world", "judge"]
    );
    assert_eq!(c.carried.len(), 1);
    assert_eq!(c.carried[0].usd, 1.5);
}

#[test]
fn chat_and_deck_prompts_are_found_where_kept() {
    let data: Value = serde_json::json!({
        "intake": {"messages": {"msg_1": {"at": "2026-11-30T01:14:06Z", "text": "Research these four questions."}}},
        "deck": {"inputs": {"prompt": {"text": "A pitch deck for the launch."}}},
        "upstream": {"p": {"inputs": {"prompt": {"text": "not this one"}}}}
    });
    let mut chat: Decision = serde_yaml::from_str("agent: human\naction: start_campaign\nrationale: \"create · doc#intake.messages[msg_1] · started a campaign\"\ntimestamp: \"2026-11-30T01:14:06Z\"\n").unwrap();
    let p = prompt_of(&chat, &data).unwrap();
    assert_eq!(
        (p.source, p.text.as_str()),
        ("chat", "Research these four questions.")
    );
    chat.rationale = "inputs: prompt and documents".into();
    chat.action = "start deck".into();
    let p = prompt_of(&chat, &data).unwrap();
    assert_eq!(
        (p.source, p.text.as_str()),
        ("deck", "A pitch deck for the launch.")
    );
}

#[test]
fn stamps_read_as_seconds() {
    assert_eq!(
        secs("2026-11-24T05:31:42Z").unwrap() - secs("2026-11-24T05:30:42.5Z").unwrap(),
        60
    );
    assert_eq!(
        secs("2026-12-01T00:00:00Z").unwrap() - secs("2026-11-30T23:59:59Z").unwrap(),
        1
    );
    assert!(secs("soon").is_none());
}

/// The campaign-research example, as `npm run apps` packs it: a real-shaped chain builds a story whose rows
/// read without ids, and every row and part opens.
#[test]
fn the_research_example_tells_a_story() {
    const EXAMPLE: &str = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../app/templates/campaign-research/example"
    );
    let read = |p: &str| std::fs::read_to_string(format!("{EXAMPLE}/{p}")).unwrap();
    let doc = doc_as(
        "7c1e9a42-5b3d-4f8e-9a6c-2d1f0e8b4a17",
        &[
            (
                "agent/decision-chain.yaml",
                &read("agent/decision-chain.yaml"),
            ),
            ("shared/data.yaml", &read("shared/data.yaml")),
            (crate::ops::members::FACTS_PATH, &read("shared/facts.yaml")),
            (
                crate::ops::members::FINDINGS_PATH,
                &read("shared/findings.yaml"),
            ),
        ],
    );
    let dv = decisions(&doc).unwrap();
    let started = std::time::Instant::now();
    let b = build(&doc, &dv);
    assert!(
        started.elapsed().as_millis() < 300,
        "built in {:?}",
        started.elapsed()
    );
    let v = b.for_viewer(None);
    assert!(!v.rows.is_empty());
    let own: usize = v.rows.iter().map(|r| r.n).sum();
    assert!(own <= dv.decisions.len());
    for r in &v.rows {
        assert!(
            b.row(&doc, &dv, &r.id, None).is_some(),
            "row {} opens",
            r.id
        );
    }
    for p in &v.parts {
        assert!(
            b.part(&dv, &p.path, None).is_some(),
            "part {} opens",
            p.path
        );
    }
}
