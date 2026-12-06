"""Ideation's board mode (feature ideation-board; contract ``docs/contracts/ideation.md`` §3.1, §4, §5; plan ``docs/ideation/BUILD-PLAN.md``
§7-8): the agents' cards, the themes, and one campaign (a route) per theme.

    from territory import board
    out = board.seed(doc, llm)                                  # five agents at once, 3-5 cards each
    out = board.push(doc, llm, "id_1a2b3c4d", "opposite")       # 2-3 cards built on one (1 for "rival")
    out = board.combine(doc, llm, ["id_..", "id_.."])           # one card with several parents
    out = board.suggest(doc, llm)                               # sources the room's own cards could rest on
    out = board.themes(doc, llm, held)                          # 3-5 themes, every card not held placed in one
    out = board.file(doc, llm, held)                            # unfiled cards into the themes (may add one theme)
    out = board.redesign(doc, llm, "th_..", held)               # a theme's line (and its name, unless a person named it)
    out = board.shape(doc, llm, "th_..")                        # one campaign for one theme

Every function is pure: it reads the document and returns ``{"patch", "decisions", "dropped", "error"}`` and never changes ``doc``.

* ``patch`` is a JSON merge patch on the document (``board.ideas.<id>`` for a new card, leaf paths for a change, ``territories`` whole for a
  new campaign, as the Territories job applies it with ``diff``).
* ``decisions`` holds one record per item made, for the middleware job to turn into CLAN decisions (``kind: edit``,
  ``agent: run_ideation@1/<agent>``): ``{"agent", "action", "targets", "cites", "rationale", "item"}``. Every path the patch writes is named by
  a record's ``targets``. A held path (``held``: the leaf paths whose newest decision is a person's, contract §4) is never written: where the
  agent would put a different value there, the record is ``{"action": "propose", "targets": [path], "proposed_value": ..}`` and the patch
  leaves the path alone.
* ``dropped`` lists model items refused, with why in words. ``error`` is a sentence for a person when nothing could be made (a cap, a
  transport failure, nothing usable), else None.

A request the board cannot take (it holds 150 cards, or 12 themes; an unknown card or theme) raises ``Refused`` (a ``ValueError``) in plain
words, before any model call.

What the model writes: the words (a card's text, a theme's name and line, a route's words), which cards go where, and the cites. What the CODE
does: keeps words within the contract's lengths, refuses internal ids and leaked text, drops an item that cites something not on the board
(a board cite is a source in ``focus.sources`` or an insight in ``focus.insights``), drops duplicates, mints the ids (lowercase hex after
``id_``, ``th_``, ``b_``), keeps the limits, sets ``by``, ``agent``, ``batch``, ``push``, ``parents``, ``state`` and ``at``, and keeps held paths
untouched. A call whose every item was thrown away is asked ONCE more, naming why (``routes.run_heading``'s rule).

No brief linked (no insights and no sources in ``focus``): every prompt is told so in words (``NO_BRIEF``) and every item cites nothing.

``llm`` is ``llm(stage, system, user) -> (obj, usage)``; give it ``Spend.wrap(...)`` so every call is capped and never paid twice. Stages:
``board_seed``, ``board_push``, ``board_combine`` (the idea model), ``board_suggest``, ``board_file`` (Sonnet), ``board_themes``,
``board_redesign``, ``board_shape`` (Opus), plus ``sort`` and ``distance`` (``routes._checks``) after a campaign is shaped.
"""
from __future__ import annotations

import copy
import hashlib
import json
import re
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace

from . import carried, contract, gates, insights, routes
from .llm import prompt
from .routes import _fit

# ---------------------------------------------------------------- the contract's numbers (docs/contracts/ideation.md §3.1)

MAX_IDEAS, MAX_THEMES, MAX_PARENTS, MAX_CITES = 150, 12, 4, 8
TEXT_MAX, INSTRUCTION_MAX, NAME_MAX, LINE_MAX, WHY_MAX = 280, 300, 60, 240, 300
KINDS = ("idea", "question", "line", "reference", "execution")
SEED_AGENTS = ("core", "feel", "opposite", "adjacent", "outside")
AGENTS = (*SEED_AGENTS, "review")
PUSH_KINDS = ("same", "opposite", "next", "rival", "words")
#: "Same way" is the card's own agent (``core`` for a person's card); the rest are fixed (contract §5).
PUSH_AGENT = {"opposite": "opposite", "next": "adjacent", "rival": "review", "words": "core"}
PUSH_COUNT = {"rival": (1, 1)}            # (fewest, most) cards a push makes; the rest make 2-3
PUSH_COUNT_DEFAULT = (2, 3)
SEED_COUNT = (3, 5)
THEMES_COUNT = (3, 5)
#: The agent that records the steps that sort the board rather than write ideas (the contract names the keys, not who does these).
SORTER, BUILDER = "review", "core"
ROOM = {"id": "cr_room", "direction": "yours", "name": "The room", "short": "Room"}

#: What each agent is sent to do: the crew's headings (``routes.CREW``), and the Review agent's challenge.
HEADINGS = {c["direction"]: {"name": c["name"], "go": c["heading"]} for c in routes.CREW}
HEADINGS["review"] = {"name": "The challenger",
                      "go": "Write the rival: the strongest idea that would beat this card in the room. Answer the same job, but place the bet "
                            "somewhere else, so the room learns which bet it believes."}
#: What each push asks, in words the model reads.
PUSH_WORDS = {
    "same": "Build on this card in the same direction: keep its bet and make it sharper, bigger or more concrete.",
    "opposite": "Turn this card the other way: keep the job it does, flip its bet, tone or point of view.",
    "next": "Take this card next door: carry its job into a neighbouring category or device this category does not use.",
    "rival": "Challenge this card: write the one rival idea that would beat it in the room, on a different bet.",
    "words": "Do what the person's words ask with this card.",
}
#: The rationale of a pushed card when the model gave no "why" of its own.
PUSH_DONE = {"same": "Built on the card in the same direction.", "opposite": "Turned the card the other way.",
             "next": "Took the card next door.", "rival": "The rival idea to the card.", "words": "Did what the person asked with the card."}
NO_BRIEF = ("No brief or research is linked to this board. There are no insights and no sources: cite nothing (leave every cites list empty "
            "and give no \"from\"), and work from the room's cards alone.")
#: A placeholder cite handed to ``routes.shape_route`` when a campaign honestly rests on nothing (see ``shape``); never written.
_NO_CITE = "__board_no_cite__"
_BOARD_ID_IN_TEXT = re.compile(r"\b(id|th|b|pp|cr|t)_[0-9a-z]{6,12}\b")


class Refused(ValueError):
    """The board cannot take this request (a limit, an unknown card or theme). The message is a sentence for a person."""


# ---------------------------------------------------------------- ids


_PREFIX = {"idea": "id", "theme": "th", "batch": "b"}


def mint(kind: str, seed: str) -> str:
    """A deterministic board id (``id_``, ``th_``, ``b_`` + 8 lowercase hex) from a seed, as ``contract.mint`` does for Territories' ids:
    a re-run of the same step mints the same id."""
    return f"{_PREFIX[kind]}_{hashlib.sha1(f'board:{kind}:{seed}'.encode()).hexdigest()[:8]}"


def _fresh(kind: str, seed: str, taken: set) -> str | None:
    for n in range(4):
        i = mint(kind, seed if n == 0 else f"{seed}:{n}")
        if i not in taken:
            return i
    return None


# ---------------------------------------------------------------- what the board holds


