"""UAT round 3 deck polish (features/uat-flow-fixes.clan): a client export carries no internal status mark, the picture labels never
overlap text or clip, a title never runs into the text under it, the words never cover the product, and the storyboard copy counts the
frames drawn. Offline: no model, no network, no LibreOffice."""
from __future__ import annotations

import copy
import json
import shutil
import sys
from pathlib import Path

import pytest
from PIL import Image, ImageDraw
from pptx import Presentation
from pptx.util import Emu

from deck import from_production as fp, images, spec

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE / "fixtures" / "production_demo"))
import make_bundle as mb   # noqa: E402

sys.path.remove(str(HERE / "fixtures" / "production_demo"))

LABELS = ("Caption", "MockupLabel", "PictureLabel", "MockupPill")


@pytest.fixture
def gr(monkeypatch):
    monkeypatch.setattr(spec, "LOOK_V3", True)
    monkeypatch.setattr(spec, "GRAPHICS", True)


@pytest.fixture(scope="module")
def bundle(tmp_path_factory):
    p = tmp_path_factory.mktemp("prod") / "napkin-lumen-water-production.zip"
    mb.build(p)
    return p


@pytest.fixture(scope="module")
def prod(bundle):
    return fp.build(bundle, at="2026-11-18T10:00:00+00:00")[0]


def _flagged_stages(tmp_path, demo_stages, bundle):
    """The demo's stages with a Production project whose every picture Production itself flagged ('needs a look')."""
    st = tmp_path / "stages"
    shutil.copytree(demo_stages, st)
    assert fp.main([str(bundle), "--stages", str(st)]) == 0
    pf = st / "production.json"
    data = json.loads(pf.read_text())
    for it in data["items"].values():
        it["status"], it["reason"] = "look", "Flagged by review in Production: needs a look"
    pf.write_text(json.dumps(data))
    return st


def _texts(prs):
    return [sh.text_frame.text for sl in prs.slides for sh in sl.shapes if sh.has_text_frame]


def _rect(sh):
    return (sh.left, sh.top, sh.left + sh.width, sh.top + sh.height)


def _hit(a, b):
    return a[0] < b[2] and b[0] < a[2] and a[1] < b[3] and b[1] < a[3]


@pytest.fixture(scope="module")
def runs(tmp_path_factory, demo_stages, bundle, build_demo):
    import deck.spec as sp
    old = (sp.LOOK_V3, sp.GRAPHICS)
    sp.LOOK_V3 = sp.GRAPHICS = True
    try:
        st = _flagged_stages(tmp_path_factory.mktemp("fl"), demo_stages, bundle)
        review = build_demo(st, tmp_path_factory.mktemp("r") / "o", "--pictures", "creative_cover", "--production")
        clean = build_demo(st, tmp_path_factory.mktemp("c") / "o", "--pictures", "creative_cover", "--production", "--clean-export")
    finally:
        sp.LOOK_V3, sp.GRAPHICS = old
    return review, clean


def test_the_review_deck_asks_to_check_a_flagged_production_picture_and_the_clean_export_leaves_it_out(runs):
    """Owner 2026-12-01 (deck-more-pictures, decision 5) reversed the export rule: a Production picture flagged for a look was drawn unmarked
    in the export; now the review labels it 'Production · Check this picture' and the clean export leaves it out, its slot saying why."""
    review, clean = runs
    words = lambda prs: [t.replace("\xa0", " ") for t in _texts(prs)]   # noqa: E731  (the renderer glues a label's last two words with a no-break space)
    assert any(spec.CHECK_PICTURE in t for t in words(Presentation(str(review / "deck.pptx")))), "the review render asks for a check"
    prs = Presentation(str(clean / "deck.pptx"))
    assert not any("Flagged" in t or spec.CHECK_PICTURE in t for t in words(prs))
    for sl in prs.slides:
        for sh in sl.shapes:
            if sh.shape_type == 13:   # no red outline on any picture
                assert sh.line.fill.type is None or str(sh.line.color.rgb) != "C0392B"
            if sh.name == "PictureLabel":
                assert str(sh.fill.fore_color.rgb) != "B03225"
    html = (clean / "deck.html").read_text()
    assert "Flagged" not in html and 'class="pic flagged"' not in html and "plabel flagged" not in html and spec.CHECK_PICTURE not in html
    assert spec.CHECK_PICTURE in (review / "deck.html").read_text()
    deck = json.loads((clean / "deck.json").read_text())   # the export's slots say why the picture is not there, never dropped silently
    held = [im for _, _, im in images.image_slots(deck) if (im.get("from") or {}).get("kind") == "production" and im.get("status") == "empty"]
    assert held and all(im["reason"].startswith(spec.CHECK_PICTURE) for im in held if "flagged for a look" in im["reason"])
    assert any("flagged for a look" in im["reason"] for im in held)
    rdeck = json.loads((review / "deck.json").read_text())   # the review keeps the status for the app's review
    assert any(im.get("status") == "flagged" for _, _, im in images.image_slots(rdeck))


