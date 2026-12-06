"""Package 64 (editable Deck slides, foundation): the person's changes on built slides (``review.edits``) applied by slide_edit before the
plan, and the ``data-part`` ids render_web writes so the page can name each part. Invented slides only, no model, no network.

Owner rule (2026-12-06): no keep-lock, no ask-first. Every change is logged and done as told (an earlier hand edit included); History
can undo. A person's words are never shortened or moved to the notes by the lean cut, the repair loop, less_text or the layout fit, and
every check still reads them: an unsourced number they typed is a numbers_trace finding.
"""
from __future__ import annotations

import copy
import json
import re

import pytest

from deck import layouts, lean_cap, render_web, repair, slide_edit, spec, validate
from deck.inputs import Inputs

WORDS = "alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar papa quebec romeo sierra tango".split()


def _w(n: int, start: int = 0) -> str:
    return " ".join(WORDS[(start + i) % len(WORDS)] for i in range(n))


def _inp():
    return Inputs(brief={}, how_to_win={}, open_questions=[], facts={}, findings={})


def _slide(type_="idea", title="One idea that carries the whole campaign", blocks=None):
    return {"type": type_, "section": "Test", "title": title, "blocks": blocks or [], "claims": [], "visual": {}, "status": "drafted",
            "requirements": [], "notes": ""}


def _deck(slides: dict, density="lean"):
    return {"meta": {"format": "pitch", "client": "Fernhollow Bakery", "project": "Spring launch", "kind": "agency",
                     "preferences": {"density": {"level": density}}},
            "requirements": {}, "order": list(slides), "slides": slides}


def _two():
    return _deck({"s01": _slide("title", "Fernhollow Bakery: spring"),
                  "s02": _slide(blocks=[{"kind": "text", "text": "Bread people queue for", "basis": "creative"},
                                        {"kind": "bullets", "items": ["Warm at seven", {"text": "Baked on site"}, {"text": "[Your best seller]", "human": True}]},
                                        {"kind": "kv", "items": [["Where", "Every high street"], ["When", "From March"]]}])})


def sha(v) -> str:
    return slide_edit.fingerprint(v)[:12]


def entry(i, part, after, deck=None, **kw):
    e = {"id": f"e{i}", "part": part, "op": "words", "after": after, "by": "human:sam", "at": f"2026-12-06T10:0{i}:00Z"}
    if deck is not None:
        before = slide_edit.value_of(deck, part)
        e.update(before=before, base_sha=sha(before))
    e.update(kw)
    return e


# ---------------------------------------------------------------------------------------------------- the log, applied in order
def test_entries_apply_in_order_the_latest_wins_and_each_changed_part_is_stamped_person():
    d = _two()
    e1 = entry(1, "s02.b0", "Bread worth the queue", d)
    probe = copy.deepcopy(d)
    slide_edit.apply(probe, [e1])
    e2 = entry(2, "s02.b0", "Bread worth getting up for", probe)   # made on the words e1 left
    e3 = entry(3, "s02.title", "The bakery the street wakes up for", d)
    rep = slide_edit.apply(d, [e1, e2, e3])
    s = d["slides"]["s02"]
    assert rep == {"applied": ["e1", "e2", "e3"], "skipped": []}
    assert s["blocks"][0]["text"] == "Bread worth getting up for", "the latest entry on a part wins"
    assert s["blocks"][0]["person"] == {"edit": "e2", "at": e2["at"]}
    assert s["title"] == "The bakery the street wakes up for" and s["title_person"] == {"edit": "e3", "at": e3["at"]}
    assert "person" not in s["blocks"][1] and "person" not in s["blocks"][2], "an untouched line carries no stamp"
    assert "human" not in json.dumps(s["blocks"][0]), "never the placeholder flag"


def test_an_edit_overwrites_an_earlier_hand_edit_when_asked_no_keep_lock():
    d = _two()
    e1 = entry(1, "s02.b1.i1", "Baked here before dawn", d)
    e2 = entry(2, "s02.b1.i1", "Baked on site every morning")   # no version named: done as told
    slide_edit.apply(d, [e1, e2])
    it = d["slides"]["s02"]["blocks"][1]["items"][1]
    assert it == {"text": "Baked on site every morning", "person": {"edit": "e2", "at": e2["at"]}}


