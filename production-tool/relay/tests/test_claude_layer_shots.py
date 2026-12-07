"""The shot list plans to the clip model and returns a continuity sheet (features/claude-layer.clan, items 4 and 12):
the clip model's lengths reach Dex as clipModel; a shot longer than it makes stays as planned and the rationale says
what its clip does, with no second call; the continuity sheet reaches the job; it belongs to a shot list only; Claude
off still refuses a plan. No model or provider is called."""

from __future__ import annotations

import copy
import json

import pytest

from conftest import Harness, base_config, job_request
from director import Director, DirectorError, new_id
from director.claude import PER_CLICK, ClaudeDirector
from director.model import ModelError, ModelPort, Reply
from names import to_wire
from test_director import PROMPTS, fixture, make

CONTINUITY = {"people": [{"name": "Hero", "look": "thirties, hair tied back", "wardrobe": "a yellow raincoat",
                          "props": "the umbrella"}],
              "places": [{"name": "Rainy street", "look": "wet shopfronts", "light": "overcast daylight"}]}


class Wire:
    api = "bedrock"

    def __init__(self, *replies):
        self.replies, self.calls = list(replies), []

    def send(self, **kw):
        self.calls.append(kw)
        return Reply(json.dumps(self.replies.pop(0)), "ok", (5000, 300))


def plan(*durations, continuity=CONTINUITY) -> dict:
    out = copy.deepcopy(fixture("shot_list")["reply"])
    for shot, d in zip(out["shots"], durations):
        shot["duration_s"] = d
    out["shots"] = out["shots"][:len(durations)]
    if continuity:
        out["continuity"] = continuity
    return out


def harness(*replies) -> tuple[Harness, Wire, str]:
    h = Harness(base_config())
    wire = Wire(*replies)
    h.relay.director = ClaudeDirector(Director(ModelPort(wire, PER_CLICK, timeout=5), PROMPTS, {}))
    return h, wire, h.as_person()


def post(h: Harness, tok: str, target: float, expect=200) -> dict:
    inp = {**fixture("shot_list")["input"], "targetS": target}
    return h.call("POST", "/jobs", job_request("shot_list", new_id("job"), **inp), tok, expect=expect)[1]


def ask_of(wire: Wire) -> dict:
    return json.loads(wire.calls[0]["turns"][0]["text"].split("<input>\n", 1)[1].rsplit("\n</input>", 1)[0])


def test_the_clip_model_reaches_the_plan_and_the_sheet_reaches_the_job():
    h, wire, tok = harness(plan(4, 4, 4))
    job = post(h, tok, 12)
    assert job["state"] == "completed", job
    clip = ask_of(wire)["clipModel"]
    assert clip["model"] == "veo3.1" and clip["durationsS"] == [4, 6, 8] and clip["maxShotS"] == 8
    assert clip["label"] == "Veo 3.1"
    assert job["continuity"] == CONTINUITY
    assert "clipModel" not in json.dumps(job["director"]["output"])   # beside the input, never in it
    assert job["director"]["input"]["clipModel"]["maxShotS"] == 8


def test_a_shot_past_the_clip_model_stays_planned_and_is_said_with_no_second_call():
    h, wire, tok = harness(plan(12, 3))
    job = post(h, tok, 15)
    assert [s["duration_s"] for s in job["shots"]] == [12, 3]
    assert "Shot 1 runs 12 s; Veo 3.1 makes at most 8 s, so its clip holds its last frame for 4 s." in job["director"]["rationale"]
    assert len(wire.calls) == 1


def test_a_plan_without_a_sheet_is_still_a_plan():
    h, _, tok = harness(plan(6, 6, continuity=None))
    job = post(h, tok, 12)
    assert job["state"] == "completed" and "continuity" not in job


def test_claude_off_still_refuses_a_plan():
    h, wire, tok = harness(plan(4, 4, 4))
    h.limits("blue", allow={"claude": False, "makers": ["runway", "google"]})
    _, out = h.call("POST", "/jobs", job_request("shot_list", new_id("job"), **fixture("shot_list")["input"]), tok, expect=403)
    assert out["error"]["code"] == "not_allowed" and not wire.calls


def test_a_continuity_sheet_belongs_to_a_shot_list_only():
    f = fixture("generate_runway")
    reply = {**f["reply"], "continuity": CONTINUITY}
    d, _ = make(reply, reply)  # the port's one schema repair sees it again
    with pytest.raises((DirectorError, ModelError)):
        d.run("generate", to_wire("generate", f["input"]), "runway")
    assert "continuity" not in d.schema_sent("generate")["properties"]
    assert "continuity" in d.schema_sent("shot_list")["properties"]
