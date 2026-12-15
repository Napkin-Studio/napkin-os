"""What one size needs to work on its own terms (features/art-director.clan, owner 2026-12-06): the size planner's
format guide, contracts/format-guide.json, resolved for a size: its channel's defaults, then its shape's composition,
then its format's own overrides. Only the entries for the sizes of one plan job go to Claude (sizeplan.SizePlanner), and
the relay holds Claude's plan to the numbers it can check cheaply (sizeplan.settle: the line box no shorter than one
line at the least cap height, the logo box no smaller than the least logo), saying so in the plan's words when a rule
cannot be met. Nothing is trimmed silently.
"""

from __future__ import annotations

import json
import logging
from functools import lru_cache

from contracts_dir import contracts_dir

log = logging.getLogger(__name__)

LINE_BOX = 1.18 / 0.72   # one line's box height for a cap height (the web's layout.ts: cap / 0.72 x 1.18)
FIELDS = ("seen", "dwellS", "distance", "copyMaxWords", "leads", "lineCapMin", "productMin", "logoMin", "logoCorner",
          "cta", "uiClear", "composition", "avoid")


@lru_cache(maxsize=1)
def load() -> dict | None:
    """The guide, or None when this build has none (the planner then plans without it, as before)."""
    try:
        return json.loads((contracts_dir() / "format-guide.json").read_text())
    except (OSError, ValueError):
        log.exception("format-guide.json could not be read; sizes are planned without the guide")
        return None


def shape_of(delivery: dict, guide: dict) -> dict | None:
    r = delivery["width"] / delivery["height"]
    return next((s for s in guide.get("shapes") or [] if s["minRatio"] <= r < s["maxRatio"]), None)


def for_size(size: dict, guide: dict | None = None) -> dict | None:
    """One size's guide entry: {shape, seen, dwellS, ..., avoid}. None for a channel the guide does not cover (a film)."""
    guide = guide if guide is not None else load()
    if not guide:
        return None
    base = (guide.get("channels") or {}).get(size.get("channel"))
    if not base:
        return None
    out = {k: base[k] for k in FIELDS if k in base}
    shape = shape_of(size["delivery"], guide)
    avoid = list(base.get("avoid") or [])
    if shape:
        out["shape"] = shape["id"]
        out["composition"] = f"{shape['composition']} {base.get('composition', '')}".strip()
        avoid += shape.get("avoid") or []
    own = (guide.get("formats") or {}).get(size.get("formatId")) or {}
    for k in FIELDS:
        if k in own and k != "avoid":
            out[k] = own[k]
    avoid += own.get("avoid") or []
    out["avoid"] = list(dict.fromkeys(avoid))
    return out


def line_min_h(entry: dict | None) -> float:
    """The least height of the line's box, a share of the size's height: one line at the least cap height."""
    return round((entry or {}).get("lineCapMin", 0) * LINE_BOX, 4)


def logo_min_h(entry: dict | None, delivery: dict) -> float:
    """The least height of the logo's box, a share of the size's height (logoMin is a share of the shorter side)."""
    short = min(delivery["width"], delivery["height"])
    return round((entry or {}).get("logoMin", 0) * short / delivery["height"], 4)


def words_in(text: str | None) -> int:
    return len((text or "").split())
