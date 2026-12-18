# Set: the final design plan (v2 of set-build-plan.md)

Date 2026-12-18. Owner: Shrey. Status: **for approval**. No feature code is written until the owner approves
(CLAUDE.md, workflow step 3).

This plan is one document with three detailed appendices. Each appendix is complete on its own topic, and this
page says what was decided and why.

| Part | File | What it holds |
|---|---|---|
| This page | `PLAN.md` | The decisions, the build order, the test bars, risks, and the owner's questions |
| A. Engine | `docs/engine-section.md` | What six test cycles proved, the 9 surviving architecture elements, residual risks |
| B. Integration | `docs/integration-plan.md` | Every repo file the node touches, the package, data shape, relay, CI, licences, the 12 feature records, 15 rework risks, 17 corrections to the old plan |
| C. Interface | `docs/ui-spec.md`, `docs/ui-research.md`, `docs/mockups/*.png` | The room, the workspaces, the viewport, proposals, checks, look, shots, hand-over; 16 adopted patterns from Blender, SketchUp, Unreal, Cvent, Forma, Cine Tracer and the 2023–2026 AI layout papers |

The behaviour contract the engine is held to: `docs/contracts/CONTRACT-c6.md`.

---

## 1. What Set is, in one paragraph

Set is a node on the Production Tool canvas. It opens a 3D room where Claude lays out an event site (stages,
stall grids, shop streets, fences, crowds, cameras) from a brief and linked pictures. A person moves and pins what
matters. The engine checks the built scene (overlaps, fire lanes, blocked paths, camera views, art sharpness,
budgets) and refuses anything that would move a pinned item. Brand art goes onto named surfaces. Saved cameras
make stills for the Storyboard, and camera moves make guide clips that Runway restyles into a video. The engine
runs in the browser on three.js. Claude only proposes typed changes and never computes geometry.

## 2. The ten decisions

| # | Decision | Why (evidence) |
|---|---|---|
| D1 | **Claude writes kit-kind items, not bricks.** v1 has 14 structure kinds and 14 generator or rule kinds, with relations "along", "from_row", "for" and `gaps`. The brick DSL of old §4.2 moves to a later feature, `set-structures` | Six red-team rounds and 1,150 fuzz plans per run passed on kit kinds. Bricks were never built or tested (A §3; B corrections 1) |
| D2 | **The node copies the Art Director template.** It is an overlay room opened from a card in its own layer (`campaign/sheet.ts` pattern). It is not a CardKind stage | It leaves shared shell code (`StageName`, `route.ts`, `CardKind`) alone, so `card-kind-unify` is dropped. A deep link can come later without rework (B §2, risk 6) |
| D3 | **A sibling package, `production-tool/set-engine/`.** Strict TypeScript, imported by source like canvas-engine, with `three` pinned exactly to 0.181.2 | The engine has to run without React, in a worker, and later in a server render. Shader patches break on three upgrades. The cost is 8 edits outside the package plus a person's licence approval for the new root (B §3) |
| D4 | **The data is `sets[set_…]` with `items` keyed by id and ordered by `rank`.** Writes are PatchBus field patches, undo is `LocalUndo` (not yjs), and a proposal is one atomic batch and one undo step | This gives per-field conflicts, per-action undo and patch-path-safe ids. A plan is kilobytes and stays inline, not a JSON asset (B §4) |
| D5 | **The validator and schema come from one source.** `plan/schema.ts` generates `set-plan.schema.json` and `set-kit.json`, and CI fails on a diff | Without that, the hardened gate (`validate.js`) and the relay's JSON Schema drift apart (B risk 2) |
| D6 | **`set_plan` is a Claude-only relay op**, in `INTERNAL_OPS`, with `settle()` and a passthrough. The relay checks shape only. The browser applies, compiles and checks, and sends issues back for at most 3 rounds. A whole site is split into steps (site and paths, units, people and dressing) | The relay is a 120 s Lambda, and the size planner has already hit that limit. One compiler (TS) and one place for pin safety (B §5, risk 7) |
| D7 | **Compile runs sliced on the main thread first, then moves to a worker** (`set-engine-worker`). The art atlas stays on the main thread behind an art-request boundary, and per-instance state replaces module globals | Sliced compile is proven (B6). The remaining long tasks are GC on the main thread. The atlas inside compile is the only thing stopping a worker (A risk 1; B risk 3) |
| D8 | **Three workspaces: Layout, Look, Shots.** Proposals show as ghosts plus a Booth card that can be ticked change by change. Checks go in a dock with Show, Fix and Ask. Pins show everywhere, and a person's edit pins the item | The research and the host's rules: no chat, cards in the Booth, one action = one undo step, no prices on screen (C) |
| D9 | **Stills and clips are made in the browser.** A still becomes a `layout` ref linked to the storyboard. A clip becomes a `set_render` generation, and set-to-video uses `clip_edit` or `frame`+`clip`. Logo lock is composited in the browser, not in stitch | Stitch is ffmpeg-only. One implementation of the surface tracks. A server render is a later feature with infra (B risks 8–9) |
| D10 | **The red-team harnesses and the fuzzer become the CI acceptance suite.** Counts (calls, triangles, MB, issue sets, pin safety) are hard gates. Timing rows are quarantined on shared runners and run nightly on a fixed machine | About 600 rows. Timing is noisy on shared CPUs (seen in this test loop itself) (A §How; B §6) |

