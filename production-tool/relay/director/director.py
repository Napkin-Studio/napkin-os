"""The director: one job input plus the routed provider's capability sheet in, strict JSON out.

The output is director.schema.json (contract 3): one providerJob for an image or video op,
planned shots for shot_list, or instead a question for a person, plus rationale and confidence. The model port (model.py) enforces the
schema with one retry and then fails loudly; this module adds what a schema cannot say: the job
must pass the routed sheet (base.check_capabilities), name only refs it was given, and write
only @tags the adapter can rewrite.
"""

from __future__ import annotations

import copy
import json
import math
import re
import time
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Optional

from jsonschema import Draft202012Validator, FormatChecker
from referencing import Registry, Resource

from providers import CapabilityMissing, ProviderJob, check_capabilities
from providers.types import CONTRACTS, effective_sheet, prompt_max, utf16_units
from providers.tags import TAG as TAG_IN_TEXT, UnknownTag, rewrite_tags, unsent_in_words

import brief as briefs
import job_context
import model_cards
import shotfit
from . import record
from .base import fit_duration, prompt_number, require_prompt, view_angle, view_subject
from .model import AnthropicWire, ModelPort, Usage

BASE = "https://napkin.ie/production-tool/contracts/"
PURPOSE = "director"
TAG = re.compile(r"^[a-z][a-z0-9_]{2,15}$")
SHA = re.compile(r"sha256:[0-9a-f]{64}")
VIDEO_OPS = ("clip", "clip_edit", "clip_patch")

# What the provider's endpoint accepts that a schema or sheet cannot say (provider docs, checked 2026-10-06).
# Runway's image ratios are pixel pairs, a different list per model (openapi: text_to_image).
FLASH_RATIOS = frozenset("""
512:512 416:624 624:416 432:592 592:432 448:576 576:448 384:672 672:384 768:336 256:1024 1024:256
176:1408 1408:176 1024:1024 832:1248 1248:832 864:1184 1184:864 896:1152 1152:896 768:1344 1344:768
1536:672 512:2048 2048:512 352:2816 2816:352 2048:2048 1696:2528 2528:1696 1792:2400 2400:1792
1856:2304 2304:1856 1536:2752 2752:1536 3168:1344 1024:4096 4096:1024 704:5632 5632:704 4096:4096
3392:5056 5056:3392 3584:4800 4800:3584 3712:4608 4608:3712 3072:5504 5504:3072 6336:2688 2048:8192
8192:2048 1408:11264 11264:1408
""".split())
PRO_RATIOS = frozenset("""
1344:768 768:1344 1024:1024 1184:864 864:1184 1536:672 832:1248 1248:832 896:1152 1152:896 2048:2048
1696:2528 2528:1696 1792:2400 2400:1792 1856:2304 2304:1856 1536:2752 2752:1536 3168:1344 4096:4096
3392:5056 5056:3392 3584:4800 4800:3584 3712:4608 4608:3712 3072:5504 5504:3072 6336:2688
""".split())
RUNWAY_CLIP_RATIOS = frozenset(("1280:720", "720:1280", "1080:1920", "1920:1080"))
# Endpoints that take no usable ratio: the output keeps the input's shape (or the endpoint has no such field).
NO_RATIO = {("runway", "clip_edit"), ("runway", "clip_patch")}
# Models that keep the edited image's own size and take no ratio with a mask or preciseEdit
# (ideogram_4_5 on region_edit; providers.md fact 3, features/image-editor.clan).
NO_RATIO_MODELS = {"ideogram_4_5"}
# Longest prompt per provider and op kind; a longer one is a 400 from the provider.
KEYFRAME_MAX_S = 30  # Runway aleph2 keyframe seconds run 0 to 30
# director.v5 on (features/director-v5.clan): what the director may add beyond the participant's words,
# per op. The prompt states these; the code refuses past 1.5 times (the relay then makes the job as written).
TAKE_LINE_BUDGET = 120
ADD_BUDGET = {"generate": 250, "view": 200, "frame": 500, "region_edit": 250, "clip": 300, "clip_edit": 250, "clip_patch": 250}
# How long Dex may take (features/claude-layer.clan): every POST /jobs runs in one 60 s Lambda (napkin-web waits 65 s), so
# a request has ROOM_S for Dex and the provider submit after it. Each call gets min(CALL_MAX_S, what is left of the room
# less SUBMIT_RESERVE_S), in one try (no SDK retry: two long tries would outrun the Lambda). With under MIN_CALL_S left,
# Dex is skipped and the words go as they are (OUT_OF_TIME). A plan has no submit after it and gets up to 45 s.
ROOM_S = 52.0
SUBMIT_RESERVE_S = 6.0
MIN_CALL_S = 12.0
CALL_MAX_S = 40.0
LONG_CALL_MAX_S = {"shot_list": 45.0}
OUT_OF_TIME = "Dex ran out of time, so your words went as they are."
# The capability sheet Dex reads is cut to the op (R2-3: every job sent the whole 32 KB sheet, ~9k tokens): its own op
# entry, the models that op can run on, and the sheet's small facts; never the sources, prices' notes or other ops.
SHEET_DROP = ("sources", "concurrency", "checked", "usdPerCredit")
# A Change this frame runs as one of these (frameEdit.runAs): Dex reads their entries too.
RELATED_OPS = {"frame_edit": ("frame", "region_edit")}
MODEL_DROP = ("pricing",)
# Scenes painted real trademarks (R2-13: Fanta, Red Bull, Le Monde): a generate or a frame says none may appear but those asked
# for. The relay's own words, outside Dex's budget; said once.
NO_OTHER_BRANDS = "No other brands, logos or readable trademarks."
BRAND_FREE_OPS = ("generate", "frame")
# UAT round 5 (S3-6): a frame of "a bakery at dawn" said "No brands, logos or readable trademarks" and still painted a
# real chain's name on the shop sign. A shop's sign is where a model reaches for a real name, so a generate or a frame
# also says this, once, outside Dex's budget.
NO_REAL_SIGNS = "Shop signs and storefronts show no real business's name."
_SIGNS_SAID = re.compile(r"\bno real business", re.I)
_BRANDS_SAID = re.compile(r"\bno (?:other |real |visible )?(?:brands?|logos?|trademarks?)\b", re.I)
# A storyboard frame copied the one before and doubled its people (R2-4): @previous is for continuity only.
PREVIOUS_IS_NOT_A_COPY = ("@previous is the moment before, for continuity only: draw this shot's own new moment and "
                          "framing, not a copy of it, and show each person once.")
# UAT round 5 (R5-F3): the kettle insert, a shot with no one in it, came back with Maya beside the kettle. The web says so
# in the shot's direction (web jobs/cast.ts NO_ONE_LINE); the relay says it in the frame's prompt, in its own words.
NO_ONE_SEEN = "Cast: no one is seen in this shot"
# UAT acceptance A51 (Sunday Drop, frame 1): a shot with no one in it came back with a figure seen from behind. The brief's
# no-faces line went FIRST ("People may appear … seen only from behind, in silhouette") and this one sat mid-prompt; an image
# model weighs what it reads first. A shot that shows no one says so first, in full, and never gets the no-faces line: with no
# one in it there is no face to hide (honour the shot).
NO_PEOPLE = "No people in this shot: no person, figure, silhouette, hand or body anywhere in the frame."
# The brief says "no real faces" (UAT 2026-11-24: the tram frames showed real, clear faces): that means unrecognisable only
# (owner 2026-11-23), so people may appear but no one identifiable, even when the shot's text shows people.
# UAT 2026-11-23 (Tidewell): the old line ("no clear face of any real person") was in frame 5's prompt and the picture still
# showed laughing faces; an image model does not read a generated face as a "real person". So the line is a composition:
# nobody shows a face, and nobody looks at the camera.
UNRECOGNISABLE = ("People may appear, but no one is recognisable: seen only from behind, in silhouette, at a distance or "
                  "cropped to hands and shoulders; no face is visible, sharp or in close-up, and no one looks at the camera.")
_UNRECOGNISABLE_SAID = re.compile(r"\bunrecogni[sz]able\b|\bno one (?:is )?recogni[sz]able\b|\bnot recogni[sz]able\b", re.I)
FACES_OPS = ("frame", "clip")
# UAT round 4: frame 2 nearly copied frame 1's framing. A frame says its shot's own size and angle from the shot list,
# when Dex's prompt has not said them.
SHOT_FRAMING = "Frame it as a {size} shot{angle}, as the shot list says."
# UAT round 4 S3-8: a sketch sent as a layout only, with no words, came back flat clip art with the sun a yellow
# pentagon (Dex wrote the card's "pentagon"). A layout with no words is a photograph of real things.
LAYOUT_ONLY_PHOTO = ("A finished photograph, not a drawing or clip art: each shape in the layout is the real thing "
                     "it stands for (a round shape in the sky is the sun), never a geometric shape.")
# UAT 2026-12-21 R55: a Set view is a placeholder blocking render (grey capsules for people, flat low-poly tents), and its
# look leaked into the frames ("in the low-poly outdoor fair layout"). A frame or a picture from a layout says, in the
# relay's own words, that the layout gives where things sit and nothing of how anything looks.
LAYOUT_PLACEHOLDER = ("{tags} {is_are} only a placeholder layout (a blocking render or sketch): take where things sit, the "
                      "camera and the scale from {it_them}, and ignore {its_their} materials, surfaces, colours, light and "
                      "stand-in figures. The look comes from the other pictures, the brief and the palette: a real place, photographed.")
_PLACEHOLDER_SAID = re.compile(r"only a placeholder layout", re.I)
LAYOUT_OPS = ("frame", "generate")
# Storyboard continuity (features/pt-storyboard-continuity.clan, director.v22): UAT 2026-12-15 copied @anchor
# whole, its camera and its empty room included. Under v22 @anchor gives the light and colour only; the relay says so when
# Dex has not.
ANCHOR_LIGHT_ONLY = "@anchor gives the light and colour only: not its place, its framing or its people."
_ANCHOR_SAID = re.compile(r"@anchor\b[^.]*\b(?:light|colou?r)s?\b[^.]*\bonly\b|\bonly\b[^.]*\b(?:light|colou?r)s?\b[^.]*@anchor\b", re.I)
# The first prompt that reads storyboard continuity (the shot list's staging, the frame before as Claude's to send,
# @anchor for light and colour only, redraws offered the storyboard's frames).
CONTINUITY_PROMPT = 22
PREVIOUS_WHY = "the frame before; this shot follows on from it"
RELAY_LINES = (NO_OTHER_BRANDS, NO_REAL_SIGNS, PREVIOUS_IS_NOT_A_COPY, ANCHOR_LIGHT_ONLY)
# A palette is accents (UAT round 3 R3-2: "Use only these colours" made every photo a flat 3-colour poster): unless the
# palette says Strict, the relay rewrites an "only these colours" Dex still writes into accents, whatever prompt version.
_ONLY_COLOURS = re.compile(r"\b(?:use |using |in |with )?only (?:these|the(?: brand(?:'s)?)?|its|our) (?:brand )?(?:colou?rs|palette)\b", re.I)
_KEEP_TO_PALETTE = re.compile(r"\b(?:keep(?:ing)? to|stick(?:ing)? to|stay(?:ing)? within|limit(?:ed)? to) the (?:brand(?:'s)? )?palette\b", re.I)
PALETTE_ROLE_LINE = "brand palette: keep to these colours"
PALETTE_ROLE_LINE_V17 = "brand palette: its colours as accents where the scene has room, never the only colours"
PALETTE_OPS = ("generate", "frame", "region_edit", "frame_edit", "clip", "clip_edit", "clip_patch")
# What Dex reads is its op's (round 3, R2-3: a words-only generate was 15.1k input tokens, the whole 18 KB director
# schema among them): the schema without other ops' fields, and the prompt without the sections its input cannot use.
IMAGE_OPS = ("generate", "frame", "view", "region_edit")
VIDEO_ONLY_FIELDS = ("firstFrame", "lastFrame", "keyframe", "keyframes", "video", "durationS", "audio", "strength")
# The shared sections a job without that input never needs.
SECTION_NEEDS = {"## Context: brand rules and documents": "context", "## The brief": "brief"}
# How hard Dex thinks, and how much it may write, per op (features/claude-layer.clan: Opus 5.5 at effort medium for every
# step, owner 2026-12-06; config director.efforts lowers a step with no deploy). Opus's thinking counts against max_tokens,
# so the caps leave it room: a truncated answer would fall to the passthrough.
EFFORT_DEFAULT = "medium"
MAX_TOKENS = {"generate": 6000, "view": 3000, "frame": 8000, "region_edit": 6000, "frame_edit": 8000, "clip": 8000,
              "clip_edit": 6000, "clip_patch": 6000, "shot_list": 20000}
