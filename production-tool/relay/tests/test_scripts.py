import io
import json
import random
import sys
import threading
from pathlib import Path

import httpx
import pytest
from PIL import Image

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
sys.path.insert(0, str(SCRIPTS))

import runway_common  # noqa: E402
import runway_smoke  # noqa: E402
from runway_common import Assets, Budget, Runner, Tap, make_client  # noqa: E402

from contracts_dir import pricing  # noqa: E402
from providers import ProviderJob, ProviderOutput, Status, load_sheet  # noqa: E402
from providers.runway import RunwayProvider  # noqa: E402

KEY = "key_" + "0" * 128
ENV = {"RUNWAYML_API_SECRET": KEY}
IMG = "https://cdn.test/hero.png"
VID = "https://cdn.test/clip.mp4"
SIZE = (256, 256)


class Clock:
    t = 0.0

    def __call__(self):
        return self.t

    def sleep(self, s):
        self.t += s


@pytest.fixture
def clock():
    return Clock()


@pytest.fixture
def runtime(clock):
    return {"sleep": clock.sleep, "clock": clock, "rng": lambda: 0.0}


def _gradient() -> bytes:
    img = Image.new("RGB", SIZE)
    img.putdata([((x * 7) % 256, (y * 5) % 256, (x + y) % 256) for y in range(SIZE[1]) for x in range(SIZE[0])])
    out = io.BytesIO()
    img.save(out, format="PNG")
    return out.getvalue()


class Fake:
    """A stand-in for RunwayProvider: records submits, answers done at once."""
    name = "runway"

    def __init__(self, log, sheet=None, cost=0.05):
        self.log, self._sheet, self.cost = log, sheet or load_sheet("runway"), cost

    def capabilities(self):
        return self._sheet

    def submit(self, job: ProviderJob) -> str:
        with self.log["lock"]:
            self.log["jobs"].append((job, self._sheet["ops"][job.op]["model"]))
            return f"task-{len(self.log['jobs'])}"

    def status(self, rid):
        return Status("done", outputs=[ProviderOutput(f"https://out.test/{rid}.png", "image/png")],
                      cost_usd=self.cost)

    def cancel(self, rid):
        pass

    def organization(self):
        return {"tier": {"maxMonthlyCreditSpend": 100000}, "concurrency": {"veo3.1_fast": 10, "aleph2": None},
                "creditBalance": 500}


def fake_factory(log, cost=0.05):
    def factory(key, assets, tap, sheet=None):
        assert key == KEY
        return Fake(log, sheet, cost)
    return factory


def new_log():
    return {"jobs": [], "lock": threading.Lock()}


@pytest.fixture(autouse=True)
def no_real_network(monkeypatch):
    """Every test is offline: a request that reaches the real transport fails the test."""
    def refuse(self, request):
        pytest.fail(f"a test reached the network: {request.method} {request.url.host}")
    monkeypatch.setattr(httpx.HTTPTransport, "handle_request", refuse)


def test_the_network_guard_stops_the_default_fetch():
    with pytest.raises(pytest.fail.Exception):
        runway_common.fetch_bytes("https://example.test/x.png")


def no_http_factory(key, assets, tap, sheet=None):
    """A real adapter over a transport that fails the test if anything is sent."""
    def refuse(request):
        pytest.fail(f"dry run sent {request.method} {request.url}")
    return RunwayProvider(key, assets, make_client(tap, httpx.MockTransport(refuse)), sheet)


def run(module, argv, env=ENV, **kw):
    lines = []
    code = module.main(argv, env=env, out=lines.append, **kw)
    return code, "\n".join(lines)


# --- dry run

def test_dry_run_prints_the_plan_and_sends_nothing():
    def never(*a):
        pytest.fail("dry run fetched an input")

    code, text = run(runway_smoke, ["--image-url", IMG, "--video-url", VID], factory=no_http_factory, fetch=never)
    assert code == 0
    assert "estimated cost: $" in text and "dry run" in text
    assert KEY not in text and "set (132 chars)" in text


