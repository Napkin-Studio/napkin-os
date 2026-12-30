"""The workflow our code runs. A Step has one maker (a Reader or a Builder), a gate our code measures, and may need a
person's approval and a review by a Checker and a Critic. This file knows nothing about sets or films.

A gate that is not passed goes back to the maker with what is missing; after a few tries the run stops and says so.
The maker never marks its own work: the gate is code, and the judges are other sessions that are not shown the maker's
reasons. What they find goes back at most twice, then the person gets what is left."""

from __future__ import annotations

import copy
import threading
import time
import uuid
from collections.abc import Callable, Iterable
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Protocol

import jobtrace

from .limits import Budget, LimitHit, Limits, Purse
from .model import ClaudeTurns
from .record import Record, digest
from .session import ROLE, RULES, Halt, Session, as_data, side_by_side
from .shared import NAMES, SHARED
from .sources import Library, Scope, Source
from .store import Store
from .tools import MAKERS, ROLES, Ctx, Effect, Registry, Tool, definition


class Workspace(Protocol):
    """This one set or film. Only the harness holds it; a tool gets a copy of view()."""

    def version(self) -> str: ...                               # changes with every change, a person's too
    def view(self) -> Any: ...                                  # the work as it is now
    def effects(self, ops: list) -> Iterable[Effect]: ...       # all these edits would do, side effects too; does nothing
    def apply(self, ops: list, key: str, version: str) -> Any:  # all or nothing, once per key; ToolError if not at `version`
        ...
    def applied(self, key: str) -> Any | None: ...              # what apply gave back for this key, or None


@dataclass(frozen=True)
class Look:
    """What a gate sees. `opened`: the pages the makers really read, whole, from the record."""
    view: Any
    approved: dict[str, Any]
    files: dict[str, int]           # file id -> how many pages it has
    opened: dict[str, set[int]]
    unread: dict[str, str]          # file id -> what of it could not be read, and why


@dataclass(frozen=True)
class Measure:
    """One thing our code measured. Never a model's word."""
    what: str
    ok: bool
    found: Any = None
    wanted: Any = None


@dataclass(frozen=True)
class Approval:
    """A person says yes to exactly what `shows` gives. After that no tool can change that part of the work. `cost`:
    the most the paid tools may spend in all; no paid tool runs before a cost is approved."""
    part: str
    shows: Callable[[Any], Any]
    cost: Callable[[Any], float] | None = None


@dataclass(frozen=True)
class Review:
    shows: Callable[[Any], Any]     # the work as the judges see it
    checker: str | None = None      # what to check; None: no Checker
    critic: str | None = None
    rounds: int = 2

    def __post_init__(self):
        if not 0 <= self.rounds <= 2 or not (self.checker or self.critic):
            raise ValueError("a review has a judge, and at most two rounds")


@dataclass(frozen=True)
class Step:
    name: str
    task: str
    gate: Callable[[Look], list[Measure]]
    needs: Callable[[Look], list[Measure]] | None = None    # what must be there before it starts; without it the run stops
    role: str = "builder"
    works: bool = True              # False: nothing is made here, only measured and reviewed (its role mends)
    tools: tuple[str, ...] = ()     # besides the shared ones
    approval: Approval | None = None
    review: Review | None = None
    limits: Limits | None = None
    tries: int = 3                  # times the gate is measured before the run stops
    when: Callable[[Look], bool] | None = None      # worked only when this says so (measured once, recorded); None: always

    def __post_init__(self):
        if self.role not in MAKERS or self.tries < 1:
            raise ValueError(f"{self.name}: a step is made by a Reader or a Builder, with at least one try")


@dataclass(frozen=True)
class Workflow:
    name: str
    steps: tuple[Step, ...]

    def __post_init__(self):
        if not self.steps or len({s.name for s in self.steps}) != len(self.steps):
            raise ValueError("a workflow has steps, each with its own name")


@dataclass(frozen=True)
class Outcome:
    status: str                 # done | waiting | stuck | paused (call go() again) | gate | limit | stopped | failed
    step: str | None = None
    says: str = ""
    missing: list = field(default_factory=list)     # gate: what was not reached
    left: list = field(default_factory=list)        # what the judges still find, for the person
    question: dict | None = None                    # waiting or stuck: answer it with record.answer(folder, question["key"], ...)
    usd: float = 0.0


