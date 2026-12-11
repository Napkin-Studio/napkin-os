"""deck-simple-plan: a Deck carrying a brief and a greenlit route is planned from them (deck/sourced.py): a source map in code, one Sonnet
map-and-fill call for stages b and d, the route's own words kept, the brief's proposition kept, one sign-off (the storyline gate). The
board is Ideation's own invented sample (app/templates/ideation/example/data.json, brand Linea); the brief is invented here."""
from __future__ import annotations

import copy
import json
from pathlib import Path

import pytest

from deck import autopick, from_territory as ft, inputs, run_deck, server, sourced, spec, stages
from deck.refs import Resolver

ROOT = Path(__file__).resolve().parents[3]
BOARD = json.loads((ROOT / "app" / "templates" / "ideation" / "example" / "data.json").read_text())
BOARD.pop("upstream", None)
DOC = "ideation-doc-1"
BRIEF = {"background": "Linea runs trains from Dublin to the west.", "objectives": {"commercial": "Sell more weekend returns this spring."},
         "audience": "Dublin couples who drive west for the weekend.", "insight": "The weekend starts on the motorway, tired.",
         "single_minded_proposition": "To confirm: The weekend starts when you sit down.",
         "reasons_to_believe": ["Two hours to Galway.", "A table seat and a kettle."],
         "barrier": "The car feels free once it is bought.", "objection": "To confirm: \"The train is dearer for two.\"",
         "media_roles": ["Stations: own the Friday platform.", "Social: show the first hour of the weekend."],
         "measurement": ["Weekend return sales against last spring."]}
PROFILE = {"id": "agency_pitch", "stages": ["a0", "a", "b", "c", "d", "fit", "e"]}


@pytest.fixture
def on(monkeypatch):
    monkeypatch.setenv("DECK_SOURCED", "1")


def _inp():
    inp = inputs.from_upstream({"upstream": {DOC: copy.deepcopy(BOARD), "brief-1": copy.deepcopy(BRIEF)}}, {})
    sourced.add_brief_extras(inp, BRIEF)
    return inp


def _c():
    return ft.stage_c_from_document(DOC, copy.deepcopy(BOARD))


def _reply(c, extra_line="A brand new line nobody approved."):
    tp = sourced.touchpoints(sourced.route_of((DOC, BOARD), c["chosen"]))
    first = tp[0]
    return {"storyline": {"reframe": {"title": "Weekend returns grow when the trip itself is the weekend.", "line": "x", "claims": []},
                          "insight_candidates": [{"id": "c1", "observation": "Couples drive west tired.", "refs": ["brief:insight"],
                                                  "tension": "They want rest, yet start with traffic.", "implication": "So start the rest at the seat."}],
                          "insight": {"chosen_candidate_id": "c1", "why": "the brief's", "title": "The weekend starts tired.", "evidence": []},
                          "proposition": {"line": "A sharper line the model wrote", "rtbs": []}},
            "idea": {"campaign_line": "A different line", "idea": "A different idea", "how_it_answers": "It makes the seat the start of the weekend.",
                     "executions": [{"id": "e1", "from": first["key"], "channel": "Stations", "role": "Owns the platform.",
                                     "copy": [first["lines"][0], extra_line], "answer": "the rest half"},
                                    {"id": "e2", "from": first["key"], "channel": "Social", "role": "Shows the first hour.", "copy": [extra_line],
                                     "answer": "the tired half"}],
                     "chain": {"insight_phrase": "drive west tired", "strategy_phrase": "made up", "idea_phrase": "made up", "proof_phrase": "x",
                               "because": {"insight_to_idea": "a", "idea_to_proof": "b"}}}}


def test_applies_only_with_a_brief_a_live_route_and_the_switch(on, monkeypatch):
    inp, tu = _inp(), (DOC, BOARD)
    assert sourced.applies(True, "agency", PROFILE, inp, tu)
    assert not sourced.applies(False, "agency", PROFILE, inp, tu), "a replay never plans live"
    assert not sourced.applies(True, "agency", PROFILE, inp, None), "no route: today's path"
    assert not sourced.applies(True, "investor", PROFILE, inp, tu)
    assert not sourced.applies(True, "agency", {"id": "credentials", "stages": ["a", "b"]}, inp, tu), "a type without stages c and d"
    assert not sourced.applies(True, "agency", PROFILE, inputs.from_upstream({"upstream": {DOC: BOARD}}, {}), tu), "no brief"
    killed = copy.deepcopy(BOARD)
    for t in killed["territories"]:
        t["status"] = "killed"
    assert not sourced.applies(True, "agency", PROFILE, inp, (DOC, killed))
    monkeypatch.setenv("DECK_SOURCED", "0")
    assert not sourced.applies(True, "agency", PROFILE, inp, tu)


