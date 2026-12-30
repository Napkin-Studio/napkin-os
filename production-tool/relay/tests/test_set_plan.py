"""The Set agent's planner (features/set-plan-relay.clan): op set_plan, offline. settle() keeps what the set can take
and drops the rest (pins, unknown kinds and fields, bad values and ids), the passthrough answers from the contracts'
example festival, the planner makes one call per step on the right model and effort inside the request's room, and the
relay admits, refuses and answers set_plan jobs. No model is called."""

from __future__ import annotations

import copy
import json
import math

import pytest

import service
import setplan
from conftest import Harness, base_config, envelope
from director import new_id
from director.model import ModelError, ModelPort, Reply
from director.model_routes import Routes

FESTIVAL = setplan.example(setplan.EXAMPLE_PLAN)
PROPOSAL = setplan.example(setplan.EXAMPLE_PROPOSAL)


def inp(step: str = "change", plan: dict | None = None, **more) -> dict:
    return {"step": step, "base_version": 3, "plan": copy.deepcopy(plan if plan is not None else FESTIVAL), **more}


def settle(proposal: dict, step: str = "change", plan: dict | None = None):
    return setplan.settle({"proposal": proposal, "words": "w"}, inp(step, plan))


# ── the contracts it reads ──────────────────────────────────────────────────
def test_every_kind_of_the_kit_is_added_by_exactly_one_layout_step():
    steps = [k for s in setplan.LAYOUT_STEPS for k in setplan.STEP_KINDS[s]]
    assert sorted(steps) == sorted(setplan.kinds()) == sorted(setplan.kit()["kinds"])
    assert len(steps) == len(set(steps))


def test_the_output_schema_takes_its_kinds_from_the_generated_schema_and_reads_the_example():
    schema = setplan.output_schema()
    add = schema["properties"]["proposal"]["properties"]["add"]["items"]
    assert add["properties"]["kind"]["enum"] == list(setplan.plan_schema()["$defs"]["kind"]["enum"])
    from jsonschema import Draft202012Validator
    answer = {"proposal": {k: v for k, v in PROPOSAL.items() if k != "base_version"}, "words": "Two rows of stalls."}
    assert not list(Draft202012Validator(schema).iter_errors(answer))


def test_the_prompt_is_the_file_then_the_kit_and_the_same_every_call():
    a, b = setplan.system_prompt(), setplan.system_prompt()
    assert a == b and "set_plan.v1" in a and "## The kit" in a
    assert "<!--" not in a  # the source header stays in the file
    for kind in setplan.kinds():
        assert f"- {kind} (" in a
    assert "pinned true locks everything but the look" in a


def test_the_set_plan_schema_goes_in_the_prompt_and_other_purposes_keep_their_route():
    port = ModelPort(Wire(), "claude-opus-5-5", timeout=120.0, routes=Routes("anthropic", "claude-opus-5-5"))
    one = setplan.call_port(port, 100.0, lambda: 0.0)
    assert one.routes.resolve(setplan.PURPOSE).schema == "prompt" and one.routes.resolve("director").schema == "auto"
    assert port.routes.resolve(setplan.PURPOSE).schema == "auto"  # the shared port is not changed


# ── settle ──────────────────────────────────────────────────────────────────
def test_the_example_proposal_is_kept_whole_on_the_example_festival():
    proposal, dropped = settle({k: v for k, v in PROPOSAL.items() if k != "base_version"})
    assert dropped == []
    assert proposal["set"] == PROPOSAL["set"] and proposal["add"] == PROPOSAL["add"] and proposal["remove"] == PROPOSAL["remove"]
    assert proposal["why"] == PROPOSAL["why"]
    assert proposal["base_version"] == 3  # the version the browser sent, never Claude's
    assert setplan.proposal_errors(proposal) == []


def test_a_pinned_item_keeps_its_place_and_size_but_its_look_may_change():
    assert FESTIVAL["items"]["main"].get("pinned") is True
    proposal, dropped = settle({"set": {"main": {"at": [10, -90], "w": 30, "art": {"led": {"text": "Headliner"}}}},
                                "remove": ["main"], "why": {"main": "Bigger."}})
    assert proposal["set"] == {"main": {"art": {"led": {"text": "Headliner"}}}}
    assert proposal["remove"] == []
    assert any('"main" is pinned: the change to at, w' in d for d in dropped)
    assert any("the removal of \"main\": it is pinned" in d for d in dropped)
    assert proposal["why"] == {"main": "Bigger."}


def test_a_list_of_locks_locks_those_parts_and_what_places_them():
    plan = copy.deepcopy(FESTIVAL)
    plan["items"]["bar"]["pinned"] = ["pos"]
    proposal, dropped = settle({"set": {"bar": {"at": [60, 82], "w": 14, "color": "#112233"}}}, plan=plan)
    assert proposal["set"] == {"bar": {"w": 14, "color": "#112233"}}
    assert dropped == ['"bar" is pinned: the change to at']
    plan["items"]["bar"]["pinned"] = ["size"]
    proposal, _ = settle({"set": {"bar": {"at": [60, 82], "w": 14}}}, plan=plan)
    assert proposal["set"] == {"bar": {"at": [60, 82]}}
    # removing an item with any pin changes where it is: refused
    proposal, dropped = settle({"remove": ["bar"]}, plan=plan)
    assert proposal["remove"] == [] and dropped


def test_no_proposal_changes_id_kind_rank_or_pinned():
    proposal, dropped = settle({"set": {"bar": {"kind": "stage", "id": "pub", "rank": "a9", "pinned": True, "w": 12}}})
    assert proposal["set"] == {"bar": {"w": 12}}
    assert len(dropped) == 1 and "kind" in dropped[0] and "pinned" in dropped[0]


def test_unknown_fields_bad_values_unknown_items_and_bad_ids_are_dropped():
    proposal, dropped = settle({"set": {"bar": {"wings": 3, "w": -4, "h": 5},
                                        "nobody": {"w": 3},
                                        "bad id!": {"w": 3},
                                        "unnamed[0]": {"w": 3}},
                                "remove": ["ghost", "a/b"]})
    assert proposal["set"] == {"bar": {"h": 5}}
    assert proposal["remove"] == []
    text = " | ".join(dropped)
    assert "wings" in text and "w" in text and '"nobody": the set has no such item' in text
    assert '"bad id!": not an item id' in text and '"unnamed[0]": not an item id' in text
    assert '"ghost": the set has no such item' in text and '"a/b": not an item id' in text


def test_added_items_need_a_good_new_id_a_known_kind_the_step_adds_and_valid_fields():
    proposal, dropped = settle({"add": [
        {"id": "food_link", "kind": "path", "points": [[6, 40], [60, 10]], "width": 6},
        {"id": "food_link", "kind": "path", "points": [[0, 0], [1, 1]], "width": 6},   # twice
        {"id": "bar", "kind": "path", "points": [[0, 0], [1, 1]], "width": 6},         # the set has it
        {"id": "east gate", "kind": "path", "points": [[0, 0], [1, 1]]},               # bad id
        {"id": "ufo", "kind": "spaceship"},                                           # not a kind
        {"id": "grid2", "kind": "stall_grid", "rows": 2, "cols": 3},                    # needs at
        {"id": "stall9", "kind": "stall", "at": [0, 0]},                                # not this step's
        {"id": "pinned_path", "kind": "fence", "points": [[0, 0], [10, 0]], "pinned": True, "rank": "zz"},
    ], "why": {"food_link": "  A short path.  ", "ufo": "no", "stall9": "no"}}, step="site")
    assert [a["id"] for a in proposal["add"]] == ["food_link", "pinned_path"]
    assert "pinned" not in proposal["add"][1] and "rank" not in proposal["add"][1]  # added unpinned, ranked by the web
    assert proposal["why"] == {"food_link": "A short path."}
    text = " | ".join(dropped)
    for frag in ('"food_link": an item with that id already exists', '"bar": an item with that id already exists',
                 '"east gate": not an item id', '"spaceship" is not a kind of the kit', 'stall_grid "grid2"',
                 'the new stall "stall9": this step adds the paths and the fences'):
        assert frag in text, (frag, text)


def test_a_change_step_adds_any_kind_and_an_id_set_and_removed_is_removed():
    proposal, dropped = settle({"add": [{"id": "stall9", "kind": "stall", "at": [0, 0]}],
                                "set": {"tables": {"per_m2": 0.2}}, "remove": ["tables"]})
    assert [a["id"] for a in proposal["add"]] == ["stall9"] and proposal["remove"] == ["tables"] and proposal["set"] == {}
    assert dropped == []


def test_whys_are_cut_to_the_kits_length():
    n = setplan.kit()["proposal"]["whyChars"]
    proposal, _ = settle({"set": {"bar": {"w": 12}}, "why": {"bar": "word " * 200}})
    assert len(proposal["why"]["bar"]) <= n and proposal["why"]["bar"].endswith("…")
    assert setplan.proposal_errors(proposal) == []


def test_an_answer_with_nothing_usable_is_an_empty_proposal():
    for answer in (None, {}, {"proposal": "x"}, {"proposal": {"set": [], "add": {}, "remove": "bar"}}):
        proposal, _ = setplan.settle(answer, inp())
        assert proposal == {"base_version": 3, "set": {}, "add": [], "remove": []} or proposal["remove"] == []
        assert setplan.proposal_errors(proposal) == []


