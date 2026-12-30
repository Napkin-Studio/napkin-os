# Frame composition golden

The pages the shell composed for an app frame before the composition moved to
`napkin_host::frame::compose` (features/doc-open-direct.clan). `expected.json`
holds the SHA-256 and length of each page; `tests/frame_golden.rs` composes the
same inputs in Rust and asks for the same bytes.

- `research.html.gz`, `brief.html.gz`: the human view of the Research Tool's
  example document and of Brief Maker, as `Session::human_html` served them.
- `fragment.html`: a legacy view with no `<html>` (the shell's wrapper).
- `edge.html`: leading space, upper-case tags, a scheme already stamped, and a
  `</body>` inside a script string.
- `nobody.html`: a page with no `</body>` and no `<body>`.

Each input is composed for every host's last pass (web: the `clan://` rewrite
and fetch shim for origin `https://napkin.test/s/no-token`; desktop: none;
device: the CSP and the rpc shim), render model, dogfood capture and theme.

Generated once, by `app/scripts/frame-golden.mjs` (in the history of
features/doc-open-direct: `git log --diff-filter=D -- app/scripts/frame-golden.mjs`),
from the TypeScript composition as it then stood. That TypeScript is gone with
it; these hashes are the record of what it made.

Re-recorded since, on purpose: the 40 `web` pages on 2026-11-12, when the web
fetch shim learned to ask the shell for a new token after a stale one
(features/stale-token-and-menus.clan). The desktop and device pages are the
originals.

Re-recorded again, all 120 pages, on 2026-11-12, when both edit bridges
stopped polling `clan://edit-mode` and took edit mode from the shell's
`clan:edit-mode` message instead (features/edit-mode-pushed.clan). Each page
grew by exactly its bridge's change: 1105 bytes for the authored pages, 212
for the legacy ones; nothing else moved.

Re-recorded the 60 authored pages on 2026-11-25, when the structured bridge's
`patchData` began merging a patch into the page's data as the host merges it
(a JSON merge patch; acceptance A31: "Edit beats" wiped the Deck's gate on the
page). Each authored page grew by exactly 804 bytes, the bridge's change; the
legacy pages did not move.

Re-recorded the 60 authored pages on 2026-12-04, when the structured bridge's
`patchData` began passing the app's `targets` and `cites` to `/patch-data`
(features/ideation-board.clan: a person's write names the leaf it set, so an
agent step can tell which paths that person holds). Each authored page grew by
exactly 432 bytes, the bridge's change; the legacy pages did not move.

Re-recorded the 60 authored pages on 2026-12-06, when the structured bridge's
`patchData` began forwarding `append_keys` to the host and adding those arrays'
entries on the page's copy as the host does (the Deck's edit log: a stale tab
dropped another tab's edits). Each authored page grew by exactly 1343 bytes,
the bridge's change; the legacy pages did not move.

Re-recorded the 40 `web` pages on 2026-12-09, when the web fetch shim learned
to read its base from the frame's own address when given none, and to send a
`./…` call to the current token after a renewal (features/slim-raw-copy.clan,
the frame cache). Each web page grew by exactly 131 bytes, the shim's change;
the desktop and device pages did not move.

`expected-relative.json` holds the 40 `web-relative` pages (`Reach::Relative`:
the web page with `clan://` rewritten to `.`, so the same bytes serve every
token), recorded the same day by `tests/frame_relative.rs` with
`FRAME_GOLDEN_RECORD=1`. That test also holds each to the `web` page with only
its base changed.

Re-recorded the 60 authored pages on 2026-12-10, when the structured bridge
began reading the document again (`GET /data`) before it passes on the shell's
`clan:dataupdated`, so an app's copy is current after a link or a client's
answer (features/shell-change-refreshes-page.clan). Each authored page grew by
exactly 1048 bytes, the bridge's change (and the 20 authored pages of
`expected-relative.json` with them); the legacy pages did not move.

Re-recorded the 60 authored pages on 2026-12-11, when the structured bridge's `exportDoc`
learned to pass a finished file through (`opts.file`: the deck's own PDF is saved as it is,
never printed again; UAT G3/G4 PDF export hang). Each authored page grew by exactly 206 bytes,
the bridge's change; the legacy pages did not move.

Re-recorded the 60 authored pages (and the 20 authored relative pages) on 2026-12-11, when the structured bridge
posted `clan:export-asked` before each export, so only the tab that asked claims the file (UAT RT3: two
tabs on one deck lost the PowerPoint). Each authored page grew by exactly 371 bytes; the legacy pages did not move.