def test_the_brief_extras_become_citable_brief_fields():
    inp = _inp()
    for f in ("barrier", "objection", "media_roles", "measurement"):
        assert Resolver(inp).kind(f"brief:{f}") == "brief"
    assert sourced.add_brief_extras(inp, {"barrier": "another"}) == [], "a field the brief has is never replaced"


def test_the_source_map_lists_the_route_world_the_brief_and_what_has_no_source():
    inp, c = _inp(), _c()
    m = sourced.source_map(inp, {"requirements": []}, c, (DOC, BOARD))
    keys = [t["key"] for t in m["route"]["touchpoints"]]
    assert m["route"]["id"] == c["chosen"] and {"headlines", "tv", "radio"} <= set(keys)
    assert m["brief"]["smp"]["text"] == "The weekend starts when you sit down." and "smp" in m["to_confirm"]
    assert "barrier" in m["brief"] and "media_roles" in m["brief"]
    assert {g["slide"] for g in m["no_source"]} == {"innovation", "concept"} and all(g["base"] is None for g in m["no_source"])
    assert len(m["research"]["pins"]) <= sourced.MAX_PINS
    v = sourced.view(m)
    assert v["route"]["name"] and v["touchpoints"] and "smp" in v["to_confirm"]


def test_finish_keeps_the_route_and_the_brief_words():
    inp, c = _inp(), _c()
    m = sourced.source_map(inp, None, c, (DOC, BOARD))
    b, d = sourced.finish(_reply(c), inp, m, c)
    fixed = stages.carried_idea(next(t for t in c["territories"] if t["id"] == c["chosen"]))
    assert d["campaign_line"] == fixed["campaign_line"] and d["idea"] == fixed["idea"], "the route's line and idea, never the model's"
    assert b["proposition"]["line"] == "The weekend starts when you sit down.", "the brief's proposition word for word, prefix stripped"
    assert [r["text"] for r in b["proposition"]["rtbs"]] == BRIEF["reasons_to_believe"]
    tp = m["route"]["touchpoints"][0]
    assert d["executions"][0]["copy"] == [tp["lines"][0]], "an invented copy line is dropped"
    assert d["executions"][1]["copy"] == tp["lines"][:3], "a touchpoint left with no line takes its own"
    assert d["chain"]["strategy_phrase"] == b["proposition"]["line"]
    assert b["sourced"] and d["sourced"]
    assert stages.missing_fields("d", d, stored=True) == [] and stages.missing_fields("b", b, stored=True) == []
    assert autopick.idea_pick(d), "gate 3 has the engine's reason, so the person is not stopped there"


def test_fill_is_one_sonnet_call_and_no_opus(monkeypatch):
    inp, c = _inp(), _c()
    m = sourced.source_map(inp, None, c, (DOC, BOARD))
    calls = []

    def fake(stage, user, system):
        calls.append(stage)
        assert "<source_map>" in user and len(user) < 60_000
        return _reply(c), {"calls": 1, "secs": 1.0, "model": stages.MODELS[stage], "usd": 0.05, "prompt_tokens": 10, "completion_tokens": 5}
    monkeypatch.setattr(stages, "_call", fake)
    b, d, usage = sourced.fill(inp, m, c)
    assert calls == ["m"] and stages.MODELS["m"].startswith("claude-sonnet")
    assert usage["usd"] == 0.05 and usage["calls"] == 1


def test_a_gap_with_a_brief_base_is_the_only_opus_call(monkeypatch):
    inp, c = _inp(), _c()
    m = sourced.source_map(inp, {"requirements": [{"id": "R1", "kind": "scored", "text": "Innovation and impact, 20%"}]}, c, (DOC, BOARD))
    assert next(g for g in m["no_source"] if g["slide"] == "innovation")["base"]
    calls = []

    def fake(stage, user, system):
        calls.append(stage)
        out = _reply(c) if stage == "m" else {"innovation": {"title": "t", "points": []}}
        return out, {"calls": 1, "secs": 1.0, "model": stages.MODELS[stage], "usd": 0.1}
    monkeypatch.setattr(stages, "_call", fake)
    _, d, usage = sourced.fill(inp, m, c)
    assert calls == ["m", "d"] and d["innovation"]["title"] == "t" and usage["calls"] == 2


def test_the_plan_writes_b_c_d_once_and_counts_the_call_on_b(on, monkeypatch, tmp_path):
    inp, c = _inp(), _c()
    monkeypatch.setattr(stages, "_call", lambda stage, user, system: (_reply(c), {"calls": 1, "secs": 1.0, "model": stages.MODELS[stage], "usd": 0.07}))
    a = type("A", (), {"stages": tmp_path, "live": True})()
    st, rep = {"a": {"requirements": []}}, {"stages": {}}
    run_deck._sourced_plan(a, inp, st, PROFILE, (DOC, BOARD), None, rep)
    for fn in ("b_storyline.json", "c_territories.json", "d_idea.json", sourced.MAP_FILE):
        assert (tmp_path / fn).exists()
    from deck import run_state as rs
    assert rs.spent(tmp_path) == 0.07, "the one call is counted once"
    assert rep["stages"]["b"]["source"] == "sourced"


