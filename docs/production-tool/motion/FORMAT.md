# Motion spec: how to write cards, transitions and effects

A **motion spec** is JSON that describes a short animated piece: a title card, a lower third, an end card, a
graphic transition (a "stinger"), or an effect laid over footage (confetti, a light leak). The engine checks it,
draws it frame by frame in a browser, and renders a clip. An **edit** puts footage and cards in a row with
transitions between them and overlays on top.

You write data, never code. Anything wrong in a spec comes back as an issue with a reason and a fix; a bad layer is
left out on its own and the rest still renders.

## Units

- **Positions** `x`, `y`: fractions of the frame. `0, 0` is the top left, `1, 1` the bottom right, `0.5, 0.5` the
  centre. Values from -2 to 3 are allowed (off screen, for things that slide in).
- **Box sizes** `w`, `h`: fractions of the frame's width and height. So a circle at 16:9 needs `w = h × 9/16`
  (`w: 0.225, h: 0.4`), and at 9:16 `h = w × 9/16`; a square box likewise.
- **Type size** `size`, corner `radius`, line `width`, shadow `blur`, plate `pad`: fractions of the frame's
  **short side**, so a card reads the same at 16:9, 9:16 and 1:1. `size: 0.06` is 65 px at 1080p.
- **Times**: seconds from the start of the card. `animate` keys use card time too, not layer time.
- **Colours**: `"#rrggbb"`, `"#rrggbbaa"` (with alpha), `"#rgb"`, `white`, `black`, `transparent`, or a name from
  the spec's `palette`. Other colour names (`red`) are refused.

## The spec

```json
{
  "motion": 1,
  "name": "Opening title",
  "size": [1920, 1080],          // pixels, each 16–3840, at most 4K in area; default 1920×1080
  "fps": 30,                     // 24, 25, 30, 50 or 60
  "duration": 4,                 // seconds, up to 60
  "background": "ink",           // a colour, or leave it out for a transparent card (overlays, stingers)
  "palette": { "ink": "#0F1114", "paper": "#F4F1EA", "accent": "#E41E2B" },   // up to 16 brand colours
  "safe": "broadcast",           // broadcast (5 % margins), social (keeps clear of 9:16 app buttons), none
  "cover": [0.5, 0.7],           // stingers only: when the card hides the whole frame
  "assets": { "logo": "data:image/png;base64,…" },   // images, embedded; nothing is fetched
  "layers": [ … ]                // drawn in order; later layers on top; up to 200
}
```

## Layers

Every layer has:

| Field | Meaning | Default |
|---|---|---|
| `id` | a name, unique in the spec (not of the form `layer[3]`) | `layer[k]` |
| `type` | `text`, `rect`, `ellipse`, `line`, `image`, `gradient`, `particles`, `logo3d` | required |
| `start`, `end` | when it is on screen | 0, the card's end |
| `x`, `y` | where its anchor point sits | 0.5, 0.5 |
| `anchor` | which point of the layer is at x, y: `center`, `top-left`, `top`, `top-right`, `left`, `right`, `bottom-left`, `bottom`, `bottom-right` | `center` |
| `opacity`, `scale`, `rotate` | 0–1, a multiplier, degrees | 1, 1, 0 |
| `blend` | `normal`, `screen`, `add`, `multiply`, `overlay` | `normal` |
| `enter`, `exit` | a style name, or `{ "style", "dur", "delay", "ease", "dist" }` | none |
| `animate` | `{ "prop": [[time, value], [time, value, "ease"], …] }` | none |
| `shadow` | `{ "color", "blur", "x", "y" }` | none |