MAX_TOKENS_DEFAULT = 8000
# The ops whose request carries the pictures it is about (features/claude-layer.clan): a frame_edit's frame, a clip_patch's
# moment, a region_edit's picture with the area tinted, a clip's first (and last) frame, a frame's @anchor and @previous.
IMAGE_SEEN_OPS = ("frame_edit", "clip_patch", "region_edit", "clip", "frame")
_PREVIOUS_SAID = re.compile(r"not a copy of @previous|@previous is the moment before", re.I)
# A prompt file split by "<!-- ops: a b -->" markers: the part before the first is for every op.
SECTION = re.compile(r"^<!-- ops: ([a-z_ ]+) -->\s*$", re.M)
# Where a prompt's role lines go: one line per ref role, written from common.schema.json's
# refRoleTable at load, so the prompt and the role picker never differ (contract 3).
ROLE_LINES = "<!-- role-lines -->"
# Where director.v7's camera values and their words go, from common.schema.json's cameraWords
# (features/frame-change-edit.clan): the chips, the prompt and the passthrough's lexicon read one table.
CAMERA_WORDS = "<!-- camera-words -->"
# The shortest verbatim run of the shot's own text that counts as given, not added (_given_words).
QUOTE_MIN = 20
# Change this frame (features/frame-change-edit.clan): the readings, the ops it runs as, and the
# camera leaves that only move the camera (no new still).
READINGS = ("camera", "local", "both")
MOVE_LEAVES = {"movement", "movement_speed"}
# Words that name the continuity frames a frame_edit never has (the old framing would come back).
CONTINUITY_WORDS = re.compile(r"@(?:anchor|previous)\b|\b(?:anchor|previous) (?:frame|shot|picture|image)\b", re.I)
# An edit's closing line, which a redraw never says: it brings the old people back (features/frame-edit-or-redraw.clan).
EVERYTHING_STAYS = re.compile(r"everything else(?: in @[a-z0-9_]+)? stays(?: exactly)? as it is", re.I)
# A redraw's prompt places its people in the shot's framing (features/frame-edit-or-redraw.clan, 2026-11-17: shot 4,
# an insert, redrawn as "an Indian seller and Nigerian buyers" kept the old seller and put the new one on the buyers' side).
# A shot with no people places its main objects instead, in the same words or by what they rest on (owner
# 2026-11-18: an insert of a lamp was refused for want of a person to place; director.v14).
PLACE_WORDS = re.compile(
    r"\b(?:behind|in front of|beside|next to|between|opposite|facing|where\b[^.]{0,40}\b(?:stands?|stood|sits?|sat|is|was|were)"
    r"|(?:on top of|underneath|under|beneath|against|leaning on|across) the"
    r"|(?:on|to|at) the (?:left|right|far left|far right|centre|center|middle|back|front)"
    r"|(?:left|right) of|in the (?:centre|center|middle|foreground|background|front|back)"
    r"|foreground|background|frame (?:left|right))", re.I)
# The cast frame's tag (input.castFrame): a neighbouring shot's redrawn frame, for who the people are.
CAST_TAG = re.compile(r"@cast\b", re.I)
# A recast ask's options (frame_edit and the Image editor's region_edit on a shot's frame).
RECAST_VALUES = ("redraw", "edit")
# Words that take one thing from a picture: "like @x", "@x's", "the dress of @x", "from @x", "as in @x". A possessive
# that says where something is by the person ("at @maeve_front's feet", "by @tom's side") takes nothing from them: the
# Producer's live test (2026-12-11) had Maeve sent as an object for "the dog at @maeve_front's feet".
_BY_THE_PERSON = r"(?:feet|foot|side|sides|shoulders?|lap|knees?|heels?|arms|elbows?|left|right)\b"
DONOR = re.compile(r"(?:\blike|\bfrom|\bas in|\bof)\s+@([a-z][a-z0-9_]{2,15})\b|@([a-z][a-z0-9_]{2,15})'s\b(?!\s+" + _BY_THE_PERSON + ")")



_VIEW_WORDS = {0: "front", 45: "three-quarter", 90: "side", 180: "back", 270: "side", 315: "three-quarter"}


def _drop_unusable(job: dict, op: str, sheet: dict) -> None:
    """Remove a camera angle the routed provider cannot take, instead of failing the job.

    The prompt tells the model not to send them, but it sometimes does (2026-10-07: Haiku sent a
    camera `angle` for a Runway view, which has no angle control, and the whole job failed).
    Dropping it is safe: a view is said in words instead. Other stray fields still fail, by design."""
    spec = sheet["ops"].get(op, {})
    if op == "clip" and "durationS" in job:
        job["durationS"] = fit_duration(job["durationS"], spec)
    if "angle" in job and not sheet.get("angles"):
        angle = job.pop("angle")
        if op == "view":
            word = _VIEW_WORDS.get(int(round(angle.get("horizontal", 0))) % 360)
            if word and word.split("-")[0] not in job["prompt"].lower():
                job["prompt"] = f"{job['prompt'].rstrip()} Show the {word} view."


def _clip_edit_source(job: dict, op: str, payload: dict) -> None:
    """A clip edit always carries the clip it changes, first, as `current`: the adapter finds it
    there (Runway by its video type). The model sometimes leaves it out (a recorded reply with
    refs []), and every such job failed (pathway matrix, 2026-10-08)."""
    video = payload.get("video")
    if op not in ("clip_edit", "clip_patch") or not video:
        return
    refs = [r for r in job.get("refs") or [] if r.get("sha256") != video["sha256"]]
    job["refs"] = [{"sha256": video["sha256"], "name": "current", "role": "current"}, *refs]


def _say_in_words(job: dict, refs: list, character: str) -> None:
    for ref in refs:
        words = character or ref["name"].split("_")[0] if ref["role"] == "character" else ref["name"].replace("_", " ")
        job["prompt"] = re.sub(rf"@{re.escape(ref['name'])}\b", words, job["prompt"])


def _clip_frame_only(job: dict, op: str, sheet: dict) -> None:
    """Called after the artifact checks, so a ref that is not in the input still fails.

    Which pictures a clip carries is the model's (features/runway-video-models.clan): with no frame, its
    refs where the sheet says video.refsWithoutFrame (Hailuo 3, Omni Flash 1.1, WAN 3, Seedance), with a
    frame where it says firstFrameWithRefs (Kling O3), each up to refs.max; elsewhere they are said in words."""
    words_only = op == "clip" and not job.get("firstFrame") and bool((sheet["ops"].get(op) or {}).get("textEndpoint"))
    if op == "clip" and job.get("refs") and _refs_go(op, job, sheet):
        limit = sheet["refs"]["max"]
        if len(job["refs"]) > limit:  # the first ones go (the shot's own, front first); the rest in words
            _say_in_words(job, job["refs"][limit:], "")
            job["refs"] = job["refs"][:limit]
        return
    if words_only and job.get("refs"):
        # A clip straight from the script (no frame, ui-behaviour 3.5) on a model whose text endpoint
        # takes no pictures (Veo, Kling): a location or object ref goes, its name said in words. A
        # character cannot survive this way (it comes out a generic person, not the mascot: the owner's
        # @on ad, 2026-11): refuse rather than bake it into words, so a storyboard frame is made first
        # (the web does this in the Make room; this is the relay's defence in depth).
        if any(ref["role"] == "character" for ref in job["refs"]):
            model = job.get("model") or (sheet["ops"].get("clip") or {}).get("model") or "this model"
            raise DirectorError(f"a clip with a character and no first frame cannot carry the character "
                                f"on {model}; make a storyboard frame first")
        for ref in job["refs"]:
            words = ref["name"].replace("_", " ")
            job["prompt"] = re.sub(rf"@{re.escape(ref['name'])}\b", words, job["prompt"])
        job["refs"] = []
        return
    if op == "clip" and job.get("firstFrame") and job.get("refs") and not sheet["video"]["firstFrameWithRefs"]:
        # 2026-10-07: every Runway clip failed ("cannot take a first frame together with refs").
        # The first frame is the storyboard frame, which already shows the character: keep it,
        # drop the refs, and say their names in words so the prompt names no missing ref.
        for ref in job["refs"]:
            words = "the character" if ref["role"] == "character" else ref["name"].replace("_", " ")
            job["prompt"] = re.sub(rf"@{re.escape(ref['name'])}\b", words, job["prompt"])
        job["refs"] = []


# The ops whose refs are a shot's (owner 2026-10-15, features/canvas-nodes.clan): every input ref is required (the words
# name it, or it is linked into the shot); candidates nobody asked for come in input.offered (features/pt-claude-picks.clan).
SHOT_OPS = ("frame", "clip")


def _refs_go(op: str, job: dict, sheet: dict) -> bool:
    """Whether this job can carry refs at all: a clip with a first frame only where the model takes
    both (video.firstFrameWithRefs: Kling O3), one from words alone only where its text endpoint takes
    references (video.refsWithoutFrame: Hailuo 3, Omni Flash 1.1, WAN 3, Seedance)."""
    if op != "clip":
        return True
    if job.get("firstFrame"):
        return bool(sheet["video"]["firstFrameWithRefs"])
    return bool(sheet["video"].get("refsWithoutFrame")) or not (sheet["ops"].get(op) or {}).get("textEndpoint")


def _hold_refs(op: str, job: dict, payload: dict, output: dict, sheet: dict, continuity: bool = False) -> None:
    """The references a shot sends are the ones asked for (owner 2026-10-15: "instead of just using
    '@samurai' [it] used different references for the frames, unless it offers a definite advantage"), plus the
    candidates Dex picks (features/pt-claude-picks.clan).

    - A frame or clip that can carry refs sends every input ref (all required): an answer that leaves one out, or
      swaps it for another picture, is refused, and the relay then makes the job as written (the passthrough sends
      the required refs and the fixed rule's view).
    - A candidate from input.offered goes only with a reason in `added`; one sent without is taken out (its @tag is
      then said in words, below), and `added` keeps only the candidates the job sends.
    - The additions are held to the room the routed model has left (picks.room), in the order `added` lists them:
      the last ones past it are taken out too.
    - With `continuity` (director.v22, features/pt-storyboard-continuity.clan): @anchor and @previous are counted against
      the room only when the job sends them, and the frame before, when sent, is listed in `added` as `previous` with why
      (Dex's, else the relay's own).
    """
    import picks
    refs_in = payload.get("refs") or []
    offered = {r["asset"]["sha256"] for r in payload.get("offered") or []}
    if op in SHOT_OPS and _refs_go(op, job, sheet):
        sent = {r["sha256"] for r in job.get("refs") or []}
        missing = [r for r in refs_in if r["asset"]["sha256"] not in sent]
        if missing:
            r = missing[0]
            raise DirectorError(f"left out @{r.get('tag') or r.get('name') or r['id']}, which the shot asks for")
    listed = [a for a in output.get("added") or [] if (a.get("why") or "").strip()]
    why = {a["name"]: a["why"].strip() for a in listed}
    job["refs"] = [r for r in job.get("refs") or [] if r["sha256"] not in offered or r["name"] in why]
    space = picks.room(op, payload, effective_sheet(sheet, op, job.get("model")), continuity=continuity,
                       sends={r["sha256"] for r in job.get("refs") or []})
    job["refs"], _ = picks.hold_room(job["refs"], [a["name"] for a in listed], offered, space)
    sent_names = {r["name"] for r in job["refs"] if r["sha256"] in offered}
    added = [{"name": a["name"], "why": why[a["name"]][:120]} for a in listed if a["name"] in sent_names]
    previous = (payload.get("previousFrame") or {}).get("sha256")
    if continuity and previous and any(r.get("name") == "previous" and r["sha256"] == previous for r in job["refs"]):
        added.insert(0, {"name": "previous", "why": (why.get("previous") or PREVIOUS_WHY)[:120]})
    if added:
        output["added"] = list({a["name"]: a for a in added}.values())
    else:
        output.pop("added", None)


