"""Producer runs on the server (features/producer-run-host.clan), offline: the record in S3 (a fake bucket with S3's
conditional write), the relay's /producer/runs routes with a stub ECS, the sweep's rule for a task that died, and the
run task (`python -m producer serve`) over the real Set engine with a scripted model. Nothing reaches AWS or a model."""

from __future__ import annotations

import json
import time

import pytest
from conftest import Harness
from fake_s3 import FakeS3
from test_producer_set import engine, stand_script, worker  # noqa: F401  (fixtures)

from contracts import Contracts
from director.model import AnthropicWire
from producer import serve as serve_mod
from producer.host import STARTS, marker_of
from producer.record import Record
from producer.runs import Runs, Where
from producer.store import Elsewhere, S3Store

BUCKET = "napkin-test"
WHERE = Where("napkin-hackathon-producer", "napkin-hackathon-producer", ("subnet-a", "subnet-b"), "sg-1")
STATE = "producer-run.schema.json#/$defs/RunState"


class ECS:
    """run_task and describe_tasks, as the relay calls them; a test moves a task's status itself."""

    def __init__(self):
        self.started: list[dict] = []
        self.status: dict[str, str] = {}

    def run_task(self, **kw):
        arn = f"arn:aws:ecs:eu-west-1:111111111111:task/napkin-hackathon-producer/{len(self.started) + 1}"
        self.started.append(kw)
        self.status[arn] = "PROVISIONING"
        return {"tasks": [{"taskArn": arn}], "failures": []}

    def describe_tasks(self, *, cluster, tasks):
        assert cluster == WHERE.cluster
        return {"tasks": [{"taskArn": t, "lastStatus": self.status[t], "stoppedReason": "Essential container in task exited"}
                          for t in tasks if t in self.status]}

    def stop_all(self):
        for t in self.status:
            self.status[t] = "STOPPED"


# ── the record in S3 ──
def test_two_writers_of_one_run_cannot_both_write_event_n():
    s3 = FakeS3()
    a = Record(S3Store(s3, BUCKET, "tenants/t/runs/r"))
    b = Record(S3Store(s3, BUCKET, "tenants/t/runs/r"))
    a.add("step", "one")
    with pytest.raises(Elsewhere):
        b.add("step", "two")
    a.add("step", "three")
    a.close()
    assert [e["key"] for e in Record(S3Store(s3, BUCKET, "tenants/t/runs/r"), write=False).events] == ["one", "three"]


def test_the_record_is_read_back_from_its_checkpoint_in_a_few_requests():
    s3 = FakeS3()
    r = Record(S3Store(s3, BUCKET, "tenants/t/runs/r"))
    for i in range(150):
        r.add("note", f"n{i}", i=i)
    assert (BUCKET, "tenants/t/runs/r/record.jsonl") in s3.objects        # every 64 events
    r.close()                                                                # and when the writer closes
    s3.calls.clear()
    back = Record(S3Store(s3, BUCKET, "tenants/t/runs/r"), write=False).events
    assert [e["i"] for e in back] == list(range(150)) and len(s3.calls) <= 3


def test_a_record_with_a_gap_is_not_read_as_whole():
    s3 = FakeS3()
    r = Record(S3Store(s3, BUCKET, "tenants/t/runs/r"))
    for i in range(3):
        r.add("note", f"n{i}")
    del s3.objects[BUCKET, "tenants/t/runs/r/events/000000001.json"]
    with pytest.raises(RuntimeError, match="gap at event 1"):
        Record(S3Store(s3, BUCKET, "tenants/t/runs/r"), write=False)


# ── the relay's routes ──
@pytest.fixture
def relay(monkeypatch):
    monkeypatch.delenv("QUOTAS_TABLE", raising=False)
    h = Harness()
    h.s3, h.ecs = FakeS3(), ECS()
    h.relay.producer_runs = Runs(h.s3, BUCKET, h.ecs, WHERE, clock=h.clock)
    h.cfg["flags"]["producerRuns"] = True
    h.key = h.as_person("alice", "uat")
    h.tid = h.limits("uat", allow={"claude": True, "makers": []})
    return h


def call(h, method, path, body=None, expect=200):
    began = time.monotonic()
    status, out, _ = h.relay.http(method, f"/api{path}", {"Authorization": f"Bearer {h.key}"},
                                  json.dumps(body).encode() if body is not None else None, "")
    assert time.monotonic() - began < 2, "a route waited"            # the relay never waits on a task or a model
    assert status == expect, (status, out)
    if status == 200:
        assert not Contracts().errors(STATE, out), (Contracts().errors(STATE, out), out)
    return out


