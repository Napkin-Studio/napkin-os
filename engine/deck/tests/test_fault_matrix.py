"""Fault matrix for the Deck Maker engine: how a build ends when the model path (or the render step) misbehaves.

It is a measuring stick for the reliability packages (03 'calls that survive', 12 'stage checks', 04 UI), not a spec of today's
behaviour. Each test states the DESIRED end state; a test that fails on today's code carries ``xfail(strict=True)`` naming the
package that fixes it, so the suite is green now and the test turns into a failure the moment the behaviour arrives (strict):
whoever lands the fix removes the marker (and the entry in ``XFAIL`` below).

The seam. ``stages._call`` is replaced by a wrapper that serves every healthy stage from the Fernley recording. For the ONE stage
under test it runs the REAL ``stages._call`` (so the real retry, repair and cap logic is exercised) on top of a scripted
``brief_llm._call_link``, the transport underneath ``_json_call``, which raises or returns what the fault says. The run goes
through the real server (``server.Server.run``, the job lifecycle) and the real ``run_deck.main``. No network, no model, no
LibreOffice: the renderers are stubbed exactly as test_fernley_replay does, and the render faults are injected into to_pdf and
pdftoppm.

Faults (the columns of the matrix): http5xx, timeout, cutoff (reply cut off at the output cap), badjson, missing_field (valid
JSON without a required field), refusal, render (to_pdf / pdftoppm fail), cost_cap. Stages (the rows): b and d (required),
insight_judge and red_team (optional). ``blip_*`` tests fire the fault once and then answer well (a retry should survive it).

Run with ``-s`` to print the matrix.
"""
from __future__ import annotations

import copy
import json
import subprocess
import time
from pathlib import Path

import pytest

import brief_llm as L
from deck import run_deck, server, spec, stages

FERN = Path(__file__).parent / "fixtures" / "fernley"
FILES = {"a0": "a0_intake.json", "a": "a_requirements.json", "b": "b_storyline.json", "insight_judge": "insight_judge.json",
         "c": "c_territories.json", "d": "d_idea.json", "e": "e_copy.json", "fit": "fit.json", "red_team": "red_team.json"}
STAGE_FILE = {"b": "b_storyline.json", "d": "d_idea.json", "insight_judge": "insight_judge.json", "red_team": "red_team.json"}
#: the stage whose call comes just before it (the cost-cap fault spends the whole cap there, so the NEXT call is refused)
PREV = {"b": "a", "insight_judge": "b", "d": "c_judge", "red_team": "e"}
REQUIRED, OPTIONAL = ("b", "d"), ("insight_judge", "red_team")
STAGES = REQUIRED + OPTIONAL
#: the stage files each stage needs written before it (kept when it fails)
BEFORE = {"b": ["a_requirements.json"], "d": ["a_requirements.json", "b_storyline.json", "c_territories.json"],
          "insight_judge": ["a_requirements.json", "b_storyline.json"],
          "red_team": ["a_requirements.json", "b_storyline.json", "c_territories.json", "d_idea.json", "fit.json", "e_copy.json"]}
INPUTS = {"prompt": {"text": (FERN / "prompt.txt").read_text().strip(), "client": "Fernley Drinks Ltd (FICTIONAL)", "project": "Fernley Tea 2027",
                     "agency": ""}, "kind": "agency", "format": "pitch", "deck_type": {"id": "agency_pitch", "by": "person", "at": "t"}}
GATES = {g: {"by": "human:sai", "at": "t", "decision": "approve"} for g in ("storyline", "territories", "idea")}
CAP = 1.0   # NAPKIN_DECK_MAX_USD for these runs; a healthy call costs a cent

# ---- the scripted faults -------------------------------------------------------------------------------------------------------


class APIStatusError(Exception):
    """What an SDK raises for an HTTP 5xx (the engine only sees an exception)."""

    status_code = 503


def _missing(stage: str, obj: dict) -> dict:
    """The recorded reply without the field the stage cannot do without."""
    obj = copy.deepcopy(obj)
    if stage == "b":
        obj["proposition"].pop("line", None)
    elif stage == "d":
        obj.pop("executions", None)
    elif stage == "insight_judge":
        obj.pop("verdicts", None)
    else:
        obj.pop("objections", None)
    return obj


def _raise(exc):
    def f(good, stage):
        raise exc
    return f


