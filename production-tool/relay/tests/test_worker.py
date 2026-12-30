"""The sound worker and its adapter (relay/worker.py, providers/elevenlabs.py; features/audio-elevenlabs.clan), against a
mocked ElevenLabs: the exact requests, every answer and refusal, once-only runs, and a key that goes to ElevenLabs and
nowhere else. No network and no paid call."""

from __future__ import annotations

import base64
import json
import logging

import httpx
import pytest

import audio
import worker
from conftest import CDN, FakeBlobs, asset
from providers import elevenlabs
from providers.types import AssetRef, CapabilityMissing, ProviderError, ProviderJob, load_sheet

KEY = "sk_" + "t3stk3y" * 5
VOICE = "voice1ABCdef2GHIjkl3"
REC = asset(7, "audio/mpeg")


class Bench:
    """The adapter, the worker run in place, and ElevenLabs as a function."""

    def __init__(self, answer, *, hold: bool = False, key: str | None = KEY):
        self.blobs, self.answer, self.hold, self.key = FakeBlobs(), answer, hold, key
        self.calls: list[httpx.Request] = []
        self.events: list[dict] = []
        self.slept: list[float] = []
        self.now = 1_000_000.0
        self.client = httpx.Client(transport=httpx.MockTransport(self._http))
        self.blobs.remote[REC["url"]] = b"a recording"
        self.p = elevenlabs.ElevenLabsProvider(lambda sha: AssetRef(sha, REC["url"], REC["mime"]), self._invoke, self.blobs, clock=lambda: self.now)

    def _http(self, request):
        request.read()
        self.calls.append(request)
        return self.answer(request) if callable(self.answer) else self.answer

    def _invoke(self, event):
        self.events.append(event)
        if not self.hold:
            self.run(event)

    def run(self, event=None, **kw):
        return worker.run(event or self.events[-1], blobs=self.blobs, key=lambda: self.key, fetch=self.blobs.fetch, client=self.client,
                          clock=lambda: self.now, sleep=self.slept.append, **kw)

    def go(self, op, prompt="", *, model=None, duration_s=None, seed=None, **sound):
        job = ProviderJob(op=op, provider="elevenlabs", model=model or load_sheet("elevenlabs")["ops"][op]["model"], prompt=prompt, duration_s=duration_s, seed=seed, sound=sound)
        return self.p.submit(job)

    def body(self, i=-1):
        return json.loads(self.calls[i].content)


def timed(text="Hi you", **headers):
    n = len(text)
    return httpx.Response(200, json={"audio_base64": base64.b64encode(audio.tone(1.0)).decode(), "alignment": {
        "characters": list(text), "character_start_times_seconds": [i / 10 for i in range(n)],
        "character_end_times_seconds": [(i + 1) / 10 for i in range(n)]}},
        headers={"character-cost": "6", "request-id": "req_abc", **headers})


def sound(**headers):
    return httpx.Response(200, content=audio.tone(2.0), headers={"character-cost": "40", "request-id": "req_x", **headers})


def error(status, code="", message="", type="", **headers):
    return httpx.Response(status, json={"detail": {"type": type, "code": code, "message": message}}, headers=headers)


# ── the requests ────────────────────────────────────────────────────────────

def test_a_line_is_sent_as_written_and_comes_back_with_its_words_timed_and_its_credits():
    b = Bench(timed("[dry] Hi you"))
    rid = b.go("vo", "[dry] Hi you", voice=VOICE, stability=0.4, language="en", previousText="Before.", nextText="After.", seed=None)
    r = b.calls[0]
    assert (r.method, r.url.path) == ("POST", f"/v1/text-to-speech/{VOICE}/with-timestamps")
    assert r.url.params["output_format"] == "mp3_44100_128" and r.headers["xi-api-key"] == KEY
    assert b.body() == {"text": "[dry] Hi you", "model_id": "eleven_v4", "voice_settings": {"stability": 0.4}, "language_code": "en",
                        "previous_text": "Before.", "next_text": "After."}
    st = b.p.status(rid)
    assert st.state == "done" and st.credits == 6 and st.cost_usd == pytest.approx(6 * 0.00008)
    assert [w["text"] for w in st.facts["wordTimes"]] == ["Hi", "you"] and st.facts["providerId"] == "req_abc"
    (o,) = st.outputs
    assert o.url.startswith(f"{CDN}/out/sha256:") and o.duration_s == 1.0 and o.size == len(b.blobs.objects[o.url[len(CDN) + 1:]][0])


