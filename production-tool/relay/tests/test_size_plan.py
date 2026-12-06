"""The size planner on the relay (features/art-director.clan, slice C): resize step plan, free and unreserved like the
cutdown plan; Claude (a fake port here) looks at the master and plans up to 6 sizes of a channel; the relay settles
the answer (methods the size can run, models the sheet has for that method, boxes inside the safe area, no type words
in the scene); the rules when the agency has Claude off, the kill switch is off or the call fails (its cost kept); the
scene words reach the image model inside the fixed rules. Nothing here calls a provider or a model."""

from __future__ import annotations

import io
import json

import pytest
from PIL import Image

import cutdowns
import formats
import sizeplan
from conftest import Harness, asset, base_config, job_request, new_id

SIZE = "size_01K7C00000000000000000CS{:02d}"


def _png(w=320, h=180) -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (w, h), (30, 60, 120)).save(out, format="PNG")
    return out.getvalue()


def stored(h, n=7):
    a = asset(n)
    h.blobs.put(f"in/{a['sha256']}", _png(), "image/png")
    return a


def a_size(i, w=1440, hh=2560, methods=("crop", "extend", "regenerate"), rule="crop", channel="social", **over):
    return {"sizeId": SIZE.format(i), "formatId": f"fmt-{i}", "name": f"Size {i}", "channel": channel,
            "delivery": {"width": w, "height": hh}, "safe": {"x": 0.06, "y": 0.14, "w": 0.88, "h": 0.51},
            "methods": list(methods), "rule": rule, **over}


def plan_input(h, sizes, **rz):
    return {"image": stored(h), "aspect": {"w": 320, "h": 180}, "delivery": {"width": 320, "height": 180},
            "resize": {"step": "plan", "masterSize": {"w": 320, "h": 180},
                       "protect": [{"role": "product", "label": "can", "x": 130, "y": 70, "w": 60, "h": 40}],
                       "sizes": sizes, "copy": {"line": "First light. First sip."}, **rz}}


def paid_harness(**over):
    cfg = base_config(**over)
    cfg["routing"].update(resize=["runway"])
    h = Harness(cfg)
    h.limits("blue", allow={"claude": True, "makers": ["runway", "google", "ideogram"]})
    return h


class FakePort:
    """The director's model port, answered here: a billboard redrawn, a story cropped, one bad answer of each kind."""

    model = vision_model = "claude-test"

    def __init__(self, answer=None):
        self.calls = []
        self.answer = answer

    def call(self, purpose, system, payload, schema, **kw):
        self.calls.append({"purpose": purpose, "system": system, "payload": payload, "images": kw.get("images"), "kw": kw})
        if self.answer is not None:
            return self.answer
        return {"sizes": [
            {"sizeId": SIZE.format(1), "method": "crop", "words": "Cropped round the can; the line across the top.",
             "line": {"x": 0.0, "y": 0.0, "w": 0.95, "h": 0.1}, "logo": {"x": 0.8, "y": 0.8, "w": 0.12, "h": 0.05}},
            {"sizeId": SIZE.format(2), "method": "regenerate", "model": "gemini_image3_pro",
             "scene": "The runner on the left, the morning road running far to the right. A headline in big letters. The can stands on the wall.",
             "product": {"anchor": "bottom-right", "scale": 0.4},
             "words": "Drawn again wide so the road carries the eye to the can; the line sits left in large type."},
            {"sizeId": SIZE.format(3), "method": "layout", "model": "ideogram_4_5", "words": "Extended."},
        ], "rationale": "Three shapes, three answers."}


def test_the_rules_plan_is_free_uncounted_and_names_every_size():
    h = paid_harness()
    token = h.as_person()
    before = h.relay.remaining(h.people[token]["pid"])
    sizes = [a_size(1), a_size(2, 4800, 1200, rule="regenerate", channel="ooh"), a_size(3, rule="extend")]
    _, job = h.post_job(token, op="resize", expect=200, **plan_input(h, sizes))
    assert job["state"] == "completed", job.get("error")
    assert job["cost"]["reserved"] == 0 and job["director"]["model"] == "passthrough"
    plan = job["sizePlan"]
    assert plan["by"] == "rules"
    assert [(p["sizeId"], p["method"], p.get("model")) for p in plan["sizes"]] == [
        # The 4:1 redraw: the rules name the model that draws the shape (owner, 2026-12-06), not Pro's ~2.3:1 cropped.
        (SIZE.format(1), "crop", None), (SIZE.format(2), "regenerate", "gemini_image3.1_flash"), (SIZE.format(3), "extend", "ideogram_4_5")]
    assert all(p["words"] and "boxes" not in p and "scene" not in p for p in plan["sizes"])
    assert h.relay.remaining(h.people[token]["pid"]) == before
    assert h.store.counters("spend").get("usd", 0) == 0
    assert not h.providers["runway"].submits


