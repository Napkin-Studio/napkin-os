"""The Set's Producer reads everything linked (features/producer-reads-all.clan; issues #549, #551): the steps of op
`set_plan` that change nothing. Each is one job and one Claude call, so each fits the relay Lambda's room; the web runs
them (web src/set/needs), several at a time.

    read    one linked source, or one part of it (setPlan.reading: its words, or a PDF; its pictures in refs) -> findings:
            what it says the job needs, with places on a drawing as fractions of the picture. The web turns those into
            ground positions, so no sum is the model's.
    merge   every source's findings -> groups: which are one and the same thing, by id. A finding no group names stays a
            line of its own in the web, so nothing can be dropped here.
    check   the lines nothing can measure (setPlan.requirements) and the set -> judged: met, partly, missing, unknown.

Kept readings: a read and a merge are kept by what went in (the words, the files' hashes, the prompt and the model) under
the agency's own folder, so the same words or file are never paid for twice, and a stopped or failed run carries on for free
(a picture is cut in the browser: another kind of browser may cut it to other bytes, and then it is read again). `check` is not kept: the set changes.

Models (nothing new is configured): a drawing or a PDF goes to the Set agent's model (config director.setPlanModel, else
Opus 5.5) at config efforts.read, else medium; words and other pictures go to the cards' model (director.cardModel, else
Sonnet 5.5) at efforts.read, else low; a merge and a check go to the Set agent's model at efforts.set_fix, else low.

Privacy: a source's words are in the request and in the call to the model, nowhere else. They are taken off the job when it
is done (service._run_set_read), the trace carries counts only (received), and the dogfood record drops them.
"""

from __future__ import annotations

import base64
import hashlib
import json
import math
import re
import time
from functools import lru_cache
from pathlib import Path

import pictures as linked_pictures
import setplan
from docread import MAX_BYTES, PAGE_MAX, PDF, Unreadable, count_pages

STEPS = ("read", "merge", "check")
PURPOSE = {"read": "set_read", "merge": "set_merge", "check": "set_check"}
PROMPT = {"read": "set_read.v1", "merge": "set_merge.v1", "check": "set_check.v1"}
STAGES = ("site", "ground", "structures", "inside", "people", "cameras")
TYPES = ("need", "rule", "cannot")
BASES = ("stated", "measured", "assumed")
STATUSES = ("met", "partly", "missing", "unknown")
EFFORT_DRAWING, EFFORT_WORDS, EFFORT_LIST = "medium", "low", "low"
FINDINGS_MAX = 45     # asked for of one part; the contract takes 80
FINDINGS_KEEP = 80
PICTURES_MAX = 8
DRAWING_PX = 1536     # a drawing and its cuts: labels and dimension lines have to be legible
PICTURE_PX = 1024
WHAT_MAX, WHERE_MAX, WHY_MAX, ABOUT_MAX = 200, 120, 300, 400
QUESTIONS_MAX = 5
SPOTS_MAX, LINE_MAX, ITEMS_MAX = 130, 40, 60
KEEP_DIR = "cards/set-read"   # private, beside the picture cards


# ── what may be asked ────────────────────────────────────────────────────────
def check_input(sp: dict) -> str | None:
    """Why this step cannot run, in words for the person, or None."""
    step = sp.get("step")
    if step == "read":
        r = sp.get("reading")
        if not isinstance(r, dict):
            return "A read says what to read (reading)."
        if not (r.get("text") or "").strip() and not r.get("file") and not sp.get("refs"):
            return "There is nothing in this source to read."
    elif step == "merge" and not sp.get("findings"):
        return "There is nothing to put together yet."
    elif step == "check" and not sp.get("requirements"):
        return "There is nothing on the list to check."
    return None


# ── what the model reads ─────────────────────────────────────────────────────
@lru_cache(maxsize=1)
def kinds_text() -> str:
    """The kinds a set can hold, a line each: enough to name a piece, not to build one."""
    k = setplan.kit()["kinds"]
    return "\n".join(f"- {kind}" + (f": {k[kind]['label']}" if isinstance(k.get(kind), dict) and k[kind].get("label") else "")
                     for kind in setplan.kinds())


def system_prompt(step: str, prompts: Path = setplan.PROMPTS) -> str:
    body = setplan._COMMENT.sub("", (prompts / f"{PROMPT[step]}.md").read_text()).rstrip()
    return f"{body}\n\n## The kinds a set can hold\n\n{kinds_text()}\n" if step == "read" else f"{body}\n"


