"""Stage h: rendered-slide QA. Deterministic, no model, no new dependency (ADR 0016, NAPKIN-EDGE gap 9).

    python3 -m deck.qa_render deck.pptx [--pdf deck.pdf] [--out DIR] [--validation validation.json]

Reads the finished ``.pptx`` (python-pptx) and, when a PDF is given, a low-resolution render of it
(``pdftoppm`` writes a P6 PPM that a tiny pure-Python parser reads: no Pillow). Findings are
``{check, level: warn|error, message}`` per slide. A QA finding never fails a build: ``run`` never
raises, and a pptx it cannot open becomes one error under the key ``"deck"``.

Checks (geometry, from the pptx):
  off_slide       a shape reaches outside the slide
  margin          a text frame closer than MARGIN_IN to a slide edge (footer furniture is exempt: it
                  sits in the margin on purpose)
  text_overlap    the estimated text of two frames overlaps (a warning; under spec.FINISH, when one frame's text runs out of its own
                  box into the other, it is ``text_collision``, an ERROR: the hero '20,000' that wrapped onto 'By when' passed as a warning)
  word_break      (spec.FINISH) a display word (20 pt and up) wider than its frame's line: it breaks across lines (an error)
  text_overflow   estimated text height clearly over its frame, or running off the slide bottom
  min_font        a run under its floor: title 24 pt, body 12 pt, caption 10 pt, footer 9 pt. The floors
                  are theme.Scale's (title_min, body_floor, caption_floor, foot_floor), the same numbers the
                  renderer clamps to, so a layout theme cannot trip them by construction. A frame named
                  "Caption" is a label (floor 10); the frames in CHROME (footer, slide number, source keys,
                  DRAFT and CHECK FAILED marks) answer to the footer floor only: a named allowance, not a
                  blanket exemption
  placeholder     '[Agency]', 'lorem', 'TBD', 'XXX' on a presented slide; on a file that is sent, any CLIENT_BANNED word on any slide (a slide the validator already
                  flags for the [Agency] placeholder is skipped)
  code_leak       (spec.PITCH_READY) an internal reference code (pitch_ready.has_code: prompt:43, brief:insight, ic_feeling, T1) in a
                  presented slide's text or table: an error
  contrast        WCAG ratio of a run's colour on its shape fill or the slide background, where both
                  are known: 4.5:1 text, 3:1 large text (18 pt, or 14 pt bold)
  picture_stretch a picture drawn at an aspect that differs from the crop it shows by more than spec.PICTURE_STRETCH_TOL
                  (read from the pptx: the picture's srcRect and its box, never from pixels)
  picture_lowres  a picture with fewer than spec.PICTURE_MIN_PPI pixels per inch, measured on the crop that is shown
                  (the source pixels kept after the crop, over the box's inches)
  The existing contrast check skips text set over a picture: the picture is not a fill, so the slide's background
  would be compared and the check would pass without looking (text_on_image_contrast measures it instead).
Pixels (from the render):
  text_on_image_contrast  text over a picture, measured on the rendered page: the text colour against the average of the
                  pixels around it, 4.5:1 (3:1 for large text). Under spec.LOOK_V3 (deck-look step 7, p_text_on_image) it is measured on
                  a TEXT-FREE render instead (the deck again with every text frame over a picture emptied, its shapes and scrims kept):
                  the 10th-percentile per-pixel contrast of the text colour over the frame's box, the mean hiding a busy picture no
                  longer; every measured run is recorded in ``text_on_image`` [{slide, name, text, size, p10, need, pass}]. Under LOOK_V3
                  any run under AA there is an ERROR (not a warning). This is a check at render time only: a picture a person swaps
                  in later (in PowerPoint) is never re-measured, and no scrim floor can guarantee it stays readable.
  mostly_empty    almost nothing but background
  one_corner      the content sits in one corner (share of non-background area per third of the slide)
  q_no_hole       (spec.LOOK_V3 only, advisory) the largest empty rectangle of the slide on a 96 x 54 cell grid inside 3-97% x and
                  3-90% y: over spec.HOLE_GATE (20%) the gate value, over spec.HOLE_ADVISORY (12%) advisory; pixels[n]["hole"] and
                  summary.holes {median, max, over_gate} record it (Gamma's Lumen deck: median 6.6%, max 17%)

The text-height estimate is a character-count one (average glyph width as a share of the font size),
so it flags only what is clearly over. Hidden slides (the appendix) are checked for geometry but not
for placeholders, and are not in the PDF, so they get no pixel check.
"""
from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import sys
import tempfile
from collections import Counter
from pathlib import Path

from . import spec
from .theme import LOOK_BODY, LOOK_HEAD, Scale, char_units, fit_fonts, fit_wf, is_figure, text_em, wrap_em

EMU_IN = 914400
MARGIN_IN = 0.5
#: Minimum point sizes by role, read from the theme's scale (one source of truth with the renderer).
_SCALE = Scale()
FLOORS = {"title": float(_SCALE.title_min), "body": float(_SCALE.body_floor),
          "caption": float(_SCALE.caption_floor), "foot": float(_SCALE.foot_floor)}
#: Frames that are footer or watermark furniture: they sit in the margin by design and may be set as small
#: as the footer floor (9-10 pt). This is the named allowance for footer and source lines.
CHROME = {"Watermark", "SlideNumber", "Footnotes", "Section", "CheckFailed"}
#: Frames that are labels (a tag over a card, a kicker, an illustrative note): the caption floor.
CAPTION_NAMES = {"Caption"}
#: Left-over filler. [Agency] is skipped on a slide the validator already flags.
FILLER = (
    ("[Agency]", re.compile(r"\[Agency\]")),
    ("lorem ipsum", re.compile(r"\blorem\b|\bipsum\b", re.I)),
    ("TBD", re.compile(r"\bTBD\b")),
    ("XXX", re.compile(r"\bXXX+\b")),
)
SERIF = ("cambria", "georgia", "times", "garamond")
PIXEL_DPI = 30
#: Share of the slide that is not background, below which it reads as empty (warn) or blank (error).
EMPTY_WARN, EMPTY_ERROR = 0.02, 0.004
#: Share of the content in one third (both ways) above which it reads as one corner.
CORNER_SHARE = 0.8


# ---------------------------------------------------------------- colour

def _lum(c) -> float:
    """WCAG relative luminance of an (r, g, b) tuple of 0-255 values."""
    def f(v):
        v /= 255
        return v / 12.92 if v <= 0.03928 else ((v + 0.055) / 1.055) ** 2.4
    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2])


def contrast_ratio(a, b) -> float:
    """WCAG contrast ratio (1 to 21) between two (r, g, b) colours."""
    la, lb = _lum(a), _lum(b)
    return (max(la, lb) + 0.05) / (min(la, lb) + 0.05)


# ---------------------------------------------------------------- pptx helpers

def _hidden(slide) -> bool:
    """True when the slide is hidden from the slideshow (the appendix is)."""
    return slide._element.get("show") == "0"


def _bg_rgb(slide):
    """The slide's solid background colour as (r, g, b), or None when it is not a plain solid colour."""
    try:
        ns = {"a": "http://schemas.openxmlformats.org/drawingml/2006/main",
              "p": "http://schemas.openxmlformats.org/presentationml/2006/main"}
        el = slide._element.find("p:cSld/p:bg/p:bgPr/a:solidFill/a:srgbClr", ns)
        if el is not None:
            h = el.get("val")
            return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))
    except Exception:
        pass
    return None


def _solid_fill(shape):
    """A shape's solid fill colour as (r, g, b), or None (no fill, gradient, theme colour, no fill property)."""
    try:
        f = shape.fill
        if f.type == 1:   # MSO_FILL.SOLID
            return tuple(f.fore_color.rgb)
    except Exception:
        pass
    return None