def test_claude_looks_at_the_master_and_the_relay_settles_the_answer():
    h = paid_harness()
    port = FakePort()
    h.relay.planner = sizeplan.SizePlanner(port)
    token = h.as_person()
    sizes = [a_size(1), a_size(2, 4800, 1200, rule="regenerate", channel="ooh", readAt="50m"), a_size(3, methods=("crop", "extend"), rule="extend")]
    brief = {"title": "First Light", "spine": {"mandatories": ["Show the can"]}}
    _, job = h.post_job(token, op="resize", expect=200, brief=brief,
                        context=[{"kind": "brand_rule", "title": "Rules", "text": "Don't: put type on faces"}], **plan_input(h, sizes))
    assert job["state"] == "completed", job.get("error")
    call = port.calls[0]
    assert call["purpose"] == "size_plan" and len(call["images"]) == 1 and call["kw"]["vision"]
    assert "<!--" not in call["system"] and "Wren" not in call["system"]
    sent = call["payload"]
    assert sent["sizes"][1]["readAt"] == "50m"
    assert sent["sizes"][1]["models"]["regenerate"][0]["model"] == "gemini_image3_pro"
    assert "extend" not in sent["sizes"][0]["models"] or sent["sizes"][0]["models"]["extend"][0]["model"] == "ideogram_4_5"
    assert sent["master"]["protect"][0] == {"role": "product", "label": "can", "x": 0.406, "y": 0.389, "w": 0.188, "h": 0.222}
    assert sent["brief"] and sent["context"][0]["kind"] == "brand_rule" and sent["copy"]["line"]
    plan = {p["sizeId"]: p for p in job["sizePlan"]["sizes"]}
    assert job["sizePlan"]["by"] == "claude"
    one = plan[SIZE.format(1)]
    assert one["method"] == "crop" and "model" not in one
    # Boxes clamped into the safe area (x 0.06..0.94, y 0.14..0.65).
    assert one["boxes"]["line"] == {"x": 0.06, "y": 0.14, "w": 0.88, "h": 0.1}
    assert one["boxes"]["logo"]["x"] + one["boxes"]["logo"]["w"] <= 0.94 + 1e-9 and one["boxes"]["logo"]["y"] + one["boxes"]["logo"]["h"] <= 0.65 + 1e-9
    two = plan[SIZE.format(2)]
    assert two["method"] == "regenerate" and two["model"] == "gemini_image3.1_flash"  # 4:1: moved to the model that draws it
    # The sentence asking for a headline in the picture is cut; the rest is kept.
    assert "headline" not in two["scene"] and "letters" not in two["scene"] and "The can stands on the wall." in two["scene"]
    assert two["product"] == {"anchor": "bottom-right", "scale": 0.4}
    # layout is not a method size 3 can run: the rule's; its model goes with it.
    three = plan[SIZE.format(3)]
    assert three["method"] == "extend" and three["model"] == "ideogram_4_5"
    assert job["director"]["rationale"] == "Three shapes, three answers."
    assert not h.providers["runway"].submits and job["cost"]["reserved"] == 0


def test_a_size_the_answer_left_out_gets_the_rules_and_a_model_not_on_the_sheet_goes():
    port = FakePort({"sizes": [{"sizeId": SIZE.format(1), "method": "regenerate", "model": "ideogram_4_6", "words": "Redrawn."}]})
    out = sizeplan.SizePlanner(port).plan({"input": {"resize": {"masterSize": {"w": 320, "h": 180}, "sizes": [a_size(1), a_size(2)]}}},
                                          None, {"regenerate": ["gemini_image3_pro"], "extend": ["ideogram_4_5"]})
    one, two = out["sizes"]
    assert one["model"] == "gemini_image3_pro"  # never a model the sheet does not have for the method
    assert two["method"] == "crop" and "house" in two["words"]


