"""Package 49, owner addition (2026-12-06: 'make sure the pictures don't have overflowing text'). The recorded Tessaly Health run (an invented
client) set slide 9's channel copy in the web deck's phone mock-up at a fixed 34 px, centred: it ran out of the phone at the top and the foot,
the notch sat on the first line and the opening line was gone. Now copy inside a mock-up (phone, poster) or a copy frame takes the largest
size its box holds down to a 12 pt floor; below the floor the web sets it as plain copy (never clipped, never spilled) and validate says so
(mock_text_overflow); the pptx's flow frame fits the same way; and the rendered-slide QA flags any text that runs out of the frame, panel or
picture it sits in. Offline: no model, no network.
Run from engine/: ``PYTHONPATH=. python3 -m pytest deck/tests/test_mock_text_fit.py``."""
from __future__ import annotations

import socket

import pytest
from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_SHAPE
from pptx.util import Inches, Pt

from deck import inputs, qa_render, render_pptx, render_web, spec, validate

#: Slide 9 of the recorded Tessaly Health run (stages/d_idea.json, execution 'Digital and social (age-gated)'), as the deck carried it.
S09_LINES = ["After a late shift, or another broken night, here's what to say tomorrow:",
             "\"I've had a few bad nights.",
             "Calmora Night. Available from pharmacies only.",
             "Calmora Night can cause drowsiness the following day.",
             "Always read the label. Calmora Night is for the short-term relief of occasional sleeplessness. If symptoms persist, talk to your doctor or pharmacist."]
S09_WHY = ("Instead it gives people the exact words to open the pharmacy conversation and leaves the advice to the counter. The next-day "
           "drowsiness warning and the mandatory line sit in the same plain type as the headline, so every ad ends at the counter.")


@pytest.fixture(autouse=True)
def no_socket(monkeypatch):
    def refuse(*a, **k):
        raise AssertionError("a mock-up text test opened a socket")
    monkeypatch.setattr(socket.socket, "connect", refuse)


def _s09(lines=S09_LINES, layout="execution"):
    s = {"type": "execution", "section": "The work", "title": "Digital and social (age-gated)", "label": "Execution digital and social",
         "blocks": [{"kind": "copy", "lines": list(lines), "answer": "", "basis": "creative"}, {"kind": "small", "text": S09_WHY, "basis": "creative"}],
         "claims": [], "visual": {"kind": "layout_hint", "hint": "Vertical feed format"}, "status": "drafted", "requirements": [], "footnotes": [], "notes": ""}
    if layout:
        s["layout"] = {"id": layout}
    return s


def _phone_markup(lines, ans=""):
    return render_web._Slide(inputs.Inputs(brief={})).mock({"kind": "copy", "lines": lines, "answer": ans, "frame": "phone"})


def test_slide_9s_copy_never_runs_out_of_the_web_phone():
    assert spec.frame_for("Digital and social (age-gated)") == "phone"
    assert render_web.phone_px(S09_LINES) is None   # even at 24 px (12 pt) the five lines are taller than the screen
    html = _phone_markup(S09_LINES)
    assert 'class="phone"' not in html and 'class="frame copy"' in html, html[:200]   # the run: a 34 px phone the words ran out of
    assert S09_LINES[0] in html.replace("&#x27;", "'").replace("&quot;", '"').replace("&#39;", "'")   # the opening line is kept


def test_copy_that_fits_the_phone_takes_the_largest_size_that_fits():
    short = ["A few bad nights?", "Say so at the counter."]
    assert render_web.phone_px(short) == render_web.PHONE_PX[0]
    mid = S09_LINES[:4]
    px = render_web.phone_px(mid)
    assert px is not None and render_web.FRAME_FLOOR_PX <= px < render_web.PHONE_PX[0]
    html = _phone_markup(mid)
    assert 'class="phone"' in html and html.count(f"font-size:{px}px") == len(mid)


def test_the_phone_screen_never_centres_text_above_its_top_and_the_page_shrinks_or_unframes_what_still_spills():
    css = render_web.CSS_LAYOUT
    screen = css[css.index(".phone .screen{"):].split("}", 1)[0]
    assert "justify-content:center" not in screen and "overflow:hidden" not in screen   # centred overflow hid the opening line; never clip
    assert ".phone .screen>:first-child{margin-top:auto}" in css and ".mock-wrap.plain" in css
    assert "function mocks(s)" in render_web.JS and "classList.add('plain')" in render_web.JS


def test_validate_names_copy_that_cannot_sit_in_its_mock_up():
    s = _s09()
    assert "does not fit inside the phone" in (render_web.mock_overflow(s) or "")
    assert render_web.mock_overflow(_s09(layout="picture_column")) is None   # the copy is the picture column's lead: no phone to run out of
    assert render_web.mock_overflow(_s09(lines=["A few bad nights?"])) is None
    deck = {"meta": {"client": "Tessaly Health", "project": "Calmora Night launch", "audience": "review", "format": "pitch"},
            "order": ["s09"], "slides": {"s09": s}, "requirements": {}}
    got = [f for f in validate.run(deck, inputs.Inputs(brief={})) if f["check"] == "mock_text_overflow"]
    assert got and got[0]["slide"] == "s09" and got[0]["level"] == "warn"


