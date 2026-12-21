"""The start_campaign job: seven stages, one job (middleware-api.md §8, M1).

extract -> identify -> select -> research -> synthesise -> report -> answer

select also finds the questions the person's prompt asks. The report is not
held up by them: each is answered (pipeline/ask.py Asker) from what the run
gathered, starting when the report stage starts, and the answer stage writes
each answer to asks[<id>] as it lands. A question no researched lens covers
starts its own web search beside the research. A prompt with no question
leaves the answer stage with nothing to do.

A background worker runs the stages in order. Each stage's output is a
"chunk" (patch, read-set, pins, findings, decisions, and the agent message
that narrates it), computed ONCE and cached, so a repeat is byte-identical and
carries the same decision ids. Every reply carries the chunks whose decisions
the request's `clan.decision_chain` does not hold yet (§8.4).

identify may stop the job at `needs_input` with a question; the worker waits
until `answer_question` is accepted. The report stage waits until a poll
brings a document holding every earlier stage's decisions, and composes from
that document (§8.4).

No stage halts the job (the owner, 2026-09-30: "no stage should halt a brief
or Research being produced"). A stage that raises, that the model refuses or
answers malformed, or that outlives its time is a recorded gap — a decision
and a chat message naming the stage and why, with what the job does without
it — and the next stage runs. A question nobody answers within QUESTION_WAIT
goes on with a stated default (never a guessed brand). A change the host keeps
refusing is dropped after REFUSED_AFTER polls, so what follows it can land,
and its stage becomes a gap. The report stage waits at most REPORT_WAIT for a
poll bringing the earlier stages, then composes from the job's own copy. The
job always ends `done`, with a report, or with the reason there is none.
"""

from __future__ import annotations

import copy
import logging
import re
import threading
import time
import traceback
from concurrent.futures import FIRST_COMPLETED, Future, ThreadPoolExecutor, wait

from ..doc import (CAMPAIGN_FIELDS, GATES, LENS_NAMESPACE, LENS_TITLES, LENSES, STAGES, address, apply_patch,
                   build_materials, ctx_data, ctx_decisions, ctx_facts, ctx_findings, ctx_sources, decision, deep_merge, field_paths,
                   get_dotted, human_owned, known_ids, market_list, read_of)
from ..jobs import Abandoned, Cancelled, abandon, abandoned, bounded
from ..layers import origin_uri, row_source_records
from ..metrics import emit
from ..model import ModelError
from ..rules import identify as id_rules
from ..rules import markets as market_rules
from ..rules.confidence import fact_confidence
from ..rules.quotes import find_quote
from ..util import TaskError, iso, lid, slug, uid, ulid_like
from .. import marks, origin, reasoning as rsn, runlog
from . import extract as extract_stage
from . import report as report_stage
from . import synthesise as synth_stage
from .ask import ASK_BUDGET_S, Asker
from .research import Researcher

log = logging.getLogger("napkin.campaign")

# Nothing the job waits on is waited on for ever (§8.3, §8.4). Seconds; a
# setting of the same name (lower case) overrides each.
QUESTION_WAIT = 30 * 60      # a question waits this long for the person, then the stated default
REPORT_WAIT = 10 * 60        # the report stage waits this long for a poll bringing the earlier stages
STAGE_TIMEOUT = 2 * 60 * 60  # a stage still running after this is left behind
STALL_TIMEOUT = 10 * 60      # a stage with no run-log event but heartbeats for this long fails the job
ANSWER_WAIT = 8 * 60         # the answer stage writes what is still unanswered after this as not answered in time
                             # (under STALL_TIMEOUT: a wait on stuck answers is never read as a stalled job)
REFUSED_AFTER = 3            # polls a change is missing from, sent with others and then alone: refused

# The decision a gap records carries the stage's own action, so the person's
# view names the agent who does that work and offers its "Ask to redo".
STAGE_ACTION = {"extract": "extract", "identify": "identify", "select": "select", "research": "research",
                "synthesise": "synthesise", "report": "report", "answer": "ask_research"}
# Why a stage did not finish, in words (no figures: a reasons point states none uncited).
WHAT = {"refusal": "the model declined the call", "timeout": "it ran out of time",
        "invalid_output": "the model's answer did not validate", "model": "the model call failed",
        "task": "it could not run", "raised": "it stopped with an error",
        "not_applied": "the host did not apply its change"}
# What the job does without the stage.
WITHOUT = {"extract": "the fields the material states stay open, and identify reads the material itself",
           "identify": "what it did not settle stays open, and research runs only on what is settled",
           "select": "every lens runs in every market, the default",
           "research": "nothing new is researched, and the gaps say what was not looked into",
           "synthesise": "no finding is proposed, and the report stands on the pins",
           "report": "no report is written, and Refresh report composes one from what landed",
           "answer": "the questions in the prompt stay unanswered, and each can be asked again from the report"}
# The same, in the words the person's view uses for the crew's work: the chat
# message and the attention item say these; the stage and the kind stay in the
# decision's reasoning and in the logs.
DOING = {"extract": "reading what you sent", "identify": "working out the brand and its category",
         "select": "picking what to look into", "research": "looking it up",
         "synthesise": "working out the points", "report": "writing the report",
         "answer": "answering your questions"}
WHY = {"refusal": "the model would not answer", "timeout": "it took too long",
       "invalid_output": "the answer came back in a form we could not use",
       "model": "we could not reach the model", "task": "it could not start",
       "raised": "something went wrong on our side",
       "not_applied": "the document did not take what it wrote"}
INSTEAD = {"extract": "what your material says stays open, and we read it again to find the brand",
           "identify": "what we could not settle stays open, and we only look up what is settled",
           "select": "every researcher looks into every market",
           "research": "nothing new was looked up; what is missing is under Selection",
           "synthesise": "the report uses the facts as they are, with no points worked out",
           "report": "there is no report yet; Refresh report writes one from what is here",
           "answer": "your questions are not answered yet; ask each again from the report"}


def gap_words(stage, kind) -> str:
    """A gap in the crew's words: what we could not do, why, and what we did instead."""
    return (f"We couldn't finish {DOING.get(stage, stage)}: {WHY.get(kind, WHY['raised'])}. "
            f"We went on without it: {INSTEAD.get(stage, 'the rest goes on without it')}.")


# What an unanswered question leaves open, when it has no default to go on with.
UNANSWERED = {"brand": "no roster row is looked up, and research covers the category and the markets",
              "categories": "research still runs, about the brand and its comparators in each market, and the "
                            "category benchmarks are skipped",
              "markets": "research runs once per market, so it does not run"}

IDENTIFY_SYSTEM = """You read a campaign ask for an advertising agency. From the prompt and the attached
material (each with a material_id) list:
- every brand named, in order, each with the exact quote that names it (copied character for character)
  and its basis: "brand_label" when the material labels it the brand (e.g. "Brand: X"), "named_as_ours"
  when the material calls it ours / the client's / the one we work for, otherwise "none"; and whether the
  material presents it as a competitor or comparator. A car maker, a drinks brand and a bank are all
  brands; a market, a country or a product category is not.
- the client organisation, only if the material names it (e.g. a signature), with its quote;
- at most two category leaves from the given tree that the ask is about, most likely first, each with
  the quote that points at it. Choose from the tree only. A leaf is what the brand sells; a topic the ask
  covers (green claims, sustainability, regulation) belongs to that product's own category, not another.
Never guess what the material does not say.
The grounds are for the client's brand: the quotes (by material_id) that make it the client's, and
for each other brand named, what in the material makes it not the client's.""" + rsn.GUIDE

SELECT_SYSTEM = """You plan the research for an advertising campaign ask. There are eight research lenses.
Decide, for each lens, whether this ask needs it. Research everything by default: skip a lens (or skip it
in some markets) ONLY when the prompt says to leave it out, limits it to certain markets, or asks only
for other lenses, or when the lens plainly has nothing to read for these categories. Give the reason for
every skip, quoting the prompt where it is the prompt's instruction.
The grounds are for the plan as a whole: what in the prompt (cite its material_id) supports each skip,
and the other plans the prompt would allow (research everything, skip more) and what rules each out.
Also list in `questions` every question the prompt asks the research to answer: each one the person wants
answered, whether written with a question mark or not ("tell me whether TV still works"), not the request
to research the brand or market as such. Give each as a plain question (`text`), the prompt's own words it
rests on (`quote`, exactly as written in the prompt), the lens it belongs to most closely, and `covered`:
whether that lens's standing question would answer it (false when it asks something the lenses do not look
into, such as one brand's past campaign or a specific event). None asked: an empty list. Never invent one.""" + rsn.GUIDE

CLASSIFY_SYSTEM = """Map a person's typed description of a product category to at most two leaves of the
given category tree, most likely first. A leaf fits only when it names what the brand sells, and to whom:
an offer sold to businesses (to marketers, merchants, companies) never maps to a consumer leaf, and a
place or occasion the ask mentions (a festival, an event) is not what the brand sells. Respect what the
person rules out ("not consumer payments"). Return an empty list when nothing in the tree fits."""


def _obj(props: dict) -> dict:
    return {"type": "object", "additionalProperties": False, "required": list(props), "properties": props}


def identify_schema(leaf_codes: list[str]) -> dict:
    q = {"quote": {"type": "string"}, "material_id": {"type": "string"}}
    return _obj({
        "brands": {"type": "array", "items": _obj({
            "name": {"type": "string"}, **q,
            "basis": {"type": "string", "enum": ["brand_label", "named_as_ours", "none"]},
            "comparator": {"type": "boolean"}})},
        "client_org": {"anyOf": [_obj({"name": {"type": "string"}, **q}), {"type": "null"}]},
        "categories": {"type": "array", "items": _obj({"leaf": {"type": "string", "enum": leaf_codes}, **q})},
        "grounds": rsn.MODEL_SCHEMA,
    })


SELECT_SCHEMA = _obj({"lenses": {"type": "array", "items": _obj({
    "lens": {"type": "string", "enum": LENSES}, "run": {"type": "boolean"},
    "skip_markets": {"type": "array", "items": {"type": "string"}}, "reason": {"type": "string"}})},
    "questions": {"type": "array", "items": _obj({
        "text": {"type": "string"}, "quote": {"type": "string"}, "lens": {"type": "string", "enum": LENSES},
        "covered": {"type": "boolean"}})},
    "grounds": rsn.MODEL_SCHEMA})


def classify_schema(leaf_codes):
    return _obj({"leaves": {"type": "array", "items": {"type": "string", "enum": leaf_codes}}})


def _why(e) -> tuple[str, str]:
    """(kind, detail) for what a stage raised: a key of WHAT, and a short message."""
    if isinstance(e, ModelError):
        kind = {"refusal": "refusal", "timeout": "timeout", "invalid_output": "invalid_output",
                "truncated": "invalid_output"}.get(e.kind, "model")
        return kind, str(e)[:200] or f"the model call failed ({e.kind})"
    if isinstance(e, TaskError):
        return "task", (e.message or e.etype)[:200]
    return "raised", f"{type(e).__name__}: {str(e)[:200]}"


def _minutes(seconds) -> str:
    if seconds < 90:
        return f"{int(seconds)} second(s)"
    return f"{round(seconds / 60)} minute(s)"


class Chunk:
    def __init__(self, stage, base, patch, read, facts=(), findings=(), decisions=(), message=None, sources=(),
                 gap=False):
        self.stage, self.base = stage, base
        self.patch, self.read = patch, read
        self.facts, self.findings, self.decisions = list(facts), list(findings), list(decisions)
        self.sources = list(sources)
        self.message = message
        self.ids = {d["id"] for d in self.decisions}
        self.gap = gap  # a stage's gap: never itself made a gap when refused
        # Refusal detection (reply_change): polls this was missing from since
        # it was last sent, whether it is being sent on its own, and refused.
        self.misses, self.solo, self.refused = 0, False, False


def combine(doc, chunks) -> dict | None:
    if not chunks:
        return None
    patch, read, facts, findings, sources, decs = {}, {}, [], [], [], []
    for c in chunks:
        patch = deep_merge(patch, c.patch)
        for k, v in c.read.items():
            read.setdefault(k, v)  # what the EARLIEST writer of the path read
        facts += [f for f in c.facts if f["id"] not in {x["id"] for x in facts}]
        findings += [f for f in c.findings if f["id"] not in {x["id"] for x in findings}]
        sources += [s for s in c.sources if s["id"] not in {x["id"] for x in sources}]
        decs += [d for d in c.decisions if d["id"] not in {x["id"] for x in decs}]
    return {"doc": doc, "base_version": chunks[0].base, "read": read if patch else {}, "data_patch": patch,
            "facts_append": facts, "findings_append": findings, "sources_append": sources, "decisions": decs}


class BriefText:
    """One path of the carried brief's ask, read by identify like a material
    (Material's id / name / kind / text / locator)."""

    def __init__(self, brief, path, text):
        self.id, self.name, self.kind, self.text = f"brief:{path}", f"the brief's {path}", "brief", text
        self.ref = f"{brief}#{path}"

    def locator(self, start):
        return self.ref.partition("#")[2]


