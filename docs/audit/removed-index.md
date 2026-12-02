# Brief and Research cleanup: what was removed, and how to get it back

This branch, `chore/brief-research-backup`, is origin/develop at `05b99d46` (2026-12-02), cut before the
cleanup. It holds every line the cleanup removed. The cleanup itself is on `chore/brief-research-cleanup`
(feature record `features/brief-research-cleanup.clan`).

Sai asked for the cleanup on 2026-12-02 after a maintenance audit of the Brief Maker and Research tools
(88 findings: BRIEF-01 to 22, RB-01 to 22, BF-01 to 22, RF-01 to 22). Each finding got one of three calls:

- **REMOVE**: dead, with no future use. Listed below with where it was.
- **REDESIGN**: sound code whose wiring was missing or wrong. Made to work, with a test.
- **KEEP**: used, needed, an owner's decision, or too risky for this pass.

A duplicate merged into one shared copy counts as REMOVE for the copies that went.

## How to restore

All line numbers below are in the files as they are on this branch.

- A whole file as it was: `git checkout chore/brief-research-backup -- <path>`
- One removed function or block: `git show chore/brief-research-backup:<path> | sed -n '<from>,<to>p'`
  and paste it back.
- Undo one kind of removal for one tool: `git revert <commit>` on the cleanup branch. Each removal is its
  own commit, named in the tables.

## The cleanup's commits

On `chore/brief-research-cleanup`, from `05b99d46`, as of 2026-12-02 (not pushed; the ids change if the
branch is rebased or squash-merged, the subjects do not):

| Commit | Subject |
|---|---|
| `a50df336` | server: remove dead imports, locals and constants in Brief and Research |
| `c218ca14` | server: share the helpers Brief and Research each copied |
| `ea2e55d9` | server: research reads the attachments people send with a question |
| `6604510e` | server: test the planned brief flow by default, as people get it |
| `dc91a96d` | server: correct two stale statements in Brief and Research |
| `d321fa78` | engine: remove a place-word set nothing reads |
| `6418c88c` | engine: run both web-search tracks through one claude runner |
| `776c09ff` | apps: remove dead Brief Maker UI code |
| `0ba9e74b` | apps: remove dead Brief Maker styles |
| `c3bec7ad` | apps: keep Brief's unsent edit and hint through the host |
| `5abc39d9` | apps: stop naming Brief's hidden lock button Unlock |
| `ec6cfac2` | apps: stop saying Research's pipeline has no handlers |
| `60a63552` | apps: remove dead Research UI code |
| `91138d9d` | apps: point Research counts at the live lists |
| `be8ba715` | apps: remove Research's hidden legacy controls |
| `336af2f4` | apps: remove dead Research styles |
| `1f8f67a2` | apps: point the Research e2e spec at the live page |
| `a87dbea4` | apps: keep one Brand Clan chip for Brief and Research |
| `24ea4549` | features: record the Brief and Research cleanup |

## Removed

### Server (commit "server: remove dead imports, locals and constants in Brief and Research")

| Where (at 05b99d46) | Name | What it was for | Why removed | Audit |
|---|---|---|---|---|
| `server/napkin/pipeline/research.py:44` | import `lens_of_key` | Lens lookup by fact key | Imported and never used in the file; nothing imports it from there | RB-11 |
| `server/napkin/pipeline/campaign.py:38` | import `CAMPAIGN_FIELDS` | The campaign's field list | Imported and never used | RB-12 |
| `server/napkin/pipeline/campaign.py:41` | import `Cancelled` | The exception a cancelled job's calls raise | Imported and never used in this module | RB-12 |
| `server/napkin/pipeline/campaign.py:406` | `stalled = None` in `CampaignJob._loop` | Left from an earlier stall check | Assigned and never read; the live `stalled` list is in `_stage` | RB-13 |
| `server/napkin/pipeline/synthesise.py:85` | `findings_by_id` | A lookup of the document's findings | Assigned and never read | RB-13 |
| `server/napkin/brief/judge.py:34` | `COHERENCE_LLM` | Named the coherence rules a model checks | No reference anywhere in the repository | BRIEF-18 |
| `server/napkin/brief/provenance.py:47` | `PROMPT_TEXT_MAX` | A cap on prompt text (4000) | No reference anywhere in the repository | BRIEF-18 |

### Server duplicates merged (commit "server: share the helpers Brief and Research each copied")

The copy went; the shared one does the same thing.

