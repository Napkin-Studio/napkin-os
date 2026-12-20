"""territories-engine-server (the in-process runner, now Ideation's): the store, resume-not-repay, cancel, timeouts, one step per document,
failures in words, Bedrock. Run from engine/: ``PYTHONPATH=. python -m pytest -q territory/tests/test_runner.py`` (needs jsonschema). No real
model is called: a stand-in model answers every stage, through the same ``_Session`` (Spend.wrap, the store, the lock) the middleware's
run_ideation steps use (LESSONS 11). Territories' own run (Pick, Explore, steer, undo) was removed with Territories
(features/territories-removal.clan).

``Counting`` and ``all_outputs`` are shared with the middleware's tests (server/tests/test_ideation.py)."""
from __future__ import annotations

import copy
import json
import re
import sys
import threading
import time
import types
from pathlib import Path

import pytest

pytest.importorskip("jsonschema")

from test_routes import FACTS, FINDINGS, PIN, VERIFIED, outputs as route_outputs  # noqa: E402
from test_world import fake as world_fake  # noqa: E402
from territory import contract, gates, runner, spend as sp  # noqa: E402
from territory.llm import STAGE_MODEL, FakeLLM  # noqa: E402

WORDS_BAD = re.compile(r"(blocked_by|derived_resolution|rests_on|_id\b|None\b|null\b|\bfield\b|Traceback|Error\(|\$\d|\busd\b)", re.I)
UPSTREAM = {"upstream": contract.example("data")["upstream"], "board": {}}


def insights_out(u):
    return {"insights": [
        {"kind": "tension", "text": "They want the break to start sooner, but the drive makes them work for it first.", "cites": [VERIFIED, "brief:audience"]},
        {"kind": "truth", "text": "Sitting down on a train is the first minute of the weekend.", "cites": [PIN]},
        {"kind": "provocation", "text": "What if the platform was the first room of the holiday?", "cites": []}]}


def all_outputs(**over):
    o = {"insights": insights_out, **route_outputs(), **world_fake().outputs}
    o.update(over)
    return o


class Counting:
    """The stand-in model that every stage calls through, counting what it was ASKED (a paid call), keyed like Spend keys it."""

    def __init__(self, outs=None, hook=None):
        self.fake = FakeLLM(outs or all_outputs())
        self.keys, self.hook, self.lock = [], hook, threading.Lock()

    def __call__(self, stage, system, user):
        with self.lock:
            self.keys.append(sp.call_key(stage, system, user))
        if self.hook:
            self.hook(stage)
        return self.fake(stage, system, user)

    @property
    def calls(self):
        return self.fake.calls


def store_in(tmp_path, name="d1"):
    return runner.Store.for_doc(name, tmp_path)


def developed():
    """The finished session at its greenlight: every campaign developed, what rerank, more and push work on."""
    d = copy.deepcopy(contract.example("data"))
    d.update(greenlit=[], sends=[], asks=[])
    return d


def rerank(inner, store, doc=None, **kw):
    return runner.rerank(doc or developed(), "Shrey", llm=inner, store=store, facts=FACTS, findings=FINDINGS, **kw)


def find_insights(inner, store, doc=None, facts=FACTS, cancel=None, cap_usd=None):
    """The insights segment as run_ideation's ``insights`` step runs it: the document's lock, a session, ``_insights_stage``."""
    session = runner._Session(store, inner, cancel=cancel, cap_usd=cap_usd, doc_id="d1", on_line=None)
    d = runner._insights_stage(session, runner.prepare(doc or UPSTREAM), facts, FINDINGS, None, None, None, "")
    return d, session


def plain(*texts):
    for t in texts:
        assert t and not WORDS_BAD.search(t), t


# ---------------------------------------------------------------- the document a step starts from


def test_prepare_fills_a_spun_off_board_from_ideations_seed():
    d = runner.prepare({"upstream": UPSTREAM["upstream"]})
    seed = json.loads((contract.IDEATION_TEMPLATE / "seed.json").read_text())
    assert set(seed) <= set(d) and d["board"] == seed["board"] and d["run"]["approvals"] == {} and d["run"]["decisions"] == []
    assert "expeditions" not in d and "actions" not in d and "journey" not in d
    first = runner.prepare({"board": {"ideas": {"id_0a1b2c": {"text": "x", "kind": "idea", "by": "person", "state": "live", "at": "2026-12-05T10:00:00Z"}}}})
    assert set(first["board"]) >= {"ideas", "themes", "people"} and list(first["board"]["ideas"]) == ["id_0a1b2c"]


