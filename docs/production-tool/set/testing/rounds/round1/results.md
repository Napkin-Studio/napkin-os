# Set engine: red-team results (round 1, re-run after fixes)

Run on 2026-12-17 with `node run.cjs` in headless Chromium on SwiftShader (no GPU). The spec is `redteam-spec.md`, the scenarios are in `scenarios.json` and the raw results are in `results.json`. Screenshots are in `shots/<S>/`.

**Verdict: not passed.** Two gaps fail the pass bar (§3):

- **Main-thread long task (§3.1):** compile and build run as one task. It took 237 ms in S1, 537 ms in S2 and 731 ms in S3, all over the 50 ms limit. The small scenarios land near 50 ms, so they pass or fail depending on timing.
- **S7 moving-ride occlusion (§3.2):** a gondola that crosses `ground_cam`'s view is not reported, and the check has no time windows.

Every other check that ran either passed or is disputed below, with the reason.

| Scenario | Pass | Fail | Not run | Disputed |
|---|---|---|---|---|
| S1 megafest-40k | 17 | 1 long task 237 ms | 1 fps | – |
| S2 ribbon-2km | 16 | 1 long task 537 ms | 1 fps | 1 |
| S3 logo-wall-400 | 17 | 1 long task 731 ms | 2 fps, dressing sets | 2 |
| S4 babel-signs | 14 | 1 long task 53 ms | 2 fps, HarfBuzz | 2 |
| S5 overlap-truth | 27 | 1 long task 60 ms | 2 fps, fix-as-patch | 1 |
| S6 pretzel-path | 18 | – | 1 fps | – |
| S7 rides-in-motion | 14 | 2 moving occlusion | 4 fps, segments, logo-lock, LOD seams | – |
| S8 camera-hell | 29 | – | 1 fps | – |
| S9 impossible-brief | 18 | – | 3 fps, Claude loop ×2 | – |
| S10 booth-and-garbage | 31 | – | 2 fps, relay validator | – |
| **Total** | **201** | **7** | **19** | **6** |

The precision and recall the spec asks for in S5 are both 1.0 (spec §3.3). In S8 and S10, which get no slack, every check passed.

## Budgets (calls include the shadow pass)

| | Worst calls | Worst triangles | Texture |
|---|---|---|---|
| S1 (40k people) | 26 | 1.30 M (crowd_pov), 1.32 M (stage_back) | – |
| S3 (400 logos) | 21 | 0.09 M | 234 MB in 11 atlas pages |
| Limit | 300 | 2 M | 256 MB |

S3 comes within 22 MB of the texture limit. Atlas pages are 16 MB each, with no compression and no streaming, so a wall twice the size would fail. Texture streaming and mip pages are planned for M1.

## The real fails (design work, not test tuning)

1. **Compile and build run on the main thread.** Move compile into a Worker that renders the atlas through OffscreenCanvas and posts back typed arrays, then hand the GPU uploads out across frames. That keeps the open within budget and removes the long task.
2. **No time-windowed occlusion for moving parts.** Rides are checked as their full sweep, which is right for collisions and wrong for occlusion. The fix is to sample `frame(t)` over the camera's shot window and report `{camera, blocker, t0..t1}`.

## Disputed, and why

| Expectation | What we found |
|---|---|
| S2: `blocked_path` silent on the stages | The scenario's own `p_spine` runs from x −995 through both stages. The engine is right to flag it. |
| S3: `artwork_cut` on L046, a 1:20 logo tiled | A 0.05 m copy fits a 2.45 m panel exactly 49 times, so no copy is cut. With a count that isn't whole, the check fires; we tested that separately. |
| S3: zero bleed between 800 logos with colours > 20 dE2000 apart | That art can't be made: greedy packing in sRGB finds only 32 such colours. We prevent bleed by construction instead: each cell has 16 px of padding filled with its own background, which covers mip levels 0–4. |
| S4: `text_overflow` on the long name | It fits on 2 lines at 19.7 px, above the 18 px minimum, so there is nothing to report. |
| S5: blocked_path on st_bad, depth 1 m | We report 0.5 m. The red team assumed `w` runs along x. Our convention is that `w` is the frontage, and this stall faces west. Every other S5 truth matches exactly. |

## Not run

- **60 fps:** needs a real GPU (manual check, spec §3.1).
- **HarfBuzz advance widths:** the harness has no reference shaper.
- **Fixes as patches (S5):** fixes are sentences today, not `applyProposal` patches.
- **The Claude loop (S9):** not in the prototype.
- **Relay validator (S10):** belongs in M0 set-contracts.
- **Dressing sets (S3):** belongs in the M1 dressing layer.
- **Guide-video segments, logo-lock and LOD seams (S7):** no exporter yet.

## How the adapter read each scenario

The adapter in `adapter.mjs` turns each scenario into the plan language. Where a field was ambiguous, it recorded how it read it:

- S1: food stalls face their aisles.
- S2, S4, S9: `offset_m` is read as the distance from the centre line to the stall front.
- S3: the 15×10 grid becomes 150 signs, numbered row by row from the north-west. L046 is tiled on the wrap's first panel.
- S5: `sr_gate` is a terrace of 3 shops; row_a and row_b become columns of 10 stalls, 4 × 4 m.
- S9: the LED tower is a 3×3×8 m box, and an area with no count holds tables but no people.
- S10: a screen with both a position and an attach uses the position. Stools are 0.4 m props.

## Fixed between the first run and this one (be honest about this)

The red team wrote the spec without seeing the engine. About 15 of the checks it named didn't exist when the run started: `fire_lane`, `entrance_blocked`, `crowd_density`, `motion_envelope`, `low_clearance`, `camera_inside`, `near_clip`, `camera_occluded`, `camera_path_collides`, `rule_unsatisfiable`, `artwork_cut`, `artwork_lowres`, `artwork_empty`, `sign_empty`, `stale_proposal`, `pinned_moved`. All of these were built during this round.

Other changes made after seeing failures:

- Explicit structures are placed before generators.
- An entrance counts as in the site by its centre, and arches are exempt from the fire-lane check.
- A camera's view cone reaches no more than 0.3 × the distance to its look point.
- The camera's host structure is skipped in the occlusion check.
- Signs are unlit and not tone-mapped, so brand colour comes out at dE 0.0. The cost is that signs take no shadow.
- Atlas padding went from 4 px to 16 px, which fixes the 15 px swap residue in the S3 aerial view.

These changes were made after seeing the tests, so this run is partly teaching to the test. The honest next step is a **fresh red-team round**: a new agent writes new scenarios without seeing this report or the fixes.
