"""What one set_plan call may take (features/producer-reads-all.clan): its time and its answer's length, whichever room the
Lambda gives; an answer cut off is "too much for one call"; and a call that never came back still has a cost. Offline."""

from __future__ import annotations

import json

import pytest

import agent_cost
import setplan
import setread
from director.model import ModelError, ModelPort, Reply
from test_set_plan import ANSWER, harness, post, req, set_request
from test_set_read import FOUND, read_request

ROOM_60, ROOM_120 = 52.0, 112.0   # a 60 s and a 120 s Lambda, less the relay's reserve
LINE = {"id": "r1", "what": "Exit"}


class Wire:
    """Answers replies in turn (one that is an exception is raised) and keeps each send."""
    api = "anthropic"

    def __init__(self, *replies, takes=0.0):
        self.replies, self.sent, self.now, self.takes = list(replies), [], 0.0, takes

    def send(self, **kw):
        self.sent.append(kw)
        self.now += self.takes
        r = self.replies.pop(0)
        if isinstance(r, Exception):
            raise r
        return r


def said(answer, out=900):
    return Reply(json.dumps(answer), "ok", (1000, out))


def planner(wire):
    return setplan.SetPlanner(ModelPort(wire, "claude-opus-5-5", timeout=120.0), clock=lambda: wire.now)


def staged(**more):
    return req(stage="site", requirements=[LINE], **more)


@pytest.mark.parametrize("sp,row", [
    ({"step": "read", "reading": {"kind": "drawing"}}, "drawing"), ({"step": "read", "reading": {"kind": "document", "file": {"sha256": "x"}}}, "drawing"),
    ({"step": "read", "reading": {"kind": "brief", "text": "x"}}, "words"), ({"step": "merge"}, "list"), ({"step": "check"}, "list"),
    ({"step": "change", "stage": "site", "requirements": [LINE]}, "build"),
    ({"step": "change", "stage": "site", "requirements": [{**LINE, "gap": "7 there"}]}, "fix"),
    ({"step": "change", "issues": [{}]}, "build"), ({"step": "site"}, "build")])
def test_each_step_has_its_row(sp, row):
    assert setplan.cap_name(sp) == row


def test_the_caps_hold_in_full_with_room_and_shrink_to_what_fits_without():
    for name, sp in (("build", {"step": "site"}), ("drawing", {"step": "read", "reading": {"kind": "drawing"}}), ("list", {"step": "merge"})):
        full = setplan.CAPS[name]
        assert setplan.cap_for(sp, ROOM_120 - setplan.SETTLE_S) == full, name
        small = setplan.cap_for(sp, ROOM_60 - setplan.SETTLE_S)
        assert small.hard_s == 49.0 and small.hard_tokens == 4050 and small.soft_tokens < full.soft_tokens and small.soft_s < full.soft_s
    for cap in setplan.CAPS.values():
        assert cap.soft_s < cap.hard_s and cap.soft_tokens < cap.hard_tokens <= setplan.fits(cap.hard_s)


@pytest.mark.parametrize("room,timeout,tokens", [(ROOM_60, 49.0, 4050), (ROOM_120, 105.0, 9000), (30.0, 27.0, 2070)])
def test_a_stage_gets_the_smaller_of_its_cap_and_the_room(room, timeout, tokens):
    wire = Wire(said(ANSWER))
    planner(wire).plan(staged(), room_s=room)
    assert (wire.sent[0]["timeout"], wire.sent[0]["max_tokens"]) == (timeout, tokens)
    assert "thinking included, under about" in wire.sent[0]["turns"][0]["text"]


def test_a_small_fix_stops_at_its_own_cap_however_much_room_there_is():
    wire = Wire(said(ANSWER))
    planner(wire).plan(staged() | {"input": {"setPlan": {**staged()["input"]["setPlan"], "requirements": [{**LINE, "gap": "7 there"}]}}}, room_s=ROOM_120)
    assert (wire.sent[0]["timeout"], wire.sent[0]["max_tokens"]) == (40.0, 3000)


