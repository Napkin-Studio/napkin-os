"""Package 65, editable slides: Write it again, one line of a built slide written again by Claude at the person's ask.

The new words must keep every figure of the old line and add none, and the line's refs are carried over; anything else is refused in
plain words and the line stays as it is. Every model call here is a stub: no live or paid call. The fixtures are invented.
Run from ``engine/``: ``PYTHONPATH=. python3 -m pytest -q deck/tests/test_slide_rewrite.py``.
"""
from __future__ import annotations

import json

import pytest

from deck import run_state
from deck import server as srv
from deck import slide_rewrite as sr

AT = "2026-12-06T10:00:00Z"


def ask(rid="rw1", part="s04.b2", before="Oat drink sales grew 23% in 2025, to 4.1m litres.", **kw):
    return {"id": rid, "part": part, "before": before, "refs": ["f_oat_growth", "f_oat_growth"], "slide": "Runners reach for oat",
            "by": "human:ana", "at": AT, "base_sha": "a" * 64, **kw}


def stub(line, usd=0.002):
    calls = []

    def call(system, user):
        calls.append((system, user))
        return {"line": line}, {"usd": usd, "calls": 1}
    return call, calls


def test_a_rewrite_that_keeps_every_figure_is_done_and_carries_the_refs_over(tmp_path):
    call, calls = stub("In 2025 oat drink sales grew 23%, reaching 4.1m litres.")
    got = sr.act(tmp_path, [ask(note="Lead with the year")], live=True, call=call)
    assert got == {"handled": ["rw1"], "notices": []}
    system, user = calls[0]
    assert "Keep every figure" in system and "Claude" not in user
    assert "<line>Oat drink sales grew 23% in 2025, to 4.1m litres.</line>" in user and "<note>Lead with the year</note>" in user
    assert "f_oat_growth" not in user, "the model never sees the refs: they are carried over, not rewritten"
    [e] = sr.entries(tmp_path)
    assert e == {"id": "rw1", "part": "s04.b2", "op": "rewrite", "before": "Oat drink sales grew 23% in 2025, to 4.1m litres.",
                 "after": "In 2025 oat drink sales grew 23%, reaching 4.1m litres.", "refs": ["f_oat_growth"], "base_sha": "a" * 64,
                 "note": "Lead with the year", "by": "agent:deck", "asked_by": "human:ana", "at": AT}
    assert sr.view(tmp_path)["rewrites"]["rw1"] == {"status": "done", "message": "written again; its figures and sources are kept",
                                                    "part": "s04.b2", "after": e["after"]}
    assert run_state.spent(tmp_path) == 0.002, "what the call spent counts in the run's cost cap"


@pytest.mark.parametrize("line, words", [
    ("Oat drink sales grew strongly in 2025, to 4.1m litres.", "the new words dropped 23, so the line stays as it is: writing a line again keeps every figure in it"),
    ("Oat drink sales grew fast last year.", "the new words dropped 23, 2025 and 4.1, so the line stays as it is"),
    ("Oat drink sales grew 23% in 2025, to 4.1m litres, 12% above plan.", "the new words added 12, which the line's sources do not give, so the line stays as it is"),
    ("", "the Deck agent gave no new words, so the line stays as it is"),
])
def test_a_rewrite_that_drops_or_adds_a_figure_is_refused_in_words_and_changes_nothing(tmp_path, line, words):
    call, _ = stub(line)
    got = sr.act(tmp_path, [ask()], live=True, call=call)
    assert got["handled"] == ["rw1"]
    v = sr.view(tmp_path)["rewrites"]["rw1"]
    assert v["status"] == "refused" and v["message"].startswith(words), v
    assert "after" not in v
    assert sr.entries(tmp_path) == [], "a refused rewrite never becomes an edit"
    assert got["notices"] and got["notices"][0].startswith("Write it again: the ")


def test_guard_reads_figures_as_numbers_so_a_comma_or_order_change_passes():
    assert sr.guard("Reach 1,200 runners and 3 cities.", "Three cities, 1,200 runners: 3 places to start.") == "Three cities, 1,200 runners: 3 places to start."
    assert sr.guard("Reach 1,200 runners.", "  Reach   1200 runners.  ") == "Reach 1200 runners."
    with pytest.raises(sr.EditRefused, match="dropped 1,200"):
        sr.guard("Reach 1,200 runners.", "Reach runners.")