#: fault -> what one model call (the transport) answers; a function (good reply as an object, stage) -> raw text, or raises
FAULTS = {
    "http5xx": _raise(APIStatusError("Error code: 503 - service unavailable")),
    "timeout": _raise(TimeoutError("Request timed out.")),
    "cutoff": _raise(L._Truncated("reply hit the output cap")),
    "badjson": lambda good, stage: '{"stage": "oops", "executions": [ {"id": }',
    "missing_field": lambda good, stage: json.dumps(_missing(stage, good)),
    "refusal": _raise(L._Refused("the model declined to answer (stop_reason refusal)")),
}


class Rig:
    """One scripted run: which stage is under fault, what the fault is, and a record of what the engine asked."""

    def __init__(self, tmp_path, monkeypatch, fault: str | None = None, stage: str | None = None, once: bool = False, render: bool = False):
        self.fault, self.stage, self.once, self.render = fault, stage, once, render
        self.asked: list[str] = []      # every stage the engine asked the model for, in order (retries inside one stage are not shown)
        self.links = 0                  # transport calls made for the stage under fault (the engine's own retries)
        monkeypatch.setattr(spec, "RECIPES", True)
        monkeypatch.setattr(spec, "LOOK_V3", True)
        real_call = stages._call
        self.real_call = real_call
        monkeypatch.setattr(stages, "_call", self._call)
        monkeypatch.setattr(L, "_call_link", self._link)
        monkeypatch.setattr(L, "_LINK_COOLDOWN", {})
        for mod in (run_deck.render_pptx, run_deck.render_web):
            monkeypatch.setattr(mod, "render", lambda *a, **k: None)
        monkeypatch.setattr(run_deck, "_soffice", lambda: "soffice")
        monkeypatch.setattr(run_deck, "to_pdf", lambda *a, **k: None)
        monkeypatch.setattr(run_deck.subprocess, "run", lambda *a, **k: None)
        monkeypatch.setattr(server.shutil, "which", lambda name, *a, **k: "/usr/bin/" + name)
        self.s = server.Server(server.Settings({"NAPKIN_DECK_DATA": str(tmp_path / "runs"), "NAPKIN_DECK_LIVE": "1", "NAPKIN_DECK_MAX_USD": str(CAP),
                                                "NAPKIN_DECK_PORT": "0"}))
        self.mp = monkeypatch

    # -- the model seam --
    @staticmethod
    def good(stage: str) -> dict:
        if stage == "v":   # stage v (the graphics choice, 10 Dec 2026) has no Fernley recording: a healthy reply that changes no slide
            return {"stage": "v", "slides": []}
        key ="c_territories.json" if stage == "c_judge" else FILES.get(stage, "x")
        obj = json.loads((FERN / "stages" / key).read_text())
        return obj["ranking"] if stage == "c_judge" else obj

    def _call(self, stage, user, system):
        self.asked.append(stage)
        if stage == self.stage and self.fault != "cost_cap":
            self.links_for_call = 0
            return self.real_call(stage, user, system)   # the real retry / repair logic, over the scripted transport
        usd = CAP if (self.fault == "cost_cap" and PREV.get(self.stage) == stage) else 0.01
        return self.good(stage), {"usd": usd, "calls": 1, "model": "stub"}

    def _link(self, provider, model, user, system=None, max_tokens=None, json_mode=False, schema=None):
        stage = next((s for s, m in stages.MODELS.items() if m == model and s == self.stage), self.stage)
        self.links += 1
        good = self.good(stage)
        if self.once and self.links > 1:
            return json.dumps(good)
        if system and system.startswith("You repair a reply"):
            return json.dumps(good) if self.fault == "missing_field" else "not json at all"
        return FAULTS[self.fault](good, stage)

    # -- the job --
    def go(self, render=False, timeout=60):
        """Press Build the way the page does: each gate is approved in turn, until the run is done or failed."""
        v, given = None, {}
        for gate in (None, "storyline", "territories", "idea"):
            if gate:
                given[gate] = GATES[gate]
            try:
                self.s.run({"doc": "doc1", "inputs": INPUTS, "approvals": dict(given), "mode": "live", "render": render})
            except server.Refused as e:   # refused before the segment starts (the cap is already spent by what the earlier segments wrote)
                return {"state": "refused", "error": {"retryable": e.kind != "cost_cap", "message": e.message, "kind": e.kind}}
            end = time.time() + timeout
            while self.s.docs["doc1"].running() and time.time() < end:
                time.sleep(0.02)
            v = self.s.view(self.s.docs["doc1"])
            if v["state"] != "gate":
                break
        return v

    @property
    def doc(self):
        return self.s.docs["doc1"]

    def stage_files(self) -> set[str]:
        return {p.name for p in self.doc.stages.glob("*.json")}

    def report(self) -> dict:
        p = self.doc.out / "report.json"
        return json.loads(p.read_text()) if p.exists() else {}

    def has_deck(self) -> bool:
        return (self.doc.out / "deck.json").exists()


