# Red team 7: results

Engine: `scratchpad/setdemo/engine/`, never edited.
Hash (`sha256sum *.js | sha256sum`): start c524c5d7d510310bc59ad8084dfa2cbabe8c669b957620b0b243b4b2f2c48420 (2026-12-18 05:41 UTC),
end c524c5d7d510310bc59ad8084dfa2cbabe8c669b957620b0b243b4b2f2c48420 (06:26 UTC). It did not change.
Pre-registration: `PREREG.txt` (06:17:16 UTC; spec.md 859c2e94…, scenarios.cjs 8311baee…). Both files are read-only and were not edited after that.
Raw data: `results.json` (all observations), `scored.json` (row verdicts), `shots/`, `traces/` (CDP traces of the timing runs),
post-freeze diagnostics `supp.json`, `diag.json`, `diag2.json` (the output of diag3/4/5 is quoted below).

## Totals (89 pre-registered rows)

| | pass | fail | disputed | withdrawn | not run |
|---|---|---|---|---|---|
| all | 63 | 22 | 0 | 4 | 0 |
| controls (59) | 56 | 0 | 0 | 3 | 0 |

| bar | verdict | pass / fail / withdrawn |
|---|---|---|
| B1 budgets | **holds** (nothing failed; two rows withdrawn, the exploratory re-run is consistent) | 4 / 0 / 2 |
| B2 checks right | **fails**: misses fire lanes on decks, under tents and on tight curves; false camera_inside in an open tent; a fence gap that can't be made is silent | 11 / 6 / 0 |
| B3 bad input only refuses its own item | **fails**: an item placed from a fence, pole row or shop row, or a line_array with rel, fails the whole set | 12 / 8 / 0 |
| B4 pins | **fails**: two look changes on pinned items change their built parts and are applied | 9 / 2 / 0 |
| B5 determinism | **mostly holds**; fails for art swaps (ids with `[`, low-res to high-res) | 14 / 2 / 0 |
| B6 no crash, hang or task over 50 ms | **fails**: applyProposal throws (S2.9); a replace plus its first frame takes 128–133 ms; the rebuild after a huge replace takes 72–81 ms | 9 / 3 / 0 |
| B7 text can't hijack | **holds for injection**; fails the contract's "ids exactly as written" | 4 / 1 / 2 |

## Failures (measured), by importance

1. **One item placed from a generator fails the whole set** (S2.1–2.3, 2.5, 2.6, 2.7; B3, high realism).
   Repro: any plan that adds `{id:'bn', kind:'banner', attach:'f1', w:3, h:2}` where `f1` is a fence. It also fails with `hang:'pr'` (a pole_row), with `on:'sr'` (a shop_row, no at), with `on:'f1'`, and for `{kind:'line_array', rel:{east_of:'st'}}`.
   Observed: `failed:true, build_failed`, "Cannot read properties of undefined (reading 'anchors')" / "('x')" / "('hw')". Sibling `s_ok` is not built.
   Cause: plan.js:166-167 `anchorOf` reads `host.info.anchors`, and generator records have no `info`. It is called at plan.js:211 outside any per-item try. plan.js:210 reads `hr.pos.x` and the record has no pos. At plan.js:214 the rel dry run reads `.foots[0]`, and line_array has no footprint. run.js:29-34 then turns this into a failure of the whole set.
   Also: `led_wall on:'sg'` (a stall_grid) is refused alone, but its message ("a cyl6 came out with a position or size that is not a number") doesn't name `on`.
2. **applyProposal / applyProposalAsync throw** (S2.9; B6, high realism). Repro: a plan with any pin, plus
   `applyProposal(plan,{base_version:0, add:[{id:'bn',kind:'banner',attach:'f1',w:3,h:2}]})`. The call throws TypeError at plan.js:167, reached via pinPrintsSteps plan.js:1119. The async version throws at plan.js:210 for `on:'sr'`.
