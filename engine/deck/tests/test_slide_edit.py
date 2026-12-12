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


# ---------------------------------------------------------------------------------------------------- the packages' contracts, one rule
#: The same three values and fingerprints are in app/tests/deckMaker.test.ts: the page computes base_sha by the same rule.
SHARED_VECTOR = [
    ("The Irish relish that makes Tuesday's tea taste like you tried.", "7aeaa66d2ea7f5cea3c34d1aa7989e8f9b890ba2986852a7be29c9ce42b2cbf7"),
    ({"text": "Café crème — 3 in 5 “runners”\nsay so", "heading": 'Écoute "oui"'}, "bf2c898f02217feb13a4547407c1dbf6a10b9d6582ced3bc8c79026c9ff149fc"),
    (["Where", "Every high street é \U0001F600"], "b807ee3594e99587e794ddcd55603520ce4ed9e693f947083bbbc0db5e75d541"),
]


def test_base_sha_is_one_rule_shared_with_the_page_canonical_json_hashed_with_sha256():
    for v, want in SHARED_VECTOR:
        assert slide_edit.fingerprint(v) == want, v
    assert slide_edit.value_json(SHARED_VECTOR[1][0]) == '{"heading":"Écoute \\"oui\\"","text":"Café crème — 3 in 5 “runners”\\nsay so"}'
    d = _two()   # an entry the page made on the words it showed (base_sha its first 12) applies; one made on other words is refused in words
    ok = {"id": "e1", "part": "s02.b0", "op": "words", "before": "Bread people queue for", "after": "Bread worth the queue",
          "base_sha": slide_edit.fingerprint("Bread people queue for")[:12], "by": "human:sam", "at": "t"}
    stale = {**ok, "id": "e2", "base_sha": slide_edit.fingerprint("Some words the slide never held")[:12], "before": "Some words the slide never held"}
    rep = slide_edit.apply(d, [stale, ok])
    assert rep["applied"] == ["e1"] and rep["skipped"][0]["id"] == "e2" and "changed since this edit was made" in rep["skipped"][0]["why"]
    assert slide_edit.apply(_two(), [{**ok, "base_sha": "not-hex"}])["skipped"][0]["why"].startswith("edit e1 names no version"), "said, never a crash"


def test_attach_a_source_puts_the_refs_on_the_part_and_an_undo_takes_them_back():
    d = _two()
    same = entry(1, "s02.b0", "Bread people queue for", d, refs=["brief:objectives"])   # Attach a source: the words stay
    item = entry(2, "s02.b1.i0", "Warm at seven", d, refs=["f_ab12"])   # a plain bullet: it becomes an item with its own refs
    title = entry(3, "s02.title", "One idea that carries the whole campaign", d, refs=["brief:proposition"])
    rep = slide_edit.apply(d, [same, item, title])
    s = d["slides"]["s02"]
    assert rep["applied"] == ["e1", "e2", "e3"] and rep["skipped"] == []
    assert s["blocks"][0]["refs"] == ["brief:objectives"] and s["blocks"][0]["person"]["edit"] == "e1", "a sourced line is the person's line all the same"
    assert s["blocks"][1]["items"][0] == {"text": "Warm at seven", "person": {"edit": "e2", "at": item["at"]}, "refs": ["f_ab12"]}
    assert s["claims"] == [{"text": "One idea that carries the whole campaign", "refs": ["brief:proposition"], "basis": "sourced"}], "a title's refs on its claim"
    assert "brief:objectives" in validate.slide_refs(s) and "f_ab12" in validate.slide_refs(s), "the checks read them"
    d2 = _two()
    undo = {"id": "u1", "part": "s02.b0", "op": "undo", "undoes": "e1", "by": "human:sam", "at": "t"}
    slide_edit.apply(d2, [entry(1, "s02.b0", "Bread people queue for", _two(), refs=["brief:objectives"]), undo])
    assert d2["slides"]["s02"]["blocks"][0] == _two()["slides"]["s02"]["blocks"][0], "undone: the built line back whole, no refs, no stamp"
    with pytest.raises(slide_edit.EditRefused):
        slide_edit.check_entry({**same, "refs": "brief:objectives"})


