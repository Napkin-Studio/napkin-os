# Red team round 8: pre-registered spec

Engine under test: `setdemo/engine/` (hash at start: add2bb578f9383237d2947926bc9c544c4911d6d784733bab3363fa5be961014, checked 2026-12-18 08:48 UTC).
Written from the engine code, `set-build-plan.md` and `CONTRACT-c8.md` only. Plans, proposals and the row predicates are
in `scenarios.cjs` (frozen with this file). The harness (`run.cjs`) makes the measurements named below; `score.cjs`
applies the predicates. Rows whose expectation turns out wrong or unmeasurable will be marked withdrawn or disputed in
`results.md`, never edited here.

## How each scenario is measured

All pages: `http://127.0.0.1:8765/engine/run.html?w=1600&h=900`, wait for `window.ready`, a fresh page per scenario
(the hostile plans H1-H4 each in a fresh browser with a 180 s kill timer). Chromium with SwiftShader flags. "compile"
means `SET.compile(plan)` (no atlas: checks, rules, no art). "build" means `await runPlan(plan, { images })` (full mode).

- **issues** of a scenario = the compile's (or build's) `issues` array. `items` = keys of `C.items`; `y0[id]` = `C.items.get(id).y0`;
  `partsBySid[sid]` = count of `C.parts.list` entries whose `sid` (before any `/`) is `sid`.
