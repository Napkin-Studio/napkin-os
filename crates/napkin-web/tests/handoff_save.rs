// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Production's whole-project save and person handoff (04-handoff-design.md
//! §2a; 02-test-plan.md HO-B9, HO10): the stored `shared/handoff.yaml` is kept
//! whatever the browser sends (rule a), a save whose base is behind only by
//! handoff writes goes through and carries them (rule b), and a save behind
//! a real edit is still the "saved somewhere else" conflict.

mod support;

use axum::http::StatusCode;
use clan_sdk::handoff::{HandoffState, HANDOFF_PATH};
use clan_sdk::{ClanBuilder, ClanFile, DecisionChain};
use napkin_host::DocId;
use serde_json::json;
use support::big_doc::{self, PRODUCTION};
use support::server::*;

fn stored(s: &Server, p: &Person, doc: &str) -> ClanFile {
    let ws = s.ctx.workspace(&p.tenant);
    ClanFile::from_bytes(ws.store.read(&DocId::new(doc)).unwrap()).unwrap()
}

/// `bytes` less the handoff entry and its registry line: a browser store that
/// drops what it does not know.
fn without_handoff(bytes: &[u8]) -> Vec<u8> {
    let clan = ClanFile::from_bytes(bytes.to_vec()).unwrap();
    let mut m = clan.manifest().clone();
    m.files.retain(|f| f.path != HANDOFF_PATH);
    let mut b = ClanBuilder::new(m);
    for (p, e) in clan.read_all_entries().unwrap() {
        if p != clan_sdk::MANIFEST_PATH && p != HANDOFF_PATH {
            b.add_entry(p, e);
        }
    }
    b.build().unwrap()
}

fn leases(clan: &ClanFile) -> Vec<String> {
    DecisionChain::from_yaml(&clan.read_entry("agent/decision-chain.yaml").unwrap())
        .unwrap()
        .decisions
        .into_iter()
        .filter(|d| d.kind.as_deref() == Some("lease"))
        .map(|d| d.action)
        .collect()
}

async fn step(s: &Server, p: &Person, doc: &str, step: &str, body: serde_json::Value) -> String {
    let r = p
        .json(s, "POST", &format!("/d/{doc}/handoff/{step}"), body)
        .await;
    assert_eq!(
        r.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&r.body)
    );
    r.json()["version"].as_str().unwrap().to_string()
}

// HO-B9, rule (a)
#[tokio::test]
async fn a_save_that_drops_the_entry_keeps_the_stored_one() {
    let s = server();
    let me = sign_in(&s, "visionary", "napkin").await;
    let doc = instance(&s, &me, PRODUCTION, "Hollow Oak");
    let v1 = step(
        &s,
        &me,
        &doc,
        "assign",
        json!({ "to": ["visionary@napkin"] }),
    )
    .await;

    let (bytes, _) = me.download(&s, &doc).await;
    let edited = big_doc::with_entry(
        &without_handoff(&bytes),
        "shared/data.yaml",
        b"marker: saved\n".to_vec(),
    );
    let r = me.save(&s, &doc, &v1, &edited, Some("manual")).await;
    assert_eq!(
        r.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&r.body)
    );

    let after = stored(&s, &me, &doc);
    assert!(after.has_entry(HANDOFF_PATH), "the entry is still there");
    assert!(after.manifest().file_by_path(HANDOFF_PATH).is_some());
    assert_eq!(
        clan_sdk::handoff::read(&after).unwrap().unwrap().state,
        HandoffState::Assigned
    );
    assert!(after
        .read_entry_string("shared/data.yaml")
        .unwrap()
        .contains("marker: saved"));
    assert!(clan_sdk::validate(&after).integrity.is_empty());
    assert_eq!(r.json()["version"], version_of(after.raw_bytes()));
}

#[tokio::test]
async fn a_save_of_a_project_never_assigned_is_stored_byte_for_byte() {
    let s = server();
    let me = sign_in(&s, "visionary", "napkin").await;
    let doc = instance(&s, &me, PRODUCTION, "Plain");
    let (bytes, _) = me.download(&s, &doc).await;
    let v0 = version_of(&bytes);
    let edited = big_doc::with_entry(&bytes, "shared/data.yaml", b"x: 1\n".to_vec());
    let r = me.save(&s, &doc, &v0, &edited, None).await;
    assert_eq!(r.status, StatusCode::OK);
    assert!(me.download(&s, &doc).await.0 == edited);
}