def test_a_rewrite_entry_by_the_deck_agent_carries_refs_and_who_asked():
    d = _two()
    e = {"id": "rw_1", "part": "s02.b0", "op": "rewrite", "before": "Bread people queue for", "after": "Bread the street queues for",
         "refs": ["brief:objectives"], "base_sha": sha("Bread people queue for"), "note": "warmer", "by": "agent:deck", "asked_by": "human:ana", "at": "t"}
    assert slide_edit.check_entry(e)["asked_by"] == "human:ana"
    assert slide_edit.apply(d, [e])["applied"] == ["rw_1"]
    assert d["slides"]["s02"]["blocks"][0]["text"] == "Bread the street queues for" and d["slides"]["s02"]["blocks"][0]["refs"] == ["brief:objectives"]


def test_speaker_notes_by_hand_are_done_as_told_stamped_and_undone():
    d = _two()
    d["slides"]["s02"]["notes"] = "Say the queue story."
    words = {"id": "n1", "part": "s02.notes", "op": "words", "before": "Why it works: the queue\nSay the queue story.", "after": "Open on the queue at seven.",
             "base_sha": "", "note": "", "by": "human:sam", "at": "t1"}   # the page showed the notes with a moved point: never stale for that
    rep = slide_edit.apply(d, [words])
    assert rep == {"applied": ["n1"], "skipped": []}
    assert d["slides"]["s02"]["notes"] == "Open on the queue at seven." and d["slides"]["s02"]["notes_person"] == {"edit": "n1", "at": "t1"}
    d2 = _two()
    d2["slides"]["s02"]["notes"] = "Say the queue story."
    slide_edit.apply(d2, [words, {"id": "n2", "part": "s02.notes", "op": "undo", "undoes": "n1", "before": "Open on the queue at seven.",
                                  "after": words["before"], "base_sha": "", "by": "human:sam", "at": "t2"}])
    assert d2["slides"]["s02"]["notes"] == "Say the queue story." and "notes_person" not in d2["slides"]["s02"]
    assert slide_edit.parse_part("s02.notes") == ("s02", "notes", None, None)


def test_make_this_slide_again_and_its_undo_are_left_to_slide_level_never_said_as_skipped():
    d = _two()
    again = {"id": "ed_1", "part": "s02", "op": "slide_again", "before": "One idea that carries the whole campaign", "after": "", "base_sha": "",
             "note": "warmer", "by": "human:sam", "at": "t"}
    undo = {"id": "ed_2", "part": "s02", "op": "undo", "undoes": "ed_1", "before": "", "after": again["before"], "base_sha": "", "by": "human:sam", "at": "t"}
    old_undo = {"id": "ed_3", "part": "s02", "op": "undo", "before": "", "after": "", "base_sha": "", "by": "human:sam", "at": "t"}   # an older page named none
    rep = slide_edit.apply(d, [again, undo, old_undo])
    assert rep == {"applied": [], "skipped": [], "theirs": ["ed_1", "ed_2", "ed_3"]} and d == _two()
    assert slide_edit.slide_level_entry(again) and not slide_edit.slide_level_entry({**again, "after": {"title": "T", "blocks": []}})
    from deck import slide_level
    assert slide_level.request({"edits": [again, undo]}) == {"edits": [again, undo]}
    assert slide_level._clean_edit(undo)["undoes"] == "ed_1"


def test_a_line_the_person_vouched_for_keeps_its_figure_without_a_numbers_trace_error():
    from types import SimpleNamespace
    d = _two()
    slide_edit.apply(d, [entry(1, "s02.b0", "Queues up 37% since the new oven", d)])
    def trace(inp):
        return [f for f in validate.run(d, inp) if f["check"] == "numbers_trace" and f["slide"] == "s02" and "37" in f["message"]]
    assert trace(_inp()), "unsourced and not vouched for: a numbers_trace error"
    inp = _inp()
    inp.verified = {"s02.b0": {"by": "human:sam", "at": "t", "sha": sha("Queues up 37% since the new oven")}}   # I vouch for it, on these words
    assert trace(inp) == [], "on the person's word"
    older = _inp()   # an older page's vouch {by, at}, given after the edit: it covers the person's words
    older.verified = {"s02.b0": {"by": "human:sam", "at": "2026-12-06T10:30:00Z"}}
    assert trace(older) == []
    other = _inp()
    other.verified = {"s02.title": {"by": "human:sam", "at": "t"}, "s02.b9": {"by": "x", "at": "t"}}
    assert trace(other), "a vouch on another part, or on a part the deck lacks, vouches for nothing here"
    assert validate.vouched_texts(d, inp.verified) == {"s02": {"Queues up 37% since the new oven"}}
    # the runner reads the vouches the middleware carries in the review file, with the words' sha
    from deck import run_deck
    import tempfile, pathlib
    with tempfile.TemporaryDirectory() as t:
        f = pathlib.Path(t) / "review.json"
        f.write_text(json.dumps({"edits": [], "vouched": {"s02.b0": {"by": "human:sam", "at": "t", "sha": "abcdef012345"}}}))
        assert run_deck._review_vouched(SimpleNamespace(review=f)) == {"s02.b0": {"by": "human:sam", "at": "t", "sha": "abcdef012345"}}
    assert run_deck._review_vouched(SimpleNamespace(review=None)) == {}


