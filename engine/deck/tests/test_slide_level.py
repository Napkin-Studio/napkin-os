"""Package 67: the Deck page's slide view acts on the whole slide. Make this slide again writes the slide's words once more (stage e's
model, Claude; stubbed here: no live call), kept with before and after so History can undo it; Move to appendix takes a slide out of
the presented story to the front of the appendix (not into the held-back reserve), and Bring back undoes it; the cover never moves and
the story never passes its limit.

Offline, on the recorded Lumen Water stages and the Lumen frames demo (invented clients). Run from ``engine/``.
"""
from __future__ import annotations

import json
import shutil

import pytest

from deck import run_state, slide_level, stages, validate
from test_ten_slides import _build, cap_on  # noqa: F401  (cap_on is a fixture)

BY, AT = "human:ann", "2026-12-06T10:00:00Z"


def _move(sid, title, to="appendix", n=1):
    return {"id": f"ax{n}", "slide": sid, "title": title, "to": to, "by": BY, "at": AT}


def _again(sid, title, n=1, note=""):
    return {"id": f"ed{n}", "part": sid, "op": "slide_again", "before": title, "after": "", "base_sha": "", "note": note, "by": BY, "at": AT}


def _undo(sid, n=9):
    return {"id": f"ed{n}", "part": sid, "op": "undo", "before": "", "after": "", "base_sha": "", "note": "", "by": BY, "at": AT}


def _clean(rows, fn):
    return [x for x in (fn(r) for r in rows) if x]


# ------------------------------------------------------------------------------------------------ Move to appendix

def test_a_moved_slide_leaves_the_story_for_the_front_of_the_appendix_and_bring_back_undoes_it(cap_on):
    deck = _build()
    shown = validate.presented(deck)
    sid = shown[3]
    title = deck["slides"][sid]["title"]
    reserve = [it["id"] for it in deck["reserve"]]
    got = slide_level.apply_appendix(deck, _clean([_move(sid, title)], slide_level._clean_move))
    now = validate.presented(deck)
    assert now == [x for x in shown if x != sid], "the rest of the story keeps its order"
    assert deck["meta"]["present"]["presented"] == len(shown) - 1
    assert got["moved"] == [{"slide": sid, "title": title, "by": BY, "at": AT}] and not got["refused"]
    tail = deck["order"][len(now):]
    assert deck["slides"][tail[0]]["type"] == "appendix" and tail[1] == sid, "a divider opens the appendix, the moved slide first behind it"
    app = run_state.app_deck(deck)
    assert app["order"] == now and app["appendix_ids"][0] == sid, "the page lists it first under Appendix"
    assert [it["id"] for it in deck["reserve"]] == reserve, "an appendix slide is not held back: the reserve is untouched"
    assert sorted(deck["order"]) == sorted(set(deck["order"])) and all(x in deck["slides"] for x in deck["order"])
    # Bring back: the latest entry for the slide wins, so the deck is built as before
    back = _build()
    got = slide_level.apply_appendix(back, _clean([_move(sid, title), _move(sid, title, "story", 2)], slide_level._clean_move))
    assert validate.presented(back) == shown and not got["moved"]
    assert got["back"] == [{"slide": sid, "title": title, "by": BY, "at": AT}]


def test_the_cover_never_moves_and_a_slide_that_changed_is_not_guessed_at(cap_on):
    deck = _build()
    shown = validate.presented(deck)
    cover = next(x for x in shown if deck["slides"][x]["type"] == "title")
    got = slide_level.apply_appendix(deck, _clean([_move(cover, deck["slides"][cover]["title"]), _move(shown[2], "A title no slide has", n=2)],
                                                 slide_level._clean_move))
    assert validate.presented(deck) == shown and not got["moved"]
    assert [r["why"] for r in got["refused"]] == [slide_level.COVER_WHY, slide_level.CHANGED_WHY]
    for w in ("TBC", "To confirm"):
        assert w not in slide_level.COVER_WHY + slide_level.CHANGED_WHY


