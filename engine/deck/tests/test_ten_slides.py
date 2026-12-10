"""The ten-slide cap and the reserve (spec.RESERVE, owner decision 2026-12-05): a pitch presents at most spec.PRESENT_MAX slides unless the
person asks for more; what would have been backup slides is written as data (deck["reserve"], reserve.json), never built behind an
Appendix divider; a slide is built from the reserve on request; presenting past the cap is a pitch_length error.

The suite runs with DECK_RESERVE=0 (conftest: the old goldens hold the Appendix); every test here turns the cap on itself. Offline,
invented fixtures only (Lumen Water, the type fixtures, the Lumen frames demo). Run from ``engine/``.
"""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from deck import assemble, inputs, less_text, profiles, spec, validate

HERE = Path(__file__).parent
BRIEF = HERE / "fixtures" / "lumen_water"
TYPES = HERE / "fixtures" / "types"
FILES = {"a0": "a0_intake.json", "a": "a_requirements.json", "b": "b_storyline.json", "c": "c_territories.json",
         "d": "d_idea.json", "i": "i_investor.json"}


#: The production flags other than the cap. The counts below (16 presented before the cap, the type caps, the reserve's contents) were made with only
#: the cap in play; the other production flags (show the work, pitch ready, less text, recipes, ...) merge and move slides themselves, so each test pins
#: them off and turns the cap on itself. ``test_with_every_production_flag_on_...`` at the end holds the whole production build to the cap.
_OTHER_FLAGS = ("LOOK_V3", "RECIPES", "GRAPHICS", "FINISH", "BRIEF_GAPS", "PITCH_READY", "SHOW_WORK", "PICTURE_PLAN", "MOCKUPS", "AUTOPICK")


@pytest.fixture(autouse=True)
def _cap_alone(request, monkeypatch):
    if "every_production_flag" in request.node.name:
        return
    for flag in _OTHER_FLAGS:
        monkeypatch.setattr(spec, flag, False)
    monkeypatch.setattr(less_text, "ON", False)


@pytest.fixture
def cap_on(monkeypatch):
    monkeypatch.setattr(spec, "RESERVE", True)


def _st(folder: Path) -> dict:
    return {k: json.loads((folder / f).read_text()) for k, f in FILES.items() if (folder / f).exists()}


def _inp(prompt: str = ""):
    """The Lumen Water brief (not a sketch), plus an optional prompt."""
    return inputs.load(BRIEF / "brief_object.json", prompt_text=prompt)


def _build(inp=None, **kw):
    return assemble.build(inp or _inp(), _st(BRIEF), client="Lumen Water", project="National awareness campaign", **kw)


def _types(deck) -> list:
    return [deck["slides"][x]["type"] for x in deck["order"]]


def _presented(deck) -> list:
    return validate.presented(deck)


def _type_inputs(pid: str, long_doc: bool = True):
    inp = inputs.load(None, prompt_text=(TYPES / pid / "prompt.txt").read_text().strip())
    if long_doc:   # a document of real length: not a sketch, so the type's own length (and the buyer's limit) is read
        inp.docs = {"pack": {"name": "Pack", "text": "x " * spec.SKETCH_DOC_CHARS, "pages": 1}}
    return inp


def _type_build(pid: str, inp=None, st=None, **kw):
    p = profiles.load(pid)
    builder = assemble.build_investor if p["kind"] == "investor" else assemble.build
    inp = inp or _type_inputs(pid)
    return builder(inp, st or _st(TYPES / pid), client="Fixture Client", project="Fixture Project", profile=p, **kw), inp


# ---------------------------------------------------------------- the default: at most ten, the rest as data

def test_the_switch_is_on_by_default(monkeypatch):
    """DECK_RESERVE is a production default like the other deck switches: unset means on, 0 means the old Appendix build."""
    monkeypatch.delenv("DECK_RESERVE", raising=False)
    assert spec.flag_on("DECK_RESERVE")
    monkeypatch.setenv("DECK_RESERVE", "0")
    assert not spec.flag_on("DECK_RESERVE")
    assert spec.PRESENT_MAX == spec.SKETCH_MAX_SLIDES == 10 and spec.PRESENT_CEILING == 15


def test_a_pitch_presents_at_most_ten_and_holds_the_rest_as_data(monkeypatch):
    """The Lumen pitch presents 16 with an Appendix of backup slides before the cap; with it, 10 are presented, no Appendix divider or
    backup slide is built, and every slide that left the story is a reserve item (nothing is lost)."""
    monkeypatch.setattr(spec, "RESERVE", False)
    old = _build()
    assert len(_presented(old)) == 16 and "appendix" in _types(old)
    monkeypatch.setattr(spec, "RESERVE", True)
    deck = _build()
    pres = _presented(deck)
    assert len(pres) == spec.PRESENT_MAX == 10
    assert "appendix" not in _types(deck)   # no divider, no To supply divider
    assert _types(deck)[len(pres):] == [t for t in _types(deck)[len(pres):] if t in ("requirement_trace", "appendix_sources")]
    movable = deck["meta"]["present"].pop("movable")   # deck-lineup-ui: each presented slide but the cover can be moved out, by its id
    assert deck["meta"]["present"] == {"target": 10, "limit": 15, "default": 10, "ceiling": 15, "source": "the deck aims at 10",
                                       "limit_source": "a deck never presents more than 15", "presented": 10, "reserved": len(deck["reserve"])}
    assert set(movable) <= set(deck["order"][:10]) and deck["order"][0] not in movable and len(movable) >= 5
    held = [it["type"] for it in deck["reserve"]]
    content = lambda d: sorted(d["slides"][x]["type"] for x in d["order"] if d["slides"][x]["type"] not in ("appendix", "requirement_trace", "appendix_sources"))
    assert sorted(content(deck) + held) == content(old)   # every slide the old build held is presented or in the reserve


def test_each_reserve_item_carries_what_it_needs_to_be_built(cap_on):
    """Each item: id, type, title, why it was held back (a code and words), the evidence refs, the requirements it answers, its place in the
    story, and the whole slide; the refs are the slide's own, so every number in it still traces to its source."""
    deck = _build()
    assert deck["reserve"]
    for it in deck["reserve"]:
        assert set(it) == {"id", "type", "title", "held", "why", "refs", "requirements", "place", "slide"}
        assert it["id"].startswith(f"rv-{it['type']}-") and it["type"] == it["slide"]["type"] and it["title"] == it["slide"]["title"]
        assert it["held"] in assemble.RESERVE_WHY and it["why"] and "{" not in it["why"]
        assert it["refs"] == assemble.slide_refs(it["slide"]) and it["requirements"] == it["slide"].get("requirements", [])
        assert 1 <= it["place"] <= len(_presented(deck))
    assert {"backup", "over_cap"} <= {it["held"] for it in deck["reserve"]}
    assert any(it["refs"] for it in deck["reserve"])
    assert len({it["id"] for it in deck["reserve"]}) == len(deck["reserve"])


