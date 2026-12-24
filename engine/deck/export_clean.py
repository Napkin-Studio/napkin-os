"""The exported deck carries no agency-only text (``--clean-export``, the cloud's web render).

A built deck is a working draft: its sentences that wait for a person say "To confirm: ...", a line the client never gave is a
``[bracketed blank]``, and an internal block explains how a slide was made. That is right in review and wrong in a file that is sent. This
pass runs on the finished deck, before the layout plan, and moves every such open item OFF the slides and into one appendix slide, "Open
items to confirm", beside the 'To supply' list (under the ten-slide target, onto meta.needs_you instead: no slide). It never rewords: a sentence is kept word for word or moved word for word.

* A sentence that begins ``To confirm:`` keeps its content (the proposal) and loses the label; its content is listed as an open item.
  A sentence that begins ``To confirm`` with no colon is an open question: it moves to the list whole.
* A ``[bracketed blank]`` of several words in a text, a copy line or a cell leaves the slide for the list; a copy line that is only a
  blank goes whole. A sentence with a line to fill in by hand (``Signed: ________``) leaves whole too.
* A block marked ``internal`` (agency notes) is dropped; an empty bullet, line or cell is dropped.
* The title and label lose a leading ``To confirm:``.
* Blocks a person must fill (``human``: the 'To supply' and proposal cards) are never touched: they are the list.
"""
from __future__ import annotations

import re

_SENT = re.compile(r"(?<=[.!?])\s+")
_LEAD = re.compile(r"^\s*to confirm\b\s*(:)?\s*", re.I)
_PAREN = re.compile(r"\s*\([^()]*\bto confirm\b[^()]*\)", re.I)   # '(to confirm)', '(draft insight, to confirm)'
_CLAUSE = re.compile(r"\s*[;,]\s*to confirm\b\s*:?\s*([^.;]*)", re.I)   # '... same quantity of food; to confirm: cleared under CAP Code Section 15': a clause of its own, mid-sentence
_BLANK = re.compile(r"\s*\[(?:[^\]\n]*\s[^\]\n]*|Agency|Client|Project)\]")   # a bracket holding at least two words ('[presenter and date]'); '[1]' and '[req:R3]' stay
_FILL = re.compile(r"_{4,}|…{3,}|\.{6,}")   # a blank to fill in by hand: 'Signed: ____________', 'Name: ......'
_NO_AGENCY = re.compile(r"^\s*a response from \[(?:agency|[^\]]*)\]\.?\s*$", re.I)
_TEXT_KEYS = ("text", "title", "answer", "kicker", "caption", "from", "to", "label", "quote", "attribution")
_SKIP_KEYS = {"refs", "basis", "kind", "id", "ref", "src", "source", "layout", "hint"}
# The build's evidence ids: research pins and findings (f_..., fi_...), the brief's fields and requirements (brief:audience, req:r6), a prompt
# sentence or answer (prompt:2, answer:q3), a document passage (doc:key#p3) and a candidate insight (c2). They belong to the build, never to the room.
_ID = r"(?:\b(?:f|fi|t|d|src)_[A-Za-z0-9_]{4,}|\b(?:brief|req|doc|prompt|answer|calc|fact|finding):[A-Za-z0-9_](?:[A-Za-z0-9_.#\-]*[A-Za-z0-9_])?)"
_WEAK = r"(?:\bIC\d{1,2}\b|\bc\d{1,2}\b)"   # a candidate insight's id: only ever removed in a group beside a strong id, or alone as '(c2)'
_SEP = r"\s*[,;]\s*"
_CITE = re.compile(rf"\s*[\(\[]\s*(?:{_WEAK}{_SEP})*{_ID}(?:{_SEP}(?:{_ID}|{_WEAK}))*\s*[\)\]]"   # '(f_AB12CD, brief:audience, req:r6)', '(IC5, brief:insight)', '[brief:insight, f_x]'
                   rf"|\s*\(\s*\bc\d{{1,2}}\b\s*\)")   # '(c2)'
_BARE_ID = re.compile(rf"\s*{_ID}")
OPEN_TITLE = "Open points to settle"   # a client export never says "to confirm", the build's word (round 3: the appendix slides' own title did)
OPEN_MAX = 48          # six appendix slides of LIST_ITEMS; any more go word for word into the last one's notes
_NOTE = 220


