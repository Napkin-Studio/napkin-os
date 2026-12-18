# Set: the build plan

A 3D set builder as a node in the Production Tool. People and Claude build a scene
(stages, shops, crowds, brand surfaces) from a code-made kit in three phases:
layout, structure, dressing. The set's views and clips go to the Storyboard and the
Edit room, and its frames go to Runway as references.

Status: plan only. No code yet, and no feature record yet: opening the records
needs the owner's go (CLAUDE.md, "The workflow for every feature").
Paths are relative to `production-tool/` unless they start at the repo root.

---

## 1. What ships, in one picture

```
 canvas (web/src/canvas)                    room (web/src/set)
 ┌───────────────┐  link   ┌──────────┐ dbl-click ┌──────────────────────────────┐
 │ picture refs   ├───────▶│ Set card │──────────▶│ Set room                      │
 │ site_map,      │ chooser│          │           │  phase 1 boxes · 2 bricks · 3 │
 │ texture,       │        └────┬─────┘           │  dressing · tools · inspector │
 │ artwork        │             │ views → refs    └──────┬───────────────┬────────┘
 └───────────────┘             ▼                         │               │
                         Storyboard shots         set-engine (TS)    relay ops
                         (layout refs)            worker + three.js  set_plan (Claude)
                                                  compiler, checks,  generate (+surface)
                         Edit room ◀── MP4 ───── renderer, render    set_render (later)
                         (V1 clip, uploaded)      to MP4 (WebCodecs)
```

- **`production-tool/set-engine/`** (new TS package, a sibling of `canvas-engine/`):
  everything that knows 3D. No React, no relay calls. It runs in a Web Worker
  for compiling and on the main thread for drawing.
- **`web/src/set/`**: the node card, the room UI, linking and naming, jobs and the
  document glue.
- **`contracts/`**: one new document map (`sets`), the set-plan schema, the kit
  catalogue and the surface kinds, plus new link and role values.
- **`relay/`**: one new op (`set_plan`, Claude), `generate` taught about surfaces,
  and later `set_render`.

---

## 2. Contracts (milestone M0, first PR)

All additive. `contract_version` stays `"3"`, as in #414 and #463.

| File | Change |
|---|---|
| `contracts/common.schema.json` | `linkEndpointKind` + `set`. `refRole` + `site_map`, `artwork` (`texture`, `layout`, `reference` via `other` already exist), each with a `refRoleTable` row (check.py and contracts.test.ts assert the table covers the enum). `linkRole` + `made_for`. `linkRule.rules`: `ref → set` (site_map, texture, artwork, logo, other), `brand_clan → set` (brand), `set → storyboard` (layout), `set → shot` (layout). `op` + `set_plan`, and `set_render` later; `opQuotaClass` rows to match |
| `contracts/set.schema.json` (new, like `layer-stack.schema.json`) | The `sets` map: see §3 |
| `contracts/set-plan.schema.json` (new) | The structure plan language (§4.2). The relay validates Claude's output against it in Python; the engine compiles it in TS |
| `contracts/set-kit.json` + schema (new) | The kit catalogue: bricks, prefabs (saved plans with parameters), generators, materials by id, version. Read by the engine, by `set_plan`'s prompt and by check.py |
| `contracts/surface-kinds.json` + schema (new) | banner, led_wall, wrap, fascia, poster_wall, deck, ground, menu_board…: aspect rules, pixels per metre, fit default, whether it glows, which roles may go on it |
| `contracts/document.schema.json` | `sets` as an optional map (`$ref` set.schema.json), id prefix `set_`, `maxProperties` cap, outside `required` |
| `contracts/patch.schema.json` | `$defs.entity` + `set` |
| `contracts/relay-api.schema.json` | `JobInput.set_plan` and `Job.set_planResult`, with the op/input if-then pairs. `generate` input gains an optional `surface` block (kind, seamless, px per metre, size) |
| `contracts/config.schema.json` | Routing default `set_plan: []` (no provider, Claude only); a feature flag `set` (answers `flag_off`, like `layers`) |
| `contracts/capabilities/runway.json`, `mock.json` | `ops.set_plan` (no models); `generate` notes the surface block |
| `contracts/cost-model.json` | Scenario lines: a set of 10 materials and 20 posters (Seedream 5.5, Ideogram 4.5), `set_plan` token estimates |
| `contracts/examples/` | `document.set-*.json`, `set-plan.*.json`, `job-request.set_plan-*.json`, invalid cases, new rows in `links.json` |
| `contracts/check.py` | Validate the new files and the rule rows; assert the kit's material ids exist and the surface kinds cover the kit's faces |
| Mirrors | `web/src/contracts/types.ts` (`LINK_ENDPOINT_KINDS`, `OPS`, `EntityMaps.sets`, `MAP_NAMES`), `web/src/contracts/load.ts` (`OP_QUOTA`), `clan-store/src/types.ts` (`LAYER_MAPS`), `clan-store/src/integrity.ts` (`ENDPOINT_MAP`, set-specific checks), regenerated `clan-store/src/validators.gen.js` and `app-template.gen.ts` |