def test_one_sign_off_the_storyline_gate(monkeypatch, tmp_path):
    monkeypatch.setattr(spec, "AUTOPICK", True)
    inp, c = _inp(), _c()
    m = sourced.source_map(inp, None, c, (DOC, BOARD))
    b, d = sourced.finish(_reply(c), inp, m, c)
    for fn, obj in (("b_storyline.json", b), ("c_territories.json", c), ("d_idea.json", d)):
        (tmp_path / fn).write_text(json.dumps(obj))
    present = {p.name for p in tmp_path.glob("*.json")}
    req = {"approvals": {}}
    auto = frozenset(g for g in autopick.GATES if autopick.may_pass(tmp_path, req, g))
    assert auto == {"territories", "idea"}, "the ranked route and the route's idea pass by themselves"
    assert server.plan_segment("agency", present, {}, None, auto) == (None, "storyline")
    yes = {"storyline": {"decision": "approve", "by": "human:x"}}
    assert server.plan_segment("agency", present, yes, None, auto) == (None, None), "after the one sign-off the deck builds"


def test_a_message_the_route_already_says_is_placed_with_the_route_line():
    tps = [{"key": "radio", "label": "Radio", "lines": ["Weekend returns from 29 euro.", "Linea. The weekend starts when you sit down."]},
           {"key": "headlines", "label": "Posters and print", "lines": ["Platform 4. Weekend already in progress."]}]
    d = {"campaign_line": "x", "idea": "y", "executions": [{"id": "e1", "from": "headlines", "copy": ["Platform 4. Weekend already in progress."]},
                                                           {"id": "e2", "from": "radio", "copy": ["Weekend returns from 29 euro."]}], "messages": []}
    reqs = [{"id": "R1", "kind": "message", "text": "To confirm: proposition: The weekend starts when you sit down."},
            {"id": "R2", "kind": "message", "text": "Kids travel free on Sundays."}]
    assert sourced.place_messages(d, reqs, tps) == ["R1"], "only a message the route says; never a new line"
    assert "Linea. The weekend starts when you sit down." in d["executions"][1]["copy"]
    assert d["messages"] == [{"req": "R1", "line": "Linea. The weekend starts when you sit down."}]


def test_stage_e_never_narrows_a_sourced_decks_brief_headlines():
    sourced_deck = {"meta": {"stages": {"b": "live claude-sonnet-5-5 (sourced: one map-and-fill call)"}}}
    agents_deck = {"meta": {"stages": {"b": "live claude-opus-5-5"}}}
    prop = {"type": "proposition", "title": "The weekend starts when you sit down."}
    assert sourced.keeps_brief_words(sourced_deck, prop, ["brief:smp", "brief:reasons_to_believe"])
    assert not sourced.keeps_brief_words(sourced_deck, prop, ["f_1"]), "a headline that cites no brief field is judged as ever"
    assert not sourced.keeps_brief_words(agents_deck, prop, ["brief:smp"]), "today's path is unchanged"
    assert not sourced.keeps_brief_words(sourced_deck, {"type": "audience"}, ["brief:audience"])
    b, _ = sourced.finish(_reply(_c()), _inp(), sourced.source_map(_inp(), None, _c(), (DOC, BOARD)), _c())
    assert sourced.is_sourced_deck({"meta": {"stages": {"b": b["produced_by"]}}})


def test_fresh_parts_are_checked():
    assert sourced.check_fresh(None) == [] and sourced.check_fresh(["case", "storyline", "case"]) == ["storyline", "case"]
    with pytest.raises(ValueError):
        sourced.check_fresh(["everything"])


def test_a_part_asked_fresh_is_the_only_extra_call(monkeypatch):
    inp, c = _inp(), _c()
    m = sourced.source_map(inp, None, c, (DOC, BOARD))
    calls = []

    def fake(stage, user, system):
        part = stages._PART.check if getattr(stages._PART, "check", None) else stage
        calls.append(part)
        if stage == "m":
            return _reply(c), {"calls": 1, "secs": 1.0, "model": stages.MODELS[stage], "usd": 0.1}
        return ({"channel_roles": [{"channel": "Stations", "role": "fresh"}], "measurement": [], "timeline": [], "process": []},
                {"calls": 1, "secs": 1.0, "model": stages.MODELS[stage], "usd": 0.5})
    monkeypatch.setattr(stages, "_call", fake)
    b, d, usage = sourced.fill(inp, m, c, PROFILE, ["plan"], {"a": {"requirements": []}})
    assert calls == ["m", "d_plan"], "reuse everything else; one Opus part for the plan"
    assert d["channel_roles"][0]["role"] == "fresh" and d["fresh"] == ["plan"]
    assert d["campaign_line"] == stages.carried_idea(next(t for t in c["territories"] if t["id"] == c["chosen"]))["campaign_line"]
    assert usage["usd"] == 0.6