**Enter and exit styles:** `fade`, `rise`, `drop`, `slide-left`, `slide-right`, `slide-up`, `slide-down`, `scale`,
`pop`, `wipe-left`, `wipe-right`, `wipe-up`, `wipe-down`, `draw` (lines and outlines draw on), `blur`, `none`.
A direction always names the way things move: `slide-left` enters from the right and moves left; `wipe-left`
reveals from the right edge, the edge moving left (as the edit's `wipeleft`); `wipe-up` reveals from the bottom.
`dur` defaults to 0.5 s; `dist` is how far a rise or slide travels (fraction of the frame). An exit plays at the
end of the layer, the reverse way (a `slide-left` exit moves back to the right; use `animate` keys to carry on
the same way). If enter and exit are longer than the layer, both are shortened (a warning).

**Animatable properties:** `x`, `y`, `scale`, `scaleX`, `scaleY`, `rotate`, `opacity`, `progress` (how much of a
bar, line or ring is drawn, 0–1), and for `logo3d` `rotX`, `rotY` (turns in depth, degrees). Key times must
increase. The ease on a key shapes the segment that ends at it.

**Eases:** `linear`, `inQuad`, `outQuad`, `inOutQuad`, `inCubic`, `outCubic`, `inOutCubic`, `inQuart`, `outQuart`,
`inOutQuart`, `inExpo`, `outExpo`, `inOutExpo`, `inBack`, `outBack` (overshoots), `spring` (overshoots and
settles), `studio` (fast out, long settle: the house ease), `smooth`, `snap` (slow start, very fast end).

### text

| Field | Meaning | Default |
|---|---|---|
| `text` | the words (up to 400 characters) | required |
| `font` | `Geist` or `Geist Mono` | Geist |
| `weight` | 100–900 | 700 |
| `size` | type size, fraction of the short side | 0.06 |
| `color` | | white |
| `align` | `left`, `center`, `right` (lines within the block) | center |
| `w`, `h` | the box the text must fit (fractions of width, height) | 0.8, room for maxLines |
| `maxLines` | 1–6 | 2 |
| `lineHeight`, `tracking` | line spacing; letter spacing in em | 1.12, 0 |
| `case` | `none`, `upper`, `lower` | none |
| `reveal` | `none`, `words`, `letters`, `lines`: each piece runs the enter on its own clock | none |
| `stagger` | seconds between pieces of a reveal | 0.06 |
| `plate` | a box behind the text: `{ "color", "pad", "radius" }` | none |
| `minSize` | the smallest it may shrink to | half its size, or 2 % of the short side |

Text is set at `size`. If it doesn't fit the box in `maxLines` lines it shrinks (warning `text_shrunk`), down to
`minSize`; if it still doesn't fit, the last line is cut with "…" (error `text_cut`). Lines break between words,
balanced to even lengths.

### Shapes

- `rect`: `w`, `h`, `color` (fill; white, or none when only a `stroke` is given), `radius`, `stroke`
  `{ color, width }` (an outline, `width` a fraction of the short side), `gradient` `[[0, "#…"], [1, "#…"]]` (left to
  right). With `progress` below 1 it is drawn that share of its width from its left edge (a growing bar).
- `ellipse`: `w`, `h`, `color` (white, or none when only a `stroke` is given), `stroke`. With `progress`, an
  outline draws on as a ring.
- `line`: `from` `[x, y]`, `to` `[x, y]`, `width`, `color`, `cap`. With `progress` (or enter `draw`) it draws on.
- `gradient`: `kind` `radial` or `linear`, `w`, `h`, `angle`, `stops` `[[offset, colour], …]` (2–16, offsets
  0–1, not decreasing). A light leak is a radial gradient that drifts.
- `image`: `src` (a key of `assets`), `w`, `h`, `fit` `contain`, `cover` or `stretch`.

### particles

`kind`: `confetti` (paper that turns and flips), `sparkle` (four-point twinkles), `dust`, `snow`, `bubbles`,
`embers`. `count` (up to 4,000 in the whole card), `colors` (1–12), `seed` (the same seed gives the same
particles), `area` `[x, y, w, h]` where they start, `burst` (all at once at `start`, or spread over the layer's
time), `direction` (degrees; -90 is up), `spread` (degrees), `speed`, `gravity`, `size`, `life` (seconds),
`vary`.
- `burst` is `true` or `false` (default `true`).
- `speed` and `gravity` are multipliers on the kind's own (1 = the kind's natural motion; a confetti piece at `speed` 1
  travels about 0.45 of the short side in its first second, before gravity). `size` is a piece's size, a fraction of the short side
  (default 0.012). `life` is how long a piece lives; each piece lives 0.6–1.2 × `life` and fades in its last third.
- `vary` (0–1, default 0.6) spreads speed, drag and size between pieces, so a burst fills its cone; 0 sends every
  piece at the same speed (an even ring).

### logo3d

Extruded 3D letters cut from the font file (`text`, up to 24 characters), or a `shape` (`disc`, `ring`, `box`,
`star`). `font` (`Geist`, `Geist Mono`) and `weight` (100–900, default 700, in steps of 100). `size` is its height
(fraction of the short side), `depth` (0–1, of its height, default 0.25), `color`, `metalness` and `roughness`
(0–1), `light` (`studio`, `soft`, `rim`), `bevel` (`true` or `false`, default `true`). Turn it with `animate.rotY` /
`rotX` / `rotate`. If a letter would not extrude cleanly the card is refused with `logo_glyph`.

## Transparent cards, overlays and stingers

Leave `background` out and the card renders with its alpha (ProRes 4444) to lay over footage: lower thirds,
confetti, captions. A **stinger** is a transparent card that covers the whole frame for a moment, so a cut can hide
under it: give it `cover: [from, to]`, the window when it covers every pixel. The engine checks that it does
(`stinger_gap`), and the edit puts the cut at the middle of that window.

For a light leak, render it on a black background and lay it over with `blend: "screen"` in the edit: screen only
brightens.

## Edits

