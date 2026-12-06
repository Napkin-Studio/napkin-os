"""Package 49 (owner, 2026-12-06: 'it has only one picture?'): a picture the deck paid for is drawn, or it is never paid for.

A real run made a draft for an execution slide (channel copy beside a picture column) and drew none of it: the layout plan's fit ladder
gave the picture column up for the rule's pick without a picture before it tried the notes rung, because only a Production or Brand Clan
picture was kept. Now a made picture (and one the image step is about to pay for) is kept the same way; when no picture layout holds the
words even with points in the notes, the slide is set without it and the plan says so plainly, and the image step asks the plan before it
pays, so no picture is made for a slide that cannot show it.

Offline: no model, no network, no spend (the image step runs on the FakeRunway of test_images_gen). Invented client (Harrowby Rest).
Run from engine/: ``PYTHONPATH=. python3 -m pytest deck/tests/test_picture_drawn.py``."""
from __future__ import annotations

import copy

import pytest

from deck import layouts, spec

COPY = ["After a long shift, or another short night, here's what to say tomorrow:",
        "\"I've had a few rough nights.",
        "Harrowby Rest. Available from pharmacies only.",
        "Harrowby Rest can cause drowsiness the following day.",
        "Always read the label. Harrowby Rest is for the short-term relief of occasional sleeplessness. If symptoms persist, talk to your pharmacist."]
WHY = ("Instead it gives people the exact words to open the pharmacy conversation and leaves the advice to the counter. The next-day "
       "drowsiness warning and the mandatory line sit in the same plain type as the headline, so every ad ends at the counter.")
ASSET = "img_83e36281884a"


@pytest.fixture(autouse=True)
def look(monkeypatch):
    monkeypatch.setattr(spec, "LOOK_V2", True)
    monkeypatch.setattr(spec, "LOOK_V3", True)
    monkeypatch.setattr(spec, "FINISH", True)
    layouts.load(force=True)
    yield
    monkeypatch.undo()
    layouts.load(force=True)


def _picture(kind="generated", status="made"):
    im = {"kind": "photo", "status": status, "aspect": "9:16", "basis": "creative", "from": {"kind": kind, "key": "j_2914abe0112e6187"}}
    if status != "planned":
        im["asset"] = ASSET
    return {"kind": "image", "image": im}


def _deck(lines=COPY, picture=None):
    """The run's execution slide as the layout plan gets it (the clean export took its 'Role:' line to the notes): channel copy, the
    line on why, and a picture slot."""
    s = {"type": "execution", "section": "The work", "title": "Digital and social (age-gated)", "label": "Execution digital and social",
         "blocks": [{"kind": "copy", "lines": list(lines), "answer": "", "basis": "creative", "answer_aside": "also"},
                    {"kind": "small", "text": WHY, "basis": "creative"}],
         "claims": [{"text": " / ".join(lines), "refs": [], "basis": "creative"}], "visual": {"kind": "layout_hint", "hint": "Vertical feed"},
         "status": "drafted", "requirements": [], "footnotes": [], "notes": "",
         "slots": {"picture": picture or _picture()}}
    return {"meta": {"client": "Harrowby Health", "project": "Harrowby Rest launch", "audience": "review", "format": "pitch",
                     "preferences": {"density": {"level": "lean", "source": "default"}}},
            "order": ["s09"], "slides": {"s09": s},
            "assets": {ASSET: {"sha256": "83e36281884a" + "0" * 52, "file": f"assets/{'83e36281884a' + '0' * 52}.png", "mime": "image/png",
                               "width": 768, "height": 1376, "rights": "generated"}}}


def _draws(planned, sid="s09", slot="picture"):
    lay = layouts.load().get(planned["slides"][sid]["layout"]["id"])
    return bool(lay) and slot in dict(layouts.image_slots(lay))


def test_a_made_picture_is_drawn_when_points_can_go_to_the_notes():
    planned, issues, _ = layouts.plan(_deck(), prefs={"density": "lean"})
    lay = planned["slides"]["s09"]["layout"]
    assert _draws(planned), lay   # the run: 'execution' ("fit ladder: picture_column too full"), the paid draft drawn nowhere
    assert lay["fit"]["moved"], lay   # the line on why went to the notes to make the room
    assert not [x for x in issues if x["check"] == "image_missing"]


def test_a_picture_the_image_step_is_about_to_pay_for_is_kept_the_same_way():
    planned, _, _ = layouts.plan(_deck(picture=_picture(status="planned")), prefs={"density": "lean"})
    assert _draws(planned), planned["slides"]["s09"]["layout"]


def test_a_made_picture_with_no_room_is_set_without_it_and_said_plainly():
    long = COPY + [f"Line {w} of a long legal block that the copy must carry in full, word for word, on every post." for w in
                   ("two", "three", "four", "five", "six", "seven", "eight")]
    planned, issues, _ = layouts.plan(_deck(lines=long), prefs={"density": "lean"})
    lay = planned["slides"]["s09"]["layout"]
    assert not _draws(planned), lay
    said = [x for x in issues if x["check"] == "image_missing" and x["slide"] == "s09"]
    assert said and "not drawn" in said[0]["message"] and lay["id"] in said[0]["message"], issues
    assert "even with points in the notes" in lay["why"]


def test_a_supplied_picture_keeps_todays_ladder():
    """Only a paid picture changed: an empty slot plans as before (the rule's pick without a picture when the column is too full)."""
    d = _deck()
    d["slides"]["s09"]["slots"]["picture"] = {"kind": "image", "image": {"kind": "photo", "status": "empty", "aspect": "9:16", "basis": "creative"}}
    planned, _, _ = layouts.plan(copy.deepcopy(d), prefs={"density": "lean"})
    assert not _draws(planned)

