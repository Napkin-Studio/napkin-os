"""Package 54 (owner, 2026-12-06): the Deck page's downloads were built with --clean-export but never --audience client, so they carried
every unapproved picture draft labelled Illustrative, while Review said those pictures were 'held back from the client file'.

The review render stays as it is (Review's big slide and Present keep the drafts, so a picture is approved in place). Beside it a review
build now writes the client copy (``--client-copy DIR``): the same finished deck drawn for the client, approved pictures only and designed
panels always. With nothing held back no copy is written (the review files are the client's too), and the server lists the copy as
exports.client_web / client_pptx / client_pdf with report.pictures saying how many pictures it leaves out.

Offline: the Lumen Water demo stages (conftest) and the Fernley replay, no model, no LibreOffice, no network, no spend.
Run from engine/: ``PYTHONPATH=. python3 -m pytest deck/tests/test_client_copy.py``."""
from __future__ import annotations

import copy
import json
from pathlib import Path
from types import SimpleNamespace

from pptx import Presentation

from deck import images, run_deck, server as srv

APPROVER = "human:demo-approver"


def _jdeck(run: Path) -> dict:
    return json.loads((run / "deck.json").read_text())


def _report(run: Path) -> dict:
    return json.loads((run / "report.json").read_text())


def _terr(d: dict) -> str:
    """The first territory slide that holds the four frames (s08 in the old look; the ten-slide target moves it up)."""
    return next(x for x in d["order"] if d["slides"][x]["type"] == "territory" and "frame_4" in (d["slides"][x].get("slots") or {}))


def _pics(prs, n):
    return [sh for sh in prs.slides[n - 1].shapes if sh.shape_type == 13 and sh.name == "Picture"]


def test_a_review_build_with_drafts_writes_a_client_copy_that_leaves_them_out(demo_stages, build_demo, tmp_path):
    cc = tmp_path / "r" / "client"
    rev = build_demo(demo_stages, tmp_path / "r", "--pictures", "creative_cover", "--client-copy", str(cc))
    d = _jdeck(rev)
    n = d["order"].index(_terr(d)) + 1
    assert len(_pics(Presentation(str(rev / "deck.pptx")), n)) == 4, "the review files keep every draft (Review and Present approve in place)"
    assert d["meta"]["audience"] == "review"
    rc = _report(rev)["client_copy"]
    held = run_deck.held_from_client(d)
    assert rc["same"] is False and rc["held"] == len(held) > 0 and set(rc["files"]) >= {"deck.html", "deck.pptx"}
    assert _pics(Presentation(str(cc / "deck.pptx")), n) == [], "the client copy draws no unapproved picture"
    review_html, html = (rev / "deck.html").read_text(), (cc / "deck.html").read_text()
    assert review_html.count('data-slot="frame_') > 0 and 'class="plabel">Illustrative' in review_html
    assert 'data-slot="frame_' not in html and 'class="plabel"' not in html, "no draft picture and no draft label in the client copy"
    assert not (cc / "assets").exists() or not any(p.suffix in (".png", ".jpg", ".jpeg", ".webp") and p.parent.name != "derived" for p in (cc / "assets").rglob("*")), \
        "a client copy holds no original picture file"


def test_an_approved_picture_is_in_the_client_copy_and_its_unapproved_neighbours_are_not(demo_stages, build_demo, tmp_path):
    first = _jdeck(build_demo(demo_stages, tmp_path / "r0", "--pictures", "creative_cover"))
    sid = _terr(first)
    asset = first["slides"][sid]["slots"]["frame_1"]["image"]["asset"]
    rj = tmp_path / "review.json"
    rj.write_text(json.dumps({"images": {sid: {"frame_1": {"asset": asset, "decision": "approve", "by": APPROVER, "at": "2026-12-06T10:00:00Z"}}}}))
    cc = tmp_path / "r" / "client"
    rev = build_demo(demo_stages, tmp_path / "r", "--pictures", "creative_cover", "--review", str(rj), "--approver", APPROVER, "--client-copy", str(cc))
    d = _jdeck(rev)
    n = d["order"].index(sid) + 1
    assert len(_pics(Presentation(str(rev / "deck.pptx")), n)) == 4
    assert len(_pics(Presentation(str(cc / "deck.pptx")), n)) == 1, "the one approved picture, not its three neighbours"
    html = (cc / "deck.html").read_text()
    assert html.count('data-slot="frame_1"') == 1 and 'data-slot="frame_2"' not in html
    assert f"{sid}.frame_1" not in _report(rev)["client_copy"]["slots"]


