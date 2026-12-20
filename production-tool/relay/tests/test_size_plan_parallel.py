"""The size planner within the request's time (UAT 2026-12-07: size_plan took 35.7 s, 44.0 s and 45.0 s a call on Opus 5.5
medium with the master and its layer stack; one hit APITimeoutError at 45 s and its size fell to the house rules).

Each size is planned in its own call, the calls run together in threads inside the plan step, and every call's timeout
is what is left of the request's room (the service's request clock) less the time to settle. A size whose call still
fails gets the rules and says why; the others keep Claude's plan. Fake ports only: nothing here calls a model."""

from __future__ import annotations

import threading
import time

import pytest

import sizeplan
from test_size_plan import SIZE, FakePort, a_size, paid_harness, plan_input

REQ = {"input": {"resize": {"masterSize": {"w": 320, "h": 180}, "sizes": [a_size(1), a_size(2, 4800, 1200, rule="regenerate")]}}}
MODELS = {"regenerate": ["gemini_image3_pro"], "extend": ["ideogram_4_5"]}


class TimedPort(FakePort):
    """The fake port with a timeout of its own (as the live one has), a delay per size and sizes that fail."""

    def __init__(self, delay=None, fail=(), timeout=20.0):
        super().__init__()
        self.timeout = timeout
        self.delay = delay or {}
        self.fail = set(fail)
        self.timeouts: dict[str, float] = {}
        self.lock = threading.Lock()

    def call(self, purpose, system, payload, schema, **kw):
        (size,) = payload["sizes"]
        sid = size["sizeId"]
        with self.lock:
            self.timeouts[sid] = self.timeout
        time.sleep(self.delay.get(sid, 0))
        if sid in self.fail:
            raise TimeoutError("APITimeoutError")
        with self.lock:
            return super().call(purpose, system, payload, schema, **kw)


def test_each_size_is_its_own_call_and_the_calls_run_together():
    port = TimedPort(delay={SIZE.format(1): 0.4, SIZE.format(2): 0.4})
    t0 = time.monotonic()
    out = sizeplan.SizePlanner(port).plan(REQ, None, MODELS)
    took = time.monotonic() - t0
    assert took < 0.75  # together: about one call's time, not two
    assert sorted(len(c["payload"]["sizes"]) for c in port.calls) == [1, 1]
    assert [p["sizeId"] for p in out["sizes"]] == [SIZE.format(1), SIZE.format(2)]  # the job's order, whatever finished first
    assert out["sizes"][1]["model"] == "gemini_image3_pro" and "house rules" not in out["sizes"][0]["words"]


def test_every_call_has_until_the_requests_deadline_less_the_settle_time():
    port = TimedPort()
    sizeplan.SizePlanner(port).plan(REQ, None, MODELS, room_s=30.0)
    assert set(port.timeouts) == {SIZE.format(1), SIZE.format(2)}
    for t in port.timeouts.values():
        assert t == pytest.approx(30.0 - sizeplan.SETTLE_S, abs=0.5)  # derived from the room, never a fixed 45 s
    assert port.timeout == 20.0  # the shared port is never changed
    # The room is the request's own (the Lambda's remaining time, UAT 2026-12-07 round 2), never held to the 60 s Lambda's
    # ROOM_S: a Lambda given 120 s gives each call about 109 s with no code change.
    port = TimedPort()
    sizeplan.SizePlanner(port).plan(REQ, None, MODELS, room_s=112.0)
    assert max(port.timeouts.values()) == pytest.approx(112.0 - sizeplan.SETTLE_S, abs=0.5)
    # No room given (the local server, the tests): ROOM_S.
    port = TimedPort()
    sizeplan.SizePlanner(port).plan(REQ, None, MODELS)
    assert max(port.timeouts.values()) == pytest.approx(sizeplan.ROOM_S - sizeplan.SETTLE_S, abs=0.5)


def test_one_size_that_fails_gets_the_rules_and_says_why_and_the_others_keep_claudes_plan():
    port = TimedPort(fail=(SIZE.format(2),))
    out = sizeplan.SizePlanner(port).plan(REQ, None, MODELS)
    one, two = out["sizes"]
    assert one["words"].startswith("Cropped round the can; the line across the top.") and one["boxes"]["line"]
    assert two["method"] == "regenerate" and "The Producer could not plan this size in time (TimeoutError)" in two["words"]
    assert "house rules" in two["words"]
    assert "could not plan this size in time" in out["_planner"]["note"]


def test_a_call_still_running_at_the_deadline_is_not_waited_on():
    port = TimedPort(delay={SIZE.format(2): 2.0})
    t0 = time.monotonic()
    out = sizeplan.SizePlanner(port).plan(REQ, None, MODELS, room_s=0.6)
    assert time.monotonic() - t0 < 1.5
    one, two = out["sizes"]
    assert "house rules" not in one["words"]
    assert "could not plan this size in time" in two["words"]


def test_when_every_size_fails_the_failure_is_raised_with_what_was_spent_and_why():
    port = TimedPort(fail=(SIZE.format(1), SIZE.format(2)))
    with pytest.raises(TimeoutError) as e:
        sizeplan.SizePlanner(port).plan(REQ, None, MODELS)
    assert len(e.value.spend) == 2 and "house rules" in e.value.planner_note


def test_the_relay_plans_within_the_request_room_and_a_failed_size_says_why():
    h = paid_harness()
    port = TimedPort(fail=(SIZE.format(2),))
    h.relay.planner = sizeplan.SizePlanner(port)
    token = h.as_person()
    _, job = h.post_job(token, op="resize", expect=200, **plan_input(h, [a_size(1), a_size(2, 4800, 1200, rule="regenerate")]))
    assert job["state"] == "completed", job.get("error")
    plan = job["sizePlan"]
    assert plan["by"] == "claude"
    one, two = plan["sizes"]
    assert "house rules" not in one["words"] and "could not plan this size in time" in two["words"]
    # The room is the request's: less than the Lambda's ROOM_S by what the request had spent before the plan.
    assert all(t <= sizeplan.ROOM_S - sizeplan.SETTLE_S + 0.01 for t in port.timeouts.values())


def test_the_layer_stack_is_compact_and_rides_with_each_size():
    long_words = "Terms apply. " * 60
    stack = {"w": 1000, "h": 1000, "layers": [
        {"id": "bg", "kind": "background", "rank": "a", "box": {"x": 0, "y": 0, "w": 1000, "h": 1000}},
        {"id": "legal", "kind": "text", "rank": "b", "words": long_words, "box": {"x": 100, "y": 900, "w": 800, "h": 30}}]}
    layers = sizeplan.layers_payload(stack)
    assert len(layers[1]["words"]) == sizeplan.LAYER_WORDS_MAX
    assert sizeplan.PLAN_MAX_TOKENS <= 8000 and sizeplan.MASTER_PX <= 768
