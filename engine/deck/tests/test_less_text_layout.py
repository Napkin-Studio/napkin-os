"""deck-less-text, the assemble / layouts / render half (features/deck-less-text.clan): one idea per slide, the rest in the notes.

The assembler marks support as ``aside`` (why, background, evidence, also); at density lean the plan moves those blocks to the notes first
and whole; the notes group them under labelled headings, verbatim with their refs; the web view says how many words went there; an
execution's answer and its legal line are in the notes; density standard and detailed (and format full) are unchanged.

Offline: no model, no LibreOffice. The brand, the brief additions and every line are invented (a Lumen Water-like fixture). The suite runs
with DECK_LESS_TEXT=0 (conftest), so each test turns it on."""
from __future__ import annotations

import copy
import json
import re
from collections import Counter
from pathlib import Path

import pytest
from pptx import Presentation

from deck import assemble, graphics, inputs, layouts, less_text, render_pptx, render_web, spec

FIX = Path(__file__).parent / "fixtures" / "lumen_water"
HOW = ("It turns the tap from an invisible utility into a daily ritual people notice, because every pour now carries a small story about "
       "where the water came from, who looked after it on the way, and what one shorter rinse at the sink saves for the river this summer.")
GUARD = "Wellness wording used only as legal review clears it."
TWO_HALVES = "Half of them think water is endless; the other half think saving it is someone else's job."
ALSO = "Also: renters who never see a water bill at all."
EVIDENCE = [{"text": "Most households cannot name where their water comes from.", "refs": ["brief:insight"]},
            {"text": "Bills arrive twice a year, so use is never felt.", "refs": ["brief:background"]}]
CAND = {"id": "i1", "observation": "People say they care about water in the abstract.", "refs": ["brief:insight"],
        "tension": "But they never connect that care to the tap they open every morning.",
        "implication": "So the brand has to make the tap itself feel worth looking after."}
OBJECTION = {"text": "People ignore utility advertising.", "answer": "This is about their own tap, not the utility."}
ANSWER = "It dramatises the half who think water is endless."
IDEA = "A water diary printed on every bill, one tap at a time."


@pytest.fixture
def on(monkeypatch):
    for flag in ("RECIPES", "GRAPHICS", "FINISH", "BRIEF_GAPS", "PITCH_READY", "SHOW_WORK", "PICTURE_PLAN", "RESERVE", "MOCKUPS", "AUTOPICK"):
        monkeypatch.setattr(spec, flag, False)   # less text on its own, as the flags-off run has it (the shipped look merges and moves slides these tests count)
    monkeypatch.setattr(less_text, "ON", True)
    monkeypatch.setattr(spec, "LOOK_V2", True)
    monkeypatch.setattr(spec, "LOOK_V3", True)


@pytest.fixture
def budgets():
    """The per-type lean budgets of the design's table, as the budgets half put them in spec.SLIDE_TYPES (read through spec.lean_budget)."""
    lean = {"real_question": (16, 18, 18), "insight": (16, 25, 22), "audience": (14, 25, 20), "idea": (10, 20, 20), "execution": (6, 12, 12),
            "proposition": (12, 35, 12)}
    for t, (ti, bo, bl) in lean.items():
        assert spec.lean_budget(t) == {"title": ti, "body": bo, "block": bl}, t


def _stages() -> dict:
    st = {k: json.loads((FIX / f).read_text()) for k, f in (("a", "a_requirements.json"), ("b", "b_storyline.json"), ("c", "c_territories.json"), ("d", "d_idea.json"))}
    b, d = st["b"], st["d"]
    b["insight_candidates"] = [CAND, {**CAND, "id": "i2"}, {**CAND, "id": "i3"}]
    b["insight"] = {**(b.get("insight") or {}), "chosen_candidate_id": "i1", "title": "People care about water but not about their tap",
                    "evidence": copy.deepcopy(EVIDENCE)}
    b["audience"] = {**b["audience"], "two_halves": TWO_HALVES, "also": ALSO}
    b["objection"] = dict(OBJECTION)
    d["idea"], d["campaign_line"] = IDEA, "Every tap tells you something."
    d.pop("channel_roles", None)   # the work stands on its own slide (no 'how it runs' merge into the channel roles)
    d["how_it_answers"] = HOW
    d["executions"] = [{**d["executions"][0], "copy": ["Open the tap. Read the story.", GUARD], "answer": ANSWER, "role": "carries the idea outdoors"}]
    return st


