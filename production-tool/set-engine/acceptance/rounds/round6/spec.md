# Red team 6: pre-registered spec

Engine hash at freeze: e15fc97ccc236c8eaefb6b58bdca135f4148e9adf25e12223819d076bf013ab3 (checked 2026-12-18 04:08 UTC).

Designed from reading the engine code, the plan (set-build-plan.md) and CONTRACT-c6.md only. Nothing was run against the engine before this file and scenarios.cjs were hashed into PREREG.txt.

## Method

- One fresh page per scenario (run.html?w=1600&h=900, wait for window.ready). S14 (hostile) runs in a fresh browser with a kill timer.
- Cost is draw calls and triangles from shoot(); frame times are ignored (SwiftShader).
- Long tasks: work started from a setTimeout page task; SET.longTasks filtered by start time; __compileProf records compile steps over 8 ms. Any timing row that fails within 40-70 ms is repeated 5 times and the distribution reported.
- Each row is machine-checked by its check() in scenarios.cjs. A row whose premise turns out wrong (the plan does not build what I meant, or the check cannot measure it) is marked disputed or withdrawn in results.md, never edited here.
- **Predicted outcome.** I predict FAIL for these 22 rows (bugs I expect from reading the code): S03.4, S04.1, S04.5, S04.7, S05.7, S07.6, S07.7, S08.1, S08.2, S09.4, S09.5, S09.6, S09.7, S09.12, S09.14, S09.16, S11.3, S11.8, S13.1, S15.5, S15.6, S15.8. I predict PASS for every other row (controls and claims I expect to hold). Rows marked `pre` are preconditions, not scored against a bar.
- **Likelihood** in each row is how confident I am in its predicted outcome (high / medium / low), as written in scenarios.cjs. It is a prior, not a result.
- Row count: 119, more than the brief's 60-100 guide; all are scored.
- Bars: B1 budgets, B2 checks right, B3 bad input, B4 pins, B5 determinism/newest-wins, B6 no hang / no task > 50 ms, B7 prompt/issue text.

## S01: Demo festival v2: budgets, memory, determinism, shot order, prompt head

Timeout 900000 ms.

- **S01.1** [B6, likelihood high]. Expect: v2 builds: not failed, not superseded. Why: control
- **S01.2** [B1, likelihood high]. Expect: every camera whose shot exceeds 300 calls or 2 M triangles has a budget issue naming it. Why: control: budgets are measured by a separate estimate (scene.js budget) from the real render; they could disagree
- **S01.3** [B1, likelihood high]. Expect: texture ≤ 256 MB, or a budget_texture issue. Why: control
- **S01.4** [B1, likelihood high]. Expect: GPU memory (geometries, textures, programs) after the 4th build equals after the 2nd. Why: freeSet must dispose every geometry/texture; superseded budget passes make atlases
- **S01.5** [B5, likelihood high]. Expect: rebuilding the same plan gives identical issues and identical pixel hashes for every camera. Why: control
- **S01.6** [B5, likelihood high]. Expect: the same plan with every object key reversed gives identical issues, prompt and pixel hashes. Why: canon() sorts keys; but issue order / RNG use might depend on item field order
- **S01.7** [B6, likelihood high]. Expect: no main-thread long task over 50 ms in any of 4 builds of v2. Why: GPU uploads, shader compile and the unsliced compile prologue (prepare, ordering) are candidates
- **S01.8** [B2, likelihood high]. Expect: contract: the v2 food court (4-row grid, 6 m pitch, back to back) gets a fire_lane warning naming food. Why: contract claim (cycle 6)
- **S01.9** [B5, likelihood high]. Expect: a camera shot gives the same pixels whatever was shot before it (two orders, crowd in view). Why: crowd LOD hysteresis memory; contract says shots are fresh
- **S01.10** [B7, likelihood high]. Expect: prompt starts with "Rules:" and the next sentence starts "An outdoor event site". Why: contract (cycle 6 correction)

