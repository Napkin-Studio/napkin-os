"""Review A (start to build), 2026-12-06: the build path holds under a reset spend, a stop, an error and a refusal.

The spend ledger (a per-document total that only goes up, beside the run folders), the cap checked again after a call, POST /cancel/<doc>
(the segment stops at its next safe point and ends stopped, retryable, its stages kept), the person's words on a failure, the scrubbed 500
reply, and refusals that leave the run the page shows as it was. No model: the fault matrix's stub answers every call.
Run from ``engine/``: ``PYTHONPATH=. python3 -m pytest -q deck/tests/test_build_robust.py``.
"""
from __future__ import annotations

import json
import threading
import time

import pytest

from deck import run_state as rs
from deck import server as srv
from deck.tests.test_fault_matrix import INPUTS, Rig
from deck.tests.test_server import call, engine, start, wait   # noqa: F401  (engine is a fixture)


def _settle(s, doc="doc1", timeout=30):
    end = time.time() + timeout
    while s.docs[doc].running() and time.time() < end:
        time.sleep(0.02)
    return s.view(s.docs[doc])


# ---- the spend ledger ------------------------------------------------------------------------------------------------------------------


def test_a_normal_run_reports_the_same_spend_as_its_stage_files(tmp_path, monkeypatch):
    r = Rig(tmp_path, monkeypatch)
    v = r.go()
    assert v["state"] == "done"
    on_disk = rs.spent(r.doc.stages)
    assert on_disk > 0 and rs.ledger_total(r.doc.root) >= on_disk
    assert v["run"]["cost_usd"] == pytest.approx(max(on_disk, rs.ledger_total(r.doc.root)), abs=1e-4)
    led = json.loads((r.doc.root / rs.SPEND_LEDGER).read_text())
    assert led["calls"] >= 4 and "over_cap_usd" not in led


def test_the_ledger_only_goes_up_when_stage_files_are_deleted(tmp_path):
    root = tmp_path / "doc"
    (root / "k1" / "stages").mkdir(parents=True)
    rs.ledger_add(root, 0.4, "b")
    rs.ledger_add(root, -5, "b")           # a negative figure never lowers the total
    rs.ledger_add(root, "junk", "b")
    assert rs.ledger_total(root) == pytest.approx(0.4)
    assert rs.total_spent(root, root / "k1" / "stages") == pytest.approx(0.4), "no stage file is left, the spend stays"


def test_a_document_that_ran_before_the_ledger_starts_from_every_folder(tmp_path):
    root = tmp_path / "doc"
    for k, usd in (("old", 0.7), ("new", 0.2)):
        (root / k / "stages").mkdir(parents=True)
        (root / k / "stages" / "b_storyline.json").write_text(json.dumps({"usage": {"usd": usd}}))
    assert rs.ledger_total(root) == pytest.approx(0.9)
    assert rs.ledger_add(root, 0.1) == pytest.approx(1.0)


def test_editing_the_prompt_does_not_reset_the_cap(tmp_path, monkeypatch):
    r = Rig(tmp_path, monkeypatch)
    assert r.go()["state"] == "done"
    rs.ledger_add(r.doc.root, srv.Settings({}).max_usd + 1, "earlier")   # what earlier runs of this document spent
    new = {**INPUTS, "prompt": {**INPUTS["prompt"], "text": INPUTS["prompt"]["text"] + " Also for Galway."}}   # a new folder, no stage files
    with pytest.raises(srv.Refused) as e:
        r.s.run({"doc": "doc1", "inputs": new, "approvals": {}, "mode": "live", "render": False})
    assert e.value.kind == "cost_cap" and e.value.message == srv.COST_CAP


def test_one_call_past_the_cap_is_recorded_and_said(tmp_path):
    cap = srv.Cap(1.0, 0.9, root=tmp_path)
    cap.check()
    cap.add(0.5, "e")                          # one big call takes the deck past its limit
    assert cap.over == pytest.approx(0.4)
    assert json.loads((tmp_path / rs.SPEND_LEDGER).read_text())["over_cap_usd"] == pytest.approx(0.4)
    with pytest.raises(srv.Refused) as e:      # and the next call is refused
        cap.check()
    assert e.value.kind == "cost_cap"


def test_an_overshoot_on_the_last_call_reaches_the_page(tmp_path, monkeypatch):
    r = Rig(tmp_path, monkeypatch)
    real = r._call

    def big_last(stage, user, system):
        obj, usage = real(stage, user, system)
        return obj, ({**usage, "usd": 5.0} if stage == "red_team" else usage)
    from deck import stages
    monkeypatch.setattr(stages, "_call", big_last)
    v = r.go()
    assert v["state"] == "done" and srv.OVER_CAP in v["notices"]


# ---- POST /cancel/<doc> ----------------------------------------------------------------------------------------------------------------


