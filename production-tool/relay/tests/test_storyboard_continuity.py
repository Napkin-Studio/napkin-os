"""Storyboard frames that follow on (features/pt-storyboard-continuity.clan; contracts README item 44): the relay's side
of config flags.storyboardContinuity. Off (the default), every job runs as before: a shot's staging and a check's frame
before and staging are dropped at admission, a storyboard check and a redraw carrying the storyboard's frames answer
flag_off. On, they are kept and run. No model or provider is called for real."""

from __future__ import annotations

import copy

import pytest

from conftest import Harness, asset, base_config, job_request, ref
from director import new_id
from staging import settle_plan, without_continuity

STAGING = ("Tom at the bar, centre, his coat on the stool to his left; the bar half full of unnamed drinkers; the TV "
           "above the bar shows the match. Camera behind the bar.")


def shot(**more) -> dict:
    return {"id": new_id("shot"), "kind": "shot", "duration_s": 3,
            "camera": {"size": "medium", "angle": "eye_level", "movement": "static"},
            "action": "@tom_front hangs his coat on the stool and sits at the bar.", "refs": ["tom_front"], **more}


def flagged(on: bool) -> Harness:
    cfg = base_config()
    cfg.setdefault("flags", {})["storyboardContinuity"] = on
    return Harness(cfg)


def post(h: Harness, tok: str, op: str, inp: dict, expect=200) -> dict:
    return h.call("POST", "/jobs", job_request(op, new_id("job"), **inp), tok, expect=expect)[1]


def frame_in(**more) -> dict:
    return {"shot": shot(staging=STAGING), "ratio": "16:9", "refs": [ref(1, "tom_front")],
            "anchorFrame": asset(2), "previousFrame": asset(3), **more}


def storyboard_check() -> dict:
    return {"check": {"kind": "storyboard", "script": "Tom comes in from the rain and sits at the bar.",
                      "frames": [{"n": 1, "picture": asset(2), "expect": "The pub, half full."},
                                 {"n": 2, "picture": asset(3), "expect": "@tom_front at the bar."}]}}


def redraw_in(**more) -> dict:
    return {"text": "close up on his face", "mode": "redraw", "image": asset(4), "aspect": {"w": 1344, "h": 756},
            "shot": shot(), "refs": [ref(1, "tom_front")], **more}


# ── off: as before ──────────────────────────────────────────────────────────────────────────────────

def test_the_flag_is_off_by_default():
    from runtime import DEFAULT_FLAGS
    assert DEFAULT_FLAGS["storyboardContinuity"] is False


def test_off_a_shots_staging_is_dropped_and_the_frame_runs_as_before():
    h = flagged(False)
    tok = h.as_person()
    job = post(h, tok, "frame", frame_in())
    assert job["state"] in ("submitted", "queued", "completed"), job
    kept = h.store.get_job(job["jobId"])["_req"]["input"]
    assert "staging" not in kept["shot"] and kept["previousFrame"] == asset(3)


def test_off_a_storyboard_check_answers_flag_off():
    h = flagged(False)
    out = post(h, h.as_person(), "frame", storyboard_check(), expect=403)
    assert out["error"]["code"] == "flag_off" and "storyboard" in out["error"]["message"]


@pytest.mark.parametrize("extra", [{"anchorFrame": asset(2)}, {"previousFrame": asset(3)}])
def test_off_a_redraw_with_the_storyboards_frames_answers_flag_off(extra):
    cfg = base_config()
    cfg["routing"]["frame_edit"] = ["runway"]
    h = Harness(cfg)
    out = post(h, h.as_person(), "frame_edit", redraw_in(**extra), expect=403)
    assert out["error"]["code"] == "flag_off"


def test_an_edit_with_the_storyboards_frames_is_refused_by_the_contract_whatever_the_flag():
    cfg = base_config()
    cfg["routing"]["frame_edit"] = ["runway"]
    cfg.setdefault("flags", {})["storyboardContinuity"] = True
    h = Harness(cfg)
    inp = {**redraw_in(previousFrame=asset(3)), "mode": "edit"}
    assert post(h, h.as_person(), "frame_edit", inp, expect=400)["error"]["code"] == "invalid_input"


def test_without_continuity_drops_only_the_flags_fields():
    req = {"op": "frame", "input": {"shot": shot(staging=STAGING), "shots": [shot(staging=STAGING), shot()],
                                    "check": {"kind": "frame", "picture": asset(5), "expect": "x", "before": asset(3),
                                              "staging": STAGING}}}
    out = without_continuity(copy.deepcopy(req))
    assert "staging" not in out["input"]["shot"] and all("staging" not in s for s in out["input"]["shots"])
    assert out["input"]["check"] == {"kind": "frame", "picture": asset(5), "expect": "x"}
    plain = {"op": "frame", "input": {"shot": shot()}}
    assert without_continuity(plain) is plain


# ── on: kept ────────────────────────────────────────────────────────────────────────────────────────

def test_on_a_shots_staging_is_kept():
    h = flagged(True)
    job = post(h, h.as_person(), "frame", frame_in())
    assert h.store.get_job(job["jobId"])["_req"]["input"]["shot"]["staging"] == STAGING


def test_on_a_storyboard_check_runs_and_is_unverifiable_without_a_model():
    h = flagged(True)
    job = post(h, h.as_person(), "frame", storyboard_check())
    assert job["state"] == "completed" and job["check"] == {"verdict": "unverifiable", "problems": [], "by": "none"}
    assert job["cost"]["reserved"] == 0 and job["outputs"] == []


# ── the shot list's continuity fields ──────────────────────────────────────────────────────────────

def planned(**more) -> dict:
    return {"kind": "shot", "duration_s": 3, "camera": {"size": "medium"}, "action": "x", "refs": ["tom"], **more}


def test_a_plans_continuity_fields_are_held_never_refused():
    shots = [planned(staging="  The bar, half full.  ", continues_from=1, needs_views=["tom_back"]),
             planned(continues_from=1, needs_views=["tom_back", "tom_back", "maya_side"]),
             planned(continues_from=3, staging=" ")]
    said = settle_plan(shots, continuity=True)
    assert shots[0] == planned(staging="The bar, half full.", needs_views=["tom_back"])   # shot 1 follows no one
    assert shots[1]["continues_from"] == 1 and shots[1]["needs_views"] == ["tom_back"]
    assert "continues_from" not in shots[2] and "staging" not in shots[2]
    assert len(said) == 4


def test_an_older_prompts_plan_has_no_continuity_fields():
    shots = [planned(staging="The bar.", continues_from=1, needs_views=[])]
    settle_plan(shots, continuity=False)
    assert shots == [planned()]
