"""ideation-board: the gates in board mode (engine/territory/gates.py; docs/contracts/ideation.md §2-3): campaigns and greenlight, the board's
stages, an approval that a card typed later does not void, and develop once the campaigns approval holds. The fixtures are Ideation's."""
from __future__ import annotations

import copy
import json

from territory import contract, gates

STATES = contract.IDEATION_STATES_DIR


def state(name):
    return json.loads(((contract.IDEATION_EXAMPLE_DIR / "data.json") if name == "data" else (STATES / f"{name}.json")).read_text())


def test_board_gates_and_stages():
    d = state("themed")
    assert gates.gates_of(d) == ("campaigns", "greenlight") and gates.gates_of({"crew": []}) == gates.GATES
    assert [s for s, _ in gates.stages_of(d)][0] == "board"
    out = gates.open_gate(d, "campaigns")
    assert out["run"]["stage"] == "board" and out["run"]["gate"]["id"] == "campaigns" and out["run"]["gate"]["n"] == 1
    assert contract.problems(out) == []


def test_campaigns_needs_a_theme_with_cards_and_a_named_person():
    d = state("ideas")
    assert gates.blockers(d, "campaigns")[0]["kind"] == "nothing_picked"
    assert gates.next_step(d)["do"] == "hold"
    t = gates.open_gate(state("themed"), "campaigns")
    _, ref = gates.approve(t, "campaigns", "")
    assert ref
    ok, ref = gates.approve(t, "campaigns", "Aoife")
    assert ref == [] and gates.approval_state(ok, "campaigns")["valid"]


def test_a_card_typed_after_the_approval_does_not_void_it():
    t, _ = gates.approve(gates.open_gate(state("themed"), "campaigns"), "campaigns", "Aoife")
    t2 = copy.deepcopy(t)
    t2["board"]["ideas"]["id_00000099"] = {"text": "A new card.", "kind": "idea", "by": "person", "state": "live", "at": "2026-12-04T10:00:00Z"}
    assert gates.approval_state(t2, "campaigns")["valid"]


def test_develop_runs_after_the_build_and_then_greenlight_opens():
    b = state("built")
    b["run"]["approvals"]["campaigns"]["inputs"] = gates.inputs_hash(b, "campaigns")
    assert gates.next_step(b) == {"do": "run", "stage": "develop", "gate": None, "words": "Developing the campaigns."}
    done = state("data")
    done["run"] = {"state": "building", "stage": "develop", "approvals": {"campaigns": b["run"]["approvals"]["campaigns"]}, "decisions": []}
    done.update(greenlit=[], sends=[], asks=[])
    n = gates.next_step(done)
    assert n["do"] == "open_gate" and n["gate"] == "greenlight"
    out = gates.drive(done, {})
    assert out["run"]["gate"]["id"] == "greenlight" and out["run"]["stage"] == "greenlight"


def test_without_the_campaigns_approval_develop_does_not_run():
    b = state("built")
    b["run"]["approvals"] = {}
    n = gates.next_step(b)
    assert n["do"] == "open_gate" and n["gate"] == "campaigns"