def test_a_stopped_build_ends_stopped_keeps_its_stages_and_builds_again(tmp_path, monkeypatch):
    r = Rig(tmp_path, monkeypatch)
    entered, release = threading.Event(), threading.Event()
    real = r._call

    def slow_d(stage, user, system):
        if stage == "d" and not release.is_set():
            entered.set()
            release.wait(20)
        return real(stage, user, system)
    from deck import stages
    monkeypatch.setattr(stages, "_call", slow_d)
    gates = {g: {"by": "human:sai", "at": "t", "decision": "approve"} for g in ("storyline", "territories")}
    r.s.run({"doc": "doc1", "inputs": INPUTS, "approvals": {}, "mode": "live", "render": False})
    _settle(r.s)
    r.s.run({"doc": "doc1", "inputs": INPUTS, "approvals": {"storyline": gates["storyline"]}, "mode": "live", "render": False})
    _settle(r.s)
    r.s.run({"doc": "doc1", "inputs": INPUTS, "approvals": gates, "mode": "live", "render": False})
    assert entered.wait(20)
    v = r.s.cancel("doc1")
    assert v["state"] == "building" and srv.STOPPING in v["notices"], "it stops at its next safe point, not mid-call"
    with pytest.raises(srv.Refused) as e:   # nothing starts beside a segment that is stopping
        r.s.run({"doc": "doc1", "inputs": INPUTS, "approvals": gates, "mode": "live", "render": False})
    assert e.value.kind == "job_state"
    release.set()
    v = _settle(r.s)
    assert v["state"] == "failed" and v["error"]["kind"] == "stopped" and v["error"]["retryable"] is True
    assert v["error"]["message"] == srv.STOPPED and srv.STOPPING not in v["notices"]
    kept = {p.name for p in r.doc.stages.glob("*.json")}
    assert {"a_requirements.json", "b_storyline.json", "c_territories.json"} <= kept, "every finished step is kept"
    assert "e_copy.json" not in kept, "no later step started: the next paid call was refused"
    every = {**gates, "idea": {"by": "human:sai", "at": "t", "decision": "approve"}}
    r.s.run({"doc": "doc1", "inputs": INPUTS, "approvals": every, "mode": "live", "render": False})
    v = _settle(r.s)   # building again picks up from the last finished step: the idea is written again and its gate held (it is new)
    assert v["state"] == "gate" and v["run"]["gate"]["id"] == "idea"
    r.s.run({"doc": "doc1", "inputs": INPUTS, "approvals": every, "mode": "live", "render": False})
    assert _settle(r.s)["state"] == "done"


def test_cancel_with_nothing_building_answers_the_run_and_an_unknown_document_is_404(engine):   # noqa: F811
    start(engine)
    wait(engine.base, "doc1")
    st, v = call(engine.base, "/cancel/doc1", {})
    assert st == 200 and v["state"] == "gate" and "error" not in v
    st, v = call(engine.base, "/cancel/nobody", {})
    assert st == 404 and v["error"]["type"] == "no_run"


# ---- the person's words ----------------------------------------------------------------------------------------------------------------


def test_a_failure_never_leads_with_a_python_class_name():
    msg = srv.Server.failure_message(ValueError("stage b gave no usable reply after 3 tries"))
    assert "ValueError" not in msg and "stage b gave no usable reply" in msg
    assert srv.Server.failure_message(KeyError()) == srv.UNEXPECTED
    assert srv.Server.failure_message(RuntimeError("RuntimeError")) == srv.UNEXPECTED


def test_an_unexpected_server_error_replies_plainly_and_logs_scrubbed(tmp_path, capsys, monkeypatch):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-ant-secretsecretsecret1234567890")
    H = srv.make_handler(srv.Server(srv.Settings({"NAPKIN_DECK_DATA": str(tmp_path)})))
    h = H.__new__(H)
    got = {}
    h.json = lambda status, obj: got.update(status=status, obj=obj)

    def boom():
        raise RuntimeError("key sk-ant-secretsecretsecret1234567890 leaked")
    h.handle_any(boom)
    assert got["status"] == 500 and got["obj"]["error"]["message"] == srv.SERVER_ERROR
    err = capsys.readouterr().err
    assert "Traceback" in err and "sk-ant-secretsecretsecret1234567890" not in err


def test_a_refusal_leaves_the_run_the_page_shows_as_it_was(tmp_path, monkeypatch):
    r = Rig(tmp_path, monkeypatch)
    assert r.go()["state"] == "done"
    before = (r.doc.folder, r.doc.pay is not None, list(r.doc.notices), r.doc.state)
    rs.ledger_add(r.doc.root, 50, "earlier")
    new = {**INPUTS, "prompt": {**INPUTS["prompt"], "text": INPUTS["prompt"]["text"] + " And Limerick."}}
    with pytest.raises(srv.Refused):
        r.s.run({"doc": "doc1", "inputs": new, "approvals": {}, "mode": "live", "render": False})
    assert (r.doc.folder, r.doc.pay is not None, list(r.doc.notices), r.doc.state) == before
    assert r.s.view(r.doc)["state"] == "done" and "payload" in r.s.view(r.doc)
