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
    assert [m[0] for m in few] == ["number"] * 3, "a row is all icons or all numbers"
    assert len({m[0] for m in many}) == 1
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
    assert designed.markers(pts, True, d["slides"]["s1"]) == [("number", "01"), ("number", "02")], "one point without an icon: all numbers"
    d["slides"]["s1"]["graphic"]["icons"] = [ok_icon, designed.allowed_icons()[1]]
    assert designed.markers(pts, True, d["slides"]["s1"]) == [("icon", ok_icon), ("icon", designed.allowed_icons()[1])]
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


# ---------------------------------------------------------------------------------------------------------- round 2: the weak slides
ROUTES = [{"kind": "table", "rows": [["Route"], ["A Small Ask (our recommendation)"], ["Turn It Down"], ["Everything Stays"]]},
          {"kind": "kv", "items": [["A Small Ask", "We're asking for a little less."], ["Everything Stays", "Keep the long bath."]]},
          {"kind": "text", "text": "Which route feels closest to you, and why?"}]


def test_a_route_choice_reads_as_routes_with_the_recommended_one_marked():
    header, rts, lines = designed.routes(ROUTES)
    assert header == "Route" and [r[0] for r in rts] == ["A Small Ask (our recommendation)", "Turn It Down", "Everything Stays"]
    assert [r[1] for r in rts] == [True, False, False]
    assert [r[2] for r in rts] == ["We're asking for a little less.", "", "Keep the long bath."]
    assert [t for t, _ in lines] == ["Which route feels closest to you, and why?"]
    assert designed.route_parts(rts[0][0]) == ("A Small Ask", "our recommendation"), "only the brackets go"
    assert designed.routes([ROUTES[0], {"kind": "chart"}]) is None
    assert designed.routes([{"kind": "table", "rows": [["Territory", "Why"], ["A", "b"], ["C", "d"]]}]) is None, "a table of reasons stays a table"


def _routes_deck():
    from deck.tests import test_look_v3_layouts as M
    d = M._deck()
    sid = M._by_type(d)["territory_choice"]
    d["slides"][sid]["blocks"] = [dict(b) for b in ROUTES]
    d["slides"][sid].pop("layout", None)
    return d, sid


def test_the_pptx_draws_the_routes_as_cards_and_keeps_every_word(graphics_on, tmp_path):
    from deck.tests import test_look_v3_layouts as M
    d, sid = _routes_deck()
    r, prs = M._render(d, tmp_path)
    sl = prs.slides[d["order"].index(sid)]
    cards = [sh for sh in sl.shapes if sh.name == "Route card"]
    assert r.layouts[sid] == "native_table" and len(cards) == 3
    text = " ".join(sh.text_frame.text for sh in sl.shapes if sh.has_text_frame).replace("\xa0", " ")
    for w in ("A Small Ask", "our recommendation", "Turn It Down", "Everything Stays", "We're asking for a little less.", "Keep the long bath.",
              "Which route feels closest to you, and why?"):
        assert w in text, w
    fills = [str(c.fill.fore_color.rgb) for c in cards]
    assert fills[0] != fills[1] == fills[2], "the recommended route's card stands out"


def test_the_cover_is_named_so_the_hole_check_reads_content_slides_only(graphics_on, tmp_path):
    from deck import render_pptx
    from deck.tests import test_look_v3_layouts as M
    r, prs = M._render(M._deck(), tmp_path)
    names = [sl._element.find("{http://schemas.openxmlformats.org/presentationml/2006/main}cSld").get("name") for sl in prs.slides]
    assert names[0] == render_pptx.COVER_NAME and render_pptx.COVER_NAME not in names[1:]


def test_a_long_criterion_answer_shows_a_readable_part_and_says_where_the_rest_is(monkeypatch):
    from deck import assemble
    monkeypatch.setattr(spec, "GRAPHICS", True)
    pts = [{"text": f"Point {i} " + "word " * 18, "refs": []} for i in range(10)]
    st = {"d_criteria": {"answers": [{"criterion": "Strategy", "points": pts}]}}
    sl = assemble._criterion_slides(st, [{"criterion": "Strategy", "weight": "40%"}])[0]
    shown = sl["blocks"][0]["items"]
    assert len(shown) <= assemble.CRITERION_POINTS_MAX and sum(len(p["text"].split()) for p in shown) <= assemble.CRITERION_WORDS_MAX
    assert [p["text"] for p in shown] == [p["text"].strip() for p in pts[:len(shown)]], "whole points, in order, never cut"
    more = sl["blocks"][1]
    assert more["kind"] == "small" and more["text"] == f"{10 - len(shown)} more points in the written response."
    assert all(p["text"].strip() in sl["notes"] for p in pts[len(shown):]), "the rest are in the notes, whole"
    monkeypatch.setattr(spec, "GRAPHICS", False)
    old = assemble._criterion_slides(st, [{"criterion": "Strategy", "weight": "40%"}])[0]
    assert len(old["blocks"]) == 1, "flag off: as before"