| Where (at 05b99d46) | Name | Now | Audit |
|---|---|---|---|
| `server/napkin/pipeline/{research.py:139, synthesise.py:46, ask.py:72, campaign.py:141, reconsider.py:63, extract.py:56, report.py:63}`, `server/napkin/brief/{fill.py:55, capture.py:135, checkloop.py:78, judge.py:72, drafters.py:65, planned.py:106}`, `server/napkin/reasoning.py:41` | `_obj` (14 copies) | `util.obj`, imported as `_obj` | BRIEF-15, RB-08 |
| `server/napkin/brief/job.py:73`, `server/napkin/pipeline/campaign.py:168` | `_why` | `jobs.why_failed`, imported as `_why` | BRIEF-14, RB-01 |
| `server/napkin/brief/job.py:109` | `_known_ids` | `doc.known_ids` | BRIEF-13, RB-07 |
| `server/napkin/pipeline/research.py:269`, `server/napkin/pipeline/extract.py:118` | `_date_ok`, `_date` | `util.is_iso_date` | RB-10 |
| `server/napkin/websearch.py:127` | `today` | `util.today` (still importable from `websearch`) | RB-09 |
| `server/napkin/pipeline/campaign.py:66-69` | `STAGE_ACTION` | Every key equalled its value; the two uses read the stage | RB-20 |
| `server/napkin/brief/capture.py:171` | `norm_sha` (renamed, not removed) | `bare_sha`: it strips the `sha256:` prefix where `util.norm_sha` adds it | RB-06 |

### Engine

| Where (at 05b99d46) | Name | What it was for | Why removed | Commit | Audit |
|---|---|---|---|---|---|
| `engine/agent-server/research.py:218-219` | `_GENERIC_PLACE` | A set of generic place words for the evidence track | Never referenced; the place filter uses `_PLACE_PHRASES` and `_PLACE_FILLER` | "engine: remove a place-word set nothing reads" | RB-14 |
| `engine/agent-server/research.py:180-195` and `:668-682` | The two inline `claude -p` WebSearch runners in `_web_track` and `_evidence_track` | Run headless Claude Code with WebSearch and read the JSON array from its reply | The same block twice; now `_claude_search` once | "engine: run both web-search tracks through one claude runner" | RB-04 |

### Brief Maker page (commit "apps: remove dead Brief Maker UI code")