def _source_index(doc: dict, facts, findings) -> tuple[dict, set]:
    """id -> {text, derived} for what was carried (the brief in ``upstream``, the pins and findings given or in ``projection``, ``finds``),
    and the ids of rejected findings (never citable)."""
    proj = doc.get("projection") if isinstance(doc.get("projection"), dict) else {}
    if facts is None and isinstance(proj.get("pins"), dict):
        facts = list(proj["pins"].values())
    if findings is None and isinstance(proj.get("findings"), dict):
        findings = list(proj["findings"].values())
    inp = carried.engine_input(doc, facts, findings)
    ix = {k: {"text": v["text"], "derived": v["derived"]} for k, v in insights._index(inp).items()}
    for f in doc.get("finds") or []:
        if isinstance(f, dict) and f.get("id"):
            ix[f["id"]] = {"text": str(f.get("text") or ""), "derived": False}
    return ix, set(inp["rejected_findings"])


class Board:
    """The board as the steps read it: the cards, the themes, and what may be cited."""

    def __init__(self, doc: dict, facts=None, findings=None):
        b = doc.get("board") if isinstance(doc.get("board"), dict) else {}
        self.doc = doc
        self.ideas = {k: v for k, v in (b.get("ideas") or {}).items() if isinstance(v, dict)}
        self.themes = {k: v for k, v in (b.get("themes") or {}).items() if isinstance(v, dict)}
        focus = doc.get("focus") if isinstance(doc.get("focus"), dict) else {}
        ix, rejected = _source_index(doc, facts, findings)
        self.ix = ix
        self.insights = [i for i in focus.get("insights") or [] if isinstance(i, dict) and i.get("id")]
        self.insight_ids = {i["id"] for i in self.insights}
        srcs = [s["id"] for s in focus.get("sources") or [] if isinstance(s, dict) and s.get("id") and s.get("in_play", True)
                and s["id"] not in rejected]
        self.source_ids = set(srcs)
        self.sources = [{"id": s, "text": _fit(ix.get(s, {}).get("text"), 400)} for s in dict.fromkeys(srcs)]
        self.known = self.source_ids | self.insight_ids
        self.linked = bool(self.known)

    def live(self) -> dict:
        return {k: v for k, v in self.ideas.items() if v.get("state", "live") == "live"}

    def text_of(self, cite: str) -> str:
        for i in self.insights:
            if i["id"] == cite:
                return str(i.get("text") or "")
        return str(self.ix.get(cite, {}).get("text") or "")

    def base(self) -> dict:
        """What every prompt reads of the brief: the insights and the sources, or the stated condition that none is linked."""
        if not self.linked:
            return {"brief": NO_BRIEF}
        return {"insights": [{"id": i["id"], "kind": i.get("kind"), "text": i.get("text"),
                              "rests_on": [e for e in i.get("evidence") or [] if e in self.source_ids]} for i in self.insights],
                "sources": self.sources}


def _view(cid: str, c: dict, *, ids: bool = True) -> dict:
    """A card as a prompt reads it. ``ids`` False for the cards an agent only has to avoid repeating. A picture card carries its caption: what
    the picture shows, which the agents read in its place."""
    v = {"text": c.get("text"), "kind": c.get("kind"), "by": c.get("agent") if c.get("by") == "agent" else "person"}
    if c.get("caption"):
        v["picture_shows"] = c["caption"]
    if ids:
        v = {"id": cid, **v}
        for k in ("from", "rests_on", "theme"):
            if c.get(k):
                v[k] = c[k]
    return v


def _dump(o) -> str:
    return json.dumps(o, ensure_ascii=False, sort_keys=True)


def _now(at):
    return at or gates.now()


# ---------------------------------------------------------------- checking what the model wrote


def _text_problem(text: str) -> str:
    if insights._ID_IN_TEXT.search(text) or _BOARD_ID_IN_TEXT.search(text):
        return "text names an internal id"
    if contract.lint({"text": text}):
        return "text that is not meant for people"
    return ""


def _cites(B: Board, raw, *, insight_only: bool = False) -> tuple[list[str], list[str]]:
    """(known cites, unknown ones) of a raw cites list, deduplicated, at most MAX_CITES known."""
    vals = [str(c).strip() for c in (raw if isinstance(raw, list) else [raw] if raw else []) if str(c or "").strip()]
    pool = B.insight_ids if insight_only else B.known
    good = [c for c in dict.fromkeys(vals) if c in pool]
    bad = [c for c in dict.fromkeys(vals) if c not in pool]
    return good[:MAX_CITES], bad


def _why(raw, fallback: str) -> str:
    w = _fit((raw or {}).get("why") if isinstance(raw, dict) else "", WHY_MAX)
    return w if w and not _text_problem(w) else fallback


def _card(B: Board, raw, *, agent: str, push: str, ids: set, texts: set, force_kind: str | None = None, need_cite: bool = False,
          parents: list[str] | None = None, instruction: str | None = None, at: str) -> tuple[str | None, dict | None, str]:
    """One raw card -> (id, card of contract §3.1, "") or (None, None, why). ``ids`` and ``texts`` are what is taken already (texts lower case)."""
    if not isinstance(raw, dict):
        return None, None, "not a card"
    text = _fit(raw.get("text"), TEXT_MAX)
    if not text:
        return None, None, "a card needs words"
    why = _text_problem(text)
    if why:
        return None, None, why
    kind = force_kind or (str(raw.get("kind") or "").strip().lower())
    kind = kind if kind in KINDS else "idea"
    frm, bad_from = _cites(B, raw.get("from"), insight_only=True)
    rests, bad = _cites(B, raw.get("rests_on"))
    if B.linked and (bad_from or bad):
        return None, None, "cites something that is not on the board: " + ", ".join([*bad_from, *bad])
    # no brief linked: nothing can be cited, so a cite the model gave anyway is taken off (repaired), never written
    if need_cite and B.linked and not (frm or rests):
        return None, None, "an idea with nothing under it (no insight and no source)"
    if text.lower() in texts:
        return None, None, "duplicate"
    cid = _fresh("idea", f"{agent}:{push}:{text.lower()}", ids)
    if cid is None:
        return None, None, "duplicate"
    c = {"text": text, "kind": kind, "by": "agent", "agent": agent, "push": push, "state": "live", "at": at}
    if frm:
        c["from"] = frm[0]
    if rests:
        c["rests_on"] = rests
    if parents:
        c["parents"] = list(dict.fromkeys(parents))[:MAX_PARENTS]
    if instruction:
        c["instruction"] = instruction
    return cid, c, ""


def _cards(B: Board, obj, n_max: int, **kw) -> tuple[list[tuple[str, dict, str]], list[dict]]:
    """The cards of one reply, shaped (``_card``), at most ``n_max``: ([(id, card, why)], dropped)."""
    ids = set(B.ideas)
    texts = {str(c.get("text") or "").lower() for c in B.ideas.values()}
    out, dropped = [], []
    rows = (obj or {}).get("cards") if isinstance(obj, dict) else None
    for raw in (rows if isinstance(rows, list) else [])[:n_max + 2]:
        cid, c, why = _card(B, raw, ids=ids, texts=texts, **kw)
        if cid is None:
            dropped.append({"text": _fit((raw or {}).get("text") if isinstance(raw, dict) else raw, 60), "reason": why})
        elif len(out) < n_max:
            ids.add(cid)
            texts.add(c["text"].lower())
            out.append((cid, c, _why(raw, "")))
    return out, dropped


def _call_words(e: BaseException, who: str) -> str:
    """A failed call, in words: a cap says its own sentence; a timeout or anything else says who stopped."""
    if e.__class__.__name__ == "CapReached":
        return str(e)[:400]
    if isinstance(e, TimeoutError):
        return f"{who} is taking longer than expected. Try again; nothing is paid twice."
    return f"{who} stopped before it finished. Try again."


def _ask(llm, stage: str, system: str, user_of, shape_of, who: str) -> tuple[list, list, str | None]:
    """One call, shaped by ``shape_of(obj) -> (items, dropped)``. When every item was thrown away, ONE more call naming why (a different
    message, so it is paid for once). Returns (items, dropped, error in words or None). Never raises on a model failure."""
    redo = None
    items, dropped = [], []
    for _ in range(2):
        try:
            obj, _ = llm(stage, system, user_of(redo))
        except BaseException as e:   # noqa: BLE001: a failure is data, said in words
            return items, dropped, _call_words(e, who)
        items, now = shape_of(obj if isinstance(obj, dict) else {})
        dropped += now                # both tries' refusals are kept, for the log
        if items or not now:
            break
        redo = ("Everything you wrote was thrown away: " + "; ".join(sorted({d["reason"] for d in now})) +
                ". Write it again, keeping to the rules and citing only ids from the input.")
    return items, dropped, None


