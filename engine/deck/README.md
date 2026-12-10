# Deck Maker engine (`engine/deck/`)

Turns whatever the person gave into a pitch deck, in any mix of: a prompt (one line to many pages), the
documents they attach, the research tool's CLAN and the brief tool's output (`brief_object.json`, or a Brief
Maker `.clan`). At least a prompt, a document, a brief or research is needed. The output is `deck.json` → web deck, `.pptx`,
PDF and a HyperFrames slideshow, with every number traced to its source.

Design: ADR 0016 (`engine/rag/docs/adr/0016-deck-schema-and-stages.md`), ADRs 0023-0026 (`engine/rag/docs/adr/`) and
`docs/deck-maker/PLAN.md`. Known failures: `docs/deck-maker/edge-cases.md`. Project state, metrics
and open decisions: the feature records `features/deck-maker-intake.clan` and `features/deck-maker-handoff.clan` (`clan read agent <file>`).

**Input rule (ADR 0023, amended by the proposed ADR 0028).** A deck takes only the person's prompt
(`--client`, `--project`, `--agency`, `--prompt-text`/`--prompt-file`, and the documents they attach,
`--doc`), the research tool's output and the brief tool's output. Nothing else may add facts, names or
legal lines to a slide, and a figure on a slide must trace to a prompt sentence, an answer, a document, the
brief or the research. Outside facts enter only through the Research Tool, which the app launches only on
the person's yes: the engine never searches the web and never launches research. A finding a person
rejected is never used.

## Run

From recorded stage outputs (free, deterministic):

```bash
cd engine
python3 -m deck.run_deck --brief outputs/deck_inputs/lumen_water/brief_object.json \
  --research research.clan \
  --stages outputs/deck_runs/lumen_water/stages \
  --client Lumen Water --project "National awareness campaign" --out outputs/deck_runs/lumen_water/vN
```

From a prompt alone, or a prompt and documents (no brief, no research):

```bash
python3 -m deck.run_deck --prompt-file prompt.txt --doc memo=notes.docx \
  --stages outputs/deck_runs/lumen_water/stages --client "Lumen Water" --project "Awareness" --out outputs/deck_runs/lumen_water/v1
```

An investor (seed) deck from a Brief Maker CLAN, the founders' deck and brand files:

```bash
python3 -m deck.run_deck --kind investor --brief outputs/deck_inputs/seed/brief.clan.zip \
  --doc deck=outputs/deck_inputs/seed/deck.pdf --brand outputs/deck_inputs/seed/brand/brand.json \
  --stages outputs/deck_runs/seed/stages --client "Lumen Labs" --project "Seed round" --out outputs/deck_runs/seed
```

| Option | What it does |
|---|---|
| `--live` | Runs missing model stages and saves them to `--stages`. **Paid** (about $0.50-0.95 a deck: the 2026-10-05 eval, rescaled to the 17 Nov 2026 price table): ask first |
| `--until STAGE` | Stop after a stage (`a0`, `a`, `b`, `c`, `d`, or `i` for an investor deck) and write `report.json` with `until` set; `deck` stops once the deck is assembled and validated, before any file is rendered (so no LibreOffice is needed). The stage outputs stay in `--stages`: a later run carries on from them. A live run makes a missing `--stages` folder first. How the Deck Maker server runs a deck one gate at a time (`features/deck-maker-server.clan`) |
| `--format pitch\|full` | `pitch` (default): aims at 10 presented slides and never presents more than 15 (a buyer's, brief's or type's lower limit wins); backup slides are kept as data in `reserve.json`, not built behind a divider (with `DECK_RESERVE=0`: at most 18, an Appendix divider, backup slides hidden). `full`: every slide in story order (ADR 0024) |
| `--max-slides N`, `--add-slide ID` | `--max-slides` moves the 10-slide target (at least 3; above 15 is held to 15 with a note). `--add-slide` (repeatable) builds a slide from `reserve.json` into the deck (an id such as `rv-<type>-<hash>`); an id the reserve does not hold, or one past the ceiling, is refused |
| `--images off\|subjects\|plan\|live\|auto`, `--cap-usd`, `--cap-raise FILE` | The picture check runs on every build, whatever `--images` is. `--cap-raise` takes one recorded raise `{by, at, usd}` (usd at most 1.00) to a ceiling of $3.00 per deck |
| `--audience review\|client` | `review` (default) shows agency notes and flags; `client` drops them and fails on any agency-only text left on screen |
| `--kind agency\|investor` | Agency response to a brief (default) or a seed investor deck (ADR 0025) |
| `--brief FILE` | The brief tool's output. Optional since ADR 0028 |
| `--prompt-text TEXT`, `--prompt-file FILE` | The person's prompt, any length. Its sentences are cited as `prompt:<n>` (1-based; split at line ends and after `.` `!` `?` followed by white space). Not both. With no prompt, no `--doc`, no `--brief` and no `--research` the run exits with an error |
| `--answers FILE` | JSON `{qid: {text or option_id, at, skipped?}}`: the person's answers to the intake questions, cited as `answer:<qid>` |
| `--research FILE.clan` | The research tool's CLAN. May be given alone |
| `--doc KEY=PATH` | A document the person attached: `.docx`, `.pdf` (page by page, `[pN]` markers kept), `.txt`, `.md`, `.eml` or an image (read by `brief_ingest.ingest`; nothing dropped). Cited as `doc:KEY#pN`. Repeatable |
| `--brand FILE` | Brand JSON: `name`, `colors` (THEME keys + `accent_ink`), `head`/`body` fonts, logo SVG/PNG paths |
| `--style PATH` | A Style Pack: a folder (`style.yaml` + images) or a Style Pack `.clan`, read by `engine/visuals/style.py`. Its `deck` colours and type (empty by default) outrank the agency look; a pack that breaks its rules is not used and the report says why |
| `--agency-look FILE` | The signed-in person's agency look, JSON (`id`, `rev`, `accent`, `accent_ink`; only the accent is read). It dresses a new deck automatically; pass none for an agency with no look |
| `--update-look` | Take the agency's current look in place of the one this deck recorded when it was built (a person's "update to current look"). A deck keeps the look it was built with: the first build copies the look into the run folder (`look.json`) and later builds replay it |
| `--deck FILE` | The runner's path: a Deck document (`.clan`). Brief, research and look preferences come from it; an attached Style Pack or Brand Clan is never read as research and a Brand Clan's pins never reach the facts |
| `--no-agency-look` | This deck opts out of the agency look (`look.agency_look.use: false`) |
| `--wears agency\|client\|co_branded`, `--strict-brand` | Whose brand the deck wears (default `agency`: a client kit gives only its logo and imagery bans); `strict_brand` ignores Style Pack literals and the agency look |
| `--agency NAME` | Agency name for the cover; without it the cover shows an `[Agency]` placeholder |
| `--master FILE.potx` | Render the `.pptx` onto an agency master |
| `--animate auto\|click` | Native PowerPoint transitions and builds (not yet checked in real PowerPoint or Keynote) |
| `--hyperframes` | Also write a HyperFrames slideshow project to `hyperframes/` (`npx hyperframes present`) |
| `--builds` | HyperFrames: one click per block instead of one per slide |
| `--pictures creative_cover\|creative\|none` | Place pictures that already exist (`--stages/frames.json` from `deck.from_territory`, and `--image`). `creative_cover`: the creative slides, the cover and the divider. Absent: `frames.json` is ignored and the deck, pptx and html are byte-for-byte what they were |
| `--image SLIDE.SLOT=FILE`, `--image-rights SLIDE.SLOT=own\|licensed\|client_supplied` | A picture you supply, on a slide of a picture type. Evidence slides, unknown ids and slots, and the slot `logo` are refused before anything is written. No stated right: recorded `reference_only`, not placed |
| `--review FILE`, `--approver human:<id>` | The person's `review.images` decisions as the app keeps them; only an `approve` by the approver, naming the slot's own asset, is stamped `approved` |
| `--picture-label TEXT`, `--picture-source existing` | The label of a picture until approved (default Illustrative; no digit, no name). Only existing pictures: `generated` is refused until deck-image-gen |

Every run writes `deck.json`, `validation.json`, `report.json` (time, tokens, cost, coverage),
`deck.html` (the animated web deck: B builds, O overview, P presenter view, A appendix),
`deck.pptx`, `deck.pdf` and `png/slide-NN.png`.

## Intake: check, ask, strengthen

The ladder for a thin input. The engine does the first rung; the app does the others.

1. **Check** (engine). `intake.gap_report(inputs)` computes in code, never by a model, which brief fields
   are empty or filled only by proposal, and which slide types have no evidence (`spec.SLIDE_EVIDENCE`:
   no figure for a measurement slide, no audience evidence for an audience slide). `intake.tier(inputs)`
   records what the deck was built from as `meta.built_from = {tier, documents, brief, research}`, tier
   one of `prompt`, `prompt+documents`, `research`, `brief`, `brief+research`.
2. **Ask** (app). Stage **a0 (intake)** writes `a0_intake.json`: `fields` (brief fields the brief does not
   supply, each with `value`, `kind` prompt/document/research/proposal and `refs`), `abstained` (fields
   nothing supports: omitted, never blanked or invented), `gaps` (the gap report) and at most 5 skippable
   `questions` (`id`, `text`, `options`, `allow_text`, `address` `brief.<field>`). The app shows the
   questions and writes the answers; a skipped question never blocks a build and becomes an open question.
3. **Strengthen** (app). Only on the person's explicit yes, the app launches the Research Tool and the
   result comes back as research. Nothing in `engine/deck` does this.