def test_each_ask_is_acted_on_once(tmp_path):
    call, calls = stub("Oat drink sales rose 23% in 2025, to 4.1m litres.")
    sr.act(tmp_path, [ask()], live=True, call=call)
    again = sr.act(tmp_path, [ask(), ask("rw2", part="s04.title", before="Runners reach for oat")], live=True, call=stub("Runners pick oat")[0])
    assert len(calls) == 1 and again["handled"] == ["rw2"]
    assert [e["id"] for e in sr.entries(tmp_path)] == ["rw1", "rw2"]
    assert [e["id"] for e in sr.entries(tmp_path, have=["rw1"])] == ["rw2"], "an entry the document already holds is not handed over twice"


def test_a_recorded_run_refuses_in_words_and_calls_no_model(tmp_path):
    call, calls = stub("anything")
    sr.act(tmp_path, [ask()], live=False, call=call)
    assert calls == []
    assert sr.view(tmp_path)["rewrites"]["rw1"]["message"] == "a recorded run cannot write a line again: writing it again needs a live run, so the line stays as it is"


def test_no_model_reachable_is_said_never_a_fake_line(tmp_path):
    def down(system, user):
        raise RuntimeError("no Claude")
    sr.act(tmp_path, [ask()], live=True, call=down)
    v = sr.view(tmp_path)["rewrites"]["rw1"]
    assert v["status"] == "refused" and "could not be reached" in v["message"]
    sr.act(tmp_path, [ask("rw3")], live=True, call=lambda s, u: (None, {"usd": 0.001}))
    assert sr.view(tmp_path)["rewrites"]["rw3"]["status"] == "refused"


@pytest.mark.parametrize("bad, words", [
    ({"part": "s04.picture"}, "only a slide's headline or one of its lines can be written again"),
    ({"before": "  "}, "the line to write again is empty"),
    ({"note": "x" * 601}, "the note must be text of at most 600 characters"),
    ({"refs": "f_1"}, "the line's sources must be a list of refs"),
])
def test_a_malformed_ask_is_recorded_as_refused_in_words(tmp_path, bad, words):
    sr.act(tmp_path, [{**ask(), **bad}], live=True, call=stub("x")[0])
    assert words in sr.view(tmp_path)["rewrites"]["rw1"]["message"]
    assert sr.act(tmp_path, ["junk", {"id": "../x"}], live=True, call=stub("x")[0])["handled"] == []


def test_the_server_acts_on_review_rewrites_before_the_build_and_hands_the_done_ones_to_it(tmp_path, monkeypatch):
    """Through the server: review.rewrites (forwarded whole by the middleware) is acted on in the segment, the done line joins
    review.edits for this build after the person's own edits, and run.human.rewrites says what happened. One stubbed call."""
    calls = []
    s = srv.Server(srv.Settings({"NAPKIN_DECK_DATA": str(tmp_path / "runs"), "NAPKIN_DECK_LIVE": "1"}))
    d = s.docs.setdefault("rw", srv.Doc(s.s.data / "rw", "rw"))
    d.stages.mkdir(parents=True)
    mine = {"id": "ed1", "part": "s04.title", "op": "words", "before": "Runners reach for oat", "after": "Runners choose oat", "base_sha": "a" * 64, "by": "human:ana", "at": AT}
    req = {"mode": "live", "review": {"edits": [mine], "rewrites": [ask(), ask("rw2", before="Up 23%.")]}}
    monkeypatch.setattr(sr, "claude_line", lambda system, user: (calls.append(user), ({"line": "Sales of oat drink grew 23% in 2025, to 4.1m litres." if "4.1m" in user else "Down."}, {"usd": 0.0}))[1])
    s.apply_rewrites(d, req)
    assert len(calls) == 2
    assert [(e["id"], e["op"]) for e in req["review"]["edits"]] == [("ed1", "words"), ("rw1", "rewrite")]
    assert any(n.startswith("Write it again: the new words dropped 23") for n in d.notices)
    human = s._view(d)["run"]["human"]["rewrites"]
    assert human["rw1"]["status"] == "done" and human["rw2"]["status"] == "refused"
    # the page has recorded rw1 in the document: the next build does not add it twice, and nothing is asked of the model again
    req2 = {"mode": "live", "review": {"edits": [mine, sr.entries(d.stages)[0]], "rewrites": req["review"]["rewrites"]}}
    s.apply_rewrites(d, req2)
    assert len(calls) == 2 and [e["id"] for e in req2["review"]["edits"]] == ["ed1", "rw1"]
    assert json.loads((d.stages / sr.LEDGER).read_text())["rewrites"]["rw1"]["refs"] == ["f_oat_growth"]