#: Text the build writes for itself about a slide: what an execution is FOR ('Role: ...') and what the engine added a slide to show. It is planning, not
#: copy: a client slide never carries it (round 3: "Role: Six stills that show the making step by step" sat under the storyboard's title). It moves to the notes.
_PLANNING = re.compile(r"^\s*(?:role\s*:|the storyboard frames made in production|the out-of-home sizes made in production)", re.I)


def take_planning_text(slide: dict) -> list:
    """Remove the slide's planning-text blocks (a ``text`` or ``small`` block that begins 'Role:' or says what an added slide shows) and return their words,
    for the notes. Only whole blocks of that kind go; every other block stays."""
    kept, taken = [], []
    for b in slide.get("blocks") or []:
        if isinstance(b, dict) and b.get("kind") in ("text", "small") and _PLANNING.match(str(b.get("text") or "")):
            taken.append(str(b["text"]).strip())
        else:
            kept.append(b)
    slide["blocks"] = kept
    return taken


def strip_ids(text):
    """``text`` without the build's evidence ids: a parenthesised or bracketed citation group goes whole ('... risk (f_AB12CD, req:r6).' reads
    '... risk.'), and a bare id left in a sentence goes alone. Text that holds none comes back unchanged (never reworded otherwise)."""
    if not isinstance(text, str) or not text:
        return text
    out = _CITE.sub("", text)
    out = _BARE_ID.sub("", out)
    out = re.sub(r"[ \t]+([.,;:!?])", r"\1", out)
    out = re.sub(r"[ \t]{2,}", " ", out)
    return out.strip() if out != text else text


def unlabel(text: str) -> str:
    """An open item as a plain ask: 'To confirm: the date' reads 'To settle: the date' (the label is the build's word, not the room's)."""
    return re.sub(r"(?i)\bto confirm\b", lambda m: "To settle" if m.group(0)[:1].isupper() else "to settle", str(text))


def clean_text(text: str) -> tuple[str, list]:
    """``(text without its open items, [the open items, word for word])``."""
    if not isinstance(text, str) or not text.strip():
        return text, []
    text = strip_ids(text)
    found, kept = [], []
    for sent in _SENT.split(text.strip()):
        if _NO_AGENCY.match(sent):   # 'A response from [Agency]': no agency named, so no line (never a placeholder, never 'Napkin Studio' twice)
            continue
        m = _LEAD.match(sent)
        if m:
            rest = sent[m.end():].strip()
            found.append(unlabel(sent.strip()))
            if m.group(1) and rest:   # 'To confirm: <proposal>.': the proposal stays, the label goes
                kept.append(rest)
            continue
        kept.append(sent)
    out = " ".join(kept)
    # G4 UAT: a bracketed blank leaves whole before the clause rule reads inside it ('[One water action, to confirm with Lumen Water]'
    # left '[One water action' on the slide and listed 'To settle: with Lumen Water]')
    blanks = [b.strip() for b in _BLANK.findall(out)]
    if blanks:
        found += blanks
        out = _BLANK.sub("", out)
    # a line left to fill in by hand ('Signed: ____________') is a form's blank, never copy for the room: its sentence leaves the slide
    if _FILL.search(out):
        sents = _SENT.split(out.strip())
        found += [x.strip() for x in sents if _FILL.search(x)]
        out = " ".join(x for x in sents if not _FILL.search(x))
    if _PAREN.search(out):   # '... option (to confirm).': the open item is the sentence it hangs on, bracket and all, never the bare '(to confirm)'
        for sent in _SENT.split(out):
            if _PAREN.search(sent):
                found.append(unlabel(sent.strip()))
        out = _PAREN.sub("", out)
    for m in _CLAUSE.finditer(out):   # the clause is an open item (listed in its own words), the sentence keeps what came before it
        if m.group(1).strip():
            found.append(unlabel(f"To confirm: {m.group(1).strip()}"))
    out = _CLAUSE.sub("", out)
    out = re.sub(r"\s+([.,;:!?])", r"\1", out).strip()
    out = re.sub(r"[:;,]+(?=[.!?])", "", out)   # 'New house rule: [blank].' reads 'New house rule.', never 'New house rule:.'
    out = re.sub(r"^[\s.,;:]+(?=\w)", "", out) if not out.startswith(("...", "…")) else out
    return unlabel(out), found   # anything of the build's word still standing reads 'to settle': a client file never says 'to confirm'


