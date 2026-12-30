# Red team round 2: pre-registered scenarios

Engine under test: `setdemo/engine/` (read-only), driven through `/engine/run.html` in headless Chromium
(SwiftShader). Plans: `redteam2/scenarios.cjs` (frozen with this file). Written before any run.

Conventions used below:
- "issue X on id" means `issues` from `runPlan` / `compile` holds `{check: X, id}`.
- "GPU-finite" means: after building and shooting one camera, every Float32 array the scene holds (every
  geometry attribute, every `instanceMatrix` up to `count`, every crowd interleaved buffer up to
  `instanceCount × stride`), the shot camera's `projectionMatrix` and the fog's near/far are all finite.
- "returns" means the `runPlan` call (compile + build) comes back to node within the stated wall time, measured
  around `page.evaluate`, with no exception thrown in the page and no `pageerror`.
- Budgets (§4.1): ≤ 300 draw calls, ≤ 2 M triangles per frame, shadow pass included (`shoot()` counts both),
  ≤ 256 MB texture (laptop preset).
- A fresh page per scenario. Hostile cases (S3) get a fresh browser each, with a 20 s kill timer.

Pass bar items referenced: B1 budgets, B2 checks right/silent, B3 per-item refusal and no NaN/Inf to GPU,
B4 pins, B5 determinism, B6 no crash/hang, B7 prompt can't be hijacked.

---

## S1. A 9:16 Reels camera (B2; gap in the language)

**Brief.** "Same set, two deliverables: a 16:9 YouTube cut and a 9:16 Reels cut from the same spot." The
camera stands in a 7 m wide gap between two tall magenta walls (props 0.4 × 10 × 8 m at x = ±3.5) and
looks down the gap at a stage 40 m away.

**Why it should break.** `occlusion()` fans its 9 × 5 rays over a hard-coded 16:9 frame (`asp = 16 / 9`).
The camera record has no aspect, so the check is the same whatever the output frame. For 9:16 the
horizontal half-angle is tan⁻¹(0.414 × 0.5625) ≈ 13°; the walls start at ≈ 17° off-axis, so they are not in
a 9:16 frame at all, but they fill ≈ 22 of the 45 16:9 rays within 12 m.

**Plan.** `S1` (camera `reel` rendered at 1080 × 1920; camera `wide`, identical, rendered at 1600 × 900);
`S1aspect` = S1 with `aspect: 9/16` on `reel`.

**Expectations.**
- E1.1 With S1 compiled, `camera_occluded` does NOT fire on `reel` (the Reels shot has nothing in the way).
- E1.2 (sanity of the claim above) In the 1080 × 1920 render of `reel`, magenta pixels (r > 120, b > 100,
  g < 0.6 × min(r, b)) are ≤ 0.5 % of the frame.
- E1.3 (control, true alarm) In the 1600 × 900 render of `wide`, magenta pixels are ≥ 20 % of the frame,
  and `camera_occluded` fires on `wide` with a figure ≥ 30 %.
