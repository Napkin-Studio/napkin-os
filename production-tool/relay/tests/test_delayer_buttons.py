"""A button's words and its shape are one layer (features/delayering.clan; the live check of 2026-12-06): Seedream put
the Kestrel button's words ("Now in Dunnes Stores, Cork") in one layer and left its dark green pill in the base, so
every re-laid size showed cream words on cream. delayer.join_buttons keeps them together, whether the split gave the
pill its own layer, left it in the base, or filled it away (then it is cut from the picture split).

The splits here are probe B's (tests/fixtures/delayer/probe-B.json: a 1832x2290 base for the 1080x1350 Kestrel Oat
poster, layers at their own higher resolution) with real pixels: the poster as delayer_probe.py draws it, and each
layer drawn from it the way Seedream returns them. Offline and deterministic."""

from __future__ import annotations

import io
import json
import sys
from pathlib import Path

import pytest
from PIL import Image, ImageDraw

import delayer
from delayer import RawLayer, join_buttons, normalise

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import delayer_probe as dp  # noqa: E402  the probe's posters, drawn from repo fixtures

FIX = Path(__file__).parent / "fixtures" / "delayer"
PROBES = {k: json.loads((FIX / f"probe-{k}.json").read_text()) for k in "ABC"}
SW, SH = 1080, 1350
BW, BH = PROBES["B"]["pngs"][-1]["w"], PROBES["B"]["pngs"][-1]["h"]  # 1832 x 2290
K = BW / SW
GREEN, CREAM = (28, 60, 44), (243, 234, 219)
PILL = (64, 1070, 584, 1146)  # where delayer_probe.kestrel_oat draws the button, in the poster's pixels
BUTTON = "Now in Dunnes Stores, Cork"
LAYER_RES = 3  # a returned layer's pixels per poster pixel (probe B's are about 3)


def _png(img: Image.Image) -> bytes:
    out = io.BytesIO()
    img.save(out, format="PNG")
    return out.getvalue()


def _jpeg(img: Image.Image) -> bytes:
    out = io.BytesIO()
    img.convert("RGB").save(out, format="JPEG", quality=92)
    return out.getvalue()


@pytest.fixture(scope="module")
def poster() -> Image.Image:
    return dp.kestrel_oat()


@pytest.fixture(scope="module")
def source(poster) -> bytes:
    return _jpeg(poster)  # what the live check sent (delayer_probe.write_posters)


