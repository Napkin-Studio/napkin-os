"""ideation-board: develop on a board (docs/ideation/BUILD-PLAN.md §8: "a route's context is its theme's cards and their sources"). Nothing is
ticked on a board, so each board route's world writer, checks and judge are sent what its campaign was built from: the theme's live cards, the
insights they come from or rest on, the sources they cite, in words and without ids. A Territories document's messages are unchanged.
No real model is called."""
from __future__ import annotations

import copy
import json
import re

import pytest

pytest.importorskip("jsonschema")

from territory import board, contract, gates, world  # noqa: E402
from test_world import develop as t_develop, fake  # noqa: E402

EX = contract.IDEATION_EXAMPLE_DIR
I_FACTS, I_FINDINGS = json.loads((EX / "facts.json").read_text()), json.loads((EX / "findings.json").read_text())
ID = re.compile(r"\b(in|id|th|b|t|f|fi)_[0-9A-Za-z]{4,}\b|\bbrief:")


class Recording:
    """A FakeLLM that keeps every (stage, user) it was sent."""

    def __init__(self, llm):
        self.llm, self.sent = llm, []

    def __call__(self, stage, system, user):
        self.sent.append((stage, json.loads(user)))
        return self.llm(stage, system, user)

    def users(self, stage):
        return [u for s, u in self.sent if s == stage]


def built():
    b = json.loads((contract.IDEATION_STATES_DIR / "built.json").read_text())
    b["run"]["approvals"]["campaigns"]["inputs"] = gates.inputs_hash(b, "campaigns")
    return b


def expected(doc: dict, theme: str) -> tuple[list[str], list[str]]:
    """(insight texts, card texts) of a theme, read straight from the fixture: the live cards in it and the insights they or the theme name."""
    ideas = doc["board"]["ideas"]
    cards = [c for c in ideas.values() if c.get("theme") == theme and c.get("state", "live") == "live"]
    named = {*(doc["board"]["themes"][theme].get("rests_on") or [])}
    for c in cards:
        named |= {*([c["from"]] if c.get("from") else []), *(c.get("rests_on") or [])}
    ins = [i["text"] for i in doc["focus"]["insights"] if i["id"] in named]
    return ins, [c["text"] for c in cards]


def test_a_board_routes_world_prompt_names_its_themes_insights_and_cards():
    doc = built()
    llm = Recording(fake())
    out, _ = world.develop_ex(doc, llm, facts=I_FACTS, findings=I_FINDINGS)
    assert not out["run"].get("error"), out["run"].get("error")
    assert all(t["state"] == "developed" for t in out["territories"] if t["status"] == "live")
    by_name = {t["name"]: t for t in doc["territories"]}
    seen = set()
    for u in llm.users("world"):
        for r in u["routes"]:
            t = by_name[r["name"]]
            theme = t["origin"]["theme"]
            ins, cards = expected(doc, theme)
            bf = r["built_from"]
            assert ins and set(ins) <= set(bf["insights"]), (t["name"], bf["insights"])
            assert set(cards) <= set(bf["cards"]) and bf["theme"] == doc["board"]["themes"][theme]["name"]
            assert not [c for c in doc["board"]["ideas"].values() if c.get("state") == "aside" and c["text"] in bf["cards"]], "a card set aside is not sent"
            assert bf["sources"], "the sources the cards cite, in words"
            assert not ID.search(json.dumps(bf, ensure_ascii=False)), "no id reaches the writer"
            seen.add(t["id"])
    assert seen == {t["id"] for t in doc["territories"] if t["status"] == "live"}
    # the driver's theme: a card comes from the driver insight, so its words reach the writer
    driver = next(i["text"] for i in doc["focus"]["insights"] if i["id"] == "in_driver")
    name = next(t["name"] for t in doc["territories"] if t["id"] == "t_passenger")
    passenger = next(r for u in llm.users("world") for r in u["routes"] if r["name"] == name)
    assert driver in passenger["built_from"]["insights"]
    (checks,) = llm.users("world_checks")
    assert all(r["built_from"]["insights"] and r["built_from"]["cards"] for r in checks["routes"]), "the checks see what it was built from"
    judge = llm.users("judge")[0]
    assert any(driver in r["evidence"] for r in judge["routes"]), "the judge weighs the theme's insights"
    assert not ID.search(json.dumps(judge["routes"], ensure_ascii=False)), "the judge stays blind: no ids"


def test_a_territories_documents_messages_are_unchanged(monkeypatch):
    def nope(*a, **k):
        raise AssertionError("a Territories document never reads the board")
    monkeypatch.setattr(board, "built_from", nope)
    llm = Recording(fake())
    (out, _), _ = t_develop(llm=llm)
    assert not out["run"].get("error")
    sent = copy.deepcopy(llm.sent)
    assert sent and not [1 for _, u in sent for r in u.get("routes") or [] if "built_from" in r]
    # the same messages, byte for byte, with the board branch taken out altogether
    monkeypatch.setattr(world, "_built_from", lambda ctx, t: None)
    llm2 = Recording(fake())
    t_develop(llm=llm2)
    as_set = lambda xs: sorted(json.dumps(x, sort_keys=True) for x in xs)   # noqa: E731  (the checks and the judge run at once: order varies)
    assert as_set(llm2.sent) == as_set(sent)


def test_built_from_reads_only_what_is_on_the_board():
    doc = built()
    doc["board"]["ideas"]["id_e9d1d90d"]["from"] = "in_nothere1"          # a link that resolves to nothing is not sent as words
    bf = board.built_from(doc, facts=I_FACTS, findings=I_FINDINGS)
    assert set(bf) == set(doc["board"]["themes"])
    ins, _ = expected(doc, "th_9def2717")
    assert bf["th_9def2717"]["insights"] == ins and all(x for v in bf.values() for x in v["insights"])
    assert not ID.search(json.dumps(list(bf.values()), ensure_ascii=False))
