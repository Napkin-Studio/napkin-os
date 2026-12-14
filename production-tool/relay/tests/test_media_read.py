"""Nell reads a video or audio file the person brought (features/pt-media-inputs.clan, part 1), the relay's side: op read
with input.media is behind flags.mediaInputs; an audio file lands its length with no model and no stitch; a video is cut
into 6 stills by stitch (a recorder here, whose results the tests write), then looked at once by a scripted fake port,
and a second read of the same file answers from what was kept with no call; only a file the agency holds is read; Claude
off keeps the stills with no card. No model or provider is called."""

from __future__ import annotations

import io
import json

import pytest
from conftest import Harness, asset, base_config, job_request

import job_context
import mediaread
from director import new_id
from identity import tenant_id
from mediaread import MediaLook, PassthroughLook, Unreadable, card_of, still_times

MEDIA_ID = "media_01K7B0000000000000000000MV"
CARD = ("A runner in a dark top jogs left to right along an empty road at dawn. The camera tracks her side-on, steady. "
        "Even pace. Warm orange sky. No words on screen. No one is seen speaking.")


def png(w: int = 64, h: int = 36) -> bytes:
    from PIL import Image

    out = io.BytesIO()
    Image.new("RGB", (w, h), (200, 120, 60)).save(out, "PNG")
    return out.getvalue()


def harness(on: bool = True) -> tuple[Harness, str]:
    cfg = base_config()
    cfg["flags"]["mediaInputs"] = on
    h = Harness(cfg)
    return h, h.as_person()


def held(h: Harness, n: int, mime: str) -> dict:
    a = asset(n, mime)
    h.blobs.objects[f"in/{a['sha256']}"] = (b"file-bytes", mime)
    h.store.hold(tenant_id("blue"), a["sha256"])
    return a


def post(h: Harness, tok: str, a: dict, kind: str = "video", expect=200, **more) -> dict:
    item = {"id": MEDIA_ID, "kind": kind, "asset": a, "fileName": f"run-ref.{'mp4' if kind == 'video' else 'mp3'}",
            "title": "run-ref", "durationS": 12.0, **more}
    return h.call("POST", "/jobs", job_request("read", new_id("job"), media=[item]), tok, expect=expect)[1]


def stitch_stills(h: Harness, job: dict, ok: bool = True) -> dict:
    """What stitch writes for the read's cut: each still at its key, then the result."""
    event = h.stitched[-1]
    if ok:
        for s in event["stills"]:
            h.blobs.put(s["key"], png(), "image/png")
        result = {"ok": True, "takeS": 12.04, "w": 1920, "h": 1080, "fps": 25,
                  "stills": [{"sha256": "sha256:" + format(i + 1, "x") * 64, "bytes": 1000 + i} for i in range(6)]}
    else:
        result = {"ok": False, "error": "Invalid data found when processing input"}
    h.blobs.put(event["resultKey"], json.dumps(result).encode(), "application/json")
    h.clock.tick(3)
    return h.poll(h.token if hasattr(h, "token") else "blue/alice", job["jobId"])


class Looker:
    """A scripted look: counts its calls, answers the card."""

    model = "eu.anthropic.claude-sonnet-5-5"
    prompt_version = mediaread.PROMPT_VERSION

    def __init__(self, card: str = CARD):
        self.calls: list[list[float]] = []
        self.card = card

    def look(self, media, stills, *, job_id=""):
        self.calls.append([at for at, _ in stills])
        assert all(data.startswith(b"\x89PNG") for _, data in stills)
        return {"card": self.card, "rationale": "Six stills, one runner.", "_model": self.model,
                "_usage": {"input_tokens": 2500, "output_tokens": 300}, "_latencyMs": 4000}


# ── the flag and the request ─────────────────────────────────────────────────

def test_a_media_read_is_refused_while_the_flag_is_off():
    h, tok = harness(on=False)
    out = post(h, tok, held(h, 1, "video/mp4"), expect=403)
    assert out["error"]["code"] == "flag_off" and "Video and audio files" in out["error"]["message"]
    assert h.stitched == []


