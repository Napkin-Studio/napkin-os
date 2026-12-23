"""The ad from a timeline (features/make-and-edit.clan): the stitch Lambda's "timeline" mode, beside
stitch.py, which hands it the event. The relay compiled the plan (clan-store compileTimeline, the one the
Edit room's preview plays) and drew the words (relay/typeset.py) into transparent PNGs:

  {"jobId", "mode": "timeline",
   "clips": [{"key", "startS", "inS", "outS", "speed"?, "holdS"?, "fadeInS"?, "fadeOutS"?,
              "transitionIn"?: {"kind": "cut"|"dissolve"|"dip_black"|"dip_white", "s"?}}, …],
   "texts"?: [{"key", "fromS", "toS", "fadeInS"?, "fadeOutS"?}],
   "endCard"?: {"key", "s", "transitionIn"?},
   "tracks"?: [{"key", "startS", "inS", "outS", "gainDb"}],
   "size"?: [w, h], "lengthS", "outKey", "resultKey"}

V1's clips are placed at startS in ad time, in start order. Each shows inS..outS of its footage at speed,
then holds its last frame holdS: it lasts (outS - inS) / speed + holdS. A gap before a clip is black. A
clip's fades go from and to black over its own length. A dissolve or dip into a clip that starts where the
one before it ends overlaps them by s seconds taken from the outgoing clip's footage after its outS (its
last frame held when it has none), so every clip keeps its place: stitch.py's rule. The person's end card
(a PNG the relay drew) follows the last clip for s seconds with its own transition. The texts lie over the
whole film at their times, fading in and out with their alpha; each is read only for its own span (UAT 2026-12-11,
#105: a caption looped over the whole film made a 45 s cut with 7 captions run past the Lambda's limit). The film is
exactly lengthS long and carries no studio card. It is `size` (the film's shape the relay drew the words at, UAT
2026-12-11, #61), else the first clip's, even, at most 1280 on the long side, 24 fps. Each clip is scaled to fill it and
centre-cropped; the end card is fitted whole; a text is fitted whole on transparency, never stretched. The sound is
each clip's own, as the cut-downs keep it (owner 2026-11-18, until the Sound feature mixes one): placed, sped, faded and
crossfaded with its picture; a gap, a still, a clip with no sound and the end card are silent. Each track (an audio file the person
linked into the Film as a track, features/pt-media-inputs.clan part 3) plays inS..outS of its file from startS in
ad time at its one level gainDb, mixed with the clips' sound at full level (amix with normalize off, so neither is
turned down; no ducking). With no tracks the filter graph is exactly as before.

With `mix` (features/audio-mix.clan; its shape is in mix.py) the picture is made as above and the mix replaces the
sound, laid on with the frames copied: the clips' own sound is its native bus (each clip's gainDb and mute from
mix.native, by the clip's place in `clips`), a track is a music layer at its own level unless a layer already plays
the same file, and the result gains "report" and "detail". With no mix the command is byte for byte what it was.

The result is written like stitch's: {"ok", "sha256", "bytes", "w", "h", "durationS", "lengthS"}.
"""

from __future__ import annotations

import hashlib
import json
import os
import subprocess
import tempfile
from pathlib import Path

import stitch as st
from cutdown import AUDIO_RATE, has_audio

EPS = 1e-3
XFADE = {"dissolve": "fade", "dip_black": "fadeblack", "dip_white": "fadewhite"}  # ffmpeg xfade's names


class BadPlan(ValueError):
    """The plan cannot be rendered as given (clips that overlap on V1, a length that does not add up)."""


def clip_length(c: dict) -> float:
    """How long a clip lasts in the film: (outS - inS) / speed + holdS (clan-store itemLength)."""
    return max(0.0, float(c["outS"]) - float(c.get("inS") or 0)) / float(c.get("speed") or 1) + float(c.get("holdS") or 0)


