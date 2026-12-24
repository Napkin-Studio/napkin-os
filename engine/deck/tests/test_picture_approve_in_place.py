"""Package 53 (owner, 2026-12-06): a person approves each picture in place, on the slide where it is used, never from a separate tray.

Review writes the person's yes for ONE picture as ``review.images.<slide>.<slot> = {asset, decision: approve, by, at}`` (the decision path
images.stamp_review already reads). These tests check the engine's half: that one approved picture is drawn in a client render and the
pictures next to it that nobody approved are not; that the report counts them for Review (approved of shown, held back from a client
file); that a yes this build could not take is said with its reason; and that the server hands the yes and the deck's approver to every
build, pictures made here or not.

Offline: the Lumen Water demo stages (conftest), no model, no LibreOffice, no network, no spend.
Run from engine/: ``PYTHONPATH=. python3 -m pytest deck/tests/test_picture_approve_in_place.py``."""
from __future__ import annotations

import copy
import json
from pathlib import Path

import pytest
from pptx import Presentation

from deck import images, server as srv, spec

APPROVER = "human:demo-approver"


@pytest.fixture
def old_look(monkeypatch):
    """Pin every deck feature switch OFF for the test: it reads the territory frames slide (slots frame_1..4), which the production look holds
    in the reserve (one routes slide is presented), so it asserts the pre-19 Nov look (the same as the suite's default flags-off run)."""
    from deck import less_text
    for flag in ("LOOK_V3", "RECIPES", "GRAPHICS", "FINISH", "BRIEF_GAPS", "PITCH_READY", "SHOW_WORK", "PICTURE_PLAN", "RESERVE", "MOCKUPS", "AUTOPICK"):
        monkeypatch.setattr(spec, flag, False)
    monkeypatch.setattr(less_text, "ON", False)


def _jdeck(run: Path) -> dict:
    return json.loads((run / "deck.json").read_text())


def _report(run: Path) -> dict:
    return json.loads((run / "report.json").read_text())


def _pics(prs, n):
    return [sh for sh in prs.slides[n - 1].shapes if sh.shape_type == 13 and sh.name == "Picture"]


def _yes(review_deck: dict, sid: str, slot: str, by: str = APPROVER) -> dict:
    asset = review_deck["slides"][sid]["slots"][slot]["image"]["asset"]
    return {"images": {sid: {slot: {"asset": asset, "decision": "approve", "by": by, "at": "2026-12-06T10:00:00Z"}}}}


@pytest.mark.usefixtures("old_look")
def test_one_picture_approved_in_place_is_drawn_in_the_client_render_and_its_neighbours_are_not(demo_stages, build_demo, tmp_path):
    rev = build_demo(demo_stages, tmp_path / "r", "--pictures", "creative_cover")
    d = _jdeck(rev)
    n = d["order"].index("s08") + 1
    assert len(_pics(Presentation(str(rev / "deck.pptx")), n)) == 4, "the review render draws every draft on the territory slide"
    rj = tmp_path / "review.json"
    rj.write_text(json.dumps(_yes(d, "s08", "frame_1")))
    cli = build_demo(demo_stages, tmp_path / "c", "--pictures", "creative_cover", "--audience", "client", "--review", str(rj), "--approver", APPROVER)
    c = _jdeck(cli)
    slots = c["slides"]["s08"]["slots"]
    assert slots["frame_1"]["image"]["status"] == "approved"
    assert slots["frame_1"]["image"]["approval"]["by"] == APPROVER and slots["frame_1"]["image"]["approval"]["at"] == "2026-12-06T10:00:00Z"
    assert all(slots[k]["image"]["status"] != "approved" for k in ("frame_2", "frame_3", "frame_4"))
    drawn = images.drawn(c, "client")
    assert ("s08", "frame_1") in drawn and not any((sid, k) in drawn for sid, k in (("s08", "frame_2"), ("s08", "frame_3"), ("s08", "frame_4")))
    ps = _pics(Presentation(str(cli / "deck.pptx")), n)
    assert len(ps) == 1, "the client file draws the one approved picture, not its three unapproved neighbours"
    html = (cli / "deck.html").read_text()
    assert html.count('data-slot="frame_1"') == 1 and 'data-slot="frame_2"' not in html
    # the report counts them for Review: approved of shown, and what a client file leaves out
    ap = _report(cli)["pictures"]["approval"]
    shown = len([k for k in images.drawn(c, "review") if k[0] in images.presented(c) and not images.is_panel(images.drawn(c, "review")[k])])
    assert ap == {"approved": 1, "of": shown, "held": shown - 1, "not_taken": {}}
    assert shown > 1


