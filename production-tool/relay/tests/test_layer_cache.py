"""A warm Lambda's layer bytes (owner 2026-12-07, the relayout's speed): layercompose.AssetCache keeps fetched layer PNGs
by their sha256 under a cap in bytes, least recently used out first; a failed fetch is not kept. The relay keeps one per
Relay, so a second relayout of the same master reads no layer from storage, and the agency's hold on every layer is
still checked first. compose_image draws what compose() writes, before any PNG."""

from __future__ import annotations

import io

from PIL import Image

import layercompose
import relayout
from test_relayout import _solid, a_stack, harness, held, relayout_input


def test_a_hit_reads_no_storage():
    cache = layercompose.AssetCache(100)
    loads = []

    def load(sha):
        loads.append(sha)
        return b"x" * 10

    assert cache.get("sha256:a", load) == b"x" * 10 and cache.get("sha256:a", load) == b"x" * 10
    assert loads == ["sha256:a"] and (cache.hits, cache.misses) == (1, 1) and cache.has("sha256:a")


def test_the_least_recently_used_goes_first_under_the_cap():
    cache = layercompose.AssetCache(25)
    for k in "abc":
        cache.get(k, lambda sha: b"1" * 10)  # a, b, then c pushes the size to 30: a goes
    assert not cache.has("a") and cache.has("b") and cache.has("c") and cache.size == 20
    cache.get("b", lambda sha: b"never read")  # b is now the most recent
    cache.get("d", lambda sha: b"2" * 10)      # c goes, not b
    assert cache.has("b") and not cache.has("c") and cache.has("d") and cache.size <= 25
    cache.put("huge", b"3" * 26)               # larger than the cap: never kept, nothing pushed out
    assert not cache.has("huge") and cache.has("b") and cache.has("d")


def test_a_failed_fetch_is_not_kept():
    cache = layercompose.AssetCache(100)

    def gone(sha):
        raise ValueError("a layer is gone")
    try:
        cache.get("sha256:a", gone)
    except ValueError:
        pass
    assert not cache.has("sha256:a") and cache.size == 0


def test_compose_image_is_what_compose_writes():
    stack = {"w": 10, "h": 10}
    red = io.BytesIO()
    Image.new("RGBA", (4, 4), (255, 0, 0, 255)).save(red, format="PNG")
    layers = [{"id": "l1", "rank": "a1", "kind": "product", "asset": "sha256:r",
               "box": {"x": -2, "y": 6, "w": 4, "h": 6}}]  # past the left and bottom edges: drawn clipped
    steps = layercompose.draw_steps(stack, layers, 10, 10)
    img = layercompose.compose_image(steps, 10, 10, lambda sha: red.getvalue())
    again = Image.open(io.BytesIO(layercompose.compose(steps, 10, 10, lambda sha: red.getvalue())))
    assert img.tobytes() == again.convert("RGBA").tobytes()
    assert img.getpixel((0, 9)) == (255, 0, 0, 255) and img.getpixel((3, 9))[3] == 0


def test_a_second_relayout_of_the_same_master_reads_no_layer_from_storage():
    h = harness()
    token = h.as_person()
    stack, _ = a_stack(h)
    reads = []
    real_get = h.blobs.get

    def counting_get(key):
        reads.append(key)
        return real_get(key)
    h.blobs.get = counting_get
    _, first = h.post_job(token, op="resize", expect=200, **relayout_input(stack))
    assert first["state"] == "completed", first.get("error")
    layer_keys = {f"out/{x['asset']['sha256']}" for x in stack["layers"]}
    assert layer_keys <= set(reads)
    reads.clear()
    _, second = h.post_job(token, op="resize", expect=200, **relayout_input(stack))
    assert second["state"] == "completed" and second["outputs"][0]["sha256"] == first["outputs"][0]["sha256"]
    assert not layer_keys & set(reads)
    assert h.relay.layer_bytes.hits >= len(layer_keys)
    assert relayout.PNG_LEVEL == 1


def test_a_layer_the_agency_does_not_hold_is_refused_though_it_is_cached():
    """Another agency's layer is in the cache (a relayout of theirs read it); a request naming it is still refused."""
    h = harness()
    blue = h.as_person()
    stack, _ = a_stack(h)
    secret = held(h, _solid(5, 5, (9, 9, 9, 255)), team="red")
    h.relay.layer_bytes.put(secret["sha256"], h.blobs.get(f"out/{secret['sha256']}"))
    stack["layers"][1]["asset"] = secret
    _, job = h.post_job(blue, op="resize", expect=200, **relayout_input(stack))
    assert job["state"] == "failed" and job["error"]["code"] == "invalid_input"
