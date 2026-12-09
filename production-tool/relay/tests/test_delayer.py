"""Delayering phase 1 (features/delayering.clan): the request, the guards, the Runway splitter, the mock, the
resumable land and the normaliser, held to the slice 0 probe's recorded bodies (tests/fixtures/delayer)."""

from __future__ import annotations

import io
import json
import threading
from pathlib import Path

import httpx
import pytest
from PIL import Image

import delayer
from contracts_dir import contracts_dir
from delayer import (
    HOUSE_WORDS, Landed, MockSplitter, PassthroughReader, RawLayer, RunwaySplitter, credits_for, hold_credits,
    kind_of, land, name_and_words, normalise, prepare_source, result_of, sha_of, split_body,
)
from providers.types import ProviderError

FIX = Path(__file__).parent / "fixtures" / "delayer"
PROBES = {k: json.loads((FIX / f"probe-{k}.json").read_text()) for k in "ABC"}


def _img(w: int, h: int, fmt: str = "PNG", mode: str = "RGB") -> bytes:
    out = io.BytesIO()
    Image.new(mode, (w, h), (200, 100, 50, 128) if mode == "RGBA" else (200, 100, 50)).save(out, format=fmt)
    return out.getvalue()


def _split(probe: dict):
    m = MockSplitter(probe)
    st = m.status(m.submit({}))
    return st, normalise(st.layers, [layer.data for layer in st.layers], probe["source"]["w"], probe["source"]["h"])


# ── the request and its price ─────────────────────────────────────────────────────────────────────
def test_the_probe_costs_are_what_the_price_rules_say():
    """Runway charged A 11, B 25 and C 50 credits: the returned images at the tier's price, plus 0.8 on 5.5."""
    for probe in PROBES.values():
        images = len(probe["task"]["output"])
        call = probe["call"]
        assert credits_for(call["model"], images, call["resolution"]) == probe["cost_credits"]


def test_the_default_split_holds_33_credits_and_pro_holds_85():
    # UAT 2026-12-07: Runway returned (and billed) all 13 images twice at 12 layers; the default is 7 (maxImages 8).
    assert hold_credits("seedream5.5_layers") == 33           # 8 images at 2k, plus the source
    assert hold_credits("seedream5.5_layers", 12, "2k") == 53  # owner Q4's 12 layers, still allowed
    assert hold_credits("seedream5.5_layers", 4, "1k") == 11  # probe A's hold
    assert hold_credits("seedream5_pro_layers", 12, "2k") == 85  # Pro takes no maxImages: 17 are held


def test_the_body_sends_the_persons_words_as_they_are_and_the_house_words_otherwise():
    body = split_body("runway://abc", "the bottle, the headline")
    assert body == {"model": "seedream5.5_layers", "referenceImages": [{"uri": "runway://abc"}], "resolution": "2k",
                    "promptText": "the bottle, the headline", "maxImages": 8}
    assert split_body("runway://abc")["promptText"] == HOUSE_WORDS
    assert split_body("runway://abc", "   ")["promptText"] == HOUSE_WORDS
    pro = split_body("runway://abc", model="seedream5_pro_layers")
    assert "maxImages" not in pro and pro["model"] == "seedream5_pro_layers"


@pytest.mark.parametrize("kw, words", [({"max_layers": 25}, "1 to 24"), ({"max_layers": 0}, "1 to 24"),
                                       ({"resolution": "4k"}, "1k, 1.5k or 2k"), ({"model": "seedream5.5"}, "cannot split"),
                                       ({"words": "x" * 4001}, "4000 characters")])
def test_a_body_refuses_what_runway_would_refuse(kw, words):
    with pytest.raises(ProviderError) as e:
        split_body("runway://abc", **kw)
    assert e.value.code == "invalid_input" and words in e.value.message


# ── the guards, before any spend ─────────────────────────────────────────────────────────────────
def test_png_and_jpeg_pass_unchanged():
    png, jpg = _img(600, 600), _img(600, 600, "JPEG")
    assert prepare_source(png).data == png and prepare_source(png).mime == "image/png"
    assert prepare_source(jpg).data == jpg and prepare_source(jpg).mime == "image/jpeg"


