"""deck-carry: a deck made after other tools uses what they made, on every deck type. Brief Maker's barrier, objection, job, media roles and
measurement reached only a sourced plan (a brief plus a greenlit route), so a brief-only pitch, a tender, a credentials deck or an investor deck
wrote its own as if the brief said nothing; and stage d (the idea, channel roles, measurement, the plan) never read the brief at all, though
its prompt names it as an input. No model is called here: every stage call is stubbed or the run stops before any. The brief is invented."""
from __future__ import annotations

import json
from argparse import Namespace

import pytest

from deck import inputs, run_deck, sourced, spec, stages

BRIEF = {"background": "Linea runs trains from Dublin to the west.", "objectives": {"commercial": "Sell more weekend returns this spring."},
         "audience": "Dublin couples who drive west for the weekend.", "single_minded_proposition": "The weekend starts when you sit down.",
         "budget_and_scope": "EUR 180k media", "mandatories": ["Fares from the Linea site only."],
         "barrier": "The car feels free once it is bought.", "objection": "The train is dearer for two.",
         "media_roles": ["Stations: own the Friday platform."], "measurement": ["Weekend return sales against last spring."],
         "job": "Make the train the start of the weekend.", "internal_fields": ["job"],
         "capture": {"how_to_win": [{"kind": "points", "point": "Win the Friday platform.", "evidence": "Fridays sell 40% of returns."}]}}
EXTRAS = ["barrier", "objection", "media_roles", "measurement"]   # job is marked Internal only: it never comes in


def _files(tmp_path):
    bu = tmp_path / "brief_upstream.json"
    bu.write_text(json.dumps({"id": "brief-1", "data": BRIEF}))
    pr = tmp_path / "prompt.txt"
    pr.write_text("A pitch for Linea weekend returns.")
    return bu, pr


@pytest.mark.parametrize("typ,until", [("agency_pitch", "b"), ("creative_work", "b"), ("tender_response", "b"), ("credentials", "b"),
                                       ("investor_seed", "i")])
def test_every_deck_type_reads_the_briefs_other_fields_without_a_route(tmp_path, monkeypatch, typ, until):
    monkeypatch.setattr(spec, "RECIPES", True)   # the deck types run on the recipes, as in production
    monkeypatch.setattr(spec, "LOOK_V3", True)
    bu, pr = _files(tmp_path)
    (tmp_path / "st").mkdir()
    run_deck.main(["--type", typ, "--client", "Linea", "--project", "Weekends", "--prompt-file", str(pr), "--brief-upstream", str(bu),
                   "--stages", str(tmp_path / "st"), "--out", str(tmp_path / "out"), "--until", until])
    rep = json.loads((tmp_path / "out" / "report.json").read_text())
    assert rep["coverage"].get("brief_fields_added") == EXTRAS, rep["coverage"]
    assert "sourced" not in rep, "no route was carried: this is not the sourced plan"


def test_no_carried_brief_adds_nothing(tmp_path):
    _, pr = _files(tmp_path)
    (tmp_path / "st").mkdir()
    run_deck.main(["--type", "agency_pitch", "--client", "Linea", "--project", "Weekends", "--prompt-file", str(pr),
                   "--stages", str(tmp_path / "st"), "--out", str(tmp_path / "out"), "--until", "b"])
    rep = json.loads((tmp_path / "out" / "report.json").read_text())
    assert "brief_fields_added" not in rep["coverage"], "unticking the brief on Start sends none: the deck then reads none of it"


def test_the_extras_come_from_the_brief_taken_or_a_production_projects_full_brief(tmp_path):
    bu, _ = _files(tmp_path)
    got = run_deck._brief_extras(Namespace(brief_upstream=bu), True, None)
    assert got["barrier"] == BRIEF["barrier"] and "job" not in got, "Internal only parts never reach the deck"
    assert run_deck._brief_extras(Namespace(brief_upstream=bu), False, None) is None, "a --brief file won: the upstream file is not read"
    prod = ("prod-1", {"app": "production-tool", "upstream": {"brief-1": dict(BRIEF)}})
    assert run_deck._brief_extras(Namespace(brief_upstream=None), False, prod)["measurement"] == BRIEF["measurement"]
    assert run_deck._brief_extras(Namespace(brief_upstream=None), False, ("prod-1", {"app": "production-tool"})) is None


def _inp():
    inp = inputs.load(None, None, None, [], prompt_text="A pitch for Linea weekend returns.")
    assert inputs.apply_upstream_brief(inp, "brief-1", BRIEF)
    sourced.add_brief_extras(inp, inputs.without_internal(BRIEF))
    return inp


def _capture(monkeypatch):
    seen = []

    def call(stage, user, system):
        seen.append((stage, user))
        return {}, {"calls": 1, "secs": 0, "model": "stub", "usd": 0}
    monkeypatch.setattr(stages, "_call", call)
    return seen


def test_stage_b_and_stage_i_read_the_briefs_barrier_objection_and_measurement(monkeypatch):
    seen = _capture(monkeypatch)
    inp = _inp()
    stages.storyline(inp, {"a": {"requirements": []}})
    stages.investor(inp, {})
    for stage, user in seen:
        for v in (BRIEF["barrier"], BRIEF["objection"], BRIEF["media_roles"][0], BRIEF["measurement"][0]):
            assert v in user, (stage, v)
        assert BRIEF["job"] not in user


def test_stage_d_reads_the_brief_and_a_sourced_part_written_fresh_does_not(monkeypatch):
    got = {}

    def parts(user, system, reqs, fixed=None, wanted=None):
        got["user"] = user
        return {}, {"calls": 1, "secs": 0, "model": "stub", "usd": 0}
    monkeypatch.setattr(stages, "idea_in_parts", parts)
    inp = _inp()
    st = {"a": {"requirements": []}, "b": {"insight": {"title": "t"}}, "c": {"territories": [], "chosen": None}}
    stages.idea(inp, st)
    block = got["user"].split("<brief>", 1)[1].split("</brief>", 1)[0]
    brief = json.loads(block)
    assert brief["media_roles"] == BRIEF["media_roles"] and brief["measurement"] == BRIEF["measurement"]
    assert brief["budget_scope"] == BRIEF["budget_and_scope"] and brief["mandatories"] == BRIEF["mandatories"]
    assert "<how_to_win>" in got["user"] and "Win the Friday platform." in got["user"]
    user, *_ = stages.idea_input(inp, st)
    assert "<brief>" not in user, "a sourced part written fresh reads its map, as before"


def test_the_brief_block_is_empty_for_an_empty_brief_and_drops_evidence_left_out():
    inp = inputs.load(None, None, None, [], prompt_text="x")
    assert stages.brief_block(inp) == ""
    no_research = {**BRIEF, "capture": {"how_to_win": [{"kind": "points", "point": "Win the Friday platform."}]}}   # Research unticked
    inp = inputs.load(None, None, None, [], prompt_text="x")
    inputs.apply_upstream_brief(inp, "brief-1", no_research)
    assert "40%" not in stages.brief_block(inp)


def test_a_tender_criterion_answer_reads_the_brief(monkeypatch):
    seen = _capture(monkeypatch)
    stages.criterion_answer(_inp(), {"a": {"requirements": []}}, {"criterion": "Evaluation", "weight": "20%"}, 200)
    assert seen and BRIEF["measurement"][0] in seen[0][1] and BRIEF["budget_and_scope"] in seen[0][1]
