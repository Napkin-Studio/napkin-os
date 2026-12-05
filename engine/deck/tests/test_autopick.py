"""The straight-through run (owner decision 2026-12-05; deck/autopick.py, spec.AUTOPICK): with the switch on the person stops at the storyline
only; the engine takes the blind judge's first route at gate 2 and stage d's idea at gate 3, each recorded like an approval by the engine with
its reason. ``stop_at_every_step: true`` holds all three gates; the switch off runs as before; a person's pick, edit or ask is never
overridden; a judge with no clear pick stops at its gate; a person can change the engine's route or idea later and rebuild from there.

The suite runs with DECK_AUTOPICK=0 (conftest); each test here turns it on itself. Offline: the model call is stubbed with the invented
Fernley recording, so the real run_deck runs live without a network or a spend."""
from __future__ import annotations

import copy
import json
import os
import time
from pathlib import Path

import pytest

from deck import autopick, server, spec, stages

FERN = Path(__file__).parent / "fixtures" / "fernley"
FILES = {"a0": "a0_intake.json", "a": "a_requirements.json", "b": "b_storyline.json", "insight_judge": "insight_judge.json",
         "c": "c_territories.json", "d": "d_idea.json", "e": "e_copy.json", "fit": "fit.json", "red_team": "red_team.json"}
INPUTS = {"prompt": {"text": (FERN / "prompt.txt").read_text().strip(), "client": "Fernley Drinks Ltd (FICTIONAL)", "project": "Fernley Tea 2027",
                     "agency": ""}, "kind": "agency", "format": "pitch"}
RANKING = json.loads((FERN / "stages" / "c_territories.json").read_text())["ranking"]


def _approve(*gates, **extra):
    out = {g: {"by": "human:sai", "at": "t", "decision": "approve"} for g in gates}
    for g, more in extra.items():
        out[g] = {**out.get(g, {"by": "human:sai", "at": "t", "decision": "approve"}), **more}
    return out


@pytest.fixture
def rig(tmp_path, monkeypatch):
    """A live server over the Fernley recording. ``rig.ranking`` is what the blind judge returns; ``rig.asked`` the stages called."""
    class Rig:
        asked: list = []
        ranking = copy.deepcopy(RANKING)

    r = Rig()
    r.asked = []

    def fake_call(stage, user, system):
        r.asked.append(stage)
        if stage == "c_judge":
            return copy.deepcopy(r.ranking), {"usd": 0.01, "calls": 1, "model": "stub"}
        obj = json.loads((FERN / "stages" / FILES.get(stage, "x")).read_text())
        return obj, {"usd": 0.01, "calls": 1, "model": "stub"}

    monkeypatch.setattr(stages, "_call", fake_call)
    s = server.Server(server.Settings({"NAPKIN_DECK_DATA": str(tmp_path / "runs"), "NAPKIN_DECK_LIVE": "1", "NAPKIN_DECK_MAX_USD": "5",
                                       "NAPKIN_DECK_PORT": "0"}))

    def go(approvals, **body):
        s.run({"doc": "doc1", "inputs": INPUTS, "approvals": approvals, "mode": "live", "render": False, **body})
        end = time.time() + 120
        while s.docs["doc1"].running() and time.time() < end:
            time.sleep(0.05)
        return s.view(s.docs["doc1"])

    r.go, r.server = go, s
    r.stages = lambda: s.docs["doc1"].stages
    return r


def _at(v, gate):
    assert v["state"] == "gate" and v["run"]["stage"] == gate, (v["state"], v["run"].get("stage"), v["run"].get("error"))


def test_the_switch_is_a_production_default_and_off_in_the_suite(monkeypatch):
    """DECK_AUTOPICK is a deck switch like the others: unset means on, 0 means off; the suite runs with it off (but under DECK_FLAGS=prod)."""
    assert spec.AUTOPICK is (os.environ.get("DECK_FLAGS", "").strip().lower() == "prod")
    monkeypatch.delenv("DECK_AUTOPICK", raising=False)
    assert spec.flag_on("DECK_AUTOPICK")
    monkeypatch.setenv("DECK_AUTOPICK", "0")
    assert not spec.flag_on("DECK_AUTOPICK")


