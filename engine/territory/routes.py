"""A route of Territories' shape, and the checks every new one passes: what Ideation's board and develop read (``board.shape``,
``world``). Territories' crew flow (Explore, steer, cross, the Review agent's spread fixes) was removed with Territories
(features/territories-removal.clan); a campaign is now built from a theme on the board.

    from territory import routes
    t, why = routes.shape_route(raw, member, ctx, origin, taken)     # one raw route -> a route of the contract, or (None, why)
    res = routes._checks(llm, ctx, [t], context=live)                  # tier and idea group (``sort``), distance (``distance``): two calls at once
    t = routes._apply(t, res)

``llm`` is ``llm(stage, system, user) -> (obj, usage)``; give it ``Spend.wrap(...)`` so every call is capped and never paid twice.

What the model writes: a route's words and its cites. What the CODE does: drops a route that cites an id not in play, keeps the words within
the schema's lengths, mints ids, sets ``band`` from the measured ``distance`` (``contract.band_of``), records a route resting on a finding
nobody checked (in its risks, in words), and checks the result against the contract before it is written.

The measure. ``distance`` of a route from the brief is rated by ONE small blind call (no author, no heading, a fixed three-band scale) for all
routes together; ``distance_of`` is the one place to change. A route the model did not rate is measured by word overlap with the brief's core
(``diversity.jaccard``).
"""
from __future__ import annotations

import json
import threading
from concurrent.futures import ThreadPoolExecutor

from . import carried, contract, diversity, insights, ladder
from .llm import prompt

#: The default crew. Headings are about the brief in general, never one brief; the planner may edit them (crew is a member of the document).
CREW = [
    {"id": "cr_core", "direction": "core", "role": "strategy", "name": "Close to the core", "short": "Core", "angle": 250, "colour": "#8C8577",
     "heading": "Stay on the proposition. Say it as plainly and truly as possible."},
    {"id": "cr_feel", "direction": "feel", "role": "idea", "name": "Towards a feeling", "short": "Feeling", "angle": 185, "colour": "#E07A5F",
     "heading": "Go towards the feeling the brief points at and make that feeling the whole idea."},
    {"id": "cr_opposite", "direction": "opposite", "role": "copy", "name": "The opposite pole", "short": "Opposite", "angle": 5, "colour": "#3D5AFE",
     "heading": "Go the other way from the tone the brief points at. Stay inside its mandatories."},
    {"id": "cr_adjacent", "direction": "adjacent", "role": "research", "name": "Next door", "short": "Next door", "angle": 105, "colour": "#E3A21A",
     "heading": "Look at neighbouring categories and bring back a device this category does not use."},
    {"id": "cr_outside", "direction": "outside", "role": "synthesis", "name": "Far outside", "short": "Outside", "angle": 318, "colour": "#8E5CF0",
     "heading": "Leap out of the category entirely: take the idea from a world that has nothing to do with it, not a variation of the category's own situation. Then come back with something the brief could use."},
]


UNCHECKED = "It rests on a finding nobody has checked yet."


CORE_FIELDS = ("smp", "objectives", "insight", "audience")


class NotReady(RuntimeError):
    """``explore`` was called while the gates do not say Explore may run. The message is a sentence for a person."""


def _fit(text, n: int) -> str:
    """Plain text within ``n`` characters: cut at the last sentence end, else the last word. Never a half word, never a mark."""
    t = insights._plain(text)
    if len(t) <= n:
        return t
    cut = t[:n]
    for stop in (". ", "? ", "! "):
        i = cut.rfind(stop)
        if i >= n * 0.5:
            return cut[:i + 1]
    return cut.rsplit(" ", 1)[0].rstrip(",;:- ")


def _marks(marks) -> list[str]:
    """The Confidential parts as plain strings (the brief's ``marks``: [{path, text, kind}], or the strings themselves), kept on the context as
    provenance. Short ones are ignored. Since 2026-11-29 (features/confidential-means-napkin-never-sees.clan, the split mark) nothing here scrubs
    or refuses them: Confidential keeps a part out of Napkin's own RAG, layers, training and evals, and a model call (Bedrock) may take it."""
    out = []
    for m in marks or []:
        t = m.get("text") if isinstance(m, dict) else m
        t = " ".join(str(t or "").split())
        if len(t) >= 12:
            out.append(t)
    return out


