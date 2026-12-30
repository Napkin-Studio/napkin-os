# Ideation: build plan

Feature record: `features/ideation-board.clan`. Approved by the owner on 2026-12-04 ("Build it"). Mock: the
published link below; its source is `docs/ideation/mock/Main.dc.html` (a design-canvas file, not app code).

**How it is built (decided at the start of the build, 2026-12-04):** Ideation is a **new app beside Territories**.
`app/templates/ideation/`, `make_ideation.rs` and the handler `run_ideation@1` are new; the engine stays one package,
`engine/territory`, which gains a **board mode** (a document with `board`) beside the crew flow. Territories keeps
working, untouched, until slice 13 retires it (the shell stops offering it, its Pick and Explore code is deleted).
This keeps every slice shippable on its own and keeps the uncommitted Territories work in the main checkout from
colliding with half a rewrite.

Territories becomes **Ideation**: a board where the room's own ideas are captured, pushed, grouped into campaign
themes and built into campaigns, with the brief and research coming in as before. Greenlight, worlds, the blind
judge, exports and the hand-off to Deck and Production stay. **Old Territories documents do not need to keep
working** (owner, 2026-12-04), so the crew flow (Pick, Explore, the compass, the crew lanes, steer, cross) is
deleted, not kept beside the board.

Clickable mock: https://claude.ai/artifact/Rr8suhoKjaGoksHuy7uT2S (version 23: develop's new frame, three steps).

