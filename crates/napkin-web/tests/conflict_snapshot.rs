// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Baseline C5 (round 2, BROKEN 8/8): "Save this as a new version" replaced
//! another person's save that was on the server nowhere else, because a
//! snapshot under ten minutes old already existed. Now the replaced version
//! is always snapshotted first (`replaced`), the chosen save too
//! (`conflict`), the snapshot opens as a document of its own, and the 409
//! names who saved the newer version.

mod support;

use axum::http::StatusCode;
use napkin_web::snapshots::Ring;
use support::big_doc::{self, PRODUCTION};
use support::server::*;

fn ring(s: &Server, p: &Person) -> Ring {
    let ws = s.ctx.workspace(&p.tenant);
    Ring::new(ws.tenant_store.as_ref().unwrap().snapshots_dir())
}

fn named(ring: &Ring, doc: &str, reason: &str) -> Vec<Vec<u8>> {
    ring.list(doc)
        .into_iter()
        .filter(|(_, p)| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.contains(&format!("-{reason}-")))
        })
        .map(|(_, p)| std::fs::read(p).unwrap())
        .collect()
}

/// Laurance (visionary) and the engineer both open v0; Laurance saves twice,
/// the second inside ten minutes of the first snapshot. Answers the doc, v0's
/// bytes and Laurance's second save.
async fn two_people(s: &Server) -> (Person, Person, String, Vec<u8>, Vec<u8>) {
    let laurance = sign_in(s, "visionary", "napkin").await;
    let eng = sign_in(s, "engineer", "napkin").await;
    let doc = instance(s, &laurance, PRODUCTION, "Hollow Oak");
    let (v0_bytes, _) = laurance.download(s, &doc).await;
    let a0 = big_doc::with_entry(&v0_bytes, "shared/data.yaml", b"who: laurance 0\n".to_vec());
    let r = laurance
        .save(s, &doc, &version_of(&v0_bytes), &a0, None)
        .await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.json()["snapshot"], true, "the first save is snapshotted");
    let a1 = big_doc::with_entry(&a0, "shared/data.yaml", b"who: laurance 1\n".to_vec());
    let r = laurance.save(s, &doc, &version_of(&a0), &a1, None).await;
    assert_eq!(
        r.json()["snapshot"],
        false,
        "inside ten minutes: not snapshotted"
    );
    (laurance, eng, doc, v0_bytes, a1)
}

#[tokio::test]
async fn the_conflict_answer_names_who_saved_the_newer_version() {
    let s = server();
    let (_laurance, eng, doc, v0_bytes, a1) = two_people(&s).await;
    let mine = big_doc::with_entry(&v0_bytes, "shared/data.yaml", b"who: engineer\n".to_vec());
    let r = eng
        .save(&s, &doc, &version_of(&v0_bytes), &mine, None)
        .await;
    assert_eq!(r.status, StatusCode::CONFLICT);
    let j = r.json();
    assert_eq!(j["latest"], version_of(&a1));
    assert_eq!(j["by"]["id"], "visionary@napkin");
    assert_eq!(j["by"]["name"], "Laurance", "the roster's name for them");
    assert!(chrono::DateTime::parse_from_rfc3339(j["saved_at"].as_str().unwrap()).is_ok());
    assert_eq!(
        j["error"]["message"], "This project was saved from somewhere else since you opened it.",
        "the message is as before"
    );
}

#[tokio::test]
async fn save_as_a_new_version_keeps_the_version_it_replaces_even_inside_ten_minutes() {
    let s = server();
    let (laurance, eng, doc, v0_bytes, a1) = two_people(&s).await;
    let mine = big_doc::with_entry(&v0_bytes, "shared/data.yaml", b"who: engineer\n".to_vec());
    let refused = eng
        .save(&s, &doc, &version_of(&v0_bytes), &mine, None)
        .await;
    let latest = refused.json()["latest"].as_str().unwrap().to_string();

    let r = eng.save(&s, &doc, &latest, &mine, Some("conflict")).await;
    assert_eq!(
        r.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&r.body)
    );
    assert_eq!(r.json()["snapshot"], true, "the chosen save is snapshotted");

    let ring = ring(&s, &laurance);
    let replaced = named(&ring, &doc, "replaced");
    assert_eq!(replaced.len(), 1);
    assert!(
        replaced[0] == a1,
        "Laurance's second save is kept, byte for byte"
    );
    assert_eq!(named(&ring, &doc, "conflict").len(), 1);

    // restorable: the documented copy, uploaded as a document of its own
    let up = call(
        &s,
        Some(&laurance),
        &laurance.tenant,
        "POST",
        "/documents/upload",
        &[("content-type", "application/vnd.clan+zip".into())],
        replaced[0].clone(),
    )
    .await;
    assert_eq!(
        up.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&up.body)
    );
    let restored = up.json()["path"].as_str().unwrap().to_string();
    let data = laurance
        .get(&s, &format!("/d/{restored}/data"))
        .await
        .json();
    assert_eq!(data["data"]["who"], "laurance 1");
}

#[tokio::test]
async fn an_older_browser_saving_over_someone_elses_version_keeps_theirs_too() {
    let s = server();
    let (laurance, eng, doc, v0_bytes, a1) = two_people(&s).await;
    let mine = big_doc::with_entry(&v0_bytes, "shared/data.yaml", b"who: engineer\n".to_vec());
    let refused = eng
        .save(&s, &doc, &version_of(&v0_bytes), &mine, None)
        .await;
    let latest = refused.json()["latest"].as_str().unwrap().to_string();
    // no `conflict` reason: the host still knows the version it replaces is Laurance's
    let r = eng.save(&s, &doc, &latest, &mine, Some("manual")).await;
    assert_eq!(r.status, StatusCode::OK);
    let replaced = named(&ring(&s, &laurance), &doc, "replaced");
    assert_eq!(replaced.len(), 1);
    assert!(replaced[0] == a1);
}

#[tokio::test]
async fn a_person_saving_over_their_own_version_takes_no_extra_snapshot() {
    let s = server();
    let (laurance, _eng, doc, _v0, a1) = two_people(&s).await;
    let a2 = big_doc::with_entry(&a1, "shared/data.yaml", b"who: laurance 2\n".to_vec());
    let r = laurance.save(&s, &doc, &version_of(&a1), &a2, None).await;
    assert_eq!(r.status, StatusCode::OK);
    assert!(named(&ring(&s, &laurance), &doc, "replaced").is_empty());
}
