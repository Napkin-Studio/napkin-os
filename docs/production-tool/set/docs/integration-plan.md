# Set: how it plugs into napkin-os (integration plan)

Read-only mapping of the repo at `claude/funny-meitner-499bpj`, HEAD `bb0c71a` (2026-12-12, after #467).
Paths are relative to the repo root unless they start with `production-tool/`-relative shorthand `pt/`
(= `production-tool/`). Line numbers are as of that commit. Nothing in the repo was changed.

Sources read: `CLAUDE.md`, `napkin-studio.clan` (read with the repo's own `target/release/clan` 1.2.1:
`clan read data`), `features/README.md`, `features/feature.schema.json`, `scripts/feature`,
`.github/workflows/ci.yml`, `.github/workflows/deploy*.yml`, `scripts/check.sh`, `licences/*.toml`,
`scripts/licences/check.py`, `docs/contracts/`, `pt/contracts/*`, `pt/web`, `pt/relay`, `pt/stitch`,
`pt/clan-store`, `pt/canvas-engine`, `Dockerfile`, `infra/envs/hackathon/lambda.tf`,
`crates/napkin-web/src/production.rs`; the build plan `set-build-plan.md`; the prototype
`prototype/engine/*` and `CONTRACT-c6.md`.

Measured here (not guessed):
- The prototype's compiler, checks and proposals run in plain Node with no DOM: `compile(v2)` 152 ms,
  `compile(v1)` 77 ms, `applyProposal` on v2 42 ms (Node 22, `prototype/engine/plan.js`, no atlas).
- Headless Chrome with `--use-angle=swiftshader --enable-unsafe-swiftshader` gives WebGL2 on SwiftShader
  (renderer string "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)))"). `runPlan(v2)` builds in
  0.40-0.46 s; a shot plus pixel read at 1600x900 takes 0.16-0.69 s (36 draw calls, 0.28-1.03 M triangles).
- three 0.181.2 (MIT): `three.core.min.js` + `three.module.min.js` = 735 KB raw, about 187 KB gzip.
- The prototype's `fonts/Geist.ttf` and `fonts/GeistMono.ttf` are byte-identical to the repo's
  `fonts/Geist/Geist[wght].ttf` and `fonts/GeistMono/GeistMono[wght].ttf` (sha256 73894e04… and d00e590b…),
  which `licences/fonts.toml:146-159` already pins.

---

## 1. Verification of set-build-plan.md §2-§8 and §12

Legend: **TRUE** (still so), **CHANGED** (true once or in part; what holds now), **WRONG**.

### §2 Contracts

| Claim | Verdict | Evidence |
|---|---|---|
| All additive, `contract_version` stays "3" | TRUE | `pt/contracts/common.schema.json:7` (`"const": "3"`); README items 30-32 (`pt/contracts/README.md:146-148`) are the additive precedent |
| `linkEndpointKind` gains `set` | TRUE (needed) | enum at `common.schema.json:370`; mirrored `pt/web/src/contracts/types.ts:179`, `pt/clan-store/src/integrity.ts:29-32` (`ENDPOINT_MAP`) |
| `refRole` gains `site_map`, `artwork`; `texture`, `layout`, `other` exist | TRUE | `common.schema.json:292`; table at `:296`; `check.py:375` and `pt/web/src/contracts/contracts.test.ts:83` assert the table covers the enum. Also mirror `REF_ROLES` in `types.ts` |
| `linkRole` gains `made_for` | TRUE (needed) | `common.schema.json:386` |
| `linkRule.rules` rows ref→set, brand_clan→set, set→storyboard, set→shot | TRUE (needed) | `common.schema.json:393`; read by `pt/web/src/canvas/core/links.ts` (LINK_TABLE :53, REFUSALS :164), `integrity.ts linkRuleFor`, `check.py:333-339` over `examples/links.json` |
| `op` gains `set_plan`; `opQuotaClass` rows | TRUE | `common.schema.json:489`, `:533` (a `const` table) |
| New `set.schema.json` like `layer-stack.schema.json` | TRUE pattern | `document.schema.json:256` `layer_stacks` is a `$ref` into `layer-stack.schema.json` |
| New `set-plan.schema.json` validated by relay in Python, compiled by TS | CHANGED | the prototype's validator is a custom table (`prototype/engine/validate.js:11-151`, `SCHEMAS`, `LIMITS`, `canon`), not JSON Schema; one must be generated from the other (see §4) |
| `set-kit.json` (bricks, prefabs, generators) | CHANGED | the prototype has no brick catalogue: its kit is `prefabs.js STRUCTURES` (stage, arch, wheel, stall, shop, toilet_block, tent, led_wall, banner/sign, deck, prop, ride, line_array, giant_can; `prefabs.js:235`) plus generator kinds in `validate.js` `G` (stall_grid, shop_row/stall_row, row, pole_row, fence, banner_row, bunting, path, crowd_zone, queue, walk, seated, table_rule, tree_scatter). A catalogue file would be generated from those |
| `surface-kinds.json` | CHANGED | the prototype's surfaces are art slots per kind (`artOf('led','tower')`, `'fascia'`, `'face'`, `'label'`, `'banner'`, fence `wrap`), `validate.js:117-131` |
| `document.schema.json`: `sets` optional map, prefix `set_`, `maxProperties`, outside `required` | TRUE | pattern: `format_sets` `:275` (`^fset_…$`, `maxProperties: 64`); `required` list `:378` |
| `patch.schema.json` `$defs.entity` + `set` | TRUE (name is the map: `sets`) | `patch.schema.json:7` enumerates map names (`layer_stacks`, `stack_layers` added by README item 32) |
| `relay-api.schema.json` `JobInput.set_plan`, `Job.set_planResult` | CHANGED (naming) | `JobInput` (`:914`) and `Job` use camelCase blocks: `editPlan`, `sizePlan`, `document`, `layers`. Use `JobInput.setPlan` and `Job.setPlan` |
| `generate` input gains optional `surface` | TRUE (needed) | no `surface` today |
| `config.schema.json` routing default `set_plan: []`, flag `set` answers `flag_off` like `layers` | TRUE | flags `:86-99` (`layers` default false, "a delayer job answers flag_off"); routing default `[]` for no-provider ops (`shot_list`, `stitch`, `cutout`, `read`) `:9` |
| `capabilities/runway.json`, `mock.json`: `ops.set_plan` (no models) | WRONG | no-provider ops are not on the sheets: neither sheet has `shot_list`, `write` or `read` (sheet ops: generate, view, frame, region_edit, frame_edit, clip, clip_edit, clip_patch, upscale, resize, cutdown, delayer) |
| `cost-model.json` scenario lines | TRUE (optional) | keys: scenarios, expected, placeholders… |
| `contracts/examples/` new cases, `links.json` rows | TRUE | 118 examples; `links.json` shared by `check.py:333`, `links.test.ts:8,247` |
| `check.py` validates new files and rule rows | TRUE | `check.py:256,276` (example globs per schema) |
| Mirrors: `types.ts` (`LINK_ENDPOINT_KINDS`, `OPS`, `EntityMaps.sets`, `MAP_NAMES`) | TRUE | `types.ts:179,222,1126,1164` |
| Mirror `web/src/contracts/load.ts` (`OP_QUOTA`) | WRONG (no edit) | `load.ts:49` reads `common.$defs.opQuotaClass.const` at runtime; the schema change carries it. Same for the relay: `service.py:140` `QUOTA_CLASS = dict(_COMMON["opQuotaClass"]["const"])` |
| `clan-store/src/types.ts` (`LAYER_MAPS`) | TRUE pattern | `types.ts:19` optional maps "not made with a new document… checked like every map"; `integrity.ts:96` iterates `[...MAP_NAMES, ...LAYER_MAPS]` |
| `clan-store/src/integrity.ts` `ENDPOINT_MAP` | TRUE | `integrity.ts:29` |
| regenerated `validators.gen.js`, `app-template.gen.ts` | TRUE, and more | `pt/clan-store/scripts/precompile-validators.mjs`, `make-app.mjs`. Missed: `app-template.gen.ts` is read by `crates/napkin-host/tests/frame_templates.rs:111` and `crates/clan-sdk/examples/make_production.rs:62`, so a contract change reaches the rust suite |
| Missing from the plan: `customdata.schema.json` | (omission) | every node a document entity owns carries `{kind, id}` (`customdata.schema.json` oneOf: …`document`, `brief`, `format_set`; example `examples/customdata.format_set.json`). A Set card needs a `set` variant. (`brand_clan` went without one: drift, not a model to copy) |
| Licences: tiers for packages, fonts, weights, binaries; none for media | TRUE | `licences/` holds `policy.toml`, `fonts.toml`, `weights.toml`, `binaries.toml` only |

### §3 Document model

| Claim | Verdict | Evidence |
|---|---|---|
| Store plans, rules, choices; never meshes; bytes by sha in `assets` | TRUE | matches contract 3 ("bytes are never inline"), and the prototype (plans are 4-6 KB JSON: v2 4,210 bytes, 29 items) |
| The `sets[set_…]` shape: `structures{box, openings, faces, state, plan: {prefab|asset}}`, `zones`, `surfaces`, `dressings`, `materials`, `props`, `lights`, `cameras`, `phase_approvals` | CHANGED | the working engine's document is a different shape: `{ name, version, site:{w,d,use,…}, items:[{id, kind, at, yaw|face, pinned, art{slot:{text,sub,bg,image,fit…}}, …}], cameras:[{name,pos,look,fov}|{plan:true}|{attach}] }` (`prototype/engine/plans.js:9-55`, `validate.js:111-160`). Pins are `item.pinned` (true or a list of `pos/at/rot/rot_deg/yaw/size`, `validate.js:155-160`); proposals are `{base_version, set, add, remove}` (`plan.js:1093-1101`). Phases, box states and brick plans do not exist in the engine |
| A structure's custom plan is a JSON asset | WRONG for today's contracts | `common.schema.json` `mime` has no `application/json`; `InputMime` is png/jpeg/webp/mp4 (`types.ts:244`); and there is nothing to store: plans are small and inline |
| `sets` small enough to patch and edit together (yjs) | WRONG premise | entities never go into the CRDT: "Entities never go into the CRDT (overhaul-plan §8)", fields are last-writer-wins per leaf with `field_v` (`pt/contracts/collab.md:19-26`); live text only is Yjs |
| `web/src/doc/gc.ts` keep-alive roots | TRUE | `gc.ts:18-40` `roots()`; layer stacks were added the same way (`:35-37`) |
| Integrity in `clan-store/src/integrity.ts` and `check.py` | TRUE | as above |

### §4 Package

| Claim | Verdict | Evidence |
|---|---|---|
| `production-tool/set-engine/`, TS, vitest, bench, like `canvas-engine/` | TRUE as a pattern | `pt/canvas-engine/package.json` (`lint: tsc --noEmit && eslint .`, `test: vitest run`, `bench`), `vitest.config.ts` (node env), `eslint.config.js` (import boundaries) |
| Dependencies `three` and `three-mesh-bvh` | CHANGED | the prototype uses only `three@^0.181.2` (`prototype/package.json`); picking and occlusion are its own (`plan.js:971 occlusion`). `three-mesh-bvh` is not needed for M1 |
| Module tree (kit/bricks, plan/language, relations, layout/boxes, surfaces, textures/stream, ktx2, render/…) | CHANGED | the prototype's modules are different (see §3 port map). `three.js` is not used anywhere in the repo today (no `three` in any `package-lock.json`, no `from 'three'` under `app/` or `pt/web/src`) |
| Compile in a Web Worker, draw on the main thread | CHANGED | possible, but the prototype runs compile on the main thread in ≤8 ms slices (`plan.js:35-45 compileAsync`, `:1214 applyProposalAsync`) and calls the DOM-bound atlas inside compile (`plan.js:92-149, 317-351, 939`). A worker needs the art pass split out first (§3) |
| §4.1 budgets ≤300 calls, ≤2 M tris, ≤256 MB textures | TRUE | `prototype/engine/run.js:22` `BUDGET = { calls: 300, tris: 2e6, texMB: 256, refH: 1080 }` |
| §4.2 plan language (columns/deck/stairs/panels/rails/canopy, ~15 ops) | WRONG for the engine that exists | the plan language that was built and red-teamed is the site-item language above (14 structure kinds, 14 generator/rule kinds) |

### §5 Canvas wiring

| Claim | Verdict | Evidence |
|---|---|---|
| `canvas/core/nodes.ts`: `NodeKind` + `NODE_REGISTRY` row | TRUE | `nodes.ts:13-17`, `:51-77` |
| `canvas/nodes/nodes.ts`: `CARD_KINDS`, `cardOf`, `endOf`, `WORD`, `newEntity`, `placeNode`, `createNode`, `isEmptyNode`, `docEnd` | TRUE, but only for CardKinds | `nodes.ts:29,40,111,343,346,367,398,428,452`. A non-CardKind node (brief, document, brand_clan, format_set) is added only to `endOf` (`:121-129`) and `docEnd`; it never enters `CARD_KINDS` |
| `CardKind` declared three times | TRUE | `canvas/nodes/cardChrome.ts:12`, `canvas/selbar/selbar.ts:12` (same union), `ui/chrome/Bar.tsx:23` (`NodeKind` with frame, sound) |
| `cards.tsx` `SetCard`; `boards/layout.ts` `CARD_SIZE` | CHANGED | `CARD_SIZE` is `Record<CardKind,…>` (`layout.ts:20`). The template node (format_set) draws its card in its own layer (`pt/web/src/campaign/ArtDirectorLayer.tsx`, mounted in `canvas/CanvasMount.tsx:103`), sized by `campaign/card.ts` |
| `NodeLayer.tsx` `open()`; double-click routes through `cardOf` | CHANGED | `open()` (`NodeLayer.tsx:89-95`) handles CardKinds only (sets `ui.stage`); the Art Director opens through its own store, `campaignSheet.openDirector` (`campaign/sheet.ts:36`, called at `ArtDirectorLayer.tsx:83,94,118`) |
| `CanvasChrome.tsx` + Node row; `Bar.tsx` `NodeIcon` | TRUE | `CanvasChrome.tsx:129` `NewNode`; `Bar.tsx:26` |
| `selbar/selbar.ts` card actions | TRUE | `ActionId` `:38-40` |
| `canvas/sync.ts` `NODE_KINDS` | TRUE | `sync.ts:48` (script, storyboard, video, brief, brand_clan) |
| `doc/remove.ts` `removeSet` | TRUE pattern | `removeBrandClan` `:346`, `removeBrief` `:357` |
| `canvas/nodes/make.ts` `inWay` | TRUE | `make.ts:33` |
| `model/scope.ts` | TRUE | `scope.ts:117,127-129,329` |
| `ui/sendRows.ts` | TRUE | `sendRows.ts:15,38` |
| `ui/chrome/fit.ts` | CHANGED | only per-stage chrome budgets (`fit.ts:57`), relevant only if the room becomes a stage |
| `ui/tray.ts` | WRONG | no such file (the tray is `ui/JobTray.tsx`, `ui/MakeTray.tsx`) |
| `doc/ui.ts` `StageName` + `set`, `ProjectUi.openNode` | TRUE if a stage | `ui.ts:22` (`'character' \| 'storyboard' \| 'video'`), `:85` |
| `app/route.ts` `StageRoute`, `parseRoute`, `routeFor` | TRUE if a stage | `route.ts:19,38,111` |
| `App.tsx` lazy-loads with Suspense; three.js out of the main bundle like `canvas/adapter/index.ts` | TRUE | `App.tsx:23-25,81,87`; `canvas/adapter/index.ts:11-13` |
| `canvas/core/links.ts` `LINK_TABLE`, `REFUSALS`; `examples/links.json` shared | TRUE | see §2 |
| §5.3 `lib/names.ts` `suggestName` / `putNamedRef` | TRUE | `names.ts:117,142` |
| §5.2 `jobs.ts` landing in `jobs/handlers.ts` + `jobs/wire.ts`, purposes in `model/purpose.ts` | TRUE | `model/purpose.ts:22-68` (union; the document stores `purpose` as a free string ≤200, `document.schema.json` `job.purpose`) |

### §6 Relay

| Claim | Verdict | Evidence |
|---|---|---|
| `service.py`: `QUOTA_CLASS` | CHANGED (no edit) | derived from the schema, `service.py:140` |
| `BUILT_OPS` | TRUE | `service.py:206-207` |
| `NO_DIRECTOR_OPS` / `crew_for` "as fits Claude-only ops" | WRONG home | `NO_DIRECTOR_OPS` (`:216`) is for paid ops whose job is the picture; Claude-only ops are `INTERNAL_OPS = {"shot_list","stitch","write","read"}` (`:142`). `crew_for` TRUE (`:256`), mirrored by `pt/clan-store/src/attribution.ts:68` (`crewFor`) and `common.schema.json:153` `crewId` |
| `create_job` with `_check_set_plan`, `_dispatch` → `_run_set_plan` | TRUE pattern | `create_job` `:1169`, `_dispatch` `:1628`; the `read` op's checks are inline (`:958` Claude off → `not_allowed`; `:1180` input shape), dispatch `:1636`, runner `_run_read` `:2547` |
| `relay/set_plan.py` prompt + output, retry once, `invalid_output` | TRUE pattern | per-step modules with versioned prompts: `docread.py` (`PROMPT_VERSION = "doc_read.v1"` `:31`, `make()` `:198`), `editplan.py`, `sizeplan.py` (`output_schema()` `:195`, `PassthroughPlanner`, `settle()` `:490`), prompts in `relay/prompts/*.vN.md`, evals in `relay/eval/`, try scripts in `relay/scripts/` |
| Stateless per round; browser runs the loop | TRUE and forced | each POST /jobs runs in one Lambda (`service.py:143-150`); Claude steps get `ROOM_S = 52.0` (`director/director.py:73`) or the Lambda's remaining time; the relay Lambda timeout is 120 s (`infra/envs/hackathon/lambda.tf:129-136`) |
| `allow.claude`, spend policy, trace, attribution | TRUE | `service.py:958`, `SPEND_POLICY` `:124`, `jobtrace.trace(...)` `:2588` |
| Tests `relay/tests/test_set_plan.py`; mock fixture plans | TRUE pattern; two mocks | the relay's passthrough (offline) and the web's in-browser `MockRelay` (`pt/web/src/relay/mock.ts:470-492` branches per op) both need `set_plan` |
| §6.2 `generate` with surface picks Seedream 5.5 for tiles, Ideogram 4.5 for lettering | WRONG today | the sheet's `generate` runs only `gemini_image3_pro` and `gemini_image3.1_flash`; `seedream5.5` and `ideogram_4_5` are on `resize` (and Ideogram on `region_edit`) only (`capabilities/runway.json` ops). Needs new `generate` alternates (a sheet change with live checks) |
| `_maker_on` / `withAllow` | TRUE | `service.py:602`; `pt/web/src/capabilities.ts` |
| Logo composite reusing `relay/layercompose.py` ↔ `web/src/layers/compose.ts` and shared vectors | TRUE | `layercompose.py:79 compose`; vectors `examples/layer-compose.json`; tests `relay/tests/test_layercompose.py` |
| §6.3 "The relay runs on ECS with no GPU" | WRONG | the relay is a Python 3.12 Lambda (`lambda.tf:120-136`, `handler.handler`, 1024 MB default `variables.tf:45-48`, 120 s); stitch is a Lambda (3008 MB, 600 s, `lambda.tf:253-266`). napkin-web is on ECS. A server render needs a container Lambda or an ECS task: infra a person applies |
| §6.4 `relay.upload` | TRUE | `pt/web/src/relay/types.ts:33`; `UploadRequest.bytes` max 33,554,432 (32 MiB), mimes include `video/mp4` |
| Generation kind `set_render` | TRUE (needed) | `document.schema.json $defs.generation.kind` = clip, together, change, patch, feel, combine, extend, upload, render |
| `_run_timeline` accepts uploaded assets | TRUE | `service.py:3843`; it refuses only clips "not one of ours" (`:3855`) |
| Rooms skip `upload` and `render` | TRUE | `rooms/model.ts:146`, `rooms/boxModel.ts:90` |
| Bin "From Set" filter (`rooms/Bin.tsx`) | TRUE (file exists) | |

### §7 Milestones (structure only)

The order still holds, with changes in §8 below (M0b becomes optional, the relay op is its own record,
the engine record ports the prototype instead of building a brick DSL).

### §8 CI and checks

| Claim | Verdict | Evidence |
|---|---|---|
| ci.yml job `production-tool`: add a step next to the canvas-engine step | TRUE | `ci.yml:393-492`; canvas-engine step `:469-478` |
| check.sh: add `production-tool/set-engine/*` "like canvas-engine: production-tool and frontend" | CHANGED | canvas-engine triggers `frontend` only because the Ideation page inlines a slice of it (`check.sh:123-125`; `ci.yml:89-94`). set-engine needs `production-tool` and `image`, not `frontend` |
| Missed: the other places a new package must be named | (omission) | `Dockerfile:89-98` (production stage: COPY package files, `npm ci`, COPY sources); `ci.yml:456-461` and `:640-646` (npm cache paths); `ci.yml:515` (image job's path regex); `check.sh:276-293` (install + parallel run in `suite_production-tool`); `licences/policy.toml` `[roots] npm` (a root that is not listed is not licence-scanned; editing it needs `NAPKIN_LICENCE_APPROVED`) |
| `contracts/check.py` the new schemas | TRUE | |
| Licence gate: three, three-mesh-bvh, muxer, Basis wasm, media tier | TRUE in substance | see §7 |

### §12 Additions

| Claim | Verdict | Evidence |
|---|---|---|
| §12.1 label → kit kind through a deterministic word table | TRUE (design) | the prototype has no chooser; fine as new code |
| §12.2 camera modes, files `set-engine/src/render/controls/*` | CHANGED | the prototype has Orbit (perspective, fog) and Plan (orthographic) only (`scene.js:1-2`); cameras in plans are `{pos, look, fov}`, `{plan:true}`, or attached to a wheel gondola (`plan.js:959-970`) |
| §12.3 `sites[site_…]` map | CHANGED | the prototype's site is inline (`site:{w,d,use}`, `CONTRACT-c6.md` "Site use and the aisle rule"); a separate map is a later choice |
| §12.4 undo and redo "(yjs undo manager)" | WRONG | undo is clan-store's `LocalUndo` behind the document store (`pt/web/src/doc/undo.ts:1-6`; `doc/ui.ts:117` `SerializedUndo`) |
| §12.5 models: Seedance 2.5 ≤30 s 30 refs; Aleph 2 ≤30 s, 5 keyframes, no refs; Kling O3 Pro ≤10 s 4 refs; Gemini Omni Flash 1.1 ≤10 s 5 refs; Veo 3.1 and Kling 3.0 first/last frames | TRUE | `capabilities/runway.json` `models[…].v2v` (`inputMaxS`, `refsMax`), `aleph2.keyframes.max 5`, `firstLastFrame: true` on veo3.1, kling3.0_pro |
| `clip_edit` takes a `set_render` generation as its source | TRUE (needed), with a gate | `clip_edit` with no region/mask is a feel edit and answers `flag_off` unless `flags.feelEdit` (`service.py:986-993`); `feelEdit` defaults off (README item 25) |
| `JobInput.clip_edit.guide` | WRONG shape | `JobInput` is flat (no per-op sub-objects for clip ops): `video`, `atS`, `window`, `feel`, `KeyframeRef` (`relay-api.schema.json:3109`). A guide block would be `JobInput.guide` |
| `relay/service.py _check_clip_edit` | WRONG | no such function; clip_edit checks are inline in `_check_flags` (`:981-993`) and `create_job` |
| `stitch/logolock.py` with shared vectors | CHANGED (cost) | stitch has no Python dependencies at all (`pt/stitch/pyproject.toml` `dependencies = []`, ffmpeg only). Per-frame quad warps with depth masks need numpy/OpenCV in a Lambda layer, or the browser |

---

## 2. The new node: template and every file it touches

**Template: the Art Director node (`format_set`), features/art-director.clan.** It is the closest match:
a document entity map (`format_sets`), a card drawn in its own layer over the canvas, a full-screen room
opened from the card (the Art Director screen), linked references and a brief feeding it, Claude planning
(`sizeplan.py`) and paid generation from it, a Booth view, and its own folder (`pt/web/src/campaign/`).
`brand_clan` and `brief` are the template for the card-in-a-layer and `endOf` parts but have no room.
Script/Storyboard/Film are CardKinds with stage routes, which is the heavier path the build plan assumed.

Files a Set node touches, following format_set (paths under `pt/`):

Contracts and mirrors
- `contracts/document.schema.json` (`sets` map beside `format_sets` `:275`), new `contracts/set.schema.json`
- `contracts/common.schema.json` (`linkEndpointKind` `:370`, `refRole` `:292` + `refRoleTable` `:296`,
  `linkRole` `:386`, `linkRule` `:393`, `op` `:489`, `opQuotaClass` `:533`, maybe `crewId` `:153`)
- `contracts/customdata.schema.json` (a `set` variant) + `examples/customdata.set.json`
- `contracts/patch.schema.json` (`entity` `:7` + `sets`)
- `contracts/relay-api.schema.json` (`JobInput.setPlan`, `Job.setPlan`; `generate` `surface` later)
- `contracts/config.schema.json` (`flags.set`, routing default `set_plan: []`)
- `contracts/check.py`, `contracts/examples/{document.set.json, job-request.set_plan.json, job.set_plan.json, links.json}`, `contracts/README.md` (a new numbered item, like 31/32)
- `web/src/contracts/types.ts` (`LINK_ENDPOINT_KINDS` `:179`, `OPS` `:222`, `REF_ROLES`, `EntityMaps` `:1126`, `MAP_NAMES` `:1164`, `Set` types)
- `clan-store/src/types.ts` (optional map list, `LAYER_MAPS` pattern `:19`), `clan-store/src/integrity.ts` (`ENDPOINT_MAP` `:29`, set checks), `clan-store/src/attribution.ts` (`crewFor` `:68`), regenerated `clan-store/src/validators.gen.js` and `app-template.gen.ts`

Canvas
- `web/src/canvas/core/nodes.ts` (`NodeKind`, `NODE_REGISTRY` row: tag `set`, `opensEditor: true`, `generates: true` if it is a link target that sends jobs)
- `web/src/canvas/core/links.ts` (LINK_TABLE rows, REFUSALS, spec words) + `links.test.ts`
- `web/src/canvas/nodes/nodes.ts` (`endOf` branch like `format_set` `:127-128`; `docEnd` `:452`)
- `web/src/canvas/nodes/NodeLayer.tsx` (`word()` `:327`; the port rule at `:602` if a set is target-only)
- `web/src/canvas/nodes/make.ts` (`inWay` `:33`)
- `web/src/canvas/sync.ts` (`NODE_KINDS` `:48`)
- `web/src/canvas/CanvasMount.tsx` (mount `SetLayer` beside `ArtDirectorLayer` `:103`)
- `web/src/canvas/chrome/CanvasChrome.tsx` (`NewNode` `:129`, + Node row), `web/src/ui/chrome/Bar.tsx` (`NodeIcon` `:26`)
- `web/src/canvas/selbar/selbar.ts` (actions, if any beyond Open)
- New `web/src/set/`: `SetLayer.tsx` (cards over elements, like `campaign/ArtDirectorLayer.tsx`), `SetCard.tsx` (like `ArtDirectorCard.tsx`), `sheet.ts` (open-room store, like `campaign/sheet.ts`), `SetRoom.tsx` (like `ArtDirectorScreen.tsx`, with `ArtDirectorBoundary.tsx`'s error guard), `set.css`

Document, scope and jobs
- `web/src/doc/remove.ts` (`removeSet` beside `removeBrandClan` `:346`; its links)
- `web/src/doc/gc.ts` (`roots()` `:18-40`: view stills, rendered clips, art refs are refs already)
- `web/src/model/scope.ts` (`ORDER` `:117`, maps `:127-129`, a scope case)
- `web/src/model/purpose.ts` (`{ for: 'set_plan'; setId }`, later `set_art`, `set_clip`)
- `web/src/jobs/wire.ts`, `web/src/jobs/handlers.ts` (land `Job.setPlan`)
- `web/src/ui/sendRows.ts` (send tray rows for a set's job), `web/src/ui/booth/*` (what the Booth shows for a selected set)
- `web/src/relay/mock.ts` (MockRelay branch for `set_plan`, `:470-492` pattern)
- `web/src/dev/seed.ts` (a `__seed.set()` for e2e), `web/e2e/set/*.spec.ts`

Relay
- `relay/service.py` (`INTERNAL_OPS` `:142`, `BUILT_OPS` `:206`, `crew_for` `:256`, Claude-off check `:958`, input check `:1180`, `_dispatch` `:1636`, `_run_set_plan` like `_run_read` `:2547`)
- new `relay/setplan.py`, `relay/prompts/set_plan.v1.md`, `relay/eval/set_plan_eval.py`, `relay/scripts/set_plan_try.py`, `relay/tests/test_set_plan.py`; `relay/director/claude.py` config defaults (`config.director` model/effort per step)

Not touched with this template: `doc/ui.ts StageName`, `app/route.ts`, `App.tsx`, `ui/chrome/fit.ts`,
`boards/layout.ts CARD_SIZE`, `cardChrome.ts`/`selbar.ts CardKind`. A deep link (`/d/<id>/set/<setId>`) can
come later as a route that opens the store; the Art Director has none today.

---

## 3. The package

### Decision: a sibling package `production-tool/set-engine/`, imported by source like canvas-engine

How canvas-engine is wired today (the precedent): its own `package.json` (`"name": "@napkin/canvas-engine"`,
`main: src/index.ts`), not a dependency of web; web imports its sources by relative path
(`pt/web/src/layers/LayerStage.ts:17` `from '../../../canvas-engine/src'`), so Vite resolves its bare imports
from `canvas-engine/node_modules`; the Dockerfile installs both (`Dockerfile:90-97`); web's own `tsc -b`
type-checks the imported sources under web's stricter flags (`tsconfig.app.json`: `strict`,
`verbatimModuleSyntax`, `erasableSyntaxOnly`, `noUnusedLocals`).

Language and build, as the repo does it:
- TypeScript 6 strict, ES2022+, `moduleResolution: bundler`, `noEmit` (`canvas-engine/tsconfig.json`); code must also pass web's `erasableSyntaxOnly` (no enums, namespaces or parameter properties) and `verbatimModuleSyntax` (`import type`).
- Lint: `tsc --noEmit && eslint .` with `typescript-eslint` recommended and `no-restricted-imports` boundaries (`canvas-engine/eslint.config.js`): for set-engine, refuse `react`, `react-dom`, `**/clan-store/**`, `**/web/src/**`.
- Tests: vitest 5, `environment: 'node'` (`canvas-engine/vitest.config.ts`); bench under `bench/` with its own vitest config and a committed `baseline.json`.
- Bundler: none in the package; Vite 8 in web (`pt/web/vite.config.ts`: `worker: { format: 'es' }`, `chunkSizeWarningLimit: 4000`, `optimizeDeps.entries` lists dynamically imported engines, add set-engine's entry there).
- Dependency: `three` pinned exactly (`"three": "0.181.2"`): the prototype patches three's shaders through `onBeforeCompile` (`batch.js:92`, `crowd.js:225,242`), which break when shader chunks change between releases. Later: a muxer (`mp4-muxer` MIT or `mediabunny` MPL-2.0 unmodified).

Why a package and not `web/src/set/engine/`: the room needs the engine without React (lint boundary), the
engine needs its own bench and browser acceptance step, and the later server render (M7) and set-to-video
renderer must load it outside the web app. The cost of the package is eight edits outside it (Dockerfile,
two CI cache lists, the image job's regex, check.sh map and suite, the licence root list, web's Vite
`optimizeDeps`) and a person's licence approval for the new root. The fallback, if the owner prefers no
infra edits, is `pt/web/src/set/engine/` with `three` in web's `package.json` and an eslint boundary on the
folder: no licence-policy edit (web is already a root), but tests run inside web's suite.

### Worker and main-thread split

The web app already runs a module Worker (`pt/web/src/store/browser.ts:8`, `new Worker(new URL('./worker.ts',
import.meta.url), { type: 'module' })`), and the CSP allows it (`crates/napkin-web/src/production.rs:327,333`:
`script-src 'self' 'wasm-unsafe-eval'`, `worker-src 'self' blob:`). Measured: compile, checks and proposals
need no DOM (Node run above). What blocks a worker today is the art: `compileSteps` calls `atlas.text()` /
`atlas.image()` inline and reads cell placement back into the parts (`plan.js:92-96, 126-149, 317, 328-351,
939-945`), and `Atlas` draws on `document.createElement('canvas')` (`signs.js:35,39,42,75,338`).

Split:
1. **Worker** (`src/worker/`): `prepare` (validate) → compile geometry and placement → checks → pin prints and
   proposals. Output: per-batch instance data as transferable `Float32Array`s (matrices, colours), crowd spots,
   footprints, issues, and a list of *art requests* `{surfaceId, w, h, art}` instead of drawn cells. `Parts`
   must stop using `THREE.Matrix4` (`plan.js:6`, `batch.js:26-60`) or import only three's math (tree-shaken).
2. **Main thread** (`src/view/`): the Atlas fills cells for the art requests (sliced, as `signs.js` does now,
   or in a second worker on `OffscreenCanvas` with fonts loaded through `self.fonts` / `FontFace`), then
   `build()` makes the InstancedMeshes, writes the `uvRect` attribute (`batch.js:142`), renders, and runs the
   art checks (`artwork_cut`, `glyph_missing`, `artwork_soft`, `artwork_unreadable`).
3. M1 may ship the prototype's sliced main-thread model first (red-teamed: no task over 50 ms) and move
   geometry into the worker in the same record's second slice; the module boundary above is what must
   exist from the first PR, so the move is a file move, not a rewrite.

### Port map (prototype → `production-tool/set-engine/src/`)

| Prototype | Lines | New module(s) | Port |
|---|---|---|---|
| `geom.js` | 199 | `plan/geom.ts` | as is + types |
| `text.js` | 76 | `text/clean.ts` | as is + types; the only cleaner for sign text, issue messages and prompt words |
| `validate.js` | 369 | `plan/schema.ts` (the kind table: `S`, `G`, `META`, `PLACE`, `LIMITS`, `NEEDS`), `plan/validate.ts` (`canon`, `checkItem`, `prepare`, `pinOf`) | types; plus `scripts/schema.mjs` that writes `contracts/set-plan.schema.json` and `contracts/set-kit.json` from `plan/schema.ts` (CI fails on a diff) |
| `plan.js` | 1,217 | `plan/compile.ts` (`compileSteps`, `compile`, `compileAsync`), `plan/generators/*` (shop_row/stall_row, stall_grid, row, pole_row, fence, banner_row, bunting, path, tree_scatter, table_rule), `plan/people.ts` (crowd_zone, queue, walk, seated), `plan/checks/*` (lanes and aisles, fences across paths, overlaps, site use, part caps), `plan/cameras.ts` (`gondolaPeriod`, `gondolaCam`, `occlusion`), `plan/proposal.ts` (`pinPrints*`, `proposalSteps`, `applyProposal`, `applyProposalAsync`) | split, types; art calls replaced by art requests (see above); `KNOWN_KINDS` from `plan/schema.ts` |
| `plans.js` | 90 | `test/fixtures/festival-v1.json`, `festival-v2.json`; copies in `contracts/examples/set-plan.*.json` | data |
| `prefabs.js` | 235 | `kit/prefabs.ts` (`STRUCTURES`), `kit/truss.ts`, `kit/props.ts` | as is + types |
| `batch.js` | 165 | `kit/parts.ts` (`Parts`, `PartError`, pure data), `render/batch.ts` (`PRIMS`, `makeMaterials`, `build`, `buildSteps`, `poseMove`, `motionPeriod`) | split: `Parts` three-free |
| `signs.js` | 350 | `art/atlas.ts` (`Atlas`), `art/fitText.ts`, `art/fitImage.ts`, `art/overrides.ts` | per-instance state: `OVERRIDES` and `SEQ` are module globals (`signs.js:20`), one per page; an app with a room, card previews and exports needs them on the Atlas or on a SetView |
| `images.js` | 54 | `art/images.ts` | `document.createElement('canvas')` → `OffscreenCanvas` where available |
| `cmap.js` | 27 | `art/cmap.ts` | as is |
| `crowd.js` | 572 | `render/crowd.ts`, `render/crowdShader.ts` | types; pin three |
| `scene.js` | 289 | `render/scene.ts` (`createScene`: load, loadAsync, freeSet, budget, render, project, census, setCamera), `render/budget.ts` | types; add context-lost rebuild and `dispose` for the room's unmount |
| `prompt.js` | 37 | `export/prompt.ts` (`buildPrompt`) | as is; golden tests |
| `run.js` | 151 | `view/SetView.ts` (build generations, budget passes, close-up boost, `shoot`, `labels`), `view/devHooks.ts` | `window.runPlan/shoot/SET` become a class; test hooks only under `import.meta.env.DEV` (the repo's `window.__seed` / `window.__canvas` convention, `pt/web/e2e/README.md`) |
| `run.html`, `crowd-test.html` | | `harness/index.html` (dev-only page for browser acceptance), `bench/` scenes | |
| `rt/checks.mjs`, `rt/checks-r.mjs` | 496 | `e2e/checks/*.ts` (Playwright) | see §6 |
| fuzzer (not read here) | | `test/fuzz/*.test.ts` (Node, seeded) | see §6 |

Fonts: the Atlas needs the same faces the page draws (`document.fonts.load('700 40px Geist')`,
`run.js:14`) and the TTF for its cmap (`Atlas.loadCmap`, `signs.js:29`). Production already links Geist and
Geist Mono from Google Fonts (`pt/web/index.html:10`). For the cmap, import the repo's pinned
`fonts/Geist/Geist[wght].ttf` with Vite `?url` (add the folder to `server.fs.allow` and COPY
`fonts/Geist fonts/GeistMono` into the Dockerfile's production stage). Copying the TTF into set-engine instead
would be a new tracked font file and need a `fonts.toml` entry (approval).

---

## 4. Contracts and data

**Where it lives.** In the Production document (the project `.clan`, saved whole through clan-store and
`PUT /api/t/{t}/d/{doc}/save`, ≤32 MiB, `docs/contracts/production-clan-app.md` §1), as an optional map
`sets` (`set_` + ULID), schema `pt/contracts/set.schema.json` referenced from `document.schema.json`
like `layer_stacks` (`document.schema.json:256`). Written only through `PatchBus` field-level patches
(`patch.schema.json`; `collab.md:19`); not in Yjs; undo is clan-store `LocalUndo` (`doc/undo.ts`).
Canvas card: a canvas element with `customData {kind:'set', id}` (`customdata.schema.json`).

**Recommended entity shape** (the prototype's plan, made to fit contract 3):

```jsonc
sets["set_01…"] = {
  "id", "v", "field_v",                     // contract 3: every entity
  "name": "Summer Sound main field",
  "engine": { "plan_form": 1, "kit": 1 },   // the engine's own form numbers (migrations below)
  "site": { "w": 300, "d": 220, "use": "outdoor", "underlay"?: { "ref": "ref_…", "m_per_px", "north_deg", "anchor" } },
  "items": { "<item_id>": { "rank": "a0", "kind": "stage", "at": [0,-90], "pinned": true, "art": { "led": { "text", "sub", "bg", "image"?: "ref_…", "fit" } }, … } },
  "cameras": { "cam_…": { "rank", "name": "Crowd POV", "pos", "look", "fov" } | { "plan": true } | { "attach": "wheel.gondola[3]" } },
  "views": { "cam_…": { "ref": "ref_…", "at": "…" } },   // rendered stills that became refs
  "made_by"?: { "job": "job_…" }                          // last Claude proposal applied
}
```

- `items` is a map keyed by item id, ordered by `rank` (contract 3: "order is rank (fractional keys)",
  README item 15), not the prototype's array, so each item and field is its own leaf
  (`items/<id>/at`), conflicts are per field (`base_version` vs `field_v`, `collab.md:19`) and undo steps are
  per action. Item ids must match `^[A-Za-z0-9_]{1,64}$`: the patch path is
  `^[a-z_][a-z0-9_]*(/[A-Za-z0-9_:]+)*$`, ≤128 chars (`patch.schema.json` `path`).
- A proposal `{base_version, set, add, remove}` (`plan.js:1093-1101`) maps onto one atomic PatchBus batch:
  `set` → `set items/<id>/<field>`, `add` → `set items/<id>` (whole item), `remove` → `set items/<id>` null;
  `base_version` is the set entity's `v`. The engine decides which changes pass (pins, look-only, "too big to
  check"); the web writes only the accepted ones, as one decision, one undo step.
- Art images name refs (`image: "ref_…"`), resolved to bytes by `refs[id].asset` → `lib/blobs.ts getBlob`
  (no CDN `<img>`, so WebGL textures and readbacks stay untainted). Integrity: every `ref_` an item names
  exists; every camera's `attach` names an item; `views[].ref` exists.
- Size: plans are kilobytes (festival v2: 4.2 KB for 29 items); cap with `maxProperties` on `sets` (64, like
  `format_sets`) and on `items` (the prototype's `LIMITS` bound counts inside an item, not item count; pick a
  number, e.g. 2,000, and test it against the 32 MiB save).
- GC: view refs and rendered clips are refs/generations already rooted (`gc.ts:20-31`); nothing extra unless
  the set holds a sha directly (an underlay should be a ref, not a sha).

**Schema homes.**
- `pt/contracts/set.schema.json` (the map), `pt/contracts/set-plan.schema.json` (one item per kind, the
  proposal envelope; generated from `set-engine/src/plan/schema.ts`), `pt/contracts/set-kit.json` (kinds,
  slots, ranges, for the prompt and check.py; generated), examples in `pt/contracts/examples/`.

**Versioning and migration rules the repo uses.**
- `contractVersion` changes only for a breaking change; adding optional fields or maps is additive and stays
  "3" (`pt/contracts/README.md:8`; items 26, 30, 31, 32). Every contract change is a numbered README item,
  `check.py` passing, and the owner's (Shrey's) go: "From now on a contract changes only by: (1) asking
  Shrey, (2) a decision recorded…" (`README.md:8`).
- New optional maps are not made with a new document and older builds open them through clan-store's
  `schemaUnion.ts` (README item 31; `clan-store/src/types.ts:17-19`).
- The owner's no-shim rule: a shape change is moved once, when the document opens, with no second reader
  (`clan-store/src/migrate.ts:1-4`, README items 22, 27). The set's `engine.plan_form` number lets
  set-engine move an old plan form the same way on open (`plan/migrate.ts`), with tests.
- Deploy order for a new op and maps: relay first (an old relay refuses new fields; `additionalProperties:
  false`), then web (README item 30). `config.json` needs no edit: absent flags take the schema default
  (README item 25); turning `flags.set` on for UAT is a config upload by a person.

---

## 5. Relay

**How Claude is called today.** Through `relay/director/model.py` `ModelPort` and `build_wire` (Bedrock on
Lambda; `anthropic` with a key; a local login for development), per step: the director (`director/claude.py`),
Skye (`writer.py`), Nell (`docread.py`), the edit plan (`editplan.py`), the size plan (`sizeplan.py`), the
layer read (`layerread.py`). Each step has a versioned prompt (`relay/prompts/<step>.vN.md`), model and effort
from `config.director` (default Opus 5.5 at medium, `director/claude.py` header), a passthrough or rules
answer when Claude is off, the flag is off or the call fails (`sizeplan.py` header: `PassthroughPlanner`),
a `settle()` that clamps Claude's answer to what is allowed (`sizeplan.py:490`), `ROOM_S = 52` or the
Lambda's remaining time (`service.py:143-150`), cost booked after (`agent_cost.py`, `free_request`
`service.py:233-252`), and an eval over recorded calls (`relay/eval/size_plan_eval.py`).

**`set_plan` fits as its own op, like `read`.**
- Contract: `op` + `set_plan`, `opQuotaClass.set_plan = "text"`, routing default `[]`, `flags.set`.
- Relay: `INTERNAL_OPS` (`:142`), `BUILT_OPS` (`:206`), `crew_for` (`:256`; and `crewFor` in clan-store),
  Claude-off refusal like `:958`, input check like `:1180`, `_dispatch` branch like `:1636`, `_run_set_plan`
  like `_run_read` (`:2547`). New `relay/setplan.py` with `output_schema()` read from
  `contracts/set-plan.schema.json`, `PassthroughPlanner` (answers "Claude is off" with no proposal),
  `settle()` (drops a change to a pinned item's placement, an unknown kind or field, an id outside the
  allowed pattern), `prompts/set_plan.v1.md`, `eval/set_plan_eval.py`, `scripts/set_plan_try.py`.
- Input `JobInput.setPlan`: `{ step: "layout" | "change", base_version, plan (compact current set: site,
  items, cameras), issues (the last compile's, capped), words, views? [assetRef PNGs uploaded first],
  refs (linked pictures by role, capped like sizeplan's PICTURES_MAX), brief/brand context via
  job_context.py }`. Output `Job.setPlan`: `{ proposal: {base_version, set, add, remove}, words, by:
  "claude" | "rules" }`.
- The relay validates shape only (the generated schema) and never compiles. The browser applies the proposal
  with `applyProposalAsync`, compiles, checks, renders views, and sends the next round with the issues
  (≤3 rounds, the person can stop). One call must fit the 120 s Lambda (`lambda.tf:136`): a whole festival
  from a brief is split by step (site and paths, then units, then people and dressing), each a proposal.
- Mock: the relay's offline passthrough and the web `MockRelay` (`web/src/relay/mock.ts`) answer with
  fixture proposals from `contracts/examples/set-plan.*.json`, so e2e runs without Claude.

**Renders and videos today.**
- Pictures: `generate`, `frame`, `view`, `region_edit`, `frame_edit`, `resize` on Runway (sheet in
  `contracts/capabilities/runway.json`); `generate` runs Gemini 3 Pro or 3.1 Flash only.
- Clips: `clip` (frame to video; first/last frames on Veo 3.1, Kling 3.0/O3), `clip_edit` (video to video:
  Aleph 2, Kling O3, Gemini Omni Flash 1.1, Seedance 2.5; gated by `flags.feelEdit`/`videoRegionEdit`,
  default off), `clip_patch`; the film renders in stitch (`_run_timeline`, `service.py:3843`) from
  generations on V1.
- Uploads: `relay.upload(blob, mime)` (`web/src/relay/types.ts:33`), hashed in the browser, presigned PUT to
  S3, ≤32 MiB, `video/mp4` allowed; an uploaded clip becomes a generation (kind `upload`) the rooms skip.
- So a set's views are stills uploaded as refs (role `layout`) and linked set → storyboard/shot; a set's
  clip is a browser-rendered MP4 uploaded as a new generation kind `set_render` that the rooms show; the
  set-to-video restyle is a `clip_edit` whose `input.video` is that generation's asset (already "ours"), with
  keyframes restyled by `frame`; this needs `feelEdit` on (or a new flag) and the `JobInput.guide` addition.

---

## 6. CI

**What the new code triggers today** (`scripts/check.sh:120-130`):
- `production-tool/web/*`, `production-tool/clan-store/*`, `production-tool/contracts/*` → `production-tool`, `image`.
- `production-tool/relay/*`, `stitch/*` → `production-tool` (the catch-all `production-tool/*`).
- A new `production-tool/set-engine/*` falls to the catch-all (`production-tool` only) until a line is added:
  it must also want `image` (the Dockerfile bundles it), not `frontend`.
- Any manifest or lockfile change → `licences` (lockfiles read only when a manifest changes, `check.sh:23,328`).
- A contract change regenerates `clan-store/src/app-template.gen.ts`, which `crates/napkin-host/tests/frame_templates.rs:111` reads: CI's `rust` job catches a mismatch, the local map does not (`check.sh` maps clan-store to production-tool and image only). Run `scripts/check.sh --only rust` with contract PRs.
- Every suite runs on every PR in CI (`napkin-studio.clan` testing.policy.pr_ci).

**What to add.**
1. A step in the existing `production-tool` job (`ci.yml:393`), after "Canvas engine — lint, test, bench":
   "Set engine — lint, test, bench, browser". Keeping it inside that job keeps it under the 9 required
   checks; a new job is not required until a person adds it to the branch rulesets
   (`napkin-studio.clan` git_workflow.branches).
2. `check.sh`: the path line, the install in `suite_production-tool` (`:283-286`), a parallel lint+test run
   (`:292-297` pattern), and the browser acceptance after, alone, like web's e2e (`:308-319`), using the system
   Chromium when there is one (`E2E_CHROMIUM`).
3. npm cache paths (`ci.yml:456-461`, `:640-646`), the image job regex (`ci.yml:515`), the Dockerfile
   production stage (`Dockerfile:89-98`).

**Where the prototype's harnesses go, and their cost.**
- `set-engine/test/` (vitest, Node): unit tests per module; golden compile counts per fixture; proposal
  rules; `CONTRACT-c6.md` decisions as named tests; the invariant fuzzer as a seeded property test (fixed
  seeds and a stored corpus of past findings). Cost from the measured 77-152 ms per compile and 42 ms per
  proposal: about 1,000 compiles a minute on one core. PR budget: a corpus plus 200-300 random cases (≈1 min);
  a long run (thousands) in a nightly workflow or `--all`.
- `set-engine/e2e/` (Playwright, its own `playwright.config.ts`, a Vite-served `harness/index.html`): the
  red-team rows that need pixels, geometry from the GPU, fonts and timings (`rt/checks.mjs`,
  `rt/checks-r.mjs`). Chromium args: `--use-angle=swiftshader --enable-unsafe-swiftshader` (current Chrome no
  longer falls back to SwiftShader for WebGL on its own). Measured: a festival build 0.4 s, a 1600x900 shot
  with readback 0.16-0.69 s. A suite of ~100 shots plus builds ≈ 1.5-3 min. Timing rows (no task over 50 ms)
  are flaky on shared runners: quarantine them like the web perf budget (`vite.config.ts` `test:perf`,
  `check.sh:321-323`) and keep counts (draw calls, triangles, texture MB) as the hard gate.
- `set-engine/bench/`: the reference scenes' counts against the budgets (hardware-independent), as
  canvas-engine's PR bench does (`ci.yml:469-478`).
- `pt/web/e2e/set/`: the product flows (add a Set, link pictures, open the room, move and pin, send a view to
  the storyboard, a 2 s clip in the Edit room), with `window.__seed.set()` and the MockRelay.

---

## 7. Licences

| Thing | Licence | Passes `licences/policy.toml`? |
|---|---|---|
| `three` 0.181.2 | MIT (`node_modules/three/package.json`) | yes (`[licences] permissive`). Its bundled `examples/jsm/libs/basis/basis_transcoder.{js,wasm}` ship inside the MIT package; the gate reads package metadata |
| `three-mesh-bvh` (if used later) | MIT | yes |
| Geist, Geist Mono | OFL-1.1 | yes: `fonts.toml:22-31` (linked from Google Fonts) and `:146-159` (tracked `fonts/`, sha256 pinned, the same bytes as the prototype's) |
| Playwright (`@playwright/test` 1.63.0) | Apache-2.0 | yes, already a web devDependency (build tier) |
| `mp4-muxer` / `mediabunny` (M5) | MIT / MPL-2.0 | yes; MPL only installed unmodified from npm (`[mpl]`) |
| CC0 / CC-BY textures, HDRIs, decals (M4) | CC0-1.0, CC-BY-4.0 | the ids are allowed, but there is no media tier or scanner: `licences/` covers npm/cargo/python packages, fonts, weights and binaries only. Needs `licences/media.toml` and a `scripts/licences/check.py` scan (owner-approved change) |
| A new npm root `production-tool/set-engine` | n/a | must be added to `[roots] npm` (`policy.toml`), or its lockfile is checked for registry origin only, not licences (`check.py:1261-1269`). Needs `NAPKIN_LICENCE_APPROVED` (a person) |

Anything else the prototype uses: nothing else at runtime (`prototype/package.json` dependencies: `three`).
Its test pictures (`ref_*.png`, `cam*.png`, `catapult.svg`; not in this repo) are of unknown origin: do not commit them;
the acceptance tests make their own art in code (`rt/checks.mjs` `makeImages`).

---

## 8. Feature records (in the repo's format), dependency order

All `owner: Shreyansh Soni`, branch `feat/<slug>`, `touches` from the schema's enum. Sizes are agent-built
with owner review, one PR each into `develop`.

| # | slug | title | done_when (one line) | depends | size |
|---|---|---|---|---|---|
| 1 | `set-contracts` | Set: the document map, plan schema, links and the set_plan op | `check.py` validates `sets` examples, generated `set-plan.schema.json`, link rows and a `set_plan` job example; types.ts and clan-store mirror them; README item 33; `flags.set` default off | none | 3-4 d |
| 2 | `set-engine` | Set engine: the prototype as a TS package | `production-tool/set-engine` lints, tests (unit + seeded fuzz) and benches in CI; the browser acceptance suite passes on SwiftShader; festival v1/v2 compile to the prototype's golden counts; licence root approved | 1 | 2-3 w |
| 3 | `set-engine-worker` | Set engine: compile in a worker, art on the main thread | geometry, checks and proposals run in a module Worker; no main-thread task over 50 ms on the bench scenes; results equal the in-thread path (fuzz) | 2 | 1 w |
| 4 | `set-node` | Set node and room on the canvas | a person adds a Set from + Node, links pictures to it, opens the room, places and moves items (pins written), undo works, the card shows the active view; behind `flags.set` | 1, 2 | 2 w |
| 5 | `set-plan-relay` | set_plan: Claude proposes changes to a set | the relay answers `set_plan` with a settled proposal or the rules' answer; offline tests and a recorded eval pass; MockRelay answers it | 1 | 1 w |
| 6 | `set-agent` | Claude builds and fixes a set in rounds | from words or a brief, rounds of propose → apply → compile → issues reach a set with no errors or stop at 3; each applied round is one undo step; pins never move | 4, 5 | 1-1.5 w |
| 7 | `set-views` | Set views to the Storyboard | a saved camera renders a still that lands as a `layout` ref linked to a storyboard or shot | 4 | 1 w |
| 8 | `media-licence-tier` | Licence gate: a media tier | `licences/media.toml` and the scanner exist; CC0/CC-BY files pass with attribution notices; owner approval recorded | none (owner) | 2-3 d |
| 9 | `set-dressing` | Set dressing: textures, surfaces, art made for a surface | KTX2 kit materials, surface art from linked refs, `generate` with `surface` (new sheet alternates checked live), within texture budget | 6, 8 | 3 w |
| 10 | `set-clip` | Render a set clip into the Edit room | a camera move renders in the browser to MP4, uploads, lands as a `set_render` generation the rooms show and the timeline plays | 4 | 1.5 w |
| 11 | `set-to-video` | From a set clip to a Runway video | a set clip plus keyframes restyled by `frame` goes through `clip_edit` (or `frame`+`clip`), segments chain, logos are locked in from the set's surface tracks | 10 | 2 w |
| 12 | `set-render-relay` | Server render of sets (later) | a long render runs off the browser on a container task; infra applied by a person | 10 | 1-2 w + infra |

Dropped from the build plan: `card-kind-unify` (M0b) is not needed with the Art Director template (a Set
is not a CardKind); keep it as an optional cleanup. `motion-cards` (M6) belongs with the existing
`features/ad-end-card.clan`.

**What `scripts/feature status <slug> designed` requires** (`scripts/feature:47-57`, `verify_one`):
`slug`, `title`, `status`; `done_when` non-empty; `design.prior_art` non-empty; `design.approaches` ≥2 with
exactly one `chosen: true`; `design.rework_risks` non-empty; `design.touches` non-empty; `design.breakage`
non-empty; `design.test_plan` non-empty; `design.rollout` non-empty; `design.approved_by` non-empty.
Not gated but asked for by `features/README.md` and the schema: `problem`, `non_goals`, `design.contracts`
(who reads each), each approach's `cost`. `touches` must be from the enum (`production-tool`, `ci`,
`napkin-web`, `infra`, `docs`, …; `feature.schema.json` `design.touches`).

---

## 9. Rework risks specific to this repo

1. **Document shape.** Storing the prototype's `items[]` array as one field makes every edit a whole-plan
   write: two people (or a person and Claude) overwrite each other, undo is all-or-nothing, and the patch
   path can't name an item. Decide in `set-contracts`: `items` as a map with `rank`, ids in the patch path's
   charset (`patch.schema.json` `path`), proposals as PatchBus batches.
2. **Two validators.** `validate.js` is the gate the red team hardened; the relay and check.py need JSON
   Schema. Hand-writing both will drift. Generate the schema and the kit catalogue from the TS table, commit
   them, fail CI on a diff.
3. **Art inside compile, globals in signs.js.** The DOM atlas is called from inside the compiler
   (`plan.js:92-149, 317-351`), and overrides are module globals (`signs.js:20`). A straight port locks
   compile to the main thread and to one set per page. Put the art-request boundary and per-instance state
   in the first engine PR.
4. **three.js shader patches.** `onBeforeCompile` hooks (`batch.js:92`, `crowd.js:225,242`) depend on three's
   internal chunks. Pin `three` exactly, and keep a SwiftShader pixel test per patched material, or every
   three upgrade is a silent visual break.
5. **A new package touches eight places outside it.** Dockerfile production stage, two CI npm cache lists,
   the image job regex, check.sh map and suite, web's `optimizeDeps`, and `licences/policy.toml` roots
   (person-approved). Missing the licence root means the package is never licence-scanned; missing the
   Dockerfile breaks the image only at deploy.
6. **Room as a stage or an overlay.** Making the room a stage (`doc/ui.ts StageName`, `app/route.ts`,
   `App.tsx`, `ui/chrome/fit.ts`, `CardKind` ×3) touches shared shell code the Script/Storyboard/Film rely on.
   The Art Director's overlay store (`campaign/sheet.ts`) does not; a URL can come later without rework.
7. **The relay is a 120 s Lambda.** One `set_plan` call must fit (`lambda.tf:136`, `ROOM_S = 52` defaults);
   a whole site in one call will hit it on a slow Bedrock minute (the size planner already did, UAT
   2026-12-07). Design the steps and rounds for it from the start; the compiler stays in TS only.
8. **set-to-video gates and sheets.** `clip_edit` without a region is a feel edit behind `flags.feelEdit`
   (default off); `generate` can't run Seedream or Ideogram today. Both are contract and config decisions
   for the owner, not code details.
9. **Logo lock in stitch.** Stitch is ffmpeg-only with no Python packages. A per-frame warp and depth mask
   there means a new Lambda layer (numpy/OpenCV) and a second implementation of the surface tracks. Doing it
   in the browser render (WebGL composite of the returned video with the set's tracked quads), then
   uploading, keeps one implementation.
10. **Asset hosting.** Kit textures, HDRIs and the font file bundled into web's build are served by
    napkin-web from the image (`/production/assets/`, hashed and cached for a year, `production.rs:367-387`):
    fine for a ~10-20 MB starter kit, bad for a 100 MB library (image size, every deploy). A big library
    needs the media base (`NAPKIN_PRODUCTION_MEDIA_BASE`, in the CSP's img-src and connect-src) and an
    upload path: infra a person applies.
11. **CSP.** Today's policy is report-only and already allows what the engine needs (`'wasm-unsafe-eval'` for
    the Basis transcoder, `worker-src 'self' blob:`, `connect-src` to the media base). Keep textures and fonts
    same-origin or on the media base, so enforcing the policy later needs no change.
12. **Bundle size.** three is ≈187 KB gzip before the engine; load it only when a set card or room mounts
    (dynamic import, like `canvas/adapter/index.ts`), and add the entry to `optimizeDeps.entries` or the dev
    server re-bundles mid-test (the comment at `vite.config.ts` on the canvas-picture e2e failure).
13. **The owner's browser.** The owner works in Firefox on Linux (`playwright.config.ts` header). WebGL2 and
    OffscreenCanvas are fine there; WebCodecs H.264 encoding may not be. `set-clip` needs a Firefox check and
    a fallback (VP9/WebM through a muxer, or the server render).
14. **Contract regeneration reaches Rust.** `app-template.gen.ts` is read by napkin-host's tests; a contract
    PR that only runs the local production-tool suite can pass locally and fail CI's `rust` job.
15. **Plans as JSON assets.** The upload mime list has no JSON; keep plans inline (they are kilobytes) rather
    than add a mime and a second storage path.

---

## Corrections to set-build-plan.md

1. **The engine and its plan language.** §3, §4 and §4.2 describe a brick DSL (columns, decks, stairs,
   panels, rails, canopies), structures with box states and phases, and kit bricks/prefab catalogues. The
   engine that exists and was red-teamed is a site-item language: 14 structure kinds and 14 generator/rule
   kinds, pins on items, proposals `{base_version, set, add, remove}`, cameras by pos/look/fov or attached
   (`prototype/engine/validate.js`, `plan.js`, `CONTRACT-c6.md`). The records should port that, and treat
   bricks and phases as later additions.
2. **Yjs.** §3 ("edit together (yjs)") and §12.4 ("yjs undo manager") are wrong: entities are
   last-writer-wins fields with `field_v`, never in the CRDT (`collab.md:19-26`); undo is clan-store's
   `LocalUndo` (`web/src/doc/undo.ts`).
3. **Plans as JSON assets** (§3) need a mime the contract doesn't have; keep plans inline.
4. **Capability sheets** (§2): no `ops.set_plan` entry; Claude-only ops are not on the sheets.
5. **`load.ts OP_QUOTA` and the relay's `QUOTA_CLASS`** (§2, §6.1) need no edit; both read `opQuotaClass`.
6. **`NO_DIRECTOR_OPS`** (§6.1) is the wrong set; a Claude-only op goes in `INTERNAL_OPS` (`service.py:142`).
7. **`relay-api` naming** (§2): `JobInput.setPlan` / `Job.setPlan`, not `set_plan` / `set_planResult`.
8. **`customdata.schema.json`** is missing from §2: the Set card needs a `{kind:'set', id}` variant.
9. **`generate` model picks** (§6.2): `generate` runs only Gemini 3 Pro / 3.1 Flash; Seedream 5.5 and
   Ideogram 4.5 are on `resize` (and Ideogram on `region_edit`). Using them for surfaces needs new sheet
   alternates with live checks.
10. **The relay is not on ECS** (§6.3): it is a Python Lambda (120 s, 1024 MB); stitch is a Lambda too. A
    server render is a new container task or container Lambda.
11. **`three-mesh-bvh`** (§4, §8) is not used by the prototype; drop it from M1.
12. **Worker from day one** (§1, §4) is blocked by the atlas inside compile; it needs the art-request split
    first (own record, `set-engine-worker`).
13. **§5.1 file list:** `ui/tray.ts` doesn't exist; `ui/chrome/fit.ts`, `doc/ui.ts StageName`,
    `app/route.ts`, `CARD_SIZE` and the CardKind unification are needed only if the room is a stage. With the
    Art Director template (an overlay store, `campaign/sheet.ts`) they aren't, and M0b becomes optional.
    The double-click and `open()` paths named in §5.1 serve CardKinds only.
14. **check.sh** (§8): set-engine should want `production-tool` and `image`, not `frontend` (canvas-engine
    triggers frontend only because Ideation inlines it). §8 also misses the Dockerfile, the CI cache lists,
    the image job regex and the licence root list.
15. **§12.5:** `relay/service.py _check_clip_edit` doesn't exist (checks are inline in `_check_flags`);
    `JobInput.clip_edit.guide` has the wrong shape (JobInput is flat); `clip_edit` as a restyle runs only
    with `flags.feelEdit` on (default off); `stitch/logolock.py` would need packages stitch doesn't have.
16. **§12.2 and §12.3:** the prototype has Orbit and Plan views, not Fly/Walk/Top controls, and its site is
    inline on the plan, not a `sites` map. Both remain valid designs, as new work.
17. **Licences** (§2): true that there is no media tier; also needed: the new npm root in `policy.toml`
    (person approval). No font change is needed if the engine reads the repo's pinned `fonts/` files.
