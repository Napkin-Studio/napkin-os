"""deck-less-text (features/deck-less-text.clan): one idea per slide, the rest in the notes.

The assembler marks what a slide holds as support the presenter says rather than the room reads (a block's ``aside``: why, background,
evidence, also). At density ``lean`` the layout plan moves those blocks to the speaker notes first and whole (layouts._movable), and the
renderers write them there under a heading per kind, verbatim with their refs, before the ordinary "Moved from the slide:" lines and the
slide's own notes. Nothing is reworded and nothing is dropped: density ``standard`` and ``detailed`` (and ``format: full``) show every block
as before, so the leave-behind keeps the text.

ON by default; DECK_LESS_TEXT=0 builds exactly as before (the suite sets it to 0, like the other deck switches; a test turns it on itself).
"""
from __future__ import annotations

from . import spec

ON = spec.flag_on("DECK_LESS_TEXT")

#: The aside kinds, in the order their notes headings are written (engine words).
ASIDE_KINDS = ("why", "background", "evidence", "also")
HEADINGS = {"why": "Why it works", "background": "Background", "evidence": "Evidence", "also": "Also"}
MOVED_HEADING = "Moved from the slide"


def on() -> bool:
    """The switch, read at call time (a test sets ``less_text.ON``)."""
    return bool(ON)


def lean_body(slide_type: str) -> int | None:
    """The per-type lean body budget (``spec.SLIDE_TYPES[t]['lean']['body']``, the budgets half of this feature), or None while the type has
    none: the plan then keeps today's lean target (spec.DENSITY_WORDS['lean'], raised to the role window's top under the look)."""
    lean = (spec.SLIDE_TYPES.get(slide_type) or {}).get("lean")
    body = lean.get("body") if isinstance(lean, dict) else None
    return int(body) if isinstance(body, (int, float)) and body > 0 else None


def is_aside(b: dict) -> bool:
    return isinstance(b, dict) and b.get("aside") in ASIDE_KINDS


def answer_moves(s: dict) -> bool:
    """True for an execution whose copy carries an answer marked ``answer_aside`` (the plan sets ``layout.fit.answer_notes`` on it at lean)."""
    return s.get("type") == "execution" and not s.get("pinned") and any(
        b.get("kind") == "copy" and b.get("answer_aside") == "also" and str(b.get("answer") or "").strip() for b in s.get("blocks") or [])


def answer_aside(s: dict, audience: str = "review") -> list:
    """The answers of an execution's copy blocks that went to the notes under Also: the plan's ``layout.fit.answer_notes`` (density lean,
    the switch on), on a fresh overlay. ``[]`` otherwise (a Production final's answer keeps its own path, spec.answer_notes)."""
    lay = s.get("layout") or {}
    if not (on() and (lay.get("fit") or {}).get("answer_notes")) or (lay.get("blocks_sha") and lay["blocks_sha"] != spec.blocks_sha(s, audience)):
        return []
    return [str(b["answer"]).strip() for b in s.get("blocks") or []
            if b.get("kind") == "copy" and b.get("answer_aside") == "also" and str(b.get("answer") or "").strip()]


def legal_notes(s: dict) -> list:
    """The legal or guardrail lines taken off an execution's copy (assemble: a copy block's ``legal_lines``): always in the notes, under Also,
    at every density (they are never the slide's copy)."""
    if not on() or s.get("type") != "execution":
        return []
    return [str(x).strip() for b in s.get("blocks") or [] if b.get("kind") == "copy" for x in b.get("legal_lines") or [] if str(x).strip()]


def not_moves(s: dict, audience: str = "review") -> tuple:
    """The notes lines (without their ``- ``) written under Also that are not moved points: the answer and the legal lines (the repair
    ledger does not count them as moves)."""
    from .layouts import moved_line   # noqa: PLC0415
    return tuple(moved_line(a, [])[2:] for a in answer_aside(s, audience) + legal_notes(s))


