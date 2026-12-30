"""Update the files (editable Deck slides): a person's hand edits on a built deck reach the downloads by building again through the same run
path, with every paid stage reused. The deck is built on the Fernley recording (replay, web render: no LibreOffice), then built again LIVE
with one hand edit in ``review.edits`` and a model stub that counts every call: none is made, the sign-offs are not asked again, and the
edited words are in the web deck, the PowerPoint and the client copy. The payload says which of the person's changes the files hold
(``deck.meta.built_review``), so the page counts what is newer than the downloads. Run from ``engine/``:
``PYTHONPATH=. python3 -m pytest -q deck/tests/test_update_files.py``.
"""
from __future__ import annotations

import json
import time
import zipfile
from pathlib import Path

from deck import server as srv
from deck import slide_edit

FERN = Path(__file__).parent / "fixtures" / "fernley"
PROMPT = (FERN / "prompt.txt").read_text().strip()
INPUTS = {"prompt": {"text": PROMPT, "client": "Fernley Drinks Ltd (FICTIONAL)", "project": "Fernley Tea 2027", "agency": ""}, "kind": "agency", "format": "pitch"}
DONE = {"storyline": {"decision": "approve"}, "territories": {"decision": "approve"}, "idea": {"decision": "approve"}}
NEW = "Tea people keep coming back to"


def _settle(s: srv.Server, doc: str) -> dict:
    end = time.time() + 120
    while time.time() < end:
        d = s.docs.get(doc)
        if d is not None and not d.running():
            return s.view(d)
        time.sleep(0.05)
    raise AssertionError("the run did not settle")


def _pptx_text(p: Path) -> str:
    with zipfile.ZipFile(p) as z:
        return " ".join(z.read(n).decode("utf-8", "replace") for n in z.namelist() if n.startswith("ppt/slides/slide") and n.endswith(".xml"))


def test_update_the_files_reuses_every_paid_stage_and_puts_the_edit_in_every_download(tmp_path, monkeypatch):
    cfg = srv.Settings({"NAPKIN_DECK_DATA": str(tmp_path / "runs"), "NAPKIN_DECK_REPLAY": str(FERN / "stages"), "NAPKIN_DECK_PORT": "0",
                        "NAPKIN_DECK_LIVE": "1", "NAPKIN_DECK_MAX_USD": "100"})
    monkeypatch.setattr(srv.shutil, "which", lambda name: None)
    monkeypatch.setenv("NAPKIN_DECK_RENDER", "web")
    # the client copy is written only when a draft picture is held back from it (and no unsourced number holds it): one stands in here,
    # so the copy is written on every build of this deck and the test reads what it says
    monkeypatch.setattr(srv.run_deck, "held_from_client", lambda deck: ["s01.picture"])
    monkeypatch.setattr(srv.run_deck, "WITHHOLD_FAILING_CLIENT", False)
    s = srv.Server(cfg)
    run = lambda **kw: s.run({"doc": "doc1", "inputs": INPUTS, **kw})  # noqa: E731
    # built first, on the recording, through the three sign-offs
    for n in range(4):
        run(mode="replay", approvals={k: DONE[k] for k in list(DONE)[:n]})
        v = _settle(s, "doc1")
    assert v["state"] == "done", v
    first = s.docs["doc1"].out
    assert v["payload"]["deck"]["meta"]["built_review"] == {"edits": [], "rewrites": [], "appendix": []}, "a build with no change of the person's holds none"
    deck = json.loads((first / "deck.json").read_text())
    sid = next(x for x in deck["order"] if deck["slides"][x].get("type") not in ("title", "close") and deck["slides"][x].get("title"))
    part = f"{sid}.title"
    before = slide_edit.value_of(deck, part)
    assert NEW not in (first / "deck.html").read_text()
    stages_dir = s.docs["doc1"].stages
    kept = {p.name: p.stat().st_mtime_ns for p in stages_dir.glob("*.json")}

    # the model, stubbed: every call through the one model layer (brief_llm, which stages and the rewrite steps call) is counted
    import brief_llm
    calls: list = []

    def stub(*a, **kw):
        calls.append(kw.get("model"))
        raise AssertionError("Update the files called the model")
    monkeypatch.setattr(brief_llm, "_json_call", stub)

    edit = {"id": "ed_1", "part": part, "op": "words", "before": before, "after": NEW, "base_sha": slide_edit.fingerprint(before)[:12],
            "note": "", "by": "human:sam", "at": "2026-12-06T10:00:00Z"}
    started = run(mode="live", approvals=DONE, review={"edits": [edit]})
    assert started["state"] == "building", "the sign-offs the person gave stand: the run goes straight to the files"
    v = _settle(s, "doc1")
    assert v["state"] == "done", v
    assert calls == [], f"no model call: the paid stages are reused ({calls})"
    assert {p.name: p.stat().st_mtime_ns for p in stages_dir.glob("*.json") if p.name in kept} == kept, "no stage written again"
    out = s.docs["doc1"].out
    assert out != first, "the edited deck has its own files; the first build's stay as they were"
    assert f'data-part="{part}">{NEW}<' in (out / "deck.html").read_text()
    assert NEW in _pptx_text(out / "deck.pptx")
    client = out / srv.CLIENT_DIR
    assert NEW in (client / "deck.html").read_text() and NEW in _pptx_text(client / "deck.pptx"), "the client copy takes the edit too"
    built = json.loads((out / "deck.json").read_text())["slides"][sid]
    assert built["title"] == NEW and built["title_person"]["edit"] == "ed_1"
    assert v["payload"]["deck"]["meta"]["built_review"] == {"edits": ["ed_1"], "rewrites": [], "appendix": []}
    import jsonschema
    app = json.loads((Path(__file__).resolve().parents[3] / "app" / "templates" / "deck-maker" / "schema.json").read_text())
    jsonschema.validate(v["payload"]["deck"]["meta"]["built_review"], app["properties"]["deck"]["properties"]["meta"]["properties"]["built_review"])
    data, _ = s.file("doc1", "deck.pptx")
    assert NEW in _pptx_text_bytes(data, tmp_path), "Downloads serve the updated files"


def _pptx_text_bytes(data: bytes, tmp: Path) -> str:
    p = tmp / "served.pptx"
    p.write_bytes(data)
    return _pptx_text(p)


def test_built_review_lists_the_ids_the_build_took_in_and_nothing_else():
    rv = {"edits": [{"id": "a"}, {"id": ""}, "junk", {"part": "s01.title"}], "rewrites": [{"id": "rw_1"}], "appendix": [{"id": "ax_1"}], "pinned": {"s01": {}}}
    assert srv.built_review(rv) == {"edits": ["a"], "rewrites": ["rw_1"], "appendix": ["ax_1"]}
    assert srv.built_review(None) == srv.built_review({"edits": "x"}) == {"edits": [], "rewrites": [], "appendix": []}