def test_answers_past_the_caps_are_cut_and_said(monkeypatch):
    monkeypatch.setattr(setplan, "ADD_MAX", 2)
    adds = [{"id": f"p{i}", "kind": "path", "points": [[0, i], [10, i]], "width": 4} for i in range(5)]
    proposal, dropped = settle({"add": adds}, step="site")
    assert len(proposal["add"]) == 2 and "items past the most one answer may add" in dropped


def test_the_words_say_what_was_left_out_within_the_limit():
    dropped = [f'"x{i}": not an item id' for i in range(5)]
    words = setplan.words_with("Two rows of stalls facing the food path. " * 60, dropped)
    assert len(words) <= setplan.WORDS_MAX
    assert words.endswith('Left out: "x0": not an item id; "x1": not an item id; "x2": not an item id; and 2 more.')
    assert setplan.words_with("Done.", []) == "Done."


# ── the input ───────────────────────────────────────────────────────────────
@pytest.mark.parametrize("sp,why", [
    (None, "input.setPlan"),
    ({"step": "all", "base_version": 0, "plan": {}}, "one of site, units, people, change"),
    ({"step": "site", "base_version": -1, "plan": {}}, "base_version"),
    ({"step": "site", "base_version": True, "plan": {}}, "base_version"),
    ({"step": "site", "base_version": 0, "plan": {"items": []}}, "items by id"),
    ({"step": "change", "base_version": 0, "plan": {"items": {}}}, "Say what to change"),
])
def test_an_input_that_cannot_run_is_said_plainly(sp, why):
    assert why in setplan.check_input({"setPlan": sp} if sp is not None else {})


def test_a_good_input_passes_and_a_huge_set_is_refused(monkeypatch):
    assert setplan.check_input({"setPlan": inp("site")}) is None
    assert setplan.check_input({"setPlan": inp("change", issues=[{"check": "overlap"}])}) is None
    monkeypatch.setattr(setplan, "PLAN_CHARS_MAX", 100)
    assert "too big" in setplan.check_input({"setPlan": inp("site")})


def test_issues_go_errors_first_and_capped():
    issues = [{"check": "crowd_hidden", "level": "info", "msg": "i"}] * 30 + \
             [{"check": "overlap", "level": "error", "msg": "e", "id": "bar", "extra": "x"}] * 30
    out = setplan.issues_for(issues)
    assert len(out) == setplan.ISSUES_MAX and out[0] == {"check": "overlap", "id": "bar", "level": "error", "msg": "e"}


# ── model and effort per step (owner O12) ───────────────────────────────────
def test_a_layout_runs_on_opus_at_medium_and_a_fix_round_lower():
    assert setplan.route(inp("units"), {}) == {"model": "eu.anthropic.claude-opus-5-5", "effort": "medium"}
    assert setplan.route(inp("units", issues=[{"check": "overlap"}]), {}) == {"model": "eu.anthropic.claude-opus-5-5", "effort": "low"}
    d = {"setPlanModel": "eu.anthropic.claude-sonnet-5-5", "efforts": {"set_plan": "high", "set_fix": "medium"}}
    assert setplan.route(inp("site"), d) == {"model": "eu.anthropic.claude-sonnet-5-5", "effort": "high"}
    assert setplan.route(inp("change", issues=[{}]), d)["effort"] == "medium"
    assert setplan.route(inp("site"), {"efforts": {"set_plan": "loud"}})["effort"] == "medium"


# ── the passthrough ─────────────────────────────────────────────────────────
def test_the_passthrough_builds_the_example_festival_in_three_steps():
    plan = {"site": FESTIVAL["site"], "items": {}}
    for step in setplan.LAYOUT_STEPS:
        req = {"input": {"setPlan": {"step": step, "base_version": 0, "plan": plan}}}
        out = setplan.PassthroughPlanner().plan(req)
        assert out["dropped"] == [] and out["proposal"]["set"] == {} and out["proposal"]["remove"] == []
        assert {a["kind"] for a in out["proposal"]["add"]} <= set(setplan.STEP_KINDS[step])
        assert out["words"].startswith("No model here:") and out["_model"] == "passthrough"
        plan = {**plan, "items": {**plan["items"], **{a["id"]: {k: v for k, v in a.items() if k != "id"}
                                                      for a in out["proposal"]["add"]}}}
    assert set(plan["items"]) == set(FESTIVAL["items"])


def test_the_passthrough_answers_the_example_proposal_on_the_festival_and_nothing_elsewhere():
    out = setplan.PassthroughPlanner().plan({"input": {"setPlan": inp("change", words="make room")}})
    assert out["proposal"]["set"] == PROPOSAL["set"] and out["proposal"]["base_version"] == 3
    out = setplan.PassthroughPlanner().plan({"input": {"setPlan": inp("change", {"site": FESTIVAL["site"], "items": {}}, words="x")}})
    assert out["proposal"] == {"base_version": 3, "set": {}, "add": [], "remove": []}
    assert setplan.PassthroughPlanner.by == "rules"


# ── a turn said clockwise (UAT 2026-12-21: "40° clockwise" was applied anticlockwise) ─────────────────────────
def _front(yaw: float) -> tuple[float, float]:
    """Where an item's front points on the plan, (east, south): set-engine/src/plan/geom.ts, +z turned toward
    (sin yaw, cos yaw)."""
    a = math.radians(yaw)
    return round(math.sin(a), 6), round(math.cos(a), 6)


def _clockwise(v: tuple[float, float], deg: float) -> tuple[float, float]:
    """A direction (east, south) turned clockwise as the plan shows it (north up, so south is down the page)."""
    a = math.radians(deg)
    return round(v[0] * math.cos(a) - v[1] * math.sin(a), 6), round(v[0] * math.sin(a) + v[1] * math.cos(a), 6)


def test_the_test_s_own_clockwise_is_a_clock_s():
    south, east = (0, 1), (1, 0)
    assert _clockwise(east, 90) == south  # a clock's hand goes from three to six


@pytest.mark.parametrize("before,base", [({}, 0), ({"yaw": 0}, 0), ({"yaw": 30}, 30), ({"face": "east"}, 90),
                                         ({"face": "north"}, 180), ({"face": "south", "yaw": 200}, 200)])
def test_a_turn_said_clockwise_turns_the_item_clockwise_on_the_plan(before, base):
    plan = {"items": {"hall": {"kind": "tent", "at": [0, 0], "w": 75, "d": 30, "rank": "a0", **before}}}
    proposal, dropped = settle({"set": {"hall": {"turn_cw": 40}}}, plan=plan)
    assert dropped == []
    got = proposal["set"]["hall"]
    assert "turn_cw" not in got and got["yaw"] == (base - 40) % 360
    assert _front(got["yaw"]) == pytest.approx(_clockwise(_front(base), 40), abs=1e-5)
    assert ("face" in got) is ("face" in before) and got.get("face") is None  # yaw wins over a face: it goes
    back, _ = settle({"set": {"hall": {"turn_cw": -40}}}, plan=plan)
    assert back["set"]["hall"]["yaw"] == (base + 40) % 360


def test_an_area_and_a_line_turn_clockwise_too_about_their_middle():
    plan = {"items": {
        "crowd": {"kind": "crowd_zone", "zone": {"at": [5, 5], "w": 14, "d": 8}, "n": 5, "rank": "a0"},
        "yard": {"kind": "crowd_zone", "zone": {"poly": [[0, 0], [10, 0], [10, 4], [0, 4]]}, "n": 5, "rank": "a1"},
        "track": {"kind": "path", "points": [[-10, 0], [10, 0]], "width": 6, "rank": "a2"},
        "fence": {"kind": "fence", "points": [[-10, 0], [10, 0]], "gaps": [{"at": [5, 0], "width": 4}], "rank": "a3"}}}
    proposal, dropped = settle({"set": {k: {"turn_cw": 90} for k in plan["items"]}}, plan=plan)
    assert dropped == []
    assert proposal["set"]["crowd"] == {"zone": {"at": [5, 5], "w": 14, "d": 8, "yaw": 270}}
    assert proposal["set"]["yard"]["zone"]["poly"] == [[7, -3], [7, 7], [3, 7], [3, -3]]
    assert proposal["set"]["track"] == {"points": [[0, -10], [0, 10]]}  # its east end is now its south end
    assert proposal["set"]["fence"] == {"points": [[0, -10], [0, 10]], "gaps": [{"at": [0, 5], "width": 4}]}


def test_a_new_item_may_arrive_turned_and_a_resized_area_is_turned_at_its_new_size():
    proposal, dropped = settle({"add": [{"id": "bar2", "kind": "tent", "at": [0, 0], "w": 40, "d": 15, "turn_cw": 40}]})
    assert dropped == [] and proposal["add"] == [{"id": "bar2", "kind": "tent", "at": [0, 0], "w": 40, "d": 15, "yaw": 320}]
    plan = {"items": {"crowd": {"kind": "crowd_zone", "zone": {"at": [0, 0], "w": 4, "d": 4, "yaw": 10}, "rank": "a0"}}}
    proposal, _ = settle({"set": {"crowd": {"zone": {"at": [1, 0], "w": 14, "d": 8}, "turn_cw": 10}}}, plan=plan)
    assert proposal["set"]["crowd"] == {"zone": {"at": [1, 0], "w": 14, "d": 8, "yaw": 0}}


