# Deck overhaul, December 2026

What changed in the Deck tool, written from the code and the merge history of this branch. Each area opens with what a planner
sees, then gives the engineer detail. Paths are relative to the repository root. Where something is not built or not verified,
the area says so under "Known gaps".

In progress and not merged here, so not described below: the Booth (package 08), the split of stage d (19) and the
straight-through run (20).

## 1. Ten slides to aim at, fifteen at most, and a reserve

**What a planner sees.** A pitch aims at 10 presented slides and never presents more than 15. The cover, each mandatory
requirement's slide, a mandated message's only slide, a scored criterion's only answer, routes the brief asks for and the story's
spine do not move; when they need more than 10, the deck goes past 10 (never past 15) and says why. A person can ask for a
different length, in words ("a 12-slide deck") or in the request; an ask above 15 is held to 15 with a note. A limit the buyer,
the brief or a document states, and a type whose length is a hard rule (tender, credentials), stays a lower ceiling. Slides that
used to sit behind an Appendix divider are kept as a reserve, a list of slides that are not in the deck but can be built into
it one at a time; each has an id and a reason it was held back.

**Engineer.**
- Files: `engine/deck/spec.py` (`PRESENT_MAX = 10`, `PRESENT_CEILING = 15`, `PRESENT_ASK_MIN = 3`, `SKETCH_MAX_SLIDES = PRESENT_MAX`),
  `engine/deck/assemble.py` (`check_present_ask`, `present_cap`, `reserve_id`, `hold_reserve`, `_trim`), `engine/deck/validate.py`,
  `engine/deck/run_deck.py`, `engine/deck/server.py`, `engine/deck/deck.schema.json` (`deck.reserve`, `meta.present`),
  `engine/deck/checklist.json` (`w_pitch_length` wording).
- Switch: `DECK_RESERVE` (on by default; `DECK_RESERVE=0` builds as before, with the Appendix divider and backup slides; the test
  suite sets it to 0 unless `DECK_FLAGS=prod`). Related: `DECK_PITCH_TARGET` (default 10) and `DECK_PITCH_CAP` (default 12) are the
  older env overrides for the legacy length rules, read at import and ignored when outside 3 to 60.
- Request field: `inputs.max_slides` (whole number, at least 3; above 15 held to 15 with `held_from`), `inputs.add_slides` (list of
  reserve ids, `rv-<type>-<8 hex>`). A bad value is a 400 before any run.
- CLI: `--max-slides N`, `--add-slide ID` (repeatable). An id the reserve does not hold, or one that would pass the ceiling, is
  refused with no deck.
- Outputs: `deck.json` carries `reserve` (each item: id, type, title, held, why, refs, requirements, place, slide) and
  `meta.present` (target, limit, default, ceiling, source, limit_source, and when they apply asked, note, presented, reserved,
  why, added). `reserve.json` beside it holds `{present, reserve}` and is removed when a build has no reserve. Neither is a
  top-level key of `report.json`.
- Validator: past the limit is a `pitch_length` error; past the target is a `pitch_cap` warning (so a tender's own strict
  `pitch_length` error stays for its limit). A hard-capped type (`strict.pitch_length == "error"`) now trims to its own maximum
  behind the divider instead of failing; a slide that alone carries a mandatory requirement or mandated message never moves.
  `message_carried` for a line whose only slide moved to the reserve is a warning naming it; a line on no slide is still an error.
- Tests: `engine/deck/tests/test_ten_slides.py` (cap, ask, add-slide, ceiling, hard-capped types, and the replay of the two
  recorded live decks in `tests/fixtures/reserve_live/`, brands renamed to invented ones), `tests/test_profiles.py`,
  `tests/test_validate.py`.
- Known gaps: the Review screen has no control for adding a reserve slide; today it is the CLI flag or the request field only
  (not verified in the UI code). The lean word limits are still warnings, not hard rules on presented slides (an owner decision
  taken, not yet built).