def test_dry_run_names_the_missing_inputs():
    _, text = run(runway_smoke, [], env={})
    assert "needs --image-url" in text and "needs --video-url" in text


def test_smoke_cost_estimate_comes_from_the_sheet():
    sheet = load_sheet("runway")
    _, text = run(runway_smoke, ["--ops", "clip,clip_edit"])
    # The smoke clip is 4 s (veo3.1, audio off: 80 credits); the clip edit is at its default 5 s input.
    total = pricing().op_usd(sheet, "clip", None, {"durationS": 4}) + pricing().op_usd(sheet, "clip_edit")
    assert total == 0.8 + 1.4 and f"estimated cost: ${total:.2f}" in text


# --- the key and the live gate

@pytest.mark.parametrize("module,argv", [
    (runway_smoke, ["--live", "--image-url", IMG, "--video-url", VID]),
    (runway_smoke, ["--org-only"]),
])
def test_live_without_the_key_refuses(module, argv):
    log = new_log()
    code, text = run(module, argv, env={}, factory=fake_factory(log))
    assert code == 2 and "RUNWAYML_API_SECRET is missing" in text and "source .env" in text
    assert log["jobs"] == []


def test_live_without_inputs_refuses_and_says_which():
    log = new_log()
    code, text = run(runway_smoke, ["--live"], factory=fake_factory(log))
    assert code == 2 and "--image-url" in text and "--video-url" in text
    assert log["jobs"] == []


def test_org_only_needs_no_live_and_submits_nothing(runtime):
    log = new_log()
    code, text = run(runway_smoke, ["--org-only"], factory=fake_factory(log), **runtime)
    assert code == 0 and "veo3.1_fast" in text and "concurrency 10" in text and "no limit" in text
    assert log["jobs"] == []
    assert KEY not in text


# --- smoke

def test_smoke_runs_each_op_and_sets_audio_off(runtime):
    log = new_log()
    code, text = run(runway_smoke, ["--live", "--image-url", IMG, "--video-url", VID],
                     factory=fake_factory(log), fetch=lambda url: _gradient(), **runtime)
    assert code == 0, text
    ops = [j.op for j, _ in log["jobs"]]
    assert ops == ["generate", "view", "frame", "region_edit", "clip", "clip_edit"]
    clip = next(j for j, _ in log["jobs"] if j.op == "clip")
    assert clip.audio is False and clip.duration_s == 4
    assert text.count("done") >= 5


def test_smoke_exits_non_zero_when_an_op_fails(runtime):
    class Failing(Fake):
        def status(self, rid):
            return Status("failed", error=runway_common.ProviderError("moderated", "no", False))

    code, text = run(runway_smoke, ["--live", "--ops", "generate"],
                     factory=lambda k, a, t, s=None: Failing(new_log(), s), **runtime)
    assert code == 1 and "moderated, not retried" in text


def test_a_moderated_job_is_submitted_once(runtime):
    log = new_log()

    class Moderated(Fake):
        def status(self, rid):
            return Status("failed", error=runway_common.ProviderError("moderated", "no", False))

    runner = Runner(Moderated(log), Budget(15), **runtime)
    rec = runner.run("x", runway_common.make_job(load_sheet("runway"), "generate", "a fox", ratio="1024:1024"))
    assert rec["state"] == "failed" and rec["error"]["code"] == "moderated" and len(log["jobs"]) == 1


def test_max_usd_stops_before_overspending(runtime):
    log = new_log()
    code, text = run(runway_smoke, ["--live", "--ops", "generate,view,frame", "--image-url", IMG,
                                    "--max-usd", "0.30"],
                     factory=fake_factory(log, cost=0.2), fetch=lambda url: _gradient(), **runtime)
    assert len(log["jobs"]) == 1  # a second $0.20 Gemini 3 Pro job would pass $0.30
    assert code == 1 and "--max-usd" in text


