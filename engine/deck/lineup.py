"""The line-up the person approves, and the slides they move out or have written (deck-lineup-ui, design step 3 of "one flow per deck type").

Three asks reach a build beside the approvals, each recorded in the Deck document by the page and sent by the middleware on every build:

* ``lineup`` ``{lineup: [slide types], by: human:<id>, at}`` (the document's ``run.lineup_choice``): the person's line-up from the
  storyline sign-off, where they untick a slide of the type's line-up or tick one of its alternatives. It is the type's line-up for the
  run (profiles.with_lineup): what they left out joins the alternatives, so the slides written are the same and nothing is paid twice.
* ``move_out`` ``[{id, by, at}]`` (``run.move_out``): Move out on a presented slide, the reverse of Make this slide; assemble.hold_reserve
  takes the slide out of the story into the reserve (held ``moved_out``). Checked by assemble.check_present_ask.
* ``write_slides`` ``[{type, by, at}]`` (``run.write_slides``): Add a slide, a slide type of the deck type's menu that it does not write
  (profiles.lineup_view's ``more``). Each is written once, live only, by ONE call on stage d's model and rules for that type's fields
  (stages.write_slide), recorded in ``<stages>/slide_writes.json`` with what it cost (its top-level usage counts in the run's spend,
  run_state.spent), and presented: the type joins the run's line-up. A written slide is kept for the stage d it was written beside; a
  stage d written again asks for it again.

No model is called in the tests: they pass their own ``call``.
"""
from __future__ import annotations

import json
import re
from pathlib import Path

from . import profiles

LEDGER = "slide_writes.json"
_WHO = re.compile(r"human:\S{1,120}")
#: The most slide types one deck has written on request (each is about $0.05-0.10).
WRITES_MAX = 6


class AskError(ValueError):
    """An ask the engine will not take as sent: the message says why."""


def _who_when(q: dict, what: str) -> None:
    if not (isinstance(q.get("by"), str) and _WHO.fullmatch(q["by"])):
        raise AskError(f"{what}: name the person who asked, human:<id>")
    if not (isinstance(q.get("at"), str) and q["at"].strip() and len(q["at"]) <= 64):
        raise AskError(f"{what}: say when it was asked")


def check_lineup_ask(profile: dict, raw) -> dict | None:
    """``{lineup, by, at}`` checked against the type (profiles.check_lineup), or None when there is no ask. Raises AskError."""
    if raw is None:
        return None
    if not isinstance(raw, dict):
        raise AskError("lineup must be an object {type, lineup, by, at}")
    _who_when(raw, "lineup")
    if raw.get("type") not in (None, profile["id"]):
        raise AskError(f"lineup: it was chosen for another deck type, so the {profile['label'].lower()}'s own line-up is shown")
    try:
        chosen = profiles.check_lineup(profile, raw.get("lineup"))
    except profiles.LineupError as e:
        raise AskError(f"lineup: {e}") from None
    return {"lineup": chosen, "by": raw["by"], "at": raw["at"]}


def request_types() -> tuple:
    from . import stages   # noqa: PLC0415  (stages puts the engine folder on the path; late, as run_deck imports it)
    return stages.REQUEST_TYPES


def check_write_asks(profile: dict, raw) -> tuple:
    """``(asks, left)``: the Add a slide asks ``[{type, by, at}]`` the deck type takes (a slide type it offers to write on request,
    lineup_view's ``more``; the first ask for a type kept) and the rows of those it does not (``status`` refused, with why: a type
    changed since the ask never stops the build). Raises AskError for a list that is not asks, or more than WRITES_MAX."""
    if raw is None or raw == []:
        return [], []
    if not isinstance(raw, list) or len(raw) > WRITES_MAX:
        raise AskError(f"write_slides must list at most {WRITES_MAX} asks {{type, by, at}}")
    offer = {x["type"] for x in (profiles.lineup_view(profile, request_types()) or {}).get("more") or []}
    out, left, seen = [], [], set()
    for q in raw:
        if not isinstance(q, dict) or not isinstance(q.get("type"), str):
            raise AskError("write_slides: each ask names a slide type")
        _who_when(q, "write_slides")
        if q["type"] in seen:
            continue
        seen.add(q["type"])
        row = {"type": q["type"], "by": q["by"], "at": q["at"]}
        if q["type"] not in offer:
            left.append({**row, "label": profiles.slide_words(q["type"]), "status": "refused",
                         "message": f"The {profile['label'].lower()} does not add this slide."})
        else:
            out.append(row)
    return out, left