def test_reserve_ids_are_the_same_on_the_next_build(cap_on):
    """A person asks for a slide by the id the last build gave it: the same stages give the same ids."""
    assert [it["id"] for it in _build()["reserve"]] == [it["id"] for it in _build()["reserve"]]


def test_the_reserve_still_passes_the_number_checks(cap_on):
    """The reserve is validated as the backup was: its numbers and refs are checked (an invented figure is still a numbers_trace error,
    named by its reserve id), but it is never shown, so no on-screen check reads it; a requirement it answers is still mapped."""
    deck = _build()
    inp = _inp()
    assert validate.summary(validate.run(deck, inp))["pass"]
    it = deck["reserve"][0]
    it["slide"]["blocks"].append({"kind": "text", "text": "Sales rose 4817 percent", "basis": "sourced", "refs": []})
    found = [f for f in validate.run(deck, inp) if f["slide"] == it["id"]]
    assert {f["check"] for f in found} >= {"numbers_trace", "source_required"} and all(f["level"] == "error" for f in found if f["check"] == "numbers_trace")
    it["slide"]["blocks"].append({"kind": "text", "text": "[Agency] to confirm the date"})
    assert not [f for f in validate.run(deck, inp, audience="client") if f["slide"] == it["id"] and f["check"] == "internal_leak"]


def test_a_requirement_answered_only_in_the_reserve_is_still_mapped(cap_on):
    """requirement_map reads the reserve as it read the backup: moving a slide to the reserve never makes its requirement unanswered."""
    deck = _build()
    held = {r for it in deck["reserve"] for r in it["requirements"]}
    shown = {r for x in deck["order"] for r in deck["slides"][x].get("requirements", [])}
    assert held - shown   # the fixture has one that only a reserve slide answers
    assert not [f for f in validate.run(deck, _inp()) if f["check"] == "requirement_map"]


def test_a_full_deck_has_no_reserve(cap_on):
    """Format full (a leave-behind) is every slide in story order: no cap, no reserve."""
    deck = _build(fmt="full")
    assert "reserve" not in deck and "present" not in deck["meta"] and len(deck["order"]) > 10


# ---------------------------------------------------------------- asking for more

def test_asking_for_more_raises_the_target_never_past_fifteen(cap_on):
    """A request's max_slides replaces the ten as the target; a deck that has more to present presents up to it, and it validates. An ask
    past 15 is held to 15 with a note. The Lumen deck has 16 slides, 3 of them only 'to supply' cards (package 4: those wait in the reserve),
    so it has 13 to give: asked for 12 it presents 12, asked for 14 or 40 it presents all 13."""
    deck = _build(present={"max_slides": 12})
    assert len(_presented(deck)) == 12 and deck["meta"]["present"]["target"] == 12 and deck["meta"]["present"]["asked"] == 12
    assert not [f for f in validate.run(deck, _inp()) if f["check"] == "pitch_length"]
    more = _build(present={"max_slides": 14})
    assert len(_presented(more)) == 13 and more["meta"]["present"]["target"] == 14
    assert sorted(it["held"] for it in more["reserve"] if it["held"] == "to_supply") == ["to_supply"] * 3
    most = _build(present=assemble.check_present_ask(40))
    assert len(_presented(most)) == 13 and most["meta"]["present"]["target"] == 15 and "never presents more than 15" in most["meta"]["present"]["note"]
    assert len(_presented(_build(present={"max_slides": 8}))) == 8   # fewer is an ask too
    short = _build(present={"max_slides": 6})   # but the spine (cover, objective, insight, idea...) never leaves; a placeholder-only
    F = [f for f in validate.run(short, _inp()) if f["check"] in ("pitch_length", "pitch_cap")]   # spine slide waits in the reserve (package 4):
    assert len(_presented(short)) == 7 and short["meta"]["present"]["why"].startswith("7 slides cannot move")   # past the target, a warning that says why
    assert [(f["check"], f["level"]) for f in F] == [("pitch_cap", "warn")] and "7 slides cannot move" in F[0]["message"]
    assert not [x for x in _presented(short) if assemble._unfilled(short["slides"][x])]


def test_a_length_in_the_persons_own_words_is_an_ask():
    """'A 14-slide deck' in the prompt sets the target at 14, '20 slides' is held to 15 with a note; a limit the buyer, the brief or a
    document states is a lower ceiling no ask passes; a hard type's own max (a credentials deck's 14) too; nothing stated: aim at 10,
    never past 15."""
    L = lambda n, src: {"max_slides": n, "minutes": 30, "source": src}
    def cap(*a):
        p = assemble.present_cap(*a)
        return p["target"], p["limit"]
    assert cap(L(18, "profile")) == (10, 15)
    assert cap(L(14, "the prompt's stated limit")) == (14, 15)
    over = assemble.present_cap(L(20, "the prompt's stated limit"))
    assert (over["target"], over["limit"]) == (15, 15) and over["note"] == "20 slides were asked for: a deck never presents more than 15"
    assert cap(L(8, "the buyer's stated limit")) == (8, 8)
    assert cap(L(20, "the buyer's stated limit")) == (10, 15)
    assert assemble.present_cap(L(8, "the buyer's stated limit"), {"max_slides": 14}) == {
        "target": 8, "limit": 8, "default": 10, "ceiling": 15, "source": "the buyer's stated limit", "limit_source": "the buyer's stated limit", "asked": 14}
    assert cap(L(18, "profile"), {"max_slides": 15}, profiles.load("tender_response")) == (15, 15)   # its own 18 is past the ceiling
    assert cap(L(14, "profile"), {"max_slides": 15}, profiles.load("credentials")) == (14, 14)
    assert cap(L(18, "profile"), {"max_slides": 15}, profiles.load("agency_pitch")) == (15, 15)
    assert cap(L(10, "a sketch: built from a short prompt alone"), {"max_slides": 12}) == (12, 15)


