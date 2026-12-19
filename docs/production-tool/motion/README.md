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
prototype (`../set`), whose engine rendered the test footage.

## What is here

```
FORMAT.md        the authoring guide: units, layer types, styles, eases, edits, the checks, recipes
engine/          runs in the browser
  spec.js        validator: bad layers are refused one by one with {check, id, level, msg, fix}
  timeline.js    eases, keyframes, enter/exit moves, seeded random
  layout.js      text fitting: shrink, then cut with "…", hyphenation, balanced lines
  draw.js        Canvas2D compositor: blend modes, blur, shadow, wipes, reveals, gradients, images
  particles.js   closed-form particles (confetti, sparkle, dust, snow, bubbles, embers)
  three3d.js     3D logo: letters extruded from the font, or a shape (three.js)
  checks.js      text fit, safe area, size, read time, palette, contrast (WCAG), flashes (WCAG 2.3.1)
  motion.js      page driver: load, frame(i), pixel checks
tools/
  render.cjs     spec → ProRes 4444 .mov (transparent) or H.264 .mp4, with a report and a contact sheet
  compose.cjs    edit → .mp4: clips, cards, xfade transitions, stingers, overlays and screen blend,
                 then checks on the result (length, overlay contrast over the real footage, flashes)
  footage.cjs    renders the four 5 s test clips with the Set engine
specs/           example cards: title, lower third, 3D end card, confetti, light leak, stinger
edits/           showcase.json (the demo edit) and test/ (edits the compose tests use)
test/            unit.mjs, browser.cjs (determinism, checks firing, fuzz), compose.cjs
gate.sh          runs all three suites and records the engine hash: ./gate.sh <label> [fuzz count]
```

Every frame depends only on the spec and the time. Frames can therefore render in any order, or in parallel
across browser pages, and still come out byte-identical.

## Running it

You need node, ffmpeg and Playwright's Chromium. Run these commands from this folder:

```bash
npm install                                 # three
mkdir -p fonts
cp '../../../fonts/Geist/Geist[wght].ttf' fonts/Geist.ttf
cp '../../../fonts/GeistMono/GeistMono[wght].ttf' fonts/GeistMono.ttf

node tools/render.cjs specs/title.json out/title.mp4 --sheet

# Test footage: serve the Set prototype on port 8765, then render the clips.
(cd ../set/prototype && python3 -m http.server 8765 &)
node tools/footage.cjs
node tools/compose.cjs edits/showcase.json out/showcase.mp4

./gate.sh local 300
```

The fonts are napkin-os's own `fonts/` files, byte for byte; they are not committed twice. `footage/` and
`out/` are generated.

## Status

- **Gate m1:**
  - unit tests: 229 pass;
  - browser tests: 31 pass, and the 300-spec fuzz had no crashes or hangs;
  - compose tests: 24 pass.
- **Authoring test, round 1:** a fresh Claude used only `FORMAT.md` to make eight pieces for a fictional
  brand. All eight rendered and passed the checks. It found:
  - one rendering bug: the uppercase H in the 3D logo;
  - several gaps in the guide.
- **Red-team round 1:** in progress.

## Licences

- `three` is MIT.
- Geist and Geist Mono are under the SIL Open Font License 1.1.
- ffmpeg is called as an external program; nothing from it is bundled.

`package.json` here is not one of the roots in `licences/policy.toml`. If Motion becomes a real package, that new
npm root will need a person's licence approval.
