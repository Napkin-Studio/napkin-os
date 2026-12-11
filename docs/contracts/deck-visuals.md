# Contract — Deck visuals: layouts, slots, images, theme and issues

Status: **approved by Sai 2026-11-17; the shapes are built, nothing writes them yet.** · Feature:
`features/deck-visual-contract.clan` (slice 1: schemas, examples, vocabulary in `spec.py`, tests; no engine behaviour) ·
Owner: Sai · ADRs: 0016 (the deck schema), 0023 (the input rule), 0027 (look and pictures are allowed
information: **accepted 2026-11-17**), 0036 (this contract: proposed). Template version 0.3.0.
Reads with: `docs/contracts/deck-maker.md` (the run document), `os-layer.md` §3 to §5 (addresses,
appearance, upstream, attach), `clan-fields.md` §2.1 (data paths).

Readers: `engine/deck/` (the assembler, the validators, three renderers, stage h, the bench), the Deck Maker
app (`app/templates/deck-maker/`), the runner (`features/deck-maker-server.clan`), the Territory tool
(`engine/territory/visuals/`, on `feat/territory-slice`), and the Brand Clan (Contract 6, Shrey). Six
features build on it: `deck-visual-checklist`, `deck-frames-in`, `deck-layout-library`, `deck-repair-loop`,
`deck-image-gen`, `deck-look-kits`, and later `deck-vision-critic`.

Today a slide's layout is a string `render_pptx.choose_layout` works out while drawing and keeps only in
memory (`Renderer.layouts`). A slide has no named boxes, a picture is a prompt string in `slide.visual`, the
look a deck used is not on the deck, and the two finding lists (`validation.json`, `qa.json`) have different
shapes that nothing reads together. This contract gives each of those one shape.

## 1. Rules

1. **Every addition is optional.** A deck that holds none of these fields is today's deck: it validates,
   builds and renders as it does now, and every golden stays byte-identical.
2. **Blocks are the words. Slots bind them.** `slide.blocks` stays required and stays the only source of a
   slide's words (ADR 0016). `slide.slots` is a binding of those blocks to a layout's named boxes, written
   by code. Where the two disagree the blocks win, and a stale binding is read as absent (§3.3).
3. **Maps keyed by id, never a position.** Slots by slot name, assets by asset id, issues by issue id, so
   each is a data path (`deck.slides.s07.slots.picture`) and an address (os-layer §3).
4. **One vocabulary, in `engine/deck/spec.py`.** Layout ids, slot kinds, type roles, colour roles, image
   statuses, aspects, issue sources, severities, fixes and check names are tuples in `spec.py`. Each schema
   repeats them as an enum and a test fails when they differ, as `test_intake.py` does for slide types today.
5. **A person's decision is written outside `deck`.** The runner writes `deck` whole on every build, so a
   person's layout swap, pin and image approval live at `look` and `review` (§6) and the runner stamps them
   onto the slide, the way `intake.verified` becomes `meta.confirm[].verified`.
6. **A picture is never evidence.** It is never a ref, never backs a claim, never supplies a word or a
   number, and is placed only on the creative slide types of §4.4. Charts stay native. Every picture is `basis: creative` and is labelled
   Illustrative until a person approves it (ADR 0027, accepted 2026-11-17).
7. **`validation.json` and `qa.json` keep their shapes.** Issues (§7) are derived from them by adapters. A
   validator finding and `golden_validation.json` do not change.
8. **Nothing invents a layout.** A layout id is one of the library's (§2), at most 40 of them.
9. **How a deck should be is the user's choice, asked by the tool.** Which slides carry pictures, how
   much text a slide holds, where pictures come from and what they may cost, which Style Pack, whose brand,
   who approves a picture and what it is labelled are deck preferences (§6.3): fields on the deck, each
   with a default, asked at intake only when the answer changes the build (§6.4). They are not policy
   fixed by Sai or Laurence (Sai, 2026-11-17).

## 2. Where each thing lives, and who writes it

| Thing | Path | Schema | Written by |
|---|---|---|---|
| Layout library | `engine/deck/layouts/<id>.yaml` | `engine/deck/schemas/layout.schema.json` | a person, by PR |
| The slide's layout | `deck.slides.<id>.layout` | `deck.schema.json` `definitions.slide` | the layout plan (code) |
| The slide's slots | `deck.slides.<id>.slots.<slot>` | same | the layout plan; image slots by the image plan |
| A person's pin, stamped | `deck.slides.<id>.pinned` | same | the runner, from `review.pinned` |
| Asset registry | `deck.assets.<asset id>` | `deck.schema.json` | the image plan and the image step |
| The look a deck used | `deck.meta.theme` | `deck.schema.json` `meta` | the runner |
| The repair policy a run used | `deck.meta.repair_policy` | `schemas/repair_policy.schema.json` | the runner |
| Deck preferences: how it looks | `look.pictures`, `look.density`, `look.brand`, `look.style_pack` (top-level `look`, `x-clan-appearance`) | template `schema.json` | the app, from an intake answer, the Start screen or Review |
| Deck preferences: spend and approval | `inputs.pictures.source`, `inputs.pictures.approval` | template `schema.json` | the app, the same three ways |
| The preferences a build used | `deck.meta.preferences` | `deck.schema.json` `meta` | the runner |
| Other look choices | `look.theme`, `look.strict_brand`, `look.layouts` | template `schema.json` | the app |
| The person's review decisions | `review.pinned`, `review.images` | template `schema.json` | the app |
| Fidelity switch | `inputs.text_mode` | template `schema.json` | the app |
| Presentation inputs allowed at all | `inputs.library.enabled` | template `schema.json` (exists) | the app, once ADR 0027 is accepted |
| Issues | run folder `issues.json`; `qa.issues.<issue id>` in the document | `schemas/issue.schema.json` | the runner |
| Repair rounds | run folder `repair.json`; `repair` in the document | template `schema.json` | the runner |
| Golden slides | `engine/deck/golden/<slide type>/<id>.yaml` | `schemas/golden.schema.json` | a person, by PR |
| Critic rubric | `engine/deck/visual_rubric.json` | `schemas/visual_rubric.schema.json` | a person, by PR |
| Brand kit | `upstream.<brand document id>` (Brand Clan, attached) | Contract 6 | the host |
| Image style | `upstream.<style pack document id>` (Style Pack, attached) | `deck-look-kits` | the host |

The template's `deck` mirrors `deck.schema.json`. The template schema has no `definitions`, and
`app/tests/deckMakerFixtures.test.ts` checks it with its own small validator, so the mirror is written
inline (no `$ref`) and a test compares it with the engine schema (§9).

## 3. The slide record

### 3.1 `layout`

```
layout: { id, version?, chosen_by, alternatives?, why?, fit?, blocks_sha? }
```

| Field | Values | Meaning |
|---|---|---|
| `id` | a library id, or `flow` | the layout the slide is drawn with. `flow` is reserved: no library layout, the earlier single-column flow, no slots |
| `version` | integer | the layout file's `version` when it was bound |
| `chosen_by` | `rule` · `fit_ladder` · `repair` · `person` | the picker's rules; the free rungs of the fit ladder; a repair round; `look.layouts.<slide id>` |
| `alternatives` | up to 4 ids | layouts a person may swap to. Each accepts the same blocks |
| `why` | up to 160 characters | one line, for the person |
| `fit` | `{rung, scale?, relaxed?}` | `rung`: `as_is` · `shrunk` · `switched` · `shortened` · `split` · `overflow_to_notes` · `no_fit`. `scale` 0.6 to 1.6. `relaxed`: body set at the caption floor (`Renderer._relaxed`) |
| `blocks_sha` | 12 hex | hash of the slide's title and shown blocks when the slots were bound (§3.3) |

### 3.2 `slots`

A map keyed by the layout's slot names (`^[a-z][a-z0-9_]{1,23}$`). Each value names its `kind`, which is
the layout's slot kind, so a reader that has not loaded the library (the app, the bench) can still read it.