def _inp():
    inp = inputs.load(FIX / "brief_object.json")
    inp.brief = {**inp.brief, "mandatories": {"value": ["Show the Lumen Water logo on every execution", GUARD]}}
    return inp


def _build(st=None, fmt="pitch") -> dict:
    return assemble.build(_inp(), st or _stages(), client="Lumen Water", project="National awareness campaign", fmt=fmt)


def _build_v3() -> dict:
    """Assembled under the look (the surfaced brief fields need it), whatever the plan then runs with."""
    saved = spec.LOOK_V3
    spec.LOOK_V3 = True
    try:
        return _build()
    finally:
        spec.LOOK_V3 = saved


def _of(d: dict, typ: str) -> tuple:
    sid = next(x for x in d["order"] if d["slides"][x]["type"] == typ)
    return sid, d["slides"][sid]


def _plan(d: dict, density: str) -> dict:
    """The plan as run_deck runs it: at lean the insight is split first (less_text.split_insight), then the plan."""
    d = copy.deepcopy(d)
    if density == "lean":
        less_text.split_insight(d, "lean")
    planned, _issues, _pending = layouts.plan(d, prefs={"density": density})
    return planned


def _words(t: str) -> Counter:
    return Counter(re.findall(r"[\w'’]+", str(t).lower()))


# ================================================================================================ assemble: the aside flags
def test_aside_flags_are_set_where_the_design_says(on):
    d = _build()
    _, idea = _of(d, "idea")
    assert next(b for b in idea["blocks"] if b.get("text") == HOW)["aside"] == "why"
    _, rq = _of(d, "real_question")
    bg = next(b for b in rq["blocks"] if b["kind"] == "kv" and b.get("refs") == ["brief:background"])
    assert bg["aside"] == "background"
    _, ins = _of(d, "insight")
    ev = [b for b in ins["blocks"] if b["kind"] == "small" and b.get("refs") and b.get("basis") != "meta"]
    assert [b["text"] for b in ev] == [e["text"] for e in EVIDENCE] and all(b["aside"] == "evidence" for b in ev)
    _, au = _of(d, "audience")
    assert next(b for b in au["blocks"] if b.get("text") == TWO_HALVES)["aside"] == "also"
    assert next(b for b in au["blocks"] if b.get("text") == ALSO)["aside"] == "also"
    _, ex = _of(d, "execution")
    cp = next(b for b in ex["blocks"] if b["kind"] == "copy")
    assert cp["answer_aside"] == "also" and cp["answer"] == ANSWER
    assert GUARD not in cp["lines"] and cp["legal_lines"] == [GUARD]   # a line that waits for legal review is a guardrail, never copy
    for s in d["slides"].values():   # never on a title, a statement or the work's copy
        assert not any(b.get("aside") for b in s["blocks"] if b["kind"] in ("statement", "copy"))


def test_the_objection_on_the_proposition_is_why(on):
    st = _stages()
    st["d"]["how_it_answers"] = ""   # the idea slide does not answer it, so the proposition says it (said once)
    _, pr = _of(_build(st), "proposition")
    ob = next(b for b in pr["blocks"] if str(b.get("text", "")).startswith("The objection it must beat"))
    assert ob["aside"] == "why"


def test_off_means_off(monkeypatch):
    monkeypatch.setattr(less_text, "ON", False)   # whatever DECK_LESS_TEXT the run was started with
    d = _build()
    for s in d["slides"].values():
        assert not any(b.get("aside") or b.get("answer_aside") or b.get("legal_lines") for b in s["blocks"])
    _, ins = _of(d, "insight")
    assert ins["blocks"][0]["kind"] == "statement" and ins["blocks"][1]["text"] == spec.INSIGHT_LABEL


