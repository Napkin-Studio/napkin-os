"""The lean word limit as a hard rule on presented slides (owner decision 10, 2026-12-05). No model, no network.

The lean caps (spec.lean_budget: a type's body, block and title words) are checked by validate.lean_findings: on a presented slide of a
lean deck they are errors. Three things meet them, in this order, and none of them is a parallel loop:

1. stage e (stages.copy, ``lean``): the copy chief is given the lean body cap as the slide's budget, so its cuts come first;
2. the layout plan's density step moves points to the notes up to the same cap, and the repair loop (repair.py) takes the lean errors as
   major issues (its free rungs, and its paid shorten rung when the person chose text mode condense);
3. ``trim`` (here): what is still over after them is shortened in code by cutting whole bullets from the end of a list. A bullet that holds a
   number, cites a source, is a placeholder, or carries a mandated message's line or a chain phrase is never cut, a list never empties, and no
   word is invented: each cut bullet is kept, word for word, in the slide's speaker notes.

A slide that still cannot meet its caps is not a failure: ``sync_needs`` puts one line on ``meta.needs_you`` ("Slide 7 is too long: ...").
"""
from __future__ import annotations

import re

from . import spec, validate
from .refs import numbers_in

#: The speaker-notes label over the bullets ``trim`` took off a slide (their words, verbatim, one per line).
CUT_LABEL = "Cut from the slide for length (said in full here):"
#: The needs_you item's ``check``: one per slide, replaced on every sync.
NEEDS_CHECK = "lean_cap"
#: Slide types whose points stay on the slide whatever their length (layouts.NEVER_MOVE_TYPES, plus the functional slides).
_KEEP_TYPES = ("title", "close", "next_step", "appendix")


def _never_move() -> tuple:
    from . import layouts   # noqa: PLC0415
    return tuple(layouts.NEVER_MOVE_TYPES) + _KEEP_TYPES


def _item_text(it) -> str:
    if isinstance(it, dict):
        return str(it.get("text") or f"{it.get('value', '')} {it.get('label', '')}".strip())
    if isinstance(it, list):
        return " ".join(str(x) for x in it)
    return str(it or "")


def carriers(deck: dict) -> list:
    """The phrases a cut must never take off a slide, in spec.norm_text form: each mandated message's line parts (spec.message_parts, so
    message_carried stays true) and the chain's quoted phrases (meta.chain)."""
    out = []
    for m in deck.get("messages") or []:
        if isinstance(m, dict):
            out += spec.message_parts(m.get("line", ""))
    chain = (deck.get("meta") or {}).get("chain")
    if isinstance(chain, dict):
        out += [spec.norm_text(v) for v in chain.values() if isinstance(v, str) and len(v.split()) >= 3]
    return [x for x in out if x]


def protected(item, block: dict, keep: list) -> bool:
    """True when a bullet may not be cut: it holds a number, it (or its list) cites a source or is marked sourced, it is a placeholder or
    an agency note, a person's own words (``person``, slide_edit), or it carries one of ``keep`` (carriers)."""
    if block.get("refs") or block.get("basis") == "sourced" or block.get("human") or block.get("internal") or block.get("evidence") or block.get("person"):
        return True
    if isinstance(item, dict) and (item.get("refs") or item.get("basis") == "sourced" or item.get("human") or item.get("internal") or item.get("person")):
        return True
    text = _item_text(item)
    if numbers_in(text):
        return True
    norm = f" {spec.norm_text(text)} "
    return any(f" {k} " in norm for k in keep)


