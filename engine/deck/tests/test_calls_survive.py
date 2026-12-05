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
