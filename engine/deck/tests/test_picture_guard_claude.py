"""The picture guard on Claude (design doc 'Deck tool: one flow per deck type', step 5): when the local Ollama model is not reachable, Claude
Haiku looks at a made picture instead (visuals.guard.ClaudeGuard, on Bedrock in the cloud). The guard fails closed: a picture no checker could
look at is flagged with ``checked`` false and the reason, held for a person. No test reaches a model: the Bedrock client is a fake.
"""
from __future__ import annotations

import base64
import json
import urllib.error
from types import SimpleNamespace

import pytest

from deck import imagegen
from visuals import guard as vguard

PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")
CLEAN = json.dumps({"readable_text": [], "logos_or_brands": []})


class FakeBedrock:
    """A fake of brief_llm's Bedrock client: records each messages.create and answers ``reply`` (or raises ``boom``)."""

    def __init__(self, reply=CLEAN, boom=None, stop="end_turn"):
        self.calls, self.reply, self.boom, self.stop = [], reply, boom, stop
        self.messages = self

    def create(self, **kw):
        self.calls.append(kw)
        if self.boom:
            raise self.boom
        return SimpleNamespace(content=[SimpleNamespace(type="text", text=self.reply)], stop_reason=self.stop,
                               usage=SimpleNamespace(input_tokens=1200, output_tokens=30))


def ollama_down(url, body, timeout=0):
    raise urllib.error.URLError("Connection refused")


def ollama_clean(url, body, timeout=0):
    return {"message": {"content": CLEAN}}


def test_ollama_unreachable_then_claude_haiku_looks_and_a_clean_picture_passes(monkeypatch):
    fb = FakeBedrock()
    cg = vguard.ClaudeGuard(client=fb)
    g = imagegen.guard_fn([], {}, post=ollama_down, claude=cg.post)(PNG)
    assert g["checked"] is True and g["flagged"] is False and g["reason"] == "clean" and g["by"] == "claude:claude-haiku-5-5"
    (call,) = fb.calls
    assert call["model"] == "claude-haiku-5-5" == vguard.CLAUDE_MODEL and call["thinking"] == {"type": "disabled"}
    img, q = call["messages"][0]["content"]
    assert img["type"] == "image" and img["source"]["media_type"] == "image/png" and base64.b64decode(img["source"]["data"]) == PNG
    assert "readable text" in q["text"] and cg.calls == [{"model": "claude-haiku-5-5", "input_tokens": 1200, "output_tokens": 30}]


def test_the_latest_haiku_is_priced_and_mapped_to_a_bedrock_profile():
    import brief_llm
    prices = json.loads((__import__("pathlib").Path(brief_llm.__file__).parent / "prices.json").read_text())
    assert vguard.CLAUDE_MODEL in prices["models"]
    assert brief_llm.bedrock_model_id(vguard.CLAUDE_MODEL).startswith("global.anthropic.claude-haiku-5-5")


def test_the_guard_model_can_be_set_without_a_code_change(monkeypatch):
    monkeypatch.setenv("NAPKIN_GUARD_MODEL", "claude-haiku-4-5")
    fb = FakeBedrock()
    vguard.check_image(PNG, post=vguard.ClaudeGuard(client=fb).post)
    assert fb.calls[0]["model"] == "claude-haiku-4-5"


def test_claude_finds_a_logo_and_the_picture_is_flagged(monkeypatch):
    fb = FakeBedrock(reply="```json\n" + json.dumps({"readable_text": ["FIZZ"], "logos_or_brands": ["Fizzwell"], "banned_imagery": []}) + "\n```")
    g = imagegen.guard_fn(["a bridge"], {}, post=ollama_down, claude=vguard.ClaudeGuard(client=fb).post)(PNG)
    assert g["checked"] and g["flagged"] and g["found"]["logos_or_brands"] == ["Fizzwell"] and "needs a person" in g["reason"]
    assert "a bridge" in fb.calls[0]["messages"][0]["content"][1]["text"]   # the banned imagery is asked about