| `kind` | Value | Bound from blocks of kind |
|---|---|---|
| `text` | `{text}` | `text` `small` `statement` `quote` `callout` `sketch`; the slot named `title` binds `slide.title` |
| `list` | `{items: [{text, heading?, refs?, human?}]}`, at most 8 | `bullets` `steps` |
| `group` | `{items: [{heading?, text, refs?}]}`, at most 8 | `card` `kv` `fromto` |
| `stat` | `{items: [{value, text, refs?}]}`, at most 4 | `stats` |
| `table` | `{rows: [[cell]]}`, at most 8 by 5 | `table` |
| `chart` | `{chart}` (the block's own `chart` object) | `chart` |
| `copy` | `{lines: [text], answer?}` | `copy` |
| `image` | `{image}` (§4) | none |

Every value may also carry `blocks` (the indexes, among the slide's shown blocks, it was bound from), `refs`,
`basis`, and the measured `chars` and `words`. A value never holds a word its blocks do not.

### 3.3 Binding rules

1. The layout plan binds each shown block (`spec.shown_blocks`, for the deck's `meta.audience`) to exactly
   one slot. A block no slot takes
   is an issue, `block_unbound`, never a silent drop. A slot name the layout does not have is `slot_unknown`.
2. An empty optional slot collapses and the layout re-balances. An empty required slot is `slot_missing`.
3. A value over its slot's limit is `slot_limit`, with the measure and the limit in `evidence`.
4. `layout.blocks_sha` is the first 12 hex of the SHA-256 of the canonical JSON of `[title, shown blocks]`.
   A reader that computes a different hash treats `layout` and `slots` as absent and draws the slide as
   today (`choose_layout`), and the validator reports `slot_stale`. So an old path, a hand edit or a
   half-written deck falls back to today's behaviour.
5. `slots` is runner-written. The app never patches a text slot; a change to words is a change request
   and goes through the engine (`deck-maker.md`, Rules the screens keep).
6. `slide.visual` is unchanged and is never rewritten. `visual.kind: image_prompt` keeps meaning "the
   slide asked for a picture"; whether one was made is the image slot's `status`.
7. `pinned: true` (stamped from `review.pinned.<slide id>`): the trim, the red team's reorder and the
   repair loop leave the slide's words and place alone.

## 4. Images

### 4.1 The image slot

The value of an `image` slot. It holds the request and the person's decision. What was made is on the asset.

```
image: { kind, status, aspect, asset?, from?, subject?, prompt?, style?, reference_images?,
         target_px?, fit?, focal?, guards?, alt?, attempts?, reason?, approval? }
```

| Field | Values | Meaning |
|---|---|---|
| `kind` | `photo` · `illustration` · `frame` · `screenshot` · `logo` | what sort of picture the slot takes |
| `status` | `empty` · `planned` · `made` · `flagged` · `approved` · `rejected` · `failed` | §4.3 |
| `aspect` | `16:9` · `3:2` · `4:3` · `1:1` · `4:5` · `9:16` | the slot's shape. A renderer crops with `cover`; it never stretches |
| `asset` | `img_` + 12 hex | a key of `deck.assets` |
| `from` | `{kind, key?, run?}` | `kind`: `territory_frame` · `upload` · `brand` · `generated` · `production` (deck-prod-assets: a Production Tool picture; its asset carries `source` {app, project_id, entity, role, version, origin, job_id?, format_id?, channel?, bundle_sha256}). `key`: the frame key `<territory id>-<shot>-<flash\|pro>`, a material id, a Brand Clan logo id, or a Production item key (an entity id; a key visual is `<format set id>#master`). `run`: the territory run's 12-character hash, or the first 12 hex of the exported .clan's sha256 (for a project carried in the deck, of its carried data) |
| `subject` | up to 400 characters | what a camera could see, from the slide's own creative text. No brand name, person's name, figure or words to paint |
| `prompt` | up to 2400 characters | the exact text sent: subject, style block, guard rails. Recorded, never edited by hand |
| `style` | `{pack, version, hash}` | the Style Pack and its 8-hex hash (`style._hash`) |
| `reference_images` | up to 14 asset ids | from the Style Pack. Runway takes at most 14 |
| `target_px`, `fit`, `focal` | `[w, h]`; `cover` · `contain`; `{x, y}` 0 to 1 | how it is drawn |
| `guards` | `{no_text, no_logos, no_real_people, no_chart_as_image, banned_imagery[], safe_messaging{packs[], reviewed}}` | the rails in force. The four booleans are always `true` |
| `alt` | up to 140 characters | written by code from `subject`. Never from a picture's metadata |
| `attempts` | 0 to 2 | generations tried |
| `reason` | up to 300 characters | why the slot is `empty`, `failed` or held back (a safe-messaging gate, a Style Pack that could not be read, two tries made) |
| `approval` | `{asset, decision, by, at, note?}` or null | the runner's stamp of `review.images.<slide id>.<slot>`. `decision`: `approve` · `replace` · `remove`. `by` is `human:<id>`, `at` is not empty. The schema requires an approved slot to hold an approval with `decision: approve`, a `by`, an `at` and an `asset`; that `approval.asset` equals the slot's own `asset` is a rule JSON Schema cannot state, so it is checked in code (`approval_matches_asset` in `test_visual_contract.py`, and the validator that reads it, `deck-repair-loop`) |
| `basis` | `creative` | constant: every picture is creative, never sourced. There is no stored label field: a renderer draws the picture label (`inputs.pictures.approval.label`, Illustrative by default) whenever `status != approved` |

**Amendment, 18 November 2026 (`deck-repair-loop`).** `image_slot.scrim` (`none` | `dark` | `light`, optional) is what the repair loop sets under text that sits on a
picture (`fixes.images.<sid>.<slot>.scrim`); a renderer draws a layer of that tone over the picture. `fit` (`cover`) and `focal` are set the same way.

### 4.2 Assets

`deck.assets.<asset id>`, keyed by `img_` + the first 12 hex of the file's SHA-256, so the same file is
the same asset in every slot and every run. Two different files with one id stop the load.

```
{ sha256, file, mime, width, height, bytes?, rights, made?, guard? }
```

- `file`: `assets/<sha256>.<ext>` in the run folder, `human/assets/` in the document.
- `mime`: `image/png` · `image/jpeg` · `image/webp` · `image/svg+xml`. `sha256` and `mime` are the Production
  Tool relay's `assetRef` keys (`production-tool/contracts/common.schema.json`), so moving to the relay
  later changes the client, not the data.
- `rights`: `generated` · `own` · `licensed` · `client_supplied` · `reference_only`. A `reference_only` asset
  is a style reference and may never fill a slot (`image_rights`). Only an image we own or have licensed may
  go to an image model; a client-supplied or unclear image defaults to `reference_only`, for eyes only (§11,
  default until Laurence answers).
- `made`: `{provider, model, task, at, credits, usd}`, for a generated asset.
- `guard`: `{checked, by, flagged, found, reason}`, the shape `engine/territory/visuals/guard.py`
  `check_image` returns. `by` is `ollama:<model>`, `claude:<model>` (Claude Haiku looking at the picture, on Bedrock in the
  cloud, when Ollama is not reachable; `NAPKIN_DECK_GUARD` = `auto` (default) · `local` · `claude`) or `not checked`. The Deck
  Maker fails closed: a generated picture no checker could look at is `flagged` with `checked: false` and the reason, held for a person.

### 4.3 Status

```
empty ──▶ planned ──▶ made ──────▶ approved
                  │        └─────▶ rejected
                  ├──▶ flagged ──▶ approved | rejected
                  └──▶ failed
```

- `planned`: a source was found or a prompt composed. Nothing is spent.
- `made`: the asset exists and the guard found nothing, or did not run. `flagged`: the guard found
  something; the slot waits for a person.
- **A frame from the Territory tool arrives `made`, never `approved`.** Approval in the Territory tool does not
  count in the deck (Sai, 2026-11-17). One click by the deck's approver stamps `approve` on all four frames of
  a territory (`review.images` gets one entry per frame).
- `approved` exists only as the stamp of a person's `approve` whose `asset` is the slot's `asset`. A slot
  whose asset changes after approval returns to `made` or `flagged`: an approval is for one picture.
- A review render draws `made`, `flagged` and `approved` pictures; all but `approved` carry the deck's
  picture label (`inputs.pictures.approval.label`, by default Illustrative). A client render draws only
  `approved`, and only a decision by the deck's approver (`inputs.pictures.approval.approver`) is stamped. Any other filled slot on a client render is
  `image_unapproved` (an error for `--audience client`), and the slide uses the layout's `without_image`.

### 4.4 Where a picture may go

Slide types `title`, `appendix` (the divider), `territory`, `idea`, `execution`, `audience`, `real_question`,
`close`, `proposition` (deck-more-pictures, 1 December 2026: a 4:3 slot, as the audience), and the investor types `solution` and
`product`. Every other type is an evidence slide and takes no picture. Within this list the user chooses (`look.pictures`, §6.3): none, the creative slides, the
creative slides and the cover, or slide by slide. The list itself is the rule and part of ADR 0027's
decision: as ADR 0027 is worded (§4, "only where the slide already says illustrative") only `territory`
and `execution` slides qualify, because only they carry `visual.kind: image_prompt` today (`assemble.py`
lines 562 and 586).

### 4.5 Placing existing pictures (deck-frames-in, 17 November 2026)

Three clarifications, no field changes:

1. **An image slot is never stale-checked.** It binds no blocks, so the `blocks_sha` rule (§3.3 rule 4) applies to the text,
   list, group, stat, table, chart and copy slots only. A slide may hold image slots and no `layout` until `deck-layout-library`
   lands; the renderer then places them by its own rule (one carve in `Renderer.slide`, boxes in `images.SLOT_TABLE`).
2. **A slot with count n binds `<name>_1` to `<name>_n`.** The territory's four frames are `frame_1` to `frame_4` and stay so
   in the library: review.images and approvals are keyed per slot, so four pictures need four keys (§5's "one slot with count 4"
   means this).
3. **The one click** (`images.approve_territory`, by a `human:<id>` only) writes one `review.images` entry for every slot holding
   one of that territory's frames, the cover's and the idea's included. It approves only clean frames (made, the guard ran and
   found nothing) and lists the rest: a flagged frame stays flagged, a frame no guard looked at and a refused one wait for a person.
   The Territory tool's own `approved_by_person` is kept as `territory_accepted` and is never approval.

The stage file `--stages/frames.json`, written by `python3 -m deck.from_territory` and read only when `run_deck` is given
`--pictures`:

```
{ stage: "frames", produced_by, run: {file, sha256_12, same_brief: verified | unverified}, version: "v<N>-<hash>",
  style: {pack?, document_id?, version, hash}, safe_messaging, style_hold?: {reason}, fixture?: true,
  frames: { <key>: {territory, shot, tier, model, prompt, prompt_sha256?, subject, guard{checked, flagged, found?, reason?},
                    territory_accepted, status: made | flagged | refused, reason?,
                    file: "assets/<sha256>.<ext>", sha256, mime, width, height} } }
```

One frame per shot: a clean frame beats a flagged or refused one, then the best model beats the quick one. `meta.built_from.territory_run`
records `{file, sha256_12, frames_version, same_brief}`. `meta.preferences.style_pack` may carry `hash` (the Style Pack the deck now
uses: a picture whose style hash differs is stale, not mixed) and `hold` (the Style Pack could not be read; the build went on).
The picture boxes: the cover and the divider 16:9, the idea, the audience and the proposition 4:3, the territory's four frames in a
strip of 16:9 boxes, executions by `spec.frame_for` (phone 9:16, poster 4:5, none 16:9; search and audio take no slot).

**More pictures (deck-more-pictures, owner Sai, 1 December 2026).** The order a slot is filled in: a person's own picture (`upload`),
then Production (`images.bind_production`), then the Brand Clan's example pictures (`images.place_brand_examples`, `from.kind: brand`),
then territory frames' proposals give way, then generation. Within it:

- With no key visual, the cover and the idea take the newest storyboard's stills (`images.hero_stills`: shot 1 on the cover, shot 2 on
  the idea, a repeat rather than an empty slot).
- Each shot shows its final where it has one, else its pick, else the still of a video made for it (a video asset's `poster`, the
  Production contract's interface I-2); `from_production.finals_summary` counts what the strip shows.
- The presented audience, proposition and real question take a spare Production picture (`images.fill_spare`): an unused one, then a
  Brand Clan example, then a repeat. Backup slides take none.
- Brand Clan examples (`imagery.examples[]` with `rights` own, licensed, client_supplied or generated; the files carried as
  `brand_upstream.examples`) fill the presented cover, idea, audience, proposition and real question; a missing or `unknown` right is a
  reference and never placed.
- A Production picture flagged for a look is drawn in a review labelled `Production · Check this picture` and left out of a client render
  and a clean export (`images.hold_flagged_for_export`: the slot is emptied with the reason).
- The client's logo also signs the close (`spec.CLOSE_LOGO_TYPES`).

### 4.6 Making pictures for empty slots (deck-image-gen, 18 November 2026)

`inputs.pictures.source.allow: generated` (CLI: `--images`) fills slots nothing else filled. Sai's rules of 17 November, all enforced in
code (`engine/deck/imagegen.py`, `engine/visuals/`):

- **Cards and a yes.** Two cards, each with an id (`c_` and 16 hex of the SHA-256 of the jobs, models, ratios, cap, spend and the count of sends so far, so a yes cannot be replayed after a send): the *subject
  card* (stage g: one Claude call, about $0.05, recorded as `g_image_subjects.json`) and the *picture card* (every prompt in full, the
  jobs, what is held back and why). A yes is `--yes-cost <card id>`; a missing, different or stale id is refused before any call. Nothing
  is retried automatically: a failure, a flag or a Style Pack change reaches a card and waits for a person.
- **Cap.** $2.00 per deck over its life by default (deck-picture-controls, Sai 2026-12-01; `min(inputs.pictures.source.cap_usd, NAPKIN_DECK_IMAGES_MAX_USD)`, never above $2.50; the CLI refuses more; UAT's `deck_images_max_usd` is already 2.00), the subject call, the gap fill, every Review action
  and failures and unknowns included, Territory spend shown for information only. Spend is derived from jobs, never stored: the sum over
  the cache manifest and the cross-cache ledger (`$NAPKIN_DECK_LEDGER`, an append-only JSONL written under `flock`), every send of each job (a retried unknown job counts twice) at the
  largest of Runway's estimate, its reported cost and the table price. A cleared cache cannot lower it.
- **Tiers pinned in code.** Draft is `gemini_image3.1_flash` (1K, 7 credits); pro (`gemini_image3_pro`, 2K, 20 credits) runs only for a
  *hero*: the cover, the idea or a full-bleed slot whose draft the approver approved and the guard checked clean, asked for by a person
  (`--hero <slide>.<slot>`), on a card of its own with the draft's exact prompt. At most 3 hero jobs per deck and 1 retry per slot. The
  result is `slot.image.candidate {asset, job}` beside the approved draft; only an approval of the candidate's own asset promotes it.
  A Style Pack whose `models` differ from this map is refused at plan time.
- **Confidential (owner, 26 Nov 2026).** Confidential keeps a part out of Napkin's own RAG, layers, training, evals and goldens only;
  Bedrock and Runway may take it. So stage g reads marked text like any other, no slot is held for a mark, and marks do not gate the
  picture step. Every subject, Replace note and the assembled style block still passes the fail-closed allow-list lint (no capital in
  mid-sentence, digit, spelled number, quotation mark or "in the style of"; banned imagery).
- **Safe messaging.** On a deck a pack with `banned_imagery` applies to, nothing is made until `review.safe_messaging {by, at, packs,
  words_sha, banned_sha}` matches the deck's current words and banned list; one edited word holds every slot again. An unreachable guard
  flags the picture, and an unchecked picture there cannot be approved.
- **Records.** Each made picture is a `deck.assets` entry (`rights: generated`, `made {provider, model, task, at, credits}`, `guard`)
  and its slot holds `status made|flagged`, `from.kind generated`, `subject`, `prompt`, `style`, `attempts`, an `alt` written by code.
  The recorded `stages/generated.json` and `stages/assets/` are read by the images pass like `frames.json`. Decisions are per asset:
  `review.assets.<asset id> {slide, slot, decision, by, at, note}` (new, optional) beside `review.images`; the latest per asset wins.
- **Territory slides** with no frame get one mood picture slot (`picture`, 4:3); `frame_1` to `frame_4` are never generated. A planned slot
  counts as a picture source while layouts are chosen (`layouts.picture_source`); a slot still unmade after the image step is planned
  again without its picture (`layouts.unmade_planned`). No placeholder box is drawn.

### 4.7 Enough pictures, the gap fill, versions and Review's controls (deck-picture-controls, 1 December 2026)

Sai's decisions of 1 December 2026, in `engine/deck/picture_controls.py` (no network), `engine/deck/imagegen.py` (`auto_fill`,
`run_picture_actions`) and `engine/deck/run_deck.py`. The Review panel mirrors the Production Tool's ShotBooth and Image editor (the same
words, the same version shape, the same Runway models) and, as there, shows **no price on any button** (owner, 2026-10-13): what a picture
cost is in its history and in one spend line against the cap.

- **The check (no model).** After the person's own pictures, Production, the Brand Clan, territory frames and generated pictures are
  bound, `picture_controls.check` counts the presented slots that want a picture (title with creative_cover, idea, audience, real
  question, execution; the proposition stays optional and a territory keeps its frames) against the distinct pictures. A picture
  appears at most once outside the execution slides and never on two presented slides in a row; a later appearance is a repeat.
  `report.pictures` gains `{wanted, distinct, repeats, short: ['<slide>.<slot>'], made, spent_usd, cap_usd, auto, line, stopped?}`,
  and `line` reads e.g. "Pictures: 6 places, 2 from Production, 4 made (drafts, $0.32 of $2.00)".
- **The gap fill (the switch, on by default).** `look.make_pictures.on` (Start: "Make pictures when the deck is short"); the server
  runs `--images auto` with it on, `plan` (the cards of 4.6) with it off. Auto plans only the short slots: stage g is the one model
  call, batched over every short slot and kept per slot (`rows_sha`), so a slot is never asked about twice for the same words; the
  pictures are made at once with Production's `generate` op (`gemini_image3_pro`, `gemini_image3.1_flash` when only Flash fits), up to
  3 Production pictures sent as `referenceImages` (the key visual, then the storyboard's stills), the Brand Clan's imagery bans always and
  its palette as accent words only on brand work (execution, product, solution). The guard runs; the result is `rights: generated`,
  `from.kind generated`, labelled Illustrative. With the switch on and money under the cap a Production or Brand Clan picture does not
  repeat before the deck makes one (the spare fill reuses only once generation is off or capped out); a repeat the fill could not
  replace comes back. The fit check (a vision call) is not run on gap-fill pictures. Nothing is paid twice: the ledger and the request
  key, as in 4.6.
- **Versions.** Each slot keeps `versions: [{version, parent, kind: production|brand|generated|edited|original|upload, asset, job_id,
  model, edits[], picked_at, proposal?}]` (Production's frame shape) in `<images cache>/versions.json` with the files under `versions/`
  (the server keeps the cache per document, `--pictures-store`), and deck.json carries a compact copy on `slot.image.versions`. The current
  one is the latest picked. The first action on a slot saves the picture it shows as v1 (`original` for a Production, Brand Clan or
  uploaded picture). A version a person picked stays on the slot over any binding; one the engine picked (the gap fill) yields to a new
  binding. Versions are never dropped, except by Delete of a generated or edited one; its job and cost stay in the ledger.
- **Review's actions** (`review.pictures['<slide>.<slot>'] = {action, by, at, ...}`, applied once each by id): `try_again` (a new picture
  from the same brief: the generate op), `change` {words, mode `parts` (the picture tagged `@current`, the words as given) or `redraw`
  (Production's redraw: the place, light and style of `@current` kept)} on `gemini_image3_pro` (Production's `frame_edit`), both back as a
  proposal for Apply / Keep both / Discard; `final` (Production's `upscale`, `magnific_precision_upscaler_v2` x2, 25 credits up to 4096 px:
  it keeps the picture the person likes, chosen over a pro re-generation) on a picture made here, applied at once; `pick`, `apply`,
  `keep_both`, `discard`, `delete` {version}; `replace` {source production|brand|upload|generated|version, key}; `remove` (the slot empties
  with `removed {by, at}`, the slide takes its text layout, and nothing refills it until a version is picked). Paid actions stop at the cap
  whatever the switch (a click is consent); a refusal or the cap is said in plain words on the slot. Under the picture plan, a guard-flagged picture under these
  controls is drawn in Review as "Illustrative · Check this picture" and left out of a clean export.
- **What Review reads.** `<out>/pictures.json` (served as a deck file): the line, the spend and cap, per presented picture slot its
  versions with 240 px thumbnails, the proposal, the last word on an action and what it may do, the deck's other pictures for Replace, and
  the model names for the send tray ("Gemini 3 Pro on Runway"). Present has no controls.
- **Models.** `picture_controls.OPS` and `CREDITS` copy `production-tool/contracts/capabilities/runway.json` (the engine image copies
  `engine/` only); `test_picture_controls` checks they agree whenever `production-tool/` is in the tree. Mask edits (Fill area, Remove
  area) and a brand tray in the panel are follow-ups.

## 5. The layout library

One file per layout, checked on load against `layout.schema.json`. An unknown slide type, block kind,
role or renderer stops the load, as `ProfileError` does for a deck type.

| Field | Meaning |
|---|---|
| `id`, `version` | `^[a-z][a-z0-9_]{2,31}$`; an integer, raised when a slot or a limit changes |
| `group` | `functional` (cover, section, divider, close) · `content` |
| `purpose` | `title` · `statement` · `list` · `compare` · `data` · `timeline` · `image` · `people`: what the swap menu groups by |
| `description`, `slot_summary` | how it arranges things (not what it says); one line of its slots |
| `for_types` | names from `spec.SLIDE_TYPES` |
| `when` | `{blocks_any, blocks_all, blocks_only, max_blocks, needs_image, needs_number, min_items, max_items, status, test}`: when the picker may choose it. `test` names one of `spec.LAYOUT_TESTS` (`has_target_figure`, `has_human_item`, `compare_table`, `role_rows`, `image_ready`, `points_2_3`, `rows_aside`), each implemented in `layouts.py`; `image_ready` is audience-aware (a client counts only an approved picture); `points_2_3` holds a statement layout to two or three points (never padded, never cut) |
| `human_rows` | optional, deck-look: the layout draws a human item as a dashed 'To supply' row, so it accepts a slide holding one (otherwise only the `placeholder` family may) |
| `pick`, `family` | `rule` (the picker may choose it by priority) or `offer` (a swap, an alternative or a fit-ladder switch only); the family the variety rule counts, not the id |
| `priority` | 0 to 100; highest first, first match wins. Replaces the order of `choose_layout`'s table |
| `alternatives`, `roomier`, `without_image` | up to 4 swaps; the next layout on the fit ladder; the layout used when its image slot stays empty |
| `density` | `lean` · `standard` · `detailed`: the most text the layout is meant for, the same three words as `look.density` (§6.3) |
| `renderer` | the draw routine's name. Every renderer (pptx, web, HyperFrames) has one for it or falls back to `flow` and says so |
| `slots` | 1 to 8 slot definitions, by name |

A slot definition:

| Field | Meaning |
|---|---|
| `kind` | `text` · `list` · `group` · `stat` · `table` · `chart` · `image` · `copy` (§3.2) |
| `role` | the type role (§6.2): `display` · `title` · `lead` · `body` · `small` · `caption` |
| `required`, `dominant` | an empty required slot is an issue; at most one slot per layout is the dominant visual |
| `from_blocks` | block kinds it takes, in order |
| `min_chars`, `max_chars`, `max_words`, `max_lines`, `max_cpl` | limits. `max_cpl` (characters per line, 20 to 75) replaces `max_line_in`, which stays in the schema but is refused in a layout file: the renderer holds body, small and lead lines to about 48 characters at every size. `max_chars` is derived from the box and the role's size at 0.85 capacity (`layouts.capacity()`); a test fails when the file disagrees. `max_words` never exceeds the slide type's budget in `spec.SLIDE_TYPES` |
| `min_items`, `max_items`, `center_when_fewer`, `item{heading_max_chars, body_max_chars, max_words}` | lists and groups, at most 8 items |
| `table{max_rows ≤ 8, max_cols ≤ 5, cell_max_chars ≤ 160}` | tables |
| `chart{types, max_categories ≤ 8, max_series ≤ 4, hero_max ≤ 2}` | native charts only |
| `image{aspect, kinds, fit, min_px, text_over, scrim, count ≤ 4}` | an image slot's shape; `count` 4 is a territory's frame strip |
| `master_placeholder` | the placeholder this slot fills on an agency `.potx` master |

The library starts with the 17 layouts `choose_layout` returns today, with no change in look: `cover`,
`emphasis_bar`, `objective_panel`, `risk_cards`, `comparison_grid`, `chart`, `execution`, `territory`,
`placeholder_card`, `quote_cards`, `comparison`, `big_number`, `kpi_row`, `role_grid`, `timeline_strip`,
`native_table`, `cards`. Eight more arrive with pictures (`deck-layout-library`): `cover_image`, `section`,
`image_text`, `image_left`, `full_bleed_statement`, `frames_strip`, `image_grid`, `execution_visual`, and eleven
text layouts: `close` (the dark close: title, one statement, up to three next steps, no contact slot), `big_statement`,
`quote_full`, `cards_split`, `text_columns`, `placeholder_split`, `chart_full`, `timeline_rows`, `execution_stack`,
`territory_wide`, `people_cards`. That is 36 of the 40 the catalogue may hold (`engine/deck/layouts/*.yaml`).
Picture layouts are rule-picked only when a picture can be drawn for the audience (`image_ready`); the eleven text layouts
are offers until a gallery review promotes them.

**deck-look, steps 3-4 (`spec.LOOK_V3`, on by default since 19 Nov 2026; `DECK_LOOK_V3=0` turns it off).** Under the flag `layouts.load()` lays `engine/deck/layouts/v3/*.yaml`
over the 36: four new ids (`spec.LAYOUT_IDS_V3`) and one rework, 40 in all (`LAYOUT_MAX` unchanged). `statement_points` (objective,
insight, audience, proposition: the title in a 5/12 column with the target figure in ink, two or three points in the 7/12 column
between hairlines), `reframe` (real question: a hero line, the supporting line, a footnote row of one or two labelled notes),
`shift_line` (proposition: a hero line, from and to under a two-stop line, the reasons to believe under a hairline) and
`picture_column` (audience, idea, execution: a full-height 3/8 picture column bleeding off one side, sides alternating across the deck
by `layouts.picture_sides`, the band and the text column beside it, footer on the text side). `close` v2 (also for `investment`):
the ask as a hero, the budget as a figure, next steps as hairline rows, a human item as a dashed 'To supply' row (`human_rows`). The
`cover_image` draw routine becomes a full-height picture column under the flag (same file). A hero line is set in capitals only up to
`spec.CAPS_MAX_CHARS` (40) and two lines, by the font (`cap="all"`, the words unchanged), with normal letter spacing. The web deck draws
the same layouts in CSS (`render_web.V3_WEB`). With the flag off the library and every golden are unchanged.

**Amendment, 18 November 2026 (deck-look review).** *Words on pictures.* The scrim floor (`images.SCRIM_FLOOR`, 0.40) is a visual default,
not a readability guarantee: light text on a 40% dark scrim over white is 2.26:1, dark text on a 40% light scrim over black 2.61:1, and a
60% scrim still only 3.94:1. The guarantee is the render-time check alone: under `LOOK_V3`, `text_on_image_contrast` (10th percentile on a
text-free render) below AA is an **error**. A picture a person swaps in later is never re-measured and cannot be guaranteed. The repair
loop's `add_scrim` picks the tone opposite the text colour (`repair.scrim_tone`: `light` under dark words, `dark` under light ones).
*Fonts.* A `LOOK_V3` PDF must embed the vendored static faces: `run_deck.to_pdf` runs `pdffonts` and fails (`FontsNotEmbedded`) on a
substitute or a variable instance. LibreOffice 7.4 on macOS ignores the private profile's fonts folder, so the static faces must be
installed there (`scripts/install-deck-fonts.sh`); on Linux `to_pdf` points LibreOffice at them through fontconfig (`FONTCONFIG_FILE`).

### 5.1 The plan (`layouts.plan`) and the fit ladder

`plan(base_deck, library, prefs, swaps, hooks, fixes) -> (deck, issues, pending)` is pure and deterministic, always runs from the base
deck (after assembly, stage e, the red team and the pictures) plus the cumulative fixes, and writes only an overlay: `slide.layout`
(with `fit.moved` and `fit.cpl`), `slide.slots` (text slots; image slots stay as slice 3 wrote them) and `meta.layout_title_pt`
(`{layout id: pt}`, one title size per layout per deck). It never edits a block, a note, a claim or the order. The ladder: density
(a preference: lean about 30 words on a content slide, standard 60, detailed the type's budget), as_is, shrink, switch (the layout's
alternatives that hold the blocks, then the stamped title size must fit), notes (movable points go to `fit.moved`), up to 60
characters a line, relaxed (caption floor), flag (`no_fit`; the flow draws it). A point moved to the notes is one line,
`- <verbatim> [refs: a,b]`, under `Moved from the slide:` in the pptx and web notes; it never moves if it holds a figure, is the slide's
last sourced point, is internal, is human, or sits on `criterion_answer`, `scoring`, `risks`, `guardrails`, `ask`, `financials` or a slide that is not
presented. `--no-notes` exports a pptx with no speaker notes at all. When `inputs.text_mode` is condense and repair is on, the
free pass stops after switch and the slots still over their limits are listed in `pending` for slice 5's shorten.

**One idea per slide, the rest in the notes (deck-less-text, 29 November 2026; `DECK_LESS_TEXT`, on by default, `=0` builds exactly as
before; `engine/deck/less_text.py`).** The assembler marks support the presenter says rather than the room reads with a block's `aside`:
`why` (the idea's how_it_answers, the insight's observation and implication, the proposition's objection), `background` (the real
question's surfaced brief background), `evidence` (the insight's evidence lines) and `also` (the audience's two halves, also line and
persona card). An execution's copy block carries `answer_aside: also` and the `legal_lines` taken off its copy (a brief mandatory's own
words, or a line that waits for legal review). Only under `less_text.lean_applies` (the switch on, density lean, and neither format
`full` nor A4: owner decision 7, the same condition as the lean checks; a full or A4 deck asked for at lean keeps its detailed text):

- the insight's statement (which keeps `truth_lines`) is said as its tension alone, the observation and the implication following it as
  a text block (`aside: why`, `truth_split: true`), the same words and refs (`less_text.split_insight`, run by `run_deck` before the
  plan); `validate.insight_shape` reads the two together as the three-line truth;
- the density step's target is the type's lean body cap (`spec.lean_budget`: `SLIDE_TYPES[t].lean`, under the type's
  `recipe.density.lean`); a type with neither keeps today's target (`DENSITY_WORDS.lean`, raised to the role window's top under the look);
- aside blocks move first and whole (a single-row kv too, a figure or the last sourced point included: the notes keep their refs), then
  today's movable points; a statement, an internal, human or evidence-figure block never moves, and no aside moves if it would leave the
  slide with no block of its own, or (under the look) if moving it is what opens a hole over the gate on the slide's layout
  (`Renderer.hole_estimate` over `spec.HOLE_GATE` times `less_text.HOLE_MARGIN`, 0.75: the estimate reads about a third under the
  rendered pixels). Such a slide stays over its lean budget and `lean_words` tells the person. The guard is a backstop: `reframe`
  closes up when its notes row has moved (the question in the 7/12 column, the line in the 5/12, a full-height rule between; pptx
  `_lay_reframe_open`, web `rf-open`), so the real question's Background row moves (Lumen gate: 0.128 rendered, gate 0.20);
- an execution's answer leaves the work for the notes: the plan sets `layout.fit.answer_notes` (§3.1; a stale overlay sets nothing);
- the recipe's `lean_layouts` apply over its `layouts` (agency pitch: insight `big_statement`, execution `execution_visual` then
  `picture_column`; with no picture the execution is the typographic mock-up, never a "to come" frame).

