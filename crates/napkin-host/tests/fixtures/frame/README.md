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

Re-recorded the 60 authored pages on 2026-12-08, when the structured bridge
began sending what a page read (`read`), reading the document again after a
write held as a second version, and following other people's writes for a page
that asks (features/multi-user-sync.clan, the field picker). Each authored page
grew by exactly 2094 bytes, the bridge's change; the legacy pages did not move.
