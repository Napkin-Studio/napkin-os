"""The Set agent's eval, replayed offline (features/set-plan-relay.clan): every recorded reply under
eval/recorded/set_plan.* scores full marks under today's checks, the newest prompt covers every case, the passthrough
is valid and keeps the pins on every case, and a bad reply fails the checks it breaks. No model call."""

from __future__ import annotations

import json

import setplan
from eval import set_plan_eval as ev


def test_every_recorded_reply_scores_full_marks_and_the_newest_prompt_covers_every_case():
    data = ev.load()
    versions = sorted(p.name for p in ev.RECORDED.glob("set_plan.*") if p.is_dir())
    assert versions, "no set_plan recordings"
    newest = max(versions, key=lambda v: int(v.rsplit("v", 1)[1]))
    assert newest == setplan.PROMPT_VERSION
    t = ev.table(data, versions)
    assert {c["id"] for c in data["cases"]} <= set(t[newest])
    for v in versions:
        for cid, checks in t[v].items():
            assert all(checks.values()), (v, cid, checks)


def test_the_passthrough_is_valid_and_keeps_the_pins_on_every_case():
    rows = ev.table(ev.load(), ["passthrough"])["passthrough"]
    for cid, checks in rows.items():
        for k in ("valid", "clean", "pins_kept", "step_kinds", "words"):
            assert checks[k], (cid, k)


def test_the_cases_are_built_from_the_example_festival():
    cases = {c["id"]: c for c in ev.load()["cases"]}
    assert ev.plan_for(cases["festival_site"])["items"] == {}
    units = ev.plan_for(cases["festival_units"])["items"]
    assert {v["kind"] for v in units.values()} <= set(setplan.STEP_KINDS["site"])
    assert ev.plan_for(cases["fix_fire_lane"])["items"]["food"]["aisle"] == 3
    assert setplan.check_input(ev.request(cases["fix_fire_lane"])["input"]) is None


def test_a_bad_reply_fails_what_it_breaks():
    case = next(c for c in ev.load()["cases"] if c["id"] == "fix_fire_lane")
    bad = {"proposal": {"set": {"main": {"at": [10, -90]}, "food": {"aisle": 4, "wings": 2}},
                        "add": [{"id": "x", "kind": "stall", "at": [0, 0], "pinned": True}], "remove": ["bar"]},
           "words": "Dex moved the main stage."}
    checks = ev.score(case, ev.answer(case, setplan.PROMPT_VERSION, ev.Replay(json.dumps(bad))))
    for k in ("clean", "pins_kept", "whys", "words"):
        assert not checks[k], k
    assert checks["valid"] and checks["touches"] and checks["no_touch"]  # settle kept the pinned stage where it is
    slow = ev.score(case, ev.answer(case, setplan.PROMPT_VERSION, ev.Replay(json.dumps(bad))), {"secs": 60})
    assert slow["in_time"] is False


def test_import_keeps_set_plan_calls_from_a_recording_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(ev, "RECORDED", tmp_path)
    rows = [{"purpose": "set_plan", "stop": "ok", "reply": "{}", "model": "m", "effort": "medium", "usage": [10, 2],
             "job": "job_01ABCDEFGHJKMNPQRS", "user": "Task: set_plan"},
            {"purpose": "size_plan", "stop": "ok", "reply": "{}"},
            {"purpose": "set_plan", "stop": "truncated", "reply": "{"}]
    src = tmp_path / "model_calls.jsonl"
    src.write_text("\n".join(json.dumps(r) for r in rows) + "\nnot json\n")
    assert ev.import_calls(src, "set_plan.v1") == ["uat-EFGHJKMNPQRS"]
    kept = json.loads((tmp_path / "set_plan.v1" / "uat-EFGHJKMNPQRS.json").read_text())
    assert kept["usage"] == {"input_tokens": 10, "output_tokens": 2} and kept["effort"] == "medium"
