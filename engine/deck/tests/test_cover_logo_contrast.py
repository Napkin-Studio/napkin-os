"""deck-simple-plan, the cover fixes (owner 2026-12-08), seen on the local Marl and Maker run (an invented brand): the logo reads on the dark slides that carry it."""
from __future__ import annotations

import copy
import io
import json
from pathlib import Path
from types import SimpleNamespace

from PIL import Image, ImageDraw

from deck import finish, inputs, look, numfmt, pitch_ready, render_pptx, render_web, sourced, spec, stages
from deck import from_territory as ft

INK, PAPER = "2E402E", "E8DCBE"


def _png(fill_main, fill_mark="E8DCBE") -> bytes:
    """A wordmark like the one that vanished: a big shape in ``fill_main`` and a small mark, on transparency."""
    im = Image.new("RGBA", (300, 120), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    rgb = lambda h: tuple(int(h[i:i + 2], 16) for i in (0, 2, 4)) + (255,)   # noqa: E731
    d.rectangle((90, 30, 290, 60), fill=rgb(fill_main))
    d.ellipse((10, 10, 80, 110), fill=rgb(fill_main))
    d.ellipse((25, 25, 65, 95), fill=rgb(fill_mark))
    buf = io.BytesIO()
    im.save(buf, "PNG")
    return buf.getvalue()


# ---- 1. the logo on a dark ground ---------------------------------------------------------------------------------------------------

def test_a_dark_logo_on_the_dark_panel_gets_a_plate():
    dark = _png(INK)
    assert look.logo_reads(dark, INK) < look.LOGO_READS, "its green shapes do not read on the green panel"
    png, how, share = look.logo_on_ground(dark, {"dark": dark}, INK, PAPER)
    assert how == "plate" and 0 <= share <= 1
    assert Image.open(io.BytesIO(png)).size[0] > 300 and Image.open(io.BytesIO(png)).getpixel((2, 60))[3] == 255


def test_a_light_variant_of_the_kit_is_chosen_before_a_plate():
    dark, light = _png(INK), _png("FAF7F1", "E8DCBE")
    png, how, _ = look.logo_on_ground(dark, {"dark": dark, "light": light}, INK, PAPER)
    assert how == "variant:light"


def test_a_logo_that_reads_is_drawn_as_it_is():
    light = _png("FAF7F1", "B07A46")
    _, how, share = look.logo_on_ground(light, {}, INK, PAPER)
    assert how == "as_is" and share >= look.LOGO_READS


def _deck(tmp_path):
    (tmp_path / "assets").mkdir()
    for name in ("plain", "plate"):
        (tmp_path / "assets" / f"{name}.png").write_bytes(_png(INK))
    return {"meta": {"client": "Marl and Maker", "theme": {"logo": {"asset": "img_plain", "placement": "cover_only",
                                                                     "on_dark": {"asset": "img_plate", "treatment": "plate"}}}},
            "assets": {"img_plain": {"file": "assets/plain.png"}, "img_plate": {"file": "assets/plate.png"}}}


def test_the_web_deck_takes_the_on_dark_asset_on_a_dark_slide(tmp_path):
    deck = _deck(tmp_path)
    (tmp_path / "assets" / "plate.png").write_bytes(look.plated(_png(INK), PAPER))
    import base64
    plate = base64.b64encode((tmp_path / "assets" / "plate.png").read_bytes()).decode()
    assert plate in render_web._cover_logo(deck, tmp_path, dark=True)
    assert plate not in render_web._cover_logo(deck, tmp_path, dark=False)


def test_the_pptx_takes_the_on_dark_asset_on_a_dark_palette(tmp_path):
    deck = _deck(tmp_path)
    cls = next(v for v in vars(render_pptx).values() if isinstance(v, type) and "_logo_file" in vars(v))
    me = SimpleNamespace(deck=deck, assets_dir=tmp_path, p=SimpleNamespace(dark=True))
    assert cls._logo_file(me) == tmp_path / "assets/plate.png"
    me.p = SimpleNamespace(dark=False)
    assert cls._logo_file(me) == tmp_path / "assets/plain.png"


def test_the_dark_ground_logo_survives_the_asset_prune(tmp_path):
    from deck import images
    deck = _deck(tmp_path)
    deck["slides"], deck["order"] = {}, []
    deck["assets"]["img_stray"] = {"file": "assets/stray.png"}
    assert look.logo_asset_ids(deck) == {"img_plain", "img_plate"}
    images.prune_assets(deck)
    assert set(deck["assets"]) == {"img_plain", "img_plate"}, "the local run lost the plate here: the logo vanished from the cover"


def test_a_lost_treatment_falls_back_to_the_logo(tmp_path):
    deck = _deck(tmp_path)
    del deck["assets"]["img_plate"]
    assert render_web._cover_logo(deck, tmp_path, dark=True), "never no logo because the treatment went missing"
