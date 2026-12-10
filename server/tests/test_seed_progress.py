"""The seeding run shows a bar and one line per finished unit, on stderr."""

from __future__ import annotations

import io
from types import SimpleNamespace

from napkin.seed.control import Control
from napkin.seed.progress import Progress


def row(leaf="finance.banking", lens="market_structure", **kw):
    base = {"leaf": leaf, "lens": lens, "phase": "facts", "cell": "facts written", "error": None,
            "searches": 3, "sources": 6, "verified_sources": 5, "passages_kept": 14, "passages_dropped": 2,
            "facts_proposed": 9, "seconds": 41.2, "laya": {"pages": [{"chosen": True}, {"chosen": False}]}}
    return {**base, **kw}


def make(tmp_path):
    out = io.StringIO()
    usage = SimpleNamespace(calls=31, input_tokens=80_000, output_tokens=22_000)
    return Progress(Control(tmp_path), usage, out=out), out


def test_a_finished_unit_prints_what_it_found(tmp_path):
    p, out = make(tmp_path)
    p.phase("facts", 144)
    p.begin("finance.banking", "market_structure")
    p.finish(row())
    text = out.getvalue()
    assert "[facts   1/144] finance.banking / market_structure  facts written" in text
    assert "sources 6" in text and "passages 14 kept/2 dropped" in text and "laya 2 pages (1 chosen)" in text


def test_a_unit_that_found_no_sources_is_flagged(tmp_path):
    p, out = make(tmp_path)
    p.phase("facts", 2)
    p.finish(row(sources=0, verified_sources=0, passages_kept=0, facts_proposed=0))
    assert "<- no sources" in out.getvalue()


def test_a_unit_left_for_the_next_run_says_so(tmp_path):
    p, out = make(tmp_path)
    p.phase("facts", 2)
    p.finish(row(cell="stopped before it started", left_for_next_run=True))
    assert "left for next run" in out.getvalue()


def test_the_bar_shows_counts_and_the_model_usage(tmp_path):
    p, _ = make(tmp_path)
    p.phase("facts", 4)
    p.begin("a.b", "x")
    p.finish(row("a.b", "x"))
    bar = p._bar()
    assert "1/4" in bar and " 25%" in bar and "eta ?" in bar
    assert "31 calls, 80k in / 22k out" in bar


def test_a_pause_and_a_stop_are_reported(tmp_path):
    p, out = make(tmp_path)
    (tmp_path / "PAUSE").touch()
    assert p._state_line().startswith("paused")
    (tmp_path / "STOP").touch()
    assert p._state_line().startswith("stopping")


def test_a_wait_is_announced_once_and_counted_down_in_the_bar(tmp_path):
    p, out = make(tmp_path)
    p.control.hold_all(30, "research hit a limit; the whole run waits")
    first = p._state_key()
    p.control._capacity_until -= 5          # five seconds pass
    assert p._state_key() == first          # the same wait: nothing new to say
    assert "[WAITING " in p._bar()