def test_a_picture_label_never_overlaps_text_or_clips(runs):
    # the review deck: its every picture is flagged, so the clean export carries none (deck-more-pictures, decision 5); the review's labels
    # are the longer 'Production · Check this picture', the harder case
    prs = Presentation(str(runs[0] / "deck.pptx"))
    seen = 0
    for sl in prs.slides:
        labels = [sh for sh in sl.shapes if sh.name in ("PictureLabel", "MockupPill")]
        words = [sh for sh in sl.shapes if sh.has_text_frame and sh.name not in LABELS and sh.text_frame.text.strip()]
        for lab in labels:
            seen += 1
            assert not any(_hit(_rect(lab), _rect(w)) for w in words), (lab.name, [w.text_frame.text[:30] for w in words if _hit(_rect(lab), _rect(w))])
            assert lab.top + lab.height <= prs.slide_height and lab.left + lab.width <= prs.slide_width
        for sh in sl.shapes:
            if sh.name in ("Caption", "MockupLabel") and sh.has_text_frame and sh.text_frame.text.replace("\xa0", " ") in (spec.MOCKUP_LABEL, spec.PRODUCTION_LABEL,
                                                                                              f"{spec.PRODUCTION_LABEL} · {spec.CHECK_PICTURE}"):
                for r in sh.text_frame.paragraphs[0].runs:
                    assert r.font.size.pt == 10, "the label is set at the size its pill is measured at"
    assert seen


def test_every_title_shrinks_inside_its_box_rather_than_over_the_text_below(runs):
    prs = Presentation(str(runs[1] / "deck.pptx"))
    titles = [sh for sl in prs.slides for sh in sl.shapes if sh.name == "Title"]
    assert titles
    for sh in titles:
        body = sh._element.txBody.bodyPr
        assert body.find("{http://schemas.openxmlformats.org/drawingml/2006/main}normAutofit") is not None, sh.text_frame.text[:40]


# -- the words never cover the product ------------------------------------------------------------------------------------------
def _can_picture(tmp_path, cx=0.5):
    p = tmp_path / "kv.jpg"
    im = Image.new("RGB", (1365, 768), (90, 100, 120))
    d = ImageDraw.Draw(im)
    x = int(cx * 1365)
    d.rectangle([x - 110, 120, x + 110, 700], fill=(220, 200, 170))
    im.save(p)
    return p


def _kv(focal_x):
    return {"kind": "illustration", "status": "made", "asset": "img_a", "aspect": "16:9", "focal": {"x": focal_x, "y": 0.5},
            "from": {"kind": "production", "key": "k"}}


def test_a_zone_that_reaches_the_subject_is_refused():
    band = images.subject_band(_kv(0.5), {"img_a": {"width": 1365, "height": 768}})
    assert band and band[0] < 6.67 < band[1]
    for z in ("bottom_left", "middle_left", "top_left", "bottom_right", "middle_right", "top_right"):
        assert not images.zone_clear_of(z, band)   # the 6.6 in block reaches the can from either side
    left = images.subject_band(_kv(0.12), {"img_a": {"width": 1365, "height": 768}})
    assert images.zone_clear_of("middle_right", left) and not images.zone_clear_of("middle_left", left)
    assert images.subject_band({**_kv(0.5), "from": {"kind": "upload"}}, None) is None   # no known subject: nothing held clear


def test_the_finder_gives_no_zone_when_the_can_is_in_the_middle(tmp_path):
    p = _can_picture(tmp_path)
    assert images.text_zone(p, focal={"x": 0.5, "y": 0.5}).get("zone")   # by pixels alone a zone reads
    band = images.subject_band(_kv(0.5), {"img_a": {"width": 1365, "height": 768}})
    got = images.text_zone(p, focal={"x": 0.5, "y": 0.5}, subject=band)
    assert got["none"] and "product" in got["reason"]


def test_solve_text_zones_holds_a_production_key_visual_clear(tmp_path):
    p = _can_picture(tmp_path)
    deck = {"order": ["s1"], "assets": {"img_a": {"width": 1365, "height": 768}},
            "slides": {"s1": {"type": "title", "slots": {"picture": {"kind": "image", "image": _kv(0.5)}}}}}
    got = images.solve_text_zones(deck, {"img_a": p})
    assert got[0][1].get("none")


# -- the storyboard copy counts the frames drawn ----------------------------------------------------------------------------------
def test_the_storyboard_copy_counts_the_frames_drawn(gr, prod):
    d = {"meta": {"client": "Lumen Water"}, "order": ["s3"], "slides": {"s3": {
        "type": "execution", "title": "TV film", "notes": "",
        "blocks": [{"kind": "text", "text": "Role: Six stills that tell the swap in sequence."},
                   {"kind": "copy", "lines": ["Frame 1: A.", "Frame 2: B.", "Frame 3: C.", "Frame 4: D.", "Frame 5: E.", "Frame 6: F.", "Contains caffeine."]}]}}}
    images.bind_production(d, prod)
    s = d["slides"]["s3"]
    n = len(s["strip"]["shots"])
    assert n == 3
    assert s["blocks"][0]["text"] == "Role: Three stills that tell the swap in sequence."
    left = [ln for b in s["blocks"] if b["kind"] == "copy" for ln in b["lines"]]
    assert not any(ln.startswith(("Frame 4", "Frame 5", "Frame 6")) for ln in left) and "Contains caffeine." in left
    assert "Frame 5: E." in s["notes"] and "Frame 6: F." in s["notes"]   # the words are moved, never lost
    assert s["strip"]["captions"] == ["A.", "B.", "C."]


