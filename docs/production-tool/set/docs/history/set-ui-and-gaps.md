# Set room: UI design and stress-test gaps

Files: `ui/s1@2x.png` … `ui/s4@2x.png` (UI design, built from `ui/set-ui.html`), `fest/sheet.png` (stress-test views).
All renders in the screens are real output from the prototype engine (`setdemo/fest.js`), not drawings.

## 1. UI research: what we took from other tools

| From | Pattern | Where it goes in the Set room |
|---|---|---|
| Unity, Unreal, Blender | Outliner left, viewport centre, inspector right; F frames; right-drag + WASD flies; ViewCube with Home | The whole layout, the floating tool bar, the cube |
| Townscaper, CubeGrid, SketchUp | Drawing boxes with live sizes and snapping feels quick | Phase 1 Box / Path / Zone tools, snap 1 m, live metres |
| Figma | Distance guides while dragging; numbers in the inspector | Amber distance guides, the Place group |
| Social Tables, venue planners | A flat 2D plan is where exact layout happens | Plan inset (Tab swaps it with 3D), a Plan camera mode |
| Roblox Assistant, Unity plan mode, Cursor | An AI shows its plan before it acts; changes are reviewed, then applied as one step | Ghost proposal, readable diff, Apply all / selected / discard, one undo step |
| Unreal Variant Manager, KeyShot | Looks as variant sets; compare side by side | Dressings, Compare 2, "Keep both for the client" |
| Cinema cameras, previs tools | Saved cameras become the shot list | Cameras strip → Shots in Send to Film |
| three.js stats, game engines | A small performance readout | The budget chip (fps, calls / 300, triangles, MB) |

Things to avoid (seen in the research): agent edits that land without review, one blanket undo for an AI turn, navigation that hides its keys, 3D-only editing with no numbers, and full detail all the time.

## 2. The design: four screens in the tool's own look

The dark room look, 63 px top bar, 46 px room band, pills, Geist / Geist Mono, the PRODUCTION status bar and the agency colour (Catapult #C61566) all come from the existing Edit room.

1. **Block (phase 1).** Phase stepper in the band; Outliner / Kit / Refs on the left with size and phase badges; a floating tool bar; a context inspector with Place, the generator's settings ("What goes in it"), a brief for Claude and live checks; a Plan inset; key hints; the budget chip; a Cameras strip.
2. **Build (phase 2).** Claude's proposal drawn as a ghost; 3 alternatives as small plans; a diff (added / moved / untouched, with the kit piece or rule each came from); a cost forecast; Apply all / Apply selected / Discard as one undo step; a follow-up line.
3. **Dress (phase 3).** Dressings as variant sets; Compare 2 with cameras in step; surface groups (LED wall, fascias, fence wrap…); a sign template packed into one atlas; fit checks on artwork; "Make for this…" opens a canvas image box at the surface's ratio.
4. **Send to Film.** Cameras become shots with a move and a length; a camera path drawn on the set; the right panel says exactly what Runway gets (guide video, restyled first and last frames, logo masks, refs, a prompt written from the set), the model and the credits; title and end cards rendered for free.

## 3. Stress test: a whole festival with today's prototype

Built: 2 stages, an entrance arch, a Ferris wheel, a 24-stall food court, a 20-shop street, 1,012 m of fence, 10 toilets, 80 tables, 200 trees, 60 light poles and **12,000 people** on a 300 × 220 m site. 208 lines of hand-written JS on `kit.js`.

| Measure | Result | Budget | Verdict |
|---|---|---|---|
| Build time | 107 ms | ≤ 3 s open | fine |
| Draw calls per view | 255 – 1,725 | ≤ 300 | **5.7× over** at the aerial view |
| Triangles per view | 4.5 – 4.6 M (every view) | ≤ 2 M | **2.3× over**: the crowd is full detail at every distance |
| Crowd update (CPU) | 12 ms per frame | ≤ 16 ms per whole frame | most of the frame |
| Materials | 682 | — | one per sign and shop: should be tens |
| Textures | 50, 19.5 MB | ≤ 256 MB | fine |
| JS heap | 26 MB | — | fine |

(Frame times are not reported: the test browser renders on the CPU, so they would mislead.)

### Gaps found

**Already in the build plan, now confirmed by numbers**
- Repeated prefabs must instance automatically (253 fence panels became 253 separate objects).
- Crowd distance levels and per-chunk culling (the 4.5 M triangles).
- Crowd animation on the GPU (the 12 ms).
- Stall, shop, kiosk and toilet generators (every stall and shop was built by hand from boxes).

**New: add to the plan**
1. **Prefabs need parameters, not scale.** Scaling the stage to 0.6 thinned its truss and lowered the deck. Kit pieces take width, depth and height.
2. **Arc and ring bricks.** The arch and the wheel needed trig written by hand; joints overlap.
3. **Moving parts.** No way to say "the wheel turns" or "flags wave".
4. **Paths as curves with width,** with junctions, not axis-aligned rectangles.
5. **Relations:** "face the path", "along the path", "next to". Every shop's rotation was set by hand.
6. **Prop rules:** "tables near food, 1 per 15 m², keep paths clear", not random scatter.
7. **Crowd rules:** queue at counters, face the stage, walk the paths, keep out of structures. People stood inside stalls and tables.
8. **Overlap and circulation checks.** The shop street blocked the main path, and the entrance led straight into the backs of shops. Nothing flagged either.
9. **Camera checks.** A tree filled the gate camera; the food and street cameras were inside the crowd.
10. **Sign templates and one atlas.** 24 stalls meant 24 textures and 24 materials.
11. **Artwork fit checks.** "SUMMER" was cut off at both edges of the banner towers and nothing noticed.
12. **Material de-duplication** (682 → tens).
13. **Shadows over a big site** need cascades or near-camera shadows; one 4096 map gives soft or missing shadows for people and truss.
14. **Plan view is its own render mode** (orthographic, no fog): the top view came out washed out.
15. **The plan language must say what, not how.** Claude should write "arch, span 18, height 9" and "6 × 4 stalls facing the path", and the compiler does the maths. Today it took 208 lines of code.