def read_ledger(stages: Path) -> dict:
    try:
        v = json.loads((Path(stages) / LEDGER).read_text())
    except (OSError, ValueError):
        v = {}
    v = v if isinstance(v, dict) else {}
    u = v.get("usage") if isinstance(v.get("usage"), dict) else {}
    return {"writes": dict(v.get("writes") or {}), "usage": {"usd": float(u.get("usd") or 0), "calls": int(u.get("calls") or 0)}}


def _d_sha(stages: Path) -> str:
    from .storyline_edit import sha_bytes   # noqa: PLC0415
    p = Path(stages) / "d_idea.json"
    return sha_bytes(p.read_bytes()) if p.exists() else ""


def _has(d: dict, fields: list) -> bool:
    return any(d.get(f) for f in fields if not f.endswith("_title"))


def write_asked(stages: Path, asks: list, inp, st: dict, profile: dict, live: bool, call=None) -> dict:
    """Act on the Add a slide asks: each type written once against this stage d (its sha), live only. ``call(inp, st, profile, type) ->
    (fields, usage)`` is the model (stages.write_slide when left out). The fields written go into ``st['d']`` for this build (the stage
    file is never rewritten). Returns ``{rows: [{type, by, at, status, message}], written: [types presented], usage?}``; ``status`` done
    (written now or before), refused (in words) or waits (a recorded run cannot write it)."""
    from . import stages as S   # noqa: PLC0415
    call = call or S.write_slide
    led = read_ledger(stages)
    rows, written, spent = [], [], {"usd": 0.0, "calls": 0}
    d = st.get("d")
    sha = _d_sha(stages)
    changed = False
    for q in asks:
        t, fields = q["type"], S.request_fields(q["type"])[2]
        row = {"type": t, "label": profiles.slide_words(t), "by": q["by"], "at": q["at"]}
        rec = led["writes"].get(t) or {}
        if not isinstance(d, dict) or not d:
            rows.append({**row, "status": "refused", "message": "The idea is not written yet, so this slide cannot be added."})
            continue
        if rec.get("status") == "done" and rec.get("d_sha") == sha and isinstance(rec.get("fields"), dict):
            st["d"] = {**st["d"], **rec["fields"]}
            rows.append({**row, "status": "done", "message": "Written at your request."})
            written.append(t)
            continue
        if rec.get("status") == "refused" and rec.get("d_sha") == sha and rec.get("at") == q["at"]:   # the same ask failed: never paid again
            rows.append({**row, "status": "refused", "message": rec.get("message") or ""})
            continue
        if _has(d, fields):   # stage d already has it (written before the type's line-up left it out): nothing to pay for
            rows.append({**row, "status": "done", "message": "Already written: it is in the deck now."})
            written.append(t)
            continue
        if not live:
            rows.append({**row, "status": "waits", "message": "Writing a new slide needs a live build."})
            continue
        try:
            got, usage = call(inp, st, profile, t)
        except Exception as e:   # noqa: BLE001  (no model reachable after the retries: said, never a made-up slide)
            got, usage = None, getattr(e, "usage", None) or {}
        spent["usd"] = round(spent["usd"] + float((usage or {}).get("usd") or 0), 4)
        spent["calls"] += int((usage or {}).get("calls") or 1)
        changed = True
        if not (isinstance(got, dict) and _has(got, fields)):
            led["writes"][t] = {"status": "refused", "by": q["by"], "at": q["at"], "d_sha": sha,
                                "message": "The Deck agent could not write this slide. Try again later."}
            rows.append({**row, "status": "refused", "message": led["writes"][t]["message"]})
            continue
        led["writes"][t] = {"status": "done", "by": q["by"], "at": q["at"], "d_sha": sha, "fields": got, "usage": usage}
        st["d"] = {**st["d"], **got}
        rows.append({**row, "status": "done", "message": "Written at your request."})
        written.append(t)
    if changed:
        led["usage"] = {"usd": round(led["usage"]["usd"] + spent["usd"], 4), "calls": led["usage"]["calls"] + spent["calls"]}
        Path(stages).mkdir(parents=True, exist_ok=True)
        (Path(stages) / LEDGER).write_text(json.dumps(led, indent=1, ensure_ascii=False))
    return {"rows": rows, "written": written, **({"usage": spent} if spent["calls"] else {})}
