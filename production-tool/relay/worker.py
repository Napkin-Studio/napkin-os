"""The sound worker (features/audio-elevenlabs.clan): the only part of the tool that holds ElevenLabs' key.

A speech or music call can outlast the relay's own request, so the relay never makes one. It hands the worker a finished
request and reads the answer from our store:

  invoke {requestId, provider, spec, notAfter}
  work/<requestId>/claim.json    written first, only if absent: a request runs once, whatever is delivered twice
  work/<requestId>/cancel.json   written by the relay: a request not yet started never runs
  work/<requestId>/result.json   always written: {ok, outputs[{key, sha256, mime, durationS, bytes}], facts, credits, headers}
                                 or {ok: false, code, message, retryable, source, providerCode, retryAfterS, charged}

spec = {method, path, query?, json?, form?, file? {field, url, name, mime}, respond, format?}
  respond  audio: the body is the sound. timed: JSON with the sound in base64 and its character timing. words: a
           transcript. heard: a recording's turns, with who speaks and its sounds (hearing.py). voices, library: a list of voices. added: a voice added to the account.

On AWS this is its own async Lambda (handler), with its own secret; on a laptop relay/local.py runs it in a thread. The
key is read at each run, so taking it away stops sound at once. It is sent to ElevenLabs only, and is never logged, never
in an event, never in a result. Only the calls in CALLS may be made with it.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import json
import logging
import os
import re
import time
from typing import Callable

import httpx

import audio
import hearing

log = logging.getLogger("relay.worker")

BASE = "https://api.elevenlabs.io"
_ID = r"[A-Za-z0-9_-]{1,160}"
CALLS = [re.compile(p) for p in (
    rf"POST /v1/text-to-speech/{_ID}(/with-timestamps)?", r"POST /v1/sound-generation", r"POST /v1/music",
    r"POST /v1/speech-to-text", rf"POST /v1/voice-changer/{_ID}", r"GET /v2/voices", r"GET /v1/shared-voices",
    rf"POST /v1/voices/add/{_ID}/{_ID}")]
REQUEST_ID = re.compile(r"el_[0-9a-f]{32}")
ATTEMPTS = 4             # one call and up to three more after a 429
RESERVE_S = 20.0         # of the Lambda's time, kept for the result
CALL_S = 600.0           # the longest a request may take, waits included
WAIT_MAX_S = 30.0
FILE_MAX = 50 * 1024 * 1024
HEADERS = ("request-id", "character-cost", "song-id", "current-concurrent-requests", "maximum-concurrent-requests")
MIMES = {"mp3": "audio/mpeg", "wav": "audio/wav", "pcm": "audio/wav"}


class Failed(Exception):
    """A call that did not work, as the job will say it. charged: whether the provider may have billed it."""

    def __init__(self, code: str, message: str, *, retryable: bool = False, source: str = "provider",
                 provider_code: str | None = None, retry_after_s: int | None = None, charged: bool = False):
        super().__init__(message)
        self.body = {"ok": False, "code": code, "message": message, "retryable": retryable, "source": source, "charged": charged,
                     **({"providerCode": provider_code[:80]} if provider_code else {}),
                     **({"retryAfterS": retry_after_s} if retry_after_s is not None else {})}


def paths(request_id: str) -> dict[str, str]:
    return {k: f"work/{request_id}/{k}.json" for k in ("claim", "cancel", "result")}


def _detail(body: bytes) -> dict:
    """ElevenLabs' error: {detail: {type, code, message, status}}, or detail as a list (a 422) or a string."""
    try:
        d = json.loads(body).get("detail")
    except (ValueError, AttributeError):
        return {}
    if isinstance(d, dict):
        return d
    if isinstance(d, list) and d and isinstance(d[0], dict):
        where = ".".join(str(x) for x in d[0].get("loc") or [] if x != "body")
        return {"code": "validation_error", "message": f"{where}: {d[0].get('msg', '')}".strip(": ")}
    return {"message": d} if isinstance(d, str) else {}