3. **Look changes on pinned items move built parts, and the proposal applies** (S3.1, S3.2; B4 and contract c7 "a look change that would still move a built part is refused", medium realism).
   Repro: fence `pf` pinned, with wrap `{text,bg,h:1}`. The proposal `set:{pf:{wrap:{…,h:3}}}` applies (applied 1, no issue). The posts' top goes from 1.25 to 3.25 m (part hash changes; prefabs.js:222 `top = max(1.1, wh+0.25)`).
   Pole_row `pp` pinned with no banner: the proposal `set:{pp:{banner:{w:1,h:2}}}` applies. Its non-plane parts go from 16 to 8 (lamps removed, prefabs.js:230), and its top goes from 6.125 to 6.0.
   Cause: pinView strips the look fields of pinned items before the pin build (plan.js:1107), so the build check never sees these changes.
4. **Fire lanes vanish on a raised floor or under a tent** (S4.3, 4.5, 4.6; B2, medium realism). Repro: two facing rows of stalls touching side to side, 3 m apart outdoors, give 1 fire_lane (control S4.1). Put the same stalls `on` a deck → 0 lanes. On a stand, rows 0.8 m apart give a lane (control S4.4); on a 0.15 m deck → 0; `inside` an open tent → 0.
   Cause: the deck or tent footprint is a candidate (plan.js:737). ray2 from inside it returns 0, so the test `!(best > 0.3 && best < LANE)` at plan.js:750 skips every ray.
5. **Tight ring street: no lane** (S4.8; low–medium realism). A circle path r 14 m, width 2, stall_row on both sides (3 m between rows) gives 0 lanes. The straight equivalent gives a 2.99 m lane for 86 m, and r 40 gives it for 81 m. Per-stall samples differ by more than 20° (plan.js:774), so they never join a 6 m run (plan.js:793).
6. **Art swaps leak between items "wall" and "wall[2]"** (S7.2; B5 and contract "replacing one item's art never changes another's", low realism). A replace on `wall.face` changed camera cW2, which sees only `wall[2]`. Cause: signs.js:24 `swapKey` and signs.js:179 cut the item id at `[`, `.` and `/`, and ID allows `[]`.
7. **A low-res to high-res swap looks different live than after a rebuild** (S7.4; contract "live and after rebuild frames the same", high realism). A 64×32 picture replaced by 2048×1024: the live hash d9920516 ≠ the rebuild hash 17ac6fb7. `put()` draws into the cell sized for the old source (signs.js:256-262).
8. **Long tasks while replacing art** (T4.1, T6.1; B6, high realism). T4 (replace with a 4000×3000 canvas, then the next frame, one task): 130 / 133 / 128 ms.
   T6 (the rebuild after a 9000×5000 replace has finished shrinking): 72 / 81 / 73 ms. Diagnostics: the rebuild without the swap had no long task, and the same rebuild once more had none either. The cause is that OVERRIDES keep the original source (signs.js:253), and image() draws it unshrunk (signs.js:176).
   Attribution for T4 (post-freeze diag/diag2, 3 fresh pages each): replace() alone < 50 ms, and a later frame alone < 50 ms. replace + shoot in the same task on a warmed page took 80/80/81 ms: the shot sends the whole page. The first frame after any build on a fresh page took 66/69/78 ms. So T4's 130 ms is the first frame plus the whole-page upload, not drawImage. It still fails the pre-registered rule.
9. **Camera at 3.6 m inside an open 6 m tent is flagged camera_inside** (S5.4; B2, medium realism). With openings, the tent solid is one box from wall height (3.3 m) to the ridge over the whole footprint (prefabs.js:200), and camera_inside uses it (plan.js:825, 906-907). At 1.7 m (control S5.3) there is no flag.
10. **Silent drops**: a fence gap `{item:'gate'}` with the gate 30 m off the fence line gives no issue and no hole (S6.2, plan.js:355). Tent openings `['nort']` are ignored with no issue (S6.4, prefabs.js:186).
11. A fence with 1,000,000 gaps is refused as `id "('tooBig':true)" must be text` with id `item`, not as `b6` naming `gaps` (S10.3, low realism). canon sorts `gaps` before `id`, and the budget runs out (validate.js:34-60, 329).
12. **Issue ids are not "exactly as written"**: camera `Gate<NBSP>cam` gives id `Gate cam` (S9.5; contract c7). `i.id = cleanText(...)` at run.js:77 and plan.js:1010. The text is not hijacked; only the contract wording fails.