def _walk(node, found: list, drop_human: bool = False):
    """``node`` cleaned in place of its text, returning the cleaned node, or None when it is empty after cleaning. A card a person fills
    (``human``) stays (it is the 'To supply' list) unless ``drop_human``: on a presented slide it moves to the list."""
    if isinstance(node, str):
        out, f = clean_text(node)
        found.extend(f)
        return out if out.strip() else None
    if isinstance(node, list):
        out = [x for x in (_walk(i, found, drop_human) for i in node) if x is not None]
        return out
    if isinstance(node, dict):
        if node.get("human"):   # a card a person fills: it is the list itself (kept in the appendix)
            if not drop_human:   # the card stays (it is the list), without the build's 'To confirm' label
                return {k: (unlabel(strip_ids(v)) if k in _TEXT_KEYS and isinstance(v, str) else v) for k, v in node.items()}
            found.extend(unlabel(str(node[k])) for k in ("text",) if isinstance(node.get(k), str) and node[k].strip())
            return None
        out = {}
        for k, v in node.items():
            if k == "rows" and isinstance(v, list):   # a table keeps its shape: a cell that was only an open item is left empty
                out[k] = [[(_walk(c, found, drop_human) or "") if isinstance(c, str) else c for c in r] if isinstance(r, list) else r for r in v]
            elif k in _SKIP_KEYS or not isinstance(v, (str, list, dict)):
                out[k] = v
            elif k in _TEXT_KEYS or isinstance(v, (list, dict)):
                got = _walk(v, found, drop_human)
                if got is None and k == "text":
                    return None   # a bullet or line whose text was only an open item
                out[k] = got if got is not None else ("" if isinstance(v, str) else v)
            else:
                out[k] = v
        return out
    return node


def _human_cards(s: dict) -> bool:
    """True when the slide holds a card a person fills (``human``)."""
    return any(b.get("human") or any(isinstance(i, dict) and i.get("human") for i in b.get("items") or [])
               for b in s.get("blocks") or [] if isinstance(b, dict))


def _body(blocks: list) -> bool:
    """True when cleaned blocks still say something on the slide (a text, an item, a row, a step), beyond a small meta line."""
    for b in blocks:
        if not isinstance(b, dict) or b.get("kind") == "small":
            continue
        if any((isinstance(i, dict) and str(i.get("text") or "").strip()) or (isinstance(i, (str, list)) and i) for i in b.get("items") or []):
            return True
        if any(str(b.get(k) or "").strip() for k in ("text", "quote", "answer", "from", "to")) or b.get("rows") or b.get("lines") or b.get("stats"):
            return True
    return False


def scrub(deck: dict) -> dict:
    """Move the deck's open items to one appendix slide, in place. Returns ``{items, slides}``: how many were moved and from how many slides."""
    open_items, touched = [], 0
    from .validate import presented as _presented   # noqa: PLC0415
    shown = set(_presented(deck))   # the one presented cut: the divider, the trace, the sources and the needs-a-person list are behind it
    for sid in deck["order"]:
        s = deck["slides"][sid]
        if s["type"] == "appendix_sources":
            continue
        found = []
        t, f = clean_text(str(s.get("title") or ""))
        if t.strip():
            s["title"] = t
        found += f
        lab, _ = clean_text(str(s.get("label") or ""))
        if lab.strip():
            s["label"] = lab[:80]
        presented = sid in shown
        planning = take_planning_text(s)
        if planning:
            s["notes"] = "\n".join(planning) + ("\n\n" + str(s.get("notes") or "") if str(s.get("notes") or "").strip() else "")
        before = list(found)
        blocks = [b for b in (_walk(b, found, presented) for b in s.get("blocks") or [] if not (isinstance(b, dict) and b.get("internal"))) if b]
        if presented and s["type"] != "title" and _human_cards(s) and not _body(blocks):
            # UAT 2026-12-10: a must-show slide only a person can fill (a tender's team answer, a credentials deck's team and work) kept its
            # headline alone once its cards left. Its 'To supply' cards stay on it instead: it reads as waiting for the person, never as a bare headline.
            found[:] = before
            blocks = [b for b in (_walk(b, found, False) for b in s.get("blocks") or [] if not (isinstance(b, dict) and b.get("internal"))) if b]
        s["blocks"] = blocks
        if found:
            touched += 1
            on = str(s.get("title") or s.get("label") or sid)
            open_items += [{"text": f"On \"{on[:70]}\": {x[:_NOTE]}"} for x in found]
    if open_items and isinstance(deck.get("meta", {}).get("present"), dict):   # the reserve rule: the open points are data (meta.needs_you), never a slide
        from .pitch_ready import add_needs   # noqa: PLC0415
        for x in open_items:
            add_needs(deck, "open_point", x["text"])
    elif open_items:
        from .assemble import LIST_ITEMS, _slide   # noqa: PLC0415
        shown, rest = open_items[:OPEN_MAX], open_items[OPEN_MAX:]
        chunks = [shown[i:i + LIST_ITEMS] for i in range(0, len(shown), LIST_ITEMS)]   # the host takes at most LIST_ITEMS a list
        at = next((i for i, k in enumerate(deck["order"]) if deck["slides"][k]["type"] in ("requirement_trace", "appendix_sources")), len(deck["order"]))
        for c, items in enumerate(chunks):
            last = c == len(chunks) - 1
            notes = "" if not (last and rest) else f"{len(rest)} more open items:\n" + "\n".join(f"- {x['text']}" for x in rest)
            new = _slide("appendix", OPEN_TITLE + (", continued" if c else ""), [{"kind": "bullets", "items": items}], status="from_source", notes=notes)
            new["requirements"], new["footnotes"] = [], []
            n = 1 + max([int(re.sub(r"\D", "", k) or 0) for k in deck["slides"]] or [0])
            nid = f"s{n:02d}"
            deck["slides"][nid] = new
            deck["order"].insert(at + c, nid)
    deck.setdefault("meta", {})["export_clean"] = {"open_items": len(open_items), "slides": touched}
    return {"items": len(open_items), "slides": touched}


