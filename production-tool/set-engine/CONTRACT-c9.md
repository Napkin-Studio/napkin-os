# Engine contract decisions, loop cycles 5, 6 and 7

These are decisions the engine now makes on purpose. Red-team rows that assumed otherwise are judged against this
note, and the M0 set-contracts record takes them over. Cycle 6 corrected one line of the cycle-5 note (the
prompt's first words) and added the section at the end.

## Site use and the aisle rule
- `site.use` is `"outdoor"` or `"stand"`. Any other value is an error on the site. If it's missing: `"stand"` when the
  site's longer side is 30 m or less, else `"outdoor"`.
- Fire lanes: at least 1.2 m between units on a stand (exhibition aisle) and 4 m outdoors (vehicle lane). The rule
  is named in the message. Lanes are measured by rays from every footprint edge, so rotation and skew count.
- The prompt starts with its fixed "Rules: …" sentence. The scene sentence right after it starts with
  "An exhibition stand" or "An outdoor event site", to match. (The cycle-5 note said the prompt itself starts
  that way. It never did.)

## Plan text in messages and the prompt
- Every piece of plan text in an issue (ids, names, sign text, camera and move names, unknown field names) is put
  inside ASCII double quotes by `quote()`. Quote-like characters inside it become `'`; brackets become `(` `)`;
  `\` becomes `/`.
- A field path is shown bare only when every name in it is a field the schema knows (`w`, `art.face.text`,
  `points[2]`). A field the plan made up is quoted.
- The prompt never carries plan text outside the JSON sign list. Text in that list passes a whitelist (letters,
  marks, digits, punctuation and symbols of any script, emoji with their joiners and keycaps, subdivision flags,
  and ZWNJ/ZWJ between two letters, as Persian and Indic text need). Quote-like characters become `'`, brackets
  `(` `)`, `\` becomes `/`. Anything else (control, format and bidi characters, ZWSP) becomes a space. A cut sign
  text is cut between whole characters as a person sees them, never inside an emoji.
- The sign list holds every `text` and `sub` under an item's `art` and `wrap`, read in key order: fence wraps,
  banner-row and pole-row art lists included.

## Accepted forms
- Colours: `#rgb` and `#rrggbb`, `"0x…"` strings, numbers, and the 148 CSS colour names.
- A tent's opening `face` takes `north`/`south`/`east`/`west` and also `front`/`back`/`left`/`right`.
- A zone's `yaw` is in degrees, like every other yaw.

## Proposals
- `SET.applyProposal(plan, patch)` is synchronous. It's for tools and tests. On the festival plan with its
  shops pinned it takes about 20 ms.
- `SET.applyProposalAsync(plan, patch)` gives the same answer, a slice of at most a few ms at a time. The page uses
  this one. (The fuzzer checks the two give equal results.)
- A look change (sign, colour, flags, …) applies to a pinned item, since a pin locks placement, not look. A look
  change that would make its item invalid (a field the kind doesn't have, a bad colour) is refused with an issue.
  It is never passed through, because an invalid item takes with it what is placed from it.

## Images
- Art bigger than 2048 px on a side is shrunk to 2048 px before use, a band of rows at a time (createImageBitmap
  with a crop and resize, about 5 ms each). The page never blocks on it. Resolution checks still judge the file's
  real size. (4096 px until 2026-12-30, features/set-engine-speed.clan Q7: a cell is at most 2016 px, and one
  drawImage of a 4096 px picture into its cell took 445-1390 ms.)
- `atlas.replace(id, src)` with art that big returns `{ ok, pending: true, done }`. `done` resolves with the issues
  once the new art is on the surface. If the same surface is replaced again meanwhile, the newer replace wins.

## Added in cycle 6
### Fire lanes are measured the same whatever the plan form
- Every gap between two units is measured, the pieces of one row or grid included (cycle 5 skipped gaps inside a
  row unless its pieces faced each other, so six shops written one by one and a shop_row of six got different
  answers). The one exception, in any form: the gap behind two fronted units (stall, shop, stage, toilet block)
  standing back to back is a service gap, not a lane.
- A lane is a line (its direction and the offset of its centre), whoever stands either side. Samples along one
  line join into one run across breaks shorter than the lane width. So two rows of stalls facing each other across
  a 3 m street make one 30 m lane, and a 2 m slot that runs through two back-to-back stalls (7 m) is a lane.
  The demo festival's food court (`plans.js` v2: a 4-row grid at 6 m pitch, back to back) gets those warnings.
- Over 50 narrow lanes are reported as one issue listing the units, narrowest first, with `count`.

### Fences across a path
- A fence crosses a path only where its panels span the path's width, to within 0.3 m of each edge. Panels that
  only reach into the path count toward `path_narrowed`, not toward a blocked crossing.
- A fence gap given as `{ item }` is centred on that item's opening and reaches 0.3 m past its whole footprint (an
  arch's legs stand outside its opening). It is never less than the opening plus a metre each side. A panel that
  reaches into a gap is left out, even when its centre is outside.

### Counts of 0
- A count the kind's schema lets be 0 is accepted, and means none: a wheel with `gondolas: 0`, a crowd zone, queue
  or walk with `n: 0`, a shop row or tree scatter with `n: 0`. A camera on a gondola of a wheel with none is refused.

### Cameras see the built set
- Camera checks (occlusion, near clip, a move's path) test the built parts as well as the footprints: a banner, a
  fence wrap or a truss blocks a camera. A part inside a solid of its own structure isn't tested twice.

### Pins and proposals
- A pinned item, and what it refers to, may use up to 520,000 parts (others 400,000), so a look change can't
  push a pinned item over the cap and lose it.
- A proposal with many changes is checked change by change. Each change that would move a pin on its own is
  refused. So is each change that moves a pin only together with the changes before it ("together with the
  changes before it…"). The rest go through. Past 160 builds of checking, the remaining changes are refused with
  "too big to check… send it in parts".

### Art
- Art that can't be drawn (an image that hasn't loaded or is broken, or a size of 0 or not a number) is an error,
  `artwork_unreadable`, on that surface alone. The surface shows its background. Other surfaces are unaffected.
- `atlas.replace` during a build is kept. The new art is applied to the build that finishes. `SET.clearArtSwaps()`
  forgets swaps (a new project).
- A replaced artwork's cell is uploaded in bands. A shot taken before that finishes sends the whole page first,
  so a shot always shows the newest art.
- More than 50 identical art findings (the same check and message) are reported as one issue with `ids` (the first
  200), `count`, and "on N surfaces".

### Shots
- A shot (`shoot`, budgets) doesn't depend on earlier shots. The crowd's level-of-detail memory is for moving
  views, and a shot is taken fresh.

### Texture budget passes
- A build whose art is over the texture budget is built again smaller. Past the budget, the over-budget pass only
  measures and draws nothing, so the page doesn't spend time and memory on art it throws away.

## Added in cycle 7

### Issue ids are data
- An issue's `id` and `ids` hold the plan's own keys, exactly as written, as JSON strings. The interface uses them to
  select the item. They are data, not text. The quoting rule above applies to `msg`, `fix` and the prompt.
- No consumer may put `id` or `ids` into a message or the prompt without `quote()`. `prompt.js` reads no issues.

### Bad input stays with its item
- Every top-level entry is read with its own budget of 4 M values: each item, camera and camera move, the site and
  each small field. The whole document stops at 8 M. An item over its budget is refused alone, naming the field. The
  site, and the items before and after it, are read as written.
- Each image in the images map is decoded on its own. A file that is not a picture, a broken `<img>`, or a picture
  with a side of 0 or a side that is not a finite number is unreadable. It becomes `artwork_unreadable` on each
  surface that uses it, and an unused bad file changes nothing. The build never fails because of one picture.
  Sizes are read from the picture itself (`naturalWidth`), not from attributes.
- A queue with `len: [0, 0]` has no one in it.

### Pins and look
- What a pin leaves free is the look: `art`, `sign`, `names`, `color`, `colors`, `tint`, `flags`, `awning`,
  `awnings`, `wrap`, `banner`, `flag`, `label`, `note`, `title`, `mood`. A look change that would still move a
  built part is refused by the build check.
- Each rule item (tree scatter, crowd, queue, walk, tables) draws from its own random stream, seeded by the
  document's seed, its kind and its id. A tree scatter keeps clear of structures, paths, cameras and its own
  trees, not of another scatter's. So changing one scatter or crowd never moves another, pinned or not.

### Fences
- A fence that opens for an item (`gaps: [{ item }]`) is built after that item, however the item is placed
  (`at`, `rel`, `on`, `attach`).
- A gap that can't be made is reported, never dropped: `unknown_ref` when the item is missing or left out, and
  `invalid_field` when the item has no opening.
- Where a fence crosses a path, what counts is the widest clear stretch left across the path. Under 0.9 m is
  `blocked_path`. Less than the path's width minus 0.5 m is `path_narrowed`, at `warn` when it is under the
  lane width and at `info` otherwise.

### Fire lanes on curves
- Lane samples join when they are neighbours on one lane: their directions are within 40°, they are within 0.5 m
  of each other across their mean direction, and they are less than a lane's width apart along it. Chained, this follows a straight
  aisle and a street bent round a circle alike. A run's length is the distance between its two farthest samples.

### Tents and cameras
- A tent's `openings` are built: the walls are left open there. A compass side is turned into the tent's own frame
  by how it stands. An opening is 60 % of its wall unless it gives `w` in metres (and `at`, metres from the wall's centre) or `from` and `to`: fractions along the wall from one end (0) to the other (1), clamped to that range, so `from: 0, to: 1` (or `-1, 1`) opens the whole wall.
- Occlusion skips only what surrounds the camera: any box right over or under the spot it stands on (the box it is
  in, the deck under it, the roof over it). What stands beside it, the structure it shoots from included, is judged
  like anything else.
- An arch's curved truss is solid to cameras, as one short box per segment. The opening under it stays clear.

### Long tasks
- A fence with wrap images pauses after every panel that draws a picture.

### Art swaps
- A swap replaces an item's picture: it is keyed by the item and the picture's key. Every surface of that item
  showing that picture shows the new art, live and after a rebuild, and the two frames are the same. A surface with
  no picture key keeps its own surface id. A swap to unreadable art is refused before anything changes.

## Added in cycle 8

### Placing from a generator
- `on`, `attach`, `hang` and `rel.*` must name one placed thing. A fence, a pole_row or a shop_row is many pieces
  with no one place: an item placed from one is refused alone, `unknown_ref` on its own id, with `field` set to the
  placing field and a message that names that field. The rest of the set builds, and `applyProposal` returns.
- Any error while one structure is placed refuses that item alone (`build_failed` on its id); its parts are taken back.

### Pins and look changes
- A look change to a pinned item is built and compared, after the proposal's other changes are settled. It may add
  parts to its own item (flags, a banner, art); it may not move or remove any part the item had. A wrap that raises
  a fence's posts, or a banner that takes a pole_row's lamps, is refused (`pinned_moved`).
- Every other pin must come out of a proposal exactly as it was: gaining a part is a change too (two moves that free
  a pinned row's slot add a shop to it, and the one that does it is refused).

### Fire lanes
- A footprint a ray starts inside is passed over when it is a deck or a tent, or the unit's own `on` / `inside`
  host: rows on a deck or in a tent are measured against each other as on the ground. Anything else a ray starts
  inside (a neighbour it touches or overlaps) closes the lane there.

### Tents and cameras
- An open tent's roof is two sloped sheets, not a block: a camera under the ridge is inside the tent's air, not
  inside the tent.
- A string opening must be one of south, north, east, west, front, back, left, right; anything else refuses the
  tent with an issue on `openings`.

### Fence gaps
- A gap for an item that stands more than half its opening's width (at least 1 m) off the fence's line is not made:
  `invalid_field` on the fence, naming the item and how far off it stands.

### Reading the plan
- Within every object, plain values (id, kind, numbers) are read before lists and objects: when an entry is too big
  to read, it is the big field that is refused, named, and the issue carries the entry's own id.

### Issue ids
- `id` and `ids` are exactly as written in the plan (they are data, never put in a prompt). Only `msg` and `fix`
  are cleaned.

### Prompt text
- Small and fullwidth `<` `>` become `(` `)`; fullwidth, small and look-alike backslashes become `/`.

### Tree scatters
- A scatter that can't place all it was asked for says so: `rule_unsatisfiable` (warn under 90 %, info otherwise),
  with `placed` and `want`.

### Art swaps (cycle 8)
- A swap belongs to the item of the surface it shows on: everything before the first `.` or `/` of the surface id,
  less a pole-row banner's own trailing `[i]`. `wall` and `wall[2]` are different items; `art.owner` plays no part.
- A swapped picture fills the cell the plan's own file was given, live and after a rebuild alike, so the two frames
  are the same. Swapping a small file for a big one therefore gains no resolution: to get it, link the new file in
  the plan's images.
- A swap keeps the shrunk copy of its picture, never the original: a rebuild after a huge swap draws the copy.
- A shot right after a swap uploads only the changed cell. A build makes every program its first frame needs
  (shadow depth programs included) in short steps before it ends, so the first frame compiles nothing.

## Added in cycle 9

### Pins
- An unnamed pinned item is known by an engine-only id (`unnamed[k]`) while pins are checked. No plan item and no
  proposal may use an id of that form: a plan item is left out (`invalid_field`), a proposal's new item is refused.
- A pinned crowd's print holds where each of its people stands and which way they face (not their mood): a stall
  added inside a pinned crowd zone moves them, and is refused.

### Order of placing
- A host is always placed before what is placed on, at or from it, whatever the plan's order: an item with its own
  `at` on a deck listed after it is placed once the deck is. An item whose host is placed late is placed late too.

### Fields
- Every item may carry `name` (with `label`, `title`, `note`, `owner`): a person's words for the outliner. Nothing
  builds from them, and none reaches the prompt.
- A tent opening given as an object must name its wall (`face` or `side`); one that doesn't refuses the tent with an
  issue on `openings`.

### Issues
- A gap for an item that isn't in the plan gets one issue (`unknown_ref`, "the gap … is not made"), not two.
- More than 20 skipped slots in one row are said in one `slot_skipped` issue for the row, counting them by cause,
  with `ids` (the first 200) and `count`.

### Shots
- A shot from a camera other than the last one the crowd was packed for repacks every crowd level and chooses the
  near ring anew, so it is the same whatever was shot before it. A still frame from the same camera repacks nothing.

### Reading the plan
- A list longer than 200,000 entries is refused without being read. Each item, camera or move is read with a budget
  of a million values, the whole plan eight million, and the reader pauses between entries; checking pauses every
  64 items. No input holds the page.

### Prompt text
- More look-alikes of the backslash fold to `/`: ╲ ⑊ ⧷ ⧸ and the combining reverse solidus.
