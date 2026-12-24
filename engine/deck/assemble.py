"""Assemble deck.json from the inputs and the recorded stage outputs. No model calls.

The assembler decides structure (which slides, in what order, what each must carry) from the
agency response-deck convention (PLAN.md §3) and fills each slide from the stages' outputs,
the brief and the research. Every slide records its claims with refs, its requirement ids and
its status. Human-only parts become labelled placeholders, never invented content.
"""
from __future__ import annotations

import datetime as _dt
import json
import re

from . import from_territory, intake, less_text, profiles, spec, storyline_edit
from .inputs import answered_question
from .refs import Resolver, answer_text, fmt, prompt_sentences

#: requirement kind -> slide types that answer it (stage b can override per requirement)
REQ_HOME = {
    "objective": ["objective", "brief_restated", "measurement"], "audience": ["audience"],
    "scope": ["channel_roles", "process"], "message": ["proposition", "idea"],
    "tone": ["guardrails"], "mandatory": ["guardrails"], "selection": ["credentials"],
    "commercial": ["investment"], "team": ["team"], "timing": ["timeline"],
}
#: UAT 2026-12-10 (creative work session, R1 'showing the creative routes as work in progress' unanswered): a scope requirement that asks to
#: see the routes is answered where the routes are shown, as well as on its scope homes.
_ROUTES_SCOPE = re.compile(r"\b(?:creative\s+|strategic\s+)?(?:routes|territories|directions|concepts|platforms)\b", re.I)
ROUTE_HOMES = ["territory_choice", "territory"]


#: UAT 2026-12-10 (a credentials deck answered 4 of 6 requirements): 'show them who we are' is answered where the agency shows itself (its
#: work and its team); 'show work like theirs' where its past work is.
_WHO_WE_ARE = re.compile(r"(?i)\bwho\s+we\s+are\b|\babout\s+(?:us|the\s+agency)\b|\bwho\s+the\s+agency\s+is\b|\bintroduc\w*\s+(?:us|the\s+agency|ourselves)\b")
_PAST_WORK = re.compile(r"(?i)\b(?:example|past|previous|relevant|comparable|similar)\s+(?:\w+\s+)?work\b|\bwork\s+like\b|\bcase\s+stud(?:y|ies)\b|\bcredentials\b|\btrack\s+record\b")
_TEAM_ASK = re.compile(r"(?i)\bwho\s+the\s+team\s+is\b|\bmeet\s+the\s+team\b|\bthe\s+(?:people|team)\s+(?:who|that)\s+(?:would|will)\b")


def req_homes(r: dict) -> list:
    """The slide types that answer requirement ``r`` by its kind (REQ_HOME); a scope requirement that asks to see the creative routes
    (``_ROUTES_SCOPE``) is answered by the routes slides too (ROUTE_HOMES); one that asks who the agency is (``_WHO_WE_ARE``) by its
    work and team, one that asks for work like the client's (``_PAST_WORK``) by its work, one that asks who the team is by the team."""
    homes = list(REQ_HOME.get(r.get("kind"), []))
    text = str(r.get("text") or "")
    if r.get("kind") == "scope" and _ROUTES_SCOPE.search(text):
        homes += [h for h in ROUTE_HOMES if h not in homes]
    extra = (["credentials", "team"] if _WHO_WE_ARE.search(text) else []) + (["credentials"] if _PAST_WORK.search(text) else []) \
        + (["team"] if _TEAM_ASK.search(text) else [])
    homes += [h for h in dict.fromkeys(extra) if h not in homes]
    return homes


REQ_OVERRIDE = {"r_scope_eval": ["measurement"], "r_scope_creative": ["territory_choice", "execution"],
                "r_scope_strategy": ["real_question", "audience", "proposition"],
                "r_pr_inhouse": ["channel_roles"], "r_phone_reluctance": ["audience", "execution", "innovation"],
                "r_aim": ["brief_restated"], "r_obj_misconceptions": ["real_question", "insight"],
                "r_framework": ["investment", "timeline"]}


def _normalize(st: dict) -> dict:
    """Stage outputs with refs in the deck's form: a live model sometimes writes a brief field as
    doc:brief#<field> or brief#<field> (both mean brief:<field>), or packs two refs into one string. Anything else is left for the
    validator to judge (unknown_ref)."""
    def ref(r):
        if isinstance(r, str):
            for pre in ("doc:brief#", "brief#"):
                if r.startswith(pre):
                    return "brief:" + r[len(pre):]
        return r
    def walk(x):
        if isinstance(x, dict):
            split = lambda v: [p.strip() for r in v for p in (re.split(r"[;,]\s*", r) if isinstance(r, str) else [r]) if p]   # "a; b" is two refs
            one = lambda v: ref(split([v])[0]) if isinstance(v, str) and v.strip() else v   # a single ref field keeps its first
            return {k: ([ref(r) for r in split(v)] if k.endswith("refs") and isinstance(v, list) else one(v) if k == "ref" else walk(v)) for k, v in x.items()}
        if isinstance(x, list):
            return [walk(v) for v in x]
        return x
    out = {k: walk(v) for k, v in st.items()}
    if isinstance(out.get("c"), dict):   # UAT RT3: a stage c recorded before the tool was renamed still says it on a re-rendered deck
        out["c"] = old_tool_words(out["c"])
    return out


#: The removed Territories tool as a stage c recorded before features/territories-removal named it: (pattern, the words now used).
_OLD_TOOL = ((re.compile(r"\bthe Territories judge\b"), "the blind judge"), (re.compile(r"\bTerritories judge\b"), "blind judge"),
             (re.compile(r"\b(from|in) Territories\b"), r"\1 Ideation"))


def old_tool_words(x):
    """``x`` with every string's old tool name in the words used now (from_territory.SOURCE_TOOL, the blind judge); a copy."""
    if isinstance(x, str):
        for pat, now in _OLD_TOOL:
            x = pat.sub(now, x)
        return x
    if isinstance(x, dict):
        return {k: old_tool_words(v) for k, v in x.items()}
    if isinstance(x, list):
        return [old_tool_words(v) for v in x]
    return x


#: Slide types that are structure, not claims: they keep their status when the input is thin.
STRUCTURAL_TYPES = ("appendix", "requirement_trace", "appendix_sources", "conflicts", "questions")


def _intake_apply(inp, st: dict) -> None:
    """Put stage a0's fields into the brief where it is empty (intake.apply_a0), once. A brief-only
    run has no a0 and nothing changes."""
    if st.get("a0"):
        if not inp.intake:
            inp.intake = st["a0"]
        intake.apply_a0(inp, st["a0"])


def _label_thin(S: list, inp) -> None:
    """A slide resting on thin input is drafted, never from_source: when the deck is built from a
    prompt (and documents) alone, every claim slide; otherwise a slide citing a brief field only an
    intake stage proposed. The status rules of the other slides are unchanged."""
    thin = intake.tier(inp)["tier"] in spec.THIN_TIERS
    proposed = {f"brief:{fid}" for fid, f in inp.brief.items() if f.get("from_intake") and f.get("kind") == "proposal"}
    for sl in S:
        if sl["status"] != "from_source" or sl["type"] in STRUCTURAL_TYPES or sl.get("supplied"):
            continue   # a slide the person supplied (answer or document) is their own input, however thin the rest is
        if thin or any(r.split(".")[0] in proposed for r in slide_refs(sl)):
            sl["status"] = "drafted"


def _flat_text_blocks(blocks: list) -> list:
    """A text-like block whose ``text`` is a list (a model's ["The half that wants it: …", "The half that doubts it: …"]) becomes one block of the
    same kind per item: a client slide never shows a Python list (UAT round 4: slide 7 printed "['The half that wants it: …', …]")."""
    out = []
    for b in blocks or []:
        t = b.get("text") if isinstance(b, dict) else None
        if isinstance(t, (list, tuple)):
            out += [{**b, "text": str(x).strip()} for x in t if str(x).strip()]
        elif isinstance(b, dict) and b.get("kind") == "kv" and isinstance(b.get("items"), list):
            # a kv value that is a list (a territory's risks: ['Category safety: …', …]) is its items as sentences, never a printed list
            # (UAT round 4: the brief deck's territory slides and its PDF appendix printed "['Category safety: …', …]")
            rows = []
            for row in b["items"]:
                if isinstance(row, (list, tuple)) and len(row) == 2 and isinstance(row[1], (list, tuple)):
                    row = [row[0], " ".join(_sentence(x) for x in row[1] if str(x).strip())]
                rows.append(row)
            out.append({**b, "items": rows})
        else:
            out.append(b)
    return out


def _sentence(x) -> str:
    """One item of a list as a sentence: trimmed, ending with a stop."""
    t = str(x).strip()
    return t if not t or t[-1] in ".!?" else t + "."


#: A parenthetical that is a planner's working note, not a line for the room: '(Once a cleaning-performance test is held, move to the stronger
#: "cleans as well as" version.)'. It leaves the slide for its notes (UAT round 4: slide 8's proposition carried one).
_PLANNER_NOTE = re.compile(r"\s*\((?:once|when|until|after|before|if|note|nb|n\.b\.|planner|tbc|to confirm|to settle|move to|swap|switch to|replace|upgrade|"
                           r"use the stronger|later|for now)\b[^()]{6,}\)", re.I)


def take_planner_notes(text):
    """``(text without its planner notes, [the notes, word for word])``."""
    if not isinstance(text, str) or "(" not in text:
        return text, []
    notes = [m.group(0).strip()[1:-1].strip() for m in _PLANNER_NOTE.finditer(text)]
    if not notes:
        return text, []
    return re.sub(r"\s+([.,;:!?])", r"\1", _PLANNER_NOTE.sub("", text)).strip(), notes


def _scrub_planner_notes(S: list) -> None:
    """Every slide's title, label and block words without planner notes; each note goes to that slide's notes, word for word."""
    keys = ("text", "title", "from", "to", "statement")
    for sl in S:
        found = []
        sl["title"], n = take_planner_notes(sl.get("title"))
        found += n
        if isinstance(sl.get("label"), str):
            sl["label"] = take_planner_notes(sl["label"])[0]
        for b in sl.get("blocks") or []:
            for k in keys:
                if isinstance(b.get(k), str):
                    b[k], n = take_planner_notes(b[k])
                    found += n
            for it in b.get("items") or []:
                if isinstance(it, dict) and isinstance(it.get("text"), str):
                    it["text"], n = take_planner_notes(it["text"])
                    found += n
            if isinstance(b.get("lines"), list):
                b["lines"] = [take_planner_notes(x)[0] if isinstance(x, str) else x for x in b["lines"]]
        for c in sl.get("claims") or []:
            if isinstance(c, dict) and isinstance(c.get("text"), str):
                c["text"] = take_planner_notes(c["text"])[0]
        if found:
            note = "Planner's note (not for the room): " + " ".join(dict.fromkeys(found))
            sl["notes"] = "\n\n".join(x for x in [sl.get("notes") or "", note] if str(x).strip())


def _drop_repeated_items(S: list) -> None:
    """A bullet that only says again what two or more of its list's other bullets say, word for word (the brief's whole objective beside the
    two requirements cut from it), leaves the list; its full words go to the notes (UAT round 4: slide 2 said one point twice)."""
    norm = lambda t: re.sub(r"[^\w%£$€]+", " ", str(t or "")).strip().lower()   # noqa: E731
    for sl in S:
        for b in sl.get("blocks") or []:
            items = b.get("items")
            if b.get("kind") != "bullets" or not isinstance(items, list) or len(items) < 3:
                continue
            texts = [norm(i.get("text") if isinstance(i, dict) else i) for i in items]
            drop = [k for k, t in enumerate(texts)
                    if sum(1 for j, o in enumerate(texts) if j != k and o and len(o) < len(t) and o in t) >= 2]
            if drop:
                gone = [items[k].get("text") if isinstance(items[k], dict) else str(items[k]) for k in drop]
                b["items"] = [it for k, it in enumerate(items) if k not in drop]
                sl["notes"] = "\n\n".join(x for x in [sl.get("notes") or "", "Said in full in the brief: " + " ".join(gone)] if str(x).strip())


#: deck-carry fix 3: the note an execution's copy line takes when it breaks the client's Brand Clan voice (inputs.voice_checks).
VOICE_NOTE = "Off the work, it breaks the client's voice:"


def _research_refs(c: dict) -> int:
    """How many evidence ids (research pins and findings, not the brief's words) an insight candidate cites."""
    return len({r for r in list(c.get("refs") or []) + list(c.get("from_refs") or []) if isinstance(r, str) and r.startswith(("f_", "fi_"))})


def upstream_pick(passing: list, inp) -> str | None:
    """deck-carry fix 2 (owner, 2026-12-10): among the candidates that passed the insight judge (best first), the id of one stage b took
    from Ideation (``from`` ideation, its observation an Ideation insight's words) that a person chose upstream (ticked on the board, or
    behind a route sent) and that cites at least as much research as the judge's first; None when there is none, so the judge's order stands."""
    ide = [i for i in ((getattr(inp, "ideation", None) or {}).get("insights") or []) if i.get("chosen_upstream") or i.get("behind_routes")]
    if not passing or not ide:
        return None
    key = lambda t: set(re.sub(r"\W+", " ", str(t or "").lower()).split())   # noqa: E731
    best = _research_refs(passing[0])
    for c in passing:
        if str(c.get("from") or "").lower() != "ideation" or _research_refs(c) < best:
            continue
        w = key(c.get("observation"))
        if any(len(w & key(i["text"])) >= 0.7 * max(1, len(key(i["text"]))) for i in ide):
            return str(c["id"])
    return None


def cite_answers(node, inp):
    """deck-carry fix 1 (owner, 2026-12-10: when research was done, its answers are what the deck stands on): every ``refs`` list in stage b
    that cites a pin a research answer (inputs.apply_research_notes: a finding of kind ``research_answer``) cites gains that answer's id
    after the pin, so the slide cites the question the research answered and not only the bare figure. Never an id the deck does not hold;
    the pins stay. A copy; ``node`` unchanged with no answers."""
    by_pin: dict = {}
    for fid, f in (getattr(inp, "findings", None) or {}).items():
        if isinstance(f, dict) and f.get("kind") == "research_answer" and f.get("status") != "rejected":
            for c in f.get("cites") or []:
                by_pin.setdefault(c, []).append(fid)
    if not by_pin:
        return node

    def walk(x):
        if isinstance(x, list):
            return [walk(y) for y in x]
        if not isinstance(x, dict):
            return x
        out = {k: walk(v) for k, v in x.items()}
        if isinstance(x.get("refs"), list) and any(r in by_pin for r in x["refs"] if isinstance(r, str)):
            refs = []
            for r in x["refs"]:
                refs += [r] + (by_pin.get(r, []) if isinstance(r, str) else [])
            out["refs"] = list(dict.fromkeys(refs))
        return out
    return walk(node)


def today_from(ft: dict, inp) -> dict:
    """deck-carry fix 6 (owner, 2026-12-10): a from/to's From is where the audience stands today, never the change the brief asks for. When
    stage b put a desired response (the brief's think, feel or do) or the To itself in From, From becomes the opening clause of the brief's
    objection (their own words), else of its barrier, cited to it; the To stays. Anything else, and a brief with neither field, is as written."""
    if not isinstance(ft, dict) or not str(ft.get("from") or "").strip():
        return ft
    key = lambda t: re.sub(r"\W+", " ", str(t or "").lower()).strip()   # noqa: E731
    brief = getattr(inp, "brief", None) or {}
    dr = (brief.get("desired_response") or {}).get("value")
    wants = {key(v) for v in (dr.values() if isinstance(dr, dict) else dr if isinstance(dr, list) else [dr]) if str(v or "").strip()}

    def opening(fid):
        v = (brief.get(fid) or {}).get("value")
        v = _TO_CONFIRM.sub("", v).strip() if isinstance(v, str) else ""
        start = re.split(r"\s*[;:,]\s+|(?<=[.!?])\s+", v)[0].strip().rstrip(".") if v else ""
        return (start[:1].upper() + start[1:] + ".", v) if len(start.split()) >= 3 else (None, v)
    for fid in ("objection", "barrier"):   # the brief's own words, whole and over a lean block: their opening clause says where they stand
        start, whole = opening(fid)
        if start and key(ft["from"]) == key(whole) and len(str(ft["from"]).split()) > LEAN_FROM_WORDS:
            return {**ft, "from": start}
    if key(ft["from"]) not in wants | {key(ft.get("to"))}:
        return ft
    for fid in ("objection", "barrier"):
        start, _ = opening(fid)
        if start:
            return {**ft, "from": start, "refs": list(dict.fromkeys([*(ft.get("refs") or []), f"brief:{fid}"]))}
    return ft


#: deck-carry fix 6: a From longer than this (a lean proposition's block cap) that is the brief's barrier or objection whole is cut to its
#: opening clause, the brief's own words.
LEAN_FROM_WORDS = 12


#: deck-carry: the note a copy line takes when it is only the route's name (a route's name is not a point of the work).
ROUTE_NAME_NOTE = "Off the work, it is the route's name, not a line of it:"
#: A route touchpoint key -> its label (sourced.TOUCHPOINTS), for telling apart two executions in one channel.
_TOUCH_LABEL = {"headlines": "posters", "social": "posts", "crm": "email", "seat": "in-venue line", "tv": "film", "radio": "radio", "lines": "lines"}


def _channel(sl: dict) -> str:
    """An execution slide's channel, as its label keeps it (the title may say more)."""
    return re.sub(r"^Execution\s+", "", str(sl.get("label") or sl.get("title") or "")).strip().lower()


def _is_route_name(line, name) -> bool:
    key = lambda t: re.sub(r"[^a-z0-9]+", " ", str(t or "").lower()).strip()   # noqa: E731
    return bool(name) and key(line) == key(name)


_CAVEAT = re.compile(r"\s*\(([^()]*)\)\s*$|\s*;\s+(.*)$")


def channel_caveat(channel) -> tuple:
    """``(channel, caveat)``: a model's channel with its caveat taken off ('Online video (proposed; no channel is named in the requirements,
    to agree)' -> 'Online video', 'proposed; no channel ...'). UAT 2026-12-10: that caveat was the slide's 12-word headline. The headline
    stays the channel; the caveat goes to the slide's notes, word for word. A channel with no caveat comes back with ''."""
    ch = str(channel or "").strip()
    m = _CAVEAT.search(ch)
    if not m or not ch[:m.start()].strip():
        return ch, ""
    return ch[:m.start()].strip(), next(g for g in m.groups() if g is not None).strip()


#: The execution slide's notes label over its channel's caveat.
CHANNEL_NOTE = "On the channel:"


def execution_titles(executions: list) -> list:
    """deck-carry (owner, 2026-12-10: never two slides with one title): each execution's title, its channel; when two share a channel,
    each says which piece it is: the route touchpoint it came from ('Out-of-home: in-venue line'), else its first copy line's opening words.
    A channel's caveat ('(proposed; to agree)') is never in the title (channel_caveat: the notes carry it)."""
    chans = [channel_caveat(x.get("channel"))[0] for x in executions]
    out = []
    for x, ch in zip(executions, chans):
        t = ch[:1].upper() + ch[1:]
        if chans.count(ch) > 1:
            tag = _TOUCH_LABEL.get(str(x.get("from") or ""))
            tag = None if tag and tag.split()[0] in ch.lower() else tag   # 'Social: social' says nothing
            if not tag or sum(1 for y, c in zip(executions, chans) if c == ch and _TOUCH_LABEL.get(str(y.get("from") or "")) == tag) > 1:
                first = next((str(ln) for ln in x.get("copy") or [] if str(ln).strip()), "")
                tag = " ".join(first.split()[:4]).rstrip(".,;:!?") + ("…" if len(first.split()) > 4 else "")
            t = f"{t}: {tag}" if tag else t
        out.append(t)
    seen: dict = {}
    for i, t in enumerate(out):   # still the same: numbered, never two slides with one title
        seen[t] = seen.get(t, 0) + 1
        if out.count(t) > 1:
            out[i] = f"{t} ({seen[t]})"
    return out


_CAPS_WORD = re.compile(r"[A-Za-z][A-Za-z'’]*")


def _sentence_case(sent: str) -> str:
    """One sentence in capitals set in sentence case: its first word and 'I' capitalised."""
    first = [True]

    def one(m):
        w = m.group(0).lower()
        out = w[:1].upper() + w[1:] if (first[0] or w == "i") else w
        first[0] = False
        return out
    return _CAPS_WORD.sub(one, sent)


def _calm_caps(S: list, inp, client: str | None = None) -> int:
    """deck-carry (owner, 2026-12-10): no copy point is set in capitals. An execution's copy line after its first (the ad's headline, the
    mock-up's own) written all in capitals is set in sentence case, its words and their order unchanged; the client's name keeps its own
    case. Returns how many lines changed."""
    names = [str(client).strip()] if str(client or "").strip() else []   # the client's name keeps its own case
    n = 0
    for sl in S:
        if sl["type"] != "execution":
            continue
        for b in sl["blocks"]:
            if b.get("kind") != "copy" or b.get("person"):
                continue
            lines = list(b.get("lines") or [])
            for i, ln in enumerate(lines[1:], 1):
                words = _CAPS_WORD.findall(str(ln))
                if len(words) < 2 or not all(w.isupper() or len(w) == 1 for w in words):
                    continue
                out = " ".join(_sentence_case(sent) for sent in re.split(r"(?<=[.!?])\s+", str(ln)))
                for nm in names:
                    out = re.sub(r"(?i)(?<!\w)" + re.escape(nm) + r"(?!\w)", nm, out)
                lines[i] = out
                n += 1
            b["lines"] = lines
    return n


def _slide(type_, title, blocks, claims=None, status="drafted", visual=None, notes="", reqs=None, label=None, slots=None):
    """One slide record in the deck contract (deck.schema.json). ``slots`` (image slots, bound by territory id when pictures are asked
    for) is written only when given: a deck built with no pictures has no ``slots`` key, so every golden is byte-identical."""
    claims = [c if isinstance(c, dict) else {"text": str(c), "refs": [], "basis": "opinion"}   # a model's bare sentence is an unsourced claim
              for c in claims or [] if isinstance(c, dict) or str(c or "").strip()]
    blocks = _flat_text_blocks(blocks)
    blocks = _dedupe_blocks(title, blocks, claims)
    sl = {"type": type_, "section": spec.SLIDE_TYPES[type_]["section"], "title": title,
          "label": label or title[:80], "blocks": blocks, "claims": claims,
          "visual": visual or {"kind": "layout", "hint": type_}, "notes": notes,
          "status": status, "requirements": reqs or []}
    if slots:
        sl["slots"] = slots
    return sl


_UNSETTLED = re.compile(r"^\s*(?:to confirm|to settle|to agree|tbc)\b", re.I)
_BUDGET_Q = re.compile(r"\b(?:budget|fee|fees|spend|investment)\b", re.I)


def _budget_given(inp) -> tuple:
    """``(text, ref, notes)`` for 'Budget given'. The brief's budget field, unless it is still open ('To confirm: budget …') and the brief
    answers its own budget question ('Is the budget inclusive of VAT? — Answer: £200k excluding VAT, media included'): then the answer, and the
    field's words go to the notes. UAT round 4: the slide said "the earlier £200k figure is not theirs" beside the brief's answer of £200k."""
    field = _for_the_room(_brief_text(inp, "budget_scope", ""))
    ans = next((a["answer"] for a in getattr(inp, "answered", None) or [] if _BUDGET_Q.search(a.get("question", ""))), "")
    if ans and (not field or _UNSETTLED.match(field)):
        return _for_the_room(ans), "brief:open_questions", (f"The brief's budget field still reads: {field}" if field else "")
    return field, "brief:budget_scope", ""


def _objective_items(inp, reqs: list) -> list:
    """The objectives as cited bullet items: the requirements of kind objective (read from the client's documents),
    else the brief's objectives (a dict of kinds, a list, or one text). Words are the inputs' own."""
    objs = [r for r in reqs if r["kind"] == "objective"]
    if objs:
        return [{"text": r["text"], "refs": [r["ref"], "req:" + r["id"]]} for r in objs]
    o = (inp.brief.get("objectives") or {}).get("value") or {}
    if isinstance(o, dict):
        return [{"text": f"{k.capitalize()}: {v}", "refs": [f"brief:objectives.{k}"]} for k, v in o.items() if v]
    texts = [str(x) for x in (o if isinstance(o, list) else [o]) if str(x).strip()]
    return [{"text": t, "refs": ["brief:objectives"]} for t in texts]


def _success_callout(inp, b: dict, R) -> list:
    """The brief_restated slide's 'Success:' line, as a list of at most one block: stage b's from-to end point, else the brief's objectives,
    cited to the brief's attitudinal objective. When that field has no words (a thin brief) the line is not cited to it: stage b's words
    carry the from-to's own refs, or basis proposal when it has none; the brief's other objectives cite ``brief:objectives``. Nothing to
    say, no line (it used to print a bare 'Success: ')."""
    ft = b.get("from_to") or {}
    to = ft.get("to") if str(ft.get("to") or "").strip() else ""
    text = to or _brief_text(inp, "objectives")
    if not str(text).strip():
        return []
    ref = "brief:objectives.attitudinal"
    if not R.brief_empty(ref):
        return [{"kind": "callout", "text": "Success: " + text, "refs": [ref]}]
    if not to:
        return [{"kind": "callout", "text": "Success: " + text, "refs": ["brief:objectives"]}]
    own = [r for r in ft.get("refs") or [] if isinstance(r, str) and not R.brief_empty(r)]
    return [{"kind": "callout", "text": "Success: " + text, **({"refs": own} if own else {"basis": "proposal"})}]


def _objective_slide(inp, items: list):
    """The objective slide (50 words, position 2): what has to change, as the client's objectives and the
    person's own answer to the question about the number, its baseline and date (an answer addressed to
    ``brief.objectives``). Built only from those inputs, whole items, in order, until the word budget is
    reached (the rest stays in the brief_restated slide of the appendix); None when there is nothing to show."""
    budget = spec.SLIDE_TYPES["objective"]["words"]
    blocks, used = [], 0
    have = " ".join(spec.norm_text(i["text"]) for i in items)
    for q in (inp.intake or {}).get("questions") or []:
        if str(q.get("address") or "").split(".")[:2] == ["brief", "objectives"]:
            txt = answer_text(inp, q.get("id", "")).strip()
            if txt and spec.norm_text(txt) not in have:
                blocks.append({"kind": "callout", "text": "The number to move: " + txt, "refs": [f"answer:{q['id']}"]})
                used += len(blocks[-1]["text"].split())
                break
    keep = []
    for it in items:
        w = len(it["text"].split())
        if keep and used + w > budget:
            break
        keep.append(it)
        used += w
    if not keep and not blocks:
        return None
    if keep:
        blocks.append({"kind": "bullets", "items": keep})   # the number first, then the objectives behind it
    shown = " ".join([b.get("text", "") for b in blocks] + [i["text"] for b in blocks for i in b.get("items") or []])
    quantified = bool(re.search(r"\d", shown))   # a number, a baseline or a date in the person's words; else the slide does not promise one
    return _slide("objective", "What has to change, by how much and by when" if quantified else "What has to change", blocks, status="from_source")


#: deck-look (spec.LOOK_V3): brief fields the deck held but never showed, and the one slide each belongs on (design.density
#: where_words_come_from; one field, one home). (slide type, brief field, label as engine words, block kind)
SURFACED_FIELDS = (("objective", "objectives.attitudinal", None, "bullets"),
                   ("real_question", "background", "Background", "kv"),
                   ("audience", "desired_response", "What we want them to do", "kv"))
#: deck-less-text: the surfaced fields that are support the presenter says (``aside`` kind), not the slide's point.
SURFACED_ASIDE = {"background": "background"}


def _aside(kind: str) -> dict:
    """deck-less-text: the ``aside`` flag for a block (``{}`` with the switch off, so a build is exactly as before)."""
    return {"aside": kind} if less_text.on() else {}


def _deck_texts(S: list) -> str:
    """Every word the slides show, normalised (``spec.norm_text``): what 'already said' is checked against."""
    out = []
    for sl in S:
        out.append(sl.get("title", ""))
        for b in sl["blocks"]:
            out += [str(b.get(k, "")) for k in ("text", "from", "to", "title")]
            for i in b.get("items") or []:
                out += [str(x) for x in (i if isinstance(i, (list, tuple)) else [i.get("text", "") if isinstance(i, dict) else i])]
            out += [" ".join(map(str, r)) for r in b.get("rows") or []]
    return " | ".join(spec.norm_text(x) for x in out if str(x).strip())


def _surface_brief_fields(S: list, inp) -> None:
    """Add each field of ``SURFACED_FIELDS`` to its home slide, in the brief's own words with its ref, when the brief holds it, the home
    slide is in the deck and no slide already says it (a sentence is said once). Density comes from distinct brief fields only, never
    from a layout asking for more words."""
    for typ, field, label, kind in SURFACED_FIELDS:
        home = next((sl for sl in S if sl["type"] == typ), None)
        top, _, sub = field.partition(".")
        v = (inp.brief.get(top) or {}).get("value")
        v = v.get(sub) if (sub and isinstance(v, dict)) else (None if sub else v)
        text = str(v).strip() if isinstance(v, str) else ""
        ref = f"brief:{field}"
        if not (home and text) or spec.norm_text(text) in _deck_texts(S):
            continue
        if ref in _refs_on(home):   # the field is already on its home slide, in a requirement's words that cite it (UAT round 4: slide 2 said
            continue                # one objective twice, once as the requirement and once as the brief's own sentence)
        if spec.FINISH:   # finish fixes: a near-repeat on its home slide is a repeat too (two cells saying the perception objective)
            from . import finish   # noqa: PLC0415
            have = [str(i.get("text", "")) if isinstance(i, dict) else " ".join(map(str, i)) if isinstance(i, (list, tuple)) else str(i)
                    for b in home["blocks"] for i in b.get("items") or []] + [str(b.get("text") or "") for b in home["blocks"]]
            if any(finish.near(text, h, 0.6) for h in have if h.strip()):
                continue
        if kind == "bullets":
            bl = next((b for b in home["blocks"] if b["kind"] == "bullets"), None)
            if bl is None:
                continue
            bl["items"] = list(bl["items"]) + [{"text": text, "refs": [ref]}]
        else:
            home["blocks"] = [b for b in home["blocks"] if not (b["kind"] in ("text", "small") and not str(b.get("text", "")).strip())] + \
                [{"kind": kind, "items": [[label, text]], "refs": [ref], **(_aside(SURFACED_ASIDE[field]) if field in SURFACED_ASIDE else {})}]


def _refs_on(slide: dict) -> set:
    """Every ref a slide's blocks and their items cite."""
    out = set()
    for b in slide.get("blocks") or []:
        out |= set(b.get("refs") or [])
        for it in b.get("items") or []:
            if isinstance(it, dict):
                out |= set(it.get("refs") or [])
    return out


def _dedupe_blocks(title: str, blocks: list, claims: list) -> list:
    """Say a sentence once on a slide: a text-bearing block (text, statement, quote, callout, small, card) whose
    words equal the slide's title, or an earlier such block's, is dropped. Refs it carried are kept as a claim,
    so the footnotes and the notes lose nothing. Placeholders, internal notes and ad copy are never touched."""
    seen, out = {spec.norm_text(title)}, []
    for b in blocks:
        t = spec.norm_text(b.get("text", "")) if b.get("kind") in ("text", "statement", "quote", "callout", "small", "card") else ""
        if t and not b.get("human") and not b.get("internal") and t in seen:
            if b.get("refs") and not any(set(b["refs"]) <= set(c.get("refs") or []) for c in claims):
                claims.append({"text": str(b["text"]), "refs": list(b["refs"]), "basis": "sourced"})
            continue
        if t:
            seen.add(t)
        out.append(b)
    return out


#: say_once: the text blocks in the order a reader meets them (title first): the most prominent copy of a sentence is the one kept.
_PROMINENT = ("statement", "callout", "quote", "card", "text")
#: Two sentences are the same when their words match (case and punctuation ignored), or when one holds the other whole and is at most this
#: much longer (a longer one that adds a clause of its own says something more, and stays).
SAME_RATIO = 1.5


def _same(a: str, b: str) -> bool:
    if not a or not b:
        return False
    if a == b:
        return True
    short, long_ = (a, b) if len(a.split()) <= len(b.split()) else (b, a)
    return len(short.split()) >= 3 and f" {short} " in f" {long_} " and len(long_.split()) <= SAME_RATIO * len(short.split())


def spare_lines(st: dict, inp=None) -> dict:
    """deck-carry (owner, 2026-12-10): ``{slide type: [{text, refs}]}``, the stages' own material a slide of that type may stand on when
    say_once leaves it with nothing under its title: an investor section's statement, points and stats (stage i), and for a problem slide
    the brief's barrier. Every line carries the refs its stage gave it; nothing is written here."""
    out: dict = {}
    for sec in ((st or {}).get("i") or {}).get("sections") or []:
        if not isinstance(sec, dict) or not sec.get("type"):
            continue
        refs = list(dict.fromkeys(r for p in sec.get("points") or [] if isinstance(p, dict) for r in p.get("refs") or []))
        rows = out.setdefault(sec["type"], [])
        if str(sec.get("statement") or "").strip():
            rows.append({"text": str(sec["statement"]).strip(), "refs": refs})
        rows += [{"text": str(p["text"]).strip(), "refs": list(p.get("refs") or [])} for p in sec.get("points") or []
                 if isinstance(p, dict) and str(p.get("text") or "").strip() and p.get("basis") != "proposal"]
        rows += [{"text": f"{x['value']}: {x['label']}", "refs": list(x.get("refs") or [])} for x in sec.get("stats") or []
                 if isinstance(x, dict) and x.get("value") and x.get("label") and x.get("refs")]
    bar = ((getattr(inp, "brief", None) or {}).get("barrier") or {}) if inp is not None else {}
    if isinstance(bar.get("value"), str) and bar["value"].strip():
        out.setdefault("problem", []).append({"text": bar["value"].strip(), "refs": ["brief:barrier"]})
    return out


#: A spare line shares at most this share of its words with the title (else it says the title again in other words).
SPARE_OVERLAP = 0.6


def _close_to(a: str, b: str) -> bool:
    wa, wb = set(spec.norm_text(a).split()), set(spec.norm_text(b).split())
    return bool(wa and wb) and len(wa & wb) / max(len(wa), len(wb)) >= SPARE_OVERLAP


#: Words that carry no content of their own (a near repeat is judged on the rest).
STOPWORDS = frozenset("""a an the and or but so of to in on at for by with from into over under as is are was were be been being it its this that these those
we our us you your they their them he she his her i my me not no nor than then there here what which who whom whose how when where why will would
can could shall should may might must do does did has have had just also only very more most such each every any all some one""".split())
#: A line is a near repeat of one already said when at least this share of its content words is in that one (and it adds no figure or name).
NEAR_SHARE = 0.8
_WORD = re.compile(r"[A-Za-z][A-Za-z'’-]*|\d[\d.,%€$£]*")


def _stem(w: str) -> str:
    w = w.lower().strip("'’-").replace("’", "'")
    w = re.sub(r"'s$", "", w)
    for suf in ("ings", "ing", "ies", "ied", "es", "ed", "s"):
        if len(w) > len(suf) + 2 and w.endswith(suf):
            return w[: -len(suf)] + ("y" if suf in ("ies", "ied") else "")
    return w


def _content(text: str, drop: set) -> tuple:
    """(content stems, figures, names) of a line: stopwords and the client's name left out; a name is a capitalised word not opening the line."""
    toks = _WORD.findall(str(text or ""))
    stems, figs, names = [], set(), set()
    for i, w in enumerate(toks):
        if w[0].isdigit():
            figs.add(w.rstrip(".,"))
            continue
        lw = w.lower()
        if lw in STOPWORDS or lw in drop:
            continue
        if i and w[0].isupper():
            names.add(lw)
        stems.append(_stem(w))
    return stems, figs, names


def near_repeat(line: str, said: str, client: str = "") -> bool:
    """Whether ``line`` says again what ``said`` already said in other words: three or more content words, at least NEAR_SHARE of them in
    ``said`` (stopwords and the client's name left out, plural and tense ignored), and no figure or name of its own. A line that adds a
    figure, a name or a clause of its own (its content words mostly new) stays."""
    drop = {w.lower() for w in _WORD.findall(client or "")}
    c, cf, cn = _content(line, drop)
    o, of, _ = _content(said, drop)
    have = set(o)
    if len(c) < 3 or not o or (cf - of) or any(_stem(x) not in have for x in cn):
        return False
    return sum(1 for w in c if w in have) / len(c) >= NEAR_SHARE