All in `app/templates/brief-maker/index.html`. Left behind by the new UI (#151, 2026-11-11); none had a
caller in app/, server/, crates/, engine/, the shared snippets or the tests.

| Lines (at 05b99d46) | Name | What it was for | Audit |
|---|---|---|---|
| 2840-2850, 3625-3630, 2807-2812 | `buildIntroCrew`, `researchHi`, `syncKind`'s write to `#ellisLine` | The start-screen crew greeting; its elements (`#introCrew`, `#ellisLine`) left the page in #151. `syncKind` keeps the one line with an effect (the button title) | BF-01 |
| 2782-2801 | `applyThemeLocal`, `resetThemeLocal`, `pushThemeToViewer` | The per-brief "immersive" theme; never called, or removing properties nothing sets | BF-02 |
| 2765-2773, 2777 | `rgbToHsl`, `hslToRgb`, `hueRotate`, `derive().accent2` | Colour maths that fed only the dead theme | BF-02 |
| 3115-3121, 3872 | `tileHtml` and the comment naming it | The old per-part progress tile; the live chips are drawn inline | BF-04 |
| 1722, 3173-3174, 5764 | `style()`, `meetOf`, `items()` | A look picker that returned 'basic', the old "meet" grid's keys, a logo helper; no caller | BF-05 |
| 2894, 2897 | `crewPop` call and its empty stub | The crew popover removed on 2026-11-09 | BF-05 |
| 4162, 5701 | locals `by`, `ch` | Unused | BF-05 |
| 1677-1679 | `IC.edit`, `IC.style`, `IC.regen` | Icons of the hover cluster removed in #151 | BF-06 |
| 4705 | text and title set on the hidden lock button (commit "apps: stop naming Brief's hidden lock button Unlock") | Named a button that branch hides | BF-15 |

### Brief Maker styles (commit "apps: remove dead Brief Maker styles")

All in the `<style>` of `app/templates/brief-maker/index.html`, lines 10-1477 at 05b99d46.

- **129 rules** of the first-generation "paper desk / folder" page, between lines 148 and 1324, whose class
  no element, string or shared snippet carries: `.hello`, `.onbox`, `.composer`, `.meet`, `.mate`, `.mfig`,
  the old tile's children and states (`.tile .tb/.ts/.tl/.tv/.nofig/.nk-ag`, `.tile.work/.skip/.kept/.wait/.prop`),
  `.docband`, `.dtop`, `.bghost`, `.ghost`, `.save-as`, `.linkbtn`, `.footer`, `.ctrls`, `.iconbtn`, `.shead`,
  `.slogos`, `.stitle`, `.armed`, `.tk`, `.tlink`, `.trow`, `.tsec`, `.brandline`, `.bdot`, `.bl-acts`,
  `.nb-sub`, `.rsp-k`, `.dims`, `.lb`, `.lkitems`, `.fu-k`, `.fu-t`, `.ub`, `.parts`, `.later`, `.spacer`,
  `.eyebrow`; `@keyframes dots`; three mixed selector lists trimmed (lines 922, 948, 982). (BF-07)
- **26 custom properties** nothing reads (61 declarations with their dark copies, from line 36):
  `--produce`, `--learn`, `--plan`, `--plan-fg`, `--plan-eye`, `--produce-eye`, `--learn-eye`, `--green`,
  `--amber-dot`, `--frost`, `--indigo`, `--primary`, `--primaryText`, `--sel`, `--zone-bg`, `--zone-line`,
  `--zone-tint`, `--zone-3`, `--nd-warn-soft`, `--nd-ok-soft`, `--accent2`, `--bg2`, `--btnText`, `--ok`,
  `--shadow-pill`, `--tint-2`. (BF-08)
- `.ctrls` in three `closest()` guards (5099, 5108, 5121) and one `:not()` (805): no element has the class.
- Kept on purpose: `.sp-prov .pv-bf` (the audit listed it; `shared/clan-fields.html:2044` draws it), the
  `k-*` and `tone-*` classes (built from data), `.tile` and its `.done/.fail/.now` states.

No browser pass was possible during the cleanup. Look at the page at desktop and phone widths before merging.

### Research page (commits "apps: remove dead Research UI code", "apps: remove Research's hidden legacy controls")

All in `app/templates/campaign-research/index.html`. Each was unreachable, or drew only into a block the page
never shows. The tests that kept them alive (`app/tests/templates.test.ts`) were deleted with them or
re-pointed at the live functions (RF-13).

| Lines (at 05b99d46) | Name | What it was for | Audit |
|---|---|---|---|
| 5294-5421, 5423, 7336-7338, 7394, 4812-4814 | `mapModel`, `MAP_COLS`, `mapLines`, `mapSvg`, `mapShown`, `renderMap`, `traceSel`; `VIEW.model`; `mapPick`; the `map-cons` listener; `EV.cons` | The first evidence map, drawn as SVG. `VIEW.model` is never set, so every call bailed; the live map is `renderMapV` | RF-01 |
| 5002, 5021, 5073, 5558-5559, 5576, 5616, 5621, 5631, 5652, 5668, 5670, 7339-7345, 7283, 5181, 7293 | `secTraceHtml`, `builtFromHtml`, `recRow`, `back`, `selBody`, `pinCardHtml`, `srcOpenHtml`, `pinDecsHtml`, `pinActsHtml`, `sourceCardHtml`, `shortId`, `crumbWord`; the `#insp-sel` handler; `pin-full`; `evAsk` and `ev-ask` | The old inspector body. `itemHtml` and the `view*Html` functions draw the panel now | RF-02 |
| 1891, 2460 | `#hero`, `renderHero` | The campaign title band, hidden in every page mode; the report draws its own | RF-06 |
| 1896, 2238-2253, CSS 989-995 | `#walker`, `keepRecon`, `walk` | A bottom-edge agent overlay whose `on` was hard-coded false; callers now call `sideAgent()` | RF-07 |
| 2331, 3066, 3141, 3478, 3515, 3583, 3649, 3654, 4387, 4463, 5741, 6602, 6626 | `typedCount`, `whoField`, `decideFoot`, `fmtSize`, `initials`, `stageWho`, `stageLabel`, `stepsHtml`, `touchesAsk`, `reportCites`, `contestAgent`, `mktName`, `missingSrc` | Helpers left by redesigns; each defined and never called | RF-08 |
| 3402, 3414-3415, 5020 | `SAYS`, `ICON.clip`, `ICON.send`, `LINE_REF` | Unused constants | RF-09 |
| 6429-6430, 7322 | click cases `rq-open`, `rq-cancel`, `rq-jump` | Cases with no element that emits them; the ask field is always open now | RF-11 |
| 1945-1981, CSS 1654; 2924-2943, 5216-5229; 2651, 2680, 2728, 4089, 5100; 7325-7333, 7473 | The hidden `.pv-legacy` block (`exportBtn`, the save menu, `lockBtn`, `researchBtn`, `synthBtn`, `extractBtn`, `whoBtn`, `rbox`, `insp-nav`, `insp-sel`, `insp-save`, `insp-who`), its writers in `renderTop` and `renderInspector`, its nav counters and its listeners | The first inspector's buttons, kept "out of sight" (`display:none!important`) when their jobs moved to the OS bar and the panel | RF-03 |
| 5930, 5941, 6039, 6059, 7284, 5856, 5842, 5876, 5734, 3399, 6086-6092 | `yourCallHtml`, `judgeBarHtml`, `focusCall`, `nextCheck`, `chk-next`; the contest branch of `chkAnswers`, `CHK_WHY`, `chkQuestion`, `fromName`, `lensOf`; `chk-pick`/`reason`/`use`/`why` | The "Your call" judge bar, which sat inside the hidden block; the panel's `callsHtml` answers calls | RF-04 |
| 4436, 4656, 4815, 4845-4991, 7379-7393, 7291-7292, 7276, 7299-7300 | `refreshBtn`, `rpContest`, `evSave`, `pinSid`, `evTitle`, `confDots`, `evRow`, `evMerged`, `evPaged`, `evFamsHtml`, `evPubRow`, `evTierLine`, `chkFor`, `fndHead`, `gapRow`, `COV_WORD`/`covSq`, `evMatch`, `evGroup`, `evGroupsHtml`, `evTopHtml`, `renderEvidence`, `evBody`, `evOpen`; their listeners; `ev-more`/`ev-open`; `save-clan`, `export-html`/`export-pdf` | The Evidence box under the report, inside the hidden block. The band's counts that opened it now open the panel's lists (see Redesigned) | RF-05 |

Kept from these findings: `#gates` (RF-06: a saved HTML or PDF has no page-mode class, so the gate strip shows
there) and the bar action `lock` (RF-11: a test pins it "for older shells").

### Research styles (commit "apps: remove dead Research styles")

In the `<style>` of `app/templates/campaign-research/index.html`: 408 rules for 145 classes and 12 ids that no
element, string or dynamic prefix emits (the old intake hello screen `rs-*`, the old stacked report sections
`rp-cov`, `rp-decs`, `rp-ex`, `rp-facts`, `rp-gaps`, `rp-pin*` and others, the first map `map-*`, the old
selected-item bar `rb-*`, `a.pin-card`, and the styles of the hidden block removed above); seven mixed
selector lists trimmed. Kept: the classes built at run time (`gate-*`, `o-*`, `p-*`, `s-*`, `runst.*`). The
commit body lists what went. (RF-10)

### The Brand Clan chip copies (commit "apps: keep one Brand Clan chip for Brief and Research")

`app/templates/brief-maker/index.html:6146-6283` and `app/templates/campaign-research/index.html:7542-7679`:
the same 138 lines. Now `app/templates/shared/brand-chip.html`, spliced at `<!-- @napkin:brand-chip -->`.
(BF-10, RF-14)

## Redesigned (made to work, not removed)

| What | Before | Now | Tested by | Audit |
|---|---|---|---|---|
| `ask_research` and the person's attachments (`server/napkin/pipeline/ask.py:130, 287`) | The page sent the campaign's documents with every question; `Asker` built `self.materials` and never passed them on | The question's first search passes them to the `Researcher`, as `research_lens` does. When the facts do not answer the question, the documents are read beside the web with the question as the focus. The second search does not read them again (150 second budget) | `server/tests/test_ask.py`: four new tests | RB-03 |
| Brief's unsent edit and "Click a part" hint (`app/templates/brief-maker/index.html:4016, 5340`) | Kept in `window.localStorage` inside a sandboxed frame, where every access throws: a reload lost the edit and the hint never stayed away | The page posts `clan:keep {key, value}`; the shell keeps it per person and tool (`app/src/shell/kept.ts`) and posts `clan:kept` on every load, as it does for the Booth | `app/tests/kept.test.ts`, `app/tests/briefSideTab.test.ts` | BF-09 |
| The test fixture's brief flow (`server/tests/conftest.py:59`) | Every test server ran the field-by-field flow, which no deployed environment runs | The fixture uses the product default (planned). The field-by-field tests ask for it by name (`FIELDS_FLOW`). Two new no-halt tests cover the planned flow | `server/tests/test_no_halt.py`, `test_brief.py` | BRIEF-05 |
| The Brand Clan chip (`app/templates/brief-maker/index.html:6146-6283`, `app/templates/campaign-research/index.html:7542-7679`) | 138 identical lines pasted into both pages | One snippet, `app/templates/shared/brand-chip.html`, spliced at `<!-- @napkin:brand-chip -->` by the packer (`inline_brand_chip`) | `app/tests/brandChip.test.ts`; both packers run | BF-10, RF-14 |
| Research's report-band counts ("N sources", "N pins", "N contests", "N gaps"; `app/templates/campaign-research/index.html:4583-4592`) | Each opened an Evidence box that sat in a hidden block, so pressing one did nothing a person could see | `statOpen` opens the panel's list for that count | `app/tests/templates.test.ts` (lifts `statOpen` and checks each list exists) | RF-05 |
| The Research browser check (`app/e2e/research.spec.ts`) | Asserted the SVG map, `#rbox #lockBtn` and section ids that no longer exist; red on its first run | Rewritten against the live page. Not run here (it needs a browser and the built stack); its first run may need small fixes | Itself | RF-12 |
| Stale statements | `regenerate_field` said "one of the eighteen fields" (there are 23); `campaign.py` promised a setting that does not exist; Research's `pipeline.yaml` said "No handler code exists for these yet" | Each says what is true | Existing tests | BRIEF-19, RB-18, RB-15 |

## Kept, and why

### The owner's call (not touched)

- **The `NAPKIN_BRIEF_ENGINE_URL` engine path** (BRIEF-07, 08, 09, 10; RB-05, RB-22). Facts for the decision:
  - Code: `server/napkin/brief/engine.py` (564 lines), `engine_checked.py` (115), the branch in
    `handlers/draft_brief.py:36-40`, `Settings.brief_engine_url` and `brief_engine_loops37`
    (`config.py:121, 173, 189`), `engine/agent-server/{server,mapping,research}.py`, `engine/parse_brief.py`
    (3,672 lines) with `brief_ingest`, `brief_render`, `brief_issues`, `research_facts`, `research_decisions`,
    `golden_critic` and `engine/rag`.
  - Not deployed: neither `infra/envs/uat` nor `infra/envs/staging` sets `NAPKIN_BRIEF_ENGINE_URL`, and
    `server/tests/test_jev_first_draft_checks.py:172` asserts it stays absent. The server image does not ship
    `engine/agent-server`.
  - Documented for local use: `mock-backend/README.md:23-31`, `serve.py:46, 74`, `config.py:41`,
    `docs/contracts/middleware-api.md` §10.14. CI runs its tests (`ci.yml:205`,
    `server/tests/test_engine_adapter.py`, 23 tests).
  - `engine/brief_llm.py`, `price_table.py` and `engine_env.py` are shared with Deck and Territories and stay
    whatever is decided.
  - `do_regen` in `engine/agent-server/server.py:299-380` (BRIEF-08): the middleware never posts
    `regenerate_field` to the engine. Older packaged installers might; confirm before removing.
  - `gather()` in `engine/agent-server/research.py:718` builds a full dossier that `server.py:243` throws
    away; only the summary reaches the panel (RB-05). It goes or stays with the path.
  - `NAPKIN_BRIEF_ENGINE_LOOPS37` is read at `config.py:189` and missing from the `config.py` docstring.
- **Printed layouts**: Sheet, Grid and Plain, each as PDF and HTML (BF-12), and `GRID_MEDIA_ROW=false`
  waiting on Laurence's page rule (BF-16).
- **Duplicate controls** on the Brief page: three "back to the brief" controls (BF-13), the per-part chip
  list beside the rails (BF-14), Lock/Unlock/Reopen in three places (BF-15, apart from the one neutral step).
- **Tool nouns** declared in six places in the shell, with Research as "question" in one and "research" in
  another (BF-21).
- **Schema keys nothing writes**: `theme.bg/bg2/grad/text/font`, `field_styles`, `brief_style` (BF-03) and the
  legacy boolean `locked` (BF-17). Old documents may carry them; check stored documents first.

### Base for client mode (Laurence's gap check; kept untouched on purpose)

- `server/napkin/brief/capture.py`: `SCORECARD_SYSTEM` and `run_scorecard`
- `server/napkin/brief/questions.py`
- `server/napkin/brief/intake.py`: `questions()` and `answer_materials()`
- the `review.scorecard` shape in `server/napkin/brief/planned.py`
- `scoreGaps` in `app/templates/brief-maker/index.html`
- `capture.core_gap_questions`, `brief/judge.py` (`definition_of_done`, `failures`) and `brief/rubric.py`
  (the per-field checks, `health`): the rule-based "what is missing, what would an agency ask next" code.
  It only runs through the field-by-field flow today, which is one reason that flow was not retired.

### Kept because it is used, or too risky for this pass

- **The field-by-field `BriefJob`** (BRIEF-01, 02, 03, 04, 06, 11): `job.py:650-1170`, `drafters.py`,
  `judge.py`, `rubric.py`, `fill.py`, `NAPKIN_BRIEF_FLOW=fields`. Still reached in production by three roads:
  the planned flow's judge falls back to it when the whole draft wrote nothing (`planned.py:796`; now pinned
  by `test_a_planned_draft_that_raises_is_a_gap_and_the_brief_goes_on`: the person still gets a review and
  open questions); Redraft on Open questions (`handlers/regenerate_field.py:29, 40`); and the engine path's
  fallback (`engine.py:322-330`). See the proposal below.