def refusal(status: int, body: bytes, headers) -> Failed:
    """An ElevenLabs refusal on our own error codes, in words a person can act on. Its message is quoted, cut short, only
    where it is about the request."""
    d = _detail(body)
    code = str(d.get("code") or d.get("status") or status)
    said = re.sub(r"\s+", " ", str(d.get("message") or "")).strip()[:200]
    kind = f"{d.get('type') or ''} {code} {d.get('status') or ''}".lower()
    kw = {"provider_code": code}
    if "missing_permissions" in kind:
        return Failed("provider_unavailable", f"The sound key is not allowed to do this yet. {said}".strip(), **kw)
    if status == 402 or "quota_exceeded" in kind or "insufficient" in kind:
        return Failed("provider_unavailable", "ElevenLabs says the account cannot pay for this: it is out of credits, or its plan does not include it.", **kw)
    if status == 401:
        return Failed("provider_unavailable", "ElevenLabs did not accept the sound key.", **kw)
    if any(w in kind for w in ("moderat", "safety", "content_policy", "terms_of_service", "prohibited", "bad_prompt", "copyright")):
        return Failed("moderated", f"ElevenLabs refused these words. {said}".strip(), source="input", **kw)
    if status == 403:
        return Failed("provider_unavailable", f"The ElevenLabs plan does not allow this. {said}".strip(), **kw)
    if status == 404:
        return Failed("invalid_input", "That voice is no longer there. Pick another voice.", source="input", **kw)
    if status == 429:
        return Failed("provider_unavailable", "ElevenLabs is busy. Try again in a minute.", retryable=True,
                      retry_after_s=_retry_after(headers), **kw)
    if status >= 500:
        return Failed("provider_failed", "ElevenLabs had a problem making this. Try again.", retryable=True, **kw)
    return Failed("invalid_input", f"ElevenLabs could not take this. {said}".strip(), source="input", **kw)


def _retry_after(headers) -> int | None:
    try:
        return max(1, min(600, int(float(headers.get("retry-after")))))
    except (TypeError, ValueError):
        return None


def _number(value) -> float | None:
    try:
        n = float(value)
    except (TypeError, ValueError):
        return None
    return n if 0 <= n < float("inf") else None


def _keep(data: bytes, fmt: str | None, put) -> dict:
    """One sound in our store under its own hash; raw PCM (one channel) becomes a WAV."""
    if not data:
        raise Failed("provider_failed", "ElevenLabs sent back an empty sound. Try again.", retryable=True, charged=True)
    kind, _, rest = (fmt or "mp3_44100_128").partition("_")
    if kind == "pcm":
        data = audio.wav(data, int(rest.split("_")[0]))
    mime = MIMES.get(kind, "application/octet-stream")
    sha = "sha256:" + hashlib.sha256(data).hexdigest()
    put(f"out/{sha}", data, mime)
    out = {"key": f"out/{sha}", "sha256": sha, "mime": mime, "bytes": len(data)}
    seconds = audio.length_s(data)
    return {**out, "durationS": seconds} if seconds else out


def _voice(v: dict, library: bool) -> dict | None:
    if not isinstance(v, dict) or not audio.VOICE_ID.fullmatch(str(v.get("voice_id") or "")):
        return None
    labels = v if library else (v.get("labels") if isinstance(v.get("labels"), dict) else {})
    preview = str(v.get("preview_url") or "")
    out = {"id": v["voice_id"], "name": str(v.get("name") or "Voice")[:120],
           "about": str(v.get("description") or labels.get("descriptive") or "")[:500],
           "kind": "library" if library else ("ready" if v.get("category") == "premade" else "own"),
           "gender": str(labels.get("gender") or "")[:40], "age": str(labels.get("age") or "")[:40],
           "accent": str(labels.get("accent") or "")[:60], "language": str(labels.get("language") or "")[:40],
           "useCase": str(labels.get("use_case") or "")[:80],
           "previewUrl": preview if preview.startswith("https://") and len(preview) <= 2000 else "",
           "ownerId": str(v.get("public_owner_id") or "")[:160] if library else ""}
    return {k: x for k, x in out.items() if x}


