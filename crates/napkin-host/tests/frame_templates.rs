// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Every app's real page works when the frame page holds no token
//! ([`Reach::Relative`], features/slim-raw-copy.clan, the frame cache).
//!
//! `tests/frame_relative.rs` proves the relative page on the recorded
//! fixtures. This composes the pages the apps ship today, as their builders
//! put them together (`crates/clan-sdk/examples/make_*.rs`): Brief Maker,
//! Research Tool, Deck Maker, Ideation, Brand Clan and Production. A relative
//! base works only where the page reaches the host through `fetch` (which the
//! shim rebases) or through a URL the browser resolves against the page's own
//! address; an app that needed an absolute base (`new URL(base)`, a socket, an
//! `XMLHttpRequest` the shim does not patch) would fail here first, and the
//! frame cache would have to fall back to substituting the token per request.

use std::path::{Path, PathBuf};

use base64::Engine;
use clan_sdk::{create, ClanFile, CreateOptions};
use napkin_host::frame::{compose, FrameOptions, Reach, RenderModel, Theme};

const ORIGIN: &str = "https://napkin.test/s/no-token";

fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

fn templates() -> PathBuf {
    root().join("app/templates")
}

fn read(path: &Path) -> String {
    std::fs::read_to_string(path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}

/// A template's `index.html` with its shared parts put in at their markers,
/// as `crates/clan-sdk/examples/shared/app_ui.rs` does.
fn spliced(app: &str) -> String {
    let t = templates();
    let mut html = read(&t.join(app).join("index.html"));
    let sphere: String = [
        "finish.js",
        "scene.js",
        "agent-view.js",
        "extra.js",
        "roles.js",
    ]
    .iter()
    .map(|f| read(&t.join("shared/agent-sphere").join(f)) + "\n")
    .collect();
    let canvas = t.join("shared/canvas-engine.gen.js");
    let parts = [
        (
            "<!-- @napkin:clan-fields -->",
            read(&t.join("shared/clan-fields.html"))
                .trim_end()
                .to_string(),
        ),
        (
            "<!-- @napkin:source-card -->",
            read(&t.join("shared/source-card.html"))
                .trim_end()
                .to_string(),
        ),
        (
            "<!-- @napkin:agent-sphere -->",
            format!("<script>\n{sphere}</script>"),
        ),
        (
            "<!-- @napkin:canvas-engine -->",
            format!(
                "<script id=\"canvas-engine\">\n{}\n</script>",
                if canvas.exists() {
                    read(&canvas).trim_end().to_string()
                } else {
                    String::new()
                }
            ),
        ),
    ];
    for (marker, part) in parts {
        html = html.replacen(marker, &part, 1);
    }
    html
}

/// Brand Clan's page: the view `clan create` renders from its schema
/// (`make_brand_clan.rs`). The shell shows a Brand Clan in its own screen
/// (`app/src/shell/nui/brandClans`), so this short page is all a frame of one
/// would hold.
fn brand_clan() -> String {
    let bytes = create(CreateOptions {
        title: "Brand Clan".into(),
        brief: "Template app: the Brand Bible of one look of one client's brand".into(),
        document_type: None,
        no_render: false,
        schema: Some(read(&templates().join("brand-clan/schema.json"))),
    })
    .unwrap();
    ClanFile::from_bytes(bytes)
        .unwrap()
        .read_entry_string("human/index.html")
        .unwrap()
}

/// Production's page: the Production Tool's own template, as
/// `make_production.rs` decodes it from the clan store's generated module.
fn production() -> String {
    let ts = read(&root().join("production-tool/clan-store/src/app-template.gen.ts"));
    let marker = "export const APP_TEMPLATE_BASE64 =";
    let rest = &ts[ts.find(marker).expect("APP_TEMPLATE_BASE64") + marker.len()..];
    let open = rest.find('\'').unwrap() + 1;
    let close = open + rest[open..].find('\'').unwrap();
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(&rest[open..close])
        .unwrap();
    let clan = ClanFile::from_bytes(bytes).unwrap();
    let entry = clan
        .manifest()
        .app
        .as_ref()
        .map(|a| a.entry.clone())
        .unwrap_or_else(|| "human/index.html".into());
    clan.read_entry_string(&entry).unwrap()
}

fn pages() -> Vec<(&'static str, String)> {
    vec![
        ("brief", spliced("brief-maker")),
        ("research", spliced("campaign-research")),
        ("deck", spliced("deck-maker")),
        ("ideation", spliced("ideation")),
        ("brand", brand_clan()),
        ("production", production()),
    ]
}

/// The shim as the composer puts it in a page, with `base` for its marker.
fn shim(base: &str) -> String {
    let file = read(&root().join("app/src/shell/bridge/webShim.js"));
    let mut body = file.as_str();
    while body.starts_with("//") {
        body = &body[body.find('\n').unwrap() + 1..];
    }
    format!(
        "<script>{}</script>",
        body.replacen("\"__CLAN_ORIGIN__\"", base, 1)
    )
}

#[test]
fn every_app_page_works_with_a_relative_base() {
    let relative_shim = shim("\"\"");
    let origin_shim = shim(&format!("\"{ORIGIN}\""));
    for (app, html) in pages() {
        // The page is an app's, not an empty stand-in.
        let floor = match app {
            "brand" => 100,
            // The tool's summary page: a Production document opens at
            // /production, not in the shell.
            "production" => 1000,
            _ => 10_000,
        };
        assert!(html.len() > floor, "{app}: {} bytes", html.len());

        // Where the app names the host, a path or the end of the string
        // follows: `.` then stands for the page's own address, as a path's
        // start or as a base the app adds a `/route` to.
        for host in ["clan://localhost", "http://clan.localhost"] {
            for (at, _) in html.match_indices(host) {
                let next = html[at + host.len()..].chars().next();
                assert!(
                    matches!(next, Some('/' | '\'' | '"' | '`')),
                    "{app}: {host} followed by {next:?} at byte {at}"
                );
            }
        }
        // Nothing that needs an absolute base, or that the shim does not
        // rebase after a renewed token.
        for absolute in [
            "new URL(",
            "XMLHttpRequest",
            "WebSocket(",
            "EventSource(",
            "sendBeacon(",
            "<base ",
        ] {
            assert!(!html.contains(absolute), "{app} uses {absolute}");
        }

        for model in [RenderModel::Authored, RenderModel::Legacy] {
            for capture in [false, true] {
                let opts = FrameOptions {
                    model,
                    capture,
                    theme: Theme::Dark,
                    reach: Reach::Relative,
                };
                let case = format!("{app}/{}/{capture}", model.as_str());
                let page = compose(&html, &opts);
                assert_eq!(page.matches(&relative_shim).count(), 1, "{case}: one shim");
                for gone in [
                    "clan://localhost",
                    "http://clan.localhost",
                    "__CLAN_ORIGIN__",
                    "/s/",
                ] {
                    assert!(!page.contains(gone), "{case} still holds {gone}");
                }
                assert!(page.contains("data-color-scheme=\"dark\""), "{case}");

                // The token page, with its base made relative, is this page.
                let web = compose(
                    &html,
                    &FrameOptions {
                        reach: Reach::Origin(ORIGIN.into()),
                        ..opts.clone()
                    },
                );
                assert_eq!(
                    page.replacen(&relative_shim, "", 1),
                    web.replacen(&origin_shim, "", 1).replace(ORIGIN, "."),
                    "{case}: differs from the token page in more than its base"
                );
            }
        }
    }
}