def _result(patch=None, decisions=None, dropped=None, error=None) -> dict:
    return {"patch": patch or {}, "decisions": decisions or [], "dropped": dropped or [], "error": error}


def _record(agent: str, action: str, targets: list[str], cites: list[str], rationale: str, item: str, **extra) -> dict:
    return {"agent": agent, "action": action, "targets": targets, "cites": cites, "rationale": rationale, "item": item, **extra}


def _card_cites(c: dict) -> list[str]:
    return list(dict.fromkeys([*([c["from"]] if c.get("from") else []), *(c.get("rests_on") or [])]))


def _room(B: Board) -> int:
    """How many more cards the board holds; refused when none."""
    if len(B.ideas) >= MAX_IDEAS:
        raise Refused(f"The board holds {MAX_IDEAS} cards, the most it can. Set some aside for good or remove them before asking for more.")
    return MAX_IDEAS - len(B.ideas)


def _batch_id(seed: str, cards: list[tuple[str, dict, str]], taken: set) -> str:
    return _fresh("batch", seed + "|" + "|".join(sorted(cid for cid, _, _ in cards)), taken) or mint("batch", seed + ":" + str(len(taken)))


def _batches(B: Board) -> set:
    return {c.get("batch") for c in B.ideas.values() if c.get("batch")}


# ---------------------------------------------------------------- seed: five agents at once


def _start_from(B: Board, agent: str) -> list[str]:
    """The insights an agent begins from: dealt round the agents (``routes.start_from``), so five agents do not all start on the strongest."""
    return routes.start_from(SimpleNamespace(ticked=B.insights), [{"id": a} for a in SEED_AGENTS], agent)


def seed(doc: dict, llm, agents=None, *, facts=None, findings=None, at: str | None = None) -> dict:
    """The starters: one call per agent (stage ``board_seed``), all at once, 3-5 idea cards each, each citing the insight it grew from
    (``from``) and the sources it rests on (``rests_on``). One batch per agent, ``push: seed``. An agent that fails does not take the others
    with it: what came back is kept and ``error`` says who stopped."""
    B = Board(doc, facts, findings)
    agents = list(dict.fromkeys(agents or SEED_AGENTS))
    unknown = [a for a in agents if a not in SEED_AGENTS]
    if unknown:
        raise Refused("Only the five idea agents write starters: " + ", ".join(SEED_AGENTS) + ".")
    room = _room(B)
    at = _now(at)
    on_board = [_view(k, c, ids=False) for k, c in B.live().items()]
    system = prompt("board_seed")

    def go(a):
        def user_of(redo):
            u = {"agent": a, "heading": HEADINGS[a], "others": [{"agent": o, "go": HEADINGS[o]["go"]} for o in SEED_AGENTS if o != a],
                 "count": f"{SEED_COUNT[0]} to {SEED_COUNT[1]}", "on_the_board": on_board, **B.base()}
            start = _start_from(B, a)
            if start:
                u["start_from"] = start
            if redo:
                u["redo"] = redo
            return _dump(u)
        return _ask(llm, "board_seed", system, user_of,
                    lambda obj: _cards(B, obj, SEED_COUNT[1], agent=a, push="seed", force_kind="idea", need_cite=True, at=at),
                    f"The {HEADINGS[a]['name'].lower()} agent")

    with ThreadPoolExecutor(max_workers=len(agents)) as ex:
        got = list(ex.map(go, agents))
    patch_ideas, decisions, dropped, errors = {}, [], [], []
    ids, texts, batches = set(B.ideas), {str(c.get("text") or "").lower() for c in B.ideas.values()}, _batches(B)
    for a, (items, drops, err) in zip(agents, got):
        dropped += [{**d, "agent": a} for d in drops]
        if err:
            errors.append(err)
        keep = []
        for cid, c, why in items:      # the agents ran at once: a card two agents both wrote is kept once, in agent order
            if cid in ids or c["text"].lower() in texts or room <= 0:
                dropped.append({"text": _fit(c["text"], 60), "reason": "duplicate" if room > 0 else "the board is full", "agent": a})
                continue
            ids.add(cid)
            texts.add(c["text"].lower())
            room -= 1
            keep.append((cid, c, why))
        if not keep:
            continue
        b = _batch_id(f"seed:{a}", keep, batches)
        batches.add(b)
        for cid, c, why in keep:
            patch_ideas[cid] = {**c, "batch": b}
            decisions.append(_record(a, "seed_idea", [f"board.ideas.{cid}"], _card_cites(c),
                                     why or f"A starter on the {HEADINGS[a]['name'].lower()} heading.", cid))
    error = None
    if errors:
        error = " ".join(dict.fromkeys(errors))[:400]
    elif not patch_ideas:
        error = "The agents came back with nothing that held up, so no cards were made. Try again."
    return _result({"board": {"ideas": patch_ideas}} if patch_ideas else {}, decisions, dropped, error)


# ---------------------------------------------------------------- push and combine


def _chain(B: Board, cid: str, depth: int = 12) -> list[dict]:
    """The card's parents, their parents, ... (nearest first, each once, at most ``depth``)."""
    out, seen, queue = [], {cid}, list(B.ideas.get(cid, {}).get("parents") or [])
    while queue and len(out) < depth:
        p = queue.pop(0)
        if p in seen or p not in B.ideas:
            continue
        seen.add(p)
        out.append(_view(p, B.ideas[p]))
        queue += list(B.ideas[p].get("parents") or [])
    return out


def _sources_of(B: Board, cards: list[dict]) -> list[dict]:
    """The insights and sources the given cards rest on, with their words."""
    ids = list(dict.fromkeys(c for card in cards for c in [*([card["from"]] if card.get("from") else []), *(card.get("rests_on") or [])]
                             if c in B.known))
    return [{"id": i, "text": _fit(B.text_of(i), 400)} for i in ids]


def push_agent(card: dict, kind: str) -> str:
    """Who answers a push (contract §5): "same" is the card's own agent (core for a person's card)."""
    if kind == "same":
        return card.get("agent") if card.get("by") == "agent" and card.get("agent") in AGENTS else "core"
    return PUSH_AGENT[kind]


def _instruction(instruction) -> str | None:
    t = _fit(instruction, INSTRUCTION_MAX) if instruction else ""
    return t or None


def push(doc: dict, llm, card: str, kind: str, instruction: str | None = None, *, facts=None, findings=None, at: str | None = None) -> dict:
    """A person asks an agent to build on one card (stage ``board_push``): ``same``, ``opposite``, ``next``, ``rival`` or ``words`` (their own
    words). 2-3 cards (1 for ``rival``), each with ``parents: [card]``, one batch; the person's words are stored on each as ``instruction``."""
    B = Board(doc, facts, findings)
    if kind not in PUSH_KINDS:
        raise Refused("An agent can build on a card the same way, the opposite way, next door, as a challenge, or in your own words.")
    if card not in B.ideas:
        raise Refused("That card is not on the board.")
    words = _instruction(instruction)
    if kind == "words" and not words:
        raise Refused("Say in your own words what the agent should do with this card.")
    room = _room(B)
    at = _now(at)
    c = B.ideas[card]
    agent = push_agent(c, kind)
    lo, hi = PUSH_COUNT.get(kind, PUSH_COUNT_DEFAULT)
    hi = min(hi, room)
    lo = min(lo, hi)
    chain = _chain(B, card)
    others = [_view(k, v, ids=False) for k, v in B.live().items() if k != card]

    def user_of(redo):
        u = {"agent": agent, "heading": HEADINGS[agent], "push": {"kind": kind, "ask": PUSH_WORDS[kind]}, "count": f"{lo} to {hi}" if lo != hi else str(hi),
             "card": _view(card, c), "parents": chain, "card_sources": _sources_of(B, [c, *[B.ideas[p["id"]] for p in chain]]),
             "on_the_board": others, **B.base()}
        if words:
            u["instruction"] = words
        if redo:
            u["redo"] = redo
        return _dump(u)

    items, dropped, err = _ask(llm, "board_push", prompt("board_push"), user_of,
                               lambda obj: _cards(B, obj, hi, agent=agent, push=kind, parents=[card], instruction=words, at=at),
                               f"The {HEADINGS[agent]['name'].lower()} agent")
    if err:
        return _result(dropped=dropped, error=err)
    if not items:
        return _result(dropped=dropped, error="The agent came back with nothing that held up, so no cards were made. Try again.")
    b = _batch_id(f"push:{card}:{kind}", items, _batches(B))
    patch = {cid: {**x, "batch": b} for cid, x, _ in items}
    decisions = [_record(agent, "push_idea", [f"board.ideas.{cid}"], _card_cites(x), why or PUSH_DONE[kind], cid)
                 for cid, x, why in items]
    return _result({"board": {"ideas": patch}}, decisions, dropped)


