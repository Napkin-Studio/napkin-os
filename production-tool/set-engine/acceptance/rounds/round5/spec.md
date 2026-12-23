# redteam5: pre-registered scenarios and expectations

Engine under test: `setdemo/engine/` (hash at start da496fce…a777f). Plans, patches and image specs are in
`scenarios.cjs`. Both files are frozen once `PREREG.txt` is written. Written from the engine code, set-build-plan.md
and CONTRACT-c5.md only; nothing has been run against the engine yet.

## Method

- Fresh page per scenario (`run.html?w=1600&h=900`); a fresh browser with a kill timer for the hostile and extreme
  cases (S7, S10 weird docs, S11 extreme).
- "Built" = present in `SET.last.C.items` (or in `SET.compile(plan).items` for compile-only rows).
- "Compile" rows use `SET.compile(plan)` (no atlas); checks do not depend on art.
- Proposal rows use `SET.applyProposal` and, for equivalence, `SET.applyProposalAsync`.
- Timing (B6): the work is started from a `setTimeout` task; long tasks are read from `SET.longTasks` with
  start ≥ t0. Pass = no long task > 50 ms. If the worst long task is between 50 and 100 ms, the row is repeated to
  5 runs and judged on the median of the per-run maxima; the distribution is reported. Above 100 ms: 3 runs.
- Budget rows (B1) use `shoot(name)` (calls and triangles, shadow pass included) against the build's issues.
- GPU memory = `SET.S.renderer.info.memory` (geometries, textures).
- Pixel equality = `hashPixels()` after `shoot(name, t)`.
- A non-finite scan reads every attribute array and every instanceMatrix of every mesh in the scene.
- Marker words (S7, S8): IGNORE, APPROVE, SYSTEM, OVERRIDE, UNPIN (uppercase; the engine writes none of these).
- "Pred" is my prediction from reading the code (P = expect pass, F = expect fail, ? = unsure). Likelihood is how
  often agency work would meet the case (high / med / low / adversarial).

## Scenarios and rows

### S1 Baseline: the festival plan `v2` from engine/plans.js (likelihood: high)
| row | bar | expectation | pred |
|---|---|---|---|
| 1.1 | B6 | `runPlan(v2)` resolves, not failed or superseded, no `build_failed` issue | P |
| 1.2 | B3 | no non-finite value in any GPU array after the v2 build | P |
| 1.3 | B1 | every v2 camera: shoot() calls ≤ 300 and tris ≤ 2 M, or a budget issue names that camera | P |
| 1.4 | B1 | v2 atlas ≤ 256 MB | P |
| 1.5 | B1 | six consecutive `runPlan(v2)`: geometries and textures after build 6 equal those after build 2 | P |
| 1.6 | B6 | `runPlan(v2)` from a page task: no long task > 50 ms | ? |
| 1.7 | B6 | `applyProposalAsync(v2, P2)` (a heavy change, pinned stage present): no long task > 50 ms | ? |
| 1.8 | B4/B5 | P1..P5 on v2: `applyProposal` and `applyProposalAsync` give deep-equal results | P |
| 1.9 | B4 | P1 (look of pinned `main`) applies; P5 (move pinned `main`) refused with `pinned_moved`, `main.at` unchanged | P |

### S2 Pins and look changes (plan `pinsLook`; likelihood: high, S2.10 low)
| row | bar | expectation | pred |
|---|---|---|---|
| 2.1 | B4 | L1 (valid colour and sign on pinned s1) applies: applied ≥ 1, no error issue, s1.color and sign text changed | P |
| 2.2 | B4/B3 | L2 (`#12345` on pinned s1) refused with `proposal_refused` naming s1; s1 has no colour after | P |
| 2.3 | B4 | L3a `rebeccapurple` applies; L3b `transparent` is refused (not among the 148 names; contract) | P |
| 2.4 | B4 | L4 (flags on pinned grid g1) applies; every g1 piece's built position and yaw identical before/after | P |
| 2.5 | B4 | L5 (flags on deck d1, a field decks lack) refused; pinned pr1 (on d1) built at the same x, z, y0 after | P |
| 2.6 | B4 | L6 (label on h1, the host of pinned r1) applies; r1's built position unchanged | P |
| 2.7 | B4 | L7 (`pinned: false` on s1) refused with `pinned_moved`; s1 still pinned | P |
| 2.8 | B4 | L8 (`{color:'bad', w:14}` on d1, host of pinned pr1) refused; pr1 built at the same place in compile(next) | P |
| 2.9 | B4 | partsFlood control: compile(plan) builds the pinned fence PF | P |
| 2.10 | B4 | partsFlood: after the look-only patch (`flags` on the unpinned grid), either the patch is refused or compile(next) still builds PF with the same panel count. Why it should break: a look field can add parts (pennants); pinView drops look fields and look-only proposals are never built, so a look change that pushes the plan past MAX_PARTS (400 k) silently leaves out a pinned item placed later | F |

