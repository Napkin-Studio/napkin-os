// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Person handoff, the floor (04-handoff-design.md §2, the HO cases of
//! 02-test-plan.md), against an in-memory store that checks versions as the
//! server's does: assign, opened once per assignee, several assignees and the
//! automatic completion in the same change as the last copy, Done, a
//! non-assignee's copy, anyone reassigning or recalling, two at once, the
//! edge people, no enforcement, and the listing (summary, `last_editor`,
//! `updated_at`).

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use clan_sdk::handoff::{AssigneeState, HandoffState, HANDOFF_PATH};
use clan_sdk::{
    create, make_template, AppInfo, ClanFile, CreateOptions, DecisionChain, MakeTemplateOptions,
    SpinoffSpec,
};
use napkin_host::library::spinoff_document_as;
use napkin_host::{
    create_instance, install_app, scan_library, Actor, Base, Change, Ctx, DocId, HostError,
    HostResult, Library, LibraryCache, LibraryFilter, LibraryItem, PartStore, Scope, Session,
    Version,
};

/// A store that refuses a write based on a version it no longer holds (409),
/// as `napkin-web`'s does, and counts the writes per document.
#[derive(Default)]
struct MemStore {
    files: Mutex<HashMap<String, Vec<u8>>>,
    writes: Mutex<HashMap<String, usize>>,
}

impl PartStore for MemStore {
    fn read(&self, id: &DocId) -> HostResult<Vec<u8>> {
        self.files
            .lock()
            .unwrap()
            .get(id.as_str())
            .cloned()
            .ok_or_else(|| HostError::not_found(format!("no such document: {id}")))
    }
    fn exists(&self, id: &DocId) -> bool {
        self.files.lock().unwrap().contains_key(id.as_str())
    }
    fn apply(&self, change: &Change) -> HostResult<Version> {
        let mut files = self.files.lock().unwrap();
        let current = files
            .get(change.doc.as_str())
            .map(|b| Version::of_archive(b));
        match (&change.base, &current) {
            (Base::Absent, Some(v)) => {
                return Err(HostError::conflict_with_latest("exists", v.as_str()))
            }
            (Base::At(want), Some(v)) if want != v => {
                return Err(HostError::conflict_with_latest(
                    "saved from somewhere else",
                    v.as_str(),
                ))
            }
            _ => {}
        }
        files.insert(change.doc.to_string(), change.bytes.clone());
        *self
            .writes
            .lock()
            .unwrap()
            .entry(change.doc.to_string())
            .or_default() += 1;
        Ok(change.archive_version())
    }
}

impl Library for MemStore {
    fn app_candidates(&self) -> Vec<DocId> {
        self.keys("apps/")
    }
    fn app_template(&self, app_id: &str) -> DocId {
        DocId::new(format!("apps/{app_id}/app.clan"))
    }
    fn documents(&self) -> Vec<DocId> {
        self.keys("docs/")
    }
    fn new_document(&self, app_id: &str, id_short: &str) -> HostResult<DocId> {
        Ok(DocId::new(format!("docs/{app_id}-{id_short}.clan")))
    }
    fn home(&self, version_tag: &str) -> HostResult<DocId> {
        Ok(DocId::new(format!("home-{version_tag}.clan")))
    }
    fn fork_branch(&self, parent: &DocId, agent: &str) -> DocId {
        DocId::new(format!("{parent}.{agent}.clan"))
    }
}

impl MemStore {
    fn keys(&self, prefix: &str) -> Vec<DocId> {
        let mut v: Vec<DocId> = self
            .files
            .lock()
            .unwrap()
            .keys()
            .filter(|k| k.starts_with(prefix))
            .map(DocId::new)
            .collect();
        v.sort();
        v
    }

    fn writes(&self, doc: &DocId) -> usize {
        self.writes
            .lock()
            .unwrap()
            .get(doc.as_str())
            .copied()
            .unwrap_or(0)
    }

    fn clan(&self, doc: &DocId) -> ClanFile {
        ClanFile::from_bytes(self.read(doc).unwrap()).unwrap()
    }
}

const BRIEF: &str = "ie.napkin.brief";
const DECK: &str = "ie.napkin.deck-maker";
const SAM: &str = "human:sam@wk";
const KEITH: &str = "human:keith@wk";
const AOIFE: &str = "human:aoife@wk";

