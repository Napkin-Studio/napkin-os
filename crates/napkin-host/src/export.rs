// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Export (HTML / PDF).
//!
//! HTML export is a copy of a composed standalone document; PDF is rendered
//! from that HTML by a headless browser (no HTML→PDF Rust dep). The composing
//! is [`crate::session::Session::compose_export`]; this module is the part that
//! puts bytes somewhere.

use std::io::Read;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use crate::error::{HostError, HostResult};

fn has_binary(name: &str) -> bool {
    std::env::var_os("PATH")
        .map(|paths| std::env::split_paths(&paths).any(|dir| dir.join(name).is_file()))
        .unwrap_or(false)
}

/// First available headless-capable browser for HTML→PDF, or None.
/// PATH names cover Linux; macOS GUI apps launch with a minimal PATH and
/// browsers live inside .app bundles, so absolute bundle paths are checked too.
pub fn find_pdf_renderer() -> Option<String> {
    let on_path = [
        "chromium",
        "chromium-browser",
        "google-chrome-stable",
        "google-chrome",
        "chrome",
        "brave",
        "microsoft-edge",
    ]
    .into_iter()
    .find(|b| has_binary(b))
    .map(|s| s.to_string());
    if on_path.is_some() {
        return on_path;
    }
    #[cfg(target_os = "macos")]
    for p in [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
        "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
        "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    ] {
        if std::path::Path::new(p).is_file() {
            return Some(p.to_string());
        }
    }
    None
}

/// The OS's legibility check, run in every export as it renders (in the PDF
/// renderer, and in the browser that opens an HTML export). A theme can leave
/// text the colour of what is behind it — an app's dark tokens on the white of
/// paper, a pale accent on white. Any text under 3:1 against its own background
/// is set to ink or white, whichever reads; nothing else is touched. The count
/// it fixed is left on `<html data-napkin-legible>`.
const LEGIBLE: &str = r#"<script data-napkin-legible>(function(){
function rgb(s){var m=/rgba?\(([^)]+)\)/.exec(s||'');if(!m)return null;var p=m[1].split(',').map(Number);return {r:p[0],g:p[1],b:p[2],a:p.length>3?p[3]:1};}
function lum(c){function f(v){v/=255;return v<=.03928?v/12.92:Math.pow((v+.055)/1.055,2.4);}return .2126*f(c.r)+.7152*f(c.g)+.0722*f(c.b);}
function bg(el){for(;el&&el.nodeType===1;el=el.parentElement){var cs=getComputedStyle(el);if(cs.backgroundImage&&cs.backgroundImage!=='none')return null;var c=rgb(cs.backgroundColor);if(c&&c.a>.5)return c;}return {r:255,g:255,b:255,a:1};}
function run(){var n=0,seen=[],w=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
while(w.nextNode()){var t=w.currentNode,el=t.parentElement;if(!el||!t.textContent.trim()||seen.indexOf(el)>=0)continue;seen.push(el);
var fg=rgb(getComputedStyle(el).color),b=bg(el);if(!fg||!b)continue;var x=lum(fg),y=lum(b);
if((Math.max(x,y)+.05)/(Math.min(x,y)+.05)<3){el.style.setProperty('color',y>.4?'#14161B':'#FFFFFF','important');n++;}}
document.documentElement.setAttribute('data-napkin-legible',String(n));}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',run);else run();
window.addEventListener('beforeprint',run);})();</script>"#;

/// The export with the legibility check spliced in before its last `</body>`
/// (an app's own strings can hold a `</body>` earlier on), or appended.
pub fn with_legibility_check(html: &str) -> String {
    match html.to_ascii_lowercase().rfind("</body>") {
        Some(i) => format!("{}{}{}", &html[..i], LEGIBLE, &html[i..]),
        None => format!("{html}{LEGIBLE}"),
    }
}

/// Write the export HTML to a persistent temp file (removed by [`finish_export`]),
/// with the legibility check in it.
pub fn write_temp_html(html: &str) -> HostResult<String> {
    use std::io::Write;
    let html = with_legibility_check(html);
    let tf = tempfile::Builder::new()
        .prefix("napkin-export-")
        .suffix(".html")
        .tempfile()
        .map_err(|e| HostError::internal(e.to_string()))?;
    let (mut file, path) = tf.keep().map_err(|e| HostError::internal(e.to_string()))?;
    file.write_all(html.as_bytes())
        .map_err(|e| HostError::internal(e.to_string()))?;
    Ok(path.display().to_string())
}

