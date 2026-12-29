"""Brief Maker's jobs (middleware-api.md §10): `draft_brief` (extract -> draft
-> judge) and `regenerate_field` (draft -> judge), one background worker each.

Each stage that writes produces a "chunk" (patch, read-set, decisions),
computed ONCE and kept, so a repeat is byte-identical and carries the same
decision ids; every reply carries the chunks whose decisions the request's
`clan.decision_chain` does not hold yet (§10.9). `draft` sends no change: a
draft lands only once judged.

Rules every write here follows (§10.3, §10.5): omitted, not blank — no patch
sets a field to "", [], {} or null, and none removes one; a locked field is
not drafted, written or proposed (`kept`); a field a person holds is proposed
(`result.proposals` + an `edit` decision with action `propose`) instead of
written; every passage a decision cites is written into `data.passages` by
the same change; every decision carries reasoning whose cites resolve.

No stage halts the brief (the owner, 2026-09-30), and the brief waits only for intake: a draft_brief the
request asks to be asked first (input.intake) may pause once, in `needs_input`, for a few questions, for
at most the intake wait (settings.brief_intake_wait) and never past cancel_job. Nobody answering is a
recorded default (the questions stay open), never a halt. A stage that raises, that
the model refuses or answers malformed, or that outlives STAGE_TIMEOUT is a
recorded gap — a decision naming the stage, why, and what the job does without
it — and the next stage runs; the job ends `done` with what it has, and
`result.gaps` names what it went on without. A capture that cannot be made
leaves the captured fields `failed` and the drafters draft from what the
document already holds; a scorecard that cannot be made leaves the review out.
"""

from __future__ import annotations

import copy
import logging
import re
import threading
import time
import traceback

from .. import reasoning as rsn, runlog
from ..doc import apply_patch, ctx_data, ctx_decisions, decision, deep_merge
from ..jobs import Abandoned, abandon, abandoned, bounded
from ..model import ModelError
from ..util import TaskError, bad, iso, uid
from . import capture as cap_stage
from . import fill as fill_stage
from . import tender as tender_part
from .clientcat import plan_category
from .drafters import DraftContext, Drafter, _query, run_drafters
from .fields import (KEYS, LABELS, RUBRIC_FIELDS, bare, address, clean, drafter_of, field_map, field_paths, filled, get,
                     group_keys, holder, last_writer, locked, put, read_of, rubric_groups)
from .judge import FIX_MAX, clip, coherence, definition_of_done, failures, judge_field, sentence
from .questions import same_ask
from .rubric import DEPENDENCIES, FAIL, PASS, REVIEW, health, reason_code

log = logging.getLogger("napkin.brief")
TAXONOMY = "reason-codes/1"
STAGE_TIMEOUT = 60 * 60  # seconds a stage may run; one still running is left behind and the job goes on
STALL_TIMEOUT = 10 * 60  # a stage with no run-log event but heartbeats for this long fails the job
IN_FLIGHT = ("waiting", "extracting", "drafting", "judging", "revising")

# A gap's decision: the action of the stage's own work, and the worker who does it.
GAP_ACTION = {"extract": ("capture", "extract"), "context": ("from_research", "synthesise"),
              "draft": ("draft", "drafter"), "judge": ("review", "judge")}
# Why a stage did not finish, in words (no figures: a reasons point states none uncited).
WHY = {"refusal": "the model declined the call", "timeout": "it ran out of time",
       "invalid_output": "the model's answer did not validate", "model": "the model call failed",
       "task": "it could not run", "raised": "it stopped with an error"}
# What the job does without the stage.
WITHOUT = {"extract": "the captured fields stay as the document had them, and the drafters draft from what it holds",
           "context": "the parts the client's words leave empty stay empty, and the drafters draft from what it holds",
           "draft": "no field is drafted, and the Judge reviews what the brief holds",
           "judge": "no draft is written unjudged, and the brief keeps what it had"}


def _why(e) -> tuple[str, str]:
    """(kind, detail) for what a stage raised: a key of WHY, and a short message."""
    if isinstance(e, ModelError):
        kind = {"refusal": "refusal", "timeout": "timeout", "invalid_output": "invalid_output",
                "truncated": "invalid_output"}.get(e.kind, "model")
        return kind, str(e)[:200] or f"the model call failed ({e.kind})"
    if isinstance(e, TaskError):
        return "task", (e.message or e.etype)[:200]
    return "raised", f"{type(e).__name__}: {str(e)[:200]}"


class Chunk:
    def __init__(self, stage, base, patch, read, decisions, facts=(), sources=()):
        self.stage, self.base, self.patch, self.read, self.decisions = stage, base, patch, read, decisions
        self.facts, self.sources = list(facts), list(sources)  # pins the stage researched, and their sources
        self.ids = {d["id"] for d in decisions}


def combine(doc, chunks):
    if not chunks:
        return None
    patch, read, decs, facts, srcs = {}, {}, [], [], []
    for c in chunks:
        patch = deep_merge(patch, c.patch)
        for k, v in c.read.items():
            read.setdefault(k, v)  # what the EARLIEST writer of the path read
        decs += [d for d in c.decisions if d["id"] not in {x["id"] for x in decs}]
        facts += [f for f in c.facts if f["id"] not in {x["id"] for x in facts}]
        srcs += [s for s in c.sources if s["id"] not in {x["id"] for x in srcs}]
    out = {"doc": doc, "base_version": chunks[0].base, "read": read if patch else {}, "data_patch": patch,
           "facts_append": facts, "findings_append": [], "decisions": decs}
    if srcs:
        out["sources_append"] = srcs
    return out


def _known_ids(clan) -> set:
    ids = set()
    for d in ctx_decisions(clan):
        ids.add(d.get("id"))
        for h in d.get("withheld") or []:
            ids.add(h.get("id") if isinstance(h, dict) else h)
    return ids


def _figure_needs_pin(raw):
    """§10.7: a point stating a figure cites the pin holding it. Drop the rest."""
    if not isinstance(raw, dict):
        return raw
    keep = [p for p in raw.get("because") or [] if isinstance(p, dict)
            and not (rsn.states_figure(p.get("point") or "") and not any(str(c).startswith("f_") for c in p.get("cites") or []))]
    return {**raw, "because": keep}


def _quote(s, n=160) -> str:
    s = re.sub(r"\s+", " ", str(s or "")).strip()
    return s if len(s) <= n else s[:n - 1] + "…"


def _snapshot(d):
    """A draft as it stands before a revision rewrites it in place: what the Review agent sent back."""
    s = copy.copy(d)
    s.rejected, s.attention = list(d.rejected), list(d.attention)
    return s


# A model error that passes (a rate limit, an overload, a server error, a time-out) is asked again, with a growing wait,
# before the stage loses the brief over it (limit tests F36/F38, 4 Dec 2026: one 429 ended the extract or the plan). A
# reply cut off at max_tokens is asked again once with twice the room. Brief jobs only; the port's own retry is unchanged.
TRANSIENT = ("rate_limited", "overloaded", "server", "timeout")
BACKOFF = (2.0, 6.0, 15.0)  # seconds before each further try: at most three more, a timeout at most two
MAX_TOKENS_CAP = 64000
# calls that give a cut-off reply more room themselves (planned.py, checkloop.py), and say so on the run log
OWN_ROOM = ("draft_brief_whole", "review_brief", "review_brief_again", "explain_flags")


class PatientModel:
    """The job's model, asked again on a passing error (TRANSIENT, BACKOFF) and once more with room on a cut-off.
    Everything else is the model's own: the same purposes, routes, usage and run log."""

    def __init__(self, model, stopped=None, runlog_of=lambda: runlog.NULL, sleep=None):
        self._m, self._stopped, self._log = model, stopped, runlog_of
        self._sleep = sleep or (lambda s: stopped.wait(s) if stopped is not None else time.sleep(s))

    def __getattr__(self, name):
        return getattr(self._m, name)

    def structured(self, purpose, system, payload, schema, max_tokens=None, **kw):
        tries, roomed = 0, False
        while True:
            try:
                return self._m.structured(purpose, system, payload, schema, max_tokens=max_tokens, **kw)
            except ModelError as e:
                kind = getattr(e, "kind", None)
                if kind == "truncated" and not roomed and max_tokens and purpose not in OWN_ROOM:
                    roomed, max_tokens = True, min(MAX_TOKENS_CAP, int(max_tokens) * 2)
                    self._log().note("model_retry", purpose=purpose, kind=kind, max_tokens=max_tokens)
                    continue
                limit = 2 if kind == "timeout" else len(BACKOFF)
                if kind not in TRANSIENT or tries >= limit or (self._stopped is not None and self._stopped.is_set()):
                    raise
                wait = BACKOFF[tries]
                tries += 1
                self._log().note("model_retry", purpose=purpose, kind=kind, attempt=tries + 1, wait_s=wait)
                self._sleep(wait)
                if self._stopped is not None and self._stopped.is_set():
                    raise


