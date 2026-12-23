"""The ad from a timeline on real ffmpeg (features/make-and-edit.clan): V1's clips placed at their start
times with their windows, a fade from black, a dissolve and a dip, a black gap, a held last frame, a
retimed clip, a text laid over its time with alpha fades, and the person's end card (no studio card).
The film is exactly the plan's length, and an event with no mode still builds the ad's command
as it always did."""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest

import stitch
import timeline

HERE = Path(__file__).parent
HAVE_FFMPEG = bool(shutil.which("ffmpeg") and shutil.which("ffprobe"))
needs_ffmpeg = pytest.mark.skipif(not HAVE_FFMPEG, reason="needs ffmpeg and ffprobe")

RED, GREEN, BLUE, YELLOW = (255, 0, 0), (0, 255, 0), (0, 0, 255), (255, 255, 0)


def ff(*args: str) -> None:
    r = subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", *args], capture_output=True, text=True)
    assert r.returncode == 0, r.stderr


def solid(path: Path, colour: str, seconds: float) -> Path:
    ff("-f", "lavfi", "-i", f"color=c={colour}:s=320x180:r=24:d={seconds}", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(path))
    return path


def png(path: Path, colour: str, band: bool = False) -> Path:
    """A 320x180 PNG: a solid card, or (band) a transparent picture with a white band at its foot (a caption)."""
    if band:
        ff("-f", "lavfi", "-i", "color=c=white:s=320x180,format=rgba,geq=r=255:g=255:b=255:a='255*between(Y,140,170)'",
           "-frames:v", "1", str(path))
    else:
        ff("-f", "lavfi", "-i", f"color=c={colour}:s=320x180", "-frames:v", "1", str(path))
    return path


def pixel(path: Path, t: float, xy=(160, 60)) -> tuple[int, int, int]:
    r = subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-ss", f"{t}", "-i", str(path), "-frames:v", "1",
                        "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], capture_output=True, check=True)
    w = int(json.loads(subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width",
                                       "-of", "json", str(path)], capture_output=True, text=True, check=True).stdout)["streams"][0]["width"])
    i = (xy[1] * w + xy[0]) * 3
    return tuple(r.stdout[i:i + 3])


def near(got, want, tol=48) -> bool:
    return all(abs(a - b) <= tol for a, b in zip(got, want))


def render(tmp: Path, event: dict) -> tuple[dict, Path]:
    def get(key, dest):
        shutil.copy(tmp / key, dest)

    out = tmp / "out.mp4"
    results = {}
    res = stitch.run({"jobId": "job_timeline01", "mode": "timeline", "outKey": "ad.mp4", "resultKey": "ad.json", **event},
                     get=get, put=lambda key, src, mime: shutil.copy(src, out), put_json=lambda k, d: results.update(d),
                     ffmpeg="ffmpeg", ffprobe="ffprobe")
    assert res == results
    return res, out


@pytest.fixture
def media(tmp_path):
    solid(tmp_path / "red.mp4", "red", 4)
    solid(tmp_path / "green.mp4", "lime", 4)
    solid(tmp_path / "blue.mp4", "blue", 4)
    solid(tmp_path / "short.mp4", "red", 1)
    png(tmp_path / "card.png", "yellow")
    png(tmp_path / "caption.png", "white", band=True)
    return tmp_path


# The plan (ad time):  0-2 red (fade in 0.5) | 2-3.5 green | 3.5-5 blue, dissolved in over 0.5 |
# 5-5.5 black gap | 5.5-7 short red: 1 s of footage held 0.5 | 7-8 card, dipped to black over 0.5.
PLAN = {
    "clips": [
        {"key": "red.mp4", "startS": 0, "inS": 0, "outS": 2, "fadeInS": 0.5},
        {"key": "green.mp4", "startS": 2, "inS": 0.5, "outS": 2},
        {"key": "blue.mp4", "startS": 3.5, "inS": 1, "outS": 2.5, "transitionIn": {"kind": "dissolve", "s": 0.5}},
        {"key": "short.mp4", "startS": 5.5, "inS": 0, "outS": 1, "holdS": 0.5},
    ],
    "texts": [{"key": "caption.png", "fromS": 2.5, "toS": 4, "fadeInS": 0.25, "fadeOutS": 0.25}],
    "endCard": {"key": "card.png", "s": 1, "transitionIn": {"kind": "dip_black", "s": 0.5}},
    "lengthS": 8,
}


