"""The size planner's choice, context and model cards (features/art-director.clan, owner 2026-12-06, decisions A, B, C).

A: the planner a person picks for a set (input.resize.planner: opus or fable) is carried to the call and mapped to a model
through config (an allow-list; anything else refused before a call); every Fable call names the Bedrock project
(X-Amzn-Bedrock-ProjectIdentifier); a Fable call that fails is made again on Opus with a plain note (or, with no time
left, the rules, said plainly), and every call's cost is booked at its own model's price.
B: the planner sees the brief's whole spine, the brand, the linked notes and documents within the op's budget, and the
linked reference pictures (at most four, small, labelled, after the master) for its eyes only.
C: the cards of the job's own models (contracts/image-model-guide.json) and the playbook reach the planner; a card may
wrap its model's redraw. Nothing here calls a model or a provider."""

from __future__ import annotations

import base64
import io
import json
from pathlib import Path

import pytest
from PIL import Image

import agent_cost
import formats
import job_context
import sizeplan
from conftest import CDN, asset
from test_size_plan import SIZE, FakePort, _png, a_size, paid_harness, plan_input, stored

REPO = Path(__file__).resolve().parents[3]
FABLE_PRICE = agent_cost.DEFAULT_PRICES["claude-fable-5-2"]
OPUS_PRICE = agent_cost.DEFAULT_PRICES["claude-opus-5-5"]


class CountingPort(FakePort):
    """The fake port, with tokens reported per call and a model that may fail."""

    def __init__(self, fail_models=(), answer=None, tokens=(10_000, 1_000)):
        super().__init__(answer)
        self.fail_models = fail_models
        self.tokens = tokens

    def call(self, purpose, system, payload, schema, *, usage, **kw):
        self.calls.append({"purpose": purpose, "system": system, "payload": payload, "images": kw.get("images"), "kw": kw})
        usage.input_tokens, usage.output_tokens = self.tokens
        if kw.get("model") in self.fail_models:
            raise TimeoutError("Fable did not answer")
        self.calls.pop()
        return super().call(purpose, system, payload, schema, **kw)


# ── A: the choice, carried and mapped ───────────────────────────────────────────────────────────────────────────────

def test_the_choice_maps_to_a_model_through_config_and_nothing_else_is_a_planner():
    assert sizeplan.planner_route("opus") == {"planner": "opus", "model": "eu.anthropic.claude-opus-5-5", "effort": "medium", "headers": {}}
    fable = sizeplan.planner_route("fable")
    assert fable == {"planner": "fable", "model": "global.anthropic.claude-fable-5-2", "effort": "medium",
                     "headers": {"X-Amzn-Bedrock-ProjectIdentifier": "proj_eu6ovs7konpcx6hbbxir"}}
    # Config may change a planner's model, its effort and the project, and name the agency's default, never add one.
    cfg = {"sizePlanner": "fable", "fableModel": "global.anthropic.claude-fable-5-3", "fableProject": "proj_other1",
           "sizePlanModel": "eu.anthropic.claude-test", "sizePlanEffort": "high"}
    assert sizeplan.planner_route(None, cfg)["model"] == "global.anthropic.claude-fable-5-3"
    assert sizeplan.planner_route(None, cfg)["headers"] == {"X-Amzn-Bedrock-ProjectIdentifier": "proj_other1"}
    assert sizeplan.planner_route("opus", cfg) == {"planner": "opus", "model": "eu.anthropic.claude-test", "effort": "high", "headers": {}}
    assert sizeplan.planner_route(None, None)["planner"] == "opus"
    for bad in ("gpt", "Opus", "sonnet", "eu.anthropic.claude-opus-5-5"):
        with pytest.raises(sizeplan.UnknownPlanner):
            sizeplan.planner_route(bad)
    with pytest.raises(sizeplan.UnknownPlanner):
        sizeplan.planner_route(None, {"sizePlanner": "haiku"})


