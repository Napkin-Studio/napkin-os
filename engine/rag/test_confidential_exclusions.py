"""Confidential keeps a corpus file out of Napkin's own RAG, training and evals, each sink reading its own flag
(features/confidential-means-napkin-never-sees.clan, the split mark; exclusions.py). Nothing here gates a model."""

import importlib.util
import json
import sys
from pathlib import Path

import pytest

import chunking
import exclusions
import golden

HERE = Path(__file__).resolve().parent
CASE = """# {title}

## Overview
{client} lifted midweek sales with a brand campaign that reframed the weeknight treat for tired commuters and
families, and it held share against own label across every region for three years running.

## Results
Penetration rose eleven points and the payback was measured over three years by an econometric model.

## Retrieval Queries
- reframing a weeknight treat
"""


def corpus_file(d: Path, name: str, front: str) -> Path:
    p = d / f"{name}.md"
    p.write_text(f"---\nsource: ipa\ncategory: ipa_effectiveness_case\nclient: {name.title()}\nid: {name}\n{front}---\n"
                 + CASE.format(title=name.title(), client=name.title()))
    return p


def test_the_flags_and_the_older_spellings():
    assert exclusions.of_frontmatter({}) == {"rag": False, "layers": False, "training": False, "evals": False}
    assert exclusions.excluded({"no_rag": True}, "rag") and not exclusions.excluded({"no_rag": True}, "evals")
    assert exclusions.excluded({"licence": {"model": False, "corpus": False}}, "evals")       # legacy: all four
    assert exclusions.excluded({"licence": {"model": True, "corpus": False}}, "rag")
    assert not exclusions.excluded({"licence": {"model": True, "corpus": False}}, "training")
    assert not exclusions.excluded({"licence": "licensed-internal"}, "rag")                    # a rights class
    assert not exclusions.excluded({"model": False, "corpus": False}, "rag")                   # top-level: not a mark
    assert exclusions.excluded({"no_evals": "true"}, "evals")                                   # the fallback parser
    with pytest.raises(ValueError):
        exclusions.excluded({}, "model")


def test_the_rag_build_skips_a_no_rag_file_and_takes_an_unmarked_one(tmp_path):
    open_ = corpus_file(tmp_path, "openco", "")
    marked = corpus_file(tmp_path, "secretco", "no_rag: true\n")
    legacy = corpus_file(tmp_path, "oldco", "licence:\n  model: false\n  export: true\n  corpus: false\n")
    chunks = chunking.chunk_corpus([open_, marked, legacy])
    assert {c["metadata"]["doc_id"] for c in chunks} == {"openco"}
    assert chunking._read(marked)[3] == "skip" and chunking.chunk_file(marked) == []


def test_a_layers_only_mark_does_not_keep_a_file_out_of_rag(tmp_path):
    p = corpus_file(tmp_path, "layerco", "no_layers: true\n")
    assert chunking.chunk_file(p), "no_layers is read by the layer writers, not the RAG build"


def test_a_no_evals_file_is_indexed_but_never_a_golden_case(tmp_path):
    open_ = corpus_file(tmp_path, "openco", "")
    evals = corpus_file(tmp_path, "evalco", "no_evals: true\n")
    assert chunking.chunk_file(evals), "no_evals alone still enters RAG"
    assert golden.cases_for_file(evals) == []
    assert golden.cases_for_file(open_)
    cases, _ = golden.build_golden(tmp_path)
    assert {c["expected_doc_id"] for c in cases} == {"openco"}


def test_a_client_brief_marked_no_evals_never_enters_the_labelled_set(tmp_path):
    import labelset
    marked = tmp_path / "acme.md"
    marked.write_text("---\nno_evals: true\n---\nA real brief.\n")
    plain = tmp_path / "beta.md"
    plain.write_text("A real brief with no frontmatter.\n")
    legacy = tmp_path / "gamma.md"
    legacy.write_text("---\nlicence:\n  model: false\n---\nA real brief.\n")
    assert labelset.client_brief_excluded(marked) and labelset.client_brief_excluded(legacy)
    assert not labelset.client_brief_excluded(plain)


def test_a_digest_never_samples_a_file_marked_for_training(tmp_path):
    spec = importlib.util.spec_from_file_location("distil_pack", HERE.parent / "scripts" / "distil_pack.py")
    sys.path.insert(0, str(HERE.parent))
    dp = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(dp)
    corpus_file(tmp_path, "openco", "")
    corpus_file(tmp_path, "trainco", "no_training: true\n")
    corpus_file(tmp_path, "ragco", "no_rag: true\n")

    class Pack:
        path = tmp_path
    sample = dp.sample_pack(Pack())
    assert "Openco" in sample and "Trainco" not in sample and "Ragco" not in sample
    assert dp.training_excluded(tmp_path / "trainco.md") and not dp.training_excluded(tmp_path / "openco.md")