def combine(doc: dict, llm, cards: list[str], instruction: str | None = None, *, facts=None, findings=None, at: str | None = None) -> dict:
    """The core agent combines 2-4 cards into one (stage ``board_combine``): ``parents`` are the cards, ``push: combine``."""
    B = Board(doc, facts, findings)
    cards = list(dict.fromkeys(cards or []))
    if not 2 <= len(cards) <= MAX_PARENTS:
        raise Refused(f"Pick between 2 and {MAX_PARENTS} cards to combine.")
    missing = [x for x in cards if x not in B.ideas]
    if missing:
        raise Refused("A card you picked is not on the board any more.")
    _room(B)
    at = _now(at)
    words = _instruction(instruction)
    picked = [B.ideas[x] for x in cards]
    others = [_view(k, v, ids=False) for k, v in B.live().items() if k not in cards]

    def user_of(redo):
        u = {"agent": "core", "heading": HEADINGS["core"], "cards": [_view(x, B.ideas[x]) for x in cards], "card_sources": _sources_of(B, picked),
             "on_the_board": others, **B.base()}
        if words:
            u["instruction"] = words
        if redo:
            u["redo"] = redo
        return _dump(u)

    items, dropped, err = _ask(llm, "board_combine", prompt("board_combine"), user_of,
                               lambda obj: _cards(B, {"cards": [obj.get("card")]} if isinstance(obj.get("card"), dict) else obj, 1,
                                                  agent="core", push="combine", parents=cards, instruction=words, at=at),
                               "The core agent")
    if err:
        return _result(dropped=dropped, error=err)
    if not items:
        return _result(dropped=dropped, error="The agent could not combine those cards into one that held up. Try again.")
    cid, c, why = items[0]
    c["batch"] = _batch_id(f"combine:{':'.join(sorted(cards))}", items, _batches(B))
    return _result({"board": {"ideas": {cid: c}}}, [_record("core", "combine_ideas", [f"board.ideas.{cid}"], _card_cites(c),
                                                             why or "Combined the picked cards into one idea.", cid)], dropped)


# ---------------------------------------------------------------- suggest


def suggest(doc: dict, llm, *, held=None, facts=None, findings=None) -> dict:
    """Sources the room's own cards could rest on (stage ``board_suggest``): for every live card a person wrote with no ``rests_on``, a
    ``suggested`` list of board cites nobody has accepted yet. Writes ``suggested`` only, never ``rests_on``; a held ``suggested`` (a person
    ignored one) is left alone. No brief linked, or no such card: no call, nothing written."""
    B = Board(doc, facts, findings)
    held = set(held or ())
    want = {k: v for k, v in B.live().items() if v.get("by") == "person" and not v.get("rests_on")
            and f"board.ideas.{k}.suggested" not in held}
    if not B.linked or not want:
        return _result()

    def user_of(redo):
        u = {"cards": [_view(k, v) for k, v in want.items()], **B.base()}
        if redo:
            u["redo"] = redo
        return _dump(u)

    def shape_of(obj):
        out, dropped, seen = [], [], set()
        for r in obj.get("cards") if isinstance(obj.get("cards"), list) else []:
            cid = str((r or {}).get("id") or "") if isinstance(r, dict) else ""
            if cid not in want or cid in seen:
                dropped.append({"text": _fit(cid, 60), "reason": "not one of the cards asked about"})
                continue
            good, bad = _cites(B, r.get("suggested"))
            if not good:
                dropped.append({"text": _fit(want[cid].get("text"), 60), "reason": "suggested nothing on the board" + (": " + ", ".join(bad) if bad else "")})
                continue
            seen.add(cid)
            out.append((cid, good, _why(r, "These sources say what this card says.")))
        return out, dropped

    items, dropped, err = _ask(llm, "board_suggest", prompt("board_suggest"), user_of, shape_of, "The agent suggesting sources")
    if err:
        return _result(dropped=dropped, error=err)
    patch = {cid: {"suggested": good} for cid, good, _ in items if good != (want[cid].get("suggested") or [])}
    decisions = [_record(SORTER, "suggest_source", [f"board.ideas.{cid}.suggested"], good, why, cid) for cid, good, why in items if cid in patch]
    return _result({"board": {"ideas": patch}} if patch else {}, decisions, dropped)


# ---------------------------------------------------------------- thin areas (ideation-thin-areas)

THIN_GAPS, THIN_CARDS = 3, 2
#: who looks for the thin areas (the job's status); each card is written in its gap's direction, by that direction's agent
THIN_LOOKER = SORTER


def thin(doc: dict, llm, *, facts=None, findings=None, at: str | None = None) -> dict:
    """Where the board is thin, after the themes (stage ``board_thin``, the idea model): at most 3 of the five directions few cards go, and 1-2
    cards in each, written as that direction's agent (``push: thin``), one batch per gap. A card that plainly belongs in a theme is filed there
    (``theme``, not ``placed``: a person's move would hold it); the rest wait in the tray. Asked for, never run on its own."""
    B = Board(doc, facts, findings)
    themes = {k: v for k, v in ((doc.get("board") or {}).get("themes") or {}).items() if isinstance(v, dict)}
    if not themes:
        raise Refused("Find the themes first: the thin areas are what the themes leave out.")
    room = _room(B)
    at = _now(at)
    live = B.live()
    hi = min(THIN_GAPS * THIN_CARDS, room)

    def user_of(redo):
        u = {"directions": [{"key": a, "name": HEADINGS[a]["name"], "go": HEADINGS[a]["go"]} for a in SEED_AGENTS],
             "themes": [{"id": k, "name": v.get("name"), "line": v.get("line"), "cards": [c.get("text") for c in live.values() if c.get("theme") == k]}
                        for k, v in themes.items()],
             "on_the_board": [_view(k, v, ids=False) for k, v in live.items()], **B.base()}
        if redo:
            u["redo"] = redo
        return _dump(u)

    def shape_of(obj):
        out, dropped, ids, texts, seen = [], [], set(B.ideas), {str(c.get("text") or "").lower() for c in B.ideas.values()}, set()
        for g in (obj.get("gaps") if isinstance(obj.get("gaps"), list) else [])[:THIN_GAPS + 1]:
            a = str((g or {}).get("direction") or "") if isinstance(g, dict) else ""
            if a not in SEED_AGENTS or a in seen:
                dropped.append({"text": _fit(a, 40), "reason": "not one of the five directions, or named twice"})
                continue
            seen.add(a)
            for raw in (g.get("cards") if isinstance(g.get("cards"), list) else [])[:THIN_CARDS]:
                cid, c, why = _card(B, raw, agent=a, push="thin", ids=ids, texts=texts, at=at)
                if cid is None:
                    dropped.append({"text": _fit((raw or {}).get("text") if isinstance(raw, dict) else raw, 60), "reason": why, "agent": a})
                    continue
                if len(out) >= hi:
                    dropped.append({"text": _fit(c["text"], 60), "reason": "the board is full", "agent": a})
                    continue
                th = str(raw.get("theme") or "")
                if th in themes:
                    c["theme"] = th
                ids.add(cid)
                texts.add(c["text"].lower())
                out.append((a, cid, c, _why(raw, _why(g, f"The board had little {HEADINGS[a]['name'].lower()}."))))
        return out, dropped

    items, dropped, err = _ask(llm, "board_thin", prompt("board_thin"), user_of, shape_of, "The agent looking for thin areas")
    if err:
        return _result(dropped=dropped, error=err)
    if not items:
        return _result(dropped=dropped, error=None if not dropped else "The agents came back with nothing that held up, so no cards were made. Try again.")
    patch, decisions, batches = {}, [], _batches(B)
    for a in dict.fromkeys(x[0] for x in items):
        mine = [(cid, c, why) for g, cid, c, why in items if g == a]
        b = _batch_id(f"thin:{a}", mine, batches)
        batches.add(b)
        for cid, c, why in mine:
            patch[cid] = {**c, "batch": b}
            decisions.append(_record(a, "thin_idea", [f"board.ideas.{cid}"], _card_cites(c), why, cid))
    return _result({"board": {"ideas": patch}}, decisions, dropped)