@needs_ffmpeg
def test_the_film_is_the_plans_length_then_the_roll_up(media):
    res, out = render(media, PLAN)
    assert res["ok"], res
    assert res["lengthS"] == 8
    assert abs(res["durationS"] - 8) <= 0.05, res


@needs_ffmpeg
def test_clips_sit_at_their_times_with_fades_transitions_a_gap_and_a_hold(media):
    _, out = render(media, PLAN)
    assert sum(pixel(out, 0.02)) < 60                       # faded in from black
    assert near(pixel(out, 0.25), (RED[0] // 2, 0, 0), 60)  # halfway up the fade
    assert near(pixel(out, 1.0), RED)
    assert near(pixel(out, 2.8), GREEN)
    mid = pixel(out, 3.75)                                  # inside the dissolve: green and blue at once
    assert mid[1] > 40 and mid[2] > 40, mid
    assert near(pixel(out, 4.6), BLUE)
    assert sum(pixel(out, 5.25)) < 40                       # the gap is black
    assert near(pixel(out, 6.0), RED)
    assert near(pixel(out, 6.8), RED)                       # the held last frame
    assert sum(pixel(out, 7.25)) < 200                      # the middle of the dip: darker than the red before and the card after
    assert near(pixel(out, 7.8), YELLOW)


@needs_ffmpeg
def test_text_shows_at_its_time_only(media):
    _, out = render(media, PLAN)
    band = (160, 155)
    assert near(pixel(out, 3.0, band), (255, 255, 255), 40)  # over green, fully in
    assert near(pixel(out, 2.2, band), GREEN)                # before it
    assert near(pixel(out, 4.4, band), BLUE)                 # after it
    fading = pixel(out, 2.6, band)                           # 0.1 s into a 0.25 s fade: part way
    assert fading != pixel(out, 3.0, band) and fading[0] > 30, fading


@needs_ffmpeg
def test_a_retimed_clip_and_a_dip_to_white(media):
    plan = {"clips": [{"key": "red.mp4", "startS": 0, "inS": 0, "outS": 2.4, "speed": 1.2},
                      {"key": "blue.mp4", "startS": 2, "inS": 0, "outS": 1, "transitionIn": {"kind": "dip_white", "s": 0.5}}],
            "lengthS": 3}
    res, out = render(media, plan)
    assert res["ok"] and abs(res["durationS"] - 3) <= 0.05, res
    assert near(pixel(out, 1.0), RED)
    assert sum(pixel(out, 2.25)) > 600  # the middle of the dip is white
    assert near(pixel(out, 2.8), BLUE)


@needs_ffmpeg
def test_a_plan_whose_length_does_not_add_up_or_whose_clips_overlap_is_refused(media):
    res, _ = render(media, {**PLAN, "lengthS": 9})
    assert not res["ok"] and res["code"] == "bad_clip" and "cannot be rendered" in res["error"]
    overlap = json.loads(json.dumps(PLAN))
    overlap["clips"][1]["startS"] = 1.5
    overlap["lengthS"] = 7.5
    res, _ = render(media, overlap)
    assert not res["ok"] and "overlaps" in res["error"]


def test_pieces_place_gaps_and_lend_handles():
    clips = [{"startS": 0.5, "inS": 0, "outS": 1}, {"startS": 1.5, "inS": 0, "outS": 1, "transitionIn": {"kind": "dissolve", "s": 0.5}},
             {"startS": 3, "inS": 0, "outS": 1, "transitionIn": {"kind": "dissolve", "s": 0.5}}]
    got = timeline.pieces(clips, {"s": 1, "transitionIn": {"kind": "dip_black"}})
    assert [(p["kind"], p["at"], p["len"], p["join"], p["handle"]) for p in got] == [
        ("gap", 0.0, 0.5, ("cut", 0.0), 0.0),
        ("clip", 0.5, 1.0, ("cut", 0.0), 0.5),
        ("clip", 1.5, 1.0, ("dissolve", 0.5), 0.0),
        ("gap", 2.5, 0.5, ("cut", 0.0), 0.0),          # a transition across a gap is a cut
        ("clip", 3.0, 1.0, ("cut", 0.0), 0.5),
        ("card", 4.0, 1.0, ("dip_black", 0.5), 0.0),   # the default length
    ]


def test_an_event_with_no_mode_still_builds_the_ads_command():
    """Old stitch requests stay byte-identical with the timeline mode beside them (snapshots/ad_command.json)."""
    want = json.loads((HERE / "snapshots" / "ad_command.json").read_text())
    clips = [{"path": "/tmp/c0.mp4", "trimS": 4.5, "inS": 0}, {"path": "/tmp/c1.mp4", "transition": {"kind": "cut"}},
             {"path": "/tmp/c2.png", "still": True, "trimS": 3, "transition": {"kind": "cut", "s": 1}}]
    cmd = stitch.build_command("ffmpeg", clips, (1280, 720), "/tmp/ad.mp4")
    assert cmd == want["two_clips_and_a_still"]


def loudness(path: Path, start: float, seconds: float) -> float:
    """The mean volume (dB) of the sound from `start` for `seconds`; -91 is silence."""
    r = subprocess.run(["ffmpeg", "-hide_banner", "-ss", f"{start}", "-t", f"{seconds}", "-i", str(path), "-map", "0:a",
                        "-af", "volumedetect", "-f", "null", "-"], capture_output=True, text=True)
    for line in r.stderr.splitlines():
        if "mean_volume" in line:
            return float(line.split("mean_volume:")[1].split("dB")[0])
    return -91.0


@needs_ffmpeg
def test_the_ad_keeps_each_clips_own_sound_until_sound_mixes_one(media):
    # Owner 2026-11-18: the master render keeps the clips' sound, as the cut-downs do. A clip with a tone, a
    # silent clip after it; the end card is silent.
    ff("-f", "lavfi", "-i", "color=c=red:s=320x180:r=24:d=4", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=4",
       "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(media / "tone.mp4"))
    plan = {"clips": [{"key": "tone.mp4", "startS": 0, "inS": 0.5, "outS": 2.5},
                      {"key": "blue.mp4", "startS": 2, "inS": 0, "outS": 1, "transitionIn": {"kind": "dissolve", "s": 0.5}}],
            "endCard": {"key": "card.png", "s": 1}, "lengthS": 4}
    res, out = render(media, plan)
    assert res["ok"] and abs(res["durationS"] - 4) <= 0.1, res
    assert loudness(out, 0.2, 1.0) > -40          # the tone
    assert loudness(out, 2.6, 0.3) < -60          # the silent clip after the crossfade
    assert loudness(out, 4.2, 1.5) < -60          # the roll-up
    assert near(pixel(out, 1.0), RED)


def test_a_timeline_ad_carries_no_studio_card_in_its_command():
    """A client ad never carries the studio card (owner 2026-11-23): no card pieces, no 2.5 s of silence after the
    film, and the film's own end card is the last piece."""
    clips = [{"path": "/tmp/c0.mp4", "startS": 0, "inS": 0, "outS": 3}]
    card = {"path": "/tmp/card.png", "s": 1}
    cmd = timeline.build_command("ffmpeg", clips, [], card, (1280, 720), "/tmp/o.mp4")
    g = cmd[cmd.index("-filter_complex") + 1]
    assert "[card]" not in g and "[acard]" not in g and "[film]null[out]" in g
    assert not any(a.startswith("color=c=") and "2.5" in a for a in cmd)
    assert timeline.film_length(clips, card) == 4


# Part 3 of features/pt-media-inputs.clan: an audio file linked into the Film as a track plays under it at one level.
def tone_file(path: Path, hz: int, seconds: float, ext_args: tuple[str, ...] = ("-c:a", "libmp3lame", "-b:a", "128k")) -> Path:
    ff("-f", "lavfi", "-i", f"sine=frequency={hz}:sample_rate=48000:duration={seconds}", *ext_args, str(path))
    return path


def test_no_tracks_leaves_the_sound_graph_as_it_was():
    clips = [{"path": "/tmp/c0.mp4", "startS": 0, "inS": 0, "outS": 3, "audio": True}]
    before = timeline.build_command("ffmpeg", clips, [], None, (1280, 720), "/tmp/o.mp4")
    assert timeline.build_command("ffmpeg", clips, [], None, (1280, 720), "/tmp/o.mp4", tracks=[]) == before
    g = before[before.index("-filter_complex") + 1]
    assert "amix" not in g and g.endswith("[abody]atrim=duration=3,asetpts=PTS-STARTPTS[aout]")


def test_a_track_is_placed_at_its_start_and_level_and_summed_with_the_clips_sound():
    clips = [{"path": "/tmp/c0.mp4", "startS": 0, "inS": 0, "outS": 4, "audio": True}]
    tracks = [{"path": "/tmp/vo.mp3", "startS": 0.5, "inS": 1, "outS": 3, "gainDb": -6}]
    cmd = timeline.build_command("ffmpeg", clips, [], None, (1280, 720), "/tmp/o.mp4", tracks=tracks)
    assert cmd[cmd.index("/tmp/vo.mp3") - 1] == "-i"
    g = cmd[cmd.index("-filter_complex") + 1]
    assert "[1:a]atrim=start=1:end=3,asetpts=PTS-STARTPTS" in g
    assert "volume=-6dB,adelay=500:all=1,apad,atrim=duration=4" in g
    assert "[aclips][k0]amix=inputs=2:duration=first:dropout_transition=0:normalize=0" in g


@needs_ffmpeg
def test_a_track_plays_under_the_film_from_its_start_at_its_level(media):
    tone_file(media / "bed.mp3", 1000, 6)
    plan = {"clips": [{"key": "blue.mp4", "startS": 0, "inS": 0, "outS": 4}], "lengthS": 4}
    loud, _ = render(media, {**plan, "tracks": [{"key": "bed.mp3", "startS": 1, "inS": 0, "outS": 2, "gainDb": 0}]})
    assert loud["ok"] and abs(loud["durationS"] - 4) <= 0.1, loud
    out = media / "out.mp4"
    assert loudness(out, 0.1, 0.7) < -60             # silent clip, before the track starts
    at0 = loudness(out, 1.5, 1.0)
    assert at0 > -30, at0                             # the tone, from 1 s
    quiet, _ = render(media, {**plan, "tracks": [{"key": "bed.mp3", "startS": 1, "inS": 0, "outS": 2, "gainDb": -12}]})
    assert quiet["ok"], quiet
    at12 = loudness(out, 1.5, 1.0)
    assert abs((at0 - at12) - 12) <= 1.5, (at0, at12)  # one level for the whole track
    assert loudness(out, 3.3, 0.6) < -60             # its 2 s window ended at 3 s of ad time


@needs_ffmpeg
def test_the_clips_own_sound_keeps_its_level_under_a_track(media):
    ff("-f", "lavfi", "-i", "color=c=red:s=320x180:r=24:d=4", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=4",
       "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(media / "tone.mp4"))
    tone_file(media / "vo.wav", 1000, 2, ("-c:a", "pcm_s16le"))
    plan = {"clips": [{"key": "tone.mp4", "startS": 0, "inS": 0, "outS": 4}], "lengthS": 4}
    render(media, plan)
    alone = loudness(media / "out.mp4", 0.2, 1.0)
    res, out = render(media, {**plan, "tracks": [{"key": "vo.wav", "startS": 2, "inS": 0, "outS": 2, "gainDb": -6}]})
    assert res["ok"], res
    assert abs(loudness(out, 0.2, 1.0) - alone) <= 1.0  # not turned down by the mix
    assert loudness(out, 2.3, 1.0) > alone + 0.5        # the track adds to it from 2 s


@needs_ffmpeg
def test_a_track_that_plays_nothing_inside_the_film_is_refused(media):
    tone_file(media / "bed.mp3", 1000, 2)
    res, _ = render(media, {"clips": [{"key": "blue.mp4", "startS": 0, "inS": 0, "outS": 2}], "lengthS": 2,
                            "tracks": [{"key": "bed.mp3", "startS": 2, "inS": 0, "outS": 1, "gainDb": 0}]})
    assert not res["ok"] and "track 1 plays nothing inside the film" in res["error"]


# UAT 2026-12-11 (#61): the film's size from the relay; each clip fills it, centre-cropped; texts drawn at it.
@needs_ffmpeg
def test_a_square_film_from_wide_clips_is_square_and_filled_edge_to_edge(media):
    # A 320x180 clip, its left and right quarters red and its middle blue: cut square, only the blue middle is left.
    ff("-f", "lavfi", "-i", "color=c=red:s=320x180:r=24:d=2", "-vf", "drawbox=x=70:y=0:w=180:h=180:color=blue:t=fill",
       "-c:v", "libx264", "-pix_fmt", "yuv420p", str(media / "wide.mp4"))
    res, out = render(media, {"clips": [{"key": "wide.mp4", "startS": 0, "inS": 0, "outS": 2}], "lengthS": 2, "size": [180, 180]})
    assert res["ok"] and (res["w"], res["h"]) == (180, 180), res
    assert near(pixel(out, 1.0, (4, 90)), BLUE) and near(pixel(out, 1.0, (175, 90)), BLUE)  # no bars, no red at the edges


@needs_ffmpeg
def test_without_a_size_the_film_keeps_the_first_clips(media):
    res, _ = render(media, {"clips": [{"key": "red.mp4", "startS": 0, "inS": 0, "outS": 1}], "lengthS": 1})
    assert res["ok"] and (res["w"], res["h"]) == (320, 180), res


def test_film_size_is_the_events_else_the_first_clips_even_and_capped():
    first = {"w": 1280, "h": 720}
    assert timeline.film_size({"size": [1280, 1280]}, first) == (1280, 1280)
    assert timeline.film_size({"size": [2160, 3840]}, first) == (720, 1280)
    assert timeline.film_size({}, first) == (1280, 720)
    assert timeline.film_size({"size": [0, 720]}, first) == (1280, 720)


def test_clips_fill_the_film_and_texts_are_fitted_never_stretched():
    clips = [{"path": "/tmp/c0.mp4", "startS": 0, "inS": 0, "outS": 3}]
    texts = [{"path": "/tmp/t0.png", "fromS": 1, "toS": 2}]
    cmd = timeline.build_command("ffmpeg", clips, texts, {"path": "/tmp/card.png", "s": 1}, (1280, 1280), "/tmp/o.mp4")
    g = cmd[cmd.index("-filter_complex") + 1]
    clip = next(p for p in g.split(";") if p.startswith("[0:v]"))
    assert "scale=1280:1280:force_original_aspect_ratio=increase,crop=1280:1280" in clip and ",pad=" not in clip
    card = next(p for p in g.split(";") if p.startswith("[1:v]"))
    assert "force_original_aspect_ratio=decrease,pad=1280:1280" in card  # the logo is never cut
    text = next(p for p in g.split(";") if p.startswith("[2:v]"))
    assert "force_original_aspect_ratio=decrease,pad=1280:1280:(ow-iw)/2:(oh-ih)/2:color=black@0" in text


# UAT 2026-12-11 (#105/#106): a caption costs only its own seconds, and a render that runs long writes its error.
def test_each_text_is_read_only_for_its_own_span_and_moved_to_its_time():
    clips = [{"path": "/tmp/c0.mp4", "startS": 0, "inS": 0, "outS": 45}]
    texts = [{"path": f"/tmp/t{j}.png", "fromS": 1 + j * 6, "toS": 5.5 + j * 6, "fadeInS": 0.25, "fadeOutS": 0.5} for j in range(7)]
    cmd = timeline.build_command("ffmpeg", clips, texts, None, (1280, 720), "/tmp/o.mp4")
    for j in range(7):
        i = cmd.index(f"/tmp/t{j}.png")
        assert cmd[i - 3:i - 1] == ["-t", "4.5"]  # 4.5 s of picture, not the film's 45
    g = cmd[cmd.index("-filter_complex") + 1]
    t3 = next(p for p in g.split(";") if p.startswith("[4:v]"))
    # Its fades in its own time, then shifted to 19 s; YUV all the way, no RGB round trip of the film per caption.
    assert "format=yuva420p,fade=t=in:st=0:d=0.25:alpha=1,fade=t=out:st=4:d=0.5:alpha=1,setpts=PTS-STARTPTS+19/TB[t3]" in t3
    assert "overlay=0:0:format=yuv420:eof_action=pass:enable='between(t,19,23.5)'" in g
    assert "format=auto" not in g


def test_ffmpeg_stops_before_the_function_does():
    assert stitch.ffmpeg_timeout() == stitch.FFMPEG_TIMEOUT_S < 600
    assert stitch.ffmpeg_timeout(lambda: 880_000) == 880 - stitch.REPORT_S
    assert stitch.ffmpeg_timeout(lambda: 5_000) == 10.0


@needs_ffmpeg
def test_a_render_that_runs_long_writes_a_clear_error(media, monkeypatch):
    seen = {}

    def slow(cmd, **kw):
        if cmd[0] == "ffmpeg" and "-filter_complex" in cmd:
            seen["timeout"] = kw["timeout"]
            raise subprocess.TimeoutExpired(cmd, kw["timeout"])
        return real(cmd, **kw)

    real = subprocess.run
    monkeypatch.setattr(subprocess, "run", slow)
    results = {}

    def get(key, dest):
        shutil.copy(media / key, dest)

    res = stitch.run({"jobId": "job_slow", "mode": "timeline", "outKey": "ad.mp4", "resultKey": "ad.json", **PLAN},
                     get=get, put=lambda *a: None, put_json=lambda k, d: results.update(d), ffmpeg="ffmpeg", ffprobe="ffprobe",
                     time_left=lambda: 870_000)
    assert seen["timeout"] == 870 - stitch.REPORT_S
    assert res == results and not res["ok"]
    assert res["error"].startswith("The film took longer than 14 minutes to render and was stopped.") and "/tmp" not in res["error"]
