"""Whole-slide actions from the Deck page's slide view (package 67): Make this slide again, and Move to appendix or Bring back.

Owner rule (2026-12-06): no keep-lock and no ask-first. Each change is the person's, logged in the document and done as told; History
can undo it. Both arrive with the document's ``review`` (the middleware forwards it whole) and the server writes the part read here
as one file (``--slide-level FILE``): ``{edits: [...], appendix: [...]}``.

* **Make this slide again** is a ``review.edits`` entry ``{id, part: "s04", op: "slide_again", before: <the slide's title when asked>,
  after, base_sha, note, by, at}``. The words come from stage e's model (Claude, ADR 0006) through ``stages._call``, so the server's
  cost cap counts the call: the slide's on-screen fields (``assemble.copy_fields``, never the title, ad copy or a placeholder) are
  written again once, with the person's note. A new field that drops or adds a number is refused (the slide keeps that field's words):
  every number on a slide traces to a source, and the sources sit on the blocks, which keep their refs. The result is kept in the
  ledger ``<stages>/slide_again.json`` ({before, after} per field) and put back over the slide on every build, after stage e (a field
  whose words changed since, because the deck was built again from other stages, is left as built: stale, never forced). A replay
  writes nothing new and says so. An ``undo`` entry on the same whole-slide part takes back the one it names (``undoes``, as every
  undo of ``review.edits`` names its entry), or, from an older page that named none, the latest one still in force. ``base_sha`` is
  not read here (the page sends none for a whole slide: its blocks after the lean cut and the repair loop are not what this step
  sees); a slide that changed is found by its title, else refused in words (CHANGED_WHY). slide_edit leaves these entries to this
  module (``slide_edit.slide_level_entry``), so they are never applied twice nor said as skipped.
* **Move to appendix** is ``review.appendix``, a list of ``{id, slide, title, to: appendix|story, by, at}``; the latest for a slide
  wins, so Bring back (``to: story``) undoes a move. A moved slide leaves the presented story and sits first behind the Appendix
  divider (one is added when the deck has none), so the PowerPoint hides it, the PDF leaves it out and the page lists it under
  Appendix (``run_state.app_deck``: ``appendix_ids``). It stays in the deck with its sources: it is not held back (``deck.reserve``
  is the ten-slide cap's data, a different thing). The cover never moves; the presented story never passes ``meta.present.limit``.

Neither ever stops a build: an entry that cannot be read or acted on is listed with why (meta.slide_again, meta.appendix_moves).
"""
from __future__ import annotations

import copy
import json
import re
from pathlib import Path

__all__ = ["request", "read", "run", "act", "apply_again", "apply_appendix", "LEDGER"]

LEDGER = "slide_again.json"
#: The longest note a Make this slide again carries.
NOTE_MAX = 600
_SID = re.compile(r"s\d{2,3}")
#: slide id -> [(before, after)] of the headline edits in this build's request; set by run() and read by _find.
_HEADS: dict = {}
_ID = re.compile(r"[A-Za-z0-9_.:-]{1,80}")
_FIELD = re.compile(r"b(\d+)(?:\.(from|to)|\.i(\d+)|\.r(\d+)\.c(\d+))?")

#: Why a move or an ask was not done, in the words the page shows.
CHANGED_WHY = "This slide changed when the deck was built again, so nothing was done. Ask again on the slide as it is now."
COVER_WHY = "The cover stays at the front of the deck."
REPLAY_WHY = "Not made again: this build reused the words already written, so nothing new was written. Ask again when the deck builder can write."
NO_FIELDS_WHY = "This slide has no words that can be written again: its words are its title, quoted copy or what only you can give."
NUMBERS_WHY = "Kept as it was: the new wording changed a figure, and every figure on a slide must keep its source."
SAME_WHY = "Kept as it was: the new wording said the same thing."


# ------------------------------------------------------------------------------------------------ the request the server writes