## 3. Conflicts between the appendices, settled here

1. **Card and route.** The UI spec §1.1 puts the card in `canvas/nodes/cards.tsx` with `CARD_SIZE` and a route
   `/p/<project>/set/<id>`. Per D2, the card is drawn by `web/src/set/SetLayer.tsx` and `SetCard.tsx`, and the
   room opens through `set/sheet.ts`. The route waits for a later deep-link feature. Everything else in the spec's
   §1.1 (head, picture, pills, ports, selbar actions) stands.
2. **`generates`.** The spec says `generates: false`, but the integration plan says true if a set sends jobs. A set
   sends `set_plan`, and in M5 renders. Use `generates: true` once `set-agent` lands, and false before.
3. **Undo.** Both appendices agree on `LocalUndo`. Old §3 and §12.4 (yjs) are withdrawn.
4. **Phases.** Old §3 has per-structure states (box → approved → building → built). v1 uses workspaces with an
   "approved by" mark per workspace (spec §15.2). Per-structure states come with `set-structures`.
5. **Prices.** The old hand-over mock showed credits. Prices are dropped, and costs show in Decisions only.

## 4. Build order (12 feature records, one PR each into `develop`)

All records are `owner: Shreyansh Soni`, on branch `feat/<slug>`. The full `done_when`, touches and sizes are in B §8.

| Phase | # | Feature | Delivers | Depends on | Size |
|---|---|---|---|---|---|
| **M0 contracts** | 1 | `set-contracts` | `sets` map, `set.schema.json`, generated `set-plan.schema.json` and `set-kit.json`, link rows, `set_plan` op, `flags.set` off by default, README item 33 | none | 3–4 d |
| **M1 engine** | 2 | `set-engine` | The prototype ported to TS (validate, compile generator, checks split one per file, pins, proposals, atlas, crowd, scene), unit tests, seeded fuzz, bench, browser acceptance on SwiftShader, licence root approved by a person | 1 | 2–3 w |
| | 3 | `set-engine-worker` | Geometry, checks and proposals in a module Worker; art requests on the main thread; equal results to the in-thread path | 2 | 1 w |
| **M2 node and room** | 4 | `set-node` | + Node → Set, link pictures, the Layout room (outliner, gizmo, snapping, measurements, inspector from schema, pins, checks dock), undo, card view; behind `flags.set` | 1, 2 | 2 w |
| **M3 Claude** | 5 | `set-plan-relay` | `set_plan` on the relay with `settle()`, passthrough, prompt v1, recorded eval; MockRelay fixtures | 1 | 1 w |
| | 6 | `set-agent` | Brief → rounds of propose, apply, compile, issues (at most 3); the proposal card with per-change ticks and "if applied" deltas; one undo step per round | 4, 5 | 1–1.5 w |
| **M4 views** | 7 | `set-views` | The Shots workspace's camera list; a still from a saved camera lands as a `layout` ref linked to storyboard or shot | 4 | 1 w |
| **M5 look** | 8 | `media-licence-tier` | `licences/media.toml` and a scanner for CC0 and CC-BY textures (owner-approved change) | owner | 2–3 d |
| | 9 | `set-dressing` | The Look workspace: KTX2 kit materials, art from linked refs onto surfaces, "Will it look sharp?", generation for a surface | 6, 8 | 3 w |
| **M6 video** | 10 | `set-clip` | Camera moves, timeline, browser render to MP4 (Firefox fallback), upload as a `set_render` generation | 4 | 1.5 w |
| | 11 | `set-to-video` | Make video sheet: guide clip plus restyled keyframes → `clip_edit` or `frame`+`clip`, segments chained, logo lock composited | 10 | 2 w |
| **Later** | 12 | `set-render-relay` | A server render on a container task (infra applied by a person) | 10 | 1–2 w + infra |
| | – | `set-structures` | The brick DSL and per-structure phases, with their own red-team round | 2, 6 | tbd |