def test_an_agency_with_claude_off_gets_the_rules_and_its_words_are_said_not_used():
    h = paid_harness()
    port = FakePort()
    h.relay.planner = sizeplan.SizePlanner(port)
    token = h.as_person()
    h.limits("blue", allow={"claude": False, "makers": ["runway", "google", "ideogram"]})
    _, job = h.post_job(token, op="resize", expect=200, **plan_input(h, [a_size(1)], notes="make the sky pink"))
    assert job["state"] == "completed" and not port.calls and job["sizePlan"]["by"] == "rules"
    assert "not used" in job["sizePlan"]["sizes"][0]["words"]


def test_the_kill_switch_gives_the_rules():
    cfg_h = paid_harness()
    cfg_h.cfg["flags"]["artDirectorPlan"] = False
    port = FakePort()
    cfg_h.relay.planner = sizeplan.SizePlanner(port)
    token = cfg_h.as_person()
    _, job = cfg_h.post_job(token, op="resize", expect=200, **plan_input(cfg_h, [a_size(1)]))
    assert job["state"] == "completed" and not port.calls and job["director"]["model"] == "passthrough"


class SlowPort:
    """The port as it can run live: a timeout raises after spending."""

    model = vision_model = "eu.anthropic.claude-sonnet-5-5"

    def __init__(self, fail=True):
        self.timeout = 20.0
        self.fail = fail
        self.seen = []

    def call(self, purpose, system, payload, schema, *, usage, **kw):
        self.seen.append((self.timeout, kw.get("effort")))
        usage.input_tokens, usage.output_tokens = 9000, 400
        if self.fail:
            raise TimeoutError("too slow")
        return {"sizes": []}


def test_a_failed_plan_falls_back_to_the_rules_said_so_and_keeps_what_claude_spent():
    h = paid_harness()
    h.relay.planner = sizeplan.SizePlanner(SlowPort())
    token = h.as_person()
    _, job = h.post_job(token, op="resize", expect=200, **plan_input(h, [a_size(1), a_size(2, rule="regenerate")]))
    assert job["state"] == "completed" and job["director"]["model"] == "passthrough"
    assert job["director"]["rationale"].startswith("The planner could not answer (TimeoutError)")
    assert [p["method"] for p in job["sizePlan"]["sizes"]] == ["crop", "regenerate"]
    assert job["cost"].get("agentUsd", 0) > 0


def test_one_long_try_inside_the_lambda():
    port = SlowPort(fail=False)
    sizeplan.SizePlanner(port).plan({"input": {"resize": {"masterSize": {"w": 1, "h": 1}, "sizes": [a_size(1)]}}})
    assert port.seen == [(cutdowns.CUT_PLAN_S, "low")] and port.timeout == 20.0


def test_more_than_six_sizes_a_job_is_refused_and_one_image_goes_whatever_the_count():
    class StrictPort(FakePort):
        def call(self, purpose, system, payload, schema, **kw):
            assert len(kw.get("images") or []) <= 1 and len(payload["sizes"]) <= sizeplan.MAX_SIZES
            return super().call(purpose, system, payload, schema, **kw)

    h = paid_harness()
    h.relay.planner = sizeplan.SizePlanner(StrictPort())
    token = h.as_person()
    _, out = h.post_job(token, op="resize", expect=400, **plan_input(h, [a_size(i) for i in range(7)]))
    assert out["error"]["code"] == "invalid_input"
    _, job = h.post_job(token, op="resize", expect=200, **plan_input(h, [a_size(i) for i in range(6)]))
    assert job["state"] == "completed", job.get("error")


def test_redo_with_words_goes_to_the_planner_only():
    h = paid_harness()
    port = FakePort()
    h.relay.planner = sizeplan.SizePlanner(port)
    token = h.as_person()
    h.post_job(token, op="resize", expect=200, **plan_input(h, [a_size(2, 4800, 1200, rule="regenerate")], notes="put the can bigger, left"))
    assert port.calls[0]["payload"]["notes"] == {"sizeId": SIZE.format(2), "words": "put the can bigger, left"}