def request(review) -> dict:
    """From the document's ``review`` (as the middleware forwards it): what this module reads, or {} when there is nothing for it.
    ``edits`` keeps the whole-slide entries only (slide_again, and undo on a whole slide); ``appendix`` the moves."""
    from .slide_edit import slide_level_entry   # noqa: PLC0415
    rv = review if isinstance(review, dict) else {}
    edits = [e for e in rv.get("edits") or [] if isinstance(e, dict) and (slide_level_entry(e)
             or (e.get("op") == "undo" and _SID.fullmatch(str(e.get("part") or ""))))]
    moves = [m for m in rv.get("appendix") or [] if isinstance(m, dict)]
    # The page names a slide by the headline it shows, which a person's hand edit may have changed: the built deck still holds the
    # headline it was built with here (this runs before slide_edit), so both ends of each headline edit are kept to find the slide.
    heads = [{"slide": str(e["part"])[:-6], "before": str(e.get("before") or "").strip()[:300], "after": str(e.get("after") or "").strip()[:300], **_key(e)}
             for e in rv.get("edits") or [] if isinstance(e, dict) and str(e.get("part") or "").endswith(".title")
             and _SID.fullmatch(str(e["part"])[:-6]) and e.get("op") in ("words", "rewrite", "undo")
             and isinstance(e.get("before"), str) and isinstance(e.get("after"), str)]
    return {**({"edits": edits} if edits else {}), **({"appendix": moves} if moves else {}), **({"title_edits": heads} if heads else {})}


def read(path) -> dict:
    """The file the server wrote; {} for one that cannot be read (never a stopped build)."""
    try:
        v = json.loads(Path(path).read_text())
    except (OSError, ValueError, TypeError):
        return {}
    return v if isinstance(v, dict) else {}


def _plain(d: dict) -> dict:
    """``d`` with any lone surrogate in its words as '?' (a broken character the page sent): the ledger and deck.json can always be written."""
    return {k: v.encode("utf-8", "replace").decode("utf-8") if isinstance(v, str) else v for k, v in d.items()}


def _who(v) -> str:
    return str(v or "a person")[:120]


def _clean_move(m) -> dict | None:
    if not isinstance(m, dict) or not _SID.fullmatch(str(m.get("slide") or "")) or m.get("to") not in ("appendix", "story"):
        return None
    return _plain({"id": str(m.get("id") or "")[:80], "slide": m["slide"], "title": str(m.get("title") or "").strip()[:300], "to": m["to"],
            "by": _who(m.get("by")), "at": str(m.get("at") or "")[:40], **_key(m)})


def _key(e: dict) -> dict:
    """The slide's identity the page recorded with an entry (slide_edit.slide_keys), kept so the build finds the slide after a renumbering."""
    k = e.get("slide_key")
    return {"slide_key": k} if isinstance(k, str) and _ID.fullmatch(k) else {}


def _clean_edit(e) -> dict | None:
    if not isinstance(e, dict) or not _ID.fullmatch(str(e.get("id") or "")) or not _SID.fullmatch(str(e.get("part") or "")):
        return None
    if e.get("op") not in ("slide_again", "undo"):
        return None
    note = e.get("note") if isinstance(e.get("note"), str) else ""
    return _plain({"id": e["id"], "part": e["part"], "op": e["op"], "title": str(e.get("before") or "").strip()[:300] if e["op"] == "slide_again" else "",
            "note": note.strip()[:NOTE_MAX], "by": _who(e.get("by")), "at": str(e.get("at") or "")[:40],
            **({"undoes": str(e["undoes"])} if e["op"] == "undo" and _ID.fullmatch(str(e.get("undoes") or "")) else {}), **_key(e)})


# ------------------------------------------------------------------------------------------------ finding a slide again