def trim(base_deck: dict, planned: dict, profile: dict | None = None, text_mode: str | None = None) -> list:
    """Cut whole bullets, from the end of each list, off the presented slides of ``planned`` (the deck as the layout plan left it) that are
    still over their lean body cap (or hold one bullet over the block cap), IN PLACE on ``base_deck`` (the plan's input: the caller plans again). Only the bullets the plan
    left on the slide are read; a protected bullet is skipped (``protected``) and a list keeps at least one. Each cut bullet goes to the
    slide's speaker notes under CUT_LABEL. Nothing is cut on a deck the lean caps do not hold, under text mode preserve (the person keeps
    their words), on a pinned slide or on a slide type whose points never move. Returns ``[{slide, block, item, text, words}]``."""
    if not validate.lean_on(planned) or text_mode == "preserve":
        return []
    keep, cuts = carriers(planned), []
    never = _never_move()
    for sid in validate.presented(planned):
        sl = planned["slides"][sid]
        base = base_deck["slides"].get(sid)
        if base is None or sl["type"] in never or sl.get("pinned") or base.get("pinned"):
            continue
        caps = spec.lean_budget(sl["type"], profile)
        w = validate.words(sl)
        runs = {bi: validate._longest_run(sl, bi) for bi in range(len(sl.get("blocks") or []))}
        if w <= caps["body"] and all(n <= caps["block"] for n in runs.values()):
            continue
        moved = spec.moved_map(sl)
        gone = []
        for bi in reversed(range(len(base["blocks"]))):
            b = base["blocks"][bi]
            if b.get("kind") not in ("bullets", "kv") or (bi in moved and moved[bi] is None):
                continue
            off = moved.get(bi) or set()
            on = [ii for ii in range(len(b.get("items") or [])) if ii not in off]
            for ii in list(reversed(on)):
                if len(on) <= 1:
                    break
                it = b["items"][ii]
                n = len(_item_text(it).split())
                if (w <= caps["body"] and n <= caps["block"]) or protected(it, b, keep):   # cut only while the slide, or this bullet, is over
                    continue
                w -= n
                on.remove(ii)
                gone.append((bi, ii, _item_text(it), n))
        if not gone:
            continue
        for bi, ii, _t, _n in sorted(gone, key=lambda g: (g[0], g[1]), reverse=True):
            del base["blocks"][bi]["items"][ii]
        lines = [f"- {t}" for bi, ii, t, _n in sorted(gone, key=lambda g: (g[0], g[1]))]
        notes = str(base.get("notes") or "").rstrip()
        base["notes"] = (notes + "\n\n" if notes else "") + CUT_LABEL + "\n" + "\n".join(lines)
        cuts += [{"slide": sid, "block": bi, "item": ii, "text": t, "words": n} for bi, ii, t, n in sorted(gone, key=lambda g: (g[0], g[1]))]
    return cuts


def _type_name(t: str) -> str:
    name = str(t).replace("_", " ")
    return ("an " if name[:1] in "aeiou" else "a ") + name + " slide"


def too_long(deck: dict, findings: list, profile: dict | None = None) -> list:
    """``[(slide id, sentence)]`` for each presented slide that still has a lean ERROR in ``findings``: what is over, in words."""
    bad = {}
    for f in findings:
        if isinstance(f, dict) and f.get("check") in validate.LEAN_CHECKS and f.get("level") == "error" and f.get("slide") in deck["slides"]:
            bad.setdefault(f["slide"], set()).add(f["check"])
    out = []
    order = deck["order"]
    for sid in [x for x in order if x in bad]:
        sl = deck["slides"][sid]
        caps = spec.lean_budget(sl["type"], profile)
        parts = []
        if "lean_words" in bad[sid]:
            parts.append(f"{validate.words(sl)} words on screen, where {_type_name(sl['type'])} holds {caps['body']}")
        if "paragraph" in bad[sid]:
            top = max(validate._longest_run(sl, bi) for bi in range(len(sl.get("blocks") or [])))
            parts.append(f"one passage runs to {top} words, where the limit is {caps['block']}")
        if "title_words" in bad[sid]:
            parts.append(f"a {len(str(sl.get('title') or '').split())}-word headline, where the limit is {caps['title']}")
        out.append((sid, f"Slide {order.index(sid) + 1} is too long: " + "; ".join(parts) + ". Cut it or split it before it is presented."))
    return out


def sync_needs(deck: dict, findings: list, profile: dict | None = None) -> bool:
    """Make ``meta.needs_you``'s 'too long' lines this deck's: drop the earlier ones, then one per presented slide still over its lean caps
    (``too_long``). Returns True when the list changed."""
    from .pitch_ready import add_needs   # noqa: PLC0415
    meta = deck.setdefault("meta", {})
    before = list(meta.get("needs_you") or [])
    kept = [x for x in before if not (isinstance(x, dict) and x.get("check") == NEEDS_CHECK)]
    if kept or "needs_you" in meta:
        meta["needs_you"] = kept
    for sid, text in too_long(deck, findings, profile):
        add_needs(deck, "check", text, sid, check=NEEDS_CHECK)
    if not meta.get("needs_you") and not before:
        meta.pop("needs_you", None)
    return meta.get("needs_you", []) != before


