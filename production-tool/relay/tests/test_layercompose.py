"""The relay's layer compositor (features/delayering.clan): the shared vectors web/src/layers/compose.ts is held to
as well, and the pixels Pillow draws from them."""

from __future__ import annotations

import io
import json

import pytest
from PIL import Image

from contracts_dir import contracts_dir
from layercompose import compose, composed_from, draw_steps, q

CASES = json.loads((contracts_dir() / "examples" / "layer-compose.json").read_text())["cases"]


@pytest.mark.parametrize("case", CASES, ids=[c["name"][:40] for c in CASES])
def test_the_shared_vectors(case):
    steps = draw_steps(case["stack"], case["layers"], case["out"]["w"], case["out"]["h"], case.get("placement"),
                       case.get("size"))
    assert steps == case["steps"]
    assert composed_from(case["layers"]) == case["composedFrom"]


def test_rounding_is_half_up_as_in_typescript():
    assert q(0.0005) == 0.001 and q(2.4445) == 2.445 and q(-0.0005) == 0.0 and q(1 / 3) == 0.333


def test_what_the_composite_shows_changes_its_hash_and_nothing_else_does():
    layers = CASES[0]["layers"]
    base = composed_from(layers)
    moved = [dict(layer, box={**layer["box"], "x": layer["box"]["x"] + 1}) if i == 1 else layer for i, layer in enumerate(layers)]
    renamed = [dict(layer, name="Other") for layer in layers]
    hidden_moved = [dict(layer, box={**layer["box"], "x": 9}) if not layer["visible"] else layer for layer in layers]
    assert composed_from(moved) != base
    assert composed_from(renamed) == base and composed_from(hidden_moved) == base


def _solid(w: int, h: int, rgba) -> bytes:
    out = io.BytesIO()
    Image.new("RGBA", (w, h), rgba).save(out, format="PNG")
    return out.getvalue()


def test_compose_draws_by_rank_scaled_rotated_and_faded():
    assets = {"sha256:bg": _solid(10, 10, (0, 0, 255, 255)), "sha256:red": _solid(4, 4, (255, 0, 0, 255))}
    stack = {"w": 100, "h": 100}
    layers = [
        {"id": "b", "rank": "a0", "asset": "sha256:bg", "box": {"x": 0, "y": 0, "w": 100, "h": 100}, "rotation": 0, "opacity": 1, "visible": True},
        {"id": "r", "rank": "a1", "asset": "sha256:red", "box": {"x": 10, "y": 10, "w": 20, "h": 20}, "rotation": 0, "opacity": 0.5, "visible": True},
        {"id": "off", "rank": "a2", "asset": "sha256:red", "box": {"x": 90, "y": -10, "w": 20, "h": 20}, "rotation": 45, "opacity": 1, "visible": True},
    ]
    png = compose(draw_steps(stack, layers, 50, 50), 50, 50, assets.__getitem__)
    img = Image.open(io.BytesIO(png)).convert("RGBA")
    assert img.size == (50, 50)
    assert img.getpixel((2, 40)) == (0, 0, 255, 255)        # the background, scaled to half
    r, g, b, a = img.getpixel((10, 10))                      # the faded red over blue
    assert 120 <= r <= 135 and 120 <= b <= 135 and a == 255
    assert img.getpixel((49, 0))[0] > 200                    # the rotated layer, partly off the picture, still drawn


def test_compose_with_a_size_placement_uses_the_sizes_background():
    case = CASES[3]
    blank = _solid(8, 8, (10, 200, 10, 255))
    steps = draw_steps(case["stack"], case["layers"], 108, 192, case["placement"], case["size"])
    assert steps[0]["asset"] == case["placement"]["background"] and steps[0]["w"] == 108
    img = Image.open(io.BytesIO(compose(steps, 108, 192, lambda sha: blank)))
    assert img.size == (108, 192) and img.convert("RGBA").getpixel((0, 0)) == (10, 200, 10, 255)