def say_once(deck: dict, spare: dict | None = None) -> list:
    """A slide never says the same sentence twice (owner, 2026-12-10: an investor 'problem' slide said 'Farms lose water to guesswork.' as its
    title, its statement and its one point). Per slide, in reading order (the title, then statement, callout, quote, card and text blocks,
    then bullet points, then small print), a block or a bullet point whose words are the same as one already said (_same: case and
    punctuation ignored, or one holding the other whole) is dropped; the first, most prominent, stays. The refs a dropped one carried move to
    the one kept (a block or point keeps them in its refs; the title's go into the slide's claims), so the footnotes lose nothing. A bullets
    block left empty goes. Never touched: ad copy (an execution slide), a slide the person pinned, a placeholder they fill, internal notes.
    Every deck type. Returns ``[{slide, dropped}]``."""
    out = []
    client = str((deck.get("meta") or {}).get("client") or "")
    for sid in deck.get("order") or []:
        sl = deck["slides"].get(sid)
        if not isinstance(sl, dict) or sl.get("type") == "execution" or sl.get("pinned"):
            continue
        kept = [(spec.norm_text(sl.get("title") or ""), None, str(sl.get("title") or ""))]   # (words, the dict that holds refs (None: the title), as written)
        dropped = []

        def seen(t: str, raw: str = ""):
            return next((h for w, h, r in kept if _same(w, t) or (raw and near_repeat(raw, r, client))), False)

        def move_refs(refs, holder):
            refs = [r for r in refs or [] if isinstance(r, str)]
            if not refs:
                return
            if holder is None:
                if not any(set(refs) <= set(c.get("refs") or []) for c in sl.get("claims") or [] if isinstance(c, dict)):
                    sl.setdefault("claims", []).append({"text": str(sl.get("title") or ""), "refs": refs, "basis": "sourced"})
            else:
                holder["refs"] = list(dict.fromkeys(list(holder.get("refs") or []) + refs))

        blocks = sl.get("blocks") or []
        gone = set()
        src = []   # (text as written, refs) of each line dropped, so a slide left bare can keep the cited one under a topic headline
        order = ([b for k in _PROMINENT for b in blocks if b.get("kind") == k] + [b for b in blocks if b.get("kind") == "bullets"]
                 + [b for b in blocks if b.get("kind") == "small"])
        for b in order:
            if b.get("human") or b.get("internal"):
                continue
            if b.get("kind") == "bullets":
                items = []
                for it in b.get("items") or []:
                    txt = it.get("text") if isinstance(it, dict) else it if isinstance(it, str) else None
                    if txt is None or (isinstance(it, dict) and it.get("human")):
                        items.append(it)
                        continue
                    t = spec.norm_text(txt)
                    h = seen(t, str(txt))
                    if t and h is not False:
                        move_refs(it.get("refs") if isinstance(it, dict) else None, h)
                        dropped.append(str(txt))
                        src.append((str(txt), list(it.get("refs") or []) if isinstance(it, dict) else []))
                        continue
                    if t:
                        kept.append((t, it if isinstance(it, dict) else b, str(txt)))
                    items.append(it)
                if len(items) != len(b.get("items") or []):
                    b["items"] = items
                    if not items:
                        gone.add(id(b))
                continue
            t = spec.norm_text(b.get("text") or "")
            h = seen(t, "" if b.get("kind") == "quote" else str(b.get("text") or "")) if t else False   # a quote is a voice: only its exact words repeat
            if t and h is not False:
                move_refs(b.get("refs"), h)
                dropped.append(str(b.get("text")))
                src.append((str(b.get("text")), list(b.get("refs") or [])))
                gone.add(id(b))
            elif t:
                kept.append((t, b, str(b.get("text") or "")))
        if dropped:
            sl["blocks"] = [b for b in blocks if id(b) not in gone]
            row = {"slide": sid, "dropped": dropped}
            if not any(not b.get("internal") for b in sl["blocks"]):   # nothing left under the title: the stages' own material, else the title alone
                said = [str(sl.get("title") or "")] + dropped
                got = next((x for x in (spare or {}).get(sl.get("type")) or [] if x.get("refs") and not any(_close_to(x["text"], t) for t in said)), None)
                title = str(sl.get("title") or "")
                said_again = [(t, r) for t, r in src if title and (_same(spec.norm_text(title), spec.norm_text(t)) or near_repeat(t, title, client))]
                refs = list(dict.fromkeys(x for _, r in said_again for x in r))
                cited = (said_again[0][0], refs) if said_again and refs else None   # the most prominent wording, with every ref its repeats carried
                if got:
                    sl["blocks"].append({"kind": "statement", "text": got["text"], "refs": list(got["refs"]), "basis": "sourced"})
                    row["filled"] = got["text"]
                elif cited and sl.get("type") not in BARE_OK_TYPES:
                    # UAT 2026-12-10 (Fenwick Labs): stage e narrowed the problem and solution headlines to the slide's one cited line,
                    # so the line went and the slide was a bare headline. The cited line stays as the slide's statement, under a
                    # headline that names the topic and claims nothing (the claim is the line, with its refs)
                    new = topic_headline(sl, client)
                    _retitle(deck, sid, new)
                    for v in (deck.get("fit") or {}).get("verdicts") or []:
                        if isinstance(v, dict) and v.get("title") == new:
                            v.update(verdict="n/a", reason="a topic headline: the slide's claim is the cited line under it")
                    sl["blocks"].append({"kind": "statement", "text": cited[0], "refs": list(cited[1]), "basis": "sourced"})
                    row.update(kept=cited[0], topic_title=new)
                else:
                    row["title_only"] = True
                    if hold_bare(deck, sid):   # nothing cited to put under it: never a bare headline on screen; it waits for a person
                        row["held"] = True
            out.append(row)
    return out


#: Slide types whose headline may stand alone (the cover and the close are set large on their own).
BARE_OK_TYPES = ("title", "close", "appendix", "section")
#: A topic headline for a slide whose one cited line is its claim ({client}: the client's name); other types say their section's name.
TOPIC_TITLES = {"problem": "The problem {client} is working on", "solution": "What {client} is building", "product": "What {client} is building",
                "why_now": "Why {client} can do this now", "traction": "Where {client} stands today", "market": "The market {client} is going after"}


def topic_headline(sl: dict, client: str = "") -> str:
    """A headline that names a slide's topic and claims nothing (say_once: the claim is the cited line under it)."""
    t = TOPIC_TITLES.get(sl.get("type"))
    if t:
        return t.format(client=client.strip() or "we").replace("we is", "we are")
    return str(sl.get("section") or (spec.SLIDE_TYPES.get(sl.get("type")) or {}).get("section") or sl.get("type") or "").strip()


def hold_bare(deck: dict, sid: str) -> bool:
    """A presented slide left with its headline alone and nothing cited to put under it goes to the reserve (held to_supply) under the
    reserve rule (meta.present), so the room never sees a bare headline; meta.needs_you names it. False (left as it is) without the
    reserve rule, for the cover or a type whose headline may stand alone."""
    pres = (deck.get("meta") or {}).get("present")
    sl = (deck.get("slides") or {}).get(sid)
    if not isinstance(pres, dict) or not isinstance(sl, dict) or sl.get("type") in BARE_OK_TYPES or sid not in (deck.get("order") or []):
        return False
    place = deck["order"].index(sid)
    deck["order"].remove(sid)
    del deck["slides"][sid]
    sl["status"] = "needs_human"
    rid = reserve_id(sl)
    deck.setdefault("reserve", []).append({"id": rid, "type": sl["type"], "title": sl.get("title") or "", "held": "to_supply",
                                           "why": RESERVE_WHY["to_supply"], "refs": slide_refs(sl), "requirements": list(sl.get("requirements") or []),
                                           "place": place, "slide": sl})
    pres["reserved"] = len(deck["reserve"])
    pres["presented"] = max(0, int(pres.get("presented") or 0) - 1)
    (pres.get("movable") or {}).pop(sid, None)
    from .pitch_ready import add_needs   # noqa: PLC0415
    add_needs(deck, "held", f"{sl.get('title') or sl['type']}: nothing in the inputs backs a line under this headline, so it is held back; "
                            "give a source for it, then ask for it to be built in", reserve=rid)
    return True


def _placeholder(what: str, proposal: str, confirm: str) -> str:
    """The labelled placeholder for anything the client or agency must supply (REQ-01 rule)."""
    return f"{spec.PLACEHOLDER_PREFIX} {proposal} [{what}]. To confirm: {confirm}."


def _fill_card(part: str, confirm: str) -> str:
    """One card of a 'for you to fill' slide: the labelled placeholder (REQ-01 rule) at its shortest, the thing to supply and its ask (the
    slide's title already names the topic, so no [tag])."""
    return f"{spec.PLACEHOLDER_PREFIX} {part}. To confirm: {confirm}."


#: The cards (intake.SUPPLY_CARDS) each human-only slide is filled from; investment reads two.
SUPPLY_FOR = {"why_now": ("q_supply_why_now",), "what_we_know": ("q_supply_what_we_know",), "team": ("q_supply_team",), "credentials": ("q_supply_credentials",),
              "investment": ("q_supply_budget", "q_supply_options"), "next_step": ("q_supply_decision_date",)}


#: Investor slide types that rest on one stated fact: with no source they are a gap to fill, not a presented slide.
GAP_TYPES = ("why_now", "what_we_know")


def _is_gap(sl: dict) -> bool:
    """A why_now or what_we_know slide still waiting for the person (see build_investor)."""
    return sl["type"] in GAP_TYPES and sl["status"] == "needs_human"


def investor_gaps(deck: dict) -> list:
    """The slide types of a built investor deck that are gaps: the question cards (intake.gap_questions) are for them."""
    held = [it["slide"] for it in deck.get("reserve") or [] if isinstance(it, dict) and isinstance(it.get("slide"), dict)]   # the ten-slide cap: a gap waits in the reserve
    return [sl["type"] for sl in list(deck["slides"].values()) + held if sl and _is_gap(sl)]


def _fill_human_only(S: list, inp) -> list:
    """Fill the human-only slides (spec.HUMAN_ONLY_TYPES) with what the person supplied, in place; return the
    slide types filled. The engine never invents these parts, but it reads the person's own: their answers to the
    supply cards (cited ``answer:<qid>``) and, when there is no answer, the documents they attached where a document
    has a section for it (cited ``doc:<key>#pN``; intake.doc_supply). A filled slide is ``from_source``; its
    placeholders go, its words are the person's lines whole and in order, and ``slide.supplied`` records
    ``{basis, by, refs}`` ('supplied by <person>' or 'document'). A slide nothing supplies is left as it was: a
    labelled placeholder, ``needs_human``. With no answers and no document section the deck is unchanged."""
    done = []
    for sl in S:
        stype = sl["type"]
        if stype == "criterion_answer" and re.search(spec.CRITERIA_HOME[0][0], str(sl.get("criterion") or ""), re.I):
            stype = "team"   # UAT 2026-12-10: a tender's written answer on its team criterion reads the team the person supplied, as the team slide does
        qids = SUPPLY_FOR.get(stype)
        if not qids or sl["status"] != "needs_human":
            continue
        got = intake.human_fill(inp, stype, qids)
        if not got:
            continue
        items = [{"text": t, "refs": [r], "basis": "sourced"} for t, r in got["items"]]
        claims = [{"text": i["text"], "refs": i["refs"], "basis": "sourced"} for i in items]
        if sl["type"] == "next_step":   # the agreement to ask for stays (a proposal); the date placeholder is replaced by the person's date
            keep = [it for b in sl["blocks"] for it in b.get("items") or [] if not it.get("human")]
            items = keep + [{"text": "Decision date: " + t, "refs": [r], "basis": "sourced"} for t, r in got["items"]]
            claims = [{"text": i["text"], "refs": i["refs"], "basis": "sourced"} for i in items if i.get("refs")]
            sl["blocks"] = [{"kind": "bullets", "items": items}]
        elif sl["type"] == "investment":   # the budget line the slide opens with stays; the placeholders give way to the person's split and options
            sl["blocks"] = [b for b in sl["blocks"] if b["kind"] != "bullets"] + [{"kind": "bullets", "items": items}]
        else:
            sl["blocks"] = [{"kind": "bullets", "items": items}]
        sl["claims"] = list(sl["claims"]) + claims
        sl["status"] = "from_source"
        sl["supplied"] = {"basis": got["basis"], "by": got["by"], "refs": sorted({r for _, r in got["items"]})}
        done.append(sl["type"])
    return done


def _input_corpus(inp) -> str:
    """Every word the inputs hold, lower-cased: the brief's fields, the research (pins, findings), the documents, the prompt and the answers."""
    parts = [json.dumps((f or {}).get("value"), ensure_ascii=False, default=str) for f in inp.brief.values()]
    parts += [str(f.get("value")) for f in inp.facts.values()] + [str(f.get("statement") or "") + " " + str(f.get("so_what") or "") for f in inp.findings.values()]
    parts += [str(d.get("text") or "") for d in inp.docs.values()] + [str(inp.prompt_text or "")]
    parts += [answer_text(inp, q) for q in (inp.answers or {})]
    return " ".join(parts).lower()


def persona_grounded(inp, persona) -> bool:
    """True when a persona (``{name, line}``, stage b) is in the inputs: its name, and an age if it states one, are in the brief, the research,
    the documents, the prompt or the answers. A model asked for 'who the work is written for' invents a name and an age ('Maya, 31', full-flow
    UAT 2026-11-23); a client deck names no one the client never described."""
    if not isinstance(persona, dict):
        return False
    name = str(persona.get("name") or "").strip()
    if not name:
        return False
    hay = _input_corpus(inp)
    first = re.split(r"[,\s]", name)[0].lower()
    if not first or not re.search(rf"\b{re.escape(first)}\b", hay):
        return False
    ages = re.findall(r"\b\d{2}\b", name + " " + str(persona.get("line") or ""))[:1]
    return all(re.search(rf"\b{a}\b", hay) for a in ages)


_PROVENANCE = re.compile(r"\s*\([^()]*\b(?:agreed since|e-?mail|emailed|call|phone|meeting|told us|said|per the|as discussed|verbally|since the|slack|whatsapp|note)\b[^()]*\)", re.I)


def _for_the_room(text: str) -> str:
    """A brief field's words for a slide the client reads: how we came to know it ('(agreed since the client's email, which said only ...)') is the
    agency's provenance, not the client's, so a parenthetical that says where or when the client told us is left out, and so is a leading 'Budget:' label
    the slide's own label repeats. The brief keeps the full text; only the slide's words change (full-flow UAT 2026-11-23, the investment slide)."""
    out = _PROVENANCE.sub("", str(text or ""))
    out = re.sub(r"^\s*(?:budget|scope)\s*:\s*", "", out, flags=re.I)
    return re.sub(r"\s+([.,;:])", r"\1", out).strip()


def _brief_text(inp, fid, default=""):
    """A brief field as plain text, or the default when the field is empty."""
    v = (inp.brief.get(fid) or {}).get("value")
    if isinstance(v, dict):
        return " ".join(f"{k}: {x}" for k, x in v.items() if x)
    if isinstance(v, list):
        return "; ".join(map(str, v))
    if isinstance(v, (int, float)) and not isinstance(v, bool):   # a number field (a budget of 150000.0): text, never a float
        return f"{v:,.0f}" if float(v).is_integer() else str(v)
    return v or default


_LINE_WORDS = 10
_PROMPT_LINE = re.compile(r"\b(?:one line|the line|campaign line|tagline|our line)\s*(?:is|:)\s*[\"'\u201c\u2018]?([^\n\"'\u201d\u2019]{3,80}?)[\"'\u201d\u2019]?\s*(?:$|\n|(?<=[.!?])\s)", re.I)


# The brief's end line among its mandatories, read as Production's end card reads it (production-tool/web/src/brief/model.ts endLineOf
# and lib/quotes.ts quoted): Brief Maker writes the board's chosen line there as "End line: '<line>' (word for word)" (UAT round 4, F4).
_END_LINE = re.compile(r"\b(?:end(?:s|ing)?\s+(?:on|with)\s+(?:the\s+)?(?:line|words|super)|end[\s-]?line|sign[\s-]?off(?:\s+line)?|tag[\s-]?line|brand\s+line)\b"
                       r"\s*(?:[:\-\u2013\u2014]\s*)?(.+)$", re.I)
_LINE_VERB = re.compile(r"^(?:(?:must|should|will|shall)\s+(?:be|read|say)|reads?|says?|is|to\s+be|as|of)\b\s*[:\-\u2013\u2014]?\s*", re.I)
_DOUBLE_Q = re.compile(r"[\"\u201c\u201e\u00ab]([^\"\u201c\u201d\u201e\u00ab\u00bb]+)(?:[\"\u201d\u00bb]|$)")
_SINGLE_Q = re.compile(r"(?:^|[\s:(\u2013\u2014-])['\u2018](.+?)['\u2019](?=$|[\s.,;:!?)\u2013\u2014-])")


def _quoted(text: str):
    """The words inside the first pair of quotes (lib/quotes.ts quoted): double first, then single; None when nothing is quoted."""
    t = str(text or "").strip()
    hit = _DOUBLE_Q.search(t) or _SINGLE_Q.search(t)
    words = hit.group(1).strip() if hit else ""
    return words or None


def end_line_of(mandatories) -> str:
    """The line the brief says the work ends on, from its mandatories ("End line: 'Refill. Not landfill.' (word for word)", "Sign-off: ...",
    "Tagline: ..."): the quoted words when quoted, else what follows the label and its verb. '' when it names none."""
    items = mandatories if isinstance(mandatories, list) else ([mandatories] if mandatories else [])
    for m in items:
        hit = _END_LINE.search(str(m).strip())
        if not hit:
            continue
        line = _quoted(hit.group(1)) or re.sub(r"^[\"'\u201c\u2018]+|[\"'\u201d\u2019]+$", "", _LINE_VERB.sub("", hit.group(1).strip())).strip()
        if line:
            return line[:200]
    return ""


def stated_line(inp) -> tuple:
    """``(line, explicit)``: the campaign line the inputs state as a short line of its own. ``explicit`` is True for the brief's end-line mandatory
    ("End line: '...' (word for word)", read first) and the prompt's 'One line: ...' (the
    person said it: it is the line, whatever the idea stage wrote); False for the brief's single-minded proposition when it is one short line (a
    proposition is not always the creative line, so it only corrects a line that is that proposition grown or reworded). ('', False) when none.
    Round 3: a model wrote 'Proper crunch. Not sorry.' over the brief's 'Proper crunch.' and the founder had said to use only that line."""
    end = end_line_of(((getattr(inp, "brief", None) or {}).get("mandatories") or {}).get("value"))
    if end and len(end.split()) <= _LINE_WORDS:   # the brief's own end line, word for word (the board chose it): it is the line
        return " ".join(end.split()), True
    m = _PROMPT_LINE.search(str(getattr(inp, "prompt_text", "") or ""))
    if m and len(m.group(1).split()) <= _LINE_WORDS:
        return " ".join(m.group(1).split()), True
    smp = " ".join(str(_brief_text(inp, "smp", "") or "").split())
    if smp and smp.lower() != "to agree." and len(smp.split()) <= _LINE_WORDS and len(re.findall(r"[.!?](?:\s|$)", smp)) <= 1:
        return smp, False
    return "", False


def idea_person_line(d: dict | None) -> str:
    """The campaign line a person wrote at gate 3 (deck-gate-edits: ``d.person.line``, or a pinned own idea), when it is still the line; ''."""
    p = (d or {}).get("person") if isinstance(d, dict) else None
    line = str((p or {}).get("line") or "").strip() if isinstance(p, dict) else ""
    return line if line and line == str((d or {}).get("campaign_line") or "").strip() else ""


def keep_stated_line(d: dict, line: str, explicit: bool = False) -> dict:
    """``d`` (stage d) with the stated campaign line in place of a longer or reworded one: the campaign_line is the line, and where the model's line
    ('Proper crunch. Not sorry.') is written out in a sentence, the stated line stands there. An unrelated line is replaced only when the person
    stated the line (``explicit``). A copy."""
    old = str(d.get("campaign_line") or "").strip()
    if not line or not old or old == line:
        return d
    same = lambda s: re.sub(r"\W+", " ", s).strip().lower()   # noqa: E731
    if not same(old).startswith(same(line)):
        return {**d, "campaign_line": line} if explicit else d

    def fix(node):
        if isinstance(node, str):
            return node.replace(old, line).replace(old.rstrip(".!?"), line.rstrip(".!?"))
        if isinstance(node, list):
            return [fix(x) for x in node]
        if isinstance(node, dict):
            return {k: (fix(v) if k not in ("refs", "id") else v) for k, v in node.items()}
        return node
    out = fix(d)
    out["campaign_line"] = line
    return out


_TO_CONFIRM = re.compile(r"^\s*to (?:confirm|settle|agree)\s*:\s*", re.I)


def _brief_lines(inp) -> list:
    """The brief's own words a campaign line may repeat: its proposition (and job) without a leading 'To confirm:' label."""
    out = []
    for fid in ("smp", "proposition", "job"):
        v = _brief_text(inp, fid, "")
        if isinstance(v, str) and v.strip():
            out.append(_TO_CONFIRM.sub("", v).strip())
    return out


def line_case(line: str, inp) -> str:
    """``line`` with the brief's own case: when it is the brief's proposition (or job) word for word but for case, the brief's words
    stand; else a line that starts with a lower-case word gains a capital, unless that word is cased on purpose ('iPhone'). UAT round 4
    F30: the idea slide read 'watch one tablet fizz ...' where the brief says 'Watch one tablet fizz ...'."""
    t = str(line or "")
    if not t.strip():
        return t
    norm = lambda x: re.sub(r"\s+", " ", x).strip().rstrip(".!?").lower()   # noqa: E731
    for b in _brief_lines(inp):
        if norm(b) == norm(t):   # the brief's line, word for word: its own case
            return b
    lead = t.lstrip()
    if lead[:1].islower() and not (len(lead) > 1 and lead[1:2].isupper()):
        return t[: len(t) - len(lead)] + lead[:1].upper() + lead[1:]
    return t


#: A mandatory that names words the work must carry by law or rule ("Include 'Keep out of reach of children.'", "Legal: ...", "Must carry
#: ..."), as Production's end card reads it (production-tool/web/src/brief/model.ts legalOf): those words are small print on the work,
#: never a headline on a slide (UAT round 4 F28: the key visual slide printed the legal line as its copy).
_CARRY = re.compile(r"\b(?:must\s+(?:carry|include)|carr(?:y|ies)|include|legal(?:\s+line)?|disclaimer|small print)\b", re.I)
_QUOTED = re.compile(r"[\"\u201c']([^\"\u201d']{6,})[\"\u201d']")


def legal_lines(inp) -> list:
    """The words the brief's mandatories say the work must carry (quoted after an include/carry/legal word), in the brief's order."""
    v = ((getattr(inp, "brief", None) or {}).get("mandatories") or {}).get("value")
    items = v if isinstance(v, list) else ([v] if v else [])
    out = []
    for m in items:
        m = str(m)
        if _CARRY.search(m):
            out += [q.strip() for q in _QUOTED.findall(m) if q.strip()]
            if not _QUOTED.search(m):
                lab = re.match(r"^\s*(?:legal(?:\s+line)?|disclaimer|small print|carry)\s*[:\-\u2013\u2014]\s*(.+)$", m, re.I)
                if lab:
                    out.append(lab.group(1).strip())
    return out


def take_legal_lines(lines: list, legal: list) -> tuple:
    """``(copy lines without the legal ones, the legal lines taken)``: a line that is a legal mandatory's words (case and end stop aside)."""
    norm = lambda x: re.sub(r"[^\w]+", " ", str(x)).strip().lower()   # noqa: E731
    want = {norm(x) for x in legal if norm(x)}
    keep, took = [], []
    for ln in lines or []:
        (took if norm(ln) in want else keep).append(ln)
    return keep, took


#: deck-less-text: a copy line that says it waits for legal clearance is a guardrail, never copy ("... only as legal review clears it").
LEGAL_REVIEW = re.compile(r"\blegal(?:ly)?\s+(?:review|clearance|sign[- ]?off|approval|team)\b|\b(?:clears?|cleared|pass(?:es)?)\s+legal\b", re.I)


def guardrail_lines(inp) -> list:
    """deck-less-text: every brief mandatory as a whole line (a copy line that is a mandatory's own words is the guardrail, not copy)."""
    v = ((getattr(inp, "brief", None) or {}).get("mandatories") or {}).get("value")
    items = v if isinstance(v, list) else ([v] if v else [])
    return [str(m).strip() for m in items if str(m).strip()]


#: The chain stage d writes (DECK-CRAFT-PLAN 3.5): quoted phrases that tie the insight to the idea and the idea to its proof.
CHAIN_PHRASES = ("insight_phrase", "strategy_phrase", "idea_phrase", "proof_phrase")


#: An evidence id a candidate's ``from`` line names (a research pin, a finding, a document passage).
_FROM_ID = re.compile(r"\b(?:fi|f)_[A-Za-z0-9]{6,}\b|\bdoc:[A-Za-z0-9_.-]+#[A-Za-z0-9_.-]+")


def name_from_refs(b: dict | None) -> int:
    """Each insight candidate's ``from_refs``: the evidence ids its ``from`` line names that its ``refs`` leave out (stage b's prompt asks
    for them in refs; the model does not always put them there). The judge reads the text of refs and from_refs (stages._candidate_evidence)
    and the slide cites both (_insight). UAT re-test round 3 (2026-11-30): all three candidates grew from fi_LDFMS6QVIT52 ('set against
    fi_LDFMS6QVIT52', in from) without citing it, the judge was shown no text for it, failed every candidate on 'follows' ("which is not
    cited and has no text here") and the insight slide went to the person. Returns how many ids were added. In place; idempotent."""
    n = 0
    for c in (b or {}).get("insight_candidates") or []:
        if not isinstance(c, dict) or not isinstance(c.get("from"), str):
            continue
        have = set(r for r in (c.get("refs") or []) + (c.get("from_refs") or []) if isinstance(r, str))
        new = [x for x in dict.fromkeys(_FROM_ID.findall(c["from"])) if x not in have]
        if new:
            c["from_refs"] = list(c.get("from_refs") or []) + new
            n += len(new)
    return n


def valid_candidates(b: dict) -> list:
    """Stage b's insight candidates that are usable: a dict with an id and the three lines (observation, tension,
    implication) as non-empty text. An old stage b file has none, and its insight is built the way it always was."""
    out = []
    for c in (b or {}).get("insight_candidates") or []:
        if isinstance(c, dict) and c.get("id") and all(str(c.get(k) or "").strip() for k in ("observation", "tension", "implication")):
            out.append(c)
    return out


def _yn(v) -> str:
    """A judge answer as 'yes' or 'no' (a bool, or text whose FIRST WORD is yes/true/pass or no/false/fail); '' when it is neither,
    so a vague or negated answer ('Not sure', 'none') never counts as a firm no."""
    if isinstance(v, dict):
        v = v.get("answer", v.get("verdict"))
    if isinstance(v, bool):
        return "yes" if v else "no"
    words = re.findall(r"[a-z]+", str(v or "").strip().lower())
    first = words[0] if words else ""   # the whole first word: 'Not sure', 'none' and 'nothing' are no firm answer
    return "yes" if first in ("yes", "true", "pass") else "no" if first in ("no", "false", "fail") else ""


def judge_verdicts(judge: dict | None) -> dict:
    """The insight judge's verdict per candidate id, computed in code from the recorded tests (a recorded ``pass`` is never
    trusted): ``{id: {"pass": bool, "failed": [test names], "reason": str, "paraphrase": str}}``. A candidate passes when each
    of spec.INSIGHT_TESTS has its passing answer and its paraphrase holds no number and does not read as 'X% of people do Y'."""
    out = {}
    for v in (judge or {}).get("verdicts") or []:
        if not (isinstance(v, dict) and v.get("id")):
            continue
        tests = v.get("tests") if isinstance(v.get("tests"), dict) else {}   # a malformed tests value fails every test, it never crashes the build
        failed = [t for t, want in spec.INSIGHT_TESTS.items() if _yn(tests.get(t)) != want]
        para = str(v.get("paraphrase") or "")
        if re.search(r"\d|\bper ?cent\b|\bpercent\b|%", para):
            failed.append("paraphrase")
        reasons = [str((tests.get(t) or {}).get("reason") or "") if isinstance(tests.get(t), dict) else "" for t in failed if t != "paraphrase"]
        out[str(v["id"])] = {"pass": not failed, "failed": failed, "paraphrase": para,
                             "reason": "; ".join(r for r in reasons if r) or ("paraphrase holds a number: a statistic, not an insight" if "paraphrase" in failed else str(v.get("reason") or ""))}
    return out


def passing_ids(b: dict, judge: dict | None) -> list:
    """Stage b's candidate ids that pass the insight judge, best first (the judge's order, then any unranked)."""
    by_id = {str(c["id"]) for c in valid_candidates(b)}
    verdicts = judge_verdicts(judge)
    ranked = [str(i) for i in (judge or {}).get("order") or []]
    order = [i for i in ranked if i in by_id] + [i for i in by_id if i not in ranked]
    return [i for i in order if verdicts.get(i, {}).get("pass")]


#: The slide types that tell a gate-1 beat (stage b's sections): a beat the person added sits after the last of them a type's spine holds.
STORY_BEAT_TYPES = ("real_question", "chart", "insight", "audience", "proposition")


#: The section band over a presented questions slide (spec.SLIDE_TYPES says 'Appendix', where it waits in a pitch).
QUESTIONS_SECTION = "Questions"
#: A supply card's form words after its question ('One per line: the client, what you did, the result.'): for the form, never for the room.
_FORM_WORDS = re.compile(r"(?<=\?)\s+(?:One (?:person |line )?per line|One line(?: per \w+)?|For example)\b[^?]*$", re.I)


def spoken_question(q: str) -> str:
    """A question as a slide says it: a supply card's form instructions after the question mark taken off (RT1 104)."""
    return _FORM_WORDS.sub("", str(q)).strip()


#: The most input lines an added beat cites, and the shortest and longest line it may cite.
BEAT_EVIDENCE_MAX, BEAT_LINE_CHARS = 2, (25, 240)


def _beat_lines(inp) -> list:
    """Every input line an added beat may cite, as ``(text, ref)``: the research's findings (not rejected), the person's prompt sentences and
    the attached documents' sentences (cited by their page when the text marks one)."""
    out = [(str(f.get("statement") or "").strip(), fid) for fid, f in (getattr(inp, "findings", None) or {}).items() if f.get("status") != "rejected"]
    out += [(t, f"prompt:{n}") for n, t in enumerate(prompt_sentences(getattr(inp, "prompt_text", "") or ""), 1)]
    for key, d in (getattr(inp, "docs", None) or {}).items():
        page = None
        for part in re.split(r"(\[p\d+\])", str((d or {}).get("text") or "")):
            m = re.fullmatch(r"\[p(\d+)\]", part)
            if m:
                page = m.group(1)
                continue
            out += [(t, f"doc:{key}#p{page}" if page else f"doc:{key}") for t in prompt_sentences(part)]
    return [(" ".join(t.split()), r) for t, r in out if BEAT_LINE_CHARS[0] <= len(t) <= BEAT_LINE_CHARS[1]]


def _beat_evidence(title: str, inp) -> list:
    """The input lines that say what an added beat says, as ``(text, ref)``, best first, at most BEAT_EVIDENCE_MAX: a line shares at least two
    of the beat's words and at least half of them. Verbatim with its ref, so the numbers and source checks read it like any other line."""
    want = {w for w in content_words(title) if len(w) > 2}
    if len(want) < 2 or inp is None:
        return []
    key = lambda t: re.sub(r"\W+", " ", t.lower()).strip()   # noqa: E731
    scored, seen = [], {key(title)}
    for i, (text, ref) in enumerate(_beat_lines(inp)):
        hit = len(want & {w for w in content_words(text) if len(w) > 2})
        if hit >= 2 and hit * 2 >= len(want) and key(text) not in seen:
            seen.add(key(text))
            scored.append((-hit, i, text, ref))
    return [(t, r) for _, _, t, r in sorted(scored)[:BEAT_EVIDENCE_MAX]]


def _person_beats(person: dict, inp=None) -> list:
    """The beats a person added to the storyline at gate 1 (deck-beat-editor), one ``person_beat`` slide each, titled with their words
    verbatim. UAT 2026-12-11/12 (#88, #69): the slide was a '[what supports this]' placeholder nobody could fill, and it reached the client file.
    Now the person's words are the slide's point (a statement slide, our view); the input lines that say the same thing (_beat_evidence) go
    under it, cited, and make it ``from_source``. Nothing is invented under their words. The type is in spec.TARGET_KEEPS: the cap never
    moves it (owner, 2026-11-25)."""
    out = []
    for x in person.get("beats") or []:
        title = storyline_edit.clean_title((x or {}).get("title"))
        if not title:
            continue
        ev = _beat_evidence(title, inp)
        items = [{"text": t, "refs": [r], "basis": "sourced"} for t, r in ev]
        sl = _slide("person_beat", title, [{"kind": "bullets", "items": items}] if items else [],
                    claims=[{"text": title, "refs": [], "basis": "opinion"}] + [{"text": i["text"], "refs": i["refs"], "basis": "sourced"} for i in items],
                    status="from_source" if items else "drafted",
                    notes="Your words at gate 1 (the storyline). " + ("What the inputs say that supports it is under it." if items else
                                                                         "Nothing in the inputs says it yet, so it is said as the agency's view."))
        out.append({**sl, "beat": str(x.get("id")), "beat_kept": True, "person_words": True})
    return out


def _beat_order(S: list, order: list) -> list:
    """The presented story's beat slides put in the person's order (deck-beat-editor), each in a slot a beat slide already held, so
    every other slide (the cover, the idea, the investment and the ask) stays where the arrangement put it. Slides behind the
    Appendix divider keep their place."""
    if not order:
        return S
    end = next((i for i, x in enumerate(S) if x["type"] == "appendix"), len(S))
    rank = {k: i for i, k in enumerate(order)}
    slots = [i for i in range(end) if S[i].get("beat") in rank]
    moved = sorted((S[i] for i in slots), key=lambda x: rank[x["beat"]])   # stable: a section's two slides keep their order
    S = list(S)
    for i, x in zip(slots, moved):
        S[i] = x
    return S


def _insight(b: dict, judge: dict | None, inp):
    """The insight slide and its record when stage b wrote candidates, else None (the old shape is built as it always was).
    The chosen candidate is the insight: the judge's first-ranked passing candidate (it may overrule the writer), else the
    writer's choice, which when every candidate fails marks the slide needs_human. The slide: the truth in three lines
    (people..., but..., so...) as a ``statement`` the deck owns, a fixed label saying what it rests on, the evidence as
    supporting ``small`` lines with their refs. Returns ``(slide, record, candidates)``."""
    cands = valid_candidates(b)
    if not cands:
        return None
    ins = b.get("insight") or {}
    by_id = {str(c["id"]): c for c in cands}
    writer = str(ins.get("writer_chosen_candidate_id") or ins.get("chosen_candidate_id") or "")   # the writer's own pick, kept when run_deck moved the choice to the judge's
    writer = writer if writer in by_id else str(cands[0]["id"])
    verdicts = judge_verdicts(judge)
    passing = passing_ids(b, judge)
    judged = bool(verdicts)
    chosen, by = (passing[0], "judge" if passing[0] != writer else "writer and judge agree") if passing else (writer, "writer")
    up = upstream_pick([by_id[i] for i in passing], inp) if passing else None
    if up is not None and up != chosen:   # deck-carry fix 2: an Ideation insight a person chose, passing and as well evidenced, is preferred
        chosen, by = up, "judge's pass, preferred as the Ideation insight a person chose upstream"
    needs_human = judged and not passing
    c = by_id[chosen]
    sent = lambda t: (lambda x: x[:1].upper() + x[1:])(str(t).strip() if str(t).strip()[-1:] in ".!?" else str(t).strip() + ".")   # a sentence opens with a capital
    truth = " ".join(sent(c[k]) for k in ("observation", "tension", "implication"))
    refs = [r for r in dict.fromkeys(list(c.get("refs") or []) + list(c.get("from_refs") or [])) if isinstance(r, str)]
    ev = [e for e in ins.get("evidence") or [] if isinstance(e, dict) and str(e.get("text") or "").strip()]
    src = {"refs": refs} if refs else {"basis": "opinion"}
    blocks = [{"kind": "statement", "text": truth, **src}]
    if less_text.on():   # deck-less-text: the three lines, so a lean deck can say the tension alone and the rest as an aside (less_text.split_insight)
        blocks[0]["truth_lines"] = [sent(c[k]) for k in ("observation", "tension", "implication")]
    fig = next((n for n, e in enumerate(ev) if e.get("refs") and re.search(r"\d", re.sub(r"\b(?:19|20)\d\d\b", "", str(e["text"])))), None)
    # deck-carry fix 5: the insight shows its figure (a number that is not a year), with its ref, on the slide: the plan never moves it
    blocks.append({"kind": "small", "text": spec.INSIGHT_LABEL if refs else spec.INSIGHT_LABEL_UNSOURCED, "basis": "meta"})
    blocks += [{"kind": "small", "text": e["text"], "refs": list(e.get("refs") or []), **_aside("evidence"), **({"evidence": True} if n == fig else {})}
               for n, e in enumerate(ev)]
    v = verdicts.get(chosen)
    plain = _candidate_words([str(x["id"]) for x in cands])
    note = (f"Insight: candidate {plain['n'][chosen]} of {len(cands)}, chosen by {by}."
            + (f" Writer's pick: candidate {plain['n'][writer]}." if writer != chosen else "")
            + (f" Why: {plain['say'](ins['why'])}" if ins.get("why") else "") + (f" Judge: {plain['say'](v['paraphrase'])}" if v and v["paraphrase"] else "")
            + (" Every candidate failed the judge: " + " | ".join(f"{plain['name'](i)}: {plain['say'](x['reason'])}" for i, x in verdicts.items()) if needs_human else "")
            + (" " + plain["say"](ins["note"]) if ins.get("note") else "")
            + (" It comes from the Ideation board" + (", behind the route sent." if up == chosen else ".") if str(c.get("from") or "").lower() == "ideation" else ""))
    title = ins.get("title") or "The insight"
    if b.get("sourced") and chosen != writer:   # deck-carry fix 2: the title stage b wrote is the writer's pick's; the chosen one says its own
        title = next((sent(c[k]) for k in ("observation", "tension") if len(str(c.get(k) or "").split()) <= 16 and str(c.get(k) or "").strip()), title)
    slide = _slide("insight", title, blocks,
                   claims=[{"text": truth, "refs": refs, "basis": "sourced" if refs else "opinion"}] + [
                       {"text": e["text"], "refs": list(e.get("refs") or []), "basis": "sourced" if e.get("refs") else "opinion"} for e in ev],
                   status="needs_human" if needs_human else "drafted", notes=note.strip())
    record = {"chosen": chosen, "writer_choice": writer, "chosen_by": by, "why": ins.get("why", ""), "judged": judged,
              "judge_pass": bool(passing) if judged else None, "needs_human": needs_human}
    listed = [{**x, "chosen": str(x["id"]) == chosen, **({"judge": verdicts[str(x["id"])]} if str(x["id"]) in verdicts else {})} for x in cands]
    return slide, record, listed