def test_the_ask_is_checked():
    """max_slides is a whole number of at least 3, held to 15 above it (the number asked is kept for the note); add lists reserve ids.
    Anything else is refused before any build."""
    assert assemble.check_present_ask(12, ["rv-audience-ca00d001"]) == {"max_slides": 12, "add": ["rv-audience-ca00d001"]}
    assert assemble.check_present_ask(31) == {"max_slides": 15, "held_from": 31} and assemble.check_present_ask(15) == {"max_slides": 15}
    assert assemble.check_present_ask() == {}
    for bad in (2, 0, -4, "12", True, 12.0):
        with pytest.raises(assemble.ReserveError):
            assemble.check_present_ask(bad)
    for bad in (["s03"], ["rv-Audience-1234"], "rv-audience-ca00d001", [3]):
        with pytest.raises(assemble.ReserveError):
            assemble.check_present_ask(None, bad)


# ---------------------------------------------------------------- past the target a warning, past the ceiling an error

def test_past_the_target_warns_and_past_the_ceiling_is_an_error(cap_on):
    """Past the target (10) a pitch_cap warning; past the limit in force (15, or a lower buyer's or type's limit) a pitch_length ERROR;
    without the reserve the same story length was neither."""
    deck = _build()
    assert not [f for f in validate.run(deck, _inp()) if f["check"] == "pitch_length"]
    level = lambda: [(f["check"], f["level"], f["message"]) for f in validate.run(deck, _inp()) if f["check"] in ("pitch_length", "pitch_cap")]
    deck["meta"]["present"]["target"] = 8
    assert [x[:2] for x in level()] == [("pitch_cap", "warn")] and "aims at 8" in level()[0][2]
    deck["meta"]["present"].update(limit=9, limit_source="the buyer's stated limit")
    assert [x[:2] for x in level()] == [("pitch_length", "error")] and "never presents more than 9 (the buyer's stated limit)" in level()[0][2]
    del deck["meta"]["present"]
    assert not [f for f in validate.run(deck, _inp()) if f["check"] == "pitch_length" and f["level"] == "error"]


# ---------------------------------------------------------------- build on request

def test_a_slide_asked_for_is_built_into_the_deck(cap_on):
    """add: the reserve item becomes a presented slide at its place (before the ask that ends the story), the cap rises by one for it,
    it leaves the reserve, and it is checked like any presented slide (its word budget counts; the sources list its refs)."""
    base = _build()
    it = next(i for i in base["reserve"] if i["held"] == "over_cap" and i["refs"])
    deck = _build(present={"add": [it["id"]]})
    pres = _presented(deck)
    titles = [deck["slides"][x]["title"] for x in pres]
    assert len(pres) == 11 and it["title"] in titles and titles.index(it["title"]) == it["place"]
    assert deck["slides"][pres[-1]]["type"] in ("next_step", "ask", "close", "investment")
    assert deck["meta"]["present"]["target"] == 11 and deck["meta"]["present"]["added"] == [{"id": it["id"], "type": it["type"], "title": it["title"]}]
    assert it["id"] not in {i["id"] for i in deck["reserve"]} and len(deck["reserve"]) == len(base["reserve"]) - 1
    F = validate.run(deck, _inp())
    assert validate.summary(F)["pass"] and not [f for f in F if f["check"] == "pitch_length"]
    sid = pres[titles.index(it["title"])]
    deck["slides"][sid]["blocks"].append({"kind": "text", "text": " ".join(["word"] * 200), "basis": "proposal"})
    assert [f for f in validate.run(deck, _inp()) if f["check"] == "word_budget" and f["slide"] == sid]   # a presented slide: the budget holds
    rows = lambda d: [r for x in d["order"] if d["slides"][x]["type"] == "appendix_sources" for b in d["slides"][x]["blocks"] for r in b.get("rows", [])[1:]]
    assert len(rows(deck)) >= len(rows(base)) and set(map(str, rows(base))) <= set(map(str, rows(deck)))   # the Sources list now covers the built slide too


def test_an_id_the_reserve_does_not_hold_or_past_the_ceiling_is_refused(cap_on):
    with pytest.raises(assemble.ReserveError, match="not in this deck's reserve"):
        _build(present={"add": ["rv-audience-00000000"]})
    full = _build(present={"max_slides": 15})   # 13 presented (all it has to give) and 3 waiting to be filled: 16 is past the ceiling
    blanks = [it["id"] for it in full["reserve"] if it["held"] == "to_supply"]
    assert len(_presented(full)) == 13 and len(blanks) == 3
    assert len(_presented(_build(present={"max_slides": 15, "add": blanks[:2]}))) == 15   # a person may ask for a placeholder: it is built in
    with pytest.raises(assemble.ReserveError, match="never more than 15"):
        _build(present={"max_slides": 15, "add": blanks})


# ---------------------------------------------------------------- the types: mandatory requirements, scored criteria, investor gaps

def test_a_tender_keeps_its_mandatory_and_scored_answers_presented(cap_on):
    """The cover and each mandatory requirement's only presented slide count toward the target and never leave the story; a scored
    criterion's only answer is brought back from behind the divider (the buyer scores the deck, not the reserve). When that holds the
    story past the target, the build goes past it (never past 15), says why, and pitch_length is a warning, not an error."""
    st = _st(TYPES / "tender_response")   # a buyer-mandatory requirement only the timeline answers (a slide the trim moves first)
    st["a"]["requirements"].append({"id": "r_m1", "kind": "mandatory", "text": "Show the delivery timeline", "ref": "prompt:4", "homes": ["timeline"]})
    deck, inp = _type_build("tender_response", st=st)
    pres = [deck["slides"][x] for x in _presented(deck)]
    assert "timeline" in [x["type"] for x in pres]
    assert pres[0]["type"] == "title" and "measurement" in [x["type"] for x in pres]
    mandatory = {r["id"] for r in deck["requirements"].values() if r["kind"] == "mandatory"}
    shown = {r for x in pres for r in x.get("requirements", [])}
    assert mandatory and not {r for it in deck["reserve"] for r in it["requirements"] if r in mandatory} - shown   # never answered only in the reserve
    F = validate.run(deck, inp)
    team = next(it for it in deck["reserve"] if it["type"] == "team")   # the fixture's team slide is only 'to supply' cards: it waits (package 4)
    assert team["held"] == "to_supply" and "team" not in [x["type"] for x in pres]
    assert [f["message"].split("'")[1] for f in F if f["check"] == "criteria_map"] == ["Team and personnel"]   # every other criterion is presented
    top = deck["meta"]["needs_you"][0]   # owner decision 3: the deck is not held back; the unanswered criterion is the top line of what needs you
    assert top["kind"] == "criterion" and "Team and personnel" in top["text"] and "supply the team" in top["text"] and top["reserve"] == team["id"]
    pr = deck["meta"]["present"]   # type-flows: the tender's own line-up (its alternatives fill the room) now fits the target with all of the above
    assert pr["target"] == 10 and pr["limit"] == 15 and len(pres) == 10
    assert not [f for f in F if f["check"] in ("pitch_length", "pitch_cap") and f["level"] == "error"]
    asked, inp2 = _type_build("tender_response", st=st, present={"max_slides": len(pres)})
    assert {f["check"] for f in validate.run(asked, inp2) if f["level"] == "error"} == {"criteria_map"}   # only the criterion that waits for a person
    filled, inp3 = _type_build("tender_response", st=st, present={"max_slides": len(pres) + 1, "add": [team["id"]]})
    assert validate.summary(validate.run(filled, inp3))["pass"]   # asked for, the team slide is built in and every criterion is answered


