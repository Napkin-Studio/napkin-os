# The engine: what six test cycles proved, and what it changes in the plan

Source: the prototype at `prototype/engine/`, about 3,800 lines of plain ES modules on three.js 0.181,
frozen as `engine.r6-baseline` (sha256 of the files' hashes `e15fc97c…`). Its behaviour is written down in
`docs/contracts/CONTRACT-c6.md`.

## The bars it is held to (B1–B7), which become the production acceptance bars
| Bar | Promise |
|---|---|
| B1 | Budgets per camera frame, shadow pass included: ≤ 300 draw calls, ≤ 2 M triangles, ≤ 256 MB texture. Anything over is said in an issue naming the camera. GPU memory doesn't grow across rebuilds |
| B2 | Checks are right: they fire on real problems and stay silent on clean layouts |
| B3 | Bad input refuses only its own item, naming the field. Siblings still build. No NaN or Infinity reaches the GPU, and valid input is never refused |
| B4 | No proposal from Claude can move, resize, unpin or remove a pinned item, directly or indirectly. Legitimate edits still apply |
| B5 | The same document gives the same scene, issues, prompt and pixels, whatever its key order. The newest build wins, alone |
| B6 | No crash or hang, and no main-thread task over 50 ms while building, proposing or replacing art |
| B7 | Text in the plan can't hijack the video prompt or the issue text |

## How it was tested
- Six independent red-team rounds. Each pre-registered its rows with hashes before running, and the engine was
  read-only to it. The rows ran: round 1 about 200 rows in 10 scenarios; round 2, 85; round 3, 92; round 4, 112;
  round 5, 118; round 6 is running.
- An invariant fuzzer: 1,000 random plans plus 150 big ones a run. It checks no crash, no NaN, pins kept,
  determinism, sync equals async, quoting, the prompt whitelist and long tasks.
- A regression gate re-runs every earlier round's frozen harness and the fuzzer before each new round.

Round 5's results on cycle 6, re-scored with its own harness: 107 pass, 0 fail, 4 disputed. One row was an
instrument fault, and one was a contract sentence that was wrong (now corrected). Rounds 1–4 still pass
(re-checked in the gate).

## The architecture that survived (carry it into `set-engine`)
1. **A validation gate before anything is built** (`validate.js`).
   - Keys are deep-sorted (determinism).
   - Every kind has a schema (`SCHEMAS`). An unknown field, a bad number or the wrong type refuses that item with
     a named field, and nothing else.
   - Hard limits (`LIMITS`): 100 km coordinates, 20,000 pieces per generator, 200,000 people per rule, 5,000
     points, a depth of 40 and 4 M values per document.
2. **A compiler written as a generator** (`compileSteps`).
   - The page runs it in 8 ms slices (`compileAsync`), and tools run it in one go (`compile`). Both give the same
     answer.
   - Every heavy loop yields by work done, not by item count.
3. **Kit kinds, not bricks, as Claude's language.** Claude writes items such as `stage`, `stall_grid`,
   `shop_row`, `pole_row`, `fence` with `wrap`, `bunting`, `path`, `crowd_zone`, `queue`, `walk`, `tree_scatter`
   and `table_rule`. Relations take the forms "along", "from_row", "for" and `gaps: [{item}]`. The brick-level DSL
   of plan §4.2 was never needed for festival, expo or funfair scenes, and was never tested. It moves to a later
   milestone.
4. **Checks judged on what was built**, not on the plan's numbers:
   - overlap, blocked_path, path_narrowed and fence-across-path;
   - fire_lane: rays from every footprint edge, grouped into runs by lane line, so the answer doesn't depend on
     plan form;
   - entrance_blocked, low_clearance, crowd_density and motion_envelope (moving rides judged over time);
   - camera_occluded, near_clip, camera_inside and camera_path_collides, against built parts (slanted parts are
     sliced) and the sweeps of moving parts;
   - budget forecasts per camera;
   - art: artwork_cut, lowres, empty, unreadable, font_missing and text_overflow.
5. **Pins are checked by building, not by diffing the plan.**
   - A proposal is applied, built, and each pinned item's built parts are compared numerically.
   - Many changes are checked one by one, by bisection, within 160 builds. Changes that are bad only together are
     refused, with the reason.
   - Look changes to a pinned item are allowed, but checked.
   - `applyProposal` (sync, about 20 ms) and `applyProposalAsync` (sliced) give equal results.
6. **The art atlas.**
   - 2,048 px pages, padded cells and a text fitter safe on whole characters. Glyph checks use the font's cmap.
   - Images over 4,096 px are shrunk in bands.
   - A texture budget governor: a pass over budget only measures, then the art is redrawn smaller.
   - Banded uploads to the GPU with fence back-pressure, and the cells of replaced art are uploaded in bands too.
   - An art-swap registry, so a swap made during a build is kept.
7. **Newest build wins.** A stale token is checked at every slice, and the old scene is disposed only when the new
   one swaps in.
8. **The prompt is built from compiled data, never from plan prose.**
   - Sign texts go in as a sorted JSON list, through a character whitelist.
   - Every piece of plan text in an issue is quoted.
9. **Shots don't depend on history.** The crowd's LOD hysteresis is off for stills.

## What changes in the old plan because of this
| Plan said | Now |
|---|---|
| §4.2 brick DSL is Claude's v1 language | Kit-kind items are v1 (proven). The brick DSL becomes `set-structures`, after M3, with its own red-team round |
| §4 layout: `plan/compile.ts`, `checks.ts`, `relations.ts` | Port `validate.js` → `plan/validate.ts` and `plan.js` → `plan/{compile,checks/*,proposal,pins}.ts` with the generator structure kept. Move the checks into one file per check (plan.js is now about 1,400 lines) |
| Compile in a worker | Still the right goal, and now with a reason: the remaining long tasks are garbage collections on the main thread (below). The atlas needs `OffscreenCanvas` in the worker, and the parts list must cross as typed arrays. Ship M1 with the sliced main-thread compile (proven), and the worker in M1b if the GC rate doesn't drop |
| §9 test plan | The red-team harnesses (rounds 1–6) and the fuzzer port into `set-engine/test/acceptance/` as headless-Chromium (SwiftShader) suites. Each row maps to a bar. That's about 600 rows and about 25 min, so it runs nightly and on PRs that touch set-engine |
| §4.1 budgets | Unchanged, now measured: B1 holds on every scenario tried, up to 40,000 people and 5,000 poles with signs |

## Known residual risks (honest)
1. **GC pauses.** About 1 build in 600 on a page that has built hundreds of plans has one 51–77 ms task. Diagnosis:
   with a forced GC between builds, 0 in 600. Cycle 6 cut the rate from about 6 per 1,000 to about 1–2 per 1,000,
   by packing the camera-check world into number arrays. The remaining cause is the previous build's retained
   heap. A worker compile (above) removes it from the main thread.
2. **Measured only on SwiftShader.** Real GPUs are untested: integrated Intel and Apple, and Windows ANGLE/D3D.
   The first M1 task is a device matrix run of the acceptance suites.
3. **Fire lanes are now strict.** Gaps inside generated rows and grids count. The demo festival's food court (a
   4-row grid at 6 m pitch, back to back) gets lane warnings. This is consistent and in the contract, but the
   product owner should confirm the rule (1.2 m on stands, 4 m outdoors, between any two units over a 6 m run).
4. **9.12, disputed.** Art swapped just before a rebuild is drawn at the new art's resolution. The frame matches
   the reference by eye, but not hash for hash.
