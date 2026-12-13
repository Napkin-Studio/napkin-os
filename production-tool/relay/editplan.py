"""The edit planner: two or more masks on one picture, planned in one call (features/claude-layer.clan, item 11).

A region_edit with `input.editPlan` ({step: "plan", masks: [{n, mask, region, text?, remove?}]}) makes no picture.
It answers Job.editPlan: either `one_pass` (a whole-picture model and one prompt, when the edits interact: the light,
the mood, one thing moved across masks) or `steps` (ordered masked steps, masks of the same kind merged, each with its
model, prompt and refs). The web then runs the plan's rows straight through, each step a region_edit with `planned`,
on the passthrough director: the plan's words are already Claude's, in the model's own dialect, so a step costs no
second Claude call.

The interface (lanes A and C build to it):

    planner.plan(req, fetch, *, models={"whole": [...], "masked": [...]}, effort=None)
        -> {"editPlan": {...}, "rationale": str, "_model": str, "_usage": dict | None, "_latencyMs": int}

`models` holds the models the agency may use, from the sheet: whole-picture models (mask "none") and mask models, as
ids (or {model, label?, promptMax?}). `fetch` reads the relay's own store only.

`EditPlanner` is one Claude call, in the size planner's shape (sizeplan.py): its own prompt (edit_plan.v1) with the
image model playbook (model_playbook.v1) after it, the schema in code, one try of up to PLAN_S inside the relay
Lambda's ROOM_S (cutdowns.plan_port). Claude sees the picture with each mask outlined in its own colour and numbered
(region/image_ops.numbered_outlines, 768 px), up to four reference pictures (512 px, pictures.labelled), each mask's
words, the brief and the context cut to the edit_plan budgets, and the cards of the offered models
(model_cards.image_card). The relay settles every answer (`settle`): models only from the offered lists, every mask
in exactly one step (a missing one becomes its own step with the person's words), prompts cut to each model's
promptMax, refs only the job's own, the words cut at a sentence (sizeplan.fit_words).

`PassthroughEditPlanner` (no model, Claude off, or the call failed) is today's one job per mask, as steps, `by:
"rules"`. A failed call falls back to it here, said plainly, with what the call spent.
"""

from __future__ import annotations

import json
import logging
import re
import time
from functools import lru_cache
from pathlib import Path
from typing import Callable

log = logging.getLogger("relay.editplan")

PROMPT_VERSION = "edit_plan.v1"
PLAYBOOK_VERSION = "model_playbook.v1"
PURPOSE = "edit_plan"
PROMPTS = Path(__file__).parent / "prompts"
WORDS_MAX = 600
ANSWER_MAX = 1200     # what the model may answer for words; the relay cuts at a sentence within WORDS_MAX
PROMPT_ANSWER_MAX = 10000
PLAN_S = 45.0         # one try of up to this, inside the relay Lambda's 60 s
ROOM_S = 52.0
MAX_TOKENS = 10000    # Opus at medium thinks, and its thinking counts against this
EFFORT = "medium"     # absent config.director.efforts.edit_plan (owner 2026-12-06: medium for every step)
PICTURE_PX = 768
FETCH_S = 3.0
REFS_MAX = 4          # reference pictures Claude looks at
REF_PX = 512
STEP_REFS_MAX = 5     # Job.editPlan steps[].refs maxItems
PROMPT_MAX_DEFAULT = 1000
# The outline colours of region/image_ops.MASK_COLOURS, by mask number, as Claude is told them.
COLOUR_NAMES = ("red", "blue", "orange", "green", "purple", "teal", "pink", "grey")
_COMMENT = re.compile(r"\A\s*<!--.*?-->\s*", re.S)


def _masks(req: dict) -> list[dict]:
    return sorted(((req.get("input") or {}).get("editPlan") or {}).get("masks") or [], key=lambda m: m["n"])


def _ids(entries) -> list[str]:
    """Model ids from a list of ids or {model} entries, in order, once each."""
    out: list[str] = []
    for e in entries or []:
        mid = e.get("model") if isinstance(e, dict) else e
        if isinstance(mid, str) and mid and mid not in out:
            out.append(mid)
    return out


@lru_cache(maxsize=1)
def _sheet_models() -> dict:
    """Every model of the bundled capability sheets, by id (for its label and promptMax)."""
    from contracts_dir import contracts_dir

    out: dict = {}
    try:
        for p in sorted((contracts_dir() / "capabilities").glob("*.json")):
            for mid, m in (json.loads(p.read_text()).get("models") or {}).items():
                out.setdefault(mid, m)
    except Exception:
        log.exception("the capability sheets could not be read; prompts are cut at %d", PROMPT_MAX_DEFAULT)
    return out


