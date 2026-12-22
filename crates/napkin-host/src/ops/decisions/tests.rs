// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use crate::store::DocId;
use clan_sdk::{ClanBuilder, ClanFile, CreateOptions};

const DOC: &str = "7c1e9a42-5b3d-4f8e-9a6c-2d1f0e8b4a17";
const EXAMPLE: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../app/templates/campaign-research/example"
);

/// A document with `entries` written over a fresh one, under the id the
/// example's addresses use.
fn doc_with(entries: &[(&str, &str)]) -> Document {
    let bytes = clan_sdk::create(CreateOptions {
        title: "Decisions".into(),
        brief: "test".into(),
        document_type: None,
        no_render: true,
        schema: None,
    })
    .unwrap();
    let clan = ClanFile::from_bytes(bytes).unwrap();
    let mut manifest = clan.manifest().clone();
    manifest.document_id = Some(DOC.into());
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

/// The campaign-research example, as `npm run apps` packs it.
fn example() -> Document {
    let read = |p: &str| std::fs::read_to_string(format!("{EXAMPLE}/{p}")).unwrap();
    let (chain, data, facts, findings) = (
        read("agent/decision-chain.yaml"),
        read("shared/data.yaml"),
        read("shared/facts.yaml"),
        read("shared/findings.yaml"),
    );
    doc_with(&[
        (CHAIN_PATH, &chain),
        ("shared/data.yaml", &data),
        (members::FACTS_PATH, &facts),
        (members::FINDINGS_PATH, &findings),
    ])
}

fn codes(v: &DecisionsView) -> Vec<(&'static str, Option<&str>)> {
    v.attention
        .iter()
        .map(|a| (a.code, a.decision.as_deref()))
        .collect()
}

#[test]
fn the_example_lists_what_blocks_its_lock() {
    let v = decisions(&example()).unwrap();
    assert!(v.problem.is_none());
    assert_eq!(v.document_id, DOC);

    // Newest first: the chain's own order, whatever the stamps say.
    let read = std::fs::read(format!("{EXAMPLE}/agent/decision-chain.yaml")).unwrap();
    let chain = DecisionChain::from_yaml(&read).unwrap();
    let shown: Vec<_> = v.decisions.iter().map(|b| b.decision.id.clone()).collect();
    let written: Vec<_> = chain.decisions.iter().map(|d| d.id.clone()).collect();
    assert_eq!(shown, written);

    let c = codes(&v);
    // The open ABV contest, on the decision that opened it; the resolved
    // share contest is not listed.
    assert!(
        c.contains(&("open_contest", Some("d_01JA0D05CTO"))),
        "{c:?}"
    );
    assert_eq!(c.iter().filter(|x| x.0 == "open_contest").count(), 1);
    // Three proposed findings, all from the synthesise decision.
    let unverified = ("unverified_finding", Some("d_01JA0D06SYN"));
    assert_eq!(c.iter().filter(|x| **x == unverified).count(), 3);
    // campaign.in_market still cites the rejected fi_01JA0F5E.
    let flagged: Vec<_> = v
        .attention
        .iter()
        .filter(|a| a.code == "flagged_field")
        .collect();
    assert_eq!(flagged.len(), 1, "{flagged:?}");
    assert_eq!(
        flagged[0].address.as_deref(),
        Some(format!("{DOC}#campaign.in_market").as_str())
    );
    assert_eq!(flagged[0].decision.as_deref(), Some("d_01JA0D07REJ"));
    // The bad verdict on the objective is unanswered; rejecting a finding is
    // not a verdict to answer.
    assert!(c.contains(&("bad_verdict", Some("d_01JA0D09VRB"))), "{c:?}");
    assert!(!c.contains(&("bad_verdict", Some("d_01JA0D07REJ"))));
    // The contest's reasoning asks for a person.
    assert!(c.contains(&("flagged", Some("d_01JA0D05CTO"))));
    // Synthesis was unsure, and a person verifying one of its findings does
    // not settle the rest; selection was sure.
    assert!(c.contains(&("low_certainty", Some("d_01JA0D06SYN"))));
    assert!(!c.iter().any(|x| x.1 == Some("d_01JA0D03SEL")));

    assert!(!v.lock.can_lock);
    assert_eq!(
        v.lock.blockers,
        v.attention.iter().filter(|a| a.blocks_lock).count()
    );
    // Lock blockers come first.
    let first_free = v.attention.iter().position(|a| !a.blocks_lock).unwrap();
    assert!(v.attention[first_free..].iter().all(|a| !a.blocks_lock));

    // The block carries its reasons.
    let cto = v
        .decisions
        .iter()
        .find(|b| b.decision.id.as_deref() == Some("d_01JA0D05CTO"))
        .unwrap();
    let reasons: Vec<_> = cto.attention.iter().map(|r| r.code).collect();
    assert_eq!(reasons, ["open_contest", "flagged"]);
    assert_eq!(cto.who.kind, "agent");
    assert_eq!(cto.who.name, "Start campaign");
    assert_eq!(cto.targets[0].kind, "contest");
    assert_eq!(cto.targets[0].label, "Contest · Product abv");
}

#[test]
fn cites_resolve_to_what_they_name() {
    let v = decisions(&example()).unwrap();
    let fact = &v.cites["f_01JA0B2K7M"];
    assert_eq!(fact.kind, "fact");
    assert_eq!(fact.label, "Awareness prompted · IE");
    assert_eq!(fact.value.as_deref(), Some("47%"));
    assert!(!fact.sources.is_empty(), "a fact names its sources");
    assert!(
        fact.sources.iter().all(|s| v.cites.contains_key(s)),
        "and each is resolved"
    );
    let detail = fact.detail.as_deref().unwrap();
    assert!(detail.starts_with("47% · as of 2026-06-30"), "{detail}");
    assert!(
        !detail.contains("src_"),
        "a source is counted, never named by its id: {detail}"
    );

    let created = v
        .decisions
        .iter()
        .find(|b| b.decision.id.as_deref() == Some("d_01JA0D01CRT"))
        .unwrap();
    let labels: Vec<_> = created.targets.iter().map(|t| t.label.as_str()).collect();
    assert!(labels.contains(&"Material · Planner prompt"), "{labels:?}");
    assert!(labels.contains(&"Campaign › Ask source"), "{labels:?}");

    let finding = &v.cites["fi_01JA0F1A"];
    assert_eq!(finding.kind, "finding");
    assert!(finding.detail.as_deref().unwrap().contains("verified"));

    assert_eq!(v.cites["mat_prompt01"].kind, "material");
    assert_eq!(v.cites["mat_prompt01"].label, "Planner prompt");

    // Held in the open contest, not pinned.
    let held = &v.cites["f_01JA0B5C7N"];
    assert_eq!(held.kind, "fact");
    assert_eq!(held.label, "brand/orchard-hill:product.abv = 0.5% ABV");
    assert!(held
        .detail
        .as_deref()
        .unwrap()
        .contains("brands_positioning/GB"));

    let source = &v.cites["src_tr4d"];
    assert_eq!(source.kind, "source");
    assert!(source
        .detail
        .as_deref()
        .unwrap()
        .contains("knowledge layer"));

    let address = &v.cites[&format!("{DOC}#selection.contested[ct_orchard_hill_abv]")];
    assert_eq!(address.kind, "address");
    assert_eq!(address.label, "Contest · Product abv");
}

const CHAIN: &str = "decisions:
- id: d_3
  kind: edit
  agent: human
  actor: human:u_a
  action: patch-data
  targets: ['7c1e9a42-5b3d-4f8e-9a6c-2d1f0e8b4a17#campaign.name']
  rationale: Renamed.
  timestamp: 2026-09-24T12:00:00Z
- id: d_2
  kind: edit
  agent: extract_ask@1
  actor: process:middleware
  handler: extract_ask@1
  action: extract_ask
  targets: ['7c1e9a42-5b3d-4f8e-9a6c-2d1f0e8b4a17#campaign.budget_band']
  rationale: Read the band.
  reasoning:
    decided: Read the band as 50k to 250k.
    because:
    - point: the email gives a range
      cites: [mat_email]
    only_option: one range is stated
    certainty: { level: low, why: the range straddles two bands }
    would_change_if: the client names a figure
  timestamp: 2026-09-24T11:00:00Z
- id: d_1
  kind: edit
  agent: extract_ask@1
  actor: process:middleware
  handler: extract_ask@1
  action: extract_ask
  targets: ['7c1e9a42-5b3d-4f8e-9a6c-2d1f0e8b4a17#campaign.name']
  rationale: Named it.
  reasoning:
    decided: Named it Spring.
    because:
    - point: the email says spring
    only_option: one name is given
    certainty: { level: low, why: the email names it only in passing }
    would_change_if: the client names it
    attention: the name is a guess
  timestamp: 2026-09-24T10:00:00Z
- agent: human
  action: create
  rationale: Opened.
  timestamp: 2026-09-24T09:00:00Z
";

#[test]
fn a_person_on_one_of_several_targets_does_not_clear_it_but_one_on_the_decision_does() {
    let chain = |later: &str| {
        format!(
            "decisions:
{later}- id: d_x
  kind: finding
  agent: synthesise_findings@1
  action: synthesise
  targets: ['{DOC}#findings[fi_a]', '{DOC}#findings[fi_b]']
  rationale: Two findings.
  reasoning:
    decided: Proposed two findings.
    because: [{{ point: the pins agree }}]
    only_option: nothing else was asked
    certainty: {{ level: low, why: fi_b rests on one pin }}
    would_change_if: a second source
  timestamp: 2026-09-24T10:00:00Z
"
        )
    };
    let one = format!(
        "- id: d_v
  kind: verify
  agent: human
  actor: human:u_a
  action: verify
  targets: ['{DOC}#findings[fi_a]']
  rationale: Checked.
  timestamp: 2026-09-24T11:00:00Z
"
    );
    let v = decisions(&doc_with(&[(CHAIN_PATH, &chain(&one))])).unwrap();
    assert_eq!(codes(&v), [("low_certainty", Some("d_x"))]);

    let on_it = format!(
        "- id: d_g
  kind: verdict
  agent: human
  actor: human:u_a
  polarity: good
  action: verdict
  targets: ['{DOC}#decisions[d_x]']
  rationale: Both hold.
  timestamp: 2026-09-24T11:00:00Z
"
    );
    let v = decisions(&doc_with(&[(CHAIN_PATH, &chain(&on_it))])).unwrap();
    assert!(v.attention.is_empty(), "{:?}", v.attention);
}

#[test]
fn low_certainty_and_asked_for_attention_clear_once_a_person_decides() {
    let v = decisions(&doc_with(&[(CHAIN_PATH, CHAIN)])).unwrap();
    // d_1 was answered by the person's rename (d_3); d_2 was not.
    assert_eq!(codes(&v), [("low_certainty", Some("d_2"))]);
    assert_eq!(
        v.attention[0].text,
        "Low certainty: the range straddles two bands"
    );
    assert!(!v.attention[0].blocks_lock);
    assert!(v.lock.can_lock);

    let order: Vec<_> = v
        .decisions
        .iter()
        .map(|b| b.decision.id.as_deref().unwrap_or("-"))
        .collect();
    assert_eq!(order, ["d_3", "d_2", "d_1", "-"]);
    assert_eq!(
        v.decisions[0].who,
        Who {
            kind: "person",
            id: "u_a".into(),
            name: "u_a".into(),
            you: false,
        }
    );
    assert_eq!(v.decisions[1].who.name, "Extract ask");
    assert_eq!(v.decisions[1].targets[0].label, "Campaign › Budget band");
    // A legacy entry with no actor still reads as a person.
    assert_eq!(v.decisions[3].who.kind, "person");
    assert_eq!(v.cites["mat_email"].kind, "unknown");
}

#[test]
fn a_contest_is_open_until_a_resolve_names_it_and_merges_and_branches_block() {
    let chain = "decisions:
- id: d_c
  kind: contest
  agent: host
  action: contested a stale write
  targets: ['7c1e9a42-5b3d-4f8e-9a6c-2d1f0e8b4a17#campaign.name']
  rationale: Held.
  status: open
  timestamp: 2026-09-24T10:00:00Z
- id: d_u
  kind: contest
  agent: host
  action: contest
  targets: ['upstream-doc#campaign.problem']
  rationale: Carried.
  timestamp: 2026-09-24T09:00:00Z
";
    let report = "generated_by: test
conflicts:
- key: campaign.objective
  winner: { value: a, agent: drafter }
  losers: [{ value: b, agent: judge }]
unresolved: 1
";
    let doc = doc_with(&[
        (CHAIN_PATH, chain),
        (MERGE_REPORT_PATH, report),
        ("agents/u.drafter.t/data.yaml", "{}"),
    ]);
    let v = decisions(&doc).unwrap();
    assert_eq!(
        codes(&v),
        [
            ("open_contest", Some("d_c")),
            ("open_contest", Some("d_u")),
            ("open_contest", None),
            ("unmerged_branch", None),
        ]
    );
    assert!(v.attention[1].text.contains("carried from upstream"));
    assert!(v.attention[2].text.contains("between drafter and judge"));
    assert_eq!(v.lock.blockers, 4);
    // Its own merge and branch are its own to settle: nothing is set aside.
    assert!(
        v.attention.iter().all(|a| !a.can_set_aside),
        "{:?}",
        v.attention
    );
    assert!(v.attention[3].address.is_none());

    // A later resolve settles it.
    let resolved = format!(
        "decisions:
- id: d_r
  kind: resolve
  agent: human
  actor: human:u_a
  action: resolve
  targets: ['{DOC}#campaign.name']
  rationale: Kept ours.
  timestamp: 2026-09-24T11:00:00Z
{}",
        chain.trim_start_matches("decisions:\n")
    );
    let v = decisions(&doc_with(&[(CHAIN_PATH, &resolved)])).unwrap();
    assert_eq!(codes(&v), [("open_contest", Some("d_u"))]);
}

#[test]
fn a_bad_verdict_is_answered_by_a_later_edit_or_a_reasoned_good_one() {
    let chain = |later: &str| {
        format!(
            "decisions:
{later}- id: d_v
  kind: verdict
  agent: human
  actor: human:u_c
  action: verdict
  polarity: bad
  targets: ['{DOC}#campaign.objective']
  rationale: Two objectives.
  timestamp: 2026-09-24T10:00:00Z
"
        )
    };
    let open = decisions(&doc_with(&[(CHAIN_PATH, &chain(""))])).unwrap();
    assert_eq!(codes(&open), [("bad_verdict", Some("d_v"))]);
    assert!(open.attention[0]
        .text
        .starts_with("Campaign › Objective was marked bad by u_c"));

    let edit = format!(
        "- id: d_e
  kind: edit
  agent: human
  action: patch-data
  targets: ['{DOC}#campaign.objective']
  rationale: One objective.
  timestamp: 2026-09-24T11:00:00Z
"
    );
    let v = decisions(&doc_with(&[(CHAIN_PATH, &chain(&edit))])).unwrap();
    assert!(v.attention.is_empty(), "{:?}", v.attention);

    // A patch-data names only the top-level key it wrote; the view says which
    // field in the rationale.
    let patched = |field: &str| {
        format!(
            "- id: d_p
  kind: edit
  agent: human
  actor: human:u_a
  action: confirm
  fields_changed: [campaign]
  rationale: 'd_p · edit · {DOC}#campaign.{field} · confirmed from extracted'
  timestamp: 2026-09-24T11:00:00Z
"
        )
    };
    let v = decisions(&doc_with(&[(CHAIN_PATH, &chain(&patched("objective")))])).unwrap();
    assert!(v.attention.is_empty(), "{:?}", v.attention);
    let v = decisions(&doc_with(&[(CHAIN_PATH, &chain(&patched("objective_2")))])).unwrap();
    assert_eq!(codes(&v), [("bad_verdict", Some("d_v"))]);

    let unreasoned = format!(
        "- id: d_g
  kind: verdict
  agent: human
  polarity: good
  action: verdict
  targets: ['{DOC}#campaign.objective']
  rationale: ''
  timestamp: 2026-09-24T11:00:00Z
"
    );
    let v = decisions(&doc_with(&[(CHAIN_PATH, &chain(&unreasoned))])).unwrap();
    assert_eq!(codes(&v), [("bad_verdict", Some("d_v"))]);
}

#[test]
fn the_judge_passing_the_redraft_answers_its_own_bad_verdict_but_not_on_a_finding() {
    // The Judge's bad verdict carries reasoning.attention; the badge counted it
    // until a person decided, even after the Judge passed the redraft.
    let chain = |target: &str, later: &str| {
        format!(
            "decisions:
{later}- id: d_bad
  kind: verdict
  agent: draft_brief@1/judge
  actor: process:middleware
  action: judge
  polarity: bad
  targets: ['{DOC}#{target}']
  rationale: Fails why_now.
  reasoning:
    decided: The background fails the rubric (why_now).
    because: [{{ point: no catalyst }}]
    only_option: the rubric decides
    certainty: {{ level: medium, why: a model check decided }}
    would_change_if: the field is rewritten
    attention: Background fails why_now.
  timestamp: 2026-09-24T10:00:00Z
"
        )
    };
    let good = |target: &str, reasoned: bool| {
        let why = if reasoned {
            "  rationale: Passes.
  reasoning:
    decided: The background passes the rubric.
    because: [{ point: the launch is the catalyst }]
    only_option: the rubric decides
    certainty: { level: medium, why: a model check decided }
    would_change_if: the field is rewritten
"
        } else {
            "  rationale: ''
"
        };
        format!(
            "- id: d_good
  kind: verdict
  agent: regenerate_field@1/judge
  actor: process:middleware
  action: judge
  polarity: good
  targets: ['{DOC}#{target}']
{why}  timestamp: 2026-09-24T11:00:00Z
"
        )
    };

    let open = decisions(&doc_with(&[(CHAIN_PATH, &chain("background", ""))])).unwrap();
    assert_eq!(
        codes(&open),
        [("bad_verdict", Some("d_bad")), ("flagged", Some("d_bad"))]
    );

    // A later good verdict with a reason answers both the lock item and the flag.
    let passed = chain("background", &good("background", true));
    let v = decisions(&doc_with(&[(CHAIN_PATH, &passed)])).unwrap();
    assert!(v.attention.is_empty(), "{:?}", v.attention);

    // One without a reason answers neither.
    let bare = chain("background", &good("background", false));
    let v = decisions(&doc_with(&[(CHAIN_PATH, &bare)])).unwrap();
    assert_eq!(
        codes(&v),
        [("bad_verdict", Some("d_bad")), ("flagged", Some("d_bad"))]
    );

    // A good verdict on another field does not answer it.
    let elsewhere = chain("background", &good("audience", true));
    let v = decisions(&doc_with(&[(CHAIN_PATH, &elsewhere)])).unwrap();
    assert_eq!(
        codes(&v),
        [("bad_verdict", Some("d_bad")), ("flagged", Some("d_bad"))]
    );

    // On a finding, only a person answers it (D1): an agent's good verdict
    // leaves the flag standing.
    let finding = chain("findings[fi_a]", &good("findings[fi_a]", true));
    let v = decisions(&doc_with(&[(CHAIN_PATH, &finding)])).unwrap();
    assert_eq!(codes(&v), [("flagged", Some("d_bad"))]);
}

#[test]
fn no_chain_is_an_empty_view_and_a_broken_one_says_so() {
    let v = decisions(&doc_with(&[])).unwrap();
    assert!(v.problem.is_none());
    assert!(v.lock.can_lock);

    let v = decisions(&doc_with(&[(CHAIN_PATH, "decisions: [oops")])).unwrap();
    assert!(v.problem.as_deref().unwrap().contains("does not read"));
    assert!(v.decisions.is_empty());
}

#[test]
fn paths_split_into_names_and_keys() {
    assert_eq!(
        segments("a.b[k].c[x][y]"),
        [
            Seg::Name("a"),
            Seg::Name("b"),
            Seg::Key("k"),
            Seg::Name("c"),
            Seg::Key("x"),
            Seg::Key("y"),
        ]
    );
    assert!(segments("").is_empty());
    assert_eq!(humanise("in_market"), "In market");
}

#[test]
fn a_source_the_document_carries_is_named_and_linked() {
    let chain = r#"decisions:
- id: d_01JB0PIN001
  kind: pin
  agent: research_lens@1.0
  action: research_merge
  rationale: pinned
  timestamp: '2026-09-28T10:00:00Z'
  cites: [f_01JB0FACT01]
"#;
    let facts = r#"facts:
- id: f_01JB0FACT01
  entity: category/food.ready_meals_frozen
  key: market.private_label_share
  market: IE
  value: 0.528
  unit: proportion
  sources: [src_shelf01]
"#;
    let sources = r#"sources:
- id: src_shelf01
  uri: https://example.com/cool-sales
  title: Cool sales, hot demand
  publisher: ShelfLife Magazine
  published_at: '2026-03-10'
  tier: secondary
"#;
    let d = doc_with(&[
        (CHAIN_PATH, chain),
        (members::FACTS_PATH, facts),
        (members::SOURCES_PATH, sources),
    ]);
    let v = decisions(&d).unwrap();
    let f = &v.cites["f_01JB0FACT01"];
    assert_eq!(f.label, "Private label share · IE");
    assert_eq!(f.value.as_deref(), Some("52.8%"));
    let s = &v.cites["src_shelf01"];
    assert_eq!(s.kind, "source");
    assert_eq!(s.label, "ShelfLife Magazine — Cool sales, hot demand");
    assert_eq!(s.uri.as_deref(), Some("https://example.com/cool-sales"));
    assert_eq!(s.tier.as_deref(), Some("secondary"));
    assert_eq!(s.detail.as_deref(), Some("1 pinned fact"));
}

#[test]
fn the_viewer_sees_their_own_decisions_as_you() {
    let chain = r#"decisions:
- id: d_01JB0MINE01
  kind: verdict
  agent: human:bc0f
  actor: human:bc0f
  action: reject_finding
  polarity: bad
  rationale: one survey
  timestamp: '2026-09-28T10:00:00Z'
- id: d_01JB0THEIRS
  kind: edit
  agent: human:ana
  actor: human:ana
  action: edit
  rationale: tidy
  timestamp: '2026-09-28T09:00:00Z'
"#;
    let d = doc_with(&[(CHAIN_PATH, chain)]);
    let v = decisions_for(&d, Some("human:bc0f")).unwrap();
    assert!(v.decisions[0].who.you);
    assert_eq!(v.decisions[0].who.name, "You");
    assert!(!v.decisions[1].who.you);
    assert_eq!(v.decisions[1].who.name, "ana");
}

// ── A spun-off document: its ancestors frozen under `upstream` ──────────────

const UP: &str = "3f2a9c1e-7b4d-4e8a-9c6f-0a1b2c3d4e5f";

/// A brief's data carrying one ancestor, frozen, with an open contest and a
/// resolved one, a field citing a finding through its envelope, and the
/// brief's own passages and capture.
fn carried_data() -> String {
    format!(
        "insight: Midweek is a habit
upstream:
  {UP}:
    materials:
      mat_brief01: {{ name: Client brief, kind: client_brief, received_at: '2026-09-20' }}
    campaign:
      in_market: {{ value: Retail only, finding_ids: [fi_rej] }}
    selection:
      contested:
      - id: ct_abv
        key: brand/orchard-hill:product.abv@IE
        status: open
        opened_by: d_con
        values:
        - {{ value: 0.5, unit: percent_abv, fact_id: f_a, from: pinned }}
        - {{ value: 0.4, unit: percent_abv, fact_id: f_b, from: brands_positioning/GB,
             pin: {{ id: f_b, entity: brand/orchard-hill, key: product.abv, value: 0.4, unit: percent_abv }} }}
      - id: ct_done
        key: category/cider:market.share@IE
        status: resolved
        values: []
passages:
  psg_3b9f0c2e7a41: {{ citation: IPA Effectiveness 2024, source: IPA, pack: effectiveness, scope: house,
                      licence: open, text: Brands grow by reaching light buyers., uri: 'https://ipa.example/1',
                      retrieved_at: '2026-09-20T10:00:00Z' }}
capture:
  items:
    cap_1a2b3c4d5e6f: {{ key: business_problem, value: Midweek sales fall, status: fact,
                        quote: sales fall midweek, material_id: mat_brief01 }}
"
    )
}

const REJECTED: &str = "findings:
- id: fi_rej
  statement: Frozen is growing fast from a small share
  status: rejected
  rejection: { decision: d_rej, by: 'human:u_a', reason: value not volume }
";

#[test]
fn carried_items_are_on_the_lock_list_and_a_carried_approve_is_history() {
    let chain = format!(
        "decisions:
- id: d_up_lock
  kind: approve
  agent: human
  actor: human:u_a
  action: lock
  targets: ['{UP}']
  rationale: Accepted.
  timestamp: 2026-09-24T12:00:00Z
- id: d_rej
  kind: verdict
  agent: human
  actor: human:u_a
  action: reject_finding
  polarity: bad
  targets: ['{DOC}#findings[fi_rej]']
  rationale: value not volume
  timestamp: 2026-09-24T11:00:00Z
- id: d_con
  kind: contest
  agent: research_lens@1
  action: open_contest
  targets: ['{UP}#selection.contested[ct_abv]']
  rationale: Two values.
  timestamp: 2026-09-24T10:00:00Z
"
    );
    let report = "generated_by: test
conflicts:
- key: campaign.objective
  winner: { value: a, agent: drafter }
  losers: [{ value: b, agent: judge }]
unresolved: 1
";
    let data = carried_data();
    let merge = format!("upstream/{UP}/merge-report.yaml");
    let doc = doc_with(&[
        (CHAIN_PATH, &chain),
        ("shared/data.yaml", &data),
        (members::FINDINGS_PATH, REJECTED),
        (&merge, report),
    ]);
    let v = decisions(&doc).unwrap();
    // The carried contest once, at its upstream address and on the decision
    // that opened it; the one resolved upstream is not listed; the carried
    // merge conflict blocks. The frozen field citing the finding the brief
    // rejected blocks too: not the brief's to revise, so it is set aside.
    assert_eq!(
        codes(&v),
        [
            ("open_contest", Some("d_con")),
            ("open_contest", None),
            ("flagged_field", Some("d_rej")),
        ]
    );
    let contest = &v.attention[0];
    assert_eq!(
        contest.address.as_deref(),
        Some(format!("{UP}#selection.contested[ct_abv]").as_str())
    );
    assert!(
        contest.text.contains("carried from upstream"),
        "{}",
        contest.text
    );
    assert_eq!(
        contest.label.as_deref(),
        Some("Contest · Product abv · IE"),
        "labelled from the frozen copy"
    );
    assert!(v.attention[1].text.contains("settled there, in the parent"));
    assert_eq!(
        v.attention[2].address.as_deref(),
        Some(format!("{UP}#campaign.in_market").as_str())
    );

    // The parent's approve names the parent, whole; it is not a lock here.
    let lock = v
        .decisions
        .iter()
        .find(|b| b.decision.id.as_deref() == Some("d_up_lock"))
        .unwrap();
    assert_eq!(lock.targets[0].kind, "document");
    assert_eq!(lock.targets[0].address, format!("{UP}#"));
    assert!(!lock.targets[0].here);

    // A resolve in this chain settles the carried contest; the frozen entry
    // never changes.
    let resolved = format!(
        "decisions:
- id: d_res
  kind: resolve
  agent: human
  actor: human:u_a
  action: resolve_contest
  targets: ['{UP}#selection.contested[ct_abv]', '{DOC}#facts[f_b]']
  cites: [f_b, d_con]
  rationale: Picked the GB panel.
  timestamp: 2026-09-24T13:00:00Z
{}",
        chain.trim_start_matches("decisions:\n")
    );
    let doc = doc_with(&[
        (CHAIN_PATH, &resolved),
        ("shared/data.yaml", &data),
        (members::FINDINGS_PATH, REJECTED),
        (&merge, report),
    ]);
    assert_eq!(
        codes(&decisions(&doc).unwrap()),
        [("open_contest", None), ("flagged_field", Some("d_rej"))]
    );
}

#[test]
fn passages_capture_and_frozen_addresses_resolve_as_cites() {
    let chain = format!(
        "decisions:
- id: d_draft
  kind: edit
  agent: draft_brief@1/drafter
  actor: process:middleware
  action: draft
  targets: ['{DOC}#insight']
  cites: [psg_3b9f0c2e7a41, cap_1a2b3c4d5e6f, mat_brief01, f_b, '{UP}#campaign.in_market']
  rationale: Drafted.
  timestamp: 2026-09-24T10:00:00Z
"
    );
    let data = carried_data();
    let v = decisions(&doc_with(&[
        (CHAIN_PATH, &chain),
        ("shared/data.yaml", &data),
    ]))
    .unwrap();

    let p = &v.cites["psg_3b9f0c2e7a41"];
    assert_eq!(p.kind, "passage");
    assert_eq!(p.label, "IPA Effectiveness 2024");
    assert_eq!(p.uri.as_deref(), Some("https://ipa.example/1"));
    assert_eq!(
        p.quote.as_deref(),
        Some("Brands grow by reaching light buyers.")
    );
    let detail = p.detail.as_deref().unwrap();
    assert!(
        detail.contains("house knowledge") && detail.contains("retrieved 2026-09-20"),
        "{detail}"
    );

    let c = &v.cites["cap_1a2b3c4d5e6f"];
    assert_eq!(c.kind, "capture");
    assert_eq!(c.label, "Midweek sales fall");
    assert_eq!(c.quote.as_deref(), Some("sales fall midweek"));
    assert_eq!(
        c.detail.as_deref(),
        Some("Business problem · from your material · in Client brief")
    );

    // The research's material and contest value, from its frozen copy.
    assert_eq!(v.cites["mat_brief01"].kind, "material");
    assert_eq!(v.cites["mat_brief01"].label, "Client brief");
    assert_eq!(
        v.cites["f_b"].label,
        "brand/orchard-hill:product.abv@IE = 0.4% ABV"
    );

    let a = &v.cites[&format!("{UP}#campaign.in_market")];
    assert_eq!(a.kind, "address");
    assert_eq!(a.detail.as_deref(), Some("Retail only"));
}

#[test]
fn a_field_whose_writing_decision_cites_a_rejected_finding_is_flagged() {
    let draft = |extra: &str| {
        format!(
            "- id: d_draft
  kind: edit
  agent: draft_brief@1/drafter
  actor: process:middleware
  action: draft
  targets: ['{DOC}#insight']
  cites: [psg_3b9f0c2e7a41]
  rationale: Drafted.
  reasoning:
    decided: Drafted the insight.
    because:
    - point: frozen is growing
      cites: [fi_rej]
    only_option: one insight is drafted
    certainty: {{ level: medium, why: rests on a finding }}
    would_change_if: the finding is rejected
{extra}  timestamp: 2026-09-24T10:00:00Z
"
        )
    };
    let reject = format!(
        "- id: d_rej
  kind: verdict
  agent: human
  actor: human:u_a
  action: reject_finding
  polarity: bad
  targets: ['{DOC}#findings[fi_rej]']
  rationale: value not volume
  timestamp: 2026-09-24T11:00:00Z
"
    );
    let later = |id: &str, body: &str| {
        format!("- id: {id}\n  kind: edit\n{body}  rationale: Later.\n  timestamp: 2026-09-24T12:00:00Z\n")
    };
    let flagged = |newer: &str, extra: &str| {
        let chain = format!("decisions:\n{newer}{reject}{}", draft(extra));
        let data = carried_data();
        let v = decisions(&doc_with(&[
            (CHAIN_PATH, &chain),
            ("shared/data.yaml", &data),
            (members::FINDINGS_PATH, REJECTED),
        ]))
        .unwrap();
        // The brief's own fields; the frozen `in_market` citing it is a
        // carried item, set aside rather than redrafted.
        v.attention
            .into_iter()
            .filter(|a| a.code == "flagged_field" && !a.can_set_aside)
            .map(|a| (a.address.unwrap_or_default(), a.decision))
            .collect::<Vec<_>>()
    };
    let insight = format!("{DOC}#insight");

    // The drafter's decision is how the field stands, and it rests on the
    // finding a person rejected.
    assert_eq!(
        flagged("", ""),
        [(insight.clone(), Some("d_rej".to_string()))]
    );
    // A proposal does not change how the field stands.
    let propose = later(
        "d_prop",
        &format!(
            "  agent: draft_brief@1/drafter\n  action: propose\n  targets: ['{DOC}#insight']\n"
        ),
    );
    assert_eq!(flagged(&propose, "").len(), 1);
    // A redraft that no longer cites it answers it, as does a person's edit
    // of the field (a patch-data names only the key it wrote).
    let redraft = later(
        "d_regen",
        &format!("  agent: regenerate_field@1/drafter\n  action: regenerate\n  targets: ['{DOC}#insight']\n  cites: [psg_3b9f0c2e7a41]\n"),
    );
    assert!(flagged(&redraft, "").is_empty());
    let person = later(
        "d_person",
        "  agent: human\n  actor: human:u_a\n  action: patch-data\n  fields_changed: [insight]\n",
    );
    assert!(flagged(&person, "").is_empty());
    // A superseded draft is not how the field stands.
    assert!(flagged("", "  superseded_by: d_other\n").is_empty());
}

/// [`doc_with`], spun off from `UP` with its upstream: the manifest records
/// the hop (`lineage.carried`), as the SDK writes it.
fn spun_off(entries: &[(&str, &str)]) -> Document {
    spun_off_after(entries, None)
}

/// [`spun_off`], the parent's chain carried under this one's, its newest
/// decision `last` (`lineage.carried.last_decision`).
fn spun_off_after(entries: &[(&str, &str)], last: Option<&str>) -> Document {
    let plain = doc_with(entries);
    let clan = plain.clan();
    let mut manifest = clan.manifest().clone();
    manifest.lineage = Some(clan_sdk::Lineage {
        parent_id: UP.into(),
        parent_uri: format!("clan-store:{UP}"),
        parent_sha256: None,
        delta: "spun off".into(),
        parents: Vec::new(),
        merge: false,
        carried: Some(clan_sdk::Carried {
            document_id: UP.into(),
            data_sha256: "sha256:0".into(),
            facts_sha256: None,
            findings_sha256: None,
            sources_sha256: None,
            last_decision: last.map(String::from),
        }),
        attached: Vec::new(),
    });
    let mut b = ClanBuilder::new(manifest);
    for (path, bytes) in clan.read_all_entries().unwrap() {
        if path != clan_sdk::MANIFEST_PATH {
            b.add_entry(path, bytes);
        }
    }
    Document::from_bytes(DocId::new("t.clan"), b.build().unwrap()).unwrap()
}

#[test]
fn what_a_child_cannot_settle_is_set_aside_with_a_reason_and_leaves_the_list() {
    let base = format!(
        "- id: d_rej
  kind: verdict
  agent: human
  actor: human:u_a
  action: reject_finding
  polarity: bad
  targets: ['{DOC}#findings[fi_rej]']
  rationale: value not volume
  timestamp: 2026-09-24T11:00:00Z
- id: d_con
  kind: contest
  agent: research_lens@1
  action: open_contest
  targets: ['{UP}#selection.contested[ct_abv]']
  rationale: Two values.
  timestamp: 2026-09-24T10:00:00Z
"
    );
    let report = "generated_by: test
conflicts:
- key: campaign.objective
  winner: { value: a, agent: drafter }
  losers: [{ value: b, agent: judge }]
- key: decisions[d_x]
  winner: { value: good, agent: judge }
  losers: [{ value: bad, agent: drafter }]
  decision: d_x
unresolved: 2
";
    let data = carried_data();
    let merge = format!("upstream/{UP}/merge-report.yaml");
    let with = |newer: &str| {
        let chain = format!("decisions:\n{newer}{base}");
        decisions(&spun_off(&[
            (CHAIN_PATH, &chain),
            ("shared/data.yaml", &data),
            (members::FINDINGS_PATH, REJECTED),
            (&merge, report),
            ("agents/u.drafter.t/data.yaml", "{}"),
        ]))
        .unwrap()
    };
    let aside = |v: &DecisionsView| -> Vec<(&'static str, String, String)> {
        v.attention
            .iter()
            .filter(|a| a.can_set_aside)
            .map(|a| {
                (
                    a.code,
                    a.address.clone().unwrap_or_default(),
                    a.label.clone().unwrap_or_default(),
                )
            })
            .collect()
    };
    let objective = format!("{UP}#merge-report[campaign.objective]");
    let judged = format!("{UP}#merge-report[decisions[d_x]]");
    let branch = format!("{UP}#agents[u.drafter.t]");
    let in_market = format!("{UP}#campaign.in_market");

    // Each carried item nothing here can settle is offered, at its upstream
    // address; the carried contest, which `/resolve` settles, is not.
    let v = with("");
    assert_eq!(
        aside(&v),
        [
            (
                "open_contest",
                objective.clone(),
                "Merge conflict · campaign.objective".to_string()
            ),
            (
                "open_contest",
                judged.clone(),
                "Merge conflict · decisions[d_x]".to_string()
            ),
            (
                "unmerged_branch",
                branch.clone(),
                "Agent branch · u.drafter.t".to_string()
            ),
            (
                "flagged_field",
                in_market.clone(),
                "Campaign › In market".to_string()
            ),
        ]
    );
    let contest = v
        .attention
        .iter()
        .find(|a| a.decision.as_deref() == Some("d_con"))
        .unwrap();
    assert!(!contest.can_set_aside);
    assert_eq!(v.lock.blockers, 5);
    assert!(
        v.attention[2]
            .text
            .contains("sets it aside here with a reason"),
        "{}",
        v.attention[2].text
    );
    let flagged = v
        .attention
        .iter()
        .find(|a| a.code == "flagged_field")
        .unwrap();
    assert_eq!(flagged.finding.as_deref(), Some("fi_rej"));
    // The view says so; the host's own note of the finding stays in.
    let json = serde_json::to_value(flagged).unwrap();
    assert_eq!(json["can_set_aside"], true);
    assert!(json.get("finding").is_none());

    let set_aside = |id: &str, target: &str, cites: &str, extra: &str| {
        format!(
            "- id: {id}
  kind: verdict
  agent: human:u_a
  actor: human:u_a
  action: set_aside
  targets: ['{target}']
  cites: [{cites}]
  rationale: The parent settles it; this brief goes ahead.
{extra}  timestamp: 2026-09-25T10:00:00Z
"
        )
    };
    // Set aside, each leaves the list; the rest stay.
    let v = with(&set_aside("d_s1", &branch, &format!("'{branch}'"), ""));
    assert!(!aside(&v).iter().any(|(_, a, _)| a == &branch));
    assert_eq!(v.lock.blockers, 4);
    let all = [
        set_aside("d_s1", &branch, &format!("'{branch}'"), ""),
        set_aside("d_s2", &objective, &format!("'{objective}'"), ""),
        set_aside("d_s3", &judged, &format!("'{judged}', d_x"), ""),
        set_aside("d_s4", &in_market, &format!("'{in_market}', fi_rej"), ""),
    ]
    .concat();
    let v = with(&all);
    assert!(aside(&v).is_empty(), "{:?}", aside(&v));
    assert_eq!(
        codes(&v),
        [("open_contest", Some("d_con"))],
        "the carried contest is still open"
    );

    // A flagged field is set aside for the finding it cites: one naming
    // another finding does not clear it. A superseded set-aside is not one.
    let v = with(&set_aside(
        "d_s4",
        &in_market,
        &format!("'{in_market}', fi_other"),
        "",
    ));
    assert!(aside(&v).iter().any(|(_, a, _)| a == &in_market));
    let v = with(&set_aside(
        "d_s1",
        &branch,
        "",
        "  superseded_by: d_later\n",
    ));
    assert!(aside(&v).iter().any(|(_, a, _)| a == &branch));
    // A set-aside does not settle a contest: that is `/resolve`'s.
    let ct = format!("{UP}#selection.contested[ct_abv]");
    let v = with(&set_aside("d_s5", &ct, "", ""));
    assert!(codes(&v).contains(&("open_contest", Some("d_con"))));

    // Not spun off with its upstream: the branch is this document's own.
    let chain = format!("decisions:\n{base}");
    let own = decisions(&doc_with(&[
        (CHAIN_PATH, &chain),
        ("shared/data.yaml", &data),
        ("agents/u.drafter.t/data.yaml", "{}"),
    ]))
    .unwrap();
    let b = own
        .attention
        .iter()
        .find(|a| a.code == "unmerged_branch")
        .unwrap();
    assert!(!b.can_set_aside && b.address.is_none());
}

#[test]
fn a_verified_finding_on_a_fact_marked_wrong_blocks_until_a_person_settles_it() {
    let read = |p: &str| std::fs::read_to_string(format!("{EXAMPLE}/{p}")).unwrap();
    let mut data: serde_yaml::Value = serde_yaml::from_str(&read("shared/data.yaml")).unwrap();
    let excluded: serde_yaml::Value = serde_yaml::from_str(
        "[{fact_id: f_01JA0B6D6G, reason: the source is a press release, decision: d_01JRECONSID}]",
    )
    .unwrap();
    data["selection"]["excluded"] = excluded;
    let (chain, facts, findings) = (
        read("agent/decision-chain.yaml"),
        read("shared/facts.yaml"),
        read("shared/findings.yaml"),
    );
    let data = serde_yaml::to_string(&data).unwrap();
    let doc = doc_with(&[
        (CHAIN_PATH, &chain),
        ("shared/data.yaml", &data),
        (members::FACTS_PATH, &facts),
        (members::FINDINGS_PATH, &findings),
    ]);
    let v = decisions(&doc).unwrap();
    let on: Vec<_> = v
        .attention
        .iter()
        .filter(|a| a.code == "finding_on_excluded_fact")
        .collect();
    assert_eq!(on.len(), 1, "{:?}", codes(&v));
    assert!(on[0].blocks_lock && on[0].text.contains("f_01JA0B6D6G"));
    assert!(on[0].address.as_deref().unwrap().contains("#findings["));
    // The example with nothing excluded has none.
    assert!(!codes(&decisions(&example()).unwrap())
        .iter()
        .any(|c| c.0 == "finding_on_excluded_fact"));
}

#[test]
fn a_chat_message_or_a_fact_taken_out_is_never_flagged_for_citing_a_rejected_finding() {
    let read = |p: &str| std::fs::read_to_string(format!("{EXAMPLE}/{p}")).unwrap();
    // The newest decision posts a chat message, takes a fact out and names the
    // fact, citing the rejected fi_01JA0F5E (what it checked).
    let extra = format!(
        "decisions:\n  - id: d_01JRECONS01\n    kind: edit\n    agent: reconsider_fact@1.0\n    action: reconsider_fact\n    actor: process:middleware\n    rationale: took a fact out\n    timestamp: 2026-10-02T19:00:00Z\n    targets: [\"{DOC}#selection.excluded[f_01JA0B6D6G]\", \"{DOC}#facts[f_01JA0B6D6G]\", \"{DOC}#intake.messages[msg_01TEST]\"]\n    cites: [fi_01JA0F5E, f_01JA0B6D6G]\n"
    );
    let chain = read("agent/decision-chain.yaml").replacen("decisions:\n", &extra, 1);
    let doc = doc_with(&[
        (CHAIN_PATH, &chain),
        ("shared/data.yaml", &read("shared/data.yaml")),
        (members::FACTS_PATH, &read("shared/facts.yaml")),
        (members::FINDINGS_PATH, &read("shared/findings.yaml")),
    ]);
    let v = decisions(&doc).unwrap();
    let flagged: Vec<_> = v
        .attention
        .iter()
        .filter(|a| a.code == "flagged_field")
        .filter_map(|a| a.address.clone())
        .collect();
    assert!(
        flagged.iter().all(|a| !a.contains("intake.messages")
            && !a.contains("selection.excluded")
            && !a.contains("#facts[")),
        "{flagged:?}"
    );
    // The real part that cites it is still flagged.
    assert!(
        flagged.iter().any(|a| a.ends_with("#campaign.in_market")),
        "{flagged:?}"
    );
}

#[test]
fn a_projection_built_without_its_sources_is_served_with_them() {
    let read = |p: &str| std::fs::read_to_string(format!("{EXAMPLE}/{p}")).unwrap();
    let schema = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../app/templates/brief-maker/schema.json"
    ))
    .unwrap();
    let facts = read("shared/facts.yaml");
    let first_src = facts
        .lines()
        .find_map(|l| {
            l.split("src_").nth(1).map(|r| {
                format!(
                    "src_{}",
                    r.split(|c: char| !c.is_ascii_alphanumeric() && c != '_')
                        .next()
                        .unwrap()
                )
            })
        })
        .unwrap();
    let sources = format!(
        "sources:\n  - {{id: {first_src}, uri: 'https://www.cso.ie/x', publisher: CSO, title: A table, tier: primary, domain: cso.ie, licence: open}}\n"
    );
    // A brief's stored projection, built before its schema's `$ref` was followed: no sources.
    let data = "projection:\n  pins: {}\n  findings: {}\n";
    let doc = doc_with(&[
        ("agent/output-schema.json", &schema),
        ("shared/data.yaml", data),
        (members::FACTS_PATH, &facts),
        (members::SOURCES_PATH, &sources),
    ]);
    let served = crate::ops::read::data_json(&doc);
    let p = &served["projection"];
    assert!(p["sources"].get(&first_src).is_some(), "{p}");
    assert!(p["pins"].as_object().map_or(0, |o| o.len()) > 0);
    // nothing is written: the stored data is as it was
    assert_eq!(
        doc.clan().read_entry_string("shared/data.yaml").unwrap(),
        data
    );
}