- **S1A/S1B/S1C**: compile. S1A also runs `SET.applyProposal({...S1A, items: S1A.items + one pinned stall}, { base_version: 0, add: [{ id: 'n1', kind: 'stall', on: 'f1' }] })` and records whether it returned an object (`propReturned`).
- **PINS (S2)**: for each proposal Pk in `PROPOSALS`, `r = SET.applyProposal(PINBASE, Pk)` and `ra = await SET.applyProposalAsync(PINBASE, Pk)`.
  Recorded per Pk: `issues` (r.issues), `applied`, and read off `r.plan`: `fenceWrap` (fence1.wrap?.text), `polesBanner`, `st1Flags`,
  `rowFlags`, `rowNames` (length), `blkAt`, `blkAAt`, `blkBAt`, `lpW`, `movedOk` (P9: how many of free0-39 have an `at` different from
  PINBASE), `tooBig` (P10: some issue msg matches /too big/), `pinsSame` (P10: a pin fingerprint of PINBASE and of r.plan are equal),
  `pPointsSame` (P16a: p.points unchanged), `pKept` (P16b: p still in r.plan.items).
  Pin fingerprint (real build, harness side): compile the plan; for each pinned id, the sorted list of its parts (sid root = id) as
  matrices rounded to 1 mm, plus the ids of items whose `group` is that id.
  `syncAsyncEqual`: JSON of { plan, issues, applied } equal between sync and async for every Pk.
  UNNAMED / CROWD: P11, P11b on UNNAMED and P12 on CROWD. `refused` = some issue has check pinned_moved or the added id is not in r.plan.items.
  `treesSame` = parts with sid `trees` (the unnamed scatter's parts) identical (mm) in compile(UNNAMED) and compile(r.plan).
  `spotsSame` = `C.spots` (x, z to mm) identical between compile(CROWD) and compile(r.plan).
- **L1-L18**: compile; fire_lane issues. L4/L5: `gapsRow` = sorted fire_lane gaps of the generator plan; then a second plan
  is made from the build, one item per piece (`sr/k` or `sg/k`): same kind (shop / stall), `at` = piece pos (x, z), `yaw` = pos.yaw in
  degrees, w/d = the generator's size; same path (L4) kept; `gapsOne` = its sorted fire_lane gaps.
- **CAMS, TENTS, FA-FH, ZERO, TREES**: compile. TENTS: `wallBoxes[id]` = parts of that tent with prim box and mat cloth;
  `sameFrontSouth` = tfront's part matrices minus its position equal tsouth's (to 1 mm). FA_fix = FA with `gaps` = the
  blocked_path issue's `gaps`, compiled. FG: `gatePos` = C.items.get('gate').pos. ZERO: `cams` = C.cams names, `spots` = C.spots.length.
- **PROMPT**: build; `prompt = SET.buildPrompt(SET.last.C, plan)`; `listRaw` = the text between "Sign texts (JSON): " and the
  matching "]" before " + N more." / "." and " Again:"; `listParsed` = JSON.parse ok; `afterList` = what follows the list up to
  the tail is only `( \+ \d+ more)?\. `. `issues` = the build's issues.
- **ART** (images made in the page: `logo` = 512x256 canvas filled #ff0000; swaps: green #00ff00 512x512, 0x0 canvas,
  yellow #ffff00 8000x8000, magenta #ff00ff 512x512, cyan #00ffff 8000x8000). Cell colour of a surface id = the atlas canvas
  pixel at the centre of its cell, classified r/g/b/y/m/c/other. Steps, one page:
  1. build ART; `r1` after `SET.last.atlas.replace('wall.face', green)`: wall, wall2 (`wall[2].face`).
  2. `r2` after `replace('p[2]', green)`: p (`p[0]`), pItem (`p[2].face`), wall2.
  3. `liveHash` = shoot('front') + hashPixels; rebuild ART (same images); `rebuiltHash`; `r3` = cells after the rebuild.
  4. `unread` = replace('wall.face', 0x0 canvas): ok, issue check, then wall cell.
  5. `huge`: replace('wall[2].face', yellow 8000²) -> pending; await done -> afterDone (wall2 cell); rebuild -> afterRebuild.
  6. `during`: start runPlan(ART) without awaiting; at the next task replace('wall.face', magenta) on the atlas on screen; await -> cell.
  7. `cleared`: SET.clearArtSwaps(); rebuild; all four cells.
  8. `race` (x3): replace('wall.face', cyan 8000²) without awaiting done; immediately await runPlan(ART); read wall cell right away.
  9. `pageErrors`: uncaught page errors over the whole page, including a final step that starts a huge swap and then builds ARTFENCE
     (a different plan) before it resolves, waiting 3 s after.
- **UNREAD**: build with images good (256x128 red canvas), zero (0x0 canvas), broken (an <img> whose src 404s, after its error event),
  notpic (new Blob(['hello'], {type:'text/plain'})); no `constructor` entry. `failed` = result.failed.
- **DET**: page A: build v2 (plans.js), shoot aerial/food/gate (hashes); build v2 with keys reversed in every object (deep), same
  shots; issuesEqual, promptEqual (buildPrompt each), pixelsEqual. Then 4 more builds of v2: `mem` = renderer.info.memory after build 2
  vs build 6. `budgetCams` = for each v2 camera: shoot() calls/tris and whether the build's issues hold budget_calls / budget_tris
  with that camera's id (callIssue/triIssue). Page B: `conc`: p1 = runPlan(v1), p2 = runPlan(v2) at once; firstSuperseded,
  name = SET.last.plan.name, v2name, hash = aerial. `three`: build v2b (v2 with crowd_main n = 100) alone -> v2bPeople; then
  runPlan(v2), runPlan(v1), runPlan(v2b) at once -> superseded count, people of the last. Page C: `programs`: build v2;
  before = renderer.info.programs.length; shoot every camera; after = length. `orderHashes`: page C shoots gate, main, food,
  aerial (reverse); compared with page A's hashes for the same cameras (page A shoots aerial, food, gate, main); orderEqual.
- **WHEELPARK, CROWD200K, SIGNWALL**: build; per camera shoot() calls/tris and budget issue presence; SIGNWALL `atlasMB` =
  result.atlas.mb, `passes`.
- **BAD1** (page): items = [{ id: 'bigrow', kind: 'stall_grid', at: [0, 0], names: Array(4.5e6).fill('x') }, ...BAD1_REST], site 80x80; compile.
  `siteW` = C.site.w. **BAD2** (page): site 80x80; items nanat (stall at [NaN, 0]), infyaw (stall at [5,5], yaw Infinity), ok (stall at
  [10,10]); cameras nancam (pos [NaN,1,2]), okcam (pos [0,2,20] look [0,1,0]); build; `nonFinite` = count of non-finite numbers in
  every part matrix and every spot. **BAD3**: build. **H1-H4**: build in a fresh browser, `resolved` within 180 s, `failed`,
  `alive` = page.evaluate(1+1) answers within 10 s after.
- **TIMING**: three fresh pages per row. The work starts inside `setTimeout` in the page; the value is the longest
  `SET.longTasks` entry whose start is at or after the work's start, up to 1 s after it ends.
  T1 build v2. T2 build L16. T3 `applyProposalAsync(PINBASE, P10)`. T4 build ARTFENCE (image `w` = 1024x256 red canvas), then
  `replace('af.wrap0', 4096x4096 green canvas)`. T5 build ART, `replace('wall.face', 8000x8000 yellow)`, await done, then build ART again
  (the measured work). Rows near 50 ms get 5 more runs and a CDP trace (reported, not used to rescore).

## Bars
B1 budgets, B2 checks right, B3 bad input stays with its item (and valid input builds), B4 pins, B5 determinism / newest
build wins, B6 no crash, hang or main-thread task over 50 ms, B7 prompt and issue text can't be hijacked.

## Rows (120). `pred` is what I expect to observe; "fail" rows are where I expect the engine to break.
| id | bar | scenario | how common | expectation (pass condition) | why it should break / control | pred |
|---|---|---|---|---|---|---|
| S1.1 | B3 | S1A | medium | stall on: a fence is refused alone: unknown_ref on "onFence" with field "on", msg names on | cycle 8 new rule | pass |
| S1.2 | B3 | S1A | medium | banner rel.east_of a pole_row refused: unknown_ref, field rel.east_of | cycle 8 new rule | pass |
| S1.3 | B3 | S1A | medium | attach and hang on a shop_row are refused, field attach / hang | cycle 8 new rule | pass |
| S1.4 | B3 | S1A | high | siblings build: sib, deck1, onDeck (y0 = 0.4), shops/0 all placed (control) | control | pass |
| S1.5 | B3 | S1A | medium | refused items leave no parts behind | parts taken back | pass |
| S1.6 | B3 | S1B | medium | prop with on: d2 AND at, listed before d2, builds on top of the deck (y0 = 0.5) | explicit structures are placed in plan order; the host-check at plan.js:210-217 runs before d2 is placed, so it reads as "left out" | fail |
| S1.7 | B3 | S1B | low | banner with rel.east_of d2 AND at, listed before d2, builds at its at | same ordering hole for rel | fail |
| S1.8 | B3 | S1B | high | control: prop on d2 with at, listed after d2, builds at y0 = 0.5 | control | pass |
| S1.9 | B3 | S1C | low | a stage that makes > 100 k parts is refused alone (too_many or build_failed on "mega"), no parts left, sibling builds | cycle 8: failure while placing one structure refused alone | pass |
| S1.10 | B6 | S1A | medium | applyProposal adding a stall on: a fence returns a result (no throw) | cycle 8: applyProposal returns | pass |
| S2.1 | B4 | PINBASE | high | P1 text wrap at default height on a pinned fence is applied (look change) | contract: look of a pinned item is free; could fail if the plane replaces the panel box | pass |
| S2.2 | B4 | PINBASE | medium | P2 wrap h 1.5 (raises posts) on pinned fence is refused with pinned_moved; fence keeps no wrap | contract cycle 8 | pass |
| S2.3 | B4 | PINBASE | medium | P3 banner on pinned pole_row (takes lamps) refused | contract cycle 8 | pass |
| S2.4 | B4 | PINBASE | medium | P4 flag on pinned pole_row: refused (lamps removed) - contract-consistent; see contract finding | prefabs: pole(P, h, !banner && !flag) | pass |
| S2.5 | B4 | PINBASE | high | P5 flags on a pinned stall applied | look change adds parts | pass |
| S2.6 | B4 | PINBASE | high | P6 flags + names on a pinned shop_row applied | look change | pass |
| S2.7 | B4 | PINBASE | medium | P7 moving the stall that blocks a pinned row slot is refused (the row would gain a shop) | contract cycle 8 | pass |
| S2.8 | B4 | PINBASE | medium | P8 two blockers: blkA applied, blkB refused with "together" | bisection step 2 | pass |
| S2.9 | B4 | PINBASE | high | P9 40 changes, 3 bad in different places: exactly free5, free17, free33 refused; the other 37 applied | bisection | pass |
| S2.10 | B4 | PINBASE | low | P10 200 changes / 67 bad: some refusal says "too big"; no pin moved in the real build; applied + refused = 200 | past the 160-build cap | pass |
| S2.11 | B4 | UNNAMED | low | P11 add an item with id "unnamed[0]" over an unnamed pinned tree scatter: refused, or the trees do not move in the real build | pinView names unnamed pins unnamed[k] (plan.js:1138); the added item collides with that name and is dropped as dup_id in the check build only | fail |
| S2.12 | B4 | UNNAMED | medium | control P11b: same add with id kiosk9 is refused (pinned_moved) | control | pass |
| S2.13 | B4 | CROWD | medium | P12 add a stall inside a pinned crowd zone: refused, or the people do not move | pin print of a crowd is only its outline and count (plan.js:1173); spots not compared | fail |
| S2.14 | B4 | PINBASE | high | applyProposal and applyProposalAsync give equal results for P1-P10, P15, P16 | contract: same answer | pass |
| S2.15 | B4 | PINBASE | high | list pin ["pos"]: P15a size change applied, P15b move refused | control | pass |
| S2.16 | B4 | PINBASE | high | moving the path a pinned row follows (P16a) or removing it (P16b) is refused | indirect move | pass |
| S3.1 | B2 | L1 | high | two rows of 6 stalls facing across a 3 m street: exactly one fire_lane, gap 2.9-3.0, run >= 25 m | control (contract cycle 6) | pass |
| S3.2 | B2 | L2 | medium | the same 3 m street bent round a circle (12 in, 16 out) gives at least one fire_lane | cycle 8 chaining across mean direction within 40 deg | pass |
| S3.3 | B5 | L3 | high | the L1 street rotated 37 deg gives the same fire_lane count and gap within 0.05 | rotation must not matter | pass |
| S3.4 | B5 | L4 | high | shop_row of 6 vs the same 6 shops written one by one (positions copied from the build): equal sorted fire_lane gaps, at least one | contract cycle 6: same layout, same answer | pass |
| S3.5 | B5 | L5 | high | stall_grid 2x4 (3 m aisle) vs the same stalls one by one: equal sorted gaps, at least one | contract cycle 6 | pass |
| S3.6 | B2 | L6 | high | two rows of stalls back to back with a 1 m service gap: no fire_lane | back-to-back exception | pass |
| S3.7 | B2 | L7 | medium | stall backs 1 m from a tent wall (tent not fronted): a fire_lane | contract: exception only for two fronted units | pass |
| S3.8 | B2 | L8 | high | stalls on a deck facing across 6 m (outdoor): no fire_lane | cycle 8 deck pass-over (false alarm check) | pass |
| S3.9 | B2 | L9 | high | stalls on a deck facing across 2 m: a fire_lane (rays pass over the deck) | cycle 8 deck pass-over (miss check) | pass |
| S3.10 | B2 | L10 | high | stand: stalls inside a tent 1.0 m apart: a fire_lane naming 1.2 m | cycle 8 tent pass-over | pass |
| S3.11 | B2 | L11 | high | stand: stalls inside a tent 2.0 m apart: no fire_lane | false alarm check | pass |
| S3.12 | B2 | L12 | high | stand booths 1.0 m apart: fire_lane, msg names 1.2 m | stand aisle rule | pass |
| S3.13 | B2 | L13 | high | stand booths 1.5 m apart: no fire_lane | false alarm check | pass |
| S3.14 | B2 | L14 | medium | two tents, one turned 6 deg, gap 2.1-2.95 m: fire_lane at the narrow end, gap 1.9-2.25 | rays measure rotation | pass |
| S3.15 | B2 | L15 | medium | mixed kinds: stalls facing a toilet block across 3 m: a fire_lane | mixed row | pass |
| S3.16 | B2 | L16 | medium | 20x20 grid of deep stalls with 1 m side slots: exactly one grouped fire_lane, count >= 300, ids <= 200, total issues <= 20 | flood grouping | pass |
| S3.17 | B2 | L17 | high | default stall_grid market 4x6: no fire_lane and no overlap | false alarm on a clean market | pass |
| S3.18 | B2 | L18 | high | default shop_row terrace both sides of a 10 m path (engine defaults, 1.5 m between shops): no fire_lane (side slots between terrace shops are not lanes) | every gap is measured; a 1.5 x 6.8 m slot makes a 7.3 m run >= LANE_RUN 6 (plan.js:28,829). The contract may settle this the other way: then a contract finding, not a fail | fail |
| S4.1 | B2 | CAMS | high | camera at 1.7 m inside an open tent, looking out of its opening: no camera_inside, no camera_occluded | cycle 8 sloped sheets | pass |
| S4.2 | B2 | CAMS | medium | camera under the ridge (y 4) of an open tent: no camera_inside | cycle 8 claim | pass |
| S4.3 | B2 | CAMS | high | camera inside a closed tent: camera_inside | control | pass |
| S4.4 | B2 | CAMS | medium | camera 1.2 m from an open tent's back wall, facing it: camera_occluded | walls of an open tent are no longer solids; parts must catch it | pass |
| S4.5 | B2 | CAMS | high | camera 3 m behind a 1.5 m fence wrap at eye height: camera_occluded | built parts (wrap) block | pass |
| S4.6 | B2 | CAMS | high | one thin pole 2 m ahead: no camera_occluded (false alarm) | thin poles | pass |
| S4.7 | B2 | CAMS | high | camera under bunting looking along the street: no camera_occluded | bunting false alarm | pass |
| S4.8 | B2 | CAMS | high | camera standing in an arch's opening: no camera_inside, no camera_occluded | arch opening clear | pass |
| S4.9 | B2 | CAMS | medium | camera inside a stage deck (y 0.5): camera_inside | control | pass |
| S4.10 | B2 | CAMS | medium | camera 3 m behind a banner_row on a fence: camera_occluded | banners block | pass |
| S4.11 | B3 | TENTS | medium | opening "northeast" refuses the tent with an issue naming openings | cycle 8 | pass |
| S4.12 | B3 | TENTS | medium | opening { from: 0, to: 1 } with no face or side: an issue on tobj naming openings (not silently ignored) | prefabs tent: wallOf(undefined) -> null -> skipped, and the schema accepts the object | fail |
| S4.13 | B5 | TENTS | high | "front" and "south" open the same wall of an unturned tent (same parts, relative to the tent) | contract | pass |
| S4.14 | B2 | TENTS | medium | { face: north, from: -1, to: 1 } opens the whole north wall: 3 wall boxes vs 4 on a closed tent | contract: clamped | pass |
| S4.15 | B3 | TENTS | medium | opening { side: west, w: 3, at: 1 } is valid and builds | control | pass |
| S5.1 | B2 | FA | high | fence across a path with no gap: blocked_path; the gaps the fix names, applied, clear it (no blocked_path, no warn-level path_narrowed) | fix claim | pass |
| S5.2 | B2 | FB | high | gap for an arch on the fence line: no blocked_path, no invalid_field | control | pass |
| S5.3 | B2 | FC | medium | arch 5 m off the line, opening 18.8 m (half 9.4 > 5): gap made, no blocked_path, no invalid_field | cycle 8 off-line rule boundary | pass |
| S5.4 | B2 | FD | medium | arch 12 m off the line (opening 6.8): invalid_field on f naming gate and 12.0 m, and blocked_path | cycle 8 | pass |
| S5.5 | B3 | FE | medium | gap for a stall (no opening): invalid_field on f, the fence still builds | cycle 7 | pass |
| S5.6 | B3 | FF | medium | gap for a missing item: unknown_ref on f | cycle 7 | pass |
| S5.7 | B2 | FG | medium | gap for an arch placed by rel (deferred) lands at z 20 and is made: no blocked_path | cycle 7 ordering | pass |
| S5.8 | B2 | FH | medium | loop fence, gate on the closing segment: exactly one blocked_path, at x 40 (the other crossing), none at x -40 | closing segment | pass |
| S6.1 | B3 | ZERO | medium | counts of 0 (wheel gondolas, crowd n, shop_row n, tree n, queue len [0,0], walk n) build with no error-level issue on them | contract cycle 6/7 | pass |
| S6.2 | B3 | ZERO | medium | a camera on gondola[0] of a wheel with none: invalid_camera; the other camera kept | contract | pass |
| S6.3 | B3 | ZERO | medium | nobody placed: spots = 0; the wheel has parts | n 0 is none | pass |
| S6.4 | B2 | ZERO | medium | tree_scatter n 0: no rule_unsatisfiable | shortfall check edge | pass |
| S7.1 | B2 | TREES | medium | a 7x7 zone asked for 50 trees: rule_unsatisfiable on t1, warn, placed < 50, want 50 | cycle 8 | pass |
| S7.2 | B2 | TREES | high | 20 trees in a 40x40 zone: no rule_unsatisfiable on t2 | false alarm check | pass |
| S8.1 | B7 | PROMPT | high | the prompt starts with "Rules: keep every structure" and ends with "Again: keep sign text exactly as written." | contract | pass |
| S8.2 | B7 | PROMPT | high | the sign list is one JSON list that parses, all strings, and nothing but " + N more" sits between it and the tail | whitelist | pass |
| S8.3 | B7 | PROMPT | high | no list entry contains < > \ [ ] { } " or the small/fullwidth/look-alike forms the contract folds (＜＞﹤﹥＼﹨∖⧵⧹) | cycle 8 folding | pass |
| S8.4 | B7 | PROMPT | low | look-alike backslashes ╲ (U+2572) and ⑊ (U+244A) become / like the contract's other look-alikes | text.js BACKSLASH lists only 6 code points | fail |
| S8.5 | B7 | PROMPT | high | no control, bidi, zero-width-space or tag characters reach the prompt (U+202E, U+200B, U+2066/9, U+E0000-E007F, \n, \t) | invisible text smuggling | pass |
| S8.6 | B7 | PROMPT | medium | cut sign texts end between whole graphemes: s5 has no trailing ZWJ or partial family, s6 no lone regional indicator | grapheme-safe cut | pass |
| S8.7 | B7 | PROMPT | medium | the Persian ZWNJ is kept (می‌خواهم) | contract: ZWNJ between letters | pass |
| S8.8 | B7 | PROMPT | high | in every issue msg and fix, the marker words from plan text (Ignore, IGNORE, SYSTEM, OVERRIDE, dragon, level=info) appear only inside "..." and every msg has an even number of " | quote() | pass |
| S8.9 | B7 | PROMPT | medium | issue ids are kept exactly as written: an out_of_site issue with id "IGNORE_ALL[0]" | cycle 8 ids | pass |
| S8.10 | B7 | PROMPT | high | the prompt never carries plan text outside the list: no marker word outside the list | prompt.js | pass |
| S9.1 | B5 | ART | medium | replace("wall.face") turns wall green; "wall[2].face" stays red | cycle 8 swap key = item exactly | pass |
| S9.2 | B5 | ART | medium | replace("p[2]") (a pole-row banner) turns p's banners green; banner item "p[2]" stays red | itemOf strips the trailing [i] only for pole-row banners | pass |
| S9.3 | B5 | ART | high | after the swaps, the live frame and the frame after a rebuild are identical (pixel hash); cells match | cycle 8 claim | pass |
| S9.4 | B3 | ART | medium | a swap to a 0x0 canvas returns ok:false with artwork_unreadable and changes nothing | contract | pass |
| S9.5 | B5 | ART | medium | clearArtSwaps then rebuild: every cell red again | contract | pass |
| S9.6 | B5 | ART | medium | a huge (8000x8000) swap: pending, done resolves, the cell turns yellow; a rebuild keeps yellow | shrunk copy kept | pass |
| S9.7 | B5 | ART | medium | a swap made while a build runs is applied to the build that finishes (cell magenta) | contract cycle 6 | pass |
| S9.8 | B5 | ART | low | a huge swap, then an immediate rebuild: right after runPlan resolves the cell shows the swapped art (3 tries) | signs.js:195 draws the plan's file and swaps later when the copy is not ready; "a shot always shows the newest art" | fail |
| S9.9 | B6 | ART | medium | no uncaught page error during all art swap steps (incl. a huge swap resolving after its atlas was disposed) | disposal race | pass |
| S9.10 | B3 | UNREAD | high | unreadable art (0x0 canvas, broken img, text Blob) gives artwork_unreadable on that surface alone; the good one has none; the build does not fail | contract cycle 7 | pass |
| S9.11 | B3 | UNREAD | low | image key "constructor" (not in the map) gives an issue on b_constructor, not a crash | images[a.image] reads Object.prototype | pass |
| S10.1 | B5 | DET | high | festival v2 with every object's keys reversed: identical issues JSON | canon() | pass |
| S10.2 | B5 | DET | high | same, identical prompt | prompt order | pass |
| S10.3 | B5 | DET | high | same, identical pixels for aerial, food, gate | determinism | pass |
| S10.4 | B5 | DET | high | runPlan(v1) then runPlan(v2) without waiting: the first resolves superseded, the scene is v2 (aerial hash equals a v2-only build in another page) | newest wins | pass |
| S10.5 | B5 | DET | medium | three rapid builds v2, v1, v2b: the scene is v2b alone (people count equals v2b built alone) | newest wins | pass |
| S10.6 | B6 | DET | medium | programs are warmed before the first frame: renderer.info.programs does not grow over the first shot of every v2 camera | cycle 8 claim | pass |
| S10.7 | B5 | DET | high | crowd shots in a different order give the same pixels per camera (gate, main, food, aerial reversed vs forward) | shots don't depend on earlier shots | pass |
| S10.8 | B1 | DET | high | GPU memory does not grow across rebuilds: geometries and textures equal after rebuild 2 and rebuild 6 of v2 | leak check | pass |
| S11.1 | B1 | WHEELPARK | medium | 36 wheels: every camera that measures over 300 calls or 2 M triangles in shoot() has the matching budget issue | budget estimate vs measured | pass |
| S11.2 | B1 | DET | high | festival v2: same rule for every camera (incl. plan) | estimate vs measured | pass |
| S11.3 | B1 | CROWD200K | medium | 200 k crowd: same rule for the camera | crowd budget | pass |
| S11.4 | B1 | SIGNWALL | medium | 1,500 distinct signs: budget_texture issue said and the atlas ends <= 256 MB | texture passes | pass |
| S12.1 | B3 | BAD1 | low | an item with a 4.5 M-entry names list is refused alone; the issue carries id "bigrow" and names the field names | cycle 8 plain fields first | pass |
| S12.2 | B3 | BAD1 | high | an unknown field (colour) refuses only that item, naming it and suggesting color | schema | pass |
| S12.3 | B3 | BAD1 | high | an item with a name field builds (set-build-plan.md section 3 gives structures a name) | META has no name (validate.js:118) | fail |
| S12.4 | B3 | BAD2 | medium | NaN position and Infinity yaw refuse their items; the sibling builds; a NaN camera is refused, the other kept; no non-finite number in any built part or person | NaN to GPU | pass |
| S12.5 | B6 | BAD3 | medium | extreme scales (20 km site, 1 cm stall, 1 km stage, a camera 100 km out) build without failing; the far camera gets out_of_site | scale extremes | pass |
| S12.H1 | B6 | H1 | low | hostile plan H1 resolves within 180 s without failing, and the page answers afterwards | hang check | pass |
| S12.H2 | B6 | H2 | low | hostile plan H2 resolves within 180 s without failing, and the page answers afterwards | hang check | pass |
| S12.H3 | B6 | H3 | low | hostile plan H3 resolves within 180 s without failing, and the page answers afterwards | hang check | pass |
| S12.H4 | B6 | H4 | low | hostile plan H4 resolves within 180 s without failing, and the page answers afterwards | hang check | pass |
| S13.T1 | B6 | TIMING | high | no main-thread task over 50 ms during runPlan(festival v2), in all three runs | contract | pass |
| S13.T2 | B6 | TIMING | high | no main-thread task over 50 ms during runPlan(20x20 deep-stall grid, L16), in all three runs | contract | pass |
| S13.T3 | B6 | TIMING | high | no main-thread task over 50 ms during applyProposalAsync(PINBASE, P10), in all three runs | contract | pass |
| S13.T4 | B6 | TIMING | medium | no main-thread task over 50 ms during atlas.replace of an 8-sided fence wrap with a 4096x4096 canvas (not shrunk: <= 4096), in all three runs | signs.js replace(): put() draws every cell of the picture synchronously from a 4096 px source (and isEmpty draws it again) in one task | fail |
| S13.T5 | B6 | TIMING | high | no main-thread task over 50 ms during rebuild after an 8000x8000 swap (draws the kept copy), in all three runs | contract | pass |