Stage a0 reads the prompt text and every document chunk (60,000 characters each, merged in code, nothing
clipped). Precedence: brief and research first, then documents (a disagreeing document wins over the
prompt and the conflict is noted on the field), then the prompt; a field the brief supplies is never
overwritten (a document that disagrees with it is listed under `conflicts`). `intake.apply_a0` puts the
fields into the brief where empty, drops a field with a figure in none of the inputs or citing a rejected
finding, and demotes a field that cites nothing to `proposal`. It runs only when there is a brief gap and
something else to read (`run_deck._needs_intake`), so a complete brief costs nothing extra. Slides built
from a thin input are `drafted`, never `from_source`, and `validate` warns `thin_evidence` when more than
`spec.THIN_EVIDENCE_SHARE` (0.5) of a prompt-only deck's presented slides cite nothing.

From a Deck document (the hand-off): `inputs.from_upstream(data, members, docs)` builds the same
`Inputs` from `data.upstream.<source id>` plus the merged `facts`, `findings`, `sources` and carried
`decisions`, through the one field mapping (`CLAN_FIELDS`) and one research reader (`parse_research`). A
finding rejected in the chain stays rejected.

## Stages

Recorded stage files in `--stages`: `a0_intake.json` (only when intake ran), `a_requirements.json`, `b_storyline.json`, `c_territories.json`,
`d_idea.json` (agency), `i_investor.json` (investor), then `fit.json` (does each headline's evidence
support it) and `e_copy.json` (tightened copy). Models and effort: `stages.py` docstring.

## Check and compare

```bash
PYTHONPATH=. python3 -m pytest -q deck/tests        # offline tests; fails to import without PYTHONPATH
python3 -m deck.evaluate outputs/deck_runs/eval/* --html outputs/deck_runs/eval/report.html
```

`evaluate` scores runs on integrity, citations, headline fit, requirements, messages, criteria,
copy and placeholders, and writes a comparison page plus the rows as JSON.

## Components

| File | What it does |
|---|---|
| `spec.py` | Slide types, word budgets, formats (`PITCH_MAX`), copy limits, statuses, claim bases |
| `deck.schema.json` | The deck contract (JSON Schema) |
| `inputs.py` | Loads the brief (JSON or CLAN, or none), research CLAN, the prompt, documents; `from_upstream` for a Deck document; records coverage |
| `intake.py` | `tier`, `gap_report`, `validate_a0`, `apply_a0`: the check rung and the a0 contract |
| `refs.py` | Resolves any ref to its value, licensed numbers, source and a notes line |
| `finish.py` | The finish fixes (`DECK_FINISH`): the brief's own title and objective, said once, bracketed slots, the contradiction check, metric evidence, script annotations to the notes, the clean ask and the client asks list |
| `assemble.py` | Builds `deck.json`: requirements to slides, pitch arrangement and appendix, trace and sources slides, the investor build, copy edits |
| `validate.py` | 28 code checks, listed in its docstring (no model) |
| `stages.py`, `prompts/` | The model stages a0, a, b, c (+ judge), d, i, fit, e |
| `packs/*.yaml` | Category safety rules (banned imagery and phrases, watch words), each with its source |
| `render_web.py` | Single-file animated web deck |
| `render_pptx.py` | python-pptx renderer: theme, brand or `.potx`, native charts, notes, optional animations |
| `render_hyperframes.py` | HyperFrames slideshow (appendix as a branch sequence) |
| `from_territory.py` | `python3 -m deck.from_territory RUN.json --frames <run>.frames/v<N>-<hash>/manifest.json --stages DIR [--brief F] [--chosen TID] [--style-pack DIR] [--replace]`: a Territory run into `c_territories.json`, `frames.json` and `assets/`. No model, no network |
| `images.py` | Image slots, `deck.assets`, the crop, the approvals and the one click (`python3 -m deck.images approve ...`); Pillow, imported at module level |
| `evaluate.py` | Scores runs and writes the comparison page |
| `run_deck.py` | CLI: the whole pipeline and the report |
| `tests/` | Offline tests: validators, intake, the hand-off loader, the CLI; invented fixtures and a golden brief-only deck |


## Slide layouts and theme (render_pptx.py, theme.py)

`theme.py` holds one `Theme` (palette with a dark ink, light surface, panel, an accessible `accent_ink` of at least 4.5:1 on the surface, type scale, spacing grid, 0.65 in margins), `contrast()` (WCAG) and `check_palette()` (returns problems). The default theme `napkin` is cream, navy and rust in Cambria and Calibri; `classic` is the earlier white and amber look, drawn with the old flow only: `render(deck, inp, out, theme="classic")`. A brand JSON and `--master` apply as before; a brand with no `accent_ink` gets one derived from its accent.

`render_pptx.choose_layout(slide)` picks a native-shape layout from the slide type and block kinds (table in the module docstring): cover, emphasis_bar, chart, execution, territory, placeholder_card, quote_cards, comparison, big_number, kpi_row, timeline_strip, role_grid, native_table, cards. A layout that cannot hold the words at 10 pt or more, or meets a block kind it has no look for, raises `NoFit` and the slide is drawn by the earlier flow. `Renderer.layouts` records the layout each slide got. Words are fixed: layouts split, size and place text, never reword it. Claims are also written into the speaker notes. Tests: `tests/test_render_layouts.py`.

**The visual contract (ADR 0036, `docs/contracts/deck-visuals.md`).** Layouts, slots, pictures, themes and issues have one additive shape, optional everywhere, so a deck without them is today's deck. The vocabulary is the visual-contract tuples at the end of `spec.py` (layout ids, slot kinds, type roles, image kinds and statuses, issue checks, deck preferences); the engine data has schemas in `schemas/` (`layout`, `issue`, `golden`, `repair_policy`, `visual_rubric`, each with a valid and an invalid example under `schemas/examples/`); the optional slide, asset and `meta` fields are in `deck.schema.json` and mirrored in `app/templates/deck-maker/schema.json`. Nothing in the engine reads or writes them yet. Who writes each field: the contract's section 2. Tests: `tests/test_visual_contract.py`.

> Before any deck maker task read `features/deck-maker-intake.clan` (`clan read agent`); update it after any change to behaviour, interface, decisions, plan or handoffs.

## Stage h: rendered-slide QA

`qa_render.py` checks the finished `deck.pptx` (and a low-resolution render of its PDF) with plain code: no model, no new dependency. `run_deck` runs it after the PDF and PNG render and writes `qa.json` (`{"slides": {n: [{check, level: warn|error, message}]}, "pixels": {...}, "summary": {...}}`), a one-line summary in `report.json` under `qa`, and the stage's seconds under `stages.qa_render`. A finding never fails the run; `--no-qa` skips the stage. Run it alone with `python3 -m deck.qa_render deck.pptx --pdf deck.pdf --out DIR`.

| Check | Flags |
|---|---|
| `off_slide` | a shape reaching outside the slide |
| `margin` | a text frame under 0.5 in from an edge (footers, section labels and the DRAFT mark are exempt) |
| `text_overlap` | estimated text of two frames overlapping |
| `text_overflow` | estimated text clearly taller than its frame, or running off the slide bottom (a character-count estimate) |
| `min_font` | a run under its floor: title 28 pt, body 12 pt, caption 10 pt |
| `placeholder` | `[Agency]`, `lorem`, `TBD`, `XXX` on a presented slide (a slide the validator flags for `[Agency]` is skipped) |
| `contrast` | WCAG ratio of a run's colour on its fill or the slide background: 4.5:1, or 3:1 for large text |
| `picture_stretch`, `picture_lowres` | a picture drawn off its crop's aspect by more than 1% (read from the pptx crop); fewer than 96 pixels per inch on the crop that is shown |
| `text_on_image_contrast` | text over a picture, measured on the rendered page (the `contrast` check skips text over a picture: the picture is not a fill) |
| `mostly_empty`, `one_corner` | from the render: almost no non-background area; or 80% of it in one third both ways |

The pixel pass renders a separate 30 dpi PPM (about 0.1 s for 29 slides) and reads it with a small pure-Python P6 parser. The slide PNGs stay at 60 dpi: 150 dpi measured about four times slower (4.9 s against 1.2 s for 29 slides) for nothing the checks use. Hidden (appendix) slides are checked for geometry only. A pptx that cannot be opened gives one error under `"deck"`.


## Deck types (profiles)

A tender response, a credentials deck, an investor deck and an agency pitch need different things, so the engine asks which one this is instead of guessing, and tailors the structure, stages, strictness and guidance to the answer. One data file per type, `profiles/<id>.yaml`, loaded and checked by `profiles.py` (an unknown slide type, stage, check or brief field stops the load with `ProfileError`). Each file names the research it comes from (`docs/deck-maker/winning-pitch`: GUIDE.md, RUBRIC.md, rubric.json, NAPKIN-EDGE.md) in a comment.

| Type (`--kind`) | Use it when | Spine (presented) | Stages | Length | Strict (errors, not warnings) |
|---|---|---|---|---|---|
| `agency_pitch` (`agency`, the default) | an agency answers a client's brief | today's agency story | a0 a b c d fit e | aims at 10, never more than 15 (18 with `DECK_RESERVE=0`), 30 min | the defaults |
| `tender_response` (`tender`) | a buyer scores the answer against published criteria | title, response map, then each scored criterion in the buyer's order, plus the idea only if asked; routes not chosen behind the divider | a0 a b c d fit e | 18, or the buyer's stated slide limit | requirement_map, rule_broken, criteria_map, pitch_length, message_carried, numbers_uncited |
| `investor_seed` (`investor`) | a company raises a seed round | today's investor story | a0 i fit e | 18, 20 min | the defaults |
| `credentials` | a chemistry meeting, not a pitch | title, team, proof, what we heard, how we work, questions for you, next step; no territories, idea or price | a0 a b fit e (no c or d) | 10 to 14, 90 min meeting | pitch_length error; requirement_map, criteria_map, message_carried only warn |

