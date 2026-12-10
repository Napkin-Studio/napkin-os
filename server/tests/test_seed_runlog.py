"""The run keeps a full record in run.log and shows a shorter live view."""

from __future__ import annotations

import logging

import pytest

from napkin.seed import runlog
from napkin.seed.runlog import log


@pytest.fixture
def run(tmp_path):
    shown = []
    path = runlog.setup(tmp_path, ["napkin.seed.run", "--dsn", "postgresql://app:hunter2@127.0.0.1/db", "--shadow"],
                        shown.append)
    yield path, shown
    runlog.close()


def test_the_record_masks_the_password_and_says_what_ran(run):
    path, _ = run
    text = path.read_text()
    assert "=== run started" in text and "postgresql://app:***@127.0.0.1/db" in text and "hunter2" not in text
    assert "code " in text and "pid " in text


def test_detail_goes_to_the_record_and_stage_lines_to_the_screen(run):
    path, shown = run
    with runlog.unit("finance.banking", "market_structure"):
        log.info("fetching https://example.ie/a")
        log.debug("search trace: {...}")
    assert any("[finance.banking / market_structure] fetching https://example.ie/a" in s for s in shown)
    assert not any("search trace" in s for s in shown)
    text = path.read_text()
    assert "[finance.banking / market_structure] fetching https://example.ie/a" in text
    assert "DEBUG" in text and "search trace" in text


def test_a_line_can_stay_off_the_screen(run):
    path, shown = run
    log.info("only for the record", extra={"live": False})
    assert not any("only for the record" in s for s in shown)
    assert "only for the record" in path.read_text()


def test_a_warning_is_marked_on_the_screen_and_a_traceback_is_kept(run):
    path, shown = run
    try:
        raise ValueError("boom")
    except ValueError:
        log.error("unit failed", exc_info=True)
    log.warning("slow down")
    assert any("!! slow down" in s for s in shown)
    text = path.read_text()
    assert "Traceback" in text and "ValueError: boom" in text


def test_the_web_research_stage_lines_reach_the_screen(run):
    _, shown = run
    logging.getLogger("napkin.websearch").info("Laya read https://x.ie and scored it 0.41")
    logging.getLogger("napkin.model").info("model research_select wire=openai")
    assert any("Laya read https://x.ie" in s for s in shown)
    assert not any("research_select" in s for s in shown)