def _run_rgb(run):
    """A run's explicit text colour as (r, g, b), or None when inherited or a theme colour."""
    try:
        return tuple(run.font.color.rgb)
    except Exception:
        return None


def _para_size(p, default=18.0) -> float:
    """The largest explicit run size in a paragraph, in points, else the default."""
    sizes = [r.font.size.pt for r in p.runs if r.font.size]
    return max(sizes) if sizes else default


def _est_height_in(tf, width_in: float) -> float:
    """Estimated rendered height of a text frame in inches (see ``_est_size``)."""
    return _est_size(tf, width_in)[0]


def glyph_k(name: str, bold: bool, text: str = "") -> float:
    """Mean glyph width as a fraction of the size: the measured, fallback-safe factor for the two look fonts (deck-look), else the
    old estimate (0.5, 0.56 bold, +0.02 serif). One place for the three estimators below. Only under ``spec.LOOK_V3``: with the flag off a
    deck's estimates stay exactly what they were, even when a brand happens to name one of the look's fonts. A display figure
    (``theme.is_figure``: '20,000') is measured on the capitals' widths, as the renderer fits it: digits run wider than the average."""
    if spec.LOOK_V3 and name in (LOOK_HEAD, LOOK_BODY):
        return fit_wf(name, bool(bold), caps=is_figure(text))
    return (0.56 if bold else 0.5) + (0.02 if name.lower().startswith(SERIF) else 0)


def _caps(p) -> bool:
    """A paragraph set in capitals by the font (``cap="all"`` on a run)."""
    return any(r.font._rPr is not None and r.font._rPr.get("cap") == "all" for r in p.runs)


def _exact(name: str) -> bool:
    """deck-looks: text in the look's fonts is wrapped letter by letter, as the renderer fits it (``theme.wrap_em``)."""
    return spec.LOOK_V3 and name in (LOOK_HEAD, LOOK_BODY)


def _est_size(tf, width_in: float):
    """Estimated rendered (height, widest line) of a text frame in inches, by character count.

    Glyph width is taken as 0.5 of the font size (0.56 bold, +0.02 serif), words wrap greedily,
    a line is 1.2 times the size (times the paragraph's line spacing) and paragraph spacing is added.
    """
    avail_pt = max((width_in - (tf.margin_left + tf.margin_right) / EMU_IN) * 72, 10.0)
    total_pt = (tf.margin_top + tf.margin_bottom) / EMU_IN * 72
    widest = 0.0
    for p in tf.paragraphs:
        text = "".join(r.text for r in p.runs)
        sz = _para_size(p)
        bold = any(r.font.bold for r in p.runs)
        name = next((r.font.name for r in p.runs if r.font.name), "") or ""
        k = glyph_k(name, bold, text)
        per_line = max(int(avail_pt / (sz * k)), 1)
        lines, cur = 1, 0
        if _exact(name):
            caps = _caps(p)
            lines = len(wrap_em(text, avail_pt / sz, name, bold, caps)) if text else 1
            widest = max(widest, min(max(text_em(text, f, bold, caps) for f in fit_fonts(name)) * sz, avail_pt))
            text = ""   # counted
        else:
            widest = max(widest, min(char_units(text, k) * sz * k, avail_pt))
        for w in text.split():
            n = char_units(w, k)   # a wide (CJK) character counts about 1 em; Latin: len(w)
            if cur and cur + 1 + n > per_line:
                lines, cur = lines + 1, n
            else:
                cur = cur + 1 + n if cur else n
            while cur > per_line:   # a word longer than the line breaks across lines
                lines, cur = lines + 1, cur - per_line
        ls = p.line_spacing if isinstance(p.line_spacing, float) else 1.0
        total_pt += lines * sz * 1.2 * ls
        total_pt += (p.space_after.pt if p.space_after else 0) + (p.space_before.pt if p.space_before else 0)
    return total_pt / 72, (widest + (tf.margin_left + tf.margin_right) / EMU_IN * 72) / 72


def _role(shape) -> str:
    """title, foot, caption or body: which font-size floor a text frame answers to."""
    name = shape.name or ""
    if name == "Title" or "title" in name.lower():
        return "title"
    if name in CHROME:
        return "foot"
    if name in CAPTION_NAMES:
        return "caption"
    return "body"


def _add(out: list, check: str, level: str, message: str) -> None:
    """Append one finding."""
    out.append({"check": check, "level": level, "message": message})


def _clip(text: str, n: int = 40) -> str:
    """A single-line excerpt of text for a message."""
    t = " ".join(text.split())
    return t if len(t) <= n else t[:n - 1] + "…"


# ---------------------------------------------------------------- per-slide geometry

#: The one fixed label that may carry the word DRAFT: the watermark render_pptx adds.
DRAFT_MARK = re.compile(r"DRAFT · (?:needs a person|\d+ slides need a person)|DRAFT|Draft")   # the last two: the pitch-ready footer tag


def _is_draft_mark(shape, txt: str) -> bool:
    """True only for the fixed DRAFT watermark: the shape named Watermark holding exactly its label."""
    return (shape.name or "") == "Watermark" and bool(DRAFT_MARK.fullmatch(txt.strip()))


def _scan_codes(txt: str, out: list) -> None:
    """pitch-ready: an internal reference code (prompt:43, brief:insight, ic_feeling, T1) on a presented slide's shown text is an error."""
    if not spec.PITCH_READY:
        return
    from .pitch_ready import has_code   # noqa: PLC0415
    c = has_code(txt)
    if c:
        _add(out, "code_leak", "error", f"an internal code on the slide: '{c}' in \"{_clip(txt, 40)}\"")


def _scan_filler(txt: str, out: list, validated_leak: bool) -> None:
    """Add a placeholder error for each kind of filler found in txt."""
    for label, rx in FILLER:
        if rx.search(txt) and not (label == "[Agency]" and validated_leak):
            _add(out, "placeholder", "error", f"left-over '{label}' on a presented slide: \"{_clip(txt, 40)}\"")


def _walk(shapes):
    """Yield every shape, descending into groups."""
    for sh in shapes:
        yield sh
        if getattr(sh, "shape_type", None) == 6 and hasattr(sh, "shapes"):   # MSO_SHAPE_TYPE.GROUP
            yield from _walk(sh.shapes)


def _scan_hidden_text(slide, out: list, validated_leak: bool) -> None:
    """Filler in grouped shapes (text and tables) and in the speaker notes of a presented slide."""
    for sh in _walk(slide.shapes):
        if sh.shape_type == 6:
            continue
        if sh.element.getparent() is slide.shapes._spTree:
            continue   # top-level shapes are scanned by _check_slide
        if getattr(sh, "has_table", False) and sh.has_table:
            for row in sh.table.rows:
                for c in row.cells:
                    _scan_filler(c.text_frame.text, out, validated_leak)
        elif sh.has_text_frame and not _is_draft_mark(sh, sh.text_frame.text):
            _scan_filler(sh.text_frame.text, out, validated_leak)
    if slide.has_notes_slide:
        _scan_filler(_notes_to_scan(slide.notes_slide.notes_text_frame.text), out, validated_leak)


def _notes_to_scan(text: str) -> str:
    """The notes without the cover's held lines: an unresolved placeholder line the plan moved off the slide sits in the notes on purpose, labelled
    ``Moved from the slide:`` (spec.unresolved_line), and is a to-do, not a left-over."""
    from . import spec
    lines, moved = [], False
    for ln in str(text).split("\n"):
        if ln.strip() == "Moved from the slide:":
            moved = True
        elif moved and ln.startswith("- ") and spec.unresolved_line(ln[2:]):
            continue
        elif not ln.startswith("- "):
            moved = False
        lines.append(ln)
    return "\n".join(lines)