# ---------------------------------------------------------------------------------------------------- applied, skipped, and what comes after
def test_a_skipped_edit_is_reported_by_id_its_undo_is_a_quiet_no_op_and_the_next_edit_made_on_the_built_words_applies():
    d = _two()
    stale = entry(1, "s02.b0", "Bread worth the queue", before="Words of an older build", base_sha=sha("Words of an older build"))
    undo = {"id": "u1", "op": "undo", "undoes": "e1", "by": "human:sam", "at": "t"}
    undo2 = {"id": "u2", "op": "undo", "undoes": "u1", "by": "human:sam", "at": "t"}
    probe = copy.deepcopy(d)
    probe["slides"]["s02"]["blocks"][0]["text"] = "Bread worth the queue"
    old_page = entry(2, "s02.b0", "Bread worth getting up for", probe)   # an older page hashed from the skipped words it still showed
    fresh = entry(3, "s02.b0", "Bread the street gets up for", _two())   # the page now hashes from deck.json once the newest was skipped
    rep = slide_edit.apply(d, [stale, undo, undo2, old_page, fresh])
    assert rep["applied"] == ["e3"]
    sk = {x["id"]: x for x in rep["skipped"]}
    assert set(sk) == {"e1", "u1", "u2", "e2"}
    assert sk["u1"]["quiet"] and sk["u2"]["quiet"] and "nothing to undo" in sk["u1"]["why"]
    assert not sk["e1"].get("quiet") and not sk["e2"].get("quiet")
    assert d["slides"]["s02"]["blocks"][0]["text"] == "Bread the street gets up for"
    lines = slide_edit.needs_lines(d, rep)
    assert len(lines) == 2, "the undo of a change that was not applied asks nothing of the person"


def test_the_runner_records_applied_and_skipped_ids_on_the_deck_and_built_review_counts_only_those_built(tmp_path):
    from types import SimpleNamespace
    from deck import run_deck, server as srv
    import jsonschema
    from pathlib import Path
    d = _two()
    log = [entry(1, "s02.b0", "Bread worth the queue", d), entry(2, "s02.title", "Nope", before="Old", base_sha=sha("Old")),
           {"id": "u2", "op": "undo", "undoes": "e2", "by": "human:sam", "at": "t"}]
    rv = tmp_path / "review.json"
    rv.write_text(json.dumps({"edits": log}))
    rep: dict = {}
    run_deck._apply_slide_edits(SimpleNamespace(review=rv), d, None, rep)
    m = d["meta"]["slide_edits"]
    assert m["applied"] == ["e1"] and m["theirs"] == []
    assert [(x["id"], bool(x.get("quiet"))) for x in m["skipped"]] == [("e2", False), ("u2", True)]
    root = Path(__file__).resolve().parents[3]
    jsonschema.validate(m, json.loads((Path(__file__).resolve().parents[1] / "deck.schema.json").read_text())["properties"]["meta"]["properties"]["slide_edits"])
    app = json.loads((root / "app" / "templates" / "deck-maker" / "schema.json").read_text())["properties"]["deck"]["properties"]["meta"]["properties"]
    jsonschema.validate(m, app["slide_edits"])
    br = srv.built_review({"edits": log}, d["meta"])
    assert br["edits"] == ["e1", "u2"], "a skipped edit is not built; a quiet one is"
    assert [x["id"] for x in br["skipped"]] == ["e2"] and "changed since this edit was made" in br["skipped"][0]["why"]
    jsonschema.validate(br, app["built_review"])
    assert srv.built_review({"edits": log}) == {"edits": ["e1", "e2", "u2"], "rewrites": [], "appendix": []}, "a deck with no record: as before"


