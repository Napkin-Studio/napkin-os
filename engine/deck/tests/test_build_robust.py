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
from deck import spec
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
    monkeypatch.setattr(spec, "AUTOPICK", False)   # this walks the three gates by hand; the straight-through run would pass gate 2 and 3 itself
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


# ---- attached documents: caps, a name that keeps its suffix, a scan read once, an unreadable file left out ------------------------------

from deck import inputs   # noqa: E402
from deck.tests.test_scanned_documents import _scan_pdf   # noqa: E402


def test_a_long_file_name_keeps_its_suffix_and_fits_in_bytes():
    long_pdf = "Q" * 124 + ".pdf"
    got = srv.doc_file_name(long_pdf, own=True)
    assert got.endswith(".pdf") and got == long_pdf, "a 128-character name fits: nothing is cut"
    huge = "Plan " * 80 + ".pdf"
    got = srv.doc_file_name(huge, own=True)
    assert got.endswith(".pdf") and len(got.encode()) <= srv.NAME_BYTES_MAX
    assert srv.doc_file_name(huge).endswith(".pdf.txt"), "words of a PDF are written as text, the PDF suffix kept before .txt"
    irish = "Achoimre_ar_an_bhfeachtas_Éire_" * 12 + ".docx"
    got = srv.doc_file_name(irish, own=True)
    assert got.endswith(".docx") and len(got.encode("utf-8")) <= srv.NAME_BYTES_MAX
    got.encode("utf-8").decode("utf-8")   # never half a character
    cjk = "企画書" * 100 + ".pptx"
    got = srv.doc_file_name(cjk, own=True)
    assert got.endswith(".pptx") and len(got.encode()) <= srv.NAME_BYTES_MAX and got[:-5].strip("企画書") == ""
    assert srv.doc_file_name("../../etc/passwd") == "passwd.txt"
    assert srv.doc_file_name("Plan v1.2 final", own=False) == "Plan v1.2 final.txt"


def test_a_long_document_is_cut_at_a_page_and_the_person_is_told():
    text = "\n".join(f"[p{n}]\n" + "x" * 999 for n in range(1, 301))
    d = {"name": "plan.pdf", "text": text, "chars": len(text), "pages": 300}
    parts = inputs.doc_cap(d, inputs.DOC_TEXT_MAX)
    assert parts["kind"] == "cut" and parts["of"] == 300 and 100 <= parts["pages"] < 121
    assert len(d["text"]) <= inputs.DOC_TEXT_MAX and d["text"].rstrip().endswith("x")
    assert d["note"] == f"Only the first {parts['pages']} of 300 pages of plan.pdf were read."
    flat = {"name": "notes.txt", "text": "y" * 130_000}
    assert inputs.doc_cap(flat, inputs.DOC_TEXT_MAX) == {"kind": "cut", "chars": inputs.DOC_TEXT_MAX}
    assert flat["note"] == "Only the first 120,000 characters of notes.txt were read."


def test_all_documents_together_are_capped_and_the_prompt_never_carries_more(tmp_path):
    paths = []
    for i in range(4):
        p = tmp_path / f"doc{i}.txt"
        p.write_text(("Fernley sells iced tea in Cork. " * 4000)[:110_000])
        paths.append((f"d{i}", p))
    with inputs.reading() as notes:
        inp = inputs.load(None, docs=paths)
    total = sum(d["chars"] for d in inp.docs.values())
    assert total <= inputs.DOCS_TEXT_MAX and "d3" not in inp.docs
    assert {"key": "d2", "name": "doc2.txt", "kind": "cut", "chars": inputs.DOCS_TEXT_MAX - 220_000} in notes
    assert {"key": "d3", "name": "doc3.txt", "kind": "over"} in notes
    from deck import stages
    inp.docs["d0"]["text"] = "z" * 500_000   # any other way in: the prompt's own guard
    assert len(stages._docs_block(inp)) < inputs.DOCS_TEXT_MAX + 1000


def test_a_scan_is_read_once_per_document_and_its_reads_ask_the_cap(tmp_path):
    seen = []

    def fake(png, label="page"):
        seen.append(label)
        return f"Budget 900,000 euro ({label})"
    pdf = _scan_pdf(tmp_path, 2)
    for _ in range(3):   # a straight-through build calls run_deck.main up to four times
        with inputs.reading(cache=tmp_path / "doc_text", transcribe=fake):
            inp = inputs.load(None, docs=[("scan", pdf)])
    assert "900,000" in inp.docs["scan"]["text"] and len(seen) == 2, "the scan was read once"

    def capped():
        raise srv.Refused(402, "cost_cap", srv.COST_CAP)
    (tmp_path / "x").mkdir()
    fresh = _scan_pdf(tmp_path / "x", 1)   # another file: not in the cache, so its page read asks the cap
    with pytest.raises(srv.Refused), inputs.reading(cache=tmp_path / "other", check=capped, transcribe=fake):
        inputs.load(None, docs=[("scan", fresh)])


