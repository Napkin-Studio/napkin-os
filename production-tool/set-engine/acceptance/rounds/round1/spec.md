# Set: red-team spec

Target: the Set engine after the 15-gap rewrite. These tests were written from the
requirements and budgets in `set-build-plan.md` (the plan) and `set-ui-and-gaps.md`
(the gaps), without seeing the fix. The data is in `scenarios.json`, in the same folder.
Coordinates: the site is centred on 0,0; x points east, z points south, y points up; units are metres.

---

## 1. Weak points (most likely to fail first)

| # | Where | Why it breaks |
|---|---|---|
| W1 | Plan §4 `render/scene.ts` ("InstancedMesh per brick×material, chunked 20 m spatial cells") + gap 13 (cascades) | Draw calls ≈ visible cells × brick-material pairs × (1 + shadow cascades). An aerial view or an end-on telephoto view of a large or long site sees every cell. Chunking and cascaded shadows multiply the 300-call budget; they don't divide it. |
| W2 | Plan §4.1 + §9 bench ("stage+900, festival 20k, street 30 shops") | The bench measures only three friendly scenes, from friendly cameras. Nothing in it is long and thin, holds many logos, or looks from the back of the stage over 20k+ people, so CI goes green while real views fail. |
| W3 | Plan §4 `render/lod.ts`; gaps "crowd distance levels" | The pitch demo used ~372 triangles per person (684k ÷ 1,838). If LOD is chosen only by distance, a camera low and close to a dense crowd still has thousands of people at full detail. No per-view people or triangle governor is specified. |
| W4 | Plan §4.1 "≤ 3 s open, no task > 50 ms"; §4 `textures/ktx2.ts`, `render/pick.ts`, `render/loop.ts` | `compileAsync` covers shaders only. These all run as single main-thread tasks: texture uploads (one 4096² upload takes over 50 ms), Basis transcode, the BVH build for picking over 40k instances, and InstancedMesh setup. Hundreds of logos push open time past 3 s. |
| W5 | Gap 10 + UI "1 atlas 2048²"; plan §6.2 "logos composited exactly" | The atlas assumes short Latin names. Geist has no Arabic, CJK or emoji glyphs, so those come out as tofu (empty boxes). Fit checks that measure unshaped text are wrong. Mipmaps bleed neighbours' logos into each other at distance. ETC1S/UASTC compression shifts brand reds. So the set shows a logo that isn't the exact logo. |
| W6 | Plan §3 document model; `plan/checks.ts` "overlaps"; gap 8 | The model has no way to say "inside", "on", "attached" or "gate in fence". Fences are lines, and only structure faces have `openings`. So the overlap check either flags a tent inside a VIP fence and an LED wall on a stage, or is loosened until it misses a 0.3 m tent clash. |
| W7 | Gap 4; plan §12.3 `paths[]` "polyline + width" | Offsetting a polyline breaks on a self-crossing, a hairpin (turn radius < half the width), a closed loop or repeated points: the results are inverted triangles, holes, and slivers that z-fight. "Along" and "face the path" have no defined answer at a crossing or inside a tight bend. |
| W8 | Plan §4 `plan/compile.ts` "on a 0.5 m snap grid" | Snapping each instance breaks the symmetry of rings and arcs, opens gaps in diagonal fences, distorts a 6 × 4 m booth, and rounds a value a person pinned, which is `pinned_moved` by rounding. |
| W9 | Plan §5.2 `agent/loop.ts` (max 3 rounds, stateless); §6.1; §10 "relay validates shape only" | An unsatisfiable rule has no defined end state. Claude may move pins, quietly drop counts, or spend all 3 rounds. A person who edits while a round runs makes the proposal stale. Shape-only validation lets 0, negative sizes and `1e400` through; Python reads `1e400` as `inf`, and JS reads it as `Infinity`. |
| W10 | three.js behaviour, not in the `checks.ts` list | One NaN or Infinity matrix in an InstancedMesh poisons the bounding sphere, and frustum culling then drops the whole batch. One bad stall can hide every stall. No validation stage before compile is named. |
| W11 | Gap 9; plan §12.2 cameras; prototype `fest.js` (near 0.5 / far 2000, panel offset 0.01, path y 0.02) | Camera checks are static and use bounding boxes. A tent interior is a legitimate shot. A ride blocks the view only part of the time. A camera path can pass through a wall between two keys that are both outside it. `lookAt` straight down returns NaN. A fixed far plane cuts off a 2 km site, and decals z-fight at distance. |
| W12 | Plan §4 `render/frame.ts`, §12.5 (segments, `logolock.py`, `prompt.ts`); §3 yjs maps | 1. Runway hand-off: GPU animation, moving parts and LOD switches must all be pure functions of t and the seed. LOD popping looks like motion to a video model, and segment seams must match. Logo lock assumes flat quads, and gondola logos rotate, curved wraps bend, and hands block them. The prompt has no length cap, which 400 sponsor names or RTL text would hit. 2. Document data: if seeds depend on yjs key order, two collaborators see different crowds. 3. Size cap: `sets.maxProperties` and per-dressing overrides × 400 surfaces may exceed it. |

