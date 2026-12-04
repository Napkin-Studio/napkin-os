# OS frame: build plan and control audit

Feature record: `features/os-bar-portals.clan` (status: designed, approved by Shrey 2026-12-04).
Mocks: Portals, Share, ⋯, card — https://claude.ai/artifact/KCLe1NyiFASeD2TSzCHmuM ·
plates — https://claude.ai/artifact/Gv7oPBXf2WsaVpEBi5cT9p (version 4; the owner chose "Smaller tab" on 2026-12-04, over "In the line") ·
agency looks — https://claude.ai/artifact/WCkWwG3xU6pxowqPmuk4yb.

This file is the plan the build follows. Nothing in it is built yet.

## 0. What was decided

| Piece | Decision |
|---|---|
| Top bar (documents) | Medallion and logo pill as today · client chip · document name centred on the screen · **Portals** · **Share ▾** · **⋯** · avatar. No tool word, no lineage chips, no Continue in, no app buttons, no Decisions. |
| Portals | Made from (a changed source first: Update + Open on a draft, Open only when locked) · Made into · Make from this <document> (one line per spin-off target, Research, Brief, Territories, Production, Deck order; small plate, name, what it makes, New / Another) · Full history. Approved as drawn. |
| Share ▾ | Download PDF first; the tool's other formats; the client copy; copy link; a .clan copy. |
| ⋯ | The one document menu: this document's actions that its Booth does not already hold. |
| Bottom line (28 px) | Plate (tool name, in the tool's own muted look, light and dark, "Smaller tab": 34 px, rising 6 px above the line) · state and version · the tool's counts · saved · agents at work · powered by CLAN · **Decisions** last. |
| Plate's card | Tool name and one line · this client's 5 latest documents in the tool · New <noun> for <client> (Territories: New Territories from…, a picker of the client's briefs and research) · All <nouns> for <client> · How <Tool> works (a small write-up shown over the tool, in its look). |
| Booth | Untouched, keeps the name "Booth". |
| Tools | All five, Production included, from one shared implementation. |
| Logo pill | Unchanged. |

## 1. Rules for the build

1. **No control disappears.** Every row in section 2 has a new home. A control is removed from its old place only in the same commit that puts it in its new one.
2. **Each slice ships alone** and keeps every control reachable (section 5).
3. **One implementation.** New frame pieces live in `app/src/frame/`, written to Production's stricter TypeScript settings, importing nothing from `app/src/host/index.ts` (types only from `host/types.ts`), with their own `.fr-` CSS (no `.nui` scoping, no clash with Production's `.tb-*`, `.chip`, `.ag-pill`). The shell and Production both render them.
4. **Apps keep working with an older shell and vice versa**: new `clan:bar` kinds are additive; an app that sends old `button` items still gets them in ⋯.
5. Copy follows the repo's voice: plain words, sentence case.
6. **Old tests are never deleted or skipped to go green** (napkin-studio.clan, testing rules). A test that pins a control's old place is rewritten to assert its new home. A bug fix ships with a failing-first test.

## 2. Control audit: every control today, and where it goes

Slice numbers refer to section 5. "Same" means unchanged.

### 2.1 Shell: on every bar

| Control today | Where (app/src/…) | When | New home | Slice |
|---|---|---|---|---|
| Medallion → desk ("Back to the studio") | components/Toolbar.tsx:128-145 | Always | Same | — |
| Agency pill → desk | Toolbar.tsx:298-321 | Always | Same (size and place fixed) | — |
| Client chip (back to client) | Toolbar.tsx:479-498 | Document with a client; tool page | Same | — |
| Client switcher popover "Switch client" | Toolbar.tsx:514-523 | Client page, client Trash | Same | — |
| Place name ("Briefs", tool page) | Toolbar.tsx:542-546 | Tool page | Same | — |
| Theme toggle ("Switch to dark mode") | ThemeToggle.tsx:35-40, used Toolbar.tsx:530 | Desk and document bars | **Avatar menu › Theme: Light · Dark · System** (as Production's account menu already has). Stays as a toggle in the client-review bar, which has no avatar. | 2 |
| Avatar → account menu | Toolbar.tsx:324-341 | Always (not client-review bar) | Same | — |
| Account › People | barMenus.ts:374 | People admins | Same | — |
| Account › Offline copies | barMenus.ts:375 | Web | Same | — |
| Account › Feedback (F) | barMenus.ts:376 | Beta recording | Same | — |
| Account › About this beta | barMenus.ts:377 | Beta recording | Same | — |
| Account › Sign out | barMenus.ts:378 | Signed in | Same | — |
| DogfoodBadge / beta notice | Toolbar.tsx:529-550 | Beta | Same | — |
| Decisions (desk and no-document pages) | Toolbar.tsx:354-375, App.tsx:679 | Desk, client, tool, Trash pages | **Same, in the top bar.** These pages have no bottom line; only the document bar moves it. | — |

### 2.2 Shell: document bar

| Control today | Where | When | New home | Slice |
|---|---|---|---|---|
| Document name (serif title) | Toolbar.tsx:378-424 | Every document | Same, centred on the screen | 2 |
| Name ▾ caret and click → document menu | Toolbar.tsx:378-424 | Every document | **⋯** (the menu moves there; the name stops being a menu button) | 2 |
| Double-click name → rename | Toolbar.tsx:402-417 | Web host | Same, plus ⋯ › Rename | — |
| Saved line "saved 37m ago · valid ✓ / signed ✓ / not valid" | Toolbar.tsx:378-424 | Not device/template | **Bottom line**: "Saved 37 minutes ago"; "Signed by Napkin"; "File problem" (warn, with the validation text as its title) | 3 |
| Lineage chip "from X" (dot when changed) | Toolbar.tsx:158-165 | Has a parent | **Portals › Made from** row (Open; Update when changed and a draft) | 1 |
| Lineage chip "→ N decks" (opens the first only) | Toolbar.tsx:166-175 | Made into > 0 | **Portals › Made into**: every one listed, each opens | 1 |
| Lineage chip "↔ N linked ▾" + Linked popover (Update / Open / Unlink rows, "＋ Link another …") | Toolbar.tsx:176-217 | Linked docs | **Portals**: linked-in documents are rows in Made from ("Linked in later"), with Update / Open / Unlink; linked-out ones are rows in Made into. "Link another …" → see decision D1. | 1 |
| Link list popover (search, all clients, Link) | Toolbar.tsx:224-274 | From the above | Opened from Portals › "Link a <noun>…" (D1) | 1 |
| Continue in ▾ | Toolbar.tsx:618-619 | Every document unless mode | **Portals** | 1 |
| Continue in › gate line ("Not brief-ready yet…", "No route greenlit yet…") | Toolbar.tsx:676 | Research, Territories | **Portals**, first line of "Make from this <document>" | 1 |
| Continue in › Turn it into (spin-off targets) | barMenus.ts:265-271 | Targets exist | **Portals › Make from this <document>** rows | 1 |
| Continue in › Link to an existing one (Link …, Update X, Unlink X) | barMenus.ts:438-466 | Linking possible | Portals (D1) | 1 |
| Continue in › Made from › Update from X / "Up to date with X" / "A locked version keeps…" | barMenus.ts:278-284; Toolbar.tsx:681-687 | Has a parent | **Portals › Made from** changed row and its sub line | 1 |
| Continue in › Start fresh › New brief for this client | barMenus.ts:274-276 | Always | Slice 1: last row of Portals. Slice 4: **plate's card › New <noun> for <client>** | 1 → 4 |
| Share (button) | Toolbar.tsx:620-621 | Not mode; in ⋯ at fit≥3 | **Share ▾** | 2 |
| Share › Copy link | barMenus.ts:392-407 | Web | Share ▾ › Copy link | 2 |
| Share › Download a copy | barMenus.ts | Always | Share ▾ › Download a copy (.clan) | 2 |
| Share › Send the client copy (disabled until locked) | barMenus.ts | Always | Share ▾ › Send the client copy (same states) | 2 |
| Share › Invite to the crew (disabled, "Not built yet") | barMenus.ts | Always | Share ▾, same disabled row | 2 |
| Working chip ("Working · Step 2/4") | Toolbar.tsx:626-627 | App mode working | **Bottom line**, agents item | 3 |
| JobChip ("Writing · step 1/4") | Toolbar.tsx:345-351 | Host run working | **Bottom line**, agents item | 3 |
| "Template" chip | Toolbar.tsx:629 | Template | Bottom line, state item | 3 |
| "Trusted" chip | Toolbar.tsx:630-632 | Trusted | Bottom line ("Signed by Napkin") | 3 |
| "Something's wrong with this file" chip | Toolbar.tsx:633-637 | Invalid | Bottom line, warn (no longer hidden below 1180 px) | 3 |
| App chips (Deck "13 errors · 2 to supply") | AppBarItems.tsx:21-25 | App chips | Bottom line, the tool's counts (no longer hidden below 1180 px) | 3 |
| App buttons, first two | AppBarItems.tsx:29-53 | App buttons | See 2.4: each goes to Share ▾ or ⋯ by kind | 2 |
| ⋯ "More actions" popover (fit overflow) | Toolbar.tsx:640-643, 704-718 | fit≥2 | Replaced by **⋯** (one menu, always present) | 2 |
| Client review (primary) / New client answer | Toolbar.tsx:644-653 | Locked, nothing reopened | **Share ▾ › Record the client's answer** (Brief's Booth also has it) | 2 |
| Done editing (primary) | Toolbar.tsx:654-658 | Edit mode | **Same, in the top bar**: it is the only way out of edit mode, so it stays visible while editing (D4) | — |
| Crew initials | Toolbar.tsx:283-295 | Never draws in practice | Same (right cluster) | — |
| Decisions (document) | Toolbar.tsx:354-375, H:392 | Every document | **Bottom line, last item** (same drawer, same count rule) | 3 |

### 2.3 Shell: document menu (on the name today)

| Item today | Where | When | New home | Slice |
|---|---|---|---|---|
| App overflow buttons | barMenus.ts:342; appBar.ts:165-169 | Past the first 2 | Share ▾ or ⋯ by kind (2.4) | 2 |
| Rename | barMenus.ts | Web, not template | ⋯ › Rename | 2 |
| "Brief Maker for Client A" (the tool page) | App.tsx:635-638 | Doc with a client | Slice 2: ⋯ › "All briefs for Client A". Slice 4: plate's card › All <nouns> for <client> (⋯ row removed then) | 2 → 4 |
| Open… | barMenus.ts | Always | ⋯ › Open a file… (desk ⋯ keeps its own) | 2 |
| Save as… | barMenus.ts | Always | Share ▾ › Download a copy (.clan) — the same call (`saveCurrent`) | 2 |
| File details / Hide the file details | barMenus.ts | Always | ⋯ › File details | 2 |
| Edit | barMenus.ts | Authored, not reviewable | ⋯ › Edit | 2 |
| Present offline | barMenus.ts | Web, not template | ⋯ › Present offline | 2 |
| Export ("Make a PDF of it") | barMenus.ts; App.tsx:377 | Always | **Share ▾ › Download PDF** (first row; same call: `clan:export-request`, else the shell prints) | 2 |
| Where it came from | barMenus.ts | Always | Portals › Full history (the Decisions drawer's Lineage tab) | 1 |
| Move to Trash (confirm) | barMenus.ts; TrashConfirm.tsx | Web, not template | ⋯ › Move to Trash, last, same confirm | 2 |

### 2.4 What each tool sends, and where it goes

New `clan:bar` kinds (section 4): `export` (goes to Share ▾) and `action` (goes to ⋯).

**Brief Maker** (`app/templates/brief-maker/index.html`, barItems 5625-5654, ACTIONS 5608-5620)

| Item today | id | When | New home | Kind |
|---|---|---|---|---|
| Save · PDF (primary) | `pdf` | Sheet | Share ▾ › Download PDF | export, primary |
| Draft it again / Click again to redraft (two presses, stays) | `redraft` | Not locked | ⋯ › Draft it again (two presses, menu stays open between them) | action, stays |
| Unlock | `unlock` | Locked, nothing reopened | ⋯ › Unlock | action |
| Reopen a part… | `reopen` | Locked, nothing reopened | **Dropped from the bar**: the Booth's "Reopen a part…" (1599) is the same handler under the same condition | — |
| Client copy · PDF (disabled until locked) | `client` | Sheet | Share ▾ › Send the client copy (already wired to `client`) | export, client |
| Save · HTML | `html` | Sheet | Share ▾ › Other formats › HTML | export |
| Grid PDF / Grid HTML | `gridPdf` `gridHtml` | Sheet | Share ▾ › Other formats | export |
| Plain PDF / Plain HTML | `plainPdf` `plainHtml` | Sheet | Share ▾ › Other formats | export |
| mode / status / run | — | Before the sheet | mode and run → bottom line agents item; status → bottom line state (drawn for the first time) | same |

Page copy to change: 3703 "use Draft it again in the bar at the top" → "use Draft it again, under ⋯ at the top"; 5672 "Client review / New client answer in the OS bar" → "Record the client's answer, in Share at the top". Comments 4600-4612, 4690, 4708, 5593-5595, 5621-5624, 5660 updated to the new homes.

**Research** (`campaign-research/index.html`, barItems 5276-5326)

| Item today | id | When | New home | Kind |
|---|---|---|---|---|
| Redo ▾ › Rewrite from the facts | `refresh` | Report, not locked | ⋯ › Rewrite from the facts (the Booth's "Rewrite" is the same handler but only shows when stale, so the menu keeps it) | action, group "Redo" |
| Redo ▾ › Work out the findings again | `synth` | Same | ⋯, same group | action |
| Redo ▾ › Research again… | `research` | Same | ⋯, same group | action |
| Redo ▾ › Read the ask again | `extract` | Same | ⋯, same group (the report body's link stays too) | action |
| Save · PDF ▾ › PDF | `export` | Report | Share ▾ › Download PDF | export, primary |
| Save · PDF ▾ › HTML file | `export-html` | Report | Share ▾ › Other formats | export |
| Save · PDF ▾ › Napkin file (.clan) | `save-clan` | Report | Share ▾ › Download a copy. Checked in slice 2: `clan.requestSave()` posts `/request-save`, the host raises `clan-request-save`, and App.tsx runs `saveCurrent`, the same call as Download a copy. Research no longer sends it; its handler stays for an older shell. | dropped |
| gate | — | Report, open checks | Portals, top of Make from | same |
| mode | — | Working / asking | Bottom line agents item | same |

Page copy: 6009 "A brief starts from it with **Continue in ▾** in the bar above." → "…with **Portals**, in the bar above." Comments 5271-5275 updated. Bug fixed by this: today an unlocked report's "Save · PDF ▾" collapses into ⋯ as a dead item (it posts `save`, which nothing handles).

**Territories** (`territories/index.html`, barItems 1898-1904)

| Item today | When | New home |
|---|---|---|
| run, mode ("Working · Explore / Pick") | Busy | Bottom line agents item |
| gate ("No route greenlit yet…", "Not ready to go on yet…") | Not busy | Portals, top of Make from |
| (no buttons; Export…, Present, Compare, Re-rank are page controls) | — | Page controls stay. **New (slice 2):** Territories sends `export` items so Share ▾ has its files: Download PDF = "Territory board"; Other formats = "Board for the client", "Routes as JSON", "Export…" (opens its Export window). "Board for the client" is not marked `client`, because the shell offers the client copy only on a locked document and Territories has no lock. Until a route is greenlit each says why it waits. It listens for `clan:bar-action` and claims `clan:export` for the board. |

Page copy: 1345, 1895, 1896, 2490 "Continue in, in the top bar, takes…" → "Portals, in the top bar, takes…". Comments 1880-1899, 3495 updated.

**Deck Maker** (`deck-maker/index.html`, 2757-2807)

| Item today | New home |
|---|---|
| chip "{E} errors · {N} to supply" | Bottom line, the tool's counts |
| `clan:bar-action` for step ids (leftover of the retired tabs) | Same (harmless) |
| `clan:export` claim (built deck) | Share ▾ › Download PDF (same claim). Its Present screen export rows stay where they are. |
| Comments 57, 2752, 2784, 4706, 4801 | Updated |

### 2.5 Shell: other places that name the bar

| Copy today | Where | New |
|---|---|---|
| "Open one, then Continue in ▾ Territories." | shell/landing/LandingHome.tsx:190 | "Open one, then Portals › Territories." |
| "Continue in ▾ makes the deck" | shell/nui/ClientView.tsx:282 | "Portals makes the deck" |
| "Could not change the link." for rename and Trash failures | shell/AppHost.tsx:410, 414 | "Could not rename it." / "Could not move it to Trash." |
| Banner per changed linked document ("Update" / "Unlink") | AppHost.tsx:462-469 | Same (it is under the bar, not in it) |

### 2.6 Production (`production-tool/web/src`)

| Control today | Where | New home | Slice |
|---|---|---|---|
| Medallion → `/` | ui/shell/ShellBar.tsx:34-41 | Same | — |
| Agency pill | ShellBar.tsx:43-53 | Same | — |
| (no client chip today) | — | **Client chip**, name from the library (`brandClan/os.ts` projectClient) | 5 |
| Place label "Production" (no film open) | ShellBar.tsx:179 | Same | — |
| Theme button (opening/no-access screens) | ShellBar.tsx:188-196 | Same (no avatar there) | — |
| Name + saved line + ▾ → DocMenu | ShellBar.tsx:67-91 | Name centred; saved line → bottom line; menu → ⋯ | 5 |
| "Retry" beside the name when a save failed | ShellBar.tsx:81-83 | Bottom line: "Not saved · Retry" (warn, a button) | 5 |
| Crumb "› Canvas › Script" | ShellBar.tsx:98-110 | Same, right after the name in the centre (it is navigation, not a tool name) | 5 |
| Tool-options slot `#pt-tool-options` | ShellBar.tsx:153 | Same, between the centre and the right group | 5 |
| Status dot + Jobs popover | ui/JobTray.tsx:26-95 | Bottom line agents item (same popover, opening upward) | 5 |
| Decisions (count = open asks; Script's own override) | ShellBar.tsx:113-125 | Bottom line, last; keeps the `own` override for Script and Storyboard's "Why" | 5 |
| Account menu (Theme, Reduce motion, Sign out) | ui/chrome/Bar.tsx:63-105 | Same | — |
| DocMenu › New | ui/chrome/DocMenu.tsx:98 | Plate's card › New production for <client> | 5 |
| DocMenu › Open… | :99 | ⋯ › Open a file… | 5 |
| DocMenu › All projects | :100 | Plate's card › All productions for <client> | 5 |
| DocMenu › Import/Export › Open a .clan file… | :161-189 | ⋯ › Open a file… | 5 |
| › Download all media (zip) | | Share ▾ › Download all media (first row: Production has no film PDF; D3) | 5 |
| › Project as .clan + assets | | Share ▾ › Download a copy (.clan + assets) | 5 |
| › Script as PDF / Fountain, Storyboard as PDF, Publish to team library (all disabled) | | Share ▾ › Other formats, same disabled rows | 5 |
| DocMenu › Continue in › New deck from this project | :193-230 | Portals › Make › Deck (same save-then-spin-off flow) | 5 |
| DocMenu › Continue in › Link a brief… | | Portals › Made from › Link a brief… (opens Assets › From Napkin, as today) | 5 |
| DocMenu › Share… › Copy link | :233-237 | Share ▾ › Copy link | 5 |
| DocMenu › Rename | :105-111 | ⋯ › Rename (and double-click the name) | 5 |
| DocMenu › Duplicate | :112-117 | ⋯ › Duplicate | 5 |
| DocMenu › Save now (Ctrl+S) | :118-123 | ⋯ › Save now; Ctrl+S unchanged | 5 |
| DocMenu › page rows (Script: Import/Export Fountain, Export PDF, Copy link to this, Shots from; view switch and Undo at tight widths) | :124-131 | ⋯, page section, same rows | 5 |
| DocMenu › Data sharing | :133 | ⋯ › Data sharing | 5 |
| DocMenu › Move to Trash… | :134-142 | ⋯ › Move to Trash…, same confirm | 5 |
| Canvas zoom pill, Show all links, tool rail, canvas toolbar | canvas/chrome | Same; the stage ends 28 px higher, so they sit above the bottom line | 5 |
| UpdateBox, "gotyou" notices, DevSwitch (fixed, bottom) | styles.css | Raised by 28 px | 5 |
| AskDock (fixed at top: 64 px) | ui/askcard.css:44-46 | Same (top bar height unchanged) | — |
| Editor bands (Script, Storyboard, rooms, image editor) | TopBars.tsx | Same | — |

## 3. New pieces and where the code goes

| Piece | Files | Notes |
|---|---|---|
| Frame folder | `app/src/frame/` (new): `portals.ts` (model), `Portals.tsx`, `share.ts`, `ShareMenu.tsx`, `docMenu.ts`, `DocMenu.tsx`, `BottomLine.tsx`, `Plate.tsx`, `plates.ts` (the five looks), `ToolCard.tsx`, `toolCard.ts`, `HowItWorks.tsx`, `howItWorks.ts` (the five write-ups), `frame.css` | Pure models in `.ts` with unit tests; components take plain props; no host import. Production's Dockerfile COPY list gains `app/src/frame`. |
| Portals model | `frame/portals.ts` from `barMenus.ts` (`linksOf`, `madeFromOf`, `linkedRows`, `spinHint`, `continueGates`) | Groups and orders: changed source first; linked-in rows in Made from; made-into and linked-out in Made into; targets in the fixed order; "Another" when one was made from this; the agents-at-work warning first. |
| Shell top bar | `components/Toolbar.tsx`, `barMenus.ts`, `shell/nui/shell.css`, `nui.css` | Remove lineage chips, Continue in, LinkedList as a chip popover, app button slot, More actions popover, Decisions (document bar only); centre the name (grid `minmax(max-content,1fr) minmax(0,auto) minmax(max-content,1fr)`); new fit order: Share word → into ⋯, client name → monogram, pill second line → hidden. Portals keeps its word longest. |
| Bottom line | `shell/AppHost.tsx` footer (548-550) → `<BottomLine>`; Production `ui/App.tsx` + `styles.css` | Items: plate, state, counts, saved, agents, powered by CLAN, Decisions. Desk keeps no footer. |
| Plate looks | `frame/plates.ts` + `frame.css` | The five looks from the record's done_when, light and dark, via `data-theme`. |
| Tool card | `frame/ToolCard.tsx`; data from `landing` (shell) and `ProjectServer.list` (Production) | Filter by client and tool; 5 latest; find field above 5; "This one"; amber needs, red failed. |
| How it works | `frame/HowItWorks.tsx`, `howItWorks.ts` | A small panel over the tool (centred, 440 px), in the tool's look; Esc and outside click close it. Copy written in slice 4, reviewed by the owner. |
| New Territories from… | `frame/ToolCard.tsx` picker → `host.spinoffDocument(source, 'ie.napkin.territories')` (the same call as Portals' Make › Territories) | Lists the client's briefs and research. |
| Tab title | `shell/docTitle.ts`, `AppHost.tsx:179` | "<Tool> · <Document> · <Client>"; plus the small naming fix: decks and films made from another document get "· Deck" / "· Film". |
| Protocol | `shell/appBar.ts`, `docs/contracts/clan-fields.md` §7 | Section 4. |
| Theme in the avatar menu | `barMenus.ts accountItems`, `Toolbar.tsx` | Light · Dark · System, as Production's `ThemeChoices`. |

## 4. `clan:bar` protocol change (additive)

- `{kind:'export', id, label, title?, primary?, client?, disabled?}` — at most 8. Drawn in Share ▾: the `primary` one is "Download PDF" at the top; `client:true` fills "Send the client copy"; the rest under "Other formats". Pressing posts `clan:bar-action {id}` as buttons do.
- `{kind:'action', id, label, title?, group?, stays?, disabled?}` — at most 8. Drawn at the top of ⋯, grouped under `group` when given. `stays` keeps ⋯ open (Brief's two-press redraft).
- `button` keeps working: an app that still sends buttons gets them as ⋯ actions (menu buttons flattened), so no app breaks with a newer shell.
- `status` is drawn for the first time (bottom line state), `chip` moves to the bottom line, `gate` to Portals, `mode`/`run` to the bottom line agents item.
- Ids stay unique across all kinds. The sanitiser keeps its text rules.

## 5. Slices

Each slice is one PR into `develop`, with its tests, screenshots at 1280/1440/1920 light and dark, and a `build_log` entry.

| # | Slice | Changes | Still reachable during the slice |
|---|---|---|---|
| 1 | **Portals** (shell) | `frame/portals.ts`, `Portals.tsx`; Toolbar: remove lineage chips, Continue in, Linked and Link popovers as chips (Link list opens from Portals); gate and running warning move; Start fresh as Portals' last row for now; copy in LandingHome, ClientView, Research 6009, Territories 1345/1895/1896/2490. | Everything else on the bar unchanged. |
| 2 | **Share ▾ and ⋯** (shell + Brief, Research, Territories, Deck) | Protocol kinds; ShareMenu, DocMenu in ⋯; name loses ▾; More actions popover removed; app button slot removed; Client review → Share; theme → avatar menu; Brief and Research send `export`/`action`; Territories sends `export`, listens for bar actions, claims `clan:export`; Brief copy 3703, 5672; error copy in AppHost. | "All briefs for <client>" sits in ⋯ until slice 4. |
| 3 | **Bottom line, plate and Decisions** (shell) | BottomLine, Plate (frame/BottomLine.tsx, frame.css); saved line, chips, working/job chips, status move there; Decisions leaves the document bar (no count at zero); tab title "<Tool> · <Document> · <Client>"; decks and productions made from another document are named "<source> · Deck" / "<source> · Production". Plate click opens the tool page until slice 4. | — |
| 4 | **Plate's card** (shell) | ToolCard (frame/ToolCard.tsx, toolCardModel.ts), How it works with the five write-ups (frame/howItWorks.ts, for the owner to read), New Territories from… (App.newFrom: the host opens the chosen brief or research, then spins it off); "All <nouns>" leaves ⋯ and Start fresh leaves Portals, only where the card is there to hold them. The open document is always listed. The amber dot (D2, owner 2026-12-04: "Yes, show the amber dot"): toolCardModel.plateDot, when another of this client's documents in the tool needs the person or failed; the open one is not counted. Its words are the plate's hover and screen-reader label. | Without a client or a library (the device) the card is absent and ⋯ and Portals keep their rows. |
| 5 | **Production** | ShellBar uses the frame pieces: Portals (Made from and Made into from the host's /upstream and /related on the film's library document, opened for a token as the shell opens any: ui/shell/lineage.ts; Make › Deck via the host's spin-off), Share ▾, ⋯, client chip, bottom line with plate (slate), agents and Decisions, card; DocMenu rows moved as in 2.6; stage and fixed overlays raised by 28 px; Dockerfile COPY. | Production's DocMenu stays until its rows have their new homes in this same slice. |

## 6. Tests that change

| Test | Slice | Change |
|---|---|---|
| app/tests/barInventory.test.tsx (131-221, 323-419, 421-492, 555-570) | 1-3 | Rewritten to the new homes: every control in section 2 asserted reachable (bar, Portals, Share, ⋯, bottom line, card, Booth, page), with the owner's named removals listed. |
| app/tests/topbarFit.test.ts | 2 | New fit order; Portals never clipped; name ≥150 px; Brief's two-press redraft inside ⋯. |
| app/tests/appBar.test.ts | 2 | `export` and `action` kinds, caps, legacy `button` mapping. |
| app/tests/libraryTrash.test.tsx:264-275 | 2 | Move to Trash is the last ⋯ row. |
| app/tests/feedbackPoint.test.tsx, peopleAdmin.test.tsx | 2 | Account items gain Theme. |
| app/tests/templates.test.ts 2141, 2569-2578, 2764, 2899, 3390-3398 | 1-2 | Brief and Research items by kind; Research copy "Portals". |
| app/tests/territories.test.ts, territoriesRedesign.test.ts | 1-2 | Copy "Portals, in the top bar"; Territories sends `export` and handles bar actions. |
| app/e2e/bar.spec.ts, links.spec.ts, tools.spec.ts, research.spec.ts | 1-3 | Portals instead of Continue in and chips; Share; Decisions in the bottom line. |
| New: app/tests/portals.test.ts, frame/*.test.ts | 1-4 | Portals model, plate looks (contrast ≥ 4.5:1 light and dark), card model, How it works. |
| production-tool/web/src/ui/chrome/bar.test.ts, fit.test.ts, rootStart.test.tsx, projects/spinoff.test.ts, deleteWords.test.ts, e2e canvas-picture/edit.spec.ts, clan-app/*.spec.ts | 5 | New bar and bottom line; DocMenu rows at their new homes. |

## 7. Decisions needed from the owner

| # | Question | Recommendation |
|---|---|---|
| D1 | **Linking an existing document.** It was removed from the mocks as "not something the system can support", but it works today: "↔ Link research…", the Link list, "＋ Link another …", Update and Unlink (host `attach` / `detach`, covered by e2e/links.spec.ts). Keep it, or retire it? | Keep it, as a quiet last row of Made from: "Link a <noun>…", opening today's Link list. Retiring a working feature is a separate decision. |
| D2 | The amber dot on the plate (another document in this tool, for this client, needs you or failed). | **Decided 2026-12-04: on.** Built for the four shell tools. Production's library rows (SavedProject) carry no needs state, so its plate shows no dot yet. |
| D3 | Production has no film PDF, so its Share ▾ cannot start with "Download PDF". | Start with "Download all media (zip)". |
| D4 | "Done editing" stays in the top bar while editing (it is the only way out of edit mode). | Keep it there. |
| D5 | Production's Portals "Made from" and "Made into". | **Built 2026-12-04, no new route.** The page is on the OS's own origin and session: it opens the film's library document (`GET /api/t/{t}/d/{doc}`, a token, no side effect) and asks `/s/{token}/upstream` and `/related`, as the shell does (frame/lineage.ts maps them; ui/shell/lineage.ts reads them). The source opens in Napkin; Update is not offered there (the film keeps its own copy; a Brief node says "Brief changed"). |

## 8. Found along the way (fixed by the slices)

- Research: unlocked "Save · PDF ▾" collapses into ⋯ as a dead item (slice 2 removes the cause).
- Territories: the shell's Export prints the page markup, not the board (slice 2).
- Chips, including "Something's wrong with this file", vanish below 1180 px (slice 3).
- Rename and Trash failures say "Could not change the link." (slice 2).
- Production shows the theme button to signed-in people while a film opens; its Decisions button is blank at ≤720 px with nothing to do (slice 5).
- Production's `fit.ts` BUDGET describes the old bar (slice 5).
- Found on the local stack (2026-12-04), made by slice 1 and fixed after it: while a tool is in a mode (Brief's prompt before there is a brief, its crew at work), the bar hid ⋯ with Portals and Share, so Rename, Open a file…, Trash and Share could not be reached. On develop the name's ▾ menu still opened then. ⋯ now stays in every mode, with Share › as its first row (topbarFit: "in a mode … ⋯ stays").
