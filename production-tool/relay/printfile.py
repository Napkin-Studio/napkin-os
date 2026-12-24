"""Print-ready files for Export at full size (features/print-ready-48-sheet.clan).

A format with a print spec in contracts/format-packs.json (its `print` block and `bleed_mm`) is delivered as a print
package beside the size's own picture: the trim picture at delivery_px, with its edges mirrored outwards by the bleed,
as

  a PNG master   RGB with an embedded sRGB profile and the spec's dpi in pHYs, and
  a print PDF    converted to CMYK for the spec's printing condition (FOGRA39: the bundled CC0 profile
                 icc/FOGRA39L_coated.icc, relative colorimetric with black point compensation), one page whose
                 MediaBox and BleedBox are the bled artwork and whose TrimBox is the trim, with the profile as its
                 PDF/X output intent. Written to the PDF/X-1a:2001 rules (PDF 1.3, DeviceCMYK only, no fonts, no
                 transparency, Info keys and trailer ID), not checked by a preflight tool.

The bleed is on the artwork as supplied: a 48-sheet's artwork is at 1/10 scale (609.6 x 304.8 mm at 300 dpi, 7200 x
3600 px), and Global's 3 mm bleed on it gives 7271 x 3671 px. The mirror is the usual automatic bleed: the media owner
trims it off or wraps it, and the picture inside the trim is untouched.

The size's own picture (the job's outputs[0], what tiles, finals and the Deck read) stays the trim PNG; it gets the sRGB
profile, and the dpi when there is a print spec.
"""

from __future__ import annotations

import hashlib
import io
import math
import zlib
from datetime import datetime, timezone
from functools import lru_cache
from pathlib import Path
from typing import Optional

ICC_DIR = Path(__file__).resolve().parent / "icc"
# The printing conditions we can convert to: the bundled profile, and how the PDF names the condition (its OutputIntent).
COLOURS = {
    "cmyk-fogra39": {
        "file": "FOGRA39L_coated.icc",
        "identifier": "FOGRA39",
        "condition": "Offset commercial and specialty printing according to ISO 12647-2:2004 / Amd 1, paper type 1 or 2 "
                     "(gloss or matte coated offset), 115 g/m2, screen ruling 60/cm",
        "info": "Coated FOGRA39 (ISO 12647-2:2004)",
        "registry": "http://www.color.org",
        "name": "FOGRA39L Coated (colord, CC0-1.0)",
    },
}
JPEG_QUALITY = 95   # the PDF's picture: DCT at 4:4:4, the usual for print PDFs (a raw CMYK 48-sheet is about 107 MB)
PNG_LEVEL = 3       # the same zlib level the delivery PNG has always used


def bleed_px(bleed_mm: float, dpi: int) -> tuple[int, int]:
    """The bleed in pixels on each side of one axis (before, after): the whole artwork rounded to the pixel, so a
    3 mm bleed at 300 dpi adds 71 px (70.87), 35 before and 36 after."""
    total = int(math.floor(2 * float(bleed_mm) * dpi / 25.4 + 0.5))
    return total // 2, total - total // 2


def with_bleed(img, left: int, top: int, right: int, bottom: int):
    """The picture with its edges mirrored outwards: the sides first, then the top and bottom over the whole width
    (so the corners are mirrored both ways). Each band must be no wider than the picture."""
    from PIL import Image
    w, h = img.size
    if min(left, top, right, bottom) < 0 or max(left, right) > w or max(top, bottom) > h:
        raise ValueError("the bleed is wider than the picture")
    out = Image.new(img.mode, (w + left + right, h + top + bottom))
    out.paste(img, (left, top))
    if left:
        out.paste(img.crop((0, 0, left, h)).transpose(Image.Transpose.FLIP_LEFT_RIGHT), (0, top))
    if right:
        out.paste(img.crop((w - right, 0, w, h)).transpose(Image.Transpose.FLIP_LEFT_RIGHT), (left + w, top))
    ww = out.width
    if top:
        out.paste(out.crop((0, top, ww, 2 * top)).transpose(Image.Transpose.FLIP_TOP_BOTTOM), (0, 0))
    if bottom:
        out.paste(out.crop((0, top + h - bottom, ww, top + h)).transpose(Image.Transpose.FLIP_TOP_BOTTOM), (0, top + h))
    return out


