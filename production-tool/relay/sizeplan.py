"""The size planner (features/art-director.clan, slice C): before the sizes of an Art Director set are made, Claude
looks at the master and plans each size of one channel (at most 6 per job): the method (only one the size can run),
the model for it (only one the agency's sheet has for that method), scene words for the image model, where the line,
the logo and the product go, and the plan in plain words for the Booth.

Owner, 2026-12-06: every image size is redrawn at its own shape (the web offers regenerate alone for a new size), and
Claude picks the model per size for quality, from the agency's allowed list: each model comes with what we know of it
(MODEL_NOTES, our own words and our live checks) and what drawing this size on it costs in picture (its nearest ratio,
and the share a crop then takes off). The relay keeps Claude's pick when the sheet has it for the method; no ratio rule
moves it. Redo with words may set that one size's line text (lineText), laid by our type engine, never drawn.

The shape is the film cutdown plan's (cutdowns.py ModelCutter): its own prompt file (size_plan.v1), the schema in
code, the master attached downscaled, one long try inside the Lambda's 60 s (ROOM_S), and a PassthroughPlanner that
answers with today's rules (no model; Claude off for the agency; flags.artDirectorPlan false; or the call failed).
The relay settles every answer: a method the size cannot run goes back to the rule's, a model not on the sheet for
the method goes, boxes are clamped into the safe area, and scene words that ask for type in the picture are cut
(formats.scene_clause). Claude writes scene words only; formats.py wraps them in its fixed rules.

Owner, UAT 2026-12-06 (a finished poster came back with every size wrong): the planner runs on Claude Opus 5.5 at effort
medium (PLAN_MODEL, PLAN_EFFORT; config.json director.sizePlanModel and director.sizePlanEffort override them). Since UAT
2026-12-07 each size of a job (the web sends MAX_SIZES a job) is its own call, the calls together in threads, each until
the request's deadline less SETTLE_S (scripts/size_plan_try.py measures it). It reads the poster's
own words (masterCopy: the headline, supporting copy and legal of a master that is a finished design), which the web lays
with our type engine when the set has no words yet; and it weighs each model's real limits (MODEL_NOTES) and the share
the crop takes off, instead of defaulting to the one model we have checked. No look-and-fix loop: one plan, one draw.

Owner, 2026-12-06 (decisions A, B, C):
A. The person picks the planner per set: Opus 5.5 on Bedrock's EU route, or Fable 5.2 on its global route (input.resize
   .planner; planner_route maps it through config, an allow-list). Every Fable request names the owner's Bedrock project
   (PROJECT_HEADER), without which Bedrock refuses it. A Fable call that fails falls back to Opus when there is time left
   in the Lambda, else to the rules, said plainly in each size's words either way; what each call spent is booked.
B. The planner sees what is linked to the set: the brief's whole spine (brief.py), the brand (tone, rules, imagery, the
   logo described, colours, type), the linked notes and documents (job_context.py), and up to PICTURES_MAX linked
   reference pictures at PICTURE_PX, labelled by role and name, after the master. Those pictures are for Claude only:
   the image model still gets the master alone.
C. Each image model allowed in the job comes with its card from contracts/image-model-guide.json (modelGuide, only the
   job's models), and the playbook (model_playbook.v1) is part of the system prompt, so Claude writes the scene in the
   chosen model's own way; formats.regenerate_prompt may wrap a model's redraw in its own words.

Owner, 2026-12-06 (Q3, features/delayering.clan phase 2c): when the master has been split into layers, the request carries
its stack (input.resize.stack) and a size may list relayout. Claude decides per size whether it is re-laid from the
layers or redrawn, saying why in its words (size_plan.v5). For a relayout it places each layer in 0-1 of the size; the
relay keeps each layer's own shape (fitted, centred, in the box), turns the boxes into the size's delivery pixels (the
space Size.placed uses), keeps the background's method to one the agency can run (cover, else a redraw or an extend of
the background layer alone, on a model of the sheet's) and adds to Claude's flags every lettering layer the rule finds
under the guide's least cap height (relayout.small_text), saying so in the words. With Claude off or failing, the rules
re-lay every size that lists relayout: the stack fitted whole, the background covering (layercompose's rule).

Owner, 2026-12-07 (a 160x600 skyscraper re-laid from a landscape scene: three cut-outs stacked on a new sky, a man cut
flat across the head floating mid-banner, an arrow pointing out of it): size_plan.v6 adds a creative director's rules
(a frame-cut layer stays on its edges, the story's direction is kept, one hero on a small or extreme size, a scene
photograph at an extreme change of shape is redrawn, a layer on new ground stands on it), and the relay enforces the
first: each layer the master's frame cuts (cut_edges, told to Claude as layers[].cut) is kept on those edges of the size
(keep_cut_edges), Claude's box or the rule's. The rest rests on the prompt: the layer read (layerread.py) gives kinds and
names, no reliable sign that a master is a scene photograph, so the relay does not overrule a relayout on its own.

UAT 2026-12-07, round 2 (a 96-sheet's one-size plan timed out at about 50 s): the answer is compact. The layers a size
takes off are a list of ids (relayout.hide), the plan's words at most 40 words, no rationale asked for, and the models
are weighed only for a size or a background that is redrawn; each layer carries its own aspect so the boxes need no
arithmetic. The input is trimmed: the master at MASTER_PX 640, a model's about only once (on its card when it has one).
The calls' room is the request's own (the Lambda's remaining time, handler.py), never a fixed 52 s.
"""

from __future__ import annotations

import json
import logging
import math
import re
import time
from pathlib import Path

import brief as briefs
import job_context
import model_cards
import pictures as linked_pictures
import relayout
import sizeguide

log = logging.getLogger("relay.sizeplan")