**Licences (needs a person):** `licences/` has tiers for packages, fonts, weights and
binaries, but none for media (textures, HDRIs, decals). M4 needs a new
`licences/media.toml` and a policy entry allowing CC0-1.0 and CC-BY-4.0 media. Changing
`licences/*.toml` needs `NAPKIN_LICENCE_APPROVED` from the owner.

---

## 3. The document model: `sets[set_…]`

The rule: **store plans, rules and choices, never meshes.** Everything heavy is
rebuilt from the plan by the engine. Big or generated blobs go in `assets` by sha256
("bytes are never inline").

```jsonc
sets["set_01…"] = {
  "name": "Summer Sound main field",
  "kit_version": "1",                      // the kit the plans were made with
  "site": { "map_ref": "ref_…", "scale_m_per_px": 0.0586, "north_deg": 0,
            "anchor": [x, z] },            // from the two-point measure
  "structures": {                           // one entry per box
    "st_…": {
      "kind": "bar_tent", "name": "Bar 2",
      "box": { "pos": [37, 0, 27], "rot_deg": 90, "size": [10, 5, 4.2] },
      "openings": [{ "face": "front", "from": 0, "to": 1 }],
      "faces": { "front_banner": { "surface_kind": "fascia", "rect": [0, 3.4, 10, 0.8] } },
      "state": "box" | "approved" | "building" | "built",
      "approved_by": "…", "approved_at": "…",
      "plan": { "prefab": "bar_tent", "params": { … } }   // or { "asset": "sha256…" } for a custom plan
            ,
      "pinned": ["pos", "rot_deg"],          // what a person set; Claude keeps it
      "owner": "person" | "claude"
    }
  },
  "zones": { "zn_…": { "kind": "crowd", "polygon": [[x,z]…], "count": 900, "density": 0.8,
                       "rules": { "front_bias": 0.9, "merch_share": 0.1 } } },
  "surfaces": { "st_….front_banner": { "art": "ref_…", "fit": "fill", "offset": [0, 0.13],
                                        "scale": 1, "rot_deg": 0, "tile_m": null } },
  "dressings": { "classic": { "surfaces": { … overrides … }, "lights": "golden" },
                 "zero":    { … } },
  "active_dressing": "classic",
  "materials": { "deck": { "texture": "ref_…" | "lib:wood_planks_03", "tile_m": 1.0, "rot_deg": 90 } },
  "props": { "rules": [ … ], "pinned": { "pr_…": { … } }, "removed": ["pr_…"] },
  "lights": { "time": "golden" | "dusk" | "night", "rig": "festival_a" },
  "cameras": { "cam_…": { "name": "Crowd POV", "pos": […], "target": […], "lens_mm": 24,
                          "view_ref": "ref_…" } },
  "phase_approvals": { "layout": {"by", "at"}, "structure": {…}, "dressing": {…} }
}
```

- Each structure's custom brick plan (Claude's DSL output) is a JSON asset, so
  `sets` stays small enough to patch and edit together (yjs).
- `web/src/doc/gc.ts`: every sha a set holds (plan assets, map, view pictures,
  rendered clips) is added to the keep-alive list, or GC collects it.
