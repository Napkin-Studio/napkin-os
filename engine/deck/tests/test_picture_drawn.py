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
import json

import pytest

from deck import imagegen, images, layouts, picture_controls as pc, run_deck, spec
from deck.tests.test_images_gen import fake_subjects, go, hermetic, stages, wire   # noqa: F401  (fixtures)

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
                               "width": 768, "height": 1376, "rights": "generated",
                               "guard": {"checked": True, "by": "claude:test", "flagged": False}}}}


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


# ------------------------------------------------------------------------------------------------ the image step asks before it pays

def _empty(d, sid="s09"):
    d["slides"][sid]["slots"]["picture"] = {"kind": "image", "image": {"kind": "photo", "status": "empty", "aspect": "9:16", "basis": "creative"}}
    return d


def _two():
    """Two execution slides with empty picture slots: one with room for a picture (its line on why can go to the notes), one whose copy
    fills it whatever moves."""
    roomy, full = _empty(_deck()), _empty(_deck(lines=COPY + [f"Line {w} of a long legal block that the copy must carry in full, word for word, "
                                                                 "on every post." for w in ("two", "three", "four", "five", "six", "seven", "eight")]))
    roomy["slides"]["s10"] = full["slides"]["s09"]
    roomy["order"].append("s10")
    return roomy


def test_the_image_step_holds_back_a_slot_its_slide_cannot_show():
    d = _two()
    held = imagegen.hold_no_room(d, [], "all", lambda x: layouts.plan(x, prefs={"density": "lean"})[0])
    assert [(h["slide"], h["slot"]) for h in held] == [("s10", "picture")], held
    im = d["slides"]["s10"]["slots"]["picture"]["image"]
    assert im["status"] == "empty" and pc.no_room(im) and im["reason"].startswith(pc.NO_ROOM)
    assert not pc.no_room(d["slides"]["s09"]["slots"]["picture"]["image"])
    assert [c["sid"] for c in imagegen.candidate_slots(d)] == ["s09"]   # the card, stage g and the gap fill never see s10


def test_the_line_says_a_slot_had_no_room_and_never_counts_it_short():
    d = _two()
    imagegen.hold_no_room(d, [], "all", lambda x: layouts.plan(x, prefs={"density": "lean"})[0])
    chk = pc.check(d, "creative_cover")
    assert chk["no_room"] == ["s10.picture"] and "s10.picture" not in chk["short"] and chk["short"] == ["s09.picture"]
    line = pc.line(chk, 0.37, 2.0, True)
    assert "1 left without one: no room beside the words, so none was made" in line, line


def test_a_made_picture_its_slide_cannot_show_is_named_not_drawn():
    long = COPY + [f"Line {w} of a long legal block that the copy must carry in full, word for word, on every post." for w in
                   ("two", "three", "four", "five", "six", "seven", "eight")]
    planned, _, _ = layouts.plan(_deck(lines=long), prefs={"density": "lean"})
    got = layouts.undrawn(planned)
    assert list(got) == ["s09.picture"] and got["s09.picture"].startswith("The picture is not drawn") and "even with points in the notes" in got["s09.picture"]
    drawn, _, _ = layouts.plan(_deck(), prefs={"density": "lean"})
    assert layouts.undrawn(drawn) == {}


def test_the_gap_fill_pays_for_no_picture_the_plan_says_its_slide_cannot_show(monkeypatch, stages, tmp_path):
    """End to end on the demo with the FakeRunway: the build's own plan, told one slide has no room, makes no picture for it, and the
    deck, the line and pictures.json say why."""
    rec = []
    fake = wire(monkeypatch, subjects=fake_subjects(rec))
    real, picked = run_deck._room_plan, {}

    def room_plan(*a, **k):
        fn = real(*a, **k)

        def plan(d):
            out = fn(d)
            sid = next(s for s in out["order"] if ((out["slides"][s].get("slots") or {}).get("picture") or {}).get("image", {}).get("status") == "planned")
            picked["sid"] = sid
            out["slides"][sid]["layout"]["id"] = "flow"   # as when the words leave no room beside the picture
            return out
        return plan
    monkeypatch.setattr(run_deck, "_room_plan", room_plan)
    out = tmp_path / "o"
    d, _ = go(stages, out, "--images", "auto")
    sid = picked["sid"]
    key = images.anchor_key(images.anchors(d)[sid], "picture")
    asked = {s["key"] for s in rec[0]["slots"]}
    assert key not in asked and asked and len(fake.posts) == len(asked), "no stage g card and no picture for the held slot"
    im = d["slides"][sid]["slots"]["picture"]["image"]
    assert im["status"] == "empty" and im["reason"].startswith(pc.NO_ROOM)
    rep = json.loads((out / "report.json").read_text())["pictures"]
    assert "no room beside the words, so none was made" in rep["line"] and f"{sid}.picture" not in rep["short"]
    assert any(h["slide"] == sid and h["message"].startswith(pc.NO_ROOM) for h in rep["held"])
    view = json.loads((out / pc.VIEW).read_text())
    assert view["slots"][f"{sid}.picture"]["message"].startswith(pc.NO_ROOM)


def test_the_room_check_sees_the_slide_as_the_plan_will_after_a_clean_export():
    """The recorded Tessaly build was a clean export: its 'Role:' line goes to the notes before the plan, which is what leaves room for the
    picture. The room check asked the plan before that and held a picture the slide could show."""
    import argparse
    from deck import profiles
    d = _empty(_deck())
    d["slides"]["s09"]["blocks"].insert(0, {"kind": "text", "text": "Role: Reach occasional sleepers on age-gated feeds in the late, quiet hours, "
                                                                    "hand them the one sentence to say, and point them to the counter."})
    a = argparse.Namespace(density="lean", layout=[], text_mode=None, no_notes=False, format="pitch", clean_export=True)
    prof = profiles.load("agency_pitch")
    held = imagegen.hold_no_room(copy.deepcopy(d), [], "all", run_deck._room_plan(a, d, None, "16:9", prof, None))
    assert held == [], held
    a.clean_export = False   # without the export the Role line stays on the slide and there is no room: held, said
    assert [h["slide"] for h in imagegen.hold_no_room(copy.deepcopy(d), [], "all", run_deck._room_plan(a, d, None, "16:9", prof, None))] == ["s09"]
