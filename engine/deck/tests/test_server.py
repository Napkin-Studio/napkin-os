"""The Deck Maker engine server on the Fernley recording: the three gates, the refusals, one run at a time, a failure shown as a
failure, the cost cap. No model and no renderer: replay copies recorded stages, and the last step runs with render false (LibreOffice is
not needed) or is refused before it starts. Run from ``engine/``: ``PYTHONPATH=. python3 -m pytest -q deck/tests/test_server.py``.
"""
from __future__ import annotations

import json
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

import pytest

from deck import server as srv, spec

FERN = Path(__file__).parent / "fixtures" / "fernley"
PROMPT = (FERN / "prompt.txt").read_text().strip()
INPUTS = {"prompt": {"text": PROMPT, "client": "Fernley Drinks Ltd (FICTIONAL)", "project": "Fernley Tea 2027", "agency": ""}, "kind": "agency", "format": "pitch"}


@pytest.fixture
def engine(tmp_path):
    """A server on a spare port with the recording to replay and live off."""
    cfg = srv.Settings({"NAPKIN_DECK_DATA": str(tmp_path / "runs"), "NAPKIN_DECK_REPLAY": str(FERN / "stages"), "NAPKIN_DECK_PORT": "0"})
    httpd = srv.serve(cfg)
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    base = f"http://127.0.0.1:{httpd.server_address[1]}"
    yield type("E", (), {"base": base, "cfg": cfg, "dir": tmp_path / "runs", "httpd": httpd})
    httpd.shutdown()


def call(base: str, path: str, body: dict | None = None):
    req = urllib.request.Request(base + path, data=None if body is None else json.dumps(body).encode(), method="GET" if body is None else "POST",
                                 headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return r.status, json.loads(r.read() or b"{}") if "json" in (r.headers.get("Content-Type") or "") else r.read()
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"{}")


def wait(base: str, doc: str, until=("gate", "done", "failed")) -> dict:
    end = time.time() + 20
    while time.time() < end:
        _, v = call(base, f"/run/{doc}")
        if v["state"] in until:
            return v
        time.sleep(0.05)
    raise AssertionError("the run did not settle")


def start(e, doc="doc1", approvals=None, **kw):
    return call(e.base, "/run", {"doc": doc, "inputs": INPUTS, "approvals": approvals or {}, "mode": "replay", "render": False, "stop_at_every_step": True, **kw})   # all three gates held, as before the straight-through run (DECK_AUTOPICK)


def stage_files(e, doc="doc1") -> set[str]:
    return {p.name for p in (e.dir / doc).glob("*/stages/*.json")}


def test_status_says_what_is_on(engine):
    status, s = call(engine.base, "/status")
    assert status == 200 and s == {"ok": True, "live": False, "replay": True, "max_usd": 2.0, "max_runs": srv.DEFAULT_MAX_RUNS, "building": [], "waiting": [],
                                   "types": srv.type_offers()}   # deck-types: what the picker may offer


def test_the_run_stops_at_the_storyline_gate_and_nothing_after_it_runs(engine):
    status, first = start(engine)
    assert status == 202
    v = wait(engine.base, "doc1")
    assert v["state"] == "gate" and v["run"]["gate"]["id"] == "storyline" and v["run"]["gate"]["beats"]
    assert {"b_storyline.json", "insight_judge.json"} <= stage_files(engine)
    assert not stage_files(engine) & {"c_territories.json", "d_idea.json", "fit.json", "e_copy.json", "red_team.json"}


def test_each_approval_runs_only_the_next_stage_up_to_the_next_gate(engine):
    start(engine); wait(engine.base, "doc1")
    start(engine, approvals={"storyline": {"decision": "approve"}})
    v = wait(engine.base, "doc1")
    assert v["run"]["gate"]["id"] == "territories" and len(v["run"]["gate"]["territories"]) == 3
    assert "c_territories.json" in stage_files(engine) and "d_idea.json" not in stage_files(engine)
    start(engine, approvals={"storyline": {"decision": "approve"}, "territories": {"decision": "approve", "picked": v["run"]["gate"]["first_pick"]}})
    v = wait(engine.base, "doc1")
    assert v["run"]["gate"]["id"] == "idea" and v["run"]["gate"]["idea"]["executions"]
    assert "d_idea.json" in stage_files(engine) and "fit.json" not in stage_files(engine)


