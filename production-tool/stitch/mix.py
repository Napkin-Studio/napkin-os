"""The mix: every sound of an ad laid in time, balanced, ducked under the voice and brought to one
loudness. Beside stitch.py, which hands it an event with mode "audio" (sound with no picture: a radio ad)
and which, with timeline.py, calls mix_film when a film's event carries `mix`.

  mix = {"target": {"i", "tp"}, "musicUnderDb", "effectsUnderDb",
         "buses"?: {"native"|"voice"|"effects"|"music": {"gainDb"?, "muted"?}},
         "native"?: [{"clip", "gainDb"?, "mute"?}],
         "layers": [{"id", "bus": "voice"|"effects"|"music", "key", "atS", "inS"?, "outS"?, "gainDb"?,
                     "fadeInS"?, "fadeOutS"?, "loopToS"?, "treat"?,
                     "speed"?: 1 to 1.06, a voice only}]}

  {"jobId", "mode": "audio", "lengthS"?, "mix", "outKey": "….wav", "mp3Key"?, "stems"?: true,
   "stemKeys"?: {"voice", "effects", "music"}, "resultKey"}
writes a 48 kHz 16-bit stereo WAV at outKey, an MP3 (192k) at mp3Key (absent: outKey with .mp3), with
stems (or stemKeys) one WAV per bus (absent keys: outKey with -voice, -effects, -music), then resultKey =
  {"ok": true, "durationS", "wav": {"key", "sha256", "bytes"}, "mp3": {…}, "stems"?: {bus: {…}}, "report", "detail"}
or {"ok": false, "error"}, with "code": "bad_layer" and "layer" (its id) when one sound cannot be read.

  report = {"seconds", "lufs", "truePeak", "voiceOverMusicDb": number|null,
            "checks": {"length", "loudness", "peak", "clear"}, "speech": [{"fromS", "toS"}], "overS"?}
Every number is measured again on the finished file. `overS` is there only when a voice runs past the
length, and says by how much. `detail` is for the log and for tuning, not for people.

Times: atS and loopToS are ad time; inS and outS are the sound's own time, before speed. A voice line is trimmed to its
words, so atS is where its words start (less trimBeforeS). loopToS repeats the sound, its joins crossfaded,
until that ad time. speed plays a line a little faster at the same pitch, to fit an ad to its length; the
speech windows are measured after it.

How it is made, all numbers from contracts/audio-rules.json (the web preview reads the same table):
  1. each layer is decoded to 48 kHz stereo and measured. A voice line is trimmed, levelled, cleaned and
     compressed (voice_chain), then levelled again; treat false skips all of that but the level. Music and
     effects are levelled to their base loudness. Only then does a layer's own gainDb apply.
  2. the speech windows are measured from the lines themselves, and the duck envelope is built from them
     (duck_points): known before the mix is made, so it moves ahead of the words and is the same each time.
  3. each bus is summed and ducked; the music also gives up a little at 2.5 kHz while someone speaks.
  4. the buses are summed through a light glue compressor, measured, brought to the target through a
     true-peak limiter working at 192 kHz, and measured again until it is there or cannot be.

A sound-only mix is lengthS long to the sample. When a voice runs past it no word is cut: the file runs on
to the end of the words and checks.length is false. A film cannot run on past its picture, so there the
voice is faded at the end and checks.length is false. Without lengthS the mix ends with its last sound.

No numpy: ffmpeg does the sound, this file does the arithmetic (the Lambda carries neither more).

    python -m mix spec.json outdir      (from production-tool/stitch)
reads {"lengthS"?, "stems"?, "video"?, "mix"} with a layer's sound at "path" (beside the spec), and writes
mix.wav, mix.mp3, stems, report.json and, with a video, film.mp4: that picture with this mix on it.
"""

from __future__ import annotations

import hashlib
import json
import math
import os
import re
import subprocess
import sys
import tempfile
import wave
from array import array
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

RATE = 48000
FRAME_BYTES = 8  # one stereo float sample in the working files
ENV_RATE = 16000
BUSES = ("voice", "effects", "music")
SILENT = -70.0  # ebur128's floor: nothing was heard
RAW = ["-f", "f32le", "-ar", str(RATE), "-ac", "2"]
STEREO = "aformat=sample_fmts=fltp:channel_layouts=stereo"


def _rules() -> dict:
    """audio-rules.json: beside this file in the Lambda zip, in contracts/ in the repo."""
    here = Path(__file__).resolve().parent
    for p in (here / "audio-rules.json", here.parent / "contracts" / "audio-rules.json"):
        if p.exists():
            return json.loads(p.read_text())
    raise FileNotFoundError("audio-rules.json is missing: it ships beside mix.py")


RULES = _rules()


class BadLayer(RuntimeError):
    """One layer that cannot be mixed (ffmpeg cannot read it, or its speed is out of range): the result names it
    (`facts`: code bad_layer and the layer's id)."""

    def __init__(self, layer: dict, why: str = "One of the sounds could not be read. Make it again or upload another file, then mix."):
        super().__init__(why)
        self.facts = {"code": "bad_layer", "layer": layer.get("id")}


class Unmixed(RuntimeError):
    """ffmpeg refused a step of the mix."""


# --- arithmetic: no ffmpeg below this line until the runners ---------------------------------------------

def _n(x: float) -> str:
    return f"{round(float(x), 6):g}"


def _db(x: float) -> str:
    return f"{float(x):.3f}dB"


def samples(seconds: float) -> int:
    return round(float(seconds) * RATE)


