"""The picture check: does one picture show what it should? (features/pt-producer.clan)

A frame job with `input.check` ({picture, kind: reference|frame, expect, refs?, previous?}) makes no picture. Dex looks
at the picture once, against `expect` (what it should show: who by @name, where, what happens, the light) and the named
references (their pictures and character cards), and answers Job.check:

    {verdict: pass|fix|unverifiable, problems: [str], fixWords?: str, by: claude|none}

The Producer run (web jobs/producer.ts) checks every reference and frame it makes; on `fix` it makes the picture again
once with `fixWords`, then checks the redo with `previous.problems`. The relay never redoes anything itself.

The interface, in the edit planner's shape (editplan.py):

    checker.check(req, fetch, *, effort=None)
        -> {"check": {...}, "rationale": str, "_model": str, "_usage": dict | None, "_latencyMs": int}

`PictureChecker` is one Claude vision call on the director's model port: its own prompt (picture_check.v1), the schema in
code, one try of up to CHECK_S inside the relay Lambda's ROOM_S (cutdowns.plan_port). Claude sees the picture (1024 px)
and up to REFS_SEEN reference pictures (512 px, pictures.labelled); every ref's card (cards.py, attached by the relay
before the call) goes in the JSON. The relay settles the answer (`settle`): lists and lengths cut to the contract, a pass
with no problems, a fix with nothing named becomes unverifiable, a fix without words gets the problems as its words.

With config flags.storyboardContinuity (features/pt-storyboard-continuity.clan) the checker runs `picture_check.v2`: a frame
check also sees `before` (the frame before, attached after the picture) and reads `staging`; and kind `storyboard` looks at
every frame of a storyboard in order (`frames`, each at FRAME_PX) against the `script` and each frame's expect, in one call,
and answers on fix one problem per frame to redraw, `{n, problem, fixWords}` (`settle_storyboard`).

`NoChecker` (no model, Claude off) and every failure (a timeout, an error, an answer that does not parse, a picture that
cannot be read) answer `unverifiable` by `none` with no problems: the check never fails the job, and `unverifiable` never
asks for a redo. A failed call keeps what it spent (`_usage`), booked as the job's agentUsd.
"""

from __future__ import annotations

import logging
import re
import time
from pathlib import Path
from typing import Callable

log = logging.getLogger("relay.picturecheck")

PROMPT_VERSION = "picture_check.v1"
# With config flags.storyboardContinuity (features/pt-storyboard-continuity.clan): v1 plus the frame before, the staging and
# the storyboard check. Off, PROMPT_VERSION runs as before.
CONTINUITY_PROMPT_VERSION = "picture_check.v2"
PURPOSE = "picture_check"
PROMPTS = Path(__file__).parent / "prompts"
CHECK_S = 40.0        # one try of up to this, inside the relay Lambda's 60 s
ROOM_S = 52.0
MAX_TOKENS = 6000     # Opus at medium thinks, and its thinking counts against this
EFFORT = "medium"     # absent config.director.efforts.picture_check (owner 2026-12-06: medium for every step)
PICTURE_PX = 1024     # faces against their references want more than the edit planner's 768
REFS_SEEN = 6         # reference pictures Claude looks at; every ref's card goes in the JSON
REF_PX = 512
BEFORE_PX = 768       # the frame before: the room, the props and who stands where, against the picture
FRAME_PX = 512        # each frame of a storyboard check
FRAMES_MAX = 12       # JobInput.check.frames maxItems
FRAME_EXPECT_MAX = 1500
SCRIPT_MAX = 4000
STAGING_MAX = 600
STORYBOARD_REFS_SEEN = 4
STORYBOARD_PROBLEMS_MAX = 12
FETCH_S = 3.0
REFS_MAX = 14         # JobInput.check.refs maxItems
PROBLEMS_MAX = 8      # Job.check.problems maxItems
PROBLEM_MAX = 300     # each problem's maxLength
FIX_MAX = 1000        # Job.check.fixWords maxLength
EXPECT_MAX = 4000     # JobInput.check.expect maxLength
ANSWER_MAX = 2000     # what the model may answer for a text field; the relay cuts at a sentence
VERDICTS = ("pass", "fix", "unverifiable")
_COMMENT = re.compile(r"\A\s*<!--.*?-->\s*", re.S)