def base_of(poster: Image.Image, pill: str) -> bytes:
    """The split's base at its own size, the button's words gone: `pill` 'kept' (the live check), 'gone' (filled
    away) or the pill and the words both gone ('gone' as well: the pill has its own layer)."""
    base = poster.resize((BW, BH), Image.LANCZOS)
    box = [round(v * K) for v in PILL]
    ImageDraw.Draw(base).rounded_rectangle(box, radius=(box[3] - box[1]) // 2, fill=GREEN if pill == "kept" else CREAM)
    return _png(base)


def layer_of(draw, margin: int = 24) -> tuple[bytes, list[int]]:
    """A returned layer: what `draw(ImageDraw)` paints on a transparent poster, cut to a box with a margin, at
    LAYER_RES; its box in the base's pixels ([left, top, right, bottom]), as Seedream gives it."""
    img = Image.new("RGBA", (SW, SH), (0, 0, 0, 0))
    draw(ImageDraw.Draw(img))
    l, t, r, b = img.getbbox()
    box = (max(0, l - margin), max(0, t - margin), min(SW, r + margin), min(SH, b + margin))
    crop = img.crop(box)
    hi = crop.resize((crop.width * LAYER_RES, crop.height * LAYER_RES), Image.LANCZOS)
    return _png(hi), [round(v * K) for v in box]


def button_words(d):
    f = dp.font(True, 30)
    tw = d.textlength(BUTTON, font=f)
    d.text(((PILL[0] + PILL[2] - tw) / 2, (PILL[1] + PILL[3]) / 2), BUTTON, font=f, fill=(*CREAM, 255), anchor="lm")


def button_pill(d):
    d.rounded_rectangle(PILL, radius=(PILL[3] - PILL[1]) // 2, fill=(*GREEN, 255))


def headline(d):
    d.text((64, 780), "Oat milk that", font=dp.font(True, 80), fill=(*GREEN, 255))
    d.text((64, 870), "tastes of oats.", font=dp.font(True, 80), fill=(*GREEN, 255))


def small_print(d):
    d.text((64, 1290), "Kestrel Oat Ltd. Shake before use. Keep refrigerated once opened.", font=dp.font(False, 18),
           fill=(196, 160, 90, 255))


def split(*layers: tuple[str, object], base: bytes) -> tuple[list[RawLayer], list[bytes]]:
    """Raw layers front first (as Runway returns them), each (name, draw), then the base."""
    raw, pngs = [], []
    for z, (name, draw) in zip(range(len(layers), 0, -1), layers):
        png, box = layer_of(draw)
        raw.append(RawLayer(f"u{z}", name, z, box))
        pngs.append(png)
    raw.append(RawLayer("u0", "Base image", 0, None))
    pngs.append(base)
    return raw, pngs


def rgba(png: bytes) -> Image.Image:
    return Image.open(io.BytesIO(png)).convert("RGBA")


def near(p, colour, tol=24) -> bool:
    return max(abs(a - b) for a, b in zip(p[:3], colour)) <= tol


def at(layer, x: float, y: float):
    """The layer's pixel at a point of the poster."""
    img = rgba(layer.png)
    return img.getpixel((min(img.width - 1, int((x - layer.box["x"]) * img.width / layer.box["w"])),
                         min(img.height - 1, int((y - layer.box["y"]) * img.height / layer.box["h"]))))


def by_name(layers, name):
    return next(layer for layer in layers if layer.name == name)


WORDS_ONLY = 'White text “Now in Dunnes Stores, Cork”'
HEADLINE = "Headline and subhead_ “Oat milk that tastes of oats.”"
SMALL = "Small print at the bottom_ “Kestrel Oat Ltd. Shake before use. Keep refrigerated once opened.”"


# ── the live check: the words in a layer, the pill left in the base ───────────────────────────────────────────────
def test_words_split_from_a_pill_left_in_the_base_take_the_pill_with_them(poster, source):
    raw, pngs = split((SMALL, small_print), (WORDS_ONLY, button_words), (HEADLINE, headline), base=base_of(poster, "kept"))
    before = normalise(raw, pngs, SW, SH)  # no source: the base stands in, and it still shows the pill
    layers = normalise(raw, pngs, SW, SH, source)
    assert [layer.name for layer in layers] == ["Background", "Headline and subhead", "Button", "Small print at the bottom"]
    button = layers[2]
    assert button.kind == "graphic" and button.words == BUTTON and button.z == 2
    x, y, w, h = (button.box[k] for k in "xywh")
    assert abs(x - PILL[0]) <= 3 and abs(y - PILL[1]) <= 3 and abs(x + w - PILL[2]) <= 3 and abs(y + h - PILL[3]) <= 3
    # the pill, then the words on it, at the words' own resolution; the corners outside the pill are clear
    assert near(at(button, PILL[0] + 30, (PILL[1] + PILL[3]) / 2), GREEN) and at(button, PILL[0] + 30, PILL[1] + 38)[3] == 255
    assert near(at(button, PILL[2] - 30, PILL[1] + 20), GREEN)
    assert at(button, PILL[0] + 1, PILL[1] + 1)[3] == 0 and at(button, PILL[2] - 1, PILL[3] - 1)[3] == 0
    assert any(near(at(button, xx, (PILL[1] + PILL[3]) / 2 - 4), CREAM, 40) for xx in range(200, 450, 3))  # the words
    assert button.px[0] > w * 2.5  # kept near the layer's own resolution, not the poster's
    # the base is filled behind: cream where the pill was, nothing left of it
    base = rgba(layers[0].png).convert("RGB")
    pill_in_base = base.crop([round(v * K) - 6 for v in PILL[:2]] + [round(v * K) + 6 for v in PILL[2:]])
    assert all(near(p, CREAM, 6) for p in pill_in_base.get_flattened_data())
    # the headline and the small print sit on the cream itself: no pill, untouched
    for name in ("Headline and subhead", "Small print at the bottom"):
        assert by_name(layers, name).kind == "text" and by_name(layers, name).png == by_name(before, name).png
        assert by_name(layers, name).box == by_name(before, name).box
    # without the source the base stands in: it still shows the pill, so the same join
    assert [layer.name for layer in before] == [layer.name for layer in layers]
    assert by_name(before, "Button").words == BUTTON


def test_a_pill_the_split_filled_away_is_cut_from_the_picture_split(poster, source):
    base = base_of(poster, "gone")
    raw, pngs = split((WORDS_ONLY, button_words), base=base)
    layers = normalise(raw, pngs, SW, SH, source)
    assert [(layer.name, layer.kind) for layer in layers] == [("Background", "background"), ("Button", "graphic")]
    assert near(at(layers[1], PILL[0] + 30, (PILL[1] + PILL[3]) / 2), GREEN) and layers[1].words == BUTTON
    assert layers[0].png == base  # nothing to fill: the split had filled it already
    # without the source nothing shows where the pill was: the words stay as they came
    alone = normalise(raw, pngs, SW, SH)
    assert [(layer.name, layer.kind) for layer in alone] == [("Background", "background"), ("White text", "text")]


# ── the pill as its own layer ────────────────────────────────────────────────────────────────────────────────────
def test_words_within_their_own_pill_layer_are_drawn_over_it_as_one_layer(poster, source):
    raw, pngs = split((WORDS_ONLY, button_words), ("Dark green rounded pill", button_pill), (HEADLINE, headline),
                      base=base_of(poster, "gone"))
    layers = normalise(raw, pngs, SW, SH, source)
    assert [layer.name for layer in layers] == ["Background", "Headline and subhead", "Dark green rounded pill"]
    button = layers[2]
    assert button.kind == "graphic" and button.words == BUTTON and button.z == 2
    assert button.model_name == "Dark green rounded pill + " + WORDS_ONLY
    x, y, w, h = (button.box[k] for k in "xywh")
    assert abs(x - PILL[0]) <= 3 and abs(y - PILL[1]) <= 3 and abs(x + w - PILL[2]) <= 3 and abs(y + h - PILL[3]) <= 3
    assert near(at(button, PILL[0] + 30, (PILL[1] + PILL[3]) / 2), GREEN)
    assert any(near(at(button, xx, (PILL[1] + PILL[3]) / 2 - 4), CREAM, 40) for xx in range(200, 450, 3))


def test_lettering_above_or_below_its_shape_layer_is_drawn_in_z_order():
    """join_buttons itself: the shape drawn first whatever their order in the stack; the one layer takes the higher
    place; an unnamed shape and words give 'Button'."""
    base = delayer.NormalLayer(png=_png(Image.new("RGB", (100, 100), CREAM)), px=(100, 100),
                               box={"x": 0, "y": 0, "w": 100, "h": 100}, z=0, name="Background", kind="background")
    shape = delayer.NormalLayer(png=_png(Image.new("RGBA", (40, 20), (*GREEN, 255))), px=(40, 20),
                                box={"x": 30, "y": 40, "w": 40, "h": 20}, z=1, name="Graphic", kind="graphic")
    ink = Image.new("RGBA", (20, 8), (0, 0, 0, 0))
    ImageDraw.Draw(ink).rectangle((2, 2, 17, 5), fill=(255, 255, 255, 255))
    words = delayer.NormalLayer(png=_png(ink), px=(20, 8), box={"x": 40, "y": 46, "w": 20, "h": 8}, z=2, name="Text",
                                kind="text", words="Go")
    for order in ([base, shape, words], [base, words, shape]):
        for z, layer in enumerate(order):
            layer.z = z
        out, joined = join_buttons(list(order), 100, 100)
        assert joined == 1 and len(out) == 2 and [layer.z for layer in out] == [0, 1]
        one = out[1]
        assert (one.name, one.kind, one.words) == ("Button", "graphic", "Go")
        assert one.box == {"x": 30, "y": 40, "w": 40, "h": 20}
        img = rgba(one.png)
        assert near(img.getpixel((2, 2)), GREEN, 2) and near(img.getpixel((20, 10)), (255, 255, 255), 2)


# ── what is not a button ─────────────────────────────────────────────────────────────────────────────────────────
def test_words_on_a_band_or_a_background_stay_as_they_are():
    """Lumen Gate's headline lies within the full-width navy band (probe C split it as its own layer) and on the navy
    base: a band is not a button, and the navy runs on past the words."""
    poster = dp.lumen_gate()
    navy = (16, 42, 67)
    base = _png(poster.resize((BW, BH), Image.LANCZOS))

    def words(d):
        d.text((72, 850), "Every drop,", font=dp.font(True, 96), fill=(255, 255, 255, 255))

    def band(d):
        d.rectangle((0, 810, SW - 1, SH - 1), fill=(*navy, 255))

    raw, pngs = split(('Main headline text “Every drop,”', words), ("Bottom dark navy banner", band), base=base)
    layers = normalise(raw, pngs, SW, SH, _jpeg(poster))
    assert [(layer.name, layer.kind) for layer in layers] == [
        ("Background", "background"), ("Bottom dark navy banner", "graphic"), ("Main headline text", "text")]
    assert layers[0].png == base
    raw, pngs = split(('Main headline text “Every drop,”', words), base=base)
    layers = normalise(raw, pngs, SW, SH, _jpeg(poster))
    assert [(layer.name, layer.kind) for layer in layers] == [("Background", "background"), ("Main headline text", "text")]


def test_text_over_a_photo_is_not_cut(poster, source):
    """Words over the kitchen photo: the gaps between the letters are no one colour."""
    def over_photo(d):
        d.text((300, 300), "Dinner time", font=dp.font(True, 60), fill=(255, 255, 255, 255))

    raw, pngs = split(('Text “Dinner time”', over_photo), base=_png(poster.resize((BW, BH), Image.LANCZOS)))
    layers = normalise(raw, pngs, SW, SH, source)
    assert layers[1].kind == "text" and layers[1].words == "Dinner time"


@pytest.mark.parametrize("key", "ABC")
def test_the_probe_splits_are_unchanged(key):
    """Probe B's button came with its pill (one layer), A's and C's buttons too; the band in C holds the headline but
    is no button."""
    probe = PROBES[key]
    m = delayer.MockSplitter(probe)
    st = m.status(m.submit({}))
    pictures = [layer.data for layer in st.layers]
    base_i, others = delayer.layer_order(st.layers)
    plain = [delayer.normalise_base(st.layers[base_i], pictures[base_i], SW, SH)]
    for i in others:
        layer = delayer.normalise_layer(st.layers[i], pictures[i], plain[0].px, SW, SH)
        if layer is not None:
            layer.z = len(plain)
            plain.append(layer)
    out, joined = join_buttons(plain, SW, SH)
    assert joined == 0 and out == plain


# ── on a re-laid size the words stay on their pill ──────────────────────────────────────────────────────────────
def test_a_relaid_size_keeps_the_words_on_their_pill(poster, source):
    import relayout

    raw, pngs = split((WORDS_ONLY, button_words), (HEADLINE, headline), base=base_of(poster, "kept"))
    layers = normalise(raw, pngs, SW, SH, source)
    assets = {delayer.sha_of(layer.png): layer.png for layer in layers}
    stack = {"stack_id": "s", "w": SW, "h": SH, "layers": [
        {"id": f"l{layer.z}", "rank": f"a{layer.z}", "kind": layer.kind, "name": layer.name, "box": layer.box,
         "asset": {"sha256": delayer.sha_of(layer.png)}, **({"words": layer.words} if layer.words else {})}
        for layer in layers]}
    size = {"width": 1080, "height": 1920}
    plate, _, _ = relayout.render(stack, None, size, (540, 960), assets.__getitem__)
    pic = Image.open(io.BytesIO(plate)).convert("RGB")
    box = relayout.rule_box(stack, stack["layers"][2], {"w": 1080, "h": 1920})
    # just inside the pill's left end, beside the words: green on the size, where cream showed before the join
    px, py = (box["x"] + box["w"] * 0.05) / 2, (box["y"] + box["h"] / 2) / 2
    assert near(pic.getpixel((round(px), round(py))), GREEN, 30)
    assert stack["layers"][2]["name"] == "Button"
