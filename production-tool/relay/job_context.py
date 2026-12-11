"""The context block (features/pt-dex-context.clan): what Dex reads of JobInput.context, cut to each op.

The web fills input.context from what the project holds besides pictures and the person's words: the Brand
board's rules (a `palette`'s swatches, a `typography` ref's font, a `brand_rule`'s do, don't or tone) and the
`document`s linked into the node, by their excerpt (web/src/jobs/context.ts). Linked notes are already the
person's words (input.text) and the brief is input.brief (brief.py), so neither comes here, except on the size
planner (resize step plan), which reads no input.text: its linked notes come as `note` items.

Before Dex sees it, the relay keeps only the kinds each op reads, in that op's order, within its character
budget (a title and its text both count): a frame or a Generate reads the brand and the documents; an edit
reads its notes (the Review flag, the size plan's words) and the brand's look; a clip reads the rules and the palette (a video model draws no type); a view
(a turnaround of the same character on a plain background) reads none. Whatever Dex writes from it still
counts towards the op's add budget (director ADD_BUDGET). A job with no context is passed on as it came.

A `media` item (features/pt-media-inputs.clan) is a video or audio file linked into the node, as words: its use, length,
card and the person's typed words. It has its own room per op (MEDIA), kept after the op's other kinds, and the first one
kept opens with MEDIA_LEAD (Claude cannot hear or watch it).
"""

from __future__ import annotations

from brief import _cut

# The picture ops read the brand's imagery (its bans and imagery style, kind `imagery`) and its palette before any
# tone or voice rule, which is about copy; the writing ops keep the tone first (features/claude-layer.clan: on an edit a
# 321-character tone crowded out the bans, the imagery and the palette).
LOOK = ("imagery", "palette", "brand_rule", "typography")
# Per op: the characters of context it reads in all, and the kinds it keeps, in the order they are kept. The web
# mirrors this table (web/src/jobs/context.ts CONTEXT_BUDGET; a test compares them).
BUDGET: dict[str, tuple[int, tuple[str, ...]]] = {
    "generate": (600, (*LOOK, "document")),
    "frame": (600, (*LOOK, "document")),
    "frame_edit": (400, ("note", *LOOK)),
    "region_edit": (400, ("note", *LOOK)),
    "clip": (300, ("imagery", "brand_rule", "palette")),
    "clip_edit": (240, ("imagery", "brand_rule", "palette")),
    "clip_patch": (160, ("imagery", "brand_rule")),
    "shot_list": (900, ("brand_rule", "imagery", "document")),
    # Skye (features/claude-layer.clan, item 7): the brand's rules (tone first), its imagery (bans hold on screen) and
    # the documents linked to the script, as background.
    "write": (900, ("brand_rule", "imagery", "document")),
    # The cutdown planner (plan step only): the brand's rules and imagery.
    "cutdown": (400, ("brand_rule", "imagery")),
    # The edit planner (not an op: a region_edit with input.editPlan; relay editplan.py): the edits' notes, the brand's
    # look, and the documents linked to the picture.
    "edit_plan": (1600, ("note", *LOOK, "document")),
    # The size planner only (resize step plan; features/art-director.clan): the brand's rules (tone, imagery, bans, the
    # logo described), colours and type, then the notes linked to the set (the person's words: a resize reads no
    # input.text) and the documents linked to it, trimmed (owner 2026-12-06, decision B: "all of that ... can be sent to
    # Claude to plan better"). One call plans two sizes, so this is paid once per two sizes. A resize that makes a size
    # reads none (it has no director).
    "resize": (2400, ("imagery", "brand_rule", "palette", "typography", "note", "document")),
}
# Keys of BUDGET that are not ops (the web's CONTEXT_OPS lists ops only).
NOT_OPS = ("edit_plan",)
# Video and audio files linked into the node (features/pt-media-inputs.clan), kind `media`: their own room per op, on
# top of the op's budget above, so a long card or a voice's typed line never crowds the brand out. Only the ops a media
# link reaches read them: a Script (write) and a Storyboard (shot_list) read a track's words and length and a video's
# card; a Film or a Shot (clip, frame) and a sketch area (generate) read a card and a voice's line. feature 4
# (pt-context-budgets) owns the numbers. The web mirrors this table (web/src/jobs/context.ts CONTEXT_MEDIA_BUDGET; a
# test compares them).
MEDIA: dict[str, int] = {"generate": 600, "frame": 600, "clip": 600, "shot_list": 2000, "write": 2000}
# Said once, before the first media item Dex reads (it counts against the media room): what a media item is, so every
# prompt reads it the same way without a new prompt version.
MEDIA_LEAD = ("Files the person brought. You cannot hear or watch them: you have only each one's card, length and the "
              "words the person typed; never invent what an audio file says. ")
MIN_CUT = 40  # a text is cut at a word only when at least this much room is left


def for_op(op: str, payload: dict) -> dict:
    """The job input as Dex reads it: input.context cut to this op, or left out on an op that reads none.
    No context: the same dict, untouched."""
    items = payload.get("context")
    if not items:
        return payload
    rest = {k: v for k, v in payload.items() if k != "context"}
    if op not in BUDGET:
        return rest
    room, kinds = BUDGET[op]
    kept = _keep(items, kinds, room)
    kept += _media(items, MEDIA.get(op, 0))
    return {**rest, "context": kept} if kept else rest


def _keep(items: list[dict], kinds: tuple[str, ...], room: int) -> list[dict]:
    """The items of `kinds`, kind by kind in that order, within `room` characters (a title and its text both count);
    the last one cut at a word when at least MIN_CUT of it fits."""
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
    return kept


def _media(items: list[dict], room: int) -> list[dict]:
    """The media items, in the order the web sent them, within the op's own media room; the first carries MEDIA_LEAD."""
    media = [i for i in items if i.get("kind") == "media"]
    if not media or room <= len(MEDIA_LEAD) + MIN_CUT:
        return []
    first = {**media[0], "text": MEDIA_LEAD + (media[0].get("text") or "")}
    return _keep([first, *media[1:]], ("media",), room)
