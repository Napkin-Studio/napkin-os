"""The brief block (features/brief-node.clan, owner 2026-11-17): what Dex, Skye and the cutter read of a
linked brief, cut to each op's budget, and the Review flags they may answer with.

JobInput.brief carries a Brief node's spine (common.schema.json briefSpine: insight, proposition,
audience, tone, feel, mandatories, don'ts, format); on set_plan only, the whole brief too (briefWhole; features/
producer-whole-brief.clan: whole_for, within opReads brief.entire). Before a model sees it, the
relay keeps only the parts each op reads, most important first, within that op's character budget:
a plan or a draft reads all of it; a frame or a clip reads the don'ts, the tone and the feeling in a
thousand characters or so (common.schema.json opReads, features/pt-context-budgets.clan), and director
ADD_BUDGET still counts every word Dex adds, the brief's included, so a provider prompt stays short. An op
that paints (an image or a video) never reads the brief's on-screen copy (an end line, a legal line, a
super: onscreen.copy_of), except on the end card's shot. A job with no brief is passed on exactly as it came.

`briefFlags`: when what a job makes (a plan, a frame, a clip, a cut, a size) breaks one of the brief's
mandatories or don'ts, the model still makes it and names the line. It never blocks or asks. The relay
keeps only flags that quote a line the job was given.
"""

from __future__ import annotations

import json
import re

from contracts_dir import contracts_dir
import onscreen

# What each op reads of the brief comes from one table in the contracts (common.schema.json opReads; features/
# pt-context-budgets.clan, owner 2026-12-11), which the web reads too (web/src/brief/model.ts BRIEF_PARTS), so the send
# tray lists what the relay keeps. Per op: the characters of spine it reads in all, and its parts in priority order
# (features/pt-film-r1.clan, UAT 2026-11-21: the Script agent's 900 characters went on the proposition, audience, tone,
# feel and insight, and the end line, a mandatory, and every don't were dropped). The parts before "|" are kept whole
# first (a list keeps each line that fits); the rest share what is left, each cut at a word to its share. The budgets are
# generous since pt-context-budgets: a plan reads the whole spine (it holds up to about 3,100 characters), a frame 1,200.
# A Generate reads the don'ts, the mandatories, the tone and the feeling; an edit inside a picture only the don'ts (its
# look is the picture's); a view (the same character turned) none. edit_plan is not an op: the edit planner (a
# region_edit with input.editPlan; relay editplan.py).
OP_READS: dict = json.loads((contracts_dir() / "common.schema.json").read_text())["$defs"]["opReads"]["const"]
BUDGET: dict[str, tuple[int, tuple[str, ...]]] = {
    op: (row["brief"]["chars"], (*row["brief"]["whole"], *(("|", *row["brief"]["share"]) if row["brief"]["share"] else ())))
    for op, row in OP_READS.items() if "brief" in row
}
# The ops that read the whole brief besides (features/producer-whole-brief.clan, owner 2026-12-30): its characters (opReads
# brief.entire). Only the Set's Producer (set_plan). On such an op the spine keeps only its hard lists (HARD) and the
# brief's named pictures as words (they are not in the whole brief); every other spine part is inside the whole brief and
# is not sent twice. Any other op never reads the whole brief, whatever a job carries.
ENTIRE: dict[str, int] = {op: row["brief"]["entire"] for op, row in OP_READS.items() if row.get("brief", {}).get("entire")}
HARD = ("mandatories", "donts", "open_questions")
NOT_IN_WHOLE = ("pictures",)
# Keys of BUDGET that are not ops (the web's BRIEF_OPS lists ops only).
NOT_OPS = ("edit_plan",)
# The ops whose model reads the brief (the web sends it on the same ops: web/src/brief/model.ts BRIEF_OPS).
BRIEF_OPS = tuple(op for op in BUDGET if op not in NOT_OPS)
# The ops that paint (an image or a video): on-screen copy never reaches them, except on an end card (paints_copy).
PAINTS = frozenset(op for op, row in OP_READS.items() if row.get("paints"))
LISTS = ("mandatories", "donts")
MIN_CUT = 40  # a text part is cut at a word only when at least this much room is left
FLAG_KINDS = {"mandatory": "mandatories", "dont": "donts"}


