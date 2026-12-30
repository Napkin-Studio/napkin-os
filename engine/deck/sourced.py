"""Sourced deck planning (features/deck-simple-plan.clan): when a Deck carries a brief and a greenlit route from Territories or Ideation,
the deck takes its story and its work from them instead of writing them again.

* ``source_map`` (code, no model): what the deck takes from each source, slide by slide: the brief's fields (its barrier, objection, media
  roles and measurement too, which the brief mapping does not read), the research findings and only the pins they and the route cite, the
  chosen route's world (its headlines, film, radio, social, email and in-venue lines), the Brand Clan's look; and the slides with no source.
* ``fill`` (ONE Sonnet call): stage b and stage d in their usual shapes, written from the map. In code afterwards: the campaign line and the
  idea are the route's (stages.carried_idea), the proposition and its reasons are the brief's, and every execution copy line must be found
  in the route's own words (a line that is not is dropped; a touchpoint left with none takes its own lines).
* Opus only for a slide the map lists with no source but a base in the brief (``gaps``), in one call writing just those fields.

Stage c still comes from the route with no model (from_territory). The files keep their shapes, so assemble, validate, the gate edits and
autopick read them as ever; autopick passes gates 2 and 3, so the person signs off once, at the storyline. ``DECK_SOURCED=0`` turns it off.
"""
from __future__ import annotations

import json
import re

from . import from_territory, spec

STAGE = "m"
MAP_FILE = "source_map.json"
#: The brief fields Brief Maker writes that the brief mapping (inputs.CLAN_FIELDS) does not read: the sourced path reads them as brief fields.
EXTRA_FIELDS = {"barrier": "barrier", "objection": "objection", "media_roles": "media_roles", "measurement": "measurement", "job": "job"}
#: A route's touchpoints, in the order a deck shows them: (key in route.world, label).
TOUCHPOINTS = (("headlines", "Posters and print"), ("social", "Social"), ("crm", "Email to owners"), ("seat", "In-venue line"),
               ("tv", "Film"), ("radio", "Radio"), ("lines", "Lines"))
#: Slide -> the sources it takes (the spine's story and work slides; the rest are built by the assembler from these).
SLIDES = (("objective", ["brief:objectives", "brief:background"]), ("real_question", ["brief:objectives", "brief:background"]),
          ("insight", ["brief:insight", "research findings"]), ("audience", ["brief:audience"]), ("proposition", ["brief:smp", "brief:reasons_to_believe"]),
          ("territory", ["greenlit routes"]), ("idea", ["route: lead line and thought"]), ("execution", ["route: touchpoints"]),
          ("channel_roles", ["brief:media_roles"]), ("measurement", ["brief:measurement", "brief:objectives"]),
          ("risks", ["route: risks", "brief:mandatories"]), ("competition", ["brief:competitor_context"]), ("investment", ["brief:budget_scope"]))
MAX_PINS = 40
_CONFIRM = re.compile(r"^\s*to confirm:\s*", re.I)


def on() -> bool:
    return spec.flag_on("DECK_SOURCED")


def applies(live: bool, kind: str, profile: dict | None, inp, terr_up) -> bool:
    """The sourced path runs: the switch is on, a live run of the agency kind whose type writes stages b, c and d, with a brief and a
    Territories/Ideation document carrying at least one sent or greenlit route still live."""
    if not (on() and live and kind == "agency" and terr_up and inp.has_brief()):
        return False
    if profile and not all(s in (profile.get("stages") or []) for s in ("b", "c", "d")):
        return False
    try:
        ids, _, _ = from_territory.sent_ids(terr_up[1])
    except (AttributeError, TypeError):
        return False
    live_ids = {t.get("id") for t in terr_up[1].get("territories") or [] if isinstance(t, dict) and t.get("status") != "killed"}
    return any(i in live_ids for i in ids)