def call_seconds(op: str, room_s: float | None) -> float:
    """Dex's seconds for this call: CALL_MAX_S (45 for a plan), or what is left of this request's room less the submit's
    reserve when that is less. `room_s` None: no deadline known (the local server, the tests)."""
    cap = LONG_CALL_MAX_S.get(op, CALL_MAX_S)
    return cap if room_s is None else min(cap, room_s - SUBMIT_RESERVE_S)


class OutOfTime(Exception):
    """Too little of the request's room is left for Dex: the words go as they are (OUT_OF_TIME)."""


def model_guide(op: str, sheet: dict, auto: list | None = None) -> dict:
    """The cards of the models this job may run on (features/claude-layer.clan): the routed model (and a related op's,
    for a Change this frame), and on Auto each candidate. A model with no card is left out."""
    want: list[str] = []
    for o in (op, *RELATED_OPS.get(op, ())):
        spec = (sheet.get("ops") or {}).get(o) or {}
        want += [m for m in (spec.get("model"), spec.get("regionModel")) if m]
    want += [a["model"] for a in auto or []]
    return {m: c for m in dict.fromkeys(want) if (c := model_cards.card_for_op(op, m))}


def sheet_for(op: str, sheet: dict, payload: dict, auto: list | None = None) -> dict:
    """The capability sheet as Dex reads it for one op (R2-3): the op's own entry and the models it can run on (its
    model, region model, alternates and the one picked), without prices' notes, and the cards of the models it may run on
    (modelGuide, features/claude-layer.clan); the checks still use the whole sheet."""
    ops = {o: (sheet.get("ops") or {}).get(o) for o in (op, *RELATED_OPS.get(op, ()))}
    ops = {o: spec for o, spec in ops.items() if spec}
    want = {payload.get("model")}
    for spec in ops.values():
        want |= {spec.get("model"), spec.get("regionModel"), *(a.get("model") for a in spec.get("alternates") or [])}
    models = {m: {k: v for k, v in body.items() if k not in MODEL_DROP}
              for m, body in (sheet.get("models") or {}).items() if m in want}
    out = {k: v for k, v in sheet.items() if k not in SHEET_DROP and k not in ("ops", "models")}
    out["ops"] = ops
    if models:
        out["models"] = models
    guide = model_guide(op, sheet, auto)
    if guide:
        out["modelGuide"] = guide
    return out


# A frame's closing sentence ("Full-bleed cinematic image; no text…", or the on-screen words' "no other text…") stays last.
_CLOSING = re.compile(r"(?:^|(?<=[.!?]) )((?:Full-bleed cinematic image|[^.]*\bno other text\b)[^.]*\.)\s*$")


def _add_line(job: dict, line: str, sheet: dict) -> None:
    """One of the relay's own lines into the prompt, before a frame's closing sentence, when the prompt has room."""
    prompt = (job.get("prompt") or "").rstrip()
    m = _CLOSING.search(prompt)
    said = f"{prompt[:m.start(1)].rstrip()} {line} {m.group(1)}" if m else f"{prompt} {line}"
    said = said.strip()
    limit = prompt_max(sheet, job.get("model") or "")
    if limit is None or utf16_units(said) <= limit:
        job["prompt"] = said


def _add_first(job: dict, line: str, sheet: dict) -> None:
    """One of the relay's own lines as the prompt's FIRST sentence, when the prompt has room (else where _add_line puts it).
    UAT round 3 (Harrowgate): the no-faces line sat mid-prompt, after the shot's own words, and the picture still showed two
    men smiling in profile; an image model weighs what it reads first."""
    prompt = (job.get("prompt") or "").strip()
    said = f"{line} {prompt}".strip()
    limit = prompt_max(sheet, job.get("model") or "")
    if limit is None or utf16_units(said) <= limit:
        job["prompt"] = said
    else:
        _add_line(job, line, sheet)


# Words that draw a face: a smile, a laugh, a look toward the camera. Under a no-faces rule the shot's text drops them
# (the director is told to as well, director.v18); what is left is the moment, as hands, backs and distance.
_EXPRESSION = re.compile(
    r"[,;]?\s*\b(?:smil(?:e|es|ed|ing)|laugh(?:s|ed|ing)?|grin(?:s|ned|ning)?|beam(?:s|ed|ing)|"
    r"(?:looks?|looking|stares?|staring|gazes?|gazing|turns?|turning)\s+(?:directly\s+)?(?:at|to|toward|towards)\s+(?:the\s+)?"
    r"(?:camera|lens|us|viewer))\b(?:\s+(?:broadly|warmly|widely|happily))?", re.I)


def _drop_expressions(job: dict) -> None:
    prompt = job.get("prompt") or ""
    # The relay's own line says "no one looks at the camera": it stays as it is.
    head, line, tail = prompt.partition(UNRECOGNISABLE)
    said = f"{_tidy(_EXPRESSION.sub('', head))}{line}{_tidy(_EXPRESSION.sub('', tail))}" if line else _tidy(_EXPRESSION.sub("", prompt))
    if said.strip() != prompt.strip():
        job["prompt"] = said.strip()


def _tidy(text: str) -> str:
    text = re.sub(r"\s+([,.;!?])", r"\1", text)
    return re.sub(r"[ \t]{2,}", " ", text)


def _no_other_brands(job: dict, op: str, sheet: dict) -> None:
    """A generate or a frame paints no brand the job did not ask for (R2-13). Not an edit of a picture (a frame_edit,
    a region_edit), which keeps what it has."""
    if op in BRAND_FREE_OPS and not _BRANDS_SAID.search(job.get("prompt") or ""):
        _add_line(job, NO_OTHER_BRANDS, sheet)
    if op in BRAND_FREE_OPS and not _SIGNS_SAID.search(job.get("prompt") or ""):
        _add_line(job, NO_REAL_SIGNS, sheet)


def _previous_is_not_a_copy(job: dict, op: str, sheet: dict, continuity: bool = False) -> None:
    """A frame sent with the shot before (@previous) draws its own moment, never that picture again (R2-4); under
    director.v22 a redraw that sends it too."""
    if (op == "frame" or (continuity and op == "frame_edit")) and any(r.get("name") == "previous" for r in job.get("refs") or []) \
            and not _PREVIOUS_SAID.search(job.get("prompt") or ""):
        _add_line(job, PREVIOUS_IS_NOT_A_COPY, sheet)


def _anchor_light_only(job: dict, op: str, sheet: dict, continuity: bool) -> None:
    """Under director.v22 a frame or a redraw that sends @anchor takes its light and colour only (UAT 2026-12-15: the
    anchor's camera and its empty room were copied), said once when Dex has not."""
    if continuity and op in ("frame", "frame_edit") and any(r.get("name") == "anchor" for r in job.get("refs") or []) \
            and not _ANCHOR_SAID.search(job.get("prompt") or ""):
        _add_line(job, ANCHOR_LIGHT_ONLY, sheet)


def shows_no_one(job: dict, op: str, payload: dict | None) -> bool:
    """A frame whose shot shows no one: its direction says so (web jobs/cast.ts NO_ONE_LINE, R5-F3) and no character
    picture goes with it."""
    shot = (payload or {}).get("shot")
    shot = shot if isinstance(shot, dict) else {}
    if op != "frame" or NO_ONE_SEEN not in (shot.get("direction") or ""):
        return False
    return not any(r.get("role") == "character" for r in job.get("refs") or [])


def _no_people(job: dict, op: str, payload: dict, sheet: dict) -> None:
    """A frame whose shot shows no one says it as the prompt's first sentence, whatever Dex wrote after (UAT acceptance
    A51: Dex's own "No people." mid-prompt did not hold)."""
    if shows_no_one(job, op, payload) and NO_PEOPLE not in (job.get("prompt") or ""):
        _add_first(job, NO_PEOPLE, sheet)


def _unrecognisable_people(job: dict, op: str, faces: bool, sheet: dict, payload: dict | None = None) -> None:
    """A frame or a clip of a project whose linked brief says no real faces says, as its own line, that people may
    appear but no one is recognisable, even when the shot's text shows people (the brief is read whole, not as cut
    to the op's budget, which drops a mandatory from a clip)."""
    if not (faces and op in FACES_OPS) or shows_no_one(job, op, payload):
        return
    _drop_expressions(job)
    if not _UNRECOGNISABLE_SAID.search(job.get("prompt") or ""):
        _add_first(job, UNRECOGNISABLE, sheet)


def say_unrecognisable(out: dict, op: str, brief: dict | None, sheet: dict | None, payload: dict | None = None) -> None:
    """The same lines on an answer that did not come from the director's own check (the passthrough: a one-video take, a
    director fault), which the Tidewell UAT clip never had: no one in a shot that shows no one (A51), else the no-faces
    line when the brief says no real faces. In place."""
    job = out.get("providerJob")
    if not (job and sheet):
        return
    _no_people(job, op, payload or {}, sheet)
    if op in FACES_OPS and briefs.no_real_faces(brief):
        _unrecognisable_people(job, op, True, sheet, payload)


def _shot_framing(job: dict, op: str, payload: dict, sheet: dict) -> None:
    """A storyboard frame is drawn at its own shot's size and angle (round 4: frame 2 copied frame 1's framing)."""
    cam = ((payload.get("shot") or {}).get("camera")) or {}
    if op != "frame" or not cam.get("size"):
        return
    try:
        words = camera_words()
    except Exception:  # never fails a job: the frame goes as Dex wrote it
        return
    size = (words.get("size") or {}).get(cam["size"]) or {}
    angle = (words.get("angle") or {}).get(cam.get("angle") or "") or {}
    prompt = (job.get("prompt") or "").lower()
    if not size.get("label") or any(w.lower() in prompt for w in size.get("words") or [size["label"]]):
        return
    at = f", at {angle['label']}" if angle.get("label") and not any(w.lower() in prompt for w in angle.get("words") or []) else ""
    _add_line(job, SHOT_FRAMING.format(size=size["label"], angle=at), sheet)


def _layout_is_a_photo(job: dict, op: str, payload: dict, sheet: dict) -> None:
    """A generate from a layout drawing with no words is a photograph of real things, not clip art (round 4, S3-8)."""
    if op != "generate" or (payload.get("text") or "").strip():
        return
    if not any(r.get("role") == "layout" and r.get("kind") == "drawing" for r in payload.get("refs") or []):
        return
    _add_line(job, LAYOUT_ONLY_PHOTO, sheet)


def _layout_is_a_placeholder(job: dict, op: str, payload: dict, sheet: dict) -> None:
    """A frame or a picture sent with a layout says that the layout is a placeholder: where things sit, never how they look
    (R55). The layout's tags are the provider job's names for the pictures the payload sends as layouts."""
    if op not in LAYOUT_OPS or _PLACEHOLDER_SAID.search(job.get("prompt") or ""):
        return
    layouts = {(r.get("asset") or {}).get("sha256") for r in payload.get("refs") or [] if r.get("role") == "layout"}
    layouts.discard(None)
    if not layouts:
        return
    names = []
    for r in job.get("refs") or []:
        if isinstance(r, dict) and r.get("sha256") in layouts and r.get("name") and r["name"] not in names:
            names.append(r["name"])
    if not names:
        return
    one = len(names) == 1
    tags = f"@{names[0]}" if one else ", ".join(f"@{n}" for n in names[:-1]) + f" and @{names[-1]}"
    _add_line(job, LAYOUT_PLACEHOLDER.format(tags=tags, is_are="is" if one else "are", it_them="it" if one else "them",
                                             its_their="its" if one else "their"), sheet)


