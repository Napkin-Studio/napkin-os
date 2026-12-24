"""The size planner with a layered master (features/delayering.clan, phase 2c; owner Q3 2026-12-06: Claude decides per
size): size_plan.v5 gets the master's stack (names, kinds, boxes, which are lettering, their words; never pixels) and
may plan relayout for a size that lists it, or a redraw, saying why. The relay settles a relayout: each layer one of the
stack's and never the background, fitted at its own shape, in the size's delivery pixels; the background's method one
the agency can run; the lettering too small there flagged (Claude's and the rule's) and said in the words. With Claude
off or failing, the rules re-lay every size that lists relayout. Without a stack, today's behaviour. A fake port only."""

from __future__ import annotations

import sizeplan
from test_size_plan import FakePort, a_size, paid_harness, stored
from test_relayout import STACK_ID

L = "layer_01JF8Z6Q00000000000000M{}"
STACK = {"stack_id": STACK_ID, "w": 1080, "h": 1350, "layers": [
    {"id": L.format("0BG"), "rank": "a0", "kind": "background", "name": "Background", "box": {"x": 0, "y": 0, "w": 1080, "h": 1350}},
    {"id": L.format("0PK"), "rank": "a1", "kind": "product", "name": "Carton", "box": {"x": 680, "y": 660, "w": 400, "h": 616}},
    {"id": L.format("0HD"), "rank": "a2", "kind": "text", "name": "Headline", "box": {"x": 64, "y": 792, "w": 629, "h": 329},
     "words": "Oat milk that tastes like morning"},
    {"id": L.format("0SM"), "rank": "a3", "kind": "text", "name": "Small print", "box": {"x": 64, "y": 1270, "w": 620, "h": 79},
     "words": "Kestrel Oat Drink. Shake well. Keep refrigerated after opening and use within 5 days."},
]}
BILLBOARD = dict(w=4000, hh=1000, channel="ooh", methods=("relayout", "regenerate"), rule="relayout", readAt="50m")
STORY = dict(w=1440, hh=2560, methods=("relayout", "regenerate"), rule="relayout")


def layered_input(h, sizes, stack=STACK):
    return {"image": stored(h), "aspect": {"w": 1080, "h": 1350}, "delivery": {"width": 1080, "height": 1350},
            "resize": {"step": "plan", "masterSize": {"w": 1080, "h": 1350}, "sizes": sizes, "stack": stack}}


def claude_answer():
    return {"sizes": [
        {"sizeId": a_size(1)["sizeId"], "method": "relayout", "model": "gemini_image3.1_flash",
         "words": "Re-laid from the layers: the 4:1 keeps the carton and the headline exactly.",
         "relayout": {"layers": [
             {"layer": L.format("0PK"), "x": 0.6, "y": 0.05, "w": 0.3, "h": 0.9},        # a tall box: the carton fitted in it
             {"layer": L.format("0HD"), "x": 0.05, "y": 0.2, "w": 0.4, "h": 0.6},
             {"layer": L.format("0BG"), "x": 0, "y": 0, "w": 1, "h": 1},                  # never a box for the background
             {"layer": "layer_01JF8Z6Q00000000000000NOPE", "x": 0, "y": 0, "w": 1, "h": 1},  # not the stack's
             {"layer": L.format("0SM"), "x": 0.05, "y": 0.85, "w": 0.2, "h": 0.05}],
             "background": {"method": "regenerate", "scene": "The counter runs the full width. Big letters on the wall."}}},
        {"sizeId": a_size(2)["sizeId"], "method": "regenerate", "model": "gemini_image3_pro", "scene": "The carton in tall light.",
         "words": "Redrawn: at 9:16 the master's wide counter would leave the story mostly empty."},
    ]}


