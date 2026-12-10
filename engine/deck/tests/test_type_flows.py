"""Each deck type follows its own flow: a type's story is ordered by its own recipe, never by another type's.

UAT 2026-12-10: an investor deck (investor_seed) presented 3 slides (cover, objective, close) and held its problem, why now, solution, market,
traction and ask back, because the agency pitch's 'show the work' order (show_work.agency_story: insight, proposition, idea, executions) was
applied to every type arranged by the assembler's own order. These tests build with every production switch on, as the cloud does
(the rest of the suite pins them off). Offline, invented fixtures only. Run from ``engine/``.
"""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from deck import assemble, inputs, less_text, profiles, spec, validate

TYPES = Path(__file__).parent / "fixtures" / "types"
FILES = {"a0": "a0_intake.json", "a": "a_requirements.json", "b": "b_storyline.json", "c": "c_territories.json",
         "d": "d_idea.json", "i": "i_investor.json"}
_PRODUCTION = ("LOOK_V3", "RECIPES", "GRAPHICS", "FINISH", "BRIEF_GAPS", "PITCH_READY", "SHOW_WORK", "PICTURE_PLAN", "MOCKUPS",
               "AUTOPICK", "RESERVE")


@pytest.fixture
def production(monkeypatch):
    for flag in _PRODUCTION:
        monkeypatch.setattr(spec, flag, True)
    monkeypatch.setattr(less_text, "ON", True)


def _investor(i_override: dict | None = None):
    st = {k: json.loads((TYPES / "investor_seed" / f).read_text()) for k, f in FILES.items() if (TYPES / "investor_seed" / f).exists()}
    if i_override is not None:
        st["i"] = i_override
    inp = inputs.load(None, prompt_text=(TYPES / "investor_seed" / "prompt.txt").read_text().strip())
    inp.docs = {"pack": {"name": "Pack", "text": "x " * spec.SKETCH_DOC_CHARS, "pages": 1}}   # not a sketch: the type's own length applies
    return assemble.build_investor(inp, st, client="Fixture Client", project="Fixture Project", profile=profiles.load("investor_seed"))


def _types(deck) -> list:
    return [deck["slides"][x]["type"] for x in validate.presented(deck)]


def test_an_investor_deck_presents_its_own_story_not_the_agency_order(production):
    deck = _investor()
    shown = _types(deck)
    for t in ("problem", "traction", "ask"):
        assert t in shown, f"{t} was held back: presented {shown}"
    assert not [it for it in deck.get("reserve") or [] if it["type"] in ("problem", "traction", "ask")]


def test_the_investor_story_keeps_its_recipe_order(production):
    spine = profiles.load("investor_seed")["spine"]
    shown = [t for t in _types(_investor()) if t in spine]
    assert shown == sorted(shown, key=spine.index), shown


def test_an_agency_pitch_still_shows_its_work_first(production):
    """The agency pitch keeps the show-the-work order: its idea and executions are presented."""
    st = {k: json.loads((TYPES / "agency_pitch" / f).read_text()) for k, f in FILES.items() if (TYPES / "agency_pitch" / f).exists()}
    inp = inputs.load(None, prompt_text=(TYPES / "agency_pitch" / "prompt.txt").read_text().strip())
    inp.docs = {"pack": {"name": "Pack", "text": "x " * spec.SKETCH_DOC_CHARS, "pages": 1}}
    deck = assemble.build(inp, st, client="Fixture Client", project="Fixture Project", profile=profiles.load("agency_pitch"))
    shown = _types(deck)
    assert "idea" in shown and "execution" in shown, shown
