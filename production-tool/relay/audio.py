"""Sound: what the relay itself decides about a voice line, an effect, a piece of music, a word check, a voice list and a
mix (features/audio-studio.clan, features/audio-elevenlabs.clan). Pure functions: no provider, no store, no model.

  same_words / heard_check   a performed line against its script; a take's words against its script
  word_times                 when each word is said, from the voice's character timing
  length_s / wav / tone      a sound file's own length; a WAV around PCM; the mock's tones
  take_key                   the hash under which a made take is found again (the same words, voice, settings and model)
  provider_job / settings    the job a sound provider gets; what its price depends on
  mix_event                  a Mix as stitch reads it: each layer's stored key in place of its asset
"""

from __future__ import annotations

import array
import difflib
import hashlib
import io
import json
import math
import re
import struct
import unicodedata
import wave

# Ops a sound provider runs; every op of the sound kit (flag sound).
PROVIDER_OPS = ("vo", "sfx", "music", "listen", "revoice", "voices")
CLAUDE_OPS = ("sound_plan", "readings", "sound_review")
SOUND_OPS = (*PROVIDER_OPS, "audio_mix", *CLAUDE_OPS)
TAKE_OPS = ("vo", "sfx", "music", "revoice")   # what comes back is a sound, kept and found again
NOT_SET_UP = "Sound is not set up yet."
VOICE_ID = re.compile(r"[A-Za-z0-9_-]{1,64}")

_TAG = re.compile(r"\[[^\[\]]*\]")
TAG_WORDS = 3   # heard on real eleven_v4 reads: a longer direction is sometimes read out loud as if it were script
# A word as it is said: letters with inner apostrophes, a number with its separators, or a sign that is read out.
_WORD = re.compile(r"\d+(?:[.,:]\d+)*|[^\W\d_]+(?:'[^\W\d_]+)*|[%&@#+=€$£¥]", re.UNICODE)


# ── the words ───────────────────────────────────────────────────────────────

def words(text: str | None, tags: bool = False) -> list[str]:
    """The words of a line, for comparing: directions in [brackets] taken out (unless `tags`), case and punctuation
    ignored, curly apostrophes straight, accents composed."""
    t = unicodedata.normalize("NFKC", text or "").replace("’", "'").replace("‘", "'").replace("ʼ", "'")
    if not tags:
        t = _TAG.sub(" ", t)
    return [w.casefold() for w in _WORD.findall(t)]


def long_direction(performed: str) -> str | None:
    """The first direction with a part of more than TAG_WORDS words, which the voice may say out loud, or None."""
    for tag in _TAG.findall(performed or ""):
        if any(len(part.split()) > TAG_WORDS for part in re.split(r"[,.;:]", tag[1:-1])):
            return tag
    return None


def short_direction(note: str | None) -> str:
    """How to say a line, as the voice can take it: its parts of at most TAG_WORDS words, three at most, or ""."""
    parts = [" ".join(p.split()) for p in re.split(r"[,.;:]", note or "")]
    return ", ".join([p for p in parts if p and len(p.split()) <= TAG_WORDS][:3])


def same_words(performed: str, text: str) -> bool:
    """The performed line says the script, word for word, in its order: only directions, capitals and punctuation differ."""
    said = words(performed)
    return bool(said) and said == words(text)


def words_problem(performed: str, text: str) -> str | None:
    """Why a performed line may not be spoken, in the person's words, or None."""
    if same_words(performed, text):
        return None
    if not words(text):
        return "This line has no words to say yet."
    missed, added = differ(words(text), words(performed))
    bits = [f"it leaves out \"{' '.join(missed[:6])}\""] if missed else []
    bits += [f"it adds \"{' '.join(added[:6])}\""] if added else []
    return f"The line must say the script word for word, and {' and '.join(bits) or 'its words are in another order'}."


def differ(want: list[str], got: list[str]) -> tuple[list[str], list[str]]:
    """(words of `want` missing from `got`, words of `got` that are not in `want`), in order. A run written as one word in
    one and two in the other ("tea time", "teatime") is the same."""
    missed: list[str] = []
    added: list[str] = []
    for op, a0, a1, b0, b1 in difflib.SequenceMatcher(None, want, got, autojunk=False).get_opcodes():
        if op == "equal" or "".join(want[a0:a1]) == "".join(got[b0:b1]):
            continue
        missed += want[a0:a1]
        added += got[b0:b1]
    return missed, added