**The critical path to a demo-able product** (a person and Claude block out a site, fix the checks and send
stills to the storyboard) is 1 → 2 → 4 → 5 → 6 → 7, about 8–10 weeks agent-built with owner review. Items 3 and 5
can run alongside 4.

## 5. How each feature is designed and built (repo workflow)

Each record goes through `scripts/feature new` (with `FEATURE_AGENT=claude`), then a design written with
`clan patch-data` (problem, `done_when`, prior art, two or more approaches with one chosen, rework risks, touches,
breakage, test plan, rollout). Then the owner approves it, and `scripts/feature status <slug> designed` runs. The
appendices already hold the material for every required field. B §8 lists which `designed` gate checks each field.
Each PR runs `scripts/check.sh`. Contract PRs also run `--only rust`, because `app-template.gen.ts` reaches
napkin-host's tests (B risk 14).

## 6. Acceptance bars (every engine PR)

| Bar | Promise | Gate in CI |
|---|---|---|
| B1 | ≤ 300 draw calls, ≤ 2 M triangles, ≤ 256 MB texture per camera frame, shadows included; anything over is named in an issue | Hard (bench counts) |
| B2 | Checks fire on real problems and stay silent on clean layouts | Hard (red-team rows) |
| B3 | Bad input refuses only its own item, naming the field; no NaN reaches the GPU | Hard (fuzz and rows) |
| B4 | No proposal can move, resize, unpin or remove a pinned item, directly or indirectly | Hard (fuzz and rows) |
| B5 | The same document gives the same scene, issues, prompt and pixels; the newest build wins | Hard (fuzz and pixel hashes) |
| B6 | No main-thread task over 50 ms while building, proposing or swapping art | Nightly on a fixed machine; a PR run reports but doesn't block |
| B7 | Plan text can't steer the video prompt or the issue text | Hard (fuzz whitelist and rows) |

## 7. Where testing stands (eight red-team rounds, then cycle 9)

The final engine is `prototype/engine/` (scratchpad snapshot `engine.c9-final`, hash `fae4101c…`). Its behaviour contract is `docs/contracts/CONTRACT-c9.md`. The
loop ran its full eight independent rounds; round 8, the last, found 9 failures. With the owner's go-ahead, cycle 9
fixed them. **Cycle 9 is checked only against round 8's own frozen tests and the earlier gates, not by a fresh red
team**: a ninth independent round, or the red team planned for the port, is what would test it.

