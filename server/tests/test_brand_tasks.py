"""brand_identify and brand_build through the middleware, with the model answering from recorded outputs.
The build writes nothing: its result carries the write plan the host carries out (features/brand-build-host-save.clan).
No model, host or network is called."""

import base64
import threading
import time
from pathlib import Path

import httpx
import pytest

from brand_fixtures import BIBLE_PAGES, fake_png, make_pdf, make_zip, recorded
from conftest import Server
from fakes import FakeModel

CLIENT = {"id": "tidewell", "name": "Tidewell"}
ORIGINAL = {"document_id": "bc-1", "path": "agency/tidewell/original.clan", "name": "Original", "default": True}


def model(piece="piece-1.json", pictures="pictures-logos.json", gate=None):
    def piece_fn(p):
        if gate is not None:
            gate.wait(10)
        return recorded(piece)
    return FakeModel(overrides={"brand_identify": lambda p: recorded("identify-yes.json"), "brand_build_piece": piece_fn,
                                "brand_build_pictures": lambda p: recorded(pictures)})


def planned(done):
    """The write plan a finished build hands the host, or None when there is none."""
    return (done.get("result") or {}).get("write")


def post(s, task, inp, doc="brief-1"):
    return httpx.post(s.url + "/v1/tasks", json={"request_kind": "middleware", "payload": {"task": task, "input": inp}, "clan": {"id": doc, "version": 1}}, timeout=30)


def finish(s, job_id, doc="brief-1"):
    for _ in range(400):
        r = post(s, "job_status", {"job_id": job_id}, doc).json()
        if r["job"]["state"] in ("done", "failed", "cancelled"):
            return r
        time.sleep(0.02)
    raise AssertionError("the job did not finish")


def b64(data: bytes) -> str:
    return base64.b64encode(data).decode()


def kit_zip():
    return make_zip({"logos/light.png": fake_png(seed=1), "logos/dark.png": fake_png(seed=2), "photos/people.png": fake_png(seed=3),
                     "photos/rule.png": fake_png(seed=4), "book.pdf": make_pdf(BIBLE_PAGES)})


def build_input(data, **kw):
    return {"file": {"name": "Tidewell-brand-book-2026.pdf", "data_b64": b64(data)}, "client": CLIENT, "workspace": "ws1", "mode": "new", **kw}


@pytest.fixture
def srv(tmp_path):
    s = Server(tmp_path, model=model(), settings_kw={"runlog_dir": str(tmp_path / "runs"), "runlog_bodies": True})
    yield s
    s.stop()


def test_identify_asks_after_one_haiku_call_counted_in_usage(srv):
    r = post(srv, "brand_identify", {"file": {"name": "Tidewell-brand-book-2026.pdf", "pages": 48, "text": "\n".join(BIBLE_PAGES)},
                                     "client": CLIENT, "brand_clans": [ORIGINAL]}).json()
    assert r["handler"] == "brand_identify@1.0" and r["change"] is None
    out = r["result"]
    assert out["ask"] and out["question"]["update"] == {"document_id": "bc-1", "name": "Original"}
    assert [p for p, *_ in srv.model.calls] == ["brand_identify"]
    assert r["trace"]["usage"]["input_tokens"] > 0 and list(r["trace"]["models"]) == ["claude-haiku-4-5"]   # the Haiku route, counted under Claude spend


def test_identify_reads_the_bytes_when_the_host_sent_no_text(srv):
    r = post(srv, "brand_identify", {"file": {"name": "Tidewell-brand-book-2026.pdf", "data_b64": b64(make_pdf(BIBLE_PAGES))}, "client": CLIENT}).json()
    assert r["result"]["ask"] and r["result"]["pages"] == len(BIBLE_PAGES)
    assert srv.model.calls[0][1]["text"].startswith("Tidewell Brand Guidelines")


def test_identify_a_brief_makes_no_model_call_and_costs_nothing(srv):
    r = post(srv, "brand_identify", {"file": {"name": "Zero-launch-call-notes.docx", "pages": 2, "text": "Kick-off call. Budget 250k."}, "client": CLIENT}).json()
    assert not r["result"]["ask"] and srv.model.calls == [] and r["trace"]["usage"]["input_tokens"] == 0


def test_identify_input_errors_are_400s(srv):
    assert post(srv, "brand_identify", {"file": {"name": "a/b.pdf", "text": "x"}}).status_code == 400
    assert post(srv, "brand_identify", {}).status_code == 400
    assert post(srv, "brand_identify", {"file": {"name": "a.pdf", "data_b64": "!!"}}).status_code == 400