def pieces(clips: list[dict], end_card: dict | None, fps: int = st.FPS) -> list[dict]:
    """The film as pieces in order: {"kind": "gap"|"clip"|"card", "index"?, "at", "len", "join": (kind, s),
    "handle"}. join is the transition into the piece (only into a clip or the card that starts exactly where
    a clip ends; whole frames, at most the incoming piece's length and 2 s); handle is how far a clip runs on
    into the next piece's transition. Refuses clips that overlap."""
    out: list[dict] = []
    at = 0.0
    order = sorted(range(len(clips)), key=lambda i: (float(clips[i]["startS"]), i))
    items = [("clip", i, clips[i]) for i in order]
    if end_card:
        last_end = max((float(c["startS"]) + clip_length(c) for c in clips), default=0.0)
        items.append(("card", None, {"startS": last_end, "len": float(end_card["s"]), "transitionIn": end_card.get("transitionIn")}))
    for kind, i, c in items:
        start = float(c["startS"])
        length = c["len"] if kind == "card" else clip_length(c)
        if start < at - EPS:
            raise BadPlan(f"clip {i} starts at {start:g} s, inside the clip before it (V1 never overlaps)")
        if start > at + EPS:
            out.append({"kind": "gap", "at": at, "len": start - at, "join": ("cut", 0.0), "handle": 0.0})
        join = ("cut", 0.0)
        t = c.get("transitionIn") or {}
        if t.get("kind") in XFADE and out and out[-1]["kind"] == "clip" and abs(start - at) <= EPS:
            frames = round(min(float(t.get("s") or st.TRANSITION_S), length, st.MAX_TRANSITION_S) * fps)
            if frames > 0:
                join = (t["kind"], frames / fps)
                out[-1]["handle"] = frames / fps
        out.append({"kind": kind, "index": i, "at": start, "len": length, "join": join, "handle": 0.0})
        at = start + length
    return out


def film_length(clips: list[dict], end_card: dict | None) -> float:
    ends = [float(c["startS"]) + clip_length(c) for c in clips]
    return max(ends, default=0.0) + (float(end_card["s"]) if end_card else 0.0)


def _fades(c: dict, length: float) -> str:
    out = ""
    if c.get("fadeInS"):
        out += f",fade=t=in:st=0:d={st._secs(min(float(c['fadeInS']), length))}"
    if c.get("fadeOutS"):
        d = min(float(c["fadeOutS"]), length)
        out += f",fade=t=out:st={st._secs(length - d)}:d={st._secs(d)}"
    return out


def _atempo(speed: float) -> str:
    """atempo takes 0.5 to 2 at a time: a chain of them for any speed."""
    out, left = [], speed
    while left > 2.0 + EPS:
        out.append("atempo=2.0")
        left /= 2.0
    while left < 0.5 - EPS:
        out.append("atempo=0.5")
        left /= 0.5
    if abs(left - 1.0) > EPS:
        out.append(f"atempo={left:.6f}")
    return "".join(f"{a}," for a in out)


def _afades(c: dict, length: float) -> str:
    out = ""
    if c.get("fadeInS"):
        out += f",afade=t=in:st=0:d={st._secs(min(float(c['fadeInS']), length))}"
    if c.get("fadeOutS"):
        d = min(float(c["fadeOutS"]), length)
        out += f",afade=t=out:st={st._secs(length - d)}:d={st._secs(d)}"
    return out


def _silence(seconds: float, label: str) -> str:
    return f"anullsrc=r={AUDIO_RATE}:cl=stereo,atrim=duration={st._secs(seconds)},aformat=sample_fmts=fltp:channel_layouts=stereo[{label}]"


def _track_chain(index: int, t: dict, length: float, label: str) -> str:
    """A track's sound in ad time: its window, at its level, delayed to its start, padded and cut to the film."""
    ins, outs = float(t.get("inS") or 0), float(t["outS"])
    start = float(t.get("startS") or 0)
    delay = round(start * 1000)
    gain = float(t.get("gainDb") or 0)
    return (f"[{index}:a]atrim=start={st._secs(ins)}:end={st._secs(outs)},asetpts=PTS-STARTPTS,aresample={AUDIO_RATE},"
            f"aformat=sample_fmts=fltp:channel_layouts=stereo,volume={gain:g}dB"
            f"{f',adelay={delay}:all=1' if delay > 0 else ''},apad,atrim=duration={st._secs(length)},asetpts=PTS-STARTPTS[{label}]")