def test_an_unknown_planner_is_refused_before_any_call():
    h = paid_harness()
    port = CountingPort()
    h.relay.planner = sizeplan.SizePlanner(port)
    token = h.as_person()
    _, out = h.post_job(token, op="resize", expect=400, **plan_input(h, [a_size(1)], planner="gpt"))
    assert out["error"]["code"] == "invalid_input"
    # A config default that is not a planner is refused too (the request itself is valid), still with no call.
    h.cfg["director"] = {**(h.cfg.get("director") or {}), "sizePlanner": "haiku"}
    _, job = h.post_job(token, op="resize", expect=200, **plan_input(h, [a_size(1)]))
    assert job["state"] == "failed" and job["error"]["code"] == "invalid_input" and "haiku" in job["error"]["message"]
    assert not port.calls


def test_the_chosen_planner_is_carried_to_the_call_and_fable_names_the_bedrock_project():
    h = paid_harness()
    port = CountingPort()
    h.relay.planner = sizeplan.SizePlanner(port)
    token = h.as_person()
    _, job = h.post_job(token, op="resize", expect=200, **plan_input(h, [a_size(1), a_size(2, 4800, 1200, rule="regenerate")], planner="fable"))
    assert job["state"] == "completed", job.get("error")
    kw = port.calls[0]["kw"]
    assert kw["model"] == "global.anthropic.claude-fable-5-2" and kw["effort"] == "medium"
    assert kw["headers"] == {"X-Amzn-Bedrock-ProjectIdentifier": "proj_eu6ovs7konpcx6hbbxir"}
    assert job["sizePlan"]["planner"] == {"asked": "fable", "used": "fable"}
    assert job["director"]["model"] == "global.anthropic.claude-fable-5-2"
    # Two sizes, two calls (one per size, UAT 2026-12-07), each booked.
    assert job["cost"]["agentUsd"] == pytest.approx(2 * (10_000 * FABLE_PRICE["inputPerMTok"] + 1_000 * FABLE_PRICE["outputPerMTok"]) / 1e6)
    # Opus sends no project header; the set's choice wins over the agency's default.
    h.cfg["director"] = {**(h.cfg.get("director") or {}), "sizePlanner": "fable"}
    _, job = h.post_job(token, op="resize", expect=200, **plan_input(h, [a_size(1)], planner="opus"))
    assert port.calls[2]["kw"]["model"] == "eu.anthropic.claude-opus-5-5" and "headers" not in port.calls[2]["kw"]
    assert job["sizePlan"]["planner"] == {"asked": "opus", "used": "opus"}
    # No choice on the set: the agency's default.
    _, job = h.post_job(token, op="resize", expect=200, **plan_input(h, [a_size(1)]))
    assert port.calls[3]["kw"]["model"] == "global.anthropic.claude-fable-5-2" and job["sizePlan"]["planner"]["asked"] == "fable"


def test_the_project_header_reaches_the_wire_as_extra_headers():
    """The director wire turns a call's headers into the SDK's extra_headers (the Bedrock request's own headers)."""
    from director.model import AnthropicWire, ModelPort, Usage

    class Messages:
        def __init__(self):
            self.kwargs = None

        def create(self, **kw):
            self.kwargs = kw

            class R:
                stop_reason = "end_turn"
                content = [type("B", (), {"type": "text", "text": json.dumps({"sizes": []})})()]
                usage = type("U", (), {"input_tokens": 5, "output_tokens": 2, "cache_read_input_tokens": 0,
                                       "cache_creation_input_tokens": 0})()
            return R()

    client = type("C", (), {})()
    client.messages = Messages()
    port = ModelPort(AnthropicWire(client, "bedrock"), "eu.anthropic.claude-opus-5-5", timeout=10.0)
    route = sizeplan.planner_route("fable")
    port.call("size_plan", "plan", {"x": 1}, {"type": "object"}, usage=Usage(), attribution="t", model=route["model"],
              effort=route["effort"], headers=route["headers"])
    assert client.messages.kwargs["model"] == "global.anthropic.claude-fable-5-2"
    assert client.messages.kwargs["extra_headers"] == {"X-Amzn-Bedrock-ProjectIdentifier": "proj_eu6ovs7konpcx6hbbxir"}


