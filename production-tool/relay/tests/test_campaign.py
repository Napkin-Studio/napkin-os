"""Make all sizes on the relay (features/campaign-formats.clan): the subject-aware crop, the free
resize op and the type layers drawn over a size. Nothing here calls a provider."""

import io
import json

import pytest
from PIL import Image, ImageDraw

import formats
import typeset
from conftest import CDN, Harness, asset, base_config
from identity import tenant_id
from contracts_dir import contracts_dir

CASES = json.loads((contracts_dir() / "examples" / "crop-cases.json").read_text())["cases"]


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_the_crop_case_table(case):
    fr = formats.safe_fracs(case.get("safeArea"), case.get("delivery"))
    box, fits = formats.crop_box(case["master"]["w"], case["master"]["h"], case["aspect"]["w"], case["aspect"]["h"], case["protect"], fr)
    assert box == case["crop"] and fits == case["fits"]


def test_every_crop_has_the_format_shape_and_stays_in_the_master():
    packs = json.loads((contracts_dir() / "format-packs.json").read_text())
    for pack in packs["packs"]:
        for f in pack["formats"]:
            d = f["delivery_px"]
            for mw, mh in ((1536, 864), (864, 1536), (1024, 1024)):
                box, _ = formats.crop_box(mw, mh, d["width"], d["height"], [{"role": "subject", "x": mw * 0.6, "y": mh * 0.2, "w": mw * 0.2, "h": mh * 0.5}])
                assert 0 <= box["x"] and box["x"] + box["w"] <= mw and 0 <= box["y"] and box["y"] + box["h"] <= mh, f["id"]
                assert abs((box["w"] / box["h"]) / (d["width"] / d["height"]) - 1) <= 1.001 / min(box["w"], box["h"]), f["id"]


def test_the_preview_keeps_the_delivery_shape_at_most_2048_and_never_grows():
    assert formats.preview_size({"width": 7200, "height": 3600}) == (2048, 1024)
    assert formats.preview_size({"width": 300, "height": 250}) == (300, 250)
    assert formats.preview_size({"width": 1440, "height": 2560}, 1024) == (576, 1024)


def png(w=320, h=180) -> bytes:
    img = Image.new("RGB", (w, h), (30, 60, 120))
    ImageDraw.Draw(img).rectangle((40, 30, 80, 150), fill=(240, 200, 60))
    out = io.BytesIO()
    img.save(out, format="PNG")
    return out.getvalue()


def stored(h, n=7, data=None):
    a = asset(n)
    h.blobs.put(f"in/{a['sha256']}", data or png(), "image/png")
    return a


def size_input(h, method="crop", aspect45=False, **rz):
    """A size of the 320 x 180 master: 9:16 Reels, or 4:5 (`aspect45`; an extend reaches it in three steps, 9:16 it
    does not: features/pt-canvas-r4.clan)."""
    shape = ({"aspect": {"w": 4, "h": 5}, "delivery": {"width": 1080, "height": 1350}} if aspect45
             else {"aspect": {"w": 9, "h": 16}, "delivery": {"width": 1440, "height": 2560}})
    return {"image": stored(h), **shape,
            "safeArea": {"type": "insets", "top": 14, "right": 6, "bottom": 35, "left": 6, "unit": "%"},
            "resize": {"method": method, "masterSize": {"w": 320, "h": 180},
                       "protect": [{"role": "subject", "x": 40, "y": 30, "w": 40, "h": 120}], **rz}}


def test_a_crop_is_made_on_the_relay_free_uncounted_and_off_the_in_flight_limit():
    h = Harness(base_config())
    token = h.as_person()
    before = h.relay.remaining(h.people[token]["pid"])
    jobs = [h.post_job(token, op="resize", expect=200, **size_input(h))[1] for _ in range(6)]  # over inFlightPerParticipant
    for job in jobs:
        assert job["state"] == "completed" and job["crew"] == "wren" and job["cost"]["reserved"] == 0
        assert job["resize"]["method"] == "crop" and job["resize"]["previewPx"] == {"width": 1152, "height": 2048}
        assert job["outputs"][0]["w"] == 1152 and job["outputs"][0]["h"] == 2048
    # The crop moved left to keep the subject (x 40..80) in the middle of the safe area.
    assert jobs[0]["resize"]["crop"] == {"x": 10, "y": 0, "w": 101, "h": 180}
    assert h.relay.remaining(h.people[token]["pid"]) == before
    assert h.store.counters(f"inflight#{h.people[token]['pid']}").get("n", 0) == 0
    assert h.store.counters("spend").get("usd", 0) == 0
    assert not h.providers["mock"].submits and not h.providers["runway"].submits
    out = Image.open(io.BytesIO(h.blobs.fetch(jobs[0]["outputs"][0]["url"])))
    assert out.size == (1152, 2048)


