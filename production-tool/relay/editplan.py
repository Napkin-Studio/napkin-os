"""The edit planner: two or more masks on one picture, planned in one call (features/claude-layer.clan, item 11).

A region_edit with `input.editPlan` ({step: "plan", masks: [{n, mask, region, text?, remove?}]}) makes no picture.
It answers Job.editPlan: either `one_pass` (a whole-picture model and one prompt, when the edits interact) or
`steps` (ordered masked steps, each with its model, prompt and refs). The web then runs the plan's rows straight
through, each step a region_edit with `planned`, on the passthrough director.

The interface (lanes A and C build to it):

    planner.plan(req, fetch, *, models={"whole": [...], "masked": [...]}, effort=None)
        -> {"editPlan": {...}, "rationale": str, "_model": str, "_usage": Usage | None, "_latencyMs": int}

`models` holds the models the agency may use, from the sheet: whole-picture models (mask "none") and mask models.

This file is Step 0's stub: `PassthroughEditPlanner` (today's one job per mask, as steps, by "rules") and `make`,
which returns it. Lane C replaces `make` with the Claude planner (`EditPlanner`, prompt edit_plan.v1) and keeps the
passthrough as its fallback.
"""

from __future__ import annotations

PROMPT_VERSION = "edit_plan.v1"
WORDS_MAX = 600


def _masks(req: dict) -> list[dict]:
    return sorted(((req.get("input") or {}).get("editPlan") or {}).get("masks") or [], key=lambda m: m["n"])


class PassthroughEditPlanner:
    """No model (Claude off, no port, or the call failed): one step per mask, in mask order, with the person's own
    words, on the first offered mask model (else the first whole-picture model)."""

    model = "passthrough"
    prompt_version = PROMPT_VERSION
    sees_images = False

    def plan(self, req: dict, fetch=None, *, models: dict | None = None, effort: str | None = None, **_) -> dict:
        offered = models or {}
        model = next(iter([*(offered.get("masked") or []), *(offered.get("whole") or [])]), "")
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


def make(director) -> PassthroughEditPlanner:
    """The edit planner on the director's model port. Step 0: the passthrough until lane C's planner lands."""
    return PassthroughEditPlanner()
