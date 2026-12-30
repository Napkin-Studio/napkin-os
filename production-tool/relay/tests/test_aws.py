"""DynamoStore and S3Blobs against moto (no network), and the Lambda handler end to end."""

import base64
import hashlib
import json
import time

import boto3
import pytest

from conftest import envelope
from moto import mock_aws

from blobs import S3Blobs
from store import DynamoStore


def make_tables(ddb):
    ddb.create_table(
        TableName="jobs", BillingMode="PAY_PER_REQUEST",
        AttributeDefinitions=[{"AttributeName": n, "AttributeType": "S"} for n in ("jobId", "participantId", "createdAt", "queue")],
        KeySchema=[{"AttributeName": "jobId", "KeyType": "HASH"}],
        GlobalSecondaryIndexes=[
            {"IndexName": "participant", "Projection": {"ProjectionType": "ALL"},
             "KeySchema": [{"AttributeName": "participantId", "KeyType": "HASH"}, {"AttributeName": "createdAt", "KeyType": "RANGE"}]},
            {"IndexName": "active", "Projection": {"ProjectionType": "ALL"},
             "KeySchema": [{"AttributeName": "queue", "KeyType": "HASH"}, {"AttributeName": "createdAt", "KeyType": "RANGE"}]},
        ])
    ddb.create_table(TableName="quotas", BillingMode="PAY_PER_REQUEST",
                     AttributeDefinitions=[{"AttributeName": "pk", "AttributeType": "S"}],
                     KeySchema=[{"AttributeName": "pk", "KeyType": "HASH"}])
    ddb.create_table(TableName="blocked", BillingMode="PAY_PER_REQUEST",
                     AttributeDefinitions=[{"AttributeName": "handle", "AttributeType": "S"}],
                     KeySchema=[{"AttributeName": "handle", "KeyType": "HASH"}])
    ddb.create_table(TableName="tenants", BillingMode="PAY_PER_REQUEST",
                     AttributeDefinitions=[{"AttributeName": "tenantId", "AttributeType": "S"}],
                     KeySchema=[{"AttributeName": "tenantId", "KeyType": "HASH"}])


@pytest.fixture
def aws(monkeypatch):
    monkeypatch.setenv("AWS_ACCESS_KEY_ID", "testing")
    monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", "testing")
    monkeypatch.setenv("AWS_DEFAULT_REGION", "eu-west-1")
    with mock_aws():
        ddb = boto3.client("dynamodb", region_name="eu-west-1")
        make_tables(ddb)
        from blobs import s3_client

        s3 = s3_client("eu-west-1")
        s3.create_bucket(Bucket="napkin-test", CreateBucketConfiguration={"LocationConstraint": "eu-west-1"})
        yield ddb, s3


def job(jid, queue="q", created="2026-10-07T10:00:00Z"):
    return {"jobId": jid, "participantId": "p_abcdef", "createdAt": created, "state": "queued", "_queue": queue, "cost": {"reserved": 0.07}}


def test_dynamo_create_is_conditional_and_save_is_optimistic(aws):
    ddb, _ = aws
    st = DynamoStore("jobs", "quotas", "blocked", client=ddb)
    a = job("job_1")
    assert st.create_job(a) is True
    assert st.create_job(job("job_1")) is False
    stale = st.get_job("job_1")
    fresh = st.get_job("job_1")
    fresh["state"] = "submitted"
    assert st.save_job(fresh) is True
    stale["state"] = "cancelled"
    assert st.save_job(stale) is False
    assert st.get_job("job_1")["state"] == "submitted"
    assert st.get_job("job_1")["cost"]["reserved"] == 0.07


def test_dynamo_active_index_lists_in_order(aws):
    ddb, _ = aws
    st = DynamoStore("jobs", "quotas", "blocked", client=ddb)
    st.create_job(job("job_b", created="2026-10-07T10:00:02Z"))
    st.create_job(job("job_a", created="2026-10-07T10:00:01Z"))
    st.create_job(job("job_r", queue="r"))
    done = job("job_d")
    done["_queue"] = None
    st.create_job(done)
    assert [j["jobId"] for j in st.list_active("q")] == ["job_a", "job_b"]
    assert [j["jobId"] for j in st.list_active("r")] == ["job_r"]


def test_dynamo_counters_are_atomic_with_a_limit(aws):
    ddb, _ = aws
    st = DynamoStore("jobs", "quotas", "blocked", client=ddb)
    assert st.incr("slots#runway#image", "n", 1, 2)
    assert st.incr("slots#runway#image", "n", 1, 2)
    assert not st.incr("slots#runway#image", "n", 1, 2)
    assert st.incr("slots#runway#image", "n", -1)
    assert st.counters("slots#runway#image") == {"n": 1.0}
    assert st.incr("spend", "usd", 0.028)
    assert st.incr("spend", "usd", 0.042)
    assert st.counters("spend")["usd"] == pytest.approx(0.07)
    assert st.counters("nothing") == {}


