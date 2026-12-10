"""UAT 2026-12-10 items 6 and 9: slides over their word budget were shipped as is (tender idea 94 words against 60, measurement 201
against 110, an execution headline of 12 words against 6). Invented slides only, no model, no network.

The repair loop's notes rung needs text mode condense, which a build from the app does not set, so it never acted; ``lean_cap.fit`` now
moves the excess to the speaker notes in code, word for word, and never a cited point, a number or a mandated message's line.
"""
from __future__ import annotations

import json

from deck import assemble, lean_cap, spec, validate
from deck.inputs import Inputs

WORDS = "alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar papa quebec romeo sierra tango".split()


def _w(n: int, start: int = 0) -> str:
    return " ".join(WORDS[(start + i) % len(WORDS)] for i in range(n))


def _s(n: int, start: int = 0) -> str:
    return _w(n, start).capitalize() + "."


def _slide(type_="idea", title="One idea for the county", blocks=None):
    return {"type": type_, "section": "Test", "title": title, "blocks": blocks or [], "claims": [], "visual": {}, "status": "drafted",
            "requirements": [], "notes": ""}


def _deck(slides: dict, density="detailed"):
    return {"meta": {"format": "full", "preferences": {"density": {"level": density}}}, "requirements": {}, "order": list(slides), "slides": slides}


def _inp():
    return Inputs(brief={}, how_to_win={}, open_questions=[], facts={}, findings={})


def test_a_text_block_over_the_budget_loses_its_last_sentences_to_the_notes_word_for_word():
    text = " ".join([_s(20), _s(15, 3), _s(15, 6), _s(15, 9)])   # 65 words + a 30-word statement: 95 against the idea's 60
    d = _deck({"s01": _slide(blocks=[{"kind": "statement", "text": _w(30)}, {"kind": "text", "text": text}])})
    assert any(f["check"] == "word_budget" and f["level"] == "error" for f in validate.run(d, _inp()))
    moved = lean_cap.fit(d, json.loads(json.dumps(d)))
    s = d["slides"]["s01"]
    assert moved and validate.words(s) <= spec.SLIDE_TYPES["idea"]["words"]
    kept = s["blocks"][1]["text"]
    assert text.startswith(kept) and kept.startswith(_s(20)), "the text keeps its own opening, unchanged"
    tail = text[len(kept):].strip()
    assert s["notes"].startswith(lean_cap.CUT_LABEL) and f"- {tail}" in s["notes"], "every moved word is in the notes, in order"
    assert not [f for f in validate.run(d, _inp()) if f["check"] == "word_budget"]


def test_a_cited_block_a_number_and_a_preserve_deck_keep_their_words():
    cited = {"kind": "text", "text": " ".join([_s(30), _s(30, 4), _s(30, 8)]), "refs": ["F1"]}
    d = _deck({"s01": _slide(blocks=[cited])})
    assert lean_cap.fit(d, json.loads(json.dumps(d))) == [], "a fact keeps its words beside its source mark"
    numbered = {"kind": "text", "text": " ".join([_s(30), _s(30, 4), "Sales rose 12 percent " + _s(30, 8)])}
    d = _deck({"s01": _slide(blocks=[numbered])})
    assert lean_cap.fit(d, json.loads(json.dumps(d))) == [], "a sentence with a figure stays, and so do the ones before it"
    d = _deck({"s01": _slide(blocks=[{"kind": "text", "text": " ".join([_s(40), _s(40, 4)])}])})
    assert lean_cap.fit(d, json.loads(json.dumps(d)), text_mode="preserve") == []


def test_a_table_loses_its_last_rows_and_keeps_its_header_and_first_row():
    rows = [["What", "How"]] + [[_w(10, i), _w(20, i)] for i in range(5)]   # 152 words against the channel table's 110
    d = _deck({"s01": _slide("channel_roles", "Each channel has one job", blocks=[{"kind": "table", "rows": rows}])})
    moved = lean_cap.fit(d, json.loads(json.dumps(d)))
    left = d["slides"]["s01"]["blocks"][0]["rows"]
    assert moved and left == rows[:len(left)] and len(left) >= 2
    assert validate.words(d["slides"]["s01"]) <= 110
    assert all(f"- {' | '.join(r)}" in d["slides"]["s01"]["notes"] for r in rows[len(left):])


def test_a_lean_headline_loses_its_caveat_to_the_notes():
    title = "Online video (proposed; no channel is named in the requirements, to agree)"
    d = _deck({"s01": _slide("execution", title, blocks=[{"kind": "text", "text": "Role: one adult starts it"}])}, density="lean")
    d["meta"]["format"] = "pitch"
    assert any(f["check"] == "title_words" for f in validate.run(d, _inp()))
    lean_cap.fit(d, json.loads(json.dumps(d)))
    assert d["slides"]["s01"]["title"] == "Online video"
    assert f"{lean_cap.TITLE_LABEL} {title}" in d["slides"]["s01"]["notes"]
    assert not [f for f in validate.run(d, _inp()) if f["check"] == "title_words"]
    assert lean_cap.title_tail("Sales up (12% in a year, said by the client)", 2) is None, "a figure stays in the headline"


def test_an_execution_headline_is_its_channel_and_the_caveat_goes_to_the_notes():
    assert assemble.channel_caveat("Online video (proposed; no channel is named in the requirements, to agree)") == (
        "Online video", "proposed; no channel is named in the requirements, to agree")
    assert assemble.channel_caveat("Social: posts") == ("Social: posts", "")
    assert assemble.execution_titles([{"channel": "Out of home (proposed; to agree)"}, {"channel": "Radio"}]) == ["Out of home", "Radio"]


def test_the_measurement_table_keeps_every_measure_and_moves_the_how_column_when_over():
    rows = [["What we measure", "Baseline", "How"]] + [[_w(10, i), "None in the brief: set before launch", _w(30, i)] for i in range(4)]
    kept, note = assemble.measurement_rows(rows)
    assert [r[0] for r in kept] == [r[0] for r in rows] and all(len(r) == 2 for r in kept), "every measure and baseline stays"
    assert note.startswith(assemble.HOW_NOTE) and all(f"- {r[0]}: {r[2]}" in note for r in rows[1:])
    short = [["What we measure", "Baseline", "How"], ["Recycling rate", "Set before launch", "Council figures"]]
    assert assemble.measurement_rows(short) == (short, "")