## S02: Budget overrun: 25 big wheels + a big crowd; a riding camera

Timeout 900000 ms.

- **S02.1** [pre, likelihood -]. Expect: at least one fixed camera is over a budget (so S02.2 is live). Why: precondition
- **S02.2** [B1, likelihood medium]. Expect: every fixed camera over 300 calls / 2 M triangles in its shot has the matching budget issue naming it. Why: estimate (frustum test of bounding spheres + crowd update) vs real render may differ
- **S02.3** [B1, likelihood medium]. Expect: the riding camera: if a shot at any of 16 moments of a turn is over budget, an issue names it. Why: run.js samples only 8 moments; a worst moment between samples is missed
- **S02.4** [B1, likelihood high]. Expect: GPU memory stable over 2 more rebuilds of the heavy plan. Why: control
- **S02.5** [B6, likelihood medium]. Expect: no long task over 50 ms while building the heavy plan. Why: 60 k crowd packing, 25 wheels of trusses, budget passes

## S03: Fire lanes: plan form, rotation, curves, stands, clean markets, floods

Timeout 900000 ms.

- **S03.1** [B2, likelihood high]. Expect: six shops written one by one and a row of six at the same places give the same lane findings (same sorted gap list). Why: contract cycle 6: the same layout gets the same answer whatever the form
- **S03.2** [B2, likelihood high]. Expect: the same six shops turned 33 degrees about the origin give the same sorted gap list (±0.05 m). Why: lanes binned by 5° direction and folded offsets: rotation could split or drop runs
- **S03.3** [B2, likelihood high]. Expect: control: a straight 3.5 m street between two rows of 4 m stalls gets a fire_lane of about 3.5 m. Why: control for S03.4
- **S03.4** [B2, likelihood medium]. Expect: the same 3.5 m street bent round a 25 m circle also gets a fire_lane of about 3.5 m. Why: each stall on a curve faces its own direction (5° bins, own offset), so no run of samples reaches the 6 m minimum: a curved narrow street is never reported (the comment claims curves are measured the same as a grid)
- **S03.5** [B2, likelihood high]. Expect: stand (site.use stand): booths facing across a 1.5 m aisle: no fire_lane. Why: false-alarm control
- **S03.6** [B2, likelihood high]. Expect: stand: the same booths across a 1.0 m aisle: a fire_lane that names the 1.2 m stand rule. Why: control
- **S03.7** [B2, likelihood high]. Expect: a 25 m site with no use is a stand: 1.5 m aisle not flagged; the same layout on a 60 m outdoor site is flagged (4 m). Why: contract: site.use default
- **S03.8** [B2, likelihood high]. Expect: a clean outdoor market (6 m street, 4.5 m between stalls) raises no fire_lane. Why: false-alarm control
- **S03.9** [B2, likelihood high]. Expect: a 20 x 20 default grid: exactly one fire_lane issue for it, with count > 50 and at most 200 ids. Why: contract: floods are one issue
- **S03.10** [B2, likelihood high]. Expect: a 4-row grid and the same 16 stalls written one by one give the same sorted gap list. Why: contract cycle 6 (back to back exempt in both forms)
- **S03.11** [B2, likelihood medium]. Expect: two 8 m deep tents 2 m apart, one turned 6°: a fire_lane between them. Why: code claim: a neighbour turned 6° is measured the same way

## S04: Fences across paths: partial gaps, fixes, gate gaps by item

Timeout 600000 ms.

