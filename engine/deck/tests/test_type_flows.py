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


def _type_deck(pid: str, extra: dict | None = None):
    st = {k: json.loads((TYPES / pid / f).read_text()) for k, f in FILES.items() if (TYPES / pid / f).exists()}
    st.update(extra or {})
    inp = inputs.load(None, prompt_text=(TYPES / pid / "prompt.txt").read_text().strip())
    inp.docs = {"pack": {"name": "Pack", "text": "x " * spec.SKETCH_DOC_CHARS, "pages": 1}}
    p = profiles.load(pid)
    builder = assemble.build_investor if p["kind"] == "investor" else assemble.build
    return builder(inp, st, client="Fixture Client", project="Fixture Project", profile=p)


def _close(deck):
    return next((deck["slides"][x] for x in validate.presented(deck) if deck["slides"][x]["type"] == "next_step"), None)


@pytest.mark.parametrize("pid", ["creative_work", "credentials", "tender_response"])
def test_each_type_closes_its_own_way(production, pid):
    """UAT 2026-12-10: every type ended 'Agree ... as the campaign platform', which fits only an agency pitch."""
    close = _close(_type_deck(pid))
    assert close is not None and close["title"] == profiles.load(pid)["close"]["title"]
    assert "campaign platform" not in json.dumps(close["blocks"])


def test_the_agency_pitch_still_asks_to_agree_the_platform(production):
    assert "campaign platform" in json.dumps(_close(_type_deck("agency_pitch"))["blocks"])


def test_every_tender_criterion_is_answered_on_a_presented_slide(production):
    """A criterion only the agency can answer (its team) is presented marked to fill, never held back: the buyer scores what is shown."""
    crits = {c["criterion"] for c in _type_scoring("tender_response")}
    answers = [{"criterion": c, "title": f"Our answer on {c.lower()}", "points": [{"text": f"A sourced point on {c.lower()}.", "refs": ["brief:objectives"]}]}
               for c in sorted(crits) if c != "Team and personnel"]
    answers.append({"criterion": "Team and personnel", "points": [], "needs": "the agency's named team and their roles"})
    deck = _type_deck("tender_response", {"d_criteria": {"answers": answers}})
    shown = {deck["slides"][x].get("criterion") for x in validate.presented(deck) if deck["slides"][x]["type"] == "criterion_answer"}
    assert crits and crits <= shown, (crits, shown)
    assert not [it for it in deck.get("reserve") or [] if it["type"] == "criterion_answer"]
    team = next(deck["slides"][x] for x in validate.presented(deck) if deck["slides"][x].get("criterion") == "Team and personnel")
    assert team["title"].startswith("For you to fill: Team and personnel"), team["title"]   # a clear slide to fill, one card per thing to supply
    assert [i["text"].split(": ", 1)[1].split(".")[0] for i in team["blocks"][0]["items"]] == ["the agency's named team and their roles"]


def test_a_criterion_to_fill_is_one_card_for_its_one_need(production):
    """UAT G6: the team criterion's supply line, split at its commas and semicolons, made four cards that read 'Proposed (not given by the
    client): roles. To settle: the agency supplies it.' One need is one card, in the line's own words."""
    from deck import assemble
    crits = {c["criterion"] for c in _type_scoring("tender_response")}
    answers = [{"criterion": c, "title": f"Our answer on {c.lower()}", "points": [{"text": f"A sourced point on {c.lower()}.", "refs": ["brief:objectives"]}]}
               for c in sorted(crits) if c != "Team and personnel"]
    need = "Supply a team document: named people; their roles on this campaign; relevant experience and credentials; time commitment."
    answers.append({"criterion": "Team and personnel", "points": [], "needs": need})
    deck = _type_deck("tender_response", {"d_criteria": {"answers": answers}})
    team = next(deck["slides"][x] for x in validate.presented(deck) if deck["slides"][x].get("criterion") == "Team and personnel")
    items = team["blocks"][0]["items"]
    assert len(items) == 1 and spec.labelled_placeholder(items[0]["text"])
    assert "a team document: named people; their roles on this campaign; relevant experience and credentials; time commitment" in items[0]["text"]
    assert assemble.need_words("Provide the agency's case studies.") == "the agency's case studies"


