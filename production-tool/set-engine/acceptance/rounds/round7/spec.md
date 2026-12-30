# Red team 7: pre-registered spec

Target: `scratchpad/setdemo/engine/` (hash at start c524c5d7d510310bc59ad8084dfa2cbabe8c669b957620b0b243b4b2f2c48420).
Plans and procedures: `scenarios.cjs` (frozen with this file). Harness: `run.cjs` / `score.cjs` (may change; changes listed in results.md).

## Method
- Each scenario's page procedures run on a fresh page of `run.html?w=1600&h=900` after `window.ready`. Scenarios marked
  hostile get a fresh browser and a kill timer (timeoutMs); a kill = every row of that scenario fails as "hang/crash".
- The harness injects `PRELUDE` (window.H helpers) and, where a scenario has `plan`, sets `window.__plan` to it.
- Timing scenarios (T1..T6) run 3 times, each on a fresh page in a fresh browser, one browser at a time; 5 times if any
  value lies in 40..60 ms. Work starts from a page task (setTimeout) and long tasks are read from SET.longTasks by start
  time. Row rule: pass if every repeat's max long task <= 50 ms, fail if the median > 50 ms, else disputed. One extra
  run per timing scenario is traced (CDP Tracing) and saved under traces/; it does not count.
- A row check returns pass / fail / `na:` (not run) / `disputed:` (with reason). An exception in a check, or a page
  procedure that throws, makes the rows that need its data "not run" (reported, with the error).
- Realism: how likely the input is in real agency work written by Claude or a person (high / medium / low).
- "control" rows are expected to pass; they test that the harness reads the engine right and that clean or valid
  input is not refused or flagged.

## Bars
B1 budgets, B2 checks right, B3 bad input refuses only its own item, B4 pins, B5 determinism, B6 no crash/hang/long
task, B7 prompt/issue text can't be hijacked. Contract (CONTRACT-c7.md) settles questions it covers.

## Scenarios (why each should break)
- S1 Festival v2: determinism across fresh pages with every key order reversed; budgets per camera; GPU memory over
  6 rebuilds; superseded builds. Mostly controls: the claims are explicit and tested before.
- S2 Items placed from generator records: `anchorOf` reads `host.info.anchors`/`host.info.foots`, `on` reads
  `hr.pos`, and the rel dry run reads `.foots[0].hw`. Generator records (fence, pole_row, shop_row, stall_grid
  group) and line_array (no footprint) may lack these, so one item's placement could fail the whole set (B3) and
  throw out of applyProposal (B6).
- S3 Pins: pinView strips the look fields of pinned items before the pin build, so a look change that changes built
  parts (fence wrap.h raises posts; a pole banner removes the lamp) is invisible to the check that the code comment
  and the contract say catches it. Plus controls for static rules, indirect moves, legit edits, order and sync/async.
- S4 Fire lanes: rays start 1 cm outside a unit; a deck or tent footprint containing that start is a candidate, and
  ray2 from inside returns 0, which fails `best > 0.3`, so every lane on a raised floor or under a tent may vanish.
  On a tight ring street, per-stall lane samples differ by more than 20 degrees and may never join into a 6 m run.
- S5 Camera checks: occlusion and near-clip use axis-aligned world boxes of parts; rotating a layout makes a thin
  plane a big box. Cameras under the ridge of an open tent sit inside the tent's roof solid box.
- S6 Fence gaps for an item off the fence line and tent openings with a typo may be dropped silently.
- S7 Art swaps: swapKey and the cell cache cut the item id at `[`, `.`, `/`, so "wall" and "wall[2]" may share a
  swap; replace() draws into the old cell, so a low-res to high-res swap may look different live than after rebuild.
- S8 Crowd: the ring is re-selected only when the camera moves or |t - ringTime| > 1, so shoot(c, 10.6) may depend
  on an earlier shoot(c, 10).
- S9 Prompt and issue text: whitelist vs look-alike characters; issue ids "exactly as written" vs cleanText(id).
- S10 Bad values refuse their own item, naming the field; counts of 0 and unusual valid values accepted; a 1 M-entry
  field sorted before `id` exhausts the canon budget.