def test_the_first_build_plans_a_new_Original_with_its_files_named_as_the_host_will(srv):
    r = post(srv, "brand_build", build_input(kit_zip(), file={"name": "Tidewell-kit.zip", "data_b64": b64(kit_zip())})).json()
    assert r["job"]["state"] == "queued" and r["change"] is None
    done = finish(srv, r["job"]["id"])
    assert done["job"]["state"] == "done", done["job"]
    w = planned(done)
    assert w["mode"] == "new" and w["client"] == "tidewell" and w["name"] == "Original" and "path" not in w
    assert w["from"] == {"kind": "build", "file": "Tidewell-kit.zip"}
    from napkin.brand.writer import asset_path
    assert w["source"]["file"] == "Tidewell-kit.zip" and w["source"]["asset"].endswith("-Tidewell-kit.zip")
    assert len(w["files"]) == 4                                                          # 2 logos + 1 example + the source
    for f in w["files"]:
        assert not f["name"].startswith("human/") and f["path"] == asset_path(f["name"], base64.b64decode(f["data_b64"])) and f["media"]
    paths = {f["path"] for f in w["files"]}
    logo = w["candidate"]["visual"]["logos"][0]
    assert logo["asset"] in paths and "-logo-" in logo["asset"] and "upload:" not in str(w["candidate"])
    res = done["result"]
    assert res["mode"] == "new" and res["pending"] is False and res["actor"] == "process:brand_build" and "document_id" not in res
    assert "Tidewell" not in res["summary"] or "Original" in res["summary"]


def test_a_build_needs_no_host_address_or_credential(srv):
    from napkin import config
    assert not hasattr(config.Settings(), "brand_host_url") and not hasattr(config.Settings(), "brand_host_token")
    done = finish(srv, post(srv, "brand_build", build_input(make_pdf(BIBLE_PAGES))).json()["job"]["id"])
    assert done["job"]["state"] == "done" and planned(done)


def test_an_update_plans_a_proposal_on_the_brand_clan_never_a_create(srv):
    r = post(srv, "brand_build", build_input(make_pdf(BIBLE_PAGES), mode="update", brand_clan=ORIGINAL)).json()
    done = finish(srv, r["job"]["id"])
    assert done["job"]["state"] == "done"
    w = planned(done)
    assert w["mode"] == "update" and w["path"] == "agency/tidewell/original.clan"
    assert w["from"] == {"kind": "upload", "file": "Tidewell-brand-book-2026.pdf"}
    assert w["candidate"]["name"] == "Original" and w["source"]["kind"] == "pdf" and w["source"]["pages"] == len(BIBLE_PAGES)
    assert done["result"]["pending"] is True


def test_nothing_is_planned_unless_the_build_has_content(tmp_path):
    s = Server(tmp_path, model=model("piece-empty.json", "pictures-none.json"))
    try:
        done = finish(s, post(s, "brand_build", build_input(make_pdf(BIBLE_PAGES))).json()["job"]["id"])
    finally:
        s.stop()
    assert done["job"]["state"] == "failed" and done["job"]["error"]["type"] == "no_content"
    assert "untouched" in done["job"]["error"]["message"] and planned(done) is None


def test_over_120_pages_asks_before_spending_then_reads_when_told(tmp_path):
    s = Server(tmp_path, model=model())
    try:
        big = make_pdf([f"Page {i}" for i in range(1, 122)])
        r = post(s, "brand_build", build_input(big))
        assert r.status_code == 409 and r.json()["error"]["type"] == "over_cap" and "121 pages" in r.json()["error"]["message"]
        assert s.model.calls == []
        ok = post(s, "brand_build", build_input(big, confirmed_over_cap=True))
        assert ok.status_code == 200
        assert finish(s, ok.json()["job"]["id"])["job"]["state"] == "done"
        assert len([c for c in s.model.calls if c[0] == "brand_build_piece"]) == 9     # 121 pages in runs of 15
        exactly = make_pdf([f"Page {i}" for i in range(1, 121)])
        assert post(s, "brand_build", build_input(exactly, name="Zero")).status_code == 200   # 120 is read without asking
    finally:
        s.stop()


def test_asset_names_follow_the_hosts_rule():
    import hashlib
    from napkin.brand.writer import asset_path
    assert asset_path("logo.png", b"abc") == "human/assets/" + hashlib.sha256(b"abc").hexdigest()[:10] + "-logo.png"


