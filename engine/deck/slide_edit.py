"""The person's hand on a built slide (editable Deck slides, package 64): ``review.edits`` applied to the deck before the plan.

The page keeps ``review.edits``, an append-only log, one entry per change a person made or asked for on a built slide::

    {id, part, op: words | rewrite | slide_again | undo, before, after, base_sha, note, by, at, undoes?, refs?, asked_by?}

The runner applies the log here, in order, after stage e and before the layout plan, lean_cap, the repair loop and validate (run_deck,
just before ``_stamp_pinned``), so every check still reads the person's words. No model is called: what the entry says is what the slide
says (owner, 2026-12-06: no keep-lock, no ask-first; every change is logged and done as told, an earlier hand edit included).

- ``part`` is the id render_web writes as ``data-part``: ``s04.title``, ``s04.b2`` (block 2 of ``slides.s04.blocks``, from 0),
  ``s04.b2.i3`` (item 3 of that block's ``items``, or row 3 of a table's ``rows``), ``s04`` (the whole slide, for ``slide_again``),
  ``s04.notes`` (the slide's speaker notes, written by hand in the slide view: done as told, never checked against the notes the page
  showed, which hold the points the layout moved there).
  A picture's part is its slot (``s04.picture``): pictures change in the picture panel, so a words entry on one is skipped, said.
- ``refs`` on a words or rewrite entry (Attach a source; a rewrite carries its line's refs over) are attached to the part: a block's or
  an item's own ``refs`` (a row or a plain item's block), a title's claim. An undo takes back the refs the entry it names attached.
- A ``slide_again`` entry without its words (``after`` holds no title or blocks: the slide view's Make this slide again) and an undo of
  one are slide_level's, which writes the slide again with the model: they are left to it here, neither applied nor said as skipped.
- ``op`` words (the person's own words) and rewrite (words a rewrite request returned) both set the part to ``after``; slide_again sets
  the slide's ``title`` and ``blocks`` from ``after``; undo puts back what the part held before the entry it names (``undoes``), as a new
  entry: nothing is ever deleted from the log, and undoing an undo puts the words back.
- ``base_sha``: the first 12 (or more) hex of the sha256 of ``value_json`` of the part as the person saw it (``fingerprint``). An entry
  whose part no longer holds that value is refused (StaleEdit), never guessed onto other words, with two exceptions that are the same
  words: an item the lean cut moved up its list is found by its fingerprint among its siblings, and a line the repair loop shortened
  (delete-only, so the person saw a subsequence of the words the slide holds before the loop) is still the person's line.
- Each part left changed is stamped ``person: {edit, at}`` (a title on the slide as ``title_person``; a list or table row on its block),
  which lean_cap, the repair loop, less_text and the layout fit read: those words stay as written. A placeholder the person filled loses
  its ``human`` flag (it is no longer a placeholder, so the client file keeps it). A part an undo took back to the built words gets the
  built item back whole, with no stamp.
- An entry that cannot be applied (a malformed one, an unknown part, a stale one, an undo of nothing) is skipped with a note the runner
  puts on ``meta.needs_you``; the build never fails for it.
"""
from __future__ import annotations

import copy
import hashlib
import json
import re

from .storyline_edit import EditRefused, StaleEdit

__all__ = ["EditRefused", "StaleEdit", "OPS", "parse_part", "value_of", "value_json", "fingerprint", "check_entry", "resolve", "apply_entry", "apply", "needs_lines",
           "slide_level_entry", "person_of", "vouch_holds", "slide_keys", "rekey", "GONE_WHY"]

OPS = ("words", "rewrite", "slide_again", "undo")
#: The block fields a block part holds (its items and rows are parts of their own).
BLOCK_KEYS = ("text", "title", "from", "to", "lines", "answer")
#: The longest words one entry may set (a paragraph at most; a slide's words are longer only as blocks).
TEXT_MAX = 2000
#: The fewest hex digits of a base_sha (a shorter one would match too much).
SHA_MIN = 12
#: The most refs one entry attaches.
REFS_MAX = 50
_ID = re.compile(r"[A-Za-z0-9_.:-]{1,80}")
_PART = re.compile(r"(s\d{2,3})(?:\.(title|b(\d{1,3})(?:\.i(\d{1,3}))?|[a-z][a-z0-9_]{1,23}))?")


