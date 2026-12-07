"""Delayering phase 2b (features/delayering.clan): op delayer on the job ledger. A split runs through the provider path
(create -> dispatch -> submit -> poll -> fetch -> land) on Runway's real adapter over an httpx MockTransport answering
with the slice 0 probe's body B (synthetic PNGs at the recorded sizes and alpha bounds), or on the mock provider. The
read step is tests/test_layer_read.py. Offline: no provider or model is called."""

from __future__ import annotations

import io
import json
import os
import time
from pathlib import Path

import httpx
import pytest
from PIL import Image

import delayer
import service
from conftest import CDN, Harness, base_config, envelope
from contracts import api
from director import new_id
from identity import tenant_id
from providers import Registry
from providers._seam import Adapted, Resolver
from providers.mock import PROBE_B, MockProvider
from providers.runway import RunwayProvider

FIX = Path(__file__).parent / "fixtures" / "delayer"
PROBE = json.loads((FIX / "probe-B.json").read_text())
WORDS = "the oat milk carton, the headline, the logo, the button, the small print"


def picture(w: int = 1080, h: int = 1350, fmt: str = "JPEG", mode: str = "RGB") -> bytes:
    out = io.BytesIO()
    Image.new(mode, (w, h), (200, 120, 60) if mode == "RGB" else (200, 120, 60, 128)).save(out, format=fmt)
    return out.getvalue()


def sha_of(data: bytes) -> str:
    return delayer.sha_of(data)


class Runway:
    """Runway's API as an httpx handler: a POST makes task_1; its status is RUNNING `running` times, then the recorded
    probe B task (or `failure`). Every body sent is kept; the outputs are served from h.blobs.remote."""

    def __init__(self, task: dict | None = None, running: int = 1, failure: dict | None = None):
        self.task, self.running, self.failure = task or PROBE["task"], running, failure
        self.bodies: list[dict] = []
        self.polls = 0

    def __call__(self, req: httpx.Request) -> httpx.Response:
        if req.method == "POST":
            self.bodies.append(json.loads(req.content))
            return httpx.Response(200, json={"id": "task_1"})
        if req.method == "DELETE":
            return httpx.Response(204)
        self.polls += 1
        if self.polls <= self.running:
            return httpx.Response(200, json={"id": "task_1", "status": "RUNNING"})
        if self.failure:
            return httpx.Response(200, json={"id": "task_1", "status": "FAILED", **self.failure})
        return httpx.Response(200, json=self.task)


def serve_pngs(h: Harness, task: dict, pngs: list[dict]) -> None:
    for i, (url, png) in enumerate(zip(task["output"], pngs)):
        h.blobs.remote[url] = png.get("data") or delayer.synthetic_png(png["w"], png["h"], png.get("alpha_bbox"), i)


def relay(provider: str = "runway", runway: Runway | None = None, **flags) -> Harness:
    cfg = base_config()
    cfg["routing"] = {**cfg["routing"], "delayer": [provider]}
    cfg["flags"] = {**cfg.get("flags", {}), "layers": True, **flags}
    cfg["quotas"] = {"image": 1000, "video": 1000, "render": 1000}
    h = Harness(cfg, providers=())
    reg = Registry()
    if provider == "runway":
        h.runway = runway or Runway()
        reg.register(Adapted(RunwayProvider("rw-key", Resolver(), client=httpx.Client(transport=httpx.MockTransport(h.runway)))))
        serve_pngs(h, h.runway.task, PROBE["pngs"])
    else:
        reg.register(Adapted(MockProvider(Resolver(), h.blobs.fetch, delay_s=0)))
    h.relay.registry = reg
    return h


def upload(h: Harness, data: bytes, team: str = "blue", where: str = "in") -> str:
    sha = sha_of(data)
    h.blobs.objects[f"{where}/{sha}"] = (data, "image/jpeg")
    h.store.hold(tenant_id(team), sha)
    return sha


