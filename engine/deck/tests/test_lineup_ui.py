"""The line-up at the storyline sign-off, More slides you can add, Move out and Add a slide (deck-lineup-ui, step 3 of the approved design
"Deck tool: one flow per deck type, and decks that look designed", 10 Dec 2026).

The person unticks a slide of the type's line-up or ticks an alternative before the deck is written; the engine presents exactly that.
On the Deck page they move a presented slide out (it waits beside the deck, held ``moved_out``) or have a slide type the deck does not
write written on request: one stage d call for that slide's fields only. No model is called: every call is a stub. Offline, invented
fixtures only. Run from ``engine/``.
"""
from __future__ import annotations

import json
import shutil

import pytest

from deck import assemble, lineup, profiles, spec, stages, validate
from test_type_flows import _type_deck, production  # noqa: F401  (production is a fixture)

BY, AT = "human:ann", "2026-12-10T10:00:00Z"


def _shown(deck) -> list:
    return [deck["slides"][x]["type"] for x in validate.presented(deck)]


# ---------------------------------------------------------------- the line-up the person approves
def test_a_lineup_is_checked_against_the_types_own():
    cw = profiles.load("creative_work")
    mine = [t for t in cw["lineup"] if t != "proposition"] + ["audience"]
    assert profiles.check_lineup(cw, mine) == mine
    with pytest.raises(profiles.LineupError, match="not one of"):
        profiles.check_lineup(cw, cw["lineup"] + ["investment"])
    with pytest.raises(profiles.LineupError, match="more often"):
        profiles.check_lineup(cw, cw["lineup"] + ["territory"])   # the type has three routes, not four
    with pytest.raises(profiles.LineupError, match="always shown"):
        profiles.check_lineup(profiles.load("tender_response"), ["title", "idea", "next_step"])   # every criterion answer stays
    with pytest.raises(profiles.LineupError, match="its own order"):
        profiles.check_lineup(profiles.load("agency_pitch"), ["title"])
    with pytest.raises(profiles.LineupError):
        profiles.check_lineup(cw, [])


def test_a_slide_left_out_waits_as_an_alternative_and_the_slides_written_stay_the_same():
    cw = profiles.load("creative_work")
    mine = [t for t in cw["lineup"] if t != "proposition"] + ["audience"]
    p = profiles.with_lineup(cw, mine)
    assert p["lineup"] == mine and p["set_aside"] == ["proposition"] and "audience" not in p["alternatives"]   # set aside: never fills room
    assert profiles.wanted_types(p) == profiles.wanted_types(cw)   # nothing more is written, nothing is paid twice
    assert profiles.load("creative_work")["lineup"] == cw["lineup"]   # the type on disk is never changed


def test_the_deck_presents_the_persons_lineup(production, monkeypatch):
    """Unticked: the proposition is held back beside the deck; ticked: the audience (an alternative) is presented."""
    cw = profiles.load("creative_work")
    assert "proposition" in _shown(_type_deck("creative_work"))
    mine = [t for t in cw["lineup"] if t != "proposition"] + ["audience"]
    real = profiles.load
    monkeypatch.setattr(profiles, "load", lambda pid: profiles.with_lineup(real(pid), mine) if pid == "creative_work" else real(pid))
    deck = _type_deck("creative_work")
    shown = _shown(deck)
    assert "proposition" not in shown and "audience" in shown, shown
    assert any(it["type"] == "proposition" and it["held"] == "backup" for it in deck["reserve"])   # waits in More slides you can add


def test_a_slide_written_on_request_is_presented(production, monkeypatch):
    """Add a slide: the type written on request joins the run's line-up, so its slide is presented, not held."""
    assert "channel_roles" not in _shown(_type_deck("creative_work"))
    real = profiles.load
    monkeypatch.setattr(profiles, "load", lambda pid: profiles.with_lineup(real(pid), None, extra=["channel_roles"]) if pid == "creative_work" else real(pid))
    assert "channel_roles" in _shown(_type_deck("creative_work"))