def test_after_the_last_gate_the_deck_is_built_and_the_document_gets_everything_the_screens_read(engine):
    done = {"storyline": {"decision": "approve"}, "territories": {"decision": "approve"}, "idea": {"decision": "approve"}}
    start(engine); wait(engine.base, "doc1")
    for k in ("storyline", "territories"):
        start(engine, approvals={g: done[g] for g in list(done)[: list(done).index(k) + 1]}); wait(engine.base, "doc1")
    start(engine, approvals=done)
    v = wait(engine.base, "doc1")
    assert v["state"] == "done" and v["run"]["stage"] == "review" and v["run"]["done"]["slides"] > 0
    p = v["payload"]
    assert set(p) == {"deck", "validation", "evidence", "report", "exports", "done"} and p["deck"]["order"] and p["evidence"]
    assert p["report"]["cost_usd"] == 0 and p["report"]["mode"] == "replay" and p["exports"] == ({"notes": p["exports"]["notes"], "coverage": p["exports"]["coverage"]} if spec.RESERVE else {})   # under the reserve rule the run writes the working notes and the coverage
    assert call(engine.base, "/file/doc1/deck.pdf")[0] == 404, "a file that was not written is not served"


def test_an_old_approval_never_skips_the_gate_of_a_new_run(engine):
    everything = {g: {"decision": "approve"} for g in ("storyline", "territories", "idea")}
    start(engine, doc="fresh", approvals=everything)
    v = wait(engine.base, "fresh")
    assert v["state"] == "gate" and v["run"]["gate"]["id"] == "storyline", "approved before the storyline existed: it is still shown"


def test_a_changed_prompt_starts_the_run_again(engine):
    start(engine); wait(engine.base, "doc1")
    other = {**INPUTS, "prompt": {**INPUTS["prompt"], "text": PROMPT + " And make it playful."}}
    call(engine.base, "/run", {"doc": "doc1", "inputs": other, "approvals": {"storyline": {"decision": "approve"}}, "mode": "replay", "render": False})
    v = wait(engine.base, "doc1")
    assert v["run"]["gate"]["id"] == "storyline" and len([p for p in (engine.dir / "doc1").iterdir() if p.is_dir()]) == 2   # two run folders, beside current.json


def test_an_approval_that_adds_a_decision_goes_on_in_the_same_run(engine):
    # fix-deck-approval-loop: approving the storyline appends a decision to the chain the deck carries; the run must go on to gate 2
    # (until c) from the recorded storyline, not open a fresh folder and run the storyline again (until b)
    members = {"facts": [], "findings": [], "sources": [], "decisions": [{"id": "dc_1", "kind": "verdict", "polarity": "good", "targets": ["f_1"]}]}
    start(engine, members=members); wait(engine.base, "doc1")
    more = {**members, "decisions": [*members["decisions"], {"id": "dc_2", "kind": "edit", "by": "human:sai", "targets": ["doc1#inputs.approvals"]}]}
    start(engine, approvals={"storyline": {"decision": "approve"}}, members=more)
    v = wait(engine.base, "doc1")
    assert v["run"]["gate"]["id"] == "territories" and "c_territories.json" in stage_files(engine)
    assert len([p for p in (engine.dir / "doc1").iterdir() if p.is_dir()]) == 1, "one run folder: the storyline was not run again"


@pytest.mark.parametrize("body,status,kind", [
    ({"doc": "d", "inputs": {**INPUTS, "prompt": {"text": "  "}}}, 400, "no_inputs"),
    ({"doc": "../x", "inputs": INPUTS}, 400, "bad_doc"),
    ({"doc": ".hidden", "inputs": INPUTS}, 400, "bad_doc"),
    ({"doc": "d", "inputs": {**INPUTS, "kind": "tender"}}, 400, "unsupported_kind"),
    ({"doc": "d", "inputs": {**INPUTS, "format": "huge"}}, 400, "bad_request"),
    ({"doc": "d", "inputs": INPUTS, "mode": "live"}, 403, "live_off"),
    ({"doc": "d", "inputs": INPUTS, "mode": "teleport"}, 400, "bad_request"),
    ({"doc": "d", "inputs": INPUTS, "approvals": {"storyline": {"decision": "edit"}}}, 400, "not_supported"),
])
def test_a_request_the_server_will_not_run_is_refused_with_why(engine, body, status, kind):
    got, err = call(engine.base, "/run", body)
    assert got == status and err["error"]["type"] == kind and err["error"]["message"]
    assert not any(engine.dir.glob("*")), "nothing is written for a refused request"