fn template(app_id: &str, name: &str, spinoff: Option<SpinoffSpec>) -> Vec<u8> {
    let base = ClanFile::from_bytes(
        create(CreateOptions {
            title: name.into(),
            brief: "fixture".into(),
            document_type: None,
            no_render: false,
            schema: None,
        })
        .unwrap(),
    )
    .unwrap();
    make_template(
        &base,
        AppInfo {
            home: None,
            name: name.into(),
            app_id: app_id.into(),
            version: "1.0.0".into(),
            icon: None,
            entry: "human/index.html".into(),
            schema: None,
            prompt_templates: vec![],
            data_seed: None,
            spinoff,
            attach: None,
        },
        MakeTemplateOptions::default(),
    )
    .unwrap()
}

fn as_person(who: &str) -> Ctx {
    Ctx::new(Actor::parse(who).unwrap()).with_scope(Scope {
        org: Some("wk".into()),
        brand: None,
    })
}

struct World {
    store: Arc<MemStore>,
    brief: DocId,
}

impl World {
    fn new() -> Self {
        let store = Arc::new(MemStore::default());
        install_app(&*store, template(BRIEF, "Brief Maker", None)).unwrap();
        install_app(
            &*store,
            template(
                DECK,
                "Deck Maker",
                Some(SpinoffSpec {
                    accepts: vec![BRIEF.into()],
                    upstream: true,
                    ..Default::default()
                }),
            ),
        )
        .unwrap();
        let brief = create_instance(&*store, BRIEF, Some("Lúnasa brief".into())).unwrap();
        let w = Self { store, brief };
        // sam worked in it: a person's edit, under the agency's scope. A title
        // change records no decision, so sam also writes a field with one:
        // that is what makes him the listing's last editor.
        w.session()
            .set_title_as(&as_person(SAM), "Lúnasa brief (draft)")
            .unwrap();
        w.session()
            .patch_data_as(
                &as_person(SAM),
                r#"{"patch":{"insight":"Harvest is a Friday thing"},"agent":"human","action":"edit insight","rationale":"first draft"}"#,
            )
            .unwrap();
        w
    }

    /// A fresh session on the brief, as a server opens one per request.
    fn session(&self) -> Session {
        let s = Session::new(self.store.clone());
        s.open(self.brief.clone()).unwrap();
        s
    }

    fn entry(&self) -> clan_sdk::handoff::Handoff {
        clan_sdk::handoff::read(&self.store.clan(&self.brief))
            .unwrap()
            .expect("an entry")
    }

    fn chain(&self) -> DecisionChain {
        DecisionChain::from_yaml(
            &self
                .store
                .clan(&self.brief)
                .read_entry("agent/decision-chain.yaml")
                .unwrap(),
        )
        .unwrap()
    }

    fn leases(&self, step: &str) -> Vec<clan_sdk::Decision> {
        self.chain()
            .decisions
            .into_iter()
            .filter(|d| d.kind.as_deref() == Some("lease") && d.action == step)
            .collect()
    }

    fn item(&self) -> LibraryItem {
        scan_library(
            &*self.store,
            &LibraryCache::new(),
            &LibraryFilter::default(),
        )
        .items
        .into_iter()
        .find(|i| i.path == self.brief.as_str())
        .expect("the brief is listed")
    }

    fn assign(&self, by: &str, to: &[&str]) {
        let to: Vec<String> = to.iter().map(|s| s.to_string()).collect();
        self.session()
            .handoff_assign_as(
                &as_person(by),
                &to,
                Some("Brief is ready; deck for Friday."),
            )
            .unwrap();
    }

    fn spin_off(&self, by: &str) -> DocId {
        spinoff_document_as(&*self.store, &as_person(by), &self.brief, DECK, None, None).unwrap()
    }
}

fn who(p: &[&str]) -> Vec<String> {
    p.iter().map(|s| s.to_string()).collect()
}