def test_prepare_names_the_board_for_what_it_was_made_from():
    """features/campaign-name-exports.clan: a spun-off board takes its brief's project name (or its research's working name), not the seed's
    "Ideation", which named every board's files; a title a person or an earlier run gave it stays."""
    brief = {"project_name": "To confirm: Glenmore 12 relaunch (working name)", "audience": "Whiskey drinkers", "objectives": {"commercial": "Relaunch it"}}
    research = {"campaign": {"name": {"value": "Weekend push", "origin": "proposed"}}}
    assert runner.prepare({"upstream": {"b1": brief}})["title"] == "Glenmore 12 relaunch"
    assert runner.prepare({"upstream": {"r1": research}})["title"] == "Weekend push"
    assert runner.prepare({"title": "Ideation", "upstream": {"b1": brief, "r1": research}})["title"] == "Glenmore 12 relaunch"
    assert runner.prepare({"title": "Our board", "upstream": {"b1": brief}})["title"] == "Our board"
    assert runner.prepare({"board": {}})["title"] == "Ideation", "nothing names it: the seed's"
    assert contract.check(runner.prepare({"upstream": UPSTREAM["upstream"]})) == []


# ---------------------------------------------------------------- the insights segment


def test_the_insights_are_one_call_and_a_valid_document(tmp_path):
    m = Counting()
    d, _ = find_insights(m, store_in(tmp_path))
    assert m.calls == ["insights"] and not (d["run"].get("error"))
    assert [i["ticked"] for i in d["focus"]["insights"]].count(True) >= 1
    assert contract.check(d, facts=FACTS, findings=FINDINGS) == []


def _bulk(n):
    """The carried pins plus ``n`` more, as a big research would carry them (acceptance A12: 89 pins broke the Pick at 80)."""
    rows = FACTS["facts"]
    return {**FACTS, "facts": rows + [{**rows[0], "id": f"f_BULK{i:05d}"} for i in range(n)]}


@pytest.mark.parametrize("extra", [90, 300])
def test_a_big_research_keeps_every_source_in_play(tmp_path, extra):
    """Every brief field, pin and finding a campaign may quote is in the sources, nothing dropped (owner rule: a hand-off carries the full
    upstream), and the document passes the app's own schema and rules."""
    facts = _bulk(extra)
    d, _ = find_insights(Counting(), store_in(tmp_path), facts=facts)
    assert d["run"].get("error") is None, d["run"].get("error")
    srcs = d["focus"]["sources"]
    assert {f["id"] for f in facts["facts"]} <= {s["id"] for s in srcs} and all(s["in_play"] for s in srcs)
    assert len(srcs) > 80 and len(srcs) <= contract.limit("focus", "sources")
    assert contract.check(d, facts=facts, findings=FINDINGS) == []


def test_a_model_failure_is_a_retryable_error_in_words(tmp_path):
    def boom(u):
        raise RuntimeError("HTTP 529 overloaded trace at line 4")
    d, _ = find_insights(Counting(all_outputs(insights=boom)), store_in(tmp_path))
    assert d["run"]["state"] == "failed" and d["run"]["error"]["retryable"]
    plain(d["run"]["error"]["message"])
    assert "529" not in d["run"]["error"]["message"] and "line 4" not in d["run"]["error"]["message"]
    assert contract.problems(d) == []


def test_nothing_carried_is_a_plain_refusal_not_made_up_insights(tmp_path):
    m = Counting()
    session = runner._Session(store_in(tmp_path), m, cancel=None, cap_usd=None, doc_id="d1", on_line=None)
    d = runner._insights_stage(session, runner.prepare({"board": {}}), None, None, None, None, None, "")
    assert m.calls == [] and d["run"]["state"] == "failed" and not d["run"]["error"]["retryable"]
    plain(d["run"]["error"]["message"])


# ---------------------------------------------------------------- resume, never repay (LESSONS 13)


def test_a_step_asked_again_reads_the_record_and_pays_nothing(tmp_path):
    st = store_in(tmp_path)
    first = Counting()
    res = rerank(first, st)
    assert first.calls == ["judge"] and not res.refusals
    paid = {line["key"] for line in json.loads(st.spend_path.read_text())["lines"]}
    second = Counting()
    again = rerank(second, st)
    assert second.calls == [] and again.doc["territories"] == res.doc["territories"]
    lines = json.loads(st.spend_path.read_text())["lines"]
    assert {line["key"] for line in lines} == paid and len({line["key"] for line in lines}) == len(lines)     # none was paid twice


