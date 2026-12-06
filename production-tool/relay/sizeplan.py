"""The size planner (features/art-director.clan, slice C): before the sizes of an Art Director set are made, Claude
looks at the master and plans each size of one channel (at most 6 per job): the method (only one the size can run),
the model for it (only one the agency's sheet has for that method), scene words for the image model, where the line,
the logo and the product go, and the plan in plain words for the Booth.

The shape is the film cutdown plan's (cutdowns.py ModelCutter): its own prompt file (size_plan.v1), the schema in
code, the master attached downscaled, one long try inside the Lambda's 60 s (ROOM_S), and a PassthroughPlanner that
answers with today's rules (no model; Claude off for the agency; flags.artDirectorPlan false; or the call failed).
The relay settles every answer: a method the size cannot run goes back to the rule's, a model not on the sheet for
the method goes, boxes are clamped into the safe area, and scene words that ask for type in the picture are cut
(formats.scene_clause). Claude writes scene words only; formats.py wraps them in its fixed rules.
"""

from __future__ import annotations

import math
import re
import time
from pathlib import Path

import brief as briefs
import job_context

PROMPT_VERSION = "size_plan.v1"  # a code constant like cutter.v2: SizePlanner(port, prompt_version=...) rolls back
PURPOSE = "size_plan"
PROMPTS = Path(__file__).parent / "prompts"
MAX_SIZES = 6         # sizes per plan job (one channel's; the web sends the chunks in parallel)
PLAN_S = 45.0         # one try of up to this, inside the relay Lambda's 60 s
ROOM_S = 52.0
MASTER_PX = 768       # the master's longer side as Claude sees it: enough to place a subject and a product
WORDS_MAX = 600
SCENE_MAX = 600
PAID = ("extend", "regenerate")
ANCHORS = ("top-left", "top", "top-right", "left", "centre", "right", "bottom-left", "bottom", "bottom-right")
_COMMENT = re.compile(r"\A\s*<!--.*?-->\s*", re.S)

METHOD_WORDS = {
    "crop": "Cropped from the master round what must stay, inside the safe area.",
    "layout": "The master sits in a panel on the brand colour, with the type beside it.",
    "extend": "The master is kept exactly and new picture is drawn round its edges to fill the shape.",
    "regenerate": "The scene is drawn again at this shape from the master, so nothing important is cut off.",
}