PROMPT_VERSION = "size_plan.v6"  # a code constant like cutter.v2: SizePlanner(port, prompt_version=...) rolls back
PURPOSE = "size_plan"
PROMPTS = Path(__file__).parent / "prompts"
SKILL_VERSION = "size_skill.v1"  # the craft skill the planner applies to every size (features/art-director.clan, 2026-12-06)
PLAYBOOK_VERSION = "model_playbook.v1"  # how to write for each image model (decision C); the cards are per job
# The planner's model and effort (owner, 2026-12-06: Opus 5.5 at medium), unless config.json's director block names others
# (sizePlanModel, sizePlanEffort). Opus 5.5 always thinks; its thinking counts against PLAN_MAX_TOKENS.
PLAN_MODEL = "eu.anthropic.claude-opus-5-5"
PLAN_EFFORT = "medium"
EFFORTS = ("low", "medium", "high", "xhigh", "max")
# The planners a person may choose for a set (owner 2026-12-06, decision A): an allow-list. config.json's director block
# may change a planner's model (sizePlanModel, fableModel) and the Fable project (fableProject), never add one; any other
# value is refused before a call. Fable on Bedrock is offered on the global cross-region profile only (no eu. id).
PLANNERS = ("opus", "fable")
FABLE_MODEL = "global.anthropic.claude-fable-5-2"
FABLE_EFFORT = "medium"
# Every Fable request on Bedrock names the owner's Bedrock project; without it Bedrock answers 400 "data retention mode
# 'default' is not available for this model". An identifier, not a secret (config director.fableProject overrides it).
PROJECT_HEADER = "X-Amzn-Bedrock-ProjectIdentifier"
FABLE_PROJECT = "proj_eu6ovs7konpcx6hbbxir"
PLANNER_WORDS = {"opus": "Opus 5.5", "fable": "Fable 5.2"}
# A failed Fable call falls back to Opus only with at least this much of the Lambda's room left (an Opus plan of two sizes
# took 19-30 s); with less, the sizes go to the rules, said plainly.
FALLBACK_MIN_S = 20.0
# One size a call (UAT 2026-12-07: two sizes with the layer stack took 35.7-45 s a call, one timed out at 45 s): the answer
# for one size is a few hundred tokens after medium thinking. Measured with scripts/size_plan_try.py --stack on the
# Kestrel poster split into layers (probe B; Opus 5.5 medium, Bedrock eu-west-1, 2026-12-07): before the compact answer a
# 96-sheet took 2,384 output tokens with its thinking (32.7 s) and a 728x90 2,610 (38.3 s); after it 1,731 (25.5 s) and
# 1,394 (20.2 s). 4000 leaves room for a stack of 13 layers and stops a runaway answer before it outruns the request.
PLAN_MAX_TOKENS = 4000
# Sizes per plan job: the web sends each channel in chunks of this many, in parallel (web PLAN_CHUNK). Measured on Opus
# 5.5 at medium with scripts/size_plan_try.py (2026-12-06, Bedrock eu-west-1): a finished poster took 19-24 s for one
# size, 22-30 s for two, 33-43 s for three and 44-70 s for six, against PLAN_S 45; a photograph 14-21 s for one or two,
# 27-31 s for three, 28-38 s for six. Two keeps the busiest master about 15 s inside PLAN_S.
MAX_SIZES = 2
JOB_MAX = 6           # what one plan job may carry (relay-api input.resize.sizes maxItems): an older web sent six
PLAN_S = 45.0         # one try of up to this, inside the relay Lambda's 60 s
ROOM_S = 52.0         # the room with no request room given (the local server, the tests): the 60 s Lambda's
# Owner, UAT 2026-12-07 (size_plan took 35.7 s, 44.0 s and 45.0 s a call; one hit APITimeoutError and its size fell to the
# rules): each size of a job is planned in its own call, the calls run together in threads inside the plan step, and every
# call has until the request's deadline (the service's request clock: the Lambda's own remaining time, else ROOM_S from the
# plan's start) less SETTLE_S for
# the relay to settle and save the plan. A size whose call still fails gets the rules, saying why; the others keep
# Claude's plan. Never fewer than MIN_CALL_S a call (a deadline already gone fails at once, plainly).
SETTLE_S = 3.0
MIN_CALL_S = 5.0
MASTER_PX = 640       # the master's longer side as Claude sees it: enough to place a subject, a product and the layers
# The reference pictures linked to the set, for Claude to look at besides the master (decision B): at most PICTURES_MAX,
# each at most PICTURE_PX on its longer side (about 350 input tokens each, so four add about 1,400 to a call of 6-18k:
# a few hundred milliseconds of reading against 19-30 s of thinking and writing, so a call keeps two sizes).
PICTURES_MAX = 4
PICTURE_PX = 512
PICTURES_BUDGET_S = 6.0  # fetched together (pictures.py), within the cards' budget
WORDS_MAX = 600
SCENE_MAX = 600
LAYER_WORDS_MAX = 160  # a lettering layer's words as the planner reads them (the small print need not ride whole)
# What the model may answer is looser than what the relay keeps (an answer over a limit is a whole second call, about as
# long as the first, on Opus at medium): the relay cuts words at a sentence within WORDS_MAX (fit_words).
ANSWER_MAX = 1200
LINE_TEXT_MAX = 120   # a size's own line (Redo with words asked for words on it): the type engine lays it
COPY_MAX = 200        # the master's own headline and each supporting line as read (document format_set.copy.line)
SUPPORT_MAX = 6
LEGAL_MAX = 600
PAID = ("extend", "regenerate")
ANCHORS = ("top-left", "top", "top-right", "left", "centre", "right", "bottom-left", "bottom", "bottom-right")
_COMMENT = re.compile(r"\A\s*<!--.*?-->\s*", re.S)

# What the planner is told about each redraw model, in our own words (contracts/image-model-guide.json, each card's
# about): Runway's model guide (docs.dev.runwayml.com/guides/models.md, public) for what each is for and the shapes it
# draws, and our live checks (features/art-director.clan, build log; UAT 2026-12-06) for what we have seen. Each note says
# the model's real limits, so Claude weighs the crop against the risk to the product per size, never defaulting to the
# one we have seen most (UAT 2026-12-06: Gemini 3 Pro for every size cut 41% off a 4:1 and 71% off an 8:1). A model with
# no note is offered with its ratios alone.
# The guide's loader and the fields of a card Claude reads live in model_cards.py (features/claude-layer.clan), shared with
# Dex and the edit planner; model_guide stays this module's name for it (formats.py reads it; the tests replace it).
model_guide = model_cards.image_guide


MODEL_NOTES = {m: c["about"] for m, c in (model_guide().get("models") or {}).items() if c.get("about")}
# What of a card goes to Claude: never its sources (they stay in the file) nor the relay's own wrapping.
CARD_SENT = model_cards.IMAGE_SENT


def card_for(model: str) -> dict | None:
    """One model's card as the planner reads it, or None when the guide has none."""
    return model_cards.cut((model_guide().get("models") or {}).get(model), CARD_SENT)


class UnknownPlanner(ValueError):
    """A planner not on the allow-list (PLANNERS): refused before any call."""


def planner_route(choice: str | None, director: dict | None = None) -> dict:
    """The planner a set asked for, as a call: {planner, model, effort, headers}. `choice`: input.resize.planner, else
    config director.sizePlanner, else opus. Raises UnknownPlanner for anything not on PLANNERS."""
    d = director or {}
    name = choice or d.get("sizePlanner") or "opus"
    if name not in PLANNERS:
        raise UnknownPlanner(f"the planner {name!r} is not one of {', '.join(PLANNERS)}")
    effort = d.get("sizePlanEffort") if d.get("sizePlanEffort") in EFFORTS else None
    if name == "fable":
        return {"planner": "fable", "model": d.get("fableModel") or FABLE_MODEL, "effort": effort or FABLE_EFFORT,
                "headers": {PROJECT_HEADER: d.get("fableProject") or FABLE_PROJECT}}
    return {"planner": "opus", "model": d.get("sizePlanModel") or PLAN_MODEL, "effort": effort or PLAN_EFFORT, "headers": {}}