def test_claude_reads_the_layers_and_picks_per_size_and_the_relay_settles_the_relayout():
    h = paid_harness()
    port = FakePort(claude_answer())
    h.relay.planner = sizeplan.SizePlanner(port)
    token = h.as_person()
    sizes = [a_size(1, **BILLBOARD), a_size(2, **STORY)]
    _, job = h.post_job(token, op="resize", expect=200, **layered_input(h, sizes))
    assert job["state"] == "completed", job.get("error")
    call = port.calls[0]
    assert "Re-lay or redraw" in call["system"] and job["director"]["promptVersion"] == "size_plan.v6"
    sent = call["payload"]["layers"]
    assert [x["layer"] for x in sent] == [x["id"] for x in STACK["layers"]] and all("asset" not in x for x in sent)
    head = sent[2]
    assert head["kind"] == "text" and head["words"].startswith("Oat milk") and 0 < head["cap"] < 0.1
    assert head["box"] == {"x": 0.059, "y": 0.587, "w": 0.582, "h": 0.244}
    # A relayout size is offered the background's redraw and extend models too.
    assert set(call["payload"]["sizes"][0]["models"]) == {"regenerate", "extend"}
    plan = {p["sizeId"]: p for p in job["sizePlan"]["sizes"]}
    bill = plan[a_size(1)["sizeId"]]
    assert bill["method"] == "relayout" and bill["model"] == "gemini_image3.1_flash"
    r = bill["relayout"]
    assert set(r["layers"]) == {L.format("0PK"), L.format("0HD"), L.format("0SM")}  # no background, nothing not the stack's
    pk = r["layers"][L.format("0PK")]["box"]
    # The carton keeps its own shape (400:616), as tall as the box (900 px of the 1000); the master's frame cuts it on the
    # right (its box reaches 1080 of 1080), so it is moved onto the size's right edge (size_plan.v6) and the words say so.
    assert pk["h"] == 900 and abs(pk["w"] / pk["h"] - 400 / 616) < 0.001 and abs(pk["x"] + pk["w"] - 4000) < 0.01
    assert "The carton is cut by the master's frame, so it stays on the right edge of this size." in bill["words"]
    assert r["background"] == {"method": "regenerate", "scene": "The counter runs the full width."}
    # The small print, placed tiny on a 50 m billboard, is flagged by the rule though Claude did not, and said so.
    assert r["small"] == [L.format("0SM")] and "too small to read on this size" in bill["words"]
    story = plan[a_size(2)["sizeId"]]
    assert story["method"] == "regenerate" and "relayout" not in story and story["words"].startswith("Redrawn")


def test_claudes_own_flag_is_kept_and_not_said_twice():
    answer = claude_answer()
    s0 = answer["sizes"][0]
    s0["words"] += " The headline is too small on the 96-sheet; set it as type or hide it."
    s0["relayout"]["small"] = [L.format("0HD"), L.format("0PK"), L.format("0SM")]  # a product is never lettering
    plan, said = sizeplan.settle_relayout(a_size(1, **BILLBOARD), s0["relayout"], STACK,
                                          {"regenerate": ["gemini_image3_pro"]}, s0["words"])
    # the small print is not said twice; the only sentence is the carton kept on the edge the frame cut (size_plan.v6)
    assert plan["small"] == [L.format("0HD"), L.format("0SM")] and not any("too small" in x for x in said)


def test_a_background_the_agency_cannot_run_falls_back_and_hidden_layers_are_never_flagged():
    size = a_size(1, **BILLBOARD)
    ans = {"layers": [{"layer": L.format("0SM"), "hidden": True}], "background": {"method": "extend", "scene": "Wide counter."}}
    plan, _ = sizeplan.settle_relayout(size, ans, STACK, {"regenerate": ["gemini_image3_pro"]}, "")
    assert plan["background"]["method"] == "regenerate"  # no extend model: the redraw
    plan, _ = sizeplan.settle_relayout(size, ans, STACK, {}, "")
    assert plan["background"] == {"method": "cover"} and plan["layers"][L.format("0SM")] == {"hidden": True}
    assert set(plan["layers"]) == {L.format("0SM"), L.format("0PK")}  # the carton, cut on the right, kept on that edge
    assert L.format("0SM") not in plan.get("small", [])


