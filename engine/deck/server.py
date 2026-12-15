#!/usr/bin/env python3
"""The Deck Maker engine server: run_deck behind a small HTTP port, stopping at each gate. One segment per document at a time, and up to
NAPKIN_DECK_MAX_RUNS documents at once; a run past that waits for a slot (and says so) and starts by itself.

    python3 -m deck.server                      # from engine/; listens on 127.0.0.1:8793

The middleware's ``build_deck`` task calls it (features/deck-maker-server.clan); nothing else does. It holds no document: the
caller sends the inputs and the person's approvals, and the server decides how far to run. The stage outputs are kept in a
folder per document and inputs (a cache: a missing cache never invents output, it runs again or refuses), so a run resumes
where the last segment stopped and recorded stages replay for free. A document's last run is also written to ``<data>/<doc>/current.json``,
so a restarted engine (a deploy) still serves a finished deck's files and run.

Routes (JSON; failures are non-2xx with ``{"error": {"type", "message"}}``, never a 200 with an error in it)::

    GET  /status                 what is on, which documents are building and which wait for a slot
    POST /run                    {doc, inputs, approvals, mode, render?, production_upstream?, territories_upstream?, brief_upstream?, brand_upstream?, research_upstream?}: start the next segment of this document's run
                                 (production_upstream {id, data}: the Production project the deck was spun off from, carried whole;
                                 production_assets {base, pass}: the relay's address and napkin-web's read-only assets pass for it, a secret)
    GET  /run/<doc>              the run so far: state, the run object the screens read, and once built the payload
    GET  /file/<doc>/<name>      a finished file (deck.html, deck.pptx, deck.pdf, report.json)
    POST /cancel/<doc>           stop the document's running segment at its next safe point: it ends failed, error.kind stopped,
                                 retryable, every stage it wrote kept (the run still says building, with a Stopping notice, until then)
    POST /production             {doc, name, data_b64}: keep a Production .clan or export zip for this document (deck-prod-picker); every
                                 later build whose inputs.production names its sha256 is run with --production FILE

deck-gate-edits adds to POST /run (the beat editor's way, at gates 2 and 3): ``territories_edit`` and ``idea_edit`` (the person's words,
applied on that gate's approval with no model call, as ``storyline_edit`` is at gate 1) and ``requests`` (the person's asks that need the
model: retry with a note, live only; their own idea at gate 3). The view gains ``run.human`` (each request's status and message).

The straight-through run (owner decision 2026-12-05, ``spec.AUTOPICK``, deck/autopick.py): the engine passes gate 2 (the blind judge's
first route) and gate 3 (the idea stage d wrote) by itself and records each choice like an approval, by the engine with its reason; the
view gains ``run.auto`` ({skipped, approvals, decisions}). POST /run's ``stop_at_every_step: true`` holds all three gates as before. A judge
with no clear pick, or a gate the person touched, still stops; a person's pick, edit or ask at a gate the engine passed rebuilds from there.

Env (all optional)::

    NAPKIN_DECK_PORT       listen port (default 8793; 8787 is the agent-server, 8788 the live relay, 8795 the middleware)
    NAPKIN_DECK_DATA       where the per-document folders go (default ./deck-runs)
    NAPKIN_DECK_REPLAY     a folder of recorded stage files: with it, mode "replay" replays them, paced by nothing, free
    NAPKIN_DECK_LIVE       1 to allow mode "live": paid model calls (about 0.50 to 0.95 USD a deck: the 2026-10-05 eval rescaled to the 17 Nov 2026 price table). Off by default
    NAPKIN_DECK_MAX_USD    the most one run may spend live (default 2.00); the run stops, with its message, at the cap
    NAPKIN_DECK_IMAGES     1 to allow picture generation (deck-image-gen): off by default; pictures are made only with RUNWAYML_API_SECRET set too (the picture check runs on every build either way)
    NAPKIN_DECK_IMAGES_MAX_USD  the ceiling on one deck's picture spend over its whole life (default 2.00, never above 2.50 but for a person's one recorded raise, to 3.00 at most), failures, stage g, auto-fill and Review actions included
    NAPKIN_DECK_MAX_RUNS   how many documents build at once (default 3: a build waits on model calls far more than it computes, and the
                           cloud's deck container has 2 GiB); a run past it waits for a slot, never refused

The gates: storyline (after stage b), territories (after c), idea (after d); an investor deck has the storyline only (after i).
A gate is held until the request carries the person's approval of it AND that gate's stage output already existed when the request
arrived, so an approval of an earlier run never skips a gate of a new one. After the last gate the engine goes on by itself.
"""
from __future__ import annotations

import contextlib
import hashlib
import io
import json
import re
import os
import shutil
import sys
import threading
import time
import traceback
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlparse

from . import inputs as inputs_mod
from . import autopick, gate_edit, profiles, prod_picker, slide_rewrite, spec, storyline_edit
from . import slide_level
from . import sourced
from . import imagegen, run_deck, run_state as rs, runlog

#: The stage files each gate's stage writes, and what a replay copies in for each step. Order is the pipeline's.
STAGE_FILES = {"a0": ("a0_intake.json",), "a": ("a_requirements.json",), "b": ("b_storyline.json", "insight_judge.json"),
               "c": ("c_territories.json",), "d": ("d_idea.json",), "i": ("i_investor.json",), "final": ("fit.json", "e_copy.json", "red_team.json", "e_repair_1.json", "e_repair_2.json", "repair_record.json")}
ORDER = {"agency": ["a0", "a", "b", "c", "d", "final"], "investor": ["a0", "i", "final"]}
#: The gate after each stage, per deck kind.
PLAN = {"agency": [("b", "storyline"), ("c", "territories"), ("d", "idea")], "investor": [("i", "storyline")]}
KINDS = tuple(PLAN)
SERVED = ("deck.html", "deck.pptx", "deck.pdf", "report.json", "pictures.json",   # pictures.json: Review's picture panel (deck-picture-controls)
          "working_notes.md", "coverage.json")   # the Deck page's Working notes and Coverage downloads (run_deck._write_working_files)
#: A document's last run, written beside its run folders after every segment (``<data>/<doc>/current.json``): which folder it ran in and
#: what the screens read. A restarted engine (a deploy, a crash) holds nothing in memory; it reads this to find the document again, so a
#: finished deck's files and run are still served (UAT 2026-11-26: a deploy made a built deck's Export say "no deck.pptx").
CURRENT = "current.json"
#: What a segment the restart cut short says: the stages written before it stay, so building again picks up from there.
RESTARTED = ("The deck engine restarted while this deck was building. Build the deck again: it picks up from the last finished step, "
             "and nothing already paid for is paid again.")
#: Package 03: what the run says when the server picked a segment up again by itself (once), and when a segment ran past its deadline.
RESUMED = "The model service dropped out during a step. The engine picked the deck up again by itself from the last finished step (once)."
RESTART_RESUMED = "The deck engine restarted while this deck was building. It picked the deck up again by itself from the last finished step."
DEADLINE = ("This step ran past its time limit, so the engine stopped waiting for it. Build the deck again: it picks up from the last "
            "finished step, and nothing already paid for is paid again.")
#: Package 45: pictures are on for this engine (NAPKIN_DECK_IMAGES=1) but it has no Runway key, so the build makes none: the page says so.
NO_PICTURE_KEY = "Pictures are off here: no picture key"
#: A segment's longest life (NAPKIN_DECK_SEGMENT_MAX_S): a hung call cannot hold a deck for ever. A model request is bounded at 600 s
#: (stages.CALL_TIMEOUT_S) with two retries; the final segment can add 600 s of picture polling. One hour covers that with room.
SEGMENT_MAX_S = 3600.0
#: The request a running segment came from, kept beside the document (without its secrets) so a restarted engine resumes it once.
RESUME = "resume.json"
CONTENT = {".html": "text/html; charset=utf-8", ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
           ".pdf": "application/pdf", ".json": "application/json", ".md": "text/markdown; charset=utf-8"}
#: Package 54: the client copy (run_deck --client-copy), written beside the review files only when a picture is held back from the client.
#: Served by these flat names (a file name in the URL has no folder); the document lists them as exports.client_<format>.
CLIENT_DIR = "client"
CLIENT_SERVED = {"client_deck.html": "deck.html", "client_deck.pptx": "deck.pptx", "client_deck.pdf": "deck.pdf"}
CLIENT_EXPORTS = (("client_web", "client_deck.html"), ("client_pptx", "client_deck.pptx"), ("client_pdf", "client_deck.pdf"))


def with_client_copy(pay: dict, out: Path, rep: dict) -> dict:
    """Package 54: the finished payload with the client copy this build wrote (exports.client_web/pptx/pdf, only files that are on disk) and
    report.pictures {approval, client_copy}: how many pictures the client copy leaves out, so the Deck page names the review files a working
    copy. With nothing held back (``same``) no client export is listed: the review files are the client's too."""
    rep = rep if isinstance(rep, dict) else {}
    cc = rep.get("client_copy") if isinstance(rep.get("client_copy"), dict) else None
    ex = dict(pay.get("exports") or {})
    for key, name in CLIENT_EXPORTS:
        f = out / CLIENT_DIR / CLIENT_SERVED[name]
        if cc and CLIENT_SERVED[name] in (cc.get("files") or []) and f.is_file():
            ex[key] = {"file": name, "bytes": f.stat().st_size}
        else:
            ex.pop(key, None)
    pics = {}
    ap = (rep.get("pictures") or {}).get("approval") if isinstance(rep.get("pictures"), dict) else None
    if isinstance(ap, dict):
        pics["approval"] = ap
    if cc:
        pics["client_copy"] = {k: cc[k] for k in ("same", "held", "withheld") if k in cc}
    report = {**(pay.get("report") or {}), **({"pictures": pics} if pics else {})}
    return {**pay, "exports": ex, "report": report}


class Refused(Exception):
    """A request the server will not run: carries the HTTP status and an error type for the caller."""

    def __init__(self, status: int, kind: str, message: str, extra: dict | None = None):
        super().__init__(message)
        self.status, self.kind, self.message = status, kind, message
        self.extra = dict(extra or {})   # deck-types: what the caller needs to act (needs_stages: the stages to confirm)


#: What the person reads when the deck's spend reached its limit (never the setting's name: that is the team's word, not theirs).
COST_CAP = "This deck has reached its spending limit. Ask a person on your team who can approve more spend."
#: What the person reads when one step's call took the deck past its limit (the call was paid for, so its work is kept).
OVER_CAP = ("This deck went past its spending limit on its last step. What was written is kept; ask a person on your team who can "
            "approve more spend before building more.")
#: What a failed step says when its error has no words of its own, and what an unexpected server error replies (details are in the log).
UNEXPECTED = ("This step stopped on an unexpected error. Build the deck again: it picks up from the last finished step, and nothing "
              "already paid for is paid again.")
SERVER_ERROR = "The deck engine hit an unexpected error. Try again; if it happens again, tell the Napkin team."
#: What a stopped build says (POST /cancel/<doc>): what was written stays, and building again picks up from there.
STOPPED = "You stopped this build. What was written is kept: build the deck again to pick up from the last finished step."
#: What the run says between the stop and the segment's next safe point (the model call under way finishes first).
STOPPING = "Stopping: the step under way finishes first, then the build stops. What was written is kept."
#: A segment that has not ended cleanly yet (held at its gate or built the deck), beside its stage folder: the stage files that were
#: there before it (and before every segment since the last clean end) and an id the page sends back to ask for the rest written fresh.
#: UAT G2 2026-12-10: a stop during the storyline left a storyline nobody had seen, and Continue went past its sign-off on the approval
#: of an earlier storyline; Write the rest fresh then reused it all.
OPEN_SEGMENT = "open_segment.json"


class Cap:
    """The document's cost cap: the paid calls of its live runs add up here (and in its spend ledger, ``root``), and the next call is
    refused once they reach the cap. A call that takes the total past the cap is checked again after it returns, so an overshoot is
    recorded (``over``) and said, never silent."""

    def __init__(self, max_usd: float, already: float = 0.0, root: Path | None = None):
        self.max_usd, self.spent = float(max_usd), float(already)
        self.root = root        # the document's folder: each call's cost goes into its spend ledger (run_state.SPEND_LEDGER)
        self.lost = 0.0         # what calls that failed spent (package 03: a resume counts it)
        self.over = 0.0         # how far one call took the total past the cap (0: never)
        self.stopped = None     # a message once the segment ran past its deadline or the person stopped it: no further paid call
        self.stopped_kind = "deadline"

    def check(self) -> None:
        if self.stopped:
            raise Refused(409 if self.stopped_kind == "stopped" else 504, self.stopped_kind, self.stopped)
        if self.spent >= self.max_usd:
            raise Refused(402, "cost_cap", COST_CAP)

    def add(self, usd, what: str = "call") -> None:
        try:
            u = max(0.0, float(usd or 0))
        except (TypeError, ValueError):
            return
        self.spent += u
        if self.root is not None and u:
            self.spent = max(self.spent, rs.ledger_add(self.root, u, what, cap=self.max_usd, over=self.spent - self.max_usd))
        if self.spent > self.max_usd and u and self.spent - self.max_usd > self.over:   # checked again after the call: one big call cannot overshoot silently
            self.over = round(self.spent - self.max_usd, 4)
            runlog.event("cost_cap_over", stage=what, spent_usd=round(self.spent, 4), cap_usd=self.max_usd, over_usd=self.over)


#: How many documents build at once when NAPKIN_DECK_MAX_RUNS is not set (UAT 2026-11-26: one global run made one person's deck wait
#: twenty minutes for another's). A build spends most of its time waiting on model calls; the cloud's deck container has 2 GiB.
DEFAULT_MAX_RUNS = 3


class _ThreadStream(io.TextIOBase):
    """sys.stdout / sys.stderr while runs build side by side: a thread that set a buffer (``capture``) writes there, every other thread
    to the stream underneath. contextlib.redirect_stderr swaps the one process-wide stream, so two runs at once took each other's lines
    (and the refusal message is the last line a run printed) and put the wrong stream back."""

    def __init__(self, real, slot: str):
        self.real, self.slot = real, slot

    def _target(self):
        return getattr(_CAPTURE, self.slot, None) or self.real

    def write(self, text):
        return self._target().write(text)

    def flush(self):
        self._target().flush()

    def __getattr__(self, name):   # fileno, encoding, isatty, buffer ...: the real stream's
        return getattr(self.real, name)

    def runlog_passthrough(self):
        """The stream underneath: the run log (runlog) writes there, past a building run's buffer, so the service log gets its lines."""
        return self.real


_CAPTURE = threading.local()
_STREAM_LOCK = threading.Lock()


#: How many of the engine's last lines a failed run writes to the service log.
TAIL_LINES = 40


def log_engine_tail(name: str, text: str) -> None:
    """Write the last TAIL_LINES lines the engine said during a failed run to the service log (stderr), named by run. Package 35: with the
    secrets and the run's client text scrubbed (runlog.redact), as every line the service log keeps."""
    tail = [ln for ln in text.strip().splitlines() if ln.strip()][-TAIL_LINES:]
    if tail:
        sys.stderr.write(f"deck-server: run {name} failed; the engine said:\n" + runlog.redact("\n".join("  " + ln for ln in tail)) + "\n")


def refusal_reason(e: SystemExit, text: str) -> str:
    """Why the engine refused, in its words: a SystemExit's own message when it has one, else the last line it wrote that is not a WARNING,
    else the exit code."""
    if isinstance(e.code, str) and e.code.strip():
        return e.code.strip()
    lines = [ln.strip() for ln in text.strip().splitlines() if ln.strip() and not ln.lstrip().startswith("WARNING")]
    return lines[-1] if lines else f"the engine stopped (exit {e.code})"


@contextlib.contextmanager
def capture():
    """This thread's stdout and stderr go to their own buffers for the block; yields the stderr buffer. Other threads are untouched."""
    with _STREAM_LOCK:
        for slot in ("stdout", "stderr"):
            cur = getattr(sys, slot)
            if not isinstance(cur, _ThreadStream):
                setattr(sys, slot, _ThreadStream(cur, slot))
    err = io.StringIO()
    prev = (getattr(_CAPTURE, "stdout", None), getattr(_CAPTURE, "stderr", None))
    _CAPTURE.stdout, _CAPTURE.stderr = io.StringIO(), runlog.LineTap(err)   # the model layer's retry lines also go to the run log
    try:
        yield err
    finally:
        _CAPTURE.stdout, _CAPTURE.stderr = prev


#: The cost cap of the live run on this thread (guard_live): the one model-call wrapper consults it, so each run keeps its own sum.
_RUN_CAP = threading.local()
_GUARD_LOCK = threading.Lock()
_GUARD = {"users": 0, "orig": None, "wrapper": None}


class Settings:
    def __init__(self, env=None):
        e = os.environ if env is None else env
        self.port = int(e.get("NAPKIN_DECK_PORT") or 8793)
        self.data = Path(e.get("NAPKIN_DECK_DATA") or "deck-runs")
        self.replay = Path(e["NAPKIN_DECK_REPLAY"]) if e.get("NAPKIN_DECK_REPLAY") else None
        self.live = (e.get("NAPKIN_DECK_LIVE") or "").strip() == "1"
        self.max_usd = float(e.get("NAPKIN_DECK_MAX_USD") or 2.0)
        self.images = (e.get("NAPKIN_DECK_IMAGES") or "").strip() == "1"
        self.runway_key = bool((e.get("RUNWAYML_API_SECRET") or "").strip())   # deck-picture-rule: no key, no picture is made (the check still runs)
        try:
            self.max_runs = max(1, int(e.get("NAPKIN_DECK_MAX_RUNS") or DEFAULT_MAX_RUNS))
        except ValueError:
            self.max_runs = DEFAULT_MAX_RUNS
        try:
            self.segment_max_s = max(1.0, float(e.get("NAPKIN_DECK_SEGMENT_MAX_S") or SEGMENT_MAX_S))
        except ValueError:
            self.segment_max_s = SEGMENT_MAX_S