def target_of(mix: dict) -> dict:
    t = mix.get("target") or RULES["defaults"]["target"]
    return dict(RULES["targets"][t]) if isinstance(t, str) else {"i": float(t["i"]), "tp": float(t["tp"])}


def under_db(mix: dict, bus: str) -> float:
    """How far a bus goes down under speech: always a cut, whichever sign it was written with."""
    v = mix.get(f"{bus}UnderDb")
    return -abs(float(RULES["defaults"][f"{bus}UnderDb"] if v is None else v))


def union(windows: list[tuple[float, float]], gap: float = 0.0) -> list[tuple[float, float]]:
    """Windows in order, those closer than `gap` made one."""
    out: list[tuple[float, float]] = []
    for a, b in sorted(w for w in windows if w[1] > w[0]):
        if out and a - out[-1][1] <= gap + 1e-9:
            out[-1] = (out[-1][0], max(out[-1][1], b))
        else:
            out.append((a, b))
    return out


def duck_shape(windows: list[tuple[float, float]]) -> list[tuple[float, float]]:
    """How far down the bed is over time, 0 (up) to 1 (fully down), as points joined by straight lines in dB.
    Windows closer than mergeGapS are one: the bed stays down over a breath. It starts to go down aheadS before
    the words and is down as they start, stays holdS after them, then takes liftS to come back. In a gap between
    mergeGapS and fullLiftGapS it comes only part of the way back (none at the one, all at the other), so a short
    pause does not make the music jump. The curve is eased (shape), so neither end has a corner. Words that start in the first
    aheadS find the bed already down. Before the first point the bed is at the first point; after the last, at it."""
    d = RULES["duck"]
    merged = union(windows, d["mergeGapS"])
    pts: list[tuple[float, float]] = []
    ease = [(f / (len(d["shape"]) - 1), k) for f, k in enumerate(d["shape"])]
    up = 1.0  # how far back up the bed is before these words
    for i, (a, b) in enumerate(merged):
        if a <= d["aheadS"]:
            pts.append((0.0, 1.0))
        else:
            pts += [(a - d["aheadS"] * (1 - f), 1 - up * (1 - k)) for f, k in ease]
        lift, up = d["liftS"], 1.0
        if i + 1 < len(merged):
            gap = merged[i + 1][0] - b
            lift = min(lift, gap - d["holdS"] - d["aheadS"])
            up = min(1.0, (gap - d["mergeGapS"]) / (d["fullLiftGapS"] - d["mergeGapS"]))
        pts += [(b + d["holdS"] + lift * f, 1 - up * k) for f, k in ease]
    return [(round(t, 4), round(k, 5)) for t, k in pts]


def duck_points(windows: list[tuple[float, float]], depth_db: float) -> list[tuple[float, float]]:
    """The duck envelope in dB at `depth_db` (negative): duck_shape scaled. No words: no points, 0 dB."""
    return [(t, round(k * depth_db, 3) + 0.0) for t, k in duck_shape(windows)]


def at_time(points: list[tuple[float, float]], t: float) -> float:
    """A piecewise-linear envelope's value at t."""
    if not points:
        return 0.0
    if t <= points[0][0]:
        return points[0][1]
    for (t0, v0), (t1, v1) in zip(points, points[1:]):
        if t <= t1:
            return v1 if t1 <= t0 else v0 + (v1 - v0) * (t - t0) / (t1 - t0)
    return points[-1][1]


def add_points(a: list[tuple[float, float]], b: list[tuple[float, float]]) -> list[tuple[float, float]]:
    """Two envelopes in dB, one on top of the other."""
    return [(t, at_time(a, t) + at_time(b, t)) for t in sorted({t for t, _ in a} | {t for t, _ in b})]


def envelope(points: list[tuple[float, float]], total: int, value) -> array:
    """The envelope as `total` samples: value(level) at each, the level running straight between the points."""
    out = array("f")
    if not points:
        return array("f", [value(0.0)]) * total
    marks = [(min(total, max(0, samples(t))), v) for t, v in points]
    out.extend(array("f", [value(marks[0][1])]) * marks[0][0])
    for (n0, v0), (n1, v1) in zip(marks, marks[1:]):
        if n1 <= n0:
            continue
        if v0 == v1:
            out.extend(array("f", [value(v0)]) * (n1 - n0))
        else:
            step = (v1 - v0) / (n1 - n0)
            out.extend(array("f", [value(v0 + step * k) for k in range(n1 - n0)]))
    out.extend(array("f", [value(marks[-1][1])]) * (total - len(out)))
    return out


def frame_levels(pcm: array, rate: int = ENV_RATE) -> list[float]:
    """The level (dBFS, RMS) of each frameS of mono 16-bit sound."""
    n = round(RULES["speech"]["frameS"] * rate)
    out = []
    for i in range(0, len(pcm), n):
        block = pcm[i:i + n]
        out.append(10 * math.log10(max(math.sumprod(block, block) / (len(block) * 32768.0 ** 2), 1e-12)))
    return out


def _loud(levels: list[float]) -> tuple[float, float]:
    """The level of the loud parts and of the quiet floor."""
    order = sorted(levels)
    return order[int(0.95 * (len(order) - 1))], order[int(0.1 * (len(order) - 1))]


