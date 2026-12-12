"""Package 03 (calls that survive): a deck model call gets a bounded timeout and a same-model retry on a transport fault, switched on by
the deck stages only. The Brief tool's calls (every other caller of brief_llm._json_call) keep their behaviour exactly."""
from __future__ import annotations

import json
import types

import pytest

import brief_llm as L
from deck import stages


class Status503(Exception):
    status_code = 503


def _script(monkeypatch, replies):
    """brief_llm._call_link answers from ``replies`` in turn (an exception instance is raised); returns the list of calls made."""
    calls = []
    left = list(replies)

    def link(provider, model, user, system=None, max_tokens=None, json_mode=False, schema=None):
        calls.append({"model": model, "opts": getattr(L._CALL_OPTS_TL, "opts", None)})
        r = left.pop(0) if left else left_last[0]
        if isinstance(r, BaseException):
            raise r
        return r
    left_last = [replies[-1]]
    monkeypatch.setattr(L, "_call_link", link)
    monkeypatch.setattr(L, "_LINK_COOLDOWN", {})
    return calls


def test_brief_default_is_unchanged_one_try_then_none(monkeypatch):
    """The Brief path's default: a 5xx on a pinned model is not retried (the chain moves on, here to nothing) and no SDK option is set."""
    calls = _script(monkeypatch, [Status503("503"), json.dumps({"ok": True})])
    got = L._json_call("u", model="claude-sonnet-5-5", only_model=True)
    assert got is None and len(calls) == 1
    assert calls[0]["opts"] is None


def test_opt_in_retry_survives_a_blip_on_the_same_model(monkeypatch):
    calls = _script(monkeypatch, [TimeoutError("timed out"), json.dumps({"ok": True})])
    fail = {}
    got = L._json_call("u", model="claude-opus-5-5", only_model=True, transient_retries=2, backoff=(0,), failure=fail)
    assert got == {"ok": True} and [c["model"] for c in calls] == ["claude-opus-5-5"] * 2


def test_opt_in_retry_is_bounded_and_says_the_fault_was_transient(monkeypatch):
    calls = _script(monkeypatch, [Status503("503")])
    fail = {}
    assert L._json_call("u", model="claude-opus-5-5", only_model=True, transient_retries=2, backoff=(0,), failure=fail) is None
    assert len(calls) == 3 and fail == {"kind": "transient", "error": "Status503"}


def test_a_non_transport_error_is_not_retried(monkeypatch):
    calls = _script(monkeypatch, [ValueError("bad request")])
    fail = {}
    assert L._json_call("u", model="claude-opus-5-5", only_model=True, transient_retries=2, backoff=(0,), failure=fail) is None
    assert len(calls) == 1 and fail["kind"] == "error"
    assert not L._is_transient(L._Refused("x")) and not L._is_transient(L._Truncated("x"))


def test_stage_call_sets_a_bounded_timeout_and_raises_a_transient_failure(monkeypatch):
    calls = _script(monkeypatch, [TimeoutError("timed out")])
    with pytest.raises(L.NoClaudeAvailable) as e:
        stages._call("d", "u", "s")
    assert e.value.transient is True and e.value.stage == "d"
    assert len(calls) == 1 + stages.TRANSIENT_RETRIES   # the same model each time: stage d never falls back
    assert {c["model"] for c in calls} == {stages.MODELS["d"]}
    assert calls[0]["opts"] == {"timeout": stages.CALL_TIMEOUT_S, "max_retries": 0}
    assert getattr(L._CALL_OPTS_TL, "opts", None) is None   # never leaks past the call


def test_stage_call_bad_json_is_not_called_transient(monkeypatch):
    _script(monkeypatch, ["not json"])
    with pytest.raises(L.NoClaudeAvailable) as e:
        stages._call("b", "u", "s")
    assert e.value.transient is False


def test_chat_anthropic_applies_options_only_when_set(monkeypatch):
    seen = []

    class Msgs:
        def create(self, **kw):
            return types.SimpleNamespace(content=[types.SimpleNamespace(type="text", text="{}")], usage=None, stop_reason="end_turn")

    class Client:
        def __init__(self, opts=None):
            self.opts, self.messages = opts, Msgs()

        def with_options(self, **kw):
            seen.append(kw)
            return Client(kw)
    monkeypatch.setattr(L, "_anthropic_client", lambda: Client())
    L._chat_anthropic("hi", model="claude-sonnet-5-5")
    assert seen == []   # the Brief tool's calls: the SDK's own defaults
    with L.call_options(timeout=600, max_retries=0):
        L._chat_anthropic("hi", model="claude-sonnet-5-5")
    assert seen == [{"timeout": 600, "max_retries": 0}]


def test_bedrock_wrapper_keeps_mapping_through_with_options():
    class Inner:
        def __init__(self, kw=None):
            self.kw, self.messages = kw, types.SimpleNamespace(create=lambda **k: k)

        def with_options(self, **kw):
            return Inner(kw)
    c = L._BedrockClient(Inner()).with_options(timeout=5)
    assert isinstance(c, L._BedrockClient) and c._c.kw == {"timeout": 5}