# --- the person-run live checks (features/runway-sheet-sync.clan); offline here, on fakes

def test_live_check_a_sends_aleph2_with_a_ranged_keyframe(runtime):
    bodies = []
    code, text = run(runway_smoke, ["--live", "--max-usd", "2", "--ops", "clip_edit", "--video-url", VID,
                                    "--input-s", "4", "--range", "1-3", "--keyframe-url", IMG],
                     factory=real_adapter_factory(bodies), fetch=lambda url: _gradient(), **runtime)
    assert code == 0, text
    assert "~$1.12" in text  # 4 s x 28 credits
    path, body = bodies[0]
    assert path == "/v1/video_to_video" and body["model"] == "aleph2" and body["videoUri"] == VID
    (frame,) = body["keyframes"]
    assert frame["range"] == {"start_seconds": 1, "end_seconds": 3} and frame["seconds"] == 2
    assert frame["uri"].startswith("data:image/")


def test_live_check_a_refuses_a_bad_range():
    code, text = run(runway_smoke, ["--ops", "clip_edit", "--range", "3-1"])
    assert code == 2 and "--range 3-1" in text


def test_live_check_b_stops_a_render_and_reads_the_balance(runtime):
    log, cancelled, balances = new_log(), [], iter([500, 500, 460])  # step 0, before, after

    class Stoppable(Fake):
        def cancel(self, rid):
            cancelled.append(rid)

        def organization(self):
            return {**super().organization(), "creditBalance": next(balances)}

    code, text = run(runway_smoke, ["--live", "--max-usd", "2", "--ops", "clip", "--model", "veo3.1_fast",
                                    "--duration", "4", "--image-url", IMG, "--cancel-after", "15"],
                     factory=lambda k, a, t, s=None: Stoppable(log, s), fetch=lambda url: _gradient(), **runtime)
    assert code == 0, text
    (job, _), = log["jobs"]
    assert (job.op, job.model, job.duration_s, job.audio) == ("clip", "veo3.1_fast", 4, False)
    assert cancelled == ["task-1"]
    assert "~$0.40" in text  # veo3.1_fast, 4 s, audio off: 40 credits
    assert "creditBalance 500 -> 460: CHARGED 40 credits" in text


def test_live_check_b_says_not_charged_when_the_balance_holds(runtime):
    class Free(Fake):
        def organization(self):
            return {**super().organization(), "creditBalance": 500}

    code, text = run(runway_smoke, ["--live", "--ops", "clip", "--model", "veo3.1_fast", "--duration", "4",
                                    "--image-url", IMG, "--cancel-after", "15"],
                     factory=lambda k, a, t, s=None: Free(new_log(), s), fetch=lambda url: _gradient(), **runtime)
    assert code == 0 and "500 -> 500: NOT charged" in text


def test_no_reader_of_a_flat_estimate_is_left():
    """estimateUsd is gone (features/runway-sheet-sync.clan): every price comes from contracts/pricing.py.
    Code and data only: the schema's and README's history may name the field they replaced."""
    root = Path(runway_smoke.__file__).resolve().parents[2]
    left = []
    for path in root.rglob("*"):
        if (path.is_file() and (path.suffix in (".py", ".ts", ".tsx") or
                                path.suffix == ".json" and not path.name.endswith(".schema.json"))
                and not any(p in path.parts for p in ("node_modules", ".venv", "dist", "results", "pkg"))
                and path.name not in ("test_scripts.py", "noPrices.test.ts")  # the guards themselves
                and "estimateUsd" in path.read_text(errors="ignore")):
            left.append(str(path.relative_to(root)))
    # The invalid example exists to prove the schema refuses the field.
    assert left == ["contracts/examples/invalid/capabilities.estimate-usd.json"], left


def test_the_cap_counts_jobs_in_flight():
    budget = Budget(0.10)
    budget.reserve(0.07)
    with pytest.raises(runway_common.BudgetExceeded):
        budget.reserve(0.07)
    budget.settle(0.07, 0.03)  # the first job cost less
    budget.reserve(0.07)