def test_an_investor_gap_waiting_in_the_reserve_still_gets_its_question(cap_on):
    """investor_gaps reads the reserve: a why_now slide with no source waits there, and its question card is still asked."""
    st = _st(TYPES / "investor_seed")
    st["i"].setdefault("sections", []).append({"type": "why_now", "title": "Why now", "points": [{"text": "The market is moving"}]})
    deck = assemble.build_investor(_type_inputs("investor_seed"), st, client="Fixture Client", project="Fixture Project",
                                   profile=profiles.load("investor_seed"))
    assert "why_now" in [it["type"] for it in deck["reserve"]] and "why_now" in assemble.investor_gaps(deck)


# ---------------------------------------------------------------- one presented cut in every output

def _reserve_deck():
    """The Lumen pitch with the cap and the coverage table asked for: ten presented, then (no Appendix divider) the coverage table and the
    sources. The needs-a-person list is data (meta.needs_you), never a slide."""
    from deck import pitch_ready
    deck = _build(present={"add": [assemble.COVERAGE_ID]})
    pitch_ready.needs_person(deck, ["Who presents, and the date"])
    pres = validate.presented(deck)
    behind = [deck["slides"][x] for x in deck["order"][len(pres):]]
    assert len(pres) == deck["meta"]["present"]["presented"] == 10 and "appendix" not in _types(deck)
    assert behind and behind[0]["type"] == "requirement_trace" and {"requirement_trace", "appendix_sources"} == {x["type"] for x in behind}
    assert "needs_person" not in [x.get("role") for x in deck["slides"].values()]
    return deck, pres


def test_every_slide_past_the_presented_story_is_hidden_in_the_pptx(cap_on, tmp_path):
    """With the reserve there is no Appendix divider, so the old cut (hide from the first 'appendix' slide on) hid nothing and the client PDF
    carried the needs-a-person list, the trace and the sources. Now the pptx hides exactly the slides validate.presented leaves out."""
    from pptx import Presentation

    from deck import render_pptx
    deck, pres = _reserve_deck()
    render_pptx.render(deck, _inp(), tmp_path / "deck.pptx")
    shown = [sl._element.get("show") != "0" for sl in Presentation(str(tmp_path / "deck.pptx")).slides]
    assert shown == [sid in pres for sid in deck["order"]] and sum(shown) == deck["meta"]["present"]["presented"]
    assert len(deck["order"]) > len(pres)   # nothing was deleted: the slides behind the cut stay in the file


def test_the_web_deck_and_the_hyperframes_show_stop_at_the_same_cut(cap_on, tmp_path):
    """The web deck's story is S[0..M), M the first slide marked data-cut (the first slide validate.presented leaves out); the HyperFrames
    show holds the presented slides only, the rest in its appendix branch."""
    import re

    from deck import render_hyperframes, render_web
    deck, pres = _reserve_deck()
    html = render_web.render(deck, _inp(), tmp_path / "deck.html").read_text()
    ids = re.findall(r'<section class="slide[^"]*" id="(s\d+)"', html)
    cut = re.findall(r'<section class="slide[^"]*" id="(s\d+)"[^>]*\sdata-cut[\s>]', html)
    assert ids == deck["order"] and cut == [deck["order"][len(pres)]]
    assert "s.hasAttribute('data-cut')" in html and "t-appendix')));" not in html
    _, island, _ = render_hyperframes.build(deck, _inp())
    assert [s["sceneId"] for s in island["slides"]] == pres
    assert [s["sceneId"] for s in island["slideSequences"][0]["slides"]] == deck["order"][len(pres):]


def test_the_export_scrub_and_the_app_read_the_same_cut(cap_on):
    """export_clean.scrub keeps a card a person fills on a slide behind the cut (it is not presented); the app's order is the presented
    story and the slides behind it are its appendix ids."""
    from deck import export_clean, run_state
    deck, pres = _reserve_deck()
    need = deck["order"][len(pres)]   # the first slide behind the cut (the coverage table)
    deck["slides"][need]["blocks"].append({"kind": "text", "text": "To confirm: the venue for the launch", "human": True})
    export_clean.scrub(deck)
    assert any(b.get("human") for b in deck["slides"][need]["blocks"])
    moved = [x["text"] for x in deck["meta"].get("needs_you") or [] if x["kind"] == "open_point"]
    assert not [t for t in moved if "venue for the launch" in t]   # the card stayed: it was not moved to the open items as a presented one
    assert not [x for x in deck["order"] if deck["slides"][x]["title"].startswith(export_clean.OPEN_TITLE)]   # the reserve rule: open points are data, no slide
    ad = run_state.app_deck(deck)
    assert ad["order"] == pres and ad["appendix_ids"] == deck["order"][len(pres):]


@pytest.mark.skipif(not any(__import__("shutil").which(c) or Path(c).exists() for c in ("soffice", "/Applications/LibreOffice.app/Contents/MacOS/soffice"))
                    or not __import__("shutil").which("pdfinfo"), reason="LibreOffice or pdfinfo is not on this machine")
def test_the_pdf_has_one_page_per_presented_slide(cap_on, tmp_path):
    """LibreOffice skips hidden slides: the client PDF has exactly meta.present.presented pages."""
    import subprocess

    from deck import render_pptx, run_deck
    deck, pres = _reserve_deck()
    render_pptx.render(deck, _inp(), tmp_path / "deck.pptx")
    run_deck.to_pdf(tmp_path / "deck.pptx", tmp_path)
    info = subprocess.run(["pdfinfo", str(tmp_path / "deck.pdf")], check=True, capture_output=True, text=True).stdout
    assert int(next(ln.split()[-1] for ln in info.splitlines() if ln.startswith("Pages:"))) == len(pres) == deck["meta"]["present"]["presented"]


