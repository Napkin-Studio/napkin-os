"""A continuous move in segments (features/make-together-continuous.clan), on real ffmpeg: where a segment
really ends (a snap trimmed), how far its ends are from the storyboard's frames, and the segments joined with
each shared frame shown once."""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import pytest

import chain
import stitch
from test_assembly import needs_ffmpeg

FPS = 24


def ff(*args: str) -> None:
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", *args], check=True)


def moving(path: Path, frames: int, snap: str | None = None, snap_frames: int = 0, start: int = 0, step: int = 2,
           hold: int = 0) -> Path:
    """A slow pan over testsrc2 (a small, even change every frame, `step` px), `frames` long; with `snap`, its last
    `snap_frames` frames are that colour instead (what a model's paste-in looks like); with `hold`, its last `hold`
    frames stand still (what a model easing into its last frame looks like)."""
    pan = (f"testsrc2=s=640x360:r={FPS},crop=320:180:'min(300,(min(n,{frames - 1 - hold})+{start})*{step})':40,"
           f"trim=end_frame={frames - snap_frames},setpts=PTS-STARTPTS,format=yuv420p")
    if snap:
        graph = (f"[0:v]{pan.split(',', 1)[1]}[a];[1:v]trim=end_frame={snap_frames},setpts=PTS-STARTPTS,format=yuv420p[b];"
                 "[a][b]concat=n=2:v=1:a=0[v]")
        ff("-f", "lavfi", "-i", f"testsrc2=s=640x360:r={FPS}", "-f", "lavfi", "-i", f"color=c={snap}:s=320x180:r={FPS}",
           "-filter_complex", graph, "-map", "[v]", "-r", str(FPS),     # concat sets no rate: ffmpeg 7 would write 25
           "-c:v", "libx264", "-preset", "veryfast", "-crf", "12", str(path))
    else:
        ff("-f", "lavfi", "-i", pan, "-c:v", "libx264", "-preset", "veryfast", "-crf", "12", str(path))
    return path


def run(tmp_path: Path, event: dict) -> tuple[dict, dict]:
    store: dict = {}
    puts: dict = {}

    def put(key, src, _type):
        shutil.copy(src, tmp_path / f"out-{key.replace('/', '_')}")
        puts[key] = tmp_path / f"out-{key.replace('/', '_')}"
    res = stitch.run({"jobId": "j", "resultKey": "r.json", **event}, get=lambda key, dest: shutil.copy(tmp_path / key, dest),
                     put=put, put_json=lambda key, d: store.__setitem__(key, d), ffmpeg="ffmpeg", ffprobe="ffprobe")
    assert store["r.json"] == res
    return res, puts


def frame(src: Path, n: int, dest: Path) -> Path:
    ff("-i", str(src), "-vf", f"select=eq(n\\,{n})", "-vsync", "0", "-frames:v", "1", str(dest))
    return dest


def test_natural_end_trims_a_spike_and_nothing_else():
    calm = [1.0] * 40
    assert chain.natural_end(calm) == (40, 0, 1.0, 1.0)
    end, trimmed, spike, _ = chain.natural_end(calm + [30.0, 25.0])  # the last two changes snap
    assert (end, trimmed) == (40, 2) and spike == 30.0
    # a busy clip moves a lot all through: a large change is not a snap unless it stands out
    busy = [12.0, 14.0, 11.0] * 10
    assert chain.natural_end(busy)[1] == 0
    # never more than trimMax, never below the floor
    assert chain.natural_end(calm + [30.0] * 6)[1] == chain.TRIM_MAX
    assert chain.natural_end([0.1] * 20 + [2.0])[1] == 0


def test_held_cuts_a_still_end_and_no_more():
    moving_then_still = [1.0] * 40 + [0.1] * 6
    assert chain.held(moving_then_still, 46, 1.0, 12) == 6
    assert chain.held(moving_then_still, 46, 1.0, 4) == 4          # never more than holdMax
    assert chain.held([1.0] * 40, 40, 1.0, 12) == 0                 # a clip moving to its end keeps it
    assert chain.held([0.1] * 10, 10, 1.0, 12) == 9                 # never its first frame
    assert chain.held(moving_then_still, 46, 1.0, 0) == 0           # asked for none (a model that snaps)


def test_speeds_play_the_slower_side_of_a_join_faster():
    # the first ends at half the pace the second starts at: the first is played faster, up to the most
    assert chain.speeds([(1.0, 0.5), (1.0, 1.0)], 1.5) == [1.5, 1.0]
    assert chain.speeds([(1.0, 0.8), (1.0, 1.0)], 1.5) == [1.25, 1.0]
    # the second starts slower than the first ends: the second
    assert chain.speeds([(1.0, 1.0), (0.5, 1.0)], 1.5) == [1.0, 1.5]
    # alike at the join (under PACE_GAP): neither; never slowed
    assert chain.speeds([(1.0, 1.0), (0.9, 1.0)], 1.5) == [1.0, 1.0]
    # a middle segment slow at both ends: the larger need
    assert chain.speeds([(1, 1.0), (0.7, 0.5), (1.0, 1)], 1.5) == [1.0, 1.5, 1.0]


