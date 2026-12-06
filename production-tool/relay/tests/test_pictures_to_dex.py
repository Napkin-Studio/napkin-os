"""Dex sees what the job is about (features/claude-layer.clan, items 8-10): on a region_edit the picture with the area to
change tinted (one picture), on a clip its first frame (and the frame it lands on; a take up to four of its frames at
384 px), on a frame @anchor and @previous (once when they are the same picture). Our own store only, never with Claude
off; a region_edit whose picture cannot be seen goes as written, said so. A Fill's named refs are priced. No model or
provider is called."""

from __future__ import annotations

import base64
import io
import json

from PIL import Image

from conftest import Harness, asset, base_config, job_request, ref
from director import Director, new_id
from director.claude import PER_CLICK, ClaudeDirector
from director.model import ModelPort, Reply
from service import Relay
from test_director import PROMPTS

IMAGE, MASK = asset(60), asset(61)
REGION = {"x": 0.25, "y": 0.25, "w": 0.5, "h": 0.5}


def png(size=(640, 360), colour=(128, 128, 128)) -> bytes:
    out = io.BytesIO()
    Image.new("RGB", size, colour).save(out, "PNG")
    return out.getvalue()


def mask_png(size=(640, 360)) -> bytes:
    m = Image.new("L", size, 0)
    m.paste(255, (160, 90, 480, 270))
    out = io.BytesIO()
    m.save(out, "PNG")
    return out.getvalue()


class Wire:
    api = "bedrock"

    def __init__(self, *replies):
        self.replies, self.calls = list(replies), []

    def send(self, **kw):
        self.calls.append(kw)
        return Reply(json.dumps(self.replies.pop(0)), "ok", (5000, 300))


def harness() -> Harness:
    h = Harness(base_config())
    h.blobs.objects[f"in/{IMAGE['sha256']}"] = (png(), "image/png")
    h.blobs.objects[f"in/{MASK['sha256']}"] = (mask_png(), "image/png")
    return h


def dex(h: Harness, *replies) -> Wire:
    wire = Wire(*replies)
    h.relay.director = ClaudeDirector(Director(ModelPort(wire, PER_CLICK, timeout=5), PROMPTS, {}))
    return wire


FILL = {"op": "region_edit", "providerJob": {
    "provider": "runway", "model": "ideogram_4_5", "prompt": "A red wool scarf, loosely knotted.",
    "refs": [{"sha256": IMAGE["sha256"], "name": "current", "role": "current"}], "mask": MASK["sha256"],
    "region": REGION, "outputs": 1}, "question": None, "rationale": "A masked inpaint.", "confidence": 0.8}


def post(h: Harness, tok: str, inp: dict) -> dict:
    return h.call("POST", "/jobs", job_request("region_edit", new_id("job"), **inp), tok, expect=200)[1]


def decoded(image: dict) -> Image.Image:
    return Image.open(io.BytesIO(base64.b64decode(image["data"]))).convert("RGB")


