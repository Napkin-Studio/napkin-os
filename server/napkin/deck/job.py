"""build_deck@1: one segment of a Deck Maker run, through the engine's port (middleware-api.md §12).

A job is one segment: it asks the deck engine to run the document's next stretch (up to the storyline, territories or idea gate, or on
to the finished deck), polls it, and turns what the engine reports into staged changes the host applies: the run object the screens
read (rows, items, agent, gate, checks, cost), and once built the deck, validation, evidence, report and export names. It never writes
what the app writes (`run.approvals`, `run.decisions`, `run.gate_requests`), and it never writes a made-up success: an engine that fails,
does not answer or answers garbage ends the job as failed with that message and the run as failed with the same.

The engine keeps each run's stage outputs in a cache of its own and holds nothing open across a gate, so nothing here waits for a
person: the gate is a finished segment, and the person's approval (a decision the app wrote) is read from the document on the next call.
"""
from __future__ import annotations

import copy
import logging
import threading
import time
import traceback

from .. import reasoning as rsn
from ..brief.job import Chunk, combine
from ..doc import apply_patch, ctx_data, decision, get_dotted
from ..jobs import Abandoned
from ..util import iso, uid
from . import engine as eng

log = logging.getLogger("napkin.deck")

#: The run keys the middleware writes. The app writes the others (approvals, decisions, gate_requests): never touched here.
RUN_OWNED = ("state", "stage", "stages", "gate", "agent", "checks", "error", "done", "images", "types", "human", "mode", "auto", "documents", "lineup")   # human, mode: deck-gate-edits; auto: the straight-through run (the engine's own passes at gates 2 and 3)
#: lineup (deck-lineup-ui): the deck type's line-up, alternatives and the slides it can add on request (the page's choice is run.lineup_choice).
#: documents (package 61): each attached file and whether the engine read it ({name, read, why?}), which the Start screen's Documents list shows.
#: Costs: the rule of 19 Nov 2026 kept every cost out of the product. The approved Deck page (deck-simple-page, Sai 2026-12-08) shows the run's
#: cost so far under the circle, so the engine's own run.cost_usd is written as it reports it (COST_TO_PAGE). False restores the old rule:
#: the figure is dropped here, at the edge, and an older document's run.cost_usd is deleted. The report's cost figures stay dropped either
#: way, and the picture cards in run.images keep their prices: a person's yes to a spend must show what it spends.
COST_TO_PAGE = True
COST_RUN_KEYS = ("cost_usd",)
COST_REPORT_KEYS = ("cost_usd", "engine_usd_total", "usd_basis")


def engine_cost(view: dict):
    """The engine's own spend as its view states it, read before `no_costs` strips it: `run.cost_usd` (the document's whole
    ledger so far, which every poll carries) and, once built, `report.cost_usd` / `engine_usd_total`. -> (ledger, report), each
    a float or None."""
    def num(v):
        return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else None
    run = view.get("run") if isinstance(view.get("run"), dict) else {}
    rep = (view.get("payload") or {}).get("report")
    rep = rep if isinstance(rep, dict) else {}
    figs = [x for x in (num(rep.get("cost_usd")), num(rep.get("engine_usd_total"))) if x is not None]
    return num(run.get("cost_usd")), max(figs) if figs else None


def no_costs(payload: dict) -> dict:
    """The engine's payload without its cost figures (report.cost_usd, engine_usd_total, usd_basis)."""
    out = dict(payload or {})
    if isinstance(out.get("report"), dict):
        out["report"] = {k: v for k, v in out["report"].items() if k not in COST_REPORT_KEYS}
    return out


