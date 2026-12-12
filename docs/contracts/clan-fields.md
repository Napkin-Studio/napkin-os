# Contract 5 — the OS's fields

The components every Napkin app shows recorded data with, and the vocabulary an
agent lays a report out in. One snippet, `app/templates/shared/clan-fields.html`,
spliced into a template at `<!-- @napkin:clan-fields -->` by the packer, after
the agent figures. Owner direction, 2026-09-28: the agent composes freely; the
OS keeps every figure traceable and reviewable.

## 1. The rule

**What a field is, and what it asks of a person, is the record's — never the
tag's.** An agent chooses how a thing looks (`as="big"`, where it sits, what it
is next to). Whether it needs a person's check, shows two disagreeing sources,
is struck through or is confidential comes from the document: the projection
(`projection.pins`, `.findings`, `.sources`), `selection.contested`,
`selection.gaps`, `passages`, `capture.items`, `materials`, and the host's
decision view (`clan://decisions`). A document spun off from another also
reads each `upstream.<id>.selection.contested` (Contract 4 §5). A plain
`<clan-field>` around an unverified finding still asks for a check.

What needs a person is the host's list (`/decisions`, `attention` with
`blocks_lock`), shown by `<clan-tray>` whatever the layout shows. An item the
layout leaves out is listed as such and opens in the drawer.

## 2. Elements

| Element | Attributes | Shows |
|---|---|---|
| `<clan-field ref>` | `as`: `inline` (default) · `big` · `stat` · `cell` · `claim`; `caption` | A pin (`f_…`): its value, formatted from its unit, and its source. A finding (`fi_…`): its statement. A contest (`ct_…`): both values while open, the pick once resolved. A passage, capture item or material (§2.1). A data path: its value and where it came from (§6). |
| `<clan-cite refs>` | | A sentence's evidence when it states no figure of its own: who says so ("Retail Pulse +1"); opens the list of what it rests on. |
| `<clan-chart refs kind>` | `kind`: `bar` · `line` · `stack`; `title`, `labels` (comma list), `rest` (stack: the unmeasured remainder, drawn without a number), `compact` | Only pins with a number. A ref that is not one is named in the footer, never drawn. |
| `<clan-quote ref>` | `source` (a `src_` id; default the pin's first) | The pin's verbatim quote from that source. |
| `<clan-gap ref>` | | A `selection.gaps` entry: what was looked for and where. |
| `<clan-sources>` | `title` | Every source the document carries, with how many facts each backs. |
| `<clan-tray>` | `noun`: what the lock button names (default `report`: "Lock report"; `noun="brief"`: "Lock brief") | What needs a person, and the lock. |

### 2.1 Refs

*Changed 2026-09-29.* Brief Maker's parts are bare values in
`shared/data.yaml` (`insight`, not `campaign.insight`), cited by passages,
capture items and materials as well as pins and findings, and a brief can
carry its research's contests. The ref grammar did not cover any of these: a
path needed a dot, and `psg_`, `cap_`, `mat_` and carried contests did not
resolve. A ref is read in this order, first match:

1. By prefix: `f_` pin · `fi_` finding · `ct_` contest · `gap_` gap · `src_`
   source · `psg_` passage · `cap_` capture item · `mat_` material · `cite:`
   a cite list.
2. Otherwise a **data path**: `^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*$` — one
   segment or more (`insight`, `objectives.commercial`). A path whose first
   segment is `projection` or `upstream` is host-written, not a field, and is
   shown as missing.
3. Anything else is shown as missing.

What the new refs show:

| Ref | Resolves in | Shows | Drawer | Decisions |
|---|---|---|---|---|
| `psg_…` | `data.passages` | Its `citation` | The text, source, pack, scope (house or agency), licence and when it was retrieved | None: a passage is precedent, not the document's evidence |
| `cap_…` | `data.capture.items` | Its value; a `fact` with its verbatim `quote`, an `assumption` marked "assumed" | The quote, and the material it is from | None: a person edits the field that uses it |
| `mat_…` | `data.materials` | Its name and kind | When it arrived, its licence, whether it was read or transcribed | Confidential… (`/classify` on `materials[<id>]`) |
| `ct_…` | `data.selection.contested`, then each `data.upstream.<id>.selection.contested` | As before | A carried contest says **carried from upstream** | Use this value: `/resolve`, which settles it in this document (Contract 4 §8.1) |

### 2.2 Lines as fields

*Added 2026-11-09 (owner: every line has a source, and every one is clickable).*
A line of a document is a field too. The app draws its words inside
`<clan-field ref as keep>`; the field leaves them and makes them a target
(hover wash, pointer, Enter). Without `keep` it draws the record's words.

| Ref | Kind | The line |
|---|---|---|
| `report.headline` | `answer` | the report's headline and summary as one answer |
| `report.summary[i]`, `report.sections[<id>].blocks[i]` | `line` | one summary line, one paragraph |
| `<path>[i]` | `item` | one line of a list part (`mandatories[0]`) |
| `chart:<ref>,<ref>` | `chart` | a `<clan-chart>` clicked off its bars; a bar is its pin |
| a `selection.gaps` id, any prefix | `gap` | a gap (research writes `g_…`) |

`ClanFields.card(ref, el)` draws the line's view (the mock's `vAnswer`,
`vClaim`, `vFinding`) for these kinds and for a finding: what it cites, its
kind and certainty, both derived from the cites (a finding restated, a
figure quoted as written or contested then resolved, an inference no source
says), never asked of a model. Links in a view are `data-clf-go`; an app that
shows them itself cancels `clan:cardgo {ref, drawer}`. The host's `/cite`
reads an address by position as well as by id, and answers a line's `cites`.