METHOD_WORDS = {
    "crop": "Cropped from the master round what must stay, inside the safe area.",
    "layout": "The master sits in a panel on the brand colour, with the type beside it.",
    "extend": "The master is kept exactly and new picture is drawn round its edges to fill the shape.",
    "regenerate": "The scene is drawn again at this shape from the master, so nothing important is cut off.",
    "relayout": "Re-laid from the master's layers: each kept exactly and fitted whole in the size, on the master's background "
                "scaled to cover it.",
}
BACKGROUNDS = ("cover", "regenerate", "extend", "plain")
# A relaid size's plain background (UAT 2026-12-07: a 728x90 planned on "a plain cream background" showed the kitchen,
# because cover was the only free choice): one flat colour, free, the master's background layer hidden on the size.
_HEX = re.compile(r"\A#[0-9A-Fa-f]{6}\Z")
SMALL_SAID = "The {name} is too small to read on this size; set it as type or hide it."


def output_schema() -> dict:
    """What the model answers: one plan per size it was given."""
    box = {"type": "object", "properties": {k: {"type": "number", "minimum": 0, "maximum": 1} for k in "xywh"},
           "required": list("xywh"), "additionalProperties": False}
    words = {"type": "string", "maxLength": ANSWER_MAX}
    return {
        "type": "object",
        "properties": {
            # First: what the master says, read before any size is planned (owner, UAT 2026-12-06).
            "masterCopy": {"type": "object", "properties": {
                "designed": {"type": "boolean"},
                "line": words,
                "support": {"type": "array", "maxItems": 40, "items": words},  # the relay keeps SUPPORT_MAX
                "legal": {"type": "string", "maxLength": ANSWER_MAX},
            }, "required": ["designed"], "additionalProperties": False},
            "sizes": {"type": "array", "maxItems": JOB_MAX, "items": {
                "type": "object",
                "properties": {
                    "sizeId": {"type": "string"},
                    "method": {"enum": ["crop", "layout", "extend", "regenerate", "relayout"]},
                    "model": {"type": "string", "maxLength": 120},
                    "scene": {"type": "string", "maxLength": ANSWER_MAX},
                    "line": box,
                    "logo": box,
                    "product": {"type": "object", "properties": {"anchor": {"enum": list(ANCHORS)},
                                                                 "scale": {"type": "number", "minimum": 0.05, "maximum": 1}},
                                "required": ["anchor", "scale"], "additionalProperties": False},
                    "words": {"type": "string", "maxLength": ANSWER_MAX},
                    "lineText": {"type": "string", "maxLength": LINE_TEXT_MAX},
                    # the set's legal left off this size (UAT 2026-12-07: a 96-sheet planned without its small print had it laid)
                    "legalOff": {"type": "boolean"},
                    # method relayout (size_plan.v5): where each layer goes in 0-1 of the size, the background, the lettering too small
                    "relayout": {"type": "object", "properties": {
                        "layers": {"type": "array", "maxItems": 25, "items": {"type": "object", "properties": {
                            "layer": {"type": "string", "maxLength": 40},
                            **{k: {"type": "number", "minimum": -1, "maximum": 2} for k in "xywh"},
                            "hidden": {"type": "boolean"}}, "required": ["layer"], "additionalProperties": False}},
                        # the layers taken off this size, by id (compact: UAT 2026-12-07, round 2)
                        "hide": {"type": "array", "maxItems": 25, "items": {"type": "string", "maxLength": 40}},
                        "background": {"type": "object", "properties": {"method": {"enum": list(BACKGROUNDS)}, "scene": words,
                                                                         "colour": {"type": "string", "maxLength": 7}},
                                       "required": ["method"], "additionalProperties": False},
                        "small": {"type": "array", "maxItems": 24, "items": {"type": "string", "maxLength": 40}},
                    }, "required": ["layers", "background"], "additionalProperties": False},
                },
                "required": ["sizeId", "method", "words"],
                "additionalProperties": False}},
            "rationale": {"type": "string", "maxLength": 2000},
        },
        "required": ["sizes"],
        "additionalProperties": False,
    }


# ── settling an answer ───────────────────────────────────────────────────────
def clamp_box(box: dict | None, safe: dict | None) -> dict | None:
    """A box in 0-1 of the size, moved and if need be shrunk to sit inside the safe area. None: nothing usable."""
    if not isinstance(box, dict):
        return None
    try:
        x, y, w, h = (float(box[k]) for k in "xywh")
    except (KeyError, TypeError, ValueError):
        return None
    s = safe or {"x": 0, "y": 0, "w": 1, "h": 1}
    sx, sy, sw, sh = float(s["x"]), float(s["y"]), float(s["w"]), float(s["h"])
    w, h = min(max(w, 0.0), sw), min(max(h, 0.0), sh)
    if w < 0.01 or h < 0.01:
        return None
    x = min(max(x, sx), sx + sw - w)
    y = min(max(y, sy), sy + sh - h)
    return {"x": round(x, 4), "y": round(y, 4), "w": round(w, 4), "h": round(h, 4)}


PREVIEW_TIERS = (None, "1K", "1.5K", "2K")  # the preview is at most 2048 px; Export at full size upscales
_SHAPE = re.compile(r"^[0-9]+:[0-9]+$")


def sheet_ratios(sheet: dict, model: str) -> list[str]:
    """The shapes a sheet's model draws at the preview's tiers (never auto or auto_<tier>: those are not a shape)."""
    return [r["ratio"] for r in ((sheet.get("models") or {}).get(model) or {}).get("ratios") or []
            if _SHAPE.match(r.get("ratio") or "") and r.get("tier") in PREVIEW_TIERS]


def fit(model_ratios: list[str], delivery: dict) -> dict | None:
    """How `model` draws a size: its nearest ratio, and the share of the picture a crop to the size then takes off
    (0: drawn at the size's shape). The relay draws at that ratio and crops (Relay._resize_ratio, _land_resize)."""
    if not model_ratios:
        return None
    want = math.log(delivery["width"] / delivery["height"])
    best = min(model_ratios, key=lambda r: (round(abs(math.log(int(r.split(":")[0]) / int(r.split(":")[1])) - want), 6),
                                            -int(r.split(":")[0]) * int(r.split(":")[1])))
    w, h = (int(x) for x in best.split(":"))
    have = w / h
    size = delivery["width"] / delivery["height"]
    return {"ratio": best, "cropped": round(1 - min(have / size, size / have), 2)}


def rules_plan(size: dict, models: dict[str, list[str]], note: str | None = None, ratios: dict[str, list[str]] | None = None,
               has_line: bool = True, stack: dict | None = None) -> dict:
    """The rules for one size: the rule's method (regenerate for a new size), the house layout (no boxes), and for a paid
    method the sheet's first model for it: Gemini 3 Pro for a redraw (owner, 2026-12-06: quality first, never a model
    picked by its ratios alone; Claude picks per size when it plans). `ratios` is kept for the callers' shape."""
    method = rule_method(size, stack)
    out = {"sizeId": size["sizeId"], "method": method,
           "words": f"{METHOD_WORDS.get(method, 'Made by the house rules for this shape.')} "
                    f"{'The line and the logo are set' if has_line else 'The logo is set'} by the house layout for this "
                    f"shape.{'' if has_line else ' ' + NO_LINE}{(' ' + note) if note else ''}"[:WORDS_MAX]}
    if method in PAID and models.get(method):
        out["model"] = models[method][0]
    if method == "relayout":  # the stack fitted whole, the background covering (layercompose's rule)
        out["relayout"], said = settle_relayout(size, None, stack, models, out["words"])
        if said:
            out["words"] = f"{fit_words(out['words'], WORDS_MAX - len(' '.join(said)) - 1)} {' '.join(said)}"
    return out