def test_a_read_takes_one_media_file():
    h, tok = harness()
    a = held(h, 1, "video/mp4")
    item = {"id": MEDIA_ID, "kind": "video", "asset": a, "fileName": "a.mp4", "durationS": 4}
    _, out = h.call("POST", "/jobs", job_request("read", new_id("job"), media=[item, item]), tok, expect=400)
    assert out["error"]["code"] == "invalid_input"


def test_only_a_file_the_agency_holds_is_read():
    h, tok = harness()
    other = asset(9, "video/mp4")
    h.blobs.objects[f"in/{other['sha256']}"] = (b"theirs", "video/mp4")
    job = post(h, tok, other)
    assert job["state"] == "failed" and "uploaded to this project" in job["error"]["message"] and h.stitched == []
    outside = post(h, tok, {**held(h, 2, "video/mp4"), "url": "https://elsewhere.test/x.mp4"})
    assert outside["state"] == "failed" and outside["error"]["code"] == "invalid_input"


# ── an audio file: nobody hears it ───────────────────────────────────────────

def test_an_audio_file_lands_its_length_with_no_model_and_no_stitch(monkeypatch):
    h, tok = harness()
    looker = Looker()
    monkeypatch.setattr(mediaread, "make", lambda d, m: looker)
    job = post(h, tok, held(h, 3, "audio/mpeg"), kind="audio", words="Every morning, the same hill.")
    assert job["state"] == "completed" and job["crew"] == "ellis" and job["quotaClass"] == "text"
    assert job["media"] == {"kind": "audio", "durationS": 12.0, "stills": []}
    assert looker.calls == [] and h.stitched == [] and not job["cost"].get("agentUsd") and job["cost"]["reserved"] == 0
    assert "No model hears audio" in job["director"]["rationale"] and job["director"]["promptVersion"] == "media_read.v1"


def test_claude_off_still_reads_an_audio_file():
    h, tok = harness()
    h.limits("blue", allow={"claude": False, "makers": ["runway"]})
    job = post(h, tok, held(h, 3, "audio/wav"), kind="audio")
    assert job["state"] == "completed" and job["media"]["kind"] == "audio"


# ── a video: 6 stills, one look, kept ────────────────────────────────────────

def test_a_video_is_cut_into_six_stills_then_looked_at_once_and_kept(monkeypatch):
    h, tok = harness()
    h.token = tok
    looker = Looker()
    monkeypatch.setattr(mediaread, "make", lambda d, m: looker)
    a = held(h, 4, "video/mp4")
    job = post(h, tok, a)
    assert job["state"] == "submitted" and looker.calls == []
    event = h.stitched[-1]
    hexd = a["sha256"].removeprefix("sha256:")
    assert event["mode"] == "cut" and event["key"] == f"in/{a['sha256']}" and "clip" not in event
    assert [s["atS"] for s in event["stills"]] == [1.0, 3.0, 5.0, 7.0, 9.0, 11.0]
    assert [s["key"] for s in event["stills"]] == [f"ads/media/{hexd}/still-{i}.png" for i in range(6)]
    assert h.poll(tok, job["jobId"])["state"] == "submitted"  # no result yet: it waits
    done = stitch_stills(h, job)
    assert done["state"] == "completed", done
    assert looker.calls == [[1.0, 3.0, 5.0, 7.0, 9.0, 11.0]]
    media = done["media"]
    assert media["kind"] == "video" and media["durationS"] == 12.04 and media["card"] == CARD
    assert [s["atS"] for s in media["stills"]] == [1.0, 3.0, 5.0, 7.0, 9.0, 11.0]
    first = media["stills"][0]["asset"]
    assert first["url"].endswith(f"ads/media/{hexd}/still-0.png") and first["mime"] == "image/png"
    assert (first["w"], first["h"], first["bytes"]) == (1920, 1080, 1000)
    assert done["cost"]["agentUsd"] > 0 and done["cost"]["reserved"] == 0
    assert done["director"]["output"] == {"stills": 6} and done["director"]["model"] == looker.model
    assert h.store.holds(tenant_id("blue"), first["sha256"])  # the agency may fetch its stills by hash
    kept = h.blobs.get_json(f"cards/media-{hexd}.json")
    assert kept["media"]["card"] == CARD

    again = post(h, tok, a)  # the same file again: what was kept, at once, with no stitch and no call
    assert again["state"] == "completed" and again["media"]["cached"] is True and again["media"]["card"] == CARD
    assert len(looker.calls) == 1 and len(h.stitched) == 1 and not again["cost"].get("agentUsd")
    assert again["director"]["output"] == {"stills": 6, "cached": True}