// ── the source card (`/cite`, OS-layer contract §8.3) ──────────────────────

fn cards(doc: &Document, refs: &[&str]) -> BTreeMap<String, SourceCard> {
    let refs: Vec<String> = refs.iter().map(|r| r.to_string()).collect();
    source_cards(doc, &refs, |_| None).unwrap()
}

#[test]
fn a_card_is_the_decision_views_cite_with_the_latest_review() {
    let doc = example();
    let view = decisions(&doc).unwrap();
    let c = cards(
        &doc,
        &["fi_01JA0F5E", "fi_01JA0F1A", "fi_01JA0F2B", "f_NOPE"],
    );

    // The same resolver as the decision view: the same words.
    let rej = &c["fi_01JA0F5E"];
    assert_eq!(Some(&rej.cite), view.cites.get("fi_01JA0F5E"));
    assert_eq!(rej.reference, "fi_01JA0F5E");
    let r = rej.review.as_ref().unwrap();
    assert_eq!(r.verdict, "rejected");
    assert_eq!(r.decision.as_deref(), Some("d_01JA0D07REJ"));
    assert_eq!(rej.history.len(), 1);

    assert_eq!(
        c["fi_01JA0F1A"].review.as_ref().unwrap().verdict,
        "verified"
    );
    // Proposed: nobody has reviewed it.
    assert!(c["fi_01JA0F2B"].review.is_none());
    assert!(c["fi_01JA0F2B"].history.is_empty());

    // Not in the document: said so, never guessed.
    assert_eq!(c["f_NOPE"].cite.kind, "unknown");
    assert_eq!(c["f_NOPE"].origin, "document");

    // Nothing here is carried, and no pin says where it came from.
    assert!(c
        .values()
        .all(|c| c.from.is_none() && c.origin == "document"));

    // Serialised flat: the cite's fields beside ref, origin, review.
    let v = serde_json::to_value(rej).unwrap();
    assert_eq!(v["ref"], "fi_01JA0F5E");
    assert_eq!(v["kind"], "finding");
    assert_eq!(v["origin"], "document");
    assert_eq!(v["review"]["verdict"], "rejected");
}