def test_items_of_every_shape_take_the_words_a_string_bullet_becomes_a_stamped_item_and_a_filled_placeholder_is_no_longer_one():
    d = _two()
    slide_edit.apply(d, [entry(1, "s02.b1.i0", "Warm by seven", d), entry(2, "s02.b1.i2", "The sourdough", d),
                         entry(3, "s02.b2.i1", "From the first of March", d)])
    b = d["slides"]["s02"]["blocks"]
    assert b[1]["items"][0] == {"text": "Warm by seven", "person": {"edit": "e1", "at": "2026-12-06T10:01:00Z"}}
    assert b[1]["items"][2] == {"text": "The sourdough", "person": {"edit": "e2", "at": "2026-12-06T10:02:00Z"}}, "the placeholder flag goes"
    assert b[2]["items"][1] == ["When", "From the first of March"] and b[2]["person"]["edit"] == "e3", "a kv row's value; its block carries the stamp"


def test_an_edit_made_on_words_the_slide_no_longer_holds_is_refused_never_guessed_onto_them():
    d = _two()
    stale = entry(1, "s02.b0", "Bread worth the queue", before="Some other words", base_sha=sha("Some other words"))
    rep = slide_edit.apply(d, [stale])
    assert rep["applied"] == [] and rep["skipped"][0]["id"] == "e1" and rep["skipped"][0]["slide"] == "s02"
    assert "changed since this edit was made" in rep["skipped"][0]["why"]
    assert d["slides"]["s02"]["blocks"][0] == {"kind": "text", "text": "Bread people queue for", "basis": "creative"}, "nothing changed"
    with pytest.raises(slide_edit.StaleEdit):
        slide_edit.apply_entry(_two(), slide_edit.check_entry(stale))
    lines = slide_edit.needs_lines(d, rep)
    assert lines == [("s02", "Slide 2: a change you made was not applied (the line changed since this edit was made, so it was not applied: "
                              "your words are kept in its History; edit it again).")]


def test_the_same_words_are_still_the_persons_line_after_the_lean_cut_or_the_repair_loop_moved_or_shortened_them():
    d = _two()
    # the person saw item 1 at place 0 (the lean cut took an earlier bullet off the built slide): found by its version among its siblings
    moved = entry(1, "s02.b1.i0", "Baked here", before="Baked on site", base_sha=sha("Baked on site"))
    # the person saw the repair loop's delete-only shortening of block 0: still the same line
    short = entry(2, "s02.b0", "Bread the town queues for", before="Bread queue for", base_sha=sha("Bread queue for"))
    rep = slide_edit.apply(d, [moved, short])
    b = d["slides"]["s02"]["blocks"]
    assert rep["applied"] == ["e1", "e2"]
    assert b[1]["items"][0] == "Warm at seven" and b[1]["items"][1]["text"] == "Baked here"
    assert b[0]["text"] == "Bread the town queues for"


def test_undo_adds_an_entry_and_puts_back_the_built_words_whole_and_undoing_the_undo_puts_the_edit_back():
    d = _two()
    built = copy.deepcopy(d["slides"]["s02"]["blocks"][1]["items"][2])
    e1 = entry(1, "s02.b1.i2", "The sourdough", d)
    u = {"id": "u1", "op": "undo", "undoes": "e1", "by": "human:sam", "at": "2026-12-06T10:05:00Z"}
    rep = slide_edit.apply(d, [e1, u])
    assert rep["applied"] == ["e1", "u1"]
    assert d["slides"]["s02"]["blocks"][1]["items"][2] == built, "the placeholder is back as built, flag and all, with no stamp"
    redo = {"id": "u2", "op": "undo", "undoes": "u1", "by": "human:sam", "at": "2026-12-06T10:06:00Z"}
    d2 = _two()
    slide_edit.apply(d2, [e1, u, redo])
    assert d2["slides"]["s02"]["blocks"][1]["items"][2] == {"text": "The sourdough", "person": {"edit": "u2", "at": redo["at"]}}
    d3 = _two()
    rep3 = slide_edit.apply(d3, [{"id": "u9", "op": "undo", "undoes": "e7", "by": "human:sam", "at": "t"}])
    assert rep3["applied"] == [] and "nothing to undo" in rep3["skipped"][0]["why"]