def parse_part(part) -> tuple:
    """``(slide id, kind, block, item)`` of a part id; kind is title, block, item, slide, notes or picture (a slot name). Raises EditRefused."""
    m = _PART.fullmatch(str(part or ""))
    if not m:
        raise EditRefused(f"'{str(part)[:40]}' names no part of a slide")
    sid, rest, bi, ii = m.group(1), m.group(2), m.group(3), m.group(4)
    if rest is None:
        return sid, "slide", None, None
    if rest in ("title", "notes"):
        return sid, rest, None, None
    if bi is not None:
        return sid, ("item" if ii is not None else "block"), int(bi), (int(ii) if ii is not None else None)
    return sid, "picture", None, None


def _seq(b: dict) -> list | None:
    """The list a block's item parts index: its ``items``, else a table's ``rows``."""
    if isinstance(b.get("items"), list):
        return b["items"]
    return b["rows"] if isinstance(b.get("rows"), list) else None


def _block_value(b: dict):
    got = {k: b[k] for k in BLOCK_KEYS if k in b}
    return got["text"] if list(got) == ["text"] else got


def _item_value(it):
    if isinstance(it, dict):
        return {k: it[k] for k in ("text", "heading") if k in it} if "heading" in it else it.get("text", "")
    return copy.deepcopy(it)


def _where(deck: dict, part: str) -> tuple:
    """``(slide, kind, block, item)`` for a part this deck has. Raises EditRefused for one it does not."""
    sid, kind, bi, ii = parse_part(part)
    s = (deck.get("slides") or {}).get(sid)
    if not isinstance(s, dict):
        raise EditRefused(f"the deck has no slide {sid} now")
    if kind == "picture":
        raise EditRefused("a picture changes in its picture panel, not as words")
    if kind in ("block", "item"):
        bl = s.get("blocks") or []
        if not 0 <= bi < len(bl):
            raise EditRefused(f"slide {sid} has no such line now")
        if kind == "item":
            sq = _seq(bl[bi])
            if sq is None or not 0 <= ii < len(sq):
                raise EditRefused(f"slide {sid} has no such point now")
    return s, kind, bi, ii


def value_of(deck: dict, part: str):
    """What a part holds: a title's words; a block's ``text`` when that is all it carries of BLOCK_KEYS, else an object of those it carries;
    an item's ``text`` (an object {text, heading} when it has a heading; a kv row or table row as its list); a slide's {title, blocks}."""
    s, kind, bi, ii = _where(deck, part)
    if kind == "title":
        return s.get("title", "")
    if kind == "notes":
        return s.get("notes") or ""
    if kind == "slide":
        return {"title": s.get("title", ""), "blocks": copy.deepcopy(s.get("blocks") or [])}
    b = s["blocks"][bi]
    return _block_value(b) if kind == "block" else _item_value(_seq(b)[ii])


def person_of(deck: dict, part: str) -> dict | None:
    """The ``person`` stamp a part carries (a title's ``title_person``, notes' ``notes_person``; a plain item, a kv or table row: its
    block's), or None when its words are as built. Raises EditRefused for a part the deck lacks."""
    s, kind, bi, ii = _where(deck, part)
    if kind in ("title", "notes"):
        got = s.get(f"{kind}_person")
    elif kind in ("block", "item"):
        b = s["blocks"][bi]
        it = _seq(b)[ii] if kind == "item" else None
        got = it.get("person") if isinstance(it, dict) and it.get("person") else b.get("person")
    else:
        got = s.get("title_person")
    return got if isinstance(got, dict) else None


