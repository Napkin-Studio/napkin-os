"""The UAT golden run of 2026-11-29 replayed end to end (fixtures/lunasa_live): the deck engine passed its suite and failed this real run.

The suite builds with every deck feature OFF (conftest); UAT builds with all of them on, in the cloud's web render with the clean export.
This test builds the recorded run the way the engine server does in the cloud: stage c from the carried Territories document (no model),
gate 1 approved with no edit, gate 2's edits as the person made them (route 1 renamed and rethought, a route of their own added and
picked), gate 3's idea line in their words, then the last segment in a subprocess with every DECK_* switch on, NAPKIN_DECK_RENDER=web and
--clean-export. No model is called (every model stage is recorded) and nothing is fetched (the Production pictures are not reachable here,
as nothing is allowed to be: the slide is still built from the final).

What it holds, each a failure of the real run:

* the agency order applies when the beats were not edited (and a gate-1 edit of the proposition alone does not stand it aside);
* the routes slide carries the gate-2 edits: the renamed route's new thought, the person's own route said by its thought (never its name
  twice), and a footnote that names the routes as they are now;
* the speaker notes keep their headings (Background, Why it works, ...) and the in-app Review gets the "N words in the notes" chip's count;
* no validation error is left that the engine caused: what remains is content the run wrote (stage d's message lines no slide carries).

Invented client (Lúnasa Cold Brew); fixtures/lunasa_live/README.md says how the fixture was made. Run from ``engine/``:
``PYTHONPATH=. python3 -m pytest -q deck/tests/test_lunasa_live.py``.
"""
from __future__ import annotations

import gzip
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from deck import from_territory, gate_edit, run_state, show_work, storyline_edit, validate

HERE = Path(__file__).resolve().parent
FIX = HERE / "fixtures" / "lunasa_live"
ENGINE = HERE.parents[1]
GATES = json.loads((FIX / "gates.json").read_text())
#: Every deck switch as the cloud builds: all on (spec.flag_on's default, which conftest turns off for the suite).
SWITCHES = ("DECK_LOOK_V3", "DECK_RECIPES", "DECK_GRAPHICS", "DECK_FINISH", "DECK_BRIEF_GAPS", "DECK_PITCH_READY", "DECK_SHOW_WORK",
            "DECK_PICTURE_PLAN", "DECK_MOCKUPS", "DECK_LESS_TEXT", "DECK_RESERVE", "DECK_AUTOPICK")
#: The agency order of the real run's ten presented slides (show_work.RANK: no brief gaps here, one execution). The barrier chart and the
#: audience fill before the real question and the concept page (show_work.PITCH_FILL), which go to the backup.
AGENCY_ORDER = ["title", "objective", "chart", "insight", "audience", "proposition", "territory_choice", "idea", "execution", "next_step"]
#: Errors that are the run's content, not the engine: stage d wrote message lines (R6, R7, R10, R11) for work no presented slide carries
#: (R7, R10 and R11 are on no slide at all; R6 only on the innovation slide in the backup).
CONTENT_ERRORS = {("message_carried", "R6"), ("message_carried", "R7"), ("message_carried", "R10"), ("message_carried", "R11")}


def _inputs(work: Path) -> Path:
    d = work / "inputs"
    d.mkdir(parents=True, exist_ok=True)
    for f in (FIX / "inputs").glob("*.json.gz"):
        (d / f.name[:-3]).write_bytes(gzip.decompress(f.read_bytes()))
    return d