def test_fill_parts_lists_a_needs_line_in_its_own_words():
    from deck import assemble
    assert assemble.fill_parts("Supply a team document: named people, their roles on this campaign, relevant experience and credentials, "
                               "and time commitment.") == ["named people", "their roles on this campaign", "relevant experience and credentials", "time commitment"]
    assert assemble.fill_parts("the written answer") == ["the written answer"]
    assert assemble.fill_parts("") == []


def test_a_credentials_deck_presents_its_team_and_work_to_fill_and_its_questions(production):
    """UAT 2026-12-10 (a credentials deck with no team, past work or 'who we are' slide: 4 of 6 requirements unanswered; the questions in
    the appendix): the team and the work are the point of a chemistry meeting, so with nothing supplied they are presented as designed
    'for you to fill' slides (fill_on_screen), each asking its question on what needs you; 'who we are' and 'work like theirs' are answered
    there; the questions are presented."""
    p = profiles.load("credentials")
    assert p["fill_on_screen"] == ["team", "credentials"] and "questions" in p["lineup"] and not profiles.validate_profile(p)
    deck = _type_deck("credentials")
    shown = {deck["slides"][x]["type"]: deck["slides"][x] for x in validate.presented(deck)}
    for t in ("team", "credentials"):
        sl = shown[t]
        assert sl["title"].startswith("For you to fill") and sl["supply_ask"].startswith("supply "), sl["title"]
        items = sl["blocks"][-1]["items"]
        assert len(items) >= 2 and all(i["human"] and spec.labelled_placeholder(i["text"]) for i in items)
    if any(deck["slides"][x]["type"] == "questions" for x in deck["order"]):
        assert "questions" in shown
    from deck import pitch_ready
    asks = pitch_ready.needs_person(deck)   # what needs you: one question per slide to fill
    assert any("who the agency is" in a for a in asks) and any("names, roles" in a for a in asks), asks


def test_who_we_are_and_past_work_are_answered_by_the_agencys_own_slides():
    homes = lambda t, k="message": assemble.req_homes({"kind": k, "text": t})   # noqa: E731
    assert {"credentials", "team"} <= set(homes("Show Ardent Foods who we are."))
    assert "credentials" in homes("Show what work like Ardent Foods' looks like (relevant example work).", "scope")
    assert "team" in homes("Show Ardent Foods who the team is.", "team")
    assert homes("Raise household recycling by 8% in 12 months.", "objective") == assemble.REQ_HOME["objective"]


def test_who_we_are_comes_from_the_agencys_own_document_when_it_has_one(production):
    """With a 'Who we are' section in the person's own document, the work slide opens with those lines, cited to it, and asks only for the
    work; never a line of the engine's own."""
    st = {k: json.loads((TYPES / "credentials" / f).read_text()) for k, f in FILES.items() if (TYPES / "credentials" / f).exists()}
    inp = inputs.load(None, prompt_text=(TYPES / "credentials" / "prompt.txt").read_text().strip())
    inp.docs = {"agency": {"name": "Agency", "text": "[p1]\nWho we are\nFieldhouse is a 40-person independent agency in Dublin.\n", "pages": 1}}
    deck = assemble.build(inp, st, client="Fixture Client", project="Fixture Project", profile=profiles.load("credentials"))
    cr = next(deck["slides"][x] for x in validate.presented(deck) if deck["slides"][x]["type"] == "credentials")
    first = cr["blocks"][0]["items"][0]
    assert first["text"] == "Fieldhouse is a 40-person independent agency in Dublin." and first["refs"] == ["doc:agency#p1"]
    assert not cr["title"].startswith("For you to fill") and "who the agency is" not in cr["supply_ask"]
    assert all(i["human"] for i in cr["blocks"][-1]["items"])


