"""The picture check (features/pt-producer.clan), the relay's side: a frame with input.check is free (no reservation, no
count, no in-flight place, no provider submit, no picture made) and answers Job.check, Dex's, checked against the
contract; Claude off, a failed or timed-out call, or an answer off the contract: unverifiable by none, and the job
completes; the checker gets the configured effort and our own store only; the refs carry their cards; Claude's spend is
the job's agentUsd. No model or provider is called."""

from __future__ import annotations

import io
import json

from PIL import Image

import picturecheck
from cards import Attached
from conftest import CDN, Harness, base_config, job_request
from director import Director, new_id
from director.claude import PER_CLICK, ClaudeDirector
from director.model import ModelError, ModelPort, Reply
from test_director import PROMPTS


def _png(colour) -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (640, 360), colour).save(out, "PNG")
    return out.getvalue()


def picture(h: Harness, n: int, colour=(200, 160, 120)) -> dict:
    """A picture in the relay's own store, as an assetRef."""
    import hashlib
    data = _png(colour)
    sha = "sha256:" + hashlib.sha256(data + bytes([n])).hexdigest()
    h.blobs.put(f"in/{sha}", data, "image/png")
    return {"sha256": sha, "url": f"{CDN}/in/{sha}", "mime": "image/png"}


def check_in(h: Harness, refs=True, **extra) -> dict:
    chk = {"picture": picture(h, 1), "kind": "frame", "expect": "@maya alone on the beach at sunset, facing the camera.", **extra}
    if refs:
        chk["refs"] = [{"id": new_id("ref"), "name": "maya_front", "role": "character", "kind": "generated",
                        "asset": picture(h, 2, (240, 240, 235))}]
    return {"check": chk}


def post(h: Harness, tok: str, inp: dict, expect=200, op="frame", **extra) -> dict:
    return h.call("POST", "/jobs", {**job_request(op, new_id("job"), **inp), **extra}, tok, expect=expect)[1]


NONE = {"verdict": "unverifiable", "problems": [], "by": "none"}


def test_a_check_is_free_makes_no_picture_and_is_unverifiable_without_a_model():
    cfg = base_config()
    cfg["inFlightPerParticipant"] = 1
    h = Harness(cfg)
    tok = h.as_person()
    first, second = post(h, tok, check_in(h)), post(h, tok, check_in(h))   # one in-flight place, and both run
    for job in (first, second):
        assert job["state"] == "completed" and job["cost"]["reserved"] == 0 and job["outputs"] == []
        assert job["check"] == NONE and job["crew"] == "dex"
        assert job["director"]["promptVersion"] == "picture_check.v1" and job["director"]["output"]["verdict"] == "unverifiable"
        assert "provider" not in job and not job["cost"].get("confirmed")
    assert not any(p.submits for p in h.providers.values())


def test_a_check_runs_with_frames_routed_off():
    cfg = base_config()
    cfg["routing"]["frame"] = []
    h = Harness(cfg)
    assert post(h, h.as_person(), check_in(h))["check"] == NONE


class Checker:
    model = "eu.anthropic.claude-opus-5-5"
    prompt_version = "picture_check.v1"

    def __init__(self, out=None, fail=False):
        self.out, self.fail, self.asked = out, fail, []

    def check(self, req, fetch, *, effort=None, room_s=None):
        self.asked.append({"req": req, "effort": effort, "fetch": fetch, "room_s": room_s})
        if self.fail:
            raise RuntimeError("a bug")
        return {"check": self.out or {"verdict": "fix", "problems": ["A second woman stands at the right."],
                                      "fixWords": "@maya alone on the beach at sunset; nobody else in the frame.", "by": "claude"},
                "rationale": "An invented extra.", "_model": self.model,
                "_usage": {"input_tokens": 6000, "output_tokens": 400}, "_latencyMs": 7000}


def test_the_checker_gets_the_configured_effort_our_store_only_and_the_spend_is_the_jobs(monkeypatch):
    cfg = base_config()
    cfg["director"] = {**cfg["director"], "efforts": {"picture_check": "low"}}
    h = Harness(cfg)
    tok = h.as_person()
    checker = Checker()
    monkeypatch.setattr(picturecheck, "make", lambda d: checker)
    job = post(h, tok, check_in(h))
    (asked,) = checker.asked
    assert asked["effort"] == "low" and 0 < asked["room_s"] <= picturecheck.ROOM_S
    assert job["check"]["verdict"] == "fix" and job["check"]["fixWords"].startswith("@maya alone")
    assert job["cost"]["agentUsd"] > 0 and job["cost"]["reserved"] == 0 and job["director"]["model"] == checker.model
    assert job["director"]["rationale"] == "An invented extra."
    try:
        asked["fetch"]("https://elsewhere.test/x.png")
        raise AssertionError("fetched from outside")
    except ValueError:
        pass