def clean(v):
    """A brief value without its 'To confirm:' prefixes (lists and dicts too)."""
    if isinstance(v, str):
        return _CONFIRM.sub("", v).strip()
    if isinstance(v, list):
        return [clean(x) for x in v if clean(x)]
    if isinstance(v, dict):
        return {k: clean(x) for k, x in v.items() if clean(x)}
    return v


def _confirm_marked(v) -> bool:
    if isinstance(v, str):
        return bool(_CONFIRM.match(v))
    if isinstance(v, list):
        return any(_confirm_marked(x) for x in v)
    if isinstance(v, dict):
        return any(_confirm_marked(x) for x in v.values())
    return False


def add_brief_extras(inp, brief_raw: dict | None) -> list:
    """Brief Maker's barrier, objection, media roles, measurement and job as brief fields the deck can cite (brief:<field>), on the sourced
    path only. A field the brief already has is never replaced. Returns the fields added."""
    added = []
    for fid, key in EXTRA_FIELDS.items():
        v = (brief_raw or {}).get(key)
        if fid in inp.brief or v in (None, "", [], {}):
            continue
        inp.brief[fid] = {"value": v, "kind": "brief-maker", "mark": "", "fact_refs": [], "reason": None, "rejected_attempt": None,
                          "review": None, "rival": None}
        added.append(fid)
    return added


def route_of(terr_up, rid: str) -> dict:
    return next((t for t in (terr_up[1].get("territories") or []) if isinstance(t, dict) and t.get("id") == rid), {}) if terr_up else {}


def touchpoints(route: dict) -> list:
    """``[{key, label, lines}]``: the route's world, one entry per touchpoint that holds words (the words as the route has them)."""
    w = route.get("world") if isinstance(route.get("world"), dict) else {}
    out = []
    for key, label in TOUCHPOINTS:
        v = w.get(key)
        if key == "headlines" and isinstance(v, dict):
            lines = [x for x in v.values() if isinstance(x, str)]
        elif key in ("tv", "radio") and isinstance(v, list):
            lines = [str(x.get("text") or "") for x in v if isinstance(x, dict)]
        elif isinstance(v, list):
            lines = [x for x in v if isinstance(x, str)]
        elif isinstance(v, str):
            lines = [v]
        else:
            lines = []
        lines = [" ".join(x.split()) for x in lines if x and x.strip()]
        if lines:
            out.append({"key": key, "label": label, "lines": lines})
    return out


def _cited_pins(inp, route: dict) -> list:
    """The pins the research findings, the route and the brief cite (never the whole research), at most MAX_PINS."""
    ids = []
    for f in inp.findings.values():
        if f.get("status") != "rejected":
            ids += [c for c in f.get("cites") or [] if isinstance(c, str)]
    ids += [e for e in route.get("evidence") or [] if isinstance(e, str) and e.startswith("f_")]
    for fld in inp.brief.values():
        ids += [r for r in fld.get("fact_refs") or [] if isinstance(r, str)]
    out = []
    for i in dict.fromkeys(ids):
        f = inp.facts.get(i)
        if f and i not in inp.rejected_pins:
            out.append({"id": i, "text": f"{f.get('key')} = {f.get('value')} {f.get('unit', '') if f.get('unit') != 'text' else ''}".strip(),
                        "market": f.get("market"), "as_of": f.get("as_of"), "confidence": f.get("confidence")})
    return out[:MAX_PINS]


def _brand_line(brand: dict | None) -> dict | None:
    if not isinstance(brand, dict):
        return None
    from . import look   # noqa: PLC0415
    t = look.brand_tokens(brand)
    return {"name": t.get("name"), "colours": t.get("colours"), "fonts": t.get("fonts"), "logo": bool(t.get("logos")),
            "examples": len(brand.get("_example_files") or []), "imagery_bans": t.get("imagery_bans") or []}


