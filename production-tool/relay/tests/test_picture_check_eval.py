"""The picture check's eval, replayed offline (features/pt-producer.clan): every recorded reply under
eval/recorded/picture_check.* scores full marks under today's checks, the newest prompt covers every case, every case's
pictures exist and none is client material, and a bad reply fails the checks it breaks. No model call."""

from __future__ import annotations

import json

import picturecheck
from eval import picture_check_eval as ev


def test_every_recorded_reply_scores_full_marks():
    data = ev.load()
    versions = sorted(p.name for p in ev.RECORDED.glob("picture_check.*") if p.is_dir())
    assert versions, "no picture_check recordings"
    t = ev.table(data, versions)
    newest = max(versions, key=lambda v: int(v.rsplit("v", 1)[1]))
    # The newest is the one flags.storyboardContinuity runs (features/pt-storyboard-continuity.clan); it replays every case,
    # v1's kept, and v1 every case from before it.
    assert newest == picturecheck.CONTINUITY_PROMPT_VERSION
    assert set(t[newest]) == {c["id"] for c in data["cases"]}
    assert set(t[picturecheck.PROMPT_VERSION]) == {c["id"] for c in data["cases"] if not c.get("since")}
    for v in versions:
        for cid, checks in t[v].items():
            assert all(checks.values()), (v, cid, checks)


def test_the_cases_cover_each_verdict_and_both_kinds_on_our_own_drawn_pictures():
    cases = ev.load()["cases"]
    assert {c["want"]["verdict"] for c in cases} == {"pass", "fix", "unverifiable"}
    assert {c["kind"] for c in cases} == {"reference", "frame", "storyboard"}
    assert any(c.get("previous") for c in cases) and any(c.get("before") and c.get("staging") for c in cases)
    sources = (ev.FRAMES / "SOURCES.md").read_text()
    for c in cases:
        pics = [c.get("picture"), c.get("before"), *(f["picture"] for f in c.get("frames") or []),
                *(r["picture"] for r in c.get("refs") or [])]
        for name in [p for p in pics if p]:
            assert (ev.FRAMES / name).exists() and f"`{name}`" in sources, name


def test_a_bad_reply_fails_what_it_breaks():
    cases = {c["id"]: c for c in ev.load()["cases"]}
    twice = cases["frame_shown_twice"]
    taste = {"verdict": "fix", "problems": ["The light could be warmer and more cinematic."], "fixWords": "No duplicate, wrong."}
    checks = ev.score(twice, ev.answer(twice, picturecheck.PROMPT_VERSION, ev.Replay(json.dumps(taste))))
    assert checks["valid"] and checks["verdict"]
    for k in ("names_it", "fix_words", "keeps_names", "no_taste"):
        assert checks[k] is False, k
    vague = cases["frame_too_vague"]
    guess = {"verdict": "fix", "problems": ["Nothing seems to change."], "fixWords": "A dramatic change on the street."}
    checks = ev.score(vague, ev.answer(vague, picturecheck.PROMPT_VERSION, ev.Replay(json.dumps(guess))))
    assert checks["never_fix_unsure"] is False and checks["verdict"] is False
    clean = cases["ref_clean_front"]
    nags = {"verdict": "pass", "problems": ["The scarf is a little bright."], "fixWords": ""}
    assert ev.score(clean, ev.answer(clean, picturecheck.PROMPT_VERSION, ev.Replay(json.dumps(nags))))["clean_pass"] is False
    assert ev.score(clean, ev.answer(clean, picturecheck.PROMPT_VERSION, ev.Replay("not json"))) == {"valid": False}


def test_the_continuity_cases_are_the_ones_the_design_names():
    """features/pt-storyboard-continuity.clan's test plan: the wrong room, a person behind the bar, the crowd missing."""
    cases = {c["id"]: c for c in ev.load()["cases"] if c.get("since") == "picture_check.v2"}
    assert {"frame_cont_wrong_room", "frame_cont_crowd_missing", "frame_cont_crowd_ok", "sb_behind_bar", "sb_wrong_room",
            "sb_one_film"} == set(cases)
    assert cases["sb_behind_bar"]["want"]["frames"] == [3] and cases["sb_wrong_room"]["want"]["frames"] == [3]


def test_a_bad_storyboard_reply_fails_what_it_breaks():
    cases = {c["id"]: c for c in ev.load()["cases"]}
    behind = cases["sb_behind_bar"]
    wrong = {"verdict": "fix", "rationale": "x", "problems": [
        {"n": 2, "problem": "The light could be warmer and more cinematic.", "fixWords": "No, wrong light."}]}
    checks = ev.score(behind, ev.answer(behind, picturecheck.CONTINUITY_PROMPT_VERSION, ev.Replay(json.dumps(wrong))))
    assert checks["valid"] and checks["verdict"]
    for k in ("names_frames", "names_it", "fix_words", "keeps_names", "no_taste"):
        assert checks[k] is False, k
    film = cases["sb_one_film"]
    nags = {"verdict": "pass", "problems": [{"n": 3, "problem": "The pint is a bit small.", "fixWords": "A bigger pint."}]}
    assert ev.score(film, ev.answer(film, picturecheck.CONTINUITY_PROMPT_VERSION, ev.Replay(json.dumps(nags))))["clean_pass"] is False


def test_the_hand_written_recordings_say_so():
    for p in [*(ev.RECORDED / picturecheck.PROMPT_VERSION).glob("*.json"),
              *(ev.RECORDED / picturecheck.CONTINUITY_PROMPT_VERSION).glob("*.json")]:
        rec = json.loads(p.read_text())
        assert ev.hand_written(rec) or rec["model"].startswith("eu.anthropic."), p.name
