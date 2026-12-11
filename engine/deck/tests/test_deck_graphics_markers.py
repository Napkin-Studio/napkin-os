"""deck-graphics markers (owner, 10 Dec 2026 evening: 'decks have almost no graphics'). Stage v (Claude Haiku) was offered only 'none' on
every layout but numbered_points, and a reply with one malformed entry was dropped whole. These tests hold the fix: the panel, step, row
and card layouts draw a marker per item where the pick names one, stage v is offered exactly what each layout draws, one bad entry
drops only itself, and two slides in a row never carry the same treatment. Offline, invented fixtures only. Run from ``engine/``.
"""
from __future__ import annotations

import copy
import json
from pathlib import Path

import pytest
from pptx import Presentation

from deck import designed, layouts, render_pptx, render_web, spec, validate
from deck.inputs import Inputs

GOLD = json.loads((Path(__file__).with_name("fixtures") / "lumen_water" / "golden_deck.json").read_text())


@pytest.fixture
def graphics_on(monkeypatch):
    for k in ("LOOK_V3", "GRAPHICS", "GRAPHICS_PICK"):
        monkeypatch.setattr(spec, k, True)
    monkeypatch.setattr(validate, "presented", lambda d: list(d["order"]))


def _s(lid, blocks, t="insight"):
    return {"type": t, "title": "A title", "section": "S", "status": "drafted", "blocks": blocks, "layout": {"id": lid}}


BUL2 = [{"kind": "statement", "text": "Agree the platform."}, {"kind": "bullets", "items": [{"text": "When do we start?"}, {"text": "Who signs off?"}]}]
ROUTES = [{"kind": "table", "rows": [["Route"], ["The tap (our recommendation)"], ["One home"], ["Both sides"]]},
          {"kind": "kv", "items": [["The tap", "The saving happens at the tap."], ["One home", "Your home counts."], ["Both sides", "Ours first."]]}]


# ---------------------------------------------------------------------------------------------------------- what stage v is offered

def test_each_layout_is_offered_only_what_it_draws(graphics_on):
    deck = {"meta": {}, "order": [], "slides": {}}
    assert designed.graphics_for(_s("close", BUL2, "next_step"), deck) == ["icons", "numbers", "none"]
    assert designed.graphics_for(_s("close", BUL2[:1] + [{"kind": "bullets", "items": [{"text": "One step"}]}], "next_step"), deck) == ["none"], \
        "one next step: a marker beside it is decoration"
    assert designed.graphics_for(_s("native_table", ROUTES, "territory_choice"), deck) == ["icons", "numbers", "none"]
    assert designed.graphics_for(_s("statement_points", [{"kind": "text", "text": "One"}, {"kind": "text", "text": "Two"}]), deck) == ["icons", "none"]
    terr = [{"kind": "statement", "text": "Put Lumen at the tap."}, {"kind": "kv", "items": [["Why it fits", "Use is decided at the tap."], ["Mood", "Close."]]},
            {"kind": "sketch", "text": "The saving happens at the tap."}]
    assert designed.graphics_for(_s("territory", terr, "territory"), deck) == ["icons", "none"]
    steps = [{"kind": "steps", "items": [["Plan", "a"], ["Make", "b"], ["Run", "c"]]}]
    assert designed.graphics_for(_s("process_chevrons", steps, "process"), deck) == ["icons", "none"]
    assert designed.graphics_for(_s("emphasis_bar", [{"kind": "text", "text": "x"}], "idea"), deck) == ["none"]
    assert designed.graphics_for({"type": "insight", "blocks": []}, deck) == list(designed.PICK_GRAPHICS), "no plan: the render picks"
    human = [{"kind": "bullets", "items": [{"text": "a", "human": True}, {"text": "b"}]}]
    assert designed.graphics_for(_s("close", human, "next_step"), deck) == ["none"], "a row a person must supply takes no marker"