The notes of a slide that moved words read, in this order: `Why it works:`, `Background:`, `Evidence:`, `Also:` (each line
`- <verbatim> [refs: a,b]`; the answer and the legal lines close `Also:`), then `Moved from the slide:` for every other moved point,
then the slide's own notes, the slide id and the claims. A legal line is in the notes under `Also:` at every density. A clean export
writes the words without refs and drops the agency-only lines, as before. The web deck shows "N words in the notes" on such a slide
(never in a clean or client file); the insight's label reads "drawn from the evidence in the notes" once every evidence line has moved.
Standard, detailed and `format: full` plan, draw and note exactly as before (a pitch switched to detailed keeps today's insight and
execution layouts). Over budget after the free move, the person decides in Review (`lean_words`, minor for the first UAT round; no
automatic split, no paid shorten by default).

## 6. Theme and look

### 6.1 `deck.meta.theme`: colour roles

`theme.Theme` made visible, so a reader can see which look a deck used and where each token came from.

| Role | Used for | Brand Clan source (proposed, fixed in `deck-look-kits`) |
|---|---|---|
| `ink` | dark text and dark slides | `visual.colours[role=text]` |
| `paper` | the slide background | `role=background` |
| `panel` | card fill | `role=neutral` |
| `rule` | hairlines | derived |
| `mute` | caption text | derived |
| `accent` | fills, bars, chips | `role=accent`, else `role=primary` |
| `accent_ink` | accent-coloured text, at least 4.5:1 | derived (`theme.tune`) |
| `on_dark`, `on_dark_mute`, `accent_on_dark` | text and accent on `ink` | derived |
| `chart[]` | up to 8 series colours | `visual.deck.chart_colours` (asked of Shrey) |
| `semantic.positive`, `.negative` | up and down in charts | none; a default |