def test_a_turn_that_cannot_be_worked_out_here_is_left_out_with_why_and_a_pin_still_holds():
    plan = {"items": {
        "kiosk": {"kind": "stall", "at": [0, 0], "face": "path", "rank": "a0"},
        "wall": {"kind": "led_wall", "on": "deck1", "rank": "a1"},
        "walkers": {"kind": "walk", "along": "p", "n": 3, "rank": "a2"},
        "hall": {"kind": "tent", "at": [0, 0], "pinned": ["yaw"], "rank": "a3"},
        "gate": {"kind": "arch", "at": [0, 0], "rank": "a4"}}}
    proposal, dropped = settle({"set": {"kiosk": {"turn_cw": 40}, "wall": {"turn_cw": 40}, "walkers": {"turn_cw": 40},
                                        "hall": {"turn_cw": 40, "w": 20}, "gate": {"turn_cw": "a bit"}}}, plan=plan)
    assert proposal["set"] == {"hall": {"w": 20}}
    text = " | ".join(dropped)
    assert '"kiosk": its turn (it faces a path or a thing' in text and 'it turns with "deck1"' in text
    assert "a walk is not turned by an angle" in text and "a number of degrees clockwise" in text
    assert '"hall" is pinned: the change to yaw' in text


# ── what the model is told of whose checks they are, and what the items are called ─────────────────────────────
def test_a_first_round_s_checks_are_the_set_s_own_and_a_repair_round_s_are_the_last_answer_s():
    """UAT 2026-12-21: a first ask carries the checks the set already had, and the prompt read every check as the last
    answer's to fix, so the words said "as you asked, I left the two picnic-table warnings alone"."""
    issue = [{"check": "overlap", "id": "food", "level": "warn", "msg": "x"}]
    first, _ = setplan.payload({"input": {"setPlan": inp(words="Move the bar 5 m east", issues=issue)}})
    again, _ = setplan.payload({"input": {"setPlan": inp(words="Move the bar 5 m east\n\nRound 2: fix the 1 error the "
                                                               "checks found, without moving anything pinned.", issues=issue)}})
    none, _ = setplan.payload({"input": {"setPlan": inp(words="Move the bar")}})
    assert first["issuesAre"] == "already in the set before this ask"
    assert again["issuesAre"] == "from building your last answer"
    assert "issuesAre" not in none
    for said in (first["issuesAre"], again["issuesAre"]):
        assert f'"{said}"' in setplan.system_prompt()


def test_the_names_a_person_gave_go_with_the_ids_they_stand_for():
    """UAT 2026-12-21: a prop renamed "AC plant + backup generator" was only prop_1 to the Producer."""
    plan = {"items": {"prop_1": {"kind": "prop", "at": [0, 0], "label": " AC plant +  backup generator ", "rank": "a0"},
                      "prop_2": {"kind": "prop", "at": [5, 0], "rank": "a1"},
                      "bar": {"kind": "tent", "at": [9, 0], "name": "The bar", "rank": "a2"}}}
    body, _ = setplan.payload({"input": {"setPlan": inp(plan=plan, words="x")}})
    assert body["names"] == {"prop_1": "AC plant + backup generator", "bar": "The bar"}
    assert body["set"]["items"]["prop_1"]["label"].strip().startswith("AC plant")
    plain, _ = setplan.payload({"input": {"setPlan": inp(plan={"items": {"prop_2": plan["items"]["prop_2"]}}, words="x")}})
    assert "names" not in plain


def test_the_prompt_says_which_way_a_turn_runs_and_what_is_infrastructure():
    text = " ".join(setplan.system_prompt().split())
    assert "`turn_cw`" in text and "0 faces south, 90 east, 180 north and 270 west" in text
    assert "Move the small thing, not the big one." in text and "whether to unpin it" in text
    assert "Never write that the person asked for something unless it is in the `ask`" in text
    assert "It is not a limit" in text


# ── the planner on a model port ─────────────────────────────────────────────
class Port:
    """A model port double: keeps each call and answers what it was given (or raises)."""

    def __init__(self, answer=None, error=None, usage=(12000, 1500)):
        self.answer, self.error, self.usage, self.calls = answer, error, usage, []
        self.model = "port-default"

    def call(self, purpose, system, payload, schema, *, usage, **kw):
        self.calls.append({"purpose": purpose, "system": system, "payload": payload, "schema": schema, **kw})
        usage.add(*self.usage, kw.get("model"))
        if self.error:
            raise self.error
        return self.answer


ANSWER = {"proposal": {"set": {"food": {"pitch": 8, "aisle": 4}, "main": {"at": [5, -90]}},
                       "add": [{"id": "food_link", "kind": "path", "points": [[6, 40], [60, 10]], "width": 6}],
                       "why": {"food": "4 m lanes clear the fire check."}},
          "words": "Wider lanes in the food court and a short path to it."}


def req(step="change", **more) -> dict:
    return {"jobId": "job_1", "input": {"setPlan": inp(step, words="make room", **more)}}


def test_the_planner_makes_one_call_on_the_steps_model_and_effort_and_settles_it():
    port = Port(ANSWER)
    planner = setplan.SetPlanner(port)
    out = planner.plan(req())
    (call,) = port.calls
    assert call["purpose"] == "set_plan" and call["model"] == "eu.anthropic.claude-opus-5-5" and call["effort"] == "medium"
    assert call["max_tokens"] == setplan.MAX_TOKENS and call["schema"] == setplan.output_schema()
    assert call["system"] == setplan.system_prompt()
    body = call["payload"]
    assert body["step"] == "change" and body["ask"] == "make room" and body["set"]["items"]["main"]["pinned"] is True
    assert "issues" not in body and call["images"] is None
    assert out["proposal"]["set"] == {"food": {"pitch": 8, "aisle": 4}}  # the pinned stage stays put
    assert out["dropped"] == ['"main" is pinned: the change to at']
    assert out["words"].startswith("Wider lanes") and "Left out" in out["words"]
    assert out["_usage"] == {"input_tokens": 12000, "output_tokens": 1500} and out["_effort"] == "medium"


def test_a_fix_round_runs_lower_and_carries_its_issues_and_the_config_picks_the_model():
    port = Port(ANSWER)
    planner = setplan.SetPlanner(port)
    planner.use_config({"setPlanModel": "eu.anthropic.claude-sonnet-5-5"})
    planner.plan(req(issues=[{"check": "fire_lane", "id": "food", "level": "error", "msg": "3 m"}]))
    call = port.calls[0]
    assert call["effort"] == "low" and call["model"] == "eu.anthropic.claude-sonnet-5-5"
    assert call["payload"]["issues"] == [{"check": "fire_lane", "id": "food", "level": "error", "msg": "3 m"}]
    planner.use_config({})
    assert planner.model == "eu.anthropic.claude-opus-5-5"


def test_a_layout_step_says_what_it_may_add():
    port = Port({"proposal": {}, "words": "Paths."})
    setplan.SetPlanner(port).plan({"jobId": "j", "input": {"setPlan": inp("site", {"site": {"w": 100, "d": 80}, "items": {}})}})
    body = port.calls[0]["payload"]
    assert body["stepAdds"] == ["path", "fence", "area", "existing", "keep_out", "water"] and body["set"] == {
        "site": {"w": 100, "d": 80}, "items": {}, "phases": [{"id": "build", "name": "Build"}, {"id": "show", "name": "Show"},
                                                             {"id": "dismantle", "name": "Dismantle"}]}


def test_a_failed_call_carries_what_it_spent_and_its_model():
    port = Port(error=ModelError("set_plan: timed out", "timeout"))
    with pytest.raises(ModelError) as e:
        setplan.SetPlanner(port).plan(req())
    assert e.value.usage == {"input_tokens": 12000, "output_tokens": 1500}
    assert e.value.model == "eu.anthropic.claude-opus-5-5"


def _png() -> bytes:
    import io

    from PIL import Image
    buf = io.BytesIO()
    Image.new("RGB", (40, 30), (180, 120, 60)).save(buf, "PNG")
    return buf.getvalue()


def _asset(n: int) -> dict:
    return {"sha256": "sha256:" + f"{n:x}" * 64, "url": f"https://cdn.example/in/{n}.png", "mime": "image/png"}


BRIEF = {"title": "Oak Fest", "spine": {
    "proposition": "The slowest festival in Ireland.", "insight": "People want to linger, not queue.",
    "audience": "Families from Cork.", "tone": "Warm, wooden, unhurried.", "feel": "At ease.",
    "mandatories": ["The oak logo at every gate"], "donts": ["No neon"], "format": "One weekend, outdoors"}}
CONTEXT = [{"kind": "palette", "title": "Oak · colours", "text": "Accents: Oak #8B5A2B, Moss #4A6B3A"},
           {"kind": "brand_rule", "title": "Oak · rule", "text": "Do: natural materials"},
           {"kind": "typography", "title": "Oak · type", "text": "Recoleta (headlines)"}]