def test_fit_storyboard_copy_leaves_a_matching_count_alone():
    s = {"blocks": [{"kind": "text", "text": "Four stills run as a carousel."}], "notes": ""}
    assert images.fit_storyboard_copy(s, [1, 2, 3, 4]) == [] and s["blocks"][0]["text"] == "Four stills run as a carousel."


# -- Built from names Production ------------------------------------------------------------------------------------------------
def test_built_from_names_production_when_the_deck_came_from_a_production_project(tmp_path):
    from deck import run_state as rs
    rows = rs.checks_list({"tier": "brief+research", "production": True}, tmp_path)
    assert rows[0]["text"] == "Built from: brief+research+production"
    assert rs.checks_list({"tier": "brief+research"}, tmp_path)[0]["text"] == "Built from: brief+research"


# -- the storyboard slide names the film, never a frame index (pc live walk 2026-11-25: 'Storyboard frames (frame 1)') --------
@pytest.mark.parametrize("title", ["Storyboard frames (frame 1)", "Storyboard frames (frame 1 of 3)", "Storyboard frames, frame 1 of 3", "Storyboard frames: frame 1 of 3", "Storyboard frames"])
def test_the_storyboard_slide_names_its_film_not_a_frame_index(prod, title):
    d = {"meta": {"client": "Lumen Water"}, "order": ["s3"], "slides": {"s3": {
        "type": "execution", "title": title, "label": f"Execution {title}", "notes": "", "blocks": [{"kind": "copy", "lines": ["In their own words."]}]}}}
    images.bind_production(d, prod)
    s = d["slides"]["s3"]
    assert s["title"] == "Storyboard frames: The Tap Tells film"   # the storyboard's own title (Production's route or film), not 'frame 1'
    assert s["label"] == "Execution Storyboard frames: The Tap Tells film"


def test_a_storyboard_heading_that_says_what_it_shows_keeps_its_words(prod):
    d = {"meta": {}, "order": ["s3"], "slides": {"s3": {"type": "execution", "title": "Storyboard frames: six stills as a carousel (frame 2 of 6)",
                                                     "notes": "", "blocks": []}}}
    images.bind_production(d, prod)
    if spec.GRAPHICS:   # deck-graphics draws the demo's three shots as a strip and fits the count word to them; the heading keeps its words otherwise
        assert d["slides"]["s3"]["title"] == "Storyboard frames: three stills as a carousel"
    else:
        assert d["slides"]["s3"]["title"] == "Storyboard frames: six stills as a carousel"


def test_a_storyboard_with_only_the_default_title_takes_the_name_the_film_goes_by(prod):
    p = copy.deepcopy(prod)
    for it in p["items"].values():
        it.pop("storyboard_title", None)
    p["project"]["title"] = "Warm sunlight spills across a quiet kitchen counter."
    d = {"meta": {}, "order": ["s3"], "slides": {"s3": {"type": "execution", "title": "Storyboard frames (frame 1)", "notes": "", "blocks": []}}}
    images.bind_production(d, p)
    assert d["slides"]["s3"]["title"] == "Storyboard frames: Warm sunlight spills across a quiet…"
    p["project"]["title"] = "Untitled project"   # nothing it goes by: only the frame index leaves
    d["slides"]["s3"]["title"] = "Storyboard frames (frame 1)"
    images.bind_production(d, p)
    assert d["slides"]["s3"]["title"] == "Storyboard frames"


def test_a_film_that_names_itself_goes_by_that_name_in_the_deck():
    doc = {"project": {"id": "proj_x", "title": "Untitled project"}, "briefs": {},
           "scenes": {"scene_1": {"id": "scene_1", "rank": "a0", "text": ""}},
           "shots": {"shot_1": {"id": "shot_1", "scene_id": "scene_1", "rank": "a0", "action": "  Warm sunlight   spills across a quiet kitchen counter.\nA hand."}}}
    assert fp.film_name(doc) == "Warm sunlight spills across a quiet kitchen counter."
    assert fp.film_name({**doc, "briefs": {"brief_1": {"title": "Copperell refill oil"}}}) == "Copperell refill oil"
    assert fp.film_name({**doc, "project": {"id": "proj_x", "title": "Kitchen light"}}) == "Kitchen light"
    assert fp.film_name({"project": {"id": "proj_x", "title": "Untitled project"}}) == ""