def test_the_planner_schema_is_one_the_port_accepts():
    schema = sizeplan.output_schema()
    assert schema["required"] == ["sizes"] and schema["additionalProperties"] is False
    item = schema["properties"]["sizes"]["items"]
    assert item["required"] == ["sizeId", "method", "words"] and set(item["properties"]["method"]["enum"]) == {"crop", "layout", "extend", "regenerate"}


def test_the_prompt_is_our_own_words_with_its_sources_listed():
    text = (sizeplan.PROMPTS / f"{sizeplan.PROMPT_VERSION}.md").read_text()
    head = text.split("-->")[0]
    for source in ("flux-image-best-practices", "MIT", "Apache-2.0", "X-Planner", "Agent Banana", "CC BY 4.0", "api.md"):
        assert source in head
    body = sizeplan.SizePlanner(FakePort()).system
    assert body.startswith("You plan") and "Wren" not in body and "Dex" not in body


# ── the scene words inside the fixed rules ─────────────────────────────────────
def test_scene_words_lose_every_sentence_that_asks_for_type():
    assert formats.scene_clause("Add the tagline 'Go far' at the top. A wide road at dawn.") == "A wide road at dawn."
    assert formats.scene_clause("A logo in the corner.") == ""
    assert formats.scene_clause(None) == ""
    words = formats.scene_words({"method": "regenerate", "scene": "A wide road at dawn", "product": {"anchor": "bottom-right", "scale": 0.4}})
    assert words == " At this shape: A wide road at dawn. Place the product in the lower right of the picture, about 40% of its height. No text, no letters, no logos."
    assert formats.scene_words({"method": "extend", "scene": "More sky"}).startswith(" In the new space: More sky.")
    assert formats.scene_words({"method": "regenerate"}) == ""


def test_a_planned_regenerate_sends_its_scene_inside_the_fixed_rules():
    h = paid_harness()
    token = h.as_person()
    inp = {"image": stored(h), "aspect": {"w": 4, "h": 1}, "delivery": {"width": 4800, "height": 1200},
           "resize": {"method": "regenerate", "masterSize": {"w": 320, "h": 180}, "scene": "The road runs far right. Big words on the sky.",
                      "product": {"anchor": "right", "scale": 0.5}}}
    h.post_job(token, op="resize", expect=200, **inp)
    (sent,) = h.providers["runway"].submits
    p = sent["prompt"]
    assert p.startswith(formats.REGENERATE_PROMPT.split("{")[0]) and "The road runs far right." in p
    assert "Big words" not in p and p.endswith("No text, no letters, no logos.")
    assert "Place the product in the right of the picture, about 50% of its height." in p
    assert json.dumps(sent).count("No text, no letters, no logos.") == 2


# ── models per shape (slice D) ─────────────────────────────────────────────────
def test_flash_is_a_resize_alternate_for_regenerate_and_the_planner_is_offered_it():
    h = paid_harness()
    models, ratios = h.relay._resize_models(h.relay.config(), {"claude": True, "makers": ["runway", "google", "ideogram"]})
    assert models["regenerate"] == ["gemini_image3_pro", "gemini_image3.1_flash"] and models["extend"] == ["ideogram_4_5"]
    assert "2048:512" in ratios["gemini_image3.1_flash"] and "2816:352" in ratios["gemini_image3.1_flash"]
    assert "2048:512" not in ratios["gemini_image3_pro"]
    # Ideogram off for the agency: extend is not offered at all.
    models, _ = h.relay._resize_models(h.relay.config(), {"claude": True, "makers": ["runway", "google"]})
    assert "extend" not in models


def post_pick(h, token, pick, expect, **inp):
    """A size job with the plan's model as its pick (web make.ts sendSize)."""
    req = job_request("resize", new_id("job"), **inp)
    req["modelChoice"] = pick
    return h.call("POST", "/jobs", req, token, expect=expect)


def regen_input(h, w, hh, **rz):
    return {"image": stored(h), "aspect": {"w": w, "h": hh}, "delivery": {"width": w, "height": hh},
            "resize": {"method": "regenerate", "masterSize": {"w": 320, "h": 180}, **rz}}


