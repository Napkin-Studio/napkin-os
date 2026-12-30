# Contract — Deck Maker run

Status: **draft** · Features: `features/deck-maker-ui.clan`, `features/deck-maker-intake.clan`,
`features/deck-maker-handoff.clan` · Owner: Sai
Readers: the Deck Maker app (`app/templates/deck-maker/`), the future server feature that runs the
engine, and `engine/deck/`. ADRs: 0016, 0023 (input rule), 0028 (open inputs, proposed; amends 0023),
0024, 0025, 0026, 0029 (deck types, proposed).

The app is a view over one `.clan` document. It never calls the engine; it reads `shared/data.yaml`
and writes attributed patches (`clan.patchData`). Whatever runs the engine writes the same fields.
Every shape below is the engine's own, except `run`, `evidence`, `exports`, `intake.answers` and
`research_request`, which hold what the screens need around it. Schema: `app/templates/deck-maker/schema.json`.
Sample: `app/templates/deck-maker/example/data.yaml` (checked against `engine/deck/deck.schema.json` by
`engine/deck/tests/test_deck_maker_fixture.py`).

State fixtures for every screen (`app/templates/deck-maker/example/states/*.yaml`, hand-built on the
Ballymaloe sample, dev and test only, not packed) are checked against the schema by
`app/tests/deckMakerFixtures.test.ts`.

## What a deck is built from

The Deck stands alone. A deck builds from any of: the prompt text, documents the person attached, a
brief, research. At least one must be present; the brief and the research are optional. The app refuses
Build only when there is no prompt text, no document and no upstream (`DeckLogic.canBuild`); the engine
exits with an error on the same condition.

`meta.built_from` on `deck.json` records it (`intake.tier`, optional in `deck.schema.json`, so older decks
stay valid):

```
{ tier: "prompt" | "prompt+documents" | "research" | "brief" | "brief+research",
  documents: [file names], brief: bool, research: bool }
```

The tier is the richest source present: `brief+research`, `brief`, `research`, `prompt+documents`, else
`prompt`. Fields an intake stage filled never make a brief. The app computes the same record for its
"Built from" line (`DeckLogic.builtFrom`) until the engine's own is on the deck.

## Fields

