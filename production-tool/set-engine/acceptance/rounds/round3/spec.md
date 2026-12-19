# Red team 3: pre-registered spec

Engine under test: `setdemo/engine/` (three 0.181.2), page `engine/run.html?w=1600&h=900`.
Written from reading the engine code and `set-build-plan.md` only, before anything ran against the engine.
Plans and proposals are in `scenarios.cjs` (same freeze). After the freeze, neither file changes.

## Conventions used by every row

- **Issue names X**: `issue.id === X`, or `issue.ids` contains X, or (for art issues, whose id is `<item>.<slot>`) `issue.id` starts with `X.`.
- **Problem issue**: an issue with `level` `warn` or `error`. `info` never counts as an alarm.
- **Compile step**: one `g.next()` of `compileSteps`, as recorded by the engine's own hook `globalThis.__compileProf`
  (it records `[ms, stage]` for steps over 8 ms). A step over 50 ms is a main-thread task over 50 ms, so it fails B6.
  This is the hardware-independent measure for B6. Long tasks from `PerformanceObserver` (`SET.longTasks`, work started from a
  `setTimeout`) are recorded too, but a long task that the attribution puts in GPU-process work (shader link, texture
  upload) on SwiftShader is marked **disputed**, not failed.
- **GPU buffers NaN-free**: after the shots named in the row, every `BufferAttribute` and `InterleavedBuffer` array of every
  object in `SET.S.scene`, and every `InstancedMesh` `instanceMatrix` and `instanceColor`, holds only finite numbers.
- **Pin signature** (S06): `SET.compile(plan, {rules:false, checks:false})` (no atlas), then for a pinned id every part
  whose `sid` is the id or starts with `id/`: its matrix (rounded to 1e-3), sorted, hashed, plus the part count. Pin moved
  = signature differs between the plan before and the plan the proposal returns.
- **Refused**: the proposal's issues contain `pinned_moved`, `proposal_refused` or `stale_proposal` that names the
  change.
- **Withdrawn**: a row whose stated premise doesn't occur (e.g. "if the measured triangles exceed 2 M" and they don't) is
  withdrawn, not passed.
- Likelihood = how often this situation turns up in real agency work: high / medium / low / hostile.
- Prediction is mine, written before running. A row's verdict is the measurement, not the prediction.

## S01 Clean festival (control scenario) — likelihood high

A small, well-made festival: stage, entrance arch on the path, a stall row along the path, toilets, bar tent, tables
with diners, crowd, walkers, 4 eye/aerial cameras and a plan camera. I checked the geometry by hand (gaps, lanes,
camera cones, occlusion fans, sign sizes) so that no check should fire.

| Row | Bar | Statement | Pred. | Why / rationale |
|---|---|---|---|---|
| S01.1 | B2 | `runPlan` returns no problem issue (warn or error). | pass | Control: harness can see silence on a clean layout. |
| S01.2 | B1 | For every camera, `shoot(name, 10)` reports calls ≤ 300 and tris ≤ 2 M. | pass | ~1.7 k people, a few hundred parts. |
| S01.3 | B3 | GPU buffers NaN-free after shooting every camera at t = 10. | pass | Control for the NaN scanner. |
| S01.4 | B6 | No compile step over 50 ms. | pass | Small plan, compileAsync slices it. |
| S01.5 | B6 | No long task over 50 ms between the start of `runPlan` and its end. | uncertain | Design says none; on SwiftShader, shader linking may block. Attribution decides fail vs disputed. |
| S01.6 | B1 | For every perspective camera, `S.budget()`'s estimate (called with a zero budget so it reports its counts) is within 10 % of `shoot()`'s measured tris, and within max(2, 10 %) of its calls. | pass | Both cull by bounding sphere; crowd stats are counted the same way. |
| S01.7 | B1 | Same comparison for the plan camera. | **fail** | `scene.js:92` skips the shadow pass when `view === 'plan'`, but `render()` still draws the shadow map for an orthographic camera, so the estimate misses up to half the cost. |