def _candidate_words(ids: list) -> dict:
    """The insight candidates as the presenter reads them (UAT G5, 113: the notes said 'Insight c_category of 3' and 'c_behaviour: Swap in
    "[client]"'): each by its place ('candidate 2'), never its id, in the build's words too; the judge's '[client]' test placeholder said as
    'another brand'. ``{n: {id: place}, name(id), say(text)}``."""
    n = {i: k + 1 for k, i in enumerate(dict.fromkeys(ids))}
    name = lambda i: f"candidate {n[str(i)]}" if str(i) in n else "another candidate"   # noqa: E731
    coded = sorted((i for i in n if re.search(r"[_\d]", i)), key=len, reverse=True)   # an id that reads as a code ('c_category', 'IC4'), not a word ('a')
    pat = re.compile(r"(?<![\w-])(" + "|".join(re.escape(i) for i in coded) + r")(?![\w-])") if coded else None

    def say(t) -> str:
        t = str(t or "")
        t = pat.sub(lambda m: name(m.group(1)), t) if pat else t
        t = re.sub(r"\[\s*client\s*\]", "another brand", t, flags=re.I)
        return re.sub(r"\[\s*category\s*\]", "another category", t, flags=re.I)
    return {"n": n, "name": name, "say": say}


#: The measurement slide's notes label over the 'How' column, when the column left the slide for length.
HOW_NOTE = "How each measure is read (moved off the slide for length, word for word):"


def measurement_rows(rows: list) -> tuple:
    """``(rows, notes)``: the measurement table within its slide's word budget (UAT 2026-12-10: a tender's table ran to 201 words against
    110 and shipped as is). Every measure and its baseline stay on the slide (what the claims and their sources read); when the table is
    over the budget, the 'How' column goes to the speaker notes, one line per measure, word for word. Nothing is reworded."""
    budget = spec.SLIDE_TYPES["measurement"]["words"]
    count = lambda rs: sum(len(str(x).split()) for r in rs for x in r)   # noqa: E731
    if count(rows) <= budget or not rows or len(rows[0]) < 3:
        return rows, ""
    lines = [f"- {r[0]}: {r[2]}" for r in rows[1:] if str(r[2]).strip()]
    return [r[:2] for r in rows], (HOW_NOTE + "\n" + "\n".join(lines)) if lines else ""


def _fit_rows(rows: list, budget: int, per_row) -> list:
    """The leading whole rows whose words stay within ``budget`` (``per_row`` counts one row's words); the first row is always
    kept. Nothing is reworded: a row is kept whole or left out (the slide's notes say how many were left out)."""
    keep, used = [], 0
    for r in rows:
        w = per_row(r)
        if keep and used + w > budget:
            break
        keep.append(r)
        used += w
    return keep


def _risks_slide(d: dict):
    """The agency risks slide (presented, before the investment and the ask): named risks, each with its mitigation, as cards.
    Built only from stage d's ``risks`` (``[{risk, mitigation, refs, basis}]``), whole risks within the slide's word budget and at
    most four (a card each). With none written, a labelled placeholder asks the person: the code never writes a risk itself."""
    budget = spec.SLIDE_TYPES["risks"]["words"]
    rows = [x for x in d.get("risks") or [] if isinstance(x, dict) and str(x.get("risk") or "").strip() and str(x.get("mitigation") or "").strip()]
    rows = _fit_rows(rows, budget, lambda x: len(str(x["risk"]).split()) + len(str(x["mitigation"]).split()))[:4]
    if not rows:
        return _slide("risks", "What could go wrong, and what we would do about it",
                      [{"kind": "bullets", "items": [{"text": _placeholder("risks and mitigations", "the named risks to this plan and what we would do about each",
                                                                         "the risks the client already sees, and who would own each"), "human": True}]}],
                      status="needs_human")
    refs = sorted({r for x in rows for r in x.get("refs") or []})
    return _slide("risks", d.get("risks_title") or "What could go wrong, and what we would do about it",
                  [{"kind": "kv", "items": [[str(x["risk"]).strip(), str(x["mitigation"]).strip()] for x in rows], **({"refs": refs} if refs else {})}],   # no block basis: a figure in a risk is traced like any other
                  claims=[{"text": str(x["risk"]).strip(), "refs": list(x.get("refs") or []), "basis": x.get("basis") or ("sourced" if x.get("refs") else "proposal")} for x in rows],
                  status="drafted")


def _competition_slide(d: dict, candidates: list | None = None):
    """The agency competition slide: the alternatives the client could pick instead (named in the inputs) and the plan to win each.
    Built only from stage d's ``competition.alternatives`` (``[{name, why_chosen, how_we_win, refs}]``), keeping those that cite an
    input; the optional ``plan`` line follows. When the inputs name no alternative, a labelled placeholder asks the person. A ref that
    names one of stage b's insight ``candidates`` by its id (stage d wrote 'c1') is that candidate's own refs: an id resolves to nothing."""
    comp = d.get("competition") if isinstance(d.get("competition"), dict) else {}
    cand = {str(c.get("id")): [r for r in c.get("refs") or [] if isinstance(r, str)] for c in candidates or [] if isinstance(c, dict) and c.get("id")}
    if cand:
        comp = {**comp, "alternatives": [{**a, "refs": list(dict.fromkeys(x for r in a.get("refs") or [] for x in (cand.get(r, [r]) if isinstance(r, str) else [r])))}
                                         if isinstance(a, dict) else a for a in comp.get("alternatives") or []]}
    budget = spec.SLIDE_TYPES["competition"]["words"]
    alts = [a for a in comp.get("alternatives") or [] if isinstance(a, dict) and str(a.get("name") or "").strip() and a.get("refs")
            and str(a.get("why_chosen") or "").strip() and str(a.get("how_we_win") or "").strip()]
    alts = _fit_rows(alts, budget, lambda a: sum(len(str(a[k]).split()) for k in ("name", "why_chosen", "how_we_win")))[:4]
    if not alts:
        return _slide("competition", "What else you could choose, and why you would choose us",
                      [{"kind": "bullets", "items": [{"text": _placeholder("the alternatives", "the options the client could pick instead of us, and the plan to win against each",
                                                                         "which alternatives the client is weighing"), "human": True}]}],
                      status="needs_human")
    rows = [["The alternative", "Why you might pick it", "How we win"]] + [[str(a["name"]).strip(), str(a["why_chosen"]).strip(), str(a["how_we_win"]).strip()] for a in alts]
    refs = sorted({r for a in alts for r in a["refs"]})
    blocks = [{"kind": "table", "rows": rows, "refs": refs, "compare": True}]
    claims = [{"text": str(a["name"]).strip() + ": " + str(a["why_chosen"]).strip(), "refs": list(a["refs"]), "basis": "sourced"} for a in alts]
    claims += [{"text": str(a["how_we_win"]).strip(), "refs": [], "basis": "proposal"} for a in alts]
    plan = str(comp.get("plan") or "").strip()
    if plan and sum(len(str(c).split()) for r in rows for c in r) + len(plan.split()) <= budget:
        blocks.append({"kind": "callout", "text": plan, "basis": "proposal"})
        claims.append({"text": plan, "refs": [], "basis": "proposal"})
    return _slide("competition", comp.get("title") or "What else you could choose, and why you would choose us", blocks, claims=claims, status="drafted")


def _measurement_plan_slide(d: dict, reqs: list):
    """The agency measurement plan (extends measurement): one row per KPI with its baseline, target, lag and confounders, built only
    from stage d's ``measurement_plan`` (``[{kpi, baseline, target, lag, confounders, refs, basis}]``), whole rows within the
    word budget. A baseline the inputs do not give reads 'None in the brief: set before launch' (as the measurement slide's does).
    None when stage d wrote no plan."""
    budget = spec.SLIDE_TYPES["measurement_plan"]["words"]
    base = lambda m: str(m.get("baseline") or "").strip() or "None in the brief: set before launch"
    cell = lambda m, k: str(m.get(k) or "").strip() or "To agree"
    rows = [m for m in d.get("measurement_plan") or [] if isinstance(m, dict) and str(m.get("kpi") or "").strip()]
    rows = _fit_rows(rows, budget, lambda m: sum(len(c.split()) for c in (str(m["kpi"]), base(m), cell(m, "target"), cell(m, "lag"), cell(m, "confounders"))))
    if not rows:
        return None
    table = [["KPI", "Baseline", "Target", "Lag", "Confounders"]] + [[str(m["kpi"]).strip(), base(m), cell(m, "target"), cell(m, "lag"), cell(m, "confounders")] for m in rows]
    refs = sorted({r for m in rows for r in m.get("refs") or []})
    return _slide("measurement_plan", d.get("measurement_plan_title") or "How each number is read, and what else could move it",
                  [{"kind": "table", "rows": table, "refs": refs + [r["ref"] for r in reqs if r["kind"] == "objective"]}],
                  claims=[{"text": str(m["kpi"]).strip() + " target " + cell(m, "target"), "refs": list(m.get("refs") or []),
                           "basis": m.get("basis") or ("sourced" if m.get("refs") else "proposal")} for m in rows], status="drafted")


def criterion_budgets(scoring: list) -> dict:
    """The word budget of the written answer to each scored criterion, ``{criterion: words}``: the criterion's weight's share of
    spec.ANSWER_WORDS_TOTAL (equal shares for a criterion whose weight the buyer does not state), never under spec.ANSWER_WORDS_MIN,
    and never past the buyer's own limit for it (a page limit counts spec.WORDS_PER_PAGE words a page; a word limit is the limit).
    The heaviest criterion gets the most words (the cap aside)."""
    num = lambda v: (lambda m: float(m.group(1)) if m else 0.0)(re.search(r"(\d+(?:\.\d+)?)", str(v or "")))
    names = [str(c.get("criterion")) for c in scoring if c.get("criterion")]
    w = {str(c["criterion"]): num(c.get("weight")) for c in scoring if c.get("criterion")}
    known = [v for v in w.values() if v > 0]
    fill = (sum(known) / len(known)) if known else 1.0
    w = {k: (v if v > 0 else fill) for k, v in w.items()}
    total = sum(w.values()) or 1.0
    out = {}
    for c in scoring:
        name = str(c.get("criterion") or "")
        if not name or name not in names:
            continue
        n = max(spec.ANSWER_WORDS_MIN, round(spec.ANSWER_WORDS_TOTAL * w[name] / total))
        lim = str(c.get("page_limit") or "")
        pages, wds = re.search(r"(\d+(?:\.\d+)?)\s*pages?", lim, re.I), re.search(r"(\d+)\s*words?", lim, re.I)
        cap = int(wds.group(1)) if wds else int(float(pages.group(1)) * spec.WORDS_PER_PAGE) if pages else None
        out[name] = min(n, cap) if cap else n
    return out


#: deck-looks round 2 (owner, 10 Dec 2026): the most points a criterion answer's slide shows under the look's graphics; the rest are in its
#: notes (and the written response), and a line on the slide says how many.
CRITERION_POINTS_MAX = 6
#: ... and the most words those points hold together, so they are set well above the 12 pt floor (about 16 pt on a 16:9 slide) and the slide reads at a glance.
CRITERION_WORDS_MAX = 90


def _criterion_slides(st: dict, scoring: list) -> list:
    """One ``criterion_answer`` slide per scored criterion that has a recorded written answer (``st['d_criteria']['answers']``, one
    model call per criterion), in the buyer's order. The slide holds the answer's points, whole, within the criterion's word budget
    (criterion_budgets; what does not fit is kept in the notes, not shown). An answer that cites nothing it could use, or has no
    points, is a labelled placeholder (the person supplies it). Each slide records ``criterion`` and ``budget``."""
    answers = {str(x.get("criterion")): x for x in (st.get("d_criteria") or {}).get("answers") or [] if isinstance(x, dict) and x.get("criterion")}
    budgets = criterion_budgets(scoring)
    out = []
    for c in scoring:
        name, ans = str(c.get("criterion") or ""), answers.get(str(c.get("criterion") or ""))
        if not ans:
            continue
        budget = budgets.get(name, spec.SLIDE_TYPES["criterion_answer"]["words"])
        pts = [{"text": str(p["text"]).strip(), "refs": list(p.get("refs") or []), "basis": "sourced" if p.get("refs") else "opinion"}   # a point citing nothing is an opinion: its figures are still traced
               for p in ans.get("points") or [] if isinstance(p, dict) and str(p.get("text") or "").strip()]
        shown = _fit_rows(pts, budget, lambda p: len(p["text"].split()))
        if shown and sum(len(p["text"].split()) for p in shown) > budget:
            shown = []   # one point alone is past the budget: say so in the notes, never cut it
        if spec.GRAPHICS and shown:   # deck-looks round 2: a readable slide (points at 16 pt and up), the rest in the notes and said on it
            shown = _fit_rows(shown[:CRITERION_POINTS_MAX], CRITERION_WORDS_MAX, lambda p: len(p["text"].split())) or shown[:1]
        title = ans.get("title") or name
        if not shown:   # UAT 2026-12-10: a scored criterion with no material is a clear 'for you to fill' slide
            needs = str(ans.get("needs") or "").strip()
            parts = fill_parts(needs) or ["the written answer to this criterion, from the agency's own material"]
            weight = str(c.get("weight") or "").strip()
            head = f"For you to fill: {name}" + (f" ({weight} of the score)" if weight else "")
            sl = _slide("criterion_answer", head,   # UAT G6: one card for the one need, its own words whole (four cards read 'Proposed: roles.')
                        [{"kind": "bullets", "items": [{"text": _fill_card(need_words(needs) or parts[0], "the agency supplies it"), "human": True}]}],
                        claims=[{"text": head, "refs": [c["ref"]], "basis": "sourced"}] if weight and c.get("ref") else None,   # the weight, cited to the buyer
                        status="needs_human", label=name[:80],
                        notes=f"For you to fill: nothing in the inputs answers '{name}'. {_supply_line(parts)}" + (f" The answer drafted: {title}" if title != name else ""))
            sl["supply_ask"] = (needs[:1].lower() + needs[1:]).rstrip(".") if needs else f"supply the agency's answer to '{name}'"
        else:
            left = pts[len(shown):]
            more = [{"kind": "small", "text": f"{len(left)} more point{'s' if len(left) != 1 else ''} in the written response.", "basis": "meta"}] \
                if spec.GRAPHICS and left else []
            sl = _slide("criterion_answer", title, [{"kind": "bullets", "items": shown}] + more, claims=pts,
                        status="from_source" if all(p["refs"] for p in shown) else "drafted", label=name[:80],
                        notes=f"Written answer to '{name}' ({c.get('weight', '')}), budget {budget} words." + (f" {len(left)} further point(s) did not fit and are in the written response: " + " | ".join(p['text'] for p in left) if left else ""))
        sl["criterion"], sl["budget"] = name, budget
        out.append(sl)
    return out


#: The most cards a 'for you to fill' slide lists (fill_parts).
FILL_PARTS_MAX = 5


def need_words(needs: str) -> str:
    """A stage's 'needs' line as one card's words: 'Supply a team document: named people, their roles ... and time commitment.' gives
    'a team document: named people, their roles ... and time commitment' (the ask's verb dropped, never words of its own)."""
    t = " ".join(str(needs or "").split()).strip().rstrip(".")
    return re.sub(r"(?i)^(?:please\s+)?(?:supply|provide|give|send|share|add)\s+", "", t)


def _supply_line(parts: list) -> str:
    """'Supply: a; b.' for a 'for you to fill' slide's notes; a stage's own line that already says Supply is not said twice (UAT RT3:
    'Supply: Supply team and personnel material…')."""
    ask = "; ".join(str(p).strip() for p in parts if str(p).strip()).rstrip(".")
    if re.match(r"(?i)supply\b", ask):
        return ask[:1].upper() + ask[1:] + "."
    return f"Supply: {ask}."


def fill_parts(needs: str) -> list:
    """The things a 'for you to fill' slide asks for, one per card, from a stage's own 'needs' line: 'Supply a team document: named people,
    their roles on this campaign, relevant experience and credentials, and time commitment.' gives the four after the colon. A line with no
    list (or a list of more than FILL_PARTS_MAX) stays whole. Never words of its own: each part is the line's own words."""
    t = " ".join(str(needs or "").split()).strip().rstrip(".")
    if not t:
        return []
    body = t.split(":", 1)[1].strip() if ":" in t else t
    parts = [x.strip() for x in re.split(r",\s*(?:and\s+)?|;\s*", body) if x.strip()]
    if len(parts) < 2 or len(parts) > FILL_PARTS_MAX:
        return [t]
    return parts


#: The most routes the approach slide names (each in one line with its own words).
APPROACH_ROUTES = 3


def approach_slide(inp, profile: dict | None):
    """deck-carry G1 (owner, 2026-12-10): 'How we would approach it', built in code from the routes the person sent or greenlit in Ideation
    (inputs.carried_routes, stage c's shape from from_territory), for a type whose spine has the ``approach`` slide and that writes no
    territories (a credentials deck). Each route in its own words: its name and thought, and its lead line. No model call; None when the
    deck carries no route or the type does not show one."""
    c = getattr(inp, "carried_routes", None)
    if not (c and profile and "approach" in (profile.get("spine") or []) and c.get("territories")):
        return None
    ts = c["territories"][:APPROACH_ROUTES]
    items = []
    for t in ts:
        line = f"{t['name']}: {t.get('thought') or ''}".strip().rstrip(":")
        words = (t.get("their_words") or [])[:1]
        items.append({"text": line + (f" ('{words[0]}')" if words and words[0] not in line else ""), "basis": "creative"})
    return _slide("approach", "How we would approach it",
                  [{"kind": "bullets", "items": items}] + _from_territories_block(c.get("from_territories"), ts),
                  claims=[{"text": it["text"], "refs": [], "basis": "creative"} for it in items], status="from_source",
                  notes="The routes the person sent from Ideation, in their own words; no model wrote them. "
                        + " ".join(f"{t['name']}: why {t['why']}." for t in ts if t.get("why")))


def _carried_rows(t: dict) -> list:
    """The rows a route carried from Territories adds to its slide (territories-spinoff-out-deck): its own lines, what was checked, and what its pictures
    are (a sketch is said to be a mock-up, a frame by link carries its stated rights or 'Rights to supply'). Empty for a route the deck wrote itself."""
    if not t.get("from_territories"):
        return []
    rows = []
    if t.get("their_words"):
        rows.append(["In their words", " / ".join(t["their_words"][:3])])
    if t.get("checked"):
        rows.append(["Checked", "; ".join(t["checked"][:2])])
    if (t.get("pictures") or {}).get("line"):
        rows.append(["Pictures", t["pictures"]["line"]])
    return rows


_NUM = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen",
        "seventeen", "eighteen", "nineteen", "twenty"]


def _n(k: int) -> str:
    """A count in words: a digit on a slide is a claim the numbers check wants a source for, and a count of routes has none but the document."""
    return _NUM[k] if 0 <= k < len(_NUM) else str(k)


def _own_sketch(t: dict) -> str:
    """A route's sketch when it says something of its own: '' when it is missing or only repeats the route's name or thought (a route the
    person brought at gate 2 has a thought and no sketch; an older stage c wrote its name there)."""
    sk = str(t.get("sketch") or "").strip()
    return "" if not sk or sk.casefold() in {str(t.get(k) or "").strip().casefold() for k in ("name", "thought")} else sk


def _from_territories_block(ft, territories=None) -> list:
    """'Two routes from Ideation' on the recommendation slide, with who greenlit them and how many were not chosen. Nothing when the deck wrote its own.
    The routes are named as stage c holds them now (``territories``): a route the person renamed at gate 2 goes by its new name, and a route
    the team brought itself is said as the team's own (UAT golden run 2026-11-29: the footnote named the route by the name it had before gate 2)."""
    if not isinstance(ft, dict) or not ft.get("count"):
        return []
    n = ft["count"]
    ts = [t for t in territories or [] if isinstance(t, dict) and t.get("name")]
    carried = [t["name"] for t in ts if t.get("from_territories")]
    names = carried if len(carried) == n else list(ft.get("names") or [])
    own = [t["name"] for t in ts if t.get("origin") == "human" and not t.get("from_territories")]
    left = f" {_n(ft['not_chosen']).capitalize()} more {'was' if ft['not_chosen'] == 1 else 'were'} not chosen." if ft.get("not_chosen") else ""
    mine = f" Our own route{'s' if len(own) != 1 else ''}: {', '.join(own)}." if own else ""
    # who greenlit them is the team's record, never a client line (UAT 2026-12-12 #111 printed 'greenlit by Hello tester' on the slide):
    # it goes to the presenter's notes (_greenlit_note)
    return [{"kind": "small", "text": f"{_n(n).capitalize()} route{'s' if n != 1 else ''} from {from_territory.SOURCE_TOOL}: {', '.join(names)}.{left}{mine}", "basis": "meta",
             **_aside("also")}]   # where the routes came from: the presenter says it, so a lean slide that runs long moves it to the notes


def _greenlit_note(sl: dict, ft) -> dict:
    """The recommendation slide with who greenlit the carried routes in its notes (the presenter's, never the client's slide; UAT #111)."""
    if isinstance(ft, dict) and ft.get("count") and ft.get("greenlit_by"):
        sl["notes"] = "\n\n".join(x for x in [str(sl.get("notes") or "").strip(), f"Routes greenlit by {ft['greenlit_by']} in {from_territory.SOURCE_TOOL}."] if x)
    return sl


def brief_gaps(inp, st: dict) -> list:
    """brief gaps (spec.BRIEF_GAPS): what is wrong with or missing from the brief. The brief tool's list when the brief carries one; else
    the intake's (stage a0, the same detection on the prompt and documents); else the rule checks on the prompt and documents (a recorded
    a0 from before the detection). Empty when there is nothing to read."""
    if inp.brief_issues:
        return [i for i in inp.brief_issues if isinstance(i, dict) and i.get("question")]
    a0 = (st.get("a0") or {}).get("brief_issues")
    if isinstance(a0, list) and a0:
        return [i for i in a0 if isinstance(i, dict) and i.get("question")]
    from .stages import brief_issues_of   # noqa: PLC0415  (stages puts the engine on the path for brief_issues)
    return brief_issues_of(inp)


def _quarantine_brief(inp, quotes: list) -> list:
    """Never adopt a suspected foreign passage as the client's: a brief field value (or a part of one) that repeats one of ``quotes``
    is emptied in ``inp.brief`` (a prompt-only run's intake may have filled it from the pasted passage). Returns what was lifted."""
    import brief_issues   # noqa: PLC0415
    lifted = []
    for fid, f in inp.brief.items():
        v = f.get("value")
        if isinstance(v, str) and any(brief_issues.matches(v, q) for q in quotes):
            lifted.append(f"{fid}: {v}")
            f["value"] = None
        elif isinstance(v, dict):
            for k, x in list(v.items()):
                if isinstance(x, str) and any(brief_issues.matches(x, q) for q in quotes):
                    lifted.append(f"{fid}.{k}: {x}")
                    v[k] = None
        elif isinstance(v, list):
            keep = [x for x in v if not (isinstance(x, str) and any(brief_issues.matches(x, q) for q in quotes))]
            lifted += [f"{fid}: {x}" for x in v if x not in keep]
            f["value"] = keep
    return lifted


#: How the gaps slide states a brief's contamination, plainly, before its question (round 4 blind judging: no deck said that one brief carried
#: another client's objectives). Engine words; the topic is the issue's own closed-set topic.
FOREIGN_LINE = "Part of the brief{about} appears to come from another brand's brief; we've set it aside."
CONTRADICTION_LINE = "The brief contradicts itself{about}."


def gap_line(i: dict) -> str:
    """One gap as the slide says it: a foreign passage or a contradiction is stated plainly first (FOREIGN_LINE, CONTRADICTION_LINE), then
    its question (or 'Please confirm.'); a missing basic is its question."""
    q = str(i.get("question") or "").strip()
    topic = str(i.get("topic") or "").strip().replace("_", " ")
    known = bool(topic) and topic != "other"
    if i.get("kind") == "foreign_content":
        return f"{FOREIGN_LINE.format(about=f' (the {topic})' if known else '')} {q or 'Please confirm.'}"
    if i.get("kind") == "contradiction":
        return f"{CONTRADICTION_LINE.format(about=f' on the {topic}' if known else '')} {q or 'Please confirm which holds.'}"
    return q


def _brief_gaps_slide(gaps: list):
    """The presented 'What the brief doesn't tell us': the top spec.BRIEF_GAPS_MAX issues as questions for the client, in the order the
    detection ranks them (another brief's text first, then contradictions, then the missing basics). What each is and why it matters,
    with the brief's own words where it quotes them, go to the speaker notes. None with no issue."""
    top = [i for i in gaps if str(i.get("question") or "").strip()][:spec.BRIEF_GAPS_MAX]
    if not top:
        return None
    notes = ["What the brief doesn't tell us (each issue, why it matters, and the brief's words where quoted):"]
    for i in top:
        notes.append(f"- {i.get('kind', '').replace('_', ' ')} ({i.get('topic', '')}): {i.get('what', '')} Why it matters: {i.get('why_it_matters', '')}"
                     + (f" The brief says: \"{i['quote']}\"" if i.get("quote") else "")
                     + (" Kept out of the objectives (it reads as another brief's)." if i.get("kind") == "foreign_content" else ""))
    if len(gaps) > len(top):
        notes.append(f"{len(gaps) - len(top)} more in the appendix list ({spec.CLIENT_ASKS_TITLE}).")
    sl = _slide("questions", spec.BRIEF_GAPS_TITLE, [{"kind": "bullets", "items": [{"text": gap_line(i), "basis": "meta"} for i in top]}],
                status="from_source", notes="\n".join(notes))
    sl["section"] = "The brief"
    sl["role"] = "brief_gaps"
    return sl


