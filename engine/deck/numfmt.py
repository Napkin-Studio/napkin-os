"""Money as people write it, at render time only (deck-layout-library, final review fix 1).

``1500000 euro`` reads as a typo on a slide. The renderers show ``€1.5m`` (a currency word or symbol in the source) or ``EUR 1,500,000`` (a currency
code in the source). The stored words never change, so the deck's words_sha does not either; the form is lossless (``€1.5m`` is exactly 1,500,000, and a value
that cannot be written short is written in full with thousands separators), so two different amounts never format alike. Formatting a formatted text changes
nothing. Pure: no model, no network, no deck.
"""
from __future__ import annotations

import contextlib
import contextvars
import functools
import re
from decimal import Decimal, InvalidOperation

SYMBOLS = {"euro": "€", "euros": "€", "dollar": "$", "dollars": "$", "pound": "£", "pounds": "£"}
CODES = ("EUR", "USD", "GBP")
_NUM = r"\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?"
_WORD_AFTER = re.compile(rf"(?<![\w.,€$£])({_NUM})\s+(euros?|dollars?|pounds?)\b", re.I)
_CODE_AFTER = re.compile(rf"(?<![\w.,])({_NUM})\s+(EUR|USD|GBP)\b")
_CODE_BEFORE = re.compile(rf"\b(EUR|USD|GBP)\s+({_NUM})(?![\w,]|\.\d)")
_SYMBOL_BEFORE = re.compile(rf"([€$£])({_NUM})(?![\w,]|\.\d)")
MIN = Decimal(1000)   # below this a figure is left as written
#: finish fixes: set by the renderers for a deck whose market reads in metric units (meta.finish.market): an imperial figure is written in
#: metric first, labelled with its own market (finish.metric_text). Render time only, like the money form; False keeps every text as it was.
UNITS_METRIC = False
#: deck-simple-plan: the imperial figures the deck's sources state (meta.finish.source_figures): never converted, as the source wrote them.
SOURCE_FIGURES: frozenset = frozenset()


def _dec(n: str) -> Decimal | None:
    try:
        return Decimal(n.replace(",", ""))
    except InvalidOperation:
        return None


def _grouped(v: Decimal) -> str:
    whole, _, frac = f"{v:f}".partition(".")
    return f"{int(whole):,}" + (f".{frac}" if frac.strip("0") else "")


def _short(v: Decimal) -> str | None:
    """``1.5m`` / ``2m`` / ``1.2bn`` when v is a whole number of those with at most two decimals; None when it cannot be written short without loss."""
    for div, suffix in ((Decimal(10) ** 9, "bn"), (Decimal(10) ** 6, "m")):
        if v >= div:
            q = v / div
            if q == q.quantize(Decimal("0.01")):
                return f"{q.normalize():f}{suffix}"
            return None
    return None


def _symbol(sym: str, v: Decimal) -> str:
    short = _short(v)
    return f"{sym}{short}" if short else f"{sym}{_grouped(v)}"


#: A value that is an address, never words: a picture's data URI or a link. Nothing in it is money or a unit (UAT 2026-12-01: base64 holding
#: "/6lB" was rewritten to "about 2.7 kg (US figure: 6lB)" inside a picture's src, and the picture broke in the web deck and the PDF).
_ADDRESS = re.compile(r"^\s*(?:data:|https?://|blob:|/|#|\.{0,2}/)", re.I)


#: The words a person wrote on a built slide (slide_edit's ``person`` stamps) in the deck being rendered: set by the renderers for one render
#: (``verbatim_for``). Those words render as typed, escaped only: no money form, no metric units, no ``~~strike~~`` (the person typed the tildes).
VERBATIM: contextvars.ContextVar = contextvars.ContextVar("deck_person_words", default=frozenset())
_PERSON_KEYS = ("text", "title", "from", "to", "lines", "answer", "heading", "items", "rows")


def _words(v, out: set) -> None:
    if isinstance(v, str):
        if v.strip():
            out.update((v, v.strip()))
    elif isinstance(v, list):
        for x in v:
            _words(x, out)
    elif isinstance(v, dict):
        for k in _PERSON_KEYS:
            if k in v:
                _words(v[k], out)


