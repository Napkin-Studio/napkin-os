"""Sound through the relay (features/audio-studio.clan, features/audio-elevenlabs.clan): the script's words checked before
anything is paid for, a take made once and found again, both spend caps, an agency's own voices, the mix, and the mock's
real tones. ElevenLabs is mocked; no paid call."""

from __future__ import annotations

import io
import json
import wave

import httpx
import pytest

import audio
from conftest import CDN, Harness, asset, base_config
from providers import _seam
from providers.elevenlabs import ElevenLabsProvider
from providers.mock import MockProvider
from providers.types import load_sheet
from service import INTERNAL_OPS, SOUND_DAY, SOUND_JOB, crew_for
from test_worker import Bench, error, sound, timed

VOICE = "voice1ABCdef2GHIjkl3"
CUE = "cue_01K7A0000000000000000000A1"
LINE = {"cueId": CUE, "text": "Harbour Tea. Take your time.", "performed": "[warmly] Harbour Tea... TAKE your time.", "voice": VOICE}


def config(**over) -> dict:
    cfg = base_config(**over)
    cfg["flags"] = {**cfg["flags"], "sound": True}
    cfg["quotas"] = {**cfg["quotas"], "audio": 50}
    for op in audio.PROVIDER_OPS:
        cfg["routing"][op] = ["elevenlabs"]
    return cfg


class Studio(Harness):
    """The relay with the real ElevenLabs adapter and worker, on a mocked ElevenLabs."""

    def __init__(self, answer=None, **cfg):
        super().__init__(config(**cfg))
        self.bench = Bench(answer or (lambda r: timed("x")))
        self.bench.blobs = self.blobs
        self.bench.p = ElevenLabsProvider(_seam.Resolver(), self.bench._invoke, self.blobs, clock=lambda: self.bench.now)
        self.relay.registry.register(_seam.Adapted(self.bench.p), load_sheet("elevenlabs"))
        self.who_key = self.as_person()
        self.tid = self.limits("blue", allow={"claude": True, "makers": ["runway", "elevenlabs"]})
        self.voice(VOICE)

    def voice(self, vid, name="Ash", tid=None):
        self.blobs.put(f"tenants/{tid or self.tid}/voices/{vid}.json", json.dumps({"voiceId": vid, "name": name}).encode(), "application/json")

    def have(self, n, mime="audio/mpeg", data=b"sound") -> dict:
        a = asset(n, mime)
        self.blobs.put(f"in/{a['sha256']}", data, mime)
        self.store.hold(self.tid, a["sha256"])
        return a

    def job(self, op, expect=None, token=None, job_id=None, **inp):
        status, out = self.post_job(token or self.who_key, op, job_id, expect=expect, **inp)
        if status >= 400 or out["state"] in ("completed", "failed"):
            return out
        self.clock.tick(5)
        return self.poll(token or self.who_key, out["jobId"])

    def spent(self):
        return self.relay.ledger.month_used(self.tid)

    def day_used(self):
        return self.store.counters(f"spend#{self.tid}#sound#{self.relay.ledger.day()}").get("usd", 0)


@pytest.fixture
def s():
    return Studio()


# ── before anything is paid for ─────────────────────────────────────────────

def test_a_line_that_changes_a_word_is_refused_and_nothing_is_sent(s):
    out = s.job("vo", 400, **{**LINE, "performed": "Harbour Tea. Take the time."})
    assert out["error"]["code"] == "invalid_input" and "word for word" in out["error"]["message"] and '"your"' in out["error"]["message"]
    assert s.bench.events == [] and s.spent() == 0


def test_sound_is_off_until_its_flag_is_on():
    s = Studio()
    s.cfg["flags"]["sound"] = False
    for op, inp in [("vo", LINE), ("sound_plan", {"soundPlan": {"kind": "radio", "lengthS": 30, "lines": []}})]:
        assert s.job(op, **inp)["error"]["code"] == "flag_off"
    assert s.bench.events == []