#: A Production file sent for a document: a .clan or the export zip, at most the importer's .clan cap (64 MB; the middleware's own body cap
#: of 64 MB, base64 included, is lower still). Kept in <data>/<doc>/production/<sha256>.<ext>, local, never fetched from anywhere.
PRODUCTION_EXT = (".clan", ".zip")
PRODUCTION_MAX = 64_000_000
BODY_MAX = PRODUCTION_MAX * 4 // 3 + 1_000_000
#: What one document may keep: its newest Production files, at most this many and this many bytes together (older ones are removed).
PRODUCTION_KEEP_FILES = 5
PRODUCTION_KEEP_BYTES = 200_000_000


def safe_name(doc) -> str:
    """A document id as a folder name: word characters, dots and dashes only, and not hidden."""
    d = str(doc or "")
    if not d or d.startswith(".") or not all(c.isalnum() or c in "-_." for c in d):
        raise Refused(400, "bad_doc", "doc must be an id of letters, digits, dots, dashes and underscores")
    return d


#: Keys that are rewritten on every save or rebuild of an upstream document without the content changing; they are left out of the upstream
#: hashes so an identical re-send reuses the stages. Ids, versions, pinned_at and retrieved_at are content (a fact's version or a Brand Clan's
#: version only moves when it changes), so they stay in.
_VOLATILE_KEYS = frozenset({"built_at", "updated_at", "saved_at", "modified_at", "last_saved", "last_modified", "synced_at"})
_UPSTREAM_KEYS = ("brief_upstream", "territories_upstream", "production_upstream", "brand_upstream", "members", "research_upstream")


def _stable(o):
    if isinstance(o, dict):
        return {k: _stable(v) for k, v in o.items() if k not in _VOLATILE_KEYS}
    if isinstance(o, list):
        return [_stable(v) for v in o]
    return o


#: The decision kinds the engine reads from the chain a Deck document carries (``members.decisions``): a ``verdict`` rejects a pin or a
#: finding (inputs.parse_research), a ``classify`` marks a part Confidential (inputs.marks_from_data). Only these go into the run key.
#: Every other decision (an edit, a gate approval, ...) leaves the stage outputs as they were: approving a gate appends one, and when it
#: changed the key each approval opened a fresh run folder and re-ran the storyline stages live (fix-deck-approval-loop).
_KEYED_DECISIONS = frozenset({"verdict", "classify"})


def _keyed_members(m):
    """``members`` with its decision chain cut to the decisions the engine reads (``_KEYED_DECISIONS``); facts, findings and sources whole."""
    if not isinstance(m, dict) or "decisions" not in m:
        return m
    chain = inputs_mod._unwrap(m["decisions"], "decisions")
    return {**m, "decisions": [d for d in chain if isinstance(d, dict) and d.get("kind") in _KEYED_DECISIONS]}


def upstream_hashes(req: dict | None) -> dict:
    """A short hash of each upstream document the request carries (brief, territories, production, brand, research), over its canonical JSON
    (sorted keys, volatile timestamps dropped); only the ones present. The research's decision chain counts only the decisions the engine
    reads (``_KEYED_DECISIONS``)."""
    out = {}
    for k in _UPSTREAM_KEYS:
        v = (req or {}).get(k)
        if k == "members":
            v = _keyed_members(v)
        if v:
            blob = json.dumps(_stable(v), sort_keys=True, ensure_ascii=False, separators=(",", ":"), default=str)
            out[k] = hashlib.sha256(blob.encode()).hexdigest()[:16]
    return out


def inputs_key(inp: dict, req: dict | None = None) -> str:
    """What a run's cache is keyed by: the inputs that decide its stage outputs. Change one and the run starts again.
    ``req`` is the validated request: the upstream documents it carries are hashed in, so editing the Brief, the research, the Production
    project or the Brand Clan starts a fresh run. A request carrying none keeps the key it always had."""
    p = inp.get("prompt") or {}
    key = {"p": [p.get("text", ""), p.get("client", ""), p.get("project", ""), p.get("agency", "")],
           "k": inp.get("kind", "agency"), "f": inp.get("format", "pitch")}
    up = upstream_hashes(req)
    if up:
        key["u"] = up
    # deck-simple-plan: the parts asked to be written fresh are NOT part of the key (PR 434 review): a new key opened a new run folder and paid
    # again for every stage already done. The run folder stays; run_deck drops only the plan and what is built on it when the choice changes
    # (run_deck._fresh_changed), so the intake, the requirements and the territories are kept.
    docs = (req or {}).get("documents")
    if docs:   # package 58: attaching (or changing) a document starts a fresh run; a request with none keeps the key it always had
        key["d"] = hashlib.sha256(json.dumps(docs, sort_keys=True, ensure_ascii=False).encode()).hexdigest()[:16]
    # deck-types: the picked type is NOT part of the key. Types of one assembler share their recorded stages, so a type change re-arranges
    # from them for free; one that needs a stage they lack is caught by Server.run (409 needs_stages) before anything runs.
    blob = json.dumps(key, sort_keys=True)
    return hashlib.sha256(blob.encode()).hexdigest()[:16]


def picked_type(inp: dict) -> str | None:
    """deck-types: the person's explicit pick on the type picker, ``inputs.deck_type.id`` (null or absent: 'Not sure', no pick)."""
    v = inp.get("deck_type")
    pid = v.get("id") if isinstance(v, dict) else None
    return pid if isinstance(pid, str) and pid else None


def inferred_type(inp: dict, prompt: dict, docs: list) -> str | None:
    """'Not sure' (no pick, kind agency or unset): the type the request's own words point at with high confidence (intake.infer_type on the
    prompt and the attached documents' text), or None for the default. The server plans its gates for it and passes it as --inferred-type, so
    a tissue-session prompt is a creative work session, not the agency pitch a bare --kind agency forced (UAT 2026-12-10). Only with the
    recipes on (intake._inferred); a type off on this engine is never inferred (profiles.offered)."""
    from . import intake   # noqa: PLC0415
    if picked_type(inp) or (inp.get("kind") or "agency") != "agency" or not profiles.recipes_on():
        return None
    texts = [d.get("text") for d in docs if isinstance(d, dict) and isinstance(d.get("text"), str)]
    inf = intake.infer_type(str(prompt.get("text") or ""), texts)
    if inf["confidence"] != intake.INFER_DECIDES or not inf["evidence"] or inf["type"] == spec.DEFAULT_TYPE or inf["type"] not in profiles.offered():
        return None
    return inf["type"]


def with_layouts(review: dict, body: dict) -> dict:
    """G3 57: the person's layout picks (``look.layouts``, slide id to layout id, with ``look.layout_keys``, slide id to the slide's identity
    across builds) as ``review.layouts`` ``{slide id: {id, slide_key?}}``: the build draws each slide in the layout picked for it (layouts.plan's
    swaps), and a pick is a change of the person's like an edit (its own out folder, so a pick is never a build that changes nothing).
    A pick that names no layout (the deck's own pick again) or no slide is left out. ``review`` is not changed."""
    lk = body.get("look") if isinstance(body.get("look"), dict) else {}
    picks, keys = lk.get("layouts"), lk.get("layout_keys") if isinstance(lk.get("layout_keys"), dict) else {}
    got = {sid: {"id": lid, **({"slide_key": keys[sid]} if isinstance(keys.get(sid), str) and re.fullmatch(r"[A-Za-z0-9_.:-]{1,80}", keys[sid]) else {})}
           for sid, lid in (picks.items() if isinstance(picks, dict) else ())
           if isinstance(sid, str) and re.fullmatch(r"s\d{2,3}", sid) and isinstance(lid, str) and re.fullmatch(r"[a-z][a-z0-9_]{2,31}", lid)}
    return {**review, "layouts": got} if got else review


def picked_size(body: dict) -> str | None:
    """deck-slide-size: the document's ``look.size.canvas`` (the body's ``look``, or ``inputs.look``), forwarded as --size; None when absent.
    A value that is not a slide size is refused (400), never silently drawn at 16:9."""
    inp = body.get("inputs") if isinstance(body.get("inputs"), dict) else {}
    lk = body.get("look") if isinstance(body.get("look"), dict) else (inp.get("look") if isinstance(inp.get("look"), dict) else {})
    v = lk.get("size")
    if v is None:
        return None
    c = v.get("canvas") if isinstance(v, dict) else v
    if c not in spec.SLIDE_SIZES:
        raise Refused(400, "bad_request", f"look.size.canvas must be one of {', '.join(spec.SLIDE_SIZES)}")
    return c


def make_pictures(body: dict) -> bool:
    """deck-picture-controls: the document's 'Make pictures when the deck is short' switch, ``look.make_pictures`` (a boolean, or {on}); on when
    absent (owner, 2026-12-01). On: the last segment runs the picture step in ``auto`` (the gap fill within the cap, no card); off: ``plan``."""
    lk = body.get("look") if isinstance(body.get("look"), dict) else {}
    v = lk.get("make_pictures")
    v = v.get("on") if isinstance(v, dict) else v
    if v is None:
        return True
    if not isinstance(v, bool):
        raise Refused(400, "bad_request", "look.make_pictures must be true or false")
    return v


def picture_cap_raise(body: dict) -> dict | None:
    """deck-picture-rule (owner decisions 11 and 14): a person's one raise of this deck's picture cap, ``picture_cap_raise: {by: human:<id>, at,
    usd}`` (usd at most 1.00). The engine records it once beside the deck's ledger and refuses another, or one past $3.00, in the report."""
    from . import picture_controls as pc   # noqa: PLC0415
    raw = body.get("picture_cap_raise")
    if raw is None:
        return None
    try:
        return pc.read_raise(raw)
    except pc.ControlError as e:
        raise Refused(400, "bad_request", str(e)) from None


def slide_asks(body: dict) -> list:
    """Package 40 (owner decisions 7 and 15): the person's 'Make this slide' asks from the Deck page, ``add_slides: [{id, by: human:<id>, at}]``
    (the document's run.add_slides). Each is built in from the reserve; the engine refuses, in meta.present.refused, one past the 15-slide
    ceiling or one the reserve no longer holds, and builds the deck without it. A malformed list is a 400 before any run."""
    raw = body.get("add_slides")
    if raw is None or raw == []:
        return []
    try:
        return run_deck.assemble.check_present_ask(asked=raw).get("asked") or []
    except run_deck.assemble.ReserveError as e:
        raise Refused(400, "bad_request", str(e)) from None


def lineup_asks(body: dict) -> dict:
    """deck-lineup-ui: the person's line-up from the storyline sign-off (``lineup`` {type, lineup, by, at}), their Move out asks
    (``move_out`` [{id, by, at}]) and their Add a slide asks (``write_slides`` [{type, by, at}]), checked for shape: a malformed one is a 400
    before any run. Whether a line-up or a slide type fits the deck type is the engine's to say (deck.lineup): a line-up made for another
    type is left out, with why, never a failed build."""
    out: dict = {}
    raw = body.get("lineup")
    if raw is not None:
        if not (isinstance(raw, dict) and isinstance(raw.get("lineup"), list) and raw["lineup"] and all(isinstance(t, str) and re.fullmatch(r"[a-z_]{1,40}", t) for t in raw["lineup"])
                and len(raw["lineup"]) <= spec.PRESENT_CEILING and re.fullmatch(r"human:\S{1,120}", str(raw.get("by") or "")) and str(raw.get("at") or "").strip()):
            raise Refused(400, "bad_request", "lineup must be {type, lineup: [slide types], by: human:<id>, at}")
        out["lineup"] = {k: raw[k] for k in ("type", "lineup", "by", "at") if k in raw}
    mv = body.get("move_out")
    if mv not in (None, []):
        try:
            out["move_out"] = run_deck.assemble.check_present_ask(moved=mv).get("moved") or []
        except run_deck.assemble.ReserveError as e:
            raise Refused(400, "bad_request", str(e)) from None
    ws = body.get("write_slides")
    if ws not in (None, []):
        from . import lineup   # noqa: PLC0415
        if not (isinstance(ws, list) and len(ws) <= lineup.WRITES_MAX and all(isinstance(q, dict) and isinstance(q.get("type"), str) and re.fullmatch(r"[a-z_]{1,40}", q["type"])
                and re.fullmatch(r"human:\S{1,120}", str(q.get("by") or "")) and str(q.get("at") or "").strip() for q in ws)):
            raise Refused(400, "bad_request", f"write_slides must list at most {lineup.WRITES_MAX} asks {{type, by: human:<id>, at}}")
        out["write_slides"] = [{k: q[k] for k in ("type", "by", "at")} for q in ws]
    return out


def confirmed_stages(body: dict, inp: dict) -> set:
    """deck-types: the model stages the person said yes to on the Change sheet (``inputs.deck_type.confirmed_stages``, or the request's own
    ``confirm_stages``): a type change that needs them runs them; one that needs any other is refused (409 needs_stages)."""
    v = inp.get("deck_type") if isinstance(inp.get("deck_type"), dict) else {}
    got = list(v.get("confirmed_stages") or []) + list(body.get("confirm_stages") or [])
    return {s for s in got if isinstance(s, str)}


def type_offers() -> dict:
    """deck-types: what the picker may offer on this engine: ``{recipes, offered}`` (the types the recipes flag allows; profiles.offered)."""
    return {"recipes": profiles.recipes_on(), "offered": profiles.offered()}


def out_key(inp: dict, review: dict | None = None) -> str:
    """What the out folder is keyed by beyond the stages: the text mode, the pinned slides and the person's changes on built slides, from
    the request's ``review``: ``edits`` (package 64; a line written again joins it, package 65), ``appendix`` (package 67's moves) and
    ``vouched`` (package 65's I vouch for it). They change what the runner does after the stages, not a stage, so a change gives a new
    out folder and the paid stages stay cached. Empty when none is set (the folder is plain ``out``)."""
    rv = inp.get("review") if isinstance(inp.get("review"), dict) else {}
    pins = sorted(str(k) for k in (rv.get("pinned") or ()))   # a dict of slide ids, or a list of them
    tm = inp.get("text_mode") if inp.get("text_mode") in ("condense", "preserve") else ""
    def h(k, kind):
        v = (review or {}).get(k) if isinstance(review, dict) else None
        # surrogatepass: a lone surrogate the page sent (slide_edit refuses the entry) never stops the key, nor the build
        return hashlib.sha256(json.dumps(v, sort_keys=True, ensure_ascii=False).encode("utf-8", "surrogatepass")).hexdigest()[:12] if isinstance(v, kind) and v else ""
    eh, ah, vh, lh = h("edits", list), h("appendix", list), h("vouched", dict), h("layouts", dict)
    if not tm and not pins and not eh and not ah and not vh and not lh:
        return ""
    key = {"t": tm, "pins": pins, **({"edits": eh} if eh else {}), **({"appendix": ah} if ah else {}), **({"vouched": vh} if vh else {}),
           **({"layouts": lh} if lh else {})}   # without them the key is as before, so earlier out folders stay theirs
    return hashlib.sha256(json.dumps(key, sort_keys=True).encode()).hexdigest()[:8]


def built_review(review: dict | None, meta: dict | None = None) -> dict:
    """What of the person's changes on built slides a finished build took in: the ids of ``review.edits`` (with the lines written again the
    build joined to them), ``review.rewrites`` and ``review.appendix`` it was given. Stamped on the payload's ``deck.meta.built_review``, so
    the Deck page counts the changes newer than the files in Downloads ('N changes of yours are not in the downloads yet') by id, never by
    comparing words.

    ``meta`` is the built deck's meta: when it carries ``slide_edits`` (what slide_edit applied and skipped), an edit counts as built only
    when it was applied, left to slide_level (``theirs``) or skipped quietly (an undo of nothing, a line a later Make this slide again
    replaced). An edit the build skipped (stale, an unknown part) is not built: it is listed under ``skipped`` ``[{id, why}]`` instead, so
    the page shows it as not applied rather than as on the slide. A deck built before slide_edits (no record) counts every edit, as before."""
    rv = review if isinstance(review, dict) else {}
    def ids(k):
        return [e["id"] for e in rv.get(k) or [] if isinstance(e, dict) and isinstance(e.get("id"), str) and e["id"]] if isinstance(rv.get(k), list) else []
    out = {"edits": ids("edits"), "rewrites": ids("rewrites"), "appendix": ids("appendix")}
    rec = (meta or {}).get("slide_edits") if isinstance(meta, dict) else None
    if isinstance(rec, dict):
        sk = [x for x in rec.get("skipped") or [] if isinstance(x, dict)]
        loud = {str(x.get("id")): str(x.get("why") or "") for x in sk if not x.get("quiet")}
        out["edits"] = [i for i in out["edits"] if i not in loud]
        if loud:
            out["skipped"] = [{"id": i, "why": w} for i, w in loud.items() if i in set(ids("edits"))]
    return out