@pytest.mark.parametrize("make", ["memory", "dynamo"])
def test_a_claim_has_one_owner_until_it_is_released_or_expires(aws, make):
    """Fix this moment's one patch per take (features/clip-moment-edit.clan), on both stores."""
    from store import MemoryStore
    st = MemoryStore() if make == "memory" else DynamoStore("jobs", "quotas", "blocked", client=aws[0])
    assert st.claim("patch#t", "job_a", until=100, now=0)
    assert st.claim("patch#t", "job_a", until=120, now=10)  # its owner may claim it again (an answered ask)
    assert not st.claim("patch#t", "job_b", until=130, now=20) and st.claimed_by("patch#t", 20) == "job_a"
    st.release("patch#t", "job_b")  # not theirs: nothing happens
    assert st.claimed_by("patch#t", 20) == "job_a"
    st.release("patch#t", "job_a")
    assert st.claimed_by("patch#t", 20) is None and st.claim("patch#t", "job_b", until=200, now=21)
    assert st.claimed_by("patch#t", 200) is None  # a missed release frees itself at its time
    assert st.claim("patch#t", "job_c", until=400, now=200)
    st.release("patch#t", "job_b")  # the expired owner's late release leaves the new claim alone
    assert st.claimed_by("patch#t", 202) == "job_c"


def test_dynamo_blocked(aws):
    ddb, _ = aws
    ddb.put_item(TableName="blocked", Item={"handle": {"S": "mallory"}})
    st = DynamoStore("jobs", "quotas", "blocked", client=ddb)
    assert st.is_blocked("Mallory") and not st.is_blocked("alice")


def test_dynamo_tenants(aws):
    ddb, _ = aws
    st = DynamoStore("jobs", "quotas", "blocked", client=ddb, tenants_table="tenants")
    assert st.tenant("t-1") is None
    st.put_tenant({"tenantId": "t-1", "agency": "napkin", "enabled": True, "by": "shrey"})
    assert st.tenant("t-1") == {"tenantId": "t-1", "agency": "napkin", "enabled": True, "by": "shrey"}
    assert [t["agency"] for t in st.all_tenants()] == ["napkin"]
    # No TENANTS_TABLE: nobody is on (fail closed).
    assert DynamoStore("jobs", "quotas", "blocked", client=ddb).tenant("t-1") is None


def test_dynamo_job_items_carry_the_audit_attributes(aws):
    """tenantId, op, usd and month are top-level (features/tenant-limits.clan), for tenant-ops' index."""
    ddb, _ = aws
    st = DynamoStore("jobs", "quotas", "blocked", client=ddb)
    j = {**job("j1"), "_tenant": "t-1", "op": "clip", "_month": "2026-10", "cost": {"reserved": 1.2}}
    assert st.create_job(j)
    item = ddb.get_item(TableName="jobs", Key={"jobId": {"S": "j1"}})["Item"]
    assert (item["tenantId"]["S"], item["op"]["S"], item["usd"]["N"], item["month"]["S"]) == ("t-1", "clip", "1.2", "2026-10")
    j["cost"] = {"reserved": 1.2, "confirmed": 1.55}
    assert st.save_job(j)
    assert ddb.get_item(TableName="jobs", Key={"jobId": {"S": "j1"}})["Item"]["usd"]["N"] == "1.55"


def test_dynamo_holds_and_the_ledger(aws):
    from ledger import Ledger, LimitReached

    ddb, _ = aws
    st = DynamoStore("jobs", "quotas", "blocked", client=ddb)
    assert not st.holds("t-1", "sha256:" + "a" * 64)
    st.hold("t-1", "sha256:" + "a" * 64)
    assert st.holds("t-1", "sha256:" + "a" * 64) and not st.holds("t-2", "sha256:" + "a" * 64)
    led = Ledger(st, lambda: 1_791_360_000.0)
    assert led.reserve("t-1", 0.6, cap_month=1.0, cap_global=10) == "2026-10"
    with pytest.raises(LimitReached):
        led.reserve("t-1", 0.6, cap_month=1.0, cap_global=10)
    assert led.month_used("t-1") == pytest.approx(0.6) and led.total() == pytest.approx(0.6)