def test_a_failed_step_is_words_and_the_retry_pays_once(tmp_path):
    st = store_in(tmp_path)
    boom = {"on": True}

    def bad_judge(u):
        if boom["on"]:
            raise RuntimeError("provider unavailable")
        return all_outputs()["judge"](u)
    res = rerank(Counting(all_outputs(judge=bad_judge)), st)
    assert len(res.refusals) == 1 and "Nothing was changed" in res.refusals[0] and res.doc == developed()
    plain(*res.refusals)
    boom["on"] = False
    second = Counting(all_outputs(judge=bad_judge))
    done = rerank(second, st)
    assert second.calls == ["judge"] and not done.refusals


# ---------------------------------------------------------------- cancel, timeout, lock


def test_cancel_before_the_step_makes_no_call_and_says_so(tmp_path):
    ev = threading.Event()
    ev.set()
    m = Counting()
    res = rerank(m, store_in(tmp_path), cancel=ev)
    assert m.calls == [] and res.stopped and len(res.refusals) == 1 and "Nothing was changed" in res.refusals[0]
    plain(*res.refusals)


def test_the_timeout_comes_from_measured_latency(tmp_path, monkeypatch):
    st = store_in(tmp_path)
    monkeypatch.delenv(runner.ENV_TIMEOUT, raising=False)
    assert st.timeout_for("world") == runner.DEFAULT_TIMEOUT        # nothing measured: the stated default
    st.note_latency("world", 100.0)
    st.note_latency("world", 40.0)
    assert st.timeout_for("world") == runner.TIMEOUT_MULT * 100.0
    st.note_latency("judge", 1.0)
    assert st.timeout_for("judge") == runner.TIMEOUT_FLOOR          # never below the floor
    st.note_latency("sort", 5000.0)
    assert st.timeout_for("sort") == runner.TIMEOUT_CAP             # never above the cap
    assert st.timeout_for("board_seed") == runner.DEFAULT_TIMEOUT   # per stage, not shared
    monkeypatch.setenv(runner.ENV_TIMEOUT, "45")
    assert st.timeout_for("board_seed") == 45.0


def test_latency_is_measured_from_calls_and_kept_across_runs(tmp_path):
    st = store_in(tmp_path)
    rerank(Counting(), st)
    assert "judge" in st.latency() and st.latency()["judge"][0] >= 0
    again = runner.Store(st.dir)                                    # a new process reads the same folder
    assert "judge" in again.latency()


def test_a_slow_call_times_out_in_words_and_its_late_answer_is_not_repaid(tmp_path, monkeypatch):
    st = store_in(tmp_path)
    monkeypatch.setattr(runner, "TIMEOUT_FLOOR", 0.05)
    st.note_latency("judge", 0.01)                                  # measured fast: the timeout is the (patched) floor
    gate = threading.Event()
    calls = []

    def slow(u):
        calls.append(1)
        gate.wait(2)
        return all_outputs()["judge"](u)
    res = rerank(Counting(all_outputs(judge=slow)), st)
    assert res.refusals and not res.busy
    plain(*res.refusals)
    gate.set()
    time.sleep(0.2)                                                 # the late answer lands in the store
    res2 = rerank(Counting(all_outputs(judge=slow)), st)
    assert not res2.refusals and len(calls) == 1                    # read, not bought again


def test_one_step_per_document(tmp_path):
    st = store_in(tmp_path)
    inside, release = threading.Event(), threading.Event()

    def hold(stage):
        inside.set()
        release.wait(5)
    out = {}
    t = threading.Thread(target=lambda: out.update(r=rerank(Counting(hook=hold), st)))
    t.start()
    assert inside.wait(5)
    m2 = Counting()
    res = rerank(m2, st)
    release.set()
    t.join(10)
    assert res.busy and m2.calls == [] and res.refusals == [runner.BUSY_WORDS]
    assert not out["r"].busy and not out["r"].refusals
    assert not rerank(Counting(), st).busy                          # the lock is released


def test_the_cap_stops_the_step_in_words_before_a_paid_call(tmp_path):
    m = Counting()
    res = rerank(m, store_in(tmp_path), cap_usd=0.0001)
    assert m.calls == [] and res.refusals and "limit" in res.refusals[0]
    plain(*res.refusals)


# ---------------------------------------------------------------- a campaign's moves on the same store


def test_rerank_goes_through_the_same_store_and_lock(tmp_path):
    st = store_in(tmp_path)
    m = Counting()
    out = rerank(m, st)
    assert not out.busy and out.refusals == [] and out.info["calls"] == {"judge": 1} and contract.problems(out.doc) == []
    assert runner.rerank(developed(), "", llm=m, store=st).refusals