def _frame_deck(lines):
    s = _s09(lines, layout=None)
    return {"meta": {"client": "Tessaly Health", "project": "Calmora Night launch", "audience": "review", "format": "pitch"},
            "order": ["s09"], "slides": {"s09": s}, "requirements": {}}


def _copy_runs(pptx):
    prs = Presentation(str(pptx))
    for sh in prs.slides[0].shapes:
        if sh.has_text_frame and "Always read the label" in sh.text_frame.text:
            return sh, [r.font.size.pt for p in sh.text_frame.paragraphs for r in p.runs if r.font.size]
    raise AssertionError("the copy was not drawn")


def test_the_pptx_copy_frame_fits_its_copy_and_says_when_it_cannot(tmp_path):
    extra = "Calmora Night. Available from pharmacies only, from the counter, after a word with the pharmacist on duty."
    long = S09_LINES + [extra]
    pf: list = []
    out = render_pptx.render(_frame_deck(long), inputs.Inputs(brief={}), tmp_path / "d.pptx", theme="classic", picture_findings=pf)
    sh, sizes = _copy_runs(out)
    assert sizes and max(sizes) < 15, sizes   # the run's frame: a fixed 15 pt for long copy, whatever its height
    assert not [f for f in pf if f["check"] == "mock_text_overflow"]
    qa = qa_render.check_pptx(out)
    assert not [f for fs in qa["slides"].values() for f in fs if f["check"] in ("mock_text_overflow", "text_overflow")], qa["slides"]
    huge = S09_LINES + [extra] * 3
    pf2: list = []
    render_pptx.render(_frame_deck(huge), inputs.Inputs(brief={}), tmp_path / "h.pptx", theme="classic", picture_findings=pf2)
    assert [f for f in pf2 if f["check"] == "mock_text_overflow" and f["slide"] == "s09"]


def test_the_render_qa_flags_text_that_runs_out_of_the_frame_it_sits_in(tmp_path):
    prs = Presentation()
    prs.slide_width, prs.slide_height = Inches(13.333), Inches(7.5)
    sl = prs.slides.add_slide(prs.slide_layouts[6])
    box = sl.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE, Inches(7), Inches(1.5), Inches(5), Inches(2.5))
    box.fill.solid()
    box.fill.fore_color.rgb = RGBColor(0x1B, 0x24, 0x30)
    tb = sl.shapes.add_textbox(Inches(7.3), Inches(1.8), Inches(4.4), Inches(1.9))
    tb.text_frame.word_wrap = True
    for i, ln in enumerate(S09_LINES * 2):
        p = tb.text_frame.paragraphs[0] if i == 0 else tb.text_frame.add_paragraph()
        r = p.add_run()
        r.text, r.font.size = ln, Pt(18)
        r.font.color.rgb = RGBColor(0xFF, 0xFF, 0xFF)
    f = tmp_path / "spill.pptx"
    prs.save(str(f))
    got = [x for fs in qa_render.check_pptx(f)["slides"].values() for x in fs if x["check"] == "mock_text_overflow"]
    assert got and "runs out of the frame" in got[0]["message"], got


def test_a_bleeds_words_sit_where_and_at_the_size_the_pptx_set_them():
    """Slide 7 of the run (full_bleed_statement on a designed panel): the web set the title at 84 px, 70 px under the zone's top (the idea
    type's title rule beat the bleed's), lower than the engine's PNG. With the pptx's record it takes the pptx's sizes at the zone's top."""
    s = {"type": "idea", "title": "A few bad nights? Say so at the counter.",
         "blocks": [{"kind": "text", "text": "We give occasional sleepers the exact words to open the pharmacy conversation."}],
         "slots": {"picture": {"kind": "image", "image": {"kind": "photo", "status": "made", "aspect": "16:9",
                                                          "text_zone": {"zone": "top_right", "text": "FAF7F1", "colour": "1B2430", "alpha": 0.4}}}}}
    deck = {"meta": {"client": "Tessaly Health"}, "order": ["s07"], "slides": {"s07": s}}
    b = render_web._Slide(inputs.Inputs(brief={}))
    html = render_web._v3_body(s, b, s["blocks"], "full_bleed_statement", deck, [40.0, 22.0])
    assert "--hpx:80px" in html and "--lpx:44px" in html and "top:108px" in html
    css = "".join(v for k, v in vars(render_web).items() if k.isupper() and isinstance(v, str) and "{" in v)
    assert '.v3bl[style*="--hpx"] .hero{font-size:var(--hpx);margin:0 0 var(--hmb)}' in css   # beats .t-idea h1.title (0,2,1) by specificity
    plain = render_web._v3_body(s, render_web._Slide(inputs.Inputs(brief={})), s["blocks"], "full_bleed_statement", deck)
    assert "--hpx" not in plain   # a web-only render keeps today's sizes