# --- polling and THROTTLED against the real adapter

def test_polls_no_faster_than_5_s_and_times_the_throttle(clock):
    tasks = iter(["THROTTLED", "THROTTLED", "RUNNING", "SUCCEEDED"])
    requests = []

    def handler(request):
        requests.append(request)
        if request.method == "POST":
            return httpx.Response(200, json={"id": "t1", "estimatedCost": {"credits": 60}})
        status = next(tasks)
        body = {"id": "t1", "status": status}
        if status == "SUCCEEDED":
            body.update(output=["https://r.test/o.mp4"], cost={"credits": 40})
        return httpx.Response(200, json=body)

    tap = Tap(clock)
    provider = RunwayProvider(KEY, Assets(), make_client(tap, httpx.MockTransport(handler)))
    assets = provider._assets
    sha = assets.add_url(IMG, "image/png")
    polls = []
    runner = Runner(provider, Budget(15), sleep=lambda s: (polls.append(s), clock.sleep(s))[1], clock=clock,
                    rng=lambda: 0.5, tap=tap)
    job = runway_common.make_job(provider.capabilities(), "clip", "she smiles", ratio="1280:720",
                                 duration_s=4, first_frame=sha)
    rec = runner.run("clip", job)
    assert rec["state"] == "done" and rec["cost_usd"] == 0.4 and rec["outputs"] == ["https://r.test/o.mp4"]
    assert all(s >= 5 for s in polls) and len(polls) == 4
    assert rec["throttled_s"] == pytest.approx(2 * (5 + 0.5 * runway_common.JITTER_S))
    post = json.loads(requests[0].content)
    assert post["audio"] is False and post["model"] == "veo3.1"
    assert requests[0].headers["Authorization"] == f"Bearer {KEY}"
    assert runner.budget.spent == pytest.approx(0.4)


def test_a_poll_that_runs_out_of_time_cancels_and_fails(clock):
    deleted = []

    def handler(request):
        if request.method == "POST":
            return httpx.Response(200, json={"id": "t1"})
        if request.method == "DELETE":
            deleted.append(request.url.path)
            return httpx.Response(204)
        return httpx.Response(200, json={"id": "t1", "status": "RUNNING"})

    provider = RunwayProvider(KEY, Assets(), make_client(None, httpx.MockTransport(handler)))
    runner = Runner(provider, Budget(15), sleep=clock.sleep, clock=clock, rng=lambda: 0.0)
    rec = runner.run("g", runway_common.make_job(provider.capabilities(), "generate", "a fox", ratio="1024:1024"),
                     timeout_s=30)
    assert rec["state"] == "failed" and "gave up" in rec["error"]["message"]
    assert deleted == ["/v1/tasks/t1"]


# --- helpers

def test_prepare_image_snaps_to_a_pro_ratio():
    img = Image.new("RGB", (900, 500), (10, 20, 30))
    out = io.BytesIO()
    img.save(out, format="PNG")
    png, ratio = runway_common.prepare_image(out.getvalue())
    assert ratio in runway_common.PRO_RATIOS and ratio == "1344:768"
    assert Image.open(io.BytesIO(png)).size == (1344, 768)


# --- images go inline, video inputs need https

LOCAL = "http://127.0.0.1:8765/character.png"


def real_adapter_factory(bodies):
    """The real adapter over a transport that records each POST body and answers a finished task."""
    def handler(request):
        if request.method == "POST":
            bodies.append((request.url.path, json.loads(request.content)))
            return httpx.Response(200, json={"id": f"t{len(bodies)}"})
        return httpx.Response(200, json={"id": "t", "status": "SUCCEEDED", "output": ["https://r.test/o.png"],
                                         "cost": {"credits": 5}})

    def factory(key, assets, tap, sheet=None):
        return RunwayProvider(key, assets, make_client(tap, httpx.MockTransport(handler)), sheet)
    return factory