def test_s3_blobs(aws):
    _, s3 = aws
    b = S3Blobs("napkin-test", "https://cdn.test", client=s3)
    assert not b.exists("in/x")
    b.put("in/x", b"data", "image/png")
    assert b.exists("in/x") and b.fetch("https://cdn.test/in/x") == b"data"
    url = b.presign_put("in/y", "image/png", "sha256:" + "ab" * 32)
    assert url.startswith("https://napkin-test.s3.eu-west-1.amazonaws.com/in/y?") and "X-Amz-Signature" in url
    # Bound to the bytes' hash (features/tenant-limits.clan): S3 refuses a PUT whose body hashes otherwise.
    assert "x-amz-checksum-sha256" in url.split("X-Amz-SignedHeaders=", 1)[1].split("&", 1)[0]
    assert b.mime("in/x") == "image/png"  # GET /assets/{sha}?w= reads it (features/prod-assets-route.clan)
    assert b.get_json("ads/none.json") is None
    b.put("ads/j.json", b'{"ok": true}', "application/json")
    assert b.get_json("ads/j.json") == {"ok": True}


def test_lambda_handler_end_to_end(aws, monkeypatch):
    _, s3 = aws
    from contracts_dir import contracts_dir

    cfg = json.loads((contracts_dir() / "examples" / "config.testing.json").read_text())
    s3.put_object(Bucket="napkin-test", Key="config.json", Body=json.dumps(cfg).encode())
    for k, v in {"BUCKET": "napkin-test", "PUBLIC_BASE_URL_PARAM": "/napkin-test/public-base-url", "JOBS_TABLE": "jobs",
                 "QUOTAS_TABLE": "quotas", "BLOCKED_TABLE": "blocked", "TENANTS_TABLE": "tenants"}.items():
        monkeypatch.setenv(k, v)
    monkeypatch.delenv("TOKEN_SECRET", raising=False)
    monkeypatch.delenv("SERVICE_KEY", raising=False)
    monkeypatch.delenv("SECRET_ARNS", raising=False)
    monkeypatch.delenv("PUBLIC_BASE_URL", raising=False)
    boto3.client("ssm", region_name="eu-west-1").put_parameter(
        Name="/napkin-test/public-base-url", Value="https://cdn.test", Type="String")
    import handler
    import identity

    monkeypatch.setattr(handler, "_relay", None)

    key = "k" * 40
    monkeypatch.setattr(identity, "_refresh", None)

    def credential(method, path, query, raw, agency="blue"):
        """napkin-web's service credential: the bearer and the signed user claim."""
        now = int(time.time())
        claims = {"u": f"alice@{agency}", "a": agency, "t": identity.tenant_id(agency), "iat": now, "exp": now + 60}
        return {"authorization": f"Bearer {key}",
                "x-napkin-user": identity.sign_user(claims, key, method, path + (f"?{query}" if query else ""), raw)}

    def assertion(method, path, query, raw, agency="blue"):
        """The Deck's read-only assets pass."""
        now = int(time.time())
        return identity.sign({"u": f"alice@{agency}", "a": agency, "t": identity.tenant_id(agency), "aud": "assets",
                              "iat": now, "exp": now + 1800, "m": "GET", "p": "/api/assets/*",
                              "bh": hashlib.sha256(b"").hexdigest()}, key)

    def http(method, path, body=None, query="", sign=True):
        raw = json.dumps(body).encode() if body is not None else b""
        headers = {"authorization": "Bearer anything"}
        if sign:
            headers = credential(method, path, query, raw)
        event = {"rawPath": path, "rawQueryString": query, "requestContext": {"http": {"method": method}},
                 "headers": headers, "body": raw.decode() if body is not None else None, "isBase64Encoded": False}
        r = handler.handler(event, None)
        return r["statusCode"], json.loads(r["body"]) if "body" in r else None

    # No SERVICE_KEY on the Lambda: every route but health and config is a 401 (fails closed), signed or not.
    for method, path in (("GET", "/api/me"), ("POST", "/api/jobs")):
        status, out = http(method, path, {} if method == "POST" else None)
        assert status == 401 and out["error"]["code"] == "unauthorised", path
    assert http("GET", "/api/health")[0] == 200
    assert http("GET", "/api/config")[0] == 200

    # With the key: no credential, or a wrong bearer, is still a 401; a signed person whose agency is not on is a 403.
    monkeypatch.setenv("SERVICE_KEY", key)
    monkeypatch.setenv("TOKEN_SECRET", key)  # the Deck's assets pass key
    assert http("GET", "/api/me", sign=False)[0] == 401
    assert http("GET", "/api/me", sign=False)[1]["error"]["code"] == "unauthorised"
    status, out = http("GET", "/api/me", query="a=1")
    assert status == 403 and out["error"]["code"] == "flag_off" and "not on for your agency" in out["error"]["message"]

    # Turn the agency on (scripts/tenants.py's write), with a fresh relay (the tenant cache is 30 s).
    DynamoStore("jobs", "quotas", "blocked", tenants_table="tenants").put_tenant(
        {"tenantId": identity.tenant_id("blue"), "agency": "blue", "enabled": True})
    monkeypatch.setattr(handler, "_relay", None)
    status, me = http("GET", "/api/me", query="a=1")
    assert status == 200 and me["tenant"] == {"id": identity.tenant_id("blue"), "agency": "blue"}
    assert me["workspace"] == identity.tenant_id("blue")
    status, up = http("POST", "/api/uploads", {"sha256": "sha256:" + "d" * 64, "mime": "image/png", "bytes": 5})
    assert status == 200 and up["exists"] is False and up["url"].startswith("https://cdn.test/in/")
    # GET /assets/{sha} (features/prod-assets-route.clan): the agency that uploaded it is sent to its
    # CloudFront URL; the 302 has no body and keeps no-store.
    s3.put_object(Bucket="napkin-test", Key="in/sha256:" + "d" * 64, Body=b"bytes", ContentType="image/png")
    path = "/api/assets/sha256:" + "d" * 64
    r = handler.handler({"rawPath": path, "requestContext": {"http": {"method": "GET"}},
                         "headers": {"x-napkin-identity": assertion("GET", path, "", b"")}}, None)
    assert r["statusCode"] == 302 and r["headers"]["Location"] == "https://cdn.test/in/sha256:" + "d" * 64
    assert r["headers"]["Cache-Control"] == "no-store" and base64.b64decode(r["body"]) == b""
    # no adapters exist yet in this lane: routing finds no provider
    req = {**envelope("generate", "job_01K6XA7Q3M9V2D4R8T0B5C1E6F"), "input": {"text": "x"}}
    status, out = http("POST", "/api/jobs", req)
    assert status == 422 and out["error"]["code"] == "capability_missing"
    assert handler.handler({"source": "aws.events"}, None) == {"advanced": 0}