# ---------------------------------------------------------------- a picture's caption

CAPTION_TYPES = ("image/png", "image/jpeg", "image/webp", "image/gif")
#: the page shrinks a picture to 1024 px before it sends it; this is room for that, never a full-size photo
CAPTION_MAX_B64 = 2_000_000
CAPTION_MAX = 160


def caption(doc: dict, llm, card: str, image: dict, *, facts=None, findings=None) -> dict:
    """What a picture card shows, in one sentence (stage ``board_caption``), read from the picture the page sends with the request (the host
    keeps the asset; the middleware never fetches it). Written once, into ``board.ideas.<card>.caption``, as the Review agent's decision; a card
    that has one is left alone. The agents that write ideas read the caption in the picture's place (``_view``)."""
    B = Board(doc, facts, findings)
    c = B.live().get(card)
    if not isinstance(c, dict):
        raise Refused("That card is not on the board.")
    if not c.get("picture"):
        raise Refused("That card has no picture to describe.")
    if c.get("caption"):
        return _result()
    mt, data = (image or {}).get("media_type") if isinstance(image, dict) else None, (image or {}).get("data") if isinstance(image, dict) else None
    if mt not in CAPTION_TYPES or not isinstance(data, str) or not data:
        raise Refused("The picture did not come with the request. Add it again.")
    if len(data) > CAPTION_MAX_B64:
        raise Refused("The picture is too large to describe. Add a smaller one.")

    def user_of(redo):
        u = {"card": {"words": c.get("text"), "kind": c.get("kind")},
             "board": [_view(k, v, ids=False) for k, v in B.live().items() if k != card][:40]}
        if redo:
            u["redo"] = redo
        return [{"type": "image", "source": {"type": "base64", "media_type": mt, "data": data}}, {"type": "text", "text": _dump(u)}]

    def shape_of(obj):
        text = " ".join(str(obj.get("caption") or "").split())
        if not text:
            return [], [{"text": "", "reason": "wrote no caption"}]
        if len(text) > CAPTION_MAX:
            return [], [{"text": text[:60], "reason": f"longer than {CAPTION_MAX} characters"}]
        bad = _text_problem(text)
        if bad:
            return [], [{"text": text[:60], "reason": bad}]
        return [(text, _why(obj, "This is what the picture shows."))], []

    items, dropped, err = _ask(llm, "board_caption", prompt("board_caption"), user_of, shape_of, "The Review agent")
    if err or not items:
        return _result(dropped=dropped, error=err or "The Review agent could not describe the picture this time. Try again.")
    text, why = items[0]
    return _result({"board": {"ideas": {card: {"caption": text}}}}, [_record(SORTER, "caption_picture", [f"board.ideas.{card}.caption"], [], why, card)],
                   dropped)


# ---------------------------------------------------------------- themes, file, redesign


def _theme_view(B: Board, tid: str, t: dict, held: set) -> dict:
    v = {"id": tid, "name": t.get("name"), "line": t.get("line") or "", "named_by": t.get("named_by"),
         "cards": [k for k, c in B.live().items() if c.get("theme") == tid]}
    if f"board.themes.{tid}.name" in held:
        v["name_kept"] = True
    return v


def _board_cards(B: Board, held: set, only: dict | None = None) -> list[dict]:
    out = []
    for k, c in (only if only is not None else B.live()).items():
        v = _view(k, c)
        v["material"] = c.get("kind") != "idea"
        if f"board.ideas.{k}.theme" in held:
            v["placed_by_a_person"] = True
        out.append(v)
    return out


def _theme_words(B: Board, raw) -> tuple[dict | None, str]:
    """A raw theme's words -> {name, line, rests_on} or (None, why)."""
    if not isinstance(raw, dict):
        return None, "not a theme"
    name, line = _fit(raw.get("name"), NAME_MAX), _fit(raw.get("line"), LINE_MAX)
    if not name:
        return None, "a theme needs a name"
    for t in (name, line):
        why = _text_problem(t) if t else ""
        if why:
            return None, why
    rests, bad = _cites(B, raw.get("rests_on"))
    if bad and B.linked:
        return None, "cites something that is not on the board: " + ", ".join(bad)
    return {"name": name, "line": line, "rests_on": rests}, ""


class _Writes:
    """Writes to leaf paths, minding ``held``: a held path is never written; a different value for it becomes a proposal record."""

    def __init__(self, held: set):
        self.held, self.patch, self.proposals = held, {}, []

    def set(self, path: str, value, current, *, agent: str, cites: list, rationale: str, item: str) -> bool:
        """Write ``value`` at ``path`` (dotted, under the document) unless it is ``current`` already. True when written."""
        if value == current:
            return False
        if path in self.held:
            self.proposals.append(_record(agent, "propose", [path], cites, rationale, item, proposed_value=value))
            return False
        node = self.patch
        keys = path.split(".")
        for k in keys[:-1]:
            node = node.setdefault(k, {})
        node[keys[-1]] = value
        return True

    def put(self, path: str, value: dict):
        """A new object (a new theme): written whole."""
        node = self.patch
        keys = path.split(".")
        for k in keys[:-1]:
            node = node.setdefault(k, {})
        node[keys[-1]] = value


def _free_orders(B: Board, n: int) -> list[int]:
    used = {t.get("order") for t in B.themes.values()}
    return [o for o in range(MAX_THEMES) if o not in used][:n]