def read(spec: dict, r: httpx.Response, put) -> tuple[list[dict], dict]:
    """(outputs, facts) of an answer that worked. A line with no timing is still a line: no wordTimes."""
    how = spec["respond"]
    facts: dict = {}
    if r.headers.get("request-id"):
        facts["providerId"] = r.headers["request-id"][:200]
    if how == "audio":
        return [_keep(r.content, spec.get("format"), put)], facts
    try:
        body = r.json()
        if not isinstance(body, dict):
            raise ValueError("not an object")
        if how == "timed":
            data = base64.b64decode(body["audio_base64"], validate=True)
            times = audio.word_times(body.get("alignment"))
            sound = _keep(data, spec.get("format"), put)
            return [sound], {**facts, **({"wordTimes": times} if times else {})}
        if how == "words":
            said = [w for w in body.get("words") or [] if isinstance(w, dict) and w.get("type", "word") == "word"]
            times = [{"text": str(w.get("text") or "")[:200], "fromS": round(float(w["start"]), 3), "toS": round(float(w["end"]), 3)}
                     for w in said if _number(w.get("start")) is not None and _number(w.get("end")) is not None]
            return [], {**facts, "heard": str(body.get("text") or "")[:8000], **({"wordTimes": times[:2000]} if times else {})}
        if how == "heard":
            return [], {**facts, **hearing.heard_words(body)}
        if how == "added":
            return [], {**facts, "voiceId": str(body["voice_id"])}
        found = [x for x in (_voice(v, how == "library") for v in (body.get("voices") or [])[:200]) if x]
        return [], {**facts, "voices": {"items": found, "more": bool(body.get("has_more"))}}
    except (KeyError, TypeError, ValueError, binascii.Error):
        raise Failed("provider_failed", "ElevenLabs answered in a way we could not read. Try again.", retryable=True, charged=True) from None


def call(spec: dict, key: str, *, client: httpx.Client, fetch, left: Callable[[], float], sleep) -> httpx.Response:
    """The one HTTP call, made again after a 429 (its Retry-After, else 2, 4, 8 s) while there is time."""
    kw: dict = {"params": spec.get("query") or None}
    if spec.get("json") is not None:
        kw["json"] = spec["json"]
    if spec.get("file"):
        f = spec["file"]
        try:
            data = fetch(f["url"])
        except Exception as e:
            raise Failed("internal", f"The recording could not be read ({type(e).__name__}). Try again.", retryable=True, source="napkin") from None
        if len(data) > FILE_MAX:
            raise Failed("invalid_input", "This recording is too big to send.", source="input")
        kw["files"] = {f["field"]: (f["name"], data, f["mime"])}
        kw["data"] = spec.get("form") or {}
    for attempt in range(1, ATTEMPTS + 1):
        room = left()
        if room < 1:
            raise Failed("timeout", "This sound took too long to make. Try again.", retryable=True)
        try:
            r = client.request(spec["method"], BASE + spec["path"], headers={"xi-api-key": key},
                               timeout=httpx.Timeout(room, connect=min(10.0, room)), follow_redirects=False, **kw)
        except (httpx.ConnectError, httpx.ConnectTimeout):
            raise Failed("provider_unavailable", "ElevenLabs could not be reached. Try again.", retryable=True, source="network") from None
        except httpx.TimeoutException:
            raise Failed("timeout", "This sound took too long to make. Try again.", retryable=True, charged=True) from None
        except httpx.HTTPError as e:
            raise Failed("provider_failed", f"The connection to ElevenLabs broke ({type(e).__name__}). Try again.", retryable=True,
                         source="network", charged=True) from None
        if r.status_code == 200:
            return r
        wait = _retry_after(r.headers) or 2 ** attempt
        if r.status_code != 429 or attempt == ATTEMPTS or wait > WAIT_MAX_S or wait + 1 > left():
            raise refusal(r.status_code, r.content, r.headers)
        log.info(json.dumps({"kind": "sound_wait", "attempt": attempt, "waitS": wait}))
        sleep(wait)
    raise AssertionError("unreachable")


