"""The Set tools, workspace and workflow (features/producer-run-host.clan) over the real Set engine in Node, with a
scripted model: no call is paid for or leaves this machine.

The worker is bundled once from production-tool/set-engine and web/src/set. Without Node or the engine's packages the
tests skip and say why; CI's production-tool job installs both and sets PRODUCER_WORKER_REQUIRED=1, so there they run."""

from __future__ import annotations

import copy
import json
import os
import threading
from pathlib import Path
from types import SimpleNamespace

import pytest

from director.model import AnthropicWire, ModelError
from director.model_routes import Routes
from producer.__main__ import main
from producer.folder import Folder
from producer.limits import Limits
from producer.model import EU_OPUS, PRODUCER_ROUTES, ClaudeTurns, outside_eu
from producer.record import Record, answer
from producer.set import engine as engine_mod
from producer.set.engine import Engine, EngineError
from producer.set.tools import change_input, proposal_of, set_tools
from producer.set.workflow import needs_shown, set_workflow
from producer.set.workspace import BINDINGS, NEEDS, SetWorkspace
from producer.sources import Library, Page, Scope, Source, ToolError
from producer.tools import Ctx, refuse
from producer.workflow import Run

PT = Path(__file__).resolve().parents[2]
FESTIVAL = json.loads((PT / "contracts" / "examples" / "set-plan.festival-v2.json").read_text())
SCOPE = Scope("agency-1", "client-a", "camp-a")


@pytest.fixture(scope="session")
def worker(tmp_path_factory):
    why = None
    if not engine_mod.node():
        why = "Node is not installed"
    elif not (engine_mod.PT / "set-engine" / "node_modules" / "vite").exists():
        why = "production-tool/set-engine has no node_modules (npm ci there)"
    if why:
        if os.environ.get("PRODUCER_WORKER_REQUIRED"):
            pytest.fail(f"the Set worker is required here: {why}")
        pytest.skip(f"the Set worker cannot be built: {why}")
    return engine_mod.bundle(tmp_path_factory.mktemp("worker") / "worker.mjs", fresh=True)


@pytest.fixture
def engine(worker):
    e = Engine(worker)
    yield e
    e.close()


def festival():
    plan = copy.deepcopy(FESTIVAL)
    return {"name": plan["name"], "v": 0, "site": plan["site"], "items": plan["items"]}


STAND_LIST = {"r_site": {"rank": "a0", "what": "Site", "type": "need", "stage": "site", "basis": "stated", "w": 40, "d": 30},
              "r_tent": {"rank": "a1", "what": "Bar tent", "type": "need", "stage": "structures", "basis": "stated", "w": 6, "d": 3}}


# ── the worker ──
def test_the_worker_answers_over_json_lines(engine):
    assert engine.call("version")["engine"] == "set-engine"
    v = engine.call("view", set=festival())
    assert v["site"] == {"w": 300, "d": 220} and any(i["id"] == "main" and i["pinned"] for i in v["items"])
    assert set(engine.call("check", set=festival())["counts"]) == {"error", "warn", "info"}


def test_a_dead_worker_is_started_again(engine):
    engine.call("version")
    engine._proc.kill()
    engine._proc.wait()
    assert engine.call("version")["engine"] == "set-engine" and engine.starts == 2


def test_a_worker_that_hangs_is_stopped(tmp_path):
    hang = tmp_path / "hang.mjs"
    hang.write_text("process.stdin.on('data', () => {})\n")
    e = Engine(hang, timeout=0.5)
    with pytest.raises(EngineError, match="did not answer"):
        e.call("version")
    assert e._proc is None
    e.close()


def test_the_bundle_is_the_runs_fingerprint(worker):
    assert Engine(worker).sha == engine_mod.sha(worker) and len(engine_mod.sha(worker)) == 64


# ── the workspace: each guard refuses the whole change ──
@pytest.fixture
def ws(engine, tmp_path):
    return SetWorkspace(Folder(tmp_path / "run"), engine, festival())


def kept(ws):
    return json.loads(ws.folder.read("set.json"))["set"]


def test_a_pinned_item_moved_is_refused_whole(ws):
    before = kept(ws)
    with pytest.raises(ToolError, match="pinned"):
        ws.effects([{"proposal": {"set": {"main": {"at": [5, -90]}}}}])
    with pytest.raises(ToolError, match="pinned"):
        ws.apply([{"proposal": {"set": {"main": {"at": [5, -90]}}}}], "k1", "0")
    assert kept(ws) == before and ws.version() == "0"


