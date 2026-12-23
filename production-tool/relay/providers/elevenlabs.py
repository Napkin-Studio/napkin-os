"""ElevenLabs: voices, effects, music, the word check and the voice changer (features/audio-elevenlabs.clan).

This adapter never calls ElevenLabs and never holds its key. submit() writes out the whole request and hands it to the
sound worker (relay/worker.py: a Lambda on AWS, a thread on a laptop); status() reads what the worker left in our store.
It is on only where a worker is: relay/handler.py (AUDIO_WORKER_FUNCTION) or relay/local.py (ELEVENLABS_API_KEY) calls
use_worker() before the registry loads. With none, the provider is not registered and sound says it is not set up yet.

Model ids, limits, prices, the output format and whether a line asks for its timing (an endpoint ending /with-timestamps)
come from contracts/capabilities/elevenlabs.json. model_id is always sent: the API's own defaults are older models.

    uv run python -m providers.elevenlabs check     # what the key can do: free, read-only calls; the key is never printed
"""

from __future__ import annotations

import json
import logging
import time
import uuid
from typing import Callable, Optional

import audio
import worker

from .types import (AssetResolver, CapabilityMissing, ProviderError, ProviderJob, ProviderOutput, Status, check_capabilities,
                    effective_sheet, load_sheet, prompt_max)

START_WITHIN_S = 300     # a request the worker has not started by then never runs (the Lambda event's own maximum age)
PAGE = 60                # library voices in one page
EXT = {"audio/mpeg": "mp3", "audio/wav": "wav", "audio/x-wav": "wav", "audio/mp4": "m4a", "video/mp4": "mp4"}
ALTERNATES: dict[str, set[str]] = {}   # one model an op; a sheet that offers more says so here too
WORKER: Optional[tuple[Callable[[dict], None], object]] = None


def use_worker(invoke: Callable[[dict], None] | None, blobs=None) -> None:
    """Where requests go and answers are read: (event -> None, started and not waited for; the store both sides share)."""
    global WORKER
    WORKER = (invoke, blobs) if invoke else None


def _set(d: dict) -> dict:
    return {k: v for k, v in d.items() if v is not None}


def spec_for(job: ProviderJob, sheet: dict, recording: Callable[[str], object]) -> dict:
    """The exact request, as the worker sends it. sheet: the op's own view (types.effective_sheet)."""
    op, s = sheet["ops"][job.op], job.sound or {}
    method, _, path = op["endpoint"].partition(" ")
    fmt = op.get("format")
    if "{voice_id}" in path:
        if not audio.VOICE_ID.fullmatch(s.get("voice") or ""):
            raise ProviderError("invalid_input", "Pick a voice for this line.")
        path = path.replace("{voice_id}", s["voice"])
    if (fmt or "").startswith("pcm") and job.op != "vo":
        raise CapabilityMissing(f"{job.op} cannot be asked for as raw PCM: how many channels it has is not stated")
    out = {"method": method, "path": path, "format": fmt, "respond": "audio", "query": {"output_format": fmt} if fmt else None}
    voice_settings = {"stability": s["stability"]} if s.get("stability") is not None else None
    if job.op == "vo":
        ids = s.get("previousIds") or None   # they win over the words before it, and the API drops those too
        out["json"] = _set({"text": job.prompt, "model_id": job.model, "seed": job.seed, "language_code": s.get("language"),
                            "voice_settings": voice_settings, "previous_request_ids": ids,
                            "previous_text": None if ids else s.get("previousText"), "next_text": s.get("nextText")})
        out["respond"] = "timed" if path.endswith("/with-timestamps") else "audio"
    elif job.op == "sfx":
        out["json"] = _set({"text": job.prompt, "model_id": job.model, "duration_seconds": job.duration_s, "loop": s.get("loop")})
    elif job.op == "music":
        out["json"] = {"prompt": job.prompt, "model_id": job.model, "music_length_ms": round((job.duration_s or 0) * 1000),
                       "force_instrumental": True}
    elif job.op in ("listen", "revoice"):
        ref = recording(s["recording"])
        out["file"] = {"field": "file" if job.op == "listen" else "audio", "url": ref.url, "name": f"recording.{EXT.get(ref.mime, 'bin')}",
                       "mime": ref.mime}
        if s.get("hear") is not None:
            # A recording a person uploaded (relay/hearing.py): who speaks, when, and the sounds; its language is found by
            # the listener, and the names go as keyterms so they are spelt right.
            out["form"] = _set({"model_id": job.model, "diarize": "true", "tag_audio_events": "true", "timestamps_granularity": "word",
                                "keyterms": s["hear"].get("names") or None})
            out["respond"] = "heard"
        elif job.op == "listen":
            # Numbers written as the script writes them, and no notes about noises among the words.
            digits = any(c.isdigit() for c in s.get("text") or "")
            out["form"] = _set({"model_id": job.model, "language_code": s.get("language"), "timestamps_granularity": "word",
                                "tag_audio_events": "false", "diarize": "false", "numbers_format": "digits" if digits else "words"})
            out["respond"] = "words"
        else:
            out["form"] = _set({"model_id": job.model, "voice_settings": json.dumps(voice_settings) if voice_settings else None,
                                "seed": str(job.seed) if job.seed is not None else None})
    elif job.op == "voices":
        q = s.get("voices") or {}
        find = {"search": q.get("search"), "gender": q.get("gender"), "age": q.get("age"), "accent": q.get("accent"),
                "language": q.get("language"), "use_cases": q.get("useCase")}
        if q.get("from") == "add":
            out.update(method="POST", path=f"/v1/voices/add/{q['ownerId']}/{q['voiceId']}", json={"new_name": q["name"]}, respond="added")
        elif q.get("from") == "library":
            out.update(path="/v1/shared-voices", query=_set({**find, "page_size": PAGE, "page": q.get("page")}), respond="library")
        else:
            out.update(query=_set({**find, "page_size": 100}), respond="voices")
    return _set(out)