def split_request(image: str, **dl) -> dict:
    return {**envelope("delayer", new_id("job")), "node": {"kind": "frame", "id": new_id("frame")},
            "input": {"delayer": {"step": "split", "image": image, **dl}}}


def read_request(split_job: str) -> dict:
    return {**envelope("delayer", new_id("job")), "node": {"kind": "frame", "id": new_id("frame")},
            "input": {"delayer": {"step": "read", "split_job": split_job}}}


def run(h: Harness, tok: str, req: dict, polls: int = 12) -> dict:
    _, job = h.call("POST", "/jobs", req, tok, expect=200)
    for _ in range(polls):
        if job["state"] in service.TERMINAL:
            break
        h.clock.tick(10)
        job = h.poll(tok, job["jobId"])
    return job


# ── the split on Runway ───────────────────────────────────────────────────────────────────────────
def test_a_split_runs_through_runway_and_lands_the_layers():
    h = relay()
    tok = h.as_person()
    image = upload(h, picture())
    _, job = h.call("POST", "/jobs", split_request(image, words=WORDS), tok, expect=200)
    assert job["state"] == "submitted" and job["crew"] == "rhea" and job["quotaClass"] == "image"
    assert job["model"] == "seedream5.5_layers" and job["inputHashes"] == [image]
    assert job["cost"]["reserved"] == 0.33  # 8 images at 2k plus the source, what Runway holds (UAT 2026-12-07)
    (body,) = h.runway.bodies
    assert body == {"model": "seedream5.5_layers", "referenceImages": [{"uri": f"{CDN}/in/{image}"}], "resolution": "2k",
                    "promptText": WORDS, "maxImages": 8}
    for _ in range(4):
        h.clock.tick(10)
        job = h.poll(tok, job["jobId"])
        if job["state"] == "completed":
            break
    assert job["state"] == "completed", job
    assert job["cost"]["confirmed"] == 0.25 and job["kind"] == "generated"  # settles to what came back (probe B)
    layers = job["layers"]
    expected = delayer.normalise(delayer.raw_layers(PROBE["task"]),
                                 [h.blobs.remote[u] for u in PROBE["task"]["output"]], 1080, 1350)
    assert [(x["z"], x["name"], x["kind"], x["box"]) for x in layers["layers"]] == \
        [(x.z, x.name, x.kind, x.box) for x in expected]
    assert layers["source"] == image and (layers["w"], layers["h"]) == (1080, 1350) and layers["model"] == "seedream5.5_layers"
    assert layers["layers"][0]["guessed"] is True and layers["layers"][2]["words"].startswith("Oat milk")
    # outputs: the layers' refs, bottom first, each a PNG we hold for the agency; no provider URL, no "layer" key
    assert [o["sha256"] for o in job["outputs"]] == [x["asset"] for x in layers["layers"]]
    for o in job["outputs"]:
        assert set(o) <= {"sha256", "url", "mime", "bytes", "w", "h"} and o["url"].startswith(f"{CDN}/out/")
        assert f"out/{o['sha256']}" in h.blobs.objects and h.store.holds(tenant_id("blue"), o["sha256"])
    assert not h.contracts.errors(api("Job"), job)


