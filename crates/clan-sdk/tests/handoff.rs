// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `shared/handoff.yaml` (person handoff, the floor; 04-handoff-design.md §1):
//! a write registers it with role `handoff` and pins its `lease` decision, the
//! file stays valid, a later pack keeps it, and neither a spin-off (either
//! carry) nor a template takes it along (HO-B3, HO4: "the copies have no
//! shared/handoff.yaml").

use clan_sdk::handoff::{
    self, action, AssigneeState, Handoff, HandoffState, HANDOFF_PATH, HANDOFF_ROLE,
};
use clan_sdk::{
    create, make_template, patch_data, spinoff, validate, AppInfo, ClanFile, CreateOptions,
    DecisionChain, MakeTemplateOptions, SpinoffOptions, SpinoffSpec,
};
use serde_json::json;

const CHAIN: &str = "agent/decision-chain.yaml";
const SAM: &str = "human:sam@wk";
const KEITH: &str = "human:keith@wk";

fn open(bytes: Vec<u8>) -> ClanFile {
    ClanFile::from_bytes(bytes).unwrap()
}

fn doc(title: &str) -> ClanFile {
    open(
        create(CreateOptions {
            title: title.into(),
            brief: format!("{title}, for the handoff tests"),
            document_type: None,
            no_render: false,
            schema: None,
        })
        .unwrap(),
    )
}

fn app(name: &str, app_id: &str, spinoff: Option<SpinoffSpec>) -> AppInfo {
    AppInfo {
        home: None,
        name: name.into(),
        app_id: app_id.into(),
        version: "0.1.0".into(),
        icon: None,
        entry: "human/index.html".into(),
        schema: Some("agent/output-schema.json".into()),
        prompt_templates: vec![],
        data_seed: None,
        spinoff,
        attach: None,
    }
}

fn template(spec: SpinoffSpec) -> ClanFile {
    open(
        make_template(
            &doc("Deck Maker"),
            app("Deck Maker", "ie.napkin.deck-test", Some(spec)),
            MakeTemplateOptions::default(),
        )
        .unwrap(),
    )
}

fn chain(clan: &ClanFile) -> DecisionChain {
    DecisionChain::from_yaml(&clan.read_entry(CHAIN).unwrap()).unwrap()
}

/// `clan` assigned by sam to keith: the entry and one pinned `lease assign`.
fn assigned(clan: &ClanFile) -> ClanFile {
    let id = clan.document_id().to_string();
    let to = vec![KEITH.to_string()];
    let mut d = handoff::lease_decision(
        action::ASSIGN,
        "Brief is ready.",
        "2026-12-07T10:00:00Z",
        &id,
        &to,
    );
    d.actor = Some(SAM.into());
    let entry = Handoff::assign(
        None,
        SAM,
        "2026-12-07T10:00:00Z",
        Some("Brief is ready; deck for Friday."),
        &to,
        d.id.as_deref().unwrap(),
    )
    .unwrap();
    open(handoff::write(clan, &entry, vec![d], action::ASSIGN).unwrap())
}

#[test]
fn an_assign_writes_the_entry_registered_and_one_pinned_lease_and_stays_valid() {
    let before = doc("Lúnasa brief");
    let after = assigned(&before);

    let entry = handoff::read(&after).unwrap().expect("the entry");
    assert_eq!(entry.state, HandoffState::Assigned);
    assert_eq!(entry.enforce, "none");
    assert_eq!(entry.by, SAM);
    assert_eq!(entry.assignees[0].who, KEITH);
    assert_eq!(entry.assignees[0].state, AssigneeState::Pending);

    let reg = after
        .manifest()
        .file_by_path(HANDOFF_PATH)
        .expect("registered in the manifest");
    assert_eq!(reg.role, HANDOFF_ROLE);
    assert!(reg.sha256.is_some(), "its hash is checked");

    let top = &chain(&after).decisions[0];
    assert_eq!(top.kind.as_deref(), Some("lease"));
    assert_eq!(top.action, "assign");
    assert!(top.pinned);
    assert_eq!(top.actor.as_deref(), Some(SAM));
    assert_eq!(entry.decision.as_deref(), top.id.as_deref());

    let report = validate(&after);
    assert!(report.structural.is_empty(), "{:?}", report.structural);
    assert!(report.integrity.is_empty(), "{:?}", report.integrity);
    assert!(report.content.is_empty(), "{:?}", report.content);

    // not work in the document: the recent list does not move
    assert_eq!(after.manifest().updated_at, before.manifest().updated_at);
    assert_ne!(after.manifest().id, before.manifest().id, "a new revision");
    assert!(handoff::is_handoff_revision(&after));
    assert!(!handoff::is_handoff_revision(&before));
}