def heard_check(text: str, heard: str) -> dict:
    """A take's words against its line (Job.sound.check): {ok, missed, added}, each at most 100 of 80 characters."""
    missed, added = differ(words(text), words(heard, tags=True))
    return {"ok": not missed and not added, "missed": [w[:80] for w in missed[:100]], "added": [w[:80] for w in added[:100]]}


def word_times(alignment: dict | None) -> list[dict]:
    """[{text, fromS, toS}] from a voice's character timing ({characters, character_start_times_seconds,
    character_end_times_seconds}); [] when it is missing or does not add up, and the take plays all the same. What is
    inside [brackets] is a direction, not a word."""
    a = alignment if isinstance(alignment, dict) else {}
    chars, starts, ends = (a.get(k) for k in ("characters", "character_start_times_seconds", "character_end_times_seconds"))
    if not (isinstance(chars, list) and isinstance(starts, list) and isinstance(ends, list)
            and chars and len(chars) == len(starts) == len(ends)):
        return []
    out: list[dict] = []
    cur, t0, t1, depth = "", 0.0, 0.0, 0

    def close():
        nonlocal cur
        if _WORD.search(cur):
            out.append({"text": cur[:200], "fromS": round(t0, 3), "toS": round(max(t0, t1), 3)})
        cur = ""

    try:
        for c, s, e in zip(chars, starts, ends):
            c = str(c)
            if c == "[":
                close()
                depth += 1
            elif c == "]" and depth:
                depth -= 1
            elif depth:
                continue
            elif not c.strip():
                close()
            else:
                if not cur:
                    t0 = max(0.0, float(s))
                cur, t1 = cur + c, float(e)
    except (TypeError, ValueError):
        return []
    close()
    return out[:2000]


# ── the files ───────────────────────────────────────────────────────────────