- **`judge='review'`** (BRIEF-21): the fallback when jev is not configured (local development, tests).
- **`golden_brief.schema.json`** (BRIEF-22): a deliberate fork of the engine's (ADR 0034, 0035).
- **`ask_research` and `answer_question` in the Brief slice** (BRIEF-20): Research's and shared; both live.
- **`capture._locate` and `extract._span`** (BRIEF-16): not duplicates. `_locate` tries the named material and
  then the others; `_span` tries only the named one when it exists. Merging would loosen one or tighten the other.
- **The two `Material`/`build_materials` pairs** (RB-02): `doc.py` makes ids `mat_p`/`mat_a` + 10 hex of
  `sha256:<hex>`; `brief/capture.py` makes `mat_` + 16 hex. Stored documents carry these ids in
  `data.materials`, source records and decisions. See the proposal.
- **The retrieval port** (RB-17), **the two research ports** (RB-21), **`_limit`'s test seam** (RB-18): live
  locally or in tests; not configured in staging or UAT.
- **Dynamic lookups on the Brief page**: `window.ClanFeedbackTarget/Doc` (BF-18), the `ACTIONS` table (BF-19),
  the shared `ClanFields` members (BF-20, RF-20), the shell entry (BF-22).

## Proposals (recorded, not built)

