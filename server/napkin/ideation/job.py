"""run_ideation@1: one step of an Ideation board, in this process (docs/contracts/ideation.md §4-6, middleware-api.md §13a).

The Territories job (``territories/job.py``) with the board's rules on top:

* **One decision per item.** A step hands back the board engine's records (``engine/territory/board.py``: ``{agent, action, targets, cites,
  rationale, item, proposed_value?}``) and each becomes one CLAN decision: ``kind: edit``, ``agent: <handler>/<agent key>``, the record's
  action, its targets as ``<doc>#<path>``, its cites, reasoning through ``reasoning.make``; a proposal carries ``proposed_value``. What the
  Territories machinery writes beside the board (a route developed, an insight found, an ask opened, a route greenlit) is named the same way,
  one decision per route, insight or member (``machinery``); the run's own state (gate, stage) is one decision on ``run.*``; the ledger's
  entries are the history's, as in Territories. There is no decision for the step as a whole.
* **A path no decision names is refused** (Brief's rule, docs/contracts/ideation.md §4): ``_take_decisions`` raises ``Unnamed`` and the
  job fails with nothing written. A board path counts as named only by a target at or above it (a card's decision names its leaves); a member
  the engine writes whole (``territories``, ``focus``) is named by a target on one of its items.
* **Leaf paths.** The patch's paths, and so the read-set the host judges a stale write by, are the board's leaves: ``board.ideas.<id>`` for a
  new card, ``board.ideas.<id>.theme`` for a change. A card typed while a step runs is neither lost nor contested.
* **Status** (§6): ``view()`` adds ``agent`` (the key at work) and ``reading`` (a short phrase: the card, "the 6 insights", the theme).
"""
from __future__ import annotations

import copy
import re

from .. import reasoning as rsn
from ..brief.job import Chunk
from ..doc import apply_patch, decision, get_dotted
from ..held import dotted, normalise, under
from ..territories import job as tjob
from ..territories.job import TerritoriesJob
from ..util import uid

#: The steps whose writes are a person's own move, recorded by the job (the Territories quick moves keep their names as actions).
WORDS = {
    "seed_idea": "Wrote a starter card.", "push_idea": "Built a card on the one the room asked about.",
    "combine_ideas": "Combined the picked cards into one.", "suggest_source": "Suggested sources a card could rest on.",
    "find_theme": "Found a theme the cards share.", "file_idea": "Filed a card into a theme.", "redesign_theme": "Redesigned a theme.",
    "build_campaign": "Built a campaign from a theme.", "remove_campaign": "Took off a campaign whose theme is gone or empty.",
    "recheck_route": "Checked a campaign against the brief again, as its words stand.", "propose": "Proposed a change to something a person set, for them to accept or ignore.",
    "find_insight": "Found an insight in the brief and the research.", "mark_sources": "Put every source the agents may quote in play.",
    "develop_campaign": "Developed a campaign into a world, with its checks and the blind judge's rank.",
    "relink_insight": "Took off a link to an insight that is no longer among the insights found.",
    "keep_insight": "Kept an insight a person's card still names, after the insights were found again.",
    "caption_picture": "Said what a picture on the board shows, for the agents to read in its place.",
    "thin_idea": "Wrote a card where the board was thin, after the themes were found.",
}
#: The machinery's action per step, for what it writes beside the board.
STEP_ACTION = {"insights": "find_insight", "seed_ideas": "find_insight", "build_campaigns": "develop_campaign", "more": "write_more",
               "push": "push_world", "rerank_routes": "rerank_routes", "recheck": "recheck_route"}
#: Members written as lists of items, and the key of an item.
ITEM_KEY = {"territories": "id", "asks": "id", "notes": "id", "sends": "id", "lookups": "id", "finds": "id", "greenlit": "territory_id"}


class Unnamed(Exception):
    """A step's patch writes a path no decision names (docs/contracts/ideation.md §4). Nothing is written."""


def clip(text, n: int = 60) -> str:
    s = re.sub(r"\s+", " ", str(text or "")).strip()
    return s if len(s) <= n else s[:n - 1].rstrip() + "…"


def covered(path: str, targets) -> bool:
    """Is ``path`` (dotted) named by one of ``targets`` (dotted)? A board path: by a target at or above it. Any other: also by a target under
    it (a member written whole, named item by item)."""
    if path.startswith("board."):
        return any(under(path, t) for t in targets)
    return any(under(path, t) or under(t, path) for t in targets)


def _items(v, key: str) -> dict:
    return {x.get(key): x for x in v if isinstance(x, dict) and x.get(key)} if isinstance(v, list) else {}