class _NotAnObject(ValueError):
    """Claude answered with something that is not an object."""


def unverifiable(problems: list[str] | None = None, by: str = "none", why: str | None = None) -> dict:
    """The answer when no check ran (by none) or Claude could not tell (by claude, with why). `why`: the call to Claude
    itself failed (a usage limit, an outage, a timeout), in its own words, so the web can stop and say so rather than
    carry on unchecked (Producer live round 5: a 5-hour limit left four frames unchecked and nobody was told)."""
    out = {"verdict": "unverifiable", "problems": list(problems or []) if by == "claude" else [], "by": by}
    if by == "none" and why:
        out["why"] = str(why).strip().splitlines()[0][:300]
    return out


def _cut(text, limit: int) -> str:
    from sizeplan import fit_words
    return fit_words(str(text or ""), limit) if text else ""


def _check_input(req: dict) -> dict:
    return (req.get("input") or {}).get("check") or {}


def _version(prompt_version: str) -> int:
    m = re.search(r"\.v(\d+)", prompt_version or "")
    return int(m.group(1)) if m else 0


class NoChecker:
    """No model (no port, or the agency has Claude off): no check, unverifiable by none."""

    model = "none"
    sees_images = False

    def __init__(self, why: str = "no model", prompt_version: str = PROMPT_VERSION):
        self.why = why
        self.prompt_version = prompt_version

    def check(self, req: dict, fetch=None, *, effort: str | None = None, **_) -> dict:
        return {"check": unverifiable(), "rationale": f"No check ran ({self.why}).", "_model": self.model,
                "_usage": None, "_latencyMs": 0}


def output_schema(kind: str | None = None) -> dict:
    """What the model answers. A storyboard check answers one problem per frame to redraw, and its reasons when it cannot
    tell."""
    if kind == "storyboard":
        return {
            "type": "object",
            "properties": {
                "verdict": {"enum": list(VERDICTS)},
                "problems": {"type": "array", "maxItems": 24, "items": {
                    "type": "object",
                    "properties": {"n": {"type": "integer"}, "problem": {"type": "string", "maxLength": ANSWER_MAX},
                                   "fixWords": {"type": "string", "maxLength": ANSWER_MAX}},
                    "required": ["n", "problem", "fixWords"], "additionalProperties": False}},
                "reasons": {"type": "array", "maxItems": 4, "items": {"type": "string", "maxLength": ANSWER_MAX}},
                "rationale": {"type": "string", "maxLength": ANSWER_MAX},
            },
            "required": ["verdict", "problems"],
            "additionalProperties": False,
        }
    return {
        "type": "object",
        "properties": {
            "verdict": {"enum": list(VERDICTS)},
            "problems": {"type": "array", "maxItems": 12, "items": {"type": "string", "maxLength": ANSWER_MAX}},
            "fixWords": {"type": "string", "maxLength": ANSWER_MAX},
            "rationale": {"type": "string", "maxLength": ANSWER_MAX},
        },
        "required": ["verdict", "problems", "fixWords"],
        "additionalProperties": False,
    }


def settle(answer: dict) -> tuple[dict, list[str]]:
    """Claude's answer made safe: (Job.check with by "claude", what the relay changed, in plain words). Problems cut to
    PROBLEMS_MAX of PROBLEM_MAX characters each, fixWords to FIX_MAX, both at a sentence. A pass carries no problems and
    no words; a fix that names no problem cannot be acted on, so it is unverifiable; a fix with no words gets its
    problems as the redo's words; an unverifiable keeps its reasons and never words."""
    said: list[str] = []
    verdict = answer.get("verdict") if answer.get("verdict") in VERDICTS else "unverifiable"
    if verdict != answer.get("verdict"):
        said.append(f"The verdict {answer.get('verdict')!r} is not one of {', '.join(VERDICTS)}, so it reads as unverifiable.")
    problems = [p for p in (_cut(x, PROBLEM_MAX) for x in answer.get("problems") or [] if isinstance(x, str)) if p]
    if len(problems) > PROBLEMS_MAX:
        said.append(f"{len(problems)} problems were named; the first {PROBLEMS_MAX} are kept.")
        problems = problems[:PROBLEMS_MAX]
    words = _cut(answer.get("fixWords") or "", FIX_MAX)
    if verdict == "pass":
        return {"verdict": "pass", "problems": [], "by": "claude"}, said
    if verdict == "fix" and not problems:
        said.append("A fix was asked for with no problem named, so it reads as unverifiable.")
        return unverifiable(by="claude"), said
    if verdict == "fix":
        if not words:
            said.append("The fix came without words for the redo, so its problems are the words.")
            words = _cut("Make it again, correcting this: " + " ".join(problems), FIX_MAX)
        return {"verdict": "fix", "problems": problems, "fixWords": words, "by": "claude"}, said
    return unverifiable(problems, by="claude"), said