#[test]
fn a_report_line_is_an_address_that_says_its_words_and_cites() {
    let doc = example();
    let id = doc.clan().document_id().to_string();
    let line = format!("{id}#report.summary[0]");
    let para = format!("{id}#report.sections[s_market].blocks[0]");
    let c = cards(&doc, &[&line, &para, &format!("{id}#report.summary[9]")]);
    let l = &c[&line];
    assert_eq!(l.cite.kind, "address");
    assert_eq!(
        l.cite.detail.as_deref(),
        Some("No/low value is growing about twice as fast in Ireland as in GB.")
    );
    assert_eq!(
        l.cite.cites,
        ["f_01JA0B4A1B", "f_01JA0B4A2C", "fi_01JA0F3C"]
    );
    // A section's paragraph, by the section's id and the block's place.
    assert_eq!(c[&para].cite.cites, ["f_01JA0B4A1B", "f_01JA0B4A2C"]);
    // Past the end: nothing to say, and no cites.
    let past = &c[&format!("{id}#report.summary[9]")];
    assert!(past.cite.detail.is_none() && past.cite.cites.is_empty());
}

#[test]
fn origin_is_what_the_record_says_or_what_its_kind_settles_never_a_guess() {
    let facts = r#"facts:
  - id: f_01BRAND1
    entity: brand/acme
    key: tone
    value: warm
    origin_kind: brand
  - id: f_01LAYER1
    entity: brand/acme
    key: awareness
    value: 0.4
    origin: fact://brand/acme/awareness@3
  - id: f_01ODD001
    entity: brand/acme
    key: odd
    value: 1
    origin_kind: rumour
  - id: f_01RVW001
    entity: brand/acme
    key: share
    value: 0.2
    review: { verdict: verified, by: "human:mary", at: "2026-11-01T10:00:00Z", decision: d_X }
"#;
    let data = r#"materials:
  mat_deck: { name: Client deck.pdf, kind: pdf }
  mat_ask: { name: prompt, kind: prompt, text: "Make it warm" }
capture:
  items:
    cap_1: { material_id: mat_deck, key: audience, value: "Young parents", status: fact, quote: "young parents" }
    cap_2: { material_id: mat_ask, key: tone, value: "Warm", status: fact }
passages:
  psg_1: { citation: "Binet & Field, 2013", text: "Long and short", scope: house }
"#;
    let doc = doc_with(&[(members::FACTS_PATH, facts), ("shared/data.yaml", data)]);
    let c = cards(
        &doc,
        &[
            "f_01BRAND1",
            "f_01LAYER1",
            "f_01ODD001",
            "f_01RVW001",
            "mat_deck",
            "mat_ask",
            "cap_1",
            "cap_2",
            "psg_1",
            "human:mary",
        ],
    );
    let o = |r: &str| c[r].origin;
    assert_eq!(o("f_01BRAND1"), "brand");
    // A pin's `origin` is the layer row's address, not this marker.
    assert_eq!(o("f_01LAYER1"), "document");
    assert_eq!(o("f_01ODD001"), "document");
    assert_eq!(o("mat_deck"), "client");
    assert_eq!(o("mat_ask"), "person");
    assert_eq!(o("cap_1"), "client");
    assert_eq!(o("cap_2"), "person");
    assert_eq!(o("psg_1"), "layer");
    assert_eq!(o("human:mary"), "person");
    assert_eq!(c["cap_1"].cite.kind, "capture");

    // No review in the chain: the pin's own record of one.
    let r = c["f_01RVW001"].review.as_ref().unwrap();
    assert_eq!((r.verdict, r.by.as_str()), ("verified", "mary"));
    assert_eq!(r.at.as_deref(), Some("2026-11-01T10:00:00Z"));
}