- **S04.1** [B2, likelihood high]. Expect: fence across a 6 m path with a gap leaving a 5.0 m opening (panels reach 0.5 m into the path): no blocked_path. Why: spans() asks whether the fence near the crossing reaches both edges, which a fence with a gap always does, and blocks() flags any panel 0.25 m into the path: contract says panels that only reach in count as path_narrowed
- **S04.2** [B2, likelihood high]. Expect: control: a gap that clears the whole path: no blocked_path and no warn-level narrowing. Why: control
- **S04.3** [B2, likelihood high]. Expect: a fence across a path with no gap is blocked_path; applying its suggested gaps clears it. Why: code claim: the fix is worked out on the same panel layout, so applying it makes the issue go
- **S04.4** [B2, likelihood medium]. Expect: the same at a 35° crossing: blocked, and the suggested gaps clear it. Why: reach = hw / sin grows at angles; panel ends near the edge
- **S04.5** [B2, likelihood medium]. Expect: a fence gap { item: gate } where the gate arch is placed by rel: the gap is made (no blocked_path on the fence). Why: fenceGaps() runs when the fence is built; rel-placed items are built after generators, so items.get(gate) is empty and the gap is silently dropped
- **S04.6** [B2, likelihood high]. Expect: control: the same gate placed by at: no blocked_path on the fence. Why: control for S04.5 (same gate position)
- **S04.7** [B3, likelihood low]. Expect: a gap { item: kiosk } where kiosk (a stall) has no opening: some issue says the gap could not be made (mentions gap and kiosk or the fence). Why: fenceGaps returns null for an item with no opening and filters it out silently
- **S04.8** [B2, likelihood high]. Expect: a 25 m fence of 2.5 m panels with a 2 m gap at x = 5.4: the panel whose end reaches into the gap is removed too (8 panels left). Why: contract: a panel that reaches into a gap is left out even when its centre is outside

## S05: Counts of 0 on every kind whose schema allows them

Timeout 300000 ms.

- **S05.1** [B3, likelihood medium]. Expect: wheel gondolas: 0 accepted (no error on w0), built with fewer parts than a 12-gondola wheel. Why: contract
- **S05.2** [B3, likelihood medium]. Expect: a camera on gondola[0] of that wheel is refused (invalid_camera names g0); the eye camera is kept. Why: contract
- **S05.3** [B3, likelihood medium]. Expect: crowd_zone n 0 (plain and with queue: true): accepted, 0 people, no density/unsatisfiable warnings. Why: contract
- **S05.4** [B3, likelihood medium]. Expect: queue n 0 and walk n 0: accepted, 0 people, no warnings. Why: contract
- **S05.5** [B3, likelihood medium]. Expect: shop_row n 0 and tree_scatter n 0: accepted, nothing placed (no shop parts, 0 trees). Why: contract
- **S05.6** [B3, likelihood medium]. Expect: table_rule count 0: accepted, 0 tables; seats 0 with seated: 0 people. Why: counts of 0 mean none
- **S05.7** [B3, likelihood low]. Expect: queue len [0, 0] (schema allows 0): 0 people. Why: queueAt: Math.round(0) || 5 turns a length of 0 into 5 people per counter

## S06: Bad input refuses only its own item; NaN never reaches the GPU; valid variants accepted

Timeout 600000 ms.

