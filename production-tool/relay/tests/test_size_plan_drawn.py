"""The plan's choices are what is drawn (UAT 2026-12-07, features/delayering.clan): a 728x90 planned on "a plain cream
background" showed the master's kitchen, because cover was the only free background; a 96-sheet planned without its
small print had the set's legal laid in large type, because the plan had no way to leave it off. A plain background is
now a relayout background of its own (one colour, free; the master's background layer hidden on the size, the size
drawn on the colour), and legalOff leaves the set's legal off a size. Settled here without a model; drawn on the relay."""

from __future__ import annotations

import io

from PIL import Image

import relayout
import sizeplan
from test_relayout import L, STACK_ID, a_stack, harness, relayout_input
from test_size_plan import a_size
from test_size_plan_layers import STACK

MODELS = {"regenerate": ["gemini_image3_pro"], "extend": ["ideogram_v3_edit"]}
LEADER = dict(w=728, hh=90, channel="display", methods=("relayout", "regenerate"), rule="relayout")


def _relayout_answer(background: dict) -> dict:
    return {"sizes": [{"sizeId": a_size(1)["sizeId"], "method": "relayout", "words": "Re-laid on a plain cream background.",
                       "relayout": {"layers": [{"layer": L.format("0PK"), "x": 0.02, "y": 0.05, "w": 0.1, "h": 0.9}],
                                    "background": background}}]}


def test_a_plain_background_is_kept_with_its_colour_and_hides_the_masters_background():
    plan = sizeplan.settle([a_size(1, **LEADER)], _relayout_answer({"method": "plain", "colour": "#f1e6d2"}), MODELS, stack=STACK)[0]
    r = plan["relayout"]
    assert r["background"] == {"method": "plain", "colour": "#F1E6D2"}  # free: no scene, no model
    assert r["layers"][L.format("0BG")] == {"hidden": True}
    assert "model" not in plan
    # The plan as the relay checks it before it lands (relay-api Job.sizePlan).
    errors = harness().relay.contracts.errors("relay-api.schema.json#/$defs/Job/properties/sizePlan", {"by": "claude", "sizes": [plan]})
    assert not errors, errors


def test_a_plain_background_without_a_colour_is_the_rules_cover():
    for bg in ({"method": "plain"}, {"method": "plain", "colour": "cream"}, {"method": "plain", "colour": "#12345"}):
        r = sizeplan.settle([a_size(1, **LEADER)], _relayout_answer(bg), MODELS, stack=STACK)[0]["relayout"]
        assert r["background"] == {"method": "cover"} and L.format("0BG") not in r["layers"]


def test_the_schema_offers_plain_and_legal_off():
    item = sizeplan.output_schema()["properties"]["sizes"]["items"]["properties"]
    assert "plain" in item["relayout"]["properties"]["background"]["properties"]["method"]["enum"]
    assert item["legalOff"] == {"type": "boolean"}


def test_legal_off_is_kept_only_when_the_set_has_legal_to_leave_off():
    answer = {"sizes": [{"sizeId": a_size(1)["sizeId"], "method": "regenerate", "model": "gemini_image3_pro",
                         "words": "Small print left off: unreadable at distance.", "legalOff": True}]}
    size = a_size(1, w=4000, hh=1000, channel="ooh", methods=("regenerate",), rule="regenerate")
    with_legal = sizeplan.settle([size], answer, MODELS, copy={"line": "Oat milk", "legal": "Shake well."})[0]
    assert with_legal["legalOff"] is True
    read = sizeplan.settle([size], {**answer, "masterCopy": {"designed": True, "line": "Oat milk", "legal": "Shake."}}, MODELS)[0]
    assert read["legalOff"] is True  # the legal read off the poster, which the web makes the set's
    assert "legalOff" not in sizeplan.settle([size], answer, MODELS, copy={"line": "Oat milk"})[0]


def test_a_relaid_size_with_a_fill_is_drawn_on_its_colour_free():
    h = harness()
    token = h.as_person()
    stack, _ = a_stack(h)
    placed = {"stack_id": STACK_ID, "fill": "#F1E6D2", "layers": {L.format("0BG"): {"hidden": True, "by": "plan"}}}
    _, job = h.post_job(token, op="resize", expect=200, **relayout_input(stack, placed))
    assert job["state"] == "completed", job.get("error")
    assert job["cost"]["reserved"] == 0
    img = Image.open(io.BytesIO(h.blobs.get(f"out/{job['outputs'][0]['sha256']}"))).convert("RGB")
    assert img.getpixel((5, 50)) == (241, 230, 210)  # the plain colour, not the master's blue background


def test_paper_reads_a_fill_and_falls_back_to_white():
    assert relayout.paper("#F1E6D2") == (241, 230, 210, 255)
    assert relayout.paper(None) == relayout.PAPER and relayout.paper("#zzzzzz") == relayout.PAPER
