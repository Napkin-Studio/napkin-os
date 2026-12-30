"""Offline tests for the engine's small shared pieces: the intake (what the insights step asks for when nothing is carried), the ladder (tiers
and the blind /35 score develop and the sort use) and the rough cards the Deck reads (``deck/from_territory.py``). No model call. Every brand
and case is invented. The legacy one-prompt pipeline and its CLI (``territory.run``) were removed with Territories
(features/territories-removal.clan). Run from ``engine/``: ``PYTHONPATH=. python3 -m pytest -q territory/tests``."""
from __future__ import annotations

import pytest

from territory import cards, intake, ladder
from territory.llm import LiveLLM, prompt

FIELDS = {"background": {"value": "Sales flat", "kind": "client_stated"}, "audience": {"value": "Under-35s", "kind": "client_stated"},
          "insight": {"value": "They never think about it", "kind": "inferred", "mark": "To confirm"}}


def result(**kw):
    """A saved run as the Deck's importer reads it (``lumen_run.json``'s shape): the brief as assumed, the territories, nothing else."""
    r = {"status": "proceed", "assumed_brief": {"fields": [{"key": "audience", "value": "under-35s", "tag": "given"},
                                                           {"key": "budget_scope", "value": "TBC", "tag": "assumed"}]},
         "coverage": {"n": 0, "label": "empty"},
         "territories": [{"id": "s1", "line": "The last decision at the table", "tier": "stretch", "proposition": "Choose the sauce, choose the meal.",
                          "proposition_ok": True, "tension_text": "They plan the meal, but the sauce is an afterthought.", "ready": True,
                          "score": {"total": 27, "of": 35}, "kill_gate": {"judged": True, "strength": 4},
                          "proof": {"brand": "Brand1", "title": "Case 1", "badge": "UNVERIFIED"}},
                         {"id": "s4", "line": "Heritage told honestly", "tier": "safe", "proposition": "Honest from the jar.", "proposition_ok": True,
                          "tension_text": "Heritage, but unproven.", "kill_gate": {"judged": True, "strength": 3}}]}
    r.update(kw)
    return r


# ---------------------------------------------------------------- intake

def test_tag_field_and_thinness():
    assert intake.tag_field({"value": "x", "kind": "client_stated"}) == "given"
    assert intake.tag_field({"value": "x", "kind": "inferred"}) == "inferred"
    assert intake.tag_field({"value": "x", "mark": "To confirm"}) == "inferred"
    assert intake.tag_field({"value": ["To confirm: pack shot", "x"], "kind": "brief-maker"}) == "inferred"
    assert intake.tag_field({"value": {"do": "To confirm: buy a jar"}, "kind": "brief-maker"}) == "inferred"
    assert intake.tag_field({"value": ["plain", "list"], "kind": "brief-maker"}) == "given"
    assert intake.tag_field({"value": ""}) == "missing" and intake.tag_field(None) == "missing"
    th = intake.thinness({})
    assert th["score"] == 1.0 and len(th["missing"]) == len(intake.BRIEF_FIELDS)
    assert intake.thinness({k: {"value": "v", "kind": "client_stated"} for k in intake.BRIEF_FIELDS})["score"] == 0.0


@pytest.mark.parametrize("kw, action", [
    (dict(fields=FIELDS, category="c", market="IE"), "proceed"),
    (dict(fields=FIELDS, category=None, market="IE"), "confirm"),
    (dict(fields=FIELDS, category="c", market=None), "confirm"),
    (dict(fields={}, prompt="make me a sauce brief"), "confirm"),
    (dict(fields={}, brand="Fernhill Preserves"), "confirm"),
    (dict(fields={}), "ask"),
    (dict(fields={}, asked=True), "refuse"),
])
def test_zero_input_tree(kw, action):
    assert intake.assess(**kw)["action"] == action


def test_assumed_audience_marks_assumption_dependent():
    assert intake.assess({}, "c", "IE")["assumption_dependent"] is True
    full = {k: {"value": "v", "kind": "client_stated"} for k in intake.BRIEF_FIELDS}
    assert intake.assess(full, "c", "IE")["assumption_dependent"] is False


# ---------------------------------------------------------------- ladder

def test_ladder_tiers_and_score():
    assert ladder.clean_tier("Brave") == ("brave", False) and ladder.clean_tier(" SAFE ") == ("safe", False)
    assert ladder.clean_tier("wild") == ("stretch", True) and ladder.clean_tier(None) == ("stretch", True)
    assert ladder.total({d: 5 for d in ladder.SCORE_DIMS}) == 35
    assert ladder.total({}) == 7 and ladder.total({"fit": 99, "truth": 0, "ownability": "x"}) == 5 + 1 + 1 + 4


def test_live_llm_refuses_without_approval():
    with pytest.raises(PermissionError):
        LiveLLM()


def test_sort_prompt_asks_for_group_labels():
    assert '"group"' in prompt("sort") and "versions of one idea" in prompt("sort")


# ---------------------------------------------------------------- the rough cards the Deck reads

def test_cards_use_deck_maker_keys_and_extra_fields():
    res = result()
    cs = cards.cards(res)
    for c in cs:
        assert {"id", "name", "thought", "why", "mood", "references", "risks", "sketch", "tension", "tier", "assumes", "score", "proof_cases", "vote"} <= set(c)
        assert c["vote"] is None and c["assumes"] == ["budget_scope"]
    assert any("UNVERIFIED" in r for c in cs for r in c["references"])
    assert "[STRETCH]" in cards.render_text(res) and "No territories produced" in cards.render_text({"status": "ask", "gate": {"why": "nothing to read"}})


def test_an_unclear_tier_is_flagged_on_its_card():
    t = {**result()["territories"][0], "tier": "stretch", "tier_defaulted": True}
    assert any("tier unclear" in r for r in cards.card(t, {})["risks"])


def test_given_and_observed_claims_the_brief_does_not_bear_out_are_on_the_card():
    res = result()
    res["assumed_brief"]["fields"].append({"key": "insight", "value": "they never think about it", "tag": "inferred", "tag_claimed": "given"})
    res["territories"][1].update(tension_evidence="invented", tension_evidence_claimed="observed")
    risks = " ".join(r for c in cards.cards(res) for r in c["risks"])
    assert "called insight given" in risks and "called its tension observed" in risks


def test_restored_and_unjudged_seeds_carry_a_card_warning():
    res = result()
    for t in res["territories"]:
        t["kill_gate"] = {"judged": True, "strength": 2, "restored": True}
    assert all(any("restored after the kill gate" in r for r in c["risks"]) for c in cards.cards(res))
    res["territories"][1]["kill_gate"] = {"judged": False}
    res["territories"][0]["kill_gate"] = {"judged": True, "strength": 4}
    c = {x["id"]: x for x in cards.cards(res)}
    assert any("not judged by the kill gate" in r for r in c["s4"]["risks"]) and not any("kill gate" in r for r in c["s1"]["risks"])


def test_a_frame_reaches_the_deck_only_when_checked_or_approved_and_never_flagged():
    t = result()["territories"][0]
    frames = [{"path": "a.png", "flagged": True, "guard_checked": True}, {"path": "b.png", "guard_checked": False},
              {"path": "c.png", "approved": True, "prompt": "a kitchen"}]
    v = cards.card(t, {}, frames)["visual"]
    assert v["image"] == "c.png" and v["status"] == "illustrative, not final"
    assert cards.card(t, {}, frames[:2])["visual"] is None