# ---------------------------------------------------------------------------------------------------- the word budget, in code (UAT 2026-12-10)
#: The speaker-notes label over a headline ``fit`` shortened (the full headline, verbatim).
TITLE_LABEL = "Headline in full (shortened on the slide for length):"
_SENT = re.compile(r"(?<=[.!?])\s+")
_TAIL = re.compile(r"\s+\(|[:;]\s+|\s+[—–]\s+")
_SPLIT_KINDS = ("text", "small", "callout", "card")
#: Slide types whose table is a set read whole (the routes, the competitors, the buyer's criteria): no row leaves it for length.
_WHOLE_TABLES = ("territory", "territory_choice", "competition", "scoring", "routes")
#: Slide types whose headline ``fit`` never shortens: the cover (the client and the project) and the functional ends.
_TITLE_KEEP = ("title", "close", "appendix")


def title_tail(title: str, cap: int, keep: list | None = None) -> tuple | None:
    """``(head, tail)`` when a headline over ``cap`` words ends in a caveat that can leave it: a bracket, or the words after its first colon,
    semicolon or dash, so the head alone is 1 to ``cap`` words. None when there is no such tail, or the tail holds a number or a mandated
    message's line (those stay). No word is changed: the head is the title's own opening, the tail goes to the notes with the full title."""
    t = str(title or "").strip()
    if len(t.split()) <= cap:
        return None
    m = _TAIL.search(t)
    if not m:
        return None
    head, tail = t[:m.start()].rstrip(" ,"), t[m.start():].strip()
    norm = f" {spec.norm_text(tail)} "
    if not 1 <= len(head.split()) <= cap or numbers_in(tail) or any(f" {k} " in norm for k in keep or []):
        return None
    return head, tail


#: A headline's clause break when it has no caveat (``title_tail``): the words after its last comma that leaves a head within the cap.
_COMMA = re.compile(r",\s+")
#: An execution headline is a channel (assemble.channel_caveat): where it has no caveat or comma, its place ('at the sink and basin',
#: 'in the bathroom') is the part that can leave it, so the head is the channel's own name.
_PLACE = re.compile(r"\s+(?:at|in|on|by|for|with|across|during|inside|around|near)\s+", re.I)


def title_cut(title: str, cap: int, keep: list | None = None, slide_type: str | None = None) -> tuple | None:
    """``(head, tail, stays)`` for a headline over ``cap`` words (UAT 2026-12-10: titles 18/10, 19/16, 8/6): its caveat (``title_tail``),
    else the clause after its last comma that leaves a head of 2 to ``cap`` words, else (an execution's channel only) its place phrase.
    ``stays`` is True when the tail carries a mandated message's line or a chain phrase (``keep``): it is then said on the slide, under the
    headline, never cut. None when there is no such break, the tail holds a number (a figure stays in the headline) or the headline is an
    unresolved line. No word is changed."""
    t = str(title or "").strip()
    if len(t.split()) <= cap or spec.unresolved_line(t):
        return None
    tt = title_tail(t, cap, keep)
    if tt:
        return tt[0], tt[1], False
    cands = []
    m = _TAIL.search(t)
    if m:
        cands.append(m)
    cands += list(reversed(list(_COMMA.finditer(t))))
    if slide_type == "execution":
        cands += list(_PLACE.finditer(t))
    for m in cands:
        head, tail = t[:m.start()].rstrip(" ,;:"), t[m.start():].strip(" ,;:")
        if not 2 <= len(head.split()) <= cap or not tail or numbers_in(tail):
            continue
        norm = f" {spec.norm_text(tail)} "
        return head, tail, any(f" {k} " in norm for k in keep or [])
    return None