def test_a_change_kept_only_in_part_is_refused_whole(ws):
    before = kept(ws)
    # one good change and one the engine refuses (a pinned item moved): the engine keeps one; the workspace keeps none
    with pytest.raises(ToolError, match="none of it was made"):
        ws.apply([{"proposal": {"set": {"bar": {"at": [60, 82]}, "main": {"at": [1, -90]}}}}], "k1", "0")
    # a site the engine finds already that size, with an add: it would keep only the add
    with pytest.raises(ToolError, match="only part"):
        ws.apply([{"proposal": {"site": {"w": 300}, "add": [{"id": "sign_1", "kind": "sign", "at": [0, 0]}]}}], "k2", "0")
    assert kept(ws) == before


def test_an_edit_against_an_old_version_is_refused(ws):
    ws.apply([{"proposal": {"set": {"bar": {"at": [60, 82]}}}}], "k1", "0")
    assert ws.version() == "1"
    with pytest.raises(ToolError, match="changed after you looked"):
        ws.apply([{"proposal": {"set": {"bar": {"at": [61, 82]}}}}], "k2", "0")
    assert kept(ws)["items"]["bar"]["at"] == [60, 82]


def test_a_change_is_made_once_per_key_and_said_again(ws):
    said = ws.apply([{"proposal": {"set": {"bar": {"at": [60, 82]}}}}], "k1", "0")
    assert ws.apply([{"proposal": {"set": {"bar": {"at": [70, 82]}}}}], "k1", "0") == said == ws.applied("k1")
    assert kept(ws)["items"]["bar"]["at"] == [60, 82] and ws.version() == "1"


def test_a_change_survives_a_new_workspace_over_the_same_folder(ws, engine):
    ws.apply([{"proposal": {"set": {"bar": {"at": [60, 82]}}}}], "k1", "0")
    again = SetWorkspace(ws.folder, engine)
    assert again.applied("k1") and again.set["items"]["bar"]["at"] == [60, 82]


def test_what_a_change_does_is_said_by_the_engine(ws):
    effects = ws.effects([{"proposal": {"set": {"bar": {"at": [60, 82]}, "food": {"pitch": 8}},
                                        "add": [{"id": "sign_1", "kind": "sign", "at": [0, 0]}]}}])
    assert {(e.kind, e.id) for e in effects} == {("move", "bar"), ("move", "food"), ("make", "sign_1")}
    assert ws.version() == "0"


def test_the_approved_needs_are_the_readers_and_locked(ws):
    effects = ws.effects([{"needs": {"put": [{"id": "r_x", "what": "Bar", "type": "need", "stage": "structures", "basis": "stated"}]}}])
    assert [e.part for e in effects] == [NEEDS]
    with pytest.raises(ToolError, match="A person approved the needs"):
        refuse(effects, role="builder", made=set(), approved={NEEDS})
    # binding items to a line is not a change of what was approved
    ws.apply([{"needs": {"put": [{"id": "r_x", "what": "Bar", "type": "need", "stage": "structures", "basis": "stated"}]}}], "k1", "0")
    bind = ws.effects([{"meets": {"r_x": ["bar"]}}])
    assert [e.part for e in bind] == [BINDINGS]
    refuse(bind, role="builder", made=set(), approved={NEEDS})
    with pytest.raises(ToolError, match="not in the set"):
        ws.effects([{"meets": {"r_x": ["nothing_here"]}}])


def test_the_result_is_one_proposal_against_the_start(ws):
    ws.apply([{"proposal": {"set": {"bar": {"at": [60, 82]}}, "add": [{"id": "sign_1", "kind": "sign", "at": [0, 0]}]}}], "k1", "0")
    ws.apply([{"proposal": {"set": {"bar": {"at": [62, 82]}}}}], "k2", "1")
    p = ws.result()["proposal"]
    assert p["base_version"] == 0 and p["set"] == {"bar": {"at": [62, 82]}} and [a["id"] for a in p["add"]] == ["sign_1"]


# ── the tools ──
BRIEF = Source("f1", "brief.txt", "document", (Page("A bar tent 6 x 3 m on a site of 40 x 30 m."),), "agency-1", "client-a", "camp-a", internal=False, from_client=True)


def ctx(view, role="builder"):
    return Ctx(SCOPE, role, "site", "k", Library(SCOPE, [BRIEF]), {}, {}, lambda: copy.deepcopy(view))


def tool(engine, name):
    return next(t for t in set_tools(engine) if t.name == name)