#[test]
fn a_fact_key_reads_without_its_uniqueness_hash() {
    let f = |key: &str| super::fact_label(&serde_json::json!({"key": key, "market": "IE"}));
    assert_eq!(
        f("consumer.trend.18_24s_more_likely_to_moderate_t_72b215"),
        "18 24s more likely to moderate t · IE"
    );
    assert_eq!(
        f("rhythm.key_moment_dry_january_cd35c8"),
        "Key moment dry january · IE"
    );
    // a word is never taken for a hash
    assert_eq!(f("category.sales_decade"), "Sales decade · IE");
    assert_eq!(f("category.share_2024"), "Share 2024 · IE");
}

// N4: a research spun off a brief carries the brief's chain. A call the brief
// settled stays settled (its edit's bare path is the brief's, not the
// research's), and a call on a part the research does not have is not a need
// here at all.
#[test]
fn a_childs_carried_needs_are_its_own_fields_and_never_what_the_parent_settled() {
    let chain = format!(
        "decisions:
- id: d_mine
  kind: edit
  agent: human
  actor: human:u_a
  action: edit tone
  fields_changed: [notes]
  rationale: notes
  timestamp: 2026-11-09T03:00:00Z
- id: d_edit_aud
  kind: edit
  agent: human
  actor: human:u_a
  action: edit audience
  fields_changed: [audience]
  rationale: Changed the audience
  timestamp: 2026-11-09T02:28:00Z
- id: d_bad_aud
  kind: verdict
  agent: draft_brief@1.0/judge
  actor: process:middleware
  action: judge
  polarity: bad
  targets: ['{UP}#audience']
  rationale: Too long.
  timestamp: 2026-11-09T02:20:00Z
- id: d_bad_mand
  kind: verdict
  agent: draft_brief@1.0/judge
  actor: process:middleware
  action: judge
  polarity: bad
  targets: ['{UP}#mandatories']
  rationale: The descriptor is wrong.
  timestamp: 2026-11-09T02:19:00Z
- id: d_bad_tone
  kind: verdict
  agent: draft_brief@1.0/judge
  actor: process:middleware
  action: judge
  polarity: bad
  targets: ['{UP}#tone']
  rationale: Off brand.
  timestamp: 2026-11-09T02:18:00Z
"
    );
    let data = format!(
        "audience: Shoppers
tone: Warm
notes: n
upstream:
  {UP}:
    audience: Urban drinkers
    mandatories: ABV 0.5%
    tone: Dry
"
    );
    let doc = spun_off_after(
        &[(CHAIN_PATH, &chain), ("shared/data.yaml", &data)],
        Some("d_edit_aud"),
    );
    let v = decisions(&doc).unwrap();
    let bad: Vec<_> = v
        .attention
        .iter()
        .filter(|a| a.code == "bad_verdict")
        .map(|a| a.decision.as_deref())
        .collect();
    assert_eq!(
        bad,
        [Some("d_bad_tone")],
        "the settled audience and the mandatories the child lacks are not needs: {:?}",
        v.attention
    );
}

