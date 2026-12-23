"""The runner: what the middleware's run_ideation steps share, in-process (feature territories-engine-server, now Ideation's).

Ideation runs INSIDE the middleware like Brief and Research: no engine server, no sidecar. Its steps (``server/napkin/ideation/steps.py``)
take the document's lock, open a ``_Session`` (the Spend, the cancel flag, the wrapped model) and call the board, the insights segment or
develop; the route steps below (``more``, ``push``, ``rerank``) do the same for one campaign. It has no dependency on the middleware (it imports
only this package), so the engine suite tests it alone. Territories' own run (Pick, Explore, steer, undo) was removed with Territories
(features/territories-removal.clan).

    store = Store.for_doc(doc_id)                     # a folder per document (NAPKIN_TERRITORY_DATA)
    res = more(doc, "t_1a2b3c4d", "Shrey", llm=LiveLLM(approved=True), store=store, facts=facts, findings=findings, sources=sources)
    res.doc          the document with the move applied
    res.decisions    ask / spend / outcome entries for the document's decision history (the only place a price is written)
    res.busy         True when another step of this document is going: nothing was run and res.refusals says so in words

What it guarantees (LESSONS 11, 12, 13):

* Every model call goes through ``Spend.wrap``, keyed by (stage, system, user). A finished call is recorded in ``<store>/spend.json`` at
  once, so a killed step, a retry and a resume read it and never pay twice. A call that outlives its stage timeout stays in flight and its
  late answer is recorded; the retry joins or reads it.
* A stage timeout is taken from measured latency (``<store>/latency.json``, seconds per stage, kept across runs): ``TIMEOUT_MULT`` times the
  slowest measured call of that stage, never below ``TIMEOUT_FLOOR`` nor above ``TIMEOUT_CAP``. A stage with no measurement uses ``DEFAULT_TIMEOUT``.
* One step per document: a second one while one is going is refused in words and touches nothing.
* ``cancel`` (a ``threading.Event``) stops before the NEXT model call. A call already on the wire finishes and is recorded, never lost.
* Every failure is plain words, never a field name, a trace or a price.
"""
from __future__ import annotations

import copy
import json
import os
import re
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path

from . import carried, contract, gates, insights, spend as sp, world

ENV_DATA = "NAPKIN_TERRITORY_DATA"
DEFAULT_DATA = "./.territory-data"
STORE_VERSION = 1

#: Timeouts (seconds) from measured latency: a call is waited for TIMEOUT_MULT times the slowest measured one of its stage.
TIMEOUT_MULT, TIMEOUT_FLOOR, TIMEOUT_CAP = 3.0, 90.0, 900.0
#: A stage nobody has measured yet. Replaced by measurement after the first call (``latency.json``). 300 s covers the slowest call measured in the first live run (2026-11-23, local
#: backend: a world batch, 108 s) almost three times over.
DEFAULT_TIMEOUT = 300.0
ENV_TIMEOUT = "NAPKIN_TERRITORY_STAGE_TIMEOUT"
#: How many latency samples per stage the store keeps.
KEEP_SAMPLES = 20


class RunStopped(Exception):
    """Raised at the next model call once a person has cancelled the run."""


# ---------------------------------------------------------------- the store: one folder per document


def _safe(name: str) -> str:
    return re.sub(r"[^A-Za-z0-9._-]", "_", str(name or "").strip())[:80] or "doc"