def rule_method(size: dict, stack: dict | None) -> str:
    """The rule's method for a size: its own, else the first it can run; relayout only with a stack to lay out."""
    can = [m for m in size["methods"] if m != "relayout" or stack]
    if size["rule"] in can:
        return size["rule"]
    return can[0] if can else "crop"


def _fitted(layer_box: dict, x: float, y: float, w: float, h: float) -> dict:
    """The layer's own shape, as large as fits in the box (x, y, w, h), centred: a layer is never stretched."""
    k = min(w / layer_box["w"], h / layer_box["h"])
    fw, fh = layer_box["w"] * k, layer_box["h"] * k
    return {"x": round(x + (w - fw) / 2, 2), "y": round(y + (h - fh) / 2, 2), "w": round(fw, 2), "h": round(fh, 2)}


# Frame-cut layers (owner 2026-12-07: a 160x600 re-laid from a landscape showed a man cut flat across the head and the
# legs floating mid-banner): a pictorial layer whose box touches an edge of the master, within EDGE_TOL of that dimension,
# was cut by the master's frame there. On every relaid size it stays on the same edges (keep_cut_edges). Lettering and
# logos are left out: their boxes touch an edge only as padding (the small print's box often reaches the bottom).
EDGE_TOL = 0.005
CUT_KINDS = ("product", "person", "object", "graphic", "shadow")
EDGES = ("top", "bottom", "left", "right")
CUT_MOVED = 0.02  # Claude's box moved more than this share of the size by the rule: said in the words
CUT_SAID = "The {name} is cut by the master's frame, so it stays on the {edges} of this size."
CUT_SAID_MANY = "The layers cut by the master's frame stay on the edges it cut them on."


def cut_edges(layer: dict, stack: dict | None) -> list[str]:
    """The edges of the master's frame that cut a layer (top, bottom, left, right), [] for one inside it or not pictorial."""
    sw, sh = float((stack or {}).get("w") or 0), float((stack or {}).get("h") or 0)
    b = layer.get("box") or {}
    if layer.get("kind") not in CUT_KINDS or sw <= 0 or sh <= 0 or not b.get("w") or not b.get("h"):
        return []
    tx, ty = EDGE_TOL * sw, EDGE_TOL * sh
    touches = {"top": b["y"] <= ty, "bottom": b["y"] + b["h"] >= sh - ty,
               "left": b["x"] <= tx, "right": b["x"] + b["w"] >= sw - tx}
    return [e for e in EDGES if touches[e]]


def keep_cut_edges(box: dict, cut: list[str], W: float, H: float) -> dict:
    """A layer's box on a W x H size, kept on the edges the master's frame cut it on: cut on one side of an axis, moved to
    that edge; cut on both (top and bottom, or left and right), scaled round its middle, its shape kept, until it spans
    the size between them, then moved to cover them both. The other axis keeps its place. A box may run past the size on
    a cut side: both composers draw it clipped (layercompose.compose_image, web compose.ts)."""
    if not cut:
        return box
    x, y, w, h = (float(box[k]) for k in "xywh")
    k = 1.0
    if "top" in cut and "bottom" in cut:
        k = max(k, H / h)
    if "left" in cut and "right" in cut:
        k = max(k, W / w)
    if k > 1:
        cx, cy = x + w / 2, y + h / 2
        w, h = w * k, h * k
        x, y = cx - w / 2, cy - h / 2
    if "top" in cut and "bottom" in cut:
        y = min(0.0, max(H - h, y))
    elif "top" in cut:
        y = 0.0
    elif "bottom" in cut:
        y = H - h
    if "left" in cut and "right" in cut:
        x = min(0.0, max(W - w, x))
    elif "left" in cut:
        x = 0.0
    elif "right" in cut:
        x = W - w
    return {"x": round(x, 2), "y": round(y, 2), "w": round(w, 2), "h": round(h, 2)}


def _edges_words(cut: list[str]) -> str:
    names = [e for e in EDGES if e in cut]
    return (" and ".join(names) if len(names) <= 2 else ", ".join(names[:-1]) + " and " + names[-1]) + \
        (" edges" if len(names) > 1 else " edge")


def settle_relayout(size: dict, answer: dict | None, stack: dict | None, models: dict[str, list[str]], words: str,
                    ) -> tuple[dict, list[str]]:
    """Claude's relayout of one size made safe (or the rule's, with no answer): each placed layer is one of the stack's,
    never the background, fitted in its box at its own shape and turned into the size's delivery pixels, its middle kept
    on the size; the background's method one the agency can run (extend only where it reaches the shape); the lettering
    too small here, Claude's and the rule's (relayout.small_text). A layer the master's frame cuts (cut_edges) stays on
    those edges of the size, Claude's box or the rule's (keep_cut_edges). Returns (relayoutPlan, sentences to add to the
    words)."""
    W, H = int(size["delivery"]["width"]), int(size["delivery"]["height"])
    by_id = {x["id"]: x for x in relayout.layers_of(stack or {})}
    placed: dict = {}
    moved: list[tuple[dict, list[str]]] = []  # Claude's boxes the edge rule moved far enough to say
    for lid in ((answer or {}).get("hide") or [])[:25]:
        layer = by_id.get(lid) if isinstance(lid, str) else None
        if layer and layer["kind"] != "background":
            placed[layer["id"]] = {"hidden": True}
    for item in ((answer or {}).get("layers") or [])[:25]:
        if not isinstance(item, dict):
            continue
        layer = by_id.get(item.get("layer"))
        if not layer or layer["kind"] == "background" or layer["id"] in placed:
            continue
        if item.get("hidden") is True:
            placed[layer["id"]] = {"hidden": True}
            continue
        try:
            x, y, w, h = (float(item[k]) for k in "xywh")
        except (KeyError, TypeError, ValueError):
            continue
        if w < 0.005 or h < 0.005 or layer["box"]["w"] <= 0 or layer["box"]["h"] <= 0:
            continue
        box = _fitted(layer["box"], x * W, y * H, w * W, h * H)
        cx = min(max(box["x"] + box["w"] / 2, 0), W)
        cy = min(max(box["y"] + box["h"] / 2, 0), H)
        box["x"], box["y"] = round(cx - box["w"] / 2, 2), round(cy - box["h"] / 2, 2)
        cut = cut_edges(layer, stack)
        if cut:
            kept = keep_cut_edges(box, cut, W, H)
            if max(abs(kept["x"] - box["x"]) / W, abs(kept["y"] - box["y"]) / H, abs(kept["h"] - box["h"]) / H) > CUT_MOVED:
                moved.append((layer, cut))
            box = kept
        placed[layer["id"]] = {"box": box}
    # A cut layer the size does not place goes by the rule (contain), kept on its edges too.
    for layer in by_id.values():
        if layer["id"] in placed or not layer["visible"] or len(placed) >= 24:
            continue
        cut = cut_edges(layer, stack)
        if cut:
            placed[layer["id"]] = {"box": keep_cut_edges(relayout.rule_box(stack, layer, {"w": W, "h": H}), cut, W, H)}
    bg = (answer or {}).get("background") or {}
    method = bg.get("method") if bg.get("method") in BACKGROUNDS else "cover"
    sw, sh = int((stack or {}).get("w") or 1), int((stack or {}).get("h") or 1)
    if method == "extend" and (not models.get("extend") or not _extend_reaches(sw, sh, W, H)):
        method = "regenerate"
    if method in PAID and not models.get(method):
        method = "cover"
    if method == "plain" and not _HEX.match(str(bg.get("colour") or "")):
        method = "cover"  # a plain background with no colour to lay: the rule's
    background: dict = {"method": method}
    if method == "plain":
        background["colour"] = str(bg["colour"]).upper()
        for x in by_id.values():  # the master's background is not drawn under the plain colour
            if x["kind"] == "background" and x["id"] not in placed and len(placed) < 24:
                placed[x["id"]] = {"hidden": True}
    if method in PAID:
        import formats
        scene = formats.scene_clause(bg.get("scene"))
        if scene:
            background["scene"] = scene[:SCENE_MAX]
    cap_min = (sizeguide.for_size(size) or {}).get("lineCapMin", 0)
    shown = {k: v for k, v in by_id.items() if v["kind"] == "text" and v["visible"] and not (placed.get(k) or {}).get("hidden")}
    small = [x for x in dict.fromkeys((answer or {}).get("small") or []) if x in shown]
    if stack:
        small += [x for x in relayout.small_text(stack, {"layers": placed}, {"w": W, "h": H}, cap_min) if x not in small]
    out: dict = {"layers": placed, "background": background}
    said: list[str] = []
    if moved and "cut by the master" not in (words or "").lower():
        said.append(CUT_SAID.format(name=moved[0][0]["name"].lower(), edges=_edges_words(moved[0][1]))
                    if len(moved) == 1 else CUT_SAID_MANY)
    if small:
        out["small"] = small[:24]
        if "too small" not in (words or "").lower():
            said.append(SMALL_SAID.format(name=by_id[small[0]]["name"].lower() if len(small) == 1 else "lettering"))
    return out, said


