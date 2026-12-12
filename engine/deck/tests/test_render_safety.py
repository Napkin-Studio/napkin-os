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
    """``{slide id: number of picture figures}`` in a deck.html (a mock-up scene's <image> counts as the figure)."""
    out = {}
    for sec in re.finditer(r'<section class="slide[^"]*" id="([^"]+)".*?</section>', html, re.S):
        # an execution drawn as a mock-up (spec.MOCKUPS) carries its picture as an <image> inside the scene's SVG, not as a figure
        out[sec.group(1)] = sec.group(0).count('<figure class="pic') + (sec.group(0).count("<image") if "mock-scene" in sec.group(0) else 0)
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


# ------------------------------------------------------------------------------------------------- words that do not fit (web mode, a person's words)

STAMP = {"by": "Ana Ruiz", "at": "2026-12-06T10:00:00Z"}
LONG = " ".join(["Our shoppers refill bottles at every station because the water tastes clean and costs nothing extra"] * 30)


def _overfull(person: bool) -> tuple:
    """The Lumen golden with its insight slide (s04) far over-full, planned: ``(deck, sid)``. ``person`` stamps the words as typed by a person."""
    d = json.loads(FIX.read_text())
    sid = "s04"
    st = {"person": dict(STAMP)} if person else {}
    d["slides"][sid]["blocks"] = [{"kind": "text", "text": LONG, **st},
                                  {"kind": "bullets", "items": [{"text": LONG, **st}, {"text": LONG, **st}]}]
    d, _issues, _pending = layouts.plan(d, prefs={"density": "detailed"})
    return d, sid


def test_the_web_deck_wraps_a_long_word_and_fits_down_to_a_floor_then_marks_the_slide():
    css = render_web.theme_css(**render_web._brand_css({"client": "Lumen Water", "project": "P"}))
    assert ".slide{overflow-wrap:anywhere}" in css and ".split>*,.body>*{min-width:0}" in css
    ladder = re.search(r"const FIT=\[([^\]]+)\]", render_web.JS).group(1).split(",")
    assert float(ladder[-1]) == render_web.FIT_FLOOR == min(float(x) for x in ladder) and ".45" not in ladder
    assert "s.dataset.fit='over'" in render_web.JS and "classList.add('overfull')" in render_web.JS


def test_a_slide_whose_words_do_not_fit_is_recorded_and_named_on_needs_you(tmp_path):
    from deck import pitch_ready
    d, sid = _overfull(person=False)
    assert d["slides"][sid]["layout"]["fit"]["rung"] == "no_fit"
    marks = []
    render_web.render(d, Inputs(brief={}), tmp_path / "d.html", [], marks=marks)
    assert marks == [{"slide": sid, "n": 4, "estimated": True}]
    assert pitch_ready.sync_fit_needs(d) is False   # not a person's words, and not in web mode: the repair loop takes it
    assert pitch_ready.sync_fit_needs(d, {m["slide"] for m in marks})
    need = [x for x in d["meta"]["needs_you"] if x.get("check") == pitch_ready.FIT_NEEDS]
    assert need == [{"kind": "check", "text": "The words on slide 4 do not fit; shorten them or move one to the notes.", "slide": sid,
                     "check": "words_fit"}]
    assert pitch_ready.sync_fit_needs(d, set()) and not any(x.get("check") == "words_fit" for x in d["meta"].get("needs_you") or [])


def test_a_persons_words_that_overfill_a_slide_are_said_on_needs_you():
    from deck import pitch_ready
    d, sid = _overfull(person=True)
    assert d["slides"][sid]["layout"]["fit"]["rung"] == "no_fit" and pitch_ready.person_words(d["slides"][sid])
    assert all(LONG in str(b.get("text", "")) + str(b.get("items", "")) for b in d["slides"][sid]["blocks"])   # never cut
    assert pitch_ready.sync_fit_needs(d, {sid})   # the person's line, not the generic one, for their slide
    assert [x["text"] for x in d["meta"]["needs_you"]] == ["Your words overfill slide 4: shorten them or move one to the notes."]
    assert not re.search(r"\bs\d\d\b|person_overfill|no_fit", d["meta"]["needs_you"][0]["text"])   # plain words, no ids
    assert pitch_ready.sync_fit_needs(d, {sid}) is False   # said once