def test_try_change_says_what_would_happen_and_changes_nothing(engine):
    view = festival()
    got = tool(engine, "try_change").run(ctx(view), {"change": [{"item": "main", "fields": {"at": [3, -90]}, "why": "Closer."}]})
    assert got.ops is None and got.data["would_be_made"] is False and got.data["refused"][0]["check"] == "pinned_moved"
    ok = tool(engine, "try_change").run(ctx(view), {"change": [{"item": "bar", "fields": {"at": [60, 82]}, "why": "Out of the flow."}]})
    assert ok.data["would_be_made"] is True and view == festival()


def test_change_set_hands_back_ops_and_writes_nothing(engine):
    got = tool(engine, "change_set").run(ctx(festival()), {"add": [{"id": "t1", "kind": "tent", "at": [0, 0], "w": 6, "d": 3, "why": "The bar."}],
                                                            "meets": [{"line": "r_tent", "items": ["t1"]}]})
    assert got.ops == [{"proposal": {"add": [{"id": "t1", "kind": "tent", "at": [0, 0], "w": 6, "d": 3}], "why": {"t1": "The bar."}}},
                       {"meets": {"r_tent": ["t1"]}}]


def test_write_needs_keeps_the_file_and_page(engine):
    got = tool(engine, "write_needs").run(ctx(festival(), "reader"), {"put": [{"id": "r_tent", "what": "Bar tent", "type": "need",
                                                                                "stage": "structures", "basis": "stated", "w": 6, "d": 3,
                                                                                "file": "f1", "page": 1, "says": "A bar tent 6 x 3 m"}]})
    [line] = got.ops[0]["needs"]["put"]
    assert line["sources"] == [{"name": "brief.txt", "where": "page 1", "says": "A bar tent 6 x 3 m", "file": "f1", "page": 1}]
    with pytest.raises(ToolError, match="has 1 pages"):
        tool(engine, "write_needs").run(ctx(festival(), "reader"), {"put": [{**line, "file": "f1", "page": 2, "sources": None} | {"id": "r_x", "what": "X", "type": "need", "stage": "site", "basis": "stated"}]})


def test_the_change_input_is_closed_and_converts():
    import jsonschema
    jsonschema.Draft202012Validator.check_schema(change_input())
    assert proposal_of({"change": [{"item": "a", "fields": {"w": 3}, "why": "Wider."}], "remove": [{"item": "b", "why": "Not needed."}],
                        "cameras": {"change": [{"camera": "c", "fields": {"fov": 40}}]}}) == {
        "set": {"a": {"w": 3}}, "remove": ["b"], "why": {"a": "Wider.", "b": "Not needed."}, "cameras": {"set": {"c": {"fov": 40}}}}
    with pytest.raises(ToolError):
        proposal_of({})


def test_the_reads_measure_with_the_engine(engine):
    view = {"name": "Stand", "v": 0, "site": {"w": 10, "d": 10}, "items": {}, "requirements": copy.deepcopy(STAND_LIST)}
    o = tool(engine, "set_overview").run(ctx(view), {}).data
    assert o["site_needed"] == {"w": 40, "d": 30} and o["needs"]["missing"] == 1 and o["needs"]["partly"] == 1
    assert tool(engine, "measure_gap").run(ctx(view), {"line": "r_tent"}).data["status"] == "missing"
    assert "stage" in tool(engine, "kit_kinds").run(ctx(view), {}).data["kinds"]
    assert tool(engine, "kit_kinds").run(ctx(view), {"kind": "tent"}).data["kind"] == "tent"


# ── the scripted model ──
def ask(name, why="It is needed for the job.", **args):
    return (name, {**args, "why": why})


class Script:
    def __init__(self, **turns):
        self.turns = {role: list(t) for role, t in turns.items()}
        self.seen, self.messages, self.lock = [], self, threading.Lock()

    def with_options(self, **kw):
        return self

    def create(self, timeout, **request):
        role = request["system"][0]["text"].split(".")[0].removeprefix("You are the ").lower()
        role = "critic" if role.startswith("client") else role
        with self.lock:
            self.seen.append((role, request["model"]))
            n = len(self.seen)
            turn = self.turns[role].pop(0) if self.turns.get(role) else "Done."
        if isinstance(turn, str):
            content, stop = [{"type": "text", "text": turn}], "end_turn"
        else:
            content, stop = [{"type": "tool_use", "id": f"tu_{n}_{i}", "name": t, "input": a} for i, (t, a) in enumerate(turn)], "tool_use"
        return SimpleNamespace(content=content, stop_reason=stop, usage=SimpleNamespace(
            input_tokens=1_000, output_tokens=200, cache_creation_input_tokens=0, cache_read_input_tokens=0))