def _extend_reaches(mw: int, mh: int, aw: int, ah: int) -> bool:
    import formats
    return formats.extend_fits(mw, mh, aw, ah)


# A plan's words that say a line is set: never true when the size has no line to set (UAT 2026-12-06: "Add text ... in
# bold" was not drawn, yet the plan said the line was placed).
_SAYS_LINE = re.compile(r"\b(line|headline|text|words?|copy|tagline|slogan)\b[^.]*\b(set|sits?|placed|added|goes|runs|reads|laid|"
                        r"in bold|across|along|top|bottom)\b|\b(set|placed|added|laid)\b[^.]*\b(line|headline|text|copy)\b", re.I)
NO_LINE = "No line is set on this size: the set has no line yet (add one under Words on every size, or ask for the words here)."


_SENTENCE_END = re.compile(r"[.!?](?=\s|$)")


def fit_words(text: str, limit: int = WORDS_MAX) -> str:
    """`text` on one line, at most `limit` characters, cut after its last whole sentence that fits (else at a word)."""
    text = " ".join(str(text).split())
    if len(text) <= limit:
        return text
    head = text[:limit + 1]
    ends = [m.end() for m in _SENTENCE_END.finditer(head) if m.end() <= limit]
    if ends and ends[-1] >= limit // 3:
        return head[:ends[-1]]
    cut = head[:limit - 1].rsplit(" ", 1)[0].rstrip(",;: ")
    return cut + "…"


def honest_words(words: str, has_line: bool) -> str:
    """The plan's words, with a correction when they say a line is set on a size that has none."""
    if has_line or NO_LINE in words or not _SAYS_LINE.search(words):
        return words
    return f"{fit_words(words, WORDS_MAX - len(NO_LINE) - 1)} {NO_LINE}"


def line_text(value, notes: str | None) -> str | None:
    """The size's own line, kept only when the person's words on this size asked for it: one line of plain text."""
    if not notes or not isinstance(value, str):
        return None
    text = " ".join(value.replace("@", "").split()).strip(" \"'“”‘’")
    return text[:LINE_TEXT_MAX] or None


def grow_box(box: dict, min_h: float, safe: dict | None) -> tuple[dict, bool]:
    """`box` made at least `min_h` tall (round its middle), kept inside the safe area. False: the safe area is too short."""
    s = safe or {"x": 0, "y": 0, "w": 1, "h": 1}
    if box["h"] + 1e-6 >= min_h:
        return box, True
    h = min(min_h, float(s["h"]))
    grown = clamp_box({**box, "y": box["y"] + box["h"] / 2 - h / 2, "h": h}, safe) or box
    return grown, h + 1e-6 >= min_h


def guide_notes(size: dict, entry: dict | None, boxes: dict, line: str | None) -> tuple[dict, list[str]]:
    """The plan's boxes held to the size's guide: the line's box at least one line at the least cap height for its read
    distance, the logo's at least the least logo. What cannot be met, and a line over the copy budget, said in words."""
    said: list[str] = []
    if not entry:
        return boxes, said
    out = dict(boxes)
    if "line" in out:
        out["line"], ok = grow_box(out["line"], sizeguide.line_min_h(entry), size.get("safe"))
        if not ok:
            said.append("The safe area is too short for the line at the size it needs to read here.")
    if "logo" in out:
        out["logo"], ok = grow_box(out["logo"], sizeguide.logo_min_h(entry, size["delivery"]), size.get("safe"))
        if not ok:
            said.append("The safe area is too short for the logo at the size it needs here.")
    n, budget = sizeguide.words_in(line), entry.get("copyMaxWords")
    if line and budget and n > budget:
        said.append(f"The line has {n} words; this size reads best with {budget} or fewer.")
    return out, said


def _one_line(value, limit: int) -> str:
    return fit_words(" ".join(value.replace("@", "").split()).strip(" \"'“”‘’"), limit) if isinstance(value, str) else ""


def master_copy(answer: dict) -> dict | None:
    """The master's own words as the planner read them, kept only when it says the master is a finished design with a
    headline: {line, support?, legal?}, each one line of plain text. None otherwise."""
    mc = answer.get("masterCopy")
    if not isinstance(mc, dict) or mc.get("designed") is not True:
        return None
    line = _one_line(mc.get("line"), COPY_MAX)
    if not line:
        return None
    out: dict = {"line": line}
    support = [t for t in (_one_line(x, COPY_MAX) for x in (mc.get("support") or [])[:SUPPORT_MAX]) if t]
    if support:
        out["support"] = support
    legal = _one_line(mc.get("legal"), LEGAL_MAX)
    if legal:
        out["legal"] = legal
    return out


