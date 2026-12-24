"""Package 33 (owner decision 10): the lean word limit is a hard rule on presented slides. Invented slides only, no model, no network.

A presented slide of a lean deck over its type's caps is a validation error and a major issue (the repair loop acts on it); stage e is
given the lean cap as the slide's budget; what is still over is cut in code, whole bullets from the end, never a number, a cited point or a
mandated message's line; a slide that still cannot meet its caps is one 'too long' line on meta.needs_you, not a failed build. Slides past
the presented cut and the reserve are never held to the caps.
"""
from __future__ import annotations

import json

from deck import issues, lean_cap, repair, run_deck, spec, stages, validate
from deck.inputs import Inputs

WORDS = "alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar papa quebec romeo sierra tango".split()


def _w(n: int, start: int = 0) -> str:
    return " ".join(WORDS[(start + i) % len(WORDS)] for i in range(n))


def _inp():
    return Inputs(brief={}, how_to_win={}, open_questions=[], facts={}, findings={})


def _slide(type_="idea", title="One idea that carries the whole campaign", blocks=None):
    return {"type": type_, "section": "Test", "title": title, "blocks": blocks or [], "claims": [], "visual": {}, "status": "drafted",
            "requirements": [], "notes": ""}


def _deck(slides: dict, order=None, density="lean", **meta):
    return {"meta": {"format": "pitch", "preferences": {"density": {"level": density}}, **meta}, "requirements": {},
            "order": order or list(slides), "slides": slides}


def _lean(findings):
    return [f for f in findings if f["check"] in validate.LEAN_CHECKS]


# ---------------------------------------------------------------------------------------------------- a hard rule on presented slides
def test_a_presented_slide_over_its_lean_caps_is_an_error_and_a_major_issue():
    d = _deck({"s01": _slide(blocks=[{"kind": "text", "text": _w(54)}])})
    found = _lean(validate.run(d, _inp()))
    assert {f["check"] for f in found} == {"lean_words", "paragraph"}
    assert all(f["level"] == "error" for f in found), "never left as a warning on a presented slide"
    for f in found:
        sev = issues.severity(f["check"], f["level"], repair.load_policy())
        assert sev == "major" and sev in repair.load_policy()["repair_on"], "the repair loop acts on it"
        assert sev not in repair.load_policy()["client_export_blocks_on"], "a long slide never holds a client file back"
    assert issues.severity("lean_words", "warn") == "minor"


def test_backup_and_reserve_slides_are_never_held_to_the_lean_caps():
    long = [{"kind": "text", "text": _w(60)}]
    slides = {"s01": _slide(blocks=[{"kind": "text", "text": _w(8)}]), "s02": _slide("appendix", "Appendix"),
              "s03": _slide("insight", "A backup insight the room never sees on screen", blocks=long)}
    d = _deck(slides)
    d["reserve"] = [{"id": "r1", "slide": _slide("proposition", "A held proposition waits in the reserve here", blocks=long)}]
    errors = [f for f in _lean(validate.run(d, _inp())) if f["level"] == "error"]
    assert not errors, errors
    d["order"] = ["s01", "s03", "s02"]   # the same slide, presented: now it is held to them
    assert {f["slide"] for f in _lean(validate.run(d, _inp())) if f["level"] == "error"} == {"s03"}


def test_paragraph_reads_one_run_of_prose_not_a_heading_over_short_points():
    heading = {"kind": "bullets", "title": "Why they will believe it", "items": [{"text": _w(9)}]}   # 14 words in the block, no run over 12
    dense = {"kind": "text", "text": _w(13)}
    d = _deck({"s01": _slide("proposition", "Water is something people look after", blocks=[heading])})
    assert not [f for f in validate.run(d, _inp()) if f["check"] == "paragraph"]
    d["slides"]["s01"]["blocks"].append(dense)
    para = [f for f in validate.run(d, _inp()) if f["check"] == "paragraph"]
    assert len(para) == 1 and para[0]["level"] == "error" and "13 words in one run" in para[0]["message"]


# ---------------------------------------------------------------------------------------------------- stage e is held to the lean cap
def test_stage_e_is_given_the_lean_body_cap_as_the_slides_budget(monkeypatch):
    seen = []
    monkeypatch.setattr(stages, "_call", lambda stage, user, system: (seen.append(user) or {"edits": []}, {"model": "stub"}))
    d = _deck({"s01": _slide(blocks=[{"kind": "text", "text": _w(54)}])})   # 54 words: under the idea's budget of 60, over its lean 20
    obj, _ = stages.copy(d, _inp())
    assert not seen and obj["produced_by"] == "no slide over budget"
    stages.copy(d, _inp(), lean=True)
    sent = json.loads(seen[0].split("<slides>\n", 1)[1].split("\n</slides>", 1)[0])
    assert sent[0]["budget"] == spec.lean_budget("idea")["body"] == 20 and sent[0]["words"] == 54


