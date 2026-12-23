"""Package 45 (owner, 2026-12-06): on staging, Deck pictures are on from day one. With NAPKIN_DECK_IMAGES=1 and a Runway key the server's
build runs the picture step in ``auto``: the engine says yes to its own cost card, stage g included, up to the deck's cap, and never stops
at the card waiting for ``--images subjects --yes-cost``. With pictures off on the engine, no key, or the person's switch off, nothing is
made or spent; with pictures on and no key the page says so. Offline: the Fernley recording (an invented client) through the real server
and run_deck; Runway, the guard and stage g are the recorded fakes of test_images_gen (no network, no spend)."""
from __future__ import annotations

import json

from deck import imagegen
from deck import server as srv
from deck.tests.test_images_gen import hermetic, wire   # noqa: F401  (fixtures)
from deck.tests.test_runlog import GATES, INPUTS, lines, replay_server, settle
from visuals import jobs, runway

KEY = "rw_TEST_KEY_45"


def _build(s: srv.Server, doc: str = "doc1", **extra) -> dict:
    """Press Build the way the page does on the recording, each gate approved in turn; ``extra`` goes on every request (the look)."""
    v, given = None, {}
    for gate in (None, *GATES):
        if gate:
            given[gate] = {"decision": "approve"}
        s.run({"doc": doc, "inputs": INPUTS, "approvals": dict(given), "mode": "replay", "render": False, **extra})
        v = settle(s, doc)
        if v["state"] != "gate":
            break
    return v


def _report(s: srv.Server, doc: str = "doc1") -> dict:
    return json.loads((s.docs[doc].out / "report.json").read_text())


def _record_argv(monkeypatch) -> list:
    """The picture flags each segment hands run_deck (the real run_deck still runs)."""
    seen, real = [], srv.run_deck.main

    def main(argv):
        seen.append(list(argv))
        return real(argv)
    monkeypatch.setattr(srv.run_deck, "main", main)
    return seen


def _images_flag(seen: list) -> str:
    last = seen[-1]
    return last[last.index("--images") + 1]


def _no_calls(monkeypatch):
    """Runway and stage g as fakes that fail the test if anything calls them."""
    def boom(*a, **k):
        raise AssertionError("a picture call was made with picture making off")
    monkeypatch.setattr(imagegen, "CLIENT_FACTORY", boom)
    monkeypatch.setattr(imagegen, "SUBJECTS_CALL", boom)
    monkeypatch.setattr(runway, "Client", boom)


def test_pictures_on_with_a_key_make_the_pictures_without_a_card(tmp_path, monkeypatch):
    """Before (the evidence): a build stopped at the cost card and spent $0. Now the server's build is ``auto``: stage g and the short
    slots' pictures are made at once, no card waits for a yes, and run.images says what the deck spent, stage g counted."""
    fake = wire(monkeypatch)
    seen = _record_argv(monkeypatch)
    s = replay_server(tmp_path, NAPKIN_DECK_IMAGES="1", RUNWAYML_API_SECRET=KEY)
    v = _build(s)
    assert v["state"] == "done" and _images_flag(seen) == "auto" and "--yes-cost" not in seen[-1]
    rep = _report(s)
    im, pics = rep["images"], rep["pictures"]
    assert im["mode"] == "auto" and im["cards"] == {} and im["made"] > 0 and len(fake.posts) == im["made"]
    assert pics["auto"] is True and pics["made"] == im["made"] and pics["short"] == [] and "(making pictures is off)" not in pics["line"]
    led = jobs.Ledger(s.s.data / "ledger.jsonl", "doc1")
    assert any(x.get("kind") == "subjects" for x in led.lines()), "stage g is on the deck's ledger"
    spent = jobs.spent_usd(jobs.load_manifest(s.docs["doc1"].root / "images"), led)
    assert 0.05 < spent <= 2.0 and abs(spent - im["spent_usd"]) < 1e-6   # stage g ($0.05) and the pictures, inside the $2.00 cap
    assert v["run"]["images"]["state"] == "idle" and v["run"]["images"]["cards"] == {}   # nothing waits for a person
    assert abs(v["run"]["images"]["spent_usd"] - spent) < 1e-6 and v["run"]["images"]["cap_usd"] == 2.0
    assert srv.NO_PICTURE_KEY not in v["notices"]


