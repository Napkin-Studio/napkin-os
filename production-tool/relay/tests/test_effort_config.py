"""Every Claude step on Opus 5.5 at medium, within the request's room (features/claude-layer.clan, item 15): the
defaults, config director.efforts per step (on Dex and on the relay's own steps), the per-job deadline (one try, and
the words as written when too little is left), and the cards on their own model. No model is called."""

from __future__ import annotations

import json

import cards as cards_mod
from conftest import Harness, base_config, job_request
from director import Director, new_id
from director.claude import PER_CLICK, PROMPT_VERSION, SHOT_LIST, ClaudeDirector
from director.director import MIN_CALL_S, OUT_OF_TIME, ROOM_S, SUBMIT_RESERVE_S
from director.model import ModelPort, Reply
from providers import load_sheet
from service import REQUEST_T0
from test_director import PROMPTS, fixture

GEN = fixture("generate_runway")


class Wire:
    api = "bedrock"

    def __init__(self, *replies):
        self.replies, self.calls = list(replies), []

    def send(self, **kw):
        self.calls.append(kw)
        return Reply(json.dumps(self.replies.pop(0)), "ok", (5000, 300))


def claude(*replies) -> tuple[ClaudeDirector, Wire]:
    wire = Wire(*replies)
    return ClaudeDirector(Director(ModelPort(wire, PER_CLICK, timeout=20), PROMPTS, {"runway": load_sheet("runway")})), wire


def test_the_defaults_are_opus_at_medium_on_v20():
    assert PER_CLICK == SHOT_LIST == "eu.anthropic.claude-opus-5-5" and PROMPT_VERSION == "director.v20"
    assert cards_mod.CARD_MODEL == "eu.anthropic.claude-sonnet-5-5"
    assert (ROOM_S, SUBMIT_RESERVE_S, MIN_CALL_S) == (52.0, 6.0, 12.0)


def test_config_efforts_reach_dex_per_op_and_bad_values_are_ignored():
    from names import to_wire
    d, wire = claude(GEN["reply"], GEN["reply"])
    d.use_config({"efforts": {"generate": "low", "frame": "bogus"}})
    assert d.director.efforts == {"generate": "low"}
    d.direct({"jobId": "job_x", "op": "generate", "input": to_wire("generate", GEN["input"])}, load_sheet("runway"))
    assert wire.calls[0]["effort"] == "low"
    d.use_config({})
    d.direct({"jobId": "job_y", "op": "generate", "input": to_wire("generate", GEN["input"])}, load_sheet("runway"))
    assert wire.calls[1]["effort"] == "medium"


def test_the_relays_own_steps_read_their_effort():
    cfg = base_config()
    cfg["director"] = {**cfg["director"], "efforts": {"write": "low", "read": "high", "cutdown": "nonsense"}}
    h = Harness(cfg)
    assert h.relay._effort("write") == "low" and h.relay._effort("read") == "high"
    assert h.relay._effort("cutdown") == "medium" and h.relay._effort("edit_plan") == "medium"


def test_with_too_little_room_dex_is_skipped_and_the_words_go_as_written():
    from names import to_wire
    d, wire = claude(GEN["reply"])
    out = d.direct({"jobId": "job_x", "op": "generate", "input": to_wire("generate", GEN["input"])}, load_sheet("runway"),
                   room_s=SUBMIT_RESERVE_S + MIN_CALL_S - 1)
    assert not wire.calls and out["_model"] == "passthrough" and out["rationale"] == OUT_OF_TIME


def test_the_relay_measures_the_room_from_the_start_of_the_request():
    h = Harness(base_config())
    REQUEST_T0.set(h.clock())
    h.clock.tick(10)
    assert h.relay._room() == ROOM_S - 10
    REQUEST_T0.set(None)
    assert h.relay._room() is None