def gaps(inp, reqs: dict | None) -> list:
    """The slides with no source: ``[{slide, why, base}]``; ``base`` is the brief's or the requirements' words a writer could build on
    (None: the slide is left out, said here)."""
    rows = (reqs or {}).get("requirements") or []
    scoring = (reqs or {}).get("scoring") or []
    inn = next((str(r.get("text") or r.get("criterion") or "") for r in list(scoring) + list(rows)
                if isinstance(r, dict) and "innovat" in str(r.get("text") or r.get("criterion") or "").lower()), None)
    return [{"slide": "innovation", "why": "no source names how the plan works harder than its media list", "base": inn},
            {"slide": "concept", "why": "no source holds a manifesto or a three-year stretch; the route's film is shown as an execution", "base": None}]


def source_map(inp, reqs: dict | None, c: dict, terr_up, brand: dict | None = None) -> dict:
    """What the deck takes from each source (code, no model). ``c`` is stage c from the route; its chosen route is the idea's."""
    route = route_of(terr_up, c.get("chosen"))
    brief = {fid: {"text": clean(f.get("value")), "ref": f"brief:{fid}", **({"to_confirm": True} if _confirm_marked(f.get("value")) else {})}
             for fid, f in inp.brief.items() if f.get("value") not in (None, "", [], {})}
    findings = [{"id": i, "text": f.get("statement"), "status": f.get("status"), "cites": f.get("cites") or []}
                for i, f in inp.findings.items() if f.get("status") != "rejected"]
    lead = (route.get("world") or {}).get("lead") if isinstance(route.get("world"), dict) else None
    carried = None
    for t in c.get("territories") or []:
        if t.get("id") == c.get("chosen"):
            from .stages import carried_idea   # noqa: PLC0415
            carried = carried_idea(t)
    return {"stage": "source_map", "produced_by": "deck.sourced (code, no model call)",
            "brief": brief, "research": {"findings": findings, "pins": _cited_pins(inp, route)},
            "route": {"id": route.get("id"), "name": route.get("name"), "thought": route.get("thought"), "why": route.get("why"),
                      "tension": route.get("tension"), "risks": route.get("risks") or [], "lead": lead,
                      "line": (carried or {}).get("campaign_line"), "touchpoints": touchpoints(route),
                      "evidence": [e for e in route.get("evidence") or [] if isinstance(e, str)]},
            "other_routes": [{"id": t.get("id"), "name": t.get("name"), "thought": t.get("thought")} for t in c.get("territories") or []
                             if t.get("id") != c.get("chosen")],
            "requirements": [{k: r.get(k) for k in ("id", "kind", "text") if r.get(k)} for r in (reqs or {}).get("requirements") or [] if isinstance(r, dict)],
            "brand": _brand_line(brand),
            **({"ideation": {"insights": inp.ideation.get("insights") or []}} if (getattr(inp, "ideation", None) or {}).get("insights") else {}),
            "slides": [{"slide": s, "from": f} for s, f in SLIDES],
            "no_source": gaps(inp, reqs),
            "to_confirm": sorted(k for k, v in brief.items() if v.get("to_confirm"))}


def _norm(s) -> str:
    return re.sub(r"[^a-z0-9]+", " ", str(s or "").lower()).strip()


def keep_route_copy(executions: list, tps: list, voice: dict | None = None) -> list:
    """Each execution's copy cut to lines the route holds (normalised match, inside one of its touchpoint lines); a touchpoint whose lines
    were all dropped takes its own first lines. An execution naming no known touchpoint keeps only lines found anywhere in the route.
    deck-carry fix 3: with a Brand Clan voice, a line that breaks one of its testable rules (inputs.voice_checks) is dropped too, and a
    touchpoint's own first lines are taken from those that keep the voice; a line is never rewritten."""
    from .inputs import breaks_voice, voice_checks   # noqa: PLC0415
    vc = voice_checks(voice)
    ok = lambda l: not breaks_voice(l, vc)   # noqa: E731
    by = {t["key"]: t for t in tps}
    every = [_norm(x) for t in tps for x in t["lines"]]
    out = []
    for x in executions or []:
        if not isinstance(x, dict):
            continue
        tp = by.get(str(x.get("from") or ""))
        pool = [_norm(l) for l in tp["lines"]] if tp else every
        copy = [l for l in x.get("copy") or [] if isinstance(l, str) and _norm(l) and any(_norm(l) in p for p in pool) and ok(l)]
        if not copy and tp:
            copy = [l for l in tp["lines"] if ok(l)][:3]
        if copy:
            out.append({**x, "copy": copy})
    return out