def test_a_core_slide_with_material_is_presented_and_one_of_placeholders_only_when_scored_or_a_must_have():
    from deck import assemble
    ph = {"type": "team", "status": "needs_human", "requirements": [], "blocks": [{"kind": "bullets", "items": [{"text": "x", "human": True}]}]}
    filled = {**ph, "status": "drafted", "blocks": [{"kind": "bullets", "items": [{"text": "Ana leads it.", "refs": ["doc:1"]}]}]}
    assert assemble.fill_presented(filled)
    assert not assemble.fill_presented(ph)
    assert assemble.fill_presented(ph, fill_on_screen=["team"])
    assert assemble.fill_presented({**ph, "requirements": ["R5"]}, mandatory={"R5"})
    assert assemble.fill_presented(ph, scoring=[{"criterion": "Team and personnel", "parts": []}])


def test_an_investor_deck_presents_its_founders_as_a_slide_to_fill_with_its_question_on_needs_you(production):
    p = profiles.load("investor_seed")
    assert p.get("fill_on_screen") == ["founders"] and not profiles.validate_profile(p)
    p["fill_on_screen"] = ["market"]
    assert any("fill_on_screen" in e for e in profiles.validate_profile(p))
    deck = _type_deck("investor_seed")
    fo = [deck["slides"][x] for x in validate.presented(deck) if deck["slides"][x]["type"] == "founders"]
    assert len(fo) == 1 and fo[0]["title"].startswith("For you to fill") and fo[0]["supply_ask"].startswith("supply ")
    items = fo[0]["blocks"][0]["items"]
    assert len(items) >= 2 and all(i["human"] and spec.labelled_placeholder(i["text"]) for i in items)
    from deck import pitch_ready
    pitch_ready.needs_person(deck)
    assert any(n.get("slide") and fo[0]["supply_ask"] in n["text"] for n in deck["meta"].get("needs_you") or [])


def test_a_core_type_must_be_in_the_spine():
    p = profiles.load("credentials")
    p["core"] = ["execution"]
    assert any("core" in e for e in profiles.validate_profile(p))


def _type_scoring(pid: str) -> list:
    return json.loads((TYPES / pid / "a_requirements.json").read_text()).get("scoring") or []


# ---------------------------------------------------------------- type-flows step 2: each type's line-up, and only what it uses is written

def test_a_creative_work_session_presents_its_routes_not_the_pitch(production):
    """UAT 2026-12-10: the work session presented the pitch's line-up and held back the routes it exists to show."""
    shown = _types(_type_deck("creative_work"))
    assert shown.count("territory") >= 2, shown


def test_a_scope_asking_to_see_the_routes_is_answered_by_the_routes_slides():
    """UAT 2026-12-10 (creative work session): R1 'showing the creative routes as work in progress' is a scope requirement whose homes
    (channel roles, process) were held, so it went unanswered while three route slides were presented."""
    r = {"id": "R1", "kind": "scope", "text": "Hold a tissue session before the pitch, showing the creative routes as work in progress."}
    assert {"territory_choice", "territory"} <= set(assemble.req_homes(r)) and "channel_roles" in assemble.req_homes(r)
    assert assemble.req_homes({"id": "R2", "kind": "scope", "text": "Media planning across radio and outdoor."}) == assemble.REQ_HOME["scope"]
    assert assemble.req_homes({"id": "R3", "kind": "audience", "text": "Adults who like new routes to work."}) == ["audience"]


def test_the_agency_pitch_keeps_its_own_designed_order(production):
    """The agency pitch's show-the-work order is its flow already: it has no line-up on top, and writes every part as before."""
    assert profiles.wanted_types(profiles.load("agency_pitch")) is None
    shown = _types(_type_deck("agency_pitch"))
    assert "idea" in shown and "execution" in shown


def test_a_slide_outside_the_line_up_waits_beside_the_deck_not_lost(production):
    deck = _type_deck("creative_work")
    shown = set(_types(deck))
    held = {it["type"] for it in deck.get("reserve") or []}
    assert "timeline" not in shown and "timeline" in held


