"""deck-carry: a deck made after other tools uses what they made, on every deck type. Brief Maker's barrier, objection, job, media roles and
measurement reached only a sourced plan (a brief plus a greenlit route), so a brief-only pitch, a tender, a credentials deck or an investor deck
wrote its own as if the brief said nothing; and stage d (the idea, channel roles, measurement, the plan) never read the brief at all, though
its prompt names it as an input. No model is called here: every stage call is stubbed or the run stops before any. The brief is invented."""
from __future__ import annotations

import json
from argparse import Namespace

import pytest

from deck import inputs, run_deck, sourced, spec, stages

BRIEF = {"background": "Linea runs trains from Dublin to the west.", "objectives": {"commercial": "Sell more weekend returns this spring."},
         "audience": "Dublin couples who drive west for the weekend.", "single_minded_proposition": "The weekend starts when you sit down.",
         "budget_and_scope": "EUR 180k media", "mandatories": ["Fares from the Linea site only."],
         "barrier": "The car feels free once it is bought.", "objection": "The train is dearer for two.",
         "media_roles": ["Stations: own the Friday platform."], "measurement": ["Weekend return sales against last spring."],
         "job": "Make the train the start of the weekend.", "internal_fields": ["job"],
         "capture": {"how_to_win": [{"kind": "points", "point": "Win the Friday platform.", "evidence": "Fridays sell 40% of returns."}]}}
EXTRAS = ["barrier", "objection", "media_roles", "measurement"]   # job is marked Internal only: it never comes in


def _files(tmp_path):
    bu = tmp_path / "brief_upstream.json"
    bu.write_text(json.dumps({"id": "brief-1", "data": BRIEF}))
    pr = tmp_path / "prompt.txt"
    pr.write_text("A pitch for Linea weekend returns.")
    return bu, pr


@pytest.mark.parametrize("typ,until", [("agency_pitch", "b"), ("creative_work", "b"), ("tender_response", "b"), ("credentials", "b"),
                                       ("investor_seed", "i")])
def test_every_deck_type_reads_the_briefs_other_fields_without_a_route(tmp_path, monkeypatch, typ, until):
    monkeypatch.setattr(spec, "RECIPES", True)   # the deck types run on the recipes, as in production
    monkeypatch.setattr(spec, "LOOK_V3", True)
    bu, pr = _files(tmp_path)
    (tmp_path / "st").mkdir()
    run_deck.main(["--type", typ, "--client", "Linea", "--project", "Weekends", "--prompt-file", str(pr), "--brief-upstream", str(bu),
                   "--stages", str(tmp_path / "st"), "--out", str(tmp_path / "out"), "--until", until])
    rep = json.loads((tmp_path / "out" / "report.json").read_text())
    assert rep["coverage"].get("brief_fields_added") == EXTRAS, rep["coverage"]
    assert "sourced" not in rep, "no route was carried: this is not the sourced plan"


def test_no_carried_brief_adds_nothing(tmp_path):
    _, pr = _files(tmp_path)
    (tmp_path / "st").mkdir()
    run_deck.main(["--type", "agency_pitch", "--client", "Linea", "--project", "Weekends", "--prompt-file", str(pr),
                   "--stages", str(tmp_path / "st"), "--out", str(tmp_path / "out"), "--until", "b"])
    rep = json.loads((tmp_path / "out" / "report.json").read_text())
    assert "brief_fields_added" not in rep["coverage"], "unticking the brief on Start sends none: the deck then reads none of it"


def test_the_extras_come_from_the_brief_taken_or_a_production_projects_full_brief(tmp_path):
    bu, _ = _files(tmp_path)
    got = run_deck._brief_extras(Namespace(brief_upstream=bu), True, None)
    assert got["barrier"] == BRIEF["barrier"] and "job" not in got, "Internal only parts never reach the deck"
    assert run_deck._brief_extras(Namespace(brief_upstream=bu), False, None) is None, "a --brief file won: the upstream file is not read"
    prod = ("prod-1", {"app": "production-tool", "upstream": {"brief-1": dict(BRIEF)}})
    assert run_deck._brief_extras(Namespace(brief_upstream=None), False, prod)["measurement"] == BRIEF["measurement"]
    assert run_deck._brief_extras(Namespace(brief_upstream=None), False, ("prod-1", {"app": "production-tool"})) is None