_STOP = frozenset("the a an and or of to in on for your our it its is be by with from that this not as at".split())


def _words(s) -> set:
    return {w for w in _norm(s).split() if len(w) > 2 and w not in _STOP}


def place_messages(d: dict, reqs: list, tps: list, voice: dict | None = None) -> list:
    """Each message requirement no work carries yet (stages.unplaced_messages) gets the route's own line that says it, when one does: the
    line sharing at least two thirds of the message's words goes into the execution of its touchpoint (else the first) and into
    ``messages``. Never a new line. Returns the requirement ids placed."""
    from .stages import unplaced_messages   # noqa: PLC0415
    from .inputs import breaks_voice, voice_checks   # noqa: PLC0415
    vc = voice_checks(voice)   # deck-carry fix 3: a route line that breaks the client's voice never carries a message either
    placed = []
    for g in unplaced_messages(d, reqs):
        want = _words(_CONFIRM.sub("", re.sub(r"^[^:]{0,60}:\s*", "", g["text"])))
        best, score = None, 0.0
        for t in tps:
            for line in t["lines"]:
                if breaks_voice(line, vc):
                    continue
                s = len(want & _words(line)) / len(want) if want else 0.0
                if s > score:
                    best, score = (t["key"], line), s
        if not best or score < 2 / 3 or not d.get("executions"):
            continue
        x = next((e for e in d["executions"] if e.get("from") == best[0]), d["executions"][0])
        if best[1] not in x["copy"]:
            x["copy"] = [*x["copy"], best[1]]
        d["messages"] = [m for m in d.get("messages") or [] if isinstance(m, dict) and m.get("req") != g["req"]] + [{"req": g["req"], "line": best[1]}]
        placed.append(g["req"])
    return placed


def _proposition(b: dict, inp) -> None:
    """The proposition is the brief's single-minded proposition and its reasons to believe, word for word."""
    smp = clean((inp.brief.get("smp") or {}).get("value"))
    pr = b["proposition"] = dict(b["proposition"]) if isinstance(b.get("proposition"), dict) else {}
    if isinstance(smp, str) and smp:
        pr["line"] = smp
    rtbs = clean((inp.brief.get("reasons_to_believe") or {}).get("value"))
    if isinstance(rtbs, list) and rtbs and not pr.get("rtbs"):
        pr["rtbs"] = [{"text": r, "refs": ["brief:reasons_to_believe"]} for r in rtbs if isinstance(r, str)]


def _user(smap: dict, voice: dict | None = None) -> str:
    shown = {k: v for k, v in smap.items() if k not in ("stage", "produced_by", "slides", "brand")}
    out = f"<source_map>\n{json.dumps(shown, ensure_ascii=False)}\n</source_map>"
    if voice:   # deck-carry fix 3: the copy lines are picked from the route's words, in the client's voice (never written, never evidence)
        out += ("\n<brand_voice>How the client's brand speaks. For each execution's copy, pick the route's lines that keep to this voice and "
                "never one that breaks a rule; still copy them word for word. A style guide only: never evidence, never cited, and it changes "
                "no other field.\n" + json.dumps(voice, ensure_ascii=False) + "\n</brand_voice>")
    return out