def start_body(**over):
    return {"kind": "set", "project": "prj_stand", "set": {"name": "Stand", "version": 0, "site": {"w": 10, "d": 10}, "items": {}},
            "sources": {"materials": [{"id": "f1", "name": "brief.txt", "media_type": "text/plain", "text": "A bar tent 6 x 3 m on a site of 40 x 30 m."},
                                      {"id": "m2", "name": "plot.png", "media_type": "image/png", "viewed": True, "key": "in/sha256-1/plot.png"}]},
            "limits": {"usd": 5}, **over}


def started(h, **over):
    h.s3.put_object(Bucket=BUCKET, Key="in/sha256-1/plot.png", Body=b"\x89PNG")
    out = call(h, "POST", "/producer/runs", start_body(**over))
    return out["run"], f"tenants/{h.tid}/runs/{out['run']}"


def test_the_routes_are_dark_without_the_flag_or_the_producer(relay):
    relay.cfg["flags"]["producerRuns"] = False
    assert call(relay, "POST", "/producer/runs", start_body(), expect=403)["error"]["code"] == "flag_off"
    relay.cfg["flags"]["producerRuns"] = True
    relay.limits("uat", allow={"claude": False, "makers": []})
    assert call(relay, "POST", "/producer/runs", start_body(), expect=403)["error"]["code"] == "not_allowed"
    assert relay.ecs.started == []


def test_a_start_over_the_cap_or_out_of_contract_is_refused(relay):
    assert call(relay, "POST", "/producer/runs", start_body(limits={"usd": 25}), expect=400)["error"]["code"] == "invalid_input"
    assert relay.ecs.started == []


def test_a_start_writes_the_run_and_starts_one_task(relay):
    run, prefix = started(relay)
    [task] = relay.ecs.started
    assert task["overrides"]["containerOverrides"] == [{"name": "producer", "command": ["serve", prefix]}]
    assert task["launchType"] == "FARGATE" and task["networkConfiguration"]["awsvpcConfiguration"] == {
        "subnets": ["subnet-a", "subnet-b"], "securityGroups": ["sg-1"], "assignPublicIp": "ENABLED"}
    spec = json.loads(relay.s3.objects[BUCKET, f"{prefix}/run.json"])
    assert spec["limits"] == {"usd": 5.0, "seconds": 2700.0, "turns": 120, "calls": 400} and spec["margin"] == 0.10
    assert spec["scope"] == {"tenant": relay.tid, "client": "prj_stand", "campaign": "prj_stand"}
    assert relay.s3.objects[BUCKET, f"{prefix}/input/files/m2"] == b"\x89PNG"       # the relay gathered the picture
    assert "key" not in json.loads(relay.s3.objects[BUCKET, f"{prefix}/input/materials.json"])["materials"][1]
    assert (BUCKET, marker_of(prefix)) in relay.s3.objects
    assert call(relay, "GET", f"/producer/runs/{run}")["status"] == "working"


def test_another_agencys_run_is_not_found(relay):
    run, _ = started(relay)
    relay.key = relay.as_person("bob", "other")
    relay.limits("other", allow={"claude": True, "makers": []})
    assert call(relay, "GET", f"/producer/runs/{run}", expect=404)["error"]["code"] == "invalid_input"


def test_no_answer_while_the_run_is_working(relay):
    run, _ = started(relay)
    out = call(relay, "POST", f"/producer/runs/{run}/answer", {"key": "needs/approve", "yes": True, "shown": "a" * 64}, expect=409)
    assert out["error"]["code"] == "conflict" and len(relay.ecs.started) == 1


# ── the sweep ──
def test_the_sweep_starts_a_dead_run_again_three_times_then_marks_it_failed(relay):
    run, prefix = started(relay)
    for n in range(2, STARTS + 1):
        relay.ecs.stop_all()
        assert relay.relay.sweep() == 1
        assert json.loads(relay.s3.objects[BUCKET, f"{prefix}/task.json"])["starts"] == n
    relay.ecs.stop_all()
    relay.relay.sweep()
    assert len(relay.ecs.started) == STARTS and (BUCKET, marker_of(prefix)) not in relay.s3.objects
    out = call(relay, "GET", f"/producer/runs/{run}")
    assert out["status"] == "failed" and "stopped 4 times" in out["says"]


def test_the_sweep_leaves_a_working_task_and_clears_an_ended_run(relay):
    _, prefix = started(relay)
    assert relay.relay.sweep() == 0 and len(relay.ecs.started) == 1           # still provisioning
    r = Record(S3Store(relay.s3, BUCKET, prefix))
    r.add("end", "run", status="waiting", step="needs", says="Waiting.", missing=[], left=[])
    r.close()
    relay.ecs.stop_all()
    relay.relay.sweep()
    assert len(relay.ecs.started) == 1 and (BUCKET, marker_of(prefix)) not in relay.s3.objects