def test_a_fill_shows_dex_one_picture_with_the_area_tinted():
    h = harness()
    wire = dex(h, FILL)
    tok = h.as_person()
    job = post(h, tok, {"text": "a red scarf", "image": IMAGE, "mask": MASK, "region": REGION, "aspect": {"w": 640, "h": 360}})
    assert job["state"] == "submitted", job
    (images,) = [t["images"] for t in wire.calls[0]["turns"][:1]]
    assert len(images) == 1
    pic = decoded(images[0])
    assert max(pic.size) <= 768
    w, h_ = pic.size
    inside, outside = pic.getpixel((w // 2, h_ // 2)), pic.getpixel((5, 5))
    assert inside[2] > inside[0] + 25 and abs(outside[0] - outside[2]) < 10   # tinted blue inside the mask only
    ask = json.loads(wire.calls[0]["turns"][0]["text"].split("<input>\n", 1)[1].rsplit("\n</input>", 1)[0])
    assert ask["pictures"] == [{"picture": 1, "is": "the picture, with the area to change tinted blue"}]
    assert job["director"]["input"]["pictures"] == ask["pictures"]   # the record keeps the label, never the bytes
    # The provider gets the picture and the mask as they are, never the tinted copy.
    assert h.providers["runway"].submits[-1]["model"] == "ideogram_4_5"


def test_with_claude_off_nothing_is_fetched_for_dex():
    h = harness()
    wire = dex(h, FILL)
    tok = h.as_person()
    h.limits("blue", allow={"claude": False, "makers": ["runway", "google", "ideogram"]})
    job = post(h, tok, {"text": "a red scarf", "image": IMAGE, "mask": MASK, "region": REGION})
    assert job["director"]["model"] == "passthrough" and not wire.calls


def test_a_picture_not_in_our_store_goes_as_written_said_so():
    h = harness()
    wire = dex(h, FILL)
    tok = h.as_person()
    outside = {**IMAGE, "url": "https://elsewhere.test/a.png"}
    job = post(h, tok, {"text": "a red scarf", "image": outside, "mask": MASK, "region": REGION})
    assert not wire.calls and job["director"]["model"] == "passthrough"
    assert job["director"]["rationale"].startswith("Dex could not look at the picture (the picture is not one of ours)")


def test_a_fill_with_a_product_ref_prices_the_refs_it_sends():
    from providers.types import effective_sheet
    sheet = effective_sheet(Harness().relay.registry.sheet("runway"), "region_edit", None)  # as _estimate reads it
    spec = sheet["ops"]["region_edit"]
    product = ref(62, "lumen_bottle", role="product")
    one = Relay._settings("region_edit", spec, sheet, {"image": IMAGE, "mask": MASK, "region": REGION})
    two = Relay._settings("region_edit", spec, sheet, {"image": IMAGE, "mask": MASK, "region": REGION, "refs": [product]})
    many = Relay._settings("region_edit", spec, sheet, {"image": IMAGE, "mask": MASK, "region": REGION,
                                                        "refs": [ref(70 + i, f"p_{i}", role="product") for i in range(9)]})
    assert one["refs"] == 1 and two["refs"] == 2 and many["refs"] == sheet["refs"]["max"] == 5


def _seen(h: Harness, op: str, inp: dict) -> tuple[list, list]:
    images, labels, why = h.relay._pictures_for({"jobId": "job_x", "op": op}, inp)
    assert why is None
    return images, labels


def test_a_clip_sees_its_first_frame_and_the_frame_it_lands_on():
    h = harness()
    images, labels = _seen(h, "clip", {"image": IMAGE})
    assert len(images) == 1 and labels == [{"picture": 1, "is": "the first frame"}] and max(decoded(images[0]).size) <= 768
    last = asset(63)
    h.blobs.objects[f"in/{last['sha256']}"] = (png(), "image/png")
    images, labels = _seen(h, "clip", {"image": IMAGE, "lastFrame": last})
    assert [x["is"] for x in labels] == ["the first frame", "the frame the clip lands on"]
    assert max(decoded(images[1]).size) <= 512


def test_a_take_shows_at_most_four_of_its_frames_small():
    h = harness()
    frames = []
    for i in range(6):
        a = asset(80 + i)
        h.blobs.objects[f"in/{a['sha256']}"] = (png((1280, 720)), "image/png")
        frames.append({"id": new_id("node"), "role": "composition", "label": f"Shot {i + 1} frame", "kind": "picture", "asset": a})
    images, labels = _seen(h, "clip", {"mode": "take_refs", "refs": frames, "shots": []})
    assert len(images) == 4 and all(max(decoded(x).size) <= 384 for x in images)
    assert labels[0]["is"] == "Shot 1 frame"


def test_a_frame_sees_anchor_and_previous_once_each():
    h = harness()
    prev = asset(64)
    h.blobs.objects[f"in/{prev['sha256']}"] = (png(), "image/png")
    images, labels = _seen(h, "frame", {"anchorFrame": IMAGE, "previousFrame": prev})
    assert [x["is"] for x in labels] == ["@anchor, shot 1's frame", "@previous, the frame before"]
    assert all(max(decoded(x).size) <= 512 for x in images)
    images, labels = _seen(h, "frame", {"anchorFrame": IMAGE, "previousFrame": IMAGE})
    assert len(images) == 1 and "@previous" in labels[0]["is"]


def test_only_our_own_pictures_are_fetched():
    h = harness()
    images, _ = _seen(h, "frame", {"anchorFrame": {**IMAGE, "url": "https://elsewhere.test/x.png"}})
    assert images == []


def test_the_edited_picture_is_carded_as_current_for_the_history():
    from test_cards import CARD, CardWire, maker
    h = harness()
    dex(h, FILL)
    h.relay.cards = maker(h.blobs, CardWire())
    tok = h.as_person()
    job = post(h, tok, {"text": "a red scarf", "image": IMAGE, "mask": MASK, "region": REGION})
    assert {"tag": "current", "sha256": IMAGE["sha256"], "kind": CARD["kind"], "card": CARD["card"]} in job["director"]["cards"]