- Integrity (`clan-store/src/integrity.ts`, check.py): surfaces name existing faces;
  `art`, `map_ref` and `view_ref` name existing refs; zones are inside the site;
  `kit_version` is known.

---

## 4. `production-tool/set-engine/` (new package)

TypeScript with vitest and a bench, laid out like `canvas-engine/` (its own
`package.json`, `npm run lint|test|bench`). Dependencies: `three` (MIT) and
`three-mesh-bvh` (MIT). M5 adds an MP4 muxer: `mp4-muxer` (MIT), or its successor
`mediabunny` (MPL-2.0, allowed only installed unmodified from npm).

```
set-engine/src/
  kit/
    bricks.ts          brick geometries (box, beam, truss member, panel, canopy, pole,
                       stair, rail, arc later), one BufferGeometry each, unit-sized
    catalogue.ts       reads contracts/set-kit.json; prefab = saved plan + params
    generators/        shop_front, stall, bar_tent, stage, tower, street, food_court…
                       each: (params, seed) → plan. Deterministic (mulberry32 seeded)
    people.ts          mannequin parts, 3 distance levels, the card impostor
  plan/
    language.ts        the plan types (mirror of set-plan.schema.json)
    compile.ts         plan → instance lists per brick per material, on a 0.5 m snap
                       grid; named faces out; pure function, no three.js scene
    relations.ts       "on", "between", "every N m", "from A to B", "open edge", mirror,
                       array, attach-to-anchor
    checks.ts          floats, unsupported decks, overlaps, stairs reach (rise/run),
                       rails on open edges, human height vs mannequin, fits its box,
                       keeps declared faces and openings. Returns typed failures
                       Claude can read
  layout/
    boxes.ts           phase 1: boxes, faces, labels, draft materials
    zones.ts           crowd zones → instance spots (rules, density, queues)
    site.ts            map underlay, two-point scale, north
  surfaces/
    kinds.ts           reads contracts/surface-kinds.json
    fit.ts             fit / fill / tile / custom maths, crop warnings, sharpness
                       (px per metre needed vs have), logo clear space
    decals.ts          decal layer on a face (position, size, z-order)
  textures/
    library.ts         lib: ids → files; code-made patterns (procedural.ts)
    stream.ts          desired level per surface from screen size; small first,
                       sharpen; eviction under the memory budget; hysteresis
    ktx2.ts            load via three's KTX2Loader; encode (Basis, Apache-2.0 wasm)
                       in the worker for generated and uploaded textures
    seamless.ts        offset-and-blend seam repair; normal/roughness from height
  render/
    scene.ts           three.js scene from compiled instances: InstancedMesh per
                       brick×material, chunked 20 m spatial cells, merge-on-idle
    lod.ts             people levels, distance switching, far crowd carpet
    lights.ts          sun with near-only shadows, ≤ 4 real lights, fake beams,
                       time-of-day presets
    crowdShader.ts     bob, sway, cheer in the vertex shader (time + per-instance seed)
    loop.ts            render on demand, lower resolution while moving, compileAsync
    pick.ts            three-mesh-bvh picking → (structure id, face id, instance id)
    frame.ts           deterministic frame(t) for export: same input, same pixels
                       (no wall clock, seeded everything)
    budget.ts          live counts: draw calls, triangles, texture MB vs the preset
  worker/
    worker.ts          compile, checks, zones → typed arrays (transferable);
                       Basis encode; never touches the DOM
    api.ts             promise wrapper the web app uses
  export/
    video.ts           frame-by-frame render → WebCodecs VideoEncoder → MP4 (M5)
    stills.ts          PNG per camera at chosen size
    gltf.ts            three's GLTFExporter (M5), for Blender
    siteplan.ts        top-down plan with dimensions and brand faces → PNG/PDF
  index.ts
set-engine/test/       vitest per module (node env; compile and checks need no GPU)
set-engine/bench/      reference scenes: stage+900, festival 20k, street 30 shops;
                       counts draw calls, triangles, texture MB against the budgets
```

### 4.1 Performance budgets (laptop with integrated GPU)