# ---------------------------------------------------------------- the CLI and the server

def test_run_deck_writes_the_reserve_and_builds_a_slide_on_request(cap_on, demo_stages, build_demo, tmp_path):
    """run_deck writes reserve.json beside deck.json; --add-slide ID builds that slide into the next build; an unknown id and a slide count
    out of bounds are refused (no deck)."""
    st = tmp_path / "st"
    import shutil
    shutil.copytree(demo_stages, st)
    out = build_demo(st, tmp_path / "one", "--until", "deck")
    deck = json.loads((out / "deck.json").read_text())
    rv = json.loads((out / "reserve.json").read_text())
    assert rv["reserve"] == deck["reserve"] and rv["present"] == deck["meta"]["present"] == {**rv["present"], "target": 10, "limit": 15}
    assert len(validate.presented(deck)) == rv["present"]["presented"] and "appendix" not in [deck["slides"][x]["type"] for x in deck["order"]]
    assert not [f for f in json.loads((out / "validation.json").read_text()) if f["check"] == "pitch_length" and f["level"] == "error"]   # 3 asked routes: 11, a warning
    pick = rv["reserve"][0]
    out2 = build_demo(st, tmp_path / "two", "--until", "deck", "--add-slide", pick["id"])
    deck2 = json.loads((out2 / "deck.json").read_text())
    assert pick["title"] in [deck2["slides"][x]["title"] for x in validate.presented(deck2)]
    assert pick["id"] not in [i["id"] for i in json.loads((out2 / "reserve.json").read_text())["reserve"]]
    with pytest.raises(SystemExit, match="not in this deck's reserve"):
        build_demo(st, tmp_path / "three", "--until", "deck", "--add-slide", "rv-idea-00000000")
    with pytest.raises(SystemExit, match="max_slides"):
        build_demo(st, tmp_path / "four", "--until", "deck", "--max-slides", "2")
    out5 = build_demo(st, tmp_path / "five", "--until", "deck", "--max-slides", "40")   # held to 15, said
    assert json.loads((out5 / "reserve.json").read_text())["present"]["note"] == "40 slides were asked for: a deck never presents more than 15"
    assert not (tmp_path / "three" / "deck.json").exists() and not (tmp_path / "four" / "deck.json").exists()


def test_the_server_passes_the_ask_and_refuses_a_bad_one(tmp_path, monkeypatch):
    """inputs.max_slides and inputs.add_slides reach the engine as --max-slides and --add-slide; a bad value is a 400 before any run."""
    from test_server import FERN, INPUTS

    from deck import server as srv
    cfg = srv.Settings({"NAPKIN_DECK_DATA": str(tmp_path / "runs"), "NAPKIN_DECK_REPLAY": str(FERN / "stages"), "NAPKIN_DECK_PORT": "0"})
    s = srv.Server(cfg)
    d = srv.Doc(tmp_path / "doc", "doc")
    d.folder = tmp_path / "doc" / "k"
    seen = []
    monkeypatch.setattr(srv.run_deck, "main", lambda argv: seen.append(list(argv)) or {})
    req = srv.validate_request({"doc": "doc", "inputs": {**INPUTS, "max_slides": 12, "add_slides": ["rv-audience-ca00d001"]}, "mode": "replay"}, cfg)
    s.call_engine(d, req, None)
    argv = seen[0]
    assert argv[argv.index("--max-slides") + 1] == "12" and argv[argv.index("--add-slide") + 1] == "rv-audience-ca00d001"
    s.call_engine(d, srv.validate_request({"doc": "doc", "inputs": INPUTS, "mode": "replay"}, cfg), None)
    assert not {"--max-slides", "--add-slide"} & set(seen[1])
    assert not srv.run_deck.web_render() and all("--clean-export" in a for a in seen)   # package 6: every download is a clean export, locally too
    for bad in ({"max_slides": 2}, {"max_slides": "ten"}, {"add_slides": ["s04"]}):
        with pytest.raises(srv.Refused):
            srv.validate_request({"doc": "doc", "inputs": {**INPUTS, **bad}, "mode": "replay"}, cfg)


# ---------------------------------------------------------------- regression: two live decks (stages recorded 2026-12-05, names invented)

LIVE = HERE / "fixtures" / "reserve_live"


def _replay_live(name: str, client: str, project: str, tmp_path: Path) -> tuple:
    """Replay a recorded live deck offline, at the PRODUCTION defaults (every DECK_* switch unset, so on, the reserve included), in a
    subprocess so the suite's own switch settings do not apply; stop once the deck is assembled and validated. No key reaches it."""
    import os
    import shutil
    import subprocess
    import sys
    st = tmp_path / name / "stages"
    shutil.copytree(LIVE / name / "stages", st)
    out = tmp_path / name / "out"
    engine = HERE.parents[1]
    env = {k: v for k, v in os.environ.items() if not k.startswith("DECK_") and k not in
           ("ANTHROPIC_API_KEY", "RUNWAYML_API_SECRET", "RUNWAY_API_KEY", "GEMINI_API_KEY", "OPENAI_API_KEY")}
    env.update(PYTHONPATH=str(engine), DECK_SKIP_GUARD="1", BRIEF_TESTS_OFFLINE="1", NAPKIN_DECK_LEDGER=str(tmp_path / "ledger.jsonl"))
    cmd = [sys.executable, "-m", "deck.run_deck", "--prompt-file", str(LIVE / name / "prompt.txt"), "--doc", f"brief={LIVE / name / 'brief.md'}",
           "--stages", str(st), "--client", client, "--project", project, "--agency", "Napkin", "--images", "off", "--out", str(out), "--until", "deck"]
    res = subprocess.run(cmd, check=False, cwd=str(engine), env=env, capture_output=True, text=True, timeout=400)
    assert res.returncode == 0, res.stdout[-2000:] + res.stderr[-2000:]
    return json.loads((out / "deck.json").read_text()), json.loads((out / "validation.json").read_text()), json.loads((out / "reserve.json").read_text())


@pytest.mark.parametrize("name,client,project,gap", [("crumbly", "Crumbly Jack's", "Single bar growth", set()),
                                                     ("fizzwell", "Fizzwell", "Lemon and lime relaunch", {"r20"})])
