"""Claude picks what each job is sent (features/pt-claude-picks.clan, owner 2026-12-11).

The web sends a job two lists: `refs`, the pictures it was asked to send (required, at most 14), and `offered`, every
other picture in its scope with where it came from (a named key's other views, references on a linked board, a linked
Film's frames), up to the op's limit. This module is the relay's whole rule for the second list:

- `prepare` cuts `offered` to the op's limit (its opReads `offers`, lowered by config director.offerMax), drops any candidate that
  is already a required ref or a picture the job sends anyway (anchor, previous, the edited image), and moves one the
  words name outright into `refs` (a name in the words is asked for);
- `room` is what the routed model has left once the required refs and the reserved pictures are counted (the sheet's
  refs.max, refs.maxCharacter, refs.maxObject): Dex is told it, and `hold_room` enforces it after Dex, keeping the
  additions in the order Dex listed them and dropping the last ones past it;
- `fallback_picks` is the passthrough's rule when Claude is off, fails or is out of time: for each required character
  front, the offered view of that key that matches the shot's camera words (back, side, three-quarter), within the
  room. Nothing else offered goes without Claude;
- `left` is what History says of the pictures that did not go: how many, and the ones not carded in time.

No model call here, and nothing outside the job input and the sheet.
"""

from __future__ import annotations

import re

# The most candidates one job of each op offers Claude: its `offers` in the shared per-op table (common.schema.json
# opReads, features/pt-context-budgets.clan), which the web reads too (web/src/jobs/candidates.ts). An op without it
# offers none.
from brief import OP_READS
OFFERS: dict[str, int] = {op: int(row["offers"]) for op, row in OP_READS.items() if row.get("offers")}
OFFER_OPS = tuple(OFFERS)
# The most any op offers (relay-api JobInput.offered maxItems; a test keeps them equal).
OFFER_MAX = max(OFFERS.values(), default=0)
# The views of a key the fixed rule matches to camera words, by variant name (web/src/jobs/select.ts VIEW_ORDER).
VIEWS = ("three-quarter", "side", "back")
# Camera words for each view, read from the shot's action, direction, camera and the person's words.
VIEW_WORDS = {
    "back": re.compile(r"\bfrom (?:behind|the back)\b|\b(?:back|rear) view\b|\bback to (?:the )?camera\b"
                       r"|\b(?:her|his|their) backs? (?:is |are )?(?:to|turned)\b|\bseen from behind\b"
                       r"|\bwalks? away from (?:the )?camera\b|\bbacks? turned\b", re.I),
    "side": re.compile(r"\bin profile\b|\bprofile (?:shot|view)\b|\bside[- ]on\b|\bside view\b|\bfrom the side\b", re.I),
    "three-quarter": re.compile(r"\bthree[- ]quarters?\b|\b3/4\b", re.I),
}
WHY = {
    "back": "the shot is from behind; only the front was asked for",
    "side": "the shot is side-on; only the front was asked for",
    "three-quarter": "the shot is three-quarter; only the front was asked for",
}


def offer_max(op: str, director_cfg: dict | None = None) -> int:
    """The op's limit, lowered (never raised) by config director.offerMax; 0 when the op takes no candidates."""
    own = OFFERS.get(op, 0)
    cap = (director_cfg or {}).get("offerMax")
    return own if cap is None else max(0, min(own, int(cap)))


def _sha(item: dict) -> str | None:
    return (item.get("asset") or {}).get("sha256")


def _named_outright(payload: dict) -> set[str]:
    from names import _named
    return _named(payload)


def prepare(op: str, payload: dict, director_cfg: dict | None = None) -> dict:
    """The job input with `offered` as Dex and the passthrough may read it: cut to the op's limit, without a picture the
    job already sends, and with any candidate the words name outright moved into `refs` (within their 14). The same dict
    when nothing changes."""
    offered = list(payload.get("offered") or [])
    if not offered:
        return payload
    limit = offer_max(op, director_cfg)
    refs = list(payload.get("refs") or [])
    sent = {_sha(r) for r in refs}
    sent |= {(payload.get(k) or {}).get("sha256") for k in ("anchorFrame", "previousFrame", "image")}
    named = _named_outright(payload)
    kept: list[dict] = []
    for item in offered:
        if _sha(item) in sent:
            continue
        if item.get("name") in named and len(refs) < 14:
            refs.append({k: v for k, v in item.items() if k != "from"})
            sent.add(_sha(item))
            continue
        sent.add(_sha(item))
        kept.append(item)
    out = {k: v for k, v in payload.items() if k != "offered"}
    if refs:
        out["refs"] = refs
    if kept[:limit]:
        out["offered"] = kept[:limit]
    return out


