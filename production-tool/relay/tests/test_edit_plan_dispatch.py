"""One call plans a multi-mask edit (features/claude-layer.clan, item 11), the relay's side: a region_edit with
input.editPlan is free (no reservation, no count, no in-flight place) and answers Job.editPlan; Claude off or a failed
call gives the rules (one step per mask); the planner gets the agency's whole-picture and mask models and the configured
effort; each planned step runs on the passthrough director, and a step's picked model is checked like any pick.
No model or provider is called."""

from __future__ import annotations

import json

import editplan
from conftest import Harness, asset, base_config, job_request
from director import Director, new_id
from director.claude import PER_CLICK, ClaudeDirector
from director.model import ModelPort, Reply
from test_director import PROMPTS

IMAGE = asset(90)
MASKS = [{"n": 1, "mask": asset(91), "region": {"x": 0.1, "y": 0.1, "w": 0.2, "h": 0.2}, "text": "a red scarf"},
         {"n": 2, "mask": asset(92), "region": {"x": 0.6, "y": 0.6, "w": 0.2, "h": 0.2}, "remove": True}]
PLAN_IN = {"image": IMAGE, "aspect": {"w": 1344, "h": 756}, "editPlan": {"step": "plan", "masks": MASKS}}


class Wire:
    api = "bedrock"

    def __init__(self, *replies):
        self.replies, self.calls = list(replies), []

    def send(self, **kw):
        self.calls.append(kw)
        return Reply(json.dumps(self.replies.pop(0)), "ok", (5000, 300))


def post(h: Harness, tok: str, inp: dict, expect=200, **extra) -> dict:
    return h.call("POST", "/jobs", {**job_request("region_edit", new_id("job"), **inp), **extra}, tok, expect=expect)[1]


def test_a_plan_is_free_and_answers_the_rules_with_the_stub():
    cfg = base_config()
    cfg["inFlightPerParticipant"] = 1
    h = Harness(cfg)
    tok = h.as_person()
    first, second = post(h, tok, PLAN_IN), post(h, tok, PLAN_IN)   # one in-flight place, and both run: no place taken
    for job in (first, second):
        assert job["state"] == "completed" and job["cost"]["reserved"] == 0 and job["outputs"] == []
        plan = job["editPlan"]
        assert plan["by"] == "rules" and plan["mode"] == "steps"
        assert [s["masks"] for s in plan["steps"]] == [[1], [2]] and plan["steps"][1].get("remove") is True
        assert plan["steps"][0]["model"] == "ideogram_4_5" and plan["steps"][0]["prompt"] == "a red scarf"
        assert job["crew"] == "rhea" and job["director"]["promptVersion"] == "edit_plan.v1"


def test_claude_off_plans_by_the_rules():
    h = Harness(base_config())
    tok = h.as_person()
    h.limits("blue", allow={"claude": False, "makers": ["runway", "google", "ideogram"]})
    called = []
    orig = editplan.make
    editplan.make = lambda d: called.append(d) or orig(d)
    try:
        job = post(h, tok, PLAN_IN)
    finally:
        editplan.make = orig
    assert job["editPlan"]["by"] == "rules" and not called


class Planner:
    model = "eu.anthropic.claude-opus-5-5"
    prompt_version = "edit_plan.v1"

    def __init__(self, fail=False):
        self.fail, self.asked = fail, []

    def plan(self, req, fetch, *, models, effort=None):
        self.asked.append({"models": models, "effort": effort, "fetch": fetch})
        if self.fail:
            raise TimeoutError("slow")
        return {"editPlan": {"mode": "one_pass", "by": "claude", "model": models["whole"][0],
                             "prompt": "Dusk light over the whole room; a red scarf on her.", "words": "One pass: the light ties them."},
                "rationale": "The changes interact.", "_model": self.model,
                "_usage": {"input_tokens": 9000, "output_tokens": 1200}, "_latencyMs": 8000}


def test_the_planner_gets_the_agencys_models_and_the_configured_effort(monkeypatch):
    cfg = base_config()
    cfg["director"] = {**cfg["director"], "efforts": {"edit_plan": "low"}}
    h = Harness(cfg)
    tok = h.as_person()
    planner = Planner()
    monkeypatch.setattr(editplan, "make", lambda d: planner)
    job = post(h, tok, PLAN_IN)
    (asked,) = planner.asked
    assert asked["models"] == {"whole": ["gemini_image3_pro"], "masked": ["ideogram_4_5"]} and asked["effort"] == "low"
    assert job["editPlan"]["mode"] == "one_pass" and job["editPlan"]["model"] == "gemini_image3_pro"
    assert job["cost"]["agentUsd"] > 0 and job["director"]["model"] == planner.model
    # our own store only: the planner's fetch refuses an outside url
    try:
        asked["fetch"]("https://elsewhere.test/x.png")
        raise AssertionError("fetched from outside")
    except ValueError:
        pass


def test_a_failed_plan_falls_back_to_the_rules_said_so(monkeypatch):
    h = Harness(base_config())
    tok = h.as_person()
    monkeypatch.setattr(editplan, "make", lambda d: Planner(fail=True))
    job = post(h, tok, PLAN_IN)
    assert job["state"] == "completed" and job["editPlan"]["by"] == "rules"
    assert job["director"]["rationale"].startswith("Dex could not plan these changes (TimeoutError)")


def test_a_planned_step_runs_on_the_passthrough_and_its_pick_is_checked():
    h = Harness(base_config())
    wire = Wire()
    h.relay.director = ClaudeDirector(Director(ModelPort(wire, PER_CLICK, timeout=5), PROMPTS, {}))
    tok = h.as_person()
    step = {"image": IMAGE, "mask": MASKS[0]["mask"], "region": MASKS[0]["region"], "text": "A red wool scarf, loosely knotted.",
            "planned": {"planJobId": new_id("job"), "step": 1}}
    job = post(h, tok, step, modelChoice={"provider": "runway", "model": "ideogram_4_5"})
    assert job["state"] == "submitted" and not wire.calls and job["director"]["model"] == "passthrough"
    assert h.providers["runway"].submits[-1]["prompt"].startswith("A red wool scarf")
    _, out = h.call("POST", "/jobs", {**job_request("region_edit", new_id("job"), **step),
                                      "modelChoice": {"provider": "runway", "model": "veo3.1"}}, tok, expect=400)
    assert out["error"]["code"] == "invalid_input"


def test_a_plan_on_another_op_is_refused_by_the_contract():
    h = Harness(base_config())
    tok = h.as_person()
    _, out = h.call("POST", "/jobs", {**job_request("frame", new_id("job"), **PLAN_IN)}, tok, expect=400)
    assert out["error"]["code"] == "invalid_input"
