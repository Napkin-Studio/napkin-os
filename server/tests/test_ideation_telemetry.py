"""The run log record of a run_ideation step (built for Territories, features/territories-telemetry; Ideation's since
features/territories-removal.clan): it equals the ledger, holds no client text, and a cancelled or resumed step is logged honestly with nothing
counted twice. The real middleware and runner, a stand-in model; no paid call."""
import json
import time
from pathlib import Path

import pytest

from test_ideation import FACTS, FINDINGS, IdeaHost, state, step   # noqa: E402
from test_ideation_routes import Held, srv                         # noqa: E402,F401

from territory import runner, spend as sp                          # noqa: E402

from napkin import runlog                                           # noqa: E402
from napkin.territories import job as tjob, telemetry               # noqa: E402

from test_brief import DOC, post                                    # noqa: E402


@pytest.fixture(autouse=True)
def priced(srv, monkeypatch):
    """The stand-in model reports tokens, so the ledger prices each call (a model that reports none costs nothing, which proves nothing)."""
    inner = srv.model_calls

    def call(stage, system, user):
        obj, u = inner(stage, system, user)
        return obj, {**u, "model": "claude-sonnet-4-5", "usd": None, "prompt_tokens": 1500 + len(user) % 50, "completion_tokens": 700, "calls": 1}
    call.calls = inner.calls
    monkeypatch.setattr(tjob, "make_llm", lambda: call)
    return call


@pytest.fixture
def logs(tmp_path):
    runlog.configure(str(tmp_path / "runs"), bodies=True)           # bodies ON: the strictest place to show the record holds none
    yield tmp_path / "runs"
    runlog.configure(None)


def records(d: Path):
    out = []
    for f in sorted(d.rglob("run_ideation-*.jsonl")):
        for line in f.read_text().splitlines():
            r = json.loads(line)
            if r.get("ev") == "note" and r.get("what") == telemetry.WHAT:
                out.append(r)
    return sorted(out, key=lambda r: r["t"])


def ledger_total(tmp_path, doc=DOC):
    return sp.Spend(store=runner.Store.for_doc(doc, tmp_path / "territory").spend_path).total()


def a_route(host):
    return next(t["id"] for t in host.data["territories"] if t["status"] == "live" and t["state"] == "developed")


def test_the_record_equals_the_ledger_and_the_outcome_is_counted(srv, logs, tmp_path):
    host = IdeaHost(state("data"))
    step(srv, host, "more", territory_id=a_route(host), by="Aoife")
    step(srv, host, "rerank_routes", by="Aoife")
    first, second = records(logs)
    assert first["step"] == "more" and second["step"] == "rerank_routes"
    for r in (first, second):
        assert r["spend"]["usd"] > 0 and r["paid_calls"] == sum(b["calls"] for b in r["spend"]["by_provider"].values())
        assert sum(b["usd"] for b in r["spend"]["by_stage"].values()) == pytest.approx(r["spend"]["usd"])
        assert all(s["secs"] is not None for s in r["stages"]) and "error_kind" not in r
    total = ledger_total(tmp_path)
    assert round(first["spend"]["usd"] + second["spend"]["usd"], 6) == total == second["ledger"]["usd"]
    assert second["outcome"]["routes"] > 0 and second["outcome"]["developed"] > 0 and second["outcome"]["greenlit"] == len(host.data["greenlit"])


def test_no_client_text_in_the_record(srv, logs):
    host = IdeaHost(state("data"))
    step(srv, host, "more", territory_id=a_route(host), by="Aoife")
    words = set()

    def walk(x):
        if isinstance(x, str) and len(x) > 12:
            words.add(x)
        elif isinstance(x, dict):
            [walk(v) for v in x.values()]
        elif isinstance(x, list):
            [walk(v) for v in x]
    walk(state("data")["upstream"]), walk(FACTS), walk(FINDINGS), walk(host.data.get("territories")), walk(host.data.get("focus"))
    text = "\n".join(json.dumps(r, ensure_ascii=False) for r in records(logs))
    assert text and not [w for w in words if w in text]
    for r in records(logs):
        assert not set(r) & runlog.STDOUT_DROPS


def test_a_cancelled_step_is_logged_cancelled_and_the_next_counts_only_its_own_calls(srv, logs, tmp_path, monkeypatch, priced):
    held = Held(priced)
    monkeypatch.setattr(tjob, "make_llm", lambda: held)
    host = IdeaHost(state("data"))
    tid = a_route(host)
    st, first = post(srv, "run_ideation", {"step": "more", "territory_id": tid, "by": "Aoife"}, host.clan())
    assert held.entered.wait(10)
    post(srv, "cancel_job", {"job_id": first["job"]["id"]}, host.clan())
    held.go.set()
    for _ in range(200):
        if records(logs):
            break
        time.sleep(0.05)
    monkeypatch.setattr(tjob, "make_llm", lambda: priced)
    step(srv, host, "more", territory_id=tid, by="Aoife")
    a, b = records(logs)
    assert a["state"] == "cancelled" and a["cancelled"] and a["error_kind"] == "stopped"
    assert round(a["spend"]["usd"] + b["spend"]["usd"], 6) == round(ledger_total(tmp_path), 6), "each call on the wire was paid once, in one step"
    assert b["ledger"]["usd"] == ledger_total(tmp_path)


def test_a_cap_stop_and_a_failure_are_logged(srv, logs, monkeypatch):
    monkeypatch.setenv(sp.ENV_CAP, "0.00001")
    host = IdeaHost(state("data"))
    step(srv, host, "more", territory_id=a_route(host), by="Aoife")
    r, = records(logs)
    assert r["cap_stops"] == {"claude": 1} and r["error_kind"] == "cap" and r["paid_calls"] == 0 and r["spend"]["usd"] == 0
    monkeypatch.delenv(sp.ENV_CAP)

    def boom(doc, *a, **kw):
        raise RuntimeError("secret client words")
    monkeypatch.setattr(runner, "more", boom)
    host2 = IdeaHost(state("data"))
    step(srv, host2, "more", territory_id=a_route(host2), by="Aoife")
    last = records(logs)[-1]
    assert last["state"] == "failed" and last["error_kind"] == "failed" and "secret" not in json.dumps(last)


def test_a_quick_move_is_logged_with_no_spend_and_the_report_reads_it(srv, logs, tmp_path):
    d = state("data")
    d["greenlit"], d["sends"] = [], []
    host = IdeaHost(d)
    step(srv, host, "greenlight_route", territory_id=a_route(host), by="Aoife")
    last = records(logs)[-1]
    assert last["step"] == "greenlight_route" and last["spend"]["usd"] == 0 and last["outcome"]["greenlit"] == 1
    out = telemetry.report(logs)
    assert "greenlight_route" in out and "routes/developed/greenlit/sent" in out


def test_a_log_that_cannot_be_written_never_stops_the_run(srv, logs, monkeypatch):
    monkeypatch.setattr(telemetry, "build", lambda *a, **k: 1 / 0)
    host = IdeaHost(state("data"))
    replies = step(srv, host, "more", territory_id=a_route(host), by="Aoife")
    assert replies[-1]["job"]["state"] == "done"