@pytest.mark.parametrize("patch,etype", [
    ({"workspace": "a/b"}, "invalid_input"), ({"mode": "x"}, "invalid_input"), ({"client": {}}, "invalid_input"), ({"mode": "update"}, "invalid_input"),
    ({"name": ""}, "invalid_input"), ({"confirmed_over_cap": "yes"}, "invalid_input"),
])
def test_build_input_errors_are_400s(srv, patch, etype):
    r = post(srv, "brand_build", {**build_input(make_pdf(BIBLE_PAGES)), **patch})
    assert r.status_code == 400 and r.json()["error"]["type"] == etype


def test_an_unreadable_file_fails_the_job_and_creates_nothing(srv):
    r = post(srv, "brand_build", {"file": {"name": "a.zip", "data_b64": b64(b"PK\x03\x04junk")}, "client": CLIENT, "workspace": "ws1", "mode": "new"})
    done = finish(srv, r.json()["job"]["id"])
    assert done["job"]["state"] == "failed" and done["job"]["error"]["type"] == "unreadable_file" and planned(done) is None


def test_one_build_at_a_time_per_document(tmp_path):
    gate = threading.Event()
    s = Server(tmp_path, model=model(gate=gate))
    try:
        first = post(s, "brand_build", build_input(make_pdf(BIBLE_PAGES))).json()
        second = post(s, "brand_build", build_input(make_pdf(BIBLE_PAGES)))
        assert second.status_code == 409 and second.json()["error"]["type"] == "job_state"
        assert post(s, "brand_build", build_input(make_pdf(BIBLE_PAGES)), doc="brief-2").status_code == 200   # another document is free
        gate.set()
        assert finish(s, first["job"]["id"])["job"]["state"] == "done"
    finally:
        gate.set()
        s.stop()


def test_a_cancelled_build_writes_nothing(tmp_path):
    gate = threading.Event()
    s = Server(tmp_path, model=model(gate=gate))
    try:
        job = post(s, "brand_build", build_input(make_pdf(BIBLE_PAGES))).json()["job"]["id"]
        post(s, "cancel_job", {"job_id": job})
        gate.set()
        time.sleep(0.3)
        out = finish(s, job)
        assert out["job"]["state"] == "cancelled" and planned(out) is None
    finally:
        gate.set()
        s.stop()


def test_the_bible_never_reaches_a_run_log_body(srv, tmp_path):
    finish(srv, post(srv, "brand_build", build_input(make_pdf(BIBLE_PAGES))).json()["job"]["id"])
    post(srv, "brand_identify", {"file": {"name": "Tidewell-brand-book.pdf", "pages": 48, "text": "\n".join(BIBLE_PAGES)}, "client": CLIENT})
    logs = list((tmp_path / "runs").rglob("*.jsonl"))
    text = "\n".join(p.read_text() for p in logs)
    assert logs and "brand_build_piece" in text and "brand_identify" in text       # the calls are logged (counts and seconds) ...
    for secret in ("Warm, plain", "Tide blue", "Tidewell Serif", "Colour palette", "Tidewell Brand Guidelines", "#0A6BA0"):
        assert secret not in text                                                                                     # ... the bible is not


def test_detection_is_haiku_and_the_build_opus_on_bedrock_by_default_and_a_routes_file_wins():
    from napkin.model_routes import Routes
    r = Routes("bedrock", "global.anthropic.claude-opus-5-5")
    h = r.resolve("brand_identify")
    assert h.model == "global.anthropic.claude-haiku-4-5-20251001-v1:0" and h.effort is None
    build = r.resolve("brand_build_piece")                                             # Opus 5.5 at medium (claude-layer)
    assert build.model == "global.anthropic.claude-opus-5-5" and build.effort == "medium"
    assert r.resolve("brand_build_pictures").model == "global.anthropic.claude-opus-5-5"
    assert r.resolve("extract").model == "global.anthropic.claude-opus-5-5"          # nothing else moved
    routed = Routes("bedrock", "x", source='{"purposes": {"brand_identify": {"model": "sonnet-5.5"}}}')
    assert routed.resolve("brand_identify").model == "global.anthropic.claude-sonnet-5-5"


def test_the_tasks_resolve_for_a_document_whose_pipeline_predates_them():
    from napkin import registry
    clan = {"pipeline": {"tasks": {"extract_ask": {"handler": "extract_ask@1"}}}}
    assert registry.resolve("brand_identify", clan)[1] == "brand_identify@1.0" and registry.resolve("brand_build", clan)[1] == "brand_build@1.0"