def test_a_type_that_turns_icons_off_is_offered_numbers_only(graphics_on, monkeypatch):
    from deck import graphics
    monkeypatch.setattr(graphics, "icons_on", lambda d: False)
    assert designed.graphics_for(_s("close", BUL2, "next_step"), {"meta": {}}) == ["numbers", "none"]
    assert designed.graphics_for(_s("statement_points", [{"kind": "text", "text": "One"}, {"kind": "text", "text": "Two"}]), {"meta": {}}) == ["none"]


def test_pick_slides_sends_one_point_per_marker_and_what_the_layout_already_draws(graphics_on):
    deck = {"meta": {}, "order": ["s1", "s2"], "slides": {"s1": _s("native_table", ROUTES, "territory_choice"),
                                                          "s2": _s("objective_panel", [{"kind": "bullets", "items": [{"text": "Cut use by 5%."}]}], "objective")}}
    got = {x["id"]: x for x in designed.pick_slides(deck)}
    assert got["s1"]["points"] == ["The tap: The saving happens at the tap.", "One home: Your home counts.", "Both sides: Ours first."]
    assert got["s1"]["layout"] == "native_table" and got["s2"]["has"] == "figure" and got["s2"]["can"] == ["none"]


# ---------------------------------------------------------------------------------------------------------- checking the reply

def _two(lid_a="close", lid_b="close"):
    return {"meta": {}, "order": ["s1", "s2", "s3"], "slides": {"s1": _s(lid_a, BUL2, "next_step"), "s2": _s(lid_b, copy.deepcopy(BUL2), "next_step"),
                                                                "s3": _s("native_table", ROUTES, "territory_choice")}}


def test_one_bad_entry_drops_only_itself_and_an_empty_icons_string_is_none(graphics_on):
    obj = {"slides": [{"id": "s1", "graphic": "numbers", "icons": "", "animation": "build"},   # Haiku, UAT 10 Dec 2026: '' for no icons
                      {"id": "s2", "graphic": "svg"},                                           # not in the schema: dropped alone
                      {"id": "s3", "graphic": "icons", "icons": ["droplet", "house", "users"], "animation": "none"}]}
    got = designed.check_pick(obj, _two())
    assert got == {"s1": {"graphic": "numbers", "icons": [], "animation": "build"},
                   "s3": {"graphic": "icons", "icons": ["droplet", "house", "users"], "animation": "none"}}
    assert designed.check_pick({"slides": [{"id": "s1", "graphic": "numbers", "icons": "x"}]}, _two()) == {}, "a stray string is not 'none'"


def test_never_the_same_treatment_on_two_slides_in_a_row(graphics_on):
    obj = {"slides": [{"id": "s1", "graphic": "numbers"}, {"id": "s2", "graphic": "numbers", "animation": "none"}, {"id": "s3", "graphic": "numbers"}]}
    got = designed.check_pick(obj, _two())
    assert [got[k]["graphic"] for k in ("s1", "s2", "s3")] == ["numbers", "none", "numbers"], "the routes are another treatment"
    assert got["s2"]["animation"] == "none"
    d = _two("numbered_points", "numbered_points")
    for k in ("s1", "s2"):
        d["slides"][k]["blocks"] = [{"kind": "bullets", "items": [{"text": "One point"}, {"text": "Two points"}]}]
    got = designed.check_pick(obj, d)
    assert got["s2"]["graphic"] == "numbers", "a numbered list keeps its numbers: they are its layout"