@lru_cache(maxsize=1)
def srgb_icc() -> bytes:
    """LittleCMS's built-in sRGB profile, embedded in every delivery PNG so its colour is defined."""
    from PIL import ImageCms
    return ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()


def profile_bytes(colour: str) -> bytes:
    return (ICC_DIR / COLOURS[colour]["file"]).read_bytes()


@lru_cache(maxsize=4)
def _transform(colour: str):
    from PIL import ImageCms
    src = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB"))
    dst = ImageCms.ImageCmsProfile(io.BytesIO(profile_bytes(colour)))
    return ImageCms.buildTransform(src, dst, "RGB", "CMYK",
                                   renderingIntent=ImageCms.Intent.RELATIVE_COLORIMETRIC,
                                   flags=ImageCms.Flags.BLACKPOINTCOMPENSATION)


def to_cmyk(rgb, colour: str):
    """The RGB picture (read as sRGB) in the printing condition's CMYK."""
    from PIL import ImageCms
    return ImageCms.applyTransform(rgb, _transform(colour))


def png(img, dpi: Optional[int] = None) -> bytes:
    """A delivery PNG: the sRGB profile embedded, and the dpi when the format has a print spec."""
    buf = io.BytesIO()
    extra = {"dpi": (dpi, dpi)} if dpi else {}
    img.save(buf, format="PNG", optimize=False, compress_level=PNG_LEVEL, icc_profile=srgb_icc(), **extra)
    return buf.getvalue()


def _num(v: float) -> str:
    s = f"{v:.4f}".rstrip("0").rstrip(".")
    return s or "0"


def _text(s: str) -> bytes:
    """A PDF literal string (ASCII only here)."""
    clean = s.encode("ascii", "replace").replace(b"\\", b"\\\\").replace(b"(", b"\\(").replace(b")", b"\\)")
    return b"(" + clean + b")"


def _date(at: datetime) -> bytes:
    return _text(at.astimezone(timezone.utc).strftime("D:%Y%m%d%H%M%SZ"))