`agency_pitch` and `investor_seed` have `arrange: legacy`: they build exactly as before types existed (the golden fixtures prove it) and carry no prompt guidance, so a recorded or live run of either does not change. `tender_response` and `credentials` have `arrange: spine`: `assemble._arrange_spine` orders the slides by the profile's `spine`, drops types it does not name, puts `appendix` types behind the divider, and (tender) moves the slides that answer a scored criterion into the buyer's order (`buyer_order`). Words stay fixed: a profile never writes, rewords or adds a slide's content.

**What a profile holds.** `id`, `label`, `one_line` (when to use it), `kind` (`agency` or `investor`: which assembler), `arrange` (`legacy` or `spine`), `spine`, `appendix`, `buyer_order`, `stages`, `length` (`max_slides`, `minutes`, optional `min_slides`, `respect_stated_limit`), `rubric_weights` (rubric.json's split, labelled "default, not validated", with a justified `adjustments` list per type; a tender's own stated weights replace it and say `source: brief`), `strict` (check name to `error` or `warn`: applied by `validate.run`), `prompt_guidance` (lines per stage, appended to that stage's prompt in a `<type_guidance>` block before the input rule: `stages._sysmsg`), `questions` (type-specific intake questions for brief fields still empty), `sources`.

**The question.** `intake.infer_type(prompt_text, documents, brief)` reads the words (an invitation to tender, ITT/RFT, scoring criteria, lots; seed, raising, investors; chemistry meeting, credentials, who we are) and returns `{type, confidence, evidence}` with the exact words quoted; a bare line is an agency pitch, low confidence, no evidence. `intake.type_question()` turns that into the question card (middleware-api 8.3: `q_deck_type`, "What kind of deck is this?", the four types as options with the inferred one first, origin `proposed`, `source` the quoted words; the others `asked`; `allow_text`; `address: deck.type`; always skippable, `default: agency_pitch`). It is computed in code, so it exists with no model stage, it is the first of a0's questions (the type question plus up to four others, still at most five), and `run_deck` reports it as `type_question`. A spine type's own `questions` fill free slots for fields still empty. The answer is `{"option_id": "tender_response"}` (or typed words that name a type) in the answers file; a skip or an unrecognised answer uses `agency_pitch` and records that.

**The flags.** `--kind agency|investor|tender|credentials` picks the type and wins over an answer. Without it the answer to `q_deck_type` decides, then the stated default. The deck records `meta.built_from.type` (the profile id) and `meta.built_from.profile` ({id, label, source: flag|answer|skipped|default, note}); `meta.profile` is added when the person was asked (answered or skipped) or the type is a spine one, together with `meta.length` and `meta.weights` for a spine type. A plain default agency or investor deck keeps its meta as it was. `report.json` gains `type` and `type_question`. A stage a type does not run needs no recorded file, and `--live` never calls it.

**Every feature is on by default (19 Nov 2026).** The look (`DECK_LOOK_V3`), the recipes (`DECK_RECIPES`) and the graphics (`DECK_GRAPHICS`) are on unless set to `0` (`spec.flag_on`); all three `=0` is the old build, byte-identical at 16:9 to the builds before them. The finish fixes (`DECK_FINISH`, on by default; `=0` builds as before) keep everything for the agency off the slides (failed checks, internal notes, picture prompts and the sketch label go to the speaker notes), move placeholder-only slides to the To supply part with one "What we need from you" line, say a thought once, hold the title and objective to the brief, fill bracketed slots, write imperial evidence in metric with its market, move points to the notes before a slide overflows, and check the proposition against the alternative the deck rejects. Since the blind test on three weak real client briefs, the finish fixes also send script annotations ('Dramatises the ... half', 'the inputs') to the speaker notes, make the close a clean ask (the platform as its statement, a decision date only when the inputs give one, no blank) with "What we need from you" as one appendix list of what only the client can give, fit a hero figure on its digits' real width, and make QA's `text_collision` (text running out of its frame into other text) and `word_break` (a display word broken across lines) errors. Brief gaps (`DECK_BRIEF_GAPS`, on by default; `=0` builds as before) present "What the brief doesn't tell us" right after the objective: the top five of the brief's `brief_issues` (`engine/brief_issues.py`: contradictions, another brief's pasted text, missing basics) as questions for the client; a prompt-only run's intake (a0) runs the same detection, and a passage flagged as another brief's never becomes an objective, a requirement or a brief field on a slide. The ten-slide target and the reserve (`DECK_RESERVE`, on by default; `=0` builds as before, with an Appendix divider and backup slides) are described in `docs/deck-maker/overhaul-2026-12.md`. The safety switches do not move: client material goes to Runway like it goes to Bedrock (`visuals.policy`, 2026-11-26), live pictures still need `--yes-cost`, the Production fetch is opt-in with an empty host allow-list, and the spend caps stand.

**Recipes (deck-types, `DECK_RECIPES`, on by default, with `DECK_LOOK_V3` on).** A profile's optional `recipe` block and `length.target / cap` make a type a full recipe: layout preferences per slide type, density (level, roles, word windows), picture policy (`on`, the `types` that get empty slots, what generation may plan: `all` · `cover` · `none`), brand strictness (applied only when an agency Style Pack or a Brand Clan is attached), title form (`claim` · `label` · `criterion`: stage e lines and the claim-title check, never a rewrite), size (inert until deck-slide-size) and `full` overrides for "Sent to be read". `profiles.recipe(profile, fmt)` resolves it once; with the flag off nothing reads it and a build is byte-identical. Types: `agency_pitch`, `tender_response`, `investor_seed`, `credentials` and `creative_work` (a tissue session: every route presented, the lean, the idea, at most three executions, questions; no price or team; `--kind creative`). Precedence: `--kind` / `--type` (the picker's pick, a document's `inputs.deck_type`) > the answer to `q_deck_type` > (recipes on) a high-confidence inference stamped with the quoted words > `agency_pitch`. A type change is free when its stages are recorded; one that needs a model stage is refused with `--live` until `--confirm-stages`, naming the stages; pictures are never re-made. The engine server keys its stages folder without the type, so types of one assembler share their recorded stages; a change that needs a stage they lack answers 409 `needs_stages` (`{stages, to}`) unless `inputs.deck_type.confirmed_stages` carries the person's yes from the Change sheet. A type that joined with the recipes (`spec.RECIPE_ONLY_TYPES`) is refused (400 `type_off`, and by `run_deck`) while they are off, and the server's `run.types` tells the picker which types it offers. The picker's cards are generated into the Deck Maker template by `python3 -m deck.profiles cards` (a test compares them).

**One idea per slide, the rest in the notes (deck-less-text, `DECK_LESS_TEXT`, on by default; `deck/less_text.py`).** The assembler marks support the presenter says rather than the room reads with a block's `aside`: `why` (the idea's how_it_answers, the insight's observation and implication, the proposition's objection), `background` (the real question's surfaced brief background), `evidence` (the insight's evidence lines) and `also` (the audience's two halves, also line and persona card). At density `lean` only: the insight's truth is said as its tension, the observation and implication following as an aside text with the same words (`less_text.split_insight`, run by `run_deck`); the recipe's `lean_layouts` apply; the plan's target is the type's own lean body budget (`spec.lean_budget`, with `recipe.density.lean`; without one, today's target) and aside blocks move to the notes first and whole; an execution's answer goes to the notes (`layout.fit.answer_notes`), and a legal or guardrail line taken off its copy is always in the notes. The notes group what moved under "Why it works", "Background", "Evidence" and "Also" (each `- <verbatim> [refs: ...]`), then "Moved from the slide:", then the slide's own notes; the web view shows "N words in the notes" on such a slide (never in a clean file). `standard`, `detailed` and `format: full` plan, draw and note exactly as before. `DECK_LESS_TEXT=0` builds exactly as before.

**The lean limit is a hard rule on presented slides (owner decision 10; `deck/lean_cap.py`).** At density `lean` (not `format: full`, not A4) a presented slide over its type's lean caps (`spec.lean_budget`: body words, one run of prose, title words) is a validation ERROR (`validate.lean_findings`: `lean_words`, `paragraph`, `title_words`) and a major issue; the appendix, the backup and the reserve are never held to them. What meets them, in order: stage e is given the lean body cap as the slide's budget (`stages.copy(lean=True)`); the plan's density step; the repair loop's own ladder (a layout switch, then its paid shorten rung with text mode condense; a notes round is skipped at lean, where the plan already moved what it may); then `lean_cap.trim` cuts whole bullets from the end of a list (never a number, a cited point, a placeholder, a mandated message's line or a chain phrase; a list never empties; each cut bullet goes to the speaker notes word for word). A slide still over is one line on `meta.needs_you` (`check: lean_cap`, "Slide 7 is too long: ..."), never a failed build; the report's `lean_cap` row counts the cuts. A slide footer says `Sources [n] (appendix)` only in a review render that holds a Sources page; a client file says `Sources [n]` (`export_clean.sources_line`).

**Add a type.**
1. Copy the closest `profiles/*.yaml` to `profiles/<new_id>.yaml`; the file name is the id.
2. Set `kind` (which assembler), `arrange: spine` and a `spine` of slide types from `spec.SLIDE_TYPES` only; list `appendix` types, a `buyer_order` if the buyer's criteria decide the order, and the `stages` it runs (a spine type works from the agency assembler's stage outputs).
3. Set `length`, a `rubric_weights.weights` that sums to 100 with an `adjustments` entry and a `why` for every weight that moves, `strict` (names from `spec.CHECKS`), `prompt_guidance` (instructions only: no facts, names or legal lines) and `questions` (`brief.<field>` addresses).
4. Name the source in a comment. Add it to `spec.DECK_TYPES` (its place in the question) and to `profiles.KIND_TO_PROFILE` if it should have a `--kind`; if the inference should find it, add its words to `intake.SIGNALS`.
5. Add a fixture folder `tests/fixtures/types/<new_id>/` of invented stage outputs and a row in `tests/test_profiles.py`. Run `PYTHONPATH=. python3 -m pytest -q deck/tests` from `engine/`.