def test_the_compact_answer_hides_layers_by_id_and_the_planner_reads_each_layers_aspect():
    """UAT 2026-12-07, round 2 (a 96-sheet's plan ran past the Lambda): the layers a size takes off come as one list of ids
    (relayout.hide), never the background or a layer not the stack's; each layer the planner reads carries its aspect, so
    a box needs no arithmetic; the answer's budget is the compact one."""
    size = a_size(1, **BILLBOARD)
    ans = {"layers": [{"layer": L.format("0PK"), "x": 0.05, "y": 0.05, "w": 0.2, "h": 0.9}],
           "hide": [L.format("0SM"), L.format("0HD"), L.format("0BG"), "layer_nope", 7], "background": {"method": "cover"}}
    plan, _ = sizeplan.settle_relayout(size, ans, STACK, {}, "")
    assert plan["layers"][L.format("0SM")] == {"hidden": True} and plan["layers"][L.format("0HD")] == {"hidden": True}
    assert L.format("0BG") not in plan["layers"] and "layer_nope" not in plan["layers"]
    assert plan["layers"][L.format("0PK")]["box"]["h"] > 0
    schema = sizeplan.output_schema()["properties"]["sizes"]["items"]["properties"]["relayout"]["properties"]
    assert schema["hide"]["items"]["type"] == "string"
    read = {x["layer"]: x for x in sizeplan.layers_payload(STACK)}
    assert read[L.format("0PK")]["aspect"] == round(400 / 616, 2) and "aspect" not in read[L.format("0BG")]
    assert sizeplan.PLAN_MAX_TOKENS <= 4000 and sizeplan.MASTER_PX == 640
    system = sizeplan.SizePlanner(FakePort({})).system
    assert "hide: the ids of the layers taken off this size" in system and "Give no rationale." in system


def test_with_claude_off_the_rules_re_lay_every_layered_size():
    h = paid_harness()
    token = h.as_person()
    sizes = [a_size(1, **BILLBOARD), a_size(2, **STORY), a_size(3, methods=("crop", "extend", "regenerate"), rule="extend")]
    _, job = h.post_job(token, op="resize", expect=200, **layered_input(h, sizes))
    assert job["sizePlan"]["by"] == "rules"
    plan = {p["sizeId"]: p for p in job["sizePlan"]["sizes"]}
    for i in (1, 2):
        p = plan[a_size(i)["sizeId"]]
        # The rule's contain-fit, but the carton the master's frame cuts on the right is kept on the size's right edge.
        assert p["method"] == "relayout" and set(p["relayout"]["layers"]) == {L.format("0PK")}
        box = p["relayout"]["layers"][L.format("0PK")]["box"]
        assert abs(box["x"] + box["w"] - a_size(i, **(BILLBOARD if i == 1 else STORY))["delivery"]["width"]) < 0.01
        assert p["relayout"]["background"] == {"method": "cover"}
        assert "model" not in p and p["words"].startswith("Re-laid from the master's layers")
    # The rule's contain-fit leaves the small print unreadable on the billboard and the story: flagged, said.
    assert plan[a_size(1)["sizeId"]]["relayout"]["small"] == [L.format("0SM")]
    assert "too small" in plan[a_size(1)["sizeId"]]["words"]
    assert plan[a_size(3)["sizeId"]]["method"] == "extend"  # a size that does not list relayout: today's
    assert not h.providers["runway"].submits


class Failing:
    model = vision_model = "claude-test"

    def call(self, *a, **kw):
        raise TimeoutError("slow")


def test_a_failed_call_gives_the_rules_relayout():
    h = paid_harness()
    h.relay.planner = sizeplan.SizePlanner(Failing())
    token = h.as_person()
    _, job = h.post_job(token, op="resize", expect=200, **layered_input(h, [a_size(1, **BILLBOARD)]))
    (p,) = job["sizePlan"]["sizes"]
    assert job["sizePlan"]["by"] == "rules" and p["method"] == "relayout" and p["relayout"]["background"]["method"] == "cover"


def test_without_a_stack_relayout_is_never_planned():
    h = paid_harness()
    port = FakePort(claude_answer())
    h.relay.planner = sizeplan.SizePlanner(port)
    token = h.as_person()
    inp = layered_input(h, [a_size(1, **BILLBOARD)])
    del inp["resize"]["stack"]
    _, job = h.post_job(token, op="resize", expect=200, **inp)
    (p,) = job["sizePlan"]["sizes"]
    assert p["method"] == "regenerate" and "relayout" not in p and "layers" not in port.calls[0]["payload"]


def test_v4_and_v5_stay_bundled_for_a_rollback():
    planner = sizeplan.SizePlanner(FakePort(), prompt_version="size_plan.v4")
    assert planner.prompt_version == "size_plan.v4" and "Re-lay or redraw" not in planner.system
    v5 = sizeplan.SizePlanner(FakePort(), prompt_version="size_plan.v5")
    assert "Re-lay or redraw" in v5.system and "Layers cut by the frame" not in v5.system
    assert sizeplan.PROMPT_VERSION == "size_plan.v6"
