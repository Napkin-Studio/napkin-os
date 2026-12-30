"""The sound director: Dex plans an ad's sound and directs its lines, Jude reviews the mix (features/audio-studio.clan).

Three jobs, each one Claude call on the director's model port with its own prompt, and only the craft sheets that job
needs (prompts/sound/):

  sound_plan     SoundBrief {kind, lengthS, lines, shots?, brand?, note?} -> Job.soundPlan: how each voice is cast, the
                 effects, beds, music and pauses with their place and purpose, where silence goes, the music brief
  readings       one line in its scene -> Job.readings: three really different ways to perform it. A reading that changes
                 a word is dropped here, in code, and the call is made once more when fewer than three are left
  sound_review   the plan's cues, the mix report and the takes' word checks -> Job.soundReview: at most five fixes, each
                 naming a cue. It reads numbers and cannot hear the ad; its prompt says so

    director.run(op, req, *, effort=None, room_s=ROOM_S) -> {FIELD[op]: ..., "rationale": str, "_usage": dict | None}

It plans and directs only: it never makes a sound, adds a voice or spends on one. What comes back is settled in code
(lengths and lists cut to the contract, line numbers and cue ids that exist). A call that fails, or an answer with nothing
usable in it, raises NoAnswer with what it spent, and the job fails for free and may be tried again. With no model (the
local relay, Claude off) `NoSoundDirector` answers so the screens work: the line as written, an empty plan, no fixes.
"""

from __future__ import annotations

import logging
import re
import time
from pathlib import Path
from typing import Callable

import audio
import hearing

log = logging.getLogger("relay.sounddirector")

VERSION = {"sound_plan": "sound_plan.v1", "readings": "readings.v1", "sound_review": "sound_review.v1"}
FIELD = {"sound_plan": "soundPlan", "readings": "readings", "sound_review": "soundReview"}
FAILED = {"sound_plan": "Dex could not plan the sound. Try again.", "readings": "Dex could not find three readings of this line. Try again.",
          "sound_review": "Jude could not review the sound. Try again."}
# The craft each job is given, and what radio adds to it. Only what it needs: a longer prompt dilutes the rest.
SHEETS = {"sound_plan": ("casting", "sound-design", "music"), "readings": ("directing-a-read",), "sound_review": ("mixing", "sound-design")}
RADIO_SHEET = {"sound_plan": "radio", "sound_review": "radio"}
PROMPTS = Path(__file__).parent / "prompts"
ROOM_S = 52.0
AGAIN_S = 15.0          # the least room worth a second call for readings
MAX_TOKENS = 8000       # its thinking counts against this
EFFORT = "medium"
READINGS = 3
FIXES_MAX = 5
SPEECH_SENT = 200       # stretches of speech in the report the review is shown
KINDS = ("sfx", "ambience", "music", "pause")
_COMMENT = re.compile(r"\A\s*<!--.*?-->\s*", re.S)
_MARKUP = re.compile(r"</?[A-Za-z][^<>]*>")   # SSML and the like: not direction for this voice


class NoAnswer(RuntimeError):
    """No usable answer; `usage` is what the calls spent."""

    def __init__(self, message: str, usage: dict | None = None):
        super().__init__(message)
        self.usage = usage


def _cut(text, limit: int) -> str:
    from sizeplan import fit_words
    text = str(text or "").strip()
    return text if len(text) <= limit else fit_words(text, limit)[:limit]


def _whole(value, high: int) -> int | None:
    """A line number kept inside the script; None when it is not one."""
    return max(0, min(high, int(value))) if isinstance(value, (int, float)) and not isinstance(value, bool) else None


def _seconds(value, high: float) -> float | None:
    if not isinstance(value, (int, float)) or isinstance(value, bool) or not 0 <= value <= high:
        return None
    return round(float(value), 2)


# ── what each job answers ───────────────────────────────────────────────────

def _obj(props: dict, required: list[str]) -> dict:
    return {"type": "object", "properties": props, "required": required, "additionalProperties": False}


_S = {"type": "string"}
_N = {"type": "number"}
_I = {"type": "integer"}
SCHEMA = {
    "sound_plan": _obj({
        "casting": {"type": "array", "items": _obj({"who": _S, "about": _S, "direction": _S}, ["who", "about", "direction"])},
        "cues": {"type": "array", "items": _obj({"kind": {"enum": list(KINDS)}, "text": _S, "purpose": _S, "afterLine": _I, "mediaId": _S, "shotId": _S,
                                                 "atS": _N, "lengthS": _N, "under": {"type": "boolean"}},
                                                ["kind", "text", "purpose", "afterLine"])},
        "silence": {"type": "array", "items": _obj({"afterLine": _I, "why": _S}, ["afterLine", "why"])},
        "music": _obj({"use": {"type": "boolean"}, "brief": _S, "why": _S}, ["use", "brief", "why"]),
        "rationale": _S}, ["casting", "cues", "silence", "music", "rationale"]),
    "readings": _obj({"readings": {"type": "array", "items": _obj({"label": _S, "performed": _S, "why": _S}, ["label", "performed", "why"])}},
                     ["readings"]),
    "sound_review": _obj({"fixes": {"type": "array", "items": _obj({"cueId": _S, "fix": _S, "why": _S}, ["cueId", "fix", "why"])},
                          "verdict": _S}, ["fixes", "verdict"]),
}


