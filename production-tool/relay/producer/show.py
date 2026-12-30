"""A record in plain words. What our code measured and what a model judged are said apart, always."""

from __future__ import annotations

import json
from pathlib import Path

from .record import Record

KINDS = {"make": "made", "edit": "changed", "move": "moved", "delete": "deleted"}


def _plain(text, most: int = 400) -> str:
    """One line of printable words: a file's text must not steer the terminal it is read in."""
    s = text if isinstance(text, str) else json.dumps(text, ensure_ascii=False)
    s = "".join(c if c.isprintable() else " " for c in s)
    return s if len(s) <= most else s[:most] + " (cut)"


def lines(folder: str | Path) -> list[str]:
    r = Record(folder, write=False)
    out: list[str] = []
    replies: dict[str, float] = {}      # role -> what its thinking has cost since it was last said
    for e in r.events:
        kind = e["kind"]
        say = lambda text: out.append("  " + text)
        if kind == "start":
            out.append(f"Run of {e['workflow']}. It may read {len(e['sources'])} files. Held back: {e['held_back']['internal']} "
                       f"marked Internal only, {e['held_back']['elsewhere']} that belong elsewhere.")
        elif kind == "limits":
            lim = e["limits"]
            out.append(f"Limits: ${lim['usd']:.2f}, {lim['seconds'] / 60:.0f} minutes, {lim['turns']} answers of the model, {lim['calls']} tool calls.")
        elif kind == "step":
            out += ["", f"Step: {e['key']}"]
        elif kind == "reply":
            replies[e["role"]] = replies.get(e["role"], 0.0) + e["usd"]
            text = " ".join(b.get("text", "") for b in e["content"] if b.get("type") == "text").strip()
            if text:
                say(f"{e['role'].capitalize()} said: {_plain(text)}")
        elif kind == "failed":
            say(f"The model did not answer ({e['why'].replace('_', ' ')}).")
        elif kind == "result":
            did = "; ".join(f"{KINDS[c['kind']]} {_plain(c['id'], 80)}" for c in e["changed"])
            looked = "; ".join(_plain(x, 120) for x in e["looked"])
            say(f"{e['role'].capitalize()} used {e['tool']}." + (f" Why: {_plain(e['why'])}" if e["why"] else ""))
            if looked:
                say(f"  Looked at: {looked}")
            if did:
                say(f"  Changed: {did}")
            if e["cost"]:
                say(f"  Cost: ${e['cost']:.4f}")
            if not e["ok"]:
                say(f"  {'Refused' if e['refused'] else 'Did not work'}: {_plain(e['says'])}")
        elif kind == "question":
            head = {"ask": "Asked the person", "stuck": "Stuck. It needs", "approve": f"For a person to approve ({e.get('part', '')})"}[e["what"]]
            say(f"{head}: {_plain(e['shows'], 4_000)}" + (f" Cost: up to ${e['usd']:.2f}." if e.get("usd") is not None else ""))
            say(f"  To answer: {e['key']}")
        elif kind == "answer":
            say(f"{_plain(e['by'], 80)} said {'' if e['yes'] is None else 'yes. ' if e['yes'] else 'no. '}{_plain(e['text'])}".rstrip())
        elif kind == "gate":
            say(f"Measured by our code: {'passed' if e['ok'] else 'not passed'}.")
            for m in e["measures"]:
                of = "" if m["found"] is None and m["wanted"] is None else f" (found {_plain(m['found'], 80)}, wanted {_plain(m['wanted'], 80)})"
                say(f"  {'yes' if m['ok'] else 'NO '}  {_plain(m['what'])}{of}")
        elif kind == "still" and not e["same"]:
            say("What the person approved is no longer the same, so they are asked again.")
        elif kind == "judged":
            say(f"Judged by a model, not measured: {len(e['points'])} point{'s' * (len(e['points']) != 1)}.")
            for p in e["points"]:
                say(f"  {p['from'].capitalize()}, {p['weight']}: {_plain(p['what'])}" + (f" ({_plain(p['where'], 200)})" if p.get("where") else ""))
        elif kind == "end":
            out += ["", f"Ended: {e['status']}" + (f" at {e['step']}" if e["step"] else "") + f". {_plain(e['says'])}"]
            out += [f"  Missing: {_plain(m['what'])}" for m in e["missing"]]
            out += [f"  Left for the person: {_plain(p['what'])}" for p in e["left"]]
    lost = set(r.amounts) - {e["settles"] for e in r.events if "settles" in e}
    thinking = ", ".join(f"{role.capitalize()} ${usd:.4f}" for role, usd in replies.items())
    out += ["", f"Cost: ${r.usd():.4f} of which the models ${r.usd(paid='model'):.4f}" + (f" ({thinking})" if thinking else "")
            + f" and paid tools ${r.usd(paid='tool'):.4f}. Worked {r.active / 60:.1f} minutes."]
    steps = list(dict.fromkeys(a["step"] for a in r.amounts.values()))
    if steps:
        out.append("By step: " + ", ".join(f"{s} ${r.usd(s):.4f} ({r.count('turns', s)} answers, {r.count('calls', s)} calls)" for s in steps) + ".")
    if lost:
        out.append(f"{len(lost)} call{'s' * (len(lost) != 1)} never answered: the most each could cost is counted.")
    return out