def build(inp, st: dict, *, client: str, project: str, agency: str = "[Agency]", fmt: str = "pitch", fit: dict | None = None,
          profile: dict | None = None, pictures: dict | None = None, production: bool = False, working_title: str = "",
          present: dict | None = None) -> dict:
    """Build the deck dict. ``st`` holds stage outputs keyed a, b, c, d (any may be absent);
    ``fmt``: spec.FORMATS, the agency pitch (default) or the full deck; ``fit``: the fit judge's
    verdicts, which decide the evidence a pitch presents; ``profile``: a deck type (profiles.load).
    With none, or an ``arrange: legacy`` one, the deck is built exactly as before types existed; an
    ``arrange: spine`` one orders and filters the slides by its spine (_arrange_spine). ``pictures`` (images.bind_frames) holds the image
    slots to attach, found by territory id here, never by a slide's title or place; None (the default) writes no slot and no asset."""
    pictures = pictures or {}
    _intake_apply(inp, st)
    st = _normalize(st)
    gaps, foreign, lifted = [], [], []
    if spec.BRIEF_GAPS:   # brief gaps: the brief's problems, and no suspected foreign passage as the client's objective
        import brief_issues   # noqa: PLC0415
        gaps = brief_gaps(inp, st)
        foreign = brief_issues.foreign_quotes(gaps)
        lifted = _quarantine_brief(inp, foreign) if foreign else []
    title_notes, fin = "", {}
    if spec.FINISH:   # finish fixes: the title states no scope the brief does not ('National' for a regional client)
        from . import finish   # noqa: PLC0415
        project, dropped = finish.scope_checked(project, inp)
        if dropped:
            title_notes = f"The project name lost '{', '.join(dropped)}': the brief does not say it (the title states only what the brief states)."
            fin["scope_dropped"] = dropped
    a, b, c, d = st.get("a") or {}, st.get("b") or {}, st.get("c") or {}, st.get("d") or {}
    b = cite_answers(b, inp)   # deck-carry fix 1: a claim on a fact a research answer rests on stands on that answer too
    if production:   # pictures only: no film execution, whatever the brief's channels or a recorded idea say
        d = dedupe_executions(drop_film(d))
    line_, explicit_ = stated_line(inp)
    persons_line = idea_person_line(d)   # deck-gate-edits: the line the person wrote at gate 3 is the line, whatever the brief states
    if line_ and d and not persons_line and (explicit_ or not d.get("idea_from")):   # the line the brief or the prompt states, word for word,
        d = keep_stated_line(d, line_, explicit_)   # over any longer or reworded one; a greenlit route's own line (idea_from) is never cut to the brief's SMP
    if d and d.get("campaign_line") and not persons_line:   # the brief's own case, never a lower-cased first word (UAT round 4 F30)
        cased = line_case(d["campaign_line"], inp)
        if cased != d["campaign_line"]:
            d = keep_stated_line(d, cased, True) if d["campaign_line"].lower() == cased.lower() else {**d, "campaign_line": cased}
    if not d.get("how_it_answers") and isinstance(d.get("answers_objection"), dict):   # a live stage d's shape
        d = {**d, "how_it_answers": d["answers_objection"].get("how", "")}
    reqs = [r for r in a.get("requirements") or [] if not spec.internal_wording(r.get("text"))]   # a stage that copied 'field is null' into a requirement
    reqs = [as_work_rule(r) for r in reqs]   # UAT G6 106: 'avoid the phrase ...' is the agency's rule of work, kept for the whole deck, never a slide line
    if foreign:   # brief gaps: a requirement that repeats another brief's passage is not this brief's (it never reaches the trace either)
        import brief_issues   # noqa: PLC0415
        gone = [r for r in reqs if any(brief_issues.matches(r.get("text"), q) for q in foreign)]
        reqs = [r for r in reqs if all(r is not g for g in gone)]
        lifted += [f"requirement {r.get('id')}: {r.get('text')}" for r in gone]
    R = Resolver(inp, reqs)
    S = []  # ordered slides

    # 1. Title
    line = str(d.get("campaign_line") or "").strip()
    named_by_project = production and line and working_title.strip() and project.strip() == working_title.strip()   # Start prefilled the Production project's name and nobody changed it
    if named_by_project and len(line.split()) > _LINE_WORDS:   # UAT round 4 F27: a proposition-length 'line' filled the cover until it lost its picture
        named_by_project = False
    proj = "" if re.fullmatch(r"\s*\[[^\]]*\]\s*", project or "") else str(project or "").strip()   # a '[Project]' placeholder is no name
    cover = spec.client_and(client, line) if named_by_project else (spec.client_and(client, proj) if proj else (spec.client_and(client, line) if line and len(line.split()) <= _LINE_WORDS else client))   # the client said once (deck-simple-plan)
    S.append(_slide("title", cover,   # then the cover names the client and its line, not a working name; never a bare 'Client:' (UAT round 4)
                    [{"kind": "text", "text": f"A response from {agency}"},
                     {"kind": "text", "text": _placeholder("presenter and date", "presented by the account lead and planner", "who presents, and the date"), "human": True}],
                    status="needs_human", slots=pictures.get("title"), notes=title_notes))

    # 2. Brief restated
    items = _objective_items(inp, reqs)
    if foreign:   # brief gaps: an objective that repeats a passage from another brief never reaches the objective slide
        import brief_issues   # noqa: PLC0415
        gone = [i for i in items if any(brief_issues.matches(i["text"], q) for q in foreign)]
        items = [i for i in items if all(i is not g for g in gone)]
        lifted += [f"objective item: {g['text']}" for g in gone]
    ob_items, ob_notes = finish.objectives(inp, items) if spec.FINISH else (items, [])   # finish fixes: the brief's facts, primary first, said once
    ob = _objective_slide(inp, ob_items)
    if ob and ob_notes:
        ob["notes"] = "\n\n".join([x for x in [ob.get("notes") or ""] if x.strip()] + ob_notes)
    if ob:   # 1b. Objective: the number that has to move, at slide 2 (the read-back of the whole brief stays in the appendix)
        S.append(ob)
    gs = _brief_gaps_slide(gaps) if gaps else None
    if gs:   # 1c. brief gaps: what the brief doesn't tell us, as questions for the client, presented right after what it asks for
        if lifted:
            gs["notes"] += "\n\nKept out of the brief and the objectives as another brief's text:\n" + "\n".join(f"- {x}" for x in lifted)
        S.append(gs)
    S.append(_slide("brief_restated", "What you asked us to do, in your words",
                    [{"kind": "bullets", "items": items}, *_success_callout(inp, b, R)],
                    status="from_source"))

    # 2b. The written answers, one per scored criterion (a type whose spine holds ``criterion_answer``: the tender response)
    if profile and "criterion_answer" in profile["spine"]:
        S += _criterion_slides(st, a.get("scoring") or [])

    # 3. Scoring (tenders only): the client's criteria as the deck's map; rows filled once numbered
    if a.get("scoring"):
        S.append(_slide("scoring", "Your criteria, and where this presentation answers each",
                        [{"kind": "table", "rows": [], "refs": [s["ref"] for s in a["scoring"]]},
                         {"kind": "callout", "text": "Only the written response boxes are scored. This deck is the presentation: everything that must score is also in the written response.",
                          "refs": [r["ref"] for r in a.get("rules", [])], "internal": True}],
                        status="from_source",
                        notes="Minimum scores and page limits: " + "; ".join(f"{s['criterion']}: min {s['min']}, {s['page_limit']}" for s in a["scoring"])))

    # 4. Real question
    person = storyline_edit.person_of(b)   # deck-beat-editor: the person's storyline at gate 1 (their order, their own beats, what they took out)
    gone = set(person.get("deleted") or [])
    beats_mine = storyline_edit.beats_changed(b)   # the owner's rule: the person's order wins only when they edited the beats
    kept = {"beat_kept": True} if beats_mine else {}   # with the person's storyline, each of its beats is presented (never moved behind the divider)
    beat = lambda sl, key: ({**sl, "beat": key, **kept, **({"person_words": True} if b[key].get("person_words") and sl["title"] == b[key]["title"] else {})}   # noqa: E731
                            if key in storyline_edit.section_keys(b) else sl)   # a slide that tells a gate-1 beat; person_words: its title is the person's
    if b.get("reframe"):
        rf = b["reframe"]
        S.append(beat(_slide("real_question", rf["title"], [{"kind": "statement", "text": rf["line"]}], claims=rf.get("claims"), status="drafted"), "reframe"))

    # 5. Gap chart (only with numeric evidence)
    gc = b.get("gap_chart")
    if gc and gc.get("series") and all(R.kind(s["ref"]) in ("docfig", "fact") for s in gc["series"]):
        S.append(beat(_slide("chart", gc["title"],
                             [{"kind": "chart", "chart": {"type": "bar", "series": gc["series"], **({"hero": gc["hero"]} if gc.get("hero") else {})}},
                              {"kind": "text", "text": gc["takeaway"], "refs": gc.get("takeaway_refs", [])}],
                             claims=[{"text": gc["takeaway"], "refs": gc.get("takeaway_refs", []), "basis": "sourced"}],
                             status="from_source", visual={"kind": "chart"}), "gap_chart"))
    elif gc and beats_mine and gc.get("person_words") and "gap_chart" in storyline_edit.section_keys(b):   # G1 UAT: a beat the person reworded with no chart to
        S += [{**x, "beat": "gap_chart", "person_words": True} for x in _person_beats({"beats": [{"id": "gap_chart", "title": gc["title"]}]}, inp)]   # draw still has its slide, in their words
        # (RT1 113: never the agents' own no-chart beat, which is a note about the deck ('No figures are available, so this slide stays out'), not a slide)

    # 6. Barrier + insight
    if b.get("barrier"):
        br = b["barrier"]
        blocks = [{"kind": "bullets", "items": [{"text": p["text"], "refs": p["refs"]} for p in br["points"]]}]
        if br.get("chart") and br["chart"].get("series") and all(R.kind(s["ref"]) in ("docfig", "fact") for s in br["chart"]["series"]):
            blocks.insert(0, {"kind": "chart", "chart": {"type": "bar", "title": br["chart"].get("title") or br.get("title") or "", "series": br["chart"]["series"]}})
        S.append(beat(_slide("chart", br["title"], blocks, claims=br["points"], status="drafted", visual={"kind": "chart"}), "barrier"))
    ins = b.get("insight") or {}
    built = _insight(b, st.get("insight_judge"), inp)
    insight_meta = {}
    if built:   # three candidates, the chosen one as the three-line truth (DECK-CRAFT-PLAN 3.3)
        S.append(beat(built[0], "insight"))
        insight_meta = {"insight": built[1], "insight_candidates": built[2]}   # candidates for Gate 1 (the person picks, edits or retries)
    elif "insight" not in gone:   # the person took the insight beat out at gate 1: no slide stands in for it
        S.append(beat(_slide("insight", ins.get("title") or "The insight",
                        [{"kind": "quote", "text": ins.get("human_truth") or _brief_text(inp, "insight"),
                          **({"refs": ins["human_truth_refs"]} if ins.get("human_truth_refs") else {"basis": "creative"})},
                         {"kind": "text", "text": _brief_text(inp, "insight", "To agree."), "refs": ["brief:insight"]},
                         {"kind": "bullets", "items": [{"text": e["text"], "refs": e["refs"]} for e in ins.get("evidence", [])]}],
                        claims=ins.get("evidence"), status="drafted",
                        notes=ins.get("note", "")), "insight"))

    # 7. Audience
    au = b.get("audience") or {}
    if au.get("persona") and not persona_grounded(inp, au["persona"]):
        au = {k: v for k, v in au.items() if k != "persona"}   # a person the inputs never named ('Maya, 31') is an invention: left out, never shown
    S.extend([] if "audience" in gone else [beat(_slide("audience", au.get("title") or "Who we are talking to",
                    [{"kind": "text", "text": au.get("primary") or _brief_text(inp, "audience"), "refs": au.get("refs", ["brief:audience"])},
                     {"kind": "text", "text": au.get("two_halves", ""), **(_aside("also") if str(au.get("two_halves") or "").strip() else {})},
                     *[{"kind": "quote", "text": v["text"], "refs": v["refs"]} for v in au.get("voices", []) if v.get("refs")],
                     {"kind": "card", "title": "Who the work is written for", "text": f"{au['persona']['name']}. {au['persona']['line']}", **_aside("also")} if au.get("persona") else {"kind": "text", "text": ""},
                     {"kind": "small", "text": au.get("also", ""), **(_aside("also") if str(au.get("also") or "").strip() else {})}],
                    status="drafted", slots=None), "audience")])

    # 8. Proposition
    pr = b.get("proposition") or {}
    smp = _brief_text(inp, "smp", "To agree.")
    rtb_items = [{"text": r["text"], "refs": r["refs"]} for r in pr.get("rtbs", [])] or \
                [{"text": t, "refs": ["brief:reasons_to_believe"]} for t in ((inp.brief.get("reasons_to_believe") or {}).get("value") or [])]
    ft = today_from(b.get("from_to") or {}, inp)
    blocks = []   # the single thought is the slide's title (an action title, not a label)
    if ft:
        blocks.append({"kind": "fromto", "from": ft["from"], "to": ft["to"], "refs": ft.get("refs", [])})
    blocks.append({"kind": "bullets", "title": "Why they will believe it", "items": rtb_items})
    if b.get("objection") and not d.get("how_it_answers"):   # else the idea slide answers it (said once)
        blocks.append({"kind": "small", "text": f"The objection it must beat: {b['objection']['text']} {b['objection']['answer']}", **_aside("why")})
    if pr.get("person_words") and str(pr.get("title") or pr.get("line") or "").strip():   # the person's proposition at gate 1 (a beat or the line): their words win
        prop_title, psrc = str(pr.get("title") or pr.get("line")).strip(), "person"
    elif spec.SHOW_WORK:   # show the work: stage b's own single-minded proposition; a missing one is validate's proposition_line error
        from . import show_work   # noqa: PLC0415
        prop_title, psrc = show_work.proposition_title(b, smp)
    else:
        prop_title, psrc = (smp if smp != "To agree." else "The single thought"), None
    if "proposition" not in gone:   # its title: the brief's single thought, unless the person reworded the proposition beat at gate 1
        ps = _slide("proposition", prop_title, blocks, claims=rtb_items, status="drafted")
        if psrc:
            ps["proposition_source"] = psrc
        if spec.SHOW_WORK and smp and smp != "To agree.":
            ps["brief_smp"] = smp
        S.append(beat(ps, "proposition"))
    S += _person_beats(person, inp)   # the beats the person added at gate 1: their words, after the proposition until their order places them
    S.append(_competition_slide(d, b.get("insight_candidates")))   # the alternatives the client could pick, and the plan to win (a placeholder when the inputs name none)

    # 9. Territories
    for t in c.get("territories", []):
        S.append(_slide("territory", f"Territory: {t['name']}",
                        [{"kind": "statement", "text": t["thought"], "basis": "creative"},
                         {"kind": "kv", "items": [["Why it fits", t["why"]]] + [[k, t[f]] for k, f in (("Mood", "mood"), ("Risks", "risks")) if t.get(f)] + _carried_rows(t),
                          "basis": "creative"},
                         *([{"kind": "sketch", "text": t["sketch"], "basis": "creative"}] if _own_sketch(t) else [])],
                        claims=[{"text": t["thought"], "refs": [], "basis": "creative"}], status="drafted",
                        visual={"kind": "image_prompt", "prompt": f"Mood frame for '{t['name']}': {t.get('mood') or _own_sketch(t) or t['thought']}", "status": "illustrative, not final"},
                        label=f"Territory {t['name']}", slots=(pictures.get("territory") or {}).get(t["id"])))
    if c.get("territories"):
        rk = c.get("ranking") or {}
        names = {t["id"]: t["name"] for t in c["territories"]}
        named = lambda txt: re.sub(r"\b(" + "|".join(map(re.escape, names)) + r")\b", lambda m: f"'{names[m.group(1)]}'", txt)
        by_id = {t["id"]: t for t in c["territories"]}
        # a route carried from Ideation says its own why: its ranking reason ('Ranked third by the blind judge; stretch') is the team's record,
        # in the presenter's notes (UAT 2026-12-12 #111 printed it in the client's table)
        own_why = lambda tid: (by_id.get(tid) or {}).get("why") or (by_id.get(tid) or {}).get("thought") or ""   # noqa: E731
        carried = lambda tid: bool((by_id.get(tid) or {}).get("from_territories"))   # noqa: E731
        rows = [["Territory", "Why (or why not)"]] + [[names[tid], own_why(tid) if carried(tid) else named(rk.get("reasons", {}).get(tid, ""))]
                                                      for tid in rk.get("order", [])]
        ranked = "\n".join(f"- {names[tid]}: {rk['reasons'][tid]}" for tid in rk.get("order", []) if carried(tid) and (rk.get("reasons") or {}).get(tid))
        chosen = next((t for t in c["territories"] if t["id"] == c.get("chosen")), c["territories"][0])
        from . import show_work   # noqa: PLC0415
        routes_sl = show_work.routes_slide(c, _slide) if spec.SHOW_WORK else None
        if routes_sl is not None:   # show the work: one slide, every route in one line, the recommendation marked
            routes_sl["blocks"] = routes_sl["blocks"] + _from_territories_block(c.get("from_territories"), c.get("territories"))
            S.append(_greenlit_note(routes_sl, c.get("from_territories")))
        else:
            S.append(_greenlit_note(_slide("territory_choice", f"We recommend '{chosen['name']}'",
                            [{"kind": "table", "rows": rows}] + _from_territories_block(c.get("from_territories"), c.get("territories")) +
                            [{"kind": "small", "text": f"Chosen by: {c.get('chosen_by', 'to confirm')}. Ranked by: {rk.get('by', 'to confirm')}.", "basis": "meta", "internal": True}],
                            claims=[{"text": "Recommendation", "refs": [], "basis": "opinion"}], status="drafted",
                            notes=("Why each route (the ranking):\n" + ranked) if ranked else ""), c.get("from_territories")))

    # 10. Idea
    if d.get("campaign_line"):
        S.append(_slide("idea", d["campaign_line"],
                        [{"kind": "statement", "text": d["idea"]},
                         {"kind": "text", "text": d.get("how_it_answers", ""), **(_aside("why") if str(d.get("how_it_answers") or "").strip() else {})}],
                        claims=[{"text": d["idea"], "refs": [], "basis": "creative"}], status="drafted", slots=pictures.get("idea")))
    # 11. Executions
    legal = legal_lines(inp) + (guardrail_lines(inp) if less_text.on() else [])
    from .inputs import breaks_voice, voice_checks   # noqa: PLC0415
    vc = voice_checks(getattr(inp, "brand_voice", None))   # deck-carry fix 3: the client's voice is part of the check the copy is held to
    route_name = next((t.get("name") for t in (c.get("territories") or []) if t.get("id") == c.get("chosen")), None)
    route_name = None if _is_route_name(d.get("campaign_line"), route_name) else route_name   # the route's name as its campaign line is the sign-off
    titles = execution_titles(d.get("executions") or [])
    for n_x, x in enumerate(d.get("executions", [])):
        named = [ln for ln in x["copy"] if _is_route_name(ln, route_name)]   # deck-carry: the route's name is not a line of the work
        x = {**x, "copy": [ln for ln in x["copy"] if ln not in named] or x["copy"]} if named and len(named) < len(x["copy"]) else x
        named = [ln for ln in named if ln not in x["copy"]]
        copy, took = take_legal_lines(x["copy"], legal)   # the legal line is small print on the work, never the slide's copy (UAT round 4 F28)
        off = [(ln, breaks_voice(ln, vc)) for ln in copy if breaks_voice(ln, vc)]
        if off and len(off) < len(copy):   # a line that breaks the voice leaves the work for the notes, verbatim (never the work's only line)
            copy = [ln for ln in copy if not breaks_voice(ln, vc)]
        else:
            off = []
        if less_text.on():   # deck-less-text: a line that clears legal review is a guardrail, not copy (UAT Brúach: printed at copy size)
            took += [ln for ln in copy if LEGAL_REVIEW.search(str(ln))]
            copy = [ln for ln in copy if not LEGAL_REVIEW.search(str(ln))]
        cp = {"kind": "copy", "lines": copy, "answer": x["answer"], "basis": "creative"}
        if less_text.on():   # the answer is the presenter's line at lean (layouts: fit.answer_notes); the legal line is always in the notes, under Also
            cp.update({**({"answer_aside": "also"} if str(x.get("answer") or "").strip() else {}), **({"legal_lines": list(took)} if took else {})})
        S.append(_slide("execution", titles[n_x],
                        [{"kind": "text", "text": "Role: " + x["role"]}, cp],
                        claims=[{"text": " / ".join(copy), "refs": [], "basis": "creative"}], status="drafted",
                        visual=x.get("visual"), label=f"Execution {channel_caveat(x['channel'])[0][:60]}",
                        notes="\n\n".join(t for t in [f"{CHANNEL_NOTE} {x['channel']}" if channel_caveat(x["channel"])[1] else "",
                                                        ("The work carries the brief's legal line as small print: " + " ".join(took)) if (took and not less_text.on()) else "",
                                                        *[f"{VOICE_NOTE} {ln} (the voice says: {rule})" for ln, rule in off],
                                                        *[f"{ROUTE_NAME_NOTE} {ln}" for ln in named]] if t)))
    if spec.SHOW_WORK and d.get("campaign_line"):   # the concept on a page (deck/concept_pack.py): presented when it fits, else first in the appendix
        from . import concept_pack   # noqa: PLC0415
        cs = concept_pack.slide(concept_pack.build({"c": c, "d": d}), _slide)
        if cs is not None:
            S.append(cs)
    # 12. Channel roles
    if d.get("channel_roles"):
        rows = [["Channel", "Its one job"]] + [[r["channel"], r["role"]] for r in d["channel_roles"]]
        S.append(_slide("channel_roles", "Each channel has one job", [{"kind": "table", "rows": rows, "refs": [r["ref"] for r in reqs if r["kind"] in ("scope", "objective", "audience")]}], status="drafted",
                        notes="Scope check: the tender lists paid social, search, programmatic, broadcast radio and video, outdoor and print."
                        if (profile or {}).get("buyer_order") else ""))   # a tender's own note: an agency pitch has no tender (round 3: it said so on slide 14)

    # 12b. Innovation and impact: what makes the plan work harder than its media list
    inn = d.get("innovation") or {}
    if inn.get("points"):
        S.append(_slide("innovation", inn["title"],
                        [{"kind": "bullets", "items": [{"text": x["text"], "refs": x.get("refs", []), "basis": x.get("basis", "proposal")} for x in inn["points"]]}],
                        claims=[{"text": x["text"], "refs": x.get("refs", []), "basis": x.get("basis", "proposal")} for x in inn["points"]],
                        status="drafted"))

    # 13. Guardrails (category safety + legal lines + tone)
    S.append(_guardrails(inp, st))

    # 14. Measurement
    if d.get("measurement"):
        # a ref to an empty brief field supports nothing: off first, so the claim's basis below reads the refs that are left (a measure
        # resting only on an empty field is a proposal, as one with no refs always was)
        d = {**d, "measurement": [{**m, "refs": [r for r in m["refs"] if not R.brief_empty(r)]} if isinstance(m.get("refs"), list) and any(R.brief_empty(r) for r in m["refs"]) else m
                                  for m in d["measurement"]]}
        # a model may write a baseline or a KPI as a bare number (23.8): every cell and claim is text
        base = lambda m: str(m.get("baseline") or "").strip() or "None in the brief: set before launch"
        rows = [["What we measure", "Baseline", "How"]] + [[str(m["kpi"]), base(m), str(m.get("how") or "")] for m in d["measurement"]]
        rows, how_note = measurement_rows(rows)
        refs = sorted({r for m in d["measurement"] for r in m.get("refs", [])})
        S.append(_slide("measurement", d.get("measurement_title") or "How we will know it worked",
                        [{"kind": "table", "rows": rows, "refs": refs + [r["ref"] for r in reqs if r["kind"] == "objective"]}],
                        claims=[{"text": f"{m['kpi']} baseline {base(m)}", "refs": m.get("refs", []), "basis": m.get("basis", "sourced") if m.get("refs") else "proposal"} for m in d["measurement"]],
                        status="drafted", notes=how_note))
    mp = _measurement_plan_slide(d, reqs)   # 14b. the plan behind the measures: baseline, target, lag, confounders
    if mp:
        S.append(mp)
    # 15a. deck-carry G1: a type that shows the routes sent from Ideation without writing territories (credentials) says how we would approach it
    ap = approach_slide(inp, profile)
    if ap is not None:
        S.append(ap)
    # 15. Process
    if d.get("process"):
        S.append(_slide("process", "How we would run it with you",
                        [{"kind": "steps", "items": [[p["step"], p["text"]] for p in d["process"]], "basis": "proposal"}], status="drafted"))
    elif profile and profile["arrange"] == "spine" and "process" in profile["spine"] and not profiles.runs(profile, "d"):
        # a type that runs no stage d (a credentials deck) still shows how we work: a labelled placeholder a person fills
        S.append(_slide("process", "How we would work with you",
                        [{"kind": "bullets", "items": [
                            {"text": _placeholder(what, prop, confirm), "human": True} for what, prop, confirm in (
                                ("first weeks", "how we would start and who leads each step", "the first steps and the people who lead them"),
                                ("working rhythm", "how often we meet and who the client's one contact is", "the meeting rhythm and the named contact"),
                                ("how we decide", "how we bring the client into decisions", "who signs off at each step"))]}],
                        status="needs_human"))
    # 16. Timeline
    if d.get("timeline"):
        S.append(_slide("timeline", "From appointment to evaluation",
                        [{"kind": "steps", "items": [[t["phase"], t["when"]] for t in d["timeline"]], "refs": sorted({r for t in d["timeline"] for r in t.get("refs", [])})}],
                        claims=[{"text": t["when"], "refs": t.get("refs", []), "basis": t.get("basis", "sourced")} for t in d["timeline"]],
                        status="drafted"))
    # 16b. Risks: presented, before the investment and the ask (the deck does not end on them)
    S.append(_risks_slide(d))
    # 17-20. Human-only
    budget, bref, bnote = _budget_given(inp)
    inv_blocks = [{"kind": "text", "text": "Budget given: " + (budget or "not given"), "refs": [bref] if budget else []}]
    inv_blocks.append({"kind": "bullets", "items": [
        {"text": _placeholder("option A", "a working split of fees, production and media", "the split, from the agency's rate card"), "human": True},
        {"text": _placeholder("option B", "a media-weighted version", "whether the client wants a lean or a heavier option"), "human": True}]})
    S.append(_slide("investment", "Investment: options to agree", inv_blocks, status="needs_human", notes=bnote))
    S.append(_slide("team", "The team you would work with",
                    [{"kind": "bullets", "items": [{"text": _placeholder(role, "a named person", "name and one-page CV"), "human": True}
                                                   for role in ["project lead", "strategic planner", "creative lead", "digital lead", "media planning and buying lead"]]}],
                    status="needs_human"))
    S.append(_slide("credentials", "Work like this we have done before",
                    [{"kind": "bullets", "items": [{"text": _placeholder("case study 1", "a comparable integrated campaign with outcomes", "which campaign, its results and a referee"), "human": True},
                                                   {"text": _placeholder("case study 2", "a second comparable integrated campaign", "which campaign, its results and a referee"), "human": True}]}],
                    status="needs_human"))
    if spec.FINISH:   # finish fixes: a clean ask (the platform as the statement, the open questions, a date only when the inputs give one)
        got = intake.human_fill(inp, "next_step", SUPPLY_FOR["next_step"])   # the person's own answer to the decision-date card first
        date = (got["items"][0][0].strip() if got and got.get("items") else None) or finish.decision_date(finish.stated_text(inp, lower=False))
        close = (profile or {}).get("close")   # type-flows: the type's own close; none (the agency pitch, no type) keeps the platform ask
        route = next((t.get("name") for t in (st.get("c") or {}).get("territories") or [] if t.get("id") == (st.get("c") or {}).get("chosen")), None)
        S.append(_slide("next_step", close["title"] if close else "What we would like to agree today",
                        finish.close_blocks(d.get("campaign_line"), date, bool(gaps), close=close, route=route),
                        status="drafted", notes="" if date else "No decision date in the inputs: it is asked for in the appendix list, never shown as a blank."))
    else:
        S.append(_slide("next_step", "What we would like to agree today",
                        [{"kind": "bullets", "items": [{"text": f"Agree '{d['campaign_line'].rstrip('.')}' as the campaign platform" if d.get("campaign_line") else "Agree the campaign platform", "basis": "proposal"},
                                                       {"text": _placeholder("decision date", "a date for the decision", "the date the client will decide"), "human": True}]}],
                        status="needs_human"))
    # 21. Questions
    qs = list(dict.fromkeys(q["question"] for q in inp.open_questions if q.get("question") and not answered_question(q["question"])))   # only open ones: an answered question is settled
    if qs:   # no open question, no slide: an empty list is not a slide (round 3: "Questions we would settle" came out with nothing under it)
        S.append(_slide("questions", "Questions we would settle in the first fortnight",
                        [{"kind": "bullets", "items": [{"text": q, "basis": "meta"} for q in qs[:LIST_ITEMS]]}], status="from_source",
                        notes=f"{len(qs)} open questions from the brief; {max(0, len(qs) - LIST_ITEMS)} more in the brief itself." + (f"\n{_more_questions(qs)}" if len(qs) > LIST_ITEMS else "")))

    _fill_human_only(S, inp)   # what the person supplied (answers to supply cards, their own documents) fills what a model never invents
    agency_about(S, inp, profile)   # a credentials deck: 'who we are' from the agency's own material, when it has some
    fill_on_screen(S, profile)   # a type's core slide still only placeholders: a designed 'for you to fill' slide, its question on what needs you
    meta = {"client": client, "project": project, "agency": agency, "kind": "agency", "format": fmt,
            "stages": {k: (v or {}).get("produced_by") for k, v in st.items()}, **insight_meta, "storyline_order": list(person.get("order") or []) if beats_mine else [],
            "persons_lines": [t for t in (prop_title if psrc == "person" else None, persons_line) if t]}
    if spec.FINISH:
        meta["finish"] = fin
    if present:   # the ten-slide cap: the person's {max_slides, add} (spec.RESERVE; arrangement only, _complete pops it)
        meta["present_ask"] = present
    if gaps:   # brief gaps: the whole list (the slide shows the top ones; the appendix list asks every question)
        meta["brief_gaps"] = gaps
    if isinstance(d.get("chain"), dict) and any(str(d["chain"].get(k) or "").strip() for k in CHAIN_PHRASES):
        meta["chain"] = d["chain"]   # stage d's written chain: the phrases validate.chain_links finds on the slides they name
    return _complete(S, reqs, R, inp, meta, fmt, fit, scoring=a.get("scoring") or [], messages=d.get("messages") or [], territories=c,
                     profile=profile, rules=a.get("rules") or [], production=production)


def _strip_ids_on_slides(S: list) -> None:
    """No evidence id on a slide: a stage that wrote '(f_AB12CD, brief:audience, req:r6)' into a sentence (the territory text did, full-flow UAT
    2026-11-23: 15 in the PDF) has it taken out here, at the source, so the review, the present view and every export read the same words.
    A ``refs`` list is data and stays; only the words shown change."""
    from .export_clean import _SKIP_KEYS, strip_ids   # noqa: PLC0415

    def walk(node):
        if isinstance(node, str):
            return strip_ids(node)
        if isinstance(node, list):
            return [walk(x) for x in node]
        if isinstance(node, dict):
            return {k: (v if k in _SKIP_KEYS else walk(v)) for k, v in node.items()}
        return node
    for sl in S:
        for k in ("title", "label"):
            if isinstance(sl.get(k), str):
                sl[k] = strip_ids(sl[k])
        sl["blocks"] = walk(sl.get("blocks") or [])


def drop_empty_brief_refs(S: list, R) -> int:
    """Take every ref to a brief field with no words in it (``Resolver.brief_empty``) off the slides' lines: blocks, list items, claims,
    anything carrying ``refs``. Returns how many were taken off.

    Owner decision 2026-12-06: Brief and Research never cite an empty field (a missing source is a gap), and the deck builder did, on thin
    briefs ('brief:insight' under "To agree.", 'brief:objectives.attitudinal' under a Success line stage b wrote). A line left with no ref
    then meets the rules every uncited line meets: a claim must carry a creative, opinion or proposal basis or validate's bare_claim flags
    it (and the build puts it on meta.needs_you); a line marked sourced fails source_required. A ref a person attaches later (slide_edit)
    is theirs and stays: the Deck page marks it 'Assumed: nothing given states it'. A full brief has no empty field to cite, so its deck is
    unchanged."""
    n = 0

    def walk(node):
        nonlocal n
        if isinstance(node, dict):
            refs = node.get("refs")
            if isinstance(refs, list) and refs:
                kept = [r for r in refs if not R.brief_empty(r)]
                if len(kept) != len(refs):
                    n += len(refs) - len(kept)
                    node["refs"] = kept
            for k, v in node.items():
                if k != "refs":
                    walk(v)
        elif isinstance(node, list):
            for v in node:
                walk(v)
    for sl in S:
        walk(sl)
    return n


def _complete(S, reqs, R, inp, meta, fmt, fit, scoring=None, messages=None, territories=None, profile=None, rules=None, production=False) -> dict:
    """The work every deck kind shares once its slides exist: requirement mapping, the pitch arrangement,
    numbering, the requirement trace, the sources appendix and the scoring map. ``profile`` (a deck type)
    records ``built_from.type``; a spine profile also arranges the slides, records ``meta.profile``,
    ``meta.length`` (its limit, or the buyer's stated one) and ``meta.weights`` (the buyer's, or our default)."""
    meta = dict(meta)
    beat_order = meta.pop("storyline_order", None) or []   # deck-beat-editor: arrangement only, never written into the deck
    persons_lines = meta.pop("persons_lines", None) or []   # deck-gate-edits: the person's proposition and idea line, arrangement only
    ask = meta.pop("present_ask", None) or {}   # the ten-slide cap: the person's {max_slides, add}, arrangement only
    inp.built_from = intake.tier(inp)
    if production:   # the Production project is an input too: Start and Review say "the brief, the research, Production" (UAT 2026-11-23: only run_state did)
        inp.built_from = {**inp.built_from, "production": True}
    if profile:
        inp.built_from = {**inp.built_from, "type": profile["id"]}
    _strip_ids_on_slides(S)
    drop_empty_brief_refs(S, R)   # no line cites a brief field with nothing in it (owner decision 2026-12-06)
    _label_thin(S, inp)
    spine = bool(profile and profile["arrange"] == "spine")
    sketch = _sketch(inp)
    length = _length_for(profile or profiles.default_for_kind(meta.get("kind", "agency")), scoring or [], rules or [], inp, sketch)
    limited = length["source"] != "profile"   # a stated limit or a sketch holds the presented story to its length
    if spine:
        meta = {**meta, "profile": {"id": profile["id"], "label": profile["label"]},
                "length": length, "weights": profiles.weights(profile, scoring)}
    elif limited:
        meta = {**meta, "length": length}
    if sketch:
        meta = {**meta, "sketch": {"label": spec.SKETCH_LABEL, "tier": inp.built_from["tier"], "max_slides": spec.SKETCH_MAX_SLIDES,
                                   "why": "built from a prompt, or a prompt and a little document text, alone: a sketch to check and extend"}}
    hard = (profile or {}).get("strict", {}).get("pitch_length") == "error"   # a type whose length is a hard rule (tender, credentials): its own max is a cap too
    cap = length["max_slides"] if (limited or hard) and fmt == "pitch" else None
    present = present_cap(length, ask, profile) if spec.RESERVE and fmt == "pitch" else None   # owner 2026-12-05: aim at 10, never past 15
    if present is not None:
        cap = present["target"]
    built = {id(x): i for i, x in enumerate(S)}   # the built order: where a reserve slide would sit in the story
    deck = {"meta": {**meta, "built_at": _dt.datetime.now().isoformat(timespec="seconds"),
                     "research_doc_id": inp.research_doc_id, "coverage": inp.coverage, "built_from": inp.built_from},
            "requirements": {r["id"]: r for r in reqs}, "scoring": scoring or [], "messages": messages or [],
            "territories": territories or {}, "slides": {}, "order": []}
    fit = clean_fit(fit)   # a recorded fit.json from before the clean, or a judge's verdict with no title, never stops the build
    if fit:
        deck["fit"] = fit
    if spec.GRAPHICS:   # deck-graphics slices 4-5: each chart block is drawn only from ledger values of one measure and unit, else a hero,
        from . import graphics   # noqa: PLC0415   a stat row or a table (nothing computed, no word added); the record goes in meta.graphics
        deck["meta"]["graphics"] = {"charts": graphics.charts_pass(S, inp, R)}

    if spec.LOOK_V3:   # deck-look: three brief fields the deck never showed, each on its one home slide (said once)
        _surface_brief_fields(S, inp)
    _scrub_planner_notes(S)   # UAT round 4: a planner's '(Once … move to …)' never on a client slide (after every slide's words are in)
    _drop_repeated_items(S)
    _brand_sign_offs(S, meta.get("client", ""))   # UAT 2026-12-10: the brand's name is the sign-off (its logo), never a copy line
    fin = meta.get("finish") if spec.FINISH else None
    if fin is not None:   # finish fixes: the proposition against the alternative the deck rejects; bracketed slots in the deck's own words
        from . import finish   # noqa: PLC0415
        found = finish.contradictions(S)
        if found:
            fin["contradictions"] = found
        if _long_copy_answers(S):
            fin["long_copy"] = True
        filled = finish.fill_brackets(S, inp, meta.get("client", ""))
        if filled:
            fin["brackets"] = [{"slide": t, "slot": b_, "shown": v} for t, b_, v in filled]
        fin["market"] = "metric" if finish.metric_market(None, finish.stated_text(inp)) else "as_given"
        figs = finish.source_figures(inp) if fin["market"] == "metric" else []
        if figs:   # deck-simple-plan: the sources' own imperial figures stay as written (render time; the engine's own still read in metric)
            fin["source_figures"] = figs

    # UAT RT3: a buyer scores a tender against the requirements it states (coverage_table_by_default): the audience it names is a must-have
    # on screen like a mandatory, its only home slide presented ('Reach adults aged 25 to 54' waited in the reserve at the deck's length)
    must = {r["id"] for r in reqs if r.get("kind") == "mandatory" or (coverage_table_by_default(profile) and r.get("kind") == "audience")}
    # Requirement mapping, trace and sources slides go last (they read the slides above).
    for r in reqs:
        homes = r.get("homes") or REQ_OVERRIDE.get(r["id"]) or req_homes(r)
        for sl in S:
            if sl["type"] in homes and r["id"] not in sl["requirements"]:
                sl["requirements"].append(r["id"])
    if spine:   # after mapping, so a slide dropped by the profile has already passed its requirements to the others
        S = _arrange_spine(S, profile, {v["title"] for v in (fit or {}).get("verdicts", []) if v["verdict"] == "supported"},
                           routes_asked(reqs), messages or [], scoring or [], fmt, cap, production,
                           mandatory=must)
    elif fmt == "pitch":   # after mapping, so merged slides carry both slides' requirements
        rec = profiles.recipe(profile, fmt) if profile and profiles.recipes_on() else None   # deck-types: the type's target (flag off: spec.PITCH_TARGET)
        S = _arrange_pitch(S, {v["title"] for v in (fit or {}).get("verdicts", []) if v["verdict"] == "supported"}, routes_asked(reqs), messages or [], cap,
                           production=production, **({"target": rec["length"]["target"], "cap": rec["length"].get("cap")} if rec else {}), fin=fin,
                           asks=[str(i.get("question") or "").strip() for i in meta.get("brief_gaps") or [] if str(i.get("question") or "").strip()]
                           + research_asks(inp, "confirm"), asks_later=research_asks(inp, "not_researched"),
                           date=_decision_of(S), show_work_order=_takes_agency_order(profile))
    S = _beat_order(S, beat_order)   # deck-beat-editor: the person's order, within the beats' slots
    want_table, movable = False, {}
    if present is not None:   # the ten-slide cap: the backup is data, not slides; a slide asked for comes back into the story
        want_table = coverage_table_by_default(profile) or COVERAGE_ID in (ask.get("add") or [])   # the coverage table: a tender's, or asked for
        S, deck["reserve"], present = hold_reserve(S, present, [x for x in ask.get("add") or [] if x != COVERAGE_ID], built,
                                                   mandatory=must, messages=messages or [],
                                                   scoring=scoring or [], asked=ask.get("asked") or [], core=set((profile or {}).get("core") or []),
                                                   lineup=(profile or {}).get("lineup"), alternatives=(profile or {}).get("alternatives"),
                                                   moved_out=ask.get("moved") or [], set_aside=(profile or {}).get("set_aside"), routes=routes_asked(reqs),
                                                   fill_on_screen=(profile or {}).get("fill_on_screen"))
        short = short_of_asked(present, len(S), deck["reserve"], length.get("person_asked"), sketch=sketch)
        if short:
            present = {**present, "short": short}
        deck["meta"]["present"] = present
        pin_audience_line(S, reqs, profile)   # an audience requirement only the reserve answers: the presented slide's line that states it stays on screen
        mand = must   # deck-lineup-ui: the slides a person may move out, by their id
        movable = {k: v for k, v in movable_ids(S).items()
                   if not stays_why(next(x for x in S if id(x) == k), S, set((profile or {}).get("core") or []), mand)}
    # deck-gate-edits: the person's proposition (gate 1) and idea line (gate 3) are their words too, wherever a slide's title says them
    mine = {str(t).strip() for t in persons_lines if str(t).strip()}
    theirs = [x["title"] for x in S if str(x.get("title") or "").strip() in mine and not (x.get("beat") and x.get("person_words"))]
    if beat_order or theirs:   # the person's storyline, recorded: the titles that are their words, which no later step rewords, and the beats' order
        deck["meta"]["storyline"] = {"by": "the person at gate 1", "yours": [x["title"] for x in S if x.get("beat") and x.get("person_words")] + theirs,
                                     "beats": [x["title"] for x in S if x.get("beat")]}
    if fin is not None:   # finish fixes: a script's stage note and talk of 'the inputs' go to the speaker notes, never on a slide
        moved = finish.annotations_to_notes(S)
        if moved:
            fin["annotations"] = moved
    if spec.SHOW_WORK and fmt == "pitch" and meta.get("kind", "agency") == "agency":   # show the work: which order the story took (validate reads it)
        from . import show_work   # noqa: PLC0415
        deck["meta"]["show_work"] = {"mode": show_work.present_mode(profile) if spine else "pitch"}
        moved = show_work.fit_copy(S)   # long copy: the opening lines and the sign-off on the slide, the rest in the notes
        if moved:
            deck["meta"]["show_work"]["copy_to_notes"] = moved
    if spec.LOOK_V3:   # deck-look (fix 2): a sentence is said once on the presented slides
        _say_once(S)
    _calm_caps(S, inp, meta.get("client"))   # deck-carry: a copy point under the headline is never set in capitals
    if fin is not None:   # finish fixes: no two presented slides in a row under one section band
        from . import finish   # noqa: PLC0415
        finish.sections(S[:next((i for i, x in enumerate(S) if x["type"] == "appendix"), len(S))])
    if sketch:   # the cover says so, with a fixed label (like the DRAFT mark: no input words)
        cover = next((x for x in S if x["type"] == "title"), None)
        if cover and spec.FINISH:   # finish fixes: in the cover's notes, never on it (the DRAFT mark stays in the corner)
            cover["notes"] = "\n\n".join([x for x in [cover.get("notes") or ""] if x.strip()] + [spec.SKETCH_LABEL])
        elif cover:
            cover["blocks"] = cover["blocks"] + [{"kind": "small", "text": spec.SKETCH_LABEL, "basis": "meta"}]
    cut_at = next((i for i, x in enumerate(S) if x["type"] == "appendix"), len(S))
    for x in S[:cut_at]:   # RT1 104: a presented questions slide (a credentials deck asks in the room) is not labelled 'Appendix'
        if x["type"] == "questions" and x.get("section") == "Appendix":
            x["section"] = QUESTIONS_SECTION
    for x in S:   # and its questions are said as questions, never with a supply card's form words ('One per line: ...')
        if x["type"] == "questions":
            for b in x.get("blocks") or []:
                for it in b.get("items") or []:
                    if isinstance(it, dict) and isinstance(it.get("text"), str):
                        it["text"] = spoken_question(it["text"])
    for i, sl in enumerate(S, 1):
        sid = f"s{i:02d}"
        sl.pop("beat", None), sl.pop("beat_kept", None), sl.pop("person_words", None)   # the gate-1 beat a slide told: arrangement only, not the deck contract
        deck["slides"][sid] = sl
        deck["order"].append(sid)
    if present is not None and movable:   # deck-lineup-ui: Move out names a presented slide by the id it would have in the reserve
        deck["meta"]["present"]["movable"] = {sid: movable[id(sl)] for sid, sl in deck["slides"].items() if id(sl) in movable}
    if present is not None:   # a scored criterion no presented slide answers (its answer waits for a person): the top line of what needs you
        _criteria_needs(deck)   # (owner decision 3: the deck is not held back for it)
    shown_reqs = reqs
    if reqs and present is not None:   # the reserve rule: the coverage is data (coverage.json, working_notes.md); what no presented slide answers needs a person
        cov = requirement_coverage(deck)
        deck["meta"]["requirement_coverage"] = {"table_id": COVERAGE_ID, "table": want_table, "rows": cov}
        for row in cov:
            if row["status"] in ("unanswered", "held"):
                _needs(deck, "requirement", f"Not answered on a presented slide: {row['text']}"
                       + (f" (the reserve holds “{row['held_in'][0]['title']}”: ask for it to be built in)" if row.get("held_in") else ""),
                       req=row["id"])
        answered = {row["id"] for row in cov if row["status"] == "answered"}
        shown_reqs = [r for r in reqs if r["id"] in answered] if want_table else []   # the table lists only what the presented story answers: never 'NOT MAPPED'
    if shown_reqs:
        chunk = TABLE_DATA_ROWS
        parts = [shown_reqs[i:i + chunk] for i in range(0, len(shown_reqs), chunk)]
        for i in range(len(parts)):
            _add(deck, None)  # reserve numbers first so the trace can cite later slides
        base = len(deck["order"]) - len(parts)
        for i, part in enumerate(parts):
            sl = _trace_slide(deck, part)
            if i:
                sl["title"] += ", continued"
            deck["slides"][deck["order"][base + i]] = sl
    for i, sl in enumerate(_sources_slides(deck, R)):
        if i:
            sl["title"] += ", continued"
        _add(deck, sl)
    _fill_scoring(deck)
    _scrub_planner_notes(list(deck["slides"].values()))   # the appendix slides added above too (a requirement can quote the brief)
    scrub_banned(deck)   # a brief's banned phrase is on no slide, even quoted (run_deck scrubs again after stage e and the red team)
    return deck