def reserved(op: str, payload: dict, *, continuity: bool = False, sends: set[str] | None = None) -> int:
    """The pictures that go as refs besides `refs`: anchorFrame, previousFrame, and the edited image of an edit.

    With `continuity` (director.v22, features/pt-storyboard-continuity.clan) the frame before is Claude's to send, so it
    takes a place only when the job sends it, and so does @anchor on a redraw: `sends`, the hashes the provider job
    sends (after Dex), or None before Dex, when a frame's @anchor counts (it always goes) and @previous does not."""
    edited = int(op in ("region_edit", "frame_edit"))
    if not continuity:
        return sum(1 for k in ("anchorFrame", "previousFrame") if payload.get(k)) + edited
    anchor = (payload.get("anchorFrame") or {}).get("sha256")
    previous = (payload.get("previousFrame") or {}).get("sha256")
    if sends is None:
        return int(bool(anchor) and op == "frame") + edited
    return int(bool(anchor) and anchor in sends) + int(bool(previous) and previous in sends and previous != anchor) + edited


def room(op: str, payload: dict, sheet: dict | None, *, continuity: bool = False, sends: set[str] | None = None) -> dict:
    """What the routed model has left for additions: {total, character, object}, never below 0. A sheet with no limit
    on a kind leaves room for every candidate. `continuity` and `sends`: as `reserved` counts @anchor and @previous."""
    limits = (sheet or {}).get("refs") or {}
    refs = payload.get("refs") or []
    many = len(payload.get("offered") or []) + len(refs) + 14
    res = reserved(op, payload, continuity=continuity, sends=sends)
    chars = sum(r.get("role") == "character" for r in refs)
    total = (limits.get("max", many) if limits else many) - res - len(refs)
    character = limits.get("maxCharacter", many) - chars
    obj = (limits["maxObject"] - res if limits.get("maxObject") is not None else many) - (len(refs) - chars)
    return {"total": max(0, total), "character": max(0, character), "object": max(0, obj)}


def hold_room(job_refs: list[dict], order: list[str], offered: set[str], space: dict) -> tuple[list[dict], list[str]]:
    """The provider job's refs with its additions (refs whose sha256 is in `offered`) kept within `space`, in the order
    Dex listed them (`order`, wire tags; an addition it did not list goes last), and the tags dropped past it. A
    `character` ref counts against the character room; every other role against the object room."""
    rank = {name: i for i, name in enumerate(order)}
    additions = sorted((r for r in job_refs if r["sha256"] in offered), key=lambda r: rank.get(r["name"], len(rank)))
    used = {"total": 0, "character": 0, "object": 0}
    keep: set[int] = set()
    dropped: list[str] = []
    for r in additions:
        kind = "character" if r.get("role") == "character" else "object"
        if used["total"] < space["total"] and used[kind] < space[kind]:
            used["total"] += 1
            used[kind] += 1
            keep.add(id(r))
        else:
            dropped.append(r["name"])
    return [r for r in job_refs if r["sha256"] not in offered or id(r) in keep], dropped


def camera_words(payload: dict) -> str:
    """The words that say where the camera is: the shot's action, direction and camera, and the person's words."""
    shot = payload.get("shot") or {}
    cam = shot.get("camera") or {}
    return " ".join(str(x) for x in (shot.get("action"), shot.get("direction"), shot.get("direction_condensed"),
                                     payload.get("text"), cam.get("size"), cam.get("angle")) if x).replace("_", " ")


def view_of(words: str) -> str | None:
    """The view the camera words ask for, back first (a shot from behind may still say "her profile"), or None."""
    for view in ("back", "side", "three-quarter"):
        if VIEW_WORDS[view].search(words or ""):
            return view
    return None


def fallback_picks(op: str, payload: dict, sheet: dict | None) -> list[tuple[dict, str]]:
    """Without Claude: for each required character front (`<key>_front`, role character), the offered `<key>_<view>`
    whose view the camera words ask for, within the room, each with why. Nothing else offered goes."""
    offered = payload.get("offered") or []
    view = view_of(camera_words(payload)) if offered else None
    if not view:
        return []
    space = dict(room(op, payload, sheet))
    picks: list[tuple[dict, str]] = []
    for r in payload.get("refs") or []:
        name = r.get("name") or ""
        if r.get("role") != "character" or not name.endswith("_front"):
            continue
        key = name[: -len("_front")]
        hit = next((o for o in offered if o.get("name") == f"{key}_{view}" and o not in (p for p, _ in picks)), None)
        if hit is None or space["total"] < 1 or space["character"] < 1:
            continue
        space["total"] -= 1
        space["character"] -= 1
        picks.append((hit, WHY[view]))
    return picks


def left(offered: list[dict], added: list[dict], uncarded: list[str]) -> dict | None:
    """History's line on what did not go (director output `left`): how many of `offered` the job did not send, and the
    wire tags of those not carded in time. None when nothing was offered."""
    if not offered:
        return None
    sent = {a.get("name") for a in added or []}
    count = sum(1 for o in offered if (o.get("tag") or o.get("name")) not in sent)
    out: dict = {"count": max(0, min(40, count))}
    if uncarded:
        out["uncarded"] = [t[:16] for t in uncarded[:40]]
    return out