def _inp():
    inp = inputs.load(None, None, None, [], prompt_text="A pitch for Linea weekend returns.")
    assert inputs.apply_upstream_brief(inp, "brief-1", BRIEF)
    sourced.add_brief_extras(inp, inputs.without_internal(BRIEF))
    return inp


def _capture(monkeypatch):
    seen = []

    def call(stage, user, system):
        seen.append((stage, user))
        return {}, {"calls": 1, "secs": 0, "model": "stub", "usd": 0}
    monkeypatch.setattr(stages, "_call", call)
    return seen


def test_stage_b_and_stage_i_read_the_briefs_barrier_objection_and_measurement(monkeypatch):
    seen = _capture(monkeypatch)
    inp = _inp()
    stages.storyline(inp, {"a": {"requirements": []}})
    stages.investor(inp, {})
    for stage, user in seen:
        for v in (BRIEF["barrier"], BRIEF["objection"], BRIEF["media_roles"][0], BRIEF["measurement"][0]):
            assert v in user, (stage, v)
        assert BRIEF["job"] not in user


def test_stage_d_reads_the_brief_and_a_sourced_part_written_fresh_does_not(monkeypatch):
    got = {}

    def parts(user, system, reqs, fixed=None, wanted=None, voice=""):
        got["user"] = user
        return {}, {"calls": 1, "secs": 0, "model": "stub", "usd": 0}
    monkeypatch.setattr(stages, "idea_in_parts", parts)
    inp = _inp()
    st = {"a": {"requirements": []}, "b": {"insight": {"title": "t"}}, "c": {"territories": [], "chosen": None}}
    stages.idea(inp, st)
    block = got["user"].split("<brief>", 1)[1].split("</brief>", 1)[0]
    brief = json.loads(block)
    assert brief["media_roles"] == BRIEF["media_roles"] and brief["measurement"] == BRIEF["measurement"]
    assert brief["budget_scope"] == BRIEF["budget_and_scope"] and brief["mandatories"] == BRIEF["mandatories"]
    assert "<how_to_win>" in got["user"] and "Win the Friday platform." in got["user"]
    user, *_ = stages.idea_input(inp, st)
    assert "<brief>" not in user, "a sourced part written fresh reads its map, as before"


def test_the_brief_block_is_empty_for_an_empty_brief_and_drops_evidence_left_out():
    inp = inputs.load(None, None, None, [], prompt_text="x")
    assert stages.brief_block(inp) == ""
    no_research = {**BRIEF, "capture": {"how_to_win": [{"kind": "points", "point": "Win the Friday platform."}]}}   # Research unticked
    inp = inputs.load(None, None, None, [], prompt_text="x")
    inputs.apply_upstream_brief(inp, "brief-1", no_research)
    assert "40%" not in stages.brief_block(inp)


def test_a_tender_criterion_answer_reads_the_brief(monkeypatch):
    seen = _capture(monkeypatch)
    stages.criterion_answer(_inp(), {"a": {"requirements": []}}, {"criterion": "Evaluation", "weight": "20%"}, 200)
    assert seen and BRIEF["measurement"][0] in seen[0][1] and BRIEF["budget_and_scope"] in seen[0][1]


# ── G1-G4 (owner, 2026-12-10) ──────────────────────────────────────────────────────────────────────────────────────────────────────
import copy  # noqa: E402
from pathlib import Path  # noqa: E402

from deck import assemble, from_territory, profiles, server, validate  # noqa: E402

ROOT = Path(__file__).resolve().parents[3]
BOARD = json.loads((ROOT / "app" / "templates" / "ideation" / "example" / "data.json").read_text())
BOARD.pop("upstream", None)
TYPES = Path(__file__).parent / "fixtures" / "types"


def _board():
    b = copy.deepcopy(BOARD)
    b["finds"] = [{"id": "fd_1", "kind": "found", "text": "Friday trains to Galway sell out by Wednesday.", "source": "Irish Rail", "date": "2026-11",
                   "quote_checked": True, "in_play": True},
                  {"id": "fd_2", "kind": "found", "text": "Unchecked rumour.", "source": "Forum", "date": "2026", "quote_checked": False, "in_play": True}]
    return b


