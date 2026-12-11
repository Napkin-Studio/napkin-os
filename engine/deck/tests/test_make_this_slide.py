"""Package 40 (owner decisions 7 and 15): a deck presents at most 10 slides by default, 15 at most, and a held-back slide is built only
when a person asks for it: 'Make this slide' on the Deck page records {id, by, at} in the document (run.add_slides), the build sends it
(add_slides, then run_deck --slide-asks) and the engine adds exactly those slides. An ask past the 15-slide limit, or one the reserve no
longer holds, is refused with why in meta.present.refused and the deck is built without it (never a failed build, never a 16th slide).

Offline, on the recorded Lumen Water stages and the Lumen frames demo (invented clients). Run from ``engine/``.
"""
from __future__ import annotations

import json
import shutil

import pytest

from deck import assemble, spec, validate
from test_ten_slides import _build, cap_on  # noqa: F401  (cap_on is a fixture)

BY, AT = "human:ann", "2026-12-06T10:00:00Z"


def _ask(*ids):
    return [{"id": i, "by": BY, "at": AT} for i in ids]


def _titles(deck):
    return [deck["slides"][x]["title"] for x in validate.presented(deck)]


def test_an_ask_builds_exactly_that_slide_and_records_who_asked(cap_on):
    """By default the deck presents 10 and holds the rest; the person's ask adds that slide and no other, its added entry says who and when."""
    base = _build()
    assert len(validate.presented(base)) == base["meta"]["present"]["presented"] == 10
    pick = next(it for it in base["reserve"] if it["held"] in ("over_cap", "backup"))
    deck = _build(present=assemble.check_present_ask(asked=_ask(pick["id"])))
    pres = deck["meta"]["present"]
    assert len(validate.presented(deck)) == pres["presented"] == 11 and pres["target"] == 11
    assert pres["added"] == [{"id": pick["id"], "type": pick["type"], "title": pick["title"], "by": BY, "at": AT}]
    assert pick["title"] in _titles(deck) and set(_titles(base)) <= set(_titles(deck))   # the ten stay; one more, the one asked for
    assert pick["id"] not in [it["id"] for it in deck["reserve"]] and len(deck["reserve"]) == len(base["reserve"]) - 1
    assert "refused" not in pres


def test_the_fifteen_slide_limit_is_never_passed_an_ask_past_it_is_refused_with_why(cap_on):
    """The person asked for 15 (the Lumen story holds 13 itself), then asks for one slide more than the room left: those that fit are built
    (15), the last is refused 'The deck is at its 15-slide limit' and the deck is built without it, still holding that slide in the reserve."""
    base = _build(present=assemble.check_present_ask(max_slides=15))
    have = base["meta"]["present"]["presented"]
    assert 10 < have < 15 and base["meta"]["present"]["limit"] == spec.PRESENT_CEILING == 15
    held = [it for it in base["reserve"] if it["held"] in ("over_cap", "backup", "client_asks")][:15 - have + 1]
    assert len(held) == 15 - have + 1
    deck = _build(present=assemble.check_present_ask(max_slides=15, asked=_ask(*[it["id"] for it in held])))
    pres = deck["meta"]["present"]
    assert len(validate.presented(deck)) == pres["presented"] == 15
    assert [a["id"] for a in pres["added"]] == [it["id"] for it in held[:-1]]
    assert pres["refused"] == [{"id": held[-1]["id"], "by": BY, "at": AT, "title": held[-1]["title"], "why": "The presented deck keeps to 15 slides; the rest are in the appendix"}]
    assert held[-1]["id"] in [it["id"] for it in deck["reserve"]]


def test_an_ask_the_reserve_no_longer_holds_is_refused_and_the_deck_still_builds(cap_on):
    deck = _build(present=assemble.check_present_ask(asked=_ask("rv-team-00000000")))
    pres = deck["meta"]["present"]
    assert pres["presented"] == 10 and "added" not in pres
    assert pres["refused"] == [{"id": "rv-team-00000000", "by": BY, "at": AT, "why": assemble.NOT_HELD_WHY}]
    assert not [w for w in ("TBC", "To confirm") if w in assemble.NOT_HELD_WHY]


def test_a_lower_stated_limit_is_named_in_the_refusal():
    assert assemble.at_limit_why(15, "a deck never presents more than 15") == "The presented deck keeps to 15 slides; the rest are in the appendix"
    assert assemble.at_limit_why(12, "the buyer's stated limit") == "The deck is at its 12-slide limit (the buyer's stated limit)"


