"""Delayering phase 2b (features/delayering.clan): the read step. A delayer job with input.delayer.step read names a
finished split's layers, sets their kinds and reads their words with Claude (layerread.py, layer_read.v1, on a fake
wire) or by rule (Claude off, or the call failing); it is free and always completes. Offline."""

from __future__ import annotations

import json
from pathlib import Path

import layerread
import service
from conftest import Harness
from director import Director, new_id
from director.claude import PER_CLICK, ClaudeDirector
from director.model import ModelPort, Reply
from test_delayer_op import picture, read_request, relay, run, split_request, upload
from test_director import PROMPTS


# ── the read step ─────────────────────────────────────────────────────────────────────────────────
class Wire:
    api = "bedrock"

    def __init__(self, *replies):
        self.replies, self.calls = list(replies), []

    def send(self, **kw):
        self.calls.append(kw)
        reply = self.replies.pop(0)
        if isinstance(reply, Exception):
            raise reply
        return Reply(json.dumps(reply), "ok", (6000, 400))


ANSWER = {"layers": [
    {"z": 0, "name": "Background", "kind": "background", "confidence": "high"},
    {"z": 1, "name": "Oat milk carton", "kind": "product", "confidence": "high"},
    {"z": 2, "name": "Headline", "kind": "text", "words": "Oat milk that tastes of oats.\nGrown and milled in Cork.",
     "confidence": "high"},
    {"z": 3, "name": "Kestrel logo", "kind": "logo", "words": "Kestrel", "confidence": "high"},
    {"z": 4, "name": "Button: Now in Dunnes Stores", "kind": "graphic", "words": "Now in Dunnes Stores, Cork",
     "confidence": "medium"},
    {"z": 5, "name": "Small print", "kind": "text", "repeats": True, "confidence": "medium",
     "words": "Kestrel Oat Ltd. Shake before use. Kestrel Oat Ltd. Shake before use."},
], "rationale": "A Kestrel Oat poster."}


def split_done(h: Harness, tok: str) -> dict:
    job = run(h, tok, split_request(upload(h, picture())))
    assert job["state"] == "completed"
    return job


def test_the_read_names_the_layers_with_claude_free_and_says_a_repeated_line():
    h = relay("mock")
    wire = Wire(ANSWER)
    h.relay.director = ClaudeDirector(Director(ModelPort(wire, PER_CLICK, timeout=5), PROMPTS, {}))
    h.cfg["director"] = {**h.cfg["director"], "efforts": {"layer_read": "high"}}
    tok = h.as_person()
    split = split_done(h, tok)
    _, job = h.call("POST", "/jobs", read_request(split["jobId"]), tok, expect=200)
    assert job["state"] == "completed" and job["cost"]["reserved"] == 0 and job["outputs"] == []
    assert job["cost"]["agentUsd"] > 0  # Claude's call, booked on the job
    layers = job["layers"]
    assert layers["read_by"] == "claude" and layers["layers"] == split["layers"]["layers"]
    assert [r["name"] for r in layers["read"]] == [a["name"] for a in ANSWER["layers"]]
    assert layers["read"][3] == {"z": 3, "name": "Kestrel logo", "kind": "logo", "words": "Kestrel", "confidence": "high"}
    assert "Layer 5 (Small print) repeats its words" in job["director"]["rationale"]
    assert job["director"]["promptVersion"] == "layer_read.v1" and job["director"]["output"]["repeats"] == [5]
    (call,) = wire.calls
    assert call["purpose"] == "layer_read" and call["effort"] == "high"
    assert len(call["turns"][0]["images"]) == 1  # one contact sheet
    sent = json.loads(call["turns"][0]["text"].split("<input>\n", 1)[1].rsplit("\n</input>", 1)[0])
    assert [x["z"] for x in sent["layers"]] == [0, 1, 2, 3, 4, 5] and sent["layers"][1]["modelName"] == "Kestrel oat milk carton"


def test_claude_off_or_failing_reads_by_rule_and_the_job_completes():
    h = relay("mock")
    wire = Wire(TimeoutError("slow"))
    h.relay.director = ClaudeDirector(Director(ModelPort(wire, PER_CLICK, timeout=5), PROMPTS, {}))
    tok = h.as_person()
    split = split_done(h, tok)
    job = h.call("POST", "/jobs", read_request(split["jobId"]), tok, expect=200)[1]
    assert job["state"] == "completed" and job["layers"]["read_by"] == "rules"
    assert job["director"]["rationale"].startswith("Rhea could not read the layers")
    assert [r["name"] for r in job["layers"]["read"]] == [x["name"] for x in split["layers"]["layers"]]
    h.limits("blue", allow={"claude": False, "makers": ["runway", "bytedance"]})
    calls = len(wire.calls)
    job = h.call("POST", "/jobs", read_request(split["jobId"]), tok, expect=200)[1]
    assert job["state"] == "completed" and job["layers"]["read_by"] == "rules" and len(wire.calls) == calls


def test_a_read_names_only_a_finished_split_of_the_same_agency():
    h = relay("mock")
    tok = h.as_person()
    split = split_done(h, tok)
    other = h.as_person("bob", team="green")
    _, out = h.call("POST", "/jobs", read_request(split["jobId"]), other, expect=400)
    assert out["error"]["message"] == service.READ_NO_SPLIT
    _, out = h.call("POST", "/jobs", read_request(new_id("job")), tok, expect=400)
    assert out["error"]["code"] == "invalid_input"


def test_settle_keeps_every_layer_once_and_one_background():
    result = json.loads((Path(__file__).resolve().parents[2] / "contracts" / "examples" / "delayer-result.probe-b.json").read_text())
    read, rep, said = layerread.settle(result, {"layers": [{"z": 0, "name": "Sky", "kind": "object"},
                                                           {"z": 1, "name": "Carton", "kind": "background"},
                                                           {"z": 1, "name": "Twice", "kind": "text"},
                                                           {"z": 9, "name": "Ghost", "kind": "text"}]})
    assert [r["z"] for r in read] == [0, 1, 2, 3, 4, 5]
    assert read[0]["kind"] == "background" and read[0]["name"] == "Background"
    assert read[1] == {"z": 1, "name": "Carton", "kind": "object", "confidence": "medium"}
    assert read[2]["confidence"] == "low" and "kept the split's own names" in said[0]
    assert layerread.repeats("Shake before use. Keep cold. Shake before use.") and not layerread.repeats("Kestrel. Kestrel.")