def test_the_refs_carry_their_cards(monkeypatch):
    h = Harness(base_config())
    tok = h.as_person()

    class Cards:
        def attach(self, refs, job_id=""):
            return Attached(refs=[{**r, "card": "A woman in a white dress, front view."} for r in refs])

    class Real(Checker, picturecheck.PictureChecker):   # the relay attaches cards only for a real checker
        pass

    h.relay.cards = Cards()
    checker = Real()
    monkeypatch.setattr(picturecheck, "make", lambda d: checker)
    post(h, tok, check_in(h))
    refs = checker.asked[0]["req"]["input"]["check"]["refs"]
    assert refs[0]["card"] == "A woman in a white dress, front view." and refs[0]["name"] == "maya_front"


def test_claude_off_makes_no_call_and_is_unverifiable():
    h = Harness(base_config())
    tok = h.as_person()
    h.limits("blue", allow={"claude": False, "makers": ["runway", "google", "ideogram"]})
    called = []
    orig = picturecheck.make
    picturecheck.make = lambda d: called.append(d) or orig(d)
    try:
        job = post(h, tok, check_in(h))
    finally:
        picturecheck.make = orig
    assert job["state"] == "completed" and job["check"] == NONE and not called
    assert "the Producer is off" in job["director"]["rationale"]


def test_a_checker_that_raises_or_answers_off_the_contract_still_completes_unverifiable(monkeypatch):
    h = Harness(base_config())
    tok = h.as_person()
    monkeypatch.setattr(picturecheck, "make", lambda d: Checker(fail=True))
    job = post(h, tok, check_in(h))
    assert job["state"] == "completed" and job["check"] == NONE
    monkeypatch.setattr(picturecheck, "make", lambda d: Checker(out={"verdict": "fix", "problems": ["x" * 400], "by": "claude"}))
    job = post(h, tok, check_in(h))
    assert job["state"] == "completed" and job["check"] == NONE
    assert job["director"]["rationale"].startswith("No check ran: the answer did not match its schema")
    assert job["cost"]["agentUsd"] > 0   # what the call spent is booked all the same


class Wire:
    api = "bedrock"

    def __init__(self, *replies):
        self.replies, self.calls = list(replies), []

    def send(self, **kw):
        self.calls.append(kw)
        r = self.replies.pop(0)
        if isinstance(r, Exception):
            raise r
        return Reply(json.dumps(r), "ok", (5000, 300))


def claude(h: Harness, wire: Wire) -> None:
    h.relay.director = ClaudeDirector(Director(ModelPort(wire, PER_CLICK, timeout=5), PROMPTS, {}))


def test_end_to_end_on_the_model_port_the_picture_and_the_ref_are_seen():
    h = Harness(base_config())
    wire = Wire({"verdict": "pass", "problems": [], "fixWords": "", "rationale": "On model, alone, at sunset."})
    claude(h, wire)
    tok = h.as_person()
    job = post(h, tok, check_in(h, previous={"problems": ["A second woman stands at the right."]}))
    assert job["check"] == {"verdict": "pass", "problems": [], "by": "claude"}
    [call] = wire.calls
    assert call["purpose"] == "picture_check" and len(call["turns"][0]["images"]) == 2
    assert '"previous":{"problems":["A second woman stands at the right."]}' in call["turns"][0]["text"]
    assert job["cost"]["agentUsd"] > 0 and job["director"]["model"] == PER_CLICK
    assert not any(p.submits for p in h.providers.values())


def test_end_to_end_a_timeout_is_unverifiable_by_none():
    h = Harness(base_config())
    claude(h, Wire(ModelError("the call took too long", "timeout")))
    job = post(h, h.as_person(), check_in(h))
    # Claude did not answer: why, in its own words, so the web's Producer can stop and say so (live round 5).
    assert job["state"] == "completed" and job["check"] == {**NONE, "why": "the call took too long"}
    assert job["director"]["rationale"].startswith("No check ran: Dex could not check this picture (ModelError)")


def test_a_check_on_another_op_is_refused_by_the_contract():
    h = Harness(base_config())
    tok = h.as_person()
    _, out = h.call("POST", "/jobs", job_request("generate", new_id("job"), **check_in(h)), tok, expect=400)
    assert out["error"]["code"] == "invalid_input"
    bad = check_in(h)
    bad["check"]["kind"] = "clip"
    _, out = h.call("POST", "/jobs", job_request("frame", new_id("job"), **bad), tok, expect=400)
    assert out["error"]["code"] == "invalid_input"


def test_auto_never_picks_for_a_check():
    from service import auto_eligible, free_request
    assert free_request({"op": "frame", "input": {"check": {"kind": "frame"}}})
    assert not free_request({"op": "frame", "input": {}})
    assert not auto_eligible("frame", {"check": {"kind": "frame"}})