# ---------------------------------------------------------------------------------------------------- the cut in code
def _bullets_deck():
    items = [{"text": _w(6)},
             {"text": "Sales rose 12 percent over the season", "refs": ["brief:objectives"]},
             {"text": "Known for our windows and our wrapping, all just inside"},
             {"text": _w(7, 3)},
             {"text": "Footfall grew 8 percent in a year"},
             {"text": _w(8, 5)},
             {"text": _w(9, 7)}]
    sl = _slide("territory", "A territory that shows the season", blocks=[{"kind": "bullets", "items": items}])
    d = _deck({"s01": sl}, messages=None)
    d["messages"] = [{"req": "R1", "line": "Known for our windows and our wrapping, all just inside."}]
    d["requirements"] = {"R1": {"id": "R1", "kind": "message", "text": "Say what the store is known for"}}
    return d


def test_the_cut_takes_whole_bullets_from_the_end_and_never_a_number_a_cited_point_or_a_message():
    base = _bullets_deck()
    planned = json.loads(json.dumps(base))
    before = validate.words(planned["slides"]["s01"])
    cuts = lean_cap.trim(base, planned)
    kept = [it["text"] for it in base["slides"]["s01"]["blocks"][0]["items"]]
    assert cuts and [c["item"] for c in cuts] == sorted(c["item"] for c in cuts)
    assert "Sales rose 12 percent over the season" in kept, "a cited number is never cut"
    assert "Footfall grew 8 percent in a year" in kept, "a number is never cut"
    assert "Known for our windows and our wrapping, all just inside" in kept, "a mandated message's line is never cut"
    assert _w(9, 7) not in kept and _w(8, 5) not in kept, "the plain bullets at the end go first"
    after = validate.words(base["slides"]["s01"])
    assert after <= spec.lean_budget("territory")["body"] < before
    notes = base["slides"]["s01"]["notes"]
    assert notes.startswith(lean_cap.CUT_LABEL) and all(f"- {c['text']}" in notes for c in cuts), "every cut bullet, word for word, in the notes"
    assert not [f for f in validate.run(base, _inp()) if f["check"] == "message_carried" and f["level"] == "error"]


def test_the_cut_keeps_a_list_and_leaves_preserve_pinned_and_detailed_decks_alone():
    one = _deck({"s01": _slide("territory", "A territory with one long point", blocks=[{"kind": "bullets", "items": [{"text": _w(40)}]}])})
    assert lean_cap.trim(one, json.loads(json.dumps(one))) == [], "a list never empties"
    for tweak in ("preserve", "pinned", "detailed"):
        d = _bullets_deck()
        if tweak == "pinned":
            d["slides"]["s01"]["pinned"] = True
        if tweak == "detailed":
            d["meta"]["preferences"]["density"]["level"] = "detailed"
        assert lean_cap.trim(d, json.loads(json.dumps(d)), text_mode="preserve" if tweak == "preserve" else None) == [], tweak


# ---------------------------------------------------------------------------------------------------- still over: an open point
def test_a_slide_still_over_its_caps_is_one_too_long_line_on_needs_you_and_the_next_sync_replaces_it():
    d = _deck({"s01": _slide(blocks=[{"kind": "text", "text": _w(8)}]),
               "s02": _slide(title="One idea in more words than a headline should ever carry here", blocks=[{"kind": "text", "text": _w(54)}])})
    f = validate.run(d, _inp())
    assert lean_cap.sync_needs(d, f)
    lines = [x for x in d["meta"]["needs_you"] if x.get("check") == lean_cap.NEEDS_CHECK]
    assert len(lines) == 1 and lines[0]["slide"] == "s02" and lines[0]["kind"] == "check"
    assert lines[0]["text"].startswith("Slide 2 is too long: 54 words on screen, where an idea slide holds 20")
    assert "12-word headline, where the limit is 10" in lines[0]["text"]
    run_deck._errors_to_needs(d, f)
    assert not [x for x in d["meta"]["needs_you"] if x.get("check") in validate.LEAN_CHECKS], "said once a slide, not once a finding"
    d["slides"]["s02"]["blocks"][0]["text"] = _w(10)
    d["slides"]["s02"]["title"] = "One sharper idea"
    assert lean_cap.sync_needs(d, validate.run(d, _inp()))
    assert not [x for x in d["meta"]["needs_you"] if x.get("check") == lean_cap.NEEDS_CHECK], "a slide that now fits is no longer listed"