def test_the_linked_pictures_go_with_their_names_and_the_cameras_brief_and_palette_go_too():
    """Gaps found in UAT 2026-12-21: the linked references, the cameras, the proposition and insight and the palette
    never reached the model."""
    port = Port(ANSWER)
    fetched = []
    r = req(refs=[{"role": "texture", "name": "Oak boards (ref_01J0000000000000000000000A)", "asset": _asset(1)},
                  {"role": "logo", "name": "Oak Fest logo", "asset": _asset(2)}])
    r["input"]["brief"] = copy.deepcopy(BRIEF)
    r["input"]["context"] = copy.deepcopy(CONTEXT)
    out = setplan.SetPlanner(port).plan(r, fetch=lambda url: fetched.append(url) or _png())
    call = port.calls[0]
    body = call["payload"]
    assert body["pictures"] == [{"picture": 1, "role": "texture", "label": "Oak boards (ref_01J0000000000000000000000A)",
                                 "use": setplan.PICTURE_USE["texture"]},
                                {"picture": 2, "role": "logo", "label": "Oak Fest logo", "use": setplan.PICTURE_USE["logo"]}]
    assert len(call["images"]) == 2 and call["vision"] is True and len(fetched) == 2
    cams = body["set"]["cameras"]
    assert cams["aerial"] == {"name": "aerial", "pos": [-210, 150, 230], "look": [0, 0, -5], "fov": 34}
    assert "rank" not in cams["gate"]
    spine = body["brief"]["spine"]
    assert spine["proposition"] == BRIEF["spine"]["proposition"] and spine["insight"] == BRIEF["spine"]["insight"]
    assert spine["mandatories"] == BRIEF["spine"]["mandatories"] and spine["donts"] == ["No neon"]
    kinds = [c["kind"] for c in body["context"]]
    assert kinds == ["brand_rule", "palette"]  # typography is not read by a set (opReads.set_plan)
    got = out["_received"]
    assert got["refs"] == 2 and got["refRoles"] == ["texture", "logo"] and got["cameras"] == len(FESTIVAL["cameras"])
    assert got["read"]["refs"] == 2 and got["read"]["cameras"] == len(FESTIVAL["cameras"])
    assert {"proposition", "insight"} <= set(got["read"]["briefParts"])
    assert got["context"] == {"palette": 1, "brand_rule": 1, "typography": 1} and got["read"]["context"] == {"brand_rule": 1, "palette": 1}


def test_what_the_call_got_is_counts_and_kinds_never_words_names_or_pictures():
    r = req(refs=[{"role": "texture", "name": "Secret client board", "asset": _asset(1)}])
    r["input"]["brief"] = copy.deepcopy(BRIEF)
    r["input"]["context"] = copy.deepcopy(CONTEXT)
    got = setplan.received(r, setplan.payload(r, None)[0])
    text = json.dumps(got)
    for secret in ("Secret client board", "make room", "slowest", "Oak #8B5A2B", "cdn.example", "Recoleta"):
        assert secret not in text
    assert got["ask"] is True and got["items"] == len(FESTIVAL["items"]) and got["read"]["refs"] == 0  # nothing fetched


def test_a_picture_that_cannot_be_read_is_left_out_and_the_count_says_so():
    port = Port(ANSWER)
    r = req(refs=[{"role": "texture", "asset": _asset(1)}, {"role": "colour", "asset": _asset(2)}])
    out = setplan.SetPlanner(port).plan(r, fetch=lambda url: _png() if url.endswith("/2.png") else b"not a picture")
    assert port.calls[0]["payload"]["pictures"] == [{"picture": 1, "role": "colour", "use": setplan.PICTURE_USE["colour"]}]
    assert out["_received"]["refs"] == 2 and out["_received"]["read"]["refs"] == 1


def test_a_picture_named_with_a_role_that_means_nothing_on_a_set_is_read_as_a_look_reference_with_its_use():
    """UAT 2026-12-21 R26: five set references went as "character" (the default role a picture is named with), and
    the model was told nothing of what each was for."""
    name = "mealtimes_long-table-hospitality-warm-low-light"
    r = req(refs=[{"role": "character", "name": name, "asset": _asset(1)},
                  {"role": "site_map", "name": "Plot plan", "asset": _asset(2)}])
    body, _ = setplan.payload(r, lambda url: _png())
    first, second = body["pictures"]
    assert first["role"] == "style" and first["label"] == name and "part of the set its label names" in first["use"]
    assert second["role"] == "site_map" and second["use"] == setplan.PICTURE_USE["site_map"]
    assert [setplan.picture_role(x) for x in ("character", "pose", "other", "artwork", None)] == \
        ["style", "style", "style", "artwork", "style"]
    # every role a picture can be read as is one the contract has
    roles = set(json.loads((setplan.contracts_dir() / "common.schema.json").read_text())["$defs"]["refRole"]["enum"])
    assert set(setplan.PICTURE_USE) <= roles


def test_placement_failures_go_right_after_the_errors_marked_must_fix_with_their_numbers():
    """UAT 2026-12-21 R29: "placed 0 of 3", "no area to stand in (0 m²)" were plain warnings, so no round fixed them."""
    issues = [
        {"check": "blocked_path", "id": "hall", "level": "warn", "msg": "takes 1.5 m of path"},
        {"check": "crowd_density", "id": "diners", "level": "warn", "msg": '"diners" has no area to stand in (0 m²): left out 20 people',
         "placed": 0, "wanted": 20, "left_out": 20},
        {"check": "crowd_density", "id": "bar", "level": "warn", "msg": "6 people on 2 m²", "placed": 4, "wanted": 6, "left_out": 2},
        {"check": "overlap", "id": "stage", "level": "warn", "msg": '"stage" is meant to be inside "tent" but sticks out'},
        {"check": "rule_unsatisfiable", "id": "tables", "level": "warn", "msg": "placed 0 of 3 tables", "placed": 0, "wanted": 3,
         "rejected": {"near tent": 4}},
        {"check": "dup_id", "id": "x", "level": "error", "msg": "dup"},
    ]
    out = setplan.issues_for(issues)
    assert [x["id"] for x in out] == ["x", "diners", "stage", "tables", "hall", "bar"]
    assert [x["id"] for x in out if x.get("must_fix")] == ["diners", "stage", "tables"]
    assert out[1]["placed"] == 0 and out[1]["wanted"] == 20 and "rejected" not in out[3]
    assert not setplan.placement_failed({"check": "rule_unsatisfiable", "level": "info", "placed": 0, "want": 10})


def test_a_change_takes_a_field_out_with_null_and_says_whether_a_field_or_its_value_was_wrong():
    """UAT 2026-12-21 R35: a crowd's face could not be taken out once its stage was removed, and the note lumped "not
    a field" with "a value it can't take", so neither the person nor the model learned which."""
    plan = {"items": {"crowd": {"kind": "crowd_zone", "zone": {"at": [0, 0], "w": 4, "d": 4}, "n": 5, "face": "gone",
                                "mood": "warm", "rank": "a0"}}}
    proposal, dropped = settle({"set": {"crowd": {"face": None, "mood": "standing and chatting in small groups",
                                                  "zone": None, "colour": "#ff0000", "note": None}}}, plan=plan)
    assert proposal["set"] == {"crowd": {"face": None}}  # note is not set, so taking it out changes nothing
    assert '"crowd": colour (not a field a crowd_zone takes)' in dropped
    assert any(d.startswith('"crowd": the new mood (a value a crowd_zone can\'t take: ') and "too long" in d for d in dropped)
    assert '"crowd": taking out zone (a crowd_zone needs it)' in dropped
    assert setplan.proposal_errors(proposal) == []
    # added and changed against one schema: what an add takes, a change takes
    added, none = settle({"add": [{"id": "c2", "kind": "crowd_zone", "zone": {"at": [0, 0], "w": 4, "d": 4}, "n": 5,
                                   "face": "stage", "mood": "warm"}]}, step="people", plan=plan)
    assert none == [] and added["add"][0]["mood"] == "warm"
    changed, none = settle({"set": {"crowd": {"face": "stage", "mood": "warm"}}}, plan=plan)
    assert none == [] and changed["set"]["crowd"] == {"face": "stage", "mood": "warm"}
    assert "mood str <=24 chars" in setplan.kit_text()



EXITS = {"site": {"w": 120, "d": 80}, "items": {
    **{f"exit{i}_sign": {"kind": "sign", "at": [i * 10.0, -30.0], "w": 1.2, "h": 0.4, "lift": 2.4, "label": "EXIT",
                         "rank": f"a{i}"} for i in range(1, 9)},
    "east_rows": {"kind": "stall_row", "along": "main", "n": 4, "rank": "b0"},
    "main": {"kind": "path", "points": [[-50, 0], [50, 0]], "width": 8, "rank": "c0"},
}}