def test_without_a_recording_or_live_the_server_says_so(tmp_path):
    cfg = srv.Settings({"NAPKIN_DECK_DATA": str(tmp_path), "NAPKIN_DECK_PORT": "0"})
    with pytest.raises(srv.Refused) as e:
        srv.Server(cfg).run({"doc": "d", "inputs": INPUTS})
    assert e.value.status == 409 and e.value.kind == "no_recording"


def test_one_run_per_document_a_second_of_the_same_is_refused_another_document_builds(engine, monkeypatch):
    gate, go = threading.Event(), threading.Event()
    real = srv.Server.call_engine

    def slow(self, d, req, until):
        gate.set()
        go.wait(10)
        return real(self, d, req, until)
    monkeypatch.setattr(srv.Server, "call_engine", slow)
    start(engine)
    assert gate.wait(10)
    status, err = start(engine)
    assert status == 409 and err["error"]["type"] == "job_state"
    assert start(engine, doc="other")[0] == 202, "another person's deck is not held up (UAT 2026-11-26)"
    assert "doc1" in call(engine.base, "/status")[1]["building"]
    go.set()
    assert wait(engine.base, "doc1")["state"] == "gate" and wait(engine.base, "other")["state"] == "gate"


def test_an_engine_failure_is_a_failed_stage_with_its_message_and_no_payload(engine, monkeypatch):
    def boom(self, d, req, until):
        raise RuntimeError("the model said no")
    monkeypatch.setattr(srv.Server, "call_engine", boom)
    start(engine)
    v = wait(engine.base, "doc1")
    assert v["state"] == "failed" and "the model said no" in v["error"]["message"] and v["error"]["retryable"] is True
    assert v["run"]["state"] == "failed" and v["run"]["error"] == v["error"] and "payload" not in v
    assert call(engine.base, "/status")[1]["building"] == [], "a failed run frees its slot"


def test_the_last_step_without_a_renderer_is_refused_before_it_starts(engine, monkeypatch):
    done = {"storyline": {"decision": "approve"}, "territories": {"decision": "approve"}, "idea": {"decision": "approve"}}
    start(engine); wait(engine.base, "doc1")
    start(engine, approvals={"storyline": done["storyline"]}); wait(engine.base, "doc1")
    start(engine, approvals={k: done[k] for k in ("storyline", "territories")}); wait(engine.base, "doc1")
    monkeypatch.setattr(srv.shutil, "which", lambda name: None)
    status, err = call(engine.base, "/run", {"doc": "doc1", "inputs": INPUTS, "approvals": done, "mode": "replay", "stop_at_every_step": True})
    assert status == 409 and err["error"]["type"] == "no_renderer" and "soffice" in err["error"]["message"]


def test_web_render_builds_the_pptx_and_the_web_deck_with_no_libreoffice(engine, monkeypatch):
    """deck-cloud: NAPKIN_DECK_RENDER=web. No soffice or pdftoppm: the last step is not refused, deck.pptx and deck.html are written,
    no deck.pdf is, and the report says the PowerPoint was not visually checked."""
    done = {"storyline": {"decision": "approve"}, "territories": {"decision": "approve"}, "idea": {"decision": "approve"}}
    start(engine); wait(engine.base, "doc1")
    start(engine, approvals={"storyline": done["storyline"]}); wait(engine.base, "doc1")
    start(engine, approvals={k: done[k] for k in ("storyline", "territories")}); wait(engine.base, "doc1")
    monkeypatch.setattr(srv.shutil, "which", lambda name: None)
    monkeypatch.setenv("NAPKIN_DECK_RENDER", "web")
    status, _ = call(engine.base, "/run", {"doc": "doc1", "inputs": INPUTS, "approvals": done, "mode": "replay", "stop_at_every_step": True})
    assert status == 202
    v = wait(engine.base, "doc1")
    assert v["state"] == "done", v
    files = {p.name for p in (engine.dir / "doc1").rglob("*") if p.is_file()}
    assert {"deck.pptx", "deck.html"} <= files and "deck.pdf" not in files
    assert "not visually checked" in v["payload"]["report"]["qa"]
    assert set(v["payload"]["exports"]) == {"web", "pptx"} | ({"notes", "coverage"} if spec.RESERVE else set())   # the reserve rule writes the two working files