#: A sentence that states the round: raising or seeking money, a round or an investment, with an amount in it.
_ROUND = re.compile(r"\b(?:rais(?:e|es|ing)|seek(?:s|ing)?|round|invest(?:ment|ors?)|funding)\b", re.I)
_AMOUNT = re.compile(r"[€$£]\s?\d|\d[\d,.]*\s*(?:k|m|mn|bn|thousand|million|billion)?\s*(?:euros?|dollars?|pounds?|EUR|USD|GBP)\b|\d[\d,.]*\s*(?:m|mn|bn|million|billion)\b", re.I)


def _backing(inp, fid: str) -> list:
    """The refs that make brief field ``fid`` a fact the Clan backs (owner: only facts go up), or []: its research pins (f_ ids in
    inp.facts, none of them low confidence), or, for a field the intake filled, the refs of the person's own words (prompt:<n>,
    answer:<qid>, doc:<key>) when it is not a proposal."""
    f = (inp.brief or {}).get(fid) or {}
    facts = getattr(inp, "facts", None) or {}
    pins = [r for r in f.get("fact_refs") or [] if r in facts and str(facts[r].get("confidence")) != "low"]
    if pins and len(pins) == len(f.get("fact_refs") or []):
        return pins
    if f.get("from_intake") and f.get("kind") != "proposal":
        return [r for r in f.get("refs") or [] if re.match(r"(?:prompt|answer|doc):", str(r))]
    return []


def _round_stated(inp) -> tuple | None:
    """``(text, refs)``: the inputs' own statement of the round and its amount, or None (the ask slide then asks for it). The structured
    field first (the brief's ``budget_scope``, a Brief Maker .clan's ``budget_and_scope`` via inputs.CLAN_FIELDS: owner, 'use clan fields'),
    only when it is settled, holds an amount and is a fact the Clan backs (_backing); then the prompt's first sentence that names a raise
    or round with an amount (the person's own words, cited). Its figures still pass validate's numbers checks like any other.
    UAT 2026-12-10: 'raising a seed round of 1500000 euro' was in the prompt and the ask slide was an empty card."""
    budget = str(_brief_text(inp, "budget_scope", "") or "").strip()
    back = _backing(inp, "budget_scope")
    if budget and back and _AMOUNT.search(budget) and not _UNSETTLED.match(budget):
        return budget, ["brief:budget_scope"] + back
    for n, sent in enumerate(prompt_sentences(getattr(inp, "prompt_text", "") or ""), 1):
        if _ROUND.search(sent) and _AMOUNT.search(sent):
            return sent.strip(), [f"prompt:{n}"]
    return None


#: An investor core slide the inputs say nothing about, as a 'for you to fill' slide: its title, one card per thing to supply
#: ((what, what to confirm)) and the question on what needs you. Only the founders' own facts; the engine writes none of them.
INVESTOR_FILL = {
    "founders": {"title": "For you to fill: the founding team",
                 "parts": [("each founder's name and role", "who the founders are"),
                           ("the experience each founder brings to this problem", "what each has done before"),
                           ("anyone else on the team or joining with this round", "who else investors back")],
                 "ask": "supply who the founders are, their roles and the experience each brings"},
}


#: An agency core slide the inputs say nothing about, as a 'for you to fill' slide when its type presents it that way (a profile's
#: fill_on_screen: a credentials deck's team and past work): the title, one card per thing to supply ((what, what to confirm)) and the
#: question on what needs you. Only the agency's own facts; the engine writes none of them.
AGENCY_FILL = {
    "team": {"title": "For you to fill: the team you would work with",
             "parts": [("each person's name and role on this account", "who does the day-to-day work"),
                       ("the experience each brings to a brief like this", "what each has done before"),
                       ("who will be in the room at the meeting", "who presents")],
             "ask": "supply the people who would do the work: names, roles and the experience each brings"},
    "credentials": {"title": "For you to fill: who we are and work like this we have done",
                    "parts": [("a line on who the agency is", "how the agency describes itself"),
                              ("a comparable piece of work, with its results", "which campaign and what it achieved"),
                              ("a second comparable piece of work, with its results", "which campaign and what it achieved")],
                    "ask": "supply a line on who the agency is and two pieces of comparable work with their results"},
}


def agency_about(S: list, inp, profile: dict | None) -> bool:
    """UAT 2026-12-10 (a credentials deck never said who the agency is): when the person's own documents have a 'Who we are' / 'About us'
    section (intake.doc_supply 'about'), a credentials deck's past-work slide opens with those lines, whole and cited to the document; its
    'for you to fill' card on who the agency is goes. Nothing is written when there is no such section."""
    if not profile or "credentials" not in (profile.get("fill_on_screen") or []):
        return False
    got = intake.doc_supply(inp).get("about")
    sl = next((x for x in S if x["type"] == "credentials"), None)
    if not got or sl is None:
        return False
    lines = [{"text": t, "refs": [got["ref"]], "basis": "sourced"} for t in got["items"][:3]]
    sl["blocks"] = [{"kind": "bullets", "items": lines}] + list(sl.get("blocks") or [])
    sl["claims"] = list(sl.get("claims") or []) + [{"text": i["text"], "refs": i["refs"], "basis": "sourced"} for i in lines]
    sl["about"] = {"basis": "document", "refs": [got["ref"]]}
    return True


def fill_on_screen(S: list, profile: dict | None) -> list:
    """A core slide whose type the profile presents as 'for you to fill' (fill_on_screen) and that still holds only labelled placeholders
    becomes the designed 'for you to fill' slide (AGENCY_FILL): one card per thing to supply, the question on what needs you (supply_ask).
    A slide that opens with the agency's own 'who we are' lines (agency_about) keeps them and asks only for the work. Returns the types."""
    done = []
    for sl in S:
        fill = AGENCY_FILL.get(sl["type"])
        if not fill or sl["type"] not in ((profile or {}).get("fill_on_screen") or []) or sl.get("status") != "needs_human":
            continue
        own = [sl["blocks"][0]] if sl.get("about") else []   # agency_about's lines, first
        if not own and not _unfilled(sl):
            continue
        parts = fill["parts"][1:] if own else fill["parts"]
        sl["title"] = fill["title"] if not sl.get("about") else "Who we are, and work like this we have done"
        sl["label"] = sl["title"][:80]
        sl["blocks"] = own + [{"kind": "bullets", "items": [{"text": _fill_card(p_, c_), "human": True} for p_, c_ in parts]}]
        sl["supply_ask"] = fill["ask"] if not sl.get("about") else "supply two pieces of comparable work with their results"
        sl["notes"] = "For you to fill: nothing in the inputs gives this slide, and this deck type always shows it. Supply: " + "; ".join(p_ for p_, _ in parts) + "."
        done.append(sl["type"])
    return done


def build_investor(inp, st: dict, *, client: str, project: str, agency: str = "[Agency]", fmt: str = "pitch", fit: dict | None = None,
                   profile: dict | None = None, present: dict | None = None) -> dict:
    """An investor (seed) deck from stage i: the cover, the sections in the order the story gives them,
    then a review-only appendix of brief/document conflicts and open questions. The brief's mandatories
    are its requirements, each answered by the slide types spec.INVESTOR_HOME names."""
    _intake_apply(inp, st)
    st = _normalize(st)
    i = st.get("i") or {}
    R = Resolver(inp, [])
    reqs = []
    for n, m in enumerate((inp.brief.get("mandatories") or {}).get("value") or [], 1):
        if re.match(r"\s*(avoid|never|do not|don't|if any|if the)\b", str(m), re.I):   # a rule for the whole deck, not a slide
            reqs.append({"id": f"m{n}", "kind": "rule", "text": str(m), "ref": "brief:mandatories"})
            continue
        homes = next((h for pat, h in spec.INVESTOR_HOME if re.search(pat, str(m), re.I)), ())
        reqs.append({"id": f"m{n}", "kind": "mandatory", "text": str(m), "ref": "brief:mandatories", "homes": list(homes)})
    R = Resolver(inp, reqs)
    cv = i.get("cover") or {}
    S = [_slide("title", cv.get("title") or client,
                [{"kind": "text", "text": cv.get("subtitle", ""), "refs": cv.get("refs", [])},
                 {"kind": "small", "text": cv.get("line", ""), "refs": cv.get("refs", [])}], status="drafted")]
    for sec in i.get("sections") or []:
        t = sec.get("type")
        if t not in spec.SLIDE_TYPES or t not in spec.INVESTOR_TYPES:
            continue
        blocks, claims = [], []
        if sec.get("statement"):
            blocks.append({"kind": "statement", "text": sec["statement"], "basis": "creative" if t == "close" else "opinion"})
        if sec.get("stats"):
            items = [{"value": str(x.get("value", "")), "label": x.get("label", ""), "refs": x.get("refs", [])} for x in sec["stats"][:3]]
            blocks.append({"kind": "stats", "items": items})
            claims += [{"text": f"{x['value']} {x['label']}", "refs": x["refs"], "basis": "sourced" if x["refs"] else "opinion"} for x in items]
        if sec.get("steps"):
            blocks.append({"kind": "steps", "items": [list(x)[:2] for x in sec["steps"] if len(x) >= 2]})
        if sec.get("points"):
            pts = [{"text": x["text"], "refs": x.get("refs", []), "basis": x.get("basis") or ("sourced" if x.get("refs") else "opinion")} for x in sec["points"]]
            blocks.append({"kind": "bullets", "items": pts})
            claims += pts
        if (sec.get("table") or {}).get("rows"):
            blocks.append({"kind": "table", "rows": sec["table"]["rows"], "refs": sec["table"].get("refs", [])})
        for q in sec.get("quotes") or []:
            blocks.append({"kind": "quote", "text": q["text"], **({"refs": q["refs"]} if q.get("refs") else {"basis": "creative"})})
            if q.get("who"):
                blocks.append({"kind": "small", "text": "— " + q["who"], "refs": q.get("refs", [])})
        sl = _slide(t, sec.get("title") or spec.SLIDE_TYPES[t]["section"], blocks, claims=claims,
                    status="from_source" if claims and all(c["refs"] for c in claims) else "drafted")
        if t in GAP_TYPES and not slide_refs(sl):   # only a placeholder: nothing in the inputs states it, so it is a gap, never presented
            sl.update(status="needs_human", label=("Gap to fill: " + sl["section"])[:80],
                      notes="Gap to fill: the inputs state nothing for this slide, so it sits behind the Appendix until the founders answer its question.")
        S.append(sl)
    have = {x["type"] for x in S}
    for t in [t for t in ((profile or {}).get("core") or [] if spec.RESERVE else []) if t not in have and t in spec.INVESTOR_TYPES and t in spec.SLIDE_TYPES]:
        # type-flows: a core slide the inputs say nothing about is still presented, marked for the founders to fill, never left out
        what = spec.SLIDE_TYPES[t]["section"]
        spine = list((profile or {}).get("spine") or [])   # at its place in the type's recipe
        at = next((n for n, x in enumerate(S) if x["type"] in spine and spine.index(x["type"]) > spine.index(t)), len(S)) if t in spine else len(S)
        stated = _round_stated(inp) if t == "ask" else None
        if stated:   # UAT 2026-12-10: the prompt gave the amount and the ask slide was an empty card; it says the round, and the use of funds is to fill
            text, refs = stated
            S.insert(at, _slide(t, "The ask", [{"kind": "bullets", "items": [
                {"text": text, "refs": list(refs), "basis": "sourced"},
                {"text": _placeholder("use of funds", "what the round pays for, in the founders' words", "the use of funds and the milestones it buys"), "human": True}]}],
                claims=[{"text": text, "refs": list(refs), "basis": "sourced"}], status="drafted", label="The ask",
                notes="The round is as the inputs state it; the use of funds is for the founders to fill."))
            continue
        fill = INVESTOR_FILL.get(t)
        if fill:   # UAT 2026-12-10: a clear 'for you to fill' slide, one card per thing the founders supply, the question in what needs you
            sl = _slide(t, fill["title"], [{"kind": "bullets", "items": [{"text": _fill_card(p_, c_), "human": True} for p_, c_ in fill["parts"]]}],
                        status="needs_human", label=("To fill: " + what)[:80],
                        notes="For you to fill: the inputs say nothing for this slide, and an investor deck always has it. Supply: "
                              + "; ".join(p_ for p_, _ in fill["parts"]) + ".")
            sl["supply_ask"] = fill["ask"]
            S.insert(at, sl)
            continue
        S.insert(at, _slide(t, f"{what}: to be filled in by the founders", [{"kind": "bullets", "items": [{"text": _placeholder(what.lower(), f"the {what.lower()} slide, in the founders' words",
                                                                                       f"what the founders want investors to know about {what.lower()}"), "human": True}]}],
                        status="needs_human", label=("To fill: " + what)[:80], notes="To fill: the inputs say nothing for this slide, and an investor deck always has it."))
    have = {x["type"] for x in S}
    for t in [t for t in ((profile or {}).get("lineup") or [] if spec.RESERVE else []) if t not in have and t != "title" and t in spec.INVESTOR_TYPES and t in spec.SLIDE_TYPES]:
        # UAT RT3 34: the storyline sign-off listed the line-up (market, business model, competition) and the person approved it; stage i
        # wrote nothing for three of them and they vanished. Each is kept as a slide to fill: it waits in Held back (hold_reserve), named on
        # what needs you, in the length line and in its notes, never left out without a word
        what = spec.SLIDE_TYPES[t]["section"]
        spine = list((profile or {}).get("spine") or [])
        at = next((n for n, x in enumerate(S) if x["type"] in spine and spine.index(x["type"]) > spine.index(t)), len(S)) if t in spine else len(S)
        S.insert(at, _slide(t, f"{what}: to be filled in by the founders", [{"kind": "bullets", "items": [{"text": _placeholder(what.lower(), f"the {what.lower()} slide, in the founders' words",
                                                                                                            f"what the founders want investors to know about {what.lower()}"), "human": True}]}],
                            status="needs_human", label=("To fill: " + what)[:80],
                            notes=f"Held back: the storyline you approved has a {what.lower()} slide, and nothing in the inputs states it, so it waits in "
                                  "Held back until the founders supply it. Then ask for it to be built in."))
        S[at]["supply_ask"] = f"in the storyline you approved, but nothing in the inputs states it; supply what investors should know about the {what.lower()}"

    if i.get("conflicts"):
        rows = [["Where", "The brief says", "The documents say", "The deck uses"]] + [[c.get("topic", ""), c.get("brief", ""), c.get("documents", ""), c.get("used", "")] for c in i["conflicts"]]
        S.append(_slide("conflicts", "Where the brief and the company's documents disagree",
                        [{"kind": "table", "rows": rows, "small": True, "basis": "meta", "internal": True}], status="needs_human",
                        notes="Re-run the brief tool with the company's documents as material to bring the brief in line."))
    _fill_human_only(S, inp)   # a gap the person has since answered (answer:<qid>) is sourced and presented again
    gaps = [c["text"] for c in intake.gap_questions([x["type"] for x in S if _is_gap(x)])]
    qs = list(dict.fromkeys([q for q in i.get("open_questions") or [] if q] + [q["question"] for q in inp.open_questions if q.get("question") and not answered_question(q["question"])] + gaps))
    if qs:
        S.append(_slide("questions", "Questions only the founders can answer", [{"kind": "bullets", "items": [{"text": spoken_question(q), "basis": "meta"} for q in qs[:LIST_ITEMS]]}], status="from_source",
                        notes=_more_questions(qs)))
    meta = {"client": client, "project": project, "agency": agency, "kind": "investor", "format": fmt,
            "stages": {k: (v or {}).get("produced_by") for k, v in st.items()}, **({"present_ask": present} if present else {})}
    return _complete(S, reqs, R, inp, meta, fmt, fit, profile=profile)


def criteria_coverage(deck) -> list:
    """Per scored criterion: its weight, the slides answering it, and concepts no slide answers.

    A criterion's parts (or its own text) are read for the concepts in spec.CRITERIA_HOME; each
    concept is answered by any slide of a home type (that also says ``mention``, when set)."""
    out = []
    for c in deck.get("scoring") or []:
        texts = [p["text"] for p in c.get("parts") or []] or [c["criterion"]]
        sids, missing = [], []
        for t in texts:
            for pat, homes, mention, only in spec.CRITERIA_HOME:
                m = re.search(rf"\w*(?:{pat})\w*", t, re.I)
                if not m:
                    continue
                hit = [sid for sid in deck["order"] if deck["slides"][sid]["type"] in homes
                       and (not mention or mention in str(deck["slides"][sid]["blocks"]).lower())]
                if hit:
                    sids += [x for x in hit if x not in sids]
                elif m.group(0).lower() not in missing:
                    missing.append(m.group(0).lower())
                if only:
                    break
        own = [sid for sid in deck["order"] if deck["slides"][sid].get("criterion") == c["criterion"]]   # a written answer to this criterion answers all of it
        if own:
            sids, missing = sids + [x for x in own if x not in sids], []
        out.append({"criterion": c["criterion"], "weight": c["weight"], "slides": sorted(sids), "missing": missing})
    return out


def _fill_scoring(deck):
    """Fill the scoring slide's table: each criterion, its weight and the slides that answer it."""
    sid = next((x for x in deck["order"] if deck["slides"][x]["type"] == "scoring"), None)
    if not sid:
        return
    num = {x: i for i, x in enumerate(deck["order"], 1)}
    from . import validate   # late: validate imports this module
    share = {r["criterion"]: r for r in validate.weight_share_rows(deck)}
    rows = [["What you score", "Weight", "Share of our words", "Where we answer it"]]
    for c in criteria_coverage(deck):
        where = ", ".join(str(num[x]) for x in c["slides"])
        if c["missing"]:
            where = (where + "; " if where else "") + "not yet answered: " + ", ".join(c["missing"])
        sh = share.get(c["criterion"])
        rows.append([c["criterion"], c["weight"], f"{sh['words_share'] * 100:.0f}%" if sh else "", where])
    deck["slides"][sid]["blocks"][0].update(rows=rows, basis="meta")   # a deck map, like the trace


def routes_asked(reqs: list) -> int:
    """How many creative routes the client's requirements ask to see (2 directions, three concepts...);
    1 when none is stated, the one-recommended-idea default."""
    words = {"two": 2, "three": 3, "four": 4, "2": 2, "3": 3, "4": 4}
    for r in reqs:
        m = re.search(r"\b(two|three|four|[234])\s+(?:creative\s+|strategic\s+)?(?:directions|routes|territories|concepts|platforms|ideas)\b", r.get("text", ""), re.I)
        if m:
            return words[m.group(1).lower()]
    return 1


def _carried(slide: dict, messages: list) -> set:
    """The mandated messages (requirement ids) whose line appears in a slide's blocks."""
    text = spec.norm_text(" ".join(str(v) for b in slide["blocks"] for k, v in b.items() if k in ("text", "answer", "from", "to"))
                          + " " + " ".join(" ".join(map(str, b.get("lines") or [])) for b in slide["blocks"]))
    return {m["req"] for m in messages if any(p in text for p in spec.message_parts(m.get("line", "")))}


def _carried_all(slide: dict, messages: list) -> set:
    """Like _carried, but over every string a slide's blocks hold (bullet items, rows and tables too: where the validator reads a message line)."""
    def strings(v):
        if isinstance(v, str):
            yield v
        elif isinstance(v, dict):
            for w in v.values():
                yield from strings(w)
        elif isinstance(v, (list, tuple)):
            for w in v:
                yield from strings(w)
    text = spec.norm_text(" ".join(strings(slide.get("blocks") or [])))
    return {m["req"] for m in messages if any(p and p in text for p in spec.message_parts(m.get("line", "")))}


_FILM_TITLE = re.compile(r"(?<!\w)(?:film|films|tv|television|cinema|broadcast|bvod|video|videos|youtube|tiktok|reel|reels|\d+[- ]?(?:second|sec|s)\b)", re.I)


def is_film_channel(name) -> bool:
    """True when an execution's channel names moving pictures (a film, TV, video, a 15-second spot). A storyboard's frames are stills: never film."""
    t = str(name or "")
    return bool(_FILM_TITLE.search(t)) and "storyboard" not in t.lower()


def drop_film(d: dict) -> dict:
    """``d`` (stage d) without film: a deck made from a Production project shows pictures only (owner, 2026-11-23: "We don't add movies in the
    deck. Just visuals."), so no execution and no channel role names a film. Copy of the top level, the lists filtered; ``d`` is not changed."""
    out = dict(d)
    if isinstance(d.get("executions"), list):
        out["executions"] = [x for x in d["executions"] if not (isinstance(x, dict) and is_film_channel(x.get("channel")))]
    if isinstance(d.get("channel_roles"), list):
        out["channel_roles"] = [r for r in d["channel_roles"] if not (isinstance(r, dict) and is_film_channel(r.get("channel")))]
    return out


def dedupe_executions(d: dict) -> dict:
    """``d`` (stage d) for a deck made from a Production project, without the executions that would show the same finals again: one out-of-home
    execution (every OOH size Production made is drawn on it) and one storyboard (all its frames). A second one, and a repeated channel role,
    goes. Copy of the top level; ``d`` is not changed."""
    out, seen = dict(d), set()
    if isinstance(d.get("executions"), list):
        keep = []
        for x in d["executions"]:
            kind = _production_kind({"title": str(x.get("channel") or "")}) if isinstance(x, dict) else None
            if kind in ("ooh", "storyboard"):
                if kind in seen:
                    continue
                seen.add(kind)
            keep.append(x)
        out["executions"] = keep
    if isinstance(d.get("channel_roles"), list):
        rows, got = [], set()
        for r in d["channel_roles"]:
            key = str(r.get("channel") or "").strip().lower() if isinstance(r, dict) else None
            if key is not None and key in got:
                continue
            got.add(key)
            rows.append(r)
        out["channel_roles"] = rows
    return out


def _production_kind(x: dict) -> str | None:
    """What Production's finals would fill an execution slide with: ``storyboard``, a group of finals (``keyvisual``, ``sizes``, ``product``) or a
    channel (``ooh``, ``social``, ``print``, ``display``); None when none of its pictures can."""
    from . import images   # noqa: PLC0415  (late: images imports assemble's helpers)
    title = str(x.get("title") or "")
    ch = images.execution_channel(title)
    if ch == "film":
        return "storyboard" if "storyboard" in title.lower() else None
    return images.execution_group(title) or (ch if ch in ("ooh", "social", "print", "display") else None)


def _shown_executions(S: list, messages: list | None, production: bool = False) -> list:
    """The executions a pitch presents: at most spec.PITCH_EXECUTIONS of the core (not optional) ones,
    greedily those that carry the most mandated messages not yet carried, kept in story order. A deck spun off from a Production project
    (``production``) presents first the executions its finals can fill (up to spec.PITCH_PRODUCTION_EXECUTIONS), then the greedy rest."""
    execs = [x for x in S if x["type"] == "execution"]
    core = [x for x in execs if not re.search(spec.OPTIONAL, str(x["blocks"][0].get("text", "")))]
    if production:
        fill, seen = [], set()
        for x in core:   # one execution of each kind: a second 'Out of home' shows the same finals again
            kind = _production_kind(x)
            if kind and kind not in seen and len(fill) < spec.PITCH_PRODUCTION_EXECUTIONS:
                seen.add(kind)
                fill.append(x)
        if fill:
            return fill
    shown, covered = [], set()   # greedily the executions that carry the most mandated messages not yet carried
    for _ in range(min(spec.PITCH_EXECUTIONS, len(core))):
        pool = [i for i in range(len(core)) if all(core[i] is not y for y in shown)]   # by identity: equal slides are still two
        seen = {_channel(y) for y in shown}   # deck-carry: distinct work across channels first, then the messages it carries
        best = core[max(pool, key=lambda i: (_channel(core[i]) not in seen, len(_carried(core[i], messages or []) - covered), -i))]
        shown.append(best)
        covered |= _carried(best, messages or [])
    shown.sort(key=lambda x: next(i for i, y in enumerate(core) if y is x))
    return shown


def _work_first(S: list, shown: list) -> list:
    """Show the work: the executions a pitch presents, the hero first (the first shown), then the others whose copy fits a slide before
    any long one (over COPY_LONG words: a long script or a question-and-answer notice ran off its slide in the re-rendered decks); another
    core execution with short copy may take a long one's place. At most spec.PITCH_EXECUTIONS."""
    if not shown:
        return []
    core = [x for x in S if x["type"] == "execution" and not re.search(spec.OPTIONAL, str((x["blocks"] or [{}])[0].get("text", "")))]
    rest = list(shown[1:]) + [x for x in core if all(x is not y for y in shown)]
    rest.sort(key=lambda x: _copy_words(x) > COPY_LONG)   # stable: the greedy order among the short ones, then the long ones
    return [shown[0]] + rest[:spec.PITCH_EXECUTIONS - 1]


def _shown_charts(S: list, supported: set | None) -> list:
    """The charts a pitch presents: the first, plus any the fit judge found supported, up to spec.PITCH_CHARTS."""
    charts = [x for x in S if x["type"] == "chart"]
    shown_charts = ([charts[0]] if charts else []) + [x for x in charts[1:] if x["title"] in (supported or set())]
    return shown_charts[:spec.PITCH_CHARTS]


#: _arrange_pitch's target when no recipe gives one: spec.PITCH_TARGET, read at call time (a test may set it).
_SPEC_TARGET = object()


def _decision_of(S: list) -> str | None:
    """The decision date the clean ask shows (finish.close_blocks wrote it as 'A decision by <date>.'), or None."""
    ask = next((x for x in S if x["type"] == "next_step"), None)
    for b in (ask or {}).get("blocks") or []:
        for i in b.get("items") or []:
            m = re.match(r"A decision by (.+)\.$", str(i.get("text") if isinstance(i, dict) else i))
            if m:
                return m.group(1)
    return None


def _arrange_pitch(S: list, supported: set | None = None, routes: int = 1, messages: list | None = None, limit: int | None = None,
                   target=_SPEC_TARGET, production: bool = False, cap=_SPEC_TARGET, fin: dict | None = None, asks: list | None = None,
                   date: str | None = None, show_work_order: bool = True, asks_later: list | None = None) -> list:
    """The agency pitch: the presented story (merges applied, team before the ask), an Appendix
    divider, then the backup in story order. Numbering, the trace and footnotes follow this order.
    One recommended idea by default; as many routes as the brief asks for when it asks (routes);
    the presented executions are the ones that carry the most mandated messages (messages). ``limit``
    (a stated limit or a sketch's) moves the least needed slides behind the divider until the story fits (_trim). ``target`` (deck-types:
    the type's recipe, profiles.recipe; None for no target) replaces spec.PITCH_TARGET for the soft target's cheap moves.
    ``show_work_order`` False (a type whose recipe takes no agency order, show_work.present_mode: an investor deck) keeps the type's own
    story: the agency order presents only the insight, proposition, idea and work, which such a deck does not have."""
    by_type = lambda t: next((x for x in S if x["type"] == t), None)
    early = []
    if fin is not None:   # finish fixes: a slide that is all 'To supply' (team, case studies, the investment split, unnamed alternatives) never
        from . import finish   # noqa: PLC0415   takes a presented place: it waits in the appendix's To supply part, before any merge
        early = [x for x in S if finish.placeholder_only(x) and x["type"] in ("team", "credentials", "investment", "competition", "risks")]
        S = [x for x in S if all(x is not y for y in early)]
    for keep, into, title in spec.PITCH_MERGES + (spec.PITCH_MERGES_V3 if spec.LOOK_V3 else ()):
        if production and into == "execution":   # an execution that Production's pictures fill keeps its own slide: a merged one drew none of them
            continue
        if spec.SHOW_WORK and into in ("execution", "next_step"):
            continue   # show the work: the hero execution and the ask keep their own slides (the channel table and the money are backup)
        k = by_type(keep)
        m = (_shown_executions(S, messages)[:1] or [None])[0] if into == "execution" else by_type(into)   # the first PRESENTED execution
        if k and m and keep == "measurement" and into == "guardrails" and _measure_lines(k) + _measure_lines(m) > MEASURE_GUARD_MAX:
            continue   # UAT round 4 F30 (owner: split, never shrink or move to notes): a full table and a long list are two slides
        if fin is not None and into == "execution" and m is not None and _copy_words(m) > COPY_LONG:
            continue   # finish fixes: a long script keeps a slide of its own (merged under the channel table it ran off the slide)
        if k and m:
            _merge(k, m, title)
            S = [x for x in S if x is not m]
    shown = _shown_executions(S, messages, production)
    shown_charts = _shown_charts(S, supported)
    target = spec.PITCH_TARGET if target is _SPEC_TARGET else target
    if spec.SHOW_WORK and show_work_order and not _person_storyline(S):   # show the work: the agency order, the idea and at least two executions in the first ten
        from . import show_work   # noqa: PLC0415   (deck/show_work.py); a storyline the person set at gate 1 keeps its own beats instead
        story, backup = show_work.agency_story(S, _work_first(S, shown), limit or target or spec.PITCH_TARGET, routes)
        backup = [x for x in backup if x["type"] != "appendix"]
        return _close_pitch(story, backup, early, fin, asks, date, asks_later)
    keep = {id(x) for x in shown_charts + shown}   # by identity: two slides can hold equal content
    keep |= {id(x) for x in S if x.get("beat") and x.get("beat_kept")}   # deck-beat-editor: a beat in the person's storyline is presented
    keep |= {id(x) for x in S if x.get("role") == "brief_gaps"}   # brief gaps: presented, never moved behind the divider or trimmed
    if routes > 1:   # the client asked to see that many routes: present them, in the ranking's order
        keep |= {id(x) for x in [x for x in S if x["type"] == "territory"][:routes]}
    back = lambda x: ((x["type"] in spec.PITCH_APPENDIX_TYPES and id(x) not in keep) or (x["type"] in ("chart", "execution") and id(x) not in keep) or _is_gap(x))
    story, backup = [x for x in S if not back(x)], [x for x in S if back(x)]
    team, inv = by_type("team"), by_type("investment")
    if team in story and inv in story and story.index(team) > story.index(inv):
        story.remove(team)
        story.insert(story.index(inv), team)
    if fin is not None:   # finish fixes: two spine slides that say the same thing are one (the other waits in the backup)
        for kept, gone in finish.repeats(story):
            story.remove(gone)
            backup.append(gone)
            finish.merge_repeat(kept, gone)
            fin.setdefault("repeats", []).append({"kept": kept["type"], "moved": gone["type"]})
    story, backup = _trim(S, story, backup, limit, order=spec.TRIM_ORDER_FINISH if fin is not None else None)
    supply = list(early)
    if spec.LOOK_V3 and not limit and target is not None:   # deck-look step 5: a soft target by cheap moves only (a stated limit keeps _trim, above)
        story, backup, more = _to_target(S, story, backup, target, keep)
        supply += more
    if fin is not None:   # finish fixes: the places the placeholders left go to the next-best content (the audience, the alternatives, the work)
        story, backup = _fill_story(S, story, backup, limit or target, keep)
    cap = spec.PITCH_CAP if cap is _SPEC_TARGET else cap
    if spec.LOOK_V3 and not limit and cap is not None and len(story) > cap:   # UAT round 4 F29: the type's cap holds (folds first, then moves)
        story, backup = _to_cap(S, story, backup, cap, keep)
    return _close_pitch(story, backup, supply, fin, asks, date, asks_later)


def _takes_agency_order(profile: dict | None) -> bool:
    """Whether a pitch arranged by the assembler's own order takes the agency 'show the work' order: a type with no recipe does (the
    agency pitch, as before types existed); a type whose recipe has no idea and work (show_work.present_mode None: an investor deck) keeps
    its own story."""
    if not profile:
        return True
    from . import show_work   # noqa: PLC0415
    return show_work.present_mode(profile) is not None


def _person_storyline(S: list) -> bool:
    """True when the person set the storyline at gate 1 (deck-beat-editor): their beats then hold the presented order and the agency order
    of show the work (deck/show_work.py) stands aside, so the beat editor's choices are never moved behind the divider."""
    return any(x.get("beat_kept") or x.get("type") == "person_beat" for x in S)


#: How many of the client's asks the closing slide itself carries under the ten-slide target (the rest wait with the client-asks list).
CLOSE_ASKS = 2
_GENERIC_ASK = re.compile(r"(?i)^\s*answer the\b.*\bopen\b")


def finish_fallback() -> str:
    """The close's generic next step (finish.close_blocks, when nothing is open and no date is given): a real ask folded in replaces it."""
    return "Agree the next working session and its date."


def research_asks(inp, kind: str) -> list:
    """deck-carry fix 1: the open questions a carried Research document left (inputs.apply_research_notes), of one ``ask`` kind: ``confirm``
    (what the research asks the client to confirm: they lead the close's asks with the brief's own) or ``not_researched`` (after the decision)."""
    return list(dict.fromkeys(str(q["question"]).strip() for q in getattr(inp, "open_questions", None) or []
                              if isinstance(q, dict) and q.get("from") == "research" and q.get("ask") == kind and str(q.get("question") or "").strip()))


def fold_asks(story: list, qs: list, date: str | None) -> bool:
    """The close (next_step) carries the client's first CLOSE_ASKS asks as its rows, in place of the generic 'Answer the questions the brief
    leaves open' line; a stated decision date stays as its own row. Its note no longer cites an appendix list (under the ten-slide target
    there is none): with no date in the inputs it gives the presenter the question to ask. Returns True when it changed the close."""
    ask = next((x for x in story if x["type"] == "next_step"), None)
    if ask is None or not qs:
        return False
    from .finish import DECISION_ASK   # noqa: PLC0415
    bl = next((b for b in ask["blocks"] if b.get("kind") == "bullets"), None)
    if bl is None:
        bl = {"kind": "bullets", "items": []}
        ask["blocks"] = ask["blocks"] + [bl]
    rows = [i for i in bl.get("items") or [] if not (isinstance(i, dict) and (_GENERIC_ASK.match(str(i.get("text") or ""))
                                                                              or str(i.get("text") or "") == finish_fallback()))]   # a real ask replaces the generic next step
    key = lambda t: re.sub(r"\W+", " ", str(t).lower()).strip()   # noqa: E731
    from .validate import _texts   # noqa: PLC0415
    have = {key(t) for x in story for t, _ in _texts(x)}   # an ask a presented slide already says (the brief's open questions) is not said twice
    room = spec.lean_budget("next_step")["body"]   # the lean budget is a hard rule on presented slides (owner decision 10): asks fit within it
    used = sum(len(str(t).split()) for t, _ in _texts({**ask, "blocks": [b for b in ask["blocks"] if b is not bl] + [{**bl, "items": rows}]})[1:])
    top = []
    for q in qs:
        n = len(str(q).split())
        if len(top) < CLOSE_ASKS and not any(key(q) in h for h in have) and used + n <= room:
            top.append(q)
            used += n
    if not top:
        return False
    bl["items"] = [{"text": q, "basis": "meta"} for q in top] + rows
    if not date:
        note = ("No decision date in the inputs: it is asked on this slide." if DECISION_ASK in top else
                f"No decision date in the inputs: ask it in the room (“{DECISION_ASK}”), never shown as a blank.")
    else:
        note = ""
    rest = [q for q in qs if q not in top and not any(key(q) in h for h in have)]
    more = ("Also to ask:\n" + "\n".join(f"- {q}" for q in rest)) if rest else ""   # deck-carry fix 1: what did not fit is said to the presenter
    ask["notes"] = "\n\n".join(x for x in [re.sub(r"No decision date in the inputs: it is asked for in the appendix list, never shown as a blank\.\s*", "",
                                                     str(ask.get("notes") or "")).strip(), note, more] if x)
    return True