## 2. Optional steps are skipped with a notice; a failed run is retryable and keeps its work

**What a planner sees.** Five steps are optional: the insight check, the rewrite after it, the headline-evidence check, copy
tightening and the skeptical buyer's read. If one still has no usable answer after retries, the deck is finished without it and a
notice says so in plain words (for example "The insight check got no answer after retrying, so the deck uses the writer's chosen
insight, unchecked."). A model call that fails on a dropped connection, timeout or server error is tried again on the same model
before anything is called failed. If the PDF or page pictures fail at the end, the deck, the slides and every step's work are
kept; the screen says what is missing and Try again redoes only the files, with no new writing. A failed screen no longer claims
an automatic retry: it says the run stopped, nothing is lost, and Try again picks up at the failing step. A spend-limit stop hides
Try again and says so. A lost status check is asked again after 2, 4 and 6 seconds before the build is marked failed, and the job
id is kept so a reload resumes.

**Engineer.**
- Files: `engine/brief_llm.py` (`call_options`, `_is_transient`, `transient_retries`; only deck stages pass them, so Brief's calls
  are unchanged), `engine/deck/stages.py`, `engine/deck/run_deck.py` (`_optional`, `SKIP_WORDS`, `SKIP_DEPS`, `SKIPPED_FILE`,
  `RenderFailed`), `engine/deck/server.py` (`note_skips`, `may_resume`, `failure_message`, `expire`),
  `app/templates/deck-maker/index.html`.
- Retry: 600 s request timeout and two more tries on the same model after 2 s then 8 s for a timeout, dropped connection, 408,
  409, 429 or 5xx. Stage d never falls back to another model.
- `report.json` keys: `skipped` (list of `{stage, reason}`), each skipped step's row in `stages` (`source: "skipped: no answer after
  retries"`, `reason`), and `dropped` (recorded stage files remade because they failed their stored check). `stages/skipped.json`
  keeps a skip with what the failed tries spent (the cost cap reads it); a rebuild on identical stage files makes no call. A
  cost-cap stop is never treated as a skip.
- Resume: the server resumes a segment once by itself after a transport failure that survived its retries, inside the cost cap
  with the failed spend counted, and once after an engine restart (`resume.json`). A segment past `NAPKIN_DECK_SEGMENT_MAX_S`
  (default one hour) is let go: the deck fails retryable and the old thread can neither call the model nor write state.
- Stage checks: a stage file that fails its stored required-fields check is dropped and made again on a live run (one re-ask
  naming the field); a replay keeps it; a file a person edited is never dropped (`engine/deck/tests/test_stage_checks.py`).
- Tests: `tests/test_calls_survive.py`, `tests/test_fault_matrix.py`, `tests/test_stage_checks.py`; app:
  `app/tests/deckMaker.test.ts` (failure copy, poll retry, spend-limit stop, no program error shown as a reason).
- Known gaps: the Build screen's copy row shows a skipped step as pending, not as skipped (the notice appears, but that row does
  not change). A Booth-style "stop at every step" option is not part of this branch.

## 3. Real slide previews in Review

**What a planner sees.** The Review rail draws each slide as the deck builder actually rendered it, not a text card. A slide with
a change waiting for the next build shows "Changed since built" on its preview. If the browser cannot draw it, the text card is
the fallback.

**Engineer.**
- Files: `app/templates/deck-maker/index.html` (`thumbsFromHtml`, `railThumb`), `app/tests/deckMaker.test.ts`.
- How: the `deck.html` the page already fetches is cut into one section per slide, each mounted in a shadow root scaled from the
  1920 x 1080 stage with one shared stylesheet; the deck's `@font-face` rules are hoisted. Scripts, frames, inline handlers and
  non-data links are stripped. Only previews near the rail's visible part are mounted (IntersectionObserver, else a window around
  the current slide); up to 30 built ones are kept. The font reset comes before the deck's own `:host` font rule (a test pins the
  order).