@pytest.mark.parametrize("alignment", [None, {}, {"characters": ["a"]}, {"characters": ["a"], "character_start_times_seconds": ["x"], "character_end_times_seconds": [1]}])
def test_a_line_whose_timing_is_missing_or_broken_still_lands_with_no_word_times(alignment):
    b = Bench(httpx.Response(200, json={"audio_base64": base64.b64encode(audio.tone(1.0)).decode(), "alignment": alignment}))
    st = b.p.status(b.go("vo", "a", voice=VOICE))
    assert st.state == "done" and len(st.outputs) == 1 and "wordTimes" not in st.facts
    assert st.credits is None and st.cost_usd is None  # nothing said: the estimate stands


def test_earlier_takes_win_over_the_words_before():
    b = Bench(timed())
    b.go("vo", "Hi you", voice=VOICE, previousIds=["req_1"], previousText="Before.")
    assert b.body()["previous_request_ids"] == ["req_1"] and "previous_text" not in b.body()


def test_an_effect_music_a_word_check_and_a_new_voice_are_asked_for_as_their_pages_say():
    b = Bench(lambda r: sound())
    b.go("sfx", "A kettle clicks off", duration_s=2.5, loop=True)
    assert b.calls[-1].url.path == "/v1/sound-generation"
    assert b.body() == {"text": "A kettle clicks off", "model_id": "eleven_text_to_sound_v3", "duration_seconds": 2.5, "loop": True}
    b.go("music", "Slow warm piano", duration_s=30)
    assert b.calls[-1].url.path == "/v1/music"
    assert b.body() == {"prompt": "Slow warm piano", "model_id": "music_v2_5", "music_length_ms": 30000, "force_instrumental": True}
    b.go("revoice", voice=VOICE, stability=0.5, recording=REC["sha256"], seed=3)
    form = b.calls[-1].content.decode("latin-1")
    assert b.calls[-1].url.path == f"/v1/voice-changer/{VOICE}"
    assert 'name="audio"; filename="recording.mp3"' in form and "a recording" in form and "eleven_voice_changer_v2" in form and '{"stability": 0.5}' in form

    b.answer = httpx.Response(200, json={"text": "Open at 7", "words": [
        {"text": "Open", "start": 0.1, "end": 0.4, "type": "word"}, {"text": " ", "start": 0.4, "end": 0.5, "type": "spacing"},
        {"text": "7", "start": 0.6, "end": 0.9, "type": "word"}]})
    st = b.p.status(b.go("listen", text="Open at 7", recording=REC["sha256"]))
    form = b.calls[-1].content.decode("latin-1")
    assert b.calls[-1].url.path == "/v1/speech-to-text" and 'name="file"' in form and "scribe_v3" in form
    assert form.split('name="numbers_format"')[1].split("--")[0].split() == ["digits"]
    assert st.facts["heard"] == "Open at 7" and [w["text"] for w in st.facts["wordTimes"]] == ["Open", "7"] and st.outputs == []


def test_the_voice_lists_and_adding_one():
    b = Bench(httpx.Response(200, json={"has_more": True, "voices": [
        {"voice_id": "v_ready", "name": "Ash", "category": "premade", "labels": {"gender": "female", "accent": "irish"}, "preview_url": "https://x.test/a.mp3"},
        {"voice_id": "v_made", "name": "Ours", "category": "generated"}, {"voice_id": "bad id!", "name": "No"}]}))
    st = b.p.status(b.go("voices", voices={"from": "own", "search": "ash"}))
    assert b.calls[-1].url.path == "/v2/voices" and b.calls[-1].url.params["search"] == "ash" and b.calls[-1].method == "GET"
    assert [(v["id"], v["kind"]) for v in st.facts["voices"]["items"]] == [("v_ready", "ready"), ("v_made", "own")]
    b.answer = httpx.Response(200, json={"has_more": False, "voices": [
        {"voice_id": "v_lib", "public_owner_id": "own1", "name": "Elm", "accent": "scottish", "preview_url": "javascript:x"}]})
    st = b.p.status(b.go("voices", voices={"from": "library", "accent": "scottish", "page": 2}))
    assert b.calls[-1].url.path == "/v1/shared-voices" and b.calls[-1].url.params["page"] == "2"
    assert st.facts["voices"] == {"items": [{"id": "v_lib", "name": "Elm", "kind": "library", "accent": "scottish", "ownerId": "own1"}], "more": False}
    b.answer = httpx.Response(200, json={"voice_id": "v_new"})
    st = b.p.status(b.go("voices", voices={"from": "add", "voiceId": "v_lib", "ownerId": "own1", "name": "Our Elm"}))
    assert (b.calls[-1].method, b.calls[-1].url.path, b.body()) == ("POST", "/v1/voices/add/own1/v_lib", {"new_name": "Our Elm"})
    assert st.facts["voiceId"] == "v_new"


