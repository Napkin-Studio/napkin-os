"""UAT 2026-12-10, items 4 and 5: a tender aims at the slide limit it states (within the type's cap and the ceiling), a scored team criterion is
answered on a presented slide, and a must-show slide only a person can fill is never shipped as a bare headline in a client export.
Offline: the type fixtures, no model call. Run from ``engine/``."""
from __future__ import annotations

import copy
import json
from pathlib import Path

import pytest

from deck import assemble, export_clean, inputs, less_text, profiles, spec, validate

TYPES = Path(__file__).parent / "fixtures" / "types"
FILES = {"a0": "a0_intake.json", "a": "a_requirements.json", "b": "b_storyline.json", "c": "c_territories.json", "d": "d_idea.json"}


@pytest.fixture(autouse=True)
def _reserve_on(monkeypatch):
    monkeypatch.setattr(spec, "RESERVE", True)


def _st(pid: str) -> dict:
    return {k: json.loads((TYPES / pid / f).read_text()) for k, f in FILES.items() if (TYPES / pid / f).exists()}


def _inp(pid: str, prompt: str | None = None):
    return inputs.load(None, prompt_text=prompt if prompt is not None else (TYPES / pid / "prompt.txt").read_text().strip())


def _build(pid: str, inp=None, st=None):
    return assemble.build(inp or _inp(pid), st or _st(pid), client="C", project="P", fmt="pitch", profile=profiles.load(pid))


def _types(deck) -> list:
    return [deck["slides"][s]["type"] for s in validate.presented(deck)]


# ---------------------------------------------------------------- item 5: the tender's own limit, not the short-prompt cap

def test_a_prompt_only_tender_aims_at_its_stated_limit_not_the_sketch_cap():
    """'Presentations are limited to 20 slides' in a short tender prompt: the target and the limit follow it, within the type's cap (18)
    and the ceiling (15), with a note; before, the sketch cap of 10 became the tender's hard limit ('at its 10-slide limit')."""
    deck = _build("tender_response")
    pr = deck["meta"]["present"]
    assert pr["limit"] == pr["target"] == spec.PRESENT_CEILING
    assert "20 slides are allowed" in pr["note"]
    assert deck["meta"]["length"]["follows_stated"] and deck["meta"]["length"]["max_slides"] == 18
    assert len(validate.presented(deck)) > spec.PRESENT_MAX   # what was held only for length came back
    assert deck["meta"].get("sketch")   # still a sketch, and its cover says so


def test_a_tender_limit_under_the_ceiling_is_its_target_and_its_limit():
    inp = _inp("tender_response", (TYPES / "tender_response" / "prompt.txt").read_text().replace("20 slides", "12 slides"))
    st = _st("tender_response")
    st["a"] = copy.deepcopy(st["a"])
    for c in st["a"].get("scoring") or []:
        c["page_limit"] = ""
    st["a"]["rules"] = [r for r in st["a"].get("rules") or [] if "20" not in str(r.get("text"))]
    pr = _build("tender_response", inp, st)["meta"]["present"]
    assert pr["target"] == pr["limit"] == 12 and "note" not in pr


def test_a_limit_in_the_clan_scope_field_is_read():
    """Owner (2026-12-10): the Clan's structured fields first: a slide limit in budget_and_scope sets the tender's target."""
    inp = _inp("tender_response", "Harbour County Council seeks an agency for its recycling campaign.")
    inp.brief["budget_and_scope"] = {**inp.brief.get("budget_and_scope", {}), "value": "Fee up to 80k. Presentations are limited to 13 slides.", "kind": "brief-maker"}
    got = assemble.stated_limit(inp, [], [])
    assert got and got["max_slides"] == 13 and got["source"] == "the brief's stated limit"


def test_types_with_their_own_target_keep_the_sketch_cap():
    """Only a type with no target of its own (the tender) follows a stated limit past the sketch cap."""
    inp = _inp("agency_pitch", "Lumen Water wants a campaign. The pitch is limited to 14 slides.")
    length = assemble._length_for(profiles.load("agency_pitch"), [], [], inp, sketch=True)
    assert length["max_slides"] == spec.SKETCH_MAX_SLIDES and not length.get("follows_stated")


# ---------------------------------------------------------------- item 5: the team criterion is presented, filled or marked to fill

def test_a_scored_team_criterion_brings_its_team_slide_into_the_story():
    deck = _build("tender_response")
    assert "team" in _types(deck)
    assert not any(it["type"] == "team" for it in deck.get("reserve") or [])