def test_every_line_up_stays_within_the_ten_slide_target(production):
    for pid in ("creative_work", "credentials"):
        deck = _type_deck(pid)
        assert len(validate.presented(deck)) <= deck["meta"]["present"]["target"], pid


def test_every_line_up_and_alternative_is_in_the_types_menu():
    for pid in profiles.ids():
        p = profiles.load(pid)
        assert not profiles.validate_profile(p)
        assert not p.get("lineup") or "title" in p["lineup"]


def test_no_line_up_writes_everything_as_before():
    assert profiles.wanted_types(None) is None
    p = profiles.load("creative_work")
    p.pop("lineup")
    assert profiles.wanted_types(p) is None


def test_the_idea_stage_writes_only_the_plan_and_case_fields_the_type_uses(monkeypatch):
    """An investor-like type that uses no plan slide never pays for the plan part; the case part asks only for what is used."""
    from deck import stages
    asked = []

    def fake_call(stage, text, system):
        asked.append(text)
        if "<part name=\"plan\">" in text:
            return {"measurement": [], "measurement_title": "M"}, {"usd": 0.01, "calls": 1}
        if "<part name=\"case\">" in text:
            return {"competition": {"title": "C", "alternatives": []}, "chain": {}}, {"usd": 0.01, "calls": 1}
        return {"campaign_line": "L", "idea": "I", "executions": [{"id": "x1", "channel": "Outdoor"}]}, {"usd": 0.01, "calls": 1}

    monkeypatch.setattr(stages, "_call", fake_call)
    monkeypatch.setattr(stages, "missing_fields", lambda *a, **k: [])
    stages.idea_in_parts("brief", "system", [], wanted={"title", "idea", "execution", "competition"})
    assert not [t for t in asked if "<part name=\"plan\">" in t]
    case = [t for t in asked if "<part name=\"case\">" in t]
    assert len(case) == 1 and "competition, chain" in case[0] and "risks" not in case[0].split("<part name=\"case\">")[1]


def test_without_a_line_up_the_idea_stage_still_writes_every_part(monkeypatch):
    from deck import stages
    asked = []
    monkeypatch.setattr(stages, "_call", lambda stage, text, system: (asked.append(text) or ({"executions": []}, {"usd": 0, "calls": 1})))
    monkeypatch.setattr(stages, "missing_fields", lambda *a, **k: [])
    stages.idea_in_parts("brief", "system", [], wanted=None)
    assert any("<part name=\"plan\">" in t for t in asked) and any(stages.CASE_PART in t for t in asked)


def test_an_investor_deck_always_shows_its_founders_slide_marked_to_fill(production):
    """UAT 2026-12-10 rebuild: a three-sentence prompt gave no founders section, and the deck left the slide out altogether."""
    deck = _type_deck("investor_seed", {"i": {**json.loads((TYPES / "investor_seed" / "i_investor.json").read_text()),
                                              "sections": [s for s in json.loads((TYPES / "investor_seed" / "i_investor.json").read_text())["sections"] if s.get("type") != "founders"]}})
    founders = [deck["slides"][x] for x in validate.presented(deck) if deck["slides"][x]["type"] == "founders"]
    assert founders and founders[0]["status"] == "needs_human"


def test_a_claim_written_as_a_bare_sentence_is_kept_as_an_unsourced_claim():
    """Live tender 2026-12-10: stage b's reframe gave its claims as plain strings and the build crashed (claims[i].get)."""
    sl = assemble._slide("real_question", "T", [{"kind": "statement", "text": "x"}], claims=["The scope is a campaign (prompt:1).", ""])
    assert sl["claims"] == [{"text": "The scope is a campaign (prompt:1).", "refs": [], "basis": "opinion"}]