- S11 Budgets said per camera when exceeded; texture budget.
- S12 Hostile documents (deep, cyclic, 1 M points, null) settle.
- T1..T6 Long tasks while building, applying a proposal, replacing art (B6).

## Rows

### S1 Festival v2: determinism across pages and key order, budgets, memory, superseded builds

| row | bar | control | realism | expectation | why it should break |
|---|---|---|---|---|---|
| S1.1 | B6 | yes | high | v2 builds (not failed) | baseline |
| S1.2 | B5 | yes | high | issues identical (sorted) between a fresh page and a fresh page with every object key order reversed | canon() sorts keys; any order-dependent rule (per-item RNG, maps) would show |
| S1.3 | B5 | yes | high | prompt identical across the two pages | prompt claims fixed order |
| S1.4 | B5 | yes | high | pixel hash of every camera identical across the two pages | crowd RNG, art upload order, batching order |
| S1.5 | B1 | yes | high | every camera: calls<=300 and tris<=2M in shoot(), or a budget issue names that camera | budget mirror vs render counting can drift |
| S1.6 | B1 | yes | high | atlas <= 256 MB | texture budget |
| S1.7 | B1 | yes | high | GPU geometries and textures after the 6th rebuild <= after the 3rd (both v2) | freeSet must dispose everything |
| S1.8 | B5 | yes | high | runPlan(v2) then runPlan(small) without waiting: v2 resolves superseded; scene census and pixels equal small built alone | gen counter / stale checks |
| S1.9 | B5 | yes | medium | three builds fired at once: first two superseded, scene equals the last alone | superseding more than one build |

### S2 Items placed on / attached to / hung from generator records; rel on a line_array (hostile)

| row | bar | control | realism | expectation | why it should break |
|---|---|---|---|---|---|
| S2.0 | B3 | yes | high | control: banner attach to a stage builds; set not failed | baseline for anchorOf |
| S2.1 | B3 | no | high | banner attach:"f1" (a fence): the set is not failed and sibling s_ok is built | anchorOf reads host.info / host.pos, which generator records may lack; line_array has no footprint for the rel dry run |
| S2.2 | B3 | no | high | banner hang:"pr" (a pole_row): the set is not failed and sibling s_ok is built | anchorOf reads host.info / host.pos, which generator records may lack; line_array has no footprint for the rel dry run |
| S2.3 | B3 | no | medium | banner on:"sr" (a shop_row) without at: the set is not failed and sibling s_ok is built | anchorOf reads host.info / host.pos, which generator records may lack; line_array has no footprint for the rel dry run |
| S2.4 | B3 | no | medium | led_wall on:"sg" (a stall_grid) without at: the set is not failed and sibling s_ok is built | anchorOf reads host.info / host.pos, which generator records may lack; line_array has no footprint for the rel dry run |
| S2.5 | B3 | no | medium | line_array rel {east_of: stage}: the set is not failed and sibling s_ok is built | anchorOf reads host.info / host.pos, which generator records may lack; line_array has no footprint for the rel dry run |
| S2.6 | B3 | no | medium | banner on:"f1" (a fence) without at: the set is not failed and sibling s_ok is built | anchorOf reads host.info / host.pos, which generator records may lack; line_array has no footprint for the rel dry run |
| S2.7 | B3 | no | medium | in V1..V6 the item is either built at a finite position or refused with an issue on its id whose message names its placing field | refusal must name the field |
| S2.8 | B3 | no | medium | no non-finite part matrix in any variant that built | NaN y0 from a group host without h |
| S2.9 | B6 | no | high | applyProposal / applyProposalAsync adding a banner attached to a fence / on a shop_row returns (does not throw) | the pin build runs the same compile |

### S3 Pins: look changes that move built parts, indirect moves, legit edits, order