def test_webp_becomes_png_and_transparency_is_laid_on_white():
    src = prepare_source(_img(700, 600, "WEBP"))
    assert src.mime == "image/png" and src.converted and (src.w, src.h) == (700, 600)
    clear = prepare_source(_img(600, 600, "PNG", "RGBA"))
    assert clear.converted and Image.open(io.BytesIO(clear.data)).mode == "RGB"


@pytest.mark.parametrize("w, h, words", [(511, 512, "at least 512x512"), (8001, 600, "at most 8000"),
                                         (600, 400, "at least 512x512"), (8000, 480, "16 to 1")])
def test_a_picture_runway_would_refuse_is_refused_in_plain_words(w, h, words):
    with pytest.raises(ProviderError) as e:
        prepare_source(_img(w, h, "JPEG"))
    assert e.value.code == "invalid_input" and e.value.source == "input" and words in e.value.message


def test_a_file_that_is_no_picture_is_refused():
    with pytest.raises(ProviderError) as e:
        prepare_source(b"not a picture")
    assert e.value.code == "invalid_input"


# ── the Runway splitter ──────────────────────────────────────────────────────────────────────────
def _runway(handler) -> RunwaySplitter:
    return RunwaySplitter("key", httpx.Client(transport=httpx.MockTransport(handler)))


def test_the_runway_splitter_posts_the_body_and_reads_the_probe_reply():
    seen = []
    probe = PROBES["B"]

    def handler(req: httpx.Request) -> httpx.Response:
        seen.append(req)
        if req.method == "POST":
            return httpx.Response(200, json={"id": "task-1"})
        return httpx.Response(200, json=probe["task"])

    sp = _runway(handler)
    body = split_body("runway://abc", "the carton")
    assert sp.submit(body) == "task-1"
    assert seen[0].url.path == "/v1/text_to_image" and json.loads(seen[0].content) == body
    assert seen[0].headers["X-Runway-Version"] == "2024-11-06"
    st = sp.status("task-1")
    assert st.state == "done" and st.cost_usd == 0.25 and len(st.layers) == 6
    assert st.layers[0].name.startswith("Small print") and st.layers[0].box == [0, 1988, 1162, 2290]
    assert st.layers[-1].name == "Base image" and st.layers[-1].box is None and st.layers[-1].z == 0


def test_a_moderated_split_fails_billed_and_is_never_retried():
    def handler(req):
        return httpx.Response(200, json={"id": "t", "status": "FAILED", "failureCode": "SAFETY.INPUT.IMAGE",
                                         "failure": "flagged", "cost": {"credits": 13}})

    st = _runway(handler).status("t")
    assert st.state == "failed" and st.error.code == "moderated" and not st.error.retryable and st.cost_usd == 0.13


def test_a_running_split_and_a_busy_runway():
    assert _runway(lambda r: httpx.Response(200, json={"id": "t", "status": "THROTTLED"})).status("t").state == "queued"
    assert _runway(lambda r: httpx.Response(200, json={"id": "t", "status": "RUNNING"})).status("t").state == "running"
    with pytest.raises(ProviderError) as e:
        _runway(lambda r: httpx.Response(429, json={"error": "busy"}, headers={"Retry-After": "7"})).status("t")
    assert e.value.retryable and e.value.retry_after_s == 7


def test_a_success_with_no_pictures_is_a_failure():
    st = _runway(lambda r: httpx.Response(200, json={"id": "t", "status": "SUCCEEDED", "output": [],
                                                     "cost": {"credits": 1}})).status("t")
    assert st.state == "failed" and st.error.code == "provider_failed"


def test_a_refused_body_is_invalid_input():
    with pytest.raises(ProviderError) as e:
        _runway(lambda r: httpx.Response(400, json={"error": "bad", "issues": [{"path": ["maxImages"],
                                                                                "message": "too big"}]})).submit({})
    assert e.value.code == "invalid_input" and "maxImages too big" in e.value.message