def vouch_holds(deck: dict, part: str, vouch) -> bool:
    """True when a person's I vouch for it (``review.vouched.<part>``) still covers the words the part holds now.

    The vouch carries ``sha``, the fingerprint (first 12 or more hex, as a ``base_sha``) of the part's words when the person vouched:
    it holds while the part's words are those. An older vouch ``{by, at}`` has no sha: it holds for the words as built (the part carries
    no person stamp), or for the person's words when it was given after the last edit of the part (its ``at`` no earlier than the
    stamp's, both ISO times). Words written after the vouch are never vouched for. Raises EditRefused for a part the deck lacks."""
    if not isinstance(vouch, dict):
        return False
    words = value_of(deck, part)
    sha = str(vouch.get("sha") or "").lower()
    if sha:
        return bool(re.fullmatch(r"[0-9a-f]{%d,64}" % SHA_MIN, sha)) and fingerprint(words).startswith(sha)
    stamp = person_of(deck, part)
    if stamp is None:
        return True
    from datetime import datetime   # noqa: PLC0415

    def when(t):
        try:
            got = datetime.fromisoformat(str(t).replace("Z", "+00:00"))
            return got if got.tzinfo else None
        except ValueError:
            return None
    given, edited = when(vouch.get("at")), when(stamp.get("at"))
    return bool(given and edited and given >= edited)


