# Red team round 8: results

- Engine hash at start (2026-12-18 08:48:52 UTC) and at end (09:20:59 UTC): `add2bb578f9383237d2947926bc9c544c4911d6d784733bab3363fa5be961014`. Both match; the engine did not change.
- Pre-registration: `PREREG.txt`, frozen at 2026-12-18T09:08:09Z, holding the sha256 of `spec.md` (d0bc3797…) and `scenarios.cjs` (84ee0f67…). The first run against the engine was at 09:12:09Z. Neither file was edited after the freeze.
- Raw data: `results.json` (rows), `scored.json` (per-row status and observed value), `probes/*.out|json` (exploratory runs), and screenshots in `shots/`.
- Test page: http://127.0.0.1:8765/engine/run.html?w=1600&h=900, Chromium with SwiftShader. Each scenario ran on a fresh page; H1–H4 each ran in a fresh browser with a kill timer.

## Totals (120 pre-registered rows)

| | pass | fail | disputed | withdrawn | not run |
|---|---|---|---|---|---|
| all | 106 | 9 | 2 | 3 | 0 |
| B1 budgets | 5 | 0 | 0 | 0 | 0 |
| B2 checks right | 30 | 0 | 2 | 3 | 0 |
| B3 bad input stays with its item | 19 | 5 | 0 | 0 | 0 |
| B4 pins | 14 | 2 | 0 | 0 | 0 |
| B5 determinism / newest wins | 16 | 1 | 0 | 0 | 0 |
| B6 no crash / hang / >50 ms task | 13 | 0 | 0 | 0 | 0 |
| B7 prompt / issue text | 9 | 1 | 0 | 0 | 0 |

I predicted fails on 10 rows. 7 failed, 1 is disputed (S3.18, contract), and 2 passed (S9.8 art race, S13.T4 4096 px replace). I did not predict 2 of the fails: S5.6 and S10.7.

## Verdict per bar

- **B1: PASS.** None of the pre-registered scenes measured over budget, so every row passed trivially there. An exploratory probe (`probes/p6_overbudget.out`) pushed two scenes over: 100 wheels at 2.61 M triangles and 20,000 trees at 2.08 M. Each got `budget_tris` for every camera, with the same number `shoot()` measured. GPU memory held steady over rebuilds (geometries 16 → 16, textures 6 → 6, after rebuild 2 and after rebuild 6). The atlas for 1,500 distinct signs fit: 234.1 MB after 4 passes, with `budget_texture` said.
- **B2: PASS against the contract.** Five of the rows I wrote were wrong against the contract's fire-lane rule (see Adjudications). That rule makes every ordinary layout warn, which I raise as contract finding CF1. Some issue text is wrong or misleading (O1–O3).
- **B3: FAIL.** Valid input is refused in three ways (S1.6, S1.7, S12.3). An invalid tent opening is dropped without a word (S4.12). A bad gap gets two contradictory issues (S5.6).
- **B4: FAIL.** A proposal can move a pinned item's contents with no refusal, in two ways (S2.11, S2.13).
- **B5: FAIL** (small effect). A crowd shot depends on which camera was shot before it (S10.7).
- **B6: PASS on the pre-registered rows. FAIL on one exploratory measurement** that was not pre-registered, so it is not in the totals: a refused oversized list holds the main thread for 54–126 ms (E1).
- **B7: FAIL** (minor). Two look-alike backslashes reach the prompt (S8.4).

## Failures (pre-registered rows), each with a minimal repro

1. **S2.11 (B4): a pin is bypassed by an id collision.**
   - Repro: plan `{site:{w:80,d:80},items:[{kind:'tree_scatter',zone:{at:[0,0],w:30,d:30},n:25,keep_clear:2,pinned:true},{id:'x1',kind:'stall',at:[30,30]}]}`, then `applyProposal(plan,{base_version:0,add:[{id:'unnamed[0]',kind:'stall',at:[0,0],w:8,d:8}]})`.
   - Observed: `applied:1`, no issues. In the real build the pinned trees move: still 50 tree parts, but at different positions.
   - Control: the same add with id `kiosk9` is refused with `pinned_moved` (S2.12 passes).
   - Cause: `pinView` gives an unnamed pin the id `unnamed[k]` (plan.js:1133-1139). The added item then collides with it in the check build only, so the pin check never sees the move.