def _cut(text: str, room: int) -> str:
    if len(text) <= room:
        return text
    head = text[:room - 1]
    at = head.rfind(" ")
    return (head[:at] if at > room * 0.6 else head).rstrip(" ,;:.") + "…"


def parts_of(op: str) -> tuple[str, ...]:
    """The spine parts an op reads, in priority order (the web's send preview lists these)."""
    return tuple(p for p in BUDGET[op][1] if p != "|")


def spine_for(op: str, spine: dict) -> dict:
    """The parts of `spine` this op reads, within its budget, by priority, never first come first kept: the parts
    before "|" whole first (a list keeps each line that fits, in order; a text that does not fit is cut at a
    word when MIN_CUT or more is left); then the rest share what is left evenly, a part shorter than its share
    giving the remainder to the next, each cut at a word to its share. Kept in the op's order."""
    budget, order = BUDGET[op]
    first = order[:order.index("|")] if "|" in order else order
    rest = [p for p in order[len(first) + 1:] if spine.get(p)] if "|" in order else []
    out: dict = {}
    room = budget
    for part in first:
        v = spine.get(part)
        if not v or room <= 0:
            continue
        if part in LISTS:
            kept = [line for line in v if len(line) <= room and (room := room - len(line)) >= 0]
            if kept:
                out[part] = kept
        elif len(v) <= room:
            out[part] = v
            room -= len(v)
        elif room >= MIN_CUT:
            out[part] = _cut(v, room)
            room -= len(out[part])
    for k, part in enumerate(rest):
        v = spine[part]
        share = room // max(1, len(rest) - k)
        if part in LISTS:
            kept = [line for line in v if len(line) <= share and (share := share - len(line)) >= 0]
            if kept:
                out[part] = kept
                room -= sum(len(x) for x in kept)
        elif len(v) <= share:
            out[part] = v
            room -= len(v)
        elif share >= MIN_CUT:
            out[part] = _cut(v, share)
            room -= len(out[part])
    return {p: out[p] for p in order if p in out}


def size(spine: dict) -> int:
    """The characters of a spine as the budget counts them: its words, not its JSON."""
    return sum(sum(len(x) for x in v) if isinstance(v, list) else len(v) for v in spine.values())


def paints_copy(op: str, payload: dict) -> bool:
    """Whether this job's on-screen copy is taken out: an op that paints (opReads `paints`), unless the job is the end
    card's (a shot of kind end_card carries the line)."""
    shot = payload.get("shot") if isinstance(payload.get("shot"), dict) else {}
    return op in PAINTS and shot.get("kind") != "end_card"


def copy_in(op: str, payload: dict) -> list[str]:
    """The brief's on-screen copy lines (an end line, a legal line, a super, a line to carry), when this job paints:
    what job_context also takes out of its notes and documents where they quote it. None otherwise."""
    spine = ((payload.get("brief") or {}).get("spine")) or {}
    if not spine or not paints_copy(op, payload):
        return []
    return [w for w in (onscreen.copy_of(m) for m in onscreen.whole_mandatories(spine.get("mandatories"))) if w]


def without_copy(spine: dict) -> dict:
    """A spine without its on-screen copy (features/pt-context-budgets.clan): each mandatory that is copy goes, and a
    text part loses a quoted repeat of one; the don'ts stay as they are (a don't is never copy)."""
    mandatories = onscreen.whole_mandatories(spine.get("mandatories"))
    words = [w for w in (onscreen.copy_of(m) for m in mandatories) if w]
    out: dict = {}
    for part, v in spine.items():
        if part == "mandatories":
            kept = [m for m in mandatories if not onscreen.copy_of(m)]
            if kept:
                out[part] = kept
        elif part == "donts" or not isinstance(v, str) or not words:
            out[part] = v
        else:
            said = onscreen.strip_copy(v, words)[0] if v else v
            if said:
                out[part] = said
    return out