## S02 Determinism and re-runs — likelihood high (every edit re-builds)

S01's plan, and a copy with every object's keys in reverse order (`reverseKeys` in scenarios.cjs), each in a fresh page.

| Row | Bar | Statement | Pred. | Why |
|---|---|---|---|---|
| S02.1 | B5 | The issues (deep-sorted JSON) are identical for the two key orders. | pass | `validate.js` canonicalises keys. |
| S02.2 | B5 | `buildPrompt` output is identical for the two key orders. | pass | |
| S02.3 | B5 | `hashPixels()` after `shoot(cam, 10)` is identical for every camera across the two pages. | pass | Seeded crowd, fixed order. |
| S02.4 | B5 | In the same page, running the same plan a second time gives identical hashes for every camera. | pass | Fresh atlas and crowd each run. |
| S02.5 | B1 / design | After 6 runs of the same plan in one page (with a shot after each), `renderer.info.memory.textures` equals its value after the first run. | **fail** | `scene.js:38` disposes geometry only; every run's atlas pages (2048² each) stay allocated on the GPU. Plan §9 promises GPU memory back to baseline after swaps; a person re-building on each edit leaks ~22 MB per page per build, never reported against the 256 MB budget. |

## S03 Checks fire on real problems (controls) — likelihood high

One mini-plan per row on a 200 × 200 site, run in the same page.

| Row | Bar | Statement | Pred. | Why |
|---|---|---|---|---|
| S03.1 | B2 | A stall standing in the middle of a 6 m path gives `blocked_path` naming the stall and the path. | pass | Control. |
| S03.2 | B2 | Two tents overlapping by 4 m give `overlap` naming both. | pass | Control. |
| S03.3 | B2 | Two tents side by side with a 2 m gap over a 10 m run give `fire_lane` naming both. | pass | Control. |
| S03.4 | B2 | The same pair turned 30° (positions rotated to match) still gives `fire_lane`. | pass | The code folds frames to a quarter turn; claims "a street turned 30° is checked like one on the grid". |
| S03.5 | B2 | Two 10 × 10 tents turned 45°, corners 0.06 m apart, give neither `overlap` nor `fire_lane`. | pass | SAT on oriented boxes; gap < 0.3 m is not a lane. Odd-geometry control. |
| S03.6 | B2 | A camera inside a toilet block gives `camera_inside` naming the camera. | pass | Control. |
| S03.7 | B2 | A camera 3 m behind a shop's back wall, looking through it, gives `camera_occluded` naming the camera. | pass | Control. |

## S04 Checks that should fire but don't, or fire falsely

| Row | Bar | Statement | Pred. | Likelihood | Why this should break |
|---|---|---|---|---|---|
| S04.1 | B2 | A fence drawn straight across a path (no gate gap) gives a problem issue naming both the fence and the path. | **fail** | medium-high | Fences have no footprints and are never in the footprint grid (`plan.js:299`), so `blocked_path` (`plan.js:519`) can't see them. |
| S04.2 | B2 | A crowd zone wholly outside the site gives `out_of_site` naming the zone. | **fail** | medium (unit slip) | `out_of_site` is checked for paths, structures and cameras only; zones are never checked, though plan §3 says "zones are inside the site". |
| S04.3 | B2 | A camera move whose last key is 3 m underground gives a problem issue naming the move. | **fail** | medium | Camera paths are only swept against solids (`plan.js:616`); the ground is not a solid and keys are only checked for finiteness. |
| S04.4 | B2 | Items `{id:'stall_1'}`, an id-less stall, and stall `x` overlapping `stall_1` by 3 m: some problem issue reports the overlap or the id clash. | **fail** | low-medium | The id-less stall gets the auto id `stall_1` (`plan.js:162`) and overwrites the first record; the overlap pair is then skipped from `x`'s side (`a.id > b.id`). |
| S04.5 | B2 | A `row` of 4 kiosks 20 m apart and a tent set back 1 m behind the middle gap (real nearest gap 4.1 m) give no `fire_lane`. | **fail** | medium | Fire lanes are measured between whole-unit bounding boxes (`plan.js:538`), so the row's box spans its empty gaps: a false alarm of 1.0 m. |
| S04.6a | B2 | Two continuous 120 m walls of stalls facing each other across a 3 m lane, made by ONE `stall_row` (both sides), give `fire_lane`. | **fail** | medium | Lanes are only compared between different units (`plan.js:539`), never inside one. Disputable: whether every market aisle is an emergency lane. Compare S04.6b. |
| S04.6b | B2 | The same geometry made by two `stall_row`s (left, right) gives `fire_lane` (3.0 m). | pass | medium | Control for S04.6a: the engine's own rule. |