#: Where a cited point may be split: the claim before the break keeps the source mark on the slide, the reasoning after it goes to the
#: notes ('The target is set per household, so each home's change is the unit that counts.').
_CLAUSE = re.compile(r",\s+(?=(?:so|which|because|meaning|and so|so that)\b)|;\s+|\s+[—–]\s+")


def _clause_split(text: str, keep: list) -> tuple | None:
    """``(head, tail)`` of a cited point at its first clause break (``_CLAUSE``) when the head is 3 words or more and the tail holds no
    number and no mandated message's line or chain phrase. The head ends with the point's own full stop when it had one."""
    m = _CLAUSE.search(text)
    if not m:
        return None
    head, tail = text[:m.start()].rstrip(" ,;"), text[m.end():].strip()
    norm = f" {spec.norm_text(tail)} "
    if len(head.split()) < 3 or not tail or numbers_in(tail) or any(f" {k} " in norm for k in keep):
        return None
    end = text.rstrip()[-1:] if text.rstrip()[-1:] in ".!?" else ""
    return head + end, tail


def _sourced(b: dict, it=None) -> bool:
    return bool(b.get("refs") or b.get("basis") == "sourced" or (isinstance(it, dict) and (it.get("refs") or it.get("basis") == "sourced")))


def _sentences(text: str) -> list:
    """``[(start, end)]`` of each sentence of ``text`` (split after . ! or ?), so a kept prefix is the text's own characters."""
    out, at = [], 0
    for m in _SENT.finditer(text):
        out.append((at, m.start()))
        at = m.end()
    out.append((at, len(text)))
    return [(a, b) for a, b in out if text[a:b].strip()]


def _persons_title(deck: dict, sl: dict) -> bool:
    """G1 UAT (2026-12-11): a headline in the person's own words (a beat or proposition they wrote at gate 1, an idea line at gate 3:
    meta.storyline.yours, or a title they typed on the slide) is never shortened: 'Every home can save in summer, starting with the
    garden hose' lost its second half."""
    yours = ((deck.get("meta") or {}).get("storyline") or {}).get("yours") or []
    return bool(sl.get("title_person")) or str(sl.get("title") or "").strip() in {str(t).strip() for t in yours}