The ten roles are `theme.COLOR_FIELDS`, each a 6-digit hex. `derived[]` names the roles the engine derived;
`problems[]` carries `check_palette`'s findings (shown, never fatal).

### 6.2 Type roles, grid and the rest

- `scale`: points (physical at every slide size), the fields of `theme.Scale`. The six slot roles are
  `display` (44 to 80), `title` (36 to 44), `lead` (20 to 24), `body` (14 to 16), `small`, `caption`
  (10 to 12); the floors are `title_min` 28, `body_floor` 12, `caption_floor` 10, `foot_floor` 9.
- `fonts`: `{head, body, fallback[≤2]}`, two families at most. `line_height`: `{head 0.9 to 1.15, body 1.3 to 1.5}`.
- `grid`: `{margin_in 0.5 to 1.0, gutter_in 0.25 to 0.5, unit_in}` (`Grid.M`, `.G`, `.unit`).
  `canvas` (deck-slide-size): `{name: 16:9 | 4:3 | a4, w_in, h_in}` from `theme.CANVASES` (16:9 13.333 x 7.5 in, 4:3 10 x 7.5 in,
  A4 landscape 297 x 210 mm; web stage 2 px per pt: 1920 x 1080, 1440 x 1080, 1684 x 1191), read from `deck.meta.preferences.size`
  (absent: 16:9). A render **reflows and never scales type**: layouts compose on the 16:9 grid and draw through the canvas map
  (`theme.Canvas.x / y`): the left margin and the top band stay, the content box narrows by `k` (0.723 at 4:3, 0.864 on A4), what
  hangs off the right margin and the foot keep their distance from the edges, the A4 body band is 1.16 x taller. Text is measured at
  the drawn width, so the plan's fit ladder (switch, 60-character lines, caption floor, notes) takes what no longer fits; a layout may
  list `not_at` sizes (`emphasis_bar`: 4:3). Icons, nodes and mock-up frames keep their shape; pictures are re-cropped about their
  focal point. At 16:9 nothing moves: the map is an identity branch. `layouts.json` carries `canvas` only when it is not 16:9.
