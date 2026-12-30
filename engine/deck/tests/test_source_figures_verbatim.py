"""deck-simple-plan, the cover fixes (owner 2026-12-08), seen on the local Marl and Maker run (an invented brand): a figure a source wrote stays as written."""
from __future__ import annotations

import copy
import io
import json
from pathlib import Path
from types import SimpleNamespace

from PIL import Image, ImageDraw

from deck import finish, inputs, look, numfmt, pitch_ready, render_pptx, render_web, sourced, spec, stages
from deck import from_territory as ft

INK, PAPER = "2E402E", "E8DCBE"


def _png(fill_main, fill_mark="E8DCBE") -> bytes:
    """A wordmark like the one that vanished: a big shape in ``fill_main`` and a small mark, on transparency."""
    im = Image.new("RGBA", (300, 120), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    rgb = lambda h: tuple(int(h[i:i + 2], 16) for i in (0, 2, 4)) + (255,)   # noqa: E731
    d.rectangle((90, 30, 290, 60), fill=rgb(fill_main))
    d.ellipse((10, 10, 80, 110), fill=rgb(fill_main))
    d.ellipse((25, 25, 65, 95), fill=rgb(fill_mark))
    buf = io.BytesIO()
    im.save(buf, "PNG")
    return buf.getvalue()


# ---- 3. a figure a source wrote stays as written ------------------------------------------------------------------------------------

def test_a_source_figure_is_not_converted_but_an_engine_figure_is():
    line = "Made in Co. Meath from oats grown within 30 miles of the mill."
    assert finish.metric_text(line, {"30 miles"}) == line
    assert "km" in finish.metric_text("Vans cover 40 miles a day.", {"30 miles"}), "a figure no source wrote still reads in metric"


def test_source_figures_come_from_the_brief_and_the_research():
    inp = inputs.from_upstream({"upstream": {"brief-1": {"background": "Oats grown within 30 Miles of the mill.", "objectives": "x"}}},
                               {"facts": [{"id": "f_1", "entity": "e", "key": "k", "value": "a 9,300 gallons tank", "status": "active"}], "findings": []})
    assert {"30 miles", "9,300 gallons"} <= set(finish.source_figures(inp))


def test_a_render_keeps_the_source_figure(monkeypatch):
    deck = {"meta": {"finish": {"market": "metric", "source_figures": ["30 miles"]}}}
    numfmt.set_units(deck)
    try:
        assert numfmt.format_text("within 30 miles of the mill") == "within 30 miles of the mill"
        assert "US figure" in numfmt.format_text("within 40 miles of the mill")
    finally:
        numfmt.set_units({})