def test_the_web_crop_is_used_as_sent():
    h = Harness(base_config())
    token = h.as_person()
    _, job = h.post_job(token, op="resize", expect=200, **size_input(h, crop={"x": 200, "y": 0, "w": 101, "h": 180}))
    assert job["resize"]["crop"] == {"x": 200, "y": 0, "w": 101, "h": 180}


def paid_harness(**over):
    cfg = base_config(**over)
    cfg["routing"].update(resize=["runway"], upscale=["runway"])
    h = Harness(cfg)
    # Ideogram and Magnific are off unless the agency asks (subprocessors.json): this agency asked.
    h.limits("blue", allow={"claude": True, "makers": ["runway", "google", "ideogram", "magnific"]})
    return h


def test_with_ideogram_off_extend_is_refused_and_regenerate_runs_on_gemini():
    h = paid_harness()
    h.limits("blue", allow={"claude": True, "makers": ["runway", "google"]})
    token = h.as_person()
    _, out = h.post_job(token, op="resize", expect=403, **size_input(h, "extend"))
    assert out["error"]["code"] == "not_allowed"
    _, job = h.post_job(token, op="resize", expect=200, **size_input(h, "regenerate"))
    assert job["model"] == "gemini_image3_pro"


LINE = "First light. First sip."
LAYERS = [{"kind": "line", "box": {"x": 0.08, "y": 0.15, "w": 0.84, "h": 0.1}, "text": LINE, "sizeFrac": 0.03,
           "colour": "#FFFFFF", "weight": "bold"}]


def finish_job(h, token, job, data):
    """The provider's picture lands: the job's rid succeeds with `data`, then the relay polls it."""
    p = h.providers[job["provider"]]
    rid = job["requestId"] if "requestId" in job else f"{job['provider']}-{len(p.submits)}"
    p.succeed(rid, data=data, cost=0.25)
    h.clock.tick(10)
    return h.poll(token, job["jobId"])