def _is_picture(sh) -> bool:
    return getattr(sh, "shape_type", None) == 13 and (sh.name or "") != "Logo"


def _picture_findings(sh, out: list) -> None:
    """picture_stretch and picture_lowres for one picture shape, from the pptx geometry and its crop."""
    try:
        px_w, px_h = sh.image.size
    except Exception:
        return
    cw, ch = px_w * (1 - sh.crop_left - sh.crop_right), px_h * (1 - sh.crop_top - sh.crop_bottom)
    wi, hi = sh.width / EMU_IN, sh.height / EMU_IN
    if cw <= 0 or ch <= 0 or wi <= 0 or hi <= 0:
        return
    drawn, shown = wi / hi, cw / ch
    if abs(drawn / shown - 1) > spec.PICTURE_STRETCH_TOL:
        _add(out, "picture_stretch", "error", f"'{sh.name}' is drawn at {drawn:.3f}:1 but its crop is {shown:.3f}:1 (more than {spec.PICTURE_STRETCH_TOL:.0%} off): it is stretched")
    ppi = cw / wi
    if ppi < spec.PICTURE_MIN_PPI:
        _add(out, "picture_lowres", "warn", f"'{sh.name}' shows {cw:.0f} by {ch:.0f} pixels in {wi:.1f} by {hi:.1f} in: {ppi:.0f} ppi (under {spec.PICTURE_MIN_PPI})")


def _over_pictures(slide) -> list:
    """Text frames that sit on a picture: ``[(name, x, y, w, h in inches, text rgb, size pt, bold)]`` (the first run with an explicit colour)."""
    pics = [(sh.left, sh.top, sh.width, sh.height) for sh in _walk(slide.shapes) if _is_picture(sh) and sh.left is not None]
    out = []
    if not pics:
        return out
    for sh in _walk(slide.shapes):
        if not (sh.has_text_frame and sh.text_frame.text.strip()) or sh.left is None:
            continue
        for px, py, pw, ph in pics:
            ox = min(sh.left + sh.width, px + pw) - max(sh.left, px)
            oy = min(sh.top + sh.height, py + ph) - max(sh.top, py)
            if ox > 0.1 * EMU_IN and oy > 0.1 * EMU_IN:
                for p in sh.text_frame.paragraphs:
                    for r in p.runs:
                        fg = _run_rgb(r)
                        if fg and r.text.strip():
                            sz = r.font.size.pt if r.font.size else 18.0
                            out.append((sh.name, sh.left / EMU_IN, sh.top / EMU_IN, sh.width / EMU_IN, sh.height / EMU_IN, fg, sz, bool(r.font.bold)))
                            break
                    else:
                        continue
                    break
                break
    return out