def test_live_decks_land_within_the_target_and_validate(name, client, project, gap, tmp_path):
    """Both live decks said 'presented 10' yet failed pitch_length at 11 (the needs-a-person list, which the Appendix divider used to come
    before, was counted as presented), message_carried for lines whose only slide the build moved to the reserve, and unknown_ref on a
    reserve slide citing an insight candidate's id ('c1'). Now: the story is at most the target and the list is not counted; a message
    held in the reserve is a warning naming the slide; every reserve ref resolves. The one error left is a stage d gap: a message line
    (r20) that no slide, presented or held, carries. The needs-a-person list and the requirement coverage are data (meta.needs_you,
    coverage.json), never slides behind the story."""
    deck, F, rv = _replay_live(name, client, project, tmp_path)
    pres = validate.presented(deck)
    pr = deck["meta"]["present"]
    assert len(pres) == pr["presented"] <= pr["target"] == 10 and pr["limit"] == 15
    assert "needs_person" not in [deck["slides"][x].get("role") for x in deck["order"]]   # the list is data, never a slide (package 2)
    assert deck["meta"]["needs_you"] and {x["kind"] for x in deck["meta"]["needs_you"]} >= {"cover"}
    assert "requirement_trace" not in [deck["slides"][x]["type"] for x in deck["order"]]   # the coverage is data: not a tender, not asked for
    assert not [f for f in F if f["check"] in ("pitch_length", "pitch_cap")]
    assert not [f for f in F if f["check"] == "unknown_ref" and f["level"] == "error"]   # ('brief:<field>' with no brief object stays a warning, as before)
    held = [f for f in F if f["check"] == "message_carried" and f["level"] == "warn"]
    assert held and all("held in the reserve (rv-" in f["message"] for f in held)
    errs = [f for f in F if f["level"] == "error"]
    lean = [f for f in errs if f["check"] in validate.LEAN_CHECKS]   # package 33: a presented slide over its lean caps, a person's open point
    said = {x.get("slide") for x in deck["meta"]["needs_you"] if x.get("check") == "lean_cap"}
    assert all(f["slide"] in pres for f in lean) and {f["slide"] for f in lean} <= said, "each long slide is presented and on the needs-you list"
    errs = [f for f in errs if f["check"] not in validate.LEAN_CHECKS]
    assert {f["message"].split(":")[0] for f in errs if f["check"] == "message_carried"} == gap and all(f["check"] == "message_carried" for f in errs)
    assert rv["present"] == pr and all(it["refs"] == assemble.slide_refs(it["slide"]) for it in rv["reserve"])
    import jsonschema
    jsonschema.validate(deck, json.loads((HERE.parent / "deck.schema.json").read_text()))   # reserve and meta.present are in the contract
    bad = {**deck, "reserve": [{**rv["reserve"][0], "held": "lost"}]}
    with pytest.raises(jsonschema.ValidationError):
        jsonschema.validate(bad, json.loads((HERE.parent / "deck.schema.json").read_text()))


# ---------------------------------------------------------------- package 2: the tail is data, not slides (clean client file)

def test_under_the_reserve_the_needs_list_and_the_trace_are_data_not_slides(cap_on):
    """A blind judge marked decks down for a 'What still needs a person' slide and trace rows reading 'NOT MAPPED'. Under the reserve rule
    neither is built: every line goes to meta.needs_you (the cover's to-do, the extra lines, each slide held until it is filled, each
    requirement no presented slide answers) and the coverage is meta.requirement_coverage; nothing honest is lost."""
    from deck import pitch_ready
    deck = _build()
    deck["slides"][deck["order"][0]]["notes"] = "To confirm before this is shown: who presents, and the date."
    got = pitch_ready.needs_person(deck, ["Who presents, and the date"])
    assert got and "needs_person" not in [deck["slides"][x].get("role") for x in deck["order"]]
    assert [deck["slides"][x]["type"] for x in deck["order"][len(_presented(deck)):]] == ["appendix_sources"]   # no trace, no list
    assert "NOT MAPPED" not in json.dumps(deck) and pitch_ready.NEEDS_PERSON_TITLE not in json.dumps(deck["slides"])
    need = deck["meta"]["needs_you"]
    texts = [x["text"] for x in need]
    assert "Cover: who presents, and the date" in texts and "Who presents, and the date" in texts
    assert all(set(x) >= {"kind", "text"} and x["kind"] in pitch_ready.NEEDS_KINDS for x in need) and len(texts) == len(set(texts))
    held = [it for it in deck["reserve"] if it["held"] == "to_supply"]
    assert held and all(any(x.get("reserve") == it["id"] and x["kind"] == "held" for x in need) for it in held)
    cov = deck["meta"]["requirement_coverage"]
    assert cov["table_id"] == assemble.COVERAGE_ID and cov["table"] is False
    assert {r["id"] for r in cov["rows"]} == set(deck["requirements"])
    pres = set(_presented(deck))
    for r in cov["rows"]:
        on = [sid for sid in pres if r["id"] in deck["slides"][sid]["requirements"]]
        assert (r["status"] == "answered") == bool(on) or r["status"] == "rule"
        if r["status"] in ("unanswered", "held"):
            assert [x for x in need if x["kind"] == "requirement" and x.get("req") == r["id"]]
    assert any(r["status"] in ("unanswered", "held") for r in cov["rows"])
    before = json.dumps(deck["meta"]["needs_you"])
    pitch_ready.needs_person(deck, ["Who presents, and the date"])
    assert json.dumps(deck["meta"]["needs_you"]) == before   # a second pass adds nothing twice
    import jsonschema
    jsonschema.validate(deck, json.loads((HERE.parent / "deck.schema.json").read_text()))


def test_a_tender_builds_one_coverage_table_of_what_the_story_answers(cap_on):
    """The tender exception: its coverage table is built, listing ONLY the requirements a presented slide answers (every row names its
    slides); the unanswered ones are on meta.needs_you, never printed as unmapped."""
    deck, _ = _type_build("tender_response")
    trace = [deck["slides"][x] for x in deck["order"] if deck["slides"][x]["type"] == "requirement_trace"]
    assert trace and trace[0]["title"] == assemble.COVERAGE_TITLE and deck["meta"]["requirement_coverage"]["table"] is True
    rows = [r for sl in trace for r in sl["blocks"][0]["rows"][1:]]
    answered = {r["text"] for r in deck["meta"]["requirement_coverage"]["rows"] if r["status"] in ("answered", "rule")}
    assert rows and all(r[1].strip() for r in rows) and {r[0] for r in rows} <= answered
    opened = [r for r in deck["meta"]["requirement_coverage"]["rows"] if r["status"] in ("unanswered", "held")]
    assert all(r["text"] not in {x[0] for x in rows} for r in opened)
    assert all([x for x in deck["meta"].get("needs_you") or [] if x.get("req") == r["id"]] for r in opened)