def test_the_team_criterion_answer_reads_the_team_the_person_supplied():
    """A tender's written answer on its team criterion that cites nothing is filled from the person's own supply card (answer:q_supply_team),
    as the team slide is: their lines, word for word, cited; never invented."""
    sl = assemble._slide("criterion_answer", "Team and personnel", [{"kind": "bullets", "items": [
        {"text": assemble._placeholder("Team and personnel", "the team", "who"), "human": True}]}], status="needs_human")
    sl["criterion"] = "Team and personnel"
    other = assemble._slide("criterion_answer", "Insight", [{"kind": "bullets", "items": [
        {"text": assemble._placeholder("Insight", "x", "y"), "human": True}]}], status="needs_human")
    other["criterion"] = "Insight and campaign strategy"
    inp = _inp("tender_response")
    assert assemble._fill_human_only([sl, other], inp) == []   # nothing supplied: both stay marked to fill
    inp.answers = {"q_supply_team": {"text": "Aoife Byrne, Strategy Director\nCian Doyle, Creative Lead", "by": "human:ann"}}
    assert assemble._fill_human_only([sl, other], inp) == ["criterion_answer"]
    assert [i["text"] for i in sl["blocks"][0]["items"]] == ["Aoife Byrne, Strategy Director", "Cian Doyle, Creative Lead"]
    assert sl["status"] == "from_source" and sl["blocks"][0]["items"][0]["refs"] == ["answer:q_supply_team"]
    assert other["status"] == "needs_human"


# ---------------------------------------------------------------- item 5: never a bare headline in the client export

def _human_slide(stype="team"):
    return {"type": stype, "title": "The team you would work with", "status": "needs_human", "blocks": [{"kind": "bullets", "items": [
        {"text": "Proposed (not given by the client): a named person [project lead]. To confirm: name and one-page CV.", "human": True}]}],
        "claims": [], "requirements": [], "footnotes": []}


def test_clean_export_keeps_the_to_supply_cards_on_a_presented_slide_that_has_nothing_else():
    """UAT: the credentials team and work slides and the tender's team answer were shipped as a headline alone, their cards moved off.
    The cards stay (dashed 'To supply'), so the slide reads as waiting for the person; a slide with its own words still loses them."""
    deck = {"meta": {}, "order": ["s01", "s02", "s03"], "slides": {
        "s01": {"type": "title", "title": "C: P", "status": "drafted", "blocks": []},
        "s02": _human_slide(),
        "s03": {**_human_slide("credentials"), "title": "Work", "blocks": [{"kind": "text", "text": "We ran the county's last campaign."}]
                + _human_slide()["blocks"]}}}
    export_clean.scrub(deck)
    items = deck["slides"]["s02"]["blocks"][0]["items"]
    assert items and items[0]["human"] and "To confirm" not in items[0]["text"]
    assert not any(b.get("items") for b in deck["slides"]["s03"]["blocks"])   # the slide has its own words: the card leaves for the list
    assert deck["slides"]["s03"]["blocks"][0]["text"].startswith("We ran")


def test_a_clean_tender_and_credentials_export_has_no_bare_headline(monkeypatch):
    for pid in ("tender_response", "credentials"):
        deck = _build(pid)
        cards = {sid for sid in validate.presented(deck) if export_clean._human_cards(deck["slides"][sid]) and deck["slides"][sid]["type"] != "title"}
        # UAT 2026-12-10: the tender's team criterion (scored) is presented to fill; the credentials team and work of placeholders only wait
        # in the reserve (assemble.fill_presented), under the reserve rule
        assert cards or (pid == "credentials" and spec.RESERVE), pid
        export_clean.scrub(deck)
        for sid in cards:
            s = deck["slides"][sid]
            assert export_clean._body(s["blocks"]), (pid, sid, s["type"], s["title"])


# ---------------------------------------------------------------- UAT RT3: the tender's audience on screen, and whose limit 15 is

@pytest.mark.parametrize("n", [12, 8])
def test_a_tenders_audience_requirement_is_answered_on_a_presented_slide_at_its_length(n):
    """UAT RT3: 'Reach adults aged 25 to 54' was answered on no presented slide (its audience slide waited in the reserve while the deck was at
    its length). A buyer scores a tender against what it states: the audience's only home slide stays presented, like a mandatory's."""
    inp = _inp("tender_response", (TYPES / "tender_response" / "prompt.txt").read_text().replace("20 slides", f"{n} slides"))
    deck = _build("tender_response", inp)
    row = next(r for r in deck["meta"]["requirement_coverage"]["rows"] if r["kind"] == "audience")
    assert row["status"] == "answered", row
    assert "audience" in _types(deck)
    assert len(validate.presented(deck)) <= deck["meta"]["present"]["limit"]


def test_the_ceiling_is_said_as_the_decks_own_rule_never_as_the_tenders_limit():
    """UAT RT3: a tender allowing 20 slides (type cap 18) said 'The deck is at its 15-slide limit' on every held slide. 15 is the presented
    deck's own ceiling (a deliberate choice): it says the presented deck keeps to 15 and the rest are in the appendix."""
    assert assemble.at_limit_why(spec.PRESENT_CEILING, "a deck never presents more than 15") == \
        f"The presented deck keeps to {spec.PRESENT_CEILING} slides; the rest are in the appendix"
    assert assemble.at_limit_why(12, "the buyer's stated limit") == "The deck is at its 12-slide limit (the buyer's stated limit)"