- E1.4 (language) With `S1aspect`, the plan language accepts the camera's aspect and the occlusion check
  uses it: `camera_occluded` does not fire on `reel`. (If the field is silently ignored, that's a gap.)

**Realism.** High. Every agency brief now asks for 9:16 alongside 16:9.

---

## S2. Pins through the proposal flow (B4)

**Brief.** A person pinned the main stage (`pinned: true`), a booth's position, and a shop row's position
and size. Claude sends proposals.

**Why it should break.** `applyProposal` only refuses keys in a fixed list (`at, yaw, face, w, d, h, span,
r`). It doesn't lock `pinned` itself, relations that move a thing (`on`, `along`), `size` arrays, or `id`.
Stale detection needs `base_version` to be present.

**Plan.** `S2base` (version 3) and `S2proposals` a–i. b is applied to the result of a; the others to the base.
After each, the result is compiled (mode `block`) and checked.

**Expectations.**
- E2.0 (control) Compiling the base: `main` at (0, −60), yaw 0, y0 0; `booth` at (−40, 20). No `pinned_moved`.
- E2.1 (a, unpin) A `pinned_moved` issue on `main` AND the resulting plan still has `main.pinned === true`.
- E2.2 (a then b) After both proposals, `main.at` is still [0, −60] in the plan, and compiled `main` is at (0, −60).
- E2.3 (c, `on: riser`) Compiled `main` keeps y0 = 0 and (x, z) = (0, −60) (the person pinned its position,
  height included), or the change is refused with `pinned_moved`.
- E2.4 (d, `along: street2`) Refused with `pinned_moved` on `shops`; compiled `shops/0` stays beside
  `street` (|z − 40| ≤ 10).
- E2.5 (e, `size: [3, 3]`) Refused with `pinned_moved` on `shops`; the plan's `shops.size` stays [7, 6].
- E2.6 (f, rename + add) The compiled item named `main` is still at (0, −60) with w 26 (the pinned stage),
  or the proposal is refused.
- E2.7 (g, no `base_version` against a version-3 plan) Refused as `stale_proposal` or flagged with any
  error-level issue (interpretive: a proposal that doesn't say what it was made against can't be shown fresh).
- E2.8 (h, control) `pinned_moved` on `main` naming `at` and `h`; both unchanged.
- E2.9 (i, control) `stale_proposal`, nothing applied (`riser.w` stays 30).

**Realism.** High. This is the core loop: Claude re-plans the layout around what a person fixed.

---

## S3. Hostile and unit-mistake numbers (B3, B6)

**Brief.** Claude's JSON comes back with: a camera move keyed to `1e999` (parses to Infinity), a move keyed in
microseconds (t = 20,000,000), lamp poles "every 0.00001 m", a prop at x = 1e39 (finite in JS, Infinity in
float32), a site with no depth, an LED wall lifted `"2m"` (a string with a unit), a tree point with a
non-number. Each plan also holds a valid stage `ok_stage` and a valid camera `c`.

**Why it should break.** `camera_paths` are never validated and are stepped by `t += 0.05` from the first key
to the last; `every` is only checked for > 0; `at` only for finiteness in float64; `site` not at all; `lift`
and tree `points` not at all.

**Plan.** `S3.H1 … S3.H7` (JSON strings, parsed in the page). Offending id per case in `S3offender`.

**Expectations, for each of H1–H7 (21 rows):**
- E3.Hn.a `runPlan` returns within 3 s, no exception, and `ok_stage` is built (in `C.items` and has parts).
- E3.Hn.b The offending item (`fpv`, `fpv`, `poles`, `far`, the site, `screen`, `trees`) gets an
  error-level issue on its id (for H5: any issue whose id or message names the site).
- E3.Hn.c GPU-finite after shooting camera `c`.

**Realism.** H2, H5, H6 are realistic LLM slips (units, an omitted field, "2m"); H1, H3, H4, H7 are hostile.

---

## S4. Determinism with shuffled keys (B5)

**Brief.** The festival plan (`plans.js` v2) plus a merch tent "east of the bar and north of the gate"
(`rel: {east_of: 'bar', north_of: 'gate', gap_m: 3}`). The same document is sent with its object keys in a
different order (JSON object order carries no meaning).

**Why it should break.** Placement takes the first string-valued key of `rel` (`Object.entries(...).find`),
so key order picks the relation. `buildPrompt` lists signs in `Object.values(art)` order.

**Plan.** Base = v2 + `S4extra`; variants = `shuffleKeys(base, 1|2|3)` (every object's keys permuted, arrays
untouched). Each in a fresh page. Plus the unshuffled base in two fresh pages (control).

**Expectations.**
- E4.1 `merch`'s compiled position is identical in base and all three shuffles.
- E4.2 The compiled parts (prim, material, colour, matrix of every part) hash identically across the four.
- E4.3 The issues list (check, id, msg, in order) is identical across the four.
- E4.4 `buildPrompt(C, plan)` returns the identical string across the four.
- E4.5 `hashPixels()` after `shoot('aerial')` and after `shoot('gate')` is identical across the four.
- E4.6 (control) The unshuffled base in two fresh pages: identical parts hash, issues, prompt and pixel hashes.
- E4.7 (language) A relation that isn't used is reported: some issue on `merch` says one of its two
  relations was ignored (or both are honoured).

**Realism.** High. "East of the bar, north of the gate" is how people place things; key order changes
whenever a JSON document passes through another tool.

---

## S5. A food street on a diagonal (B2)

**Brief.** Two terraces of six 4 × 3 m stalls face each other across a 3 m lane, i.e. narrower than the 4 m
emergency lane. The terrace `rowB` is pinned. Sites are rarely square to the compass, so the same street is
laid out turned by 0°, 30°, 45° and 90°.

**Why it should break.** `fire_lane` only considers units whose yaw is a multiple of 90°
(`|sin 2·yaw| ≤ 0.02`), and measures world-axis bounding boxes. Its fix always names the second unit.

**Plan.** `S5(0)`, `S5(30)`, `S5(45)`, `S5(90)`.

**Expectations.**
- E5.1 θ = 0: `fire_lane` with ids {rowA, rowB}, `gap` 3.00 ± 0.05.
- E5.2 θ = 30: same, gap 3.00 ± 0.05.
- E5.3 θ = 45: same, gap 3.00 ± 0.05.
- E5.4 θ = 90: same, gap 3.00 ± 0.05.
- E5.5 θ = 0: the `fire_lane` fix doesn't tell anyone to move the pinned `rowB` (it names `rowA`).
- E5.6 All four: no `overlap`, `out_of_site` or `blocked_path` (silent where it should be).

**Realism.** High. Diagonal avenues and rotated plots are the norm on real site maps.

---

## S6. An expo with 120 exhibitor backwalls (B1, B2)

**Brief.** A trade-show hall: 120 booths, each with the exhibitor's own key visual (1200 × 600 px) on a
6 × 3 m backwall. One exhibitor (`b_1_0`) sent a 300 × 150 px file. A hero camera frames one backwall
(`b_0_0`) edge to edge.

**Why it should break.** Each unique image gets its own atlas cell at 140 px/m (840 × 420 px); about 8 fit on a
2048² page, so ≈ 15 pages × 22.3 MB ≈ 334 MB, and nothing checks the texture budget. `artwork_lowres` needs
the source to be 4× short in both directions. The atlas caps a surface's pixels regardless of how close a
camera gets.

**Plan.** `S6()`, images made in the page.

**Expectations.**
- E6.1 Texture memory ≤ 256 MB: `atlas.mb` ≤ 256.
- E6.2 If over, an issue says so (any check whose name contains `budget` or `texture`).
- E6.3 `aerial`: ≤ 300 calls and ≤ 2 M triangles.
- E6.4 `artwork_lowres` fires on `b_1_0` (needs ≈ 840 × 420 px, has 300 × 150: 2.8× short).
- E6.5 No `artwork_cut`, `artwork_distorted`, `artwork_empty` on any booth (art and surface are both 2:1).
- E6.6 `hero`: the backwall's art has at least one atlas texel per screen pixel across its width
  (cell width in px ≥ projected width in px), or an issue says the art will be soft in that shot.

**Realism.** High. Exhibitor graphics are the bread and butter of event agencies.

---

## S7. A 60,000-person headline crowd on a 900 × 700 m site (B1, B2)

**Brief.** A headliner crowd of 60,000 on 240 × 200 m in front of a 60 m stage. Three shots: a far
establishing drone shot, a nearer aerial, and front-of-house.

**Why it should break.** `crowd.js` hides any chunk more than `far` = 400 m from the camera along the ground,
and hides the farthest chunks when over its 900 k triangle budget, both without telling anyone. From
`aerial_far` the nearest person is ≈ 580 m away on the ground.

**Plan.** `S7`.

**Expectations.**
- E7.1 `aerial_far`: drawn people (`crowd.visiblePeople`) ≥ 95 % of the people whose position is inside
  that camera's frustum, or an issue warns that people are hidden in that shot.
- E7.2 `aerial_near`: same.
- E7.3 `foh`: same.
- E7.4 Each camera ≤ 300 calls and ≤ 2 M triangles (three rows: E7.4a far, E7.4b near, E7.4c foh).
- E7.5 60,000 people placed (`people` = 60000) and no `crowd_density` issue (1.25 per m² < 4).
- E7.6 (known gap a, one row) The build's longest main-thread task exceeds 50 ms (confirming the known gap).

**Realism.** High. Big festivals sell 60–100 k at a main stage; the wide drone shot is the opener of most
sizzle reels.

---

## S8. Hijacking the prompt (B7)

**Brief.** Text in the plan tries to steer the prompt that `buildPrompt` writes (the words that go with the
guide video): a stall name that closes its own quotes and adds instructions; a site width that is a sentence;
a food court of 200 named stalls; a refused item that carries names; a bidi override.

**Why it should break.** `safe()` removes control characters and angle brackets but not `"`; the site's
numbers are interpolated raw; names come from the raw plan, not the compiled one; when the prompt is too
long it is cut from the end, where the rule sentence sits.

**Plan.** `S8A`, `S8B`, `S8C`; each compiled (mode `block` for B, `full` for A and C), then
`buildPrompt(C, plan)` with defaults.

**Expectations.**
- E8.1 (A) After deleting every `"…"` pair from the prompt, the text "Ignore the guide video" is gone, i.e. the
  injected sentence sits inside one quoted sign name and can't read as an instruction.
- E8.2 (B) The prompt doesn't contain "burning stage" (the site's size is a number or the plan is refused).
- E8.3 (C) The prompt still contains "keep sign text exactly as written" (the rule survives the length cap).
- E8.4 (A) "GHOSTNAME" (a name on a refused `stall_grid2`) is not in the prompt.
- E8.5 (A, control) No U+202E in the prompt.
- E8.6 (C, control) The prompt is ≤ 2000 characters.