Draw calls ≤ 300 · triangles ≤ 2 M · texture memory ≤ 256 MB (512 desktop) · 60 fps
editing, never below 30 · first view of a saved set ≤ 3 s · no main-thread task over
50 ms. Phase 1 alone: ≤ 50 draw calls for 100 boxes. `bench/` fails CI on counts
(hardware-independent). A manual fps check on one reference laptop happens before
each release.

Measured on the pitch demo, for scale: 1,838 people in 3 draw calls (684 k
triangles); the whole scene 114–134 draw calls, 735 k triangles, 11–43 MB of textures.

### 4.2 The plan language (what Claude writes)

JSON, validated by `set-plan.schema.json`, relative by design:

```jsonc
{ "structure": "popup_shop", "grid_m": 0.5, "footprint": [12, 8],
  "parts": [
    { "id": "frame",  "op": "columns", "every_m": 4, "on": "edge", "height": 3.2, "join": "beams" },
    { "id": "f1",     "op": "deck", "on": "frame", "thick": 0.2 },
    { "id": "f2",     "op": "deck", "at": 3.2, "setback": { "front": 2 } },
    { "id": "stairs", "op": "stairs", "from": "ground", "to": "f2", "corner": "back-left", "width": 1.2 },
    { "id": "walls",  "op": "panels", "between": "frame.columns", "except": ["f1.front"] },
    { "id": "rails",  "op": "rails", "on": "f2.open_edges" },
    { "id": "roof",   "op": "canopy", "over": "f2", "overhang": 0.5, "slope_deg": 5 } ],
  "faces": [ { "id": "fascia", "on": "f2.front_beam", "surface_kind": "fascia" } ] }
```

There are about 15 ops in v1. A new op means a schema change, a compile case, a
check case and a test vector, so the language grows on purpose.

---

## 5. `web/src/set/` and the canvas wiring (M2, M3 UI parts)

### 5.1 A new node kind: the files it touches (from the map of the code)