def build(work: Path, storyline_edit_: dict | None = None, tweak=None) -> Path:
    """The recorded run through the gates as the person went, then the last segment as the cloud runs it. Returns the out folder.
    ``tweak(stages)``: a change to the recorded stage files first (a test's variant of the run)."""
    st = work / "stages"
    shutil.copytree(FIX / "stages", st)
    if tweak:
        tweak(st)
    inp = _inputs(work)
    if storyline_edit_ is not None:   # gate 1 (the recorded run approved with no edit; a test may give one)
        raw = (st / "b_storyline.json").read_bytes()
        b = storyline_edit.apply(json.loads(raw), {"base": storyline_edit.sha_bytes(raw), **storyline_edit_}, storyline_edit.sha_bytes(raw))
        (st / "b_storyline.json").write_text(json.dumps(b, indent=1, ensure_ascii=False))
    tu = json.loads((inp / "territories_upstream.json").read_text())   # stage c: the routes sent from Territories (run_deck's own call, no model)
    c_raw = json.dumps(from_territory.stage_c_from_document(tu["id"], tu["data"]), indent=1, ensure_ascii=False).encode()
    g2 = GATES["territories"]   # gate 2: the person's routes, then their pick (server.apply_territories, apply_pick)
    c = gate_edit.apply_territories(json.loads(c_raw), {"base": storyline_edit.sha_bytes(c_raw), **g2["edit"]}, storyline_edit.sha_bytes(c_raw))
    c["chosen"], c["chosen_by"] = g2["picked"], "picked by the person at gate 2"
    (st / "c_territories.json").write_text(json.dumps(c, indent=1, ensure_ascii=False))
    d_raw = (st / "d_idea.json").read_bytes()   # gate 3: the idea line in the person's words (server.apply_idea)
    d = gate_edit.apply_idea(json.loads(d_raw), {"base": storyline_edit.sha_bytes(d_raw), **GATES["idea"]["edit"]}, storyline_edit.sha_bytes(d_raw))
    (st / "d_idea.json").write_text(json.dumps(d, indent=1, ensure_ascii=False))
    env = {**os.environ, "PYTHONPATH": str(ENGINE), "NAPKIN_DECK_RENDER": "web", "BRIEF_TESTS_OFFLINE": "1",
           "NAPKIN_DECK_LEDGER": str(work / "ledger.jsonl"), **{k: "1" for k in SWITCHES}}
    for k in ("ANTHROPIC_API_KEY", "RUNWAYML_API_SECRET", "RUNWAY_API_KEY", "GEMINI_API_KEY", "OPENAI_API_KEY", "NAPKIN_DECK_IMAGES"):
        env.pop(k, None)   # nothing can be sent or paid for
    p, out = GATES["prompt"], work / "out"
    cmd = [sys.executable, "-m", "deck.run_deck", "--prompt-text", p["text"], "--stages", str(st), "--client", p["client"], "--project", p["project"],
           "--out", str(out), "--format", "pitch", "--type", GATES["deck_type"], "--same-type", "--members", str(inp / "members.json"),
           "--brief-upstream", str(inp / "brief_upstream.json"), "--brand-upstream", str(inp / "brand_upstream.json"),
           "--production-upstream", str(inp / "production_upstream.json"), "--territories-upstream", str(inp / "territories_upstream.json"),
           "--clean-export"]   # the engine server's argv in the cloud (server.call_engine, run_deck.web_render)
    res = subprocess.run(cmd, cwd=str(ENGINE), env=env, capture_output=True, text=True, timeout=400)
    (work / "run.log").write_text(res.stdout + "\n" + res.stderr)
    assert res.returncode == 0, res.stdout[-2000:] + res.stderr[-2000:]
    return out


@pytest.fixture(scope="module")
def run(tmp_path_factory):
    out = build(tmp_path_factory.mktemp("lunasa"))
    deck = json.loads((out / "deck.json").read_text())
    order = deck["order"]
    cut = next((i for i, s in enumerate(order) if deck["slides"][s]["type"].startswith("appendix")), len(order))   # the ten-slide reserve has no divider, only the Sources slide at the end
    return {"out": out, "deck": deck, "presented": order[:cut], "findings": json.loads((out / "validation.json").read_text()),
            "report": json.loads((out / "report.json").read_text())}


def _all_slides(run) -> list:
    """Every slide the deck keeps: the story's, and the ones held in the reserve (the ten-slide cap)."""
    return [*run["deck"]["slides"].values(), *[it["slide"] for it in run["deck"].get("reserve") or []]]


def _types(run, ids=None):
    return [run["deck"]["slides"][s]["type"] for s in (ids or run["presented"])]


def _routes(run) -> dict:
    return next(run["deck"]["slides"][s] for s in run["presented"] if run["deck"]["slides"][s]["type"] == "territory_choice")


def test_the_agency_order_applies_when_the_beats_were_not_edited(run):
    assert _types(run) == AGENCY_ORDER
    chart = next(run["deck"]["slides"][s] for s in run["presented"] if run["deck"]["slides"][s]["type"] == "chart")
    assert chart["section"] == "The barrier", "no real question is presented, so the chart is not headed 'The real question'"
    assert not run["deck"]["meta"].get("storyline_order"), "gate 1 approved with no edit: the agents' storyline, so no person's order"
    assert (run["deck"]["meta"].get("show_work") or {}).get("mode") == "pitch"