def test_the_sign_off_shows_the_lineup_its_alternatives_and_what_can_be_added():
    v = profiles.lineup_view(profiles.load("creative_work"), stages.REQUEST_TYPES)
    assert [x["type"] for x in v["lineup"]] == profiles.load("creative_work")["lineup"]
    assert v["lineup"][0] == {"type": "title", "label": "Cover"}
    assert {x["type"] for x in v["alternatives"]} >= {"audience", "idea"}
    assert "risks" in {x["type"] for x in v["more"]} and "audience" not in {x["type"] for x in v["more"]}
    ag = profiles.lineup_view(profiles.load("agency_pitch"), stages.REQUEST_TYPES, have={"title", "competition", "risks"})
    assert ag["lineup"] == [] and ag["alternatives"] == [], "keeps its designed order: nothing to tick"
    more = {x["type"] for x in ag["more"]}   # G3 29: Add a slide all the same, for the types the deck does not hold
    assert "timeline" in more and "competition" not in more and "risks" not in more
    assert profiles.lineup_view(profiles.load("credentials"), stages.REQUEST_TYPES)["more"] == []   # no stage d: nothing written on request
    assert profiles.lineup_view(profiles.load("tender_response"), stages.REQUEST_TYPES)["core"] == ["criterion_answer"]


def test_a_lineup_for_another_type_is_left_out_with_why():
    cw = profiles.load("creative_work")
    ask = {"type": "creative_work", "lineup": cw["lineup"], "by": BY, "at": AT}
    assert lineup.check_lineup_ask(cw, ask)["lineup"] == cw["lineup"]
    with pytest.raises(lineup.AskError, match="another deck type"):
        lineup.check_lineup_ask(cw, {**ask, "type": "credentials"})
    with pytest.raises(lineup.AskError, match="human"):
        lineup.check_lineup_ask(cw, {**ask, "by": "Ann"})
    assert lineup.check_lineup_ask(cw, None) is None


# ---------------------------------------------------------------- Move out
def _moved_deck(monkeypatch, asks):
    real, present = assemble.build, assemble.check_present_ask(moved=asks)
    with monkeypatch.context() as m:
        m.setattr(assemble, "build", lambda *a, **k: real(*a, **{**k, "present": present}))
        return _type_deck("creative_work")


def test_move_out_sends_a_presented_slide_beside_the_deck(production, monkeypatch):
    own = _type_deck("creative_work")
    movable = own["meta"]["present"]["movable"]
    sid = next(s for s in own["order"] if own["slides"][s]["type"] == "insight")
    assert own["order"][0] not in movable   # the cover always stays
    rid = movable[sid]
    deck = _moved_deck(monkeypatch, [{"id": rid, "by": BY, "at": AT}])
    assert "insight" not in _shown(deck)
    held = next(it for it in deck["reserve"] if it["id"] == rid)
    assert held["held"] == "moved_out" and held["why"] == assemble.RESERVE_WHY["moved_out"]
    assert deck["meta"]["present"]["moved_out"] == [{"id": rid, "type": "insight", "title": held["title"], "by": BY, "at": AT}]
    assert deck["meta"]["present"]["presented"] == own["meta"]["present"]["presented"] - 1   # no other slide fills its room


def test_the_cover_and_a_core_slide_stay_with_why(production, monkeypatch):
    own = _type_deck("creative_work")
    cover = assemble.movable_ids([own["slides"][own["order"][0]]])
    rid = next(iter(cover.values()))
    deck = _moved_deck(monkeypatch, [{"id": rid, "by": BY, "at": AT}, {"id": "rv-insight-00000000", "by": BY, "at": AT}])
    kept = {r["id"]: r["why"] for r in deck["meta"]["present"]["refused_out"]}
    assert kept[rid] == "The cover always stays." and kept["rv-insight-00000000"] == assemble.MOVED_GONE_WHY
    assert _shown(deck)[0] == "title"
    x = {"type": "criterion_answer", "title": "t", "requirements": []}
    assert assemble.stays_why(x, [x], {"criterion_answer"}, set()) == "This deck type always shows this slide."
    y = {"type": "insight", "title": "t", "requirements": ["m1"]}
    assert "must-have" in assemble.stays_why(y, [y], set(), {"m1"})