def test_the_insight_split_keeps_every_word_and_happens_at_lean_only(on):
    truth = " ".join(CAND[k] for k in ("observation", "tension", "implication"))
    d = _build()
    _, ins = _of(d, "insight")
    assert ins["blocks"][0]["text"] == truth and ins["blocks"][0]["truth_lines"] == [CAND[k] for k in ("observation", "tension", "implication")]
    assert ins["blocks"][1]["kind"] == "small"   # standard, detailed and full: the one three-line statement, as before
    assert less_text.split_insight(d, "detailed") == 0 and less_text.split_insight(d, "lean") == 1
    _, ins = _of(d, "insight")
    st, rest = ins["blocks"][0], ins["blocks"][1]
    assert st["kind"] == "statement" and st["text"] == CAND["tension"]   # the tension is the slide's one line
    assert rest["kind"] == "text" and rest["aside"] == "why" and rest["refs"] == st["refs"] == ["brief:insight"]
    assert _words(st["text"]) + _words(rest["text"]) == _words(truth)   # same words, two blocks
    assert ins["claims"][0]["text"] == truth   # the claim is the whole truth, as before
    assert less_text.truth_text(ins["blocks"]) == truth   # the three lines, back in their order


def test_insight_shape_reads_the_split_truth_and_still_catches_a_bad_one(on):
    from deck import validate
    d = _build()
    d["meta"]["insight"] = d["meta"].get("insight") or {"chosen": "i1"}
    assert validate.insight_findings(d) == []
    less_text.split_insight(d, "lean")
    assert validate.insight_findings(d) == []   # the tension alone on the slide is not a one-sentence truth
    sid, ins = _of(d, "insight")
    ins["blocks"][0]["text"] = "They never connect that care to the tap."   # no tension word left
    assert any("no tension" in m for _l, _s, m in validate.insight_findings(d))


# ================================================================================================ layouts: aside first, whole, at lean only
def test_aside_moves_first_and_whole_at_lean(on, budgets, monkeypatch):
    d = _plan(_build(), "lean")
    for typ, kind in (("idea", "why"), ("real_question", "background"), ("audience", "also")):
        _, s = _of(d, typ)
        moved = s["layout"]["fit"]["moved"]
        asides = [i for i, b in enumerate(s["blocks"]) if b.get("aside")]
        assert moved and moved[0]["item"] is None and s["blocks"][moved[0]["block"]].get("aside"), (typ, moved)   # an aside goes first
        assert all(m["item"] is None for m in moved if m["block"] in asides), typ   # whole, never item by item
        assert any(s["blocks"][m["block"]].get("aside") == kind for m in moved), typ
    _, rq = _of(d, "real_question")   # the Background row moves whole (a single-row kv) under the look: reframe closes up, no hole
    bi = next(i for i, b in enumerate(rq["blocks"]) if b.get("aside") == "background")
    assert [{k: m[k] for k in ("block", "item")} for m in rq["layout"]["fit"]["moved"]][0] == {"block": bi, "item": None}
    assert rq["layout"]["id"] == "reframe"
    _, ins = _of(d, "insight")
    gone = {m["block"] for m in ins["layout"]["fit"]["moved"]}
    assert 0 not in gone   # the statement (the tension) never moves
    assert all(i in gone for i, b in enumerate(ins["blocks"]) if b.get("aside") == "evidence")
    _, ex = _of(d, "execution")
    assert ex["layout"]["fit"].get("answer_notes") is True


def test_lean_reads_the_types_budget_and_falls_back_without_one(on, budgets, monkeypatch):
    d = _build()
    _, idea = _of(d, "idea")
    assert layouts._lean_target("idea") == 20 and less_text.lean_body("objective") == 25 and less_text.lean_body("channel_roles") is None
    types = copy.deepcopy(spec.SLIDE_TYPES)
    types["idea"]["lean"]["body"] = 400   # a budget the slide is inside: nothing moves
    monkeypatch.setattr(spec, "SLIDE_TYPES", types)
    _, idea = _of(_plan(d, "lean"), "idea")
    assert not idea["layout"]["fit"]["moved"]
    types["idea"].pop("lean")   # no lean entry yet: today's target (DENSITY_WORDS lean, the role window's top under the look)
    _, idea = _of(_plan(d, "lean"), "idea")
    assert layouts._lean_target("idea") is None
    assert idea["layout"]["fit"]["moved"] and idea["blocks"][idea["layout"]["fit"]["moved"][0]["block"]]["aside"] == "why"