def test_an_agency_that_has_not_allowed_elevenlabs_sends_it_nothing(s):
    s.limits("blue", allow={"claude": True, "makers": ["runway"]})
    assert s.job("vo", **LINE)["error"]["code"] == "not_allowed"
    assert s.bench.events == []


def test_with_no_sound_provider_it_says_sound_is_not_set_up(s):
    s.relay.registry.providers.pop("elevenlabs")
    out = s.job("vo", **LINE)
    assert out["error"]["message"] == audio.NOT_SET_UP


def test_a_sound_never_reaches_runway_even_when_the_file_routes_it_there():
    from runtime import with_defaults
    s = Studio()
    s.cfg = with_defaults({**s.cfg, "routing": {**s.cfg["routing"], "vo": ["runway"]}})
    assert s.job("vo", **LINE)["error"]["code"] == "flag_off"
    assert s.providers["runway"].submits == []


def test_a_length_a_model_or_a_recording_it_cannot_take_is_refused(s):
    for op, inp, words in [
            ("sfx", {"cueId": CUE, "prompt": "A door", "durationS": 45}, "0.5 to 30 seconds"),
            ("vo", {**LINE, "model": "eleven_old"}, "not a model we can use"),
            ("listen", {"cueId": CUE, "text": "Hi", "durationS": 3, "audio": asset(9, "audio/mpeg")}, "not one of yours")]:
        out = s.job(op, 400, **inp)
        assert words in out["error"]["message"], out
    assert s.bench.events == [] and s.spent() == 0


# ── a take ──────────────────────────────────────────────────────────────────

def test_a_line_lands_with_its_words_timed_its_length_and_what_it_really_cost(s):
    s.bench.answer = timed("Harbour Tea")
    out = s.job("vo", **LINE, previousText="Before.", nextText="After.")
    assert out["state"] == "completed" and out["quotaClass"] == "audio" and out["provider"] == "elevenlabs" and "director" not in out
    assert out["sound"]["performed"] == LINE["performed"] and [w["text"] for w in out["sound"]["wordTimes"]] == ["Harbour", "Tea"]
    (o,) = out["outputs"]
    assert o["durationS"] == 1.0 and o["mime"] == "audio/mpeg" and f"out/{o['sha256']}" in s.blobs.objects
    assert s.store.holds(s.tid, o["sha256"])
    job = s.store.get_job(out["jobId"])
    assert job["cost"]["credits"] == 6 and job["cost"]["confirmed"] == pytest.approx(6 * 0.00008)
    assert s.spent() == pytest.approx(6 * 0.00008) == s.day_used()
    assert s.store.counters(f"credits#elevenlabs#{s.tid}#{s.relay.ledger.month()}") == {"credits": 6}
    assert s.bench.body()["text"] == LINE["performed"]


def test_the_same_line_again_is_found_not_made_and_again_makes_a_new_read(s):
    first = s.job("vo", **LINE)
    used = s.spent()
    same = s.job("vo", **{**LINE, "cueId": CUE[:-1] + "2"}, previousText="Another line before.")
    assert same["state"] == "completed" and same["sound"]["reused"] is True and same["outputs"] == first["outputs"]
    assert same["sound"]["cueId"] == CUE[:-1] + "2" and len(s.bench.events) == 1 and s.spent() == used
    assert "reused" not in s.job("vo", **LINE, again=True)["sound"] and len(s.bench.events) == 2
    s.job("vo", **{**LINE, "performed": LINE["text"]})
    assert len(s.bench.events) == 3  # another performance is another take


def test_another_agency_does_not_find_the_take_or_the_voice(s):
    s.job("vo", **LINE)
    red = s.as_person("rob", "red")
    tid = s.limits("red", allow={"claude": True, "makers": ["elevenlabs"]})
    out = s.job("vo", 400, token=red, **LINE)
    assert "not one your agency has" in out["error"]["message"]
    s.voice(VOICE, tid=tid)
    assert "reused" not in s.job("vo", token=red, **LINE)["sound"] and len(s.bench.events) == 2


