"""ideation-board: a Deck spun off from an Ideation board (``ie.napkin.ideation``, docs/contracts/ideation.md) reads it as it reads a Territories
document. The Deck Maker accepts the new app id (``crates/clan-sdk/examples/make_deck_maker.rs``); the reader tests the document's shape, never its
id (``inputs.is_territories``: ``territories``, ``greenlit`` and ``crew`` are lists), so the campaigns an Ideation board sends are the deck's
territories with no reader of their own.

The document is Ideation's own finished sample session (invented brand Linea): ``app/templates/ideation/example/data.json``.
"""
from __future__ import annotations

import json
from pathlib import Path

from deck import from_territory as ft, inputs

ROOT = Path(__file__).resolve().parents[3]
DATA = ROOT / "app" / "templates" / "ideation" / "example" / "data.json"
DOC = "ideation-doc-1"


def board() -> dict:
    """The sample board as a Deck carries it: whole, its own brief and research hoisted beside it by the spin-off (so not under it)."""
    d = json.loads(DATA.read_text())
    d.pop("upstream", None)
    return d


def test_an_ideation_board_passes_the_territories_shape_test():
    d = board()
    assert "board" in d, "the sample is a board-mode document"
    assert inputs.is_territories(d) and ft.is_territories(d)
    assert inputs.is_territories(json.loads(DATA.read_text())), "with its own upstream still under it, too"


def test_the_carried_board_is_neither_the_brief_nor_the_research():
    d = board()
    brief = {"background": "Linea rail", "objectives": "More weekend returns"}
    got = inputs.from_upstream({"upstream": {DOC: d, "brief-1": brief}}, {})
    assert got.brief["objectives"]["value"] == "More weekend returns" and got.coverage.get("brief_source") != "none"
    assert ft.carried({"upstream": {"brief-1": brief, DOC: d}}) == (DOC, d)


def test_the_campaigns_sent_to_the_deck_are_its_territories():
    d = board()
    send = next(s for s in d["sends"] if s.get("to") == "deck-maker")
    by = {t["id"]: t for t in d["territories"]}
    live = [i for i in send["territory_ids"] if by[i].get("status") != "killed"]
    c = ft.stage_c_from_document(DOC, d)
    assert {t["id"] for t in c["territories"]} == set(live[: ft.MAX_ROUTES])
    assert not set(send["not_chosen"]) & {t["id"] for t in c["territories"]}, "a campaign not chosen never travels"
    assert c["chosen"] == c["territories"][0]["id"]
    assert c["from_territories"]["document"] == DOC and c["from_territories"]["greenlit_by"] == send["by"]
    for row in c["territories"]:
        assert row["name"] == by[row["id"]]["name"]