def test_the_web_draws_the_route_cards_the_idea_and_the_placeholders(graphics_on):
    from deck import render_web
    b = render_web._Slide(None)
    s = {"type": "territory_choice", "title": "Three routes"}
    html = render_web._designed_body(s, b, ROUTES, "native_table", {"name": 28, "text": 22})
    assert 'class="rt rec"' in html and html.count('class="rt') >= 3 and "our recommendation" in html and "Keep the long bath." in html
    idea = render_web._designed_body({"type": "idea", "title": "Every bin counts."}, render_web._Slide(None),
                                     [{"kind": "statement", "text": "One line."}], "emphasis_bar", {"title": 72, "text": 30})
    assert "dz-eb" in idea and "--ebt:144px" in idea and "One line." in idea
    ph = render_web._designed_body({"type": "team", "title": "The team"}, render_web._Slide(None),
                                   [{"kind": "bullets", "items": [{"text": "A named lead.", "human": True}, {"text": "A planner.", "human": True}]}],
                                   "placeholder_card", {})
    assert ph.count('class="ph"') == 2 and "TO SUPPLY" in ph and "A named lead." in ph


def test_the_approach_slide_takes_the_route_cards_too(graphics_on, tmp_path):
    from types import SimpleNamespace

    from deck import assemble, profiles, render_web
    inp = SimpleNamespace(carried_routes={"territories": [{"name": "The Tap Tells", "thought": "Your tap knows", "their_words": ["Every drop counts"]},
                                                          {"name": "Small Ask", "thought": "A little less"}]})
    s = assemble.approach_slide(inp, profiles.load("credentials"))
    header, rts, _ = designed.route_set(s, s["blocks"])
    assert [r[0] for r in rts] == ["The Tap Tells", "Small Ask"] and rts[0][2] == "Your tap knows ('Every drop counts')"
    html = render_web._designed_body(s, render_web._Slide(None), s["blocks"], "cards", {})
    assert html.count('class="rt') >= 2 and "The Tap Tells" in html and "Your tap knows" in html
    from deck.tests import test_look_v3_layouts as M
    d = M._deck()
    sid = M._by_type(d)["proposition"]
    d["slides"][sid].update(type="approach", blocks=s["blocks"])
    d["slides"][sid].pop("layout", None)
    r, prs = M._render(d, tmp_path)
    sl = prs.slides[d["order"].index(sid)]
    assert len([sh for sh in sl.shapes if sh.name == "Route card"]) == 2, r.layouts[sid]


def test_a_failing_graphics_choice_never_stops_the_build(tmp_path, monkeypatch, capsys):
    """CI flags-on 2026-12-10: a test double with no answer for stage v made every server build fail. An optional design step falls back to
    the keyword rules on any error but a stop (cost cap, deadline, the person)."""
    from types import SimpleNamespace
    from deck import run_deck, stages
    monkeypatch.setattr(spec, "GRAPHICS", True)
    monkeypatch.setattr(spec, "GRAPHICS_PICK", True)
    monkeypatch.setattr(stages, "graphics_pick", lambda deck, profile: (_ for _ in ()).throw(FileNotFoundError("no such file")))
    a = SimpleNamespace(stages=tmp_path, live=True)
    rep = {"stages": {}}
    run_deck._graphics_pick(a, {"slides": {}, "order": []}, None, rep)
    assert rep["stages"]["v"]["source"].startswith("skipped") and rep["skipped"][0]["stage"] == "v"

    class Refused(Exception):
        pass
    monkeypatch.setattr(stages, "graphics_pick", lambda deck, profile: (_ for _ in ()).throw(Refused("cost cap")))
    with pytest.raises(Refused):
        run_deck._graphics_pick(a, {"slides": {}, "order": []}, None, {"stages": {}})