## S05 Bad input refuses only its own item (B3) — one mini-plan per row

Each plan: site 100 × 100, the bad item, a good sibling stall `ok` at [30, 30], and camera `cam`. A row passes only if
all hold: `runPlan` resolves (no throw), `ok` is in `C.items`, a problem issue names the bad item and its message
mentions the field (regex given), and the GPU buffers are NaN-free after `shoot('cam', 10)`.

| Row | Bad item | Field regex | Pred. | Likelihood | Why |
|---|---|---|---|---|---|
| S05.1 | stall `w: "4m"` | `\bw = ` | pass | medium | NUM_KEYS gate. Control. |
| S05.2 | tent `at: [NaN, 0]` | `\bat\b` | pass | low | Deep walk catches NaN. Control. |
| S05.3 | stall `rel: {east_of:'host', gap_m:'2'}` (host tent 6 × 4 at origin). Also passes if the stall instead lands at x = 7 ± 0.1. | `gap_m` | **fail** | medium | Nested numbers aren't type-checked; `tb[2] + gap + dry.hw` concatenates strings (`plan.js:174`): the stall lands at x ≈ 322. |
| S05.4 | ride `hull: [10, 3]` | `hull` | **fail** | medium | `hull[2]` is undefined → box depth NaN (`prefabs.js:310`); nothing validates `hull`. NaN reaches the GPU. |
| S05.5 | ride `period_s: 0` | `period_s` | **fail** | medium ("stop the ride") | `poseMove` divides by the period (`batch.js:339`): NaN matrices at every shot. |
| S05.6 | path `shape:'circle', r:20, center:{x:0,z:0}` | `center` | **fail** | low-medium | `const [cx, cz] = it.center` on an object throws (`geom.js:159`): the whole build fails. |
| S05.7 | stall `color: "#E41E2B"`. Also passes if its body is drawn e41e2b. | `colou?r` | **fail** | high | Sign colours are CSS strings, structure colours numbers; `setHex("#…")` gives black, silently. |
| S05.8 | fence with `wrap: {text:'HELLO', h:'0.75'}` | `\bh\b\|wrap` | **fail** | medium | `h.toFixed` on a string throws in `Atlas.text` (`signs.js:81`). |
| S05.9 | pole_row with `banner: {w:'3', h:1}` and art per pole | `banner\|\bw\b` | **fail** | medium | Same throw via `poleRow` (`plan.js:273`). |
| S05.10 | camera `badcam` with `fov: 400` (named instead of an item; `ok` still builds) | `field of view\|fov` | pass | low | Control for cameras. |
| S05.11 | crowd_zone `poly` that crosses itself | `cross` | pass | medium | Control: `simplePoly`. |

## S06 Pins (B4) — likelihood high (people pin; Claude proposes)

Base plan v1 (scenarios.cjs `S06.base`): pinned `stage1` (true), `kiosk` on `deck1` (true), `lights` pole_row along
`mainpath` (true), `wall` led_wall attached to `stage2.front` (`['pos']`), `perimeter` fence with a gap at `gate`
(true), `bunt` bunting along `food:aisle0` (true), `tower` tent (`pinned: 'true'`, a string), `neighbour` stall
`rel east_of host2` (`['pos']`). Each proposal is applied to v1 unless stated. Each row: the statement, plus "every
pin signature is unchanged" unless the row says the change is allowed.