def _find(deck: dict, sid: str, title: str) -> str | None:
    """The slide an entry names: its id when that slide still has the title it had when asked (a deck built again from the same
    stages numbers its slides the same way), else the one slide with that title; None when neither holds."""
    slides = deck.get("slides") or {}
    # a headline the person edited by hand is the same slide: the built title is one end of that edit, the title asked with the other
    same = lambda x: (str((slides.get(x) or {}).get("title") or "").strip()[:300] == title[:300]   # noqa: E731  (the page keeps 300 characters)
                      or any(title[:300] in (h[0], h[1]) and str((slides.get(x) or {}).get("title") or "").strip()[:300] in (h[0], h[1])
                             for h in _HEADS.get(x, ())))
    if sid in slides and (not title or same(sid)):
        return sid
    hits = [x for x in deck.get("order") or [] if title and same(x)]
    return hits[0] if len(hits) == 1 else None


# ------------------------------------------------------------------------------------------------ Make this slide again

def read_ledger(stages) -> dict:
    try:
        v = json.loads((Path(stages) / LEDGER).read_text())
    except (OSError, ValueError, TypeError):
        v = {}
    v = v if isinstance(v, dict) else {}
    return {"asks": dict(v.get("asks") or {})}


def write_ledger(stages, ledger: dict) -> None:
    total = round(sum(float(((a.get("usage") or {}).get("usd")) or 0) for a in ledger["asks"].values()), 4)
    Path(stages).mkdir(parents=True, exist_ok=True)   # top-level usage: run_state.spent counts it, so the cost cap does
    (Path(stages) / LEDGER).write_text(json.dumps({**ledger, "usage": {"usd": total}}, indent=1, ensure_ascii=False))


def _fields(sl: dict) -> dict:
    from .assemble import copy_fields   # noqa: PLC0415
    return dict(copy_fields(sl))


def _set(sl: dict, field: str, text: str) -> None:
    m = _FIELD.fullmatch(field)
    b = sl["blocks"][int(m.group(1))]
    if m.group(2):
        b[m.group(2)] = text
    elif m.group(3):
        it = b["items"][int(m.group(3))]
        if isinstance(it, dict):
            it["text"] = text
        else:
            it[1] = text
    elif m.group(4):
        b["rows"][int(m.group(4))][int(m.group(5))] = text
    else:
        b["text"] = text


SYSTEM = "e_slide_again.md"


def _ask_model(sl: dict, note: str, profile: dict | None) -> tuple[dict, dict]:
    from . import stages   # noqa: PLC0415
    fields = [{"id": f, "text": t} for f, t in _fields(sl).items()]
    user = f"<slide>\n{json.dumps({'title': sl.get('title'), 'type': sl.get('type'), 'fields': fields}, ensure_ascii=False)}\n</slide>"
    if note:
        user += f"\n<person_note>\n{note}\n</person_note>"
    return stages._call("e", user, stages._sysmsg(SYSTEM, "e", profile))


def _checked(before: dict, edits) -> tuple[dict, list]:
    """The model's edits kept: a field it was given, text, and the same numbers as before (none dropped, none added)."""
    from .refs import numbers_in   # noqa: PLC0415
    after, refused = {}, []
    for e in edits if isinstance(edits, list) else []:
        f, t = (e.get("field"), str(e.get("text") or "").strip()) if isinstance(e, dict) else (None, "")
        if f not in before or not t or t == before[f]:
            continue
        if numbers_in(t) != numbers_in(before[f]):
            refused.append(f)
            continue
        after[f] = t
    return after, refused


def act(stages, deck: dict, edits: list, live: bool, profile: dict | None = None) -> dict:
    """Write again each slide asked for that the ledger has not handled yet, once (live only). Returns ``{handled, notices}``."""
    ledger = read_ledger(stages)
    out = {"handled": [], "notices": []}
    for e in edits:
        if e["op"] != "slide_again" or e["id"] in ledger["asks"]:
            continue
        rec = {"part": e["part"], "slide": e["title"], "note": e["note"], "by": e["by"], "at": e["at"], "before": {}, "after": {}}
        sid = _find(deck, e["part"], e["title"])
        if sid is None:
            rec.update(status="refused", message=CHANGED_WHY)
        elif not live:
            rec.update(status="refused", message=REPLAY_WHY)
        else:
            sl = deck["slides"][sid]
            before = _fields(sl)
            if not before:
                rec.update(status="refused", message=NO_FIELDS_WHY)
            else:
                obj, usage = _ask_model(sl, e["note"], profile)
                after, bad = _checked(before, (obj or {}).get("edits"))
                rec.update(slide=str(sl.get("title") or ""), usage=usage, before={f: before[f] for f in after}, after=after)
                if after:
                    rec.update(status="done", message="Written again" + (f"; {len(bad)} line kept as it was: its figure must keep its source" if bad else ""))
                else:
                    rec.update(status="refused", message=NUMBERS_WHY if bad else SAME_WHY)
        ledger["asks"][e["id"]] = rec
        out["handled"].append(e["id"])
        if rec["status"] == "refused":
            out["notices"].append(rec["message"])
    if out["handled"]:
        write_ledger(stages, ledger)
    return out