@pytest.mark.parametrize("density,fmt", [("standard", "pitch"), ("detailed", "pitch"), ("detailed", "full")])
def test_standard_detailed_and_full_are_unchanged(on, budgets, monkeypatch, density, fmt):
    d = _build(fmt=fmt)
    with_ = _plan(d, density)
    monkeypatch.setattr(less_text, "ON", False)
    without = _plan(d, density)
    for sid in d["order"]:
        a, b = with_["slides"][sid].get("layout") or {}, without["slides"][sid].get("layout") or {}
        assert a.get("id") == b.get("id") and a.get("fit") == b.get("fit"), sid
        assert not a.get("fit", {}).get("answer_notes")
    if density == "detailed":   # nothing leaves a slide at 16:9 detailed but the cover's held lines
        for sid in d["order"]:
            s = with_["slides"][sid]
            assert not any(s["blocks"][m["block"]].get("aside") for m in (s.get("layout") or {}).get("fit", {}).get("moved", [])), sid
    monkeypatch.setattr(less_text, "ON", True)
    lean = _plan(d, "lean")   # density moves words, never rewrites them: the claims are the same at every density, and the blocks too but
    for sid in d["order"]:    # the lean insight's, which says the same words in two blocks (less_text.split_insight)
        a, b = lean["slides"][sid], with_["slides"][sid]
        assert a["claims"] == b["claims"], sid
        if a["type"] == "insight":
            words = lambda s_: sum((_words(x.get("text")) for x in s_["blocks"]), Counter())   # noqa: E731
            assert words(a) == words(b) and b["blocks"][0]["text"] == " ".join(CAND[k] for k in ("observation", "tension", "implication"))
        else:
            assert a["blocks"] == b["blocks"], sid


def test_the_lean_layout_preferences_apply_at_lean_only(on, monkeypatch):
    from deck import profiles
    from deck.run_deck import _recipe_prefs
    p = profiles.load("agency_pitch")
    assert not profiles.validate_profile(p)
    lean = profiles.recipe(p, "pitch", "lean")["layouts"]
    assert lean["insight"] == ["picture_column", "big_statement", "statement_points"] and lean["execution"] == ["execution_visual", "picture_column"]
    for fmt, level in (("pitch", "detailed"), ("pitch", "standard"), ("pitch", None), ("full", "detailed"), ("full", "lean")):
        got = profiles.recipe(p, fmt, level)["layouts"]   # a pitch switched to detailed keeps today's insight and execution layouts
        assert got.get("insight") == ["picture_column", "statement_points"] and "execution" not in got, (fmt, level)   # its picture first, when made
    monkeypatch.setattr(spec, "RECIPES", True)
    assert _recipe_prefs(p, "pitch", "lean")["prefer"]["insight"][:2] == ["picture_column", "big_statement"]
    assert _recipe_prefs(p, "pitch", "detailed")["prefer"]["insight"] == ["picture_column", "statement_points"]
    monkeypatch.setattr(less_text, "ON", False)
    assert profiles.recipe(p, "pitch", "lean")["layouts"]["insight"] == ["picture_column", "statement_points"]   # off means off


def test_a_recipe_lean_cap_wins_over_the_types(on, budgets):
    from deck import profiles
    p = profiles.load("agency_pitch")
    p["recipe"]["density"]["lean"] = {"idea": {"body": 40}, "measurement": {"body": 50}}
    assert not profiles.recipe_errors(p["recipe"], p["spine"])
    assert less_text.lean_body("idea") == 20 and less_text.lean_body("idea", p) == 40
    assert less_text.lean_body("measurement") is None and less_text.lean_body("measurement", p) == 50
    assert layouts._lean_target("idea", {"idea": {"body": 40}}) == 40
    assert profiles.recipe_errors({"density": {"lean": {"idea": {"body": 0}}}}, p["spine"])


# ================================================================================================ render: the notes and the chip
def _render(d: dict, tmp_path, clean=False) -> dict:
    out = tmp_path / ("clean.pptx" if clean else "deck.pptx")
    out.parent.mkdir(parents=True, exist_ok=True)
    render_pptx.render(d, _inp(), out, clean=clean)
    prs = Presentation(str(out))
    return {sid: prs.slides[i].notes_slide.notes_text_frame.text for i, sid in enumerate(d["order"])}