def themes(doc: dict, llm, held, *, facts=None, findings=None) -> dict:
    """Find the themes (stage ``board_themes``): 3-5 themes, each with a name, a line, what it rests on and an order, and every live card
    whose ``theme`` path is not held placed in one. A theme the model says is one already on the board keeps that id (its name and line are
    rewritten only where not held). Where the model would move a held card, the record is a proposal. Cards of kinds other than idea are
    material: they are placed too, but themes are found from the ideas."""
    B = Board(doc, facts, findings)
    held = set(held or ())
    if len(B.themes) >= MAX_THEMES:
        raise Refused(f"The board holds {MAX_THEMES} themes, the most it can. Remove one before finding themes again.")
    live = B.live()
    if not any(c.get("kind") == "idea" for c in live.values()):
        raise Refused("There are no ideas on the board yet to find themes in.")

    def user_of(redo):
        u = {"count": f"{THEMES_COUNT[0]} to {THEMES_COUNT[1]}", "cards": _board_cards(B, held),
             "themes_on_the_board": [_theme_view(B, k, t, held) for k, t in B.themes.items()], **B.base()}
        if redo:
            u["redo"] = redo
        return _dump(u)

    def shape_of(obj):
        out, dropped, names = [], [], set()
        for raw in (obj.get("themes") if isinstance(obj.get("themes"), list) else [])[:THEMES_COUNT[1] + 2]:
            words, why = _theme_words(B, raw)
            if words is None:
                dropped.append({"text": _fit((raw or {}).get("name") if isinstance(raw, dict) else raw, 60), "reason": why})
                continue
            same = str(raw.get("same_as") or raw.get("id") or "")
            if same not in B.themes:   # a new theme named like one on the board is that theme
                same = next((k for k, t in B.themes.items() if str(t.get("name") or "").lower() == words["name"].lower()), "")
            key = same or words["name"].lower()
            if key in names:
                dropped.append({"text": words["name"], "reason": "duplicate"})
                continue
            names.add(key)
            try:
                order = int(raw.get("order"))
            except (TypeError, ValueError):
                order = len(out)
            cards = [str(x) for x in raw.get("cards") or [] if str(x) in live] if isinstance(raw.get("cards"), list) else []
            out.append({**words, "same_as": same, "order": order, "cards": cards, "why": _why(raw, "")})
        if len(out) > THEMES_COUNT[1]:
            dropped += [{"text": t["name"], "reason": "more themes than asked for"} for t in out[THEMES_COUNT[1]:]]
            out = out[:THEMES_COUNT[1]]
        return out, dropped

    items, dropped, err = _ask(llm, "board_themes", prompt("board_themes"), user_of, shape_of, "The agent finding themes")
    if err:
        return _result(dropped=dropped, error=err)
    if not items:
        return _result(dropped=dropped, error="No theme came back that held up, so nothing was changed. Try again.")
    items.sort(key=lambda t: (t["order"], t["name"]))
    new = [t for t in items if not t["same_as"]]
    room = MAX_THEMES - len(B.themes)
    if len(new) > room:
        dropped += [{"text": t["name"], "reason": "the board holds 12 themes"} for t in new[room:]]
        items = [t for t in items if t["same_as"] or t in new[:room]]
    orders = iter(_free_orders(B, len(new)))
    W, decisions, placed = _Writes(held), [], set()
    taken = set(B.themes)
    for t in items:
        tid = t["same_as"]
        cites = t["rests_on"]
        targets = []
        if tid:
            old = B.themes[tid]
            if W.set(f"board.themes.{tid}.name", t["name"], old.get("name"), agent=SORTER, cites=cites,
                     rationale=f"The agent would call this theme “{t['name']}”.", item=tid):
                targets.append(f"board.themes.{tid}.name")
                if f"board.themes.{tid}.named_by" not in held and W.set(f"board.themes.{tid}.named_by", "agent", old.get("named_by"), agent=SORTER,
                                                                         cites=cites, rationale="", item=tid):
                    targets.append(f"board.themes.{tid}.named_by")
            if t["line"] and W.set(f"board.themes.{tid}.line", t["line"], old.get("line") or "", agent=SORTER, cites=cites,
                                   rationale="The agent would describe this theme differently.", item=tid):
                targets.append(f"board.themes.{tid}.line")
        else:
            tid = _fresh("theme", f"{t['name'].lower()}", taken)
            if tid is None:
                dropped.append({"text": t["name"], "reason": "duplicate"})
                continue
            taken.add(tid)
            body = {"name": t["name"], "named_by": "agent", "order": next(orders)}
            if t["line"]:
                body["line"] = t["line"]
            if cites:
                body["rests_on"] = cites
            W.put(f"board.themes.{tid}", body)
            targets.append(f"board.themes.{tid}")
        for cid in t["cards"]:
            if cid in placed:
                continue
            placed.add(cid)
            path = f"board.ideas.{cid}.theme"
            if W.set(path, tid, live[cid].get("theme"), agent=SORTER, cites=cites,
                     rationale=f"The agent would put this card in the theme “{t['name']}”.", item=cid):
                targets.append(path)
        if targets:
            decisions.append(_record(SORTER, "find_theme", targets, cites, t["why"] or f"A theme the cards share: {t['name']}.", tid))
    return _result(W.patch, decisions + W.proposals, dropped)


def file(doc: dict, llm, held, *, facts=None, findings=None) -> dict:
    """Group the new cards (stage ``board_file``): each live card with no theme (and no held ``theme``) into a theme on the board; the agent may
    add at most one theme, never past the limit of 12. Nothing to file: no call."""
    B = Board(doc, facts, findings)
    held = set(held or ())
    todo = {k: c for k, c in B.live().items() if not c.get("theme") and f"board.ideas.{k}.theme" not in held}
    if not todo:
        return _result()
    can_add = len(B.themes) < MAX_THEMES

    def user_of(redo):
        u = {"cards": _board_cards(B, held, todo), "themes_on_the_board": [_theme_view(B, k, t, held) for k, t in B.themes.items()],
             "may_add_a_theme": can_add, **B.base()}
        if redo:
            u["redo"] = redo
        return _dump(u)

    def shape_of(obj):
        out, dropped, seen = [], [], set()
        newt = None
        if can_add and isinstance(obj.get("new_theme"), dict):
            newt, why = _theme_words(B, obj["new_theme"])
            if newt is None:
                dropped.append({"text": _fit(obj["new_theme"].get("name"), 60), "reason": why})
            elif any(str(t.get("name") or "").lower() == newt["name"].lower() for t in B.themes.values()):
                dropped.append({"text": newt["name"], "reason": "a theme with that name is on the board"})
                newt = None
            else:
                newt["why"] = _why(obj["new_theme"], "")
        for r in obj.get("filed") if isinstance(obj.get("filed"), list) else []:
            cid, th = (str(r.get("card") or ""), str(r.get("theme") or "")) if isinstance(r, dict) else ("", "")
            if cid not in todo or cid in seen:
                dropped.append({"text": _fit(cid, 60), "reason": "not one of the cards to file"})
            elif th == "new" and newt is None:
                dropped.append({"text": _fit(todo[cid].get("text"), 60), "reason": "filed into a new theme that was not made"})
            elif th != "new" and th not in B.themes:
                dropped.append({"text": _fit(todo[cid].get("text"), 60), "reason": "filed into a theme that is not on the board"})
            else:
                seen.add(cid)
                out.append((cid, th, _why(r, "")))
        return ([("new_theme", newt)] if newt and any(th == "new" for _, th, _ in out) else []) + out, dropped

    items, dropped, err = _ask(llm, "board_file", prompt("board_file"), user_of, shape_of, "The agent filing cards")
    if err:
        return _result(dropped=dropped, error=err)
    W, decisions = _Writes(held), []
    new_id, newt = None, None
    if items and items[0][0] == "new_theme":
        newt = items.pop(0)[1]
        new_id = _fresh("theme", newt["name"].lower(), set(B.themes))
        body = {"name": newt["name"], "named_by": "agent", "order": _free_orders(B, 1)[0]}
        if newt["line"]:
            body["line"] = newt["line"]
        if newt["rests_on"]:
            body["rests_on"] = newt["rests_on"]
        W.put(f"board.themes.{new_id}", body)
        decisions.append(_record(SORTER, "find_theme", [f"board.themes.{new_id}"], newt["rests_on"],
                                 newt["why"] or f"New cards did not fit the themes on the board, so a theme was added: {newt['name']}.", new_id))
    for cid, th, why in items:
        tid = new_id if th == "new" else th
        name, cites = (newt["name"], newt["rests_on"]) if th == "new" else (B.themes[tid].get("name"), B.themes[tid].get("rests_on") or [])
        if W.set(f"board.ideas.{cid}.theme", tid, None, agent=SORTER, cites=cites, rationale="", item=cid):
            decisions.append(_record(SORTER, "file_idea", [f"board.ideas.{cid}.theme"], list(cites), why or f"This card belongs with “{name}”.", cid))
    if not decisions and todo:
        return _result(dropped=dropped, error="No card could be filed into a theme. Try again.")
    return _result(W.patch, decisions + W.proposals, dropped)