def test_unknown_parts_and_malformed_entries_are_skipped_with_a_note_never_a_crash():
    d = _two()
    before = copy.deepcopy(d)
    log = [entry(1, "s99.title", "Nope"), entry(2, "s02.b7", "Nope"), entry(3, "s02.b1.i9", "Nope"), entry(4, "s02.picture", "Nope"),
           entry(5, "s02.b0", "Fine words"), {"id": "e6", "part": "s02.b0", "op": "paint", "by": "x", "at": "t"}, "not an entry",
           {"id": "e7", "part": "s02.b0", "op": "words", "by": "x", "at": "t"}, entry(5, "s02.b0", "Twice")]
    rep = slide_edit.apply(d, log)
    assert rep["applied"] == ["e5"]
    why = {x["id"]: x["why"] for x in rep["skipped"]}
    assert "no slide s99" in why["e1"] and "no such line" in why["e2"] and "no such point" in why["e3"]
    assert "picture panel" in why["e4"] and "not a change a slide takes" in why["e6"] and "no words" in why["e7"]
    assert len(rep["skipped"]) == 8
    assert d["slides"]["s02"]["blocks"][0]["text"] == "Fine words"
    drop = lambda sl: {k: v for k, v in sl.items() if k != "blocks"}   # noqa: E731
    assert drop(d["slides"]["s02"]) == drop(before["slides"]["s02"]) and d["slides"]["s02"]["blocks"][1:] == before["slides"]["s02"]["blocks"][1:]
    assert d["slides"]["s01"] == before["slides"]["s01"]
    assert slide_edit.apply(d, None) == {"applied": [], "skipped": []}


# ---------------------------------------------------------------------------------------------------- every check reads the words
def test_an_unsourced_number_a_person_typed_is_a_numbers_trace_finding_even_in_a_creative_line():
    d = _two()
    assert not [f for f in validate.run(d, _inp()) if f["check"] == "numbers_trace"]
    slide_edit.apply(d, [entry(1, "s02.b0", "Sales rose 37 percent in a year", d), entry(2, "s02.b1.i1", "Baked 480 times a day", d)])
    found = [f for f in validate.run(d, _inp()) if f["check"] == "numbers_trace"]
    assert {f["slide"] for f in found} == {"s02"} and all(f["level"] == "error" for f in found)
    assert any("'37'" in f["message"] for f in found) and any("'480'" in f["message"] for f in found)


def test_person_lines_survive_the_lean_cut_the_repair_loop_and_the_layout_fit():
    items = [{"text": _w(6)}, {"text": _w(7, 3)}, {"text": _w(8, 5)}, {"text": _w(9, 7)}]
    d = _deck({"s01": _slide("territory", "A territory that shows the season", blocks=[{"kind": "bullets", "items": items},
                                                                                        {"kind": "text", "text": _w(9, 2)}])})
    mine = _w(9, 7)
    slide_edit.apply(d, [entry(1, "s01.b0.i3", mine + " kept", d), entry(2, "s01.b1", _w(9, 2) + " too", d)])
    planned = json.loads(json.dumps(d))
    cuts = lean_cap.trim(d, planned)
    assert cuts, "the slide is over its lean caps: the cut runs"
    kept = [it["text"] for it in d["slides"]["s01"]["blocks"][0]["items"]]
    assert mine + " kept" in kept, "the cut takes the last plain bullet, never the person's"
    s = d["slides"]["s01"]
    assert repair.eligible_fields(s, 1) == [], "the repair loop's shorten never reaches a person's block"
    assert all(fid != f"0.{len(kept) - 1}" for fid, _t, _l in repair.eligible_fields(s, 0)), "nor a person's item"
    moves = layouts._movable(d, "s01", s, "review", False) + layouts._last_resort(d, "s01", s, "review")
    assert not [c for c in moves if (c[0], c[1]) in ((0, len(kept) - 1), (1, None))], "the layout fit never moves a person's words to the notes"