def strict_palette(payload: dict) -> bool:
    """The job's palette is the only colours (its text says Strict:); otherwise it is accents."""
    return any(i.get("kind") == "palette" and str(i.get("text") or "").lstrip().lower().startswith("strict")
               for i in payload.get("context") or [])


def _palette_as_accents(job: dict, op: str, payload: dict) -> None:
    """A palette is the brand's accents, never the only colours, unless it says Strict (R3-2)."""
    if op not in PALETTE_OPS or strict_palette(payload) or not job.get("prompt"):
        return
    prompt = _ONLY_COLOURS.sub("with the brand colours as accents", job["prompt"])
    job["prompt"] = _KEEP_TO_PALETTE.sub("with touches of the brand palette as accents", prompt)


def schema_for(op: str, schema: dict, payload: Optional[dict] = None) -> dict:
    """The director schema as Dex reads it for one op (round 3, R2-3): only the fields its answer
    may hold (a plan's shots, a Change this frame's reading, a clip's video fields, the brief's flags when there is a
    brief). Every answer is still checked against the whole schema (_check)."""
    payload = payload or {}
    props = dict(schema.get("properties") or {})
    props.pop("left", None)  # the relay's own (features/pt-claude-picks.clan), never Dex's
    if op == "shot_list":
        for k in ("providerJob", "frameEdit", "added"):
            props.pop(k, None)
    else:
        props.pop("shots", None)
        props.pop("continuity", None)
        if op != "frame_edit":
            props.pop("frameEdit", None)
    if not payload.get("brief"):
        props.pop("briefFlags", None)
    if op in IMAGE_OPS and isinstance(props.get("providerJob"), dict):
        pj = dict(props["providerJob"])
        pj["properties"] = {k: v for k, v in (pj.get("properties") or {}).items() if k not in VIDEO_ONLY_FIELDS}
        if pj.get("required"):
            pj["required"] = [k for k in pj["required"] if k in pj["properties"]]
        props["providerJob"] = pj
    out = {k: v for k, v in schema.items() if k not in ("properties", "allOf", "required")}
    out["properties"] = props
    out["required"] = [k for k in schema.get("required") or [] if k in props]
    if op == "frame_edit":
        out["allOf"] = schema.get("allOf") or []
    else:
        work = "shots" if op == "shot_list" else "providerJob"
        out["allOf"] = [{"if": {"properties": {"question": {"type": "null"}}}, "then": {"required": [work]}}]
    return out


def without_descriptions(node):
    """A schema without its descriptions: from director.v17 the prompt says what each field is (R2-3: they were
    4.4 KB of every ask). Validation keeps the whole schema."""
    if isinstance(node, list):
        return [without_descriptions(x) for x in node]
    if not isinstance(node, dict):
        return node
    return {k: without_descriptions(v) for k, v in node.items() if not (k == "description" and isinstance(v, str))}


def drop_sections(common: str, payload: Optional[dict]) -> str:
    """The shared part of a prompt without the sections this job's input has nothing for (no context, no brief)."""
    if payload is None:
        return common
    parts = re.split(r"(?m)^(?=## )", common)
    keep = [p for p in parts if not any(p.startswith(h) and not payload.get(need) for h, need in SECTION_NEEDS.items())]
    return "".join(keep)


def provider_sizes(provider: str, op: str, model: Optional[str] = None) -> Optional[frozenset]:
    """The sizes the provider's endpoint takes for this op and model, or None where it takes any W:H
    (or none). The one place the tables are read: provider_ratio, the relay mock and the crop all go
    through it (runway-sheet-sync will point it at the capability sheet)."""
    if provider != "runway" or (provider, op) in NO_RATIO:
        return None
    if op == "clip":
        return clip_sizes(model)
    pro = model == "gemini_image3_pro" or (model is None and op == "region_edit")
    return PRO_RATIOS if pro else FLASH_RATIOS


@lru_cache(maxsize=None)
def clip_sizes(model: Optional[str]) -> frozenset:
    """A Runway clip model's sizes, from the catalogue (features/runway-video-models.clan): pixel pairs
    (Veo, Kling, Omni Flash, WAN, Seedance) or aspect ratios (Hailuo 3, whose size is a resolution).
    Veo's four for the op's own model or one the catalogue does not list."""
    from providers.types import load_sheet
    m = (load_sheet("runway").get("models") or {}).get(model or "") or {}
    sizes = frozenset(r["ratio"] for r in m.get("ratios") or [] if re.fullmatch(r"[0-9]+:[0-9]+", r["ratio"]))
    return sizes or RUNWAY_CLIP_RATIOS


def provider_ratio(provider: str, op: str, ratio: Optional[str], model: Optional[str] = None,
                   aspect: Optional[dict] = None) -> Optional[str]:
    """The job's shape in the provider's form: `aspect` ({w, h}, a format's exact shape or the
    picture's own) when given, else `ratio` ('9:16'). None where the endpoint takes none; Runway's
    nearest allowed pixel pair for the model (Gemini 3 Pro and 3.1 Flash take different sizes),
    matched by shape whatever the terms (1080:1920, 191:100); W:H as it is for the others."""
    if aspect and aspect.get("w") and aspect.get("h"):
        target = f"{int(aspect['w'])}:{int(aspect['h'])}"
    else:
        target = ratio
    if not target or (provider, op) in NO_RATIO or model in NO_RATIO_MODELS:
        return None
    allowed = provider_sizes(provider, op, model)
    if allowed is None:
        return target
    return target if target in allowed else _nearest_ratio(target, allowed)


def _nearest_ratio(ratio: str, allowed) -> Optional[str]:
    """The allowed 'W:H' of nearly the same shape as `ratio` ('9:16', '1080:1920', '191:100') and
    closest to 1 MP. Every result is an allowed size, so any shape snaps (frame-aspect: the old cap
    of terms 32 or less left a format's exact size unsnapped, and the job failed)."""
    try:
        w, h = (int(x) for x in ratio.split(":"))
    except ValueError:
        return None
    if not allowed or w <= 0 or h <= 0:
        return None
    target = math.log(w / h)

    def shape(r: str) -> float:
        a, b = (int(x) for x in r.split(":"))
        return abs(math.log(a / b) - target)

    def area(r: str) -> float:
        a, b = (int(x) for x in r.split(":"))
        return abs(math.log(a * b / 1_048_576))

    best = min(shape(r) for r in allowed)
    return min((r for r in allowed if shape(r) <= best + 0.04), key=lambda r: (area(r), r))


# "of anchor", "from the previous frame": the anchor and previous frames named without their @ (v5, 2026-10-09).
_BARE_ANCHOR = re.compile(r"\b(of|from|in|as|with|like|match|matches|keep) (?:the )?(anchor|previous)(?: frame)?\b(?!-)")
_CHARACTER_LINE = re.compile(r"The character is @([a-z][a-z0-9_]{2,15}), exactly as in that picture\.\s*")


def _tag_anchors(job: dict) -> None:
    """The anchor and previous frames, when sent, are named by their tags, so the model ties the words to them."""
    sent = {r["name"] for r in job.get("refs") or []} & {"anchor", "previous"}
    if sent:
        job["prompt"] = _BARE_ANCHOR.sub(lambda m: f"{m.group(1)} @{m.group(2)}" if m.group(2) in sent else m.group(0), job["prompt"])


def _one_character_line(job: dict) -> None:
    """One line names every picture of the character, not one line per picture."""
    names = _CHARACTER_LINE.findall(job["prompt"])
    if len(names) < 2:
        return
    tags = ", ".join(f"@{n}" for n in names[:-1]) + f" and @{names[-1]}"
    first = True

    def once(m):
        nonlocal first
        if not first:
            return ""
        first = False
        return f"The character is {tags}, exactly as in those pictures. "
    job["prompt"] = _CHARACTER_LINE.sub(once, job["prompt"]).strip()


_CHARACTER_LIST = re.compile(r"The character is ((?:@[a-z][a-z0-9_]{2,15})(?:(?:, | and |, and )@[a-z][a-z0-9_]{2,15})+), exactly as in those pictures\.")


def _views_are_one(job: dict, op: str, payload: dict) -> None:
    """Views of one character are ONE character (owner 2026-11-04: @bolt's four views, named as "The
    character is @bolt_front, @bolt_three_quart, @bolt_side and @bolt_back", came back as four robots on
    one workbench). Input refs are `key_variant`; character refs that share a key are said once, as one
    character seen from different sides. A view job makes one view of one picture and is left alone."""
    if op == "view":
        return
    key_of = {r["asset"]["sha256"]: (r.get("name") or "").rsplit("_", 1)[0]
              for r in payload.get("refs") or [] if "_" in (r.get("name") or "") and r.get("asset")}
    groups: dict[str, list[str]] = {}
    for r in job.get("refs") or []:
        key = key_of.get(r["sha256"])
        if key and r.get("role") == "character":
            groups.setdefault(key, []).append(r["name"])
    for tags in (t for t in groups.values() if len(t) > 1):
        said = ", ".join(f"@{n}" for n in tags[:-1]) + f" and @{tags[-1]}"
        line = f"{said} are views of one single character from different sides: show exactly one of it, never copies."
        m = _CHARACTER_LIST.search(job["prompt"])
        if m and set(re.findall(r"@([a-z0-9_]+)", m.group(1))) == set(tags):
            job["prompt"] = job["prompt"][:m.start()] + f"The character is the one in {said}, exactly as in those pictures; they are views of one single character from different sides, so show exactly one of it, never copies." + job["prompt"][m.end():]
        else:
            job["prompt"] = f"{job['prompt'].rstrip()} {line}"


def _donors_are_objects(job: dict, payload: dict) -> None:
    """A picture the words take one thing from ("like @x", "@x's shirt") is an object, never a second
    character (2026-10-09: 'like @handyman_front' merged two people). Only while another character stays."""
    donors = {a or b for a, b in DONOR.findall(payload.get("text") or "")}
    refs = job.get("refs") or []
    for r in refs:
        if r["name"] in donors and r["role"] == "character" and any(
                o is not r and o["role"] == "character" for o in refs):
            r["role"] = "object"


def _quoted_spans(prompt: str, source: str, covered: set[int]) -> None:
    """Mark in `covered` every prompt position inside a verbatim run of QUOTE_MIN or more characters
    of `source`."""
    if len(source) < QUOTE_MIN or len(prompt) < QUOTE_MIN:
        return
    grams = {source[i:i + QUOTE_MIN] for i in range(len(source) - QUOTE_MIN + 1)}
    for i in range(len(prompt) - QUOTE_MIN + 1):
        if prompt[i:i + QUOTE_MIN] in grams:
            covered.update(range(i, i + QUOTE_MIN))


def _given_words(prompt: str, payload: dict) -> int:
    """How much of `prompt` the person gave rather than the director (features/frame-change-edit.clan):
    their words, plus whatever repeats the shot's own action, direction or condensed direction verbatim
    in runs of QUOTE_MIN characters or more. An overlap, not added lengths: a paraphrase counts as the
    director's, and a passage quoted twice counts once. One measure for every op, and the eval's
    `length` score uses it too."""
    prompt = prompt or ""
    text = (payload.get("text") or "").strip()
    shot = payload.get("shot") if isinstance(payload.get("shot"), dict) else {}
    covered: set[int] = set()
    at = prompt.find(text) if text else -1
    if at >= 0:
        covered.update(range(at, at + len(text)))
    # A take's shots and timed lines (features/connected-video.clan) are given words like the one shot's.
    shots = [shot, *(s for s in payload.get("shots") or [] if isinstance(s, dict))]
    for s in shots:
        for field in ("action", "direction", "direction_condensed"):
            _quoted_spans(prompt, s.get(field) or "", covered)
    for cut in payload.get("cuts") or []:
        _quoted_spans(prompt, cut.get("text") or "", covered)
    return len(covered) + (len(text) if text and at < 0 else 0)