def has_marks(text: str) -> bool:
    """True when a text still holds an open item or a bracketed blank (what a clean export must not)."""
    return bool(_LEAD.match(str(text or ""))) or bool(_BLANK.search(str(text or ""))) or bool(re.search(r"(?i)\bto confirm\b", str(text or "")))


_EVID = re.compile(r"^\s*\[(?:req|f|fi|doc|prompt|brief|answer|src)[:_][^\]]*\]")
#: The build's own lines in a slide's notes, never the room's: which insight candidate the judge chose (assemble: "Insight IC4 of 3, chosen
#: by ...") and a figure the check took off the slide (figures.NOTE: on the needs-you list already). UAT 2026-12-10: both were in the client
#: copy's PowerPoint notes ("Insight IC4 of 3"; "Figure removed: '1.5' ... Source it before you put it back.").
_BUILD_NOTE = re.compile(r"^\s*(?:Insight:?\s+(?:candidate\s+\d+|[A-Za-z_]{0,24}\d*)\s+of\s+\d+\b|Figure removed:)")


def client_text(text) -> str:
    """One line of a client-facing note (a claim, a moved point, a note line) without the build's marks: no evidence id, no open item (a
    sentence led by 'To confirm' keeps its proposal, a '(to confirm)' bracket goes) and no leftover 'to confirm' (it reads 'to settle')."""
    if not isinstance(text, str) or not text:
        return text
    out, _ = clean_text(text)
    return unlabel(strip_ids(out))


def sources_line(deck: dict, keys, clean: bool = False, gap: str = " ") -> str:
    """A slide footer's source keys: ``Sources [1] [3]``, with `` (appendix)`` only where the file holds a Sources page a reader can turn to: a
    review or working render of a deck with an appendix sources slide. A client file (``clean``, or a deck built for the client) never says it:
    its Sources page sits past the presented cut, hidden in the .pptx and absent from the PDF and the web show, so the pointer would lead nowhere.
    ``gap`` is the space before the bracket (the .pptx keeps two)."""
    line = "Sources " + " ".join(f"[{k}]" for k in list(keys)[:14])
    client = clean or (deck.get("meta") or {}).get("audience") == "client"
    page = any((deck["slides"].get(x) or {}).get("type") == "appendix_sources" for x in deck.get("order") or [])
    return line + (f"{gap}(appendix)" if page and not client else "")


def notes_of(notes) -> str:
    """A slide's notes for an export: without the evidence lines (``Evidence:`` and its ``[req:R3]`` / ``[brief:insight] brief field: ...`` lines, which
    carry the build's ids and the brief's own open words), which are the build's, not the room's."""
    lines = [client_text(ln) for ln in str(notes or "").splitlines() if not _EVID.match(ln) and not _BUILD_NOTE.match(ln)]
    while lines and lines[-1].strip().lower() in ("evidence:", ""):
        lines.pop()
    out = "\n".join(lines).strip()
    return "" if out.lower() == "evidence:" else out