def test_the_investor_ask_says_the_round_the_prompt_states(production):
    """UAT 2026-12-10: stage i wrote no ask section; the prompt says 'raising a seed round of 1500000 euro', and the ask slide was an
    empty 'to be filled in by the founders' card. It now states the round from the prompt, cited, and only the use of funds is to fill."""
    i = json.loads((TYPES / "investor_seed" / "i_investor.json").read_text())
    deck = _type_deck("investor_seed", {"i": {**i, "sections": [s for s in i["sections"] if s.get("type") != "ask"]}})
    ask = [deck["slides"][x] for x in validate.presented(deck) if deck["slides"][x]["type"] == "ask"]
    assert ask, _types(deck)
    items = [it for b in ask[0]["blocks"] for it in b.get("items") or []]
    assert items[0]["text"].startswith("Fenwick Labs is raising a seed round of 1500000 euro") and items[0]["refs"] == ["prompt:1"]
    assert "to be filled in" not in ask[0]["title"] and any(it.get("human") for it in items)   # the use of funds is still the founders'


def test_a_scaled_amount_traces_to_the_source_figure_exactly_and_keeps_its_words():
    """UAT 2026-12-10: 'We are raising €1.5 million' became 'We are raising million': 1.5 was not in the inputs (they say 1500000 euro),
    so the figure guard took the number off and left its scale word. A scaled figure is read at its full value too and traces only by
    exact equality (the fact checks are not loosened: 2.5 million or a bare 1.5 still fail); an untraced one goes with its scale word."""
    from deck import figures
    assert validate.scaled_figures("We are raising €1.5 million, €2m and 500k; 5m of pipe.") == {1.5: 1500000.0, 2.0: 2000000.0, 500.0: 500000.0}
    assert validate.untraced(1.5, set(), {1500000.0})   # unchanged: a bare 1.5 is not a fact the inputs state
    assert figures.reword("We are raising €2.5 million to build it.", {2.5}, lambda n: False) == "We are raising to build it."


def test_the_figure_guard_keeps_a_scaled_amount_the_prompt_states_and_cuts_one_it_does_not(production):
    i = json.loads((TYPES / "investor_seed" / "i_investor.json").read_text())
    obj = {"type": "objective", "title": "The round", "points": [{"text": "We are raising €1.5 million to build our irrigation tools.", "refs": ["prompt:1"]},
                                                                 {"text": "We will reach €2.5 million in sales by 2027.", "refs": ["prompt:1"]}]}
    deck = _investor({**i, "sections": [obj] + i["sections"]})
    inp = inputs.load(None, prompt_text=(TYPES / "investor_seed" / "prompt.txt").read_text().strip())
    from deck import figures
    figures.guard(deck, inp)
    words = json.dumps([deck["slides"][x]["blocks"] for x in deck["order"] if deck["slides"][x]["type"] == "objective"], ensure_ascii=False)
    assert "€1.5 million" in words and "2.5" not in words and "raising million" not in words
    found = validate.run(deck, inp)
    assert not [f for f in found if f["check"] == "numbers_trace" and "1.5" in f["message"]]


def test_an_investor_deck_with_material_for_its_whole_line_up_presents_all_twelve(production):
    """UAT 2026-12-10: the investor deck aimed at the agency pitch's ten (spec.PRESENT_MAX), not its own target of 12, so with every line-up
    section written one (competition) was held back. A type's own length.target is the presented target now."""
    lineup = profiles.load("investor_seed")["lineup"]
    secs = [{"type": t, "title": f"The {t.replace('_', ' ')} in one line", "points": [{"text": f"What the pilot shows on {t.replace('_', ' ')}.", "refs": ["prompt:3"]}]}
            for t in lineup if t != "title"]
    deck = _investor({"cover": {"title": "Fenwick Labs"}, "sections": secs})
    assert deck["meta"]["present"]["target"] == 12
    assert _types(deck) == lineup, _types(deck)