# ---- optional steps finish as a visible skipped line (run_deck._optional) ------------------------------------------------------------

from deck import run_deck, run_state, server as srv  # noqa: E402
from deck.tests.test_fault_matrix import FAULTS, INPUTS, Rig, _render_fault  # noqa: E402,F401


def _no_reply(usd=0.0):
    e = L.NoClaudeAvailable("deck stage red_team: no usable reply")
    e.usage = {"usd": usd, "model": "claude-sonnet-5-5"}
    return e


def test_an_optional_step_with_no_reply_is_skipped_recorded_and_not_asked_again(tmp_path):
    (tmp_path / "d_idea.json").write_text('{"campaign_line": "x"}')
    a = types.SimpleNamespace(stages=tmp_path)
    rep, asked = {"stages": {}}, []

    def fails():
        asked.append(1)
        raise _no_reply(0.05)
    assert run_deck._optional(a, rep, "red_team", fails) is None
    row = rep["stages"]["red_team"]
    assert row["source"].startswith("skipped") and row["reason"] == run_deck.SKIP_WORDS["red_team"] and row["usd"] == 0.05
    assert rep["skipped"] == [{"stage": "red_team", "reason": run_deck.SKIP_WORDS["red_team"]}]
    assert run_state.spent(tmp_path) == 0.05, "what the failed tries spent counts in the cost cap"
    rep2 = {"stages": {}}
    assert run_deck._optional(a, rep2, "red_team", fails) is None and len(asked) == 1, "a rebuild on the same inputs does not ask again"
    assert rep2["stages"]["red_team"]["source"].startswith("skipped")
    (tmp_path / "d_idea.json").write_text('{"campaign_line": "y"}')   # the idea was written again: the step is tried again
    assert run_deck._optional(a, {"stages": {}}, "red_team", lambda: ({"objections": []}, {})) == ({"objections": []}, {})


def test_a_cost_cap_stop_inside_an_optional_step_is_not_swallowed(tmp_path):
    a = types.SimpleNamespace(stages=tmp_path)

    def capped():
        raise srv.Refused(402, "cost_cap", "The run stopped at its cost cap")
    with pytest.raises(srv.Refused):
        run_deck._optional(a, {"stages": {}}, "fit", capped)
    assert not (tmp_path / run_deck.SKIPPED_FILE).exists()


def test_a_skipped_red_team_is_a_notice_and_a_later_render_retry_asks_nothing(tmp_path, monkeypatch):
    r = Rig(tmp_path, monkeypatch, fault="http5xx", stage="red_team")
    _render_fault(monkeypatch, "pdftoppm")
    v = r.go(render=True)
    assert v["state"] == "failed" and run_deck.SKIP_WORDS["red_team"] in v["notices"]
    assert r.report()["stages"]["red_team"]["source"].startswith("skipped")
    asked = len(r.asked)
    monkeypatch.setattr(run_deck.subprocess, "run", lambda *a, **k: None)
    v = r.go(render=True)
    assert v["state"] == "done" and len(r.asked) == asked, f"the render retry asked the model: {r.asked[asked:]}"
    assert run_deck.SKIP_WORDS["red_team"] in v["notices"]


# ---- a render failure keeps the work (run_deck._render_failed) ------------------------------------------------------------------------


def test_a_render_failure_records_what_is_missing_and_says_so_in_words(tmp_path, monkeypatch):
    r = Rig(tmp_path, monkeypatch)
    _render_fault(monkeypatch, "to_pdf_timeout")
    v = r.go(render=True)
    assert v["state"] == "failed" and v["error"]["retryable"] is True
    assert v["error"]["message"] == run_deck.RENDER_FAILED.format(what="PDF and the page pictures")
    rf = r.report()["render_failed"]
    assert rf["missing"] == ["deck.pdf", "png"] and "deck.json" in rf["kept"] and rf["retry"].startswith("render only")


# ---- the server resumes a transport failure once, and lets a hung segment go --------------------------------------------------------


class _Blips(Rig):
    """Stage d's transport fails ``n`` times, then answers."""

    def __init__(self, *a, n=0, fault="http5xx", **k):
        super().__init__(*a, fault=fault, stage="d", **k)
        self.n = n

    def _link(self, provider, model, user, system=None, max_tokens=None, json_mode=False, schema=None):
        self.links += 1
        if self.links <= self.n:
            return FAULTS[self.fault](self.good("d"), "d")
        return json.dumps(self.good("d"))