class Store:
    """``<root>/<doc id>/``: ``spend.json`` (finished model outputs, the resume record; ``Spend`` owns its format), ``latency.json`` (seconds
    per stage) and ``segments.json`` (which segment started, finished or failed). Writes are atomic; a file of an unknown version is ignored
    (the run goes on without it) rather than half-read."""

    def __init__(self, folder: Path | str):
        self.dir = Path(folder)
        self.lock = threading.Lock()

    @classmethod
    def for_doc(cls, doc_id: str, root: Path | str | None = None) -> "Store":
        return cls(Path(root or os.environ.get(ENV_DATA) or DEFAULT_DATA) / _safe(doc_id))

    @property
    def spend_path(self) -> Path:
        return self.dir / "spend.json"

    def _read(self, name: str) -> dict:
        p = self.dir / name
        try:
            d = json.loads(p.read_text())
        except (OSError, ValueError):
            return {}
        return d if isinstance(d, dict) and d.get("version") == STORE_VERSION else {}

    def _write(self, name: str, data: dict) -> None:
        self.dir.mkdir(parents=True, exist_ok=True)
        p = self.dir / name
        tmp = p.with_suffix(".tmp")
        tmp.write_text(json.dumps({"version": STORE_VERSION, **data}, ensure_ascii=False))
        tmp.replace(p)

    # latency
    def latency(self) -> dict[str, list[float]]:
        return {k: [float(x) for x in v] for k, v in (self._read("latency.json").get("stages") or {}).items() if isinstance(v, list)}

    def note_latency(self, stage: str, secs: float) -> None:
        with self.lock:
            d = self.latency()
            d[stage] = [*d.get(stage, []), round(float(secs), 2)][-KEEP_SAMPLES:]
            self._write("latency.json", {"stages": d})

    def timeout_for(self, stage: str) -> float:
        seen = self.latency().get(stage)
        if seen:
            return min(TIMEOUT_CAP, max(TIMEOUT_FLOOR, TIMEOUT_MULT * max(seen)))
        try:
            return float(os.environ.get(ENV_TIMEOUT) or DEFAULT_TIMEOUT)
        except ValueError:
            return DEFAULT_TIMEOUT

    # segments
    def segments(self) -> list[dict]:
        return list(self._read("segments.json").get("segments") or [])

    def note_segment(self, stage: str, state: str, **extra) -> None:
        with self.lock:
            rows = self.segments()
            rows.append({"stage": stage, "state": state, "at": gates.now(), **extra})
            self._write("segments.json", {"segments": rows[-200:]})


# ---------------------------------------------------------------- results and words


@dataclass
class Result:
    doc: dict
    decisions: list = field(default_factory=list)       # Spend.decisions(): the history entries (the only place a price is written)
    info: dict = field(default_factory=dict)             # calls per stage, segments run: for the job's log
    busy: bool = False                                    # another step of this document is going; nothing was run
    stopped: bool = False                                 # cancelled by the person
    refusals: list = field(default_factory=list)         # the person's move was refused, in words

    @property
    def error(self) -> dict | None:
        return (self.doc.get("run") or {}).get("error")

    @property
    def spent_usd(self) -> dict:
        s = [d for d in self.decisions if d["kind"] == "spend"]
        return {"claude": round(sum(d["usd"] for d in s if d["provider"] == sp.CLAUDE), 6),
                "pictures": round(sum(d["usd"] for d in s if d["provider"] == sp.PICTURES), 6)}


BUSY_WORDS = "This run is already going. Wait for it to finish, then look again."
STOPPED_WORDS = "The run was stopped. What was made is saved; start it again and it goes on from there."
UNEXPECTED_WORDS = "The run stopped before it finished. What was made is saved; try again."

_LOCKS: dict[str, threading.Lock] = {}
_LOCKS_GUARD = threading.Lock()


def _lock_of(store: Store) -> threading.Lock:
    with _LOCKS_GUARD:
        return _LOCKS.setdefault(str(store.dir.resolve()), threading.Lock())


def _fail(doc: dict, stage: str, message: str, retryable: bool = True, refused: list | None = None) -> dict:
    """The document as failed, with ``run.error`` in words. Creates ``run`` when the document has none yet."""
    doc = copy.deepcopy(doc)
    doc.setdefault("run", {"state": "draft", "approvals": {}, "decisions": []})
    doc["run"].setdefault("stages", [{"id": s, "name": n, "status": "next"} for s, n in gates.stages_of(doc)])
    out = gates._fail(doc, stage if stage in dict(gates.stages_of(doc)) else gates.first_stage(doc), message, retryable)
    if refused:
        out["run"]["error"]["refused"] = [str(r)[:300] for r in refused][: contract.limit("run", "error", "refused")]
    return out