def test_g2_the_insights_behind_the_sent_routes_keep_only_refs_the_deck_holds():
    inp = _inp()
    inp.facts["f_TIRED0418"] = {"id": "f_TIRED0418", "entity": "x", "key": "k", "value": "v"}
    ids, _, _ = from_territory.sent_ids(BOARD)
    m = inputs.ideation_material(_board(), ids, inp)
    texts = [i["text"] for i in m["insights"]]
    assert "Arriving tired is the worst part of the weekend." in texts
    for i in m["insights"]:
        assert set(i.get("refs") or []) <= set(inp.facts) | set(inp.findings), "an id the deck does not hold is never given"
    assert m["quotes"] == [{"quote": "Friday trains to Galway sell out by Wednesday.", "source": "Irish Rail", "date": "2026-11"}], "checked quotes only"
    bare = inputs.load(None, None, None, [], prompt_text="x")
    assert all(not i.get("refs") for i in inputs.ideation_material(_board(), ids, bare)["insights"]), "no held evidence: no refs"
    assert inputs.ideation_material({"territories": [], "greenlit": [], "crew": []}, [], inp) is None


def test_g2_stage_b_reads_the_ideation_material_and_the_source_map_carries_its_insights(monkeypatch):
    seen = _capture(monkeypatch)
    inp = _inp()
    stages.storyline(inp, {"a": {"requirements": []}})
    assert "<ideation>" not in seen[-1][1], "nothing carried: the storyline input is as before"
    ids, _, _ = from_territory.sent_ids(BOARD)
    inp.ideation = inputs.ideation_material(_board(), ids, inp)
    stages.storyline(inp, {"a": {"requirements": []}})
    user = seen[-1][1]
    assert "<ideation>" in user and "Arriving tired is the worst part of the weekend." in user and "never as a ref" in user
    c = from_territory.stage_c_from_document("ideation-doc-1", _board())
    m = sourced.source_map(inp, None, c, ("ideation-doc-1", _board()))
    assert m["ideation"]["insights"] == inp.ideation["insights"]
    inp.ideation = None
    assert "ideation" not in sourced.source_map(inp, None, c, ("ideation-doc-1", _board())), "the map is unchanged without one"


def test_g1_g2_g4_the_carry_setup_per_deck_type():
    up = ("ideation-doc-1", _board())
    brand = {"voice": {"tone": "Dry and warm.", "rules": [{"id": "r1", "text": "Say train, never rail service.", "kind": "do"}]}}
    for pid in ("agency_pitch", "credentials", "investor_seed"):
        inp, rep = _inp(), {}
        p = profiles.load(pid)
        run_deck._carry_setup(inp, p["kind"], p, up, {"brand": brand}, rep)
        if pid == "investor_seed":
            assert rep["routes"] == {"used": False, "why": run_deck.ROUTES_NOT_USED} and inp.ideation is None and inp.brand_voice is None
        elif pid == "credentials":
            assert inp.carried_routes["territories"] and inp.ideation and inp.brand_voice is None, "no stage d: no copy to voice"
        else:
            assert inp.carried_routes is None and inp.ideation and inp.brand_voice["rules"] == [{"kind": "do", "text": "Say train, never rail service."}]
    assert server.routes_note({"territories_upstream": {"id": "t"}, "type": "investor_seed", "kind": "investor"}) == {"routes_not_used": run_deck.ROUTES_NOT_USED}
    assert server.routes_note({"territories_upstream": {"id": "t"}, "type": "credentials", "kind": "agency"}) == {}
    assert server.routes_note({"type": "investor_seed", "kind": "investor"}) == {}