def test_a_second_try_shares_the_cap_and_is_not_made_with_no_room_for_an_answer():
    wire = Wire(said({"words": "no proposal"}, 7000), said(ANSWER))
    planner(wire).plan(staged(), room_s=ROOM_120)
    assert [s["max_tokens"] for s in wire.sent] == [9000, 2000]
    late = Wire(said({"words": "no proposal"}, 500), said(ANSWER), takes=46.0)
    with pytest.raises(ModelError) as e:
        planner(late).plan(staged(), room_s=ROOM_60)
    assert e.value.kind == "timeout" and len(late.sent) == 1 and e.value.usage == {"input_tokens": 1000, "output_tokens": 500}


def test_a_call_past_a_soft_cap_says_so_and_one_under_does_not():
    over = lambda wire: planner(wire).plan(staged(), room_s=ROOM_120)["_over"]  # noqa: E731
    assert not over(Wire(said(ANSWER))) and over(Wire(said(ANSWER, 5600))) and over(Wire(said(ANSWER), takes=61.0))
    h, tok = harness(planner(Wire(said(ANSWER, 5600), said(ANSWER))))
    assert post(h, tok, set_request(requirements=[LINE], stage="site"))["director"]["output"]["over"] is True
    assert "over" not in post(h, tok, set_request(requirements=[LINE], stage="site"))["director"]["output"]


CUT = Reply(json.dumps(ANSWER)[:200], "truncated", (12000, 4050))
WHOLE_BUT_CUT = Reply(json.dumps(ANSWER), "truncated", (12000, 4050))
SLOW = ModelError("timed out", "timeout")


@pytest.mark.parametrize("reply", [CUT, WHOLE_BUT_CUT, SLOW])
@pytest.mark.parametrize("body", [set_request(requirements=[LINE], stage="site"), read_request()])
def test_cut_off_or_out_of_time_is_too_much_for_one_call_and_never_an_answer(reply, body):
    wire = Wire(reply)
    h, tok = harness(planner(wire))
    job = post(h, tok, body)
    assert job["state"] == "failed" and job["error"]["code"] == "timeout" and "setPlan" not in job
    assert len(wire.sent) == 1, "it is not asked again as if it were malformed"
    assert job["cost"]["agentUsd"] > 0


def test_a_call_that_never_came_back_is_booked_at_the_most_it_can_cost_and_marked():
    h, tok = harness(planner(Wire(SLOW, said(ANSWER))))
    cost = post(h, tok, set_request(requirements=[LINE], stage="site"))["cost"]
    least = agent_cost.usd({"input_tokens": 0, "output_tokens": 4050}, setplan.PLAN_MODEL)
    assert least < cost["agentUsd"] < 0.5 and cost["estimate"] == cost["agentUsd"]
    known = post(h, tok, set_request(requirements=[LINE], stage="site"))["cost"]
    assert known["agentUsd"] > 0 and not known["estimate"]


def test_a_refused_call_is_not_booked():
    h, tok = harness(planner(Wire(ModelError("no", "rate_limited"))))
    assert not post(h, tok, set_request(requirements=[LINE], stage="site"))["cost"].get("agentUsd")


def test_a_read_that_went_long_says_so_and_what_is_kept_does_not():
    h, tok = harness(planner(Wire(said(FOUND, 4900))))
    first, again = post(h, tok, read_request()), post(h, tok, read_request())
    assert first["director"]["output"]["over"] and "_over" not in first["setPlan"]
    assert again["setPlan"]["read"]["cached"] and "over" not in again["director"]["output"]


def test_a_picture_is_counted_by_its_size_and_a_pdf_by_its_pages():
    from test_set_plan import _png
    import base64
    b64 = lambda b: base64.b64encode(b).decode()  # noqa: E731
    assert 0 < setplan._picture_tokens({"media_type": "image/png", "data": b64(_png())}) <= setplan.PICTURE_TOKENS
    assert setplan._picture_tokens({"media_type": "image/png", "data": "x"}) == setplan.PICTURE_TOKENS
    assert setplan._picture_tokens({"media_type": "application/pdf", "data": b64(b"%PDF-1.4 /Type /Page ")}) == setplan.PAGE_TOKENS
    assert set(setread.STEPS) == {"read", "merge", "check"}