def test_with_nothing_held_back_no_copy_is_written_and_an_old_one_is_removed(demo_stages, build_demo, tmp_path):
    cc = tmp_path / "r" / "client"
    cc.mkdir(parents=True)
    (cc / "deck.pptx").write_bytes(b"an earlier build's copy")
    rev = build_demo(demo_stages, tmp_path / "r", "--pictures", "none", "--client-copy", str(cc))
    assert _report(rev)["client_copy"] == {"same": True, "held": 0, "files": []}
    assert not cc.exists(), "the review files are the client's too: one set, and no stale copy beside them"


def test_a_build_that_stops_early_leaves_no_earlier_client_copy(demo_stages, build_demo, tmp_path):
    cc = tmp_path / "r" / "client"
    cc.mkdir(parents=True)
    (cc / "deck.html").write_text("an earlier build's copy")
    rev = build_demo(demo_stages, tmp_path / "r", "--pictures", "creative_cover", "--until", "deck", "--client-copy", str(cc))
    assert not cc.exists() and "client_copy" not in _report(rev)


def test_a_designed_panel_is_drawn_in_the_client_copy_and_never_held(demo_stages, build_demo, tmp_path):
    d = _jdeck(build_demo(demo_stages, tmp_path / "r", "--pictures", "creative_cover"))
    sid = _terr(d)
    panel = copy.deepcopy(d)
    panel["slides"][sid]["slots"]["frame_1"]["image"]["from"] = {"kind": "panel"}
    assert (sid, "frame_1") not in images.drawn(d, "client")
    assert (sid, "frame_1") in images.drawn(panel, "client"), "a designed panel needs no yes: the client copy draws it"
    assert f"{sid}.frame_1" in run_deck.held_from_client(d) and f"{sid}.frame_1" not in run_deck.held_from_client(panel)
    for k in ("frame_2", "frame_3", "frame_4"):
        assert (sid, k) not in images.drawn(panel, "client")


def test_a_number_with_no_source_holds_the_client_copy_back(demo_stages, build_demo, tmp_path, monkeypatch):
    d = _jdeck(build_demo(demo_stages, tmp_path / "r", "--pictures", "creative_cover"))
    monkeypatch.setattr(run_deck, "WITHHOLD_FAILING_CLIENT", True)
    dst = tmp_path / "client"
    dst.mkdir()
    got = run_deck._client_copy(SimpleNamespace(client_copy=dst), None, d, [{"level": "error", "check": "numbers_trace", "slide": "s04"}], {})
    assert got["withheld"] == run_deck.CLIENT_COPY_HELD and got["files"] == [] and got["held"] > 0
    assert not dst.exists()


# -- the server: the flag on the last segment, the files served by flat names, the payload lists them --

def test_the_server_asks_for_the_client_copy_on_the_last_segment_only(tmp_path, monkeypatch):
    from deck.tests.test_server import FERN, INPUTS
    cfg = srv.Settings({"NAPKIN_DECK_DATA": str(tmp_path / "runs"), "NAPKIN_DECK_REPLAY": str(FERN / "stages"), "NAPKIN_DECK_PORT": "0"})
    s = srv.Server(cfg)
    d = srv.Doc(tmp_path / "doc", "doc")
    d.folder = tmp_path / "doc" / "k"
    seen = []
    monkeypatch.setattr(srv.run_deck, "main", lambda argv: seen.append(list(argv)) or {})
    req = srv.validate_request({"doc": "doc", "inputs": INPUTS, "mode": "replay", "render": True}, cfg)
    s.call_engine(d, req, None)
    argv = seen[0]
    assert argv[argv.index("--client-copy") + 1] == str(d.out / "client") and "--audience" not in argv, "the review files stay a review render"
    s.call_engine(d, req, "b")
    assert "--client-copy" not in seen[1]
    inv = srv.validate_request({"doc": "doc", "inputs": {**INPUTS, "kind": "investor"}, "mode": "replay", "render": True}, cfg)
    s.call_engine(d, inv, None)
    assert seen[2][seen[2].index("--client-copy") + 1] == str(d.out / "client"), "an investor deck's cover picture can be a held draft too"