def build_command(ffmpeg: str, clips: list[dict], texts: list[dict], end_card: dict | None, size: tuple[int, int],
                  out: str, fps: int = st.FPS, tracks: list[dict] | None = None, native_out: str | None = None) -> list[str]:
    """clips: the event's clips with "path" (and "still" for a picture, "audio" when it has sound); texts:
    [{"path", "fromS", "toS", "fadeInS"?, "fadeOutS"?}]; end_card: {"path", "s", "transitionIn"?} or None;
    tracks: [{"path", "startS", "inS", "outS", "gainDb"}] under the film, or None. native_out: for a mix, the clips'
    sound goes to this file (raw 48 kHz stereo float) and `out` is the picture alone."""
    w, h = size
    plan = pieces(clips, end_card, fps)
    length = film_length(clips, end_card)
    cmd = [ffmpeg, "-hide_banner", "-loglevel", "error", "-y"]
    labels_in: dict[int, int] = {}  # piece → its input index
    n_in = 0
    for k, p in enumerate(plan):
        if p["kind"] == "gap":
            continue
        span = p["len"] + p["handle"]
        if p["kind"] == "card":
            cmd += ["-loop", "1", "-framerate", str(fps), "-t", st._secs(span), "-i", end_card["path"]]
        else:
            c = clips[p["index"]]
            if c.get("still"):
                cmd += ["-loop", "1", "-framerate", str(fps), "-t", st._secs(span), "-i", c["path"]]
            else:
                ins = float(c.get("inS") or 0)
                speed = float(c.get("speed") or 1)
                # The window, and past it the handle the next transition needs (footage after outS, at speed);
                # a held clip's handle is its held frame, so it reads no further.
                read = float(c["outS"]) - ins + (p["handle"] * speed if not c.get("holdS") else 0.0)
                if ins > 0:
                    cmd += ["-ss", st._secs(ins)]
                cmd += ["-t", st._secs(read), "-i", c["path"]]
        labels_in[k] = n_in
        n_in += 1
    text_at = n_in
    for t in texts:  # only its own span: shifted to fromS in the graph
        cmd += ["-loop", "1", "-framerate", str(fps), "-t", st._secs(max(1 / fps, float(t["toS"]) - float(t["fromS"]))), "-i", t["path"]]
    track_at = text_at + len(texts)
    for t in tracks or []:
        cmd += ["-i", t["path"]]

    parts = []
    # A clip fills the film, centre-cropped (#61: a 16:9 take in a 1:1 film is cut square, not pillarboxed); the end card
    # (the person's logo on its colour) is fitted whole.
    fill = f"scale={w}:{h}:force_original_aspect_ratio=increase,crop={w}:{h},setsar=1"
    norm = f"scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1"
    # fps comes before scale: ffmpeg 7.1 drops a clip's last frame when a scale filter sits before it, and a
    # frame rate on every piece (card included) is what xfade and concat need.
    for k, p in enumerate(plan):
        span = p["len"] + p["handle"]
        hold = f"tpad=stop_mode=clone:stop_duration={st._secs(span)},trim=duration={st._secs(span)},setpts=PTS-STARTPTS"
        if p["kind"] == "gap":
            parts.append(f"color=c=black:s={w}x{h}:r={fps}:d={st._secs(span)},format=yuv420p,setsar=1[p{k}]")
            parts.append(_silence(span, f"q{k}"))
            continue
        src = f"[{labels_in[k]}:v]"
        if p["kind"] == "card":
            parts.append(f"{src}fps={fps},{norm},format=yuv420p,{hold},fps={fps}[p{k}]")
            parts.append(_silence(span, f"q{k}"))
            continue
        c = clips[p["index"]]
        retime = f"setpts=(PTS-STARTPTS)/{float(c['speed']):.6f}," if c.get("speed") and not c.get("still") else ""
        parts.append(f"{src}{retime}fps={fps},{fill},format=yuv420p,{hold},fps={fps}{_fades(c, p['len'])}[p{k}]")
        # Its own sound over the same span: sped with it, then silence under a held frame and the handle's end.
        if c.get("audio") and not c.get("still"):
            tempo = _atempo(float(c["speed"])) if c.get("speed") else ""
            parts.append(f"[{labels_in[k]}:a]aresample={AUDIO_RATE},aformat=sample_fmts=fltp:channel_layouts=stereo,asetpts=PTS-STARTPTS,"
                         f"{tempo}apad,atrim=duration={st._secs(span)},asetpts=PTS-STARTPTS{_afades(c, p['len'])}[q{k}]")
        else:
            parts.append(_silence(span, f"q{k}"))
    # Pieces joined by transitions form one run (xfade offsets from the run's start); runs are concatenated.
    # The sound follows the same runs: a transition crossfades it over the same seconds.
    runs: list[str] = []
    aruns: list[str] = []
    acc = 0.0
    for k, p in enumerate(plan):
        kind, s = p["join"]
        span = p["len"] + p["handle"]
        if kind == "cut":
            runs.append(f"p{k}")
            aruns.append(f"q{k}")
            acc = span
            continue
        offset = acc - s
        parts.append(f"[{runs[-1]}][p{k}]xfade=transition={XFADE[kind]}:duration={st._secs(s)}:offset={st._secs(offset)}[x{k}]")
        parts.append(f"[{aruns[-1]}][q{k}]acrossfade=d={st._secs(s)}:c1=tri:c2=tri[y{k}]")
        runs[-1] = f"x{k}"
        aruns[-1] = f"y{k}"
        acc = offset + span
    if len(runs) > 1:
        parts.append(f"{''.join(f'[{r}]' for r in runs)}concat=n={len(runs)}:v=1:a=0[body0]")
        parts.append(f"{''.join(f'[{r}]' for r in aruns)}concat=n={len(aruns)}:v=0:a=1[abody]")
    else:
        parts.append(f"[{runs[0]}]null[body0]")
        parts.append(f"[{aruns[0]}]anull[abody]")
    label = "body0"
    for j, t in enumerate(texts):
        # Its fades in its own time, then moved to fromS; overlay passes the film through before and after it.
        a, b = float(t["fromS"]), float(t["toS"])
        fade = ""
        if t.get("fadeInS"):
            fade += f",fade=t=in:st=0:d={st._secs(min(float(t['fadeInS']), b - a))}:alpha=1"
        if t.get("fadeOutS"):
            d = min(float(t["fadeOutS"]), b - a)
            fade += f",fade=t=out:st={st._secs(b - a - d)}:d={st._secs(d)}:alpha=1"
        parts.append(f"[{text_at + j}:v]format=rgba,scale={w}:{h}:force_original_aspect_ratio=decrease,"
                     f"pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:color=black@0,format=yuva420p{fade},setpts=PTS-STARTPTS+{st._secs(a)}/TB[t{j}]")
        parts.append(f"[{label}][t{j}]overlay=0:0:format=yuv420:eof_action=pass:enable='between(t,{st._secs(a)},{st._secs(b)})',"
                     f"format=yuv420p[body{j + 1}]")
        label = f"body{j + 1}"
    parts.append(f"[{label}]trim=duration={st._secs(length)},setpts=PTS-STARTPTS[film]")
    parts.append("[film]null[out]")
    if tracks:
        # The clips' sound and each track, summed at their own levels (normalize=0: amix would otherwise turn each
        # input down by the number of inputs); the film's length is the clips' sound's.
        parts.append(f"[abody]atrim=duration={st._secs(length)},asetpts=PTS-STARTPTS[aclips]")
        for j, t in enumerate(tracks):
            parts.append(_track_chain(track_at + j, t, length, f"k{j}"))
        ins = "[aclips]" + "".join(f"[k{j}]" for j in range(len(tracks)))
        parts.append(f"{ins}amix=inputs={len(tracks) + 1}:duration=first:dropout_transition=0:normalize=0,"
                     f"atrim=duration={st._secs(length)},asetpts=PTS-STARTPTS[aout]")
    else:
        parts.append(f"[abody]atrim=duration={st._secs(length)},asetpts=PTS-STARTPTS[aout]")
    if native_out:
        return [*cmd, "-filter_complex", ";".join(parts), "-map", "[out]", "-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
                "-pix_fmt", "yuv420p", "-r", str(fps), out,
                "-map", "[aout]", "-f", "f32le", "-ar", str(AUDIO_RATE), "-ac", "2", native_out]
    cmd += ["-filter_complex", ";".join(parts), "-map", "[out]", "-map", "[aout]",
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p", "-r", str(fps),
            "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", out]
    return cmd