class ElevenLabsProvider:
    name = "elevenlabs"

    def __init__(self, assets: AssetResolver, invoke: Callable[[dict], None], blobs, sheet: Optional[dict] = None, clock=time.time):
        self._assets, self._invoke, self._blobs, self._clock = assets, invoke, blobs, clock
        self._sheet = sheet or load_sheet("elevenlabs")

    def capabilities(self) -> dict:
        return self._sheet

    def submit(self, job: ProviderJob) -> str:
        sheet = effective_sheet(self._sheet, job.op, job.model)
        check_capabilities(sheet, job)
        limit = prompt_max(sheet, job.model)
        if limit and len(job.prompt) > limit:
            raise ProviderError("invalid_input", f"That is too long: {limit} characters at most.")
        spec = spec_for(job, sheet, self._assets)
        request_id = f"el_{uuid.uuid4().hex}"
        try:
            self._invoke({"requestId": request_id, "provider": self.name, "spec": spec, "notAfter": self._clock() + START_WITHIN_S})
        except Exception as e:  # the worker never took it: nothing was sent, so it may be tried again
            logging.getLogger("relay").error("the sound worker could not be started: %s", type(e).__name__)
            raise ProviderError("provider_unavailable", "Sound could not be started. Try again.", True, source="napkin") from None
        return request_id

    def status(self, request_id: str) -> Status:
        if not worker.REQUEST_ID.fullmatch(request_id or ""):
            return Status("failed", error=ProviderError("provider_failed", "unknown sound request", False))
        at = worker.paths(request_id)
        r = self._blobs.get_json(at["result"])
        if r is None:
            return Status("running" if self._blobs.exists(at["claim"]) else "queued")
        if not r.get("ok"):
            free = None if r.get("charged") else 0.0
            if r.get("code") == "cancelled":
                return Status("cancelled", cost_usd=free)
            return Status("failed", cost_usd=free,
                          error=ProviderError(r.get("code") or "provider_failed", r.get("message") or "ElevenLabs could not make this.",
                                              bool(r.get("retryable")), r.get("retryAfterS"), r.get("providerCode"), source=r.get("source")))
        outputs = [ProviderOutput(url=self._blobs.public_url(o["key"]), mime=o["mime"], duration_s=o.get("durationS"), size=o.get("bytes"))
                   for o in r.get("outputs") or []]
        credits = r.get("credits")
        return Status("done", outputs=outputs, facts=r.get("facts") or {}, credits=credits,
                      cost_usd=None if credits is None else round(credits * self._sheet["usdPerCredit"], 6))

    def cancel(self, request_id: str) -> None:
        """Before the worker starts it, it never runs; after, it finishes and is paid for."""
        if worker.REQUEST_ID.fullmatch(request_id or ""):
            self._blobs.put_json_if(worker.paths(request_id)["cancel"], {"at": self._clock()}, None)