- `logo`: `{asset, placement, min_height_in}`, `placement` `cover_only` · `cover_and_footer` · `none`.
- `accent_use`: `fill` · `outline` (the agency look's switch). `header_position`: `left` · `center`.
- `name`, `source`, `kit`, `from`, `style_pack`, `agency`: `source` is `default` · `brand_clan` · `style_pack` ·
  `agency_look` · `brand_file` · `master`, the highest tier that gave any token (§6.5 fixes the order, token by
  token). `kit` is `{document_id, version}` for a Brand Clan; `from` names each token's tier (`derived` for a token
  no tier gave); `style_pack` is `{document_id, version, hash}`; `agency` is `{id, rev}`.

From a Brand Clan the deck reads `visual.colours`, `typography`, `logos`, `imagery`, `layout`, and `rules`
that are `checkable` with `area` `logo`, `colour` or `imagery` (a warning, never a block). It never reads
`voice`, `strategy`, `claims` or `legal_lines`: a kit adds no word to a slide.
*Changed 2026-12-10 (owner, deck-carry G4), for ad copy only:* the Brand Clan's `voice` (tone and rules) guides the
wording of stage d's execution copy lines, as a style guide that is never evidence; no other slide or field reads it.

### 6.3 Deck preferences: what the user chooses

Six choices about how this deck should be. Each is a field on the deck with a default. Each is an object
that holds the choice and, once a person has made it, who and when, like `run.approvals`:
`by` (`human:<id>`), `at`, and `via` (`question` · `start` · `review`). With no `by` the default is in
force and nobody was asked.

```
look:                                   # x-clan-appearance: how the deck looks
  pictures:   { on, slides?, by?, at?, via? }
  density:    { level, by?, at?, via? }
  size:       { canvas, by?, at?, via? }   # deck-slide-size: 16:9 · 4:3 · a4
  brand:      { wears, by?, at?, via? }
  style_pack: { use, document_id?, by?, at?, via? }
  theme, strict_brand, layouts: {<slide id>: <layout id>}
inputs:
  pictures:                             # not appearance: it can spend money and send a prompt out
    source:   { allow, cap_usd, by?, at?, via? }
    approval: { approver, user?, label, by?, at?, via? }
  text_mode: preserve | condense
  library: { enabled }
review: { pinned: {<slide id>: {by, at}},
          images: {<slide id>: {<slot>: {asset, decision, by, at, note?}}} }
```

| Field | Values (default first) | The question, as worded | Feeds |
|---|---|---|---|
| `look.pictures.on` | `creative_cover` · `creative` · `none` · `custom` | "Which slides should carry pictures?" The cover, section breaks and the creative slides (each territory, the idea, each execution, the audience) · Creative slides only · None · I'll choose slide by slide | which slides get an image layout (§4.4). `creative_cover` adds `title` and the divider to `creative`. `custom` starts from the default; `slides: {<slide id>: true \| false}` is set at Review, once slides exist, and only for a slide type of §4.4 |
| `look.density.level` | `lean` for a presented pitch, `detailed` for a leave-behind (`inputs.format: full`) · `standard` | "How much text should each slide carry?" Lean: per-type title/body/block caps below; the rest in speaker notes · Standard: up to about 60 words · Detailed: the full text on the slide | the picker prefers layouts of that `density`; the fit ladder uses each type's lean body cap, standard 60, or the slide type's budget (`spec.SLIDE_TYPES`). A profile may override lean `{title, body, block}` caps per type in `recipe.density.lean`. Types without a lean entry use `spec.DENSITY_WORDS.lean`. Nothing is reworded by it |

Lean defaults (`spec.SLIDE_TYPES[type].lean`, words; `title` is the title cap, `body` excludes the title, `block` is the largest visible text block):

