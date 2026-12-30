"""The relay's layer compositor (features/delayering.clan): a stack, or a stack as one size places it, drawn flat.

draw_steps() is pure and is the same arithmetic as web/src/layers/compose.ts drawPlan(): both are held to the
vectors in contracts/examples/layer-compose.json, so the editor's stage, Apply, the Art Director's preview and
the relay's sizes and exports cannot drift apart. compose() draws the steps with Pillow.

  a stack alone   every visible layer by rank (ascending: the background first), its box scaled from the
                  stack's pixels to the output's
  a size          (Size.placed) the size's own box for each layer it places, hidden where it says so; the
                  size's remade background in place of the background layer; a layer the size does not place
                  goes by the rule: the background covers the size, every other layer keeps its place in the
                  stack fitted whole and centred in the size (contain)
"""

from __future__ import annotations

import hashlib
import io
import math
from typing import Callable, Optional

from PIL import Image


def q(x: float) -> float:
    """Three decimals, half up, the same in TypeScript (Math.floor(x * 1000 + 0.5) / 1000)."""
    return math.floor(x * 1000 + 0.5) / 1000


def _by_rank(layers: list[dict]) -> list[dict]:
    return sorted(layers, key=lambda layer: (layer["rank"], layer["id"]))


def draw_steps(stack: dict, layers: list[dict], out_w: int, out_h: int, placement: Optional[dict] = None,
               size: Optional[dict] = None) -> list[dict]:
    """What to draw, bottom first: [{asset, x, y, w, h, rotation, opacity}] in the output's pixels."""
    sw, sh = stack["w"], stack["h"]
    space = size if placement is not None and size else {"w": sw, "h": sh}
    kx, ky = out_w / space["w"], out_h / space["h"]
    steps = []
    for layer in _by_rank(layers):
        if not layer.get("visible", True) or layer.get("opacity", 1) <= 0:
            continue
        asset, box = layer["asset"], layer["box"]
        if placement is not None and size:
            own = (placement.get("layers") or {}).get(layer["id"]) or {}
            if own.get("hidden"):
                continue
            if layer.get("kind") == "background" and not own.get("box"):
                if placement.get("background"):
                    asset, box = placement["background"], {"x": 0, "y": 0, "w": size["w"], "h": size["h"]}
                else:
                    k = max(size["w"] / sw, size["h"] / sh)
                    box = {"x": (size["w"] - sw * k) / 2, "y": (size["h"] - sh * k) / 2, "w": sw * k, "h": sh * k}
            elif own.get("box"):
                box = own["box"]
            else:
                k = min(size["w"] / sw, size["h"] / sh)
                ox, oy = (size["w"] - sw * k) / 2, (size["h"] - sh * k) / 2
                box = {"x": ox + box["x"] * k, "y": oy + box["y"] * k, "w": box["w"] * k, "h": box["h"] * k}
        steps.append({"asset": asset, "x": q(box["x"] * kx), "y": q(box["y"] * ky), "w": q(box["w"] * kx),
                      "h": q(box["h"] * ky), "rotation": q(layer.get("rotation", 0)), "opacity": q(layer.get("opacity", 1))})
    return steps


def composed_from(layers: list[dict]) -> str:
    """A hash of what the composite shows: every visible layer's rank, asset, box, rotation and opacity. When it
    differs from a stack's composed_from, its composite is stale. web/src/layers/compose.ts composedFrom agrees."""
    lines = []
    for layer in _by_rank(layers):
        if not layer.get("visible", True) or layer.get("opacity", 1) <= 0:
            continue
        b = layer["box"]
        nums = [b["x"], b["y"], b["w"], b["h"], layer.get("rotation", 0), layer.get("opacity", 1)]
        lines.append("|".join([layer["rank"], layer["asset"], *(f"{q(n):.3f}" for n in nums)]))
    return hashlib.sha256("\n".join(lines).encode()).hexdigest()[:32]