def test_a_territory_picked_in_a_replay_is_said_not_applied(engine):
    start(engine); wait(engine.base, "doc1")
    _, v = start(engine, approvals={"storyline": {"decision": "approve"}}); v = wait(engine.base, "doc1")
    other = next(t["id"] for t in v["run"]["gate"]["territories"] if t["id"] != v["run"]["gate"]["first_pick"])
    chosen = json.loads(next((engine.dir / "doc1").glob("*/stages/c_territories.json")).read_text())["chosen"]
    start(engine, approvals={"storyline": {"decision": "approve"}, "territories": {"decision": "approve", "picked": other}})
    v = wait(engine.base, "doc1")
    if other != chosen:
        assert any("you picked" in n for n in v["notices"])


def test_live_stops_at_the_cap_before_it_spends_more(tmp_path):
    cfg = srv.Settings({"NAPKIN_DECK_DATA": str(tmp_path), "NAPKIN_DECK_REPLAY": str(FERN / "stages"), "NAPKIN_DECK_LIVE": "1", "NAPKIN_DECK_MAX_USD": "0.05"})
    s = srv.Server(cfg)
    s.run({"doc": "d", "inputs": INPUTS, "mode": "replay", "render": False})   # the recording's stages, which cost money when they were recorded
    while s.docs["d"].running():
        time.sleep(0.05)
    with pytest.raises(srv.Refused) as e:
        s.run({"doc": "d", "inputs": INPUTS, "mode": "live", "approvals": {"storyline": {"decision": "approve"}}, "render": False})
    assert e.value.status == 402 and e.value.kind == "cost_cap" and e.value.message == srv.COST_CAP
    assert "NAPKIN_DECK_MAX_USD" not in e.value.message, "the person reads plain words, never the setting's name"


def test_the_cap_adds_what_each_call_cost_and_refuses_the_next():
    cap = srv.Cap(1.0, already=0.4)
    cap.check()
    cap.add(0.5)
    cap.check()
    cap.add("0.2")
    with pytest.raises(srv.Refused):
        cap.check()
    cap.add(None); cap.add("x")   # a call that gave no figure adds nothing and never breaks the sum


def test_a_file_is_served_only_by_name_from_its_own_documents_folder(engine):
    assert call(engine.base, "/file/doc1/deck.html")[0] == 404
    assert call(engine.base, "/file/doc1/..%2F..%2Fsecret")[0] in (400, 404)
    assert call(engine.base, "/nope")[0] == 404


def test_a_segment_that_stops_at_the_storyline_never_shows_the_territories_as_under_way(engine, monkeypatch):
    """The screen said 'Drafting the territories, storyline approved' while the engine was still finishing the storyline: the guess of the
    step under way looked past the segment's stop. It looks only as far as the segment goes."""
    gate, go = threading.Event(), threading.Event()
    real = srv.Server.call_engine

    def slow(self, d, req, until):
        self.seed(d, req, until)   # the storyline files are written; the segment is still finishing (the judge, the retry)
        gate.set()
        go.wait(10)
        return real(self, d, req, until)
    monkeypatch.setattr(srv.Server, "call_engine", slow)
    start(engine)
    assert gate.wait(10)
    v = call(engine.base, "/run/doc1")[1]
    assert v["state"] == "building" and v["run"]["stage"] == "storyline", v["run"]["stage"]
    rows = {r["id"]: r["status"] for r in v["run"]["stages"]}
    assert rows["storyline"] == "now" and rows["territories"] == "next", rows
    go.set()
    assert wait(engine.base, "doc1")["run"]["gate"]["id"] == "storyline"


def test_the_guess_follows_the_stages_that_exist_up_to_the_stop(tmp_path):
    cfg = srv.Settings({"NAPKIN_DECK_DATA": str(tmp_path), "NAPKIN_DECK_REPLAY": str(FERN / "stages"), "NAPKIN_DECK_PORT": "0"})
    s = srv.Server(cfg)
    d = srv.Doc(tmp_path, "g")
    d.folder = tmp_path / "g" / "k"
    d.stages.mkdir(parents=True)
    d.state, d.req, d.until, d.summary = "building", {"kind": "agency"}, "b", {"needs_intake": False}
    guess = lambda *names: ([(d.stages / n).write_bytes((FERN / "stages" / n).read_bytes()) for n in names], s.guess_step(d))[1]  # noqa: E731
    assert guess() == "a"                                         # nothing yet; the intake is not needed
    assert guess("a_requirements.json") == "b"
    assert guess("b_storyline.json") == "insight_judge"           # the storyline is written, its judge is not
    assert guess("insight_judge.json") == "b"                     # all of it exists: the segment is finishing, still on the storyline
    d.until = "c"
    assert guess() == "c"
    d.until = "b"
    d.state = "gate"
    assert s.guess_step(d) is None