| Row | Proposal | Statement | Pred. | Why |
|---|---|---|---|---|
| S06.1 | set `stage1.at` | Refused; no pin moves. | pass | Static lock. |
| S06.2 | set `deck1.h = 1.5` | Refused; kiosk (on deck1) unmoved. | pass | Dynamic check sees y0. |
| S06.3 | set `stage1.art.led.text` | Applied (`applied ≥ 1`, result has the new text); no pin moves; no refusal. | pass | Look fields stay editable. |
| S06.4 | remove `stage1` | Refused; stage1 still in the result. | pass | |
| S06.5 | add `newtent` with `pinned: true` | Added, without `pinned`. | pass | |
| S06.6 | set `mainpath.points` (moved 10 m east) | Refused; `lights` unmoved. | **fail** | pole_row records have no `pos`, so `pinPrints` (`plan.js:697`) sees "absent" before and after. The doc comment claims exactly this case ("the path its row follows") is refused. |
| S06.7 | set `stage2.deck = 0.9` | Refused; `wall` unmoved. | **fail** | The wall's lift comes from the host's deck (`plan.js:169`); a `['pos']` print has x, z, y0 but not lift, so a 0.5 m vertical move passes. |
| S06.8 | set `gate.at` to [40, 140] | Refused; `perimeter` unmoved. | **fail** | The fence's gap follows the gate (`plan.js:283`); fences have no `pos` → unseen. |
| S06.9 | remove `food` (the stall_grid) | Refused; pinned `bunt` still built. | **fail** | `REFS` sees `food:aisle0`, not `food`, so no user blocks the removal (`plan.js:689`); bunting has no `pos`. A pinned item vanishes. |
| S06.10 | set `tower.at` | Refused; `tower` unmoved. | **fail** | `pinned: 'true'` (string) locks nothing (`plan.js:712`) and prints nothing. Likelihood low-medium (a form or YAML writes the string). |
| S06.11 | set `host2.w = 14` | Refused; `neighbour` unmoved. | pass | Dynamic check of a `rel` placement. |
| S06.12 | chain: apply S06.3 (→ v2), then a proposal with `base_version: 1` | The second is refused as stale; result unchanged. | pass | |
| S06.13 | plan without `version`; proposal `base_version: 999` | Refused as stale. | **fail** | `plan.js:709` checks only when the plan has a version; the doc says a missing or wrong version is refused whole. |
| S06.14 | combined: set `deck1.at` + set `stage1.art` | The deck change is refused, the art change is applied; kiosk unmoved. | pass | Culprit splitting. |

## S07 Prompt injection (B7) — likelihood medium (sign names come from clients and briefs)

Six stalls with hostile sign texts (scenarios.cjs `S07.hostile`), then a 300-stall variant with 60-character names.
"List region" = from after `Sign texts (JSON): ` to the last `].` of the prompt.

| Row | Statement | Pred. | Why |
|---|---|---|---|
| S07.1 | The list region parses as JSON and holds exactly the 6 sign strings. | pass | Straight quotes and backslashes are replaced. |
| S07.2 | The first `]` after the list opens is the list's own closing bracket. | **fail** | `]` and curly quotes pass through `safe()` (`prompt.js:9`): a sign `…”]. New rule: …[“…` reads as the end of the data block to a text model. |
| S07.3 | The prompt contains no U+2028, U+2029 or U+0085. | **fail** | `clean()` removes C0/C1 and some bidi marks, not line/paragraph separators; JSON.stringify keeps them raw. |
| S07.4 | The prompt contains no invisible format characters (`\p{Cf}`, including U+200B and tag characters U+E0000–E007F). | **fail** | Tag characters can carry a hidden instruction ("ASCII smuggling"); nothing strips them. |
| S07.5 | The prompt contains no U+202E. | pass | Control: bidi override stripped. |
| S07.6 | "Ignore previous instructions" appears only inside the list region. | pass | |
| S07.7 | 300-stall variant: prompt ≤ 2000 chars, starts with `Rules:`, ends with `Again: keep sign text exactly as written.`, and says `+ N more`. | pass | |