def person_texts(deck: dict) -> frozenset:
    """Every string a person wrote on the deck's slides (a stamped title, notes, block, item or row), as written and stripped; a person's
    notes line by line too (the notes are written one paragraph per line)."""
    out: set = set()
    slides = [*((deck or {}).get("slides") or {}).values(), *(((deck or {}).get("reserve") or {}).values() if isinstance((deck or {}).get("reserve"), dict) else ())]
    for s in slides:
        if not isinstance(s, dict):
            continue
        if s.get("title_person") and isinstance(s.get("title"), str):
            _words(s["title"], out)
        if s.get("notes_person") and isinstance(s.get("notes"), str):
            _words(s["notes"], out)
            _words(s["notes"].splitlines(), out)
        for b in s.get("blocks") or []:
            if not isinstance(b, dict):
                continue
            if b.get("person"):
                _words(b, out)
                continue
            seq = b.get("items") if isinstance(b.get("items"), list) else b.get("rows") if isinstance(b.get("rows"), list) else []
            for it in seq:
                if isinstance(it, dict) and it.get("person"):
                    _words(it, out)
    return frozenset(out)


def is_verbatim(text) -> bool:
    """True when ``text`` is a person's words in the deck being rendered (no-break spaces read as spaces)."""
    got = VERBATIM.get()
    if not got or not isinstance(text, str):
        return False
    return text in got or text.replace("\u00a0", " ") in got or text.strip() in got


@contextlib.contextmanager
def verbatim_for(deck: dict):
    """For one render: the person's words in ``deck`` render as typed (see VERBATIM)."""
    token = VERBATIM.set(person_texts(deck) if isinstance(deck, dict) else frozenset())
    try:
        yield
    finally:
        VERBATIM.reset(token)


def keeps_person_words(render):
    """A renderer ``render(deck, ...)`` run under ``verbatim_for(deck)``."""
    @functools.wraps(render)
    def run(deck, *a, **kw):
        with verbatim_for(deck):
            return render(deck, *a, **kw)
    return run


def format_text(text: str) -> str:
    """``text`` with its money written for a slide; anything else, and every value, as it was. An address (a data URI, a link) is never words.
    A person's own words (``is_verbatim``) are as they typed them."""
    if is_verbatim(text):
        return text
    if not text or not any(c.isdigit() for c in text) or _ADDRESS.match(text) or "base64," in text:
        return text

    def word_after(m):
        v = _dec(m.group(1))
        return m.group(0) if v is None or v < MIN else _symbol(SYMBOLS[m.group(2).lower()], v)

    def code_after(m):
        v = _dec(m.group(1))
        return m.group(0) if v is None or v < MIN else f"{m.group(2)} {_grouped(v)}"

    def code_before(m):
        v = _dec(m.group(2))
        return m.group(0) if v is None or v < MIN else f"{m.group(1)} {_grouped(v)}"

    def symbol_before(m):
        v = _dec(m.group(2))
        return m.group(0) if v is None or v < MIN else _symbol(m.group(1), v)

    out = _WORD_AFTER.sub(word_after, text)
    out = _CODE_AFTER.sub(code_after, out)
    out = _CODE_BEFORE.sub(code_before, out)
    out = _SYMBOL_BEFORE.sub(symbol_before, out)
    if UNITS_METRIC:
        from .finish import metric_text   # noqa: PLC0415
        out = metric_text(out, SOURCE_FIGURES)
    return out


def set_units(deck: dict) -> None:
    """Set ``UNITS_METRIC`` for one render from the deck's finish record (``meta.finish.market``); a deck without one sets it off."""
    global UNITS_METRIC, SOURCE_FIGURES
    fin = (deck.get("meta") or {}).get("finish") or {}
    UNITS_METRIC = fin.get("market") == "metric"
    SOURCE_FIGURES = frozenset(x for x in fin.get("source_figures") or [] if isinstance(x, str))