def validate_request(body: dict, settings: Settings) -> dict:
    """The request, checked: raises Refused (400, 403, 409) for what the server will not run."""
    if not isinstance(body, dict):
        raise Refused(400, "bad_request", "the body must be a JSON object")
    doc = safe_name(body.get("doc"))
    inp = body.get("inputs") or {}
    prompt = inp.get("prompt") or {}
    kind = inp.get("kind") or "agency"
    if kind not in KINDS:
        raise Refused(400, "unsupported_kind", f"deck kind {kind!r} is not run by this server yet (it runs {', '.join(KINDS)})")
    if inp.get("format", "pitch") not in ("pitch", "full"):
        raise Refused(400, "bad_request", "format must be pitch or full")
    if picked_type(inp):
        if picked_type(inp) not in profiles.ids():
            raise Refused(400, "bad_request", f"inputs.deck_type.id must be one of {', '.join(profiles.ids())}")
        if picked_type(inp) not in profiles.offered():   # a type that joined with the recipes is refused while they are off
            raise Refused(400, "type_off", f"the deck type {picked_type(inp)} needs the deck recipes (DECK_RECIPES and DECK_LOOK_V3), which are off on this engine")
        kind = profiles.load(picked_type(inp))["kind"]   # the pick names the assembler, so the gate plan (and the --production guard) follow it
    docs, doc_only = documents(body), None
    if not str(prompt.get("text") or "").strip():
        if not docs:
            raise Refused(400, "no_inputs", "give the deck something to build from: the prompt text is empty and no readable document is attached")
        prompt, doc_only = doc_only_prompt(prompt, docs), doc_only_name(docs)   # package 60: a polished deck of the attached document
    guessed = inferred_type(inp, prompt, docs)
    if guessed:   # 'Not sure': the type the request's words point at decides the assembler and the gate plan, as a pick would
        kind = profiles.load(guessed)["kind"]
    mode = body.get("mode") or ("live" if settings.live and not settings.replay else "replay")
    if mode not in ("replay", "live"):
        raise Refused(400, "bad_request", "mode must be replay or live")
    if mode == "live" and not settings.live:
        raise Refused(403, "live_off", "live runs spend money and are off: set NAPKIN_DECK_LIVE=1 to allow them")
    if mode == "replay" and not (settings.replay and settings.replay.is_dir()):
        raise Refused(409, "no_recording", "there is no recording to replay and live is not asked for: set NAPKIN_DECK_REPLAY to a folder of recorded stages")
    approvals = body.get("approvals") or {}
    marks = body.get("marks")
    if marks is not None and not (isinstance(marks, list) and all(isinstance(m, dict) and isinstance(m.get("text"), str) for m in marks)):
        raise Refused(400, "bad_request", "marks must be a list of {path, text, kind}: the parts a person marked Confidential (an empty list when none)")
    pics = approvals.get("images")
    if pics is not None and not (isinstance(pics, dict) and pics.get("decision", "approve") == "approve" and str(pics.get("by") or "").startswith("human:") and pics.get("card")):
        raise Refused(400, "bad_request", "approvals.images must be {decision: approve, by: human:<id>, at, card, usd}: a yes to one picture card, by a person")
    for gate, a in {k: v for k, v in approvals.items() if k != "images"}.items():
        d = (a or {}).get("decision", "approve")
        if d != "approve":
            raise Refused(400, "not_supported", f"a '{d}' decision at the {gate} gate is recorded but the engine cannot act on it yet: only approve goes on")
    se_edit = body.get("storyline_edit")
    if se_edit is not None:   # deck-beat-editor: the person's storyline, applied on the storyline's approval (apply_storyline)
        try:
            se_edit = storyline_edit.check(se_edit)
        except storyline_edit.EditRefused as e:
            raise Refused(400, "bad_request", f"storyline_edit: {e}") from None
    edits = {}
    for key, check in (("territories_edit", gate_edit.check_territories), ("idea_edit", gate_edit.check_idea)):   # deck-gate-edits
        if body.get(key) is not None:
            try:
                edits[key] = check(body[key])
            except gate_edit.EditRefused as e:
                raise Refused(400, "bad_request", f"{key}: {e}") from None
    requests = body.get("requests") or []
    if not isinstance(requests, list):
        raise Refused(400, "bad_request", "requests must be a list of gate requests {id, gate, kind: retry|own, by, at, note?, own?}")
    for r in requests:
        try:
            gate_edit.check_request(r)
        except gate_edit.EditRefused as e:
            raise Refused(400, "bad_request", str(e)) from None
    try:   # the ten-slide target: inputs.max_slides (at least 3; above 15 held to 15) and inputs.add_slides (reserve ids), as --max-slides and --add-slide
        run_deck.assemble.check_present_ask(inp.get("max_slides"), inp.get("add_slides"))
    except run_deck.assemble.ReserveError as e:
        raise Refused(400, "bad_request", f"inputs.{e}") from None
    stop_all = body.get("stop_at_every_step", False)
    if not isinstance(stop_all, bool):   # the straight-through run: true holds gates 2 and 3 for the person, as before the switch
        raise Refused(400, "bad_request", "stop_at_every_step must be true or false")
    try:   # deck-simple-plan: the parts the person asked to be written fresh rather than reused from the sources
        fresh = sourced.check_fresh(inp.get("fresh_parts"))
    except ValueError as e:
        raise Refused(400, "bad_request", f"inputs.{e}") from None
    answers = intake_answers(body)
    excluded = excluded_upstream(inp)
    rest = body.get("rest_fresh")
    if rest is not None and not (isinstance(rest, str) and re.fullmatch(r"[0-9a-f]{8,32}", rest)):
        raise Refused(400, "bad_request", "rest_fresh must be the id of the stopped build to write the rest of fresh (run.error.segment)")
    size = picked_size(body)
    prof = profiles.load(picked_type(inp) or guessed) if (picked_type(inp) or guessed) else profiles.default_for_kind(kind)
    return {**lineup_asks(body), "size": size, "make_pictures": make_pictures(body), "picture_cap_raise": picture_cap_raise(body), "add_slides": slide_asks(body), "doc": doc, "inputs": inp, "prompt": prompt, "kind": kind, "format": inp.get("format", "pitch"), "mode": mode,
            "type": prof["id"], "picked": bool(picked_type(inp)), "inferred": guessed, "type_stages": list(prof["stages"]), "confirmed": confirmed_stages(body, inp),
            "approvals": approvals, "render": body.get("render", True) is not False, "marks": marks,
            "review": with_layouts(body.get("review") if isinstance(body.get("review"), dict) else {}, body), "approver": str(body.get("approver") or ""),
            "production_upstream": _kept(production_upstream(body), excluded), "production_assets": production_assets(body),
            "members": None if "research" in excluded else members_of(body),
            "research_upstream": None if "research" in excluded else _kept(research_upstream(body), excluded),
            "territories_upstream": _kept(territories_upstream(body), excluded), "brief_upstream": _kept(brief_upstream(body), excluded),
            "brand_upstream": _kept(brand_upstream(body), excluded), "fresh": fresh, "excluded": sorted(excluded), "storyline_edit": se_edit,
            "territories_edit": edits.get("territories_edit"), "idea_edit": edits.get("idea_edit"), "requests": requests,
            "stop_at_every_step": stop_all, "documents": docs, "doc_only": doc_only, "rest_fresh": rest, "intake_answers": answers}


def intake_answers(body: dict) -> dict:
    """G1/G2 UAT (2026-12-11): the person's answers to the intake questions and supply cards (the document's ``intake.answers``), as
    ``{qid: {text | option_id, at, skipped?}}``; they reach run_deck as ``--answers`` so the next build reads them. ``{}`` when none.
    Refused (400) unless each id is a question id and each answer an object of short strings."""
    v = body.get("intake_answers")
    if v in (None, {}):
        return {}
    if not isinstance(v, dict) or len(v) > 40:
        raise Refused(400, "bad_request", "intake_answers must be an object {question id: {text | option_id, at, skipped?}} of at most 40 answers")
    out = {}
    for qid, a in v.items():
        if not (isinstance(qid, str) and re.fullmatch(r"[\w.-]{1,80}", qid)) or not isinstance(a, dict):
            raise Refused(400, "bad_request", "intake_answers: each answer is keyed by a question id and is an object")
        row = {}
        for k in ("text", "option_id", "at"):
            x = a.get(k)
            if x is None:
                continue
            if not isinstance(x, str) or len(x) > 8000:
                raise Refused(400, "bad_request", f"intake_answers.{qid}.{k} must be a string of at most 8000 characters")
            row[k] = x
        if a.get("skipped") is True:
            row["skipped"] = True
        out[qid] = row
    return out


#: Where a brief's client field stops naming the client and starts describing the launch: "Copperell Home Ltd is launching Copperell
#: Refill: a ribbed amber glass…" (acceptance A32: the whole sentence ran past 80 characters, so the deck said '[Client]').
_CLIENT_STOP = re.compile(r"\s+(?:is|are|was|were|has|have|will|wants|want|needs|need|launch(?:es|ing)?|makes|sells|plans|\()\b|\s*[:–—(]|\s+-\s+", re.I)


def excluded_upstream(inp: dict) -> set:
    """deck-simple-plan: ``inputs.exclude_upstream``, the attached sources the person left out of this deck: document ids (a brief, a
    Territories/Ideation board, a Production project, a Brand Clan) and ``research`` for the carried research. A left-out source is not
    sent to the engine, so the run key (its upstream hashes) changes with it. Refused (400) unless it is a list of non-empty strings."""
    v = inp.get("exclude_upstream")
    if v in (None, []):
        return set()
    if not isinstance(v, list) or not all(isinstance(x, str) and x.strip() for x in v):
        raise Refused(400, "bad_request", "inputs.exclude_upstream must be a list of document ids (or 'research')")
    return {x.strip() for x in v}


def routes_note(req: dict) -> dict:
    """deck-carry (owner, 2026-12-10): ``{routes_not_used: <why>}`` when the deck carries Ideation routes its type never uses (an investor deck,
    or a type that writes no territories and shows no approach slide), so Start and the report say so rather than drop them in silence."""
    if not req.get("territories_upstream"):
        return {}
    try:
        prof = profiles.load(req.get("type")) if req.get("type") else profiles.default_for_kind(req.get("kind") or "agency")
    except Exception:   # noqa: BLE001  (an unknown type was refused when the request was read)
        return {}
    used = prof.get("kind") != "investor" and ("c" in (prof.get("stages") or []) or "approach" in (prof.get("spine") or []))
    return {} if used else {"routes_not_used": run_deck.ROUTES_NOT_USED}


def _kept(up: dict | None, excluded: set) -> dict | None:
    return None if up and str(up.get("id")) in excluded else up


def client_name(text) -> str:
    """The client's name from a brief's client field: its first clause, before any 'is launching…' or ':' that describes the work; '' when that
    is not a name (empty, or longer than 80 characters)."""
    t = re.sub(r"^\s*to confirm:\s*", "", str(text or ""), flags=re.I)
    t = re.split(r"[,;\n]", t)[0]
    t = _CLIENT_STOP.split(t, maxsplit=1)[0].strip(" .")
    return t if t and len(t) <= 80 else ""


def brief_upstream(body: dict) -> dict | None:
    """``{id, data}``: the brief the deck was spun off from, carried whole (the middleware reads it from the deck's ``data.upstream``); None when
    it has none. UAT round 4 L2: without it a brief-only deck built from an empty brief."""
    bu = body.get("brief_upstream")
    if bu is None:
        return None
    if not (isinstance(bu, dict) and isinstance(bu.get("id"), str) and bu["id"].strip() and isinstance(bu.get("data"), dict)
            and bu["data"].get("app") != "production-tool"):
        raise Refused(400, "bad_request", "brief_upstream must be {id, data}: the brief's document id and its data")
    return {"id": bu["id"].strip(), "data": bu["data"]}


def brand_upstream(body: dict) -> dict | None:
    """``{id, version?, data, logos}``: the Brand Clan the deck wears and its logo files (base64, keyed ``human/assets/brand/<id>/<file>``), as
    the middleware sends it (acceptance A60); None when the deck wears none."""
    bc = body.get("brand_upstream")
    if bc is None:
        return None
    if not (isinstance(bc, dict) and isinstance(bc.get("id"), str) and bc["id"] and isinstance(bc.get("data"), dict)
            and isinstance(bc.get("logos", {}), dict)):
        raise Refused(400, "bad_request", "brand_upstream must be {id, data, logos}: the Brand Clan's document id, its data and its logo files")
    return bc


#: Package 58: the most characters of one attached document's text a request carries, and how many documents (the page keeps no more).
DOC_TEXT_MAX = inputs_mod.DOC_TEXT_MAX   # 120_000: the same number the deck's reading cuts each document at (review A)
DOC_MAX = 20
#: Package 61: the most base64 characters of one attached file's bytes (the host sends at most 10 MB a file).
DOC_DATA_MAX = (10 * 1024 * 1024 + 2) // 3 * 4
#: Suffixes run_deck reads as something other than plain text (a PDF page by page, Word, pictures): a document whose words arrive as text
#: under one of these names is written with ``.txt`` added, so the reader takes it as the text it is.
#: The most UTF-8 bytes of an attached document's file name on disk (suffix included; the file system's own limit is 255).
NAME_BYTES_MAX = 200
_NOT_TEXT = frozenset({".pdf", ".docx", ".doc", ".pptx", ".ppt", ".xlsx", ".xls", ".key", ".pages", ".numbers", ".eml",
                       ".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"})


def documents(body: dict) -> list:
    """The attached documents the middleware sends, in the person's order, each one of: ``{name, text}`` a file's words (the page kept a
    plain-text file's text, package 58; or the host's extracted words of a file over its size cap, with ``why``), ``{name, data}`` the file's
    own bytes in base64 (package 61: the host sends a PDF, Word, PowerPoint, Excel, email or picture with build_deck), or ``{name, skipped}``
    a file the host did not send and why. Each read one is a source (``--doc``), so a figure from it traces to it and the deck's
    ``built_from`` names it; each unread one is listed in run.documents with its reason. A malformed list is a 400 before any run."""
    import base64
    import binascii
    raw = body.get("documents")
    if raw is None or raw == []:
        return []
    bad = Refused(400, "bad_request", f"documents must be a list of at most {DOC_MAX} {{name, text}}, {{name, data}} or {{name, skipped}}: "
                                      f"each attached file's name and its words (at most {DOC_TEXT_MAX} characters), its bytes in base64 "
                                      f"(at most 10 MB) or why it was not sent, each name once")
    if not isinstance(raw, list) or len(raw) > DOC_MAX:
        raise bad
    out, names = [], set()
    for x in raw:
        if not (isinstance(x, dict) and isinstance(x.get("name"), str) and x["name"].strip() and x["name"] not in names):
            raise bad
        kinds = [k for k in ("text", "data", "skipped") if k in x]
        if len(kinds) != 1 or not isinstance(x[kinds[0]], str) or not x[kinds[0]].strip():
            raise bad
        k = kinds[0]
        if k == "text" and len(x["text"]) > DOC_TEXT_MAX:
            raise bad
        if k == "data":
            if len(x["data"]) > DOC_DATA_MAX:
                raise bad
            try:
                base64.b64decode(x["data"], validate=True)
            except (binascii.Error, ValueError) as e:
                raise bad from e
        names.add(x["name"])
        e = {"name": x["name"], k: x[k] if k != "skipped" else x[k][:300]}
        if k == "text" and isinstance(x.get("why"), str) and x["why"].strip():   # the host's extracted words of an oversized file
            e["why"] = x["why"][:300]
        out.append(e)
    return out


def doc_file_name(name: str, own: bool = False) -> str:
    """The file name an attached document is written under for run_deck: its own name with any folder part and odd characters taken out
    (``built_from`` shows it as it is). For words (``own`` false), ``.txt`` is added when the name says PDF, Word or a picture (the words are
    text) or has no suffix; the file's own bytes (``own``) keep its name and suffix, so it is read as what it is."""
    base = re.split(r"[\\/]", str(name))[-1].strip()
    base = re.sub(r"[^\w .()+&,'-]", "_", base).strip(" .") or "document"
    suffix = Path(base).suffix
    if not re.fullmatch(r"\.\w{1,10}", suffix):   # 'Plan v1.2 final' has no suffix: the whole name is the stem
        suffix = ""
    stem = base[: len(base) - len(suffix)] if suffix else base
    if not own and (suffix.lower() in _NOT_TEXT or not suffix):
        suffix += ".txt"
    # A long name is shortened in its stem, never its suffix (a PDF cut to 'report.p' was read as text), and by UTF-8 bytes: a file
    # system's limit is 255 bytes, and a non-ASCII name has more bytes than characters.
    room = NAME_BYTES_MAX - len(suffix.encode())
    stem = stem.encode()[:room].decode("utf-8", errors="ignore").rstrip(" .") or "document"
    return stem + suffix


def doc_args(root: Path, docs: list, report: list | None = None, names: dict | None = None) -> list:
    """``--doc KEY=PATH`` for each attached document the deck can read, written under ``root/documents/<n>/`` (one folder each, so two
    names that clean to the same never overwrite each other). The key is short and stable: the citation reads ``doc:<key>#p1``.
    Package 61: a file's own bytes are written as they came and opened first (inputs.check_doc, no model call); one the deck cannot read
    (password-protected, damaged, an old format) gets no --doc. ``report`` gets one ``{name, read, why?, note?}`` per document, in order,
    the host's skipped ones included: what the Documents list shows, never a silent drop and never a read that did not happen. ``names``
    gets ``{key: the person's file name}``, so what the reading says of a key (cut, left out) is said with the name they know."""
    import base64
    argv, keys = [], set()
    report = report if report is not None else []
    shutil.rmtree(root / "documents", ignore_errors=True)   # a file the person took off the deck is not read again
    for i, x in enumerate(docs, 1):
        if "skipped" in x:
            report.append({"name": x["name"], "read": False, "why": x["skipped"]})
            continue
        own = "data" in x
        fname = doc_file_name(x["name"], own)
        f = root / "documents" / str(i) / fname
        f.parent.mkdir(parents=True, exist_ok=True)
        if own:
            f.write_bytes(base64.b64decode(x["data"]))
            why = inputs_mod.check_doc(f)
            if why:
                shutil.rmtree(f.parent, ignore_errors=True)
                report.append({"name": x["name"], "read": False, "why": why})
                continue
        else:
            f.write_text(x["text"], encoding="utf-8")
        stem = re.sub(r"[^a-z0-9]+", "_", Path(doc_file_name(x["name"])).stem.lower()).strip("_")[:20] or "doc"
        key, n = stem, 2
        while key in keys:
            key, n = f"{stem}_{n}", n + 1
        keys.add(key)
        if names is not None:
            names[key] = x["name"]
        argv += ["--doc", f"{key}={f}"]
        report.append({"name": x["name"], "read": True, **({"note": x["why"]} if x.get("why") else {})})
    return argv


# ── package 60 (owner decision): no prompt, a readable document: a polished deck of the document, not a refusal ──────────────────
#: A labelled line in a document that names the client or the project ("Client: Zestcrate", "Project - Citrus at work"); a '-' needs spaces
#: round it, so "Brand-new stores" is not read as a label.
_DOC_LABEL = re.compile(r"^\s*(client|brand|project|campaign)\s*(?::|–|—|\s-\s)\s*(.+?)\s*$", re.I)


