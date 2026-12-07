"""The pictures Dex and the edit planner look at (features/claude-layer.clan, Step 0): the mask's area tinted and
outlined, or each mask outlined in its own colour with its number. Pure image code."""

from __future__ import annotations

import io

from PIL import Image

from region import image_ops


def png(img: Image.Image) -> bytes:
    out = io.BytesIO()
    img.save(out, "PNG")
    return out.getvalue()


def picture(size=(1600, 900), colour=(128, 128, 128)) -> bytes:
    return png(Image.new("RGB", size, colour))


def mask(size, box) -> bytes:
    m = Image.new("L", size, 0)
    m.paste(255, box)
    return png(m)


def test_the_overlay_tints_the_area_blue_and_leaves_the_rest():
    size = (1600, 900)
    out = Image.open(io.BytesIO(image_ops.mask_overlay(picture(size), mask(size, (400, 200, 800, 600))))).convert("RGB")
    assert max(out.size) == 768 and out.size == (768, 432)
    inside = out.getpixel((288, 192))       # the middle of the area, scaled
    outside = out.getpixel((40, 40))
    assert outside == (128, 128, 128)
    assert inside[2] > inside[0] + 30        # blue-ish
    edge = out.getpixel((round(400 * 768 / 1600) + 1, 192))
    assert edge == image_ops.TINT


def test_a_mask_of_another_size_is_fitted_to_the_picture():
    out = Image.open(io.BytesIO(image_ops.mask_overlay(picture((800, 800)), mask((100, 100), (0, 0, 50, 50)), side=400)))
    assert out.size == (400, 400)
    assert out.convert("RGB").getpixel((100, 100))[2] > 150
    assert out.convert("RGB").getpixel((300, 300)) == (128, 128, 128)


def test_numbered_outlines_draw_each_mask_in_its_own_colour_with_its_number():
    size = (1000, 1000)
    masks = [(1, mask(size, (100, 100, 400, 400))), (2, mask(size, (600, 600, 900, 900))), (3, mask(size, (0, 0, 0, 0)))]
    out = Image.open(io.BytesIO(image_ops.numbered_outlines(picture(size), masks))).convert("RGB")
    assert out.size == (768, 768)
    px = out.load()
    colours = {px[x, y] for x in range(out.size[0]) for y in range(0, out.size[1], 3)}
    assert image_ops.MASK_COLOURS[0] in colours and image_ops.MASK_COLOURS[1] in colours
    assert image_ops.MASK_COLOURS[2] not in colours   # an empty mask is skipped
    assert px[700, 100] == (128, 128, 128)           # away from both masks, untouched