# ── landing ──────────────────────────────────────────────────────────────────────────────────────
def test_land_copies_every_output_and_resumes_after_the_room_runs_out():
    st, _ = _split(PROBES["C"])
    for layer in st.layers:  # as Runway gives them: URLs to fetch
        layer.data, layer.url = None, f"https://out.test/{layer.url.rsplit('/', 1)[1]}"
    pictures = {f"https://out.test/{i}": delayer.synthetic_png(40, 30, [0, 0, 40, 30], i) for i in range(len(st.layers))}
    kept: dict[str, bytes] = {}
    t = [0.0]
    lock = threading.Lock()

    def fetch(url):
        with lock:
            t[0] += 10.0  # each copy takes 10 s of the room
        return pictures[url]

    def keep(data, mime):
        kept[sha_of(data)] = data
        return sha_of(data)

    done: dict[int, Landed] = {}
    finished = land(st.layers, fetch, keep, done, room_s=25, clock=lambda: t[0], workers=1)
    assert not finished and 0 < len(done) < len(st.layers)  # stopped inside the room
    t[0] = 0.0
    while not land(st.layers, fetch, keep, done, room_s=25, clock=lambda: t[0], workers=1):
        t[0] = 0.0
    assert sorted(done) == list(range(len(st.layers))) and len(kept) == len(st.layers)


def test_land_does_not_copy_twice():
    st, _ = _split(PROBES["A"])
    calls = []

    def keep(data, mime):
        calls.append(mime)
        return sha_of(data)

    done: dict[int, Landed] = {}
    assert land(st.layers, lambda u: b"", keep, done, room_s=50)
    assert land(st.layers, lambda u: b"", keep, done, room_s=50)
    assert len(calls) == len(st.layers) and set(calls) == {"image/png"}


# ── the normaliser, on the probe's bodies ────────────────────────────────────────────────────────
@pytest.mark.parametrize("key", "ABC")
def test_the_base_is_the_background_at_the_bottom_and_covers_the_source(key):
    probe = PROBES[key]
    st, layers = _split(probe)
    assert [layer.z for layer in layers] == list(range(len(layers)))
    bg = layers[0]
    assert bg.kind == "background" and bg.guessed and bg.name == "Background"
    assert bg.box == {"x": 0, "y": 0, "w": 1080, "h": 1350}
    assert bg.px == (probe["pngs"][-1]["w"], probe["pngs"][-1]["h"])  # the base came last, with no box
    assert len(layers) == len(probe["task"]["output"])


def test_a_layer_is_its_visible_pixels_mapped_through_its_box_into_the_source():
    """Probe A, the button ('Layer 4'): box [0, 901, 481, 1118] of a 916x1145 base, a 1524x688 PNG whose
    visible pixels are (191, 235)-(1317, 445). On the 1080x1350 poster the button was drawn at (72, 1150)-(492, 1226)."""
    _, layers = _split(PROBES["A"])
    button = layers[-1]
    assert button.z == 4
    x, y, w, h = (button.box[k] for k in "xywh")
    assert abs(x - 72) < 3 and abs(y - 1150) < 3 and abs(x + w - 492) < 3 and abs(y + h - 1226) < 3
    assert button.px == (1317 - 191, 445 - 235)  # cropped to what shows, at its own resolution


def test_pro_boxes_are_tight_and_map_the_same_way():
    """Probe C's 'CTA button': box [123, 1976, 847, 2109] of a 1856x2320 base, a 2213x406 PNG visible to its edges."""
    _, layers = _split(PROBES["C"])
    cta = next(layer for layer in layers if layer.model_name == "CTA button")
    assert cta.kind == "graphic" and cta.name == "CTA button"
    k = 1080 / 1856
    assert cta.box == pytest.approx({"x": 123 * k, "y": 1976 * 1350 / 2320, "w": 724 * k, "h": 133 * 1350 / 2320}, abs=0.02)