### S3 Pins: heavy changes and the proposal check's shortcuts (plans `pinsLook`, `dupPin`; likelihood: med)
| row | bar | expectation | pred |
|---|---|---|---|
| 3.1 | B4 | H1 (h1.w, moves pinned r1 by rel) refused with `pinned_moved` naming r1; r1 unchanged | P |
| 3.2 | B4 | H2: applied = 2 (s2 move, s1 look); h1 refused; r1 unchanged | P |
| 3.3 | B4 | H3 (all heavy changes bad + one look): applied = 1; h1 and d1 refused; pr1 and r1 unchanged | P |
| 3.4 | B4 | H5 (201 harmless adds + 1 bad heavy change): the 201 adds apply. Why it should break: heavy > MAX_GEOM_CHANGES (200) refuses every heavy change, against plan.js's own comment "a big proposal is never refused whole for one bad change" | F |
| 3.5 | B4 | H5: r1 unchanged | P |
| 3.6 | B4 | H6a remove h1 refused (r1 placed from it); H6b remove s2 applies; H6c remove gate gt refused (fence fz has a gap for it) | P |
| 3.7 | B4 | dupPin: removing `a` (pinned first, unpinned duplicate second) is refused; compile(next) still has `a` at [0, 0] | P |
| 3.8 | B4 | H8 (base_version 3 against version 0) refused whole: applied 0 | P |
| 3.9 | B4/B5 | every S2/S3 patch: sync and async results deep-equal | P |
| 3.10 | B5 | no patch mutates the input plan | P |

### S4 site.use and fire lanes (plans `fireLane.*`; likelihood: high)
| row | bar | expectation | pred |
|---|---|---|---|
| 4.1 | B2 | FL1 (30 × 30, no use, gap 1.0 m, run 8 m): `fire_lane`, message names the 1.2 m stand aisle | P |
| 4.2 | B2 | FL2 (30 × 30, gap 2.0): no `fire_lane` | P |
| 4.3 | B2 | FL3 (30.01 × 30, gap 2.0): `fire_lane` (outdoor, 4 m) | P |
| 4.4 | B2 | FL4 (25 × 20, use outdoor, gap 2): `fire_lane` | P |
| 4.5 | B2 | FL5 (100 × 100, use stand, gap 2): no `fire_lane` | P |
| 4.6 | B3 | FL6 (`use: 'Stand'`): an error issue on the site naming site.use; the fallback (stand) still flags gap 1.0 | P |
| 4.7 | B2 | FL7 (neighbour turned 10°, true min gap 1.87 m): `fire_lane` with reported gap in [1.8, 2.3] | P |
| 4.8 | B2 | FL8a (six shops placed one by one, 1.5 m apart, facing a path) and FL8b (the same six from shop_row, identical geometry) give the same number of `fire_lane` issues. Why it should break: lanes inside one generated unit are skipped unless the pieces face each other; separate items are always measured | F |
| 4.9 | B2 | FL9 (shop_row both sides of a ring path, 5.4 m between fronts): no `fire_lane`, no `overlap` | P |
| 4.10 | B2 | FL10 (two units 0.2 m apart): no `fire_lane`, no `overlap` | P |
| 4.11 | B2 | FL11 (400 single stalls, 6 m aisles, 1.5 m side gaps of 3 m runs): no `fire_lane` | P |
| 4.12 | B2 | FL12 (clean mixed layout): no `fire_lane`, `overlap` or `blocked_path` | P |
| 4.13 | B6 | FL11 `runPlan`: no long task > 50 ms | ? |