def test_a_page_read_by_claude_is_counted_in_the_spend(tmp_path, monkeypatch):
    import types
    import brief_llm
    msg = types.SimpleNamespace(content=[types.SimpleNamespace(type="text", text="Client: Harrowgate")],
                                usage=types.SimpleNamespace(input_tokens=1500, output_tokens=200))
    client = types.SimpleNamespace(messages=types.SimpleNamespace(create=lambda **k: msg))
    monkeypatch.setattr(brief_llm, "_anthropic_client", lambda: client)
    spent = []
    with inputs.reading(spend=lambda usd, what: spent.append((usd, what))):
        assert inputs.claude_transcribe(b"png", "p1") == "Client: Harrowgate"
    assert len(spent) == 1 and spent[0][1] == "transcribe" and spent[0][0] > 0


def test_an_unreadable_scan_is_left_out_with_a_note_not_a_failed_load(tmp_path):
    good = tmp_path / "brief.txt"
    good.write_text("Fernley wants a spring campaign in Cork.")
    with inputs.reading(cache=tmp_path / "doc_text", transcribe=lambda png, label="page": "") as notes:
        inp = inputs.load(None, docs=[("scan", _scan_pdf(tmp_path, 1)), ("brief", good)])
    assert list(inp.docs) == ["brief"] and {"key": "scan", "name": "scan.pdf", "kind": "skipped"} in notes
    kept = [json.loads(p.read_text()) for p in (tmp_path / "doc_text").glob("*.json")]
    assert {"unreadable": True} in kept, "a scan nobody could read is not paid for again on the next segment"


def test_the_build_says_which_files_were_cut_or_left_out_by_their_own_names(tmp_path, monkeypatch):
    import base64
    r = Rig(tmp_path, monkeypatch)
    monkeypatch.setattr(inputs, "claude_transcribe", lambda png, label="page": "")
    from PIL import Image
    import io
    buf = io.BytesIO()
    Image.new("RGB", (40, 40), "white").save(buf, "PNG")
    long_txt = ("Fernley's spring plan for Cork and Galway. " * 4000).encode()
    docs = [{"name": "Spring plan (final).txt", "data": base64.b64encode(long_txt).decode()},
            {"name": "whiteboard photo.png", "data": base64.b64encode(buf.getvalue()).decode()}]
    r.s.run({"doc": "doc1", "inputs": INPUTS, "approvals": {}, "mode": "live", "render": False, "documents": docs})
    v = _settle(r.s)
    assert v["state"] == "gate", (v.get("error"), v["notices"])
    rows = {x["name"]: x for x in v["run"]["documents"]}
    assert rows["Spring plan (final).txt"]["read"] is True
    assert rows["Spring plan (final).txt"]["note"] == "Only the first 120,000 characters of Spring plan (final).txt were read."
    assert rows["whiteboard photo.png"]["read"] is False and rows["whiteboard photo.png"]["why"] == "it could not be read"
    assert "whiteboard photo.png could not be read and was left out." in v["notices"]
    assert "Only the first 120,000 characters of Spring plan (final).txt were read." in v["notices"]
    assert list((r.doc.root / "doc_text").glob("*.json")), "the read texts are kept beside the run folders"


# ---- a stop during the storyline (UAT G2 2026-12-10: items 39, 40, 122) ------------------------------------------------------------------


