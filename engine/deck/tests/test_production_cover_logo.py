"""A deck spun off a Production project wears the Brand Clan's logo on its cover (UAT 2026-11-26: it did not)."""
from __future__ import annotations

import base64
import json
import shutil
import sys
import zipfile
from pathlib import Path

from deck import prod_picker as pp
from deck.tests.test_brand_upstream import BRAND_ID, COPPER, _png
from deck.tests.test_production_spinoff import SOURCE_ID, FakeRelay, carried_doc, mb

HERE = Path(__file__).resolve().parent


def test_a_production_made_deck_draws_the_brand_clans_logo_on_its_cover(tmp_path, monkeypatch, demo_stages, build_demo):
    pics = {k: mb.draw(*v) for k, v in mb.PICTURES.items()}
    monkeypatch.setattr(pp, "RELAY_FETCH", FakeRelay(pics))
    st = tmp_path / "stages"
    shutil.copytree(demo_stages, st)
    up = tmp_path / "up.json"
    up.write_text(json.dumps({"id": SOURCE_ID, "data": carried_doc(pics)}))
    bu = tmp_path / "bu.json"
    bu.write_text(json.dumps({"id": BRAND_ID, "version": 2, "data": COPPER,
                              "logos": {f"human/assets/brand/{BRAND_ID}/ab12-wordmark.png": base64.b64encode(_png()).decode()}}))
    run = build_demo(st, tmp_path / "out", "--production-upstream", str(up), "--brand-upstream", str(bu))
    deck = json.loads((run / "deck.json").read_text())
    lg = deck["meta"]["theme"].get("logo")
    assert lg, deck["meta"]["theme"]
    f = run / deck["assets"][lg["asset"]]["file"]
    assert f.is_file(), "the logo file was wiped"
    pptx = zipfile.ZipFile(run / "deck.pptx")
    media = [n for n in pptx.namelist() if n.startswith("ppt/media/")]
    slide1 = pptx.read("ppt/slides/slide1.xml").decode()
    assert "<p:pic>" in slide1 and media
    html = (run / "deck.html").read_text()
    assert "brand-logo" in html and " logo\"" in html