def uris(body):
    return [r["uri"] for r in body["referenceImages"]]


def _noise() -> bytes:
    img = Image.frombytes("RGB", SIZE, random.Random(0).randbytes(SIZE[0] * SIZE[1] * 3))
    out = io.BytesIO()
    img.save(out, format="PNG")
    return out.getvalue()


def test_a_big_png_falls_back_to_a_jpeg_that_fits(monkeypatch):
    monkeypatch.setattr(runway_common, "DATA_URI_MAX", 150_000)
    source = _noise()  # about 190 KB as a PNG, far less as a JPEG
    assert runway_common._data_uri_len(len(source), "image/png") > 150_000
    data, mime = runway_common.fit_image(source)
    assert mime == "image/jpeg" and Image.open(io.BytesIO(data)).size == SIZE
    assert runway_common._data_uri_len(len(data), mime) <= 150_000
    assert Assets().upload(data, mime).url.startswith("data:image/jpeg;base64,")  # the real cap accepts it


def test_an_image_too_big_even_as_a_jpeg_is_shrunk(monkeypatch):
    monkeypatch.setattr(runway_common, "DATA_URI_MAX", 20_000)
    data, mime = runway_common.fit_image(_noise())
    assert Image.open(io.BytesIO(data)).size[0] < SIZE[0]
    assert runway_common._data_uri_len(len(data), mime) <= 20_000
    Assets().upload(data, mime)


def test_a_small_image_stays_a_full_size_png():
    data, mime = runway_common.fit_image(_gradient())
    assert mime == "image/png" and Image.open(io.BytesIO(data)).size == SIZE


def _transparent() -> bytes:
    img = Image.new("RGBA", (64, 64), (0, 0, 0, 0))  # hidden pixels are black
    img.paste((200, 30, 30, 255), (16, 16, 48, 48))
    out = io.BytesIO()
    img.save(out, format="PNG")
    return out.getvalue()


def test_a_transparent_source_is_laid_on_white_not_black():
    data, _ = runway_common.fit_image(_transparent())
    img = Image.open(io.BytesIO(data))
    assert img.getpixel((2, 2)) == (255, 255, 255) and img.getpixel((32, 32)) == (200, 30, 30)
    png, _ = runway_common.prepare_image(_transparent())
    assert Image.open(io.BytesIO(png)).getpixel((1, 1)) == (255, 255, 255)


def test_the_dry_run_shows_the_blocked_items_and_the_upload_and_spends_nothing():
    _, text = run(runway_smoke, ["--image-url", LOCAL, "--video-url", "http://x.test/v.mp4"], factory=no_http_factory,
                  fetch=lambda url: pytest.fail("dry run fetched"), transport=refusing_transport())
    assert text.count("BLOCKED: needs an https") == 1 and "dry run" in text
    (clip_line,) = [ln for ln in text.splitlines() if ln.startswith("  clip ")]
    assert "will upload the first frame to Runway (free, ephemeral)" in clip_line


def test_smoke_uploads_the_local_first_frame_and_blocks_only_the_clip_edit(runtime):
    bodies, uploads = [], []
    code, text = run(runway_smoke, ["--live", "--ops", "view,clip,clip_edit", "--image-url", LOCAL,
                                    "--video-url", "http://127.0.0.1/v.mp4"],
                     factory=real_adapter_factory(bodies), fetch=lambda url: _gradient(),
                     transport=upload_transport(uploads), **runtime)
    assert [path for path, _ in bodies] == ["/v1/text_to_image", "/v1/image_to_video"]
    assert uris(bodies[0][1])[0].startswith("data:image/png")
    assert bodies[1][1]["promptImage"] == [{"uri": RUNWAY_URI, "position": "first"}]
    assert len(uploads) == 2 and text.count("blocked") == 1 and code == 1
    assert KEY not in text


