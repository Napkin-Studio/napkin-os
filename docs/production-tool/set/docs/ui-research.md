# Set: interface research

What the best tools do, what we copy, what we leave, for **agency producers and designers** (not 3D artists),
on a **laptop with an integrated GPU**, inside the **Production Tool's own look**.
Researched 2026-12-18. Vendor pages are marked as vendor claims where that matters.

Read with: `set-build-plan.md` (§4.1 budgets, §5, §12), `set-ui-and-gaps.md` (the earlier four screens),
`docs/contracts/CONTRACT-c6.md` and the engine (`run.js`, `plan.js`, `validate.js`).

---

## 0. What the host app already decides (read first, it overrides research)

From `production-tool/web/src` (read-only):

| Fact | Where | What it means for Set |
|---|---|---|
| Tokens are the shell's (warm paper, warm ink, `--ag-act` agency action colour, `--ok/--warn/--alert`), light and dark by `data-theme` | `app/src/shell/nui/tokens.css`, `web/src/styles.css`, `tokens.test.ts` | Set adds no palette. Viewport overlays use `--ag-act` (selection), `--warn` (needs you), `--alert` (errors), `--ok` (added) |
| Geist (UI) and Geist Mono (numbers, eyebrows) | `tokens.css` `--font-ui`, `--font-mono` | All measurements and field values in Geist Mono |
| An editor is a room: the shell bar (62 px, crumb `Canvas › name`), then the **band** (46 px) with `← Canvas`, the editor's own controls and one primary at the right | `ui/shell/shell.css` `.tb`, `.band`, `.band-primary` | Set's workspaces, tools and primary live in the band |
| **The Booth**: the agents' column on the right of every room; their drafts, asks and notes wait as cards; **no chat**. In the rooms the Inspector sits in the Booth's slot while something is picked | `ui/booth/Booth.tsx`, `rooms/EditRoom.tsx` | Claude's proposals are Booth cards; the Inspector is the Booth's top slot |
| Asks: an agent asks instead of guessing, with options and a recommended one | `ui/AskCard.tsx` | Issue fixes that need a person use the ask card |
| **No prices on screens**; costs only in Decisions; paid buttons confirm with *what* they make | `ui/PaidButton.tsx`, `ui/ModelPick.tsx` comments (owner, 2026-10-13) | The hand-over screen shows what will be made, never credits (the earlier mock showed credits: dropped) |
| Rooms want 44 px controls; the band and Booth use 32 px | `rooms/rooms.css`, `booth.css` | Set: 32 px on a fine pointer, 44 px on a coarse pointer (open decision 3) |
| Nodes open editors by `NODE_REGISTRY.opensEditor` and double-click | `canvas/core/nodes.ts`, `canvas/nodes/NodeLayer.tsx` | Set is a node kind `set`, `opensEditor: true` (plan §5.1) |
| Cast: agents have names, roles and looks (Dex directs, Wren films on Runway, Edie edits) | `ui/agents/cast.ts` | Set's proposals need a signer: open decision 1 |

---

## 1. Pro 3D tools