def _info(entries, mid: str) -> dict:
    """{label, promptMax} for an offered model: the entry's own, else the sheet's."""
    given = next((e for e in entries or [] if isinstance(e, dict) and e.get("model") == mid), {})
    sheet = _sheet_models().get(mid) or {}
    return {"label": given.get("label") or sheet.get("label") or mid,
            "promptMax": int(given.get("promptMax") or sheet.get("promptMax") or PROMPT_MAX_DEFAULT)}


def _cut(text, limit: int) -> str:
    """A prompt on one line, at most `limit` characters, cut at a sentence or a word."""
    from sizeplan import fit_words
    return fit_words(str(text or ""), limit) if text else ""


class PassthroughEditPlanner:
    """No model (Claude off, no port, or the call failed): one step per mask, in mask order, with the person's own
    words, on the first offered mask model (else the first whole-picture model)."""

    model = "passthrough"
    prompt_version = PROMPT_VERSION
    sees_images = False

    def plan(self, req: dict, fetch=None, *, models: dict | None = None, effort: str | None = None, **_) -> dict:
        offered = models or {}
        model = next(iter([*_ids(offered.get("masked")), *_ids(offered.get("whole"))]), "")
        steps = []
        for i, m in enumerate(_masks(req), start=1):
            step = {"n": i, "masks": [m["n"]], "model": model, "prompt": "" if m.get("remove") else (m.get("text") or "")}
            if m.get("remove"):
                step["remove"] = True
            steps.append(step)
        n = len(steps)
        words = f"{n} changes, one step per mask, as written." if n != 1 else "One change, as written."
        return {"editPlan": {"mode": "steps", "by": "rules", "steps": steps, "words": words[:WORDS_MAX]},
                "rationale": "passthrough: no model; one step per mask with your own words.",
                "_model": self.model, "_usage": None, "_latencyMs": 0}


def output_schema() -> dict:
    """What the model answers: one pass, or ordered steps over the numbered masks."""
    return {
        "type": "object",
        "properties": {
            "mode": {"enum": ["one_pass", "steps"]},
            "model": {"type": "string", "maxLength": 120},
            "prompt": {"type": "string", "maxLength": PROMPT_ANSWER_MAX},
            "steps": {"type": "array", "maxItems": 8, "items": {
                "type": "object",
                "properties": {
                    "masks": {"type": "array", "minItems": 1, "maxItems": 8, "items": {"type": "integer", "minimum": 1, "maximum": 8}},
                    "model": {"type": "string", "maxLength": 120},
                    "prompt": {"type": "string", "maxLength": PROMPT_ANSWER_MAX},
                    "refs": {"type": "array", "maxItems": 14, "items": {"type": "string", "maxLength": 60}},
                },
                "required": ["masks", "model", "prompt"],
                "additionalProperties": False}},
            "words": {"type": "string", "maxLength": ANSWER_MAX},
            "rationale": {"type": "string", "maxLength": 2000},
        },
        "required": ["mode", "words"],
        "additionalProperties": False,
    }


def _ref_names(req: dict) -> list[str]:
    """The job's own refs by name (or label when unnamed), as a step may list them, then its candidates (JobInput.offered:
    a product or logo linked to the picture, features/pt-claude-picks.clan), which a step lists only when it needs one."""
    out = []
    inp = req.get("input") or {}
    for r in [*(inp.get("refs") or []), *(inp.get("offered") or [])]:
        name = r.get("name") or r.get("label")
        if isinstance(name, str) and name and name not in out:
            out.append(name[:60])
    return out