def test_a_line_edit_then_make_this_slide_again_the_later_ask_wins_and_the_hand_edit_comes_back_only_on_its_own_words():
    d = _two()
    e1 = entry(1, "s02.b0", "Bread worth the queue", d)   # made on the built line
    e1b = entry(2, "s02.b1.i0", "Warm by half six", d)
    again = {"id": "ed_3", "part": "s02", "op": "slide_again", "before": d["slides"]["s02"]["title"], "after": "", "base_sha": "",
             "note": "warmer", "by": "human:sam", "at": "t"}
    # slide_level ran first (before slide_edit) and wrote line b0 again; it left the bullets as they were
    d["slides"]["s02"]["blocks"][0]["text"] = "Bread the town lines up for"
    rep = slide_edit.apply(d, [e1, e1b, again])
    assert rep["applied"] == ["e2"] and rep["theirs"] == ["ed_3"]
    assert d["slides"]["s02"]["blocks"][0]["text"] == "Bread the town lines up for", "the later Make this slide again stands"
    assert d["slides"]["s02"]["blocks"][1]["items"][0]["text"] == "Warm by half six", "a line it did not write again keeps the hand edit"
    assert rep["skipped"][0]["id"] == "e1" and rep["skipped"][0]["quiet"] and "later ask stands" in rep["skipped"][0]["why"]
    assert slide_edit.needs_lines(d, rep) == []
    # Make this slide again undone: slide_level puts the built line back, so the hand edit applies again
    d2 = _two()
    undo = {"id": "ed_4", "part": "s02", "op": "undo", "undoes": "ed_3", "by": "human:sam", "at": "t"}
    assert slide_edit.apply(d2, [e1, again, undo])["applied"] == ["e1"]
    # a stale edit with a Make this slide again only BEFORE it is said: nothing later replaced it
    d3 = _two()
    d3["slides"]["s02"]["blocks"][0]["text"] = "Bread the town lines up for"
    rep3 = slide_edit.apply(d3, [again, e1])
    assert rep3["skipped"][0]["id"] == "e1" and not rep3["skipped"][0].get("quiet")


# ---------------------------------------------------------------------------------------------------- broken, empty and stale words
def test_a_broken_character_or_an_empty_line_is_refused_in_words_and_the_server_key_never_crashes():
    d = _two()
    broken = entry(1, "s02.b0", "Bread \ud83d worth it", d)
    empty = entry(2, "s02.title", "   ", d)
    empty_row = entry(3, "s02.b2.i0", ["", " "], d)
    rep = slide_edit.apply(d, [broken, empty, empty_row, {"id": "e4", "part": "s02.b\udc00", "op": "words", "after": "x"}])
    why = {x["id"]: x["why"] for x in rep["skipped"]}
    assert rep["applied"] == [] and "broken character" in why["e1"] and "a line needs words" in why["e2"] and "a line needs words" in why["e3"]
    json.dumps(rep, ensure_ascii=False).encode("utf-8")   # the record is writable: no half character in it
    notes = {"id": "n1", "part": "s02.notes", "op": "words", "after": "", "by": "human:sam", "at": "t"}
    assert slide_edit.apply(_two(), [notes])["applied"] == ["n1"], "the speaker notes may be emptied"
    from deck import server as srv
    assert srv.out_key({}, {"edits": [broken]}) and srv.out_key({}, {"vouched": {"s02.b0": {"by": "\udc00"}}})


def test_speaker_notes_cap_is_2000_characters():
    assert slide_edit.TEXT_MAX == 2000
    ok = {"id": "n1", "part": "s02.notes", "op": "words", "after": "x" * 2000, "by": "human:sam", "at": "t"}
    slide_edit.check_entry(ok)
    with pytest.raises(slide_edit.EditRefused, match="longer than 2000"):
        slide_edit.check_entry({**ok, "after": "x" * 2001})