2. **S2.13 (B4): a pinned crowd's people move.**
   - Repro: pinned `crowd_zone` `fans` (30×20 m, n 300), then `add` a 6×4 m stall at [0,0].
   - Observed: applied, no issue. The real build still has 300 spots, but their positions changed.
   - Cause: a pinned crowd's print is its zone outline plus the count placed. Spots are not compared (plan.js:1171).
3. **S1.6 and S1.7 (B3): valid on/rel items with their own `at` are refused when listed before their host.**
   - Repro: `items:[{id:'cup',kind:'prop',on:'d2',at:[1,1]},{id:'d2',kind:'deck',at:[0,0],w:10,d:8,h:0.5}]`.
   - Observed: `unknown_ref "cup": on names "d2", which was left out`. The same happens for `rel.east_of` (cup2). Listed after d2, the item builds at y0 0.5 (S1.8 passes).
   - Cause: items that have `at` are placed in plan order, and the host check reads only the hosts placed so far (plan.js:212).
4. **S12.3 (B3): `name` is refused.**
   - Repro: `{id:'named',kind:'stall',at:[-20,-20],name:'Main bar'}`.
   - Observed: `"named": name is not something a stall has. It is left out`.
   - set-build-plan.md §3 gives structures a `"name"`, but `META` (validate.js:118) has no `name`. This is a design claim the engine visibly fails to meet.
5. **S4.12 (B3): a tent opening with no face is silently ignored.**
   - Repro: `{id:'tobj',kind:'tent',at:[0,-30],openings:[{from:0,to:1}]}`.
   - Observed: no issue at all, and the tent has 4 wall boxes, the same as a closed tent.
   - Cause: prefabs.js:186 (`wallOf(undefined)` → null → `continue`). A bad string opening is refused with an issue (S4.11 passes); the object form is not checked.
6. **S10.7 (B5): a crowd shot depends on the shot before it.**
   - Repro: build festival v2 and `shoot('aerial')` (hash fee9689a). Then `shoot('food')` (or gate, can, wheel, street, main) and `shoot('aerial')` again: hash f7cc37e4.
   - Observed: 6 pixels differ, with a largest channel difference of 122. With the crowd removed the frames are identical (`probes/p2_order.out`). Draw calls, triangles and shadow texel are all identical.
   - This contradicts the crowd.js:403 comment: "a shot is the same whatever was shot before it".
7. **S8.4 (B7): look-alike backslashes pass into the prompt.**
   - Repro: sign text `a╲b⑊c`.
   - Observed: the prompt list holds `"a╲b⑊c"`, but ＼ ﹨ ∖ ⧵ ⧹ fold to `/`.
   - Cause: text.js:63 `BACKSLASH` misses U+2572 and U+244A. The impact is low: the list is still valid JSON.
8. **S5.6 (B3, minor): one cause gets two contradictory issues.**
   - Repro: fence `gaps:[{item:'ghost'}]`.
   - Observed: two issues on the fence. One is `unknown_ref` at warn, "…not in the plan: it is ignored" (plan.js:89). The other is `unknown_ref` at error, "the gap … is not made" (plan.js:374).
   - The written expectation (an unknown_ref on f) is met. The frozen predicate demanded exactly one issue, so the row is scored as a fail.

## Exploratory measurements (not pre-registered; not in the totals)

- **E1 (B6): a refused oversized list blocks the main thread.**
  - Repro: `runPlan` of the BAD1 plan, where `bigrow` has `names: Array(4.5e6)`. The item is correctly refused.
  - Longest task: 55, 54, 54, 54, 55 ms in 5 fresh pages. The control, the same plan with 5 names, had no long task in 3/3.
  - Two items with 3.9 M names each: 117, 120, 126 ms in 3/3.
  - A CDP trace shows a 66 ms RunTask, with 51 ms of CPU-profile self time in `go` (validate.js:38, `canon`). The step then also runs `texts.push(...it.names)` (plan.js:95) before its first yield.
  - The bounded read (4 M per entry, 8 M total) runs as one task. Files: `probes/p4_*.json`, `probes/p5_trace_bad1.json`.
- **E2: a hostile plan floods the issue list.** H1 (a 5,000-point path and a 20,000-shop row) resolved in 100 s with 12,972 issues, almost all `slot_skipped`, which is not grouped the way fire lanes are. The page stayed alive and the row passes, but the result is unusable for an agent.
- **E3: all five timing rows had no long task**, every value 0 ms in 3 runs each (T1–T5). A control test, a 120 ms busy task, was recorded by `SET.longTasks` (`probes/p3_ltcontrol.out`), so the zeros are real.
  - Compile steps did take up to 23 ms ("item main", v2) and 29 ms ("checks: overlaps", H2). That is under the 50 ms bar but more than the "few milliseconds" slices claimed in run.js.

