"""Planning knowledge for the Brief tool (M1 winner, blind 13-3): the agency's planning skill text, GET/WHO/TO/BY as
the plan's spine, and the framework router. On by default; NAPKIN_BRIEF_PLANNING_KNOWLEDGE=0 switches it off.

The texts are vendored in knowledge/ (a test pins each copy to its source). Read once at import.
"""
from __future__ import annotations

import copy
import os
from pathlib import Path

KNOWLEDGE = Path(__file__).parent / "knowledge"
ON = (os.environ.get("NAPKIN_BRIEF_PLANNING_KNOWLEDGE") or "1").strip().lower() not in ("0", "false", "no", "off")


def _k(name: str) -> str:
    return (KNOWLEDGE / name).read_text(encoding="utf8").strip()


SKILL_FILES = ("strategic-planning-SKILL.md", "insight-and-proposition.md", "interrogating-the-brief.md",
               "creative-brief-template.md")

SPINE = """

GET / WHO / TO / BY is the spine of the plan. Fill `get`, `who`, `to`, `by` before the parts:
- get: the people, one audience, named precisely.
- who: their situation or barrier, in plain words.
- to: the one shift in what they think, feel or do.
- by: the strategic lever that makes the shift happen, with room for the creatives to invent. A lever, not a
  feature and not a fact promoted to a proposition.
Derive every part's must_say from them: audience from GET; barrier and insight from WHO; the job, the behavioural
objective and "do" from TO; the proposition from BY. One audience and one shift: choose, do not list.
Also fill `approach`: the router's starting framework (framework_id as the router names it), why it fits this
brief, and the evidence it still lacks; let it steer which research you ask for. Framework words stay in the plan:
never in the brief."""




REVIEW_SPINE = """

The plan carries get / who / to / by. In the chain note name the four and say where a part departs from them."""

def _skill(only: tuple[str, ...] | None = None) -> str:
    return "\n\n# Planning skill (the agency's own text; apply it, do not quote it)\n\n" + "\n\n".join(
        _k(n) for n in (only or SKILL_FILES))


def plan_extra() -> str:
    if not ON:
        return ""
    return _skill() + "\n\n" + _k("framework-router.md") + SPINE


def draft_extra() -> str:
    if not ON:
        return ""
    return _skill(("insight-and-proposition.md",))


def review_extra() -> str:
    if not ON:
        return ""
    return _skill() + REVIEW_SPINE


def extend_plan_schema(schema: dict) -> dict:
    """The plan's output shape gains get/who/to/by and approach."""
    if not ON:
        return schema
    s = copy.deepcopy(schema)
    S = {"type": "string"}
    add = {"get": S, "who": S, "to": S, "by": S,
           "approach": {"type": "object", "properties": {"framework_id": S, "why": S, "missing_evidence": S},
                        "required": ["framework_id", "why", "missing_evidence"], "additionalProperties": False}}
    s["properties"] = {**add, **s["properties"]}
    if "required" in s:
        s["required"] = list(add) + list(s["required"])
    return s
