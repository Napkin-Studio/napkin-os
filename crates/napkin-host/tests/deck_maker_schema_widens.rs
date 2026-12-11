//! Every Deck Maker document carries a copy of the schema it was made under, and the host moves
//! it to the installed app's schema only when that is a pure widening (`ops::upgrade`). On
//! 2026-12-10 a deploy added fields with constraints under objects the earlier schema left open
//! (inputs.documents[].production, inputs.rest_fresh, run.error.kind/segment, projection), and
//! every deck made before it refused its build result: "this document is on an older contract".
//!
//! `tests/fixtures/deck-maker-schema/` keeps a copy of each Deck Maker schema that documents in
//! use were made under. The schema in `app/templates/deck-maker/schema.json` must widen (or
//! equal) every one of them. When a release ships a new schema, add its copy here.

use std::path::PathBuf;

use clan_sdk::schema_compat::{compare, Compat};
use serde_json::Value;

fn read(p: &PathBuf) -> Value {
    serde_json::from_slice(&std::fs::read(p).unwrap_or_else(|e| panic!("{}: {e}", p.display())))
        .unwrap_or_else(|e| panic!("{}: {e}", p.display()))
}

#[test]
fn the_deck_maker_schema_widens_every_released_copy() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let current = read(&root.join("../../app/templates/deck-maker/schema.json"));
    let dir = root.join("tests/fixtures/deck-maker-schema");
    let mut seen = 0;
    let mut failures = Vec::new();
    let mut entries: Vec<_> = std::fs::read_dir(&dir)
        .unwrap()
        .flatten()
        .map(|e| e.path())
        .collect();
    entries.sort();
    for p in entries {
        if p.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        seen += 1;
        if let Compat::Breaks(reasons) = compare(&read(&p), &current) {
            failures.push(format!("{}:\n  {}", p.display(), reasons.join("\n  ")));
        }
    }
    assert!(
        seen >= 2,
        "no released Deck Maker schemas found in {}",
        dir.display()
    );
    assert!(
        failures.is_empty(),
        "the Deck Maker schema is not a widening of a released copy, so documents made under it \
         could no longer be written:\n{}",
        failures.join("\n")
    );
}