def test_a_button_split_from_its_pill_lands_as_one_layer_and_the_base_is_filled_behind():
    """The live check (2026-12-06): Seedream gave the Kestrel button's words a layer of their own and left the green
    pill in the base. The land joins them (delayer.join_buttons), finding the pill in the picture the agency holds."""
    import copy

    import test_delayer_buttons as tb

    poster = tb.dp.kestrel_oat()
    words_png, words_box = tb.layer_of(tb.button_words)
    task = copy.deepcopy(PROBE["task"])
    task["layers"][1]["name"] = tb.WORDS_ONLY  # output 1 was probe B's button, pill and words together
    task["layers"][1]["boundingBox"]["absolute"] = words_box
    pngs = [dict(p) for p in PROBE["pngs"]]
    pngs[1] = {"data": words_png}
    raw_base = tb.base_of(poster, "kept")
    pngs[5] = {"data": raw_base}
    h = relay(runway=Runway(task=task, running=0))
    serve_pngs(h, task, pngs)
    tok = h.as_person()
    job = run(h, tok, split_request(upload(h, tb._jpeg(poster)), words=WORDS))
    assert job["state"] == "completed", job
    layers = job["layers"]["layers"]
    button = next(x for x in layers if x.get("words") == tb.BUTTON)
    assert (button["name"], button["kind"], button["z"]) == ("Button", "graphic", 4)
    assert abs(button["box"]["x"] - tb.PILL[0]) <= 3 and abs(button["box"]["w"] - (tb.PILL[2] - tb.PILL[0])) <= 6
    img = Image.open(io.BytesIO(h.blobs.objects[f"out/{button['asset']}"][0])).convert("RGBA")
    assert tb.near(img.getpixel((round(img.width * 0.05), img.height // 2)), tb.GREEN)
    base = layers[0]
    assert base["asset"] != sha_of(raw_base) and f"out/{base['asset']}" in h.blobs.objects  # filled behind, kept
    assert [o["sha256"] for o in job["outputs"]] == [x["asset"] for x in layers]
    assert all(h.store.holds(tenant_id("blue"), x["asset"]) for x in layers)
    assert not h.contracts.errors(api("Job"), job)


def test_with_no_words_the_house_words_go():
    h = relay()
    tok = h.as_person()
    run(h, tok, split_request(upload(h, picture())))
    assert h.runway.bodies[0]["promptText"] == delayer.HOUSE_WORDS


def test_pro_holds_85_and_takes_no_max_images():
    h = relay()
    tok = h.as_person()
    _, job = h.call("POST", "/jobs", split_request(upload(h, picture()), model="seedream5_pro_layers", max_layers=8), tok, expect=200)
    assert job["model"] == "seedream5_pro_layers" and job["cost"]["reserved"] == 0.85
    assert "maxImages" not in h.runway.bodies[0] and h.runway.bodies[0]["model"] == "seedream5_pro_layers"


def test_fewer_layers_and_1k_hold_less():
    h = relay()
    tok = h.as_person()
    _, job = h.call("POST", "/jobs", split_request(upload(h, picture()), max_layers=4, resolution="1k"), tok, expect=200)
    assert job["cost"]["reserved"] == 0.11 and h.runway.bodies[0]["maxImages"] == 5  # probe A's hold


def test_a_model_that_cannot_split_is_refused_before_any_spend():
    h = relay()
    tok = h.as_person()
    _, out = h.call("POST", "/jobs", split_request(upload(h, picture()), model="gemini_image3_pro"), tok, expect=400)
    assert out["error"]["code"] == "invalid_input" and "cannot split" in out["error"]["message"]
    assert not h.runway.bodies


def test_auto_is_ignored_the_split_runs_on_its_own_model():
    h = relay()
    tok = h.as_person()
    _, job = h.call("POST", "/jobs", {**split_request(upload(h, picture())), "autoModel": True}, tok, expect=200)
    assert job["model"] == "seedream5.5_layers" and "autoModel" not in job and job["cost"]["reserved"] == 0.33


# ── the guards ────────────────────────────────────────────────────────────────────────────────────
def test_a_webp_goes_as_a_png_copy_of_ours():
    h = relay()
    tok = h.as_person()
    webp = picture(fmt="WEBP")
    image = upload(h, webp)
    job = run(h, tok, split_request(image))
    assert job["state"] == "completed"
    uri = h.runway.bodies[0]["referenceImages"][0]["uri"]
    assert uri.startswith(f"{CDN}/ads/scratch/{job['jobId']}/source.png")
    sent = h.blobs.objects[uri[len(CDN) + 1:]][0]
    assert sent[:4] == b"\x89PNG" and Image.open(io.BytesIO(sent)).size == (1080, 1350)
    assert job["layers"]["source"] == image  # the person's picture is what was split


@pytest.mark.parametrize("w,h_,says", [(400, 400, "at least 512x512"), (9000, 1000, "at most 8000")])
def test_a_picture_runway_would_refuse_fails_unbilled_in_plain_words(w, h_, says):
    h = relay()
    tok = h.as_person()
    job = run(h, tok, split_request(upload(h, picture(w, h_, fmt="PNG"))))
    assert job["state"] == "failed" and job["error"]["code"] == "invalid_input" and says in job["error"]["message"]
    assert job["cost"]["reserved"] == 0 and "confirmed" not in job["cost"] and not h.runway.bodies
    assert h.store.counters(f"{job['participantId']}#{job['createdAt'][:10]}").get("image", 0) == 0  # the quota came back


def test_a_picture_the_agency_does_not_hold_is_refused():
    h = relay()
    tok = h.as_person()
    data = picture()
    h.blobs.objects[f"in/{sha_of(data)}"] = (data, "image/jpeg")  # bytes there, but another agency's
    _, out = h.call("POST", "/jobs", split_request(sha_of(data)), tok, expect=400)
    assert out["error"]["message"] == service.SPLIT_NOT_OURS and not h.runway.bodies


def test_a_moderated_split_fails_billed_and_is_never_sent_again():
    h = relay(runway=Runway(failure={"failureCode": "SAFETY.INPUT.IMAGE", "failure": "The picture was refused.",
                                     "cost": {"credits": 3}}))
    tok = h.as_person()
    job = run(h, tok, split_request(upload(h, picture())))
    assert job["state"] == "failed" and job["error"]["code"] == "moderated" and job["error"]["retryable"] is False
    assert job["error"].get("providerCode") == "SAFETY.INPUT.IMAGE"
    assert job["cost"]["reserved"] == 0.33  # billed: the hold stays spent
    for _ in range(3):
        h.clock.tick(30)
        h.poll(tok, job["jobId"])
    assert len(h.runway.bodies) == 1


def test_flags_layers_off_answers_flag_off():
    h = relay(layers=False)
    tok = h.as_person()
    _, out = h.call("POST", "/jobs", split_request(upload(h, picture())), tok, expect=403)
    assert out["error"]["code"] == "flag_off" and "layers" in out["error"]["message"]
    _, out = h.call("POST", "/jobs", read_request(new_id("job")), tok, expect=403)
    assert out["error"]["code"] == "flag_off"


# ── the land: resumable, and within the room ─────────────────────────────────────────────────────
class SlowBlobs:
    """Every copy and every kept picture takes `s` seconds of the relay's clock."""

    def __init__(self, h: Harness, s: float):
        self.h, self.s, self.fetched = h, s, []
        self._fetch, self._put = h.blobs.fetch, h.blobs.put
        h.blobs.fetch, h.blobs.put = self.fetch, self.put

    def fetch(self, url):
        self.fetched.append(url)
        self.h.clock.tick(self.s)
        return self._fetch(url)

    def put(self, key, data, mime):
        if key.startswith("out/"):
            self.h.clock.tick(self.s)
        return self._put(key, data, mime)


def test_a_land_short_of_room_stops_and_the_next_poll_carries_on_copying_nothing_twice():
    plain = relay()
    tok = plain.as_person()
    want = run(plain, tok, split_request(upload(plain, picture())))
    h = relay()
    tok = h.as_person()
    _, job = h.call("POST", "/jobs", split_request(upload(h, picture())), tok, expect=200)
    slow = SlowBlobs(h, 9.0)
    paused = 0
    for _ in range(20):
        h.clock.tick(10)
        job = h.poll(tok, job["jobId"])
        if job["state"] == "completed":
            break
        if h.store.get_job(job["jobId"]).get("_layerCopies"):
            paused += 1
    assert job["state"] == "completed" and paused >= 2
    assert job["layers"] == want["layers"] and job["cost"]["confirmed"] == 0.25
    provider_urls = [u for u in slow.fetched if u.startswith("https://runway-output.example/")]
    assert sorted(provider_urls) == sorted(set(provider_urls)) and len(provider_urls) == 6
    assert not h.store.get_job(job["jobId"]).get("_layerMade")


_NOISE: dict = {}


def _noisy_layer(w: int, h: int, bbox: list[int]) -> bytes:
    """A layer PNG that does not compress (noise inside its alpha bounds): the worst case for decoding and cropping."""
    key = (w, h, tuple(bbox))
    if key not in _NOISE:
        img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
        x0, y0, x1, y1 = bbox
        img.paste(Image.frombytes("RGB", (x1 - x0, y1 - y0), os.urandom((x1 - x0) * (y1 - y0) * 3)).convert("RGBA"), (x0, y0))
        out = io.BytesIO()
        img.save(out, format="PNG", compress_level=1)
        _NOISE[key] = out.getvalue()
    return _NOISE[key]


def test_a_ten_layer_land_of_4000_px_pngs_fits_in_one_poll():
    layers = [{"uri": f"https://runway-output.example/l{i}.png", "name": f"Layer {10 - i}", "zIndex": 10 - i,
               "boundingBox": {"absolute": [0, i * 200, 1800, i * 200 + 420], "normalized": [0, 0, 1000, 1000]}}
              for i in range(10)]
    layers.append({"uri": "https://runway-output.example/base.png", "name": "Base image", "zIndex": 0})
    task = {"id": "task_1", "status": "SUCCEEDED", "output": [x["uri"] for x in layers], "layers": layers,
            "cost": {"credits": 45}}
    h = relay(runway=Runway(task=task, running=0))
    pngs = [{"data": _noisy_layer(4000, 1100, [300, 150, 3800, 950])} for _ in range(10)]
    pngs.append({"data": delayer.synthetic_png(1832, 2290, None)})
    serve_pngs(h, task, pngs)
    tok = h.as_person()
    _, job = h.call("POST", "/jobs", split_request(upload(h, picture()), max_layers=10), tok, expect=200)
    h.clock.tick(10)
    started = time.monotonic()
    job = h.poll(tok, job["jobId"])
    took = time.monotonic() - started
    assert job["state"] == "completed" and len(job["layers"]["layers"]) == 11
    assert all(max(x["px"]["w"], x["px"]["h"]) <= delayer.OUT_LONG_SIDE for x in job["layers"]["layers"])
    assert took < service.ROOM_S - service.LAND_RESERVE_S, took  # one poll, inside the request's room


# ── the mock provider ─────────────────────────────────────────────────────────────────────────────
def test_the_mock_answers_with_the_probe_split():
    h = relay("mock")
    tok = h.as_person()
    job = run(h, tok, split_request(upload(h, picture())))
    assert job["state"] == "completed" and job["kind"] == "mock" and job["provider"] == "mock"
    assert [x["name"] for x in job["layers"]["layers"]] == ["Background", "Kestrel oat milk carton", "Headline and subhead",
                                                            "Kestrel logo with dark green bird icon and text",
                                                            "Dark green rounded button with white text", "Small print at the bottom"]


def test_the_mock_carries_the_probe_as_recorded():
    """The mock ships in the Lambda bundle, so it embeds probe B rather than read tests/fixtures: held equal here."""
    assert PROBE_B["layers"] == [{k: v for k, v in x.items() if k != "uri"} for x in PROBE["task"]["layers"]]
    assert PROBE_B["pngs"] == [{k: p[k] for k in ("w", "h", "alpha_bbox")} for p in PROBE["pngs"]]