def test_a_failed_fable_call_is_made_again_on_opus_said_plainly_and_both_are_booked():
    h = paid_harness()
    port = CountingPort(fail_models=("global.anthropic.claude-fable-5-2",))
    h.relay.planner = sizeplan.SizePlanner(port)
    token = h.as_person()
    _, job = h.post_job(token, op="resize", expect=200, **plan_input(h, [a_size(1), a_size(2, 4800, 1200, rule="regenerate")], planner="fable"))
    assert job["state"] == "completed", job.get("error")
    # One call per size: each size's Fable call, then the same size asked again on Opus.
    assert sorted(c["kw"]["model"] for c in port.calls) == ["eu.anthropic.claude-opus-5-5"] * 2 + ["global.anthropic.claude-fable-5-2"] * 2
    for sid in (SIZE.format(1), SIZE.format(2)):
        fable, opus = sorted((c for c in port.calls if c["payload"]["sizes"][0]["sizeId"] == sid), key=lambda c: "opus" in c["kw"]["model"])
        assert opus["payload"] == fable["payload"]  # the same plan asked again
        assert "headers" not in opus["kw"]  # the Opus call names no Fable project
    plan = job["sizePlan"]
    assert plan["by"] == "claude" and plan["planner"]["asked"] == "fable" and plan["planner"]["used"] == "opus"
    assert "Fable 5.2 could not answer" in plan["planner"]["note"]
    assert all("Planned on Opus 5.5: Fable 5.2 could not answer" in p["words"] for p in plan["sizes"])
    assert job["director"]["model"] == "eu.anthropic.claude-opus-5-5"
    assert job["director"]["rationale"].startswith("Planned on Opus 5.5")
    fable = (10_000 * FABLE_PRICE["inputPerMTok"] + 1_000 * FABLE_PRICE["outputPerMTok"]) / 1e6
    opus = (10_000 * OPUS_PRICE["inputPerMTok"] + 1_000 * OPUS_PRICE["outputPerMTok"]) / 1e6
    assert job["cost"]["agentUsd"] == pytest.approx(2 * (fable + opus))


def test_a_fable_failure_with_no_time_left_goes_to_the_rules_and_says_so():
    class Clock:
        def __init__(self):
            self.t = 0.0

        def __call__(self):
            return self.t

    clock = Clock()

    class LatePort(CountingPort):
        def call(self, purpose, system, payload, schema, *, usage, **kw):
            clock.t += 45.0  # the Fable call ran to its timeout
            return super().call(purpose, system, payload, schema, usage=usage, **kw)

    h = paid_harness()
    port = LatePort(fail_models=("global.anthropic.claude-fable-5-2",))
    h.relay.planner = sizeplan.SizePlanner(port, clock=clock)
    token = h.as_person()
    _, job = h.post_job(token, op="resize", expect=200, **plan_input(h, [a_size(1), a_size(2, rule="regenerate")], planner="fable"))
    assert job["state"] == "completed", job.get("error")
    plan = job["sizePlan"]
    assert plan["by"] == "rules" and plan["planner"]["asked"] == "fable" and "used" not in plan["planner"]
    assert all("Fable 5.2 could not answer" in p["words"] and "house rules" in p["words"] for p in plan["sizes"])
    assert job["director"]["model"] == "passthrough"
    assert job["cost"]["agentUsd"] == pytest.approx(2 * (10_000 * FABLE_PRICE["inputPerMTok"] + 1_000 * FABLE_PRICE["outputPerMTok"]) / 1e6)


def test_fable_has_a_price_row():
    assert agent_cost.price("global.anthropic.claude-fable-5-2") == {"inputPerMTok": 8.0, "outputPerMTok": 40.0}
    assert agent_cost.price("eu.anthropic.claude-opus-5-5") == {"inputPerMTok": 4.0, "outputPerMTok": 20.0}


# ── B: what is linked to the set reaches the planner ────────────────────────────────────────────────────────────────

