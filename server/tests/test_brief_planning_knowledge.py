"""Planning knowledge: each vendored copy is pinned to its source; on by default, one env switch turns it off."""
import hashlib
import importlib
import json
import os
from pathlib import Path

import pytest

K = Path(__file__).resolve().parents[1] / "napkin" / "brief" / "knowledge"
REPO = Path(__file__).resolve().parents[2]
SKILL = REPO / ".claude" / "skills" / "strategic-planning"
SOURCES = {"strategic-planning-SKILL.md": SKILL / "SKILL.md",
           "insight-and-proposition.md": SKILL / "references" / "insight-and-proposition.md",
           "interrogating-the-brief.md": SKILL / "references" / "interrogating-the-brief.md",
           "creative-brief-template.md": SKILL / "references" / "creative-brief-template.md"}


def sha(p):
    return hashlib.sha256(Path(p).read_bytes()).hexdigest()


@pytest.mark.parametrize("name", sorted(SOURCES))
def test_vendored_skill_copy_matches_source(name):
    if not SOURCES[name].exists():  # the server image does not carry .claude/skills
        pytest.skip("source not present")
    assert sha(K / name) == sha(SOURCES[name]), f"{name} drifted from its source: copy it again"


def test_router_pinned_to_manifest():
    m = json.loads((K / "MANIFEST.json").read_text())
    assert m["framework-router.md"]["sha256"] == sha(K / "framework-router.md")


def test_on_by_default_and_switchable():
    from napkin.brief import planning_knowledge as pk
    os.environ.pop("NAPKIN_BRIEF_PLANNING_KNOWLEDGE", None)
    on = importlib.reload(pk)
    sch = {"properties": {"strategy": {}}, "required": ["strategy"]}
    assert "GET / WHO / TO / BY" in on.plan_extra() and "Framework router" in on.plan_extra()
    assert "get" in on.extend_plan_schema(sch)["properties"] and "proof_needed" not in on.extend_plan_schema(sch)["properties"]
    os.environ["NAPKIN_BRIEF_PLANNING_KNOWLEDGE"] = "0"
    try:
        off = importlib.reload(pk)
        assert off.plan_extra() == off.draft_extra() == off.review_extra() == "" and off.extend_plan_schema(sch) is sch
    finally:
        os.environ.pop("NAPKIN_BRIEF_PLANNING_KNOWLEDGE", None)
        importlib.reload(pk)