def test_a_transport_failure_after_every_retry_is_resumed_once_by_itself(tmp_path, monkeypatch):
    calls = 1 + stages.TRANSIENT_RETRIES
    r = _Blips(tmp_path, monkeypatch, n=calls)   # the whole first try of stage d fails on the transport
    v = _to_idea_gate(r)
    assert v["state"] == "gate" and v["run"]["gate"], v.get("error")
    # package 19: stage d is written in parts (the idea, the executions EXEC_BATCH at a time, the plan, the case); the resume makes each once
    parts = 1 + -(-len(r.good("d")["executions"]) // stages.EXEC_BATCH) + 2
    assert srv.RESUMED in v["notices"] and r.links == calls + parts and "d_idea.json" in r.stage_files()
    assert r.go()["state"] == "done"


def _to_idea_gate(r):
    """Build up to the idea gate (the segment that writes stage d) and return that segment's view: notices are per segment."""
    import time
    from deck.tests.test_fault_matrix import GATES
    given = {}
    for gate in (None, "storyline", "territories"):
        if gate:
            given[gate] = GATES[gate]
        r.s.run({"doc": "doc1", "inputs": INPUTS, "approvals": dict(given), "mode": "live", "render": False,
                     "stop_at_every_step": True})   # the engine's own autopick (on in production) would take the idea gate itself
        end = time.time() + 60
        while r.s.docs["doc1"].running() and time.time() < end:
            time.sleep(0.02)
        v = r.s.view(r.s.docs["doc1"])
        if v["state"] != "gate":
            return v
    return v


def test_a_persistent_transport_failure_is_resumed_once_then_fails_retryable(tmp_path, monkeypatch):
    calls = 1 + stages.TRANSIENT_RETRIES
    r = _Blips(tmp_path, monkeypatch, n=10 * calls)
    v = _to_idea_gate(r)
    assert v["state"] == "failed" and v["error"]["retryable"] is True and r.links == 2 * calls
    assert v["notices"].count(srv.RESUMED) == 1


def test_bad_json_is_not_resumed(tmp_path, monkeypatch):
    r = Rig(tmp_path, monkeypatch, fault="badjson", stage="d")
    v = r.go()
    assert v["state"] == "failed" and r.links == 3 and srv.RESUMED not in v["notices"]   # 1 + RETRIES same-prompt tries + the repair call


BODY = {"doc": "doc1", "inputs": INPUTS, "approvals": {}, "mode": "replay", "render": False,
        "production_assets": {"base": "https://relay.invalid", "pass": "v1.not-a-real-pass"}}


def _replay_server(tmp_path, **env):
    from deck.tests.test_server import FERN
    return srv.Server(srv.Settings({"NAPKIN_DECK_DATA": str(tmp_path / "runs"), "NAPKIN_DECK_REPLAY": str(FERN / "stages"), "NAPKIN_DECK_PORT": "0", **env}))


def test_a_hung_segment_is_let_go_at_its_deadline_and_the_deck_may_build_again(tmp_path, monkeypatch):
    import threading
    import time
    go = threading.Event()
    real = srv.Server.call_engine

    def hung(self, d, req, until):
        go.wait(10)
        return real(self, d, req, until)
    monkeypatch.setattr(srv.Server, "call_engine", hung)
    s = _replay_server(tmp_path, NAPKIN_DECK_SEGMENT_MAX_S="0.3")
    s.run(dict(BODY))
    end = time.time() + 5
    while s.docs["doc1"].state == "building" and time.time() < end:
        time.sleep(0.02)
    v = s.view(s.docs["doc1"])
    assert v["state"] == "failed" and v["error"]["message"] == srv.DEADLINE and v["error"]["retryable"] is True
    assert not s.docs["doc1"].running(), "a segment past its deadline no longer holds the document"
    old = s.docs["doc1"].thread
    monkeypatch.setattr(srv.Server, "call_engine", real)
    s.run(dict(BODY))   # not refused with job_state
    go.set()
    old.join(5)
    end = time.time() + 10
    while s.docs["doc1"].running() and time.time() < end:
        time.sleep(0.02)
    assert s.view(s.docs["doc1"])["state"] == "gate", "the old thread never overwrote the new segment's state"


def test_a_segment_cut_by_a_restart_is_resumed_once_without_the_relay_pass(tmp_path, monkeypatch):
    import threading
    import time
    go = threading.Event()
    real = srv.Server.call_engine

    def hung(self, d, req, until):
        go.wait(10)
        return real(self, d, req, until)
    monkeypatch.setattr(srv.Server, "call_engine", hung)
    first = _replay_server(tmp_path)
    first.run(dict(BODY))
    keep = json.loads((tmp_path / "runs" / "doc1" / srv.RESUME).read_text())
    assert "production_assets" not in keep["body"] and keep["resumed"] == 0
    monkeypatch.setattr(srv.Server, "call_engine", real)   # the engine "restarts": a new server on the same data, the old thread forgotten
    second = _replay_server(tmp_path)
    assert second.resume_interrupted() == ["doc1"]
    end = time.time() + 10
    while second.docs["doc1"].running() and time.time() < end:
        time.sleep(0.02)
    v = second.view(second.docs["doc1"])
    assert v["state"] == "gate" and srv.RESTART_RESUMED in v["notices"]
    assert not (tmp_path / "runs" / "doc1" / srv.RESUME).exists()
    third = _replay_server(tmp_path)
    assert third.resume_interrupted() == [], "nothing left to resume"
    go.set()


def test_a_second_cut_is_not_resumed_again(tmp_path):
    root = tmp_path / "runs" / "doc1"
    root.mkdir(parents=True)
    (root / srv.RESUME).write_text(json.dumps({"body": BODY, "resumed": 1, "gen": 1}))
    assert _replay_server(tmp_path).resume_interrupted() == []
