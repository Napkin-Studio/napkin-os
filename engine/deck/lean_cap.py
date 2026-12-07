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