def test_names_that_quote_words_give_text_layers_their_words():
    _, layers = _split(PROBES["B"])
    by = {layer.name: layer for layer in layers}
    head = by["Headline and subhead"]
    assert head.kind == "text" and head.words == "Oat milk that tastes of oats.\nGrown and milled in Cork."
    assert by["Kestrel oat milk carton"].kind == "product" and by["Kestrel oat milk carton"].words is None
    assert by["Dark green rounded button with white text"].kind == "graphic"
    assert by["Kestrel logo with dark green bird icon and text"].kind == "logo"
    assert by["Small print at the bottom"].words.startswith("Kestrel Oat Ltd.")


def test_generic_names_give_way_to_the_kind():
    assert name_and_words("Layer 3") == (None, None)
    assert name_and_words("Base image") == ("Base image", None)
    assert name_and_words("Headline_ “Every drop”") == ("Headline", "Every drop")
    _, layers = _split(PROBES["A"])
    assert [layer.name for layer in layers[1:]] == ["Object"] * 4  # no words, no names: the read step names them
    assert kind_of("Glass water pitcher", False) == "product" and kind_of("Main headline text", False) == "text"
    assert kind_of("Bottom dark navy banner", False) == "graphic" and kind_of("Wooden table surface", False) == "background"
    assert kind_of("Layer 2", True) == "text" and kind_of("Layer 2", False) == "object"


def test_a_layer_with_nothing_visible_is_dropped_and_one_with_no_box_is_full_canvas():
    base = delayer.synthetic_png(100, 125, None)
    empty = delayer.synthetic_png(50, 50, [0, 0, 1, 1])
    empty_img = Image.open(io.BytesIO(empty)).convert("RGBA")
    empty_img.putalpha(0)
    buf = io.BytesIO()
    empty_img.save(buf, format="PNG")
    full = delayer.synthetic_png(200, 250, [100, 50, 200, 250])
    raw = [RawLayer("u0", "Layer 2", 2, None), RawLayer("u1", "Layer 1", 1, [0, 0, 50, 50]),
           RawLayer("u2", "Base image", 0, None)]
    layers = normalise(raw, [full, buf.getvalue(), base], 1000, 1250)
    # the base is the lowest boxless entry; the first boxless one with a higher z is full-canvas
    assert len(layers) == 2 and layers[0].kind == "background"
    assert layers[1].box == {"x": 500.0, "y": 250.0, "w": 500.0, "h": 1000.0}


def test_a_long_layer_is_kept_under_4096_pixels():
    big = delayer.synthetic_png(5000, 400, [0, 0, 5000, 400])
    base = delayer.synthetic_png(1000, 1000, None)
    layers = normalise([RawLayer("a", "Text", 1, [0, 0, 1000, 80]), RawLayer("b", "Base image", 0, None)],
                       [big, base], 1000, 1000)
    assert max(layers[1].px) == 4096 and layers[1].box["w"] == 1000.0


def test_the_result_matches_the_contract_and_the_example():
    from jsonschema import Draft202012Validator
    from referencing import Registry, Resource
    root = contracts_dir()
    base = "https://napkin.ie/production-tool/contracts/"
    reg = Registry().with_resources((base + p.name, Resource.from_contents(json.loads(p.read_text())))
                                    for p in root.glob("*.schema.json"))
    validator = Draft202012Validator({"$ref": base + "layer-stack.schema.json#/$defs/delayerResult"}, registry=reg)
    _, layers = _split(PROBES["B"])
    shas = [sha_of(layer.png) for layer in layers]
    import hashlib
    source = "sha256:" + hashlib.sha256(b"poster-kestrel-oat").hexdigest()
    result = result_of(layers, shas, source, 1080, 1350, "seedream5.5_layers")
    assert list(validator.iter_errors(result)) == []
    # The example is compared whole except each layer's `asset`: that is the sha256 of PNG bytes Pillow
    # wrote, and the bytes depend on the zlib behind Pillow (zlib-ng on macOS wheels, classic zlib on the
    # Linux CI image), so the same picture hashes differently per platform. Each asset is held to the
    # hash of its own layer instead, so a result can never name a picture it did not land.
    example = json.loads((root / "examples" / "delayer-result.probe-b.json").read_text())
    assert [item["asset"] for item in result["layers"]] == shas
    assert len(example["layers"]) == len(result["layers"])
    for item, listed in zip(result["layers"], example["layers"]):
        assert {**item, "asset": None} == {**listed, "asset": None}
    assert {**result, "layers": None} == {**example, "layers": None}
    assert all(item["asset"].startswith("sha256:") for item in result["layers"])  # no provider URL in a result