def _close_pitch(story: list, backup: list, supply: list, fin: dict | None, asks: list | None, date: str | None, later: list | None = None) -> list:
    """The end of a pitch's arrangement: the client's asks as one appendix list, the 'To supply' part, and the Appendix divider before
    the backup. ``supply``: the placeholder slides that wait for a person."""
    supply = list(supply)
    asks_slide = None
    if fin is not None:
        from . import finish   # noqa: PLC0415
    if fin is not None and spec.FINISH:   # the ask is clean: what only the client can give is one tidy appendix list, never a line on the close
        qs = finish.client_asks(asks or [], supply, date, later)
        if qs:
            shown, rest = qs[:spec.CLIENT_ASKS_MAX], qs[spec.CLIENT_ASKS_MAX:]
            asks_slide = _slide("questions", spec.CLIENT_ASKS_TITLE, [{"kind": "bullets", "items": [{"text": q, "basis": "meta"} for q in shown]}],
                                status="from_source", notes="What only the client can give: the brief's open questions, what the To supply slides wait "
                                                            "for from the client, and the decision date when the inputs give none."
                                                            + ("\nAlso:\n" + "\n".join(f"- {q}" for q in rest) if rest else ""))
            asks_slide["role"] = "client_asks"
            fin["client_asks"] = len(qs)
            if spec.RESERVE:   # the ten-slide target holds the list as data: the close itself asks the first two, so it is never near-empty
                fold_asks(story, qs, date)
    if not backup and not supply and asks_slide is None:
        return story
    divider = _slide("appendix", "Appendix", [{"kind": "text", "text": "Backup for questions: everything this presentation rests on."}], status="from_source")
    if asks_slide is not None:
        backup = backup + [asks_slide]
        if supply:
            fin["supply"] = [x["type"] for x in supply]
            supply = [_slide("appendix", spec.TO_SUPPLY_TITLE, [{"kind": "text", "text": spec.TO_SUPPLY_TEXT}], status="from_source")] + supply
    elif supply and fin is not None:   # finish fixes: one short presented line keeps the gaps in view (never an agency note)
        ask = next((x for x in reversed(story) if x["type"] in ("next_step", "ask", "close", "investment")), None) or story[-1]
        bl = next((b for b in ask["blocks"] if b["kind"] == "bullets"), None)
        line = finish.supply_line(supply)   # the ask keeps its own labelled placeholders (the decision date): validate's placeholder rule
        if bl is not None:
            bl["items"] = list(bl["items"]) + [{"text": line, "basis": "meta"}]
        else:
            ask["blocks"] = ask["blocks"] + [{"kind": "text", "text": line, "basis": "meta"}]
        fin["supply"] = [x["type"] for x in supply]
        supply = [_slide("appendix", spec.TO_SUPPLY_TITLE, [{"kind": "text", "text": spec.TO_SUPPLY_TEXT}], status="from_source")] + supply
    elif supply:   # the 'To supply' part: last in the appendix, and counted on the close of a review build (Q6) so no gap is buried
        ask = next((x for x in reversed(story) if x["type"] in ("investment", "ask", "close", "next_step")), None)
        if ask is not None:
            ask["blocks"] = ask["blocks"] + [{"kind": "small", "text": f"To supply: {len(supply)} slide{'s' if len(supply) != 1 else ''} in the appendix",
                                              "basis": "meta", "internal": True}]
        supply = [_slide("appendix", spec.TO_SUPPLY_TITLE, [{"kind": "text", "text": spec.TO_SUPPLY_TEXT}], status="from_source")] + supply
    return story + [divider] + backup + supply


#: deck-look step 5: the absorbed blocks that can carry the absorbed slide's title as their heading (a bullets list's title, a card's,
#: a kv or text block's title as its kicker). The first headless one takes it.
_HEADED = ("bullets", "text", "statement", "kv", "card")


def _merge(k: dict, m: dict, title) -> None:
    """Merge slide ``m`` into ``k`` in place (spec.PITCH_MERGES rows). ``title`` a string: the merged slide takes it and every absorbed
    bullets block is headed by ``m``'s title (as before). ``title`` None (deck-look, spec.PITCH_MERGES_V3): ``k`` keeps its own title
    verbatim; ``m``'s title heads the first headless absorbed block that can carry a heading, else it goes to ``k``'s notes, so it is
    never said twice and never lost; ``m``'s notes join ``k``'s and ``k.merged`` records what was absorbed (its picture follows it:
    spec.picture_of). Claims, requirements, the needs-a-person status and what a person supplied carry over in both modes."""
    if title is not None:
        k["title"], k["label"] = title, title[:80]
        k["blocks"] = k["blocks"] + [{**b, "title": b.get("title") or m["title"]} if b["kind"] == "bullets" else b for b in m["blocks"]]
    else:
        put, add = False, []
        for b in m["blocks"]:
            if not put and b["kind"] in _HEADED and not b.get("title") and str(m.get("title") or "").strip():
                b, put = {**b, "title": m["title"]}, True
            add.append(b)
        k["blocks"] = k["blocks"] + add
        vis = m.get("visual") or {}
        shown = [f"Image prompt ({vis.get('status', 'illustrative')}): {vis.get('prompt', '')}"] if vis.get("kind") == "image_prompt" else []   # the absorbed slide's picture brief, in the notes
        extra = [x for x in ([] if put else [f"Merged here from the slide '{m['title']}'."]) + shown + [m.get("notes") or ""] if str(x).strip()]
        if extra:
            k["notes"] = "\n\n".join([x for x in [k.get("notes") or ""] if x.strip()] + extra)
        k["merged"] = list(k.get("merged") or []) + [{"type": m["type"], "title": m["title"]}]
        if m.get("slots") and not k.get("slots"):
            k["slots"] = m["slots"]
    k["claims"] += m["claims"]
    k["requirements"] += [r for r in m["requirements"] if r not in k["requirements"]]
    if m["status"] == "needs_human":
        k["status"] = "needs_human"
    if m.get("supplied"):   # what the person supplied to the absorbed slide still counts as supplied on the merged one
        ks = k.get("supplied")
        k["supplied"] = ({**ks, "refs": sorted(set(ks.get("refs") or []) | set(m["supplied"].get("refs") or []))} if ks else dict(m["supplied"]))


def _sentence_keys(text) -> list:
    """The sentences of a text as comparison keys (lower case, punctuation gone), those of four words or more (validate's repeated_line)."""
    out = []
    for sent in re.split(r"(?<=[.!?])\s+", str(text or "")):
        key = re.sub(r"\W+", " ", sent.lower()).strip()
        if len(key.split()) >= 4:
            out.append(key)
    return out


def _split_said(text, said: dict) -> tuple:
    """``(kept, moved, first)``: the sentences of ``text`` an earlier slide already said (by ``_sentence_keys``) apart from the rest, each
    verbatim and in order. ``first`` is the earliest slide that said one of them (None when none was said). A sentence under four words is
    never 'said' (no key), so it always stays."""
    kept, moved, first = [], [], None
    for sent in re.split(r"(?<=[.!?])\s+", str(text or "").strip()):
        if not sent:
            continue
        hit = [said[k] for k in _sentence_keys(sent) if k in said]
        if hit:
            moved.append(sent)
            first = min([first, *hit]) if first is not None else min(hit)
        else:
            kept.append(sent)
    return " ".join(kept), moved, first


def _brand_sign_offs(S: list, client: str) -> int:
    """A copy line that is only the brand's name ('Lumen Water') leaves the copy: the mock-up signs the work off with the brand (its logo
    when one is supplied), so the name is never set as a line of the ad or listed beside it. A block of nothing but the name is kept as it
    was. Returns how many lines left."""
    from .mockup import is_brand_line   # noqa: PLC0415
    n = 0
    for sl in S:
        for b in sl.get("blocks") or []:
            if b.get("kind") != "copy" or not b.get("lines"):
                continue
            kept = [ln for ln in b["lines"] if not is_brand_line(ln, client)]
            if kept and len(kept) < len(b["lines"]):
                n += len(b["lines"]) - len(kept)
                b["lines"] = kept
    return n


#: A copy line's sentence that leans on the one before it ('Here's yours.', 'This is it.', 'So is yours.'): it never stands alone on a slide.
_LEANS = re.compile(r"(?i)^\W*(?:here'?s|here is|this is|that'?s|that is|so (?:is|are|do|does)|and|but|or|too|it'?s|it is|they'?re|same)\b")


def _stands_alone(rest: str) -> bool:
    """Whether what a copy line keeps once its repeated sentences leave can stand alone: two words or more that do not lean on the
    sentence before (_LEANS). 'Book your free leak check at lumen.ie today.' and 'You guessed half.' stand; 'HERE'S YOURS.' does not."""
    t = str(rest or "").strip()
    return len(re.findall(r"[\w']+", t)) >= 2 and not _LEANS.match(t)


def _say_once(S: list) -> None:
    """deck-look (fix 2, Q13): no sentence is said twice on the presented slides (the story, before the Appendix divider). In story order,
    only the REPEATED SENTENCES move, never the line or block around them: an idea title (the campaign line) stays whole while any of its
    sentences is new, and only when every one was said before does it lead with its own stage text (its first statement becomes its title, so the idea says what it is); a copy
    line keeps its new sentences ("Every drop has a story. Book your free leak check at lumen.ie today." keeps the call to action), a line
    left empty, or left with a fragment that leans on what went (_stands_alone: "HERE'S YOURS."), leaves whole, and a block left with no line leaves the slide. What leaves goes to the slide's notes verbatim, after
    spec.SAID_ONCE_NOTE, so no word is lost and none is written. A slide left with nothing else keeps its own layout rules (a statement
    layout needs no second sentence)."""
    end = next((i for i, x in enumerate(S) if x["type"] == "appendix"), len(S))
    said: dict = {}
    said_words: list = []   # finish fixes: (slide number, content words) of every sentence said so far, for a near-repeat
    keep = lambda sl, lines: sl.__setitem__("notes", "\n\n".join([x for x in [sl.get("notes") or ""] if x.strip()] + lines))
    if spec.FINISH:
        from . import finish   # noqa: PLC0415
    for n, sl in enumerate(S[:end], 1):
        moved = []
        if sl["type"] == "idea":
            rest, gone, first = _split_said(sl["title"], said)
            if gone:
                st = next((b for b in sl["blocks"] if b["kind"] == "statement" and str(b.get("text") or "").strip()), None)
                if rest.strip():   # the campaign line is one line: its new part keeps the part an earlier slide said (the idea slide carries the line)
                    pass
                elif st is not None:
                    moved.append(f"{spec.SAID_ONCE_NOTE.format(n=first)} {sl['title']}")
                    sl["title"] = str(st["text"]).strip()
                    sl["blocks"] = [b for b in sl["blocks"] if b is not st]
        out = []
        for b in sl["blocks"]:
            if b["kind"] == "copy" and b.get("lines"):
                lines, gone, first = [], [], None
                for ln in b["lines"]:
                    rest, g, f = _split_said(ln, said)
                    if g:
                        first = f if first is None else min(first, f)
                        if _stands_alone(rest):
                            gone += g
                            lines.append(rest)
                        else:   # what is left leans on the sentence that went ("HERE'S YOURS."): the whole line goes, never a fragment
                            gone.append(ln)
                    else:
                        lines.append(ln)
                if gone:
                    whole = not lines
                    moved.append(f"{spec.SAID_ONCE_NOTE.format(n=first)} " + " / ".join(gone) + (f" ({b['answer']})" if whole and b.get("answer") else ""))
                    if whole:
                        continue
                    b = {**b, "lines": lines}
            elif spec.FINISH and sl["type"] != "title" and n > 1 and not b.get("human") and not b.get("internal"):
                b, note = _say_once_block(b, said, said_words, finish)
                if note:
                    moved.append(note)
                if b is None:
                    continue
            out.append(b)
        if spec.FINISH and not [b for b in out if _has_words(b)] and [b for b in sl["blocks"] if _has_words(b)]:
            out, moved = sl["blocks"], [m for m in moved if not m.startswith(spec.SAID_ONCE_NOTE.split("{")[0])]   # never empty a slide
        sl["blocks"] = out
        if moved:
            keep(sl, moved)
        if spec.FINISH:
            for t in [sl["title"]] + [str(b.get(k) or "") for b in sl["blocks"] for k in ("text", "from", "to")] + \
                     [str(i.get("text", "")) if isinstance(i, dict) else " ".join(map(str, i)) if isinstance(i, (list, tuple)) else str(i)
                      for b in sl["blocks"] for i in b.get("items") or []]:
                for sent in re.split(r"(?<=[.!?])\s+", str(t or "")):
                    w = finish.words(sent)
                    if len(w) >= 4:
                        said_words.append((n, w))
        for t in [sl["title"]] + [str(b.get(k) or "") for b in sl["blocks"] for k in ("text", "from", "to")] + \
                 [str(x) for b in sl["blocks"] for x in b.get("lines") or []] + \
                 [str(i.get("text", "")) if isinstance(i, dict) else " ".join(map(str, i)) if isinstance(i, (list, tuple)) else str(i) for b in sl["blocks"] for i in b.get("items") or []]:
            for k in _sentence_keys(t):
                said.setdefault(k, n)


#: finish fixes: copy (its lines and its closing answer) longer than this many words is long: its answer becomes a line of its own the
#: fit ladder may move to the notes, and it is never merged under the channel table.
COPY_LONG = 75


def _copy_words(sl: dict) -> int:
    """The words of a slide's copy: its lines and its closing answer."""
    return sum(len(str(x).split()) for b in sl["blocks"] if b["kind"] == "copy" for x in list(b.get("lines") or []) + [b.get("answer") or ""])


def _long_copy_answers(S: list) -> int:
    """finish fixes: in an execution whose copy is long (COPY_LONG), the closing answer (why the piece works) leaves the copy frame for a
    line of its own after it, verbatim, so the frame holds the script and the fit ladder can move that line to the notes. Returns how many."""
    n = 0
    for sl in S:
        if sl["type"] != "execution" or _copy_words(sl) <= COPY_LONG:
            continue
        out = []
        for b in sl["blocks"]:
            if b["kind"] == "copy" and str(b.get("answer") or "").strip():
                out += [{**b, "answer": ""}, {"kind": "small", "text": str(b["answer"]).strip(), "basis": b.get("basis", "creative"),
                                              **({"aside": b["answer_aside"]} if b.get("answer_aside") else {})}]   # a presenter's line at lean stays one
                n += 1
            else:
                out.append(b)
        sl["blocks"] = out
    return n


def _has_words(b: dict) -> bool:
    """A block that shows words: text, lines, items or rows."""
    return bool(str(b.get("text") or "").strip() or b.get("lines") or b.get("items") or b.get("rows") or b.get("from") or b.get("chart"))


def _say_once_block(b: dict, said: dict, said_words: list, finish) -> tuple:
    """finish fixes (said once, extended): ``(block or None, note)``. The sentences of a text block, and the items of a list, that an earlier
    presented slide already said (the same sentence, or 85% of its words) leave for the notes, verbatim; a block left with nothing leaves.
    A person's placeholder, an internal note, copy, tables and charts are not touched; a list keeps its first item."""
    k = b["kind"]
    if k in ("text", "statement", "small", "callout", "quote", "card") and str(b.get("text") or "").strip() \
            and not str(b["text"]).startswith(spec.PLACEHOLDER_PREFIX) and b.get("basis") != "meta":
        kept, gone, first = [], [], None
        for sent in re.split(r"(?<=[.!?])\s+", str(b["text"]).strip()):
            hit = finish.sentence_said(sent, said, said_words)
            if hit is None:
                kept.append(sent)
            else:
                gone.append(sent)
                first = hit if first is None else min(first, hit)
        if not gone:
            return b, ""
        note = f"{spec.SAID_ONCE_NOTE.format(n=first)} {' '.join(gone)}"
        return ({**b, "text": " ".join(kept)} if kept else None), note
    if k == "bullets" and b.get("items"):
        items, gone, first = [], [], None
        for i, it in enumerate(b["items"]):
            t = str(it.get("text", "")) if isinstance(it, dict) else str(it)
            hit = None if (i == 0 or (isinstance(it, dict) and (it.get("human") or it.get("basis") == "meta"))) else finish.sentence_said(t, said, said_words)
            if hit is None:
                items.append(it)
            else:
                gone.append(t)
                first = hit if first is None else min(first, hit)
        if not gone:
            return b, ""
        return {**b, "items": items}, f"{spec.SAID_ONCE_NOTE.format(n=first)} " + " / ".join(gone)
    return b, ""


def _answers_criterion(x: dict, c: dict) -> bool:
    """True when slide ``x`` is a written answer to scored criterion ``c`` or of a type that answers one of its concepts (spec.CRITERIA_HOME)."""
    if x.get("criterion") == c["criterion"]:
        return True
    for t in [p["text"] for p in c.get("parts") or []] or [c["criterion"]]:
        for pat, homes, _mention, only in spec.CRITERIA_HOME:
            if re.search(rf"\w*(?:{pat})\w*", t, re.I):
                if x["type"] in homes:
                    return True
                if only:
                    break
    return False


def _criteria_needs(deck: dict) -> None:
    """Each scored criterion the presented story leaves unanswered (criteria_coverage), or whose written answer waits in the reserve for a
    person, goes first on meta.needs_you with what to supply (the waiting slide's own ask)."""
    cov = {c["criterion"]: c for c in criteria_coverage(deck)}
    for c in deck.get("scoring") or []:
        hold = next((it for it in deck.get("reserve") or [] if it["held"] == "to_supply" and _answers_criterion(it["slide"], c)), None)
        own_held = bool(hold and hold["slide"].get("criterion") == c["criterion"])
        if not ((cov.get(c["criterion"]) or {}).get("missing") or own_held):
            continue
        ask = _supply_ask(hold["slide"]) if hold else "no presented slide answers " + ", ".join(cov[c["criterion"]]["missing"])
        _needs(deck, "criterion", f"Criterion “{c['criterion']}” has no answer yet: {ask}", top=True, **({"reserve": hold["id"]} if hold else {}))


def _supply_ask(x: dict) -> str:
    """What a placeholder slide asks a person for: 'supply the team', 'supply two case studies' (finish.SUPPLY_WORDS), else the first sentence
    of its first card in its own words, without the placeholder label."""
    from .finish import SUPPLY_WORDS   # noqa: PLC0415
    if x["type"] in SUPPLY_WORDS:
        return f"supply {SUPPLY_WORDS[x['type']]}"
    for b in x.get("blocks") or []:
        for t in [i.get("text") for i in b.get("items") or [] if isinstance(i, dict)] + [b.get("text")]:
            t = re.sub(r"\s*\[[^\]]*\]", "", str(t or "").replace(spec.PLACEHOLDER_PREFIX, "")).strip()
            if t:
                first = re.split(r"(?<=[.!?])\s+", t)[0].strip()
                first = first if len(first) <= 200 else first[:200].rsplit(" ", 1)[0] + "…"
                return first[:1].lower() + first[1:] if first[:2] != first[:2].upper() else first
    return "a person writes or supplies this answer"


def _unfilled(x: dict) -> bool:
    """A placeholder slide still waiting for a person: needs_human, and every item and text it shows is a labelled placeholder (a
    competition, risks, team or credentials slide nobody has filled). One sourced line on it and it is not unfilled."""
    if x["status"] != "needs_human":
        return False
    seen = False
    for b in x["blocks"]:
        for i in b.get("items") or []:
            seen = True
            if not (isinstance(i, dict) and i.get("human")):
                return False
        if str(b.get("text") or "").strip():
            seen = True
            if not (b.get("human") or str(b["text"]).strip().startswith(spec.PLACEHOLDER_PREFIX)):
                return False
    return seen


def _to_target(S: list, story: list, backup: list, target: int, keep: set) -> tuple:
    """Bring a pitch's presented story toward ``target`` slides by the cheap moves only, in order, one slide at a time and only while it
    is longer (design.length.order): an unfilled placeholder slide (``_unfilled``) to the 'To supply' part, then a thin slide
    (``layouts.is_thin``: a one-row table, a one-step timeline) to the backup. Types in spec.TARGET_KEEPS, routes the client asked
    to see and the presented executions and charts (``keep``) never move. Nothing is trimmed past that, reworded or dropped: a story
    still over the target stays so (the target is soft, PITCH_CAP only advisory). Returns ``(story, backup, supply)``."""
    from . import layouts   # late: layouts imports spec, not this module
    story, backup, supply = list(story), list(backup), []
    movable = lambda x: x["type"] not in spec.TARGET_KEEPS and id(x) not in keep
    for test, dest in ((_unfilled, supply), (lambda x: layouts.is_thin(x["blocks"]), backup)):
        for x in [y for y in story if movable(y) and test(y)]:
            if len(story) <= target:
                break
            story.remove(x)
            dest.append(x)
    at = {id(x): i for i, x in enumerate(S)}
    return story, sorted(backup, key=lambda x: at.get(id(x), len(S))), supply


#: UAT round 4 F30, owner 2026-11-24 ("Go with your recommendation"): measurement takes the guardrails list only while the two hold at most
#: this many lines together (table data rows plus list items). The UAT slide held 6 rows beside 8 items, drew at no_fit and small: past
#: this they stay two slides, each counted toward the cap (and the cap's folds and moves still apply).
MEASURE_GUARD_MAX = 8


def _measure_lines(sl: dict) -> int:
    """The lines a slide's tables (data rows, header aside) and lists (items) hold."""
    n = 0
    for b in sl.get("blocks") or []:
        if b.get("kind") == "table":
            n += max(0, len(b.get("rows") or []) - 1)
        elif isinstance(b.get("items"), list):
            n += len(b["items"])
    return n


#: UAT round 4 F29: what a pitch over its type's cap folds first (kept slide, absorbed slide), in order and only while it is over: each pair
#: says one thing twice over two slides. The absorbed slide's words, requirements and notes join the kept one (_merge, title None).
CAP_FOLDS = (("measurement", "measurement_plan"), ("investment", "timeline"), ("channel_roles", "innovation"))
#: Then, while still over, the least needed slide of these types moves behind the divider (the backup keeps the built order).
CAP_TRIM_ORDER = ("process", "guardrails", "competition", "risks", "channel_roles", "innovation", "timeline", "upside", "gtm", "product",
                  "credentials", "measurement_plan", "measurement")


def _to_cap(S: list, story: list, backup: list, cap: int, keep: set) -> tuple:
    """Hold a pitch with no stated limit to its type's cap (UAT round 4 F29: 19 presented slides where Start promised 'about 10, usually at
    most 12'): fold the CAP_FOLDS pairs, then move the CAP_TRIM_ORDER types behind the divider, one slide at a time and only while the story
    is longer than ``cap``. The story's spine (spec.TARGET_KEEPS), the routes the client asked to see and the presented executions and charts
    (``keep``) never move, so a story of only those stays over the cap (validate: pitch_cap still warns). Nothing is reworded or dropped."""
    story, backup = list(story), list(backup)
    for k_t, m_t in CAP_FOLDS:
        if len(story) <= cap:
            break
        k = next((x for x in story if x["type"] == k_t), None)
        m = next((x for x in story if x["type"] == m_t and x is not k and id(x) not in keep), None)
        if k is not None and m is not None:
            _merge(k, m, None)
            story = [x for x in story if x is not m]
    movable = lambda x: x["type"] not in spec.TARGET_KEEPS and id(x) not in keep   # noqa: E731
    for t in CAP_TRIM_ORDER:
        for x in [y for y in reversed(story) if y["type"] == t and movable(y)]:
            if len(story) <= cap:
                break
            story.remove(x)
            backup.append(x)
    at = {id(x): i for i, x in enumerate(S)}
    return story, sorted(backup, key=lambda x: at.get(id(x), len(S)))


#: finish fixes: the slides a presented place goes to when a placeholder leaves it, best first (the reviewed decks that won showed the
#: audience, the alternatives and the work in their first ten). Executions: the presented ones first.
FILL_ORDER = ("audience", "competition", "execution", "channel_roles", "chart", "measurement", "risks")


def _fill_story(S: list, story: list, backup: list, size: int | None, keep: set) -> tuple:
    """finish fixes: bring a presented story shorter than ``size`` back up to it from the backup, best content first (FILL_ORDER), never a
    placeholder; each slide returns to its place in the built order. ``(story, backup)``."""
    from . import finish   # noqa: PLC0415
    if not size or len(story) >= size:
        return story, backup
    story, backup = list(story), list(backup)
    at = {id(x): i for i, x in enumerate(S)}
    for t in FILL_ORDER:
        cands = [x for x in backup if x["type"] == t and not finish.placeholder_only(x) and not _unfilled(x) and id(x) in at]
        cands.sort(key=lambda x: (id(x) not in keep, at[id(x)]))
        for x in cands:
            if len(story) >= size:
                break
            backup.remove(x)
            pos = next((i for i, y in enumerate(story) if at.get(id(y), -1) > at[id(x)]), len(story))
            story.insert(pos, x)
        if len(story) >= size:
            break
    return story, backup


def _trim(S: list, story: list, backup: list, limit: int | None, order: tuple | None = None, keep: set | None = None, mandatory: set | None = None, messages: list | None = None) -> tuple:
    """Hold a presented story to ``limit`` slides: while it is longer, the last slide of the first type in
    spec.TRIM_ORDER that the story holds moves behind the divider (the backup keeps the built order). A story
    with nothing left to move stays over the limit, and pitch_length says so. Nothing is reworded or dropped. A slide in ``keep`` (by
    identity: show the work's idea and first executions) never moves. A slide that is the only presented one carrying a
    requirement in ``mandatory`` (ids the buyer marked mandatory), or the only one whose lines carry a mandated message in ``messages``, never moves
    either: the requirement or message would lose its place on screen."""
    if not limit:
        return story, backup
    story, backup = list(story), list(backup)
    def sole(x):
        """True when ``x`` is the only presented slide carrying a mandatory requirement."""
        others = [y for y in story if y is not x]
        if any(r in (mandatory or ()) and not any(r in (y.get("requirements") or []) for y in others) for r in x.get("requirements") or []):
            return True
        return bool(messages) and bool(_carried_all(x, messages) - {m for y in others for m in _carried_all(y, messages)})
    while len(story) > limit:
        for t in order or spec.TRIM_ORDER:
            hit = [x for x in story if x["type"] == t and not x.get("beat_kept") and id(x) not in (keep or ()) and not sole(x)]   # a beat in the person's storyline stays (deck-beat-editor)
            if hit:
                story = [y for y in story if y is not hit[-1]]   # by identity: two slides can hold equal content
                backup.append(hit[-1])
                break
        else:
            break
    at = {id(x): i for i, x in enumerate(S)}
    return story, sorted(backup, key=lambda x: at.get(id(x), len(S)))


_STATED_LIMIT = re.compile(r"\b(\d{1,3})[- ](?:slides?|pages?)\b", re.I)
#: A person's own limit: "N slides" (or "N-slide"), a slide or page limit with its number after it, a number of
#: minutes for the presentation. Pages count only beside a limit word (a "20 page tender" is not a limit on the deck).
_SLIDES_N = re.compile(r"\b(\d{1,3})[- ]slides?\b", re.I)
_LIMIT_THEN_N = re.compile(r"\b(?:slide|page)s?[- ](?:limit|cap|maximum|max)\b\D{0,15}?(\d{1,3})\b", re.I)
_N_PAGES = re.compile(r"\b(\d{1,3})[- ]pages?\b", re.I)
_N_THEN_LIMIT = re.compile(r"\b(\d{1,3})[- ](?:slide|page)s?[- ](?:limit|cap|maximum|max)\b", re.I)
_MINUTES = re.compile(r"\b(\d{1,3})[- ]?minutes?\b", re.I)
_LIMIT_CUE = re.compile(r"\b(?:no more than|not more than|maximum|max|at most|up to|limit(?:ed)?|not exceed\w*|no longer than|within|under|cap)\b", re.I)
#: Words that make a slide count a past or other deck's size rather than a limit.
_PAST_SIZE = re.compile(r"\b(?:was|were|last (?:year|time)|previous(?:ly)?|used to|too (?:long|many))\b", re.I)
#: What follows a slide count that is about the slides' content, not a limit on the deck ("3 slides of evidence").
_SLIDES_ABOUT = re.compile(r"\s*(?:of|on|about|for each|each|apiece)\b", re.I)
_PRESENT_CUE = re.compile(r"\b(?:presentation|presenting|present|pitch|slot|deck|talk|session)\b", re.I)
#: What before a slide count makes it a place in the deck, not its length ("in the last 3 slides", UAT 2026-12-11 #28).
_SLIDES_AT = re.compile(r"\b(?:last|first|final|next|opening|closing|other|remaining|previous|top|bottom)\s+$", re.I)