def test_the_client_file_keeps_a_placeholder_the_person_filled():
    d = _two()
    assert "[Your best seller]" not in [t for t, _ in validate._texts(d["slides"]["s02"], internal=False, human=False)], "a placeholder is not a client line"
    slide_edit.apply(d, [entry(1, "s02.b1.i2", "The sourdough", d)])
    s = d["slides"]["s02"]
    assert "The sourdough" in [t for t, _ in validate._texts(s, internal=False, human=False)]
    shown = spec.shown_blocks(s, "client")
    assert any(isinstance(i, dict) and i.get("text") == "The sourdough" for b in shown for i in b.get("items") or [])
    d["meta"]["audience"] = "client"
    html = "".join(v["html"] for v in render_web.slide_views(d, _inp(), clean=True))
    assert "The sourdough" in html and 'data-part="s02.b1.i2"' in html


# ---------------------------------------------------------------------------------------------------- data-part on the web deck
def test_every_shown_part_carries_a_data_part_id_that_names_it_in_deck_json():
    d = _two()
    views = render_web.slide_views(d, _inp())
    html = "".join(v["html"] for v in views)
    parts = re.findall(r'data-part="([^"]+)"', html)
    for p in ("s01.title", "s02.title", "s02.b0", "s02.b1", "s02.b1.i0", "s02.b1.i1", "s02.b1.i2", "s02.b2", "s02.b2.i0", "s02.b2.i1"):
        assert p in parts, p
    for p in set(parts):
        slide_edit.value_of(d, p)   # every id resolves to the deck's own words
    assert render_web.slide_views(d, _inp()) == views, "the same deck gives the same ids"


def test_an_item_the_plan_moved_to_the_notes_leaves_a_gap_never_renumbers_the_rest():
    d = _two()
    s = d["slides"]["s02"]
    tagged = render_web._tagged("s02", {**s, "layout": {}}, "review")
    assert tagged[1]["_iparts"] == ["s02.b1.i0", "s02.b1.i1", "s02.b1.i2"]
    real = spec.moved_map
    try:
        spec.moved_map = lambda *_a, **_k: {1: {1}}
        tagged = render_web._tagged("s02", s, "review")
    finally:
        spec.moved_map = real
    assert [i if isinstance(i, str) else i["text"] for i in tagged[1]["items"]] == ["Warm at seven", "[Your best seller]"]
    assert tagged[1]["_iparts"] == ["s02.b1.i0", "s02.b1.i2"]
    assert "_part" not in json.dumps(s), "deck.json itself is never tagged"


# ---------------------------------------------------------------------------------------------------- through the runner and the fixtures
@pytest.fixture(scope="module")
def built(tmp_path_factory):
    from deck.bench import fixtures
    root = tmp_path_factory.mktemp("p64")
    return {k: fixtures.build_one("lumen_water_prompt", root / k, geometry_only=True, density=None) for k in ("one", "two")}, root


def _parts(run_dir) -> dict:
    html = (run_dir / "deck.html").read_text()
    out = {}
    for sec in re.findall(r'<section class="slide[^"]*" id="(s\d+)"(.*?)</section>', html, re.S):
        out[sec[0]] = re.findall(r'data-part="([^"]+)"', sec[1])
    return out