def settle(req: dict, answer: dict, models: dict) -> tuple[dict, list[str]]:
    """Claude's answer made safe: (Job.editPlan with by "claude", what the relay changed, in plain words). Models only
    from the offered lists, every mask in exactly one step, prompts cut to each model's promptMax, refs only the job's
    own, the words cut at a sentence. A one-pass answer with no whole-picture model offered, or no prompt, becomes
    the person's own steps."""
    from sizeplan import fit_words

    masks = _masks(req)
    by_n = {m["n"]: m for m in masks}
    whole, masked = _ids(models.get("whole")), _ids(models.get("masked"))
    names = _ref_names(req)
    said: list[str] = []
    words = fit_words(answer.get("words") or "", WORDS_MAX)
    if answer.get("mode") == "one_pass" and whole and str(answer.get("prompt") or "").strip():
        model = answer.get("model") if answer.get("model") in whole else whole[0]
        if model != answer.get("model"):
            said.append(f"{answer.get('model') or 'No model'} is not offered here, so the pass runs on {_info(models.get('whole'), model)['label']}.")
        plan = {"mode": "one_pass", "by": "claude", "model": model,
                "prompt": _cut(answer["prompt"], _info(models.get("whole"), model)["promptMax"]),
                "words": words or f"{len(masks)} changes in one pass."}
        return plan, said
    if answer.get("mode") == "one_pass":
        said.append("One pass was not possible here, so each change is its own step.")
    pool = masked or whole
    steps: list[dict] = []
    placed: set[int] = set()
    for s in answer.get("steps") or [] if answer.get("mode") == "steps" else []:
        ns = [n for n in dict.fromkeys(s.get("masks") or []) if n in by_n and n not in placed]
        if not ns:
            continue
        placed.update(ns)
        model = s.get("model") if s.get("model") in pool else (pool[0] if pool else "")
        if model != s.get("model"):
            said.append(f"{s.get('model') or 'No model'} is not offered for a masked change, so that step runs on "
                        f"{_info(models.get('masked') or models.get('whole'), model)['label'] if model else 'the default'}.")
        limit = _info(models.get("masked") or models.get("whole"), model)["promptMax"]
        own = " ".join(by_n[n].get("text") or "" for n in ns).strip()
        step = {"masks": ns, "model": model, "prompt": _cut(s.get("prompt") or own, limit)}
        refs = [r for r in dict.fromkeys(s.get("refs") or []) if r in names][:STEP_REFS_MAX]
        if refs:
            step["refs"] = refs
        if all(by_n[n].get("remove") for n in ns):
            step["remove"] = True
        steps.append(step)
    missing = [m for m in masks if m["n"] not in placed]
    if missing and answer.get("mode") == "steps":
        said.append(f"Mask{'s' if len(missing) > 1 else ''} {', '.join(str(m['n']) for m in missing)} "
                    f"{'were' if len(missing) > 1 else 'was'} left out of the plan, so {'each goes' if len(missing) > 1 else 'it goes'} "
                    "as its own step with your words.")
    for m in missing:
        model = pool[0] if pool else ""
        step = {"masks": [m["n"]], "model": model,
                "prompt": "" if m.get("remove") else _cut(m.get("text") or "", _info(models.get("masked") or models.get("whole"), model)["promptMax"])}
        if m.get("remove"):
            step["remove"] = True
        steps.append(step)
    steps = [{"n": i, **s} for i, s in enumerate(steps[:8], start=1)]
    n = len(steps)
    return {"mode": "steps", "by": "claude", "steps": steps,
            "words": words or f"{len(masks)} changes in {n} step{'s' if n != 1 else ''}."}, said


