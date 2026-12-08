// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! People are labelled by the name on their account wherever a person is
//! named: a picker entry's two versions, the edit-lock holder and its events,
//! a take-over's words (napkin_web::names). Someone the People store does not
//! list is named from their sign-in id, as before. Invented people only.

use std::sync::Arc;

use clan_sdk::{Decision, DecisionChain};
use napkin_host::ops::field_contest::{current_side, name_for, writer};
use napkin_web::edit_locks::{EditLocks, Take, Who};
use napkin_web::names::Directory;
use napkin_web::tenant::{Identity, Mode, TenantId};

fn roster_identity(dir: &std::path::Path) -> Arc<Identity> {
    let roster = dir.join("accounts.tsv");
    std::fs::write(
        &roster,
        "strat1@wk\tSiobhan Kerr\ncreative1@wk\tDara Quinn\ntia@tbwa\tTia Moran\n",
    )
    .unwrap();
    Arc::new(Identity {
        mode: Mode::Accounts {
            provider: napkin_web::auth::Provider::Roster(
                napkin_web::auth::Roster::open(dir.join("_people"), &roster).unwrap(),
            ),
            sessions: napkin_web::auth::Sessions::new(&[7u8; 32]).unwrap(),
        },
        secure: false,
    })
}

fn directory() -> (tempfile::TempDir, Directory) {
    let dir = tempfile::tempdir().unwrap();
    let d = Directory::default();
    d.set(roster_identity(dir.path()));
    (dir, d)
}

#[test]
fn the_host_context_carries_the_agencys_account_names_only() {
    let (_dir, d) = directory();
    let wk = TenantId::of_agency("wk");
    let ctx = d.ctx_for(&wk, "creative1@wk");
    assert_eq!(ctx.names.get("strat1@wk"), Some("Siobhan Kerr"));
    assert_eq!(ctx.names.get("creative1@wk"), Some("Dara Quinn"));
    assert_eq!(ctx.names.get("tia@tbwa"), None, "another agency's people");
    assert_eq!(d.name("tia@tbwa"), "Tia Moran");
    assert_eq!(
        d.name("ghost@wk"),
        "Ghost",
        "nobody listed: read from the id"
    );
}

#[test]
fn both_versions_of_a_field_name_their_writers_by_account() {
    let (_dir, d) = directory();
    let ctx = d.ctx_for(&TenantId::of_agency("wk"), "creative1@wk");
    // the one writing now
    assert_eq!(
        writer(&ctx, "2026-12-08T10:00:00Z", "v_2").name,
        "Dara Quinn"
    );
    // the one whose value the document holds
    let mut earlier = Decision::new("human:strat1@wk", "patch", "", "2026-12-08T09:59:00Z");
    earlier.actor = Some("human:strat1@wk".into());
    earlier.fields_changed = vec!["insight".into()];
    let mut chain = DecisionChain::default();
    chain.prepend(earlier);
    let side = current_side(&chain, "doc-1", "insight", "v_1", &ctx.names);
    assert_eq!(side.by, "human:strat1@wk");
    assert_eq!(side.name, "Siobhan Kerr");
    // an agent keeps its handler's name; an unlisted person falls back to the id
    assert_eq!(name_for(&ctx.names, "draft_brief@1.0"), "Draft Brief agent");
    assert_eq!(name_for(&ctx.names, "human:ghost@wk"), "Ghost");
}

#[test]
fn the_lock_holder_and_its_events_carry_the_account_name() {
    let (_dir, d) = directory();
    let locks = EditLocks::with_names(d);
    let wk = TenantId::of_agency("wk");
    let strat = Who {
        person: "strat1@wk".into(),
        tab: "t1".into(),
    };
    let creative = Who {
        person: "creative1@wk".into(),
        tab: "t2".into(),
    };
    let (taken, events) = locks.take(&wk, "doc-1", "insight", &strat);
    assert!(matches!(taken, Take::Granted { .. }));
    assert_eq!(events[0]["name"], "Siobhan Kerr");
    match locks.take(&wk, "doc-1", "insight", &creative).0 {
        Take::Blocked(h) => assert_eq!(h.name, "Siobhan Kerr"),
        other => panic!("expected the field held, got {other:?}"),
    }
}