def test_an_edit_made_on_older_words_of_a_line_another_tab_changed_is_stale_never_laid_over_them():
    d = _two()
    a = entry(1, "s02.b0", "Bread people queue for at seven", d)   # tab A lengthened the line
    b = entry(2, "s02.b0", "Bread worth the queue", d)              # tab B, still on the built words: they are a subsequence of tab A's
    rep = slide_edit.apply(d, [a, b])
    assert rep["applied"] == ["e1"] and rep["skipped"][0]["id"] == "e2" and "changed since" in rep["skipped"][0]["why"]
    assert d["slides"]["s02"]["blocks"][0]["text"] == "Bread people queue for at seven"
    d2 = _two()   # no base_sha, only before: the same rule
    rep2 = slide_edit.apply(d2, [entry(1, "s02.b0", "Bread people queue for at seven"),
                                 entry(2, "s02.b0", "Bread worth the queue", before="Bread people queue for")])
    assert rep2["applied"] == ["e1"] and rep2["skipped"][0]["id"] == "e2"
    # the person's own next edit, made on their words as the page shows them, applies
    d3 = _two()
    probe = copy.deepcopy(d3)
    slide_edit.apply(probe, [a])
    assert slide_edit.apply(d3, [a, entry(2, "s02.b0", "Bread worth the queue at seven", probe)])["applied"] == ["e1", "e2"]


def test_a_vouch_is_tied_to_the_words_vouched_for_an_edit_after_it_voids_it():
    d = _two()
    e1 = entry(1, "s02.b0", "Footfall grew 12% in a year", d)
    slide_edit.apply(d, [e1])
    def trace(deck, verified, fig):
        inp = _inp()
        inp.verified = verified
        return [f for f in validate.run(deck, inp) if f["check"] == "numbers_trace" and f["slide"] == "s02" and fig in f["message"]]
    vouch = {"s02.b0": {"by": "human:sam", "at": "2026-12-06T10:05:00Z", "sha": sha("Footfall grew 12% in a year")}}
    assert trace(d, vouch, "12") == []
    d2 = _two()   # then the person edits the vouched line to 40%: the vouch no longer covers it
    probe = copy.deepcopy(d2)
    slide_edit.apply(probe, [e1])
    e2 = entry(2, "s02.b0", "Footfall grew 40% in a year", probe, at="2026-12-06T10:09:00Z")
    slide_edit.apply(d2, [e1, e2])
    assert trace(d2, vouch, "40"), "the sha names the 12% words: 40% is unsourced and not vouched for"
    old = {"s02.b0": {"by": "human", "at": "2026-12-06T10:05:00Z"}}   # an older page's vouch, given before the 40% edit
    assert trace(d2, old, "40"), "an older vouch given before the last edit covers nothing"
    assert trace(d2, {"s02.b0": {"by": "human", "at": "2026-12-06T10:10:00Z"}}, "40") == [], "given after it, it covers the words"
    assert trace(d2, {"s02.b0": {"by": "human", "at": "not a time"}}, "40"), "a time it cannot read covers nothing"
    built = _two()   # an older vouch on words as built (no person stamp) holds while they stay as built
    built["slides"]["s02"]["blocks"][0] = {"kind": "text", "text": "Footfall grew 12% in a year"}
    assert trace(built, {}, "12"), "unsourced as built"
    assert trace(built, old, "12") == [] and trace(built, {"s02.b0": {"by": "h", "at": "t", "sha": "zz"}}, "12"), "a bad sha vouches nothing"
    assert slide_edit.person_of(d2, "s02.b0")["edit"] == "e2" and slide_edit.person_of(_two(), "s02.title") is None


# ---------------------------------------------------------------------------------------------------- the person's words render as typed
def test_a_persons_words_render_as_typed_in_the_web_deck_and_the_pptx_no_strike_no_money_form(tmp_path):
    from deck import numfmt, render_pptx
    from pptx import Presentation
    d = _two()
    typed = "Was ~~old~~ now 1500000 euro & <more>"
    built_line = "Built price 2500000 euro, ~~struck~~"
    d["slides"]["s02"]["blocks"].append({"kind": "text", "text": built_line, "basis": "creative"})
    slide_edit.apply(d, [entry(1, "s02.b0", typed, d), entry(2, "s02.title", "Save ~~£2000000~~ today", d)])
    assert typed in numfmt.person_texts(d) and built_line not in numfmt.person_texts(d)
    out = render_web.render(d, _inp(), tmp_path / "deck.html")
    html = out.read_text() if hasattr(out, "read_text") else (tmp_path / "deck.html").read_text()
    assert "Was ~~old~~ now 1500000 euro &amp; &lt;more&gt;" in html, "escaped only"
    assert "Save ~~£2000000~~ today" in html
    assert "<s>struck</s>" in html and "€2.5m" in html, "built copy keeps the strike and the money form"
    assert not numfmt.VERBATIM.get(), "the render leaves no person words behind"
    pp = render_pptx.render(d, _inp(), tmp_path / "deck.pptx")
    text = " ".join(r.text for sl in Presentation(str(pp)).slides for sh in sl.shapes if sh.has_text_frame
                    for para in sh.text_frame.paragraphs for r in para.runs).replace(" ", " ")
    assert "Was ~~old~~ now 1500000 euro & <more>" in text and "Save ~~£2000000~~ today" in text
    assert "€2.5m" in text and "~~struck~~" not in text