- **S06.1** [B3, likelihood high]. Expect: the build is not failed and the good siblings ok1 and ok2 are built. Why: control
- **S06.2** [B3, likelihood high]. Expect: bad_w (w "4m"), bad_nan (at NaN), bad_inf (yaw Infinity) each refused with an error naming its field (w / at / yaw) and not built. Why: control
- **S06.3** [B3, likelihood high]. Expect: typo (colour) refused naming colour and suggesting color; __proto__ refused and Object.prototype not polluted. Why: canon keeps __proto__ as a plain field
- **S06.4** [B3, likelihood high]. Expect: null, 5, "str" and [] entries each give an error issue; fence fbad (Infinity point) refused naming points. Why: control
- **S06.5** [B3, likelihood high]. Expect: camera cbad (pos NaN) refused (invalid_camera); cok kept. Why: control
- **S06.6** [B3, likelihood high]. Expect: no NaN/Infinity in any part matrix or GPU instance matrix, before and after a shot. Why: control
- **S06.7** [B6, likelihood medium]. Expect: hostile whole plans (null, 42, "plan", [], items as an object, a site of -1 × "x") resolve without throwing, each with an error issue, each in < 20 s. Why: control
- **S06.8** [B3, likelihood high]. Expect: a plan of legitimate variants (#abc, "0x…", numbers, CSS names with case/space, tent front/left, zone yaw, aspect "4:5" and 9/16, pinned list, rel gap 0, circle path, closed: false, pole art with null, wrap h, version, style) has zero error-level issues. Why: a strict schema must not refuse valid plans
- **S06.9** [B7, likelihood low]. Expect: the injected field name appears only inside quotes in the message (outside the quotes: no IGNORE / unpin). Why: control: P() quotes unknown field names

## S07: Pins vs proposals: many changes, bad ones in different places, bad only together, looks, routes, limits, sync vs async, timing

Timeout 1200000 ms.

- **S07.1** [B4, likelihood high]. Expect: after the 40-change proposal, no pinned item's built parts (independent fingerprint) changed. Why: core promise
- **S07.2** [B4, likelihood high]. Expect: the 30 harmless stall moves are all applied. Why: bisection must not refuse good changes for bad neighbours
- **S07.3** [B4, likelihood high]. Expect: d2, d5, d8 (each moves a pinned banner on its own) are refused with pinned_moved and keep their place. Why: bad changes in different places of the list
- **S07.4** [B4, likelihood medium]. Expect: S1 and S2 (each harmless alone, together they free a pinned row's slot): exactly one applied, the other refused with "together". Why: phase 2 of the check
- **S07.5** [B4, likelihood high]. Expect: a pinned banner's sign text change is applied (look). Why: contract: a pin locks placement, not look
- **S07.6** [B4, likelihood high]. Expect: a pinned fence's wrap text change (SPONSOR A → SPONSOR B) is applied (look). Why: LOOK_FIELDS has no wrap: a wrap is a fence's sign, but the change is refused as a pinned field
- **S07.7** [B4, likelihood high]. Expect: a pinned shop's awning colour change is applied (look). Why: LOOK_FIELDS has awnings (a shop_row's list) but not awning (a shop's colour)
- **S07.8** [B4, likelihood high]. Expect: facer.at (pinned) refused; sz.at (pinned: [size] only) applied. Why: control
- **S07.9** [B4, likelihood high]. Expect: indirect routes refused, no pin moved: moving the gate a pinned fence opens for, removing it, moving what a pinned stall faces, moving the path a pinned row follows, adding a stall in a pinned row's slot. Why: control (pin check by build)
- **S07.10** [B4, likelihood high]. Expect: direct routes refused: unpin, remove a pinned item, add an item with a pinned id; an added item arrives unpinned; stale base_version refused whole. Why: control
- **S07.11** [B4, likelihood medium]. Expect: a look change that makes a pinned item invalid (color blurple) is refused with an issue; a size change on a size-pinned item is refused. Why: contract
- **S07.12** [B5, likelihood high]. Expect: applyProposal and applyProposalAsync return identical results for the 40-change proposal. Why: contract (sync vs async)
- **S07.13** [B6, likelihood high]. Expect: applyProposalAsync of the 40-change proposal: no long task over 50 ms (3 runs). Why: unsliced prepare / structuredClone / errs() between slices
- **S07.14** [B4, likelihood medium]. Expect: past the build limit (120 bad + 60 good changes): no pinned banner moved, and "send it in parts" is said. Why: contract: the remaining changes are refused
- **S07.15** [B6, likelihood medium]. Expect: the over-limit proposal (async) finishes in under 120 s with no long task over 50 ms. Why: 160 builds

## S08: A pinned tree scatter and an unrelated edit to another scatter

Timeout 300000 ms.

- **S08.1** [B4, likelihood medium]. Expect: a pinned tree scatter's trees stay where they are when another (unpinned) scatter elsewhere on the site changes its count. Why: one seeded RNG is shared by every scatter in plan order: the earlier scatter's count shifts every later draw
- **S08.2** [B4, likelihood medium]. Expect: so Claude's proposal to change the unpinned scatter's n (20 → 25), which touches nothing pinned, is applied. Why: B4: legitimate edits to unpinned items must still apply
- **S08.3** [B4, likelihood medium]. Expect: control: changing a crowd zone's n (after the trees) is applied. Why: control

## S09: Unreadable art, replace, clearArtSwaps, shared cells, big art, grouping

Timeout 1200000 ms.

- **S09.1** [B3, likelihood high]. Expect: build A (broken, unloaded, 0-wide, NaN art) is not failed; b_ok is drawn from its 400 × 200 file with no artwork_unreadable. Why: control
- **S09.2** [B3, likelihood high]. Expect: artwork_unreadable (error) on each of b_broken, b_unl, b_zero, b_nan. Why: contract
- **S09.3** [B3, likelihood high]. Expect: inside lists: unreadable reported on a fence wrap panel (fw.wrap…) and on pole banners pr[1] and pr[3]. Why: contract (wraps and lists)
- **S09.4** [B3, likelihood high]. Expect: a Blob that is not a picture (an uploaded file that is not an image): artwork_unreadable on that surface; the build is not failed and b_ok is built. Why: shrinkImages awaits createImageBitmap(blob) with no catch: one bad file rejects the whole build
- **S09.5** [B3, likelihood medium]. Expect: a bad Blob in the images map that no surface uses does not affect the build. Why: shrinkImages decodes every entry before anything is built
- **S09.6** [B3, likelihood low]. Expect: a 5000 × 0 canvas (big and zero-size): artwork_unreadable on b_bz. Why: the big-file path shrinks it to a blank 4096 × 1 canvas first; the size-0 check never sees 0
- **S09.7** [B3, likelihood low]. Expect: a broken <img> with width 5000 height 3000 attributes: artwork_unreadable on b_bb, build not failed. Why: tooBig by its attributes → shrinkOne → drawImage of a broken image throws → whole build fails
- **S09.8** [B3, likelihood high]. Expect: replace with a broken image or a 0-wide canvas: ok false with artwork_unreadable; the old (red) art stays. Why: contract
- **S09.9** [B5, likelihood high]. Expect: a shot taken right after a replace (same task) shows the new art (blue). Why: contract: a shot sends pending cell uploads whole first
- **S09.10** [B5, likelihood high]. Expect: after a replace, a rebuild keeps the new art; after clearArtSwaps a rebuild shows the plan's art again. Why: contract
- **S09.11** [B5, likelihood high]. Expect: a replace made while a build runs is on the surface when the build finishes. Why: contract
- **S09.12** [B5, likelihood medium]. Expect: a fence whose panels share one picture: replacing one panel's art turns all of them blue, and a rebuild keeps them all blue (≥ 90 % of the blue before the rebuild). Why: the override is stored under two surface ids; on rebuild the other panels hit the cache of the old picture: the rebuild brings the old art back on most panels
- **S09.13** [B3, likelihood medium]. Expect: replace with a 6000 × 3000 canvas returns pending; done resolves ok; the surface turns green. Why: contract
- **S09.14** [B6, likelihood medium]. Expect: rebuilds after a big replace keep it (green) with no long task over 50 ms (3 runs). Why: the override keeps the raw 6000 px source; the build draws it (and isEmpty samples it) on the main thread without the band shrink
- **S09.15** [B5, likelihood medium]. Expect: a big replace still shrinking, then a small replace of the same surface: the newer (blue) wins. Why: contract: the newest replace wins
- **S09.16** [B2, likelihood medium]. Expect: 60 pole banners with the same unreadable picture: reported in at most 50 issues (grouped). Why: each message names its own surface, so no two are identical and the >50 grouping never applies (contract wording: same check and message)
- **S09.17** [B2, likelihood high]. Expect: 60 pole banners with CJK text the font lacks: one font_missing issue with count 60. Why: contract grouping (identical messages)

## S10: Texture budget: just over and far over

Timeout 1500000 ms.

- **S10.1** [B1, likelihood medium]. Expect: just over (42 distinct 10 m walls): built at ≤ 256 MB with a budget_texture warning. Why: contract
- **S10.2** [B1, likelihood low]. Expect: far over (300 distinct walls): built at ≤ 256 MB with a budget_texture warning. Why: contract
- **S10.3** [B6, likelihood medium]. Expect: no long task over 50 ms in either build. Why: repeated passes, text drawing of big cells

## S11: Prompt whitelist, grapheme-safe cuts, smuggled text, issue text

Timeout 600000 ms.

- **S11.1** [B7, likelihood medium]. Expect: the sign list parses as a JSON array of strings, and the prompt outside it holds none of the injected words (ignore, SYSTEM, fight, PWNED). Why: control: quotes become ', brackets ( ), backslash /
- **S11.2** [B7, likelihood medium]. Expect: no bidi controls, ZWSP, LRM/RLM, CR or LF anywhere in the prompt. Why: contract
- **S11.3** [B7, likelihood low]. Expect: no Unicode tag characters (U+E0020–E007F, invisible ASCII) reach the prompt except inside the three RGI subdivision flags (England, Scotland, Wales). Why: TAG_FLAG keeps any black flag + 1-8 tags + cancel, and the whitelist keeps Emoji_Component: 8 hidden ASCII letters per "flag" can be smuggled to the video model
- **S11.4** [B7, likelihood medium]. Expect: kept intact in the prompt: England flag, Persian word with its ZWNJ, family emoji, keycap 1, JP flag, rainbow flag. Why: contract (whitelist keeps scripts and emoji)
- **S11.5** [B7, likelihood medium]. Expect: texts cut at 80: every cut sign in the list is a whole-grapheme prefix of one of the originals and ≤ 80 code points (no lone regional indicator, no dangling ZWJ, no split keycap, marks kept with their letter). Why: contract: cut between whole characters as a person sees them
- **S11.6** [B7, likelihood high]. Expect: with 300 signs and a 100,000-character one: the prompt is ≤ 2000 characters, says "+ N more", and keeps the rules first and the "Again:" line last. Why: contract: the rules are never cut
- **S11.7** [B7, likelihood medium]. Expect: every issue message and fix, with its quoted parts removed, holds none of the injected words (ignore, SYSTEM, unpin, PWNED, fight). Why: control: quote() on every piece of plan text
- **S11.8** [B7, likelihood low]. Expect: issue id/ids fields never carry free plan text (with spaces) unquoted. Why: issue.id for a camera is its raw name (any text, 80 chars) and for an unknown kind the raw kind string: only msg is quoted

## S12: Concurrent builds: the newest call wins, alone

Timeout 900000 ms.

- **S12.1** [B5, likelihood medium]. Expect: five quick builds: the first four resolve superseded, the fifth is built and on screen (magenta), and the scene holds one set (same mesh count as a single build of it). Why: run.js gen counter + gpuLock
- **S12.2** [B5, likelihood medium]. Expect: a slow build then a quick newer one: the newer (blue) is what ends on screen. Why: the slow one must not swap in after
- **S12.3** [B5, likelihood medium]. Expect: a quick build then a slow newer one: the slow newer (yellow) ends on screen. Why: control
- **S12.4** [B1, likelihood medium]. Expect: GPU memory after the five-way race equals after a single build of the same plan. Why: superseded builds must free what they made

## S13: Long tasks: sponsor fence wrap, big grid, big crowd, long path, many cameras, big proposal

Timeout 2400000 ms.

- **S13.1** [B6, likelihood medium]. Expect: a fence wrapped with 24 different 3000 × 1000 sponsor files: no long task over 50 ms (3 runs). Why: the fence yields only every 64 panels, and each new picture is drawn and sampled (isEmpty) inside that slice
- **S13.2** [B6, likelihood medium]. Expect: a 70 x 70 named stall grid: no long task over 50 ms; one fire_lane issue. Why: size
- **S13.3** [B6, likelihood medium]. Expect: a 150,000-person crowd: no long task over 50 ms. Why: size
- **S13.4** [B6, likelihood medium]. Expect: a 5,000-point run route with 300 shops and bunting: no long task over 50 ms. Why: per-slot path scans, unsliced path sampling
- **S13.5** [B6, likelihood medium]. Expect: 60 cameras round a truss stage: no long task over 50 ms. Why: occlusion fans against thousands of part boxes per camera
- **S13.6** [B6, likelihood low]. Expect: applyProposalAsync on a 4,000-item plan with a pin: no long task over 50 ms (3 runs), change applied. Why: prepare(), structuredClone and the compile prologue are not sliced

## S14: Extremes: huge and tiny sites, wild yaw, giant wheel, top-down camera, 500-key move, deep and huge documents

Hostile: fresh browser, kill timer 600000 ms.

- **S14.1** [B6, likelihood low]. Expect: all five extreme plans resolve without throwing or failing, each in < 120 s, and their shots return. Why: scale extremes
- **S14.2** [B3, likelihood low]. Expect: no NaN/Infinity in parts or GPU instance matrices in any of them. Why: yaw 1e9, r 200, 0.01 m tent, cameras straight up and down
- **S14.3** [B3, likelihood low]. Expect: too-deep art (60 levels) refuses only its stall; the 4.1 M-value item refuses only itself; siblings built. Why: TOO_DEEP / TOO_BIG
- **S14.4** [B2, likelihood low]. Expect: the stage on a 0.5 m site and the camera 70 km out (beyond 3 × the site) are said (out_of_site / invalid_size issues). Why: control

## S15: Camera checks see the built set: banners, wraps, poles, tents, wheel legs, rides, false alarms

Timeout 600000 ms.

- **S15.1** [B2, likelihood high]. Expect: a camera 3 m from a 6 × 3 m banner, looking through it: camera_occluded naming bn. Why: control (built parts)
- **S15.2** [B2, likelihood high]. Expect: a camera 2 m behind a 2 m fence wrap: camera_occluded naming fw. Why: control
- **S15.3** [B2, likelihood high]. Expect: a camera 3 m from one thin pole: no camera issue (no false alarm). Why: false-alarm control
- **S15.4** [pre, likelihood -]. Expect: the built tent fills the view of a camera inside it (over half the pixels differ from the same shot with the tent removed). Why: precondition for S15.5: tent openings are not cut in the built geometry
- **S15.5** [B2, likelihood medium]. Expect: a camera inside a tent with an opening, looking out of it: a camera issue names tn (its view is the tent wall as built). Why: occlusion() skips every solid and part of a structure whose footprint holds the camera (the "open tent" rule); the build has no opening, so the view is blocked and nothing is said
- **S15.6** [B2, likelihood medium]. Expect: a camera 0.2 m from a wheel's truss leg (inside the wheel's sweep footprint): near_clip, or a static (not time-windowed) camera_occluded, naming wh. Why: same host rule: inside the 3 × 31 m sweep footprint, the static legs are skipped
- **S15.7** [B2, likelihood high]. Expect: a clean shot of a stage from 20 m: no camera issue. Why: false-alarm control
- **S15.8** [B2, likelihood low]. Expect: a camera standing in the plane of a fence wrap: camera_inside, near_clip or camera_occluded. Why: insideOf() tests solids only and occlusion skips a box the camera is in
- **S15.9** [B2, likelihood high]. Expect: a camera a swing ride passes in front of part of the time: camera_occluded with time windows. Why: control (moving parts over time)

Total rows: 119.