Fourth round with the owner (2026-12-04, after this plan's first draft): **rename the app id to
`ie.napkin.ideation`**; **no document lock**; **Fable 5.2 for the idea stages only**; **three steps** (Board,
Campaigns, Greenlight).

## 1. What changed on develop since the last plan

| Change | Where | What it means for Ideation |
|---|---|---|
| **The OS frame** (Portals, Share ▾, ⋯, the bottom line, the plate and its card). Designed and approved 2026-12-04; built on `feat/os-bar-portals` (33 commits), status "verifying", not yet merged. | `docs/os-frame/BUILD-PLAN.md`, `app/src/frame/*`, `features/os-bar-portals.clan` | No tool word and no Decisions in the top bar. Continue in is gone: **Portals** holds Made from, Made into, Make from this, and "Link a <noun>…". The **bottom line** (28 px) holds the plate, state, counts, saved, the agents at work, powered by CLAN, and Decisions. Apps send `export` items (Share ▾) and `action` items (⋯). Territories already sends its files as exports there. |
| A cross keeps both agents' routes (#404) | `engine/territory/routes.py` | Merged, then deleted by this plan with the rest of the crew. |
| The red-team round-two work (Develop button, Set aside, meter free steps, `forPeople.ts`, `step.ts`) | The main checkout, uncommitted: 57 files changed, 7 new | Still not on develop. Most of it touches Territories' Pick and Explore, which this plan deletes. **It must land, or be dropped by the owner, before slice 1.** I do not touch that tree. |
| Production on every client page (#407); Research answers questions (#92c98f43); deck fixes | shell, Research, Deck | No effect on the plan. |

Develop's own code, read for this plan (each from the snapshot at `origin/develop` a42cd754):

- Territories has **none** of what makes Brief and Research CLAN apps (section 5): one decision for each job step
  (`server/napkin/territories/job.py:274-306`, `agent run_territories@1/engine`, targets are top-level keys, no
  cites); no clan-fields (`crates/clan-sdk/examples/make_territories.rs:68-73` inlines only the sphere and the
  source card); no document lock; its own chips (`refChip`, `resolve`, `territories/index.html:1013`, `:1272`).
- The template is 3866 lines. Pick and Explore are lines 1106-1165 and 1330-1710, plus parts of `act`
  (2257-2306) and `choose`/`addOwn` (3773-3779). World, Pictures, Exports and Lookups (2368-3220) stay.
- The host moves a document to a newer schema only when the new one accepts everything the old one did, and
  only within the same app id and major version (`crates/napkin-host/src/ops/upgrade.rs`). So a new major version
  with a breaking schema leaves old documents on their old schema, where the new engine's writes are refused.
  That is the "no backward compatibility" path: old files stop being worked on, and say so.

## 2. Decisions so far

From three rounds with the owner on 2026-12-04 (the latest wins where they differ):

| Topic | Decision |
|---|---|
| Scope | The board replaces Pick and the crew's Explore. Greenlight, worlds, the judge, exports and sends stay. |
| Who | A room, one person typing on one shared screen. No multi-user sync. |
| Kind of app | **A CLAN app, like Brief and Research.** Every card is in the document; a person's card, move or removal is that person's decision; every card an agent makes is that agent's decision. |
| Name | Ideation (the Territories app, renamed). |
| Start | From a brief and research, **or on its own**, with them linked later. With nothing linked, agents make no cards up front but still write when asked. |
| Brief and research on the board | One brief node, one research node, insight cards. A fact shows as a chip on anything that uses it. |
| Starter ideas | When a brief arrives, each of the five agents writes **3 to 5** (my reading, not confirmed: for each agent). "Use the best model for it." Chosen again after hearing the research against it ("As chosen before"). A switch hides the agents' cards. |
| Agent cards | Count straight away; the room removes what it does not want (recorded). |
| Taking a card further | Same way, Opposite, Next door (2 or 3 cards); Challenge (one rival); **in my own words** to an agent; **my own build**; **combine** cards. |
| Capture | **Kinds**: idea, question, line, reference, execution. Who said it. |
| Order | **Builds branch from their idea**, joined by a line. The Booth follows the click. |
| Themes | Agents find them; the room moves cards, makes a theme from cards, names a theme, has one redesigned; all recorded, with undo. Ideas added later land in "New since the themes were found". |
| Campaigns | One for each theme. |
| Provenance | An idea made from a fact or an insight shows it, as Brief and Research do. |
| Page chrome | No heading naming the tool or project; the Booth shows one thing at a time. |
| Old documents | **Need not keep working** (fourth round). |
| App id | **`ie.napkin.ideation`** (fourth round). |
| Lock | **None**: Greenlight approval is the hand-off, as Territories today (fourth round). |
| Models | **Fable 5.2 for the idea stages only**; Opus 5.5 for themes and campaigns; Sonnet 5.5 for checks (fourth round). |
| Steps | **Three: Board, Campaigns, Greenlight** (fourth round). |

## 3. What the tool does

```
Plate › New Ideation for <client>   ─┐
Plate › New from a brief or research ─┼─► 1 Board ──────────────────────► 2 Campaigns ─► 3 Greenlight ─► Portals › Production / Deck
Portals › Make from this brief       ─┘   insights, ideas, then themes      one per theme   worlds, judge,
                                          (arranged as cards, or by theme)                  exports: as today
```

| Step | The room | The agents | Model calls |
|---|---|---|---|
| 1 Board: insights | Presses "Find the insights", or links a brief later from Portals. Reads the nodes and the cards. | The Review agent finds the insights in the brief and research; each card names its facts. | 1 |
| 1 Board: ideas | Types or says ideas, with who said it and the kind; adds pictures; takes a card further; combines; removes. | Each of the five agents writes 3 to 5 starter ideas once the insights land. Then only when asked: a shortcut, own words, or combine. After a brief is linked to a board that has ideas, one agent suggests what each idea rests on. | 5, then 1 per request, 1 for suggestions |
| 1 Board: themes | Presses "Find the themes"; the board can then be arranged by theme. Moves cards, makes a theme of cards, names one, asks for a redesign, undoes. | Find the themes; later file only the new cards; redesign or name one theme when asked. | 1, then 1 per file, redesign or name |
| 2 Campaigns | Presses "Build the campaigns", and again after a change. | One campaign (a route) for each theme, then the existing checks. | 1 per theme, plus 2 checks per route |
| 3 Greenlight | As today: develop, compare, re-rank, greenlight, send. | Worlds, checks, the blind judge: as today. | As today |

## 4. How it looks

The mock shows every state; this is the inventory the build follows. Laptop and desktop first: 1280, 1440, 1920,
light and dark.

### 4.1 The frame (the shell's, from `feat/os-bar-portals`)

- **Top bar:** medallion and agency pill at today's size; client chip; the document's name, centred; **Portals**;
  **Share ▾**; **⋯**; avatar. Nothing of the app's own.
- **Portals for Ideation:**
  - Made from: the brief and the research, each with its plate, "Locked v1", Open; Update when the source changed
    (the shell's `/upstream/update`). On a board started alone: "Nothing yet" and **"Link a brief…"**, which opens
    the shell's Link list (decision D1 of the frame plan: keep linking, as a quiet last row of Made from).
  - Made into: decks and productions made from it.
  - Make from these routes: the gate line ("No route greenlit yet…"), then Production and Deck.
  - Full history.
- **Share ▾:** Download PDF (the territory board), Copy link, Download a copy (.clan), Other formats (board for
  the client, routes as JSON, Export…). Until a route is greenlit, each file says why it waits. Territories already
  sends these (`barItems`, on the frame branch). Second cut: "What the room said", a one-page recap.
- **⋯:** the shell's rows (Rename, Open a file…, File details, Present offline, Move to Trash). Ideation sends no
  `action` items in the first cut.
- **Bottom line:** the **Ideation plate** (Territories' look: teal, italic serif, the dashed corner; it keeps the
  frame's look under a new `ideation` key) · state ("Brief locked v1", "No brief linked", "Greenlight · 2 greenlit") ·
  counts ("42 cards · 4 themes · 4 campaigns") · saved · **agents at work** ("The opposite pole is working", in its
  colour) · powered by CLAN · **Decisions**.
- **The plate's card:** "The room's ideas, grouped into themes and built into campaigns." This client's five latest
  boards; **New Ideation for <client>** (an empty board) and **New from a brief or research…** (the frame's
  picker, which today is Territories' only way in); All Ideation for <client>; How Ideation works.
- **How Ideation works** (replaces Territories' write-up in `app/src/frame/howItWorks.ts`): Capture, Push, Group,
  Build, Greenlight, one line each. Draft for the owner to read in the shell slice.

### 4.2 The page

- **One slim row:** back, the three steps (Board, Campaigns, Greenlight), and once themes exist an **arrange**
  switch (Cards / By theme), Present, Undo, Tidy, zoom. No title, no linked-source stats (Portals and the nodes carry
  them).
- **The Board step's one primary moves on with the work:** Find the insights → Find the themes → Group the N new
  cards → Build the campaigns. Arranged by theme, the board shows a lane per theme (later: the canvas engine's boards
  as theme areas you can drag cards between).
- **The board fills the rest** and arranges itself: brief, research and insights in a left column; ideas to the
  right; a card's builds in a row beside it, joined by a line in the maker's colour; builds on a build beneath, one
  column in. More columns when the Booth is hidden; smaller only when it would not fit (floor 60%).
- **The typing bar** floats at the bottom of the board: who is speaking (initials, + to add a name), the kind, the
  words, microphone (later slice), picture.
- **Cards:** the words; the maker's tab (a person's initial, or the agent's name and colour); the kind when it is
  not "idea"; chips for what it rests on (`<clan-cite>`, section 5); a dashed chip for an unaccepted suggestion;
  "You placed" on a card a person put in a theme.
- **The Booth**, one thing at a time, with "← back" and Hide (an edge tab when hidden):
  - nothing selected: the step, its one primary button and what it does; Needs you; **In the room** (add, speaker,
    take out); **On the board** (tally by maker and kind; "Everyone's cards" / "The room's only"); the agents.
  - the brief, the research, or an insight: its fields, facts or findings through clan-fields' part view; for an
    insight, "Cards from this insight" and "Your idea from this insight".
  - a card: who and how it was made, kind, said by, rests on (accept or ignore a suggestion), built on and built
    from, **Take it further** (own words, Ask an agent, Add as my own build, the four shortcuts), remove.
  - several cards: combine (mine or an agent's), make a theme of them, remove.
  - a theme: name (name it yourself), its line, who named it, sources, Redesign, its cards.
  - a campaign: band, name, thought, how it was built, sources, cards.
  - Greenlight: as today's Greenlight Booth.
  - An agent speaks in the Booth only while it works or has just made something; the bottom line says the same in
    one line.
- **By theme, and Campaigns,** are lanes, one per theme, with a tray above the typing bar for new cards.
- **Greenlight, worlds, Compare, Present:** today's screens, unchanged except the words that named Continue in
  (already "Portals" on the frame branch).

## 5. A CLAN app, like Brief and Research

What the code shows the two apps do, and what Ideation will do the same way:

| Mechanism | Brief and Research today | Ideation |
|---|---|---|
| **One decision per item, by the agent that made it** | Brief: one decision per part (`server/napkin/brief/planned.py:1116 _draft_decision`); `agent = <handler>/<worker>` (`server/napkin/brief/job.py:181-185`); every path a patch writes must be named in a decision's `targets` (`job.py:188-206`). Research: one `finding` decision per finding (`server/napkin/pipeline/synthesise.py:128-145`). | One decision per card, theme and campaign. `agent = run_territories@2/<crew id>` (`core`, `feel`, `opposite`, `adjacent`, `outside`, `review`). `targets = [<doc>#board.ideas.<id>]`; `cites` = the insights, facts (`f_`), findings (`fi_`) and brief fields it rests on; `reasoning` through `rsn.make`. The job refuses a patch path no decision names (Brief's rule, copied). The per-step `edit` decision goes. |
| **A person's write is a decision** | `window.clan.patchData(path, value, {actor:'human', action, rationale, pinned})` → host `/patch-data` (`crates/napkin-host/src/ops/edit.rs:322`). | Every card, move, removal, kind, who said it, rename, accept or ignore, and undo: `patchData` on the leaf path (`board.ideas.<id>.theme`), `pinned: true`, named actions (`add_idea`, `move_idea`, `set_aside`, `name_theme`, `set_kind`, `set_who`, `accept_source`, `undo`). Dragging a card about is look only (`board.look`, `x-clan-appearance`, one rolling entry, as Brief's style keys: `edit.rs:461-470`). |
| **What a person set is held; an agent proposes beside it** | `server/napkin/brief/fields.py holder()` (line 198); the job writes no patch to a held key, it records `action: propose` with `proposed_value` (`job.py:1023-1033`); the page offers accept or dismiss (`brief-maker/index.html:2029`, `:2634`, `:2641`). | The same rule on leaf paths. Finding or filing themes never moves a card a person placed and never renames a theme a person named. Where the agent would put it elsewhere it records a proposal; the Booth shows it on the card ("The Review agent would put this in …: Accept / Ignore"). `fields.holder` is generalised to dotted paths and moved to a shared module. |
| **The shared fields, chips and drawer** | `app_ui::inline_fields` splices `app/templates/shared/clan-fields.html` (`<clan-field>`, `<clan-cite>`, the evidence drawer, `provenance()`, `ClanFields.partView`, the decision view from `GET /decisions`). Brief and Research use it; Territories does not. | The maker inlines clan-fields and registers the facts and findings members, as `make_brief_maker.rs:66+` and `make_campaign_research.rs:58-90` do. A chip on a card is a `<clan-cite>`; an insight line and a campaign line are `<clan-field>`s; a card's "who made it" is `provenance()`. Territories' `refChip`/`resolve` go. |
| **The document lock** | An `approve` decision targeting the document (`crates/napkin-host/src/ops/review.rs:1752`); `lock_number` gives "locked v1" downstream (`ops/read.rs:1177`). | **Not used (owner, fourth round).** The Greenlight approval stays the hand-off, as today: Production counts greenlight approvals for its version (`routes.ts:64-67`). The one difference from Brief and Research. |
| **Linking a source later** | Host `/attach`, `/attach/update`, `GET /upstream`; data under `data.upstream`. | Portals › Link a brief… (the shell's existing Link list, host `/attach`); the page reads `GET /upstream` (already does: `territories/index.html:3840-3850`), shows the nodes, and runs the insights. When the source changes: Portals shows Update; the page shows Brief's "The brief changed" note. |

## 6. The document (`ie.napkin.ideation` 1.0.0, schema version 1)

A new app id, so a new app with its own schema: nothing has to stay compatible with Territories' schema.

- **Kept members:** `schema_version`, `title`, `upstream`, `projection`, `focus` (`sources`, `insights`: the
  insight cards, `ticked` dropped), `crew` (now the board's agents plus "The room", `direction: yours`; Deck's and
  Production's "is this Territories" test needs `crew` as a list: `engine/deck/inputs.py:436-439`,
  `production-tool/web/src/brief/routes.ts:26`), `territories` (the campaigns: the route shape is unchanged),
  `greenlit`, `run`, `finds`, `lookups`, `asks`, `sends`, `review`, `notes`.
- **Removed:** `expeditions`, `journey`, `spread`, `actions` (crew moves), the `pick` gate.
- **New `board`:**
  - `ideas{<hex id>}`: `text` (≤ 280), `kind` (idea, question, line, reference, execution), `by` (person, agent),
    `agent`, `who` (a key of `people`), `from` (an insight), `parents` (one or more cards: a build or a
    combination), `batch` (the cards one request made), `push` (same, opposite, next, rival, words, combine),
    `instruction` (the person's words given to the agent), `rests_on` (cites), `suggested` (cites nobody has
    accepted), `theme`, `state` (live, aside), `picture` (asset id, second cut), `at`.
  - `themes{<hex id>}`: `name`, `line`, `rests_on`, `named_by` (person, agent), `was` (the previous name and line,
    for undo).
  - `people{<hex id>}`: `name`, `out`.
  - `look`: positions of dragged cards, the board's zoom; `x-clan-appearance`.
  - `undo`: the last 20 undoable writes (a new write puts the old value back; history only grows).
  - Limits: 150 ideas, 12 themes, 12 people.
- **Route additions:** `origin.kind: board` and `origin.theme`. Nothing Deck or Production reads changes.
- **Gates:** `campaigns` (pressing Build the campaigns is its approval) and `greenlight`; `gate.of` becomes 2 of
  the new pair.
- **Old Territories documents** belong to `ie.napkin.territories`, which stops being installed. No migration. Their
  routes already copied into decks and films stay there. What the library and the shell show for a document whose
  app is gone is not yet checked; slice 14b checks it and, if it is a dead end, keeps a one-line page that says
  "Made with Territories, which Ideation replaced" and offers Download a copy.
- **Contract hazards fixed in the same slice:** lint skips person-typed text; ids are hex only (a key with "eur"
  trips the price check); `contract.snapshot()` walks map values; the greenlight inputs hash does not read
  `board`, so a new card does not void an approval.

## 7. Model calls

Writers and the judge stay on different models, as today. The owner asked for the best model for the agents'
ideas: **Claude Fable 5.2** (`claude-fable-5-2`). Its price is already in `engine/prices.json` ($8 in, $40 out
per million tokens, twice Opus 5.5). Deployed environments call Claude on Bedrock (`infra/modules/services/main.tf:546`),
and `server/napkin/model_routes.py:57` has no Fable alias, so the slice adds `fable-5.2` to `ALIASES` and checks
the UAT account can call it. Until that check passes, the stage falls back to `claude-opus-5-5`
(`NAPKIN_IDEATION_IDEA_MODEL`).

| Stage (prompt) | When | Reads | Writes | Model | Calls |
|---|---|---|---|---|---|
| `insights` (existing) | Find the insights; a source linked | brief, research | insight cards with evidence | Sonnet 5.5 | 1 |
| `board_seed` | Insights land, once per board | brief, research, insights, the room's cards so far | 3-5 cards per agent, each citing its insight and facts | **Fable 5.2** | 5, in parallel |
| `board_push` | Same way, Opposite, Next door, Challenge, or own words | the card, its parents, the board's other cards (to avoid repeats), sources, the person's words | 2-3 cards (1 for Challenge) | **Fable 5.2** | 1 per request |
| `board_combine` | Ask an agent to combine | the selected cards and their sources | 1 card with several parents | **Fable 5.2** | 1 |
| `board_suggest` | A brief linked to a board with ideas | the room's cards, insights, facts | a suggested `rests_on` per card | Sonnet 5.5 | 1 |
| `board_themes` | Find the themes | every live card (kinds other than "idea" as material), held placements | 3-5 themes, members, proposals for held cards | Opus 5.5 | 1 |
| `board_file` | Group these N | the new cards, the themes | a theme for each; may add one theme | Sonnet 5.5 | 1 |
| `board_redesign` | Redesign / Name this theme | the theme's cards now | name and line (line only when a person named it) | Opus 5.5 | 1 |
| `board_shape` | Build the campaigns | a theme, its cards, sources, the other themes | one route through `routes.shape_route` | Opus 5.5 | 1 per theme |
| `sort`, `distance` (existing) | After each campaign | the route | tier, band, distance | Sonnet 5.5 | 2 per route |
| `world`, `world_checks`, `judge`, `world_more` (existing) | Develop, Greenlight | as today | as today | Opus / Sonnet | as today |
| `board_caption` (second cut) | A picture lands | the picture | a one-line caption | Sonnet 5.5 | 1 per picture |

Deleted: `route_{core,feel,opposite,adjacent,outside,yours,custom}`, `kill`, `spread_repair`, steer, cross,
further, pull, and the legacy CLI stages (`assumed_brief`, `tensions`, `seeds`, `score`, `propositions`,
`baseline`).

**A typical session** (5 starters, 8 requests, 2 combines, themes, one file, two redesigns, 4 campaigns, 2 worlds,
the judge) is about 40 calls. My estimate of the spend before worlds, from token sizes I have not measured: about
$1.50 to $3 with Fable on the idea stages (about $1 to $2 on Opus). The engine's calibration factor (1.71,
`engine/territory/cost.py:38`) suggests real runs come in higher. Today's Claude cap is $3 a run
(`spend.py:33-38`); the board needs a cap per board, not per run, measured in the UAT slice. Every request is one
middleware call, so one meter unit (`crates/napkin-web/src/meter.rs:76-87`); adding, moving or removing a card
calls no middleware and costs nothing.

What the room sees while an agent works: `job.view()` gains `agent` and `reading` (the card or insight it is
working from). The Booth's status and the bottom line's agents item both read it.

## 8. Engine, handler and job

- **`engine/territory/board.py`** (new): `seed`, `push`, `combine`, `suggest`, `themes`, `file`, `redesign`,
  `shape`. Each returns cards or themes plus one decision record each (agent, targets, cites, reasoning).
- **`gates.py`:** `GATES = ("campaigns", "greenlight")`; `next_step` rewritten for board, campaigns, develop,
  greenlight, send. Develop still runs after campaigns, as it runs after Explore today.
- **`world.py`:** `Ctx` stops reading ticked insights; a route's context is its theme's cards and their sources.
  The imports from `routes.py` (`Ctx`, `_Calls`, `_fit`, `NotReady`) move into a small shared module before
  `routes.py` is deleted.
- **`runner.py`:** keeps `Store`, `Session`, `Spend`, `_move`, the lock, `more`, `push`, `rerank`; loses
  `_insights_stage`'s Pick branch, `steer`, `undo` (undo becomes the page's write), and the crew rows in `card()`.
- **Handler steps** (`run_territories@2`): model steps `insights`, `seed_ideas`, `push_idea`, `combine_ideas`,
  `suggest_sources`, `find_themes`, `file_ideas`, `redesign_theme`, `build_campaigns`, plus today's `more`,
  `push`, `rerank_routes`; quick steps as today minus `set_lead`-style crew moves.
- **`job.py`:** per-item decisions (section 5); held paths read from the decision chain; leaf paths in `_paths`;
  `progress()` counts the request's agents, not the crew's headings.
- **Prompts** (new, `engine/territory/prompts/`): `board_seed.md` (one, with a heading per agent lifted from
  today's `route.md`), `board_push.md`, `board_combine.md`, `board_suggest.md`, `board_themes.md`, `board_file.md`,
  `board_redesign.md`, `board_shape.md`. Each says how to treat "no brief linked", and the kinds.

## 9. The canvas

Production's canvas engine places, pans, zooms and draws the lines; cards stay DOM over it.

- It is consumed today only by source import from Production's web app and depends on `@tldraw/store`, `yjs`,
  `rbush` and `zstd-wasm`. Without its checkpoint module it bundled to 239 KB minified (81 KB gzipped), with no
  WASM, worker or fetch (measured in an earlier round). The maker inlines the bundle at a marker, as it does the
  sphere.
- **The lines:** the engine's bound `link` (`records.ts:46-51`, `elements.ts:56-64`) is redrawn from the two ends'
  boxes every time (`render/links.ts:262 linkRoute`), so a branch line follows a dragged card with no stored
  points.
- **Placing:** `boards/sizing.ts placeInBoard`, `growToHold`; `boards/arrange.ts tidy`. A theme and a campaign are
  boards.
- **Fallback** if the spike fails in the app frame: the board rules alone (`sizing.ts`, `arrange.ts`, `bounds.ts`,
  14.5 KB) and the mock's own layout (`arrangeTree`).

## 10. Outside the app

| Place | Change |
|---|---|
| `app/src/frame/tools.ts` | The `territories` key becomes `ideation`, named Ideation, in the same look; `docNoun` "board" / "this board"; `spinHint` for Ideation |
| `app/src/frame/toolCardModel.ts` | Ideation gets New for <client> and keeps the picker as "New from a brief or research…"; noun "board" |
| `app/src/frame/howItWorks.ts` | Ideation's write-up |
| `app/src/shell/landing/tools.ts` | Name Ideation; `startsFromBrief` removed (a new one may be empty); the dim "Idea · Soon" tile removed |
| `app/src/shell/landing/ToolPage.tsx:42`, `:79`; `LandingHome.tsx:103-190` | Copy without Pick, crew or "starts from a brief" |
| `app/src/shell/nui/Dial.tsx`, `territoryCounts.ts` | Name; counts become cards, themes and greenlit |
| `app/src/shell/docTitle.ts` | "Ideation · <Document> · <Client>" |
| `crates/clan-sdk/examples/make_territories.rs` → `make_ideation.rs`; `app/templates/territories/` → `app/templates/ideation/` | `inline_fields`; facts and findings members; accepts Brief and Research as links; id `ie.napkin.ideation` 1.0.0; canvas bundle marker |
| Deck Maker, Production | Readers unchanged (they test the document's shape, not its id). Accept lists gain `ie.napkin.ideation` (`make_deck_maker.rs:42`, `make_production.rs:36`) |
| Host | `ops/read.rs:651` const (carried upstream, brand context, library entry) becomes the new id; a `library.rs` test |
| Production's contract | `document.schema.json:2311` source enum gains `ie.napkin.ideation` and keeps the old id (films made from Territories store it); regenerate `validators.gen.js` and `app-template.gen.ts`; `types.ts:842`, `routes.ts:14` |
| `app/src/frame/tools.ts` `APP_TOOL` | Both ids map to the Ideation key |
| `docs/contracts/territories.md` | §2 to §5.2 rewritten for the board; middleware-api §13 job status |
| `mock-middleware/server.py:2522` | The board steps, for the frontend tests |

**The app id becomes `ie.napkin.ideation`** (owner, fourth round). The old id appears 42 times in 33 files, mostly
named constants. The parts that need care: Production's contract keeps accepting the old id, because films made
from Territories store it as their source; the engine's Python package can keep its name (`engine/territory`) or be
renamed in the same slice (my default: keep it, the name is internal); `scripts/territories-local.sh` becomes
`scripts/ideation-local.sh`.

## 11. What is deleted

Pick and Explore in the template (about 700 lines), `routes.py` except `shape_route` and the checks, the crew
prompts, `kill_crew.md`, steer and cross, the legacy CLI pipeline (`run.py`, `pipeline.py` stages, `compare.py`),
`states/pick.json` and the Explore fixtures, and the tests that only test those (engine `test_routes`, much of
`test_gates`, `test_runner`, `test_insights`; app `territories.test.ts` Pick and Explore cases). Tests that cover
kept behaviour are rewritten to the board, never deleted to go green (the repo's testing rule).

## 12. References

- **Tools:** Miro (one-press grouping), FigJam (grouping as a proposal you adjust; Jambot presets plus "Custom"),
  Microsoft Whiteboard Copilot (called on a selection; Keep, Revert, Regenerate), Springboards.ai (the nearest in our
  category: a wildness dial), Heptabase (a card is one thought with its source), tldraw and Excalidraw (canvas kits,
  not needed). AIDEA (the owner's distant reference): kept the brief at the centre, type-and-Enter, who said it,
  the four pushes, clustering, present; cut funnels, scores, medals, the 3D map, the town.
- **Research** (sources in the previous round's report): AI ideas shown first anchor people and cut their own
  ideas (Fan et al. IJCAI-25; Qin et al. CHI '25); AI help makes ideas more alike (Doshi and Hauser 2024; counter
  evidence Ashkinaze et al.); AI that asks keeps ownership, AI that rewrites does not (Maier et al. CHI '26); easy to
  call, easy to dismiss, one global switch (Horvitz 1999; Amershi et al. 2019); a tissue session shows a few routes
  that differ on the bet (IPA; the repo's `strategic-territories` skill).
- **In the repo:** Brief's per-part decisions and proposals; Research's per-finding decisions; clan-fields;
  Production's canvas engine; the OS frame.

## 13. Slices

Umbrella record `ideation-board`, a small record for each slice, as `features/territories.clan` does. Days are my
estimates.

| # | Record | Days | Done when |
|---|---|---|---|
| 0 | prerequisites | — | `feat/os-bar-portals` merged; the round-two work landed or dropped |
| 1 | `ideation-contract` | 2 | The new app's schema (`ie.napkin.ideation` 1.0.0); fixtures from a brief, empty, ideas, themed, built; `contract.check` passes them |
| 2 | `ideation-mock` | 1 | The mock in the repo; every state at 1280, 1440, 1920, light and dark; **owner approves the design** |
| 3 | `ideation-clan-base` | 2 to 2.5 | Maker inlines clan-fields and members; per-item decisions with targets and cites; the job refuses an unnamed path; held paths read from the chain; proposals recorded |
| 4 | `ideation-canvas-spike` | 1 to 2 | The engine runs in the app frame: a card placed, dragged, undone, a line following it; else the fallback |
| 5 | `ideation-board-ui` | 3 | Slim row, board, typing bar, people, kinds, Booth panes; every person's write is a decision; reload keeps everything |
| 6 | `ideation-branches` | 1.5 | Builds in rows beside their card, lines that follow a drag |
| 7 | `ideation-sources` | 1.5 | Nodes and insight cards through clan-fields; start empty; Portals › Link a brief…; "the brief changed" |
| 8 | `ideation-agents-engine` | 3 | `board_seed`, `board_push` (with words), `board_combine`, `board_suggest`; Fable alias and fallback; job status names the agent and what it reads |
| 9 | `ideation-agents-ui` | 2 | Take it further, combine, accept or ignore a suggestion, the switch for the agents' cards, the Booth and bottom-line status |
| 10 | `ideation-themes` | 4 | Find, file, redesign, name; move, new theme of cards, undo; held cards never moved, proposals shown |
| 11 | `ideation-campaigns` | 3 | One route per theme passes `contract.check`; rebuilt only where the theme changed; out-of-date mark; develop runs after |
| 12 | `ideation-greenlight` | 1 | Greenlight as today on the board's routes; sends to Deck and Production work from a board document |
| 13 | `ideation-delete-crew` | 1.5 | Pick, Explore and the crew code gone; tests rewritten; contract doc rewritten |
| 14 | `ideation-shell` | 1 | Name, plate card, How it works, tool page, dial, counts, tab title |
| 14b | `ideation-app-id` | 1.5 to 2 | New id everywhere in section 10; Production's contract takes both ids and its validators are regenerated; a document whose app is gone has a page that does not dead-end |
| 15 | `ideation-uat` | 1 | Live walk on UAT from a brief and from empty, under a named cap; spend measured |
| | **First cut: about 30 to 36 days** (estimate) | | |
| 16 | `ideation-present` | 1 | The board alone, large, in the frame |
| 17 | `ideation-recap` | 1 | Share › What the room said (one page) |
| 18 | `ideation-pictures` | 2 | A picture or sound file as a card; caption written once |
| 19 | `ideation-thin-areas` | 1 | At grouping, ideas for directions the board is thin in |
| after | `ideation-voice` | 3 to 4, once a speech-to-text service is chosen | Microphone in the shell, words into the typing box |

Dropping the old flow saves the flag, the two modes and the compatibility tests (about 3 days against the last
plan); making it a CLAN app like Brief and Research adds about 2.5 (clan-fields, per-item decisions, held paths);
the new app id adds about 2.

## 14. Before any code

1. Prerequisites in slice 0.
2. Worktree `/home/shrey/Code/Napkin/napkin-wt-ideation-board`, branch `feat/ideation-board` from `origin/develop`.
3. `FEATURE_AGENT=claude scripts/feature new ideation-board "Ideation: the room's ideas into campaigns"`; the
   design written from this plan with `clan patch-data` (problem, done_when, non_goals, prior art, approaches,
   rework risks, touches, breakage, test plan, rollout).
4. Slice 2's mock and screenshots; **stop for the owner's approval** (`design.approved_by`,
   `scripts/feature status ideation-board designed`). No feature code before that.

Commits are the owner's: no co-author trailer, no "Generated with" line (CLAUDE.md; `.githooks/commit-msg`).

## 15. Verification

- `scripts/check.sh --list`, then per slice: `--only engine,conformance,frontend,rust,licences` (schema, fixtures,
  template); `--only middleware,mock-backend,licences` (handler, job); `--only production-tool` (the route reader
  test against a board document).
- Fixtures: `cd engine && PYTHONPATH=. python -m territory.example_build` and `--check`.
- Local walk (`scripts/territories-local.sh`): from a brief — find insights, type 12 ideas as three people with
  kinds, push one each way, own words, combine two, find themes, type two more while it runs, move a card, make
  and name a theme, redesign one, undo, arrange by theme, build campaigns, develop, greenlight, Portals › Deck. From empty —
  type ideas, ask an agent, Portals › Link a brief…, accept two suggestions, carry on to Greenlight. Then open an
  old Territories document from the library and see where it lands.
- Browser: `board.spec.ts` at 1280×800, 1440×900, 1920×1080; the Decisions drawer shows one decision per card, by
  the right agent, with its cites.

## 16. Open decisions

Settled in the fourth round: the app id (rename), the lock (none), the models (Fable for ideas only), the steps
(three).

1. Still my readings, not confirmed: starters are 3 to 5 **per agent** (15 to 25 cards); "people" are names typed
   in the room, not the studio's sign-in list.
2. The board's spend cap, set from the UAT measurements.
3. A speech-to-text service, before the voice slice.
4. The engine package name: keep `engine/territory` (my default) or rename it with the app.
