"""The document reader: Nell reads a PDF or a text file once and keeps its excerpt (features/claude-layer.clan,
item 5; op `read`).

The interface (lanes A and C build to it):

    reader.read(req, fetch, *, effort=None)
        -> {"excerpt": {"text": str (<= 2000), "pages": int}, "rationale": str, "_model": str,
            "_usage": Usage | None, "_latencyMs": int}

`req["input"]["document"]` is {asset, fileName, title?}; `fetch` reads our own store only. A file that cannot be read
raises `Unreadable` with words for the person.

This file is Step 0's stub: `PassthroughReader` (text/plain decoded and cut at a sentence; a PDF needs a model) and
`make`, which returns it. Lane C replaces `make` with the Claude reader (`DocReader`, prompt doc_read.v1).
"""

from __future__ import annotations

import re

PROMPT_VERSION = "doc_read.v1"
EXCERPT_MAX = 2000
TEXT_TYPES = ("text/plain",)
PDF = "application/pdf"


class Unreadable(ValueError):
    """The file could not be read; the message is for the person."""


def cut_at_sentence(text: str, limit: int = EXCERPT_MAX) -> str:
    """`text` with its whitespace folded, cut to at most `limit` characters at the last sentence end before it (else
    the last space)."""
    text = " ".join(text.split())
    if len(text) <= limit:
        return text
    head = text[:limit]
    ends = [m.end() for m in re.finditer(r"[.!?][\"')\]]?(?=\s)", head)]
    if ends and ends[-1] >= limit // 2:
        return head[:ends[-1]].rstrip()
    space = head.rfind(" ")
    return (head[:space] if space > limit // 2 else head).rstrip()


class PassthroughReader:
    """No model: a text file is decoded and cut; a PDF cannot be read."""

    model = "passthrough"
    prompt_version = PROMPT_VERSION
    sees_images = False

    def read(self, req: dict, fetch=None, *, effort: str | None = None, **_) -> dict:
        doc = (req.get("input") or {}).get("document") or {}
        asset = doc.get("asset") or {}
        if asset.get("mime") == PDF:
            raise Unreadable("no model here to read a PDF")
        if asset.get("mime") not in TEXT_TYPES:
            raise Unreadable("Nell reads PDFs and plain-text files only. Save it as a PDF.")
        if fetch is None:
            raise Unreadable("the file could not be fetched")
        data = fetch(asset["url"])
        text = data.decode("utf-8", errors="replace").lstrip("﻿")
        return {"excerpt": {"text": cut_at_sentence(text), "pages": 1},
                "rationale": "passthrough: the text as written, cut at a sentence.",
                "_model": self.model, "_usage": None, "_latencyMs": 0}


def make(director) -> PassthroughReader:
    """The reader on the director's model port. Step 0: the passthrough until lane C's reader lands."""
    return PassthroughReader()