def fit(base_deck: dict, planned: dict, profile: dict | None = None, text_mode: str | None = None) -> list:
    """UAT 2026-12-10 (tender slide 6 at 94 words against 60, an execution headline at 12 words against 6): bring each presented slide
    within its word budget in code, no model. The target is the lean body cap on a lean deck (``validate.lean_on``), else the type's word
    budget (``budget`` on a written answer). What is moved, from the end of the slide back, while the slide is still over:

    * a plain text block's last sentences (its first always stays);
    * a list's last bullets (``trim``'s rule: a list keeps one);
    * a table's last rows (the header and the first row stay).

    Never moved: a block or point that cites a source or is marked sourced (a fact keeps its source mark beside it, and a figure is
    never left without what backs it), a number, a placeholder, an agency note, a person's own words, a mandated message's line or a chain
    phrase. On a lean deck every headline over its cap but the cover's is shortened (``title_cut``: its caveat, its last clause, an
    execution's place; a message line or chain phrase stays on the slide under it); a slide still over then loses its cited points'
    reasoning and its last plain rows to the notes (``_fit_more``). Everything moved is kept word for word in the slide's
    speaker notes. Same exclusions as ``trim``: text mode preserve, a pinned slide, a slide type whose points never move. IN PLACE on
    ``base_deck``; the caller plans again. Returns ``[{slide, block, item, text, words}]`` (``block`` None for a headline)."""
    if text_mode == "preserve":
        return []
    lean = validate.lean_on(planned)
    keep, out = carriers(planned), []
    never = _never_move()
    for sid in validate.presented(planned):
        sl = planned["slides"][sid]
        base = base_deck["slides"].get(sid)
        if base is None or sl.get("pinned") or base.get("pinned") or sl["type"] not in spec.SLIDE_TYPES:
            continue
        gone, notes_add = [], []
        if lean and sl["type"] not in _TITLE_KEEP and not _persons_title(base_deck, base):   # every slide's headline (UAT 2026-12-10), its body only where points may move
            tt = title_cut(base.get("title"), spec.lean_budget(sl["type"], profile)["title"], keep, sl["type"])
            if tt:
                notes_add.append(f"{TITLE_LABEL} {base['title']}")
                for v in (base_deck.get("fit") or {}).get("verdicts") or []:   # the judge's verdict stays with the headline it read
                    if isinstance(v, dict) and v.get("title") == base["title"]:
                        v["title"], v["shortened_from"] = tt[0], base["title"]
                base["title"] = tt[0]
                if tt[2]:   # a message line or chain phrase is never cut: it is said on the slide, under the headline (planned again first)
                    line = tt[1][:1].upper() + tt[1][1:]
                    base["blocks"] = [{"kind": "text", "text": line, "title_tail": True}] + list(base.get("blocks") or [])
                    out.append({"slide": sid, "block": 0, "item": None, "text": line, "words": 0})
                    notes = str(base.get("notes") or "").rstrip()
                    base["notes"] = (notes + "\n\n" if notes else "") + notes_add[0]
                    continue
                out.append({"slide": sid, "block": None, "item": None, "text": tt[1], "words": len(tt[1].split())})
        held = [bi for bi, b in enumerate(base.get("blocks") or []) if b.get("fit_aside") is True and spec.moved_map(sl).get(bi, ()) is not None]
        for bi in held:   # an aside the plan kept on the slide (its hole gate): a list again, its rows moved as before, shortened next pass
            b = base["blocks"][bi]
            b.pop("aside", None)
            b["fit_aside"] = "kept"
            out.append({"slide": sid, "block": bi, "item": None, "text": "", "words": 0})
        if sl["type"] in never or held:
            if notes_add:
                notes = str(base.get("notes") or "").rstrip()
                base["notes"] = (notes + "\n\n" if notes else "") + "\n\n".join(notes_add)
            continue
        budget = sl.get("budget") or spec.SLIDE_TYPES[sl["type"]]["words"]
        rk = validate._kept_route_line(sl) if lean else None   # counted as lean_findings counts: the recommended route's own line is the route
        w = validate.words(sl)
        target = min(budget, spec.lean_budget(sl["type"], profile)["body"] + (rk[2] if rk else 0)) if lean else budget
        moved = spec.moved_map(sl)
        texts: dict = {}
        for bi in reversed(range(len(base.get("blocks") or []))):
            if w <= target:
                break
            b, pb = base["blocks"][bi], (sl.get("blocks") or [])[bi] if bi < len(sl.get("blocks") or []) else None
            if pb is None or (bi in moved and moved[bi] is None) or b.get("kind") == "copy":
                continue
            one_row = b.get("kind") == "kv" and len(b.get("items") or []) == 1
            if b.get("aside") in _SHORT_ASIDES and (one_row or b.get("kind") in _SPLIT_KINDS) and (b.get("refs") or numbers_in(_block_words(b))) \
                    and not (b.get("human") or b.get("internal") or b.get("person") or moved.get(bi)):
                w = _aside_cut(b, bi, w, target, keep, texts, gone)   # UAT G6 112: an aside the plan kept on the slide (its hole gate)
                continue
            if b.get("refs") or b.get("basis") == "sourced" or b.get("human") or b.get("internal") or b.get("evidence") or b.get("person"):
                continue   # a cited block keeps its words with its source mark
            kind = b.get("kind")
            if kind in _SPLIT_KINDS and isinstance(b.get("text"), str):
                text = b["text"]
                sents = _sentences(text)
                cut_at = len(sents)
                for si in reversed(range(1, len(sents))):
                    if w <= target:
                        break
                    s_ = text[sents[si][0]:sents[si][1]]
                    if protected(s_, {}, keep):
                        break   # a later sentence never leaves past one that stays: the text keeps its order
                    w -= len(s_.split())
                    cut_at = si
                if cut_at < len(sents):
                    tail = text[sents[cut_at][0]:].strip()
                    texts[bi] = text[:sents[cut_at - 1][1]].rstrip()
                    gone.append((bi, None, tail, len(tail.split())))
            elif kind in ("bullets", "kv", "steps"):
                off = moved.get(bi) or set()
                on = [ii for ii in range(len(b.get("items") or [])) if ii not in off]
                for ii in list(reversed(on)):
                    if w <= target or len(on) <= 1:
                        break
                    it = b["items"][ii]
                    if protected(it, b, keep):
                        continue
                    n = len(_item_text(it).split())
                    w -= n
                    on.remove(ii)
                    gone.append((bi, ii, _item_text(it), n))
            elif kind == "table" and sl["type"] not in _WHOLE_TABLES:
                rows = b.get("rows") or []
                for ri in reversed(range(2, len(rows))):
                    if w <= target:
                        break
                    t_ = " | ".join(str(x) for x in rows[ri])
                    if protected(t_, {}, keep):
                        break
                    w -= sum(len(str(x).split()) for x in rows[ri])
                    gone.append((bi, ("row", ri), t_, len(t_.split())))
        if w > target and not gone:   # still over with every plain point gone: the cited points' reasoning, then a list as an aside
            w = _fit_more(base, sl, moved, w, target, keep, lean, gone, out, sid)
        for bi, ii, _t, _n in sorted(gone, key=lambda g: (g[0], -1 if g[1] is None else g[1][1] if isinstance(g[1], tuple) else g[1]), reverse=True):
            if isinstance(ii, str):
                continue   # a split point: already shortened in place
            if ii is None:
                base["blocks"][bi]["text"] = texts[bi]
            elif isinstance(ii, tuple):
                del base["blocks"][bi]["rows"][ii[1]]
            else:
                del base["blocks"][bi]["items"][ii]
        order_ = sorted(gone, key=lambda g: (g[0], -1 if g[1] is None else g[1][1] if isinstance(g[1], tuple) else int(str(g[1]).split(":")[-1]) if isinstance(g[1], str) else g[1]))
        if order_:
            notes_add.append(CUT_LABEL + "\n" + "\n".join(f"- {t}" for _bi, _ii, t, _n in order_))
        if notes_add:
            notes = str(base.get("notes") or "").rstrip()
            base["notes"] = (notes + "\n\n" if notes else "") + "\n\n".join(notes_add)
        out += [{"slide": sid, "block": bi, "item": ii[1] if isinstance(ii, tuple) else int(ii.split(":")[-1]) if isinstance(ii, str) else ii, "text": t, "words": n}
                for bi, ii, t, n in order_]
    return out