class Ctx:
    """What every heading reads: the carried input narrowed to what is IN PLAY, the ticked insights, an index of what may be cited."""

    def __init__(self, doc: dict, facts, findings, sources, marks):
        inp = carried.engine_input(doc, facts, findings, sources)
        play = {s["id"] for s in (doc.get("focus") or {}).get("sources") or [] if s.get("in_play")}
        has_play = bool((doc.get("focus") or {}).get("sources"))
        keep = (lambda i: i in play) if has_play else (lambda i: True)
        inp = {**inp, "brief": {k: v for k, v in inp["brief"].items() if keep(f"brief:{k}")},
               "facts": [p for p in inp["facts"] if keep(p["id"])], "findings": [f for f in inp["findings"] if keep(f["id"])]}
        self.inp, self.marks = inp, _marks(marks)
        self.ix = insights._index(inp)
        self.ticked = [i for i in (doc.get("focus") or {}).get("insights") or [] if i.get("ticked")]
        base = insights.payload(inp)
        base["insights"] = [{"id": i["id"], "kind": i["kind"], "text": i["text"], "evidence": i.get("evidence") or []} for i in self.ticked]
        self.payload = base   # a Confidential part is sent like any other (the split mark, 2026-11-29)
        core = {f"brief:{k}": inp["brief"][k] for k in CORE_FIELDS if inp["brief"].get(k)}
        self.core = core or {"insights": [i["text"] for i in self.ticked]}

    def derived(self, cites) -> bool:
        return any(self.ix[c]["derived"] for c in cites if c in self.ix)


class _Calls:
    """Counts the model calls a stage made (``run.calls.model``); a cached answer counts too, the count is of asks, not of charges."""

    def __init__(self, llm):
        self.llm, self.n, self.lock = llm, 0, threading.Lock()

    def __call__(self, stage, system, user):
        with self.lock:
            self.n += 1
        return self.llm(stage, system, user)


def _dump(o) -> str:
    return json.dumps(o, ensure_ascii=False, sort_keys=True)


def start_from(ctx: Ctx, crew: list[dict], member_id: str) -> list[str]:
    """The ticked insights a member begins from: the picks dealt out round the crew (member k takes picks k, k+5, ...), so five agents reading the same
    brief do not all start from the strongest finding and land on one idea. Every member gets at least one. The rest of the picks stay in view as context."""
    ids = [i["id"] for i in ctx.ticked]
    ids_crew = [c["id"] for c in crew]
    k = ids_crew.index(member_id) if member_id in ids_crew else 0
    if not ids:
        return []
    n = len(ids_crew)
    return [ids[k % len(ids)], *[ids[i] for i in range(k + n, len(ids), n)]]


def shape_route(raw, member: dict, ctx: Ctx, origin: dict, taken: set) -> tuple[dict | None, str]:
    """One raw route -> a route of the contract, or ``(None, why)``. The words are the model's; everything else is code's."""
    if not isinstance(raw, dict):
        return None, "not a route"
    name, thought = _fit(raw.get("name"), 80), _fit(raw.get("thought"), 240)
    if not name or not thought:
        return None, "a route needs a name and a thought"
    cites = [str(c) for c in raw.get("cites") or []]
    by_insight = {i["id"]: i.get("evidence") or [] for i in ctx.ticked}
    cites = list(dict.fromkeys(e for c in cites for e in (by_insight[c] if c in by_insight else [c])))   # a pick named instead of its sources: its sources
    if not cites:
        return None, "a route with no cites is not shown"
    bad = [c for c in cites if c not in ctx.ix]
    if bad:
        return None, "cites an id that is not in play: " + ", ".join(bad)
    why, tension, sketch, risk = _fit(raw.get("why"), 400), _fit(raw.get("tension"), 400), _fit(raw.get("sketch"), 240) or thought, _fit(raw.get("risk"), 300)
    for text in (name, thought, why, tension, sketch, risk):
        if insights._ID_IN_TEXT.search(text):
            return None, "text names an internal id"
    risks = [r for r in (risk, UNCHECKED if ctx.derived(cites) else "") if r]
    rid = contract.mint("territory", f"{member['id']}:{name.lower()}")
    if rid in taken:
        rid = contract.mint("territory", f"{member['id']}:{name.lower()}:{thought.lower()}")
    if rid in taken:
        return None, "duplicate"
    t = {"id": rid, "name": name, "thought": thought, "why": why, "mood": "", "references": [], "risks": risks, "sketch": sketch,
         "tier": "stretch", "band": "stretch", "distance": 0.5, "crew": member["id"], "origin": origin, "state": "found", "status": "live",
         "evidence": cites[:12]}
    if tension:
        t["tension"] = tension
    if contract.lint({"territories": [t]}):
        return None, "text that is not meant for people"
    return t, ""


