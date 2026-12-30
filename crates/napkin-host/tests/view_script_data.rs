// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Text typed into a document cannot end the script the host writes the
//! document's data into (H1): a part holding `</script><script>…` or `<!--`
//! opens as text, and the view is handed exactly what the document holds.

use std::sync::Arc;

use clan_sdk::{ClanBuilder, ClanFile, CreateOptions};
use napkin_host::{DocId, FsStore, Session};
use serde_json::Value;

const HOSTILE: &str = "</script><script>document.title='X'</script>";
const COMMENT: &str = "<!-- <script>";
const LINES: &str = "one\u{2028}two\u{2029}three";
const MIXED: &str = "\"quoted\" 'single' & <b>bold</b> 🦀 Zoë";

/// The page a document is shown with, for a document whose data holds the
/// strings above.
fn page() -> String {
    let dir = tempfile::tempdir().unwrap();
    let id = DocId::from(dir.path().join("brief.clan"));
    let made = clan_sdk::create(CreateOptions {
        title: "Brief".into(),
        brief: "a brief".into(),
        document_type: None,
        no_render: false,
        schema: None,
    })
    .unwrap();
    let clan = ClanFile::from_bytes(made).unwrap();
    let mut b = ClanBuilder::new(clan.manifest().clone());
    for (path, entry) in clan.read_all_entries().unwrap() {
        if path != clan_sdk::MANIFEST_PATH && path != "shared/data.yaml" {
            b.add_entry(path, entry);
        }
    }
    let data = serde_yaml::to_string(&serde_json::json!({
        "project_name": HOSTILE,
        "notes": COMMENT,
        "lines": LINES,
        "mixed": MIXED,
    }))
    .unwrap();
    b.add_entry("shared/data.yaml", data.into_bytes());
    std::fs::write(id.as_str(), b.build().unwrap()).unwrap();

    let session = Session::new(Arc::new(FsStore::new(dir.path().to_path_buf())));
    session.open(id).unwrap();
    session.human_html().unwrap()
}

/// `window.__CLAN__` as the page sets it.
fn clan_of(page: &str) -> Value {
    let start = page.find("window.__CLAN__ = ").unwrap() + "window.__CLAN__ = ".len();
    let end = start + page[start..].find(";</script>").unwrap();
    serde_json::from_str(&page[start..end]).unwrap()
}

#[test]
fn a_part_holding_a_script_close_stays_text() {
    let page = page();
    assert!(!page.contains(HOSTILE), "the data closed the host's script");
    assert!(!page.contains(COMMENT));
    assert!(!page.contains("document.title='X'</script>"));
    // Exactly one script block carries the data, and it is whole.
    assert_eq!(page.matches("window.__CLAN__ = ").count(), 1);
    let data = &clan_of(&page)["data"];
    assert_eq!(data["project_name"], HOSTILE);
    assert_eq!(data["notes"], COMMENT);
    assert_eq!(data["lines"], LINES);
    assert_eq!(data["mixed"], MIXED);
}