class BriefJob:
    kind = "brief"

    def __init__(self, jid, task, handler, req, caps, *, mats=None, field=None, guidance=None, tender=None):
        self.id, self.task, self.handler = jid, task, handler
        self.doc, self.base, self.clan = req.doc, req.base, req.clan
        if hasattr(caps, "model") and not isinstance(caps.model, PatientModel):  # a passing model error never loses the brief
            caps.model = PatientModel(caps.model, getattr(getattr(caps, "jobs", None), "stopped", None),
                                      lambda: caps.runlog)
        self.caps, self.scope = caps, caps.scope
        self.mats, self.field, self.guidance = mats or [], field, guidance
        self.stages = ["extract", "context", "draft", "judge"] if task == "draft_brief" else ["draft", "judge"]
        try:
            self.data0 = copy.deepcopy(ctx_data(req.clan))
        except RecursionError:  # nested deeper than it can be copied: a bad document (400), not a fault here (500)
            raise bad("the document's data is nested too deeply to read") from None
        self.W = copy.deepcopy(self.data0)
        self.chain = ctx_decisions(req.clan)
        self.fm = field_map(req.clan)
        self.lock = threading.RLock()
        self.cond = threading.Condition(self.lock)
        self.questions, self.questions_id, self.answers = [], None, None  # intake's, while state is needs_input
        self.unattended = False  # the wait ran out: the job went on without answers
        self.ask_end, self.ask_ceiling, self.ask_step = 0.0, 0.0, 0.0  # the open wait's deadline (monotonic), its ceiling, one extension
        self.reason = None  # why a job ended without drafting: "needs_ask" (a thin ask nobody answered; WP02)
        self.state, self.stage_idx = "queued", 0
        self.started_at, self.finished_at, self.error = iso(), None, None
        self.chunks: list[Chunk] = []
        self.stage_errors = []  # [(stage, message)]: the stages that raised or ran out of time
        self.last_change = None
        self.hits, self.proposals, self.notes = [], [], []
        self.locked = {k for k in KEYS if locked(self.data0, k)}
        self.held = {k: holder(self.doc, self.data0, self.chain, k) for k in KEYS if k not in self.locked}
        self.writer = {}  # app key -> the decision id that wrote/proposed it in this job
        self.fields = {}
        for k in KEYS:
            if k in self.locked:
                self.fields[k] = {"state": "kept", "by": None}
            elif task == "draft_brief" or k == field:
                self.fields[k] = {"state": "waiting", "by": None}
            else:
                self.fields[k] = {"state": "done" if filled(get(self.data0, k)) else "absent", "by": None}
        self.capture = None
        # the tender switch (brief/tender.py): what the request asked (True, False, or None: not set), and, once the
        # extract stage has read the material, the tender part it built (None while the switch is off)
        self.tender_asked, self.tender = tender if isinstance(tender, bool) else None, None
        stored = self.data0.get("tender")
        if isinstance(stored, dict) and stored.get("on") is True and isinstance(stored.get("groups"), list):
            self.tender = stored  # a job with no extract stage (regenerate_field, fix_parts) reads the part as it stands
        self.drafts = {}
        self.gaps = []           # [{stage, reason}]: every stage the job went on without
        self.needs_input = {}    # {field: [rubric ids]}: checks left for a person until that field is filled
        self.basis = {}          # {field: "research" | "assumption"}: a context part not in the client's words
        self._abandoned = set()  # stages the job went on without while they still ran (their threads
                                 # are marked by jobs.abandon: nothing they write lands)
        self.thread = threading.Thread(target=self._run, name=f"{task}-{jid}", daemon=True)

    # -- small helpers -----------------------------------------------------------
    def did(self, *parts):
        return uid("d_", self.doc, self.id, *parts)

    def dec(self, parts, kind, action, targets, cites, reasoning, worker, **extra):
        d = decision(self.doc, self.did(*parts), kind, self.handler, action, "", targets, cites,
                     reasoning=reasoning, **extra)
        d["agent"] = f"{self.handler}/{worker}"
        return d

    def set_state(self, keys, state, by):
        with self.lock:
            if abandoned():
                return  # a stage the job went on without does not move the fields any more
            for k in keys:
                if k in self.fields and self.fields[k]["state"] != "kept":
                    self.fields[k] = {"state": state, "by": by}

    def add_chunk(self, stage, patch, decisions, facts=(), sources=(), cancelling=False):
        if abandoned() or (self.caps.jobs.cancelled and not cancelling):
            raise Abandoned(stage)  # the job went on without this stage, or was cancelled: what it would write is dropped
        paths = field_paths(patch)
        for p in paths:  # every field the patch writes is named by a decision's targets (§3)
            a = f"{self.doc}#{address(p)}"
            if any(a in d["targets"] for d in decisions):
                continue
            # a proposal targets its one field only (§10.5): a passage it cites is
            # targeted by a writing decision that cites it, else by the review
            # (and a verdict targets the fields it judges, nothing else)
            writers = [d for d in decisions if d["kind"] == "edit" and d.get("action") != "propose"] or decisions
            owner = None
            if p.startswith("passages."):
                pid = p.split(".", 1)[1]
                owner = next((d for d in writers if pid in (d.get("cites") or [])), None) or \
                    next((d for d in writers if d.get("action") == "review"), None)
            (owner or writers[0])["targets"].append(a)
        self.caps.runlog.decisions(decisions, stage)
        c = Chunk(stage, self.base, copy.deepcopy(patch), read_of(self.W, patch), decisions, facts, sources)
        with self.lock:
            self.chunks.append(c)
            self.W = apply_patch(self.W, patch)
        return c

    # -- the worker ----------------------------------------------------------------
    def start(self):
        self.thread.start()

    def cancel(self) -> bool:
        """A person stopped the job: `cancelled` at once, even while it waits for answers. What it sent
        stays; the fields still in flight are `failed`; one decision says where."""
        with self.lock:
            if self.state not in ("queued", "running", "needs_input"):
                return False
            stage = self.stages[min(self.stage_idx, len(self.stages) - 1)]
            self.state, self.finished_at, self.questions = "cancelled", iso(), []
            self.caps.jobs.stop()
            self.cond.notify_all()
            for k, f in self.fields.items():
                if f["state"] in IN_FLIGHT:
                    self.fields[k] = {"state": "failed", "by": f["by"]}
        self.caps.runlog.gap(stage, "cancelled", "a person cancelled the job")
        action, worker = GAP_ACTION[stage]
        r = rsn.make(f"Stopped at the {stage} stage: a person cancelled the job.",
                     [rsn.point("A person asked to stop the job"), rsn.point(f"Without the rest, {WITHOUT[stage]}")],
                     rsn.certainty("high", "the person asked to stop it"),
                     "the brief is drafted again, or a field is redrafted", only_option="a person stopped it",
                     attention=f"Cancelled at the {stage} stage; what finished before it stays.")
        try:
            self.add_chunk(stage, {}, [self.dec((stage, "cancelled"), "edit", action, [], [], r, worker)],
                           cancelling=True)
        except Exception:  # noqa: BLE001 - the job is cancelled either way
            log.error("%s %s: the cancel could not be recorded", self.task, self.id)
        return True

    def ask(self, questions, wait):
        """Pause for the person (intake): the job is `needs_input` with `questions` until `answer` arrives,
        cancel_job, or `wait` seconds pass. -> ({question id: answer or None}, timed_out). Called from a
        stage; the wait is bounded by `wait`, never by STAGE_TIMEOUT."""
        with self.lock:
            if self.state != "running":
                return {}, False  # cancelled before it asked
            t0 = time.monotonic()
            self.ask_end, self.ask_step, self.ask_ceiling = t0 + wait, wait, t0 + 3 * wait  # "Wait for me": +wait, to 3x
            self.questions, self.answers = copy.deepcopy(questions), None
            self.questions_id = uid("qs_", self.doc, self.id, *[q["id"] for q in questions])
            self.state = "needs_input"
            while self.state == "needs_input" and time.monotonic() < self.ask_end:
                self.cond.wait(timeout=self.ask_end - time.monotonic())
            timed_out = self.state == "needs_input"
            if timed_out:
                self.state, self.unattended = "running", True
            self.questions = []
            return dict(self.answers or {}), timed_out

    def answer(self, clan, inp):
        """answer_question for a brief job: `{questions_id, answers: {question id: text | null}}`. A null, a
        missing id or an empty `answers` is a skip. Raises TaskError: 409 when the job is not waiting (never
        asked, already answered, or went on without), 400 for an answer to no question."""
        with self.lock:
            if self.state != "needs_input":
                why = "; nobody answered in time, so it went on without" if self.unattended else ""
                raise TaskError(409, "job_state", f"job {self.id} is {self.state}, not waiting for an answer{why}")
            if inp.get("questions_id") != self.questions_id:
                raise bad("questions_id is not the job's open questions")
            if inp.get("extend") is True:  # "Wait for me": more time, no answer; the questions stay open
                self.ask_end = min(self.ask_end + self.ask_step, self.ask_ceiling)
                self.cond.notify_all()
                return
            given = inp.get("answers")
            if not isinstance(given, dict):
                raise bad("answers must be an object: {question id: text, or null to skip}")
            ids = {q["id"] for q in self.questions}
            for k, v in given.items():
                if k not in ids:
                    raise bad(f"{k} is not one of the job's questions")
                if v is not None and not isinstance(v, str):
                    raise bad("an answer is text, or null to skip the question")
            for q in self.questions:  # a question that cannot be skipped (a thin ask's first) needs words
                if q.get("skippable") is False and not str(given.get(q["id"]) or "").strip():
                    raise bad(f"{q['id']} needs an answer: {q.get('text') or 'it cannot be skipped'}")
            self.answers = given
            self.state = "running"
            self.cond.notify_all()

    def _run(self):
        with self.lock:
            if self.state == "cancelled":
                return
            self.state = "running"
        rl = self.caps.runlog
        rl.start(self.task, self.doc, self.stages, model=self.caps.model.model_id, engine=type(self).__name__,
                 materials=[{"kind": m.kind, "chars": len(m.text or "") if hasattr(m, "text") else None}
                            for m in self.mats], field=self.field, guidance=bool(self.guidance))
        try:
            for i, stage in enumerate(self.stages):
                with self.lock:
                    if self.state in ("cancelled", "failed"):
                        break
                    self.stage_idx = i
                self._stage(stage)
        except Exception as e:  # the runner itself, not a stage: the job still ends, and says so
            if self.state == "cancelled":
                self._log_end()
                return
            log.error("%s %s runner failed: %s\n%s", self.task, self.id, e, traceback.format_exc())
            self._fail(self.stages[min(self.stage_idx, len(self.stages) - 1)], "internal",
                       f"the job's runner failed ({type(e).__name__})")
            self._log_end()
            return
        with self.lock:
            if self.state not in ("cancelled", "failed"):
                unfinished = self._unfinished()
                if unfinished is not None:  # a brief never ends done with a part empty (WP02): only an outage fails it
                    self._fail(self.stages[min(self.stage_idx, len(self.stages) - 1)], "incomplete", unfinished)
                elif self.stage_errors and not self._has_output():
                    # every stage that could write failed and nothing came of the job: `failed`, with the
                    # first real error (owner, 2026-11-12); a job with any output ends `done` with its gaps
                    stage, message = self.stage_errors[0]
                    self.stage_idx = self.stages.index(stage)
                    self._fail(stage, "stages_failed", message)
                else:
                    self.stage_idx = len(self.stages)
                    self.state, self.finished_at = "done", iso()
        self._log_end()

    def _unfinished(self):
        """(Under the lock.) Why the job may not end `done` though every stage ran, or None. The field-by-field
        job has no such rule; the planned job's is in planned.py."""
        return None

    def _has_output(self) -> bool:
        """(Under the lock.) The job wrote something into the brief: a chunk with a patch or a pin."""
        return any(c.patch or c.facts for c in self.chunks)

    def _log_end(self):
        try:
            res = self.result()
            self.caps.runlog.end(self.state, summary=res.get("summary"), fields=res.get("fields"), error=self.error,
                                 gaps=res.get("gaps"), proposals=len(res.get("proposals") or []))
        except Exception:  # noqa: BLE001 - the log never stops a job
            log.exception("%s %s: the run log's end could not be written", self.task, self.id)

    def _stage(self, stage):
        """One stage, in its own thread for at most STAGE_TIMEOUT. However it
        fails, it is a gap and the next stage runs: never the job's end."""
        with self.lock:
            before = {k: f["state"] for k, f in self.fields.items()}
        rl = self.caps.runlog
        t_stage, waiting_on, stalled = time.monotonic(), None, []

        def no_progress():
            if rl.stalled(STALL_TIMEOUT):
                stalled.append(time.monotonic() - t_stage)
                return True
            return False
        with rl.stage(stage) as st:
            _, err, left = bounded(getattr(self, "stage_" + stage), STAGE_TIMEOUT, f"{self.task}-{self.id}-{stage}",
                                   stop=lambda: self.caps.jobs.cancelled, stalled=no_progress)
            if left is not None and not self.caps.jobs.cancelled:
                waiting_on = rl.waiting_on()
                st.ran_out(time.monotonic() - t_stage, waiting_on)
            elif err is not None:
                st.failed(err)
        if self.caps.jobs.cancelled:
            if left is not None:
                with self.lock:
                    self._abandoned.add(stage)
                    abandon(left)
            return  # cancelled: nothing to record but the cancel itself (cancel)
        if left is not None or err is not None:
            self._unplace(stage, before)
        if left is not None:
            with self.lock:
                self._abandoned.add(stage)
                abandon(left)
            if stalled:  # no progress for STALL_TIMEOUT: the job fails, saying where and on what
                msg = runlog.timeout_message(stage, stalled[0], waiting_on)
                log.error("%s %s %s", self.task, self.id, msg)
                self.stage_errors.append((stage, msg))
                self._fail(stage, "timeout", msg)
                return
            self.stage_errors.append((stage, runlog.timeout_message(stage, time.monotonic() - t_stage, waiting_on)))
            log.warning("%s %s stage %s outlived %ss waiting on %s; going on without it", self.task, self.id, stage,
                        STAGE_TIMEOUT, waiting_on)
            self._gap(stage, "timeout", f"it did not finish within {round(STAGE_TIMEOUT / 60)} minute(s)")
        elif err is not None:
            self.stage_errors.append((stage, f"{stage} failed: {type(err).__name__}: {str(err)[:400]}"))
            kind, detail = _why(err)
            if kind == "raised":
                log.error("%s %s stage %s failed: %s\n%s", self.task, self.id, stage, err,
                          "".join(traceback.format_exception(type(err), err, err.__traceback__)))
            else:
                log.warning("%s %s stage %s did not finish (%s): %s", self.task, self.id, stage, kind, detail)
            self._gap(stage, kind, detail)

    def _unplace(self, stage, before):
        """A stage that did not finish sent nothing: every field it was working
        on (in flight when it began) is `failed`, whatever state it reached,
        and a proposal it made but never sent is withdrawn."""
        worker = GAP_ACTION[stage][1]
        with self.lock:
            sent = set().union(*(c.ids for c in self.chunks))
            for k, st in before.items():
                if st in IN_FLIGHT and self.fields[k]["state"] != "kept" and \
                        (stage != "extract" or self.fm[k]["class"] == "captured"):
                    self.fields[k] = {"state": "failed", "by": worker}
            self.proposals = [p for p in self.proposals if p["decision"] in sent]

    def _gap(self, stage, kind, detail):
        """Record a stage the job goes on without (its fields are `failed`
        already, by `_unplace`): one decision says why and what the job does
        without it. It targets no field, so it never stands as a field's last
        writer (a later job would take it for the field's holder)."""
        action, worker = GAP_ACTION[stage]
        self.caps.runlog.gap(stage, kind, detail[:300])
        with self.lock:
            self.gaps.append({"stage": stage, "reason": kind, "detail": detail[:200]})
            n = len(self.gaps)
        r = rsn.make(f"Went on without the {stage} stage: {WHY[kind]}.",
                     [rsn.point(f"The {stage} stage did not finish: {WHY[kind]}"),
                      rsn.point(f"Without it, {WITHOUT[stage]}")],
                     rsn.certainty("high", "the stage did not finish, so nothing it would have written is in the "
                                           "brief"),
                     "the brief is drafted again, or a field is redrafted",
                     rejected=[rsn.rej(f"stop the brief at the {stage} stage",
                                       "a stopped job leaves the planner with nothing; the later stages run on what "
                                       "there is")],
                     attention=f"The {stage} stage did not finish ({detail[:200]}); {WITHOUT[stage]}.")
        try:
            self.add_chunk(stage, {}, [self.dec((stage, "gap", n), "edit", action, [], [], r, worker)])
        except Exception:  # noqa: BLE001 - recording the gap never stops the job either; result.gaps holds it
            log.error("%s %s: the %s stage's gap decision could not be written", self.task, self.id, stage)

    def _fail(self, stage, etype, message):
        with self.lock:
            if self.state == "cancelled":
                return
            for k, f in self.fields.items():
                if f["state"] in ("waiting", "extracting", "drafting", "judging", "revising"):
                    self.fields[k] = {"state": "failed", "by": f["by"]}
            self.state, self.error, self.finished_at = "failed", {"type": etype, "message": message}, iso()

    # -- replies -------------------------------------------------------------------
    def reply_change(self, clan):
        with self.lock:
            known = _known_ids(clan)
            pending = [c for c in self.chunks if not c.ids <= known]
            change = combine(self.doc, pending)
            if change is None and self.state in ("done", "failed", "cancelled"):
                change = self.last_change
            if change is not None:
                self.last_change = change
            return change

    def view(self):
        with self.lock:
            n = len(self.stages)
            out = {"id": self.id, "state": self.state,
                   "progress": {"done": n if self.state == "done" else min(self.stage_idx, n - 1) if self.state != "failed"
                                else self.stage_idx, "total": n},
                   "stage": self.stages[min(self.stage_idx, n - 1)], "question": None,
                   "started_at": self.started_at, "finished_at": self.finished_at, "error": self.error}
            if self.task == "draft_brief":  # additive: a page coming back tells a draft in place from a first draft
                out["redraft"] = bool(getattr(self, "redraft", False))
            if self.state == "needs_input":  # `question` stays null: it is the Research Tool's one question
                out["questions_id"], out["questions"] = self.questions_id, copy.deepcopy(self.questions)
                # the wait's clock, additive (middleware-api §10.6): seconds left now, and whether "Wait for me" still adds time
                out["questions_left_s"] = max(0, round(self.ask_end - time.monotonic()))
                out["questions_can_extend"] = self.ask_end < self.ask_ceiling
            if self.reason:  # additive (middleware-api §10, S3): why it ended without a draft
                out["reason"] = self.reason
            return out

    def result(self):
        with self.lock:
            fields = copy.deepcopy(self.fields)
            props = copy.deepcopy(self.proposals)
            gaps = copy.deepcopy(self.gaps)
            v = self.view()
        drafting = [k for k, f in fields.items() if f["state"] == "drafting"]
        if v["state"] == "done":
            done = sum(1 for f in fields.values() if f["state"] == "done" and f["by"])
            s = (f"Brief drafted: {done} field(s) written, {len(props)} proposed, "
                 f"{sum(1 for f in fields.values() if f['state'] == 'failed')} failed.") if self.task == "draft_brief" \
                else self._regen_summary(fields)
        elif v["state"] == "failed":
            s = f"Failed at {v['stage']}: {self.error['message']}"
        elif v["state"] == "cancelled" and self.reason == "needs_ask":
            s = (self.error or {}).get("message") or "Nothing drafted: the ask needs a little more."
        elif v["state"] == "cancelled":
            s = f"Cancelled at the {v['stage']} stage: what finished before it is in the brief."
        elif v["state"] == "needs_input":
            s = "A few questions before the draft: answer them, or skip."
        elif v["stage"] == "draft" and drafting:
            s = f"Drafting {len(drafting)} field(s) in parallel."
        else:
            s = {"extract": "Reading the material.", "context": "Filling what the material leaves open.",
                 "draft": "Drafting.", "judge": "The Judge is reviewing."}[v["stage"]]
        out = {"summary": s, "fields": fields, "proposals": props}
        if gaps:  # display only: what the job went on without, and why (§10.11)
            out["gaps"] = gaps
            if v["state"] == "done":
                out["summary"] += " Went on without: " + "; ".join(
                    f"{g['stage']} ({WHY.get(g['reason'], g['reason'])})" for g in gaps) + "."
        if self.tender and v["state"] == "done" and self.task == "draft_brief":  # where the bid facts went
            rows, missing = tender_part.counts(self.tender["groups"])
            out["summary"] += (f" It is a tender: {rows} bid fact(s) are kept in the tender part, in the tender's own words"
                               + (f", and {missing} it does not state are questions for the buyer." if missing else "."))
        unread = [m for m in self.mats if not m.readable] if v["state"] == "done" else []
        if unread:  # said in the summary too, not only on the capture decision (stress test, 2026-12-24)
            out["summary"] += (f" {cap_stage.unread_note(unread)}, so the brief was written without "
                               f"{'it' if len(unread) == 1 else 'them'}.")
        return out

    def _regen_summary(self, fields):
        f = fields.get(self.field, {})
        st = f.get("state")
        if st == "done":
            return f"Redrafted the {bare(self.field)}."
        if st == "proposed":
            return f"Proposed a new {bare(self.field)}: a person holds it, so it was not written."
        if st == "failed":
            return f"The {bare(self.field)} failed the Judge twice and was not written: {'; '.join(self.notes) or 'see the verdict'}."
        return f"Nothing supports the {bare(self.field)}: {'; '.join(self.notes) or 'the capture holds nothing for it'}."

    # =============================================================================
    # extract
    # =============================================================================
    def _nothing_readable(self, tnotes):
        """Not one material could be read: the stage fails, a gap, and the job goes on with what the brief holds. The
        planned job ends instead when the brief holds nothing either (planned.py)."""
        raise TaskError(400, "invalid_input", "nothing readable: " + "; ".join(tnotes or ["no text"]))

    def stage_extract(self):
        captured = [k for k in KEYS if self.fm[k]["class"] == "captured"]
        self.set_state([k for k in captured if k not in self.locked], "extracting", "extract")
        view = self.caps.capture_view()  # model + job only: no retrieval, research or layers (RAG-free)
        tnotes = cap_stage.transcribe(view, self.mats)
        readable = [m for m in self.mats if m.readable]
        if not readable:
            return self._nothing_readable(tnotes)
        # Capture and scorecard read the same source material concurrently.
        from concurrent.futures import ThreadPoolExecutor
        # The tender switch (brief/tender.py): a person's choice, else the material's own words, now that the files are read.
        is_tender, set_by = tender_part.switch(self.tender_asked, self.data0.get("tender"),
                                               "\n\n".join(m.text for m in readable)[:cap_stage.MAX_CHARS])
        with ThreadPoolExecutor(max_workers=2) as ex:
            f_score = ex.submit(cap_stage.run_scorecard, view, self.mats)
            cap = cap_stage.run_capture(view, self.mats, tender=tender_part.CAPTURE) if is_tender \
                else cap_stage.run_capture(view, self.mats)
        try:
            score = f_score.result()
        except Exception as e:  # the capture stands; the review waits for a scorecard that can be made
            kind, detail = _why(e)
            log.warning("%s %s: the scorecard did not answer (%s): %s", self.task, self.id, kind, detail)
            with self.lock:
                self.gaps.append({"stage": "extract", "reason": kind, "detail": f"the scorecard: {detail[:180]}"})
            score = None
            tnotes = list(tnotes) + [f"The scorecard could not be made ({WHY[kind]}); the review has none."]
        cap = self._after_capture(cap)  # a thin ask: asked first, or the job ends needs_ask with nothing written (WP02)
        if cap is None:
            return
        readable = [m for m in self.mats if m.readable]  # an answer to the thin ask is a material too
        self.capture = cap
        mats_by = {m.id: m for m in self.mats}
        wb = cap_stage.working_brief(cap["items"], cap["named"])
        t = iso()
        patch, decisions, written, abstained = {}, [], [], []
        new = [m for m in self.mats if not m.known]
        if new:
            from .provenance import doc_allows
            keep = doc_allows(self.clan, "prompt_text")
            patch["materials"] = {m.id: m.entry(t, with_text=keep) for m in new}
        patch["capture"] = {"built_at": t, "handler": self.handler, "items": cap["items"], "gaps": cap["gaps"],
                            "how_to_win": cap["how_to_win"], "ledger": cap["ledger"]}
        if score is not None:
            patch["review"] = {"built_at": t, "handler": self.handler, "based_on": {"version": self.base},
                               "scorecard": score}
        mat_ids = [m.id for m in readable]
        unread = [m.id for m in self.mats if not m.readable]
        led = cap["ledger"]
        # the capture decision
        because = [rsn.point(f"Read {m.name} ({m.kind}{', a vision transcription' if m.transcribed else ''}): "
                             f"{sum(1 for i in cap['items'].values() if i['material_id'] == m.id)} item(s) captured",
                             m.id) for m in readable]
        attn = list(tnotes)
        if cap["dropped"]:
            because.append(rsn.point(f"{cap['dropped']} item(s) offered as the client's words were dropped: their "
                                     f"quotes are not in the material", mat_ids))
            attn.append(f"{cap['dropped']} captured item(s) failed the verbatim check and were dropped.")
        if unread:
            because.append(rsn.point(f"{len(unread)} attachment(s) had nothing readable and ground nothing", unread))
            attn.append(f"{len(unread)} attachment(s) could not be read.")
        if led["coverage_pct"] < 85:
            attn.append(f"The no-loss ledger maps {led['coverage_pct']}% of the material's sentences; "
                        f"{len(led['unmapped'])} have no home in the capture.")
        cov = led["coverage_pct"]
        lvl = "high" if cov >= 85 and not cap["dropped"] else "low" if cov < 50 else "medium"
        # per captured field
        for k in captured:
            if k in self.locked:
                continue
            got = wb.get(k)
            value = clean(k, got["value"]) if got else None
            if value is not None and cap_stage.echoes_request(
                    value, [cap["items"][c].get("quote") or "" for c in got["caps"]] + [got.get("quote") or ""]):
                value = None  # the person's request to the crew, not the client's brief
                self.notes.append(f"The Knowledge agent left the {LABELS[k]} empty: what was there only restated the request.")
            if value is None:
                abstained.append(k)
                self.set_state([k], "absent", "extract")
                continue
            cites = list(got["caps"]) + list(got["mats"])
            why_c = cap_stage.capture_certainty(cap["items"], got["caps"], mats_by)
            pts = [rsn.point(f"The client wrote: “{_quote(cap['items'][c].get('quote') or cap['items'][c]['value'])}”"
                             + (" (inferred)" if cap["items"][c]["status"] == "assumption" else ""), c)
                   for c in got["caps"]]
            if not pts:
                pts = [rsn.point(f"The material names it: “{_quote(got.get('quote') or value)}”", got["mats"])]
            r = rsn.make(f"Wrote the {LABELS[k]} from the client's own words.", pts,
                         rsn.certainty(*why_c), "the client's material says otherwise, or a person edits it",
                         only_option="the value is what the client wrote")
            if self.held.get(k):
                d = self.dec(("propose", k), "edit", "propose", [k], cites, r, "extract", proposed_value=value)
                decisions.append(d)
                self.proposals.append({"field": k, "value": value, "decision": d["id"]})
                self.writer[k] = d["id"]
                self.set_state([k], "proposed", "extract")
                abstained.append(k)
                continue
            if value == get(self.W, k):
                self.set_state([k], "done", "extract")  # already what the client wrote: nothing to write
                abstained.append(k)
                continue
            d = self.dec(("extract", k), "edit", "extract", [k], cites, r, "extract")
            decisions.append(d)
            put(patch, k, value)
            self.writer[k] = d["id"]
            written.append(k)
            self.set_state([k], "done", "extract")
        cr = rsn.make(f"Captured the client's words: {len(cap['items'])} item(s) from {len(readable)} material(s); the "
                      f"no-loss ledger maps {cov}% of their sentences.", because,
                      rsn.certainty(lvl, "ledger coverage and verified quotes: "
                                    f"{cov}% mapped, {cap['dropped']} unverified item(s) dropped"),
                      "more material arrives, or a person edits the capture",
                      only_option="the capture records what the material says and nothing else",
                      attention=" ".join(attn) or None)
        cdec = self.dec(("capture",), "edit", "capture", ["capture"] + [f"materials[{m.id}]" for m in new], mat_ids, cr,
                        "extract", material_read=mat_ids, unread=unread, abstained=abstained)
        scored = []
        if score is not None:
            sm = score["single_mindedness"]
            not_pass = [d for d in score["dimensions"] if d["verdict"] != "pass"]
            sp = [rsn.point(f"{d['dimension'].replace('_', ' ')}: {d['verdict']}"
                            + (f" — “{_quote(d['evidence'], 100)}”" if d.get("evidence") else ""), mat_ids)
                  for d in not_pass]
            sp = sp or [rsn.point("All seven dimensions pass", mat_ids)]
            sp.append(rsn.point(f"Overall: {score['summary']}", mat_ids))
            sr = rsn.make(f"Scored the client's brief on the seven BetterBriefs dimensions: "
                          f"{sum(1 for d in score['dimensions'] if d['verdict'] == 'pass')} pass, "
                          f"{sum(1 for d in score['dimensions'] if d['verdict'] == 'vague')} vague, "
                          f"{sum(1 for d in score['dimensions'] if d['verdict'] == 'missing')} missing.", sp,
                          rsn.certainty("medium",
                                        "a model judged the brief; every quoted evidence was checked verbatim"),
                          "the client's brief is revised", only_option="the scorecard judges the material as it stands",
                          attention=(f"The brief bundles {len(sm['split_into']) or 'several'} strategies; consider "
                                     f"splitting it." if sm["verdict"] == "multiple" else None))
            sdec = self.dec(("score",), "edit", "score", ["review"], mat_ids, sr, "judge")  # the Judge's review
            scored = [sdec]
        self.add_chunk("extract", patch, [cdec] + scored + self._tender_part(cap, is_tender, set_by, patch, t) + decisions)

    def _tender_part(self, cap, on, set_by, patch, t):
        """The tender part (brief/tender.py), into the extract stage's patch: built by code from the capture's items when
        the switch is on. A person's "not a tender" is stored so the material does not turn it back on. With the switch
        off and nobody having set it, nothing is written. -> its decision, in a list (empty when nothing is written)."""
        rl = self.caps.runlog
        if not on:
            self.tender = None
            had = self.data0.get("tender") if isinstance(self.data0.get("tender"), dict) else {}
            if set_by != "person" or (had.get("on") is False and had.get("set_by") == "person"):
                return []
            patch["tender"] = {"on": False, "set_by": "person"}
            rl.note("tender", on=False, set_by="person")
            r = rsn.make("Left the tender part out: a person said this brief is not a tender.",
                         [rsn.point("The tender switch was turned off by a person")],
                         rsn.certainty("high", "a person's choice"), "a person turns the tender switch on",
                         only_option="the switch is the person's")
            return [self.dec(("tender",), "edit", "tender", ["tender"], [], r, "extract")]
        groups = tender_part.build(cap["items"], cap.get("tags") or {}, self.mats)
        partial = sum(len(m.text) for m in self.mats if m.readable) > cap_stage.MAX_CHARS
        self.tender = {"on": True, "set_by": set_by, "built_at": t, "handler": self.handler, "groups": groups,
                       "partial": partial}
        patch["tender"] = self.tender
        rows, missing = tender_part.counts(groups)
        rl.note("tender", on=True, set_by=set_by, rows=rows, tagged=len(cap.get("tags") or {}), partial=partial,
                groups={g["id"]: len(g["rows"]) for g in groups},
                missing=[m["kind"] for g in groups for m in g["missing"]])
        mat_ids = [m.id for m in self.mats if m.readable]
        pts = [rsn.point(f"{g['label']}: {len(g['rows'])} fact(s), each in the tender's own words",
                         [r["cap"] for r in g["rows"]][:40]) for g in groups if g["rows"]]
        pts.append(rsn.point("A person said this brief is a tender" if set_by == "person" else
                             "The client's material reads as a tender, so the tender switch turned on", mat_ids))
        attn = [f"{tender_part.NOT_STATED}: {', '.join(m['label'].lower() for g in groups for m in g['missing'])}. "
                "Each is a question for the buyer."] if missing else []
        if set_by == "material":
            attn.append("The switch was turned on from the material: turn it off if this is not a tender.")
        if partial:
            attn.append(f"The material is longer than the {cap_stage.MAX_CHARS:,} characters read: check the rest of the "
                        "tender by hand.")
        attn.append("Bid rules are kept in the tender part, not in Mandatories or Budget & scope.")
        r = rsn.make(f"Kept {rows} bid fact(s) from the tender in the tender part, in the tender's own words.", pts,
                     rsn.certainty("medium" if partial else "high",
                                   "every row is a captured fact whose quote was found word for word in the material"),
                     "more of the tender arrives, or a person turns the tender switch off",
                     only_option="the rows are the tender's own sentences, sorted by kind", attention=" ".join(attn))
        return [self.dec(("tender",), "edit", "tender", ["tender"], [c for p in pts for c in p.get("cites") or []], r,
                         "extract")]

    def _buyer_questions(self, questions):
        """`questions` with the tender part's questions for the buyer after them (tender.with_asks): none unless the
        tender switch is on."""
        if not self.tender:
            return questions
        out = tender_part.with_asks(questions, tender_part.asks(self.tender["groups"]))
        if len(out) > len(questions):
            self.caps.runlog.note("tender_asks", added=len(out) - len(questions))
        return out

    def _after_capture(self, cap):
        """The capture, before anything is written from it. -> it (possibly with a person's answers added), or None
        when the job ends here. The field-by-field job takes it as it is."""
        return cap

    # =============================================================================
    # context: what the client's words leave empty, from the research or assumed
    # =============================================================================
    def stage_context(self):
        empty = [k for k in KEYS if k in fill_stage.PARTS and self.fm[k]["class"] == "captured"
                 and k not in self.locked and not self.held.get(k) and not filled(get(self.W, k))]
        if not empty:
            return
        view = fill_stage.research_view(self.clan, self.data0)
        researched = bool(view["facts"] or view["findings"] or view["research"])
        with self.lock:
            prev = {k: dict(self.fields[k]) for k in empty}
        self.set_state(empty, "drafting", "synthesis" if researched else "drafter")
        said = "\n\n".join(m["text"] for m in cap_stage.material_payload(self.mats))
        working = {k: v for k, v in self._values().items() if self.fm[k]["class"] == "captured" and filled(v)}
        got = fill_stage.fill(self.caps.model, said, working, empty, view)
        patch, decisions = {}, []
        for k in empty:
            r = got.get(k)
            if r is None:  # left as the capture left it
                with self.lock:
                    if self.fields[k]["state"] != "kept":
                        self.fields[k] = prev[k]
                continue
            research = r["basis"] == "research"
            lab = fill_stage.label(k)
            pts = [rsn.point(r["why"] or (f"The research it cites" if research else "What is generally known about "
                                          "this brand and category"), r["cites"])]
            rr = rsn.make(f"Wrote the {lab} from the research." if research
                          else f"Proposed the {lab} as an assumption: the client's words do not give it.", pts,
                          rsn.certainty("medium" if research else "low",
                                        "rests on the research facts it cites" if research
                                        else "a planner's assumption, nothing in the brief or the research behind it"),
                          "the client says otherwise, the research changes, or a person edits it",
                          only_option="the client's words leave it empty",
                          attention=("From the research, not the client's words: check it against the facts it "
                                     "cites." if research else
                                     "An assumption, not the client's words: confirm it with the client."))
            d = self.dec(("context", k), "edit", "from_research" if research else "assume", [k], r["cites"], rr,
                         "synthesise" if research else "drafter", basis=r["basis"])
            decisions.append(d)
            put(patch, k, r["value"])
            self.writer[k] = d["id"]
            self.basis[k] = r["basis"]
            self.set_state([k], "done", "synthesis" if research else "drafter")
        if decisions:
            self.add_chunk("context", patch, decisions)

    # =============================================================================
    # draft
    # =============================================================================
    def _groups(self):
        """(group, [keys not locked], rubric id, loop) for the drafted fields in play."""
        out, seen = [], set()
        for k in KEYS:
            if self.fm[k]["class"] != "drafted":
                continue
            g = drafter_of(self.fm, k)
            if g in seen:
                continue
            seen.add(g)
            keys = [x for x in group_keys(self.fm, g) if x not in self.locked]
            if self.task == "regenerate_field":
                if self.field not in keys:
                    continue
                keys = [self.field]
            if keys and self.fm[keys[0]].get("rubric") in RUBRIC_FIELDS:
                out.append((g, keys, self.fm[keys[0]]["rubric"], self.fm[keys[0]].get("loop") or "loop5_proposition"))
        return out

    def _values(self):
        return {k: get(self.W, k) for k in KEYS}

    def _context(self):
        items = (self.capture or {}).get("items") or ((self.W.get("capture") or {}).get("items") or {})
        working = {k: v for k, v in self._values().items() if self.fm[k]["class"] == "captured" and filled(v)}
        return DraftContext(self.caps, working, items, self.clan, guidance=self.guidance, current=self._values(),
                            category=plan_category(getattr(self, "plan_out", None)))   # None unless it planned

    def stage_draft(self):
        if self.task == "regenerate_field" and self.fm[self.field]["class"] != "drafted":
            return  # a captured field is re-derived from the capture; the composed one is recomposed (judge stage)
        plan_ = self._groups()
        self.ctx = self._context()
        plan = [Drafter(self.ctx, g, keys, rid, loop,
                        only_leaf=self.field if self.task == "regenerate_field" and "." in self.field
                        and g != self.field else None) for g, keys, rid, loop in plan_]
        self.plan = {d.group: d for d in plan}
        keys_of = {g: keys for g, keys, _, _ in plan_}

        def on_state(group, state):
            if "draft" in self._abandoned:
                return  # the job went on without this stage
            st = {"drafting": "drafting", "drafted": "waiting", "failed": "failed"}[state]
            self.set_state(keys_of[group], st, "drafter")

        drafts = run_drafters(self.ctx, plan, on_state)
        if "draft" in self._abandoned:
            return
        self.drafts = drafts
        self.hits += self.ctx.hits

    # =============================================================================
    # judge
    # =============================================================================
    def stage_judge(self):
        values = self._values()
        drafts = getattr(self, "drafts", {}) or {}
        skip_regen = False
        if self.task == "regenerate_field":
            cls = self.fm[self.field]["class"]
            if cls == "captured":
                items = (self.W.get("capture") or {}).get("items") or {}
                got = cap_stage.working_brief(items, {}).get(self.field)
                self.rederived = got
                if got and clean(self.field, got["value"]) is not None:
                    values[self.field] = clean(self.field, got["value"])
                else:
                    skip_regen = True
                    self.notes.append("the capture holds nothing for it" if items else "the document has no capture")
                    self.set_state([self.field], "absent", "extract")
            elif cls == "drafted":
                d = next((x for x in drafts.values() if self.field in x.keys), None)
                if d is None or d.error:
                    skip_regen = True
                    self.notes.append(f"the drafter failed ({d.error if d else 'no drafter'})")
                    self.set_state([self.field], "failed", "drafter")
        for g, d in drafts.items():
            if d.error:
                continue
            for k in d.keys:
                values[k] = clean(k, d.leaf(k))
        judge_only = self.fm[self.field].get("rubric") if self.task == "regenerate_field" else None
        # regenerate_field of a field with no rubric (open questions, project name, client): nothing to judge
        judging = not (self.task == "regenerate_field" and judge_only is None)
        ctx = getattr(self, "ctx", None) or self._context()
        g = ctx.gist()
        q7, _ = _query("loop7_qa", g, values.get("single_minded_proposition") or values.get("insight"), "judge")
        loop7, l7notes = ctx.retrieve("loop7_qa", q7, None) if judging and ctx.caps.retrieval.configured else ({}, [])
        self.hits += [h for h in ctx.hits if h not in self.hits]
        rules = [{"id": pid, "citation": p["citation"], "text": p["text"]} for pid, p in list(loop7.items())[:4]]
        rule_ids = [r["id"] for r in rules]
        passages_out = {}
        patch, decisions, verdicts = {}, [], []
        field_results, judged_out = [], {}
        failed_keys, bad_captured = [], []
        model = self.caps.model

        def edit_ref(k):
            return self.writer.get(k) or last_writer(self.doc, self.chain, k) or f"{self.doc}#{k}"

        for rid, keys in (rubric_groups(self.fm) if judging else []):
            if judge_only is not None and rid != judge_only:
                continue
            live = [k for k in keys if k not in self.locked and filled(values.get(k))]
            if self.task == "regenerate_field":
                live = [k for k in live if k == self.field and not skip_regen]
            if not live:
                for k in keys:
                    if k not in self.locked:
                        judged_out[k] = {"outcome": "absent", "checks": []}
                    else:
                        judged_out[k] = {"outcome": "kept", "checks": []}
                continue
            prev = {k: dict(self.fields[k]) for k in live}
            self.set_state(live, "judging", "judge")
            res = judge_field(model, rid, values, rules)
            fails = failures(res)
            drafted = next((d for d in drafts.values() if d.rid == rid and not d.error), None)
            outcome = "passed" if not fails else "failed"
            first_clean = not fails and all(c["status"] == PASS for c in res["checks"])
            sent_back = None  # (the draft the Review agent sent back, its checks, its failures) once the Brief agent revised it
            if fails and drafted is not None:
                self.set_state(live, "revising", "drafter")
                dr = self.plan[drafted.group]
                before, res0, fails0 = _snapshot(drafted), res, fails
                drafted = dr.revise(drafted, fails, insight=values.get("insight"))
                if drafted.revised:
                    sent_back = (before, res0, fails0)
                    for k in drafted.keys:
                        values[k] = clean(k, drafted.leaf(k))
                    self.set_state(live, "judging", "judge")
                    res = judge_field(model, rid, values, rules)
                    fails = failures(res)
                outcome = "revised" if not fails else "failed"
            field_results.append(res)
            for k in keys:
                judged_out[k] = {"outcome": outcome if k in live else ("kept" if k in self.locked else "absent"),
                                 "checks": [{x: c[x] for x in ("check", "method", "status", "note", "fix") if x in c}
                                            for c in res["checks"]]}
            # place the value: drafted -> write / propose. One that failed twice
            # is written too, flagged with the Judge's reasons for a person to
            # accept, edit or redo: an empty part helps nobody.
            refs = {}
            if drafted is not None:
                if fails:
                    failed_keys += live
                    self.notes.append(clip("; ".join(f"{f['check']}: {f['reason']}" for f in fails), FIX_MAX))
                # the loop as it happened: the draft the Review agent sent back, its verdict on it, then the rewrite
                answers, note = None, ""
                if sent_back is not None:
                    before, res0, fails0 = sent_back
                    back = self._place_draft(before, live, res0, False, patch, decisions, passages_out,
                                             record_only=True)
                    sent = self._verdict(rid, live, res0, fails0, "sent_back", [back[k] for k in live if k in back],
                                         rule_ids if res0["model_ran"] else [])
                    decisions.append(sent)
                    answers = sent["id"]
                    note = clip("; ".join(sentence(f"{f['check']}: {f['reason']}")
                                          + (f" Fix: {sentence(f['fix'])}" if f.get("fix") else "")
                                          for f in fails0[:2]), 300)
                refs = self._place_draft(drafted, live, res, first_clean, patch, decisions, passages_out,
                                         failed=fails, answers=answers, note=note)
                if sent_back is not None:
                    for k, did in back.items():
                        next(x for x in decisions if x["id"] == did)["superseded_by"] = refs[k]
                for c in res["checks"]:
                    if c.get("needs"):
                        self.needs_input.setdefault(c["needs"], []).append(rid)
            elif self.task == "regenerate_field" and self.fm[self.field]["class"] == "captured" and self.field in live:
                refs = self._place_rederived(values[self.field], patch, decisions)
                if fails:
                    bad_captured.append((self.field, fails))
            else:
                if fails:
                    bad_captured += [(k, fails) for k in live if self.fm[k]["class"] == "captured"]
                with self.lock:
                    for k in live:  # judged, not rewritten: back to what the field's state was
                        self.fields[k] = prev[k] if prev[k]["state"] not in ("waiting", "judging") else \
                            {"state": "done", "by": "judge"}
            cites = [refs.get(k) or edit_ref(k) for k in live]
            verdicts.append(self._verdict(rid, live, res, fails, outcome, cites, rule_ids if res["model_ran"] else []))
        # coherence, over the brief as it would stand
        only = {judge_only} if judge_only else None
        coh, coh_ran, coh_err = coherence(model, {k: v for k, v in values.items() if k not in failed_keys}, rules,
                                          only) if judging else ([], False, None)
        for c in coh:
            if c["status"] != FAIL:
                continue
            keys = [k for rid in c["fields"] for k in dict(rubric_groups(self.fm)).get(rid, [])
                    if filled(values.get(k)) and k not in self.locked and k not in failed_keys]
            if not keys:
                continue
            cites = [self.writer.get(k) or edit_ref(k) for k in keys]
            verdicts.append(self._coherence_verdict(c, keys, cites, rule_ids if c["method"] == "llm" else []))
        decisions += verdicts
        for r in rule_ids:
            if any(r in v["cites"] for v in verdicts):
                passages_out[r] = loop7[r]
        # open questions (written whole)
        if self.task == "regenerate_field" and self.field == "open_questions":
            prev = ((self.W.get("review") or {}).get("judge") or {}).get("fields") or {}
            for fk, fr in prev.items():
                if fk in self.fm and fr.get("outcome") == "failed":
                    bad = [c for c in fr.get("checks") or [] if c.get("status") == FAIL]
                    if self.fm[fk]["class"] == "drafted":  # kept and flagged, or never written
                        failed_keys.append(fk)
                    elif self.fm[fk]["class"] == "captured" and bad:
                        bad_captured.append((fk, [{"check": bad[0]["check"], "reason": bad[0].get("note") or ""}]))
        if self.task == "draft_brief" or self.field == "open_questions":
            self._questions(values, failed_keys, bad_captured, verdicts, patch, decisions)
        # review, again: a deliberate rewrite with a new decision id (draft_brief only)
        evaluation = any(i.get("key") == "evaluation_criteria"
                         for i in ((self.W.get("capture") or {}).get("items") or {}).values())
        high = len(failed_keys) + sum(1 for q in ((self.capture or {}).get("open_questions") or [])
                                      if q.get("priority") == "blocker")
        dod = definition_of_done(field_results, coh, values, evaluation, high)
        hp = health(field_results, dod, high)
        if self.task == "draft_brief" and isinstance(self.W.get("review"), dict) and self.W["review"].get("scorecard"):
            review = copy.deepcopy(self.W["review"])
            review.update(built_at=iso(), handler=self.handler, based_on={"version": self.base},
                          judge={"reason_codes_version": "1", "fields": judged_out,
                                 "dependencies": [{"id": c["id"], "status": c["status"], "note": c["note"]}
                                                  for c in coh if c["id"] in DEPENDENCIES],
                                 "definition_of_done": dod, "health": hp})
            patch["review"] = review
            vids = [v["id"] for v in verdicts]
            pts = [rsn.point(f"The Judge's health score is {hp}/100, computed from the rubric checks", vids or
                             [f"{self.doc}#review"])]
            bad = [v for v in verdicts if v.get("polarity") == "bad"]
            if bad:
                pts.append(rsn.point(f"{len(bad)} bad verdict(s) stand and wait for a person", [v["id"] for v in bad]))
            rr = rsn.make("Recorded the Judge's review of the brief.", pts,
                          rsn.certainty("high", "computed by code from the checks and verdicts"),
                          "a field changes and the Judge runs again", only_option="the review records what the Judge found",
                          attention=coh_err or (f"{len(bad)} bad verdict(s) to answer before the brief locks." if bad else None))
            decisions.append(self.dec(("review",), "edit", "review", ["review"], vids, rr, "judge"))
        for pid, p in passages_out.items():
            patch.setdefault("passages", {})[pid] = p
        if decisions:
            self.add_chunk("judge", patch, decisions)
        with self.lock:
            for k, f in self.fields.items():
                if f["state"] in ("waiting", "judging", "revising", "drafting"):
                    self.fields[k] = {"state": "absent" if not filled(get(self.W, k)) else "done", "by": "judge"}

    # -- placing a judged value ------------------------------------------------------
    def _drafted(self, group, answers=None):
        """What a draft decision says it did, and what steered it: the Review agent's note it answers, and
        the planner's ask (a redraft comes with one). The history's line names the person's part."""
        on = (["the Review agent's note"] if answers else []) + (["your ask"] if self.guidance else [])
        return (f"{'Rewrote' if answers else 'Drafted'} the {LABELS.get(group, group)}"
                + (f" on {' and '.join(on)}" if on else "") + ".")

    def _steer_points(self, live, answers=None, note=""):
        """The points that say what steered a draft, each cited: the planner's ask in their own
        words, against the parts it is about; the Review agent's note, against its verdict."""
        pts = []
        if self.guidance:
            pts.append(rsn.point(f"Your ask: “{clip(self.guidance, 300)}”", [f"{self.doc}#{k}" for k in live]))
        if answers:
            pts.append(rsn.point(f"The Review agent's note: {note or 'rewrite it'}", [answers]))
        return pts

    def _place_draft(self, d, live, res, first_clean, patch, decisions, passages_out, failed=(),
                     record_only=False, answers=None, note="") -> dict:
        """Write (or propose) a judged draft; `failed`, the checks it still
        fails, flag it for a person. `record_only` keeps a draft the Review agent sent back
        in the chain without writing it; `answers` names its verdict on it,
        which this draft answers, and `note` what it said. -> {key: decision id}."""
        raw = _figure_needs_pin(d.grounds)
        fallback = [rsn.point(f"Precedent: {p['citation']}", pid) for pid, p in list(d.passages.items())[:2]] or \
                   [rsn.point("Drafted from the working brief's captured fields")]
        action = "regenerate" if self.task == "regenerate_field" else "draft"
        attn = list(d.attention)
        if failed:
            attn.insert(0, "The Review agent's checks still fail after one revision: " + " ".join(
                sentence(f"{f['check']}: {f['reason']}") + (f" Fix: {sentence(f['fix'])}" if f.get("fix") else "")
                for f in failed[:3]) + " Check it, edit it, or ask for another draft.")
        r, notes = rsn.from_model(raw, decided=self._drafted(d.group, answers), known=d.known,
                                  certainty_=rsn.certainty("low", "placeholder"), fallback=fallback,
                                  would_change_if="the working brief changes, or a person rewrites it",
                                  rejected=d.rejected, only_option="one draft was written",
                                  attention=" ".join(attn) or None)
        r["because"] += self._steer_points(live, answers, note)
        cites = [c for p in r["because"] for c in p.get("cites") or []]
        psg = [c for c in cites if c.startswith("psg_") and c in d.passages]
        packs = {d.passages[c]["pack"] for c in psg}
        pins = [c for c in cites if c.startswith("f_")]
        if record_only:
            lvl, why = "low", "The Review agent sent it back"
        elif failed:
            lvl, why = "low", "fails the Judge's checks after one revision"
        elif not psg:
            lvl, why = "low", "grounded in no passage"
            if not attn:
                r["attention"] = ((r.get("attention") or "") + " Drafted without a cited precedent passage.").strip()
        elif d.revised:
            lvl, why = "medium", "passed the Judge after one revision"
        elif first_clean and (len(packs) >= 2 or pins):
            lvl, why = "high", "every rubric check passed first time; grounded in two packs, or a pin and a passage"
        else:
            lvl, why = "medium", "passed with checks left for a person, or grounded in one pack"
        r["certainty"] = rsn.certainty(lvl, why)
        for pid in psg:
            passages_out[pid] = d.passages[pid]
        for c in pins:
            pin = next((p for p in self.ctx.pins if p["id"] == c), None)
            if pin:
                self.hits.append({"id": c, "scope": pin.get("layer") or "brand", "source": pin.get("origin") or c})
        refs = {}
        write = [k for k in live if not self.held.get(k)]
        propose = [k for k in live if self.held.get(k)]
        back = ("first",) if record_only else ()
        if write:
            dd = self.dec((action, d.group, self.task) + back, "edit", action, write, cites, copy.deepcopy(r),
                          "drafter")
            decisions.append(dd)
            for k in write:
                refs[k] = dd["id"]
                if record_only:
                    continue
                put(patch, k, clean(k, d.leaf(k)))
                self.writer[k] = dd["id"]
            if not record_only:
                self.set_state(write, "done", "judge")
        for k in propose:
            v = clean(k, d.leaf(k))
            dp = self.dec(("propose", k, self.task) + back, "edit", "propose", [k], cites, copy.deepcopy(r),
                          "drafter", proposed_value=v)
            decisions.append(dp)
            refs[k] = dp["id"]
            if record_only:
                continue
            self.proposals.append({"field": k, "value": v, "decision": dp["id"]})
            self.writer[k] = dp["id"]
            self.set_state([k], "proposed", "judge")
        return refs

    def _place_rederived(self, value, patch, decisions) -> dict:
        k, got = self.field, self.rederived
        items = (self.W.get("capture") or {}).get("items") or {}
        pts = [rsn.point(f"The client wrote: “{_quote(items[c].get('quote') or items[c]['value'])}”", c)
               for c in got["caps"] if c in items] or [rsn.point("Re-derived from the capture", got["mats"])]
        r = rsn.make(f"Re-derived the {LABELS[k]} from the capture.", pts,
                     rsn.certainty(*cap_stage.capture_certainty(items, got["caps"], {})),
                     "the client's material says otherwise, or a person edits it",
                     only_option="a captured field is the client's words, re-derived from the capture, never retrieved",
                     attention="The planner's guidance does not steer a captured field." if self.guidance else None)
        cites = list(got["caps"]) + list(got["mats"])
        if self.held.get(k):
            d = self.dec(("propose", k, self.task), "edit", "propose", [k], cites, r, "extract", proposed_value=value)
            self.proposals.append({"field": k, "value": value, "decision": d["id"]})
            self.set_state([k], "proposed", "judge")
        else:
            d = self.dec(("regenerate", k), "edit", "regenerate", [k], cites, r, "extract")
            put(patch, k, value)
            self.set_state([k], "done", "judge")
        decisions.append(d)
        self.writer[k] = d["id"]
        return {k: d["id"]}

    # -- verdicts ----------------------------------------------------------------------
    def _verdict(self, rid, keys, res, fails, outcome, cites, rule_ids):
        """The Review agent's verdict on a rubric's fields. Outcome `sent_back` is its verdict on the draft
        it sent back, recorded beside the one on the rewrite, so it gets its own id."""
        label = RUBRIC_FIELDS[rid]["label"]
        bad = bool(fails)
        deciding = [c for c in res["checks"] if c["status"] == FAIL] if bad else \
            [c for c in res["checks"] if c["status"] == PASS]
        review = [c for c in res["checks"] if c["status"] == REVIEW]
        pts = [rsn.point(f"{c['check']} ({c['method']}): {sentence(c['note'])}"
                         + (f" Fix: {sentence(c['fix'])}" if c.get("fix") else ""),
                         cites + (rule_ids if c["method"] == "llm" else []))
               for c in deciding[:8]]
        if not pts:
            pts = [rsn.point(f"No check failed; {len(review)} left for a person", cites)]
        auto_only = all(c["method"] == "auto" for c in deciding) and bool(deciding)
        attn = []
        if bad:
            drafted = any(self.fm[k]["class"] == "drafted" for k in keys)
            basis = {self.basis.get(k) for k in keys} - {None}
            tail = " It failed twice; the best draft is kept, flagged for a person." if drafted and outcome == "failed" else \
                " It came from the research: check it against the facts it cites." if "research" in basis else \
                " It is an assumption: confirm it with the client." if "assumption" in basis else \
                " It is the client's words: take it back to the client." if not drafted else ""
            attn.append(f"{label} fails {', '.join(f['check'] for f in fails)}.{tail}")
        if review:
            attn.append(f"Left for a person: {', '.join(c['check'] for c in review)}"
                        + (f" ({res['error']})" if res.get("error") else "") + ".")
        the = label if label[:4].lower() == "the " else f"The {label}"  # "The insight", never "The The insight"
        decided = (f"{the} passes the rubric" + (" after one revision." if outcome == "revised" else ".")) if not bad \
            else f"{the} fails the rubric ({fails[0]['check']})."
        r = rsn.make(decided, pts,
                     rsn.certainty("high" if auto_only else "medium",
                                   "auto checks alone decided" if auto_only else "a model check decided"),
                     "the field is rewritten, or a person answers the verdict",
                     only_option="the rubric decides", attention=" ".join(attn) or None)
        extra = {"polarity": "bad" if bad else "good", "taxonomy_version": TAXONOMY}
        if bad:
            extra["reason_code"] = reason_code(fails[0]["check"])
        idparts = ("verdict", rid, self.task) + (("first",) if outcome == "sent_back" else ())
        return self.dec(idparts, "verdict", "judge", keys, list(dict.fromkeys(cites + rule_ids)), r, "judge", **extra)

    def _coherence_verdict(self, c, keys, cites, rule_ids):
        """One check across several fields. The reason is the first point, whole;
        the fix is the attention, after it — never joined into one clipped line."""
        name = c["id"].replace("_", " ")
        top = lambda k: "objectives" if k.startswith("objectives.") else LABELS.get(k.split(".")[0], LABELS[k])
        across = ", ".join(dict.fromkeys(top(k) for k in keys))
        cites_ = cites + rule_ids
        r = rsn.make(f"The brief does not hold together: {name}, across {across}.",
                     [rsn.point(sentence(c["note"]), cites_), rsn.point(f"The rule: {sentence(c['rule'])}", cites_)],
                     rsn.certainty("high" if c["method"] == "auto" else "medium",
                                   "an auto check decided" if c["method"] == "auto" else "a model check decided"),
                     "the fields it names are brought into line", only_option="the coherence rule decides",
                     attention=(f"Fix: {sentence(c['fix'])} " if c.get("fix") else "")
                               + "A person answers this before the brief locks.")
        return self.dec(("coherence", c["id"], self.task), "verdict", "judge", keys, list(dict.fromkeys(cites + rule_ids)),
                        r, "judge", polarity="bad", reason_code=reason_code(c["id"]), taxonomy_version=TAXONOMY)

    # -- open questions ------------------------------------------------------------------
    def _questions(self, values, failed_keys, bad_captured, verdicts, patch, decisions):
        k = "open_questions"
        if k in self.locked:
            return
        self.set_state([k], "judging", "judge")
        qs, pts = [], []
        capq = list((self.capture or {}).get("open_questions") or [])
        items = (self.capture or {}).get("items") or ((self.W.get("capture") or {}).get("items") or {})
        capq += [q for q in cap_stage.core_gap_questions(items)
                 if not any(same_ask(q["question"], c["question"]) for c in capq)]
        if capq:
            qs += [cap_stage.format_question(q) for q in capq]
            pts.append(rsn.point(f"{len(capq)} question(s) the client's material leaves open", f"{self.doc}#capture"))
        vby = {tuple(sorted(t.split("#", 1)[1] for t in v["targets"])): v for v in verdicts}
        for fk in dict.fromkeys(failed_keys):
            v = next((x for key, x in vby.items() if fk in key and x.get("polarity") == "bad"), None)
            qs.append(f"Agree the {LABELS[fk]}.")
            pts.append(rsn.point(f"The {LABELS[fk]} failed the Judge twice", v["id"] if v else f"{self.doc}#{fk}"))
        for need, rids in self.needs_input.items():
            what = ", ".join(dict.fromkeys(RUBRIC_FIELDS[r]["label"].lower() for r in rids))
            qs.append(f"{LABELS.get(need, need.replace('_', ' '))[0].upper() + LABELS.get(need, need.replace('_', ' '))[1:]}: "
                      f"The Review agent needs it to finish checking the {what}.")
            pts.append(rsn.point(f"The {what} can't be fully checked without the {LABELS.get(need, need)}",
                                 f"{self.doc}#{need}"))
        for fk, fails in bad_captured:
            v = next((x for key, x in vby.items() if fk in key and x.get("polarity") == "bad"), None)
            back = {"research": "check it against the research", "assumption": "confirm it with the client"}.get(
                self.basis.get(fk), "take this back to the client")
            qs.append(f"{LABELS[fk][0].upper() + LABELS[fk][1:]}: {fails[0]['reason']} — {back}.")
            pts.append(rsn.point(f"The client's {LABELS[fk]} fails {fails[0]['check']}", v["id"] if v else f"{self.doc}#{fk}"))
        before = len(qs)
        qs = self._buyer_questions(list(dict.fromkeys(qs)))
        if len(qs) > before:
            pts.append(rsn.point("The tender part's questions for the buyer", f"{self.doc}#tender"))
        qs = clean(k, qs)
        if qs is None:
            self.set_state([k], "absent", "judge")
            return
        r = rsn.make(f"Composed {len(qs)} open question(s) for the brief.", pts,
                     rsn.certainty("high", "composed by rule from the capture and the verdicts"),
                     "the client answers, or a verdict is resolved",
                     only_option="the questions follow from what is missing and what failed")
        cites = [c for p in pts for c in p.get("cites") or []]
        if self.held.get(k):
            d = self.dec(("propose", k, self.task), "edit", "propose", [k], cites, r, "judge", proposed_value=qs)
            self.proposals.append({"field": k, "value": qs, "decision": d["id"]})
            self.set_state([k], "proposed", "judge")
        elif qs == get(self.W, k):
            self.set_state([k], "done", "judge")
            return
        else:
            d = self.dec(("questions", self.task), "edit", "questions", [k], cites, r, "judge")
            put(patch, k, qs)
            self.set_state([k], "done", "judge")
        decisions.append(d)

