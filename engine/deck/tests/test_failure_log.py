"""UAT acceptance 2026-12-04 (B5): stage d failed with "no usable reply from claude-opus-5-5" three times and the service log said nothing
more, because the engine's own lines (a reply cut off at its cap, a link that errored) were captured per run and dropped. A failed run now
writes the engine's last lines to the service log, named by run; a refusal keeps its one-line reason as before."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

from deck import server as srv

HERE = Path(__file__).parent


def _server(tmp_path, monkeypatch, main):
    cfg = srv.Settings({"NAPKIN_DECK_DATA": str(tmp_path / "runs"), "NAPKIN_DECK_PORT": "0", "NAPKIN_DECK_REPLAY": str(HERE / "fixtures" / "fernley" / "stages")})
    s = srv.Server(cfg)
    d = srv.Doc(cfg.data / "doc", "doc-b5")
    d.folder = cfg.data / "doc" / "k"
    monkeypatch.setattr(srv.run_deck, "main", main)
    req = srv.validate_request({"doc": "doc-b5", "inputs": {"prompt": {"text": "A pitch", "client": "C", "project": "P", "agency": ""},
                                                            "kind": "agency", "format": "pitch"}, "mode": "replay", "render": True}, cfg)
    return s, d, req


def test_a_failed_run_logs_what_the_engine_said(tmp_path, monkeypatch, capfd):
    def main(argv):
        print("[i] link bedrock:claude-opus-5-5 reply hit the output cap; retrying once with 24000 tokens.", file=sys.stderr)
        print("[!] reply hit the output cap again at 24000 tokens; next link…", file=sys.stderr)
        raise RuntimeError("deck stage d: no usable reply from claude-opus-5-5")
    s, d, req = _server(tmp_path, monkeypatch, main)
    with pytest.raises(RuntimeError, match="no usable reply"):
        s.call_engine(d, req, None)
    err = capfd.readouterr().err
    assert "deck-server: run doc-b5 failed; the engine said:" in err
    assert "output cap again at 24000 tokens" in err


def test_a_refusal_gives_its_last_line_that_is_not_a_warning_and_logs_the_tail(tmp_path, monkeypatch, capfd):
    """UAT 2026-12-11 (eb13b300): the last line was run_deck's --dev WARNING and the refusal was lost; the tail is in the log too."""
    def main(argv):
        print("the brief is empty", file=sys.stderr)
        print("WARNING: --dev: the spend ledger or deck id was set by hand", file=sys.stderr)
        raise SystemExit(2)
    s, d, req = _server(tmp_path, monkeypatch, main)
    with pytest.raises(srv.Refused) as e:
        s.call_engine(d, req, None)
    assert e.value.message == "the brief is empty"
    assert "the engine said:\n  the brief is empty" in capfd.readouterr().err


def test_a_refusal_with_words_of_its_own_gives_those_words(tmp_path, monkeypatch):
    def main(argv):
        print("WARNING: --dev: the spend ledger or deck id was set by hand", file=sys.stderr)
        raise SystemExit("refused: no room")
    s, d, req = _server(tmp_path, monkeypatch, main)
    with pytest.raises(srv.Refused) as e:
        s.call_engine(d, req, None)
    assert e.value.message == "refused: no room"


def test_the_tail_is_capped_and_skips_blank_lines(capfd):
    srv.log_engine_tail("r", "\n".join(f"line {i}" for i in range(100)) + "\n\n")
    out = capfd.readouterr().err.splitlines()
    assert out[0] == "deck-server: run r failed; the engine said:" and len(out) == 1 + srv.TAIL_LINES and out[-1] == "  line 99"
    srv.log_engine_tail("r", "  \n")
    assert capfd.readouterr().err == ""
