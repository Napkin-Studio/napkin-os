"""Frame-cut layers keep their edges (owner 2026-12-07; size_plan.v6): a 160x600 re-laid from a 1365x768 scene showed a
man the master's frame cut at the head and the feet floating mid-banner. A pictorial layer whose box touches an edge of
the master (within 0.5% of that dimension) was cut there; on every relaid size the relay keeps it on the same edges:
moved there when cut on one side of an axis, scaled to span the size (its shape kept, the frame cropping the rest) when
cut on both. Claude is told which edges in layers[].cut. Lettering and logos are not held to it. A fake port only."""

from __future__ import annotations

import sizeplan
from test_size_plan import FakePort, a_size

L = "layer_01JF8Z6Q00000000000000S0{}"
SCENE = {"stack_id": "lstack_01JF8Z6Q000000000000000SCN", "w": 1365, "h": 768, "layers": [
    {"id": L.format("0BG"), "rank": "a0", "kind": "background", "name": "Background", "box": {"x": 0, "y": 0, "w": 1365, "h": 768}},
    # cut at the top and the bottom (3 px off the top is inside the tolerance: 0.5% of 768 is 3.84 px)
    {"id": L.format("0MN"), "rank": "a1", "kind": "person", "name": "Man", "box": {"x": 40, "y": 3, "w": 380, "h": 765}},
    {"id": L.format("0AR"), "rank": "a2", "kind": "graphic", "name": "Arrow sign", "box": {"x": 560, "y": 300, "w": 260, "h": 120}},
    # cut at the right and the bottom
    {"id": L.format("0DR"), "rank": "a3", "kind": "object", "name": "Door", "box": {"x": 930, "y": 120, "w": 435, "h": 648}},
    # lettering whose box reaches the bottom: padding, never held to an edge
    {"id": L.format("0SM"), "rank": "a4", "kind": "text", "name": "Small print", "box": {"x": 40, "y": 740, "w": 600, "h": 28},
     "words": "Terms apply."},
]}
SKY = a_size(1, w=160, hh=600, channel="display", methods=("relayout", "regenerate"), rule="relayout")
BOARD = a_size(2, w=728, hh=90, channel="display", methods=("relayout",), rule="relayout")
MODELS = {"regenerate": ["gemini_image3_pro"]}


def box_of(plan: dict, key: str) -> dict:
    return plan["layers"][L.format(key)]["box"]


def test_the_edges_a_layer_is_cut_on():
    by = {x["id"]: x for x in SCENE["layers"]}
    assert sizeplan.cut_edges(by[L.format("0MN")], SCENE) == ["top", "bottom"]
    assert sizeplan.cut_edges(by[L.format("0DR")], SCENE) == ["bottom", "right"]
    assert sizeplan.cut_edges(by[L.format("0AR")], SCENE) == []
    assert sizeplan.cut_edges(by[L.format("0SM")], SCENE) == []      # lettering: padding, not a cut
    assert sizeplan.cut_edges(by[L.format("0BG")], SCENE) == []      # the background covers the size anyway
    # Just outside the tolerance (0.5% of 768 is 3.84 px): not cut.
    assert sizeplan.cut_edges({"kind": "person", "box": {"x": 40, "y": 4, "w": 380, "h": 700}}, SCENE) == []
    # Past the edge counts as cut.
    assert sizeplan.cut_edges({"kind": "product", "box": {"x": -12, "y": 100, "w": 300, "h": 300}}, SCENE) == ["left"]


def test_one_edge_moves_the_box_onto_that_edge_and_keeps_the_other_axis():
    box = {"x": 50, "y": 100, "w": 40, "h": 60}
    assert sizeplan.keep_cut_edges(box, ["bottom"], 160, 600) == {"x": 50, "y": 540, "w": 40, "h": 60}
    assert sizeplan.keep_cut_edges(box, ["top"], 160, 600) == {"x": 50, "y": 0, "w": 40, "h": 60}
    assert sizeplan.keep_cut_edges(box, ["bottom", "right"], 160, 600) == {"x": 120, "y": 540, "w": 40, "h": 60}
    assert sizeplan.keep_cut_edges(box, [], 160, 600) is box


def test_two_opposite_edges_scale_the_box_to_span_the_size_keeping_its_shape():
    # cut top and bottom: 60 tall on a 600 tall size, scaled x10 round its middle (70 across), the frame crops the sides
    out = sizeplan.keep_cut_edges({"x": 50, "y": 100, "w": 40, "h": 60}, ["top", "bottom"], 160, 600)
    assert out == {"x": -130.0, "y": 0, "w": 400.0, "h": 600.0}
    assert out["x"] + out["w"] / 2 == 70  # its middle across kept
    # already taller than the size: not shrunk, moved to cover both edges
    tall = sizeplan.keep_cut_edges({"x": 0, "y": 50, "w": 50, "h": 700}, ["top", "bottom"], 160, 600)
    assert tall == {"x": 0, "y": 0, "w": 50, "h": 700}
    # cut on all four sides: covers the size, its shape kept
    cover = sizeplan.keep_cut_edges({"x": 10, "y": 10, "w": 100, "h": 50}, ["top", "bottom", "left", "right"], 160, 600)
    assert cover["h"] == 600 and cover["w"] == 1200 and cover["x"] <= 0 and cover["x"] + cover["w"] >= 160 and cover["y"] == 0