@pytest.fixture
def rig(tmp_path, monkeypatch):
    def make(**kw):
        return Rig(tmp_path, monkeypatch, **kw)
    return make


# ---- what is desired, once, so every cell says the same thing -----------------------------------------------------------------------


def assert_failed_but_not_lost(r: Rig, v: dict, stage: str, retryable: bool = True) -> None:
    """A required stage that cannot be had: a failed run the person can retry (or, for a cost cap, cannot), with the stages written so far
    kept, the stage itself NOT written as if it had worked, and no deck made up from what is missing."""
    assert v["state"] == "failed", f"the run ended {v['state']}"
    assert v["error"]["retryable"] is retryable, v["error"]
    assert v["error"].get("message"), "a failed run says why"
    files = r.stage_files()
    assert set(BEFORE[stage]) <= files, f"stage files lost: {set(BEFORE[stage]) - files}"
    assert STAGE_FILE[stage] not in files, f"{STAGE_FILE[stage]} was written although the stage failed"
    assert not r.has_deck(), "a deck.json was fabricated from a failed required stage"


def assert_skipped_not_failed(r: Rig, v: dict, stage: str) -> None:
    """An optional stage that cannot be had: the deck is built, the step is recorded as skipped, nothing is written as a good stage."""
    assert v["state"] == "done", f"an optional step ended the build as {v['state']}: {(v.get('error') or {}).get('message')}"
    assert r.has_deck()
    row = (r.report().get("stages") or {}).get(stage) or {}
    assert str(row.get("source", "")).startswith("skipped"), f"no skipped line for {stage}: {row}"
    assert STAGE_FILE[stage] not in r.stage_files(), f"{STAGE_FILE[stage]} cached from a failed call"


# ---- XFAIL table: (fault, stage) -> the package that fixes it. Everything not listed passes today. ---------------------------------
P3 = "package 03 (calls that survive): an optional step that fails must finish as a visible skipped line, and a blip must be retried"
XFAIL: dict[tuple[str, str], str] = {}   # package 12 landed: a reply missing a required field is asked again once, then refused, never cached
XFAIL_BLIP: dict[tuple[str, str], str] = {}   # package 03 landed: a 5xx or a timeout gets its retry on the same model
XFAIL_RENDER: dict[str, str] = {}


def _marks(table, key):
    pkg = table.get(key)
    return [pytest.mark.xfail(strict=True, reason=pkg)] if pkg else []


def _params(faults, table):
    return [pytest.param(f, s, id=f"{f}-{s}", marks=_marks(table, (f, s))) for f in faults for s in STAGES]


# ---- the harness itself is sound ---------------------------------------------------------------------------------------------------


def test_the_stub_run_with_no_fault_builds_a_deck(rig):
    r = rig()
    v = r.go()
    assert v["state"] == "done", (v.get("error"), r.asked)
    assert r.has_deck() and {"b", "d", "insight_judge", "red_team"} <= set(r.asked)
    assert all(f in r.stage_files() for f in STAGE_FILE.values())


# ---- the fault never takes the stage away for good: persistent fault (every call at the stage fails) -----------------------------


@pytest.mark.parametrize("fault,stage", _params(("http5xx", "timeout", "cutoff", "badjson", "refusal"), XFAIL))
def test_persistent_fault(rig, fault, stage):
    r = rig(fault=fault, stage=stage)
    v = r.go()
    if stage in REQUIRED:
        assert_failed_but_not_lost(r, v, stage)
    else:
        assert_skipped_not_failed(r, v, stage)


@pytest.mark.parametrize("fault,stage", _params(("missing_field",), XFAIL))
def test_missing_field_is_not_cached_as_a_good_stage(rig, fault, stage):
    r = rig(fault=fault, stage=stage)
    v = r.go()
    if stage in REQUIRED:
        assert_failed_but_not_lost(r, v, stage)
    else:
        assert_skipped_not_failed(r, v, stage)