def test_a_move_out_ask_is_checked_like_make_this_slide():
    with pytest.raises(assemble.ReserveError, match="move_out"):
        assemble.check_present_ask(moved=[{"id": "s04", "by": BY, "at": AT}])
    with pytest.raises(assemble.ReserveError, match="move_out"):
        assemble.check_present_ask(moved=[{"id": "rv-insight-0a0b0c0d", "by": "Ann", "at": AT}])
    q = {"id": "rv-insight-0a0b0c0d", "by": BY, "at": AT}
    assert assemble.check_present_ask(moved=[q, {**q, "by": "human:bo"}]) == {"moved": [q]}


# ---------------------------------------------------------------- Add a slide: one stage d call, stubbed
def test_write_slide_is_one_stage_d_call_for_that_slides_fields_only(monkeypatch):
    seen = []

    def fake_call(stage, user, system):
        seen.append((stage, user, system, stages._PART.check, stages._PART.expect))
        return {"risks": [{"risk": "r", "mitigation": "m"}], "risks_title": "What could go wrong", "innovation": {"points": []}}, \
            {"usd": 0.06, "calls": 1, "model": "m", "secs": 1.0, "prompt_tokens": 10, "completion_tokens": 5}

    monkeypatch.setattr(stages, "_call", fake_call)
    monkeypatch.setattr(stages, "idea_input", lambda inp, st: ("<storyline/>", [], None, None))
    st = {"d": {"campaign_line": "Line", "idea": "Idea", "executions": [{"id": "e1", "channel": "OOH", "role": "r", "copy": ["c"], "answer": "a"}],
                "measurement": [{"what": "x"}]}}
    got, usage = stages.write_slide(None, st, profiles.load("creative_work"), "risks")
    assert len(seen) == 1
    stage, user, system, check, expect = seen[0]
    assert stage == "d" and check == "d_case" and expect == {"fields": ["risks"]}
    assert "write ONLY these keys as one JSON object: risks." in user and "<measurement>" in user and "Idea" in user
    assert system == stages._sysmsg("d_idea.md", "d", profiles.load("creative_work"))   # stage d's own prompt and rules
    assert got == {"risks": [{"risk": "r", "mitigation": "m"}], "risks_title": "What could go wrong"}   # that slide's fields, nothing else
    assert usage["usd"] == 0.06 and usage["calls"] == 1
    assert stages.request_fields("measurement") == ("plan", "d_plan", ["measurement_title", "measurement"])
    with pytest.raises(ValueError):
        stages.request_fields("insight")


def _writes(tmp_path, asks, live, calls, d=None, fail=False):
    def call(inp, st, profile, t):
        calls.append(t)
        if fail:
            raise RuntimeError("no model")
        return {t: [{"risk": "r"}]}, {"usd": 0.07, "calls": 1}
    (tmp_path / "d_idea.json").write_text(json.dumps(d or {"idea": "x"}))
    st = {"d": dict(d or {"idea": "x"})}
    return lineup.write_asked(tmp_path, asks, None, st, profiles.load("creative_work"), live, call=call), st