def film_size(event: dict, first: dict) -> tuple[int, int]:
    """The film's size: the event's (the shape the relay drew the words at), else the first clip's; even, at most
    MAX_SIDE on the long side."""
    size = event.get("size")
    if size:
        w, h = (int(x) for x in size)
        if w > 0 and h > 0:
            return st.target_size(w, h)
    return st.target_size(first["w"], first["h"])


def native_levels(clips: list[dict], card: dict | None, native: list[dict]) -> list[tuple[float, float]]:
    """The clips' own levels (mix.native's gainDb) over the film, as points in dB. A level changes over the
    transition into the next clip, or over 10 ms at a cut."""
    gains = {int(n["clip"]): float(n.get("gainDb") or 0) for n in native}
    if not any(gains.values()):
        return []
    out: list[tuple[float, float]] = []
    for p in pieces(clips, card):
        if p["kind"] == "clip":
            db = gains.get(p["index"], 0.0)
            out += [(p["at"], out[-1][1] if out else db), (p["at"] + max(0.01, p["join"][1]), db)]
    return out


def run(event: dict, *, get, put, put_json, ffmpeg: str, ffprobe: str, time_left=None) -> dict:
    try:
        with tempfile.TemporaryDirectory() as tmp:
            clips, first = [], None
            fetched: dict[str, tuple[str, str | None, bool]] = {}  # windows of one generation: fetched once
            for i, c in enumerate(event["clips"]):
                if c["key"] not in fetched:
                    dest = os.path.join(tmp, f"clip{i}.mp4")
                    get(c["key"], dest)
                    ext = st.still_ext(dest)
                    if ext:
                        named = os.path.join(tmp, f"clip{i}{ext}")
                        os.rename(dest, named)
                        dest = named
                    try:
                        meta = st.probe(ffprobe, dest)
                    except (subprocess.CalledProcessError, subprocess.TimeoutExpired, ValueError, KeyError, IndexError) as e:
                        print(json.dumps({"kind": "timeline_probe", "jobId": event.get("jobId"), "clip": i, "error": str(e)[:500]}))
                        raise st.BadClip(i) from e
                    first = first or meta
                    fetched[c["key"]] = (dest, ext, not ext and has_audio(ffprobe, dest))
                dest, ext, sound = fetched[c["key"]]
                clips.append({"path": dest, **({"still": True} if ext else {}), **({"audio": True} if sound else {}),
                              **{k: c[k] for k in ("startS", "inS", "outS", "speed", "holdS", "fadeInS", "fadeOutS", "transitionIn")
                                 if c.get(k) is not None}})
            texts = []
            for j, t in enumerate(event.get("texts") or []):
                dest = os.path.join(tmp, f"text{j}.png")
                get(t["key"], dest)
                texts.append({"path": dest, **{k: t[k] for k in ("fromS", "toS", "fadeInS", "fadeOutS") if t.get(k) is not None}})
            card = None
            if event.get("endCard"):
                dest = os.path.join(tmp, "endcard.png")
                get(event["endCard"]["key"], dest)
                card = {"path": dest, "s": event["endCard"]["s"], **({"transitionIn": event["endCard"]["transitionIn"]}
                                                                    if event["endCard"].get("transitionIn") else {})}
            pieces(clips, card)  # refuses clips that overlap, before anything is fetched further or rendered
            want = film_length(clips, card)
            if abs(want - float(event["lengthS"])) > 0.05:
                raise BadPlan(f"the plan says {event['lengthS']} s, its clips and card make {want:g} s")
            tracks = []
            mix = event.get("mix")
            if mix:
                import mix as mx  # beside this file, in the Lambda zip too

                mix = mx.fetch_layers(mix, get, tmp)
                muted = {int(n["clip"]) for n in mix.get("native") or [] if n.get("mute")}
                clips = [{k: v for k, v in c.items() if not (k == "audio" and i in muted)} for i, c in enumerate(clips)]
            for j, t in enumerate(event.get("tracks") or []):
                if float(t["outS"]) <= float(t.get("inS") or 0) or float(t.get("startS") or 0) >= want:
                    raise BadPlan(f"track {j + 1} plays nothing inside the film")
                dest = os.path.join(tmp, f"track{j}")
                get(t["key"], dest)
                if not has_audio(ffprobe, dest):
                    raise BadPlan(f"track {j + 1} has no sound ffmpeg can read")
                tracks.append({"path": dest, **{k: t[k] for k in ("startS", "inS", "outS", "gainDb") if t.get(k) is not None}})
            size = film_size(event, first)
            out = os.path.join(tmp, "ad.mp4")
            native = None
            if mix:
                native = os.path.join(tmp, "native.f32")
                playing = {x.get("key") for x in mix["layers"]}
                for j, t in enumerate(tracks):
                    if event["tracks"][j]["key"] not in playing:
                        mix["layers"].append({**t, "id": f"track{j + 1}", "bus": "music", "asIs": True, "atS": float(t.get("startS") or 0)})
            cmd = build_command(ffmpeg, clips, texts, card, size, out, tracks=None if mix else tracks, native_out=native)
            try:
                r = subprocess.run(cmd, capture_output=True, text=True, timeout=st.ffmpeg_timeout(time_left))
            except subprocess.TimeoutExpired as e:
                raise st.too_long(e, "The film", "shorten the cut or use fewer texts") from None
            if r.returncode != 0:
                print(json.dumps({"kind": "timeline_ffmpeg", "jobId": event.get("jobId"), "stderr": r.stderr.strip()[-2000:]}))
                raise RuntimeError("The ad could not be rendered. Try again.")
            if mix:
                picture, out = out, os.path.join(tmp, "film.mp4")
                sound = any(c.get("audio") and not c.get("still") for c in clips)
                mixed = mx.mix_film(mx.Tools(ffmpeg, ffprobe, time_left, event.get("jobId")), mix, picture, native if sound else None,
                                    st.probe(ffprobe, picture)["durationS"], tmp, out,
                                    native_db=native_levels(clips, card, mix.get("native") or []))
            data = Path(out).read_bytes()
            meta = st.probe(ffprobe, out)
            put(event["outKey"], out, "video/mp4")
            result = {"ok": True, "sha256": "sha256:" + hashlib.sha256(data).hexdigest(), "bytes": len(data),
                      "w": meta["w"], "h": meta["h"], "durationS": round(meta["durationS"], 2),
                      "lengthS": round(want, 3), **(mixed if mix else {})}
    except st.BadClip as e:
        result = {"ok": False, "code": "bad_clip", "clip": e.index, "error": str(e)}
    except BadPlan as e:
        result = {"ok": False, "code": "bad_clip", "error": f"This cut cannot be rendered: {e}."}
    except Exception as e:
        message = str(e) if isinstance(e, RuntimeError) else f"{type(e).__name__}: {e}"
        result = {"ok": False, "error": message[:500], **getattr(e, "facts", {})}
    put_json(event["resultKey"], result)
    print(json.dumps({"kind": "timeline", "jobId": event.get("jobId"), **result}))
    return result