def test_without_the_yes_the_client_render_draws_no_picture_and_the_report_holds_them_all_back(demo_stages, build_demo, tmp_path):
    cli = build_demo(demo_stages, tmp_path / "c", "--pictures", "creative_cover", "--audience", "client")
    c = _jdeck(cli)
    assert images.drawn(c, "client") == {}
    ap = _report(cli)["pictures"]["approval"]
    assert ap["approved"] == 0 and ap["held"] == ap["of"] > 0 and ap["not_taken"] == {}


@pytest.mark.usefixtures("old_look")
def test_a_yes_the_build_cannot_take_is_said_with_its_reason_and_never_drawn(demo_stages, build_demo, tmp_path):
    rev = build_demo(demo_stages, tmp_path / "r", "--pictures", "creative_cover")
    d = _jdeck(rev)
    rj = tmp_path / "review.json"
    rj.write_text(json.dumps(_yes(d, "s08", "frame_1", by="human:someone-else")))
    cli = build_demo(demo_stages, tmp_path / "c", "--pictures", "creative_cover", "--audience", "client", "--review", str(rj), "--approver", APPROVER)
    assert ("s08", "frame_1") not in images.drawn(_jdeck(cli), "client")
    ap = _report(cli)["pictures"]["approval"]
    assert ap["approved"] == 0 and ap["not_taken"] == {"s08.frame_1": "pictures on this deck are approved by demo-approver"}
    # no approver named for the deck: nothing is stamped, and the reason says so
    got = images.approval_counts(copy.deepcopy(d), _yes(d, "s08", "frame_1"), None)
    assert got["not_taken"] == {"s08.frame_1": "this deck names no picture approver, so no approval is taken"}
    # a yes for another picture than the slot holds now is not a yes for this one: nothing to say about it
    other = _yes(d, "s08", "frame_1")
    other["images"]["s08"]["frame_1"]["asset"] = "img_ffffffffffff"
    assert images.approval_counts(copy.deepcopy(d), other, APPROVER)["not_taken"] == {}


@pytest.mark.usefixtures("old_look")
def test_a_designed_panel_needs_no_yes_and_is_not_counted(demo_stages, build_demo, tmp_path):
    d = _jdeck(build_demo(demo_stages, tmp_path / "r", "--pictures", "creative_cover"))
    before = images.approval_counts(d)
    panel = copy.deepcopy(d)
    panel["slides"]["s08"]["slots"]["frame_1"]["image"]["from"] = {"kind": "panel"}
    after = images.approval_counts(panel)
    assert after["of"] == before["of"] - 1 and after["held"] == before["held"] - 1


def test_the_server_hands_the_yes_and_the_approver_to_the_build_with_picture_making_off(tmp_path, monkeypatch):
    """Before package 53 the approvals and the approver reached the build only when pictures could be made on this engine (a Runway key),
    so a Production or Brand Clan picture approved on Review was never stamped and never reached the client file."""
    from deck.tests.test_server import FERN, INPUTS
    cfg = srv.Settings({"NAPKIN_DECK_DATA": str(tmp_path / "runs"), "NAPKIN_DECK_REPLAY": str(FERN / "stages"), "NAPKIN_DECK_PORT": "0"})
    s = srv.Server(cfg)
    d = srv.Doc(tmp_path / "doc", "doc")
    d.folder = tmp_path / "doc" / "k"
    seen = []
    monkeypatch.setattr(srv.run_deck, "main", lambda argv: seen.append(list(argv)) or {})
    yes = {"s04": {"picture": {"asset": "img_0123456789ab", "decision": "approve", "by": "human:ann", "at": "2026-12-06T10:00:00Z"}}}
    req = srv.validate_request({"doc": "doc", "inputs": INPUTS, "mode": "replay", "render": True, "review": {"images": yes}, "approver": "human:ann"}, cfg)
    s.call_engine(d, req, None)
    argv = seen[0]
    assert argv[argv.index("--images") + 1] == "off", "this engine makes no pictures"
    assert json.loads(Path(argv[argv.index("--review") + 1]).read_text()) == {"images": yes}
    assert argv[argv.index("--approver") + 1] == "human:ann" and argv.count("--approver") == 1
    s.call_engine(d, req, "b")
    assert "--approver" not in seen[1], "only the last segment stamps pictures"
