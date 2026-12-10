"""deck-looks (design 'Deck tool: one flow per deck type, and decks that look designed', step 4, approved 10 Dec 2026).

The live builds of the five deck types (10 Dec 2026) showed text slides as a title and a few bullets over a blank half, the chart slide
always held back, and a PowerPoint that splits words where the brand fonts are missing. These tests hold the fixes: a chart of sourced
figures is presented, text slides take designed layouts chosen by their content, and the PowerPoint fits under Arial. Offline, invented
fixtures only. Run from ``engine/``.
"""
from __future__ import annotations

from deck import assemble, show_work


def _sl(t: str, **kw) -> dict:
    return {"type": t, "title": t.title(), "section": "S", "blocks": [{"kind": "text", "text": f"{t} words"}], "status": "drafted", **kw}


def _chart(sourced: bool = True) -> dict:
    blocks = [{"kind": "bullets", "items": [{"text": "A barrier", "refs": []}]}]
    if sourced:   # assemble adds the chart block only when every series cites a document figure or a fact
        blocks.insert(0, {"kind": "chart", "chart": {"type": "bar", "series": [{"label": "Refill", "value": 62, "ref": "f_1"},
                                                                                {"label": "Cannot tell", "value": 54, "ref": "f_2"}]}})
    return {**_sl("chart"), "blocks": blocks}


# ---------------------------------------------------------------------------------------------------------- charts presented

def test_a_chart_of_sourced_figures_is_a_sourced_chart():
    assert show_work.sourced_chart(_chart())
    assert not show_work.sourced_chart(_chart(sourced=False)), "a barrier of bullets alone carries no figures to chart"
    assert not show_work.sourced_chart(_sl("insight")) and not show_work.sourced_chart(None)


def test_the_agency_order_presents_a_sourced_chart_in_place_of_a_weaker_text_slide():
    S = [_sl("title"), _sl("objective"), _sl("real_question"), _chart(), _sl("insight"), _sl("audience"), _sl("proposition"),
         _sl("territory_choice"), _sl("idea"), _sl("execution"), _sl("execution"), _sl("next_step")]
    shown = [x for x in S if x["type"] == "execution"]
    story, backup = show_work.agency_story(S, shown, 8, mode="pitch")
    types = [x["type"] for x in story]
    assert "chart" in types, types
    assert len(story) == 8 and "audience" in [x["type"] for x in backup], "the chart took the place of the weakest fill"
    assert types.index("chart") < types.index("insight"), "the numbers sit before the insight, as the agency order sets them"


def test_a_chart_without_figures_is_still_only_fill():
    S = [_sl("title"), _sl("objective"), _chart(sourced=False), _sl("insight"), _sl("proposition"), _sl("idea"), _sl("execution"),
         _sl("execution"), _sl("next_step")]
    shown = [x for x in S if x["type"] == "execution"]
    story, _ = show_work.agency_story(S, shown, 7, mode="pitch")
    assert "chart" not in [x["type"] for x in story]


def test_a_sourced_chart_is_never_trimmed_for_length():
    S = [_sl("title"), _sl("objective"), _chart(), _sl("insight"), _sl("idea"), _sl("execution"), _sl("next_step")]
    keep = show_work.keep_set(S, [S[5]])
    story, backup = assemble._trim(S, list(S), [], 5, keep=keep)
    assert any(x["type"] == "chart" for x in story) and not any(x["type"] == "chart" for x in backup)