def test_g1_a_credentials_deck_presents_how_we_would_approach_it_from_the_routes(monkeypatch):
    for flag in ("LOOK_V3", "RECIPES", "GRAPHICS", "FINISH", "BRIEF_GAPS", "PITCH_READY", "SHOW_WORK", "PICTURE_PLAN", "MOCKUPS", "AUTOPICK", "RESERVE"):
        monkeypatch.setattr(spec, flag, True)
    files = {"a0": "a0_intake.json", "a": "a_requirements.json", "b": "b_storyline.json"}
    st = {k: json.loads((TYPES / "credentials" / f).read_text()) for k, f in files.items()}
    p = profiles.load("credentials")
    assert p["alternatives"][0] == "approach", "the first alternative: it fills the room the line-up leaves"

    def build(routes):
        inp = inputs.load(None, prompt_text=(TYPES / "credentials" / "prompt.txt").read_text().strip())
        inp.carried_routes = routes
        return assemble.build(inp, copy.deepcopy(st), client="Linea", project="Weekends", profile=p)
    deck = build(from_territory.stage_c_from_document("ideation-doc-1", _board()))
    shown = [deck["slides"][x] for x in validate.presented(deck)]
    ap = next((s for s in shown if s["type"] == "approach"), None)
    assert ap and ap["title"] == "How we would approach it", [s["type"] for s in shown]
    text = json.dumps(ap["blocks"])
    assert "Already Started" in text and "Platform 4. Weekend already in progress." in text, "the routes' own words"
    assert len(shown) <= 11, "within the ten-slide target (plus the sources page)"
    assert not any(s["type"] == "approach" for s in build(None)["slides"].values()), "no route: no slide"


def test_g3_answered_questions_in_the_report_become_findings_and_its_lists_open_questions(monkeypatch):
    inp = _inp()
    inp.findings["fi_known"] = {"id": "fi_known", "statement": "Known.", "status": "verified"}
    data = {"asks": {"ask_1": {"question": "Do couples take the train west?", "in_report": True, "status": "answered",
                               "answer": [{"text": "Some do, mostly on Fridays.", "cites": ["fi_known", "f_NOT_HELD"]}]},
                     "ask_2": {"question": "Asked from a fact, not added.", "in_report": False, "status": "answered", "answer": [{"text": "x", "cites": []}]},
                     "ask_3": {"question": "Not answered yet.", "in_report": True, "status": "pending"}},
            "report": {"confirm": [{"address": "r#campaign.markets", "label": "the markets", "why": "Ireland was inferred."}],
                       "not_researched": [{"lens": "competitor_set", "market": "IE", "reason": "No search budget left."}]}}
    got = inputs.apply_research_notes(inp, "research-1", data)
    assert got == {"answers": 1, "questions": 2}
    f = inp.findings["fi_ask_ask_1"]
    assert f["cites"] == ["fi_known"] and f["source_doc"] == "research-1" and "Some do, mostly on Fridays." in f["statement"]
    qs = [q["question"] for q in inp.open_questions]
    assert "Can you confirm the markets?" in qs and "What do you know about competitor set in IE?" in qs
    assert inputs.apply_research_notes(inp, "research-1", data) == {"answers": 0, "questions": 0}, "never twice"
    assert "[fi_ask_ask_1] FINDING (answered)" in stages._facts_block(inp)


def test_g3_the_engine_server_takes_the_research_upstream_and_research_unticked_drops_it(tmp_path):
    ru = {"id": "research-1", "data": {"report": {"confirm": []}, "asks": {}}}
    assert server.research_upstream({"research_upstream": ru}) == ru
    with pytest.raises(server.Refused):
        server.research_upstream({"research_upstream": {"id": "r", "data": {"materials": {}}}})
    bu, pr = _files(tmp_path)
    rf = tmp_path / "ru.json"
    rf.write_text(json.dumps({"id": "research-1", "data": {"asks": {"a1": {"question": "Who rides?", "in_report": True, "status": "answered",
                                                                           "answer": "Couples, on Fridays."}}}}))
    (tmp_path / "st").mkdir()
    run_deck.main(["--type", "agency_pitch", "--client", "Linea", "--project", "W", "--prompt-file", str(pr), "--brief-upstream", str(bu),
                   "--research-upstream", str(rf), "--stages", str(tmp_path / "st"), "--out", str(tmp_path / "out"), "--until", "b"])
    rep = json.loads((tmp_path / "out" / "report.json").read_text())
    assert rep["research_notes"] == {"answers": 1, "questions": 0}