def test_what_the_sheet_rules_out_is_refused_before_the_worker_is_started():
    b = Bench(timed())
    for op, kw, exc in [("sfx", {"duration_s": 31}, CapabilityMissing), ("music", {"duration_s": 2}, CapabilityMissing),
                        ("vo", {"voice": "../x"}, ProviderError), ("vo", {}, ProviderError)]:
        with pytest.raises(exc):
            b.go(op, "x", **kw)
    assert b.events == [] and b.calls == []


# ── refusals ────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("response, code, retryable, words", [
    (error(401, "missing_permissions", "needs music_generation"), "provider_unavailable", False, "not allowed"),
    (error(401, "invalid_api_key"), "provider_unavailable", False, "did not accept the sound key"),
    (error(401, "quota_exceeded"), "provider_unavailable", False, "out of credits"),
    (error(402, "paid_plan_required"), "provider_unavailable", False, "account cannot pay"),
    (error(403, "only_for_creator"), "provider_unavailable", False, "plan does not allow"),
    (error(400, "bad_prompt", "Mentions an artist"), "moderated", False, "refused these words"),
    (error(404, "voice_not_found"), "invalid_input", False, "no longer there"),
    (error(500), "provider_failed", True, "had a problem"),
    (httpx.Response(422, json={"detail": [{"loc": ["body", "text"], "msg": "too long"}]}), "invalid_input", False, "text: too long"),
    (httpx.Response(503, text="<html>"), "provider_failed", True, "had a problem"),
])
def test_a_refusal_is_said_plainly_and_costs_nothing(response, code, retryable, words):
    b = Bench(response)
    st = b.p.status(b.go("vo", "Hi", voice=VOICE))
    assert st.state == "failed" and st.error.code == code and st.error.retryable is retryable and words in st.error.message
    assert st.cost_usd == 0 and len(b.calls) == 1


def test_a_busy_answer_is_tried_again_then_given_up():
    answers = [error(429, "too_many_concurrent_requests", **{"retry-after": "3"}), error(429), timed()]
    b = Bench(lambda r: answers.pop(0))
    assert b.p.status(b.go("vo", "Hi you", voice=VOICE)).state == "done"
    assert b.slept == [3, 4] and len(b.calls) == 3
    b = Bench(lambda r: error(429))
    st = b.p.status(b.go("vo", "Hi", voice=VOICE))
    assert st.error.code == "provider_unavailable" and st.error.retryable and len(b.calls) == worker.ATTEMPTS and st.cost_usd == 0
    b = Bench(lambda r: error(429, **{"retry-after": "900"}))  # longer than it may wait: said at once
    b.go("vo", "Hi", voice=VOICE)
    assert len(b.calls) == 1 and b.slept == []


def test_a_call_that_may_have_been_billed_is_never_sent_twice_and_not_called_free():
    def broken(request):
        raise httpx.ReadTimeout("slow")
    b = Bench(broken)
    st = b.p.status(b.go("music", "x", duration_s=30))
    assert st.error.code == "timeout" and st.cost_usd is None and len(b.calls) == 1

    def refused(request):
        raise httpx.ConnectError("no")
    b = Bench(refused)
    st = b.p.status(b.go("music", "x", duration_s=30))
    assert st.error.code == "provider_unavailable" and st.cost_usd == 0


def test_an_answer_we_cannot_read_fails_plainly():
    for r in (httpx.Response(200, text="not json"), httpx.Response(200, json=[]), httpx.Response(200, json={"audio_base64": "%%%"}),
              httpx.Response(200, json={"audio_base64": ""})):
        b = Bench(r)
        st = b.p.status(b.go("vo", "Hi", voice=VOICE))
        assert st.state == "failed" and st.error.code == "provider_failed" and st.cost_usd is None


# ── once, in time, or not at all ────────────────────────────────────────────

def test_a_request_delivered_twice_runs_once():
    b = Bench(timed())
    b.go("vo", "Hi you", voice=VOICE)
    assert b.run() is None and len(b.calls) == 1