def test_bringing_a_slide_back_never_takes_the_story_past_its_limit(cap_on):
    """The story is at its limit already (here a limit of len - 1): a slide the person brought back stays in the appendix, with why."""
    deck = _build()
    shown = validate.presented(deck)
    deck["meta"]["present"]["limit"] = len(shown) - 1
    sid = shown[4]
    title = deck["slides"][sid]["title"]
    got = slide_level.apply_appendix(deck, _clean([_move(sid, title), _move(sid, title, "story", 2)], slide_level._clean_move))
    assert len(validate.presented(deck)) == len(shown) - 1 == deck["meta"]["present"]["presented"]
    assert sid not in validate.presented(deck) and not got["back"]
    assert got["refused"][0]["why"].startswith(f"The deck is at its {len(shown) - 1}-slide limit")


# ------------------------------------------------------------------------------------------------ Make this slide again

def _deck():
    return {"meta": {}, "order": ["s01", "s02"], "slides": {
        "s01": {"type": "title", "title": "Refill, made to stay", "blocks": [{"kind": "text", "text": "A response to the brief."}]},
        "s02": {"type": "insight", "title": "People keep jars", "blocks": [
            {"kind": "bullets", "text": "3 in 5 shoppers keep a glass jar for a year.", "refs": ["f_ab12"], "basis": "sourced"},
            {"kind": "bullets", "text": "The jar is the habit, not the label.", "basis": "opinion"}]}}}


def test_make_this_slide_again_writes_the_slide_once_keeps_before_and_after_and_undo_puts_it_back(tmp_path, monkeypatch):
    calls = []

    def stub(stage, user, system):   # stage e's transport, as the server's cost cap wraps it; no live call
        calls.append((stage, user, system))
        return {"edits": [{"field": "b0", "text": "Three in five shoppers keep a glass jar for a year."},   # drops the 3 and the 5: refused
                          {"field": "b1", "text": "The habit is the jar, never the label."},
                          {"field": "title", "text": "A new title"}]}, {"usd": 0.01, "model": "claude-sonnet-5-5"}
    monkeypatch.setattr(stages, "_call", stub)
    st = tmp_path / "st"
    edits = _clean([_again("s02", "People keep jars", note="Make it warmer")], slide_level._clean_edit)
    deck = _deck()
    out = slide_level.act(st, deck, edits, live=True)
    assert out["handled"] == ["ed1"] and len(calls) == 1 and calls[0][0] == "e"
    assert "Make it warmer" in calls[0][1] and "<person_note>" in calls[0][1] and '"id": "b1"' in calls[0][1]
    assert "Never change the title" in calls[0][2] and "Keep every number" in calls[0][2]
    rows = slide_level.apply_again(deck, edits, st)
    assert deck["slides"]["s02"]["blocks"][1]["text"] == "The habit is the jar, never the label."
    assert deck["slides"]["s02"]["blocks"][0]["text"] == "3 in 5 shoppers keep a glass jar for a year.", "a figure keeps its words and its source"
    assert deck["slides"]["s02"]["title"] == "People keep jars" and deck["slides"]["s02"]["blocks"][0]["refs"] == ["f_ab12"]
    assert rows[0]["before"] == {"b1": "The jar is the habit, not the label."} and rows[0]["after"] == {"b1": "The habit is the jar, never the label."}
    assert rows[0]["status"] == "done" and rows[0]["applied"] == 1 and not rows[0]["undone"]
    led = json.loads((st / slide_level.LEDGER).read_text())
    assert led["usage"]["usd"] == 0.01, "the ledger's cost is counted by the run's spend"
    # the next build: the ledger is read, the model is not asked again, the words are put back
    monkeypatch.setattr(stages, "_call", lambda *a: pytest.fail("asked twice"))
    again = _deck()
    assert slide_level.act(st, again, edits, live=True)["handled"] == []
    slide_level.apply_again(again, edits, st)
    assert again["slides"]["s02"]["blocks"][1]["text"] == "The habit is the jar, never the label."
    # undo: the slide is built as it was; the record says so
    undone = edits + _clean([_undo("s02")], slide_level._clean_edit)
    back = _deck()
    rows = slide_level.apply_again(back, undone, st)
    assert back == _deck() and rows[0]["undone"] and rows[0]["applied"] == 0