def test_a_sign_moves_and_resizes_like_a_banner_its_kind_takes_the_fields_of():
    """UAT 2026-12-21: every move of eight exit signs was dropped as `at` not being a field a sign takes. kind.sign is
    a bare $ref to kind.banner (and kind.stall_row to kind.shop_row), and the fields were read without following it."""
    for alias, of in (("sign", "banner"), ("stall_row", "shop_row")):
        assert setplan.kind_fields(alias) == setplan.kind_fields(of) and setplan.kind_fields(alias)
    assert {"at", "yaw", "w", "lift", "label"} <= setplan.kind_fields("sign")
    moves = {f"exit{i}_sign": {"at": [i * 8.0, -24.0], "yaw": 90} for i in range(1, 9)}
    proposal, dropped = settle({"set": {**moves, "exit1_sign": {"at": [8.0, -24.0], "w": 0.96, "lift": 1.92}}},
                               plan=EXITS)
    assert dropped == []
    assert proposal["set"]["exit1_sign"] == {"at": [8.0, -24.0], "w": 0.96, "lift": 1.92}
    assert proposal["set"]["exit8_sign"] == {"at": [64.0, -24.0], "yaw": 90}
    assert setplan.proposal_errors(proposal) == []
    # its values are still checked against the banner's schema, and a field no banner has is still refused
    _, dropped = settle({"set": {"exit2_sign": {"at": [1, 2, 3], "lift": 500, "pitch": 2}}}, plan=EXITS)
    assert '"exit2_sign": pitch (not a field a sign takes)' in dropped
    assert any(d.startswith('"exit2_sign": the new at, lift (a value a sign can\'t take') for d in dropped)
    # a stall row (a shop row's fields) changes too
    proposal, dropped = settle({"set": {"east_rows": {"n": 6}}}, plan=EXITS)
    assert dropped == [] and proposal["set"] == {"east_rows": {"n": 6}}


def test_a_change_to_the_site_says_the_site_is_not_an_item():
    proposal, dropped = settle({"set": {"site": {"w": 96, "d": 64}}}, plan=EXITS)
    assert proposal["set"] == {} and dropped == ['the change to "site": the site is not an item (its sides go in '
                                                 "proposal.site, as {w, d})"]


def test_words_over_an_answer_whose_every_change_was_left_out_say_nothing_changed():
    """UAT 2026-12-21: the words said "All eight exit signs move to their exit openings" over a round that changed
    nothing (every move left out). The model's words are not shown when nothing it proposed was kept."""
    dropped = [f'"exit{i}_sign": at (not a field a sign takes)' for i in range(1, 9)]
    claim = "All eight exit signs move to their exit openings. None is pinned, so they were moved directly."
    words = setplan.words_with(claim, dropped, changed=False)
    assert "exit openings" not in words and "moved directly" not in words
    assert words.startswith(setplan.NOTHING_KEPT)
    assert '"exit1_sign": at (not a field a sign takes)' in words and "and 5 more" in words
    assert len(words) <= setplan.WORDS_MAX
    # some of it kept: the words stay, with what was left out after them
    assert setplan.words_with(claim, dropped[:1]).startswith("All eight exit signs")
    assert setplan.words_with("Nothing to change here.", [], changed=False) == "Nothing to change here."


def test_the_planner_says_nothing_changed_and_hands_back_what_was_left_out():
    answer = {"proposal": {"set": {"site": {"w": 96}, "nowhere": {"at": [0, 0]}}, "remove": ["ghost"]},
              "words": "The site shrinks to 96 m and the signs move."}
    out = setplan.SetPlanner(Port(answer)).plan(req())
    assert setplan.changes_in(out["proposal"]) == 0 and len(out["dropped"]) == 3
    assert out["words"].startswith(setplan.NOTHING_KEPT) and "shrinks" not in out["words"]


def test_the_job_carries_what_was_left_out_for_the_next_round():
    answer = {"proposal": {"set": {"site": {"w": 96}, "food": {"pitch": 8}}}, "words": "Tighter pitches."}
    h, tok = harness(setplan.SetPlanner(Port(answer)))
    job = post(h, tok, set_request())
    assert job["state"] == "completed" and job["setPlan"]["proposal"]["set"] == {"food": {"pitch": 8}}
    assert job["setPlan"]["dropped"] == ['the change to "site": the site is not an item (its sides go in proposal.site, as '
                                         "{w, d})"]
    # nothing left out: no dropped list at all
    h, tok = harness(setplan.SetPlanner(Port({"proposal": {"set": {"food": {"pitch": 8}}}, "words": "Tighter."})))
    assert "dropped" not in post(h, tok, set_request())["setPlan"]


class Wire:
    """A wire that answers fixed texts and keeps each send."""
    api = "anthropic"

    def __init__(self, *texts):
        self.texts, self.sent = list(texts), []

    def send(self, **kw):
        self.sent.append(kw)
        return Reply(self.texts.pop(0), "ok", (1000, 200))


def test_on_the_real_port_the_schema_goes_in_the_prompt_and_the_timeout_is_what_is_left():
    wire = Wire(json.dumps(ANSWER))
    t = [100.0]
    port = ModelPort(wire, "claude-opus-5-5", timeout=120.0)
    planner = setplan.SetPlanner(port, clock=lambda: t[0])
    out = planner.plan(req(), room_s=40.0)
    (sent,) = wire.sent
    assert sent["schema_mode"] == "prompt" and sent["effort"] == "medium" and sent["model"] == "eu.anthropic.claude-opus-5-5"
    assert sent["timeout"] == 40.0 - setplan.SETTLE_S
    assert out["proposal"]["set"] == {"food": {"pitch": 8, "aisle": 4}}


def test_an_answer_that_does_not_match_is_asked_once_more_with_only_the_time_left():
    t = [0.0]

    class SlowWire(Wire):
        def send(self, **kw):
            t[0] += 20.0
            return super().send(**kw)

    wire = SlowWire(json.dumps({"words": "no proposal"}), json.dumps(ANSWER))
    planner = setplan.SetPlanner(ModelPort(wire, "claude-opus-5-5", timeout=120.0), clock=lambda: t[0])
    planner.plan(req(), room_s=52.0)
    assert [s["timeout"] for s in wire.sent] == [49.0, 29.0]


def test_the_deadline_never_gives_a_call_less_than_the_least():
    port = ModelPort(Wire(), "claude-opus-5-5", timeout=120.0)
    late = setplan.call_port(port, 10.0, lambda: 50.0)
    assert late.timeout == setplan.MIN_CALL_S and port.timeout == 120.0 and isinstance(late, ModelPort)


def test_make_finds_the_port_or_falls_back_to_the_passthrough():
    from director import PassthroughDirector
    assert isinstance(setplan.make(PassthroughDirector()), setplan.PassthroughPlanner)

    class D:
        port = Port()
    assert isinstance(setplan.make(D()), setplan.SetPlanner)


# ── the relay ───────────────────────────────────────────────────────────────
def harness(planner=None, **flags) -> tuple[Harness, str]:
    cfg = base_config()
    cfg["flags"] = {**cfg.get("flags", {}), "set": True, **flags}
    h = Harness(cfg)
    if planner is not None:
        h.relay.set_planner = planner
    return h, h.as_person()


def set_request(step="change", **sp) -> dict:
    body = {**envelope("set_plan", new_id("job")), "input": {"setPlan": {**inp(step, words="make room"), **sp}}}
    body["node"] = {"kind": "set", "id": new_id("set")}
    return body


def post(h, tok, body, expect=200) -> dict:
    return h.call("POST", "/jobs", body, tok, expect=expect)[1]


def test_set_plan_is_an_internal_op_on_the_text_quota():
    assert "set_plan" in service.INTERNAL_OPS and "set_plan" in service.BUILT_OPS
    assert "set_plan" not in service.NO_DIRECTOR_OPS
    assert service.QUOTA_CLASS["set_plan"] == "text"
    assert service.crew_for("set_plan") == "set"


def test_with_no_model_the_relay_answers_the_example_proposal_by_the_rules():
    h, tok = harness()
    job = post(h, tok, set_request())
    assert job["state"] == "completed" and job["quotaClass"] == "text" and job["crew"] == "set"
    assert job["setPlan"]["by"] == "rules" and job["setPlan"]["proposal"]["set"] == PROPOSAL["set"]
    assert job["setPlan"]["proposal"]["base_version"] == 3
    assert job["cost"]["reserved"] == 0 and not job["cost"].get("agentUsd")
    assert job["director"]["promptVersion"] == "set_plan.v1" and job["director"]["output"]["by"] == "rules"


def test_flag_off_refuses_before_anything_runs():
    h, tok = harness(set=False)
    out = post(h, tok, set_request(), expect=403)
    assert out["error"]["code"] == "flag_off" and "Sets are switched off" in out["error"]["message"]


def test_claude_off_refuses_a_set_plan_and_spends_nothing():
    port = Port(ANSWER)
    h, tok = harness(setplan.SetPlanner(port))
    h.limits("blue", allow={"claude": False, "makers": ["runway"]})
    out = post(h, tok, set_request(), expect=403)
    assert out["error"]["code"] == "not_allowed" and "Set agent can't plan" in out["error"]["message"]
    assert port.calls == []


def test_a_set_plan_without_its_input_is_refused():
    h, tok = harness()
    body = set_request()
    body["input"]["setPlan"]["step"] = "change"
    body["input"]["setPlan"].pop("words", None)
    out = post(h, tok, body, expect=400)
    assert out["error"]["code"] == "invalid_input" and "Say what to change" in out["error"]["message"]