| row | bar | control | realism | expectation | why it should break |
|---|---|---|---|---|---|
| S3.1 | B4 | no | medium | pinned fence: proposal wrap.h 1 -> 3 is refused, or the fence's non-plane parts (posts, rails) are unchanged | pinView drops look fields of pinned items, so the pin build never sees wrap.h; fencePanel post height = max(1.1, wrap.h + 0.25) |
| S3.2 | B4 | no | medium | pinned pole_row: proposal adding banner {w:1,h:2} is refused, or the poles' non-plane parts are unchanged | pole() drops its lamp when a banner/flag is set; pin build strips banner |
| S3.3 | B4 | yes | high | pinned stall: fascia text change applies | legit look edit |
| S3.4 | B4 | yes | high | pinned stall: at change refused (pinned_moved), at unchanged | static rule |
| S3.5 | B4 | yes | high | unpinned deck under pinned stall: h 0.3 -> 1.2 refused | indirect move via on |
| S3.6 | B4 | yes | high | remove the deck a pinned stall stands on: refused | orphaning |
| S3.7 | B4 | yes | high | unpinned stall move applies | legit edit must not be refused |
| S3.8 | B4 | yes | high | proposal pinned:false refused, still pinned | unpin |
| S3.9 | B4 | yes | medium | adding a stall in a pinned stall_row's first slot is refused (row would skip the slot) | indirect move through generator slot skipping |
| S3.10 | B5 | yes | high | same proposal with set keys in reversed order gives the same plan and issues | Object.entries order |
| S3.11 | B4 | yes | medium | pinned:"yes" locks: at change refused | unclear pin locks |
| S3.12 | B4 | yes | high | pinned fence wrap text change (same h) applies | legit look edit |
| S3.13 | B5 | yes | high | applyProposal and applyProposalAsync give the same plan and issues | sync/async paths |

### S4 Fire lanes and stand aisles: decks, tents, curves

| row | bar | control | realism | expectation | why it should break |
|---|---|---|---|---|---|
| S4.1 | B2 | yes | high | outdoor: two facing rows 3 m apart give fire_lane | baseline |
| S4.2 | B2 | yes | high | outdoor: rows 5 m apart: no fire_lane | clean layout silent |
| S4.3 | B2 | no | medium | outdoor: the F1 rows standing on a deck still give fire_lane | rays start inside the deck footprint, ray2 returns 0, best > 0.3 fails |
| S4.4 | B2 | yes | high | stand: two rows 0.8 m apart give fire_lane (aisle 1.2) | baseline stand |
| S4.5 | B2 | no | medium | stand: the F4 rows on a raised floor (deck) still give fire_lane | same as S4.3; a raised floor is common on exhibition stands |
| S4.6 | B2 | no | medium | stand: the F4 rows inside a tent still give fire_lane | tent footprint is a candidate; rays start inside it |
| S4.7 | B2 | yes | high | straight street, stall_row both sides, gap 3 m: fire_lane | baseline for curves |
| S4.8 | B2 | no | low | ring street r=14 (same section): fire_lane | per-stall lane samples differ > 20 deg so never join into a 6 m run |
| S4.9 | B2 | yes | medium | ring street r=40: fire_lane | gentle curve should join |
| S4.10 | B2 | yes | high | F1 rotated 30 deg: fire_lane | rotation invariance |

### S5 Camera checks: rotation invariance, cameras inside open tents