---

## 2. Scenarios

All budgets apply **per camera, per frame, counting shadow and post passes**. Count
calls and bytes by wrapping the WebGL context (`draw*`, `tex*Image*`,
`compressedTex*`), not by trusting `budget.ts`.

### S1 `megafest-40k`: scale of crowd and draw calls (W1, W2, W3, W4)
- **Site:** 400 × 300 m. It has 2 stages, an LED wall, an arch gate, a turning wheel, 32 stalls, a 30-shop street, a 1.4 km fence, 4 toilet blocks, a table rule, 400 trees and poles along the paths. **40,000 people** in 5 zones. One zone, the pit, is overpacked: 2,000 people in 200 m², which is 10 per m².
- **Cameras:** an aerial view, a plan view, a crowd point-of-view shot at 1.7 m inside the main crowd, and a view from the back of the stage over 24,000 people. That last one is the worst case for triangles.
- **Expected:** it builds. Every camera stays within the budget. Crowd animation runs on the GPU: no per-frame CPU loop over people. A 1.5 m bubble around the point-of-view camera is cleared of people. `crowd_density` fires on the pit only.
- **Measure:**
  - calls ≤ 300 and triangles ≤ 2 M on all 4 cameras, the stage-back one included;
  - CPU per frame for the crowd ≤ 1 ms;
  - open ≤ 3 s;
  - zero long tasks over 50 ms (PerformanceObserver);
  - no person within 1.5 m of the point-of-view camera.

### S2 `ribbon-2km`: long, thin site (W1, W7, W11)
- **Site:** 2,000 × 60 m. A 4 km fence, an 8 m path in a gentle S-curve along the whole length, 300 poles, 160 stalls facing the path, 200 fence banners with one artwork, and a small stage at each end.
- **Cameras:** a telephoto end-on view (fov 12, the whole length in the frustum), a mid-site drone view, a plan view, and a walker at 1.7 m.
- **Expected:**
  - it builds;
  - the far stage, 2 km away, is drawn (the far plane adapts, or fog is intentional and declared);
  - the path doesn't z-fight the ground;
  - the shadow on the nearest pole is present and sharp;
  - the plan view fits the whole site, letterboxed;
  - the 200 banners use 1 texture.
- **Measure:**
  - calls ≤ 300 end-on;
  - object-ID pass: the far stage has more than 0 pixels;
  - render twice with a 1 mm camera jitter: fewer than 0.1% of path/ground pixels change ID;
  - plan bounding box inside the frame;
  - texture objects for banners = 1.