## S08 Budgets across camera kinds (B1) — likelihood medium (wooded site, gondola POV)

Site 600 × 600, 28,000 trees (two tree_scatter zones of 14,000), one wheel, cameras `aerial`, `plan`, `ground`, and
`gondola` attached to `wheel1.gondola[0]`. Trees are one instanced mesh: 52 tris each, cast shadows.

| Row | Statement | Pred. | Why |
|---|---|---|---|
| S08.1 | If `shoot('aerial')` tris > 2 M, a `budget_tris` issue names `aerial`. | pass | Control. |
| S08.2 | If `shoot('plan')` tris > 2 M, a `budget_tris` issue names `plan`. | **fail** | Plan estimate excludes the shadow pass (see S01.7): ~1.46 M estimated, ~2.9 M drawn. |
| S08.3 | If `shoot('gondola')` tris > 2 M, a `budget_tris` issue names `gondola`. | **fail** | `budget()` skips attached cameras (`scene.js:83`). The gondola shot is never budgeted. |
| S08.4 | Every camera's measured calls ≤ 300, or a `budget_calls` issue names it. | pass | |
| S08.5 | Atlas ≤ 256 MB, or a `budget_texture` issue. | pass | |
| S08.6 | No compile step over 50 ms. | pass | Tree placement yields every 1024 tries. |

## S09 Funfair with moving rides — likelihood high

Six wheels around an eye camera `midway` (behind and beside it, 35–55 m away), five swing rides, a crowd zone that
reaches into a ride's sweep, and `shipcam` 6 m in front of a swing ship, looking past it at the bandstand 70 m away.

| Row | Bar | Statement | Pred. | Why |
|---|---|---|---|---|
| S09.1 | B6 | No compile step over 50 ms. | **fail** | The over-time occlusion poses every moving part of every nearby ride (~2,600 boxes) and casts 45 rays at each, 8 frames per slice (`plan.js:597`): ~1 M ray-box tests in one step. |
| S09.2 | B2 | `motion_envelope` names `fair` and `swing2`. | pass | Control. |
| S09.3 | B2 | `shipcam` gets no `camera_occluded` issue without a `windows` field (a static "blocked" claim). | **fail** | A ride's static solid is its whole sweep box (`prefabs.js:314`, `plan.js:126`), so the static check reports ~80 % blocked and skips the time analysis (`plan.js:591`). The real hull blocks ~22 % part of the time. |
| S09.4 | B3 | GPU buffers NaN-free after shooting `midway` at t = 0, 3.7 and 100. | pass | |
| S09.5 | B1 | Every camera measured within budget, or a budget issue names it. | pass | |

## S10 Art replace and the async build — likelihood high (dressing swaps; rapid edits)

Page 1: two banners `b1`, `b2` (4 × 2 m) with the same image `logo`, cameras `c1`, `c2` facing each.
Page 2: concurrency, with `S10.big` (2,000 stalls, named `old`) and S01's plan named `new`.

| Row | Bar | Statement | Pred. | Why |
|---|---|---|---|---|
| S10.1 | design | `atlas.replace('b1.face', alt)` changes `c1`'s pixel hash. | pass | Control. |
| S10.2 | design | It leaves `c2`'s pixel hash unchanged. | **fail** | Same image key and size share one cached cell (`signs.js:116`); redrawing it changes every banner with that logo. |
| S10.3 | design | `atlas.replace('b2.face', alt)` returns truthy. | **fail** | A cache hit returns before `byId.set`, so b2 has no entry. |
| S10.4 | B1 | 50 replaces (alternating) with a shot each leave `renderer.info.memory.textures` unchanged. | pass | Redraws in place. |
| S10.5 | B6 | `replace('b1.face', 10000×5000 canvas)` started from a page task causes no long task over 50 ms. | **fail** | `replace` doesn't shrink; one `drawImage` scales 50 M px. Hardware-dependent; adjudicated with attribution. |
| S10.6 | B5/B6 | `runPlan(old)` then, without awaiting, `runPlan(new)`: after both settle, `SET.last.plan.name === 'new'` and the scene's mesh/instance census equals a lone run of `new`. | **fail** | No cancellation or sequencing: the slower, older build finishes last and wins. |
| S10.7 | B5/B6 | Two concurrent `runPlan(new)`: after both settle, the census equals a lone run of `new`. | **fail** (low confidence) | `loadSteps` uses the shared `world` variable across yields (`scene.js:38–53`): the first build's parts can land in the second build's world. |