def _limits_in(text: str, own_words: bool) -> list:
    """Slide limits one text states, as (slides, derived) pairs: ``derived`` is true for a count worked out from minutes. ``own_words`` (the person's prompt or answer): a number
    of slides, a slide or page limit, a page count beside a limit word, minutes of presentation. Otherwise (a document or the
    brief) the same, but only in a sentence that also has a limit word, so a count of slides someone will supply is not a limit.
    Minutes become slides at spec.MINUTES_PER_SLIDE, at least spec.MIN_STATED_SLIDES."""
    out = []
    for sent in re.split(r"(?<=[.!?])\s+|\n+", str(text or "")):
        cue = bool(_LIMIT_CUE.search(sent))
        found = [int(m.group(1)) for m in _N_THEN_LIMIT.finditer(sent)] + [int(m.group(1)) for m in _LIMIT_THEN_N.finditer(sent)]
        if own_words and not _PAST_SIZE.search(sent):   # a past deck's size ("last year it was 40 slides") is not a limit
            found += [int(m.group(1)) for m in _SLIDES_N.finditer(sent) if not _SLIDES_AT.search(sent[:m.start()])]   # "in the last 3 slides" is a place
        elif cue and not own_words and not re.search(r"\bper\b", sent, re.I):   # a count of slides about something else ("3 slides of evidence per case") is not a limit on the deck
            found += [int(m.group(1)) for m in _SLIDES_N.finditer(sent) if not _SLIDES_ABOUT.match(sent[m.end():])]
        if cue and own_words and re.search(r"\bslides?\b|" + _PRESENT_CUE.pattern, sent, re.I):   # pages count only when the sentence is about the deck ("a tender response within 20 pages" is not)
            found += [int(m.group(1)) for m in _N_PAGES.finditer(sent)]
        out += [(n, False) for n in found if spec.LIMIT_BOUNDS[0] <= n <= spec.LIMIT_BOUNDS[1]]
        if _PRESENT_CUE.search(sent):
            out += [(max(spec.MIN_STATED_SLIDES, int(m.group(1)) // spec.MINUTES_PER_SLIDE), True) for m in _MINUTES.finditer(sent)]
    return out


def _field_texts(v) -> list:
    """Every string in a brief field's value (a string, a list of strings, or a dict of them, as a Clan field may hold)."""
    if isinstance(v, str):
        return [v]
    if isinstance(v, dict):
        return [t for x in v.values() for t in _field_texts(x)]
    if isinstance(v, (list, tuple)):
        return [t for x in v for t in _field_texts(x)]
    return []


def stated_limit(inp, scoring: list | None = None, rules: list | None = None) -> dict | None:
    """The tightest limit on the presentation any input states, ``{max_slides, source, derived}`` (``derived``: worked out from minutes), or None. Read from the buyer's
    rules and scored criteria (a rule or page limit that names a deck, presentation or slides), the brief's mandatories,
    the person's prompt and answers, and the documents. The tightest wins, whether it is tighter or looser than the
    profile's default, and ``source`` says where it was read."""
    found = []   # (slides, source, derived from minutes)
    for text in [str(r.get("text", "")) for r in rules or []] + [str(c.get("page_limit", "")) for c in scoring or []]:
        if re.search(r"slides?|presentation|deck", text, re.I):
            found += [(int(m.group(1)), "the buyer's stated limit", False) for m in _STATED_LIMIT.finditer(text)]
    if inp is not None:
        for fid in ("mandatories", "budget_and_scope"):   # the Clan's structured fields first (owner, 2026-12-10): a limit in the scope or the mandatories
            for m in _field_texts((inp.brief.get(fid) or {}).get("value")):
                found += [(n, "the brief's stated limit", d) for n, d in _limits_in(m, False)]
        found += [(n, "the prompt's stated limit", d) for n, d in _limits_in(inp.prompt_text, True)]
        found += [(n, "an answer's stated limit", d) for q in (inp.answers or {}) for n, d in _limits_in(answer_text(inp, q), True)]
        found += [(n, "a document's stated limit", d) for dk in inp.docs.values() for n, d in _limits_in(re.sub(r"\[p\d+\]", " ", dk["text"]), False)]
    found = [f for f in found if f[0] >= 1]
    return None if not found else (lambda f: {"max_slides": f[0], "source": f[1], "derived": f[2]})(min(found, key=lambda f: f[0]))


def _sketch(inp) -> bool:
    """True when the deck is a sketch: built from a prompt alone, or from a prompt and so little document text
    (under spec.SKETCH_DOC_CHARS characters in all) that it is still a prompt in practice."""
    t = intake.tier(inp)["tier"]
    return t == "prompt" or (t == "prompt+documents" and sum(len(d["text"]) for d in inp.docs.values()) < spec.SKETCH_DOC_CHARS)


def _length_for(profile: dict, scoring: list, rules: list, inp=None, sketch: bool = False) -> dict:
    """The presented length a deck is held to: the profile's ``length``, with ``max_slides`` replaced by a limit
    the inputs state for the presentation (stated_limit: the buyer's rules and criteria, the brief, the prompt, the
    answers, the documents) when the profile is ``respect_stated_limit``, and cut to spec.SKETCH_MAX_SLIDES for a
    ``sketch``. ``source`` says which (``profile`` when neither applies)."""
    L = profile["length"]
    out = {"max_slides": L["max_slides"], "minutes": L["minutes"], "source": "profile"}
    if L.get("min_slides"):
        out["min_slides"] = L["min_slides"]
    stated = stated_limit(inp, scoring, rules) if L.get("respect_stated_limit") else None
    follows = bool(stated) and "target" in L and L.get("target") is None and not stated["derived"]
    if follows:   # UAT 2026-12-10: a type with no target of its own (a tender) aims at the limit the tender states, within the type's cap, sketch or not
        out.update(max_slides=min(stated["max_slides"], L["max_slides"]), source=stated["source"], follows_stated=True, stated=stated["max_slides"])
    elif stated and not (stated["derived"] and stated["max_slides"] >= L["max_slides"]):   # an explicit limit is the real one, tighter or looser than our default; one worked out from minutes only ever tightens
        out.update(max_slides=stated["max_slides"], source=stated["source"])
    if stated and stated["source"] in _PERSON_LIMITS and not stated["derived"]:   # UAT G6 34: 'Make it a 12-slide deck.', said back when fewer are presented
        out["person_asked"] = stated["max_slides"]
    if sketch and spec.SKETCH_MAX_SLIDES < out["max_slides"] and not follows:
        out.update(max_slides=spec.SKETCH_MAX_SLIDES, source="a sketch: built from a short prompt alone")
    if out.get("min_slides", 0) > out["max_slides"]:
        del out["min_slides"]   # a limit under the profile's least wins: the deck cannot be asked to be both
    return out


# ---------------------------------------------------------------- the ten-slide target and the reserve (spec.RESERVE, owner 2026-12-05)
#: Stated limits in the person's own words: they ask for that length (a target, more or fewer than spec.PRESENT_MAX).
_PERSON_LIMITS = ("the prompt's stated limit", "an answer's stated limit")
#: Stated limits that are a maximum: the buyer's, the brief's, a document's. A lower ceiling than spec.PRESENT_CEILING; no ask passes one.
_STATED_MAXIMA = ("the buyer's stated limit", "the brief's stated limit", "a document's stated limit")
#: Why a slide is held in the reserve (``held``), in the words the reserve shows (``why``).
RESERVE_WHY = {
    "over_cap": "Held back so the deck stays at about {cap} slides. Ask for it and it is built into the deck.",
    "backup": "Backup for questions: kept to hand, not presented. Ask for it and it is built into the deck.",
    "to_supply": "Waits for what only a person can give. Fill it, then ask for it and it is built into the deck.",
    "client_asks": "What only the client can give: the list to talk through. Ask for it and it is built into the deck.",
    "moved_out": "You moved it out of the deck. Add it back any time.",
}
_RESERVE_ID = re.compile(r"^rv-[a-z_]+-[0-9a-f]{8}(?:-\d+)?$")
_ENDS = ("next_step", "ask", "close")


class ReserveError(ValueError):
    """A slide asked for from the reserve that this deck's reserve does not hold or has no room for, or a slide count that is not one."""


def _check_asks(asked, what: str) -> list:
    """The person's recorded asks ``[{id, by: human:<id>, at}]`` (Make this slide, Move out), checked; the first ask for an id is kept."""
    if not isinstance(asked, (list, tuple)) or len(asked) > spec.PRESENT_CEILING:
        raise ReserveError(f"{what} must list at most {spec.PRESENT_CEILING} asks {{id, by, at}} (a deck never presents more)")
    seen = {}
    for q in asked:
        if not (isinstance(q, dict) and isinstance(q.get("id"), str) and _RESERVE_ID.match(q["id"])):
            raise ReserveError(f"{what}: each ask names a reserve id (rv-<slide type>-<8 hex>, as reserve.json gives them)")
        if not (isinstance(q.get("by"), str) and re.fullmatch(r"human:\S{1,120}", q["by"])):
            raise ReserveError(f"{what}: each ask names the person who asked, human:<id>")
        if not (isinstance(q.get("at"), str) and q["at"].strip() and len(q["at"]) <= 64):
            raise ReserveError(f"{what}: each ask says when it was asked")
        seen.setdefault(q["id"], {"id": q["id"], "by": q["by"], "at": q["at"]})
    return list(seen.values())


def check_present_ask(max_slides=None, add=None, asked=None, moved=None) -> dict:
    """The person's ask for the presented length, checked: ``{max_slides?, held_from?, add?, asked?}``. ``max_slides`` is a whole number of at
    least spec.PRESENT_ASK_MIN; above spec.PRESENT_CEILING it is held to the ceiling and ``held_from`` keeps the number asked (the note says so).
    ``add`` lists reserve ids (``rv-<type>-<8 hex>``). ``asked`` lists the person's recorded asks from the Deck page's 'Make this slide'
    (the document's run.add_slides): ``{id, by: human:<id>, at}`` each, at most spec.PRESENT_CEILING, the first ask for an id kept.
    ``moved`` (deck-lineup-ui): the person's Move out asks on presented slides (run.move_out), the same shape: each id is a presented
    slide's (meta.present.movable). Raises ReserveError otherwise."""
    out = {}
    if max_slides is not None:
        if isinstance(max_slides, bool) or not isinstance(max_slides, int) or max_slides < spec.PRESENT_ASK_MIN:
            raise ReserveError(f"max_slides must be a whole number of slides, at least {spec.PRESENT_ASK_MIN} (a deck never presents more than {spec.PRESENT_CEILING})")
        out["max_slides"] = min(max_slides, spec.PRESENT_CEILING)
        if max_slides > spec.PRESENT_CEILING:
            out["held_from"] = max_slides
    if add:
        if not isinstance(add, (list, tuple)) or not all(isinstance(x, str) and _RESERVE_ID.match(x) for x in add):
            raise ReserveError("add_slides must list reserve ids (rv-<slide type>-<8 hex>, as reserve.json gives them)")
        out["add"] = list(dict.fromkeys(add))
    if asked:
        out["asked"] = _check_asks(asked, "add_slides")
    if moved:
        out["moved"] = _check_asks(moved, "move_out")
    return out


def present_cap(length: dict, ask: dict | None = None, profile: dict | None = None) -> dict:
    """The presented length of a pitch (owner decision 2026-12-05, revised): ``target`` (spec.PRESENT_MAX, or a request's ``max_slides``, or a
    length in the person's own words) and ``limit``, the ceiling no build passes (spec.PRESENT_CEILING, or a lower limit the buyer, the brief
    or a document states, or the own max_slides of a type whose length is a hard rule). The target never passes the limit; an ask past
    the ceiling is held to it with a ``note``. ``{target, limit, default, ceiling, source, limit_source, asked?, note?}``."""
    asked, note = (ask or {}).get("max_slides"), None
    if (ask or {}).get("held_from"):
        note = f"{ask['held_from']} slides were asked for: a deck never presents more than {spec.PRESENT_CEILING}"
    if asked:
        t, src = asked, "asked for"
    elif length.get("follows_stated"):   # a tender's own limit is its target and its limit (within the type's cap and the ceiling)
        t, src = length["max_slides"], length["source"]
        if t > spec.PRESENT_CEILING:
            t, note = spec.PRESENT_CEILING, f"{length.get('stated', t)} slides are allowed: a deck never presents more than {spec.PRESENT_CEILING}"
    elif length.get("source") in _PERSON_LIMITS:
        t, src = length["max_slides"], length["source"]
        if t > spec.PRESENT_CEILING:
            t, note = spec.PRESENT_CEILING, f"{length['max_slides']} slides were asked for: a deck never presents more than {spec.PRESENT_CEILING}"
    elif profile and profiles.recipes_on() and profiles.recipe(profile)["length"]["target"]:
        # UAT 2026-12-10: the type's own target (an investor deck and a creative session aim at 12), not the agency pitch's ten
        t = profiles.recipe(profile)["length"]["target"]
        src = f"the deck aims at {t}"
    else:
        t, src = spec.PRESENT_MAX, f"the deck aims at {spec.PRESENT_MAX}"
    lim, lsrc = spec.PRESENT_CEILING, f"a deck never presents more than {spec.PRESENT_CEILING}"
    hard = (profile or {}).get("strict", {}).get("pitch_length") == "error"
    if (hard or length.get("follows_stated") or length.get("source") in _STATED_MAXIMA) and length["max_slides"] < lim:
        lim = length["max_slides"]
        lsrc = length["source"] if length.get("source") != "profile" else f"the {(profile or {}).get('label', 'type').lower()}'s own limit"
    if t > lim:
        t, src = lim, lsrc
    return {"target": t, "limit": lim, "default": spec.PRESENT_MAX, "ceiling": spec.PRESENT_CEILING, "source": src, "limit_source": lsrc,
            **({"asked": asked} if asked else {}), **({"note": note} if note else {}),
            **({"follows_stated": True} if length.get("follows_stated") and not asked else {})}


#: Why a slide waits in the reserve, in the few words the short-of-asked line gives it (RESERVE_WHY's keys).
_HELD_SHORT = {"to_supply": "waits for what only you can give", "backup": "kept as backup", "over_cap": "kept as backup",
               "alternative": "an alternative, kept as backup"}


def short_of_asked(present: dict, n: int, reserve: list, person_asked: int | None = None, sketch: bool = False) -> str | None:
    """UAT G6 34 ('Make it a 12-slide deck.' gave 8 presented and no word why): when the person asked for a length (an ask, or their
    prompt or an answer: ``person_asked``) and the story presents fewer slides, the line that says why: a sketch's cap when that is what
    held it, else the material gives only so many slides; then what waits in Held back and why. None when the deck presents what was
    asked, or nobody asked."""
    asked = present.get("asked") or person_asked or (present.get("target") if present.get("source") in _PERSON_LIMITS else None)
    if not isinstance(asked, int) or n >= asked:
        return None
    held = [f"{str(it.get('title') or it.get('type')).rstrip('.')} ({_HELD_SHORT.get(it.get('held'), 'kept as backup')})" for it in reserve or []
            if isinstance(it, dict) and it.get("type") not in ("appendix", "appendix_sources")]
    capped = sketch and not present.get("asked") and n >= spec.SKETCH_MAX_SLIDES
    why = (f"a deck built from a short prompt alone presents at most {spec.SKETCH_MAX_SLIDES}: attach the brief or documents for more" if capped
           else f"the inputs give material for {n}")
    line = f"{asked} slides were asked for; {n} are presented, because {why}."
    return line + (f" Held back: {'; '.join(held)}." if held else "")


def reserve_id(sl: dict) -> str:
    """A reserve item's id: the slide type and a short hash of its type, title and role, so the same stages give the same id on the next build
    (the id a person asks for with --add-slide finds the same slide)."""
    import hashlib   # noqa: PLC0415
    h = hashlib.sha1(f"{sl['type']}|{sl.get('title') or ''}|{sl.get('role') or ''}".encode()).hexdigest()[:8]
    return f"rv-{sl['type']}-{h}"


def _reserve_place(x: dict, story: list, built: dict) -> int:
    """Where a slide from the reserve goes in the presented story: after the presented slides built before it, never before the cover and
    never after the ask that ends the story."""
    end = len(story) - (1 if story and story[-1]["type"] in _ENDS else 0)
    if id(x) not in built:
        return max(1, end)
    return max(1, min(end, sum(1 for y in story if built.get(id(y), -1) < built[id(x)])))


def _criterion_homes(story: list, pool: list, scoring: list) -> tuple:
    """The scored criteria's answers (criteria_coverage's reading of spec.CRITERIA_HOME): ``(sole, wanted)``. ``sole``: ids of the presented
    slides that are the only presented answer to a criterion's concept (or its written answer); ``wanted``: slides of ``pool`` that answer a
    concept no presented slide answers, one per concept."""
    sole, wanted = set(), []
    for c in scoring or []:
        own = [x for x in story if x.get("criterion") == c["criterion"]]
        if own:
            sole |= {id(own[0])} if len(own) == 1 else set()
            continue
        for t in [p["text"] for p in c.get("parts") or []] or [c["criterion"]]:
            for pat, homes, mention, only in spec.CRITERIA_HOME:
                if not re.search(rf"\w*(?:{pat})\w*", t, re.I):
                    continue
                ok = lambda x, homes=homes, mention=mention: x["type"] in homes and (not mention or mention in str(x["blocks"]).lower())   # noqa: E731
                hit = [x for x in story + wanted if ok(x)]
                if len(hit) == 1:
                    sole.add(id(hit[0]))
                elif not hit:
                    wanted += [x for x in pool if ok(x)][:1]
                if only:
                    break
    return sole, wanted


def _team_criterion_home(story: list, tail: list, held: dict, scoring: list) -> list:
    """The held team slide (at most one) to bring back when a scored criterion is about the team (spec.CRITERIA_HOME's team row) and no
    presented slide answers it: no criterion_answer slide for it and no team slide in the story. Filled or not: a placeholder team slide is
    presented marked to fill rather than leave a scored criterion unanswered."""
    pat, homes = spec.CRITERIA_HOME[0][0], spec.CRITERIA_HOME[0][1]
    for c in scoring:
        texts = [p.get("text") or "" for p in c.get("parts") or []] + [str(c.get("criterion") or "")]
        if not any(re.search(pat, t, re.I) for t in texts):
            continue
        if any(x.get("criterion") == c.get("criterion") for x in story) or any(x["type"] in homes for x in story):
            continue
        return [x for x in tail if id(x) in held and x["type"] in homes][:1]
    return []


def _take_lineup(story: list, tail: list, held: dict, built: dict, lineup: list, alts: set, core: set, mandatory: set, target, limit,
                 routes: int = 1) -> tuple:
    """type-flows: the presented story is the type's line-up (a type named twice takes two slides), in the order the arranger gave. Always
    kept: the cover, the brief-gaps questions, a beat the person kept, the core slides, a chart of sourced figures (show_work.sourced_chart, brought
    back from the held slides when the story lacks one), the questions for the client in the story and a slide that alone carries a
    mandatory requirement. A line-up type the story lacks is brought back from the held slides at its place. A presented slide outside the line-up moves out, held
    as an alternative when the type names it so, else for length. ``routes`` (routes_asked): when the client's requirements ask to see two
    or more routes, that many route slides are in the line-up whatever the type's own line-up says. Returns ``(story, moved, target)``;
    the target is unchanged."""
    want = {}
    for t in lineup:
        want[t] = want.get(t, 0) + 1
    if routes > 1:   # the buyer asked to see the routes: they are presented, never held beside the deck
        want["territory"] = max(want.get("territory", 0), routes)
    from .show_work import sourced_chart   # noqa: PLC0415
    pinned = lambda x: (x["type"] in ("title", "appendix_sources", "requirement_trace") or x.get("role") == "brief_gaps"   # noqa: E731
                        or (x["type"] == "questions" and x.get("role") != "client_asks")   # the person's questions for the client
                        or (x.get("beat") and x.get("beat_kept")) or x["type"] in core or sourced_chart(x))
    chosen = set()
    for x in story:
        if pinned(x):
            chosen.add(id(x))
        elif want.get(x["type"], 0) > 0:
            want[x["type"]] -= 1
            chosen.add(id(x))
    story = list(story)
    chart = not any(sourced_chart(x) for x in story)
    for x in tail:
        if chart and sourced_chart(x) and held.get(id(x)) in ("backup", "over_cap"):   # deck-looks: a chart of sourced figures is presented
            chart = False
            story.insert(_reserve_place(x, story, built), x)
            del held[id(x)]
            chosen.add(id(x))
            continue
        if x["type"] != "appendix" and want.get(x["type"], 0) > 0 and held.get(id(x)) in ("backup", "over_cap"):
            want[x["type"]] -= 1
            story.insert(_reserve_place(x, story, built), x)
            del held[id(x)]
            chosen.add(id(x))
    carried = {r for x in story if id(x) in chosen for r in x.get("requirements") or []}
    moved = []
    for x in [y for y in story if id(y) not in chosen]:
        if mandatory & set(x.get("requirements") or []) - carried:   # the only slide carrying a mandatory requirement stays on screen
            carried |= set(x.get("requirements") or [])
            continue
        story.remove(x)
        held[id(x)] = "to_supply" if _unfilled(x) else "backup" if x["type"] in alts else "over_cap"   # a blank slide waits for the person
        moved.append(x)
    return story, moved, target   # the ten-slide target stands: a line-up longer than it is trimmed like any story (spec.TRIM_ORDER)


def hold_reserve(S: list, present: dict, add: list, built: dict, mandatory: set | None = None, messages: list | None = None,
                 scoring: list | None = None, asked: list | None = None, core: set | None = None, lineup: list | None = None,
                 alternatives: list | None = None, moved_out: list | None = None, set_aside: list | None = None, routes: int = 1,
                 fill_on_screen: list | None = None) -> tuple:
    """The ten-slide target (spec.RESERVE): the arranged pitch ``S`` (story, Appendix divider, backup, the client's asks, To supply) becomes
    the presented story alone and the reserve: every slide behind the divider, and any the story still holds past ``present['target']``
    (_trim: never the only presented carrier of a mandatory requirement, a mandated message or a scored criterion's answer, never a beat the
    person kept), as data. A scored criterion whose only answer sits behind the divider has that slide brought back first, while the story
    is under ``present['limit']``. Slides that cannot move may hold the story past the target, never past the limit by this step; ``why``
    says so. The dividers are not kept. A reserve id in ``add`` (the person asked for it) is built back into the story at its place and the
    target rises by one for it, never past the limit. Returns ``(story, reserve, present)``: each reserve item ``{id, type, title, held, why,
    refs, requirements, place, slide}`` keeps the whole slide (its blocks carry their refs, so every number in it still traces to a source);
    ``present`` gains ``presented``, ``reserved``, ``why`` and ``added``. Raises ReserveError for an id the reserve does not hold or that
    would take the story past the limit. ``asked`` are the person's recorded asks from the Deck page ({id, by, at}, check_present_ask): each
    is built in the same way after ``add`` (its ``added`` entry keeps by and at), but an ask this build cannot honour never stops the build:
    one past the limit, or one the reserve no longer holds (the deck was built again and the slide changed), is in ``present['refused']``
    ({id, by, at, title?, why}) and the deck is built without it. ``moved_out`` (deck-lineup-ui) are the person's Move out asks ({id, by, at},
    each a presented slide's id as movable_ids gives it): each is taken out of the story last, held as ``moved_out``, and listed in
    ``present['moved_out']``; the cover, a core slide and the only presented carrier of a mandatory requirement stay, with why, in
    ``present['refused_out']``. No other slide fills the room a moved slide leaves. ``set_aside``: the line-up slides the person left out
    at the storyline sign-off: held as backup like an alternative, never brought back to fill spare room. ``fill_on_screen``: the core
    slide types the type presents as a 'for you to fill' slide even when only placeholders (an investor deck's founders); any other core
    slide that is only placeholders is presented only when it answers a scored criterion or carries a mandatory requirement
    (fill_presented), else it waits in the reserve with its needs-you line."""
    target, limit = present["target"], present["limit"]
    core = {t for t in core or set()}
    keep_core = lambda x: x["type"] in core and fill_presented(x, fill_on_screen, scoring, mandatory)   # noqa: E731
    cut = next((i for i, x in enumerate(S) if x["type"] == "appendix"), len(S))
    story, tail = list(S[:cut]), S[cut:]
    held, supply, full = {}, False, len(story) >= target   # 'held back for length' only when the story is at the target
    for x in tail:
        if x["type"] == "appendix":
            supply = supply or x.get("title") == spec.TO_SUPPLY_TITLE
            continue
        held[id(x)] = ("client_asks" if x.get("role") == "client_asks" else "to_supply" if supply or _unfilled(x) or _is_gap(x)
                       else "over_cap" if full and x["type"] not in spec.PITCH_APPENDIX_TYPES and x["type"] not in STRUCTURAL_TYPES else "backup")
    # type-flows: the type's core slides (a tender's criterion answers, a credentials deck's team and proof) are presented, marked to fill
    # when only the person can fill them and the slide answers a scored criterion or a must-have (fill_presented); else they wait
    for x in [y for y in tail if keep_core(y) and y["type"] != "appendix"]:
        if held.get(id(x)) in ("to_supply", "backup", "over_cap") and len(story) < max(limit, present.get("ceiling") or limit):   # RT1 104: 'Always shown'
            # on the line-up means shown: a core slide may take the deck past its target or limit (never past the ceiling); _trim below never moves it
            mates = [i for i, y in enumerate(story) if y["type"] in core]   # beside the type's other core slide (the team and the work together)
            story.insert(mates[-1] + 1 if mates else _reserve_place(x, story, built), x)
            del held[id(x)]
    moved, wanted_types = [], None
    if lineup:   # type-flows: the type's line-up is what is presented, in the arranger's order; the rest waits beside the deck
        story, moved, target = _take_lineup(story, tail, held, built, lineup, set(alternatives or []) | set(set_aside or []), core,
                                            mandatory or set(), target, limit, routes=routes)
        wanted_types = set(lineup) | set(alternatives or []) | core | set(set_aside or [])
        order = list(alternatives or [])   # room left under the target goes to the type's alternatives, in its order: nothing written is wasted
        spare = [y for y in moved if held.get(id(y)) == "backup" and y["type"] in order] + [y for y in tail if y["type"] in order and held.get(id(y)) in ("backup", "over_cap")]
        for x in sorted(spare, key=lambda y: order.index(y["type"]) if y["type"] in order else len(order)):
            if len(story) >= target:
                break
            story.insert(_reserve_place(x, story, built), x)
            del held[id(x)]
            if x in moved:
                moved.remove(x)
    blank = [x for x in story if x["type"] != "title" and not keep_core(x) and not (x.get("beat") and x.get("beat_kept")) and _unfilled(x)]   # a beat the person kept stays (deck-beat-editor)   # a slide that is only dashed 'to supply' cards never reaches the client
    for x in blank:   # file: it waits in the reserve (to_supply) and meta.needs_you says what it needs
        story.remove(x)
        held[id(x)] = "to_supply"
    if blank:   # the room it left goes back to content held for length: the slides the trim would move last come back first
        trim = list(spec.TRIM_ORDER)
        back = sorted((y for y in tail if held.get(id(y)) == "over_cap"), key=lambda y: -trim.index(y["type"]) if y["type"] in trim else -len(trim))
        for x in back:
            if len(story) >= target:
                break
            story.insert(_reserve_place(x, story, built), x)
            del held[id(x)]
    pool = [y for y in tail + moved if held.get(id(y)) in ("backup", "over_cap")]   # content only (a line-up's moved slide too): a placeholder is never brought back to answer a criterion
    sole, wanted = _criterion_homes(story, pool, scoring or [])
    for x in wanted:   # a scored criterion is answered on a presented slide, never only in the reserve (the buyer scores the deck)
        if len(story) >= limit:
            break
        story.insert(_reserve_place(x, story, built), x)
        del held[id(x)]
        sole.add(id(x))
    for x in _team_criterion_home(story, tail + moved + blank, held, scoring or []):   # UAT 2026-12-10: team scored (30% of the tender) is answered on a presented
        if len(story) >= limit:                                         # slide: its team slide comes back even when only the person can fill it
            break                                                       # (marked to fill, and named in what needs you), never left in the reserve
        story.insert(_reserve_place(x, story, built), x)
        del held[id(x)]
        sole.add(id(x))
        for lst in (moved, blank):
            if x in lst:
                lst.remove(x)
    if present.get("follows_stated"):   # UAT 2026-12-10: a tender aims at its own stated limit: what was held only for length comes back, in the built order
        for x in sorted((y for y in tail + moved if held.get(id(y)) == "over_cap" and not _unfilled(y)), key=lambda y: built.get(id(y), len(built))):
            if len(story) >= target:
                break
            story.insert(_reserve_place(x, story, built), x)
            del held[id(x)]
            if x in moved:
                moved.remove(x)
    from .show_work import sourced_chart   # noqa: PLC0415   deck-looks: a chart of sourced figures stays; a weaker text slide goes instead
    story, over = _trim(S, story, [], target, keep=sole | {id(x) for x in story if x["type"] in core or sourced_chart(x)}, mandatory=mandatory, messages=messages)
    for x in over:
        held[id(x)] = "over_cap"
    moved = [x for x in moved if id(x) in held and x not in over]   # one brought back to answer a criterion is presented, not held
    items, seen = [], {}
    for x in [y for y in tail if id(y) in held and not (wanted_types is not None and y["type"] not in wanted_types and _unfilled(y))] + blank + over + moved:
        rid = reserve_id(x)
        seen[rid] = seen.get(rid, 0) + 1
        rid = rid if seen[rid] == 1 else f"{rid}-{seen[rid]}"
        items.append({"id": rid, "type": x["type"], "title": x.get("title") or "", "held": held[id(x)],
                      "why": RESERVE_WHY[held[id(x)]].format(cap=target), "refs": slide_refs(x),
                      "requirements": list(x.get("requirements") or []), "place": _reserve_place(x, story, built), "slide": x})
    unknown = [r for r in add if r not in {it["id"] for it in items}]
    if unknown:
        raise ReserveError(f"not in this deck's reserve: {', '.join(unknown)} (reserve.json lists the ids it holds)")
    # only a reserve slide asked for is refused for room: a story already past the limit by the person's own beats (never moved by the cap,
    # deck-beat-editor) is built as it is (UAT 2026-12-11 eb13b300: a credentials deck with two added beats failed on Approve, 0 asked for)
    if add and len(story) + len(add) > limit:
        raise ReserveError(f"no room: the deck presents {len(story)} and never more than {limit} ({present['limit_source']}); "
                           f"{len(add)} more asked for")
    fixed = len(story)
    added = []
    for rid in add:
        it = next(i for i in items if i["id"] == rid)
        story.insert(_reserve_place(it["slide"], story, built), it["slide"])
        items.remove(it)
        added.append({"id": rid, "type": it["type"], "title": it["title"]})
    refused = []
    for q in asked or []:   # package 40: 'Make this slide' on the Deck page, recorded in the document; the 15 ceiling is never passed
        if q["id"] in add:
            continue
        it = next((i for i in items if i["id"] == q["id"]), None)
        if it is None:
            refused.append({**q, "why": NOT_HELD_WHY})
        elif len(story) >= limit:
            refused.append({**q, "title": it["title"], "why": at_limit_why(limit, present.get("limit_source"))})
        else:
            story.insert(_reserve_place(it["slide"], story, built), it["slide"])
            items.remove(it)
            added.append({"id": q["id"], "type": it["type"], "title": it["title"], "by": q["by"], "at": q["at"]})
    taken, kept = [], []
    rids = movable_ids(story)
    for q in moved_out or []:   # deck-lineup-ui: Move out, the person's ask on a presented slide; the reverse of Make this slide
        x = next((y for y in story if rids.get(id(y)) == q["id"]), None)
        if x is None:
            if not any(i["id"] == q["id"] for i in items):   # held already (the deck was built again without it): nothing to say
                kept.append({**q, "why": MOVED_GONE_WHY})
            continue
        stay = stays_why(x, story, core, mandatory or set())
        if stay:
            kept.append({**q, "title": x.get("title") or "", "why": stay})
            continue
        story.remove(x)
        items.append({"id": q["id"], "type": x["type"], "title": x.get("title") or "", "held": "moved_out", "why": RESERVE_WHY["moved_out"],
                      "refs": slide_refs(x), "requirements": list(x.get("requirements") or []), "place": _reserve_place(x, story, built), "slide": x})
        taken.append({"id": q["id"], "type": x["type"], "title": x.get("title") or "", "by": q["by"], "at": q["at"]})
    why = (f"{fixed} slides cannot move (the cover, the story's spine, the slides that alone carry a mandatory requirement, a mandated "
           f"message or a scored criterion's answer, and the routes the brief asks for): more than the {target} the deck aims at, "
           f"within the {limit} it never passes") if fixed > target else None
    past = fixed > limit   # only the person's own beats hold the story past the limit (the trim never moves them)
    if past:
        why = (f"your own storyline beats are always presented: {fixed} slides, past the {limit} this deck otherwise never passes; "
               f"take a beat out at the storyline to bring it back")
    present = {**present, **({"past_limit": "beats"} if past else {}), "target": min(limit, max(target, fixed) + len(added)) if added else target, "presented": len(story),
               "reserved": len(items), **({"why": why} if why else {}), **({"added": added} if added else {}),
               **({"refused": refused} if refused else {}), **({"moved_out": taken} if taken else {}),
               **({"refused_out": kept} if kept else {})}
    if taken:
        present["presented"] = len(story)
    return story, items, present


#: Why a Move out ask was not acted on: the slide is no longer in the deck as it was.
MOVED_GONE_WHY = "No longer in the deck as it was: it was built again and this slide changed."


def movable_ids(story: list) -> dict:
    """``{id(slide): reserve id}`` for the presented story: the id a Move out ask names (reserve_id, a repeat numbered as the reserve numbers
    one), the same on the next build from the same stages."""
    out, seen = {}, {}
    for x in story:
        rid = reserve_id(x)
        seen[rid] = seen.get(rid, 0) + 1
        out[id(x)] = rid if seen[rid] == 1 else f"{rid}-{seen[rid]}"
    return out


def _shown_words(x: dict, keep: dict) -> int:
    """The most words a lean plan leaves on slide ``x`` with block ``keep`` kept: every block but a why or background aside (evidence asides
    may be kept against a hole), and ``keep``."""
    n = 0
    for b in x.get("blocks") or []:
        if b is not keep and b.get("aside") in ("why", "background", "also"):
            continue
        n += len(str(b.get("text") or "").split()) + sum(len(str((i.get("text") if isinstance(i, dict) else i) or "").split()) for i in b.get("items") or [])
    return n


def pin_audience_line(story: list, reqs: list, profile: dict | None = None) -> list:
    """UAT 2026-12-10 (the agency and creative decks' 'reach adults aged 25 to 54' held in the reserve while the presented insight slide
    stated it in an evidence aside the lean plan moved to the notes): an audience requirement no presented slide carries keeps, on screen,
    the presented story slide's own line that cites it and states it (mockup.AUDIENCE_CARRIERS; its numbers and most of its words): the
    line loses its aside mark, so the plan does not move it first. Nothing is written; mockup.carry_audience maps the requirement after the
    plan only when the line is still on the slide. Returns the slide titles whose line was kept."""
    from .mockup import AUDIENCE_CARRIERS, _aud_terms   # noqa: PLC0415
    cut = next((i for i, x in enumerate(story) if x["type"] in ("appendix", "requirement_trace", "appendix_sources")), len(story))
    shown = story[:cut]
    done = []
    for r in reqs or []:
        if r.get("kind") != "audience" or any(r["id"] in (x.get("requirements") or []) for x in shown):
            continue
        nums, words = _aud_terms(r.get("text"))
        cites = {f"req:{r['id']}", *([r["ref"]] if r.get("ref") else [])}
        for x in shown:
            if x["type"] not in AUDIENCE_CARRIERS:
                continue
            b = next((b for b in x.get("blocks") or [] if b.get("aside") and set(b.get("refs") or []) & cites
                      and all(n in _aud_terms(b.get("text"))[0] for n in nums)
                      and (not words or len(words & _aud_terms(b.get("text"))[1]) >= max(1, round(0.6 * len(words))))), None)
            if b is not None and _shown_words(x, b) > spec.lean_budget(x["type"], profile).get("body", 10 ** 6):
                b = None   # kept on screen it would put the slide over its word budget: it stays an aside, the requirement held
            if b is not None:
                b.pop("aside", None)
                b["kept_for"] = r["id"]
                done.append(x["title"])
                break
    return done


def fill_presented(x: dict, fill_on_screen=None, scoring: list | None = None, mandatory: set | None = None) -> bool:
    """Whether a core slide is presented (owner, 2026-12-10: never a bare headline, facts only). A slide with any content is. One that is only
    'to supply' placeholders (_unfilled) is presented, as a 'for you to fill' slide, only when its type is one the deck type always shows
    that way (``fill_on_screen``: an investor deck's founders), it answers a scored criterion (a tender's team criterion) or it alone
    carries a mandatory requirement; otherwise it waits in the reserve and meta.needs_you says what it needs (a credentials deck's team
    and past work with no material)."""
    if not _unfilled(x):
        return True
    if x["type"] in set(fill_on_screen or ()):
        return True
    if any(_answers_criterion(x, c) for c in scoring or []):
        return True
    return bool(set(mandatory or ()) & set(x.get("requirements") or []))


def stays_why(x: dict, story: list, core: set | None, mandatory: set) -> str | None:
    """Why a presented slide cannot be moved out (None when it can): the cover, a slide this deck type always shows, and the only presented
    slide that answers one of the brief's must-haves stay."""
    if x["type"] == "title":
        return "The cover always stays."
    if x["type"] in (core or set()):
        return "This deck type always shows this slide."
    others = {r for y in story if y is not x for r in y.get("requirements") or []}
    if mandatory & set(x.get("requirements") or []) - others:
        return "It is the only slide that answers a must-have in the brief, so it stays."
    return None


#: Why an ask from the Deck page was not built: the reserve no longer holds that slide.
NOT_HELD_WHY = "No longer held back: the deck was built again and this slide changed. Pick it again from Held back if you still want it."


def at_limit_why(limit: int, source: str | None = None) -> str:
    """Why an ask from the Deck page was not built: the presented story is at its limit (spec.PRESENT_CEILING, or a lower one the buyer,
    the brief or a document states, named)."""
    lower = limit < spec.PRESENT_CEILING and source and not str(source).startswith("a deck never")
    if limit >= spec.PRESENT_CEILING:   # UAT RT3: our own ceiling, never 'its limit' (a tender allowing 20 read as if it allowed 15)
        return f"The presented deck keeps to {limit} slides; the rest are in the appendix"
    return f"The deck is at its {limit}-slide limit" + (f" ({source})" if lower else "")


def _criteria_rank(slide_type: str, scoring: list) -> int | None:
    """The index of the first scored criterion (the buyer's order) whose concepts this slide type answers
    (the same reading as criteria_coverage), or None when none does."""
    for i, c in enumerate(scoring):
        for t in [p["text"] for p in c.get("parts") or []] or [c["criterion"]]:
            for pat, homes, _mention, only in spec.CRITERIA_HOME:
                if not re.search(pat, t, re.I):
                    continue
                if slide_type in homes:
                    return i
                if only:
                    break
    return None


def _slide_rank(slide: dict, scoring: list) -> int | None:
    """The index of the scored criterion a slide answers: its own ``criterion`` (a written answer), else the first criterion its
    type answers (_criteria_rank); None when none."""
    if slide.get("criterion"):
        return next((i for i, c in enumerate(scoring) if c.get("criterion") == slide["criterion"]), None)
    return _criteria_rank(slide["type"], scoring)


def _arrange_spine(S: list, profile: dict, supported: set | None, routes: int, messages: list, scoring: list, fmt: str, limit: int | None = None, production: bool = False,
                   mandatory: set | None = None) -> list:
    """Order and filter slides by a profile. Slides of a type outside ``spine`` and ``appendix`` are dropped
    (a requirement that only they answered is then reported by requirement_map, at the profile's level).
    The presented story follows the spine order (a repeated type keeps its built order); the types in
    ``buyer_order`` are put back into their slots in the buyer's order, the scored criterion each answers
    (_criteria_rank); a type answering no criterion keeps its spine slot. Types in ``appendix`` go behind an Appendix divider, as
    do charts and executions a pitch does not present (_shown_charts, _shown_executions) and routes not asked
    for. Format ``full`` presents everything in spine order and then the appendix types, with no divider.
    A stated limit or a sketch's (``limit``) moves the least needed slides behind the divider (_trim). Words are never
    changed and nothing is truncated: a story still over its limit is reported by pitch_length. Where a scored criterion has a written answer
    (a ``criterion_answer`` slide), the slides whose types answer that criterion (_criteria_rank) go behind the divider in a pitch (the answer is the
    criterion's presented slide; spec.ANSWER_KEEPS never move)."""
    spine, appx = profile["spine"], set(profile.get("appendix") or [])
    pitch = fmt == "pitch"
    concept_ok = bool(spec.SHOW_WORK and pitch and _present_mode(profile))   # the concept page: only a type that takes the agency order
    S = [x for x in S if x["type"] in spine or x["type"] in appx or x["type"] == "person_beat"   # a beat the person added is in every type's story
         or (x.get("beat") and x.get("beat_kept"))   # RT1 20: a beat of the person's storyline whose type the spine lacks (a credentials deck's barrier chart)
         or (concept_ok and x["type"] == "concept")]
    keep = {id(x) for x in _shown_charts(S, supported) + _shown_executions(S, messages, production)}
    keep |= {id(x) for x in S if x.get("beat") and x.get("beat_kept")}   # deck-beat-editor: a beat in the person's storyline is presented
    if routes > 1:
        keep |= {id(x) for x in [x for x in S if x["type"] == "territory"][:routes]}
    answered = {x["criterion"] for x in S if x.get("criterion") and x.get("status") != "needs_human"}   # criteria with a written answer: the answer is their presented slide
    replaced = {id(x) for x in S if answered and x["type"] not in spec.ANSWER_KEEPS and not x.get("criterion")
                and (_criteria_rank(x["type"], scoring) is not None) and scoring[_criteria_rank(x["type"], scoring)].get("criterion") in answered}
    back = lambda x: pitch and ((x["type"] in appx and id(x) not in keep) or (x["type"] in ("chart", "execution") and id(x) not in keep) or id(x) in replaced or _is_gap(x))
    story = [x for x in S if not back(x)]
    backup = [x for x in S if back(x)]
    order_appx = list(profile.get("appendix") or [])
    def pos(x):
        """Sort position: the spine slot; an appendix-only type in the full format goes after the spine, in appendix order;
        in a pitch, a kept appendix-only type sits just after the proposition (or at the end). A beat the person added (deck-beat-editor) sits
        after the type's last story beat; _beat_order then puts the beats in the person's order."""
        if x["type"] == "person_beat" or (x.get("beat") and x.get("beat_kept") and x["type"] not in spine):
            return max([spine.index(t) for t in STORY_BEAT_TYPES if t in spine] or [len(spine) - 1]) + 0.6
        if x["type"] in spine:
            return spine.index(x["type"])
        if not pitch:
            return len(spine) + order_appx.index(x["type"])
        return spine.index("proposition") + 0.5 if "proposition" in spine else len(spine)
    story = [x for _, x in sorted(enumerate(story), key=lambda ix: (pos(ix[1]), ix[0]))]
    bo = set(profile.get("buyer_order") or [])
    if bo and scoring:
        slots = [i for i, x in enumerate(story) if x["type"] in bo and _slide_rank(x, scoring) is not None]
        ranked = sorted((story[i] for i in slots), key=lambda x: _slide_rank(x, scoring))   # stable: ties keep spine order
        for i, x in zip(slots, ranked):   # only slides that answer a scored criterion move, and only among their own slots
            story[i] = x
    if pitch and spec.SHOW_WORK and not _person_storyline(S):   # show the work (deck/show_work.py): a work session in agency order; other types keep their spine, and
        from . import show_work   # noqa: PLC0415   their trim never moves the idea or the first two executions and cuts setup slides first
        mode = show_work.present_mode(profile)   # read from the type's spine and appendix, never its id
        if mode:
            size = limit or (profile.get("length") or {}).get("target") or spec.PITCH_TARGET
            story, backup = show_work.agency_story(S, _work_first(S, _shown_executions(S, messages, production)), size, routes, mode=mode)
        else:
            story, backup = _trim(S, story, backup, limit, order=show_work.TRIM_ORDER,
                                  keep=show_work.keep_set(S, _shown_executions(S, messages, production), routes), mandatory=mandatory, messages=messages)
    elif pitch:
        story, backup = _trim(S, story, backup, limit, mandatory=mandatory, messages=messages)
    if not pitch or not backup:
        return story
    divider = _slide("appendix", "Appendix", [{"kind": "text", "text": "Backup for questions: everything this presentation rests on."}], status="from_source")
    return story + [divider] + backup


def _present_mode(profile):
    from . import show_work   # noqa: PLC0415
    return show_work.present_mode(profile)


def _add(deck, sl):  # sl may be None to reserve a number
    """Append a slide with the next id."""
    sid = f"s{len(deck['order']) + 1:02d}"
    deck["slides"][sid] = sl
    deck["order"].append(sid)


def _first_words(text: str, limit: int = 40) -> str:
    """Whole sentences from the start of a text, up to about ``limit`` words."""
    out = []
    for sent in re.split(r"(?<=[.!?])\s+", str(text).strip()):
        if out and len(" ".join(out + [sent]).split()) > limit:
            break
        out.append(sent)
    return " ".join(out)


#: A mandatory that is a clearance gate on a word or claim: a rule for the people making the work (kept in the notes), never copy on a slide.
_CLEARANCE_RULE = re.compile(r"\b(?:only once|until|unless|once)\b[^.]{0,60}\b(?:cleared|clearance|approved|signed off|legal)\b|\blegal has (?:not )?cleared\b", re.I)


#: A mandatory that instructs the agency on its own material rather than asks something of the work the room sees: a phrase it must
#: not use ("Avoid the phrase 'zero waste' in all material"), or the presentation's own form ("Presentation must not exceed 20 slides").
_WORK_FORM = re.compile(r"(?i)\b(?:presentation|response|submission|proposal|deck|slides?|pages?)\b[^.]{0,40}\b(?:must not exceed|not exceed|no more than|"
                        r"limited to|at most|maximum|up to)\b|\b(?:must not exceed|no more than|limited to|at most|maximum of|up to)\s+\d+\s+(?:slides|pages)\b")


def is_work_rule(r: dict) -> bool:
    """UAT G6 106 (a tender printed 'Avoid the phrase 'zero waste' in all material' on its guardrails slide): a mandatory that is the
    brief's instruction to the agency, a banned phrase (_REQ_NEG before a quoted phrase) or the presentation's form (_WORK_FORM)."""
    if (r or {}).get("kind") != "mandatory":
        return False
    text = str(r.get("text") or "")
    banned = any(_REQ_NEG.search(text[:m.start()]) for m in _REQ_QUOTED.finditer(text))
    return banned or bool(_WORK_FORM.search(text))


def as_work_rule(r: dict) -> dict:
    """A work rule (is_work_rule) as the deck keeps it: a rule for the whole deck (kind ``rule``; validate checks its quoted phrase on
    every slide; the coverage says 'rule'), its kind as the brief gave it in ``given_kind``. Any other requirement as it is."""
    return {**r, "kind": "rule", "given_kind": r["kind"]} if is_work_rule(r) else r


def _guardrails(inp, st):
    """What the work must always carry and never do, from the inputs only: the client's mandatories
    and tone (stage a, read from their documents) and the research CLAN's clearance and category-code
    findings (rejected ones excluded). Nothing here comes from outside the brief and the research."""
    reqs = (st.get("a") or {}).get("requirements") or []
    items = [{"text": r["text"], "refs": [r["ref"], "req:" + r["id"]], "basis": "sourced", "work": is_work_rule(r)} for r in reqs if r["kind"] == "mandatory"]
    held = [x for x in items if _CLEARANCE_RULE.search(x["text"]) or x["work"]]   # "Use 'Cornish' only once legal has cleared it", "Avoid the phrase ...": the agency's rule of work, not a line for the room
    for x in items:
        x.pop("work", None)
    items = [x for x in items if x not in held]
    for f in inp.findings.values():
        if f.get("lens") in ("regulation_clearance", "category_codes") and f.get("status") != "rejected":
            items.append({"text": _first_words(f["statement"]), "refs": [f["id"]], "basis": "sourced"})
    tone = next((r for r in reqs if r["kind"] == "tone"), None)
    blocks = [{"kind": "bullets", "title": "What the work must always carry, and never do", "items": items or [{"text": "The brief and research set no rules here: to agree with the client.", "basis": "opinion"}]}]
    if tone:
        blocks.append({"kind": "small", "text": tone["text"], "refs": [tone["ref"], "req:" + tone["id"]]})
    return _slide("guardrails", "What the work must never do", blocks, status="from_source",
                  notes=("Rules we hold, not for the slide: " + " / ".join(x["text"] for x in held)) if held else "")

def coverage_table_by_default(profile: dict | None) -> bool:
    """A type whose requirements are a hard rule (its strict requirement_map is an error: a buyer scores a tender against them) builds the
    coverage table by default; any other deck builds it only when asked (--add-slide COVERAGE_ID). Under the reserve rule the table lists
    only what the presented story answers."""
    return ((profile or {}).get("strict") or {}).get("requirement_map") == "error"


TRACE_TITLE = "Every requirement, and where this deck answers it"
COVERAGE_TITLE = "Your requirements, and where this deck answers them"


def _coverage_id() -> str:
    return reserve_id({"type": "requirement_trace", "title": COVERAGE_TITLE, "role": "coverage"})


#: The id a person asks for the coverage table by (--add-slide; the Deck page reads it from meta.requirement_coverage.table_id).
COVERAGE_ID = _coverage_id()


def requirement_coverage(deck: dict) -> list:
    """Each requirement against the presented story (the reserve rule's coverage, written as data: coverage.json and working_notes.md):
    ``{id, kind, text, status, slides, held_in?}``. status: ``answered`` (a presented slide carries it; ``slides`` their numbers),
    ``rule`` (a rule for the whole deck), ``held`` (only a reserve slide carries it; ``held_in`` those items) or ``unanswered``."""
    from .validate import presented as _presented   # noqa: PLC0415
    pres = _presented(deck)
    num = {sid: i for i, sid in enumerate(deck["order"], 1)}
    out = []
    for rid, r in (deck.get("requirements") or {}).items():
        on = [num[sid] for sid in pres if rid in ((deck["slides"].get(sid) or {}).get("requirements") or [])]
        held = [{"id": it["id"], "title": it.get("title") or ""} for it in deck.get("reserve") or [] if rid in (it.get("requirements") or [])]
        status = "rule" if r.get("kind") == "rule" else "answered" if on else "held" if held else "unanswered"
        out.append({"id": rid, "kind": r.get("kind") or "", "text": str(r.get("text") or ""), "status": status, "slides": on,
                    **({"held_in": held} if held and status == "held" else {})})
    return out


def _needs(deck: dict, kind: str, text: str, **extra) -> None:
    from .pitch_ready import add_needs   # noqa: PLC0415
    add_needs(deck, kind, text, **extra)


def _trace_slide(deck, reqs):
    """Every requirement and the slide numbers that carry it. A requirement no slide carries is never printed as unmapped: under the
    reserve rule the table lists only what the presented story answers (the rest is on meta.needs_you); otherwise validate's
    requirement_map reports it and the cell is left empty."""
    num = {sid: i for i, sid in enumerate(deck["order"], 1)}
    rows = [["Requirement", "Slides"]]
    for r in reqs:
        where = [str(num[sid]) for sid in deck["order"] if deck["slides"][sid] and r["id"] in deck["slides"][sid]["requirements"]]
        rows.append([r["text"], "a rule for the whole deck" if r.get("kind") == "rule" else ", ".join(where)])
    title = COVERAGE_TITLE if isinstance(deck["meta"].get("present"), dict) else TRACE_TITLE
    return _slide("requirement_trace", title, [{"kind": "table", "rows": rows, "small": True, "basis": "meta"}], status="from_source")


#: The most data rows a table block holds besides its header: the deck contract caps ``table.rows`` at 8 (app/templates/deck-maker/schema.json),
#: and the host refuses the whole deck above it (production-spinoff live test 2026-11-22). A longer list runs on over "continued" slides.
TABLE_DATA_ROWS = 7
#: A bullets block's items: the host's schema takes at most 8 (app/templates/deck-maker/schema.json) and refuses the whole deck above it
#: (full-flow UAT 2026-11-23: a brief with 14 open items failed every deck at Check). A longer list goes to the notes or runs on.
LIST_ITEMS = 8


def _more_questions(qs: list[str]) -> str:
    """The questions past the slide's eight, word for word, for its notes (empty when they all fit)."""
    more = qs[LIST_ITEMS:]
    return "" if not more else f"The other {len(more)}:\n" + "\n".join(f"- {q}" for q in more)


def _sources_slides(deck, R):
    """The sources appendix: every source any slide's refs footnote to, numbered as on the slides, TABLE_DATA_ROWS to a slide."""
    keys, labels = [], {}
    for sid in deck["order"]:
        sl = deck["slides"][sid]
        foot = []
        for ref in slide_refs(sl):
            k, lab, url = R.source_key(ref)
            if k == "unknown":
                continue
            if k not in labels:
                keys.append(k)
                labels[k] = lab + (f" {url}" if url else "")
            n = keys.index(k) + 1
            if n not in foot:
                foot.append(n)
        sl["footnotes"] = sorted(foot)
        sl["notes"] = (sl.get("notes", "") + "\n\nEvidence:\n" + "\n".join(R.describe(r) for r in slide_refs(sl))).strip()
    rows = [[f"[{i}]", labels[k]] for i, k in enumerate(keys, 1)]
    if not rows and isinstance((deck.get("meta") or {}).get("present"), dict):   # the reserve rule: a Sources page only when a presented slide carries a footnote
        return []
    parts = [rows[i:i + TABLE_DATA_ROWS] for i in range(0, len(rows), TABLE_DATA_ROWS)] or [[]]
    return [_slide("appendix_sources", "Sources", [{"kind": "table", "rows": [["#", "Source"]] + part, "small": True, "basis": "meta"}], status="from_source")
            for part in parts]


#: The Sources appendix in pages: a page holds about this many lines of SOURCES_LINE_CHARS characters (a 13-row table of long URLs
#: ran off a 16:9 slide at about 33 such lines; 29 fitted).
SOURCES_PAGE_LINES = 22
SOURCES_LINE_CHARS = 90
SOURCES_MORE = "Sources (continued)"


def paginate_sources(deck: dict) -> int:
    """Split a Sources table too long for one slide into pages: the first keeps "Sources", each next page is a "Sources (continued)"
    slide right after it, with the same numbering ([n]) the slides' footnotes use. Run after the last change to the table
    (pitch_ready.refresh_sources) and before the layout plan. Returns how many pages were added (0 when it fits, or was split before)."""
    import math   # noqa: PLC0415
    sids = [x for x in deck["order"] if deck["slides"][x]["type"] == "appendix_sources"]
    if len(sids) != 1:
        return 0
    sl = deck["slides"][sids[0]]
    tb = next((b for b in sl.get("blocks") or [] if b.get("kind") == "table"), None)
    if not tb or len(tb.get("rows") or []) < 3:
        return 0
    head, rows = tb["rows"][0], tb["rows"][1:]
    pages, cur, used = [], [], 0
    for r in rows:
        n = max(1, math.ceil(len(" ".join(str(x) for x in r[1:])) / SOURCES_LINE_CHARS))
        if cur and used + n > SOURCES_PAGE_LINES:
            pages.append(cur)
            cur, used = [], 0
        cur.append(r)
        used += n
    pages.append(cur)
    if len(pages) == 1:
        return 0
    tb["rows"] = [head] + pages[0]
    at = deck["order"].index(sids[0])
    n = 1 + max((int(x[1:]) for x in deck["order"] if re.fullmatch(r"s\d+", x)), default=0)
    for i, page in enumerate(pages[1:], 1):
        sid = f"s{n + i - 1:02d}"
        deck["slides"][sid] = _slide("appendix_sources", SOURCES_MORE, [{**tb, "rows": [head] + page}], status="from_source")
        deck["order"].insert(at + i, sid)
    return len(pages) - 1


def slide_refs(sl) -> list:
    """Every ref on a slide: its claims and its blocks (items, series), in order, unique."""
    out = []
    def add(rs):
        for r in rs or []:
            if r not in out:
                out.append(r)
    for cl in sl.get("claims", []):
        add(cl.get("refs"))
    for bl in sl.get("blocks", []):
        add(bl.get("refs"))
        for it in bl.get("items", []) or []:
            if isinstance(it, dict):
                add(it.get("refs"))
        for s in (bl.get("chart") or {}).get("series", []):
            add([s["ref"]])
    return out


def copy_fields(sl: dict) -> list:
    """(field id, text) for every on-screen field stage e may tighten: block text, list items, key-value
    values, steps, table cells and from/to. Never the title, ad copy, placeholders or agency notes."""
    out = []
    for bi, b in enumerate(sl["blocks"]):
        if b["kind"] in ("copy", "chart") or b.get("human") or b.get("internal"):
            continue
        if str(b.get("text", "")).strip():
            out.append((f"b{bi}", b["text"]))
        for k in ("from", "to"):
            if b.get(k):
                out.append((f"b{bi}.{k}", b[k]))
        for ii, it in enumerate(b.get("items") or []):
            if isinstance(it, dict) and not it.get("human") and it.get("text"):
                out.append((f"b{bi}.i{ii}", it["text"]))
            elif isinstance(it, list) and len(it) == 2:
                out.append((f"b{bi}.i{ii}", it[1]))
        for ri, row in enumerate((b.get("rows") or [])[1:], 1):
            out += [(f"b{bi}.r{ri}.c{ci}", c) for ci, c in enumerate(row) if str(c).strip()]
    return out


def clean_fit(fit: dict | None) -> dict | None:
    """The fit judge's result with every verdict an object holding a text ``title``, ``verdict`` and ``reason``: the judge is a model, and a
    verdict it returned under 'slide' or 'headline', with no title, or not as an object stopped the Copy step (UAT round 4,
    doc-ie-napkin-deck-maker-07c26c27: 'The engine stopped: KeyError: 'title''). A title under another key is read by that key; a verdict
    with no title at all is left out (it can key no slide); a missing verdict is '' (it neither presents nor flags a slide). None stays None."""
    if not isinstance(fit, dict):
        return fit
    out = []
    for v in fit.get("verdicts") or []:
        if not isinstance(v, dict):
            continue
        t = next((v[k] for k in ("title", "slide", "headline") if isinstance(v.get(k), str) and v[k].strip()), None)
        if t is None:
            continue
        rest = {k: x for k, x in v.items() if k not in ("slide", "headline")}
        out.append({**rest, "title": t, "verdict": str(v.get("verdict") or ""), "reason": str(v.get("reason") or "")})
    return {**fit, "verdicts": out}
def _same_point(old: str, new: str) -> bool:
    """True when ``new`` is a tightening of ``old`` (stage e only tightens): most of its content words are ``old``'s."""
    wn, wo = content_words(new), content_words(old)
    return not wn or len(wn & wo) / len(wn) >= 0.5


def apply_copy(deck: dict, edits: list) -> int:
    """Apply stage e's edits (slide title + field id -> text) to the deck; returns how many applied.
    An edit whose slide title or field no longer exists is skipped (stale), never forced."""
    by_title = {deck["slides"][x]["title"]: deck["slides"][x] for x in deck["order"]}
    n = 0
    for e in edits:
        sl = by_title.get(e.get("slide"))
        valid = dict(copy_fields(sl)) if sl else {}
        if not sl or e.get("field") not in valid or not str(e.get("text", "")).strip():
            continue
        if spec.FINISH and not _same_point(valid[e["field"]], e["text"]):
            continue   # finish fixes: the field now holds another point (a block moved or merged since the edit was written): stale, skipped
        m = re.fullmatch(r"b(\d+)(?:\.(from|to)|\.i(\d+)|\.r(\d+)\.c(\d+))?", e["field"])
        b = sl["blocks"][int(m.group(1))]
        if m.group(2):
            b[m.group(2)] = e["text"]
        elif m.group(3):
            it = b["items"][int(m.group(3))]
            if isinstance(it, dict):
                it["text"] = e["text"]
            else:
                it[1] = e["text"]
        elif m.group(4):
            b["rows"][int(m.group(4))][int(m.group(5))] = e["text"]
        else:
            b["text"] = e["text"]
        n += 1
    return n



# ---------------------------------------------------------------- headline narrowing and the red team (DECK-CRAFT-PLAN 4.2)

#: A narrowed or red-team headline may be at most this many words longer than the one it replaces.
HEADLINE_GROWTH = 3


def _retitle(deck: dict, sid: str, new: str, narrowed: bool = False, reason: str = "") -> None:
    """Set a slide's title and keep the fit verdict that was keyed by the old title in step. If the fit result already holds a
    verdict under the NEW title (the judge was run again), that verdict wins and the old one is dropped; otherwise the old verdict
    is re-keyed: a narrowed headline becomes ``narrowed`` (not judged again, validate warns), any other rename keeps its verdict."""
    old = deck["slides"][sid]["title"]
    deck["slides"][sid]["title"] = new
    verdicts = (deck.get("fit") or {}).get("verdicts")
    if not isinstance(verdicts, list):
        return
    if any(v.get("title") == new for v in verdicts):
        verdicts[:] = [v for v in verdicts if v.get("title") != old]
        return
    for v in verdicts:
        if v.get("title") == old:
            v["title"] = new
            if narrowed and v.get("verdict") in ("supported", "partly", "not"):
                v.update(was=v["verdict"], was_reason=v.get("reason", ""), verdict="narrowed", reason=reason, narrowed_from=old)


def _headline_problem(old: str, new, slide_type: str, judged: tuple) -> str:
    """Why a replacement headline is refused, or '' when it is acceptable: it must be non-empty text that differs from the old,
    not be longer by more than HEADLINE_GROWTH words, and carry no number the old headline did not (the numbers_trace guard: a
    narrowed claim keeps its figures and never gains one). Only a judged (claiming) slide type takes a new headline."""
    from .refs import numbers_in
    if slide_type not in judged:
        return "this slide type's headline is not a claim"
    new = str(new or "").strip()
    if not new:
        return "empty headline"
    if new == old:
        return "unchanged"
    if len(new.split()) > len(old.split()) + HEADLINE_GROWTH:
        return "longer than the original"
    extra = numbers_in(new) - numbers_in(old)
    if extra:
        return "adds a number not in the original headline: " + ", ".join(f"{n:g}" for n in sorted(extra))
    return ""


# ---------------------------------------------------------------- the shorten guard (deck-repair-loop)

#: Words that do not count as a slide's own words when the own-words guard compares a rewrite with the base text.
STOP_WORDS = frozenset("a an and are as at be but by for from has have he her his i in is it its of on or our she so that the their them "
                       "then there these they this those to us was we were what when which who will with you your".split())


def content_words(text) -> set:
    """The lower-cased words of a text without the fixed stop words: what the own-words guard compares."""
    return {w for w in re.findall(r"[a-z0-9]+(?:['\u2019][a-z]+)?", str(text or "").lower()) if w not in STOP_WORDS}


#: The words a shortened field may lose (decided by Fable 5.2 for Sai, 18 November 2026; Sai to confirm). Fail closed: every other word survives. Not on the list, on
#: purpose: a, that, which, currently, overall, basically, essentially, quite, and any other punctuation. "in order" goes only when "to" follows; a trailing full stop may go.
DELETABLE = frozenset("the an very really truly highly extremely incredibly actually simply clearly obviously certainly definitely also additionally furthermore moreover indeed".split())
_TOK = re.compile(r"[a-z0-9]+(?:['\u2019][a-z]+)?|[^\sa-z0-9]")


def _toks(text) -> list:
    return _TOK.findall(str(text or "").lower())


def deleted_words(old: str, new: str) -> list | None:
    """The tokens of ``old`` (lower-case words and punctuation marks) that ``new`` lacks, as ``[(position in old, token)]``, when ``new`` is ``old`` with some tokens
    deleted and nothing else (an ordered subsequence); None when ``new`` reorders, adds or changes anything."""
    ot, nt = _toks(old), _toks(new)
    out, j = [], 0
    for i, t in enumerate(ot):
        if j < len(nt) and nt[j] == t:
            j += 1
        else:
            out.append((i, t))
    return out if j == len(nt) else None


def mark_deleted(old: str, new: str) -> str:
    """``old`` with each deleted word in ``[-...-]``, for the approver: what a shortening takes away, highlighted. Empty when ``new`` is not a deletion of ``old``."""
    gone = deleted_words(old, new)
    if gone is None:
        return ""
    drop = {i for i, _ in gone}
    out = ""
    for i, m in enumerate(re.finditer(_TOK.pattern, str(old or ""), flags=re.I)):
        piece = ("[-" + m.group(0) + "-]") if i in drop else m.group(0)
        out += piece if (not out or not (m.group(0)[0].isalnum())) else " " + piece
    return out


def words_problem(old: str, new: str, rule: str = "delete_only", deletable=None) -> str:
    """The word rule of the shorten guard, one place so either policy drops in. ``delete_only`` (the default): ``new`` is an ordered subsequence of the same field's
    BASE words, and only words on the ``deletable`` allow-list (``DELETABLE``; fail closed, a policy may replace it) may go, plus a trailing full stop and "in order"
    before "to"; every other word and every other mark survives. Never a word directly after not, no, never or n't, and never one directly before few or little
    ("not very profitable" does not become "not profitable"; "a few" does not become "few"). ``reuse`` (a switch; never on a client deck): every content word of ``new``
    is a content word of ``old``, in any order. Returns why it is refused, or ''."""
    if rule != "delete_only":
        extra = content_words(new) - content_words(old)
        return ("uses words that are not in the field: " + ", ".join(sorted(extra)[:4])) if extra else ""
    gone = deleted_words(old, new)
    if gone is None:
        return "reorders or adds words: only deleting is allowed"
    allow = DELETABLE if deletable is None else frozenset(deletable)
    ot = _toks(old)
    drop = {i for i, _ in gone}
    bad = []
    for i, t in gone:
        prev, nxt = (ot[i - 1] if i > 0 else ""), (ot[i + 1] if i + 1 < len(ot) else "")
        if prev in ("not", "no", "never") or prev.endswith(("n't", "n\u2019t")):
            bad.append(t)   # a word right after a negation
        elif nxt in ("few", "little"):
            bad.append(t)   # a word right before few or little ("a few")
        elif t == "." and i == len(ot) - 1:
            continue
        elif t in ("in", "order") and ((t == "in" and nxt == "order" and i + 2 < len(ot) and ot[i + 2] == "to" and (i + 1) in drop)
                                        or (t == "order" and prev == "in" and nxt == "to" and (i - 1) in drop)):
            continue
        elif t not in allow:
            bad.append(t)
    return ("deletes words that carry the claim: " + ", ".join(sorted(set(bad))[:4])) if bad else ""


def shorten_problem(old_base: str, new, slide_base_text: str = "", known=frozenset(), guards: tuple = (), max_cut_ratio: float = 0.35,
                    current: str | None = None, is_label: bool = False, word_rule: str = "delete_only", deletable=None) -> str:
    """Why a shortened field is refused, or '' when it is acceptable. ``old_base`` is the field in the BASE deck (never the previous round's).
    The guards (spec.REPAIR_SHORTEN_GUARDS), all on by default: ``label_titles_untouched`` (a title or label is never a field), ``not_longer``
    than the base, at most ``max_cut_ratio`` of the base's characters cut, ``no_new_number``, ``ledger_kept`` (numbers incl. letter-attached ones,
    the word after each number, percent, currency, order, capitalised names, months, years, negations and hedges: ``ledger.tokens``) and
    ``own_words`` (``words_problem``: the words come from the SAME field's base text only, never the rest of the slide and never an internal note;
    ``slide_base_text`` is kept for old callers and ignored). ``refs_kept`` holds by construction (only a field's text is replaced)."""
    from . import ledger
    from .refs import numbers_in
    guards = guards or ("no_new_number", "refs_kept", "not_longer", "label_titles_untouched", "ledger_kept", "own_words")
    new = str(new or "").strip()
    if "label_titles_untouched" in guards and is_label:
        return "a title or label is never edited"
    if not new:
        return "empty"
    if new == str(current if current is not None else old_base).strip():
        return "unchanged"
    if "not_longer" in guards and len(new) > len(old_base.strip()):
        return "longer than the base text"
    if word_rule != "delete_only" and len(new) < (1 - max_cut_ratio) * len(old_base.strip()):   # the allow-list bounds a deletion; a number caps only reuse
        return f"cuts more than {int(max_cut_ratio * 100)} percent of the base text"
    if "no_new_number" in guards and (numbers_in(new) - numbers_in(old_base)):
        return "adds a number the base text did not have"
    known = ledger.known_names([old_base])   # this field's own names only
    if "ledger_kept" in guards and ledger.tokens(new, known) != ledger.tokens(old_base, known):
        return "changes the ledger (a number, the word after it, a name, month, year, negation or hedge, or their order)"
    if "own_words" in guards:
        return words_problem(old_base, new, word_rule, deletable)
    return ""


def _persons_titles(deck: dict) -> set:
    """The headlines that are the person's own words at gate 1 (deck-beat-editor): no later step rewords them."""
    return set(((deck.get("meta") or {}).get("storyline") or {}).get("yours") or [])


def _note(sl: dict, text: str) -> None:
    """Add a line to a slide's speaker notes (once)."""
    if text not in (sl.get("notes") or ""):
        sl["notes"] = ((sl.get("notes") or "").rstrip() + "\n" + text).strip()


def apply_narrowing(deck: dict, narrowed: list) -> dict:
    """Apply stage e's headline rewrites (``[{slide, headline, reason}]``, keyed by the current title). A rewrite is applied only
    to a presented slide of a judged type whose fit verdict is ``not`` or ``partly``, and only if it passes _headline_problem
    (a headline that introduces a number not in the original is rejected and the original stays). Every applied or rejected one
    is recorded in ``deck.meta.narrowing`` with its reason, the slide's verdict is re-keyed by _retitle, and the result is
    ``{applied, rejected}`` counts. With no rewrites the deck is not touched at all."""
    from .stages import JUDGED
    from .validate import presented
    out = {"applied": 0, "rejected": 0}
    if not narrowed:
        return out
    ids = {deck["slides"][x]["title"]: x for x in presented(deck)}
    verdicts = {v.get("title"): v.get("verdict") for v in (deck.get("fit") or {}).get("verdicts", []) if isinstance(v, dict)}
    log = []
    for n in narrowed:
        old, new = str((n or {}).get("slide", "")), str((n or {}).get("headline", "")).strip()
        sid = ids.get(old)
        if not sid:
            problem = "no presented slide has this title (stale)"
        elif old in _persons_titles(deck):
            problem = "the person's own words at gate 1: kept as written; the narrower headline is in the slide's notes"
            _note(deck["slides"][sid], f"Narrower headline suggested by the check (your words are kept): {new.rstrip('.')}. {str(n.get('reason', ''))}".strip())
        elif verdicts.get(old) not in ("not", "partly"):
            problem = "the fit verdict is not 'not' or 'partly'"
        else:
            problem = _headline_problem(old, new, deck["slides"][sid]["type"], JUDGED)
        row = {"slide": old, "from": old, "to": new, "reason": str(n.get("reason", "")), "verdict": verdicts.get(old)}
        if problem:
            out["rejected"] += 1
            log.append({**row, "applied": False, "rejected_because": problem})
            continue
        _retitle(deck, sid, new, narrowed=True, reason=row["reason"])
        ids[new] = ids.pop(old)
        out["applied"] += 1
        log.append({**row, "applied": True})
    deck["meta"]["narrowing"] = log
    return out


def _rt_wording(deck: dict, sid, ch: dict) -> tuple:
    """A red-team wording change: only the headline (title) of a presented slide that is not a placeholder or a human-owned slide,
    of a judged type, through _headline_problem (no new number, not longer, not a quote). Returns (applied, why, from, to)."""
    from .stages import JUDGED
    sl = deck["slides"][sid]
    new = str(ch.get("text") or "").strip()
    if sl["title"] in _persons_titles(deck):
        _note(sl, f"The red team suggests this headline (your words are kept): {new}")
        return False, "the person's own words at gate 1: kept as written", sl["title"], new
    if sl["status"] == "needs_human" or any(b.get("human") or b.get("kind") == "quote" for b in sl["blocks"]):
        return False, "the slide is a placeholder, human-written or a quote: left for the person", sl["title"], new
    bad = _headline_problem(sl["title"], new, sl["type"], JUDGED)
    if bad:
        return False, bad + ": left for the person", sl["title"], new
    old = sl["title"]
    _retitle(deck, sid, new, narrowed=True, reason="reworded by the red team")
    return True, "headline reworded", old, new


def _rt_order(deck: dict, sid, ch: dict, ids: dict) -> tuple:
    """A red-team order change: move a presented slide to sit after another presented slide. The cover and the objective never
    move, and nothing moves out of the presented story. Returns (applied, why, from, to) with positions as 1-based numbers."""
    from .validate import presented
    pres = presented(deck)
    tgt = ids.get(str(ch.get("after") or ""))
    if deck["slides"][sid]["type"] in spec.RED_TEAM_FIXED:
        return False, "the cover and the objective stay where they are: left for the person", None, None
    if deck["slides"][sid]["title"] in set(((deck.get("meta") or {}).get("storyline") or {}).get("beats") or []):
        return False, "the person set the storyline's order at gate 1: left for the person", None, None
    if spec.SHOW_WORK and ((deck.get("meta") or {}).get("show_work") or {}).get("mode"):
        return False, "the presented story keeps the agency order (show the work): left for the person", None, None
    if tgt is None or tgt not in pres or sid not in pres or tgt == sid:
        return False, "the slide to sit after is not a different presented slide: left for the person", None, None
    before = pres.index(sid) + 1
    rest = [x for x in deck["order"] if x != sid]
    deck["order"] = rest[:rest.index(tgt) + 1] + [sid] + rest[rest.index(tgt) + 1:]
    after = presented(deck).index(sid) + 1
    if after == before:
        return False, "already there", before, after
    return True, "slide moved", before, after


def apply_red_team(deck: dict, rt: dict) -> list:
    """Store and, where safe, apply the red team's objections. At most spec.RED_TEAM_MAX are kept, each tied to a slide and one
    change type. At most ONE revision per objection is applied, by code, and only when it is a ``wording`` change (a headline,
    never a number, placeholder or quote, no number added) or an ``order`` change on an existing presented slide; a
    ``placeholder`` or ``ask`` suggestion, and any change that fails its guard, is left for the person. Nothing here adds a
    fact. The objections go to ``deck.meta.red_team`` (shown at Gate 1 and Gate 3); the returned list holds one decision per
    objection, each saying what was done or that it was left for the person (run_deck writes them to report.json)."""
    ids = {sl["title"]: x for x, sl in deck["slides"].items()}
    kept, decisions = [], []
    for i, o in enumerate([o for o in (rt or {}).get("objections") or [] if isinstance(o, dict) and str(o.get("objection", "")).strip()][:spec.RED_TEAM_MAX], 1):
        ch = o.get("change") if isinstance(o.get("change"), dict) else {}
        kind = o.get("kind") if o.get("kind") in spec.RED_TEAM_KINDS else "claim_unsupported"
        ctype = ch.get("type") if ch.get("type") in spec.RED_TEAM_CHANGES else "ask"
        title = str(o.get("slide") or "")
        sid = ids.get(title)
        rec = {"id": f"o{i}", "kind": kind, "objection": str(o["objection"]).strip(), "slide": title, "change": {"type": ctype, **{k: ch[k] for k in ("text", "after", "note") if ch.get(k)}}}
        applied, why, frm, to = False, "left for the person", None, None
        if not sid:
            why = "no slide has this title: left for the person"
        elif ctype == "wording":
            applied, why, frm, to = _rt_wording(deck, sid, ch)
        elif ctype == "order":
            applied, why, frm, to = _rt_order(deck, sid, ch, ids)
        if applied:
            ids = {sl["title"]: x for x, sl in deck["slides"].items()}
        rec.update(applied=applied, outcome="applied" if applied else "left for the person", why=why)
        kept.append(rec)
        decisions.append({"by": "red_team", "objection": rec["id"], "slide": title, "type": ctype, "applied": applied, "why": why,
                          **({"from": frm, "to": to} if applied else {})})
    deck["meta"]["red_team"] = {"objections": kept, "max": spec.RED_TEAM_MAX, "reads": "the finished deck",
                                "shown_at": ["gate_1", "gate_3"], "applied": sum(d["applied"] for d in decisions)}
    return decisions


#: A quoted phrase in a requirement: 'x', "x", ‘x’ or “x”.
_REQ_QUOTED = re.compile(r"(?<!\w)[\"“‘']([^\"“”‘’]{2,60}?)[\"”’'](?!\w)")
#: Words before a quoted phrase that make a requirement ban it ("Avoid the phrase 'zero waste'", "never say 'cheap'").
_REQ_NEG = re.compile(r"(?i)\b(?:never|not|no|don't|do not|avoid|without|ban|bans|banned|exclude|forbid|forbidden|must not|steer clear of)\b[^\"“‘'.;]{0,40}$")
#: What a slide says in place of a banned phrase it would quote (a guardrail, the requirements table, an evidence line).
BANNED_STANDIN = "the banned phrase"


def brief_banned(deck: dict) -> list:
    """UAT 2026-12-10 (a tender printed its banned 'zero waste' on the guardrails slide and the requirements table): the phrases the brief's
    requirements ban, lower case. A ``rule`` bans every phrase it quotes; any other kind (a tender's 'Avoid the phrase ...' arrives as a
    mandatory) bans a phrase it quotes after avoid/never/not/no. 'the Netflix of X' bans 'the netflix of'."""
    out = []
    for r in (deck.get("requirements") or {}).values():
        text = str((r or {}).get("text") or "")
        for m in _REQ_QUOTED.finditer(text):
            if r.get("kind") == "rule" or _REQ_NEG.search(text[:m.start()]):
                core = re.sub(r"\s+(x|y|z)$", "", m.group(1).strip().lower())
                if len(core) >= 3 and core not in out:
                    out.append(core)
    return out


def _scrub_str(s: str, pats: list) -> str:
    for quoted, bare in pats:
        s = quoted.sub(BANNED_STANDIN, s)
        s = bare.sub(BANNED_STANDIN, s)
    return s


def _scrub_obj(o, pats: list):
    if isinstance(o, str):
        return _scrub_str(o, pats)
    if isinstance(o, list):
        return [_scrub_obj(x, pats) for x in o]
    if isinstance(o, dict):
        return {k: (v if k in ("refs", "id", "type", "layout", "requirements", "ref", "src", "asset") else _scrub_obj(v, pats)) for k, v in o.items()}
    return o


def scrub_banned(deck: dict) -> list:
    """A brief's banned phrase never appears on any slide, the appendix and the reserve included, nor in their notes: where a slide quotes
    the rule (the guardrails, the requirements table, an evidence line) it says ``BANNED_STANDIN`` instead ('avoid the banned phrase in all
    material'). Only a quoted mention, or the rule's own sentence, is rewritten; the phrase in the deck's own words is
    left for validate's rule_broken error, never silently reworded. Returns the slide ids changed."""
    banned = brief_banned(deck)
    if not banned:
        return []
    pats = []
    for b in banned:
        ph = re.escape(b).replace(r"\ ", r"\s+")
        pats.append((re.compile(r"(?i)(?:\bthe\s+)?(?:(?:phrase|word|words|term|expression|line)\s+)?[\"“‘']" + ph + r"[\"”’']"),
                     re.compile(r"(?i)(?:\bthe\s+)?(?:phrase|word|term|expression)\s+" + ph + r"\b")))
    changed = []
    slides = [(sid, sl) for sid, sl in (deck.get("slides") or {}).items()]
    slides += [(it["id"], it["slide"]) for it in deck.get("reserve") or [] if isinstance(it, dict) and isinstance(it.get("slide"), dict)]
    for sid, sl in slides:
        new = _scrub_obj(sl, pats)
        if new != sl:
            sl.clear()
            sl.update(new)
            changed.append(sid)
    return changed


#: A figure as written with its unit: '8%', '12 months', '€1.5M', '30 per cent'.
_FIGURE_TOKEN = re.compile(r"[$€£]?\d[\d,.]*(?:\s?(?:%|per\s?cent|[kmbKMB]n?\b|[A-Za-z]+))?")


def cite_stated_figures(deck: dict, inp) -> list:
    """UAT G6 110: the tender idea slide's line 'reports progress against the council's 8% target throughout the 12 months' cited
    nothing, so its figures were 'no source' though the person stated both in the prompt. A slide line that cites nothing and whose every
    figure is stated in the prompt gets the prompt sentences that state them as its refs (the first sentence for each figure): the
    figure is backed by the person's own words and validate still checks it against exactly those sentences. A line with a figure the
    prompt does not state is left as it is (its check stands). Its basis is never changed. Returns the slide ids touched."""
    from .refs import numbers_in   # noqa: PLC0415
    sents = list(enumerate(prompt_sentences(getattr(inp, "prompt_text", "") or ""), 1))
    if not sents:
        return []
    nums_of = [(n, numbers_in(t)) for n, t in sents]

    def stated(tok, n):   # the figure as written with its unit ('8%', '12 months', '€1.5M'), in that prompt sentence
        return re.search(r"(?<![\w.])" + re.escape(tok).replace(r"\ ", r"\s*") + r"(?!\w)", sents[n - 1][1], re.I) is not None

    def refs_for(text):
        text = str(text or "")
        want = {x for x in numbers_in(text) if x not in (0.0, 1.0)}
        if not want:
            return None
        toks = [m.group(0).strip() for m in _FIGURE_TOKEN.finditer(text)]
        out = []
        for x in sorted(want):
            mine = [t for t in toks if x in numbers_in(t)]
            n = next((n for n, ns in nums_of if x in ns and mine and all(stated(t, n) for t in mine)), None)
            if n is None:
                return None   # a figure the prompt does not state, as written: the line keeps its check
            out.append(f"prompt:{n}")
        return sorted(set(out), key=lambda r: int(r[7:]))

    touched = []
    slides = [(sid, deck["slides"][sid]) for sid in deck.get("order") or [] if deck["slides"].get(sid)]
    slides += [(f"reserve:{i}", it.get("slide")) for i, it in enumerate(deck.get("reserve") or []) if isinstance(it.get("slide"), dict)]
    for sid, sl in slides:
        hit = False
        for b in sl.get("blocks") or []:
            if b.get("person") or b.get("human") or b.get("basis") == "meta":
                continue
            if b.get("text") and not b.get("refs") and not b.get("items"):
                r = refs_for(b["text"])
                if r:
                    b["refs"], hit = r, True
            for it in b.get("items") or []:
                if isinstance(it, dict) and it.get("text") and not it.get("refs") and not b.get("refs") and not it.get("human") and not it.get("person"):
                    r = refs_for(it["text"])
                    if r:
                        it["refs"], hit = r, True
        if hit:
            touched.append(sid)
    return touched