def test_claude_plans_and_its_cost_is_booked_on_the_round():
    port = Port(ANSWER)
    h, tok = harness(setplan.SetPlanner(port))
    job = post(h, tok, set_request())
    assert job["state"] == "completed" and job["setPlan"]["by"] == "claude"
    assert job["setPlan"]["proposal"]["set"] == {"food": {"pitch": 8, "aisle": 4}}
    assert "Left out" in job["setPlan"]["words"]
    assert job["cost"]["agentUsd"] == pytest.approx((12000 * 4 + 1500 * 20) / 1e6)
    assert job["director"]["output"]["dropped"] == 1 and job["director"]["output"]["effort"] == "medium"


def test_the_director_trace_says_what_the_set_agent_got(caplog):
    import logging
    port = Port(ANSWER)
    h, tok = harness(setplan.SetPlanner(port))
    body = set_request(refs=[{"role": "texture", "name": "Oak boards", "asset": _asset(1)}])
    body["input"]["context"] = copy.deepcopy(CONTEXT)
    with caplog.at_level(logging.INFO, logger="relay"):
        post(h, tok, body)
    lines = [json.loads(r.getMessage()) for r in caplog.records if r.name == "relay" and '"director"' in r.getMessage()]
    (trace,) = [x for x in lines if x.get("op") == "set_plan"]
    got = trace["received"]
    assert got["refs"] == 1 and got["refRoles"] == ["texture"] and got["cameras"] == len(FESTIVAL["cameras"])
    assert got["context"] == {"palette": 1, "brand_rule": 1, "typography": 1} and "read" in got
    assert "Oak boards" not in json.dumps(trace) and "make room" not in json.dumps(trace)


def test_a_call_out_of_time_fails_plainly_and_keeps_what_it_spent():
    port = Port(error=ModelError("set_plan: timed out", "timeout"))
    h, tok = harness(setplan.SetPlanner(port))
    job = post(h, tok, set_request())
    assert job["state"] == "failed" and job["error"]["code"] == "timeout" and job["error"]["retryable"]
    assert "ran out of time" in job["error"]["message"] and job["cost"]["agentUsd"] > 0


def test_an_unreadable_answer_fails_retryably():
    port = Port(error=ModelError("set_plan: not JSON", "invalid_output"))
    h, tok = harness(setplan.SetPlanner(port))
    job = post(h, tok, set_request())
    assert job["state"] == "failed" and job["error"]["code"] == "internal" and job["error"]["retryable"]


# ── UAT 2026-12-21: what of the brief a set reads ────────────────────────────────────────────

MANDATORIES = [f"Mandatory {i}: the structure is designed, built and dismantled by the agency, certified for heat and to "
               f"French public-venue rules, with C-level guest handling and a footprint planning assumption to confirm "
               f"with the client before build; service levels as agreed, line {i}." for i in range(14)]
BUILD_BRIEF = {"title": "Festival cool room", "spine": {
    "proposition": "The coolest room on the Croisette.", "insight": "I" * 400, "audience": "A" * 400, "tone": "T" * 300,
    "feel": "F" * 200, "format": "One week, one structure",
    "mandatories": MANDATORIES, "donts": ["Don't build a brand space with a meeting room bolted on.", "No neon."],
    "scope": "Design, build and dismantle one cooled structure on the beach; guest operations for 40 a day.",
    "open_questions": ["Footprint of the beach plot: ask the client.", "Capacity at peak?", "AC power on site, and how much?"],
    "pictures": ["texture: bamboo slat wall", "arrival: shaded entrance with a queue"]}}


def test_every_mandatory_goes_whole_with_the_open_questions_scope_and_named_pictures():
    """R25: the spine kept 6 of 16 mandatories, each cut at 120 characters; R13: the scope and the open questions never
    reached the Producer; R15: the brief's pictures went as file names, if at all."""
    assert all(len(m) > 200 for m in MANDATORIES)
    port = Port(ANSWER)
    r = req()
    r["input"]["brief"] = copy.deepcopy(BUILD_BRIEF)
    out = setplan.SetPlanner(port).plan(r)
    spine = port.calls[0]["payload"]["brief"]["spine"]
    assert spine["mandatories"] == MANDATORIES and spine["donts"] == BUILD_BRIEF["spine"]["donts"]
    for part in ("open_questions", "scope", "pictures", "proposition", "insight", "audience", "tone", "feel", "format"):
        assert spine[part] == BUILD_BRIEF["spine"][part], part
    assert list(spine)[:5] == ["mandatories", "donts", "proposition", "open_questions", "scope"]
    assert {"open_questions", "scope", "pictures"} <= set(out["_received"]["read"]["briefParts"])


def test_a_brief_with_every_mandatory_whole_is_a_valid_set_plan_job():
    h, tok = harness(setplan.SetPlanner(Port(ANSWER)))
    body = set_request()
    body["input"]["brief"] = copy.deepcopy(BUILD_BRIEF)
    post(h, tok, body)
    bad = set_request()
    bad["input"]["brief"] = {**copy.deepcopy(BUILD_BRIEF), "spine": {**BUILD_BRIEF["spine"], "open_questions": ["x" * 301]}}
    post(h, tok, bad, expect=400)


def test_the_prompt_says_open_questions_are_assumptions_to_flag_never_facts():
    text = setplan.system_prompt()
    assert "open_questions" in text and "never facts" in text and "assumption the person must confirm" in text
    assert "every line whole" in text and "`scope`" in text and "`pictures`" in text


# ── production kinds and kit (features/set-production-kit.clan) ───────────────
SITE_AS_IS = {"items": {
    "lodge": {"kind": "existing", "at": [10, 10], "w": 20, "d": 12, "h": 8, "label": "Gate lodge", "rank": "a0"},
    "car_park": {"kind": "area", "zone": {"at": [-40, 0], "w": 30, "d": 40}, "label": "Car park", "rank": "a1"},
    "lawn": {"kind": "keep_out", "zone": {"at": [40, 0], "w": 20, "d": 20}, "rank": "a2"},
    "tap": {"kind": "water_point", "at": [0, 0], "rank": "a3"},
}}


def settle_asked(proposal: dict, words: str | None = None):
    more = {"words": words} if words is not None else {}
    return setplan.settle({"proposal": proposal, "words": "w"}, inp("change", SITE_AS_IS, **more))


def test_the_site_step_adds_the_ground_as_it_is_and_units_the_production_structures():
    assert {"area", "existing", "keep_out"} <= set(setplan.STEP_KINDS["site"])
    assert {"bridge", "truss", "portal", "generator", "water_point"} <= set(setplan.STEP_KINDS["units"])
    added, dropped = settle({"add": [
        {"id": "yard", "kind": "area", "zone": {"at": [0, 0], "w": 30, "d": 20}, "label": "Truck bay", "group": "Back of house"},
        {"id": "hall_b", "kind": "existing", "at": [50, 0], "w": 20, "d": 12, "h": 8},
        {"id": "beds", "kind": "keep_out", "zone": {"poly": [[0, 30], [10, 30], [10, 40]]}},
        {"id": "road", "kind": "path", "points": [[0, 0], [50, 0]], "width": 3, "made_of": "trackway"},
        {"id": "ring", "kind": "fence", "points": [[0, 0], [35, 0]], "panel": 3.5, "made_of": "fence_panel"},
    ]}, step="site", plan={"items": {}})
    assert dropped == []
    assert [a["id"] for a in added["add"]] == ["yard", "hall_b", "beds", "road", "ring"]
    _, none = settle({"add": [{"id": "g1", "kind": "generator", "at": [0, 0]}]}, step="site", plan={"items": {}})
    assert any("this step adds" in d for d in none)


def test_made_of_takes_only_the_units_its_kind_is_made_of_and_a_tent_its_forms():
    added, dropped = settle({"add": [
        {"id": "sail", "kind": "tent", "at": [0, 0], "w": 8, "d": 8, "h": 4, "form": "sail"},
        {"id": "bad", "kind": "path", "points": [[0, 0], [9, 0]], "made_of": "fence_panel"},
        {"id": "worse", "kind": "tent", "at": [20, 0], "form": "igloo"},
        {"id": "stands", "kind": "row", "from": [0, 0], "to": [10, 0], "n": 3, "square": True},
    ]}, plan={"items": {}})
    assert [a["id"] for a in added["add"]] == ["sail", "stands"]
    assert len(dropped) == 2 and all(d.startswith("the new ") for d in dropped)


def test_an_existing_building_is_not_moved_resized_or_removed_unless_the_ask_names_it():
    change = {"set": {"lodge": {"at": [30, 10], "h": 9, "note": "listed building"}}, "remove": ["lodge"]}
    kept, dropped = settle_asked({"set": change["set"]})
    assert kept["set"] == {"lodge": {"note": "listed building"}}
    assert dropped == ['"lodge" is an existing building the ask does not name: the change to at, h']
    kept, dropped = settle_asked({"remove": ["lodge"]}, "Clear the overlap near the gate")
    assert kept["remove"] == []
    assert dropped == ['the removal of "lodge": it is an existing building, and the ask does not name it']
    # a turn is a move too
    kept, dropped = settle_asked({"set": {"lodge": {"turn_cw": 30}}}, "Tidy the site")
    assert "lodge" not in kept["set"] and any("existing building" in d for d in dropped)