LINES = [{"id": "r_site", "what": "Site", "type": "need", "stage": "site", "basis": "stated", "w": 40, "d": 30, "file": "f1", "page": 1},
         {"id": "r_tent", "what": "Bar tent", "type": "need", "stage": "structures", "basis": "stated", "w": 6, "d": 3, "file": "f1", "page": 1}]
TENT = {"id": "bar_tent", "kind": "tent", "label": "Bar tent", "at": [5, 5], "w": 6, "d": 3, "why": "The brief asks for it."}


def stand_script():
    return Script(
        reader=[[ask("list_files")], [ask("open_page", file="f1", page=1)], [ask("write_needs", put=LINES)], "The list is written."],
        builder=["Done.",                                           # the site: said done with nothing built; the gate says not
                 [ask("change_set", site={"w": 40, "d": 30})], "The site is 40 by 30.",
                 [ask("change_set", add=[TENT], meets=[{"line": "r_tent", "items": ["bar_tent"]}])], "Built.",
                 [ask("change_set", cameras={"add": [{"id": "wide", "pos": [0, 20, 30], "look": [0, 0, 0], "fov": 50}]})], "Cameras.",
                 [ask("change_set", change=[{"item": "bar_tent", "fields": {"note": "Bar"}, "why": "The client asked."}])], "Mended."],
        checker=[[ask("give_points", points=[])],                  # needs
                 [ask("give_points", points=[{"what": "A second bar would help", "weight": "could"}])],     # structures
                 [ask("give_points", points=[])], [ask("give_points", points=[])]],                       # the end, twice
        critic=[[ask("give_points", points=[])],                                                           # structures
                [ask("give_points", points=[{"what": "Say what the tent is for", "weight": "must"}])],    # the end
                [ask("give_points", points=[])]])


def stand_run(tmp_path, engine, script, **over):
    folder = Folder(tmp_path / "run")
    start = {"name": "Stand", "v": 0, "site": {"w": 10, "d": 10}, "items": {}}
    model = ClaudeTurns(AnthropicWire(script, api="bedrock"), Routes("bedrock", EU_OPUS, source=json.dumps(PRODUCER_ROUTES)))
    ws = SetWorkspace(folder, engine, start)
    run = Run(folder=tmp_path / "run", scope=SCOPE, workflow=set_workflow(engine), tools=set_tools(engine), sources=[BRIEF],
              workspace=ws, model=model, limits=Limits(usd=50, seconds=3_600, turns=200, calls=400), sleep=lambda s: None,
              made_of={"set_engine": engine.sha}, **over)
    return run, ws


def test_the_set_workflow_runs_end_to_end(tmp_path, engine):
    script = stand_script()
    run, ws = stand_run(tmp_path, engine, script)
    out = run.go()
    assert out.status == "waiting" and out.question["part"] == NEEDS
    assert out.question["shows"] == needs_shown(ws.set) and ws.set["requirements"]["r_tent"]["sources"][0]["file"] == "f1"
    answer(run.folder, out.question["key"], by="the owner", yes=True, shown=out.question["digest"])
    out = run.go()
    assert out.status == "done", out
    # the gate was measured by the engine: the Builder's first "Done." did not pass it
    gates = [e for e in Record(run.folder, write=False).events if e["kind"] == "gate" and e["key"].startswith("site/g")]
    assert [g["ok"] for g in gates] == [False, True]
    # ground, inside and people had nothing to build: no model was asked
    whens = {e["key"]: e["works"] for e in Record(run.folder, write=False).events if e["kind"] == "when"}
    assert whens == {"site": True, "ground": False, "structures": True, "inside": False, "people": False, "cameras": True}
    # the Critic's must went back once; the Checker's could went to the person and started no round
    assert [p["what"] for p in out.left] == ["A second bar would help"]
    assert ws.set["items"]["bar_tent"]["note"] == "Bar"
    r = ws.result()
    assert r["proposal"]["site"] == {"w": 40, "d": 30} and [a["id"] for a in r["proposal"]["add"]] == ["bar_tent"]
    assert r["proposal"]["cameras"]["add"][0]["id"] == "wide"
    assert all("file" not in s for line in r["requirements"].values() for s in line["sources"])
    assert {m for _, m in script.seen} == {EU_OPUS}