def redesign(doc: dict, llm, theme_id: str, held, *, facts=None, findings=None) -> dict:
    """Redesign one theme from the cards in it now (stage ``board_redesign``): a new line, and a new name unless a person named it
    (``board.themes.<id>.name`` held: the new name is a proposal). What it replaced is kept in ``was`` for undo."""
    B = Board(doc, facts, findings)
    held = set(held or ())
    if theme_id not in B.themes:
        raise Refused("That theme is not on the board.")
    t = B.themes[theme_id]
    cards = {k: c for k, c in B.live().items() if c.get("theme") == theme_id}
    name_held = f"board.themes.{theme_id}.name" in held

    def user_of(redo):
        u = {"theme": {"name": t.get("name"), "line": t.get("line") or "", "rests_on": t.get("rests_on") or []}, "keep_the_name": name_held,
             "cards": _board_cards(B, held, cards), "other_themes": [{"name": o.get("name"), "line": o.get("line") or ""}
                                                                      for k, o in B.themes.items() if k != theme_id], **B.base()}
        if redo:
            u["redo"] = redo
        return _dump(u)

    def shape_of(obj):
        raw = obj.get("theme") if isinstance(obj.get("theme"), dict) else obj
        raw = {**raw, "name": raw.get("name") or (t.get("name") if name_held else "")}
        words, why = _theme_words(B, raw)
        if words is None:
            return [], [{"text": _fit(raw.get("name"), 60), "reason": why}]
        if not words["line"]:
            return [], [{"text": words["name"], "reason": "a redesign needs a line"}]
        return [(words, _why(raw, ""))], []

    items, dropped, err = _ask(llm, "board_redesign", prompt("board_redesign"), user_of, shape_of, "The agent redesigning the theme")
    if err:
        return _result(dropped=dropped, error=err)
    if not items:
        return _result(dropped=dropped, error="The redesign did not hold up, so the theme is as it was. Try again.")
    words, why = items[0]
    W = _Writes(held)
    cites = t.get("rests_on") or []
    targets = []
    if W.set(f"board.themes.{theme_id}.line", words["line"], t.get("line") or "", agent=SORTER, cites=cites,
             rationale="The agent would describe this theme differently.", item=theme_id):
        targets.append(f"board.themes.{theme_id}.line")
    if W.set(f"board.themes.{theme_id}.name", words["name"], t.get("name"), agent=SORTER, cites=cites,
             rationale=f"The agent would call this theme “{words['name']}”.", item=theme_id):
        targets.append(f"board.themes.{theme_id}.name")
        if f"board.themes.{theme_id}.named_by" not in held and W.set(f"board.themes.{theme_id}.named_by", "agent", t.get("named_by"),
                                                                     agent=SORTER, cites=cites, rationale="", item=theme_id):
            targets.append(f"board.themes.{theme_id}.named_by")
    if targets and W.set(f"board.themes.{theme_id}.was", {"name": t.get("name") or "", "line": t.get("line") or ""}, t.get("was"), agent=SORTER,
                         cites=cites, rationale="What the redesign replaced, for undo.", item=theme_id):
        targets.append(f"board.themes.{theme_id}.was")
    decisions = [_record(SORTER, "redesign_theme", targets, list(cites), why or "Redesigned from the cards in the theme now.", theme_id)] if targets else []
    return _result(W.patch, decisions + W.proposals, dropped)


# ---------------------------------------------------------------- shape: one campaign per theme


class _ShapeCtx:
    """The little of ``routes.Ctx`` that ``routes.shape_route`` and ``routes._checks`` (sort and distance, no kill) read, built from the board:
    ``ticked`` is empty (insight cites are expanded here, against what is on the board), ``ix`` holds the sources in ``focus.sources``,
    ``core`` is what ``distance`` measures from (the brief's core, else the insights, else the board's themes)."""

    def __init__(self, B: Board):
        self.ticked = []
        self.ix = {s: {"text": B.text_of(s), "derived": bool(B.ix.get(s, {}).get("derived")), "sources": {s}} for s in B.source_ids}
        self.ix[_NO_CITE] = {"text": "", "derived": False, "sources": set()}
        core = {s: B.text_of(s) for s in (f"brief:{k}" for k in routes.CORE_FIELDS) if s in B.source_ids and B.text_of(s)}
        self.core = core or ({"insights": [i.get("text") for i in B.insights]} if B.insights else
                             {"themes": [f"{t.get('name')}: {t.get('line') or ''}".strip(": ") for t in B.themes.values()]})

    def derived(self, cites) -> bool:
        return any(self.ix[c]["derived"] for c in cites if c in self.ix)


def _expand(B: Board, cites) -> list[str]:
    """Board cites -> route cites: an insight becomes the sources it rests on (those on the board); a source stays; anything else stays as
    given, so ``shape_route`` refuses it."""
    out = []
    for c in cites if isinstance(cites, list) else []:
        c = str(c)
        if c in B.insight_ids:
            out += [e for i in B.insights if i["id"] == c for e in i.get("evidence") or [] if e in B.source_ids]
        else:
            out.append(c)
    return list(dict.fromkeys(out))


def shape(doc: dict, llm, theme_id: str, *, facts=None, findings=None) -> dict:
    """Build one theme into a campaign (stage ``board_shape``): one route of Territories' shape through ``routes.shape_route`` (crew
    ``cr_room``, ``origin: {kind: board, theme}``, ``state: found``), then the existing sort and distance checks (``routes._checks`` without
    the kill check; ``routes._apply`` sets tier, distance and band). The patch is ``territories`` whole, with the new route last."""
    B = Board(doc, facts, findings)
    if theme_id not in B.themes:
        raise Refused("That theme is not on the board.")
    t = B.themes[theme_id]
    live = B.live()
    cards = {k: c for k, c in live.items() if c.get("theme") == theme_id}
    if not cards:
        raise Refused("That theme has no cards in it to build a campaign from.")
    ts = [x for x in doc.get("territories") or [] if isinstance(x, dict)]
    if len(ts) >= contract.limit("territories"):
        raise Refused("This board holds as many campaigns as it can. Remove one before building another.")
    ctx = _ShapeCtx(B)
    theme_cites = _expand(B, t.get("rests_on") or [])
    taken = {x.get("id") for x in ts}
    origin = {"kind": "board", "theme": theme_id}

    def user_of(redo):
        u = {"theme": {"name": t.get("name"), "line": t.get("line") or "", "rests_on": t.get("rests_on") or []},
             "cards": [_view(k, c) for k, c in cards.items() if c.get("kind") == "idea"],
             "material": [_view(k, c) for k, c in cards.items() if c.get("kind") != "idea"],
             "other_themes": [{"name": o.get("name"), "line": o.get("line") or ""} for k, o in B.themes.items() if k != theme_id],
             "other_campaigns": [{"name": x.get("name"), "thought": x.get("thought")} for x in routes._live([x for x in ts if "status" in x])],
             **B.base()}
        if redo:
            u["redo"] = redo
        return _dump(u)

    def shape_of(obj):
        raw = obj.get("route") if isinstance(obj.get("route"), dict) else None
        if raw is None:
            return [], [{"text": "", "reason": "not a route"}]
        cites = _expand(B, raw.get("cites")) if B.linked else []
        cites = cites or theme_cites or [_NO_CITE]       # nothing cited: the theme's own sources; no brief at all: nothing (see _NO_CITE)
        r, why = routes.shape_route({**raw, "cites": cites}, ROOM, ctx, origin, taken)
        if r is None:
            return [], [{"text": _fit(raw.get("name"), 60), "reason": why}]
        r["evidence"] = [c for c in r["evidence"] if c != _NO_CITE]
        theme_chip = _fit(t.get("name"), contract.limit("territory", "theme", what="maxLength"))
        if theme_chip:
            r["theme"] = theme_chip
        return [(r, _why(raw, ""))], []

    items, dropped, err = _ask(llm, "board_shape", prompt("board_shape"), user_of, shape_of, "The agent building the campaign")
    if err:
        return _result(dropped=dropped, error=err)
    if not items:
        return _result(dropped=dropped, error="The campaign for this theme did not hold up, so none was made. Try again.")
    r, why = items[0]
    try:
        res = routes._checks(llm, ctx, [r], [ROOM], context=routes._live([x for x in ts if "status" in x and "tier" in x]), kill=False)
    except BaseException as e:   # noqa: BLE001
        return _result(dropped=dropped, error=_call_words(e, "The checks on the campaign"))
    r = routes._apply(r, res)
    return _result({"territories": [*ts, r]}, [_record(BUILDER, "build_campaign", [f"territories[{r['id']}]"], list(r["evidence"]),
                                                       why or f"The campaign built from the theme “{t.get('name')}”.", r["id"])], dropped)


