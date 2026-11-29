"""server/napkin/marks.py: which of Napkin's own sinks a part is kept out of (clan-extract.md section 5.2), and the
repository guard that no reader treats Confidential or a legacy model:false as "do not send to a model"."""

import subprocess
import sys
from pathlib import Path

import pytest

from napkin import marks

DOC = "doc-brief"
CONF = {"model": True, "export": True, "corpus": False, "no_rag": True, "no_layers": True, "no_training": True,
        "no_evals": True}
ALL = {s: True for s in marks.SINKS}
NONE = {s: False for s in marks.SINKS}


def mark(did, target, licence, superseded=None):
    d = {"id": did, "kind": "classify", "targets": [target], "licence": licence}
    if superseded:
        d["superseded_by"] = superseded
    return d


def test_an_old_document_reads_as_before_or_as_confidential():
    assert marks.exclusions({"model": False, "export": False, "corpus": False}) == ALL     # legacy model:false
    assert marks.exclusions({"model": True, "export": False, "corpus": False}) == {**NONE, "rag": True}
    assert marks.exclusions({"model": True, "export": True, "corpus": True}) == NONE
    assert marks.exclusions(None) == NONE and marks.exclusions({}) == NONE
    assert marks.exclusions(CONF) == ALL
    assert marks.exclusions({"model": True, "no_layers": True}) == {**NONE, "layers": True}


def test_each_sink_is_decided_by_the_newest_covering_mark_that_states_it():
    layers_only = mark("d_N", f"{DOC}#client", {"no_layers": False})
    older = mark("d_O", f"{DOC}#client", CONF)
    got = marks.resolve([layers_only, older], DOC, "client")
    assert got == {**ALL, "layers": False}
    assert marks.excluded([older], DOC, "client", "evals")
    assert not marks.excluded([mark("d_S", f"{DOC}#client", CONF, superseded="d_X")], DOC, "client", "rag")
    assert not marks.excluded([mark("d_P", "other-doc#client", CONF)], DOC, "client", "rag")


def test_what_a_mark_covers():
    above = [mark("d_A", f"{DOC}#objectives", CONF)]
    assert marks.excluded(above, DOC, "objectives.commercial", "layers")
    assert not marks.excluded([mark("d_B", f"{DOC}#campaign.name", CONF)], DOC, "campaign.name_long", "layers")
    # member ids are never remapped: a mark on the research's fact holds for it in the brief
    assert marks.excluded([mark("d_F", "research-1#facts[f_1]", CONF)], DOC, "facts[f_1]", "layers")
    # a bare id covers the whole document, every path, and the document as a whole
    whole = [mark("d_W", DOC, CONF)]
    assert marks.excluded(whole, DOC, "anything.at.all", "training")
    assert marks.excluded(whole, DOC, None, "rag")
    assert not marks.excluded([mark("d_W2", f"{DOC}#client", CONF)], DOC, None, "rag")


def test_confidential_fields_mean_all_four():
    data = {"confidential_fields": ["insight"]}
    assert marks.resolve([], DOC, "insight", data) == ALL
    assert marks.resolve([], DOC, "insight_long", data) == NONE


def test_no_reading_speaks_of_models():
    assert not any(hasattr(marks, n) for n in ("model_false", "model_allowed", "withheld"))
    with pytest.raises(ValueError):
        marks.excluded([], DOC, "client", "model")


def test_the_repository_guard_passes():
    root = Path(__file__).resolve().parents[2]
    r = subprocess.run([sys.executable, str(root / "scripts" / "check-confidential-policy.py")], capture_output=True,
                       text=True)
    assert r.returncode == 0, r.stderr


def test_the_guard_catches_a_reader_that_treats_model_false_as_no_model(tmp_path, monkeypatch):
    root = Path(__file__).resolve().parents[2]
    import importlib.util
    spec = importlib.util.spec_from_file_location("_guard", root / "scripts" / "check-confidential-policy.py")
    guard = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(guard)
    bad = tmp_path / "server" / "napkin" / "sneaky.py"
    bad.parent.mkdir(parents=True)
    bad.write_text('def send(d):\n    lic = d.get("licence") or {}\n    if lic.get("model") is False:  # classify\n'
                   '        return None\n')
    said = tmp_path / "engine" / "said.py"
    said.parent.mkdir(parents=True)
    said.write_text('# a part marked model: false is never sent to the picture model\n')
    monkeypatch.setattr(guard, "ROOT", tmp_path)
    found = guard.static_findings()
    assert any("sneaky.py:3" in f for f in found), found
    assert any("said.py:1" in f for f in found), found