def test_a_stop_ends_a_waiting_run_now(relay):
    run, prefix = started(relay)
    relay.s3.delete_object(Bucket=BUCKET, Key=marker_of(prefix))
    relay.ecs.stop_all()
    out = call(relay, "POST", f"/producer/runs/{run}/stop")
    assert out["status"] == "stopped" and (BUCKET, f"{prefix}/stop") in relay.s3.objects


# ── the run task ──
def test_a_second_task_over_a_working_run_ends_and_keeps_the_marker(relay, monkeypatch):
    _, prefix = started(relay)

    def lost(*a, **k):
        raise Elsewhere()
    monkeypatch.setattr(serve_mod, "serve", lost)
    assert serve_mod.main(prefix, False, s3=relay.s3, bucket=BUCKET) == 3
    assert (BUCKET, marker_of(prefix)) in relay.s3.objects


def test_the_self_test_writes_its_record_to_s3_and_calls_no_model(engine):  # noqa: F811
    s3 = FakeS3()
    prefix = "tenants/selftest/runs/run_" + "0" * 32
    s3.put_object(Bucket=BUCKET, Key=marker_of(prefix), Body=b"")
    assert serve_mod.main(prefix, True, s3=s3, bucket=BUCKET, engine=engine) == 0
    found = json.loads(s3.objects[BUCKET, f"{prefix}/selftest.json"])
    assert found["ok"] and found["items"] > 10 and found["sha"] == engine.sha
    events = Record(S3Store(s3, BUCKET, prefix), write=False).events
    assert [e["kind"] for e in events] == ["selftest", "selftest", "end"] and events[-1]["status"] == "done"
    assert (BUCKET, marker_of(prefix)) not in s3.objects


def test_a_run_on_the_server_from_start_to_its_proposal(relay, engine):  # noqa: F811
    brief = start_body()["sources"]["materials"][:1]       # the scripted Reader opens this one file
    run, prefix = started(relay, sources={"materials": brief})
    wire = AnthropicWire(stand_script(), api="bedrock")
    relay.ecs.status = {t: "RUNNING" for t in relay.ecs.status}
    assert serve_mod.main(prefix, False, s3=relay.s3, bucket=BUCKET, wire=wire, engine=engine, sleep=lambda s: None) == 0
    relay.ecs.stop_all()
    assert (BUCKET, marker_of(prefix)) not in relay.s3.objects                 # the task cleared it as it ended
    out = call(relay, "GET", f"/producer/runs/{run}")
    assert out["status"] == "waiting" and out["question"]["what"] == "approve" and out["question"]["part"] == "needs"
    out = call(relay, "POST", f"/producer/runs/{run}/answer", {"key": out["question"]["key"], "yes": True, "shown": out["question"]["digest"]})
    assert out["status"] == "working" and len(relay.ecs.started) == 2
    relay.ecs.status = {t: "RUNNING" for t in relay.ecs.status}
    assert serve_mod.main(prefix, False, s3=relay.s3, bucket=BUCKET, wire=wire, engine=engine, sleep=lambda s: None) == 0
    relay.ecs.stop_all()
    out = call(relay, "GET", f"/producer/runs/{run}")
    assert out["status"] == "done" and out["usd"] > 0
    assert out["result"]["proposal"]["site"] == {"w": 40, "d": 30} and [a["id"] for a in out["result"]["proposal"]["add"]] == ["bar_tent"]
    assert any(line.startswith("Ended: done") for line in out["lines"])
    # the server never wrote anything but the run's own prefix and its marker
    assert {k for _, k in relay.s3.objects if not k.startswith(prefix)} == {"in/sha256-1/plot.png"}


def test_a_run_that_cannot_pass_a_gate_says_so(relay, engine):  # noqa: F811
    run, prefix = started(relay)            # a picture the scripted Reader never opens: the needs gate stays shut
    wire = AnthropicWire(stand_script(), api="bedrock")
    assert serve_mod.main(prefix, False, s3=relay.s3, bucket=BUCKET, wire=wire, engine=engine, sleep=lambda s: None) == 0
    relay.ecs.stop_all()
    out = call(relay, "GET", f"/producer/runs/{run}")
    assert out["status"] == "gate" and out["step"] == "needs"


def test_the_command_line_serves_a_prefix(monkeypatch):
    from producer.__main__ import main
    seen = {}
    monkeypatch.setattr(serve_mod, "main", lambda prefix, test, **kw: seen.update(prefix=prefix, test=test) or 0)
    assert main(["serve", "tenants/t/runs/run_" + "1" * 32]) == 0 and seen == {"prefix": "tenants/t/runs/run_" + "1" * 32, "test": False}
    assert main(["serve", "--self-test"]) == 0 and seen == {"prefix": None, "test": True}