/// Write bytes given in base64 to a persistent temp file ending `suffix` (removed by [`finish_export`]): a file an app holds whole, such as a
/// deck's PowerPoint, which the app frame cannot download itself.
pub fn write_temp_bytes_b64(b64: &str, suffix: &str) -> HostResult<String> {
    use base64::Engine as _;
    use std::io::Write;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64.trim())
        .map_err(|_| HostError::bad_request("the file is not valid base64"))?;
    if bytes.is_empty() {
        return Err(HostError::bad_request("the file is empty"));
    }
    let tf = tempfile::Builder::new()
        .prefix("napkin-export-")
        .suffix(suffix)
        .tempfile()
        .map_err(|e| HostError::internal(e.to_string()))?;
    let (mut file, path) = tf.keep().map_err(|e| HostError::internal(e.to_string()))?;
    file.write_all(&bytes)
        .map_err(|e| HostError::internal(e.to_string()))?;
    Ok(path.display().to_string())
}

/// Write a file the app made itself (a JSON export) to a persistent temp file,
/// byte for byte: no legibility script, nothing added. Removed by [`finish_export`].
pub fn write_temp_raw(content: &str, suffix: &str) -> HostResult<String> {
    use std::io::Write;
    let tf = tempfile::Builder::new()
        .prefix("napkin-export-")
        .suffix(suffix)
        .tempfile()
        .map_err(|e| HostError::internal(e.to_string()))?;
    let (mut file, path) = tf.keep().map_err(|e| HostError::internal(e.to_string()))?;
    file.write_all(content.as_bytes())
        .map_err(|e| HostError::internal(e.to_string()))?;
    Ok(path.display().to_string())
}