#: The asides fit shortens when the plan kept them on the slide: the reasoning and the background, never the evidence (a fact's backing).
_SHORT_ASIDES = ("why", "background", "also")


def _block_words(b: dict) -> str:
    return str(b.get("text") or "") + " " + " ".join(_item_text(it) for it in b.get("items") or [])


def _aside_cut(b: dict, bi: int, w: int, target: int, keep: list, texts: dict, gone: list) -> int:
    """UAT G6 112 (a tender's real question at 56 words against 40, its idea at 103 against 60, both with notes that held no moved
    words; fit's own rules skip a cited block and stop at a sentence with a figure; ``fit`` calls this only for such an aside: a text
    one or a one-row kv that cites a source or holds a figure, any other aside keeps today's rules): an aside is the slide's supporting material, which the plan says in the notes whole, but the plan keeps it on the slide when
    moving it would open a hole. On a slide still over, such an aside keeps its first sentence and the rest goes to the notes word for
    word, from the end back, sentences with their figures whole (the aside's refs stay with what is kept; no figure is left on the slide
    without its backing). A sentence that carries a mandated message's line or a chain phrase stops the cut. A plain text aside is
    recorded as ``(block, None, tail, n)`` (``texts`` holds what stays); a one-row kv aside is shortened in place, ``(block, 'split:0', ...)``.
    Returns the words left on the slide."""
    if isinstance(b.get("text"), str) and b.get("kind") in _SPLIT_KINDS:
        text, row = b["text"], None
    elif b.get("kind") == "kv" and len(b.get("items") or []) == 1 and isinstance(b["items"][0], list) and len(b["items"][0]) == 2:
        text, row = str(b["items"][0][1]), b["items"][0]
    else:
        return w
    sents = _sentences(text)
    cut_at = len(sents)
    for si in reversed(range(1, len(sents))):
        if w <= target:
            break
        s_ = text[sents[si][0]:sents[si][1]]
        norm = f" {spec.norm_text(s_)} "
        if any(f" {k} " in norm for k in keep):
            break
        w -= len(s_.split())
        cut_at = si
    if cut_at == len(sents):
        return w
    tail, head = text[sents[cut_at][0]:].strip(), text[:sents[cut_at - 1][1]].rstrip()
    if row is None:
        texts[bi] = head
        gone.append((bi, None, tail, len(tail.split())))
    else:
        row[1] = head
        gone.append((bi, "split:0", tail, len(tail.split())))
    return w