def apply_again(deck: dict, edits: list, stages) -> list:
    """Put each Make this slide again still in force back over its slide, in the order asked (an undo takes back the latest one on its
    slide). Returns the page's record, one per ask: ``{id, slide, title, status, message, note, by, at, before, after, applied, undone}``."""
    asks = read_ledger(stages)["asks"]
    live_on: dict = {}
    undone = set()
    for e in edits:
        if e["op"] == "slide_again":
            live_on.setdefault(e["part"], []).append(e["id"])
        elif e["op"] == "undo" and e.get("undoes"):   # the one it names (the page undoes a slide made again, never an undo), on whichever
            for on in live_on.values():                # slide id it was asked under (an older ask has no slide_key: its slide may have moved)
                if e["undoes"] in on:
                    on.remove(e["undoes"])
                    undone.add(e["undoes"])
                    break
        elif e["op"] == "undo" and live_on.get(e["part"]):
            undone.add(live_on[e["part"]].pop())
    out = []
    for e in edits:
        if e["op"] != "slide_again":
            continue
        rec = asks.get(e["id"])
        row = {"id": e["id"], "slide": e["part"], "title": e["title"], "note": e["note"], "by": e["by"], "at": e["at"], "undone": e["id"] in undone}
        if not isinstance(rec, dict):
            out.append({**row, "status": "waiting", "message": "Waits for the next build", "applied": 0})
            continue
        row.update(status=rec.get("status"), message=rec.get("message", ""), before=dict(rec.get("before") or {}), after=dict(rec.get("after") or {}))
        n = 0
        if rec.get("status") == "done" and not row["undone"]:
            sid = _find(deck, e["part"], str(rec.get("slide") or e["title"]))
            if sid:
                row["slide"] = sid
                now = _fields(deck["slides"][sid])
                for f, t in row["after"].items():
                    if now.get(f) == row["before"].get(f):
                        _set(deck["slides"][sid], f, t)
                        n += 1
                if row["after"] and not n:
                    row["message"] = CHANGED_WHY
        out.append({**row, "applied": n})
    return out


# ------------------------------------------------------------------------------------------------ Move to appendix

def _divider() -> dict:
    from .assemble import _slide   # noqa: PLC0415
    return _slide("appendix", "Appendix", [{"kind": "text", "text": "Backup for questions: everything this presentation rests on."}], status="from_source")


