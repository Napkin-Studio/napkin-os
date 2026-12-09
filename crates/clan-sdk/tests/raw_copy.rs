// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Raw copy (features/slim-raw-copy.clan, flag `raw_copy`): a writer carries
//! the members it does not change still compressed, and the document it
//! writes is the one the full rebuild writes, member for member. Archive
//! bytes may differ; what they hold may not.

use std::collections::BTreeMap;
use std::io::{Cursor, Read, Write};
use std::sync::{Arc, Mutex, MutexGuard};

use clan_sdk::container::set_raw_copy;
use clan_sdk::manifest::AppInfo;
use clan_sdk::pack::compiled_schema;
use clan_sdk::{
    create, pack, validate, AgentOutput, ClanBuilder, ClanFile, CreateOptions, Decision, Error,
    FileEntry, PackOptions, MANIFEST_PATH,
};
use serde_json::json;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

/// The switch is process-wide: tests that turn it on take this first.
static SWITCH: Mutex<()> = Mutex::new(());

struct Switch(#[allow(dead_code)] MutexGuard<'static, ()>);

impl Switch {
    fn on(on: bool) -> Self {
        let guard = SWITCH.lock().unwrap_or_else(|e| e.into_inner());
        set_raw_copy(on);
        Switch(guard)
    }
}

impl Drop for Switch {
    fn drop(&mut self) {
        set_raw_copy(false);
    }
}

fn doc() -> ClanFile {
    ClanFile::from_bytes(
        create(CreateOptions {
            title: "Raw copy".into(),
            brief: "a brief".into(),
            document_type: None,
            no_render: false,
            schema: None,
        })
        .unwrap(),
    )
    .unwrap()
}

/// `clan` with one more registered member, so there is something to carry
/// besides the skeleton.
fn with_notes(clan: &ClanFile) -> ClanFile {
    let mut manifest = clan.manifest().clone();
    manifest.files.push(row("notes", "shared/notes.yaml"));
    let mut b = ClanBuilder::new(manifest).raw_copy(false);
    b.carry(clan, |_| true).unwrap();
    b.add_entry("shared/notes.yaml", b"- one\n- two\n".to_vec());
    ClanFile::from_bytes(b.build().unwrap()).unwrap()
}

fn row(id: &str, path: &str) -> FileEntry {
    FileEntry {
        id: id.into(),
        path: path.into(),
        role: id.into(),
        content_type: "application/yaml".into(),
        priority: None,
        sha256: None,
        linked: false,
    }
}

/// What a document holds: its manifest (less what each write mints: the
/// version id and the clock) and every member's bytes, in archive order.
fn logical(bytes: &[u8]) -> (String, Vec<(String, String)>) {
    let clan = ClanFile::from_bytes(bytes.to_vec()).unwrap();
    let mut manifest = clan.manifest().clone();
    manifest.updated_at = String::new();
    manifest.id = String::new();
    let members = clan
        .entry_paths()
        .unwrap()
        .into_iter()
        .filter(|p| p != MANIFEST_PATH)
        .map(|p| {
            let b = clan.read_entry(&p).unwrap();
            (p, String::from_utf8_lossy(&b).into_owned())
        })
        .collect();
    (
        String::from_utf8(manifest.to_yaml().unwrap()).unwrap(),
        members,
    )
}

/// Each member's compression method, by name.
fn methods(bytes: &[u8]) -> BTreeMap<String, CompressionMethod> {
    let mut zip = ZipArchive::new(Cursor::new(bytes)).unwrap();
    (0..zip.len())
        .map(|i| {
            let f = zip.by_index_raw(i).unwrap();
            (f.name().to_string(), f.compression())
        })
        .collect()
}

/// `bytes` written again with every member stored uncompressed, and the
/// manifest edited by `edit`, so a raw copy can be told from a rebuild.
fn restored(bytes: &[u8], edit: impl FnOnce(&mut clan_sdk::Manifest)) -> Vec<u8> {
    let clan = ClanFile::from_bytes(bytes.to_vec()).unwrap();
    let mut manifest = clan.manifest().clone();
    edit(&mut manifest);
    let mut zip = ZipArchive::new(Cursor::new(bytes)).unwrap();
    let mut out = ZipWriter::new(Cursor::new(Vec::new()));
    let stored = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    out.start_file(MANIFEST_PATH, stored).unwrap();
    out.write_all(&manifest.to_yaml().unwrap()).unwrap();
    for i in 0..zip.len() {
        let mut f = zip.by_index(i).unwrap();
        if f.name() == MANIFEST_PATH {
            continue;
        }
        let name = f.name().to_string();
        let mut body = Vec::new();
        f.read_to_end(&mut body).unwrap();
        out.start_file(name, stored).unwrap();
        out.write_all(&body).unwrap();
    }
    out.finish().unwrap().into_inner()
}

fn data_update(clan: &ClanFile) -> AgentOutput {
    let mut data: serde_json::Value =
        serde_yaml::from_slice(&clan.read_entry("shared/data.yaml").unwrap()).unwrap();
    data["title"] = json!("Raw copy, packed");
    AgentOutput {
        mode: "data-update".into(),
        structured: data,
        design: None,
        human: None,
        decision: None,
    }
}

fn decision(action: &str) -> Decision {
    let mut d = Decision::new(
        "tester",
        action,
        "the rationale",
        "2026-12-08T10:00:00Z".to_string(),
    );
    d.id = Some(format!("d-{action}"));
    d
}

/// One write through `pack` with everything a single-build writer passes.
fn packed(parent: &ClanFile) -> Vec<u8> {
    pack(
        parent,
        data_update(parent),
        PackOptions {
            delta: Some("golden".into()),
            extra_entries: vec![("shared/facts.yaml".into(), b"facts: []\n".to_vec())],
            extra_decisions: vec![decision("first"), decision("second")],
            register_members: vec![row("pinned-facts", "shared/facts.yaml")],
            ..Default::default()
        },
        None,
    )
    .unwrap()
}

#[test]
fn pack_with_raw_copy_writes_the_document_the_full_rebuild_writes() {
    let parent = with_notes(&doc());
    let full = {
        let _s = Switch::on(false);
        packed(&parent)
    };
    let raw = {
        let _s = Switch::on(true);
        packed(&parent)
    };
    assert_eq!(logical(&raw), logical(&full));
    for bytes in [&raw, &full] {
        let report = validate(&ClanFile::from_bytes(bytes.to_vec()).unwrap());
        assert!(report.is_valid(), "{report:?}");
        assert!(report.integrity.is_empty(), "{report:?}");
    }
}

#[test]
fn pack_registers_members_once_and_prepends_decisions_in_order() {
    let parent = with_notes(&doc());
    let out = ClanFile::from_bytes(packed(&parent)).unwrap();
    let facts: Vec<_> = out
        .manifest()
        .files
        .iter()
        .filter(|f| f.path == "shared/facts.yaml")
        .collect();
    assert_eq!(facts.len(), 1);
    assert!(facts[0].sha256.is_some());
    let chain =
        clan_sdk::DecisionChain::from_yaml(&out.read_entry("agent/decision-chain.yaml").unwrap())
            .unwrap();
    assert_eq!(chain.decisions[0].action, "second");
    assert_eq!(chain.decisions[1].action, "first");

    // A row someone registered first is kept as it is.
    let again = ClanFile::from_bytes(
        pack(
            &out,
            data_update(&out),
            PackOptions {
                register_members: vec![FileEntry {
                    id: "other".into(),
                    ..row("other", "shared/facts.yaml")
                }],
                ..Default::default()
            },
            None,
        )
        .unwrap(),
    )
    .unwrap();
    let kept: Vec<_> = again
        .manifest()
        .files
        .iter()
        .filter(|f| f.path == "shared/facts.yaml")
        .collect();
    assert_eq!(kept.len(), 1);
    assert_eq!(kept[0].id, "pinned-facts");
}

#[test]
fn a_carried_member_keeps_its_compression_only_with_raw_copy() {
    let source = ClanFile::from_bytes(restored(with_notes(&doc()).raw_bytes(), |_| {})).unwrap();
    let carry = |on: bool| {
        let mut b = ClanBuilder::new(source.manifest().clone()).raw_copy(on);
        b.carry(&source, |_| true).unwrap();
        b.build().unwrap()
    };
    let raw = carry(true);
    let full = carry(false);
    assert_eq!(
        methods(&raw)["shared/notes.yaml"],
        CompressionMethod::Stored
    );
    assert_eq!(
        methods(&full)["shared/notes.yaml"],
        CompressionMethod::Deflated
    );
    // The manifest is always written by the builder.
    assert_eq!(methods(&raw)[MANIFEST_PATH], CompressionMethod::Deflated);
    assert_eq!(logical(&raw), logical(&full));
}

#[test]
fn production_stays_on_the_full_rebuild_when_the_switch_is_on() {
    let app: AppInfo =
        serde_yaml::from_str("name: Production\napp_id: ie.napkin.production\nversion: 1.0.0\n")
            .unwrap();
    let source = ClanFile::from_bytes(restored(with_notes(&doc()).raw_bytes(), |m| {
        m.app = Some(app)
    }))
    .unwrap();
    let _s = Switch::on(true);
    let mut b = ClanBuilder::new(source.manifest().clone());
    b.carry(&source, |_| true).unwrap();
    let out = b.build().unwrap();
    assert_eq!(
        methods(&out)["shared/notes.yaml"],
        CompressionMethod::Deflated
    );

    // Any other app is copied raw under the same switch.
    let other = ClanFile::from_bytes(restored(with_notes(&doc()).raw_bytes(), |_| {})).unwrap();
    let mut b = ClanBuilder::new(other.manifest().clone());
    b.carry(&other, |_| true).unwrap();
    assert_eq!(
        methods(&b.build().unwrap())["shared/notes.yaml"],
        CompressionMethod::Stored
    );
}

#[test]
fn carry_keeps_the_source_order_and_add_raw_replaces_in_place() {
    let source = with_notes(&doc());
    let order: Vec<String> = source
        .entry_paths()
        .unwrap()
        .into_iter()
        .filter(|p| p != MANIFEST_PATH)
        .collect();
    let mut b = ClanBuilder::new(source.manifest().clone()).raw_copy(true);
    b.carry(&source, |_| true).unwrap();
    b.add_entry("shared/notes.yaml", b"- three\n".to_vec());
    b.add_raw("shared/notes.yaml", &source).unwrap();
    let out = ClanFile::from_bytes(b.build().unwrap()).unwrap();
    let got: Vec<String> = out
        .entry_paths()
        .unwrap()
        .into_iter()
        .filter(|p| p != MANIFEST_PATH)
        .collect();
    assert_eq!(got, order);
    assert_eq!(
        out.read_entry("shared/notes.yaml").unwrap(),
        b"- one\n- two\n"
    );
}

#[test]
fn add_raw_of_a_missing_member_is_entry_not_found() {
    let source = doc();
    let mut b = ClanBuilder::new(source.manifest().clone());
    match b.add_raw("shared/nowhere.yaml", &source) {
        Err(Error::EntryNotFound(p)) => assert_eq!(p, "shared/nowhere.yaml"),
        other => panic!("expected EntryNotFound, got {other:?}"),
    }
}

#[test]
fn a_member_the_source_does_not_hash_is_hashed_at_build() {
    let source = ClanFile::from_bytes(restored(with_notes(&doc()).raw_bytes(), |m| {
        for f in &mut m.files {
            f.sha256 = None;
        }
    }))
    .unwrap();
    let mut b = ClanBuilder::new(source.manifest().clone()).raw_copy(true);
    b.carry(&source, |_| true).unwrap();
    let out = ClanFile::from_bytes(b.build().unwrap()).unwrap();
    let report = validate(&out);
    assert!(report.integrity.is_empty(), "{report:?}");
    assert!(out.manifest().files.iter().all(|f| f.sha256.is_some()));
}

#[cfg(debug_assertions)]
#[test]
#[should_panic(expected = "does not match its sha256")]
fn a_carried_hash_that_does_not_match_its_bytes_is_caught_in_debug() {
    let source = ClanFile::from_bytes(restored(with_notes(&doc()).raw_bytes(), |m| {
        for f in &mut m.files {
            if f.path == "shared/notes.yaml" {
                f.sha256 = Some(format!("sha256:{}", "0".repeat(64)));
            }
        }
    }))
    .unwrap();
    let mut b = ClanBuilder::new(source.manifest().clone()).raw_copy(true);
    b.carry(&source, |_| true).unwrap();
    let _ = b.build();
}

#[test]
fn a_schema_is_compiled_once_per_text() {
    let schema = r#"{"type":"object","properties":{"raw_copy_cache_probe":{"type":"string"}}}"#;
    let a = compiled_schema(schema).unwrap();
    let b = compiled_schema(schema).unwrap();
    assert!(Arc::ptr_eq(&a, &b));
    let other = compiled_schema(r#"{"type":"object","title":"another"}"#).unwrap();
    assert!(!Arc::ptr_eq(&a, &other));
    assert!(compiled_schema("{not json").is_err());
}