HERE = Path(__file__).parent


def _key(body):
    req = server.validate_request(body, server.Settings({"NAPKIN_DECK_REPLAY": str(HERE)}))
    return server.inputs_key(req["inputs"], req), req


def _body(**inp):
    return {"doc": "d", "inputs": {"prompt": {"text": "x", "client": "Acme", "project": "p", "agency": ""}, "kind": "agency", **inp},
            "brief_upstream": {"id": "b1", "data": {"objectives": "sell"}}, "territories_upstream": {"id": "t1", "data": BOARD},
            "members": {"facts": [{"id": "f1", "claim": "one"}], "findings": []}}


def test_fresh_parts_keep_the_run_key_and_left_out_sources_change_it():
    """PR 434 review: a fresh part in the key opened a new run folder and paid again for every finished stage. The key ignores it now; the run
    drops only the plan and what is built on it (test_a_changed_fresh_choice_drops_only_the_plan)."""
    base, _ = _key(_body())
    assert _key(_body(fresh_parts=[]))[0] == base, "nothing asked fresh keeps the key"
    k1, r1 = _key(_body(fresh_parts=["plan"]))
    k2, _ = _key(_body(fresh_parts=["plan", "case"]))
    assert {k1, k2} == {base} and r1["fresh"] == ["plan"], "asking for fresh parts keeps the run folder and its paid stages"
    k3, r3 = _key(_body(exclude_upstream=["t1", "research"]))
    assert k3 != base and r3["territories_upstream"] is None and r3["members"] is None and r3["brief_upstream"]
    with pytest.raises(server.Refused):
        _key(_body(fresh_parts=["all"]))
    with pytest.raises(server.Refused):
        _key(_body(exclude_upstream="t1"))


def _stages_dir(tmp_path, fresh, person=False):
    st = tmp_path / "stages"
    st.mkdir()
    files = ["a0_intake.json", "a_requirements.json", "c_territories.json", "insight_judge.json", "b_storyline.agents.json",
             "d_idea.json", "d_idea.agents.json", "fit.json", "e_copy.json", "red_team.json"]
    for n in files:
        (st / n).write_text("{}")
    (st / "b_storyline.json").write_text(json.dumps({"sourced": True, **({"person": {"by": "Sai"}} if person else {})}))
    (st / sourced.MAP_FILE).write_text(json.dumps({"fresh": fresh}))
    return st


class _A:
    def __init__(self, stages_, fresh):
        self.stages, self.fresh, self.live = stages_, fresh, True


def test_a_changed_fresh_choice_drops_only_the_plan(tmp_path):
    """Write the rest fresh on a finished sourced run: the plan, stage d and the final step go; the intake, the requirements and the
    territories stay recorded, so they are not paid for again."""
    st = _stages_dir(tmp_path, [])
    rep = {}
    gone = run_deck._fresh_changed(_A(st, "storyline,idea,executions,plan,case"), rep)
    left = sorted(p.name for p in st.iterdir())
    assert left == ["a0_intake.json", "a_requirements.json", "c_territories.json"], left
    assert "b_storyline.json" in gone and "d_idea.json" in gone and "e_copy.json" in gone and sourced.MAP_FILE in gone
    assert rep["fresh_change"]["was"] == [] and rep["fresh_change"]["now"] == list(sourced.FRESH_PARTS)


def test_the_same_fresh_choice_drops_nothing(tmp_path):
    st = _stages_dir(tmp_path, ["plan"])
    before = sorted(p.name for p in st.iterdir())
    rep = {}
    assert run_deck._fresh_changed(_A(st, "plan"), rep) == [] and "fresh_change" not in rep
    assert sorted(p.name for p in st.iterdir()) == before


def test_a_storyline_a_person_edited_is_kept_when_the_choice_changes(tmp_path):
    st = _stages_dir(tmp_path, [], person=True)
    rep = {}
    run_deck._fresh_changed(_A(st, "plan"), rep)
    left = {p.name for p in st.iterdir()}
    assert "b_storyline.json" in left and sourced.MAP_FILE in left and "d_idea.json" not in left and "e_copy.json" not in left
    assert rep["fresh_change"]["storyline_kept"]
    assert run_deck._fresh_changed(_A(st, "plan"), {}) == [], "the next segment sees no change: stage d is not paid for again"