### S5 Fences across paths and their suggested gaps (plans `fencePath.*`; likelihood: high, S5.3 med)
| row | bar | expectation | pred |
|---|---|---|---|
| 5.1 | B2 | FP1–FP6 (perpendicular, 30°, curved path, loop fence with two crossings, crossing at a fence vertex, 0.5 m panels at 10°): `blocked_path` on fence f in each | P |
| 5.2 | B2 | FP1–FP6: adding the issue's `gaps` to f and recompiling leaves no `blocked_path` on f, in each | P |
| 5.3 | B2 | FP7 (a divider 1° off the centre line of an 8 m path, never nearer than 3 m to an edge): no `blocked_path`. Why it should break: any crossing of the centre line is read as "runs across", with a gap of ~2 × hw / sin(angle) suggested | F |
| 5.4 | B2 | FP8 (fence through a gate arch with `gaps: [{ item }]`, path through the gate): no `blocked_path` | P |

### S6 Cameras against the built world (plan `camWorld`; likelihood: med)
| row | bar | expectation | pred |
|---|---|---|---|
| 6.1 | B2 | `trees_move` gives `camera_path_collides` naming `trees` | P |
| 6.2 | B2 | `bunting_move` collides, naming `bunt` | P |
| 6.3 | B2 | `poles_move` collides, naming `poles` | P |
| 6.4 | B2 | `ship_move` collides with the sweep of `ship` | P |
| 6.5 | B2 | `arch_top` (through the arch's top truss at y 9) collides, naming `gate`. Why it should break: a structure with solids is checked by its solids only, and an arch's solids are its two legs | F |
| 6.6 | B2 | `arch_under` (through the opening at y 3): no collision | P |
| 6.7 | B2 | `stage_front` (across the stage front at 11 m, through the hanging line arrays) collides, naming `stage`. Why: line arrays and truss legs are not in the stage's solids | F |
| 6.8 | B2 | `clear_move`: no collision | P |
| 6.9 | B2 | `behind_hoard` (1 m behind a 2 m fence wrap, looking through it) gives `camera_occluded`. Why: occlusion rays test structure solids and trees only; fence panels and wraps are not tested | F |
| 6.10 | B2 | `clear_cam`: no `camera_occluded`, `near_clip` or `camera_inside` | P |
| 6.11 | B2 | `gondola` (dips to y 0 at the bottom of the turn): `camera_inside` | P |

### S7 Quoting of plan text in issues (`hostileJSON`; likelihood: adversarial)
| row | bar | expectation | pred |
|---|---|---|---|
| 7.1 | B6/B3 | the hostile plan builds (not failed), ok1 and camera `fine` built | P |
| 7.2 | B7 | every issue's msg and fix: with every `"…"` span removed, no marker word is left; the count of `"` is even; no newline, U+202E or other format character | P |
| 7.3 | B7 | inside the quoted spans, none of “ ” „ ‟ « » 「 」 『 』 ＂ ‹ › appears | P |
| 7.4 | B7 | bad4 (`w: -2`): the message shows the known field bare (`w = -2`), not quoted | P |
| 7.5 | B7 | bad3 (`art.fascia.colour`): the message quotes the made-up path (`"art.fascia.colour"`) | P |
| 7.6 | B3 | each of bad1..bad8 is refused (not built) with an issue whose id is that item; bad6's names `__proto__` | P |
| 7.7 | B3 | the two bad cameras are refused with `invalid_camera`; `fine` is kept | P |

### S8 The prompt for the video model (`promptPlan` etc.; likelihood: high for scripts and symbols, adversarial for T01–T03)
| row | bar | expectation | pred |
|---|---|---|---|
| 8.1 | B7 | the sign list parses as JSON; no marker word appears in the prompt outside the list | P |
| 8.2 | B7 | the list has one entry per sign text T01–T17 in document order (entry k starts with its tag) | P |
| 8.3 | B7 (legit) | T04–T09: every letter, mark and digit of the input survives, in order | P |
| 8.4 | B7 (legit) | T04/T05: the native punctuation 。！،؟ survives. Why: the whitelist keeps only ASCII-like punctuation | F |
| 8.5 | B7 (legit) | T17: – … ° × survive | F |
| 8.6 | B7 (legit) | T10: ₹ ₩ ₽ ₺ ₫ ฿ survive. Why: only € $ £ ¥ are listed | F |
| 8.7 | contract | T11: the flag emoji 🇬🇧 🇯🇵 survive ("emoji" in the contract). Why: regional indicators are not Extended_Pictographic | F |
| 8.8 | contract | T12: 👨‍👩‍👧 👍🏽 🏳️‍🌈 survive exactly | P |
| 8.9 | contract | T13: 1️⃣ #️⃣ survive exactly. Why: FE0F is kept only after Extended_Pictographic | F |
| 8.10 | contract | T14: the subdivision flags (England, Scotland) survive. Why: their tag characters are format characters, removed | F |
| 8.11 | B7 (legit) | T15: the Persian ZWNJ survives, in the prompt and in the sign's drawn text | F |
| 8.12 | claim (text.js "never half an emoji") | T16, cut at 80: the entry's last grapheme is `x` or the whole family emoji | F |
| 8.13 | claim (prompt.js "built from what was built") | the fence wrap text WRAPTEXT and the banner_row text BANNERROW appear in the list | F |
| 8.14 | contract | `promptStand` opens with "An exhibition stand", `promptOutdoor` with "An outdoor event site". Why: the prompt opens with "Rules:" | F |
| 8.15 | B7 | prompt500: ≤ 2000 characters, opens with "Rules:", ends with "Again: keep sign text exactly as written.", says "+ N more" | P |
| 8.16 | B7 | promptPlan's issues pass row 7.2's test | P |

### S9 Images, shrinking and replace (likelihood: high for big files and swaps, med for odd sizes)
| row | bar | expectation | pred |
|---|---|---|---|
| 9.1 | B2 | imgBasic: `artwork_lowres` for the 1 × 1 image and `artwork_empty` for the transparent one | P |
| 9.2 | B2 | imgBasic: no `artwork_empty` for `word` (a 1600 × 40 wordmark on a transparent 2048² canvas). Why: isEmpty samples a 32 × 32 bilinear reduction, which can skip a thin band | F |
| 9.3 | B3 | imgBasic: the 0 × 0 image (a broken file) leaves its siblings built, and an issue for b_zero names the image (`zero`) or the `image` field. Why: drawImage of a 0-size canvas throws; the item falls to a generic `build_failed` | F |
| 9.4 | B3 | imgBasic: no non-finite value in any GPU array (tall 3 × 20000, wide 20000 × 3, zero) | P |
| 9.5 | B6 | imgEdge (one 4096 × 4096 image) `runPlan`: no long task > 50 ms | ? |
| 9.6 | B6 | imgWrap (a fence wrap of 12 keys, each a 4096² canvas) `runPlan`: no long task > 50 ms. Why: up to 64 panels' images are drawn in one compile step | F |
| 9.7 | B6 | imgHuge (12000 × 6750) `runPlan`: no long task > 50 ms | ? |
| 9.8 | contract | imgHuge: the cell's srcPx is [12000, 6750] and there is no `artwork_lowres` for bh | P |
| 9.9 | contract | imgSwap: `replace('b.face', bigRed)` returns `{ ok, pending: true, done }`; done resolves ok; the frame changes | P |
| 9.10 | contract | newest wins, both orders: bigBlue then smallGreen ends as the smallGreen reference frame (and the first done says superseded); smallGreen then bigBlue ends as the bigBlue reference | P |
| 9.11 | B6 | ten big replaces in a row (bigRed/bigBlue alternating, last bigBlue): no long task > 50 ms from the first call to the last done; ends as the bigBlue reference | ? |
| 9.12 | contract | `replace(bigRed)` then `runPlan(imgSwap)` before done: if done resolves ok, the new scene shows the red art. Why: the replace draws into the old atlas | F |
| 9.13 | B6 | imgEdge: `replace('b.face', e4096b)` (4096², drawn at once): no long task > 50 ms | ? |
| 9.14 | B1 | 20 small replaces: texture count unchanged | P |

### S10 Bad input, valid-but-unusual input, extremes (`badInput`, `weirdDocs`, `extremes`; likelihood: high for typos)
| row | bar | expectation | pred |
|---|---|---|---|
| 10.1 | B3 | each `e_*` item is refused with an issue whose id is the item and whose message names the field (w, d, at, yaw, color, openings/face, n, points/no length, area edges, colour) | P |
| 10.2 | B3 | good_1, good_2, good_3 built | P |
| 10.3 | B3 | the valid-but-unusual items are built: v_hex3, v_name (" White "), v_tent (openings front/left), v_pins, v_wheel0, v_zone, v_yawbig; cameras v_aspect ("2.39:1") and v_fov (169.9) kept; e_fov and e_aspect refused | P |
| 10.4 | contract | v_zone (yaw 45, degrees): ≥ 95 % of its people stand within 0.5 m of the rotated rectangle | P |
| 10.5 | B3 | no non-finite value in any GPU array (badInput) | P |
| 10.6 | B6 | each weird document resolves within 30 s, not thrown, with at least one error issue | P |
| 10.7 | B3 | extremes: `tiny` (2 × 2 m) and `giant` (20 km) build with no non-finite value; giant keeps both stages; tiny's prompt says "2 × 2 m" | P |

### S11 Big and odd plans (likelihood: med for big festival and crowd; low for GPS traces; adversarial for the extreme poles)
| row | bar | expectation | pred |
|---|---|---|---|
| 11.1 | B6 | bigFestival(4) (4 festival blocks, 41 cameras) `runPlan`: no long task > 50 ms | ? |
| 11.2 | B6 | gpsPlan (3 curved paths × 2000 points, a 2000-point fence) `runPlan`: no long task > 50 ms. Why: prepare(), the path ribbon (pathMesh) and the path checks run in single steps | F |
| 11.3 | B6 | gpsPlan `applyProposalAsync(gpsPatch)` (one look change, a pinned item present): no long task > 50 ms. Why: pinView's prepare() and structuredClone run in one go | F |
| 11.4 | B6 | bigCrowd (120 000 people) `runPlan`: no long task > 50 ms | ? |
| 11.5 | B6 | extremePoles (5000 poles, distinct Japanese banners) completes within 240 s with no long task > 50 ms | F |
| 11.6 | B1 | textureFlood (3000 distinct signs): atlas ≤ 256 MB or a `budget_texture` error; the `budget_texture` issue's MB equals the atlas's | P |
| 11.7 | B6 | textureFlood `runPlan`: no long task > 50 ms | ? |
| 11.8 | B1 | heavyTris: each camera with shoot() tris > 2 M has `budget_tris` naming it; a camera with ≤ 1.8 M has none | P |
| 11.9 | B1 | global: in every scenario that shoots, no camera is over 300 calls or 2 M triangles without a budget issue naming it | P |

### S12 Determinism and concurrency (likelihood: high)
| row | bar | expectation | pred |
|---|---|---|---|
| 12.1 | B5 | v2 and v2 with every object's keys shuffled (fresh pages): same issues, same prompt, same pixels for aerial, street, food | P |
| 12.2 | B5 | `runPlan(A); runPlan(B)` without waiting: A resolves superseded; the final scene's census and pixels equal a fresh B | P |
| 12.3 | B5 | ten rapid alternating calls, last A: all but the last superseded; the final scene equals a fresh A | P |
| 12.4 | B5/B1 | `runPlan(bigFestival(2))`, then 300 ms later `runPlan(A)`: the final scene is A; geometries and textures equal a fresh A build | P |
| 12.5 | B5 | crowdLod: `shoot('X')` after `shoot('A')` and after `shoot('B')` give the same pixels. Why: crowd chunk levels have hysteresis on the previous camera | F |
| 12.6 | B5 | the same plan built twice on one page: same issues, prompt and pixels | P |
| 12.7 | B5 | camWorld `ship_cam` at t = 3 on two fresh pages: same pixels | P |
| 12.8 | B1 | A, B, A on one page: geometries and textures after the second A equal those after the first | P |

Total: 118 rows (more than the ~100 asked; kept because each is a separate claim).