def doc_names(docs: list) -> dict:
    """``{client, project}`` read from the attached documents' labelled lines (the first 40 lines of each), without a model; '' for a name
    no document labels. Nothing is guessed: an unlabelled document leaves both empty, and the deck asks as it always has."""
    out = {"client": "", "project": ""}
    for x in docs:
        for line in [ln for ln in str(x.get("text") or "").splitlines() if ln.strip()][:40]:
            m = _DOC_LABEL.match(line)
            k = ("client" if m.group(1).lower() in ("client", "brand") else "project") if m else None
            if not k or out[k]:
                continue
            v = client_name(m.group(2)) if k == "client" else re.sub(r"^\s*to confirm:\s*", "", m.group(2), flags=re.I).strip(" .")
            out[k] = v if len(v) <= 80 else ""
    return out


def doc_only_name(docs: list) -> str:
    """The attached documents as the page names them: 'a.txt', 'a.txt and b.md', 'a.txt and 2 more documents'."""
    names = [x["name"] for x in docs]
    if len(names) <= 2:
        return " and ".join(names)
    return f"{names[0]} and {len(names) - 1} more documents"


def doc_only_line(name: str) -> str:
    """The line the Deck page shows on a run built from a document alone."""
    return f"No prompt given: building a polished deck from {name}."


def doc_only_prompt(prompt: dict, docs: list) -> dict:
    """The prompt a document-only build runs on: a default line that asks for a clean, client-ready pitch deck of what the document says
    (the source rules are unchanged, so every line still traces to the document and no figure is added), with the client and project the
    person gave, else the ones the document labels."""
    one = len(docs) == 1
    text = (f"Turn the attached {'document' if one else 'documents'} ({doc_only_name(docs)}) into a polished pitch deck: a clean, client-ready "
            f"summary of what {'it says' if one else 'they say'}. Every line and figure comes from the {'document' if one else 'documents'}; "
            f"add nothing {'it does' if one else 'they do'} not say.")
    read = doc_names(docs)
    return {**prompt, "text": text, **{k: str(prompt.get(k) or "").strip() or read[k] for k in ("client", "project")}}


def members_of(body: dict) -> dict | None:
    """``{facts, findings, sources, decisions}``: the research the Deck document carries (the middleware sends its merged members); None when
    it sends none. Lists (or a list wrapped in its own key) only: anything else is refused."""
    m = body.get("members")
    if m is None:
        return None
    if not (isinstance(m, dict) and all(isinstance(v, (list, dict)) for v in m.values()) and set(m) <= {"facts", "findings", "sources", "decisions"}):
        raise Refused(400, "bad_request", "members must be {facts, findings, sources, decisions}: the research the deck carries, each a list")
    return m


def production_assets(body: dict) -> dict | None:
    """``{base, pass}``: the relay's address and the assets pass napkin-web signed for the person (docs/contracts/production-tool-identity.md),
    handed in by the middleware for a deck carrying a Production project. A bearer token: held in memory for the segment, used by the picture
    step's transport (prod_picker.use_relay) and never written, logged or echoed (a bad one is refused without showing it)."""
    pa = body.get("production_assets")
    if pa is None:
        return None
    if not (isinstance(pa, dict) and isinstance(pa.get("base"), str) and (pa["base"].startswith("https://") or prod_picker.loopback_allowed())
            and isinstance(pa.get("pass"), str)
            and pa["pass"].startswith("v1.") and len(pa["pass"]) <= 4096):
        raise Refused(400, "bad_request", "production_assets must be {base, pass}: the relay's https address and the signed assets pass")
    return {"base": pa["base"], "pass": pa["pass"]}


def production_upstream(body: dict) -> dict | None:
    """``{id, data}``: the Production project the deck was spun off from, carried whole (the middleware reads it from the deck's
    ``data.upstream``); None when the deck has none. The pictures are not in it: they are fetched by link at build."""
    pu = body.get("production_upstream")
    if pu is None:
        return None
    if not (isinstance(pu, dict) and isinstance(pu.get("id"), str) and pu["id"].strip() and isinstance(pu.get("data"), dict)
            and pu["data"].get("app") == "production-tool"):
        raise Refused(400, "bad_request", "production_upstream must be {id, data}: the Production project's document id and its data (app production-tool)")
    return {"id": pu["id"].strip(), "data": pu["data"]}


def research_upstream(body: dict) -> dict | None:
    """deck-carry G3: ``{id, data: {report?, asks?}}``, the Research document the deck carries, cut by the middleware to its report and the
    person's questions; None when it sends none. Unticking Research (``research`` in exclude_upstream) or the document keeps it out."""
    ru = body.get("research_upstream")
    if ru is None:
        return None
    d = ru.get("data") if isinstance(ru, dict) else None
    if not (isinstance(ru, dict) and isinstance(ru.get("id"), str) and ru["id"].strip() and isinstance(d, dict) and set(d) <= {"report", "asks"}
            and all(isinstance(v, dict) for v in d.values())):
        raise Refused(400, "bad_request", "research_upstream must be {id, data: {report, asks}}: the Research document's id, its report and its questions")
    return {"id": ru["id"].strip(), "data": d}


def territories_upstream(body: dict) -> dict | None:
    """``{id, data}``: the Territories document the deck was spun off from, carried whole (the middleware reads it from the deck's ``data.upstream``);
    None when the deck has none. Its sent routes are stage c (territories-spinoff-out-deck)."""
    tu = body.get("territories_upstream")
    if tu is None:
        return None
    from . import from_territory
    if not (isinstance(tu, dict) and isinstance(tu.get("id"), str) and tu["id"].strip() and from_territory.is_territories(tu.get("data"))):
        raise Refused(400, "bad_request", "territories_upstream must be {id, data}: the Territories document's id and its data (routes, greenlit, crew)")
    return {"id": tu["id"].strip(), "data": tu["data"]}


def plan_for(kind: str, stages: list | None = None) -> list:
    """The gates a run holds at: PLAN[kind], cut to the stages the deck type runs (a credentials deck writes no territories or idea, so it
    has no gate 2 or 3). With no type given it is PLAN[kind], as before deck types."""
    return [(s, g) for s, g in PLAN[kind] if stages is None or s in stages]


def auto_gates(stages_dir: Path) -> frozenset:
    """Gates nobody has to pass. Gate 2 only asks which greenlit route leads: with exactly one route carried from Territories there is nothing to pick,
    so it is not held (the owner, 2026-11-23: one tool per job). A deck with no Territories upstream, or two or more routes, holds it as ever."""
    c = rs.stage_file(stages_dir, "c_territories.json") or {}
    return frozenset({"territories"}) if (c.get("from_territories") or {}).get("count") == 1 else frozenset()


def plan_segment(kind: str, present: set[str], approvals: dict, stages: list | None = None, auto: frozenset = frozenset(),
                 unseen: frozenset = frozenset()) -> tuple[str | None, str | None]:
    """How far to run: (until, held). ``until`` is the stage to stop after (None: the last segment); ``held`` a gate already waiting.
    A gate goes on only when the person approved it AND its stage output existed already, so an old approval never skips a new gate.
    ``unseen``: gates whose stage a segment wrote but that segment stopped or failed before holding them (unseen_gates): the person never
    saw that output, so an approval in the request is of an earlier one. The segment runs to that stage again (it replays for free and
    finishes the step, the insight judge say) and holds its gate."""
    for stage, gate in plan_for(kind, stages):
        fn = STAGE_FILES[stage][0]
        if fn not in present:
            return stage, None
        a = approvals.get(gate)
        if gate in auto:
            continue
        if gate in unseen:
            return stage, None
        if not a or a.get("decision", "approve") != "approve":
            return None, gate
    return None, None


def open_segment(folder: Path) -> dict | None:
    """The folder's open-segment record (OPEN_SEGMENT), or None: every segment in it ended cleanly."""
    rec = rs.read_json(folder / OPEN_SEGMENT)
    return rec if isinstance(rec, dict) and isinstance(rec.get("before"), list) and isinstance(rec.get("id"), str) else None


def unseen_gates(folder: Path, kind: str, stages: list | None = None) -> frozenset:
    """The gates whose stage file a segment that has not ended cleanly wrote: it stopped or failed (a person's Stop, an error, a restart)
    before it held them, so nobody has seen what they hold. Empty once a segment ends at a gate or with the deck built."""
    rec = open_segment(folder)
    if rec is None:
        return frozenset()
    before = set(rec["before"])
    return frozenset(g for s, g in plan_for(kind, stages) if (folder / "stages" / STAGE_FILES[s][0]).exists() and STAGE_FILES[s][0] not in before)


def _write_json(path: Path, obj: dict) -> None:
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(obj))
    tmp.replace(path)


def mark_open(folder: Path) -> dict:
    """A segment starts: the record of the stage files there before it. One already open (the last segment stopped or failed) is kept
    as it is, so what Write the rest fresh writes again is everything since the last clean end."""
    rec = open_segment(folder)
    if rec is None:
        rec = {"id": uuid.uuid4().hex[:16], "before": sorted(p.name for p in (folder / "stages").glob("*.json"))}
        with contextlib.suppress(OSError):
            _write_json(folder / OPEN_SEGMENT, rec)
    return rec


def close_open(folder: Path) -> None:
    """A segment ended cleanly (held at its gate, or the deck built): nothing it wrote is unseen."""
    with contextlib.suppress(OSError):
        (folder / OPEN_SEGMENT).unlink()


def _model_output(p: Path) -> bool:
    """A stage file a model wrote (a stage's output, which carries produced_by), not a record of the person's own choices."""
    if any(p.name in fns for fns in STAGE_FILES.values()):
        return True
    obj = rs.read_json(p)
    return isinstance(obj, dict) and "produced_by" in obj


def rest_written(folder: Path) -> str | None:
    """The open segment's id when it (or a stopped one since the last clean end) wrote a step a model writes, else None. RT1 40: the page
    offers Write the rest fresh only with this id; a build that failed before writing anything (refused at its start) has nothing to write
    again, and the button then reused every step and held no sign-off."""
    rec = open_segment(folder)
    if rec is None:
        return None
    before = set(rec["before"])
    return rec["id"] if any(p.name not in before and _model_output(p) for p in (folder / "stages").glob("*.json")) else None


def rest_fresh(folder: Path, token: str) -> list[str]:
    """Write the rest fresh: the stage files the open segments wrote (since the last clean end) are removed, so they are written again,
    live, and every sign-off after them is held again. Only for the open record's own id (the page reads it from run.error.segment); the
    id is then renewed, so the same ask sent with a later build does nothing. Returns the files removed."""
    rec = open_segment(folder)
    if rec is None or rec["id"] != token:
        return []
    before, gone = set(rec["before"]), []
    for p in sorted((folder / "stages").glob("*.json")):
        if p.name not in before and _model_output(p):
            with contextlib.suppress(OSError):
                p.unlink()
                gone.append(p.name)
    with contextlib.suppress(OSError):
        _write_json(folder / OPEN_SEGMENT, {**rec, "id": uuid.uuid4().hex[:16]})
    return gone


class Doc:
    """One document's run: its folder, what is running, and what the last segment said."""

    def __init__(self, root: Path, name: str):
        self.name, self.root = name, root
        self.thread: threading.Thread | None = None
        self.state, self.held, self.error, self.current, self.started = "draft", None, None, None, 0.0
        self.spent0 = None   # the document's spend when the segment under way started (run.cost_usd is this run's, not the deck's life)
        self.until: str | None = None   # the stage this segment stops after (None: it runs on to the finished deck)
        self.notices: list[str] = []
        self.req: dict | None = None
        self.folder: Path | None = None
        self.out_tag = ""
        self.summary: dict | None = None
        self.pay: dict | None = None
        self.cost = 0.0
        self.images: dict | None = None   # run.images: the picture cards the person reads (engine-owned)
        self.documents: list = []         # run.documents (package 61): each attached file, read or not and why (doc_args)
        self.built_type: str | None = None   # deck-lineup-ui: the deck type the engine built (a pick, an answer or the default), for run.lineup
        self.gen = 0                      # package 03: which segment is this document's own; an older thread never writes its state
        self.expired = -1                 # the gen of a segment that ran past its deadline (its thread may still be finishing a call)
        self.cap = None                   # the running live segment's cost cap (the deadline stops its next paid call)
        self.lost = 0.0                   # what the running segment's failed calls spent (a resume counts it in the cap)
        self.cancelled = -1               # the gen of a segment a person asked to stop (POST /cancel): it stops at its next safe point

    def running(self) -> bool:
        """A segment of this document is going (or waits for a slot). One past its deadline is not: the document may build again."""
        return bool(self.thread and self.thread.is_alive()) and self.expired != self.gen

    @property
    def stages(self) -> Path:
        return (self.folder or self.root) / "stages"

    @property
    def out(self) -> Path:
        return (self.folder or self.root) / (f"out-{self.out_tag}" if self.out_tag else "out")


