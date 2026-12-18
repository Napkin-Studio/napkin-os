# Set: interface spec (v1)

For engineers building `web/src/set/` (build plan §5) on top of `set-engine` (§4) and the prototype engine's
behaviour (`prototype/engine`, `CONTRACT-c6.md`). Research and sources: `ui-research.md`. Pictures: `mockups/*.png`
(static HTML in `mockups/*.html`, the viewports are real renders from the prototype engine with placeholder art).

Words used here:
- **Set**: one `sets[set_…]` entry and its node on the canvas.
- **Item**: one entry of the plan's `items` (a stage, a fence, a crowd zone, a shop row).
- **Piece**: one unit an item generates (`shops/12`, `food/7`).
- **Surface**: a named art slot on an item (`main.led`, `fence.wrap`, `food/3.fascia`).
- **Check**: an engine issue `{ check, id, level, msg, fix, ids?, field?, count?, … }`.
- **Proposal**: Claude's patch `{ base_version, set, add, remove }` (`plan.js` `proposalSteps`).

Rules that come from the host and are not up for redesign here: the shell bar and band, the Booth on the right with
cards and no chat, tokens and fonts from `tokens.css`/`styles.css`, no prices on screen, one user action = one undo
step (`doc/undo.ts`), paid actions confirm with what they make (`ui/PaidButton.tsx`).

---

## 1. Information architecture

### 1.1 On the canvas: the Set node
- **Node kind** `set` (`NODE_REGISTRY`: tag `set`, `generates: false`, `opensEditor: true`, port `ink`).
- **Card** (`SetCard` in `canvas/nodes/cards.tsx`, `CARD_SIZE` 360 × 300):
  - Head: name (`bl-cardhead b`), facts in mono: `300 × 220 m · 10.9k people`, `Open` button.
  - Picture: the **active camera's** last view picture (`cameras[*].view_ref`), 16:9, else the plan view.
  - Line: workspace badge (`Layout` / `Look` / `Shots`), check counts as pills (`2 errors · 9 warnings`, same pill
    classes as `rm-pill warn`), pin count.
  - Footer: refs in (`4 refs`), shots out (`6 shots → Storyboard`).
- **Ports and links** (plan §2 `linkRule`): in: `ref → set` (site_map, texture, artwork, logo, other),
  `brand_clan → set`, `sketch → set` (layout); out: `set → storyboard` and `set → shot` (layout).
- **Open**: double-click, `Open`, or Enter on the selected card. Route `/p/<project>/set/<set_id>` (`app/route.ts`).
  The room is lazy-loaded; three.js is never in the main bundle.
- **Selbar actions** (`canvas/selbar`): Open · Send views to Storyboard · Make video… · Duplicate set.

### 1.2 The Set room (the editor)
One room, three **workspaces** that follow the phases. A workspace is a saved arrangement of the same regions
(Blender's workspaces, Womp's restraint: no modes inside a workspace).

| Workspace | Phase | What the person does | Left panel tabs | Bottom dock | Band primary |
|---|---|---|---|---|---|
| **Layout** | 1 block-out | Brief → block-out; move, rotate, resize, pin; review Claude's proposals; fix checks | Items · Kit · Refs | Checks · Cameras | **Ask Claude** (or **Review proposal** while one waits) |
| **Look** | 2 look | Put art and textures on surfaces; link refs; fit | Surfaces · Refs · Kit (materials) | Checks (art filter) · Cameras | **Make art for…** (disabled until a surface is selected) |
| **Shots** | 3 shots and hand-over | Cameras, moves, shot list; render guides; send to video | Shots · Items | Timeline | **Make video…** |

Workspaces are tabs in the band (`seg-row`, keys 1, 2, 3). Any workspace can be opened at any time; the phase is
shown, not enforced (a person can fix a fence in Shots). The engine view mode follows the workspace: Layout builds
`mode: 'boxes'` (flat colours, zone mats, no crowd meshes beyond carpets) until "Show finished" is on;
Look and Shots build `mode: 'full'`.

### 1.3 The room's regions (1440 × 900 laptop, the design size)

```
┌ shell bar 62 ── medallion · agency pill │ Set ▾  Canvas › Main field · saved │ … presence · Decisions · me ┐
├ band 46 ── ← Canvas │ Layout · Look · Shots │ tools (Select Move Rotate Scale │ Box Line Area Point) │ ……… │ checks chip │ ↶ ↷ │ primary ┤
├──────────────┬────────────────────────────────────────────────┬──────────────────────┤
│ LEFT  264    │ VIEWPORT (flex)                                │ BOOTH 380            │
│ tabs         │  view cube · nav mode · snap line  (top right) │  ┌ Inspector slot ┐  │
│ search       │  labels, guides, gizmo (overlay SVG)           │  │ crumb Set › …  │  │
│ tree / kit / │  plan inset 220×150 (bottom left, Tab swaps)   │  │ fields          │  │
│ surfaces /   │  budget chip (top left) · key hints (bottom)   │  └────────────────┘  │
│ shots        │                                                │  agent cards         │
│              ├────────────────────────────────────────────────┤  (proposal, asks,    │
│              │ BOTTOM DOCK 36 collapsed / 196 open            │   notes)             │
│              │ Checks · Cameras   or   Timeline (Shots)       │  Ask box (bottom)    │
└──────────────┴────────────────────────────────────────────────┴──────────────────────┘
```

- Left panel 264 px (224 px below 1280 px wide; collapsible to a 44 px rail with `[`).
- Booth 380 px (`boothWidth('room')`), hideable to its 44 px gutter (`]`), as in every room.
- Viewport takes the rest (816 px at 1440). Minimum supported window: 1024 × 700 (left panel collapses to its rail,
  Booth hides to its tab; both open as overlays from their edge buttons).
- The bottom dock is inside the viewport column, so the Booth keeps full height.

---

## 2. The viewport

### 2.1 Views and navigation
Four **view modes** (build plan §12.2), a segmented control at the viewport's top right and keys:

| Mode | Key | What it is |
|---|---|---|
| **Plan** | `T` (Top), numpad 7 | Orthographic, north up, no fog, metres grid, labels flat. Its own render mode (`plan: true` camera; gap 14 in `set-ui-and-gaps.md`) |
| **Orbit** | `O` (default) | Perspective orbit about a pivot (the selection, else the point under the cursor at gesture start) |
| **Fly** | hold right mouse, or `Shift+F` to toggle | WASD move, Q/E down/up, Shift faster, wheel while flying = speed (Unity) |
| **Walk** | `Shift+W` | Eye height 1.7 m, stays on the ground, WASD, mouse look; collides with structures |

`Tab` swaps Plan ↔ the last 3D mode. The **plan inset** (220 × 150, bottom left) shows the other one live
at low resolution; clicking it swaps. `Home` frames the site; `F` frames the selection (`.` on numpad too).
**View cube** (top right, 64 px): click a face to look from it, the centre toggles perspective/ortho, the ⌂ under it
is Home (Unity orientation overlay).

**Navigation presets** (account menu → Set → Navigation; remembered per person; the first open asks once with
a picture of each):