def test_a_line_up_presents_a_sourced_chart_it_does_not_name():
    """type-flows: a slide outside the type's line-up moves out; a chart of sourced figures is the exception, and comes back from the held
    slides when the story lacks it (a tender's own line-up names no chart)."""
    held_chart, story = _chart(), [_sl("title"), _sl("objective"), _sl("criterion_answer"), _sl("next_step")]
    tail = [_sl("appendix"), held_chart, _chart(sourced=False)]
    held = {id(held_chart): "over_cap", id(tail[2]): "over_cap"}
    built = {id(x): i for i, x in enumerate(story + tail)}
    out, moved, _ = assemble._take_lineup(story, tail, held, built, ["title", "objective", "criterion_answer", "next_step"], set(), set(),
                                          set(), 10, 15)
    assert held_chart in out and id(held_chart) not in held
    assert tail[2] not in out, "a chart without figures stays held"
    story2 = [_sl("title"), _chart(), _sl("objective"), _sl("next_step")]
    out2, moved2, _ = assemble._take_lineup(story2, [], {}, {id(x): i for i, x in enumerate(story2)}, ["title", "objective", "next_step"],
                                            set(), set(), set(), 10, 15)
    assert any(show_work.sourced_chart(x) for x in out2) and not moved2


# ---------------------------------------------------------------------------------------------------------- designed layouts
import json   # noqa: E402

import pytest   # noqa: E402

from deck import designed, layouts, spec, theme   # noqa: E402


@pytest.fixture
def graphics_on(monkeypatch):
    for k in ("LOOK_V3", "GRAPHICS", "GRAPHICS_PICK"):
        monkeypatch.setattr(spec, k, True)


def _pts(*texts):
    return [{"heading": "", "text": t} for t in texts]


def test_points_come_from_lists_cards_and_pairs_in_order_and_never_from_a_table():
    bl = [{"kind": "bullets", "items": [{"text": "One"}, {"text": "Two"}]}, {"kind": "kv", "items": [["Cost", "Low"]]},
          {"kind": "small", "text": "Source: brief"}]
    pts, caps, _ = designed.split(bl)
    assert [p["text"] for p in pts] == ["One", "Two", "Low"] and pts[2]["heading"] == "Cost" and caps == ["Source: brief"]
    assert designed.split([{"kind": "table", "rows": []}]) is None
    s = {"type": "insight", "blocks": bl}
    assert designed.points_2_8(s, bl)
    assert not designed.points_2_8(s, [{"kind": "bullets", "items": [{"text": "Alone"}]}]), "one point is a statement, not a list"
    assert not designed.points_2_8(s, [{"kind": "bullets", "items": [{"text": "x", "human": True}, {"text": "y"}]}]), "a placeholder draws its own"


def test_markers_are_icons_only_when_most_points_name_one_else_numbers(graphics_on):
    many = designed.markers(_pts("Radio in the morning", "Posters at the bus stop", "Email each month"), True)
    assert all(m[0] in ("icon", "number") for m in many)
    few = designed.markers(_pts("A thing", "Another thing", "Radio"), True)
    assert [m[0] for m in few] == ["number"] * 3 or sum(m[0] == "icon" for m in few) * 2 >= 3
    assert designed.markers(_pts("Radio", "TV"), False) == [("number", "01"), ("number", "02")]
    from deck import graphics
    for m in many:
        assert m[0] == "number" or (m[1] in graphics.icons() and m[1] not in graphics.ICON_DENY and m[1] not in graphics.ICON_CLAIMS)


# ---------------------------------------------------------------------------------------------------------- the graphic choice (stage v)

def _deck():
    s = {"type": "insight", "section": "S", "title": "Where they hear us", "status": "drafted", "claims": [], "visual": {}, "requirements": [],
         "blocks": [{"kind": "bullets", "items": [{"text": "Radio in the morning"}, {"text": "Posters at the bus stop"}]}]}
    return {"slides": {"s1": s}, "order": ["s1"], "meta": {}}