// HO10, rule (b): a tab open from before the assign, and the assignee's own first open
#[tokio::test]
async fn a_save_behind_only_handoff_writes_goes_through_and_carries_them() {
    let s = server();
    let me = sign_in(&s, "visionary", "napkin").await;
    let doc = instance(&s, &me, PRODUCTION, "Hollow Oak");
    let (opened_at, _) = me.download(&s, &doc).await;
    let v0 = version_of(&opened_at);

    // assigned (to the one person here), then that person's first open: two handoff writes
    step(
        &s,
        &me,
        &doc,
        "assign",
        json!({ "to": ["visionary@napkin"], "note": "Yours." }),
    )
    .await;
    step(&s, &me, &doc, "opened", json!({})).await;

    // the tab from before saves its edit, based on v0
    let edited = big_doc::with_entry(&opened_at, "shared/data.yaml", b"marker: tab\n".to_vec());
    let r = me.save(&s, &doc, &v0, &edited, None).await;
    assert_eq!(
        r.status,
        StatusCode::OK,
        "no conflict box: {}",
        String::from_utf8_lossy(&r.body)
    );
    let after = stored(&s, &me, &doc);
    assert!(after
        .read_entry_string("shared/data.yaml")
        .unwrap()
        .contains("marker: tab"));
    let e = clan_sdk::handoff::read(&after).unwrap().expect("the entry");
    assert_eq!(
        e.assignees[0].state,
        clan_sdk::handoff::AssigneeState::Opened
    );
    let l = leases(&after);
    assert!(l.contains(&"assign".to_string()), "{l:?}");
    assert!(l.contains(&"opened".to_string()), "{l:?}");
    assert!(clan_sdk::validate(&after).structural.is_empty());

    // and the next save from the version it was told goes through as ever
    let next = r.json()["version"].as_str().unwrap().to_string();
    let (now, _) = me.download(&s, &doc).await;
    let again = big_doc::with_entry(&now, "shared/data.yaml", b"marker: again\n".to_vec());
    assert_eq!(
        me.save(&s, &doc, &next, &again, None).await.status,
        StatusCode::OK
    );
}

#[tokio::test]
async fn a_save_behind_a_real_edit_is_still_a_conflict() {
    let s = server();
    let me = sign_in(&s, "visionary", "napkin").await;
    let doc = instance(&s, &me, PRODUCTION, "Hollow Oak");
    let (opened_at, _) = me.download(&s, &doc).await;
    let v0 = version_of(&opened_at);

    step(
        &s,
        &me,
        &doc,
        "assign",
        json!({ "to": ["visionary@napkin"] }),
    )
    .await;
    // a real edit elsewhere, then another handoff write on top
    let r = me
        .json(
            &s,
            "POST",
            &format!("/d/{doc}/title"),
            json!({ "title": "Renamed" }),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK);
    step(&s, &me, &doc, "opened", json!({})).await;

    let edited = big_doc::with_entry(&opened_at, "shared/data.yaml", b"marker: tab\n".to_vec());
    let r = me.save(&s, &doc, &v0, &edited, None).await;
    assert_eq!(
        r.status,
        StatusCode::CONFLICT,
        "the title change is not a handoff write"
    );
    assert_eq!(
        stored(&s, &me, &doc).manifest().title,
        "Renamed",
        "nothing was overwritten"
    );
}

// HO10: on Assign, Production saves with reason `handoff`, which always snapshots.
#[tokio::test]
async fn a_handoff_save_always_snapshots() {
    let s = server();
    let me = sign_in(&s, "visionary", "napkin").await;
    let doc = instance(&s, &me, PRODUCTION, "Hollow Oak");
    let (bytes, _) = me.download(&s, &doc).await;
    let v0 = version_of(&bytes);
    let edited = big_doc::with_entry(&bytes, "shared/data.yaml", b"x: 1\n".to_vec());
    let r = me.save(&s, &doc, &v0, &edited, Some("interval")).await;
    let v1 = r.json()["version"].as_str().unwrap().to_string();
    let again = big_doc::with_entry(&edited, "shared/data.yaml", b"x: 2\n".to_vec());
    let r = me.save(&s, &doc, &v1, &again, Some("handoff")).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.json()["snapshot"], true, "handoff always snapshots");
}

// HO-B9 round 2: the stale-tab path. A tab opened before the entry was written,
// behind a real edit too, is refused (409); "Save this as a new version" then
// saves the tab's older bytes on the newest version, and the entry stays.
#[tokio::test]
async fn a_stale_tab_saving_as_a_new_version_keeps_the_entry() {
    let s = server();
    let me = sign_in(&s, "visionary", "napkin").await;
    let doc = instance(&s, &me, PRODUCTION, "Hollow Oak");
    let (opened_at, _) = me.download(&s, &doc).await;
    let v0 = version_of(&opened_at);
    assert!(!ClanFile::from_bytes(opened_at.clone())
        .unwrap()
        .has_entry(HANDOFF_PATH));

    step(
        &s,
        &me,
        &doc,
        "assign",
        json!({ "to": ["visionary@napkin"] }),
    )
    .await;
    let r = me
        .json(
            &s,
            "POST",
            &format!("/d/{doc}/title"),
            json!({ "title": "Renamed" }),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK);

    let edited = big_doc::with_entry(&opened_at, "shared/data.yaml", b"marker: tab\n".to_vec());
    let refused = me.save(&s, &doc, &v0, &edited, None).await;
    assert_eq!(refused.status, StatusCode::CONFLICT);
    let latest = refused.json()["latest"].as_str().unwrap().to_string();

    // the browser's "Save this as a new version": its own bytes, on the newest version
    let r = me.save(&s, &doc, &latest, &edited, Some("manual")).await;
    assert_eq!(
        r.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&r.body)
    );
    let after = stored(&s, &me, &doc);
    assert!(after.has_entry(HANDOFF_PATH), "the entry did not vanish");
    assert!(
        after.manifest().file_by_path(HANDOFF_PATH).is_some(),
        "nor its registry line"
    );
    assert!(after
        .read_entry_string("shared/data.yaml")
        .unwrap()
        .contains("marker: tab"));
    assert!(clan_sdk::validate(&after).integrity.is_empty());
}