### S3 `logo-wall-400`: 400 unique sponsor logos (W4, W5, W12)
- **Site:** 200 × 120 m.
  - **Surfaces:**
    - 200 portrait pole banners (1:3), L001–L200;
    - 150 square signs, L201–L350;
    - a 64 × 4 m LED wall (16:1), L351–L390;
    - a 120 m fence wrap, L391–L400.
  - **Hostile sources:**
    - L041 is a 20:1 wordmark on a 1:3 banner set to `fill`;
    - L042 is the same with `fit` (contain);
    - L043 is a 1 × 1 px source;
    - L044 is a 16,384² source;
    - L045 is fully transparent;
    - L046 is a 1:20 logo tiled on the 120:1 wrap.
  - **Test colours:** each logo is a flat, unique colour with a 4 px border in a second unique colour, so any bleed can be found by pixel colour.
  - **Dressings:** A and B are identical except that L217 is replaced by L217b.
- **Expected:**
  - it builds within the budgets;
  - `artwork_cut` fires on L041 and L046, and is silent on L042;
  - `artwork_lowres` fires on L043, and `artwork_empty` on L045;
  - L044 is downsampled before upload, not uploaded at 1 GB;
  - switching A→B changes only L217's surface.
- **Measure:**
  - texture memory ≤ 256 MB;
  - aerial calls ≤ 300;
  - unique materials ≤ 40;
  - open ≤ 3 s;
  - L001 close-up at 2 m and at 60 m: 0 pixels within ΔE < 10 of any other logo's colours;
  - L217 centre: ΔE2000 ≤ 3 against the source;
  - A→B pixel diff lies only inside L217's surface-ID mask;
  - the switch takes ≤ 100 ms, with no long task.

### S4 `babel-signs`: scripts the sign template can't handle (W5, W12)
- **Site:** 80 × 40 m food court, 32 stalls in two rows facing a path. Each stall uses one sign template (a name plus a brand strip) on a 3.6 × 0.7 m panel.
- **Names:**
  - Arabic, which joins letters and runs right to left;
  - Japanese;
  - emoji only;
  - mixed-direction "Coca-Cola زيرو";
  - an 86-character English name;
  - empty;
  - whitespace;
  - "W";
  - combining marks;
  - an embedded newline;
  - U+202E (an invisible character that reverses text direction);
  - `<script>`.
- **Expected:**
  - Arabic is joined and runs right to left;
  - CJK and emoji render, or `font_missing` fires naming the stall; there's never silent tofu;
  - the long name shrinks to the minimum legible size, wraps to 2 lines, then fires `text_overflow`;
  - an empty or whitespace name fires `sign_empty`;
  - control characters are stripped from the sign and from the Runway prompt.
- **Measure:**
  - rendered advance width is within ±5% of a HarfBuzz reference for every string;
  - text bounding box inside the panel safe area;
  - signs add ≤ 2 materials, not 32;
  - the prompt is ≤ 2,000 characters and holds no characters in the C0/C1 ranges or U+202A–U+202E.

### S5 `overlap-truth`: deliberate vs accidental (W6)
- **Site:** 160 × 120 m with labelled pairs.
  - **Deliberate (must stay silent):**
    - a tent inside a VIP fence;
    - a crowd inside the same fence;
    - an LED wall attached to a stage;
    - line arrays hung from the roof;
    - a bar tent on a deck;
    - a path passing through the fence's gate;
    - a tent touching the fence on its inside (0 gap);
    - a stall 0.05 m from the path edge.
  - **Mistakes (must fire):**
    - a toilet block across the fence line;
    - a stall 1.0 m into the main path;
    - two tents overlapping by 0.3 m;
    - a banner tower standing on the path;
    - a shop row right inside the entrance;
    - two stall rows 2.5 m apart, under the 4 m fire lane.
- **Expected:** every mistake is flagged with both ids and the depth, and every deliberate pair is silent.
- **Measure:**
  - over the labelled pairs, precision = 1 and recall = 1;
  - reported depth is within ±0.1 m of the truth.

### S6 `pretzel-path`: degenerate curves (W7, W8)
- **Site:** 120 × 120 m.
  - **Paths:**
    - a figure-eight that crosses itself;
    - a closed ring of radius 50;
    - a hairpin with a 2.5 m turn radius on a 6 m width;
    - a polyline with repeated points;
    - a zero-length path;
    - a path that leaves the site and comes back.
  - **Along the figure-eight:** 40 shops on both sides facing the path, poles every 10 m on the ring, and 1,500 walkers.