def test_the_ask_is_checked_before_any_build():
    """A reserve id, a person and a time each; at most 15; a repeat of an id keeps the first ask."""
    assert assemble.check_present_ask(asked=_ask("rv-team-1a2b3c4d") + [{"id": "rv-team-1a2b3c4d", "by": "human:bo", "at": "t"}]) == \
        {"asked": _ask("rv-team-1a2b3c4d")}
    for bad in ([{"id": "s04", "by": BY, "at": AT}], [{"id": "rv-team-1a2b3c4d", "by": "Ann", "at": AT}], [{"id": "rv-team-1a2b3c4d", "by": BY, "at": " "}],
                ["rv-team-1a2b3c4d"], "rv-team-1a2b3c4d", _ask(*[f"rv-team-{i:08x}" for i in range(16)])):
        with pytest.raises(assemble.ReserveError):
            assemble.check_present_ask(asked=bad)


def test_run_deck_reads_the_asks_file_and_writes_the_refusal_beside_the_deck(cap_on, demo_stages, build_demo, tmp_path):
    """--slide-asks FILE (what the server writes from add_slides): the slide asked for is built in; a stale id is refused with why in
    deck.json and reserve.json, and the deck is still written. A file that is not a list of asks refuses the run (no deck)."""
    st = tmp_path / "st"
    shutil.copytree(demo_stages, st)
    out = build_demo(st, tmp_path / "one", "--until", "deck")
    rv = json.loads((out / "reserve.json").read_text())
    pick = rv["reserve"][0]
    asks = tmp_path / "asks.json"
    asks.write_text(json.dumps(_ask(pick["id"], "rv-team-00000000")))
    out2 = build_demo(st, tmp_path / "two", "--until", "deck", "--slide-asks", str(asks))
    deck2 = json.loads((out2 / "deck.json").read_text())
    pres = json.loads((out2 / "reserve.json").read_text())["present"]
    assert pick["title"] in _titles(deck2) and pres == deck2["meta"]["present"]
    assert pres["presented"] == rv["present"]["presented"] + 1 and [a["id"] for a in pres["added"]] == [pick["id"]]
    assert [r["id"] for r in pres["refused"]] == ["rv-team-00000000"]
    asks.write_text(json.dumps([{"id": pick["id"]}]))
    with pytest.raises(SystemExit, match="add_slides"):
        build_demo(st, tmp_path / "three", "--until", "deck", "--slide-asks", str(asks))
    asks.write_text("not json")
    with pytest.raises(SystemExit, match="--slide-asks"):
        build_demo(st, tmp_path / "four", "--until", "deck", "--slide-asks", str(asks))
    assert not (tmp_path / "three" / "deck.json").exists() and not (tmp_path / "four" / "deck.json").exists()


def test_the_server_passes_the_asks_as_a_file_and_refuses_a_bad_list(tmp_path, monkeypatch):
    """add_slides in the build request reaches run_deck as --slide-asks with who and when; a malformed list is a 400 before any run."""
    from test_server import FERN, INPUTS

    from deck import server as srv
    cfg = srv.Settings({"NAPKIN_DECK_DATA": str(tmp_path / "runs"), "NAPKIN_DECK_REPLAY": str(FERN / "stages"), "NAPKIN_DECK_PORT": "0"})
    s = srv.Server(cfg)
    d = srv.Doc(tmp_path / "doc", "doc")
    d.folder = tmp_path / "doc" / "k"
    seen = []
    monkeypatch.setattr(srv.run_deck, "main", lambda argv: seen.append(list(argv)) or {})
    req = srv.validate_request({"doc": "doc", "inputs": INPUTS, "mode": "replay", "add_slides": _ask("rv-audience-ca00d001")}, cfg)
    s.call_engine(d, req, None)
    argv = seen[0]
    assert json.loads(open(argv[argv.index("--slide-asks") + 1]).read()) == _ask("rv-audience-ca00d001")
    assert "--add-slide" not in argv
    s.call_engine(d, srv.validate_request({"doc": "doc", "inputs": INPUTS, "mode": "replay"}, cfg), None)
    assert "--slide-asks" not in seen[1]
    for bad in ([{"id": "s04", "by": BY, "at": AT}], [{"id": "rv-audience-ca00d001", "by": "Ann", "at": AT}], "rv-audience-ca00d001"):
        with pytest.raises(srv.Refused):
            srv.validate_request({"doc": "doc", "inputs": INPUTS, "mode": "replay", "add_slides": bad}, cfg)