# ================================================================================================ round 3 (owner, 10 Dec 2026): fill
def test_text_is_wrapped_letter_by_letter_in_our_font_and_in_arial():
    q = "What is the 5% measured against, and how will you track it?"
    per = 3.71 * 72 / 36   # the line the questions slide gave it, in em
    ours = theme.wrap_em(q, per, theme.LOOK_BODY, fonts=(theme.LOOK_BODY,))
    arial = theme.wrap_em(q, per, theme.LOOK_BODY, fonts=(theme.FALLBACK_FONT,))
    assert len(ours) < len(arial), "Source Sans 3 sets narrower than Arial"
    assert theme.wrap_em(q, per, theme.LOOK_BODY) == arial, "the PowerPoint takes the wider wrap: nothing runs over where Arial draws it"
    assert theme.text_em("iii") < theme.text_em("MMM") and theme.text_em("中") == 1.0
    long = "Antidisestablishmentarianism"
    w = theme.text_em(long, theme.LOOK_BODY)
    assert len(theme.wrap_em(long, w * 0.9, theme.LOOK_BODY)) > 1, "a word wider than the line takes the lines it needs"


def test_the_web_pass_fits_in_our_fonts_only(graphics_on):
    from deck import render_pptx
    r = render_pptx.Renderer({"meta": {}, "slides": {}, "order": []}, None, theme="napkin")
    q = "What is the 5% measured against, and how will you track it?"
    assert r.th.v3
    pptx_lines = r.nlines(q, 3.71, 36)
    r.brand_fit = True
    assert r.nlines(q, 3.71, 36) < pptx_lines


def test_route_lines_move_row_by_row_and_the_cards_keep_the_rest(graphics_on, tmp_path):
    s = {"type": "territory_choice", "title": "Three routes", "blocks": [dict(b, **({"aside": "also"} if b["kind"] == "kv" else {}))
                                                                         for b in ROUTES]}
    moves = layouts._aside_moves(s, "review")
    assert [(m[0], m[1]) for m in moves] == [(1, 1)], "the last-ranked line first, row by row; the recommended route's never (round 4)"
    from deck.tests import test_look_v3_layouts as M
    d, sid = _routes_deck()
    r, prs = M._render(d, tmp_path)
    sl = prs.slides[d["order"].index(sid)]
    cards = sorted((sh for sh in sl.shapes if sh.name == "Route card"), key=lambda c: (c.top, c.left))
    assert len(cards) == 3 and cards[0].top == cards[1].top < cards[2].top, "routes with their line first, the other by name under them"
    assert cards[0].height > cards[2].height


def test_a_film_is_a_storyboard_across_the_slide():
    from deck import mockup
    cp = {"lines": ["Everyone in this house uses water.", "So who's saving it?", "You can."], "line": "You can.", "headline": "", "brand": "Lumen"}
    sc = mockup.scene("Online video", (0.65, 2.4, 12.03, 3.9), cp, {}, {"head": theme.LOOK_HEAD, "body": theme.LOOK_BODY})
    frames = [o for o in sc.ops if o.get("name") == "Mock-up storyboard"]
    assert len(frames) == 3 and len({round(f["y"], 3) for f in frames}) == 1, "the frames in a row"
    lines = [o for o in sc.ops if o.get("name") == "Mock-up frame line"]
    assert lines and all(o["y"] > frames[0]["y"] + frames[0]["h"] for o in lines) and min(o["size"] for o in lines) >= 16
    tall = mockup.scene("Online video", (7.0, 1.9, 5.7, 4.5), cp, {}, {"head": theme.LOOK_HEAD, "body": theme.LOOK_BODY})
    assert len({round(o["y"], 3) for o in tall.ops if o.get("name") == "Mock-up storyboard"}) == 3, "a tall box keeps the frames down the side"


def test_the_web_execution_sets_the_copy_at_the_pptx_size():
    from deck import render_web
    body = '<div class="body split exec"><div class="col">x</div><div class="col"><div class="frame copy"><p>Line</p></div></div></div>'
    out = render_web._exec_sizes(body, {"copy": 40, "answer": 18, "cols": [3.4, 8.2]})
    assert 'style="grid-template-columns:3.4fr 8.2fr;--cps:80;--cpa:36;"' in out
    assert render_web._exec_sizes('<div class="body split exec framed">', {"copy": 40}) == '<div class="body split exec framed">'
    assert "--cps" in render_web.EXEC_CSS