def test_a_checked_pick_sets_the_markers_and_a_bad_one_falls_back(graphics_on, monkeypatch):
    from deck import validate
    monkeypatch.setattr(validate, "presented", lambda d: list(d["order"]))
    ok_icon = designed.allowed_icons()[0]
    d = _deck()
    good = {"slides": [{"id": "s1", "graphic": "icons", "icons": [ok_icon, ""], "animation": "none"}]}
    picks = designed.check_pick(good, d)
    assert picks == {"s1": {"graphic": "icons", "icons": [ok_icon, ""], "animation": "none"}}
    assert designed.apply_pick(d, picks) == 1
    pts = designed.split(d["slides"]["s1"]["blocks"])[0]
    assert designed.markers(pts, True, d["slides"]["s1"]) == [("icon", ok_icon), ("number", "02")]
    assert [b["items"][0]["text"] for b in d["slides"]["s1"]["blocks"]] == ["Radio in the morning"], "the words are untouched"
    bad = [{"slides": [{"id": "s1", "graphic": "icons", "icons": ["facebook", ""]}]},             # a brand is never an icon
           {"slides": [{"id": "s1", "graphic": "icons", "icons": ["trending-up", ""]}]},          # an icon that claims a change
           {"slides": [{"id": "s1", "graphic": "icons", "icons": [ok_icon]}]},                    # one icon for two points
           {"slides": [{"id": "s1", "graphic": "icons", "icons": [ok_icon, ok_icon]}]},           # the same icon twice
           {"slides": [{"id": "s1", "graphic": "svg", "svg": "<svg/>"}]},                          # raw markup: not in the schema
           {"slides": [{"id": "nope", "graphic": "numbers"}]}, {"oops": 1}, "not json"]
    for b in bad:
        assert designed.check_pick(b, _deck()) == {}, b
    assert designed.markers(pts, True, {"graphic": {"graphic": "icons", "icons": ["x"]}}) == designed.markers(pts, True), "invalid: keyword rules"


def test_the_graphic_call_is_one_haiku_call_whose_cost_is_recorded(graphics_on, monkeypatch):
    from deck import stages, validate
    monkeypatch.setattr(validate, "presented", lambda d: list(d["order"]))
    seen = {}

    def fake(stage, user, system):
        seen.update(stage=stage, user=user, system=system)
        return {"slides": [{"id": "s1", "graphic": "numbers", "animation": "build"}]}, {"model": stages.MODELS[stage], "usd": 0.002}
    monkeypatch.setattr(stages, "_call", fake)
    obj, usage = stages.graphics_pick(_deck())
    assert seen["stage"] == "v" and "haiku" in stages.MODELS["v"] and usage["usd"] == 0.002
    assert "Radio in the morning" in seen["user"] and "<svg" not in seen["system"].lower()
    assert designed.check_pick(obj, _deck()) == {"s1": {"graphic": "numbers", "icons": [], "animation": "build"}}


def test_run_deck_records_the_pick_and_reuses_it(graphics_on, monkeypatch, tmp_path):
    from types import SimpleNamespace

    from deck import run_deck, stages, validate
    monkeypatch.setattr(validate, "presented", lambda d: list(d["order"]))
    calls = []

    def fake(deck, profile=None):
        calls.append(1)
        return {"slides": [{"id": "s1", "graphic": "numbers", "animation": "none"}], "stage": "v"}, {"usd": 0.003, "model": stages.MODELS["v"]}
    monkeypatch.setattr(stages, "graphics_pick", fake)
    a = SimpleNamespace(stages=tmp_path, live=True)
    rep = {"stages": {}}
    d = _deck()
    run_deck._graphics_pick(a, d, None, rep)
    assert rep["stages"]["v"]["source"] == "live" and rep["stages"]["v"]["usd"] == 0.003 and rep["stages"]["v"]["applied"] == 1
    assert d["slides"]["s1"]["graphic"]["animation"] == "none"
    rep2, d2 = {"stages": {}}, _deck()
    run_deck._graphics_pick(SimpleNamespace(stages=tmp_path, live=False), d2, None, rep2)
    assert len(calls) == 1 and rep2["stages"]["v"]["source"] == "recorded" and d2["slides"]["s1"]["graphic"]["graphic"] == "numbers"
    assert json.loads((tmp_path / designed.PICK_FILE).read_text())["slides_sha"]


