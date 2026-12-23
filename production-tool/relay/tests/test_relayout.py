"""A size re-laid from the master's layers on the relay (features/delayering.clan, phase 2c; owner Q3 2026-12-06): resize
method relayout is free (no provider, no spend, nothing counted) and deterministic; the stack is drawn as the size places
it, a person's box over the plan's, a layer the size does not place by the rule (contain; the background covers); the
size's own redrawn background in place of the background layer; a layer set as type or ticked off for every size is not
drawn; only pictures the agency holds are read. The redrawn background itself is a paid resize of the background layer
alone (source background), whose words keep it empty. The lettering check estimates a text layer's cap height."""

from __future__ import annotations

import io

from PIL import Image

import formats
import relayout
from conftest import Harness, base_config
from identity import tenant_id
from test_delayer_op import sha_of

STACK_ID = "lstack_01JF8Z6Q000000000000000MST"
L = "layer_01JF8Z6Q00000000000000M{}"
SIZE_W, SIZE_H = 4000, 1000


def _solid(w: int, h: int, rgba) -> bytes:
    out = io.BytesIO()
    Image.new("RGBA", (w, h), rgba).save(out, format="PNG")
    return out.getvalue()


def held(h: Harness, data: bytes, team: str = "blue") -> dict:
    sha = sha_of(data)
    h.blobs.put(f"out/{sha}", data, "image/png")
    h.store.hold(tenant_id(team), sha)
    return {"sha256": sha, "url": h.blobs.public_url(f"out/{sha}"), "mime": "image/png"}


def a_stack(h: Harness) -> tuple[dict, dict]:
    """A 100 x 100 master: a blue background, a red product at the right, green lettering at the left."""
    pics = {"BG": held(h, _solid(10, 10, (0, 0, 255, 255))), "PK": held(h, _solid(4, 4, (255, 0, 0, 255))),
            "HD": held(h, _solid(4, 2, (0, 255, 0, 255)))}
    stack = {"stack_id": STACK_ID, "w": 100, "h": 100, "layers": [
        {"id": L.format("0BG"), "rank": "a0", "kind": "background", "name": "Background", "box": {"x": 0, "y": 0, "w": 100, "h": 100}, "asset": pics["BG"]},
        {"id": L.format("0PK"), "rank": "a1", "kind": "product", "name": "Carton", "box": {"x": 60, "y": 40, "w": 30, "h": 30}, "asset": pics["PK"]},
        {"id": L.format("0HD"), "rank": "a2", "kind": "text", "name": "Headline", "box": {"x": 10, "y": 40, "w": 40, "h": 20},
         "words": "Morning", "asset": pics["HD"]},
    ]}
    return stack, pics


def relayout_input(stack: dict, placed: dict | None = None, layers=None) -> dict:
    rz = {"method": "relayout", "masterSize": {"w": 100, "h": 100}, "previewMaxPx": 400, "stack": stack,
          **({"placed": placed} if placed else {}), **({"layers": layers} if layers else {})}
    master = stack["layers"][0]["asset"]
    return {"image": master, "aspect": {"w": SIZE_W, "h": SIZE_H}, "delivery": {"width": SIZE_W, "height": SIZE_H}, "resize": rz}


def harness() -> Harness:
    cfg = base_config()
    cfg["routing"].update(resize=["runway"])
    h = Harness(cfg)
    h.limits("blue", allow={"claude": True, "makers": ["runway", "google", "ideogram"]})
    return h


def test_a_relaid_size_is_free_uncounted_and_lands_its_plate_and_picture():
    h = harness()
    token = h.as_person()
    before = h.relay.remaining(h.people[token]["pid"])
    stack, _ = a_stack(h)
    _, job = h.post_job(token, op="resize", expect=200, **relayout_input(stack))
    assert job["state"] == "completed", job.get("error")
    assert job["cost"]["reserved"] == 0 and job["resize"]["method"] == "relayout"
    assert job["resize"]["previewPx"] == {"width": 400, "height": 100} and job["resize"]["plate"]["sha256"]
    assert h.relay.remaining(h.people[token]["pid"]) == before
    assert h.store.counters("spend").get("usd", 0) == 0
    assert not h.providers["runway"].submits
    img = Image.open(io.BytesIO(h.blobs.get(f"out/{job['outputs'][0]['sha256']}"))).convert("RGB")
    # By the rule: the master fitted whole and centred (100 px wide in a 400 x 100 preview), its background covering.
    assert img.getpixel((5, 50)) == (0, 0, 255)          # the background covers the whole width
    assert img.getpixel((150 + 75, 55)) == (255, 0, 0)   # the product kept in its place in the fitted master
    assert img.getpixel((150 + 30, 50)) == (0, 255, 0)   # the lettering too


def test_the_same_size_twice_is_the_same_picture():
    h = harness()
    token = h.as_person()
    stack, _ = a_stack(h)
    _, a = h.post_job(token, op="resize", expect=200, **relayout_input(stack))
    _, b = h.post_job(token, op="resize", expect=200, **relayout_input(stack))
    assert a["outputs"][0]["sha256"] == b["outputs"][0]["sha256"] and a["resize"]["plate"]["sha256"] == b["resize"]["plate"]["sha256"]


