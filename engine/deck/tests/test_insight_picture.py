"""deck-type-flows step 6 (owner, 10 Dec 2026): up to 7 pictures a deck (was 5), and the insight slide takes a picture of the person in
their moment, written from that slide's own words, under the same lint, cap and presented-only rules as every other picture. Offline: no
model, no Runway, no spend. Every brand and brief is invented."""
from __future__ import annotations

import pytest

from deck import imagegen, images, layouts, picture_controls as pc, profiles, scene, spec
from visuals import jobs


def _deck(types: list, appendix_after: int | None = None) -> dict:
    order = [f"s{i:02d}" for i in range(1, len(types) + 1)]
    slides = {sid: {"type": t, "title": f"{t} slide", "blocks": []} for sid, t in zip(order, types)}
    if appendix_after is not None:
        order.insert(appendix_after, "sapx")
        slides["sapx"] = {"type": "appendix", "title": "Appendix", "blocks": []}
    return {"order": order, "slides": slides, "meta": {}}


def _cands(deck: dict) -> list:
    return [{"sid": sid, "slot": "picture"} for sid in deck["order"] if deck["slides"][sid]["type"] in spec.PICTURE_SLIDE_TYPES]


def test_the_cap_is_seven():
    assert scene.MAX_PICTURES == 7 and scene.MIN_PICTURES == 3
    assert "insight" in scene.ROLES and "insight" in spec.PICTURE_SLIDE_TYPES and "insight" in pc.WANT_TYPES


@pytest.mark.parametrize("mockups", [True, False])
def test_the_insight_gets_a_picture_after_the_audience(monkeypatch, mockups):
    monkeypatch.setattr(spec, "MOCKUPS", mockups)
    deck = _deck(["title", "objective", "insight", "proposition", "idea", "execution", "execution", "audience", "next_step"])
    got = [deck["slides"][c["sid"]]["type"] for c in scene.slots_for(deck, _cands(deck))]
    if mockups:
        assert got == ["title", "idea", "execution", "execution", "audience", "insight"]
    else:
        assert got == ["title", "idea", "execution", "audience", "insight"]
    assert len(got) <= scene.MAX_PICTURES


def test_a_held_back_insight_takes_no_picture():
    """Presented slides first: an insight behind the Appendix divider (an alternative, held back) is never planned."""
    deck = _deck(["title", "idea", "execution", "insight"], appendix_after=3)
    got = [deck["slides"][c["sid"]]["type"] for c in scene.slots_for(deck, _cands(deck))]
    assert "insight" not in got and got[0] == "title"


def test_seven_is_the_most_even_with_more_places():
    deck = _deck(["title", "insight", "idea"] + ["execution"] * 5 + ["audience"])
    got = scene.slots_for(deck, _cands(deck))
    assert len(got) <= scene.MAX_PICTURES


def test_seven_pictures_fit_under_the_picture_cap():
    """The cost cap still holds: the stage g call plus seven pictures at the gap fill's dearest model stay under the default cap, and the
    cap (never the count) is what stops a deck first."""
    dearest = max(pc.usd_for(pc.OPS["generate"]["model"]), pc.usd_for(pc.OPS["generate"]["fallback"]))
    assert jobs.SUBJECTS_ESTIMATE_USD + scene.MAX_PICTURES * dearest <= spec.PICTURE_CAP_USD_DEFAULT
    assert pc.deck_cap(None) == spec.PICTURE_CAP_USD_DEFAULT and pc.deck_cap(None, 99) <= pc.CAP_CEILING_USD
    assert pc.fill_model(0.0) is None   # nothing is made past the cap


def test_the_insight_card_reads_its_own_tension_never_a_quote_or_meta():
    s = {"type": "insight", "title": "People watch water leave and never count it", "blocks": [
        {"kind": "statement", "text": "People watch it pour away, yet never count it as using anything.", "refs": ["e1"]},
        {"kind": "text", "text": "So the moment to speak is at the tap.", "refs": ["e2"]},
        {"kind": "small", "basis": "meta", "text": "Our insight, drawn from the evidence below."},
        {"kind": "quote", "text": "I never think about it.", "refs": ["e3"]},
        {"kind": "stat", "text": "40% of use", "refs": ["e4"]},
        {"kind": "text", "text": "an internal line", "internal": True}]}
    got = imagegen.own_words(s)
    assert got == ["People watch it pour away, yet never count it as using anything.", "So the moment to speak is at the tap."]
    aud = {**s, "type": "audience"}   # other slides read their creative words only, as before (their recorded requests stay valid)
    assert imagegen.own_words(aud) == imagegen.creative_blocks(aud) == []


