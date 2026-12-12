"""Confidential marks: which of Napkin's own sinks a part is kept out of.

The rule (Shrey, #369; split by Sai for Shrey, 2026-11-29): Confidential keeps
a part out of Napkin's own RAG, knowledge layers, training, evals and goldens.
Model and picture calls (Bedrock, Runway) may take it, so nothing here is a
model gate, and no reader may treat `model: false` as one.

A `classify` decision's `licence` carries four exclusions, one per sink:
`no_rag`, `no_layers`, `no_training`, `no_evals` (goldens are evals).
`corpus: false` is the older spelling of `no_rag`. A legacy mark (none of the
four) states all four: `model: false` reads as Confidential (all four), and
otherwise `corpus: false` reads as `no_rag` alone. For a part and a sink, the
newest covering mark that states that sink decides. This mirrors the SDK's
`Licence::stated` / `Exclusions::resolve` (clan-extract.md §5.2), and a test
holds the two together.

Brief Maker's `confidential_fields` (a list of data paths) is the same
person's call written as data: a path on it is excluded from all four sinks.
Each sink calls `excluded(...)` with its own sink name and nothing else.
"""

from __future__ import annotations

import copy
import re

SINKS = ("rag", "layers", "training", "evals")
FLAGS = {"rag": "no_rag", "layers": "no_layers", "training": "no_training", "evals": "no_evals"}
# Member entries are addressed by id whatever the document prefix: ids are never remapped (§10.13 item 6).
_ENTRY_KEYS = ("facts[", "findings[", "sources[", "decisions[")


def _bool(v) -> bool | None:
    return v if isinstance(v, bool) else None


def stated(licence) -> dict:
    """What one mark's licence says about each sink: True, False, or None when it says nothing."""
    lic = licence if isinstance(licence, dict) else {}
    split = {s: _bool(lic.get(f)) for s, f in FLAGS.items()}
    corpus = _bool(lic.get("corpus"))
    if all(v is None for v in split.values()):          # legacy {model, export, corpus}
        everything = _bool(lic.get("model")) is False
        return {"rag": everything or corpus is False, "layers": everything, "training": everything,
                "evals": everything}
    if corpus is False:
        split["rag"] = True
    return split


def exclusions(licence) -> dict:
    """The four exclusions one mark sets on its own (absent reads as no exclusion)."""
    return {s: bool(v) for s, v in stated(licence).items()}


def _covers(target: str, doc: str | None, path: str | None) -> bool:
    """Whether a mark's target covers `path` of document `doc` (path None: the document as a whole)."""
    if not isinstance(target, str):
        return False
    tdoc, sep, tpath = target.partition("#")
    if not sep:                                       # a bare id: the whole document
        return tdoc == doc
    if path is None:
        return False
    if tpath.startswith(_ENTRY_KEYS):                 # ids are never remapped
        same_doc = True
    else:
        same_doc = tdoc == doc
    return same_doc and (path == tpath or path.startswith(tpath + ".") or path.startswith(tpath + "["))


def _covers_field(key: str, path: str | None) -> bool:
    return path is not None and (path == key or path.startswith(key + ".") or path.startswith(key + "["))


def resolve(chain, doc: str | None, path: str | None, data: dict | None = None) -> dict:
    """The exclusions on `doc#path` from `chain` (decisions, newest first, as the host sends them) and the
    document's own `confidential_fields` in `data`."""
    found: dict = {s: None for s in SINKS}
    for d in chain or []:
        if not isinstance(d, dict) or d.get("kind") != "classify" or d.get("superseded_by"):
            continue
        if not any(_covers(t, doc, path) for t in d.get("targets") or []):
            continue
        for s, v in stated(d.get("licence")).items():
            if found[s] is None and v is not None:
                found[s] = v
        if all(v is not None for v in found.values()):
            break
    out = {s: bool(v) for s, v in found.items()}
    fields = (data or {}).get("confidential_fields") if isinstance(data, dict) else None
    if isinstance(fields, list) and any(isinstance(k, str) and _covers_field(k, path) for k in fields):
        out = {s: True for s in SINKS}
    return out


def excluded(chain, doc: str | None, path: str | None, sink: str, data: dict | None = None) -> bool:
    """Whether `doc#path` is kept out of `sink` (one of SINKS). A whole-document mark (a bare id) covers every
    path, in its place among the newest-first marks; `path` None asks about the document as a whole."""
    if sink not in SINKS:
        raise ValueError(f"unknown sink {sink!r}: one of {', '.join(SINKS)}")
    return resolve(chain, doc, path, data)[sink]


def any_exclusion(licence) -> bool:
    """Whether a mark keeps its part out of any sink: what a view shows as Confidential (presentation only)."""
    return any(exclusions(licence).values())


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


def without_internal_upstream(data):
    """``without_internal`` for a document's data and, the same way, for every frozen brief under its ``upstream`` (and theirs)."""
    data = without_internal(data)
    up = data.get("upstream") if isinstance(data, dict) else None
    if isinstance(up, dict) and up:
        data = {**data, "upstream": {k: without_internal_upstream(v) if isinstance(v, dict) else v for k, v in up.items()}}
    return data