- Known gaps: never checked in a real browser; the tests run in the Node harness only. `railThumb` keeps a slot for an
  engine-served `out/png`, which the engine does not serve yet. The big slide in Review is still not the real render (a later
  package).

## 4. The picture check on every build, and the one-time raise

**What a planner sees.** Every build says whether the deck has enough pictures and what it found (how many are wanted, how many
are distinct, repeats, short slots, how many were made, what was spent against the limit), even when no picture is made. Making
pictures needs a Runway key and the switch on; without them the check still runs and nothing is called or spent. Each deck has a
picture limit of $2.00. A person can raise it once, by up to $1.00, as a recorded decision, to a ceiling of $3.00. A second raise,
or one past the ceiling, is refused in the report and never fails the build.

**Engineer.**
- Files: `engine/deck/picture_controls.py` (`deck_cap`, `read_raise`, `raises_path`, `settle_raise`, `CAP_RAISE_MAX_USD = 1.0`,
  `CAP_CEILING_USD = 3.0`), `engine/deck/imagegen.py` (`Ctx.cap_raise_usd`, mode `auto`), `engine/deck/run_deck.py`
  (`_cap_raise`, `_image_step`), `engine/deck/server.py` (`picture_cap_raise`), `engine/deck/spec.py`
  (`PICTURE_CAP_USD_DEFAULT = 2.0`).
- Request field: `picture_cap_raise: {by: "human:<id>", at, usd}` with 0 < usd <= 1.00; malformed is a 400. The raise is stored once
  beside the deck's spend ledger; the same raise sent again is the one recorded.
- CLI: `--images off|subjects|plan|live|auto` (default `off`), `--cap-usd`, `--cap-raise FILE` (JSON `{by, at, usd}`).
- Server: the last segment always passes the picture flags so the check runs on every build; `auto` (or `plan` with the switch
  off) only with `NAPKIN_DECK_IMAGES=1` and a Runway key, otherwise `off`.
- `report.json`: `pictures` (wanted, distinct, repeats, short, made, spent, cap, line, and `cap_raise` with the decision or the
  refusal); `images` when the picture step ran.
- Tests: `tests/test_picture_controls.py`, `tests/test_images_gen.py`, `tests/test_images_adv.py`.
- Known gaps: no live picture run was made in this work; the raise is tested offline only. The older `--cap-usd` help text says
  "at most 2.50"; the $3.00 ceiling is enforced by the raise path.

## 5. The insight judge sees real evidence

**What a planner sees.** The check that tests each candidate insight now reads the actual text behind every source it cites, so it
no longer answers "no text" about a requirement or a long finding.