def apply_appendix(deck: dict, moves: list) -> dict:
    """Move each slide whose latest entry is ``appendix`` from the presented story to the front of the appendix, in the story's order.
    Returns ``{moved: [{slide, title, by, at}], back: [...], refused: [{slide, title, why}]}``; the deck's order and meta.present follow."""
    from .validate import presented   # noqa: PLC0415
    latest: dict = {}
    seen_out: set = set()
    for m in moves:
        key = m["title"] or m["slide"]
        if m["to"] == "appendix":
            seen_out.add(key)
        latest[key] = m
    shown = presented(deck)
    out = {"moved": [], "back": [], "refused": []}
    go = []
    for key, m in latest.items():
        sid = _find(deck, m["slide"], m["title"])
        if m["to"] == "story":
            if key in seen_out:
                out["back"].append({"slide": sid or m["slide"], "title": m["title"], "by": m["by"], "at": m["at"]})
            continue
        if sid is None:
            out["refused"].append({"slide": m["slide"], "title": m["title"], "why": CHANGED_WHY})
        elif sid not in shown:
            continue   # behind the divider already
        elif deck["slides"][sid].get("type") == "title":
            out["refused"].append({"slide": sid, "title": m["title"], "why": COVER_WHY})
        else:
            go.append((sid, m))
    cap = (deck.get("meta") or {}).get("present") if isinstance((deck.get("meta") or {}).get("present"), dict) else None
    limit = cap.get("limit") if cap else None
    if limit and len(shown) - len(go) > limit:   # a slide brought back would take the story past its limit: it stays in the appendix
        from .assemble import at_limit_why   # noqa: PLC0415
        for b in reversed(list(out["back"])):
            if len(shown) - len(go) <= limit:
                break
            sid = _find(deck, b["slide"], b["title"])
            if sid in shown and deck["slides"][sid].get("type") != "title":
                go.append((sid, b))
                out["back"].remove(b)
                out["refused"].append({"slide": sid, "title": b["title"], "why": at_limit_why(limit, cap.get("limit_source")) + ": move another slide to the appendix first"})
    if go:
        ids = {sid for sid, _ in go}
        order = [x for x in deck["order"] if x not in ids]
        rest = [x for x in shown if x not in ids]
        cut = len(rest)
        if not (cut < len(order) and (deck["slides"].get(order[cut]) or {}).get("type") == "appendix"):
            n = 1 + max([int(x[1:]) for x in deck["slides"] if re.fullmatch(r"s\d+", x)] or [0])
            did = f"s{n:02d}"
            deck["slides"][did] = _divider()
            order.insert(cut, did)
        moved = [x for x in shown if x in ids]   # in the story's order
        deck["order"] = order[:cut + 1] + moved + order[cut + 1:]
        by = {sid: m for sid, m in go}
        out["moved"] = [{"slide": sid, "title": str(deck["slides"][sid].get("title") or ""), "by": by[sid]["by"], "at": by[sid]["at"]} for sid in moved]
        if cap is not None:
            cap["presented"] = len(presented(deck))
    return out


# ------------------------------------------------------------------------------------------------ the build's one call

def run(path, deck: dict, stages, live: bool, profile: dict | None = None) -> dict:
    """Both actions on a built deck, after stage e: Make this slide again first (it finds slides in the story's order), then the moves.
    Records what happened on the deck (meta.slide_again, meta.appendix_moves) for the page. Returns the report's line."""
    req = read(path)
    _HEADS.clear()
    from .slide_edit import rekey, slide_keys   # noqa: PLC0415
    keys = ((deck.get("meta") or {}).get("slide_keys")) or slide_keys(deck)   # Move out, Make this slide, Bring back renumber the slides
    req = {**req, "title_edits": rekey(req.get("title_edits"), keys, "slide"), "edits": rekey(req.get("edits"), keys), "appendix": rekey(req.get("appendix"), keys, "slide")}
    for h in req.get("title_edits") or []:
        if isinstance(h, dict) and _SID.fullmatch(str(h.get("slide") or "")):
            _HEADS.setdefault(h["slide"], []).append((str(h.get("before") or "")[:300], str(h.get("after") or "")[:300]))
    edits = [x for x in (_clean_edit(e) for e in req.get("edits") or []) if x]
    moves = [x for x in (_clean_move(m) for m in req.get("appendix") or []) if x]
    rep: dict = {}
    if edits:
        acted = act(stages, deck, edits, live, profile)
        rows = apply_again(deck, edits, stages)
        deck["meta"]["slide_again"] = copy.deepcopy(rows)
        rep["again"] = {"handled": acted["handled"], "applied": sum(r["applied"] for r in rows), "notices": acted["notices"]}
    if moves:
        got = apply_appendix(deck, moves)
        deck["meta"]["appendix_moves"] = got
        rep["appendix"] = {k: len(v) for k, v in got.items()}
    return rep