def test_web_render_mode_runs_the_geometry_checks_and_lists_what_does_not_fit(tmp_path, monkeypatch):
    from deck import pitch_ready, run_deck
    from deck.bench import fixtures
    monkeypatch.setenv("NAPKIN_DECK_RENDER", "web")
    monkeypatch.setattr(pitch_ready, "no_fit", lambda deck: [deck["order"][3]])   # one slide over by the plan's estimate
    out = fixtures.build_one("lumen_water", tmp_path / "run")
    rep = json.loads((out / "report.json").read_text())
    assert rep["qa"] == run_deck.NO_PPTX_CHECK and rep["qa_geometry"].startswith("QA: ") and (out / "qa.json").exists()
    assert not (out / "deck.pdf").exists()
    deck = json.loads((out / "deck.json").read_text())
    assert any(x.get("check") == "words_fit" and x["text"].startswith("The words on slide 4 do not fit") for x in deck["meta"]["needs_you"])


# ------------------------------------------------------------------------------------------------- figures with a unit, wide (CJK) characters

def test_a_figure_with_a_unit_is_measured_as_a_figure():
    from deck import theme as T
    for t in ("€1.2bn", "+12pp", "3.4x", "12m", "40k", "£3.5M", "20,000", "15%", "-30%", "1,200 pts"):
        assert T.is_figure(t), t
    for t in ("12 months", "EUR 120,000", "3.4 times", "x12", "m", "4x4 drive", "1bnx"):
        assert not T.is_figure(t), t


def test_a_figure_with_a_unit_takes_the_capitals_width_under_the_look(monkeypatch):
    from deck import qa_render, theme as T
    monkeypatch.setattr(spec, "LOOK_V3", True)
    assert qa_render.glyph_k(T.LOOK_HEAD, True, "€1.2bn") == T.fit_wf(T.LOOK_HEAD, True, caps=True) > T.fit_wf(T.LOOK_HEAD, True)


def test_wide_characters_count_about_one_em_and_latin_counts_its_length():
    from deck import mockup, qa_render, theme as T
    for t in ("refill", "Café naïve", "", "€1.2bn — 20%"):
        got = T.char_units(t, 0.5)
        assert got == len(t) and isinstance(got, int)   # Latin: exactly what it was
    assert T.char_units("水を補充", 0.5) == 8.0 and T.char_units("A水", 0.5) == 3.0
    r = R.Renderer(json.loads(FIX.read_text()), None)
    assert r.nlines("水" * 40, 4.0, 24) > r.nlines("a" * 40, 4.0, 24)
    # 10 Latin letters, not 12: under the shipped look a unit is measured letter by letter, and 12 bold Archivo a's (7.24 em) are
    # genuinely wider than the 7.2 em line, so 12 no longer fits on its real widths
    assert not r._units_fit("水" * 12, 4.0, 40) and r._units_fit("a" * 10, 4.0, 40)
    assert mockup.wrap("水" * 15, 3.0, 20) is None and mockup.wrap("a" * 15, 3.0, 20) is not None
    from pptx import Presentation
    from pptx.util import Inches, Pt
    prs = Presentation()
    tb = prs.slides.add_slide(prs.slide_layouts[6]).shapes.add_textbox(Inches(1), Inches(1), Inches(4), Inches(1))
    tb.text_frame.text = "水" * 40
    tb.text_frame.paragraphs[0].runs[0].font.size = Pt(24)
    cjk = qa_render._est_size(tb.text_frame, 4.0)[0]
    tb.text_frame.paragraphs[0].runs[0].text = "a" * 40
    assert cjk > qa_render._est_size(tb.text_frame, 4.0)[0]


# ------------------------------------------------------------------------------------------------- the render mode (deck image with LibreOffice)

@pytest.mark.parametrize("env, tools, want", [
    ("web", True, "web"), ("web", False, "web"),   # web: always the web render, LibreOffice or not
    ("auto", True, "full"), ("auto", False, "web"),   # auto (the image's default): LibreOffice when it is there
    ("", True, "full"), ("", False, "full"), ("full", False, "full"),   # unset: the full render (a missing LibreOffice fails the render step)
])
def test_the_render_mode_uses_libreoffice_when_auto_finds_it(monkeypatch, env, tools, want):
    from deck import run_deck
    monkeypatch.setenv("NAPKIN_DECK_RENDER", env)
    monkeypatch.setattr(run_deck.shutil, "which", lambda t: f"/usr/bin/{t}" if tools else None)
    assert run_deck.render_mode() == want
    assert run_deck.web_render() is (want == "web")


def test_auto_needs_both_libreoffice_and_poppler(monkeypatch):
    from deck import run_deck
    monkeypatch.setenv("NAPKIN_DECK_RENDER", "AUTO ")
    monkeypatch.setattr(run_deck.shutil, "which", lambda t: "/usr/bin/soffice" if t == "soffice" else None)
    assert run_deck.web_render()   # no pdftoppm: no page PNGs, so no full render
