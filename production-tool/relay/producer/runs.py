"""The relay's side of Producer runs on the server (features/producer-run-host.clan): start a run in its own ECS
Fargate task, read where it is, answer what it waits for, stop it, and the sweep's rule for a task that died. The relay
never waits on a task or a model: each route is a few S3 requests and at most one ecs:RunTask. Nothing here imports
the model or the Set engine (tests/test_deploy_package.py).

The flag (config flags.producerRuns) and the agency's allow.claude are checked by the relay before any of this
(service.py producer_route); the bodies are checked against contracts/producer-run.schema.json there too."""

from __future__ import annotations

import json
import logging
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass

from .host import ACTIVE, STARTS, marker_of, prefix_of, prefix_of_marker
from .record import Record, answer
from .show import lines
from .store import Elsewhere, S3Store

log = logging.getLogger("producer.runs")

BUSY = ("PROVISIONING", "PENDING", "ACTIVATING", "RUNNING")
CONTAINER = "producer"      # the container's name in the task definition (infra/envs/hackathon/producer.tf)


class RunError(Exception):
    """What the relay answers: code, words, HTTP status (service.ApiError)."""

    def __init__(self, code: str, message: str, status: int):
        super().__init__(message)
        self.code, self.message, self.status = code, message, status


@dataclass(frozen=True)
class Where:
    """Where tasks run: the relay's PRODUCER_* environment (infra/envs/hackathon/lambda.tf)."""
    cluster: str
    family: str
    subnets: tuple[str, ...]
    group: str

    @classmethod
    def from_env(cls, env) -> Where | None:
        if not env.get("PRODUCER_CLUSTER"):
            return None
        return cls(env["PRODUCER_CLUSTER"], env["PRODUCER_TASK_FAMILY"],
                   tuple(s for s in env.get("PRODUCER_SUBNETS", "").split(",") if s), env["PRODUCER_SG"])