class Run:
    """One run, in a folder of the campaign. go() works until it is done or has to stop; the same Run made again over
    the same folder carries on, in another process if need be. A process that may not live long says how many seconds it
    has left with `room`: the run then pauses, unpaid, before a call that might not fit, and the next go() makes it."""

    def __init__(self, *, folder: str | Path, scope: Scope, workflow: Workflow, tools: Iterable[Tool], sources: Iterable[Source],
                 workspace: Workspace, model: ClaudeTurns, limits: Limits, purse: Purse | None = None,
                 context_bytes: int = 400_000, clock: Callable[[], float] = time.time, sleep: Callable[[float], None] = time.sleep,
                 our_seconds: float = 120.0, room: Callable[[], float] | None = None, made_of: dict | None = None):
        """`made_of`: what else the run is made of, by name (the Set engine's sha256): a run never carries on under
        another."""
        self.folder = folder if isinstance(folder, Store) else Path(folder)
        self.scope, self.workflow = scope, workflow
        self.registry = Registry([*SHARED, *tools])
        for s in workflow.steps:
            if unknown := set(s.tools) - set(self.registry.tools):
                raise ValueError(f"{s.name}: no such tool: {', '.join(sorted(unknown))}")
        library = Library(scope, sources)
        self.libraries = {r: library.client_only() if r == "critic" else library for r in ROLES}
        self.workspace, self.model, self.limits, self.purse = workspace, model, limits, purse
        self.context_bytes, self.clock, self.sleep, self.our_seconds = context_bytes, clock, sleep, our_seconds
        self.room, self.made_of = room, dict(made_of or {})
        self._one = threading.Lock()        # one use of the workspace at a time
        self.record: Record = None          # these are set by go()
        self.budget: Budget = None

    # ── what a session uses ──
    def names(self, step: Step) -> tuple[str, ...]:
        return (*NAMES, *step.tools)

    def view(self) -> Any:
        with self._one:
            return copy.deepcopy(self.workspace.view())

    def ctx(self, role: str, step: Step, key: str) -> Ctx:
        return Ctx(self.scope, role, step.name, key, self.libraries[role], copy.deepcopy(self.approved), dict(self.notes[role]), self.view)

    def ours(self, job: Callable[[], Any]) -> Any:
        """Our own code over the workspace, which may be another process: it may fail, but not hang."""
        def alone():
            with self._one:
                return job()
        [(state, value)] = side_by_side([(alone, self.our_seconds)])
        if state == "late":
            raise Halt("failed", "The work did not answer in time. Carry on later: it will be seen then if the last edit was made.")
        if state == "error":
            raise value
        return value

    def look(self) -> Look:
        return Look(copy.deepcopy(self.ours(self.workspace.view)), copy.deepcopy(self.approved),
                    {s.id: len(s.pages) for s in self.libraries["builder"].all()}, copy.deepcopy(self.opened),
                    {s.id: s.note for s in self.libraries["builder"].all() if s.note})

    def stop_asked(self) -> bool:
        return self.record.stop_asked()

    def may_go_on(self, step: Step, one_more: str, asked: int = 0) -> None:
        if self.stop_asked():
            raise Halt("stopped", "Stopped by a person.")
        self.budget.check(step.name, step.limits, one_more, asked)

    def has_room(self, seconds: float) -> None:
        """Before a call that may take `seconds`: pause if this process may end first."""
        if self.room is None or self.room() >= seconds:
            return
        if not any(e["kind"] in ("reply", "result", "ran", "gate") for e in self.record.events[self._opened_at:]):
            # nothing got done here, so going round again would never end
            raise Halt("failed", f"One call may take {seconds:g} seconds, longer than this process may work. Run it somewhere that lives longer.")
        raise Halt("paused", "Saved. It carries on in the next process.")

    def trace(self, evt: str, **counts) -> None:
        """The system log: counts, costs and our own names, never a word of the client's."""
        jobtrace.trace(evt, self.id, workflow=self.workflow.name, **counts)

    # ── the run ──
    def _fingerprint(self) -> str:
        return digest([self.workflow.name, self.context_bytes, RULES, ROLE, [definition(t) | {"effect": t.effect, "roles": t.roles}
                                                       for _, t in sorted(self.registry.tools.items())],
                       [[s.name, s.task, s.role, s.works, s.tools, s.tries, bool(s.needs), bool(s.approval) and s.approval.part,
                         bool(s.review) and [s.review.checker, s.review.critic, s.review.rounds], bool(s.when)]
                        for s in self.workflow.steps], sorted(self.made_of.items())])

    def _open(self) -> None:
        r = self.record
        may_read = sorted(s.id for s in self.libraries["builder"].all())
        now = {"scope": asdict(self.scope), "made_of": self._fingerprint()}
        start, new = r.once("start", "run", lambda: {**now, "id": uuid.uuid4().hex, "workflow": self.workflow.name, "sources": may_read,
                                                     "held_back": self.libraries["builder"].held_back})
        self.id = start["id"]
        if not new:
            if start["scope"] != now["scope"]:
                raise ValueError("This run belongs to another campaign.")
            if start["made_of"] != now["made_of"]:
                raise ValueError("The workflow or its tools have changed since this run began. Start a new run.")
            if set(start["sources"]) - set(may_read):
                raise ValueError("A file this run may have read is no longer open to it. Start a new run.")
        if asdict(self.limits) != (r.get("limits", "run") or {}).get("limits"):
            r.add("limits", "run", limits=asdict(self.limits))

    def go(self) -> Outcome:
        self.record = r = Record(self.folder, self.clock)
        self.budget = Budget(r, self.limits, self.purse)
        self.notes: dict[str, dict[str, str]] = {role: {} for role in ROLES}
        self.approved: dict[str, Any] = {}      # part -> exactly what the person said yes to
        self.costs: dict[str, float] = {}       # part -> the cost they said yes to
        self.made: set[str] = set()             # what this run made and has not deleted
        self.opened: dict[str, set[int]] = {}
        self.left: list[dict] = []
        step = None
        try:
            self._open()
            r.clear_stop()
            r.start_clock()
            self._opened_at = len(r.events)
            try:
                for step in self.workflow.steps:
                    self._step(step)
                out = Outcome("done", None, "All steps are done.", left=self.left)
            except Halt as h:
                out = Outcome(h.status, step.name, h.says, h.missing, self.left, h.question)
            except LimitHit as e:
                out = Outcome("limit", step.name, str(e), left=self.left)
            except Exception as e:
                r.add("end", "run", status="failed", step=step.name, says=f"Our own code failed ({type(e).__name__}).", missing=[], left=self.left)
                self.trace("producer_end", status="failed", usd=round(r.usd(), 4))
                raise
            out = Outcome(**{**out.__dict__, "usd": round(r.usd(), 6)})
            r.add("end", "run", status=out.status, step=out.step, says=out.says, missing=out.missing, left=out.left)
            self.trace("producer_end", status=out.status, step=out.step, usd=round(out.usd, 4), turns=r.count("turns"), calls=r.count("calls"))
            return out
        finally:
            r.close()

    def _step(self, step: Step) -> None:
        self.record.once("step", step.name, dict)
        self._still_approved(step)
        if step.when:
            def works():
                look = self.look()
                return {"step": step.name, "works": bool(self.ours(lambda: step.when(look)))}
            e, _ = self.record.once("when", step.name, works)
            if not e["works"]:
                return
        if step.needs:
            self._gate(step, f"{step.name}/needs", None, step.needs)
        maker = None
        if step.works:
            maker = Session(self, step, step.role, f"{step.name}/{step.role}", self._task(step))
            maker.work()
        self._gate(step, step.name, maker)
        if step.review:
            self._review(step)
        if step.approval:
            self._approve(step.approval, f"{step.name}/approval", step, maker)
        self._still_approved(step, "after")

    def _task(self, step: Step, more: str = "") -> str:
        parts = [f"The step: {step.name}.", step.task]
        if self.approved:
            parts.append(as_data("What the person approved. It is fixed: only they change it", self.approved))
        return "\n\n".join([*parts, *([more] if more else [])])

    def _gate(self, step: Step, key: str, maker: Session | None, measure: Callable[[Look], list[Measure]] | None = None) -> None:
        """Measure; while something is missing, back to the maker. The maker's own word that it is done counts for nothing."""
        n = 0
        while True:
            e, new = self.record.once("gate", f"{key}/g{n}", lambda: self._measure(step, measure or step.gate))
            if e["ok"]:
                return
            missing = [m for m in e["measures"] if not m["ok"]]
            n += 1
            if n >= step.tries or (maker is None and new):
                if new:
                    raise Halt("gate", f"{step.name} cannot {'start: something it needs is missing' if measure else 'be passed'}.", missing)
                continue        # carried on by a person after it stopped here: measure again
            if maker:
                maker.say(as_data("Our system measured the work and it is not there yet. Not reached", missing) + "\n\nPut this right, or use stuck if you cannot.")
                maker.work()

    def _measure(self, step: Step, measure: Callable[[Look], list[Measure]]) -> dict:
        look = self.look()
        measures = [asdict(m) for m in self.ours(lambda: measure(look))]
        if not measures:        # nothing measured is nothing proven
            measures = [asdict(Measure("The gate measured nothing", False))]
        return {"step": step.name, "ok": all(m["ok"] is True for m in measures), "measures": measures}

    def _approve(self, a: Approval, key: str, step: Step, maker: Session | None) -> None:
        r, n = self.record, 0

        def ask():
            shows = a.shows(self.look().view)
            return {"step": step.name, "what": "approve", "part": a.part, "shows": shows, "digest": digest(shows),
                    "usd": float(a.cost(shows)) if a.cost else None}
        while True:
            k = f"{key}/{n}"
            q, _ = r.once("question", k, ask)
            said = r.get("answer", k)
            if not said:
                raise Halt("waiting", f"A person has to approve the {a.part}.", question=q)
            n += 1
            if said["yes"]:
                if not r.get("approved", k):
                    if digest(a.shows(self.look().view)) != q["digest"]:
                        continue        # it changed after they were shown it: show it again
                    r.add("approved", k, part=a.part, by=said["by"], usd=q["usd"])
                self.approved[a.part] = q["shows"]
                if q["usd"] is not None:
                    self.costs[a.part] = q["usd"]
                return
            if maker:
                maker.say(as_data("The person did not approve it. They say", said["text"]) + "\n\nPut it right.")
                maker.work()
                self._gate(step, k, maker)

    def _still_approved(self, step: Step, when: str = "before") -> None:
        """The second lock on what was approved: whatever changed it, a person sees it and says yes again."""
        for s in self.workflow.steps:
            a = s.approval
            if a and a.part in self.approved:
                same, _ = self.record.once("still", f"{step.name}/{when}/{a.part}",
                                           lambda: {"same": digest(a.shows(self.look().view)) == digest(self.approved[a.part])})
                if not same["same"]:
                    self._approve(a, f"{step.name}/{when}/{a.part}/again", step, None)

    def _review(self, step: Step) -> None:
        v, done = step.review, 0
        while True:
            points = [p for role, task in (("checker", v.checker), ("critic", v.critic)) if task
                      for p in self._judge(step, role, task, f"{step.name}/{role}/{done}")]
            self.record.once("judged", f"{step.name}/{done}", lambda: {"step": step.name, "points": points})
            if done == v.rounds or not any(p["weight"] == "must" for p in points):
                self.left += points
                return
            done += 1
            told = [{k: p[k] for k in ("from", "what", "where", "weight") if k in p} for p in points]
            key = f"{step.name}/mend/{done}"
            maker = Session(self, step, step.role, key, self._task(step, as_data("The work was looked at. Put these right, the musts first", told)))
            maker.work()
            self._gate(step, key, maker)

    def _judge(self, step: Step, role: str, task: str, key: str) -> list[dict]:
        """A session of its own that is told the work, and for the Checker the approved list, and nothing the maker said."""
        shown, _ = self.record.once("shown", key, lambda: {"step": step.name, "work": step.review.shows(self.look().view)})
        parts = [task, as_data("The work", shown["work"])]
        if role == "checker" and self.approved:
            parts.append(as_data("What the person approved", self.approved))
        s = Session(self, step, role, key, "\n\n".join(parts))
        for _ in range(step.tries):
            s.work()
            if s.points is not None:
                return [{"from": role, **p} for p in s.points]
            s.say("Hand over what you found with give_points. An empty list means nothing is wrong.")
        raise Halt("failed", f"The {role.capitalize()} did not say what it found.")