def finish(obj: dict, inp, smap: dict, c: dict) -> tuple[dict, dict]:
    """The model's reply as stage b and stage d, with the sources' words put back in code. Raises ValueError when it holds neither."""
    b = dict(obj.get("storyline") or {}) if isinstance(obj.get("storyline"), dict) else {}
    d = dict(obj.get("idea") or {}) if isinstance(obj.get("idea"), dict) else {}
    if not b or not d:
        raise ValueError("the map-and-fill reply held no storyline or no idea")
    _proposition(b, inp)
    from .stages import carried_idea   # noqa: PLC0415
    chosen = next((t for t in c.get("territories") or [] if t.get("id") == c.get("chosen")), None)
    fixed = carried_idea(chosen)
    if fixed:
        d.update(fixed)
        d["idea_from"] = {"territory": chosen["id"], "name": chosen.get("name")}
    d["executions"] = keep_route_copy(d.get("executions") or [], smap["route"]["touchpoints"], getattr(inp, "brand_voice", None))
    for n, x in enumerate(d["executions"], 1):
        x.setdefault("id", f"e{n}")
        x.setdefault("answer", "")
        x.setdefault("role", "")
        x.setdefault("channel", x.get("from") or "")
    placed = place_messages(d, smap.get("requirements") or [], smap["route"]["touchpoints"], getattr(inp, "brand_voice", None))
    if placed:
        d["messages_from_route"] = placed
    ch = d.get("chain") if isinstance(d.get("chain"), dict) else None
    if ch and fixed and str(ch.get("idea_phrase") or "") not in fixed["idea"]:
        ch["idea_phrase"] = " ".join(fixed["idea"].split()[:8])
    if ch and isinstance(b.get("proposition"), dict) and str(ch.get("strategy_phrase") or "") not in str(b["proposition"].get("line") or ""):
        ch["strategy_phrase"] = str(b["proposition"].get("line") or "")
    b.update(stage="b_storyline", sourced=True, produced_by=f"live claude-sonnet-5-5 {MARK}: one map-and-fill call)")
    d.update(stage="d_idea_and_executions", sourced=True, produced_by=f"live claude-sonnet-5-5 {MARK}: the same map-and-fill call)")
    return b, d


#: The parts a person may ask to be written fresh instead of reused from the sources (inputs.fresh_parts; owner, 2026-12-08). Each is
#: written by today's writer for that part only: the storyline by stage b (Opus), the idea, the executions, the plan and measurement, and
#: the case (competition, risks, chain, innovation, concept) by stage d's own parts (Opus). The rest stays the map-and-fill's.
FRESH_PARTS = ("storyline", "idea", "executions", "plan", "case")


def check_fresh(v) -> list:
    """The fresh parts asked for, sorted and unique; ValueError for anything that is not a list of FRESH_PARTS names."""
    if v in (None, []):
        return []
    if not isinstance(v, list) or not all(isinstance(x, str) and x in FRESH_PARTS for x in v):
        raise ValueError(f"fresh_parts must be a list of: {', '.join(FRESH_PARTS)}")
    return sorted(set(v), key=FRESH_PARTS.index)


def fill(inp, smap: dict, c: dict, profile: dict | None = None, fresh=(), st: dict | None = None) -> tuple[dict, dict, dict]:
    """``(stage b, stage d, usage)``: one Sonnet call from the source map, then finish(). Opus is called only for a part the person asked
    to be written fresh (``fresh``, write_fresh) and for a slide with no source but a base in the brief (gap_fill)."""
    from . import stages   # noqa: PLC0415
    obj, usage = stages._call(STAGE, _user(smap, getattr(inp, "brand_voice", None)), stages._sysmsg("m_map_fill.md", STAGE, profile))
    b, d = finish(obj, inp, smap, c)
    usages = [usage]
    fresh = check_fresh(list(fresh or []))
    if "storyline" in fresh:   # today's storyline writer; the work below is then written against it
        nb, u = stages.storyline(inp, {**(st or {}), "c": c}, profile)
        b = {**nb, "sourced": True, "fresh": True}
        usages.append(u)
    dparts = [p for p in fresh if p != "storyline"]
    if dparts:
        got, us = write_fresh(inp, {**(st or {}), "b": b, "c": c}, profile, dparts, d, smap)
        d.update(got)
        if "idea" in dparts:
            d.pop("idea_from", None)   # the idea is no longer the route's
        usages += us
    if fresh:
        d["fresh"] = fresh
    todo = [g for g in smap.get("no_source") or [] if g.get("base")]
    if todo:
        extra, u = gap_fill(smap, d, todo, profile)
        d.update(extra)
        usages.append(u)
    total = stages._sum(usages)
    names = ["map_and_fill"] + [u.get("part") or ("storyline" if n == 1 and "storyline" in fresh else "gaps") for n, u in enumerate(usages[1:], 1)]
    total["parts"] = [{"part": nm, "model": u.get("model"), "calls": u.get("calls", 1), "usd": u.get("usd"), "secs": u.get("secs")}
                      for nm, u in zip(names, usages)]   # what each call cost: the map-and-fill and each part written fresh
    return b, d, total


