"""The document reader: Nell reads a PDF or a text file once and keeps its excerpt (features/claude-layer.clan,
item 5; op `read`).

The interface (lanes A and C build to it):

    reader.read(req, fetch, *, effort=None)
        -> {"excerpt": {"text": str (<= 2000), "pages": int}, "rationale": str, "_model": str,
            "_usage": dict | None, "_latencyMs": int}

`req["input"]["document"]` is {asset, fileName, title?}; `fetch` reads our own store only. A file that cannot be read
raises `Unreadable` with words for the person (and, after a model call, what it spent as `e.usage`).

`DocReader` is one Claude call, in the cut plan's shape (cutdowns.py): the PDF goes whole as a document part
(director/model.py DOC_TYPES: Claude reads each page as text and as a picture, so a deck's charts and image-only slides
count), with prompt doc_read.v1, one try of up to READ_S inside the relay Lambda's ROOM_S (cutdowns.plan_port). It
answers the facts a creative team needs (product, audience, claims, mandatories, tone, dates), at most 2,000
characters, and the page count. A PDF past the model's page limit, or a call that runs out of time, fails plainly:
"This file is too long to read in one go (about N pages). Save the pages that matter as a smaller PDF." A plain-text
file needs no model: it is decoded and cut at a sentence (the web reads its own text files; this serves any that reach
the relay). `PassthroughReader` (no model, Claude off) reads text files only.
"""

from __future__ import annotations

import base64
import re
import time
from pathlib import Path
from typing import Callable

PROMPT_VERSION = "doc_read.v1"
PURPOSE = "doc_read"
EXCERPT_MAX = 2000
ANSWER_MAX = 4000     # what the model may answer; the relay cuts at a sentence within EXCERPT_MAX
READ_S = 45.0         # one try of up to this, inside the relay Lambda's 60 s
ROOM_S = 52.0
MAX_TOKENS = 8000     # Opus at medium thinks, and its thinking counts against this
EFFORT = "medium"     # absent config.director.efforts.read (owner 2026-12-06: medium for every step)
PAGE_MAX = 100        # the most pages Claude reads of one PDF (Anthropic's PDF support limit)
MAX_BYTES = 32 * 1024 * 1024
TOO_LONG = "This file is too long to read in one go (about {pages} pages). Save the pages that matter as a smaller PDF."
TEXT_TYPES = ("text/plain",)
PDF = "application/pdf"
PROMPTS = Path(__file__).parent / "prompts"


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


_PAGE = re.compile(rb"/Type\s*/Page(?![a-zA-Z])")


def count_pages(data: bytes) -> int:
    """A PDF's pages, counted from its page objects (0 when none can be seen, as in a compressed object stream)."""
    return len(_PAGE.findall(data))


def read_text(data: bytes) -> dict:
    """A plain-text file as its excerpt: decoded, its byte-order mark dropped, cut at a sentence."""
    text = data.decode("utf-8", errors="replace").lstrip("\ufeff")
    return {"text": cut_at_sentence(text), "pages": 1}


def _fetch(fetch, asset: dict) -> bytes:
    if fetch is None or not asset.get("url"):
        raise Unreadable("the file could not be fetched")
    try:
        return fetch(asset["url"])
    except Exception as e:
        raise Unreadable("the file could not be fetched") from e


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
        return {"excerpt": read_text(_fetch(fetch, asset)),
                "rationale": "passthrough: the text as written, cut at a sentence.",
                "_model": self.model, "_usage": None, "_latencyMs": 0}


def output_schema() -> dict:
    """What the model answers: the excerpt and the page count."""
    return {
        "type": "object",
        "properties": {
            "excerpt": {"type": "string", "maxLength": ANSWER_MAX},
            "pages": {"type": "integer", "minimum": 0},
            "rationale": {"type": "string", "maxLength": 2000},
        },
        "required": ["excerpt", "pages"],
        "additionalProperties": False,
    }