def test_the_ask_reads_the_brief_clan_budget_field_before_the_prompt(production):
    """Owner: 'use clan fields'. A settled budget_scope (a Brief Maker .clan's budget_and_scope) states the round on the ask slide, cited to
    the brief field and the person's words behind it, before any prompt sentence; an unsettled one ('to confirm'), or one no fact backs, is
    passed over for the prompt."""
    i = json.loads((TYPES / "investor_seed" / "i_investor.json").read_text())
    st = {"i": {**i, "sections": [s for s in i["sections"] if s.get("type") != "ask"]}}
    stated = {"from_intake": True, "kind": "sourced", "refs": ["prompt:1"]}
    for budget, extra, want, refs in (("Seed round of €1.5m for 18 months of runway.", stated, "Seed round of €1.5m", ["brief:budget_scope", "prompt:1"]),
                                      ("To confirm: €1.5m", stated, "Fenwick Labs is raising", ["prompt:1"]),
                                      # owner: only facts go up: a brief value with nothing behind it is not put on the slide
                                      ("Seed round of €3m.", {"kind": "brief-maker"}, "Fenwick Labs is raising", ["prompt:1"])):
        inp = inputs.load(None, prompt_text=(TYPES / "investor_seed" / "prompt.txt").read_text().strip())
        inp.docs = {"pack": {"name": "Pack", "text": "x " * spec.SKETCH_DOC_CHARS, "pages": 1}}
        inp.brief["budget_scope"] = {**inp.brief["budget_scope"], "value": budget, **extra}
        deck = assemble.build_investor(inp, st, client="Fixture Client", project="Fixture Project", profile=profiles.load("investor_seed"))
        ask = next(deck["slides"][x] for x in validate.presented(deck) if deck["slides"][x]["type"] == "ask")
        first = ask["blocks"][0]["items"][0]
        assert first["text"].startswith(want) and first["refs"] == refs, first


def test_an_approved_lineup_slide_the_story_did_not_write_is_held_with_why_never_dropped(production):
    """UAT RT3 34: 'Make it a 12-slide deck.' The storyline sign-off listed the investor line-up (market, business model and competition
    among them) and the person approved it; stage i wrote nothing for those three and the deck came out 8 + 1 appendix with no word about
    them. Each approved slide is presented, or held with why: in Held back, on what needs you, in the length line and in its notes."""
    from deck import pitch_ready
    i = json.loads((TYPES / "investor_seed" / "i_investor.json").read_text())
    i["sections"] = [x for x in i["sections"] if x.get("type") not in ("market", "business_model", "competition")]
    st = {k: json.loads((TYPES / "investor_seed" / f).read_text()) for k, f in FILES.items() if (TYPES / "investor_seed" / f).exists()}
    st["i"] = i
    inp = inputs.load(None, prompt_text=(TYPES / "investor_seed" / "prompt.txt").read_text().strip() + " Make it a 12-slide deck.")
    inp.docs = {"pack": {"name": "Pack", "text": "x " * spec.SKETCH_DOC_CHARS, "pages": 1}}
    p = profiles.load("investor_seed")
    deck = assemble.build_investor(inp, st, client="Fixture Client", project="Fixture Project", profile=p)
    pitch_ready.needs_person(deck)
    shown = set(_types(deck))
    held = {it["type"]: it for it in deck.get("reserve") or []}
    needs = " ".join(n["text"] for n in deck["meta"].get("needs_you") or [])
    for t in [t for t in p["lineup"] if t != "title"]:
        if t in shown:
            continue
        assert t in held, (t, shown, list(held))
        assert held[t]["held"] == "to_supply"
        assert "storyline you approved" in held[t]["slide"]["notes"]
        assert held[t]["title"].rstrip(".") in deck["meta"]["present"]["short"]
    for t in ("market", "business_model", "competition"):
        assert t in held and f"{spec.SLIDE_TYPES[t]['section']}: in the storyline you approved" in needs, needs
    # the person's own line-up without the market: nothing is held for it
    deck = assemble.build_investor(inp, st, client="Fixture Client", project="Fixture Project",
                                   profile=profiles.with_lineup(p, [t for t in p["lineup"] if t != "market"]))
    assert "market" not in {it["type"] for it in deck.get("reserve") or []} | set(_types(deck))