def test_an_existing_building_the_ask_names_may_be_changed():
    for words in ('Move it 20 m east.\nAbout: "lodge"', "Shift the gate lodge 20 m east", "move lodge east"):
        kept, dropped = settle_asked({"set": {"lodge": {"at": [30, 10]}}}, words)
        assert kept["set"] == {"lodge": {"at": [30, 10]}} and dropped == [], words
    # another item's name is not this one's, and an id inside a longer word is not the id
    for words in ("Move the car park east", "the lodgers want shade"):
        kept, _ = settle_asked({"set": {"lodge": {"at": [30, 10]}}}, words)
        assert kept["set"] == {}, words
    kept, dropped = settle_asked({"remove": ["lodge"]}, "Take out the Gate Lodge")
    assert kept["remove"] == ["lodge"] and dropped == []


def test_other_kinds_are_as_free_as_before_and_a_pin_still_holds_an_existing_building():
    kept, dropped = settle_asked({"set": {"car_park": {"zone": {"at": [-45, 0], "w": 30, "d": 40}}, "tap": {"at": [2, 2]}}})
    assert set(kept["set"]) == {"car_park", "tap"} and dropped == []
    plan = copy.deepcopy(SITE_AS_IS)
    plan["items"]["lodge"]["pinned"] = True
    kept, dropped = setplan.settle({"proposal": {"set": {"lodge": {"at": [30, 10]}}}, "words": "w"},
                                   inp("change", plan, words='Move it.\nAbout: "lodge"'))
    assert kept["set"] == {} and dropped == ['"lodge" is pinned: the change to at']


def test_the_kit_text_names_the_units_the_production_kit_and_the_new_kinds():
    text = setplan.kit_text()
    assert "- trackway: Trackway panel, 2.5 x 3 m, by area (made_of on: area, path)" in text
    assert "- fence_panel: Temporary fence panel, 3.5 m, by run (made_of on: fence)" in text
    assert "- crowd_barrier: Crowd barrier, 2.3 m, by run (made_of on: fence)" in text
    assert '- Shade sail: tent {d: 8, form: "sail", h: 4, w: 8}' in text
    for kind in ("area", "existing", "keep_out", "bridge", "truss", "portal", "generator", "water_point"):
        assert f"\n- {kind} (" in text, kind
    assert "group str <=80 chars" in text


def test_the_prompt_tells_the_producer_what_the_new_kinds_are_for():
    prompt = setplan.system_prompt()
    for must in ("never a crowd_zone of 0 people", "An `existing` item stays where it is", "`keep_out`", "`made_of`",
                 "`square`: true", "`group`"):
        assert must in prompt, must



# ── water, outlines and hospitality (features/set-kit-more.clan; issue #531) ──
SITE_WET = {"items": {
    **SITE_AS_IS["items"],
    "pond": {"kind": "water", "zone": {"at": [60, -30], "w": 18, "d": 12}, "label": "Lake", "rank": "a4"},
    "moat": {"kind": "water", "points": [[-20, -20], [20, -20], [20, 20], [-20, 20]], "width": 8, "loop": True, "rank": "a5"},
}}


def test_water_is_a_site_kind_and_furniture_and_containers_units():
    assert "water" in setplan.STEP_KINDS["site"]
    assert {"furniture", "container"} <= set(setplan.STEP_KINDS["units"])
    added, dropped = settle({"add": [
        {"id": "pond", "kind": "water", "zone": {"at": [0, 0], "w": 18, "d": 12}},
        {"id": "river", "kind": "water", "points": [[0, 0], [50, 10]], "width": 6, "curve": True},
        {"id": "hall", "kind": "existing", "outline": [[0, 0], [22, 0], [22, 5], [10, 5], [10, 14], [0, 14]], "h": 7},
    ]}, step="site", plan={"items": {}})
    assert dropped == [] and [a["id"] for a in added["add"]] == ["pond", "river", "hall"]
    added, dropped = settle({"add": [
        {"id": "sofa1", "kind": "furniture", "form": "sofa", "at": [0, 0]},
        {"id": "box", "kind": "container", "at": [10, 0], "storeys": 2, "glazed": True},
        {"id": "ac", "kind": "generator", "form": "ac", "at": [20, 0]},
        {"id": "lounge", "kind": "row", "from": [0, 10], "to": [10, 10], "n": 3, "piece": "furniture", "form": "sofa"},
        {"id": "bad", "kind": "furniture", "form": "hammock", "at": [30, 0]},
        {"id": "tall", "kind": "container", "at": [40, 0], "storeys": 4},
    ]}, step="units", plan={"items": {}})
    assert [a["id"] for a in added["add"]] == ["sofa1", "box", "ac", "lounge"]
    assert len(dropped) == 2 and all(d.startswith("the new ") for d in dropped)


def test_an_outline_and_afloat_are_fields_the_kit_takes():
    added, dropped = settle({"add": [
        {"id": "barge", "kind": "stage", "at": [0, 0], "w": 8, "d": 6, "afloat": True},
        {"id": "two", "kind": "existing", "outline": [[0, 0], [5, 5]], "h": 6},
    ]}, plan={"items": {}})
    assert [a["id"] for a in added["add"]] == ["barge"] and len(dropped) == 1


def test_water_stays_unless_the_ask_names_it():
    def go(proposal, words="Tidy the site"):
        return setplan.settle({"proposal": proposal, "words": "w"}, inp("change", SITE_WET, words=words))
    kept, dropped = go({"set": {"pond": {"zone": {"at": [70, -30], "w": 18, "d": 12}, "label": "Duck pond"}}})
    assert kept["set"] == {"pond": {"label": "Duck pond"}}
    assert dropped == ['"pond" is water as it is the ask does not name: the change to zone']
    kept, dropped = go({"remove": ["moat"]})
    assert kept["remove"] == [] and dropped == ['the removal of "moat": it is water as it is, and the ask does not name it']
    kept, dropped = go({"set": {"pond": {"zone": {"at": [70, -30], "w": 18, "d": 12}}}}, "Make the lake bigger")
    assert set(kept["set"]) == {"pond"} and dropped == []
    # a bridge across the moat is free to add
    kept, dropped = go({"add": [{"id": "gate_bridge1", "kind": "bridge", "at": [0, 20], "span": 10, "w": 3.6, "on_path_ok": True}]})
    assert [a["id"] for a in kept["add"]] == ["gate_bridge1"] and dropped == []


def test_the_kit_text_and_prompt_name_water_outlines_and_hospitality():
    text = setplan.kit_text()
    for kind in ("water", "furniture", "container"):
        assert f"\n- {kind} (" in text, kind
    assert "- sofa: Lounge sofa, 2 x 0.9 x 0.85 m, seats 3" in text
    assert "- pod: Meeting pod, 2.4 x 2.4 x 2.4 m" in text
    assert "- Container unit: container" in text and "- AC plant: generator" in text
    assert "outline list" in text and "afloat bool" in text
    prompt = setplan.system_prompt()
    for must in ("`outline`", "a `water` item", "`afloat`: true", "put a bridge across it", "Never price water",
                 "`form` \"ac\"", "sits its people on them"):
        assert must in prompt, must


# ── the drawing under the plan (features/set-underlay.clan; issues #550, #551) ──

SITE_PLAN = {"mPerPx": 0.5, "px": [1000, 800], "at": [10, -20], "yaw": 0, "calibrated": True}


def test_the_site_drawing_goes_with_where_it_lies_on_the_ground_and_other_plans_read_as_details_of_it():
    """#551: the Producer read a 1:250 detail plan as the whole site and ignored the site plan. The picture the person
    laid under the plan carries sitePlan: its ground corners reach the model, larger than the other pictures, and any
    other plan's `use` says it is a detail."""
    r = req(refs=[{"role": "style", "name": "Site plan", "asset": _asset(1), "sitePlan": dict(SITE_PLAN)},
                  {"role": "site_map", "name": "Village plan 1:250", "asset": _asset(2)},
                  {"role": "style", "name": "Stage render", "asset": _asset(3)}])
    sizes = []
    import cards
    real = cards.downscale

    def spy(data, px):
        sizes.append(px)
        return real(data, px)

    cards.downscale = spy
    try:
        body, images = setplan.payload(r, lambda url: _png())
    finally:
        cards.downscale = real
    site, detail, render = body["pictures"]
    assert site["role"] == "site_map" and site["use"] == setplan.SITE_PLAN_USE and "_px" not in site
    assert site["sitePlan"] == {
        "widthM": 500.0, "heightM": 400.0, "centre": [10.0, -20.0], "turnDeg": 0.0, "metresPerPixel": 0.5, "pixels": [1000, 800],
        "corners": {"topLeft": [-240.0, -220.0], "topRight": [260.0, -220.0], "bottomRight": [260.0, 180.0], "bottomLeft": [-240.0, 180.0]},
        "calibrated": True}
    assert detail["use"] == setplan.DETAIL_USE and "sitePlan" not in detail
    assert render["use"] == setplan.PICTURE_USE["style"]
    assert sizes == [setplan.SITE_PLAN_PX, setplan.DETAIL_PX, setplan.PICTURE_PX] and len(images) == 3
    # the plan the model reads never carries the drawing itself
    assert "underlay" not in body["set"]["site"]


