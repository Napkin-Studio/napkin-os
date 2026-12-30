# Round 2 re-scored against the fixed engine

Engine before the fixes: `setdemo/engine.r2-baseline/` (hash 3f444218…). Engine re-scored: `setdemo/engine.r3-baseline/`
(hash c8f03705…, `sha256sum engine/*.js | sha256sum`). Spec and scenarios unchanged: spec.md 2a0db90d…, scenarios.cjs ade2d476….

**Caveat.** We fixed the engine after reading these exact tests, so this re-score shows the fixes hold. It does not
show the engine is robust. That is what round 3 (a fresh agent with new tests) is for.

## Harness changes after the freeze (harness only, no expectation edited)

- `runPlan` is now async (compile and build run in slices), so every `page.evaluate` that calls it is `async` and
  awaits it. This is the only change in `rescore/run.cjs`, plus one path (`../..` to reach `setdemo/fonts`) for
  running from the sub-folder.
- E7.6 is re-measured with `rescore/lt.cjs` (runPlan started from a page task so the long-task observer sees
  it), the same method the red team adopted for its own adjudication of E7.6.

## Score

| | Round 2 (before) | Re-score |
|---|---|---|
| pass | 28 | 81 raw |
| fail | 50 | 4 raw (0 after the notes below) |
| disputed / withdrawn | 2 / 1 | 1 / 1 |

The four raw fails:

- **E1.1 (disputed).** `reel` names no aspect and is identical to `wide`, so E1.1 (silent on `reel`) and E1.3
  (fires on `wide`) can't both hold. The engine now says it judged a 16:9 frame because no aspect was given, and
  tells the user to give the camera its aspect. E1.4 (aspect given → silent) passes. The 9:16 render (E1.2) passes.
- **E4.7 (pass on the row's own words: "or both are honoured").** The harness only looks for an issue. Both
  relations are honoured, checked by geometry: bar is turned 90°, so its east edge is x 60 and merch's west edge is
  x 63 (gap 3). The gate's north edge is z 105.4 and merch's south edge is z 102.4 (gap 3). `rescore_e47.cjs`.
- **E7.6 (known gap a: closed).** The row confirms the gap if a task is > 50 ms. Measured properly (`lt.cjs`), the
  longest main-thread task while building S7 is none over 50 ms, and the same holds for S6, S12 and the festival.
  The row's own number (0 ms) is the instrument fault the red team found.
- **E12.4 (withdrawn by the red team; known gap b: closed).** The red team withdrew this row because its camera
  framed too little of the swing. The gap it targeted (occlusion has no time input) is fixed: moving parts are now
  posed through their cycle, and `camera_occluded` names the time windows. Round 1's S7 now passes this check, and
  renders at t = 1 s and t = 5 s (flagged) and t = 2 s and t = 6 s (not flagged) agree (`s7_ground_grid.png`).

## What changed in the engine (by round-2 bar)

- **Input.** New `validate.js`, which every plan passes through first:
  - non-finite numbers, magnitudes over 100 km, strings with units, bad points, spacing under 0.5 m, counts over
    200 k, grids over 5000 cells and conflicting relations each refuse their own item, naming the field;
  - sizes give `invalid_size`; angles wrap, so 1e6° is fine;
  - the site and the cameras are checked;
  - a camera move needs finite, increasing times in seconds, 600 s at most;
  - keys are sorted canonically.
- **Pins.**
  - A proposal must name the version it was made against.
  - `pinned` can't be changed by a proposal, and an id can't be renamed.
  - Every placement or size field of a pinned item is locked.
  - An item that others refer to can't be removed.
  - An invariant check recompiles and refuses any change that would still move a pin.
- **Determinism.**
  - Canonical keys.
  - All four `rel` directions are honoured, with an axis taken from the host when no direction sets it.
  - Hosts are placed in topological order.
- **Prompt.**
  - Built only from the compiled result.
  - Sign texts go in one quoted list, with ” and ∖ for quote characters and backslashes inside a name.
  - The rules come first and last, and the list is cut ("+ N more") rather than the rules.
- **Budgets.**
  - A per-camera forecast of draw calls and triangles, which raises `budget_calls` or `budget_tris`.
  - A texture governor: the atlas is redrawn smaller to fit 256 MB, and `budget_texture` says so.
  - Close-ups get more pixels, and `artwork_soft` warns when a surface is still soft.
  - Moving parts are batched across rides.
  - Thin members are drawn as 12-triangle tubes: the funfair went from 2.57 M to 0.97 M triangles, and the festival
    aerial from 483 k to 281 k.
  - The crowd is no longer hidden by distance, and `crowd_hidden` warns if it ever is.
- **Layout checks.**
  - Fire lanes are measured in each unit's own frame, so rotated streets count.
  - Overlaps inside a group are reported on the group.
  - Occlusion uses the camera's aspect, and moving parts over time.
  - The fence check uses the footprint grid.
- **Text and art.**
  - Wraps at whole words first and only then splits a word, with a hyphen for Latin, Greek and Cyrillic.
  - Line breaks are grapheme- and Intl.Segmenter-safe.
  - `font_missing` is read from the set font's own cmap, so it is exact. It says whether this machine's fallback
    drew the characters or nothing could.
  - `artwork_lowres` and `artwork_empty` checks.
  - A cell never holds more pixels than its source.
  - Huge files are shrunk to 4096 px before the build: a file off the main thread, a canvas in strips. The
    resolution checks still judge the real size.
- **Main thread.**
  - Compile is a generator run in slices of about 8 ms, with yields in every long loop.
  - The scene build, the crowd packing and the budget forecast are sliced too.
  - Texture pages go up as ImageBitmaps.
  - No task over 50 ms in S2, S3, S6, S7, S12 or the festival, measured with the long-task observer.

## Regressions checked

- **Round 1** (`redteam/rescore/`, the same await change, and `rt/checks-r.mjs` for the two checks that rebuild):
  207 pass, 19 not run, 6 disputed, 1 fail. It was 201 pass, 7 fail.
  - The one fail (S3 long task) is intermittent: about 1 run in 3. It comes from the first read of the test's
    16,384² canvas, where the browser does that canvas's deferred drawing. The same size sent as a file (Blob) builds
    with no long task (`blobtest.cjs`).
  - S2, S3 and S10 re-run: all pass.
- **Festival v1:** the same 23 issues. **Festival v2:** 0 issues.