def test_a_slide_is_written_once_live_and_counted_in_the_spend(tmp_path):
    from deck import run_state
    asks = [{"type": "risks", "by": BY, "at": AT}]
    calls = []
    got, st = _writes(tmp_path, asks, live=False, calls=calls)
    assert calls == [] and got["rows"][0]["status"] == "waits" and not (tmp_path / lineup.LEDGER).exists()   # a replay never calls
    got, st = _writes(tmp_path, asks, live=True, calls=calls)
    assert calls == ["risks"] and got["written"] == ["risks"] and st["d"]["risks"] == [{"risk": "r"}]
    assert run_state.spent(tmp_path) == 0.07   # the cost cap counts it
    got, st = _writes(tmp_path, asks, live=True, calls=calls)
    assert calls == ["risks"] and st["d"]["risks"] == [{"risk": "r"}]   # kept: never paid twice
    _writes(tmp_path, asks, live=True, calls=calls, d={"idea": "a new idea"})
    assert calls == ["risks", "risks"]   # a stage d written again asks for it again


def test_a_slide_already_written_costs_nothing_and_a_failed_ask_is_not_paid_again(tmp_path):
    calls = []
    got, _ = _writes(tmp_path, [{"type": "channel_roles", "by": BY, "at": AT}], live=True, calls=calls, d={"idea": "x", "channel_roles": [{"c": 1}]})
    assert calls == [] and got["rows"][0]["status"] == "done"
    got, _ = _writes(tmp_path, [{"type": "risks", "by": BY, "at": AT}], live=True, calls=calls, fail=True)
    assert calls == ["risks"] and got["rows"][0]["status"] == "refused" and "could not write" in got["rows"][0]["message"]
    _writes(tmp_path, [{"type": "risks", "by": BY, "at": AT}], live=True, calls=calls, fail=True)
    assert calls == ["risks"]
    _writes(tmp_path, [{"type": "risks", "by": BY, "at": "2026-12-10T11:00:00Z"}], live=True, calls=calls, fail=True)
    assert calls == ["risks", "risks"]   # a new ask tries again


def test_only_a_slide_the_type_can_add_is_written():
    cw = profiles.load("creative_work")
    ok, left = lineup.check_write_asks(cw, [{"type": "risks", "by": BY, "at": AT}, {"type": "insight", "by": BY, "at": AT},
                                            {"type": "risks", "by": "human:bo", "at": AT}])
    assert ok == [{"type": "risks", "by": BY, "at": AT}]
    assert left[0]["type"] == "insight" and left[0]["status"] == "refused"
    with pytest.raises(lineup.AskError):
        lineup.check_write_asks(cw, [{"type": "risks", "by": "Ann", "at": AT}])
    with pytest.raises(lineup.AskError):
        lineup.check_write_asks(cw, "risks")


# ---------------------------------------------------------------- through run_deck and the server
def test_run_deck_presents_the_lineup_moves_out_and_says_what_waits(production, demo_stages, build_demo, tmp_path, monkeypatch):
    """--lineup, --move-out and --write-slides on recorded stages with no model: the line-up is the person's, the slide moved out waits
    beside the deck, and a slide to write waits for a live build (no call)."""
    monkeypatch.setattr(spec, "RESERVE", True)
    monkeypatch.setattr(stages, "_call", lambda *a, **k: pytest.fail("no model call on a recorded run"))
    st = tmp_path / "st"
    shutil.copytree(demo_stages, st)
    cw = profiles.load("creative_work")
    mine = [t for t in cw["lineup"] if t != "proposition"]
    f = tmp_path / "lineup.json"
    f.write_text(json.dumps({"type": "creative_work", "lineup": mine, "by": BY, "at": AT}))
    w = tmp_path / "write.json"
    w.write_text(json.dumps([{"type": "risks", "by": BY, "at": AT}]))
    out = build_demo(st, tmp_path / "one", "--until", "deck", "--type", "creative_work", "--lineup", str(f), "--write-slides", str(w))
    deck = json.loads((out / "deck.json").read_text())
    assert "proposition" not in _shown(deck)
    assert deck["meta"]["lineup"]["lineup"] == mine and deck["meta"]["lineup"]["by"] == BY
    assert deck["meta"]["lineup"]["written"][0]["status"] == "waits"
    sid = next(s for s in validate.presented(deck) if deck["slides"][s]["type"] == "insight")
    mv = tmp_path / "move.json"
    mv.write_text(json.dumps([{"id": deck["meta"]["present"]["movable"][sid], "by": BY, "at": AT}]))
    out2 = build_demo(st, tmp_path / "two", "--until", "deck", "--type", "creative_work", "--lineup", str(f), "--move-out", str(mv))
    deck2 = json.loads((out2 / "deck.json").read_text())
    assert "insight" not in _shown(deck2) and deck2["meta"]["present"]["moved_out"][0]["type"] == "insight"
    f.write_text(json.dumps({"type": "credentials", "lineup": ["title"], "by": BY, "at": AT}))
    out3 = build_demo(st, tmp_path / "three", "--until", "deck", "--type", "creative_work", "--lineup", str(f))
    deck3 = json.loads((out3 / "deck.json").read_text())
    assert "another deck type" in deck3["meta"]["lineup"]["left_out"] and "proposition" in _shown(deck3)


