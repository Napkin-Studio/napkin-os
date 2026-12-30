"""build_deck through an engine that drops out, is already building, refuses for spend, or is stopped (review A, 2026-12-06).

A transient engine error (no answer, a timeout, a 5xx) is asked again with backoff; a 409 job_state attaches to the build under way; a
'failed' is never written while the engine's last answer was 'building'; a spending-limit stop is not retryable; cancel_job and
cancel_deck ask the engine to stop and the run ends as the engine says. No engine process: a scripted stub behind httpx.MockTransport."""

import json
import threading
import time

import httpx
import pytest

from napkin.deck import engine, job as deck_job

from conftest import Server
from test_brief import Host, post
from test_deck import GATE1, SCHEMA, deck_data, valid, view


class Script:
    """The engine, scripted per route: POST /run answers ``start`` (a view, an (status, body) pair, or an exception, in turn; the last
    repeats); each GET /run/<doc> the next of ``polls``; POST /cancel/<doc> records the stop and switches the polls to ``after_stop``."""

    def __init__(self, start, polls, after_stop=None, cancel_answer=None):
        self.start, self.polls, self.after_stop = list(start), list(polls), list(after_stop or [])
        self.cancel_answer = cancel_answer
        self.posts, self.gets, self.cancels, self.before, self.after = [], 0, 0, 0, 0
        self.stopped = threading.Event()

    @staticmethod
    def _answer(x, request):
        if isinstance(x, Exception):
            raise x
        if isinstance(x, tuple):
            return httpx.Response(x[0], json=x[1])
        return httpx.Response(200 if request.method == "GET" else 202, json=x)

    def __call__(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if request.method == "POST" and path.startswith("/cancel/"):
            self.cancels += 1
            self.stopped.set()
            return self._answer(self.cancel_answer or view("building"), request)
        if request.method == "POST":
            self.posts.append(json.loads(request.content))
            x = self.start[min(len(self.posts) - 1, len(self.start) - 1)]
            return self._answer(x, request)
        self.gets += 1
        if self.stopped.is_set() and self.after_stop:
            self.after += 1
            seq, i = self.after_stop, self.after - 1
        else:
            self.before += 1
            seq, i = self.polls, self.before - 1
        return self._answer(seq[min(i, len(seq) - 1)], request)


def stopped_view():
    e = {"stage": "idea", "message": "You stopped this build. What was written is kept: build the deck again to pick up from the last finished step.",
         "retryable": True, "kind": "stopped"}
    return view("failed", stage="idea", error=e)


@pytest.fixture
def deck(tmp_path, monkeypatch):
    monkeypatch.setattr(deck_job, "POLL", 0)
    monkeypatch.setattr(deck_job, "STOP_POLL", 0)
    monkeypatch.setattr(deck_job, "RETRY_DELAYS", (0.0,))
    s = Server(tmp_path, settings_kw={"deck_engine_url": "http://deck.test"})
    yield s
    s.stop()


def use(monkeypatch, script):
    monkeypatch.setattr(engine, "TRANSPORT", httpx.MockTransport(script))
    return script


def follow(deck, host, first, timeout=20):
    """Poll the job as the page does, applying every change, until it ends; the replies."""
    body, replies, t0 = first, [first], time.time()
    host.apply(first.get("change"))
    while body["job"]["state"] in ("queued", "running"):
        assert time.time() - t0 < timeout, "the job did not finish"
        time.sleep(0.02)
        st, body = post(deck, "job_status", {"job_id": first["job"]["id"]}, host.clan())
        assert st == 200, body
        host.apply(body["change"])
        replies.append(body)
    return replies


def build(deck, host):
    st, first = post(deck, "build_deck", {}, host.clan())
    assert st == 200, first
    return follow(deck, host, first)


def test_a_dropped_engine_is_asked_again_and_the_build_goes_on(deck, monkeypatch):
    s = use(monkeypatch, Script([view("building")], [view("building"), httpx.ConnectError("refused"), httpx.ReadTimeout("slow"),
                                                     (502, {"message": "bad gateway"}), view("gate", gate=GATE1)]))
    host = Host(data=deck_data(), schema=SCHEMA)
    replies = build(deck, host)
    assert replies[-1]["job"]["state"] == "done" and host.data["run"]["state"] == "gate"
    assert s.gets >= 5 and not any((r["job"].get("error") or {}) for r in replies)
    valid(host)


def test_an_engine_already_building_is_attached_to_not_failed(deck, monkeypatch):
    s = use(monkeypatch, Script([(409, {"error": {"type": "job_state", "message": "this deck is already building"}})],
                                [view("building"), view("building"), view("gate", gate=GATE1)]))
    host = Host(data=deck_data(), schema=SCHEMA)
    replies = build(deck, host)
    assert replies[-1]["job"]["state"] == "done" and host.data["run"]["state"] == "gate"
    assert len(s.posts) == 1, "attached: the job did not start a second build"


def test_attached_to_a_build_a_person_stopped_the_job_starts_its_own(deck, monkeypatch):
    s = use(monkeypatch, Script([(409, {"error": {"type": "job_state", "message": "already building"}}), view("building")],
                                [view("building"), stopped_view(), view("gate", gate=GATE1)]))
    host = Host(data=deck_data(), schema=SCHEMA)
    replies = build(deck, host)
    assert len(s.posts) == 2 and replies[-1]["job"]["state"] == "done" and host.data["run"]["state"] == "gate"


def test_no_failed_is_written_while_the_engine_last_said_building(deck, monkeypatch):
    monkeypatch.setattr(deck_job, "POLL_WINDOW", 0.2)
    use(monkeypatch, Script([view("building")], [view("building"), httpx.ConnectError("gone")]))
    host = Host(data=deck_data(), schema=SCHEMA)
    replies = build(deck, host)
    assert replies[-1]["job"]["state"] == "failed" and replies[-1]["job"]["error"]["type"] == "engine_unreachable"
    assert host.data["run"]["state"] == "building", "the engine may still be building: the run keeps its own state"
    assert "ConnectError" not in replies[-1]["job"]["error"]["message"]


def test_a_refusal_at_start_still_fails_the_run_and_a_spend_stop_is_not_retryable(deck, monkeypatch):
    msg = "This deck has reached its spending limit. Ask a person on your team who can approve more spend."
    use(monkeypatch, Script([(402, {"error": {"type": "cost_cap", "message": msg}})], [view("building")]))
    host = Host(data=deck_data(), schema=SCHEMA)
    replies = build(deck, host)
    assert replies[-1]["job"]["state"] == "failed"
    err = host.data["run"]["error"]
    assert host.data["run"]["state"] == "failed" and err["message"] == msg and err["retryable"] is False
    assert "NAPKIN_DECK_MAX_USD" not in json.dumps(host.data)


def test_a_failed_build_reports_the_engine_error_kind(deck, monkeypatch):
    use(monkeypatch, Script([view("building")], [stopped_view()]))
    host = Host(data=deck_data(), schema=SCHEMA)
    replies = build(deck, host)
    # a person's Stop (another tab's) is not a failure: the job ends cancelled, and says why
    assert replies[-1]["job"]["state"] == "cancelled" and replies[-1]["job"]["error"]["type"] == "stopped"


def test_cancel_job_asks_the_engine_to_stop_and_the_run_ends_as_the_engine_says(deck, monkeypatch):
    s = use(monkeypatch, Script([view("building")], [view("building")], after_stop=[view("building"), stopped_view()]))
    host = Host(data=deck_data(), schema=SCHEMA)
    st, first = post(deck, "build_deck", {}, host.clan())
    jid = first["job"]["id"]
    time.sleep(0.1)
    st, c = post(deck, "cancel_job", {"job_id": jid}, host.clan())
    assert st == 200 and c["job"]["state"] == "cancelled"
    host.apply(c["change"])
    t0 = time.time()
    while host.data["run"].get("state") != "failed":   # the page goes on polling job_status until the run leaves building
        assert time.time() - t0 < 10, host.data["run"].get("state")
        time.sleep(0.02)
        st, b = post(deck, "job_status", {"job_id": jid}, host.clan())
        host.apply(b["change"])
    assert s.cancels == 1 and host.data["run"]["error"]["kind"] == "stopped" and host.data["run"]["error"]["retryable"] is True
    valid(host)


def test_cancel_deck_stops_a_running_job_by_its_document(deck, monkeypatch):
    s = use(monkeypatch, Script([view("building")], [view("building")], after_stop=[stopped_view()]))
    host = Host(data=deck_data(), schema=SCHEMA)
    st, first = post(deck, "build_deck", {}, host.clan())
    time.sleep(0.1)
    st, c = post(deck, "cancel_deck", {}, host.clan())
    assert st == 200 and c["task"] == "build_deck" and c["job"]["id"] == first["job"]["id"] and c["job"]["state"] == "cancelled"
    t0 = time.time()
    while not s.cancels:
        assert time.time() - t0 < 5
        time.sleep(0.02)


def test_cancel_deck_with_no_job_asks_the_engine_directly(deck, monkeypatch):
    s = use(monkeypatch, Script([view("building")], [view("building")], cancel_answer=view("building")))
    host = Host(data=deck_data(), schema=SCHEMA)
    st, c = post(deck, "cancel_deck", {}, host.clan())
    assert st == 200 and c["task"] == "cancel_deck" and c["job"]["state"] == "done" and s.cancels == 1
    assert c["result"]["engine"]["state"] == "building" and c["result"]["summary"].startswith("Stopping")
    s2 = use(monkeypatch, Script([view("building")], [view("building")], cancel_answer=(404, {"error": {"type": "no_run", "message": "no run"}})))
    st, c = post(deck, "cancel_deck", {}, host.clan())
    assert st == 200 and c["result"]["summary"] == "Nothing is building on this document." and s2.cancels == 1


def test_a_second_build_is_refused_with_the_running_job_to_attach_to(deck, monkeypatch):
    hold = threading.Event()

    def slow(request):
        hold.wait(10)
        return httpx.Response(202, json=view("gate", gate=GATE1))
    monkeypatch.setattr(engine, "TRANSPORT", httpx.MockTransport(slow))
    host = Host(data=deck_data(), schema=SCHEMA)
    st, first = post(deck, "build_deck", {}, host.clan())
    st, err = post(deck, "build_deck", {}, host.clan())
    hold.set()
    assert st == 409 and err["error"]["type"] == "job_state" and err["error"]["job_id"] == first["job"]["id"]


def test_the_empty_prompt_message_names_no_field(deck):
    host = Host(data=deck_data(), schema=SCHEMA)
    host.data["inputs"]["prompt"]["text"] = " "
    st, err = post(deck, "build_deck", {}, host.clan())
    assert st == 400 and "inputs.prompt.text" not in err["error"]["message"] and "something to build from" in err["error"]["message"]


# -- sync_deck@1 (deck-simple-page): the engine's real state written back, read-only ---------------------------------------------------

class Reader:
    """The engine for sync_deck: every GET /run/<doc> answers ``answer`` (a view, a (status, body) pair or an exception); a POST of any
    kind is recorded, so a test can say none was made."""

    def __init__(self, answer):
        self.answer, self.gets, self.posts = answer, 0, []

    def __call__(self, request):
        if request.method != "GET":
            self.posts.append(request.url.path)
            return httpx.Response(500, json={"error": {"type": "no", "message": "sync_deck must never post"}})
        self.gets += 1
        return Script._answer(self.answer, request)


def building_doc():
    d = deck_data()
    d["run"] = {"state": "building", "stage": "storyline", "stages": [{"id": "storyline", "name": "Storyline", "sub": "Writing", "status": "now"}], "gate": None,
                "agent": {"key": "strategy", "activity": "write"}}
    return d


def sync(deck, host):
    st, c = post(deck, "sync_deck", {}, host.clan())
    assert st == 200, c
    host.apply(c.get("change"))
    return c


def test_sync_deck_after_a_restart_writes_the_engines_gate_and_starts_nothing(deck, monkeypatch):
    """The middleware restarted (an empty JobStore): the page's job is unknown_job, the engine holds the storyline gate. sync_deck reads it
    and writes it; the engine sees only a GET."""
    r = use(monkeypatch, Reader(view("gate", gate=GATE1)))
    host = Host(data=building_doc(), schema=SCHEMA)
    st, lost = post(deck, "job_status", {"job_id": "job_from_before_the_restart"}, host.clan())
    assert st == 404 and lost["error"]["type"] == "unknown_job"
    c = sync(deck, host)
    assert c["task"] == "sync_deck" and c["job"]["state"] == "done" and c["result"]["engine"]["state"] == "gate"
    assert host.data["run"]["state"] == "gate" and host.data["run"]["gate"]["id"] == "storyline" and "agent" not in host.data["run"]
    assert r.posts == [] and r.gets == 1
    assert c["change"]["decisions"][0]["agent"].startswith("sync_deck@1")
    valid(host)
    again = sync(deck, host)   # nothing moved: no change the second time
    assert again["change"] is None and host.data["run"]["state"] == "gate"


@pytest.mark.parametrize("state", ["building", "failed", "done"])
def test_sync_deck_writes_whatever_the_engine_says(deck, monkeypatch, state):
    from test_deck import PAYLOAD
    v = {"building": view("building", stage="idea", cost=0.42), "failed": stopped_view(), "done": view("done", stage="review", payload=PAYLOAD)}[state]
    r = use(monkeypatch, Reader(v))
    host = Host(data=building_doc(), schema=SCHEMA)
    c = sync(deck, host)
    assert host.data["run"]["state"] == state and c["result"]["engine"]["state"] == state and r.posts == []
    if state == "building":
        assert host.data["run"]["stage"] == "idea" and host.data["run"]["cost_usd"] == 0.42
    if state == "failed":
        assert host.data["run"]["error"]["kind"] == "stopped" and host.data["run"]["error"]["retryable"] is True
    if state == "done":
        assert host.data["deck"]["order"] == ["s1"]
    valid(host)


def test_sync_deck_with_no_run_on_the_engine_says_build_picks_it_up(deck, monkeypatch):
    r = use(monkeypatch, Reader((404, {"error": {"type": "no_run", "message": "no run for this document on this server"}})))
    host = Host(data=building_doc(), schema=SCHEMA)
    c = sync(deck, host)
    assert c["result"]["engine"]["state"] == "no_run" and "picks it up again" in c["result"]["summary"]
    err = host.data["run"]["error"]
    assert host.data["run"]["state"] == "failed" and err["kind"] == "no_run" and err["retryable"] is True and r.posts == []
    valid(host)
    draft = Host(data=deck_data(), schema=SCHEMA)   # a document that never built: nothing to write
    c = sync(deck, draft)
    assert c["change"] is None and draft.data["run"]["state"] == "draft"


def test_sync_deck_with_the_engine_down_is_an_error_not_a_state(deck, monkeypatch):
    monkeypatch.setattr(deck_job, "SYNC_WINDOW", 0.05)
    use(monkeypatch, Reader(httpx.ConnectError("refused")))
    host = Host(data=building_doc(), schema=SCHEMA)
    st, c = post(deck, "sync_deck", {}, host.clan())
    assert st == 502 and c["error"]["type"] == "engine_unreachable" and host.data["run"]["state"] == "building"


def test_sync_deck_while_a_build_runs_answers_that_build(deck, monkeypatch):
    s = use(monkeypatch, Script([view("building")], [view("building")]))
    host = Host(data=deck_data(), schema=SCHEMA)
    st, first = post(deck, "build_deck", {}, host.clan())
    posts = len(s.posts)
    st, c = post(deck, "sync_deck", {}, host.clan())
    assert st == 200 and c["task"] == "build_deck" and c["job"]["id"] == first["job"]["id"] and len(s.posts) == posts
    post(deck, "cancel_job", {"job_id": first["job"]["id"]}, host.clan())


def test_sync_deck_with_no_engine_configured_is_503(tmp_path):
    s = Server(tmp_path)
    try:
        st, c = post(s, "sync_deck", {}, Host(data=building_doc(), schema=SCHEMA).clan())
        assert st == 503 and c["error"]["type"] == "engine_unavailable"
    finally:
        s.stop()


def test_sync_deck_on_another_404_keeps_a_building_deck_building(deck, monkeypatch):
    """PR 434 review: any 404 was read as a lost run and a still-building deck was written failed. Only the engine's own no_run says that;
    another 404 (a wrong route, an engine of another version) is an error, and the document is not written."""
    use(monkeypatch, Reader((404, {"error": {"type": "not_found", "message": "no such route"}})))
    host = Host(data=building_doc(), schema=SCHEMA)
    st, c = post(deck, "sync_deck", {}, host.clan())
    assert st == 404 and c["error"]["type"] == "not_found"
    assert host.data["run"]["state"] == "building"


def test_sync_deck_with_a_draft_on_the_engine_offers_continue(deck, monkeypatch):
    """PR 434 review: 'draft' (the engine knows the document, no build started) was a 500. A document that says it builds is written
    failed and retryable, as with no run at all; one that never built is left alone."""
    r = use(monkeypatch, Reader({"state": "draft", "stages": [], "gate": None, "run": {"state": "draft", "stages": [], "gate": None}}))
    host = Host(data=building_doc(), schema=SCHEMA)
    c = sync(deck, host)
    assert c["result"]["engine"]["state"] == "draft" and host.data["run"]["state"] == "failed"
    assert host.data["run"]["error"]["retryable"] is True and r.posts == []
    valid(host)
    never = Host(data=deck_data(), schema=SCHEMA)
    assert sync(deck, never)["change"] is None and never.data["run"]["state"] == "draft"


def test_sync_deck_with_a_state_it_does_not_write_writes_nothing(deck, monkeypatch):
    use(monkeypatch, Reader({"state": "card", "stages": [], "gate": None, "run": {"state": "card", "stages": [], "gate": None}}))
    host = Host(data=building_doc(), schema=SCHEMA)
    c = sync(deck, host)
    assert c["change"] is None and c["result"]["engine"]["state"] == "card" and host.data["run"]["state"] == "building"