def test_smoke_clip_with_a_failed_upload_submits_nothing(runtime):
    bodies, uploads = [], []
    code, text = run(runway_smoke, ["--live", "--ops", "clip", "--image-url", LOCAL],
                     factory=real_adapter_factory(bodies), fetch=lambda url: _gradient(),
                     transport=upload_transport(uploads, fail_step=1), **runtime)
    assert bodies == [] and code == 1 and "failed" in text and KEY not in text


# --- the ephemeral upload of a clip's first frame

RUNWAY_URI = "runway://uploads/abc123"
FIELDS = {"key": "tmp/abc/first_frame.png", "policy": "p0l1cy", "x-amz-signature": "s1g"}
UPLOAD_URL = "https://s3.test/bucket"


def refusing_transport():
    def refuse(request):
        pytest.fail(f"sent {request.method} {request.url}")
    return httpx.MockTransport(refuse)


def upload_transport(log, fail_step=None):
    """Runway's two upload steps; every request is appended to `log`."""
    def handler(request):
        log.append(request)
        if request.url.path == "/v1/uploads":
            if fail_step == 1:
                return httpx.Response(403, text="no credits")
            return httpx.Response(200, json={"uploadUrl": UPLOAD_URL, "fields": FIELDS, "runwayUri": RUNWAY_URI})
        if fail_step == 2:
            return httpx.Response(400, text="<Error>bad policy</Error>")
        return httpx.Response(204)
    return httpx.MockTransport(handler)


def multipart_parts(request):
    """The (name, body) of each part of a multipart request, in order."""
    boundary = request.headers["content-type"].split("boundary=")[1].encode()
    parts = [p for p in request.content.split(b"--" + boundary) if b"Content-Disposition" in p]
    out = []
    for p in parts:
        head, _, body = p.partition(b"\r\n\r\n")
        name = head.split(b'name="')[1].split(b'"')[0].decode()
        out.append((name, body.rsplit(b"\r\n", 1)[0]))
    return out


def test_the_upload_asks_for_a_place_then_posts_every_field_and_the_file():
    log = []
    uri = runway_common.ephemeral_upload(make_client(transport=upload_transport(log)), KEY, _gradient(), "image/png",
                                         "first_frame.png")
    assert uri == RUNWAY_URI
    step1, step2 = log
    assert step1.method == "POST" and step1.url == "https://api.dev.runwayml.com/v1/uploads"
    assert json.loads(step1.content) == {"filename": "first_frame.png", "type": "ephemeral"}
    assert step1.headers["authorization"] == f"Bearer {KEY}" and step1.headers["x-runway-version"] == "2024-11-06"
    assert str(step2.url) == UPLOAD_URL and "authorization" not in step2.headers
    assert step2.headers["content-type"].startswith("multipart/form-data")
    parts = multipart_parts(step2)
    assert [n for n, _ in parts] == [*FIELDS, "file"]  # every field, the file last
    assert dict(parts[:-1]) == {k: v.encode() for k, v in FIELDS.items()}
    assert parts[-1][1].startswith(b"\x89PNG")


@pytest.mark.parametrize("step,message", [(1, "request failed: HTTP 403"), (2, "transfer failed: HTTP 400")])
def test_a_failed_upload_step_is_a_provider_error_without_the_key(step, message):
    log = []
    with pytest.raises(runway_common.ProviderError) as info:
        runway_common.ephemeral_upload(make_client(transport=upload_transport(log, fail_step=step)), KEY, b"x",
                                       "image/png", "first_frame.png")
    assert message in info.value.message and KEY not in info.value.message
    assert len(log) == step


def test_ephemeral_upload_errors_do_not_carry_the_key():
    def handler(request):
        return httpx.Response(500, text="boom")
    with pytest.raises(runway_common.ProviderError) as info:
        runway_common.ephemeral_upload(make_client(transport=httpx.MockTransport(handler)), KEY, b"x", "image/png",
                                       "first_frame.png")
    err = info.value
    assert err.code == "provider_failed" and err.retryable is False and KEY not in err.message