def test_autopick_goes_from_the_storyline_to_the_finished_deck_with_two_engine_choices(rig, monkeypatch):
    monkeypatch.setattr(spec, "AUTOPICK", True)
    _at(rig.go({}), "storyline")                                 # gate 1 is always the person's
    v = rig.go(_approve("storyline"))
    assert v["state"] == "done", v["run"].get("error")
    assert "c" in rig.asked and "d" in rig.asked and "fit" in rig.asked
    auto = v["run"]["auto"]
    assert auto["skipped"] == ["territories", "idea"]
    route, idea = auto["approvals"]["territories"], auto["approvals"]["idea"]
    assert route["by"] == route["who"] == "engine" and route["decision"] == "approve" and route["picked"] == RANKING["order"][0]
    assert route["reason"] == RANKING["reasons"][RANKING["order"][0]]       # the judge's own words, not ours
    assert route["said"].startswith("Chosen by the deck builder, because ") and route["at"]
    assert idea["by"] == "engine" and idea["line"] == "Tea's day out." and idea["reason"]
    assert [(x["gate"], x["kind"], x["by"]) for x in auto["decisions"]] == [("territories", "approve", "engine"), ("idea", "approve", "engine")]
    assert "base" not in route                                  # the record's file binding stays in the engine


def test_stop_at_every_step_holds_all_three_gates(rig, monkeypatch):
    monkeypatch.setattr(spec, "AUTOPICK", True)
    _at(rig.go({}, stop_at_every_step=True), "storyline")
    _at(rig.go(_approve("storyline"), stop_at_every_step=True), "territories")
    _at(rig.go(_approve("storyline", "territories"), stop_at_every_step=True), "idea")
    v = rig.go(_approve("storyline", "territories", "idea"), stop_at_every_step=True)
    assert v["state"] == "done" and "auto" not in v["run"]


def test_the_switch_off_holds_every_gate_as_before(rig, monkeypatch):
    monkeypatch.setattr(spec, "AUTOPICK", False)   # the suite's own setting, pinned so a DECK_FLAGS=prod run checks it too
    _at(rig.go({}), "storyline")
    v = rig.go(_approve("storyline"))
    _at(v, "territories")
    assert "auto" not in v["run"] and not (rig.stages() / autopick.RECORD).exists()
    assert "d" not in rig.asked


def test_a_persons_pick_is_never_overridden(rig, monkeypatch):
    """The person picked the second route at gate 2 with their approval: the idea is written from it; only gate 3 is the engine's."""
    monkeypatch.setattr(spec, "AUTOPICK", True)
    _at(rig.go({}), "storyline")
    _at(rig.go(_approve("storyline"), stop_at_every_step=True), "territories")
    v = rig.go(_approve("storyline", territories={"picked": "T2"}))
    assert v["state"] == "done", v["run"].get("error")
    c = json.loads((rig.stages() / "c_territories.json").read_text())
    assert c["chosen"] == "T2" and "person" in c["chosen_by"]
    assert v["run"]["auto"]["skipped"] == ["idea"]


def test_a_persons_edit_at_a_gate_stops_there(rig, monkeypatch):
    """Words the person is writing for gate 2 (not approved yet) hold gate 2: the engine never passes over them."""
    monkeypatch.setattr(spec, "AUTOPICK", True)
    _at(rig.go({}), "storyline")
    _at(rig.go(_approve("storyline"), stop_at_every_step=True), "territories")
    base = autopick._sha(rig.stages() / "c_territories.json")
    edit = {"base": base, "territories": [{"id": "T1", "name": "Tea goes outdoors", "thought": "Tea, cold, outside.", "why": "It travels."}],
            "by": "human:sai", "at": "t"}
    v = rig.go(_approve("storyline"), territories_edit=edit)
    _at(v, "territories")
    assert "d" not in rig.asked and "auto" not in v["run"]


def test_an_ask_waiting_for_the_idea_gate_stops_there(rig, monkeypatch):
    """A person's own idea asked for gate 3 waits for that gate: the engine passes gate 2, then stops at gate 3 for them."""
    monkeypatch.setattr(spec, "AUTOPICK", True)
    _at(rig.go({}), "storyline")
    own = {"id": "rq1", "gate": "idea", "kind": "own", "by": "human:sai", "at": "t", "own": {"line": "Cold tea, warm day.", "idea": "Tea outside."}}
    v = rig.go(_approve("storyline"), requests=[own])
    _at(v, "idea")
    assert v["run"]["auto"]["skipped"] == ["territories"]


@pytest.mark.parametrize("ranking", [
    {**RANKING, "needs_human": True},                                                       # the judge says a person should pick
    {**RANKING, "order": [["T1", "T2"], "T3"]},                                               # a tied first place
    {**RANKING, "reasons": {k: "Both fit the insight equally well." for k in RANKING["order"]}},   # the same verdict for the first two
    {"order": ["T1", "T2", "T3"], "reasons": {}},                                            # no reason given for its pick
], ids=["needs_human", "tie_group", "same_reason", "no_reason"])
def test_a_judge_with_no_clear_pick_stops_at_gate_two(rig, monkeypatch, ranking):
    monkeypatch.setattr(spec, "AUTOPICK", True)
    rig.ranking = ranking
    _at(rig.go({}), "storyline")
    v = rig.go(_approve("storyline"))
    _at(v, "territories")
    assert "d" not in rig.asked and "auto" not in v["run"]