class Server:
    def __init__(self, settings: Settings):
        self.s = settings
        self.lock = threading.RLock()
        self.docs: dict[str, Doc] = {}
        self.slots = threading.BoundedSemaphore(settings.max_runs)   # documents building at once; a run past it waits in segment()
        self.waiting: set[str] = set()   # documents whose run waits for a slot

    # -- routes --
    def status(self) -> dict:
        with self.lock:
            building = sorted(n for n, d in self.docs.items() if d.running() and n not in self.waiting)
            waiting = sorted(self.waiting)
        return {"ok": True, "live": self.s.live, "replay": bool(self.s.replay and self.s.replay.is_dir()), "max_usd": self.s.max_usd,
                "max_runs": self.s.max_runs, "building": building, "waiting": waiting, "types": type_offers()}

    def run(self, body: dict, _resumed: int = 0) -> dict:
        req = validate_request(body, self.s)
        with self.lock:
            d = self.docs.setdefault(req["doc"], Doc(self.s.data / req["doc"], req["doc"]))
            if d.running():   # one segment per document: the next one starts from what this one writes
                raise Refused(409, "job_state", "this deck is already building: wait for the step under way to finish")
            # Refusals come before anything changes (review A): the folder, the last deck's payload and the notices of the run the page shows
            # stay as they were when this request is refused, and the checks that can be made from what is on disk are made first.
            folder = self.s.data / req["doc"] / inputs_key(req["inputs"], req)
            present0 = {p.name for p in (folder / "stages").glob("*.json")}
            until0, held0 = plan_segment(req["kind"], present0, req["approvals"], req.get("type_stages"), self.auto_at(folder / "stages", req),
                                         unseen_gates(folder, req["kind"], req.get("type_stages")))
            may_run = held0 is None or bool(req.get("requests"))
            if req["mode"] == "live" and may_run:
                self.check_cap(d, folder / "stages")
            if may_run and until0 is None and held0 is None:
                self.check_renderer(req, None)
            keep = {k: getattr(d, k) for k in ("folder", "out_tag", "req", "notices", "error", "pay", "state", "held", "current", "cost")}
            try:
                return self._start(d, req, body, folder, _resumed)
            except Refused:
                for k, v in keep.items():   # a refusal found later (a stale edit, a type change to confirm) leaves the run the page shows as it was
                    setattr(d, k, v)
                raise

    def check_cap(self, d: Doc, stages: Path, lost: float = 0.0) -> None:
        """Refuse (402 cost_cap, the person's words) when the document's spend so far, over its whole life, reached the cap."""
        total = rs.total_spent(d.root, stages, lost)
        try:
            Cap(self.s.max_usd, total).check()
        except Refused as e:
            runlog.emit(d.name, "refused", kind=e.kind, spent_usd=total, cap_usd=self.s.max_usd)
            raise

    @staticmethod
    def check_renderer(req: dict, until: str | None) -> None:
        if until is None and req["render"] and not run_deck.web_render() and not (shutil.which("soffice") and shutil.which("pdftoppm")):
            raise Refused(409, "no_renderer", "the last step builds the PowerPoint, the web deck and the PDF and needs LibreOffice (soffice) and "
                                              "poppler (pdftoppm) on this machine; ask for render false to stop at the deck without the files")

    def run_cost(self, d: Doc) -> float:
        """What this run has spent (run.cost_usd, the page's "so far"): the document's spend less what it had when the segment started. PR 434
        review: the deck's lifetime spend was shown, so a rebuild from recorded stages that cost nothing read "$1.14 so far". A document
        read back after a restart (no start recorded) reports its spend since then as 0, never its lifetime."""
        now = self.spent_of(d)
        return max(0.0, now - (d.spent0 if d.spent0 is not None else now))

    def spent_of(self, d: Doc, lost: float = 0.0) -> float:
        """The document's spend: its ledger (every live run, never lower) or its current folder's stage files, whichever is more."""
        return rs.total_spent(d.root, d.stages, lost)

    def _start(self, d: Doc, req: dict, body: dict, folder: Path, _resumed: int) -> dict:
        """run(), past the checks that need nothing on disk to change: set up the document's folder, apply the person's edits and either
        hold the gate or start the segment's thread. Caller holds the lock."""
        d.folder = folder
        d.out_tag = out_key(req["inputs"], req.get("review"))
        d.stages.mkdir(parents=True, exist_ok=True)
        d.req, d.notices, d.error, d.pay = req, [], None, None
        if req.get("rest_fresh"):   # Write the rest fresh: what the stopped (or failed) segments wrote is written again, live
            gone = rest_fresh(folder, req["rest_fresh"])
            if gone:
                runlog.emit(d.name, "rest_fresh", removed=",".join(gone))
        if req.get("doc_only"):   # package 60: no prompt, a readable document: the page says what the deck is built from
            d.notices.append(doc_only_line(req["doc_only"]))
        present = {p.name for p in d.stages.glob("*.json")}
        self.check_type_change(d, req, present)   # deck-types: before anything runs or spends
        reopened = self.reopen_engine_gate(d, req)   # straight-through: the person changes a route or idea the engine chose
        if reopened:
            present = {p.name for p in d.stages.glob("*.json")}
        until, held = plan_segment(req["kind"], present, req["approvals"], req.get("type_stages"), self.auto(d, req), self.unseen(d, req))
        if req.get("requests") and self.apply_requests(d, req, reopened or held, until):   # deck-gate-edits: a retry or an own idea removed stage files
            present = {p.name for p in d.stages.glob("*.json")}
            until, held = plan_segment(req["kind"], present, req["approvals"], req.get("type_stages"), self.auto(d, req), self.unseen(d, req))
        if self.apply_storyline(d, req, present):   # UAT #27: an approved edit made against another storyline: gate 1 is held again, never a 409
            until, held = None, "storyline"
        self.apply_territories(d, req, present)
        self.apply_pick(d, req, present)
        self.apply_idea(d, req, present)
        if held:
            self.record_engine_choices(d, req)
            d.state, d.held, d.current = "gate", held, None
            d.cost = self.spent_of(d)
            self.write_status(d)
            runlog.emit(d.name, "held", gate=held, kind=req["kind"], mode=req["mode"])
            return self.view(d)
        if req["mode"] == "live":
            self.check_cap(d, d.stages)
        self.check_renderer(req, until)
        self.record_engine_choices(d, req)
        if d.state != "gate" or d.spent0 is None:   # a segment after a sign-off continues the same build: its cost so far carries on
            d.spent0 = self.spent_of(d) if req["mode"] == "live" else None
        d.state, d.held, d.current, d.started = "building", None, None, time.time()
        d.until = until
        d.gen += 1
        mark_open(d.folder)   # until it ends at its gate or with the deck, what it writes is unseen (unseen_gates, rest_fresh)
        self.write_status(d)
        self.keep_resume(d, body, _resumed)
        d.thread = threading.Thread(target=self.segment, args=(d, req, until), daemon=True, name=f"deck-{d.name}")
        d.thread.start()
        return self.view(d)

    def production(self, body: dict) -> dict:
        """Keep a Production .clan or export zip for one document (deck-prod-picker): checked as the picker reads it (contract 3, the
        importer's caps; nothing fetched), stored by its sha256. Returns ``{sha256, name, kind, rows, eligible}`` for the app to record."""
        import base64
        import binascii
        from . import from_production, prod_picker
        if not isinstance(body, dict):
            raise Refused(400, "bad_request", "the body must be a JSON object")
        doc = safe_name(body.get("doc"))
        name = str(body.get("name") or "")
        ext = Path(name).suffix.lower()
        if ext not in PRODUCTION_EXT or "/" in name or "\\" in name or len(name) > 200:
            raise Refused(400, "bad_production", "give a Production .clan or its export zip (a file name ending .clan or .zip)")
        raw = body.get("data_b64")
        if not isinstance(raw, str) or len(raw) > BODY_MAX:
            raise Refused(413 if isinstance(raw, str) else 400, "bad_production", f"the file must come as base64 and be at most {PRODUCTION_MAX // 1_000_000} MB")
        try:
            data = base64.b64decode(raw, validate=True)
        except (binascii.Error, ValueError) as e:
            raise Refused(400, "bad_production", "the file is not valid base64") from e
        if not data or len(data) > PRODUCTION_MAX:
            raise Refused(413, "bad_production", f"the file is empty or over {PRODUCTION_MAX // 1_000_000} MB")
        hx = hashlib.sha256(data).hexdigest()
        folder = self.s.data / doc / "production"
        folder.mkdir(parents=True, exist_ok=True)
        dest = folder / f"{hx}{ext}"
        check = folder / f".{hx}.check{ext}"   # a hidden name until it reads as a Production file: never mistaken for a kept one
        try:
            check.write_bytes(data)
            plan = prod_picker.Plan(prod_picker.Source(check))   # the Source holds the bytes in memory: the file can move after
        except Exception as e:   # noqa: BLE001  (a bad zip, contract or YAML, or anything else the reader trips on: refused, never a 500)
            check.unlink(missing_ok=True)
            why = str(e) if isinstance(e, (from_production.FromProductionError, ValueError)) else f"it could not be read ({type(e).__name__})"
            raise Refused(400, "bad_production", f"not a Production file the deck can read: {why}"[:400]) from e
        check.replace(dest)
        dest.touch()   # the newest kept file, for the quota below
        self.keep_quota(folder, dest)
        c = plan.inventory()["counts"]
        return {"ok": True, "sha256": hx, "name": prod_picker.clean(name, 120), "kind": ext[1:], "rows": c["rows"], "eligible": c["eligible"]}

    @staticmethod
    def keep_quota(folder: Path, keep: Path) -> None:
        """Hold one document's Production files to PRODUCTION_KEEP_FILES and PRODUCTION_KEEP_BYTES: the oldest go first, never ``keep``.
        A build whose file was removed fails with production_missing and asks the person to choose it again."""
        files = sorted((f for f in folder.iterdir() if f.is_file() and not f.name.startswith(".") and f.suffix in PRODUCTION_EXT),
                       key=lambda f: f.stat().st_mtime, reverse=True)
        n, total = 0, 0
        for f in [keep] + [f for f in files if f != keep]:
            size = f.stat().st_size
            if f == keep or (n < PRODUCTION_KEEP_FILES and total + size <= PRODUCTION_KEEP_BYTES):
                n, total = n + 1, total + size
            else:
                f.unlink(missing_ok=True)

    def production_file(self, d: "Doc", prod: dict) -> Path | None:
        """The stored Production file an inputs.production names (its sha256), or None when the engine does not hold it."""
        hx = str((prod or {}).get("sha256") or "").removeprefix("sha256:")
        if not (len(hx) == 64 and all(c in "0123456789abcdef" for c in hx)):
            return None
        for ext in PRODUCTION_EXT:
            p = d.root / "production" / f"{hx}{ext}"
            if p.is_file():
                return p
        return None

    def check_type_change(self, d: Doc, req: dict, present: set) -> None:
        """deck-types (design.precedence.changing_later): a change of deck type from the one this document last ran is free when the stages the
        new type runs are recorded (here, in the shared stages folder): it re-arranges and re-plans them, no model call. One that needs a model
        stage not recorded is refused with 409 needs_stages, naming them, unless the person confirmed exactly those stages on the Change sheet
        (inputs.deck_type.confirmed_stages); then it runs them and run_deck gets --confirm-stages. Pictures are never re-made either way.
        A first run (no type recorded for the document) is not a change. The type each run used is kept in <data>/.types/<doc>.json."""
        mark = self.s.data / ".types" / f"{req['doc']}.json"   # beside the documents' folders, so a document's folder holds only its runs
        last = (json.loads(mark.read_text()).get("type") if mark.exists() else None)
        files = {**{k: v[0] for k, v in STAGE_FILES.items() if k != "final"}}
        recorded = {k for k, fn in files.items() if fn in present}
        needs = [s for s in req["type_stages"] if s not in profiles.CHANGE_OPTIONAL and s not in recorded]
        req["confirm"] = False
        if last and last != req["type"] and needs:
            if not set(needs) <= req["confirmed"]:
                label = profiles.load(req["type"])["label"]
                words = ", ".join(profiles.STAGE_WORDS.get(s, s) for s in needs)
                raise Refused(409, "needs_stages", f"changing this deck to {'an' if label[0].lower() in 'aeiou' else 'a'} {label.lower()} needs new writing: "
                                                   f"{words}. Confirm it on the type picker (Change); pictures are kept", {"stages": needs, "to": req["type"]})
            req["confirm"] = True
        mark.parent.mkdir(parents=True, exist_ok=True)
        mark.write_text(json.dumps({"type": req["type"]}))

    def doc(self, doc: str) -> Doc | None:
        """The document's run: in memory, else as its last segment left it on disk (a restarted engine), else None."""
        name = safe_name(doc)
        with self.lock:
            d = self.docs.get(name)
            if d is None:
                d = self.restore(name)
                if d is not None:
                    self.docs[name] = d
            return d

    def restore(self, name: str) -> Doc | None:
        """A Doc from ``<data>/<doc>/current.json``: the folder its last segment ran in and what the screens read. A segment that was
        building when the engine stopped is a failed step that may run again (its finished stages are on disk)."""
        rec = rs.read_json(self.s.data / name / CURRENT)
        if not isinstance(rec, dict) or not rec.get("folder"):
            return None
        d = Doc(self.s.data / name, name)
        folder = d.root / str(rec["folder"])
        if folder.parent != d.root or not folder.is_dir():   # only a folder of this document's own
            return None
        d.folder, d.out_tag = folder, str(rec.get("out_tag") or "")
        d.state, d.held, d.error = rec.get("state") or "draft", rec.get("held"), rec.get("error")
        d.notices, d.summary, d.pay, d.images = list(rec.get("notices") or []), rec.get("summary"), rec.get("pay"), rec.get("images")
        d.documents = [x for x in rec.get("documents") or [] if isinstance(x, dict)]
        d.cost = float(rec.get("cost") or 0.0)
        d.req = {"mode": rec.get("mode") or "live", "kind": rec.get("kind") or "agency", "type_stages": rec.get("type_stages")}
        if d.state == "building":
            d.state, d.held, d.pay = "failed", None, None
            d.error = {"stage": rs.STEP_ROW.get(rec.get("current") or "load", "inputs"), "message": RESTARTED, "retryable": True}
            seg = rest_written(folder)
            if seg:   # Write the rest fresh works after a restart too
                d.error["segment"] = seg
        return d

    def get(self, doc: str) -> dict:
        d = self.doc(doc)
        if d is None:
            raise Refused(404, "no_run", "no run for this document on this server")
        return self.view(d)

    def cancel(self, doc: str) -> dict:
        """POST /cancel/<doc>: a person stops the document's running segment. Its cap is stopped, so its next paid call is refused, and it
        checks between steps (stop_asked), so it ends at its next safe point as ``failed`` with ``error.kind`` stopped, retryable, every
        stage it wrote kept. Until then the run still says building (with a Stopping notice): no new segment starts beside it. A document
        with nothing building gets its run as it stands."""
        d = self.doc(doc)
        if d is None:
            raise Refused(404, "no_run", "no run for this document on this server")
        with self.lock:
            if d.running() and d.cancelled != d.gen:
                d.cancelled = d.gen
                if d.cap is not None:
                    d.cap.stopped, d.cap.stopped_kind = STOPPED, "stopped"
                if STOPPING not in d.notices:
                    d.notices.append(STOPPING)
                self.write_status(d)
                runlog.emit(d.name, "stop_asked", gen=d.gen)
            return self._view(d)

    @staticmethod
    def stop_asked(d: Doc, gen: int) -> None:
        """A safe point: the segment ``gen`` ends here when a person asked to stop it."""
        if d.cancelled == gen:
            raise Refused(409, "stopped", STOPPED)

    def file(self, doc: str, name: str) -> tuple[bytes, str]:
        d = self.doc(doc)
        if d is None or (name not in SERVED and name not in CLIENT_SERVED):
            raise Refused(404, "no_file", "no such file")
        p = d.out / CLIENT_DIR / CLIENT_SERVED[name] if name in CLIENT_SERVED else d.out / name   # package 54: the client copy's own folder
        if not p.is_file():
            raise Refused(404, "no_file", f"{name} has not been written")
        return p.read_bytes(), CONTENT.get(p.suffix, "application/octet-stream")

    # -- the view the caller reads --
    def view(self, d: Doc) -> dict:
        with self.lock:   # one snapshot: the segment's thread changes the state under this lock, and a view must not mix two states
            return self._view(d)

    def _view(self, d: Doc) -> dict:
        live = bool(d.req and d.req["mode"] == "live")
        elapsed = time.time() - d.started if d.state == "building" else 0.0
        cur = d.current or self.guess_step(d)
        run = rs.run_object(state=d.state, stages=d.stages, summary=d.summary, current=cur, held=d.held, cost=self.run_cost(d) if live else None,
                            waiting=d.name in self.waiting,
                            error=d.error, validation=(d.pay or {}).get("validation"), slow=rs.is_slow(cur, elapsed),
                            written=[f"{k}" for k in (d.pay or {}).get("exports", {}) if not k.startswith("client_")], done=(d.pay or {}).get("done"),
                            type_stages=(d.req or {}).get("type_stages"))   # a credentials deck lists no territories or idea row
        if d.images and d.state == "done":
            run = {**run, "images": d.images}
        if d.documents:   # package 61: which attached files the deck read; the Documents list shows 'Could not read <name>: <why>'
            run = {**run, "documents": d.documents}
        if d.req:   # deck-gate-edits: replay or live, so the page can say what needs a live run before it is asked
            run = {**run, "mode": d.req["mode"]}
        human = {**gate_edit.view(d.stages), **slide_rewrite.view(d.stages)}   # package 65: and each line the person asked to be written again
        if human:   # deck-gate-edits: what the engine did with each retry or own idea the person asked for
            run = {**run, "human": human}
        auto = autopick.view(d.stages)
        if auto:   # straight-through: the gates the engine passed by itself, each with who chose and why
            run = {**run, "auto": auto}
        srcs = sourced.view(rs.stage_file(d.stages, sourced.MAP_FILE))
        if srcs:   # deck-simple-plan: what the deck takes from each attached source, and the slides with none
            run = {**run, "sources": srcs}
        lv = self.lineup_view(d)
        if lv:   # deck-lineup-ui: the type's line-up for the storyline sign-off, its alternatives and the slides it can add on request
            run = {**run, "lineup": lv}
        run = {**run, "types": type_offers()}   # deck-types: which types this engine offers (the picker hides one that needs the recipes while they are off)
        out = {"doc": d.name, "state": d.state, "run": run, "notices": list(d.notices), "mode": d.req["mode"] if d.req else None}
        iv = rs.stage_file(d.stages, run_deck.INTAKE_VIEW)
        if isinstance(iv, dict):   # G1 UAT: the intake's gaps and questions, for the document's data.intake (the Check fold, the To supply cards)
            out["intake"] = {"gaps": iv.get("gaps") or {}, "questions": iv.get("questions") or []}
        if d.state == "done" and d.pay:
            out["payload"] = d.pay
        if d.error:
            out["error"] = d.error
        return out

    @staticmethod
    def lineup_view(d: Doc) -> dict | None:
        """run.lineup (deck-lineup-ui): the line-up of the type the engine built (else the one the request names), for the storyline
        sign-off and Add a slide; None for a type that keeps its own order (the agency pitch) or before any run."""
        pid = d.built_type or (d.req or {}).get("type")
        if not pid:
            return None
        try:
            prof = profiles.load(pid)
        except profiles.ProfileError:
            return None
        from . import lineup   # noqa: PLC0415
        dk = ((d.pay or {}).get("deck") or {}) if isinstance(d.pay, dict) else {}
        have = {str(s.get("type")) for s in (dk.get("slides") or {}).values() if isinstance(s, dict)} | \
            {str(r.get("type")) for r in dk.get("reserve") or [] if isinstance(r, dict)}   # G3 29: a type with no line-up adds what the deck lacks
        return profiles.lineup_view(prof, lineup.request_types(), have)

    def guess_step(self, d: Doc) -> str | None:
        """The step under way, from which stage files exist, looking only as far as this segment goes: the first stage up to its stop
        that has not been written, the insight judge once the storyline is written and its judge is not, else the stop itself (it is
        finishing). A segment that stops at the storyline never shows the territories: they are not started."""
        if d.state != "building" or not d.req:
            return None
        from . import assemble
        present = {p.name for p in d.stages.glob("*.json")}
        order = ORDER[d.req["kind"]]
        stop = order.index(d.until) if d.until in order else len(order) - 1
        for key in order[: stop + 1]:
            if key == "final":
                break
            if key == "a0" and "a0_intake.json" not in present and not (d.summary or {}).get("needs_intake", False):
                continue
            fn = STAGE_FILES[key][0]
            if fn not in present:
                return key
            if key in ("b", "i") and "insight_judge.json" not in present:
                story = rs.stage_file(d.stages, fn) or {}
                if key == "b" and assemble.valid_candidates(story):
                    return "insight_judge"
        if d.until:
            return d.until
        for key in ("fit", "e", "red_team"):
            if {"fit": "fit.json", "e": "e_copy.json", "red_team": "red_team.json"}[key] not in present:
                return key
        return "validate" if not (d.out / "deck.json").exists() else "render_pptx"

    # -- one segment, in a thread --
    def segment(self, d: Doc, req: dict, until: str | None, gen: int | None = None) -> None:
        """Run one segment. Package 03: a segment whose model call failed on the transport after every retry is picked up again ONCE, by
        itself, from the stage files (inside the cost cap, counting what the failed tries spent); a segment past its deadline is let go
        (expire); only this document's current segment ever writes its state. Package 35: everything it does is in the run log (runlog)."""
        gen = d.gen if gen is None else gen   # read before any wait: run() set it, and no newer segment starts while this one owns the document
        with runlog.bind(d.name, runlog.private_of(req)):
            self._segment(d, req, until, gen)

    def _segment(self, d: Doc, req: dict, until: str | None, gen: int) -> None:
        waited = time.time()
        if not self.slots.acquire(blocking=False):   # at the limit: wait for another document's segment to end, then start by itself
            runlog.event("waiting", max_runs=self.s.max_runs)
            with self.lock:
                self.waiting.add(d.name)
                self.write_status(d)
            self.slots.acquire()
            with self.lock:
                self.waiting.discard(d.name)
                d.started = time.time()
        self.log_start(d, req, until, gen, time.time() - waited)
        timer = threading.Timer(self.s.segment_max_s, self.expire, args=(d, gen))
        timer.daemon = True
        timer.start()
        lost = 0.0
        try:
            for attempt in (0, 1):
                try:
                    self.run_segment(d, req, until, gen, lost)
                    break
                except Refused as e:
                    self.fail(d, e.message, retryable=e.kind != "cost_cap", gen=gen, kind=e.kind)
                    if e.kind == "stopped":   # a person's Stop is no failure (UAT G2 item 122): the segment ended where they asked
                        runlog.event("end", status="stopped", by="person", **self.log_where(d, e), usd=self.log_spent(),
                                     deck_usd=self.spent_of(d) if req["mode"] == "live" else None, wall_s=runlog.elapsed())
                    else:
                        runlog.event("failed", **{"class": "Refused"}, kind=e.kind, msg=e.message, **self.log_where(d, e), retryable=e.kind != "cost_cap")
                    break
                except BaseException as e:   # noqa: BLE001 - a failing engine ends the job as failed with its message, never a mock success
                    lost += float((getattr(e, "usage", None) or {}).get("usd") or 0)
                    if attempt == 0 and self.may_resume(d, req, e, gen, lost):
                        print(runlog.redact(f"deck-server: {d.name}: resuming once after a transport fault: {e}"[:400]), file=sys.stderr)
                        runlog.event("resume", **{"class": type(e).__name__}, **self.log_where(d, e), lost_usd=lost)
                        with self.lock:
                            d.notices.append(RESUMED)
                        continue
                    sys.stderr.write(runlog.redact(traceback.format_exc()))   # the service log keeps no secret and no client text
                    if isinstance(e, run_deck.RenderFailed):   # the run wrote its report before the files failed: its skipped lines still show
                        with self.lock:
                            self.note_skips(d, rs.read_json(d.out / "report.json"))
                    self.fail(d, self.failure_message(e), retryable=True, gen=gen)
                    runlog.failed(e, **self.log_where(d, e), retryable=True, usd=self.log_spent(), wall_s=runlog.elapsed())
                    break
        finally:
            timer.cancel()
            self.slots.release()
            self.drop_resume(d, gen)
            with self.lock:
                if d.gen == gen and d.expired != gen:
                    self.write_status(d)

    def note_type(self, d: Doc, rep) -> None:
        """deck-lineup-ui: the type the engine built (report.type.id), which run.lineup shows."""
        pid = ((rep or {}).get("type") or {}).get("id") if isinstance(rep, dict) else None
        if isinstance(pid, str):
            with self.lock:
                d.built_type = pid

    def run_segment(self, d: Doc, req: dict, until: str | None, gen: int, lost: float = 0.0) -> None:
        """The segment's work: seed a replay, read the inputs, run the engine to the stop, and set the state (this segment's own only)."""
        self.stop_asked(d, gen)   # stopped while it waited for a slot: nothing runs
        self.seed(d, req, until)
        inp = self.load_inputs(d, req)
        d.summary = {**rs.inputs_summary(inp, brief_given=inp.has_brief()), "needs_intake": run_deck._needs_intake(inp),
                     "production": bool(req.get("production_upstream")), **routes_note(req)}   # the Brief row shows when a brief came in (from upstream too)
        if not d.summary.get("docs"):   # the summary loads no document (that would read a scan with the model): it names the attached ones
            d.summary["docs"] = [{"name": x.get("name"), "pages": None} for x in req.get("documents") or [] if isinstance(x, dict) and "skipped" not in x]
        d.lost = lost   # what this segment's failed tries spent: a resume's cost cap counts it
        self.apply_rewrites(d, req)   # package 65: Write it again, before the build reads the person's edits
        rep = self.call_engine(d, req, until)
        self.note_type(d, rep)
        gate_edit.reapply_pins(d.stages)   # deck-gate-edits: a stage d written again keeps the person's own idea, word for word
        while until:
            with self.lock:
                if d.gen != gen or d.expired == gen:   # let go at its deadline, or a newer segment owns the document: no record, no next call
                    return
            self.stop_asked(d, gen)   # a safe point: the step it finished stays, the next one does not start
            gate, nxt = self.gate_after(req, until)
            if until == "c" and "territories" in auto_gates(d.stages):   # one route from Territories: no gate 2, the idea starts from it
                until = "d"
            elif self.engine_goes_on(d, req, gate, nxt):   # straight-through: the engine chose at this gate and goes on
                autopick.record(d.stages, gate)
                runlog.event("goes_on", gate=gate, until=nxt or "end")
                until = nxt
                self.seed(d, req, until)   # a replay copies in the recorded stages of the step it now goes on to
                with self.lock:
                    if d.gen == gen:
                        d.until = until
            else:
                break
            rep = self.call_engine(d, req, until)
            self.note_type(d, rep)
            gate_edit.reapply_pins(d.stages)
        self.stop_asked(d, gen)
        with self.lock:
            if d.gen != gen or d.expired == gen:   # let go at its deadline, or a newer segment owns the document now
                return
            self.note_skips(d, rep)
            if not until and self.picture_mode(req, None)[1] == "no_runway_key" and NO_PICTURE_KEY not in d.notices:
                d.notices.append(NO_PICTURE_KEY)   # package 45: pictures on, no key: said on the page, not only in the log
            if until:
                d.state, d.held = "gate", next(g for s, g in plan_for(req["kind"], req.get("type_stages")) if s == until)
            else:
                d.pay = with_client_copy(rs.payload(d.out, rep, inp, live=req["mode"] == "live"), d.out, rep)   # package 54: the client copy, when one was written
                if isinstance(d.pay.get("deck"), dict):   # Update the files: which of the person's changes these files hold
                    d.pay["deck"]["meta"] = {**(d.pay["deck"].get("meta") or {}), "built_review": built_review(req.get("review"), d.pay["deck"].get("meta"))}
                d.state, d.held = "done", None
            d.error, d.cost = None, self.spent_of(d)
            d.images = self.images_view(d)
            close_open(d.folder or d.root)   # it held its gate or built the deck: the person sees what it wrote
            # Saved with the state, under the same lock: a view says done only once a restarted engine would read done too (a restart
            # between the two found 'building' on disk and reported a finished deck as failed; CI, 2026-12-10).
            self.write_status(d)
            self.log_end(d, req, rep, until)

    @staticmethod
    def note_skips(d: Doc, rep) -> None:
        """Package 03: each optional step the run skipped (report.json ``skipped``) as a notice the page shows, in its own words, once."""
        for x in ((rep.get("skipped") if isinstance(rep, dict) else None) or []):
            line = str(x.get("reason") or "").strip()
            if line and line not in d.notices:
                d.notices.append(line)

    def may_resume(self, d: Doc, req: dict, e: BaseException, gen: int, lost: float) -> bool:
        """One automatic resume: only for a model call that failed on the transport (timeout, dropped connection, 5xx) after its retries,
        only while this segment owns the document, and only while the run is inside its cost cap with the failed tries counted."""
        if not getattr(e, "transient", False) or d.gen != gen or d.expired == gen:
            return False
        if req["mode"] == "live":
            try:
                Cap(self.s.max_usd, self.spent_of(d, lost)).check()
            except Refused:
                return False
        return True

    @staticmethod
    def failure_message(e: BaseException) -> str:
        """What a failed segment says: a render failure in its own words (the deck is kept), else the engine's error."""
        if isinstance(e, run_deck.RenderFailed):
            return str(e)[:600]
        if isinstance(e, SystemExit):
            return runlog.redact(f"the engine refused the run: {e.code}")[:600]
        said = runlog.redact(str(e).strip())   # the error's own words, scrubbed: never a Python class name in front of them (review A)
        if not said or said == type(e).__name__:
            return UNEXPECTED
        return f"This step stopped: {said}"[:600]

    def expire(self, d: Doc, gen: int) -> None:
        """The segment ran past NAPKIN_DECK_SEGMENT_MAX_S: the document fails (retryable) and may build again; the old thread's next paid
        call is refused (its cap is stopped) and it never writes the document's state. A call already under way ends at its own timeout."""
        with self.lock:
            if d.gen != gen or d.state != "building":
                return
            d.expired = gen
            if d.cap is not None:
                d.cap.stopped = DEADLINE
            self.fail(d, DEADLINE, retryable=True, kind="deadline")
            self.write_status(d)
        print(f"deck-server: {d.name}: segment past its deadline ({self.s.segment_max_s:.0f} s), let go", file=sys.stderr)
        runlog.emit(d.name, "deadline", limit_s=self.s.segment_max_s, gen=gen)

    # -- a restarted engine picks a cut segment up again, once --
    def keep_resume(self, d: Doc, body: dict, resumed: int = 0) -> None:
        """Keep the request a segment starts from (``<data>/<doc>/resume.json``), without the relay pass (a secret), so a restarted engine
        can start it again once (resume_interrupted). Removed when the segment ends, whatever its end."""
        try:
            keep = {k: v for k, v in body.items() if k != "production_assets"}
            d.root.mkdir(parents=True, exist_ok=True)
            tmp = d.root / (RESUME + ".tmp")
            tmp.write_text(json.dumps({"body": keep, "resumed": int(resumed), "gen": d.gen}, ensure_ascii=False, default=str))
            tmp.replace(d.root / RESUME)
        except (OSError, TypeError, ValueError):
            pass

    def drop_resume(self, d: Doc, gen: int) -> None:
        rec = rs.read_json(d.root / RESUME)
        if isinstance(rec, dict) and rec.get("gen") == gen:
            (d.root / RESUME).unlink(missing_ok=True)

    def resume_interrupted(self) -> list[str]:
        """At start-up: every document whose segment the last engine was running when it stopped (its resume.json is still there) is
        started again from its stage files, once (a second cut leaves it failed, retryable, as before). Returns the documents resumed."""
        out = []
        for rf in sorted(self.s.data.glob(f"*/{RESUME}")):
            rec = rs.read_json(rf)
            name = rf.parent.name
            rf.unlink(missing_ok=True)
            if not isinstance(rec, dict) or not isinstance(rec.get("body"), dict) or int(rec.get("resumed") or 0) >= 1:
                continue
            try:
                safe_name(name)
                d = self.doc(name)   # restore(): the cut segment reads failed, RESTARTED
                if d is None or d.state != "failed" or (d.error or {}).get("message") != RESTARTED:
                    continue
                self.run(rec["body"], _resumed=1)
                with self.lock:
                    self.docs[name].notices.append(RESTART_RESUMED)
                out.append(name)
            except Exception as e:   # noqa: BLE001 - a resume that cannot start leaves the document as restore() left it
                print(f"deck-server: {name}: not resumed after the restart: {e}"[:300], file=sys.stderr)
        return out

    def load_inputs(self, d: Doc, req: dict):
        """The engine's own reading of the inputs (no model): what the rows under 'Read the inputs' say, and what the evidence resolves against."""
        answers, verified = run_deck._read_answers(None)
        inp = inputs_mod.load(None, None, d.stages / "doc_facts.json", [], prompt_text=str(req["prompt"].get("text") or "").strip(),
                              answers=answers, verified=verified)
        bu, pu = req.get("brief_upstream"), req.get("production_upstream")
        if bu:   # the brief the deck was spun off from (UAT round 4 L2): the rows under 'Read the inputs' read it as the build does
            inputs_mod.apply_upstream_brief(inp, bu["id"], bu["data"], ((req.get("members") or {}).get("decisions")),
                                            {pu["id"]: pu["data"]} if pu else None)   # its marks, in the research it carries and the project
        if pu:   # the brief a carried Production project holds, and the research the deck carries: the evidence the build reads
            inputs_mod.apply_production_brief(inp, pu["id"], pu["data"])
        inputs_mod.apply_research(inp, req.get("members"))
        ru = req.get("research_upstream")
        if ru:   # deck-carry G3: the research's answered questions count as findings on Start, as in the build
            inputs_mod.apply_research_notes(inp, ru["id"], ru["data"])
        return inp

    def seed(self, d: Doc, req: dict, until: str | None) -> None:
        """Replay only: copy the recorded stage files for the stages up to the stop into the cache, as a live run would write them."""
        if req["mode"] != "replay":
            return
        order = ORDER[req["kind"]]
        stop = order.index(until) if until in order else len(order) - 1
        for key in order[: stop + 1]:
            names = list(STAGE_FILES[key])
            if key == "final" and self.s.replay and self.s.replay.is_dir():
                names += sorted(p.name for p in self.s.replay.glob("e_repair_*.json") if p.name not in names)   # shorten recordings are named by request hash
            for fn in names:
                src = self.s.replay / fn
                if src.exists() and not (d.stages / fn).exists():
                    shutil.copyfile(src, d.stages / fn)

    #: What the page says when an approved storyline edit was made against another storyline (UAT 2026-12-11 #27).
    STALE_STORYLINE = ("The storyline was written again (new inputs or documents) after you edited it, so your edit was not applied. "
                       "Check your beats against this storyline and approve again.")

    def apply_storyline(self, d: Doc, req: dict, present: set[str]) -> bool:
        """The person's storyline (deck-beat-editor) goes into stage b once they approve gate 1, before stage c runs: no model is called,
        in a live run and a replay alike (a replay's territories and idea were recorded from the agents' storyline, and it says so). The
        agents' file is kept once as b_storyline.agents.json. True when the edit was made against another storyline (stage b was written
        again since): nothing is applied and gate 1 is held again with a notice. UAT 2026-12-11 #27: that was a 409 storyline_changed, and as
        the page sends the saved edit with every build, every Build and Continue failed until a new deck was made."""
        edit = req.get("storyline_edit")
        yes = req["approvals"].get("storyline")
        if not edit or not yes or yes.get("decision", "approve") != "approve" or "b_storyline.json" not in present:
            return False
        path = d.stages / "b_storyline.json"
        raw = path.read_bytes()
        b = json.loads(raw)
        if storyline_edit.applied(b, edit):
            return False
        if "c_territories.json" in present and not b.get("sourced"):   # the run is past gate 1 on the agents' storyline: never rewritten under later stages
            # (deck-simple-plan: a sourced storyline is the exception: its routes and idea were taken from the sources, not from it)
            d.notices.append("Your storyline edit came after the territories were written, so it was not applied. Build again from Start to use it.")
            return False
        try:
            new = storyline_edit.apply(b, edit, storyline_edit.sha_bytes(raw))
        except storyline_edit.StaleEdit:
            if "c_territories.json" in present:   # a sourced storyline already past gate 1: the build goes on, on the storyline it has
                d.notices.append(self.STALE_STORYLINE.replace(" and approve again", " and build again from Start to use them"))
                return False
            d.notices.append(self.STALE_STORYLINE)
            return True
        except storyline_edit.EditRefused as e:
            raise Refused(400, "bad_request", f"storyline_edit: {e}") from None
        keep = d.stages / "b_storyline.agents.json"
        if not keep.exists():
            keep.write_bytes(raw)
        path.write_text(json.dumps(new, indent=1, ensure_ascii=False))
        if req["mode"] != "live":
            d.notices.append("Replay: your storyline shapes the deck's story slides. The recorded territories and idea were written from the agents' storyline.")
        return False

    def apply_requests(self, d: Doc, req: dict, held: str | None, until: str | None) -> bool:
        """The person's asks that need the model (deck-gate-edits: retry, own idea), at the gate the run holds, before the segment is
        planned. Where each stands is the run's own gate position (the held gate, else the gate of the stage the run writes next, else
        past every gate), never the stage files on disk. True when a stage file was removed (the plan is made again)."""
        plan = plan_for(req["kind"], req.get("type_stages"))
        current = held or next((g for s, g in plan if s == until), None)
        got = gate_edit.act(d.stages, req["requests"], held, live=req["mode"] == "live", order=[g for _, g in plan], current=current)
        d.notices += got["notices"]
        led = gate_edit.read_ledger(d.stages)["requests"]   # straight-through: a gate the person asked about now is theirs to pass
        req["acted"] = {led[i].get("gate") for i in got["handled"] if (led.get(i) or {}).get("status") == "done"}
        return bool(got["dropped"])

    def apply_rewrites(self, d: Doc, req: dict) -> None:
        """Package 65: the lines the person asked to be written again (``review.rewrites``), each acted on once by Claude (slide_rewrite: every
        figure kept, the refs carried over, else refused in words). The done ones not yet in ``review.edits`` join it for this build, as
        ``rewrite`` entries after the person's own; the page then records them in the document, so a later build finds them there."""
        rv = req.get("review") if isinstance(req.get("review"), dict) else {}
        asks = rv.get("rewrites")
        if not isinstance(asks, list) or not asks:
            return
        got = slide_rewrite.act(d.stages, asks, live=req["mode"] == "live")
        with self.lock:
            d.notices += got["notices"]
        have = [e.get("id") for e in rv.get("edits") or [] if isinstance(e, dict)]
        new = slide_rewrite.entries(d.stages, have)
        if new:
            req["review"] = {**rv, "edits": [*(e for e in rv.get("edits") or [] if isinstance(e, dict)), *new]}
            with self.lock:   # the line written again changes the deck: its own out folder, as an edit the page wrote would have
                d.out_tag = out_key(req.get("inputs") or {}, req["review"])

    # -- the straight-through run (autopick): the engine's choices at gates 2 and 3 --
    @staticmethod
    def unseen(d: Doc, req: dict) -> frozenset:
        return unseen_gates(d.folder or d.root, req["kind"], req.get("type_stages"))

    def auto(self, d: Doc, req: dict) -> frozenset:
        """The gates this request does not hold: the one-route gate 2 (auto_gates), and with the switch on each gate the engine may pass."""
        return self.auto_at(d.stages, req)

    @staticmethod
    def auto_at(stages: Path, req: dict) -> frozenset:
        return auto_gates(stages) | frozenset(g for g in autopick.GATES if autopick.may_pass(stages, req, g))

    @staticmethod
    def gate_after(req: dict, until: str) -> tuple[str | None, str | None]:
        """(the gate after stage ``until``, the stage after that gate or None for the last segment), in this deck's gate plan."""
        plan = plan_for(req["kind"], req.get("type_stages"))
        i = next((n for n, (s, _) in enumerate(plan) if s == until), None)
        if i is None:
            return None, None
        return plan[i][1], (plan[i + 1][0] if i + 1 < len(plan) else None)

    def engine_goes_on(self, d: Doc, req: dict, gate: str | None, nxt: str | None) -> bool:
        """The engine passes ``gate`` inside this segment. Never into the last step on an engine that cannot make the files: the run then
        stops at the gate for the person, and says why."""
        if not gate or not autopick.may_pass(d.stages, req, gate):
            return False
        if nxt is None and req["render"] and not run_deck.web_render() and not (shutil.which("soffice") and shutil.which("pdftoppm")):
            with self.lock:
                d.notices.append(f"This engine cannot make the deck files (it needs LibreOffice), so the run stopped at the {gate} gate for you "
                                 "instead of going on by itself.")
            return False
        return True

    def record_engine_choices(self, d: Doc, req: dict) -> None:
        """Record the engine's choice at each gate this request's plan passes by itself (the stage already written), in order."""
        present = {p.name for p in d.stages.glob("*.json")}
        one_route = auto_gates(d.stages)
        for stage, gate in plan_for(req["kind"], req.get("type_stages")):
            if STAGE_FILES[stage][0] not in present:
                return
            a = req["approvals"].get(gate)
            if gate in one_route or (a and a.get("decision", "approve") == "approve"):
                continue
            if not autopick.may_pass(d.stages, req, gate):
                return
            autopick.record(d.stages, gate)

    def reopen_engine_gate(self, d: Doc, req: dict) -> str | None:
        """A person's pick, edit or ask at a gate the engine passed: the steps after it are removed so the run is built again from there.
        Returns that gate (its asks are acted on as at a held gate), else None. Nothing happens when the engine chose nowhere."""
        if not autopick.read(d.stages):
            return None
        gate, notes = autopick.reopen(d.stages, req, [g for _, g in plan_for(req["kind"], req.get("type_stages"))], live=req["mode"] == "live")
        d.notices += notes
        return gate

    def _apply_gate_edit(self, d: Doc, req: dict, present: set[str], *, key: str, gate: str, fn: str, later: str, apply, sha) -> bool:
        """The person's words at gate 2 or 3 (deck-gate-edits), the beat editor's way: applied to the stage file once the gate is approved,
        before the next stage, with no model call; the agents' file is kept once beside it; an edit made against another file is a 409."""
        edit = req.get(key)
        yes = req["approvals"].get(gate)
        if not edit or not yes or yes.get("decision", "approve") != "approve" or fn not in present:
            return False
        path = d.stages / fn
        raw = path.read_bytes()
        obj = json.loads(raw)
        if gate_edit.applied(obj, sha(edit)):
            return False
        if later in present:   # the run is past this gate on the agents' version: never rewritten under later stages
            d.notices.append(f"Your edit at the {gate} gate came after the next step was written, so it was not applied. Build again from Start to use it.")
            return False
        try:
            new = apply(obj, edit, storyline_edit.sha_bytes(raw))
        except gate_edit.StaleEdit as e:
            raise Refused(409, f"{gate}_changed", f"The {gate} changed since you edited them: {e}") from None
        except gate_edit.EditRefused as e:
            raise Refused(400, "bad_request", f"{key}: {e}") from None
        keep = d.stages / fn.replace(".json", ".agents.json")
        if not keep.exists():
            keep.write_bytes(raw)
        path.write_text(json.dumps(new, indent=1, ensure_ascii=False))
        return True

    def apply_territories(self, d: Doc, req: dict, present: set[str]) -> None:
        """Gate 2's routes in the person's words (and their own route) go into stage c before stage d runs; the pick is apply_pick's."""
        if self._apply_gate_edit(d, req, present, key="territories_edit", gate="territories", fn="c_territories.json", later="d_idea.json",
                                 apply=gate_edit.apply_territories, sha=gate_edit.territories_sha) and req["mode"] != "live":
            d.notices.append("Replay: your routes' words are in the territories. The recorded idea was written from the agents' routes.")

    def apply_idea(self, d: Doc, req: dict, present: set[str]) -> None:
        """Gate 3's line and sentence in the person's words go into stage d before the final step (copy, deck, review)."""
        self._apply_gate_edit(d, req, present, key="idea_edit", gate="idea", fn="d_idea.json", later="e_copy.json",
                              apply=gate_edit.apply_idea, sha=gate_edit.idea_sha)

    def apply_pick(self, d: Doc, req: dict, present: set[str]) -> None:
        """A territory picked at gate 2 goes into stage c before stage d runs. A replay cannot rewrite stage d: it says so."""
        pick = ((req["approvals"].get("territories") or {}).get("picked"))
        c = rs.stage_file(d.stages, "c_territories.json")
        if not pick or not c or "c_territories.json" not in present or "d_idea.json" in present:
            return
        if not any(t.get("id") == pick for t in c.get("territories") or []) or pick == c.get("chosen"):
            return
        if req["mode"] == "live":
            c["chosen"], c["chosen_by"] = pick, "picked by the person at gate 2"
            (d.stages / "c_territories.json").write_text(json.dumps(c, indent=1, ensure_ascii=False))
        else:
            name = lambda i: next((t.get("name") for t in c.get("territories") or [] if t.get("id") == i), i)  # noqa: E731
            d.notices.append(f"Replay: you picked '{name(pick)}'. The recorded idea was written from '{name(c.get('chosen'))}', so the next steps show that recording.")

    def call_engine(self, d: Doc, req: dict, until: str | None) -> dict:
        p = dict(req["prompt"])
        if not str(p.get("project") or "").strip():   # UAT round 4: a brief-only deck named no project, so the cover and the files said '[Project]'
            pn = ((req.get("brief_upstream") or {}).get("data") or {}).get("project_name")
            pn = (pn.get("value") if isinstance(pn, dict) else pn) or ""
            pn = re.sub(r"^\s*to confirm:\s*", "", str(pn), flags=re.I).strip()
            if pn and len(pn) <= 80:
                p["project"] = pn
        if not str(p.get("client") or "").strip():   # acceptance A32: a deck from a brief named no client, so the cover and its open items said '[Client]'
            cl = ((req.get("brief_upstream") or {}).get("data") or {}).get("client")
            cl = (cl.get("value") if isinstance(cl, dict) else cl) or ""
            cl = client_name(cl)
            if cl:
                p = {**p, "client": cl}
        argv = ["--prompt-text", str(p.get("text") or ""), "--stages", str(d.stages), "--client", str(p.get("client") or "[Client]"),
                "--project", str(p.get("project") or "[Project]"), "--out", str(d.out), "--format", req["format"]]   # the QA runs: the repair loop reads it
        inp = req["inputs"]
        if inp.get("text_mode") in ("condense", "preserve"):
            argv += ["--text-mode", inp["text_mode"]]
        if inp.get("max_slides") is not None:   # the ten-slide cap (checked in validate_request): the person asks for more slides
            argv += ["--max-slides", str(inp["max_slides"])]
        for rid in inp.get("add_slides") or []:   # and for slides from the reserve, by id
            argv += ["--add-slide", rid]
        if req.get("add_slides"):   # package 40: the person's 'Make this slide' asks, as recorded (who, when); the engine says why it refused any
            sa = d.root / "slide_asks.json"
            sa.parent.mkdir(parents=True, exist_ok=True)
            sa.write_text(json.dumps(req["add_slides"], ensure_ascii=False))
            argv += ["--slide-asks", str(sa)]
        for key, flag in (("lineup", "--lineup"), ("move_out", "--move-out"), ("write_slides", "--write-slides")):   # deck-lineup-ui: the person's line-up, Move out, Add a slide
            if req.get(key):
                f = d.root / f"{key}.json"
                f.parent.mkdir(parents=True, exist_ok=True)
                f.write_text(json.dumps(req[key], ensure_ascii=False))
                argv += [flag, str(f)]
        # deck-types: the picker's pick is passed as --type (a --kind would outrank it); with no pick the kind is passed as before
        # (UAT 2026-12-10) 'Not sure' with words that point at a type: --inferred-type, so the run records an inference, not a pick
        argv += ["--type", picked_type(inp)] if picked_type(inp) else (["--inferred-type", req["inferred"]] if req.get("inferred") else ["--kind", req["kind"]])
        if req.get("size"):   # deck-slide-size: the person's slide size (look.size.canvas)
            argv += ["--size", req["size"]]
        if req.get("confirm"):   # the person confirmed the new writing this type change needs (check_type_change)
            argv.append("--confirm-stages")
        else:   # check_type_change passed without a yes: this run continues its own type (the next gate's stages are not a change's new writing)
            argv.append("--same-type")
        swaps = (req.get("review") or {}).get("production") if isinstance(req.get("review"), dict) else None
        pinned = inp["review"].get("pinned") if isinstance(inp.get("review"), dict) else None
        pics = (req.get("review") or {}).get("pictures") if isinstance(req.get("review"), dict) else None
        pics = pics if isinstance(pics, dict) and pics else None
        # package 53: each picture a person approved in place (review.images), stamped on every build whether or not pictures can be made here
        yes = (req.get("review") or {}).get("images") if isinstance(req.get("review"), dict) else None
        yes = yes if isinstance(yes, dict) and yes else None
        edits = (req.get("review") or {}).get("edits") if isinstance(req.get("review"), dict) else None   # package 64: the person's changes on built slides
        edits = edits if isinstance(edits, list) and edits else None
        vouched = (req.get("review") or {}).get("vouched") if isinstance(req.get("review"), dict) else None   # package 65: I vouch for it
        vouched = vouched if isinstance(vouched, dict) and vouched else None
        lays = (req.get("review") or {}).get("layouts") if isinstance(req.get("review"), dict) else None   # G3 57: the person's layout picks
        lays = lays if isinstance(lays, dict) and lays else None
        if pinned or swaps or pics or yes or edits or vouched or lays:   # the pins (the repair loop leaves them alone), the Production swaps (the picker honours them), the picture actions and the slide edits (slide_edit)
            rv = d.out / "review.json"
            rv.parent.mkdir(parents=True, exist_ok=True)
            rv.write_text(json.dumps({**({"pinned": pinned} if pinned else {}), **({"production": swaps} if isinstance(swaps, dict) and swaps else {}),
                                      **({"pictures": pics} if pics else {}), **({"images": yes} if yes else {}), **({"edits": edits} if edits else {}), **({"vouched": vouched} if vouched else {}),
                                      **({"layouts": lays} if lays else {})}))
            argv += ["--review", str(rv)]
        whole = slide_level.request(req.get("review"))   # package 67: Make this slide again and Move to appendix, from the slide view
        if whole:
            wf = d.root / "slide_level.json"
            wf.parent.mkdir(parents=True, exist_ok=True)
            wf.write_text(json.dumps(whole))   # ASCII-escaped: a broken character the page sent is read back and refused, never a crash here
            argv += ["--slide-level", str(wf)]
        if req.get("approver") and not until:   # only the deck's picture approver's yes is stamped (images.stamp_review), pictures made here or not
            argv += ["--approver", req["approver"]]
        if not until and req["kind"] != "investor":   # deck-picture-controls: each slot's versions live per document, so a rebuild keeps them
            (d.root / "images").mkdir(parents=True, exist_ok=True)
            argv += ["--pictures-store", str(d.root / "images")]
        prod = inp.get("production") if isinstance(inp.get("production"), dict) else None
        if prod and prod.get("sha256") and req["kind"] != "investor":   # deck-prod-picker: the person's Production file, on every build
            pf = self.production_file(d, prod)
            if pf is None:
                raise Refused(409, "production_missing", "the Production file this deck uses is not on the engine any more: choose it again "
                                                         "under Production pictures (nothing was built)")
            argv += ["--production", str(pf)]
            if prod.get("fetch") is True:   # opt-in; the host allow-list (engine/deck/policy/production_fetch.yaml) still decides
                argv.append("--production-fetch")
            if prod.get("look") is True:
                argv.append("--production-look")
        if req.get("members"):   # the research the deck carries: the same evidence the panel shows
            mf = d.root / "members.json"
            d.root.mkdir(parents=True, exist_ok=True)
            mf.write_text(json.dumps(req["members"], ensure_ascii=False))
            argv += ["--members", str(mf)]
        if req.get("brief_upstream"):   # the brief the deck was spun off from: the build reads its fields (UAT round 4 L2)
            bf = d.root / "brief_upstream.json"
            d.root.mkdir(parents=True, exist_ok=True)
            bf.write_text(json.dumps(req["brief_upstream"], ensure_ascii=False, sort_keys=True))
            argv += ["--brief-upstream", str(bf)]
        if req.get("research_upstream"):   # deck-carry G3: the research's answered questions and its confirm / not-researched lists
            rf = d.root / "research_upstream.json"
            d.root.mkdir(parents=True, exist_ok=True)
            rf.write_text(json.dumps(req["research_upstream"], ensure_ascii=False, sort_keys=True))
            argv += ["--research-upstream", str(rf)]
        if req.get("brand_upstream"):   # the Brand Clan the deck wears: its colours, type and logo dress the deck (acceptance A60)
            bcf = d.root / "brand_upstream.json"
            d.root.mkdir(parents=True, exist_ok=True)
            bcf.write_text(json.dumps(req["brand_upstream"], ensure_ascii=False, sort_keys=True))
            argv += ["--brand-upstream", str(bcf)]
        read: list = []
        names: dict = {}
        argv += doc_args(d.root, req.get("documents") or [], read, names)   # packages 58, 61: each attached file the deck can read is a source (doc:<key>#pN)
        with self.lock:
            d.documents = read   # run.documents: which attached files the deck read, and why not for each it could not
        if req.get("intake_answers"):   # G1/G2 UAT: the person's answers to the intake questions and supply cards feed this build
            af = d.root / "answers.json"
            d.root.mkdir(parents=True, exist_ok=True)
            af.write_text(json.dumps(req["intake_answers"], ensure_ascii=False, sort_keys=True))
            argv += ["--answers", str(af)]
        argv += ["--intake-view", str(d.stages / run_deck.INTAKE_VIEW)]   # G1 UAT: the intake's questions, for data.intake
        argv.append("--clean-export")   # every file the Deck page offers for download is a clean export: no draft tag, bracket or open 'to confirm'
        # (the cloud's web render did this already; a local engine now does too. What still needs a person is on meta.needs_you.)
        # package 54: the review files keep the draft pictures; the client copy carries approved ones only. An investor deck too: its cover
        # can carry a made picture (UAT 2026-12-10: Fenwick Labs, 1 held, and with no client copy the one PowerPoint sent the draft)
        if not until:
            argv += ["--client-copy", str(d.out / CLIENT_DIR)]
        pu = req.get("production_upstream")
        if pu and req["kind"] != "investor" and not (prod and prod.get("sha256")):   # spun off from Production: finals first, pictures by link (an attached file wins)
            d.root.mkdir(parents=True, exist_ok=True)
            pf_up = d.root / "production_upstream.json"
            pf_up.write_text(json.dumps(pu, ensure_ascii=False, sort_keys=True))
            argv += ["--production-upstream", str(pf_up)]
        tu = req.get("territories_upstream")
        if tu and req["kind"] != "investor":   # spun off from Territories: the routes sent are gate 2's territories (a recorded stage c stands)
            d.root.mkdir(parents=True, exist_ok=True)
            tf = d.root / "territories_upstream.json"
            tf.write_text(json.dumps(tu, ensure_ascii=False, sort_keys=True))
            argv += ["--territories-upstream", str(tf)]
        if req.get("fresh"):   # deck-simple-plan: the parts to write fresh instead of reusing the sources
            argv += ["--fresh", ",".join(req["fresh"])]
        ap_id = inp.get("approve_shorten")
        if isinstance(ap_id, str) and ap_id.startswith("apv_"):   # an approval id bound to the shortenable words' hash, never a bare yes
            argv += ["--approve-shorten", ap_id]
        if p.get("agency"):
            argv += ["--agency", str(p["agency"])]
        if until:
            argv += ["--until", until]
        elif not req["render"]:
            argv += ["--until", "deck"]
        if req["mode"] == "live":
            argv.append("--live")
        argv += self.image_args(d, req, until)
        err = io.StringIO()
        restore = self.guard_live(d, req, d.lost) if req["mode"] == "live" else None
        unnote = self.with_notes(gate_edit.take_notes(d.stages)) if req["mode"] == "live" else None   # deck-gate-edits: a retry's note, an own idea
        notes: list = []
        try:
            with capture() as err, prod_picker.use_relay(req.get("production_assets")), self.reading(d, req) as notes:
                return run_deck.main(argv)
        except SystemExit as e:
            # The reason is the exit's own words (run_deck's refusals are SystemExit("refused: ...")); else the engine's last line that is not a
            # WARNING (argparse's error). UAT 2026-12-11 eb13b300: the last line was a --dev WARNING and the real refusal was lost.
            log_engine_tail(d.name, err.getvalue())
            raise Refused(400, "engine_refused", refusal_reason(e, err.getvalue())) from e
        except Exception:
            # The engine's own lines say why a stage failed (a reply cut off at its token cap, a link that errored, a refusal);
            # they were captured and dropped, so "no usable reply" came with no cause (UAT acceptance 2026-12-04 B5).
            log_engine_tail(d.name, err.getvalue())
            raise
        finally:
            self.note_reading(d, notes, names)
            cap = d.cap
            if cap is not None and cap.over and req["mode"] == "live":
                with self.lock:
                    if OVER_CAP not in d.notices:   # one call took the deck past its limit: said on the page, not only in the log
                        d.notices.append(OVER_CAP)
            if unnote:
                unnote()
            if restore:
                restore()

    def reading(self, d: Doc, req: dict):
        """Review A: how run_deck reads the attached documents on this segment: each file's text kept by its content hash under
        ``<data>/<doc>/doc_text`` (read once per document, a scan not paid for again on every run_deck.main), and a paid page read asking the
        cap first and counted in it (live) or in the document's spend ledger (a replay has no cap, but the read was paid)."""
        def check():
            if d.cap is not None:
                d.cap.check()

        def spend(usd, what):
            if d.cap is not None:
                d.cap.add(usd, what)
            else:
                rs.ledger_add(d.root, usd, what)
        return inputs_mod.reading(cache=d.root / "doc_text", check=check, spend=spend)

    def note_reading(self, d: Doc, notes: list, names: dict) -> None:
        """What the reading said of each attached file (cut, left out), in the person's words with the file's own name: on its line in
        run.documents and once in the notices."""
        if not notes:
            return
        with self.lock:
            rows = {x.get("name"): x for x in d.documents if isinstance(x, dict)}
            for n in notes:
                name = names.get(n.get("key")) or n.get("name") or "a document"
                parts = {k: n[k] for k in ("pages", "of", "chars") if n.get(k)}
                line = inputs_mod.doc_note(n.get("kind") or "cut", name, **parts)
                row = rows.get(name)
                if row is not None:
                    if n.get("kind") in ("skipped", "over"):
                        row.update(read=False, why=("it could not be read" if n["kind"] == "skipped"
                                                    else "the documents before it already fill what the deck reads at once"))
                        row.pop("note", None)
                    else:
                        row["note"] = line
                if line not in d.notices:
                    d.notices.append(line)

    @staticmethod
    def with_notes(notes: dict):
        """Live only (deck-gate-edits): each stage named in ``notes`` reads its note after its own prompt, on its first call in this segment.
        Its prompt and schema are untouched; the note is the person's words, never a fact. Returns the undo (None with no notes). Stage b
        reads its note on every call (RT1 22: the insight check's one retry writes the storyline again, and without the note it was written
        without the person's beats, so the beat they had added was gone from the rewrite)."""
        if not notes:
            return None
        from . import stages
        orig, left, owner = stages._call, dict(notes), threading.get_ident()

        def call(stage, user, system):   # documents build side by side: only this run's thread reads its notes
            extra = ((left.get if stage == "b" else left.pop)(stage, "")) if threading.get_ident() == owner else ""
            return orig(stage, user + extra if extra else user, system)
        stages._call = call

        def undo():
            left.clear()   # a wrapper another run wrapped over stays, passing every call through
            if stages._call is call:
                stages._call = orig
        return undo

    def image_args(self, d: Doc, req: dict, until: str | None) -> list[str]:
        """The picture step's flags, on the last segment only. deck-picture-rule (owner decisions 11 and 14): they always go, so the enough-pictures
        check runs on every build against this document's ledger and says what it found. Pictures are made (``auto``: the gap fill within the cap,
        no card) only with NAPKIN_DECK_IMAGES=1, the person's switch on and a Runway key; with images on, a key and the switch off the cards wait
        for a yes (``plan``); anything else is ``off``: nothing is planned, sent or spent. Marks do not gate pictures (owner, 26 Nov 2026:
        Confidential keeps a part out of Napkin's own knowledge only). A person's yes (run.approvals.images, naming a card) is passed as --yes-cost for the card it names; any other
        run only plans (prints the open cards, makes nothing). The cache is keyed by document, never by the inputs; the key is the host's own."""
        if until:
            return []
        root = d.root
        (root / "images").mkdir(parents=True, exist_ok=True)
        can_make = self.s.images and self.s.runway_key
        # The host owns the ledger and the deck id (the document id): --dev is how a caller that owns both says so.
        # deck-picture-controls: the switch on (the default), the gap fill makes the short slots' pictures within the cap with no card
        argv = ["--images", ("auto" if req.get("make_pictures", True) else "plan") if can_make else "off", "--images-cache", str(root / "images"),
                "--dev", "--hosted", "--ledger", str(self.s.data / "ledger.jsonl"), "--deck-id", d.name]
        if req.get("picture_cap_raise"):   # the person's one raise of the cap: the engine records it, or says why not
            cr = root / "cap_raise.json"
            cr.write_text(json.dumps(req["picture_cap_raise"], ensure_ascii=False))
            argv += ["--cap-raise", str(cr)]
        if not can_make:
            return argv
        if req.get("review"):
            rv = root / "review.json"
            rv.write_text(json.dumps(req["review"]))   # ASCII-escaped, as the other review file: a broken character never stops the write
            argv += ["--review", str(rv)]
        plan = rs.read_json(root / "images" / "plan.json") or {}
        for h in plan.get("heroes") or {}:   # every run asks again for the final pictures the last plan was asked for, so the hero card is on a plain run too
            argv += ["--hero", h]
        yes = (req["approvals"].get("images") or {}).get("card")
        if yes:
            kind = next((k for k, c in (plan.get("cards") or {}).items() if c.get("id") == yes), None)
            if kind == "subjects":
                argv[1] = "subjects"
                argv += ["--yes-cost", yes]
            elif kind in ("pictures", "heroes"):
                argv[1] = "live"
                argv += ["--yes-cost", yes]
            else:
                raise Refused(409, "stale_card", "the yes names a picture card that is not open any more: read the card again; nothing was made")
        return argv

    def images_view(self, d: Doc) -> dict | None:
        """run.images {state, cards, spent_usd, cap_usd}: what the app shows (every prompt readable, one button per card). Engine-owned. With the
        gap fill (auto) a card shows only when the switch is off or a hero was asked for; the picture panel reads pictures.json."""
        plan = rs.read_json(d.root / "images" / "plan.json")
        if not self.s.images or not plan:
            return None
        keep = ("id", "usd", "rows", "spent_usd", "cap_usd", "left_usd", "held_back", "optional", "unknown", "over_cap", "prompts", "preview",
                "cap_raised")   # cap_raised: the deck's one raise of its picture limit, in words (decision 14)
        cards = {k: {kk: vv for kk, vv in c.items() if kk in keep} for k, c in (plan.get("cards") or {}).items() if (k == "subjects" or c.get("jobs"))}
        spent = max([c.get("spent_usd", 0) for c in (plan.get("cards") or {}).values()] or [0])
        from visuals import jobs as vjobs   # noqa: PLC0415
        # package 45: the gap fill leaves no card, so the cards alone said $0; the deck's ledger counts stage g, the pictures and failures
        spent = max(spent, vjobs.spent_usd(vjobs.load_manifest(d.root / "images"), vjobs.Ledger(self.s.data / "ledger.jsonl", d.name)))
        return {"state": "card" if cards else "idle", "cards": cards, "spent_usd": spent, "cap_usd": plan.get("cap_usd")}

    def guard_live(self, d: Doc, req: dict, lost: float = 0.0):
        """Live only: every paid model call first asks the cap, and adds what it cost, so a run stops at NAPKIN_DECK_MAX_USD. Runs build side
        by side, so the model call is wrapped once while any live run is going, and the wrapper asks the cap of the run on the calling thread
        (deck stages call the model on the segment's own thread). Returns the undo for this run."""
        from . import stages
        cap = Cap(self.s.max_usd, self.spent_of(d, lost), root=d.root)   # lost: what this segment's failed tries spent (package 03); the ledger: every run's
        _RUN_CAP.cap = d.cap = cap
        if d.expired == d.gen:
            cap.stopped = DEADLINE
        if d.cancelled == d.gen:   # asked to stop between two steps: the next step's first call is refused
            cap.stopped, cap.stopped_kind = STOPPED, "stopped"
        with _GUARD_LOCK:
            if _GUARD["users"] == 0 or stages._call is not _GUARD["wrapper"]:
                orig = stages._call

                def call(stage, user, system):
                    cap = getattr(_RUN_CAP, "cap", None)
                    if cap:
                        try:
                            cap.check()
                        except Refused as e:
                            runlog.event("cost_cap" if e.kind == "cost_cap" else "stopped", stage=stage, kind=e.kind, spent_usd=cap.spent, cap_usd=cap.max_usd)
                            raise
                    part = getattr(stages._PART, "check", None)   # stage d is written in parts (package 19): which one
                    runlog.call_start(stage, part)
                    try:
                        obj, usage = orig(stage, user, system)
                    except Exception as e:   # package 03: a call that failed still spent (bad replies, a repair call): the cap counts it
                        if cap:
                            u = float((getattr(e, "usage", None) or {}).get("usd") or 0)
                            cap.add(u, stage)
                            cap.lost += u
                        runlog.call_failed(stage, e, part)
                        raise
                    if cap:
                        cap.add((usage or {}).get("usd"), stage)   # and checked again: a call past the cap is recorded (cap.over), never silent
                    runlog.call_end(stage, usage, part)
                    return obj, usage
                _GUARD.update(orig=orig, wrapper=call)
                stages._call = call
            _GUARD["users"] += 1

        def restore():
            _RUN_CAP.cap = None
            with self.lock:   # only the cap this segment put there: a segment let go at its deadline must not take a newer segment's cap
                if d.cap is cap:
                    d.cap = None
            with _GUARD_LOCK:
                _GUARD["users"] -= 1
                if _GUARD["users"] == 0:
                    if stages._call is _GUARD["wrapper"]:
                        stages._call = _GUARD["orig"]
                    _GUARD.update(orig=None, wrapper=None)
        return restore

    # -- the run log (package 35): what CloudWatch keeps of a run --
    def picture_mode(self, req: dict, until: str | None) -> tuple[str, str]:
        """What the picture step does on this segment and why, as image_args decides it (the log's words; nothing is decided here)."""
        if until:
            return "none", "not_last_step"
        if not self.s.images:
            return "off", "images_off"
        if not self.s.runway_key:
            return "off", "no_runway_key"
        if ((req.get("approvals") or {}).get("images") or {}).get("card"):
            return "yes", "persons_yes"
        return ("auto", "switch_on") if req.get("make_pictures", True) else ("plan", "switch_off")

    def log_start(self, d: Doc, req: dict, until: str | None, gen: int, waited: float) -> None:
        mode, why = self.picture_mode(req, until)
        live = req["mode"] == "live"
        runlog.event("start", kind=req["kind"], type=picked_type(req["inputs"]), mode=req["mode"], until=until or "end", format=req.get("format"),
                     render=bool(req.get("render")), images=mode, images_why=why, cap_usd=self.s.max_usd if live else None,
                     spent_usd=self.spent_of(d) if live else None, segment=gen, waited_s=round(waited, 1) if waited >= 0.5 else None)

    @staticmethod
    def log_where(d: Doc, e: BaseException) -> dict:
        """Where a failure happened: the engine step (the model call under way, else the stage the error names) and the Build row."""
        r = runlog.current()
        return {"step": getattr(e, "stage", None) or (r.stage if r else None), "row": (d.error or {}).get("stage")}

    @staticmethod
    def log_spent() -> float:
        r = runlog.current()
        return round(r.spent, 4) if r else 0.0

    def log_end(self, d: Doc, req: dict, rep, until: str | None) -> None:
        """A segment's end: on the last segment the pictures, the checks and the needs-you count; always the status, cost and time."""
        rep = rep if isinstance(rep, dict) else {}
        live = req["mode"] == "live"
        if not until:
            self.log_pictures(d, req, rep)
            v = rep.get("validation") or (d.pay or {}).get("validation") or {}
            runlog.event("validation", errors=v.get("errors"), warnings=v.get("warnings"))
            need = ((((d.pay or {}).get("deck") or {}).get("meta") or {}).get("needs_you"))
            runlog.event("needs_you", count=len(need) if isinstance(need, list) else 0)
        runlog.event("end", status=d.state, held=d.held, usd=self.log_spent(), deck_usd=d.cost if live else None, wall_s=runlog.elapsed(),
                     engine_s=rep.get("wall_secs"), skipped=len(rep.get("skipped") or []), withheld=True if rep.get("withheld") else None,
                     slides=rep.get("slides"))

    def log_pictures(self, d: Doc, req: dict, rep: dict) -> None:
        """The picture step's outcome: made, planned (cards wait for a yes), skipped (pictures off) or none, why, and spend against the cap;
        a Runway job that failed or went unknown in this build, with its error (Runway's words, secrets scrubbed by visuals.runway and here)."""
        mode, why = self.picture_mode(req, None)
        im, pics = rep.get("images") or {}, rep.get("pictures") or {}
        # UAT 2026-12-10: 'made' is what the page counts (pictures placed that the deck made); 'sent' the Runway jobs this build sent,
        # one blocked by content moderation included, so the page's '4 made' and the log no longer disagree
        made = pics.get("made") if "made" in pics else im.get("made")
        sent = im.get("made") if im else None
        jobs_ = (rs.read_json(d.root / "images" / "manifest.json") or {}).get("jobs") or {} if im.get("failed") else {}
        moderated = sum(1 for k in im.get("failed") or [] if imagegen.MODERATED.search(str((jobs_.get(k) or {}).get("error") or "")))
        cards = sorted((im.get("cards") or {}).keys())
        outcome = "made" if made or sent else "planned" if cards else "skipped" if mode in ("off", "none") else "none"
        held = im.get("held") if im else pics.get("held")
        runlog.event("pictures", outcome=outcome, mode=im.get("mode") or mode, why=why, said=NO_PICTURE_KEY if why == "no_runway_key" else None,
                     made=made, sent=sent, moderated=moderated or None, cards=cards or None,
                     wanted=pics.get("wanted"), short=pics.get("short"), held=len(held) if isinstance(held, list) else None,
                     refused=len(im.get("refusals") or []) or None, failed=len(im.get("failed") or []) or None,
                     unknown=len(im.get("unknown") or []) or None, spent_usd=im.get("spent_usd", pics.get("spent_usd")),
                     cap_usd=im.get("cap_usd", pics.get("cap_usd")), stopped=im.get("stopped") or im.get("stopped_fill") or pics.get("stopped"))
        for ref, w in sorted((pics.get("why") or {}).items()):   # each picture place with no picture, or one held by the check: why
            runlog.event("picture_missing", slot=ref, why=w)
        bad = list(im.get("failed") or [])[:3] + list(im.get("unknown") or [])[:3]
        if bad:
            jobs = (rs.read_json(d.root / "images" / "manifest.json") or {}).get("jobs") or {}
            for key in bad:
                row = jobs.get(key) or {}
                runlog.event("runway_error", job=key, state=row.get("state"), status=row.get("status"), msg=row.get("error"))

    def fail(self, d: Doc, message: str, retryable: bool, gen: int | None = None, kind: str | None = None) -> None:
        """The run failed (``kind``: cost_cap, stopped or deadline when it is one of those, so the caller can tell them apart)."""
        with self.lock:
            if gen is not None and (d.gen != gen or d.expired == gen):   # an older segment, or one let go at its deadline: not its to say
                return
            cur = d.current or self.guess_step(d) or "load"
            row = rs.STEP_ROW.get(cur, "inputs")
            d.state, d.held, d.pay = "failed", None, None
            d.error = {"stage": row, "message": message, "retryable": retryable}
            if kind in ("cost_cap", "stopped", "deadline"):
                d.error["kind"] = kind
            seg = rest_written(d.folder) if d.folder else None
            if seg:   # Write the rest fresh sends this back (rest_fresh): what this segment and any stopped since the last clean end wrote
                d.error["segment"] = seg
            if STOPPING in d.notices:
                d.notices.remove(STOPPING)

    def write_status(self, d: Doc) -> None:
        try:
            (d.folder or d.root).mkdir(parents=True, exist_ok=True)
            (d.folder / "status.json").write_text(json.dumps({"state": d.state, "held": d.held, "error": d.error, "notices": d.notices}, indent=1))
        except OSError:
            pass
        self.write_current(d)

    def write_current(self, d: Doc) -> None:
        """``<data>/<doc>/current.json``: what a restarted engine needs to serve this document again (see CURRENT). Written whole, then
        moved into place, so a restart mid-write never leaves half a record."""
        if d.folder is None:
            return
        req = d.req or {}
        rec = {"folder": d.folder.name, "out_tag": d.out_tag, "state": d.state, "held": d.held, "error": d.error, "notices": d.notices,
               "summary": d.summary, "pay": d.pay, "images": d.images, "documents": d.documents, "cost": d.cost, "current": d.current,
               "mode": req.get("mode"), "kind": req.get("kind"), "type_stages": req.get("type_stages")}
        try:
            d.root.mkdir(parents=True, exist_ok=True)
            tmp = d.root / (CURRENT + ".tmp")
            tmp.write_text(json.dumps(rec, indent=1, default=str))
            tmp.replace(d.root / CURRENT)
        except OSError:
            pass