| Type | Title | Body | Block |
|---|---:|---:|---:|
| `title` | 8 | 12 | 12 |
| `real_question` | 16 | 18 | 18 |
| `insight` | 16 | 25 | 22 |
| `audience` | 14 | 25 | 20 |
| `idea` | 10 | 20 | 20 |
| `execution` | 6 | 12 | 12 |
| `proposition` | 12 | 35 | 12 |
| `objective` | 12 | 25 | 20 |
| `territory` | 8 | 30 | 20 |
| `look.size.canvas` | `16:9` · `4:3` · `a4` (the recipe's, with the recipes on: A4 for a tender and for a deck sent to be read) | "What size should the slides be?" 16:9 widescreen, for presenting on a screen · 4:3 standard, for older projectors and some client templates · A4 landscape, to print as a leave-behind | `run_deck --size` (the server forwards it). Precedence: `--size` > `look.size` > the intake answer > a `--master`'s own size > the recipe > 16:9; an explicit size that differs from a master's is refused. A4 with no person's density defaults to `detailed`. A size change re-plans layouts only: words byte-identical, pictures re-cropped never re-made, no paid shorten for an overflow only the size made |
| `inputs.pictures.source.allow`, `.cap_usd` | `existing` · `generated`; `2.5` (0 to 10) | "Where may the pictures come from?" Only pictures we already have (territory frames and uploads) · Also make new ones, up to $2.50 for this deck (the amount can be changed) | `existing` never calls a provider. `generated` allows it, after the cost card, which shows the cap; the image step stops before the cap is passed |
| `look.style_pack.use`, `.document_id` | `territory` · `other` | "Which Style Pack should the pictures follow?" The one the territory board uses · Another one (pick from the attached Style Packs) | the image prompt's style block and references. With no Style Pack attached the built-in default style is used |
| `look.agency_look.use` | `true` · `false` | "Use my agency's look?" Yes, if my agency has set one up · No, the standard look for this deck | whether the agency tier (§6.5) dresses this deck. A per-deck opt-out; not asked as an intake card, set on Start and Review |
| `look.brand.wears` | `agency` · `client` · `co_branded` | "Whose brand should the deck wear?" Ours, with the client's logo on the cover · The client's · Both, side by side on the cover | which kit `meta.theme` is resolved from, and `logo.placement` |
| `inputs.pictures.approval.approver`, `.user`, `.label` | `owner` · `named` (with `user: human:<id>`); `Illustrative` (up to 30 characters, no digit) | "Who approves pictures before a client sees them?" Me, the deck's owner · Someone else. "What should a picture be labelled until it is approved?" Illustrative | whose `review.images` decision the runner stamps as `approved`; the label drawn on every picture not yet approved |

Rules:

- `look` is marked `"x-clan-appearance": true` on the top-level property, so a person's change there is one
  rolling `look` entry and asks for no reason (os-layer §4). `inputs.pictures` and `review` are not
  appearance: allowing generation, a spend cap, an approver and an approval are ordinary attributed decisions.
- **A default in the schema is what the app shows and the runner applies.** The engine assumes only two:
  no pictures, and a density by format (a `pitch` is `lean`, a `full` deck `detailed`; `spec.DENSITY_DEFAULTS`, stamped
  `source: default`). `run_deck` given no preferences therefore builds a lean pitch, not the slide types' full budgets;
  the goldens and tests pin `--density detailed` to keep those. It assumes no `text_mode`: with none, the repair loop
  runs no shorten and no move to the notes (a paid rung needs the explicit choice), while the plan's density still moves
  points to the notes unless `preserve`. The runner always passes the resolved preferences.
- `deck.meta.preferences` is the runner's stamp of what a build used:
  `{pictures, density, picture_source, style_pack, brand, picture_approval}`, each the field's values plus
  `source: person | default`; `size: {canvas, source: person | master | recipe | default}` only when a size was given.
- The label is a fixed label like DRAFT and Illustrative today: it holds no fact, and a digit is refused
  so that it can never read as a figure.
- `inputs.library.enabled` is still the one gate for the picture, Style Pack and Brand Clan inputs (ADR 0027, accepted
  2026-11-17). While it is false or absent those questions are not shown, the runner ignores those preferences, an
  attached Brand Clan and an attached Style Pack. Density does not wait on it. **One exception, recorded in ADR 0027 and
  ADR 0036 (Sai, 17 Nov 2026): the agency accent applies automatically.** An agency that has set up a look has its accent on
  every new deck with the library off, and a deck opts out (`look.agency_look.use: false`). It is colour only and adds no word
  or number. This replaces "library off means today's deck" for that one case; agencies with no look keep today's default
  theme, and §6.5 says how.
- One thing stays a rule, whatever the user chooses: a `reference_only` asset never fills a slot. *Changed 2026-11-29 (the split
  mark, os-layer §4 C4):* a part marked Confidential **is** sent to a provider like any other part (Bedrock for text, Runway and the
  picture models for images); Confidential keeps it out of Napkin's own RAG, knowledge layers, training and evals only, and the deck
  reads no exclusion flag. The rule that a `model: false` part is never sent is withdrawn; a legacy `model: false` reads as
  Confidential.
- `theme`: `napkin` · `brand` · `classic`. `strict_brand`: only the kit's layouts and given tokens, nothing
  derived. `inputs.text_mode`: `preserve` turns the repair loop's shorten rung and the plan's density moves to the notes off (the cover's unresolved lines still go to the notes: they are a to-do, not words for the room); `condense` is the app's default, passed by the runner (the engine given none behaves as in section 6.3).
- **Deck types (features/deck-types.clan), with `DECK_RECIPES` and `DECK_LOOK_V3` on (both on by default; `=0` turns one off).** A deck type's recipe
  (`engine/deck/profiles/<id>.yaml`, resolved by `profiles.recipe`) supplies defaults for these preferences. The order of
  authority for every knob is: **the person's own preference** (`look.*`, a CLI flag, a layout swap) **> a limit the inputs
  state > an env override for the run > the recipe > the spec default.** The recipe sets the density level and its role
  windows, the default of `look.pictures.on`, which slide types get empty picture slots when the person set no picture
  preference, which empty slots generation may plan (`all` · `cover` · `none`: a credentials deck never gets a generated person
  or case, a tender none; narrowing only, never the cap, never an approval), the default of `strict_brand` (applied only when an
  agency Style Pack or a Brand Clan is attached), and the title form (which stage e lines are asked for and whether the claim-title
  check applies; a title is never rewritten). `inputs.deck_type: {id, by, at}` is the person's explicit pick on the type picker
  (ranks above an answer to `q_deck_type`, a high-confidence inference and the default); `inputs.format: full` is
  "Sent to be read" on every type (detailed, pictures on the cover only, `notes_unread` warns). The recipe's `size` is the default of
  `look.size` (A4 for a tender, and for format `full` on every type).

### 6.4 Asking: intake, the Start screen and Review

A preference is asked as an intake question card only when the answer changes the build. Otherwise the
default applies silently, is shown on the Start screen, and stays editable at Review.

The cards are computed in code, like the type question (`intake.type_question`) and the supply cards
(`intake.supply_questions`): `{id, text, options, allow_text, address, skippable: true, kind: "preference"}`,
with the default option first and marked `origin: default`. `address` is the field (`look.pictures`).

| Card | Joins the questions only when |
|---|---|
| `q_pref_pictures` | the deck has something to place (a Territory run with frames, or an attached picture), or generation is allowed |
| `q_pref_picture_source` | pictures are on, and the pictures the deck already has cannot fill every slide type chosen |
| `q_pref_density` | the format is `pitch` and the deck is not a sketch (`meta.sketch`: at most 10 short slides already) |
| `q_pref_brand` | two brands are available: an agency look or kit, and a client Brand Clan |
| `q_pref_style_pack` | generation is allowed and more than one Style Pack is attached |
| `q_pref_size` | the format is `full`, or the prompt, brief or documents name printing (`spec.PRINT_WORDS`), and nobody chose a size; with the recipes on (`intake.size_question`) |
| picture approval | never. Nothing in a build depends on it; it is set at Review, beside the first picture |

- **The cap is still five** (`intake.MAX_QUESTIONS`). The type question is first, then the stage's own
  questions and the supply cards, as today. Preference cards take only the places left, in the order of the
  table. A preference card never displaces a question about what the deck says: with no place left the
  default applies and the choice waits on the Start screen.
- **An answer** writes `intake.answers.<qid> = {option_id | text, at, by}` (`by` is new and optional) and,
  in the same patch, the addressed field with `by`, `at` and `via: question`. A skip writes
  `{skipped: true, at}` and no field: the default stays in force.
- **The Start screen** shows all six with their current value; a change writes the field with `via: start`.
- **Review** shows them again. A change writes the field with `via: review` and takes effect on the next
  build: a picture preference rebuilds images only (the words stay byte-identical); density re-plans layouts.
- Build never waits for a preference, as it never waits for any question.

### 6.5 Precedence, the Style Pack and the Brand Clan seam (`deck-look-kits`)

**Facts never change.** Words, numbers, names, legal lines and the brief's logos come only from the prompt, the brief, the
research and the documents. No look input adds, removes or rewords anything. A Style Pack has no field that reaches a slide's
words. A Brand Clan's voice, strategy, claims, legal lines and pins are never read, and **no brand figure reaches a slide as
evidence**: `inputs.from_upstream` classifies an attached kit by its app id (the runner passes `lineage.attached[].app_id`; with
no map, by the kit block a kit carries) so a kit is never the brief or the research, and every pin that arrived with a kit is
dropped from the facts (a pin marked with the brand layer's `fact://brand/` reference, and any id the runner names). Until the
OS offers a data-only attach (asked of Shrey) the pins are still merged into the document's own `facts.yaml` by the attach; the
deck refuses to read them as evidence.

**Per token** (colour roles `accent`, `paper`, `ink`, `panel`, `accent_ink`; type `head`, `body`), the first tier that gives the
token wins; `meta.theme.from` records it:

1. **Brand tier.** `--master`; the attached Brand Clan's colours and type, only when `look.brand.wears` is `client` or `co_branded`;
   the `--brand` JSON, the CLI stand-in (so today's `--brand` decks keep their look exactly). With `wears: agency` (the default) a
   client's Brand Clan adds only its logo for the cover and its imagery bans: never its colours or type.
2. **Style Pack deck section.** Empty by default. A pointer into the brand (`{brand: <id>}`) only picks one of the brand's own
   colours and falls through when no kit is attached; `{agency: base|accent}` picks one of the agency look's; a literal (`{hex}`,
   `{family}`) applies below the brand tier and is ignored under `look.strict_brand`.
3. **Agency look: the accent only.** Once the agency has set one up its `accent` and `accent_ink` dress every new deck, with no
   switch; a deck opts out with `look.agency_look.use: false`. An agency with no look changes nothing. Its `base` is shell
   chrome and is never read; there is no logo and no wordmark; `accent_use` is not stamped (no renderer draws an outline).
   Ignored under `strict_brand`. Stamped `meta.theme.agency {id, rev}`. **A deck keeps the look it was built with**: the first
   build copies the agency look into the run folder (`look.json`) and every later build replays that copy, so a recorded run
   replays byte for byte; a deck built before the agency had a look keeps its look too. The runner (`--update-look`, from
   `look.agency_look.update_requested`) takes the current look only when a person chooses "update to current look", and
   Review says "your agency's look changed" when its `rev` moved.
4. **Default.** `napkin`, or `classic`.

**Readable or reset.** A pale accent (under 3:1 on the paper) is a fill only: thin lines, rules and chart series take
`meta.theme.accent_line`, the default accent. After merging, an `ink`, `paper` or `accent_ink` that cannot be read (4.5:1)
against the token it sits on, when the two come from different tiers, is reset to the default (the lower tier loses) and
named in `problems`, not left to a warning.

**The client's logo has one path.** The kit's dark-ground logo is placed only when the kit's brand name matches the brief's
client (otherwise it is held, and `meta.theme.held` says so). A placed logo is sanitised, rasterised to PNG and written as a
deck asset (`deck.assets.<img id>`, rights `client_supplied`) with `meta.theme.logo {asset, placement}`; all three renderers
read that. A logo that cannot be made safe, or rasterised, is held with a note: never dropped silently.

**A Style Pack that cannot be used is held, not skipped.** It never falls back silently to the default look: `meta.style_hold
{reason, pack}` is set and the report says why; the picture steps (`deck-frames-in`, `deck-image-gen`) read it and make nothing
until a person fixes the pack. A pack's free text (`look`, `palette`, `notes`) holds no digit and no quotation mark, and no
field holds the client's or a brand's name (ADR 0027).

Then `theme.Theme.with_brand` derives the accessible tokens nobody gave (`accent_ink`, `accent_on_dark`, `on_dark_mute`), named in
`derived`; `check_palette`'s findings go to `problems` and are never fatal. **When no tier above the default gave a token and no
Style Pack is attached, nothing is stamped and the deck is exactly today's**: that is why every golden is byte-identical. The
resolved colours and fonts reach the renderers through `meta.brand`, which they already read.

**The Style Pack** (`ie.napkin.style-pack`, `app/templates/style-pack`) is attached to a Deck like any document (os-layer 5.7, one at a
time; a second replaces the first; its version is `kit.version`). `engine/visuals/style.py` reads a folder or the document into
one `Style` with one computed hash, for the Territory tool and the Deck. Only references with rights `own` or `licensed` are ever
sent to an image model (at most 14, first by name); only a pack steward (`kit.stewards`) may mark one so, with a reason (`why`),
and `licensed` needs a holder and terms; `client_supplied` and `reference_only` never leave. Models come from the existing list
only, by tier (`draft`, `hero`); the per-deck cap still applies. The guard rails stay in code. Pictures are never remade
automatically after an update: the notice says what changed and the person chooses.

**The Brand Clan seam** is `deck.look.brand_tokens(frozen_brand)`, the one place that will know Contract 6's shape. Contract 6 is
unmerged, so it is a stub that returns no tokens; a deck works without it. Shrey's open asks are in
`features/deck-look-kits.clan` (`design.shrey_asks`).

### 6.6 Graphics (`deck-graphics`, 18 November 2026)

Behind `spec.GRAPHICS` (`DECK_GRAPHICS`, read only with `DECK_LOOK_V3` on; on by default since 19 Nov 2026, and `DECK_GRAPHICS=0` is byte-identical to the build before it). Graphics are
native shapes that draw only what the deck already says. Slice 1 is **icons**:

- **Library.** 72 Lucide icons (`lucide-static` 1.75.0, ISC; the Feather-derived ones MIT) vendored as path data in
  `engine/deck/vendor/icons/` (`icons.json`, `LICENSE`, `icons.source.json` with the version and the tarball's integrity hash), made
  once by `scripts/vendor_icons.py`. No SVG is parsed at run time. No brand, platform, award or trophy icon (`graphics.ICON_DENY`).
- **Drawn as** one native freeform per icon (ADR in `features/deck-graphics.clan`: native shapes over SVG pictures): a `p:sp` with a
  standard `a:custGeom` whose `a:pathLst` holds every sub-path (`moveTo`, `lnTo`, `cubicBezTo`, `close`; `w = h = 24000`,
  `fill="none"`), `a:noFill`, a round-capped round-joined `a:ln` in the slide's text token (ink, or on-dark on a dark ground), named
  `Icon: <id>`, marked decorative (`a16` decorative extension). The web draws the same path data as inline SVG (`currentColor`,
  `aria-hidden`), only where the pptx drew one.
- **Chosen by** the fixed keyword map `engine/deck/policy/icons.yaml` on the item's heading only (a kv key, a table row's first cell,
  a card's title, a bullet's first four words), whole words, plurals folded, the longer keyword winning. Two different icons for
  one heading: none. All-or-none per group of at least two: one miss or one repeat and the group has no icons. Never a fallback glyph.
- **Placed** on channel-role table rows (`rows_aside`, `picture_column`) and statement points (`statement_points`), at the type size
  the layout already chose: an icon never shrinks text or changes a layout; if the group does not fit with its icons at that size,
  it is drawn without them. Not on the measuring pass or the hole probe. Stroke 3:1 or better on its ground, else none.
- **Off** for a deck type whose recipe says `graphics: {icons: false}` (tender_response) and for a deck whose
  `meta.preferences.look.graphics.icons` is false. `mockups` is the other switch (frames and strips); charts and diagrams have none:
  they follow the deck's own data and the fit.
- **No icon makes a claim of its own** (`graphics.ICON_CLAIMS`, refused by the vendor script and a test): no direction (an arrow, a
  rising line), no verdict (a tick, a cross, a badge), no approval (a thumb, a star). 'Sales falling 12%' gets no up-arrow.
- **Checked** by `i_icon_allowlist` and `i_icon_contrast` (gate) and `i_icon_groups` and `i_icon_share` (advisory, at most 3 icon
  slides in any 10 presented) in `checklist.json`.

Slice 2 is **execution frames**, slice 3 the **storyboard strip**:

- **Frames** (`graphics.frame_geometry`): poster (6-sheet, print page), billboard (48-sheet, 96-sheet), phone (9:16 fills the screen;
  4:5, 1:1 and other social or film shapes sit as a feed card on a blank screen with two grey bars), screen (film 16:9), spread
  (magazine DPS, a fold hairline) and strip (bus sides, banners: a plain bezel). Drawn by us from 2 to 5 native shapes in the ink token;
  no licensed template, no device, street, shop, logo or platform chrome. Drawn wherever an execution's picture is drawn (its own
  execution slide, or a merged slide that absorbed it), contained in the picture's box; the words never move.
- **Window aspect.** A Production size: its format's aspect from `vendor/format-packs.json` (else its own pixels), so it is drawn
  whole. Anything else: the frame's default format (`spec.FRAME_FORMATS`: uk-6-sheet, uk-48-sheet, meta-stories-9x16, film-16x9,
  mag-a4-dps, uk-bus-tside), cropped to it around its focal point.
- **Finals first** (production-spinoff). A picture a person marked final in Production (the `finals` map of contract 3, item 26) comes
  before any rule's pick: a key visual (a Format set's master picture, or a canvas picture no set holds, which becomes a key visual of
  its own) goes to the cover and the idea; a size to the execution of its channel; a still storyboard frame to the film execution, and
  once any frame is final only finals reach it (a final frame stands in for the pick of its shot). The picture used is the exact one
  marked (`final.asset`), even when its size or master has been remade since; a final of a removed size still stands. The pick is
  reported `by: final`. A person's own swap on Review (`review.production`, `--production-pick`) still wins. The rules below fill the
  slots no final reaches.
