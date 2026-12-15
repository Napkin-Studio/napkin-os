"""deck-simple-plan, the cover fixes (owner 2026-12-08), seen on the local Marl and Maker run (an invented brand): a part written fresh reads only the cited research."""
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


# ---- 5. a part written fresh reads the cited research only ---------------------------------------------------------------------------

def test_a_fresh_part_reads_only_the_cited_research(monkeypatch):
    board = json.loads((Path(__file__).resolve().parents[3] / "app/templates/ideation/example/data.json").read_text())
    board.pop("upstream", None)
    inp = inputs.from_upstream({"upstream": {"t": copy.deepcopy(board), "b": {"objectives": "sell", "insight": "x"}}},
                               {"facts": [{"id": "f_CITED", "entity": "e", "key": "k", "value": "1", "status": "active"},
                                          {"id": "f_NOISE", "entity": "e", "key": "k", "value": "2", "status": "active"}],
                                "findings": [{"id": "fi_1", "statement": "s", "status": "verified", "cites": ["f_CITED"]}]})
    c = ft.stage_c_from_document("t", board)
    smap = sourced.source_map(inp, None, c, ("t", board))
    seen = []

    def fake(stage, user, system):
        seen.append(user)
        return {"channel_roles": [], "measurement": [], "timeline": [], "process": []}, {"calls": 1, "usd": 0.1, "model": stages.MODELS[stage]}
    monkeypatch.setattr(stages, "_call", fake)
    sourced.write_fresh(inp, {"a": {"requirements": []}, "b": {}, "c": c}, None, ["plan"], {"executions": []}, smap)
    assert "f_CITED" in seen[0] and "f_NOISE" not in seen[0]
