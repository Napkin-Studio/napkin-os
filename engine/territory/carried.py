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


#: Where a brief names its media (Brief Maker's "Role of each medium" first, then a brief that keeps them under another name), and how many
#: of them a route is developed through. A brief that names none is developed through the built-in weekend (``world.JOURNEY``).
MEDIA_KEYS = ("media_roles", "channels", "media")
MAX_MEDIA = 6
_CHANNELS = re.compile(r"\b(?:channels|media)\s*:\s*([^.;\n]+)", re.I)


def _medium(line: str) -> dict | None:
    """One named medium from a line of the brief: ``Mondrian suites: private one-on-ones`` -> ``{name, role}``. A line with no short name
    before a colon is its own name (cut at 60 characters) with the whole line as its role."""
    line = re.sub(r"\s+", " ", str(line or "")).strip(" -•*\u2022")
    if not line:
        return None
    name, sep, role = line.partition(":")
    name, role = name.strip(), role.strip()
    if not sep or not role or len(name) > 60:
        name, role = line if len(line) <= 60 else line[:60].rsplit(" ", 1)[0].rstrip(",;:- "), line
    name = name[:1].upper() + name[1:]
    return {"name": name[:60], "role": role[:240]}


def media_of(doc: dict) -> list[dict]:
    """The media the carried brief names, in its own order and words: ``[{name, role}]`` (at most ``MAX_MEDIA``). Read from Brief Maker's
    ``media_roles`` ("Role of each medium") or a ``channels`` / ``media`` field; else from a "Channels: a, b and c" sentence in its budget and
    scope (names only). Empty when the brief names none, or no brief is carried. Parts marked Internal only are already gone (``split``)."""
    got = split(_obj(doc).get("upstream"))[0]
    if not got:
        return []
    src, out = got[1], []
    for key in MEDIA_KEYS:
        v = src.get(key)
        lines = [ln for ln in text_of(v).split("\n") if ln.strip()]
        out = [m for m in (_medium(ln) for ln in lines) if m]
        if out:
            break
    if not out:
        m = _CHANNELS.search(text_of(brief_value(src, "budget_scope")))
        if m:
            names = [n.strip(" ,") for n in re.split(r",|\band\b", m.group(1)) if n.strip(" ,")]
            out = [{"name": (n[:1].upper() + n[1:])[:60], "role": ""} for n in names]
    seen, uniq = set(), []
    for m in out:
        if m["name"].lower() not in seen:
            seen.add(m["name"].lower())
            uniq.append(m)
    return uniq[:MAX_MEDIA]


#: A Brand Clan's colour roles, in the order a route's palette reads them (frames.COLOUR_ORDER: the deck's tokens first).
BRAND_COLOUR_ORDER = ("accent", "paper", "ink", "panel", "accent_ink", "chart", "other")


def brand_colours(doc: dict) -> list[dict]:
    """The client's colours from the Brand Clan the document carries (a kit in ``data.upstream`` whose ``visual.colours`` hold hexes,
    docs/contracts/brand-clan.md): ``[{hex '#RRGGBB', role, name}]`` in role order, at most 6. Empty when it carries none."""
    for src in (_obj(doc).get("upstream") or {}).values():
        if not isinstance(src, dict):
            continue
        cols = (_obj(src.get("visual")).get("colours") or []) if isinstance(src.get("visual"), dict) else []
        out = []
        for c in cols:
            h = str(_obj(c).get("hex") or "").strip().lstrip("#")
            h = "".join(x * 2 for x in h) if len(h) == 3 else h
            if re.fullmatch(r"[0-9a-fA-F]{6}", h):
                out.append({"hex": "#" + h.upper(), "role": str(_obj(c).get("role") or "other"), "name": str(_obj(c).get("name") or "")[:40]})
        if out:
            rank = {r: i for i, r in enumerate(BRAND_COLOUR_ORDER)}
            out.sort(key=lambda c: rank.get(c["role"], len(BRAND_COLOUR_ORDER)))
            seen, uniq = set(), []
            for c in out:
                if c["hex"] not in seen:
                    seen.add(c["hex"])
                    uniq.append(c)
            return uniq[:6]
    return []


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