class Runs:
    def __init__(self, s3, bucket: str, ecs, where: Where, clock: Callable[[], float] = time.time):
        self.s3, self.bucket, self.ecs, self.where, self.clock = s3, bucket, ecs, where, clock

    def _store(self, tenant: str, run: str) -> S3Store:
        try:
            return S3Store(self.s3, self.bucket, prefix_of(tenant, run))
        except ValueError:
            raise RunError("invalid_input", "No such run.", 404) from None

    def _json(self, store: S3Store, name: str):
        data = store.read(name)
        return None if data is None else json.loads(data)

    # ── the task ──
    def _busy(self, store: S3Store) -> bool:
        task = (self._json(store, "task.json") or {}).get("task")
        if not task:
            return False
        found = self.ecs.describe_tasks(cluster=self.where.cluster, tasks=[task]).get("tasks") or []
        return bool(found) and found[0].get("lastStatus") in BUSY

    def _launch(self, store: S3Store, starts: int) -> str:
        marker = marker_of(store.prefix)
        self.s3.put_object(Bucket=self.bucket, Key=marker, Body=store.prefix.encode())
        try:
            out = self.ecs.run_task(
                cluster=self.where.cluster, taskDefinition=self.where.family, launchType="FARGATE", count=1,
                startedBy="napkin-relay",
                networkConfiguration={"awsvpcConfiguration": {"subnets": list(self.where.subnets),
                                                              "securityGroups": [self.where.group], "assignPublicIp": "ENABLED"}},
                overrides={"containerOverrides": [{"name": CONTAINER, "command": ["serve", store.prefix]}]})
        except Exception:
            self.s3.delete_object(Bucket=self.bucket, Key=marker)
            log.exception("run_task failed")
            raise RunError("provider_unavailable", "The run could not be started just now. Try again in a minute.", 503) from None
        tasks = out.get("tasks") or []
        if not tasks:
            self.s3.delete_object(Bucket=self.bucket, Key=marker)
            why = "; ".join(f.get("reason", "") for f in out.get("failures") or [])
            log.warning(json.dumps({"kind": "producer_run_task", "failures": why}))
            raise RunError("provider_unavailable", "The run could not be started just now. Try again in a minute.", 503)
        arn = tasks[0]["taskArn"]
        store.write("task.json", json.dumps({"task": arn, "starts": starts, "at": self.clock()}).encode())
        return arn

    # ── the routes ──
    def start(self, tenant: str, by: str, body: dict, caps: dict) -> dict:
        """POST /producer/runs. `caps`: the agency's month cap and the global spend stop, for the task's ledger."""
        run = f"run_{uuid.uuid4().hex}"
        store = self._store(tenant, run)
        lim = body["limits"]
        limits = {"usd": float(lim["usd"]), "seconds": float(lim.get("minutes", 45)) * 60,
                  "turns": int(lim.get("turns", 120)), "calls": int(lim.get("calls", 400))}
        materials = []
        for m in body["sources"]["materials"]:
            if m.get("key"):
                self.s3.copy_object(Bucket=self.bucket, Key=f"{store.prefix}/input/files/{m['id']}",
                                    CopySource={"Bucket": self.bucket, "Key": m["key"]})
            materials.append({k: v for k, v in m.items() if k != "key"})
        store.write("input/materials.json", json.dumps({"asked": body["sources"].get("asked") or [], "materials": materials},
                                                       ensure_ascii=False).encode())
        store.write("run.json", json.dumps({
            "kind": body["kind"], "by": by, "at": self.clock(), "set": body["set"], "limits": limits, "margin": 0.10,
            "scope": {"tenant": tenant, "client": body["project"], "campaign": body["project"]}, "caps": caps,
        }, ensure_ascii=False).encode())
        self._launch(store, 1)
        return self.state(tenant, run)

    def state(self, tenant: str, run: str) -> dict:
        """GET /producer/runs/{run}."""
        store = self._store(tenant, run)
        if self._json(store, "run.json") is None:
            raise RunError("invalid_input", "No such run.", 404)
        r = Record(store, write=False)
        working = self.s3_has(marker_of(store.prefix))
        end = next((e for e in reversed(r.events) if e["kind"] == "end"), None)
        last = r.events[-1] if r.events else None
        out = {"run": run, "usd": round(r.usd(), 6), "lines": lines(store)}
        if working or end is None or last is not end:
            out |= {"status": "working", "step": None, "says": "Working."}
            return out
        out |= {"status": end["status"], "step": end["step"], "says": end["says"]}
        if end["status"] in ("waiting", "stuck"):
            open_ = [e for e in r.events if e["kind"] == "question" and not r.get("answer", e["key"])]
            if open_:
                q = open_[-1]
                out["question"] = {k: q[k] for k in ("key", "what", "shows", "digest", "part", "usd") if k in q}
        if end["status"] == "done" and (result := self._json(store, "result.json")) is not None:
            out["result"] = result
        return out

    def s3_has(self, key: str) -> bool:
        try:
            self.s3.get_object(Bucket=self.bucket, Key=key)
            return True
        except Exception as e:
            if str(getattr(e, "response", {}).get("Error", {}).get("Code", "")) in ("NoSuchKey", "404", "NotFound"):
                return False
            raise

    def answer(self, tenant: str, run: str, by: str, body: dict) -> dict:
        """POST /producer/runs/{run}/answer: the answer goes into the record, then a task carries the run on."""
        store = self._store(tenant, run)
        if self.s3_has(marker_of(store.prefix)) or self._busy(store):
            raise RunError("conflict", "The run is working; it is not waiting for an answer.", 409)
        try:
            answer(store, body["key"], by=by, yes=body.get("yes"), text=body.get("text", ""), shown=body.get("shown"),
                   clock=self.clock)
        except Elsewhere:
            raise RunError("conflict", "The run is working; it is not waiting for an answer.", 409) from None
        except ValueError as e:
            raise RunError("invalid_input", str(e), 400) from None
        self._launch(store, 1)
        return self.state(tenant, run)

    def stop(self, tenant: str, run: str, by: str) -> dict:
        """POST /producer/runs/{run}/stop. A working run stops at its next step; a waiting one ends now."""
        store = self._store(tenant, run)
        if self._json(store, "run.json") is None:
            raise RunError("invalid_input", "No such run.", 404)
        store.ask_stop()
        if not self.s3_has(marker_of(store.prefix)):
            self._end(store, "stopped", f"Stopped by {by}.")
        return self.state(tenant, run)

    def _end(self, store: S3Store, status: str, says: str) -> None:
        r = Record(store, self.clock)
        try:
            last = r.events[-1] if r.events else None
            if not (last and last["kind"] == "end" and last["status"] in ("done", "stopped", "failed")):
                r.add("end", "run", status=status, step=(last or {}).get("step"), says=says, missing=[], left=[])
        finally:
            r.close()

    # ── the sweep ──
    def sweep(self, limit: int = 20) -> int:
        """Every minute (lambda.tf's sweep): a run whose task stopped without ending is started again, at most 3 times
        (task.json counts the starts), then marked failed. A run that ended has its marker cleared."""
        keys, token = [], None
        while len(keys) < limit:
            page = self.s3.list_objects_v2(Bucket=self.bucket, Prefix=ACTIVE, **({"ContinuationToken": token} if token else {}))
            keys += [o["Key"] for o in page.get("Contents", [])]
            if not page.get("IsTruncated"):
                break
            token = page["NextContinuationToken"]
        n = 0
        for key in keys[:limit]:
            try:
                n += self._sweep_one(key)
            except Exception:
                log.exception("sweep of %s failed", key)
        return n

    def _sweep_one(self, key: str) -> int:
        store = S3Store(self.s3, self.bucket, prefix_of_marker(key))
        task = self._json(store, "task.json") or {}
        if task.get("task"):
            found = self.ecs.describe_tasks(cluster=self.where.cluster, tasks=[task["task"]]).get("tasks") or []
            if found and found[0].get("lastStatus") in BUSY:
                return 0
            why = (found[0].get("stoppedReason") if found else None) or "the task is gone"
        elif self.clock() - task.get("at", 0) < 120:
            return 0        # being started
        else:
            why = "the task was never started"
        r = Record(store, write=False)
        if r.events and r.events[-1]["kind"] == "end":
            self.s3.delete_object(Bucket=self.bucket, Key=key)
            return 1
        starts = int(task.get("starts", 1))
        if starts >= STARTS:
            self._end(store, "failed", f"The run's task stopped {starts} times without finishing ({why}).")
            self.s3.delete_object(Bucket=self.bucket, Key=key)
            log.warning(json.dumps({"kind": "producer_sweep", "run": store.prefix, "status": "failed", "starts": starts}))
            return 1
        self._launch(store, starts + 1)
        log.info(json.dumps({"kind": "producer_sweep", "run": store.prefix, "status": "restarted", "starts": starts + 1}))
        return 1