def test_the_server_passes_the_asks_as_files_and_shows_the_lineup(tmp_path, monkeypatch):
    from test_server import FERN, INPUTS

    from deck import server as srv
    cfg = srv.Settings({"NAPKIN_DECK_DATA": str(tmp_path / "runs"), "NAPKIN_DECK_REPLAY": str(FERN / "stages"), "NAPKIN_DECK_PORT": "0"})
    s = srv.Server(cfg)
    d = srv.Doc(tmp_path / "doc", "doc")
    d.folder = tmp_path / "doc" / "k"
    seen = []
    monkeypatch.setattr(srv.run_deck, "main", lambda argv: seen.append(list(argv)) or {"type": {"id": "creative_work"}})
    body = {"doc": "doc", "inputs": INPUTS, "mode": "replay",
            "lineup": {"type": "creative_work", "lineup": ["title", "insight"], "by": BY, "at": AT, "note": "x"},
            "move_out": [{"id": "rv-insight-0a0b0c0d", "by": BY, "at": AT}], "write_slides": [{"type": "risks", "by": BY, "at": AT, "x": 1}]}
    req = srv.validate_request(body, cfg)
    s.call_engine(d, req, None)
    argv = seen[0]
    read = lambda flag: json.loads(open(argv[argv.index(flag) + 1]).read())   # noqa: E731
    assert read("--lineup") == {"type": "creative_work", "lineup": ["title", "insight"], "by": BY, "at": AT}
    assert read("--move-out") == [{"id": "rv-insight-0a0b0c0d", "by": BY, "at": AT}]
    assert read("--write-slides") == [{"type": "risks", "by": BY, "at": AT}]
    s.call_engine(d, srv.validate_request({"doc": "doc", "inputs": INPUTS, "mode": "replay"}, cfg), None)
    assert not {"--lineup", "--move-out", "--write-slides"} & set(seen[1])
    for bad in ({"lineup": {"lineup": "title", "by": BY, "at": AT}}, {"lineup": {"lineup": ["title"], "by": "Ann", "at": AT}},
                {"move_out": [{"id": "s04", "by": BY, "at": AT}]}, {"write_slides": [{"type": "Risks!", "by": BY, "at": AT}]},
                {"write_slides": "risks"}):
        with pytest.raises(srv.Refused):
            srv.validate_request({"doc": "doc", "inputs": INPUTS, "mode": "replay", **bad}, cfg)
    s.note_type(d, {"type": {"id": "creative_work"}})
    v = s.lineup_view(d)
    assert v["type"] == "creative_work" and v["lineup"][0]["label"] == "Cover" and "risks" in {x["type"] for x in v["more"]}
    s.note_type(d, {"type": {"id": "agency_pitch"}})
    d.pay = {"deck": {"slides": {"s01": {"type": "competition"}}, "reserve": [{"type": "timeline"}]}}
    got = {x["type"] for x in s.lineup_view(d)["more"]}
    assert got and "competition" not in got and "timeline" not in got and s.lineup_view(d)["lineup"] == []