### Blender
- **Navigation and input.** Middle-drag orbits, Shift pans, wheel zooms; "Emulate 3 button mouse" (Alt+LMB) and touchpad
  gestures exist for laptops; Orbit vs Free styles.
  [Input preferences](https://docs.blender.org/manual/en/4.3/editors/preferences/input.html)
- **Snapping.** A snap *target* (increment, vertex, edge, face, volume) and a snap *base* (closest, center, median,
  active): "which point of mine meets which thing of yours". Absolute increment snaps to the world grid.
  [Snapping](https://docs.blender.org/manual/en/5.0/editors/3dview/controls/snapping.html)
- **Outliner.** Tree with per-row restriction toggles (hide in viewport, disable selection, exclude), Shift-click
  applies to children. [Outliner interface](https://docs.blender.org/manual/en/5.0/editors/outliner/interface.html)
- **Asset Browser.** Catalogs (nested), drag an asset into the scene or a material onto an object.
  [Asset Browser](https://docs.blender.org/manual/en/5.0/editors/asset_browser.html)
- **Keymaps.** Default keymap (G/R/S) plus an Industry Compatible keymap (Q/W/E/R select-move-rotate-scale) for
  people coming from other apps. [Industry Compatible keymap](https://docs.blender.org/manual/en/4.1/interface/keymap/industry_compatible.html)
- **Modifiers and Geometry Nodes** are the model for "parametric, non-destructive": the stored thing is the recipe.
  Our plan language is the same idea (store plans, not meshes; build plan §3).

**Copy:** target + base snapping told in one line ("snap: grid 0.5 m · to paths · to edges"); outliner eye and lock
columns; F to frame; both G/R/S and W/E/R; drag from a catalogued kit; the recipe is what's stored.
**Don't copy:** modes (Object/Edit), the N-panel and Properties editor split across two places, hidden keys,
dense icon-only headers, a hundred options. Our users must never meet a vertex.

### Unreal Editor
- **Details panel**: search box that filters as you type, categories, favourites, a Property Matrix for many
  selected objects. [Details panel](https://dev.epicgames.com/documentation/unreal-engine/level-editor-details-panel-in-unreal-engine),
  [Property Matrix](https://dev.epicgames.com/documentation/unreal-engine/property-matrix-in-unreal-engine)
- **Cine Camera**: real lens and filmback presets; focal length in mm drives field of view.
  [Cinematic cameras](https://dev.epicgames.com/documentation/unreal-engine/cinematic-cameras-in-unreal-engine)
- **Sequencer**: a Camera Cut track switches cameras; keys on a transform track; a curve editor for easing; Epic
  advises one camera per shot. [Camera Cut track](https://dev.epicgames.com/documentation/en-us/unreal-engine/cinematic-camera-cut-track-in-unreal-engine),
  [Curve editor](https://dev.epicgames.com/documentation/en-us/unreal-engine/animation-curve-editor-in-unreal-engine)
- **VCam** (iPad as a virtual camera, takes recorded to Sequencer, bookmarks).
  [Unreal VCam](https://apps.apple.com/us/app/unreal-vcam/id1547309663)

**Copy:** search-in-properties; multi-select editing with "mixed" values; lens in mm with presets
(14/24/35/50/85); **one camera per shot**; shots as blocks on a strip; ease presets instead of curves.
**Don't copy:** the curve editor, actor/component hierarchy, the full Sequencer track tree. VCam is v2 at most.

### Unity
- **Orientation overlay** (the old Scene Gizmo): click an arm to snap to an axis, click the centre to toggle
  perspective/orthographic; padlock locks rotation; F frames; flythrough on right-drag with WASD, wheel sets speed.
  [Scene view navigation](https://docs.unity3d.com/Manual/SceneViewNavigation.html)

**Copy:** the view cube with a one-click Top (plan) and Home, right-drag + WASD fly, wheel-while-flying = speed.
**Don't copy:** the overlay menu system.

### SketchUp
- **Inference engine**: coloured dashed guides that turn solid when locked; Shift or arrow keys lock an axis.
  [Using inferences](https://help.sketchup.com/en/layout/using-inferences)
- **Components**: editing one definition updates every instance.
  [Editing all instances](https://help.sketchup.com/en/sketchup/editing-all-instances-component)
- Type a number while dragging to set the exact length (the "measurements box", a SketchUp signature).

**Copy:** inference guides (along path, to edge, centred on, aligned with, equal gap) shown as amber dashes with the
reason in words; Shift/arrow lock; **type-to-dimension while dragging**; "edit the row, all stalls update"
(our generators already are components). **Don't copy:** free-form push/pull of arbitrary faces (our pieces are
parametric: handles resize *parameters*, not faces).

### Plasticity, Shapr3D (direct manipulation, pen and touch)
- Plasticity: grid and object snaps with toggles in the corner, Ctrl to suspend, a **command palette**.
  [Grid and snap](https://doc.plasticity.xyz/plasticity-essentials/grid-and-snap),
  [UI overview](https://doc.plasticity.xyz/plasticity-essentials/user-interface-overview)
- Shapr3D: pencil edits with one hand while the other steers the view; keyboard gives hotkeys and command search.
  [Develop3D review](https://develop3d.com/reviews/review-shapr3d-ipad-parasoild-modelling/),
  [Shapr3D support](https://support.shapr3d.com/hc/en-us/articles/7873906073884)

**Copy:** a command palette (`/` or Ctrl/Cmd+K) so no feature hides behind a key; touch: one finger acts, two
fingers steer; snapping on by default with a hold-to-suspend key. **Don't copy:** solid-modelling operations.

---

## 2. Event and venue layout tools

- **Cvent Event Diagramming (Social Tables)**: editing happens in a **2D overhead plan**, 3D is a preview; to-scale
  plans from DWG/PDF; capacity diagrams; share by link with comments.
  [Cvent Event Diagramming](https://www.cvent.com/en/event-diagramming-and-seating),
  [Skift review](https://meetings.skift.com/?p=54281)
- **Prismm (Allseated)**: 2D plan, 3D first-person walkthrough, shared link, comments and notes on the plan
  (vendor claims). [Prismm 3D diagramming](https://www.prismm.com/solutions/event-design-software/dynamic-3d-event-diagramming)
- **Vectorworks Spotlight**: counts of tables/chairs as reports; worksheets tied to the drawing; crowd/egress
  analysis via a partner (crowd:it). [Designing events](https://app-help.vectorworks.net/2025/eng/VW2025_Guide/EventDesign1/Designing_events.htm)
- **OnePlan / Ticket Fairy site maps**: festival planning on a to-scale map; a PNG site plan as an overlay with a
  real scale; links to share. [OnePlan festivals](https://www.oneplan.io/festivals/),
  [Ticket Fairy site map](https://www.ticketfairy.com/event-operating-system/site-and-logistics/site-map-and-deliveries.md)
- **Capacity and egress norms** (what planners will check our numbers against): open-air planning at about
  2 people/m², crowds unstable above 4/m²; exit flow figures around 82 people/min per metre (sources disagree).
  [Stockton crowd dynamics](https://stockton.gov.uk/2i-crowd-dynamics),
  [Purple Guide crowd management](https://thepurpleguide.co.uk/crowd-management) (partly paywalled).

**What planners expect:** a **2D plan first** with real metres; counts (stalls, toilets, people) and areas;
a **capacity number** per zone with density; **lanes and exits** drawn; a **site plan they can import** (PNG/PDF
with a two-point scale) and **export** (PNG/PDF with dimensions); a bill of materials (how many of each piece).
**Copy:** Plan view as a first-class mode, not an inset afterthought; live counts and density in the inspector and a
"Counts" table (bill of materials) export; the engine's `fire_lane` and `crowd_density` checks drawn on the plan.
**Don't copy:** seating-chart and guest-list features; DWG import in v1 (PDF/PNG underlay only).

---

## 3. Previs and camera tools

- **Cine Tracer**: build a set, choose a real-world camera, look through it, take a picture that goes to a storyboard;
  Cine Tracer 2 adds a Shot List of saved shots. [Unreal spotlight](https://www.unrealengine.com/spotlights/cine-tracer-delivers-easy-to-use-realistic-cinematography-simulation),
  [Steam](https://store.steampowered.com/sub/636851)
- **FrameForge**: optically accurate cameras; tracks focal length, angle of view and camera height; "Store Shot".
  [Broadcast Beat](https://www.broadcastbeat.com/?p=171107), [Why FrameForge](https://www.frameforge.com/pages/why-frameforge)
- **Shot Designer**: top-down diagram where cameras and people are blocked; the **shot list writes itself** from the
  diagram; template camera setups. [App Store](https://apps.apple.com/us/app/shot-designer/id556342711)
- **Runway**: prompt the camera action and the subject action separately; reference images guide video-to-video;
  camera terms library. [Image to Video prompting](https://help.runwayml.com/hc/en-us/articles/48324313115155-Image-to-Video-Prompting-Guide),
  [Aleph with a reference image](https://help.runwayml.com/hc/en-us/articles/44609246167059-Controlling-Aleph-edits-with-a-Reference-Image)

**Copy:** "look through, then store" (C saves the current view as a camera); the **shot list is the cameras**,
written by the scene, not a separate spreadsheet; camera height and lens shown in words people use
("eye level 1.7 m · 24 mm wide"); **move templates** (drone rise, orbit, walk the path, dolly in, ride the wheel);
camera paths drawn on the plan (Shot Designer's diagram). The prompt states camera move and subject action in
separate sentences, as Runway's guide asks.
**Don't copy:** depth of field, f-stops, filmbacks, sensor bodies (one fixed 36 mm full-frame filmback).

---

## 4. Web 3D and design tools

- **Figma**: properties panel with instance properties above overrides and a reset; variants;
  comments pinned to a layer (move with it) or to coordinates, clustered when zoomed out; multiplayer cursors and
  following a collaborator. [Component properties](https://help.figma.com/hc/en-us/articles/5579474826519-Explore-component-properties),
  [Comments](https://help.figma.com/hc/en-us/articles/360041068574), [forum on observation](https://forum.figma.com/t/disable-observe-mode/647?page=4)
- **Spline**: a browser 3D editor with object states and events; a redesigned WebGPU editor open to agents (2026).
  [What is Spline](https://docs.spline.design/basics/what-is-spline), [Spline v2](https://blog.spline.design/spline-v2)
- **Vectary**: browser 3D, link sharing, comments placed in 3D space, decals.
  [Vectary](https://vectary.com/3d-design-tool)
- **Womp**: deliberately few features and no modes, so beginners learn in a week.
  [Creative Bloq](https://www.creativebloq.com/3d/i-never-thought-i-could-learn-to-3d-model-in-a-week-but-i-was-wrong),
  [Hack Design](https://www.hackdesign.org/toolkit/womp/)

**Copy:** Figma's panel order (**what it is · where · how big · its own settings · look**), "overridden" dot + reset
on generator children; comments pinned **to an item** (follow it) or **to a ground point**; avatars and live
selection outlines of others; Womp's restraint (no modes). **Don't copy:** Spline's state machines and events
(we are not making interactive web scenes), material node editors.

---

## 5. AI-assisted 3D layout, 2023–2026, as interaction patterns

| Work | What it does | Pattern for us | Source |
|---|---|---|---|
| Holodeck (CVPR 2024) | LLM proposes **spatial relational constraints**; a solver places objects; people preferred it to end-to-end LLM layouts | Claude writes *relations* ("along the path", "face the stage"), the engine solves positions. Our plan language already does this (`rel`, `along`, `face`) | [arXiv 2312.09067](https://arxiv.org/abs/2312.09067) |
| LayoutGPT (NeurIPS 2023) | LLM writes CSS-like layouts from text | Numbers alone drift; keep them in the compiler | [arXiv 2305.15393](https://arxiv.org/abs/2305.15393) |
| LayoutVLM (CVPR 2025) | VLM writes poses **and** relations; differentiable optimisation keeps both; **visually marked images** ground the model | Send Claude marked views (ids drawn on the frames) each round; show the person the same marked view in the proposal card | [project](https://ai.stanford.edu/~sunfanyun/layoutvlm/), [arXiv](https://arxiv.org/abs/2412.02193) |
| SceneCraft (ICML 2024) | Scene graph → constraints → render → a VLM **critiques unmet constraints** and fixes them in a loop | The engine's checks are the critic; the loop's rounds and what each fixed are shown to the person ("round 2 fixed 3 lanes") | [arXiv 2403.01248](https://arxiv.org/abs/2403.01248) |
| Infinigen Indoors (CVPR 2024) | **Declarative** constraints ("free space in front of appliances") solved by search | Rules the person can read and edit: "keep 4 m lanes", "tables 1 per 15 m²" (`table_rule`, `keep_clear`) | [arXiv 2406.11824](https://arxiv.org/abs/2406.11824) |
| EditRoom (ICLR 2025), ScanEdit (2025) | Language edits as add/remove/move/rotate/scale operations on a scene graph | Proposals are **typed operations per item** (our `{set, add, remove}` patch), reviewable one by one | [arXiv 2410.12836](https://arxiv.org/html/2410.12836v2), [arXiv 2504.15049](https://arxiv.org/html/2504.15049v1) |
| Multimodal LLM 3D editing study (2024) | People mix pointing and speech to say *which* object | Selection is the scope: the Ask box takes the selection as a chip | [arXiv 2410.22177](https://arxiv.org/pdf/2410.22177) |
| InkSync (2023) | LLM edits shown inline as discrete, **executable** changes; accept or dismiss each; a check flags edits that add unverified facts | Per-change accept/reject with a verifier line per change (our engine check delta) | [arXiv 2309.15337](https://arxiv.org/html/2309.15337v1) |
| Interaction-required suggestions (2025) | Coarse accept/reject of a finished output lowers ownership | Let the person shape before applying: uncheck, nudge a ghost, then apply | [arXiv 2504.08726](https://arxiv.org/abs/2504.08726v1) |
| Cursor, VS Code agents | Per-change Keep/Undo, per-file, checkpoints; users push back when per-hunk review is taken away | Per-change review is table stakes; a checkpoint before every applied proposal | [Cursor forum](https://forum.cursor.com/t/bring-back-per-change-apply-inline-diff-review-you-re-throwing-away-your-best-ux-advantage/160856), [VS Code](https://code.visualstudio.com/learn/foundations/reviewing-and-controlling-agent-changes) |
| Unity AI Assistant | Plan mode: a step plan, nothing changes until approved; agent mode asks permission per tool | "Plan, then apply" for the brief-to-block-out flow | [Unity blog](https://unity.com/blog/unity-ai-assistant-ask-plan-agent-mode-explained) |
| Autodesk Forma | Several site proposals, **Compare** side by side with the same analyses; instant area metrics | Alternatives as small plans with the same checks run on each | [Forma compare](https://blogs.autodesk.com/forma/2024/05/17/compare-and-optimize-your-proposals-for-better-living-qualities/) |
| Tiptap AI toolkit | Preview mode (apply after approval) vs review mode (applied, undoable) | We use preview mode: nothing touches the document until Apply | [Tiptap docs](https://tiptap.dev/docs/ai/ai-toolkit/client/agents/review-changes) |

**Interaction patterns pulled out**
1. **Ghost first, then apply**: the proposal is drawn in the viewport over the current set (added = green
   translucent, moved = outline at the old place + arrow, removed = red hatch), never written to the document
   until Apply.
2. **Per change accept/reject**, grouped by kind, with dependencies made visible (a new shop row needs its new path).
3. **Refused changes are shown, with the engine's reason** (`pinned_moved`, `proposal_refused`, `stale_proposal`).
   The person can unpin; Claude cannot (`pinned` changes are refused by the engine).
4. **Check delta per proposal**: "fixes 3 fire lanes, adds 1 camera warning". This is the explanation that matters.
5. **Locks are first-class** and cheap: a pin glyph everywhere the item is shown.
6. **Uncertainty as alternatives, not percentages**: up to 3 small plans when Claude is unsure (Forma), each with
   its check counts. No confidence numbers.
7. **One undo step per applied proposal**, plus a named checkpoint in History.
8. **Selection is scope**: what is selected is what Claude is asked about.

---

## 6. Patterns we adopt

| # | Pattern | Source tool | Why it fits our users | Cost |
|---|---|---|---|---|
| 1 | Plan view (orthographic, north up, metres) as a first-class mode; Tab swaps Plan/3D | Cvent/Social Tables, OnePlan | Planners lay out in 2D; exact distances | Low: engine has `plan: true` cameras; needs an ortho render mode without fog (gap 14) |
| 2 | Ghost proposal + per-change accept/reject + refused-with-reason + check delta | InkSync, Cursor, Tiptap preview, EditRoom | Claude never surprises; pins are honoured visibly | Medium: preview build of a subset via `applyProposalAsync`, diff overlay |
| 3 | Inference guides with words + type-to-dimension while dragging | SketchUp | Exact placement without a numeric form | Medium: guide solver in the worker (paths, edges, centres, equal gaps) |
| 4 | Snap target + base in one readable line, on by default, Ctrl/Cmd suspends | Blender, Plasticity | Predictable snapping; one key to escape it | Low |
| 5 | Schema-driven properties panel: Figma's order, Unreal's search and mixed values, units always shown | Figma, Unreal | One panel for 30+ kinds, generated from `validate.js` | Medium: a field-type → control table, a label table |
| 6 | Kit browser with catalogs and drag-to-place; drop shows footprint + snaps before release | Blender Asset Browser | Find a stage or a fence quickly | Low |
| 7 | Checks panel: severity, count, jump-to (frames the ids), Fix (a patch through the proposal pipeline), drawn on the plan | Forma metrics, Vectorworks reports | Safety numbers planners are asked for | Medium: engine emits `fix_patch` (contract change) |
| 8 | Pins: lock glyph in viewport, outliner and inspector; person edits pin automatically | Blender restrict columns, plan §12.4 | Claude can't move what a person set | Low |
| 9 | Look through + C saves a camera; the shot list *is* the cameras; move templates | Cine Tracer, FrameForge, Shot Designer | Non-experts get good shots without keyframing | Medium |
| 10 | Lens in mm with 5 presets, one filmback; one camera per shot; ease presets, no curve editor | Unreal Cine Camera and Sequencer | Film words people know, none they don't | Low |
| 11 | Comments pinned to an item or a ground point; presence avatars, live selection outlines | Figma, Vectary, Prismm | Client and team review in place | Medium (yjs awareness exists for the doc) |
| 12 | Command palette (`/` and Ctrl/Cmd+K) listing every action with its key | Plasticity, Shapr3D | Nothing hides behind a key | Low |
| 13 | Two keymaps: default (W/E/R + G/R/S aliases), and touch | Blender Industry Compatible | Blender-literate, not Blender-only | Low |
| 14 | Alternatives (≤3) compared as small plans with the same checks | Autodesk Forma Compare | Uncertainty shown as choices | Medium (3 compiles) |
| 15 | Budget chip (fps, draw calls, triangles, texture MB) turning amber near limits | three.js stats, game engines | Performance is visible before it's a problem | Low (engine reports budgets) |
| 16 | The prompt is written from the set, camera move and subject action in separate sentences | Runway prompting guide | Deterministic, explainable hand-over | Low (`buildPrompt` exists) |