def test_the_persons_box_wins_a_hidden_layer_goes_and_the_sizes_background_replaces_the_layer():
    h = harness()
    token = h.as_person()
    stack, _ = a_stack(h)
    bg = held(h, _solid(40, 10, (255, 255, 0, 255)))
    placed = {"stack_id": STACK_ID, "background": bg["sha256"], "layers": {
        L.format("0PK"): {"box": {"x": 3000, "y": 0, "w": 1000, "h": 1000}, "by": "person"},
        L.format("0HD"): {"hidden": True, "by": "plan"}}}
    _, job = h.post_job(token, op="resize", expect=200, **relayout_input(stack, placed))
    assert job["state"] == "completed", job.get("error")
    img = Image.open(io.BytesIO(h.blobs.get(f"out/{job['outputs'][0]['sha256']}"))).convert("RGB")
    assert img.getpixel((5, 50)) == (255, 255, 0)        # the size's own background
    assert img.getpixel((350, 50)) == (255, 0, 0)         # the product where the person put it (the right quarter)
    assert img.getpixel((150 + 30, 50)) == (255, 255, 0)  # the headline hidden on this size


def test_a_layer_set_as_type_or_ticked_off_is_not_drawn_and_the_type_layers_are():
    h = harness()
    token = h.as_person()
    stack, _ = a_stack(h)
    stack["layers"][2]["as_type"] = True
    stack["layers"][1]["visible"] = False
    line = [{"kind": "line", "box": {"x": 0.05, "y": 0.1, "w": 0.4, "h": 0.5}, "text": "Morning", "sizeFrac": 0.3, "colour": "#FFFFFF", "align": "left"}]
    _, job = h.post_job(token, op="resize", expect=200, **relayout_input(stack, layers=line))
    assert job["state"] == "completed", job.get("error")
    assert job["resize"]["layers"] == 1
    plate = Image.open(io.BytesIO(h.blobs.get(f"out/{job['resize']['plate']['sha256']}"))).convert("RGB")
    assert plate.getpixel((150 + 30, 50)) == (0, 0, 255) and plate.getpixel((150 + 75, 55)) == (0, 0, 255)
    assert job["outputs"][0]["sha256"] != job["resize"]["plate"]["sha256"]


def test_a_layer_the_agency_does_not_hold_is_refused_unbilled():
    h = harness()
    token = h.as_person()
    stack, _ = a_stack(h)
    other = held(h, _solid(4, 4, (9, 9, 9, 255)), team="red")
    stack["layers"][1]["asset"] = other
    _, job = h.post_job(token, op="resize", expect=200, **relayout_input(stack))
    assert job["state"] == "failed" and job["error"]["code"] == "invalid_input"
    assert "not one of this project's pictures" in job["error"]["message"]


def test_relayout_without_a_stack_is_refused_by_the_contract():
    h = harness()
    token = h.as_person()
    stack, _ = a_stack(h)
    inp = relayout_input(stack)
    del inp["resize"]["stack"]
    h.post_job(token, op="resize", expect=400, **inp)


def test_a_redrawn_background_keeps_it_empty_in_fixed_words():
    words = formats.regenerate_prompt("gemini_image3_pro", "very wide 4:1", background=True)
    assert "no objects, no people, no words, no shadows of objects that are not there" in words and "@master" in words
    assert "same people, objects" not in words


def test_the_lettering_check_estimates_cap_height_from_the_box_and_words():
    # One line of 7 letters in a 700 x 100 box: capped at a line's 72.
    assert relayout.lettering_cap(700, 100, "Morning") == 72
    # 64 letters in a 640 x 200 block: sqrt(640 * 200 / (1.12 * 64)) = 42.3, whatever the line breaks.
    assert round(relayout.lettering_cap(640, 200, "x" * 64), 1) == 42.3
    assert relayout.lettering_cap(100, 50) == 30  # no words: 0.6 of the box
    stack, _ = a_stack(Harness(base_config()))
    size = {"w": SIZE_W, "h": SIZE_H}
    # By the rule the master is 1000 px tall in a 4000 x 1000 size: the headline's box is 400 x 200; seven letters in it
    # read at a cap height of sqrt(400 * 200 / (1.12 * 7)) = 101 px.
    assert relayout.small_text(stack, None, size, 0.1) == []
    assert relayout.small_text(stack, None, size, 0.12) == [L.format("0HD")]
    hidden = {"stack_id": STACK_ID, "layers": {L.format("0HD"): {"hidden": True, "by": "person"}}}
    assert relayout.small_text(stack, hidden, size, 0.12) == []


def test_the_background_redraw_is_a_paid_resize_of_the_background_layer_in_the_background_words():
    h = harness()
    token = h.as_person()
    stack, pics = a_stack(h)
    inp = {"image": pics["BG"], "aspect": {"w": 4, "h": 1}, "delivery": {"width": SIZE_W, "height": SIZE_H},
           "resize": {"method": "regenerate", "source": "background", "masterSize": {"w": 100, "h": 100},
                      "scene": "The counter runs the full width. The headline in white letters."}}
    _, job = h.post_job(token, op="resize", expect=200, **inp)
    assert job["cost"]["reserved"] > 0
    (sent,) = h.providers["runway"].submits
    p = sent["prompt"]
    assert p.startswith(formats.regenerate_prompt(sent["model"], formats.shape_words(4, 1), background=True))
    assert "The counter runs the full width." in p and "headline" not in p
    assert [r["sha256"] for r in sent["refs"]] == [pics["BG"]["sha256"]]
