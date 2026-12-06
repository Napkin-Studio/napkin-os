"""Auto (features/claude-layer.clan, item 13): with no pick, Dex picks the model among the allowed ones that can make the
job. The dearest candidate is reserved at admission and the reservation settles to Dex's pick before the submit; a pick
always wins; Claude off, the flag off or a take keep the routed model; a pick outside the list runs the routed default;
the checks run on the picked model's own sheet; a month with room for the routed model only drops Auto, said so.
No model or provider is called: Dex is a scripted wire, the providers are fakes."""

from __future__ import annotations

import json

from conftest import Harness, asset, base_config, job_request
from director import Director, new_id
from director.claude import PER_CLICK, ClaudeDirector
from director.model import ModelPort, Reply
from identity import tenant_id
from service import auto_eligible
from test_director import PROMPTS

TEXT = {"text": "a cyclist at dawn on a coast road", "ratio": "4:5"}
SHOT = {"id": "shot_01K6XB000000000000000000A1", "kind": "shot", "duration_s": 10, "camera": {"size": "wide"},
        "action": "The cyclist rides along the coast road.", "refs": []}
CLIP = {"image": asset(3), "shot": SHOT, "ratio": "16:9"}


class Wire:
    api = "bedrock"

    def __init__(self, *replies):
        self.replies, self.calls = list(replies), []

    def send(self, **kw):
        self.calls.append(kw)
        return Reply(json.dumps(self.replies.pop(0)), "ok", (5000, 300))


def harness(**flags) -> Harness:
    cfg = base_config()
    cfg["routing"]["generate"] = ["runway"]
    cfg["flags"] = {**cfg.get("flags", {}), **flags}
    h = Harness(cfg)
    h.blobs.objects[f"in/{asset(3)['sha256']}"] = (b"not read", "image/png")
    return h


def dex(h: Harness, *replies) -> Wire:
    wire = Wire(*replies)
    h.relay.director = ClaudeDirector(Director(ModelPort(wire, PER_CLICK, timeout=5), PROMPTS, {}))
    return wire


def generate(model: str, rationale: str = "Picked it: the light.") -> dict:
    return {"op": "generate", "providerJob": {"provider": "runway", "model": model, "prompt": TEXT["text"], "refs": [],
                                              "ratio": "896:1152", "outputs": 1},
            "question": None, "rationale": rationale, "confidence": 0.8}


def clip(model: str, seconds: int) -> dict:
    return {"op": "clip", "providerJob": {"provider": "runway", "model": model, "prompt": "The cyclist rides on; the camera tracks.",
                                          "refs": [], "firstFrame": asset(3)["sha256"], "ratio": "1280:720",
                                          "durationS": seconds, "audio": False},
            "question": None, "rationale": "Picked it: the length.", "confidence": 0.8}


def post(h: Harness, tok: str, op: str, inp: dict, **extra) -> dict:
    req = {**job_request(op, new_id("job"), **inp), **extra}
    return h.call("POST", "/jobs", req, tok, expect=200)[1]


def ask_of(wire: Wire, i: int = 0) -> dict:
    return json.loads(wire.calls[i]["turns"][0]["text"].split("<input>\n", 1)[1].rsplit("\n</input>", 1)[0])


def used(h: Harness, team: str = "blue") -> float:
    return h.relay.ledger.month_used(tenant_id(team))


def test_auto_reserves_the_dearest_and_settles_to_dexs_pick():
    h = harness()
    wire = dex(h, generate("gemini_image3.1_flash"))
    tok = h.as_person()
    pro, _ = h.relay._estimate("generate", "runway", "gemini_image3_pro", TEXT)
    flash, _ = h.relay._estimate("generate", "runway", "gemini_image3.1_flash", TEXT)
    assert pro > flash
    job = post(h, tok, "generate", TEXT, autoModel=True)
    assert job["state"] == "submitted" and job["model"] == "gemini_image3.1_flash" and job["autoModel"] is True
    assert job["cost"]["reserved"] == flash
    assert abs(used(h) - (flash + job["cost"].get("agentUsd", 0))) < 1e-6   # the dearest went back once Dex picked
    assert h.providers["runway"].submits[-1]["model"] == "gemini_image3.1_flash"
    ask = ask_of(wire)
    assert [a["model"] for a in ask["autoModels"]] == ["gemini_image3_pro", "gemini_image3.1_flash"]
    assert ask["autoModels"][1]["relativeCost"] == 1.0 and ask["autoModels"][0]["relativeCost"] > 1
    assert set(ask["sheet"]["modelGuide"]) >= {"gemini_image3_pro", "gemini_image3.1_flash"}  # each candidate's card
    assert "usd" not in json.dumps(ask["autoModels"])  # no price reaches Claude, only the ratio