# ── what it reads ───────────────────────────────────────────────────────────

def _brief(ad: dict) -> dict:
    """A SoundBrief as the prompts read it: the lines numbered from 1, so afterLine can name them (0: before the first)."""
    files = [{**f, "heard": hearing.shape_only(f["heard"])} if f["use"] == "like" and f.get("heard") else f for f in ad.get("files") or []]
    return {**{k: ad[k] for k in ("kind", "lengthS", "shots", "brand", "note") if ad.get(k)}, **({"files": files} if files else {}),
            "lines": [{"n": n, **line} for n, line in enumerate(ad["lines"], start=1)]}


def payload_for(op: str, inp: dict) -> dict:
    if op == "sound_plan":
        return _brief(inp["soundPlan"])
    if op == "readings":
        return dict(inp["reading"])
    r = inp["soundReview"]
    report = {**r["report"], "speech": r["report"]["speech"][:SPEECH_SENT]}
    return {"ad": _brief(r["ad"]), "cues": r["cues"], "report": report, **({"takes": r["takes"]} if r.get("takes") else {})}


def is_radio(op: str, inp: dict) -> bool:
    ad = inp.get("soundPlan") if op == "sound_plan" else (inp.get("soundReview") or {}).get("ad")
    return (ad or {}).get("kind") == "radio"


# ── the answers made safe ───────────────────────────────────────────────────

def settle_plan(answer: dict, ad: dict) -> dict:
    """Job.soundPlan: everything cut to the contract, every cue at a line that exists and a shot of this ad, no time past
    its end, and no music cue in an ad that uses none."""
    last, length = len(ad["lines"]), float(ad["lengthS"])
    shots = {s["id"] for s in ad.get("shots") or []}
    files = {f["id"]: f for f in ad.get("files") or [] if f["use"] == "track"}
    casting = []
    for c in answer.get("casting") or []:
        who, about = _cut(c.get("who"), 60), _cut(c.get("about"), 300)
        if who and about:
            direction = _cut(audio.short_direction(c.get("direction")), 300)
            casting.append({"who": who, "about": about, **({"direction": direction} if direction else {})})
    m = answer.get("music") or {}
    brief, why = _cut(m.get("brief"), 1000), _cut(m.get("why"), 300)
    use = bool(m.get("use")) and bool(brief)
    music = {"use": use, "brief": brief if use else "", **({"why": why} if why else {})}
    cues = []
    for c in answer.get("cues") or []:
        after, text = _whole(c.get("afterLine"), last), _cut(c.get("text"), 500)
        file = files.get(c.get("mediaId")) if c.get("kind") != "pause" else None   # an uploaded sound, placed as it is
        text = text or (file or {}).get("name", "")
        if c.get("kind") not in KINDS or after is None or not (text or c["kind"] == "pause") or (c["kind"] == "music" and not use and not file):
            continue
        if c.get("mediaId") and not file:   # a file that is not one of the ad's own sounds: nothing to play
            continue
        cue = {"kind": c["kind"], "text": text, "purpose": _cut(c.get("purpose"), 300), "afterLine": after}
        if file:
            cue["mediaId"] = file["id"]
        if c.get("shotId") in shots:
            cue["shotId"] = c["shotId"]
        for k in ("atS", "lengthS"):
            s = _seconds(c.get(k), length)
            if s is not None and (k == "atS" or (s > 0 and not file)):   # an uploaded sound plays its own length
                cue[k] = s
        if isinstance(c.get("under"), bool):
            cue["under"] = c["under"]
        cues.append(cue)
    silence = [{"afterLine": n, "why": _cut(s.get("why"), 300)} for s in answer.get("silence") or []
               if (n := _whole(s.get("afterLine"), last)) is not None and s.get("why")]
    return {"casting": casting[:12], "cues": cues[:40], "silence": silence[:8], "music": music}


def settle_readings(found: list, text: str, kept: list[dict] | None = None) -> tuple[list[dict], list[dict]]:
    """(the readings that say the script word for word and differ from each other, those dropped and why). `kept`: the ones
    already good, from the first call."""
    good, dropped = list(kept or []), []
    seen = {" ".join(r["performed"].split()) for r in good}
    for r in found or []:
        performed = " ".join(str((r or {}).get("performed") or "").split())
        why = None
        if not performed or len(performed) > 4000:
            why = "It is empty or too long."
        elif _MARKUP.search(performed):
            why = "It has <markup>. Only [tags], capitals and punctuation direct this voice."
        elif not audio.same_words(performed, text):
            why = audio.words_problem(performed, text)
        elif long := audio.long_direction(performed):
            why = f"The direction {long[:80]} is too long and may be read out loud. Use at most {audio.TAG_WORDS} words."
        elif performed in seen:
            why = "It is the same as another reading."
        if why:
            dropped.append({"performed": performed[:4000], "why": why})
            continue
        seen.add(performed)
        about = _cut(r.get("why"), 300)
        good.append({"label": _cut(r.get("label"), 60) or f"Reading {len(good) + 1}", "performed": performed, **({"why": about} if about else {})})
    return good[:READINGS], dropped


