"""Model cards (features/claude-layer.clan, Step 0): one loader per guide, cards cut to what Claude reads, the sources
never sent, and an unreadable guide giving no cards rather than a failure. No model is called."""

from __future__ import annotations

import json

import model_cards
from contracts_dir import contracts_dir


def test_the_image_card_is_cut_to_what_claude_reads():
    guide = json.loads((contracts_dir() / "image-model-guide.json").read_text())
    mid, raw = next((m, c) for m, c in guide["models"].items() if c.get("sources") or c.get("wrap"))
    card = model_cards.image_card(mid)
    assert card and set(card) <= set(model_cards.IMAGE_SENT)
    assert "sources" not in card and "wrap" not in card and card["label"] == raw["label"]
    assert model_cards.image_card("no_such_model") is None


def test_a_video_card_keeps_its_sent_fields_only():
    guide = {"version": "t", "sources": ["somewhere"], "models": {"veo3.1": {
        "label": "Veo 3.1", "kind": "clip", "about": "a", "dialect": "d", "motion": "m", "audio": "native",
        "takeForm": "t", "strengths": ["s"], "failures": ["f"], "sources": ["x"], "routed": True}}}
    card = model_cards.video_card("veo3.1", guide)
    assert set(card) == {"label", "kind", "about", "dialect", "motion", "audio", "takeForm", "strengths", "failures"}


def test_cards_by_op_read_the_right_guide(monkeypatch):
    monkeypatch.setattr(model_cards, "video_guide", lambda: {"models": {"m": {"label": "V", "kind": "clip", "about": "v"}}})
    monkeypatch.setattr(model_cards, "image_guide", lambda: {"models": {"m": {"label": "I", "kind": "redraw", "about": "i"}}})
    assert model_cards.card_for_op("clip", "m")["label"] == "V"
    assert model_cards.card_for_op("clip_patch", "m")["label"] == "V"
    assert model_cards.card_for_op("region_edit", "m")["label"] == "I"


def test_the_bundled_video_guide_loads():
    assert set(model_cards.video_guide()) >= {"version", "models"}


def test_an_unreadable_guide_gives_no_cards(tmp_path, monkeypatch, caplog):
    monkeypatch.setenv("CONTRACTS_DIR", str(tmp_path))
    (tmp_path / "video-model-guide.json").write_text("{not json")
    assert model_cards._load("video-model-guide.json") == {"version": "missing", "models": {}}
    assert model_cards._load("image-model-guide.json") == {"version": "missing", "models": {}}
    assert "could not be read" in caplog.text