/// Render `tmp_html` to a PDF at `dest` with a headless browser.
///
/// Chromium will not start without a home it can write its profile to, and
/// the server may run as a user that has none (the studio's image did, and
/// every PDF export failed). So each render gets its own temporary HOME and
/// profile, removed afterwards; renders never share one, so two exports at
/// once cannot lock each other out. What the renderer says on failure comes
/// back in the error.
///
/// A render always ends. The browser runs in its own process group and is
/// waited on directly, not through its stderr: children that outlive it
/// (Chrome's crashpad handler keeps the pipe open) would otherwise hold the
/// export for ever. Past the deadline (`NAPKIN_PDF_TIMEOUT_SECS`, 60 by
/// default) it is stopped, and after every render the whole group is
/// (features/pdf-export.clan: on GitHub's runners Chrome did both).
///
/// The page prints offline (features/pdf-renders-offline.clan): every outside
/// `<link>` is dropped from the copy the browser prints ([`offline_page`]),
/// and every outside host is refused. An export page linked Google Fonts, and
/// the virtual-time budget waits for the network to go quiet: 20 s and more
/// a page when Google answered, and the whole deadline when it stalled (UAT,
/// 2026-12-10: every brief PDF failed at 60 s). The fonts the apps link are
/// installed in the image instead, and nothing about a client's work leaves
/// the server while it is printed.
pub fn render_pdf(tmp_html: &str, dest: &str) -> HostResult<()> {
    let bin = find_pdf_renderer().ok_or_else(|| HostError::internal(
        "No PDF renderer found. Install 'chromium' (or Chrome), or export to HTML and print to PDF from your browser.",
    ))?;
    let home = tempfile::Builder::new()
        .prefix("napkin-pdf-")
        .tempdir()
        .map_err(|e| HostError::internal(format!("no room to render the PDF: {e}")))?;
    let page = std::fs::read_to_string(tmp_html)
        .map_err(|e| HostError::internal(format!("cannot read the page to print: {e}")))?;
    let printed = home.path().join("page.html");
    std::fs::write(&printed, a4_by_default(&offline_page(&page)))
        .map_err(|e| HostError::internal(format!("no room to render the PDF: {e}")))?;
    let timeout = std::env::var("NAPKIN_PDF_TIMEOUT_SECS")
        .ok()
        .and_then(|v| v.trim().parse::<u64>().ok())
        .filter(|s| *s > 0)
        .map_or(Duration::from_secs(60), Duration::from_secs);
    let mut cmd = Command::new(&bin);
    cmd.env("HOME", home.path())
        .env_remove("XDG_CONFIG_HOME")
        .env_remove("XDG_CACHE_HOME")
        .args([
            "--headless=new",
            "--disable-gpu",
            "--no-sandbox",
            // containers give /dev/shm 64 MB; Chromium needs more for a long page
            "--disable-dev-shm-usage",
            // nothing waits on a crash reporter that never exits
            "--disable-crash-reporter",
            "--disable-breakpad",
            // no calls home: the virtual-time budget waits for the network to
            // go quiet, and Chrome's own background traffic (GCM registration)
            // kept it busy until the deadline on GitHub's runners
            "--disable-background-networking",
            "--disable-component-update",
            "--disable-sync",
            "--no-first-run",
            "--no-default-browser-check",
            "--no-pdf-header-footer",
            "--run-all-compositor-stages-before-draw",
            "--virtual-time-budget=2500",
            // the page prints offline: no outside host resolves, so nothing waits on one
            "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost",
        ])
        .arg(format!(
            "--user-data-dir={}",
            home.path().join("profile").display()
        ))
        .arg(format!("--print-to-pdf={dest}"))
        .arg(format!("file://{}", printed.display()))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| HostError::internal(format!("failed to run {bin}: {e}")))?;
    // Read on the side, so the wait is on the browser and never on the pipe.
    let (tx, rx) = std::sync::mpsc::channel();
    if let Some(mut err) = child.stderr.take() {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = err.read_to_end(&mut buf);
            let _ = tx.send(buf);
        });
    }
    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(s)) => break Some(s),
            Ok(None) if Instant::now() >= deadline => break None,
            Ok(None) => std::thread::sleep(Duration::from_millis(50)),
            Err(e) => {
                stop_group(&mut child);
                return Err(HostError::internal(format!("waiting on {bin}: {e}")));
            }
        }
    };
    stop_group(&mut child);
    let said = renderer_said(&rx.recv_timeout(Duration::from_secs(2)).unwrap_or_default());
    let Some(status) = status else {
        return Err(HostError::internal(format!(
            "{bin} did not finish rendering the PDF within {}s and was stopped{said}",
            timeout.as_secs()
        )));
    };
    if !status.success() {
        return Err(HostError::internal(format!(
            "{bin} failed to render the PDF ({status}){said}"
        )));
    }
    if !std::path::Path::new(dest).exists() {
        return Err(HostError::internal(format!(
            "the renderer produced no PDF file{said}"
        )));
    }
    Ok(())
}

/// The page as the PDF renderer prints it: every `<link>` whose `href` is an
/// outside address (`http:`, `https:`, or protocol-relative `//`) is dropped —
/// a stylesheet, a preconnect, a preload — and everything else is kept as it
/// was, byte for byte. Local and inline links (`clan://`, a relative path,
/// `data:`) stay.
pub fn offline_page(html: &str) -> String {
    let lower = html.to_ascii_lowercase();
    let mut out = String::with_capacity(html.len());
    let mut at = 0;
    while let Some(found) = lower[at..].find("<link") {
        let start = at + found;
        // `<link` itself, not `<linkage>`: the name ends at a space, `/` or `>`.
        let after = lower.as_bytes().get(start + 5).copied();
        if !matches!(after, Some(b' ' | b'\t' | b'\n' | b'\r' | b'/' | b'>')) {
            out.push_str(&html[at..start + 5]);
            at = start + 5;
            continue;
        }
        let Some(len) = lower[start..].find('>') else {
            break;
        };
        let end = start + len + 1;
        out.push_str(&html[at..start]);
        if !links_outside(&lower[start..end]) {
            out.push_str(&html[start..end]);
        }
        at = end;
    }
    out.push_str(&html[at..]);
    out
}

/// The default sheet: A4, stated ahead of the page's own styles.
const A4_DEFAULT: &str = "<style data-napkin-page>@page{size:A4}</style>";