def run(event: dict, *, blobs, key: Callable[[], str | None], fetch: Callable[[str], bytes], client: httpx.Client | None = None,
        clock=time.time, sleep=time.sleep, remaining_s: Callable[[], float] | None = None) -> dict | None:
    """One request, once. None when it was claimed before; else the result it wrote."""
    rid, spec = str(event.get("requestId") or ""), event.get("spec") or {}
    if not REQUEST_ID.fullmatch(rid):
        raise ValueError("bad request id")
    at = paths(rid)
    if not blobs.put_json_if(at["claim"], {"at": clock()}, None):
        return None
    started = clock()

    def left() -> float:
        mine = CALL_S - (clock() - started)
        return mine if remaining_s is None else min(mine, remaining_s() - RESERVE_S)

    try:
        if clock() > float(event.get("notAfter") or 0):
            raise Failed("timeout", "This sound waited too long to start. Try again.", retryable=True)
        if blobs.get_json(at["cancel"]) is not None:
            raise Failed("cancelled", "Cancelled.", source="input")
        if not any(p.fullmatch(f"{spec.get('method')} {spec.get('path')}") for p in CALLS):
            raise Failed("internal", "This is not a sound call the worker makes.", source="napkin")
        secret = key()
        if not secret:
            raise Failed("provider_unavailable", audio.NOT_SET_UP, source="napkin", provider_code="no_key")
        own = client or httpx.Client()
        try:
            r = call(spec, secret, client=own, fetch=fetch, left=left, sleep=sleep)
        finally:
            if client is None:
                own.close()
        outputs, facts = read(spec, r, blobs.put)
        result = {"ok": True, "outputs": outputs, "facts": facts, "headers": {h: r.headers[h][:200] for h in HEADERS if h in r.headers}}
        credits = _number(r.headers.get("character-cost"))
        if credits is not None:
            result["credits"] = credits
    except Failed as e:
        result = e.body
    except Exception as e:  # a bug, or our own store: the job must still hear about it
        log.error(json.dumps({"kind": "sound_error", "requestId": rid, "error": type(e).__name__}))
        result = Failed("internal", f"This sound could not be finished ({type(e).__name__}). Try again.", retryable=True,
                        source="napkin", charged=True).body
    result["tookS"] = round(clock() - started, 2)
    blobs.put(at["result"], json.dumps(result, ensure_ascii=False).encode(), "application/json")
    log.info(json.dumps({"kind": "sound_call", "requestId": rid, "call": re.sub(r"/[A-Za-z0-9]{16,}", "/{id}", str(spec.get("path"))),
                         "ok": result["ok"], "code": result.get("code"), "providerCode": result.get("providerCode"),
                         "credits": result.get("credits"), "tookS": result["tookS"]}))
    return result


# ── AWS ─────────────────────────────────────────────────────────────────────

def usable(value: str | None) -> str | None:
    """A key, or None for an empty one or the PLACEHOLDER that turns sound off."""
    value = (value or "").strip()
    return None if not value or value == "PLACEHOLDER" else value


def handler(event, context):
    """The Lambda (infra/envs/hackathon/worker.tf): BUCKET and SECRET_ARN. Invoked by the relay only, asynchronously."""
    import boto3

    from blobs import S3Blobs, http_fetch, s3_client

    logging.getLogger().setLevel(logging.INFO)
    logging.getLogger("httpx").setLevel(logging.WARNING)

    def key() -> str | None:
        try:
            got = boto3.client("secretsmanager").get_secret_value(SecretId=os.environ["SECRET_ARN"])
        except Exception as e:  # no value put yet, or no access: sound is not set up
            log.warning(json.dumps({"kind": "sound_key", "error": type(e).__name__}))
            return None
        return usable(got.get("SecretString"))

    # A recording is read by its public address, as Runway reads one: the worker's role reads only its own work/.
    result = run(event, blobs=S3Blobs(os.environ["BUCKET"], "https://worker.invalid", client=s3_client()), key=key, fetch=http_fetch,
                 remaining_s=lambda: context.get_remaining_time_in_millis() / 1000)
    return {"ok": bool(result and result["ok"]), "ran": result is not None}
