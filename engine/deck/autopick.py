"""The straight-through run (owner decision 2026-12-05): the engine passes gate 2 (the route) and gate 3 (the idea) by itself, behind
``spec.AUTOPICK``, so the person stops only at the storyline. ``stop_at_every_step: true`` on a request holds all three gates as before.

* Gate 2 takes the blind judge's first route (stage c's ``ranking.order[0]``, with the judge's own reason); gate 3 takes the idea stage d
  wrote (with the stage's own account of why it answers the brief).
* The engine never guesses: a judge with no clear pick (``needs_human`` or ``tie`` set, a tied first place, no reason, a route list where
  the first is not ranked) or a stage with nothing to choose stops at that gate. A gate the person has touched (an edit or an ask for it,
  their own route or idea in the stage file, a pick other than the judge's) also stops, and a person's approval always wins.
* Each choice is recorded like a person's approval (``approvals.<gate>`` and a ``decisions`` entry) with ``by: engine`` and the reason, in
  ``<stages>/auto_choices.json``, bound to the sha256 of the stage file it chose from: a stage written again drops its choice.
* The person can change the route or the idea later (``reopen``): a pick of another route, an edit or a retry / own idea ask at a gate
  the engine passed removes the steps after it and the run is built again from there.

No model is called here.
"""
from __future__ import annotations

import json
import time
from pathlib import Path

from . import gate_edit, spec

RECORD = "auto_choices.json"
ENGINE = "engine"
GATES = ("territories", "idea")
STAGE = {"territories": "c", "idea": "d"}
FILE = {"territories": "c_territories.json", "idea": "d_idea.json"}
EDIT_KEY = {"territories": "territories_edit", "idea": "idea_edit"}
#: What the History says for an engine choice (agency words; the screens write it, a later package).
SAID = "Chosen by the deck builder, because {why}"


def on(req: dict) -> bool:
    """The engine may choose at gates 2 and 3 for this request: the switch is on and the person did not ask to stop at every step."""
    return bool(spec.AUTOPICK) and not req.get("stop_at_every_step")


def _read(path: Path) -> dict:
    try:
        v = json.loads(Path(path).read_text())
    except (OSError, ValueError):
        return {}
    return v if isinstance(v, dict) else {}


def _sha(path: Path) -> str | None:
    from .storyline_edit import sha_bytes
    try:
        return sha_bytes(Path(path).read_bytes())
    except OSError:
        return None


def _text(v) -> str:
    return " ".join(str(v or "").split())


def route_pick(c: dict) -> tuple[str, str] | None:
    """``(territory id, the judge's reason)`` when the blind judge made a clear first pick in stage c, else None (the gate stops)."""
    rk = c.get("ranking") if isinstance(c.get("ranking"), dict) else {}
    if rk.get("needs_human") is True or rk.get("tie") is True:
        return None
    order = rk.get("order") if isinstance(rk.get("order"), list) else []
    ids = [t.get("id") for t in c.get("territories") or [] if isinstance(t, dict)]
    if not order or not isinstance(order[0], str) or order[0] not in ids:   # a list in first place is a tie
        return None
    reasons = rk.get("reasons") if isinstance(rk.get("reasons"), dict) else {}
    why = _text(reasons.get(order[0]))
    if not why:
        return None
    if len(order) > 1 and isinstance(order[1], str) and why == _text(reasons.get(order[1])):   # the same verdict twice: no clear first
        return None
    if c.get("from_territories") and not why.startswith("Ranked"):   # routes sent from Territories that its judge never ranked
        return None
    if c.get("chosen") not in (None, order[0]):   # someone other than the judge chose: not the engine's to change
        return None
    return order[0], why


def idea_pick(d: dict) -> tuple[str, str] | None:
    """``(the idea line, why it answers)`` for the idea stage d wrote, else None (nothing to choose, or the stage asks for a person)."""
    if d.get("needs_human") is True:
        return None
    line = _text(d.get("campaign_line") or d.get("idea"))
    ch = d.get("chain") if isinstance(d.get("chain"), dict) else {}
    because = ch.get("because") if isinstance(ch.get("because"), dict) else {}
    why = next((_text(v) for v in (d.get("how_it_answers"), because.get("insight_to_idea"), d.get("answers_objection")) if _text(v)), "")
    return (line, why) if line and why else None


def choice(stages: Path, gate: str) -> dict | None:
    """What the engine would choose at ``gate`` from the stage files: ``{picked?, line?, reason}``, or None (the gate stops)."""
    if gate not in GATES:
        return None
    obj = _read(Path(stages) / FILE[gate])
    if not obj:
        return None
    if gate == "territories":
        got = route_pick(obj)
        return {"picked": got[0], "reason": got[1]} if got else None
    got = idea_pick(obj)
    return {"line": got[0], "reason": got[1]} if got else None


def _pending(stages: Path, req: dict, gate: str) -> bool:
    """A gate request for ``gate`` that the engine has not acted on yet: it waits for that gate, so the gate must stop."""
    done = gate_edit.read_ledger(Path(stages))["requests"]
    return any(isinstance(r, dict) and r.get("gate") == gate and str(r.get("id") or "") not in done for r in req.get("requests") or [])