def settle(sizes: list[dict], answer: dict, models: dict[str, list[str]], ratios: dict[str, list[str]] | None = None,
           copy: dict | None = None, notes: dict | None = None, stack: dict | None = None) -> list[dict]:
    """The planner's answer made safe for every size asked for, in their order: one the answer left out gets the rules.
    A redraw keeps the model Claude picked when the sheet has it for the method (no ratio rule moves it). `notes`: the
    person's words on one size ({sizeId, words}), the only size that may get its own line text."""
    import formats
    given = {s.get("sizeId"): s for s in answer.get("sizes") or [] if isinstance(s, dict)}
    # The set's line, or the master's own headline, which the web lays when the set has none (master_copy).
    set_line = bool(((copy or {}).get("line") or "").strip()) or bool(master_copy(answer))
    out = []
    for size in sizes:
        a = given.get(size["sizeId"])
        if not a or not str(a.get("words") or "").strip():
            out.append(rules_plan(size, models, ratios=ratios, has_line=set_line, stack=stack))
            continue
        method = a.get("method") if a.get("method") in size["methods"] else rule_method(size, stack)
        if method == "relayout" and not stack:
            method = rule_method(size, None)  # nothing to lay out: the rule's other method
        if method in PAID and not models.get(method) and method != size["rule"]:
            method = rule_method(size, stack)  # a paid method the agency has no model for: the rule's
        asked = (notes or {}).get("words") if (notes or {}).get("sizeId") == size["sizeId"] else None
        text = line_text(a.get("lineText"), asked)
        words = honest_words(fit_words(a["words"]), set_line or bool(text))
        plan: dict = {"sizeId": size["sizeId"], "method": method, "words": words}
        if text:
            plan["lineText"] = text
        if a.get("legalOff") is True and ((copy or {}).get("legal") or (master_copy(answer) or {}).get("legal")):
            plan["legalOff"] = True  # the plan left the set's legal off this size: the web does not lay it
        if method in PAID:
            allowed = models.get(method) or []
            if a.get("model") in allowed:
                plan["model"] = a["model"]  # Claude's pick for quality, kept (owner, 2026-12-06)
            elif allowed:
                plan["model"] = allowed[0]
            scene = formats.scene_clause(a.get("scene"))
            if scene:
                plan["scene"] = scene[:SCENE_MAX]
        if method == "relayout":
            plan["relayout"], said_small = settle_relayout(size, a.get("relayout") if isinstance(a.get("relayout"), dict) else None,
                                                           stack, models, plan["words"])
            bg = plan["relayout"]["background"]["method"]
            if bg in PAID:  # the background's redraw runs on Claude's pick when the sheet has it for that method
                allowed = models.get(bg) or []
                plan["model"] = a["model"] if a.get("model") in allowed else allowed[0]
            if said_small:
                extra = " ".join(said_small)
                plan["words"] = f"{fit_words(plan['words'], WORDS_MAX - len(extra) - 1)} {extra}"
        boxes = {k: b for k in ("line", "logo") if (b := clamp_box(a.get(k), size.get("safe")))}
        # The size's guide (sizeguide.py): boxes grown to what reads at its distance; what cannot be met is said.
        boxes, said = guide_notes(size, sizeguide.for_size(size), boxes,
                                  text or (copy or {}).get("line") or (master_copy(answer) or {}).get("line"))
        said = [s for s in said if s not in plan["words"]]
        if said:
            extra = " ".join(said)
            plan["words"] = f"{fit_words(plan['words'], WORDS_MAX - len(extra) - 1)} {extra}"
        if boxes:
            plan["boxes"] = boxes
        p = a.get("product")
        if method != "relayout" and isinstance(p, dict) and p.get("anchor") in ANCHORS and isinstance(p.get("scale"), (int, float)):
            plan["product"] = {"anchor": p["anchor"], "scale": round(min(1.0, max(0.05, float(p["scale"]))), 3)}
        out.append(plan)
    return out


def model_offer(model: str, model_ratios: list[str], delivery: dict) -> dict:
    """One model as the planner is offered it for one size: what we know of it, and how it would draw this size."""
    out: dict = {"model": model}
    if MODEL_NOTES.get(model) and not card_for(model):  # a card carries its about (modelGuide): said once
        out["about"] = MODEL_NOTES[model]
    f = fit(model_ratios, delivery)
    if f:
        out["drawsAt"] = f["ratio"]
        out["cropped"] = f["cropped"]
    return out


# ── the planners ─────────────────────────────────────────────────────────────
class PassthroughPlanner:
    """No model: today's rules, said in plain words (the local relay; Claude off; the kill switch; a failed call)."""

    model = "passthrough"
    prompt_version = PROMPT_VERSION
    by = "rules"

    def plan(self, req: dict, fetch=None, models: dict[str, list[str]] | None = None, note: str | None = None,
             ratios: dict[str, list[str]] | None = None) -> dict:
        rz = req["input"]["resize"]
        line = ((rz.get("copy") or {}).get("line") or "").strip()
        out = []
        for s in rz["sizes"]:
            plan = rules_plan(s, models or {}, note, ratios, bool(line), rz.get("stack"))
            _, said = guide_notes(s, sizeguide.for_size(s), {}, line)  # a line over this size's budget is said
            if said:
                extra = " ".join(said)
                plan["words"] = f"{fit_words(plan['words'], WORDS_MAX - len(extra) - 1)} {extra}"
            out.append(plan)
        return {"sizes": out,
                "rationale": "rules: no model; each size made by the house rules for its shape."}


