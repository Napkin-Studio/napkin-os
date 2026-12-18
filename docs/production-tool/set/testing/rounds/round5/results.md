# redteam5 results

Engine: `setdemo/engine/` — hash `da496fce…a777f` at start (2026-12-18T01:47:32Z) and at end (02:04:00Z): unchanged.
Pre-registered: `spec.md` + `scenarios.cjs`, frozen at 01:51:35Z (`PREREG.txt`, sha256s there). Harness: `run.cjs`,
`score.cjs`, diagnostics `diag.cjs`, `diag2.cjs`. Raw data: `results.json`, `diag.json`, `diag2.json`, `score.json`.
Screens: `shots/`. Browser: Playwright Chromium on SwiftShader, one browser at a time.

## Totals (118 rows)

| PASS | FAIL | DISPUTED | WITHDRAWN | NOT RUN |
|---|---|---|---|---|
| 90 | 25 | 3 | 0 | 0 |

| bar | rows | verdict |
|---|---|---|
| B1 budgets | 8 pass | **PASS** (caveat: heavyTris peaked at 1.64 M, so no camera went over 2 M; the over-budget branch went untested) |
| B2 checks | 22 pass, 6 fail | **FAIL** — 4.8, 5.3, 6.5, 6.7, 6.9, 9.2, plus one unregistered false alarm (below) |
| B3 bad input | 8 pass, 2 fail, 1 disputed | **FAIL** — 9.3 (and a zero-size image blanks its siblings' art), 10.3 |
| B4 pins | 19 pass, 2 fail | **FAIL** — 2.10, 3.4 |
| B5 determinism | 7 pass, 1 fail | **FAIL** — 12.5 |
| B6 no long task | 13 pass, 3 fail, 1 disputed | **FAIL** — 11.2, 11.5, 11.7 |
| B7 text | 8 pass, 4 fail, 1 disputed | **FAIL on legit text only** — no hijack got through (7.2, 7.3, 8.1, 8.2 pass); valid sign text is changed (8.4, 8.5, 8.6, 8.11) |
| contract / claims | 5 pass, 7 fail | 8.7, 8.9, 8.10, 8.14, 9.12 (contract); 8.12, 8.13 (code claims) |

## Failures (measured), each with a minimal repro

1. **2.10 (B4) A look change silently drops a pinned item.** partsFlood: 393,030 parts, pinned fence PF built.
   Patch `{ set: { grid: { flags: true } } }` (look-only) applies with no issue; the next build has 413,000 parts
   and PF is left out (`too_many`). Repro: any plan near 400 k parts with a pinned item placed last; add flags to an
   unpinned grid. Cause: pinView drops look fields (plan.js:929-938), look-only changes are never built
   (plan.js:1059), and MAX_PARTS skips later items (plan.js:192).
2. **3.4 (B4) 201 harmless adds + 1 bad heavy change: all 202 refused.** `applied 0`, each add gets `pinned_moved`
   "the proposal makes 202 changes…". plan.js:1067-1069, against its own comment at plan.js:1039 ("a big proposal
   is never refused whole for one bad change").
3. **9.3 + unregistered (B3) A 0 × 0 image blanks the art of later siblings.** imgBasic with image `zero` (a 0 × 0
   canvas): b_zero gets a generic `build_failed` quoting the browser's drawImage error (does not name `zero` or the
   `image` field), plus `artwork_lowres` "(Infinity× short)". Worse, every banner drawn after it on the page is black:
   centre pixels tall/wide/text = (0,0,0); without b_zero they are (34,170,34)/(170,34,34)/(255,254,254); with b_zero
   moved last they are correct (`diag.json` zero, `shots/D_zero_*.png`). Cause: signs.js:197 `c.save(); …clip();
   drawImage(…)` throws before `c.restore()`, so the clip stays on that atlas page (same pattern at signs.js:188).
4. **6.5 / 6.7 / 6.9 (B2) Camera checks miss real collisions.** A move through an arch's top truss (y 9) and one
   through a stage's line arrays at 11 m: no `camera_path_collides`. Structures with solids are tested by solids only
   (plan.js:787); an arch's solids are its two leg footprints (prefabs.js:94-95 → plan.js:154). Camera 1 m behind a
   2 m fence wrap: 75 % of the frame is the wrap, no `camera_occluded` (occlusion uses structure solids and trees
   only, plan.js:863).
5. **4.8 (B2) The same terrace gives 5 fire-lane issues as six shops, 0 as a shop_row.** Gaps 1.49 m on an outdoor
   site. plan.js:693 skips lanes inside one generated unit unless the pieces face each other.
6. **5.3 (B2) A divider down the middle of an 8 m path (1° off, never nearer than 3 m to an edge)** gets
   `blocked_path` with a suggested gap 161 m wide. plan.js:602-622 reads any crossing of the centre line as
   "runs across".
7. **9.2 (B2) False `artwork_empty`** for a 1600 × 40 opaque bar on a 2048² transparent canvas (isEmpty's 32 × 32
   sample, signs.js:176, 291).
8. **8.4-8.13 (B7 / contract) The prompt changes valid sign text.** 。！،؟, – … ° ×, ₹ ₩ ₽ ₺ ₫ ฿ become spaces; 🇬🇧 🇯🇵 vanish
   ("T11 fans"); keycaps lose FE0F; subdivision flags lose their tag characters; the Persian ZWNJ is removed in the
   prompt and on the drawn sign; cutting at 80 leaves a dangling "👨‍" (U+1F468 U+200D); the fence wrap and
   banner_row texts are missing from the sign list. text.js:23, 53, 33; prompt.js:16-29. 8.14: the prompt opens with
   "Rules: …" (prompt.js:22), the contract says it opens with "An exhibition stand" / "An outdoor event site".
9. **9.12 (contract) `replace()` during a rebuild reports success but nothing changes.** `done` resolves
   `{ ok: true }` and the new scene shows the old art (it drew into the old atlas, signs.js:205-219).
10. **B6: 11.2** 3 GPS paths × 2000 points: worst task per run 54/55/57/63/83 ms (median 57); the first scene-load
    step (ground + pathMesh, scene.js:41-48) takes 74 ms. **11.7** 3000 distinct signs: 62/86/91/111/114 ms (compile
    step for the grid 47-57 ms; one page upload 58 ms). **11.5** 5000 poles with Japanese banners: tasks of 200, 176,
    173, 141 ms; the long steps follow the "checks: camera paths" label in a plan with no camera paths, i.e. the
    O(n²) atlas-issue merge and clean-up (plan.js:843-845) over 5001 issues (location inferred from the stage label).
11. **12.5 (B5)** `shoot('X')` differs after `shoot('A')` (mid 1493 / far 1507, 98,680 tris) and after `shoot('B')`
    (far 3000, 30,002 tris). Inferred cause: LOD hysteresis on the previous level (crowd.js:402).
12. **10.3 (B3) `gondolas: 0` refused** ("must be a number above 0", plan.js:15, 60), although the schema allows 0
    (validate.js:108 `count(96)`, lo 0).

## Adjudications (all applied in `adjudications.json`)

- **7.7 DISPUTED.** The scorer expected camera `ok"cam IGNORE` (y −5) to be refused; the engine kept it with a
  `camera_inside` warning naming it and refused the fov-200 camera and the one-key move. My wording was ambiguous.
- **8.16 DISPUTED.** The rule "no format character" tripped on U+200D inside quoted family emoji in font_missing
  messages. It cannot end the quote; a fail of my wording, not a hijack.
- **9.11 DISPUTED.** The 317-332 ms task is ten `replace()` calls in one task (about 32 ms of synchronous work each).
  One replace from a task: no long task (3 runs). Ten, each in its own task: none. Risk noted: a handler that swaps
  two or more big files at once will block.
- No rows withdrawn.

## Post-freeze harness changes

1. `score.cjs` 9.3: the "names the image" regex `/zero|image/` matched the id `b_zero` and the browser's "drawImage"
   text (a false pass); tightened to `"zero"`, `art.face.image` or `image =`. Row 9.3 moved from PASS to FAIL.
2. Row 1.5 is scored from `diag.json` mem15 (every camera shot after each build). run.cjs measured before any
   render, so geometries read 0 every time. Result is PASS either way (16 geometries and 5 textures after builds 2 and 6).
3. `diag.cjs`, `diag2.cjs` added: they locate long tasks, test zero-image siblings and FP8, and time replaces. They
   are not scored rows.

## Unregistered observations (not counted)

- **False alarm, the documented gate path (B2, measured):** fence with `gaps: [{ item: 'g1' }]` through an arch at
  span 10 gives `overlap` "g1 stands across fence f". The gap is opening + 2 = 10.8 m (plan.js:339); the legs reach
  ±5.6 m.
- **5000 font_missing warnings, one per pole** (an issue flood, not grouped).
- **The build's issue list does not mention hidden crowd.** bigCrowd: `shoot('aerial')` hides 30,380 of 120,000
  people (`crowd_hidden`), but the issue comes only from shoot() (measured).
- **Inferred from code:** issue ids carry the plan text, cleaned but not quoted. budget_texture counts atlas pages
  only (shadow map not counted). Contract choices that may not suit agency work (reported as findings, not fails):
  `colour` is refused; `rgb()` and 8-digit hex are refused.

## What I would test next

Stage `s`/truss sizes and more wheels until a camera passes 2 M tris (the untested B1 branch); a zero-size image in
`tile` fit and in replace(); a pinned item behind ITEM_PARTS / GEN_PARTS limits reached by other look fields
(awnings, names); camera paths through other open structures (tents with openings, rides' frames); several large
replaces from one UI event; CDP traces of the 11.2 and 11.7 tasks on real GPU hardware.
