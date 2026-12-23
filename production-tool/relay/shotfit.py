"""An exact number of shots (features/pt-step-controls.clan, phase 1): which counts fit a film's length, and the words
a plan is refused with when they do not.

One rule in the contracts (common.schema.json shotFit, the storyboard's own bounds: 1 to 10 s a shot on average), which
the web reads too (web/src/lib/shots.ts countFits); both test against contracts/examples/shot-fit.json. A count that does
not fit is refused before Dex is called, so nothing is spent, with the two fixes the web offers as buttons.
"""

from __future__ import annotations

import json
from typing import Optional

from contracts_dir import contracts_dir

FIT: dict = json.loads((contracts_dir() / "common.schema.json").read_text())["$defs"]["shotFit"]["const"]
MAX_TARGET_S = 600  # JobInput.targetS's maximum


class CountRefused(ValueError):
    """A count that cannot fit the length, refused by the passthrough's plan (the relay refuses it at admission first)."""


def misfit(count: int, target_s: float) -> Optional[dict]:
    """None when `count` drawn shots fit `target_s` seconds; else {"why": "short" | "long", "fixes": {"targetS"?, "count"?}}:
    the length that fits the count and the count that fits the length, each only inside its bounds."""
    lo, hi = FIT["minShotS"], FIT["maxShotS"]
    if count * lo <= target_s <= count * hi:
        return None
    why = "short" if target_s < count * lo else "long"
    length = count * (lo if why == "short" else hi)
    fit_count = int(target_s // lo) if why == "short" else -int(-target_s // hi)
    fixes: dict = {}
    if 1 <= length <= MAX_TARGET_S:
        fixes["targetS"] = length
    if FIT["minCount"] <= fit_count <= FIT["maxCount"]:
        fixes["count"] = fit_count
    return {"why": why, "fixes": fixes}


def refusal(count: int, target_s: float) -> Optional[str]:
    """The words a count that cannot fit is refused with ("8 shots in 6 s is under a second each: make it 8 s, or 6
    shots."), or None when it fits."""
    got = misfit(count, target_s)
    if got is None:
        return None
    each = "under a second each" if got["why"] == "short" else f"over {FIT['maxShotS']:g} s each"
    fixes = got["fixes"]
    ways = ([f"make it {fixes['targetS']:g} s"] if "targetS" in fixes else []) + \
           ([f"{fixes['count']} shots"] if "count" in fixes else [])
    said = f"{count} shots in {target_s:g} s is {each}"
    return f"{said}: {', or '.join(ways)}." if ways else f"{said}. A shot runs {FIT['minShotS']:g} to {FIT['maxShotS']:g} s."


def wrong_count(planned: int, asked: int) -> str:
    """The words a plan with another count is refused with."""
    return f"The Producer planned {planned} {'shot' if planned == 1 else 'shots'}, not the {asked} asked for. Try again, or set Shots to Auto."