**Engineer.**
- Files: `engine/deck/refs.py` (`Resolver.describe(ref, limit, texts)`), `engine/deck/stages.py` (`EVIDENCE_CHARS = 700`,
  `_candidate_evidence`, which takes stage a's requirements so a `req:` ref resolves to its text).
- Notes still cut at 140 characters (the golden decks pin that); only the judge reads 700.
- Test: `tests/test_deck_insight_from_refs.py`.
- Known gaps: not rerun against a live model.

## 6. The cache key includes the upstream documents

**What a planner sees.** Editing the Brief, the research, the Production project or the Brand Clan starts a fresh build, so the
deck never reuses steps written for an older version. Saving a document again without changing it reuses the work.

**Engineer.**
- Files: `engine/deck/server.py` (`upstream_hashes`, `inputs_key(inp, req)`, `_UPSTREAM_KEYS`, `_VOLATILE_KEYS`).
- Each upstream document in the request (`brief_upstream`, `territories_upstream`, `production_upstream`, `brand_upstream`,
  `members`) is hashed over its canonical JSON with save-time stamps (`built_at`, `updated_at`, `saved_at`, `modified_at`,
  `last_saved`, `last_modified`, `synced_at`) removed; ids, versions and `pinned_at` stay in. A request with none keeps its old key.
- Test: `tests/test_cache_key.py`. The key hashes are logged in `features/deck-maker-intake.clan`.

## 7. Validator fixes

**What a planner sees.** Fewer false alarms on numbers: times ("9:05", "1 hour 05"), digits in the client's or project's name and
a year on the cover are no longer flagged as unsourced figures. Any other number is still checked.

**Engineer.**
- Files: `engine/deck/validate.py` (`_figure_text`, `_CLOCK`, `_MINUTES_PART`, `_YEAR`), `engine/deck/assemble.py` (`_carried_all`;
  `_trim` keeps the only carrier of a mandatory requirement or mandated message).
- Tests: `tests/test_validate.py`, `tests/test_profiles.py`; the Fernley golden `report.json` and `validation.json` changed on
  purpose (one fewer finding).

## 8. Look and wording on Brief's tokens

**What a planner sees.** Deck wears the same paper look as Brief and Research (warm paper colours, the agency's own tint, shared
corner radii, light and dark). The Start screen is numbered 01 to 04 and folds type, format, size, look and pictures into one
Options line that opens in place. Go with this route picks and approves in one click; Review opens by itself when a build
finishes; Present and Export sit together. Screens use agency words: "sign-off" for "gate", "the deck builder" for "the
engine", "a recorded run" for "a replay", and no file path on screen.

**Engineer.**
- Files: `app/templates/deck-maker/index.html`, `app/tests/deckMaker.test.ts`, `app/tests/deckProdPicker.test.ts`, goldens
  `app/tests/deckMakerEarlier.golden.html` and `app/tests/deckMakerGate1.golden.html` (regenerated on purpose: Options line,
  Sign-off eyebrows, classes in place of inline styles).
- Tokens: Brief's `--nd-*` paper tokens, `--ag-base` / `--ag-acc` / `--ag-act` set from `clan:me` after load, radii 4/8/14. Inline
  styles went from 261 to at most 25, using eight shared classes.
- Tests pin: tokens resolve to Brief's and Research's, contrast of 4.5:1 with `var()` and `color-mix` resolved, no raw hex
  outside token blocks, a clan:me fill with four malformed answers, inline style count, and no build vocabulary (engine, gate,
  replay, middleware, upstream, segment, json, payload, schema) in on-screen text the run did not write.
- Known gaps: not checked in a real browser or against the live shell; the tests are the Node harness.

## How to test the Deck engine

- Engine tests (offline; flags forced to 0 by `engine/deck/tests/conftest.py`): from `engine/`, with the CI dependency set,
  `DECK_SKIP_GUARD=1 PYTHONPATH=. uv run -q --no-project --python 3.12 --with numpy --with requests --with httpx --with pypdf
  --with pdfplumber --with python-docx --with PyYAML --with python-dotenv --with pytest --with python-pptx --with lxml
  --with jsonschema --with fonttools python -m pytest -q -p no:cacheprovider deck/tests/<files>`. The pre-push hook runs the full
  suite.
- App tests: from `app/`, `node tests/run.mjs` (use a clean environment with Node 22 on the path).
- Fault matrix: `engine/deck/tests/test_fault_matrix.py` runs the real server and runner over scripted faults (http5xx, timeout,
  cutoff, badjson, missing_field, refusal, render, cost_cap) at stages b and d (required) and insight_judge and red_team
  (optional), with no network and no model. A cell that fails on current code carries `xfail(strict=True)` naming the package
  that fixes it. Strict means the cell fails loudly when it starts passing: whoever fixes it removes the marker and its `XFAIL`
  entry, never loosens the assertion. Run with `-s` to print the matrix.
- Flags-on advisory run: `DECK_FLAGS=prod` leaves the ten `DECK_*` switches at their production defaults. It runs as a
  non-blocking job in `.github/workflows/ci.yml` and as `scripts/check.sh --only deck-flags-on` (about nine minutes, always exits
  0). The failures are classified in `engine/deck/tests/FLAGS_ON_TRIAGE.md` (first run: 270 failed, 2128 passed); the run becomes
  blocking when that list is empty.
