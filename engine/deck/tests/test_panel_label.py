"""Package 52: a designed panel (image from a panel) carries no 'Illustrative' picture label in the web, PDF or pptx render; real pictures keep
theirs and a flagged Production picture keeps its Flagged label. Offline. Run from engine/: ``PYTHONPATH=. python3 -m pytest deck/tests/test_panel_label.py``."""
from __future__ import annotations

from types import SimpleNamespace

from deck import images, render_pptx, render_web


def im(kind, status="made", **extra):
    return {"asset": "a1", "aspect": "16:9", "status": status, "from": {"kind": kind}, **extra}


def web(image):
    s = {"type": "cover"}
    html, _ = render_web.picture_markup("s1", s, {("s1", "hero"): image}, {"a1": b"x"}, lambda a, p: "x.png", "Illustrative")
    return html


def pill(image):
    calls = []
    stub = SimpleNamespace(_label_text=lambda i: images.picture_label(i, "Illustrative") + images.flag_suffix(i),
                           rect=lambda *a, **k: calls.append("rect"), text=lambda *a, **k: calls.append("text"))
    render_pptx.Renderer._label_pill(stub, None, 0, 0, image, 1.0)
    return calls


def test_web_panel_has_no_label():
    out = web(im("panel"))
    assert "<figure" in out and "plabel" not in out and "Illustrative" not in out


def test_web_real_pictures_keep_the_label():
    for kind in ("generated", "upload", "brand", "territory_frame", "production"):
        assert "plabel" in web(im(kind)), kind


def test_web_flagged_production_keeps_flagged():
    out = web(im("production", status="flagged"))
    assert "plabel flagged" in out and "Production" in out


def test_pptx_panel_has_no_label_and_real_picture_has():
    assert pill(im("panel")) == []
    assert pill(im("generated")) == ["rect", "text"]


def test_pptx_flagged_production_keeps_its_label():
    assert pill(im("production", status="flagged")) == ["rect", "text"]