def test_the_room_is_the_lambdas_own_remaining_time_less_its_reserve():
    """UAT 2026-12-07, round 2: handler.py gives the request the Lambda's remaining time, so raising the Lambda's timeout
    (infra/envs/hackathon/lambda.tf) reaches every step with no code change."""
    import handler
    import service

    h = Harness(base_config())

    class Ctx:
        def __init__(self, ms):
            self.ms = ms

        def get_remaining_time_in_millis(self):
            return self.ms

    try:
        assert handler._remaining_ms(Ctx(119_500)) == 119_500 and handler._remaining_ms(object()) is None
        assert service.use_lambda_room(handler._remaining_ms(Ctx(120_000))) == 120 - service.LAMBDA_RESERVE_S
        REQUEST_T0.set(h.clock())
        h.clock.tick(10)
        assert h.relay._room() == 120 - service.LAMBDA_RESERVE_S - 10
        assert h.relay._room_left() == 120 - service.LAMBDA_RESERVE_S - 10
        # The 60 s Lambda of today keeps today's room.
        service.use_lambda_room(60_000)
        assert h.relay._room() == ROOM_S - 10
        # No context (the local server): director.ROOM_S.
        service.use_lambda_room(None)
        assert h.relay._room() == ROOM_S - 10
        assert service.use_lambda_room("soon") is None
    finally:
        REQUEST_T0.set(None)
        service.REQUEST_ROOM.set(None)


def test_a_job_late_in_its_request_goes_as_written(monkeypatch):
    h = Harness(base_config())
    d, wire = claude(GEN["reply"])
    h.relay.director = d
    monkeypatch.setattr(h.relay, "_room", lambda: 10.0)
    tok = h.as_person()
    _, job = h.call("POST", "/jobs", job_request("generate", new_id("job"), text="a hero", ratio="1:1"), tok, expect=200)
    assert not wire.calls and job["director"]["model"] == "passthrough" and job["director"]["rationale"] == OUT_OF_TIME


class CardWire:
    api = "bedrock"

    def __init__(self):
        self.calls = []

    def send(self, **kw):
        self.calls.append(kw)
        return Reply(json.dumps({"card": "A red bike.", "kind": "object"}), "ok", (300, 20))


def test_cards_keep_their_own_model_when_dex_moves_to_opus_and_config_can_name_another():
    from conftest import asset
    d, _ = claude()
    h = Harness()
    maker = cards_mod.make(d, h.blobs, background=False)
    wire = CardWire()
    maker.port.wire = wire
    a = asset(110)
    h.blobs.objects[f"in/{a['sha256']}"] = (_png(), "image/png")
    maker.attach([{"id": "r1", "role": "object", "asset": a}], "job_a")
    assert wire.calls[0]["model"].endswith("sonnet-5-5") and d.director.per_click_model.endswith("opus-5-5")
    maker.use_config({"cardModel": "eu.anthropic.claude-haiku-4-5"})
    b = asset(111)
    h.blobs.objects[f"in/{b['sha256']}"] = (_png(), "image/png")
    maker.attach([{"id": "r2", "role": "object", "asset": b}], "job_b")
    assert "haiku" in wire.calls[1]["model"]


def _png() -> bytes:
    import io

    from PIL import Image
    out = io.BytesIO()
    Image.new("RGB", (32, 32), (200, 20, 20)).save(out, "PNG")
    return out.getvalue()


def test_director_try_calls_nothing_without_go_and_runs_a_step_offline(capsys):
    import sys
    from pathlib import Path
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
    import director_try
    director_try.main([])
    said = capsys.readouterr().out
    assert "Nothing was called" in said and "region_edit" in said and "room 40 s" in said
    region = {"op": "region_edit", "providerJob": {"provider": "runway", "model": "ideogram_4_5", "prompt": "A glass of orange juice.",
                                                   "refs": [], "outputs": 1}, "question": None, "rationale": "x", "confidence": 0.5}
    d = Director(ModelPort(Wire(region, region), PER_CLICK, timeout=20), PROMPTS, {"runway": load_sheet("runway")})
    try:
        got = director_try.dex_step(d, "region_edit")
    except Exception as e:  # the scripted answer may be refused by the checks; the call and its pictures are what count
        got = {"error": str(e)}
    assert d.port.wire.calls and d.port.wire.calls[0]["turns"][0]["images"], got