def test_a_refusal_costs_nothing_and_gives_the_quota_back():
    s = Studio(error(402, "paid_plan_required"))
    out = s.job("music", cueId=CUE, prompt="Slow piano", durationS=30)
    assert out["state"] == "failed" and "cannot pay" in out["error"]["message"] and out["error"]["retryable"] is False
    assert s.spent() == pytest.approx(0) and s.day_used() == pytest.approx(0)


def test_music_and_an_effect_land_and_the_picture_places_stay_free(s):
    s.bench.answer = sound()
    out = s.job("sfx", cueId=CUE, prompt="A kettle clicks off", durationS=2)
    assert out["state"] == "completed" and out["outputs"][0]["durationS"] == 2.0 and out["sound"] == {"cueId": CUE, "providerId": "req_x"}
    assert s.relay._slot_class("music") == "audio" and s.relay._slot_class("frame") == "image" and s.relay._slot_class("clip") == "video"


def test_a_word_check_is_its_own_step_and_says_what_was_missed(s):
    s.bench.answer = timed("x")
    s.job("vo", **LINE)
    assert [e["spec"]["path"] for e in s.bench.events] == [f"/v1/text-to-speech/{VOICE}/with-timestamps"]  # nothing else is called
    rec = s.have(20)
    s.blobs.remote[rec["url"]] = b"sound"
    s.bench.answer = httpx.Response(200, json={"text": "Harbour Tea. Take time.", "words": []})
    out = s.job("listen", cueId=CUE, text=LINE["text"], audio=rec, durationS=4)
    assert out["sound"]["check"] == {"ok": False, "missed": ["your"], "added": []} and out["sound"]["heard"] == "Harbour Tea. Take time."
    assert out["outputs"] == []


# ── the caps ────────────────────────────────────────────────────────────────

def test_a_sound_over_the_job_cap_is_stopped_before_anything_is_sent():
    s = Studio(sound(), sound={"jobCapUsd": 0.05, "dayCapUsd": 5})
    out = s.job("music", cueId=CUE, prompt="Slow piano", durationS=60)
    assert out["error"] == {**out["error"], "code": "limit_reached", "message": SOUND_JOB}
    assert s.bench.events == [] and s.spent() == 0


def test_the_agencys_day_stops_at_its_cap_and_opens_the_next_day():
    s = Studio(sound(**{"character-cost": "937.5"}), sound={"jobCapUsd": 1, "dayCapUsd": 0.2})
    piece = {"cueId": CUE, "prompt": "Slow piano", "durationS": 30, "again": True}   # $0.075 each
    assert [s.job("music", **piece)["state"] for _ in range(2)] == ["completed", "completed"]
    out = s.job("music", **piece)
    assert out["error"]["code"] == "limit_reached" and out["error"]["message"] == SOUND_DAY
    assert len(s.bench.events) == 2 and s.spent() == pytest.approx(0.15)
    s.clock.tick(86400)
    assert s.job("music", **piece)["state"] == "completed"


def test_a_failed_sound_gives_the_day_its_money_back():
    s = Studio(error(500), sound={"jobCapUsd": 1, "dayCapUsd": 0.1})
    piece = {"cueId": CUE, "prompt": "Slow piano", "durationS": 30, "again": True}
    for _ in range(3):  # each would fit only if the one before was given back
        assert s.job("music", **piece)["error"]["code"] == "provider_failed"


def test_a_sound_cancelled_before_it_starts_costs_nothing(s):
    s.bench.hold = True
    _, out = s.post_job(s.who_key, "vo", **LINE)
    s.clock.tick(5)
    _, out = s.call("DELETE", f"/jobs/{out['jobId']}", None, s.who_key)
    assert out["state"] == "cancelled" and s.spent() == pytest.approx(0) and s.day_used() == pytest.approx(0)
    s.bench.run()
    assert s.bench.calls == []