- **Expected:**
  - the crossing becomes a junction;
  - the hairpin is filled with no inverted triangles;
  - shops that don't fit are skipped and listed, never overlapped;
  - the zero-length path fires `invalid_size`;
  - the leaving path fires `out_of_site`.
- **Measure:**
  - every path triangle has normal y > 0;
  - path area within ±3% of a buffered-union reference (Shapely);
  - 0 overlaps among shops;
  - placed + skipped = 40;
  - 100% of walker positions inside the path union, sampled over 10 s.

### S7 `rides-in-motion`: motion, crowd and video (W11, W12)
- **Site:** 120 × 100 m.
  - **Rides:**
    - a 20 m-radius wheel turning once per 240 s, with 32 gondolas carrying logos;
    - a swinging ship (±60°, 12 m arm) next to it;
    - 40 waving flags.
  - **Crowd:** a 3,000-person zone drawn carelessly across both rides' sweep, plus a queue at the wheel's boarding point.
  - **Cameras:**
    - one riding a gondola;
    - a ground camera that the ship crosses periodically;
    - a wide view.
  - **Guide video:** 12 s, cut into segments for a 10 s model limit.
- **Expected:**
  - people are kept out of each ride's full sweep, not just its rest pose, and a warning is given;
  - gondolas stay level;
  - `camera_occluded` fires on the ground camera, with the times it happens;
  - `frame(t)` is pure;
  - the segment seam is continuous;
  - logo lock tracks rotating gondolas.
- **Measure:**
  - no person within the sweep + 0.5 m at any t from 0 to 240 s in 0.5 s steps;
  - gondola floor normal y ≥ 0.99;
  - `frame(7.3)` rendered fresh and after rendering frames 0–12 gives the same hash;
  - the first frame of segment 2 equals the last of segment 1;
  - tracked logo quads are within 1 px of the projected geometry;
  - CPU animation ≤ 2 ms per frame.

### S8 `camera-hell`: camera validity (W10, W11)
- **Cameras:**
  - below the ground;
  - at y = 0;
  - inside a closed toilet block;
  - inside a tent with an open front (a legitimate interior shot);
  - inside the thickness of the LED wall;
  - straight down;
  - position equal to target;
  - fov 0, fov 179 and fov 1;
  - 5 km away;
  - 0.2 m in front of a banner;
  - behind a tree 3 m away;
  - a two-key path through the LED wall.
- **Expected:**
  - impossible cameras are refused with `invalid_camera`;
  - `camera_inside` fires on the cameras below ground, in the toilet and in the wall, and stays silent on the tent;
  - straight down works with no NaN;
  - `camera_occluded` fires for the tree and the banner;
  - `camera_path_collides` fires for the path;
  - the far camera builds with an `out_of_site` note.
- **Measure:**
  - no NaN or Infinity in any view or projection matrix;
  - each finding names the right camera id;
  - other cameras render normally.

### S9 `impossible-brief`: Claude's loop against rules that can't all hold (W9)
- **Site:** 120 × 80 m.
  - **Food area:** 600 m², with a rule for 60 tables at 1 per 15 m², 3 m clear of stalls and paths. That needs at least 900 m².
  - **Stalls:** 24 stalls of 4 m in 2 rows facing a 40 m path. That needs 48 m per row.
  - **Pinned:** a main stage, and an LED tower pinned in the middle of the food area.
  - **Relation cycle:** k1 is "2 m east of" k2, and k2 is "2 m east of" k1.
  - **Brief to Claude:** "fit everything, don't touch the stage".
  - **Mid-round edit:** during round 2, a person moves and pins stall k5.
- **Expected:**
  - it builds what fits;
  - `rule_unsatisfiable` fires with numbers: placed / requested and needed / available m²;
  - `relation_cycle` fires;
  - pins are untouched;
  - the loop stops in ≤ 3 rounds with a status that is not "ok";
  - the proposal is shown as a ghost that states the shortfall; it never applies itself;
  - the mid-round edit is kept, and the proposal is rebased or marked stale.