def test_any_deck_builds_the_coverage_table_when_asked(cap_on):
    """--add-slide with the table's id (meta.requirement_coverage.table_id) builds the coverage table; the id passes the ask's check and
    is never refused as an id the reserve does not hold."""
    assert assemble.check_present_ask(add=[assemble.COVERAGE_ID]) == {"add": [assemble.COVERAGE_ID]}
    deck = _build(present={"add": [assemble.COVERAGE_ID]})
    assert "requirement_trace" in _types(deck) and deck["meta"]["requirement_coverage"]["table"] is True
    assert len(_presented(deck)) == 10   # the table is behind the story: it never takes a presented slot


def test_the_sources_page_names_the_clients_brief_and_needs_a_footnote(cap_on):
    """The Sources line of a brief ref reads 'The client's brief' (never the tool or 'engine run'); under the reserve rule a Sources page
    is built only when a presented slide carries a footnote, and the first footnote added later brings it."""
    from deck import pitch_ready
    from deck.refs import BRIEF_SOURCE, Resolver
    inp = _inp()
    assert Resolver(inp, []).source_key("brief:audience")[1] == BRIEF_SOURCE == "The client's brief"
    deck = _build()
    src = [deck["slides"][x] for x in deck["order"] if deck["slides"][x]["type"] == "appendix_sources"]
    assert src and "engine run" not in json.dumps(src)
    bare = _build()
    for sid in bare["order"]:   # no presented slide cites anything
        for b in bare["slides"][sid]["blocks"]:
            b.pop("refs", None)
            for it in b.get("items") or []:
                if isinstance(it, dict):
                    it.pop("refs", None)
        bare["slides"][sid]["claims"] = []
    from deck.refs import Resolver as R_
    assert assemble._sources_slides(bare, R_(inp, list(bare["requirements"].values()))) == []
    bare["order"] = [x for x in bare["order"] if bare["slides"][x]["type"] != "appendix_sources"]
    sid = _presented(bare)[2]
    bare["slides"][sid]["blocks"].append({"kind": "small", "text": "Water use is up", "refs": ["brief:audience"], "basis": "sourced"})
    pitch_ready.refresh_sources(bare, inp)
    page = [bare["slides"][x] for x in bare["order"] if bare["slides"][x]["type"] == "appendix_sources"]
    assert len(page) == 1 and page[0]["blocks"][0]["rows"][1] == ["[1]", BRIEF_SOURCE] and bare["slides"][sid]["footnotes"] == [1]


def test_run_deck_writes_the_coverage_and_the_working_notes(cap_on, demo_stages, build_demo, tmp_path):
    """coverage.json (meta.requirement_coverage with its counts) and working_notes.md (every needs-you item and every requirement no
    presented slide answers) are written beside deck.json under the reserve rule, and removed by a build without it."""
    import shutil
    st = tmp_path / "st"
    shutil.copytree(demo_stages, st)
    out = build_demo(st, tmp_path / "one", "--until", "deck")
    deck = json.loads((out / "deck.json").read_text())
    cov = json.loads((out / "coverage.json").read_text())
    assert cov["rows"] == deck["meta"]["requirement_coverage"]["rows"] and cov["open"] == sum(1 for r in cov["rows"] if r["status"] in ("unanswered", "held"))
    notes = (out / "working_notes.md").read_text()
    assert all(x["text"] in notes for x in deck["meta"].get("needs_you") or [] if x["kind"] != "requirement")   # those: as coverage rows below
    assert all(r["text"] in notes for r in cov["rows"] if r["status"] in ("unanswered", "held")) and cov["open"]
    spec.RESERVE = False
    try:
        build_demo(st, out, "--until", "deck")
    finally:
        spec.RESERVE = True
    assert not (out / "coverage.json").exists() and not (out / "working_notes.md").exists()


# ---------------------------------------------------------------- package 4: a placeholder-only slide waits in the reserve

def test_a_slide_of_only_to_supply_cards_waits_in_the_reserve_and_says_what_it_needs(cap_on):
    """A blind judge counted nine dashed 'TO SUPPLY' boxes and a note to self as a headline. A slide that is only placeholder cards never
    goes in the presented story: it is held as to_supply (with its whole slide, so it can be asked for once filled), its room goes to
    content held for length, and meta.needs_you says what it needs; a written criterion answer that waits names its criterion first."""
    from deck import pitch_ready
    deck = _build()
    pres = [deck["slides"][x] for x in _presented(deck)]
    assert len(pres) == 10 and not [x for x in pres if assemble._unfilled(x)]
    waiting = [it for it in deck["reserve"] if it["held"] == "to_supply"]
    assert waiting and all(assemble._unfilled(it["slide"]) for it in waiting)
    pitch_ready.needs_person(deck)
    assert all(any(x.get("reserve") == it["id"] for x in deck["meta"]["needs_you"]) for it in waiting)
    st = _st(TYPES / "tender_response")
    deck2, _ = _type_build("tender_response", st=st)
    slide = assemble._slide("criterion_answer", "Our case studies need writing before this can be shown.",
                            [{"kind": "bullets", "items": [{"text": spec.PLACEHOLDER_PREFIX + " Supply two transport campaigns with measured results. "
                                                                    "To confirm: which.", "human": True}]}], status="needs_human")
    slide["criterion"] = deck2["scoring"][0]["criterion"]
    S = [{"type": "title", "title": "T", "blocks": [], "status": "drafted", "requirements": []}, slide]
    story, items, _ = assemble.hold_reserve(S, {"target": 10, "limit": 15}, [], {id(x): i for i, x in enumerate(S)}, scoring=deck2["scoring"][:1])
    assert story == S[:1] and [(it["held"], it["type"]) for it in items] == [("to_supply", "criterion_answer")]
    d = {"meta": {"present": {}}, "order": ["s01"], "slides": {"s01": S[0]}, "reserve": items, "scoring": deck2["scoring"][:1]}
    assemble._criteria_needs(d)
    assert d["meta"]["needs_you"][0]["kind"] == "criterion" and "supply two transport campaigns" in d["meta"]["needs_you"][0]["text"]


# ---------------------------------------------------------------- package 5: the closing slide asks the first two things itself

