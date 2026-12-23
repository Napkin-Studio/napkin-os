"""A continuous move made in segments (features/make-together-continuous.clan): stitch's two modes for it.

The relay chains a joined box as clips, each starting on the previous clip's real last frame. Between two
clips it asks seg_end for that frame; at the end it asks chain for the one clip the box lands as.

  seg_end {jobId, mode: "seg_end", key, stillKey, spikeX?, floor?, trimMax?, firstTargetKey?, lastTargetKey?,
           resultKey}
          -> {ok, takeS, fps, frames, endFrame, trimmed, spike, median, still: {sha256, bytes},
              firstScore?, lastScore?}
          A model that cannot reach the frame it was given pastes it in over the last frames: a "snap", a
          frame-to-frame change far above the clip's own (the 2026-11-25 tests: 5.8x to 14.8x the median).
          The change between neighbouring frames is measured in grey at MOTION_W x MOTION_H; the first of the
          clip's last `trimMax` changes above both `floor` and `spikeX` times the median is a snap, and the clip
          ends on the frame before it. endFrame is the last frame kept (0-based), trimmed how many
          went, spike the largest of the last LOOK changes over the median (before trimming). The kept last
          frame is written to stillKey as a lossless PNG: the next clip starts on it.
          firstTargetKey / lastTargetKey (pictures): the SSIM in grey at DRIFT_SIDE of the clip's first frame,
          and of its kept last frame, against them (how far a clip made from references drifted from the
          storyboard's frames: the composition, not the detail).
  chain   {jobId, mode: "chain", segments: [{key, endFrame}], outKey, resultKey}
          -> {ok, sha256, bytes, w, h, fps, durationS, joins: [at_s, ...], segments: [{fromS, toS}]}
          The segments in order as one clip: each cut after its endFrame; every segment after the first
          starts on the frame the one before ended on, so its first frame is dropped (shown once). All are
          conformed to the first segment's size and rate. No sound (v1: one sound bed over the film in Edit).
          joins: where each later segment starts in the clip; segments: each one's window in it.
"""

from __future__ import annotations

import os
import re
import subprocess
from pathlib import Path

from splice import SpliceError, _rate, _run, _sha, probe

MOTION_W, MOTION_H = 64, 36
LOOK = 3            # the last changes a snap is looked for in
SPIKE_X = 3.0       # a change this many times the clip's median ...
FLOOR = 6.0         # ... and above this (mean grey levels, 0-255) is a snap
TRIM_MAX = 3        # the most frames trimmed off a clip's end
LAND_SIDE = 640
# Drift is judged on the composition: at 640 px a busy scene's detail (shelves, glasses) took a start that kept
# the storyboard's frame to 0.35, while at 64 px it scored 0.87 and a different shot or an unrelated picture 0.2 or
# less (live check 2026-12-23, features/make-together-continuous.clan).
DRIFT_SIDE = 64
CHAIN_CRF = 14


def motion(ffmpeg: str, path: str) -> list[float]:
    """The mean absolute change in grey between each frame and the next, at MOTION_W x MOTION_H."""
    r = subprocess.run([ffmpeg, "-hide_banner", "-loglevel", "error", "-i", path, "-map", "0:v:0",
                        "-vf", f"scale={MOTION_W}:{MOTION_H},format=gray", "-f", "rawvideo", "-pix_fmt", "gray", "-"],
                       capture_output=True, timeout=300)
    if r.returncode != 0:
        raise SpliceError(f"ffmpeg failed: {r.stderr.decode(errors='replace').strip()[-600:]}")
    raw = r.stdout
    size = MOTION_W * MOTION_H
    frames = [raw[i:i + size] for i in range(0, len(raw) - size + 1, size)]
    return [sum(abs(a - b) for a, b in zip(frames[i], frames[i + 1])) / size for i in range(len(frames) - 1)]


