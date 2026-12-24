"""Nell reads a document (features/claude-layer.clan, item 5), the relay's side: op read is admitted with its file,
refused with Claude off, worked by ellis on the text quota; it reads our own store only, and only a file the agency
holds; an excerpt read before answers at once, with no call; an unreadable file fails plainly. No model is called."""

from __future__ import annotations

import docread
from conftest import Harness, asset, base_config, job_request
from director import new_id
from identity import tenant_id

TEXT = "Lumen is a bike light for city commuters. " * 80


def harness() -> tuple[Harness, str, dict]:
    h = Harness(base_config())
    tok = h.as_person()
    doc = asset(100, "text/plain")
    h.blobs.objects[f"in/{doc['sha256']}"] = (TEXT.encode(), "text/plain")
    h.store.hold(tenant_id("blue"), doc["sha256"])
    return h, tok, doc


def post(h: Harness, tok: str, doc: dict, expect=200) -> dict:
    inp = {"document": {"asset": doc, "fileName": "Brief.txt", "title": "Brief"}}
    return h.call("POST", "/jobs", job_request("read", new_id("job"), **inp), tok, expect=expect)[1]


def test_a_text_file_is_read_by_nell_and_its_excerpt_kept():
    h, tok, doc = harness()
    job = post(h, tok, doc)
    assert job["state"] == "completed" and job["crew"] == "ellis" and job["quotaClass"] == "text"
    assert job["excerpt"]["pages"] == 1 and len(job["excerpt"]["text"]) <= 2000 and job["excerpt"]["text"].endswith(".")
    assert job["cost"]["reserved"] == 0 and job["director"]["promptVersion"] == "doc_read.v1"
    assert h.blobs.get_json(f"excerpts/{doc['sha256'].removeprefix('sha256:')}.json")["excerpt"] == job["excerpt"]


class Counting:
    model = "eu.anthropic.claude-opus-5-5"
    prompt_version = "doc_read.v1"

    def __init__(self):
        self.calls = []

    def read(self, req, fetch, *, effort=None):
        self.calls.append(effort)
        return {"excerpt": {"text": "Lumen: a bike light.", "pages": 12}, "rationale": "Kept the facts.",
                "_model": self.model, "_usage": {"input_tokens": 30000, "output_tokens": 800}, "_latencyMs": 9000}


def test_a_file_read_before_answers_at_once_with_no_call(monkeypatch):
    h, tok, doc = harness()
    reader = Counting()
    monkeypatch.setattr(docread, "make", lambda d: reader)
    first = post(h, tok, doc)
    second = post(h, tok, doc)
    assert reader.calls == ["medium"]
    assert first["excerpt"] == second["excerpt"] == {"text": "Lumen: a bike light.", "pages": 12}
    assert first["cost"]["agentUsd"] > 0 and not second["cost"].get("agentUsd")
    assert second["director"]["output"]["cached"] is True


def test_claude_off_refuses_a_read():
    h, tok, doc = harness()
    h.limits("blue", allow={"claude": False, "makers": ["runway"]})
    out = post(h, tok, doc, expect=403)
    assert out["error"]["code"] == "not_allowed" and "Nell reads files with Claude" in out["error"]["message"]


def test_a_read_needs_its_file():
    h, tok, _ = harness()
    _, out = h.call("POST", "/jobs", job_request("read", new_id("job"), text="x"), tok, expect=400)
    assert out["error"]["code"] == "invalid_input"


def test_only_a_file_in_our_store_that_the_agency_holds_is_read():
    h, tok, doc = harness()
    outside = post(h, tok, {**doc, "url": "https://elsewhere.test/brief.txt"})
    assert outside["state"] == "failed" and outside["error"]["code"] == "invalid_input"
    other = asset(101, "text/plain")
    h.blobs.objects[f"in/{other['sha256']}"] = (b"Someone else's file.", "text/plain")
    theirs = post(h, tok, other)
    assert theirs["state"] == "failed" and "uploaded to this project" in theirs["error"]["message"]


def test_a_pdf_with_no_model_fails_plainly():
    h, tok, _ = harness()
    pdf = asset(102, "application/pdf")
    h.blobs.objects[f"in/{pdf['sha256']}"] = (b"%PDF-1.7", "application/pdf")
    h.store.hold(tenant_id("blue"), pdf["sha256"])
    job = post(h, tok, pdf)
    assert job["state"] == "failed" and job["error"]["code"] == "invalid_input"
    assert job["error"]["message"] == "no model here to read a PDF"