def test_notes_are_grouped_with_the_verbatim_words_and_their_refs(on, budgets, tmp_path, monkeypatch):
    d = _plan(_build(), "lean")
    notes = _render(d, tmp_path)
    sid, idea = _of(d, "idea")
    assert notes[sid].startswith("Why it works:\n- " + HOW)   # what left the slide first, then the slide's own notes
    sid, ins = _of(d, "insight")
    n = notes[sid]
    rest = ins["blocks"][1]["text"]
    assert f"Why it works:\n- {rest} [refs: brief:insight]" in n
    ev = n.split("Evidence:\n", 1)[1].split("\n\n", 1)[0].split("\n")
    assert ev == [f"- {e['text']} [refs: {','.join(e['refs'])}]" for e in EVIDENCE]   # each line verbatim with its refs
    assert n.index("Why it works:") < n.index("Evidence:") < n.index("Slide id")
    sid, rq = _of(d, "real_question")
    bg = (inputs.load(FIX / "brief_object.json").brief.get("background") or {}).get("value")
    assert f"Background:\n- Background: {bg} [refs: brief:background]" in notes[sid]
    sid, au = _of(d, "audience")
    assert "Also:\n" in notes[sid] and f"- {ALSO}" in notes[sid]
    # deck-looks round 3: text is fitted letter by letter (no blanket margin), so the cards sit lower on the slide and moving the second
    # aside too would open a hole over the gate: it stays (layouts' aside-hole rule). Either way it is said once, on the slide or in the notes.
    on_slide = any(TWO_HALVES in str(b.get("text") or "") for b in spec.shown_blocks(au))
    assert on_slide != (f"- {TWO_HALVES}" in notes[sid])
    assert "Moved from the slide:" not in notes[_of(d, "idea")[0]]   # an aside is under its own heading, never twice
    # the checklist's notes check: every moved point is in the notes, one line, verbatim, with its refs
    for s_id in d["order"]:
        for t, refs in layouts.moved_texts(d["slides"][s_id]):
            assert layouts.moved_line(t, refs) in notes[s_id], (s_id, t)


def test_a_clean_export_keeps_the_words_and_drops_the_agency_lines(on, budgets, tmp_path):
    d = _plan(_build(), "lean")
    notes = _render(d, tmp_path, clean=True)
    sid, _ = _of(d, "insight")
    assert "Evidence:\n- " + EVIDENCE[0]["text"] in notes[sid] and "[refs:" not in notes[sid] and "Slide id" not in notes[sid]


def test_the_legal_line_and_the_answer_are_in_the_notes(on, budgets, tmp_path):
    for density in ("lean", "detailed"):
        d = _plan(_build(), density)
        sid, ex = _of(d, "execution")
        notes = _render(d, tmp_path)[sid]
        assert f"Also:\n" in notes and f"- {GUARD}" in notes   # the guardrail is never copy, at any density
        assert all(GUARD not in ln for b in ex["blocks"] if b["kind"] == "copy" for ln in b["lines"])
        assert (f"- {ANSWER}" in notes) == (density == "lean")   # the answer is the presenter's line only at lean
        shown = less_text.shown(ex, spec.shown_blocks(ex))
        assert next(b for b in shown if b["kind"] == "copy")["answer"] == ("" if density == "lean" else ANSWER)


def test_the_web_chip_counts_the_words_in_the_notes(on, budgets, tmp_path):
    d = _plan(_build(), "lean")
    views = {v["id"]: v for v in render_web.slide_views(d, _inp(), None, tmp_path)}
    sid, _ = _of(d, "idea")
    n = len(HOW.split())
    assert less_text.moved_words(d["slides"][sid]) == n
    assert f'data-notes-words="{n}"' in views[sid]["html"] and f"{n} words in the notes" in views[sid]["html"]
    assert views[sid]["notes"].startswith("Why it works:\n- " + HOW)
    still = next(x for x in d["order"] if not (d["slides"][x].get("layout") or {}).get("fit", {}).get("moved") and d["slides"][x]["type"] != "execution")
    assert "notes-chip" not in views[still]["html"]   # nothing moved, no chip
    cover = d["order"][0]
    if d["slides"][cover]["layout"]["fit"]["moved"]:   # the cover's held placeholder lines count too: Review sees them in the notes
        assert f'data-notes-words="{less_text.moved_words(d["slides"][cover])}"' in views[cover]["html"]
    clean = {v["id"]: v for v in render_web.slide_views(d, _inp(), None, tmp_path, clean=True)}
    assert "notes-chip" not in clean[sid]["html"]   # a review aid, never in a clean file
    detailed = {v["id"]: v for v in render_web.slide_views(_plan(_build(), "detailed"), _inp(), None, tmp_path)}
    assert "notes-chip" not in detailed[sid]["html"]


