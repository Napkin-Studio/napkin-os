"""Who holds a path: the middleware proposes instead of writing a path a person wrote last (middleware-api.md §10.5).

Brief Maker's ``brief/fields.py`` (``wrote``, ``holder``, ``last_writer``) generalised from a brief's keys to any dotted path, so a board's
leaf paths (``board.ideas.<id>.theme``, ``board.themes.<id>.name``, docs/contracts/ideation.md §4) are judged by the same rule:

* A decision *wrote* path ``P`` when one of its ``targets`` is ``P``, or a parent of ``P`` (a decision on ``<doc>#board.ideas.<id>`` wrote every
  leaf under that card), or lies under ``P`` (a decision on one route of a ``territories`` it wrote whole). Targets are read as the host reads
  them (``normalise``: ``board.ideas[id_x].theme`` is ``board.ideas.id_x.theme``).
* With no ``targets`` (a person's ``patchData`` records only the top-level keys it wrote, as ``fields_changed``): it wrote ``P`` when
  ``fields_changed`` holds ``P``'s top-level key and its ``action`` names no other path under that key that is not ``P``, a parent of ``P`` or
  under ``P`` (the view's own rule, §10.5).
* A *proposal* (``action: propose``) and a contested write that the host withheld write nothing.
* ``P`` is held when the newest ``edit`` or ``resolve`` decision that wrote it is a person's: its ``actor`` begins ``human`` (or, with no
  ``actor``, its ``agent`` does). The host stamps a job's decisions ``process:<job>`` and a person's ``human:<id>``. A path that holds a value no
  decision wrote is held too, as Brief's rule says, and so is one under a person's unanswered bad verdict.
* One refinement for paths below a top-level key: when the person's decision names only a PARENT of ``P`` (a card added whole, or a write
  recorded only as ``fields_changed: [board]``) and ``P`` holds no value, ``P`` is not held: the person wrote the card around it and left the
  leaf empty (a card typed with no theme can still be filed). A person who names ``P`` itself holds it, empty or not.

The chain is the host's: newest first. Which came first is the chain's order, never the stamps (Contract 4 §3).
"""
from __future__ import annotations

import re

_SEG = re.compile(r"[^.\[\]#]+")


def normalise(target: str, doc: str | None = None) -> str | None:
    """``<doc>#a[b].c`` -> ``a.b.c`` (the host's ``normalise_target``); None when it is not an address on ``doc`` (any doc when None)."""
    if not isinstance(target, str) or "#" not in target:
        return None
    d, _, path = target.partition("#")
    if (doc is not None and d != doc) or not path:
        return None
    out = []
    rest = path
    while rest:
        m = _SEG.match(rest)
        if not m:
            return None
        out.append(m.group(0))
        rest = rest[m.end():]
        while rest.startswith("["):
            close = rest.find("]")
            if close < 2:
                return None
            out.append(rest[1:close])
            rest = rest[close + 1:]
        if rest.startswith("."):
            rest = rest[1:]
            if not rest:
                return None
        elif rest:
            return None
    return ".".join(out)


def dotted(path: str) -> str:
    """A path in either spelling (``territories[t_x]``, ``board.ideas.id_x``) as dotted segments."""
    return normalise(f"_#{path}") or path


def under(path: str, field: str) -> bool:
    """``path`` is ``field`` or lies under it."""
    return path == field or path.startswith(field + ".")


def related(a: str, b: str) -> bool:
    """One of the two is the other or lies under it."""
    return under(a, b) or under(b, a)


def is_human(d: dict) -> bool:
    who = d.get("actor") if d.get("actor") else d.get("agent")
    return isinstance(who, str) and who.startswith("human")


def _writes(d: dict) -> bool:
    return d.get("kind") in ("edit", "resolve") and d.get("action") != "propose"


def wrote(d: dict, doc: str, path: str) -> bool:
    """Did decision ``d`` write ``path`` (dotted)? See the module's rule."""
    path = dotted(path)
    targets = d.get("targets")
    if targets:
        return any(t is not None and related(path, t) for t in (normalise(x, doc) for x in targets))
    top = path.split(".")[0]
    if top not in (d.get("fields_changed") or []):
        return False
    if path == top:
        return True
    named = {dotted(m) for m in re.findall(rf"(?<![\w.]){re.escape(top)}(?:\.[\w-]+|\[[^\]]+\])+", str(d.get("action") or ""))}
    return not any(not related(path, n) for n in named)


def _exact(d: dict, doc: str, path: str) -> bool:
    """``d`` names ``path`` itself (or something under it), not only a parent of it."""
    p = dotted(path)
    return any(t is not None and under(t, p) for t in (normalise(x, doc) for x in d.get("targets") or []))


def last(decisions: list, doc: str, path: str) -> dict | None:
    """The newest decision that wrote ``path`` (a proposal writes nothing)."""
    return next((d for d in decisions if isinstance(d, dict) and _writes(d) and wrote(d, doc, path)), None)


def _value(data: dict, path: str):
    node = data
    for k in dotted(path).split("."):
        if not isinstance(node, dict) or k not in node:
            return None
        node = node[k]
    return node


def _filled(v) -> bool:
    if v is None:
        return False
    if isinstance(v, str):
        return bool(v.strip())
    if isinstance(v, (list, dict)):
        return bool(v)
    return True


def holder(doc: str, data: dict, decisions: list, path: str) -> str | None:
    """Why a person holds ``path`` (the middleware proposes instead of writing it), or None."""
    w = last(decisions, doc, path)
    if w is not None and is_human(w):
        if not _filled(_value(data, path)) and not _exact(w, doc, path):
            return None      # the person wrote the card or the board around it, and left this leaf empty: nothing of theirs is here
        return "a person wrote it last"
    if w is None and _filled(_value(data, path)):
        return "it holds a value no decision wrote"
    p = dotted(path)
    for i, v in enumerate(decisions):
        if isinstance(v, dict) and v.get("kind") == "verdict" and v.get("polarity") == "bad" and is_human(v) \
                and any(n is not None and related(p, n) for n in (normalise(t, doc) for t in v.get("targets") or [])):
            if not any(_writes(d) and wrote(d, doc, p) for d in decisions[:i] if isinstance(d, dict)):
                return "a person's bad verdict on it is unanswered"
    return None


def last_writer(doc: str, decisions: list, path: str) -> str | None:
    """The id of the newest decision that wrote ``path``."""
    w = last(decisions, doc, path)
    return w.get("id") if w else None


def held(doc: str, data: dict, decisions: list, paths) -> set:
    """The paths of ``paths`` a person holds."""
    return {p for p in paths if holder(doc, data, decisions, p)}
