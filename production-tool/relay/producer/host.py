"""The names the relay (runs.py) and the run task (serve.py) share for a run on the server
(features/producer-run-host.clan). Nothing here calls a model, Node or AWS.

  tenants/<tenant>/runs/<run>/    the run: run.json (what to do), input/ (the brief's files, gathered by the relay),
                                  events/ and record.jsonl (store.S3Store), set.json, result.json, task.json (the
                                  task working it, and how often it was started), stop
  producer-active/<tenant>/<run>  there while a task may be working the run: the sweep lists these, not every run"""

from __future__ import annotations

import re

ACTIVE = "producer-active/"
RUN_ID = re.compile(r"^run_[0-9a-f]{32}$")
TENANT_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
STARTS = 4          # the first start and at most 3 restarts after a task died (design: the sweep's rule)


def prefix_of(tenant: str, run: str) -> str:
    if not TENANT_ID.match(tenant) or not RUN_ID.match(run):
        raise ValueError("Not a tenant and run id.")
    return f"tenants/{tenant}/runs/{run}"


def marker_of(prefix: str) -> str:
    m = re.match(r"^tenants/([^/]+)/runs/([^/]+)$", prefix.strip("/"))
    if not m:
        raise ValueError(f"Not a run's prefix: {prefix}")
    return f"{ACTIVE}{m[1]}/{m[2]}"


def prefix_of_marker(key: str) -> str:
    tenant, run = key[len(ACTIVE):].split("/", 1)
    return f"tenants/{tenant}/runs/{run}"