// B4: a link's address is `<doc>#upstream.<id>`; it reads by the linked
// document's name, never as "Upstream › 9dcfb8d6 09a8…".
#[test]
fn a_linked_document_reads_by_its_name_never_its_id() {
    let chain = format!(
        "decisions:
- id: d_attach
  kind: edit
  agent: human
  actor: human:u_a
  action: attach
  targets: ['{DOC}#upstream.{UP}']
  rationale: Took it at v1.
  timestamp: 2026-11-09T02:00:00Z
"
    );
    let data = format!("upstream:\n  {UP}:\n    project_name: Ferryman Light launch\n");
    let doc = doc_with(&[(CHAIN_PATH, &chain), ("shared/data.yaml", &data)]);
    let v = decisions(&doc).unwrap();
    assert_eq!(
        v.decisions[0].targets[0].label,
        "Linked · “Ferryman Light launch”"
    );
    assert!(!v.decisions[0].targets[0].label.contains(UP));
}

/// UAT round 4 (2026-11-12): the desk read "Asks · ask_01M77D6TJWPA7S001". A keyed entry is
/// named by what it says (its topic, name, title, question…); its id only when it says nothing.
#[test]
fn a_keyed_entry_is_named_by_what_it_says_not_its_id() {
    let data = "asks:
  ask_01M77D6TJWPA7S001: { topic: Oatly ASAI ruling timing, question: When was the ruling? }
  ask_02: { status: answered }
intake:
  messages:
    msg_01M77J3VPZQL64002: { role: user, text: Win back lapsed buyers in Dublin and Cork this spring }
";
    let chain = "decisions:
- id: d_1
  kind: edit
  agent: ask_research@1
  actor: process:middleware
  handler: ask_research@1
  action: ask_research
  targets: ['7c1e9a42-5b3d-4f8e-9a6c-2d1f0e8b4a17#asks[ask_01M77D6TJWPA7S001]', '7c1e9a42-5b3d-4f8e-9a6c-2d1f0e8b4a17#asks[ask_02]', '7c1e9a42-5b3d-4f8e-9a6c-2d1f0e8b4a17#intake.messages[msg_01M77J3VPZQL64002]']
  rationale: Answered.
  timestamp: 2026-11-12T08:00:00Z
";
    let v = decisions(&doc_with(&[
        ("shared/data.yaml", data),
        (CHAIN_PATH, chain),
    ]))
    .unwrap();
    let labels: Vec<&str> = v.decisions[0]
        .targets
        .iter()
        .map(|t| t.label.as_str())
        .collect();
    assert_eq!(
        labels[..2],
        ["Asks · Oatly ASAI ruling timing", "Asks · ask_02"]
    );
    // A message is named by its words (round 4: "Intake › Messages · msg_01M77J3VPZQL64002").
    assert!(
        labels[2].ends_with("Messages · Win back lapsed buyers in Dublin and Cork this spring"),
        "{}",
        labels[2]
    );
}