# ── voices ──────────────────────────────────────────────────────────────────

def test_an_agency_sees_ready_voices_and_its_own_never_anothers(s):
    s.bench.answer = httpx.Response(200, json={"has_more": False, "voices": [
        {"voice_id": "v_ready", "name": "Elm", "category": "premade"}, {"voice_id": VOICE, "name": "raw", "category": "generated"},
        {"voice_id": "v_other", "name": "Another agency's", "category": "cloned"}]})
    out = s.job("voices", voices={"from": "own"})
    assert [(v["id"], v["name"], v["kind"]) for v in out["voices"]["items"]] == [(VOICE, "Ash", "own"), ("v_ready", "Elm", "ready")]
    s.bench.answer = timed("x")
    assert s.job("vo", **{**LINE, "voice": "v_ready"})["state"] == "completed"
    assert "not one your agency has" in s.job("vo", 400, **{**LINE, "voice": "v_other"})["error"]["message"]


def test_a_library_voice_is_added_only_when_asked_and_is_then_the_agencys(s):
    s.bench.answer = httpx.Response(200, json={"voice_id": "v_new"})
    out = s.job("voices", voices={"from": "add", "ownerId": "own1", "voiceId": "v_lib", "name": "Our Elm"})
    assert out["voices"]["items"] == [{"id": "v_new", "name": "Our Elm", "kind": "own"}]
    kept = s.blobs.get_json(f"tenants/{s.tid}/voices/v_new.json")
    assert kept["from"] == "v_lib" and kept["name"] == "Our Elm" and s.spent() == 0
    assert s.job("voices", 400, voices={"from": "add", "voiceId": "v_lib"})["error"]["code"] == "invalid_input"


# ── the mix ─────────────────────────────────────────────────────────────────

REPORT = {"seconds": 12.0, "lufs": -14.1, "truePeak": -1.2, "voiceOverMusicDb": 11.0,
          "checks": {"length": True, "loudness": True, "peak": True, "clear": True}, "speech": [{"fromS": 1, "toS": 3}]}


def mix_of(a: dict) -> dict:
    return {"target": {"i": -14, "tp": -1}, "musicUnderDb": -12, "effectsUnderDb": -8,
            "layers": [{"id": CUE, "bus": "voice", "asset": a, "atS": 1, "gainDb": 0, "speed": 1.03}]}


def file(key, n):
    return {"key": key, "sha256": asset(n)["sha256"], "bytes": 10}


def test_the_mix_goes_to_stitch_by_key_and_comes_back_as_files_and_numbers(s):
    a = s.have(30)
    _, out = s.post_job(s.who_key, "audio_mix", mix=mix_of(a), lengthS=12, stems=True)
    (event,) = s.stitched
    base = f"ads/{out['jobId']}"
    assert event == {"jobId": out["jobId"], "mode": "audio", "lengthS": 12, "stems": True, "outKey": f"{base}.wav", "mp3Key": f"{base}.mp3",
                     "resultKey": f"{base}.json", "mix": {**mix_of(a), "layers": [{"key": f"in/{a['sha256']}", "id": CUE, "bus": "voice", "atS": 1,
                                                                                   "gainDb": 0, "speed": 1.03}]}}
    s.blobs.put(event["resultKey"], json.dumps({"ok": True, "durationS": 12.0, "wav": file(event["outKey"], 1), "mp3": file(event["mp3Key"], 2),
                "stems": {k: file(f"{base}-{k}.wav", 3) for k in ("voice", "effects", "music")}, "report": REPORT, "detail": {"x": 1}}).encode(), "application/json")
    s.clock.tick(5)
    out = s.poll(s.who_key, out["jobId"])
    assert out["state"] == "completed" and out["mix"]["report"] == REPORT and out["mix"]["mp3"]["url"] == f"{CDN}/{base}.mp3"
    assert set(out["mix"]["stems"]) == {"voice", "effects", "music"} and len(out["outputs"]) == 2 and s.spent() == 0
    assert "detail" not in json.dumps(out)


