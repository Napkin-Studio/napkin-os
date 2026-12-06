"""Render safety (wp/deck-render-safety): a made picture at any spec.IMAGE_ASPECTS entry renders at every slide size, in both renderers.

Offline: grey stand-in pictures, no model, no network, no LibreOffice. The side-picture tables (render_web.PIC_SIDE, render_pptx.SIDE) once
held only 16:9, 4:3, 4:5 and 9:16, while images.slot_aspect gives 3:2 at 4:3 and A4: a 4:3 or A4 deck with a made picture raised KeyError
and wrote no deck.html.
"""
from __future__ import annotations

import json
import re
from pathlib import Path

import pytest

from deck import images, layouts, render_pptx as R, render_web, spec
from deck.inputs import Inputs

FIX = Path(__file__).parent / "fixtures" / "lumen_water" / "golden_deck.json"
SIZES = ("16:9", "4:3", "a4")
#: The picture-bearing slide types (the golden deck has each); picture_column is a layout, forced on the audience slide in the look-v3 run.
PICTURED = ("title", "idea", "real_question", "audience", "proposition", "execution")
AID = "img_aaaaaaaaaaaa"


def _picture(tmp_path: Path, aspect: str) -> tuple:
    from PIL import Image
    w, h = (int(x) for x in aspect.split(":"))
    k = 480 / max(w, h)
    p = tmp_path / f"p{w}x{h}.jpg"
    Image.new("RGB", (int(w * k), int(h * k)), (120, 130, 140)).save(p)
    return p, {"width": int(w * k), "height": int(h * k), "sha256": "0" * 64, "rights": "owned"}


def _deck(size: str, aspect: str, rec: dict) -> dict:
    d = json.loads(FIX.read_text())
    if size != "16:9":
        d["meta"].setdefault("preferences", {})["size"] = {"canvas": size, "source": "person"}
    d["assets"] = {AID: rec}
    for sid in d["order"]:
        if d["slides"][sid]["type"] in PICTURED:
            d["slides"][sid].setdefault("slots", {})["picture"] = {"kind": "image", "image": {
                "kind": "photo", "status": "made", "aspect": aspect, "asset": AID, "basis": "creative", "alt": "A grey stand-in"}}
    return d


def _render_both(d: dict, tmp_path: Path, pic: Path, column: bool = False) -> tuple:
    d, _issues, _pending = layouts.plan(d, prefs={"density": "detailed"})
    if column:
        aud = next(sid for sid in d["order"] if d["slides"][sid]["type"] == "audience")
        d["slides"][aud]["layout"] = {**(d["slides"][aud].get("layout") or {}), "id": "picture_column"}
    pics, placed = {AID: pic}, set()
    R.render(d, Inputs(brief={}), tmp_path / "d.pptx", None, [], pictures=pics, placed=placed)
    render_web.render(d, Inputs(brief={}), tmp_path / "d.html", [], pictures=pics, placed=placed)
    return d, placed, (tmp_path / "d.html").read_text()


def _figures(html: str) -> dict:
    """``{slide id: number of picture figures}`` in a deck.html."""
    out = {}
    for sec in re.finditer(r'<section class="slide[^"]*" id="([^"]+)".*?</section>', html, re.S):
        out[sec.group(1)] = sec.group(0).count('<figure class="pic')
    return out


@pytest.mark.parametrize("size", SIZES)
@pytest.mark.parametrize("aspect", spec.IMAGE_ASPECTS)
def test_a_made_picture_at_any_aspect_renders_at_every_size(tmp_path, size, aspect):
    pic, rec = _picture(tmp_path, aspect)
    d, placed, html = _render_both(_deck(size, aspect, rec), tmp_path, pic)
    figs = _figures(html)
    pictured = [sid for sid in d["order"] if d["slides"][sid]["type"] in PICTURED]
    assert (tmp_path / "d.pptx").exists() and sum(figs.values()) >= len(pictured) - 1
    for sid in pictured:   # the web deck draws a figure on every slide the pptx placed a picture on
        if (sid, "picture") in placed:
            assert figs.get(sid), (size, aspect, sid)


@pytest.mark.parametrize("size", SIZES)
@pytest.mark.parametrize("aspect", ("3:2", "1:1"))
def test_the_look_v3_layouts_and_picture_column_take_the_new_aspects(tmp_path, monkeypatch, size, aspect):
    for name in ("LOOK_V2", "LOOK_V3", "GRAPHICS"):
        monkeypatch.setattr(spec, name, True)
    pic, rec = _picture(tmp_path, aspect)
    d, _placed, html = _render_both(_deck(size, aspect, rec), tmp_path, pic, column=True)
    aud = next(sid for sid in d["order"] if d["slides"][sid]["type"] == "audience")
    assert (tmp_path / "d.pptx").exists() and _figures(html).get(aud) and "pic-col" in html


def test_side_picture_widths_cover_every_aspect_and_lookups_are_total():
    for a in spec.IMAGE_ASPECTS:
        assert a in render_web.PIC_SIDE and a in R.Renderer.SIDE
    assert render_web.PIC_SIDE["4:3"] < render_web.PIC_SIDE["3:2"] < render_web.PIC_SIDE["16:9"]
    assert render_web.PIC_SIDE["1:1"] < render_web.PIC_SIDE["4:3"] and R.Renderer.SIDE["1:1"][0] < R.Renderer.SIDE["4:3"][0]
    assert images.by_aspect({"16:9": 1, "4:3": 2, "9:16": 3}, "3:2") == 2   # nearest by log ratio
    assert images.by_aspect({"16:9": 1, "4:3": 2, "9:16": 3}, "2:3") == 3
    assert images.by_aspect({"16:9": 1}, "bad") == 1 and images.by_aspect({"16:9": 1}, None) == 1


def test_the_3x2_width_class_has_its_margin_and_narrows_at_4x3():
    from deck import theme as T
    assert ".pw530 header" in render_web.pic_css('<section class="slide pic-side pw530">') and ".pw530" not in render_web.pic_css("")
    assert ".pw530 .pics.side{zoom:" in render_web.size_css(T.CANVASES["4:3"])