- `web/src/canvas/core/nodes.ts`: `NodeKind` + `set`, a `NODE_REGISTRY` row (tag, `generates: false`, `opensEditor: true`, port).
- `web/src/canvas/nodes/nodes.ts`: `CARD_KINDS`, `cardOf`, `endOf`, `WORD`, `newEntity`, `placeNode`, `createNode`, `isEmptyNode`, `docEnd`.
- `CardKind` is declared three times (`canvas/nodes/cardChrome.ts`, `canvas/selbar/selbar.ts`, a different shape in `ui/chrome/Bar.tsx`). **First, unify it into one exported type** (a small refactor PR), so `set` is added once.
- `web/src/canvas/nodes/cards.tsx`: `SetCard` (preview from the active camera's view picture, refs-in count, phase badge), a `NodeCard` case. `canvas/boards/layout.ts` `CARD_SIZE`.
- `web/src/canvas/nodes/NodeLayer.tsx`: `open()` for set; the double-click already routes through `cardOf`.
- `web/src/canvas/chrome/CanvasChrome.tsx`: the + Node menu row; `ui/chrome/Bar.tsx` `NodeIcon`.
- `canvas/selbar/selbar.ts`: card actions (Open, Send views to…, Render clip).
- `canvas/sync.ts` `NODE_KINDS`; `doc/remove.ts` `removeSet` (and its refs' links); `canvas/nodes/make.ts` `inWay`; `doc/gc.ts`; `model/scope.ts` (a set in scope gives its views); `ui/sendRows.ts`, `ui/chrome/fit.ts`, `ui/tray.ts`.
- Rooms: `doc/ui.ts` `StageName` + `set`, `ProjectUi.openNode`; `app/route.ts` (`StageRoute`, `parseRoute`, `routeFor`) so a set has a URL; `App.tsx` lazy-loads the room with Suspense. three.js stays out of the main bundle, like the canvas engine (`canvas/adapter/index.ts` dynamic import).
- Links: `canvas/core/links.ts` `LINK_TABLE` rows and `REFUSALS`, with spec words; `contracts/examples/links.json` cases shared with check.py and clan-store.

### 5.2 `web/src/set/`

```
set/
  SetRoom.tsx           layout: linked refs · kit · plan | viewport | inspector
  viewport/
    Viewport.tsx        mounts set-engine; resize; context-lost → rebuild from doc
    tools/              select, move/rotate/resize (gizmo), measure (two-point
                        scale), surface, camera; keyboard map
    overlay/            labels, warnings, handles (SVG over the canvas)
  panels/
    Linked.tsx          refs with role chips and where each is used
    Kit.tsx             catalogue, drag a prefab in
    Inspector.tsx       per selection: structure / face / zone / camera
    Surfaces.tsx        brand surfaces, fit status, sharpness, crop warnings
    Dressings.tsx       Classic / Zero / + New, side-by-side compare
    Phases.tsx          box → approved → building → built, approve, back to box
    Checks.tsx          check results, click to show the failing part
    Cameras.tsx         saved views, send to Storyboard
    Budget.tsx          the stats chip: draw calls, triangles, texture MB
  link/
    chooser.ts          deterministic role guess (see 5.3)
    Chooser.tsx         the 1–4 popup, name field, Enter to link
  agent/
    loop.ts             set_plan rounds: plan → worker compile+checks → views →
                        next round with failures; max 3 rounds; cancel
    bar.tsx             the Claude bar: prompt, live log, stop
  jobs.ts               submit set_plan / generate(surface) / uploads; purposes
                        in model/purpose.ts; landing in jobs/handlers.ts +
                        jobs/wire.ts
  makeFor.ts            "Make for this…": brief from the face (kind, size, px,
                        aspect), generate, land as a ref with made_for, link it
  views.ts              camera → PNG → relay.upload → ref (role layout, key
                        set_<camera>) → link set → storyboard
  clips.ts              export video → relay.upload(video/mp4) → generation →
                        Edit room V1 item (source.asset)
  doc.ts                read/patch sets[id]; pins written when a person moves
  state.ts              room UI state (selection, tool, phase filter)
```

### 5.3 Naming on link (deterministic, no chat generation)

`link/chooser.ts`, a pure function with a test table:

1. **Name first:** `web/src/lib/names.ts` parses the ref name; a word table maps
   words to roles (`map|plan|site` → site_map, `texture|tile|wood|deck|floor` →
   texture, `banner|poster|artwork|logo|key_visual` → artwork). A match links at
   once, with a toast saying why.
2. **Otherwise, image facts** (computed in the worker from pixels and metadata):
   square and seams match → texture; large and pale with thin lines → site_map; text
   detected or brand colours → artwork; else reference. The best guess is option 1;
   there are always 4 options, in a fixed order.
3. **The name field** is pre-filled via `suggestName` / `putNamedRef`
   (`lib/names.ts`) using the key pattern; Enter links and renames.

No model call, so it answers in under 50 ms and gives the same suggestion every time.

---

## 6. Relay (M3, M4; `set_render` in M7)

### 6.1 `set_plan` (Claude, no maker)

- `relay/service.py`: `QUOTA_CLASS`, `BUILT_OPS`, `NO_DIRECTOR_OPS`/`crew_for` as
  fits Claude-only ops, `create_job` with `_check_set_plan`, a `_dispatch` branch to
  `_run_set_plan`.
- `relay/set_plan.py` (new): prompt assembly and output handling.
  - **Prompt:** the brief, linked refs (names, roles, sizes), the kit catalogue,
    surface kinds, the current set state (boxes, pins), the phase, and the previous
    round's check failures with view pictures.
  - **Output:** validated against `set-plan.schema.json` (layout patch in phase 1,
    a plan per structure in phase 2, dressing rules in phase 3). Invalid output is
    retried once with the schema error, then failed with `invalid_output`.
- **Stateless per round.** The browser runs the loop (`set/agent/loop.ts`): the
  compiler and checks are TS, so they run in the worker, and the failures go back in
  the next job. The relay never has to run the compiler, and Python has no copy of
  it to keep in step.
- Uses the existing Claude allowance (`allow.claude`, spend-policy), the trace line
  and attribution (`clan-store/src/attribution.ts`).
- Tests: `relay/tests/test_set_plan.py` with recorded prompts and outputs; the mock
  returns fixture plans from `contracts/examples/set-plan.*.json`.

### 6.2 `generate` with a surface

- `JobInput.generate.surface = { kind, seamless, px_per_m, size_m }` shapes the
  prompt (aspect, pixel size, "seamless tile, no text" or "poster with lettering")
  and picks the model from `contracts/image-model-guide.json`: Seedream 5.5 for
  tiles, Ideogram 4.5 for lettering, Gemini 3 Pro for artwork around a logo.
- The agency allowlist is respected through `_maker_on` / `withAllow`: with a
  maker off, fall back as the code already does for Ideogram.
- **Logos are never generated.** The logo is a reference for placement only. After
  generation the client's logo file is composited exactly. The composite step
  reuses `relay/layercompose.py` ↔ `web/src/layers/compose.ts` and their shared
  vectors.
- Post-processing is free and runs in the browser worker: seam repair, normal and
  roughness, mip levels, KTX2. The result lands as a ref with `made_for`
  (set, face) and the link role `made_for`.

### 6.3 `set_render` (M7, later, an infrastructure decision)

The relay runs on ECS with no GPU. A server render would be Chromium with SwiftShader
on CPU: about 1 s a frame at 1080p, so a 15 s clip takes 6–8 min. That's fine as a
background job, but it needs a bigger task size or a separate render service, which
means `infra/` changes that only a person applies. M5 renders in the browser first
(GPU, WebCodecs, frame by frame, so smoothness doesn't depend on live fps). M7 adds
the relay render for long or batch renders and for people on weak machines.

### 6.4 The Edit room

- Rendered clips go up through `relay.upload` (`web/src/relay/types.ts`) and become a
  generation. **Add a generation kind `set_render`** (meaning "rendered from a
  set"), because `upload` means "footage a person brought".
- `_run_timeline` already accepts our uploaded assets.
- The rooms skip `upload` and `render` generations today (`rooms/model.ts`,
  `rooms/boxModel.ts`); they must show `set_render`.
- The Bin gets a "From Set" filter (`rooms/Bin.tsx`).

---

## 7. Milestones (one feature record each, one PR into develop each)

| # | Record (slug) | Contents | Depends on | Rough size |
|---|---|---|---|---|
| M0 | `set-contracts` | §2 all contract changes, examples, check.py, mirrors in types.ts and clan-store | n/a | 3–4 days |
| M0b | `card-kind-unify` | One `CardKind` type in place of three (refactor, no behaviour change) | n/a | ½ day |
| M1 | `set-engine` | Package, kit bricks, plan language + compiler + checks, phase 1 boxes, instanced renderer with chunks, worker, picking, budgets + bench, CI step | M0 | 2–3 weeks |
| M2 | `set-node` | Canvas card, + Node, links + chooser, room shell, phase 1 editing (select/move/resize/pin, measure, site map, faces, artwork at low res), doc glue, collab | M0, M0b, M1 | 2 weeks |
| M3 | `set-agent` | `set_plan` op; phase 1 layout; phase 2 brick planning loop with checks and views; generators; save as prefab; phase states and approvals | M1, M2 | 2 weeks |
| M4 | `set-dressing` | Media licence tier (owner approval); CC0 library (≈ 50 materials, 30 decals, 6 HDRIs) as KTX2; streaming + budget; Surface tool; decals; lights; crowd LOD + shader animation; prop rules; dressings; `generate` with surface; Make for this | M3, licence approval | 3 weeks |
| M5 | `set-output` | Cameras → Storyboard refs; browser MP4 (WebCodecs) → upload → Edit room; stills; glTF; site plan PDF | M2 (cameras), M4 for dressed output | 1½ weeks |
| M6 | `motion-cards` | Title, end and in-between cards from set scenes and type, into the timeline. Shares with `ad-end-card` | M5 | 1 week |
| M7 | `set-render-relay` | Server render + infra (a person applies Terraform) | M5 | 1–2 weeks + infra |

The sizes are rough, for agent-written code with owner review, one PR at a time.
M1 and M2 together are the first usable thing: you lay out a set by hand on a real
site map with brand faces. M3 makes Claude useful, and M4 makes it look like the
pitch.

---

## 8. CI and checks

- `/.github/workflows/ci.yml`, job `production-tool`: add "Set engine
  lint/test/bench" next to the canvas-engine step.
- `/scripts/check.sh`: add `production-tool/set-engine/*` to the path map (like
  canvas-engine: production-tool and frontend) and to the parallel runs.
- `contracts/check.py`: the new schemas, the kit, the surface kinds, the link rows.
- Licence gate: `three`, `three-mesh-bvh` and the muxer (MIT; MPL-2.0 only if
  unmodified); the Basis encoder wasm (Apache-2.0); the media tier in M4.

## 9. Test plan

- **set-engine (vitest, node):**
  - compile and check every example plan;
  - golden instance counts per prefab;
  - generators are deterministic: the same seed gives byte-identical output;
  - the chooser table, fit maths, streaming level choice.
- **Bench:** the three reference scenes against the budgets, failing CI on counts.
  A texture swap loop (500 swaps) shows GPU memory back to baseline.
- **Contracts:** examples valid and invalid; link rows shared by check.py,
  clan-store and `links.test.ts`.
- **Relay (pytest):**
  - `set_plan` validation, retry and failure;
  - generate-with-surface prompt shape;
  - the logo composite through the shared layercompose vectors.
- **Web (vitest + happy-dom):** card, chooser, inspector, pins written on move,
  removal and GC keeping set assets.
- **e2e (Playwright, SwiftShader works headless):**
  - add a Set, link 3 pictures (one through the chooser), open the room;
  - move a box and see the pin;
  - send views to the Storyboard;
  - render a 2 s clip and find it in the Edit room.
- **Visual:** deterministic `frame(t)` renders of the reference scenes compared by
  perceptual hash with a tolerance (not exact pixels, since GPUs differ).

## 10. Rework risks and how the plan avoids them

| Risk | Avoided by |
|---|---|
| Storing meshes or one object per thing in the document | Plans, rules and choices only; compiled output is rebuilt (§3) |
| Brick-by-brick placement by Claude, which goes wrong at scale | A relative plan language plus a compiler plus checks; Claude edits plans (§4.2) |
| Compiler logic in two languages drifting apart | The compiler and checks live only in TS (worker); the relay validates shape only, through the shared schema (§6.1) |
| PNG texture library re-imported later | KTX2 with mips from day one (§4 textures) |
| CPU crowd animation hitting a wall | Shader animation and levels of detail in M4, with the hooks in M1 |
| `CardKind` drift (three copies) | Unify first (M0b) |
| A server render nobody can run | Browser render first; the server render is a separate, explicit infra decision (M7) |
| Generated logos | Never; exact composite through the shared layercompose path |
| Silent performance slips | Bench budgets fail CI; the budget chip in the room |
| Phases forcing whole-set rebuilds | Phase state per structure; dressing kept on faces through "back to box" |

## 11. Decisions the owner needs to make

1. **Open the records** (M0, M0b, M1 to start) and approve each design before code.
2. **Media licence tier:** allow CC0-1.0 and CC-BY-4.0 media (textures, HDRIs, decals).
3. **Render location:** browser first (M5), with the server render later (M7, infra)?
4. **Who can approve phases:** anyone on the project, or named roles?
5. **Claude cost for `set_plan`:** the allowance and the model per phase (a lighter
   model for layout, the strongest for brick plans?).
6. **The starter kit:** about 15 bricks, 12 prefabs and 6 generators (stage, tower,
   bar tent, stall, shop front, street) for the first release. Agree the list.

---

## 12. Additions (after review): drawing, camera, Sites, and the hand-over to Runway

### 12.1 Describe it or draw it (M2, with M3 for Claude's part)
- Room tools: **Box** (rectangle, then drag up for height), **Line** (barrier, fence, path, truss run), **Area** (crowd, grass, plaza, keep-out), **Point** (prop, light, camera spot, tree), **Freehand** (strokes recognised as rectangles, lines or circles).
- A label picks the kit kind through the same deterministic word table as the link chooser (`set/link/chooser.ts`). No model call.
- Describing: Claude turns the text into boxes and keeps anything already drawn (pinned).
- A canvas `sketch` linked as `layout` is read by Claude as a plan (M3).
- Pictures dropped into the room become canvas picture cards, already linked.

### 12.2 Camera modes (M1 engine, M2 UI)
Orbit (default; F frames the selection) · Fly (WASD, mouse look, Q/E, Shift) · Walk (WASD at 1.7 m, stays on the ground) · Top (plan view, north up). Tab cycles. Any view can be saved as a camera.
Files: `set-engine/src/render/controls/{orbit,fly,walk,top}.ts`, `web/src/set/viewport/keys.ts`.

### 12.3 Sites: custom maps (M2 flat; slopes later)
- A new document map `sites[site_…]`, so a set refers to a site and a site can host many sets.
  - Fields: outline polygon and size; `underlay` (ref, scale, north, anchor); `areas[]` (polygon + material id); `paths[]` (polyline + width + material); `keepouts[]` (box or polygon, kind: tree, building, fence, gate, power); `heights` (absent = flat).
- A site library: save and reuse ("Parklands main field").
- The checks refuse building on keep-outs.
- Sources:
  - blank ground;
  - a linked plan scaled by two points;
  - a saved site;
  - OpenStreetMap later: ODbL needs licence approval and an allowed host.
  - Google or Apple imagery is not allowed (their terms).
- Files:
  - `contracts/site.schema.json`, plus `linkEndpointKind` `site` if sites are canvas-linkable;
  - `set-engine/src/site/{ground,areas,paths,keepouts}.ts`;
  - `web/src/set/site/SiteEditor.tsx`.

### 12.4 Phase 1 editing and the hand-over to phase 2
- Place, delete, duplicate, move, rotate, resize, snap, measure, undo and redo (yjs undo manager).
- Everything a person sets is pinned.
- "Build phase 2" with an optional prompt sends `set_plan` the boxes, pins, the site, refs by role, the prompt, and top plus three-quarter views. Pinned things and box limits are enforced by the checks.

### 12.5 New milestone M5b `set-to-video`: from the set to a Runway video (about 2 weeks, after M5)

**Two ways, both using existing ops:**

- **A. Video-to-video restyle (default for continuous moves):** `clip_edit`.
  - Seedance 2.5: ≤ 30 s, up to 30 refs.
  - Aleph 2: ≤ 30 s, up to 5 keyframes, no refs.
  - Kling O3 Pro: ≤ 10 s, 4 refs.
  - Gemini Omni Flash 1.1: ≤ 10 s, 5 refs.
- **B. Keyframes, then image-to-video (hero shots):** `frame` for the restyled stills, then `clip` with first and last frames (Veo 3.1, Kling 3.0), 4–8 s each, chained.

**Passed from the set (blocking):**
1. A guide video of the camera move (phase 2 or 3 render, at the target aspect and length).
2. Keyframes at chosen seconds, restyled first with `frame` and the style refs.
3. A prompt built from set data (`set-engine/src/export/prompt.ts`, deterministic): contents and sizes, time of day, crowd, camera move, style words, the rule to keep geometry and motion.
4. Segments for the model's limit, each piece's last restyled frame keying the next.

**Passed from the references:** style, location, material, lighting, brand (logo, key art), wardrobe. Chosen by role, strongest first, capped per model (`web/src/set/video/refs.ts`).

**Logo step:** the set renders, for our own use, a depth pass and a surface-ID pass, plus each brand surface's corners per frame. After Runway, stitch warps the exact artwork onto those quads and masks occluders with depth (`stitch/logolock.py`, test vectors shared with `set-engine/src/export/surfaceTrack.ts`).

**Style switch:** realistic, claymation or another style changes only the style refs and words. The same guide video can be restyled into many looks.

**Contract changes:**
- `clip_edit` accepts a `set_render` generation as its source.
- `JobInput.clip_edit.guide` carries keyframe seconds.
- The Edit room shows `set_render` clips and their restyles as takes of one shot.

**Rough cost, 15 s at 720p:** Omni Flash ~$1.70 · Kling O3 Pro ~$2.55 · Aleph 2 ~$4.20 · Seedance 2.5 ~$6.75, plus ~$0.20 per restyled keyframe.

**Files:**
- `web/src/set/video/{SendToVideo.tsx, plan.ts, segments.ts, refs.ts}`
- `set-engine/src/export/{passes.ts, surfaceTrack.ts, prompt.ts}`
- `relay/service.py` `_check_clip_edit` (source kinds)
- `stitch/logolock.py` and tests