| Round | Rows | Found on the engine it attacked | On the final engine (gate c9c) |
|---|---|---|---|
| 1 | about 200 | (the original POC) | every scenario passes, apart from rows already disputed or not run; S3 (400-logo wall) misses B6 intermittently, see below |
| 2 | 85 | | 81 pass; the other 4 are the rows adjudicated in cycle 3 |
| 3 | 92 | | 91 pass, 1 withdrawn |
| 4 | 112 | | 106 pass, 5 disputed, 1 withdrawn, 0 fail |
| 5 | 118 | | 107 pass, 4 disputed, 0 fail |
| 6 | 117 | 19 fail | 110 pass, 0 fail, 3 disputed, 2 withdrawn, 1 contract-corrected, 1 superseded |
| 7 | 89 | 22 fail | 85 pass, 0 fail, 4 withdrawn |
| 8 | 120 | 9 fail | 115 pass, 0 fail, 2 disputed, 3 withdrawn (round 8's own adjudications) |
| Fuzzer | 1,000 + 150 big a run | | 0 crashes, NaN, pin breaks or determinism breaks. 8 per 1,000 and 5 per 150 builds had one task of 51–82 ms |

**What cycle 9 fixed (round 8's failures):**
- Pins: an unnamed pinned item is known by an engine-only id that no plan or proposal may use, so nothing can pose
  as it (S2.11). A pinned crowd's print now holds where each person stands, so a stall added inside it is refused
  (S2.13).
- Valid input: a host is always placed before what is placed on or from it, whatever the plan's order (S1.6, S1.7).
  `name` is accepted on every item (S12.3).
- Clear issues: a tent opening with no wall is refused with an issue (S4.12). A missing gap item gets one issue, not
  two (S5.6). More than 20 skipped slots in a row become one counted issue (the 12,972-issue flood, E2).
- Same picture: a shot from a new camera repacks the crowd, so shot order no longer matters (S10.7). A still frame
  repacks nothing. The first version of this fix repacked every frame and broke two older rows; the gate caught it.
- Big input: a list longer than any field allows is refused unread. Each entry is read within a 1 M-value budget,
  and the reader pauses between entries. The E1 case went from 54–126 ms to 0 ms in 9 of 9 runs.
- Prompt: more backslash look-alikes fold to `/` (S8.4).

**Open, with evidence:**
- **B6, rare single long tasks.** One task of 51–82 ms in about 1 % of fuzzer builds. Rerun alone on a fresh page,
  none of cycle 8's flagged seeds repeated (33 reruns; cycle 9's flagged seeds were not rerun); cycle 7 traced this to garbage collection on a
  page reused for many builds. Round 1's S3 (400 logos) misses intermittently too: 1 run in 5 on both the round-8
  and the cycle-9 engine (53–64 ms), so it predates cycle 9. D7's worker is the structural fix: compile off the main
  thread.
- **Contract questions from round 8 (owner decisions, §9):** every ordinary row of stalls warns under the lane rule;
  a proposal too big to check refuses all its changes, harmless ones too; a raw right-to-left mark in a camera name
  shows in `issue.id`; a flag on a pinned pole_row is refused, because it takes the lamps' place.

**What nine cycles taught:**
- Every independent round found something. The failures narrowed: from whole sets failing and silent pin moves, to
  generated ids, crowds inside pinned zones and plan order. They never reached zero under a fresh team, so nothing
  here proves the engine can't fail.
- Fixes cause regressions. In cycle 8, two of my changes broke a round-1 and a round-6 row; in cycle 9, the crowd
  fix broke a round-1 and a round-5 row. Only the frozen tests of earlier rounds caught them. D10 (the harnesses
  become CI) is therefore the most important decision in this plan.
- Design rules for `set-engine`:
  - no plan field may change only the checks or only the picture (cycle 7);
  - a pin's identity must never be derivable by anyone else (round 8);
  - every check reads the built result;
  - every reader of plan input is sliced.

**The honest read:**
- All eight rounds' frozen tests pass on the final engine, apart from intermittent single long tasks.
- B1 (budgets), B2 (checks, against the contract), B3, B4, B5 and B7 hold on everything tried so far. Cycle 9's
  fixes have not yet faced a fresh red team.
- What the build inherits: 8 frozen harnesses (about 930 rows), a fuzzer, a contract and 9 cycles of fixes. Ported
  to CI (D10), they keep the port from losing what was fixed. Before launch, a fresh red team attacks the port.

## 8. Risks that could make us redo work (top 8 of B §9 and A)

1. **Document shape.** If items are an array, every edit becomes a whole-plan write. Settled by D4 in the first PR.
2. **Two validators drifting.** Settled by D5.
3. **Art inside compile and module globals.** These block the worker and more than one set per page. The
   art-request boundary goes into the first engine PR, even before the worker.
4. **three.js shader patches.** Pin `three` exactly, and keep a SwiftShader pixel test per patched material.
5. **The 120 s Lambda.** Plans are made in steps from day one.
6. **Real GPUs are untested.** The first task in M1 is a device matrix run (Intel and Apple integrated, Windows
   ANGLE/D3D, Firefox on Linux).
7. **Firefox video encoding.** `set-clip` needs a WebM fallback or the server render.
8. **Asset hosting.** Up to about 20 MB of kit can ship in the image. A larger library needs the media base and
   an upload path (infra a person applies).

## 9. Decisions only the owner can make

These are blocking for the feature named. The recommended answer comes first.

| # | Question | Recommendation | Blocks |
|---|---|---|---|
| O1 | Fire lanes are strict: gaps inside generated grids count. The demo food court (back-to-back rows at a 6 m pitch) gets warnings. Keep this? | Keep strict, and offer a per-item "service aisle" exemption later | set-engine |
| O2 | Approve the new licence root `production-tool/set-engine` in `policy.toml` (a person sets `NAPKIN_LICENCE_APPROVED`) | Approve; the only runtime dependency is three (MIT) | set-engine |
| O3 | A media licence tier for CC0 and CC-BY textures | Yes, before any kit textures | set-dressing |
| O4 | Package (D3) or a folder inside web | Package | set-engine |
| O5 | Who signs Set's cards in the Booth: a new cast member or Dex | A new cast member ("Set agent" for now) | set-node |
| O6 | Add a `why` per change and a `fix_patch` per issue to the contracts | Yes to both | set-contracts |
| O7 | Auto-pin on every person's edit, on by default | Yes, with a per-person setting | set-node |
| O8 | 32 px controls on a fine pointer (rooms say 44) | 32 fine, 44 coarse | set-node |
| O9 | Metres only in v1 | Yes | set-node |
| O10 | Safety wording: checks are "for the picture, not a safety assessment"; show 2 and 4 people/m² figures? | Show, with that wording | set-node |
| O11 | Per-piece overrides in generators (move one stall of a grid) | Later | set-agent |
| O12 | Claude model and effort per `set_plan` step, and the cost booked per round | Opus at medium for layout, lower for fix rounds; measure in the eval | set-plan-relay |
| O13 | Set-to-video needs `flags.feelEdit` (off by default) or a new flag, and new sheet alternates for surface generation | A new `flags.setVideo`, with live checks | set-to-video |
| O14 | Room theme: follow the person's light or dark choice | Follow | set-node |
| O15 | Presence in the room (who is here, their selection) | Comments only in v1 | set-node |

## 10. What was corrected from the old plan

B lists all 17 corrections. The ones that change scope:
- Brick DSL and phases → later (D1).
- yjs → LocalUndo (D4).
- `NO_DIRECTOR_OPS` → `INTERNAL_OPS`; relay fields are camelCase.
- `customdata.schema.json` added.
- The relay is a Lambda, not ECS.
- `three-mesh-bvh` dropped.
- check.sh wants `production-tool` and `image`.
- Logo lock in the browser, not stitch.
- Fly, Walk and Top cameras and the `sites` map are new work, not existing.

## 11. Pictures

`docs/mockups/` holds six renders, made from the prototype engine with placeholder art:
- 0-canvas: the node on the canvas;
- 1-layout: the Layout workspace;
- 2-review: a Claude proposal under review, with ghosts, ticks, refusals and "if applied";
- 3-look: art on surfaces;
- 4-shots: cameras and timeline;
- 5-handover: Make video.