// HO1
#[test]
fn an_assign_records_the_entry_and_a_pinned_lease_and_nobody_is_blocked() {
    let w = World::new();
    w.assign(SAM, &[KEITH]);

    let e = w.entry();
    assert_eq!(e.state, HandoffState::Assigned);
    assert_eq!(e.enforce, "none");
    assert_eq!(e.by, SAM, "by is the host's ctx.actor");
    assert_eq!(e.assignees[0].who, KEITH);
    assert_eq!(e.assignees[0].state, AssigneeState::Pending);
    assert_eq!(e.note.as_deref(), Some("Brief is ready; deck for Friday."));

    let assign = w.leases("assign");
    assert_eq!(assign.len(), 1);
    assert!(assign[0].pinned);
    assert_eq!(assign[0].actor.as_deref(), Some(SAM));
    assert!(assign[0].extra.contains_key("at_version"));
    assert!(
        !assign[0].rationale.contains("Friday"),
        "the note stays in the entry: the chain travels into copies"
    );
    assert_eq!(e.decision, assign[0].id);

    // no enforcement: aoife (neither sender nor assignee) still edits
    w.session()
        .set_title_as(&as_person(AOIFE), "Lúnasa brief v2")
        .expect("an assigned document is not read-only");
}

#[test]
fn an_assigned_document_is_reassigned_not_assigned_again() {
    let w = World::new();
    w.assign(SAM, &[KEITH]);
    let err = w
        .session()
        .handoff_assign_as(&as_person(AOIFE), &who(&[AOIFE]), None)
        .unwrap_err();
    assert_eq!(err.status, 409, "{}", err.message);
}

// HO3
#[test]
fn opened_is_written_once_for_each_assignee_and_never_for_anyone_else() {
    let w = World::new();
    w.assign(SAM, &[KEITH]);
    let before = w.item();

    // two tabs at once, on the one shared session
    let s = Arc::new(w.session());
    let tabs: Vec<_> = (0..2)
        .map(|_| {
            let s = s.clone();
            std::thread::spawn(move || s.handoff_opened_as(&as_person(KEITH)).unwrap().noop)
        })
        .collect();
    let noops: Vec<bool> = tabs.into_iter().map(|t| t.join().unwrap()).collect();
    assert_eq!(noops.iter().filter(|n| !**n).count(), 1, "one tab wrote it");

    // later, and someone who is not an assignee
    assert!(
        w.session()
            .handoff_opened_as(&as_person(KEITH))
            .unwrap()
            .noop
    );
    assert!(
        w.session()
            .handoff_opened_as(&as_person(AOIFE))
            .unwrap()
            .noop
    );
    assert!(w.session().handoff_opened_as(&as_person(SAM)).unwrap().noop);

    let opened = w.leases("opened");
    assert_eq!(opened.len(), 1, "exactly one opened decision");
    assert_eq!(opened[0].actor.as_deref(), Some(KEITH));
    assert!(!opened[0].pinned, "opened is not pinned");
    assert_eq!(w.entry().assignees[0].state, AssigneeState::Opened);

    let after = w.item();
    assert_eq!(
        after.last_editor, before.last_editor,
        "a lease is not an edit"
    );
    assert_eq!(after.last_editor.as_deref(), Some("sam@wk"));
    assert_eq!(
        after.updated_at, before.updated_at,
        "pick up does not reorder"
    );
}

#[test]
fn the_listing_carries_the_summary_with_ids_only() {
    let w = World::new();
    assert!(w.item().handoff.is_none(), "never assigned: no handoff");
    w.assign(SAM, &[KEITH, AOIFE]);
    let h = w.item().handoff.expect("a summary");
    assert_eq!(h.state, "assigned");
    assert_eq!(h.to, who(&[KEITH, AOIFE]));
    assert_eq!(h.by, SAM);
    let text = serde_json::to_string(&h).unwrap();
    assert!(!text.contains("Friday"), "no note in the listing: {text}");
}