class DocReader:
    """Nell on the director's model port: reads a PDF whole, once, and keeps what a creative team needs."""

    prompt_version = PROMPT_VERSION
    sees_images = True

    def __init__(self, port, prompt_dir: Path = PROMPTS, prompt_version: str = PROMPT_VERSION,
                 model: Callable[[], str] | None = None, clock=time.monotonic):
        """`model`: the id to ask, read at each read (make() passes the director's per-click model); None: the port's
        own route (the tests)."""
        self.port = port
        self._model = model
        self.prompt_version = prompt_version
        self.clock = clock
        self.system = (prompt_dir / f"{prompt_version}.md").read_text()
        self.schema = output_schema()

    @property
    def model(self) -> str:
        if self._model:
            return self._model()
        port_model = getattr(self.port, "model", None)
        return port_model if isinstance(port_model, str) else "unknown"

    def read(self, req: dict, fetch=None, *, effort: str | None = None, **_) -> dict:
        from cutdowns import plan_port
        from director.model import ModelError, Usage

        started = self.clock()
        doc = (req.get("input") or {}).get("document") or {}
        asset = doc.get("asset") or {}
        mime = asset.get("mime")
        if mime in TEXT_TYPES:
            return {"excerpt": read_text(_fetch(fetch, asset)), "rationale": "A plain-text file: its words as written, cut at a sentence.",
                    "_model": "passthrough", "_usage": None, "_latencyMs": round((self.clock() - started) * 1000)}
        if mime != PDF:
            raise Unreadable("Nell reads PDFs and plain-text files only. Save it as a PDF.")
        data = _fetch(fetch, asset)
        if len(data) > MAX_BYTES:
            raise Unreadable("This file is over 32 MB. Save the pages that matter as a smaller PDF.")
        counted = count_pages(data)
        if counted > PAGE_MAX:
            raise Unreadable(TOO_LONG.format(pages=counted))
        payload = {"document": {"fileName": doc.get("fileName"), **({"title": doc["title"]} if doc.get("title") else {}),
                                "attached": "the first document"},
                   "excerptMax": EXCERPT_MAX}
        model = self._model() if self._model else None
        usage = Usage()
        t0 = self.clock()
        port = plan_port(self.port, ROOM_S - (t0 - started))
        spent = lambda: {"input_tokens": getattr(usage, "input_tokens", 0), "output_tokens": getattr(usage, "output_tokens", 0)}  # noqa: E731
        try:
            answer = port.call(PURPOSE, self.system, payload, self.schema, usage=usage,
                               attribution=req.get("jobId", PURPOSE), images=[{"media_type": PDF, "data": base64.b64encode(data).decode()}],
                               vision=True, max_tokens=MAX_TOKENS, effort=effort or EFFORT, **({"model": model} if model else {}))
        except Exception as e:
            kind = getattr(e, "kind", None)
            said = str(e).lower()
            if isinstance(e, TimeoutError) or kind in ("timeout", "truncated") or (
                    kind == "invalid_request" and ("page" in said or "too long" in said or "too large" in said)):
                err = Unreadable(TOO_LONG.format(pages=counted or "many"))
            elif isinstance(e, ModelError) and kind == "refusal":
                err = Unreadable("Nell could not read this file.")
            else:
                raise
            err.usage = spent()
            raise err from e
        text = cut_at_sentence(answer.get("excerpt") or "")
        if not text:
            err = Unreadable("Nell found nothing to keep in this file.")
            err.usage = spent()
            raise err
        pages = int(answer.get("pages") or 0) or counted
        return {"excerpt": {"text": text, "pages": max(0, pages)}, "rationale": (answer.get("rationale") or "")[:2000],
                "_model": model or self.model, "_usage": spent(), "_latencyMs": round((self.clock() - t0) * 1000)}


def make(director) -> PassthroughReader | DocReader:
    """The reader on the director's model port with the director's per-click model (as writer.make does), or the
    passthrough when the relay has no model."""
    inner = getattr(director, "director", director)   # ClaudeDirector wraps the harness lane's Director
    port = getattr(inner, "port", None)
    if port is None:
        return PassthroughReader()
    return DocReader(port, model=lambda: inner.per_click_model)