def settle_storyboard(answer: dict, frames: list[int]) -> tuple[dict, list[str]]:
    """A storyboard check's answer made safe: (Job.check by claude, what the relay changed). On fix, one problem per frame
    to redraw ({n, problem, fixWords}), only frames the check was sent (`frames`, their n), the first per frame, each cut at
    a sentence, at most STORYBOARD_PROBLEMS_MAX in frame order; a problem without words gets its problem as the redraw's
    words; a fix that names no frame it was sent is unverifiable. A pass carries no problems; an unverifiable keeps its
    reasons as plain sentences."""
    said: list[str] = []
    verdict = answer.get("verdict") if answer.get("verdict") in VERDICTS else "unverifiable"
    if verdict != answer.get("verdict"):
        said.append(f"The verdict {answer.get('verdict')!r} is not one of {', '.join(VERDICTS)}, so it reads as unverifiable.")
    if verdict == "pass":
        return {"verdict": "pass", "problems": [], "by": "claude"}, said
    if verdict == "unverifiable":
        reasons = [p for p in (_cut(x, PROBLEM_MAX) for x in answer.get("reasons") or [] if isinstance(x, str)) if p]
        return unverifiable(reasons[:PROBLEMS_MAX], by="claude"), said
    known = set(frames)
    kept: dict[int, dict] = {}
    for item in answer.get("problems") or []:
        if not isinstance(item, dict):
            continue
        n, problem = item.get("n"), _cut(item.get("problem"), PROBLEM_MAX)
        if not isinstance(n, int) or isinstance(n, bool) or n not in known:
            said.append(f"A problem named frame {n!r}, which the check was not sent; it is left out.")
            continue
        if not problem or n in kept:
            continue
        words = _cut(item.get("fixWords") or "", FIX_MAX) or _cut("Make it again, correcting this: " + problem, FIX_MAX)
        kept[n] = {"n": n, "problem": problem, "fixWords": words}
    if not kept:
        said.append("A fix was asked for with no frame it was sent named, so it reads as unverifiable.")
        return unverifiable(by="claude"), said
    problems = [kept[n] for n in sorted(kept)][:STORYBOARD_PROBLEMS_MAX]
    return {"verdict": "fix", "problems": problems, "by": "claude"}, said


