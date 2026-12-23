// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! What the PDF renderer is handed (features/pdf-renders-offline.clan): the
//! page without its outside links, and every outside host refused. A stand-in
//! renderer on PATH keeps the page and the arguments it was given. Its own
//! test binary: it sets PATH, which the other export tests also set.

#![cfg(all(unix, feature = "native"))]

use std::os::unix::fs::PermissionsExt;

use napkin_host::export::{render_pdf, write_temp_html};

#[test]
fn the_renderer_prints_a_page_that_links_nothing_outside() {
    let bin = tempfile::tempdir().unwrap();
    let out = tempfile::tempdir().unwrap();
    let seen = out.path().join("seen");
    std::fs::create_dir_all(&seen).unwrap();
    let script = format!(
        r#"#!/bin/sh
for a in "$@"; do
  echo "$a" >> "{seen}/args"
  case "$a" in
    --print-to-pdf=*) printf '%%PDF-1.4\n' > "${{a#--print-to-pdf=}}";;
    file://*) cp "${{a#file://}}" "{seen}/page.html";;
  esac
done
exit 0
"#,
        seen = seen.display()
    );
    let path = bin.path().join("chromium");
    std::fs::write(&path, script).unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    let was = std::env::var("PATH").unwrap_or_default();
    std::env::set_var("PATH", format!("{}:{was}", bin.path().display()));

    let html = write_temp_html(concat!(
        "<html><head>",
        r#"<link href="https://fonts.googleapis.com/css2?family=Geist&display=swap" rel="stylesheet" />"#,
        "<style>body{font-family:Geist}</style></head><body><p>Just Say OK</p></body></html>"
    ))
    .unwrap();
    let dest = out.path().join("brief.pdf");
    render_pdf(&html, dest.to_str().unwrap()).expect("rendered");

    let page = std::fs::read_to_string(seen.join("page.html")).unwrap();
    assert!(!page.contains("fonts.googleapis.com"), "{page}");
    assert!(page.contains("<p>Just Say OK</p>") && page.contains("font-family:Geist"));
    let args = std::fs::read_to_string(seen.join("args")).unwrap();
    assert!(
        args.lines()
            .any(|a| a.starts_with("--host-resolver-rules=MAP * ~NOTFOUND")),
        "every outside host is refused: {args}"
    );
    assert!(
        std::fs::read_to_string(&html)
            .unwrap()
            .contains("fonts.googleapis.com"),
        "the page the app sent is left as it was"
    );
}