def test_g4_the_brand_voice_goes_to_the_copy_parts_only(monkeypatch):
    assert inputs.brand_voice({"voice": {"tone": " ", "rules": []}}) is None and inputs.brand_voice(None) is None
    seen = []

    def part(name, check, text, system, usages, expect=None):
        seen.append((name, text))
        if name == "idea":
            return {"campaign_line": "L", "idea": "I", "how_it_answers": "H", "executions": [{"id": "e1", "channel": "Posters", "carries": []}]}
        if name.startswith("exec"):
            return {"executions": [{"id": "e1", "channel": "Posters", "role": "r", "copy": ["c"], "answer": "a"}]}
        return {}
    monkeypatch.setattr(stages, "_part", part)
    inp = _inp()
    inp.brand_voice = inputs.brand_voice({"voice": {"tone": "Dry and warm.", "rules": [{"id": "r1", "text": "Never say journey.", "kind": "dont"}]}})
    st = {"a": {"requirements": []}, "b": {"insight": {"title": "t"}}, "c": {"territories": [], "chosen": None}}
    stages.idea(inp, st)
    for name, text in seen:
        assert ("<brand_voice>" in text) == name.startswith("exec"), name
    assert any(n.startswith("exec") for n, _ in seen)
    assert "never evidence" in stages.voice_block(inp)
    inp.brand_voice = None
    assert stages.voice_block(inp) == ""


# ── say it once (owner, 2026-12-10) ───────────────────────────────────────────────────────────────────────────────────────────────
def _deck(slide):
    return {"order": ["s01"], "slides": {"s01": slide}}


def test_a_slide_says_a_sentence_once_keeping_the_title_and_its_refs():
    """The live investor build: the problem slide said 'Farms lose water to guesswork.' as title, statement and point."""
    sl = {"type": "problem", "title": "Farms lose water to guesswork.", "claims": [],
          "blocks": [{"kind": "statement", "text": "Farms lose water to guesswork."},
                     {"kind": "bullets", "items": [{"text": "farms lose water to guesswork", "refs": ["prompt:2", "brief:insight"]}]}]}
    got = assemble.say_once(_deck(sl))
    assert got == [{"slide": "s01", "dropped": ["Farms lose water to guesswork.", "farms lose water to guesswork"],
                    "kept": "Farms lose water to guesswork.", "topic_title": "The problem we are working on"}]
    # UAT 2026-12-10: never a bare headline: the cited line stays once, as the statement, under a headline that claims nothing
    assert sl["blocks"] == [{"kind": "statement", "text": "Farms lose water to guesswork.", "refs": ["prompt:2", "brief:insight"], "basis": "sourced"}]
    assert any(set(c["refs"]) == {"prompt:2", "brief:insight"} for c in sl["claims"]), "the refs stay"


def test_near_repeats_go_to_the_more_prominent_line_and_different_lines_stay():
    sl = {"type": "insight", "title": "Couples arrive tired.", "claims": [],
          "blocks": [{"kind": "statement", "text": "The weekend starts on the motorway, tired, every Friday.", "refs": ["f_1"]},
                     {"kind": "bullets", "items": [{"text": "The weekend starts on the motorway, tired.", "refs": ["f_2"]},
                                                   {"text": "Most drive west on Friday evening.", "refs": ["f_3"]},
                                                   "The weekend starts on the motorway, tired, every Friday, and the first hour is lost to traffic and to the "
                                                   "wait at the services before the road west."]}]}
    assemble.say_once(_deck(sl))
    st, bl = sl["blocks"]
    assert st["refs"] == ["f_1", "f_2"], "the dropped point's refs move to the statement it repeated"
    assert [i["text"] if isinstance(i, dict) else i for i in bl["items"]][0] == "Most drive west on Friday evening."
    assert len(bl["items"]) == 2, "a line that holds another and says much more stays"


def test_ad_copy_pinned_slides_and_placeholders_are_never_touched():
    ex = {"type": "execution", "title": "Posters", "blocks": [{"kind": "copy", "lines": ["Platform 4.", "Platform 4."]}, {"kind": "text", "text": "Posters"}]}
    pin = {"type": "problem", "title": "T one two", "pinned": True, "blocks": [{"kind": "statement", "text": "T one two"}]}
    ph = {"type": "team", "title": "The team", "blocks": [{"kind": "text", "text": "The team", "human": True}]}
    d = {"order": ["a", "b", "c"], "slides": {"a": ex, "b": pin, "c": ph}}
    assert assemble.say_once(d) == []


def test_the_prompts_ask_for_each_thing_once():
    p = Path(__file__).resolve().parents[1] / "prompts"
    for f in ("i_investor.md", "b_storyline.md", "d_idea.md", "e_copy.md"):
        txt = (p / f).read_text()
        assert "Say each thing once" in txt or "never says the same thing" in txt, f
    assert "say less" in (p / "i_investor.md").read_text()
