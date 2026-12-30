"""UAT 2026-12-01: the render-time unit pass rewrote a picture's base64 ("/6lB" -> "about 2.7 kg (US figure: 6lB)") inside its src, so the
picture broke in the web deck and the PDF (the PPTX was fine). An address is never words: no money or unit form touches it."""
from __future__ import annotations

from deck import finish, numfmt, render_web


def _metric(monkeypatch):
    monkeypatch.setattr(numfmt, "UNITS_METRIC", True)


def test_a_data_uri_is_never_rewritten(monkeypatch):
    _metric(monkeypatch)
    uri = "data:image/png;base64,iVBORw0KGgo/6lB+12lbs/9gallons=3 miles+EUR1500/"
    assert numfmt.format_text(uri) == uri
    assert render_web._a(uri) == uri.replace("&", "&amp;")


def test_a_link_is_never_rewritten(monkeypatch):
    _metric(monkeypatch)
    for url in ("https://example.com/6lb/12-miles", "/assets/3lb.png", "#s06", "blob:abc/5lb"):
        assert numfmt.format_text(url) == url


def test_a_unit_glued_to_base64_punctuation_is_not_a_figure():
    assert finish.metric_text("AAAA/6lB") == "AAAA/6lB"
    assert finish.metric_text("AA+9lbs=") == "AA+9lbs="


def test_words_still_read_in_metric(monkeypatch):
    _metric(monkeypatch)
    assert numfmt.format_text("It weighs 6 lb.") == "It weighs about 2.7 kg (US figure: 6 lb)."
    assert "litres" in numfmt.format_text("They use 9,300 gallons a year.")