def test_call_engine_runs_the_qa_and_passes_the_text_mode_the_pins_and_the_persons_yes(tmp_path, monkeypatch):
    """deck-repair-loop: the server no longer passes --no-qa (the repair loop reads the QA), and the request's text_mode, pinned slides and
    approve_shorten reach the engine as flags. No engine runs: run_deck.main is a recorder."""
    cfg = srv.Settings({"NAPKIN_DECK_DATA": str(tmp_path / "runs"), "NAPKIN_DECK_REPLAY": str(FERN / "stages"), "NAPKIN_DECK_PORT": "0"})
    s = srv.Server(cfg)
    d = srv.Doc(tmp_path / "doc", "doc")
    d.folder = tmp_path / "doc" / "k"
    seen = []
    monkeypatch.setattr(srv.run_deck, "main", lambda argv: seen.append(list(argv)) or {})
    inp = {**INPUTS, "text_mode": "condense", "review": {"pinned": {"s03": {"by": "human:sai", "at": "2026-11-17"}}}, "approve_shorten": "apv_0123456789ab"}
    req = srv.validate_request({"doc": "doc", "inputs": inp, "mode": "replay", "render": True}, cfg)
    s.call_engine(d, req, None)
    argv = seen[0]
    assert "--no-qa" not in argv and argv[argv.index("--text-mode") + 1] == "condense" and argv[argv.index("--approve-shorten") + 1] == "apv_0123456789ab"
    assert json.loads(Path(argv[argv.index("--review") + 1]).read_text()) == {"pinned": inp["review"]["pinned"]}
    plain = srv.validate_request({"doc": "doc", "inputs": INPUTS, "mode": "replay", "render": True}, cfg)
    s.call_engine(d, plain, None)
    assert not {"--text-mode", "--review", "--approve-shorten", "--no-qa"} & set(seen[1])


def _built_web_deck(engine, monkeypatch, doc="doc1"):
    done = {"storyline": {"decision": "approve"}, "territories": {"decision": "approve"}, "idea": {"decision": "approve"}}
    start(engine, doc=doc); wait(engine.base, doc)
    start(engine, doc=doc, approvals={"storyline": done["storyline"]}); wait(engine.base, doc)
    start(engine, doc=doc, approvals={k: done[k] for k in ("storyline", "territories")}); wait(engine.base, doc)
    monkeypatch.setattr(srv.shutil, "which", lambda name: None)
    monkeypatch.setenv("NAPKIN_DECK_RENDER", "web")
    call(engine.base, "/run", {"doc": doc, "inputs": INPUTS, "approvals": done, "mode": "replay", "stop_at_every_step": True})
    return wait(engine.base, doc)


def test_a_built_deck_is_still_served_after_the_engine_restarts(engine, monkeypatch):
    """UAT 2026-11-26: a deploy restarted the engine and a finished deck's Export said 'no deck.pptx' though its files were on the run
    disk: the engine knew its documents only in memory. A new server on the same data folder finds the document's last run again."""
    v = _built_web_deck(engine, monkeypatch)
    assert v["state"] == "done"
    fresh = srv.Server(engine.cfg)   # what a restarted engine is: nothing in memory, the same data folder
    data, ctype = fresh.file("doc1", "deck.pptx")
    assert data[:2] == b"PK" and "presentation" in ctype
    again = fresh.get("doc1")
    assert again["state"] == "done" and again["payload"]["exports"] == v["payload"]["exports"]
    assert again["run"]["done"] == v["run"]["done"]


def test_the_working_notes_and_the_coverage_are_listed_and_served_by_name(engine, monkeypatch):
    """The Deck page's Working notes and Coverage downloads: the engine lists the two working files with the exports (names and sizes) and
    serves them by name, the notes as markdown; a name that is not on the list is still refused. (run_deck._write_working_files writes them
    under the reserve rule; here they are put beside a built deck as it would.)"""
    from deck import run_state as rs
    v = _built_web_deck(engine, monkeypatch)
    assert v["state"] == "done" and ("notes" in v["payload"]["exports"]) is bool(spec.RESERVE), "a file that does not exist is not listed"
    out = next(p.parent for p in (engine.dir / "doc1").rglob("deck.html"))
    (out / "working_notes.md").write_text("# Working notes: Fernley\n\nFor the team, not the client.\n")
    (out / "coverage.json").write_text(json.dumps({"rows": [], "answered": 0, "open": 0}))
    ex = rs.exports_for(out)
    assert ex["notes"] == {"file": "working_notes.md", "bytes": (out / "working_notes.md").stat().st_size}
    assert ex["coverage"] == {"file": "coverage.json", "bytes": (out / "coverage.json").stat().st_size}
    data, ctype = srv.Server(engine.cfg).file("doc1", "working_notes.md")
    assert data.startswith(b"# Working notes") and ctype.startswith("text/markdown")
    status, cov = call(engine.base, "/file/doc1/coverage.json")
    assert status == 200 and cov == {"rows": [], "answered": 0, "open": 0}
    assert call(engine.base, "/file/doc1/deck.json")[0] == 404, "only the listed files are served"