def test_picked_icons_are_all_or_none_except_a_standalone_first_point():
    s = {"graphic": {"graphic": "icons", "icons": ["", "users", "house"]}}
    assert designed.picked_icons(s, 3) is None
    assert designed.picked_icons(s, 3, blank_first=True) == ["", "users", "house"]
    assert designed.picked_icons({"graphic": {"graphic": "icons", "icons": ["users", "users"]}}, 2) is None
    assert designed.picked_icons({"graphic": {"graphic": "numbers"}}, 2) is None
    assert designed.picked_marks({"graphic": {"graphic": "numbers"}}, 2, True) == [("number", "01"), ("number", "02")]
    assert designed.picked_marks({"graphic": {"graphic": "icons", "icons": ["users", "house"]}}, 2, False) is None, "icons off: clean"
    assert designed.picked_marks({"graphic": {"graphic": "none"}}, 2, True) is None


# ---------------------------------------------------------------------------------------------------------- drawn in both formats

def _deck(t, blocks, lid):
    d = copy.deepcopy(GOLD)
    sid = d["order"][4]
    s = d["slides"][sid]
    s["type"], s["status"], s["title"], s["blocks"], s["claims"] = t, "drafted", "A short title", blocks, []
    s.pop("layout", None), s.pop("slots", None)
    d["order"] = [d["order"][0], sid]
    d["slides"] = {k: d["slides"][k] for k in d["order"]}
    p, _, _ = layouts.plan(d, swaps={sid: lid})
    return p, sid


def _render(p, sid, graphic, tmp_path):
    p["slides"][sid]["graphic"] = graphic
    icons = {}
    out = render_pptx.render(p, Inputs(brief={}), tmp_path / "d.pptx", icons=icons)
    prs = Presentation(str(out))
    names = [sh.name for sh in prs.slides[p["order"].index(sid)].shapes]
    return names, icons


@pytest.mark.parametrize("graphic, marker", [({"graphic": "numbers", "icons": [], "animation": "build"}, "Marker number"),
                                             ({"graphic": "icons", "icons": ["calendar", "users"], "animation": "build"}, "Icon: users"),
                                             ({"graphic": "none", "icons": [], "animation": "build"}, None)])
def test_a_close_draws_its_picked_markers_and_the_web_draws_the_same(graphics_on, tmp_path, graphic, marker):
    p, sid = _deck("next_step", copy.deepcopy(BUL2), "close")
    names, icons = _render(p, sid, graphic, tmp_path)
    if marker is None:
        assert not any(n.startswith(("Marker", "Icon: ")) for n in names), "none: the close is drawn clean"
        return
    assert sum(n == "Marker" for n in names) == 2 and marker in names, names
    dz = icons[sid]["design"]
    assert len(dz["markers"]) == 2
    views = render_web.slide_views(p, Inputs(brief={}), icons=icons)
    html = json.dumps(views)
    assert html.count('class=\\"mk\\"') == 2, "the web sets the same two markers"


def test_route_cards_carry_a_marker_each_when_picked(graphics_on, tmp_path):
    p, sid = _deck("territory_choice", copy.deepcopy(ROUTES), "native_table")
    names, icons = _render(p, sid, {"graphic": "numbers", "icons": [], "animation": "build"}, tmp_path)
    assert sum(n == "Marker" for n in names) == 3 and "Route card" in names, names
    assert [m[1] for m in icons[sid]["design"]["markers"]] == ["01", "02", "03"]


def test_a_territory_draws_its_picked_icons_before_its_labelled_rows(graphics_on, tmp_path):
    terr = [{"kind": "statement", "text": "Put Lumen at the tap."},
            {"kind": "kv", "items": [["Why it fits", "Use is decided at the tap."], ["Mood", "Close and domestic."]]},
            {"kind": "sketch", "text": "The saving happens at the tap."}]
    p, sid = _deck("territory", terr, "territory")
    if p["slides"][sid]["layout"]["id"] != "territory":
        pytest.skip("the plan put the territory elsewhere")
    names, icons = _render(p, sid, {"graphic": "icons", "icons": ["lightbulb", "eye"], "animation": "build"}, tmp_path)
    assert "Icon: lightbulb" in names and "Icon: eye" in names, names
    assert icons[sid]["ids"] == ["lightbulb", "eye"]