# ---------------------------------------------------------------------------------------------------- G3 61/62/65: a slide's identity across builds
def test_an_edit_follows_its_slide_when_the_slides_are_renumbered():
    """Move out, Make this slide and Bring back renumber the slides: an edit made on s02 lands on the same slide when it is s03 now, never
    on whatever slide holds s02, and one whose slide left the deck is said, not guessed onto another."""
    d = _two()
    keys = slide_edit.slide_keys(d)
    e = entry(1, "s02.b0", "Bread worth the queue", d, slide_key=keys["s02"])
    gone = entry(2, "s02.title", "A title", d, slide_key="k0000000000")
    # the next build: a slide the person asked for comes in at s02, so the edited slide is s03 now
    after = _deck({"s01": copy.deepcopy(d["slides"]["s01"]), "s02": _slide("insight", "Held back, now made"), "s03": copy.deepcopy(d["slides"]["s02"])})
    rep = slide_edit.apply(after, [e, gone])
    assert rep["applied"] == ["e1"]
    assert after["slides"]["s03"]["blocks"][0]["text"] == "Bread worth the queue" and after["slides"]["s02"]["title"] == "Held back, now made"
    assert [(x["id"], x["slide"]) for x in rep["skipped"]] == [("e2", "s02")] and "not in the deck now" in rep["skipped"][0]["why"]
    assert "Held back, now made" == after["slides"]["s02"]["title"], "never laid on the slide that took its place"


def test_slide_keys_are_the_slide_not_its_place_and_ignore_the_persons_words():
    d = _two()
    k = slide_edit.slide_keys(d)
    moved = _deck({"s01": _slide("insight", "New one"), "s02": d["slides"]["s01"], "s03": d["slides"]["s02"]})
    k2 = slide_edit.slide_keys(moved)
    assert k2["s02"] == k["s01"] and k2["s03"] == k["s02"] and len(set(k.values())) == 2
    twin = _deck({"s01": _slide(title="Same"), "s02": _slide(title="Same")})
    assert len(set(slide_edit.slide_keys(twin).values())) == 2
    # an entry without a key (an older page) is as it was
    assert slide_edit.rekey([{"id": "x", "part": "s02.b0"}], k2) == [{"id": "x", "part": "s02.b0"}]


def test_a_layout_pick_reaches_the_plan_on_the_slide_it_was_made_on_and_is_recorded(tmp_path):
    """G3 57: the page's look.layouts travels as review.layouts; the build finds the slide by its key and says whether it drew it."""
    from types import SimpleNamespace

    from deck import run_deck, server
    rv = server.with_layouts({}, {"look": {"layouts": {"s02": "statement_quote", "s09": "BAD"}, "layout_keys": {"s02": "kmine"}}})
    assert rv == {"layouts": {"s02": {"id": "statement_quote", "slide_key": "kmine"}}}
    assert server.out_key({}, rv) != server.out_key({}, {}), "a pick is a change: its own out folder"
    f = tmp_path / "review.json"
    f.write_text(json.dumps(rv))
    d = _deck({"s01": _slide("title", "Cover"), "s02": _slide(title="Other"), "s03": _slide(title="Mine")})
    d["meta"]["slide_keys"] = {"s01": "kc", "s02": "kother", "s03": "kmine"}
    assert run_deck._review_layouts(SimpleNamespace(review=f), d) == {"s03": "statement_quote"}, "renumbered: the slide that holds the key"
    d["slides"]["s03"]["layout"] = {"id": "big_statement"}
    run_deck._record_layout_picks(d, {"s03": "statement_quote"})
    assert d["meta"]["layout_picks"]["s03"]["status"] == "refused" and "do not fit" in d["meta"]["layout_picks"]["s03"]["why"]