def _within_budget(job: dict, op: str, payload: dict) -> None:
    """What the director added beyond the participant's words stays near the op's budget."""
    budget = ADD_BUDGET.get(op)
    if budget is None:
        return
    if op == "clip" and payload.get("mode") in ("take", "take_refs"):
        # A take's timed lines are Dex's own words, one per shot: the anchor block's 300 and 120 a line
        # (features/frame-edit-or-redraw.clan; a 3-shot take on Omni Flash fell back at 556 added, 2026-11-17).
        budget += TAKE_LINE_BUDGET * len(payload.get("shots") or [])
    prompt = job.get("prompt") or ""
    for line in RELAY_LINES:  # the relay's own lines, said by Dex or added after: outside the budget (v16)
        prompt = prompt.replace(line, "")
    added = len(prompt) - _given_words(prompt, payload)
    if added > budget * 1.5:
        raise DirectorError(f"the director added {added} characters to the words; {op} allows about {budget}")


def _plain(text: str) -> str:
    return re.sub(r"\s+", " ", (text or "").lower()).strip()


def _starts_with(prompt: str, words: str) -> bool:
    """The prompt begins with the person's words (case, spacing and their closing stop aside)."""
    w = _plain(words).rstrip(".!?;, ")
    return not w or _plain(prompt).startswith(w)


def _common_const(name: str, contracts: Path = CONTRACTS):
    return json.loads((contracts / "common.schema.json").read_text())["$defs"][name]["const"]


def role_lines(contracts: Path = CONTRACTS) -> str:
    table = _common_const("refRoleTable", contracts)
    return "\n".join(f"- `{role}`: {row['prompt_line']}" for role, row in table.items())


def camera_words(contracts: Path = CONTRACTS) -> dict:
    """common.schema.json's cameraWords: {field: {value: {label, words}}} (features/frame-change-edit.clan)."""
    return _common_const("cameraWords", contracts)


def camera_lines(contracts: Path = CONTRACTS) -> str:
    """The camera values and the words that mean them, one line per field, for director.v7's prompt."""
    lines = []
    for field, values in camera_words(contracts).items():
        said = "; ".join(f"`{v}` ({', '.join(row['words'])})" for v, row in values.items() if v != "graphic")
        lines.append(f"  - `{field}`: {said}")
    lines.append("  - `lens_mm`: a focal length in mm (8 to 800); `macro`: true for a macro lens")
    return "\n".join(lines)


def load_prompt(path: Path, contracts: Path = CONTRACTS) -> str:
    """A prompt file with its role lines and camera words filled in."""
    return path.read_text().replace(ROLE_LINES, role_lines(contracts)).replace(CAMERA_WORDS, camera_lines(contracts))


# An @name in a script or shot: key_variant (refName) or a bare key (relay/names.py MENTION).
MENTION = re.compile(r"(?<![\w@])@([a-z][a-z0-9]{1,23}(?:_[a-z0-9][a-z0-9-]{0,31})?)")


# UAT acceptance A53: the brief's "COPPERELL wordmark, always top right" went into EVERY shot's action ("… line of nice
# things. COPPERELL wordmark top right."), so the frames and the clip painted the wordmark into the footage. A logo or wordmark
# placed on the picture, and the legal small print, belong to the end card (or a packshot the person asks for), never to a
# shot's own action or its picture: the relay takes those clauses out of every other shot, whatever the prompt version.
_OVERLAY = re.compile(
    r"\b(?:word ?mark|logo(?:type)?|brand mark)\b.*\b(?:top|bottom)[ -](?:right|left)\b"
    r"|\b(?:top|bottom)[ -](?:right|left)\b.*\b(?:word ?mark|logo(?:type)?|brand mark)\b"
    r"|\b(?:word ?mark|logo(?:type)?)\b.*\b(?:in the corner|fixed|overlaid|overlay|on screen)\b", re.I)
_LEGAL = re.compile(r"keep out of reach of children|read the label before use|\bsmall (?:print|line)\b|\blegal line\b", re.I)
_SENTENCE = re.compile(r"[^.!?]+[.!?]*")
_LOGO = re.compile(r"\b(?:word ?mark|logo(?:type)?|brand mark)\b", re.I)


def without_overlays(text: str) -> str:
    """`text` without the clauses that put a logo or wordmark on the picture or carry the legal small print (A53). A
    sentence that is only that goes whole; one with a shot's own words in it keeps them."""
    out = []
    for sentence in _SENTENCE.findall(text or ""):
        if not (_OVERLAY.search(sentence) or _LEGAL.search(sentence)):
            out.append(sentence.strip())
            continue
        end = sentence.rstrip()[-1:] if sentence.rstrip()[-1:] in ".!?" else "."
        placed = bool(_OVERLAY.search(sentence))  # a sentence that places a logo: every logo clause in it goes
        kept = [c.strip() for c in re.split(r"[,;:]", sentence.rstrip().rstrip(".!?"))
                if c.strip() and not (_OVERLAY.search(c) or _LEGAL.search(c) or (placed and _LOGO.search(c)))]
        if kept:
            said = ", ".join(kept)
            out.append(said[:1].upper() + said[1:] + end)
    return " ".join(x for x in out if x)


def _no_overlays_in_shots(shots: list) -> None:
    """Every planned shot but the end card loses its logo, wordmark and small-print clauses (A53). In place."""
    for shot in shots or []:
        if shot.get("kind") == "end_card":
            continue
        for field in ("action", "direction"):
            if isinstance(shot.get(field), str) and (_OVERLAY.search(shot[field]) or _LEGAL.search(shot[field])):
                shot[field] = without_overlays(shot[field])


def _no_overlays_in_picture(job: dict, op: str, payload: dict) -> None:
    """A frame or a clip of one shot that is not the end card paints no logo, wordmark or small print (A53). In place."""
    shot = payload.get("shot") if isinstance(payload.get("shot"), dict) else None
    if op not in ("frame", "clip") or not shot or shot.get("kind") == "end_card":
        return
    prompt = job.get("prompt") or ""
    if _OVERLAY.search(prompt) or _LEGAL.search(prompt):
        job["prompt"] = without_overlays(prompt)
        # A logo picture the prompt no longer names is not sent either: it would be painted in all the same.
        job["refs"] = [r for r in job.get("refs") or []
                       if not (re.search(r"logo|word_?mark", r.get("name") or "", re.I) and f"@{r.get('name')}" not in job["prompt"])]


def _keep_script_names(payload: dict, shots: list) -> None:
    """A plan keeps the script's @names (owner 2026-10-15): where the script says a bare @samurai, a
    shot that names one of its views the script never names (@samurai_back) goes back to @samurai,
    in its words and its refs. Applied to every answer, so no prompt version can swap them."""
    said = set(MENTION.findall(payload.get("script") or ""))
    for s in payload.get("shots") or []:  # a re-plan's shots are the script's words too
        said |= set(MENTION.findall(" ".join(str(s.get(f) or "") for f in ("action", "direction"))))
        said |= set(s.get("refs") or [])
    bare = {n for n in said if "_" not in n}

    def back(name: str) -> str:
        key = name.split("_", 1)[0]
        return key if "_" in name and key in bare and name not in said else name

    for shot in shots:
        for field in ("action", "direction"):
            if shot.get(field):
                shot[field] = MENTION.sub(lambda m: "@" + back(m.group(1)), shot[field])
        for beat in shot.get("beats") or []:
            if beat.get("text"):
                beat["text"] = MENTION.sub(lambda m: "@" + back(m.group(1)), beat["text"])
        if shot.get("refs"):
            refs: list = []
            for n in shot["refs"]:
                if back(n) not in refs:
                    refs.append(back(n))
            shot["refs"] = refs


def _note_long_shots(output: dict, clip_model: Optional[dict]) -> None:
    """A planned shot longer than the clip model makes stays as planned (the shots still add up to the target), and the
    rationale says plainly what its clip will do (features/claude-layer.clan): no second call. In place."""
    longest = (clip_model or {}).get("maxShotS")
    if not longest:
        return
    label = clip_model.get("label") or clip_model.get("model") or "the clip model"
    notes = [f"Shot {i} runs {s['duration_s']:g} s; {label} makes at most {longest:g} s, so its clip holds its last frame "
             f"for {s['duration_s'] - longest:g} s."
             for i, s in enumerate(output["shots"], 1) if s.get("kind") != "end_card" and s["duration_s"] > longest + 1e-9]
    if not notes:
        return
    said = " ".join(notes)
    if len(said) > 300:
        said = said[:299].rsplit(" ", 1)[0] + "…"
    own = (output.get("rationale") or "").strip()
    room = 300 - len(said) - 1
    output["rationale"] = (f"{own[:room].rstrip()} {said}" if room > 20 and own else said)[:300]


class DirectorError(Exception):
    """The director's answer cannot be used: it breaks the routed sheet or the job's own facts."""

    words = False  # the message is a sentence a person reads as it is (the relay's job error), not a check's note

    @classmethod
    def said(cls, message: str) -> "DirectorError":
        e = cls(message)
        e.words = True
        return e


@dataclass
class DirectorResult:
    output: dict       # validated against director.schema.json
    agent_block: dict  # director.schema.json#/$defs/agentBlock, logged with the job
    usage: dict        # {"input_tokens", "output_tokens"} the model reported


def load_schemas(root: Path = CONTRACTS) -> dict:
    return {p.name: json.loads(p.read_text()) for p in root.glob("*.schema.json")}


def _inline(node, schemas: dict, file: str, stack: tuple = ()):
    """Copy of `node` with every $ref replaced by what it points at (the port's validator
    and the provider's strict mode take one self-contained schema, not a file set)."""
    if isinstance(node, list):
        return [_inline(x, schemas, file, stack) for x in node]
    if not isinstance(node, dict):
        return node
    if "$ref" not in node:
        return {k: _inline(v, schemas, file, stack) for k, v in node.items()}
    target_file, _, pointer = node["$ref"].partition("#")
    target_file = target_file or file
    if (target_file, pointer) in stack:
        raise ValueError(f"recursive $ref {node['$ref']}")
    target = schemas[target_file]
    for part in filter(None, pointer.split("/")):
        target = target[part]
    resolved = _inline(target, schemas, target_file, stack + ((target_file, pointer),))
    # Keywords beside a $ref (a description) override the target's.
    return {**resolved, **{k: _inline(v, schemas, file, stack) for k, v in node.items() if k != "$ref"}}


def bundle(schemas: dict, name: str = "director.schema.json") -> dict:
    out = _inline(schemas[name], schemas, name)
    for key in ("$id", "$defs"):
        out.pop(key, None)
    return out


def _hashes(node) -> set:
    return set(SHA.findall(json.dumps(node)))


SPOKEN = {"line", "vo"}


def _sound(job: dict, inp: dict, sheet: dict, spec: dict) -> None:
    """A clip's sound by the one rule (sound.py, features/pt-film-r1.clan): the audio switch, and with sound on the
    spoken lines said in the prompt, timed in the take when it is one."""
    import connected
    import sound
    from providers.types import prompt_max
    starts = connected.take_plan(inp, spec)[1] if connected.mode_of(inp) in connected.TAKE_MODES and inp.get("shots") else None
    sound.apply(job, inp, sheet, starts=starts, prompt_max=prompt_max(sheet, job.get("model") or spec.get("model", "")))


# Sheet facts the relay acts on alone, never Dex's to weigh: left out of what Dex reads, so its input is unchanged.
RELAY_ONLY = ("refAspect", "media")  # media: what the relay sends as itself (features/pt-media-inputs.clan), never Dex


def _sheet_for_dex(sheet: dict) -> dict:
    """The capability sheet as Dex reads it: without the relay-only facts (refAspect: the relay pads a picture into
    a model's shape range itself, pt-film-r2 F5)."""
    models = sheet.get("models")
    if not isinstance(models, dict) or not any(k in m for m in models.values() if isinstance(m, dict) for k in RELAY_ONLY):
        return sheet
    return {**sheet, "models": {n: ({k: v for k, v in m.items() if k not in RELAY_ONLY} if isinstance(m, dict) else m) for n, m in models.items()}}


def _onscreen(job: dict, inp: dict) -> None:
    """No clock time in a clip's or a frame's prompt unless a shot asks for words on screen (onscreen.py; UAT 2026-11-21,
    F11; round 4, R4-F10)."""
    import onscreen
    onscreen.apply(job, inp)