class CampaignJob:
    def __init__(self, jid, doc, handler, clan, inp, caps, settings):
        self.id, self.doc, self.handler = jid, doc, handler
        self.task = "start_campaign"
        self.caps, self.settings = caps, settings
        self.scope = caps.scope
        self.inp = inp
        self.lock = threading.RLock()
        self.cond = threading.Condition(self.lock)
        self.started_at = iso()
        self.finished_at = None
        self.state = "queued"
        self.stage_idx = 0
        self.question = None
        self.error = None
        self.chunks: list[Chunk] = []
        self.last_change = None
        self.seq = 0
        self.answers = {}
        self.pending_text = None
        self.category_words = None     # what the person typed for the category: steers research when none is settled
        self.answer_by = None
        self.selected = None
        self.hits = []
        self._identify_raw = None
        self._identify_failed = None   # why identify's model call gave nothing, when it did not answer
        self.gaps = []                 # [{stage, reason}]: every step the job went on without
        self.skipped_fields = set()    # campaign fields a question asked that nobody answered, or the person skipped
        self.unattended = False        # a question went unanswered: later ones go on at once
        self.person_skipped = []       # campaign fields whose question the person skipped (answer_question skip)
        self.reported = False
        self.questions = []            # [{id, text, lens, covered}]: what the prompt asks (select)
        self._qpool = None             # the questions' workers: early searches, then the answers
        self._early = {}               # ask id -> the Future of its early search
        self._answers = {}             # ask id -> the Future of its answer
        self.stage_errors = []         # [(stage, message)]: the stages that raised or ran out of time
        self._asked_at = None
        self._report_wait_from = None
        self._report_from = "landed"   # landed | working: which document the report composes from
        self._last_sent = set()        # the chunks the previous reply carried
        self._identify_call: Future | None = None  # identify started beside extract
        self._layer_sources: dict = {}  # source records of the layer rows identify pinned (the roster's), by id
        self.latest_clan = clan
        self.W, self.W_facts, self.W_version, self.clan = {}, [], None, clan
        self.sync(clan)
        self.thread = threading.Thread(target=self._run, name=f"campaign-{jid}", daemon=True)

    # -- the working copy ----------------------------------------------------
    def sync(self, clan):
        """The request's document, plus any chunk of ours that has not landed there."""
        known = known_ids(clan)
        W = copy.deepcopy(ctx_data(clan))
        facts = copy.deepcopy(ctx_facts(clan))
        for c in self.chunks:
            if c.ids <= known or c.refused:
                continue
            for p in field_paths(c.patch):
                if get_dotted(W, p) is None:
                    W = apply_patch(W, _sub(c.patch, p))
            facts += [f for f in c.facts if f["id"] not in {x["id"] for x in facts}]
        camp = W.setdefault("campaign", {})
        for f, v in self.answers.items():
            if f not in camp:  # the person answered; the view's write has not reached us
                camp[f] = {"value": v, "origin": "confirmed", "gate": GATES[f], "decision": "d_PENDINGANSWER"}
        self.W, self.W_facts, self.W_version, self.clan = W, facts, clan.get("version"), clan

    def roster_kept_out(self) -> bool:
        """Whether campaign.categories may not reach the brand layer's roster (marked Confidential: no_layers)."""
        chain = ((self.clan or {}).get("decision_chain") or {}).get("decisions") or []
        return marks.excluded(chain, self.doc, "campaign.categories", "layers", self.W)

    def wclan(self):
        out = {"id": self.doc, "version": self.W_version, "data": self.W, "facts": self.W_facts,
               "findings": ctx_findings(self.clan), "decision_chain": self.clan.get("decision_chain") or {}}
        # what the host tells the job beside the document: the brief it started
        # from and the client it belongs to (features/spinoff-and-links)
        for k in ("upstream_ask", "workspace_client"):
            if self.clan.get(k):
                out[k] = self.clan[k]
        return out

    def did(self, *parts):
        return uid("d_", self.doc, self.id, *parts)

    def add_chunk(self, stage, patch, decisions, facts=(), findings=(), text=None, question=None,
                  msg_decision=None, base=None, read_from=None, sources=(), gap=False, cancelling=False):
        if abandoned() or (self.caps.jobs.cancelled and not cancelling):
            raise Abandoned(stage)  # the job went on without this stage, or was cancelled: what it would write is dropped
        patch = copy.deepcopy(patch)
        decisions = list(decisions)
        message = None
        if text:
            self.seq += 1
            mid = ulid_like("msg_", self.seq, self.doc, self.id, stage)
            m = {"role": "agent", "text": text, "at": iso(), "job_id": self.id, "stage": stage}
            if question:
                m["question"] = question
            patch.setdefault("intake", {}).setdefault("messages", {})[mid] = m
            message = {"id": mid, "text": text, "stage": stage}
            owner = msg_decision or (decisions[0] if decisions else None)
            if owner is None:
                owner = decision(self.doc, self.did(stage, "narrate", self.seq), "edit", self.handler, "narrate",
                                 f"The {stage} stage's chat message.", [], reasoning=rsn.make(
                                     f"Posted the {stage} stage's message in the chat.",
                                     [rsn.point(f"The {stage} stage finished and says what it did")],
                                     rsn.certainty("high", "it reports what the stage recorded"),
                                     "the stage is rerun", only_option="a stage always says what it did"))
            if owner not in decisions:
                decisions.append(owner)
            owner["targets"].append(f"{self.doc}#intake.messages[{mid}]")
            owner.setdefault("fields_changed", [])
            if "intake.messages" not in owner["fields_changed"]:
                owner["fields_changed"].append("intake.messages")
        for p in field_paths(patch):  # every field the patch writes is named by a decision (§3)
            a = f"{self.doc}#{address(p)}"
            if not any(a == t or t.startswith(a + "[") for d in decisions for t in d["targets"]):
                decisions[0]["targets"].append(a)
        self.caps.runlog.decisions(decisions, stage)
        c = Chunk(stage, base if base is not None else self.W_version, patch,
                  read_of(read_from if read_from is not None else self.W, patch), facts, findings, decisions, message,
                  sources, gap=gap)
        with self.lock:
            self.chunks.append(c)
            self.W = apply_patch(self.W, patch)
            self.W_facts += [f for f in c.facts if f["id"] not in {x["id"] for x in self.W_facts}]
        return c

    def messages(self):
        with self.lock:
            return [c.message for c in self.chunks if c.message]

    # -- the worker ----------------------------------------------------------------
    def start(self):
        self.thread.start()

    def _limit(self, name):
        v = getattr(self.settings, name, None)
        return v if isinstance(v, (int, float)) and not isinstance(v, bool) and v > 0 else globals()[name.upper()]

    def _run(self):
        self.caps.runlog.start("start_campaign", self.doc, STAGES, model=self.caps.model.model_id)
        try:
            self._loop()
        except Exception as e:  # the runner itself, not a stage: the job still ends, and says so
            log.error("start_campaign %s runner failed: %s\n%s", self.id, e, traceback.format_exc())
            self.fail(STAGES[min(self.stage_idx, len(STAGES) - 1)], "internal",
                      f"the job's runner failed ({type(e).__name__})")
        finally:
            with self.lock:
                state, err, gaps = self.state, self.error, list(self.gaps)
            self.caps.runlog.end(state, summary=(err or {}).get("message"), gaps=gaps, error=err)

    def cancel(self) -> bool:
        """A person stopped the job: it is `cancelled` at once and holds its
        document no longer. What it sent stays; the stage running now is left
        behind (it can write nothing more); one decision and a chat message
        say where it stopped."""
        with self.lock:
            if self.state not in ("queued", "running", "needs_input"):
                return False
            stage = STAGES[min(self.stage_idx, len(STAGES) - 1)]
            self.state, self.finished_at, self.question = "cancelled", iso(), None
            self.caps.jobs.stop()
            self.cond.notify_all()
        self.caps.runlog.gap(stage, "cancelled", "a person cancelled the job")
        d = decision(self.doc, self.did(stage, "cancelled"), "edit", self.handler, "cancel_job", "", [],
                     reasoning=rsn.make(
                         f"Stopped at the {stage} step: a person cancelled the job.",
                         [rsn.point("A person asked to stop the job"),
                          rsn.point(f"Without the rest, {WITHOUT[stage]}")],
                         rsn.certainty("high", "the person asked to stop it"),
                         "the step is asked for again, or the campaign is started again",
                         only_option="a person stopped it",
                         attention=f"Cancelled at the {stage} step; what finished before it stays."))
        try:
            self.add_chunk(stage, {}, [d], text=f"Stopped: you cancelled it at the {stage} step. "
                                                f"What finished before it stays.", gap=True, cancelling=True)
        except Exception:  # noqa: BLE001 - the job is cancelled either way
            log.error("start_campaign %s: the cancel could not be recorded", self.id)
        return True

    def _loop(self):
        while True:
            stalled = None
            with self.lock:
                if self.state in ("done", "failed", "cancelled"):
                    return
                if self.state == "needs_input":
                    left = (self._asked_at or 0) + self._limit("question_wait") - time.monotonic()
                    if left > 0:
                        self.cond.wait(timeout=min(left, 30))
                        continue
                    self.went_on()  # nobody answered: the stated default, recorded (§8.3)
                self.state = "running"
                stage = STAGES[self.stage_idx]
                if stage == "report" and not self._report_ready():
                    continue
            finished = self._stage(stage)
            with self.lock:
                if self.state in ("cancelled", "failed"):
                    return
                if finished is None:
                    continue  # the stage runs again: identify, once a question went on without its answer
                if not finished:
                    self.state = "needs_input"
                    self._asked_at = time.monotonic()
                    continue
                self.stage_idx += 1
                if self.stage_idx >= len(STAGES):
                    if self.stage_errors and not self._has_output():
                        self._nothing_to_show()
                        return
                    self.state = "done"
                    self.finished_at = iso()
                    self.cond.notify_all()
                    return

    def _has_output(self) -> bool:
        """(Under the lock.) The run found something to show: a fact, a finding or a report it wrote."""
        return any(c.facts or c.findings or "report" in (c.patch or {})
                   for c in self.chunks if not c.refused and not c.gap)

    def _nothing_to_show(self):
        """Every stage that could have produced something failed, and nothing came of the run: it ends
        `failed` with the first real error (owner, 2026-11-12). A run with any output ends `done`."""
        stage, message = self.stage_errors[0]
        n = len(self.stage_errors)
        self.end_failed(stage, "stages_failed", message,
                        f"I had to stop: {n} step(s) hit an error and nothing came of this run, so there is nothing "
                        f"to show. The first error: {message}",
                        "Steps of the run failed with errors and it found nothing: no fact, finding or report")

    def _report_ready(self) -> bool:
        """(Under the lock.) The report composes from the first poll whose
        document holds every earlier stage (§8.4) — or, when no poll brings
        them within REPORT_WAIT, from the job's own copy. Never a wait for
        ever: a change the host refused is not waited on (reply_change)."""
        earlier = set().union(*(c.ids for c in self.chunks if not c.refused))
        what = "a poll bringing the earlier stages into the document"
        if earlier <= known_ids(self.latest_clan):
            self._report_from = "landed"
            if self._report_wait_from is not None:
                self.caps.runlog.waiting(what, stage="report", ended="landed",
                                         secs=round(time.monotonic() - self._report_wait_from, 2))
            return True
        now = time.monotonic()
        if self._report_wait_from is None:
            self._report_wait_from = now
            self.caps.runlog.waiting(what, stage="report", budget_s=self._limit("report_wait"))
        left = self._report_wait_from + self._limit("report_wait") - now
        if left <= 0:
            self._report_from = "working"
            self.caps.runlog.waiting(what, stage="report", ended="gave_up", secs=round(now - self._report_wait_from, 2))
            return True
        self.cond.wait(timeout=min(left, 30))
        return False

    def _stage(self, stage):
        """One stage, in its own thread for at most STAGE_TIMEOUT. -> True
        (finished, or went on without it), False (asked the person), None (run
        it again). What it raises, however it fails, is a gap, never the end."""
        limit, stall = self._limit("stage_timeout"), self._limit("stall_timeout")
        t_stage = time.monotonic()
        rl = self.caps.runlog
        waiting_on, stalled = None, []

        def no_progress():
            if rl.stalled(stall):
                stalled.append(time.monotonic() - t_stage)
                return True
            return False
        with rl.stage(stage) as st:
            value, err, left = bounded(getattr(self, "stage_" + stage), limit, f"campaign-{self.id}-{stage}",
                                       stop=lambda: self.caps.jobs.cancelled, stalled=no_progress)
            if left is not None and not self.caps.jobs.cancelled:
                waiting_on = rl.waiting_on()
                st.ran_out(time.monotonic() - t_stage, waiting_on)
            elif err is not None:
                st.failed(err)
        emit("stage", stage=stage, secs=round(time.monotonic() - t_stage, 2),
             finished=bool(value) and err is None and left is None, job=self.id)
        if self.caps.jobs.cancelled:
            if left is not None:
                abandon(left)
            return True  # cancelled: nothing to record but the cancel itself (cancel)
        if left is not None:
            with self.lock:
                abandon(left)
                self.question = None
            if stalled:  # no progress for STALL_TIMEOUT: the job fails, saying where and on what
                msg = runlog.timeout_message(stage, stalled[0], waiting_on)
                log.error("start_campaign %s %s", self.id, msg)
                self.stage_errors.append((stage, msg))
                self.end_failed(stage, "timeout", msg,
                                f"I had to stop: the {stage} step made no progress for {_minutes(stall)} "
                                f"(waiting on {waiting_on}). What already landed stays; run it again.",
                                f"The {stage} step made no progress within its time budget")
                return True
            log.warning("start_campaign %s stage %s outlived %ss waiting on %s; going on without it", self.id,
                        stage, limit, waiting_on)
            self.stage_errors.append((stage, runlog.timeout_message(stage, time.monotonic() - t_stage, waiting_on)))
            self.skip(stage, "timeout", f"it did not finish within {_minutes(limit)}")
            return True
        if err is not None:
            self.stage_errors.append((stage, f"{stage} failed: {type(err).__name__}: {str(err)[:400]}"))
            kind, detail = _why(err)
            if kind == "raised":
                log.error("start_campaign %s stage %s failed: %s\n%s", self.id, stage, err,
                          "".join(traceback.format_exception(type(err), err, err.__traceback__)))
            else:
                log.warning("start_campaign %s stage %s did not finish (%s): %s", self.id, stage, kind, detail)
            with self.lock:
                self.question = None
            self.skip(stage, kind, detail)
            return True
        return value

    def skip(self, stage, kind, detail, refused=None):
        emit("stage", stage=stage, gap=True, error=kind, job=self.id)
        self.caps.runlog.gap(stage, kind, detail)
        self._record_skip(stage, kind, detail, refused)

    def _record_skip(self, stage, kind, detail, refused=None):
        """Record a stage the job goes on without: a decision carrying the
        stage's own action (so "Ask to redo" can run it again), its reason and
        what the job does without it, and a chat message. `refused` is the
        chunk the host would not apply; the gap then writes nothing but the
        message, read from what the host holds. Recording it never stops the
        job either: a gap that cannot be written in full is written plainly."""
        with self.lock:
            self.gaps.append({"stage": stage, "reason": kind})
            n = len(self.gaps)
            if stage == "select" and refused is None:
                self.selected = self.default_plan()
        try:
            self._skip(stage, kind, detail, refused, n)
        except Abandoned:
            raise
        except Exception as e:  # noqa: BLE001 - the plain gap, then on
            log.error("start_campaign %s: the %s stage's gap could not be written in full (%s)", self.id, stage,
                      type(e).__name__)
            try:
                d = decision(self.doc, self.did(stage, "skipped", n, "plain"), "edit", self.handler,
                             STAGE_ACTION[stage], "", [], reasoning=self._gap_reasoning(stage, kind, detail))
                self.add_chunk(stage, {}, [d], text=gap_words(stage, kind), gap=True)
            except Exception:  # noqa: BLE001
                log.error("start_campaign %s: the %s stage's gap could not be written", self.id, stage)

    def _skip(self, stage, kind, detail, refused, n):
        if stage == "research" and refused is None:
            self._research_gap(self.did("research", "skipped", n), kind, detail)
            return
        d = decision(self.doc, self.did(stage, "skipped", n), "edit", self.handler, STAGE_ACTION[stage], "", [],
                     reasoning=self._gap_reasoning(stage, kind, detail))
        extra = {}
        if refused is not None:
            with self.lock:
                clan = self.latest_clan
            extra = {"base": clan.get("version"), "read_from": ctx_data(clan)}
        self.add_chunk(stage, {}, [d], text=gap_words(stage, kind), gap=True, **extra)

    def _gap_reasoning(self, stage, kind, detail) -> dict:
        return rsn.make(
            f"Went on without the {stage} stage: {WHAT[kind]}.",
            [rsn.point(f"The {stage} stage did not finish: {WHAT[kind]}"),
             rsn.point(f"Without it, {WITHOUT[stage]}")],
            rsn.certainty("high", "the stage did not finish, so nothing it would have written is in the document"),
            "the step is asked for again, or the campaign is started again",
            rejected=[rsn.rej(f"stop the campaign at the {stage} stage",
                              "a stopped job leaves the person with nothing; the later stages run on what there is")],
            attention=f"{gap_words(stage, kind)} (What went wrong: {detail[:200]})")

    def default_plan(self):
        """select's default: every lens in every market (§8.1)."""
        markets = list(((self.W.get("campaign") or {}).get("markets") or {}).get("value") or [])
        return [(l, m) for l in LENSES for m in markets], []

    def _research_gap(self, did, kind, detail, pairs=None):
        """Research did not run: each selected lens x market becomes a gap the
        report names, with a `research_run` decision the view offers to run
        again; one decision owns the chat message."""
        pairs = list(pairs if pairs is not None else (self.selected[0] if self.selected else []))
        camp = self.W.get("campaign") or {}
        cats = list((camp.get("categories") or {}).get("value") or [])
        entity = f"category/{cats[0]}" if cats else "category/unsettled"
        gaps, decs = [], []
        for l, m in pairs:
            gid = lid("gap_", self.doc, self.id, "not-run", l, m)
            where = f"{LENS_TITLES[l]} in {market_list([m])}"
            gaps.append({"id": gid, "key": f"{entity}:{LENS_NAMESPACE[l]}", "lens": l, "market": m,
                         "searched": where, "sources_tried": [f"research:{l}/{m}"],
                         "note": f"research did not run: {WHAT[kind]} ({detail})"[:300]})
            decs.append(decision(
                self.doc, self.did("research", "not-run", l, m), "edit", self.handler, "research_run", "",
                [f"selection.gaps[{gid}]", f"selection.lenses_run[{l}/{m}]"], fields_changed=["selection.gaps"],
                reasoning=rsn.make(
                    f"Did not research {where}: {WHAT[kind]}.",
                    [rsn.point(f"The research stage did not run: {WHAT[kind]}", gid)],
                    rsn.certainty("high", "nothing was researched for this lens and market"),
                    "the lens is looked into again",
                    rejected=[rsn.rej("report the lens as covered",
                                      "a lens that did not run is a gap, never a silent success")],
                    attention=f"{where} was not researched ({detail[:160]}); ask to look again.")))
        gids = [g["id"] for g in gaps]
        own = decision(self.doc, did, "edit", self.handler, "research", "", [], gids, reasoning=rsn.make(
            f"Researched nothing: {WHAT[kind]}.",
            [rsn.point(f"The research stage did not run: {WHAT[kind]}", gids)],
            rsn.certainty("high", "no lens and market was researched"),
            "the step is asked for again, or the campaign is started again",
            rejected=[rsn.rej("stop the campaign at the research stage",
                              "a stopped job leaves the person with nothing; the report names what is missing")],
            attention=f"{gap_words('research', kind)} (What went wrong: {detail[:200]})"))
        patch = {}
        if gaps:
            old = [g for g in ((self.W.get("selection") or {}).get("gaps") or []) if g.get("id") not in set(gids)]
            patch = {"selection": {"gaps": old + gaps}}
        text = gap_words("research", kind) + (" Ask to look again from Selection." if gaps else "")
        self.add_chunk("research", patch, [own] + decs, text=text, msg_decision=own, gap=True)

    def end_failed(self, stage, etype, message, words, why):
        """End the job `failed` at `stage` with the real error: one decision and a chat message say so,
        and the view shows the step it failed at. What already landed stays."""
        emit("stage", stage=stage, failed=True, error=etype, job=self.id)
        try:
            d = decision(self.doc, self.did(stage, "failed", etype), "edit", self.handler, "stage_failed",
                         f"The run stopped at the {stage} step: {message}", [],
                         reasoning=rsn.make(
                             f"Stopped the run at the {stage} step; what landed before it stays.",
                             [rsn.point(why)],
                             rsn.certainty("high", "the error is the one the step raised"),
                             "the cause is fixed and the run is started again",
                             only_option="there is nothing the run can go on to produce",
                             attention=f"Stopped at the {stage} step: {message[:300]}"))
            self.add_chunk(stage, {}, [d], text=words, gap=True)
        except Exception:  # noqa: BLE001 - the job still ends
            log.exception("start_campaign %s: could not record the failure", self.id)
        with self.lock:
            if self.state == "cancelled":
                return
            self.stage_idx = STAGES.index(stage)
            self.state = "failed"
            self.error = {"type": etype, "message": message[:1000]}
            self.finished_at = iso()
            self.question = None
            self.cond.notify_all()

    def fail(self, stage, etype, message):
        emit("stage", stage=stage, failed=True, error=etype, job=self.id)
        """The runner itself failed (never a stage: a stage is a gap, see skip)."""
        try:
            d = decision(self.doc, self.did(stage, "failed"), "edit", self.handler, "stage_failed",
                         f"The job's runner failed at the {stage} stage: {message}. What landed before it stays.", [],
                         reasoning=rsn.make(
                             f"Stopped the campaign at the {stage} stage; what landed before it stays.",
                             [rsn.point("The job's runner raised an error (its message is in the attention note)")],
                             rsn.certainty("high", "the runner did not finish"),
                             "the cause is fixed and the campaign is started again",
                             only_option="the runner cannot go on",
                             attention=f"The job's runner failed at the {stage} stage: {message[:200]}"))
            self.add_chunk(stage, {}, [d], text=f"The job stopped at the {stage} stage: {message}. What already "
                                                f"landed stays.", gap=True)
        except Exception:  # noqa: BLE001 - the job still ends
            log.error("start_campaign %s: could not record the runner's failure", self.id)
        with self.lock:
            self.state = "failed"
            self.error = {"type": etype, "message": message}
            self.finished_at = iso()
            self.cond.notify_all()

    # -- replies ----------------------------------------------------------------
    def reply_change(self, clan):
        """The change for this reply: every chunk not landed in `clan` (§8.4).

        A change the host will not apply must not hold the job, nor everything
        after it (the host applies a change whole). A chunk missing from
        REFUSED_AFTER polls after it was sent is sent on its own; on its own
        and missing from REFUSED_AFTER more, the host refused it. It is dropped,
        what follows it goes on landing, and its stage becomes a gap."""
        refused = []
        with self.lock:
            self.latest_clan = clan
            known = known_ids(clan)
            pending = [c for c in self.chunks if not c.refused and not c.ids <= known]
            for c in pending:
                if id(c) in self._last_sent:
                    c.misses += 1
            for c in pending:
                if c.solo and c.misses >= REFUSED_AFTER:
                    c.refused = True
                    refused.append(c)
            if refused:
                pending = [c for c in pending if not c.refused]
                for c in pending:
                    c.misses = 0
            if pending and not pending[0].solo and pending[0].misses >= REFUSED_AFTER:
                pending[0].solo, pending[0].misses = True, 0  # find which one the host will not take
            send = pending[:1] if pending and pending[0].solo else pending
            self._last_sent = {id(c) for c in send}
            change = combine(self.doc, send)
            if change is None and self.state in ("done", "cancelled"):
                change = self.last_change
            if change is not None:
                self.last_change = change
            self.cond.notify_all()
        for c in refused:
            log.warning("start_campaign %s: the host did not apply the %s stage's change; going on without it",
                        self.id, c.stage)
            if not c.gap:
                self.skip(c.stage, "not_applied", "the host did not apply the change it was sent", refused=c)
        return change

    def view(self):
        with self.lock:
            return {"id": self.id, "state": self.state,
                    "progress": {"done": min(self.stage_idx, len(STAGES)), "total": len(STAGES)},
                    "stage": STAGES[min(self.stage_idx, len(STAGES) - 1)],
                    "question": self.question if self.state == "needs_input" else None,
                    "started_at": self.started_at, "finished_at": self.finished_at, "error": self.error}

    def gap_list(self):
        """`result.gaps`: every step the job went on without, `[{stage, reason}]` (display only)."""
        with self.lock:
            return [dict(g) for g in self.gaps]

    def summary(self):
        v = self.view()
        if v["state"] == "needs_input":
            return f"Waiting for you: {self.question['text']}"
        if v["state"] == "done":
            if not self.gaps:
                return "Campaign ready: the report is in the document."
            stages = ", ".join(dict.fromkeys(g["stage"] for g in self.gaps))
            head = "Campaign ready: the report is in the document" if self.reported else \
                "Campaign finished without a report"
            return f"{head}, with {len(self.gaps)} gap(s) ({stages}); each is named in the chat."
        if v["state"] == "failed":
            return f"Failed at {v['stage']}: {self.error['message']}"
        if v["state"] == "cancelled":
            return f"Cancelled at {v['stage']}: what finished before it is in the document."
        return f"{v['stage']}: {self.stage_idx} of {len(STAGES)} stage(s) done"

    def answer(self, clan, inp):
        """answer_question: validate, record, continue. Raises TaskError."""
        from ..util import bad
        skipped = inp.get("skip") is True
        self.caps.runlog.answer("identify", inp, skipped=skipped)
        with self.lock:
            if self.state != "needs_input":
                why = "; nobody answered in time, so it went on with a stated default" if self.unattended else ""
                raise TaskError(409, "job_state", f"job {self.id} is {self.state}, not waiting for an answer{why}")
            q = self.question
            if inp.get("question_id") != q["id"]:
                raise bad("question_id is not the job's open question")
            if "skip" in inp and not skipped:
                raise bad("skip, when given, must be true")
            if [k in inp for k in ("option_id", "text", "skip")].count(True) != 1:
                raise bad("answer with exactly one of option_id, text and skip")
            fld = q["address"].partition("#campaign.")[2]
            by = next((m.get("by") for m in ((ctx_data(clan).get("intake") or {}).get("messages") or {}).values()
                       if isinstance(m, dict) and (m.get("answer") or {}).get("question_id") == q["id"]), None)
            by = by if isinstance(by, str) and by.startswith("human:") else None
            if skipped:
                self.question = None
                self.state = "running"
                self.sync(clan)  # the skip's document is the base from here
                self.latest_clan = clan
                self.skip_answer(q, by)
                self.cond.notify_all()
                return
            if "option_id" in inp:
                opt = next((o for o in q["options"] if o["id"] == inp["option_id"]), None)
                if opt is None:
                    raise bad("option_id is not one of the question's options")
                if "value" not in opt:
                    raise bad("that option is the escape: answer it with text")
                self.answers[fld] = opt["value"]
            else:
                if not q["allow_text"]:
                    raise bad("this question does not take a free-text answer")
                if not isinstance(inp["text"], str) or not inp["text"].strip():
                    raise bad("text must be a non-empty string")
                self.pending_text = {"field": fld, "text": inp["text"].strip()}
            self.answer_by = by or self.answer_by
            self.question = None
            self.state = "running"
            self.sync(clan)  # the answer's document is the base from here
            self.latest_clan = clan
            self.cond.notify_all()

    # -- material ----------------------------------------------------------------
    def materials(self):
        mats, _ = build_materials(self.inp, self.W)
        return mats

    def brief_texts(self):
        """The carried brief's ask, each path one text identify reads beside the
        material (`brief:<path>`). A value read from one is proposed, citing
        `<brief id>#<path>`, never extracted."""
        ask = self.clan.get("upstream_ask") if isinstance(self.clan.get("upstream_ask"), dict) else {}
        fields, brief = ask.get("fields"), ask.get("document_id")
        if not isinstance(fields, dict) or not isinstance(brief, str):
            return []
        return [BriefText(brief, path, v) for path, v in fields.items() if isinstance(v, str) and v.strip()]

    def brief_ref(self, material_id):
        """`brief:<path>` -> `<brief id>#<path>`, or None for a real material."""
        b = next((t for t in self.brief_texts() if t.id == material_id), None)
        return b.ref if b else None

    def _span(self, material_id, quote, name=None):
        mats = self.materials() + self.brief_texts()
        by = {m.id: m for m in mats}
        for mat in ([by[material_id]] if material_id in by else []) + [m for m in mats if m.id != material_id]:
            pos = find_quote(mat.text, quote or "")
            if pos:
                return {"material_id": mat.id, "locator": mat.locator(pos[0]), "quote": mat.text[pos[0]:pos[1]]}
        if name:  # the quote did not verify: the name itself, where the material says it
            for mat in mats:
                m = re.search(rf"(?<!\w){re.escape(name)}(?!\w)", mat.text, re.I)
                if m:
                    return {"material_id": mat.id, "locator": mat.locator(m.start()), "quote": m.group(0)}
        return None

    def _identify_request(self):
        """The identify call's arguments. It reads only the material and the category tree, never what
        extract writes, so it can run beside extract."""
        leaves = self.caps.layers.leaves()
        return (leaves, ("identify", IDENTIFY_SYSTEM,
                         {"materials": extract_stage.material_payload(self.materials() + self.brief_texts()),
                          "category_tree": [{"code": l["code"], "name": l["name"], "vertical": l["vertical_name"]}
                                            for l in leaves]},
                         identify_schema([l["code"] for l in leaves])))

    def start_identify_call(self):
        """Starts the identify call beside extract (saves its ~14 s), only when identify will read it: a
        brand, category or client the document does not hold yet. identify_raw collects the reply; an
        error in the call surfaces there, in the identify stage, as before."""
        camp = self.W.get("campaign") or {}
        if self._identify_raw is not None or self._identify_call is not None or all(
                camp.get(f) for f in ("brand", "categories", "client_org")):
            return
        _leaves, args = self._identify_request()
        ex = ThreadPoolExecutor(max_workers=1, thread_name_prefix=f"identify-{self.id}")
        self._identify_call = ex.submit(self.caps.model.structured, *args, max_tokens=8000)
        ex.shutdown(wait=False)

    def identify_raw(self):
        """ONE model call over the material, cached for the job (started beside extract when it can be)."""
        if self._identify_raw is None:
            leaves, args = self._identify_request()
            call, self._identify_call = self._identify_call, None
            try:
                raw = call.result() if call is not None else self.caps.model.structured(*args, max_tokens=8000)
                self._identify_failed = None
            except Exception as e:  # nothing read is nothing found: the rules ask the person instead
                kind, detail = _why(e)
                log.warning("start_campaign %s: identify's model call did not answer (%s): %s", self.id, kind, detail)
                with self.lock:
                    self.gaps.append({"stage": "identify", "reason": kind})
                self._identify_failed = WHAT[kind]
                raw = {}
            brands = []
            for b in raw.get("brands") or []:
                name = (b.get("name") or "").strip()
                if not slug(name):
                    continue
                sp = self._span(b.get("material_id"), b.get("quote"), name)
                if sp is None:
                    continue  # a brand the material does not name
                brands.append({"ref": id_rules.brand_ref(name), "name": name, "span": sp, "basis": b.get("basis"),
                               "comparator": bool(b.get("comparator"))})
            client = None
            co = raw.get("client_org")
            if co and slug(co.get("name", "")):
                sp = self._span(co.get("material_id"), co.get("quote"))
                if sp:
                    client = {"value": {"ref": "org/" + slug(co["name"]), "name": co["name"].strip()}, "span": sp}
            codes = {l["code"] for l in leaves}
            cats = []
            for c in raw.get("categories") or []:
                sp = self._span(c.get("material_id"), c.get("quote"))
                if c.get("leaf") in codes and sp and c["leaf"] not in [x[0] for x in cats]:
                    cats.append((c["leaf"], sp))
            keep = id_rules.product_categories([leaf for leaf, _ in cats])
            cats = [(leaf, sp) for leaf, sp in cats if leaf in keep]
            grounds = raw.get("grounds")
            if isinstance(grounds, dict):  # a point on the brief cites the brief's address
                grounds = dict(grounds, because=[
                    dict(p, cites=[self.brief_ref(c) or c for c in p.get("cites") or []]) if isinstance(p, dict) else p
                    for p in grounds.get("because") or []])
            self._identify_raw = {"brands": brands, "client": client, "categories": cats[:2],
                                  "grounds": grounds,
                                  "material_ids": [m.id for m in self.materials()] + [t.ref for t in self.brief_texts()]}
        return self._identify_raw

    # -- stages -----------------------------------------------------------------
    def stage_extract(self):
        self.start_identify_call()
        did = self.did("extract")
        result, change, hits = extract_stage.run_extract(self.doc, self.W_version, self.wclan(), self.inp,
                                                         self.handler, self.caps,
                                                         skip={"brand", "client_org", "categories"}, did=did,
                                                         action="extract")
        self.hits += hits
        dec = change["decisions"][0]
        dec["targets"] = [t for t in dec["targets"] if t != f"{self.doc}#campaign"]
        for mid in result.get("materials_new", []):
            dec["targets"].append(f"{self.doc}#materials[{mid}]")
        filled = result["fields"]
        names = ", ".join(f.replace("_", " ") for f in filled) or "nothing"
        text = (f"Read {len(result['materials_read'])} material(s). Filled from what they say: {names}."
                + (f" Left open, because nothing supports them: "
                   f"{', '.join(a.replace('_', ' ') for a in result['abstained'])}." if result["abstained"] else ""))
        if result["materials_unread"]:
            text += f" {len(result['materials_unread'])} attachment(s) had no readable text and ground nothing."
        self.add_chunk("extract", change["data_patch"], [dec], text=text)
        return True

    def layer_sources(self, facts) -> list[dict]:
        """The source records of the layer rows identify pinned that these facts cite."""
        cited = dict.fromkeys(s for f in facts for s in f.get("sources") or [])
        return [self._layer_sources[s] for s in cited if s in self._layer_sources]

    def ask(self, field, text, options, allow_text, intro, decisions=None, patch=None, facts=()):
        qid = uid("q_", self.doc, self.id, field, self.seq + 1, n=12)
        q = {"id": qid, "text": text, "options": options, "allow_text": allow_text,
             "address": f"{self.doc}#campaign.{field}"}
        if self.unattended:  # nobody answered the last question: this one goes on with its default at once
            self.default_answer(q, decisions, patch, facts)
            return None
        opt_cites = ([o["source"]["material_id"] for o in options if o.get("source")]
                     + [f for o in options for f in o.get("fact_ids", [])]
                     + [r for o in options for r in o.get("upstream_refs", [])])
        named = [o["label"] for o in options if "value" in o]
        label = field.replace("_", " ")
        because = [rsn.point(intro, opt_cites) if intro and (opt_cites or not rsn.states_figure(intro))
                   else rsn.point(f"Nothing settles the {label}")]
        if named:
            because.append(rsn.point(f"The candidates: {', '.join(named)}", opt_cites)
                           if opt_cites or not rsn.states_figure(", ".join(named))
                           else rsn.point("The candidates are the options offered"))
        d = decision(self.doc, self.did("ask", qid), "edit", self.handler, "identify",
                     f"Asked the person ({field}): {text} Research waits; nothing is guessed.", [], opt_cites,
                     reasoning=rsn.make(
                         f"Asked the person for the {label} instead of guessing.", because,
                         rsn.certainty("low", f"the material and the layers do not settle the {label}; that is "
                                              f"why it is asked"),
                         "the person answers, or the material names it plainly",
                         rejected=[rsn.rej(f"pick {named[0]}" if named else "guess one",
                                           "nothing says which is right, and a wrong guess would steer every "
                                           "later stage")],
                         attention="Waiting for your answer: research does not start until it is given."))
        decs = list(decisions or []) + [d]
        self.add_chunk("identify", patch or {}, decs, facts=facts, text=f"{intro} {text}".strip(), question=q,
                       msg_decision=d, sources=self.layer_sources(facts))
        with self.lock:
            self.question = q
        self.caps.runlog.question("identify", text, [o.get("label") for o in options])
        return False

    def went_on(self):
        """(Under the lock.) Nobody answered within QUESTION_WAIT: take the
        question's stated default, record it, and run identify again. Later
        questions in this job go on at once (nobody is there to answer)."""
        q = self.question
        self.question = None
        self.unattended = True
        self.state = "running"
        if q:
            self.default_answer(q)

    def default_answer(self, q, decisions=(), patch=None, facts=()):
        """A question's stated default, written with its decision: the
        material's most likely candidate (extracted, with its span, or proposed
        from pins) — never for the brand, which is never guessed — or, with no
        candidate, the field left open and named as a gap."""
        fld = q["address"].partition("#campaign.")[2]
        label = fld.replace("_", " ")
        pick = None if fld == "brand" else next(
            (o for o in q["options"] if "value" in o and (o.get("origin") == "extracted" and o.get("source")
                                                         or o.get("origin") == "proposed"
                                                         and (o.get("fact_ids") or o.get("upstream_refs")))),
            None)
        did = self.did("default", q["id"])
        patch = copy.deepcopy(patch) if patch else {}
        cites = []
        if pick:
            env = {"value": copy.deepcopy(pick["value"]), "origin": pick["origin"], "gate": GATES[fld],
                   "decision": did}
            if pick.get("source"):
                env["source"] = pick["source"]
                cites.append(pick["source"]["material_id"])
            if pick.get("fact_ids"):
                env["fact_ids"] = list(pick["fact_ids"])
                cites += list(pick["fact_ids"])
            if pick.get("upstream_refs"):
                env["upstream_refs"] = list(pick["upstream_refs"])
                cites += list(pick["upstream_refs"])
            patch.setdefault("campaign", {})[fld] = env
        with self.lock:
            if not pick:
                self.skipped_fields.add(fld)
            self.gaps.append({"stage": "identify", "reason": "unanswered"})
        waited = _minutes(self._limit("question_wait"))
        because = [rsn.point(f"Nobody answered the question about the {label}")]
        if pick:
            because.append(rsn.point(f"The material's most likely reading is {pick['label']}", cites))
        rejected = [rsn.rej("wait for the answer for ever", "a job that never finishes leaves the person with nothing")]
        named = [o["label"] for o in q["options"] if "value" in o]
        if fld == "brand" and named:
            rejected.append(rsn.rej(f"take {named[0]} as the client's brand", "the subject brand is never guessed"))
        r = rsn.make(
            f"Went on with {pick['label']} as the {label}: nobody answered." if pick else
            f"Went on without the {label}: nobody answered.", because,
            rsn.certainty("low", "nobody confirmed it; it is the material's most likely reading") if pick else
            rsn.certainty("high", "nothing was chosen, so nothing was written"),
            "the person confirms or changes it, or starts the campaign again with it",
            rejected=rejected,
            attention=(f"Nobody answered, so the job went on with {pick['label']} from the material: confirm the "
                       f"{label}." if pick else
                       f"Nobody answered, so the job went on without the {label}: {UNANSWERED[fld]}."))
        d = decision(self.doc, did, "edit", self.handler, "identify", "", [f"campaign.{fld}"] if pick else [], cites,
                     reasoning=r, **({"fields_changed": [f"campaign.{fld}"]} if pick else {}))
        text = (f"Nobody answered in {waited}, so I went on with {pick['label']} for the {label}, as the material "
                f"reads: confirm it." if pick else
                f"Nobody answered in {waited}, so I went on without the {label}: {UNANSWERED[fld]}.")
        self.add_chunk("identify", patch, list(decisions or []) + [d], facts=facts, text=text, msg_decision=d,
                       sources=self.layer_sources(facts))

    def skip_answer(self, q, by=None):
        """(Under the lock.) The person skipped the question (answer_question `skip: true`, §8.3): the
        field stays empty and the job goes on as it does for a question nobody answers, with no default
        picked, and later questions are still asked. Recorded as a gap, a decision and a chat message."""
        fld = q["address"].partition("#campaign.")[2]
        label = fld.replace("_", " ")
        who = by or "The person"
        self.skipped_fields.add(fld)
        if fld not in self.person_skipped:
            self.person_skipped.append(fld)
        if (self.pending_text or {}).get("field") == fld:
            self.pending_text = None
        self.gaps.append({"stage": "identify", "reason": "skipped"})
        named = [o["label"] for o in q["options"] if "value" in o]
        rejected = [rsn.rej("ask the question again", "the person chose to skip it")]
        if named:
            rejected.append(rsn.rej(f"take {named[0]} as the {label}", "the person skipped the question; nothing "
                                                                         "is guessed for them"))
        d = decision(self.doc, self.did("skip", q["id"]), "edit", self.handler, "identify",
                     f"{who} skipped the question about the {label} ({q['text']}); it stays open.", [],
                     reasoning=rsn.make(
                         f"Went on without the {label}: you skipped the question.",
                         [rsn.point(f"{who} skipped the question about the {label}"),
                          rsn.point(f"Without it, {UNANSWERED[fld]}")],
                         rsn.certainty("high", "nothing was chosen, so nothing was written"),
                         f"the person sets the {label}, or starts the campaign again with it",
                         rejected=rejected,
                         attention=f"You skipped the question, so the job went on without the {label}: "
                                   f"{UNANSWERED[fld]}."))
        self.add_chunk("identify", {}, [d], text=f"You skipped it, so I went on without the {label}: "
                                                 f"{UNANSWERED[fld]}.", msg_decision=d)

    def stage_identify(self):
        camp = self.W.get("campaign") or {}
        layers = self.caps.layers
        labels = {l["code"]: l["name"] for l in layers.leaves()}
        patch, decs, facts, notes = {"campaign": {}}, [], [], []
        did = self.did("identify", len(self.chunks))
        idec = decision(self.doc, did, "edit", self.handler, "identify", "", [], [])
        # What each written field rests on, the derived level of each, what lost.
        ev_material, ev_pins, levels, rejected = [], [], [], []

        def write(field, env):
            patch["campaign"][field] = dict(env, gate=GATES[field], decision=did)
            idec["targets"].append(f"{self.doc}#campaign.{field}")
            idec.setdefault("fields_changed", []).append(f"campaign.{field}")

        def flush():
            idec["rationale"] = " ".join(notes) or "Nothing settled from the material yet."
            p = patch if patch["campaign"] else {}
            if idec["targets"]:
                self.identify_reasoning(idec, ev_material, ev_pins, levels, rejected)
            return p, ([idec] if idec["targets"] else []) + decs

        # 1. the subject brand -----------------------------------------------------
        brand = (camp.get("brand") or {}).get("value")
        if not brand and "brand" not in self.skipped_fields:
            pt = self.pending_text if (self.pending_text or {}).get("field") == "brand" else None
            self.pending_text = None
            if pt:
                pool = layers.find_brands(pt["text"]) + [(b["ref"], b["name"]) for b in self.identify_raw()["brands"]]
                opts, found = id_rules.brand_options_from_text(pt["text"], pool)
                p, ds = flush()
                return self.ask("brand", "Which brand is the client's?" if found else
                                "Which brand is the client's? Type its name.", opts, True,
                                f"From \"{pt['text']}\":" if found else f"\"{pt['text']}\" does not name a brand I can use.",
                                ds, p, facts)
            raw_brands = self.identify_raw()["brands"]
            brands = [b for b in raw_brands if not self.brief_ref(b["span"]["material_id"])]
            kind, what = id_rules.decide_subject(brands)
            if kind == "ask_text":  # the material names no brand: the brief it started from may
                from_brief = self.brief_brand([b for b in raw_brands if self.brief_ref(b["span"]["material_id"])])
                if from_brief:
                    brand = from_brief["value"]
                    write("brand", {"value": brand, "origin": "proposed", "upstream_refs": from_brief["refs"]})
                    idec["cites"] += from_brief["refs"]
                    notes.append(f"{brand['name']} is the brand, from the brief this research started from "
                                 f"(proposed, to confirm).")
                    ev_pins.append(rsn.point(f"The brief this research started from names {brand['name']}",
                                             from_brief["refs"]))
                    levels.append(("medium", f"{brand['name']} comes from the brief, not the client's material; "
                                             f"confirm it"))
                    kind = "brief"
            # The material does not settle it, but the research was started from a client's page: that client
            # is who it is for (acceptance A1: "Which brand is the client's?" offered only the competitors the
            # question named). A brand named like the client is theirs; with none, the client itself is the brand,
            # proposed. Only when the material claims two or more brands as the client's does it still ask, and
            # then the client comes first.
            wc = extract_stage.workspace_client(self.clan)
            if kind in ("ask", "ask_text") and wc:
                cname = id_rules.client_brand_name(wc["name"])
                ours = next((b for b in brands if id_rules.same_house(b["name"], cname)), None)
                claimed = [b for b in brands if id_rules.checked_basis(b) != "none" and not b.get("comparator")]
                if ours:
                    brand = {"ref": ours["ref"], "name": ours["name"]}
                    write("brand", {"value": brand, "origin": "proposed", "source": ours["span"],
                                    "workspace_ref": wc["id"]})
                    idec["cites"] += [ours["span"]["material_id"], wc["id"]]
                    notes.append(f"{ours['name']} is the brand: the material names it, and the research was "
                                 f"started from {wc['name']}'s client page (proposed, to confirm).")
                    ev_material.append(rsn.point(f"The material names {ours['name']}", ours["span"]["material_id"]))
                    ev_pins.append(rsn.point(f"The research was started from {wc['name']}'s client page", wc["id"]))
                    levels.append(("medium", f"{ours['name']} is named like the client; confirm it"))
                    kind = "settled"
                elif len(claimed) < 2:
                    brand = {"ref": id_rules.brand_ref(cname), "name": cname}
                    write("brand", {"value": brand, "origin": "proposed", "workspace_ref": wc["id"]})
                    idec["cites"].append(wc["id"])
                    notes.append(f"{cname} is the brand: the research was started from {wc['name']}'s client page "
                                 f"(proposed, to confirm).")
                    ev_pins.append(rsn.point(f"The research was started from {wc['name']}'s client page", wc["id"]))
                    levels.append(("medium", f"{cname} is the client this research is for; confirm the brand"))
                    for b in brands:
                        opt = f"{b['name']} as the client's brand"
                        if opt not in [r["option"] for r in rejected]:
                            rejected.append(rsn.rej(opt, f"the material names it, not as the client's; the research "
                                                         f"is for {wc['name']}"))
                    kind = "settled"
                elif kind == "ask":
                    first = {"id": id_rules.opt_id(cname), "label": cname,
                             "value": {"ref": id_rules.brand_ref(cname), "name": cname},
                             "origin": "proposed", "workspace_ref": wc["id"]}
                    what = [first] + [o for o in what if o["id"] != first["id"]]
            if kind in ("brief", "settled"):
                pass
            elif kind == "subject":
                brand = {"ref": what["ref"], "name": what["name"]}
                write("brand", {"value": brand, "origin": "extracted", "source": what["span"]})
                idec["cites"].append(what["span"]["material_id"])
                notes.append(f"{what['name']} is the client's brand (read from the material).")
                basis = id_rules.checked_basis(what)
                mid = what["span"]["material_id"]
                if basis == "brand_label":
                    ev_material.append(rsn.point(f"The material labels {what['name']} as the brand", mid))
                    levels.append(("high", f"{what['name']} is labelled the brand in the material"))
                elif basis == "named_as_ours":
                    ev_material.append(rsn.point(f"The material calls {what['name']} the client's own", mid))
                    levels.append(("high", f"the material names {what['name']} as the client's"))
                else:
                    ev_material.append(rsn.point(f"{what['name']} is the only brand the material names, and not as "
                                                 f"a comparator", mid))
                    levels.append(("medium", f"{what['name']} is the only brand named; nothing labels it the "
                                             f"client's"))
                for b in brands:
                    opt = f"{b['name']} as the client's brand"
                    if b["ref"] != what["ref"] and opt not in [r["option"] for r in rejected]:
                        rejected.append(rsn.rej(opt, "the material presents it as a comparator" if b.get("comparator")
                                                else "the material does not name it as the client's"))
            else:
                p, ds = flush()
                if kind == "ask":
                    names = [o["label"] for o in what if "value" in o]
                    intro = (f"The material names {' and '.join(names) if len(names) < 3 else ', '.join(names)}"
                             f"{'' if len(names) > 1 else ', as a comparator'}, and does not say which is the "
                             f"client's. Research waits for your answer.")
                    return self.ask("brand", "Which brand is the client's?", what, True, intro, ds, p, facts)
                return self.ask("brand", "Which brand is this campaign for? Type its name.", [], True,
                                "I could not read the material for the brand, so I am asking." if self._identify_failed
                                else "I could not find the client's brand in the prompt or the material.", ds, p, facts)
        # With no brand (nobody answered which it is), identify goes on with the rest.
        bname = brand.get("name") if brand else None
        subject_ref = brand.get("ref") if brand else None
        if brand:
            layers.note_brand(subject_ref, bname)

        # 2. the roster row: pinned already, or looked up in the brand layer ---------
        set_aside = []  # topic leaves in the roster row that are not this brand's category (A44)
        pinned = [f for f in self.W_facts if brand and f.get("entity") == subject_ref
                  and str(f.get("key", "")).startswith("roster.") and f.get("status", "active") == "active"]
        if brand and not any(f["key"].startswith("roster.categories") for f in pinned):
            row = layers.roster(subject_ref)
            if row and row["categories"]:
                pin_did = self.did("roster", subject_ref)
                t = iso()
                # A topic leaf in the row next to another vertical's category is not this brand's category
                # (acceptance A44): it is not pinned, so nothing shows it as one.
                keep = set(id_rules.product_categories(list(row["categories"])))
                set_aside += [c for c in row["categories"] if c not in keep]
                for r in row["facts"]:
                    if r["key"].startswith("roster.categories") and r["value"] not in keep:
                        continue
                    facts.append({"id": r["id"], "entity": r["entity"], "key": r["key"], "value": r["value"],
                                  "unit": r["unit"], "as_of": r["as_of"], "retrieved_at": r["retrieved_at"],
                                  "sources": r["sources"], "confidence": fact_confidence(r["source_records"]),
                                  "licence": r["licence"], "status": "active", "version": r["version"],
                                  "supersedes": r["supersedes"],
                                  "origin": origin_uri("brand", r["entity"], r["key"], r["version"]),
                                  "decision": pin_did, "pinned_at": t,
                                  "pin_reason": f"Roster row ({r['key']}) from the brand layer, for campaign."
                                                f"{'categories' if 'categories' in r['key'] else 'client_org'}",
                                  "layer": "brand", "method": r.get("method") or "report",
                                  origin.KEY: origin.LAYER})
                lv = rsn.lowest(f["confidence"] for f in facts)
                tiers = sorted({x.get("tier", "?") for r in row["facts"] for x in r["source_records"]})
                decs.append(decision(self.doc, pin_did, "pin", self.handler, "lookup",
                                     f"Deterministic lookup of {brand['name']}'s roster row in the brand layer: "
                                     f"{len(facts)} row(s) pinned.", [f"facts[{f['id']}]" for f in facts],
                                     [s for f in facts for s in f["sources"]], reasoning=rsn.make(
                                         f"Pinned {brand['name']}'s roster row from the brand layer.",
                                         [rsn.point(f"The brand layer holds {f['key']} = {f['value']}",
                                                    f["id"], f["sources"]) for f in facts],
                                         rsn.certainty(lv, f"lowest derived confidence of the rows ({lv}); sources "
                                                           f"tiered {', '.join(tiers)}"),
                                         "the roster row is revised in the brand layer, or a person corrects it",
                                         rejected=[rsn.rej("ask the person for the categories",
                                                           "the brand layer already holds a roster row for "
                                                           "this brand")])))
                self.hits += [{"id": f["id"], "scope": "brand", "source": f["origin"]} for f in facts]
                # what each roster row cites goes into the document with it, so a citation leads somewhere
                for rec in row_source_records(row["facts"]):
                    self._layer_sources.setdefault(rec["id"], rec)
                pinned = pinned + facts
        cat_pins = sorted([f for f in pinned if f["key"] in ("roster.categories.primary", "roster.categories.secondary")
                           and re.fullmatch(r"[a-z0-9_]+\.[a-z0-9_]+", str(f.get("value")))],
                          key=lambda f: f["key"] != "roster.categories.primary")
        org_pin = next((f for f in pinned if f["key"] == "roster.client_org"
                        and re.fullmatch(r"org/[a-z0-9][a-z0-9-]*", str(f.get("value")))), None)

        # 3. categories ------------------------------------------------------------------
        cats_env = camp.get("categories")
        no_row = f"{bname} has no roster row" if brand else "No brand is settled, so no roster row gives it"
        if not cats_env and "categories" not in self.skipped_fields:
            if cat_pins:
                if not human_owned(self.W, ctx_decisions(self.clan), self.doc, "categories"):
                    row_vals = list(dict.fromkeys(f["value"] for f in cat_pins))
                    vals = id_rules.product_categories(row_vals)[:2]
                    used = [f for f in cat_pins if f["value"] in vals]
                    write("categories", {"value": vals, "origin": "proposed", "fact_ids": [f["id"] for f in used]})
                    idec["cites"] += [f["id"] for f in used]
                    # Words, not codes: the person reads this (acceptance A44 showed "household.laundry_cleaning").
                    names = ", ".join(labels.get(v, v) for v in vals)
                    notes.append(f"Categories from the roster row: {names} (proposed, to confirm).")
                    ev_pins.append(rsn.point(f"{brand['name']}'s roster row in the brand layer gives the categories "
                                             f"{names}", [f["id"] for f in used]))
                    for v in list(dict.fromkeys(row_vals + set_aside)):
                        if v not in vals and v in id_rules.TOPIC_LEAVES:
                            rejected.append(rsn.rej(f"the roster row's {labels.get(v, v)} as a category",
                                                    "it is a topic the ask covers, not what the brand sells; its "
                                                    "claims are read under the brand's own category"))
                    lv = rsn.lowest(f.get("confidence") for f in used)
                    levels.append((lv, f"the roster pins are {lv} (derived from source tier and corroboration)"))
                    for leaf, _sp in (self._identify_raw or {}).get("categories") or []:
                        if leaf not in vals:
                            rejected.append(rsn.rej(f"the material's reading, {labels.get(leaf, leaf)}",
                                                    "the brand layer's roster row is the record for this brand"))
            else:
                pt = self.pending_text if (self.pending_text or {}).get("field") == "categories" else None
                self.pending_text = None
                p, ds = flush()
                if pt:
                    self.category_words = pt["text"]
                    leaves = layers.find(pt["text"])
                    how = "the category tree"
                    if len(leaves) > 2 and len(pt["text"].split()) > 3:
                        # A word in a sentence matched a whole vertical, not a leaf: UAT 2026-12-21, "B2B: Mastercard
                        # Services and Commerce Media sold to marketers..." offered every Media and entertainment
                        # leaf. The closest leaves are asked for instead, and none may fit.
                        leaves = []
                    if not leaves:
                        codes = [l for l in labels]
                        try:
                            leaves = [l for l in self.caps.model.structured(
                                "classify_category", CLASSIFY_SYSTEM,
                                {"typed": pt["text"],
                                 "category_tree": [{"code": c, "name": n} for c, n in labels.items()]},
                                classify_schema(codes), max_tokens=500).get("leaves", []) if l in labels][:2]
                        except Exception as e:  # the typed words match no leaf: the question asks again
                            log.warning("start_campaign %s: classify_category did not answer (%s)", self.id,
                                        _why(e)[0])
                            leaves = []
                        how = "the closest leaves"
                    if leaves:
                        return self.ask("categories", "Which category is it?",
                                        id_rules.typed_leaf_options(leaves, labels), True,
                                        f"From \"{pt['text']}\" ({how}):", ds, p, facts)
                    return self.ask("categories", "Which category is it? Name it as the tree does, e.g. "
                                                  "\"EV and charging\", or skip this question.", [], True,
                                    f"\"{pt['text']}\" does not match a category leaf I know. If you skip it, research "
                                    f"still runs, without the category benchmarks.", ds, p, facts)
                cands = [(leaf, dict(sp, upstream_ref=self.brief_ref(sp["material_id"]))
                          if self.brief_ref(sp["material_id"]) else sp)
                         for leaf, sp in self.identify_raw()["categories"]]
                if cands:
                    return self.ask("categories", "Which category is it?",
                                    id_rules.category_options(cands, "extracted", labels), True,
                                    f"{no_row}, so its category is not known. The material points at these; pick one "
                                    f"or say what it is.", ds, p, facts)
                return self.ask("categories", "Which category is it? Type it.", [], True,
                                f"{no_row}, and the material does not say its category.", ds, p, facts)
        elif (cats_env and brand and cats_env.get("origin") in ("confirmed", "stated") and not cat_pins
              and self.roster_kept_out()):
            # A person settled the categories, and marked them Confidential (no_layers): the layer never learns them.
            notes.append(f"{brand['name']}'s categories are marked Confidential, so the brand layer's roster does "
                         f"not learn them.")
        elif cats_env and brand and cats_env.get("origin") in ("confirmed", "stated") and not cat_pins:
            # A person settled the categories: the brand layer learns the roster row.
            rdec = {"id": self.did("roster-write", subject_ref), "kind": "edit", "handler": self.handler,
                    "action": "roster_confirmed", "rationale": f"{cats_env.get('by') or 'A person'} confirmed "
                                                              f"{brand['name']}'s categories in the chat.",
                    "cites": [self.doc]}
            who = cats_env.get("by") or self.answer_by or "human:unknown"
            src = layers.add_source({"uri": who, "tier": "reviewer-verified", "domain": who,
                                     "licence": "client-confidential", "title": "confirmed in the chat"})
            layers.set_roster(subject_ref, brand.get("name"), list(cats_env.get("value") or [])[:2], rdec, [src])
            notes.append(f"{brand['name']}'s categories are written to the brand layer's roster.")

        # 4. markets ------------------------------------------------------------------------
        if not camp.get("markets") and "markets" not in self.skipped_fields:
            pt = self.pending_text if (self.pending_text or {}).get("field") == "markets" else None
            self.pending_text = None
            p, ds = flush()
            if not pt:  # the request names a region ("global", "Europe"): read it, offer it to confirm
                said = " ".join(m.text for m in self.materials() if getattr(m, "text", None))
                reg = market_rules.region_in(said)
                if reg:
                    pt = {"field": "markets", "text": reg[0], "region": reg}
            if pt:
                codes = market_rules.from_text(pt["text"])
                if codes:
                    reg = pt.get("region") or market_rules.region_in(pt["text"])
                    opts = [{"id": "markets", "label": market_list(codes), "value": codes, "origin": "stated"}]
                    if reg and len(codes) > 3:  # research runs once per market: offer the biggest three too
                        opts.append({"id": "markets_top3", "label": market_list(codes[:3]), "value": codes[:3],
                                     "origin": "stated"})
                    opts.append({"id": "other", "label": "Something else"})
                    intro = (f"I read “{reg[0]}” as these {len(codes)} markets. Research runs once per market, so "
                             f"more markets take longer and cost more:" if reg else f"From \"{pt['text']}\":")
                    return self.ask("markets", "Which markets is it for?", opts, True, intro, ds, p, facts)
                return self.ask("markets", "Which markets is it for? Name the countries.", [], True,
                                f"\"{pt['text']}\" does not name a country I can research.", ds, p, facts)
            return self.ask("markets", "Which markets is it for? Name the countries.", [], True,
                            "Nothing names a market, and research runs once per market.", ds, p, facts)

        # 5. the client ---------------------------------------------------------------------
        if not camp.get("client_org") and not human_owned(self.W, ctx_decisions(self.clan), self.doc, "client_org"):
            ext = self.identify_raw()["client"]
            # The desk client the research was started for is the client. A name the material gives (the agency
            # that received the RFP, a signature) or the roster row never overrides it (UAT 2026-12-21: "Client:
            # Catapult (read from the material)" on Mastercard's desk). Either still stands when it names the same.
            wc = extract_stage.workspace_client(self.clan)
            desk = extract_stage.org_value(wc["name"]) if wc and wc["id"] else None
            ext_same = bool(ext and desk and ext["value"]["ref"] == desk["ref"])
            pin_same = bool(org_pin and desk and org_pin["value"] == desk["ref"])
            if desk and not ext_same and not pin_same:
                write("client_org", {"value": desk, "origin": "proposed", "workspace_ref": wc["id"]})
                notes.append(f"Client: {desk['name']} (the client this research was started for, proposed).")
                ev_pins.append(rsn.point(f"The research was started from {desk['name']}'s client page", wc["id"]))
                levels.append(("medium", "the client is the workspace's; confirm it"))
                if ext:
                    rejected.append(rsn.rej(f"{ext['value']['name']}, named in the material, as the client",
                                            f"the research was started from {desk['name']}'s client page; a name "
                                            f"in the material (an agency, a signature) does not change whose it is"))
                if org_pin:
                    rejected.append(rsn.rej("the roster row's client", f"the research was started from "
                                                                       f"{desk['name']}'s client page"))
            elif org_pin:
                name = ext["value"]["name"] if ext and ext["value"]["ref"] == org_pin["value"] else \
                    org_pin["value"][4:].replace("-", " ").title()
                write("client_org", {"value": {"ref": org_pin["value"], "name": name}, "origin": "proposed",
                                     "fact_ids": [org_pin["id"]]})
                idec["cites"].append(org_pin["id"])
                notes.append(f"Client: {name} (from the roster row, proposed).")
                ev_pins.append(rsn.point(f"The roster row names the client, {name}", org_pin["id"]))
                lv = org_pin.get("confidence") if org_pin.get("confidence") in rsn.LEVELS else "low"
                levels.append((lv, f"the client pin is {lv} (derived)"))
            elif ext and not self.brief_ref(ext["span"]["material_id"]):
                write("client_org", {"value": ext["value"], "origin": "extracted", "source": ext["span"]})
                idec["cites"].append(ext["span"]["material_id"])
                notes.append(f"Client: {ext['value']['name']} (read from the material).")
                ev_material.append(rsn.point(f"The material names the client, {ext['value']['name']}",
                                             ext["span"]["material_id"]))
                levels.append(("high", "the client is quoted verbatim from the material"))
            else:
                self.client_fallback(write, idec, notes, ev_pins, levels, ext)

        # 6. the subject is never its own comparator (a later stage rewriting an
        #    earlier stage's field: new decision, read = what extract wrote, §3)
        cs = camp.get("competitor_set")
        if brand and cs and cs.get("origin") in ("extracted", "proposed") and \
                any(isinstance(c, dict) and c.get("ref") == subject_ref for c in cs.get("value") or []):
            keep = [c for c in cs["value"] if c.get("ref") != subject_ref]
            if keep:
                env = {k: v for k, v in cs.items() if k != "decision"}
                env["value"] = keep
                if "item_provenance" in env:
                    env["item_provenance"] = {k: v for k, v in env["item_provenance"].items() if k != subject_ref}
                    if not env["item_provenance"]:
                        env.pop("item_provenance")
                write("competitor_set", env)
            else:
                patch["campaign"]["competitor_set"] = None
                idec["targets"].append(f"{self.doc}#campaign.competitor_set")
            notes.append(f"{brand['name']} removed from the comparators: it is the client's brand.")
            ev_pins.append(rsn.point(f"{brand['name']} is the client's brand, so it is not its own comparator",
                                     f"{self.doc}#campaign.brand"))
            rejected.append(rsn.rej(f"keep {brand['name']} among the comparators",
                                    "a brand is never its own comparator"))

        idec["rationale"] = " ".join(notes) or "Subject brand, categories and markets already settled."
        p, ds = flush()
        if not ds:
            settled = [f"{self.doc}#campaign.{f}" for f in ("brand", "categories", "markets") if camp.get(f)]
            open_ = [f for f in ("brand", "categories", "markets") if f in self.skipped_fields]
            ds = [decision(self.doc, did, "edit", self.handler, "identify", idec["rationale"], [],
                           reasoning=rsn.make(
                               "Wrote nothing: the brand, categories and markets were already in the document."
                               if not open_ else
                               f"Wrote nothing more: nobody answered for the {' or the '.join(open_)}, so it stays "
                               f"open.",
                               [rsn.point("The document already holds them", settled) if settled else
                                rsn.point("Nothing more was settled")],
                               rsn.certainty("high", "the document holds each of them" if not open_ else
                                             "nothing more was written"),
                               "a person clears one of them" if not open_ else "the campaign is started again",
                               only_option="there was nothing left to identify"))]
        text = " ".join(notes) or (f"{bname}: brand, categories and markets are settled." if brand and
                                   not self.skipped_fields else "Went on with what is settled.")
        self.add_chunk("identify", p, ds, facts=facts, text=text, sources=self.layer_sources(facts))
        with self.lock:
            self.question = None
        return True

    def brief_brand(self, read):
        """The brand the carried brief names: what identify read from it (one
        brand, not a comparator), else its client paragraph as a name. ->
        {value, refs} or None."""
        kind, what = id_rules.decide_subject(read) if read else ("ask_text", None)
        if kind == "subject":
            return {"value": {"ref": what["ref"], "name": what["name"]},
                    "refs": [self.brief_ref(what["span"]["material_id"])]}
        ask = self.clan.get("upstream_ask") if isinstance(self.clan.get("upstream_ask"), dict) else {}
        fields = ask.get("fields") if isinstance(ask.get("fields"), dict) else {}
        for path in ("brand", "client"):
            name = extract_stage.brief_name(fields.get(path) or "", extract_stage.workspace_client(self.clan))
            if name and isinstance(ask.get("document_id"), str):
                return {"value": {"ref": id_rules.brand_ref(name), "name": name},
                        "refs": [f"{ask['document_id']}#{path}"]}
        return None

    def client_fallback(self, write, idec, notes, ev_pins, levels, ext):
        """No roster pin and no client in the material: the carried brief's client
        (read by identify, else its paragraph as a name), then the client the
        workspace belongs to. Each is proposed, to confirm."""
        if ext and self.brief_ref(ext["span"]["material_id"]):
            value, refs = ext["value"], [self.brief_ref(ext["span"]["material_id"])]
        else:
            p = extract_stage.upstream_proposals(self.clan).get("client_org")
            value, refs = (p["value"], p["upstream_refs"]) if p else (None, None)
        if value:
            write("client_org", {"value": value, "origin": "proposed", "upstream_refs": refs})
            idec["cites"] += refs
            notes.append(f"Client: {value['name']} (from the brief this research started from, proposed).")
            ev_pins.append(rsn.point(f"The brief this research started from names the client, {value['name']}",
                                     refs))
            levels.append(("medium", "the client comes from the brief; confirm it"))
            return
        wc = extract_stage.workspace_client(self.clan)
        value = extract_stage.org_value(wc["name"]) if wc and wc["id"] else None
        if value:
            write("client_org", {"value": value, "origin": "proposed", "workspace_ref": wc["id"]})
            notes.append(f"Client: {value['name']} (the client this research was started for, proposed).")
            # Cite the workspace client: a name may hold digits ("3 Mobile", "UAT 11120718"), and an
            # uncited point with a digit is refused as a figure, which failed the whole identify stage.
            ev_pins.append(rsn.point(f"The research was started from {value['name']}'s client page", wc["id"]))
            levels.append(("medium", "the client is the workspace's; confirm it"))

    def identify_reasoning(self, idec, ev_material, ev_pins, levels, rejected):
        """identify's reasoning: the model's points on the material (cite-checked
        against the material ids), the code's points on the pins it read, and
        the certainty from the rules — how the brand was settled, and the
        derived confidence of any pin a field was proposed from."""
        raw = self._identify_raw or {}
        fields = [t.partition("#campaign.")[2] for t in idec["targets"] if "#campaign." in t]
        level = rsn.lowest(l for l, _ in levels) if levels else "high"
        basis = "; ".join(b for l, b in levels if l == level) or "each field rests on a quote or a pin"
        r, _ = rsn.from_model(
            raw.get("grounds") if ev_material else None,
            decided=f"Settled {', '.join(f.replace('_', ' ') for f in fields) or 'nothing'} for the campaign.",
            known=raw.get("material_ids") or [m.id for m in self.materials()],
            certainty_=rsn.certainty(level, basis), fallback=ev_material, always=ev_pins,
            would_change_if="the client names a different brand, or the brand layer's roster row changes",
            rejected=rejected, only_option="the material and the layers point at one reading and nothing else",
            attention=("Only one brand is named and nothing labels it the client's; confirm it."
                       if level == "medium" and ev_material else None))
        rsn.give(idec, r)

    def stage_select(self):
        camp = self.W.get("campaign") or {}
        markets = list((camp.get("markets") or {}).get("value") or [])
        cats = list((camp.get("categories") or {}).get("value") or [])
        prompt = next((m for m in self.materials() if m.kind == "prompt"), None)
        leaves = {l["code"]: l for l in self.caps.layers.leaves()}
        from .research import LENS_QUESTIONS
        failed = None
        try:
            raw = self.caps.model.structured(
                "select", SELECT_SYSTEM,
                {"prompt": prompt.text if prompt else "", "prompt_material_id": prompt.id if prompt else None,
                 "markets": markets,
                 "categories": [{"code": c, "name": (leaves.get(c) or {}).get("name", c),
                                 "regulated": (leaves.get(c) or {}).get("regulated")} for c in cats],
                 "lenses": [{"lens": l, "title": LENS_TITLES[l], "question": LENS_QUESTIONS[l][0]} for l in LENSES]},
                SELECT_SCHEMA, max_tokens=4000)
        except Exception as e:  # no plan from the model: the default plan, every lens in every market
            kind, detail = _why(e)
            log.warning("start_campaign %s: select's model call did not answer (%s): %s", self.id, kind, detail)
            with self.lock:
                self.gaps.append({"stage": "select", "reason": kind})
            raw, failed = {}, f"{WHAT[kind]} ({detail[:160]})"
        skip = {}
        for item in raw.get("lenses") or []:
            l, reason = item.get("lens"), (item.get("reason") or "").strip()
            if l not in LENSES or not reason:
                continue  # a skip needs a reason; without one the lens runs
            if not item.get("run"):
                skip[(l, None)] = reason
            else:
                for m in item.get("skip_markets") or []:
                    m = market_rules.normalise(m)
                    if m in markets and len(markets) > 1:
                        skip[(l, m)] = reason
        pairs = [(l, m) for l in LENSES for m in markets if (l, None) not in skip and (l, m) not in skip]
        skipped = [{"lens": l, **({"market": m} if m else {}), "reason": r} for (l, m), r in
                   sorted(skip.items(), key=lambda kv: (LENSES.index(kv[0][0]),
                                                        markets.index(kv[0][1]) if kv[0][1] in markets else -1))]
        did = self.did("select")
        prior = [x for x in ((self.W.get("selection") or {}).get("lenses_skipped") or [])
                 if (x.get("lens"), x.get("market")) not in {(s["lens"], s.get("market")) for s in skipped}
                 and not any(x.get("lens") == l and x.get("market") in (None, m) for l, m in pairs)]
        for s in skipped:
            s["decision"] = did
        d = decision(self.doc, did, "edit", self.handler, "select",
                     f"Selected {len(pairs)} lens x market pair(s) for this prompt; skipped {len(skipped)}"
                     + (": " + "; ".join(f"{s['lens']}{'/' + s['market'] if 'market' in s else ''}" for s in skipped)
                        if skipped else "") + ".",
                     ["selection.lenses_skipped"] + [f"selection.lenses_skipped[{s['lens']}"
                                                     f"{'/' + s['market'] if 'market' in s else ''}]" for s in skipped],
                     [prompt.id] if prompt else [], fields_changed=["selection.lenses_skipped"],
                     reasoning=self.select_reasoning(raw.get("grounds"), prompt, pairs, skipped, markets, failed))
        by_lens = {}
        for l, m in pairs:
            by_lens.setdefault(l, []).append(m)
        text = (f"Researching {len(by_lens)} lens(es) across {market_list(markets)}."
                + "".join(f" {LENS_TITLES[s['lens']]} is skipped"
                          f"{' in ' + market_list([s['market']]) if 'market' in s else ''}: {s['reason']}"
                          for s in skipped))
        if failed:
            text += f" The model could not plan the research: {failed}. Every lens runs in every market, the default."
        self.add_chunk("select", {"selection": {"lenses_skipped": prior + skipped}}, [d], text=text)
        with self.lock:
            self.selected = (pairs, skipped)
        self.found_questions(raw.get("questions") or [], prompt)
        return True

    # -- the questions the prompt asks ------------------------------------------------
    def found_questions(self, raw, prompt):
        """The prompt's questions, each found in the prompt's own words (a question the model wrote that the
        prompt does not hold is dropped), written to asks[<id>] as pending so the report shows them from
        the start, answered or loading."""
        if not prompt or not raw:
            return
        out, dropped, seen = [], [], set()
        for q in raw:
            text, quote = str(q.get("text") or "").strip()[:1000], str(q.get("quote") or "").strip()
            if not text or text.lower() in seen:
                continue
            if not quote or not find_quote(prompt.text, quote):
                dropped.append(text)
                continue
            seen.add(text.lower())
            lens = q.get("lens") if q.get("lens") in LENSES else LENSES[0]
            out.append({"id": ulid_like("ask_", len(out) + 1, self.doc, self.id, text), "text": text,
                        "lens": lens, "covered": bool(q.get("covered"))})
        if not out:
            if dropped:
                self.caps.runlog.note("questions_dropped", n=len(dropped), detail="not in the prompt's words")
            return
        at, did = iso(), self.did("questions")
        asks = {q["id"]: {"id": q["id"], "question": q["text"], "about": None, "asked_in": "prompt",
                          "in_report": True, "in_section": False, "lens": q["lens"], "topic": q["text"][:80],
                          "answer": [], "missing": [], "status": "pending", "searched": False, "new_facts": [],
                          "searches": [], "web_sources": 0, "asked_at": at, "decision": did} for q in out}
        n = len(out)
        r = rsn.make(f"Found {'one question' if n == 1 else 'the questions'} the prompt asks, to answer after the "
                     f"report.",
                     [rsn.point("The prompt asks: " + "; ".join(f"“{q['text']}”" for q in out), [prompt.id])]
                     + ([rsn.point("Left out, not in the prompt's words: " + "; ".join(f"“{t}”" for t in dropped),
                                   [prompt.id])] if dropped else []),
                     rsn.certainty("high", "each question rests on the prompt's own words, found in it"),
                     "the person asks something else, or changes the prompt",
                     rejected=[rsn.rej("answer only what the lenses cover", "the person asked these in the prompt")])
        d = decision(self.doc, did, "edit", self.handler, "find_questions",
                     f"The prompt asks {n} question(s); each is answered once the report is written.",
                     [f"asks[{q['id']}]" for q in out], [prompt.id], fields_changed=["asks"], reasoning=r)
        listing = "; ".join(f"“{q['text']}”" for q in out)
        self.add_chunk("select", {"asks": asks}, [d],
                       text=f"You asked: {listing}. I’ll answer {'it' if n == 1 else 'each'} in the report, "
                            f"from what the research finds.")
        with self.lock:
            self.questions = out

    def _pool(self):
        with self.lock:
            if self._qpool is None:
                self._qpool = ThreadPoolExecutor(max_workers=max(1, int(self.settings.research_concurrency or 1)),
                                                 thread_name_prefix=f"campaign-{self.id}-q")
            return self._qpool

    def _asker(self, q, clan):
        return Asker(self.doc, clan.get("version"), clan, self.handler, self.caps, q["text"], q["lens"],
                     self.settings, aid=q["id"], asked_in="prompt")

    def start_early_searches(self, lenses):
        """A question no researched lens covers searches the web beside the research: the lens research
        will not answer it, so it does not wait for jev to say so."""
        early = [q for q in self.questions if not q["covered"] or q["lens"] not in lenses]
        if not early:
            return
        clan = self.wclan()

        def search(q):
            a = self._asker(q, clan)
            return a.search_once(q["text"], 0, q["lens"], time.monotonic() + ASK_BUDGET_S - 25.0)
        for q in early:
            with self.lock:
                if q["id"] not in self._early:
                    self._early[q["id"]] = self._pool().submit(search, q)

    def start_answers(self):
        """Each question answered from what the run gathered (its pins, sources and findings), plus what its
        early search found, in parallel. Started once, when the report stage starts."""
        with self.lock:
            todo = [q for q in self.questions if q["id"] not in self._answers]
        if not todo:
            return
        clan = self.working_clan()

        def answer(q):
            pre = self._early.get(q["id"])
            prefetch = None
            if pre is not None:
                try:
                    prefetch = pre.result(timeout=ASK_BUDGET_S)
                except Exception as e:  # noqa: BLE001 - the answer searches itself instead
                    log.warning("start_campaign %s: the early search for %s failed: %s", self.id, q["id"], e)
            return self._asker(q, clan).run(prefetch=prefetch)
        for q in todo:
            with self.lock:
                self._answers[q["id"]] = self._pool().submit(answer, q)

    def select_reasoning(self, raw, prompt, pairs, skipped, markets, failed=None):
        """select's reasoning: the model's points, cite-checked against the
        prompt's material id; certainty from the rules — a skip whose reason
        is the prompt's own words is certain, one the model inferred is not."""
        pid = [prompt.id] if prompt else []

        def quotes_prompt(reason):
            """The reason is the prompt's words, or quotes them."""
            spans = [reason] + re.findall(r'["\u201c]([^"\u201d]{8,})["\u201d]', reason)
            return bool(prompt) and any(find_quote(prompt.text, x) for x in spans)
        inferred = [s for s in skipped if not quotes_prompt(s["reason"])]
        if failed:
            level, basis = "medium", "the model gave no plan, so the default plan runs"
        elif not skipped:
            level, basis = "high", "every lens runs in every market, the default"
        elif inferred:
            level, basis = "medium", "a skip rests on the model's reading rather than the prompt's words"
        else:
            level, basis = "high", "every skip quotes the prompt's own instruction"
        n = len({l for l, _ in pairs})
        where = lambda s: f" in {market_list([s['market']])}" if "market" in s else ""
        fallback = [rsn.point("Every lens runs by default unless the prompt says otherwise", pid)]
        fallback += [rsn.point(f"{LENS_TITLES[s['lens']]}{where(s)} is skipped: {s['reason']}", pid)
                     for s in skipped]
        rejected = [rsn.rej(f"research {LENS_TITLES[s['lens']]}{where(s)}", s["reason"]) for s in skipped]
        if not skipped:
            rejected.append(rsn.rej("skip lenses the prompt does not mention",
                                    "research covers every lens unless the prompt limits it"))
        attention = (f"Skipped for a reason the prompt does not state: "
                     f"{'; '.join(LENS_TITLES[s['lens']] + where(s) for s in inferred)}." if inferred else None)
        if failed:
            attention = f"The model could not plan the research: {failed}. Every lens runs in every market."
        r, _ = rsn.from_model(
            raw, decided=f"Research {n} lens(es) across {market_list(markets)}; skip {len(skipped)}.",
            known=pid, certainty_=rsn.certainty(level, basis), fallback=fallback,
            would_change_if="the person asks for a skipped lens, or limits the research further",
            rejected=rejected, attention=attention)
        return r

    def stage_research(self):
        pairs = self.selected[0] if self.selected else []
        camp = self.W.get("campaign") or {}
        if not pairs and not (camp.get("markets") or {}).get("value"):
            with self.lock:
                self.gaps.append({"stage": "research", "reason": "no_market"})
            d = decision(self.doc, self.did("research"), "edit", self.handler, "research",
                         "No market is settled: nothing to research.", [], reasoning=rsn.make(
                             "Researched nothing: no market is settled.",
                             [rsn.point("Research runs once per market, and the campaign names none")],
                             rsn.certainty("high", "the campaign holds no market"),
                             "the campaign is started again with its markets",
                             rejected=[rsn.rej("pick a market", "the markets are the client's to name, never guessed")],
                             attention="No research ran: no market is settled. Start the campaign again naming the "
                                       "markets."))
            self.add_chunk("research", {}, [d], text="Nothing to research: no market is settled.")
            return True
        if not pairs:
            d = decision(self.doc, self.did("research"), "edit", self.handler, "research",
                         "Nothing selected: no lens x market to research.", [], reasoning=rsn.make(
                             "Researched nothing: every lens was skipped.",
                             [rsn.point("The selection leaves no lens and market to research",
                                        f"{self.doc}#selection.lenses_skipped")],
                             rsn.certainty("high", "the selection is empty"),
                             "the person asks for a lens", only_option="there was nothing selected to research",
                             attention="No research ran; the report will have nothing researched to show."))
            self.add_chunk("research", {}, [d], text="Nothing to research: every lens was skipped.")
            return True
        lenses = [l for l in LENSES if any(p[0] == l for p in pairs)]
        markets = list(dict.fromkeys(m for _, m in pairs))
        cats = list((camp.get("categories") or {}).get("value") or [])[:2]
        # No category settled (skipped, unanswered, or nothing in the tree fits): research still runs, about the
        # brand and its comparators in each market, with no category benchmarks (UAT 2026-12-21: a B2B brief
        # whose category was skipped got no research at all). What the person typed for it steers the searches.
        uncat = None
        if not cats:
            words = self.category_words
            uncat = ("Ran without a category: none is settled, so the category benchmarks were skipped"
                     + (f" and the searches used your words, \u201c{words.strip()[:80]}\u201d" if words else "")
                     + ". Set the category and run the research again for them.")
        self.start_early_searches(lenses)
        r = Researcher(self.doc, self.W_version, self.wclan(), self.handler, self.caps, lenses, markets, cats,
                       pairs=set(pairs), reuse_days=self.settings.reuse_days,
                       concurrency=self.settings.research_concurrency, seed=self.id, materials=self.materials(),
                       discover=True, category_words=self.category_words if not cats else None)
        result, change, hits = r.run()
        self.hits += hits
        decs = change["decisions"]
        merge = next(d for d in decs if d["action"] == "research_merge")
        for k in change["data_patch"].get("selection", {}):
            a = f"{self.doc}#selection.{k}"
            if not any(t == a or t.startswith(a + "[") for d in decs for t in d["targets"]):
                merge["targets"].append(a)
        srcs = result.get("sources") or {}
        tiers = {}
        for s in srcs.values():
            tiers[s["tier"]] = tiers.get(s["tier"], 0) + 1
        text = (f"Research: {result['summary']}"
                + (f" Sources by tier: {', '.join(f'{v} {k}' for k, v in sorted(tiers.items()))}." if tiers else ""))
        if uncat:
            text = f"{uncat} {text}"
            why = merge.get("reasoning")
            if isinstance(why, dict):
                why["attention"] = f"{why['attention']} {uncat}" if why.get("attention") else uncat
        self.add_chunk("research", change["data_patch"], decs, facts=change["facts_append"], text=text,
                       msg_decision=merge, sources=change.get("sources_append") or [])
        return True

    def stage_synthesise(self):
        try:
            result, change, hits = synth_stage.run_synthesis(self.doc, self.W_version, self.wclan(), {},
                                                             self.handler, self.caps, seed=self.id,
                                                             with_audience=True)
        except TaskError:
            d = decision(self.doc, self.did("synthesise"), "edit", self.handler, "synthesise",
                         "No pins to synthesise from; no finding is invented.", [], reasoning=rsn.make(
                             "Proposed no finding: research pinned no facts.",
                             [rsn.point("A finding must cite pins, and the document holds none")],
                             rsn.certainty("high", "the document holds no pin"),
                             "research pins facts", only_option="without a pin there is nothing to cite"))
            self.add_chunk("synthesise", {}, [d], text="No points to work out: we found no facts for them to rest on.")
            return True
        self.hits += hits
        n = len(change["findings_append"])
        text = (f"{n} finding(s), each derived by the agent and waiting for a person to verify or reject."
                if n else "No new findings: what the pins say is already written up.")
        decs = change["decisions"] or [decision(
            self.doc, self.did("synthesise"), "edit", self.handler, "synthesise", result["summary"], [],
            reasoning=rsn.make("Proposed no new finding.",
                               [rsn.point("Every set of pins worth a statement is already written up",
                                          [f["id"] for f in ctx_findings(self.wclan())])],
                               rsn.certainty("high", "the findings already cover the pins"),
                               "research pins new facts", only_option="nothing new was left to say"))]
        self.add_chunk("synthesise", change["data_patch"], decs, findings=change["findings_append"], text=text)
        return True

    def working_clan(self):
        """The document as it stands once every chunk of ours it lacks has
        landed: what the report composes from when no poll brought them."""
        with self.lock:
            clan = self.latest_clan
            known = known_ids(clan)
            data = copy.deepcopy(ctx_data(clan))
            facts, findings = copy.deepcopy(ctx_facts(clan)), copy.deepcopy(ctx_findings(clan))
            for c in self.chunks:
                if c.refused or c.ids <= known:
                    continue
                data = apply_patch(data, c.patch)
                facts += [f for f in c.facts if f["id"] not in {x["id"] for x in facts}]
                findings += [f for f in c.findings if f["id"] not in {x["id"] for x in findings}]
        if isinstance(data.get("projection"), dict):
            data["projection"].pop("built_from", None)  # the host's hashes describe the older members
        return {**clan, "data": data, "facts": facts, "findings": findings}

    def stage_report(self):
        self.start_answers()  # the questions are answered while the report is written, never holding it up
        working = self._report_from == "working"
        # the request's document, now holding every earlier stage — or, when no
        # poll brought them in time, the job's own copy of it
        clan = self.working_clan() if working else self.latest_clan
        try:
            report, cites, hits, why = report_stage.compose(self.doc, clan, self.handler, self.caps)
        except TaskError as e:  # nothing to cite: no report, and the reason, never a stalled job
            return self.no_report(e.message)
        if working:
            note = ("Composed from the job's own copy of the document: no poll brought the earlier stages in time. "
                    "Refresh report composes it from the document.")
            why["attention"] = f"{why['attention']} {note}" if why.get("attention") else note
        d = decision(self.doc, self.did("report"), "edit", self.handler, "report",
                     "The report stage: structured blocks over the pins and findings the document held once the "
                     "earlier stages had landed. Every claim was checked against the document: it cites a pin or a "
                     "finding and states no figure they do not hold.", ["report"], cites, fields_changed=["report"],
                     reasoning=why)
        self.hits += hits
        self.add_chunk("report", {"report": report}, [d], base=clan.get("version"), read_from=ctx_data(clan),
                       text="Report ready. The short list under it is what to confirm before the brief.")
        with self.lock:
            self.reported = True
        return True

    def stage_answer(self):
        """Each answer to the prompt's questions lands as it is ready. One still unanswered after ANSWER_WAIT
        is written not answered in time, with what it asked, so the report can offer to ask it again."""
        if not self.questions:
            return True
        self.start_answers()  # when the report stage was gone without
        with self.lock:
            futs = {f: qid for qid, f in self._answers.items()}
        by_id = {q["id"]: q for q in self.questions}
        said, done = {"answered": 0, "partial": 0, "not_found": 0, "late": 0}, set()
        deadline = time.monotonic() + self._limit("answer_wait")
        pending = set(futs)
        while pending:
            left = deadline - time.monotonic()
            if left <= 0:
                break
            finished, pending = wait(pending, timeout=min(left, 5.0), return_when=FIRST_COMPLETED)
            for f in finished:
                q = by_id[futs[f]]
                try:
                    result, change, hits = f.result()
                except Exception as e:  # noqa: BLE001 - one question that fails is that question's gap
                    log.warning("start_campaign %s: answering %s failed: %s", self.id, q["id"], e)
                    self.late_answer(q, f"it stopped with an error ({type(e).__name__})")
                    said["late"] += 1
                    done.add(q["id"])
                    continue
                self.hits += hits
                facts, sources = self.not_yet_held(change["facts_append"], change.get("sources_append") or [])
                self.add_chunk("answer", change["data_patch"], change["decisions"], facts=facts, sources=sources)
                said[result["status"]] += 1
                done.add(q["id"])
        for q in self.questions:
            if q["id"] not in done:
                self.late_answer(q, "it ran out of time")
                said["late"] += 1
        parts = [f"{n} {w}" for n, w in ((said["answered"], "answered"), (said["partial"], "partly answered"),
                                          (said["not_found"], "not answered from what we found"),
                                          (said["late"], "not answered in time")) if n]
        d = decision(self.doc, self.did("answer"), "edit", self.handler, "answer",
                     "The prompt's questions, each answered in the report.", [], reasoning=rsn.make(
                         "Answered the questions the prompt asked.",
                         [rsn.point("Each question's answer is written in the report under Your questions",
                                    [f"{self.doc}#asks[{q['id']}]" for q in self.questions])],
                         rsn.certainty("high", "it reports what each answer recorded"),
                         "a question is asked again", only_option="every question asked gets its answer"))
        self.add_chunk("answer", {}, [d], text=f"Your questions: {', '.join(parts)}. The answers are at the top "
                                               f"of the report.")
        return True

    def not_yet_held(self, facts, sources):
        """What an answer adds that the run has not already: the questions are answered in parallel from one
        snapshot, so two searches can pin the same fact (one id, each with its own decision). The host refuses
        a change appending an id it holds with other content, whole (local run 2026-12-03: the second answer
        never landed). The copy already held stands, and the answer's cites resolve to it."""
        with self.lock:
            held_f = {f.get("id") for f in self.W_facts} | {f.get("id") for f in ctx_facts(self.latest_clan)}
            held_s = set(ctx_sources(self.latest_clan)) | {x.get("id") for c in self.chunks if not c.refused
                                                            for x in c.sources}
        return [f for f in facts if f.get("id") not in held_f], [x for x in sources if x.get("id") not in held_s]

    def late_answer(self, q, why):
        """A prompt question with no answer: written so, with Ask again on the report."""
        did = self.did("answer", q["id"], "late")
        rec = {"id": q["id"], "question": q["text"], "about": None, "asked_in": "prompt", "in_report": True,
               "in_section": False, "lens": q["lens"], "topic": q["text"][:80], "answer": [], "missing": [],
               "status": "not_answered", "why": why, "searched": False, "new_facts": [], "searches": [],
               "web_sources": 0, "answered_at": iso(), "decision": did}
        d = decision(self.doc, did, "edit", self.handler, "ask_research", "", [f"asks[{q['id']}]"],
                     fields_changed=["asks"], reasoning=rsn.make(
                         f"Could not answer “{q['text'][:100]}”: {why}.",
                         [rsn.point(f"The question was not answered: {why}", [f"{self.doc}#asks[{q['id']}]"])],
                         rsn.certainty("high", "no answer came back"),
                         "the person asks it again", only_option="there is no answer to write",
                         attention="A question from the prompt is not answered yet; ask it again from the report."))
        self.add_chunk("answer", {"asks": {q["id"]: rec}}, [d])

    def no_report(self, reason):
        """A report must cite a pin or a finding (§8.5); with none there is no
        report, and the job ends saying why and what it went on without."""
        with self.lock:
            self.gaps.append({"stage": "report", "reason": "nothing_to_cite"})
            stages = list(dict.fromkeys(g["stage"] for g in self.gaps
                                        if g["stage"] != "report" and g["reason"] != "skipped"))
            skipped_by_you = list(self.person_skipped)
        without = f" It went on without: {', '.join(stages)}." if stages else ""
        d = decision(self.doc, self.did("report", "none"), "edit", self.handler, "report", "", [], reasoning=rsn.make(
            "Wrote no report: the document holds nothing to cite.",
            [rsn.point("Every report claim cites a pin or a finding, and the document holds neither"),
             rsn.point("What the campaign went without is named in the chat"
                       + (f": {', '.join(stages)}" if stages else ""))],
            rsn.certainty("high", "the document holds no pin and no finding"),
            "research pins facts, then Refresh report composes one",
            rejected=[rsn.rej("write a report without sources", "a claim nothing cites is never shown")],
            attention=f"No report: {reason[:200]}.{without} Refresh report composes one once research lands."))
        skipped = [DOING.get(st, st) for st in stages]
        said = f" We couldn't finish {', '.join(skipped)}." if skipped else ""
        if skipped_by_you:
            said += f" You skipped the question about the {' and the '.join(skipped_by_you)}."
        self.add_chunk("report", {}, [d], text=f"There's no report: nothing was looked up that it could cite.{said} "
                                               f"Refresh report writes one once there is.", gap=True)
        return True


def _sub(patch, path):
    node = patch
    for p in path.split("."):
        node = node[p]
    for p in reversed(path.split(".")):
        node = {p: node}
    return node