def _check_text_on_image(frames: list, W_in: float, H_in: float, w: int, h: int, px: bytes) -> list:
    """text_on_image_contrast on one rendered page (``w`` by ``h`` pixels of a slide ``W_in`` by ``H_in`` inches): per text frame over a
    picture, the text colour against the mean colour of the pixels in its frame that are not text-coloured. Finds light text over a
    light picture that the geometry pass cannot see."""
    out, seen = [], set()
    for name, x, y, fw, fh, fg, sz, bold in frames:
        x0, x1 = max(0, int(x / W_in * w)), min(w, int((x + fw) / W_in * w) + 1)
        y0, y1 = max(0, int(y / H_in * h)), min(h, int((y + fh) / H_in * h) + 1)
        r = g = b = n = ra = ga = ba = na = 0
        for yy in range(y0, y1):
            for xx in range(x0, x1):
                i = (yy * w + xx) * 3
                pr, pg, pb = px[i], px[i + 1], px[i + 2]
                ra, ga, ba, na = ra + pr, ga + pg, ba + pb, na + 1
                if abs(pr - fg[0]) + abs(pg - fg[1]) + abs(pb - fg[2]) <= 6:
                    continue   # the glyphs themselves (a pixel of exactly the text colour)
                r, g, b, n = r + pr, g + pg, b + pb, n + 1
        if na < 4:
            continue
        under = (r // n, g // n, b // n) if n >= 4 else (ra // na, ga // na, ba // na)   # all of it text-coloured: the picture is the text's colour
        large = sz >= 18 or (sz >= 14 and bold)
        need = 3.0 if large else 4.5
        cr = contrast_ratio(fg, under)
        if cr < need and (name, round(cr, 1)) not in seen:
            seen.add((name, round(cr, 1)))
            _add(out, "text_on_image_contrast", "error" if cr < 2.0 else "warn",
                 f"'{name}' text is {cr:.1f}:1 (needs {need:g}:1) against the picture under it in the render")
    return out


#: deck-look p_text_on_image: the resolution of the text-free render (finer than the hole grid: the 10th percentile needs pixels).
TEXT_FREE_DPI = 40


def text_free_copy(pptx: Path, out: Path) -> int:
    """Write ``out``: the deck with the words of every text frame that sits on a picture removed (shapes, fills, scrims and pills kept), so
    a render shows exactly what the words are read against. Returns how many frames were emptied."""
    from pptx import Presentation
    prs = Presentation(str(pptx))
    n = 0
    for sl in prs.slides:
        names = {f[0] for f in _over_pictures(sl)}
        if not names:
            continue
        pics = [(sh.left, sh.top, sh.width, sh.height) for sh in _walk(sl.shapes) if _is_picture(sh) and sh.left is not None]
        for sh in _walk(sl.shapes):
            if not (sh.has_text_frame and sh.text_frame.text.strip()) or sh.left is None:
                continue
            if any(min(sh.left + sh.width, px + pw) - max(sh.left, px) > 0.1 * EMU_IN and min(sh.top + sh.height, py + ph) - max(sh.top, py) > 0.1 * EMU_IN
                   for px, py, pw, ph in pics):
                for para in sh.text_frame.paragraphs:
                    for r in para.runs:
                        r.text = ""
                n += 1
    prs.save(str(out))
    return n


def text_on_image_p10(frames: list, W_in: float, H_in: float, w: int, h: int, px: bytes) -> list:
    """deck-look p_text_on_image: per text frame over a picture, the 10th-percentile per-pixel contrast of its text colour against the pixels
    of its box on a TEXT-FREE render (``text_free_copy``): ``[{name, text, size, p10, need, pass}]``. AA: 4.5, or 3.0 for large text
    (18 pt, or 14 pt bold)."""
    from .images import p10_contrast
    out = []
    for name, x, y, fw, fh, fg, sz, bold in frames:
        x0, x1 = max(0, int(x / W_in * w)), min(w, int((x + fw) / W_in * w) + 1)
        y0, y1 = max(0, int(y / H_in * h)), min(h, int((y + fh) / H_in * h) + 1)
        pix = [(px[i], px[i + 1], px[i + 2]) for yy in range(y0, y1) for i in range((yy * w + x0) * 3, (yy * w + x1) * 3, 3)]
        if len(pix) < 4:
            continue
        need = 3.0 if (sz >= 18 or (sz >= 14 and bold)) else 4.5
        c = p10_contrast(pix, tuple(fg))
        out.append({"name": name, "text": "%02X%02X%02X" % tuple(fg), "size": sz, "p10": round(c, 2), "need": need, "pass": c >= need})
    return out


def _p10_findings(recs: list) -> list:
    out, seen = [], set()
    for r in recs:
        if not r["pass"] and r["name"] not in seen:
            seen.add(r["name"])
            # Under LOOK_V3 (the only caller) anything under AA on the text-free render is an ERROR: the scrim floor does not make a
            # picture readable by itself, so this render-time measure is the only guarantee there is.
            _add(out, "text_on_image_contrast", "error" if (spec.LOOK_V3 or r["p10"] < 2.0) else "warn",
                 f"'{r['name']}' text ({r['text']}) is {r['p10']:.1f}:1 at the 10th percentile (needs {r['need']:g}:1) against the picture under it, measured without the words")
    return out


def _check_slide(slide, W: int, H: int, validated_leak: bool) -> list:
    """Geometry, font, placeholder and contrast findings for one slide."""
    out: list = []
    bg = _bg_rgb(slide)
    presented = not _hidden(slide)
    fills = []   # (x, y, w, h, rgb) of earlier filled shapes: what later text sits on
    pics = []    # (x, y, w, h) of pictures drawn so far: text over one is measured on the render (text_on_image_contrast), not here
    ext = []     # estimated text extents for the overlap check
    tol = 9144   # 0.01 in
    for sh in slide.shapes:
        if sh.left is None or sh.top is None or sh.width is None or sh.height is None:
            continue
        x, y, w, h = sh.left, sh.top, sh.width, sh.height
        if x < -tol or y < -tol or x + w > W + tol or y + h > H + tol:
            _add(out, "off_slide", "error", f"'{sh.name}' reaches outside the slide")
        if _is_picture(sh):
            pics.append((x, y, w, h))
            _picture_findings(sh, out)
        own = _solid_fill(sh)
        has_text = sh.has_text_frame and sh.text_frame.text.strip()
        if own and not has_text:
            fills.append((x, y, w, h, own))
        if getattr(sh, "has_table", False) and sh.has_table:
            _check_table(sh, slide, out, H, bg)
            if presented:
                for row in sh.table.rows:
                    for c in row.cells:
                        _scan_filler(c.text_frame.text, out, validated_leak)
                        _scan_codes(c.text_frame.text, out)
            continue
        if not has_text:
            continue
        tf = sh.text_frame
        txt = tf.text.strip()
        role = _role(sh)
        wi, hi = w / EMU_IN, h / EMU_IN
        # margins
        if sh.name not in CHROME:
            for side, d in (("left", x / EMU_IN), ("right", (W - x - w) / EMU_IN),
                            ("top", y / EMU_IN), ("bottom", (H - y - h) / EMU_IN)):
                if 0 <= d < MARGIN_IN - 0.005:
                    _add(out, "margin", "warn", f"'{sh.name}' is {d:.2f} in from the {side} edge (under {MARGIN_IN} in): \"{_clip(txt, 24)}\"")
        # font floors
        floor = FLOORS[role]
        for p in tf.paragraphs:
            for r in p.runs:
                if r.font.size and r.text.strip() and r.font.size.pt < floor - 1e-6:
                    lvl = "error" if r.font.size.pt < floor - 2 else "warn"
                    _add(out, "min_font", lvl, f"{r.font.size.pt:g} pt {role} text (floor {floor:g}): \"{_clip(r.text, 30)}\"")
        # overflow
        est, used_w = _est_size(tf, wi)
        top_in = y / EMU_IN
        if top_in + est > H / EMU_IN + 0.02:
            _add(out, "text_overflow", "error", f"'{sh.name}' text runs off the slide bottom (about {est:.1f} in tall from {top_in:.1f} in): \"{_clip(txt, 24)}\"")
        elif est > hi * 1.6 and est - hi > 0.4:
            _add(out, "text_overflow", "error", f"'{sh.name}' text is about {est:.1f} in tall in a {hi:.1f} in frame: \"{_clip(txt, 24)}\"")
        elif est > hi * 1.3 and est - hi > 0.2:
            _add(out, "text_overflow", "warn", f"'{sh.name}' text is about {est:.1f} in tall in a {hi:.1f} in frame: \"{_clip(txt, 24)}\"")
        # package 49: text set inside a frame, panel, mock-up or picture (a filled shape or picture drawn under it, holding its top) never
        # runs out of that box: estimated past the box's foot by more than the estimate's own one-line margin
        box = _holder(x, y, w, fills, pics, H)
        if box is not None:
            line_in = max((_para_size(p) for p in tf.paragraphs), default=18.0) * 1.25 / 72
            t0 = top_in + ((hi - est) / 2 if tf.vertical_anchor == 3 else (hi - est) if tf.vertical_anchor == 4 else 0)
            past = (t0 + est) - (box[1] + box[3]) / EMU_IN
            if past > line_in + 0.05 or t0 < box[1] / EMU_IN - line_in - 0.05:
                _add(out, "mock_text_overflow", "warn", f"'{sh.name}' text runs out of the frame it sits in (about {max(past, 0):.1f} in past its foot): \"{_clip(txt, 24)}\"")
        # a display line broken inside a word (finish fixes: the hero '20,000' set as '20,00' over '0')
        if spec.FINISH:
            wb = _word_break(tf, wi)
            if wb:
                _add(out, "word_break", "error", f"'{sh.name}' breaks the word \"{_clip(wb, 20)}\" across lines (wider than its {wi:.1f} in frame)")
        # extents for overlap
        anchor = tf.vertical_anchor
        t = top_in
        if anchor == 3:
            t = top_in + (hi - est) / 2
        elif anchor == 4:
            t = top_in + hi - est
        left = x / EMU_IN
        al = tf.paragraphs[0].alignment
        uw = min(used_w, wi)
        if al == 3:      # PP_ALIGN.RIGHT
            left += wi - uw
        elif al == 2:    # PP_ALIGN.CENTER
            left += (wi - uw) / 2
        # spills: clearly taller than its own box (one extra estimated line is the estimate's margin, not a spill), or a broken word
        spills = (est > hi * SPILL_RATIO and est - hi > SPILL_IN) or bool(spec.FINISH and _word_break(tf, wi))
        ext.append((sh.name, left, t, uw, est, txt, spills))
        # filler on a presented slide
        if presented and not _is_draft_mark(sh, txt):
            _scan_filler(txt, out, validated_leak)
            _scan_codes(txt, out)
        # contrast
        under = own
        if under is None:
            cx, cy = x + w // 2, y + h // 2
            for fx, fy, fw, fh, fc in fills:
                if fx <= cx <= fx + fw and fy <= cy <= fy + fh:
                    under = fc
        if under is None:
            cx, cy = x + w // 2, y + h // 2
            if any(px <= cx <= px + pw and py <= cy <= py + ph for px, py, pw, ph in pics):
                continue   # over a picture: the render decides (text_on_image_contrast); the slide background would pass vacuously
            under = bg
        if under is not None:
            _check_contrast(tf, under, out)
    if presented:
        _scan_hidden_text(slide, out, validated_leak)
    for i in range(len(ext)):
        for j in range(i + 1, len(ext)):
            a, b = ext[i], ext[j]
            ox = min(a[1] + a[3], b[1] + b[3]) - max(a[1], b[1])
            oy = min(a[2] + a[4], b[2] + b[4]) - max(a[2], b[2])
            if ox > 0.1 and oy > 0.1:
                if spec.FINISH and (a[6] or b[6]):   # one frame's text runs out of its own box into the other's: a broken slide, not a near miss
                    _add(out, "text_collision", "error", f"text of '{a[0]}' runs out of its frame into '{b[0]}': \"{_clip(a[5], 20)}\" / \"{_clip(b[5], 20)}\"")
                else:
                    _add(out, "text_overlap", "warn", f"text of '{a[0]}' and '{b[0]}' overlaps: \"{_clip(a[5], 20)}\" / \"{_clip(b[5], 20)}\"")
    return out


def _holder(x, y, w, fills, pics, H):
    """Package 49: the smallest filled shape or picture drawn before a text box that holds the box's top edge across its width (a copy
    frame, a panel, a mock-up's screen), as ``(x, y, w, h)`` in EMU; None when the text sits on the slide itself. A shape as tall as the
    slide (a background or a bleed) holds nothing: the slide's own overflow check reads that text."""
    tol = 9144 * 5   # 0.05 in
    best = None
    for b in [f[:4] for f in fills] + list(pics):
        bx, by, bw, bh = b
        if bh >= H * 0.9 or not (bx - tol <= x and x + w <= bx + bw + tol and by - tol <= y < by + bh):
            continue
        if best is None or bw * bh < best[2] * best[3]:
            best = b
    return best


#: A frame's text spills out of its box (text_collision) when its estimated height is over SPILL_RATIO times the box and SPILL_IN inches
#: more: the character-count estimate runs about one line long on a three-line lead (19 Nov 2026 renders), which is not a spill.
SPILL_RATIO, SPILL_IN = 1.5, 0.35
#: The smallest size the word-break check reads (display text: heroes, figures, titles).
WORD_BREAK_PT = 20.0


def _word_break(tf, width_in: float) -> str:
    """The first word of a text frame wider than the frame's line at its size (estimated as ``_est_size`` does): such a word breaks
    across lines and its tail lands on whatever sits below. Empty when every word fits."""
    avail_pt = max((width_in - (tf.margin_left + tf.margin_right) / EMU_IN) * 72, 10.0)
    for p in tf.paragraphs:
        text = "".join(r.text for r in p.runs)
        sz = _para_size(p)
        if sz < WORD_BREAK_PT:   # display text only: a body word near the line's width is the estimate's margin, not a break
            continue
        bold = any(r.font.bold for r in p.runs)
        name = next((r.font.name for r in p.runs if r.font.name), "") or ""
        for w in re.split(r"[\s/\u2010-\u2014-]+", text):   # a line may break after a hyphen or a slash: those are not broken words
            if not w:
                continue
            if _exact(name):
                if max(text_em(w, f, bold, _caps(p)) for f in fit_fonts(name)) * sz > avail_pt * 1.02:
                    return w
            elif char_units(w, glyph_k(name, bold, w)) * sz * glyph_k(name, bold, w) > avail_pt * 1.02:
                return w
    return ""


def _fill_alpha(shape) -> float:
    """A solid fill's opacity, 0 to 1 (``a:alpha`` in its colour; 1 when there is none)."""
    try:
        A = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
        sp_pr = shape._element.find("{http://schemas.openxmlformats.org/presentationml/2006/main}spPr")
        for el in ([] if sp_pr is None else sp_pr.findall(f"{A}solidFill/*/{A}alpha")):
            return int(el.get("val", "100000")) / 100000
    except Exception:
        pass
    return 1.0


def _over(fg: tuple, alpha: float, ground: tuple) -> tuple:
    """``fg`` laid at ``alpha`` over ``ground`` (straight alpha compositing in sRGB, as a renderer draws it)."""
    return tuple(round(alpha * f + (1 - alpha) * g) for f, g in zip(fg, ground))


def text_contrasts(slide) -> list:
    """Every text run on a slide with the colour it sits on and its WCAG ratio: ``[{shape, text, fg, bg, ratio, need, size, bold}]``. The
    ground is composed in drawing order under the frame's centre: the slide background, then each filled shape and picture drawn before
    it, then the frame's own fill. A part-transparent fill (a 40-60% scrim) is COMPOSITED over what is under it, never taken as solid; when
    what is under it is a picture the ground is unknown here and the run is left out (text_on_image_contrast measures it on the render).
    ``need`` is AA: 4.5, or 3.0 for large text (18 pt, or 14 pt bold). The deck-look contrast test holds every run of a LOOK_V3 render to it."""
    bg = _bg_rgb(slide)
    layers, out = [], []   # (x, y, w, h, rgb or None for a picture, alpha), in drawing order
    for sh in slide.shapes:
        if sh.left is None or sh.width is None:
            continue
        x, y, w, h = sh.left, sh.top, sh.width, sh.height
        own = _solid_fill(sh)
        has_text = sh.has_text_frame and sh.text_frame.text.strip()
        if _is_picture(sh):
            layers.append((x, y, w, h, None, 1.0))
            continue
        if own and not has_text:
            layers.append((x, y, w, h, own, _fill_alpha(sh)))
        if not has_text:
            continue
        cx, cy = x + w // 2, y + h // 2
        under, known = (tuple(bg) if bg is not None else None), bg is not None
        for lx, ly, lw, lh, lc, la in layers + ([(x, y, w, h, own, _fill_alpha(sh))] if own else []):
            if not (lx <= cx <= lx + lw and ly <= cy <= ly + lh):
                continue
            if lc is None:                      # a picture: what is under the words is pixels, not a colour
                under, known = None, False
            elif la >= 0.999:
                under, known = tuple(lc), True
            elif known:
                under = _over(tuple(lc), la, under)
            # a part-transparent fill over a picture: still unknown
        if not known or under is None:
            continue
        for p in sh.text_frame.paragraphs:
            for r in p.runs:
                fg = _run_rgb(r)
                if fg is None or not r.text.strip():
                    continue
                sz = r.font.size.pt if r.font.size else 18.0
                large = sz >= 18 or (sz >= 14 and bool(r.font.bold))
                out.append({"shape": sh.name, "text": r.text, "fg": "%02X%02X%02X" % fg, "bg": "%02X%02X%02X" % tuple(under),
                            "ratio": round(contrast_ratio(fg, under), 2), "need": 3.0 if large else 4.5, "size": sz, "bold": bool(r.font.bold)})
    return out


def _check_contrast(tf, under, out: list) -> None:
    """Contrast findings for the runs of one text frame on a known colour."""
    seen = set()
    for p in tf.paragraphs:
        for r in p.runs:
            fg = _run_rgb(r)
            if fg is None or not r.text.strip():
                continue
            sz = r.font.size.pt if r.font.size else 18.0
            large = sz >= 18 or (sz >= 14 and bool(r.font.bold))
            need = 3.0 if large else 4.5
            cr = contrast_ratio(fg, under)
            key = (fg, round(cr, 2))
            if cr < need and key not in seen:
                seen.add(key)
                _add(out, "contrast", "error" if cr < 2.0 else "warn",
                     f"contrast {cr:.1f}:1 (needs {need:g}:1) for \"{_clip(r.text, 30)}\" #{'%02X%02X%02X' % fg} on #{'%02X%02X%02X' % tuple(under)}")


def _check_table(sh, slide, out: list, H: int, bg) -> None:
    """Font floor, contrast and bottom-edge findings for a table."""
    tbl = sh.table
    rows_h = 0.0
    for row in tbl.rows:
        need = row.height / EMU_IN
        for ci, c in enumerate(row.cells):
            cw = tbl.columns[ci].width / EMU_IN
            need = max(need, _est_height_in(c.text_frame, cw))
            for p in c.text_frame.paragraphs:
                for r in p.runs:
                    if r.font.size and r.text.strip() and r.font.size.pt < FLOORS["body"] - 1e-6:
                        lvl = "error" if r.font.size.pt < FLOORS["body"] - 2 else "warn"
                        _add(out, "min_font", lvl, f"{r.font.size.pt:g} pt table text (floor {FLOORS['body']:g}): \"{_clip(r.text, 30)}\"")
            under = None
            try:
                if c.fill.type == 1:
                    under = tuple(c.fill.fore_color.rgb)
            except Exception:
                pass
            under = under or bg
            if under is not None:
                _check_contrast(c.text_frame, under, out)
        rows_h += need
    if sh.top / EMU_IN + rows_h > H / EMU_IN + 0.02:
        _add(out, "text_overflow", "error", f"table runs off the slide bottom (about {sh.top / EMU_IN + rows_h:.1f} in)")


# ---------------------------------------------------------------- pure measures (no finding; the visual checklist reads them)

def title_box(slide):
    """The slide's shape named ``Title`` as ``{left_in, top_in, size_pt}`` (the largest run size), or None."""
    for sh in slide.shapes:
        if (sh.name or "") == "Title" and sh.left is not None and sh.top is not None and sh.has_text_frame:
            sizes = [r.font.size.pt for p in sh.text_frame.paragraphs for r in p.runs if r.font.size and r.text.strip()]
            return {"left_in": sh.left / EMU_IN, "top_in": sh.top / EMU_IN, "size_pt": max(sizes) if sizes else None}
    return None


def _line_count(tf, width_in: float) -> int:
    """Estimated lines a text frame wraps to at ``width_in`` (the estimate ``_est_size`` uses)."""
    avail_pt = max((width_in - (tf.margin_left + tf.margin_right) / EMU_IN) * 72, 10.0)
    total = 0
    for p in tf.paragraphs:
        text = "".join(r.text for r in p.runs)
        if not text.strip():
            continue
        sz = _para_size(p)
        bold = any(r.font.bold for r in p.runs)
        name = next((r.font.name for r in p.runs if r.font.name), "") or ""
        if _exact(name):
            total += len(wrap_em(text, avail_pt / sz, name, bold, _caps(p)))
            continue
        k = glyph_k(name, bold)
        per_line = max(int(avail_pt / (sz * k)), 1)
        lines, cur = 1, 0
        for w in text.split():
            n = char_units(w, k)
            if cur and cur + 1 + n > per_line:
                lines, cur = lines + 1, n
            else:
                cur = cur + 1 + n if cur else n
            while cur > per_line:
                lines, cur = lines + 1, cur - per_line
        total += lines
    return total


def chars_per_line(tf, width_in: float) -> float:
    """Characters that fit on one line of a frame: its text width over the mean glyph width at the run's font size
    (0.5 of the size, 0.56 bold, +0.02 serif: the estimate ``_est_size`` uses). The widest case over its paragraphs."""
    avail_pt = max((width_in - (tf.margin_left + tf.margin_right) / EMU_IN) * 72, 10.0)
    best = 0.0
    for p in tf.paragraphs:
        if not "".join(r.text for r in p.runs).strip():
            continue
        sz = _para_size(p)
        bold = any(r.font.bold for r in p.runs)
        name = next((r.font.name for r in p.runs if r.font.name), "") or ""
        best = max(best, avail_pt / (sz * glyph_k(name, bold)))
    return best


def body_columns(slide) -> list:
    """Body text frames as ``[{name, role, width_in, text_in, size_pt, chars, lines}]``: the frame's width, the width of
    its text (margins off), the font size, the characters that fit a line (``chars_per_line``) and the lines its text wraps
    to (titles, captions and footer furniture are left out). A column that runs to more than one line is a text column."""
    out = []
    for sh in slide.shapes:
        if sh.width is None or not sh.has_text_frame or not sh.text_frame.text.strip() or _role(sh) != "body":
            continue
        w = sh.width / EMU_IN
        tf = sh.text_frame
        out.append({"name": sh.name, "role": _role(sh), "width_in": w, "text_in": w - (tf.margin_left + tf.margin_right) / EMU_IN,
                    "size_pt": max(_para_size(p) for p in tf.paragraphs if p.runs) if any(p.runs for p in tf.paragraphs) else None,
                    "chars": chars_per_line(tf, w), "lines": _line_count(tf, w)})
    return out


def slide_colors(slide) -> set:
    """Every explicit sRGB colour on a slide (fills, text, lines, background) as upper-case hex, with no ``#``."""
    ns = "{http://schemas.openxmlformats.org/drawingml/2006/main}srgbClr"
    return {el.get("val").upper() for el in slide._element.iter(ns) if el.get("val")}


def has_picture(slide) -> bool:
    """True when the slide holds a picture shape (the brand logo is one, named Logo)."""
    return any(getattr(sh, "shape_type", None) == 13 or (sh.name or "") == "Logo" for sh in _walk(slide.shapes))


def font_families(prs) -> dict:
    """The explicit font names set on each slide's text (shapes, groups and tables): ``{slide number: [names]}``.
    A run with no name inherits the theme font and is not counted."""
    out = {}
    for n, sl in enumerate(prs.slides, 1):
        names = set()
        for sh in _walk(sl.shapes):
            frames = []
            if getattr(sh, "has_table", False) and sh.has_table:
                frames = [c.text_frame for row in sh.table.rows for c in row.cells]
            elif sh.has_text_frame:
                frames = [sh.text_frame]
            for tf in frames:
                names |= {r.font.name for p in tf.paragraphs for r in p.runs if r.font.name and r.text.strip()}
        out[n] = sorted(names)
    return out


# ---------------------------------------------------------------- pixels

def read_ppm(path: Path):
    """Parse a binary P6 PPM: (width, height, bytes of r, g, b triples). Raises ValueError otherwise."""
    data = Path(path).read_bytes()
    pos, toks, n = 0, [], len(data)
    while len(toks) < 4:
        while pos < n and data[pos:pos + 1].isspace():
            pos += 1
        if pos >= n:
            raise ValueError("truncated PPM header")
        if data[pos:pos + 1] == b"#":
            while pos < n and data[pos:pos + 1] != b"\n":
                pos += 1
            continue
        end = pos
        while end < n and not data[end:end + 1].isspace():
            end += 1
        if end >= n:
            raise ValueError("truncated PPM header")
        toks.append(data[pos:end])
        pos = end
    if toks[0] != b"P6" or not all(t.isdigit() for t in toks[1:]) or int(toks[3]) != 255:
        raise ValueError("not an 8-bit P6 PPM")
    pos += 1   # the single whitespace byte after maxval
    w, h = int(toks[1]), int(toks[2])
    px = data[pos:pos + w * h * 3]
    if len(px) != w * h * 3:
        raise ValueError("truncated PPM")
    return w, h, px


def ink_shares(w: int, h: int, px: bytes, tol: int = 48) -> dict:
    """Share of non-background area, total and per third of the slide.

    The background is the commonest colour on the image border. A pixel is ink when its channels
    differ from it by more than ``tol`` in total. Returns ``{ink, h3: [l, m, r], v3: [t, m, b]}``
    where the thirds are shares of the slide's area.
    """
    border = Counter()
    for x in range(w):
        for y in (0, h - 1):
            i = (y * w + x) * 3
            border[px[i:i + 3]] += 1
    for y in range(h):
        for x in (0, w - 1):
            i = (y * w + x) * 3
            border[px[i:i + 3]] += 1
    br, bg_, bb = border.most_common(1)[0][0]
    hc, vc = [0, 0, 0], [0, 0, 0]
    for y in range(h):
        row = y * w * 3
        vy = min(3 * y // h, 2)
        for x in range(w):
            i = row + x * 3
            if abs(px[i] - br) + abs(px[i + 1] - bg_) + abs(px[i + 2] - bb) > tol:
                hc[min(3 * x // w, 2)] += 1
                vc[vy] += 1
    area = w * h
    return {"ink": round(sum(hc) / area, 4), "h3": [round(c / area * 3, 3) for c in hc], "v3": [round(c / area * 3, 3) for c in vc],
            "_counts": (hc, vc)}


#: q_no_hole (deck-look): the cell grid of the page render, and the band of the slide it looks in (x 3-97%, y 3-90%: the margins and the
#: footer are not holes).
HOLE_GRID = (96, 54)
HOLE_X, HOLE_Y = (0.03, 0.97), (0.03, 0.90)


_P_NS = "http://schemas.openxmlformats.org/presentationml/2006/main"


def largest_empty_rect(w: int, h: int, px: bytes, tol: int = 36) -> float:
    """The largest empty axis-aligned rectangle of a rendered slide as a share of the slide (q_no_hole, design.checklist): the page is cut
    into 96 x 54 cells; a cell is empty when every pixel in it is within ``tol`` (sum of the channel differences) of the background (the
    commonest colour on the image border), so a cell holding any text, rule or picture is not; the largest rectangle of empty cells inside
    3-97% x and 3-90% y is returned over the whole slide's 96 x 54 cells. Pure Python, deterministic."""
    border = Counter()
    for x in range(w):
        for y in (0, h - 1):
            i = (y * w + x) * 3
            border[px[i:i + 3]] += 1
    for y in range(h):
        for x in (0, w - 1):
            i = (y * w + x) * 3
            border[px[i:i + 3]] += 1
    br, bg_, bb = border.most_common(1)[0][0]
    gx, gy = HOLE_GRID
    c0, c1 = round(HOLE_X[0] * gx), round(HOLE_X[1] * gx)
    r0, r1 = round(HOLE_Y[0] * gy), round(HOLE_Y[1] * gy)
    full = [[True] * gx for _ in range(gy)]
    for y in range(h):
        r = min(y * gy // h, gy - 1)
        row = full[r]
        base = y * w * 3
        for x in range(w):
            i = base + x * 3
            if abs(px[i] - br) + abs(px[i + 1] - bg_) + abs(px[i + 2] - bb) > tol:
                row[min(x * gx // w, gx - 1)] = False
    return _largest_empty_cells(full)


def _largest_empty_cells(full: list) -> float:
    """The largest rectangle of empty (True) cells of a HOLE_GRID grid inside 3-97% x and 3-90% y, as a share of all the cells."""
    gx, gy = HOLE_GRID
    c0, c1 = round(HOLE_X[0] * gx), round(HOLE_X[1] * gx)
    r0, r1 = round(HOLE_Y[0] * gy), round(HOLE_Y[1] * gy)
    best, heights = 0, [0] * (c1 - c0)
    for r in range(r0, r1):
        for k, c in enumerate(range(c0, c1)):
            heights[k] = heights[k] + 1 if full[r][c] else 0
        stack = []   # the largest rectangle under the histogram of empty-run heights
        for k in range(len(heights) + 1):
            hk = heights[k] if k < len(heights) else 0
            start = k
            while stack and stack[-1][1] >= hk:
                start, hs = stack.pop()
                best = max(best, hs * (k - start))
            stack.append((start, hk))
    return round(best / (gx * gy), 4)


def hole_of_boxes(boxes, W_in: float, H_in: float) -> float:
    """``largest_empty_rect`` estimated from geometry, before any render: every ``(x, y, w, h)`` box (inches) a layout draws is ink. The
    swap menu (layouts.plan's alternatives, deck-look) reads it: text boxes are wider than their lines, so it errs toward a smaller hole."""
    gx, gy = HOLE_GRID
    full = [[True] * gx for _ in range(gy)]
    for x, y, w, h in boxes:
        ca, cb = max(0, int(x / W_in * gx)), min(gx - 1, int((x + max(w, 0.0)) / W_in * gx))
        ra, rb = max(0, int(y / H_in * gy)), min(gy - 1, int((y + max(h, 0.0)) / H_in * gy))
        for r in range(ra, rb + 1):
            for c in range(ca, cb + 1):
                full[r][c] = False
    return _largest_empty_cells(full)


def hole_findings(share: float) -> list:
    """q_no_hole (advisory in this slice): above ``spec.HOLE_GATE`` (20%) a warning naming the gate value; between ``spec.HOLE_ADVISORY``
    (12%) and the gate, an advisory note. Gamma's Lumen deck: median 6.6%, max 17%."""
    out: list = []
    if share > spec.HOLE_GATE:
        _add(out, "q_no_hole", "warn", f"the largest empty rectangle is {share * 100:.1f}% of the slide (gate {spec.HOLE_GATE * 100:.0f}%, advisory for now)")
    elif share > spec.HOLE_ADVISORY:
        _add(out, "q_no_hole", "warn", f"the largest empty rectangle is {share * 100:.1f}% of the slide (advisory above {spec.HOLE_ADVISORY * 100:.0f}%)")
    return out


def _check_pixels(m: dict) -> list:
    """Findings from one slide's ink shares."""
    out: list = []
    ink = m["ink"]
    hc, vc = m["_counts"]
    if ink < EMPTY_ERROR:
        _add(out, "mostly_empty", "error", f"slide is blank: {ink * 100:.2f}% of it is not background")
    elif ink < EMPTY_WARN:
        _add(out, "mostly_empty", "warn", f"slide is almost empty: {ink * 100:.1f}% of it is not background")
    total = sum(hc)
    if total and ink >= EMPTY_ERROR and max(hc) / total >= CORNER_SHARE and max(vc) / total >= CORNER_SHARE:
        hn, vn = ("left", "middle", "right")[hc.index(max(hc))], ("top", "middle", "bottom")[vc.index(max(vc))]
        _add(out, "one_corner", "warn", f"content sits in one corner ({vn} {hn}): {max(hc) / total * 100:.0f}% of it in the {hn} third, {max(vc) / total * 100:.0f}% in the {vn} third")
    return out


def render_ppm(pdf: Path, workdir: Path, dpi: int = PIXEL_DPI) -> list:
    """Render a PDF to PPM files with pdftoppm at a low resolution; returns the page paths in order."""
    exe = shutil.which("pdftoppm") or "/opt/homebrew/bin/pdftoppm"
    subprocess.run([exe, "-r", str(dpi), str(pdf), str(workdir / "p")], check=True, capture_output=True, timeout=120)
    return sorted(workdir.glob("p-*.ppm"))


# ---------------------------------------------------------------- driver

#: The working words a file that is sent never carries (a blind judge marked our decks down for each, 2026-12-05): the trace's unmapped
#: cell, the placeholder card's tags, supply and confirm wording, the draft tag, the engine's source line and the needs-a-person list.
CLIENT_BANNED = ("NOT MAPPED", "TO SUPPLY", "PROPOSED", "to supply", "To confirm", "TBC", "Draft", "engine run", "needs a person")
_BANNED = re.compile(r"(?<![\w])(?:" + "|".join(re.escape(w) for w in CLIENT_BANNED) + r")(?![\w])")


def banned_findings(slide) -> list:
    """client files: each banned working word on any slide of the file (shown or hidden: the pptx is sent whole), in text frames, groups and
    tables, the draft watermark included. One ``placeholder`` ERROR per word a slide holds."""
    out, seen = [], set()
    for sh in _walk(slide.shapes):
        if getattr(sh, "shape_type", None) == 6:
            continue
        texts = [c.text_frame.text for row in sh.table.rows for c in row.cells] if getattr(sh, "has_table", False) and sh.has_table else \
            ([sh.text_frame.text] if sh.has_text_frame else [])
        for t in texts:
            for m in _BANNED.finditer(t):
                if m.group(0) not in seen:
                    seen.add(m.group(0))
                    _add(out, "placeholder", "error", f"'{m.group(0)}' in a file that is sent: \"{_clip(t, 40)}\"")
    return out


def check_pptx(pptx: Path, pdf: Path | None = None, validation: list | None = None, client: bool = False) -> dict:
    """QA one deck. Returns ``{"slides": {n: [findings]}, "pixels": {n: shares}, "summary": {...}}``.

    Never raises: an unreadable pptx is one error under ``"deck"``. ``validation`` is the validator's
    findings list, used to skip an [Agency] placeholder it already flags. ``client``: the file is sent (a client audience or a clean
    export), so every banned working word (CLIENT_BANNED) on any slide is an error.
    """
    slides: dict = {}
    pixels: dict = {}
    notes: list = []
    out_p10: list = []
    try:
        from pptx import Presentation
        prs = Presentation(str(pptx))
        W, H = prs.slide_width, prs.slide_height
        leaks = {f.get("slide_no") for f in (validation or []) if f.get("check") == "internal_leak"}
        presented = []
        covers = {n for n, sl in enumerate(prs.slides, 1) if sl._element.find(f"{{{_P_NS}}}cSld").get("name") == "napkin:cover"}
        over = {}   # slide number -> text frames over a picture, measured on the render
        for n, sl in enumerate(prs.slides, 1):
            try:
                found = _check_slide(sl, W, H, n in leaks) + (banned_findings(sl) if client else [])
            except Exception as e:   # one odd slide never stops the rest
                found = [{"check": "qa_internal", "level": "warn", "message": f"slide could not be checked: {type(e).__name__}: {e}"}]
            if found:
                slides[str(n)] = found
            if not _hidden(sl):
                presented.append(n)
                try:
                    fr = _over_pictures(sl)
                except Exception:
                    fr = []
                if fr:
                    over[n] = fr
        p10: dict = {}   # slide number -> the p10 records of its text over pictures (deck-look, a text-free render)
        if pdf and Path(pdf).exists() and spec.LOOK_V3 and any(f[0] != "Caption" for fr in over.values() for f in fr):
            try:
                p10 = _text_free_p10(Path(pptx), over, presented, W / EMU_IN, H / EMU_IN)
            except Exception as e:   # the text-free render is a second LibreOffice run: if it fails, the mean measure stands, and it is said
                notes.append(f"text-free render skipped: {type(e).__name__}: {e}")
                p10 = {}
            out_p10 = [{"slide": n, **r} for n, rs in sorted(p10.items()) for r in rs]
        else:
            out_p10 = []
        if pdf and Path(pdf).exists():
            tmp = Path(tempfile.mkdtemp(prefix="qa_ppm_"))
            try:
                pages = render_ppm(Path(pdf), tmp)
                if len(pages) != len(presented):
                    notes.append(f"pixels skipped: {len(pages)} rendered pages for {len(presented)} presented slides")
                else:
                    for n, pg in zip(presented, pages):
                        m = ink_shares(*read_ppm(pg))
                        found = _check_pixels(m)
                        if spec.LOOK_V3:   # deck-look q_no_hole: measured on every presented slide (advisory)
                            m["hole"] = largest_empty_rect(*read_ppm(pg))
                            if n not in covers:   # deck-looks: a content slide's measure (design.checklist); a cover's ground is open by design
                                found += hole_findings(m["hole"])
                        if n in over and n not in p10:
                            found += _check_text_on_image(over[n], W / EMU_IN, H / EMU_IN, *read_ppm(pg))
                        elif n in p10:
                            found += _p10_findings(p10[n])
                        m.pop("_counts")
                        pixels[str(n)] = m
                        if found:
                            slides.setdefault(str(n), []).extend(found)
            except Exception as e:
                notes.append(f"pixels skipped: {type(e).__name__}: {e}")
            finally:
                shutil.rmtree(tmp, ignore_errors=True)
        else:
            notes.append("pixels skipped: no PDF")
    except Exception as e:
        slides = {"deck": [{"check": "unreadable", "level": "error", "message": f"the pptx could not be checked: {type(e).__name__}: {e}"}]}
    out = {"slides": slides, "pixels": pixels, "summary": summarise(slides, notes)}
    if out_p10:
        out["text_on_image"] = out_p10
    holes = sorted(v["hole"] for v in pixels.values() if "hole" in v)
    if holes:   # deck-look: the deck's hole profile beside Gamma's (median 6.6%, max 17%)
        out["summary"]["holes"] = {"median": holes[len(holes) // 2] if len(holes) % 2 else round((holes[len(holes) // 2 - 1] + holes[len(holes) // 2]) / 2, 4),
                                   "max": holes[-1], "over_gate": sum(1 for x in holes if x > spec.HOLE_GATE)}
    return out


def _text_free_p10(pptx: Path, over: dict, presented: list, W_in: float, H_in: float) -> dict:
    """Render the text-free copy of ``pptx`` (LibreOffice, a private profile) and measure every frame of ``over`` on it: ``{slide: [records]}``."""
    from .run_deck import to_pdf
    tmp = Path(tempfile.mkdtemp(prefix="qa_free_"))
    try:
        free = tmp / "free.pptx"
        text_free_copy(pptx, free)
        to_pdf(free, tmp)
        pages = render_ppm(tmp / "free.pdf", tmp, dpi=TEXT_FREE_DPI)
        if len(pages) != len(presented):
            raise ValueError(f"{len(pages)} text-free pages for {len(presented)} presented slides")
        out = {}
        for n, pg in zip(presented, pages):
            if n in over:
                out[n] = text_on_image_p10(over[n], W_in, H_in, *read_ppm(pg))
        return out
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def summarise(slides: dict, notes: list | None = None) -> dict:
    """Counts of errors, warnings and findings by check, plus a one-line text."""
    allf = [f for fs in slides.values() for f in fs]
    errors = sum(1 for f in allf if f["level"] == "error")
    by = Counter(f["check"] for f in allf)
    s = {"errors": errors, "warnings": len(allf) - errors, "total": len(allf), "slides_flagged": len(slides),
         "by_check": dict(sorted(by.items()))}
    if notes:
        s["notes"] = notes
    s["line"] = (f"QA: {errors} errors, {len(allf) - errors} warnings on {len(slides)} slides"
                 + (" (" + ", ".join(f"{k} {v}" for k, v in sorted(by.items(), key=lambda kv: -kv[1])) + ")" if by else ""))
    return s


def run(pptx: Path, pdf: Path | None, out_dir: Path, validation: list | None = None, client: bool = False) -> dict:
    """Run the QA, write ``out_dir/qa.json`` and return its content. Never raises. ``client``: see check_pptx."""
    try:
        res = check_pptx(pptx, pdf, validation, client=client)
    except Exception as e:   # belt and braces: check_pptx already catches
        res = {"slides": {"deck": [{"check": "unreadable", "level": "error", "message": str(e)}]}, "pixels": {}, "summary": summarise({"deck": [{"check": "unreadable", "level": "error"}]})}
    try:
        Path(out_dir).mkdir(parents=True, exist_ok=True)
        (Path(out_dir) / "qa.json").write_text(json.dumps(res, indent=1, ensure_ascii=False))
    except OSError as e:
        res["summary"].setdefault("notes", []).append(f"qa.json not written: {e}")
    return res


def main(argv=None) -> int:
    """CLI: QA one pptx, print the summary and the findings, write qa.json when --out is given. Always exits 0."""
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("pptx", type=Path)
    ap.add_argument("--pdf", type=Path, help="the deck's PDF, for the pixel checks")
    ap.add_argument("--out", type=Path, help="directory to write qa.json into")
    ap.add_argument("--validation", type=Path, help="validation.json from the same run")
    a = ap.parse_args(argv)
    val = json.loads(a.validation.read_text()) if a.validation and a.validation.exists() else None
    res = run(a.pptx, a.pdf, a.out, val) if a.out else check_pptx(a.pptx, a.pdf, val)
    print(res["summary"]["line"])
    for n, fs in res["slides"].items():
        for f in fs:
            print(f"  slide {n} {f['level']:5} {f['check']}: {f['message']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