def test_more_and_push_go_through_the_same_store_and_lock(tmp_path):
    st = store_in(tmp_path)
    m = Counting()
    more = runner.more(developed(), "t_started", "Shrey", llm=m, store=st, facts=FACTS, findings=FINDINGS)
    assert not more.busy and more.refusals == [] and m.calls == ["world_more"] and contract.problems(more.doc) == []
    m2 = Counting()
    push = runner.push(developed(), "t_started", "Shrey", llm=m2, store=st, facts=FACTS, findings=FINDINGS)
    assert not push.busy and push.refusals == [] and "world" in m2.calls and set(m2.calls) <= set(STAGE_MODEL)
    assert runner.more(developed(), "t_nope", "Shrey", llm=Counting(), store=st).refusals


def test_the_result_carries_what_the_run_log_needs(tmp_path):
    """The calls the cap refused and the calls that paid nothing (features/territories-telemetry)."""
    store = store_in(tmp_path, "tele")
    res = rerank(Counting(), store)
    assert res.info["cap_stops"] == [] and res.info["reused"] == 0
    again = rerank(Counting(), store)                               # the same document again: every call is read from the record
    assert again.info["reused"] >= 1 and again.spent_usd == res.spent_usd
    capped = rerank(Counting(), store_in(tmp_path, "tele2"), cap_usd=0.0001)
    assert capped.info["cap_stops"] == ["claude"]


# ---------------------------------------------------------------- Bedrock, and no deck package (LESSONS 2, 3)


def test_territory_runs_without_the_deck_package():
    """The middleware image carries engine/territory and brief_llm.py, not engine/deck: nothing the runner loads may reach for it."""
    import subprocess
    code = ("import sys; sys.modules['deck'] = None; import territory.runner, territory.llm, territory.gates, territory.routes, territory.world, "
            "territory.board, territory.insights, territory.spend, territory.contract, territory.carried; print('ok')")
    out = subprocess.run([sys.executable, "-c", code], cwd=Path(runner.__file__).resolve().parents[1], capture_output=True, text=True,
                         env={**__import__("os").environ, "PYTHONPATH": "."})
    assert out.stdout.strip() == "ok", out.stderr[-600:]


def test_live_llm_reaches_claude_on_bedrock_with_the_mapped_id(monkeypatch):
    sys.path.insert(0, str(Path(runner.__file__).resolve().parents[1]))
    import brief_llm as L
    from territory.llm import LiveLLM
    made, sent = [], []

    class Messages:
        def create(self, **kw):
            sent.append(kw)
            return types.SimpleNamespace(content=[types.SimpleNamespace(type="text", text='{"ok": true}')],
                                         usage=types.SimpleNamespace(input_tokens=11, output_tokens=7), stop_reason="end_turn")

    class Anthropic:
        def __init__(self, **kw):
            made.append(("anthropic", kw))
            self.messages = Messages()

    class AnthropicBedrock(Anthropic):
        def __init__(self, **kw):
            super().__init__(**kw)
            made[-1] = ("bedrock", kw)

    monkeypatch.setitem(sys.modules, "anthropic", types.SimpleNamespace(Anthropic=Anthropic, AnthropicBedrock=AnthropicBedrock))
    monkeypatch.setattr(L, "_ANTHROPIC_CLIENTS", {})
    monkeypatch.setenv("NAPKIN_MODEL_API", "bedrock")
    monkeypatch.setenv("NAPKIN_MODEL_REGION", "eu-west-1")
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    obj, usage = LiveLLM(approved=True)("insights", "system", "user")
    assert obj == {"ok": True} and usage["model"] == STAGE_MODEL["insights"]
    assert made and made[0][0] == "bedrock" and made[0][1].get("aws_region") == "eu-west-1"
    assert sent and sent[0]["model"] == L.bedrock_model_id(STAGE_MODEL["insights"]) != STAGE_MODEL["insights"]


def test_live_llm_still_needs_the_yes():
    from territory.llm import LiveLLM
    with pytest.raises(PermissionError):
        LiveLLM()


def test_every_stage_has_a_model_and_a_prompt():
    prompts = Path(runner.__file__).resolve().parent / "prompts"
    for stage in STAGE_MODEL:
        assert (prompts / f"{stage}.md").is_file(), stage


def test_the_refusal_names_a_list_in_words_never_a_list():
    """'The pick has 103 a list' (acceptance A12): every list the schema caps has a name, and one without reads 'entries'."""
    words = contract.LIST_NAME
    for k in ("sources", "finds", "lookups", "asks", "sends", "decisions"):
        assert k in words

    class E:
        absolute_path, validator, validator_value, instance = ["focus", "sources"], "maxItems", 80, list(range(103))
    assert contract._words(E) == "The pick has 103 sources; the most allowed is 80."
    E.absolute_path = ["something_new"]
    assert "has 103 entries;" in contract._words(E)


def test_the_gates_hold_a_step_that_is_not_theirs():
    assert gates.stages_of({}) == gates.BOARD_STAGES
