# Engine contract decisions, loop cycle 5

These are decisions the engine now makes on purpose. Red-team rows that assumed otherwise are judged against this
note, and the M0 set-contracts record takes them over.

## Site use and the aisle rule
- `site.use` is `"outdoor"` or `"stand"`. Any other value is an error on the site. If it's missing: `"stand"` when the
  site's longer side is 30 m or less, else `"outdoor"`.
- Fire lanes: at least 1.2 m between units on a stand (exhibition aisle) and 4 m outdoors (vehicle lane). The rule
  is named in the message. Lanes are measured by rays from every footprint edge, so rotation and skew count.
- The prompt opens with "An exhibition stand" or "An outdoor event site" to match.

## Plan text in messages and the prompt
- Every piece of plan text in an issue (ids, names, sign text, camera and move names, unknown field names) is put
  inside ASCII double quotes by `quote()`. Quote-like characters inside it become `'`; brackets become `(` `)`;
  `\` becomes `/`.
- A field path is shown bare only when every name in it is a field the schema knows (`w`, `art.face.text`,
  `points[2]`). A field the plan made up is quoted.
- The prompt never carries plan text outside the JSON sign list. Text in that list passes a whitelist (letters,
  marks, digits, emoji with their joiners, and plain punctuation). Anything else, `<` `>` included, becomes a space.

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
- Art bigger than 4096 px on a side is shrunk before use, a band of rows at a time (createImageBitmap with a crop
  and resize, about 5 ms each). The page never blocks on it. Resolution checks still judge the file's real size.
- `atlas.replace(id, src)` with art that big returns `{ ok, pending: true, done }`. `done` resolves with the issues
  once the new art is on the surface. If the same surface is replaced again meanwhile, the newer replace wins.