def is_drawing(sp: dict) -> bool:
    r = sp.get("reading") or {}
    return r.get("kind") == "drawing" or bool(r.get("file"))


def _open(props: dict, required: list[str]) -> dict:
    # loose on purpose: one odd finding is settled away here, never a second paid call for the whole answer
    return {"type": "object", "properties": props, "required": required}


def output_schema(step: str) -> dict:
    s, n = {"type": "string"}, {"type": "number"}
    point = {"type": "array", "items": n}
    if step == "read":
        return _open({"about": s, "unread": s, "findings": {"type": "array", "items": _open({
            "what": s, "type": {"enum": list(TYPES)}, "stage": {"enum": list(STAGES)}, "kind": s, "basis": {"enum": list(BASES)},
            "count": n, "w": n, "d": n, "h": n, "qty": n, "unit": {"enum": ["m", "m²"]}, "where": s, "picture": n,
            "box": point, "line": {"type": "array", "items": point}, "spots": {"type": "array", "items": point}}, ["what"])}},
            ["about", "findings"])
    if step == "merge":
        return _open({"groups": {"type": "array", "items": _open({
            "ids": {"type": "array", "items": s}, "what": s, "type": {"enum": list(TYPES)}, "stage": {"enum": list(STAGES)},
            "conflict": s, "why": s}, ["ids"])}, "questions": {"type": "array", "items": s}}, ["groups"])
    return _open({"judged": {"type": "array", "items": _open({
        "id": s, "status": {"enum": list(STATUSES)}, "why": s, "items": {"type": "array", "items": s}}, ["id", "status", "why"])}},
        ["judged"])


def _refs(sp: dict) -> list[dict]:
    drawing = is_drawing(sp)
    return [{"asset": r["asset"], "role": r.get("role") or "other", **({"label": r["name"]} if r.get("name") else {}),
             "_px": DRAWING_PX if drawing else PICTURE_PX}
            for r in sp.get("refs") or [] if isinstance(r, dict) and isinstance(r.get("asset"), dict)]


def payload(sp: dict, fetch) -> tuple[dict, list[dict]]:
    """What the model reads, and the pictures or the PDF attached. A picture that cannot be fetched makes the whole read
    fail (Unreadable): a source half seen is never passed off as read."""
    step = sp["step"]
    images: list[dict] = []
    if step == "merge":
        return {"findings": sp["findings"]}, images
    if step == "check":
        plan = sp.get("plan") or {}
        lines = [{k: v for k, v in x.items() if k in ("id", "what", "type", "kind", "h", "from", "items")} for x in sp["requirements"]]
        return {"requirements": lines, "set": {k: plan[k] for k in ("name", "site", "items") if k in plan}}, images
    r = sp["reading"]
    out: dict = {"source": {k: r[k] for k in ("kind", "name", "part") if r.get(k)}, "limits": {"findings": FINDINGS_MAX}}
    if (r.get("text") or "").strip():
        out["text"] = r["text"]
    if r.get("file"):
        images.append(_pdf(r["file"], fetch))
        out["file"] = "the source, attached first"
    refs = _refs(sp)
    if refs:
        shown = linked_pictures.labelled(refs, fetch, PICTURES_MAX, PICTURE_PX, images, budget_s=setplan.PICTURES_BUDGET_S,
                                         px_key="_px")
        if len(shown) < len(refs):
            raise Unreadable("A picture could not be opened. Try again, or add it again.")
        # numbered from 1 among the pictures alone: `picture` in a finding is the place of its ref in the request
        out["pictures"] = [{**p, "picture": i + 1} for i, p in enumerate(shown)]
    return out, images


def _pdf(asset: dict, fetch) -> dict:
    if asset.get("mime") != PDF:
        raise Unreadable("Only a PDF is read page by page.")
    try:
        data = fetch(asset["url"])
    except Exception as e:
        raise Unreadable("The file could not be opened. Try again.") from e
    if len(data) > MAX_BYTES:
        raise Unreadable("This file is over 32 MB. Save the pages that matter as a smaller PDF.")
    pages = count_pages(data)
    if pages > PAGE_MAX:
        raise Unreadable(f"This file has about {pages} pages, more than can be read at once. Save the pages that matter as a smaller PDF.")
    return {"media_type": PDF, "data": base64.b64encode(data).decode()}


# ── what is kept of the answer ───────────────────────────────────────────────
def _said(v, most: int) -> str:
    return " ".join(v.split())[:most] if isinstance(v, str) else ""