def _stopped_in_the_storyline(tmp_path, monkeypatch):
    """Gate 1 approved on a first storyline, then a changed prompt (a new run folder) and a Stop while its storyline is written: the new
    storyline is on disk, the request still carries the approval of the old one."""
    monkeypatch.setattr(spec, "AUTOPICK", False)
    r = Rig(tmp_path, monkeypatch)
    lines: list[str] = []
    real_write = srv.runlog._write
    monkeypatch.setattr(srv.runlog, "_write", lambda line: (lines.append(line), real_write(line)))
    ok = {"storyline": {"by": "human:sai", "at": "t", "decision": "approve"}}
    r.s.run({"doc": "doc1", "inputs": INPUTS, "approvals": {}, "mode": "live", "render": False})
    assert _settle(r.s)["state"] == "gate"
    entered, release = threading.Event(), threading.Event()
    real = r._call

    def slow_b(stage, user, system):
        if stage == "b" and not release.is_set():
            entered.set()
            release.wait(20)
        return real(stage, user, system)
    from deck import stages
    monkeypatch.setattr(stages, "_call", slow_b)
    inputs2 = {**INPUTS, "prompt": {**INPUTS["prompt"], "text": INPUTS["prompt"]["text"] + " Keep it warm and plain."}}
    body = {"doc": "doc1", "inputs": inputs2, "approvals": ok, "mode": "live", "render": False}
    r.s.run(body)
    assert entered.wait(20)
    r.s.cancel("doc1")
    release.set()
    v = _settle(r.s)
    assert v["state"] == "failed" and v["error"]["kind"] == "stopped"
    assert (r.s.docs["doc1"].stages / "b_storyline.json").exists(), "the storyline written before the stop is kept"
    return r, body, v, lines


def test_continue_after_a_stop_in_the_storyline_holds_its_sign_off(tmp_path, monkeypatch):
    r, body, v, _ = _stopped_in_the_storyline(tmp_path, monkeypatch)
    asked = len(r.asked)
    r.s.run(body)   # Continue where it stopped: the same request, the old storyline's approval in it
    v = _settle(r.s)
    assert v["state"] == "gate" and v["run"]["gate"]["id"] == "storyline", "the new storyline was never shown: its sign-off is held"
    assert "b" not in r.asked[asked:], "the storyline written before the stop is reused, not paid again"
    r.s.run(body)   # the person approves the storyline they now saw
    v = _settle(r.s)
    assert v["state"] == "gate" and v["run"]["gate"]["id"] == "territories"


def test_write_the_rest_fresh_writes_the_stopped_stages_again_and_holds_the_sign_off(tmp_path, monkeypatch):
    r, body, v, _ = _stopped_in_the_storyline(tmp_path, monkeypatch)
    seg = v["error"]["segment"]
    asked = len(r.asked)
    r.s.run({**body, "rest_fresh": seg})
    v = _settle(r.s)
    assert v["state"] == "gate" and v["run"]["gate"]["id"] == "storyline"
    assert {"a", "b"} <= set(r.asked[asked:]), "what the stopped build wrote is written again, live"
    asked = len(r.asked)
    r.s.run({**body, "rest_fresh": seg})   # the same ask carried by the next build (the approval) writes nothing again
    v = _settle(r.s)
    assert v["state"] == "gate" and v["run"]["gate"]["id"] == "territories"
    assert "b" not in r.asked[asked:]
    with pytest.raises(srv.Refused) as e:
        r.s.run({**body, "rest_fresh": "not an id"})
    assert e.value.kind == "bad_request"


def test_write_the_rest_fresh_is_offered_only_when_the_failed_build_wrote_a_step(tmp_path, monkeypatch):
    """RT1 40: a build that failed before it wrote anything (refused at its start) named its segment, so the page offered Write the rest
    fresh; pressed, it removed nothing, reused every step and held no sign-off. The segment is named only when it wrote a step."""
    monkeypatch.setattr(spec, "AUTOPICK", False)
    r = Rig(tmp_path, monkeypatch)
    r.s.run({"doc": "doc1", "inputs": INPUTS, "approvals": {}, "mode": "live", "render": False})
    assert _settle(r.s)["state"] == "gate"
    real = r._call

    def no_c(stage, user, system):
        if stage == "c":
            raise RuntimeError("the model is away")
        return real(stage, user, system)
    from deck import stages
    monkeypatch.setattr(stages, "_call", no_c)
    r.s.run({"doc": "doc1", "inputs": INPUTS, "approvals": {"storyline": {"by": "human:sai", "at": "t", "decision": "approve"}}, "mode": "live", "render": False})
    v = _settle(r.s)
    assert v["state"] == "failed" and "segment" not in v["error"], v["error"]


def test_a_persons_stop_is_logged_as_stopped_not_failed(tmp_path, monkeypatch):
    _, _, _, lines = _stopped_in_the_storyline(tmp_path, monkeypatch)
    assert not [x for x in lines if "event=failed" in x], "a Stop is not a failure"
    end = [x for x in lines if "event=end" in x and "status=stopped" in x]
    assert len(end) == 1 and "by=person" in end[0]