def value_json(v) -> str:
    """The canonical JSON a fingerprint hashes: keys sorted, no spaces, non-ASCII as is (``JSON.stringify`` of a key-sorted value)."""
    return json.dumps(v, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def fingerprint(v) -> str:
    """The sha256 hex of ``value_json(v)``: an entry's ``base_sha`` is its first 12 or more digits."""
    return hashlib.sha256(value_json(v).encode()).hexdigest()


def _text_ok(v, what: str):
    if isinstance(v, str):
        if len(v) > TEXT_MAX:
            raise EditRefused(f"{what} is longer than {TEXT_MAX} characters")
        return v
    if isinstance(v, list):
        if not all(isinstance(x, str) for x in v) or sum(len(x) for x in v) > TEXT_MAX:
            raise EditRefused(f"{what} must be words, at most {TEXT_MAX} characters")
        return v
    if isinstance(v, dict):
        for k, x in v.items():
            if k != "blocks":
                _text_ok(x, what)
        return v
    raise EditRefused(f"{what} must be words")


def _broken(v) -> bool:
    """True when ``v`` holds a lone surrogate anywhere (half of a character: no file, page or hash can hold it)."""
    if isinstance(v, str):
        try:
            v.encode("utf-8")
        except UnicodeEncodeError:
            return True
        return False
    if isinstance(v, list):
        return any(_broken(x) for x in v)
    if isinstance(v, dict):
        return any(_broken(k) or _broken(x) for k, x in v.items())
    return False


def _blank(v) -> bool:
    """True when ``v`` holds no words at all (only spaces, or nothing)."""
    if isinstance(v, str):
        return not v.strip()
    if isinstance(v, list):
        return all(_blank(x) for x in v)
    if isinstance(v, dict):
        return all(_blank(x) for k, x in v.items() if k != "blocks") and not v.get("blocks")
    return v is None


def check_entry(e) -> dict:
    """One log entry, checked for shape: ``{id, part, op, before?, after?, base_sha?, note?, by?, at?, undoes?}``. Raises EditRefused.
    Refused too: an entry holding a broken character (a lone surrogate), and words or a rewrite that leave a line with no words (only
    the speaker notes may be emptied)."""
    if not isinstance(e, dict):
        raise EditRefused("an edit must be an object")
    eid = str(e.get("id") or "")
    if not _ID.fullmatch(eid):
        raise EditRefused("an edit has no id")
    if _broken(e):
        raise EditRefused(f"edit {eid} holds a broken character (half of a symbol or emoji), so it was not applied: type the words again")
    op = e.get("op")
    if op not in OPS:
        raise EditRefused(f"edit {eid} asks for '{str(op)[:20]}', which is not a change a slide takes")
    part = e.get("part")
    if op != "undo" or part is not None:
        parse_part(part)
    base = str(e.get("base_sha") or "").lower()
    if base and not re.fullmatch(r"[0-9a-f]{%d,64}" % SHA_MIN, base):
        raise EditRefused(f"edit {eid} names no version of its line it was made on")
    out = {"id": eid, "op": op, "part": part, "base_sha": base, "by": str(e.get("by") or "")[:120], "at": str(e.get("at") or "")[:40],
           "note": str(e.get("note") or "")[:1000]}
    if e.get("asked_by"):   # a rewrite entry: the Deck agent wrote it (by agent:deck) at this person's ask
        out["asked_by"] = str(e["asked_by"])[:120]
    refs = e.get("refs")
    if refs is not None and op in ("words", "rewrite"):
        if not isinstance(refs, list) or len(refs) > REFS_MAX or not all(isinstance(r, str) and 0 < len(r) <= 200 for r in refs):
            raise EditRefused(f"edit {eid}: the sources it attaches must be a list of refs")
        out["refs"] = list(dict.fromkeys(refs))
    if op == "undo":
        if not _ID.fullmatch(str(e.get("undoes") or "")):
            raise EditRefused(f"edit {eid} undoes no edit")
        out["undoes"] = str(e["undoes"])
    elif op == "slide_again":
        if not isinstance(e.get("after"), dict) or not ({"title", "blocks"} & set(e["after"])):
            raise EditRefused(f"edit {eid}: the slide made again is not here yet")
        if "blocks" in e["after"] and not (isinstance(e["after"]["blocks"], list) and all(isinstance(b, dict) and b.get("kind") for b in e["after"]["blocks"])):
            raise EditRefused(f"edit {eid}: the slide made again has no lines")
        out["after"] = _text_ok(e["after"], f"edit {eid}")
    else:
        if e.get("after") is None:
            raise EditRefused(f"edit {eid} carries no words")
        out["after"] = _text_ok(e["after"], f"edit {eid}")
        if _blank(out["after"]) and parse_part(part)[1] != "notes":
            raise EditRefused(f"edit {eid} leaves the line with no words, so it was not applied: a line needs words")
    if "before" in e and e["before"] is not None:
        out["before"] = e["before"]
    return out


#: Why an entry made on a slide the deck no longer holds was not applied (the slide was moved out, or held back).
GONE_WHY = "the slide it was made on is not in the deck now (moved out or held back): bring the slide back and the change is applied again"


def slide_keys(deck: dict) -> dict:
    """``{slide id: key}``: each slide's identity across builds. Slide ids are places (``s07`` is the seventh slide), and Move out, Make
    this slide and Bring back renumber the slides, so the page records with each change the key of the slide it was made on
    (``slide_key``) and every build finds the slide by it (``rekey``). The key is the slide's type and its title as built (before any
    person's words: this is read before slide_edit applies them), hashed; a second slide with the same type and title gets ``-2``."""
    slides = deck.get("slides") or {}
    order = [x for x in deck.get("order") or [] if x in slides] + sorted(x for x in slides if x not in (deck.get("order") or []))
    seen: dict = {}
    out = {}
    for sid in order:
        s = slides[sid] if isinstance(slides[sid], dict) else {}
        words = " ".join(str(s.get("title") or s.get("label") or "").split()).lower()
        base = "k" + hashlib.sha256(f"{s.get('type') or ''}\x1f{words}".encode("utf-8", "replace")).hexdigest()[:10]
        seen[base] = seen.get(base, 0) + 1
        out[sid] = base if seen[base] == 1 else f"{base}-{seen[base]}"
    return out


def rekey(entries, keys: dict, field: str = "part") -> list:
    """``entries`` (review.edits, review.rewrites or review.appendix items) with each one's slide id put right for this build: an entry
    carrying ``slide_key`` names the slide that holds that key now (``field`` is ``part`` for an edit or a rewrite, ``slide`` for a move).
    One whose slide the deck no longer holds gets ``gone: True`` and keeps its id, which is never guessed onto another slide. An entry
    without a key (an older page) is left as it is. Copies only: the document's log is never changed."""
    if not isinstance(entries, list):
        return []
    where = {k: sid for sid, k in (keys or {}).items()}
    out = []
    for e in entries:
        if not isinstance(e, dict) or not isinstance(e.get("slide_key"), str) or not e["slide_key"] or not isinstance(e.get(field), str):
            out.append(e)
            continue
        m = re.fullmatch(r"(s\d{2,3})(\..*)?", e[field])
        if not m:
            out.append(e)
            continue
        now = where.get(e["slide_key"])
        if now is None:
            out.append({**e, "gone": True})
        elif now != m.group(1):
            out.append({**e, field: now + (m.group(2) or ""), "moved_from": m.group(1)})
        else:
            out.append(e)
    return out


def _plain(s: str) -> str:
    """``s`` with any lone surrogate (half of a broken character, which no file can hold) as '?'."""
    return str(s).encode("utf-8", "replace").decode("utf-8") if isinstance(s, str) else ""


def _subsequence(short: str, long: str) -> bool:
    """True when the words of ``short`` appear in ``long`` in order (a delete-only shortening of it)."""
    it = iter(str(long).split())
    words = str(short).split()
    return bool(words) and all(w in it for w in words)


def _matches(cur, e: dict, built: bool = True) -> bool:
    """True when the part holds the version the entry was made on. ``built``: the part still holds the words the deck was built with
    (no earlier entry in this log changed it). Only then may a ``before`` that is a delete-only shortening of the words stand for them:
    the repair loop shortens built words, never a person's (they stay as written), so an entry made on older words of a line someone
    else has since changed by hand (another tab) is stale, never laid over their words."""
    base, before = e.get("base_sha"), e.get("before")
    if base:
        if fingerprint(cur).startswith(base):
            return True
        # the repair loop's shorten is delete-only: the person saw the shortened line, the slide here still holds the whole one
        return built and isinstance(before, str) and isinstance(cur, str) and fingerprint(before).startswith(base) and _subsequence(before, cur)
    if before is not None:
        return before == cur or (built and isinstance(before, str) and isinstance(cur, str) and _subsequence(before, cur))
    return True   # an entry that names no version is done as told


def _set(deck: dict, part: str, after) -> None:
    s, kind, bi, ii = _where(deck, part)
    if kind == "notes":
        if not isinstance(after, str):
            raise EditRefused("speaker notes must be words")
        s["notes"] = after
        return
    if kind == "title":
        if not isinstance(after, str) or not after.strip():
            raise EditRefused("a title must be words")
        s["title"] = after
        return
    if kind == "slide":
        if "title" in after:
            s["title"] = str(after["title"])
        if "blocks" in after:
            s["blocks"] = copy.deepcopy(after["blocks"])
        return
    b = s["blocks"][bi]
    if kind == "block":
        if isinstance(after, str):
            if isinstance(_block_value(b), dict) and "text" not in b and b.get("kind") not in ("text", "small", "statement", "quote", "callout", "card", "sketch"):
                raise EditRefused("this line has more than one part: send each part's words")
            b["text"] = after
            return
        if not isinstance(after, dict) or not set(after) <= set(BLOCK_KEYS):
            raise EditRefused("this line takes words for " + ", ".join(BLOCK_KEYS) + " only")
        b.update(copy.deepcopy(after))
        return
    sq = _seq(b)
    it = sq[ii]
    if isinstance(it, dict):
        if isinstance(after, dict):
            it.update({k: v for k, v in after.items() if k in ("text", "heading")})
        else:
            it["text"] = " ".join(after) if isinstance(after, list) else after
    elif isinstance(it, list):
        if isinstance(after, list):
            sq[ii] = list(after)
        elif it:
            sq[ii] = it[:-1] + [after if isinstance(after, str) else str(after)]   # a kv row's value, a table row's last cell
        else:
            sq[ii] = [after]
    else:
        sq[ii] = after.get("text", "") if isinstance(after, dict) else (" ".join(after) if isinstance(after, list) else after)


def _sibling(deck: dict, part: str, e: dict) -> str | None:
    """The item part among ``part``'s siblings that holds the version the entry was made on (the lean cut moved it up its list), when
    exactly one does."""
    sid, kind, bi, ii = parse_part(part)
    if kind != "item" or not e.get("base_sha"):
        return None
    sq = _seq(deck["slides"][sid]["blocks"][bi]) or []
    hits = [k for k, it in enumerate(sq) if k != ii and fingerprint(_item_value(it)).startswith(e["base_sha"])]
    return f"{sid}.b{bi}.i{hits[0]}" if len(hits) == 1 else None


def resolve(deck: dict, e: dict, built: bool = True) -> tuple:
    """``(the part a checked words, rewrite or slide_again entry changes, the value it holds now)``; nothing is changed. Raises StaleEdit
    when the part no longer holds the version the entry was made on, EditRefused when the deck has no such part. ``built``: False once an
    earlier entry of the log changed the part (see ``_matches``)."""
    part = e["part"]
    cur = value_of(deck, part)
    if parse_part(part)[1] == "notes":   # the notes are done as told: the page showed them with the points the layout moved there
        return part, cur
    if not _matches(cur, e, built) and cur != e.get("after"):
        moved = _sibling(deck, part, e)
        if moved is None:
            raise StaleEdit("the line changed since this edit was made, so it was not applied: your words are kept in its History; edit it again")
        part, cur = moved, value_of(deck, moved)
    return part, cur


def apply_entry(deck: dict, e: dict) -> tuple:
    """Apply one checked words, rewrite or slide_again entry to ``deck`` in place: ``(the part it changed, the value the part held)``."""
    part, cur = resolve(deck, e)
    _set(deck, part, e["after"])
    return part, cur


def _snapshot(deck: dict, part: str):
    """A copy of the object a part's stamp goes on, as built (for an undo back to the built words)."""
    s, kind, bi, ii = _where(deck, part)
    if kind == "title":
        return s.get("title")
    if kind == "notes":
        return s.get("notes")
    if kind == "slide":
        return {"title": s.get("title"), "blocks": copy.deepcopy(s.get("blocks") or [])}
    b = s["blocks"][bi]
    return copy.deepcopy(b if kind == "block" else _seq(b)[ii])


def _stamp(deck: dict, part: str, stamp: dict, built, built_value) -> None:
    """Stamp a changed part ``person``, or give an unchanged one (an undo back to the built words) its built object back."""
    try:
        s, kind, bi, ii = _where(deck, part)
    except EditRefused:   # a later slide_again took the part away: its own blocks carry the stamp
        return
    same = value_of(deck, part) == built_value
    if kind == "notes":
        if same:
            if built is None:
                s.pop("notes", None)
            else:
                s["notes"] = built
            s.pop("notes_person", None)
        else:
            s["notes_person"] = dict(stamp)
        return
    if kind == "title":
        if same:
            s.pop("title_person", None)
        else:
            s["title_person"] = dict(stamp)
        return
    if kind == "slide":
        if same:
            s["title"], s["blocks"] = built["title"], copy.deepcopy(built["blocks"])
            s.pop("title_person", None)
            return
        s["title_person"] = dict(stamp)
        for b in s.get("blocks") or []:
            b["person"] = dict(stamp)
            b.pop("human", None)
        return
    b = s["blocks"][bi]
    if kind == "block":
        if same:
            for k in BLOCK_KEYS:
                b.pop(k, None)
            b.update({k: built[k] for k in BLOCK_KEYS if k in built})
            for k in ("human", "person"):
                b.pop(k, None)
                if k in built:
                    b[k] = built[k]
            return
        b["person"] = dict(stamp)
        b.pop("human", None)   # the person filled the placeholder: it is no longer one
        return
    sq = _seq(b)
    if same:
        sq[ii] = copy.deepcopy(built)
        return
    it = sq[ii]
    if isinstance(it, dict):
        it["person"] = dict(stamp)
        it.pop("human", None)
    elif isinstance(it, str) and b.get("kind") == "bullets":
        sq[ii] = {"text": it, "person": dict(stamp)}
    else:   # a kv or table row is a list: its block carries the stamp
        b["person"] = dict(stamp)


def slide_level_entry(e) -> bool:
    """True for a whole-slide entry slide_level acts on rather than this module: a ``slide_again`` without its words (``after`` holds no
    title or blocks; the slide view's Make this slide again, whose words the model writes at the build). An undo of one is slide_level's too."""
    if not isinstance(e, dict) or e.get("op") != "slide_again":
        return False
    after = e.get("after")
    return not (isinstance(after, dict) and {"title", "blocks"} & set(after))


def _claim_for(s: dict) -> dict:
    """The title's claim (the one whose words are the title's), made when the slide has none: the refs a person attached to it go there."""
    t = str(s.get("title") or "").strip()
    for c in s.get("claims") or []:
        if isinstance(c, dict) and str(c.get("text") or "").strip() == t:
            return c
    c = {"text": t, "refs": [], "basis": "sourced"}
    s.setdefault("claims", []).append(c)
    return c


def _ref_home(deck: dict, part: str) -> dict | None:
    """The object a part's attached refs go on: a block, a dict item, a plain item's or a row's block, a title's claim; None for notes."""
    s, kind, bi, ii = _where(deck, part)
    if kind == "title":
        return _claim_for(s)
    if kind in ("block", "item"):
        b = s["blocks"][bi]
        if kind == "item":
            it = _seq(b)[ii]
            if isinstance(it, dict):
                return it
        return b
    return None


def _attach(deck: dict, part: str, refs: list) -> None:
    try:
        home = _ref_home(deck, part)
    except EditRefused:   # a later slide_again took the part away
        return
    if home is None:
        return
    have = home.get("refs") if isinstance(home.get("refs"), list) else []
    home["refs"] = have + [r for r in refs if r not in have]


def _again_in_force(edits: list) -> dict:
    """``{log index: slide id}`` of the Make this slide again entries (slide_level's) no undo in the log takes back."""
    on: dict = {}      # slide -> [(index, id)] still in force
    for i, raw in enumerate(edits):
        if slide_level_entry(raw):
            on.setdefault(str(raw.get("part") or ""), []).append((i, str(raw.get("id") or "")))
        elif isinstance(raw, dict) and raw.get("op") == "undo":
            named = str(raw.get("undoes") or "")
            for sid, got in on.items():
                if named and any(x == named for _, x in got):
                    on[sid] = [(j, x) for j, x in got if x != named]
                    break
            else:
                got = on.get(str(raw.get("part") or ""))
                if not named and got:   # an older page named none: the latest one on its slide
                    got.pop()
    return {i: sid for sid, got in on.items() for i, _ in got}


def apply(deck: dict, edits, keys: dict | None = None) -> dict:
    """Apply the log ``edits`` to ``deck`` IN PLACE, in order (the latest entry on a part wins), and stamp each part left changed.
    Never raises for an entry: one that cannot be applied is skipped and said. Returns ``{applied: [id], skipped: [{id, part, slide,
    why, quiet?}]}`` (``slide`` the slide id, or None), with ``theirs: [id]`` when the log holds whole-slide entries it left to slide_level.

    A ``quiet`` skip needs nothing from the person and is not a Needs-you line: an undo of a change that was itself not applied (there
    is nothing to undo, and the line already shows what the undo asks for), and a stale line edit a later Make this slide again on the
    same slide replaced (the later ask wins; the earlier hand edit comes back only when its line still holds the words it was made on)."""
    rep: dict = {"applied": [], "skipped": []}
    if not isinstance(edits, list) or not edits:
        return rep
    edits = rekey(edits, keys if keys is not None else slide_keys(deck))   # the slide each change was made on, wherever it is now
    again = _again_in_force(edits)
    done: dict = {}       # entry id -> (the part it changed, the value the part held before it)
    built: dict = {}      # part -> (the object as built, its value as built)
    last: dict = {}       # part -> the stamp of the last entry that changed it
    delta: dict = {}      # entry id -> (refs it attached, refs it took back)
    refs_on: dict = {}    # part -> the refs the person's entries attach, in order (net of undos)
    theirs: dict = {}     # slide_level's entry id -> its slide

    def skip(e, why, quiet=False):
        part = e.get("part") if isinstance(e, dict) else None
        m = _PART.fullmatch(str(part or ""))
        rep["skipped"].append({"id": _plain(str((e or {}).get("id") or "") if isinstance(e, dict) else "")[:80],
                               "part": _plain(part)[:80] if isinstance(part, str) else None, "slide": m.group(1) if m else None,
                               "why": _plain(str(why)), **({"quiet": True} if quiet else {})})

    for at, raw in enumerate(edits):
        if slide_level_entry(raw):   # Make this slide again: slide_level writes it with the model
            theirs[str(raw.get("id") or "")] = str(raw.get("part") or "")
            rep.setdefault("theirs", []).append(str(raw.get("id") or ""))
            continue
        if isinstance(raw, dict) and raw.get("op") == "undo" and (str(raw.get("undoes") or "") in theirs
                                                                  or (not raw.get("undoes") and str(raw.get("part") or "") in theirs.values())):
            rep.setdefault("theirs", []).append(str(raw.get("id") or ""))   # its undo is slide_level's too
            continue
        try:
            e = check_entry(raw)
        except EditRefused as ex:
            skip(raw, ex)
            continue
        if raw.get("gone"):
            skip(raw, GONE_WHY)
            continue
        if e["id"] in done:
            skip(raw, f"edit {e['id']} is in the log twice: the first one stands")
            continue
        try:
            if e["op"] == "undo":   # puts back what the part held before the entry it names, on the part that entry changed
                if e["undoes"] in {x["id"] for x in rep["skipped"]}:
                    skip(raw, "the change it undoes was not applied, so there was nothing to undo", quiet=True)
                    continue
                if e["undoes"] not in done:
                    raise EditRefused("there is nothing to undo: the edit it names was not applied")
                part, after = done[e["undoes"]]
                before = value_of(deck, part)
                if e.get("base_sha") and parse_part(part)[1] != "notes" and not fingerprint(before).startswith(e["base_sha"]):
                    raise StaleEdit("the line changed since this undo was asked for, so it was not undone")
                added, taken = delta.get(e["undoes"], ([], []))
                mine = ([r for r in taken if r not in refs_on.get(part, [])], [r for r in added if r in refs_on.get(part, [])])
            else:
                fresh = e["part"] not in built or value_of(deck, e["part"]) == built[e["part"]][1]   # still (or again) the built words
                part, before = resolve(deck, e, built=fresh)
                after = e["after"]
                mine = ([r for r in e.get("refs") or [] if r not in refs_on.get(part, [])], [])
            if part not in built:
                built[part] = (_snapshot(deck, part), before)
            _set(deck, part, after)
        except StaleEdit as ex:
            sid = parse_part(e["part"])[0] if e.get("part") else None
            if e["op"] != "undo" and any(i > at and s == sid for i, s in again.items()):
                skip(raw, "Make this slide again, asked after this change, wrote the slide again: the later ask stands", quiet=True)
            else:
                skip(raw, ex)
            continue
        except EditRefused as ex:
            skip(raw, ex)
            continue
        done[e["id"]] = (part, before)
        delta[e["id"]] = mine
        on = [r for r in refs_on.get(part, []) if r not in mine[1]] + mine[0]
        refs_on[part] = on
        last[part] = {"edit": e["id"], "at": e["at"]}
        rep["applied"].append(e["id"])
    for part, stamp in last.items():
        snap, val = built[part]
        if refs_on.get(part) and value_of(deck, part) == val:   # a source attached to words left as built: the person's line all the same
            val = object()
        _stamp(deck, part, stamp, snap, val)
        if refs_on.get(part):
            _attach(deck, part, refs_on[part])
    return rep


def needs_lines(deck: dict, rep: dict) -> list:
    """``[(slide id or None, sentence)]``: one Needs-you line per skipped entry, in the person's terms."""
    order = deck.get("order") or []
    out = []
    for x in rep.get("skipped") or []:
        if x.get("quiet"):
            continue
        sid = x.get("slide") if x.get("slide") in (deck.get("slides") or {}) else None
        where = f"Slide {order.index(sid) + 1}" if sid in order else "A slide"
        why = str(x.get("why") or "").rstrip(".")
        out.append((sid, f"{where}: a change you made was not applied ({why})."))
    return out