class EditPlanner:
    """Claude on the director's model port: looks at the picture with its numbered masks and plans the changes."""

    prompt_version = PROMPT_VERSION
    sees_images = True

    def __init__(self, port, prompt_dir: Path = PROMPTS, prompt_version: str = PROMPT_VERSION,
                 model: Callable[[], str] | None = None, clock=time.monotonic):
        """`model`: the id to ask, read at each plan (make() passes the director's per-click model); None: the port's
        own route (the tests)."""
        self.port = port
        self._model = model
        self.prompt_version = prompt_version
        self.clock = clock
        playbook = prompt_dir / f"{PLAYBOOK_VERSION}.md"
        self.system = (_COMMENT.sub("", (prompt_dir / f"{prompt_version}.md").read_text()).rstrip() + "\n"
                       + ("\n" + _COMMENT.sub("", playbook.read_text()).strip() + "\n" if playbook.exists() else ""))
        self.schema = output_schema()

    @property
    def model(self) -> str:
        if self._model:
            return self._model()
        port_model = getattr(self.port, "model", None)
        return port_model if isinstance(port_model, str) else "unknown"

    def payload(self, req: dict, fetch, models: dict) -> tuple[dict, list[dict]]:
        """What Claude reads for one plan, and the pictures attached (the outlined picture first, then the refs)."""
        import brief as briefs
        import job_context
        import model_cards
        import pictures
        from cards import downscale
        from region.image_ops import numbered_outlines

        inp = req["input"]
        masks = _masks(req)
        images: list[dict] = []
        datas = pictures.fetch_many(fetch, [(inp.get("image") or {}).get("url"), *((m.get("mask") or {}).get("url") for m in masks)],
                                    FETCH_S)
        picture, mask_bytes = datas[0], datas[1:]
        outlined = None
        if picture is not None:
            try:
                drawn = [(m["n"], b) for m, b in zip(masks, mask_bytes) if b is not None]
                outlined = numbered_outlines(picture, drawn, PICTURE_PX) if drawn else picture
                media_type, b64 = downscale(outlined, PICTURE_PX)
                images.append({"media_type": media_type, "data": b64})
            except Exception:
                log.info("edit plan %s: the picture could not be drawn; planning from the words", req.get("jobId"))
        refs = pictures.labelled([{"asset": r.get("asset"), "role": r.get("role"), "label": r.get("name") or r.get("label")}
                                  for r in inp.get("refs") or []], fetch, REFS_MAX, REF_PX, images)
        offered = {k: [{"model": m, **_info(models.get(k), m)} for m in _ids(models.get(k))] for k in ("whole", "masked")}
        payload: dict = {
            "picture": 1 if images and outlined is not None else None,
            "aspect": inp.get("aspect"),
            "masks": [{"n": m["n"], "colour": COLOUR_NAMES[(m["n"] - 1) % len(COLOUR_NAMES)], "region": m.get("region"),
                       **({"remove": True} if m.get("remove") else {"text": m.get("text") or ""})} for m in masks],
            "models": offered,
        }
        if refs:
            payload["refs"] = refs
        names = _ref_names(req)
        if names:
            payload["refNames"] = names
        guide = {m: c for m in dict.fromkeys([*_ids(models.get("whole")), *_ids(models.get("masked"))])
                 if (c := model_cards.image_card(m))}
        if guide:
            payload["modelGuide"] = guide
        briefed = briefs.for_op("edit_plan", {"brief": inp.get("brief")} if inp.get("brief") else {})
        if briefed.get("brief"):
            payload["brief"] = briefed["brief"]
        ctx = job_context.for_op("edit_plan", {"context": inp.get("context")} if inp.get("context") else {})
        if ctx.get("context"):
            payload["context"] = ctx["context"]
        if inp.get("text"):
            payload["text"] = inp["text"]
        return payload, images

    def plan(self, req: dict, fetch=None, *, models: dict | None = None, effort: str | None = None) -> dict:
        """One call; the answer settled. No model offered, or the call failed: the passthrough's steps, said so, with
        what the call spent."""
        from cutdowns import plan_port
        from director.model import Usage

        started = self.clock()
        models = models or {}
        if not (_ids(models.get("whole")) or _ids(models.get("masked"))) or len(_masks(req)) < 1:
            out = PassthroughEditPlanner().plan(req, fetch, models=models)
            out["rationale"] = "rules: no model is offered for this edit, so each mask is its own step with your words."
            return out
        payload, images = self.payload(req, fetch, models)
        model = self._model() if self._model else None
        usage = Usage()
        t0 = self.clock()
        port = plan_port(self.port, ROOM_S - (t0 - started))
        spent = lambda: {"input_tokens": getattr(usage, "input_tokens", 0), "output_tokens": getattr(usage, "output_tokens", 0)}  # noqa: E731
        try:
            answer = port.call(PURPOSE, self.system, payload, self.schema, usage=usage,
                               attribution=req.get("jobId", PURPOSE), images=images or None, vision=bool(images),
                               max_tokens=MAX_TOKENS, effort=effort or EFFORT, **({"model": model} if model else {}))
        except Exception as e:
            log.warning("edit plan %s: Dex could not plan (%s); one step per mask", req.get("jobId"), type(e).__name__)
            out = PassthroughEditPlanner().plan(req, fetch, models=models)
            out["rationale"] = (f"Dex could not plan this ({type(e).__name__}), so each mask is its own step with your "
                                "words.")
            out.update({"_model": model or self.model, "_usage": spent(), "_latencyMs": round((self.clock() - t0) * 1000)})
            return out
        plan, said = settle(req, answer, models)
        rationale = " ".join([*said, (answer.get("rationale") or "").strip()]).strip()
        return {"editPlan": plan, "rationale": rationale[:2000], "_model": model or self.model, "_usage": spent(),
                "_latencyMs": round((self.clock() - t0) * 1000)}


def make(director) -> PassthroughEditPlanner | EditPlanner:
    """The edit planner on the director's model port with the director's per-click model (as writer.make does), or the
    passthrough when the relay has no model."""
    inner = getattr(director, "director", director)   # ClaudeDirector wraps the harness lane's Director
    port = getattr(inner, "port", None)
    if port is None:
        return PassthroughEditPlanner()
    return EditPlanner(port, model=lambda: inner.per_click_model)
