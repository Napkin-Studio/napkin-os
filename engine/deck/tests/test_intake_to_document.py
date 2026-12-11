"""G1/G2 UAT (2026-12-11): the intake's questions reach the document, and the person's answers reach the next build.

Stage a0 ran ('5 questions for you') but nothing carried its gaps and questions to data.intake, so the Check fold and the To supply
cards never appeared; and the answers the page wrote at intake.answers never reached run_deck. Replay only: no model call.
Run from ``engine/``: ``PYTHONPATH=. python3 -m pytest -q deck/tests/test_intake_to_document.py``.
"""
from __future__ import annotations

import json

import pytest

from deck import run_deck, server as srv
from deck.tests.test_deck_beat_editor import FERN, FERN_INPUTS, _call, _settle


@pytest.fixture
def engine(tmp_path):
    import threading
    cfg = srv.Settings({"NAPKIN_DECK_DATA": str(tmp_path / "runs"), "NAPKIN_DECK_REPLAY": str(FERN), "NAPKIN_DECK_PORT": "0"})
    httpd = srv.serve(cfg)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    yield type("E", (), {"base": f"http://127.0.0.1:{httpd.server_address[1]}", "dir": tmp_path / "runs"})
    httpd.shutdown()


def _run(e, approvals, **kw):
    return _call(e.base, "/run", {"doc": "d1", "inputs": FERN_INPUTS, "approvals": approvals, "mode": "replay", "render": False, **kw})


def test_the_intake_questions_are_in_the_view_from_the_first_gate_and_the_answers_feed_the_build(engine, monkeypatch):
    from deck import spec, stages as stg
    monkeypatch.setattr(spec, "AUTOPICK", False)
    monkeypatch.setattr(stg, "_call", lambda *a, **k: (_ for _ in ()).throw(AssertionError("no model call")))
    _run(engine, {})
    v = _settle(engine.base)
    assert v["state"] == "gate"
    qs = v["intake"]["questions"]
    assert qs and len(qs) <= 5 and all(isinstance(o["id"], str) for q in qs for o in q.get("options") or [])
    assert set(v["intake"]["gaps"]) >= {"brief_fields", "slide_types"}
    ans = {"q_budget": {"text": "EUR 50,000 for the summer", "at": "2026-12-11T10:00:00Z"}, "q_success": {"skipped": True, "at": "t"}}
    yes = {g: {"decision": "approve"} for g in ("storyline", "territories", "idea")}
    for _ in range(3):   # a gate's approval counts once its stage is written: one segment per gate
        status, _ = _run(engine, yes, intake_answers=ans)
        assert status == 202
        v = _settle(engine.base)
        assert v.get("intake", {}).get("questions") == qs, "the questions stay in the view at every gate"
        if v["state"] == "done":
            break
    assert v["state"] == "done", v
    root = next(engine.dir.glob("d1"))
    assert json.loads((root / "answers.json").read_text()) == ans
    assert "intake" in v, "the questions stay in the view after the build"
    assert run_deck._read_answers(root / "answers.json")[0]["q_budget"]["text"].startswith("EUR 50,000")


@pytest.mark.parametrize("bad", [[1], {"bad key!": {"text": "x"}}, {"q_x": "text"}, {"q_x": {"text": 5}}])
def test_answers_of_the_wrong_shape_are_refused_before_anything_runs(engine, bad):
    status, body = _run(engine, {}, intake_answers=bad)
    assert status == 400 and "intake_answers" in body["error"]["message"]