SPINE = {"insight": "Mornings are a scramble.", "proposition": "First light, first sip.", "audience": "Commuters, 25-40.",
         "tone": "Warm, quick, a little wry.", "feel": "Ready for the day.", "mandatories": ["Show the can"],
         "donts": ["Don't show alcohol"], "format": "Stills across social and outdoor."}


def _picture(h, n, w=1600, h_px=1200):
    a = asset(n)
    out = io.BytesIO()
    Image.new("RGB", (w, h_px), (200, 100, 50)).save(out, format="PNG")
    h.blobs.put(f"in/{a['sha256']}", out.getvalue(), "image/png")
    return a


def test_the_planner_sees_the_whole_brief_the_brand_the_notes_documents_and_linked_pictures():
    h = paid_harness()
    port = CountingPort()
    h.relay.planner = sizeplan.SizePlanner(port)
    token = h.as_person()
    pictures = [{"asset": _picture(h, 20 + i), "role": role, "label": f"@ref_{i}"} for i, role in
                enumerate(["product", "location", "style", "lighting"])]
    context = [
        {"kind": "brand_rule", "title": "Zero · rule", "text": "Tone: calm and bright"},
        {"kind": "brand_rule", "title": "Zero · rule", "text": "Logo: the dark mark, bottom right, clear space one cap height"},
        {"kind": "palette", "title": "Zero · colours", "text": "Accents: Navy #0A1F44, Sand #E8DCC4"},
        {"kind": "typography", "title": "Zero · type", "text": "Inter Bold (headlines)"},
        {"kind": "note", "title": "Note", "text": "Keep the morning light; no city skyline."},
        {"kind": "document", "title": "Media plan", "text": "Six sheets at bus stops near stations."},
    ]
    _, job = h.post_job(token, op="resize", expect=200, brief={"title": "First Light", "spine": SPINE}, context=context,
                        **plan_input(h, [a_size(1), a_size(2, rule="regenerate")], pictures=pictures))
    assert job["state"] == "completed", job.get("error")
    call = port.calls[0]
    sent = call["payload"]
    # The whole spine (decision B), not just the mandatories, don'ts and proposition.
    assert sent["brief"]["spine"] == SPINE
    assert [c["kind"] for c in sent["context"]] == ["brand_rule", "brand_rule", "palette", "typography", "note", "document"]
    assert "Logo: the dark mark" in sent["context"][1]["text"]
    # The master first (768 px), then the four linked pictures, each at most 512 px, labelled by place, role and name.
    images = call["images"]
    assert len(images) == 5
    sides = [max(Image.open(io.BytesIO(base64.b64decode(im["data"]))).size) for im in images]
    assert all(s <= sizeplan.PICTURE_PX for s in sides[1:])
    assert sent["master"]["picture"] == 1
    assert sent["pictures"] == [{"picture": 2, "role": "product", "label": "ref_0"}, {"picture": 3, "role": "location", "label": "ref_1"},
                                {"picture": 4, "role": "style", "label": "ref_2"}, {"picture": 5, "role": "lighting", "label": "ref_3"}]
    # The pictures are the planner's only: the plan carries nothing of them to the image model.
    assert "pictures" not in json.dumps(job["sizePlan"])


def test_the_planner_context_stays_within_its_budget_and_pictures_are_capped():
    assert job_context.BUDGET["resize"][0] == 2400
    longest = [{"kind": k, "title": "T" * 200, "text": "word " * 800} for k in ("brand_rule", "palette", "typography", "note", "document")] * 3
    cut = job_context.for_op("resize", {"context": longest})["context"]
    assert sum(len(c.get("title", "")) + len(c["text"]) for c in cut) <= 2400
    port = CountingPort()
    planner = sizeplan.SizePlanner(port)
    pics = [{"asset": {"sha256": "sha256:" + "a" * 64, "url": f"{CDN}/in/p{i}", "mime": "image/png"}, "role": "style"} for i in range(4)]
    req = {"input": {"image": {"url": f"{CDN}/in/master"}, "resize": {"masterSize": {"w": 320, "h": 180}, "sizes": [a_size(1)], "pictures": pics + pics}}}
    planner.plan(req, lambda _url: _png(2000, 1000))
    assert len(port.calls[0]["images"]) == 1 + sizeplan.PICTURES_MAX
    # A picture that cannot be read is left out; the plan goes on.
    port2 = CountingPort()
    sizeplan.SizePlanner(port2).plan(req, lambda url: _png() if url.endswith("master") else b"not a picture")
    assert len(port2.calls[0]["images"]) == 1 and "pictures" not in port2.calls[0]["payload"]


