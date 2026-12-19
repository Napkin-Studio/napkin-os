# Motion: graphic cards, transitions and effects for video (prototype)

Motion lets Claude add graphics to a video without spending Runway credits. It covers:
- title cards and lower thirds;
- price cards and 3D logo end cards;
- graphic transitions (stingers), particle effects and light leaks;
- an edit that joins footage and cards with transitions and overlays.

Claude writes JSON data, never code: a **spec** for each card and an **edit** for the cut.
[`FORMAT.md`](FORMAT.md) is the whole contract and the only thing an author needs.

This is a **prototype and a design record**, not a shipped part of the Production Tool. Nothing in `app/`,
`production-tool/` or `server/` uses it yet. The plan to make it a real node is six feature records,
`features/motion-*.clan`, indexed in [`features.md`](features.md). All are `exploring`: no design is approved. It sits beside the Set
prototype (`../set`), whose engine renders the test footage.

## What is here

```
FORMAT.md        the authoring guide: units, layer types, styles, eases, edits, the checks, recipes
setup.sh         one-time local setup (see "Running it")
engine/          runs in the browser
  spec.js        validator: bad layers are refused one by one with {check, id, level, msg, fix}
  budget.js      frame-cost forecast: a layer too heavy for the 70 ms frame loses blur/shadow, thins, or is refused
  timeline.js    eases, keyframes, enter/exit moves, seeded random
  layout.js      text fitting: shrink, then cut with "…", hyphenation, balanced lines
  draw.js        Canvas2D compositor: blend modes, blur, shadow, wipes, reveals, gradients, images
  particles.js   closed-form particles (confetti, sparkle, dust, snow, bubbles, embers)
  three3d.js     3D logo: letters extruded from the font, or a shape (three.js)
  checks.js      text fit, safe area, size, read time, palette, contrast (WCAG, measured on the drawn
                 letters against a ring around them), flashes (WCAG 2.3.1, general and red, per field of view)
  motion.js      page driver: load, frame(i), pixel checks at five moments of each text's hold
tools/
  render.cjs     spec → ProRes 4444 .mov (transparent) or H.264 .mp4, with a report and a contact sheet
  compose.cjs    edit → .mp4: clips, cards, xfade transitions, stingers, overlays and screen blend,
                 then checks on the result (length, overlay contrast over the real footage, flashes)
  footage.cjs    renders the four 5 s test clips with the Set engine
  instances.py   cuts static, overlap-free weights of Geist for the 3D logo (run by setup.sh)
specs/           example cards: title, lower third, 3D end card, confetti, light leak, stinger
edits/           showcase.json (the demo edit) and test/ (edits the compose tests write and use)
test/            unit.mjs, browser.cjs (determinism, checks firing and staying quiet, fuzz), compose.cjs
redteam/         the red team's pre-registered rows (PREREG.txt) and their harness: node run.cjs [regex]
gate.sh          runs the three suites and records the engine hash: ./gate.sh <label> [fuzz count]
```

Every frame depends only on the spec and the time. Frames can therefore render in any order, or in parallel
across browser pages, and still come out byte-identical.

## Running it

You need node 20+, python 3 and ffmpeg on PATH. From this folder:

```bash
./setup.sh                                   # npm install (three, playwright), Chromium, fonts, 3D font weights

node tools/render.cjs specs/title.json out/title.mp4 --sheet    # one card, with a contact sheet
./gate.sh local 300                          # unit, browser (300-spec fuzz), compose → out/gate-local.log
```

The fonts are napkin-os's own `fonts/` files, byte for byte; `setup.sh` copies them and cuts the 3D weights
into `fonts/3d/`. None of it is committed twice. `fonts/`, `footage/`, `out/`, `.venv/` and `node_modules/`
are generated and ignored.

The compose tests, the showcase and the red team need the test footage, rendered by the Set prototype:

```bash
(cd ../set/prototype && npm install && python3 -m http.server 8765 --bind 127.0.0.1 &)
node tools/footage.cjs                       # footage/{aerial,gate,main,food}.mp4, 1920x1080, 5 s each
node tools/compose.cjs edits/showcase.json out/showcase.mp4     # the 26 s demo edit
(cd redteam && node run.cjs .)               # every red-team row; results in redteam/results.json
```

Stop the http server afterwards (`kill %1` in that shell, or by its pid). To point the red team at another copy
of the engine, set `MOTION=/path/to/motion`.

## Status (2026-12-19)

- **Gate:** engine and tools hash `e364c225964d98c7`.
  - unit tests: 239 pass;
  - browser tests: 35 pass, and the 300-spec fuzz had no crashes, hangs or malformed issues;
  - compose tests: 50 pass.
- **Authoring test, round 1:** a fresh Claude used only `FORMAT.md` to make eight pieces for a fictional
  brand, rated 3–4 out of 5. Its findings are fixed: the 3D "H" (Geist's variable outline overlaps itself;
  the 3D logo now uses static instances), wipe directions, stroke-only shapes, particle spread (`vary`),
  logo weights, card `dur` in edits, and the guide's gaps.
- **Red-team round 1:** 130 pre-registered rows. The first run: 85 pass, 38 fail, 3 disputed, 4 void.
  After the fixes: **123 pass, 0 fail**, 2 disputed, 4 void, 1 harness error.
  - Disputed M2-34 and M2-39: a thin, soft halo on white text over white is measured at 1.8–1.9:1 and
    refused. The frames show grey letters on white, so we keep the refusal.
  - Void (the row could not test what it meant to): M2-13, M4-13, M6-08, M6-18.
  - M5-19: compose correctly refuses the input, then the row reads an output that was never written.
  - M4-11 (frames over 70 ms) was fixed by capping render pages at cores − 1: one page measured 41 ms
    against a 32 ms forecast; the slow frames came from four pages sharing too few cores.
- **Known gaps:** no colour-space tagging on the output; `render.cjs`'s own ffmpeg calls have no timeout
  (compose's do); a bad edit `size` or `fps` now refuses the whole edit rather than one item.

## Licences

- `three` is MIT. `playwright` is Apache-2.0 (a dev tool here: it drives the browser that renders).
- Geist and Geist Mono are under the SIL Open Font License 1.1. The 3D weights `setup.sh` cuts from them
  stay under the same licence and are never committed.
- `fonttools` (MIT) and `skia-pathops` (BSD-3-Clause) run only at setup, in `.venv/`.
- ffmpeg is called as an external program; nothing from it is bundled.

`package.json` here is not one of the roots in `licences/policy.toml`. If Motion becomes a real package, that new
npm root will need a person's licence approval.
