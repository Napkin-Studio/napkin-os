"""The print package (features/print-ready-48-sheet.clan): bleed, PNG master, CMYK PDF with its boxes and output
intent, and the bundled FOGRA39 profile. Nothing here calls a provider."""

import hashlib
import io
import json
import re
import zlib
from datetime import datetime, timezone

from PIL import Image, ImageCms, ImageDraw

import printfile

SPEC = {"spec": "Global UK/IE 48-sheet", "scale": 10, "dpi": 300, "bleedMm": 3, "colour": "cmyk-fogra39"}
AT = datetime(2026, 12, 20, 12, 0, tzinfo=timezone.utc)


def picture(w=720, h=360):
    """Four bands of colour, the left edge red and the right edge yellow."""
    img = Image.new("RGB", (w, h), (240, 240, 230))
    d = ImageDraw.Draw(img)
    for i, c in enumerate([(220, 30, 40), (30, 160, 60), (30, 60, 200), (250, 220, 0)]):
        d.rectangle((i * w // 4, 0, (i + 1) * w // 4, h), fill=c)
    return img


def test_the_bleed_is_the_artwork_rounded_to_the_pixel():
    assert printfile.bleed_px(3, 300) == (35, 36)      # 70.87 px: 7200 + 71 = 7271 (609.6 + 6 mm at 300 dpi)
    assert printfile.bleed_px(5, 300) == (59, 59)      # Global Northern Ireland's 5 mm: 118.1 px in all
    assert printfile.bleed_px(1, 300) == (12, 12)      # Bauer's 1 mm: 23.6 px
    assert printfile.bleed_px(0, 300) == (0, 0)


def test_the_bleed_mirrors_the_edges_and_keeps_the_picture():
    img = picture(40, 20)
    img.putpixel((0, 0), (1, 2, 3))
    out = printfile.with_bleed(img, 3, 2, 4, 5)
    assert out.size == (47, 27)
    assert out.crop((3, 2, 43, 22)).tobytes() == img.tobytes()
    # The first column mirrored outwards: x = 2 is x = 0 of the picture, x = 0 is its x = 2.
    assert out.getpixel((2, 2)) == (1, 2, 3) and out.getpixel((0, 4)) == img.getpixel((2, 2))
    # The corner is mirrored both ways.
    assert out.getpixel((2, 1)) == (1, 2, 3)
    # x 43..46 mirror the picture's columns 39..36, y 22..26 its rows 19..15.
    img.putpixel((36, 15), (9, 8, 7))
    assert printfile.with_bleed(img, 3, 2, 4, 5).getpixel((46, 26)) == (9, 8, 7)


def test_the_png_carries_the_srgb_profile_and_the_dpi():
    data = printfile.png(picture(), 300)
    im = Image.open(io.BytesIO(data))
    prof = ImageCms.ImageCmsProfile(io.BytesIO(im.info["icc_profile"]))
    assert "sRGB" in ImageCms.getProfileDescription(prof) and round(im.info["dpi"][0]) == 300
    # With no print spec: the profile, no dpi.
    assert "dpi" not in Image.open(io.BytesIO(printfile.png(picture()))).info


def test_the_bundled_profile_is_the_cc0_fogra39_one_recorded_beside_it():
    src = json.loads((printfile.ICC_DIR / "FOGRA39L_coated.source.json").read_text())
    data = printfile.profile_bytes("cmyk-fogra39")
    assert hashlib.sha256(data).hexdigest() == src["sha256"] and src["licence"] == "CC0-1.0"
    prof = ImageCms.ImageCmsProfile(io.BytesIO(data))
    assert ImageCms.getProfileDescription(prof).strip() == src["description_tag"]
    assert prof.profile.xcolor_space.strip() == "CMYK" and prof.profile.device_class == "prtr"


def _objects(pdf: bytes) -> dict[int, bytes]:
    return {int(m.group(1)): m.group(2) for m in re.finditer(rb"(\d+) 0 obj\n(.*?)\nendobj\n", pdf, re.S)}


def test_the_package_is_a_bled_png_master_and_a_fogra39_pdf_with_its_boxes():
    pk = printfile.package(picture(720, 360), {**SPEC, "dpi": 30}, "Test", AT)   # small: 1/10 of the pixels
    info = pk["info"]
    b = printfile.bleed_px(3, 30)
    assert info["trimPx"] == {"width": 720, "height": 360} and info["bleedPx"] == {"left": b[0], "top": b[0], "right": b[1], "bottom": b[1]}
    assert info["filePx"] == {"width": 720 + sum(b), "height": 360 + sum(b)}
    master = Image.open(io.BytesIO(pk["master"]))
    assert master.size == (info["filePx"]["width"], info["filePx"]["height"]) and round(master.info["dpi"][0]) == 30
    pdf = pk["pdf"]
    assert pdf.startswith(b"%PDF-1.3") and pdf.rstrip().endswith(b"%%EOF")
    objs = _objects(pdf)
    page = objs[3]
    w, h = info["filePx"]["width"] * 72 / 30, info["filePx"]["height"] * 72 / 30
    assert f"/MediaBox [0 0 {printfile._num(w)} {printfile._num(h)}]".encode() in page
    assert f"/BleedBox [0 0 {printfile._num(w)} {printfile._num(h)}]".encode() in page
    trim = [b[0] * 2.4, b[1] * 2.4, w - b[1] * 2.4, h - b[0] * 2.4]
    assert ("/TrimBox [" + " ".join(printfile._num(v) for v in trim) + "]").encode() in page
    # The output intent names FOGRA39 and embeds the bundled profile.
    intent = objs[5]
    assert b"/S /GTS_PDFX" in intent and b"/OutputConditionIdentifier (FOGRA39)" in intent and b"/DestOutputProfile 7 0 R" in intent
    icc = objs[7]
    stream = icc.split(b"stream\n", 1)[1].rsplit(b"\nendstream", 1)[0]
    assert b"/N 4" in icc and zlib.decompress(stream) == printfile.profile_bytes("cmyk-fogra39")
    info_obj = objs[8]
    assert b"/GTS_PDFXVersion (PDF/X-1:2001)" in info_obj and b"/Trapped /False" in info_obj and b"(D:20261220120000Z)" in info_obj
    # The picture: CMYK JPEG at the file's size, inverted as Pillow writes it, and the Decode array inverting back.
    image = objs[4]
    assert b"/ColorSpace /DeviceCMYK" in image and b"/Decode [1 0 1 0 1 0 1 0]" in image and b"/Filter /DCTDecode" in image
    jpeg = image.split(b"stream\n", 1)[1].rsplit(b"\nendstream", 1)[0]
    pic = Image.open(io.BytesIO(jpeg))
    assert pic.mode == "CMYK" and pic.size == master.size
    # Red stays red: no cyan, lots of magenta and yellow, in the middle of the first band.
    c, m, y, k = pic.getpixel((b[0] + 40, b[0] + 180))
    assert c < 40 and m > 180 and y > 160
    # The xref points at every object.
    xref = int(pdf.rsplit(b"startxref\n", 1)[1].split(b"\n")[0])
    assert pdf[xref:xref + 4] == b"xref"
    for line, n in zip(pdf[xref:].split(b"\n")[3:11], range(1, 9)):
        assert pdf[int(line[:10]):].startswith(f"{n} 0 obj".encode())


def test_an_unknown_colour_is_refused():
    try:
        printfile.package(picture(), {**SPEC, "colour": "cmyk-gracol"}, "x")
    except ValueError as e:
        assert "gracol" in str(e)
    else:
        raise AssertionError("expected a refusal")