def settle_review(answer: dict, cues: list[dict]) -> dict:
    """Job.soundReview: at most five fixes, each on a cue of this ad."""
    known = {c["id"] for c in cues}
    fixes = []
    for f in answer.get("fixes") or []:
        words = _cut(f.get("fix"), 300)
        if f.get("cueId") in known and words:
            why = _cut(f.get("why"), 300)
            fixes.append({"cueId": f["cueId"], "fix": words, **({"why": why} if why else {})})
    verdict = _cut(answer.get("verdict"), 300)
    return {"fixes": fixes[:FIXES_MAX], **({"verdict": verdict} if verdict else {})}


# ── the two directors ───────────────────────────────────────────────────────

class NoSoundDirector:
    """No model: enough for the screens to work, and honest that nobody planned it."""

    model = "none"

    def run(self, op: str, req: dict, *, effort: str | None = None, room_s: float = ROOM_S) -> dict:
        inp = req["input"]
        out = {"sound_plan": lambda: {"casting": [], "cues": [], "silence": [], "music": {"use": False, "brief": ""}},
               "readings": lambda: [{"label": "As written", "performed": inp["reading"]["text"]}],
               "sound_review": lambda: {"fixes": []}}[op]()
        return {FIELD[op]: out, "rationale": "No model is set up here, so nothing was planned.", "_usage": None}


class SoundDirector:
    """Claude on the director's model port."""

    def __init__(self, port, prompt_dir: Path = PROMPTS, model: Callable[[], str] | None = None, clock=time.monotonic):
        self.port, self.prompt_dir, self._model, self.clock = port, prompt_dir, model, clock

    @property
    def model(self) -> str:
        if self._model:
            return self._model()
        named = getattr(self.port, "model", None)
        return named if isinstance(named, str) else "unknown"

    def system(self, op: str, radio: bool = False) -> str:
        """The job's prompt, then its craft sheets."""
        sheets = [*SHEETS[op], *([RADIO_SHEET[op]] if radio and op in RADIO_SHEET else [])]
        parts = [_COMMENT.sub("", (self.prompt_dir / f"{VERSION[op]}.md").read_text())]
        parts += [(self.prompt_dir / "sound" / f"{name}.md").read_text() for name in sheets]
        return "\n\n---\n\n".join(p.strip() for p in parts) + "\n"

    def run(self, op: str, req: dict, *, effort: str | None = None, room_s: float = ROOM_S) -> dict:
        from cutdowns import plan_port
        from director.model import Usage

        inp, usage, started = req["input"], Usage(), self.clock()
        system, payload = self.system(op, is_radio(op, inp)), payload_for(op, inp)
        model = self._model() if self._model else None

        def spent() -> dict:
            return {"input_tokens": getattr(usage, "input_tokens", 0), "output_tokens": getattr(usage, "output_tokens", 0)}

        def ask(body: dict) -> dict:
            port = plan_port(self.port, room_s - (self.clock() - started))
            answer = port.call(op, system, body, SCHEMA[op], usage=usage, attribution=req.get("jobId", op), max_tokens=MAX_TOKENS,
                               effort=effort or EFFORT, **({"model": model} if model else {}))
            if not isinstance(answer, dict):
                raise NoAnswer("the answer is not an object")
            return answer

        try:
            answer = ask(payload)
            if op == "sound_plan":
                out = settle_plan(answer, inp["soundPlan"])
            elif op == "sound_review":
                out = settle_review(answer, inp["soundReview"]["cues"])
            else:
                text = inp["reading"]["text"]
                out, dropped = settle_readings(answer.get("readings"), text)
                if len(out) < READINGS and room_s - (self.clock() - started) >= AGAIN_S:
                    log.info("readings of %s: %d dropped, asked once more", req.get("jobId"), len(dropped))
                    try:
                        more = ask({**payload, "again": {"need": READINGS - len(out), "keep": out, "dropped": dropped}})
                        out, _ = settle_readings(more.get("readings"), text, out)
                    except Exception as e:  # what the first call gave still stands
                        log.warning("readings of %s: the second call failed (%s)", req.get("jobId"), type(e).__name__)
                if not out:
                    raise NoAnswer("no reading kept the script's words")
        except Exception as e:
            raise NoAnswer(f"{type(e).__name__}: {e}", spent()) from e
        return {FIELD[op]: out, "rationale": _cut(answer.get("rationale") or answer.get("verdict"), 2000), "_usage": spent()}


def make(director) -> NoSoundDirector | SoundDirector:
    """On the director's model port with its per-click model (as picturecheck.make), or none when the relay has no model."""
    inner = getattr(director, "director", director)
    port = getattr(inner, "port", None)
    return NoSoundDirector() if port is None else SoundDirector(port, model=lambda: inner.per_click_model)