# ── C: the model cards and the playbook ─────────────────────────────────────────────────────────────────────────────

def test_only_the_jobs_models_cards_are_sent_without_their_sources_and_the_playbook_is_in_the_system_prompt():
    port = CountingPort()
    planner = sizeplan.SizePlanner(port)
    req = {"input": {"resize": {"masterSize": {"w": 1, "h": 1}, "sizes": [a_size(1, methods=("regenerate",), rule="regenerate")]}}}
    planner.plan(req, None, {"regenerate": ["gemini_image3_pro", "seedream5.5"], "extend": ["ideogram_4_5"]})
    call = port.calls[0]
    guide = call["payload"]["modelGuide"]
    assert sorted(guide) == ["gemini_image3_pro", "seedream5.5"]  # not the extend model: this size cannot extend
    assert guide["seedream5.5"]["references"]["master"] == "Figure 1" and "sources" not in guide["seedream5.5"]
    assert "wrap" not in guide["gemini_image3_pro"]
    assert "## Playbook: write the scene for the model that draws it" in call["system"] and "Seed:" not in call["system"]
    # A crop-only job offers no model, so it carries no card.
    port2 = CountingPort()
    sizeplan.SizePlanner(port2).plan({"input": {"resize": {"masterSize": {"w": 1, "h": 1}, "sizes": [a_size(1, methods=("crop",))]}}},
                                     None, {"regenerate": ["gemini_image3_pro"]})
    assert "modelGuide" not in port2.calls[0]["payload"]


def test_the_model_notes_come_from_the_guide():
    guide = json.loads((REPO / "production-tool" / "contracts" / "image-model-guide.json").read_text())
    assert sizeplan.MODEL_NOTES == {m: c["about"] for m, c in guide["models"].items()}
    assert "broke the product" in sizeplan.MODEL_NOTES["gemini_image3.1_flash"]


def test_each_model_is_wrapped_in_its_own_words():
    """The model research of 2026-12-06, in the cards: Gemini and Nano Banana name the master "@master (the first
    image)" (tags may not reach the model) and say what is there, not "no text"; GPT Image gets a spec with
    Constraints and plain negatives; Seedream plain sentences; Ideogram's extend says what the new area holds."""
    shape = formats.shape_words(4800, 1200)
    for m in ("gemini_image3_pro", "nano_banana_2.1", "gemini_image3.1_flash"):
        p = formats.regenerate_prompt(m, shape)
        assert "@master (the first image)" in p and shape in p and "no text" not in p.lower(), m
        assert "unlettered" in formats.no_type(m)
    gpt = formats.regenerate_prompt("gpt_image_2_6_sunburst", shape)
    assert gpt.startswith("Scene: @master") and "Constraints:" in gpt and "No extra text" in gpt
    assert "Figure" not in formats.regenerate_prompt("seedream5.5", shape) and "Do not add any words" in formats.regenerate_prompt("seedream5.5", shape)
    ext = formats.extend_prompt("ideogram_4_5")
    assert "no text" not in ext.lower() and formats.no_type("ideogram_4_5") == ""
    assert formats.scene_words({"method": "extend", "scene": "Sky continues left."}, "ideogram_4_5") == " In the new space: Sky continues left."
    # A model with no card keeps the house's words.
    assert formats.regenerate_prompt("muse_image", shape) == formats.REGENERATE_PROMPT.format(shape=shape)
    assert formats.extend_prompt(None) == formats.EXTEND_PROMPT and formats.no_type("muse_image") == formats.NO_TYPE
    # The provider then names the master in the model's own way.
    from providers.tags import rewrite_tags
    assert rewrite_tags(gpt, ["master"], "order_image").startswith("Scene: the first image drawn again")
    assert "Figure 1" in rewrite_tags(formats.regenerate_prompt("seedream5.5", shape), ["master"], "order_figure")