def test_stage_g_is_told_the_insight_role(monkeypatch):
    monkeypatch.setattr(spec, "PICTURE_PLAN", True)
    deck = _deck(["title", "insight"])
    deck["slides"]["s02"]["blocks"] = [{"kind": "statement", "text": "They see it leave and never count it.", "refs": ["e1"]}]
    cands = [{"sid": "s02", "slot": "picture", "key": "insight:x.picture", "aspect": "4:3", "anchor": {"ref": None}}]
    inp = type("I", (), {"brief": {}})()
    req = imagegen.subject_request(deck, inp, [], cands, [])
    row = req["slots"][0]
    assert row["picture_role"] == "insight" and row["blocks"] == ["They see it leave and never count it."]
    assert row["role"] == imagegen.COMPOSITION["insight"]
    assert imagegen.TEMPLATES["insight"]


@pytest.mark.parametrize("generate,want", [("all", True), ("cover", False), ("none", False)])
def test_an_insight_is_wanted_only_where_it_can_be_made(generate, want):
    """A credentials deck (cover only) or a tender (none) is never left one short that nothing could fill."""
    deck = _deck(["title", "insight", "next_step"])
    got = [sid for sid, _ in pc.wanted(deck, "creative_cover", None, generate)]
    assert ("s02" in got) is want and "s01" in got


def test_the_insight_slot_is_made_with_the_creative_slides():
    deck = _deck(["title", "insight", "objective"])
    images.add_empty_slots(deck, "creative_cover")
    assert deck["slides"]["s02"]["slots"]["picture"]["image"]["status"] == "empty"
    assert "slots" not in deck["slides"]["s03"]


def test_a_layout_draws_the_insight_beside_its_picture(monkeypatch):
    monkeypatch.setattr(spec, "LOOK_V3", True)   # the production look: picture_column is one of its layouts
    lib = layouts.load()
    assert "insight" in lib["picture_column"]["for_types"]
    rec = profiles.recipe(profiles.load("agency_pitch"), "pitch")
    assert (rec.get("layouts") or {}).get("insight", [None])[0] == "picture_column"


@pytest.mark.parametrize("pid", ["agency_pitch", "creative_work", "credentials", "investor_seed", "tender_response"])
def test_each_type_plans_pictures_on_its_presented_lineup_only(pid, monkeypatch):
    """Each type presents its own line-up; its alternatives are held back. The plan takes presented slides only, within the type's own
    picture policy, never more than seven."""
    monkeypatch.setattr(spec, "MOCKUPS", True)
    p = profiles.load(pid)
    lineup, alts = list(p.get("lineup") or []), list(p.get("alternatives") or [])
    deck = _deck(lineup + alts, appendix_after=len(lineup))
    images.add_empty_slots(deck, "creative_cover")
    gen = profiles.recipe(p, "pitch")["pictures"]["generate"]
    cands = imagegen.candidate_slots(deck, [], gen)
    got = scene.slots_for(deck, cands)
    shown = set(deck["order"][:len(lineup)])
    assert all(c["sid"] in shown for c in got) and len(got) <= scene.MAX_PICTURES
    types_ = [deck["slides"][c["sid"]]["type"] for c in got]
    if gen == "all" and "insight" in lineup:
        assert "insight" in types_
    if gen != "all":
        assert set(types_) <= set(imagegen.GENERATE_TYPES[gen])


def test_the_types_picture_policy_is_what_the_plan_reads():
    gens = {pid: profiles.recipe(profiles.load(pid), "pitch")["pictures"]["generate"] for pid in profiles.ids()}
    assert gens.get("credentials") == "cover" and gens.get("tender_response") == "none" and gens.get("agency_pitch") == "all"
