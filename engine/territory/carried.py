"""What a spin-off carried into an Ideation board, and the one reading of it (feature territories-spinoff-in).

A document spun off from a Brief Maker or a Research Tool document holds the source whole, frozen at ``data.upstream.<source document id>``
(Contract 4 section 5: fields, decisions in the chain, asset links). The research's pins, findings and sources are merged into the
document's own members (``shared/facts.yaml``, ``findings.yaml``, ``sources.yaml``) and the host builds ``data.projection`` from them.

This module is the ONE place that reads that shape, for the engine (``engine_input``) and for the screen's counts (``read``), so a field that
arrives is a field somebody reads (LESSONS 7). It has no dependency outside the standard library (it runs in the middleware image).

Names. The contract cites a brief field as ``brief:<name>`` with the engine's names (``smp``). Brief Maker stores the same part under its own
key (``single_minded_proposition``). ``BRIEF_KEYS`` maps one to the other, and ``brief_value`` tries both, so a cite resolves against a real
Brief Maker document and against a fixture alike. ``engine/deck/inputs.py`` CLAN_FIELDS is the same mapping; a test keeps them equal.
"""
from __future__ import annotations

import copy
import re

#: contract name (``brief:<name>``) -> Brief Maker's data key
BRIEF_KEYS: dict[str, str] = {
    "background": "background", "objectives": "objectives", "audience": "audience", "competitor_context": "competitor_context",
    "insight": "insight", "smp": "single_minded_proposition", "reasons_to_believe": "reasons_to_believe",
    "desired_response": "desired_response", "tone_world_assets": "tone_and_world", "budget_scope": "budget_and_scope",
    "mandatories": "mandatories",
}

#: a field's name as a person reads it (never the key: LESSONS 15)
LABELS: dict[str, str] = {
    "background": "Background", "objectives": "Objectives", "audience": "Audience", "competitor_context": "Competitors",
    "insight": "Insight", "smp": "Single-minded proposition", "reasons_to_believe": "Reasons to believe",
    "desired_response": "Desired response", "tone_world_assets": "Tone and world", "budget_scope": "Budget and scope",
    "mandatories": "Mandatories",
}

#: the fields the first screen shows in full, in this order (the rest are counted)
KEY_FIELDS = ("insight", "smp", "objectives", "audience", "mandatories")


def _obj(v) -> dict:
    return v if isinstance(v, dict) else {}


def text_of(v) -> str:
    """A field's value as plain text: a bare string, ``{value: ...}`` (a Brief field with its provenance), a list (one line each) or a map."""
    if isinstance(v, dict) and "value" in v:
        v = v["value"]
    if v is None:
        return ""
    if isinstance(v, str):
        return v.strip()
    if isinstance(v, (int, float, bool)):
        return str(v)
    if isinstance(v, (list, tuple)):
        return "\n".join(t for t in (text_of(x) for x in v) if t)
    if isinstance(v, dict):
        return "\n".join(t for t in (text_of(x) for x in v.values()) if t)
    return ""


def brief_value(src: dict, name: str):
    """The value of brief field ``name`` (a contract name) in a frozen brief: under the contract name, else under Brief Maker's key."""
    src = _obj(src)
    for key in (name, BRIEF_KEYS.get(name)):
        if key and text_of(src.get(key)):
            return src[key]
    return None


def _drop(node, parts: list) -> None:
    """Remove the value at ``parts`` ((key, index|None) steps) from ``node`` in place; a path that is not there is ignored."""
    key, idx = parts[0]
    if not isinstance(node, dict) or key not in node:
        return
    if len(parts) == 1:
        if idx is None:
            del node[key]
        elif isinstance(node[key], list) and 0 <= idx < len(node[key]):
            del node[key][idx]
        return
    nxt = node[key]
    if idx is not None:
        nxt = nxt[idx] if isinstance(nxt, list) and 0 <= idx < len(nxt) else None
    _drop(nxt, parts[1:])


def without_internal(data):
    """A brief's data without the parts marked Internal only (``internal_fields``, data paths like ``insight``, ``objectives.commercial``,
    ``mandatories[0]``): they never reach a deck, the deck engine, the Production tool or a hand-off. A copy; the document itself is untouched.
    Data without ``internal_fields`` is returned as it is. Confidential (``confidential_fields``) is a different mark and is not touched."""
    marked = data.get("internal_fields") if isinstance(data, dict) else None
    if not isinstance(marked, list) or not marked:
        return data
    out = copy.deepcopy(data)
    for path in marked:
        steps = []
        for seg in str(path).split("."):
            m = re.fullmatch(r"([^\[\]]+)(?:\[(\d+)\])?", seg)
            if not m:
                steps = []
                break
            steps.append((m.group(1), int(m.group(2)) if m.group(2) else None))
        if steps:
            _drop(out, steps)
    return out


def is_brief(src) -> bool:
    return isinstance(src, dict) and any(brief_value(src, n) is not None for n in BRIEF_KEYS)


def title_of(src: dict) -> str:
    src = _obj(src)
    for cand in (src.get("title"), src.get("project_name"), _obj(src.get("campaign")).get("name")):
        t = text_of(cand)
        if t:
            return t
    return ""


#: A board title nobody chose: the seed's "Ideation", the removed tool's "Territories", an untitled one.
GENERIC_TITLE = re.compile(r"^(?:untitled\b.*|new board|ideation|territories)$", re.I)