def test_the_builder_cannot_write_the_list(tmp_path, engine):
    script = stand_script()
    script.turns["builder"].insert(0, [ask("write_needs", put=LINES[:1])])
    run, ws = stand_run(tmp_path, engine, script)
    out = run.go()
    answer(run.folder, out.question["key"], by="the owner", yes=True, shown=out.question["digest"])
    run.go()
    refused = [e for e in Record(run.folder, write=False).events if e["kind"] == "result" and e["tool"] == "write_needs" and e["role"] == "builder"]
    assert refused and not refused[0]["ok"] and "not a tool the Builder may use" in refused[0]["says"]


def test_a_run_never_carries_on_under_another_engine(tmp_path, engine):
    run, _ = stand_run(tmp_path, engine, stand_script())
    run.go()
    other, _ = stand_run(tmp_path, engine, stand_script())
    other.made_of = {"set_engine": "0" * 64}
    with pytest.raises(ValueError, match="changed since this run began"):
        other.go()


# ── models: the EU only ──
def test_only_eu_routes_are_used():
    assert all(r["model"] == EU_OPUS for r in PRODUCER_ROUTES["purposes"].values())
    assert outside_eu("global.anthropic.claude-opus-5-5", "bedrock") and outside_eu("us.anthropic.claude-opus-5-5", "anthropic")
    assert outside_eu("claude-opus-5-5", "bedrock") and not outside_eu(EU_OPUS, "bedrock")
    for model in ("global.anthropic.claude-opus-5-5", "claude-opus-5-5"):
        turns = ClaudeTurns(AnthropicWire(Script(), api="bedrock"), Routes("bedrock", model))
        with pytest.raises(ModelError, match="not an EU route"):
            turns.request("builder", "s", [], [{"role": "user", "content": [{"type": "text", "text": "hi"}]}])


def test_a_run_with_a_global_route_asks_nothing(tmp_path, engine):
    script = stand_script()
    folder = Folder(tmp_path / "run")
    model = ClaudeTurns(AnthropicWire(script, api="bedrock"), Routes("bedrock", "global.anthropic.claude-opus-5-5"))
    run = Run(folder=tmp_path / "run", scope=SCOPE, workflow=set_workflow(engine), tools=set_tools(engine), sources=[BRIEF],
              workspace=SetWorkspace(folder, engine, {"name": "S", "v": 0, "site": {"w": 10, "d": 10}, "items": {}}), model=model,
              limits=Limits(usd=5, seconds=600, turns=10, calls=10), sleep=lambda s: None)
    with pytest.raises(ModelError):
        run.go()
    assert script.seen == []


# ── the command line ──
def test_the_command_line_runs_answers_and_carries_on(tmp_path, engine, capsys):
    src = tmp_path / "sources"
    src.mkdir()
    (src / "brief.txt").write_text("A bar tent 6 x 3 m on a site of 40 x 30 m.")
    (src / "notes.pdf").write_bytes(b"%PDF-1.4")
    plan = tmp_path / "plan.json"
    plan.write_text(json.dumps({"name": "Stand", "version": 0, "site": {"w": 10, "d": 10}, "items": {}}))
    folder = tmp_path / "run"
    wire = AnthropicWire(stand_script(), api="bedrock")
    assert main(["run", "set", str(folder), "--set", str(plan), "--sources", str(src), "--usd", "5"], wire=wire, engine=engine,
                sleep=lambda s: None) == 0
    said = capsys.readouterr().out
    assert "Left out, as they cannot be read here: notes.pdf" in said and "waiting at needs" in said
    saved = json.loads((folder / "run.json").read_text())
    assert saved["limits"] == {"usd": 5.0, "seconds": 2700, "turns": 120, "calls": 400} and saved["margin"] == 0.10
    key = Record(folder, write=False).events[-2]["key"]
    assert main(["answer", str(folder), key]) == 1                   # an approval says yes or no
    assert main(["answer", str(folder), key, "--yes"]) == 0
    assert main(["run", "set", str(folder)], wire=wire, engine=engine, sleep=lambda s: None) == 0
    assert "done" in capsys.readouterr().out and json.loads((folder / "result.json").read_text())["proposal"]["base_version"] == 0
    assert main(["show", str(folder)]) == 0


def test_the_trial_is_priced_above_the_list(tmp_path):
    from producer.set.run import prices
    assert prices(0.10) == {"claude-opus-5-5": {"inputPerMTok": 4.4, "outputPerMTok": 22.0}}