def test_claudes_relayout_is_held_to_the_cut_edges_and_said():
    """The skyscraper as the owner saw it: the man placed mid-banner, the door in a box of its own."""
    answer = {"layers": [{"layer": L.format("0MN"), "x": 0.1, "y": 0.35, "w": 0.8, "h": 0.3},
                         {"layer": L.format("0AR"), "x": 0.1, "y": 0.1, "w": 0.8, "h": 0.15},
                         {"layer": L.format("0DR"), "x": 0.1, "y": 0.7, "w": 0.8, "h": 0.25}],
              "hide": [L.format("0SM")], "background": {"method": "regenerate", "scene": "A tall summer sky."}}
    plan, said = sizeplan.settle_relayout(SKY, answer, SCENE, MODELS, "Re-laid tall.")
    man, door, arrow = box_of(plan, "0MN"), box_of(plan, "0DR"), box_of(plan, "0AR")
    # the man spans the size top to bottom, his shape (380:765) kept, his middle across where Claude put it (80)
    assert man["y"] == 0 and man["h"] == 600 and abs(man["w"] / man["h"] - 380 / 765) < 0.001
    assert abs(man["x"] + man["w"] / 2 - 80) < 0.01
    # the door on the right and bottom edges, at the size Claude gave it
    assert abs(door["x"] + door["w"] - 160) < 0.01 and abs(door["y"] + door["h"] - 600) < 0.01
    # the arrow, cut nowhere, where Claude put it
    assert arrow["y"] > 0 and arrow["x"] > 0
    assert said == ["The layers cut by the master's frame stay on the edges it cut them on."]
    one, said_one = sizeplan.settle_relayout(SKY, {**answer, "layers": answer["layers"][:2]}, SCENE, MODELS, "")
    assert said_one == ["The man is cut by the master's frame, so it stays on the top and bottom edges of this size."]
    # the door, left to the rule, is still kept on its edges
    rule_door = box_of(one, "0DR")
    assert abs(rule_door["x"] + rule_door["w"] - 160) < 0.01 and abs(rule_door["y"] + rule_door["h"] - 600) < 0.01


def test_a_box_already_on_its_edges_is_not_said():
    answer = {"layers": [{"layer": L.format("0DR"), "x": 0.915, "y": 0.0, "w": 0.085, "h": 1.0}], "hide": [L.format("0SM")],
              "background": {"method": "cover"}}
    plan, said = sizeplan.settle_relayout(BOARD, answer, SCENE, {}, "")
    door = box_of(plan, "0DR")
    assert abs(door["x"] + door["w"] - 728) < 0.01 and door["y"] == 0 and said == []


def test_the_rules_plan_keeps_cut_layers_on_their_edges():
    plan = sizeplan.rules_plan(BOARD, {}, stack=SCENE)
    assert plan["method"] == "relayout"
    laid = plan["relayout"]["layers"]
    assert set(laid) == {L.format("0MN"), L.format("0DR")}  # the arrow and the small print go by the rule, unplaced
    man, door = box_of(plan["relayout"], "0MN"), box_of(plan["relayout"], "0DR")
    assert man["y"] == 0 and man["h"] == 90
    assert abs(door["x"] + door["w"] - 728) < 0.01 and abs(door["y"] + door["h"] - 90) < 0.01
    # a hidden or off layer is never placed
    off = {**SCENE, "layers": [dict(x, visible=False) if x["id"] == L.format("0MN") else x for x in SCENE["layers"]]}
    assert L.format("0MN") not in sizeplan.rules_plan(BOARD, {}, stack=off)["relayout"]["layers"]


def test_claude_is_told_the_cut_edges_and_the_v6_rules():
    read = {x["layer"]: x for x in sizeplan.layers_payload(SCENE)}
    assert read[L.format("0MN")]["cut"] == ["top", "bottom"] and read[L.format("0DR")]["cut"] == ["bottom", "right"]
    assert "cut" not in read[L.format("0AR")] and "cut" not in read[L.format("0SM")] and "cut" not in read[L.format("0BG")]
    assert sizeplan.PROMPT_VERSION == "size_plan.v6"
    system = sizeplan.SizePlanner(FakePort({})).system
    for rule in ("Layers cut by the frame stay on their cut edges", "never leave an arrow pointing out of the picture",
                 "pick one hero", "is redrawn with regenerate from the master, never re-laid", "must stand on it",
                 "cut: the edges of the master's frame that cut the layer"):
        assert rule in system, rule
    assert not system.startswith("<!--")


def test_a_box_past_the_size_is_one_the_contract_takes():
    """A box kept on a cut edge may run past the size: layerBox (Size.placed, relayoutPlan) is signed."""
    import json
    from pathlib import Path
    schema = json.loads((Path(__file__).resolve().parents[2] / "contracts" / "layer-stack.schema.json").read_text())
    box = schema["$defs"]["layerBox"]["properties"]
    assert box["x"]["minimum"] < -1000 and box["y"]["minimum"] < -1000 and box["w"]["maximum"] >= 100000