def machinery(old: dict, new: dict, paths: list[str], named: set, step: str) -> list[dict]:
    """Records, in the board engine's shape, for what the Territories machinery wrote beside the board and no engine record names: one per route
    (``territories[<id>]``), per insight (``focus.insights[<id>]``), and one per other member item or key. ``named``: dotted targets already
    named. The run's own keys are not here (see ``run_record``); nor is the board (only the board engine names the board)."""
    out = []
    action = STEP_ACTION.get(step, step)

    def add(targets, agent="engine", act=None, cites=(), rationale=""):
        targets = [t for t in targets if dotted(t) not in named]
        if targets:
            out.append({"agent": agent, "action": act or action, "targets": targets, "cites": list(cites), "rationale": rationale, "item": targets[0]})
            named.update(dotted(t) for t in targets)

    for p in paths:
        top = p.split(".")[0]
        if top in ("board", "run"):
            continue
        if top in ITEM_KEY:
            a, b = _items(old.get(top), ITEM_KEY[top]), _items(new.get(top), ITEM_KEY[top])
            for i in sorted(set(a) | set(b)):
                if a.get(i) != b.get(i):
                    t = b.get(i) or a.get(i)
                    if top == "territories":
                        add([f"territories[{i}]"], cites=[c for c in t.get("evidence") or [] if isinstance(c, str)],
                            act=("develop_campaign" if (b.get(i) or {}).get("state") == "developed" and (a.get(i) or {}).get("state") != "developed"
                                 else None),
                            rationale=f"{clip(t.get('name'), 80) or 'A campaign'}.")
                    else:
                        add([f"{top}[{i}]"])
            if not (set(a) | set(b)) and old.get(top) != new.get(top):
                add([top])
        elif top == "focus":
            fo, fn = old.get("focus") or {}, new.get("focus") or {}
            a, b = _items(fo.get("insights"), "id"), _items(fn.get("insights"), "id")
            for i in sorted(set(a) | set(b)):
                if a.get(i) != b.get(i):
                    t = b.get(i) or a.get(i)
                    add([f"focus.insights[{i}]"], agent="insights", act="find_insight", cites=t.get("evidence") or [], rationale=clip(t.get("text"), 200))
            if fo.get("sources") != fn.get("sources"):
                add(["focus.sources"], agent="insights", act="mark_sources",
                    rationale="Every brief field, pin and finding the agents may quote is in play.")
            rest = sorted((set(fo) | set(fn)) - {"insights", "sources"})
            add([f"focus.{k}" for k in rest if fo.get(k) != fn.get(k)])
        elif top == "review":
            ro, rn = old.get("review") or {}, new.get("review") or {}
            add([f"review.{k}" for k in sorted(set(ro) | set(rn)) if ro.get(k) != rn.get(k)] or ["review"])
        else:
            add([p])
    return out


def run_record(paths: list[str], new: dict) -> dict | None:
    """The run's own record: the gate opened, the stage, the state, an approval the step recorded. One per change."""
    rp = [p for p in paths if p.startswith("run.")]
    if not rp:
        return None
    run = new.get("run") or {}
    gate = (run.get("gate") or {}).get("id") if run.get("state") == "gate" else None
    if run.get("state") == "failed":
        act, why = "fail", str((run.get("error") or {}).get("message") or "The step stopped.")
    elif "run.approvals" in rp:
        act, why = "record_approval", "The person's press is the approval, recorded with what it was given for."
    elif gate:
        act, why = "open_gate", f"The run waits at the {gate} gate for a person."
    else:
        act, why = "move_run", f"The run is at {run.get('stage') or 'the board'}."
    return {"agent": "engine", "action": act, "targets": rp, "cites": [], "rationale": why, "item": "run"}


