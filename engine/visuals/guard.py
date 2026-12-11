"""The guard check on a saved frame: a vision model lists any readable text, logos or brand names, and any banned imagery for a
safe-messaging category. A frame that fails is FLAGGED ("needs a person"), never silently used. If the model cannot be reached the
check answers "not checked" with the reason; each caller decides what an unchecked frame means (the Deck Maker holds it, fail closed).
Real precedent: a real brand's logo slipped into a frame that said no brand names.

Two checkers ask the same question and are read by the same fail-closed rules (``check_image``):
* the local one, a vision model on this machine (Ollama, ``_post``);
* ``ClaudeGuard``: Claude Haiku looking at the picture, through brief_llm's Anthropic client (Claude in Amazon Bedrock with the task
  role when NAPKIN_MODEL_API=bedrock, as every other model step). Its ``post`` answers in the Ollama reply shape and raises
  ``GuardUnavailable`` (an OSError) when the call cannot be made or fails, so ``check_image`` answers ``checked: False``. Nothing here
  ever turns a failure into a clean bill."""
from __future__ import annotations

import base64
import json
import os
import urllib.error
import urllib.request

OLLAMA = "http://127.0.0.1:11434/api/chat"
MODEL = "qwen3.5:9b"
QUESTION = ("Look at this image. List any readable text, logos or brand names visible anywhere in it (signs, labels, packaging, "
            "clothing, screens). Answer with JSON only: {\"readable_text\": [strings], \"logos_or_brands\": [strings]}. "
            "Use empty lists when there are none.")


def _post(url: str, body: dict, timeout: float = 180.0) -> dict:
    req = urllib.request.Request(url, data=json.dumps(body).encode(), headers={"Content-Type": "application/json"}, method="POST")
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read())


def _items(v) -> list[str]:
    if not v:
        return []
    return [str(x) for x in (v if isinstance(v, list) else [v]) if str(x).strip() and str(x).strip().lower() not in ("none", "n/a")]


def check_image(png: bytes, banned: list[str] | None = None, post=_post, url: str = OLLAMA, model: str = MODEL, name: str = "Ollama") -> dict:
    """Returns {checked, flagged, found, reason}. ``post`` is injectable so tests run with a fake Ollama. ``name`` is the checker the reason names;
    an error that carries its own ``reason`` (the cloud check's) is quoted as it is."""
    q = QUESTION
    if banned:
        q = q.replace("{\"readable_text\"", "{\"banned_imagery\": [strings], \"readable_text\"") + " Also list any of these if shown: " + ", ".join(banned) + "."
    body = {"model": model, "stream": False, "think": False, "format": "json",
            "messages": [{"role": "user", "content": q, "images": [base64.b64encode(png).decode()]}]}
    try:
        reply = post(url, body)
    except (urllib.error.URLError, ConnectionError, TimeoutError, OSError) as e:
        return {"checked": False, "flagged": False, "found": {}, "reason": getattr(e, "reason", None) if isinstance(getattr(e, "reason", None), str) else f"skipped: {name} not reachable ({type(e).__name__})"}
    except ValueError:                                  # the checker answered with something that is not JSON
        return {"checked": False, "flagged": False, "found": {}, "reason": f"skipped: {name}'s answer was not JSON"}
    text = ((reply or {}).get("message") or {}).get("content") or ""
    unreadable = {"checked": True, "flagged": True, "found": {}, "reason": "the vision model's reply was not readable: needs a person"}
    try:
        got = json.loads(text)
    except ValueError:
        return unreadable
    # fail closed: a reply that does not answer every question asked ({} or a chatty object) is NOT a clean bill
    want = ["readable_text", "logos_or_brands"] + (["banned_imagery"] if banned else [])
    if not isinstance(got, dict) or any(k not in got for k in want):
        return unreadable
    found = {k: _items(got.get(k)) for k in ("readable_text", "logos_or_brands", "banned_imagery")}
    found = {k: v for k, v in found.items() if v}
    return {"checked": True, "flagged": bool(found), "found": found,
            "reason": "needs a person: " + "; ".join(f"{k.replace('_', ' ')}: {', '.join(v)}" for k, v in found.items()) if found else "clean"}