# ---------------------------------------------------------------- the document a run starts from


def prepare(doc: dict) -> dict:
    """A document with every member the engine reads, from a spun-off one that has only ``upstream``: Ideation's seed fills the rest."""
    seed = json.loads((contract.IDEATION_TEMPLATE / "seed.json").read_text())
    d = copy.deepcopy(doc)
    for k, v in seed.items():
        d.setdefault(k, copy.deepcopy(v))
    if isinstance(d.get("board"), dict):
        # A board a person started (their first card) holds only what they wrote: the seed's empty parts fill the rest.
        for k, v in seed["board"].items():
            d["board"].setdefault(k, copy.deepcopy(v))
    d["run"].setdefault("approvals", {})
    d["run"].setdefault("decisions", [])
    return d


# ---------------------------------------------------------------- the model, wrapped


class _Session:
    """One locked run: the Spend, the cancel flag, and the ``llm`` every stage calls."""

    def __init__(self, store: Store, inner, *, cancel, cap_usd, doc_id, on_line):
        self.store, self.inner, self.cancel = store, inner, cancel
        self.spend = sp.Spend(cap_usd=cap_usd, doc=doc_id, store=store.spend_path, on_line=on_line)
        self.wrapped: dict[str, object] = {}
        self.counts: dict[str, int] = {}
        self.lock = threading.Lock()

    def _timed(self, stage, system, user):
        t = time.monotonic()
        out = self.inner(stage, system, user)
        self.store.note_latency(stage, time.monotonic() - t)       # measured on success only: a failure says nothing about speed
        return out

    def llm(self, stage: str, system: str, user: str):
        if self.cancel is not None and self.cancel.is_set():
            raise RunStopped(STOPPED_WORDS)
        with self.lock:
            self.counts[stage] = self.counts.get(stage, 0) + 1
            w = self.wrapped.get(stage)
            if w is None:
                w = self.wrapped[stage] = self.spend.wrap(self._timed, timeout=self.store.timeout_for(stage))
        return w(stage, system, user)

    @property
    def stopped(self) -> bool:
        return self.cancel is not None and self.cancel.is_set()


def _insights_stage(session: _Session, doc: dict, facts, findings, sources, category, market, prompt_text) -> dict:
    t0 = time.monotonic()
    session.store.note_segment("insights", "started")
    res = insights.run(doc, session.llm, facts=facts, findings=findings, sources=sources, category=category, market=market, prompt_text=prompt_text)
    if res.get("error"):
        e = res["error"]
        session.store.note_segment("insights", "failed", calls=session.counts.get("insights", 0), secs=round(time.monotonic() - t0, 2))
        return _fail(doc, "pick", e["message"], e.get("retryable", True), e.get("refused"))
    if res.get("gate") or not res.get("insights"):
        session.store.note_segment("insights", "failed", calls=session.counts.get("insights", 0), secs=round(time.monotonic() - t0, 2))
        return _fail(doc, "pick", res.get("words") or "There is not enough to work from, so no insights were made.", retryable=False)
    d = _with_sources(doc, res["insights"], facts, findings, sources)
    session.store.note_segment("insights", "finished", calls=session.counts.get("insights", 0), secs=round(time.monotonic() - t0, 2))
    return d


def _with_sources(doc: dict, insights: list, facts, findings, sources) -> dict:
    """The document with these insights and one source, in play, per brief field, research pin and finding the crew may quote, as a fresh
    draft. Try again after a Pick that could not be saved comes back here with the insights it kept: no model call, the same pick rebuilt."""
    d = copy.deepcopy(doc)
    inp = carried.engine_input(d, facts, findings, sources)
    ids = [f"brief:{k}" for k in inp["brief"]] + [p["id"] for p in inp["facts"]] + [f["id"] for f in inp["findings"]]
    d["focus"] = {"sources": [{"id": i, "in_play": True} for i in ids], "insights": insights}
    d["run"].pop("error", None)
    d["run"]["state"] = "draft"
    return d