def test_a_card_may_wrap_its_models_redraw(monkeypatch):
    shape = formats.shape_words(1920, 480)
    guide = {"version": "t", "models": {"seedream5.5": {"label": "Seedream 5.5", "kind": "redraw", "about": "x",
             "references": {"syntax": "order_figure", "master": "Figure 1"},
             "wrap": {"regenerate": "Redraw @master for a {shape} format as one scene. No text."}}}}
    monkeypatch.setattr(sizeplan, "model_guide", lambda: guide)
    assert formats.regenerate_prompt("seedream5.5", shape) == f"Redraw @master for a {shape} format as one scene. No text."
    assert formats.regenerate_prompt("gemini_image3_pro", shape) == formats.REGENERATE_PROMPT.format(shape=shape)
    assert formats.regenerate_prompt("seedream5.5", shape, sketch=True) == formats.REGENERATE_SKETCH_PROMPT.format(shape=shape)


def test_the_relay_bundles_the_guide():
    workflow = (REPO / ".github" / "workflows" / "deploy-production-tool.yml").read_text()
    assert 'cp production-tool/contracts/image-model-guide.json "$build/pkg/contracts/"' in workflow


# ── the sheet against the research (2026-12-06) ─────────────────────────────────────────────────────────────────────

def test_seedream_4k_is_never_offered_and_gpt_shapes_are_read_from_the_ratio_not_the_price_column():
    """Seedream 5.5 lists 4K sizes with no published price: the planner is offered its 1K-2K shapes only. GPT Image's
    aspect field is the price page's column (a landscape 1920:1088 is priced in the 9:16 column), never the shape: the
    planner reads the shape from the ratio itself."""
    from providers.types import load_sheet

    sheet = load_sheet("runway")
    seedream = sizeplan.sheet_ratios(sheet, "seedream5.5")
    tiers = {r["ratio"]: r.get("tier") for r in sheet["models"]["seedream5.5"]["ratios"]}
    assert seedream and all(tiers[r] in ("1K", "1.5K", "2K") for r in seedream)
    assert any(t == "4K" for t in tiers.values())  # still on the sheet (Runway's schema), never offered
    wide = sizeplan.fit(sizeplan.sheet_ratios(sheet, "gpt_image_2_6_sunburst"), {"width": 1920, "height": 1080})
    assert wide["ratio"] in ("1920:1088", "2560:1440") and wide["cropped"] < 0.02
    tall = sizeplan.fit(sizeplan.sheet_ratios(sheet, "gpt_image_2_6_sunburst"), {"width": 1080, "height": 1920})
    assert tall["ratio"] in ("1088:1920", "1440:2560")


def test_ideogram_reads_its_pictures_by_order_on_the_resize_sheet_and_in_its_card():
    from providers.types import load_sheet
    from providers.types import effective_sheet

    sheet = load_sheet("runway")
    assert effective_sheet(sheet, "resize", "ideogram_4_5")["tagSyntax"] == "order_image"
    assert effective_sheet(sheet, "resize", "gemini_image3_pro")["tagSyntax"] == "at_tag"
    assert sizeplan.card_for("ideogram_4_5")["references"] == {
        "syntax": "order_image", "master": "the first image",
        "note": "No tags: the first picture is the one edited; any other is named by its place."}
    # The layer splitter is on the sheet for the delayer op only (features/delayering.clan): never offered to the planner.
    assert sizeplan.card_for("seedream5.5_layers")["kind"] == "layers"
    assert "seedream5.5_layers" not in json.dumps(sheet["ops"]["resize"])
    assert sheet["ops"]["delayer"]["model"] == "seedream5.5_layers"