Tests: `tests/test_profiles.py` (inference, the card, the profile files and their failures, the spine arrangement, strictness, prompts, the CLI).

## The visual checklist (`deck/bench/checklist.py`, `deck/checklist.json`)

The measuring stick for every deck slice: 51 items (43 yes/no, 8 metrics), each defined once in `checklist.json` (question,
threshold, source, inputs, `na_when`) with one function of the same name in `bench/checklist.py`. Read-only over a run
folder; no model, no network. `render_pptx.render(..., layouts_out=PATH)` writes the layout record `layouts.json`
(`{id, chosen, fallback, relaxed}` per slide id) after the save, so the .pptx is byte-identical with or without it;
`run_deck` passes `RUN_DIR/layouts.json`.

```bash
python3 -m deck.bench fixtures OUT_DIR [--geometry-only]          # the 6 invented fixture decks, offline
python3 -m deck.bench checklist RUN_DIR [RUN_DIR ...] --out checklist.json
python3 -m deck.bench compare BEFORE.json AFTER.json [--format text|md|json] [--fail-on-regress]
```

- **The n/a rule.** A check that cannot be judged (missing input, a slice not built yet, no picture to judge, a finding name
  still in `spec.RESERVED_CHECKS`) answers `n/a` with its reason, never `yes`. `summary.yes` excludes n/a; `compare` shows
  yes to n/a and n/a to yes as changes of their own.
- **Refreshing the baseline in a slice PR.** Build on a Mac with LibreOffice so the pixel checks are judged:
  `python3 -m deck.bench fixtures /tmp/fx && python3 -m deck.bench checklist /tmp/fx/* --out /tmp/new.json`, then
  `python3 -m deck.bench compare deck/bench/baseline/checklist.json /tmp/new.json --format md` for the PR body, and copy
  `/tmp/new.json` over `deck/bench/baseline/checklist.json`. CI rebuilds geometry-only and compares every answer except
  the pixel items and `m_seconds`. `compare` is not a CI gate.
- **Tiers.** Each item is a `gate` or `advisory`; `compare --fail-on-regress` ignores advisory items (`l_variety`, `l_repeat_max2`, `w_line_length`, `t_cover_title`, `m_seconds`). A metric has a direction (`higher`, `lower`, or `same`: `w_words_sha` must not change, since no word comes from a look or a picture).
- `deck/issues.py` holds `severity()` (contract section 7 default) and `slide_id_of()`; `qa_render` gained the pure measures
  `title_box`, `body_columns` and `font_families` (they add nothing to qa.json).
- Tests: `tests/test_checklist.py` (76 tests). The full deck suite is 559 offline tests.

## The vision critic bench, phase 1 (`deck/bench/visual*.py`, `deck/visual_rubric.json`; feature deck-vision-critic)

An eye that looks at the rendered slide, measured against a person before any of its questions is trusted. Phase 1 is the
measurement only: nothing in `run_deck`, a prompt, a deck or an export reads it, and every question is `off` until graded.

```
python3 -m deck.bench visual renders OUT_DIR                       # two renders of each invented fixture (needs LibreOffice)
python3 -m deck.bench visual pack OUT_DIR/* --session A --out PAGE_DIR --seed N    # blind grading page + key.json (no model)
python3 -m deck.bench visual run --key KEY --images PAGE_DIR --max-usd 2.5 --out visual.json [--recordings DIR | --live --yes-cost CARD_ID]
python3 -m deck.bench visual agree grades.json visual.json --key KEY               # writes bench/baseline/critic_trust.json
python3 -m deck.bench.spike_image --print-command                  # the transport spike (one tiny invented picture)
```

`visual_rubric.json` holds ten yes-is-good questions (version 1); canned messages and confirm bands live in
`bench/visual_data.json` until phase 2. `pack` seeds frozen faults (listed only in the key), adds repeats for the person's
self-agreement, and writes a page with no critic answer, fixture name, phase or seeded mark. `run` reserves each call's worst
case against `--max-usd` and a $0.40 per-deck cap before it starts, and books every paid call (a stopped or unreadable reply
at its real usage, unknown usage at the worst case); a live run uses the Napkin API key (never the Claude Code login) and
needs `--live --yes-cost CARD_ID`, the id printed on its cost card (built from the real token estimate). `agree` reports natural and seeded slides apart, the critic and a code-only baseline
on the same answers, and sets a state by pre-registered gates; the trust file carries a key (rubric version,
prompt sha, model, image size, LibreOffice, fonts) and an HMAC over the whole document, signed with `NAPKIN_TRUST_SECRET`
(kept outside the repo; `agree` refuses to write without it), so a hand edit, a recomputed hash, a changed setup or a
missing secret reads as off.

## The evaluation bench (`deck/bench`)

Offline scoring of finished decks, so "the pipeline makes it better" is measured rather than felt (DECK-CRAFT-PLAN 4.3, roadmap item 7). It makes no model call unless `--live --claude-judge` are both given; judges are Claude-only by default (ADR 0006).

```bash
python3 -m deck.bench score RUN_DIR [RUN_DIR ...] --judgments j1.json [--judgments j2.json] --profile tender_response --seed 7 --out bench.json
python3 -m deck.bench gold --human human.json --bench bench.json
python3 -m deck.bench design --clients a,b,c --arms prompt,prompt+documents,brief+research --seeds 1,2 --out matrix.json
```

- **Rubric and weights.** `deck/rubric.json` is the nine criteria with weights and 1/3/5 anchors, plus the tender override rule. Weights are the buyer's when the deck's `scoring` gives one for every criterion named as a rubric id (`weights_source: brief`), else the deck type's split labelled `default, not validated`. A buyer's own criterion names are recorded in the meta and the nine-criterion total keeps our split.
- **Blind packets.** A judge sees only the presented slides' text under a label `D1..Dn` from a seeded permutation; `meta` (built_from, stage sources), refs, notes, run names and any `--hide` string are stripped. The label-to-run map and the seed live in `bench.json`, never in a packet.
- **Both orders.** Every judge ranks the decks forward and reversed; a pair whose preferred deck changes is a flip and counts as a tie. The flip rate is recorded per judge and overall.
- **Judges.** `RecordedJudge` replays a saved file (tests, re-scoring). `ClaudeJudge` uses the engine's transport (`brief_llm._json_call`, pinned model) and refuses without `--live --claude-judge`. `NonClaudeJudge` (and a recorded non-Claude file) refuses unless `DECK_BENCH_ALLOW_NON_CLAUDE=1`. Each judgment records its judge and family; a score without quoted evidence is rejected.
- **Report.** Per-criterion means, the weakest criterion, every criterion at 1 (listed separately), judge agreement (exact, within 1, disagreements of 2 or more for a person), deck words and slides, and a length-adjusted score (least squares of score on words; needs 3 or more decks of different length).
- **`scoring_run_meta`.** A run may be labelled `trusted` (`--label trusted`, `label_run`) only with 2 or more judge families or a waiver note (`--waiver`), both orders, a recorded flip rate and a recorded length-adjusted score; otherwise it is refused and `untrusted_because` says why.
- **Gold set.** `human.json` is `{"decks": {run_name: {criterion: score}}}` (12 decks: 4 agency, 4 tender, 4 investor). `gold` reports Spearman rho per criterion and marks any criterion under 0.6 `untrusted` (judged by people only); under 12 decks it says it is a smoke check.
- **Experiment designer.** `design` writes the clients x arms x seeds matrix (12 x 3 x 2 = 72 builds, 432 judge calls) and a cost range from `experiment.PRICES` (assumed, plus or minus 30%). It runs nothing. `stats.noise_line` gives the pooled SD across seeds for the same client and arm.

`evaluate.rubric_criteria()` loads the criteria from `rubric.json`. Tests: `tests/test_bench.py`.

## Core fixes: intake flags, the objective slide, stated limits, sketches, cost (roadmap items 1, 3, 12)

Offline and model-free; tests in `tests/test_core.py` and `tests/test_intake.py`.