def touched(stages: Path, req: dict, gate: str) -> bool:
    """The person has a hand in ``gate``: an edit or an ask for it in this request (``acted``: asks acted on now), or their own words in
    its stage file. The engine never passes such a gate: the person sees it."""
    if req.get(EDIT_KEY[gate]) or gate in (req.get("acted") or ()) or _pending(stages, req, gate):
        return True
    obj = _read(Path(stages) / FILE[gate])
    if gate == "territories":
        return any(isinstance(t, dict) and (t.get("origin") == "human" or t.get("person_words")) for t in obj.get("territories") or []) \
            or "person" in str(obj.get("chosen_by") or "")
    return isinstance(obj.get("person"), dict) and bool(obj["person"])


def may_pass(stages: Path, req: dict, gate: str) -> bool:
    """The engine passes ``gate`` now: switched on for this request, its stage written, no approval from the person, untouched, and a
    clear choice to make."""
    return (on(req) and gate in GATES and (Path(stages) / FILE[gate]).exists() and not (req.get("approvals") or {}).get(gate)
            and not touched(stages, req, gate) and choice(stages, gate) is not None)


def read(stages: Path) -> dict:
    """The engine's choices that still stand: ``{gate: approval}``, each only while its stage file is the one it chose from."""
    rec = _read(Path(stages) / RECORD).get("approvals") or {}
    return {g: a for g, a in rec.items() if g in GATES and isinstance(a, dict) and a.get("base") and a["base"] == _sha(Path(stages) / FILE[g])}


def _write(stages: Path, approvals: dict, decisions: list) -> None:
    p = Path(stages) / RECORD
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps({"approvals": approvals, "decisions": decisions}, indent=1, ensure_ascii=False))
    tmp.replace(p)


def said(reason: str) -> str:
    r = _text(reason).rstrip(".")
    if len(r) > 1 and r[0].isupper() and r[1].islower():
        r = r[0].lower() + r[1:]
    return SAID.format(why=r) + "."


def record(stages: Path, gate: str) -> dict | None:
    """Write the engine's choice at ``gate`` as an approval by the engine (kept as it is when the same file was chosen from already).
    Returns the approval, or None when there is no clear choice."""
    stages = Path(stages)
    ch = choice(stages, gate)
    if ch is None:
        return None
    base = _sha(stages / FILE[gate])
    raw = _read(stages / RECORD)
    approvals, decisions = dict(raw.get("approvals") or {}), list(raw.get("decisions") or [])
    old = approvals.get(gate)
    if isinstance(old, dict) and old.get("base") == base:
        return old
    at = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    a = {"by": ENGINE, "who": ENGINE, "at": at, "decision": "approve", **ch, "said": said(ch["reason"]), "base": base}
    approvals[gate] = a
    decisions.append({"gate": gate, "kind": "approve", "by": ENGINE, "who": ENGINE, "at": at, "reason": ch["reason"], "said": a["said"],
                      **({"picked": ch["picked"]} if ch.get("picked") else {})})
    _write(stages, approvals, decisions)
    return a


def forget(stages: Path, gates) -> None:
    """Drop the engine's standing choice at these gates (the person changed one of them): the History keeps the decisions."""
    raw = _read(Path(stages) / RECORD)
    approvals = {g: a for g, a in (raw.get("approvals") or {}).items() if g not in set(gates)}
    if raw and approvals != (raw.get("approvals") or {}):
        _write(Path(stages), approvals, list(raw.get("decisions") or []))


def view(stages: Path) -> dict:
    """``run.auto``: the gates the engine passed by itself and why, for the screens ({} when it passed none). ``approvals`` are shaped like
    the app's ``run.approvals.<gate>``, ``decisions`` like its ``run.decisions`` entries (``by: engine``, with the reason)."""
    standing = read(stages)
    if not standing:
        return {}
    decisions = _read(Path(stages) / RECORD).get("decisions") or []
    return {"skipped": [g for g in GATES if g in standing],
            "approvals": {g: {k: v for k, v in a.items() if k != "base"} for g, a in standing.items()},
            "decisions": [x for x in decisions if isinstance(x, dict)]}


def reopen(stages: Path, req: dict, plan_gates: list, live: bool) -> tuple[str | None, list[str]]:
    """The person changes a gate the engine passed: a pick of another route, an edit approved at that gate, or a retry / own idea ask for
    it. Live (and for an edit, in a replay too) every step after that gate is removed, so the run is built again from there; the engine's
    choice there and after it is dropped. Returns ``(the gate reopened or None, notices)``. A person's later approval is never undone."""
    stages = Path(stages)
    standing = read(stages)
    approvals = req.get("approvals") or {}
    for gate in [g for g in plan_gates if g in standing]:
        a = approvals.get(gate) if isinstance(approvals.get(gate), dict) else None
        c = _read(stages / FILE["territories"])
        pick = (a or {}).get("picked") if gate == "territories" else None
        changed = bool(pick and pick != standing[gate].get("picked") and any(t.get("id") == pick for t in c.get("territories") or []))
        edit = bool(a and req.get(EDIT_KEY[gate]))
        asks = _pending(stages, req, gate)
        if not (changed or edit or asks):
            continue
        if changed and not live:
            name = lambda i: next((t.get("name") for t in c.get("territories") or [] if t.get("id") == i), i)  # noqa: E731
            return None, [f"Replay: you picked '{name(pick)}'. The recorded idea was written from '{name(c.get('chosen'))}', so the next steps show that recording."]
        if live or edit:
            for n in gate_edit.downstream(STAGE[gate]):
                (stages / n).unlink(missing_ok=True)
            forget(stages, plan_gates[plan_gates.index(gate):])
        return gate, []
    return None, []
