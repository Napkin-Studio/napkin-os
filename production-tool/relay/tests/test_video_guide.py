"""The video model guide's content (features/claude-layer.clan, item 13, lane C): a card for every video-op model the
capability sheets route (the mock models aside), each valid against its schema, written for its own op, saying what
the sheet says, and sent to Claude without its sources. check.py refuses a sheet model with no card. No model is called."""

from __future__ import annotations

import json
import shutil
import subprocess
import sys

import jsonschema

import model_cards
from contracts_dir import contracts_dir

VIDEO_OPS = ("clip", "clip_edit", "clip_patch", "cutdown")


def _guide() -> dict:
    return json.loads((contracts_dir() / "video-model-guide.json").read_text())


def _sheets() -> dict:
    return {p.stem: json.loads(p.read_text()) for p in sorted((contracts_dir() / "capabilities").glob("*.json"))}


def _routed() -> dict[str, set[str]]:
    """model -> the video ops a sheet routes it on (the mock models aside)."""
    out: dict[str, set[str]] = {}
    for sh in _sheets().values():
        for op in VIDEO_OPS:
            spec = sh["ops"].get(op)
            for s in ([spec, *spec.get("alternates", [])] if spec else []):
                if ((sh.get("models") or {}).get(s["model"]) or {}).get("maker") != "napkin":
                    out.setdefault(s["model"], set()).add(op)
    return out


def test_every_routed_video_model_has_a_card_and_every_card_a_routed_model():
    guide, routed = _guide(), _routed()
    assert set(routed) == set(guide["models"])
    assert len(routed) == 12  # the twelve on capabilities/runway.json (2026-12-06)
    assert "mock" not in guide["models"] and "magnific_video_upscaler_creative" not in guide["models"]


def test_the_guide_is_valid_and_its_sources_are_listed():
    schema = json.loads((contracts_dir() / "video-model-guide.schema.json").read_text())
    guide = _guide()
    jsonschema.Draft202012Validator(schema).validate(guide)
    assert guide["sources"] and all(c.get("sources") for c in guide["models"].values())


def test_each_card_is_written_for_an_op_the_sheet_routes_it_on_and_says_how_to_write_for_it():
    routed = _routed()
    for mid, card in _guide()["models"].items():
        assert card["kind"] in routed[mid], mid
        for field in ("inputs", "dialect", "motion", "audio"):
            assert card.get(field), (mid, field)
        assert card.get("strengths") and card.get("failures"), mid


def test_a_take_model_has_a_take_form_and_the_cards_agree_with_the_sheet():
    sheet = _sheets()["runway"]
    clip = {s["model"]: s for s in [sheet["ops"]["clip"], *sheet["ops"]["clip"]["alternates"]]}
    guide = _guide()["models"]
    for mid, spec in clip.items():
        if ((spec.get("video") or {}).get("take") or {}).get("ok"):
            assert guide[mid].get("takeForm"), mid
        prompt_max = (sheet["models"].get(mid) or {}).get("promptMax")
        if prompt_max:
            assert f"{prompt_max:,}" in guide[mid]["inputs"], (mid, prompt_max)  # the card says the sheet's limit
        lo, hi = spec.get("minS"), spec.get("maxS")
        if lo and hi:
            assert f"{lo}-{hi} s" in guide[mid]["inputs"], (mid, lo, hi)
    assert "4, 6 or 8 s" in guide["veo3.1"]["inputs"] and "4, 6 or 8 s" in guide["veo3.1_fast"]["inputs"]
    # The sheet's own warnings are on the cards: Seedance refuses photoreal faces; Kling 3.0 takes no pictures.
    assert "photoreal" in guide["seedance2_5"]["about"] and "photoreal" in guide["seedance2_fast"]["about"]
    assert sheet["ops"]["clip"]["alternates"][3]["refs"]["max"] == 0 and "no reference pictures" in guide["kling3.0_pro"]["inputs"]


def test_seen_live_is_true_only_where_our_notes_have_a_live_check():
    guide = _guide()["models"]
    live = {m for m, c in guide.items() if c.get("seenLive")}
    assert live == {"veo3.1", "veo3.1_fast", "gemini_omni_flash_1.1", "wan3", "seedance2_5", "aleph2", "klingO3_standard"}
    for m in set(guide) - live:
        assert "not tried" in guide[m]["about"], m


def test_the_card_claude_reads_never_carries_its_sources():
    model_cards.video_guide.cache_clear()
    for mid in _guide()["models"]:
        card = model_cards.video_card(mid)
        assert card and "sources" not in card and set(card) <= set(model_cards.VIDEO_SENT)
        assert "http" not in json.dumps(card)
    assert model_cards.card_for_op("clip", "veo3.1")["label"] == "Veo 3.1"


def _check(contracts) -> subprocess.CompletedProcess:
    return subprocess.run([sys.executable, str(contracts / "check.py")], capture_output=True, text=True)


def test_check_py_refuses_a_routed_video_model_with_no_card(tmp_path):
    contracts = tmp_path / "contracts"
    shutil.copytree(contracts_dir(), contracts)
    ok = _check(contracts)
    assert "✓ every video-op model of the sheets has a card in video-model-guide.json" in ok.stdout, ok.stdout + ok.stderr
    guide = json.loads((contracts / "video-model-guide.json").read_text())
    del guide["models"]["hailuo3"]
    (contracts / "video-model-guide.json").write_text(json.dumps(guide))
    bad = _check(contracts)
    assert bad.returncode != 0
    assert "capabilities/runway.json routes hailuo3 on clip, but it has no card" in bad.stdout + bad.stderr