def test_a_person_changes_the_engines_route_later_and_the_idea_is_rebuilt(rig, monkeypatch):
    monkeypatch.setattr(spec, "AUTOPICK", True)
    rig.go({})
    assert rig.go(_approve("storyline"))["state"] == "done"
    n_d = rig.asked.count("d")
    v = rig.go(_approve("storyline", territories={"picked": "T3"}))
    assert v["state"] == "done", v["run"].get("error")
    assert rig.asked.count("d") == 2 * n_d                     # stage d written again from the person's route
    assert json.loads((rig.stages() / "c_territories.json").read_text())["chosen"] == "T3"
    assert v["run"]["auto"]["skipped"] == ["idea"]
    gates = [(x["gate"], x["by"]) for x in v["run"]["auto"]["decisions"]]
    assert gates[:2] == [("territories", "engine"), ("idea", "engine")]   # the History keeps what the engine chose before


def test_a_retry_at_the_engines_idea_gate_rebuilds_it_and_stops_there(rig, monkeypatch):
    monkeypatch.setattr(spec, "AUTOPICK", True)
    rig.go({})
    assert rig.go(_approve("storyline"))["state"] == "done"
    n_d = rig.asked.count("d")
    retry = {"id": "rq2", "gate": "idea", "kind": "retry", "by": "human:sai", "at": "t", "note": "Warmer, please."}
    v = rig.go(_approve("storyline"), requests=[retry])
    _at(v, "idea")
    assert rig.asked.count("d") == 2 * n_d
    assert v["run"]["human"]["requests"]["rq2"]["status"] == "done"
    assert v["run"]["auto"]["skipped"] == ["territories"]


def test_a_replay_goes_straight_through_on_the_recorded_stages(tmp_path, monkeypatch):
    """A replay passes gates 2 and 3 the same way, copying in each recorded step it goes on to (no model is asked)."""
    monkeypatch.setattr(spec, "AUTOPICK", True)
    monkeypatch.setattr(stages, "_call", lambda *a: pytest.fail("a replay asks no model"))
    s = server.Server(server.Settings({"NAPKIN_DECK_DATA": str(tmp_path / "runs"), "NAPKIN_DECK_REPLAY": str(FERN / "stages"), "NAPKIN_DECK_PORT": "0"}))

    def go(approvals):
        s.run({"doc": "r1", "inputs": INPUTS, "approvals": approvals, "mode": "replay", "render": False})
        end = time.time() + 120
        while s.docs["r1"].running() and time.time() < end:
            time.sleep(0.05)
        return s.view(s.docs["r1"])

    _at(go({}), "storyline")
    v = go(_approve("storyline"))
    assert v["state"] == "done", v["run"].get("error")
    assert v["run"]["auto"]["skipped"] == ["territories", "idea"]


def test_stop_at_every_step_must_be_a_boolean(tmp_path):
    st = server.Settings({"NAPKIN_DECK_DATA": str(tmp_path), "NAPKIN_DECK_LIVE": "1", "NAPKIN_DECK_PORT": "0"})
    body = {"doc": "d1", "inputs": INPUTS, "mode": "live"}
    assert server.validate_request(body, st)["stop_at_every_step"] is False
    assert server.validate_request({**body, "stop_at_every_step": True}, st)["stop_at_every_step"] is True
    with pytest.raises(server.Refused) as e:
        server.validate_request({**body, "stop_at_every_step": "yes"}, st)
    assert e.value.status == 400


def test_routes_sent_from_territories_without_a_rank_are_no_clear_pick():
    c = {"territories": [{"id": "r1"}, {"id": "r2"}], "chosen": "r1", "from_territories": {"count": 2},
         "ranking": {"order": ["r1", "r2"], "reasons": {"r1": "Greenlit in Territories; tier A", "r2": "Greenlit in Territories; tier B"}}}
    assert autopick.route_pick(c) is None
    c["ranking"]["reasons"]["r1"] = "Ranked first by the Territories judge"
    assert autopick.route_pick(c) == ("r1", "Ranked first by the Territories judge")
    c["chosen"] = "r2"                                          # someone else chose: not the engine's to change
    assert autopick.route_pick(c) is None


def test_an_idea_with_nothing_to_say_for_itself_is_no_clear_pick():
    assert autopick.idea_pick({"campaign_line": "Cold tea."}) is None
    assert autopick.idea_pick({"campaign_line": "Cold tea.", "how_it_answers": "It moves tea outside.", "needs_human": True}) is None
    assert autopick.idea_pick({"campaign_line": "Cold tea.", "how_it_answers": "It moves tea outside."}) == ("Cold tea.", "It moves tea outside.")