def test_a_build_the_restart_cut_short_says_build_again(engine):
    """A segment the restart killed was 'building' on disk: after the restart it is a failed step that may be run again, never a run
    that looks under way forever."""
    start(engine); v = wait(engine.base, "doc1")
    snap = engine.dir / "doc1" / srv.CURRENT
    rec = json.loads(snap.read_text())
    snap.write_text(json.dumps({**rec, "state": "building", "held": None}))
    again = srv.Server(engine.cfg).get("doc1")
    assert again["state"] == "failed" and again["error"]["retryable"] is True
    assert "restarted" in again["error"]["message"] and "Build" in again["error"]["message"]


def test_a_document_the_engine_never_ran_is_still_no_run(engine):
    with pytest.raises(srv.Refused) as e:
        srv.Server(engine.cfg).get("never")
    assert e.value.status == 404 and e.value.kind == "no_run"


# ── package 58: an attached plain-text file is read as a source ──────────────────────────────────────────────────────────────────
BRIEF_TXT = ("Zestcrate (FICTIONAL) client brief\n\nZestcrate delivers 14,000 citrus boxes a month to offices in three cities.\n"
             "Objective: grow repeat orders by 20% in 2027.\nAudience: office managers who order for 30 or more people.\n")
DOCS = [{"name": "zestcrate-brief.txt", "text": BRIEF_TXT}]


def test_an_attached_text_document_reaches_the_engine_as_a_source(tmp_path, monkeypatch):
    """The middleware sends the page's kept words as documents; the server writes each under its own name and passes it as --doc, so
    run_deck reads it. Before package 58 the request carried no documents and the deck was built from the prompt alone."""
    cfg = srv.Settings({"NAPKIN_DECK_DATA": str(tmp_path / "runs"), "NAPKIN_DECK_REPLAY": str(FERN / "stages"), "NAPKIN_DECK_PORT": "0"})
    s = srv.Server(cfg)
    d = srv.Doc(tmp_path / "doc", "doc")
    d.folder = tmp_path / "doc" / "k"
    seen = []
    monkeypatch.setattr(srv.run_deck, "main", lambda argv: seen.append(list(argv)) or {})
    req = srv.validate_request({"doc": "doc", "inputs": INPUTS, "documents": DOCS, "mode": "replay", "render": True}, cfg)
    s.call_engine(d, req, None)
    argv = seen[0]
    key, _, path = argv[argv.index("--doc") + 1].partition("=")
    assert key == "zestcrate_brief" and Path(path).name == "zestcrate-brief.txt" and Path(path).read_text() == BRIEF_TXT
    s.call_engine(d, srv.validate_request({"doc": "doc", "inputs": INPUTS, "mode": "replay", "render": True}, cfg), None)
    assert "--doc" not in seen[1], "a request with no documents passes none"
    assert not (tmp_path / "doc" / "documents").exists(), "a document taken off the deck is not read again"


def test_the_engine_reads_the_written_document_and_built_from_names_it(tmp_path):
    """What run_deck makes of the server's --doc: the text is read (a .txt goes through brief_ingest), and built_from names the file."""
    from deck import inputs, intake
    argv = srv.doc_args(tmp_path, DOCS + [{"name": "notes/scan.pdf", "text": "Scan transcript: 9 stores."}])
    docs = [tuple(argv[i + 1].split("=", 1)) for i in range(0, len(argv), 2)]
    inp = inputs.load(None, docs=[(k, Path(p)) for k, p in docs], prompt_text="Pitch for Zestcrate")
    assert inp.docs["zestcrate_brief"]["text"] == BRIEF_TXT and "14,000" in inp.docs["zestcrate_brief"]["text"]
    assert inp.docs["scan_pdf"]["text"] == "Scan transcript: 9 stores.", "words sent under a PDF's name are read as the text they are"
    bf = intake.tier(inp)
    assert bf["tier"] == "prompt+documents" and bf["documents"] == ["zestcrate-brief.txt", "scan.pdf.txt"]


