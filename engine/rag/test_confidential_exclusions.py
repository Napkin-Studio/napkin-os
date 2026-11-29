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
