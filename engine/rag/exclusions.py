"""Confidential exclusions on a corpus file: which of Napkin's own sinks it is kept out of.

The rule (Shrey, #369; split by Sai for Shrey, 2026-11-29): Confidential keeps a part out of Napkin's own RAG,
knowledge layers, training, evals and goldens. A model call may take it, so nothing here gates a model.

A corpus file states its exclusions in its frontmatter, either as top-level flags or as a classify mark's
``licence`` mapping (a string ``licence``, such as ``licensed-internal``, is a rights class and is not read here):

    no_rag: true          # kept out of the RAG build (chunking._read gives strategy "skip")
    no_layers: true       # kept out of the knowledge layers
    no_training: true     # kept out of training and fine-tune exports and distilled digests (scripts/distil_pack.py)
    no_evals: true        # kept out of eval sets and goldens (golden.py, labelset.py)

Inside a ``licence`` mapping the older spellings hold as everywhere (clan-extract.md section 5.2): ``corpus: false`` is
``no_rag``, and a legacy mark (none of the four) with ``model: false`` reads as all four. Top-level ``model`` and
``corpus`` keys are not read: in a corpus file's frontmatter they may mean something else. The reading mirrors the
SDK's ``Licence::stated`` and server/napkin/marks.py; each sink asks only for its own flag.
"""

from __future__ import annotations

SINKS = ("rag", "layers", "training", "evals")
FLAGS = {"rag": "no_rag", "layers": "no_layers", "training": "no_training", "evals": "no_evals"}


def _bool(v):
    """A flag's value: a YAML boolean, or "true"/"false" from chunking's fallback parser (no PyYAML)."""
    if isinstance(v, bool):
        return v
    if isinstance(v, str) and v.strip().lower() in ("true", "false"):
        return v.strip().lower() == "true"
    return None


def of_licence(licence) -> dict:
    """The four exclusions a classify mark's licence mapping sets (absent reads as no exclusion)."""
    lic = licence if isinstance(licence, dict) else {}
    split = {s: _bool(lic.get(f)) for s, f in FLAGS.items()}
    if all(v is None for v in split.values()):          # legacy {model, export, corpus}
        everything = _bool(lic.get("model")) is False
        return {"rag": everything or _bool(lic.get("corpus")) is False, "layers": everything,
                "training": everything, "evals": everything}
    if _bool(lic.get("corpus")) is False:
        split["rag"] = True
    return {s: bool(v) for s, v in split.items()}


def of_frontmatter(meta) -> dict:
    """The four exclusions a corpus file's frontmatter states: its ``licence`` mapping, or-ed with top-level flags."""
    meta = meta if isinstance(meta, dict) else {}
    out = of_licence(meta.get("licence")) if isinstance(meta.get("licence"), dict) else {s: False for s in SINKS}
    for s, f in FLAGS.items():
        if _bool(meta.get(f)) is True:
            out[s] = True
    return out


def excluded(meta, sink: str) -> bool:
    """Whether a corpus file with this frontmatter is kept out of ``sink`` (one of SINKS). A chunk's metadata is its
    file's frontmatter plus identity fields (chunking._mk), so a retrieved hit's metadata answers the same way."""
    if sink not in SINKS:
        raise ValueError(f"unknown sink {sink!r}: one of {', '.join(SINKS)}")
    return of_frontmatter(meta)[sink]


def _meta_of(hit) -> dict:
    """A retrieval hit's chunk metadata: a store row or retrieve() dict (``metadata``), or a brief_context.Hit."""
    m = hit.get("metadata") if isinstance(hit, dict) else getattr(hit, "metadata", None)
    return m if isinstance(m, dict) else {}


def keep_for(hits, sink: str) -> list:
    """The retrieval hits that may enter ``sink``, in order: eval sets and goldens built from what retrieval returns
    (labelset pairs, calibration pools, golden reports, path comparisons) call this with "evals" before a hit's text
    or id is written or judged. A no_evals file is still indexed (only no_rag keeps it out of RAG), so retrieval can
    return it; this is where it is kept out."""
    return [h for h in hits or [] if not excluded(_meta_of(h), sink)]


def index_excluded_sources(index_dir, sink: str) -> set:
    """The chunk ``source`` values (file names) and doc ids of every chunk in a local index (``<index>/chunks.jsonl``)
    kept out of ``sink``: for hits that reach an eval without their metadata (parse_brief's loop evidence carries only a
    ``source › section`` citation). Empty when the index is not on disk."""
    import json
    from pathlib import Path
    p = Path(index_dir) / "chunks.jsonl"
    out: set = set()
    if not p.exists():
        return out
    with p.open(encoding="utf-8") as f:
        for line in f:
            if not line.strip():
                continue
            r = json.loads(line)
            md = r.get("metadata") or {}
            if excluded(md, sink):
                out.update(x for x in (r.get("source"), md.get("doc_id")) if x)
    return out