def test_s3_blobs_get_list_and_delete(aws):
    _, s3 = aws
    b = S3Blobs("napkin-test", "https://cdn.test", client=s3)
    assert b.get("clan/p_x/none") is None
    for k in ("clan/p_x/a.clan", "clan/p_x/b.clan", "clan/p_y/c.clan"):
        b.put(k, b"data", "application/vnd.clan+zip")
    rows = b.list_keys("clan/p_x/")
    assert [r["key"] for r in rows] == ["clan/p_x/a.clan", "clan/p_x/b.clan"] and rows[0]["bytes"] == 4
    assert rows[0]["modified"].endswith("Z")
    assert b.get("clan/p_x/a.clan") == b"data"
    b.delete(["clan/p_x/a.clan", "clan/p_x/b.clan"])
    assert [r["key"] for r in b.list_keys("clan/")] == ["clan/p_y/c.clan"]


def test_the_relay_hands_a_sound_to_the_worker_and_the_worker_answers_in_the_bucket(aws, monkeypatch):
    """handler._build with AUDIO_WORKER_FUNCTION, then worker.handler with its own secret (features/audio-elevenlabs.clan):
    no key yet, so nothing is sent and the answer says so."""
    import handler
    import worker
    from providers import base, elevenlabs
    _, s3 = aws
    s3.put_object(Bucket="napkin-test", Key="config.json", Body=b"{}")
    arn = boto3.client("secretsmanager", region_name="eu-west-1").create_secret(Name="sound", SecretString="PLACEHOLDER")["ARN"]
    for k, v in {"BUCKET": "napkin-test", "PUBLIC_BASE_URL": "https://cdn.test", "JOBS_TABLE": "jobs", "QUOTAS_TABLE": "quotas", "BLOCKED_TABLE": "blocked",
                 "SECRET_ARNS": "{}", "AUDIO_WORKER_FUNCTION": "sound-worker:live", "SECRET_ARN": arn, "NAPKIN_MODEL_API": "bedrock"}.items():
        monkeypatch.setenv(k, v)
    sent, real = [], boto3.client

    class Lam:
        def invoke(self, **kw):
            sent.append(kw)
    monkeypatch.setattr(boto3, "client", lambda name, *a, **kw: Lam() if name == "lambda" else real(name, *a, **{"region_name": "eu-west-1", **kw}))
    try:
        p = handler._build().registry.get("elevenlabs")
        base.set_job_context("vo", [])
        rid = p.submit({"provider": "elevenlabs", "model": "eleven_v4", "prompt": "Hi", "sound": {"voice": "v1"}})
        assert p.status(rid).state == "queued"
        assert sent[0]["FunctionName"] == "sound-worker:live" and sent[0]["InvocationType"] == "Event"

        class Context:
            def get_remaining_time_in_millis(self):
                return 900_000
        event = json.loads(sent[0]["Payload"])
        assert worker.handler(event, Context()) == {"ok": False, "ran": True}
        assert worker.handler(event, Context()) == {"ok": False, "ran": False}   # delivered twice, run once
        st = p.status(rid)
        assert st.state == "failed" and st.error_message == "Sound is not set up yet." and st.cost_usd == 0
    finally:
        elevenlabs.use_worker(None)