Each is sound work that was too large or too risky for a cleanup pass.

### 1. Retire the field-by-field brief flow (BRIEF-01, 02, 03, 04, 06, 11)

About 1,500 lines (`job.py:650-1170`, most of `drafters.py`, `judge.py`, `rubric.py`, `fill.py`) and about
70 tests run only for `NAPKIN_BRIEF_FLOW=fields`, which no environment sets. Three roads still lead to it, so
it goes in this order:

1. Decide what a planned draft that wrote nothing should do. Today the field-by-field judge reviews the
   capture and composes open questions (`planned.py:796`). Either keep that as a small function of its own,
   or record a gap and stop, as `FixPartsJob.stage_judge` does (`fix.py:208-212`).
2. Route Redraft on Open questions through the planned assembly (`planned.py:1146-1170` with
   `questions.py`'s dedupe and answered-item carry-over) instead of `BriefJob._questions`. Wording and order
   of the redrafted questions change; `test_brief.py:616` pins today's text.
3. Decide the engine path (the owner's call above). `EngineBriefJob` falls back to this flow
   (`engine.py:322-330`).
4. Move what the planned flow borrows (`BriefJob._values`, `_context`, `DraftContext`, `_query`,
   `rubric._sentences`, `and_flag`, `fill.research_view`) into the planned modules, then delete the rest with
   `Settings.brief_flow`.

Before step 4, lift the gap-check code client mode wants (`core_gap_questions`, `definition_of_done`, the
rubric checks) into its own module, so retiring the flow does not take it away.

### 2. One job runner for Brief, Research, Deck and Territories (BRIEF-12, RB-01)

`CampaignJob` (`pipeline/campaign.py:229`) and `BriefJob` (`brief/job.py:139`) each hand-roll the same
machine: `Chunk`, `combine`, `add_chunk`, `cancel`, `_stage` with its stall check, `_has_output`,
`reply_change`, `view`. `deck/job.py` and `territories/job.py` repeat it a third and fourth time and already
import `Chunk` and `combine` from the Brief module. This pass merged only the pure helpers (`why_failed`,
`known_ids`). The rest is thread and condition code with about 200 tests on it. Suggested steps: a neutral
`napkin/jobrun.py` with one `Chunk` (Research's is the superset: findings, message, gap, refusal counters) and
one `combine` (Brief omits `sources_append` when empty and Research always sends it, so keep a flag); then a
mixin for `cancel` and `reply_change`; then `_stage`. Brief would gain Research's refusal detection.

### 3. One Material and one build_materials (RB-02)

Merge the validation (prompt type, attachment list, name and sha256, the sha pattern, dedupe) and keep both
id functions behind a parameter. Do not change either id scheme without a migration: `mat_p`/`mat_a` + 10 hex
(Research) and `mat_` + 16 hex (Brief) are written into stored documents. The same prompt has a different
material id in each tool today; unifying that means rewriting `data.materials`, source records and decision
targets in every stored document.

### 4. One pin step for research run from a brief (BRIEF-17)

`PlannedBriefJob._research` and `_keep_unlisted` (`planned.py:610-716`) re-implement `Researcher.merge`
(`pipeline/research.py:772-925`) and call its private methods (`_write`, `_pin`, `_source_records`). A public
`Researcher.pin(units, existing_facts, selection=False)` used by both would remove about 100 lines. It
decides which facts are written to the knowledge layers, so it needs its own tests and review.

### 5. One "read every file through the model" loop (RB-19)

`reading.read_inputs` (`reading.py:75`) and `capture.transcribe` (`brief/capture.py:275`) run the same
four-thread loop over different shapes (attachment dicts, Brief `Material` objects). A shared
`read_all(items, get, set)` is straightforward once proposal 3 settles the Material shape.

### 6. Feed the deck's evidence from Research, and retire the manual evidence CLI (RB-16)

`engine/agent-server/research.py:207-715` (about 500 lines, four test files) is the deck's evidence track:
`python3 research.py evidence ...` writes `evidence.json`, which `engine/deck/run_deck.py --evidence` reads
(`pitch_ready.load_evidence`). Nothing calls it automatically, and it needs `RESEARCH_WEB=claude`, a
developer's Claude Code login.

What already works: a deck carries its research. `server/napkin/handlers/build_deck.py:281` sends the
document's merged members (`facts`, `findings`, `sources`, `decisions`) and the engine's deck server applies
them (`engine/deck/server.py:757-760`, `inputs.apply_research`). So the Research tool's findings do reach
the deck's evidence.

What the CLI adds that the automatic path lacks:

- **Argument-led search**: it searches for support of the claims the deck makes (insight, audience,
  proposition, reasons to believe), not the lens questions research asked.
- **Local sources first**: the brief's own market's statistics office, regulator, trade bodies and press.
- **The name scrub**: no client name, rival name or brief figure reaches a search query
  (`sanitise_gist`, `proper_guard`, `assert_clean`).

What is missing to automate it:

1. A search the cloud can run. The middleware has one (`websearch.WebResearch`, Tavily); the CLI shells out
   to `claude -p`.
2. A step in `build_deck` that, once the storyline exists, turns its claims into focused searches. The shape
   exists: `ask_research` runs `Researcher.run(focus=..., question_first=True)` for one question and pins
   what it finds.
3. The scrub helpers ported to the middleware (they are pure functions).

The findings would be pinned into the deck document as facts and reach the engine as members, which it
already reads. Then the CLI and `--evidence` can go. This is deck work, with its own cost per build (one
search per claim), so it needs the deck owner's design.

### 7. A shared page kit for the app pages (BF-11, RF-15)

36 functions are byte-identical in the Brief and Research pages (`sha256js`, `sha256Hex`, `hexOf`, `rr`,
`hexMix`, `lumOf`, `cssVar`, the Booth helpers `boothStep/boothAsk/boothPick/boothCanHide`, `hasFiles`,
`interrupted`, `mwBody`, `landed`, `announce`) and 49 same-named ones have drifted (`boothSet`, `boothApply`,
`onJobReply`, `sideAgent`, `feedbackTarget`). The Brand Clan chip now shows the route: a snippet in
`app/templates/shared/` and a marker the packer splices. Start with the pure helpers (hashing, colour maths)
and the Booth state machine; `cssVar` and `isDark` already exist in `shared/agent-sphere/roles.js`. The unit
tests lift functions out of each page by name, so each move needs its tests moved with it.

### 8. Research's own remembered view state

The Research page still reads `localStorage` for its open evidence groups and map key
(`clan.research.evopen`, `clan.research.mapcons`), which the sandboxed frame cannot keep. It can use the
`clan:keep` message Brief now uses (`app/src/shell/kept.ts`).

## Every finding

| Id | Call | Reason |
|---|---|---|
| BRIEF-01 | KEEP | Field-by-field `BriefJob`: three live roads lead to it; proposal 1 |
| BRIEF-02 | KEEP | Tournament drafters run only through BRIEF-01; `DraftContext` and `_query` are live |
| BRIEF-03 | KEEP | `judge.py`, `rubric.py`: base for the client-mode gap check |
| BRIEF-04 | KEEP | `fill.py` goes with BRIEF-01; `research_view` is live |
| BRIEF-05 | REDESIGN | Tests default to the planned flow; two planned no-halt tests added |
| BRIEF-06 | KEEP | Two question composers; `questions.py` is client-mode base; proposal 1 step 2 |
| BRIEF-07 | KEEP | Engine path: the owner's call |
| BRIEF-08 | KEEP | Agent-server `do_regen`: goes or stays with the engine path |
| BRIEF-09 | KEEP | `map_brief` and `working_brief`: two ports by design (the server cannot import engine/) |
| BRIEF-10 | KEEP | `parse_brief.py` and its modules: the engine path |
| BRIEF-11 | KEEP | The nothing-drafted fallback gives a review and open questions; now pinned by a test |
| BRIEF-12 | KEEP | Job runner: pure helpers merged, the rest is proposal 2 |
| BRIEF-13 | REMOVE | `_known_ids` merged into `doc.known_ids` |
| BRIEF-14 | REMOVE | `_why` merged into `jobs.why_failed` |
| BRIEF-15 | REMOVE | 14 `_obj` copies merged into `util.obj` |
| BRIEF-16 | KEEP | `_locate` and `_span` apply different rules; not duplicates |
| BRIEF-17 | KEEP | Brief's pin step: proposal 4 |
| BRIEF-18 | REMOVE | `COHERENCE_LLM`, `PROMPT_TEXT_MAX`: no reference |
| BRIEF-19 | REDESIGN | The error message no longer says "eighteen" |
| BRIEF-20 | KEEP | `ask_research` is Research's, `answer_question` is shared; both live |
| BRIEF-21 | KEEP | `judge='review'` is the no-jev fallback |
| BRIEF-22 | KEEP | Deliberate schema fork |
| RB-01 | KEEP | Job runner: as BRIEF-12 |
| RB-02 | KEEP | Two Material id schemes stored documents depend on; proposal 3 |
| RB-03 | REDESIGN | `ask_research` reads the attachments |
| RB-04 | REMOVE | Two `claude -p` runners merged into `_claude_search` (mock-backend's copy is another package) |
| RB-05 | KEEP | `gather()`'s discarded dossier: part of the engine path |
| RB-06 | REDESIGN | `capture.norm_sha` renamed `bare_sha` |
| RB-07 | REMOVE | As BRIEF-13 |
| RB-08 | REMOVE | As BRIEF-15 |
| RB-09 | REMOVE | `websearch.today` is `util.today` |
| RB-10 | REMOVE | Two date checks merged into `util.is_iso_date` |
| RB-11 | REMOVE | Unused import |
| RB-12 | REMOVE | Two unused imports |
| RB-13 | REMOVE | Two locals never read |
| RB-14 | REMOVE | `_GENERIC_PLACE` never referenced |
| RB-15 | REDESIGN | `pipeline.yaml` no longer says there are no handlers |
| RB-16 | KEEP | Evidence track CLI: proposal 6 |
| RB-17 | KEEP | Retrieval port: live locally, not configured in staging or UAT |
| RB-18 | KEEP | `_limit` is a test seam; its comment now says so |
| RB-19 | KEEP | Two read-all loops: proposal 5 |
| RB-20 | REMOVE | `STAGE_ACTION` was an identity map |
| RB-21 | KEEP | Two research ports, cloud and local; both live |
| RB-22 | KEEP | `RESEARCH_WEB` and `NAPKIN_RESEARCH_WEB`: naming only; the engine path |
| BF-01 | REMOVE | Start-screen crew greeting: its elements are gone |
| BF-02 | REMOVE | Per-brief theme chain: never called |
| BF-03 | KEEP | Schema keys old documents may carry: owner's call |
| BF-04 | REMOVE | `tileHtml`: no caller |
| BF-05 | REMOVE | `meetOf`, `style()`, `items()`, `crewPop`, two locals |
| BF-06 | REMOVE | Three unused icons |
| BF-07 | REMOVE | 129 dead style rules |
| BF-08 | REMOVE | 26 custom properties nothing reads |
| BF-09 | REDESIGN | Unsent edit and hint kept through the host |
| BF-10 | REDESIGN | Brand Clan chip is one shared snippet |
| BF-11 | KEEP | 36 shared functions: proposal 7 |
| BF-12 | KEEP | Three printed layouts: owner's call |
| BF-13 | KEEP | Duplicate back controls: owner's call |
| BF-14 | KEEP | Overlapping progress displays: owner's call |
| BF-15 | KEEP | Lock in three places: owner's call. One neutral step taken (hidden button's text) |
| BF-16 | KEEP | `GRID_MEDIA_ROW` waits on Laurence's page rule |
| BF-17 | KEEP | Legacy `locked` flag: old documents may carry it |
| BF-18 | KEEP | Looked up by name from the shared snippet |
| BF-19 | KEEP | `ACTIONS` is dispatched by string |
| BF-20 | KEEP | Shared `ClanFields`: other tools use it |
| BF-21 | KEEP | Tool nouns in six places: owner's call on the wording |
| BF-22 | KEEP | No dead shell entry found |
| RF-01 | REMOVE | First SVG map: unreachable |
| RF-02 | REMOVE | Old inspector body: unreachable |
| RF-03 | REMOVE | Hidden legacy controls, with every writer and listener |
| RF-04 | REMOVE | Judge bar inside the hidden block |
| RF-05 | REDESIGN | Counts open the live lists; the hidden Evidence box removed |
| RF-06 | REMOVE | `#hero` removed. `#gates` kept: it shows in saved files |
| RF-07 | REMOVE | Walker overlay: hard-coded off |
| RF-08 | REMOVE | 13 uncalled functions |
| RF-09 | REMOVE | Four unused constants |
| RF-10 | REMOVE | 408 dead style rules |
| RF-11 | REMOVE | Three click cases with no emitter. Bar action `lock` kept: a test pins it for older shells |
| RF-12 | REDESIGN | e2e spec rewritten against the live page; not yet run |
| RF-13 | REMOVE | Tests of dead code deleted or re-pointed |
| RF-14 | REDESIGN | As BF-10 |
| RF-15 | KEEP | Sphere helpers: proposal 7 |
| RF-16 | KEEP | Developer-facing job cards: owner's call |
| RF-17 | KEEP | Live re-run entry points |
| RF-18 | KEEP | Shims for older documents |
| RF-19 | KEEP | `check_example.py` is healthy; worth wiring into `scripts/check.sh` |
| RF-20 | KEEP | Shared `ClanFields` exports |
| RF-21 | KEEP | Bar status: sending one is a product call |
| RF-22 | KEEP | Research is shown by the source card, it does not host it |

Also kept, outside the numbered findings (base for client mode): `capture.SCORECARD_SYSTEM` and
`run_scorecard`, `questions.py`, `intake.questions()` and `answer_materials()`, the `review.scorecard` shape,
`scoreGaps`.

## For the owner to decide

1. The engine path (`NAPKIN_BRIEF_ENGINE_URL`): keep for local use, or retire it with `parse_brief.py`.
2. Whether to retire the field-by-field brief flow (proposal 1), and what a draft that wrote nothing should do.
3. Plain and Grid exports, the duplicate Brief controls, the tool nouns (BF-12 to 15, BF-21).
4. The unwritten schema keys and the legacy `locked` flag (BF-03, BF-17): needs a look at stored documents.
5. Whether a saved Research file should carry the gate strip (`#gates`).
6. Research's job cards and bar status (RF-16, RF-21).
7. An unsent edit to a Confidential part is now kept in the shell's storage on that device (where the
   original code meant to keep it). Confirm that is acceptable.
8. Look at both pages in a browser at desktop and phone widths before merging: 537 style rules went and no
   browser was available. Run `npm run e2e` once for the rewritten Research spec.