def make_handler(server: Server):
    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"
        deck_server = server   # main() asks it to resume what a restart cut

        def log_message(self, fmt, *args):
            sys.stderr.write("deck-server: " + (fmt % args) + "\n")

        def send(self, status: int, body: bytes, ctype: str = "application/json") -> None:
            self.send_response(status)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def json(self, status: int, obj) -> None:
            self.send(status, json.dumps(obj, ensure_ascii=False, default=str).encode())

        def handle_any(self, fn) -> None:
            try:
                fn()
            except Refused as e:
                self.json(e.status, {"error": {"type": e.kind, "message": e.message, **e.extra}})
            except Exception:   # noqa: BLE001
                sys.stderr.write(runlog.redact(traceback.format_exc()))   # scrubbed as a segment's traceback is: no secret, no client text
                self.json(500, {"error": {"type": "server_error", "message": SERVER_ERROR}})

        def do_GET(self):
            path = [unquote(x) for x in urlparse(self.path).path.strip("/").split("/")]

            def go():
                if path == ["status"]:
                    return self.json(200, server.status())
                if len(path) == 2 and path[0] == "run":
                    return self.json(200, server.get(path[1]))
                if len(path) == 3 and path[0] == "file":
                    data, ctype = server.file(path[1], path[2])
                    return self.send(200, data, ctype)
                raise Refused(404, "not_found", "no such route")
            self.handle_any(go)

        def do_POST(self):
            def go():
                route = urlparse(self.path).path.strip("/")
                parts = [unquote(x) for x in route.split("/")]
                if len(parts) == 2 and parts[0] == "cancel":   # POST /cancel/<doc>: stop the running segment at its next safe point
                    return self.json(200, server.cancel(parts[1]))
                if route not in ("run", "production"):
                    raise Refused(404, "not_found", "no such route")
                n = int(self.headers.get("Content-Length") or 0)
                if n > BODY_MAX:
                    raise Refused(413, "too_large", "the body is too large")
                try:
                    body = json.loads(self.rfile.read(n) or b"{}")
                except ValueError as e:
                    raise Refused(400, "bad_request", "the body is not JSON") from e
                if route == "production":
                    return self.json(200, server.production(body))
                self.json(202, server.run(body))
            self.handle_any(go)
    return Handler


def serve(settings: Settings | None = None) -> ThreadingHTTPServer:
    """Build the HTTP server (not started): tests and ``main`` both use it."""
    s = settings or Settings()
    return ThreadingHTTPServer(("127.0.0.1", s.port), make_handler(Server(s)))


def main() -> int:
    s = Settings()
    httpd = serve(s)
    httpd.RequestHandlerClass.deck_server.resume_interrupted()   # package 03: a segment the last engine was running starts again, once
    mode = "live runs allowed" if s.live else "live off"
    sys.stderr.write(f"Deck Maker engine server on http://127.0.0.1:{s.port} ({mode}; replay {'from ' + str(s.replay) if s.replay else 'off'}; cap {s.max_usd:.2f} USD)\n")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
