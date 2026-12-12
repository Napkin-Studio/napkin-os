"""Video and audio sent as themselves (features/pt-media-inputs.clan, part 2), the relay's side: which linked media a model
takes (its sheet's media block), the limits checked before anything is paid, in the person's words; a motion or voice
window cut once by stitch (a recorder here) and reused; the Runway bodies (held to Runway's own request schema); Auto may
switch to a model that takes the media themselves, with the reason, and a picked model is never changed; the reference
video some models bill by the second. No model or provider is called."""

from __future__ import annotations

import json

import httpx
import pytest
from conftest import Harness, asset, base_config, job_request

import media_send
import sound
from contracts_dir import pricing
from director import new_id
from identity import tenant_id
from providers import CapabilityMissing, load_sheet
from providers.runway import RunwayProvider
from test_runway_video_models import Server, clip as clip_job, resolve, valid

SHEET = load_sheet("runway")
VIDEO_ID, AUDIO_ID = "media_01K7B0000000000000000000MV", "media_01K7B0000000000000000000MA"
SHOT = {"id": "shot_01K6XB000000000000000000A1", "kind": "shot", "duration_s": 6, "camera": {"size": "medium"},
        "action": "Feet on the wet road.", "refs": []}


def video(window=None, use="motion", n=11, duration=12.4) -> dict:
    item = {"id": VIDEO_ID, "kind": "video", "asset": asset(n, "video/mp4"), "fileName": "run-ref.mp4", "durationS": duration,
            "use": use}
    if window:
        item["window"] = {"inS": window[0], "outS": window[1]}
    return item


def voice(window=None, use="voice", n=12, duration=20.3, words="Every morning, the same hill.") -> dict:
    item = {"id": AUDIO_ID, "kind": "audio", "asset": asset(n, "audio/mpeg"), "fileName": "vo-take.mp3", "durationS": duration,
            "use": use, **({"words": words} if words else {})}
    if window:
        item["window"] = {"inS": window[0], "outS": window[1]}
    return item


def clip_input(*media, frame=True, shot=SHOT) -> dict:
    return {**({"image": asset(3)} if frame else {}), "shot": shot, "ratio": "16:9", "media": list(media)}


# ── which media a model takes, and the limits ────────────────────────────────
def test_only_motion_and_voice_go_as_themselves_and_only_where_the_sheet_takes_them():
    inp = clip_input(video((2, 7)), voice((3.1, 7)))
    assert [m["kind"] for m in media_send.sendable(inp, SHEET, "wan3")] == ["video", "audio"]
    assert [m["kind"] for m in media_send.sendable(inp, SHEET, "hailuo3")] == ["audio"]  # video only from words alone
    assert [m["kind"] for m in media_send.sendable(inp, SHEET, "seedance2_5")] == ["audio"]
    assert media_send.sendable(inp, SHEET, "veo3.1") == []
    assert [m["kind"] for m in media_send.sendable(clip_input(video((2, 7)), frame=False), SHEET, "seedance2_5")] == ["video"]
    # An input or a track is words only in part 2.
    assert media_send.sendable(clip_input(video(use="input"), voice(use="track")), SHEET, "wan3") == []
    assert media_send.takes(inp, SHEET, "veo3.1") == {"video": False, "audio": False}
    assert media_send.takes(inp, SHEET, "wan3") == {"video": True, "audio": True}


def test_the_limits_say_what_to_change():
    long = clip_input(video((3, 21), duration=24))
    assert media_send.problems(long, SHEET, "wan3") == "18.0 s of motion: WAN 3 takes up to 15 s. Drag a handle to 15 s or less."
    assert media_send.problems(long, SHEET, "veo3.1") is None  # it goes as words there: never refused
    shot6 = clip_input(voice((3.1, 10.3)))
    assert media_send.problems(shot6, SHEET, "wan3") == "The voice is 7.2 s; the shot is 6 s. Trim the voice or make the shot longer."
    wordless = clip_input(voice((0, 5)), shot={**SHOT, "action": ""})
    assert media_send.problems(wordless, SHEET, "hailuo3") == "Hailuo 3 takes a voice only with words. Write the shot's words first."
    assert media_send.problems(clip_input(video((2, 7)), voice((3.1, 7))), SHEET, "wan3") is None
    assert media_send.is_whole(video((0, 12.4))) and not media_send.is_whole(video((2, 7)))


def test_a_voice_turns_the_clips_sound_on():
    assert sound.wants_sound({"media": [voice()]}) and not sound.wants_sound({"media": [video()]})


# ── the Runway bodies ────────────────────────────────────────────────────────
@pytest.fixture
def server():
    return Server()


# The job's asset map for the media sent (the relay names every one; locally the resolver inlines their bytes).
MEDIA_URL: dict[str, str] = {}


def resolve_with_media(sha):
    from providers.types import AssetRef
    if sha in MEDIA_URL:
        return AssetRef(sha, MEDIA_URL[sha], "video/mp4" if MEDIA_URL[sha].endswith(".mp4") else "audio/wav")
    return resolve(sha)


@pytest.fixture
def runway(server):
    return RunwayProvider("key_test", resolve_with_media, client=httpx.Client(transport=httpx.MockTransport(server)))


