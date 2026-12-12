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
    out = io.BytesIO()
    canvas.save(out, format="PNG")
    return out.getvalue()