#: Written whole once the deck is built.
PAYLOAD = ("deck", "validation", "evidence", "report", "exports", "qa", "repair", "production")   # production: the picker's view (deck-prod-picker P6)
#: The parts of data.intake the engine writes (the a0 stage's gap report and questions); answers and verified are the app's.
INTAKE_OWNED = ("gaps", "questions")
#: Seconds between polls of the engine, and the longest a segment may take (a high-effort stage can run for minutes).
POLL = 1.0
MAX_WAIT = 3600.0
UNFINISHED = ("queued", "running")
#: Waits between tries of an engine call that got no answer or a 5xx (the last repeats), and how long each kind of call keeps trying:
#: a start for two minutes, a poll for ten (an engine deploy or restart takes a minute or two; its segment's own limit is an hour), a stop
#: for two.
RETRY_DELAYS = (1.0, 2.0, 4.0, 8.0, 15.0, 30.0)
START_WINDOW = 120.0
POLL_WINDOW = 600.0
STOP_WINDOW = 120.0
#: After a person stops the job: how long it goes on reading the engine until the segment has stopped (the model call under way ends at
#: its own timeout, 600 s at most), and the wait between those reads.
STOP_WAIT = 900.0
STOP_POLL = 1.0
#: Engine error kinds trying again cannot fix: the deck reached its spending limit (a person approves more spend first).
NOT_RETRYABLE = ("cost_cap",)
RUNNER_FAILED = "The deck job stopped on an unexpected error. Build the deck again: it picks up from the last finished step."


def stopped(view: dict) -> bool:
    """The engine's run ended because a person stopped it (POST /cancel): failed, with ``error.kind`` stopped."""
    e = view.get("error") or (view.get("run") or {}).get("error") or {}
    return view.get("state") == "failed" and isinstance(e, dict) and e.get("kind") == "stopped"


def diff(old, new):
    """The merge patch that turns old into new: objects key by key (a missing key as null), anything else whole."""
    if isinstance(new, dict) and isinstance(old, dict):
        out = {k: None for k in old if k not in new}
        for k, v in new.items():
            if v is None:
                if k in old:
                    out[k] = None
            else:
                d = diff(old.get(k), v)
                if d != {} or k not in old:
                    out[k] = d
        return out
    if isinstance(new, dict):
        return {k: v for k, v in new.items() if v is not None}
    return new



#: The agent each Build row belongs to, as the deck engine's run_state.ROW_AGENT says: a failure the middleware writes names the agent of the row
#: that failed. Before, it fell back to "brief", so an idea stage that failed after a gate read "Brief agent · Writes the brief" (acceptance A45).
ROW_AGENT = {"inputs": "brief", "scans": "brief", "storyline": "strategy", "territories": "strategy", "idea": "idea", "copy": "copy",
             "check": "review", "review": "review"}