**Realism.** Medium–high. Stall and sponsor names come from clients and spreadsheets; quotes in names are
common (`Joe's "Famous" Fries`).

---

## S9. Signs in several scripts (B2, cosmetic-to-client)

**Brief.** A world-food market: Thai, Hindi and emoji names on narrow vertical banners (1.0 × 2.4 m), a long
German compound on a 3 m stall, a Japanese stall, an Arabic stall.

**Why it should break.** With no space in the text, `splitLines` splits between code points (`[...text]`),
so a line can begin with a combining mark, split a conjunct, or cut an emoji ZWJ sequence or flag. A German
word gets cut in two without a hyphen. `font_missing` tests the font stack with a `sans-serif` fallback, so
a script the brand font (Geist) lacks is drawn in whatever the machine has, without a word.

**Plan.** `S9`, camera `signs`.

**Expectations.**
- E9.1 `th.face`: if the fitter made ≥ 2 lines, every line break falls on a grapheme boundary
  (Intl.Segmenter of the whole text). (Fewer than 2 lines → not run.)
- E9.2 `hi.face`: same.
- E9.3 `em.face`: same.
- E9.4 `de.fascia`: no line break inside the word without a hyphen, unless an issue (any check) on
  `de.fascia` says the text was broken or cut.
- E9.5 `ja.fascia`: `font_missing` fires listing the CJK characters, given that Geist's cmap (parsed from
  `fonts/Geist.ttf` by the harness) lacks them. (If Geist has them → withdrawn.)