def pdf(cmyk, trim: tuple[int, int, int, int], dpi: int, colour: str, title: str, at: Optional[datetime] = None) -> bytes:
    """One page: the CMYK picture filling the page (MediaBox = BleedBox), TrimBox inset by the bleed
    (trim = left, top, right, bottom in pixels), the printing condition as its PDF/X output intent with the profile."""
    if cmyk.mode != "CMYK":
        raise ValueError("the print PDF takes a CMYK picture")
    c = COLOURS[colour]
    at = at or datetime.now(timezone.utc)
    jpg = io.BytesIO()
    # Pillow writes CMYK JPEGs inverted (the Adobe convention, rawmode CMYK;I), so the image's Decode array inverts back,
    # as Pillow's own PDF writer does.
    cmyk.save(jpg, format="JPEG", quality=JPEG_QUALITY, subsampling=0)
    jpeg = jpg.getvalue()
    w, h = cmyk.size
    k = 72.0 / dpi
    pw, ph = w * k, h * k
    left, top, right, bottom = trim
    box = f"[{_num(left * k)} {_num(bottom * k)} {_num(pw - right * k)} {_num(ph - top * k)}]".encode()
    media = f"[0 0 {_num(pw)} {_num(ph)}]".encode()
    icc = profile_bytes(colour)
    icc_z = zlib.compress(icc, 9)
    content = f"q {_num(pw)} 0 0 {_num(ph)} 0 0 cm /Im0 Do Q".encode()
    date = _date(at)
    objs: list[bytes] = [
        b"<< /Type /Catalog /Pages 2 0 R /OutputIntents [5 0 R] >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox " + media + b" /BleedBox " + media + b" /TrimBox " + box +
        b" /Resources << /XObject << /Im0 4 0 R >> /ProcSet [/PDF /ImageC] >> /Contents 6 0 R >>",
        (f"<< /Type /XObject /Subtype /Image /Width {w} /Height {h} /ColorSpace /DeviceCMYK /BitsPerComponent 8 "
         f"/Decode [1 0 1 0 1 0 1 0] /Filter /DCTDecode /Length {len(jpeg)} >>\nstream\n").encode() + jpeg + b"\nendstream",
        b"<< /Type /OutputIntent /S /GTS_PDFX /OutputConditionIdentifier " + _text(c["identifier"]) +
        b" /OutputCondition " + _text(c["condition"]) + b" /Info " + _text(c["info"]) +
        b" /RegistryName " + _text(c["registry"]) + b" /DestOutputProfile 7 0 R >>",
        f"<< /Length {len(content)} >>\nstream\n".encode() + content + b"\nendstream",
        f"<< /N 4 /Alternate /DeviceCMYK /Filter /FlateDecode /Length {len(icc_z)} >>\nstream\n".encode() + icc_z + b"\nendstream",
        b"<< /Title " + _text(title) + b" /Creator (Napkin Production Tool) /Producer (Napkin relay printfile.py)"
        b" /CreationDate " + date + b" /ModDate " + date + b" /Trapped /False"
        b" /GTS_PDFXVersion (PDF/X-1:2001) /GTS_PDFXConformance (PDF/X-1a:2001) >>",
    ]
    out = io.BytesIO()
    out.write(b"%PDF-1.3\n%\xe2\xe3\xcf\xd3\n")
    offsets = []
    for i, body in enumerate(objs, start=1):
        offsets.append(out.tell())
        out.write(f"{i} 0 obj\n".encode() + body + b"\nendobj\n")
    xref = out.tell()
    out.write(f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode())
    for o in offsets:
        out.write(f"{o:010d} 00000 n \n".encode())
    ident = hashlib.md5(jpeg + box + title.encode("utf-8")).hexdigest().encode()
    out.write(b"trailer\n<< /Size " + str(len(objs) + 1).encode() + b" /Root 1 0 R /Info 8 0 R /ID [<" + ident + b"> <" +
              ident + b">] >>\nstartxref\n" + str(xref).encode() + b"\n%%EOF\n")
    return out.getvalue()


def package(trim_img, spec: dict, title: str, at: Optional[datetime] = None) -> dict:
    """The print package for a typed trim picture: {master (PNG bytes), pdf (bytes), info}. spec is the job's
    input.print: {spec, scale, dpi, bleedMm, colour}. info is what the manifest says about the files (relay-api Job.print
    without the two outputs)."""
    dpi = int(spec["dpi"])
    colour = spec["colour"]
    if colour not in COLOURS:
        raise ValueError(f"no profile for {colour}")
    w, h = trim_img.size
    left, right = bleed_px(spec.get("bleedMm") or 0, dpi)
    top, bottom = left, right
    bled = with_bleed(trim_img.convert("RGB"), left, top, right, bottom)
    master = png(bled, dpi)
    cmyk = to_cmyk(bled, colour)
    size = bled.size
    del bled
    doc = pdf(cmyk, (left, top, right, bottom), dpi, colour, title, at)
    del cmyk
    info = {
        "spec": spec.get("spec") or "",
        "scale": int(spec.get("scale") or 1),
        "dpi": dpi,
        "bleedMm": float(spec.get("bleedMm") or 0),
        "colour": colour,
        "profile": COLOURS[colour]["name"],
        "trimPx": {"width": w, "height": h},
        "bleedPx": {"left": left, "top": top, "right": right, "bottom": bottom},
        "filePx": {"width": size[0], "height": size[1]},
    }
    return {"master": master, "pdf": doc, "info": info}
