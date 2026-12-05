"""The size planner's eval, replayed offline (features/art-director.clan, slice F): every recorded reply under
eval/recorded/size_plan.* scores full marks under today's checks, the rules plan is valid on every case, and a bad
reply fails the checks it breaks. No model call."""

from __future__ import annotations

import json

from eval import size_plan_eval as ev


def test_every_recorded_reply_scores_full_marks():
    data = ev.load()
    versions = sorted(p.name for p in ev.RECORDED.glob("size_plan.*") if p.is_dir())
    assert versions, "no size_plan recordings"
    t = ev.table(data, versions)
    for v in versions:
        assert set(t[v]) == {c["id"] for c in data["cases"]}, v
        for cid, checks in t[v].items():
            assert all(checks.values()), (v, cid, checks)


def test_the_rules_plan_is_valid_on_every_case_and_keeps_todays_model_choice():
    rows = ev.table(ev.load(), ["passthrough"])["passthrough"]
    for cid, checks in rows.items():
        for k in ("valid", "method_allowed", "boxes_in_safe", "words"):
            assert checks[k], (cid, k)
    # Claude off: today's rules unchanged, so a 4:1 redraw still goes to Gemini 3 Pro (an open question for the owner).
    assert rows["roadside_from_portrait"]["model_valid"] is False
    assert rows["social_from_landscape"]["model_valid"] and rows["redo_with_words"]["model_valid"]


def test_a_bad_reply_fails_what_it_breaks():
    case = next(c for c in ev.load()["cases"] if c["id"] == "roadside_from_portrait")
    bad = {"sizes": [
        {"sizeId": "size_01K7C00000000000000000CS11", "method": "regenerate", "model": "gemini_image3_pro",
         "scene": "Add the headline in big letters on the sky.", "line": {"x": 0.0, "y": 0.0, "w": 0.5, "h": 0.05}, "words": "Wren redrew it."},
        {"sizeId": "size_01K7C00000000000000000CS12", "method": "layout", "words": "A layout."},
        {"sizeId": "size_01K7C00000000000000000CS13", "method": "crop", "words": "A crop."},
    ]}
    checks = ev.score(case, ev.answer(case, "size_plan.v1", ev.Replay(json.dumps(bad))))
    assert checks["valid"]
    for k in ("method_allowed", "model_valid", "boxes_in_safe", "line_reads", "no_type_in_scene", "words"):
        assert checks[k] is False, k