| Gesture | Mouse (default) | Trackpad | Touch / pen | Blender preset |
|---|---|---|---|---|
| Orbit | right-drag, or middle-drag | two-finger drag | two-finger drag | middle-drag |
| Pan | Shift+right-drag, middle-drag+Shift | Shift + two-finger drag | three-finger drag | Shift+middle-drag |
| Zoom (to cursor) | wheel | pinch | pinch | wheel / Ctrl+middle |
| Fly | hold right + WASD | hold Space + WASD (trackpads have no right-drag hold) | on-screen stick (bottom left) | Shift+` |
| Select | left click | click | tap | left click |
| Box select | left-drag on empty | drag on empty | long-press then drag | B or drag |
| Context menu | right click (no drag) | two-finger click | long-press | W / right click |

Rules: a right-button drag of less than 4 px is a click (opens the context menu); zoom never passes through the ground;
orbit stops 2° above the horizon in Orbit mode (Fly and Walk may look up); in Plan, orbit is off (the cube re-enables
it). Inertia is off (reduced motion and precision). Rendering is on demand; while moving the viewport renders at 0.66
resolution and sharpens when still (plan §4 `loop.ts`).

### 2.2 Gizmo and direct manipulation
- **One gizmo, three handle sets**, chosen by tool: **Move** (`W`, alias `G`): ground-plane arrows X/Z, a centre disc for
  free ground move, a vertical arrow only for items that have `lift` (banners, LED walls). **Rotate** (`E`, alias `R`):
  one yaw ring (items rotate about Y only; the schema has `yaw` only). **Scale** (`R` in the W/E/R keymap, alias `S`):
  **parameter handles**, not scale: side handles drag `w`/`d`, a top handle drags `h`, a radius handle drags `r`
  (wheel, can), a span handle for `arch.span`. Kit pieces take sizes, never a scale (gap 1).
- **Select tool** (`Q`) drags the item directly on the ground (no gizmo needed): click-drag = move; Alt-drag = copy.
- **Lines and points**: a selected path, fence, pole row or area shows its points as 10 px handles; drag a point,
  double-click a segment to add one, Delete removes one; width handle on paths (`path.width`).
- **Generators** (stall grid, shop row, banner row, bunting): handles drive *generator* fields: grid corner = `cols`
  and `rows`, pitch handle between two pieces = `pitch`, aisle handle = `aisle`; a shop row's ends slide `from`/`to`
  along its path. Pieces can't be moved alone in v1 (open decision 6: per-piece overrides).
- **Type to dimension** (SketchUp): while dragging, typing a number sets the exact value of the dragged quantity
  (distance moved, angle, width…); Enter commits; the typed value shows in the cursor tag.
- **Axis lock**: Shift while moving locks to the larger axis; X / Z keys lock to that axis (Blender).
- **Commit**: release writes **one undo step** and pins the parts the person changed (see §5).

### 2.3 Snapping
On by default. One readable line in the viewport's top right: `Snap · grid 0.5 m · paths · edges · 15°`, a
click opens the popover. Hold **Ctrl/Cmd** to suspend while dragging (Plasticity); `Shift+Tab` toggles it.

| Snap | Target | Base (which point of mine) | Shown as |
|---|---|---|---|
| Grid | 0.5 m (the compiler's snap, plan §4 `compile.ts`); 0.1 / 1 / 5 m choices | footprint corner nearest the cursor | grid lines brighten near the item |
| Path | a path's centre line or either edge, offset = setback | footprint's front edge (fronted units) or centre | amber dashed line + `along "main_path" · 1.5 m setback` |
| Edge | another item's footprint edges and corners | nearest own edge/corner | amber dash + `flush with "bar"` |
| Centre | another item's centre axes | own centre | amber dash + `centred on "gate"` |
| Equal gap | two neighbours' gap | own edge | two brackets with the same number |
| Angle | 15° steps; 5° with Shift | — | ring ticks |
| Face | `face: 'path'` or `{ toward: id }` when the move ends near a path or the item points at something | — | arrow from item to target + `faces "main"` |

Inference guides are amber (`--warn`), dashed until engaged, solid when engaged (SketchUp), and always say the rule in
words next to the cursor. A snap never moves a pinned item and never targets a hidden one.

### 2.4 Live measurements
- While moving: distances from the item's footprint to the two nearest neighbours and to the nearest path edge, as
  dimension lines with values in Geist Mono (`6.2 m`). If a distance is under the site's lane rule (4 m outdoor, 1.2 m
  stand, `CONTRACT-c6` aisle rule), the line turns red and reads `3.4 m · lane needs 4 m`.
- While resizing: the size being dragged, plus the item's footprint `26 × 15 m` and height.
- **Measure tool** (`M`): click two points; shows distance and height difference; Shift chains; Esc clears.
  On the plan the result persists as a dimension until cleared (exports with the site plan).
- Labels: every structure has a viewport label (`Main stage 26×15×14 m · pinned`) in Plan and Orbit, hidden while
  flying; zoomed out, labels collapse to a dot and a count (`24 stalls`).
- Units: metres only in v1 (open decision 8: feet).

### 2.5 Overlays and their colours (tokens)
| Overlay | Colour | When |
|---|---|---|
| Selection outline + handles | `--ag-act` | selected |
| Hover outline | `--ag-act` at 40 % | hover |
| Pin glyph on label | `--ink` | pinned |
| Check marker (pin on the ground at the issue's place; lane drawn as a red band) | `--alert` errors, `--warn` warnings | Checks dock open, or "Show checks on the set" |
| Proposal ghost: added | `--ok` 35 % fill, solid edge | reviewing |
| Proposal ghost: moved | old place outline in `--muted`, arrow to new, new place `--ok` | reviewing |
| Proposal ghost: removed | `--alert` hatch | reviewing |
| Refused change | `--alert` dashed outline at where it would have gone + ⊘ | reviewing |
| Other people's selection | their avatar colour, 2 px | collaborating |
| Comments | numbered pins (`--ink` on `--card`) | comments on |

### 2.6 Budget chip and hints
- **Budget chip** (viewport top left, Geist Mono): `60 fps · 212/300 calls · 0.7 M tris · 38 MB`. Amber at 85 % of
  any budget (§4.1: 300 calls, 2 M triangles, 256 MB), red over. Click: a popover with the worst cameras
  (`budget_calls`, `budget_tris` per camera from `run.js budgetAll`) and "What to do" (the issue's `fix`).
  fps is the live measure; the rest are counts (hardware-independent, like the bench).
- **Key hints** (bottom, a single line, fades after 3 uses of each key; `?` shows all):
  `Right-drag orbit · Shift pan · Wheel zoom · F frame · W move · E turn · R size · Tab plan · / ask`.

---

## 3. Left panel

### 3.1 Items (outliner)
- Search (`Ctrl/Cmd+F` focuses): matches name, id, kind, sign text.
- Filter chips: `All · Structures · Paths & fences · People · Cameras · Pinned · With checks`.
- Groups (fixed order, collapsible, count on the right): **Site** (ground, underlay, site size), **Structures**,
  **Rows and grids** (generators, expandable to their pieces), **Paths and fences**, **People** (crowd zones, queues,
  walks, seated), **Dressing** (tables, trees, bunting, poles), **Cameras**.
- Row (28 px fine / 44 px coarse): kind icon · name (label, else id) · facts in mono (`26×15`, `7,000`, `1,012 m`) ·
  check dot (red/amber, count) · **pin** column · **eye** column (hide in viewport; not saved to the plan, per person).
  Columns are Blender's restriction columns, two only.
- Interactions: click selects (and frames on double-click); Shift/Ctrl multi-select; drag a row onto another to set
  `on`/`inside` is **not** in v1; F2 renames (writes `label`, never `id`; ids stay stable for Claude and links);
  context menu: Frame · Pin/Unpin · Duplicate · Delete · Ask Claude about this · Copy id.
- Claude-made items carry a small `C` badge until a person edits them (`owner: 'claude'` in `sets.structures`,
  plan §3).

### 3.2 Kit (asset browser)
- Catalogs as a left column inside the panel (Blender): **Stages & screens** (stage, arch, led_wall, line_array,
  banner/sign), **Stalls & shops** (stall, shop, tent, toilet_block, stall_grid, shop_row, row), **Rides** (wheel,
  ride), **Barriers & paths** (fence, path, pole_row, banner_row, bunting), **People** (crowd_zone, queue, walk,
  seated), **Dressing** (table_rule, tree_scatter, prop, giant_can, deck), **Saved** (the agency's saved prefabs,
  later), **Sites** (saved sites, plan §12.3).
- Tile: a 3/4 thumbnail rendered once by the engine per kit version and cached (no live 3D in the list), name,
  default size (`26×15×14 m`).
- **Place**: drag a tile into the viewport: the footprint follows the cursor with snapping live; release places it
  with the kind's defaults and selects it. Or click a tile, then click in the viewport (Enter places at the view's
  centre). Lines and areas (fence, path, crowd zone) start the Line/Area tool instead of dropping.
- **Draw tools** in the band (plan §12.1): Box `B`, Line `L`, Area `A`, Point `Shift+P` (`P` is Pin). A drawn shape asks "What is it?"
  with the deterministic word table (`set/link/chooser.ts` shares it): typing `bar` offers *tent* first.

### 3.3 Refs
- The refs linked to this set from the canvas, grouped by role (`site_map`, `artwork`, `logo`, `texture`, `reference`,
  `layout`), each with a thumbnail, its name, and **where it is used** (`on 3 surfaces`).
- Drop pictures here (or anywhere in the room): they become canvas picture cards already linked (plan §12.1), going
  through the link chooser (§7.2).
- Drag a ref onto a surface (Look) or onto the ground as a site map (Layout).

### 3.4 Surfaces (Look) and Shots (Shots): see §7.1 and §8.1.

---

## 4. Properties (the Inspector slot in the Booth)

### 4.1 Layout of the panel
Top of the Booth, while something is selected (as in the Edit room). With nothing selected it shows **Set**:
name, site size and use (`outdoor`/`stand`), counts table, people total, time of day, and Phase sign-off (§10).

```
Set › Rows and grids › Food court            [pin ▢] [⋯]
Food court  · stall grid · 24 stalls          (C badge if Claude's)
[ search properties ]
▸ Place      at 92, −24 · faces "food_path"
▸ Size       6 × 4 · pitch 6 m · aisle 7 m
▸ Its own    stall 4 × 3 m · back 0 · flags ✓
▸ Look       names (24) · sign · colour            ← "Claude may change look, even when pinned"
▸ People     (zones only) count, density, mood
▸ Checks     2 warnings on this item (links to the dock)
▸ Advanced   overlap ok · on path ok · note
```

- Groups follow Figma's order: what · where · how big · its own settings · look. Groups open by default:
  Place, Size, Its own. Their open state is remembered per kind.
- **Search** filters fields by label and by field name (`aisle`, `w`), Unreal-style.
- **Multi-select**: fields common to all selected kinds; differing values show `Mixed`; typing sets all (one step).
- **Validation inline**: an issue whose `field` path matches a control (`validate.js` `P(path)`) puts its message
  under that control in `--alert`, and the control's border goes red. The engine's message is shown as written.
- Every field change is one undo step and, when it is a placement or size field, pins that part (§5).

### 4.2 Schema → control table (from `validate.js`)
The inspector is generated from `SCHEMAS[kind]` (META + PLACE + kind fields for structures; META + generator fields
for generators). A **label table** (`set/panels/labels.ts`) gives each field a human label, group and hint; a field
with no row falls into Advanced with its raw name (so a new engine field is visible on day one, never hidden).

| Schema type | Control | Details |
|---|---|---|
| `num` with `size` | number field + unit `m` | scrub by dragging the label (Shift ×10 finer); arrows step 0.5 m; min shown as placeholder; `hi` enforced |
| `coord` | number field `m` | `at` is a pair: two fields `x` `z` side by side |
| `angle` | dial (32 px) + number `°` | 15° detents; `yaw` and `zone.yaw` |
| `count` | stepper + number | `lo..hi` from the schema; counts that may be 0 say "none" at 0 (CONTRACT-c6 "Counts of 0") |
| `spacing` | number `m` | `lo` 0.5 m ("closer than 0.5 m: check the units") |
| `bool` | switch | |
| `enum` ≤ 4 values | segmented | `site.use`, `side`, `align`, `fit` |
| `enum` > 4 | select | `piece` in `row`, `face` compass names |
| `ref` | item picker: search list of items of allowed kinds + eyedropper (click an item in the viewport) | `along`, `on`, `for`, `rel.east_of` … |
| `color` | swatch + hex field; CSS names accepted | stored as a number (structure) |
| `css` | swatch + hex | stored `#rrggbb` (signs) |
| `tuple` | linked fields with a chain toggle | `stall: [w, d]`, `size: [w, d]`, `hull` |
| `list` of scalars | chip list with add | `colors`, `names` (names: a "24 names" button opens a two-column editor; paste one per line) |
| `list` of objects | repeatable rows | `gaps`, `openings`, `art` lists, `points` (points edited in the viewport; the list is read-only + count) |
| `obj` | nested group | `rel`, `zone`, `banner`, `flag`, `wrap` |
| `anyOf` | mode switch, then that type's control | `face`: Compass · Toward item · Toward point · Path |
| `artSlot` | **Surface card** (§7.3) | `art.led`, `sign`, `wrap` |
| `pin` | the pin control (§5) | |
| `str` | text field (`label`, `title`), textarea (`note`) | lengths from `max` |

Kind-specific facts shown read-only under the title (from the build result, not the plan): generator counts
(`placed 18 of 20`, `rule_unsatisfiable` when short), crowd zone `7,000 people · 1.6 /m²`, fence `1,012 m · 253 panels`,
path length.

### 4.3 People zones (what planners check)
Crowd zone inspector shows: count, free area (m²), **density** (people/m²) with a bar marked at 2 /m² (planning
figure) and 4 /m² (unstable), `face`, `mood`, `queue`, `seated`, `keep_paths_clear`. Density above `density_max`
raises the engine's `crowd_density` check. The numbers are labelled "for the picture, not a safety assessment"
(open decision 9).

---

## 5. Pins and locks

Engine facts (`validate.js pinOf`, `plan.js proposalSteps`, `CONTRACT-c6`): `pinned` is `false`, `true`, or a list
of `pos | at | rot | rot_deg | yaw | size`. A pin locks **placement, not look**. Only a person can pin or unpin;
Claude's changes to `pinned` are refused. Claude may change look fields (`art, sign, names, color, colors, tint,
flags, awnings, label, note, title, mood`) on a pinned item.

**Interface**
- **Auto-pin on person edits** (plan §12.4): moving pins `at`; rotating pins `yaw`; resizing pins `size`. A toast,
  once per session: "Pinned where you put it. Claude won't move it. Unpin". A setting turns auto-pin off (per person).
- **Pin control** in the inspector head: a toggle button `Pinned` with a ▾ that lists the parts (Place · Turn · Size)
  as checkboxes. All three on = `true`.
- **Shown everywhere**: viewport label gets a pin glyph; outliner pin column filled; the Kit-placed ghost never
  snaps *into* a pinned footprint.
- **Pinned generators**: pinning a row pins the whole row (its pieces move only with it).
- `P` toggles pin on the selection (Blender-literate users expect H/Alt+H for hide: also bound, hide is per-person).
- Pins are kept in the plan item (`pinned`), so Claude's prompt sees them (plan §6.1).

---

## 6. Claude: asks, proposals, review

### 6.1 Asking
- **Ask box** at the Booth's bottom (`AskDock` pattern): a text field "Tell Claude what to change…", the
  **selection as scope chips** (`Food court ×`), attachments (refs, a sketch node), and `Ask` (Enter).
  `/` focuses it from anywhere in the room.
- **From a brief** (empty set, §11.2): the empty state offers "Start from the brief" (if a Brief node is linked),
  "Describe it", "Draw it", "Start from a saved site".
- **Rounds** run in the browser (`set/agent/loop.ts`, plan §6.1): plan → worker compile + checks → views → next
  round with the failures, max 3. The Booth card shows the rounds as steps: `Round 1 · 14 items · 9 checks`
  `Round 2 · fixed 6 lanes` `Round 3 · ready`. Stop is always there.
- Claude's views sent each round are **marked views** (ids drawn on the frames, LayoutVLM): the same pictures show
  in the card ("What Claude looked at").

### 6.2 The proposal card (Booth)
When a round ends with a proposal, a card arrives in the Booth and the band primary becomes **Review proposal**
(with the change count). The viewport shows the ghost at once (all changes ticked).

```
Set agent · Proposal · v14 → v15                          now
"Two rows of stalls facing the food path; widen the aisles to 4 m."
Checks if applied:  fixes 6 lanes  ·  adds 1 camera warning
[▾ Alternatives: A (this) · B · C]   small plans, each with its check counts

ADDED (2)          ☑ path "food_link" 46 m · 6 m wide          why ›
                   ☑ stall_row "food_east" 12 stalls along it   needs food_link
CHANGED (3)        ☑ "food"  pitch 6 → 8 m · aisle 7 → 4 m      why ›
                   ☑ "bar"   at 55, 82 → 60, 82 (5 m east)
                   ☐ "can"   colour → #1F6FEB                    (look)
REMOVED (1)        ☑ "tables" table rule
REFUSED (2)        ⊘ "main" is pinned: the change to at was refused
                   ⊘ Removing "street" … "shops" is placed from it
                     [Unpin "main" and ask again]  (person only)

[ Apply 6 changes ]  [ Discard ]   Undo after applying: one step
```

- **Grouping and rows**: Added · Changed · Removed · Refused. Each row: checkbox, item name (label/id quoted as the
  engine quotes), kind, a one-line **diff in units** (`pitch 6 → 8 m`), and `why ›` (Claude's per-change note: the
  patch needs a `why` per change, open decision 4; until then the item's `note`).
- **Hover a row** → the viewport highlights that change and dims the others; **click** frames it.
- **Dependencies**: a change that refers to another change (`REFS` in `plan.js`: `along`, `on`, `for`…) shows
  `needs food_link`; unticking `food_link` unticks and greys its dependants with "needs food_link".
- **Preview**: ticking/unticking rebuilds the preview of the ticked subset with `applyProposalAsync` on a copy of the
  plan (worker, sliced, never over 50 ms a task), then a boxes-mode compile for checks. The "Checks if applied" line
  updates (new vs fixed checks by `check`+`id`). Debounced 250 ms.
- **Refused** rows come from the engine's issues (`pinned_moved`, `proposal_refused`, `unknown_ref`, `dup_id`), with
  its message verbatim. They are never applied. "Unpin and ask again" is offered for `pinned_moved` (a person
  action, then a new round). "Too big to check… send it in parts" is shown as written.
- **Stale** (`stale_proposal`: `base_version` ≠ plan version, because someone edited meanwhile): the card shows
  "The set changed since Claude proposed this (v14 → now v16)" with **Ask again on v16**; Apply is disabled.
- **Apply** writes the ticked changes through `applyProposalAsync` as **one undo step** labelled
  `Apply Claude's proposal (6 changes)`, adds a History checkpoint, bumps `version`, and leaves the card as a
  record ("Applied 6 of 8 · by Sam · Undo"). **Discard** keeps the card collapsed in History.
- **Nudging a ghost** before applying (interaction-required pattern): dragging a ghost item edits that change's
  values in the proposal (not the set), and the row shows `edited by you`. v1: move only.
- **Alternatives**: if Claude returned alternatives (max 3), they show as 120 × 80 plan thumbnails with their check
  counts (Forma Compare); picking one swaps the ghost. Uncertainty is shown as alternatives, never as percentages.
- Only one proposal is open at a time; a new one while another waits asks "Replace the waiting proposal?".

### 6.3 Asks and notes
- **Asks** (`AskCard`): when Claude needs a person ("Row 3 sits 1.2 m into the east path. Move it?") with 2–3
  options, one recommended, and Later. Choosing an option becomes a one-change proposal applied at once (still one
  undo step, still pin-checked).
- **Notes**: what Claude did or found, with check pills (`✓ fence ✓ fire lanes ▲ 1 path`).

---

## 7. Look: surfaces, art and naming

### 7.1 Surfaces list (left panel, Look)
- Grouped by **surface kind** (`contracts/surface-kinds.json`): LED walls, Stage towers, Fascias, Banners, Fence
  wraps, Labels, Pole banners. Each group shows `n surfaces · m with art`.
- Row: thumbnail of the current art (or the sign text in its colours), surface id (`main.led`), size in metres and
  pixels needed (`9.6 × 5.4 m · 2,880 px wide`), and status: ✓ fits · ▲ soft (`artwork_soft`) · ▲ cut
  (`artwork_cut`) · ▲ distorted · ✕ unreadable (`artwork_unreadable`).
- Clicking a row selects the surface and frames it in the viewport at a straight-on view.
- **Multi-select** a group (`Select all fence wraps`) and set art once: one undo step (a fence's wrap is one
  `wrap` slot with an `images` list; 253 panels are one surface group, not 253 edits).

### 7.2 Linking a ref (deterministic naming, plan §5.3)
Dropping or pasting a picture, or dragging a canvas ref onto the set, runs the **chooser**:
1. **Name first**: the word table maps the file/ref name to a role (`banner`, `wrap`, `led`, `logo` → artwork;
   `wood`, `deck`, `floor`, `tile` → texture; `map`, `plan`, `site` → site_map). A match links at once with a toast
   saying why ("Linked as artwork: the name says banner").
2. **Otherwise image facts** (worker, < 50 ms): seamless square → texture; large, pale, thin lines → site map;
   text or brand colours → artwork; else reference.
3. The **chooser popover** (always 4 options in a fixed order, best guess first and pre-selected; keys 1–4):
   `1 Artwork · 2 Texture · 3 Site map · 4 Reference`, the **name field** pre-filled by `suggestName`/`putNamedRef`
   (`lib/names.ts` key pattern), and the target if dropped on a surface (`→ fence.wrap`). **Enter links and names**.
   No model call; the same picture and name give the same suggestion every time.
- Dropped **on a surface** in the viewport: compatible surfaces glow while dragging (Blender material drop); the
  surface takes the art with the kind's default fit; the chooser still names it.

### 7.3 The Surface card (inspector for a surface; also used for `artSlot` fields)
- Preview at the surface's aspect with the **safe area** (`safe`, default from the surface kind) and crop marks;
  what will be cut is shaded.
- Source: `Picture` (a linked ref, chosen from Refs or dropped) or `Text` (text, sub, fg, bg, align, `min_px`), the
  schema's `artSlot` fields.
- Fit: segmented `cover · contain · fill · stretch · tile` (schema `fit`), copies (1–8), `blank_ok`.
- Facts: surface size in metres; **pixels needed** for the closest camera (`run.js surfaceViews`: screen width at
  1080p) vs the file's pixels; texels per pixel; "Link a file at least 3,200 px wide" when soft.
- Make art for this… (band primary in Look): opens the existing generate flow with the surface block
  (`kind, size_m, px_per_m, seamless`, plan §6.2). Logos are never generated: the logo is composited exactly.
- **Swaps are instant**: `atlas.replace(id, src)`; big art returns `pending` and shows a 2 px progress bar on the
  surface row; a newer swap wins (CONTRACT-c6 Images).
- **Look variants** (`dressings`, plan §3) are v1.1 (§14); v1 has one look.

---

## 8. Shots: cameras, moves, timeline

### 8.1 Shot list (left panel, Shots)
- One row per shot = **one camera** (+ its move if it has one) (Unreal: one camera per shot). Row: 16:9 thumbnail
  (the camera's last view), name, lens (`24 mm`), length (`6 s`), move badge (`Drone rise`), check dot.
- Order = the order shots go to the Storyboard; drag to reorder.
- **+ Shot from this view** (`C`): saves the current viewport as a camera (Cine Tracer "take a picture").
- **+ Shot from a template**: Drone rise · Orbit an item · Walk the path · Dolly in · Crane up · Ride the wheel
  (attached camera, `attach: "wheel.gondola[0]"`) · Static. A template asks for its subject (an item, a path) by
  eyedropper and writes deterministic keys (§8.3).

### 8.2 Camera in the viewport and the inspector
- Cameras show as frustums (Plan and Orbit) with their name; a selected camera's move shows as a path with key dots
  and its direction arrows, on the plan inset too (Shot Designer's diagram).
- **Look through** (`Numpad 0` or double-click a shot): the viewport becomes the camera, masked to its aspect with
  rule-of-thirds and title-safe guides; navigation then *moves the camera* (writes keys at the playhead if the shot has
  a move, else moves the static camera), with `Esc` to step out.
- Inspector: name; **lens** as mm with presets `14 · 24 · 35 · 50 · 85` (one 36 mm full-frame filmback; the plan
  stores `fov`, the field shows mm, Unreal Cine Camera); **height** in words and metres (`eye level 1.7 m`,
  `drone 60 m`); aspect `16:9 · 9:16 · 4:5 · 1:1` (`aspect`); attach (ride a gondola); note.
- Camera checks inline: `camera_inside`, `camera_occluded` (`45 % of the view is blocked by "tree_17"`),
  `near_clip`, `crowd_hidden`, `artwork_soft` for what it sees. Fix buttons: Raise 1 m · Move back 2 m · Hide the
  blocker in this shot (v1.1).

### 8.3 Moves and the timeline (bottom dock, Shots)
```
▶ 00:03.2 / 00:06.0   [Ease: Smooth ▾]  [Speed: steady ▾]   ◆ Key (K)   Loop   Length 6 s
Shots  │ Gate in 4s │ Drone rise 6s │ Main stage 5s │ Walk the street 8s │ Wheel 6s │      (strip, drag edges = length)
Keys   │◆────────◆──────────◆│  (selected shot)
Checks │      ████ occluded by "bar" 2.1–3.4 s                                      (red bands)
```
- Top: transport (Space play/pause, J/K/L, ←/→ one frame at 25 fps, Home/End), time readout, length.
- **Shot strip**: blocks sized by length; the selected block expands into the key lane. Edge-drag changes length
  (keys scale with it).
- **Key lane**: diamonds at `keys[].t`; drag to retime; click jumps; `K` sets a key from the current look-through
  view; Delete removes. Each key holds `pos`, `look`, `fov` (`validate.js KEY`).
- **Ease presets** instead of a curve editor: Smooth (ease in/out), Steady (linear), Ease in, Ease out.
  Speed presets reparameterise by arc length so a walk doesn't speed up between keys.
- **Check lane**: `camera_path_collides` and moving `camera_occluded` results drawn as red/amber bands at their
  times (the engine reports `t`); clicking a band jumps there.
- Limits shown, not hidden: max 600 s per move, 500 keys (`LIMITS`).
- Templates write keys deterministically from the scene: Walk the path samples the path's centre line at 1.7 m;
  Drone rise goes from 3 m to 60 m over the subject; Orbit is 8 keys on a circle at the subject's height × 1.5.

### 8.4 Guides and views out
- **Send views to Storyboard** (band ⋯ and the node's selbar): each shot's frame at the shot's aspect → `relay.upload`
  → ref (role `layout`, key `set_<camera>`) → link `set → storyboard` (plan §5.2 `views.ts`).
- **Render guide** per shot: a deterministic `frame(t)` render to MP4 in the browser (WebCodecs, plan M5), shown as
  progress in the JobTray; never blocks the room.

---

## 9. Hand-over to video (Make video…)

A sheet over the Shots workspace (full height, 960 px wide, `Float`-style surface), opened by the band primary.
Left: the shots to send (checkboxes, all ticked), each with its guide thumbnail and length. Right, for the selected
shot (or all, when "Same for every shot" is on):

1. **Style**: `Realistic · Claymation · Miniature · Custom`, each a set of style words + style refs (refs by role,
   strongest first, capped per model: plan §12.5 `refs.ts`). Changing style changes only words and refs.
2. **What the model gets** (`SendDisclosure` rows, the host's "What the X agent will send"):
   guide video (length, aspect, fps) · keyframes at chosen seconds (restyled first) · references (by role, with
   thumbnails) · **the prompt** · logo lock (exact artwork composited after, on: masks from the surface-ID pass).
3. **The prompt**: written by `buildPrompt` from the set (its "Rules: …" sentence first, the scene sentence
   "An outdoor event site…" / "An exhibition stand…", contents and sizes, time of day, crowd, the move, the style).
   Camera move and subject action are separate sentences (Runway guide). Editable; an edited prompt shows
   `edited · Reset` and is kept per shot. Sign text appears only inside the JSON sign list (CONTRACT-c6).
4. **Model** (`ModelPick`, Auto first) and the **segments** the model's length limit needs (`6 s → 1 segment`,
   `14 s → 2 segments, keyed by the last frame`).
5. **Make 4 clips** (`PaidButton`): confirms with what it makes ("4 clips of the festival, claymation, 24 s in all,
   on the chosen model"). **No price**: costs are in Decisions.

Results land in the Edit room as takes of their shots (`set_render` generation kind, plan §6.4) and as Wren's
(Camera agent) cards in the Booth.

---

## 10. Checks (issues) panel

### 10.1 Where
- **Checks chip** in the band: `✕ 2  ▲ 9` (errors, warnings; info hidden unless the filter asks). Click opens the dock.
- **Bottom dock, Checks tab** (196 px): a table, newest build's checks, grouped:

| Group | Checks (`plan.js LEVEL`) |
|---|---|
| Plan input | `invalid_size, invalid_number, invalid_field, invalid_site, unknown_kind, dup_id, unknown_ref, relation_conflict, relation_cycle, too_many, build_failed` |
| Safety and layout | `fire_lane, blocked_path, entrance_blocked, path_narrowed, overlap, out_of_site, crowd_density, motion_envelope, low_clearance, rule_unsatisfiable` |
| Cameras | `invalid_camera, camera_inside, camera_occluded, near_clip, camera_path_collides, crowd_hidden` |
| Art | `artwork_cut, artwork_soft, artwork_lowres, artwork_distorted, artwork_empty, artwork_unreadable, artwork_small, text_overflow, text_hyphenated, font_missing, font_fallback, sign_empty, slot_skipped` |
| Budget | `budget_calls, budget_tris, budget_texture` |
| Claude | `proposal_refused, pinned_moved, stale_proposal` (live in the proposal card, also listed here while it is open) |

- Row: severity icon (✕ error `--alert`, ▲ warn `--warn`, ● info `--muted`), the item (quoted), the engine's
  `msg` verbatim (it is already plain English and quoted per CONTRACT-c6), `count` when grouped (">50 … reported
  as one issue": `62 lanes`), and actions:
  - **Show** (jump-to): selects `ids` (or `id`), frames them, and draws the issue on the set (a lane as a red band
    with its width and need: `1.99 m · needs 4 m`; an overlap as the overlapping area; an occluded camera as its
    blocked fraction). Keyboard: ↑/↓ moves, Enter = Show.
  - **Fix**: when the check has a fix patch (§10.2), applies it through the proposal pipeline (pins respected,
    one undo step); the button names the action (`Move "bar" 1.2 m north`, `Widen aisle to 4 m`).
  - **Ask Claude**: sends the check(s) as the scope of a new round ("Fix these 6 lanes without moving pins").
  - Fix text when no patch exists: the engine's `fix` string, in `--muted`, under the message.
- Filters: severity, group, "on the selection", "new since last build".
- Errors also mark the item's outliner row and its inspector field (§4.1). Invalid input never blocks the rest of
  the set: the item is left out and says why (validate.js), so the dock is where people find it.

### 10.2 Fixes (contract change, open decision 5)
The engine's `fix` is text today. v1 adds an optional `fix_patch` (a proposal-shaped patch) to issues the engine can
fix deterministically, so a fix is applied exactly like a proposal and can never move a pin:

| Check | Fix patch |
|---|---|
| `overlap` | move the `mover` (already chosen in `plan.js`) by `depth + 0.1 m` along the separating axis |
| `fire_lane` (generator) | raise `pitch`/`aisle` to `need`; (two units) move the unpinned one by `need − gap` |
| `out_of_site` | bring the footprint inside, 0.5 m margin |
| `blocked_path` (fence) | add a `gaps` entry `{ at, width: path.width }` |
| `camera_inside`, `near_clip` | raise or step back the camera to clear 1.6 m (`CAM_CLEAR`) |
| `low_clearance` | raise `h` to 4 m |
| `text_overflow`, `artwork_cut` | switch `fit` to `contain` |

Others show Ask Claude only. If the engine work is not ready, the UI computes the first three in `set/checks/fixers.ts`
and still applies them through `applyProposalAsync` (no second path that could move a pin).

---

## 11. Core tasks, step by step

### 11.1 Block out a festival from a brief (Layout)
1. On the canvas, link the Brief node and two reference pictures to a new Set node (`+ Node → Set`). The chooser
   names the pictures (`ref_map` → site map by name, the moodboard → reference).
2. Open the Set. The empty state shows "Start from the brief" (the brief is linked). Click it.
3. A site prompt appears first if no site map is linked: width × depth, outdoor/stand (prefilled from the brief if it
   says). With a site map: two-point scale (click two points on the map, type the distance) and north.
4. The Booth shows the round card: `Round 1 · reading the brief… · 22 items · 14 checks`, `Round 2 · fixed 9`,
   `Round 3 · ready`. The viewport builds progressively (§12.1).
5. The proposal card arrives with everything ticked and the ghost on an empty site; "Checks if applied: 2 warnings".
   Alternatives B and C show as small plans.
6. Untick "trees_in", click **Apply 21 changes**. One undo step; the plan is version 1.

### 11.2 Move and pin the main stage
1. Click the main stage (or find it in Items). The gizmo shows Move.
2. Drag it north; guides read `centred on "main_path"` and `14.0 m to "crowd_main"`. Type `20` Enter to move it
   exactly 20 m.
3. Release: the label gets a pin glyph, the toast says "Pinned where you put it". The inspector's pin shows
   `Pinned · Place`.
4. Press `E`, drag the ring to 180°, release: pin parts now Place + Turn.
5. The checks re-run (boxes compile in the worker, < 300 ms for the festival); a new `camera_occluded` appears for
   "gate" camera, shown in the dock.

### 11.3 Accept part of a proposal
1. Select the food court and type in the Ask box: "Make the aisles fire-lane wide and add a second row along the food
   path." Ask.
2. The proposal card: Added 2 · Changed 3 · Removed 1 · Refused 1 (`"main" is pinned: the change to at was
   refused`). Ghost shows in the viewport.
3. Hover "bar at 55,82 → 60,82": the ghost of the bar highlights; you don't want it: untick. The preview rebuilds;
   "Checks if applied" updates to `fixes 6 lanes`.
4. Untick "path food_link": its dependant "stall_row food_east" greys with "needs food_link". Tick it back.
5. Drag the ghost of "food_east" 2 m west (edited by you).
6. **Apply 5 changes**. One undo step `Apply Claude's proposal (5 changes)`; Ctrl+Z takes all five back.

### 11.4 Put brand art on the fence wraps (Look)
1. Press `2` (Look). In Surfaces, open **Fence wraps** (`1 surface group · 1,012 m · 253 panels`).
2. Drag `wrap_brand.png` from the desktop onto the fence in the viewport. Fences glow as targets while dragging.
3. The chooser opens: `1 Artwork` pre-selected (the name has "wrap"), name `fence_wrap_brand`, target `→ fence.wrap`.
   Enter.
4. The wrap updates in place (instant swap; large art shows a progress bar on the row, then lands).
5. The Surface card shows Fit `tile` (the kind's default for wraps), `1.0 × 1,012 m`, `needs 4,800 px per repeat at
   the gate camera`, the file has 6,000: ✓.
6. A check appears: `artwork_cut` on the gate camera's view where the wrap meets the arch: Fix `contain`.

### 11.5 Set up a drone shot and a walk-through (Shots)
1. Press `3` (Shots). `+ Shot from a template → Drone rise`; eyedropper the main stage. A camera "Drone rise" is made
   with keys at 0 s (3 m) and 6 s (60 m), lens 24 mm, 16:9.
2. Look through it (double-click). Scrub the timeline; at 2.1–3.4 s a red band: "occluded by "bar"". Click the band,
   then raise the start key 4 m (drag in look-through, K). The band clears after the check re-runs.
3. `+ Shot from a template → Walk the path`, pick "street" with the eyedropper: eye-level keys along the path's
   centre line, 8 s, Steady speed.
4. Reorder: drag "Walk the street" after "Drone rise". Send views to Storyboard.

### 11.6 Fix a fire-lane issue
1. The band chip shows `▲ 9`. Open Checks; filter Safety. Row: `The lane between "food/6" and "food/7", two pieces of
   "food", is 1.99 m wide for 8 m; an emergency lane needs 4 m` ×6, grouped.
2. **Show**: the lanes are drawn as red bands with `1.99 m · needs 4 m`; the camera frames the food court.
3. The row's Fix button names exactly what it will set: **Fix: pitch 6 → 8.1 m** (the fix patch for a grid lane raises
   `pitch` until every gap is at least 4 m). Click it: one undo step; the checks re-run and the 6 lanes clear.
4. If "food" is pinned with Size, the fix is refused like any proposal change ("food" is pinned…) and the row offers
   **Ask Claude** (which can only change unpinned items) or **Unpin**.

### 11.7 Hand over to video
1. In Shots, **Make video…**. All 5 shots are ticked; untick "Static gate".
2. Style **Claymation**: style words change, two clay references from the canvas are attached by role.
3. Open "What the model gets" for "Drone rise": guide 6 s 16:9 25 fps, keyframes 0 s and 6 s, 3 refs, the prompt,
   logo lock on.
4. Edit one sentence of the prompt; it shows `edited · Reset`.
5. **Make 4 clips** → confirm "4 clips of Main field, claymation, 26 s in all". Jobs show in the JobTray; results land
   in the Edit room as takes.

### 11.8 Comment for the client
1. Press `Shift+C` (Comment). Click the main stage: a comment pinned to the item ("Can the LED wall go wider?"),
   which follows the item when it moves. Click the ground: a comment pinned to a point.
2. Others see the pin numbered; replies thread in the Booth's notes; resolving hides the pin.

---

## 12. States

### 12.1 Loading and building (no main-thread task over 50 ms)
- The engine already slices work (`compileAsync`, `loadAsync`, `budgetAsync`, `applyProposalAsync`, `yieldToMain`)
  and a newer build supersedes an older one (`runPlan` `gen`). The UI shows the build's **phases** from the engine's
  phase marks (`__phases`: `start, shrunk, compiled, loaded`) plus budgets:

  `Reading art · Laying out · Checking · Building 3D · Measuring cameras` as a 5-step line at the viewport's top
  centre, each step ticking; never a full-screen spinner after the first open.
- **First open** of a saved set (budget ≤ 3 s): the card's picture is shown at once as the viewport background,
  the plan-view boxes come next (boxes mode), then full detail; the room is usable as soon as boxes are on screen
  (selection, inspector, outliner all work on the plan data, not the meshes).
- **Rebuild after an edit**: the old scene stays on screen until the new one is ready (no flash), with a 2 px progress
  line at the viewport top. Superseded builds are dropped silently.
- **Art swaps** with big files: per-surface progress bar; the surface shows its background until the art lands.
- A `longtask` observer (as in `run.js`) logs any task over 50 ms to the dev console and to the bench in CI.

### 12.2 Empty
- **New set, nothing linked**: centre card in the viewport: "Start a set" with four choices: From the brief
  (disabled with a reason if no brief is linked) · Describe it (focuses the Ask box) · Draw it (Box tool) · A saved
  site. Below: "Site 120 × 80 m outdoor · change".
- **Empty list states**: Items "Nothing on the site yet"; Surfaces "No surfaces yet: stages, banners, fences and
  stalls have them"; Shots "No shots yet. Press C to save this view as a shot."; Checks "No checks. Nice." only after
  a build ran.

### 12.3 Errors
- **Bad input** (plan text from Claude, a paste, an old file): the item is left out with its error (`validate.js`);
  the item still appears in the outliner, struck through with ✕ and "left out: …"; the rest builds.
- **Build failed** (`build_failed` issue from `runPlan`'s catch): a banner in the viewport "The set couldn't be built:
  <message>. The last good build is shown." with Report.
- **WebGL context lost**: overlay "The 3D view stopped (the graphics card reset). Rebuilding…" and rebuild from the
  document (`Viewport.tsx` plan §5.2). Three losses in 5 minutes: switch to Plan-only view with a note.
- **No WebGL2**: the room opens in Plan-only mode (a 2D canvas drawing of footprints from the compiled plan) with all
  panels working.
- **Relay failures** (Claude round, upload, generate): the Booth card shows the job's error with Retry
  (`FallbackNotices` patterns).
- **Save conflict** (`SaveConflict.tsx`): the host's flow.

### 12.4 Over budget
- Budget chip amber/red (§2.6). Budget checks (`budget_calls`, `budget_tris`, `budget_texture`, `crowd_hidden`) in
  the dock with their `fix` text.
- Texture budget: the engine already redraws all art smaller to fit and says so (`budget_texture` warn with
  `scale`); the Surfaces list shows `drawn at 62 %` on affected rows.
- Live fps under 30 for 3 s while navigating: the viewport drops to 0.5 resolution while moving and shows
  "Reduced detail while moving" in the chip; crowd beyond 80 m becomes the carpet (engine LOD).

---

## 13. Keys, undo, collaboration

### 13.1 Keyboard (shown in the command palette and `?`)
Default map is W/E/R (industry-compatible); Blender's G/R/S are aliases where they don't clash. Mac: Cmd for Ctrl.

| Action | Key | Blender alias |
|---|---|---|
| Select tool | Q | |
| Move | W | G |
| Rotate | E | R (with Blender map on) |
| Size (parameters) | R | S |
| Box / Line / Area / Point draw | B / L / A / Shift+P | |
| Measure | M | |
| Comment | Shift+C | |
| Frame selection / Home | F / Home | Numpad . / Home |
| Plan ↔ 3D | Tab | Numpad 7 |
| Fly / Walk | hold right-drag / Shift+W | Shift+` |
| Look through camera | Numpad 0, double-click shot | Numpad 0 |
| Save view as shot | C | |
| Set key | K | I |
| Play / pause | Space | Space |
| Pin / unpin | P | |
| Hide / unhide all (per person) | H / Alt+H | H / Alt+H |
| Duplicate | Ctrl+D | Shift+D |
| Delete | Delete / Backspace | X |
| Undo / redo | Ctrl+Z / Ctrl+Shift+Z | |
| Ask Claude | / | |
| Command palette | Ctrl+K | F3 |
| Workspaces | 1 / 2 / 3 | |
| Left panel / Booth | [ / ] | |
| Snap suspend | hold Ctrl | hold Ctrl |
| Axis lock | Shift, or X / Z while moving | X / Z |
| All keys | ? | |

Keys are ignored while a text field has focus. A **Blender preset** toggle swaps Rotate to `R`,
Size to `S` and makes middle-drag orbit.

### 13.2 Undo, redo and history
- The host's document undo (`doc/undo.ts`, clan-store LocalUndo): one user action = one step; a step someone else
  has changed since is skipped with the host's notice. Not a separate yjs UndoManager (the build plan §12.4 says yjs
  undo manager: use the host's, to stay in step with every other editor; rework risk avoided).
- Steps: a drag (move/rotate/resize, including its auto-pin), a field change, a paste, an applied proposal (all its
  changes), a fix, an art link (link + swap), a camera key edit, a template shot.
- Not steps: view changes, selection, hide, previewing a proposal, a build.
- The band's ↶ ↷ (`UndoButtons`) say what they would undo (`Undo: move "main"`).
- **History** (`History.tsx`, the ⋯ menu): applied proposals as named checkpoints ("Claude: aisles to fire-lane
  width · 5 changes · Sam"), restorable as a new step.

### 13.3 Collaboration and comments
- **Presence** (if the store's sync exposes awareness; open decision 10): avatars in the shell bar's right; each
  person's selection outline in their colour; "Follow" on an avatar makes your viewport follow theirs (Figma
  observation, opt-in per person).
- Two people editing the same item: last write wins per field (the store's merge); a drag in progress by someone else
  shows their outline moving; an applied proposal whose `base_version` is stale is refused (`stale_proposal`).
- **Comments**: pinned to an item (follows it) or a ground point; numbered pins; clustered when zoomed out; thread
  and resolve in the Booth; visible to viewers (client review links are the host's sharing, not Set's).

---

## 13b. Accessibility and performance constraints

**Accessibility**
- Everything in the viewport has a panel equivalent: select from the outliner, move by inspector fields, checks in the
  dock, cameras in the shot list. The viewport canvas has `role="application"` with an `aria-label` and a live region
  that announces selection ("Main stage, stage, 26 by 15 metres, pinned") and check counts after each build.
- Keyboard-only placement: arrows nudge the selection 0.5 m (Shift 5 m), `[`/`]` rotate 15° when the viewport has
  focus (panels use `[`/`]` only when it doesn't).
- Focus ring `--ag-act` 2 px (styles.css). Contrast: text on panels uses `--ink`/`--muted` (≥ 4.5:1, tokens.test.ts);
  viewport labels sit on a `--card` chip, never on the 3D picture directly.
- Colour never alone: severities have icons (✕ ▲ ●), ghosts have patterns (hatch for removed, dashed for refused).
- Reduced motion (OS or account): no camera fly-to animations (cuts instead), no pulsing.
- Touch targets 44 px on a coarse pointer; 32 px rows on a fine pointer.

**Performance (laptop, integrated GPU; build plan §4.1)**
- Draw calls ≤ 300, triangles ≤ 2 M, texture memory ≤ 256 MB, 60 fps editing (never below 30), first view ≤ 3 s,
  no main-thread task over 50 ms; Layout (boxes) ≤ 50 draw calls for 100 boxes.
- UI rules that keep those: overlays are one SVG layer (not DOM per label), labels culled to the 60 nearest/most
  important; the outliner and kit are virtualised lists; inspector re-renders only the selected item; proposal
  previews compile in the worker; kit thumbnails are pre-rendered images; the plan inset renders at 1 fps while the
  main view moves, and on demand otherwise; the viewport renders on demand.
- React never holds meshes: the room passes plan data and receives ids; `set-engine` owns the scene.

---

## 14. Out of scope for v1
- Look variants/dressings and side-by-side compare (v1.1; plan §3 `dressings`).
- Per-piece overrides inside generators (moving one stall of a grid; open decision 6).
- Slopes and terrain, OpenStreetMap sites, DWG/DXF import (PDF/PNG underlay only).
- Lighting design beyond time-of-day presets; fixture-level rigging.
- Curve editor, depth of field, filmbacks, multi-camera cuts within one shot.
- VR, AR and the iPad virtual camera.
- Seating charts and guest lists; ticketing; real egress simulation (we show the engine's lane and density checks only).
- Server render (`set_render` relay, M7) and the batch render queue.
- Feet and inches.
- Custom kit authoring by people (brick plans are Claude's, plan §4.2); the "Saved" catalog is read-only in v1.

---

## 15. Open decisions for the product owner

1. **Who signs Set's work in the Booth.** Dex (director) already plans shots; Set needs a cast member for layout
   proposals ("Set agent"?) with a look from the house sheet (`ui/agents/cast.ts`), or Dex takes it.
2. **Phase names and model.** The build plan's phases are layout/structure/dressing with per-structure states
   (`box → approved → building → built`, §3). This brief's phases are block-out/look/shots. The spec uses
   Layout · Look · Shots and keeps phase sign-off as a simple "approved by" per workspace. Confirm, and whether
   approval is anyone or named roles (plan §11.4).
3. **Control size.** The rooms rule is 44 px for every control; a 3D editor's outliner and inspector need 28–32 px rows
   on a fine pointer. Proposed: 32 px fine, 44 px coarse.
4. **A `why` per change in Claude's patch** (contract: `set-plan.schema.json` and the proposal shape). Without it the
   card can only show the item's `note`.
5. **Structured fixes**: add `fix_patch` to engine issues (proposal-shaped) so Fix buttons go through the pin-checked
   pipeline. Engine work in M1.
6. **Per-piece overrides in generators** (move one stall of a grid, rename one shop): v1 or later.
7. **Auto-pin on every person edit** (plan §12.4) on by default, with a per-person setting to turn it off: confirm.
8. **Units**: metres only in v1?
9. **Safety wording**: density, lanes and capacity are shown as checks for the picture, "not a safety assessment".
   Confirm the wording and whether to show planning figures (2 /m², 4 /m²) at all.
10. **Presence**: does the document sync expose awareness (who is here, their selection)? If not, presence is v1.1
    and v1 ships comments only.
11. **Default theme in the room**: the tool follows the person's light/dark choice; some 3D users expect dark
    around a viewport. Proposed: follow the choice, as every other room does.