def wav(pcm: bytes, rate: int, channels: int = 1) -> bytes:
    """16-bit PCM as a WAV file."""
    out = io.BytesIO()
    with wave.open(out, "wb") as w:
        w.setnchannels(channels)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(pcm[:len(pcm) // (2 * channels) * (2 * channels)])
    return out.getvalue()


def tone(seconds: float, hz: tuple[float, ...] = (220.0,), rate: int = 24000, level: float = 0.2, pulse_s: float | None = None) -> bytes:
    """A quiet WAV tone, so the mock's sounds can be heard, measured and mixed: `hz` sounding together, or in turn every
    `pulse_s`. Faded at both ends so it never clicks."""
    n = max(1, round(seconds * rate))
    fade = max(1, min(n // 2, rate // 50))
    peak = 32767 * level
    samples = array.array("h", bytes(2 * n))
    for i in range(n):
        t = i / rate
        on = [hz[int(t / pulse_s) % len(hz)]] if pulse_s else hz
        v = sum(math.sin(2 * math.pi * f * t) for f in on) / len(on)
        if pulse_s:
            v *= 0.5 - 0.5 * math.cos(2 * math.pi * (t % pulse_s) / pulse_s)
        samples[i] = int(peak * v * min(1.0, i / fade, (n - 1 - i) / fade))
    if struct.pack("=H", 1) != struct.pack("<H", 1):
        samples.byteswap()
    return wav(samples.tobytes(), rate)


_MP3_KBPS = {1: (0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320), 2: (0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160)}
_MP3_HZ = {3: (44100, 48000, 32000), 2: (22050, 24000, 16000), 0: (11025, 12000, 8000)}


def _mp3_s(data: bytes) -> float | None:
    """An MP3's length by counting its frames (layer III)."""
    i = 0
    if data[:3] == b"ID3" and len(data) > 10:
        i = 10 + (data[6] << 21 | data[7] << 14 | data[8] << 7 | data[9])
    total, frames, lost = 0.0, 0, 0
    while i + 4 <= len(data):
        b1, b2 = data[i + 1], data[i + 2]
        version, layer, br, sr = b1 >> 3 & 3, b1 >> 1 & 3, b2 >> 4, b2 >> 2 & 3
        if data[i] != 0xFF or b1 & 0xE0 != 0xE0 or version == 1 or layer != 1 or br in (0, 15) or sr == 3:
            i, lost = i + 1, lost + 1
            if lost > 65536:   # not an MP3, or its tail is something else
                break
            continue
        hz, per = _MP3_HZ[version][sr], 1152 if version == 3 else 576
        size = per // 8 * _MP3_KBPS[1 if version == 3 else 2][br] * 1000 // hz + (b2 >> 1 & 1)
        total, frames, lost, i = total + per / hz, frames + 1, 0, i + size
    return round(total, 3) if frames > 1 else None


def length_s(data: bytes) -> float | None:
    """A WAV's or an MP3's own length in seconds, or None when it is neither."""
    if data[:4] == b"RIFF" and data[8:12] == b"WAVE":
        try:
            with wave.open(io.BytesIO(data)) as w:
                return round(w.getnframes() / w.getframerate(), 3)
        except (wave.Error, EOFError, ZeroDivisionError):
            return None
    return _mp3_s(data)


# ── the job ─────────────────────────────────────────────────────────────────

def problem(op: str, inp: dict) -> str | None:
    """Why a sound job is refused before anything is paid for, in the person's words, or None."""
    if op == "vo":
        return words_problem(inp["performed"], inp["text"])
    if op in ("listen", "revoice") and not str((inp.get("audio") or {}).get("mime", "")).startswith(("audio/", "video/")):
        return "This needs a sound recording."
    if op == "listen" and not words(inp["text"]):
        return "This line has no words to check."
    q = inp.get("voices") or {}
    if op == "voices" and q.get("from") == "add":
        if not all(q.get(k) for k in ("voiceId", "ownerId", "name")):
            return "Pick the voice to add from the library."
        if not VOICE_ID.fullmatch(q["voiceId"]) or not re.fullmatch(r"[A-Za-z0-9_-]{1,160}", q["ownerId"]):
            return "That is not a voice from the library."
    return None


def length_problem(seconds: float | None, low: float | None, high: float | None) -> str | None:
    """Why a length is refused, from the sheet's limits, or None."""
    if seconds is None or ((low is None or seconds >= low) and (high is None or seconds <= high)):
        return None
    if low is None:
        return f"This can be at most {high:g} seconds long."
    return f"This must be at least {low:g} seconds long." if high is None else f"This can be {low:g} to {high:g} seconds long."


def settings(op: str, inp: dict) -> dict:
    """What a sound job's price depends on (contracts/pricing.py)."""
    if op == "vo":
        return {"characters": len(inp.get("performed") or "")}
    if op == "listen" and inp.get("names") is not None:  # a recording heard (hearing.as_listen): names cost a little more
        return {**({"durationS": inp["durationS"]} if inp.get("durationS") else {}), "names": inp["names"]}
    return {"durationS": inp["durationS"]} if op != "voices" and inp.get("durationS") is not None else {}


def provider_job(op: str, inp: dict, provider: str, model: str) -> dict:
    """The job as a sound provider gets it. `sound` is the request the adapter reads; nothing in it names the agency."""
    keep = {"vo": ("voice", "stability", "previousText", "nextText", "previousIds", "language"), "sfx": ("loop",), "music": (),
            "listen": ("language", "text"), "revoice": ("voice", "stability"), "voices": ("voices",)}[op]
    out = {"provider": provider, "model": model, "prompt": inp.get("performed") or inp.get("prompt") or "",
           "sound": {k: inp[k] for k in keep if inp.get(k) is not None}}
    if inp.get("durationS") is not None:
        out["durationS"] = inp["durationS"]
    if op in ("vo", "revoice") and inp.get("seed") is not None:
        out["seed"] = inp["seed"]
    if op in ("listen", "revoice"):
        out["sound"]["recording"] = inp["audio"]["sha256"]
    return out


def take_key(tenant: str, op: str, pjob: dict, fmt: str | None) -> str:
    """Where a take made for this request is noted, for its agency only: the same words, voice, settings, model and format
    find it again and cost nothing. The lines around it are not part of it: a changed neighbour does not pay for a new
    read by itself (input.again does)."""
    spec = {k: pjob[k] for k in ("provider", "model", "prompt", "durationS", "seed") if k in pjob}
    spec["sound"] = {k: v for k, v in (pjob.get("sound") or {}).items() if k not in ("previousText", "nextText", "previousIds")}
    digest = hashlib.sha256(json.dumps([op, fmt, spec], sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    return f"tenants/{tenant}/takes/{digest}.json"


def mix_event(mix: dict, key_for) -> dict | None:
    """The mix as stitch/mix.py reads it: each layer's stored key in place of its asset, everything else as it came. None
    when a layer's sound is not the agency's. key_for: assetRef -> key or None."""
    layers = []
    for layer in mix["layers"]:
        key = key_for(layer["asset"])
        if not key:
            return None
        layers.append({"key": key, **{k: v for k, v in layer.items() if k != "asset"}})
    return {**mix, "layers": layers}