def shown(s_full: dict, blocks: list, audience: str = "review") -> list:
    """The shown blocks as the slide draws them under this feature: an execution's answer that went to the notes is left off the work, and
    the insight's label says the evidence is in the notes once every evidence line has moved there. ``blocks`` unchanged otherwise."""
    if not on():
        return blocks
    out = blocks
    if answer_aside(s_full, audience):
        out = [{**b, "answer": ""} if (b.get("kind") == "copy" and b.get("answer_aside") == "also") else b for b in out]
    if s_full.get("type") == "insight":
        mm = spec.moved_map(s_full, audience)
        ev = [i for i, b in enumerate(s_full.get("blocks") or []) if b.get("aside") == "evidence"]
        if ev and all(i in mm and mm[i] is None for i in ev):
            out = [{**b, "text": spec.INSIGHT_LABEL_NOTES} if (b.get("kind") == "small" and b.get("text") == spec.INSIGHT_LABEL) else b for b in out]
    return out


def _block_lines(b: dict) -> list:
    """``[(verbatim, refs)]`` of a block: its text, or each of its items (a kv row reads ``key: value``) with the item's refs, else the
    block's. A whole block moved is one notes line: these joined by " / " (layouts.item_verbatim), with every ref they carry."""
    from .layouts import item_verbatim   # noqa: PLC0415
    if isinstance(b.get("items"), list) and b["items"]:
        return [(item_verbatim(b, i), ((it.get("refs") if isinstance(it, dict) else None) or b.get("refs") or [])) for i, it in enumerate(b["items"])]
    t = str(b.get("text") or "").strip()
    return [(t, b.get("refs") or [])] if t else []


def notes_sections(s_full: dict, audience: str = "review", clean: bool = False) -> list:
    """``[(heading, [notes line, ...])]``: the words that left the slide, grouped: the aside kinds under their headings (Why it works,
    Background, Evidence, Also), then every other moved point under "Moved from the slide". One line per move, ``- <verbatim> [refs: ...]``
    (layouts.moved_line, the line w_notes_kept and the repair ledger look for): the asides in the slide's reading order, the other points in
    the plan's; an execution's answer at lean and its legal lines close Also. A clean export writes the words without their refs and
    leaves out unresolved placeholders."""
    from .layouts import moved_line, item_verbatim   # noqa: PLC0415
    groups = {k: [] for k in ASIDE_KINDS}
    rest = []
    lay = s_full.get("layout") or {}
    moved = ((lay.get("fit") or {}).get("moved")) or []
    if moved and spec.moved_map(s_full, audience):   # a stale overlay moves nothing (spec.moved_map)
        # the aside groups read in the slide's order (the plan moves last first); the other moved points keep the plan's order, as before
        moved = sorted(moved, key=lambda m: (0, m["block"]) if (on() and m.get("item") is None and is_aside(s_full["blocks"][m["block"]])) else (1, 0))
        for m in moved:
            b = s_full["blocks"][m["block"]]
            t = item_verbatim(b, m.get("item"))
            dest = groups[b["aside"]] if (on() and m.get("item") is None and is_aside(b)) else rest
            if t and not (clean and spec.unresolved_line(t)):
                dest.append(moved_line(t, m.get("refs") or [], clean))
    for a in answer_aside(s_full, audience) + legal_notes(s_full):
        groups["also"].append(moved_line(a, [], clean))
    out = [(HEADINGS[k], groups[k]) for k in ASIDE_KINDS if groups[k]]
    if rest:
        out.append((MOVED_HEADING, rest))
    return out


def notes_headings() -> tuple:
    """Every heading a notes line of a moved point may sit under, as written (with its colon)."""
    return tuple(f"{h}:" for h in (*HEADINGS.values(), MOVED_HEADING))


def notes_text(sections: list) -> str:
    """The sections as notes text: ``Heading:`` then its lines, a blank line between sections."""
    return "\n\n".join(f"{h}:\n" + "\n".join(lines) for h, lines in sections)


def moved_words(s_full: dict, audience: str = "review") -> int:
    """How many words the slide moved to its notes (the web view's "N words in the notes" chip): every moved point and the answer at lean,
    counted like validate.words (whitespace words); the legal lines are not counted (they were never the slide's words)."""
    from .layouts import moved_line   # noqa: PLC0415
    legal = {moved_line(x, []) for x in legal_notes(s_full)}
    n = 0
    for _h, lines in notes_sections(s_full, audience):
        for ln in lines:
            if ln in legal:
                continue
            body = ln[2:] if ln.startswith("- ") else ln
            cut = body.rfind(" [refs: ")
            n += len((body[:cut] if cut >= 0 else body).replace(" / ", " ").split())
    return n
