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


def _lean(slides: dict) -> dict:
    d = _deck(slides, density="lean")
    d["meta"]["format"] = "pitch"
    return d


def test_any_lean_headline_over_its_cap_loses_its_last_clause_to_the_notes_and_its_verdict_follows():
    """UAT 2026-12-10 (creative s03 19/16, s11 8/6): a headline with no caveat loses the clause after its last comma that leaves it
    within the cap; an execution's channel loses its place; the full headline is in the notes, the judge's verdict moves with it."""
    title = "Lumen's task is to make one household's small cut feel worth making, not to ask the region for less."
    d = _lean({"s01": _slide("real_question", title, blocks=[{"kind": "statement", "text": "Our read, in a line."}]),
               "s02": _slide("execution", "In-home point-of-use prompt at the sink and basin", blocks=[{"kind": "text", "text": "A marker by the tap."}])})
    d["fit"] = {"verdicts": [{"title": title, "verdict": "partly", "reason": "r"}]}
    lean_cap.fit(d, json.loads(json.dumps(d)))
    s1, s2 = d["slides"]["s01"], d["slides"]["s02"]
    assert s1["title"] == "Lumen's task is to make one household's small cut feel worth making"
    assert s2["title"] == "In-home point-of-use prompt"
    assert f"{lean_cap.TITLE_LABEL} {title}" in s1["notes"] and "at the sink and basin" in s2["notes"]
    assert d["fit"]["verdicts"][0]["title"] == s1["title"], "the 'partly' verdict still reads its headline (never a stale warning)"
    assert not [f for f in validate.run(d, _inp()) if f["check"] == "title_words"]
    assert lean_cap.title_cut("Sales rose, up 12% in a year", 2) is None, "a figure stays in the headline"
    assert lean_cap.title_cut("What you do at your own tap is where the saving happens.", 9) is None, "no clean break: the headline stays"


def test_a_headline_in_the_persons_own_words_is_never_shortened():
    """G1 UAT (2026-12-11): the person's beat and proposition at gate 1 lost their second half to the lean headline cut. A title in
    meta.storyline.yours, or one the person typed on the slide, stays whole; the agents' headline beside it is still cut."""
    mine = "Every home can save in summer, starting with the garden hose and the long shower."
    agents = "Lumen's task is to make one household's small cut feel worth making, not to ask the region for less."
    d = _lean({"s01": _slide("proposition", mine, blocks=[{"kind": "statement", "text": "Our read."}]),
               "s02": _slide("real_question", agents, blocks=[{"kind": "statement", "text": "Our read, in a line."}]),
               "s03": {**_slide("insight", agents + " Typed.", blocks=[{"kind": "statement", "text": "x"}]), "title_person": True}})
    d["meta"]["storyline"] = {"by": "the person at gate 1", "yours": [mine], "beats": [mine]}
    lean_cap.fit(d, json.loads(json.dumps(d)))
    assert d["slides"]["s01"]["title"] == mine and d["slides"]["s03"]["title"] == agents + " Typed."
    assert d["slides"]["s02"]["title"] != agents


def test_a_headline_tail_that_carries_a_chain_phrase_stays_on_the_slide_under_it():
    """agency s07 18/10: the idea's headline joined the idea and the proof phrase; the proof phrase is said under the headline."""
    title = "Lumen signs its own name to every ask, as the water supplier openly asking households to use less."
    d = _lean({"s01": _slide("idea", title, blocks=[{"kind": "text", "text": "A water company is expected to want more use."}])})
    d["meta"]["chain"] = {"idea_phrase": "Lumen signs its own name to every ask", "proof_phrase": "water supplier openly asking households to use less"}
    lean_cap.fit(d, json.loads(json.dumps(d)))
    s = d["slides"]["s01"]
    assert s["title"] == "Lumen signs its own name to every ask"
    assert s["blocks"][0]["text"] == "As the water supplier openly asking households to use less."
    assert f"{lean_cap.TITLE_LABEL} {title}" in s["notes"]
    assert not [f for f in validate.run(d, _inp()) if f["check"] == "title_words" or (f["check"] == "chain_links" and "is not on" in f["message"])]