def test_a_gate_1_edit_of_the_proposition_alone_keeps_the_agency_order(tmp_path):
    b = json.loads((FIX / "stages" / "b_storyline.json").read_text())
    beats = [{"key": k, "title": storyline_edit.clean_title(b[k]["title"])} for k in storyline_edit.section_keys(b)]
    out = build(tmp_path, {"beats": beats, "proposition": "Lúnasa makes the three o'clock can the one you chose.", "by": "You", "at": "2026-11-30T00:56:07Z"})
    deck = json.loads((out / "deck.json").read_text())
    cut = next((i for i, s in enumerate(deck["order"]) if deck["slides"][s]["type"].startswith("appendix")), len(deck["order"]))   # no divider under the reserve
    assert [deck["slides"][s]["type"] for s in deck["order"][:cut]] == AGENCY_ORDER, "the beats are untouched: the agency order stands"
    prop = next(deck["slides"][s] for s in deck["order"][:cut] if deck["slides"][s]["type"] == "proposition")
    assert prop["title"] == "Lúnasa makes the three o'clock can the one you chose.", "the person's proposition is still theirs"


def _route_lines(run) -> dict:
    """Each route's line on the routes slide: at lean the table names the routes and the lines are an ``also`` aside (less_text.split_routes)."""
    sl = _routes(run)
    kv = next((b for b in sl["blocks"] if b["kind"] == "kv" and b.get("aside") == "also"), None)
    if kv is not None:
        return {k: v for k, v in kv["items"]}
    return {r[0].split(" (")[0]: r[1] for r in next(b for b in sl["blocks"] if b["kind"] == "table")["rows"][1:]}


def test_the_routes_slide_carries_the_gate_2_edits(run):
    rows = _route_lines(run)
    edits = {t["name"]: t for t in GATES["territories"]["edit"]["territories"]}
    assert set(rows) == {"The Night Shift Brew", "Someone Sat Up For You", "Slow Made, Quickly Had"}, "the routes by their names now"
    assert rows["Someone Sat Up For You"] == edits["Someone Sat Up For You"]["thought"], "route 1's edited thought, not the agents' sketch"
    assert rows["The Night Shift Brew"] == edits["The Night Shift Brew"]["thought"], "the person's own route is said by its thought"
    assert all(line.strip() and line.strip() != name for name, line in rows.items()), "no route's line is its name"


def test_the_routes_slide_keeps_to_its_lean_budget_with_the_lines_in_the_notes(run):
    """UAT re-test 2026-11-30: slide 6 had 88 words against its lean budget of 30. At lean the table names the routes and each route's line
    goes to the notes, whole, under Also."""
    sl = _routes(run)
    sid = next(s for s in run["presented"] if run["deck"]["slides"][s] is sl)
    table = next(b for b in sl["blocks"] if b["kind"] == "table")
    assert [r[0].split(" (")[0] for r in table["rows"]] == ["Route", "The Night Shift Brew", "Someone Sat Up For You", "Slow Made, Quickly Had"]
    over = [f for f in run["findings"] if f.get("slide") == sid and f["check"] in ("lean_words", "paragraph", "word_budget")]
    assert not over, over
    from pptx import Presentation
    prs = Presentation(str(run["out"] / "deck.pptx"))
    notes = prs.slides[run["deck"]["order"].index(sid)].notes_slide.notes_text_frame.text
    lines = _route_lines(run)
    shown = " ".join(sh.text_frame.text for sh in prs.slides[run["deck"]["order"].index(sid)].shapes if sh.has_text_frame)
    rec = next(r[0].split(" (")[0] for r in table["rows"][1:] if "recommend" in r[0])
    # deck-looks round 4 (owner, 10 Dec 2026): with the routes drawn as cards the recommended route's card always says its line (the lean
    # counts leave that one line out, validate._kept_route_line); every other line is in the notes, word for word
    on_card = " ".join(lines[rec].split()) in " ".join(shown.replace("\u00a0", " ").split())
    assert "Also:" in notes and all(line in notes for name, line in lines.items() if not (on_card and name == rec)), \
        "every route's line, word for word, in the notes or on its card"


def test_the_routes_footnote_names_the_routes_as_they_are_now(run):
    sl = _routes(run)
    said = " ".join(str(b.get("text") or "") for b in sl["blocks"]) + "\n" + (sl.get("notes") or "")
    assert "greenlit by" in said and "Someone Sat Up For You" in said and "The Night Shift Brew" in said
    assert "Someone Waited For You" not in said, "the name route 1 had before gate 2"


def test_the_custom_route_slide_says_its_thought_not_its_name_twice(run):
    sl = next(x for x in _all_slides(run) if x["title"] == "Territory: The Night Shift Brew")   # presented, or held in the reserve
    assert not any(b["kind"] == "sketch" for b in sl["blocks"]), "a route the person brought has a thought, not a sketch named after itself"