def test_a_turned_site_drawing_gives_corners_turned_as_the_set_turns_an_item():
    # yaw 90: an item's front (south, +z) faces east; the picture's bottom edge (+z of its own frame) lies to the east
    got = setplan.site_plan_for({"mPerPx": 1, "px": [100, 40], "at": [0, 0], "yaw": 90})
    assert got["corners"] == {"topLeft": [-20.0, 50.0], "topRight": [-20.0, -50.0], "bottomRight": [20.0, -50.0], "bottomLeft": [20.0, 50.0]}
    assert got["calibrated"] is False and got["widthM"] == 100.0
    for bad in ({}, {"mPerPx": 0, "px": [1, 1], "at": [0, 0]}, {"mPerPx": 1, "px": [1], "at": [0, 0]}, {"mPerPx": "x", "px": [1, 1], "at": [0, 0]}):
        assert setplan.site_plan_for(bad) is None


def test_without_a_site_drawing_a_site_map_reads_as_before():
    r = req(refs=[{"role": "site_map", "name": "Plot plan", "asset": _asset(1)}])
    body, _ = setplan.payload(r, lambda url: _png())
    assert body["pictures"] == [{"picture": 1, "role": "site_map", "label": "Plot plan", "use": setplan.PICTURE_USE["site_map"]}]


def test_a_set_plan_job_with_a_site_drawing_is_valid_and_a_plan_with_an_underlay_is_too():
    h, tok = harness(setplan.SetPlanner(Port(ANSWER)))
    post(h, tok, set_request(refs=[{"role": "site_map", "name": "Site plan", "asset": _asset(1), "sitePlan": dict(SITE_PLAN)}]))
    bad = set_request(refs=[{"role": "site_map", "asset": _asset(1), "sitePlan": {"mPerPx": 0.5}}])
    post(h, tok, bad, expect=400)
    # a set saved with a drawing under its plan is still a plan the contract takes (the web leaves it out when it asks)
    plan = copy.deepcopy(FESTIVAL)
    plan["site"]["underlay"] = {"ref": "ref_01J0000000000000000000000A", "px": [1000, 800], "m_per_px": 0.5, "at": [0, 0],
                                "yaw": 0, "opacity": 0.6, "locked": True, "cal": {"a": [10, 10], "b": [160, 10], "m": 75}}
    post(h, tok, set_request(plan=plan))


def test_the_prompt_says_how_to_read_the_site_drawing():
    text = setplan.system_prompt()
    for words in ("`sitePlan`", "topLeft + u × (topRight − topLeft) + v × (bottomLeft − topLeft)", "`calibrated` true",
                  "envelope from it first", "never lay a detail plan out as the whole site", "stands once in the set",
                  "say the difference in the words"):
        assert words in text, words


# ── phases, the site, a scale and cameras (features/set-phases.clan) ─────────
SMALL = {"site": {"w": 100, "d": 80}, "items": {
    "road": {"kind": "path", "rank": "a1", "points": [[-40, 0], [40, 0]], "width": 6, "phase_in": "build"},
    "hall": {"kind": "tent", "rank": "a2", "at": [0, 20], "w": 20, "d": 10, "h": 5, "pinned": True},
}, "cameras": {"wide": {"rank": "a", "name": "Wide", "pos": [0, 10, 40], "look": [0, 1.5, 0], "fov": 40, "note": "The whole site"}}}


def test_the_set_is_read_with_its_phases_in_order_and_the_defaults_when_it_names_none():
    assert [p["id"] for p in setplan.phases_of(SMALL)] == ["build", "show", "dismantle"]
    own = {**SMALL, "phases": {"wk2": {"rank": "b", "name": "Week 2"}, "wk1": {"rank": "a", "name": "Week 1", "start": "2027-06-01"}}}
    assert setplan.phases_of(own) == [{"id": "wk1", "name": "Week 1", "start": "2027-06-01"}, {"id": "wk2", "name": "Week 2"}]
    body, _ = setplan.payload({"input": {"setPlan": inp("change", own, words="Phase it")}})
    assert [p["id"] for p in body["set"]["phases"]] == ["wk1", "wk2"]
    assert body["set"]["cameras"]["wide"]["note"] == "The whole site"
    assert "phase_in" in setplan.kit_text() and "phase_in" in setplan.system_prompt()


def test_an_item_s_phases_are_set_like_any_field_even_when_pinned_and_must_name_a_phase():
    out, dropped = settle({"set": {"hall": {"phase_in": "show", "phase_out": "dismantle"}, "road": {"phase_in": "week9"}}}, plan=SMALL)
    assert out["set"] == {"hall": {"phase_in": "show", "phase_out": "dismantle"}}
    assert len(dropped) == 1 and "week9" in dropped[0] and "build" in dropped[0]
    out, dropped = settle({"add": [{"id": "gate", "kind": "arch", "at": [0, -30], "span": 8, "h": 5, "phase_in": "nope"}]}, plan=SMALL)
    assert out["add"] == [{"id": "gate", "kind": "arch", "at": [0, -30], "span": 8, "h": 5}] and "nope" in dropped[0]


def test_a_new_list_of_phases_is_kept_whole_or_not_at_all():
    weeks = [{"id": "wk1", "name": "Week 1", "start": "2027-06-01", "end": "2027-06-07"}, {"id": "wk2", "name": "Week 2"}, {"id": "show", "name": "Show"}]
    out, dropped = settle({"phases": weeks, "set": {"road": {"phase_in": "wk1"}, "hall": {"phase_in": "wk2"}}}, plan=SMALL)
    assert out["phases"] == weeks and out["set"] == {"road": {"phase_in": "wk1"}, "hall": {"phase_in": "wk2"}} and not dropped
    assert setplan.changes_in(out) == 3 and not setplan.proposal_errors(out)
    # the road still names "build": the list is left out, and so is the move to a phase only it has
    out, dropped = settle({"phases": weeks, "set": {"hall": {"phase_in": "wk2"}}}, plan=SMALL)
    assert "phases" not in out and any("still names" in d for d in dropped)
    for bad in ([], [{"id": "a b", "name": "x"}], [{"id": "a", "name": "A"}, {"id": "a", "name": "B"}], [{"id": "a", "name": "A", "start": "June"}],
                [{"id": f"p{i}", "name": "P"} for i in range(13)]):
        out, dropped = settle({"phases": bad}, plan={"site": {"w": 10, "d": 10}, "items": {}})
        assert "phases" not in out and dropped, bad


def test_a_site_size_and_a_scale_are_kept_when_the_schema_takes_them():
    out, dropped = settle({"site": {"w": 500, "d": 400}, "scale": {"by": 1.5, "about": [0, 0]}}, plan=SMALL)
    assert out["site"] == {"w": 500, "d": 400} and out["scale"] == {"by": 1.5, "about": [0, 0]} and not dropped
    assert setplan.changes_in(out) == 2 and not setplan.proposal_errors(out)
    out, dropped = settle({"site": {"w": 0, "use": "stand"}, "scale": {"about": [0, 0]}}, plan=SMALL)
    assert "site" not in out and "scale" not in out and len(dropped) == 2
    out, dropped = settle({"site": {"w": 999999}, "scale": {"by": 0}}, plan=SMALL)
    assert "site" not in out and "scale" not in out and len(dropped) == 2


def test_cameras_are_added_changed_and_removed_and_never_look_under_the_ground():
    out, dropped = settle({"cameras": {
        "add": [{"id": "gate", "name": "Gate", "pos": [-40, 1.7, 10], "look": [0, -30, 0], "fov": 46, "aspect": "16:9", "note": "Arrival"},
                {"id": "wide", "pos": [0, 2, 0], "look": [1, 1, 1]}, {"id": "bad id", "pos": [0, 2, 0], "look": [1, 1, 1]},
                {"id": "nopos", "look": [1, 1, 1]}, {"id": "low", "pos": [0, 0, 0], "look": [5, 1, 5], "rank": "zz"}],
        "set": {"wide": {"fov": 30, "look": [0, -5, 0], "rank": "b"}, "nobody": {"fov": 30}},
        "remove": ["ghost"],
        "why": {"gate": "The arrival view", "nobody": "x"},
    }}, plan=SMALL)
    cams = out["cameras"]
    assert [c["id"] for c in cams["add"]] == ["gate", "low"]
    assert cams["add"][0]["look"] == [0, 0, 0] and cams["add"][1]["pos"] == [0, 0.3, 0] and "rank" not in cams["add"][1]
    assert cams["set"] == {"wide": {"fov": 30, "look": [0, 0, 0]}} and cams["why"] == {"gate": "The arrival view"} and "remove" not in cams
    assert len(dropped) == 6 and setplan.changes_in(out) == 3 and not setplan.proposal_errors(out)
    out, dropped = settle({"cameras": {"remove": ["wide"], "set": {"wide": {"fov": 30}}}}, plan=SMALL)
    assert out["cameras"] == {"remove": ["wide"]} and not dropped


def test_the_output_schema_and_the_prompt_say_the_new_parts():
    props = setplan.output_schema()["properties"]["proposal"]["properties"]
    assert {"site", "scale", "phases", "cameras"} <= set(props)
    text = setplan.system_prompt()
    for word in ("`phases`", "`phase_in`", "`site`: {w, d}", "`scale`: {by, about}", "`cameras`", "never under it", "move both together"):
        assert word in text, word
    assert "no proposal changes its size" not in text