def test_the_built_web_deck_has_a_part_id_on_every_shown_title_block_and_item_and_two_builds_give_the_same_ids(built):
    from deck import less_text
    runs, _root = built
    one, two = _parts(runs["one"]), _parts(runs["two"])
    assert one == two and one, "ids are stable across rebuilds"
    deck = json.loads((runs["one"] / "deck.json").read_text())
    for sid in deck["order"]:
        got = set(one.get(sid) or [])
        assert f"{sid}.title" in got, sid
        for b in less_text.shown(deck["slides"][sid], render_web._tagged(sid, deck["slides"][sid], "review"), "review"):
            p = b.get("_part")
            if not p or not (any(str(b.get(k) or "").strip() for k in ("text", "title", "from", "to", "answer")) or b.get("items") or b.get("rows") or b.get("lines")):
                continue
            assert p in got or any(x.startswith(p + ".i") for x in got), (sid, p, b["kind"])
        for p in got:
            if slide_edit.parse_part(p)[1] != "picture":
                slide_edit.value_of(deck, p)


def test_review_edits_reach_the_built_deck_stamped_and_an_entry_that_cannot_apply_is_a_needs_you_line(built):
    from deck.bench import fixtures
    runs, root = built
    deck = json.loads((runs["one"] / "deck.json").read_text())
    sid = next(x for x in deck["order"] if deck["slides"][x]["type"] not in ("title", "close"))
    part = f"{sid}.title"
    rv = root / "review.json"
    log = [entry(1, part, "A headline the person wrote", deck), entry(2, "s99.title", "Nowhere")]
    rv.write_text(json.dumps({"review": {"edits": log}}))
    out = fixtures.build_one("lumen_water_prompt", root / "edited", geometry_only=True, density=None, extra=("--review", str(rv)))
    got = json.loads((out / "deck.json").read_text())
    s = got["slides"][sid]
    assert s["title"] == "A headline the person wrote" and s["title_person"]["edit"] == "e1"
    assert f'data-part="{part}">A headline the person wrote<' in (out / "deck.html").read_text()
    needs = [x for x in got["meta"].get("needs_you") or [] if x.get("check") == "slide_edit"]
    assert len(needs) == 1 and "the deck has no slide s99 now" in needs[0]["text"]
    rep = json.loads((out / "report.json").read_text())
    assert rep["slide_edits"]["applied"] == 1 and rep["slide_edits"]["skipped"][0]["id"] == "e2"


# ---------------------------------------------------------------------------------------------------- the engine server
def test_the_server_sends_review_edits_to_the_engine_and_an_edit_gives_a_new_out_folder(tmp_path, monkeypatch):
    from pathlib import Path
    from deck import server as srv
    fern = Path(__file__).parent / "fixtures" / "fernley"
    inputs = {"prompt": {"text": (fern / "prompt.txt").read_text().strip(), "client": "Fernley Drinks Ltd (FICTIONAL)", "project": "Fernley Tea 2027",
                         "agency": ""}, "kind": "agency", "format": "pitch"}
    cfg = srv.Settings({"NAPKIN_DECK_DATA": str(tmp_path / "runs"), "NAPKIN_DECK_REPLAY": str(fern / "stages"), "NAPKIN_DECK_PORT": "0"})
    s = srv.Server(cfg)
    d = srv.Doc(tmp_path / "doc", "doc")
    d.folder = tmp_path / "doc" / "k"
    seen = []
    monkeypatch.setattr(srv.run_deck, "main", lambda argv: seen.append(list(argv)) or {})
    log = [{"id": "e1", "part": "s03.title", "op": "words", "after": "Tea people keep", "by": "human:sam", "at": "t"}]
    req = srv.validate_request({"doc": "doc", "inputs": inputs, "mode": "replay", "render": True, "review": {"edits": log}}, cfg)
    s.call_engine(d, req, None)
    argv = seen[0]
    assert json.loads(Path(argv[argv.index("--review") + 1]).read_text()) == {"edits": log}
    assert srv.out_key(inputs) == "" and srv.out_key(inputs, {"edits": []}) == "", "no edits: the folder is as before"
    pins = {**inputs, "review": {"pinned": {"s03": {}}}}
    assert srv.out_key(pins, {}) == srv.out_key(pins), "pins alone key as before"
    a, b = srv.out_key(inputs, {"edits": log}), srv.out_key(inputs, {"edits": log + [{**log[0], "id": "e2", "after": "Other"}]})
    assert len({"", a, b}) == 3, "each new edit gives its own out folder, the paid stages stay cached"