def evidence_lines(smap: dict) -> str:
    """The research a part written fresh reads: the findings and the pins the map carries (never the whole research), one citable line each."""
    r = smap.get("research") or {}
    lines = [f"[{p['id']}] {p.get('text')} (as of {p.get('as_of')}, {p.get('confidence')})" for p in r.get("pins") or []]
    lines += [f"[{f['id']}] FINDING ({f.get('status')}): {f.get('text')}" for f in r.get("findings") or []]
    return "\n".join(lines)


def write_fresh(inp, st: dict, profile: dict | None, parts: list, d: dict, smap: dict | None = None) -> tuple[dict, list]:
    """The parts of stage d the person asked to be written fresh, each by stage d's own part (Opus, today's prompts and input), and only
    those: ``({field: value}, [usage])``. The idea part leaves out the route's fixed line; executions are written for the channels the
    map-and-fill chose (or the new idea's plan); plan and case read the executions as they now stand."""
    from . import stages as S   # noqa: PLC0415
    user, reqs, fixed, _ = S.idea_input(inp, st, keep_route="idea" not in parts, evidence=evidence_lines(smap) if smap else None)
    system = S._sysmsg("d_idea.md", "d", profile)
    msgs = S.message_requirements(reqs)
    texts = {m["id"]: m["text"] for m in msgs}
    usages: list = []
    out: dict = {}
    head = None
    if "idea" in parts:
        head = S._part("idea", "d_idea", user + S._idea_part_text(msgs), system, usages)
        out.update({k: head[k] for k in ("campaign_line", "idea", "how_it_answers") if head.get(k)})
    core = {k: (out.get(k) or d.get(k)) for k in ("campaign_line", "idea", "how_it_answers") if out.get(k) or d.get(k)}
    if "executions" in parts:
        raw = head.get("executions") if head else [{"id": x.get("id"), "channel": x.get("channel"), "carries": []} for x in d.get("executions") or []]
        plan = S._exec_plan(raw, msgs)
        ctx = f"\n<idea>{json.dumps(core, ensure_ascii=False)}</idea>\n<execution_plan>{json.dumps(plan, ensure_ascii=False)}</execution_plan>"
        written, lines = {}, []
        for n, i in enumerate(range(0, len(plan), S.EXEC_BATCH), 1):
            batch = plan[i:i + S.EXEC_BATCH]
            got = S._part(f"exec_{n}", "d_exec", user + ctx + S.voice_block(inp) + S._exec_part_text(batch, texts), system, usages, expect={"batch": batch, "plan": plan})
            written.update({pid: {**x, "id": pid} for pid, x in S._match(got.get("executions"), batch, plan).items()})
            lines += [m for m in got.get("messages") or [] if isinstance(m, dict) and m.get("req")]
        out["executions"] = [written[p["id"]] for p in plan if p["id"] in written]
        out["messages"] = lines
    work = [{k: x.get(k) for k in ("id", "channel", "role", "copy", "answer")} for x in out.get("executions") or d.get("executions") or []]
    ctx = f"\n<idea>{json.dumps(core, ensure_ascii=False)}</idea>\n<executions>{json.dumps(work, ensure_ascii=False)}</executions>"
    from . import profiles   # noqa: PLC0415
    wanted = profiles.wanted_types(profile)   # type-flows: only the fields this deck type's slides use
    pf, cf = S.part_fields(S.PLAN_FIELDS, wanted), S.part_fields(S.CASE_FIELDS, wanted)
    if "plan" in parts and pf:
        out.update(S._owned(S._part("plan", "d_plan", user + ctx + (S.PLAN_PART if wanted is None else S.plan_part(pf)), system, usages,
                                    expect=None if wanted is None else {"fields": pf}), S.PLAN_FIELDS))
    if "case" in parts and cf:
        meas = out.get("measurement") if isinstance(out.get("measurement"), list) else d.get("measurement") or []
        out.update(S._owned(S._part("case", "d_case", user + ctx + f"\n<measurement>{json.dumps(meas, ensure_ascii=False)}</measurement>"
                                    + (S.CASE_PART if wanted is None else S.case_part(cf)), system, usages,
                                    expect=None if wanted is None else {"fields": cf}), S.CASE_FIELDS))
    return out, usages