# ---------------------------------------------------------------------------------------------------------- the Claude check

#: The latest Haiku (engine/prices.json prices it; server/napkin/model_routes.py maps it to its Bedrock inference profile).
#: NAPKIN_GUARD_MODEL overrides it (for example claude-haiku-4-5) without a code change.
CLAUDE_MODEL = "claude-haiku-5-5"
CLAUDE_NAME = "the Claude vision check"
CLAUDE_MAX_TOKENS = 600
CLAUDE_TIMEOUT = 60.0
CLAUDE_SYSTEM = "You check one picture for a safety review. Answer with JSON only, exactly the keys asked for, and no other words."


class GuardUnavailable(OSError):
    """The Claude check could not be made. ``reason`` is the sentence the held picture carries (check_image quotes it)."""

    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


def _media_type(data: bytes) -> str:
    if data[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return "image/png"


def _json_text(text: str) -> str:
    """The JSON object in a reply: a fence or a line of prose around it is dropped (the reading rules stay in check_image)."""
    t = (text or "").strip()
    a, b = t.find("{"), t.rfind("}")
    return t[a:b + 1] if 0 <= a < b else t


class ClaudeGuard:
    """``ClaudeGuard().post`` is the ``post(url, body)`` ``check_image`` takes: one Claude vision call per picture. ``client`` is
    injectable (tests pass a fake; no test reaches a model). ``calls`` keeps each call's model and token counts for the caller's record."""

    name = CLAUDE_NAME

    def __init__(self, client=None, model: str | None = None, timeout: float = CLAUDE_TIMEOUT):
        self._client = client
        self.model = model or os.environ.get("NAPKIN_GUARD_MODEL", "").strip() or CLAUDE_MODEL
        self.timeout = timeout
        self.calls: list[dict] = []

    @property
    def by(self) -> str:
        return f"claude:{self.model}"

    def client(self):
        if self._client is not None:
            return self._client
        try:
            import brief_llm   # noqa: PLC0415
            c = brief_llm._anthropic_client()
        except Exception as e:   # noqa: BLE001 - no SDK, no key, no credentials: the picture is held, not a crash
            raise GuardUnavailable(f"skipped: {CLAUDE_NAME} is not available here ({type(e).__name__})") from e
        wo = getattr(c, "with_options", None)
        return wo(timeout=self.timeout, max_retries=1) if callable(wo) else c

    def post(self, _url: str, body: dict) -> dict:
        msg = (body.get("messages") or [{}])[0]
        question, image = msg.get("content") or "", (msg.get("images") or [""])[0]
        if not image:
            raise GuardUnavailable(f"skipped: {CLAUDE_NAME} was given no picture")
        client = self.client()
        try:
            r = client.messages.create(
                model=self.model, max_tokens=CLAUDE_MAX_TOKENS, system=CLAUDE_SYSTEM, thinking={"type": "disabled"},
                messages=[{"role": "user", "content": [
                    {"type": "image", "source": {"type": "base64", "media_type": _media_type(base64.b64decode(image)), "data": image}},
                    {"type": "text", "text": question}]}])
        except Exception as e:   # noqa: BLE001 - Bedrock errors, throttling, timeouts, refusals at the door: all fail closed
            raise GuardUnavailable(f"skipped: {CLAUDE_NAME} failed ({type(e).__name__})") from e
        u = getattr(r, "usage", None)
        self.calls.append({"model": self.model, "input_tokens": int(getattr(u, "input_tokens", 0) or 0),
                           "output_tokens": int(getattr(u, "output_tokens", 0) or 0)})
        if getattr(r, "stop_reason", None) == "refusal":
            return {"message": {"content": ""}}   # no answer is not a clean bill: check_image reads it as unreadable and flags it
        text = "".join(getattr(b, "text", "") or "" for b in (getattr(r, "content", None) or []) if getattr(b, "type", None) == "text")
        return {"message": {"content": _json_text(text)}}