def _name(v) -> str:
    """A project name as a board title: one line, without the brief's "To confirm:" mark, the words before any caveat
    (the brief's own short-name rule, server/napkin/brief/fields.py short_name), at most 60 characters."""
    s = re.sub(r"\s+", " ", text_of(v)).strip()
    s = re.sub(r"^to confirm:\s*", "", s, flags=re.I)
    head = re.split(r"\s*[(\[]|\s+[-\u2013\u2014]\s+|\s*[:;]\s+|,\s+", s, maxsplit=1)[0].strip()
    s = head or s
    if len(s) > 60:
        s = s[:60].rsplit(" ", 1)[0]
    return s.strip(" \t\"'\u201c\u201d\u2018\u2019.,;:-")


def board_title(doc: dict) -> str:
    """What the board is called (features/campaign-name-exports.clan): its own title when a person or a run named it, else the name of the
    brief it was made from (project_name), else the research's (campaign.name); "" when nothing names it. The seed's "Ideation" is not a
    name: every board's files said "Ideation"."""
    own = re.sub(r"\s+", " ", text_of(_obj(doc).get("title"))).strip()
    if own and not GENERIC_TITLE.match(own):
        return own
    brief, research = split(_obj(doc).get("upstream"))
    for v in ((brief or ("", {}))[1].get("project_name"), _obj((research or ("", {}))[1].get("campaign")).get("name")):
        n = _name(v)
        if n and not GENERIC_TITLE.match(n):
            return n
    return ""


def split(upstream: dict | None) -> tuple[tuple[str, dict] | None, tuple[str, dict] | None]:
    """((brief id, brief), (research id, research)) from ``data.upstream``; either is None. A kit (a Style Pack or Brand Clan) is neither."""
    brief = research = None
    for did, src in (upstream or {}).items():
        if not isinstance(src, dict) or not src or isinstance(src.get("kit"), dict):
            continue
        if brief is None and is_brief(src):
            brief = (did, without_internal(src))   # parts marked Internal only never reach the engine
        elif research is None and not is_brief(src):
            research = (did, src)
    return brief, research


def _rows(members, key: str) -> list | None:
    if members is None:
        return None
    rows = members.get(key) if isinstance(members, dict) else members
    return [r for r in rows or [] if isinstance(r, dict)]


def read(doc: dict, facts=None, findings=None, sources=None) -> dict:
    """What arrived, for the screen and the engine.

    ``doc`` is ``shared/data.yaml``; ``facts``, ``findings`` and ``sources`` are the carried members (a list or wrapped in its key). With
    the members the counts are exact; without them the counts come from ``doc['projection']`` (what the app has), and are ``None`` (never a
    made-up 0) when neither is there.
    """
    brief_src, research_src = split(_obj(doc).get("upstream"))
    out: dict = {"brief": None, "research": None, "from": "none"}
    if brief_src:
        did, src = brief_src
        fields = [{"id": n, "label": LABELS[n], "text": text_of(brief_value(src, n))} for n in BRIEF_KEYS if brief_value(src, n) is not None]
        out["brief"] = {"id": did, "title": title_of(src), "filled": len(fields), "total": len(BRIEF_KEYS), "fields": fields,
                        "key_fields": [f for n in KEY_FIELDS for f in fields if f["id"] == n],
                        "mandatories": len([x for x in text_of(brief_value(src, "mandatories")).split("\n") if x])}
    proj = _obj(_obj(doc).get("projection"))
    pins, found, srcs = _rows(facts, "facts"), _rows(findings, "findings"), _rows(sources, "sources")
    if pins is None and "pins" in proj:
        pins = list(_obj(proj["pins"]).values())
    if found is None and "findings" in proj:
        found = list(_obj(proj["findings"]).values())
    if srcs is None and "sources" in proj:
        srcs = list(_obj(proj["sources"]).values())
    if research_src or pins or found:
        did, src = research_src or ("", {})
        status = [f.get("status") for f in found or []]
        out["research"] = {"id": did, "title": title_of(src), "pins": None if pins is None else len(pins),
                           "findings": None if found is None else len(found),
                           "verified": None if found is None else status.count("verified"),
                           "proposed": None if found is None else status.count("proposed"),
                           "rejected": None if found is None else status.count("rejected"),
                           "sources": None if srcs is None else len(srcs)}
    out["from"] = "+".join(k for k in ("brief", "research") if out[k]) or "none"
    return out


def engine_input(doc: dict, facts=None, findings=None, sources=None) -> dict:
    """The one JSON the engine reads of what was carried: every brief field that arrived (by contract name, with its text), the pins and
    the findings that are not rejected (rejected ones are listed apart and never used), and what each is called. Nothing is summarised
    away: the engine cites ``brief:<name>``, ``f_`` and ``fi_`` ids against this."""
    seen = read(doc, facts, findings, sources)
    brief = {f["id"]: f["text"] for f in (seen["brief"] or {}).get("fields", [])}
    pins = _rows(facts, "facts") or []
    found = _rows(findings, "findings") or []
    return {
        "from": seen["from"],
        "brief": brief,
        "brief_title": (seen["brief"] or {}).get("title", ""),
        "research_title": (seen["research"] or {}).get("title", ""),
        "facts": pins,
        "findings": [f for f in found if f.get("status") != "rejected"],
        "rejected_findings": [f["id"] for f in found if f.get("status") == "rejected"],
        "sources": _rows(sources, "sources") or [],
    }




def spunoff_dir():
    """A brief and its research spun off into a new Ideation board, as the host writes it (crates/napkin-host's spin-off test)."""
    from pathlib import Path
    return Path(__file__).resolve().parent / "tests" / "fixtures" / "spunoff"


if __name__ == "__main__":
    # `python -m territory.carried write` refreshes tests/fixtures/spunoff/seen.json from data.json (the fixture the host test writes).
    import json
    import sys
    d = spunoff_dir()
    if sys.argv[1:] == ["write"]:
        (d / "seen.json").write_text(json.dumps(read(json.loads((d / "data.json").read_text())), indent=1, ensure_ascii=False) + "\n")
        print("wrote", d / "seen.json")