`ClanFields.open(ref)` draws the same views (2026-12-10,
features/points-open-in-new-card): a line, a finding or a gap is the card's
view in an app's Booth (`setPanelHost`) and in the drawer alike, and a fact,
source, capture, passage or file is the inspector's view in both. A
finding's "Verify or reject…" opens a review step, the point and the "Is this
right?" form alone, and returns to the finding's card once it is recorded.
Contests, a field's "where it came from" and cite lists keep their own views
until they have a design.

Every element opens the evidence drawer: the value, the verbatim quote with the
figure marked, the source's record and link, the decisions recorded on it, and
the element the agent wrote. A pin whose source record is not in the document
(pinned before sources travelled) says so.

## 3. Decisions

Each is one host route (Contract 4 §8); the reply carries the document as it
now stands, which replaces `window.__CLAN__.data` and fires `clan:dataupdated`.

| In the drawer | Route |
|---|---|
| Looks right / It's wrong… (a pin) | `/verdict` good / bad (bad needs a reason) |
| Verify (a finding) | `/verify` — recorded in this document; shared with the agency once the client accepts the work |
| Reject (a finding) | `/verdict` bad on `findings[id]` (reason required) |
| Use this value (a contest) | `/resolve` (reason required) |
| Confidential… | `/classify` — why; `model: true`, `export: true`, `corpus: false` and `no_rag`, `no_layers`, `no_training`, `no_evals` all `true` (kept out of Napkin's own RAG, layers, training and evals; models may still read it; the client sees it: os-layer §4 C4, the split mark 2026-11-29). The "agents may read it" choice is withdrawn |
| Use the proposal (a data path, §6) | `/edit {path, value: <proposed_value>, rationale: "Used proposal <decision id>"}` |
| Lock <noun> (the tray) | `/approve` — disabled while the tray lists anything |

A locked document offers no decisions. **Locked** means an `approve` in
`/decisions`, not superseded, whose targets include this document's id
(Contract 4 §7.1). A carried `approve` — the parent's, it targets the parent —
is history, not the lock: a brief spun off from a locked research document
is born open. *Changed 2026-09-29:* the tray counted any live `approve`, so
every such child was shown locked, and its button said "Lock report" in every
app; `noun` names the thing locked.

## 4. What an agent may write

Text, the elements above, and: `section div header footer article aside h1 h2
h3 p span strong em b i small br hr ol ul li table thead tbody tr td th figure
figcaption blockquote`. Attributes: `class` (only `cl-*` and `compact`), the
element attributes above, `colspan`, `rowspan`, `data-tone`. Everything else —
script, style, links, images, event handlers, `style=` — is dropped whole, at
render (`ClanFields.layout`), whatever the writer checked before.

The layout vocabulary: `cl-report` (the page), `cl-head` (`compact`),
`cl-eyebrow`, `cl-title`, `cl-dek`, `cl-nums`, `cl-cols`, `cl-split`,
`cl-grid`, `cl-prose`, `cl-figure`, `cl-cap`, `cl-label`, `cl-band`
(`data-tone="soft"`), `cl-block`, `cl-callout`, `cl-row`, `cl-table`,
`cl-list`, `cl-foot`.

## 5. API

`ClanFields.mount(el, html)` sanitises and mounts a layout; `.refresh()`
re-renders every element from the record; `.reload()` re-reads the decision
view first; `.open(ref)` opens the drawer; `.format(pin)`, `.label(pin)`.

The source card (Contract 4 §8.3): `.card(ref, el)` renders the card for
`ref` into `el` and resolves with what the host said (null when it could not
be asked); `.cards(refs)` is the same lookup without the markup. Every ref
asked for in one tick goes in one `POST /cite`, and a card is kept per ref
until the document's version changes. The card shows the kind, the origin,
the latest review verdict, the value and words, where it was carried from,
the source's link, publisher, date and tier, and every review under
**Record**; its buttons open the drawer and, for a carried item, the original
document (`POST /open`). The drawer shows the same card, compact (no value or
words, which it shows itself), at its top: one renderer. `.stack()` is the
drawer's trail, oldest first, as `[{ref, label}]`, for an inspector's
breadcrumbs.

## 6. Edit mode

The shell's **Edit** button (every authored app) turns edit mode on; the edit
bridge announces it in the frame as `clan:editmode`. Then:

- A `<clan-field ref="campaign.problem">` — any data path, `insight`
  included — is a value a person owns. It shows its value and where it came
  from ("from your material", "proposed", "you said"); in edit mode a click
  edits it in place (text, a comma-separated list, a named thing), saved
  through `/edit`. Values with more structure keep the app's own rendering.
- **Where it came from.** An envelope (`{value, origin, …}`) says so itself,
  as today. A bare value takes it from the path's **current writing
  decision**: the newest decision in `/decisions` that wrote the path
  (`napkin.middleware/1` §10.5's rule), not superseded and not a `propose`.

  | Current writing decision | Shown |
  |---|---|
  | action `extract` | from your material |
  | action `draft` or `regenerate` | drafted by the agent |
  | action `seed` | from upstream |
  | a person's (`actor` `human:…`) | you said (the viewer) · <name> said |
  | none | nothing |

  *Changed 2026-09-29:* only envelopes carried provenance, so a brief field
  showed none.
- **A proposal.** When a `propose` decision on the path, not superseded, is
  newer than its current writing decision and its `proposed_value` differs
  from the value, the field is marked "proposed" and the drawer shows the
  proposal with its reasoning and **Use the proposal** (§3). Ignoring it
  writes nothing; the offer stays until the field is next written.
  *Changed 2026-09-29:* the middleware recorded proposals for human-held
  fields (`napkin.middleware/1` §10.5) and no field offered them.
- A pin is **corrected**, never overwritten: "Correct it…" takes the right
  value, where it comes from and why, through `/correct`. The field then
  shows the new value, marked updated; the old one stays on record.
- Wording is rewritten in place. Any element marked `data-clan-text="<key>"`
  is editable text; a layout's headings, paragraphs, list items, captions and
  cells are marked when it is mounted (`report:<layout hash>:b<n>`). The
  person's wording is kept in `shared/edits.yaml` by key, through
  `/edit-text` — not the data, so it works for any app and any document — and
  the page shows it in place of its own, sanitised like a layout. Fields
  inside a sentence stay live. On a refresh the agent is sent the person's
  wording and told to keep it. An empty edit puts the original back.
- Findings are verified or rejected; contests are resolved. Neither is edited.

Every edit is the person's pinned decision: a job proposes around it and
never writes over it.

## 7. The shell and the app

The OS's decision panel (`app/src/shell/decisions/`) talks to the app frame
with three messages, all `postMessage` between the shell and its own frame:

- `clan:open {ref, path}` — show one thing. A pin, finding, contest, gap or
  source opens in the evidence drawer; anything else is dispatched to the app
  as `clan:focus {path}`, for it to scroll to.
- `clan:can-run {tasks}` (app → shell, also on `clan:can-run?`) — the tasks
  the app runs when asked. The panel offers "Research again", "Research a
  skipped lens", "Redo the audience" or "Write the report again" only for
  these, so no button does nothing.
- `clan:run {task, input}` — run one, as the app's own action would.

The app also says what the OS bar should show, so it need not draw a second
bar of its own (`app/src/shell/appBar.ts`, features/app-bar-actions.clan):

- `clan:bar {v: 1, items}` (app → shell, also on `clan:bar?`) — the whole list,
  each time it changes; the shell draws it and keeps nothing else. An item is
  `{kind: 'button', id, label, primary?, disabled?, title?, menu?, stays?}` (`menu`: up to
  6 `{id, label, title?}` choices the button opens, "Save · PDF ▾"; a choice sends
  its own id, ids unique across the bar; past the two shown, choices go into More;
  `stays: true`: pressing it changes it in place, a confirm step such as "Draft it
  again" → "Click again to redraft", so a menu holding it stays open),
  `{kind: 'chip', label, tone?: 'ok' | 'warn', title?}` (a read-only fact) or
  `{kind: 'status', label, tone?: 'ok' | 'warn', locked?}` (the document's
  state in the app's own words: "Draft", "Ready to lock"; the OS bar's app slot
  shows it in its pill, in place of the one the shell words from the lock).
  Text only, never markup; a label is at most 28 characters; at most 10
  buttons, 4 chips and 1 status; ids are unique strings. An item the bar would
  refuse, or a kind it does not know, is left out and the rest are drawn, so a
  kind added later does not break an older shell. The bar draws the first two
  buttons and puts any more in the slot's More. The list belongs to the
  document that sent it and is dropped when another opens.
  The `tab` kind is retired (owner removal of top tabs, features/new-ui-shell.clan,
  2026-11-09): the shell drops a tab like any unknown kind, and an app keeps its
  steps or sections in its own page.
  *The OS frame (features/os-bar-portals.clan, 2026-12-04; docs/os-frame/BUILD-PLAN.md §4)*
  draws no app buttons in the bar. Two kinds say where an app's items go:
  `{kind: 'export', id, label, title?, primary?, client?, disabled?}` is a way to save
  the document as a file and goes into **Share ▾** (the `primary` one is its first
  row, "Download PDF"; the `client: true` one fills "Send the client copy", which
  the shell offers only on a locked document; the rest are "Other formats"), and
  `{kind: 'action', id, label, title?, group?, disabled?, stays?}` is something to
  do to the document and goes into **⋯**, under its `group` heading ("Redo").
  At most 8 of each; ids unique across every kind. A `button` from an app that
  has not moved still works: ⋯ lists it (a menu button's choices under its
  label). A `gate` is the first line of **Portals**' "Make from this …"; `mode`
  and `run` drive the working chip.
  `{kind: 'portal', id, label, title, action?, done?}` (*added 2026-12-11*,
  features/portals-update-feedback.clan) is something the app brought in that
  changed and is no linked document (Deck Maker's agency look): a row in
  **Portals**' Made from, "<label> changed" with `title` under it, its button
  `action` ("Update"; pressing it sends `clan:bar-action {id}`), and the button
  amber ("Portals · <label> changed") until the app sends `done` ("Asked: the
  next build takes it."), which stands in place of the button. At most 3. An
  app draws no upstream notice of its own: a changed linked document or source
  is Portals' to say.
- `clan:bar?` (shell → app, on every frame load) — send it again.
- `clan:bar-action {id}` (shell → app) — a button, export or action was
  pressed. The app does what its own button did; the shell runs nothing.

An app in the shell (its frame has a parent) draws no second bar of its own;
on its own it keeps one. Deck Maker sends its chips and keeps its steps at the
top of its page; Research and Brief Maker keep their bars until they adopt it.

Guided tours (features/guided-tours.clan) need to know where an element of the app
is, to point at it. The shell cannot look inside the frame, so it asks, as the
feedback point does. The probe is in `shared/clan-fields.html`; it only reads the
page and never clicks, focuses or writes. Rects are in the frame's viewport pixels.

| Message | Direction | Meaning |
|---|---|---|
| `clan:tour-find {seq, sel, union, scroll}` | shell → app | Find an element. `sel` is a list of CSS selectors tried in order; the first that has a visible match wins, and its first visible match is the target (with `union: true`, every visible match of every selector, boxed together). Visible: it has a box with width and height, is not `[hidden]` and is not inside a closed `<details>`. `scroll: true` brings the target to the middle of the frame, once, if it is off screen (smooth, unless the person prefers less motion). Only the parent window is heard. |
| `clan:tour-rect {seq, rect}` | app → shell | The answer, `rect: {x, y, w, h}` or `null` (nothing matched, or it is not visible). Posted at once, then again whenever the box changes (scroll, resize, the page changing), until stopped. `seq` is the find's. |
| `clan:tour-stop` | shell → app | Stop watching. A newer `clan:tour-find` also replaces the one before it. |

The apps mark what a tour can point at with `data-tour="<id>"` (the ids are
`FRAME_HOOKS` in `app/src/tour/hooks.ts`); `tests/tourHooks.test.ts` keeps every one in its template.

Judging a value is the drawer's; who did what and why is the panel's. The
panel's "Needs you" only points at where to settle an item.

## 8. Not yet

Campaign fields (`campaign.*` envelopes citing material spans) as refs;
re-reading a pin's source on request; images from the document's assets;
taking a classify mark to the fact's licence in the layer (Contract 4 §4).
