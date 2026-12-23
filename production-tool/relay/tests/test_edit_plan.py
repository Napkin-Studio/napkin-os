"""The edit planner (features/claude-layer.clan, item 11, lane C): one call plans two or more masks as one pass or as
steps, and the relay settles the answer: models only from the offered lists, every mask in exactly one step, prompts
cut to each model's limit, refs only the job's own. No model offered, or the call failed: the passthrough's steps, said
so. A scripted fake port; no model is called."""

from __future__ import annotations

import base64
import io

import pytest
from PIL import Image

import editplan
from director import new_id
from editplan import EditPlanner, PassthroughEditPlanner, settle

CDN = "https://cdn.test/in"
MODELS = {"whole": ["gemini_image3_pro"], "masked": ["ideogram_4_5"]}


def _png(img: Image.Image) -> bytes:
    out = io.BytesIO()
    img.save(out, "PNG")
    return out.getvalue()


def _asset(name: str) -> dict:
    return {"sha256": "sha256:" + format(abs(hash(name)) % (16 ** 12), "x").rjust(64, "0"), "url": f"{CDN}/{name}.png", "mime": "image/png"}


SIZE = (1200, 800)
BOXES = {1: (100, 100, 300, 300), 2: (700, 400, 900, 600), 3: (500, 100, 600, 200)}


def store() -> dict[str, bytes]:
    files = {f"{CDN}/picture.png": _png(Image.new("RGB", SIZE, (128, 128, 128))),
             f"{CDN}/product.png": _png(Image.new("RGB", (400, 400), (10, 10, 200)))}
    for n, box in BOXES.items():
        m = Image.new("L", SIZE, 0)
        m.paste(255, box)
        files[f"{CDN}/mask{n}.png"] = _png(m)
    return files


def plan_req(masks=(1, 2), texts=None, removes=(), refs=True) -> dict:
    texts = texts or {1: "a red wool scarf", 2: "a steaming white cup", 3: "a blank sign"}
    items = []
    for n in masks:
        x0, y0, x1, y1 = BOXES[n]
        m = {"n": n, "mask": _asset(f"mask{n}"), "region": {"x": x0 / SIZE[0], "y": y0 / SIZE[1], "w": (x1 - x0) / SIZE[0], "h": (y1 - y0) / SIZE[1]}}
        if n in removes:
            m["remove"] = True
        else:
            m["text"] = texts[n]
        items.append(m)
    inp = {"image": _asset("picture"), "aspect": {"w": 3, "h": 2}, "editPlan": {"step": "plan", "masks": items}}
    if refs:
        inp["refs"] = [{"name": "lumen_can", "role": "product", "asset": _asset("product")}]
    return {"op": "region_edit", "jobId": new_id("job"), "input": inp}


class Port:
    """The model port's call(): records what it was asked, answers with a fixture (or raises one)."""

    timeout = 20.0

    def __init__(self, answer):
        self.answer, self.calls = answer, []

    def call(self, purpose, system, payload, schema, *, usage, **kw):
        self.calls.append({"purpose": purpose, "system": system, "payload": payload, "schema": schema, **kw})
        usage.add(2000, 300)
        if isinstance(self.answer, Exception):
            raise self.answer
        return self.answer


def fetch_from(files):
    return lambda url: files[url]


# ── settling an answer ──────────────────────────────────────────────────────

def test_a_one_pass_answer_settles_on_an_offered_whole_picture_model():
    req = plan_req()
    plan, said = settle(req, {"mode": "one_pass", "model": "gemini_image3_pro", "prompt": "Evening light. " * 10,
                              "words": "One pass: the light changes everywhere."}, MODELS)
    assert plan == {"mode": "one_pass", "by": "claude", "model": "gemini_image3_pro", "prompt": ("Evening light. " * 10).strip(),
                    "words": "One pass: the light changes everywhere."}
    assert said == []


def test_a_model_outside_the_lists_falls_back_to_the_first_offered():
    req = plan_req()
    plan, said = settle(req, {"mode": "one_pass", "model": "ideogram_4_5", "prompt": "p", "words": "w"}, MODELS)
    assert plan["model"] == "gemini_image3_pro" and "not offered" in said[0]
    plan, said = settle(req, {"mode": "steps", "words": "w", "steps": [
        {"masks": [1, 2], "model": "gpt_image_2_6_sunburst", "prompt": "both"}]}, MODELS)
    assert plan["steps"][0]["model"] == "ideogram_4_5" and "not offered for a masked change" in said[0]


def test_steps_settle_every_mask_once_and_a_missing_mask_is_appended_with_the_persons_words():
    req = plan_req(masks=(1, 2, 3), removes=(3,))
    plan, said = settle(req, {"mode": "steps", "words": "Two steps.", "steps": [
        {"masks": [3], "model": "ideogram_4_5", "prompt": "The plaster wall continues, cream and smooth."},
        {"masks": [1, 3, 9], "model": "ideogram_4_5", "prompt": "A red wool scarf knotted at the throat.", "refs": ["lumen_can", "ghost"]}]},
        MODELS)
    assert [s["masks"] for s in plan["steps"]] == [[3], [1], [2]]
    assert [s["n"] for s in plan["steps"]] == [1, 2, 3]
    assert plan["steps"][0]["remove"] is True and "remove" not in plan["steps"][1]
    assert plan["steps"][1]["refs"] == ["lumen_can"]  # only the job's own refs
    assert plan["steps"][2] == {"n": 3, "masks": [2], "model": "ideogram_4_5", "prompt": "a steaming white cup"}
    assert "Mask 2 was left out of the plan" in said[0]