- **Rights.** A stated `assets[sha].rights` of `generated`, `own` or `licensed` is trusted (Production writes it when a provider made
  the picture or a person said so); `unknown` is `Rights to supply`, and so is a picture with none stated, whatever its origin (owner,
  2026-11-22: trust what is stated, ask for the rest; the origin never raises the rights). Mock output, or an edit whose frame
  chain reaches mock output, is refused first, whatever is stated. A size made from a picture that waits for its rights
  waits too. Nothing is called forged: the old ignore-and-warn treatment of a `rights` field is gone, because contract 3 now defines it.
- **Pictures by link.** A project carried in the deck holds no pictures. Each picture a build needs is fetched by its sha256 from the
  relay's asset route, `GET /assets/{sha256}?w=2400` (a 302 to a copy at most 2400 px wide, only for the agency that holds it), kept
  in the document's stages folder by hash and width (`relay_cache/`) and passed through the deck's own picture check; the copy at
  the original size, fetched without `w`, is also checked against its sha256. A rendition cannot be (that hash is the original's), so
  it stands as the relay's answer for that hash. A picture the relay will not give is `not reachable`, an empty slot and never a
  generated picture. The slot is the same either way: `from {kind: production, key}` and an asset with `source`; the bytes are in the
  run folder and the export, never in the `.clan`. The call to the relay carries the person's read-only **assets pass**
  (`X-Napkin-Identity`, `aud: "assets"`, signed by napkin-web per build and handed through `production_assets`: see deck-maker.md and
  production-tool-identity.md); the engine sends it to the relay's host only, never to the picture's.
  **Local stack (dev only).** With `DECK_RELAY_ALLOW_LOOPBACK=1` in the engine process's own environment (never read from a request, a
  document or the middleware), the transport also accepts an `http` base whose host is `127.0.0.1`, `::1` or `localhost` (any port), and a
  redirect to such a host, which is what the local relay (`production-tool/relay/local.py`, pictures at `http://localhost:<port>/<key>`)
  serves. The middleware's shape check and the engine server's accept an `http` base under the same variable in their own environments. Off
  by default; every other host still has to be https and public.
- **Production first.** `images.bind_production` under the flag takes the newest placeable size of the execution's channel whatever its
  shape (the frame shows it whole); a channel whose sizes are all out of date is held with that reason; a rights-pending size is left
  empty with `Rights to supply` and its Review notice, never placed and never replaced by a generated picture. A generated picture
  only where Production made nothing for that channel. Under the flag stage g is told to describe the artwork itself, never a photo of a
  street or a shelter with the ad in it (`stages.ARTWORK_RULE`; the request, and so a recorded stage g, is unchanged).
- **Labels.** The fixed `Mock-up` (`spec.MOCKUP_LABEL`) on every frame and strip, in every build (client builds too), beside the
  picture's own label (`Production` or `Illustrative` until approved), in a row under the frame: never on the frame or the picture.