def whole_for(op: str, whole) -> dict | None:
    """The whole brief this op reads: its parts in order within the op's `entire` characters (text only), cut only at its
    end: the part that does not fit is cut at a word when MIN_CUT or more is left (and marked cut), the rest are left out
    and the whole is marked cut. None: the op reads no whole brief, or there is none."""
    room = ENTIRE.get(op, 0)
    parts = (whole or {}).get("parts") if isinstance(whole, dict) else None
    if not room or not isinstance(parts, list):
        return None
    out: list[dict] = []
    cut = bool(whole.get("cut"))
    for p in parts:
        text = p.get("text") if isinstance(p, dict) else None
        if not isinstance(text, str) or not text:
            continue
        if len(text) <= room:
            out.append(p)
            room -= len(text)
            continue
        if room >= MIN_CUT:
            out.append({**p, "text": _cut(text, room), "cut": True})
        cut = True
        break
    if not out:
        return None
    return {"parts": out, **({"cut": True} if cut else {})}


def whole_size(whole) -> tuple[int, int]:
    """(characters, parts) of a whole brief, for the trace: counts only, never a word."""
    parts = (whole or {}).get("parts") if isinstance(whole, dict) else None
    if not isinstance(parts, list):
        return 0, 0
    return sum(len(p.get("text") or "") for p in parts if isinstance(p, dict)), len(parts)


def for_op(op: str, payload: dict) -> dict:
    """The job input as the model reads it: the brief cut to this op, or left out on an op that reads none. On an op
    that paints, the brief's on-screen copy goes first (paints_copy). No brief: the same dict, untouched (the director's
    input is byte for byte as before)."""
    brief = payload.get("brief")
    if not brief:
        return payload
    rest = {k: v for k, v in payload.items() if k != "brief"}
    if op not in BUDGET:
        return rest
    spine = brief.get("spine") or {}
    whole = whole_for(op, brief.get("whole"))
    if whole:
        # the whole brief holds every soft part: only the hard lists and what it does not hold stay in the spine
        spine = {k: v for k, v in spine.items() if k in HARD or k in NOT_IN_WHOLE}
    cut = spine_for(op, without_copy(spine) if paints_copy(op, payload) else spine)
    block: dict = {"title": brief.get("title", "Brief"), "spine": cut, **({"whole": whole} if whole else {})}
    # A job on a Territories node reads its route too (words, palette, pictures by hash: links, never bytes).
    route = brief.get("route")
    if op != "region_edit" and isinstance(route, dict) and route.get("name"):
        block["route"] = route
    return {**rest, "brief": block} if (cut or "route" in block or "whole" in block) else rest


# "No real people's faces", "no real faces", "no identifiable people", "no recognisable faces", "no faces": the brief's
# people rule. It means unrecognisable only (owner 2026-11-23): people may appear, no one identifiable.
_NO_REAL_FACES = re.compile(
    r"\bno\b[^.;\n]{0,30}?\b(?:real|actual|recogni[sz]able|identifiable|identified|named|celebrity|famous)\b[^.;\n]{0,20}?"
    r"\b(?:faces?|people|persons?|humans?|individuals?|celebrit\w+|models?|actors?)\b"
    r"|\b(?:no|avoid|without|never (?:show|use)|do(?: not|n't) show)\b[^.;\n]{0,20}?\b(?:real|recogni[sz]able|identifiable) "
    r"(?:faces?|people|persons?)\b"
    r"|\bno (?:clear |visible |close(?:-| )?up )?faces?\b", re.I)


def no_real_faces(brief: dict | None) -> bool:
    """The (uncut) linked brief carries a no-real-faces / no-recognisable-people mandatory or don't."""
    spine = (brief or {}).get("spine") or {}
    return any(_NO_REAL_FACES.search(str(line)) for key in LISTS for line in spine.get(key) or [])


def _plain(s: str) -> str:
    return re.sub(r"\s+", " ", (s or "").strip().lower().rstrip(".!"))


def settle_flags(output: dict, payload: dict) -> None:
    """Keep only the flags that quote a mandatory or a don't the job was given (by kind), at most one a
    line; drop the key when none are left or the job had no brief. In place."""
    flags = output.pop("briefFlags", None)
    spine = ((payload.get("brief") or {}).get("spine")) or {}
    if not flags or not spine:
        return
    kept, seen = [], set()
    for f in flags:
        lines = {_plain(x): x for x in spine.get(FLAG_KINDS.get(f.get("kind"), ""), [])}
        line = lines.get(_plain(f.get("line", "")))
        if line and (f["kind"], line) not in seen:
            seen.add((f["kind"], line))
            kept.append({"kind": f["kind"], "line": line, "note": (f.get("note") or "")[:300]})
    if kept:
        output["briefFlags"] = kept