/// The page with A4 as its default paper. Chromium prints on US Letter unless
/// the page names a size, and research and the brief's text-only export named
/// only a margin (UAT, 2026-12-11: both came out Letter). The rule goes in
/// first, right after `<head …>` (or `<html …>`, or the doctype), so a page
/// that names its own size still wins: the later `@page` rule takes it.
pub fn a4_by_default(html: &str) -> String {
    let lower = html.to_ascii_lowercase();
    let after_tag = |name: &str| -> Option<usize> {
        let mut from = 0;
        while let Some(found) = lower[from..].find(name) {
            let start = from + found;
            let next = lower.as_bytes().get(start + name.len()).copied();
            if matches!(next, Some(b' ' | b'\t' | b'\n' | b'\r' | b'>')) {
                return lower[start..].find('>').map(|len| start + len + 1);
            }
            from = start + name.len();
        }
        None
    };
    let at = after_tag("<head")
        .or_else(|| after_tag("<html"))
        .or_else(|| after_tag("<!doctype"))
        .unwrap_or(0);
    format!("{}{A4_DEFAULT}{}", &html[..at], &html[at..])
}

/// Whether a `<link …>` tag (lower-cased) points outside the page.
fn links_outside(tag: &str) -> bool {
    let mut rest = tag;
    while let Some(i) = rest.find("href") {
        let before = rest[..i].chars().last();
        rest = &rest[i + 4..];
        if !matches!(before, Some(' ' | '\t' | '\n' | '\r')) {
            continue;
        }
        let v = rest.trim_start();
        let Some(v) = v.strip_prefix('=') else {
            continue;
        };
        let v = v.trim_start().trim_start_matches(['"', '\'']).trim_start();
        return v.starts_with("http:") || v.starts_with("https:") || v.starts_with("//");
    }
    false
}