class DeckJob:
    kind = "deck"
    stages = ["build"]

    def __init__(self, jid, task, handler, req, caps, *, port, body):
        self.id, self.task, self.handler = jid, task, handler
        self.doc, self.base, self.clan = req.doc, req.base, req.clan
        self.caps, self.scope = caps, caps.scope
        self.port, self.body = port, body
        self.W = copy.deepcopy(ctx_data(req.clan))
        self.lock = threading.RLock()
        self.state, self.started_at, self.finished_at, self.error = "queued", iso(), None, None
        self.chunks: list[Chunk] = []
        self.last_change = None
        self.hits: list = []
        self.seq = 0
        self.engine_state, self.run_stage, self.mode, self.notices = None, None, None, []
        self.held = None
        self._ledger0 = None   # the engine's document ledger when this job first saw it: what came before is not this job's
        self.stop_deadline = None   # set by cancel(): how long the job goes on reading the engine while the segment stops
        self.thread = threading.Thread(target=self._run, name=f"{task}-{jid}", daemon=True)

    # -- the worker ----------------------------------------------------------------
    def start(self):
        self.thread.start()

    def cancel(self) -> bool:
        """A person stopped the job: `cancelled` at once (it no longer holds the document). The engine is asked to stop the segment at its
        next safe point (POST /cancel/<doc>): what it wrote stays in its cache, and the job goes on reading the engine until the segment has
        stopped, so the document's run ends as the engine says (failed, ``error.kind`` stopped, retryable) and never stays Building."""
        with self.lock:
            if self.state not in UNFINISHED:
                return False
            self.state, self.finished_at = "cancelled", iso()
            self.stop_deadline = time.monotonic() + STOP_WAIT
            self.caps.jobs.stop()
        threading.Thread(target=self.stop_engine, name=f"{self.task}-{self.id}-stop", daemon=True).start()   # the reply does not wait on the engine
        log.info("%s %s cancelled; the engine is asked to stop the segment at its next safe point", self.task, self.id)
        return True

    def stop_engine(self) -> bool:
        """POST /cancel/<doc>, tried again on a transient error; False when the engine could not be told (it is logged)."""
        try:
            view = self._ask(lambda: self.port.cancel(self.doc), STOP_WINDOW)
        except eng.EngineError as e:
            log.warning("%s %s: the engine could not be asked to stop: %s %s", self.task, self.id, e.etype, e.message)
            return False
        if isinstance(view, dict) and isinstance(view.get("run"), dict):
            self._take(view)
        return True

    def _cancelled(self) -> bool:
        return self.state == "cancelled"

    # -- talking to the engine: transient errors are asked again, with backoff ---------------------------------------
    def _ask(self, call, window: float):
        """``call()`` until it answers, a refusal (4xx), or ``window`` seconds of transient errors (no answer, a timeout, a 5xx: the engine
        being deployed or restarted, a load balancer's 502). The waits grow (RETRY_DELAYS) and the last one repeats."""
        deadline, n = time.monotonic() + window, 0
        while True:
            try:
                return call()
            except eng.EngineError as e:
                if not e.transient or time.monotonic() >= deadline:
                    raise
                wait = RETRY_DELAYS[min(n, len(RETRY_DELAYS) - 1)]
                n += 1
                log.warning("%s %s: the deck engine did not answer (%s, HTTP %s); asking again in %.0f s", self.task, self.id, e.etype, e.status, wait)
                time.sleep(wait)

    def _begin(self) -> tuple[dict, bool]:
        """POST /run; a 409 job_state (the engine already builds this document: another tab's job, a job the middleware lost in a restart,
        or a start whose answer was lost and asked again) is not a failure: the job attaches to that build and reads it. -> (view, attached)."""
        try:
            return self._ask(lambda: self.port.start(self.body), START_WINDOW), False
        except eng.EngineError as e:
            if e.status == 409 and e.etype == "job_state":
                log.info("%s %s: the engine already builds %s; attaching to that build", self.task, self.id, self.doc)
                return self._ask(lambda: self.port.poll(self.doc), POLL_WINDOW), True
            raise

    def _run(self):
        with self.lock:
            if self._cancelled():
                return
            self.state = "running"
        view = None
        try:
            view, attached = self._begin()
            self._take(view)
            starts = 1
            deadline = time.monotonic() + MAX_WAIT
            while True:
                while view["state"] == "building":
                    if time.monotonic() > deadline:
                        raise eng.EngineError(0, "engine_timeout", "the deck engine took too long to finish this stage")
                    if self._cancelled() and time.monotonic() > (self.stop_deadline or 0):
                        return   # stopped, and the engine never said its segment ended: nothing more is written
                    time.sleep(max(POLL, STOP_POLL) if self._cancelled() else POLL)
                    view = self._ask(lambda: self.port.poll(self.doc), POLL_WINDOW)
                    self._take(view)
                # attached to a build a person stopped: this job's own build starts now, from what that one wrote (once)
                if attached and not self._cancelled() and stopped(view) and starts < 2:
                    view, attached = self._begin()
                    starts += 1
                    self._take(view)
                    continue
                break
            with self.lock:
                if self._cancelled():
                    return
                if view["state"] == "failed":
                    e = view.get("error") or (view.get("run") or {}).get("error") or {}
                    # a person's Stop (another tab's, or cancel_deck) is no failure (UAT G2 item 122): the job ends cancelled, as a stop does
                    self.state = "cancelled" if stopped(view) else "failed"
                    self.error = {"type": str(e.get("kind") or "engine"), "message": str(e.get("message") or "the deck engine stopped")}
                else:
                    self.state = "done"
                self.finished_at = iso()
        except eng.EngineError as e:
            if self._cancelled():
                return
            # Never a 'failed' written while the engine may still build this document: with its last answer 'building', the job ends
            # failed (it says so) and the run keeps the engine's own state; building again attaches to the build (409 job_state).
            self._fail(e.etype, e.message, run=not (view and view.get("state") == "building"))
        except Abandoned:
            return
        except Exception as e:  # noqa: BLE001 - the runner itself: the job still ends, and says so
            if self._cancelled():
                return
            log.error("%s %s runner failed: %s\n%s", self.task, self.id, e, traceback.format_exc())
            self._fail("internal", RUNNER_FAILED, run=not (view and view.get("state") == "building"))

    def _fail(self, etype: str, message: str, run: bool = True):
        """The engine failed or could not be read: the run is failed with the same message, as a change, so the screens say so. With
        ``run`` false (the engine's last answer was 'building') only the job fails: the document keeps the engine's own state."""
        with self.lock:
            if self._cancelled():
                return
            if run:
                old = self.W.get("run") if isinstance(self.W.get("run"), dict) else {}
                row = old.get("stage") or "inputs"
                stages = []
                for s in old.get("stages") or []:
                    s = dict(s)
                    if s.get("id") == row and s.get("status") == "now":
                        s["status"], s["sub"] = "failed", "Stopped"
                    stages.append(s)
                key = ROW_AGENT.get(row) or (old.get("agent") or {}).get("key") or "deck"   # the agent of the row that failed (acceptance A45)
                retry = etype not in NOT_RETRYABLE   # a spending-limit stop is not fixed by trying again: a person approves more spend
                run_patch = {"state": "failed", "stage": row, "stages": stages or None, "gate": None,
                             "error": {"stage": row, "message": message, "retryable": retry}, "agent": {"key": key, "activity": "error"}}
                self._add({k: v for k, v in run_patch.items() if v is not None or k == "gate"}, {}, f"the engine failed: {message}")
            self.state, self.error, self.finished_at = "failed", {"type": etype, "message": message}, iso()

    # -- what the engine said, as a change ---------------------------------------------
    def _take(self, view: dict):
        run = view["run"]
        with self.lock:
            self.engine_state, self.run_stage, self.mode = view["state"], run.get("stage"), view.get("mode")
            self.notices = list(view.get("notices") or [])
            self._take_cost(view)
            self.held = (run.get("gate") or {}).get("id") if view["state"] == "gate" else None
            old = self.W.get("run") if isinstance(self.W.get("run"), dict) else {}
            patch_run = {}
            for k in RUN_OWNED:
                nv = run.get(k)
                if nv is None:
                    if old.get(k) is not None:
                        patch_run[k] = None   # a key the run no longer has (the agent at a gate, the gate once approved) is deleted
                elif old.get(k) != nv:
                    patch_run[k] = diff(old.get(k), nv)
            for k in COST_RUN_KEYS:   # the engine's cost so far (COST_TO_PAGE), else an older document's readout is removed, never refreshed
                nv = run.get(k) if COST_TO_PAGE and isinstance(run.get(k), (int, float)) and not isinstance(run.get(k), bool) else None
                if nv is not None and old.get(k) != nv:
                    patch_run[k] = nv
                elif nv is None and old.get(k) is not None:   # PR 434 review: a run that reports no cost (a replay) clears the last run's figure
                    patch_run[k] = None
            payload = {}
            pv = no_costs(view.get("payload") or {})
            for k in PAYLOAD:
                v = pv.get(k)
                if v is not None and self.W.get(k) != v:
                    payload[k] = v
            ex_new, ex_old = pv.get("exports"), self.W.get("exports")
            if isinstance(ex_new, dict) and isinstance(ex_old, dict):
                # UAT deck 3d8c7c78: a build that writes no client copy (withheld by the number checks, or same as the review files) lists no
                # client_* export, but a merge patch keeps the keys it does not name, so an earlier build's client rows stayed and pointed at
                # files the engine had removed (404). A client export this build no longer lists is removed by name (absent: not built).
                gone = {k: None for k in ex_old if k.startswith("client_") and k not in ex_new}
                if gone:
                    payload["exports"] = {**ex_new, **gone}
            rp_new, rp_old = pv.get("report"), self.W.get("report")
            if isinstance(rp_new, dict) and isinstance(rp_old, dict):
                # the same for report.pictures.client_copy: an earlier build's ``withheld`` (or the whole entry) never outlives the build that said it
                cc_old = (rp_old.get("pictures") or {}).get("client_copy") if isinstance(rp_old.get("pictures"), dict) else None
                pics_new = rp_new.get("pictures") if isinstance(rp_new.get("pictures"), dict) else {}
                cc_new = pics_new.get("client_copy")
                if cc_old is not None and cc_old != cc_new:
                    payload["report"] = {**rp_new, "pictures": {**pics_new, "client_copy": diff(cc_old, cc_new)}}
            iv = view.get("intake") if isinstance(view.get("intake"), dict) else None
            if iv:   # G1 UAT: the intake's gaps and questions (data.intake.gaps, .questions); the person's answers and verify marks are the app's, never touched
                have = self.W.get("intake") if isinstance(self.W.get("intake"), dict) else {}
                part = {k: iv[k] for k in INTAKE_OWNED if k in iv and have.get(k) != iv[k]}
                if part:
                    payload["intake"] = part
            stale = [k for k in COST_REPORT_KEYS if isinstance(self.W.get("report"), dict) and k in self.W["report"]]
            if stale:   # a merge patch keeps keys it does not name: an older document's report loses its cost by name
                payload["report"] = {**(payload.get("report") or {}), **{k: None for k in stale}}
            if patch_run or payload:
                where = {"building": "under way", "gate": f"held at the {self.held} gate", "done": "the deck is built",
                         "failed": "stopped"}.get(view["state"], f"the state {view['state']!r}")   # PR 434 review: an unexpected state is no 500
                self._add(patch_run, payload, f"the engine reports {where}")

    def _take_cost(self, view: dict):
        """What the engine spent for this job goes on the job's capabilities (never into the document: `no_costs` strips it).
        The engine's ledger is the document's whole life, so a job counts the rise since its first view; a figure from the
        report alone (no ledger) counts as it stands. Only ever raised."""
        ledger, report = engine_cost(view)
        if ledger is not None:
            if self._ledger0 is None:
                self._ledger0 = ledger
            spent = ledger - self._ledger0
        else:
            spent = report or 0.0
        self.caps.engine_usd = max(self.caps.engine_usd, round(spent, 6))

    def _add(self, run_patch: dict, payload: dict, why: str):
        patch = {}
        if run_patch:
            patch["run"] = run_patch
        patch.update(payload)
        # The read-set at the finest grain the app does not share: the app writes run.approvals beside these keys, so the host must
        # not judge the whole run object stale because of a decision the person made while the job ran.
        paths = [f"run.{k}" for k in run_patch] + [p for k in payload for p in ([f"intake.{x}" for x in payload[k]] if k == "intake" else [k])]
        read = {p: get_dotted(self.W, p) for p in paths}
        self.seq += 1
        r = rsn.make(f"Ran the deck engine: {why}.", [rsn.point("The run is the engine's own report of what it wrote")],
                     rsn.certainty("high", "these are the engine's outputs, read back from it"),
                     "the inputs change, or the person asks for a stage again", only_option="the screens show only what the engine reports")
        d = decision(self.doc, uid("d_", self.doc, self.id, "run", self.seq), "edit", self.handler, "build_deck", "", paths, [], reasoning=r)
        d["agent"] = f"{self.handler}/engine"
        with self.lock:
            self.chunks.append(Chunk("build", self.base, copy.deepcopy(patch), read, [d]))
            self.W = apply_patch(self.W, patch)

    # -- replies -------------------------------------------------------------------
    def reply_change(self, clan):
        with self.lock:
            known = {d.get("id") for d in (clan.get("decision_chain") or {}).get("decisions") or []}
            pending = [c for c in self.chunks if not c.ids <= known]
            change = combine(self.doc, pending)
            if change is None and self.state in ("done", "failed", "cancelled"):
                change = self.last_change
            if change is not None:
                self.last_change = change
            return change

    def view(self):
        with self.lock:
            return {"id": self.id, "state": self.state, "progress": {"done": 1 if self.state == "done" else 0, "total": 1},
                    "stage": self.run_stage or "build", "question": None, "started_at": self.started_at,
                    "finished_at": self.finished_at, "error": self.error}

    def result(self):
        with self.lock:
            if self.state == "done":
                s = ({"gate": f"Held at the {self.held} gate: nothing runs until the person approves it.",
                      "done": "The deck is built."}.get("gate" if self.held else "done"))
            elif self.state == "failed":
                s = f"Failed: {self.error['message']}"
            elif self.state == "cancelled":
                s = "Cancelled: what the engine had written stays in its cache."
            else:
                s = "The deck engine is running." if self.state == "running" else "queued"
            return {"summary": s, "engine": {"state": self.engine_state, "mode": self.mode, "notices": list(self.notices)}}