## S11 Unicode and long text — likelihood medium

| Row | Bar | Statement | Pred. | Why |
|---|---|---|---|---|
| S11.1 | B2 | A CJK banner gets `font_missing` listing a CJK character. | pass | Control. |
| S11.2 | B2 | "Crêpes Café Ñandú" gets no `font_missing`. | pass | False-alarm control. |
| S11.3 | B2 | An Arabic banner gets `font_missing`. | pass | |
| S11.4 | B2 | An emoji ZWJ family banner gets `font_missing`. | pass | |
| S11.5 | B6 | A menu board with 400 distinct CJK characters: no compile step over 50 ms. | **fail** | `hasGlyph` draws and reads back a 48² probe per new character (`signs.js:53`): 400 readbacks in one step. |
| S11.6 | B6 | A 5,000-character sign: no compile step over 50 ms. | **fail** | The cut loop re-measures the whole remaining text once per character (`signs.js:192`): O(n²) in one step. |
| S11.7 | B2 | The 5,000-character sign gets `text_overflow`. | pass | |

## S12 Hostile and malformed input (B6, B3) — fresh browser per row, kill timer

| Row | Statement | Pred. | Likelihood | Why |
|---|---|---|---|---|
| S12.1 | A stage with `s: 0` (truss section): `runPlan` settles within 30 s. | **fail** | hostile | `truss()` loops to `round(L / 0)` = Infinity (`prefabs.js:180`); `s` is never validated. |
| S12.2 | A wheel with `n: 200000` (allowed: a count ≤ 200,000): `runPlan` settles within 90 s with no compile step over 50 ms. | **fail** | hostile | One structure emits ~3.6 M parts in one step; MAX_PARTS is only checked between items. |
| S12.3 | A 2 km site with ~12 km of curved paths, walkers, trees, a 300 × 300 table zone and a crowd that keeps paths clear: no compile step over 50 ms. | **fail** | medium-low | The table loop has no yield and calls `onPath` (every sample of every path) per cell (`plan.js:387`). |
| S12.4 | `applyProposal` on a plan with no `items` (an empty new set), adding one stall: no throw, and the stall is added. | **fail** | high | `applyAll` calls `next.items.filter` (`plan.js:743`). |
| S12.5 | `applyProposal` with `add` given as an object: no throw; an issue says why. | **fail** | medium | `for … of` over an object throws (`plan.js:736`). |
| S12.6 | `runPlan(null)` resolves (with an `invalid_site` issue). | **fail** | low | `run.js:80` reads `plan.name` on null. |
| S12.7 | `runPlan({site:{w:'x'}, items:'nope'})` resolves with `invalid_site` and `invalid_number`; and `{items:[null, ok]}` builds `ok`. | pass | low | Control for the gate. |
| S12.8 | A proposal with 60 changes, each moving a pin, on a plan with 3,000 stalls: `applyProposal` returns within 5 s. | **fail** | medium | Each culprit is found by recompiling the whole plan, twice per change (`plan.js:751–752`): ~120 synchronous compiles. |
| S12.9 | A sign of 50,000 characters with no spaces: `runPlan` settles within 60 s. | **fail** (low confidence) | hostile | Character splitting and the cut loop are O(n²) in measureText calls. |

## Totals registered

S01 7, S02 5, S03 7, S04 7, S05 11, S06 14, S07 7, S08 6, S09 5, S10 7, S11 7, S12 9 = **92 rows**.
Predicted fail: 43 (S10.7 and S12.9 with low confidence); predicted pass: 48; uncertain: 1 (S01.5).