def _telemetry(session: _Session) -> dict:
    """What this session saw that the ledger does not keep: the paid calls the cap refused and the calls that paid nothing (read or joined)."""
    return {"cap_stops": list(session.spend.stops), "reused": session.spend.reused}


# ---------------------------------------------------------------- the entry


def _busy(doc: dict) -> Result:
    return Result(doc, busy=True, info={"busy": True}, refusals=[BUSY_WORDS])


# ---------------------------------------------------------------- one campaign's moves (same store, spend and lock)


def _move(doc, store, llm, cancel, cap_usd, doc_id, on_line, fn):
    lock = _lock_of(store)
    if not lock.acquire(blocking=False):
        return _busy(doc)
    try:
        session = _Session(store, llm, cancel=cancel, cap_usd=cap_usd, doc_id=doc_id, on_line=on_line)
        try:
            out, refusals = fn(prepare(doc), session.llm)
        except sp.CapReached as e:
            return Result(doc, session.spend.decisions(), _telemetry(session), refusals=[str(e)])
        except Exception:     # noqa: BLE001
            return Result(doc, session.spend.decisions(), {"calls": dict(session.counts), **_telemetry(session)},
                          refusals=[STOPPED_WORDS if session.stopped else UNEXPECTED_WORDS], stopped=session.stopped)
        res = Result(out, session.spend.decisions(), {"calls": dict(session.counts), **_telemetry(session)}, refusals=list(refusals), stopped=session.stopped)
        return res
    finally:
        lock.release()


def more(doc, territory_id, by, *, llm, store, steer_text=None, n=None, facts=None, findings=None, sources=None, marks=None, cancel=None,
         cap_usd=None, doc_id="", on_line=None) -> Result:
    """``world.more``: more lines for ONE developed route."""
    return _move(doc, store, llm, cancel, cap_usd, doc_id, on_line, lambda d, m: world.more(
        d, m, territory_id, by, steer=steer_text, n=n, facts=facts, findings=findings, sources=sources, marks=marks))


def push(doc, territory_id, by, *, llm, store, instruction=None, facts=None, findings=None, sources=None, marks=None, cancel=None, cap_usd=None,
         doc_id="", on_line=None, **kw) -> Result:
    """``world.push``: write ONE developed route's world again, further."""
    def go(d, m):
        out, refusals, _info = world.push(d, m, territory_id, by, instruction=instruction, facts=facts, findings=findings, sources=sources,
                                          marks=marks, cancel=cancel, **kw)
        return out, refusals
    return _move(doc, store, llm, cancel, cap_usd, doc_id, on_line, go)


def rerank(doc, by, *, llm, store, facts=None, findings=None, sources=None, marks=None, cancel=None, cap_usd=None, doc_id="", on_line=None) -> Result:
    """``world.rerank``: the blind judge orders the live developed routes again (one call)."""
    return _move(doc, store, llm, cancel, cap_usd, doc_id, on_line, lambda d, m: world.rerank(
        d, m, by, facts=facts, findings=findings, sources=sources, marks=marks))


def recheck(doc, territory_id, by, *, llm, store, facts=None, findings=None, sources=None, marks=None, cancel=None, cap_usd=None, doc_id="",
            on_line=None) -> Result:
    """``world.recheck``: ONE route's judged checks again on its words as they stand, and the blind judge's order again (two calls)."""
    return _move(doc, store, llm, cancel, cap_usd, doc_id, on_line, lambda d, m: world.recheck(
        d, m, territory_id, by, facts=facts, findings=findings, sources=sources, marks=marks))