def test_the_self_approval_never_passes_the_cap(tmp_path, monkeypatch):
    """The engine's own yes stops at the cap (here a host cap of $0.30): stage g counts inside it, and the stop is said in words."""
    monkeypatch.setenv("NAPKIN_DECK_IMAGES_MAX_USD", "0.30")
    fake = wire(monkeypatch)
    s = replay_server(tmp_path, NAPKIN_DECK_IMAGES="1", RUNWAYML_API_SECRET=KEY)
    v = _build(s)
    rep = _report(s)
    led = jobs.Ledger(s.s.data / "ledger.jsonl", "doc1")
    spent = jobs.spent_usd(jobs.load_manifest(s.docs["doc1"].root / "images"), led)
    assert v["state"] == "done" and rep["images"]["cap_usd"] == 0.3 and rep["pictures"]["cap_usd"] == 0.3
    assert spent <= 0.3 + 1e-9 and 0 < len(fake.posts) < 3   # stage g ($0.05) and one $0.20 picture fit; the rest do not
    assert rep["pictures"]["short"] and rep["pictures"]["stopped"].startswith("Not made: this deck's pictures have reached their cap")


def test_pictures_off_on_the_engine_make_nothing_even_with_a_key(tmp_path, monkeypatch):
    _no_calls(monkeypatch)
    seen = _record_argv(monkeypatch)
    s = replay_server(tmp_path, NAPKIN_DECK_IMAGES="0", RUNWAYML_API_SECRET=KEY)
    v = _build(s)
    pics = _report(s)["pictures"]
    assert v["state"] == "done" and _images_flag(seen) == "off" and "images" not in _report(s)
    assert pics["made"] == 0 and pics["spent_usd"] == 0 and pics["auto"] is False
    assert srv.NO_PICTURE_KEY not in v["notices"] and not (s.s.data / "ledger.jsonl").exists()


def test_pictures_on_without_a_key_say_so_on_the_page_and_in_the_log(tmp_path, monkeypatch, capsys):
    """Before: the build quietly made nothing (only the log's why said no_runway_key). Now the page's notices carry the line, once."""
    _no_calls(monkeypatch)
    seen = _record_argv(monkeypatch)
    s = replay_server(tmp_path, NAPKIN_DECK_IMAGES="1")
    v = _build(s)
    assert v["state"] == "done" and _images_flag(seen) == "off"
    assert v["notices"].count("Pictures are off here: no picture key") == 1
    assert _report(s)["pictures"]["made"] == 0 and _report(s)["pictures"]["spent_usd"] == 0
    pics = [x["f"] for x in lines(capsys.readouterr().out, "doc1") if x["event"] == "pictures"]
    assert pics[-1]["why"] == "no_runway_key" and pics[-1]["said"] == "Pictures are off here: no picture key"
    _build(s)   # a rebuild says it once again, not twice
    assert s.view(s.docs["doc1"])["notices"].count(srv.NO_PICTURE_KEY) == 1


def test_the_person_switched_pictures_off_so_none_are_made(tmp_path, monkeypatch):
    """'Make pictures when the deck is short' off: no stage g, no Runway call, nothing spent, even with pictures on and a key."""
    _no_calls(monkeypatch)
    seen = _record_argv(monkeypatch)
    s = replay_server(tmp_path, NAPKIN_DECK_IMAGES="1", RUNWAYML_API_SECRET=KEY)
    v = _build(s, look={"make_pictures": False})
    rep = _report(s)
    assert v["state"] == "done" and _images_flag(seen) != "auto" and "--yes-cost" not in seen[-1]
    assert rep["images"]["made"] == 0 and rep["pictures"]["made"] == 0 and rep["images"]["spent_usd"] == 0
    assert srv.NO_PICTURE_KEY not in v["notices"]