def _without_dialogue(op: str, payload: dict) -> dict:
    """Spoken words (a shot's line and VO beats) are never sent to an image or video model: a model
    told the words draws them (a "Dialogue - ..." caption box in a frame, then in every clip made from
    it; decided 2026-10-07). Moments, music, sound and camera beats stay."""
    if op == "shot_list":
        return payload
    quiet = lambda s: {**s, "beats": [b for b in s["beats"] if b.get("kind") not in SPOKEN]} if isinstance(s, dict) and s.get("beats") else s  # noqa: E731
    out = dict(payload)
    if isinstance(payload.get("shot"), dict) and payload["shot"].get("beats"):
        out["shot"] = quiet(payload["shot"])
    if payload.get("shots"):  # a take's shots too: the web sends a clip's lines for its sound (sound.py)
        out["shots"] = [quiet(s) for s in payload["shots"]]
    return out


class Director:
    def __init__(self, model_port: ModelPort, prompt_dir: Path, sheets: dict, *,
                 per_click_model: Optional[str] = None, shot_list_model: Optional[str] = None,
                 prompt_version: str = "director.v21", contracts: Path = CONTRACTS):
        """No model ids: the port's own (its default route, resolved for its wire), never a bare id that one
        wire refuses (UAT 2026-11-18: "claude-sonnet-5-5" is not a Bedrock id). The relay passes its own
        (director/claude.py PER_CLICK, SHOT_LIST)."""
        self.port = model_port
        self._one_try = None  # (the port's wire, the same wire with no SDK retry) for long calls
        self.sheets = sheets
        port_model = getattr(model_port, "model", None) if model_port is not None else None
        self.per_click_model = per_click_model or port_model
        self.shot_list_model = shot_list_model or port_model
        self.prompt_dir = Path(prompt_dir)
        self.efforts: dict[str, str] = {}  # config director.efforts (ClaudeDirector.use_config); absent: medium
        require_prompt(prompt_version)
        self.prompt_version = prompt_version
        self.system = load_prompt(self.prompt_dir / f"{prompt_version}.md", contracts)
        # A palette is accents (R3-2, since director.v17); the contract's role line says "keep to".
        self.system = self.system.replace(PALETTE_ROLE_LINE, PALETTE_ROLE_LINE_V17)
        schemas = load_schemas(contracts)
        self.schema = bundle(schemas)
        registry = Registry().with_resources((BASE + n, Resource.from_contents(s)) for n, s in schemas.items())
        self._validate = lambda name, pointer="": Draft202012Validator(
            {"$ref": BASE + name + pointer}, registry=registry, format_checker=FormatChecker())

    def effort_for(self, op: str) -> str:
        """How hard Dex thinks on this op: config director.efforts, else medium (owner 2026-12-06)."""
        return self.efforts.get(op) or EFFORT_DEFAULT

    def _port_for(self, op: str, room_s: float | None = None):
        """The model port for this call: a copy with this call's seconds (call_seconds) and no SDK retry, since two long
        tries would outrun the relay's Lambda (60 s). Raises OutOfTime with under MIN_CALL_S left. model.py is the
        middleware's copy and stays as it is."""
        seconds = call_seconds(op, room_s)
        if seconds < MIN_CALL_S:
            raise OutOfTime(f"{max(0.0, seconds):.0f} s left for Dex")
        base = getattr(self.port, "timeout", None)
        if not isinstance(base, (int, float)):
            return self.port
        port = copy.copy(self.port)  # shares the routes and what the endpoint refused
        port.timeout = seconds
        wire = getattr(self.port, "wire", None)
        client = getattr(wire, "client", None)
        if isinstance(wire, AnthropicWire) and client is not None and hasattr(client, "with_options"):
            if self._one_try is None or self._one_try[0] is not wire:
                one = copy.copy(wire)
                one.client = client.with_options(max_retries=0)
                self._one_try = (wire, one)
            port.wire = self._one_try[1]
        return port

    @property
    def sectioned(self) -> bool:
        return bool(SECTION.search(self.system))

    @property
    def continuity(self) -> bool:
        """Whether the prompt reads storyboard continuity (director.v22 on; config flags.storyboardContinuity makes it
        the default, features/pt-storyboard-continuity.clan)."""
        return prompt_number(self.prompt_version) >= CONTINUITY_PROMPT

    def schema_sent(self, op: str, payload: Optional[dict] = None) -> dict:
        """The schema Dex answers in: its op's cut (schema_for), without descriptions (since director.v17). Before
        director.v22 a plan's shots carry none of v22's continuity fields."""
        out = without_descriptions(schema_for(op, self.schema, payload))
        if op == "shot_list" and not self.continuity:
            import staging
            items = ((out.get("properties") or {}).get("shots") or {}).get("items")
            if isinstance(items, dict) and isinstance(items.get("properties"), dict):
                out = copy.deepcopy(out)
                props = out["properties"]["shots"]["items"]["properties"]
                for f in staging.PLAN_FIELDS:
                    props.pop(f, None)
        return out

    def system_for(self, op: str, payload: Optional[dict] = None) -> str:
        """The prompt for one op: all of an unsectioned file; else the shared part and this op's section,
        or the fallback prompt for an op the file has no section for. With the job's `payload`, the shared
        sections it has nothing for are left out (drop_sections)."""
        parts = SECTION.split(self.system)
        if len(parts) == 1:
            return self.system
        common, sections = drop_sections(parts[0], payload), {}
        for ops, body in zip(parts[1::2], parts[2::2]):
            for o in ops.split():
                sections[o] = body
        tail = "\n\nAnswer with the JSON only.\n"
        body = sections.get(op, "").replace("Answer with the JSON only.", "").strip()
        return common.rstrip() + ("\n\n" + body if body else "") + tail

    def run(self, op: str, payload: dict, provider_name: Optional[str] = None, job_id: str = "",
            extra_hashes: tuple = (), images: Optional[list] = None, *, pictures: Optional[list] = None,
            auto_models: Optional[list] = None, clip_model: Optional[dict] = None,
            room_s: Optional[float] = None) -> DirectorResult:
        """`payload` is the job's input (relay-api.schema.json#/$defs/JobInput). shot_list needs
        no provider, so `provider_name` may be None for it. `extra_hashes` are artifacts the relay
        made itself and the job may name though the input does not (a clip_edit keyframe).
        `images`: the pictures the model sees ({media_type, data}), on IMAGE_SEEN_OPS only; `pictures`: what each one
        is ([{picture, is}]), put in the ask. `auto_models`: Auto's candidates ([{model, label, relativeCost}]): Dex picks
        one, and the checks run on its sheet. `clip_model`: the shot list's clip model ({model, label, durationsS?, minS?,
        maxS?, maxShotS}). `room_s`: what this request has left for Dex and the submit (features/claude-layer.clan)."""
        sheet = None
        if op != "shot_list":
            sheet = self.sheets.get(provider_name)
            if sheet is None:
                raise DirectorError(f"no capability sheet for provider {provider_name!r}")
            if op not in sheet["ops"]:
                raise DirectorError(f"{provider_name} does not support {op}")
        model = self.shot_list_model if op == "shot_list" else self.per_click_model
        if op == "shot_list" and payload.get("shotCount") and payload.get("targetS"):
            # A count that cannot fit the length is refused before the call: nothing is spent (features/pt-step-controls.clan).
            misfit = shotfit.refusal(payload["shotCount"], payload["targetS"])
            if misfit:
                raise DirectorError.said(misfit[:1].upper() + misfit[1:])
        raw = payload  # the input as it came: its spoken lines go into a clip made with sound (sound.py), never to Dex
        payload = _without_dialogue(op, payload)
        # A linked brief (features/brief-node.clan), cut to this op's budget; no brief: the input as it came. On an op that
        # paints, its on-screen copy (an end line, a legal line, a super) goes first (features/pt-context-budgets.clan).
        copy = briefs.copy_in(op, payload)
        payload = briefs.for_op(op, payload)
        # The project's brand rules, the linked notes and documents (features/pt-dex-context.clan), cut to this op's kinds
        # and budget (common opReads); on an op that paints, without their on-screen copy or the brief's.
        payload = job_context.for_op(op, payload, copy)
        ask = {"op": op, "input": payload}
        auto = [a for a in auto_models or [] if a.get("model")] if sheet else []
        if sheet:
            ask["provider"] = provider_name
            # relay-only fields out, then cut to the op, with the cards of the models it may run on
            ask["sheet"] = sheet_for(op, _sheet_for_dex(sheet), payload, auto)
        if auto:
            ask["autoModels"] = auto
        seen = list(images or []) if op in IMAGE_SEEN_OPS else []
        if seen and pictures:
            ask["pictures"] = pictures
        if sheet and payload.get("offered"):
            # The room the routed model has left for the candidates (features/pt-claude-picks.clan): held after Dex too.
            import picks
            ask["room"] = picks.room(op, payload, effective_sheet(sheet, op, sheet["ops"][op]["model"]),
                                     continuity=self.continuity)
        if op == "shot_list" and clip_model:
            ask["clipModel"] = clip_model
        # kept on the job even when Dex fails (R2-3): what Dex was given, with what each picture was (never its bytes)
        given = record.for_record({**payload, **({"pictures": ask["pictures"]} if "pictures" in ask else {}),
                                   **({"autoModels": auto} if auto else {}),
                                   **({"clipModel": clip_model} if "clipModel" in ask else {})})

        usage = Usage()
        t0 = time.monotonic()
        # The job's id rides on the call (features/pt-relay-trace.clan): the model port's log and ledger lines
        # name it, so a job's Dex call is found by its jobId. Metadata only (peripherals.md §0.2).
        headers = {"X-Napkin-Handler": "relay.director", "X-Napkin-Job": job_id} if job_id else None
        try:
            output = self._port_for(op, room_s).call(PURPOSE, self.system_for(op, payload), ask,
                                                     self.schema_sent(op, payload), usage=usage,
                                                     attribution=job_id or op, model=model, headers=headers,
                                                     max_tokens=MAX_TOKENS.get(op, MAX_TOKENS_DEFAULT),
                                                     effort=self.effort_for(op), images=seen or None)
        except Exception as e:
            e.given = given
            raise
        latency_ms = round((time.monotonic() - t0) * 1000)

        if op in VIDEO_OPS and "providerJob" in output:
            output["providerJob"].setdefault("audio", False)  # explicit on every video request
        briefs.settle_flags(output, payload)  # only lines of the brief this job was given
        try:
            sheet = self._check(op, payload, provider_name, sheet, output, set(extra_hashes),
                                faces=briefs.no_real_faces(raw.get("brief")), auto={a["model"] for a in auto})
        except DirectorError as e:
            e.answer = output  # what Dex wrote, for the relay's director_rejected line
            e.given = given
            raise
        if op in ("clip", "frame") and "providerJob" in output:
            # No clock time in a frame's prompt either (UAT round 4, R4-F10: "1 a.m." reached frame 1's prompt).
            _onscreen(output["providerJob"], raw)
            _no_overlays_in_picture(output["providerJob"], op, raw)
        if op == "clip" and "providerJob" in output:
            _sound(output["providerJob"], raw, sheet, sheet["ops"][op])
        if op == "shot_list" and output.get("shots"):
            _note_long_shots(output, clip_model)
        # What Dex was given, after the relay's cuts, kept small on the job record (features/pt-canvas-r1.clan).
        agent_block = {"model": model, "promptVersion": self.prompt_version, "output": output,
                       "rationale": output["rationale"], "latencyMs": latency_ms, "input": given}
        errs = list(self._validate("director.schema.json", "#/$defs/agentBlock").iter_errors(agent_block))
        if errs:
            raise DirectorError(f"agent block: {errs[0].message}")
        return DirectorResult(output, agent_block, usage.as_dict())

    def _check(self, op, payload, provider_name, sheet, output, extra=frozenset(), faces: bool = False,
               auto: frozenset | set = frozenset()) -> Optional[dict]:
        """Holds the answer to what the schema cannot say; returns the sheet the job runs on (on Auto, the picked
        model's: effective_sheet, features/claude-layer.clan)."""
        asked = op  # a frame_edit runs as frame below; its refs are Dex's to choose (frame-change-edit)
        errs = sorted(self._validate("director.schema.json").iter_errors(output), key=lambda e: list(e.path))
        if errs:
            raise DirectorError("; ".join(f"{'/'.join(map(str, e.path)) or '$'}: {e.message}" for e in errs[:5]))
        if output["op"] != op:
            raise DirectorError(f"answered op {output['op']!r} for {op!r}")
        output.pop("left", None)  # the relay writes it after Dex (service._direct; features/pt-claude-picks.clan)
        if "providerJob" not in output:
            output.pop("added", None)  # additions are refs a provider job sends
        if op == "shot_list":
            if output.get("question") is not None:
                if "shots" in output:
                    raise DirectorError("answered with a question and shots; send one or the other")
                return sheet
            self._check_shots(payload, output["shots"])
            _keep_script_names(payload, output["shots"])
            _no_overlays_in_shots(output["shots"])
            import staging
            staging.settle_plan(output["shots"], self.continuity)  # v22's staging, continues_from and needs_views
            return sheet
        if "shots" in output:
            raise DirectorError(f"shots belong to shot_list, not {op}")
        if op == "frame_edit":
            # Dex's reading resolves the op the provider job runs as; every check below runs under it.
            run_as = self._check_frame_edit(payload, output)
            if run_as is None:
                return sheet  # a question, or a change of camera movement only: nothing to draw
            if output["frameEdit"].get("maskUnused"):
                payload = {k: v for k, v in payload.items() if k not in ("region", "mask")}
            op = run_as
        if output.get("question") is not None:
            if "providerJob" in output or "shots" in output:
                raise DirectorError("answered with a question and a job; send one or the other")
            if output["question"]["kind"] == "recast":
                if op != "region_edit" or not payload.get("shot") or payload.get("region") or payload.get("mask"):
                    raise DirectorError("a recast ask is only for a change to a whole storyboard frame")
                if payload.get("answer"):
                    raise DirectorError("asked again after the person chose")
                self._check_recast_ask(output["question"])
            if op == "clip_patch":
                if payload.get("answer"):  # "fix" (or words) was chosen; "remake" never comes back to Dex
                    raise DirectorError("asked again after the person chose to fix this moment")
                values = {o["value"].get("route") for o in output["question"].get("options", [])
                          if isinstance(o.get("value"), dict)}
                if not {"fix", "remake"} <= values:
                    raise DirectorError("a clip_patch asks only 'fix this moment or remake the clip': options fix and remake")
            return sheet  # a question for a person: the job waits in needs_input
        if "providerJob" not in output:
            raise DirectorError("answered with neither a job nor a question")
        job = output["providerJob"]
        if auto and job.get("model") in auto:
            # Auto (features/claude-layer.clan): Dex picked among the candidates; every check below reads that model's
            # sheet (its durations, refs and video fields), as the relay will run it.
            sheet = effective_sheet(sheet, op, job["model"])
        if "ratio" not in job and (payload.get("ratio") or payload.get("aspect")) and (job.get("provider"), op) not in NO_RATIO:
            # 2026-10-07: Haiku sometimes leaves out the ratio it was given ("frame needs a ratio").
            # Take it from the request; the nearest-size mapping below makes it fit the model.
            aspect = payload.get("aspect")
            job["ratio"] = payload.get("ratio") or f"{aspect['w']}:{aspect['h']}"
        if "angle" not in job:
            # A model that leaves out a view's angle would fail the job on an angle-taking provider.
            angle = view_angle(op, payload, sheet)
            if angle:
                job["angle"] = angle
        _drop_unusable(job, op, sheet)
        _clip_edit_source(job, op, payload)
        if job["provider"] != provider_name:
            raise DirectorError(f"wrote a {job['provider']} job for the routed provider {provider_name}")
        models = {sheet["ops"][op]["model"], sheet["ops"][op].get("regionModel")}
        if job["model"] not in models:
            # The routing chose the model, not the director: a reply naming another one (an older
            # default, a recorded answer, an Auto pick outside the list) runs on the sheet's
            # (features/default-models.clan).
            job["model"] = sheet["ops"][op]["model"]
        stray = _hashes(job) - _hashes(payload) - extra
        if stray:
            raise DirectorError(f"the job names artifacts that are not in the input: {sorted(stray)[0]}")
        _clip_frame_only(job, op, sheet)
        _hold_refs(asked, job, payload, output, sheet, self.continuity)
        if op == "clip":
            # Defence in depth (the owner's @on ad came out a generic person, 2026-11): a clip that asks for
            # a character but has no first frame, on a model that cannot carry references without one, would
            # reach the model with the character dropped. Key on the INPUT refs, not the job's: a prompt-
            # obedient Dex already sent refs=[], so checking the output is too late. The web makes a storyboard
            # frame first (it carries the character); here we refuse rather than make a character-less clip.
            if not job.get("firstFrame") and not sheet["video"].get("refsWithoutFrame") and any(
                    r.get("role") == "character" for r in payload.get("refs") or []):
                raise DirectorError(f"a clip with a character and no first frame cannot carry the character "
                                    f"on {job['model']}; make a storyboard frame first")
            # A take, a landing frame or a take's window (features/connected-video.clan): the frames, refs and
            # length are the mode's, whatever was written; a take prompt that does not time the plan is refused.
            import connected
            try:
                connected.shape(job, payload, sheet, sheet["ops"][op], passthrough=False)
            except ValueError as e:
                raise DirectorError(str(e)) from e
        names = [r["name"] for r in job["refs"]]
        if len(set(names)) != len(names) or not all(TAG.match(n) for n in names):
            raise DirectorError(f"ref names must be unique canonical tags: {names}")
        if any(r["role"].startswith("element") for r in job["refs"]):
            raise DirectorError(f"{provider_name} has no elements")
        if op == "clip_patch" and ("keyframe" in job or "keyframes" in job):
            # Fix this moment's keyframe follows the relay's policy (features/clip-moment-edit.clan).
            raise DirectorError("a clip_patch keyframe is the relay's; write the prompt only")
        if "keyframe" in job:
            if sheet["video"]["regionEdit"] != "temporal_keyframe":
                raise DirectorError(f"{provider_name} takes no keyframe edit")
            self._check_keyframe(job["keyframe"])
        if "strength" in job and sheet["video"]["feelEdit"] != "strength":
            raise DirectorError(f"{provider_name} takes no edit strength")
        if self.sectioned:
            _tag_anchors(job)
            _one_character_line(job)
            _donors_are_objects(job, payload)
            _within_budget(job, op, payload)
        _views_are_one(job, op, payload)  # the relay's own words: outside the director's budget
        _previous_is_not_a_copy(job, asked, sheet, self.continuity)
        _anchor_light_only(job, asked, sheet, self.continuity)
        _unrecognisable_people(job, asked, faces, sheet, payload)
        _no_people(job, asked, payload, sheet)  # after: its line goes first
        _shot_framing(job, asked, payload, sheet)
        _layout_is_a_photo(job, asked, payload, sheet)
        _layout_is_a_placeholder(job, asked, payload, sheet)
        _no_other_brands(job, asked, sheet)
        _palette_as_accents(job, asked, payload)
        view_subject(job, op, payload)  # a view of a person goes as a person, and says who (pt-canvas-r1)
        self._check_provider_limits(op, sheet, job, payload)
        # A named input picture this job does not send (a model that takes no refs, Veo 3.1 Fast) is said
        # in words. A name in none of the input, or @current/@anchor/@previous without their picture (the
        # frame would lose its continuity), is still refused, and the relay makes the job as written.
        given = {r.get("tag") for r in [*(payload.get("refs") or []), *(payload.get("offered") or [])] if r.get("tag")}
        job["prompt"] = TAG_IN_TEXT.sub(
            lambda m: m.group(0) if m.group(1) in names or m.group(1) not in given else unsent_in_words(m.group(0), []),
            job["prompt"])
        try:
            rewrite_tags(job["prompt"], names, sheet["tagSyntax"])
            check_capabilities(sheet, ProviderJob.from_director(op, job))
        except (CapabilityMissing, UnknownTag) as e:
            raise DirectorError(str(e)) from e
        if op == "region_edit":
            self._check_region_edit(payload, sheet, job)
        return sheet

    def _check_frame_edit(self, payload: dict, output: dict) -> Optional[str]:
        """Change this frame (features/frame-change-edit.clan): hold Dex's reading of the words to what
        the schema cannot say, and resolve the op the job runs as (output.frameEdit.runAs). None when
        nothing is to be drawn: a question, or a change of camera movement only (its providerJob, if
        any, is dropped). Raises DirectorError, and the passthrough then makes the job."""
        edit, question = output.get("frameEdit"), output.get("question")
        answer = payload.get("answer") or {}
        value = answer.get("value")
        chosen = value if value in READINGS else None
        redraw = payload.get("mode") == "redraw" or value == "redraw"  # features/frame-edit-or-redraw.clan
        if question is not None:
            if redraw:
                raise DirectorError("a redraw never asks")
            if value:
                raise DirectorError(f"asked again after the person chose {value}")
            if edit is not None or "providerJob" in output:
                raise DirectorError("answered with a question and a reading; send one or the other")
            if question["kind"] == "recast":
                self._check_recast_ask(question)
            else:
                self._check_frame_edit_ask(question)
            return None
        if edit is None:
            raise DirectorError("a frame_edit answer needs frameEdit, its reading of the words")
        reading = edit["reading"]
        edit.pop("words_as_given", None)  # the passthrough's mark ("Dex sent your words as they are"), never Dex's
        if redraw:
            return self._check_redraw(payload, output, edit, self.continuity)
        if reading == "redraw":
            raise DirectorError("only a redraw is read as redraw; the person chose to edit")
        edit.pop("who", None)  # who is where: a redraw's line only
        if chosen and reading != chosen:
            raise DirectorError(f"read the words as {reading}, but the person chose {chosen}")
        patch = edit.get("camera") or {}
        if reading == "local":
            if patch:
                raise DirectorError("a local change changes no camera field")
            edit.pop("camera", None)
        else:
            was = ((payload.get("shot") or {}).get("camera")) or {}
            changed = {k: v for k, v in patch.items() if was.get(k) != v}
            if changed:
                edit["camera"] = changed  # a leaf that keeps its value is no change
            elif self.continuity:
                # The camera asked for is the shot's already (UAT 2026-12-15: "close up" on a close shot threw the answer
                # away): no leaf changes, and the frame is drawn again at the shot's camera, or nothing is drawn when only
                # the movement was named (director.v22, features/pt-storyboard-continuity.clan).
                edit.pop("camera", None)
            else:
                raise DirectorError(f"a {reading} change must change at least one camera field")
        regioned = bool(payload.get("region") or payload.get("mask"))
        moved = edit.get("camera") or patch
        if reading == "local":
            run_as = "region_edit" if regioned else "frame"  # without a box: an instruction edit
        elif reading == "camera" and moved and set(moved) <= MOVE_LEAVES:
            run_as = "none"
        else:
            run_as = "frame"
        edit["runAs"] = run_as
        if reading != "local" and regioned:
            edit["maskUnused"] = True  # a camera change redraws the whole frame (Laurence's step 4)
        else:
            edit.pop("maskUnused", None)
        if run_as == "none":
            output.pop("providerJob", None)  # the still stays; the clip takes the new move
            return None
        job = output.get("providerJob")
        if job is None:
            raise DirectorError(f"a {reading} change runs as {run_as} and needs a providerJob")
        if CONTINUITY_WORDS.search(job["prompt"]):
            raise DirectorError("a changed frame names no anchor or previous frame")
        if not _starts_with(job["prompt"], payload.get("text") or ""):
            raise DirectorError("a frame_edit prompt starts with the person's words, as written")
        image = payload["image"]["sha256"]
        job["refs"] = [{"sha256": image, "name": "current", "role": "current"},
                       *[r for r in job.get("refs") or [] if r["sha256"] != image]]
        if edit.get("maskUnused"):
            job.pop("mask", None)
            job.pop("region", None)
        return run_as

    @staticmethod
    def _has_people(payload: dict) -> bool:
        """Whether the shot redrawn has people, as far as its input says: a character among its pictures, or a
        cast frame (a neighbouring shot redrawn with new people)."""
        return bool(payload.get("castFrame")) or any(isinstance(r, dict) and r.get("role") == "character"
                                                    for r in payload.get("refs") or [])

    @staticmethod
    def _check_redraw(payload: dict, output: dict, edit: dict, continuity: bool = False) -> str:
        """Redraw frame (features/frame-edit-or-redraw.clan): drawn again from the shot and the words, as frame,
        with the current frame for its place and light only. Never a previous frame, an anchor or the edit's
        "everything else stays": the old people would come back (live test 2026-11-17, T1 against T3).

        Under director.v22 (`continuity`, features/pt-storyboard-continuity.clan) a redraw may send @anchor and @previous
        when it was given them (input.anchorFrame, input.previousFrame) and the storyboard's frames offered, and a framing
        the person's words name ("close up") is the shot's new camera even when Dex left it out."""
        if edit["reading"] != "redraw":
            raise DirectorError(f"a redraw is read as redraw, not {edit['reading']}")
        was = ((payload.get("shot") or {}).get("camera")) or {}
        if continuity and not edit.get("camera"):
            from .frame_edit import camera_in_words
            said = camera_in_words(payload.get("text") or "")
            if said:
                edit["camera"] = said
        changed = {k: v for k, v in (edit.get("camera") or {}).items() if was.get(k) != v}
        if changed:
            edit["camera"] = changed
        else:
            edit.pop("camera", None)
        edit["runAs"] = "frame"
        if payload.get("region") or payload.get("mask"):
            edit["maskUnused"] = True  # the whole frame is drawn again
        else:
            edit.pop("maskUnused", None)
        job = output.get("providerJob")
        if job is None:
            raise DirectorError("a redraw runs as frame and needs a providerJob")
        frames = {"anchor": (payload.get("anchorFrame") or {}).get("sha256"),
                  "previous": (payload.get("previousFrame") or {}).get("sha256")} if continuity else {}
        if not continuity and CONTINUITY_WORDS.search(job["prompt"]):
            raise DirectorError("a redraw names no anchor or previous frame")
        if EVERYTHING_STAYS.search(job["prompt"]):
            raise DirectorError("a redraw never says everything else stays as it is")
        if not PLACE_WORDS.search(job["prompt"]):
            # The check is the same with no people: their place is the main objects' (owner 2026-11-18).
            if Director._has_people(payload):
                raise DirectorError("a redraw says where each person stands in the frame (behind the stall, on the left, …)")
            raise DirectorError("a redraw of a shot with no people says where its main objects sit in the frame "
                                "(on the side table on the right, in the foreground, …)")
        who = (edit.get("who") or "").strip()
        if not who:
            raise DirectorError("a redraw says who is where in frameEdit.who")
        edit["who"] = who
        cast = payload.get("castFrame")
        if cast and not CAST_TAG.search(job["prompt"]):
            raise DirectorError("a redraw with a cast frame says its people are the ones in @cast")
        if not cast and CAST_TAG.search(job["prompt"]):
            raise DirectorError("@cast names a cast frame this redraw was not sent")
        image = payload["image"]["sha256"]
        kept = [r for r in job.get("refs") or []
                if r["sha256"] != image and (r.get("name") not in ("previous", "anchor", "cast")
                                             or (frames.get(r.get("name")) and frames[r["name"]] == r["sha256"]))
                and (not cast or r["sha256"] != cast["sha256"])]
        job["refs"] = [{"sha256": image, "name": "current", "role": "current"},
                       *([{"sha256": cast["sha256"], "name": "cast", "role": "object"}] if cast else []), *kept]
        job.pop("mask", None)
        job.pop("region", None)
        return "frame"

    @staticmethod
    def _check_recast_ask(question: dict) -> None:
        """A recast (features/frame-edit-or-redraw.clan): the words swap who is in the picture, which an edit
        cannot do. Options redraw and edit, each id its value, redraw recommended, no typed answer, no cost."""
        options = question.get("options") or []
        values = [o.get("value") for o in options]
        if sorted(values) != sorted(RECAST_VALUES) or any(o["id"] != o.get("value") for o in options):
            raise DirectorError(f"a recast offers redraw and edit, each id its value: {values}")
        if question.get("recommended_option_id") != "redraw":
            raise DirectorError("a recast recommends redraw")
        question["options"] = sorted(({k: v for k, v in o.items() if k != "cost"} for o in options),
                                     key=lambda o: RECAST_VALUES.index(o["value"]))
        question["allow_text"] = False

    @staticmethod
    def _check_frame_edit_ask(question: dict) -> None:
        """Bigger how? is an ambiguity with fixed options camera / local / both (each id its value), no
        recommendation and no typed answer. Options carry no cost (owner decision 2026-10-13)."""
        if question["kind"] != "ambiguity":
            raise DirectorError(f"a frame_edit asks only when the words could mean two things, not a {question['kind']}")
        if question.get("recommended_option_id"):
            raise DirectorError("an ambiguity recommends no option")
        values = [o.get("value") for o in question["options"]]
        if (any(o["id"] != o.get("value") for o in question["options"]) or len(set(values)) != len(values)
                or not set(values) <= set(READINGS) or not {"camera", "local"} <= set(values)):
            raise DirectorError(f"a frame_edit question offers camera, local and maybe both, each id its value: {values}")
        question["options"] = sorted(({k: v for k, v in o.items() if k != "cost"} for o in question["options"]),
                                     key=lambda o: READINGS.index(o["value"]))
        question["allow_text"] = False

    @staticmethod
    def _check_keyframe(kf: dict) -> None:
        # aleph2 takes the range whole or not at all, end exclusive, and keyframe seconds 0..30.
        start, end, at = kf.get("startS"), kf.get("endS"), kf["atS"]
        if (start is None) != (end is None):
            raise DirectorError("keyframe startS and endS go together")
        if start is not None and not start <= at < end:
            raise DirectorError(f"keyframe atS {at} is outside the range {start}..{end} (end exclusive)")
        if at > KEYFRAME_MAX_S:
            raise DirectorError(f"keyframe atS {at} is past {KEYFRAME_MAX_S} s")

    @staticmethod
    def _check_region_edit(payload: dict, sheet: dict, job: dict) -> None:
        image = payload["image"]["sha256"]
        if not any(r["role"] == "current" and r["sha256"] == image for r in job["refs"]):
            raise DirectorError("a region edit needs the edited image as a ref with role current")
        region, mask = payload.get("region"), payload.get("mask")
        # Masked wherever the sheet takes masks, whatever the box's size
        # (features/harness-refusals.clan; the 25% rule is gone).
        masked = bool(region and mask and sheet["mask"] != "none")
        if masked and job.get("mask") != mask["sha256"]:
            raise DirectorError("a region with a mask on a sheet that takes masks is a masked inpaint: send the mask")
        if not masked and job.get("mask"):
            raise DirectorError("this region is a reference-based regenerate (no mask, or the sheet takes none): send no mask")
        if masked:
            # Only the image goes with a mask (director.v4): an edit model copies other pictures into
            # the mask, so the anchor and previous frames are dropped if the model sent them.
            anchors = {a["sha256"] for a in (payload.get("anchorFrame"), payload.get("previousFrame")) if a}
            dropped = {r["name"] for r in job["refs"] if r["role"] != "current" and r["sha256"] in anchors}
            job["refs"] = [r for r in job["refs"] if r["role"] == "current" or r["sha256"] not in anchors]
            for name in dropped:  # their @tags would name a picture the job no longer carries
                job["prompt"] = re.sub(rf"@{re.escape(name)}\b", f"the {name} frame", job["prompt"])

    @staticmethod
    def _check_provider_limits(op: str, sheet: dict, job: dict, payload: Optional[dict] = None) -> None:
        provider = job["provider"]
        # The model's own limit, from the catalogue, counted as Runway counts (UTF-16 code units).
        limit = prompt_max(sheet, job.get("model") or sheet["ops"][op]["model"])
        if limit and utf16_units(job["prompt"]) > limit:
            raise DirectorError(f"{provider} {op} prompt is {utf16_units(job['prompt'])} characters, over its {limit}")
        ratio = job.get("ratio")
        if ratio and ((provider, op) in NO_RATIO or job.get("model") in NO_RATIO_MODELS):
            # The model often copies the ratio it was given; the frame or clip sets the shape here,
            # so it is dropped rather than failing the job (2026-10-09).
            del job["ratio"]
        elif ratio and provider == "runway":
            if op == "clip" and re.fullmatch(r"auto_[0-9]+p", ratio):
                # The catalogue lists a keyframed model's "auto_720p" and Dex copies it, but the adapter sizes a
                # keyframed clip itself from the shot's shape (providers/runway.py _auto_ratio): the shape goes, as the
                # payload asks, else the model's default size (Producer live rounds 4-5: every WAN 3 plan was refused).
                m = ((sheet.get("models") or {}).get(job.get("model") or "") or {})
                ratio = (payload or {}).get("ratio") or (m.get("defaults") or {}).get("ratio") \
                    or next((a.get("defaults", {}).get("ratio") for a in sheet["ops"][op].get("alternates") or []
                             if a.get("model") == job.get("model")), None) or "16:9"
            # The model often writes the plain ratio it was given ('9:16'); map it to the nearest
            # size this model takes rather than failing the job (2026-10-07: storyboard frames).
            # The input's exact shape (frame-aspect) sets the size over what the model wrote: the
            # model may round a 191:100 banner to 2:1, and the relay crops to the input's shape.
            aspect = (payload or {}).get("aspect")
            fitted = provider_ratio(provider, op, ratio, job.get("model"), aspect=aspect)
            if not fitted:
                raise DirectorError(f"runway {op} does not take ratio {ratio!r}")
            job["ratio"] = fitted
        spec = sheet["ops"][op]
        if op == "clip" and "durationS" not in job and ("durationsS" in spec or "minS" in spec):
            raise DirectorError("a clip needs a durationS the sheet allows")
        if op == "clip_edit" and "durationS" in job and (
                job["model"] == spec.get("regionModel") != spec["model"] or sheet["video"]["regionEdit"] == "temporal_keyframe"):
            raise DirectorError(f"{provider} takes no duration for this clip edit")

    @staticmethod
    def _check_shots(payload: dict, shots: list) -> None:
        ids = [s["id"] for s in shots if s.get("id")]
        if len(set(ids)) != len(ids):
            raise DirectorError("shot ids must be unique")
        refs = [r for r in payload.get("refs") or [] if r.get("name")]
        known = {r["name"] for r in refs}
        # A bare key names the whole character, and only a key with a front can be named bare. A key that is not a
        # character or a product (a logo, a location…) needs no front: its bare key is its pictures (UAT round 4 F32).
        known |= {n.split("_", 1)[0] for n in known if n.endswith("_front")}
        known |= {r["name"].split("_", 1)[0] for r in refs if r.get("role") not in ("character", "product")}
        for i, s in enumerate(shots, 1):
            unknown = [n for n in s.get("refs") or [] if n not in known]
            if unknown:
                raise DirectorError(f"shot {i} names {unknown[0]!r}, which is not an input ref")
            late = [b for b in s.get("beats") or [] if b["at_s"] > s["duration_s"]]
            if late:
                raise DirectorError(f"shot {i} has a beat at {late[0]['at_s']} s, past its {s['duration_s']} s")
        target = payload.get("targetS")
        total = sum(s["duration_s"] for s in shots)
        if target is not None and abs(total - target) > 0.5:
            raise DirectorError(f"shots add up to {total} s, not the {target} s asked for")
        # An exact number of shots (features/pt-step-controls.clan): the drawn shots, the end card not counted.
        asked = payload.get("shotCount")
        drawn = sum(1 for s in shots if s.get("kind") != "end_card")
        if asked and drawn != asked:
            raise DirectorError.said(shotfit.wrong_count(drawn, asked))