def test_a_failed_graphic_call_is_a_skip_and_the_keyword_rules_stand(graphics_on, monkeypatch, tmp_path):
    from types import SimpleNamespace

    import brief_llm as L

    from deck import run_deck, stages, validate
    monkeypatch.setattr(validate, "presented", lambda d: list(d["order"]))

    def boom(deck, profile=None):
        raise L.NoClaudeAvailable("deck stage v: no usable reply")
    monkeypatch.setattr(stages, "graphics_pick", boom)
    rep, d = {"stages": {}}, _deck()
    run_deck._graphics_pick(SimpleNamespace(stages=tmp_path, live=True), d, None, rep)
    assert rep["stages"]["v"]["source"].startswith("skipped") and "graphic" not in d["slides"]["s1"]


def test_the_graphic_call_is_off_with_its_flag(monkeypatch, tmp_path):
    from types import SimpleNamespace

    from deck import run_deck
    monkeypatch.setattr(spec, "GRAPHICS_PICK", False)
    rep = {"stages": {}}
    run_deck._graphics_pick(SimpleNamespace(stages=tmp_path, live=True), _deck(), None, rep)
    assert "v" not in rep["stages"], "off: the report is as before"


# ---------------------------------------------------------------------------------------------------------- Arial fit and animations

def test_a_word_is_measured_as_arial_sets_it():
    assert theme.word_em("PROPOSED", bold=True) > 5.5, "capitals of Arial Bold run about 0.7 em each"
    assert theme.word_em("iii") < theme.word_em("MMM")
    from deck import render_pptx
    assert render_pptx.label_w("PROPOSED", 9, 1.2) * 72 >= theme.word_em("PROPOSED", bold=True) * 9 + 8 * 1.2


def test_the_pptx_animates_on_click_by_default_and_has_an_off_switch(monkeypatch):
    monkeypatch.delenv("DECK_PPTX_ANIMATE", raising=False)
    assert spec.pptx_animate() == "click"
    monkeypatch.setenv("DECK_PPTX_ANIMATE", "auto")
    assert spec.pptx_animate() == "auto"
    monkeypatch.setenv("DECK_PPTX_ANIMATE", "0")
    assert spec.pptx_animate() is None


def test_the_web_deck_has_a_motion_off_switch_and_honours_reduced_motion():
    from deck import render_web
    assert "qs.get('motion')==='off'" in render_web.JS and "prefers-reduced-motion" in render_web.JS
    css = render_web.theme_css.__code__.co_consts
    assert any(isinstance(c, str) and ".motion-off .rv" in c for c in css) or ".motion-off .rv" in open(render_web.__file__).read()


def test_text_slides_pick_the_designed_layouts(graphics_on):
    lib = layouts.load(force=True)
    assert {"numbered_points", "statement_quote"} <= set(lib)
    q = {"type": "questions", "section": "S", "title": "What we must answer", "status": "drafted", "claims": [], "visual": {}, "requirements": [],
         "blocks": [{"kind": "bullets", "items": [{"text": "Who saves water today?"}, {"text": "What stops the rest?"}, {"text": "What would they notice?"}]}]}
    assert layouts.pick(q, library=lib) == "numbered_points"
    one = {**q, "type": "insight", "blocks": [{"kind": "statement", "text": "People save water for their family, not the planet."}]}
    assert layouts.pick(one, library=lib) == "statement_quote"


def test_a_from_to_or_a_table_is_never_taken_for_a_statement():
    for odd in ({"kind": "fromto", "from": "A", "to": "B"}, {"kind": "table", "rows": [["a", "b"]]}):
        bl = [odd, {"kind": "bullets", "items": [{"text": "One reason"}]}]
        assert designed.statement(bl) is None and not designed.one_statement({"type": "proposition"}, bl)