def test_the_payload_lists_the_client_copy_and_says_what_it_leaves_out(tmp_path):
    out = tmp_path / "out"
    (out / "client").mkdir(parents=True)
    (out / "client" / "deck.html").write_text("<html>client</html>")
    (out / "client" / "deck.pptx").write_bytes(b"PK client")
    ap = {"approved": 1, "of": 5, "held": 4, "not_taken": {}}
    rep = {"pictures": {"approval": ap}, "client_copy": {"same": False, "held": 4, "files": ["deck.html", "deck.pptx"], "slots": ["s08.frame_2"]}}
    pay = {"exports": {"web": {"file": "deck.html", "bytes": 3}}, "report": {"seconds": 1}}
    got = srv.with_client_copy(pay, out, rep)
    assert got["exports"]["web"] == {"file": "deck.html", "bytes": 3}
    assert got["exports"]["client_web"] == {"file": "client_deck.html", "bytes": len("<html>client</html>")}
    assert got["exports"]["client_pptx"]["file"] == "client_deck.pptx" and "client_pdf" not in got["exports"], "only files on disk"
    assert got["report"] == {"seconds": 1, "pictures": {"approval": ap, "client_copy": {"same": False, "held": 4}}}
    same = srv.with_client_copy({"exports": {"web": {"file": "deck.html"}, "client_web": {"file": "client_deck.html"}}}, out,
                                {"client_copy": {"same": True, "held": 0, "files": []}})
    assert "client_web" not in same["exports"] and "client_pptx" not in same["exports"], "nothing held back: one set of files"
    assert same["report"]["pictures"]["client_copy"] == {"same": True, "held": 0}


def test_the_client_copy_is_served_by_its_flat_name_from_its_own_folder(tmp_path, monkeypatch):
    from deck.tests.test_server import FERN
    cfg = srv.Settings({"NAPKIN_DECK_DATA": str(tmp_path / "runs"), "NAPKIN_DECK_REPLAY": str(FERN / "stages"), "NAPKIN_DECK_PORT": "0"})
    s = srv.Server(cfg)
    d = srv.Doc(cfg.data / "doc", "doc")
    d.folder = cfg.data / "doc" / "k"
    (d.out / "client").mkdir(parents=True)
    (d.out / "deck.pptx").write_bytes(b"PK review")
    (d.out / "client" / "deck.pptx").write_bytes(b"PK client")
    monkeypatch.setattr(s, "doc", lambda name: d if name == "doc" else None)
    assert s.file("doc", "client_deck.pptx")[0] == b"PK client"
    assert s.file("doc", "deck.pptx")[0] == b"PK review"
    for bad in ("client/deck.pptx", "client_deck.json"):
        try:
            s.file("doc", bad)
        except srv.Refused as e:
            assert e.status == 404
        else:
            raise AssertionError(bad)
    try:
        s.file("doc", "client_deck.html")
    except srv.Refused as e:
        assert e.status == 404 and "has not been written" in e.message
    else:
        raise AssertionError("a client copy that was not written is not served")


def test_an_investor_deck_with_a_held_picture_gets_its_client_copy(tmp_path, monkeypatch):
    """UAT 2026-12-10 (Fenwick Labs): an investor deck's cover picture was a held draft, the page said it was held back from the client file,
    and the one PowerPoint carried it, since the server never asked an investor build for the client copy. Built offline from the recorded
    stage i, with one held picture standing in: the copy is written beside the review files."""
    import shutil
    from deck.tests.test_server import FERN, INPUTS
    st = tmp_path / "stages"
    st.mkdir()
    shutil.copy(Path(__file__).parent / "fixtures" / "types" / "investor_seed" / "i_investor.json", st / "i_investor.json")
    cfg = srv.Settings({"NAPKIN_DECK_DATA": str(tmp_path / "runs"), "NAPKIN_DECK_REPLAY": str(FERN / "stages"), "NAPKIN_DECK_PORT": "0"})
    seen = []
    monkeypatch.setattr(srv.run_deck, "main", lambda argv: seen.append(list(argv)) or {})
    d = srv.Doc(tmp_path / "doc", "doc")
    d.folder = tmp_path / "doc" / "k"
    srv.Server(cfg).call_engine(d, srv.validate_request({"doc": "doc", "inputs": {**INPUTS, "kind": "investor"}, "mode": "replay", "render": True}, cfg), None)
    cc = Path(seen[0][seen[0].index("--client-copy") + 1])
    monkeypatch.undo()
    monkeypatch.setenv("NAPKIN_DECK_RENDER", "web")
    monkeypatch.setattr(run_deck, "held_from_client", lambda deck: ["s01.picture"])
    monkeypatch.setattr(run_deck, "WITHHOLD_FAILING_CLIENT", False)
    rep = run_deck.main(["--kind", "investor", "--client", "Fenwick Labs", "--project", "Seed round", "--prompt-text", "Seed round for Fenwick Labs.",
                         "--stages", str(st), "--out", str(tmp_path / "out"), "--clean-export", "--client-copy", str(cc)])
    assert rep["client_copy"]["held"] == 1 and set(rep["client_copy"]["files"]) >= {"deck.html", "deck.pptx"}
    assert (cc / "deck.pptx").is_file() and (cc / "deck.html").is_file()