@needs_ffmpeg
def test_seg_end_cuts_a_held_end_when_asked(tmp_path):
    moving(tmp_path / "seg.mp4", 48, hold=8)
    res, _ = run(tmp_path, {"mode": "seg_end", "key": "seg.mp4", "stillKey": "end.png", "holdMax": 12})
    assert res["held"] == 8 and res["endFrame"] == 39 and res["trimmed"] == 0
    res, _ = run(tmp_path, {"mode": "seg_end", "key": "seg.mp4", "stillKey": "end.png"})
    assert res["held"] == 0 and res["endFrame"] == 47


@needs_ffmpeg
def test_seg_end_keeps_a_clean_end_and_gives_its_last_frame(tmp_path):
    moving(tmp_path / "seg.mp4", 48)
    res, puts = run(tmp_path, {"mode": "seg_end", "key": "seg.mp4", "stillKey": "end.png"})
    assert res["ok"] and res["frames"] == 48 and res["endFrame"] == 47 and res["trimmed"] == 0
    assert res["still"]["sha256"].startswith("sha256:") and puts["end.png"].exists()
    # the still is the clip's last frame
    last = frame(tmp_path / "seg.mp4", 47, tmp_path / "last.png")
    assert chain.score("ffmpeg", str(puts["end.png"]), str(last), 320, 180, str(tmp_path)) > 0.98


@needs_ffmpeg
def test_seg_end_trims_a_snap_at_the_end(tmp_path):
    moving(tmp_path / "seg.mp4", 48, snap="red", snap_frames=2)
    res, puts = run(tmp_path, {"mode": "seg_end", "key": "seg.mp4", "stillKey": "end.png"})
    assert res["ok"] and res["trimmed"] >= 1 and res["endFrame"] <= 46 and res["spike"] > chain.SPIKE_X
    kept = frame(tmp_path / "seg.mp4", 45, tmp_path / "kept.png")
    assert chain.score("ffmpeg", str(puts["end.png"]), str(kept), 320, 180, str(tmp_path)) > 0.9


@needs_ffmpeg
def test_seg_end_scores_the_ends_against_the_storyboard(tmp_path):
    moving(tmp_path / "seg.mp4", 48)
    frame(tmp_path / "seg.mp4", 0, tmp_path / "f1.png")
    ff("-f", "lavfi", "-i", "mandelbrot=s=320x180", "-frames:v", "1", str(tmp_path / "far.png"))
    res, _ = run(tmp_path, {"mode": "seg_end", "key": "seg.mp4", "stillKey": "end.png", "firstTargetKey": "f1.png",
                            "lastTargetKey": "far.png"})
    assert res["firstScore"] > 0.95 and res["lastScore"] < res["firstScore"] - 0.3


@needs_ffmpeg
def test_chain_joins_on_the_shared_frame_shown_once(tmp_path):
    moving(tmp_path / "a.mp4", 48, snap="red", snap_frames=2)   # ends on frame 45 once trimmed
    moving(tmp_path / "b.mp4", 48, start=45)                   # starts on that frame
    res, puts = run(tmp_path, {"mode": "chain", "segments": [{"key": "a.mp4", "endFrame": 45}, {"key": "b.mp4", "endFrame": 47}],
                               "outKey": "move.mp4"})
    assert res["ok"] and (res["w"], res["h"]) == (320, 180)
    assert res["durationS"] == round((46 + 47) / FPS, 3)
    assert res["joins"] == [round(46 / FPS, 3)]
    assert res["segments"][0] == {"fromS": 0.0, "toS": round(46 / FPS, 3)}
    assert res["segments"][1]["fromS"] == round(45 / FPS, 3)
    # no red frame got through, and the pan never jumps at the join
    changes = chain.motion("ffmpeg", str(puts["move.mp4"]))
    assert chain.natural_end(changes)[1] == 0 and max(changes) < chain.SPIKE_X * sorted(changes)[len(changes) // 2]


@needs_ffmpeg
def test_chain_plays_a_slow_segment_faster_up_to_speed_max(tmp_path):
    moving(tmp_path / "a.mp4", 48, step=1)                     # a slow pan...
    moving(tmp_path / "b.mp4", 48, start=47 // 3, step=3)       # ...then three times as fast
    segs = [{"key": "a.mp4", "endFrame": 47}, {"key": "b.mp4", "endFrame": 47}]
    res, puts = run(tmp_path, {"mode": "chain", "segments": segs, "speedMax": 1.5, "outKey": "move.mp4"})
    assert res["ok"] and res["segments"][0]["speed"] == 1.5 and "speed" not in res["segments"][1]
    assert res["joins"] == [round(32 / FPS, 3)]                 # 48 frames at 1.5x: 32
    assert res["durationS"] == round((32 + 47) / FPS, 3)
    # without speedMax, as before
    res, _ = run(tmp_path, {"mode": "chain", "segments": segs, "outKey": "move.mp4"})
    assert "speed" not in res["segments"][0] and res["durationS"] == round((48 + 47) / FPS, 3)


@needs_ffmpeg
def test_chain_refuses_a_single_segment_with_words(tmp_path):
    moving(tmp_path / "a.mp4", 24)
    res, _ = run(tmp_path, {"mode": "chain", "segments": [{"key": "a.mp4", "endFrame": 23}], "outKey": "m.mp4"})
    assert res == {"ok": False, "error": "Could not join the segments."}


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(pytest.main([__file__]))
