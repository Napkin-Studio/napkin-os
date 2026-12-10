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