def sent(kind: str, url: str, seconds: float) -> dict:
    sha = "sha256:" + ("8" if kind == "video" else "7") * 64
    MEDIA_URL[sha] = url
    return {"id": VIDEO_ID if kind == "video" else AUDIO_ID, "kind": kind, "use": media_send.USES[kind],
            "sha256": sha, "url": url, "seconds": seconds}


def test_wan3_gets_the_reference_video_and_voice_beside_its_frame(runway, server):
    runway.submit(clip_job("wan3", media=[sent("video", "https://cdn.test/cut.mp4", 5), sent("audio", "https://cdn.test/v.wav", 3.9)]))
    assert server.path == "/v1/image_to_video" and valid(server) == []
    assert server.body["referenceVideos"] == [{"type": "video", "uri": "https://cdn.test/cut.mp4"}]
    assert server.body["referenceAudio"] == [{"type": "audio", "uri": "https://cdn.test/v.wav"}]


@pytest.mark.parametrize("model", ["hailuo3", "seedance2_5"])
def test_hailuo_and_seedance_take_the_voice_beside_a_frame(runway, server, model):
    runway.submit(clip_job(model, media=[sent("audio", "https://cdn.test/v.wav", 4)]))
    assert valid(server) == [] and server.body["referenceAudio"] == [{"type": "audio", "uri": "https://cdn.test/v.wav"}]
    assert "referenceVideos" not in server.body
    with pytest.raises(CapabilityMissing):  # a video beside a frame: not on these
        runway.submit(clip_job(model, media=[sent("video", "https://cdn.test/cut.mp4", 4)]))


def test_a_model_with_no_media_block_gets_none_and_a_job_past_the_sheet_is_held(runway, server):
    runway.submit(clip_job("veo3.1"))
    assert "referenceVideos" not in server.body and "referenceAudio" not in server.body
    with pytest.raises(CapabilityMissing):
        runway.submit(clip_job("veo3.1", media=[sent("video", "https://cdn.test/cut.mp4", 5)]))
    with pytest.raises(CapabilityMissing):
        runway.submit(clip_job("wan3", media=[sent("video", "https://cdn.test/cut.mp4", 16)]))


# ── the relay: limits before spend, the window's cut, Auto ───────────────────
def harness() -> tuple[Harness, str]:
    cfg = base_config()
    cfg["flags"]["mediaInputs"] = True
    h = Harness(cfg)
    for n, mime in ((3, "image/png"), (11, "video/mp4"), (12, "audio/mpeg")):
        a = asset(n, mime)
        h.blobs.objects[f"in/{a['sha256']}"] = (b"bytes", mime)
        h.store.hold(tenant_id("blue"), a["sha256"])
    return h, h.as_person()


def post(h: Harness, tok: str, inp: dict, expect=200, **extra) -> dict:
    req = {**job_request("clip", new_id("job"), **inp), **extra}
    return h.call("POST", "/jobs", req, tok, expect=expect)[1]


def stitch_cuts(h: Harness, tok: str, job: dict) -> dict:
    """What stitch writes for each window: the cut at its key, then the result."""
    for event in [e for e in h.stitched if e.get("jobId") == job["jobId"] and e["mode"] == "cut"]:
        out = (event.get("clip") or event.get("audio"))["outKey"]
        h.blobs.put(out, b"cut", "video/mp4" if event.get("clip") else "audio/wav")
        field = "clip" if event.get("clip") else "audio"
        result = {"ok": True, field: {"sha256": "sha256:" + ("a" if field == "clip" else "b") * 64, "bytes": 3, "durationS": 5}}
        h.blobs.put(event["resultKey"], json.dumps(result).encode(), "application/json")
    h.clock.tick(3)
    return h.poll(tok, job["jobId"])


WAN3 = {"provider": "runway", "model": "wan3"}
VEO = {"provider": "runway", "model": "veo3.1"}


def test_over_the_limit_is_refused_before_anything_is_reserved():
    h, tok = harness()
    before = h.relay.ledger.month_used(tenant_id("blue"))
    out = post(h, tok, clip_input(video((3, 21), duration=24)), expect=400, modelChoice=WAN3)
    assert out["error"]["code"] == "invalid_input"
    assert out["error"]["message"] == "18.0 s of motion: WAN 3 takes up to 15 s. Drag a handle to 15 s or less."
    out = post(h, tok, clip_input(voice((3.1, 10.3))), expect=400, modelChoice=WAN3)
    assert out["error"]["message"] == "The voice is 7.2 s; the shot is 6 s. Trim the voice or make the shot longer."
    assert h.relay.ledger.month_used(tenant_id("blue")) == before
    # On a model that takes neither, the same media go as words and the job goes.
    assert post(h, tok, clip_input(video((3, 21), duration=24)), modelChoice=VEO)["state"] in ("submitted", "queued")


