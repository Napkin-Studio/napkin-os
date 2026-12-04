"""WP07: the intake wait is visible and can be extended; the desk's client is not asked for."""

import time

import pytest

import fakes
from test_brief import Host, post, run
from test_planned_brief import ASKABLE, intake_server


@pytest.fixture(autouse=True)
def _timeline_label(monkeypatch):
    monkeypatch.setitem(fakes.LABEL_KEYS, "Timeline", "timeline")


def test_the_waiting_reply_carries_the_clock_and_wait_for_me_adds_time_to_a_ceiling(tmp_path):
    s = intake_server(tmp_path, {}, wait=2)
    seen = {"left": [], "extend": [], "can": []}

    def go(body):
        job = body["job"]
        if job["state"] != "needs_input" or seen["extend"]:
            return
        seen["left"].append(job["questions_left_s"])
        seen["can"].append(job["questions_can_extend"])
        for _ in range(3):  # 2 s wait, one step is 2 s, the ceiling 3 x 2 = 6 s from the ask
            st, rb = post(s, "answer_question", {"job_id": job["id"], "questions_id": job["questions_id"],
                                                 "extend": True}, host.clan())
            assert st == 200, rb
            seen["extend"].append((rb["job"]["state"], rb["job"]["questions_left_s"], rb["job"]["questions_can_extend"]))
        st, rb = post(s, "answer_question", {"job_id": job["id"], "questions_id": job["questions_id"],
                                             "answers": {}}, host.clan())
        assert st == 200, rb
        host.apply(rb["change"])

    try:
        host = Host()
        replies = run(s, host, inp={"prompt": ASKABLE, "attachments": [], "intake": True}, on_reply=go)
    finally:
        s.stop()
    assert replies[-1]["job"]["state"] == "done"
    assert seen["left"][0] in (1, 2) and seen["can"][0] is True
    states = [e[0] for e in seen["extend"]]
    assert states == ["needs_input"] * 3, "extending leaves the questions open"
    lefts = [e[1] for e in seen["extend"]]
    assert lefts[0] > seen["left"][0] and lefts[-1] <= 6, "each extension adds time, never past the ceiling"
    assert seen["extend"][-1][2] is False, "at the ceiling the button has nothing to add"


def test_an_extend_with_the_wrong_questions_id_is_refused(tmp_path):
    s = intake_server(tmp_path, {}, wait=2)
    out = {}

    def go(body):
        job = body["job"]
        if job["state"] != "needs_input" or out:
            return
        out["r"] = post(s, "answer_question", {"job_id": job["id"], "questions_id": "qs_nope", "extend": True}, host.clan())
        post(s, "answer_question", {"job_id": job["id"], "questions_id": job["questions_id"], "answers": {}}, host.clan())

    try:
        host = Host()
        run(s, host, inp={"prompt": ASKABLE, "attachments": [], "intake": True}, on_reply=go)
    finally:
        s.stop()
    assert out["r"][0] == 400


def test_the_desk_client_is_not_asked_for(tmp_path):
    no_client = ASKABLE.replace("Client: Brewline\n", "")
    s = intake_server(tmp_path, {}, wait=5)
    asked = []

    def go(body):
        job = body["job"]
        if job["state"] == "needs_input" and not asked:
            asked.extend(q["key"] for q in job["questions"])
            post(s, "answer_question", {"job_id": job["id"], "questions_id": job["questions_id"], "answers": {}}, host.clan())

    try:
        host = Host()
        run(s, host, inp={"prompt": no_client, "attachments": [], "intake": True, "client": "Brewline"}, on_reply=go)
    finally:
        s.stop()
    assert asked and "client" not in asked, asked
