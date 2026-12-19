# The Set engine's browser harness (dev only)

`harness/index.html` loads the engine in a browser so the acceptance suites (the red-team rounds, the fuzzer's
browser bars, the pixel tests) can drive it. It is never part of the web app's build: nothing under `src/`
imports it, and it is served only by `npm run harness`.

## Serving it

```sh
cd production-tool/set-engine
npm run harness                      # vite on http://127.0.0.1:8765/ (HARNESS_PORT to change)
```

The page is `http://127.0.0.1:8765/?w=1600&h=900` (`w`, `h`: the canvas in pixels; default 1600 × 900).
It loads the repo's pinned fonts (`fonts/Geist/Geist[wght].ttf`, `fonts/GeistMono/GeistMono[wght].ttf`) as
`Geist` and `Geist Mono`, reads Geist's cmap for the glyph checks, then sets `window.ready = true`.

Chromium, headless, on SwiftShader (the GPU the suites are measured on):

```js
const { chromium } = require('playwright')
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } })
await page.goto('http://127.0.0.1:8765/?w=1600&h=900')
await page.waitForFunction(() => window.ready === true)
```

`harness/serve.mjs` can also be imported: `const { start } = await import('.../harness/serve.mjs'); const srv = await start({ port })`
returns `{ url, close() }`.

## The page's API

The prototype's test page (`prototype/engine/run.js`) put its hooks on `window`; the harness keeps the same
names and shapes, so the frozen harnesses run against the port with their own code. Everything is also on
`window.__set` (the repo's `window.__seed` / `window.__canvas` convention).

### `window.runPlan(plan, opts?) → Promise<Result>`

Compile, fit the art to the texture budget and the cameras, build, swap in. Never throws and never hangs.

- `plan`: either form the engine reads (see "Plan forms" below).
- `opts.mode`: `'full'` (default) or `'boxes'` (grey boxes, no art, no crowd).
- `opts.images`: `{ [key]: Blob | HTMLImageElement | HTMLCanvasElement | ImageBitmap }`, the pictures an
  `art.image` key names.
- `opts.crowdOpts`: passed to the crowd (`{ seed, triBudget, near, mid, far, … }`).

`Result`:

```ts
{ name: string | null, buildMs, compileMs, passes,   // passes: compiles of the plan (texture-budget passes)
  people, parts, batches,                             // spots, parts, instanced meshes
  atlas: { pages, cells, mb, uploadPx },
  census: { meshes, instances, materials, textures, heapMB },
  counts: { [kind]: number },                         // compiled records by kind
  issues: Issue[], cams: string[] }
// or { name, superseded: true, issues: [] }         a newer runPlan started: this one stopped and freed what it made
// or { name, failed: true, issues: [build_failed] } a bug in the engine (an issue says so)
```

`Issue` is `{ check, id, msg, level: 'error' | 'warn' | 'info', fix?, ids?, field?, count?, fix_patch?, … }`.
`id` and `ids` are the plan's own keys exactly as written (data); `msg` and `fix` are cleaned text with every
piece of plan text in ASCII double quotes. Other fields are the check's numbers (`depth`, `gap`, `need`,
`placed`, `wanted`, `windows`, …).

### `window.shoot(camera, t = 10, hype = 0.6) → Shot | null`

Render one camera of the last build at time `t` (seconds; moving parts and the crowd are posed at `t`), with
the crowd's `hype` (0..1). `camera` is the camera's name in the build list (its key in a document's `cameras`).
A shot is taken fresh: it does not depend on earlier shots.

```ts
{ calls, tris, crowdMs, shadowTexelCm, frameMs, crowd: CrowdStats | undefined,
  issues: Issue[] }                                    // crowd_hidden when the crowd budget hid people in view
```

### Pixels

- `window.pixels() → Uint8ClampedArray`: the canvas after the last shot, RGBA, `W × H × 4`.
- `window.hashPixels() → string`: an FNV-1a hash (hex) of every 7th byte of `pixels()`.
- `window.labels(camera) → { [itemId]: [x, y, inFront] }`: where each placed item's top lands on screen.

### `window.SET`

```ts
{ last: { C, L, atlas, plan, t0 } | null,  // the last build: C the compile result, L the loaded scene
  S,                                         // the scene (render, budget, project, census, setCamera, world, crowd, renderer, scene)
  view,                                      // the SetView behind runPlan
  THREE, G,                                  // three (the pinned 0.181.2) and the engine's flat geometry (plan/geom)
  compile, compileAsync, prepare, migrate,   // the engine's own functions
  applyProposal, applyProposalAsync, pinPrints,
  occlusion, gondolaCam, gondolaPeriod, resolveCam,
  buildPrompt, cleanText, quote, promptText,
  longTasks,                                 // [{ start, ms }] from a PerformanceObserver('longtask'), since load
  W, H,
  clearArtSwaps(),                           // forget every art swap (a new project)
  replaceArt(surfaceId, src) }               // the atlas's replace on the last build (an art swap)
```

`C` (the compile result) is `{ parts, items, paths, spots, spotsOf, issues, cams, site, trees, solids, plan, art, ms }`:

- `parts.list[k]` is `{ prim, mat, color, m: THREE.Matrix4, sid, move, art? }` (`m.elements`, 16 numbers);
  `parts.moves` maps a moving group's id to `{ id, motion, pivot: THREE.Matrix4 }`.
- `items` is a `Map` from id to the compiled record (`{ id, kind, it, pos, h, foots, solids, group?, … }`).
- `paths` is a `Map` from id to `{ id, width, S: samples, pts, it }`.
- `art` is the list of art requests the compile made (see "Art requests").

### Pixel probes for the patched materials

`window.__set.materialProbe(name) → string` renders a fixed 256 × 256 scene that only that material draws and
returns its pixel hash. `name` is one of:

| name | material | patched at (prototype) |
|---|---|---|
| `uvRect` | an atlas page with per-instance `uvRect` (render/batch.ts `withUvRect`) | batch.js:92 |
| `crowd` | the crowd's posed, coloured MeshStandardMaterial (render/crowd.ts) | crowd.js:225 |
| `crowdDepth` | the crowd's posed shadow-pass depth material (render/crowd.ts) | crowd.js:242 |

The golden hashes are in `test/browser/pixels.golden.json`; `npm run test:browser` checks them.

## Plan forms

`runPlan`, `compile`, `prepare` and `applyProposal` read either form:

- **The document form** (`engine.plan_form` 1, what a set stores): `items`, `cameras` and `camera_paths` are maps
  keyed by id, each entry with a `rank`; items are built in rank order (then by key). A camera's or a move's
  key is its name in the engine (issues and `shoot` use the key).
- **The build list** (the prototype's form, which the frozen red-team rows are written in): `items`, `cameras`
  and `camera_paths` are lists in build order; an item's `id` is a field, a camera's and a move's `name` is its
  identity.

`SET.migrate(plan)` turns a build list into the document form (ids made to fit `^[A-Za-z0-9_]{1,64}$`,
references rewritten, ranks given in list order) and returns `{ plan, ids }` (`ids`: old id → new id).

## Art requests

Compile no longer draws art: each surface asks for art with a request
`{ n, kind: 'text' | 'image', id, w, h, spec }` (in `C.art`, in the order the build met them), and the parts carry
an `ArtRef` that the main thread fills (`page`, `rect`, `px`, …) when it resolves the requests against an
`Atlas` (`art/resolve.ts`). This is what lets compile move into a worker later (features/set-engine.clan).