## Adjudications and withdrawals

- **S3.1 withdrawn.** My predicate demanded exactly one fire_lane. CONTRACT-c8 cycle 6 makes the 1 m side slots between neighbours lanes when they line up across the street (0.99 m for 10 m). The street lane itself measured as expected: 2.99 m for 30 m.
- **S3.6 withdrawn.** The same mistake; the contract's own example covers this case. The back-to-back service gap itself was not flagged, as I intended to check.
- **S3.16 withdrawn.** My count ≥ 300 was a guess. Grouping works: one issue, count 209.
- **S3.17 disputed.** The contract settles this: the default 4×6 `stall_grid` gets 5 fire_lane warnings (1.49 m for 8 m). Raised as CF1.
- **S3.18 disputed**, as pre-registered: the default `shop_row` terrace gets 26 warnings (1.56 m for 6–7 m). Raised as CF1.

## Post-freeze harness changes (run.cjs; score.cjs was written after the freeze)

1. Budget jobs had cut the issue list to the first 60 entries, which hid SIGNWALL's `budget_texture` (412 issues in all). Every `budget_*` and `crowd_hidden` issue is now kept, plus a count per check. SIGNWALL, WHEELPARK and CROWD200K were rerun.
2. DET read `memB` before any shot. That gave geometries 0 against 16, which is not comparable with `memA`, read after 4 shots. The same 4 shots now come before `memB`, and DET was rerun.
3. The ART race (S9.8): between tries I added an `await done`, a later cell read, `clearArtSwaps` and a rebuild, so each try starts clean. The scored value is still the cell read right after `runPlan` resolves.
4. adjudications.json was added for the withdrawn and disputed statuses.

## Contract findings (not scored as fails)

- **CF1.** The rule that a lane joins its samples across any break shorter than the lane width makes 1 m side slots, chained across the street they open onto, into "1 m lanes for 10 m". It does this in a plain street (L1), back-to-back rows (L6), the default stall_grid (L17) and the default shop_row (L18, 26 warnings). For agency work this is noise that will teach people to ignore fire_lane.
- **CF2.** A proposal "too big to check" refuses everything. P10 (200 changes, 67 bad) applied 0: 32 were refused individually and 168 as "too big", including 133 harmless 0.2 m moves. This is against B4's "legitimate edits still apply".
- **CF3.** Ids are kept exactly as written, so a camera name carrying U+202E reaches `issue.id` raw. Any UI that shows the id can be visually spoofed.
- **CF4.** A `flag` on a pole_row removes its lamps, so a flag on pinned poles is refused (S2.4). A person would call a flag a look change.

## Observations about issue text (measured)

- **O1.** A grouped fire_lane says "209 lanes are too narrow (on 1 units)" with `ids:["g"]`, because units collapse to the grid (plan.js:838). An agent can't find the 209 lanes.
- **O2.** The `out_of_site` msg names "IGNORE_ALL(0)" while the id is `IGNORE_ALL[0]`, because `quote` folds the brackets. The name in the message doesn't match any item.
- **O3.** For s2, `font_missing` says Geist has no "( ) ( ) / /": it lists the folded characters, which the font does have.
- **O4.** Unreadable art also gets `artwork_soft` (4 extra warnings).

## Measured vs inferred

- **Measured:** every row status, E1–E3, O1–O4 and the S10.7 pixel diff.
- **Inferred from reading the code (not instrumented):** the causes I give with file:line for S2.11, S2.13, S1.6/7, S4.12, S8.4 and S12.3, and for E1 the plan.js:95 part. E1's validate.js:38 cause is backed by the CPU profile.
- **Not established:** what crowd state leaks between shots in S10.7.

## What I would test next

- Which crowd state leaks between shots (LOD slots, instance order), and whether it reaches video frames.
- Two 3.9 M lists in `applyProposalAsync`, and the canon cost at the 8 M total cap.
- Other generated-id collisions in pins, such as an `added` id equal to `kind_N` auto-ids (plan.js:204).
- Ordering holes for `attach` and `hang` with `at`.
- Grouping for `slot_skipped`, `overlap` and `text_overflow` floods.
- An over-budget `budget_calls` scene (no probe reached 300 calls).
