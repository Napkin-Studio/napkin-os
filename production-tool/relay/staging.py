"""Storyboard frames that follow on (features/pt-storyboard-continuity.clan, owner 2026-12-16; contracts README item 44).

Behind config `flags.storyboardContinuity` (off by default). This module is the relay's own rules for it that need no
model call:

- `without_continuity` is the request as the relay keeps it with the flag off: a shot's `staging` (on `input.shot` and
  each of `input.shots`) and a check's `before` and `staging` dropped, so the job runs exactly as before the flag;
- `settle_plan` holds a shot list's `staging`, `continues_from` and `needs_views` to what the schema cannot say (a
  `continues_from` that is not an earlier shot, a view of a key the shot does not show), dropping what does not hold and
  never refusing the plan for it; with an older prompt it drops the three fields (they are director.v22's).
"""

from __future__ import annotations

PLAN_FIELDS = ("staging", "continues_from", "needs_views")
# What Dex is told each continuity frame is (Relay._pictures_for; the director eval sends the same words).
ANCHOR_SEEN = "@anchor, shot 1's frame"
PREVIOUS_SEEN = "@previous, the frame before"
BOTH_SEEN = "@anchor and @previous, shot 1's frame and the frame before"
# Under the flag (director.v22): @anchor is light and colour only, and the frame before is Dex's to send.
ANCHOR_SEEN_V22 = "@anchor, shot 1's frame: its light and colour only"
PREVIOUS_SEEN_V22 = "@previous, the frame before: send it only when this shot follows on from it"
BOTH_SEEN_V22 = "@anchor and @previous, shot 1's frame and the frame before: its light and colour only"
SEEN_PX = 512


def _without_staging(shot):
    if isinstance(shot, dict) and "staging" in shot:
        return {k: v for k, v in shot.items() if k != "staging"}
    return shot


def without_continuity(req: dict) -> dict:
    """The request with the flag's additive fields dropped; the same dict when it carries none."""
    inp = req.get("input") or {}
    out = None
    if isinstance(inp.get("shot"), dict) and "staging" in inp["shot"]:
        out = dict(inp)
        out["shot"] = _without_staging(inp["shot"])
    if isinstance(inp.get("shots"), list) and any(isinstance(s, dict) and "staging" in s for s in inp["shots"]):
        out = dict(out or inp)
        out["shots"] = [_without_staging(s) for s in inp["shots"]]
    chk = inp.get("check")
    if isinstance(chk, dict) and ("before" in chk or "staging" in chk):
        out = dict(out or inp)
        out["check"] = {k: v for k, v in chk.items() if k not in ("before", "staging")}
    return req if out is None else {**req, "input": out}


def frames_seen(inp: dict, continuity: bool) -> list[tuple[str, int, str]]:
    """The continuity frames Dex looks at on a frame (and, under the flag, a redraw): [(url, px, what it is)], @anchor then
    @previous, once when they are the same picture."""
    anchor, previous = inp.get("anchorFrame") or {}, inp.get("previousFrame") or {}
    a_said, p_said, both = (ANCHOR_SEEN_V22, PREVIOUS_SEEN_V22, BOTH_SEEN_V22) if continuity else (ANCHOR_SEEN, PREVIOUS_SEEN, BOTH_SEEN)
    items: list[tuple[str, int, str]] = []
    if anchor.get("url"):
        items.append((anchor["url"], SEEN_PX, a_said))
    if previous.get("url") and previous.get("sha256") != anchor.get("sha256"):
        items.append((previous["url"], SEEN_PX, p_said))
    elif previous.get("url") and items:
        items[-1] = (anchor["url"], SEEN_PX, both)
    return items


def _key(subject: str) -> str:
    """A shot ref's key: `maya` of `maya`, `maya_front`, `maya_three-quarter`."""
    return str(subject or "").split("_", 1)[0]


def settle_plan(shots: list[dict], continuity: bool) -> list[str]:
    """Hold each planned shot's continuity fields, in place; what was dropped, in plain words (for the log). Without
    `continuity` (an older prompt) the three fields go. With it: `staging` is trimmed (and dropped when empty), a
    `continues_from` that is not an earlier shot's number is dropped, and `needs_views` keeps only views of a key the
    shot's refs name, once each."""
    said: list[str] = []
    for i, shot in enumerate(shots, start=1):
        if not isinstance(shot, dict):
            continue
        if not continuity:
            for f in PLAN_FIELDS:
                if f in shot:
                    shot.pop(f)
                    said.append(f"shot {i}: {f} is director.v22's, dropped")
            continue
        if "staging" in shot:
            text = str(shot.get("staging") or "").strip()
            if text:
                shot["staging"] = text
            else:
                shot.pop("staging")
        if "continues_from" in shot:
            n = shot.get("continues_from")
            if not isinstance(n, int) or isinstance(n, bool) or not 1 <= n < i:
                shot.pop("continues_from")
                said.append(f"shot {i}: continues_from {n!r} is not an earlier shot, dropped")
        if "needs_views" in shot:
            keys = {_key(r) for r in shot.get("refs") or []}
            kept: list[str] = []
            for v in shot.get("needs_views") or []:
                if isinstance(v, str) and _key(v) in keys and v not in kept:
                    kept.append(v)
                else:
                    said.append(f"shot {i}: needs view {v!r} of no one it shows, dropped")
            shot["needs_views"] = kept
    return said