# -- sync_deck@1: the engine's real state, read once and written back (deck-simple-page) ------------------------------------------------
#: How long one sync keeps asking an engine that does not answer (a restart, a deploy): short, a person is waiting on the page.
SYNC_WINDOW = 6.0
#: What a document that says it builds reads when the engine holds no run of it (a new engine, a wiped disk): Build deck starts it again.
NO_RUN = "The deck builder no longer holds this deck's run. Press Continue where it stopped: Build deck picks it up again."
SYNC_SUMMARY = {"building": "The deck is still building.", "gate": "The deck waits for your sign-off.", "done": "The deck is built.",
                "failed": "The build stopped. What was finished is kept.", "no_run": NO_RUN}


#: The run states a build's poll writes into the document (job._take); anything else the engine reports is read and written nowhere.
SYNC_STATES = ("building", "gate", "done", "failed")


def sync(req, caps, port, jid) -> tuple[dict, object]:
    """sync_deck: read ``GET /run/<doc>`` once and turn it into the change a build's poll would write (the same chunk, read-set and decision:
    a DeckJob that is never started takes the one view). Read-only on the engine: no POST, so no segment starts and nothing is spent.
    Only the engine's own 404 ``no_run``, or a run it knows but never started (``draft``), says the run is gone: then the run is written
    failed and retryable when the document still says it builds or waits, so the page shows Continue; otherwise nothing is written. Any
    other refusal (another 404 too: a wrong route is not a lost run) is raised, and a state the poll does not write is written nowhere
    (PR 434 review: a still-building deck was marked failed on any 404, and 'draft' was a 500). -> (result, change)."""
    job = DeckJob(jid, "sync_deck", req.handler, req, caps, port=port, body={})
    old = job.W.get("run") if isinstance(job.W.get("run"), dict) else {}
    try:
        view = job._ask(lambda: port.poll_any(req.doc), SYNC_WINDOW)
    except eng.EngineError as e:
        if e.status != 404 or e.etype != "no_run":
            raise
        return _gone(req, job, old, "no_run")
    state = view.get("state")
    if state == "draft":
        return _gone(req, job, old, "draft")
    if state not in SYNC_STATES:
        return {"summary": "The deck's state was read; nothing was written.", "engine": {"state": state, "mode": view.get("mode"), "notices": []}}, None
    job._take(view)
    result = {"summary": SYNC_SUMMARY.get(state, "The deck's state was read."),
              "engine": {"state": state, "mode": view.get("mode"), "notices": list(view.get("notices") or [])}}
    return result, job.reply_change(req.clan)


def _gone(req, job, old: dict, state: str) -> tuple[dict, object]:
    """No run of this document is under way on the engine: a run the document says builds or waits is written failed and retryable."""
    if old.get("state") in ("building", "gate"):
        row = old.get("stage") or "inputs"
        stages = []
        for s in old.get("stages") or []:
            s = dict(s)
            if s.get("id") == row and s.get("status") == "now":
                s["status"], s["sub"] = "failed", "Stopped"
            stages.append(s)
        patch = {"state": "failed", "stage": row, "gate": None, "error": {"stage": row, "message": NO_RUN, "retryable": True, "kind": "no_run"},
                 "agent": {"key": ROW_AGENT.get(row) or "deck", "activity": "error"}}
        if stages:
            patch["stages"] = stages
        job._add(patch, {}, "no run of this document")
    result = {"summary": NO_RUN, "engine": {"state": state, "mode": None, "notices": []}}
    return result, combine(req.doc, job.chunks)