# ================================================================================================ the work with no picture: #265's mock-up
def test_a_no_picture_execution_is_still_a_typographic_mockup(on, budgets, monkeypatch, tmp_path):
    monkeypatch.setattr(spec, "MOCKUPS", True)
    monkeypatch.setattr(spec, "GRAPHICS", True)
    from deck import profiles
    from deck.run_deck import _recipe_prefs
    monkeypatch.setattr(spec, "RECIPES", True)
    d = _build()
    prefs = {"density": "lean", **_recipe_prefs(profiles.load("agency_pitch"), "pitch", "lean")}
    assert prefs["prefer"]["execution"][0] == "execution_visual"   # the work is picture-led at lean when a picture is ready
    planned, _i, _p = layouts.plan(d, prefs=prefs)
    sid, ex = _of(planned, "execution")
    assert ex["layout"]["id"] != "execution_visual"   # no picture ready: the picture-led layout is not taken
    out = tmp_path / "deck.pptx"
    render_pptx.render(planned, _inp(), out)
    rep = graphics.report(planned, None, out)
    mock = next(m for m in rep["mockups"] if m["slide"] == sid)
    assert mock["typographic"] is True and mock["picture"] is False   # a designed typographic ad, never a 'to come' frame


def test_the_insight_label_says_the_evidence_is_in_the_notes_only_when_it_is(on, budgets):
    label = lambda d: next(b["text"] for b in less_text.shown(_of(d, "insight")[1], spec.shown_blocks(_of(d, "insight")[1]))   # noqa: E731
                           if b.get("basis") == "meta")
    assert label(_plan(_build(), "lean")) == spec.INSIGHT_LABEL_NOTES
    assert label(_plan(_build(), "detailed")) == spec.INSIGHT_LABEL


def test_reframe_closes_up_when_its_notes_row_moves(on, budgets, tmp_path):
    """The real question's Background row in the notes leaves reframe with no foot row: it sets the question and its line side by side
    (7/12, 5/12, a rule between) instead of leaving the foot empty, so the hole guard has nothing to keep."""
    d = _plan(_build(), "lean")
    sid, rq = _of(d, "real_question")
    R = render_pptx.Renderer(d, None)
    kept = {**{k: v for k, v in rq.items() if k != "layout"}}
    kept["blocks"] = spec.shown_blocks(kept)
    moved = {**rq, "blocks": spec.shown_blocks(rq)}
    assert not any(b["kind"] == "kv" for b in moved["blocks"])
    hole = R.hole_estimate(moved, "reframe")
    assert hole is not None and hole <= spec.HOLE_GATE * less_text.HOLE_MARGIN and hole <= R.hole_estimate(kept, "reframe") + 0.02
    views = {v["id"]: v for v in render_web.slide_views(d, _inp(), None, tmp_path)}
    assert "rf-open" in views[sid]["html"]


@pytest.mark.parametrize("fmt,size", [("full", None), ("pitch", "a4")])
def test_full_and_a4_asked_for_at_lean_keep_the_detailed_text(on, budgets, fmt, size):
    """Owner decision 7: a leave-behind (format full, or A4) keeps the detailed text whatever density it was asked for: nothing moves to
    the notes for less-text, the insight is not split, no answer leaves the work, and the recipe's lean layouts do not apply."""
    from deck import profiles
    d = _build(fmt=fmt)
    if size:
        d["meta"].setdefault("preferences", {})["size"] = {"canvas": size, "source": "person"}
    d["meta"].setdefault("preferences", {})["density"] = {"level": "lean", "source": "person"}
    assert not less_text.lean_applies(d, "lean") and less_text.split_insight(d, "lean") == 0
    _, ins = _of(d, "insight")
    assert ins["blocks"][0]["text"] == " ".join(CAND[k] for k in ("observation", "tension", "implication"))
    planned, _i, _p = layouts.plan(d, prefs={"density": "lean"})
    for sid in planned["order"]:
        s = planned["slides"][sid]
        fit = (s.get("layout") or {}).get("fit") or {}
        assert not fit.get("answer_notes"), sid
        assert not any(s["blocks"][m["block"]].get("aside") for m in fit.get("moved", [])), sid
    assert profiles.recipe(profiles.load("agency_pitch"), fmt, "lean" if less_text.lean_applies(d, "lean") else None)["layouts"]["insight"] == ["picture_column", "statement_points"]