#[test]
fn approvals_count_only_approve_decisions_on_this_document() {
    let chain = format!(
        "decisions:
- id: d_up_lock
  kind: approve
  agent: human
  actor: human:u_a
  action: lock
  targets: ['{UP}']
  rationale: Accepted upstream.
  timestamp: 2026-09-24T12:00:00Z
- id: d_lock2
  kind: approve
  agent: human
  actor: human:u_a
  action: lock
  targets: ['{DOC}#']
  rationale: Locked again.
  timestamp: 2026-09-24T11:30:00Z
- id: d_lock1
  kind: approve
  agent: human
  actor: human:u_a
  action: lock
  targets: ['{DOC}#']
  rationale: Locked.
  timestamp: 2026-09-24T11:00:00Z
- id: d_con
  kind: contest
  agent: research_lens@1
  action: open_contest
  targets: ['{DOC}#']
  rationale: Not an approval.
  timestamp: 2026-09-24T10:00:00Z
"
    );
    let data = carried_data();
    let doc = doc_with(&[(CHAIN_PATH, &chain), ("shared/data.yaml", &data)]);
    assert_eq!(decisions(&doc).unwrap().approvals(), 2);
    let none = doc_with(&[]);
    assert_eq!(decisions(&none).unwrap().approvals(), 0);
}

