"""AWS Lambda entry points.

  handler.handler   the relay, behind a Function URL (CloudFront /api/* → here)
                    and the EventBridge sweep (every minute)

Environment (infra/envs/hackathon/relay.tf):
  BUCKET, PUBLIC_BASE_URL (or PUBLIC_BASE_URL_PARAM, an SSM name), JOBS_TABLE, QUOTAS_TABLE, BLOCKED_TABLE,
  TENANTS_TABLE, STITCH_FUNCTION, STITCH_TIMEOUT_S (the stitch Lambda's timeout, default 600), SECRET_ARNS,
  CONFIG_KEY (default config.json); PRODUCER_CLUSTER, PRODUCER_TASK_FAMILY, PRODUCER_SUBNETS, PRODUCER_SG (Producer runs,
  producer/runs.py; absent, the routes answer flag_off)

SECRET_ARNS names SERVICE_KEY too: the key napkin-web's service credential (Authorization: Bearer and
X-Napkin-User) is signed with, and TOKEN_SECRET, the key of the Deck's read-only assets pass (both
"new,old" during a rotation). One EnvSecrets re-reads every secret at most every 5 minutes, called before
each verification, so a rotation reaches warm instances (features/production-jobs-via-host.clan).
"""

from __future__ import annotations

import base64
import json
import logging
import os

import boto3

import cards
import identity
from blobs import S3Blobs, s3_client
from contracts import Contracts
from director import load_director
from providers import load_registry
from runtime import CachedConfig, EnvSecrets
from service import Raw, Relay, use_lambda_room
from store import DynamoStore

logging.getLogger().setLevel(logging.INFO)
log = logging.getLogger("relay")

_relay: Relay | None = None


def _build() -> Relay:
    s3 = s3_client()
    bucket = os.environ["BUCKET"]
    config_key = os.environ.get("CONFIG_KEY", "config.json")
    contracts = Contracts()
    lam = boto3.client("lambda")
    stitch_fn = os.environ.get("STITCH_FUNCTION")

    def start_stitch(payload: dict) -> None:
        lam.invoke(FunctionName=stitch_fn, InvocationType="Event", Payload=json.dumps(payload).encode())

    public_base = os.environ.get("PUBLIC_BASE_URL")
    if not public_base:
        name = os.environ["PUBLIC_BASE_URL_PARAM"]
        public_base = boto3.client("ssm").get_parameter(Name=name)["Parameter"]["Value"]

    secrets = EnvSecrets()
    secrets()  # keys into the environment before the adapters start
    identity.use_secrets(secrets)  # and again (at most every 5 minutes) before each credential check
    blobs = S3Blobs(bucket, public_base, client=s3)
    director = load_director()
    # Producer runs in their own ECS tasks (features/producer-run-host.clan); dark until flags.producerRuns is on.
    from producer.runs import Runs, Where
    where = Where.from_env(os.environ)
    producer_runs = Runs(s3, bucket, boto3.client("ecs"), where) if where else None
    return Relay(
        store=DynamoStore(os.environ["JOBS_TABLE"], os.environ["QUOTAS_TABLE"], os.environ["BLOCKED_TABLE"],
                          tenants_table=os.environ.get("TENANTS_TABLE")),
        blobs=blobs,
        registry=load_registry(),
        director=director,
        # A Lambda freezes after it answers: a card late for one job is made on the next.
        cards=cards.make(director, blobs, background=False),
        config=CachedConfig(lambda: json.loads(s3.get_object(Bucket=bucket, Key=config_key)["Body"].read()), contracts),
        contracts=contracts,
        stitch=start_stitch if stitch_fn else None,
        stitch_timeout_s=int(os.environ.get("STITCH_TIMEOUT_S") or 0) or None,  # the stitch Lambda's timeout (lambda.tf)
        producer_runs=producer_runs,
    )


def relay() -> Relay:
    global _relay
    if _relay is None:
        _relay = _build()
    return _relay


def _remaining_ms(context) -> int | None:
    """The invocation's remaining milliseconds, or None with no Lambda context (a local call)."""
    get = getattr(context, "get_remaining_time_in_millis", None)
    try:
        return int(get()) if callable(get) else None
    except Exception:
        return None


def handler(event, context):
    # The request's room is the Lambda's own remaining time (service.REQUEST_ROOM): a longer timeout reaches every step.
    use_lambda_room(_remaining_ms(context))
    if event.get("source") == "aws.events" or event.get("sweep"):
        n = relay().sweep()
        print(json.dumps({"kind": "sweep", "advanced": n}))
        return {"advanced": n}
    http = event.get("requestContext", {}).get("http", {})
    method, path = http.get("method", "GET"), event.get("rawPath", "/")
    body = event.get("body")
    if body is not None and event.get("isBase64Encoded"):
        body = base64.b64decode(body)
    elif isinstance(body, str):
        body = body.encode()
    status, out, ctx = relay().http(method, path, event.get("headers") or {}, body, event.get("rawQueryString") or "")
    ctx["kind"] = "request"
    print(json.dumps({k: v for k, v in ctx.items() if v is not None}, default=str))
    resp = {"statusCode": status, "headers": {"Content-Type": "application/json", "Cache-Control": "no-store"}}
    if isinstance(out, Raw):  # a raw answer, e.g. the 302 of GET /assets/{sha}
        resp["headers"] = {**resp["headers"], **out.headers, "Content-Type": out.mime}
        resp["body"] = base64.b64encode(out.data).decode()
        resp["isBase64Encoded"] = True
    elif out is not None:
        resp["body"] = json.dumps(out)
    return resp