def gap_fill(smap: dict, d: dict, todo: list, profile: dict | None = None) -> tuple[dict, dict]:
    """One Opus call (stage d's model) for the slides with no source but a base: only their fields come back."""
    from . import stages   # noqa: PLC0415
    fields = {"innovation": "innovation{title,points[{text,refs,basis}]}", "concept": "concept{platform,key_visual,manifesto,script,stretch}"}
    asked = [g for g in todo if g["slide"] in fields]
    if not asked:
        return {}, {"calls": 0, "usd": 0}
    user = (_user(smap) + f"\n<idea>{json.dumps({k: d.get(k) for k in ('campaign_line', 'idea', 'executions')}, ensure_ascii=False)}</idea>"
            f"\n<part name=\"gaps\">Write ONLY these keys as one JSON object: {', '.join(fields[g['slide']] for g in asked)}. Base each on: "
            + "; ".join(f"{g['slide']}: {g['base']}" for g in asked) + "</part>")
    with stages._checked_as("d_gap"):
        obj, u = stages._call("d", user, stages._sysmsg("d_idea.md", "d", profile))
    return {g["slide"]: obj[g["slide"]] for g in asked if isinstance(obj.get(g["slide"]), dict)}, u


#: What stage b's and d's produced_by say on the sourced path (deck.meta.stages reads them).
MARK = "(sourced"
#: The slides whose headline a sourced deck takes from the brief: stage e never narrows them (the fit judge reads the brief restating
#: itself as unsupported; the brief is the client's word, and the person signs it off at the storyline gate).
KEPT_TYPES = ("insight", "proposition")


def is_sourced_deck(deck: dict) -> bool:
    return MARK in str(((deck.get("meta") or {}).get("stages") or {}).get("b") or "")


def keeps_brief_words(deck: dict, slide: dict, refs) -> bool:
    """True for a sourced deck's insight or proposition slide that cites the brief: its headline is not narrowed by stage e."""
    return slide.get("type") in KEPT_TYPES and is_sourced_deck(deck) and any(str(r).startswith("brief:") for r in refs or [])


def view(smap: dict | None) -> dict | None:
    """``run.sources``: the map in the words the gate screen can show (None when the deck was not planned from sources)."""
    if not isinstance(smap, dict):
        return None
    return {"slides": smap.get("slides"), "route": {k: (smap.get("route") or {}).get(k) for k in ("id", "name", "line")},
            "touchpoints": [t["label"] for t in (smap.get("route") or {}).get("touchpoints") or []],
            "brief_fields": sorted((smap.get("brief") or {}).keys()), "findings": len((smap.get("research") or {}).get("findings") or []),
            "pins": len((smap.get("research") or {}).get("pins") or []), "brand": smap.get("brand"),
            "no_source": smap.get("no_source"), "to_confirm": smap.get("to_confirm"), "fresh": smap.get("fresh") or [],
            "parts": list(FRESH_PARTS)}