@pytest.mark.parametrize("fault,stage", _params(("cost_cap",), XFAIL))
def test_cost_cap_is_reported_as_not_retryable(rig, fault, stage):
    r = rig(fault=fault, stage=stage)
    v = r.go()
    assert v["state"] in ("failed", "refused"), f"the run ended {v['state']}"   # refused: the cap was already spent when Build was pressed
    assert v["error"]["retryable"] is False, v["error"]
    assert "spending limit" in v["error"]["message"].lower() and "NAPKIN_DECK" not in v["error"]["message"]
    assert v["error"].get("kind") == "cost_cap" or v["state"] == "refused"
    assert set(BEFORE[stage]) - {"fit.json", "e_copy.json"} <= r.stage_files() or stage == "red_team", "written stages were dropped"
    assert STAGE_FILE[stage] not in r.stage_files()
    assert not r.has_deck() or stage == "red_team"


# ---- a single blip (the fault fires once, the next call is good): a call that survives -----------------------------------------------


@pytest.mark.parametrize("fault,stage", _params(("http5xx", "timeout", "cutoff", "badjson"), XFAIL_BLIP))
def test_one_blip_is_survived(rig, fault, stage):
    r = rig(fault=fault, stage=stage, once=True)
    v = r.go()
    assert v["state"] == "done", f"one {fault} at stage {stage} ended the run as {v['state']}: {(v.get('error') or {}).get('message')}"
    assert STAGE_FILE[stage] in r.stage_files()


# ---- render failure --------------------------------------------------------------------------------------------------------------


def _render_fault(mp, how: str) -> None:
    if how == "to_pdf":
        def to_pdf(*a, **k):
            raise subprocess.CalledProcessError(1, "soffice")
        mp.setattr(run_deck, "to_pdf", to_pdf)
    elif how == "to_pdf_timeout":
        def slow(*a, **k):
            raise subprocess.TimeoutExpired("soffice", 180)
        mp.setattr(run_deck, "to_pdf", slow)
    else:
        def run(cmd, *a, **k):
            if cmd and cmd[0] == "pdftoppm":
                raise subprocess.CalledProcessError(1, "pdftoppm")
        mp.setattr(run_deck.subprocess, "run", run)


RENDER_HOW = ("to_pdf", "to_pdf_timeout", "pdftoppm")


@pytest.mark.parametrize("how", [pytest.param(h, id=h, marks=_marks(XFAIL_RENDER, h)) for h in RENDER_HOW])
def test_render_failure_keeps_the_work_for_a_render_only_retry(rig, how):
    r = rig()
    _render_fault(r.mp, how)
    v = r.go(render=True)
    assert v["state"] == "failed" and v["error"]["retryable"] is True, v.get("error")
    assert all(f in r.stage_files() for f in STAGE_FILE.values()), "stage files lost to a render failure"
    assert r.has_deck(), "the built deck.json was dropped by a render failure"
    assert r.report(), "no report.json: the run cannot say what it did"
    asked = len(r.asked)
    r.mp.setattr(run_deck, "to_pdf", lambda *a, **k: None)   # the renderer is back
    r.mp.setattr(run_deck.subprocess, "run", lambda *a, **k: None)
    r.go(render=True)
    assert len(r.asked) == asked, f"a render-only retry asked the model again: {r.asked[asked:]}"


# ---- the printed matrix ---------------------------------------------------------------------------------------------------------


def matrix() -> str:
    cols = ["http5xx", "timeout", "cutoff", "badjson", "missing_field", "refusal", "cost_cap"]
    rows = []
    for s in STAGES:
        cells = []
        for f in cols:
            t = XFAIL_BLIP if False else XFAIL
            cells.append(("xfail " + t[(f, s)].split()[1]) if (f, s) in t else "pass")
        rows.append(f"{s:<14}" + "".join(f"{c:<12}" for c in cells))
    blip = [f"{s:<14}" + "".join(f"{('xfail ' + XFAIL_BLIP[(f, s)].split()[1]) if (f, s) in XFAIL_BLIP else 'pass':<12}" for f in cols[:4]) for s in STAGES]
    render = "render: " + ", ".join(f"{h}={'xfail ' + XFAIL_RENDER[h].split()[1] if h in XFAIL_RENDER else 'pass'}" for h in RENDER_HOW)
    head = f"{'persistent':<14}" + "".join(f"{c:<12}" for c in cols)
    head2 = f"{'one blip':<14}" + "".join(f"{c:<12}" for c in cols[:4])
    total = len(STAGES) * len(cols) + len(STAGES) * 4 + len(RENDER_HOW)
    bad = len(XFAIL) + len(XFAIL_BLIP) + len(XFAIL_RENDER)
    return "\n".join(["", "Deck fault matrix (desired end state; xfail <n> = fixed by package <n>)", head, *rows, head2, *blip, render,
                      f"{total - bad} pass today, {bad} xfail, {total} cells"])


def test_print_the_matrix():
    out = matrix()
    print(out)
    assert "cells" in out