def test_the_window_is_cut_once_then_sent_as_itself_and_the_cut_is_kept():
    h, tok = harness()
    job = post(h, tok, clip_input(video((2, 7)), voice((3.1, 7))), modelChoice=WAN3)
    assert job["state"] == "submitted" and not h.providers["runway"].submits
    events = [e for e in h.stitched if e.get("jobId") == job["jobId"]]
    assert [("clip" in e, "audio" in e) for e in events] == [(True, False), (False, True)]
    assert events[0]["clip"]["keepAudio"] is True and events[0]["clip"]["fromS"] == 2 and events[1]["audio"]["toS"] == 7
    hex11 = asset(11)["sha256"].removeprefix("sha256:")
    assert events[0]["clip"]["outKey"] == f"ads/media/{hex11}/cut-2.00-7.00.mp4"
    done = stitch_cuts(h, tok, job)
    assert done["state"] == "submitted"
    pjob = h.providers["runway"].submits[-1]
    assert [(m["kind"], m["seconds"], m["url"].endswith((".mp4", ".wav"))) for m in pjob["media"]] == [("video", 5.0, True), ("audio", 3.9, True)]
    assert pjob["audio"] is True  # the voice turns the sound on
    assert done["director"]["output"]["providerJob"]["media"] == pjob["media"]  # History reads what went as itself
    # A second job with the same windows reuses the kept cuts: no stitch call.
    n = len(h.stitched)
    again = post(h, tok, clip_input(video((2, 7)), voice((3.1, 7))), modelChoice=WAN3)
    assert len(h.stitched) == n and again["state"] == "submitted" and h.providers["runway"].submits[-1]["media"]


def test_a_whole_file_goes_without_a_cut():
    h, tok = harness()
    post(h, tok, clip_input(video(duration=6)), modelChoice=WAN3)
    assert not h.stitched
    assert h.providers["runway"].submits[-1]["media"][0]["url"] == asset(11)["url"]


def test_a_picked_model_that_takes_neither_stays_and_history_says_so():
    h, tok = harness()
    job = post(h, tok, clip_input(video((2, 7))), modelChoice=VEO)
    if job["state"] == "submitted" and h.stitched:
        job = stitch_cuts(h, tok, job)
    pjob = h.providers["runway"].submits[-1]
    assert pjob["model"] == "veo3.1" and "media" not in pjob
    assert job["director"]["rationale"].startswith("Veo 3.1 can't take the video itself: it goes as words and 3 stills.")


def test_auto_switches_to_a_model_that_takes_the_motion_with_the_reason():
    h, tok = harness()
    job = post(h, tok, clip_input(video((2, 7))), autoModel=True)
    assert h.relay.store.get_job(job["jobId"]).get("_autoMedia") is True
    if h.stitched:
        job = stitch_cuts(h, tok, job)
    assert job["model"] == "wan3" and job["autoModel"] is True
    assert job["director"]["rationale"].startswith(
        "Auto: WAN 3 for this shot, not Veo 3.1. WAN 3 takes the motion themselves; Veo 3.1 would get the motion only as words and 3 stills.")
    assert h.providers["runway"].submits[-1]["media"][0]["kind"] == "video"


def test_auto_candidates_say_what_each_takes_and_drop_those_over_the_limit():
    h, _ = harness()
    cfg = h.relay.config()
    cands = h.relay._auto_models(cfg, "clip", clip_input(voice((0, 5))), h.relay._policy(tenant_id("blue"))["allow"], None)
    takers = {c["model"] for c in cands if c.get("takes", {}).get("audio")}
    assert "wan3" in takers and "veo3.1" not in takers
    over = h.relay._auto_models(cfg, "clip", clip_input(voice((0, 16), duration=20.3), shot={**SHOT, "duration_s": 20}),
                                h.relay._policy(tenant_id("blue"))["allow"], None)
    assert "wan3" not in {c["model"] for c in over}  # 16 s of voice: over what WAN 3 takes


def test_media_off_sends_nothing_as_itself():
    cfg = base_config()
    cfg["flags"]["mediaInputs"] = False
    h = Harness(cfg)
    tok = h.as_person()
    h.blobs.objects[f"in/{asset(3)['sha256']}"] = (b"bytes", "image/png")
    post(h, tok, clip_input(video((2, 7))), modelChoice=WAN3)
    assert not h.stitched and "media" not in h.providers["runway"].submits[-1]


# ── the price of reference video ─────────────────────────────────────────────
def test_reference_video_is_priced_where_the_model_bills_it():
    p = pricing()
    assert p.credits(SHEET, "seedance2_5", {"durationS": 5, "ratio": "1280:720", "refVideoS": 8}) == 270
    assert p.credits(SHEET, "hailuo3", {"durationS": 6, "resolution": "768p", "refVideoS": 5}) == 110
    assert p.credits(SHEET, "wan3", {"durationS": 5, "ratio": "1280:720", "refVideoS": 5}) == 50
    h, _ = harness()
    words = clip_input(video((2, 7)), frame=False)
    with_ref, _ = h.relay._estimate("clip", "runway", "seedance2_5", words)
    without, _ = h.relay._estimate("clip", "runway", "seedance2_5", {k: v for k, v in words.items() if k != "media"})
    assert round(with_ref - without, 4) == round(15 * 5 * SHEET["usdPerCredit"], 4)  # 5 s of reference video at 720p