def _num(v, most: float) -> float | None:
    return round(float(v), 2) if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) and 0 < v <= most else None


def _point(p) -> list[float] | None:
    if not (isinstance(p, list) and len(p) == 2 and all(isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x) for x in p)):
        return None
    # a hair outside the picture is its edge; further out is a mistake
    return [round(min(1.0, max(0.0, float(x))), 4) for x in p] if all(-0.02 <= x <= 1.02 for x in p) else None


def _points(v, most: int, least: int) -> list[list[float]] | None:
    got = [p for p in (_point(x) for x in v) if p] if isinstance(v, list) else []
    return got[:most] if len(got) >= least else None


def settle_finding(f, pictures: int) -> dict | None:
    """One finding in the contract's shape, or None when it says nothing."""
    if not isinstance(f, dict) or not _said(f.get("what"), WHAT_MAX):
        return None
    out: dict = {"what": _said(f["what"], WHAT_MAX), "type": f.get("type") if f.get("type") in TYPES else "need",
                 "stage": f.get("stage") if f.get("stage") in STAGES else "structures",
                 "basis": f.get("basis") if f.get("basis") in BASES else "assumed"}
    if f.get("kind") in setplan.kinds():
        out["kind"] = f["kind"]
    n = f.get("count")
    if isinstance(n, (int, float)) and not isinstance(n, bool) and math.isfinite(n) and 0 <= n <= 100000 and float(n).is_integer():
        out["count"] = int(n)
    for k, most in (("w", 10000), ("d", 10000), ("h", 1000)):
        if (v := _num(f.get(k), most)) is not None:
            out[k] = v
    if (q := _num(f.get("qty"), 1e7)) is not None and f.get("unit") in ("m", "m²"):
        out["qty"], out["unit"] = q, f["unit"]
    if _said(f.get("where"), WHERE_MAX):
        out["where"] = _said(f["where"], WHERE_MAX)
    pic = f.get("picture")
    if pictures and isinstance(pic, (int, float)) and not isinstance(pic, bool) and float(pic).is_integer() and 1 <= pic <= pictures:
        place: dict = {}
        box = f.get("box")
        if isinstance(box, list) and len(box) == 4:
            a, b = _point(box[:2]), _point(box[2:])
            if a and b and a[0] < b[0] and a[1] < b[1]:
                place["box"] = [*a, *b]
        if line := _points(f.get("line"), LINE_MAX, 2):
            place["line"] = line
        if spots := _points(f.get("spots"), SPOTS_MAX, 1):
            place["spots"] = spots
        if place:
            out.update(picture=int(pic), **place)
    return out


def settle(step: str, answer: dict, sp: dict) -> dict:
    """The answer as Job.setPlan carries it (relay-api), with a line of words that names nothing of the source."""
    if step == "read":
        rows = [x for x in (settle_finding(f, len(sp.get("refs") or [])) for f in answer.get("findings") or []) if x]
        unread = _said(answer.get("unread"), ABOUT_MAX)
        if len(rows) > FINDINGS_KEEP:
            unread = f"{len(rows) - FINDINGS_KEEP} more things were found than one read can carry. {unread}".strip()[:ABOUT_MAX]
        rows = rows[:FINDINGS_KEEP]
        read = {k: v for k, v in (("about", _said(answer.get("about"), ABOUT_MAX)), ("unread", unread)) if v}
        return {"words": f"Read: {len(rows)} found.", "findings": rows, "read": read}
    if step == "merge":
        known = {f["id"] for f in sp["findings"]}
        used: set[str] = set()
        groups = []
        for g in answer.get("groups") or []:
            ids = [i for i in dict.fromkeys(g.get("ids") or []) if i in known and i not in used][:ITEMS_MAX] if isinstance(g, dict) else []
            if not ids:
                continue
            used |= set(ids)
            groups.append({"ids": ids, **{k: _said(g.get(k), n) for k, n in (("what", WHAT_MAX), ("conflict", WHY_MAX), ("why", WHY_MAX)) if _said(g.get(k), n)},
                           **{k: g[k] for k, ok in (("type", TYPES), ("stage", STAGES)) if g.get(k) in ok}})
        asked = [q for q in (_said(q, WHY_MAX) for q in answer.get("questions") or []) if q][:QUESTIONS_MAX]
        return {"words": f"Put together: {len(groups)} groups.", "groups": groups, **({"questions": asked} if asked else {})}
    want = {x["id"] for x in sp["requirements"]}
    have = set(((sp.get("plan") or {}).get("items") or {}).keys())
    judged, seen = [], set()
    for j in answer.get("judged") or []:
        if not isinstance(j, dict) or j.get("id") not in want or j["id"] in seen or j.get("status") not in STATUSES:
            continue
        seen.add(j["id"])
        items = [i for i in dict.fromkeys(j.get("items") or []) if i in have][:ITEMS_MAX]
        status, why = j["status"], _said(j.get("why"), WHY_MAX)
        if status == "met" and not items:   # met with nothing to point at is a guess
            status, why = "unknown", "Nothing in the set could be named for it. Check it yourself."
        judged.append({"id": j["id"], "status": status, "why": why, **({"items": items} if items else {})})
    judged += [{"id": i, "status": "unknown", "why": "It was not checked."} for i in want - seen]
    return {"words": f"Checked: {len(judged)} lines.", "judged": judged}