def spliced(data=None, text=None, images=None, name="document-173-0.pdf", label="Tidewell-brand-book-2026.pdf"):
    """An attachment as the host hands it to a task (napkin-host ops/read.rs): the stored name, the person's name for it, the text, the PDF itself."""
    a = {"name": name, "label": label}
    if text is not None:
        a["text"] = text
    if data is not None:
        a["document"] = {"media_type": "application/pdf", "data": b64(data)}
    if images:
        a["images"] = [{"media_type": "image/png", "data": b64(i)} for i in images]
    return {"attachments": [a]}


def test_identify_takes_the_attachment_the_host_read_and_names_it_by_the_persons_name(srv):
    r = post(srv, "brand_identify", {**spliced(make_pdf(BIBLE_PAGES), text="\n".join(BIBLE_PAGES)), "client": CLIENT}).json()
    assert r["result"]["ask"] and r["result"]["pages"] == len(BIBLE_PAGES)
    assert srv.model.calls[0][1]["file_name"] == "Tidewell-brand-book-2026.pdf"      # the label, not document-173-0.pdf


def test_build_takes_the_attachment_the_host_read(srv):
    done = finish(srv, post(srv, "brand_build", {**spliced(make_pdf(BIBLE_PAGES)), "client": CLIENT, "workspace": "ws1", "mode": "new"}).json()["job"]["id"])
    assert done["job"]["state"] == "done", done["job"]
    assert planned(done)["source"]["file"] == "Tidewell-brand-book-2026.pdf" and planned(done)["from"]["file"] == "Tidewell-brand-book-2026.pdf"


def test_a_word_file_the_host_only_read_builds_from_its_text_and_pictures(srv):
    inp = {**spliced(text="\n".join(BIBLE_PAGES), images=[fake_png(seed=1), fake_png(seed=2)], name="document-1-0.docx", label="Tidewell-brand-book.docx"),
           "client": CLIENT, "workspace": "ws1", "mode": "new"}
    done = finish(srv, post(srv, "brand_build", inp).json()["job"]["id"])
    assert done["job"]["state"] == "done", done["job"]
    body = planned(done)
    assert body["source"] == {"file": "Tidewell-brand-book.docx", "kind": "docx", "pages": 1}     # no asset: the host keeps the file it already holds
    assert body["candidate"]["visual"]["colours"]


def test_build_with_nothing_to_read_is_a_400(srv):
    r = post(srv, "brand_build", {"attachments": [{"name": "x.pdf"}], "client": CLIENT, "workspace": "ws1", "mode": "new"})
    assert r.status_code == 400


def test_an_update_reads_against_the_brand_clans_current_words_and_a_new_build_does_not(srv):
    current = {"name": "Original", "visual": {"colours": [{"id": "blue", "name": "Tide blue", "hex": "#0A6BA0", "role": "accent"}],
                                              "logo_note": "Clear space of one T."},
               "voice": {"tone": "Warm, plain.", "rules": [{"id": "r1", "kind": "do", "text": "Write in short sentences."}]},
               "imagery": {"bans": ["mascots"]}}
    done = finish(srv, post(srv, "brand_build", build_input(make_pdf(BIBLE_PAGES), mode="update", brand_clan={**ORIGINAL, "current": current})).json()["job"]["id"])
    assert done["job"]["state"] == "done", done["job"]
    pieces = [c[1] for c in srv.model.calls if c[0] == "brand_build_piece"]
    assert pieces and all(p["current"]["rules"] == [{"text": "Write in short sentences.", "kind": "do"}] for p in pieces)
    assert pieces[0]["current"]["colours"] == [{"name": "Tide blue", "hex": "#0A6BA0", "role": "accent"}] and pieces[0]["current"]["imagery_bans"] == ["mascots"]
    before = len(srv.model.calls)
    finish(srv, post(srv, "brand_build", build_input(make_pdf(BIBLE_PAGES)), doc="brief-2").json()["job"]["id"], doc="brief-2")
    assert all("current" not in c[1] for c in srv.model.calls[before:] if c[0] == "brand_build_piece")


def test_the_current_words_are_cut_to_a_size_and_nothing_is_sent_for_an_empty_brand_clan():
    from napkin.brand.build import CURRENT_CHARS, current_words
    import json
    assert current_words(None) is None and current_words({"name": "x", "visual": {}, "voice": {}}) is None
    many = {"voice": {"rules": [{"kind": "do", "text": "Rule %d %s" % (i, "x" * 200)} for i in range(200)]}}
    cut = current_words(many)
    assert len(json.dumps(cut)) <= CURRENT_CHARS and 0 < len(cut["rules"]) < 200