def output_schema() -> dict:
    """What the model answers: one plan per size it was given."""
    box = {"type": "object", "properties": {k: {"type": "number", "minimum": 0, "maximum": 1} for k in "xywh"},
           "required": list("xywh"), "additionalProperties": False}
    return {
        "type": "object",
        "properties": {
            "sizes": {"type": "array", "maxItems": MAX_SIZES, "items": {
                "type": "object",
                "properties": {
                    "sizeId": {"type": "string"},
                    "method": {"enum": ["crop", "layout", "extend", "regenerate"]},
                    "model": {"type": "string", "maxLength": 120},
                    "scene": {"type": "string", "maxLength": SCENE_MAX},
                    "line": box,
                    "logo": box,
                    "product": {"type": "object", "properties": {"anchor": {"enum": list(ANCHORS)},
                                                                 "scale": {"type": "number", "minimum": 0.05, "maximum": 1}},
                                "required": ["anchor", "scale"], "additionalProperties": False},
                    "words": {"type": "string", "maxLength": WORDS_MAX},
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


def sheet_ratios(sheet: dict, model: str) -> list[str]:
    """The ratios a sheet's model draws at 1K or 2K (the preview is at most 2048 px)."""
    return [r["ratio"] for r in ((sheet.get("models") or {}).get(model) or {}).get("ratios") or []
            if r.get("ratio") != "auto" and r.get("tier") in (None, "1K", "2K")]


def rules_plan(size: dict, models: dict[str, list[str]], note: str | None = None, ratios: dict[str, list[str]] | None = None) -> dict:
    """Today's rules for one size: the rule's method, the house layout (no boxes), and for a paid method the sheet's
    first model for it, except that a redraw runs on the model that draws the size's shape (owner, 2026-12-06)."""
    method = size["rule"] if size["rule"] in size["methods"] else size["methods"][0]
    out = {"sizeId": size["sizeId"], "method": method,
           "words": f"{METHOD_WORDS.get(method, 'Made by the house rules for this shape.')} The line and the logo are "
                    f"set by the house layout for this shape.{(' ' + note) if note else ''}"[:WORDS_MAX]}
    if method in PAID and models.get(method):
        out["model"] = models[method][0]
        if method == "regenerate" and ratios:
            out["model"] = nearest_model(out["model"], models[method], ratios, size["delivery"])
    return out


RATIO_SLACK = 0.1  # in log ratio (about 10%): a model is kept unless another draws the shape this much closer


def ratio_gap(model: str, ratios: dict[str, list[str]], delivery: dict) -> float:
    """How far `model`'s nearest ratio is from the size's shape, in log ratio (inf: it lists none)."""
    want = math.log(delivery["width"] / delivery["height"])
    gaps = [abs(math.log(int(w) / int(h)) - want) for w, h in (r.split(":") for r in ratios.get(model) or [])]
    return min(gaps) if gaps else math.inf


def nearest_model(chosen: str, allowed: list[str], ratios: dict[str, list[str]], delivery: dict) -> str:
    """The chosen model, unless another allowed one draws the size's shape clearly closer."""
    best = min(allowed, key=lambda m: ratio_gap(m, ratios, delivery), default=chosen)
    return best if ratio_gap(best, ratios, delivery) + RATIO_SLACK < ratio_gap(chosen, ratios, delivery) else chosen


def settle(sizes: list[dict], answer: dict, models: dict[str, list[str]], ratios: dict[str, list[str]] | None = None) -> list[dict]:
    """The planner's answer made safe for every size asked for, in their order: one the answer left out gets the rules."""
    import formats
    given = {s.get("sizeId"): s for s in answer.get("sizes") or [] if isinstance(s, dict)}
    out = []
    for size in sizes:
        a = given.get(size["sizeId"])
        if not a or not str(a.get("words") or "").strip():
            out.append(rules_plan(size, models, ratios=ratios))
            continue
        method = a.get("method") if a.get("method") in size["methods"] else rules_plan(size, models)["method"]
        if method in PAID and not models.get(method) and method != size["rule"]:
            method = rules_plan(size, models)["method"]  # a paid method the agency has no model for: the rule's
        plan: dict = {"sizeId": size["sizeId"], "method": method, "words": " ".join(str(a["words"]).split())[:WORDS_MAX]}
        if method in PAID:
            allowed = models.get(method) or []
            if a.get("model") in allowed:
                plan["model"] = a["model"]
            elif allowed:
                plan["model"] = allowed[0]
            if method == "regenerate" and ratios and plan.get("model"):
                # A redraw on a model whose ratios cannot reach the shape is drawn narrower and cropped (a 4:1 on Gemini 3
                # Pro lost about 41% of its height): the allowed model that draws closest to the shape, when it is clearly
                # closer (slice D).
                plan["model"] = nearest_model(plan["model"], allowed, ratios, size["delivery"])
            scene = formats.scene_clause(a.get("scene"))
            if scene:
                plan["scene"] = scene[:SCENE_MAX]
        boxes = {k: b for k in ("line", "logo") if (b := clamp_box(a.get(k), size.get("safe")))}
        if boxes:
            plan["boxes"] = boxes
        p = a.get("product")
        if isinstance(p, dict) and p.get("anchor") in ANCHORS and isinstance(p.get("scale"), (int, float)):
            plan["product"] = {"anchor": p["anchor"], "scale": round(min(1.0, max(0.05, float(p["scale"]))), 3)}
        out.append(plan)
    return out


# ── the planners ─────────────────────────────────────────────────────────────
class PassthroughPlanner:
    """No model: today's rules, said in plain words (the local relay; Claude off; the kill switch; a failed call)."""

    model = "passthrough"
    prompt_version = PROMPT_VERSION
    by = "rules"

    def plan(self, req: dict, fetch=None, models: dict[str, list[str]] | None = None, note: str | None = None,
             ratios: dict[str, list[str]] | None = None) -> dict:
        sizes = req["input"]["resize"]["sizes"]
        return {"sizes": [rules_plan(s, models or {}, note, ratios) for s in sizes],
                "rationale": "rules: no model; each size made by the house rules for its shape."}


class SizePlanner:
    """Claude on the director's model port: looks at the master, plans each size."""

    prompt_version = PROMPT_VERSION
    by = "claude"

    def __init__(self, port, prompt_dir: Path = PROMPTS, prompt_version: str = PROMPT_VERSION):
        self.port = port
        self.prompt_version = prompt_version
        self.system = _COMMENT.sub("", (prompt_dir / f"{prompt_version}.md").read_text())
        self.schema = output_schema()

    @property
    def model(self) -> str:
        return getattr(self.port, "vision_model", None) or getattr(self.port, "model", "unknown")

    def plan(self, req: dict, fetch=None, models: dict[str, list[str]] | None = None, ratios: dict[str, list[str]] | None = None) -> dict:
        from cards import downscale
        from cutdowns import plan_port
        from director.model import Usage

        started = time.monotonic()
        inp = req["input"]
        rz = inp["resize"]
        models = models or {}
        images = []
        if fetch is not None and (inp.get("image") or {}).get("url"):
            try:
                media_type, data = downscale(fetch(inp["image"]["url"]), MASTER_PX)
                images.append({"media_type": media_type, "data": data})
            except Exception:
                pass  # the plan goes on from the words alone
        ms = rz["masterSize"]
        mw, mh = float(ms.get("w") or 1), float(ms.get("h") or 1)
        payload: dict = {
            "master": {"w": ms.get("w"), "h": ms.get("h"), "picture": 1 if images else None,
                       "protect": [{"role": b.get("role"), "label": b.get("label"),
                                    "x": round(b["x"] / mw, 3), "y": round(b["y"] / mh, 3), "w": round(b["w"] / mw, 3), "h": round(b["h"] / mh, 3)}
                                   for b in rz.get("protect") or [] if b.get("w") and b.get("h")]},
            "sizes": [{**{k: v for k, v in s.items() if k != "rule"}, "rule": s["rule"],
                       "models": {m: [{"model": x, "ratios": (ratios or {}).get(x, [])} for x in models.get(m, [])]
                                  for m in s["methods"] if m in PAID}} for s in rz["sizes"]],
        }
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
        t0 = time.monotonic()
        usage = Usage()
        port = plan_port(self.port, ROOM_S - (t0 - started))
        try:
            answer = port.call(PURPOSE, self.system, payload, self.schema, usage=usage,
                               attribution=req.get("jobId", PURPOSE), images=images or None, vision=bool(images),
                               max_tokens=3000, effort="low")
        except Exception as e:
            # What Claude spent before it failed is still this job's cost (as the cut plan's, F21).
            e.usage = {"input_tokens": getattr(usage, "input_tokens", 0), "output_tokens": getattr(usage, "output_tokens", 0)}
            raise
        return {"sizes": settle(rz["sizes"], answer, models, ratios), "rationale": (answer.get("rationale") or "")[:2000],
                "_latencyMs": round((time.monotonic() - t0) * 1000),
                "_usage": {"input_tokens": getattr(usage, "input_tokens", 0), "output_tokens": getattr(usage, "output_tokens", 0)}}


def make(director) -> PassthroughPlanner | SizePlanner:
    """The size planner on the director's model port, or the passthrough when the relay has no model."""
    inner = getattr(director, "director", director)
    port = getattr(inner, "port", None)
    return PassthroughPlanner() if port is None else SizePlanner(port)
