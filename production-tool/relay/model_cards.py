"""Model cards: what each image and video model takes, how to write for it and how it fails, in our own words
(features/claude-layer.clan; the image cards since features/art-director.clan, decision C).

The cards live in contracts/image-model-guide.json and contracts/video-model-guide.json, bundled in the Lambda zip.
Each loader reads its file once; a file that cannot be read is logged and gives an empty guide, so a model is then
offered with its sheet alone and no job fails for want of a card.

A card goes to Claude cut to its *_SENT fields: never its `sources` (they stay in the file) nor the relay's own
wrapping (`wrap`, which formats.py reads). Readers: the size planner (sizeplan.py), Dex (director.sheet_for, on the
job's routed model and, on Auto, each candidate) and the edit planner (editplan.py).
"""

from __future__ import annotations

import json
import logging
from functools import lru_cache

from contracts_dir import contracts_dir

log = logging.getLogger("relay.model_cards")

IMAGE_GUIDE = "image-model-guide.json"
VIDEO_GUIDE = "video-model-guide.json"

# What of a card goes to Claude.
IMAGE_SENT = ("label", "kind", "about", "seenLive", "inputs", "references", "dialect", "strengths", "failures")
VIDEO_SENT = ("label", "kind", "about", "seenLive", "inputs", "dialect", "motion", "audio", "takeForm", "strengths",
              "failures")


def _load(name: str) -> dict:
    try:
        return json.loads((contracts_dir() / name).read_text())
    except Exception:
        log.exception("%s could not be read; models are offered without their cards", name)
        return {"version": "missing", "models": {}}


@lru_cache(maxsize=1)
def image_guide() -> dict:
    """contracts/image-model-guide.json, or an empty guide (logged) when it cannot be read."""
    return _load(IMAGE_GUIDE)


@lru_cache(maxsize=1)
def video_guide() -> dict:
    """contracts/video-model-guide.json, or an empty guide (logged) when it cannot be read."""
    return _load(VIDEO_GUIDE)


def cut(card: dict | None, sent: tuple[str, ...]) -> dict | None:
    """A card cut to the fields Claude reads, or None for no card."""
    if not card:
        return None
    return {k: card[k] for k in sent if k in card}


def image_card(model: str, guide: dict | None = None) -> dict | None:
    """One image model's card as Claude reads it, or None when the guide has none."""
    return cut(((guide or image_guide()).get("models") or {}).get(model), IMAGE_SENT)


def video_card(model: str, guide: dict | None = None) -> dict | None:
    """One video model's card as Claude reads it, or None when the guide has none."""
    return cut(((guide or video_guide()).get("models") or {}).get(model), VIDEO_SENT)


VIDEO_OPS = ("clip", "clip_edit", "clip_patch", "cutdown")


def card_for_op(op: str, model: str) -> dict | None:
    """The card of `model` from the guide of `op`'s kind: video ops read the video guide, the rest the image guide."""
    return video_card(model) if op in VIDEO_OPS else image_card(model)
