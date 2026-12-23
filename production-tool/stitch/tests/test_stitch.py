import json
import shutil
import subprocess
from pathlib import Path

import pytest

import stitch

HAVE_FFMPEG = bool(shutil.which("ffmpeg") and shutil.which("ffprobe"))
needs_ffmpeg = pytest.mark.skipif(not HAVE_FFMPEG, reason="needs ffmpeg and ffprobe")


def test_target_size_is_even_and_capped():
    assert stitch.target_size(1080, 1920) == (720, 1280)
    assert stitch.target_size(1281, 721) == (1280, 720)
    assert stitch.target_size(641, 481) == (640, 480)


# ── the command ───────────────────────────────────────────────────────────────

def test_command_normalises_trims_and_carries_no_studio_card():
    clips = [{"path": "/t/a.mp4", "trimS": 4.5}, {"path": "/t/b.mp4"}]
    cmd = stitch.build_command("ffmpeg", clips, (720, 1280), "/t/out.mp4")
    # trim goes before its own input only
    assert cmd[cmd.index("/t/a.mp4") - 3:cmd.index("/t/a.mp4") + 1] == ["-t", "4.5", "-i", "/t/a.mp4"]
    assert cmd[cmd.index("/t/b.mp4") - 1] == "-i" and cmd[cmd.index("/t/b.mp4") - 2] != "4.5"
    graph = cmd[cmd.index("-filter_complex") + 1]
    assert graph.count("scale=720:1280:force_original_aspect_ratio=decrease") == 2
    # A client ad never carries the studio card (owner 2026-11-23): two clips, one concat, no card, no card pieces.
    assert "[v0][v1]concat=n=2:v=1:a=0[out]" in graph
    assert "[card]" not in graph and "overlay=" not in graph and "color=c=" not in " ".join(cmd)
    assert "-an" in cmd and cmd[-1] == "/t/out.mp4"
    assert "+faststart" in cmd


def test_no_event_line_is_drawn():
    cmd = stitch.build_command("ffmpeg", [{"path": "/t/a.mp4"}], (720, 1280), "/t/o.mp4")
    joined = " ".join(cmd)
    assert "drawtext" not in joined and "textfile" not in joined


def test_failure_writes_an_error_result():
    results = {}

    def get(key, dest):
        raise FileNotFoundError(key)

    out = stitch.run({"jobId": "job_x", "clips": [{"key": "out/x"}],
                      "outKey": "ads/x.mp4", "resultKey": "ads/x.json"},
                     get=get, put=lambda *a: None, put_json=lambda k, d: results.__setitem__(k, d),
                     ffmpeg="ffmpeg", ffprobe="ffprobe")
    assert out["ok"] is False and "FileNotFoundError" in out["error"]
    assert results["ads/x.json"] == out


# ── real ffmpeg ───────────────────────────────────────────────────────────────

def _stitch(tmp_path, job, specs, trims):
    src = tmp_path / "src"
    src.mkdir(exist_ok=True)
    for name, size, d in specs:
        subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i", f"testsrc=d={d}:s={size}:r=30",
                        "-pix_fmt", "yuv420p", str(src / f"{name}.mp4")], check=True)
    store = {}
    res = stitch.run(
        {"jobId": job, "clips": [{"key": f"{n}.mp4", **({"trimS": t} if t else {})} for (n, _, _), t in zip(specs, trims)],
         "outKey": "ads/x.mp4", "resultKey": "ads/x.json"},
        get=lambda key, dest: shutil.copy(src / key, dest),
        put=lambda key, p, mime: store.__setitem__(key, Path(p).read_bytes()),
        put_json=lambda key, d: store.__setitem__(key, json.dumps(d)),
        ffmpeg="ffmpeg", ffprobe="ffprobe")
    return res, store


@needs_ffmpeg
def test_real_ffmpeg_stitch(tmp_path):
    res, store = _stitch(tmp_path, "job_x", [("a", "320x568", 2), ("b", "480x480", 2)], [1, None])
    assert res["ok"], res
    assert (res["w"], res["h"]) == (320, 568)
    assert 2.9 <= res["durationS"] <= 3.1  # 1 s + 2 s: no studio card after them (owner 2026-11-23)
    assert res["sha256"].startswith("sha256:") and len(store["ads/x.mp4"]) == res["bytes"]
    assert "endCard" not in json.loads(store["ads/x.json"])


@needs_ffmpeg
def test_clips_longer_than_their_shots_are_cut_to_the_shots(tmp_path):
    # The FACET ad (2026-10-07): veo3.1_fast clips come back at 4, 6 or 8 s, and untrimmed
    # 15 s of shots made a 21 s ad. With trimS = each shot's duration_s, the ad is the sum of the shots.
    res, _ = _stitch(tmp_path, "job_t", [("a", "360x640", 4), ("b", "360x640", 6), ("c", "360x640", 8)], [3, 2, 4])
    assert res["ok"], res
    assert abs(res["durationS"] - (3 + 2 + 4)) <= 0.15