# ── keeping a reading ────────────────────────────────────────────────────────
def keep_key(sp: dict, tenant: str | None, model: str, effort: str | None) -> str | None:
    """Where this read or merge is kept: by everything the model would get, under the agency's own folder. None: not kept."""
    step = sp["step"]
    if step == "check" or not tenant:
        return None
    body: dict = {"v": PROMPT[step], "kit": hashlib.sha256(kinds_text().encode()).hexdigest()[:12], "model": model, "effort": effort}
    if step == "merge":
        body["findings"] = sp["findings"]
    else:
        r = sp["reading"]
        body.update({k: r.get(k) for k in ("kind", "name", "part", "text")}, file=(r.get("file") or {}).get("sha256"),
                    refs=[[x["asset"].get("sha256"), x.get("role"), x.get("name")] for x in sp.get("refs") or []])
    digest = hashlib.sha256(json.dumps(body, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    return f"{KEEP_DIR}/{re.sub(r'[^A-Za-z0-9_-]', '_', tenant)}/{digest}.json"


def received(sp: dict) -> dict:
    """What the call got, for the trace: sizes and counts, never a word, a name or a picture."""
    r = sp.get("reading") or {}
    return {k: v for k, v in {"kind": r.get("kind"), "chars": len(r.get("text") or ""), "file": bool(r.get("file")),
                              "refs": len(sp.get("refs") or []), "findings": len(sp.get("findings") or []),
                              "lines": len(sp.get("requirements") or [])}.items() if v}


# ── the call ─────────────────────────────────────────────────────────────────
def route(sp: dict, director: dict | None, card_model: str) -> tuple[str, str]:
    d = director or {}
    efforts = d.get("efforts") or {}
    pick = lambda key, other: efforts[key] if efforts.get(key) in setplan.EFFORTS else other  # noqa: E731
    big = d.get("setPlanModel") or setplan.PLAN_MODEL
    if sp["step"] != "read":
        return big, pick("set_fix", EFFORT_LIST)
    return (big, pick("read", EFFORT_DRAWING)) if is_drawing(sp) else (d.get("cardModel") or card_model, pick("read", EFFORT_WORDS))


def ask(port, sp: dict, fetch, *, model: str, effort: str, room_s: float | None, job_id: str, clock=time.monotonic) -> dict:
    """One call: {the settled answer, _usage}. A failure is raised with what it spent (e.usage)."""
    from director.model import Usage

    step = sp["step"]
    deadline = clock() + (setplan.ROOM_S if room_s is None else float(room_s))
    body, images = payload(sp, fetch)
    usage = Usage()
    t0 = clock()
    cap = setplan.cap_for(sp, deadline - setplan.SETTLE_S - t0)
    body["length"] = setplan.length_words(cap)
    capped = setplan.call_port(port, min(deadline - setplan.SETTLE_S, t0 + cap.hard_s), clock, cap.hard_tokens)
    try:
        answer = capped.call(
            PURPOSE[step], system_prompt(step), body, output_schema(step), usage=usage, attribution=job_id,
            images=images or None, vision=bool(images), model=model,
            max_tokens=setplan.CAPS[setplan.cap_name(sp)].hard_tokens, effort=effort)
    except Exception as e:
        e.usage = setplan.spent(usage, capped)
        raise
    tokens = setplan.spent(usage, capped)
    return {**settle(step, answer, sp), "_usage": tokens, "_over": setplan.is_over(cap, clock() - t0, tokens)}