def test_attaching_a_document_starts_a_fresh_run():
    base = {"inputs": INPUTS}
    assert srv.inputs_key(INPUTS, {**base, "documents": []}) == srv.inputs_key(INPUTS, base), "no documents: the key it always had"
    with_doc = srv.inputs_key(INPUTS, {**base, "documents": DOCS})
    assert with_doc != srv.inputs_key(INPUTS, base)
    assert with_doc != srv.inputs_key(INPUTS, {**base, "documents": [{**DOCS[0], "text": BRIEF_TXT + "Budget: 80k.\n"}]})


@pytest.mark.parametrize("docs", [
    "zestcrate-brief.txt",
    [{"name": "a.txt"}],
    [{"name": "", "text": "words"}],
    [{"name": "a.txt", "text": "   "}],
    [{"name": "a.txt", "text": "x" * (srv.DOC_TEXT_MAX + 1)}],
    [{"name": "a.txt", "text": "one"}, {"name": "a.txt", "text": "two"}],
    [{"name": f"d{i}.txt", "text": "w"} for i in range(srv.DOC_MAX + 1)],
])
def test_malformed_documents_are_refused_before_any_run(engine, docs):
    got, err = call(engine.base, "/run", {"doc": "d", "inputs": INPUTS, "documents": docs, "mode": "replay"})
    assert got == 400 and err["error"]["type"] == "bad_request" and "documents" in err["error"]["message"]
    assert not any(engine.dir.glob("*")), "nothing is written for a refused request"


def test_a_deck_built_with_an_attached_document_names_it_in_built_from(engine, monkeypatch):
    """End to end on the recording: the attached brief is a source of the built deck, so the 'Built from' line names it."""
    done = {"storyline": {"decision": "approve"}, "territories": {"decision": "approve"}, "idea": {"decision": "approve"}}
    for gates in ((), ("storyline",), ("storyline", "territories")):
        start(engine, doc="zc", approvals={g: done[g] for g in gates}, documents=DOCS); wait(engine.base, "zc")
    monkeypatch.setattr(srv.shutil, "which", lambda name: None)
    monkeypatch.setenv("NAPKIN_DECK_RENDER", "web")
    call(engine.base, "/run", {"doc": "zc", "inputs": INPUTS, "approvals": done, "mode": "replay", "documents": DOCS})
    v = wait(engine.base, "zc")
    assert v["state"] == "done", v.get("error")
    deck = json.loads(next((engine.dir / "zc").rglob("out*/deck.json")).read_text())
    bf = deck["meta"]["built_from"]
    assert bf["documents"] == ["zestcrate-brief.txt"] and bf["tier"] == "prompt+documents"
    assert deck["meta"]["coverage"]["docs"] == {"zestcrate_brief": len(BRIEF_TXT)}


# ── package 60 (owner decision): no prompt but a readable document builds a polished deck of the document ─────────────────────────
LABELLED_TXT = ("Brand-new stores open in spring.\nClient: Zestcrate (FICTIONAL) is launching office boxes\nProject: To confirm: Citrus at work 2027\n"
                "Zestcrate delivers 14,000 citrus boxes a month.\n")
EMPTY = {**INPUTS, "prompt": {"text": "  ", "client": "", "project": "", "agency": ""}}


def test_no_prompt_and_a_readable_document_runs_on_a_default_prompt_with_names_from_the_document(tmp_path, monkeypatch):
    cfg = srv.Settings({"NAPKIN_DECK_DATA": str(tmp_path / "runs"), "NAPKIN_DECK_REPLAY": str(FERN / "stages"), "NAPKIN_DECK_PORT": "0"})
    docs = [{"name": "zestcrate-brief.txt", "text": LABELLED_TXT}]
    req = srv.validate_request({"doc": "doc", "inputs": EMPTY, "documents": docs, "mode": "replay"}, cfg)
    assert req["doc_only"] == "zestcrate-brief.txt"
    assert req["prompt"]["text"].startswith("Turn the attached document (zestcrate-brief.txt) into a polished pitch deck")
    assert (req["prompt"]["client"], req["prompt"]["project"]) == ("Zestcrate", "Citrus at work 2027"), "'Brand-new' is not a label"
    assert req["inputs"]["prompt"]["text"] == "  ", "the document's inputs are not rewritten: the run key stays the person's"
    seen = []
    monkeypatch.setattr(srv.run_deck, "main", lambda argv: seen.append(list(argv)) or {})
    d = srv.Doc(tmp_path / "doc", "doc")
    d.folder = tmp_path / "doc" / "k"
    srv.Server(cfg).call_engine(d, req, None)
    argv = seen[0]
    assert argv[argv.index("--prompt-text") + 1] == req["prompt"]["text"] and "--doc" in argv
    assert argv[argv.index("--client") + 1] == "Zestcrate" and argv[argv.index("--project") + 1] == "Citrus at work 2027"
    mine = srv.validate_request({"doc": "doc", "inputs": {**EMPTY, "prompt": {**EMPTY["prompt"], "client": "Zest Co"}}, "documents": docs,
                                 "mode": "replay"}, cfg)
    assert mine["prompt"]["client"] == "Zest Co", "a client the person typed wins over the document's"