def find_speech(levels: list[float]) -> tuple[list[tuple[float, float]], tuple[float, float] | None]:
    """(windows with someone speaking, the span to keep) of one line, in its own seconds, from its frame levels.
    The threshold follows the line: belowLoudDb under its loud parts, but over a noisy recording's floor. The
    span kept is found with a lower threshold, and padded, so a soft first or last sound is not trimmed."""
    r = RULES["speech"]
    if not levels:
        return [], None
    loud, floor = _loud(levels)
    if loud < r["silenceDb"]:
        loud = max(levels)
        if loud < r["silenceDb"]:
            return [], None
    noisy = min(floor + r["aboveFloorDb"], loud - r["alwaysLoudDb"])

    def spans(threshold: float) -> list[tuple[int, int]]:
        out, start = [], None
        for i, v in enumerate([*levels, -999.0]):
            if v >= threshold and start is None:
                start = i
            elif v < threshold and start is not None:
                out.append((start, i))
                start = None
        return out

    f, end = r["frameS"], len(levels) * r["frameS"]

    def windows(threshold: float) -> list[tuple[float, float]]:
        joined = union([(a * f, b * f) for a, b in spans(threshold)], r["bridgeS"])
        return [w for w in joined if w[1] - w[0] >= r["shortestS"] - 1e-9]

    words = windows(max(loud - r["belowLoudDb"], noisy, r["silenceDb"]))
    if not words:
        return [], None
    kept = windows(max(loud - r["trimBelowLoudDb"], min(noisy, loud - r["belowLoudDb"]), r["silenceDb"])) or words
    keep = (max(0.0, min(kept[0][0], words[0][0]) - r["trimBeforeS"]),
            min(end, max(kept[-1][1], words[-1][1]) + r["trimAfterS"]))
    padded = [(max(0.0, a - r["padBeforeS"]), min(end, b + r["padAfterS"])) for a, b in words]
    return union(padded), keep


