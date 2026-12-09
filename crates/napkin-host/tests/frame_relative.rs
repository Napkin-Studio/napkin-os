// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The web page that holds no token ([`Reach::Relative`],
//! features/slim-raw-copy.clan, the frame cache): one page serves every token
//! for a document, so napkin-web can compose it once per version and keep it.
//!
//! It must be the `web` page of `tests/frame_golden.rs` in every byte but the
//! base: `clan://` rewritten to `.` instead of the token URL, and the shim told
//! to read its base from the frame's own address. `expected-relative.json`
//! holds the 40 pages' SHA-256 and length (5 inputs × 2 models × capture ×
//! theme), as `expected.json` does for the other reaches. Re-record them, on
//! purpose, with `FRAME_GOLDEN_RECORD=1`.

use std::collections::BTreeMap;
use std::io::Read;
use std::path::{Path, PathBuf};

use napkin_host::frame::{compose, FrameOptions, Reach, RenderModel, Theme};
use serde_json::{json, Value};

const INPUTS: [&str; 5] = ["brief", "edge", "fragment", "nobody", "research"];
const ORIGIN: &str = "https://napkin.test/s/no-token";

fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/frame")
}

fn input(name: &str) -> String {
    let dir = fixtures();
    let plain = dir.join(format!("{name}.html"));
    if plain.exists() {
        return std::fs::read_to_string(plain).unwrap();
    }
    let gz = std::fs::read(dir.join(format!("{name}.html.gz"))).unwrap();
    let mut out = String::new();
    flate2::read::GzDecoder::new(&gz[..])
        .read_to_string(&mut out)
        .unwrap();
    out
}

/// The shim as the composer puts it in a page, with `base` for its marker.
fn shim(base: &str) -> String {
    let file = std::fs::read_to_string(
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../app/src/shell/bridge/webShim.js"),
    )
    .unwrap();
    let mut body = file.as_str();
    while body.starts_with("//") {
        body = &body[body.find('\n').unwrap() + 1..];
    }
    format!(
        "<script>{}</script>",
        body.replacen("\"__CLAN_ORIGIN__\"", base, 1)
    )
}

/// Every case: (`name/model/capture/theme`, options for `reach`).
fn cases(reach: impl Fn() -> Reach) -> Vec<(String, &'static str, FrameOptions)> {
    let mut out = Vec::new();
    for name in INPUTS {
        for model in [RenderModel::Authored, RenderModel::Legacy] {
            for capture in [false, true] {
                for theme in [Theme::Light, Theme::Dark] {
                    let case = format!(
                        "{name}/web-relative/{}/{}/{}",
                        model.as_str(),
                        if capture { "capture" } else { "plain" },
                        theme.as_str()
                    );
                    let opts = FrameOptions {
                        model,
                        capture,
                        theme,
                        reach: reach(),
                    };
                    out.push((case, name, opts));
                }
            }
        }
    }
    out
}

#[test]
fn the_relative_page_is_the_web_page_with_a_relative_base() {
    let relative_shim = shim("\"\"");
    let origin_shim = shim(&format!("\"{ORIGIN}\""));
    let mut inputs = BTreeMap::new();
    for (case, name, opts) in cases(|| Reach::Relative) {
        let html = inputs.entry(name).or_insert_with(|| input(name));
        let page = compose(html, &opts);
        let web = compose(
            html,
            &FrameOptions {
                reach: Reach::Origin(ORIGIN.into()),
                ..opts.clone()
            },
        );

        assert_eq!(page.matches(&relative_shim).count(), 1, "{case}: one shim");
        for gone in [
            "clan://localhost",
            "http://clan.localhost",
            "__CLAN_ORIGIN__",
        ] {
            assert!(!page.contains(gone), "{case} still holds {gone}");
        }
        assert_eq!(
            page.replacen(&relative_shim, "", 1),
            web.replacen(&origin_shim, "", 1).replace(ORIGIN, "."),
            "{case}: differs from the web page in more than its base"
        );
    }
}

#[test]
fn compose_makes_the_recorded_relative_pages() {
    let file = fixtures().join("expected-relative.json");
    let record = std::env::var_os("FRAME_GOLDEN_RECORD").is_some();
    let expected: Value = if record {
        json!({ "cases": {} })
    } else {
        serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap()
    };

    let mut got = serde_json::Map::new();
    let mut wrong = Vec::new();
    let mut inputs = BTreeMap::new();
    let out = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../target/frame-golden");
    for (case, name, opts) in cases(|| Reach::Relative) {
        let html = inputs.entry(name).or_insert_with(|| input(name));
        let page = compose(html, &opts);
        let sha = clan_sdk::hash::sha256_hex(page.as_bytes());
        let want = &expected["cases"][&case];
        if !record
            && (want["sha256"].as_str() != Some(sha.as_str())
                || want["len"].as_u64() != Some(page.len() as u64))
        {
            std::fs::create_dir_all(&out).unwrap();
            std::fs::write(out.join(format!("{}.html", case.replace('/', "."))), &page).unwrap();
            wrong.push(format!(
                "{case} ({} bytes, want {})",
                page.len(),
                want["len"]
            ));
        }
        got.insert(case, json!({ "sha256": sha, "len": page.len() }));
    }
    assert_eq!(got.len(), 40, "5 inputs × 2 models × capture × theme");
    if record {
        let text = serde_json::to_string_pretty(&json!({ "cases": got })).unwrap();
        std::fs::write(&file, text + "\n").unwrap();
        return;
    }
    assert_eq!(
        expected["cases"].as_object().map(|c| c.len()),
        Some(40),
        "expected-relative.json holds every case"
    );
    assert!(
        wrong.is_empty(),
        "{} of 40 relative pages differ from the record (written to {}):\n  {}",
        wrong.len(),
        out.display(),
        wrong.join("\n  ")
    );
}
