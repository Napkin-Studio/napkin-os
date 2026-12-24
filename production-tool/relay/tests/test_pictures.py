"""Pictures for Claude (features/claude-layer.clan, Step 0): fetched together within one budget, in order, None for
what failed or came late; labelled with their place among the pictures sent. No model is called."""

from __future__ import annotations

import io
import threading
import time

from PIL import Image

import pictures


def png(colour=(200, 30, 30), size=(64, 48)) -> bytes:
    out = io.BytesIO()
    Image.new("RGB", size, colour).save(out, "PNG")
    return out.getvalue()


def test_fetch_many_keeps_the_order_and_gives_none_for_a_failure():
    store = {"a": b"A", "b": b"B"}

    def fetch(url):
        if url not in store:
            raise ValueError("not one of ours")
        return store[url]

    assert pictures.fetch_many(fetch, ["b", "x", None, "a"]) == [b"B", None, None, b"A"]
    assert pictures.fetch_many(None, ["a"]) == [None]
    assert pictures.fetch_many(fetch, []) == []


def test_fetch_many_runs_together_within_one_budget():
    gate = threading.Event()

    def fetch(url):
        if url == "slow":
            gate.wait(2)
        else:
            time.sleep(0.05)
        return url.encode()

    start = time.monotonic()
    got = pictures.fetch_many(fetch, ["a", "b", "c", "slow"], budget_s=0.4)
    gate.set()
    assert got == [b"a", b"b", b"c", None]
    assert time.monotonic() - start < 1.0   # in parallel, and not past the budget by much


def test_labelled_numbers_pictures_after_those_already_sent():
    store = {"u1": png(), "u2": b"not a picture", "u3": png((0, 0, 255), (900, 300))}
    images = [{"media_type": "image/jpeg", "data": "master"}]
    items = [{"asset": {"url": "u1"}, "role": "product", "label": "@lumen_light"},
             {"asset": {"url": "u2"}, "role": "logo"},
             {"role": "character"},
             {"asset": {"url": "u3"}}]
    out = pictures.labelled(items, store.__getitem__, max_n=4, px=256, images=images)
    assert out == [{"picture": 2, "role": "product", "label": "lumen_light"}, {"picture": 3, "role": "other"}]
    assert len(images) == 3
    import base64
    w, h = Image.open(io.BytesIO(base64.b64decode(images[2]["data"]))).size
    assert max(w, h) == 256


def test_labelled_takes_at_most_max_n():
    store = {f"u{i}": png() for i in range(6)}
    images: list = []
    out = pictures.labelled([{"asset": {"url": u}} for u in store], store.__getitem__, max_n=4, px=64, images=images)
    assert [p["picture"] for p in out] == [1, 2, 3, 4]