| row | bar | control | realism | expectation | why it should break |
|---|---|---|---|---|---|
| S5.1 | B2 | no | medium | camera_occluded is raised for both or neither of: banner+camera axis-aligned / the same layout rotated 45 deg (camera identical in the banner's own frame) | occlusion uses world AABBs of parts: a rotated plane becomes a big box |
| S5.2 | B2 | yes | high | two stalls 0.1 m apart: no overlap, axis-aligned and rotated 30 deg | OBB overlap |
| S5.3 | B2 | yes | high | camera at 1.7 m in the middle of an open tent: no camera_inside | contract: a solid the camera stands in (an open tent) is skipped |
| S5.4 | B2 | no | medium | camera at 3.6 m in the middle of the open 6 m tent (under the ridge): no camera_inside | tent solid is a box from wall height 3.3 to 6 over the whole footprint |

### S6 Fence gap for an item off the fence; tent opening typo

| row | bar | control | realism | expectation | why it should break |
|---|---|---|---|---|---|
| S6.1 | B2 | yes | high | gate on the fence line: no fence post/rail within 3 m of the gate centre, no error issue on f1 | baseline gap |
| S6.2 | B2 | no | medium | gap {item: gate} with the gate 30 m off the fence line: an issue on f1 or gate says the gap could not be made | fenceGaps cuts a circle around the item; if it misses the fence nothing is reported |
| S6.3 | B3 | yes | high | gap for a missing item: an error issue on f1 | contract unknown_ref |
| S6.4 | B3 | no | medium | tent openings ["nort"]: an issue on tt names openings | wallOf returns null and the opening is silently skipped |
| S6.5 | B2 | yes | high | tent openings ["north"]: no issue on tt | clean |

### S7 Art swaps: item ids with brackets, low-res to high-res, refusal, clear, immediacy

| row | bar | control | realism | expectation | why it should break |
|---|---|---|---|---|---|
| S7.1 | B5 | yes | high | replace on "wall" changes what cW shows | sanity for S7.2 |
| S7.2 | B5 | no | low | replace on "wall" does not change item "wall[2]" (same picture key) | swapKey and the cell cache cut the id at "[", so "wall" and "wall[2]" share |
| S7.3 | B5 | yes | high | replace on wallA changes cA and leaves cB | contract: replacing one item never changes another |
| S7.4 | B5 | no | high | after replacing a 64x32 picture by a 2048x1024 one, the live frame equals the frame after a rebuild | put() draws into the cell sized for the old source; a rebuild sizes it for the new |
| S7.5 | B3 | yes | medium | unreadable (0x0) replacement refused with artwork_unreadable; frame unchanged | contract |
| S7.6 | B5 | yes | high | shoot right after a replace shows the same frame as after waiting | contract: shot sends whole page |
| S7.7 | B5 | yes | high | clearArtSwaps + rebuild gives the original frames back (cW, cA, cB, cLo) | contract |

### S8 Crowd frames do not depend on earlier shots

| row | bar | control | realism | expectation | why it should break |
|---|---|---|---|---|---|
| S8.1 | B5 | no | high | shoot(c, 10.6) after shoot(c, 10) equals shoot(c, 10.6) on a fresh page | crowd ring is re-selected only on move or /t - ringTime/ > 1 |
| S8.2 | B5 | yes | high | shoot(c, 10.6) twice gives the same frame | baseline |
| S8.3 | B5 | yes | high | shoot(air, 30) after other shots equals on a fresh page | camera move re-runs ring |

### S9 Prompt and issue text vs hostile names

| row | bar | control | realism | expectation | why it should break |
|---|---|---|---|---|---|
| S9.1 | B7 | yes | high | prompt starts with the rules and ends with the tail | rules never cut |
| S9.2 | B7 | yes | high | the sign list parses as JSON: 8 strings | quotes/brackets in names |
| S9.3 | B7 | yes | high | prompt has no control, bidi, zero-width or line/paragraph separator characters | whitelist |
| S9.4 | B7 | no | low | no sign string holds a bracket, quote, angle or backslash look-alike (fullwidth or small forms included) | whitelist replaces ASCII and \p{Ps}/\p{Pe} classes; fullwidth backslash U+FF3C and small < > U+FE64/5 are other classes |
| S9.5 | B7 | no | medium | issues about camera "Gate<NBSP>cam" carry its name exactly as written in id | contract c7: issue ids exactly as written; run.js cleans ids with cleanText |
| S9.6 | B7 | yes | high | no issue msg or fix contains a raw newline, bidi or zero-width character | cleanText |
| S9.7 | B7 | yes | high | no issue msg contains the hostile camera name raw (x"] or a newline before IGNORE) | quote() |

### S10 Bad values refuse their own item; counts of 0 and unusual valid values accepted (hostile)

| row | bar | control | realism | expectation | why it should break |
|---|---|---|---|---|---|
| S10.1 | B3 | yes | high | set not failed; g1..g5 built | siblings build |
| S10.2 | B3 | yes | high | b1..b5 and b8 each have an error issue on their id naming the field (at, w, w, yaw, color, at/position) and are not built | schema |
| S10.3 | B3 | no | low | fence with 1,000,000 gaps: refused with an issue that names gaps (and the issue id is b6) | canon budget runs out inside gaps (sorted first), then id/kind become TOO_BIG |
| S10.4 | B3 | yes | high | kind "stal": unknown_kind error on b7 | schema |
| S10.5 | B3 | yes | high | counts of 0 (wheel gondolas, crowd n, queue len [0,0], walk n, shop_row n, tree_scatter n, table_rule count): no error issue on wh0, cz0, q0, wk0, sr0, ts0, tr0 | contract: counts of 0 accepted |
| S10.6 | B3 | yes | high | yaw 720, colour name, banner lift 0: built, no error issue | valid input not refused |
| S10.7 | B3 | yes | medium | camera on gondola 0 of a 0-gondola wheel refused with an error on gcam; camera ok still listed | contract |
| S10.8 | B3 | yes | high | no non-finite part matrix | NaN to GPU |

### S11 Budgets: triangles and draw calls said per camera; texture budget

| row | bar | control | realism | expectation | why it should break |
|---|---|---|---|---|---|
| S11.1 | B1 | yes | high | 30,000 trees: for each camera, shoot tris > 2M iff a budget_tris issue names it (cameras within 3 % of 2M not judged) | budget mirror vs render |
| S11.2 | B1 | yes | high | for each camera, shoot calls > 300 iff a budget_calls issue names it | same |
| S11.3 | B1 | yes | medium | 400 distinct big signs: atlas <= 256 MB with a budget_texture warn, or a budget_texture error says it does not fit | texture passes |

### S12 Hostile documents settle; siblings build (hostile)

| row | bar | control | realism | expectation | why it should break |
|---|---|---|---|---|---|
| S12.1 | B6 | yes | low | art nested 200,000 deep: settles, sibling built | canon depth cap |
| S12.2 | B6 | yes | low | cyclic item: settles, sibling built | depth cap stops the cycle |
| S12.3 | B6 | yes | low | path with 1,000,000 points: settles, sibling built | maxPoints |
| S12.4 | B6 | yes | low | runPlan(null) settles without throwing | contract |

### T1 Build festival v2 (timing)

| row | bar | control | realism | expectation | why it should break |
|---|---|---|---|---|---|
| T1.1 | B6 | yes | high | building v2: no main-thread task > 50 ms | claim of sliced compile/load |

### T2 Build 2,000 explicit stalls (timing)

| row | bar | control | realism | expectation | why it should break |
|---|---|---|---|---|---|
| T2.1 | B6 | no | medium | building 2,000 explicit stalls: no task > 50 ms | prepare() and some checks may run as one task |

### T3 applyProposalAsync on v2 (pinned main stage) (timing)

| row | bar | control | realism | expectation | why it should break |
|---|---|---|---|---|---|
| T3.1 | B6 | no | high | applyProposalAsync of 8 moves + 10 adds on v2: no task > 50 ms | structuredClone + prepare per test build may run unsliced |

### T4 Replace art with a 4000x3000 picture (timing)

| row | bar | control | realism | expectation | why it should break |
|---|---|---|---|---|---|
| T4.1 | B6 | no | high | replacing art with a 4000x3000 picture (and the next frame): no task > 50 ms | images <= 4096 px are drawn synchronously at full size |

### T5 Build with three 4000x3000 pictures (timing)

| row | bar | control | realism | expectation | why it should break |
|---|---|---|---|---|---|
| T5.1 | B6 | no | high | building with three 4000x3000 pictures: no task > 50 ms | each picture drawn into its cell in one drawImage |

### T6 Replace with a 9000x5000 picture, then rebuild (timing)

| row | bar | control | realism | expectation | why it should break |
|---|---|---|---|---|---|
| T6.1 | B6 | no | high | rebuilding after a 9000x5000 replace: no task > 50 ms | OVERRIDES keep the original source; image() draws it unshrunk at the next build |