def test_prompts_are_cut_to_the_models_prompt_max_and_words_at_a_sentence():
    req = plan_req()
    long = "A red wool scarf with a fine cable knit. " * 400   # about 16,400 characters
    plan, _ = settle(req, {"mode": "steps", "words": "Done in two steps. " * 60, "steps": [
        {"masks": [1], "model": "ideogram_4_5", "prompt": long[:10000]},
        {"masks": [2], "model": "ideogram_4_5", "prompt": "cup"}]}, MODELS)
    assert len(plan["steps"][0]["prompt"]) <= 10000  # Ideogram 4.5's promptMax on the sheet
    assert len(plan["words"]) <= 600 and plan["words"].endswith(".")
    one, _ = settle(req, {"mode": "one_pass", "model": "gemini_image3_pro", "prompt": long[:10000], "words": "w"}, MODELS)
    assert len(one["prompt"]) <= 5500  # Gemini 3 Pro's promptMax
    given = {"whole": [{"model": "gemini_image3_pro", "promptMax": 40}], "masked": []}
    assert len(settle(req, {"mode": "one_pass", "model": "gemini_image3_pro", "prompt": long[:10000], "words": "w"}, given)[0]["prompt"]) <= 40


def test_one_pass_with_no_whole_picture_model_becomes_the_persons_steps():
    req = plan_req()
    plan, said = settle(req, {"mode": "one_pass", "model": "gemini_image3_pro", "prompt": "p", "words": "w"}, {"whole": [], "masked": ["ideogram_4_5"]})
    assert plan["mode"] == "steps" and [s["prompt"] for s in plan["steps"]] == ["a red wool scarf", "a steaming white cup"]
    assert "One pass was not possible" in said[0]


def test_every_settled_plan_is_a_valid_job_edit_plan():
    from contracts import Contracts

    c = Contracts()
    req = plan_req(masks=(1, 2, 3), removes=(2,))
    for answer in ({"mode": "one_pass", "model": "gemini_image3_pro", "prompt": "p", "words": "w"},
                   {"mode": "steps", "words": "w", "steps": [{"masks": [1, 2], "model": "ideogram_4_5", "prompt": "p", "refs": ["lumen_can"]}]},
                   {"mode": "steps", "words": "", "steps": []}):
        plan, _ = settle(req, answer, MODELS)
        assert c.errors("relay-api.schema.json#/$defs/Job/properties/editPlan", plan) == [], (answer, plan)
    out = PassthroughEditPlanner().plan(req, models=MODELS)
    assert c.errors("relay-api.schema.json#/$defs/Job/properties/editPlan", out["editPlan"]) == []


# ── the call ─────────────────────────────────────────────────────────────────

STEPS = {"mode": "steps", "words": "Two steps: the scarf, then the cup.", "rationale": "Separate areas.", "steps": [
    {"masks": [1], "model": "ideogram_4_5", "prompt": "A red wool scarf knotted at the throat."},
    {"masks": [2], "model": "ideogram_4_5", "prompt": "A steaming white cup on the table.", "refs": ["lumen_can"]}]}


def test_claude_sees_the_numbered_picture_the_refs_the_words_and_the_offered_models_cards():
    port = Port(STEPS)
    out = EditPlanner(port, model=lambda: "eu.anthropic.claude-opus-5-5").plan(plan_req(), fetch_from(store()), models=MODELS, effort="low")
    [call] = port.calls
    assert call["purpose"] == "edit_plan" and call["model"] == "eu.anthropic.claude-opus-5-5"
    assert call["effort"] == "low" and call["max_tokens"] == 10000 and call["vision"] is True
    images = call["images"]
    assert len(images) == 2  # the outlined picture, then the product
    first = Image.open(io.BytesIO(base64.b64decode(images[0]["data"]))).convert("RGB")
    assert max(first.size) == 768
    assert first.getpixel((round(100 * 0.64) + 1, round(200 * 0.64)))[0] > 180  # mask 1's red outline
    p = call["payload"]
    assert p["picture"] == 1
    assert p["masks"] == [{"n": 1, "colour": "red", "region": plan_req()["input"]["editPlan"]["masks"][0]["region"], "text": "a red wool scarf"},
                          {"n": 2, "colour": "blue", "region": plan_req()["input"]["editPlan"]["masks"][1]["region"], "text": "a steaming white cup"}]
    assert p["refs"] == [{"picture": 2, "role": "product", "label": "lumen_can"}] and p["refNames"] == ["lumen_can"]
    assert p["models"] == {"whole": [{"model": "gemini_image3_pro", "label": "Gemini 3 Pro", "promptMax": 5500}],
                           "masked": [{"model": "ideogram_4_5", "label": "Ideogram 4.5", "promptMax": 10000}]}
    assert set(p["modelGuide"]) == {"gemini_image3_pro", "ideogram_4_5"} and "sources" not in p["modelGuide"]["ideogram_4_5"]
    assert "edit_plan.v1" in call["system"] and "## Playbook" in call["system"] and "<!--" not in call["system"]
    assert out["editPlan"]["mode"] == "steps" and out["editPlan"]["by"] == "claude"
    assert out["_usage"] == {"input_tokens": 2000, "output_tokens": 300} and out["_model"] == "eu.anthropic.claude-opus-5-5"
    assert out["rationale"] == "Separate areas."