def test_the_engine_reading_agrees_with_the_server_reading():
    spec = importlib.util.spec_from_file_location("_server_marks", HERE.parents[1] / "server" / "napkin" / "marks.py")
    server = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(server)
    for lic in ({"model": False}, {"model": True, "corpus": False}, {"model": True, "corpus": True}, {},
                {"no_layers": True}, {"model": False, "no_evals": True}, {"corpus": False, "no_training": True}):
        assert exclusions.of_licence(lic) == server.exclusions(lic), json.dumps(lic)


# ---- eval data built from what retrieval returns (Codex review, 2026-11-29) --------------------------------------
# A no_evals file is still indexed (only no_rag keeps it out of RAG), so retrieval can return its passages. Every eval
# set built from hits keeps them out, not only those built from files.

def _hit(doc_id, text, **front):
    import brief_context as bc
    md = {"doc_id": doc_id, "source": "ipa", **front}
    return bc.Hit(cite=f"c_{doc_id}", doc_id=doc_id, source="ipa", bucket="exemplars", title=doc_id, section="Overview",
                  header="", text=text, score=1.0, metadata=md)


def test_a_retrieved_no_evals_passage_never_lands_in_pairs_jsonl(tmp_path, monkeypatch):
    import brief_context as bc
    import labelset
    import rag
    monkeypatch.setattr(labelset, "OUT", tmp_path)
    monkeypatch.setattr(rag, "open_store", lambda *a, **k: object())
    (tmp_path / "briefs.jsonl").write_text(json.dumps({"doc_id": "ipa:b1", "brand": "B", "category": "drinks",
                                                       "problem": "p", "objective": "o", "audience": "a"}) + "\n")
    secret = "SECRET-NO-EVALS passage text from a Confidential file"
    hits = [_hit("evalco", secret, no_evals=True), _hit("openco", "an open passage"),
            _hit("oldco", "a legacy Confidential passage", licence={"model": False})]

    class Ctx:
        blocks = {b: bc.Block(bucket=b, hits=list(hits)) for b in labelset.PER_BUCKET}
    monkeypatch.setattr(bc, "build", lambda *a, **k: Ctx())
    labelset.cmd_pairs()
    out = (tmp_path / "pairs.jsonl").read_text()
    assert "SECRET-NO-EVALS" not in out and "legacy Confidential" not in out
    rows = [json.loads(l) for l in out.splitlines()]
    assert rows and {r["doc_id"] for r in rows} == {"openco"}
    assert {r["rank"] for r in rows if r["bucket"] == "exemplars"} == {0}, "ranks count the kept hits"


def test_a_stale_pairs_file_never_reaches_prelabelling(tmp_path):
    import labelset
    (tmp_path / "chunks.jsonl").write_text(
        json.dumps({"source": "evalco.md", "metadata": {"doc_id": "evalco", "no_evals": True}}) + "\n"
        + json.dumps({"source": "openco.md", "metadata": {"doc_id": "openco"}}) + "\n")
    pairs = [{"doc_id": "evalco", "text": "x"}, {"doc_id": "openco", "text": "y"}]
    assert labelset.drop_no_evals_pairs(pairs, tmp_path) == [{"doc_id": "openco", "text": "y"}]
    assert exclusions.index_excluded_sources(tmp_path, "evals") == {"evalco.md", "evalco"}
    assert exclusions.index_excluded_sources(tmp_path / "missing", "evals") == set()


def test_calibration_pools_and_golden_reports_never_hold_a_no_evals_hit():
    import calibrate
    rows = [{"id": "r1", "text": "SECRET", "metadata": {"doc_id": "evalco", "no_evals": True}},
            {"id": "r2", "text": "open", "metadata": {"doc_id": "openco"}}]
    case = {"query": "q", "source": "ipa", "expected_doc_id": "evalco", "accept": ["evalco"], "holdout": False,
            "bucket": "exemplars", "kind": "templated"}
    pools = calibrate.build_pools([case], lambda q, k, w: list(rows))
    assert pools[0]["doc_ids"] == ["openco"] and all("SECRET" not in p.text for p in pools[0]["passages"])
    rep = golden.evaluate([case], lambda q, k, w: list(rows), ks=(1,))
    assert rep["misses"] and "evalco" not in rep["misses"][0]["got"]


def test_a_dandad_group_quoting_a_no_evals_entry_is_marked_too(tmp_path):
    body = ("# {t}\n\n## Overview\n{t} is a book design for a publisher that reframed the reading of a classic novel "
            "for younger readers across many formats and editions in print and online.\n")
    for name, front in (("one", ""), ("two", "no_evals: true\n")):
        (tmp_path / f"{name}.md").write_text(f"---\nsource: dandad\nsector: Book Design\nyear: 2025\nid: {name}\n{front}---\n"
                                             + body.format(t=name.title()))
    chunks = chunking.chunk_dandad_groups(sorted(tmp_path.glob("*.md")))
    parent = next(c for c in chunks if c["metadata"]["level"] == "parent")
    assert exclusions.excluded(parent["metadata"], "evals") and not exclusions.excluded(parent["metadata"], "rag")
    child = {c["metadata"]["entry_id"]: c for c in chunks if c["metadata"]["level"] == "child"}
    assert exclusions.excluded(child["two"]["metadata"], "evals") and not exclusions.excluded(child["one"]["metadata"], "evals")