#[test]
fn a_later_pack_keeps_the_entry_byte_for_byte() {
    let a = assigned(&doc("Kept"));
    let raw = a.read_entry(HANDOFF_PATH).unwrap();
    let b = open(patch_data(&a, &json!({ "title": "changed" }), None).unwrap());
    assert_eq!(b.read_entry(HANDOFF_PATH).unwrap(), raw);
    assert!(b.manifest().file_by_path(HANDOFF_PATH).is_some());
    assert!(validate(&b).integrity.is_empty());
    assert!(
        !handoff::is_handoff_revision(&b),
        "a data write is not handoff-only"
    );
}

#[test]
fn a_spin_off_leaves_the_entry_behind_with_either_carry() {
    let source = assigned(&doc("Source brief"));
    for spec in [
        SpinoffSpec::default(),
        SpinoffSpec {
            upstream: true,
            ..Default::default()
        },
    ] {
        let child =
            open(spinoff(&template(spec.clone()), &source, SpinoffOptions::default()).unwrap());
        assert!(!child.has_entry(HANDOFF_PATH), "upstream={}", spec.upstream);
        assert!(child.manifest().file_by_path(HANDOFF_PATH).is_none());
        assert!(validate(&child).structural.is_empty());
    }
}

#[test]
fn a_template_made_from_an_assigned_document_is_not_assigned() {
    let source = assigned(&doc("Made into an app"));
    let tpl = open(
        make_template(
            &source,
            app("An app", "ie.napkin.from-doc", None),
            MakeTemplateOptions::default(),
        )
        .unwrap(),
    );
    assert!(!tpl.has_entry(HANDOFF_PATH));
    assert!(tpl.manifest().file_by_path(HANDOFF_PATH).is_none());
}

#[test]
fn opened_is_not_pinned_and_complete_lands_in_the_same_change_as_the_last_copy() {
    let a = assigned(&doc("Two steps"));
    let id = a.document_id().to_string();
    let mut entry = handoff::read(&a).unwrap().unwrap();

    assert!(entry.mark_opened(KEITH, "t1"));
    let mut opened = handoff::lease_decision(action::OPENED, "Opened.", "t1", &id, &entry.to());
    opened.actor = Some(KEITH.into());
    let b = open(handoff::write(&a, &entry, vec![opened], action::OPENED).unwrap());
    assert!(!chain(&b).decisions[0].pinned);

    assert!(entry.note_copy(KEITH, "doc-copy", "t2"));
    assert!(entry.all_finished());
    let copy = handoff::lease_decision(action::COPY_MADE, "Copy made.", "t2", &id, &entry.to());
    let complete = handoff::lease_decision(
        action::COMPLETE,
        "Every assignee finished.",
        "t2",
        &id,
        &entry.to(),
    );
    entry.complete(KEITH, "t2", complete.id.as_deref().unwrap());
    let c = open(handoff::write(&b, &entry, vec![copy, complete], action::COMPLETE).unwrap());
    let decisions = chain(&c).decisions;
    assert_eq!(decisions[0].action, "complete", "the newest");
    assert!(decisions[0].pinned);
    assert_eq!(decisions[1].action, "copy_made");
    assert_eq!(
        handoff::read(&c).unwrap().unwrap().state,
        HandoffState::Completed
    );
}