## Predictions that were wrong (the engine held)
S5.1: the rotated banner occlusion is the same as the axis-aligned one (neither flagged). S8.1: crowd frames don't depend on the shot before. T1, T2 (2,000 explicit stalls), T3 (proposal on v2) and T5 (three 4000×3000 images in a build) had no long task in any repeat. All 9 S1 determinism, budget, memory and superseded-build controls passed, as did hostile documents (deep, cyclic, 1 M points, null) and all controls for the pin rules.

## Adjudications and withdrawals
- S9.2, S9.4 withdrawn (my plan error). The stall_grid had `names` without `sign`, and names print only with `sign` (plan.js:259), so the prompt held no list. Post-freeze probe X1 with `sign`: the list parses (8 strings), with no control, bidi or zero-width characters. U+FF3C (fullwidth backslash) and U+FE64/U+FE65 (small `<` `>`) survive into the list (low).
- S11.1, S11.2 withdrawn (my plan error). 30,000 trees is over the 20,000-per-item cap, so the item was refused (`too_many`) and 2 triangles were drawn. Exploratory diag4: 4×15,000 trees → 2.93 M tris, and budget_tris names all three cameras; 2×15,000 → 1.46 M, no issue. Consistent.
- S1.7 passed, but weakly: no frame was drawn between rebuilds (geometries read 0). Exploratory diag5, with every camera shot after each of 8 v2/v1 rebuilds: geometries 16/14, textures 5 and programs 18, all stable.
- T4.1 is kept as fail, with the attribution above.

## Exploratory findings (post-freeze, not counted)
- Tree scatters crowd each other out silently. Two `tree_scatter` of n 15,000 in the same zone placed 13,999 trees in total, and four placed 28,137 of 60,000, with no issue (diag4).
- The first frame after a build takes 66–78 ms on a fresh page (diag2). A frame drawn right after a replace takes about 80 ms (whole-page upload).
- A refused item (`w: 1e300`) still gets an `out_of_site` warn whose message prints a number of about 300 digits.
- stall_grid `names` without `sign` are silently not printed (X3).
- On a straight 3 m street, a stall_row's own 2.5 m inter-stall gaps are reported as 15 extra "lanes" of 8 m (S4 F8). On a 7 m street there are none (X2), so this is noise only when the street itself is narrow.

## Measured vs inferred
Every failure above was measured in the browser. The causes (file:line) are inferred from reading the code, and T4/T6 attribution comes from post-freeze diagnostics.

## Harness changes after freeze
1. run.cjs defines `window.site` in the page. S4's page code called the Node-side helper `site()`, and its first run threw ReferenceError, so S4 was re-run.
2. score.cjs reads `adjudications.json`.
3. Added diagnostic scripts supp.cjs, diag.cjs, diag2–5.cjs. They are exploratory only.

Timing scenarios ran one browser at a time. No value fell in 40–60 ms, so 3 repeats each were enough.

## What I would test next
- Every placing field (on, attach, hang, inside, rel, face.toward) against every generator kind, in builds and in proposals.
- A pin fuzz: random look-field changes on pinned items of every kind, comparing the parts hash.
- Fire lanes with platforms, nested hosts and arcs of different radius.
- Large art (≥4096 px, ≥8 sources) under rapid replace and rebuild.
- First-frame cost in a big plan (shader warm-up).
- Silent under-placement for every generator (shop_row slots, tables, crowds near trees).