def test_the_passthrough_reader_keeps_names_kinds_and_words():
    _, layers = _split(PROBES["B"])
    result = result_of(layers, [sha_of(layer.png) for layer in layers], "sha256:" + "0" * 64, 1080, 1350, "m")
    read = PassthroughReader().read(result)
    assert read["read_by"] == "rules" and len(read["read"]) == 6
    assert read["read"][2] == {"z": 2, "name": "Headline and subhead", "kind": "text", "confidence": "low",
                               "words": "Oat milk that tastes of oats.\nGrown and milled in Cork."}


def test_the_mock_waits_then_answers_and_records_the_body():
    m = MockSplitter(PROBES["B"], polls_before_done=2)
    tid = m.submit(split_body("runway://x"))
    assert [m.status(tid).state for _ in range(3)] == ["running", "running", "done"]
    assert m.bodies[0]["promptText"] == HOUSE_WORDS


# ── the probe script ─────────────────────────────────────────────────────────────────────────────
def test_the_probe_fits_its_cap_and_a_dry_run_sends_nothing(tmp_path):
    import sys
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
    import delayer_probe
    assert sum(map(delayer_probe.hold_credits, delayer_probe.CALLS)) * 0.01 <= delayer_probe.CAP_USD
    for call in delayer_probe.CALLS:
        assert delayer_probe.hold_credits(call) == hold_credits(call["model"], (call.get("maxImages") or 17) - 1,
                                                                call["resolution"])
    lines = []
    summary = delayer_probe.run(tmp_path, None, live=False, say=lines.append)
    assert summary["calls"] == [] and "dry run" in lines[1]
    assert (tmp_path / "poster-lumen-gate.jpg").exists() and (tmp_path / "poster-kestrel-oat.jpg").exists()


def test_a_split_lands_in_storage_and_finishes_as_the_contract_says():
    class Blobs:
        def __init__(self):
            self.objects = {}

        def exists(self, key):
            return key in self.objects

        def put(self, key, data, mime):
            self.objects[key] = (data, mime)

    blobs, held = Blobs(), []
    keep = delayer.blob_keeper(blobs, held.append)
    st, expected = _split(PROBES["B"])
    done: dict[int, Landed] = {}
    assert land(st.layers, lambda u: b"", keep, done, room_s=50)
    assert all(f"out/{d.sha256}" in blobs.objects for d in done.values())
    source = "sha256:" + "0" * 64
    result = delayer.finish_split(st.layers, done, lambda sha: blobs.objects[f"out/{sha}"][0], keep, source, 1080, 1350,
                                  "seedream5.5_layers")
    assert [item["name"] for item in result["layers"]] == [layer.name for layer in expected]
    assert all(f"out/{item['asset']}" in blobs.objects for item in result["layers"])
    assert set(held) >= {item["asset"] for item in result["layers"]}
    with pytest.raises(ValueError):
        delayer.finish_split(st.layers, {}, lambda sha: b"", keep, source, 1080, 1350, "m")


def test_only_the_base_is_the_background():
    """Probe C split the scenery into opaque pieces ('Wooden table surface', 'Window and outdoor garden background'):
    they are objects, so a size's cover rule applies to the base alone."""
    _, layers = _split(PROBES["C"])
    assert [layer.kind for layer in layers].count("background") == 1 and layers[0].kind == "background"
    table = next(layer for layer in layers if layer.name == "Wooden table surface")
    assert table.kind == "object"