@pytest.mark.parametrize("fb, why", [
    (FakeBedrock(boom=RuntimeError("ThrottlingException")), "failed (RuntimeError)"),   # Bedrock errors, throttling
    (FakeBedrock(boom=TimeoutError("read timed out")), "failed (TimeoutError)"),
])
def test_a_claude_check_that_errors_holds_the_picture(fb, why):
    g = imagegen.guard_fn([], {}, post=ollama_down, claude=vguard.ClaudeGuard(client=fb).post)(PNG)
    assert g["checked"] is False and g["flagged"] is True and g["by"] == "not checked"
    assert g["reason"].startswith("not checked: held for a person") and why in g["reason"] and "Connection refused" in g["reason"]


@pytest.mark.parametrize("reply, stop", [("I cannot tell.", "end_turn"), ("{}", "end_turn"), ("", "refusal"),
                                         (json.dumps({"readable_text": []}), "end_turn")])   # a missing key is not a clean bill
def test_an_unreadable_or_refused_answer_is_never_a_clean_bill(reply, stop):
    g = imagegen.guard_fn([], {}, post=ollama_down, claude=vguard.ClaudeGuard(client=FakeBedrock(reply=reply, stop=stop)).post)(PNG)
    assert g["flagged"] is True


def test_no_claude_available_holds_the_picture_and_a_sensitive_brief_says_so(monkeypatch):
    import brief_llm

    def no_client():
        raise KeyError("ANTHROPIC_API_KEY")
    monkeypatch.setattr(brief_llm, "_anthropic_client", no_client)
    g = imagegen.guard_fn([], {}, post=ollama_down, claude=vguard.ClaudeGuard().post)(PNG)
    assert g["checked"] is False and g["flagged"] is True and "is not available here (KeyError)" in g["reason"]
    s = imagegen.guard_fn([], {"applies": True}, post=ollama_down, claude=vguard.ClaudeGuard().post)(PNG)
    assert s["flagged"] and s["reason"].startswith("not checked on a sensitive brief: needs a person")


def test_the_suite_default_never_reaches_a_model_and_fails_closed():
    g = imagegen.guard_fn([], {}, post=ollama_down)(PNG)   # conftest: GUARD_CLAUDE cannot run here
    assert g["checked"] is False and g["flagged"] is True and "no model in the test suite" in g["reason"]


def test_a_reachable_ollama_is_used_first_and_claude_is_not_asked():
    fb = FakeBedrock()
    g = imagegen.guard_fn([], {}, post=ollama_clean, claude=vguard.ClaudeGuard(client=fb).post)(PNG)
    assert g["checked"] and not g["flagged"] and g["by"] == f"ollama:{vguard.MODEL}" and fb.calls == []


def test_the_mode_picks_the_checker(monkeypatch):
    fb = FakeBedrock()
    monkeypatch.setenv("NAPKIN_DECK_GUARD", "claude")   # Claude only: Ollama is not asked even when it is up
    asked = []
    g = imagegen.guard_fn([], {}, post=lambda u, b, timeout=0: asked.append(u) or ollama_clean(u, b), claude=vguard.ClaudeGuard(client=fb).post)(PNG)
    assert g["by"].startswith("claude:") and asked == [] and len(fb.calls) == 1
    monkeypatch.setenv("NAPKIN_DECK_GUARD", "local")   # Ollama only: down means held, Claude is not asked
    g = imagegen.guard_fn([], {}, post=ollama_down, claude=vguard.ClaudeGuard(client=fb).post)(PNG)
    assert g["flagged"] and not g["checked"] and len(fb.calls) == 1
    monkeypatch.setenv("NAPKIN_DECK_GUARD", "sometimes")
    with pytest.raises(imagegen.GenError):
        imagegen.guard_fn([], {})


def test_the_checker_is_recorded_on_the_deck_asset():
    from deck import images
    rec = images._asset_guard({"guard": {"checked": True, "flagged": False, "by": "claude:claude-haiku-5-5", "reason": "clean"}})
    assert rec["by"] == "claude:claude-haiku-5-5" and rec["checked"]
    assert images._asset_guard({"guard": {"checked": False, "flagged": True, "by": "not checked"}})["by"] == "not checked"