@pytest.mark.parametrize("w,hh,ratio", [(14400, 3600, "4096:1024"), (9359, 1200, "5632:704"), (1200, 9600, "704:5632")])
def test_a_4_1_or_8_1_regenerate_on_flash_is_drawn_at_its_ratio(w, hh, ratio):
    h = paid_harness()
    token = h.as_person()
    _, job = post_pick(h, token, {"provider": "runway", "model": "gemini_image3.1_flash"}, 200, **regen_input(h, w, hh))
    (sent,) = h.providers["runway"].submits
    assert job["model"] == "gemini_image3.1_flash"
    assert sent["ratio"] == ratio  # drawn at the size's own shape, not drawn narrower and cropped
    # With no model named (the rules, Claude off, an old web) the redraw goes to the model that draws the shape too
    # (owner, 2026-12-06); Gemini 3 Pro, named, still tops out about 2.3:1.
    h2 = paid_harness()
    t2 = h2.as_person()
    _, unnamed = h2.post_job(t2, op="resize", expect=200, **regen_input(h2, w, hh))
    (flash,) = h2.providers["runway"].submits
    assert unnamed["model"] == "gemini_image3.1_flash" and flash["ratio"] == ratio
    h3 = paid_harness()
    t3 = h3.as_person()
    post_pick(h3, t3, {"provider": "runway", "model": "gemini_image3_pro"}, 200, **regen_input(h3, w, hh))
    (pro,) = h3.providers["runway"].submits
    pw, ph = (int(x) for x in pro["ratio"].split(":"))
    assert max(pw / ph, ph / pw) < 2.5


def test_an_unnamed_redraw_near_the_masters_shape_stays_on_the_sheets_own_model():
    h = paid_harness()
    token = h.as_person()
    _, job = h.post_job(token, op="resize", expect=200, **regen_input(h, 1440, 1800))
    assert job["model"] == "gemini_image3_pro"  # Pro draws 4:5; Flash is not clearly closer


def test_claude_picking_pro_for_a_4_1_redraw_is_moved_to_the_model_that_draws_it():
    h = paid_harness()
    models, ratios = h.relay._resize_models(h.relay.config(), {"claude": True, "makers": ["runway", "google", "ideogram"]})
    wide, tall = a_size(1, 14400, 3600, rule="regenerate"), a_size(2, 1440, 1800, rule="regenerate")
    answer = {"sizes": [{"sizeId": SIZE.format(i), "method": "regenerate", "model": "gemini_image3_pro", "words": "Redrawn."} for i in (1, 2)]}
    one, two = sizeplan.settle([wide, tall], answer, models, ratios)
    assert one["model"] == "gemini_image3.1_flash"  # 4:1: Pro would draw ~2.3:1 and crop
    assert two["model"] == "gemini_image3_pro"  # 4:5: Pro draws it; Claude's pick stands


def test_a_pick_that_is_not_a_model_of_the_sizes_method_is_refused_before_any_spend():
    h = paid_harness()
    token = h.as_person()
    inp = regen_input(h, 1440, 1800)
    inp["resize"]["method"] = "extend"
    _, out = post_pick(h, token, {"provider": "runway", "model": "gemini_image3.1_flash"}, 400, **inp)
    assert out["error"]["code"] == "invalid_input" and "extend" in out["error"]["message"]
    assert not h.providers["runway"].submits and h.store.counters("spend").get("usd", 0) == 0
    _, out = post_pick(h, token, {"provider": "runway", "model": "ideogram_4_5"}, 400, **regen_input(h, 1440, 1800))
    assert out["error"]["code"] == "invalid_input"


def test_the_directors_ratio_copies_agree_with_the_sheet():
    from director.director import FLASH_RATIOS, PRO_RATIOS
    from providers import load_sheet
    sheet = load_sheet("runway")
    tables = {"gemini_image3.1_flash": FLASH_RATIOS, "gemini_image3_pro": PRO_RATIOS}
    for model, table in tables.items():
        on_sheet = {r["ratio"] for r in sheet["models"][model]["ratios"] if r["ratio"] != "auto"}
        assert on_sheet == set(table), model
    # Every Gemini a resize may run on has its copy in the director.
    for alt in sheet["ops"]["resize"]["alternates"]:
        if alt["model"].startswith("gemini"):
            assert alt["model"] in tables
