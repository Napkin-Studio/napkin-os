"""A size re-laid from the master's layers (features/delayering.clan, phase 2c; owner Q3 2026-12-06): resize method
relayout, free on the relay like a crop. The master's stack (input.resize.stack, the wire form) is drawn as the size
places it (input.resize.placed, Size.placed: a person's boxes over the plan's; a layer left out goes by the rule) with
layercompose.draw_steps, the same arithmetic as the web's compose.ts; the type layers are then drawn over it by
typeset.py, as every other method's are. The result is the size's plate (the layers without type) and its picture.

The size's own background is placement.background when the plan asked for one redrawn: that is a paid resize of the
background layer alone (source background, before this step), whose plate the web keeps as Size.placed.background.
Without it the background layer covers the size (the rule). A plan whose background is plain (UAT 2026-12-07) hides the
background layer on the size and draws it on its colour (placement.fill), free. A text layer a person set as type (as_type) is not drawn
as lettering: the type engine lays its words. A layer ticked off for every size (visible false) is not drawn either.

Boxes are in the size's delivery pixels (the space Size.placed uses); the output is the preview, scaled from them.

The lettering check (small_text): lettering whose cap height on this size falls under the format guide's least cap
height (lineCapMin, a share of the size's height) is too small to read there. Its cap height is estimated from the
layer's box and its words: a block of n characters at cap height c, each about 0.8 c wide on lines 1.4 c apart, fills
w x h = 1.12 n c^2 whatever its line breaks, so c = sqrt(w h / 1.12 n), never more than one line (0.72 h). Without
words, 0.6 of the box's height. The size planner (Claude) flags what it sees; the relay adds what this rule finds.
"""

from __future__ import annotations

import io
import math
from typing import Callable, Optional

import layercompose

ONE_LINE = 0.72       # a single line's cap height, a share of its box (typeset.CAP)
NO_WORDS = 0.6        # lettering with no words read: its cap height, a share of its box
CHAR_AREA = 1.12      # one character's area in cap heights squared (0.8 wide x 1.4 apart)
PAPER = (255, 255, 255, 255)
# The plate's and the picture's PNGs are written at zlib level 1, not Pillow's 6 (owner 2026-12-07, the relayout's speed):
# the PNG writes were about 80% of a relayout's own time (three of them; the first, compose's, is gone with compose_image).
# Measured on a synthetic 2730x1536 stack of seven layers (2026-12-07): a 1080x1350 PNG took 483 ms at level 6 and 71 ms
# at level 1, for 1.66 MB against 1.40 MB (+19%). Lossless either way.
PNG_LEVEL = 1


def paper(fill: Optional[str]) -> tuple[int, int, int, int]:
    """What the size is drawn on: its plain background colour (placement.fill, the plan's background plain), else white."""
    f = str(fill or "")
    if len(f) == 7 and f[0] == "#":
        try:
            return (int(f[1:3], 16), int(f[3:5], 16), int(f[5:7], 16), 255)
        except ValueError:
            pass
    return PAPER


def lettering_cap(w: float, h: float, words: Optional[str] = None) -> float:
    """The estimated cap height of lettering filling a w x h box (pixels in, pixels out)."""
    if w <= 0 or h <= 0:
        return 0.0
    n = len("".join((words or "").split()))
    if n <= 0:
        return h * NO_WORDS
    return min(h * ONE_LINE, math.sqrt(w * h / (CHAR_AREA * n)))


def layers_of(stack: dict) -> list[dict]:
    """The wire stack's layers as layercompose reads them: the asset by its hash; a layer set as type or ticked off for
    every size is not drawn."""
    out = []
    for w in stack.get("layers") or []:
        asset = w.get("asset")
        out.append({"id": w["id"], "rank": w["rank"], "kind": w["kind"], "name": w.get("name") or w["kind"],
                    "asset": asset.get("sha256") if isinstance(asset, dict) else asset, "box": w["box"],
                    "rotation": w.get("rotation", 0), "opacity": w.get("opacity", 1),
                    "visible": w.get("visible", True) is not False and not w.get("as_type"), "words": w.get("words")})
    return out


def rule_box(stack: dict, layer: dict, size: dict) -> dict:
    """Where the rule puts a layer the size does not place (layercompose's): the background covers the size; any other
    keeps its place in the stack, the stack fitted whole and centred (contain)."""
    sw, sh = stack["w"], stack["h"]
    if layer.get("kind") == "background":
        k = max(size["w"] / sw, size["h"] / sh)
        return {"x": (size["w"] - sw * k) / 2, "y": (size["h"] - sh * k) / 2, "w": sw * k, "h": sh * k}
    k = min(size["w"] / sw, size["h"] / sh)
    ox, oy = (size["w"] - sw * k) / 2, (size["h"] - sh * k) / 2
    b = layer["box"]
    return {"x": ox + b["x"] * k, "y": oy + b["y"] * k, "w": b["w"] * k, "h": b["h"] * k}


def box_on(stack: dict, layer: dict, placement: Optional[dict], size: dict) -> Optional[dict]:
    """A layer's box on the size (its own placement, else the rule's), or None when the size hides it."""
    own = ((placement or {}).get("layers") or {}).get(layer["id"]) or {}
    if own.get("hidden"):
        return None
    return own.get("box") or rule_box(stack, layer, size)


def small_text(stack: dict, placement: Optional[dict], size: dict, cap_min: float) -> list[str]:
    """The text layers shown as lettering on this size whose cap height is under `cap_min` (a share of its height)."""
    if cap_min <= 0:
        return []
    least = cap_min * size["h"]
    out = []
    for layer in layers_of(stack):
        if layer["kind"] != "text" or not layer["visible"]:
            continue
        box = box_on(stack, layer, placement, size)
        if box and lettering_cap(box["w"], box["h"], layer.get("words")) + 0.5 < least:
            out.append(layer["id"])
    return out


def render(stack: dict, placement: Optional[dict], delivery: dict, out: tuple[int, int], open_asset: Callable[[str], bytes],
           type_layers: list[dict] | None = None, fetch: Optional[Callable[[str], bytes]] = None) -> tuple[bytes, bytes, int]:
    """The size as PNGs at `out`: the plate (the stack as the size places it, on its own background) and the same with
    the type layers drawn. Returns (plate, typed, how many type layers were drawn). Deterministic for the same input."""
    size = {"w": int(delivery["width"]), "h": int(delivery["height"])}
    place = {"layers": (placement or {}).get("layers") or {}}
    if (placement or {}).get("background"):
        place["background"] = placement["background"]
    steps = layercompose.draw_steps(stack, layers_of(stack), out[0], out[1], place, size)
    piece = layercompose.compose_image(steps, out[0], out[1], open_asset, background=paper((placement or {}).get("fill"))).convert("RGB")
    plate = io.BytesIO()
    piece.save(plate, format="PNG", optimize=False, compress_level=PNG_LEVEL)
    drawn = 0
    if type_layers:
        import typeset
        drawn = typeset.draw(piece, type_layers, fetch)
    typed = io.BytesIO()
    piece.save(typed, format="PNG", optimize=False, compress_level=PNG_LEVEL)
    return plate.getvalue(), typed.getvalue(), drawn
