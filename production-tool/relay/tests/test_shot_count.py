"""An exact number of shots (features/pt-step-controls.clan, phase 1): the plan honours JobInput.shotCount (the drawn
shots, the end card not counted) or is refused in words; a count that cannot fit the length is refused before Dex with
nothing spent, by the rule in the contracts (common shotFit, examples/shot-fit.json) the web reads too; addShots reaches
Dex; the spoken-length floor keeps the count. No model or provider is called."""

from __future__ import annotations

import copy
import json

import pytest

import shotfit
import sound
from conftest import Harness, base_config, job_request
from contracts_dir import contracts_dir
from director import Director, DirectorError, PassthroughDirector, new_id
from director.claude import PER_CLICK, ClaudeDirector
from director.model import ModelPort
from test_claude_layer_shots import Wire, ask_of
from test_director import PROMPTS, fixture

CASES = json.loads((contracts_dir() / "examples" / "shot-fit.json").read_text())["cases"]


def plan(*durations, end_card: float | None = None) -> dict:
    out = copy.deepcopy(fixture("shot_list")["reply"])
    one = out["shots"][0]
    out["shots"] = [{**copy.deepcopy(one), "duration_s": d, "action": f"{one['action']} ({i + 1})"} for i, d in enumerate(durations)]
    for s in out["shots"]:
        s.pop("id", None)
    if end_card:
        out["shots"].append({"kind": "end_card", "duration_s": end_card, "camera": {"size": "graphic", "movement": "static"},
                             "action": "The logo on white.", "refs": []})
    return out


def harness(*replies) -> tuple[Harness, Wire, str]:
    h = Harness(base_config())
    wire = Wire(*replies)
    h.relay.director = ClaudeDirector(Director(ModelPort(wire, PER_CLICK, timeout=5), PROMPTS, {}))
    return h, wire, h.as_person()


def post(h: Harness, tok: str, target: int, expect=200, **more) -> dict:
    inp = {**fixture("shot_list")["input"], "targetS": target, **more}
    return h.call("POST", "/jobs", job_request("shot_list", new_id("job"), **inp), tok, expect=expect)[1]


# ── the rule: the contracts' cases ─────────────────────────────────────────

@pytest.mark.parametrize("case", CASES, ids=lambda c: f"{c['count']}-in-{c['targetS']}")
def test_the_relay_reads_each_count_as_the_contracts_cases_say(case):
    got = shotfit.misfit(case["count"], case["targetS"])
    assert (got is None) == case["fits"]
    if got:
        assert got["why"] == case["why"] and got["fixes"] == case.get("fixes", {})


def test_a_count_that_cannot_fit_is_said_with_both_fixes():
    assert shotfit.refusal(8, 6) == "8 shots in 6 s is under a second each: make it 8 s, or 6 shots."
    assert shotfit.refusal(2, 30) == "2 shots in 30 s is over 10 s each: make it 20 s, or 3 shots."
    assert shotfit.refusal(2, 600) == "2 shots in 600 s is over 10 s each: make it 20 s."
    assert shotfit.refusal(6, 30) is None
    assert shotfit.wrong_count(7, 8) == "The Producer planned 7 shots, not the 8 asked for. Try again, or set Shots to Auto."


# ── the relay: refused before Dex, nothing spent ───────────────────────────

def test_a_count_that_cannot_fit_is_refused_before_anything_runs():
    h, wire, tok = harness(plan(4, 4, 4))
    err = post(h, tok, 6, expect=400, shotCount=8)
    assert err["error"]["code"] == "invalid_input"
    assert err["error"]["message"] == "8 shots in 6 s is under a second each: make it 8 s, or 6 shots."
    assert wire.calls == []                              # Dex was never asked
    assert h.relay.store.list_active("q") == [] and h.relay.store.list_active("r") == []


def test_the_director_refuses_a_count_that_cannot_fit_before_the_call():
    wire = Wire(plan(1, 1, 1, 1, 1, 1, 1, 1))
    d = Director(ModelPort(wire, PER_CLICK, timeout=5), PROMPTS, {})
    with pytest.raises(DirectorError, match="make it 8 s, or 6 shots") as e:
        d.run("shot_list", {"script": "A walk.", "targetS": 6, "shotCount": 8})
    assert e.value.words and wire.calls == []


# ── the count is honoured ──────────────────────────────────────────────────

def test_a_plan_with_the_count_asked_lands_and_the_count_and_add_shots_reach_dex():
    h, wire, tok = harness(plan(5, 5, 5, 5, 5, 5))
    job = post(h, tok, 30, shotCount=6, addShots=False)
    assert job["state"] == "completed", job
    assert len(job["shots"]) == 6
    ask = ask_of(wire)["input"]
    assert ask["shotCount"] == 6 and ask["addShots"] is False


def test_the_end_card_is_not_counted():
    h, _, tok = harness(plan(5, 5, 5, 5, 5, 3, end_card=2))
    job = post(h, tok, 30, shotCount=6)
    assert job["state"] == "completed", job
    assert [s["kind"] for s in job["shots"]].count("shot") == 6


def test_a_plan_with_another_count_fails_with_words_not_a_director_failure():
    h, wire, tok = harness(plan(5, 5, 5, 5, 5, 5, end_card=0))
    job = post(h, tok, 30, shotCount=8)
    assert job["state"] == "failed"
    assert job["error"]["message"] == "The Producer planned 6 shots, not the 8 asked for. Try again, or set Shots to Auto."
    assert "DirectorError" not in json.dumps(job["error"])
    assert len(wire.calls) == 1


def test_any_refused_plan_is_said_in_words_with_try_again():
    h, _, tok = harness(plan(4, 4, 4))
    job = post(h, tok, 30)                                # 12 s planned for 30 s
    assert job["state"] == "failed"
    assert job["error"]["message"] == "The Producer's plan could not be used (shots add up to 12 s, not the 30 s asked for). Try again."


def test_no_count_plans_as_before():
    h, wire, tok = harness(plan(4, 4, 4))
    job = post(h, tok, 12)
    assert job["state"] == "completed" and len(job["shots"]) == 3
    assert "shotCount" not in ask_of(wire)["input"] and "addShots" not in ask_of(wire)["input"]


def test_the_spoken_floor_keeps_the_count():
    shots = [{"kind": "shot", "duration_s": 2, "beats": [{"kind": "line", "at_s": 0, "text": "We always leave the light on for the boats, every night of the year.", "speaker": "MAEVE"}]},
             *({"kind": "shot", "duration_s": 7} for _ in range(4))]
    out, timed = sound.spoken_floor(copy.deepcopy(shots), 30)
    assert timed and len(out) == 5 and sum(s["duration_s"] for s in out) == pytest.approx(30)


# ── the passthrough plans to the count too ─────────────────────────────────

@pytest.mark.parametrize("count", [2, 3, 6, 8])
def test_the_passthrough_plans_exactly_the_count(count):
    script = "Soft light over the sea.\nThe kettle hums. Maeve pours tea.\nBiscuit trots to the window."
    out = PassthroughDirector().direct({"op": "shot_list", "jobId": "job_x", "input": {"script": script, "targetS": 18, "shotCount": count}}, None)
    assert len(out["shots"]) == count and sum(s["duration_s"] for s in out["shots"]) == 18


def test_the_passthrough_refuses_a_count_that_cannot_fit():
    with pytest.raises(shotfit.CountRefused, match="make it 8 s"):
        PassthroughDirector().direct({"op": "shot_list", "jobId": "job_x", "input": {"script": "A walk.", "targetS": 6, "shotCount": 8}}, None)
