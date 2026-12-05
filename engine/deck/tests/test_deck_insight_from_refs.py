"""UAT Lúnasa re-test, round 3 (2026-11-30, develop 14fa96bd; an invented brand): the insight judge passed 0 of 3 candidates.

Every candidate named the finding it grew from in its ``from`` line ("set against fi_LDFMS6QVIT52") and left it out of ``refs``. The judge
is shown the text of refs and from_refs only (stages._candidate_evidence), so it was told nothing about that finding and failed each one
on 'follows': "That claim comes from fi_LDFMS6QVIT52, which is not cited and has no text here." The ids a from line names are now read as
the candidate's ``from_refs`` (assemble.name_from_refs), which the judge's evidence and the insight slide already read. No model is called.
"""
from __future__ import annotations

from types import SimpleNamespace

from deck import assemble, stages

FINDING = "fi_LDFMS6QVIT52"


def _b():
    return {"insight_candidates": [
        {"id": "A", "observation": "At office and on-the-road breaks, workers now reach for coffee over tea.",
         "tension": "Yet cold brew, the slow-steeped coffee, is the one they choose least.",
         "implication": "So Lúnasa should claim the workday break as cold brew's everyday moment.",
         "refs": ["fi_6HPFKYK2QBJB"],
         "from": f"The so-what of fi_6HPFKYK2QBJB (the out-of-home workday is the natural moment), set against {FINDING} (cold brew least popular)."}]}


def _inp():
    findings = {"fi_6HPFKYK2QBJB": {"status": "verified", "statement": "Coffee is gaining ground at office and on-the-road break-times."},
                FINDING: {"status": "verified", "statement": "Cold brew is a very small and the least popular segment, well behind espresso."}}
    return SimpleNamespace(facts={}, findings=findings, doc_facts={}, docs={}, brief={}, prompt_text="", answers={})


def test_the_ids_a_from_line_names_are_the_candidates_from_refs():
    b = _b()
    assert assemble.name_from_refs(b) == 1
    assert b["insight_candidates"][0]["from_refs"] == [FINDING], "the id cited already (refs) is not repeated"
    assert assemble.name_from_refs(b) == 0, "idempotent"


def test_the_judge_is_shown_the_finding_a_candidate_grew_from(monkeypatch):
    seen = {}

    def call(stage, user, system):
        seen["user"] = user
        return {"verdicts": [], "order": []}, {}
    monkeypatch.setattr(stages, "_call", call)
    stages.insight_judge({"b": _b()}, None, _inp())
    ev = seen["user"].split("<evidence>")[1]
    assert f"[{FINDING}] finding, verified: Cold brew is a very small and the least popular segment" in ev
    assert "unresolved" not in ev
    cands = seen["user"].split("<candidates>")[1].split("</candidates>")[0]
    assert FINDING in cands.split('"refs"')[1], "the judge reads it as cited, as the candidate's from line says"


def test_the_insight_slide_cites_it_too():
    b = _b()
    assemble.name_from_refs(b)
    built = assemble._insight(b, None, _inp())
    assert FINDING in built[0]["blocks"][0]["refs"]