- **Storyboard strip.** A film execution whose newest Production storyboard has 3 or 4 placeable picked frames (shot order = the
  contract's `shot.rank`, a fractional index; end cards, rights-pending and mock frames never count) gets slots `shot_1..shot_n` and is
  drawn as a numbered strip (numbers only: no shot caption is carried). More than 4: first, last and evenly spaced ones ('4 of 9
  shots'). Fewer than 3: one frame in a screen frame. All Production or not drawn.
- **Checked** by `m_mockup_labelled`, `m_frame_aspect`, `m_frame_rights` (gate) and `m_production_first` (metric) and `s_strip_order`
  (advisory).

Slices 4-9 are **charts**, **diagrams**, the **grid of points**, web parity and the checklist:

- **The ledger, verified in code.** A research fact row is `{id, version, status, entity, key, value, unit, as_of, sources}`; a
  document figure is `{value, unit, label, as_of, page}`. Neither has a `measure` or `period` field: one measure is one fact `key` (or,
  for document figures, one document), and a period is a label (`2024`, `Q1 2025`, `FY26`, a month, `Month 3`).
- **Charts** (`graphics.chart_form`, `assemble` under the flag): every point a fact or docfig ref read from the ledger; at least 2 points
  of one unit and one measure; bar (categories), column (2 to 6 periods), line (more periods), a 100% segmented bar only when a stated
  whole is given and found in the ledger (same unit and measure) and the parts sum to it within rounding (else a plain bar: a
  100% bar would stretch 0.3 and 0.2 to 60 / 40). One value becomes a hero figure, 2 to 4 unlike ones a stat row, more than 8 a table with every row; nothing sourced,
  no chart. Never a pie, an 'Other', a total or any computed value. A native python-pptx chart part (the workbook stays editable), value
  axis from zero and hidden, no gridlines, no legend for one series, labels in text tokens, the hero (at most 2) in the accent and the rest
  in a mute tint, every mark 3:1 on the paper; each mark's label is the ledger's own display ('45%', '€12,000'), the same text the web and
  the alt text show. Every chart has `Source: <label>, <locator>` under its plot, built from the refs' ledger
  rows; no label, no chart. `chart` / `chart_full` under the flag: title across, plot in 7 or 8 of 12 columns, commentary beside; the plot
  never under 3.0 in (the ladder switches layout, and a chart that fits nowhere becomes its table). The web draws the same points as
  inline SVG with a `<title>` per mark, the source line and a 'Show data' table.
- **Diagrams** (`layouts/graphics/`, loaded only under the flag): `process_chevrons` (3 to 6 steps, label in the chevron, line under),
  `timeline_strip` reworked (3 to 8 timed phases on one hairline, equally spaced: no date is plotted to scale), `matrix_2x2` (a table
  block carrying `matrix` with both axes sourced; items listed in quadrants, never at a coordinate), `journey_row` (3 to 5 stages, each
  `[stage, line, channel]`), and `grid_points` (3 to 6 headed points, icons above the headings). Each binds the slide's own block and
  replaces its rows; every word is the block's; under its minimum the slide keeps today's layout.
- **Report.** `report.json.graphics` lists what each chart block became and why, the diagrams drawn and the near misses
  ('no diagram: 1 step, needs 3'), and the icons.
- **Checked** by `c_chart_sourced`, `c_chart_numbers`, `c_chart_form`, `c_chart_contrast`, `d_own_words`, `d_matrix_axes` (gate) and
  `c_chart_emphasis`, `d_min_items` (advisory).
- **Recorded.** `tests/fixtures/graphics/golden_lumen_graphics.json` holds Lumen's layouts and icons under LOOK_V3 + GRAPHICS. The
  default is on since 19 Nov 2026 (Sai: every feature on), with LOOK_V3 and RECIPES; the deck test suite sets all three to 0 explicitly
  (engine/deck/tests/conftest.py) because its goldens hold the old look, and the tests of the new look turn them on themselves.

## 7. Issues

One shape for every finding that code can act on, from any source.

```
{ id, round, slide, slot?, source, check, level?, severity, message, evidence?, fix?, status }
```

| Field | Values | Meaning |
|---|---|---|
| `id` | `i_` + 8 hex | the first 8 hex of the SHA-256 of `source\|check\|slide\|slot\|n`, `n` counting repeats on one slide. The same finding keeps its id across rounds, so rounds can be compared |
| `round` | 0 to 2 | 0 is before any repair |
| `slide`, `slot` | a slide id or `deck`; a slot name | `qa.json` keys its findings by slide number; the adapter maps the number to the id through the rendered order |
| `source` | `schema` · `validate` · `qa_render` · `image_guard` · `critic` | who found it |
| `check` | a name from `spec` | §7.1 |
| `level` | `error` · `warn` | the source's own level, kept as written |
| `severity` | `blocker` · `major` · `minor` | from the policy's `severity` map; with no entry, `error` is `blocker` and `warn` is `minor`. The critic never raises a blocker |
| `message` | up to 300 characters | the source's words |
| `evidence` | `{measured, limit, unit}` | what was measured against what |
| `fix` | `{kind, params}` | `shrink` · `switch_layout` · `shorten` · `split` · `overflow_to_notes` · `add_scrim` · `crop_image` · `regen_image` · `drop_image` · `needs_human` |
| `status` | `open` · `fixed` · `unfixed` · `rolled_back` · `left_for_person` | |

In the document, beside `validation` and `report`:

```
qa:     { deck_sha, current, summary: {blocker, major, minor, slides_checked}, issues: {<issue id>: issue} }
repair: { rounds: [{n, kept, fixed, open, usd, seconds}], left_for_person }      # at most 2 rounds
```

`deck_sha` is the hash of the `deck.json` the checks read; `current` is false once the deck has changed.
An export says whether its checks are current. A finding still never fails a review build.

### 7.1 Check names

One list for the engine, the app and the bench, in `spec.py`:

- **Validator checks**: the 48 names of `spec.CHECKS` (source `validate`), including the new lean-only `lean_words`, `paragraph` and `title_words`; stage h's `off_slide`,
  `margin`, `text_overlap`, `text_overflow`, `min_font`, `placeholder`, `contrast`, `mostly_empty`,
  `one_corner`, `qa_internal`, `unreadable` (source `qa_render`); since 19 Nov 2026 also `text_collision` (text running out of its
  frame into other text) and `word_break` (a display word broken across lines), errors under `DECK_FINISH`. Since 20 Nov 2026 `code_leak`
  (an internal reference code such as `prompt:43`, `brief:insight` or `ic_feeling` on a shown text; source `validate` and `qa_render`), an
  error under `DECK_PITCH_READY`.
- **Reserved here, built later**: `slot_limit`, `slot_missing`, `slot_unknown`, `slot_stale`, `block_unbound`,
  `layout_unknown` (`schema` and `validate`); `image_missing`, `image_unapproved`, `image_flagged`,
  `image_rights`, `golden_echo` (`validate`, `image_guard`); `picture_stretch`, `picture_lowres`,
  `text_on_image_contrast`, `layout_repeat`, `title_drift`, `line_length`, `image_style_mixed`
  (`qa_render`); `export_failed` (the runner).

`empty_slot` is an existing validator check (a block with no text) and keeps its meaning; the new names
start `slot_`. `placeholder` is raised by both `validate` and `qa_render`; `source` tells them apart. For presented lean slides,
`lean_words` reports body words over the per-type cap after the fit overlay, `paragraph` reports a visible text block over its block cap,
and `title_words` reports a title over its title cap. All three are advisory minor findings in the first UAT round.

### 7.2 The repair loop (`deck-repair-loop`, 18 November 2026)

Adapters (`engine/deck/issues.py`: `from_validation`, `from_qa`, `derive`) turn `validation.json` and `qa.json` into issues; the run writes `issues.json`
(every round-0 issue with its end status) and, when a round ran, `repair.json`, `repair_record.json` and `out/repair/` (the base deck, every round's folder).
`qa.json` carries `deck_sha` (the hash of the `deck.json` those checks read), stamped the same way in `out/` and every round folder. The critic's question ids
(`spec.CRITIC_CHECKS`) are check names with source `critic`; a critic issue never raises a blocker, never counts in the keep rule, and never gets `shorten` or
`overflow_to_notes`.

A round is kept only when it is not worse (K1 counts and no new blocker or major pair; K2 the checklist through `compare(tier=...)` with the loop's tier map; K3 the
token ledger read from the round's `.pptx` and equal to the base deck's: numbers including letter-attached ones, units, percent and currency, order, capitalised names,
months, years, negations and hedges; K4 the validator's content findings equal both ways; K5 progress). At most two rounds. `shorten` only deletes or reuses the slide's
own words (guards `ledger_kept` and `own_words`, `spec.REPAIR_SHORTEN_GUARDS`); moving points to the notes and shortening need `--text-mode condense`; shortening a client
deck needs a person's yes (`--approve-shorten ID`, bound to the exact words); the guard compares only with the same field's base text; a replay re-runs every guard. The words never change by themselves: `--no-repair` and a deck with nothing to repair are byte-identical to the engine without the loop.

## 8. Engine data: policy, goldens, rubric

- **Repair policy** (`policy/repair.yaml`, `repair_policy.schema.json`; a profile may override it):
  `max_rounds` (0 to 2), `max_usd`, `max_seconds`, `repair_on[]`, `client_export_blocks_on[]`,
  `severity{check: severity}`, `ladder[]`, `shrink{min_scale}`, `shorten{max_slots_per_round,
  max_cut_ratio, guards[]}`, `images{max_regens_per_slot, on_flag, max_usd}`, `keep_round_if`,
  `critic{enabled, may_fix[], needs_code_confirm}`. Every key of `severity` is a check name of §7.1.
- **Golden slide** (`golden/<slide type>/<id>.yaml`, `golden.schema.json`): `id` (`g_…`), `slide_type`,
  `deck_types[]`, `layout`, `slots` (valid against the layout), `why_good[1 to 3]`, `not_this{text, why}`,
  `render`, `source{kind: invented, client}`, `approved{by, at}`. Invented clients only: Confidential
  material never becomes a golden (os-layer §4).
- **Visual rubric** (`visual_rubric.json`, `visual_rubric.schema.json`): `version`, `per_slide[≤14]`,
  `per_deck[≤8]`; an item is `{id (v_…), question, pass_is: yes|no, applies_to, severity_if_fail:
  major|minor, fix, confirm_with}`. `confirm_with` names the code check that must agree before a fix runs.

## 9. Compatibility and tests

- `deck.schema.json` and the template schema change by addition only: no new `required`, no enum made
  smaller, no `additionalProperties: false` on an object that exists today.
- The baseline is the set of schema errors each fixture had **before slice 1**, not zero: `lumen_water/golden_deck.json`
  has none, and `types/investor_seed/golden_deck.json` had three (a `stats` block, which `assemble.py` line
  765 writes and the block enum did not list, and two `basis: null`). Slice 1 added `stats` to the block enum,
  because a slot's `from_blocks` must be able to name it, which leaves the two `basis: null` (the `statement`
  block of the `problem` and `ask` slides, `assemble.py` line 762). Sai decided (17 Nov) to fix those two in this
  slice. The value is `opinion`: that is what the same file writes for every other statement or claim with no
  refs (lines 293, 302, 766, 770), `creative` there is only for the `close` sign-off, and a `creative`, `proposal`
  or `meta` basis would exempt the ask's figure from `numbers_trace` (`validate.py` line 315). With `opinion` the
  investor golden still validates with no findings. The golden is what `build_investor` writes, so the golden's two values and `assemble.py` line 762 (`else None`
  became `else "opinion"`) changed in one commit. Sai approved it on 2026-11-17: this is the slice's one noted
  exception to "no behaviour change". It affects the `problem` and `ask` statement block in every investor deck.

## 10. Decisions of 17 November 2026

Sai, in chat, 2026-11-17 (approved in chat):

- ADR 0027 accepted: look and pictures are allowed information; they never add a word, a number or a legal
  line. Every picture is `basis: creative`, labelled Illustrative until a person approves it. Four points of
  wording applied: say "information"; a logo only for a brand the information already names; Territory tool
  words (territory text, on-screen lines) are an allowed creative input; no preference can change facts from
  the brief.
- The local Ollama guard is acceptable as a non-Claude check, because it can only add a flag (ADR 0006).
- `deck-ci` is approved. `deck-maker-server` merges before `deck-layout-library` (both edit `run_deck.py`).
- ADR number 0036. Deck template version 0.3.0.
- The build adds `stats` to the block-kind enum and fixes the investor golden's two `basis: null` (§9).
- A person's review decisions live at top-level `review.pinned` and `review.images`; `pinned` and `approval` on a
  slide are the runner's stamps.
- Defaults: picture source `existing` (nothing sent out, nothing spent); density `detailed` for the full
  (leave-behind) format and `lean` for a presented pitch, about 30 words per content slide for lean and about 60
  for standard.
- A frame approved in the Territory tool is not approved in the deck: it arrives `made`, and one click by the
  deck's approver approves all four frames of a territory.

## 11. Defaults until Laurence answers

Each is a **default until Laurence answers; his answer replaces it** (Sai, 2026-11-17). They are recorded in
`features/deck-visual-contract.clan` open_questions.

1. Pictures go on the cover, section breaks, each territory (its four frames), the idea, each execution and the
   audience slide. Evidence slides get no pictures (`look.pictures.on: creative_cover`, §4.4).
2. The territory board and the deck share one Style Pack (`look.style_pack.use: territory`).
3. The deck's approver (`review.images`) approves each image. Until then it is labelled "Illustrative"
   (`inputs.pictures.approval`).
4. Visual critic grading: none yet. The vision critic stays advisory (`repair_policy.critic.enabled: false`) and
   every rubric question stays off until graded.
5. Reference images: only images we own or have licensed may go to an image model. Client-supplied or unclear
   images default to `rights: reference_only`, for eyes only.
6. A presented pitch defaults to lean, about 30 words per content slide, with the rest in the speaker notes. The
   full (leave-behind) format keeps today's budgets (`look.density.level: detailed`).

## 12. Later slices must enforce

The schemas state shape. These rules are for the code that arrives with each slice, each with a test:

- **Models never write `review.*`.** `review.pinned` and `review.images` are a person's decisions, written by the
  app. The slide-level `pinned` and `slots.<slot>.image.approval` are runner stamps only: no stage, model or repair
  step may set either.
- `approval.asset` must equal the slot's own `asset` (§4.1); a changed asset returns the slot to `made` or `flagged`.
- `qa` and `repair` are closed objects (`additionalProperties: false`): no fixture or app code writes an extra key
  today. A later slice that needs one adds it to the schema first.
- **Slice 4 (`deck-layout-library`) must validate golden slots against their layout on load, with a test.**
  `golden.schema.json` checks only that each slot names a `kind`.

## 13. Not in this contract

- The Brand Clan section `visual.deck` and the real `brand_tokens` mapping (Shrey, Contract 6). The Style Pack template and how a
  deck attaches its look are in §6.5 (`deck-look-kits`).
- The picker, the fit ladder, `capacity()`, the per-layout slot rules generated into the template schema:
  `deck-layout-library`.
- `from_territory.py` and placing frames: `deck-frames-in`. Generation: `deck-image-gen`.
- The repair loop and the adapters that write issues: `deck-repair-loop`.
- The app's Review controls and the tasks `swap_layout`, `make_images`, `decide_image`: after `deck-maker-server`.
- The preference cards in `intake.py` and the Start and Review controls that write §6.3's fields. This
  contract fixes the fields, the defaults, the wording and when each is asked; `deck-layout-library` reads
  density, `deck-frames-in` and `deck-image-gen` read the picture preferences, `deck-look-kits` reads the
  brand and the Style Pack.
- A per-agency Deck Kit that overrides the library, goldens, policy and rubric.