def test_the_notes_keep_their_headings_and_the_review_gets_the_chip(run, monkeypatch):
    from pptx import Presentation
    from deck import less_text
    monkeypatch.setattr(less_text, "ON", True)   # as the engine server runs (the suite turns the switch off)
    prs = Presentation(str(run["out"] / "deck.pptx"))
    notes = {sid: prs.slides[i].notes_slide.notes_text_frame.text for i, sid in enumerate(run["deck"]["order"]) if prs.slides[i].has_notes_slide}
    by_type = {run["deck"]["slides"][s]["type"]: s for s in run["presented"]}
    every = {run["deck"]["slides"][s]["type"]: s for s in run["deck"]["order"]}   # the real question is in the backup now (or, under the reserve, held in it)
    held = {it["type"]: it["slide"] for it in run["deck"].get("reserve") or []}
    if "real_question" in every:
        rq = every["real_question"]   # its background is kept: in the notes under its heading, or still on the slide when nothing moved it
        assert "Background:" in notes[rq] or "brief:background" in json.dumps(run["deck"]["slides"][rq]["blocks"])
    else:   # a slide held in the reserve is data, not a pptx slide: its background stays on the slide that waits
        assert "brief:background" in json.dumps(held["real_question"]["blocks"])
    assert "Why it works:" in notes[by_type["insight"]]
    pay = run_state.payload(run["out"], run["report"], None, live=False)   # what the app's Review reads
    moved = {sid: sl["notes_moved"] for sid, sl in pay["deck"]["slides"].items() if sl.get("notes_moved")}
    assert by_type["insight"] in moved and moved[by_type["insight"]]["words"] > 0
    assert [h for h, _ in moved[by_type["insight"]]["sections"]][0] == "Why it works"
    html = (run["out"] / "deck.html").read_text()
    assert "notes-chip" not in html, "the cloud's deck.html is the clean export: no review chip in a file"


def test_no_engine_bug_is_left_in_the_validation(run):
    errors = [f for f in run["findings"] if f["level"] == "error"]
    # package 33 (owner decision 10): a presented slide over its lean caps is an error by design, a person's open point and never an engine
    # bug, so long as each such slide is said once on the needs-you list
    lean = [f for f in errors if f["check"] in validate.LEAN_CHECKS]
    said = {x.get("slide") for x in run["deck"]["meta"].get("needs_you") or [] if x.get("check") == "lean_cap"}
    assert {f["slide"] for f in lean} <= said, "every slide still over its lean caps is on the needs-you list"
    assert all(f["slide"] in run["presented"] for f in lean), "only presented slides are held to the lean caps"
    errors = [f for f in errors if f["check"] not in validate.LEAN_CHECKS]
    left = {(f["check"], f["message"].split(":")[0].split(" ")[0]) for f in errors}
    assert left <= CONTENT_ERRORS, sorted(left - CONTENT_ERRORS)
    assert not [f for f in errors if f["check"] in ("placeholder", "word_budget")], "the clean export's To supply cards and the concept page"


def test_a_requirement_citing_the_prompt_as_a_document_resolves(tmp_path):
    """UAT re-test 2026-11-30: stage a cited the brief-only run's prompt as 'doc:prompt#1' (its prompt taught only the doc: form), which
    resolved to nothing, and the channel-roles slide that carries the scope requirements failed unknown_ref. The re-test's stage a, as it wrote it."""
    def doc_prompt(st: Path):
        a = json.loads((st / "a_requirements.json").read_text())
        r = next(r for r in a["requirements"] if r["ref"] == "prompt:1")
        r["ref"] = "doc:prompt#1"
        (st / "a_requirements.json").write_text(json.dumps(a, indent=1, ensure_ascii=False))
    out = build(tmp_path, tweak=doc_prompt)
    findings = json.loads((out / "validation.json").read_text())
    assert not [f for f in findings if f["check"] == "unknown_ref"], [f for f in findings if f["check"] == "unknown_ref"]
    deck = json.loads((out / "deck.json").read_text())
    assert not [r for r in deck["requirements"].values() if r["ref"].startswith("doc:prompt")]


def test_route_line_never_says_the_name():
    assert show_work.route_line({"name": "A", "sketch": "A", "thought": "Because."}) == "Because."
    assert show_work.route_line({"name": "A", "sketch": "Scene.", "thought": "Mine.", "person_words": ["thought"]}) == "Mine."
    assert show_work.route_line({"name": "A", "sketch": "Scene.", "thought": "Theirs."}) == "Scene."