def test_extend_sends_the_padded_canvas_and_a_mask_to_ideogram_at_high_never_the_words():
    """Stepped outpainting (features/pt-canvas-r3.clan, IMG-9): 16:9 to 4:5 grows the picture 2.2 times, so it runs
    as EXTEND_STEPS_MAX Ideogram calls, each reserved and each its own canvas, the last one the size's shape (9:16 is
    past three steps of 35 % and is refused: features/pt-canvas-r4.clan, S1-1)."""
    h = paid_harness()
    token = h.as_person()
    inp = size_input(h, "extend", layers=LAYERS)
    inp.update(aspect={"w": 4, "h": 5}, delivery={"width": 1080, "height": 1350})
    _, job = h.post_job(token, op="resize", expect=200, **inp)
    assert job["progress"] == {"step": 1, "steps": 3}
    runway = h.providers["runway"]
    (sent,) = runway.submits
    assert job["provider"] == "runway" and job["model"] == "ideogram_4_5" and job["crew"] == "wren"
    assert job["cost"]["reserved"] == pytest.approx(0.75)  # Ideogram 4.5 at high: 25 credits a step, 3 steps
    # Ideogram's own words (its card): what the new area holds, never "no text", which can bring it in.
    assert sent["prompt"] == formats.extend_prompt("ideogram_4_5") and LINE not in json.dumps(sent)
    assert "no text" not in sent["prompt"].lower()
    assert [r["role"] for r in sent["refs"]] == ["current"] and sent["mask"] and "ratio" not in sent
    plan = formats.pad_plan(320, 180, 4, 5, [{"x": 40, "y": 30, "w": 40, "h": 120}], formats.safe_fracs(inp["safeArea"], inp["delivery"]))
    steps = formats.step_plans(plan)
    assert len(steps) == 3 and steps[-1]["canvas"] == {"w": 320, "h": 400}
    for k, step in enumerate(steps, 1):
        canvas = Image.open(io.BytesIO(h.blobs.fetch(f"{CDN}/ads/scratch/{job['jobId']}/canvas-{k}.jpg")))
        mask = Image.open(io.BytesIO(h.blobs.fetch(f"{CDN}/ads/scratch/{job['jobId']}/mask-{k}.png")))
        c, at = step["canvas"], step["at"]
        assert canvas.size == mask.size == (c["w"], c["h"])
        # Ours is white where Ideogram fills (the bands) and black on the picture it grows from, less the overlap.
        assert mask.getpixel((160, 1)) == 255 and mask.getpixel((160, at["y"] + at["h"] // 2)) == 0
        assert mask.getpixel((160, at["y"] + 2)) == 255  # the overlap is redrawn
        assert len(runway.submits) == k
        done = finish_job(h, token, {k: v for k, v in job.items() if k != "requestId"}, png(c["w"], c["h"]))
        if k < len(steps):
            assert done["state"] in ("submitted", "queued") and len(runway.submits) == k + 1, (k, done)
            assert done["progress"] == {"step": k + 1, "steps": 3}  # the card says "step 2 of 3"
    assert done["state"] == "completed" and done["cost"]["confirmed"] == pytest.approx(0.75)
    assert done["resize"]["method"] == "extend" and done["resize"]["layers"] == 1
    w, hh = done["resize"]["previewPx"]["width"], done["resize"]["previewPx"]["height"]
    assert abs(w / hh - 0.8) < 0.01
    assert done["resize"]["crop"] == {"x": 0, "y": 0, "w": 320, "h": 180}
    assert done["outputs"][0]["w"] == w and done["resize"]["plate"]["sha256"] != done["outputs"][0]["sha256"]
    plate = Image.open(io.BytesIO(h.blobs.fetch(done["resize"]["plate"]["url"])))
    assert plate.size == (w, hh)


def test_the_master_sits_so_the_subject_is_in_the_middle_of_the_safe_area():
    # Reels: top 14 %, bottom 35 %. The subject's middle is the master's: it goes to the safe area's middle.
    plan = formats.pad_plan(1200, 675, 9, 16, [{"x": 500, "y": 225, "w": 200, "h": 225}], (0.06, 0.14, 0.06, 0.35))
    c, at = plan["canvas"], plan["at"]
    assert (c["w"], c["h"]) == (1200, 2133) and (at["w"], at["h"]) == (1200, 675)
    middle = (at["y"] + 337.5) / c["h"]
    assert abs(middle - (0.14 + 0.51 / 2)) < 0.01
    # No protected box: centred. A big master is scaled to stay under the limits.
    big = formats.pad_plan(2752, 1536, 9, 16)
    assert max(big["canvas"]["w"], big["canvas"]["h"]) <= formats.EXTEND_MAX_SIDE
    assert big["canvas"]["w"] * big["canvas"]["h"] <= formats.EXTEND_MAX_PX
    assert big["at"]["y"] == (big["canvas"]["h"] - big["at"]["h"]) // 2
    # 4:1 strip: padded at the sides.
    strip = formats.pad_plan(1365, 768, 4, 1)
    assert strip["canvas"] == {"w": 3072, "h": 768} and strip["at"]["x"] == (3072 - 1365) // 2


def test_regenerate_sends_the_master_as_at_master_to_gemini_3_pro_at_the_nearest_ratio():
    h = paid_harness()
    token = h.as_person()
    _, job = h.post_job(token, op="resize", expect=200, **size_input(h, "regenerate", layers=LAYERS))
    (sent,) = h.providers["runway"].submits
    assert job["model"] == "gemini_image3_pro" and job["cost"]["reserved"] == 0.2
    assert sent["ratio"] == "1536:2752"  # 9:16's nearest at 2K (20 credits, as 1K)
    assert sent["refs"] == [{"sha256": size_input(h)["image"]["sha256"], "name": "master", "role": "object"}]
    assert "@master" in sent["prompt"] and "tall 9:16" in sent["prompt"] and LINE not in json.dumps(sent)
    # Gemini returns a size a little off its ratio (768 x 1376 for 768:1344): cropped to exactly 9:16.
    done = finish_job(h, token, job, png(1536, 2780))
    assert done["state"] == "completed" and done["outputs"][0]["croppedFrom"] == {"w": 1536, "h": 2780}
    out = Image.open(io.BytesIO(h.blobs.fetch(done["outputs"][0]["url"])))
    assert out.size == (1152, 2048)


def test_regenerate_is_told_what_must_stay_and_where():
    """The boxes a person marked reach the model as words: it cannot be handed a box (art-director)."""
    h = paid_harness()
    token = h.as_person()
    protect = [{"role": "product", "label": "can @x", "x": 130, "y": 70, "w": 60, "h": 40},
               {"role": "subject", "x": 0, "y": 0, "w": 60, "h": 50}]
    h.post_job(token, op="resize", expect=200, **size_input(h, "regenerate", protect=protect))
    (sent,) = h.providers["runway"].submits
    assert "Keep the can x (centre of @master) and the subject (upper left of @master) fully in frame" in sent["prompt"]
    assert "@x" not in sent["prompt"]


def test_regenerate_sends_the_master_alone_and_asks_for_one_coherent_scene():
    """Owner, UAT 2026-12-06: a second picture (a size already made, a product crop) came back pasted into the scene, so
    a redraw carries the master and nothing else, and its words ask for one scene with nothing pasted or repeated."""
    h = paid_harness()
    token = h.as_person()
    look = stored(h, 7)
    h.post_job(token, op="resize", expect=200, **size_input(h, "regenerate", look=look))
    (sent,) = h.providers["runway"].submits
    assert sent["refs"] == [{"sha256": sent["refs"][0]["sha256"], "name": "master", "role": "object"}]
    assert "@sibling" not in sent["prompt"]
    # In Gemini 3 Pro's own words (its card, image-model-guide.json; model research 2026-12-06): the master named as
    # "@master (the first image)", one scene with each thing once, and what is there instead of "no text".
    assert sent["prompt"].startswith(formats.regenerate_prompt(sent["model"], "tall 9:16"))
    assert "@master (the first image)" in sent["prompt"] and "each thing appears once" in sent["prompt"]
    assert "never as a picture, a screen or a pasted copy" in sent["prompt"] and "No text" not in sent["prompt"]


def test_keep_words_is_empty_with_nothing_marked_and_says_other_as_the_marked_area():
    assert formats.keep_words([], {"w": 100, "h": 100}) == ""
    assert formats.keep_words(None, {"w": 100, "h": 100}) == ""
    assert "the marked area (right of @master)" in formats.keep_words([{"role": "other", "x": 70, "y": 40, "w": 20, "h": 20}], {"w": 100, "h": 100})


def view_ref(h, n, name, role="character"):
    return {"id": f"ref_{n:026d}"[:30], "name": name, "role": role, "kind": "picture", "asset": stored(h, n)}


def test_regenerate_of_a_named_picture_sends_the_master_alone():
    """A named picture's other views no longer go with a redraw (UAT 2026-12-06: the master is the only reference)."""
    h = paid_harness()
    token = h.as_person()
    inp = size_input(h, "regenerate")
    inp["refs"] = [view_ref(h, 11, "maya_side"), view_ref(h, 12, "maya_three-quarter"), view_ref(h, 13, "maya_back")]
    h.post_job(token, op="resize", expect=200, **inp)
    (sent,) = h.providers["runway"].submits
    assert [r["name"] for r in sent["refs"]] == ["master"] and "maya" not in sent["prompt"]


def test_extend_and_a_picture_with_no_name_send_the_picture_only():
    h = paid_harness()
    token = h.as_person()
    inp = size_input(h, "extend", aspect45=True)
    inp["refs"] = [view_ref(h, 11, "maya_side")]
    h.post_job(token, op="resize", expect=200, **inp)
    h.post_job(token, op="resize", expect=200, **size_input(h, "regenerate"))
    ext, reg = h.providers["runway"].submits
    assert [r["role"] for r in ext["refs"]] == ["current"] and "maya" not in json.dumps(ext)
    assert [r["name"] for r in reg["refs"]] == ["master"] and "show the same" not in reg["prompt"]


def test_regenerate_of_a_scamp_turns_the_sketch_into_a_picture():
    h = paid_harness()
    token = h.as_person()
    h.post_job(token, op="resize", expect=200, **size_input(h, "regenerate", source="sketch"))
    (sent,) = h.providers["runway"].submits
    assert sent["prompt"].startswith("Turn the sketch @master into a finished") and "tall 9:16" in sent["prompt"]
    assert [r["name"] for r in sent["refs"]] == ["master"]


def test_each_paid_size_reserves_its_own_price_and_the_spend_stop_refuses_the_one_over():
    h = paid_harness(spend={"capUsd": 1.0, "warnUsd": 0.9})
    token = h.as_person()
    _, a = h.post_job(token, op="resize", expect=200, **size_input(h, "extend", aspect45=True))  # 3 steps (pt-canvas-r3)
    _, b = h.post_job(token, op="resize", expect=200, **size_input(h, "regenerate"))
    assert a["cost"]["reserved"] + b["cost"]["reserved"] == pytest.approx(0.95)
    _, c = h.post_job(token, op="resize", expect=503, **size_input(h, "extend", aspect45=True))
    assert c["error"]["code"] == "spend_stop"
    # A free crop still runs past the stop: it spends nothing.
    _, d = h.post_job(token, op="resize", expect=200, **size_input(h))
    assert d["state"] == "completed"


def test_reedit_and_reframe_are_not_a_still_method():
    h = paid_harness()
    token = h.as_person()
    for method in ("reedit", "reframe", "nearest"):
        _, out = h.post_job(token, op="resize", expect=422, **size_input(h, method))
        assert out["error"]["code"] == "capability_missing"
    assert not h.providers["runway"].submits


def test_layout_puts_the_picture_in_its_panel_on_the_brand_colour_free():
    h = Harness(base_config())
    token = h.as_person()
    inp = size_input(h, "layout", panel={"x": 0, "y": 0, "w": 0.25, "h": 1}, background="#102030", layers=LAYERS)
    inp.update(aspect={"w": 728, "h": 90}, delivery={"width": 728, "height": 90})
    inp.pop("safeArea")
    _, job = h.post_job(token, op="resize", expect=200, **inp)
    assert job["state"] == "completed" and job["cost"]["reserved"] == 0 and job["resize"]["method"] == "layout"
    assert not h.providers["runway"].submits and not h.providers["mock"].submits
    plate = Image.open(io.BytesIO(h.blobs.fetch(job["resize"]["plate"]["url"]))).convert("RGB")
    assert plate.size == (728, 90) and plate.getpixel((700, 5)) == (16, 32, 48)
    # The panel holds the master's subject (the yellow bar of png()).
    c = job["resize"]["crop"]
    assert abs(c["w"] / c["h"] - 182 / 90) < 0.02 and c["x"] <= 40 and c["x"] + c["w"] >= 80


def test_an_upscale_for_delivery_lands_at_the_exact_size_with_the_type_drawn_again():
    h = paid_harness()
    token = h.as_person()
    plate = stored(h, 11, png(2048, 1024))
    _, job = h.post_job(token, op="upscale", expect=200, image=plate, scale=4, aspect={"w": 2048, "h": 1024},
                        delivery={"width": 6096, "height": 3048}, layers=LAYERS)
    (sent,) = h.providers["runway"].submits
    assert sent["scale"] == 4 and LINE not in json.dumps(sent) and job["cost"]["reserved"] == 1.5
    # x4 of 2048 x 1024 is over 25.3 MP: the plate goes at 1524 x 762, which x4 just covers 6096 x 3048.
    went = Image.open(io.BytesIO(h.blobs.fetch(f"{CDN}/ads/scratch/{job['jobId']}/plate.png")))
    assert went.size == (1524, 762) and sent["refs"][0]["sha256"] != plate["sha256"]
    done = finish_job(h, token, job, png(6096, 3048))
    assert done["state"] == "completed" and (done["outputs"][0]["w"], done["outputs"][0]["h"]) == (6096, 3048)
    full = Image.open(io.BytesIO(h.blobs.fetch(done["outputs"][0]["url"])))
    assert full.size == (6096, 3048)
    # A side under Magnific's 300 px: refused before any spend.
    _, small = h.post_job(token, op="upscale", expect=400, image=plate, scale=4, aspect={"w": 728, "h": 90},
                          delivery={"width": 2912, "height": 360})
    assert small["error"]["code"] == "invalid_input" and len(h.providers["runway"].submits) == 1


PRINT_48 = {"spec": "Global UK/IE 48-sheet: 1/10-scale artwork 609.6 x 304.8 mm, 3 mm bleed, 300 dpi, CMYK PDF FOGRA39",
            "scale": 10, "dpi": 300, "bleedMm": 3, "colour": "cmyk-fogra39"}


def test_a_48_sheet_upscale_lands_with_its_print_package_at_the_packs_size():
    """The pack's own vector (audit D6): the 48-sheet's preview 2048 x 1024 goes to Magnific at 1778 x 889, comes back
    7112 x 3556, and lands at 7200 x 3600 (the 1/10-scale artwork at 300 dpi). With the format's print spec the relay
    also makes the print package (features/print-ready-48-sheet.clan): a PNG master and a CMYK PDF, 3 mm of bleed at
    1/10 scale on each side, 7271 x 3671."""
    h = paid_harness()
    token = h.as_person()
    plate = stored(h, 11, png(2048, 1024))
    _, job = h.post_job(token, op="upscale", expect=200, image=plate, scale=4, aspect={"w": 2048, "h": 1024},
                        delivery={"width": 7200, "height": 3600}, layers=LAYERS, print=PRINT_48)
    went = Image.open(io.BytesIO(h.blobs.fetch(f"{CDN}/ads/scratch/{job['jobId']}/plate.png")))
    assert went.size == (1778, 889)
    done = finish_job(h, token, job, png(7112, 3556))
    assert done["state"] == "completed"
    out = done["outputs"][0]
    assert (out["w"], out["h"]) == (7200, 3600) and out["croppedFrom"] == {"w": 7112, "h": 3556}
    # The size's own picture: the trim, now with the sRGB profile and the dpi.
    trim = Image.open(io.BytesIO(h.blobs.fetch(out["url"])))
    assert trim.size == (7200, 3600) and trim.info.get("icc_profile") and round(trim.info["dpi"][0]) == 300
    p = done["print"]
    assert p["trimPx"] == {"width": 7200, "height": 3600} and p["filePx"] == {"width": 7271, "height": 3671}
    assert p["bleedPx"] == {"left": 35, "top": 35, "right": 36, "bottom": 36} and p["dpi"] == 300 and p["scale"] == 10
    assert p["spec"] == PRINT_48["spec"] and p["colour"] == "cmyk-fogra39" and "FOGRA39" in p["profile"]
    master = Image.open(io.BytesIO(h.blobs.fetch(p["master"]["url"])))
    assert master.size == (7271, 3671) and master.mode == "RGB" and round(master.info["dpi"][0]) == 300
    assert master.info["icc_profile"] == trim.info["icc_profile"]
    # The picture inside the trim is the trim, untouched.
    assert master.crop((35, 35, 35 + 7200, 35 + 3600)).tobytes() == trim.convert("RGB").tobytes()
    pdf = h.blobs.fetch(p["pdf"]["url"])
    assert p["pdf"]["mime"] == "application/pdf" and pdf.startswith(b"%PDF-1.3")
    # 72/300 pt a pixel: the page is the bled artwork, the TrimBox 35 px in from the left and top, 36 from the others.
    assert b"/MediaBox [0 0 1745.04 881.04]" in pdf and b"/TrimBox [8.4 8.64 1736.4 872.64]" in pdf
    # The agency holds all three files.
    for o in (out, p["master"], p["pdf"]):
        assert h.store.holds(tenant_id("blue"), o["sha256"])


def test_a_print_spec_without_a_delivery_is_refused_before_spend():
    h = paid_harness()
    token = h.as_person()
    _, out = h.post_job(token, op="upscale", expect=400, image=stored(h, 12, png(2048, 1024)), scale=4,
                        aspect={"w": 2048, "h": 1024}, print=PRINT_48)
    assert out["error"]["code"] == "invalid_input" and not h.providers["runway"].submits


def test_the_delivery_scale_is_x4_else_x8_under_magnifics_limits():
    # The 48-sheet as the pack has it (audit D6): 7200 x 3600, the plate at 1778 x 889, Magnific's 7112 x 3556.
    assert formats.delivery_scale((2048, 1024), (7200, 3600)) == 4
    assert formats.delivery_input((2048, 1024), (7200, 3600), 4) == (1778, 889)
    assert formats.delivery_scale((2048, 1024), (6096, 3048)) == 4
    assert formats.delivery_input((2048, 1024), (6096, 3048), 4) == (1524, 762)
    assert formats.delivery_scale((1024, 1024), (5000, 5000)) == 8   # x4 gives 4096: short of it
    assert formats.delivery_scale((2048, 512), (14400, 3600)) == 8   # over 25.3 MP: x8 gives the most
    assert formats.delivery_input((2048, 512), (14400, 3600), 8) == (1257, 314)
    assert formats.delivery_scale((300, 250), (300, 250)) is None   # already the delivery size
    assert formats.delivery_scale((728, 90), (1456, 180)) is None    # a side under 300 px
    packs = json.loads((contracts_dir() / "format-packs.json").read_text())
    for pack in packs["packs"]:
        for f in pack["formats"]:
            d = f["delivery_px"]
            w, h = formats.preview_size(d)
            k = formats.delivery_scale((w, h), (d["width"], d["height"]))
            if k:
                iw, ih = formats.delivery_input((w, h), (d["width"], d["height"]), k)
                assert iw * k * ih * k <= formats.UPSCALE_MAX_OUT_PX and min(iw, ih) >= 300, f["id"]


def test_type_layers_are_drawn_by_the_relay_and_no_words_reach_a_provider():
    h = Harness(base_config())
    token = h.as_person()
    logo = stored(h, 9, png(60, 20))
    layers = [{"kind": "line", "box": {"x": 0.08, "y": 0.15, "w": 0.84, "h": 0.1}, "text": "First light. First sip.", "sizeFrac": 0.03, "colour": "#FFFFFF", "weight": "bold"},
              {"kind": "logo", "box": {"x": 0.35, "y": 0.5, "w": 0.3, "h": 0.06}, "image": logo},
              {"kind": "legal", "box": {"x": 0.1, "y": 0.6, "w": 0.8, "h": 0.03}, "text": "Enjoy responsibly.", "sizeFrac": 0.008}]
    _, plain = h.post_job(token, op="resize", expect=200, **size_input(h))
    _, typed = h.post_job(token, op="resize", expect=200, **size_input(h, layers=layers))
    assert typed["resize"]["layers"] == 3 and plain["outputs"][0]["sha256"] != typed["outputs"][0]["sha256"]
    for p in h.providers.values():
        assert not p.submits
        assert "First light" not in json.dumps(p.submits)


def test_long_words_shrink_to_their_box():
    img = Image.new("RGB", (300, 600), (0, 0, 0))
    layer = {"kind": "line", "box": {"x": 0.1, "y": 0.1, "w": 0.8, "h": 0.1}, "text": "A very long line that will never fit at the size it asked for", "sizeFrac": 0.2}
    d = ImageDraw.Draw(img)
    font, px, lines, _ = typeset.fit(layer["text"], (30, 60, 270, 120), round(0.2 * 600 / typeset.CAP), d, False)
    assert px < round(0.2 * 600 / typeset.CAP)
    assert max(d.textlength(ln, font=font) for ln in lines) <= 240 and len(lines) * px * typeset.LEADING <= 60 + px  # MIN_PX floor aside
    assert typeset.draw(img, [layer]) == 1
    # Nothing was drawn outside the box.
    outside = img.crop((0, 0, 300, 55)).getbbox()
    assert outside is None


# ── the protected product through a regenerate (features/pt-final-and-fit.clan) ──

def can_master(w=400, h=500) -> bytes:
    """A 4:5 master with a labelled can (a striped, lettered rectangle) in the middle."""
    img = Image.new("RGB", (w, h), (200, 190, 170))
    d = ImageDraw.Draw(img)
    d.rectangle((150, 150, 250, 350), fill=(20, 90, 60))
    for i in range(6):  # the label: stripes and blocks, so it is not a flat colour
        d.rectangle((158, 170 + i * 28, 242 - (i % 3) * 30, 184 + i * 28), fill=(240, 235, 210) if i % 2 else (230, 90, 40))
    out = io.BytesIO()
    img.save(out, format="PNG")
    return out.getvalue()


CAN = [{"role": "product", "label": "can", "x": 150, "y": 150, "w": 100, "h": 200}]


def wide_result(label: bool) -> bytes:
    """What a model made for 4:1: the can drawn smaller and further right; with its label, or blank."""
    img = Image.new("RGB", (1600, 400), (180, 200, 215))
    if label:  # the master's own can, at half its size
        can = Image.open(io.BytesIO(formats.product_crop(can_master(), {"w": 400, "h": 500}, CAN[0]))).resize((50, 100))
        img.paste(can, (1000, 120))
    else:
        ImageDraw.Draw(img).rectangle((1000, 120, 1049, 219), fill=(20, 90, 60))
    out = io.BytesIO()
    img.save(out, format="PNG")
    return out.getvalue()


def test_only_product_boxes_count_and_the_crop_is_the_masters_pixels():
    protect = [{"role": "subject", "x": 0, "y": 0, "w": 50, "h": 50}, *CAN, {"role": "product", "x": 0, "y": 0, "w": 0, "h": 9}]
    assert formats.product_boxes(protect) == CAN
    crop = Image.open(io.BytesIO(formats.product_crop(can_master(), {"w": 400, "h": 500}, CAN[0])))
    assert crop.size == (100, 200) and crop.getpixel((50, 100)) != (200, 190, 170)


def test_a_product_that_came_back_as_drawn_is_left_alone():
    data = wide_result(label=True)
    out, report = formats.keep_product(data, can_master(), {"w": 400, "h": 500}, CAN)
    assert report["state"] == "kept" and report["score"] <= formats.PRODUCT_KEPT
    assert Image.open(io.BytesIO(out)).tobytes() == Image.open(io.BytesIO(data)).tobytes()


def test_a_product_drawn_blank_has_the_masters_pixels_laid_back_where_it_was_found():
    out, report = formats.keep_product(wide_result(label=False), can_master(), {"w": 400, "h": 500}, CAN)
    assert report["state"] == "restored", report
    got = Image.open(io.BytesIO(out)).convert("RGB")
    # The can is back as the master drew it (the same as a result that kept it), and the picture round it is the model's.
    from PIL import ImageChops, ImageStat
    window = (990, 110, 1060, 230)

    def gap(a, b):
        return ImageStat.Stat(ImageChops.difference(a.crop(window), b.crop(window).convert("RGB"))).mean[0]
    kept = Image.open(io.BytesIO(wide_result(label=True))).convert("RGB")
    blank = Image.open(io.BytesIO(wide_result(label=False))).convert("RGB")
    assert gap(got, kept) < gap(blank, kept) / 2  # the label is back; the edge is only as exact as the search
    assert got.getpixel((300, 200)) == (180, 200, 215)
    assert formats.keep_product(out, can_master(), {"w": 400, "h": 500}, CAN)[1]["state"] == "kept"


def test_a_product_that_is_gone_is_flagged_and_nothing_is_pasted():
    data = Image.new("RGB", (1600, 400), (180, 200, 215))
    buf = io.BytesIO()
    data.save(buf, format="PNG")
    out, report = formats.keep_product(buf.getvalue(), can_master(), {"w": 400, "h": 500}, CAN)
    assert report["state"] == "changed"
    assert Image.open(io.BytesIO(out)).tobytes() == data.tobytes()


def test_no_product_marked_means_no_check():
    data = wide_result(label=False)
    assert formats.keep_product(data, can_master(), {"w": 400, "h": 500}, [{"role": "subject", "x": 0, "y": 0, "w": 90, "h": 90}]) == (data, None)


def product_job(h, token):
    inp = size_input(h, "regenerate", protect=CAN)
    inp["image"] = stored(h, 7, can_master())  # after size_input, which stores its own small picture under the same key
    inp["resize"]["masterSize"] = {"w": 400, "h": 500}
    inp.update(aspect={"w": 4, "h": 1}, delivery={"width": 14400, "height": 3600})
    return h.post_job(token, op="resize", expect=200, **inp)[1]


def test_regenerate_names_the_product_in_words_and_the_landing_checks_it_once():
    h = paid_harness()
    token = h.as_person()
    job = product_job(h, token)
    (sent,) = h.providers["runway"].submits
    assert [r["name"] for r in sent["refs"]] == ["master"] and "@product" not in sent["prompt"]
    assert "Keep the can (" in sent["prompt"]
    done = finish_job(h, token, job, wide_result(label=False))
    assert done["state"] == "completed" and done["resize"]["product"]["state"] == "restored"
    h2 = paid_harness()
    t2 = h2.as_person()
    done2 = finish_job(h2, t2, product_job(h2, t2), wide_result(label=True))
    assert done2["resize"]["product"]["state"] == "kept"


def test_a_regenerate_with_no_product_marked_carries_no_product_report_or_reference():
    h = paid_harness()
    token = h.as_person()
    _, job = h.post_job(token, op="resize", expect=200, **size_input(h, "regenerate", protect=[{"role": "subject", "x": 0, "y": 0, "w": 60, "h": 50}]))
    (sent,) = h.providers["runway"].submits
    assert [r["name"] for r in sent["refs"]] == ["master"]
    done = finish_job(h, token, job, png(1536, 2780))
    assert "product" not in done["resize"]