def _fit_more(base: dict, sl: dict, moved: dict, w: int, target: int, keep: list, lean: bool, gone: list, out: list, sid: str) -> int:
    """``fit``'s second step on a slide still over with nothing plain left to move (UAT 2026-12-10: a proposition at 72 words against 35,
    all of it cited; routes at 62 against 30, each list down to its one kept row). From the end of the slide back, while it is still over:

    * on a lean deck, a plain list down to its one row becomes an aside (``why``), so the plan says it in the notes whole, under its heading,
      when the slide keeps a block of its own and no hole is left (layouts.plan's gate decides; a later pass shortens it if it stays);
    * a point that cites a source keeps its claim and its source mark on the slide; the reasoning after its first clause break
      (``_clause_split``: ', so ...', ', which ...', a dash or a semicolon) goes to the notes;
    * a plain point keeps its first sentence; the rest goes to the notes.

    Each shortened point is recorded in ``gone`` as ``(block, 'split:item', moved words, n)``, shortened IN PLACE; an aside in ``out``."""
    asides: set = set()
    from . import less_text   # noqa: PLC0415
    for bi in reversed(range(len(base.get("blocks") or [])) if lean else []):
        if w <= target:
            break
        b = base["blocks"][bi]
        if (bi in moved and moved[bi] is None) or b.get("kind") not in ("bullets", "kv") or less_text.is_aside(b) or b.get("fit_aside") or _sourced(b) \
                or b.get("human") or b.get("internal") or b.get("evidence") or b.get("person") \
                or any(isinstance(it, dict) and (_sourced({}, it) or it.get("human") or it.get("person")) for it in b.get("items") or []):
            continue
        off = moved.get(bi) or set()
        on = [ii for ii in range(len(b.get("items") or [])) if ii not in off]
        if len(on) != 1 or any(protected(b["items"][ii], b, keep) for ii in on):
            continue
        b["aside"], b["fit_aside"] = "why", True
        asides.add(bi)
        n = len(_item_text(b["items"][on[0]]).split())
        out.append({"slide": sid, "block": bi, "item": None, "text": "(aside) " + _item_text(b["items"][on[0]]), "words": n})
        w -= n
    for bi in reversed(range(len(base.get("blocks") or []))):
        if w <= target:
            break
        b = base["blocks"][bi]
        if bi in asides or (bi in moved and moved[bi] is None) or b.get("kind") not in ("bullets", "kv") or b.get("human") or b.get("internal") or b.get("evidence") or b.get("person"):
            continue
        off = moved.get(bi) or set()
        on = [ii for ii in range(len(b.get("items") or [])) if ii not in off]
        for ii in reversed(on):
            if w <= target:
                break
            it = b["items"][ii]
            if isinstance(it, dict) and (it.get("human") or it.get("person") or it.get("internal")):
                continue
            text = str(it[1]) if isinstance(it, list) and len(it) == 2 else _item_text(it)
            if _sourced(b, it):
                cut = _clause_split(text, keep)
            elif protected(text, {}, keep):
                cut = None
            else:
                sents = _sentences(text)
                cut = (text[:sents[0][1]].rstrip(), text[sents[1][0]:].strip()) if len(sents) > 1 else None
                if cut and protected(cut[1], {}, keep):
                    cut = None
            if not cut:
                continue
            if isinstance(it, list):
                it[1] = cut[0]
            elif isinstance(it, dict):
                it["text"] = cut[0]
            else:
                b["items"][ii] = cut[0]
            n = len(cut[1].split())
            w -= n
            gone.append((bi, f"split:{ii}", cut[1], n))
    return w
