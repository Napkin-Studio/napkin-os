// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Person handoff, the floor, through the real router (04-handoff-design.md;
//! 02-test-plan.md HO1, HO2, HO3, HO5, HO6, HO8, HO13): sam, keith and aoife at
//! wk, tia at tbwa, engineer@napkin the People admin. Anyone at wk may take any
//! step; tbwa never sees wk's document or its events; the event carries ids
//! only; the open itself writes nothing; the role label is shown and read by
//! nothing.

mod support;

use std::sync::Arc;

use axum::http::StatusCode;
use clan_sdk::{AppInfo, ClanFile, MakeTemplateOptions, SpinoffSpec};
use napkin_host::{library, DocId, NoConfig};
use napkin_web::state::AppCtx;
use napkin_web::tenant::TenantId;
use serde_json::{json, Value};
use support::server::{sign_in, Person, Server};

const BRIEF: &str = "ie.napkin.brief-maker";
const DECK: &str = "ie.napkin.deck-maker";

fn template(app_id: &str, name: &str, spinoff: Option<SpinoffSpec>) -> Vec<u8> {
    let base = clan_sdk::create(clan_sdk::CreateOptions {
        title: name.into(),
        brief: "test".into(),
        document_type: None,
        no_render: false,
        schema: None,
    })
    .unwrap();
    clan_sdk::make_template(
        &ClanFile::from_bytes(base).unwrap(),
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

/// The multi-user stack (`stack-mu.mjs`), in process.
fn server() -> Server {
    let dir = tempfile::tempdir().unwrap();
    let seed = dir.path().join("seed");
    std::fs::create_dir_all(&seed).unwrap();
    std::fs::write(
        seed.join("brief.app.clan"),
        template(BRIEF, "Brief Maker", None),
    )
    .unwrap();
    std::fs::write(
        seed.join("deck.app.clan"),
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
    let ctx = Arc::new(
        AppCtx::new(dir.path().join("data"), Arc::new(NoConfig), None, 40).with_seed(Some(seed)),
    );
    let roster = dir.path().join("accounts.tsv");
    std::fs::write(
        &roster,
        "sam@wk\tSam\nkeith@wk\tKeith\naoife@wk\tAoife\ntia@tbwa\tTia\nengineer@napkin\tEngineer\n",
    )
    .unwrap();
    let identity = napkin_web::tenant::Identity {
        mode: napkin_web::tenant::Mode::Accounts {
            provider: napkin_web::auth::Provider::Roster(
                napkin_web::auth::Roster::open(dir.path().join("_people"), &roster).unwrap(),
            ),
            sessions: napkin_web::auth::Sessions::new(&[9u8; 32]).unwrap(),
        },
        secure: false,
    };
    let app = napkin_web::router_full(ctx.clone(), None, Arc::new(identity), None);
    Server { dir, ctx, app }
}

struct Wk {
    s: Server,
    sam: Person,
    keith: Person,
    aoife: Person,
    tia: Person,
    brief: String,
}

async fn wk() -> Wk {
    let s = server();
    let sam = sign_in(&s, "sam", "wk").await;
    let keith = sign_in(&s, "keith", "wk").await;
    let aoife = sign_in(&s, "aoife", "wk").await;
    let tia = sign_in(&s, "tia", "tbwa").await;
    let ws = s.ctx.workspace(&sam.tenant);
    let brief = library::create_instance(&*ws.store, BRIEF, Some("Lúnasa brief".into()))
        .unwrap()
        .to_string();
    Wk {
        s,
        sam,
        keith,
        aoife,
        tia,
        brief,
    }
}

impl Wk {
    fn bytes(&self, doc: &str) -> Vec<u8> {
        self.s
            .ctx
            .workspace(&self.sam.tenant)
            .store
            .read(&DocId::new(doc))
            .unwrap()
    }

    fn entry(&self, doc: &str) -> Option<clan_sdk::handoff::Handoff> {
        clan_sdk::handoff::read(&ClanFile::from_bytes(self.bytes(doc)).unwrap()).unwrap()
    }

    async fn step(&self, p: &Person, doc: &str, step: &str, body: Value) -> (StatusCode, Value) {
        let r = p
            .json(&self.s, "POST", &format!("/d/{doc}/handoff/{step}"), body)
            .await;
        let v = serde_json::from_slice(&r.body).unwrap_or(Value::Null);
        (r.status, v)
    }
}

/// Every event `rx` holds now, as (name, data).
fn drain(
    rx: &mut tokio::sync::broadcast::Receiver<napkin_web::events::ServerEvent>,
) -> Vec<(String, Value)> {
    let mut out = Vec::new();
    while let Ok(e) = rx.try_recv() {
        out.push((e.name, e.data));
    }
    out
}

// HO1, HO2
#[tokio::test]
async fn sam_assigns_keith_everyone_at_wk_hears_ids_only_and_aoife_still_edits() {
    let w = wk().await;
    let mut at_wk = w.s.ctx.events.subscribe(&w.sam.tenant);
    let mut at_tbwa = w.s.ctx.events.subscribe(&w.tia.tenant);

    let (st, v) = w
        .step(
            &w.sam,
            &w.brief,
            "assign",
            json!({ "to": ["keith@wk"], "note": "Deck for Friday." }),
        )
        .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["changed"], true);
    assert_eq!(
        v["handoff"]["by"], "human:sam@wk",
        "by is the session's person"
    );
    assert_eq!(v["handoff"]["assignees"][0]["who"], "human:keith@wk");
    assert_eq!(v["handoff"]["assignees"][0]["state"], "pending");

    let events = drain(&mut at_wk);
    let (_, data) = events
        .iter()
        .find(|(n, _)| n == "handoff-changed")
        .expect("handoff-changed on the agency's stream");
    let mut keys: Vec<&str> = data
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    keys.sort_unstable();
    assert_eq!(keys, vec!["doc", "state", "to"], "ids only: {data}");
    assert_eq!(data["doc"], w.brief.as_str());
    assert_eq!(data["to"], json!(["human:keith@wk"]));
    assert!(!data.to_string().contains("Friday"));
    assert!(!data.to_string().contains("Lúnasa"));
    assert!(
        drain(&mut at_tbwa).is_empty(),
        "tbwa never receives wk's event"
    );

    // signed out and back: the listing is where Assigned to me comes from
    let lib = w.keith.get(&w.s, "/library").await.json();
    let item = lib["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["path"] == w.brief.as_str())
        .unwrap();
    assert_eq!(item["handoff"]["state"], "assigned");
    assert_eq!(item["handoff"]["to"], json!(["human:keith@wk"]));

    // the stored entry and its pinned lease
    let e = w.entry(&w.brief).unwrap();
    assert_eq!(e.by, "human:sam@wk");
    assert_eq!(e.enforce, "none");

    // no enforcement: aoife edits with a 200
    let r = w
        .aoife
        .json(
            &w.s,
            "POST",
            &format!("/d/{}/title", w.brief),
            json!({ "title": "Lúnasa brief v2" }),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK);
}

// HO6
#[tokio::test]
async fn anyone_at_wk_reassigns_and_recalls_and_another_agency_gets_404() {
    let w = wk().await;
    w.step(&w.sam, &w.brief, "assign", json!({ "to": ["keith@wk"] }))
        .await;

    let (st, v) = w
        .step(&w.aoife, &w.brief, "reassign", json!({ "to": ["sam@wk"] }))
        .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["handoff"]["by"], "human:aoife@wk");

    let (st, v) = w.step(&w.keith, &w.brief, "recall", json!({})).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["handoff"]["state"], "recalled");
    assert_eq!(v["handoff"]["by"], "human:keith@wk");

    // tia addresses wk's document from her own workspace: it is not there
    let r = w
        .tia
        .json(
            &w.s,
            "POST",
            &format!("/d/{}/handoff/reassign", w.brief),
            json!({ "to": ["tia@tbwa"] }),
        )
        .await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    assert_eq!(w.entry(&w.brief).unwrap().by, "human:keith@wk", "unchanged");

    // a recalled document may be assigned again; assigning an assigned one is a 409
    let (st, _) = w
        .step(&w.sam, &w.brief, "assign", json!({ "to": ["aoife@wk"] }))
        .await;
    assert_eq!(st, StatusCode::OK);
    let (st, _) = w
        .step(&w.sam, &w.brief, "assign", json!({ "to": ["keith@wk"] }))
        .await;
    assert_eq!(st, StatusCode::CONFLICT);
}

// HO3
#[tokio::test]
async fn opening_writes_nothing_and_the_shells_opened_post_writes_once() {
    let w = wk().await;
    w.step(&w.sam, &w.brief, "assign", json!({ "to": ["keith@wk"] }))
        .await;
    let before = w.bytes(&w.brief);

    let r = w.keith.get(&w.s, &format!("/d/{}", w.brief)).await;
    assert_eq!(r.status, StatusCode::OK);
    let r = w.keith.get(&w.s, &format!("/d/{}/handoff", w.brief)).await;
    assert_eq!(r.status, StatusCode::OK);
    assert!(w.bytes(&w.brief) == before, "a GET never writes");

    let (_, first) = w.step(&w.keith, &w.brief, "opened", json!({})).await;
    assert_eq!(first["changed"], true);
    assert_eq!(first["handoff"]["assignees"][0]["state"], "opened");
    let (_, again) = w.step(&w.keith, &w.brief, "opened", json!({})).await;
    assert_eq!(again["changed"], false, "a later open writes nothing");
    let (_, aoife) = w.step(&w.aoife, &w.brief, "opened", json!({})).await;
    assert_eq!(aoife["changed"], false, "nothing for a non-assignee");
}

// HO5, HO4 (copies), the copies' titles
#[tokio::test]
async fn spin_off_and_assign_makes_an_assigned_copy_and_leaves_an_unassigned_source_alone() {
    let w = wk().await;
    let before = w.bytes(&w.brief);
    let r = w
        .sam
        .json(
            &w.s,
            "POST",
            &format!("/d/{}/spinoff-assign", w.brief),
            json!({ "app_id": DECK, "title": "Lúnasa deck", "to": ["keith@wk"], "note": "Yours." }),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK);
    let v = r.json();
    let child = v["path"].as_str().unwrap().to_string();
    assert_eq!(v["handoff"]["assignees"][0]["who"], "human:keith@wk");
    assert!(w.entry(&w.brief).is_none());
    assert!(w.bytes(&w.brief) == before, "the source is not touched");
    assert_eq!(w.entry(&child).unwrap().by, "human:sam@wk");

    // keith spins the deck's source off again after it is assigned to him: the copy is noted
    w.step(&w.sam, &w.brief, "assign", json!({ "to": ["keith@wk"] }))
        .await;
    let r = w
        .keith
        .json(
            &w.s,
            "POST",
            &format!("/d/{}/spinoff", w.brief),
            json!({ "app_id": DECK }),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK);
    let copy = r.json()["path"].as_str().unwrap().to_string();
    let e = w.entry(&w.brief).unwrap();
    assert_eq!(
        e.state,
        clan_sdk::handoff::HandoffState::Completed,
        "the only assignee finished"
    );
    assert_eq!(e.assignees[0].copies[0].doc, copy);
    let got = w
        .keith
        .get(&w.s, &format!("/d/{}/handoff", w.brief))
        .await
        .json();
    assert_eq!(got["copies"][copy.as_str()], "Lúnasa brief");
    assert!(w.entry(&copy).is_none(), "the copy has no handoff");
}

// HO8, HO13
#[tokio::test]
async fn the_picker_lists_the_agencys_active_people_with_their_role_label() {
    let w = wk().await;
    let admin = sign_in(&w.s, "engineer", "napkin").await;
    // the admin routes are not tenant-addressed: called directly
    let set = support::server::send(
        &w.s,
        axum::http::Request::builder()
            .method("PATCH")
            .uri("/api/admin/people/keith@wk")
            .header("cookie", &admin.cookie)
            .header("content-type", "application/json")
            .body(axum::body::Body::from(
                json!({ "role": "Creative" }).to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(
        set.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&set.body)
    );
    assert_eq!(set.json()["role"], "Creative");
    let removed = support::server::send(
        &w.s,
        axum::http::Request::builder()
            .method("DELETE")
            .uri("/api/admin/people/aoife@wk")
            .header("cookie", &admin.cookie)
            .body(axum::body::Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(removed.status, StatusCode::OK);

    let v = w.sam.get(&w.s, "/people").await.json();
    assert_eq!(v["roster"], true);
    let ids: Vec<&str> = v["people"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["id"].as_str().unwrap())
        .collect();
    assert!(ids.contains(&"sam@wk") && ids.contains(&"keith@wk"));
    assert!(
        !ids.contains(&"aoife@wk"),
        "a removed person is not offered"
    );
    assert!(!ids.contains(&"tia@tbwa"), "only this agency");
    let keith = v["people"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["id"] == "keith@wk")
        .unwrap();
    assert_eq!(keith["role"], "Creative");

    // assigning yourself is allowed
    let (st, _) = w
        .step(&w.sam, &w.brief, "assign", json!({ "to": ["sam@wk"] }))
        .await;
    assert_eq!(st, StatusCode::OK);

    // the role is read by nothing: keith's session carries none, and a step behaves the same
    let me = support::server::send(
        &w.s,
        axum::http::Request::builder()
            .uri("/api/session")
            .header("cookie", &w.keith.cookie)
            .body(axum::body::Body::empty())
            .unwrap(),
    )
    .await
    .json();
    assert!(!me.to_string().contains("Creative"), "{me}");
    assert!(me["user"].get("role").is_none());
    let (st, v) = w
        .step(
            &w.keith,
            &w.brief,
            "reassign",
            json!({ "to": ["keith@wk"] }),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(v["handoff"]["by"], "human:keith@wk");
}

// HO13: the server's permission context and the signed-in account have no role.
// Both are built field by field here: a `role` added to either stops this compiling.
#[test]
fn the_account_and_the_host_context_carry_no_role() {
    let account = napkin_web::auth::Account {
        username: "keith@wk".into(),
        agency: "wk".into(),
        name: Some("Keith".into()),
    };
    let v = serde_json::to_value(&account).unwrap();
    let mut keys: Vec<&str> = v.as_object().unwrap().keys().map(String::as_str).collect();
    keys.sort();
    assert_eq!(keys, vec!["agency", "name", "username"]);

    let ctx = napkin_host::Ctx {
        actor: napkin_host::Actor::human("keith@wk").unwrap(),
        scope: napkin_host::Scope {
            org: Some(TenantId::of_agency("wk").to_string()),
            brand: None,
        },
        handler: None,
        backend: None,
        waits: napkin_host::FieldWaits::default(),
        names: napkin_host::Names::default(),
    };
    assert_eq!(ctx, TenantId::of_agency("wk").ctx_for("keith@wk"));
}

// HO13: an old people.json (no `role`) still loads, and a person with no role writes none.
#[test]
fn a_person_without_a_role_reads_and_writes_as_before() {
    let old = r#"{"id":"keith@wk","name":"Keith","agency":"wk","admin":false,"added_by":"roster","added_at":"2026-11-01T00:00:00Z"}"#;
    let rec: napkin_web::people::PersonRec = serde_json::from_str(old).unwrap();
    assert!(rec.role.is_none());
    assert!(serde_json::to_value(&rec).unwrap().get("role").is_none());
    assert_eq!(
        napkin_web::people::clean_role(Some(
            "  Creative director of very long titles indeed, truly  "
        ))
        .unwrap()
        .chars()
        .count(),
        napkin_web::people::ROLE_MAX
    );
    assert_eq!(napkin_web::people::clean_role(Some("   ")), None);
}