class IdeationJob(TerritoriesJob):
    """One step of a board. ``call(job)`` returns a ``runner.Result``-shaped object, plus ``records`` (the board engine's) when it has them."""
    kind = "territories"
    stages = ["run"]

    def __init__(self, *a, agent: str | None = None, reading: str = "", **kw):
        super().__init__(*a, **kw)
        self.agent, self.reading = agent, reading
        self.agents: dict[str, str] = {}          # key -> "out" | "back": the agents a step sent at once (seed)
        self.proposals: list = []

    # -- what the room sees while it works (contract §6) --------------------------------------
    def working(self, agent: str | None = None, reading: str | None = None, *, setting_off=None):
        with self.lock:
            if setting_off is not None:
                self.agents = {a: "out" for a in setting_off}
            if agent is not None:
                self.agent = agent
            if reading is not None:
                self.reading = clip(reading)

    def progress(self, p: dict):
        """``{agent, done: True}`` when one of the agents sent at once is back (seed: progress counts the five); anything else counts one."""
        with self.lock:
            if isinstance(p, dict) and p.get("agent") in self.agents:
                if self.agents[p["agent"]] == "back":
                    return
                self.agents[p["agent"]] = "back"
                out = [a for a, s in self.agents.items() if s == "out"]
                if out:
                    self.agent = out[0]
            self.done_n = min(self.total_n, self.done_n + 1)

    def view(self):
        v = super().view()
        with self.lock:
            v.update(agent=self.agent if self.state in tjob.UNFINISHED else None, reading=self.reading if self.state in tjob.UNFINISHED else "")
            if self.agents:
                v["agents"] = [{"key": a, "state": s} for a, s in self.agents.items()]
        return v

    def result(self):
        r = super().result()
        with self.lock:
            if self.proposals:
                r["proposals"] = list(self.proposals)
            for k in ("dropped", "errors"):
                if self.info.get(k):
                    r.setdefault("info", {})[k] = self.info[k]
        return r

    # -- the change ----------------------------------------------------------------------------
    def _paths(self, patch: dict) -> list[str]:
        out = []
        board0 = self.data.get("board") if isinstance(self.data.get("board"), dict) else {}
        for k, v in patch.items():
            if k == "run" and isinstance(v, dict):
                out += [f"run.{x}" for x in v]
            elif k == "board" and isinstance(v, dict):
                for m, sub in v.items():
                    old = board0.get(m) if isinstance(board0.get(m), dict) else {}
                    if m in ("ideas", "themes", "people") and isinstance(sub, dict):
                        for i, val in sub.items():
                            if isinstance(val, dict) and isinstance(old.get(i), dict):
                                out += [f"board.{m}.{i}.{leaf}" for leaf in val]
                            else:
                                out.append(f"board.{m}.{i}")
                    else:
                        out.append(f"board.{m}")
            else:
                out.append(k)
        return out

    def _decision(self, rec: dict, n: int) -> dict:
        targets = [t for t in rec.get("targets") or [] if isinstance(t, str) and t]
        cites = [c for c in rec.get("cites") or [] if isinstance(c, str) and c]
        action = str(rec.get("action") or self.step)
        words = str(rec.get("rationale") or "").strip() or WORDS.get(action) or f"The {self.step.replace('_', ' ')} step wrote this."
        decided = WORDS.get(action) or f"Recorded the {action.replace('_', ' ')} move."
        point = rsn.point(words, cites or [f"{self.doc}#{t}" for t in targets])
        r = rsn.make(decided, [point], rsn.certainty("medium" if rec.get("agent") not in ("engine",) else "high",
                                                     "a model wrote it and the engine checked its limits and cites" if rec.get("agent") != "engine"
                                                     else "these are the engine's outputs, read back from it"),
                     "a person changes the cards, the themes or the sources it rests on, or asks again",
                     only_option="the agent writes one answer per item; the room accepts, ignores or changes it")
        extra = {"proposed_value": copy.deepcopy(rec.get("proposed_value"))} if action == "propose" else {}
        d = decision(self.doc, uid("d_", self.doc, self.id, "rec", n, action, rec.get("item"), *targets), "edit", self.handler, action, "",
                     targets, cites, reasoning=r, **extra)
        d["agent"] = f"{self.handler}/{rec.get('agent') or 'engine'}"
        return d

    def _take_decisions(self, res, patch: dict):
        paths = self._paths(patch)
        new = apply_patch(self.data, patch) if patch else self.data
        records = [dict(r) for r in getattr(res, "records", None) or []]
        named = {dotted(t) for r in records if r.get("action") != "propose" for t in r.get("targets") or []}
        records += machinery(self.data, new, paths, named, self.step)
        rr = run_record(paths, new)
        if rr:
            records.append(rr)
            named.update(rr["targets"])
        missing = [p for p in paths if not covered(p, named)]
        if missing:
            raise Unnamed("a step wrote " + ", ".join(missing[:6]) + " and no decision names it")
        decs = [self._decision(r, n) for n, r in enumerate(records)]
        self.proposals = [{"path": r["targets"][0], "value": r.get("proposed_value"), "decision": d["id"], "agent": r.get("agent")}
                          for r, d in zip(records, decs) if r.get("action") == "propose" and r.get("targets")]
        known = {d.get("id") for d in ((self.clan or {}).get("decision_chain") or {}).get("decisions") or [] if isinstance(d, dict)}
        for i, e in enumerate(getattr(res, "decisions", []) or []):          # the ledger: the history's, as in Territories (a price only here)
            did = uid("d_", self.doc, "territories", e.get("kind"), e.get("at"), e.get("stage"), e.get("provider"), e.get("usd"), e.get("model"),
                      i if e.get("kind") == "outcome" else 0)
            if did in known:
                continue
            r = rsn.make(tjob._words(e), [rsn.point("Written by the run's ledger when it happened")], rsn.certainty("high", "read from the ledger the run keeps"),
                         "it is a record of what happened", only_option="it is a record")
            d = decision(self.doc, did, "edit", self.handler, str(e.get("kind")), tjob._words(e), [], [], reasoning=r)
            d["agent"] = f"{self.handler}/ledger"
            decs.append(d)
        if not decs:
            return
        read = {p: get_dotted(self.data, p) for p in paths} if patch else {}
        self.chunks.append(Chunk("run", self.base, copy.deepcopy(patch), read, decs))

    def _work(self):
        try:
            super()._work()
        except Unnamed as e:
            tjob.log.error("%s %s refused its own change: %s", self.task, self.id, e)
            self._fail("internal", "The step wrote something no decision names, so nothing was written. Try again.")

    def _summary(self, res) -> str:
        note = getattr(res, "note", "")
        if note:
            return note
        return super()._summary(res)


def normalise_targets(targets, doc: str) -> list[str]:
    """Dotted paths of a decision's targets on ``doc`` (for tests and readers)."""
    return [p for p in (normalise(t, doc) for t in targets or []) if p]