def natural_end(changes: list[float], spike_x: float = SPIKE_X, floor: float = FLOOR,
                trim_max: int = TRIM_MAX) -> tuple[int, int, float, float]:
    """(endFrame, trimmed, spike, median) for a clip of len(changes) + 1 frames. A pasted-in frame jumps once and
    may then hold still, so the clip is cut before the first snap among its last `trim_max` changes."""
    if not changes:
        return 0, 0, 0.0, 0.0
    s = sorted(changes)
    median = (s[len(s) // 2] + s[(len(s) - 1) // 2]) / 2
    spike = max(changes[-LOOK:]) / max(median, 0.05)
    bar = max(floor, spike_x * median)
    tail = range(max(1, len(changes) - trim_max), len(changes))
    end = next((i for i in tail if changes[i] > bar), len(changes))  # change i is frame i to i + 1: keep frame i
    return end, len(changes) - end, round(spike, 2), round(median, 3)


def _picture(path: str) -> str:
    """ffmpeg reads a picture by its extension: name the file for what it is."""
    from stitch import still_ext  # beside this file

    named = path + (still_ext(path) or ".png")
    os.rename(path, named)
    return named


def score(ffmpeg: str, a: str, b: str, w: int, h: int, tmp: str, side: int = LAND_SIDE) -> float:
    """SSIM in grey at `side` px on the long side between two pictures (b scaled to a's shape)."""
    k = side / max(w, h)
    sw, sh = max(2, round(w * k / 2) * 2), max(2, round(h * k / 2) * 2)
    stats = os.path.join(tmp, "score.log")
    _run([ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-i", a, "-i", b, "-filter_complex",
          f"[0:v]scale={sw}:{sh},format=gray[a];[1:v]scale={sw}:{sh},format=gray[b];[a][b]ssim=stats_file={stats}",
          "-f", "null", "-"])
    m = re.search(r"All:([0-9.]+)", Path(stats).read_text())
    if not m:
        raise SpliceError("the frames could not be compared")
    return round(float(m.group(1)), 3)


def _frame(ffmpeg: str, src: str, n: int, dest: str) -> None:
    _run([ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-i", src, "-map", "0:v:0",
          "-vf", f"select=eq(n\\,{n})", "-vsync", "0", "-frames:v", "1", dest])


def seg_end(event: dict, *, get, put, ffmpeg: str, ffprobe: str, tmp: str) -> dict:
    src = os.path.join(tmp, "segment.mp4")
    get(event["key"], src)
    p = probe(ffprobe, src)
    changes = motion(ffmpeg, src)
    if not changes:
        raise SpliceError("the clip has fewer than two frames")
    end, trimmed, spike, median = natural_end(changes, float(event.get("spikeX", SPIKE_X)),
                                              float(event.get("floor", FLOOR)), int(event.get("trimMax", TRIM_MAX)))
    still = os.path.join(tmp, "end.png")
    _frame(ffmpeg, src, end, still)
    sha, size = _sha(still)
    put(event["stillKey"], still, "image/png")
    out = {"ok": True, "takeS": round(p["frames"] / p["fps"], 3), "fps": round(p["fps"], 3), "frames": len(changes) + 1,
           "endFrame": end, "trimmed": trimmed, "spike": spike, "median": median, "still": {"sha256": sha, "bytes": size}}
    if event.get("firstTargetKey"):
        first = os.path.join(tmp, "first.png")
        _frame(ffmpeg, src, 0, first)
        target = os.path.join(tmp, "first-target")
        get(event["firstTargetKey"], target)
        out["firstScore"] = score(ffmpeg, first, _picture(target), p["w"], p["h"], tmp, DRIFT_SIDE)
    if event.get("lastTargetKey"):
        target = os.path.join(tmp, "last-target")
        get(event["lastTargetKey"], target)
        out["lastScore"] = score(ffmpeg, still, _picture(target), p["w"], p["h"], tmp, DRIFT_SIDE)
    return out


def chain(event: dict, *, get, put, ffmpeg: str, ffprobe: str, tmp: str) -> dict:
    segs = event.get("segments") or []
    if len(segs) < 2:
        raise SpliceError("a chain needs two segments or more")
    paths, probes = [], []
    for i, s in enumerate(segs):
        path = os.path.join(tmp, f"seg{i}.mp4")
        get(s["key"], path)
        paths.append(path)
        probes.append(probe(ffprobe, path))
    first = probes[0]
    w, h, rate = first["w"], first["h"], first["rate"]
    parts, windows, joins, at = [], [], [], 0
    for i, (s, p) in enumerate(zip(segs, probes)):
        end = int(s["endFrame"])
        start = 1 if i else 0  # a later segment's first frame is the one before's last
        if not start <= end < p["frames"]:
            raise SpliceError(f"segment {i + 1} ends at frame {end} of {p['frames']}")
        n = end - start + 1
        parts.append(f"[{i}:v]fps={_rate(rate)},trim=start_frame={start}:end_frame={end + 1},setpts=PTS-STARTPTS,"
                     f"scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,setsar=1,"
                     f"format=yuv420p[s{i}]")
        if i:
            joins.append(round(at / float(rate), 3))
        windows.append({"fromS": round(max(0, at - (1 if i else 0)) / float(rate), 3), "toS": round((at + n) / float(rate), 3)})
        at += n
    graph = ";".join(parts) + ";" + "".join(f"[s{i}]" for i in range(len(segs))) + f"concat=n={len(segs)}:v=1:a=0[v]"
    out = os.path.join(tmp, "chain.mp4")
    inputs = [a for path in paths for a in ("-i", path)]
    _run([ffmpeg, "-hide_banner", "-loglevel", "error", "-y", *inputs, "-filter_complex", graph, "-map", "[v]", "-an",
          "-c:v", "libx264", "-preset", "veryfast", "-crf", str(CHAIN_CRF), "-pix_fmt", "yuv420p", "-r", _rate(rate),
          "-movflags", "+faststart", out])
    q = probe(ffprobe, out)
    if q["frames"] != at:
        raise SpliceError(f"the joined clip has {q['frames']} frames, not {at}")
    sha, size = _sha(out)
    put(event["outKey"], out, "video/mp4")
    return {"ok": True, "sha256": sha, "bytes": size, "w": q["w"], "h": q["h"], "fps": round(q["fps"], 3),
            "durationS": round(q["frames"] / q["fps"], 3), "joins": joins, "segments": windows}