/// A brief whose agents' decisions are `chain` (newest first) and whose data is `data`.
fn drafted(chain: &str, data: &str) -> DecisionsView {
    let schema = r#"{"type":"object","x-clan-drafted":{"task":"draft_brief","parts":["client","insight","objectives.commercial"]}}"#;
    decisions(&doc_with(&[
        (CHAIN_PATH, &format!("decisions:\n{chain}")),
        ("shared/data.yaml", data),
        (SCHEMA_PATH, schema),
    ]))
    .unwrap()
}

fn step(id: &str, agent: &str, action: &str, target: &str, more: &str) -> String {
    format!(
        "- {{id: {id}, kind: edit, agent: {agent}, action: {action}, rationale: r, timestamp: '2026-12-21T10:00:00Z', targets: ['{DOC}#{target}']{more}}}\n"
    )
}

#[test]
fn a_draft_that_was_cut_short_cannot_lock_and_says_how_much_is_empty() {
    let captured = step("d_1", "draft_brief@1.0/extract", "capture", "client", "");
    let v = drafted(
        &captured,
        "client: Zestcrate\nobjectives: {commercial: ' '}\n",
    );
    let a: Vec<_> = v
        .attention
        .iter()
        .filter(|a| a.code == UNFINISHED_DRAFT)
        .collect();
    assert_eq!(a.len(), 1, "one item for the document, not one per part");
    assert_eq!(
        a[0].text,
        "2 parts are still empty: the agents stopped before they finished."
    );
    assert!(a[0].blocks_lock && a[0].address.is_none());
    assert!(!v.lock.can_lock);
    // The listing cannot tell it from a draft still being written, so it does not call a person.
    assert_eq!(crate::library::recent_state_of(&v).unwrap().needs_you, 0);

    // Once the rest is written, by hand or by the agents, nothing holds it.
    let v = drafted(
        &captured,
        "client: Zestcrate\ninsight: i\nobjectives: {commercial: c}\n",
    );
    assert!(v.lock.can_lock, "{:?}", v.attention);
}