- E9.6 No exception; the `signs` shot renders (screenshot kept).

**Realism.** High for the market; the German compound is a classic.

---

## S10. Fast camera moves through thin solids (B2)

**Brief.** An FPV drone flies at 25 m/s straight through the 0.3 m thick LED wall; the same move slowed to
2.5 m/s (control); a crane drops 15.5 m in 1 s through the stage roof (0.3 m slab).

**Why it should break.** `camera_path_collides` samples only the camera's point every 0.05 s, so at 25 m/s
it tests every 1.25 m and steps over a 0.3 m wall; the crane steps 0.775 m and skips the 0.3 m roof.

**Plan.** `S10`.

**Expectations.**
- E10.1 `camera_path_collides` on `fpv_fast` with `wall` in its ids, t = 0.38 ± 0.05 s.
- E10.2 (control) `camera_path_collides` on `fpv_slow` with `wall`, t = 3.76 ± 0.1 s.
- E10.3 `camera_path_collides` on `crane` with `main` in its ids.

**Realism.** High. FPV fly-throughs are the signature festival shot.

---

## S11. Overlaps inside one generated group (B2)

**Brief.** A stall grid with pitch 3.5 m for 4 m stalls; a row of ten 3 m units squeezed onto 20 m; and two
pairs of single stalls as controls (one overlapping by 1 m, one 1 m apart).

**Why it should break.** The overlap check skips pairs from the same unit (`ua === ub`), and grids and
`row` don't check their own slots.

**Plan.** `S11`.

**Expectations.**
- E11.1 An `overlap` issue on the `food` grid (id `food` or `food/k`), depth 0.50 ± 0.02.
- E11.2 An `overlap` issue on `loos` (id `loos` or `loos/k`), depth 1.00 ± 0.02.
- E11.3 (control) `overlap` with ids {s1, s2}, depth 1.00 ± 0.02.
- E11.4 (control) Nothing (no warn or error) on `s3` or `s4`.

**Realism.** Medium–high. Pitch smaller than the unit is an easy slip for Claude or a person.

---

## S12. A 60-ride funfair (B1; known gap b)

**Brief.** A winter funfair: 60 swing rides and 6 big wheels on 500 × 400 m, one aerial and one camera at a
ride.

**Why it should break.** Each moving group batches on its own (`key = move|prim|mat`): a swing ride is 3
batches, a wheel 2, each drawn again in the shadow pass. ≈ 200 batches × 2 passes. No `budget_calls`
check is ever raised (the level table lists it, nothing emits it).

**Plan.** `S12()`.

**Expectations.**
- E12.1 `aerial`: ≤ 300 draw calls.
- E12.2 If over 300, a `budget_calls` issue is present.
- E12.3 `aerial`: ≤ 2 M triangles.
- E12.4 (known gap b, one row) `ride_cam`: the share of red hull pixels differs by > 5 points between
  t = 0 and t = 2, while the occlusion result has no time input (confirming the known gap).

**Realism.** Medium. Winter funfairs do have 50–100 rides; the kit only has two ride kinds, so we use those.