// HO4
#[test]
fn the_last_assignees_copy_completes_the_handoff_in_the_same_change() {
    let w = World::new();
    w.assign(SAM, &[KEITH, AOIFE]);

    let keiths = w.spin_off(KEITH);
    let e = w.entry();
    assert_eq!(e.state, HandoffState::Assigned);
    assert_eq!(e.assignees[0].state, AssigneeState::CopyMade);
    assert_eq!(e.assignees[0].copies[0].doc, keiths.as_str());
    let copy = w.store.clan(&keiths);
    assert!(!copy.has_entry(HANDOFF_PATH), "the copy has no handoff");
    assert!(copy.manifest().file_by_path(HANDOFF_PATH).is_none());

    let writes = w.store.writes(&w.brief);
    let aoifes = w.spin_off(AOIFE);
    assert_eq!(
        w.store.writes(&w.brief),
        writes + 1,
        "the copy, its lease and the completion are ONE change to the source"
    );
    let e = w.entry();
    assert_eq!(e.state, HandoffState::Completed);
    assert_eq!(e.by, AOIFE, "the person whose step finished it");
    assert_eq!(e.assignees[1].copies[0].doc, aoifes.as_str());
    let top = &w.chain().decisions;
    assert_eq!(top[0].action, "complete");
    assert!(top[0].pinned);
    assert_eq!(top[0].actor.as_deref(), Some(AOIFE));
    assert_eq!(top[1].action, "copy_made");
    assert!(!w.store.clan(&aoifes).has_entry(HANDOFF_PATH));
}

#[test]
fn done_without_a_copy_counts_and_a_non_assignees_copy_does_not() {
    let w = World::new();
    w.assign(SAM, &[KEITH, AOIFE]);
    w.session()
        .handoff_done_as(&as_person(KEITH), None)
        .unwrap();
    assert_eq!(w.leases("done").len(), 1);
    assert!(w.leases("done")[0].pinned);

    w.spin_off(SAM);
    let e = w.entry();
    assert_eq!(e.state, HandoffState::Assigned, "sam's copy does not count");
    assert_eq!(e.also_copied[0].who.as_deref(), Some(SAM));

    w.spin_off(AOIFE);
    assert_eq!(w.entry().state, HandoffState::Completed);
}

#[test]
fn a_spin_off_of_a_document_never_assigned_writes_nothing_to_it() {
    let w = World::new();
    let writes = w.store.writes(&w.brief);
    let before = w.store.read(&w.brief).unwrap();
    w.spin_off(KEITH);
    assert_eq!(w.store.writes(&w.brief), writes);
    assert_eq!(w.store.read(&w.brief).unwrap(), before);
}

// HO6
#[test]
fn anyone_reassigns_or_recalls_and_copies_stay() {
    let w = World::new();
    // Two assignees, so keith's copy does not finish the handoff (the
    // automatic completion needs every assignee) and it can still be moved.
    w.assign(SAM, &[KEITH, AOIFE]);
    let copy = w.spin_off(KEITH);
    assert_eq!(w.entry().state, HandoffState::Assigned);
    w.session()
        .handoff_reassign_as(&as_person(AOIFE), &who(&[SAM]), None)
        .unwrap();
    assert_eq!(w.leases("reassign")[0].actor.as_deref(), Some(AOIFE));
    assert_eq!(w.entry().to(), who(&[SAM]));

    w.session().handoff_recall_as(&as_person(KEITH)).unwrap();
    let recall = w.leases("recall");
    assert_eq!(recall[0].actor.as_deref(), Some(KEITH));
    assert!(recall[0].pinned);
    let e = w.entry();
    assert_eq!(e.state, HandoffState::Recalled);
    assert_eq!(e.also_copied[0].doc, copy.as_str(), "made before recall");
    assert!(w.store.exists(&copy), "nothing deletes a copy");
    assert_eq!(w.item().handoff.unwrap().state, "recalled");
}

// HO7
#[test]
fn two_reassigns_at_once_are_serialised_and_both_recorded() {
    let w = World::new();
    w.assign(SAM, &[KEITH]);
    let s = Arc::new(w.session());
    let a = {
        let s = s.clone();
        std::thread::spawn(move || s.handoff_reassign_as(&as_person(AOIFE), &who(&[AOIFE]), None))
    };
    let b = {
        let s = s.clone();
        std::thread::spawn(move || s.handoff_reassign_as(&as_person(KEITH), &who(&[SAM]), None))
    };
    a.join().unwrap().unwrap();
    b.join().unwrap().unwrap();
    let reassigns = w.leases("reassign");
    assert_eq!(reassigns.len(), 2, "both decisions are in the chain");
    let last = reassigns[0].actor.clone().unwrap();
    let expect = if last == AOIFE { AOIFE } else { SAM };
    assert_eq!(w.entry().to(), who(&[expect]), "the later one wins");
}