def test_a_sound_the_mix_cannot_use_is_said_plainly(s):
    assert s.job("audio_mix", mix=mix_of(asset(31, "audio/mpeg")))["error"]["code"] == "invalid_input"   # not this agency's
    _, out = s.post_job(s.who_key, "audio_mix", mix=mix_of(s.have(30)))
    s.blobs.put(f"ads/{out['jobId']}.json", json.dumps({"ok": False, "code": "bad_layer", "layer": CUE, "error": "This sound has no audio in it."}).encode(), "application/json")
    s.clock.tick(5)
    out = s.poll(s.who_key, out["jobId"])
    assert out["error"]["code"] == "invalid_input" and out["error"]["message"] == "This sound has no audio in it."


def test_a_film_render_carries_the_mix_and_lands_its_report(s):
    clip = s.have(40, "video/mp4")
    a = s.have(30)
    _, out = s.post_job(s.who_key, "stitch", clips=[{"asset": clip, "trimS": 4}], mix=mix_of(a))
    assert s.stitched[0]["mix"]["layers"][0]["key"] == f"in/{a['sha256']}"
    s.blobs.put(f"ads/{out['jobId']}.json", json.dumps({"ok": True, "sha256": asset(2)["sha256"], "bytes": 9, "durationS": 4.0, "w": 1920, "h": 1080,
                "report": REPORT, "detail": {}}).encode(), "application/json")
    s.clock.tick(5)
    out = s.poll(s.who_key, out["jobId"])
    assert out["state"] == "completed" and out["mix"] == {"report": REPORT}


# ── offline ─────────────────────────────────────────────────────────────────

def test_the_mock_makes_real_tones_a_voice_list_and_a_word_check():
    cfg = config()
    for op in audio.PROVIDER_OPS:
        cfg["routing"][op] = ["mock"]
    s = Harness(cfg)
    who = s.as_person()
    mock = MockProvider(_seam.Resolver(), s.blobs.fetch, delay_s=0)
    s.relay.registry.register(_seam.Adapted(mock), load_sheet("mock"))

    def go(op, **inp):
        _, out = s.post_job(who, op, **inp)
        s.clock.tick(5)
        return s.poll(who, out["jobId"])
    vo = go("vo", **{**LINE, "voice": "mock_voice_ash"}, model="eleven_v4")
    assert vo["state"] == "completed" and vo["outputs"][0]["mime"] == "audio/wav" and [w["text"] for w in vo["sound"]["wordTimes"]][0] == "Harbour"
    with wave.open(io.BytesIO(s.blobs.objects[f"out/{vo['outputs'][0]['sha256']}"][0])) as w:
        assert w.getnframes() / w.getframerate() == pytest.approx(vo["outputs"][0]["durationS"], abs=0.01)
    assert go("music", cueId=CUE, prompt="Piano", durationS=10)["outputs"][0]["durationS"] == 10.0
    assert len(go("voices", voices={"from": "own"})["voices"]["items"]) == 3
    a = {**vo["outputs"][0]}
    heard = go("listen", cueId=CUE, text=LINE["text"], durationS=a["durationS"], audio={k: a[k] for k in ("sha256", "url", "mime")})
    assert heard["sound"]["check"]["ok"] is True


def test_the_crew_member_named_for_each_sound_step():
    assert {op: crew_for(op, {}) for op in audio.SOUND_OPS} == {
        "vo": "wren", "sfx": "wren", "music": "wren", "revoice": "wren", "voices": "wren", "listen": "ellis", "audio_mix": "edie",
        "sound_plan": "dex", "readings": "dex", "sound_review": "jude"}
    assert {"audio_mix", *audio.CLAUDE_OPS} <= INTERNAL_OPS