def steady_span(levels: list[float]) -> tuple[float, float] | None:
    """The part of a sound that can loop: its quiet start and end (a fade in, a fade out) left off, so a join
    does not dip. None when that leaves less than half of it."""
    if not levels:
        return None
    limit = sorted(levels)[len(levels) // 2] - RULES["loop"]["edgeBelowDb"]
    at = [i for i, v in enumerate(levels) if v >= limit]
    f = RULES["speech"]["frameS"]
    if not at or (at[-1] + 1 - at[0]) * 2 < len(levels):
        return None
    return at[0] * f, (at[-1] + 1) * f


def _comp(c: dict) -> str:
    return (f"acompressor=threshold={_db(c['thresholdDb'])}:ratio={_n(c['ratio'])}:attack={_n(c['attackMs'])}:"
            f"release={_n(c['releaseMs'])}:knee={_db(min(18, c.get('kneeDb', 3)))}:detection=rms:makeup=1")


def voice_chain(gain_db: float, tag: str = "v") -> str:
    """A line's treatment, brought to the voice's base loudness first (gain_db) so the thresholds mean the same
    for every line: rumble out, a little less mud, a little more presence, the esses held by a compressor on
    the top band only, then two gentle compressors, the slow one for phrases and the fast one for peaks."""
    v = RULES["voice"]
    lm, pr, de = v["lowMid"], v["presence"], v["deEss"]
    return (f"volume={_db(gain_db)},highpass=f={v['highpassHz']}:p=2,"
            f"equalizer=f={lm['hz']}:t=q:w={_n(lm['q'])}:g={_n(lm['db'])},"
            f"equalizer=f={pr['hz']}:t=q:w={_n(pr['q'])}:g={_n(pr['db'])},"
            f"acrossover=split={de['hz']}:order=4th[{tag}lo][{tag}hi];[{tag}hi]{_comp(de)}[{tag}hs];"
            f"[{tag}lo][{tag}hs]amix=inputs=2:normalize=0,{','.join(_comp(c) for c in v['compressors'])}")


def loop_graph(length: int, want: int, fade: int, src: str, out: str) -> str:
    """`length` samples repeated until there are `want`: the sound is joined to itself with an equal-power
    crossfade, then that to itself, until it is long enough; then cut."""
    parts, cur, k = [], src, 0
    while length < want:
        # Not acrossfade: with both ends from one source it can stop after the first of them (ffmpeg 6.1).
        parts.append(f"[{cur}]asplit=2[la{k}][lb{k}];[la{k}]afade=t=out:ss={length - fade}:ns={fade}:curve=qsin[ld{k}];"
                     f"[lb{k}]afade=t=in:ss=0:ns={fade}:curve=qsin,adelay={length - fade}S:all=1[le{k}];"
                     f"[ld{k}][le{k}]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0[lc{k}]")
        cur, length, k = f"lc{k}", length * 2 - fade, k + 1
    return ";".join([*parts, f"[{cur}]atrim=end_sample={want}[{out}]"])


def speed_of(layer: dict) -> float:
    """How much faster a line plays. Refused outside voice.speed's range, and on any other bus: past a few
    per cent a voice sounds hurried, and music would lose its beat."""
    v, r = layer.get("speed"), RULES["voice"]["speed"]
    if v is None or v == 1:
        return 1.0
    if layer["bus"] != "voice" or isinstance(v, bool) or not isinstance(v, (int, float)) or not r["min"] <= v <= r["max"]:
        raise BadLayer(layer, f"Only a spoken line can be sped up, and by {round((r['max'] - 1) * 100)}% at most. Shorten its words, then mix.")
    return float(v)


def layer_gain(bus: str, i: float, m: float, tp: float, seconds: float) -> float:
    """The gain that brings a sound to its bus's base loudness: a short effect by its loudest moment (its
    integrated loudness is mostly its tail), all else by its integrated loudness. A sound with nothing in it is
    not lifted, nor any past maxLiftDb, and an effect's peak stays under peakCeiling: a click has little
    loudness, and lifting it to the base would only feed the limiter."""
    b = RULES["base"]
    heard = m if (bus == "effects" and seconds < b["oneShotS"]) or i <= SILENT else i
    if heard <= b["quietest"]:
        return 0.0
    gain = min(b[bus] - heard, b["maxLiftDb"])
    if bus == "effects":
        gain = min(gain, b["peakCeiling"] - tp)
    return round(gain, 3)


def placed(layer: dict, total: int) -> dict | None:
    """Where a prepared layer sits: {"at", "len", "fadeIn", "fadeOut"} in samples. None when it is all past the
    end. A sound the end cuts, or a loop where it stops, is faded there (its own fadeOutS, else its bus's end fade)."""
    f = RULES["fades"]
    at = samples(layer["atS"])
    length = min(layer["samples"], total - at)
    if length <= 0:
        return None
    edge = samples(f["edgeS"])
    cut = layer["samples"] > total - at or layer.get("looped")
    out = samples(layer.get("fadeOutS") or 0) or (samples(f[f"{layer['bus']}EndS"]) if cut else edge)
    into = samples(layer.get("fadeInS") or 0) or edge
    return {"at": at, "len": length, "fadeIn": min(into, length), "fadeOut": min(out, length)}


# --- the runners ----------------------------------------------------------------------------------------

class Tools:
    """ffmpeg and ffprobe, and the time each run may take."""

    def __init__(self, ffmpeg: str = "ffmpeg", ffprobe: str = "ffprobe", time_left=None, job_id: str | None = None):
        self.ffmpeg, self.ffprobe, self.time_left, self.job_id = ffmpeg, ffprobe, time_left, job_id

    def run(self, args: list[str], graph: str | None = None) -> str:
        import stitch as st

        cmd = [self.ffmpeg, "-hide_banner", "-nostdin", "-nostats", "-loglevel", "info", "-y", *args]
        try:
            r = subprocess.run(cmd, capture_output=True, text=True, errors="replace", timeout=st.ffmpeg_timeout(self.time_left))
        except subprocess.TimeoutExpired as e:
            raise st.too_long(e, "The mix", "use fewer sounds") from None
        if r.returncode != 0:  # ffmpeg's own words (temp paths) go to the log, not to the person
            print(json.dumps({"kind": "mix_ffmpeg", "jobId": self.job_id, "stderr": r.stderr.strip()[-2000:]}), file=sys.stderr)
            raise Unmixed("The sound could not be mixed. Try again.")
        return r.stderr


def meter(tag: str = "") -> str:
    return f"ebur128=peak=true:framelog=quiet:metadata=1{tag}"


def read_meter(log: str) -> dict:
    """The last ebur128 summary in ffmpeg's log: {"i", "tp"}; silence is -70 and -120."""
    text = log[log.rfind("Summary:"):]
    i = re.search(r"I:\s+(\S+) LUFS", text)
    tp = re.search(r"Peak:\s+(\S+) dBFS", text)

    def num(m, floor):
        try:
            v = float(m.group(1))
        except (AttributeError, ValueError):
            return floor
        return v if math.isfinite(v) and v > floor else floor
    return {"i": num(i, SILENT), "tp": num(tp, -120.0)}


def measure(t: Tools, inputs: list[str], chain: str = "anull") -> dict:
    return read_meter(t.run([*inputs, "-filter_complex", f"[0:a:0]{chain},{meter()}[m]", "-map", "[m]", "-f", "null", "-"]))


def prepare(t: Tools, layer: dict, tmp: str, name: str) -> dict:
    """One layer decoded, treated and measured: the layer with "raw" (a 48 kHz stereo float file), "samples",
    "gain" (what brings it to its base loudness) and, for a voice, "speech" (windows from its start)."""
    try:
        return _prepare(t, layer, tmp, name)
    except Unmixed:
        raise BadLayer(layer) from None


def _prepare(t: Tools, layer: dict, tmp: str, name: str) -> dict:
    voice, treat = layer["bus"] == "voice", layer.get("treat") is not False
    raw, env, loud = (os.path.join(tmp, f"{name}.{x}") for x in ("f32", "s16", "m"))
    ins, outs = float(layer.get("inS") or 0), layer.get("outS")
    speed = speed_of(layer)
    window = f"asetpts=PTS-STARTPTS,aresample={RATE},atrim=start={_n(ins)}{'' if outs is None else f':end={_n(outs)}'},asetpts=PTS-STARTPTS"
    if speed != 1:
        window += f",atempo={speed:.6f}"
    # A voice is one person in the middle: made mono first, so a recording with one live channel is not to one side.
    shape = "aformat=sample_fmts=fltp:channel_layouts=mono,pan=stereo|c0=c0|c1=c0" if voice and treat else STEREO
    log = t.run(["-i", layer["path"], "-filter_complex",
                 f"[0:a:0]{window},{shape},asplit=3[a][b][c];[b]pan=mono|c0=0.5*c0+0.5*c1,highpass=f=80,aresample={ENV_RATE}[e];"
                 f"[c]apad=pad_dur=0.4,{meter()},ametadata=print:key=lavfi.r128.M:file={loud}[m]",
                 "-map", "[a]", *RAW, raw, "-map", "[e]", "-f", "s16le", "-ar", str(ENV_RATE), "-ac", "1", env,
                 "-map", "[m]", "-f", "null", "-"])
    m = read_meter(log)
    out = {**layer, "raw": raw, "samples": os.path.getsize(raw) // FRAME_BYTES}
    if not out["samples"]:
        raise BadLayer(layer)
    moments = [float(x) for x in re.findall(r"lavfi\.r128\.M=(-?[\d.]+)", Path(loud).read_text())]
    pcm = array("h")
    pcm.frombytes(Path(env).read_bytes())
    levels = frame_levels(pcm)
    out["measured"] = {**m, "m": max(moments, default=SILENT)}
    out["gain"] = 0.0 if layer.get("asIs") else layer_gain(layer["bus"], m["i"], out["measured"]["m"], m["tp"], out["samples"] / RATE)
    if voice:
        words, keep = find_speech(levels)
        out["speech"] = words
        if treat and keep:
            done = os.path.join(tmp, f"{name}.done.f32")
            a, b = samples(keep[0]), min(out["samples"], samples(keep[1]))
            log = t.run([*RAW, "-i", raw, "-filter_complex",
                         f"[0:a]atrim=start_sample={a}:end_sample={b},asetpts=PTS-STARTPTS,{voice_chain(out['gain'])},"
                         f"{STEREO},asplit=2[a][b];[b]apad=pad_dur=0.4,{meter()}[m]",
                         "-map", "[a]", *RAW, done, "-map", "[m]", "-f", "null", "-"])
            m2 = read_meter(log)
            out.update(raw=done, samples=os.path.getsize(done) // FRAME_BYTES, trimmedS=keep[0],
                       speech=[(max(0.0, x - keep[0]), y - keep[0]) for x, y in words],
                       gain=round(RULES["base"]["voice"] - m2["i"], 3) if m2["i"] > RULES["base"]["quietest"] else 0.0)
    if layer.get("loopToS") is not None:
        want = samples(float(layer["loopToS"]) - float(layer["atS"]))
        if want > out["samples"]:
            span = steady_span(levels) or (0.0, out["samples"] / RATE)
            a, b = samples(span[0]), min(out["samples"], samples(span[1]))
            fade = min(samples(RULES["loop"]["crossfadeS"]), (b - a) // 4)
            looped = os.path.join(tmp, f"{name}.loop.f32")
            t.run([*RAW, "-i", out["raw"], "-filter_complex",
                   f"[0:a]atrim=start_sample={a}:end_sample={b},asetpts=PTS-STARTPTS[s];" + loop_graph(b - a, want, fade, "s", "o"),
                   "-map", "[o]", *RAW, looped])
            out.update(raw=looped, samples=os.path.getsize(looped) // FRAME_BYTES, looped=True)
        elif want > 0:
            out.update(samples=want, looped=True)
    return out


def _layer_filter(i: int, layer: dict, p: dict, label: str) -> str:
    gain = layer["gain"] + float(layer.get("gainDb") or 0)
    return (f"[{i}:a]atrim=end_sample={p['len']},volume={_db(gain)},afade=t=in:ss=0:ns={p['fadeIn']},"
            f"afade=t=out:ss={p['len'] - p['fadeOut']}:ns={p['fadeOut']},adelay={p['at']}S:all=1[{label}]")


def bus_graph(layers: list[dict], total: int, duck: dict | None, gain_db: float, first: int = 0) -> tuple[list[str], str]:
    """One bus: (its input files, its graph ending in [bus]). layers: prepared ones. duck: None, or {"env": file}
    for a bus that only goes down, or {"env", "dip"} for the music: `env` is the part that plays as it is and
    `dip` the part heard through the 2.5 kHz cut, their sum the duck envelope, so the cut comes and goes with it."""
    args, parts, labels = [], [], []
    for layer in layers:
        p = placed(layer, total)
        if p is None:
            continue
        i = first + len(labels)
        args += [*RAW, "-i", layer["raw"]]
        parts.append(_layer_filter(i, layer, p, f"l{i}"))
        labels.append(f"[l{i}]")
    end = f"apad=whole_len={total},atrim=end_sample={total},{STEREO},volume={_db(gain_db)}"
    if not labels:
        return [], f"anullsrc=r={RATE}:cl=stereo,atrim=end_sample={total},{STEREO}[bus]"
    k = first + len(labels)
    join = f"amix=inputs={len(labels)}:duration=longest:dropout_transition=0:normalize=0," if len(labels) > 1 else ""
    parts.append(f"{''.join(labels)}{join}{end}[sum]")
    mono = ["-f", "f32le", "-ar", str(RATE), "-ac", "1"]
    if not duck:
        parts[-1] = parts[-1][:-len("[sum]")] + "[bus]"
        return args, ";".join(parts)
    args += [*mono, "-i", duck["env"]]
    parts.append(f"[{k}:a]pan=stereo|c0=c0|c1=c0[env]")
    if not duck.get("dip"):
        parts.append("[sum][env]amultiply[bus]")
        return args, ";".join(parts)
    d = RULES["duck"]["dip"]
    args += [*mono, "-i", duck["dip"]]
    parts.append(f"[{k + 1}:a]pan=stereo|c0=c0|c1=c0[dipenv];[sum]asplit=2[s0][s1];[s0][env]amultiply[plain];"
                 f"[s1]equalizer=f={d['hz']}:t=q:w={_n(d['q'])}:g={_n(d['db'])}[cut];[cut][dipenv]amultiply[dipped];"
                 f"[plain][dipped]amix=inputs=2:duration=first:normalize=0[bus]")
    return args, ";".join(parts)


def _write(path: str, data: array) -> str:
    with open(path, "wb") as f:
        data.tofile(f)
    return path


def _gain(db: float) -> float:
    return 10 ** (db / 20)


def master(t: Tools, pre: str, total: int, target: dict, out: str, before: dict, drop_db: float = 0.0) -> dict:
    """The sum brought to the target: a first measure (`before`), a gain, a true-peak limiter (run at 192 kHz so
    it sees the peaks between samples), 16 bits, and a second measure on the file as it is. What the limiter
    took from the loudness, or what still went over the peak, is put right and it is made again, at most
    `passes` times and never pushed more than maxPushDb. drop_db lowers the ceiling for a lossy copy.
    {"i", "tp", "gain", "passes"}."""
    r = RULES["master"]
    if before["i"] <= SILENT:
        t.run([*RAW, "-i", pre, "-af", f"apad=whole_len={total},atrim=end_sample={total}", "-c:a", "pcm_s16le",
               "-map_metadata", "-1", "-fflags", "+bitexact", out])
        return {"i": SILENT, "tp": before["tp"], "gain": 0.0, "passes": 0}
    first = gain = target["i"] - before["i"]
    ceiling = target["tp"] - r["marginDb"] - drop_db
    done = {}
    for n in range(1, r["passes"] + 1):
        log = t.run([*RAW, "-i", pre, "-filter_complex",
                     f"[0:a]{limiter(gain, ceiling)},apad=whole_len={total},atrim=end_sample={total},asplit=2[a][b];[b]{meter()}[m]",
                     "-map", "[a]", "-c:a", "pcm_s16le", "-map_metadata", "-1", "-fflags", "+bitexact", out, "-map", "[m]", "-f", "null", "-"])
        done = {**read_meter(log), "gain": round(gain, 2), "passes": n}
        off, over = target["i"] - done["i"], done["tp"] - (target["tp"] - drop_db)
        push = min(gain + off, first + r["maxPushDb"])
        if over <= 1e-6 and (abs(off) <= r["closeLu"] + 1e-6 or abs(push - gain) < 0.05):
            break
        if over > 1e-6:
            ceiling -= over + 0.05
        gain = push
    return done


def limiter(gain_db: float, ceiling_db: float) -> str:
    r = RULES["master"]
    return (f"volume={_db(gain_db)},aresample={RATE * 4},alimiter=limit={_db(ceiling_db)}:attack={_n(r['attackMs'])}:"
            f"release={_n(r['releaseMs'])}:level=0:latency=1,aresample={RATE}:osf=s16:dither_method=triangular")


def _prepare_all(t: Tools, layers: list[dict], tmp: str, name: str) -> list[dict]:
    with ThreadPoolExecutor(max_workers=4) as pool:
        return list(pool.map(lambda p: prepare(t, p[1], tmp, f"{name}{p[0]}"), enumerate(layers)))


def make(t: Tools, mix: dict, length_s: float | None, tmp: str, native: str | None = None, film: bool = False,
         stems: bool = False, native_db: list[tuple[float, float]] | None = None) -> dict:
    """The whole mix, its layers already on disk (each with "path"): {"wav", "stems", "report", "detail",
    "remaster": drop_db -> wav and report again with a lower ceiling}. native: the clips' own sound, a raw
    file; native_db: their own levels over the film, as points in dB."""
    target = target_of(mix)
    buses = mix.get("buses") or {}
    muted = {b for b, s in buses.items() if s.get("muted")}
    layers = [dict(x, atS=float(x.get("atS") or 0)) for x in mix.get("layers") or [] if x["bus"] not in muted]
    voices = _prepare_all(t, [x for x in layers if x["bus"] == "voice"], tmp, "voice")
    speech = union([(x["atS"] + a, x["atS"] + b) for x in voices for a, b in x["speech"]])
    said = max((b for _, b in speech), default=0.0)
    # The length: to the sample. Words past it are never cut from a sound-only ad: it runs on and says so.
    r = RULES["master"]
    over = said - length_s if length_s is not None and said - length_s > r["overToleranceS"] else 0.0
    end = said + r["overTailS"] if over and not film else length_s
    rest = [x for x in layers if x["bus"] != "voice"]
    for x in rest:  # a long track is read, and levelled, only as far as the ad hears it (and 1 s, so its end shows as cut)
        if end is not None and x.get("loopToS") is None:
            last = float(x.get("inS") or 0) + max(0.0, end - x["atS"]) + 1
            x["outS"] = last if x.get("outS") is None else min(last, float(x["outS"]))
    ready = voices + _prepare_all(t, rest, tmp, "bed")
    if end is None:
        end = length_s = max([x["atS"] + x["samples"] / RATE for x in ready], default=0.0)
        if end <= 0:
            raise RuntimeError("There is no sound to mix yet.")
    total = samples(end)
    heard = [(a, min(b, total / RATE)) for a, b in speech if a < total / RATE]
    shape = duck_shape(heard)

    def bus_gain(b: str) -> float:
        return float((buses.get(b) or {}).get("gainDb") or 0)

    by_bus = {b: [x for x in ready if x["bus"] == b] for b in BUSES}
    if native and "native" not in muted:
        m = measure(t, [*RAW, "-i", native])
        b = RULES["base"]
        lift = min(b["native"] - m["i"], b["nativeMaxLiftDb"]) if m["i"] > b["quietest"] else 0.0
        by_bus["native"] = [{"bus": "native", "raw": native, "samples": os.path.getsize(native) // FRAME_BYTES, "atS": 0.0, "gain": lift}]
    files, detail_bus = {}, {}
    mask = _write(os.path.join(tmp, "speech.f32"), _mask(heard, total)) if heard else None
    for b, items in by_bus.items():
        duck = None
        if b == "native" and native_db and items:
            levels = add_points(duck_points(heard, under_db(mix, b)), native_db)
            duck = {"env": _write(os.path.join(tmp, "native.env"), envelope(levels, total, _gain))}
        elif b != "voice" and shape and items:
            depth = under_db(mix, b)
            if b == "music":
                duck = {"env": _write(os.path.join(tmp, "music.env"), envelope(shape, total, lambda k: _gain(k * depth) * (1 - k))),
                        "dip": _write(os.path.join(tmp, "music.dip"), envelope(shape, total, lambda k: _gain(k * depth) * k))}
            else:
                duck = {"env": _write(os.path.join(tmp, f"{b}.env"), envelope(shape, total, lambda k: _gain(k * depth)))}
        args, graph = bus_graph(items, total, duck, bus_gain(b))
        files[b] = os.path.join(tmp, f"{b}.bus.f32")
        detail_bus[b] = read_meter(t.run([*args, "-filter_complex", f"{graph};[bus]asplit=2[a][b];[b]{meter()}[m]",
                                          "-map", "[a]", *RAW, files[b], "-map", "[m]", "-f", "null", "-"]))
    pre = os.path.join(tmp, "pre.f32")
    n = len(files)
    log = t.run([*(a for f in files.values() for a in (*RAW, "-i", f)), "-filter_complex",
                 f"{''.join(f'[{i}:a]' for i in range(n))}amix=inputs={n}:duration=longest:dropout_transition=0:normalize=0,"
                 f"{_comp(RULES['glue'])},asplit=2[a][b];[b]{meter()}[m]",
                 "-map", "[a]", *RAW, pre, "-map", "[m]", "-f", "null", "-"])
    before = read_meter(log)
    over_music = None
    if mask and by_bus["music"]:
        gate = ["-f", "f32le", "-ar", str(RATE), "-ac", "1", "-i", mask]
        levels = {b: read_meter(t.run([*RAW, "-i", files[b], *gate, "-filter_complex",
                                       f"[1:a]pan=stereo|c0=c0|c1=c0[g];[0:a][g]amultiply,{meter()}[m]", "-map", "[m]", "-f", "null", "-"]))["i"]
                  for b in ("voice", "music")}
        if min(levels.values()) > SILENT:
            over_music = round(levels["voice"] - levels["music"], 1)
    wav = os.path.join(tmp, "mix.wav")

    def finish(drop_db: float = 0.0) -> dict:
        done = master(t, pre, total, target, wav, before, drop_db)
        with wave.open(wav) as w:
            frames = w.getnframes()
        report = {"seconds": round(frames / RATE, 3), "lufs": round(done["i"], 1), "truePeak": round(done["tp"], 1),
                  "voiceOverMusicDb": over_music,
                  "checks": {"length": not over and frames == samples(length_s),
                             "loudness": abs(done["i"] - target["i"]) <= r["toleranceLu"] + 1e-6,
                             "peak": done["tp"] <= target["tp"] + 1e-6,
                             "clear": over_music is None or over_music >= RULES["clearMinDb"]},
                  "speech": [{"fromS": round(a, 3), "toS": round(b, 3)} for a, b in heard]}
        if over:
            report["overS"] = round(over, 2)
        return {"wav": wav, "report": report, "master": done}

    out = finish()
    out["remaster"] = finish
    out["detail"] = {"silent": before["i"] <= SILENT, "before": before, "master": out["master"], "buses": detail_bus,
                     "layers": [{"id": x.get("id"), "bus": x["bus"], "gain": x["gain"], "seconds": round(x["samples"] / RATE, 3),
                                 "measured": x["measured"], **({"trimmedS": round(x["trimmedS"], 3)} if x.get("trimmedS") else {})}
                                for x in ready]}
    out["stems"] = {}
    if stems:
        for b in files:
            path = os.path.join(tmp, f"stem-{b}.wav")
            t.run([*RAW, "-i", files[b], "-af",
                   f"{limiter(out['master']['gain'], target['tp'] - r['marginDb'])},apad=whole_len={total},atrim=end_sample={total}",
                   "-c:a", "pcm_s16le", "-map_metadata", "-1", "-fflags", "+bitexact", path])
            out["stems"][b] = path
    return out


def _mask(windows: list[tuple[float, float]], total: int) -> array:
    out = array("f")
    for a, b in windows:
        n0, n1 = min(total, samples(a)), min(total, samples(b))
        out.extend(array("f", [0.0]) * (n0 - len(out)))
        out.extend(array("f", [1.0]) * (n1 - n0))
    out.extend(array("f", [0.0]) * (total - len(out)))
    return out


def to_mp3(t: Tools, wav: str, out: str) -> str:
    t.run(["-i", wav, "-c:a", "libmp3lame", "-b:a", "192k", "-map_metadata", "-1", out])
    return out


def mix_film(t: Tools, mix: dict, picture: str, native: str | None, length_s: float, tmp: str, out: str,
             native_db: list[tuple[float, float]] | None = None) -> dict:
    """The mix laid on a rendered picture, whose frames are copied, not encoded again: {"report", "detail"}. The
    report is of the sound as it is in the film: AAC can put a peak back over the ceiling, and when it does the
    mix is made again that much lower."""
    made = make(t, mix, length_s, tmp, native=native, film=True, native_db=native_db)
    target = target_of(mix)
    drop = 0.0
    for _ in range(3):
        t.run(["-i", picture, "-i", made["wav"], "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k",
               "-movflags", "+faststart", out])
        got = measure(t, ["-i", out])
        over = got["tp"] - target["tp"]
        if over <= 1e-6 or made["detail"]["silent"]:
            break
        drop += over + 0.1
        made.update(made["remaster"](drop))
    report = made["report"]
    if not made["detail"]["silent"]:
        report.update(lufs=round(got["i"], 1), truePeak=round(got["tp"], 1))
        report["checks"].update(loudness=abs(got["i"] - target["i"]) <= RULES["master"]["toleranceLu"] + 1e-6,
                                peak=got["tp"] <= target["tp"] + 1e-6)
    return {"report": report, "detail": made["detail"]}


def fetch_layers(mix: dict, get, tmp: str) -> dict:
    """The mix with each layer's sound on disk at "path"; one sound used twice is fetched once."""
    paths: dict[str, str] = {}
    layers = []
    for layer in mix.get("layers") or []:
        if not layer.get("path"):
            if layer["key"] not in paths:
                dest = os.path.join(tmp, f"sound{len(paths)}")
                try:
                    get(layer["key"], dest)
                except Exception as e:  # noqa: BLE001 (the store's own errors: the sound is not there)
                    print(json.dumps({"kind": "mix_fetch", "layer": layer.get("id"), "error": str(e)[:300]}), file=sys.stderr)
                    raise BadLayer(layer) from e
                paths[layer["key"]] = dest
            layer = {**layer, "path": paths[layer["key"]]}
        layers.append(layer)
    return {**mix, "layers": layers}


def _facts(path: str, key: str) -> dict:
    data = Path(path).read_bytes()
    return {"key": key, "sha256": "sha256:" + hashlib.sha256(data).hexdigest(), "bytes": len(data)}


def run(event: dict, *, get, put, put_json, ffmpeg: str, ffprobe: str, time_left=None) -> dict:
    """mode "audio": sound with no picture."""
    try:
        with tempfile.TemporaryDirectory() as tmp:
            t = Tools(ffmpeg, ffprobe, time_left, event.get("jobId"))
            made = make(t, fetch_layers(event["mix"], get, tmp), event.get("lengthS"), tmp,
                        stems=bool(event.get("stems") or event.get("stemKeys")))
            root = os.path.splitext(event["outKey"])[0]
            mp3 = to_mp3(t, made["wav"], os.path.join(tmp, "mix.mp3"))
            mp3_key = event.get("mp3Key") or f"{root}.mp3"
            put(event["outKey"], made["wav"], "audio/wav")
            put(mp3_key, mp3, "audio/mpeg")
            result = {"ok": True, "durationS": made["report"]["seconds"], "wav": _facts(made["wav"], event["outKey"]),
                      "mp3": _facts(mp3, mp3_key), "report": made["report"], "detail": made["detail"]}
            if made["stems"]:
                result["stems"] = {}
                for b, path in made["stems"].items():
                    key = (event.get("stemKeys") or {}).get(b) or f"{root}-{b}.wav"
                    put(key, path, "audio/wav")
                    result["stems"][b] = _facts(path, key)
    except Exception as e:  # noqa: BLE001 (the relay shows a bad_layer as invalid_input, the rest as provider_failed)
        message = str(e) if isinstance(e, RuntimeError) else f"{type(e).__name__}: {e}"
        result = {"ok": False, "error": message[:500], **getattr(e, "facts", {})}
    put_json(event["resultKey"], result)
    print(json.dumps({"kind": "mix", "jobId": event.get("jobId"), **result}))
    return result


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print("usage: python -m mix spec.json outdir", file=sys.stderr)
        return 2
    spec_path, outdir = Path(argv[0]).resolve(), Path(argv[1])
    spec = json.loads(spec_path.read_text())
    mix = spec.get("mix") or spec
    mix = {**mix, "layers": [{**x, "path": str(spec_path.parent / x["path"])} for x in mix.get("layers") or []]}
    outdir.mkdir(parents=True, exist_ok=True)
    t = Tools()
    with tempfile.TemporaryDirectory() as tmp:
        try:
            if spec.get("video"):
                import stitch as st
                from cutdown import has_audio

                video = str(spec_path.parent / spec["video"])
                native = None
                if has_audio(t.ffprobe, video):
                    native = os.path.join(tmp, "native.f32")
                    t.run(["-i", video, "-map", "0:a:0", "-af", f"aresample={RATE},{STEREO}", *RAW, native])
                got = mix_film(t, mix, video, native, spec.get("lengthS") or st.probe(t.ffprobe, video)["durationS"], tmp, str(outdir / "film.mp4"))
            else:
                got = make(t, mix, spec.get("lengthS"), tmp, stems=bool(spec.get("stems")))
                to_mp3(t, got["wav"], str(outdir / "mix.mp3"))
                for b, path in got["stems"].items():
                    (outdir / f"{b}.wav").write_bytes(Path(path).read_bytes())
            (outdir / "mix.wav").write_bytes(Path(tmp, "mix.wav").read_bytes())
        except RuntimeError as e:
            print(e, *getattr(e, "facts", {}).values(), file=sys.stderr)
            return 1
    (outdir / "report.json").write_text(json.dumps({"report": got["report"], "detail": got["detail"]}, indent=2) + "\n")
    print(json.dumps(got["report"], indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