def test_the_persons_pick_wins_over_auto():
    h = harness()
    wire = dex(h, generate("gemini_image3_pro"))
    tok = h.as_person()
    job = post(h, tok, "generate", TEXT, autoModel=True, modelChoice={"provider": "runway", "model": "gemini_image3_pro"})
    assert job["model"] == "gemini_image3_pro" and "autoModel" not in job
    assert "autoModels" not in ask_of(wire)


def test_claude_off_or_the_flag_off_keeps_the_routed_model():
    h = harness()
    tok = h.as_person()
    h.limits("blue", allow={"claude": False, "makers": ["runway", "google", "ideogram"]})
    job = post(h, tok, "generate", TEXT, autoModel=True)
    assert job["model"] == "gemini_image3_pro" and "autoModel" not in job and job["director"]["model"] == "passthrough"

    h = harness(autoModel=False)
    wire = dex(h, generate("gemini_image3_pro"))
    tok = h.as_person()
    job = post(h, tok, "generate", TEXT, autoModel=True)
    assert "autoModel" not in job and "autoModels" not in ask_of(wire)


def test_only_generate_frame_region_edit_and_a_single_clip_are_auto():
    assert auto_eligible("generate", {}) and auto_eligible("frame", {}) and auto_eligible("region_edit", {})
    assert auto_eligible("clip", {}) and auto_eligible("clip", {"lastFrame": asset(4)})  # frames: a first and a last
    for mode in ("take", "take_refs", "redo_window"):
        assert not auto_eligible("clip", {"mode": mode})
    assert not auto_eligible("clip_edit", {}) and not auto_eligible("view", {})
    assert not auto_eligible("region_edit", {"planned": {"planJobId": new_id("job"), "step": 1}})


def test_a_pick_outside_the_list_runs_the_routed_default():
    h = harness()
    dex(h, generate("gpt_image_2_6"))
    tok = h.as_person()
    job = post(h, tok, "generate", TEXT, autoModel=True)
    pro, _ = h.relay._estimate("generate", "runway", "gemini_image3_pro", TEXT)
    assert job["model"] == "gemini_image3_pro" and job["autoModel"] is True and job["cost"]["reserved"] == pro


def test_the_checks_run_on_the_picked_models_own_sheet():
    """A 10 s shot: Veo 3.1 (the routed default) makes 4, 6 or 8 s; Kling 3.0 makes 3 to 15. Dex picks Kling at 10 s and
    the clip goes at 10 s, not fitted to Veo's 8."""
    h = harness()
    wire = dex(h, clip("kling3.0_standard", 10))
    tok = h.as_person()
    job = post(h, tok, "clip", CLIP, autoModel=True)
    assert job["model"] == "kling3.0_standard" and job["autoModel"] is True, job
    sent = h.providers["runway"].submits[-1]
    assert sent["model"] == "kling3.0_standard" and sent["durationS"] == 10
    assert "veo3.1" in {a["model"] for a in ask_of(wire)["autoModels"]}


def test_a_month_with_room_for_the_routed_model_only_drops_auto_and_says_so():
    h = harness()
    wire = dex(h, clip("veo3.1", 8))
    tok = h.as_person()
    veo, _ = h.relay._estimate("clip", "runway", "veo3.1", CLIP)
    dearest = max(c["usd"] for c in h.relay._auto_models(h.relay.config(), "clip", CLIP, h.relay._policy(None)["allow"], None))
    assert dearest > veo
    h.limits("blue", capUsdMonthly=(veo + dearest) / 2)
    job = post(h, tok, "clip", CLIP, autoModel=True)
    assert job["model"] == "veo3.1" and "autoModel" not in job and job["state"] == "submitted"
    assert job["director"]["rationale"].startswith("Auto was off: this month's limit left room for Veo 3.1 only.")
    assert "autoModels" not in ask_of(wire)