#[test]
fn a_stale_session_is_a_conflict_never_a_lost_handoff() {
    let w = World::new();
    let old = w.session();
    w.assign(SAM, &[KEITH]);
    let err = old
        .handoff_assign_as(&as_person(AOIFE), &who(&[AOIFE]), None)
        .unwrap_err();
    assert_eq!(err.status, 409);
    assert_eq!(w.entry().to(), who(&[KEITH]));
}

// HO8
#[test]
fn assigning_yourself_and_a_round_trip_are_all_recorded() {
    let w = World::new();
    w.assign(SAM, &[SAM]);
    assert_eq!(w.entry().to(), who(&[SAM]));
    let s = |p: &str| {
        w.session()
            .handoff_reassign_as(&as_person(SAM), &who(&[p]), None)
    };
    s(KEITH).unwrap();
    s(SAM).unwrap();
    assert_eq!(w.leases("reassign").len(), 2, "A → B → A: both hops");
    assert_eq!(w.leases("assign").len(), 1);
}

#[test]
fn a_bare_id_is_taken_as_a_person_and_a_note_is_capped() {
    let w = World::new();
    let long = "x".repeat(2_000);
    w.session()
        .handoff_assign_as(&as_person(SAM), &who(&["keith@wk"]), Some(&long))
        .unwrap();
    let e = w.entry();
    assert_eq!(e.to(), who(&[KEITH]));
    assert_eq!(e.note.unwrap().chars().count(), clan_sdk::handoff::NOTE_MAX);
}

#[test]
fn nobody_named_is_refused() {
    let w = World::new();
    let err = w
        .session()
        .handoff_assign_as(&as_person(SAM), &[], None)
        .unwrap_err();
    assert_eq!(err.status, 422);
    assert!(!w.store.clan(&w.brief).has_entry(HANDOFF_PATH));
}

#[test]
fn every_change_to_an_assigned_document_stays_valid() {
    let w = World::new();
    w.assign(SAM, &[KEITH, AOIFE]);
    w.session().handoff_opened_as(&as_person(KEITH)).unwrap();
    w.session()
        .handoff_done_as(&as_person(SAM), Some("aoife@wk"))
        .unwrap();
    w.spin_off(KEITH);
    let report = clan_sdk::validate(&w.store.clan(&w.brief));
    assert!(report.structural.is_empty(), "{:?}", report.structural);
    assert!(report.integrity.is_empty(), "{:?}", report.integrity);
    assert_eq!(w.entry().state, HandoffState::Completed);
}

#[test]
fn the_session_reads_the_entry_it_has_open() {
    let w = World::new();
    assert!(w.session().handoff().unwrap().is_none());
    w.assign(SAM, &[KEITH]);
    let h = w.session().handoff().unwrap().unwrap();
    assert_eq!(h.to(), who(&[KEITH]));
}

// An edit-lock take-over is a `lease` too, but an edit: it names its taker as
// the last editor, where a handoff step (opened) never does.
#[test]
fn a_take_over_is_an_edit_for_the_listing_and_a_handoff_step_is_not() {
    use napkin_host::ops::edit_lock::{record_takeover, Takeover, Why};
    let w = World::new();
    assert_ne!(w.item().last_editor.as_deref(), Some("aoife@wk"));

    w.session()
        .perform(&as_person(AOIFE), |c, d| {
            record_takeover(
                c,
                d,
                &Takeover {
                    field: "insight".into(),
                    from: "sam@wk".into(),
                    why: Why::Idle,
                },
            )
        })
        .unwrap();
    assert_eq!(w.leases("lock_takeover").len(), 1);
    assert_eq!(
        w.item().last_editor.as_deref(),
        Some("aoife@wk"),
        "a take-over is someone editing"
    );

    w.assign(SAM, &[KEITH]);
    w.session().handoff_opened_as(&as_person(KEITH)).unwrap();
    assert_eq!(w.leases("opened").len(), 1);
    assert_eq!(
        w.item().last_editor.as_deref(),
        Some("aoife@wk"),
        "assign and opened are not edits"
    );
}
