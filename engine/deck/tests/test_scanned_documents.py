"""A scanned PDF or a picture is read by Claude (never a third-party vision key) and an unreadable file says so (owner: any document must be read)."""
import io
from pathlib import Path

import pytest

from deck import inputs


def _scan_pdf(tmp: Path, pages: int = 2) -> Path:
    from PIL import Image
    ims = [Image.new("RGB", (300, 400), "white") for _ in range(pages)]
    p = tmp / "scan.pdf"
    ims[0].save(p, "PDF", save_all=True, append_images=ims[1:])
    return p


def test_scanned_pdf_is_read_page_by_page_by_claude(tmp_path, monkeypatch):
    seen = []
    def fake(png, label="page"):
        seen.append(label)
        return f"Budget 900,000 pounds ({label})"
    monkeypatch.setattr(inputs, "claude_transcribe", fake)
    d = inputs.load_doc(_scan_pdf(tmp_path))
    assert d["pages"] == 2 and "[p1]" in d["text"] and "[p2]" in d["text"] and "900,000" in d["text"]
    assert d["transcribed"] and len(seen) == 2


def test_picture_without_a_vision_key_is_read_by_claude(tmp_path, monkeypatch):
    from PIL import Image
    p = tmp_path / "note.png"
    Image.new("RGB", (50, 50), "white").save(p)
    monkeypatch.setattr(inputs, "claude_transcribe", lambda png, label="page": "Client: Harrowgate")
    monkeypatch.delenv("NVIDIA_API_KEY", raising=False)
    monkeypatch.delenv("BRIEF_VISION_API_KEY", raising=False)
    d = inputs.load_doc(p)
    assert "Harrowgate" in d["text"] and d["transcribed"]


def test_a_scan_nobody_can_read_is_refused_not_passed_off_as_read(tmp_path, monkeypatch):
    monkeypatch.setattr(inputs, "claude_transcribe", lambda png, label="page": "")
    with pytest.raises(ValueError, match="no readable text"):
        inputs.load_doc(_scan_pdf(tmp_path, 1))