# ---------------------------------------------------------------- what a campaign was built from (develop reads it on a board)


def built_from(doc: dict, *, facts=None, findings=None) -> dict:
    """theme id -> what a campaign built from that theme was built from, in words and without ids: the theme's ``name`` and ``line``, its live
    ``cards`` (their text), the ``insights`` those cards come ``from`` or rest on (and the theme rests on), and the ``sources`` (in
    ``focus.sources``) they cite. ``world.develop`` sends it with a board route to the world writer and the checks: on a board nothing is
    ticked, so ``routes.Ctx`` alone would give the writer no insight at all."""
    B = Board(doc, facts, findings)
    live = B.live()
    order = {i["id"]: n for n, i in enumerate(B.insights)}
    out = {}
    for tid, t in B.themes.items():
        cards = [c for c in live.values() if c.get("theme") == tid]
        cites = list(dict.fromkeys([*(t.get("rests_on") or []), *(x for c in cards for x in _card_cites(c))]))
        ins = sorted((x for x in cites if x in B.insight_ids), key=lambda x: order[x])
        srcs = [x for x in cites if x in B.source_ids]
        out[tid] = {"theme": t.get("name") or "", "line": t.get("line") or "",
                    "cards": [_fit(c.get("text"), TEXT_MAX) for c in cards if c.get("text")],
                    "insights": [_fit(B.text_of(i), 300) for i in ins if B.text_of(i)],
                    "sources": [_fit(B.text_of(s), 400) for s in srcs if B.text_of(s)]}
    return out


# ---------------------------------------------------------------- the insights found again: the board's links kept whole


def _norm(text) -> str:
    """An insight's words compared as words: case, punctuation and spacing do not make a different insight."""
    return " ".join(re.sub(r"[^\w\s]", " ", str(text or "").lower()).split())


#: The leaves of a card that may name an insight, and of a theme.
_CARD_LEAVES, _THEME_LEAVES = ("from", "rests_on", "suggested"), ("rests_on",)


def relink(doc: dict, old_insights, held=()) -> dict:
    """After the insights are found again (a brief changed, ``insights`` re-run), ``focus.insights`` holds the new set and the board may name an
    insight that is gone. This keeps every board link whole without writing a held path, as a result of ``{"patch", "decisions", ...}``:

    1. A new insight whose words (``_norm``) are an old insight's takes the old id, so what came from it still does.
    2. An old insight still named on the board, and gone from the new set:
       * where an agent's card (or a theme) names it at a path nobody holds, the link is taken off: ``from`` is cleared, the id is dropped
         from ``rests_on`` / ``suggested`` (a list left empty goes). One ``relink_insight`` record per card or theme, naming the leaves.
       * where a person's card names it, or the path is held, nothing is written there: the old insight is KEPT in ``focus.insights`` after the
         new ones (its evidence narrowed to the sources in play now), with one ``keep_insight`` record saying why.
    3. Never past the schema's limit: new insights nothing names are dropped from the end to make room (what is kept is all old insights, so
       it always fits in the 25 the old set fitted in).

    ``held``: the leaf paths a person holds (``board.ideas.<id>.from`` ...). The patch is ``focus.insights`` whole when it changed, and leaf
    paths on the board."""
    held = set(held or ())
    focus = doc.get("focus") if isinstance(doc.get("focus"), dict) else {}
    new = [copy.deepcopy(i) for i in focus.get("insights") or [] if isinstance(i, dict) and i.get("id")]
    old = [i for i in old_insights or [] if isinstance(i, dict) and i.get("id")]
    old_by_text = {}
    for o in old:
        old_by_text.setdefault(_norm(o.get("text")), o)
    ids = {i["id"] for i in new}
    for i in new:                                       # 1. same words, same id
        o = old_by_text.get(_norm(i.get("text")))
        if o and o["id"] != i["id"] and o["id"] not in ids:
            ids.discard(i["id"])
            i["id"] = o["id"]
            ids.add(i["id"])
    gone = {o["id"] for o in old} - ids
    b = doc.get("board") if isinstance(doc.get("board"), dict) else {}
    ideas = {k: v for k, v in (b.get("ideas") or {}).items() if isinstance(v, dict)}
    themes_ = {k: v for k, v in (b.get("themes") or {}).items() if isinstance(v, dict)}
    W, decisions, keep, why_kept = _Writes(set()), [], [], {}

    def leaves(base: str, item: dict, names, person: bool, label: str):
        targets, left = [], []
        for leaf in names:
            v = item.get(leaf)
            vals = [v] if leaf == "from" and v else (list(v) if isinstance(v, list) else [])
            bad = [x for x in vals if x in gone]
            if not bad:
                left += [x for x in vals if x not in gone]
                continue
            path = f"{base}.{leaf}"
            if person or path in held:                  # a person's: never written; the insight it names stays on the board
                for x in bad:
                    if x not in keep:
                        keep.append(x)
                    why_kept.setdefault(x, label)
                left += vals
                continue
            rest = [x for x in vals if x not in gone]
            W.set(path, (rest or None) if leaf != "from" else None, v, agent="insights", cites=[], rationale="", item=base)
            targets.append(path)
            left += rest
        return targets, left

    for cid, c in ideas.items():
        targets, left = leaves(f"board.ideas.{cid}", c, _CARD_LEAVES, c.get("by") == "person", "a person's card")
        if targets:
            decisions.append(_record("insights", "relink_insight", targets, list(dict.fromkeys(left)),
                                     "The insights were found again and the one this card named is no longer among them, so the link was taken off.",
                                     cid))
    for tid, t in themes_.items():
        targets, left = leaves(f"board.themes.{tid}", t, _THEME_LEAVES, False, "a theme a person holds")
        if targets:
            decisions.append(_record("insights", "relink_insight", targets, list(dict.fromkeys(left)),
                                     "The insights were found again and one this theme rested on is no longer among them, so the link was taken off.",
                                     tid))
    in_play = {s["id"] for s in focus.get("sources") or [] if isinstance(s, dict) and s.get("id")}
    kept = []
    for o in old:
        if o["id"] in keep:
            k = copy.deepcopy(o)
            k["evidence"] = [e for e in k.get("evidence") or [] if e in in_play]
            kept.append(k)
            decisions.append(_record("insights", "keep_insight", [f"focus.insights[{o['id']}]"], k["evidence"],
                                     f"Kept from the insights found before: {why_kept[o['id']]} still names it, and only a person changes that.",
                                     o["id"]))
    named = {x for v in ideas.values() for leaf in _CARD_LEAVES for x in ([v.get(leaf)] if leaf == "from" else v.get(leaf) or [])}
    named |= {x for v in themes_.values() for x in v.get("rests_on") or []}
    room = contract.limit("focus", "insights", board=True)
    while len(new) + len(kept) > room:                  # 3. room for what is kept: drop new insights nothing names, from the end
        drop = next((n for n in range(len(new) - 1, -1, -1) if new[n]["id"] not in named), None)
        if drop is None:
            break
        new.pop(drop)
    final = new + kept
    patch = W.patch
    if final != (focus.get("insights") or []):
        patch = {**patch, "focus": {"insights": final}}
    return _result(patch, decisions)