def test_the_brief_and_the_context_are_cut_to_the_edit_plan_budgets():
    import job_context

    port = Port(STEPS)
    req = plan_req()
    req["input"]["context"] = [{"kind": "brand_rule", "title": "Tone", "text": "T" * 900},
                               {"kind": "imagery", "title": "Imagery", "text": "Don't: alcohol."},
                               {"kind": "note", "title": "Review flag", "text": "The cup reads as a beer glass."}]
    EditPlanner(port).plan(req, fetch_from(store()), models=MODELS)
    ctx = port.calls[0]["payload"]["context"]
    assert [c["kind"] for c in ctx][:2] == ["note", "imagery"]
    assert sum(len(c.get("title", "")) + len(c["text"]) for c in ctx) <= job_context.BUDGET["edit_plan"][0]


def test_a_picture_that_does_not_load_plans_from_the_words():
    files = store()
    del files[f"{CDN}/picture.png"]
    port = Port(STEPS)
    EditPlanner(port).plan(plan_req(refs=False), fetch_from(files), models=MODELS)
    assert port.calls[0]["payload"]["picture"] is None and not port.calls[0].get("images")


def test_a_failed_call_gives_the_passthrough_steps_said_so_with_what_it_spent():
    port = Port(TimeoutError("slow"))
    out = EditPlanner(port, model=lambda: "m").plan(plan_req(), fetch_from(store()), models=MODELS)
    assert out["editPlan"]["by"] == "rules" and [s["prompt"] for s in out["editPlan"]["steps"]] == ["a red wool scarf", "a steaming white cup"]
    assert out["rationale"].startswith("Dex could not plan this (TimeoutError)")
    assert out["_usage"] == {"input_tokens": 2000, "output_tokens": 300} and out["_model"] == "m"


def test_no_offered_model_makes_no_call():
    port = Port(STEPS)
    out = EditPlanner(port).plan(plan_req(), fetch_from(store()), models={"whole": [], "masked": []})
    assert not port.calls and out["editPlan"]["by"] == "rules"


def test_one_try_of_up_to_45_seconds_on_a_copy_of_the_port():
    seen = []

    class Timed(Port):
        def call(self, *a, **kw):
            seen.append(self.timeout)
            return super().call(*a, **kw)

    port = Timed(STEPS)
    EditPlanner(port).plan(plan_req(), fetch_from(store()), models=MODELS)
    assert 44 <= seen[0] <= 45 and port.timeout == 20.0


def test_the_passthrough_is_one_step_per_mask_with_the_persons_words():
    out = PassthroughEditPlanner().plan(plan_req(masks=(1, 2, 3), removes=(3,)), models=MODELS)
    assert out["editPlan"] == {"mode": "steps", "by": "rules", "words": "3 changes, one step per mask, as written.", "steps": [
        {"n": 1, "masks": [1], "model": "ideogram_4_5", "prompt": "a red wool scarf"},
        {"n": 2, "masks": [2], "model": "ideogram_4_5", "prompt": "a steaming white cup"},
        {"n": 3, "masks": [3], "model": "ideogram_4_5", "prompt": "", "remove": True}]}


def test_make_finds_the_port_and_asks_the_directors_per_click_model():
    from director.claude import ClaudeDirector

    class Inner:
        per_click_model, shot_list_model, prompt_version = "eu.anthropic.claude-opus-5-5", "m", "v"
        port = Port(STEPS)

    planner = editplan.make(ClaudeDirector(Inner()))
    assert isinstance(planner, EditPlanner) and planner.model == "eu.anthropic.claude-opus-5-5"
    assert isinstance(editplan.make(object()), PassthroughEditPlanner)


def test_the_prompt_teaches_one_pass_steps_and_absolute_words():
    text = (editplan.PROMPTS / "edit_plan.v1.md").read_text()
    for needle in ("one_pass", "`steps`", "absolute terms", "surface that continues", "models.whole", "models.masked",
                   "promptMax", "`imagery` ban", "Never leave a mask out", "removes first"):
        assert needle in text, needle


@pytest.mark.parametrize("bad", [{"mode": "steps", "words": "w", "steps": [{"masks": [], "model": "m", "prompt": "p"}]},
                                 {"mode": "two_pass", "words": "w"}])
def test_the_schema_refuses_a_malformed_answer(bad):
    from jsonschema import Draft202012Validator

    assert list(Draft202012Validator(editplan.output_schema()).iter_errors(bad))