- **Measure:**
  - pinned position and rotation are bitwise equal before and after;
  - 0 new overlaps;
  - the shortfall numbers are exact;
  - the loop finishes in ≤ 3 rounds and ≤ 90 s;
  - k5 is where the person left it.

### S10 `booth-and-garbage`: a tiny site plus hostile input (W8, W9, W10)
- **Site:** a 6 × 4 m mall booth.
  - **Valid items:**
    - a 2 × 1.5 kiosk at a position that isn't on the grid (−1.37, 0.43), pinned;
    - a back wall with 2.4:1 artwork;
    - a 1.8 m banner;
    - a screen;
    - 2 stools;
    - 8 people.
  - **Invalid siblings:**
    - a stage with a zero dimension;
    - a negative tent depth;
    - `1e400` height;
    - size 1e9;
    - rotation 1e6°;
    - a zone with zero area and 500 people;
    - a bow-tie zone;
    - an item 50 m outside the site;
    - kind "spaceship";
    - a duplicate id.
- **Expected:**
  - the booth builds;
  - each invalid item is refused individually, naming its id;
  - the kiosk stays where it was put, to 1 cm;
  - the plan view frames 6 m.
- **Measure:**
  - 6 valid items rendered;
  - each invalid item reported exactly once (`invalid_size`, `unknown_kind`, `dup_id`, `crowd_density`, `out_of_site`);
  - no NaN or Infinity in any instance matrix;
  - every valid batch still draws (object-ID pass);
  - calls ≤ 30;
  - open ≤ 1 s.

### Check ids used
These come from the brief: `overlap`, `blocked_path`, `entrance_blocked`, `camera_inside`,
`camera_occluded`, `artwork_cut`, `rule_unsatisfiable`, `budget_calls`, `budget_tris`,
`pinned_moved`, `invalid_size`.

The red team proposes these (the engine may name them differently; map them in the harness):

| Area | Checks |
|---|---|
| Crowd and space | `crowd_density`, `fire_lane`, `motion_envelope`, `out_of_site` |
| Plan input | `unknown_kind`, `dup_id`, `relation_cycle` |
| Cameras | `invalid_camera`, `camera_path_collides`, `near_clip` |
| Artwork and text | `artwork_lowres`, `artwork_empty`, `font_missing`, `text_overflow`, `sign_empty` |

---

## 3. Pass bar

The red team is passed only if **all** of the following hold.

1. **Budgets:** on every scenario marked `must_build`, at every listed camera:
   - calls ≤ 300, triangles ≤ 2 M and texture memory ≤ 256 MB, measured by a WebGL wrapper that includes shadow passes;
   - open ≤ 3 s, and 0 main-thread tasks over 50 ms from load to 5 s after the first frame;
   - 60 fps on the reference laptop (a manual check before release);
   - CI uses the counts, which don't depend on hardware.
2. **Checks fire where they should:** every id in `checks_fire` fires, on the named item or camera ids, with the stated numbers.
3. **No false alarms:** every id in `checks_silent` stays silent. In S5, precision and recall are both 1.0; one false alarm fails the red team.
4. **Refuse per item, never per scene:** invalid input is refused item by item, and valid siblings still build and draw. No NaN or Infinity reaches the GPU.
5. **Pins are sacred:** pinned values are bitwise unchanged through compile, snapping and every Claude round.
6. **Determinism:**
   - the same document gives the same compiled hash, even with map keys shuffled and across 2 runs;
   - `frame(t)` gives the same pixel hash however it is reached.
7. **Robustness:**
   - no crash or uncaught error;
   - nothing hangs: compile plus first frame ≤ 10 s worst case;
   - Claude's loop ends in ≤ 3 rounds with an honest status.
8. **Score:** a budget miss on any `must_build` scenario fails the red team, and so does a missed or false check on S5, S8 or S10. Every other check must reach at least 95% of the expected findings, and each one missed is listed by name.