def test_the_close_carries_the_first_two_client_asks_and_no_stale_appendix_note(cap_on, monkeypatch):
    """Under the reserve the client-asks list is data, so the close said only 'answer the questions the brief leaves open' and its note
    cited an appendix list that no longer exists (a judge: 'a vague answer-the-questions close'). Now the close carries the first two
    asks (the rest wait with the list), keeps a stated date as its own row, and its note says where the decision date is asked."""
    from deck import finish
    monkeypatch.setattr(spec, "FINISH", True)
    deck = _build()
    close = next(deck["slides"][x] for x in _presented(deck) if deck["slides"][x]["type"] == "next_step")
    asks = next(it for it in deck["reserve"] if it["held"] == "client_asks")["slide"]["blocks"][0]["items"]
    rows = next(b for b in close["blocks"] if b["kind"] == "bullets")
    texts = [i["text"] for i in rows["items"]]
    said = {t for x in _presented(deck) if deck["slides"][x] is not close for t, _ in validate._texts(deck["slides"][x])}
    folded = [t for t in texts if t in {i["text"] for i in asks}]
    assert folded and len(folded) <= assemble.CLOSE_ASKS and not [t for t in folded if any(t in x for x in said)]   # never one a slide already says
    assert folded == [i["text"] for i in asks if i["text"] in folded]   # in the list's order
    assert validate.words(close) <= spec.lean_budget("next_step")["body"]   # within the lean budget (owner decision 10)
    assert not [t for t in texts if assemble._GENERIC_ASK.match(t)]
    assert "appendix list" not in close["notes"]
    assert finish.DECISION_ASK in close["notes"] or "asked on this slide" in close["notes"] or any(t.startswith("A decision by") for t in texts)
    assert not [f for f in validate.run(deck, _inp()) if f["slide"] == deck["order"][deck["order"].index(next(x for x in deck["order"] if deck["slides"][x] is close))]
                and f["level"] == "error"]
    monkeypatch.setattr(spec, "RESERVE", False)   # without the reserve the list is an appendix slide: the close is as it was
    old = _build()
    oc = next(old["slides"][x] for x in old["order"] if old["slides"][x]["type"] == "next_step")
    assert "appendix list" in oc["notes"] and not [i for b in oc["blocks"] for i in b.get("items") or [] if i.get("text") in {a["text"] for a in asks}]


def test_fold_asks_keeps_a_stated_date_and_says_it_once():
    story = [{"type": "next_step", "title": "Agree", "blocks": finish_blocks("2 March"), "notes": ""},
             {"type": "questions", "title": "Q", "blocks": [{"kind": "bullets", "items": [{"text": "The brief contradicts itself. Is the budget 380k or 450k?"}]}]}]
    assert assemble.fold_asks(story, ["Is the budget 380k or 450k?", "Does Biscuit stay?", "Who decides?", "A third?"], "2 March")
    items = [i["text"] for i in story[0]["blocks"][1]["items"]]
    assert items == ["Does Biscuit stay?", "Who decides?", "A decision by 2 March."]   # said once, two at most
    assert story[0]["notes"] == "Also to ask:\n- A third?", "deck-carry fix 1: an ask the close has no room for is the presenter's, in the notes"
    long = [{"type": "next_step", "title": "Agree", "blocks": finish_blocks(None), "notes": ""}]
    assert not assemble.fold_asks(long, [" ".join(["word"] * 40) + "?"], None)   # an ask past the lean budget is not folded


def finish_blocks(date):
    from deck import finish
    return finish.close_blocks("You do the love", date, True)


def test_the_headline_counts_cover_presented_slides_only(cap_on):
    """A finding on a reserve slide stays in the findings (data) but is not in the summary, the app's validation or the done line."""
    from deck import run_state
    deck = _build()
    inp = _inp()
    it = deck["reserve"][0]
    it["slide"]["blocks"].append({"kind": "text", "text": "Sales rose 4817 percent", "basis": "sourced", "refs": []})
    F = validate.run(deck, inp)
    held = [f for f in F if f["slide"] == it["id"] and f["level"] == "error"]
    assert held   # the reserve slide's own errors exist as data
    shown = [f for f in F if f["slide"] != it["id"]]
    assert validate.summary(F, deck)["errors"] == sum(f["level"] == "error" for f in shown)
    assert validate.summary(F)["errors"] == len(held) + sum(f["level"] == "error" for f in shown)   # no deck: every finding, as before
    app = run_state.validation_summary(F, deck)
    assert app["errors"] == sum(f["level"] == "error" for f in shown) and it["id"] not in app["findings"]
    assert run_state.validation_summary(F)["errors"] == app["errors"] + len(held)
    assert f"found {app['errors']} error" in run_state.done_line(deck, {"validation": validate.summary(F, deck)})["summary"]


def test_with_every_production_flag_on_the_lumen_pitch_holds_to_the_cap_and_loses_nothing(monkeypatch):
    """The cap alone is tested above. Here no flag is pinned (under DECK_FLAGS=prod the whole production look is in play: show the work, pitch ready,
    less text, recipes): the Lumen pitch still presents at most ten, builds no Appendix divider, and holds what left the story as reserve data."""
    monkeypatch.setattr(spec, "RESERVE", True)
    deck = _build()
    assert len(_presented(deck)) <= spec.PRESENT_MAX and "appendix" not in _types(deck)
    assert deck.get("reserve") and all(it.get("slide", {}).get("title") for it in deck["reserve"])
    assert not [f for f in validate.run(deck, _inp()) if f["check"] == "pitch_length" and f["level"] == "error"]


def test_the_working_notes_name_a_slide_waiting_for_a_person_that_no_item_names():
    """UAT 2026-12-10 (Fenwick Labs): an investor deck keeps no needs-you list, so its working notes said 'Nothing' under a Team slide 'to be
    filled in by the founders'. A needs_human slide no item names is listed; one an item names is not listed twice."""
    from deck import run_deck
    slides = {"s01": {"status": "drafted", "title": "Fenwick Labs"}, "s06": {"status": "needs_human", "title": "Team: to be filled in by the founders"},
              "s07": {"status": "needs_human", "title": "The ask."}}
    deck = {"meta": {"client": "Fenwick Labs", "present": {}}, "order": ["s01", "s06", "s07"], "slides": slides}
    md = run_deck.working_notes(deck)
    assert "## What needs you (2)" in md and "- Nothing." not in md
    assert "- Team: to be filled in by the founders: a person writes or supplies this slide" in md and "- The ask: a person writes" in md
    deck["meta"]["needs_you"] = [{"kind": "slide", "slide": "s07", "text": "The ask: the amount and its use"}]
    md = run_deck.working_notes(deck)
    assert "## What needs you (2)" in md and md.count("The ask") == 1