def test_claude_off_keeps_the_stills_with_no_card_and_keeps_nothing(monkeypatch):
    h, tok = harness()
    h.token = tok
    looker = Looker()
    monkeypatch.setattr(mediaread, "make", lambda d, m: looker)
    h.limits("blue", allow={"claude": False, "makers": ["runway"]})
    a = held(h, 5, "video/mp4")
    done = stitch_stills(h, post(h, tok, a))
    assert done["state"] == "completed" and "card" not in done["media"] and len(done["media"]["stills"]) == 6
    assert looker.calls == [] and h.blobs.get_json(f"cards/media-{a['sha256'].removeprefix('sha256:')}.json") is None


def test_a_video_stitch_cannot_read_fails_plainly_and_refunds():
    h, tok = harness()
    h.token = tok
    done = stitch_stills(h, post(h, tok, held(h, 6, "video/mp4")), ok=False)
    assert done["state"] == "failed" and done["error"]["code"] == "provider_failed" and done["error"]["retryable"]
    assert done["cost"]["reserved"] == 0


def test_a_video_whose_stills_never_come_times_out():
    h, tok = harness()
    job = post(h, tok, held(h, 7, "video/mp4"))
    h.clock.tick(121)
    out = h.poll(tok, job["jobId"])
    assert out["state"] == "failed" and out["error"]["code"] == "timeout"


def test_no_stitch_here_says_so():
    h, tok = harness()
    h.relay.stitch = None
    job = post(h, tok, held(h, 8, "video/mp4"))
    assert job["state"] == "failed" and job["error"]["message"] == "Reading a video is not available here."


def test_a_look_that_fails_says_why_and_books_what_it_spent(monkeypatch):
    h, tok = harness()
    h.token = tok

    class Slow(Looker):
        def look(self, media, stills, *, job_id=""):
            e = Unreadable("Looking at this video took too long. Try Read again.")
            e.usage = {"input_tokens": 2500, "output_tokens": 0}
            raise e

    monkeypatch.setattr(mediaread, "make", lambda d, m: Slow())
    done = stitch_stills(h, post(h, tok, held(h, 10, "video/mp4")))
    assert done["state"] == "failed" and "took too long" in done["error"]["message"] and done["cost"]["agentUsd"] > 0


def test_a_media_read_can_be_cancelled_while_its_stills_are_cut():
    h, tok = harness()
    job = post(h, tok, held(h, 11, "video/mp4"))
    _, out = h.call("DELETE", f"/jobs/{job['jobId']}", None, tok)
    assert out["state"] == "cancelled" and out["cost"]["reserved"] == 0


# ── the look itself (mediaread.MediaLook on a scripted port) ─────────────────

class Port:
    model = "port-model"

    def __init__(self, answer=None, error=None):
        self.answer, self.error, self.calls = answer or {"card": CARD + " " + "More. " * 200, "rationale": "r"}, error, []

    def call(self, purpose, system, payload, schema, *, usage, **kw):
        self.calls.append({"purpose": purpose, "payload": payload, **kw})
        if self.error:
            raise self.error
        usage.input_tokens, usage.output_tokens = 2400, 280
        return self.answer