def make():
    """The relay's registry entry (providers/__init__.py). KeyMissing with no worker: sound is not set up here."""
    from ._seam import Adapted, KeyMissing, Resolver
    if WORKER is None:
        raise KeyMissing("no sound worker (AUDIO_WORKER_FUNCTION on AWS, ELEVENLABS_API_KEY on a laptop)")
    return Adapted(ElevenLabsProvider(Resolver(), WORKER[0], WORKER[1]))


# ── the check command ───────────────────────────────────────────────────────

NEEDS = (("user_read", "read the plan and the credits left"), ("voices_read", "list the voices"),
         ("text_to_speech", "speak a line"), ("sound_generation", "make an effect"), ("music_generation", "make music"),
         ("speech_to_text", "check a take's words"), ("speech_to_speech", "put a recording in another voice"),
         ("add_voice_from_voice_library", "add a library voice when a person picks one"))
UNTESTED = {"add_voice_from_voice_library": "not tested, a test would change the account"}


def check(key: str | None, client=None) -> list[str]:
    """What a key can do, from three free GETs. A permission no free call can show is said to be not tested. The key, the
    account's name and its email are never in the lines."""
    import httpx
    if not key:
        return [f"{audio.NOT_SET_UP} Set ELEVENLABS_API_KEY."]
    own = client or httpx.Client(timeout=20)
    lines: list[str] = []
    known: dict[str, str] = {}

    def get(path: str, permission: str | None = None, **params):
        try:
            r = own.get(worker.BASE + path, params=params, headers={"xi-api-key": key})
            if r.status_code == 200:
                if permission:
                    known[permission] = "yes"
                return r.json()
        except (httpx.HTTPError, ValueError) as e:
            lines.append(f"{path}: no answer we could read ({type(e).__name__})")
            return None
        why = worker.refusal(r.status_code, r.content, r.headers).body
        if permission and r.status_code in (401, 403):
            known[permission] = "no"
        lines.append(f"{path}: {r.status_code} {why.get('providerCode', '')}. {why['message']}".replace(key, "(key)"))
        return None

    plan = get("/v1/user/subscription", "user_read")
    if plan:
        used, limit = plan.get("character_count") or 0, plan.get("character_limit") or 0
        reset = plan.get("next_character_count_reset_unix")
        lines.append(f"Plan: {plan.get('tier')} ({plan.get('status')})")
        lines.append(f"Credits left: {max(0, limit - used)} of {limit}" + (time.strftime(", reset on %Y-%m-%d", time.gmtime(reset)) if reset else ""))
        lines.append(f"Voice places used: {plan.get('voice_slots_used')} of {plan.get('voice_limit')}")
    voices = get("/v2/voices", "voices_read", page_size=100, include_total_count="true")
    if voices:
        listed = voices.get("voices") or []
        ready = sum(v.get("category") == "premade" for v in listed)
        lines.append(f"Voices: {voices.get('total_count', len(listed))} ({ready} ready-made among the first {len(listed)})")
    models = get("/v1/models")
    if isinstance(models, list):
        speaks = load_sheet("elevenlabs")["ops"]["vo"]["model"]
        offered = speaks in {m.get("model_id") for m in models if isinstance(m, dict)}
        lines.append(f"{speaks}: {'offered to this key' if offered else 'NOT in the list of models for this key'}")
    lines.append("Permissions:")
    lines += [f"  {p}: {known.get(p) or UNTESTED.get(p, 'not tested, a test would cost credits')} ({what})" for p, what in NEEDS]
    return lines


def main(argv: list[str] | None = None) -> int:
    import argparse
    import os
    ap = argparse.ArgumentParser(prog="python -m providers.elevenlabs")
    ap.add_argument("cmd", choices=["check"])
    ap.parse_args(argv)
    logging.getLogger("httpx").setLevel(logging.WARNING)
    key = worker.usable(os.environ.get("ELEVENLABS_API_KEY"))
    print("\n".join(check(key)))
    return 0 if key else 1


if __name__ == "__main__":
    raise SystemExit(main())