def test_a_given_prompt_stays_the_lead_when_a_document_is_attached(tmp_path):
    cfg = srv.Settings({"NAPKIN_DECK_DATA": str(tmp_path / "runs"), "NAPKIN_DECK_REPLAY": str(FERN / "stages"), "NAPKIN_DECK_PORT": "0"})
    req = srv.validate_request({"doc": "doc", "inputs": INPUTS, "documents": DOCS, "mode": "replay"}, cfg)
    assert req["prompt"] == INPUTS["prompt"] and req["doc_only"] is None


def test_the_names_of_several_documents_and_the_line_the_page_shows():
    two = [{"name": "a.txt", "text": "x"}, {"name": "b.md", "text": "y"}]
    assert srv.doc_only_name(two) == "a.txt and b.md" and srv.doc_only_name(two + [{"name": "c.txt", "text": "z"}]) == "a.txt and 2 more documents"
    assert srv.doc_only_line("a.txt") == "No prompt given: building a polished deck from a.txt."
    assert "the attached documents (a.txt and b.md)" in srv.doc_only_prompt({}, two)["text"]
    assert srv.doc_names([{"name": "a.txt", "text": BRIEF_TXT}]) == {"client": "", "project": ""}, "an unlabelled document: nothing is guessed"


def test_a_deck_from_a_document_alone_builds_and_says_so_on_the_page(engine):
    status, _ = call(engine.base, "/run", {"doc": "solo", "inputs": EMPTY, "approvals": {}, "mode": "replay", "render": False, "documents": DOCS})
    assert status == 202
    v = wait(engine.base, "solo")
    assert v["state"] == "gate" and v["run"]["gate"]["id"] == "storyline"
    assert "No prompt given: building a polished deck from zestcrate-brief.txt." in v["notices"]
    got, err = call(engine.base, "/run", {"doc": "none", "inputs": EMPTY, "mode": "replay"})
    assert got == 400 and err["error"]["type"] == "no_inputs" and "no readable document" in err["error"]["message"]


def test_the_runs_cost_is_this_runs_spend_not_the_decks_life(monkeypatch):
    """PR 434 review: run.cost_usd was the deck's lifetime spend, so a rebuild from recorded stages that spent nothing read "$1.14 so far".
    It is the spend since the segment started; a document read back after a restart (no start recorded) reports 0, never its lifetime."""
    from deck import server as srv_mod
    d = srv_mod.Doc.__new__(srv_mod.Doc)
    s = srv_mod.Server.__new__(srv_mod.Server)
    spent = {"v": 1.14}
    monkeypatch.setattr(srv_mod.Server, "spent_of", lambda self, doc, lost=0.0: spent["v"])
    d.spent0 = 1.14
    assert s.run_cost(d) == 0.0, "a rebuild that has spent nothing yet"
    spent["v"] = 1.5
    assert abs(s.run_cost(d) - 0.36) < 1e-9
    d.spent0 = None
    assert s.run_cost(d) == 0.0



def test_a_finished_segment_is_saved_the_moment_it_says_done(engine, monkeypatch):
    """CI 2026-12-10: a view said done while status.json still said building, so an engine restarted in between reported the finished
    deck as failed. The state is written to disk under the lock that sets it."""
    seen = []
    real = srv.Server.log_end

    def check(self, d, *a, **k):
        f = d.folder / "status.json"
        seen.append(json.loads(f.read_text()).get("state") if f.exists() else None)
        return real(self, d, *a, **k)
    monkeypatch.setattr(srv.Server, "log_end", check)
    v = _built_web_deck(engine, monkeypatch)
    assert v["state"] == "done" and seen and seen[-1] == "done"