def test_cited_points_keep_their_claim_and_source_and_lose_their_reasoning_to_the_notes():
    """creative s05 72/35, all of it cited: each reason keeps its claim and refs on the slide; ', so ...' goes to the notes."""
    rtbs = [{"text": "The target is set per household, so each home's change is the unit that counts.", "refs": ["brief:a"]},
            {"text": "The routes are shown as work in progress, so the claim can be tested before it is made.", "refs": ["brief:b"]},
            {"text": "Use fell 12% in a pilot, so it can work: 12% of homes.", "refs": ["brief:c"]}]
    fromto = {"kind": "fromto", "from": _s(16), "to": _s(17, 2), "refs": ["brief:a"]}
    d = _lean({"s01": _slide("proposition", "One line", blocks=[fromto, {"kind": "bullets", "items": json.loads(json.dumps(rtbs))}])})
    before = validate.words(d["slides"]["s01"])
    got = lean_cap.fit(d, json.loads(json.dumps(d)))
    items = d["slides"]["s01"]["blocks"][1]["items"]
    assert [i["text"] for i in items[:2]] == ["The target is set per household.", "The routes are shown as work in progress."]
    assert [i["refs"] for i in items] == [r["refs"] for r in rtbs], "every point keeps its source mark"
    assert items[2]["text"] == rtbs[2]["text"], "reasoning that holds a figure stays with its point"
    assert d["slides"]["s01"]["blocks"][0] == fromto
    notes = d["slides"]["s01"]["notes"]
    assert "- so each home's change is the unit that counts." in notes and "- so the claim can be tested before it is made." in notes
    assert [g["words"] for g in got] == [9, 10] and validate.words(d["slides"]["s01"]) < before


def test_a_plain_list_down_to_one_row_becomes_an_aside_and_a_kept_one_is_shortened_next_pass():
    """creative s09 62/30: the route's 'why it fits' row, the one the plan keeps, is said in the notes when the slide keeps its thought;
    when the plan holds it (its hole gate) the row keeps its first sentence."""
    kv = {"kind": "kv", "items": [["Why it fits", _s(12) + " " + _s(10, 5)]], "basis": "creative"}
    d = _lean({"s01": _slide("territory", "Territory: one", blocks=[{"kind": "statement", "text": _s(18), "basis": "creative"}, kv,
                                                                    {"kind": "sketch", "text": _s(16, 3), "basis": "creative"}])})
    got = lean_cap.fit(d, json.loads(json.dumps(d)))
    b = d["slides"]["s01"]["blocks"][1]
    assert got and b["aside"] == "why" and b["fit_aside"] is True and b["items"] == kv["items"], "no word changed: the plan moves it whole"
    planned = json.loads(json.dumps(d))   # the plan's hole gate kept it on the slide: the next pass makes it a list again ...
    assert lean_cap.fit(d, planned) and "aside" not in d["slides"]["s01"]["blocks"][1] and d["slides"]["s01"]["blocks"][1]["fit_aside"] == "kept"
    lean_cap.fit(d, json.loads(json.dumps(d)))   # ... and the pass after keeps its first sentence
    assert d["slides"]["s01"]["blocks"][1]["items"] == [["Why it fits", _s(12)]]
    assert f"- {_s(10, 5)}" in d["slides"]["s01"]["notes"]


def test_an_aside_kept_on_the_slide_keeps_its_first_sentence_and_its_rest_goes_to_the_notes():
    """UAT G6 112: the tender's real question (56 words against 40) and idea (103 against 60) kept their cited background and their
    reasoning on the slide (the plan's hole gate) and the notes held none of the excess. An aside the plan kept keeps its first sentence;
    the rest, figures and all, is said in the notes word for word; its refs stay with what is kept. Evidence asides are never cut."""
    rest = "Responses are scored on team 30% and strategy 40%. " + _s(20, 5)
    bg = {"kind": "kv", "items": [["Background", _s(12) + " " + rest]], "refs": ["brief:background"], "aside": "background"}
    why = {"kind": "text", "text": _s(10, 2) + " " + _s(40, 3), "aside": "why"}
    d = _deck({"s01": _slide(blocks=[{"kind": "statement", "text": _w(20)}, bg, why])})
    assert validate.words(d["slides"]["s01"]) > spec.SLIDE_TYPES["idea"]["words"]
    moved = lean_cap.fit(d, json.loads(json.dumps(d)))
    s = d["slides"]["s01"]
    assert moved and validate.words(s) <= spec.SLIDE_TYPES["idea"]["words"]
    assert s["blocks"][2]["text"] == _s(10, 2) and f"- {_s(40, 3)}" in s["notes"]
    assert s["blocks"][1]["refs"] == ["brief:background"] and s["blocks"][1]["items"][0][1].startswith(_s(12))
    ev = {"kind": "text", "text": " ".join([_s(30), _s(30, 4), _s(30, 8)]), "aside": "evidence", "refs": ["F1"]}
    d = _deck({"s01": _slide(blocks=[ev])})
    assert lean_cap.fit(d, json.loads(json.dumps(d))) == [], "the evidence keeps its words"