def compose(steps: list[dict], out_w: int, out_h: int, open_asset: Callable[[str], bytes],
            background: Optional[tuple[int, int, int, int]] = None) -> bytes:
    """The steps drawn into an out_w x out_h PNG (transparent where nothing is, unless `background`)."""
    out = io.BytesIO()
    compose_image(steps, out_w, out_h, open_asset, background).save(out, format="PNG")
    return out.getvalue()


def compose_image(steps: list[dict], out_w: int, out_h: int, open_asset: Callable[[str], bytes],
                  background: Optional[tuple[int, int, int, int]] = None) -> Image.Image:
    """compose() as an RGBA image, before any PNG is written (relayout.py draws the type on it and saves it once).
    A box past the output's edge is drawn clipped: what is off the canvas is not drawn (paste clips, as drawImage does)."""
    canvas = Image.new("RGBA", (out_w, out_h), background or (0, 0, 0, 0))
    for s in steps:
        w, h = max(1, round(s["w"])), max(1, round(s["h"]))
        img = Image.open(io.BytesIO(open_asset(s["asset"]))).convert("RGBA")
        if img.size != (w, h):
            img = img.resize((w, h), Image.LANCZOS)
        if s.get("rotation"):
            img = img.rotate(-s["rotation"], resample=Image.BICUBIC, expand=True)
        if s.get("opacity", 1) < 1:
            alpha = img.getchannel("A").point(lambda v, o=s["opacity"]: round(v * o))
            img.putalpha(alpha)
        cx, cy = s["x"] + s["w"] / 2, s["y"] + s["h"] / 2
        left, top = round(cx - img.width / 2), round(cy - img.height / 2)
        layer = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
        layer.paste(img, (left, top))  # a plain copy onto clear pixels (a mask would square the alpha)
        canvas = Image.alpha_composite(canvas, layer)
    return canvas


class AssetCache:
    """A warm Lambda's layer bytes (features/delayering.clan; owner 2026-12-07: a relaid size fetched every layer, 6-8
    PNGs up to 2730x1536, from storage on every job): an in-process LRU of fetched bytes keyed by the asset's sha256,
    under a cap in bytes. Assets are content-addressed, so a hit is the same bytes the store would give; the caller checks
    the agency holds the asset before it reads it (service._run_relayout), never the cache. Only bytes are kept: decoding
    a stack took about 0.2 s of a job, against the fetch's 1-12 s and the PNG writes. Thread-safe (the local server)."""

    def __init__(self, cap_bytes: int):
        import collections
        import threading
        self.cap = int(cap_bytes)
        self.items: "collections.OrderedDict[str, bytes]" = collections.OrderedDict()
        self.size = 0
        self.hits = self.misses = 0
        self.lock = threading.Lock()

    def get(self, sha: str, load: Callable[[str], bytes]) -> bytes:
        """The asset's bytes: from the cache, else `load(sha)` (kept when it fits under the cap; a failure is not kept)."""
        with self.lock:
            data = self.items.get(sha)
            if data is not None:
                self.items.move_to_end(sha)
                self.hits += 1
                return data
            self.misses += 1
        data = load(sha)
        self.put(sha, data)
        return data

    def has(self, sha: str) -> bool:
        with self.lock:
            return sha in self.items

    def put(self, sha: str, data: bytes) -> None:
        if not isinstance(data, (bytes, bytearray)) or len(data) > self.cap:
            return
        with self.lock:
            old = self.items.pop(sha, None)
            if old is not None:
                self.size -= len(old)
            self.items[sha] = bytes(data)
            self.size += len(data)
            while self.size > self.cap and self.items:
                _, gone = self.items.popitem(last=False)
                self.size -= len(gone)

    def clear(self) -> None:
        with self.lock:
            self.items.clear()
            self.size = 0


# The relay Lambda has 1024 MB (infra/envs/hackathon variables.tf relay_memory_mb, not 3008), shared with every other op
# a warm container runs (a render holds one decoded layer, about 17 MB at 2730x1536, and two canvases of at most 2048 px
# at a time), so the cache keeps at most 192 MB of PNG bytes: several masters' stacks, one set's sizes always hitting.
# One cache per Relay (service.py), which a warm Lambda keeps between jobs (handler.py builds it once).
LAYER_CACHE_MB = 192