/// End the renderer and everything it started. On Unix its group goes (it
/// leads one: `process_group(0)`), through the shell's own `kill`, which a
/// slim image has where `/bin/kill` may not be.
fn stop_group(child: &mut Child) {
    #[cfg(unix)]
    {
        let _ = Command::new("sh")
            .arg("-c")
            .arg(format!("kill -KILL -- -{} 2>/dev/null", child.id()))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// The last few lines the renderer wrote, for an error: enough to say why,
/// not a page of Chromium's chatter.
fn renderer_said(stderr: &[u8]) -> String {
    let text = String::from_utf8_lossy(stderr);
    let lines: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    if lines.is_empty() {
        return String::new();
    }
    let tail = lines[lines.len().saturating_sub(4)..].join(" | ");
    format!("; renderer said: {tail}")
}

/// Whether a stashed export is a finished PDF (written by
/// [`write_temp_bytes_b64`] with a `.pdf` suffix and starting `%PDF-`), not a
/// page to print.
pub fn is_pdf_file(path: &str) -> bool {
    use std::io::Read as _;
    if !path.ends_with(".pdf") {
        return false;
    }
    let mut head = [0u8; 5];
    std::fs::File::open(path)
        .and_then(|mut f| f.read_exact(&mut head))
        .map(|_| &head == b"%PDF-")
        .unwrap_or(false)
}

/// Finish an export the shell has a destination for. `html`, `pptx` and `json` → copy
/// the temp file; `pdf` → render it. The temp source is always cleaned up.
pub fn finish_export(kind: &str, tmp_html: &str, dest: &str) -> HostResult<String> {
    let result = match kind {
        "html" | "pptx" | "json" => std::fs::copy(tmp_html, dest)
            .map(|_| ())
            .map_err(|e| HostError::internal(e.to_string())),
        // a PDF the app handed over whole (`file: true` on /export) is saved as it is
        "pdf" if is_pdf_file(tmp_html) => std::fs::copy(tmp_html, dest)
            .map(|_| ())
            .map_err(|e| HostError::internal(e.to_string())),
        "pdf" => render_pdf(tmp_html, dest),
        other => Err(HostError::bad_request(format!(
            "unknown export kind '{other}'"
        ))),
    };
    let _ = std::fs::remove_file(tmp_html);
    result.map(|_| dest.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    // features/pdf-renders-offline: the printed page links nothing outside.
    #[test]
    fn a_pdf_the_app_handed_over_is_saved_as_it_is_never_printed() {
        use base64::Engine as _;
        let b64 = base64::engine::general_purpose::STANDARD.encode(b"%PDF-1.7 a deck");
        let tmp = write_temp_bytes_b64(&b64, ".pdf").unwrap();
        assert!(is_pdf_file(&tmp));
        let dest = tempfile::Builder::new().suffix(".pdf").tempfile().unwrap();
        let dest = dest.path().display().to_string();
        finish_export("pdf", &tmp, &dest).unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), b"%PDF-1.7 a deck");
        let page = write_temp_raw("<html>not a pdf</html>", ".html").unwrap();
        assert!(!is_pdf_file(&page));
        let _ = std::fs::remove_file(&page);
    }

    #[test]
    fn the_printed_page_drops_outside_links_and_keeps_the_rest() {
        let page = concat!(
            "<html><head>",
            r#"<link rel="preconnect" href="https://fonts.googleapis.com" />"#,
            r#"<LINK href='https://fonts.googleapis.com/css2?family=Geist&display=swap' rel=stylesheet>"#,
            r#"<link rel="preload" href="//cdn.example/x.woff2">"#,
            r#"<link rel="stylesheet" href="clan://localhost/assets/look.css">"#,
            r#"<link rel="icon" href="data:image/png;base64,AAAA">"#,
            r#"<link rel="stylesheet" href="look.css">"#,
            r#"<linkage>keep</linkage>"#,
            "</head><body><p>Brief</p></body></html>"
        );
        let out = offline_page(page);
        assert!(!out.contains("googleapis"), "{out}");
        assert!(!out.contains("cdn.example"), "{out}");
        for kept in [
            "clan://localhost/assets/look.css",
            "data:image/png;base64,AAAA",
            r#"href="look.css""#,
            "<linkage>keep</linkage>",
            "<p>Brief</p>",
        ] {
            assert!(out.contains(kept), "{kept} is kept: {out}");
        }
        assert_eq!(offline_page("<p>no links</p>"), "<p>no links</p>");
        assert_eq!(
            offline_page("<link"),
            "<link",
            "an unclosed tag is left alone"
        );
    }

    // features/pdf-a4-fonts: a page that names no paper prints on A4; one that does keeps its own.
    #[test]
    fn a_page_with_no_paper_size_prints_on_a4() {
        let page = r#"<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><style>@page{margin:16mm}</style></head><body><p>x</p></body></html>"#;
        let out = a4_by_default(page);
        let a4 = out.find("@page{size:A4}").expect("A4 is named");
        assert!(a4 > out.find("<head>").unwrap(), "inside the head: {out}");
        assert!(
            a4 < out.find("@page{margin:16mm}").unwrap(),
            "ahead of the page's own styles"
        );
        assert!(
            out.starts_with("<!DOCTYPE html>"),
            "the doctype stays first (no quirks mode)"
        );
        assert!(out.ends_with("<p>x</p></body></html>"));
        let bare = a4_by_default("<p>x</p>");
        assert_eq!(bare, format!("{A4_DEFAULT}<p>x</p>"));
        let no_head = a4_by_default("<!doctype html><HTML><body>x</body></HTML>");
        assert_eq!(
            no_head,
            format!("<!doctype html><HTML>{A4_DEFAULT}<body>x</body></HTML>")
        );
        // `<header>` is not `<head>`
        let header = a4_by_default("<html><body><header>h</header></body></html>");
        assert!(
            header.starts_with(&format!("<html>{A4_DEFAULT}")),
            "{header}"
        );
    }

    #[test]
    fn a_page_that_names_its_paper_keeps_it() {
        let page =
            "<html><head><style>@page{size:letter landscape}</style></head><body>x</body></html>";
        let out = a4_by_default(page);
        assert!(
            out.find("@page{size:A4}").unwrap() < out.find("@page{size:letter landscape}").unwrap(),
            "the page's own size comes later and wins: {out}"
        );
        assert!(out.contains("@page{size:letter landscape}"));
    }

    #[test]
    fn the_legibility_check_goes_before_the_last_body_close() {
        let html = "<html><body><script>var s='</body>';</script><p>x</p></BODY></html>";
        let out = with_legibility_check(html);
        let at = out.find("data-napkin-legible").unwrap();
        assert!(
            at > out.find("<p>x</p>").unwrap(),
            "after the content, not at an app's '</body>' string"
        );
        assert!(out.ends_with("</BODY></html>"));
        assert!(with_legibility_check("<p>no body</p>").contains("data-napkin-legible"));
    }
}