```json
{ "compose": 1, "size": [1920, 1080], "fps": 30,
  "main": [
    { "card": "specs/title.json" },
    { "transition": "fadeblack", "dur": 0.6 },
    { "clip": "footage/aerial.mp4", "from": 0, "dur": 5 },
    { "transition": { "stinger": "specs/stinger-bars.json" } },
    { "clip": "footage/main.mp4", "dur": 5 }
  ],
  "overlays": [
    { "card": "specs/lower-third.json", "at": 8.7 },
    { "card": "specs/leak.json", "at": 3.6, "blend": "screen" }
  ] }
```

- `main` is a row of `clip` and `card` items. A `card` item (main or overlay) may have `dur` to set the card's
  length: layers that end with the card still play their exit, so a 5 s lower third fits a 3.9 s gap. Between two of them, a `transition`: `cut`, a stinger, or one of
  `fade`, `fadeblack`, `fadewhite`, `dissolve`, `wipeleft`, `wiperight`, `wipeup`, `wipedown`, `slideleft`,
  `slideright`, `slideup`, `slidedown`, `smoothleft`, `smoothright`, `circleopen`, `circleclose`, `radial`,
  `zoomin`, `pixelize`, `hblur`, `diagtl`, `diagbr`, `squeezeh`, `squeezev`, `coverleft`, `coverright`,
  `revealleft`, `revealright`, with `dur` (seconds). A transition overlaps the two items by its `dur`, so the edit
  gets that much shorter; a cut or a stinger doesn't. `fade` is a cross-fade (mix); `dissolve` is a grainy
  pixel-by-pixel dissolve; `fadeblack` / `fadewhite` dip through black / white.
- `overlays` are cards laid over the finished row at `at` seconds (edit time).
- Cards take the edit's size and frame rate. Paths are relative to the edit file and must stay inside the project.

## What the checks say

| Check | Level | Means |
|---|---|---|
| `text_cut` | error | the words don't fit their box even at the smallest size: they were cut |
| `text_shrunk` | warn | set smaller than asked, to fit |
| `text_small` | warn / error | under 2.2 % of the short side (24 px at 1080p): hard to read on a phone |
| `read_time` | warn | not on screen long enough to read (about 0.4 s + 0.3 s a word) |
| `safe_area` / `off_frame` | warn / error | outside the safe margins / off the frame, at the moment it is fully in |
| `text_overlap` | warn | the letters of two text layers touch (boxes alone overlapping are fine) |
| `contrast` | error / warn | text against what is drawn behind it: 4.5:1 for small text, 3:1 for large (set at 4.5 % of the short side or more: 49 px at 1080p) |
| `contrast_unknown` | warn | an overlay's text over unknown footage, with no plate or shadow (the edit checks it against the real shot) |
| `flashes` | error | more than 3 flashes a second (seizure risk, WCAG 2.3.1), in a card or across an edit's cuts |
| `stinger_gap` | error | a stinger doesn't cover the whole frame in its cover window |
| `font_fallback` / `font_missing` | warn / error | the font hasn't those characters |
| `logo_glyph` | error | a 3D logo's letter would not extrude cleanly |
| `off_palette` | warn | a colour outside the palette |
| `invalid_*`, `unknown_field`, `timing`, `budget` | error / warn | the spec itself: a field, a value, a limit |

## Recipes

**Title card.** Ink background; a short accent bar that wipes in; the title in Geist 800 at 0.10–0.13 with
`reveal: "words"`, `stagger` 0.1, enter `rise` with ease `studio`; a line that draws on; a small mono date with
wide tracking (0.1 em). Hold the title at least 2 s.

**Lower third.** Transparent. An accent tab (`wipe-up`), a dark plate (`#0F1114E6`, `wipe-left`), the name (0.04,
700) and role (0.022, mono, tracking 0.1) sliding in 0.15 s apart. Keep it in the safe area (x ≥ 0.06, y ≤ 0.88).
On screen 4–5 s. Light text on the dark plate; a brand red on near-black is often under 4.5:1, so lighten it.

**Stinger.** Transparent, 1–1.4 s. Three or more full-width bars in the palette, rotated 10–15°, sweeping in with
`outCubic` and out with `inCubic`, a few hundredths of a second apart. Make them tall enough to cover the corners
when rotated, and set `cover` to the window where they all overlap.

**Confetti.** Transparent, 3–4 s. Two bursts from the bottom corners (`area` near `[0, 1]` and `[0.92, 1]`,
`direction` -60 and -120, `spread` 40, `speed` 2–2.5), 200–300 pieces each, in brand colours, and a few
`sparkle` twinkles.

**3D end card.** Ink background; a `logo3d` of the brand word turning in on `rotY` from -110° with `outCubic`, a
tagline revealed by `letters`, a small URL.

**Social (9:16).** Set `size: [1080, 1920]` and `safe: "social"`; keep text between y 0.12 and 0.78.