class SizePlanner:
    """Claude on the director's model port: looks at the master, plans each size. Its model and effort are PLAN_MODEL and
    PLAN_EFFORT unless given here or by config.json (use_config), or by the planner the set asked for (plan's `route`,
    planner_route); the port's own route never picks them."""

    prompt_version = PROMPT_VERSION
    by = "claude"

    def __init__(self, port, prompt_dir: Path = PROMPTS, prompt_version: str = PROMPT_VERSION, model: str | None = None,
                 effort: str | None = None, max_tokens: int = PLAN_MAX_TOKENS, clock=time.monotonic):
        self.port = port
        self.prompt_version = prompt_version
        self.defaults = (model or PLAN_MODEL, effort or PLAN_EFFORT)
        self.plan_model, self.effort = self.defaults
        self.max_tokens = max_tokens
        self.clock = clock
        # The planner's instructions, then the craft skill it applies to every size, then how to write for each image
        # model (each without its source header).
        playbook = prompt_dir / f"{PLAYBOOK_VERSION}.md"
        self.system = (_COMMENT.sub("", (prompt_dir / f"{prompt_version}.md").read_text()).rstrip() + "\n\n"
                       + _COMMENT.sub("", (prompt_dir / f"{SKILL_VERSION}.md").read_text()).strip() + "\n"
                       + ("\n" + _COMMENT.sub("", playbook.read_text()).strip() + "\n" if playbook.exists() else ""))
        self.schema = output_schema()

    @property
    def model(self) -> str:
        return self.plan_model

    def use_config(self, director: dict | None) -> None:
        """config.json's director block: sizePlanModel and sizePlanEffort, when set; removing them comes back to the
        defaults this planner was built with."""
        d = director or {}
        model, effort = self.defaults
        self.plan_model = d.get("sizePlanModel") or model
        self.effort = d.get("sizePlanEffort") if d.get("sizePlanEffort") in EFFORTS else effort

    def _pictures(self, rz: dict, fetch, images: list[dict]) -> list[dict]:
        """The reference pictures linked to the set, after the master (decision B): each downscaled to PICTURE_PX and
        labelled with its place among the pictures Claude sees, its role and its name. One that cannot be read is left
        out. Appends to `images`."""
        return linked_pictures.labelled(rz.get("pictures") or [], fetch, PICTURES_MAX, PICTURE_PX, images,
                                        budget_s=PICTURES_BUDGET_S)

    def payload(self, req: dict, fetch, models: dict[str, list[str]], ratios: dict[str, list[str]] | None) -> tuple[dict, list[dict]]:
        """What Claude reads for one plan job, and the pictures attached (the master first)."""
        from cards import downscale

        inp = req["input"]
        rz = inp["resize"]
        images: list[dict] = []
        if fetch is not None and (inp.get("image") or {}).get("url"):
            try:
                media_type, data = downscale(fetch(inp["image"]["url"]), MASTER_PX)
                images.append({"media_type": media_type, "data": data})
            except Exception:
                pass  # the plan goes on from the words alone
        has_master = bool(images)
        pictures = self._pictures(rz, fetch, images)
        ms = rz["masterSize"]
        mw, mh = float(ms.get("w") or 1), float(ms.get("h") or 1)
        payload: dict = {
            "master": {"w": ms.get("w"), "h": ms.get("h"), "picture": 1 if has_master else None,
                       "protect": [{"role": b.get("role"), "label": b.get("label"),
                                    "x": round(b["x"] / mw, 3), "y": round(b["y"] / mh, 3), "w": round(b["w"] / mw, 3), "h": round(b["h"] / mh, 3)}
                                   for b in rz.get("protect") or [] if b.get("w") and b.get("h")]},
            "sizes": [{**{k: v for k, v in s.items() if k != "rule"}, "rule": s["rule"],
                       "models": {m: [model_offer(x, (ratios or {}).get(x, []), s["delivery"]) for x in models.get(m, [])]
                                  for m in _offered(s, rz.get("stack"))},
                       # only this job's sizes' entries (the guide stays small enough for the call)
                       **({"guide": g} if (g := sizeguide.for_size(s)) else {})} for s in rz["sizes"]],
        }
        if pictures:
            payload["pictures"] = pictures
        if rz.get("stack"):  # the master's layers (size_plan.v5; features/delayering.clan): Claude may re-lay a size from them
            payload["layers"] = layers_payload(rz["stack"])
        # The cards of the models this job may pick (decision C), once each: never the whole guide.
        offered = [x for s in payload["sizes"] for opts in s["models"].values() for x in (o["model"] for o in opts)]
        guide = {m: c for m in dict.fromkeys(offered) if (c := card_for(m))}
        if guide:
            payload["modelGuide"] = guide
        if rz.get("copy"):
            payload["copy"] = rz["copy"]
        if rz.get("notes"):
            payload["notes"] = {"sizeId": rz["sizes"][0]["sizeId"], "words": rz["notes"]}
        briefed = briefs.for_op("resize", {"brief": inp.get("brief")} if inp.get("brief") else {})
        if briefed.get("brief"):
            payload["brief"] = briefed["brief"]
        ctx = job_context.for_op("resize", {"context": inp.get("context")} if inp.get("context") else {})
        if ctx.get("context"):
            payload["context"] = ctx["context"]
        return payload, images

    def _call(self, req: dict, payload: dict, images: list[dict], route: dict, room_s: float) -> tuple[dict, dict]:
        """One plan call on `route`, with a timeout of `room_s` (never less than MIN_CALL_S): the answer, and what it
        spent. A failure carries what it spent (e.usage)."""
        from director.model import Usage

        usage = Usage()
        port = call_port(self.port, room_s)
        try:
            answer = port.call(PURPOSE, self.system, payload, self.schema, usage=usage,
                               attribution=req.get("jobId", PURPOSE), images=images or None, vision=bool(images),
                               model=route["model"], max_tokens=self.max_tokens, effort=route["effort"],
                               **({"headers": dict(route["headers"])} if route.get("headers") else {}))
        except Exception as e:
            # What Claude spent before it failed is still this job's cost (as the cut plan's, F21).
            e.usage = {"input_tokens": getattr(usage, "input_tokens", 0), "output_tokens": getattr(usage, "output_tokens", 0)}
            e.model = route["model"]
            raise
        return answer, {"input_tokens": getattr(usage, "input_tokens", 0), "output_tokens": getattr(usage, "output_tokens", 0)}

    def _one(self, req: dict, payload: dict, images: list[dict], route: dict, director: dict | None, deadline: float) -> dict:
        """One size's call, inside the shared deadline: {answer, spend, used, note} or {error, spend, note}. A Fable call
        that fails is made again on Opus when FALLBACK_MIN_S is left before the deadline. Never raises."""
        spend: list[tuple[dict, str]] = []
        left = deadline - self.clock() - SETTLE_S
        try:
            answer, spent = self._call(req, payload, images, route, left)
            spend.append((spent, route["model"]))
            return {"answer": answer, "spend": spend, "used": route, "note": None}
        except Exception as e:
            spend.append((getattr(e, "usage", None) or {}, route["model"]))
            first = e
        left = deadline - self.clock() - SETTLE_S
        if route["planner"] != "fable" or left < FALLBACK_MIN_S:
            note = (f"{PLANNER_WORDS['fable']} could not answer ({type(first).__name__}), so this size is made by the house "
                    "rules." if route["planner"] == "fable" else
                    f"The Producer could not plan this size in time ({type(first).__name__}), so it is made by the house rules.")
            return {"error": first, "spend": spend, "note": note}
        used = planner_route("opus", director)
        log.warning("size plan %s: Fable failed (%s); planning on Opus", req.get("jobId"), type(first).__name__)
        try:
            answer, spent = self._call(req, payload, images, used, left)
        except Exception as e2:
            spend.append((getattr(e2, "usage", None) or {}, used["model"]))
            return {"error": e2, "spend": spend,
                    "note": f"Neither {PLANNER_WORDS['fable']} nor {PLANNER_WORDS['opus']} could answer "
                            f"({type(e2).__name__}), so this size is made by the house rules."}
        spend.append((spent, used["model"]))
        return {"answer": answer, "spend": spend, "used": used,
                "note": f"Planned on {PLANNER_WORDS['opus']}: {PLANNER_WORDS['fable']} could not answer ({type(first).__name__})."}

    def plan(self, req: dict, fetch=None, models: dict[str, list[str]] | None = None, ratios: dict[str, list[str]] | None = None,
             route: dict | None = None, director: dict | None = None, room_s: float | None = None) -> dict:
        """`route`: the planner the set asked for (planner_route); absent, this planner's own model and effort (Opus).
        `room_s`: what is left of the request's room (the service's request clock, from the Lambda's own remaining time);
        absent, ROOM_S from now.
        Each size is planned in its own call, the calls together in threads, all inside one deadline (UAT 2026-12-07).
        A size whose call fails gets the rules, its words saying why; when every call fails, the failure is raised with
        what was spent (e.usage, e.spend) and the words (e.planner_note) for the rules."""
        import concurrent.futures as cf
        import contextvars

        started = self.clock()
        deadline = started + (ROOM_S if room_s is None else float(room_s))
        rz = req["input"]["resize"]
        sizes_in = rz["sizes"]
        models = models or {}
        route = route or {"planner": "opus", "model": self.plan_model, "effort": self.effort, "headers": {}}
        payload, images = self.payload(req, fetch, models, ratios)
        t0 = self.clock()
        jobs = [one_size(payload, i) for i in range(len(sizes_in))]
        results: list[dict | None] = [None] * len(jobs)
        if len(jobs) == 1:
            results[0] = self._one(req, jobs[0], images, route, director, deadline)
        else:
            pool = cf.ThreadPoolExecutor(max_workers=len(jobs), thread_name_prefix="size-plan")
            try:
                futures = {pool.submit(contextvars.copy_context().run, self._one, req, p, images, route, director, deadline): i
                           for i, p in enumerate(jobs)}
                done, _ = cf.wait(futures, timeout=max(0.0, deadline - self.clock()))
                for f in done:
                    results[futures[f]] = f.result()
            finally:
                pool.shutdown(wait=False)  # a call past the deadline is left to its own timeout, never waited on
        late = TimeoutError("no answer before the deadline")
        results = [r if r is not None else {"error": late, "spend": [],
                                            "note": "The Producer could not plan this size in time (TimeoutError), so it is made "
                                                    "by the house rules."} for r in results]
        spend = [x for r in results for x in r["spend"]]
        if all("error" in r for r in results):
            e = results[0]["error"]
            e.spend = spend
            e.planner_note = results[0]["note"]
            raise e
        notes = {"sizeId": sizes_in[0]["sizeId"], "words": rz["notes"]} if rz.get("notes") and len(sizes_in) == 1 else None
        has_master = (payload["master"].get("picture") == 1)
        answers = [r.get("answer") or {} for r in results]
        # The master's own words, read off the picture (never guessed from the words alone): the first size's that read them.
        read = next((c for a in answers if has_master and (c := master_copy(a))), None)
        set_copy = {"designed": True, **read} if read else None
        line = bool(((rz.get("copy") or {}).get("line") or "").strip()) or bool(read)
        sizes = []
        for size, r, a in zip(sizes_in, results, answers):
            if "error" in r:
                log.warning("size plan %s: size %s fell to the rules (%s)", req.get("jobId"), size["sizeId"], type(r["error"]).__name__)
                sizes.append(rules_plan(size, models, r["note"], ratios, line, rz.get("stack")))
                continue
            (p,) = settle([size], {**a, "masterCopy": set_copy}, models, ratios, rz.get("copy"), notes, rz.get("stack"))
            if r["note"]:
                p["words"] = f"{fit_words(p['words'], WORDS_MAX - len(r['note']) - 1)} {r['note']}"
            sizes.append(p)
        total = {"input_tokens": sum(int(u.get("input_tokens") or 0) for u, _ in spend),
                 "output_tokens": sum(int(u.get("output_tokens") or 0) for u, _ in spend)}
        used = next((r["used"] for r in results if r.get("used")), route)
        said = next((r["note"] for r in results if r.get("note")), None)
        rationale = " ".join(dict.fromkeys(str(a.get("rationale") or "").strip() for a in answers if a.get("rationale")))
        return {"sizes": sizes,
                **({"masterCopy": read} if read else {}),
                "rationale": ((f"{said} " if said else "") + rationale)[:2000],
                "_planner": {"asked": route["planner"], "used": used["planner"], **({"note": said[:300]} if said else {})},
                "_model": used["model"],
                "_spend": spend,
                "_latencyMs": round((self.clock() - t0) * 1000),
                "_usage": total}