def test_a_request_cancelled_or_too_old_before_it_starts_never_runs():
    b = Bench(timed(), hold=True)
    rid = b.go("vo", "Hi", voice=VOICE)
    assert b.p.status(rid).state == "queued"
    b.p.cancel(rid)
    b.run()
    assert b.p.status(rid).state == "cancelled" and b.p.status(rid).cost_usd == 0
    rid = b.go("vo", "Hi", voice=VOICE)
    b.now += elevenlabs.START_WITHIN_S + 1
    b.run()
    assert b.p.status(rid).error.code == "timeout" and b.calls == []


def test_no_time_left_on_the_lambda_means_no_call():
    b = Bench(timed(), hold=True)
    rid = b.go("vo", "Hi", voice=VOICE)
    b.run(remaining_s=lambda: worker.RESERVE_S)
    assert b.p.status(rid).error.code == "timeout" and b.calls == []


def test_only_sound_calls_can_be_made_with_the_key():
    b = Bench(sound())
    for i, spec in enumerate([{"method": "GET", "path": "/v1/user"}, {"method": "DELETE", "path": f"/v1/voices/{VOICE}"},
                              {"method": "POST", "path": "/v1/music/../user"}, {"method": "POST", "path": "/v1/music\n"}, {}]):
        got = b.run({"requestId": f"el_{i:032x}", "notAfter": b.now + 9, "spec": {**spec, "respond": "audio"}})
        assert got["code"] == "internal"
    assert b.calls == []
    with pytest.raises(ValueError):
        b.run({"requestId": "../x", "notAfter": b.now + 9, "spec": {}})


def test_no_key_says_sound_is_not_set_up_and_a_worker_that_does_not_start_is_said_too():
    for key in (None, ""):
        b = Bench(timed(), key=key)
        st = b.p.status(b.go("vo", "Hi", voice=VOICE))
        assert st.error.message == "Sound is not set up yet." and b.calls == [] and st.cost_usd == 0
    assert [worker.usable(v) for v in ("PLACEHOLDER", " ", None, " k ")] == [None, None, None, "k"]

    def dead(event):
        raise RuntimeError("no lambda")
    b.p._invoke = dead
    with pytest.raises(ProviderError) as e:
        b.go("vo", "Hi", voice=VOICE)
    assert e.value.code == "provider_unavailable" and e.value.retryable


def test_the_key_is_in_no_event_no_stored_file_and_no_log(caplog):
    caplog.set_level(logging.DEBUG)
    for answer in (timed(), sound(), error(401, "invalid_api_key", "bad key"), httpx.Response(200, text="?")):
        b = Bench(answer)
        b.go("vo", "Hi you", voice=VOICE)
        assert b.calls[0].headers["xi-api-key"] == KEY and KEY not in str(b.calls[0].url)
        assert KEY not in json.dumps(b.events) and all(KEY.encode() not in data for data, _ in b.blobs.objects.values())
    assert KEY not in caplog.text and '"kind": "sound_call"' in caplog.text


# ── registration and the check command ──────────────────────────────────────

def test_it_is_registered_only_where_there_is_a_worker(monkeypatch):
    from providers import load_registry
    monkeypatch.setattr(elevenlabs, "WORKER", None)
    assert load_registry().get("elevenlabs") is None
    elevenlabs.use_worker(lambda event: None, FakeBlobs())
    assert load_registry().supports("elevenlabs", "vo")
    elevenlabs.use_worker(None)
    assert elevenlabs.WORKER is None


def test_the_check_says_what_a_key_can_do_with_free_reads_only_and_never_prints_it():
    seen = []

    def http(request):
        seen.append((request.method, request.url.path))
        return {"/v1/user/subscription": httpx.Response(200, json={"tier": "creator", "status": "active", "character_count": 1000, "character_limit": 131000,
                                                                    "voice_slots_used": 1, "voice_limit": 30, "next_character_count_reset_unix": 1800000000}),
                "/v2/voices": error(401, "missing_permissions", f"The key {KEY} lacks voices_read"),
                "/v1/models": httpx.Response(200, json=[{"model_id": "eleven_v4"}])}[request.url.path]
    text = "\n".join(elevenlabs.check(KEY, httpx.Client(transport=httpx.MockTransport(http))))
    assert seen == [("GET", "/v1/user/subscription"), ("GET", "/v2/voices"), ("GET", "/v1/models")]
    assert "Plan: creator (active)" in text and "Credits left: 130000 of 131000" in text and "eleven_v4: offered to this key" in text
    assert "user_read: yes" in text and "voices_read: no" in text and "music_generation: not tested" in text
    assert KEY not in text
    assert elevenlabs.check(None) == ["Sound is not set up yet. Set ELEVENLABS_API_KEY."]
