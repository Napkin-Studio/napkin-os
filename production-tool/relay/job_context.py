"""The context block (features/pt-dex-context.clan): what Dex reads of JobInput.context, cut to each op.

The web fills input.context from what the project holds besides pictures and the person's own words: the Brand
board's rules (a `palette`'s swatches, a `typography` ref's font, a `brand_rule`'s do, don't or tone), the
`document`s linked into the node, by their excerpt, and the notes (texts) linked into the node or the shot, as `note`
items titled "Linked note" (web/src/jobs/context.ts). Since features/pt-context-budgets.clan (owner 2026-12-11) a
linked note is background Dex follows and never copies: it no longer joins input.text, the person's own words. The
brief is input.brief (brief.py), so it never comes here.

Before Dex sees it, the relay keeps only the kinds each op reads, in that op's order, within its character budget (a
title and its text both count), from one table in the contracts (common.schema.json opReads, which the web reads
too): a frame or a Generate reads the brand's look first, then the notes and the documents; an edit reads its notes
(the Review flag, the size plan's words) and the brand's look; a clip reads the rules, the palette, the notes and the
documents (a video model draws no type); a plan or a draft reads everything; a view (a turnaround of the same
character on a plain background) reads none. On an op that paints (an image or a video), a note's or a document's
on-screen copy (an end line, a legal line, a super, a line to carry) goes first, except on the end card's shot
(brief.paints_copy). Whatever Dex writes from it still counts towards the op's add budget (director ADD_BUDGET). A
job with no context is passed on as it came.
"""

from __future__ import annotations

import onscreen
from brief import OP_READS, _cut, paints_copy

# The picture ops read the brand's imagery (its bans and imagery style, kind `imagery`) and its palette before any
# tone or voice rule, which is about copy; the writing ops keep the tone first (features/claude-layer.clan: on an edit a
# 321-character tone crowded out the bans, the imagery and the palette).
LOOK = ("imagery", "palette", "brand_rule", "typography")
# Per op: the characters of context it reads in all, and the kinds it keeps, in the order they are kept (common opReads;
# the web reads the same table: web/src/jobs/context.ts CONTEXT_BUDGET).
BUDGET: dict[str, tuple[int, tuple[str, ...]]] = {
    op: (row["context"]["chars"], tuple(row["context"]["kinds"])) for op, row in OP_READS.items() if "context" in row
}
# Keys of BUDGET that are not ops (the web's CONTEXT_OPS lists ops only).
NOT_OPS = ("edit_plan",)
MIN_CUT = 40  # a text is cut at a word only when at least this much room is left
# The title the web gives a note linked into the node or the shot (web/src/jobs/context.ts): the person's direction, read
# as background. A note of another title is the caller's own instruction (a Review flag, a size plan) and is left whole.
LINKED_NOTE = "Linked note"


def _may_hold_copy(item: dict) -> bool:
    """A linked note or a document can say "End line: …"; the brand's rules and the caller's own notes never carry copy."""
    return item.get("kind") == "document" or (item.get("kind") == "note" and item.get("title") == LINKED_NOTE)


def _without_copy(items: list[dict], words: list[str]) -> list[dict]:
    """The items with a linked note's or a document's on-screen copy taken out (and any quoted repeat of the brief's copy,
    `words`); an item left with nothing goes."""
    out = []
    for item in items:
        if not _may_hold_copy(item):
            out.append(item)
            continue
        text, _ = onscreen.strip_copy(item.get("text") or "", words)
        if text.strip():
            out.append({**item, "text": text} if text != item.get("text") else item)
    return out


def for_op(op: str, payload: dict, copy: list[str] | None = None) -> dict:
    """The job input as Dex reads it: input.context cut to this op, or left out on an op that reads none. `copy`: the
    brief's on-screen copy lines (brief.copy_in), taken out of the notes and documents too when this op paints.
    No context: the same dict, untouched."""
    items = payload.get("context")
    if not items:
        return payload
    rest = {k: v for k, v in payload.items() if k != "context"}
    if op not in BUDGET:
        return rest
    if paints_copy(op, payload):
        items = _without_copy(items, copy or [])
    room, kinds = BUDGET[op]
    kept: list[dict] = []
    for kind in kinds:
        for item in items:
            if item.get("kind") != kind or room <= 0:
                continue
            title = item.get("title") or ""
            text = item.get("text") or ""
            need = len(title) + len(text)
            if need <= room:
                kept.append(item)
                room -= need
            elif room - len(title) >= MIN_CUT:
                cut = _cut(text, room - len(title))
                kept.append({**item, "text": cut})
                room -= len(title) + len(cut)
    return {**rest, "context": kept} if kept else rest