| Field | Written by | Source |
|---|---|---|
| `inputs.prompt` `{client, project, agency, text}` | the app | Start screen. `text` is the open prompt, any length. An empty agency shows as `[Agency]` |
| `inputs.documents[]` `{name, pages?}` | the host | a display list of the files the person attached. The app's Attach button is not wired (it says "needs the host") |
| `inputs.kind` `agency\|investor`, `inputs.format` `pitch\|full` | the app | `run_deck --kind`, `--format` |
| `inputs.library.enabled` | nobody yet | ADR 0027 (proposed). Off |
| `upstream.<source id>` | the host's spin-off | the frozen source document, whole. **Read-only**: the app never writes it |
| `intake` `{gaps, questions}` | the runner | the a0 stage's `gaps` and `questions`, as the runner writes them |
| `intake.answers.<qid>` `{text \| option_id, at, skipped?}` | the app | one patch per answer or skip |
| `research_request` `{status: "asked", at}` | the app | the Strengthen click. Records a request and **launches nothing** |
| `run.stages[]` `{id,name,sub,status}` | the runner | `engine/deck/stages.py` |
| `run.gate` | the runner | the open gate, or `null` |
| `run.approvals.<gate>` `{by, at, decision?, picked?, note?}` | the app | on Approve; `decision` is `approve\|edit\|retry`, `picked` the territory id at gate 2. `approvals.deck` `{by, at, decision}` is the deck approval at Review (see Review and Present) |
| `run.agent` `{key, activity, step_index?, step_total?, to?, slow?}` | the server (a fixture until then) | what the agent circle shows. Optional. `slow` is a flag, never a time |
| `run.stages[].items[]` `{text, status: done\|now\|pending}` | the runner | the content box of a running stage. Optional |
| `run.error` `{stage, message, retryable}` | the runner | with `state: failed`. Optional |
| `run.done` `{summary, slides, appendix, to_supply}` | the runner | with `state: done`. Optional |
| `run.gate.agent`, `run.gate.territories[]` `{id, n, name, thought, why}`, `first_pick`, `picked`, `run.gate.idea` `{line, basis, territory_id, territory_name?, executions[], rests_on[]}` | the runner | gates 2 and 3. Territories, the idea and its executions are proposals. Optional |
| `run.storyline_edit` `{base, beats: [{key, title, words}], by, at}` | the app | the person's storyline at gate 1 (deck-beat-editor), saved as they edit; `null` is the agents' version. `base` is the sha256 of the `b_storyline.json` it was made against (`run.gate.base`); `key` a section key, `null` for a beat the person added; `words` `agents\|yours`. The middleware hands it to the engine beside the approvals; the engine applies it when gate 1 is approved, before stage c, with no model call. Optional |
| `run.gate.editable`, `run.gate.base`, `run.gate.beats[].key\|words\|carries` | the runner | gate 1 from a stage b (not an investor deck's stage i): the beats can be edited; `carries` `[{id, text, to}]` the mandatories a beat cites and where each is still said once it is taken out. Optional |
| `run.storyline_edit.proposition` | the app | deck-gate-edits: the person's single-minded proposition line at gate 1 (absent while it is the agents'). The engine writes it to `b_storyline.proposition.line` (`person_words`, `edited_by: human:<who>`) with the beats; the proposition slide takes it first. Optional |
| `run.territories_edit` `{base, territories: [{id, name, thought, why, own?}], by, at}` | the app | deck-gate-edits: the person's routes at gate 2, saved as they edit; `null` is the agents' version. `base` is the sha256 of `c_territories.json` (`run.gate.base`); every agents' route is listed (none can be taken out); an own route has id `t_own_<n>` and `own: true` and can be picked. Applied when gate 2 is approved, before stage d, with no model call (409 `territories_changed` when stale). Optional |
| `run.idea_edit` `{base, line, idea, by, at}` | the app | deck-gate-edits: the idea line and sentence in the person's words at gate 3; `base` is the sha256 of `d_idea.json`. Applied to `campaign_line` and `idea` when gate 3 is approved, before the final step, with no model call; the brief's stated line never replaces the person's (409 `idea_changed` when stale). Optional |
| `run.decisions[]` `{gate, kind, by, at}`, `run.gate_requests[]` `{gate, kind, at, status, id?, by?, note?, own?}` | the app | every approve, edit, retry or own idea. Without an `id` an ask is recorded like `change_requests` and launches nothing. With an `id` (deck-gate-edits, an engine connected) a `retry` (with its `note`) or an `own` idea at gate 3 (`own: {line, idea}`) is sent to the engine by the next `build_deck` as `requests`; the engine acts on it once, at the gate it holds. Optional |
| `run.human` `{requests: {<id>: {gate, kind, status: done\|refused, message}}}` | the engine | deck-gate-edits: what the engine did with each ask that had an id, said under the gate as Done / Not done. Optional |
| `inputs.stop_at_every_step` `true\|false` | the app | the straight-through switch, sent to the engine as `stop_at_every_step` and passed on unchanged. Absent: not sent, and the engine passes gate 2 (the blind judge's first route) and gate 3 (the idea stage d wrote) by itself. `true`: all three gates wait for the person, as before. Anything but a boolean is a 400 `invalid_input` from `build_deck`, before the engine is asked (the engine's own check says the same) |
| `inputs.exclude_upstream` `[string]` | the app | deck-simple-page: the sources the person unticked under "Using what is already here" on Start. Each entry is an upstream document's id (`data.upstream` key: a brief, a research report, a Territories document, a Production project, a Brand Clan), `research` (the research the deck carries as its own members: facts, findings, sources), or `<Territories id>#<route id>` (one greenlit route). `build_deck` drops each before the engine body is built (the upstream entry and the host's side copy, `brief_upstream`, `territories_upstream`, `production_upstream`, `brand_upstream`; `research` drops `members`; a route leaves `greenlit` and every send's `territory_ids`, and a Territories document with no route left is dropped whole), then sends the list unchanged as `inputs.exclude_upstream` (the engine keys its run on it and drops the same). The page's own summaries (Using, Built from, Start's client and project) skip them too. Absent or empty: everything brought in is used. Optional |
| `inputs.fresh_parts` `[story\|idea\|exec\|plan\|case]` | the app | deck-simple-page: the parts the person switched from Reuse to Write fresh under Change on Start: `story` the storyline, `idea` the idea, `exec` the executions, `plan` plan and measurement, `case` competition, risks and the case. Default (absent) is reuse wherever a source has the part. Sent by `build_deck` as `inputs.fresh_parts`, each once, in this order; anything else is dropped. Part of the run key. "Write the rest fresh" on a stopped build writes all five. Optional |
| `run.auto` `{skipped, approvals, decisions}` | the engine | the gates it passed by itself, copied whole like the other engine keys (`engine/deck/autopick.py` `view`); absent when it passed none. `skipped` is the gate ids passed (`territories`, `idea`); `approvals.<gate>` is shaped like the app's `run.approvals.<gate>` (`by: engine`, `decision: approve`, `at`, `picked`/`line`, `reason`, `said`); `decisions[]` like `run.decisions[]` with the reason. A judge with no clear pick, or a gate the person touched, still stops. A person's pick, edit or ask at a passed gate rebuilds from there. The app never writes it |
| `run.mode` `replay\|live` | the engine | deck-gate-edits: how the engine runs this deck; on a replay the asks that need the model (retry, own idea) are off. Optional |
| `deck.appendix_ids[]`, `deck.slides.<id>.appendix` | the runner, or the app via `put` | the appendix; `appendix_count` stays the fallback. Optional |
| `deck` | the runner | `deck.json` (+ `appendix_count`), with `meta.built_from` |
| `validation` | the runner | `validation.json`: `errors`, `to_supply`, findings by slide |
| `evidence.<ref>` `{kind,text}` | the runner | what each cited ref says, resolved from the inputs |
| `report` | the runner | `report.json`: `seconds`, `tokens`. No cost: costs are for the Napkin team only, never in the product (Sai, 19 Nov 2026); the middleware drops `cost_usd`, `engine_usd_total` and `usd_basis` |
| `exports.web\|pptx\|anim\|pdf` | the runner | `{file, url?, bytes?}`, once written; the older shapes, `true` and the file name as a string, still read as written. Absent means "Not built yet". The app shows the file name (its last path part), never `url` or `bytes`. The animated deck reads the same way; the engine does not build it yet, so it shows Not built yet until a runner writes it |
| `change_requests[]` | the app (earlier versions) | an Ask-for-a-change click: `{slide, change, at, status}`. Nothing ever read it; the app no longer writes it and shows an old one as "Asked for earlier, not made" (package 64) |
| `review.edits[]` | the app | the person's changes on built slides, append-only: `{id, part, op: words\|rewrite\|slide_again\|undo, before?, after?, base_sha?, note?, undoes?, refs?, asked_by?, by, at}`; part `sNN.title`, `sNN.bK`, `sNN.bK.iM` (from 0), `sNN`, `sNN.notes`; base_sha the first 12 hex of the sha256 of the part's value as shown (canonical JSON), empty for a whole slide or notes; the engine applies them in order before the layout plan and stamps the words `person {edit, at}` (`engine/deck/slide_edit.py`; a Make this slide again is `engine/deck/slide_level.py`'s) |
| `review.rewrites[]` | the app | Write it again: `{id, part, before, refs, slide, base_sha, note?, by, at}`; the engine writes the line once with Claude, keeping every figure and its refs, and reports `run.human.rewrites`; a done one becomes a `rewrite` entry of `review.edits` |
| `review.appendix[]` | the app | Move to appendix or Bring back: `{id, slide, title, to: appendix\|story, by, at}`; the latest for a slide wins (`engine/deck/slide_level.py`) |
| `intake.verified.<part id>` | the app | I vouch for it on a line: `{by, at}`; the middleware carries it as `review.vouched` and the numbers checks take that line's figures on the person's word |

On Build the app writes only the person's own inputs (`inputs.prompt`, `kind`, `format`). The Brief and
Research cards are **derived** from `data.upstream` on every render (`DeckLogic.upstreamSummary`): a
brief is a document that holds brief fields, research one that holds findings or a campaign (a research
hoisted into a brief counts too). Their counts (fields filled, mandatories, findings, rejected) are never
stored, so they cannot go stale. The deck's own fields are never seeded from upstream.

## Refs

A figure or claim on a slide traces to a ref. Besides `f_...` (fact), finding, `doc:KEY#pN` and the
brief refs, two kinds exist (`engine/deck/refs.py`):

- `prompt:<n>`: the n-th sentence, 1-based, of `inputs.prompt.text`. The split is deterministic: break at
  every line end, then after each `.`, `!` or `?` followed by white space (`5.2` stays whole), trim, drop
  empty pieces (`prompt_sentences`).
- `answer:<qid>`: the person's answer to a question: their text, or the chosen option's label and value.
  A skipped or unanswered question resolves to nothing.

A ref the run holds no evidence for shows as "not found", never skipped.

## Intake: the a0 stage

Stage **a0** writes `a0_intake.json` to the `--stages` directory like the other recorded stages. It runs
only when there is a brief gap and something else to read (`run_deck._needs_intake`).

```
{ stage: "a0_intake", produced_by,
  fields:    { <brief field id>: { value, kind: prompt|document|research|proposal, refs: [...] } },
  abstained: [<brief field ids nothing supports>],
  gaps:      { brief_fields: [{field, why}], slide_types: [{type, why}] },
  questions: [{ id: "q_...", text, options: [{id, label, value}], allow_text, address: "brief.<field>" }] }
```

`intake.validate_a0` checks it. At most 5 questions, each skippable. The **gap report is computed in code**
(`intake.gap_report`, never by the model): a brief field is a gap when empty or filled only by proposal;
a slide type is a gap when it has no evidence (`spec.SLIDE_EVIDENCE`: no figure for a measurement slide,
no audience, competitor or budget evidence for the slides that need them). The model writes only `fields`
and `questions`; the runner stores `gaps` and `questions` at `data.intake`.

`intake.apply_a0` puts the fields into the brief:

- **Precedence.** Brief and research first, then documents (a disagreeing document wins over the prompt
  and the conflict is noted on the field), then the prompt. A field the brief supplies is never
  overwritten; a document that disagrees with it is listed under `conflicts`.
- The person's answers fill their addressed field first, cited `answer:<qid>`.
- A field is dropped when a figure in it is in none of the inputs, or when it cites a rejected finding.
  A field that claims a basis but cites nothing that resolves is demoted to `proposal`.
- An unanswered or skipped question joins the open questions. It never blocks a build.
- Slides built from a thin input are `drafted`, never `from_source`. `validate` warns `thin_evidence`
  when more than `spec.THIN_EVIDENCE_SHARE` (0.5) of a prompt-only deck's presented slides cite nothing.

## The ladder: check, ask, strengthen

1. **Check** (engine). `gap_report` and `tier`, in code. The app shows the result in the Check panel:
   brief fields nothing supports, slide types that would be thin.
2. **Ask** (app). Up to 5 questions with option buttons, a free-text box where `allow_text`, and Skip. An
   answer writes `intake.answers.<qid> = {text | option_id, at}`; a skip writes `{skipped: true, at}`.
   Build never waits for them.
3. **Strengthen** (app, on the person's yes). Offered when there are gaps. The click writes
   `research_request = {status: "asked", at}` and nothing else: **it launches nothing**, because launching
   the Research Tool needs the server feature. When it is built the result returns as research (an
   `upstream` document), never as text the Deck wrote.

The Deck never searches the web and never launches research on its own.

## Spin-off

The Deck template declares `app.spinoff { accepts: [ie.napkin.brief-maker, ie.napkin.campaign-research,
ie.napkin.production, ie.napkin.ideation], upstream: true }` (Territories was removed 2026-12-06), no map and no lift, and its version is `0.7.0` (`crates/clan-sdk/examples/make_deck_maker.rs`,
which asserts both; `crates/clan-sdk/tests/spinoff.rs` runs it).
A deck spun off from a Brief Maker, Research Tool, Production, Territories or Ideation document (an Ideation board has Territories'
shape, `docs/contracts/ideation.md`, and is read the same way) carries that document whole, frozen, under
`data.upstream.<source document id>`. A deck is a frozen snapshot of its brief and research: on Start and on
Review the app shows "<title> changed since this deck" when the host reports a source changed since
(`GET /upstream`, an entry with `status: changed`); the deck keeps the version it has, does not take the
newer one on its own, and the notice writes nothing. On the
engine side `inputs.from_upstream(data, members, docs)` builds the same `Inputs` from `data.upstream` plus
the merged `facts`, `findings`, `sources` and carried `decisions`. A finding rejected in the chain stays
rejected and is never used on a slide.

## Gates

A gate stops the run. `run.gate` names it and every stage after it is `next`, never `now`
(`DeckLogic.gateHolds`). The gate id is the stage id. The app draws a gate from its registry
(`DeckLogic.GATES`, read through `DeckLogic.gateView`): `storyline` (gate 1) shows `gate.beats`,
`territories` (gate 2) shows `gate.territories` with the blind judge's `first_pick` marked and picked
until the person picks another, and `idea` (gate 3) shows `gate.idea` (the line, its `executions`, what
it `rests_on`). A gate the registry does not know gets generic words and whatever body its data carries;
no gate assumes `beats`. The Deck agent's note (`gate.dex`) on gates 2 and 3 is marked as proposed wording.

Approving writes one patch under `run`: the gate's stage `done`, the next stage `now`, `gate: null`,
`agent: null` (the feed described the gate), `approvals.<gate> = {by, at, decision: "approve", picked?,
note?}` and `decisions[]` with `{gate, kind: "approve", by, at}` added, with the decision `approve <gate>`.
At gate 2 the pick is view state until Pick this territory writes it as `approvals.territories.picked`;
a pick that is not one of the territories is refused. Only the open gate can be approved.

At an editable gate 1 (deck-beat-editor, owner approved 2026-11-25) the person rewords a beat in place (⌘/Ctrl+Enter Done, Esc
Cancel; an empty beat is refused), moves it (drag, or ↑ ↓), takes it out (a beat that states a mandatory warns first and says where
the mandatory moves: the guardrails slide), or adds their own; Undo and Reset to the agents' version (asked first) are there too.
Each change writes only `run.storyline_edit` (`edit storyline: <what>`), so the open gate is never in the patch. Approve carries
the storyline with the approval ("Approve my storyline and continue" once it changed) and is off, with its reason, while a beat
is being written. "Ask the agents to rewrite around my edits" (the storyline gate's Edit) queues an edit request with the
storyline attached, and launches nothing. On approval the engine (`deck/storyline_edit.py`, `Server.apply_storyline`) rewrites
`b_storyline.json` once, keeping the agents' file as `b_storyline.agents.json`: a reworded section keeps its claims and refs, a
section taken out has no slide, a beat the person added is a `person_beat` slide titled with their words (a statement in
their words, with the input lines that say the same thing cited under it when there are any; never a placeholder; the cap never
moves it), and the presented beat slides take the person's order within the slots beat slides held, so the investment and the ask
stay last. An approved edit made against another storyline (stage b written again since) is not applied: gate 1 is held again
with a notice before anything runs (UAT 2026-12-11 #27: it was a 409 `storyline_changed` that every later build repeated). A replay applies it the same way and says its territories and idea were recorded
from the agents' storyline.

Gates 2 and 3 are edited the same way (deck-gate-edits, Sai for Shrey 2026-11-29: "Extend Shrey's editor"). At an editable gate 1 the
single-minded proposition is written in place above the beats (`run.storyline_edit.proposition`). At an editable gate 2 each route's
name, thought and why are written in place (✎), and "+ Bring your own route" adds one (at most 3) that is picked once written; only an
own route can be taken out; Undo and Reset (asked first) as at gate 1. Each change writes only `run.territories_edit`, and Pick this
territory carries it with the approval (`approvals.territories.picked` may name an own route). At an editable gate 3 the idea line and
the sentence are written in place (`run.idea_edit`), and Approve carries them ("Approve my idea and continue" once changed). The engine
(`deck/gate_edit.py`, `Server.apply_territories`, `Server.apply_idea`) applies each on its gate's approval, keeps the agents' file once
as `<stage>.agents.json`, and records a `person` block in the stage file; a replay applies them the same way and says the later
recorded stages came from the agents' version.

With an engine connected, "Ask the Deck agent to try again" (every gate) opens a note and sends `{id, gate, kind: retry, note}`; the next
step starts. A live run removes that stage's file and everything after it and calls the stage once more with the note after its prompt
(`Server.with_notes`); a replay refuses it in words ("a replay cannot write a stage again"). "Build the work around my idea" (gate 3,
once the line or sentence changed) sends `{id, gate: idea, kind: own, own: {line, idea}}`: live, stage d is written again around it and
the line and sentence are pinned over the new stage d. Both need a live run (owner, 2026-11-29): on a replay (`run.mode: replay`) the
two buttons are off, with "needs a live run: this deck is a replay" as their reason, and the engine refuses either ask in words and changes
nothing (Approve still carries the person's line and sentence). An ask for a gate the run has not reached yet waits; one for a gate it has
passed is refused. What the engine did comes back as `run.human` and is said under the gate.

Without an engine, Edit and Ask the Deck agent to try again, at any gate, write `{gate, kind: edit|retry, by, at}` to `run.decisions`
and `{gate, kind, at, status: "waiting"}` to `run.gate_requests`, with the decision `edit <gate>` or
`retry <gate>`, and launch nothing: the engine acts on them once it is connected. The gate then says the
request waits.

## Review and Present: the deck approval, the appendix, the exports

Once `run.state` is `done` and the deck has presented slides, the Approval agent holds the deck
(`DeckLogic.deckApproval`): Needs you until `run.approvals.deck` is written, then Approved. Review shows
its circle and word beside Approve the deck, with its status card and Checked so far (`run.checks`) under
the rail; Present shows the same card and checks, and the circle in the Export card's head.

Approve the deck (`DeckLogic.approveDeck`) writes one patch under `run`, like a gate: `approvals.deck =
{by, at, decision: "approve"}`, `decisions[]` with `{gate: "deck", kind: "approve", by, at}` added, the
`review` stage `done` and `agent: null`, with the decision `approve deck` and the open counts in the
rationale. It is refused while a gate is open, before the run is done, and once approved. Approving with
facts to supply or items to confirm still open is allowed; the screen says what stays open.

The appendix (`DeckLogic.appendixOf`) is `deck.appendix_ids` (slides the deck holds, not presented), else
the slides marked `appendix: true`; with either it opens in the Review rail and each slide can be
selected; with only `appendix_count` it stays a count. The Export rows come from `DeckLogic.exportRows`
and the report line from `DeckLogic.reportLine` (`validation.errors`; at 0 errors every number traced,
since an untraced number is an error; then placeholders from the To supply count). The confirm list
stays on Present as well as Review.

## Delivering the files (deck-cloud)

The engine keeps `deck.html` and `deck.pptx` on its own disk. The Export card's buttons ask for one by name through the
middleware task `fetch_deck_file@1` (`input {name: "deck.html" | "deck.pptx"}`; short, writes nothing; the result carries
`{name, media_type, bytes, data_b64}`; 404 `no_file` before it is built). The web deck and the PDF go to the host's export,
`clan.exportDoc('html' | 'pdf', name, html)`: the host saves the HTML, or prints the same page to PDF with headless Chromium,
exactly as a Brief's PDF is printed. So the PDF is ready whenever the web deck is (`DeckLogic.exportRows(exports,
{hostPdf: true})`). A cloud engine in web render mode (`NAPKIN_DECK_RENDER=web`) never writes `deck.pdf`; the deck image carries
LibreOffice, and with `NAPKIN_DECK_RENDER=auto` it writes `deck.pdf` too (the repair loop's rendered QA reads it), which changes nothing
here: the host still prints the PDF it offers from the web deck. The PowerPoint is
saved by the app from the bytes. The shell's own Export (the OS bar's Save, PDF) is claimed by the app once a deck is built
(`clan:export`) and prints the deck, not the screen.

## Rules the screens keep

- Inputs are the person's prompt, the documents they attach, the research and the brief (ADR 0023,
  amended by the proposed 0028). Nothing else adds a fact, a name or a legal line. A figure on a slide
  traces to a prompt, answer, document, brief or research ref. The library panel is off.
- A placeholder (`human: true`, or text of the form `[…]`) shows as "To supply". The app has no
  control that writes one.
- A line with no source is labelled opinion, proposal or creative, never hidden and never flagged
  as an error (the engine's `bare_claim` rule).
- A finding a person rejected is never used on a slide.

## Deck types and the type question

A **deck type** is a profile, one file `engine/deck/profiles/<id>.yaml` (ADR 0029, proposed). Four ship:
`agency_pitch` (the default), `investor_seed`, `tender_response`, `credentials`. A profile holds `id`, `label`,
`one_line`, `kind`, `arrange` (`legacy` | `spine`), `spine`, `appendix`, `buyer_order`, `stages`, `length`,
`rubric_weights`, `strict`, `prompt_guidance`, `questions`, `sources`; `profiles.load` rejects an invalid one.
A profile orders slides, picks stages, sets strictness and adds prompt guidance. It never adds a fact, a name
or a legal line to a slide (ADR 0023, 0028). `agency_pitch` and `investor_seed` build as they always did.

**The type question.** The first question in `a0_intake.questions` is always the type card, computed in code
(`intake.type_question`, so it exists with no model stage):

```
{ id: "q_deck_type", text: "What kind of deck is this?", allow_text: true, address: "deck.type",
  skippable: true, default: "agency_pitch",
  options: [{ id: <profile id>, label: "<label>: <one_line>", value: <profile id>,
              origin: "proposed" | "asked", source?: "<quoted words>" }] }
```

The type `intake.infer_type` points at is first with `origin: proposed` and `source` holding the exact words it
matched in the prompt, documents or brief; the rest are `asked`. No match is an agency pitch with no source. A
type's own questions (`profile.questions`, addressed `brief.<field>`) fill the other four places only about a
brief field still empty.

**Answer and skip.** The app writes `intake.answers.q_deck_type = {option_id | text, at}` or `{skipped: true, at}`
(the selector on the Check step: four options, the proposed one marked with its quote, and Skip). Build never
waits. `intake.chosen_type` settles the type: an explicit `run_deck.py --kind agency|investor|tender|credentials`
first, then the answer (an option id, or typed words that name a type), then the stated default `agency_pitch`
(skipped, an answer naming no type, or nobody asked). The deck records the result at
`meta.built_from.type = {id, label, source: flag|answer|skipped|default, note}`, and `meta.profile` for a spine
type or an answered or skipped question. The app reads the same rule in `deckTypeOf` and maps a type to the
legacy `inputs.kind` (`investor_seed` is `investor`, the others `agency`).

**Strictness and weights.** `strict` lists the validator checks that are errors for a type (a tender: the
requirement map, rules broken, the criteria map, pitch length, messages carried, uncited numbers; a
credentials deck: pitch length only); every other check stays a warning. `meta.weights` carries the nine
criterion weights with `source`: `brief` (the buyer's own weights, when the tender's scoring states a weight
for every criterion) or `default_assumption` (the profile's split, labelled "default, not validated").

**Adding a type** is adding one profile file that passes `validate_profile`; the question lists it.

Not built: running the question from a live job (the server feature), a fifth type, measuring the guidance
on the eval.

## The objective slide and the sketch tier (ADR 0030, proposed)

- `objective` (50 words, section Objective) is slide 2 of an agency pitch and a credentials deck, follows the response map in
  a tender and carries the round and milestones in an investor deck. It is built only from objective requirements,
  `brief.objectives` and the person's answer addressed to `brief.objectives`; with none of those there is no slide. It amends
  ADR 0024: `brief_restated` stays in the appendix. Check `objective_quant` (warning) wants a number and a from/to in the
  first three slides.
- A buyer's, prompt's or document's stated slide, page or minute limit tightens the length of every profile; the least needed
  slides move behind the Appendix divider in `spec.TRIM_ORDER`.
- **Sketch tier.** A deck from a prompt alone, or a prompt plus documents under `spec.SKETCH_DOC_CHARS`, presents at most
  `spec.SKETCH_MAX_SLIDES` (10), carries `spec.SKETCH_LABEL` on the cover and records `meta.sketch`.

## Insight candidates, the Gate 1 payload, headline narrowing and the red team (ADR 0031, proposed)

- Stage b writes `insight_candidates[{id, observation, refs, tension, implication, not_in_brief, from, swap_test,
  confidence}]` and `insight{chosen_candidate_id, why, title, evidence}`. A blind judge (`insight_judge.json`) tests each
  candidate; pass or fail is computed in code. No recorded candidates builds the old insight slide.
- **Gate 1 payload** (`deck.meta`): `insight` (`chosen`, `writer_choice`, `chosen_by`, `why`, `judged`, `judge_pass`,
  `needs_human`), `insight_candidates` (each with `chosen` and `judge{pass, failed, reason, paraphrase}`), `chain`
  (`insight_phrase`, `strategy_phrase`, `idea_phrase`, `proof_phrase`, `because`), and `red_team` and `narrowing` below.
  The app does not read them yet.
- **Headline narrowing** (stage e): `e_copy.json` may return `narrowed[{slide, headline, reason}]` for slides whose fit verdict
  is `not` or `partly`; applied only if no number is added and the headline is at most 3 words longer. Outcomes are in
  `deck.meta.narrowing`; the fit verdict becomes `narrowed`.
- **Red team** (`red_team.json`, `deck.meta.red_team`): at most 6 objections, each of a kind in `spec.RED_TEAM_KINDS`
  (`ask_unanswered`, `objective_unclear`, `claim_unsupported`, `risk_unaddressed`, `price_unclear`), tied to a slide and one
  change (`wording`, `order`, `placeholder`, `ask`). Code applies at most one wording or order change per objection; the
  rest is left for the person. Each is a decision in `report.json`.
- A new model stage with no recorded output and no `--live` is `skipped: no recorded output`. Checks `insight_shape`,
  `idea_single`, `chain_links` are warnings; the relay test is record-only.

## New slide types and per-type shape

`spec.SLIDE_TYPES` now also holds `objective`, `criterion_answer` (one written answer per scored tender criterion, word
budget from the criterion's weight), `measurement_plan`, `risks`, `competition`, `what_we_know` (investor). Tender gains the
`weight_share` warning and a "Share of our words" column on the response map. Agency decks gain risks (cards, at most four),
a competition slide and a measurement plan; with nothing recorded they are labelled placeholders. The investor profile
requires `why_now`, an objective at slide 2 and the scariest number disclosed before slide 8 (prompt guidance only, not
checked in code). An investor `why_now` or `what_we_know` slide with no ref anywhere on it (only a placeholder) is a gap:
it is `needs_human`, labelled "Gap to fill", and sits behind the Appendix divider (kept, outside the presented count and
limit); `run_deck` adds a supply card for it (`q_supply_why_now`, `q_supply_what_we_know`, `intake.GAP_CARDS`) to
`supply_questions`, and its text joins the questions slide. An answer to the card cites `answer:<qid>` and presents the
slide again. The app's `schema.json` does not yet describe these types.

## Supply cards, human-only fills, the confirm list and verify decisions

- `intake.supply_questions` writes skippable cards `q_supply_team`, `q_supply_credentials`, `q_supply_budget`,
  `q_supply_options`, `q_supply_decision_date` (`kind: supply`, `fills: <slide type>`), inside the five-question cap; they
  are in `report.json` `supply_questions`. The answer is `intake.answers.<qid>`.
- Team, credentials, investment and next-step slides are filled from the person's answer (`answer:<qid>`) or an attached
  document section (`doc:KEY#...`), marked `supplied: {basis, by, refs}`. Never invented; with nothing supplied they stay
  placeholders (ADR 0023, 0028).
- `meta.confirm` lists every proposal, every figure resting only on the person's own statement or a low-confidence pin, and
  every slide still needing a person, each with a stable `ref`. A verify decision is `intake.verified.<ref> = {by, at}`
  (the `verified` key of `--answers`). `meta.confirm_summary` counts `verified`, `supplied` and `sourced`.
- One untraced name or legal line no longer costs a field: it is kept and flagged (`kept_with_flag`, card
  `q_token_<field>`: Keep it / Remove it). An untraced figure is still dropped.

## Cost estimate

The page (deck-simple-page, Sai 2026-12-08) shows two figures: on Start, a line labelled **estimate** (fixed per-part figures from one
UAT run, `L.estimateOf`: about $0.25 and 95 s for reading, fitting, checks and assembly, plus each part written fresh; never a measurement),
and while it builds the engine's own `run.cost_usd` as "$x so far". The spend cap (`NAPKIN_DECK_MAX_USD`) stays in the engine; the page
offers no "Ask for more spend": a cap stop shows Continue where it stopped like any other stop.

Each live stage records `usd`: the transport's figure, else tokens at `spec.PRICE_PER_MTOK`, marked `usd_estimated`.
`report.json` `usd_total` includes recorded stages priced the same way and `usd_basis` says it is an estimate. A reply that
is not JSON gets one repair call. Bench cost ranges are assumptions, plus or minus 30% (ADR 0032, proposed).

## The gates

The run stops at three gates and nowhere else. Review is the screen after the last gate, not a gate. The engine has no gates of its
own: `run_deck --until <stage>` stops after the stage, and the server (`deck/server.py`) holds the run there until the person's approval
is in `run.approvals` and the gate's stage output already existed. The table is tested against `run_deck.STAGE_FILES`
(`engine/deck/tests/test_gates_contract.py`).

| Gate | n | After stage | Stage file | The gate shows |
|---|---|---|---|---|
| storyline | 1 | b | b_storyline.json | `gate.beats` |
| territories | 2 | c | c_territories.json | `gate.territories`, `gate.first_pick` |
| idea | 3 | d | d_idea.json | `gate.idea` |

After the idea gate the run goes on by itself: copy (e, with the fit judge and the red team), assemble, validate, the files. An investor deck
(stage i, no b, c or d) has the storyline gate only, after stage i.

## The Production picker panel (deck-prod-picker P6)

When a build used a Production file (`run_deck --production FILE`, a .clan or its export zip), the engine writes `production`
(`engine/deck/run_state.production_payload`): the card line (`Production: N picked, M not reachable`), each picked slot with
its candidates (label, role, reach, rights, status; never a location), and the opt-in switches as the build had them (fetch,
with `allow_list_empty`; the tie-break; the vision check). The Review aside shows a slide's Production tiles with a reach badge
(Embedded, Linked from Production, https link or Fetched link, Export zip, Not reachable) and a rights badge (Rights to supply when the picture waits
for its rights). A person swaps a slot to another of its candidates: the app writes `review.production.<slide>.<slot>`
`{key, by, at}`; the engine honours it while the key is still a candidate for that slot (never over a rights or reach check)
and records it in its stages (`production_choices.json`), as `--production-pick SLIDE.SLOT=KEY` does. Fetch and the vision check
stay opt-in, and the panel says so; with an empty host allow-list it says nothing can be fetched yet.

**A Production project spun off into the deck** (production-spinoff, owner 2026-11-22). Production's *New deck from this project* spins
the saved project off into a Deck Maker document: its contract-3 data (assets, frames, format sets, sizes, renders, briefs and the
`finals` map, item 26) is carried whole under `data.upstream.<project's document id>` with `source_uri production:<project id>@<etag>`
(app id `ie.napkin.production`). The pictures are not embedded: they stay in the relay under their sha256.

- *Reading.* `build_deck@1` sends the carried entry (the host's `clan.production_upstream`, the first `data.upstream` entry whose `app` is `production-tool`: `data.upstream` itself reaches the middleware as an index, middleware-api.md §1) to the engine
  server as `production_upstream {id, data}`; the engine server writes it to the document's folder and runs with
  `--production-upstream FILE`. A Deck document read directly (`run_deck --deck FILE.clan`) needs no flag: `inputs.from_deck_document`
  names the entry. The entry is never the brief or the research. An explicit `--production FILE` (below) wins; an investor deck, or a
  run with `--pictures none`, does not use it.
- *Finals first, then the rules.* `deck.from_production.plan_offer` marks each candidate a person marked final (`final: true`), and
  `images.bind_production` takes finals before Sai's rules (`master_pool`, `size_pool`, `_film_frames`); the rules fill what no final
  reaches. A swap on Review or `--production-pick` still wins. The picker reports a final's pick `by: final`. See deck-visuals.md.
- *Rights.* A stated `assets[sha].rights` (generated, own, licensed) is trusted; `unknown` waits as `Rights to supply`; with none
  stated the origin decides, only lowering. Nothing is called forged any more (`forged_fields` is gone).
- *Pictures by link.* Each picture a build needs is fetched by sha256 from the relay's `GET /assets/{sha256}?w=2400`, cached by hash
  under the document's stages folder and checked as a picture; the original-size copy is checked against its sha256. Reach is `relay`
  (the app's badge: Linked from Production). The call is the person's own, signed with `X-Napkin-Identity`
  (production-tool-identity.md, "The assets pass"): the middleware holds no relay key and does not know who is asking, so napkin-web
  signs one read-only pass (`aud: "assets"`, `GET /assets/{sha256}` only, the caller's agency, 30 minutes) for each `build_deck` it
  forwards and adds `payload.production_assets {base, pass}` (any value the browser sent is dropped). The middleware hands it to the
  engine only for a deck that carries a Production project; the engine's transport (`prod_picker.use_relay`, `relay_fetcher`) sends
  it to the relay's host only, follows the relay's 302 to the picture (https, no credentials or port, public addresses, a few hops,
  the byte cap) without the pass, and never writes or logs it. The relay's host is the server-set `base`, so it is not on
  `policy/production_fetch.yaml` (that list is for the https locations a document names). With no relay configured, or an expired or
  refused pass, every picture says it is not reachable (an empty slot with that reason, never a generated picture).
- *The brief.* A deck with no brief of its own upstream takes the brief its Production project froze (`briefs`, the newest: insight,
  proposition, audience, tone, feel, mandatories), mapped onto the Brief Maker fields (`inputs.production_brief`); a part the brief
  marked Confidential stays a mark, so it never reaches a picture model (the middleware sends those marks too). A brief of the
  deck's own is never replaced.
- *Start.* A Production card sits beside Brief and Research, read from `data.upstream` and never stored: the project's title, "N
  finals brought in" (images that are not mock output) and how many wait as rights to supply. No prices.

**An attached Production file** (kept: the older manual path, for an export zip or a .clan that was not spun off). The person attaches
a Production .clan or export zip with Attach files (or picks one already attached);
Start then shows a Production pictures card, and Use for pictures reads the file from the host (`/assets/<name>`) and sends it once
through the middleware task `attach_production@1` to the engine (`POST /production`, 64 MB at most, checked as the picker reads it,
kept locally by its sha256). The app records `inputs.production {name, sha256, fetch, look}` with both opt-ins off; every
`build_deck` passes `{sha256, fetch, look}` and the person's `review` on, and the engine runs with `--production FILE` (plus
`--production-fetch` / `--production-look` only when turned on, and never for an investor deck). A file the engine no longer holds
fails the build with `production_missing`: choose it again. The engine keeps a document's newest five Production files, 200 MB
together at most. A file chosen anew clears `review.production`, and the engine drops a recorded swap whose key is no longer a
candidate, or that was made against another file. The vision check says what it costs: local Ollama first, else Claude Haiku, which
sends the pictures to Anthropic and is paid, on every build while it is on. Finals and stated rights apply to it too.

## Not built

- Running the engine from the app: the middleware side exists (`build_deck@1`, middleware-api.md §12, over the
  engine server `engine/deck/server.py`); the app's Build and Approve do not call it yet (features/deck-maker-server.clan).
  `ask_change` has no handler.
- Launching the Research Tool on a Strengthen yes (only the request is recorded).
- Attaching documents from the app (the display list is written by the host).
- Acting on a gate's edit or retry request (the app records it; the engine has no gates yet). The engine
  writes none of gates 2 and 3: the territories, `first_pick`, the idea's one-line execution summaries,
  tags and `rests_on`, `territory_name` and the Deck agent's notes come from the state fixtures only.
- The animated deck, and the engine writing `exports.*.file`, `appendix_ids`, `run.checks` at review or `run.approvals.deck`.
- Live (paid) model stages from the app: `--live` is a command-line option, run on request only.
- Live measures for the twelve craft fixes (ADR 0030 to 0032 are proposed), the app reading the Gate 1 payload, and the
  `schema.json` entries for the new slide types.

## The status circle's size

The status card's circle is 130px while an agent works or the run waits (`run.agent.activity` work, write, think, read, check, a hand-off, or no feed and nothing open), and 60px when a gate needs the person, on failure and when done (`DeckLogic.circleSizeFor`). It grows and shrinks in place; no new data is read or written. While enlarged it is a button that answers with a few fixed lines (who it is, what it is doing, that it changes size); it shows no progress, percentage or time.