class PictureChecker:
    """Claude on the director's model port: looks at one picture and its references and says whether it shows what it
    should."""

    prompt_version = PROMPT_VERSION
    sees_images = True

    def __init__(self, port, prompt_dir: Path = PROMPTS, prompt_version: str = PROMPT_VERSION,
                 model: Callable[[], str] | None = None, clock=time.monotonic):
        """`model`: the id to ask, read at each check (make() passes the director's per-click model); None: the port's
        own route (the tests)."""
        self.port = port
        self._model = model
        self.prompt_version = prompt_version
        self.clock = clock
        self.system = _COMMENT.sub("", (prompt_dir / f"{prompt_version}.md").read_text()).rstrip() + "\n"
        self.schema = output_schema()
        # picture_check.v2 on (features/pt-storyboard-continuity.clan): the frame before, the staging, the storyboard kind.
        self.continuity = _version(prompt_version) >= 2

    @property
    def model(self) -> str:
        if self._model:
            return self._model()
        port_model = getattr(self.port, "model", None)
        return port_model if isinstance(port_model, str) else "unknown"

    def payload(self, req: dict, fetch) -> tuple[dict, list[dict]]:
        """What Claude reads for one check, and the pictures attached (the picture first, then the refs'). The refs
        carry their cards when the relay attached them (cards.Cards.attach)."""
        import pictures
        from cards import downscale

        chk = _check_input(req)
        if self.continuity and chk.get("kind") == "storyboard":
            return self._storyboard_payload(req, chk, fetch)
        images: list[dict] = []
        before_url = (chk.get("before") or {}).get("url") if self.continuity else None
        data, before = pictures.fetch_many(fetch, [(chk.get("picture") or {}).get("url"), before_url], FETCH_S)
        if data is not None:
            try:
                media_type, b64 = downscale(data, PICTURE_PX)
                images.append({"media_type": media_type, "data": b64})
            except Exception:
                log.info("picture check %s: the picture could not be read", req.get("jobId"))
        before_at = None
        if images and before is not None:
            try:
                media_type, b64 = downscale(before, BEFORE_PX)
                images.append({"media_type": media_type, "data": b64})
                before_at = len(images)
            except Exception:
                log.info("picture check %s: the frame before could not be read", req.get("jobId"))
        refs = (chk.get("refs") or [])[:REFS_MAX]
        at: dict[int, int] = {}   # a ref's place in refs -> its picture's place among the images
        if images:
            shown = [i for i, r in enumerate(refs) if (r.get("asset") or {}).get("url")][:REFS_SEEN]
            datas = pictures.fetch_many(fetch, [refs[i]["asset"]["url"] for i in shown], FETCH_S)
            for i, got in zip(shown, datas):
                if got is None:
                    continue
                try:
                    media_type, b64 = downscale(got, REF_PX)
                except Exception:
                    continue
                images.append({"media_type": media_type, "data": b64})
                at[i] = len(images)
        payload: dict = {"kind": chk.get("kind"), "picture": 1 if images else None,
                         "expect": str(chk.get("expect") or "")[:EXPECT_MAX]}
        if self.continuity and chk.get("staging"):
            payload["staging"] = str(chk["staging"])[:STAGING_MAX]
        if before_at:
            payload["before"] = before_at
        payload.update(self._described(refs, at))
        prev = [p for p in ((chk.get("previous") or {}).get("problems") or []) if isinstance(p, str) and p.strip()]
        if prev:
            payload["previous"] = {"problems": prev[:PROBLEMS_MAX]}
        return payload, images

    @staticmethod
    def _described(refs: list[dict], at: dict[int, int]) -> dict:
        """The refs as Claude reads them: name, role, label, card, and the place of its picture when attached."""
        described = []
        for i, r in enumerate(refs):
            name = r.get("name") or r.get("label") or f"in_{i + 1}"
            item = {"name": name, "role": r.get("role") or "other"}
            if r.get("label") and r.get("label") != name:
                item["label"] = r["label"]
            if r.get("card"):
                item["card"] = r["card"]
            if i in at:
                item["picture"] = at[i]
            described.append(item)
        return {"refs": described} if described else {}

    def _storyboard_payload(self, req: dict, chk: dict, fetch) -> tuple[dict, list[dict]]:
        """A storyboard check (picture_check.v2): every frame in order at FRAME_PX, then up to STORYBOARD_REFS_SEEN
        reference pictures; `frames` with each one's n, its picture's place (null when it could not be read) and expect."""
        import pictures
        from cards import downscale

        frames = [f for f in chk.get("frames") or [] if isinstance(f, dict)][:FRAMES_MAX]
        refs = (chk.get("refs") or [])[:REFS_MAX]
        shown = [i for i, r in enumerate(refs) if (r.get("asset") or {}).get("url")][:STORYBOARD_REFS_SEEN]
        urls = [(f.get("picture") or {}).get("url") for f in frames] + [refs[i]["asset"]["url"] for i in shown]
        got = pictures.fetch_many(fetch, urls, FETCH_S)
        images: list[dict] = []
        listed = []
        for f, data in zip(frames, got[:len(frames)]):
            place = None
            if data is not None:
                try:
                    media_type, b64 = downscale(data, FRAME_PX)
                    images.append({"media_type": media_type, "data": b64})
                    place = len(images)
                except Exception:
                    log.info("storyboard check %s: frame %s could not be read", req.get("jobId"), f.get("n"))
            listed.append({"n": f.get("n"), "picture": place, "expect": str(f.get("expect") or "")[:FRAME_EXPECT_MAX]})
        at: dict[int, int] = {}
        if sum(1 for f in listed if f["picture"]) >= 2:
            for i, data in zip(shown, got[len(frames):]):
                if data is None:
                    continue
                try:
                    media_type, b64 = downscale(data, REF_PX)
                except Exception:
                    continue
                images.append({"media_type": media_type, "data": b64})
                at[i] = len(images)
        payload: dict = {"kind": "storyboard", "frames": listed}
        if chk.get("script"):
            payload["script"] = str(chk["script"])[:SCRIPT_MAX]
        payload.update(self._described(refs, at))
        return payload, images

    def check(self, req: dict, fetch=None, *, effort: str | None = None, room_s: float = ROOM_S) -> dict:
        """One call; the answer settled. The picture could not be read: unverifiable by none, no call. The call failed,
        timed out or did not parse: unverifiable by none, with what the call spent. `room_s`: what is left of the
        request's room when the check starts (the relay spent some on the refs' cards)."""
        from cutdowns import plan_port
        from director.model import Usage

        started = self.clock()
        payload, images = self.payload(req, fetch)
        storyboard = payload.get("kind") == "storyboard"
        readable = sum(1 for f in payload.get("frames") or [] if f.get("picture")) >= 2 if storyboard else payload["picture"] is not None
        if not readable:
            what = "fewer than two of the frames" if storyboard else "the picture"
            return {"check": unverifiable(), "rationale": f"No check ran: {what} could not be read.",
                    "_model": self.model, "_usage": None, "_latencyMs": round((self.clock() - started) * 1000)}
        model = self._model() if self._model else None
        usage = Usage()
        t0 = self.clock()
        port = plan_port(self.port, min(CHECK_S, room_s - (t0 - started)))
        spent = lambda: {"input_tokens": getattr(usage, "input_tokens", 0), "output_tokens": getattr(usage, "output_tokens", 0)}  # noqa: E731
        try:
            answer = port.call(PURPOSE, self.system, payload, output_schema("storyboard") if storyboard else self.schema, usage=usage,
                               attribution=req.get("jobId", PURPOSE), images=images, vision=True,
                               max_tokens=MAX_TOKENS, effort=effort or EFFORT, **({"model": model} if model else {}))
            if not isinstance(answer, dict):
                raise _NotAnObject("the answer is not an object")
        except Exception as e:
            log.warning("picture check %s: Dex could not check it (%s); unverifiable", req.get("jobId"), type(e).__name__)
            # Claude answered, badly: not unavailable, so no why. The call itself failed: why, in its own words.
            why = None if isinstance(e, _NotAnObject) else (str(e) or type(e).__name__)
            return {"check": unverifiable(why=why), "rationale": f"No check ran: Dex could not check this picture ({type(e).__name__}).",
                    "_model": model or self.model, "_usage": spent(), "_latencyMs": round((self.clock() - t0) * 1000)}
        out, said = settle_storyboard(answer, [f["n"] for f in payload["frames"] if f.get("picture")]) if storyboard \
            else settle(answer)
        rationale = " ".join([*said, _cut(answer.get("rationale") or "", ANSWER_MAX)]).strip()
        return {"check": out, "rationale": rationale[:2000], "_model": model or self.model, "_usage": spent(),
                "_latencyMs": round((self.clock() - t0) * 1000)}


def make(director, continuity: bool = False) -> NoChecker | PictureChecker:
    """The checker on the director's model port with the director's per-click model (as editplan.make does), or no
    checker when the relay has no model. `continuity`: config flags.storyboardContinuity, picture_check.v2."""
    version = CONTINUITY_PROMPT_VERSION if continuity else PROMPT_VERSION
    inner = getattr(director, "director", director)   # ClaudeDirector wraps the harness lane's Director
    port = getattr(inner, "port", None)
    if port is None:
        return NoChecker(prompt_version=version)
    return PictureChecker(port, prompt_version=version, model=lambda: inner.per_click_model)