def _seed(t: dict, heading: str | None = None) -> dict:
    s = {"id": t["id"], "line": f"{t['name']}: {t['thought']}", "tension": t.get("tension") or t["why"], "mechanism": t["why"] or t["sketch"]}
    return {**s, "heading": heading} if heading else s


def _sort_all(llm, cands: list[dict]) -> dict:
    """The sort step (stage ``sort``): tier, and the idea group (routes that are versions of one idea share a label). The scorer never sees it."""
    if not cands:
        return {}
    seeds = [_seed(t) for t in cands]
    got, _ = llm("sort", prompt("sort"), json.dumps({"territories": [{k: s.get(k) for k in ("id", "line", "tension", "mechanism")} for s in seeds]},
                                                     ensure_ascii=False))
    by = {x["id"]: x for x in (got or {}).get("tiers") or [] if isinstance(x, dict) and "id" in x}
    out = {}
    for s in seeds:
        x = by.get(s["id"]) or {}
        tier, _defaulted = ladder.clean_tier(x.get("tier"))
        out[s["id"]] = (tier, str(x.get("group") or s["id"]).strip().lower())
    return out


def distance_of(llm, ctx: Ctx, cands: list[dict]) -> tuple[dict, list]:
    """({id: distance 0..1}, ids rated by word overlap) by ONE blind rating of all routes against the brief's core. A route the model did not rate gets a measure from
    word overlap with the core (never a made-up middle) and is listed in the second value."""
    if not cands:
        return {}, []
    u = {"brief": ctx.core, "routes": [{"id": t["id"], "name": t["name"], "thought": t["thought"], "sketch": t["sketch"]} for t in cands]}
    obj, _ = llm("distance", prompt("distance"), _dump(u))
    got = {}
    for r in (obj or {}).get("routes") or []:
        try:
            d = float(r.get("distance"))
        except (TypeError, ValueError, AttributeError):
            continue
        if r.get("id") and 0 <= d <= 1:
            got[r["id"]] = round(d, 2)
    missing = [t["id"] for t in cands if t["id"] not in got]
    core = " ".join(str(v) for v in ctx.core.values()) if isinstance(ctx.core, dict) else str(ctx.core)
    for t in cands:
        if t["id"] in missing:
            overlap = diversity.jaccard(f"{t['name']} {t['thought']} {t['sketch']}", core)
            got[t["id"]] = round(min(0.95, max(0.1, 1 - min(1.0, overlap / 0.25))), 2)
    return got, missing


def _checks(llm, ctx: Ctx, cands: list[dict], context: list[dict] | None = None) -> dict:
    """Sort and distance are independent of each other: two calls at once. ``context`` are routes already on the compass: they join the
    sort call so a new route's group can match an old one (their own tier and group are not changed)."""
    with ThreadPoolExecutor(max_workers=2) as ex:
        fs = ex.submit(_sort_all, llm, [*(context or []), *cands])
        fd = ex.submit(distance_of, llm, ctx, cands)
        sorted_, (dist, unrated) = fs.result(), fd.result()
    return {"sort": sorted_, "distance": dist, "unrated": unrated}


def _apply(t: dict, res: dict) -> dict:
    t = dict(t)
    tier, _ = res["sort"].get(t["id"], ("stretch", ""))
    t["tier"] = tier
    t["distance"] = res["distance"][t["id"]]
    t["band"] = contract.band_of(t["distance"])
    return t


def _live(ts: list[dict]) -> list[dict]:
    return [t for t in ts if t["status"] == "live"]