- **One untraced token never costs a field.** `intake.apply_a0` keeps a field whose name or legal line no input says (it still drops a field whose *figure* is in none of the inputs: an invented number must not reach a slide). The token is listed in `kept_with_flag` (in the report and on the brief field's record) and a question card `q_token_<field>` names it ('Keep it' / 'Remove it'), after the type question and inside the five-question cap; 'Remove it' takes the sentence, item or entry holding the token out. A legal line is now a form (`Fernley Drinks Limited`, `Ltd`, `plc`, `GDPR`, `the Companies Act`, `the Central Bank`), not the ordinary words 'limited', 'act', 'authority' or 'commission'.
- **The notes say what the brief says.** A `brief:<field>` ref in the speaker notes shows the field's first 140 characters and the refs it rests on; stage prompts carry each finding's `so_what` beside its statement.
- **Objective slide** (`objective`, 50 words, section Objective): slide 2 of an agency pitch and a credentials deck, after the response map in a tender. Built only from the requirements of kind objective, `brief.objectives` and the person's answer to the question addressed to `brief.objectives`; whole items until the budget; no slide when the inputs hold no objective. `brief_restated` stays in the appendix (also for tender and credentials). `objective_quant` (warn, agency decks) wants a number and a from/to, versus or by-date in the first three presented slides. The slide has no layout of its own yet: it falls back to the flow.
- **Stated limits, every profile** (`length.respect_stated_limit`): `assemble.stated_limit` reads the buyer's rules and criteria, the brief's mandatories, the prompt, the answers and the documents ('no more than 14 slides', '20 slides', 'slide limit', a page limit beside a limit word, '10 minutes' to present = 5 slides at `spec.MINUTES_PER_SLIDE`). The tightest wins, and an explicit count may be looser than the profile's; minutes only ever tighten. In the pitch format the presented story is cut to the limit by moving the least needed slides behind the Appendix divider in `spec.TRIM_ORDER` (process, guardrails, timeline, innovation, extra charts and executions, channel roles, ..., then credentials, audience, measurement). Nothing is reworded; the response map, the team, the money, the insight, the idea, the real question and routes the client asked for are never moved, and a story still over its limit is reported by `pitch_length`. A deck with no stated limit and no sketch is built exactly as before (no `meta.length` for the legacy types).
- **Sketch tier.** A deck built from a prompt alone, or a prompt and documents holding under `spec.SKETCH_DOC_CHARS` characters, presents at most `spec.SKETCH_MAX_SLIDES` (10), carries the fixed label `spec.SKETCH_LABEL` as a small block on the cover and records `meta.sketch`. `meta.length.source` says why.
- **Cost.** Each live stage records `usd`: a real figure when the transport gives one, else an estimate from tokens at `spec.PRICE_PER_MTOK` (Opus 5.5 4/20, Sonnet 5.5 2/10 dollars per million in/out; cache reads at 0.05x and writes at 1.25x the input price; a model not in the table is priced at the dearest listed price, never 0), marked `usd_estimated`. `run_deck` prices recorded stages that hold tokens but no dollars the same way, so `report.json` `usd_total` is not 0 and `usd_basis` says it is an estimate.
- **Repair call.** A reply that is not usable JSON gets one extra call (`stages.REPAIR_SYSTEM`) shown the bad text and asked for valid JSON only; its tokens are in the stage's usage and `repaired: true` is recorded. A failed repair raises as before. Reading the reply through `parse` turns provider JSON mode off for stage calls (it only matters to the non-Anthropic links, which stage calls do not use).
- **Dangling `brief:` refs** are warnings, not errors, when the run has no brief.
- **Smoke fixes.** A sentence is not shown twice on a slide (a text, statement, quote, callout or small block equal to the title or an earlier block is dropped; its refs stay as a claim). The credentials 'questions for the client' slide is in the presented spine in both formats (guarded by a test). The stage h line in `report.json` now counts the slides checked, not only the flagged ones.

## Thinking: the insight, the one idea and the chain (roadmap items 2 and 8)

Offline and model-free in tests (stubbed `_call`, invented Lumen Water fixtures in `tests/fixtures/thinking/`); tests in `tests/test_thinking.py`. Plan: `docs/deck-maker/winning-pitch/DECK-CRAFT-PLAN.md` 3.1-3.5.

- **Stage b writes three insight candidates** (`insight_candidates[{id, observation, refs, tension, implication, not_in_brief, from, swap_test, confidence}]`: one from behaviour, one from feeling, one from the category) and `insight{chosen_candidate_id, why, title, evidence[{text, refs}]}`. A recorded stage b with no candidates (`assemble.valid_candidates` finds none) builds the old quote-and-bullets slide, byte for byte.
- **The insight judge** (`stages.insight_judge`, `prompts/insight_judge.md`, Sonnet, low effort, never the writer's model). It reads the diagnosis and the candidates blind (ids renamed `j1..`, no choice, no swap-test text) and answers four yes/no tests with a quoted reason (`generic` must be no; `human_tension`, `specific`, `follows` must be yes) plus a paraphrase and an order. `assemble.judge_verdicts` computes pass or fail in code (a paraphrase with a number fails the candidate; a recorded `pass` is ignored). Output file: `insight_judge.json` in the stage directory. With no recorded file and no `--live` the step is skipped quietly (`report.json` stages: `insight_judge: skipped: no recorded output`) and the writer's choice stands. Live: the judge runs once; if every candidate fails and stage b was live this run, stage b re-runs once with the judge's reasons (`<insight_judge_reasons>`), is judged again and the retry is logged in `b_storyline.json` as `insight_retry`. If every candidate still fails, the slide is `needs_human` and its notes carry the judge's reasons. A non-Claude judge hook is not wired here (ADR 0006).
- **The chosen insight** is the judge's first-ranked passing candidate (it may overrule the writer), else the writer's choice. **The slide** is a `statement` block of three lines (people..., but..., so...) with the candidate's refs, a fixed label (`spec.INSIGHT_LABEL`, or `INSIGHT_LABEL_UNSOURCED` when it cites nothing) and the evidence as supporting `small` lines with refs. No quote block, so no 'Illustrative line, not a verbatim.' label.
- **For Gate 1** the engine writes `deck.meta.insight` (`chosen`, `writer_choice`, `chosen_by`, `why`, `judged`, `judge_pass`, `needs_human`) and `deck.meta.insight_candidates` (each candidate with `chosen` and the judge's `judge{pass, failed, reason, paraphrase}`). These are the gate payload for the storyline gate; the app does not read them yet.
- **Stage d writes a `chain`** (`insight_phrase`, `strategy_phrase`, `idea_phrase`, `proof_phrase`, `because{insight_to_idea, idea_to_proof}`) of quoted phrases; it is kept in `deck.meta.chain` and its prompt now asks for one idea of 60 words or fewer.
- **New checks (all warnings, in `validate.py`, named in `spec.CHECKS` so a profile may make them strict).** `insight_shape`: for a deck built from candidates, the truth is three sentences, the second with a tension word, the third starting 'so' or 'which means', no number in them, refs on the truth, and one evidence line citing an input. `idea_single`: one presented idea slide unless `routes_asked` is above 1, the statement within 60 words, no more than one channel word from `spec.FRAMES`. `chain_links`: for a deck with a chain, the insight phrase is on the insight slide, the strategy phrase on the proposition slide, the idea phrase on the idea slide, and the proof phrase on the idea slide and on a measurement or execution slide.
- **Relay test** (`validate.relay_test`, `report.json` `relay_test`): RECORD ONLY, no model, never blocks. It keeps the presented titles, the insight and idea lines and a lexical overlap of the idea's content words with the insight's text. A judge reading only the titles and the idea slide is not run.
- **`evaluate.py`** rows add `thinking`: insight (shape pass or warn, who chose, the judge's verdict), idea (single or warn) and chain (links given and found), all code-derived, and the comparison page shows them.

## Thinking 2: headline narrowing and the red team (roadmap items 4 and 6)

Offline in tests (`tests/test_redteam.py`: stubbed `_call`, invented Lumen Water fixtures, no live run). Both are skipped quietly when there is no recorded output and the run is not `--live`, so every existing stage directory rebuilds as before.

- **Headline narrowing (stage e).** `stages.copy` also sends a `<narrow>` block for every presented slide of a judged type (`stages.JUDGED`) whose fit verdict is `not` or `partly`: headline, the judge's reason, what the slide shows, its evidence lines. The model returns `narrowed: [{slide, headline, reason}]` in `e_copy.json`. `assemble.apply_narrowing` applies a rewrite only if it adds no number the original headline lacks (the `numbers_trace` guard), is not more than 3 words longer, and differs; otherwise the original stays. Each outcome, applied or rejected with why, is in `deck.meta.narrowing`. The slide's fit verdict is re-keyed to the new title as `narrowed` (it was not judged again): `claim_fit` then warns "narrowed, run the fit judge again" instead of erroring. If `fit.json` already holds a verdict under the new title (a re-run judge), that verdict wins. A recorded `e_copy.json` with no `narrowed` changes nothing. An existing `e_copy.json` is not re-run to add narrowing.
- **The red team (`stages.red_team`, `prompts/red_team.md`, Sonnet, medium effort).** One call after stage e on the finished deck: at most `spec.RED_TEAM_MAX` (6) objections as a skeptical buyer or investor, each of a kind in `spec.RED_TEAM_KINDS`, tied to a slide and one change (`wording`, `order`, `placeholder`, `ask`). `run_deck._red_team` reads `red_team.json` (or, with `--live`, makes the call and records it), `assemble.apply_red_team` stores the objections in `deck.meta.red_team` (for Gate 1 and Gate 3 to show) and applies at most one change per objection, by code, only for a `wording` change to a headline (judged slide type, not a placeholder, human-written or quote slide, no number added, not longer) or an `order` move of a presented slide (never the cover or the objective). Everything else is "left for the person". Each objection becomes a decision in `report.json` `decisions`; the `red_team` stage row carries a cost note.
- **Not done:** no non-Claude judge hook; the red team reads the finished deck once (a separate storyline-only pass before Gate 1 is not wired, the same objections are shown at both gates); no live run.

## Per-type polish: tender answers, agency risks and competition, investor shape (roadmap items 9, 10, 11)

Offline in tests (`tests/test_polish.py`: stubbed `_call`, recorded JSON in `tests/fixtures/polish/`, every client invented, no live run). A new model stage is skipped quietly when its recorded output is absent and the run is not `--live`, so every existing stage directory rebuilds as before.

- **Item 9, tender: one written answer per scored criterion.** For a deck type whose spine holds `criterion_answer` (the tender response), `run_deck._criterion_answers` reads `d_<criterion>.json` for each scored criterion of stage a (the file stem is the criterion in lower-case words joined by `_`, at most 40 characters). With none recorded and no `--live` that criterion is `skipped: no recorded output`; live, `stages.criterion_answer` makes one call per criterion (`prompts/tender_answer.md`, model `d_criterion`, Opus, medium) and records the file. The word budget (`assemble.criterion_budgets`) is the weight's share of `spec.ANSWER_WORDS_TOTAL` (600, a Napkin default), at least `ANSWER_WORDS_MIN` (40), capped by the buyer's own page limit (`WORDS_PER_PAGE` 450 a page) or word limit; the heaviest criterion gets the most. The budget is read from the scoring list stage a recorded (the same weights `meta.weights` holds), because the stage runs before the deck is built. The answers become `criterion_answer` slides (`assemble._criterion_slides`) placed after the objective in the buyer's order; each records `criterion` and `budget`, and `validate`'s word budget uses the slide's own. Whole points only: a point that does not fit stays in the notes, never cut. An answer with no points (nothing in the inputs, for example no team document) is a labelled placeholder whose text is the model's `needs` line. The person's documents may fill team, credentials and fee points when cited (ADR 0023, 0028). In a pitch, the slides whose types answer an answered criterion (`_criteria_rank`) go behind the Appendix divider, so the answer is the criterion's presented slide (`spec.ANSWER_KEEPS` never move). `report.json` has a `d_criteria` stage row (per-criterion source and budget, calls and cost summed).
- **`weight_share` (validate.py, a warning, in `spec.CHECKS`).** For each scored criterion that states a weight, its share of the weight against its share of the presented words of the slides that answer criteria (`weight_share_rows`; a slide answering several criteria splits its words). A criterion with a quarter of the weight or more (`spec.HEAVY_WEIGHT_SHARE`) whose words share is under half its weight share (`WEIGHT_SHARE_FLOOR`) is warned, and the message names the lowest ratio. `weight_share_report` (rows, `min_ratio`, `min_criterion`) is written to `report.json` as `weight_share`. The response map (scoring slide) gains a 'Share of our words' column beside the weight.
- **Item 10, agency: `risks`, `competition`, `measurement_plan`.** Stage d (`prompts/d_idea.md`) may write `risks[{risk, mitigation, refs, basis}]`, `competition{title, alternatives[{name, why_chosen, how_we_win, refs}], plan}` and `measurement_plan[{kpi, baseline, target, lag, confounders, refs, basis}]`. The assembler builds: a risks slide (cards, at most four, whole risks within 90 words) after the timeline and before the investment, presented and never last; a competition slide after the proposition (only alternatives that cite an input; a row without a ref is dropped, the plan line follows if it fits 80 words); a measurement plan table right after the measurement slide (110 words; a baseline the inputs do not give reads 'None in the brief: set before launch'). Risks and competition with nothing recorded are labelled placeholders (`needs_human`) that ask the person; the code writes no risk or rival. No plan recorded, no measurement plan slide. `risks` and `competition` already existed for investor decks (budgets 90 and 80); `measurement_plan` (110) is new. They go last in `spec.TRIM_ORDER` (competition, measurement_plan, measurement, risks) when a stated limit forces a trim; that also applies to an investor deck held to a limit. This intentionally changes the agency_pitch output: the Lumen Water golden deck gained the competition and risks placeholder slides (16 presented, was 14) and the goldens were regenerated; the validation findings are the same set.
- **Item 11, investor.** `prompts/i_investor.md` and `profiles/investor_seed.yaml` (`prompt_guidance` for stage i and the fit judge): `why_now` required (cited, or say the inputs state none and ask), slide 2 is an `objective` (the round and the milestones the money buys), `what_we_know` (new type, 70 words) right after traction, the scariest number disclosed before the eighth slide. The spine lists the types in that order; stage i's story still decides the build order, so the recorded investor golden (no such sections) is byte-identical. No code checks the scariest number: it is prompt guidance only.
- **Layouts (`render_pptx.py`).** `objective_panel`: a dark panel with the target as a big figure and the baseline and date pulled from the objective's own sentence (`_objective_facts`; fixed captions THE TARGET, BASELINE, BY WHEN), the slide's blocks as cards on the right; an objective with no figure is `cards`. `risk_cards`: a card per (risk, mitigation). `comparison_grid`: a dark cell per alternative beside why it is picked and how we win. The measurement plan is the existing `native_table`. Each falls back to the earlier flow on `NoFit`. The pulled figure repeats a token of the sentence (the sentence is still shown whole, so no word is lost).
- **Not done:** no live run; the `criterion_answer` slides are added beside the per-concept slides (which move behind the divider in a pitch) rather than replacing their builders; a tender with no stage a scoring runs no criterion step; the app's `schema.json` and the `docs/contracts` copy are not updated for the new slide types.

## Supply cards, human-only fills and the confirm list

The engine never invents what only the person knows (a team, past cases, a fee split, options, a decision date), but it
does read what the person supplies. `spec.HUMAN_ONLY_TYPES` means never invented, not never filled (ADR 0023, 0028).

- **Supply cards.** `intake.supply_questions(inp, kind, profile)` returns question cards (the 8.3 shape, `kind: 'supply'`,
  `fills: <slide type>`, free text, skippable) computed in code from the gap report and the deck type's spine: `q_supply_team`,
  `q_supply_credentials`, `q_supply_budget` (only when the brief gives no budget), `q_supply_options`, `q_supply_decision_date`.
  A section the person's own documents already state is not asked again; an investor deck has none. `intake.add_supply_questions`
  puts them after the type question and the stage's own, inside the five-question cap (it keeps room for the first two, and never
  drops the objectives question). `run_deck` writes them to `report.json` as `supply_questions` and into the a0 questions.
- **Answers.** The app writes the person's answer at `intake.answers.<qid>`. `--answers FILE` takes the flat `{qid: answer}` it
  always did, or `{"answers": {...}, "verified": {...}}`.
- **Fills.** `assemble._fill_human_only` fills a team, credentials, investment or next-step slide from the person's answer (cited
  `answer:<qid>`, one item per line, whole and in order), else from their attached document (`intake.doc_supply`: a Team, Case
  studies, Fees section whose lines read as the agency's own, or a sentence stating a decision date; cited `doc:KEY#pN`, or
  `doc:KEY#<heading>` when the document has no page markers). A line that asks for something ("Provide CVs of key personnel") is
  never read as the agency's own. A filled slide is `from_source` and carries `supplied: {basis: 'supplied by <person>' or 'document', by, refs}`;
  the DRAFT count and the "to supply" count fall. A slide nothing supplies stays a labelled placeholder, `needs_human`.
  With no answers and no document section the build is unchanged (the goldens prove it). In a pitch, the team and credentials
  slides are one merged slide: it is `from_source` only when both are supplied.
- **Confirm list.** `intake.confirm_list(deck, inp)` lists every proposal, every figure whose only source is the person's own
  statement (`prompt:`, `answer:`) or a low-confidence pin, and every slide still needing a person, each with a stable `ref`.
  `run_deck` stamps it as `deck.json` `meta.confirm` and `meta.confirm_summary`, and `report.json` `confirm`. A verify decision is
  `intake.verified.<ref> = {by, at}` (read from the `verified` key of `--answers`); `intake.confirm_summary(deck)` counts
  `verified`, `supplied` and `sourced` (verified plus supplied: nothing else counts). The renderers' "DRAFT · N slides need a
  person" wording is unchanged; they can call `confirm_summary` for the verified count.

## The server (`deck/server.py`)

`run_deck` behind a small HTTP port, for the Deck Maker app's `build_deck` task (`features/deck-maker-server.clan`). It runs one
segment at a time and stops at each gate: **storyline** (after stage b), **territories** (after c), **idea** (after d); an investor
deck has the storyline only (after i). Review is the screen after the last gate, not a gate. `deck/run_state.py` turns the stage files
into the `run` object the screens read (rows, items, agent, gate payloads, checks, cost) and, once built, the deck, validation,
evidence, report and exports (names and sizes).

```bash
cd engine
NAPKIN_DECK_REPLAY=deck/tests/fixtures/fernley/stages python3 -m deck.server     # free: replays a recording, no model call
```

| Route | |
|---|---|
| `GET /status` | what is on: `max_runs`, the documents `building` and those `waiting` for a slot |
| `POST /run` | `{doc, inputs: {prompt: {text, client, project, agency}, kind, format}, approvals: {storyline, territories: {picked}, idea}, mode, render}`: the next segment of this document's run |
| `GET /run/<doc>` | the run so far: `state` (building, gate, done, failed), `run`, notices, and once built the `payload` |
| `GET /file/<doc>/<name>` | `deck.html`, `deck.pptx`, `deck.pdf` or `report.json`, once written |

| Env | |
|---|---|
| `NAPKIN_DECK_PORT` | default 8793 (8787 is the agent-server, 8788 the live relay, 8795 the middleware) |
| `NAPKIN_DECK_DATA` | where the per-document, per-inputs folders go (default `./deck-runs`); they are a cache: a changed prompt starts again |
| `NAPKIN_DECK_REPLAY` | a folder of recorded stage files: mode `replay` copies them in stage by stage, free |
| `NAPKIN_DECK_LIVE` | `1` allows mode `live`: paid model calls (about 0.50 to 0.95 USD a deck, at the 17 Nov 2026 price table). Off by default |
| `NAPKIN_DECK_MAX_USD` | the most one live run may spend (default 2.00); the run stops at the cap with its message and what it wrote stays |
| `NAPKIN_DECK_MAX_RUNS` | how many documents build at once (default 3); a run past it waits for a slot, says so, and starts by itself |

A gate goes on only when the request carries the person's approval of it **and** its stage output already existed when the request
arrived, so an approval of an earlier run never skips a gate of a new one. Only `approve` goes on; `edit` and `retry` are refused
with `not_supported` until the engine can act on them. One segment per document at a time: a second `POST /run` for the same document is a 409 `job_state`. Up to
`NAPKIN_DECK_MAX_RUNS` documents build at once; past that a run is accepted, waits for a slot (its row says "Waiting for another deck to
finish · starts automatically") and starts by itself. Each live run keeps its own cost cap, and each run's printed lines stay its own. A failing engine
is a `failed` state with its message, never a success; a missing cache with no recording and no live is a 409, never invented output.
The last segment builds the PowerPoint, the web deck and the PDF and needs LibreOffice (`soffice`) and poppler (`pdftoppm`):
without them it is refused before it starts, and `render: false` stops at the deck instead (`--until deck`).

Not yet: the document's brief and research as inputs (the server takes the prompt), the person's intake answers (`--answers`), attached
documents (`--doc`), `edit` and `retry`, `ask_change`, and a run that survives a restart of the server (a restarted server answers
404 for a run it did not start; posting the same request again resumes from the cache).


## Pictures that already exist (deck-frames-in)

`from_territory` carries a Territory run into a stages folder; `run_deck --pictures` draws the frames on the creative slides:
each territory's four frames in a strip, the cover with the chosen territory's first frame, the idea with its last (the payoff), all
labelled Illustrative until the deck's approver approves them. A flagged frame is drawn in a review with a red outline and the word
Flagged, and never in a client render; a client render draws only pictures approved for their own asset, and only those are copied or
derived into its folder. One carve in `Renderer.slide` narrows the layout's area to leave the picture's box (no `_lay_*` function
changed); if the narrowed layout does not fit, the slide is drawn without the picture and an `image_missing` finding says so.
Contract: `docs/contracts/deck-visuals.md` section 4.5. Pillow (HPND licence) is a python-pptx dependency already; `images.py`
imports it directly. Offline test count: 806 (`deck/tests` and `territory/tests`).


## The layout library and the plan (deck-layout-library)

`engine/deck/layouts/*.yaml` holds 36 layouts as data; `layouts.py` loads them (`load`), picks by priority and `when` (`pick`: `render_pptx.choose_layout`
is a call into it), binds blocks to named slots (`bind`), derives each text slot's `max_chars` (`capacity`, `python3 -m deck.layouts --write-capacity`)
and plans a whole deck (`plan`, see `docs/contracts/deck-visuals.md` 5.1). `run_deck` runs the plan after stage e, the red team and the pictures, before
validate, so `--until deck` already carries `slide.layout` and `slide.slots`.

    --density lean|standard|detailed   default: the engine resolves it by format (a presented pitch lean, a leave-behind detailed) and stamps
                                       meta.preferences.density with its source; fixtures and goldens pass --density detailed
    --layout SLIDE=ID                  a person's swap (repeatable); look.layouts in a Deck document does the same
    --no-layout-plan                   the renderers choose as before the library (rollback)
    --no-notes                         a pptx without speaker notes (the moved points go with them)

The look: the cover title steps 64, 60, 54 pt across the content width; a title has one stamped size and one fixed box per layout; body, small and
lead lines run to about 48 characters (`spec.LOOK_V2` holds the switch for the cover, the lines, the titles and the picture and close layouts; the
library, the plan and the overlay need none); fill upscaling stops at 1.2 and cards do not stretch under lean and standard (the role rows still fill);
a slide that does not fit switches layout before its type drops to the caption floor; the idea and cover pictures are a large panel
(`cover_image`, `image_text`: 5.0 and 5.4 in wide, inside the margins). Goldens: `golden_deck.json` stays at assemble level (`layouts.strip_plan`),
`golden_plan.json` holds the plan; `tests/fixtures/render_parity.json` was re-recorded once, at the look commit.

Calibration (`deck/tests/test_layout_wrap_calibration.py`, local only): `Renderer.wrap` counts 2 to 3 lines more than LibreOffice on frames of 8 to 12 lines
(a real line holds about 15 to 25 % more characters than the estimate), so a fit never overflows for want of room the estimate did not see.

## Pictures for empty slots (deck-image-gen)

    python3 -m deck.run_deck ... --images plan                       # the subject card (stage g), then the picture card; no network
    python3 -m deck.run_deck ... --images subjects --yes-cost c_xxxxxxxx   # yes to the subject card: one Claude call, ~$0.05
    python3 -m deck.run_deck ... --images live --yes-cost c_yyyyyyyy       # yes to the picture card: exactly its jobs, flash drafts
    python3 -m deck.run_deck ... --images live --hero s01.picture --yes-cost c_zzzzzzzz   # a final (pro) picture of an approved draft

`--marks FILE` (the parts marked Confidential, `[]` when none; they no longer hold a picture or a shorten request: owner, 26 Nov 2026), `--review FILE --approver
human:<id>` (decisions per asset), `--images-reviewed --by human:<id>` (a sensitive brief), `--retry-unknown`, `--remake-style`, `--images-only`,
`--images-cache DIR`, `--cap-usd N` (a lower cap; 2.50 is the most). The ledger id comes from the deck's content (the document id, or the brief and title), so a copied folder shares one cap; `--ledger FILE` and `--deck-id ID` need `--dev` and print a warning. The key is `RUNWAYML_API_SECRET` in the
environment only. Code: `deck/imagegen.py` (plan, cards, ledger use, records), `visuals/{runway,jobs,lint,guard,safety}.py`. Tests never call
Runway or a model: `deck/tests/test_images_gen.py`, `visuals/tests/`.

**The picture guard fails closed.** Every made picture is looked at for readable text, logos or brands and the banned imagery (`imagegen.guard_fn`,
`visuals/guard.py`). `NAPKIN_DECK_GUARD`: `auto` (unset) asks the local Ollama model, and when it is not reachable Claude Haiku looks instead
(`visuals.guard.ClaudeGuard`, `claude-haiku-5-5`, through brief_llm's client: Claude in Bedrock with the task role in the cloud; about $0.001 a
picture; `NAPKIN_GUARD_MODEL` names another model); `local` asks Ollama only; `claude` asks Claude only. A picture no checker could look at
(unreachable, an error, a refusal) is `flagged` with `checked: false` and the reason, so it waits for a person and never reaches a client file
unapproved. The asset's `guard.by` says who looked (`ollama:<model>`, `claude:<model>`, `not checked`). Tests: `deck/tests/test_picture_guard_claude.py`
(a fake Bedrock client; the suite's conftest makes the Claude check unavailable unless a test sets its own fake).

## The repair loop (`deck/repair.py`, `deck/ledger.py`, `deck/policy/repair.yaml`; feature deck-repair-loop)

After the build and its QA, `run_deck` turns the findings into issues (`issues.py`) and runs at most two repair rounds (`repair.run`). Each round picks one action per
unpinned slide from `repair.ACTION_MAP` (one row per check, rungs tried across rounds: shrink, switch layout, shorten, move to the notes, scrim, crop, drop the picture),
hands the fixes to `layouts.plan`, renders, runs QA and the checklist, and keeps the round only when it is not worse (K1 to K5, `repair.gate`). The token ledger
(`ledger.py`) is read back from the round's `.pptx` and compared with the base deck's, so a changed number, unit, name, month, year, negation or hedge rejects the round.
Free geometry rungs run by default; `--text-mode condense` also lets the loop move whole points to the speaker notes and shorten wording with the slide's own words (one
batched stage e call per round, only with `--live` or a recording, capped by `policy.max_usd` and `NAPKIN_DECK_MAX_USD`; on `--audience client` only with `--approve-shorten ID`, an approval id bound to the hash of the shortenable words, so any change voids it).
`--no-repair` turns it off, `--no-qa` skips it (it reads the QA), `--until` never starts it, `--review FILE` pins slides, `--repair-policy FILE` overrides the policy.
Outputs: `issues.json`, `repair.json`, `repair_record.json` (replayed without measuring when its base and policy hashes match), `out/repair/round-<n>/`, and a `repair`
key in `report.json` only when a round ran or a rung was skipped. Tests: `deck/tests/test_repair.py` (no model, no LibreOffice: QA is a stand-in seam).

Shortening is delete-only by default (`shorten.word_rule`): the new text is an ordered subsequence of the same field's words and only the allow-listed filler words (`assemble.DELETABLE`: the, an, very, really, ...) go; never a word after a negation or before few or little. `reuse` is a switch and is refused on client decks. `repair.json` rounds carry `shortened` with the deleted words marked for the approver.


## Final review fixes (2026-11-18)

- **Cover.** On a review render the cover's unresolved lines (the `Proposed (not given by the client)` placeholder, `[presenter and date]`, `A response from [Agency]`) move to the speaker notes under `Moved from the slide`, verbatim. `A response from <agency>` stays while the agency is known. A client render keeps them on the slide, where `internal_leak` refuses the build.
- **Client builds.** A client render never prints a check id. A client build with a failing check is withheld: no `deck.pptx`, `deck.html`, PDF or PNG is written (an older one in `--out` is removed) and `report.json` carries `withheld {reason, errors, checks, slides}`. A review render keeps its marks.
- **Numbers.** `numfmt.py` writes money as people write it at render time: `1500000 euro` as `\u20ac1.5m`, `EUR 1500000` as `EUR 1,500,000`. The stored words and `words_sha` do not change; the form is lossless.
- **Sparse slides.** A slide whose content fills under about 40% of the body is centred vertically (type growth keeps the 1.2 cap for lean and standard). A one-row table and a one-step timeline are drawn as a `big_statement`, every word kept.
- **Execution pictures.** The picture takes the right half of the slide at full content height (a tall picture keeps its shape, centred in the half); the copy frame and the notes card stack on the left. Still labelled Illustrative until approved.
- **LibreOffice.** Every conversion runs in its own profile (`run_deck.to_pdf`), so two renders at once no longer lose a PDF.

## Show the work (2026-11-20, `DECK_SHOW_WORK`, `deck/show_work.py`)

Round 3's blind judging found the work at slides 11-13 of 19-20 presented slides (path B), and trimmed away inside a sketch's ten (path A).
On by default (`=0` builds as before; the suite sets it to 0). The agency pitch and the creative work session present in agency order:
cover, what the brief doesn't tell us (three questions; the rest in its notes and the appendix list), objective, insight, the
proposition, one routes slide ("Three routes, one recommendation": each route's one-line sketch, the chosen one marked, the ranking's
reasons in the notes), the idea, the hero execution straight after it and one or two more, the ask. A work session also presents every
route and the client's questions. The idea and at least two executions are a keep set no length cut moves; a shorter story fills with the
third execution, then the real question, the audience and the first chart. Competition, audience detail, measurement, risks, team and
investment are backup. Other types (a tender's buyer order, a credentials deck) keep their spine, and their trim never moves the keep set
and cuts setup slides first. The channel-table and investment merges are skipped so the hero and the ask keep their own slides.

Stage b writes `proposition.line`, the single-minded proposition (written last, from the objective and the insight, never the brief's key
message read back), and the proposition slide takes it as its title. With none, the slide shows the brief's or stage b's own words
verbatim and validate's `proposition_line` is an error; no fallback label reaches a slide. `proposition_copied` warns when the line is the
brief's key message, and `work_in_first_ten` is an error when the idea and two executions are not all in the first ten.

Tests: `tests/test_show_work.py` (invented fixtures only).

### The concept pack (`deck/concept_pack.py`, with `DECK_SHOW_WORK`)

Stage d also writes `concept`: the platform (name, how it lasts), the key visual (the one picture that is the idea), a manifesto of 120 to
180 words, a timed 30-second script (scenes with time, picture, voice-over, super, sound) and the stretch test (years 1-3, channels, where it
breaks). `run_deck` writes `concept_pack.json` and `concept_pack.md` beside the deck: platform, line, idea, key visual (and its picture when
one is drawn), manifesto, script, the 3-6 executions, the stretch test and the territories considered. A part stage d did not write is listed
under `missing` ("To finish"), never filled. "The concept on a page" (slide type `concept`) is presented when it fits the length, else it is
the first slide of the appendix. Tests: `tests/test_concept_pack.py`.

### The picture plan (`DECK_PICTURE_PLAN`, `deck/scene.py`, `visuals/fit.py`)

On by default (`=0` builds as before; the suite sets it to 0). 3 to 7 pictures a deck (5 before 10 Dec 2026): the cover, the idea, the hero
execution, and the audience and the insight when presented (the insight's card is written from its own tension and line; a type whose
recipe makes no pictures past the cover never wants one there). Only presented slides take a picture, never a held-back alternative. `run_deck` writes one scene brief per deck (`deck.meta.scene`: the market and its code-owned cue pack, the setting
locked from the channels and deliverables, the category, the audience, the key visual, the nearest wrong places) and the per-brief names
(`deck.meta.scene_names`). Stage g gets the brief with each slot's role and returns scene cards as fields (`prompts/g_scene_cards.md`); code
assembles the subject literal first. The scene lint (`visuals/lint.lint_scene`) keeps hard rules only (owner, 26 Nov 2026, #374): the
shape (printable ASCII, no quotation mark, no capital in mid-sentence, no style of someone), brands, the brief's names in any case
(`lint.names_used`, a common word the brief uses as a name included) and banned imagery. A number or a figure (a digit or a number in
words, a small count included) passes only when the deck's inputs state it (`imagegen.sourced_numbers`, the figure check's
`validate.number_corpus`; owner, 29 Nov 2026), and develop's `lint_text` applies the same rule. There is no approved-word list and no Confidential deny-list in it: client
material reaches the picture tools as it reaches Bedrock (#369). A refused card is re-asked once with its
reason, then the slot has no picture (never a template). After generation the fit check (local Ollama, else Haiku; never Gemini; only the
picture and its card are sent) asks whether the picture shows the idea in its setting: one retry with a correction line, else dropped. Labels
are Illustrative or Mock-up only, never Flagged, and a flagged picture is not drawn. Tests: `tests/test_picture_plan.py` (fakes only).

### Execution mock-ups in situ (`DECK_MOCKUPS`, `deck/mockup.py`)

On by default (`=0` builds as before; the suite sets it to 0). Round 4's blind judging said the work was "shown almost entirely as text".
Each presented execution (16:9, the deck's `mockups` graphics part on) is drawn as the work where it runs, picked by its channel words
(`mockup.kind_of`): a poster in a shelter on a street (or on a plain wall), a roadside billboard, a phone with a social post, a shelf of
blank packs with a wobbler and a shelf strip, a radio script card with a waveform, three or four storyboard frames ending on an end card,
or a printed page. The headline (the first copy line) and the line (the last) are typeset inside the ad on their own band, never on the
picture; the brand is the client label, or "Your brand" when the label is a job id. An execution Production's finals fill keeps
develop's framed layout (OOH sizes, the storyboard strip; `mockup.from_production`); otherwise the picture is the generated picture from the execution's scene card (stage g now has a slot per presented execution, the first two,
seven pictures a deck at most; `stages.MOCKUP_RULE` tells it the card is the ad's picture), else a typographic ad. Copy that does not fit
the ad moves to the left column, never cut. One scene (`mockup.scene`, inches) is painted from native shapes by `render_pptx`
(`_lay_mockup`) and as one inline SVG by `render_web` in the pptx's own box; the pdf is the pptx's. The label is "Mock-up". The fit check
asks an execution's picture whether it is the scene alone (`shows_an_ad`). `report.json` `graphics.mockups` lists what was drawn.

The territory tool's runs reach a deck through Shrey's Territories tool and its spin-off (`territories-spinoff-out-deck`), not through a
`run_deck` flag: #263's `--territory-run` hand-off was not ported (superseded).

## Pitch-ready and evidence (2026-11-20, `DECK_PITCH_READY`, `deck/pitch_ready.py`)

Blind judging of decks built from three real client briefs scored evidence 3-5/10 and take-to-pitch 3-6/10. On by default (`=0` builds as
before; the suite sets it to 0). After stage e and the red team, before the pictures and the layout plan, `pitch_ready.apply`:

- **Evidence**: `--evidence evidence.json` (the research agent's evidence track, `engine/agent-server/research.py evidence`) is read as
  facts `f_ev<n>` (origin `evidence`, with market, year, units and a source URL in `src_ev<n>`); it does not make a prompt-only run a
  research tier. The presented insight, audience and proposition slides each get one or two sourced figures, picked by what they support
  and local first, as a line with a short source tag (`source, year, market`); the layout plan never moves them to the notes. "(to confirm)"
  comes off a figure a cited source (or the evidence) verifies and stays on anything unverified; an uncited market claim on an argument
  slide reads "Our read: ..." (basis opinion) and a claim that only says what the inputs lack joins "What the brief doesn't tell us", so
  `bare_claim` and the slides agree.
- **Cover**: the client and the project (or the chosen territory's name) from the run, else the brief tool's `meta`, else stage a0's
  `names` (kept only when the inputs state them); the label is the agency (when known) and the month and year, never "Response deck"; no
  placeholder line (the presenter-and-date to-do is in the notes). The cover keeps its picture slot.
- **Draft tag**: a small muted "Draft" in the footer beside the slide number replaces the DRAFT banner; the full list of what needs a
  person is in the cover's notes, in each such slide's notes and on the appendix slide "What still needs a person".
- **Pictures**: with no stage g subject the image plan draws the subject from the chosen territory (the work: its own visual hint; the
  idea: the thought; the cover: the mood), lint-checked like any subject, before the code templates. With no picture yet the work slide
  draws no empty card: the role note is a narrow column and the script takes the room.
- **Codes**: refs (`prompt:43`, `brief:insight`, `req:R4`), ids (`ic_feeling`, `gap_chart`), labels (`T1`, `IC1`, `candidate B`), slide
  and stage ids come off every shown text (the notes keep them); validate's and stage h's `code_leak` is an error for any left.

Tests: `tests/test_pitch_ready.py`, `engine/agent-server/test_research_evidence.py` (invented fixtures only).

### The figure guard (`deck/figures.py`)

Stage b and stage d may write a figure only when the brief, the research or an evidence line states it, with that line's id in refs;
otherwise they say it in words (personas carry no age, income or family size the inputs do not give; no invented spot length, site
count, phase months or target). The guard is the backstop: after pitch-ready and before the pictures and the layout plan it reads the
texts `numbers_trace` reads and judges each number the same way (`validate.number_corpus`, `slide_allowed`, `untraced`). An untraced
figure is taken out and its sentence reworded ("Mary, 68." to "Mary.", "Radio (30 seconds)" to "Radio", "a 30-second spot" to "a spot",
"Months 2 to 8" to "Timing to agree", "Months 1-3" with only 1 stated to "From month 1"); a sentence, line, stat or block left with
nothing is dropped. Each removal is in the slide's speaker notes ("Figure removed: ..."), `meta.figures_removed`, report.json
`figures_removed`, and the needs-a-person list (which names the slide, never the figure). `numbers_trace` stays the final check.
Tests: `tests/test_figures.py`.
