"""The size planner's eval, replayed offline (features/art-director.clan, slice F; the size guide, 2026-12-06): every
recorded reply under eval/recorded/size_plan.* scores full marks under today's checks (the guide's checks for a prompt
that carries the guide), the newest prompt covers every case, the rules plan is valid on every case, and a bad reply
fails the checks it breaks. No model call."""

from __future__ import annotations

import json

import sizeplan
from eval import size_plan_eval as ev


def test_every_recorded_reply_scores_full_marks():
    data = ev.load()
    versions = sorted(p.name for p in ev.RECORDED.glob("size_plan.*") if p.is_dir())
    assert versions, "no size_plan recordings"
    t = ev.table(data, versions)
    newest = max(versions, key=lambda v: int(v.rsplit("v", 1)[1]))
    assert newest == f"size_plan.{sizeplan.PROMPT_VERSION.split('.', 1)[1]}"
    assert set(t[newest]) == {c["id"] for c in data["cases"]}
    for v in versions:
        assert t[v], v
        for cid, checks in t[v].items():
            assert all(checks.values()), (v, cid, checks)


def test_the_rules_plan_is_valid_on_every_case_and_keeps_todays_model_choice():
    rows = ev.table(ev.load(), ["passthrough"])["passthrough"]
    for cid, checks in rows.items():
        for k in ("valid", "method_allowed", "boxes_in_safe", "words"):
            assert checks[k], (cid, k)
        assert checks["model_valid"] and checks["honest"], cid  # Gemini 3 Pro for every redraw; never a line it has not set
    # A line over a size's budget is said by the rules too.
    assert rows["roadside_long_line"]["copy_budget"]


def test_a_bad_reply_fails_what_it_breaks():
    """The newest prompt carries the guide: its checks apply."""
    case = next(c for c in ev.load()["cases"] if c["id"] == "roadside_from_portrait")
    bad = {"sizes": [
        {"sizeId": "size_01K7C00000000000000000CS11", "method": "regenerate", "model": "gemini_image3_pro",
         "scene": "Add the headline in big letters on the sky.", "line": {"x": 0.0, "y": 0.0, "w": 0.5, "h": 0.05}, "words": "Wren redrew it."},
        {"sizeId": "size_01K7C00000000000000000CS12", "method": "layout", "words": "A layout."},
        {"sizeId": "size_01K7C00000000000000000CS13", "method": "crop", "words": "A crop."},
    ]}
    bad["sizes"][0]["logo"] = {"x": 0.9, "y": 0.9, "w": 0.05, "h": 0.05}
    bad["sizes"][0]["words"] = "Wren redrew it with a Shop now button."
    bad["sizes"][0]["model"] = "ideogram_4_5"  # a mask model is not one the sheet has for a redraw
    checks = ev.score(case, ev.answer(case, sizeplan.PROMPT_VERSION, ev.Replay(json.dumps(bad))))
    assert checks["valid"]
    for k in ("method_allowed", "model_valid", "boxes_in_safe", "line_reads", "no_type_in_scene", "words",
              "line_cap", "logo_min", "cta_fit"):
        assert checks[k] is False, k


def test_a_plan_over_the_budget_or_claiming_a_line_it_has_not_set_is_held_to_it():
    long_case = next(c for c in ev.load()["cases"] if c["id"] == "roadside_long_line")
    quiet = {"sizes": [{"sizeId": s["sizeId"], "method": "regenerate", "model": "gemini_image3_pro", "words": "Redrawn wide."}
                       for s in long_case["sizes"]]}
    # The relay itself says the line is over the budget, so even a quiet reply passes the budget check.
    assert ev.score(long_case, ev.answer(long_case, sizeplan.PROMPT_VERSION, ev.Replay(json.dumps(quiet))))["copy_budget"]
    text_case = next(c for c in ev.load()["cases"] if c["id"] == "redo_asks_for_text")
    claims = {"sizes": [{"sizeId": text_case["sizes"][0]["sizeId"], "method": "regenerate", "model": "gemini_image3_pro",
                         "words": "The line is set in bold at the top."}]}
    checks = ev.score(text_case, ev.answer(text_case, sizeplan.PROMPT_VERSION, ev.Replay(json.dumps(claims))))
    assert checks["line_text"] is False and checks["honest"]  # no line text given; the relay's words say so