def test_the_look_sends_six_small_stills_once_and_cuts_the_card_at_a_sentence():
    port = Port()
    look = MediaLook(port, lambda: "eu.anthropic.claude-sonnet-5-5")
    stills = [(t, png(1920, 1080)) for t in still_times(12)]
    out = look.look({"fileName": "run-ref.mp4", "durationS": 12}, stills, job_id="job_x")
    call = port.calls[0]
    assert len(port.calls) == 1 and call["purpose"] == "media_read" and call["vision"] is True
    assert call["model"] == "eu.anthropic.claude-sonnet-5-5" and len(call["images"]) == 6
    from PIL import Image
    import base64
    im = Image.open(io.BytesIO(base64.b64decode(call["images"][0]["data"])))
    assert max(im.size) <= 512
    assert [s["atS"] for s in call["payload"]["stills"]] == [1.0, 3.0, 5.0, 7.0, 9.0, 11.0]
    assert len(out["card"]) <= 600 and out["card"].endswith(".") and out["_usage"] == {"input_tokens": 2400, "output_tokens": 280}


def test_the_look_out_of_time_says_so_with_what_it_spent():
    from director.model import ModelError
    look = MediaLook(Port(error=ModelError("slow", "timeout")), "m")
    with pytest.raises(Unreadable, match="took too long") as e:
        look.look({"fileName": "a.mp4", "durationS": 3}, [(1.0, png())])
    assert e.value.usage == {"input_tokens": 0, "output_tokens": 0}


def test_no_model_here_is_the_passthrough():
    assert isinstance(mediaread.make(object(), lambda: "m"), PassthroughLook)
    assert PassthroughLook().look({}, [(1.0, b"")])["card"] is None


def test_still_times_and_card_of():
    assert still_times(6) == [0.5, 1.5, 2.5, 3.5, 4.5, 5.5] and still_times(0) == [0.0] * 6
    assert card_of("  One.\n Two.  ") == "One. Two." and len(card_of("Word. " * 300)) <= 600


# ── media in the context (its rows in common opReads) ─────────────────────────

BRAND = [{"kind": "brand_rule", "title": "Tone", "text": "Calm, practical, a little dry. " * 3},
         {"kind": "imagery", "title": "Imagery", "text": "Real light, no stock smiles."}]
MEDIA_OPS = ("write", "shot_list", "generate", "frame", "clip")


def media_item(n: int, size: int = 400) -> dict:
    return {"kind": "media", "title": f"Video file · input · clip{n}.mp4", "text": ("A runner on a road at dawn. " * 80)[:size]}


def test_media_is_a_kind_of_the_ops_that_read_it_and_the_op_limits_cover_it():
    """features/pt-media-inputs.clan with pt-context-budgets: media is a row of opReads, not a budget of its own."""
    for op in MEDIA_OPS:
        room, kinds = job_context.BUDGET[op]
        assert "media" in kinds, op
        cut = job_context.for_op(op, {"context": [media_item(1, 3000), *BRAND]})["context"]
        assert sum(len(c.get("title") or "") + len(c["text"]) for c in cut) <= room, op
        media = [c for c in cut if c["kind"] == "media"]
        assert media and media[0]["text"].startswith(job_context.MEDIA_LEAD), op
        # The brand still goes: on these ops its kinds come before media or fit beside it.
        assert {c["kind"] for c in cut} >= {"brand_rule", "imagery"}, op


def test_ops_that_read_no_media_drop_it_and_the_lead_is_said_once():
    assert all(c["kind"] != "media" for c in job_context.for_op("frame_edit", {"context": [media_item(1), *BRAND]})["context"])
    assert job_context.for_op("view", {"context": [media_item(1)]}) == {}
    two = job_context.for_op("write", {"context": [media_item(1, 200), media_item(2, 200)]})["context"]
    assert [c["text"].startswith(job_context.MEDIA_LEAD) for c in two] == [True, False]


def test_dex_never_sees_the_media_files_only_their_words():
    """Live test 2026-12-11: Dex saw the files' local URLs and wrote that they could not be sent. The files are the relay's."""
    out = job_context.for_op("clip", {"text": "Go", "media": [{"id": "media_x", "kind": "video"}], "context": [media_item(1, 100)]})
    assert "media" not in out and out["context"][0]["kind"] == "media"
    assert job_context.for_op("clip", {"text": "Go", "media": [{"id": "media_x"}]}) == {"text": "Go"}