# ================================================================================================ round 4 (owner, 10 Dec 2026): weak spots
def test_the_agency_objective_is_the_target_panel_first():
    from deck import profiles
    r = profiles.recipe(profiles.load("agency_pitch"), "pitch", "lean")
    assert r["layouts"]["objective"][:2] == ["objective_panel", "statement_points"], \
        "statement_points left an empty right column on the live Lumen objective; the panel fills the slide"


def test_an_insights_sourced_figure_is_set_as_a_figure(graphics_on, tmp_path):
    from deck.tests import test_look_v3_layouts as M
    line = "68% guessed less than half their real daily use."
    bl = [{"kind": "statement", "text": "People care about water, yet they cannot see the water they use."},
          {"kind": "small", "text": line, "refs": ["brief:insight"], "evidence": True}]
    assert designed.lead_figure(bl)[:2] == ("68%", "guessed less than half their real daily use.")
    assert designed.lead_figure([dict(bl[1], text="Most guessed low.")]) is None, "only a line that opens on a figure"
    d = M._deck()
    sid = M._by_type(d)["insight"]
    d["slides"][sid]["blocks"] = bl
    d["slides"][sid].pop("layout", None)
    d, _, _ = layouts.plan(d, prefs={"density": "lean", "prefer": {"insight": ["statement_quote"]}, "prefer_type": "agency_pitch"})
    r, prs = M._render(d, tmp_path)
    assert r.layouts[sid] == "statement_quote"
    sl = M._slide_of(r, prs, sid)
    fig = [sh for sh in sl.shapes if sh.name == "slot:figure" and sh.text_frame.text.startswith("68%")]
    assert fig, "the figure beside the statement"
    runs = [run for p in fig[0].text_frame.paragraphs for run in p.runs]
    assert runs[0].text == "68%" and runs[0].font.size.pt >= 60
    assert sum(sh.text_frame.text.count("guessed less") for sh in sl.shapes if sh.has_text_frame) == 1, "said once, not also as a caption"
    assert r.design_pt[sid]["figure"] == runs[0].font.size.pt


def test_a_lean_proposition_shows_two_reasons_to_believe_and_notes_the_rest():
    rtbs = ["Lumen Water has served the region for 40 years.", "A weekly use note cut use by 5% in the 2025 smart meter pilot.",
            "Smart meters already reach 38% of homes."]
    s = {"type": "proposition", "blocks": [{"kind": "fromto", "from": "a", "to": "b"},
                                           {"kind": "bullets", "title": layouts.RTB_TITLE, "items": [{"text": t, "refs": ["brief:x"]} for t in rtbs]}]}
    assert [(m[0], m[1], m[2]) for m in layouts._rtb_moves(s)] == [(1, 2, rtbs[2])], "the third to the notes, word for word"


def test_a_word_count_never_takes_the_recipes_layout_away():
    from deck import repair
    s = {"type": "objective", "layout": {"id": "objective_panel", "chosen_by": "rule", "alternatives": ["statement_points"]}}
    env = {"deck": {"slides": {"s2": s}, "order": ["s2"]}, "fixes": {}, "policy": {}, "state": {"tried": set()}, "library": {},
           "prefer": {"objective": ["objective_panel", "statement_points"]}}
    ok, why = repair.available("switch_layout", {"slide": "s2", "check": "lean_words"}, env)
    assert not ok and "recipe" in why, "another layout shows the same words"
    assert repair.available("switch_layout", {"slide": "s2", "check": "min_font"}, env)[0], "a fit finding still may"
    assert repair.available("switch_layout", {"slide": "s2", "check": "lean_words"}, {**env, "prefer": {}})[0]


def test_the_recommended_route_keeps_its_line_and_cards_with_none_are_short(graphics_on, tmp_path):
    from deck.tests import test_look_v3_layouts as M
    d, sid = _routes_deck()
    s = d["slides"][sid]
    s["blocks"][1] = dict(s["blocks"][1], aside="also")
    assert 0 not in [m[1] for m in layouts._aside_moves(s, "review")], "the recommended route's line is never moved to the notes"
    s["blocks"] = [s["blocks"][0], s["blocks"][2]]   # no route has a line
    r, prs = M._render(d, tmp_path)
    cards = [sh for sh in M._slide_of(r, prs, sid).shapes if sh.name == "Route card"]
    assert len(cards) == 3 and max(c.height for c in cards) / 914400 < 3.0, "names only: the cards are as tall as the names"