def test_make_this_slide_again_on_a_replay_writes_nothing_and_says_so(tmp_path, monkeypatch):
    monkeypatch.setattr(stages, "_call", lambda *a: pytest.fail("no model call on a replay"))
    edits = _clean([_again("s02", "People keep jars"), _again("s03", "Gone", n=2)], slide_level._clean_edit)
    deck = _deck()
    out = slide_level.act(tmp_path, deck, edits, live=False)
    assert out["notices"] == [slide_level.REPLAY_WHY, slide_level.CHANGED_WHY]
    rows = slide_level.apply_again(deck, edits, tmp_path)
    assert deck == _deck() and [r["status"] for r in rows] == ["refused", "refused"]
    for w in ("replay", "TBC", "To confirm", "engine"):
        assert w not in slide_level.REPLAY_WHY


def test_every_number_kept_or_the_slide_keeps_its_words(tmp_path, monkeypatch):
    monkeypatch.setattr(stages, "_call", lambda *a: ({"edits": [{"field": "b0", "text": "4 in 5 shoppers keep a glass jar for a year."}]}, {}))
    edits = _clean([_again("s02", "People keep jars")], slide_level._clean_edit)
    deck = _deck()
    slide_level.act(tmp_path, deck, edits, live=True)
    rows = slide_level.apply_again(deck, edits, tmp_path)
    assert deck == _deck() and rows[0]["status"] == "refused" and rows[0]["message"] == slide_level.NUMBERS_WHY


def test_a_slide_whose_headline_the_person_edited_is_still_found_for_a_move(cap_on, tmp_path):
    """The page names a slide by the headline it shows (the person's own words); the build still holds the built headline when this
    runs, so the headline edit's two ends are what tie them: the move must not be refused as "this slide changed"."""
    deck = _build()
    sid = validate.presented(deck)[3]
    built = deck["slides"][sid]["title"]
    shown = "Flexitarians want oat milk that tastes like milk, not cardboard."
    rv = {"edits": [{"id": "w1", "part": f"{sid}.title", "op": "words", "before": built, "after": shown}],
          "appendix": [_move(sid, shown)]}
    req = slide_level.request(rv)
    assert req["title_edits"] == [{"slide": sid, "before": built, "after": shown}]
    f = tmp_path / "slide_level.json"
    f.write_text(json.dumps(req))
    rep = slide_level.run(f, deck, stages=None, live=False)
    assert rep["appendix"]["moved"] == 1 and not rep["appendix"].get("refused")
    assert sid not in validate.presented(deck)
    # a different slide's title is still not guessed at
    other = _build()
    f.write_text(json.dumps({"appendix": [_move(sid, "A headline no slide has")]}))
    assert slide_level.run(f, other, stages=None, live=False)["appendix"]["refused"] == 1


def test_the_request_keeps_the_whole_slide_entries_and_the_moves_only():
    rv = {"pinned": {"s02": {"by": BY, "at": AT}}, "appendix": [_move("s04", "T")],
          "edits": [_again("s04", "T"), _undo("s04"), {"id": "w1", "part": "s04.b1", "op": "words", "before": "a", "after": "b"},
                    {"id": "u2", "part": "s04.b1", "op": "undo"}]}
    assert slide_level.request(rv) == {"edits": [_again("s04", "T"), _undo("s04")], "appendix": [_move("s04", "T")]}   # no headline edits here
    assert slide_level.request({"pinned": {}}) == {} and slide_level.request(None) == {}


# ------------------------------------------------------------------------------------------------ the build and the server

def test_run_deck_moves_the_slide_and_records_a_replayed_ask(cap_on, demo_stages, build_demo, tmp_path):
    st = tmp_path / "st"
    shutil.copytree(demo_stages, st)
    one = json.loads((build_demo(st, tmp_path / "one", "--until", "deck") / "deck.json").read_text())
    shown = validate.presented(one)
    sid = shown[2]
    title = one["slides"][sid]["title"]
    f = tmp_path / "slide_level.json"
    f.write_text(json.dumps({"appendix": [_move(sid, title)], "edits": [_again(shown[1], one["slides"][shown[1]]["title"])]}))
    two = json.loads((build_demo(st, tmp_path / "two", "--until", "deck", "--slide-level", str(f)) / "deck.json").read_text())
    assert validate.presented(two) == [x for x in shown if x != sid]
    assert two["meta"]["appendix_moves"]["moved"] == [{"slide": sid, "title": title, "by": BY, "at": AT}]
    assert two["meta"]["slide_again"][0]["status"] == "refused" and two["meta"]["slide_again"][0]["message"] == slide_level.REPLAY_WHY
    assert run_state.app_deck(two)["appendix_ids"][0] == sid