#[test]
fn only_an_unfinished_draft_is_held_for_its_empty_parts() {
    let captured = step("d_1", "draft_brief@1.0/extract", "capture", "client", "");
    let review =
        |more: &str| step("d_2", "draft_brief@1.0/judge", "review", "review", more) + &captured;
    let half = "client: Zestcrate\nobjectives: {commercial: c}\n";
    // A run that reached its review wrote what it was going to write (a brief from before a part existed).
    assert!(drafted(&review(""), half).lock.can_lock);
    // Unless the review says parts are still empty (the service failed part way).
    assert!(!drafted(&review(", incomplete: true"), half).lock.can_lock);
    // The run that finishes it answers that.
    let finished = step("d_3", "draft_brief@1.0/judge", "review", "review", "")
        + &review(", incomplete: true");
    assert!(drafted(&finished, half).lock.can_lock);
    // A brief written by hand, or with one part redrafted, never had a draft to finish.
    let by_hand = step("d_1", "human", "edit", "client", "");
    assert!(drafted(&by_hand, half).lock.can_lock);
    let redrafted = step("d_1", "regenerate_field@1.0/drafter", "draft", "client", "");
    assert!(drafted(&redrafted, half).lock.can_lock);
    // A part a person emptied is theirs.
    let emptied = step("d_4", "human", "edit", "insight", "") + &captured;
    assert!(drafted(&emptied, half).lock.can_lock);
}

#[test]
fn a_locked_document_is_never_reopened_for_an_old_unfinished_draft() {
    let locked = format!(
        "- {{id: d_9, kind: approve, agent: human, actor: 'human:tia', action: lock, rationale: r, timestamp: '2026-12-21T11:00:00Z', targets: ['{DOC}']}}\n"
    ) + &step("d_1", "draft_brief@1.0/extract", "capture", "client", "");
    let v = drafted(&locked, "client: Zestcrate\n");
    assert!(v.lock.locked);
    assert!(v.attention.iter().all(|a| a.code != UNFINISHED_DRAFT));
}
