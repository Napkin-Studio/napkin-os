"""The run task (features/producer-run-host.clan): `python -m producer serve <prefix>` in the ECS Fargate task the
relay starts. It works one run from its prefix in S3 until the run is done, waits for a person, stops or hits a limit,
then ends; nothing runs, and nothing is paid for, while a person decides. Its record is a store.S3Store, so a second
task started over the same run loses at the first event it tries to write and ends.

  run.json             {kind: set, scope, limits, margin, caps {month, global}, set}: written by the relay
  input/materials.json the brief's materials as napkin-web read them (sources.from_materials), and input/files/<id>
                       their pictures: gathered by the relay when the run starts; the task never calls napkin-web

`serve --self-test [prefix]` calls no model: it starts the Set engine, compiles the example festival, writes its
events and record to S3 and ends; the first thing to try after an apply (design.rollout step 5)."""

from __future__ import annotations

import json
import logging
import os
import resource
import time
from pathlib import Path

from contracts_dir import contracts_dir

from .host import marker_of
from .record import Record
from .sources import Scope, from_materials
from .store import Elsewhere, S3Store

log = logging.getLogger("producer.serve")


def _peak_mb() -> float:
    return round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024 + resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss / 1024, 1)


def self_test(store: S3Store, engine=None, clock=time.time) -> dict:
    """No model: the engine, S3 and the record, end to end. Gives what it found, also written as selftest.json."""
    from .set.engine import Engine, bundle
    began = clock()
    festival = json.loads((contracts_dir() / "examples" / "set-plan.festival-v2.json").read_text())
    own = engine is None
    engine = engine or Engine(bundle())
    r = Record(store, clock)
    try:
        r.start_clock()
        version = engine.call("version")
        r.add("selftest", "engine", version=version, sha=engine.sha)
        found = engine.call("check", set={"name": festival["name"], "v": 0, "site": festival["site"], "items": festival["items"]})
        out = {"ok": True, "engine": version, "sha": engine.sha, "items": len(festival["items"]), "counts": found["counts"],
               "seconds": round(clock() - began, 2), "peak_mb": _peak_mb()}
        r.add("selftest", "compile", **{k: out[k] for k in ("items", "counts")})
        store.write("selftest.json", json.dumps(out, indent=1).encode())
        r.add("end", "run", status="done", step=None, says=f"Self-test passed in {out['seconds']} s.", missing=[], left=[])
        return out
    finally:
        r.close()
        if own:
            engine.close()


def serve(store: S3Store, *, wire=None, engine=None, purse=None, **run_kw) -> str:
    """One go at the run at `store`. Gives the status it came to."""
    from .set.run import bedrock_client, work_set
    spec = json.loads(store.read("run.json") or b"null")
    if not spec or spec.get("kind") != "set":
        raise SystemExit(f"No set run at {store}.")
    scope = Scope(**spec["scope"])
    reply = json.loads(store.read("input/materials.json") or b"{}")
    files = from_materials(scope, reply, file=lambda i: store.read(f"input/files/{i}") or b"")
    out, _ = work_set(store, store, scope=scope, files=files, plan=spec.get("set"), limits=spec["limits"],
                      margin=spec.get("margin", 0.10), wire=wire or bedrock_client(local=False), engine=engine,
                      purse=purse, **run_kw)
    log.info(json.dumps({"kind": "producer_serve", "status": out.status, "step": out.step, "usd": out.usd, "peak_mb": _peak_mb()}))
    return out.status


def purse_from_env(spec: dict, tenant: str):
    """The agency's month and the global spend stop (ledger.py), when the task is told where they are."""
    table = os.environ.get("QUOTAS_TABLE")
    if not table:
        return None
    from ledger import Ledger
    from store import DynamoStore

    from .limits import Purse
    caps = spec.get("caps") or {}
    return Purse(Ledger(DynamoStore(os.environ.get("JOBS_TABLE", ""), table, ""), time.time), tenant,
                 caps.get("month"), float(caps.get("global", 0)))


def main(prefix: str | None, test: bool, s3=None, bucket: str | None = None, **kw) -> int:
    import boto3
    logging.basicConfig(level=logging.INFO)
    s3 = s3 or boto3.client("s3")
    bucket = bucket or os.environ["BUCKET"]
    if test:
        prefix = prefix or f"tenants/selftest/runs/run_{int(time.time() * 1e6):032x}"
    if not prefix:
        raise SystemExit("serve needs the run's prefix: tenants/<tenant>/runs/<run>.")
    store = S3Store(s3, bucket, prefix)
    try:
        if test:
            print(json.dumps(self_test(store, **kw)))
            code = 0
        else:
            spec = json.loads(store.read("run.json") or b"{}")
            purse = kw.pop("purse", None) or purse_from_env(spec, Path(prefix).parts[1])
            status = serve(store, purse=purse, **kw)
            code = 0 if status in ("done", "waiting", "stuck", "gate", "stopped", "limit") else 1
    except Elsewhere:
        # another task writes this run: it keeps the marker
        log.warning(json.dumps({"kind": "producer_serve", "status": "elsewhere"}))
        return 3
    # A task that fails or is killed before here leaves the marker: the sweep reads the record and restarts the run when
    # it did not end (runs.py).
    s3.delete_object(Bucket=bucket, Key=marker_of(prefix))
    return code