def test_the_server_passes_the_whole_slide_actions_as_a_file(tmp_path, monkeypatch):
    from test_server import FERN, INPUTS

    from deck import server as srv
    cfg = srv.Settings({"NAPKIN_DECK_DATA": str(tmp_path / "runs"), "NAPKIN_DECK_REPLAY": str(FERN / "stages"), "NAPKIN_DECK_PORT": "0"})
    s = srv.Server(cfg)
    d = srv.Doc(tmp_path / "doc", "doc")
    d.folder = tmp_path / "doc" / "k"
    seen = []
    monkeypatch.setattr(srv.run_deck, "main", lambda argv: seen.append(list(argv)) or {})
    review = {"appendix": [_move("s04", "T")], "edits": [_again("s05", "U")]}
    s.call_engine(d, srv.validate_request({"doc": "doc", "inputs": INPUTS, "mode": "replay", "review": review}, cfg), None)
    argv = seen[0]
    assert json.loads(open(argv[argv.index("--slide-level") + 1]).read()) == review
    s.call_engine(d, srv.validate_request({"doc": "doc", "inputs": INPUTS, "mode": "replay"}, cfg), None)
    assert "--slide-level" not in seen[1]


def test_an_undo_takes_back_the_ask_it_names_as_every_undo_of_review_edits_does(tmp_path):
    named = {**_undo("s04"), "undoes": "ed1"}
    edits = _clean([_again("s04", "T", 1), _again("s04", "T", 2), named], slide_level._clean_edit)
    rows = slide_level.apply_again({"order": ["s04"], "slides": {"s04": {"title": "T", "blocks": []}}}, edits, tmp_path)
    assert [(r["id"], r["undone"]) for r in rows] == [("ed1", True), ("ed2", False)], "the one it names, not the latest"
    old = _clean([_again("s04", "T", 1), _again("s04", "T", 2), _undo("s04")], slide_level._clean_edit)   # an older page named none
    rows = slide_level.apply_again({"order": ["s04"], "slides": {"s04": {"title": "T", "blocks": []}}}, old, tmp_path)
    assert [(r["id"], r["undone"]) for r in rows] == [("ed1", False), ("ed2", True)]


def test_make_this_slide_again_and_a_move_follow_their_slide_when_it_was_renumbered(tmp_path):
    """G3 62: the ask was made on s04; a slide moved out before it, so it is s03 now. The undo, made on the page as it shows the slide
    now, names the ask: it is undone though the ids differ, and the move finds its slide by its key."""
    from deck.slide_edit import slide_keys
    old = {"order": ["s01", "s04"], "slides": {"s01": {"type": "title", "title": "C", "blocks": []}, "s04": {"type": "idea", "title": "T", "blocks": []}}}
    key = slide_keys(old)["s04"]
    edits = _clean([{**_again("s04", "T", 1), "slide_key": key}, {**_undo("s03", 2), "undoes": "ed1", "slide_key": key}], slide_level._clean_edit)
    now = {"meta": {}, "order": ["s01", "s03"], "slides": {"s01": old["slides"]["s01"], "s03": old["slides"]["s04"]}}
    rows = slide_level.apply_again(now, edits, tmp_path)
    assert rows[0]["undone"], "the undo names the ask, wherever it was asked"
    req = tmp_path / "req.json"
    req.write_text(json.dumps({"edits": [{**_again("s04", "Not the title now", 1), "slide_key": key}]}))
    deck = json.loads(json.dumps(now))
    deck["meta"]["slide_keys"] = slide_keys(deck)
    slide_level.run(req, deck, tmp_path / "st", live=False)
    assert deck["meta"]["slide_again"][0]["slide"] == "s03"