def one_size(payload: dict, i: int) -> dict:
    """The job's payload for its i-th size alone: that size, the cards of its own models, the person's words when they
    are on it (they always are on the first size of a one-size job)."""
    size = payload["sizes"][i]
    out = {**payload, "sizes": [size]}
    mine = {o["model"] for opts in size.get("models", {}).values() for o in opts}
    if payload.get("modelGuide"):
        guide = {m: c for m, c in payload["modelGuide"].items() if m in mine}
        if guide:
            out["modelGuide"] = guide
        else:
            out.pop("modelGuide")
    if payload.get("notes") and payload["notes"].get("sizeId") != size.get("sizeId"):
        out.pop("notes")
    return out


def call_port(port, room_s: float):
    """The model port for one size's call: a timeout of `room_s` (never under MIN_CALL_S), no retry (a retry would run past
    the deadline). A port with no timeout of its own (a test double) is used as it is."""
    import copy

    from director.model import AnthropicWire
    base = getattr(port, "timeout", None)
    if not isinstance(base, (int, float)):
        return port
    out = copy.copy(port)
    out.timeout = max(MIN_CALL_S, float(room_s))
    wire = getattr(port, "wire", None)
    client = getattr(wire, "client", None)
    if isinstance(wire, AnthropicWire) and client is not None and hasattr(client, "with_options"):
        one = copy.copy(wire)
        one.client = client.with_options(max_retries=0)
        out.wire = one
    return out


def _offered(size: dict, stack: dict | None) -> list[str]:
    """The paid methods a size is offered models for: its own, and for a relayout the background's redraw and extend."""
    own = [m for m in size["methods"] if m in PAID]
    return own + [m for m in PAID if stack and "relayout" in size["methods"] and m not in own]


def layers_payload(stack: dict) -> list[dict]:
    """The master's layers as Claude reads them, bottom first: id, name, kind, box in 0-1 of the master, and for lettering
    its words and estimated cap height (a share of the master's height). Never a layer's pixels."""
    w, h = float(stack.get("w") or 1), float(stack.get("h") or 1)
    out = []
    for x in sorted(stack.get("layers") or [], key=lambda x: (x.get("rank") or "", x.get("id") or "")):
        b = x["box"]
        item = {"layer": x["id"], "name": x.get("name") or x["kind"], "kind": x["kind"],
                "box": {"x": round(b["x"] / w, 3), "y": round(b["y"] / h, 3), "w": round(b["w"] / w, 3), "h": round(b["h"] / h, 3)}}
        if x["kind"] != "background" and b["w"] > 0 and b["h"] > 0:
            item["aspect"] = round(b["w"] / b["h"], 2)  # its width over its height in pixels: a box at this shape fits it
        cut = cut_edges(x, stack)
        if cut:
            item["cut"] = cut  # the master's frame cuts it there: the relay keeps it on those edges of every size (v6)
        if x["kind"] == "text":
            if x.get("words"):
                item["words"] = str(x["words"])[:LAYER_WORDS_MAX]
            item["cap"] = round(relayout.lettering_cap(b["w"], b["h"], x.get("words")) / h, 4)
        if x.get("as_type"):
            item["asType"] = True
        if x.get("visible") is False:
            item["off"] = True
        out.append(item)
    return out


def make(director) -> PassthroughPlanner | SizePlanner:
    """The size planner on the director's model port, or the passthrough when the relay has no model."""
    inner = getattr(director, "director", director)
    port = getattr(inner, "port", None)
    return PassthroughPlanner() if port is None else SizePlanner(port)
