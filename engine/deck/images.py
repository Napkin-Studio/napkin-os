"""Pictures that already exist, on the slides: records, assets and approvals (deck-frames-in, contract section 4).

This module writes the deck's image slots and ``deck.assets``, stamps a person's decisions on them, and holds the one
crop function every renderer calls. It draws nothing (render_pptx, render_web and render_hyperframes do) and it sends
nothing out: no network, no model, no provider module is imported. Pillow is imported at module level on purpose: a
missing install fails loudly (deck-ci's rule), never as a silent skip.

    python3 -m deck.images approve --review FILE --deck deck.json --territory TID --by human:<id>

is the engine half of the one click: it writes one ``review.images`` entry for each CLEAN picture of that territory.
Models never write ``review.*``; this is run by the person's app or the person.

SLOT_TABLE is slice 4's to copy into its layout files: slide type -> slots (name, aspect). A slot with count n binds
``<name>_1`` to ``<name>_n`` (the territory's four frames are ``frame_1`` to ``frame_4``).
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

from PIL import Image, ImageOps

from . import spec

#: Longest side of the picture every renderer draws, and its JPEG quality. One derived file per asset, reused by all three.
DERIVED_PX, DERIVED_QUALITY = 1920, 85
#: Refuse a picture over this many pixels before it is decoded (a decompression bomb), and any file over this many bytes.
MAX_PIXELS, MAX_BYTES = 40_000_000, 25_000_000
ALT_MAX, SUBJECT_MAX, PROMPT_MAX, REASON_MAX = 140, 400, 2400, 300
#: Slide types a picture is drawn on without asking for one (the creative slides, and with --pictures creative_cover the cover and divider).
#: deck-type-flows step 6 (owner, 10 Dec 2026): the insight too, so a text-heavy story slide gets a picture of the person in their moment.
CREATIVE_TYPES = ("territory", "idea", "execution", "audience", "insight")
COVER_TYPES = ("title", "appendix")
_MIME = {"PNG": ("image/png", "png"), "JPEG": ("image/jpeg", "jpg"), "WEBP": ("image/webp", "webp")}
SHOTS = ("f1", "f2", "f3", "f4")
APPROVER = re.compile(r"^human:\S+$")


class ImageError(ValueError):
    """A picture, a slot or a label the engine refuses. The message says what to change."""


# -------------------------------------------------------------------------------------------------- the slot table

#: Slide type -> (slot name, aspect, count). Boxes are slice 4's: cover and section 16:9, image_text (idea, audience) 4:3, the
#: frame strip four 16:9 boxes, executions by spec.frame_for (phone 9:16, poster 4:5, no frame 16:9; search and audio take none).
SLOT_TABLE = {
    "title": [("picture", "16:9", 1)],
    "appendix": [("picture", "16:9", 1)],
    "territory": [("frame", "16:9", 4)],
    "idea": [("picture", "4:3", 1)],
    "audience": [("picture", "4:3", 1)],
    "insight": [("picture", "4:3", 1)],   # deck-type-flows step 6: the person in the moment the insight names, beside its words
    "proposition": [("picture", "4:3", 1)],   # deck-more-pictures: a Production or Brand Clan picture beside the proposition, as on the audience
    "execution": [("picture", "16:9", 1)],
    # allowed for a supplied picture (--image), asked for by nothing
    "real_question": [("picture", "16:9", 1)], "close": [("picture", "16:9", 1)],
    "solution": [("picture", "4:3", 1)], "product": [("picture", "4:3", 1)],
}
#: The slot an execution's channel frame gives, by spec.frame_for. None: no picture slot (a search ad or an audio spot is not pictured).
EXECUTION_ASPECT = {"phone": "9:16", "poster": "4:5", None: "16:9", "search": None, "audio": None}
SLOT_NAME = re.compile(r"^[a-z][a-z0-9_]{1,23}$")


#: G3 72: why a picture place is empty, in the person's words (never the process: no "territory run").
NO_PICTURE_YET = "no picture yet: none was given for this slide and none has been made for it"

def slot_specs(slide: dict) -> list:
    """The slots this slide takes: ``[(name, aspect)]``, a counted slot expanded (frame_1 ... frame_4). Empty for an evidence slide."""
    t, title = spec.picture_of(slide)   # a merged slide takes the slots of the picture slide it absorbed (deck-look)
    if t not in SLOT_TABLE or t not in spec.PICTURE_SLIDE_TYPES:
        return []
    out = []
    for name, aspect, n in SLOT_TABLE[t]:
        if t == "execution":
            aspect = EXECUTION_ASPECT[spec.frame_for(title)]
            if aspect is None:
                continue
        out += [(f"{name}_{i}" if n > 1 else name, aspect) for i in range(1, n + 1)]
    return out


def ratio(aspect: str) -> float:
    """Width over height of an aspect name like ``16:9``."""
    w, h = aspect.split(":")
    return int(w) / int(h)


def by_aspect(table: dict, aspect):
    """``table[aspect]``, or the entry whose aspect key is nearest by log ratio (ties: the table's order): a lookup keyed by aspect is
    total, so a slot at any spec.IMAGE_ASPECTS entry (3:2 at 4:3 and A4, 1:1) never raises KeyError. An aspect that is no ``w:h`` name
    takes the table's first entry."""
    if aspect in table:
        return table[aspect]
    try:
        r = ratio(aspect)
    except (AttributeError, ValueError, ZeroDivisionError):
        return next(iter(table.values()))
    return table[min(table, key=lambda k: abs(math.log(ratio(k) / r)))]


#: deck-slide-size: the slot whose picture is drawn at the full slide width (the bleed: full_bleed_statement, cover_bleed), by slide type.
#: Its words sit on the picture, so at 4:3 and A4 its slot takes the IMAGE_ASPECTS entry nearest the box it fills.
CANVAS_WIDE_TYPES = ("title", "idea", "real_question")


def slot_aspect(declared: str, slide_type: str | None = None, slot: str = "picture", canvas=None) -> str:
    """deck-slide-size: the aspect a picture slot is made at for the deck's size. At 16:9 (or no canvas) always ``declared``, so every
    request key stays as it was. At 4:3 and A4 a canvas-wide slot (``CANVAS_WIDE_TYPES``' picture: the bleed) takes the spec.IMAGE_ASPECTS
    entry nearest its box by log ratio (the slide width over the bleed height: 10 x 6.85 = 1.46 and 11.69 x 7.63 = 1.53, both 3:2);
    panel and side slots keep theirs (the panel crops to cover). A picture already made is never re-made for this: it is re-cropped."""
    if canvas is None or canvas.identity or slot != "picture" or slide_type not in CANVAS_WIDE_TYPES:
        return declared
    r = canvas.w_in / canvas.y(BLEED_H)
    return min(spec.IMAGE_ASPECTS, key=lambda a: (abs(math.log(ratio(a) / r)), spec.IMAGE_ASPECTS.index(a)))


def crop_box(src_w: int, src_h: int, aspect, focal: dict | None = None) -> tuple:
    """The part of a ``src_w`` by ``src_h`` picture to show in a box of ``aspect`` (a name like ``16:9`` or a width/height number),
    as ``(x0, y0, x1, y1)`` in source pixels: the largest such rectangle, centred on ``focal`` ({x, y} 0 to 1; centre when absent)
    and kept inside the picture. The box's own aspect is held to a pixel, so drawing it into the box never stretches."""
    want = ratio(aspect) if isinstance(aspect, str) else float(aspect)
    if src_w <= 0 or src_h <= 0 or want <= 0:
        raise ImageError("a picture needs a positive size and a positive aspect")
    if src_w / src_h >= want:   # wider than the box: keep the full height, trim the sides
        h = src_h
        w = min(src_w, max(1, round(h * want)))
    else:
        w = src_w
        h = min(src_h, max(1, round(w / want)))
    fx = 0.5 if not focal else min(1.0, max(0.0, float(focal.get("x", 0.5))))
    fy = 0.5 if not focal else min(1.0, max(0.0, float(focal.get("y", 0.5))))
    x0 = min(src_w - w, max(0, round(fx * src_w - w / 2)))
    y0 = min(src_h - h, max(0, round(fy * src_h - h / 2)))
    return (x0, y0, x0 + w, y0 + h)


def src_rect(box: tuple, src_w: int, src_h: int) -> tuple:
    """A crop box as the fractions PowerPoint's ``a:srcRect`` takes (left, top, right, bottom trimmed, each 0 to 1)."""
    x0, y0, x1, y1 = box
    return (x0 / src_w, y0 / src_h, (src_w - x1) / src_w, (src_h - y1) / src_h)


# -------------------------------------------------------------------------------------------------- words

#: Words that end a company name and say nothing about which company: 'Acme Ltd' is named by 'Acme'.
GENERIC_NAME_WORDS = {"ltd", "limited", "inc", "incorporated", "group", "plc", "llc", "co", "company", "corp", "corporation", "gmbh", "ag", "sa", "the"}


def name_forms(name: str) -> list:
    """The forms of a name that may not appear in a label or alt text: the whole name without its generic suffix ('Acme Ltd' gives 'acme'),
    and, for a name of several words, its first distinctive word ('Lumen Water' gives 'lumen'; 'water' alone stays allowed)."""
    words = [w for w in re.findall(r"[\w&'-]+", str(name or "").lower()) if w not in GENERIC_NAME_WORDS]
    if not words or str(name).strip().startswith("["):
        return []
    forms = [" ".join(words)]
    if len(words) > 1 and len(words[0]) >= 3:
        forms.append(words[0])
    return [f for f in forms if len(f) >= 3]


def digits_or_name(text: str, names=()) -> str | None:
    """Why this text may not label or describe a picture: it holds a digit (it could read as a figure) or one of ``names`` (the client's name,
    the agency's, a brand name; see name_forms), case-insensitively. None when the text is clean."""
    if re.search(r"\d", text or ""):
        return "it holds a digit, which could be read as a figure"
    low = (text or "").lower()
    for n in names:
        for f in name_forms(n):
            if re.search(r"(?<!\w)" + re.escape(f) + r"(?!\w)", low):
                return f"it names '{str(n).strip()}'"
    return None


def deck_names(deck: dict) -> list:
    """The names a label or alt text may not carry: the client, the agency and the brand's own name."""
    m = deck.get("meta") or {}
    return [x for x in (m.get("client"), m.get("agency"), (m.get("brand") or {}).get("name")) if x]


def clean_label(label: str, names=()) -> str:
    """The picture label (``--picture-label``): up to 30 characters, no digit, no name."""
    label = (label or "").strip()
    if not label or len(label) > 30:
        raise ImageError("the picture label is 1 to 30 characters")
    why = digits_or_name(label, names)
    if why:
        raise ImageError(f"the picture label {label!r} is refused: {why}")
    return label


def make_alt(subject: str, names=()) -> str:
    """Alt text written by code from the subject, cut at a word to 140 characters. Refused when it holds a digit or a name."""
    subject = re.sub(r"\s+", " ", (subject or "").strip())
    why = digits_or_name(subject, names)
    if why:
        raise ImageError(f"alt text from {subject[:60]!r} is refused: {why}")
    if len(subject) <= ALT_MAX:
        return subject
    cut = subject[:ALT_MAX].rsplit(" ", 1)[0].rstrip(",;:- ")
    return cut or subject[:ALT_MAX]


# -------------------------------------------------------------------------------------------------- files

def inspect_file(path: Path) -> dict:
    """What a picture file is, checked before anything is written: ``{sha256, mime, ext, width, height, bytes, oriented}``. Width
    and height are the picture as it is SHOWN (after the EXIF turn). SVG is refused (it can carry script and text), as is any
    file that is not a PNG, JPEG or WEBP, an oversized file and a decompression bomb."""
    path = Path(path)
    if not path.is_file():
        raise ImageError(f"{path} is not a file")
    if path.stat().st_size > MAX_BYTES:   # the size is read from the file system first: a huge file is never read into memory
        raise ImageError(f"{path.name} is {path.stat().st_size // 1_000_000} MB: pictures over {MAX_BYTES // 1_000_000} MB are refused")
    raw = path.read_bytes()
    head = raw[:512].lstrip().lower()
    if path.suffix.lower() in (".svg", ".svgz") or head.startswith(b"<svg") or (head.startswith(b"<?xml") and b"<svg" in raw[:4096].lower()):
        raise ImageError(f"{path.name} is an SVG: it can carry script and words, so it is refused. Give a PNG, JPEG or WEBP")
    try:
        with Image.open(path) as im:   # the header only: width and height are known before any pixel is decoded
            fmt = im.format
            if fmt not in _MIME:
                raise ImageError(f"{path.name} is not a PNG, JPEG or WEBP picture (Pillow read it as {fmt})")
            w, h = im.size
            if w * h > MAX_PIXELS:
                raise ImageError(f"{path.name} is {w} by {h} pixels: over {MAX_PIXELS // 1_000_000} million pixels is refused")
            turned = (im.getexif().get(0x0112) or 1) in (5, 6, 7, 8)
            im.load()
    except ImageError:
        raise
    except Image.DecompressionBombError as e:
        raise ImageError(f"{path.name} is refused as a decompression bomb: {e}") from None
    except Exception as e:   # a corrupt or truncated file
        raise ImageError(f"{path.name} cannot be read as a picture: {type(e).__name__}") from None
    if turned:
        w, h = h, w
    mime, ext = _MIME[fmt]
    return {"sha256": hashlib.sha256(raw).hexdigest(), "mime": mime, "ext": ext, "width": w, "height": h, "bytes": len(raw), "oriented": turned}


def derived_jpeg(src: Path, out_dir: Path, sha256: str) -> Path:
    """The one JPEG every renderer draws for an asset: ``<out_dir>/assets/derived/<sha256>-1920.jpg``, long side at most 1920 px,
    quality 85, the EXIF turn applied and any transparency flattened onto white. Made once and reused (cached by the file name)."""
    dst = Path(out_dir) / "assets" / "derived" / f"{sha256}-{DERIVED_PX}.jpg"
    if dst.is_file():
        return dst
    dst.parent.mkdir(parents=True, exist_ok=True)
    with Image.open(src) as im:
        if im.size[0] * im.size[1] > MAX_PIXELS:   # a local check of width times height before any pixel is decoded
            raise ImageError(f"{Path(src).name} is over {MAX_PIXELS // 1_000_000} million pixels")
        im = ImageOps.exif_transpose(im)
        if im.mode in ("RGBA", "LA", "P") or "transparency" in im.info:
            im = im.convert("RGBA")
            flat = Image.new("RGB", im.size, (255, 255, 255))
            flat.paste(im, mask=im.getchannel("A"))
            im = flat
        else:
            im = im.convert("RGB")
        if max(im.size) > DERIVED_PX:
            im.thumbnail((DERIVED_PX, DERIVED_PX), Image.LANCZOS)
        tmp = dst.with_suffix(".tmp")
        im.save(tmp, format="JPEG", quality=DERIVED_QUALITY, optimize=True)   # no exif=, no icc_profile=: nothing of the original's metadata is written
        tmp.replace(dst)
    return dst


# -------------------------------------------------------------------------------------------------- frames.json

def load_frames(stages: Path) -> dict | None:
    """``<stages>/frames.json`` (written by from_territory), or None. Read only when run_deck is given --pictures."""
    p = Path(stages) / "frames.json"
    if not p.is_file():
        return None
    f = json.loads(p.read_text())
    if f.get("stage") != "frames" or not isinstance(f.get("frames"), dict):
        raise ImageError(f"{p} is not a frames stage file")
    return f


def territories_sha(territories) -> str:
    """12 hex of the SHA-256 of stage c's territories as canonical JSON: frames.json records it, so frames made for other territories are refused."""
    blob = json.dumps(territories or [], sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(blob.encode()).hexdigest()[:12]


def frame_for_shot(frames: dict, tid: str, shot: str) -> tuple:
    """``(key, frame)`` of the frame chosen for a territory's shot, or ``(None, None)``."""
    for k, f in (frames.get("frames") or {}).items():
        if f.get("territory") == tid and f.get("shot") == shot:
            return k, f
    return None, None


def _asset_guard(f: dict) -> dict:
    g = f.get("guard") or {}
    out = {"checked": bool(g.get("checked")), "by": str(g.get("by") or "ollama:unrecorded") if g.get("checked") else "not checked", "flagged": bool(g.get("flagged"))}
    if g.get("found"):
        out["found"] = g["found"]
    if g.get("reason"):
        out["reason"] = str(g["reason"])[:REASON_MAX]
    return out


def frame_slot(frames: dict, key: str, f: dict, aspect: str, names=()) -> tuple:
    """The image slot value for one chosen frame, and its asset record (None for a refused frame, which has no file).
    A frame whose subject would give alt text with a digit or a name is held back: an empty slot with the reason."""
    run = (frames.get("run") or {}).get("sha256_12")
    subject = (f.get("subject") or "")[:SUBJECT_MAX]
    base = {"kind": "frame", "aspect": aspect, "basis": "creative", "from": {"kind": "territory_frame", "key": key, **({"run": run} if run else {})}}
    if f.get("status") == "refused" or not f.get("file"):
        return {**base, "status": "empty", "reason": (f.get("reason") or "the shot was refused and has no picture")[:REASON_MAX]}, None
    try:
        alt = make_alt(subject, names) if subject else "An illustrative frame"
    except ImageError as e:
        return {**base, "status": "empty", "reason": f"held back: {e}"[:REASON_MAX]}, None
    image = {**base, "status": "flagged" if f.get("status") == "flagged" else "made", "asset": "img_" + f["sha256"][:12], "alt": alt}
    if subject:
        image["subject"] = subject
    if f.get("prompt") and len(f["prompt"]) <= PROMPT_MAX:
        image["prompt"] = f["prompt"]
    if f.get("status") == "flagged" and f.get("reason"):
        image["reason"] = str(f["reason"])[:REASON_MAX]
    st = frames.get("style") or {}
    style = {k: st[k] for k in ("pack", "version", "hash") if st.get(k) not in (None, "")}
    if style.get("hash") and re.fullmatch(r"[0-9a-f]{8}", str(style["hash"])):
        image["style"] = style
    asset = {"sha256": f["sha256"], "file": f"assets/{f['sha256']}.{(f.get('file') or 'x.png').rsplit('.', 1)[-1]}", "mime": f["mime"],
             "width": f["width"], "height": f["height"], "rights": "generated", "guard": _asset_guard(f)}
    if f.get("model"):
        asset["made"] = {"provider": "runway", "model": f["model"]}
    return {"kind": "image", "image": image}, asset


def chosen_territory(c: dict) -> str | None:
    """The territory the cover and the idea picture follow: the pick in stage c, else the one the recommendation slide names (the first)."""
    ts = (c or {}).get("territories") or []
    ids = [t.get("id") for t in ts]
    return c.get("chosen") if c.get("chosen") in ids else (ids[0] if ids else None)


def bind_frames(deck_slides: dict | None, frames: dict, c: dict, pictures: str = "creative_cover", names=()):
    """Plan the frame slots at assembly time, by territory id (never by a slide's title or place): returns
    ``{"territory": {tid: {slot: value}}, "title": {slot: value}, "idea": {slot: value}, "assets": {asset id: record}}``.
    Territory slides take frame_1..frame_4 (shots f1..f4); the cover the chosen territory's f1 (only with ``creative_cover``);
    the idea slide its f4, the payoff shot. A shot with no usable frame is an empty slot with the reason."""
    out = {"territory": {}, "title": {}, "idea": {}, "assets": {}}

    def one(tid, shot, slot, aspect):
        key, f = frame_for_shot(frames, tid, shot)
        if not f:
            return {"kind": "image", "image": {"kind": "frame", "status": "empty", "aspect": aspect, "basis": "creative",
                                               "reason": f"no picture yet: the routes sent have no picture for this shot ({shot})"}}
        val, asset = frame_slot(frames, key, f, aspect, names)
        if val.get("kind") != "image":   # an empty slot with its reason
            val = {"kind": "image", "image": val}
        if asset:
            out["assets"]["img_" + asset["sha256"][:12]] = asset
        return val

    if pictures == "none":
        return out
    for t in (c or {}).get("territories") or []:
        out["territory"][t["id"]] = {f"frame_{i + 1}": one(t["id"], SHOTS[i], f"frame_{i + 1}", "16:9") for i in range(4)}
    tid = chosen_territory(c or {})
    if tid:
        out["idea"] = {"picture": one(tid, "f4", "picture", "4:3")}
        if pictures == "creative_cover":
            out["title"] = {"picture": one(tid, "f1", "picture", "16:9")}
    return out


def _slug(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", str(s).lower()).strip("-")[:40] or "x"


def anchors(deck: dict, territories=None) -> dict:
    """``{slide id: {type, ref}}``: the slide type plus a stable reference (the territory id, the execution's channel, the divider's number), never
    a slide id or position, so a reorder cannot move a picture to another slide."""
    by_name = {f"Territory: {t.get('name')}": t.get("id") for t in territories or []}
    out, n_div = {}, 0
    for sid in deck["order"]:
        s = deck["slides"][sid]
        t, title = spec.picture_of(s)   # a merged slide keeps the anchor of the picture slide it absorbed (deck-look)
        if t == "territory":
            ref = by_name.get(s.get("title")) or _slug(s.get("title", ""))
        elif t == "execution":
            ref = _slug(title)
        elif t == "appendix":
            n_div += 1
            ref = f"divider-{n_div}"
        elif t == "title":
            ref = "cover"
        else:
            ref = t
        out[sid] = {"type": t, "ref": ref}
    return out


def anchor_key(anchor: dict, slot: str) -> str:
    return f"{anchor['type']}:{anchor['ref']}.{slot}"


# -------------------------------------------------------------------------------------------------- generated.json

def load_generated(stages: Path) -> dict | None:
    """``<stages>/generated.json`` (written by deck.imagegen), or None. Read only when run_deck is given --pictures."""
    p = Path(stages) / "generated.json"
    if not p.is_file():
        return None
    g = json.loads(p.read_text())
    if g.get("stage") != "generated" or not isinstance(g.get("pictures"), dict):
        raise ImageError(f"{p} is not a generated stage file")
    return g


def bind_generated(deck: dict, generated: dict, territories=None, names=(), words: str | None = None) -> dict:
    """Fill the EMPTY picture slots from generated.json, by anchor (the slide type and its stable reference). Frames and uploads placed
    earlier are never replaced. A hero (tier hero) becomes the slot's ``candidate``: the slot keeps its approved draft. Returns ``{bound, candidates}``."""
    anc = anchors(deck, territories)
    got = {"bound": 0, "candidates": 0}
    if generated.get("words") != words:   # ``words``: the deck's words hash, from the one shared function (the caller computes it)   # made for other words (a word was edited since): none of it is bound
        got["stale"] = len(generated.get("pictures") or {})
        return got
    by_anchor = {}
    for sid, a in anc.items():
        by_anchor.setdefault((a["type"], a["ref"]), sid)
    safe = (generated.get("safe_messaging") or {})
    style_hash = (generated.get("style") or {}).get("hash")
    items = sorted(generated["pictures"].values(), key=lambda x: 0 if x.get("tier") == "draft" else 1)
    for pic in items:
        sid = by_anchor.get((pic["anchor"]["type"], pic["anchor"]["ref"]))
        if sid is None:
            continue
        s = deck["slides"][sid]
        slots = _slots(s)
        slot = pic["slot"]
        aid = "img_" + pic["sha256"][:12]
        g = pic.get("guard") or {}
        rec = {"sha256": pic["sha256"], "file": pic["file"], "mime": pic["mime"], "width": pic["width"], "height": pic["height"], "rights": "generated",
               "guard": {"checked": bool(g.get("checked")), "by": str(g.get("by") or "ollama:unrecorded") if g.get("checked") else "not checked", "flagged": bool(g.get("flagged")),
                         **({"found": g["found"]} if g.get("found") else {}), **({"reason": str(g["reason"])[:REASON_MAX]} if g.get("reason") else {})},
               "made": {k: v for k, v in (("provider", "runway"), ("model", pic.get("model")), ("task", pic.get("task")), ("at", pic.get("at")),
                                           ("credits", pic.get("credits"))) if v not in (None, "")}}
        cur = (slots.get(slot) or {}).get("image")
        if pic.get("tier") == "hero":
            if not (isinstance(cur, dict) and cur.get("asset") and cur["asset"] != aid and cur.get("from", {}).get("kind") == "generated"):
                continue
            register_assets(deck, {aid: rec})
            cur["candidate"] = {"asset": aid, "job": pic["job"]}
            got["candidates"] += 1
            continue
        if cur is not None and (cur.get("status") != "empty" or cur.get("removed") or (cur.get("from") or {}).get("kind") in ("upload", "territory_frame", "brand", "production")):
            continue
        subject = str(pic.get("subject") or "")[:SUBJECT_MAX]
        try:
            alt = make_alt(f"{'Illustration' if pic.get('kind') == 'illustration' else 'Photo'}: " + (re.split(r"[,;.]", subject, 1)[0].strip()[:110] or "a picture"), names)
        except ImageError:
            alt = "An illustrative picture"
        image = {"kind": pic.get("kind") if pic.get("kind") in ("photo", "illustration") else "photo", "status": "flagged" if g.get("flagged") else "made",
                 "aspect": pic["aspect"], "basis": "creative", "asset": aid, "from": {"kind": "generated", "key": pic["job"]}, "alt": alt,
                 "attempts": min(2, int(pic.get("attempt") or 1))}
        if subject:
            image["subject"] = subject
        if pic.get("prompt") and len(pic["prompt"]) <= PROMPT_MAX:
            image["prompt"] = pic["prompt"]
        if g.get("flagged") and g.get("reason"):
            image["reason"] = str(g["reason"])[:REASON_MAX]
        sh = pic.get("style_hash") or style_hash
        if sh and re.fullmatch(r"[0-9a-f]{8}", str(sh)):
            image["style"] = {"hash": sh}
        if safe.get("applies"):
            image["guards"] = {"safe_messaging": {"packs": list(safe.get("packs") or []), "reviewed": safe.get("reviewed")}}
        register_assets(deck, {aid: rec})
        slots[slot] = {"kind": "image", "image": image}
        got["bound"] += 1
    return got


# -------------------------------------------------------------------------------------------------- production.json (deck-prod-assets)

PRODUCTION_APP = "ie.napkin.production-tool"
#: What an execution's channel accepts from Production's format channels (format-packs.json): a poster takes OOH or print.
PRODUCTION_ACCEPTS = {"social": ("social",), "ooh": ("ooh", "print"), "print": ("print", "ooh"), "display": ("display",)}
#: Every size, of the slot's channel or of a format the pinned packs do not know (fix 7), must sit within this ratio of the slot's aspect:
#: a 7.8:1 OOH banner never lands in a 4:5 poster slot, nor a 2:7 skyscraper in a 16:9 one. Nothing fits: the slot stays empty, with why.
ASPECT_TOL = 1.25
#: The cover's picture column (render_pptx PIC_COL: 3/8 of the slide wide, the slide's full height) is about 2:3 portrait at 16:9, 0.57 at A4.
COVER_COLUMN_RATIO = 0.62
NEAREST_ASPECT_TOL = ASPECT_TOL
PRODUCTION_ALT = {"master": "The campaign's key visual", "size": "The campaign picture made for this channel", "frame": "A storyboard frame from the film"}
#: deck-more-pictures: the slide types a Production picture also fills when it has one to spare (owner 2026-12-01, decision 3), after the
#: cover, the idea and the executions: an unused picture first, then the least used. Evidence slides never take one; a territory route keeps
#: its own frames (a Production picture is the made idea, not the route) and the close has no picture layout.
FILL_TYPES = ("audience", "proposition", "real_question")
#: The slide types a Brand Clan example picture may fill (decision 6), when the slot is still empty after Production.
BRAND_TYPES = ("title", "idea", "audience", "proposition", "real_question")
#: The rights a Brand Clan example must state to be placed (I-1); a missing or ``unknown`` right is reference only and never placed.
BRAND_PLACEABLE = ("own", "licensed", "client_supplied", "generated")
_FILM_WORDS = ("film", "tv", "television", "cinema", "broadcast", "bvod", "video", "youtube", "storyboard", "storyboards")
_PRINT_WORDS = ("print", "press", "magazine", "newspaper")
_DISPLAY_WORDS = ("display", "banner", "programmatic")


def load_production(stages: Path) -> dict | None:
    """``<stages>/production.json`` (written by deck.from_production), or None. Read only when run_deck is given --production."""
    p = Path(stages) / "production.json"
    if not p.is_file():
        return None
    f = json.loads(p.read_text())
    if f.get("stage") != "production" or not isinstance(f.get("items"), dict) or f.get("contract_version") != "3":
        raise ImageError(f"{p} is not a production stage file (contract 3)")
    return f


def execution_channel(title: str) -> str | None:
    """The Production channel an execution's title names: social (a phone frame), ooh (a poster frame), film, print or display; None for
    a channel Production has no picture for (search, audio) or a title that names none."""
    if re.search(r"(?<!\w)storyboards?(?!\w)", (title or "").lower()):   # 'Storyboard frames: six stills as an Instagram carousel' is the storyboard (film channel), not a phone-frame social size
        return "film"
    fr = spec.frame_for(title or "")
    if fr == "phone":
        return "social"
    if fr == "poster":
        return "ooh"
    if fr in ("search", "audio"):
        return None
    t = (title or "").lower()
    for ch, words in (("film", _FILM_WORDS), ("print", _PRINT_WORDS), ("display", _DISPLAY_WORDS)):
        if any(re.search(rf"(?<!\w){w}(?!\w)", t) for w in words):
            return ch
    return None


#: An execution that groups Production's finals instead of naming a channel (the Deck's idea stage writes "Size crops", "Packshot"): the
#: words that say which finals it shows. Storyboard frames are the film channel (_FILM_WORDS). production-spinoff live test 2026-11-22.
_SIZE_WORDS = ("size", "sizes", "crop", "crops", "resize", "resizes", "cut-down", "cut-downs", "cutdown", "cutdowns", "format", "formats")
_PRODUCT_WORDS = ("packshot", "packshots", "pack shot", "pack shots", "product", "products")
_KEYVISUAL_WORDS = ("key visual", "key visuals", "key art", "keyart", "hero image", "hero visual", "mood frame", "mood frames")


def execution_group(title: str) -> str | None:
    """``sizes``, ``product`` or ``keyvisual`` for an execution title that names the finals it shows rather than a channel, else None."""
    t = (title or "").lower()
    for g, words in (("product", _PRODUCT_WORDS), ("sizes", _SIZE_WORDS), ("keyvisual", _KEYVISUAL_WORDS)):
        if any(re.search(rf"(?<!\w){w}(?!\w)", t) for w in words):
            return g
    return None


#: The channels whose execution shows the key visual when Production made no size for them: a poster, a print ad or a display banner is
#: the key visual in its format. Social takes a phone frame of its own and film a storyboard frame, so they never take it.
KV_STANDS_IN = ("ooh", "print", "display")
CHANNEL_WORDS = {"ooh": "out-of-home", "print": "print", "display": "display"}
KV_STANDS_IN_NOTE = "The key visual stands in here: Production has no {channel} size of it yet. Make the size in Production and build again."

#: The reason of a slot a group of finals cannot fill (shown as the gap; the person supplies the picture or makes one in Production).
GROUP_GAP = {"keyvisual": "To supply from Production: a key visual. No key visual final in the export; make or mark one final, or supply a picture",
             "product": "To supply from Production: a packshot. No final in the export is a product packshot; make or mark one final, or supply a picture",
             "sizes": "To supply from Production: the size crops. No size or resized final in the export; make the sizes in Production, or supply a picture"}


def slide_group(slide: dict) -> str | None:
    """The execution_group of an execution slide that names no channel (a channel's own rules come first), else None."""
    t, title = spec.picture_of(slide)
    return execution_group(title) if t == "execution" and not execution_channel(title) else None


def group_pool(prod: dict, aspect: str, used=(), any_shape: bool = False, placeable_only: bool = False, group: str | None = None) -> list:
    """Every final that may fill a ``sizes`` or ``product`` execution slot, best first: the key visuals and sizes of any Format set or channel
    (ready or flagged, not stale), a final a person marked first, a placeable picture before one waiting for its rights, one no earlier slot
    holds before one it does, then the nearest the slot's aspect. Without ``any_shape`` a shape beyond ASPECT_TOL, or a crop that would cut a
    protect box, is not offered. Newest first among equals."""
    want = ratio(aspect)
    rows = []
    for k, it in (prod.get("items") or {}).items():
        if it.get("role") not in ("master", "size") or it.get("status") not in ("ready", "look") or not it.get("aspect"):
            continue
        if group == "product" and it.get("subject") != "packshot":   # a packshot slide shows a packshot, never the key visual or a crop of it
            continue
        if group == "sizes" and not (it.get("role") == "size" or it.get("subject") == "crop"):   # a crops slide shows sizes and resized crops only
            continue
        if group == "keyvisual" and not (it.get("role") == "master" and it.get("subject") not in ("packshot", "crop")):   # a key visual slide shows a key visual
            continue
        if placeable_only and it.get("rights") == "reference_only":
            continue
        dist = abs(math.log(it["aspect"]["w"] / it["aspect"]["h"] / want))
        if not any_shape and (dist > math.log(ASPECT_TOL) or not keeps_protected(it, aspect)):
            continue
        rows.append(((it.get("rights") == "reference_only", k in used, not it.get("final"), it.get("status") != "ready", round(dist, 4)), k))
    return [k for _, k in sorted(rows, key=lambda r: (r[0], tuple(-ord(c) for c in r[1])))]


def _newest(keys):
    return max(keys) if keys else None   # ULIDs sort by the time they were made


def keeps_protected(it: dict, aspect) -> bool:
    """Whether cropping this item to ``aspect`` around its focal point (crop_box, as the renderer does) keeps the whole of its protect
    boxes (``keep``: their union, as fractions of the picture) in view. The boxes, not only their centre: a wide subject in a tall slot
    is cut even when its centre is kept. An item with no boxes keeps nothing in particular, so any crop is fine."""
    k, w, h = it.get("keep"), it.get("width"), it.get("height")
    if not isinstance(k, dict) or not w or not h:
        return True
    x0, y0, x1, y1 = crop_box(int(w), int(h), aspect, it.get("focal"))
    return k["x0"] * w >= x0 - 1 and k["y0"] * h >= y0 - 1 and k["x1"] * w <= x1 + 1 and k["y1"] * h <= y1 + 1


def master_pool(prod: dict, brief_document_id: str | None = None) -> tuple:
    """``(set ids, why)``: the Format sets the key-visual rule ranks equal, of which choose_master takes the newest (the Production picker
    reports the others as a tie). A key visual a person marked final comes before any other. Linked to the deck's brief first; when none links to it, a placeable key visual before one waiting for its
    rights. ``([], why)`` when no set has a master."""
    items = prod.get("items") or {}
    sets = {fid: r for fid, r in (prod.get("format_sets") or {}).items() if r.get("master") in items}
    if not sets:
        return [], "no Format set in the export has a key visual"
    marked = {fid: r for fid, r in sets.items() if items[r["master"]].get("final")}
    if marked:   # finals first (production-spinoff): the picture a person marked final, before any rule's pick
        sets = marked
    linked = [fid for fid, r in sets.items() if brief_document_id and (r.get("brief") or {}).get("document_id") == brief_document_id]
    if linked:
        return linked, ("a key visual marked final in Production, " if marked else "") + "the newest Format set linked to this deck's brief"
    placeable = [fid for fid in sets if items[sets[fid]["master"]].get("rights") != "reference_only"]
    if placeable:
        why = ("a key visual marked final in Production: " if marked else "") + "no Format set links to this deck's brief: the newest set whose key visual can be placed"
        if _newest(list(sets)) != _newest(placeable):
            why += " (a newer set's key visual waits for its rights)"
        return placeable, why
    return list(sets), "no Format set links to this deck's brief and every key visual waits for its rights: the newest set"


def choose_master(prod: dict, brief_document_id: str | None = None) -> tuple:
    """``(key, set, why)`` of the key visual (Q9): the newest Format set of master_pool. ``(None, None, why)`` when no set has a master."""
    pool, why = master_pool(prod, brief_document_id)
    if not pool:
        return None, None, why
    fid = _newest(pool)
    return prod["format_sets"][fid]["master"], fid, why


def production_master(prod: dict, brief_document_id: str | None = None) -> str | None:
    """The key visual's item key (see choose_master), or None."""
    return choose_master(prod, brief_document_id)[0]


def production_size(prod: dict, channel: str, aspect: str, prefer_set: str | None = None, any_shape: bool = False) -> tuple:
    """``(key, why)``: the newest of size_pool's best sizes, else size_pool's ``(None, why)``."""
    keys, why = size_pool(prod, channel, aspect, prefer_set, any_shape=any_shape)
    return (_newest(keys), None) if keys else (None, why)


def size_fits(prod: dict, channel: str, aspect: str, prefer_set: str | None = None, any_shape: bool = False) -> list:
    """Every size that may fill an execution slot (size_pool's tests: channel, aspect tolerance, protect boxes, not stale), best first: what a
    person may swap among in the Production picker. The rank still puts a placeable, ready size first."""
    return size_pool(prod, channel, aspect, prefer_set, fits=True, any_shape=any_shape)[0]


def size_pool(prod: dict, channel: str, aspect: str, prefer_set: str | None = None, fits: bool = False, any_shape: bool = False) -> tuple:
    """``(keys, why)``: the sizes ranked best and equal for an execution slot (production_size takes the newest; the Production picker reports
    the others as a tie). Sizes whose channel the execution accepts (a size of a format the pinned packs do
    not know only when the channel has none), within ASPECT_TOL of the slot's aspect and whose protect boxes the slot's crop keeps whole;
    one marked final in Production first (production-spinoff), a placeable one before one waiting for its rights, ready before flagged
    ('look'), the key visual's own set first, nearest the slot's aspect. Stale sizes never. ``([], why)`` when sizes of the channel exist and none fits (the slot is left empty with that reason, never
    filled with a wrong shape); ``([], None)`` when Production made nothing for the channel.

    ``any_shape`` (deck-graphics, spec.GRAPHICS): the size is shown WHOLE in a frame whose window takes its own format's aspect, so no
    shape is too far and no crop can cut a protect box: every size of the channel is a candidate, nearest the slot's aspect first; a
    channel whose only sizes are out of date ('stale') is held with that reason, never passed to a generated picture."""
    want = ratio(aspect)
    tol = math.log(ASPECT_TOL) if not any_shape else float("inf")
    acc = PRODUCTION_ACCEPTS.get(channel) or ()
    matched, nearest, off_shape, cut, stale = [], [], set(), 0, 0
    for k, it in (prod.get("items") or {}).items():
        if any_shape and it.get("role") == "size" and it.get("status") == "stale" and it.get("channel") in acc:
            stale += 1
        if it.get("role") != "size" or it.get("status") not in ("ready", "look") or not it.get("aspect"):
            continue
        ours, unknown = it.get("channel") in acc, it.get("channel") is None
        if not (ours or unknown):
            continue
        r = it["aspect"]["w"] / it["aspect"]["h"]
        dist = abs(math.log(r / want))
        if dist > tol:
            if ours:
                off_shape.add(f"{it['aspect']['w']}:{it['aspect']['h']}")
            continue
        if not any_shape and not keeps_protected(it, aspect):
            cut += 1 if ours else 0
            continue
        row = (not it.get("final"), it.get("rights") == "reference_only", it.get("status") != "ready", it.get("set") != prefer_set, round(dist, 4), k)   # a final first, then a placeable picture
        (matched if ours else nearest).append(row)
    if any_shape and stale and not matched:   # the channel's own sizes are all out of date: held, never a size of another format
        pool = []
    else:
        pool = matched or nearest
    if fits:   # size_fits: every size that fits, best first (newest first among equals)
        return [p[5] for p in sorted(pool, key=lambda p: (p[:5], tuple(-ord(c) for c in p[5])))], None
    if not pool:
        if any_shape and stale:
            return [], (f"Out of date in Production: its {channel} size(s) changed since they were made. Make them again in Production, "
                          f"or supply a picture")
        if not off_shape and not cut:
            return [], None
        parts = []
        if off_shape:
            parts.append(f"its {channel} size(s) are {', '.join(sorted(off_shape))}, too far from this {aspect} slot")
        if cut:
            parts.append(f"{cut} {channel} size(s) would lose part of their protected area in a {aspect} crop")
        return [], "No Production size fits: " + "; ".join(parts) + ". Make one in this shape in Production, or supply a picture"
    best = min(p[:5] for p in pool)
    return sorted(p[5] for p in pool if p[:5] == best), None


#: Out of home: a Production size of an OOH format is shown in its own frame with the format named. The names a person at an agency says
#: (the pinned pack's own names carry the media owner and the paper); a format not here is named from the pack.
OOH_NAMES = {"uk-48-sheet": "48-sheet roadside", "uk-96-sheet": "96-sheet roadside", "uk-6-sheet": "6-sheet street furniture",
             "uk-adshel-6-sheet": "Adshel 6-sheet", "uk-4-sheet": "4-sheet", "uk-d6": "Digital 6-sheet", "uk-d48-jcdecaux": "Digital 48-sheet (JCDecaux)",
             "uk-d48-global": "Digital 48-sheet (Global)", "ie-d48-jcdecaux": "Digital 48-sheet (JCDecaux IE)", "ie-d48-global": "Digital 48-sheet (Global IE)",
             "ie-48-sheet-hd": "48-sheet HD roadside", "ie-retail-6-sheet": "Retail 6-sheet", "uk-bus-tside": "Bus T-side",
             "uk-bus-streetliner-13ft": "Bus streetliner", "uk-bus-superside": "Bus superside", "uk-bus-rear-standard": "Bus rear"}
OOH_MAX = 3   # formats shown on one slide: more would be too small to read as frames; the person swaps among the rest in the picker


def ooh_name(format_id: str | None) -> str:
    """The format as a person names it: OOH_NAMES, else the pack's id as words."""
    return OOH_NAMES.get(format_id or "") or str(format_id or "Out of home").replace("-", " ")


def ooh_sizes(prod: dict, mset: str | None = None) -> list:
    """The Production sizes of an out-of-home format to show, one per format (the one a person marked final, then a placeable, ready one, then
    the key visual's own set, then the newest), at most OOH_MAX, the widest first. Only the pinned packs' OOH channel counts: a print page is
    not an outdoor frame. ``[]`` when Production made none."""
    best = {}
    for k, it in (prod.get("items") or {}).items():
        if it.get("role") != "size" or it.get("channel") != "ooh" or it.get("status") not in ("ready", "look") or not it.get("aspect"):
            continue
        if it.get("rights") == "reference_only":
            continue
        fid = (it.get("format") or {}).get("format_id") or k
        rank = (bool(it.get("final")), it.get("status") == "ready", it.get("set") == mset, k)
        if fid not in best or rank > best[fid][0]:
            best[fid] = (rank, k)
    keys = [k for _, k in best.values()]
    # a spread of shapes first: the widest, then the tallest, then the rest by ratio
    def r(k):
        a = prod["items"][k]["aspect"]
        return a["w"] / a["h"]
    keys.sort(key=lambda k: -r(k))
    if len(keys) > OOH_MAX:
        keys = [keys[0], keys[-1]] + keys[1:-1][:OOH_MAX - 2]
        keys.sort(key=lambda k: -r(k))
    return keys


def _nearest_aspect(w: float, h: float) -> str:
    return min(spec.IMAGE_ASPECTS, key=lambda a: abs(math.log((w / h) / ratio(a))))


def add_ooh_slide(deck: dict) -> str | None:
    """The idea stage wrote no out-of-home execution but Production made OOH sizes: one execution slide for them, after the last execution (or
    the idea). Says only what Production holds. Returns the new slide's id, or None when the deck already has an OOH execution."""
    slides = deck["slides"]
    for sid in deck["order"]:
        t, title = spec.picture_of(slides[sid])
        if t == "execution" and execution_channel(title) == "ooh":
            return None
    from .assemble import _slide   # noqa: PLC0415
    new = _slide("execution", "Out of home", [{"kind": "text", "text": "The out-of-home sizes made in Production, shown in their frames."}],
                 status="drafted", label="Execution out of home")
    new["requirements"], new["footnotes"] = [], []
    n = 1 + max([int(re.sub(r"\D", "", k) or 0) for k in slides] or [0])
    sid = f"s{n:02d}"
    pos = max([i for i, k in enumerate(deck["order"]) if slides[k]["type"] == "execution"] or [-1])
    if pos < 0:
        pos = max([i for i, k in enumerate(deck["order"]) if slides[k]["type"] == "idea"] or [len(deck["order"]) - 1])
    slides[sid] = new
    deck["order"].insert(pos + 1, sid)
    return sid


def is_slide_executing_film(deck: dict, sid: str) -> bool:
    """True when slide ``sid`` is an execution whose channel is film (a storyboard's frames included): it takes the storyboard's strip."""
    t, title = spec.picture_of(deck["slides"][sid])
    return t == "execution" and execution_channel(title) == "film"


def add_storyboard_slide(deck: dict) -> str | None:
    """Production holds a storyboard's frames but the idea stage wrote no execution for them (a deck of a Production project writes no film):
    one execution slide, 'Storyboard frames', after the last execution, which the strip fills with the frames in shot order. Says only what
    Production holds. Returns the new slide's id, or None when the deck already has a film or storyboard execution."""
    slides = deck["slides"]
    for sid in deck["order"]:
        t, title = spec.picture_of(slides[sid])
        if t == "execution" and execution_channel(title) == "film":
            return None
    from .assemble import _slide   # noqa: PLC0415
    new = _slide("execution", "Storyboard frames", [{"kind": "text", "text": "The storyboard frames made in Production, in shot order."}],
                 status="drafted", label="Execution storyboard frames")
    new["requirements"], new["footnotes"] = [], []
    n = 1 + max([int(re.sub(r"\D", "", k) or 0) for k in slides] or [0])
    sid = f"s{n:02d}"
    pos = max([i for i, k in enumerate(deck["order"]) if slides[k]["type"] == "execution"] or [-1])
    if pos < 0:
        pos = max([i for i, k in enumerate(deck["order"]) if slides[k]["type"] == "idea"] or [len(deck["order"]) - 1])
    slides[sid] = new
    deck["order"].insert(pos + 1, sid)
    return sid


def _film_frames(prod: dict) -> dict:
    """The storyboard shot frames a film execution may show, one per shot: the shot's final when a person marked one, else its picked frame,
    else the still of a video made for it (from_production.plan_offer offers exactly one of those per shot). Owner 2026-12-01
    (deck-more-pictures): per shot, never 'finals only' over the whole storyboard, which dropped every shot but the final one."""
    return {k: it for k, it in (prod.get("items") or {}).items() if it.get("role") == "frame" and it.get("shot_kind", "shot") == "shot"}


def production_frame(prod: dict) -> str | None:
    """The one picked storyboard frame a film execution shows in v1 (fix 3): the newest storyboard's first shot (by rank) with a picked frame."""
    frames = _film_frames(prod)
    sb = _newest([it.get("storyboard") or "" for it in frames.values()])
    first = sorted((str(it.get("shot_rank") or ""), k) for k, it in frames.items() if (it.get("storyboard") or "") == sb)
    return first[0][1] if first else None


def production_shots(prod: dict) -> list:
    """The newest storyboard's picked shot frames in shot order (Production's ``shot.rank``, a fractional index that sorts as a string; end
    cards left out; mock frames never reach production.json): ``[(shot number from 1, item key, placeable)]``. A rights-pending frame keeps
    its number and is not placeable."""
    frames = _film_frames(prod)
    sb = _newest([it.get("storyboard") or "" for it in frames.values()])
    ordered = sorted((str(it.get("shot_rank") or ""), k) for k, it in frames.items() if (it.get("storyboard") or "") == sb)
    return [(n, k, frames[k].get("rights") != "reference_only" and frames[k].get("status", "ready") == "ready") for n, (_, k) in enumerate(ordered, 1)]


def production_storyboard(prod: dict) -> list:
    """The placeable frames of production_shots, in shot order: ``[item key]``."""
    return [k for _, k, ok in production_shots(prod) if ok]


def production_slot(prod: dict, key: str, aspect: str, names=()) -> tuple:
    """The slot value for one Production item and its asset record (None when the picture waits for its rights: an empty slot with the
    reason 'Rights to supply', never placed silently). The slot keeps a focal point, not pixels."""
    it = prod["items"][key]
    run = str((prod.get("bundle") or {}).get("clan_sha256") or "")[:12]
    base = {"kind": "frame" if it["role"] == "frame" else "illustration", "aspect": aspect, "basis": "creative",
            "from": {"kind": "production", "key": key, **({"run": run} if run else {})}}
    if it.get("rights") == "reference_only":
        why = it.get("rights_why") or f"{it.get('origin')} picture with no stated licence"
        return {"kind": "image", "image": {**base, "status": "empty", "reason": f"{spec.RIGHTS_TO_SUPPLY}: {why} in Production. Set own, licensed or "
                                                                               f"client_supplied to place it"[:REASON_MAX]}}, None
    aid = "img_" + it["sha256"][:12]
    image = {**base, "status": "flagged" if it.get("status") == "look" else "made", "asset": aid, "alt": make_alt(PRODUCTION_ALT[it["role"]], names)}
    if it.get("focal"):
        image["focal"] = {"x": float(it["focal"]["x"]), "y": float(it["focal"]["y"])}
    if it.get("status") == "look":
        image["reason"] = str(it.get("reason") or "Flagged by review in Production")[:REASON_MAX]
    src = {"app": PRODUCTION_APP, "project_id": (prod.get("project") or {}).get("id"), "entity": it["entity"], "role": it["role"],
           "version": it.get("version"), "origin": it.get("origin"), "bundle_sha256": it.get("bundle_sha256")}
    if it.get("job_id"):
        src["job_id"] = it["job_id"]
    if it.get("format", {}).get("format_id"):
        src["format_id"] = it["format"]["format_id"]
    if it.get("channel"):
        src["channel"] = it["channel"]
    asset = {"sha256": it["sha256"], "file": it["file"], "mime": it["mime"], "width": it["width"], "height": it["height"], "bytes": it.get("bytes", 0),
             "rights": it["rights"], "guard": {"checked": False, "by": "not checked", "flagged": False},
             "source": {k: v for k, v in src.items() if v not in (None, "")}}
    return {"kind": "image", "image": image}, asset


_FRAME_LINE = re.compile(r"^\s*(?:frame|shot)\s*(\d{1,2})\s*(super|vo|voice-?over|title|card)?\s*[:.)\-\u2013\u2014]\s*(.+?)\s*$", re.I)


def take_frame_captions(slide: dict, shots: list) -> list:
    """The storyboard slide's own 'Frame 2: ...' lines (copy lines of the idea stage), moved out of the copy block into the strip's captions,
    one per drawn frame in order (the line whose number is that frame's shot number; '' when the slide wrote none for it). The frames carry
    them, so they are drawn under each frame and not twice. Nothing moves unless a line is found for at least one drawn frame."""
    found = {}
    for b in slide.get("blocks") or []:
        if b.get("kind") == "copy":
            for ln in b.get("lines") or []:
                m = _FRAME_LINE.match(str(ln))
                if m:
                    what = (("VO" if m.group(2).lower().startswith("vo") else m.group(2).capitalize()) + ": ") if m.group(2) else ""   # 'Frame 2 super: Brought something still.' reads 'Super: Brought something still.'
                    found.setdefault(int(m.group(1)), (str(ln), what + m.group(3)))
    caps = [found[n][1] if n in found else "" for n in shots]
    if not any(caps):
        return []
    taken = {found[n][0] for n in shots if n in found}
    for b in slide["blocks"]:
        if b.get("kind") == "copy":
            b["lines"] = [ln for ln in b.get("lines") or [] if str(ln) not in taken]
    slide["blocks"] = [b for b in slide["blocks"] if not (b.get("kind") == "copy" and not b.get("lines") and not b.get("answer"))]
    return caps


_COUNT_WORDS = {n: w for n, w in enumerate("zero one two three four five six seven eight nine ten eleven twelve".split())}
_STILLS = re.compile(r"\b(" + "|".join(w for n, w in _COUNT_WORDS.items() if n) + r"|\d{1,2})(\s+)(still pictures|stills|frames|shots)\b", re.I)


def fit_storyboard_copy(slide: dict, shots: list) -> list:
    """The storyboard slide's copy counts the frames the strip draws, not the ones the idea stage planned: 'Six stills' becomes 'Four stills'
    when four are drawn, and a 'Frame 5: ...' line for a frame that is not drawn leaves the slide (word for word, into the notes, never lost).
    Returns the moved lines."""
    n = len(shots)
    if n not in _COUNT_WORDS or not n:
        return []

    def count(m):
        w = _COUNT_WORDS[n] if not m.group(1).isdigit() else str(n)
        return (w.capitalize() if m.group(1)[:1].isupper() else w) + m.group(2) + m.group(3)
    moved = []
    for k in ("title", "label"):   # the heading too: 'Storyboard frames (5 stills)' over a strip of four (full-flow UAT 2026-11-23: only the body was fitted)
        if isinstance(slide.get(k), str):
            slide[k] = _STILLS.sub(count, slide[k])
    for b in slide.get("blocks") or []:
        if b.get("kind") in ("text", "small", "statement") and isinstance(b.get("text"), str):
            b["text"] = _STILLS.sub(count, b["text"])
        elif b.get("kind") == "copy":
            keep = []
            for ln in b.get("lines") or []:
                m = _FRAME_LINE.match(str(ln))
                if m and int(m.group(1)) not in shots:
                    moved.append(str(ln))
                else:
                    keep.append(ln)
            b["lines"] = keep
    if "blocks" in slide:
        slide["blocks"] = [b for b in slide["blocks"] if not (b.get("kind") == "copy" and not b.get("lines") and not b.get("answer"))]
    if moved:
        slide["notes"] = (str(slide.get("notes") or "").rstrip() + "\n\nNot drawn (no frame for them in Production): " + " / ".join(moved)).strip()
    return moved


_FRAME_INDEX = re.compile(r"\s*[\(\[]\s*(?:frames?|shots?|stills?)\s*\d+(?:\s*(?:of|/)\s*\d+)?\s*[\)\]]"
                          r"|\s*[,:;\u2013\u2014-]\s*(?:frames?|shots?|stills?)\s*\d+(?:\s*(?:of|/)\s*\d+)?\s*$", re.I)


def name_storyboard_slide(slide: dict, prod: dict, key: str | None) -> None:
    """A storyboard slide names the film it shows, never a frame index the idea stage put in its heading ('Storyboard frames (frame 1)',
    'frame 1 of 3': pc live walk 2026-11-25): the index leaves, and the storyboard's own title (a route's, a film's) or else the name the
    Production project goes by is added, 'Storyboard frames: The Tap Tells film'. Nothing is added when the film goes by no name."""
    it = (prod.get("items") or {}).get(key or "") or {}
    name = str(it.get("storyboard_title") or "").strip()
    if not name:
        pt = str((prod.get("project") or {}).get("title") or "").strip()
        name = "" if re.match(r"untitled", pt, re.I) else pt
    if len(name) > 40:
        cut = name[:40]
        sp = cut.rfind(" ")
        name = re.sub(r"[\s,.;:\u2013\u2014-]+$", "", cut[:sp] if sp > 24 else cut) + "\u2026"
    title = _FRAME_INDEX.sub("", str(slide.get("title") or "")).strip()
    if name and name.lower() not in title.lower() and ":" not in title:   # a heading that already says what it shows keeps its words
        title = f"{title}: {name}" if title else name
    if not title or title == slide.get("title"):
        return
    slide["title"] = title
    if isinstance(slide.get("label"), str):
        slide["label"] = ("Execution " + title) if slide["label"].startswith("Execution ") else _FRAME_INDEX.sub("", slide["label"]).strip()
    t = (slide.get("slots") or {}).get("title")
    if isinstance(t, dict) and t.get("kind") == "text":
        t["text"] = title


def _least_used(pool: list, used: dict, ok=None) -> str | None:
    """The key of ``pool`` (best first) that the deck uses least (``used``: key -> slots holding it), the earlier one among equals: an unused
    picture before a repeat, and a repeat before an empty slot (owner 2026-12-01). None when no key passes ``ok``."""
    best = None
    for i, k in enumerate(pool):
        if ok is not None and not ok(k):
            continue
        r = (used.get(k, 0), i)
        if best is None or r < best[0]:
            best = (r, k)
    return best[1] if best else None


def hero_stills(prod: dict) -> list:
    """The stills that stand in for the key visual on the cover and the idea when Production has none (owner 2026-12-01, decision 1): the
    placeable frames of the newest storyboard in shot order (a shot's final, else its pick, else its video's still), the cover taking the
    first and the idea the second."""
    return production_storyboard(prod)


def spare_pool(prod: dict, brief_document_id: str | None = None) -> list:
    """Every placeable Production picture a spare slot (FILL_TYPES) may take, best first: the key visual choose_master picks, the other key
    visuals newest first, then the storyboard's stills in shot order. Sizes are a channel's crops and stay on their executions."""
    items = prod.get("items") or {}
    master = production_master(prod, brief_document_id)
    masters = sorted((r["master"] for r in (prod.get("format_sets") or {}).values() if r.get("master") in items), reverse=True)
    keys = ([master] if master else []) + masters + hero_stills(prod)
    return [k for k in dict.fromkeys(keys) if items[k].get("rights") != "reference_only"]


def used_keys(deck: dict, kind: str = "production") -> dict:
    """``{key: number of slots}`` of the placed pictures of one source (``from.kind``) in the deck."""
    used = {}
    for _, _, im in image_slots(deck):
        fr = im.get("from") or {}
        if fr.get("kind") == kind and fr.get("key") and im.get("asset"):
            used[fr["key"]] = used.get(fr["key"], 0) + 1
    return used


def _free(im: dict | None, mine: tuple = ()) -> bool:
    """Whether a slot may take a picture: absent, or empty and claimed by no person's picture or Production; a territory frame's proposal
    (and the kinds in ``mine``) gives way too."""
    if not isinstance(im, dict):
        return True
    if im.get("removed"):   # deck-picture-controls: a person removed this picture; nothing fills the slot again until they pick one
        return False
    kind = (im.get("from") or {}).get("kind")
    if im.get("status") == "empty":
        return kind not in ("upload", "brand", "production")
    return kind == "territory_frame" or kind in mine


def presented(deck: dict) -> list:
    """The presented slides (validate.presented's cut: before the Appendix divider or the trace). The spare pictures go there only: a backup
    slide is hidden in the show, so a picture pulled for it is seldom seen."""
    from .validate import presented as _presented   # noqa: PLC0415
    return _presented(deck)


def fill_spare(deck: dict, prod: dict, names=(), brief_document_id: str | None = None, reuse: bool = True) -> list:
    """deck-more-pictures (decision 3): the audience, proposition and real question slides take a Production picture when their slot is
    free, the least used first (an unused one before a repeat; ``reuse`` False: unused ones only, so a Brand Clan example is shown before a
    Production picture repeats). The picture keeps its crop rules (keeps_protected). Returns ``[{slide, slot, key}]``, the slots filled."""
    pool = spare_pool(prod, brief_document_id)
    if not pool:
        return []
    used, out = used_keys(deck), []
    for sid in presented(deck):
        s = deck["slides"][sid]
        if spec.picture_of(s)[0] not in FILL_TYPES:
            continue
        for slot, aspect in slot_specs(s):
            if slot != "picture" or not _free((((s.get("slots") or {}).get(slot)) or {}).get("image")):
                continue
            key = _least_used(pool, used, lambda k, a=aspect: (reuse or not used.get(k)) and keeps_protected(prod["items"][k], a))
            if not key:
                continue
            val, asset = production_slot(prod, key, aspect, names)
            if not asset:
                continue
            register_assets(deck, {val["image"]["asset"]: asset})
            _slots(s)[slot] = val
            used[key] = used.get(key, 0) + 1
            out.append({"slide": sid, "slot": slot, "key": key})
    return out


def bind_production(deck: dict, prod: dict, pictures: str = "creative_cover", names=(), brief_document_id: str | None = None,
                    spare_reuse: bool = True) -> dict:
    """Fill picture slots from production.json (deck-prod-assets slice 2), by slide type and channel, after the supplied pictures and before
    the empty slots and the image step, so a filled slot (or one waiting for its rights) never reaches the generation plan. Cover (only with
    ``creative_cover``) and idea take the key visual, or with none a storyboard still (the cover the first, the idea the second:
    deck-more-pictures); each execution the size its channel and aspect match, a film the storyboard's frames; then the audience, the
    proposition and the real question a spare picture (fill_spare). Territory slides never; no slide is added. A person's own picture
    (upload, brand) is kept; a territory frame's proposal gives way. A slot Production has pictures for but none of the right shape
    (aspect, or a crop that would cut its protect boxes) is left empty with the reason. Stamps ``meta.production``. Returns
    ``{placed, held: [{slide, slot, message}], kept, master: {key, set, why}, filled}``. ``spare_reuse`` False: the spare slots take only
    unused pictures (run_deck, when Brand Clan examples wait to fill the rest before a repeat)."""
    got = {"placed": 0, "held": [], "kept": 0, "master": None}
    if pictures == "none":
        return got
    master, mset, mwhy = choose_master(prod, brief_document_id)
    got["master"] = {"key": master, "set": mset, "why": mwhy}
    stills = [] if master else hero_stills(prod)   # no key visual: the storyboard's stills stand in (decision 1)
    run = str((prod.get("bundle") or {}).get("clan_sha256") or "")[:12]

    def unfit(aspect, why):
        return {"kind": "image", "image": {"kind": "illustration", "status": "empty", "aspect": aspect, "basis": "creative", "reason": why[:REASON_MAX],
                                           "from": {"kind": "production", **({"run": run} if run else {})}}}
    if spec.GRAPHICS and pictures != "none" and ooh_sizes(prod, mset):
        got["added"] = add_ooh_slide(deck)   # OOH finals exist and the idea stage wrote no OOH execution: one slide for them
    if spec.GRAPHICS and pictures != "none" and len(production_shots(prod)) >= spec.STRIP_MIN and not any(is_slide_executing_film(deck, k) for k in deck["order"]):
        got["added_storyboard"] = add_storyboard_slide(deck)   # a storyboard's frames exist and no execution shows them: one slide, a strip of stills
    placed_keys = set()   # the finals earlier slots hold: a size or packshot slide takes another picture when there is one
    column_only = set()   # cover slides whose picture fits the picture column only, never the full-bleed 16:9
    for sid in deck["order"]:
        s = deck["slides"][sid]
        t, title = spec.picture_of(s)
        for slot, aspect in slot_specs(s):
            key, why = None, None
            if (t == "title" and pictures == "creative_cover") or t == "idea":
                key = master if slot == "picture" else None
                if not master and stills and slot == "picture":   # a distinct still each where there are two; a repeat rather than an empty slot
                    key = stills[1] if t == "idea" and len(stills) > 1 else stills[0]
                    got.setdefault("stand_in", []).append({"slide": sid, "key": key})
                if key and not keeps_protected(prod["items"][key], aspect):
                    if t == "title" and keeps_protected(prod["items"][key], COVER_COLUMN_RATIO):
                        column_only.add(sid)   # a portrait key visual: the cover's own picture column holds it whole (round 3: the cover had no picture)
                    else:
                        key, why = None, (f"The key visual would lose part of its protected area in a {aspect} crop. Make a {aspect} size of it in "
                                          f"Production, or supply a picture")
            elif t == "execution" and slot == "picture":
                ch = execution_channel(title)
                if ch == "film":
                    key = production_frame(prod)
                    if key:
                        name_storyboard_slide(s, prod, key)
                    own = ((((s.get("slots") or {}).get(slot) or {}).get("image") or {}).get("from") or {}).get("kind") in ("upload", "brand")
                    if spec.GRAPHICS and not own:   # deck-graphics slice 3: 3 or 4 Production frames in shot order make a strip, all Production or none
                        from .graphics import strip_picks   # noqa: PLC0415
                        shots = production_shots(prod)
                        number = {k: n for n, k, _ in shots}
                        picks, note = strip_picks([k for _, k, ok in shots if ok])
                        if picks:
                            key = picks[0]
                            for i, fk in enumerate(picks, 1):
                                val, asset = production_slot(prod, fk, aspect, names)
                                if asset:
                                    register_assets(deck, {val["image"]["asset"]: asset})
                                    got["placed"] += 1
                                _slots(s)[f"shot_{i}"] = val
                            if len(picks) < len(shots):   # fewer drawn than the storyboard has: say so on the slide ('4 of 9 shots')
                                note = f"{len(picks)} of {len(shots)} shots"
                            s["strip"] = {"shots": [number[k] for k in picks], "of": len(shots), **({"note": note} if note else {})}
                            fit_storyboard_copy(s, s["strip"]["shots"])
                            caps = take_frame_captions(s, s["strip"]["shots"])
                            if caps:
                                s["strip"]["captions"] = caps
                            got.setdefault("strips", []).append({"slide": sid, "shots": len(picks), "note": note})
                elif ch == "ooh" and spec.GRAPHICS and len(ooh_sizes(prod, mset)) >= 2 and not (
                        ((((s.get("slots") or {}).get(slot) or {}).get("image") or {}).get("from") or {}).get("kind") in ("upload", "brand")):
                    keys = ooh_sizes(prod, mset)   # every OOH format Production made, each in its own frame with its name (not one picture)
                    fmts = []
                    for i, fk in enumerate(keys, 1):
                        it = prod["items"][fk]
                        val, asset = production_slot(prod, fk, _nearest_aspect(it["aspect"]["w"], it["aspect"]["h"]), names)
                        if asset:
                            register_assets(deck, {val["image"]["asset"]: asset})
                            got["placed"] += 1
                        _slots(s)[f"ooh_{i}"] = val
                        fid = (it.get("format") or {}).get("format_id")
                        fmts.append({"slot": f"ooh_{i}", "format_id": fid, "name": ooh_name(fid)})
                        placed_keys.add(fk)
                    s["ooh"] = {"formats": fmts}
                    got.setdefault("ooh", []).append({"slide": sid, "formats": [f["name"] for f in fmts]})
                    key = keys[0]
                elif ch:
                    key, why = production_size(prod, ch, aspect, mset, any_shape=bool(spec.GRAPHICS))
                    if ch == "ooh" and spec.GRAPHICS and key and prod["items"][key].get("channel") == "ooh":   # one OOH format: its frame, named
                        fid = (prod["items"][key].get("format") or {}).get("format_id")
                        s["ooh"] = {"formats": [{"slot": slot, "format_id": fid, "name": ooh_name(fid)}]}
                    if not key and not why and master and (execution_group(title) == "keyvisual" or ch in KV_STANDS_IN):
                        # UAT round 4 (slide 9, "Key visual: station posters"): Production made the key visual and no size for this channel,
                        # so the slot stayed empty and the slide printed its picture prompt. The key visual stands in, whole, until a size is made.
                        if spec.GRAPHICS or keeps_protected(prod["items"][master], aspect):
                            key = master
                            s["notes"] = ((s.get("notes") or "").rstrip() + "\n\n" + KV_STANDS_IN_NOTE.format(channel=CHANNEL_WORDS.get(ch, ch))).strip()
                        else:
                            why = (f"The key visual would lose part of its protected area in a {aspect} crop, and Production has no {CHANNEL_WORDS.get(ch, ch)} "
                                   f"size. Make one in Production, or supply a picture")
                elif execution_group(title):   # "Size crops", "Packshot": the finals Production made, not a channel's sizes
                    grp = execution_group(title)
                    pool = group_pool(prod, aspect, placed_keys, any_shape=bool(spec.GRAPHICS), placeable_only=True, group=grp)
                    key = pool[0] if pool else None
                    if not key:   # no final of this kind: a clear gap, never the key visual in its place
                        key, why = None, GROUP_GAP[grp]
            if not key and not why:
                continue
            cur = (s.get("slots") or {}).get(slot)
            cur_im = cur.get("image") if isinstance(cur, dict) else None
            if isinstance(cur_im, dict) and (cur_im.get("from") or {}).get("kind") in ("upload", "brand") and cur_im.get("status") != "empty":
                got["kept"] += 1   # a person's own picture stays
                continue
            if not key:   # Production has pictures for this slot, none of the right shape: empty, with why, never a wrong crop
                _slots(s)[slot] = unfit(aspect, why)
                got["held"].append({"slide": sid, "slot": slot, "message": why[:REASON_MAX]})
                continue
            val, asset = production_slot(prod, key, aspect, names)
            placed_keys.add(key)
            if asset:
                register_assets(deck, {val["image"]["asset"]: asset})
                got["placed"] += 1
            else:
                got["held"].append({"slide": sid, "slot": slot, "message": val["image"]["reason"]})
            if sid in column_only and val["image"].get("asset"):   # never the full bleed (cover_bleed): its 16:9 crop would cut the key visual's protected area
                val["image"]["text_zone"] = {"none": True, "by": "repair", "reason": "The key visual is portrait: it sits whole in the cover's picture column, never full bleed"}
            _slots(s)[slot] = val
    filled = fill_spare(deck, prod, names, brief_document_id, reuse=spare_reuse)
    got["placed"] += len(filled)
    if filled:
        got["filled"] = filled
    deck["meta"]["production"] = {"project_id": (prod.get("project") or {}).get("id"), "title": (prod.get("project") or {}).get("title"),
                                  "data_sha256": (prod.get("bundle") or {}).get("clan_sha256"), "offer_sha256": prod.get("offer_sha256"),
                                  "taken": 1, "at": prod.get("taken_at"), "how": "bundle", "placed": got["placed"], "held": len(got["held"])}
    return got


# -------------------------------------------------------------------------------------------------- Brand Clan examples (deck-more-pictures)

BRAND_ALT = "A picture from the brand's own library"


def brand_example_assets(examples: list, stages: Path) -> dict:
    """The Brand Clan's example pictures (interface I-1: ``data.imagery.examples[]`` with the files the middleware carries) made ready to
    place: ``{pool: [asset id], recs: {asset id: (asset record, example id, note)}, refused: [{id, reason}], reference: n}``. ``examples``:
    ``[{id, name, bytes, rights, note}]`` (inputs.brand_clan_copy's ``_example_files``). Only a stated right of own, licensed,
    client_supplied or generated is placed; a missing or ``unknown`` one is a reference and never placed (counted in ``reference``). Each
    file is checked (inspect_file: PNG, JPEG or WEBP, size and pixel caps) and kept once in ``<stages>/assets/<sha256>.<ext>``, where
    copy_assets finds it."""
    out = {"pool": [], "recs": {}, "refused": [], "reference": 0}
    stages = Path(stages)
    for ex in examples or []:
        if ex.get("rights") not in BRAND_PLACEABLE:
            out["reference"] += 1
            continue
        tmp = stages / "assets" / f".brand-{_slug(ex.get('id') or 'x')}.tmp"
        tmp.parent.mkdir(parents=True, exist_ok=True)
        tmp.write_bytes(ex["bytes"])
        try:
            info = inspect_file(tmp)
        except ImageError as e:
            tmp.unlink(missing_ok=True)
            out["refused"].append({"id": str(ex.get("id") or ""), "reason": str(e)[:REASON_MAX]})
            continue
        tmp.replace(stages / "assets" / f"{info['sha256']}.{info['ext']}")
        aid = "img_" + info["sha256"][:12]
        if aid in out["recs"]:
            continue
        out["recs"][aid] = ({"sha256": info["sha256"], "file": f"assets/{info['sha256']}.{info['ext']}", "mime": info["mime"], "width": info["width"],
                             "height": info["height"], "bytes": info["bytes"], "rights": ex["rights"],
                             "guard": {"checked": False, "by": "not checked", "flagged": False}},
                            str(ex.get("id") or ""), str(ex.get("note") or ""))
        out["pool"].append(aid)
    return out


def place_brand_examples(deck: dict, ready: dict, pictures: str = "creative_cover", names=(), reuse: bool = True) -> int:
    """Put the ready Brand Clan examples (brand_example_assets) on the slots still free after the person's own pictures and Production,
    before territory frames and generation (owner 2026-12-01, decision 6): the cover (with ``creative_cover``), the idea, the audience, the
    proposition and the real question, the least used example first. ``reuse`` False places only examples no slot holds yet (the caller then
    lets Production repeat a picture before an example repeats). Returns the number placed."""
    pool, recs = ready.get("pool") or [], ready.get("recs") or {}
    if pictures == "none" or not pool:
        return 0
    types = BRAND_TYPES if pictures == "creative_cover" else tuple(t for t in BRAND_TYPES if t != "title")
    used = {}
    for _, _, im in image_slots(deck):
        if (im.get("from") or {}).get("kind") == "brand" and im.get("asset") in recs:
            used[im["asset"]] = used.get(im["asset"], 0) + 1
    n = 0
    for sid in presented(deck):
        s = deck["slides"][sid]
        if spec.picture_of(s)[0] not in types:
            continue
        for slot, aspect in slot_specs(s):
            if slot != "picture" or not _free((((s.get("slots") or {}).get(slot)) or {}).get("image")):
                continue
            aid = _least_used(pool, used, None if reuse else (lambda k: not used.get(k)))
            if not aid:
                return n
            rec, eid, note = recs[aid]
            try:
                alt = make_alt(note, names) if note else BRAND_ALT
            except ImageError:
                alt = BRAND_ALT
            register_assets(deck, {aid: rec})
            _slots(s)[slot] = {"kind": "image", "image": {"kind": "photo", "status": "made", "aspect": aspect, "basis": "creative", "asset": aid,
                                                          "from": {"kind": "brand", **({"key": eid[:64]} if eid else {})}, "alt": alt}}
            used[aid] = used.get(aid, 0) + 1
            n += 1
    return n


def bind_brand_examples(deck: dict, examples: list, stages: Path, pictures: str = "creative_cover", names=(), reuse: bool = True) -> dict:
    """brand_example_assets then place_brand_examples, in one call: ``{placed, examples, refused, reference, ready}``."""
    ready = brand_example_assets(examples, stages) if pictures != "none" else {"pool": [], "recs": {}, "refused": [], "reference": 0}
    n = place_brand_examples(deck, ready, pictures, names, reuse)
    return {"placed": n, "examples": len(ready["pool"]), "refused": ready["refused"], "reference": ready["reference"], "ready": ready}


# -------------------------------------------------------------------------------------------------- the images pass

def _slots(slide: dict) -> dict:
    return slide.setdefault("slots", {})


def image_slots(deck: dict):
    """Every image slot of the deck in order: ``(slide id, slot name, image dict)``."""
    for sid in deck.get("order") or []:
        for name, v in ((deck["slides"].get(sid) or {}).get("slots") or {}).items():
            if isinstance(v, dict) and v.get("kind") == "image" and isinstance(v.get("image"), dict):
                yield sid, name, v["image"]


def register_assets(deck: dict, assets: dict) -> None:
    """Add asset records to ``deck.assets``. One file is one asset (its id is its sha256's first 12 hex); two different files with one
    id stop the build."""
    cur = deck.setdefault("assets", {})
    for aid, rec in assets.items():
        if aid in cur and cur[aid]["sha256"] != rec["sha256"]:
            raise ImageError(f"two different pictures share the asset id {aid}")
        cur.setdefault(aid, rec)


def prune_assets(deck: dict) -> None:
    """Drop asset records no slot holds (a supplied picture can replace a frame): one record per picture in use, none left over."""
    used = {im.get("asset") for _, _, im in image_slots(deck)} | {(im.get("candidate") or {}).get("asset") for _, _, im in image_slots(deck)}
    from .look import logo_asset_ids   # noqa: PLC0415
    used |= logo_asset_ids(deck)   # the cleared client logo (and its dark-ground treatment) are deck assets no slot holds
    for aid in [k for k in (deck.get("assets") or {}) if k not in used]:
        del deck["assets"][aid]
    if "assets" in deck and not deck["assets"]:
        del deck["assets"]


def parse_image_args(items: list, rights: list) -> dict:
    """``--image SLIDE.SLOT=FILE`` and ``--image-rights SLIDE.SLOT=RIGHTS`` into ``{(slide id, slot): {"file": Path, "rights": str|None}}``.
    Refused here, before anything is written: a bad form, a slot called ``logo`` (a logo is meta.theme.logo), unknown rights."""
    out = {}
    for it in items or []:
        target, eq, path = it.partition("=")
        sid, dot, slot = target.partition(".")
        if not (eq and dot and sid and slot and path):
            raise ImageError(f"--image needs SLIDE.SLOT=FILE, got {it!r}")
        if slot == "logo":
            raise ImageError("the slot 'logo' is not placed with --image: a logo comes from the theme (meta.theme.logo)")
        if not SLOT_NAME.match(slot):
            raise ImageError(f"{slot!r} is not a slot name (lower case, digits and _, 2 to 24 characters)")
        if (sid, slot) in out:
            raise ImageError(f"--image {sid}.{slot} is given twice")
        out[(sid, slot)] = {"file": Path(path).expanduser(), "rights": None}
    for it in rights or []:
        target, eq, r = it.partition("=")
        sid, dot, slot = target.partition(".")
        if not (eq and dot):
            raise ImageError(f"--image-rights needs SLIDE.SLOT=RIGHTS, got {it!r}")
        if r not in ("own", "licensed", "client_supplied"):
            raise ImageError(f"--image-rights {r!r}: use own, licensed or client_supplied (a picture with no stated right is reference_only and not placed)")
        if (sid, slot) not in out:
            raise ImageError(f"--image-rights {sid}.{slot} names a picture that --image does not give")
        out[(sid, slot)]["rights"] = r
    return out


def place_supplied(deck: dict, supplied: dict, names=(), sources: dict | None = None) -> list:
    """Place pictures a person supplied (``parse_image_args``) on slides, by slide id. Returns the findings-to-be, ``[{slide, slot,
    message}]``, for pictures not placed: a picture with no stated right is recorded as ``reference_only`` and not placed.
    Refused (raises, nothing written): an unknown slide id, an evidence slide, a slot the slide's type does not take, an unreadable
    or oversized or SVG file. ``sources`` (when given) is filled with ``{asset id: the file it came from}`` for copy_assets."""
    held, work = [], []
    for (sid, slot), a in supplied.items():
        s = (deck.get("slides") or {}).get(sid)
        if s is None:
            raise ImageError(f"--image {sid}.{slot}: the deck has no slide {sid}")
        if spec.picture_of(s)[0] not in spec.PICTURE_SLIDE_TYPES or spec.picture_of(s)[0] not in SLOT_TABLE:
            raise ImageError(f"--image {sid}.{slot}: a {s['type']} slide is an evidence slide and takes no picture")
        want = dict(slot_specs(s))
        if slot not in want and not (s["type"] == "execution" and EXECUTION_ASPECT[spec.frame_for(s.get("title") or "")] is None):
            raise ImageError(f"--image {sid}.{slot}: a {s['type']} slide has the slots {', '.join(want) or 'none'}")
        if slot not in want:
            raise ImageError(f"--image {sid}.{slot}: this execution is a channel with no picture slot")
        info = inspect_file(a["file"])
        work.append((sid, slot, want[slot], a, info))
    for sid, slot, aspect, a, info in work:
        aid = "img_" + info["sha256"][:12]
        rights = a["rights"] or "reference_only"
        register_assets(deck, {aid: {"sha256": info["sha256"], "file": f"assets/{info['sha256']}.{info['ext']}", "mime": info["mime"],
                                     "width": info["width"], "height": info["height"], "bytes": info["bytes"], "rights": rights,
                                     "guard": {"checked": False, "by": "not checked", "flagged": False}}})
        if sources is not None:
            sources[aid] = Path(a["file"])   # where the engine copies it from (it never leaves the machine)
        s = deck["slides"][sid]
        alt = SUPPLIED_ALT.get(s["type"], "A picture for this slide")
        image = {"kind": "illustration", "status": "made", "aspect": aspect, "basis": "creative", "asset": aid,
                 "from": {"kind": "upload"}, "alt": alt, "subject": alt}
        if rights == "reference_only":
            image["status"] = "empty"
            image.pop("asset")
            image["reason"] = "image_rights: no right was stated for this picture, so it is a reference only and is not placed"
            held.append({"slide": sid, "slot": slot, "message": image["reason"]})
        _slots(s)[slot] = {"kind": "image", "image": image}
    return held


SUPPLIED_ALT = {"title": "A picture for the cover", "appendix": "A picture for the section break", "territory": "A picture for the territory",
                "idea": "A picture for the idea", "execution": "A picture for the execution", "audience": "A picture for the audience", "insight": "A picture for the insight",
                "real_question": "A picture for the real question", "close": "A picture for the close",
                "solution": "A picture for the solution", "product": "A picture for the product", "proposition": "A picture for the proposition"}


def add_empty_slots(deck: dict, pictures: str, only=None) -> int:
    """With ``--pictures``, give every slide of the asked types the slots it takes, empty with a reason, where nothing was placed.
    Territory, idea and audience and execution slides always (the creative slides); the cover and the divider with ``creative_cover``.
    ``only`` (deck-types: the type's recipe ``pictures.types``, when the person set no picture preference) narrows those types; None is today.
    Returns the number added. An empty slot is never drawn."""
    if pictures == "none":
        return 0
    types = CREATIVE_TYPES + (COVER_TYPES if pictures == "creative_cover" else ())
    if only is not None:
        types = tuple(x for x in types if x in only)
    n = 0
    for sid in deck["order"]:
        s = deck["slides"][sid]
        if spec.picture_of(s)[0] not in types:
            continue
        for name, aspect in slot_specs(s):
            if name not in (s.get("slots") or {}):
                _slots(s)[name] = {"kind": "image", "image": {"kind": "illustration", "status": "empty", "aspect": aspect, "basis": "creative",
                                                               "reason": NO_PICTURE_YET}}
                n += 1
    return n


def stamp_review(deck: dict, review: dict | None, approver: str | None) -> dict:
    """Stamp a person's decisions on the slots. A decision counts only when it is ``approve``, its ``by`` equals the deck's approver (a
    ``human:<id>``), it names the slot's own asset and ``at`` is not empty; then the slot is ``approved`` and holds ``approval``. A ``replace`` or
    ``remove`` for the slot's own asset marks it ``rejected``. Decisions are read per asset, from ``review.assets.<asset id>`` (new) and from the
    older ``review.images.<slide>.<slot>`` entry (one more decision for the asset it names); the latest by ``at`` wins. Anything else is ignored:
    a changed picture returns to ``made`` (it has no approval). A picture made on a safe-messaging deck that the guard did not check cannot be
    approved. A hero ``candidate`` approved the same way replaces the draft (promoted, with a new approval); removed or replaced, it is dropped.
    Returns ``{approved, rejected, ignored, promoted, dropped}`` counts. With no approver nothing is stamped."""
    got = {"approved": 0, "rejected": 0, "ignored": 0, "promoted": 0, "dropped": 0}
    r = review if isinstance(review, dict) else {}
    imgs, by_asset = r.get("images") or {}, r.get("assets") or {}
    assets = deck.get("assets") or {}

    def valid(d, aid):
        return (isinstance(d, dict) and approver and APPROVER.match(approver) and d.get("by") == approver and d.get("asset", aid) == aid and d.get("at")
                and d.get("decision") in spec.IMAGE_DECISIONS)

    def latest(aid, sid, name):
        c = [x for x in ((imgs.get(sid) or {}).get(name), by_asset.get(aid)) if isinstance(x, dict)]
        good = [x for x in c if valid(x, aid)]
        if good:
            return max(good, key=lambda x: str(x["at"])), True
        return (c[0] if c else None), False

    for sid, name, im in image_slots(deck):
        cand = im.get("candidate")
        if isinstance(cand, dict):   # a hero beside the approved draft: only a person's approval of the CANDIDATE's own asset promotes it
            d, ok = latest(cand["asset"], sid, name)
            ca = assets.get(cand["asset"]) or {}
            if d is not None and ok and d["decision"] == "approve":
                gd = ca.get("guard") or {}
                safe = (im.get("guards") or {}).get("safe_messaging") is not None
                if gd.get("flagged") or (safe and not gd.get("checked")):
                    got["ignored"] += 1
                else:
                    im["asset"], im["status"] = cand["asset"], "approved"
                    im["approval"] = {k: d[k] for k in ("decision", "by", "at", "note") if d.get(k)} | {"asset": cand["asset"]}
                    im.pop("candidate", None)
                    im.pop("reason", None)
                    im["from"] = {"kind": "generated", "key": cand["job"]}
                    got["promoted"] += 1
                    continue
            elif d is not None and ok and d["decision"] in ("remove", "replace"):
                im.pop("candidate", None)
                got["dropped"] += 1
        if im.get("status") not in ("made", "flagged"):
            continue
        d, ok = latest(im.get("asset"), sid, name)
        if d is None:
            continue
        if not ok or (d.get("asset") is not None and d.get("asset") != im.get("asset")):
            got["ignored"] += 1
            continue
        if d["decision"] == "approve":
            safe = (im.get("guards") or {}).get("safe_messaging") is not None
            if safe and not ((assets.get(im["asset"]) or {}).get("guard") or {}).get("checked"):
                got["ignored"] += 1   # an unchecked picture on a safe-messaging deck is never approved
                continue
            im["status"] = "approved"
            im["approval"] = {"asset": im["asset"], **{k: d[k] for k in ("decision", "by", "at", "note") if d.get(k)}}
            im.pop("reason", None)
            got["approved"] += 1
        else:
            im["status"] = "rejected"
            im["reason"] = f"a person asked to {d['decision']} this picture"
            got["rejected"] += 1
    for k in ("promoted", "dropped"):   # the older three counts stay as they were unless a candidate was decided
        if not got[k]:
            del got[k]
    return got


def approve_territory(review: dict, deck: dict, tid: str, by: str, at: str | None = None) -> dict:
    """The engine half of the one click. Writes ``review.images[slide][slot]`` (approve, the slot's asset, ``by``, ``at``) for every slot
    holding one of territory ``tid``'s frames that is CLEAN: made, its guard ran and flagged nothing. Skips and lists the rest (a
    flagged frame stays flagged, a frame no guard looked at and a slot with no picture wait for a person). ``by`` must be a
    ``human:<id>``: a model never approves. Returns ``{approved: [(slide, slot)], skipped: [(slide, slot, reason)]}``."""
    if not (isinstance(by, str) and APPROVER.match(by)):
        raise ImageError("approve needs --by human:<id>: only a person approves a picture")
    at = at or datetime.now(timezone.utc).isoformat(timespec="seconds")
    assets = deck.get("assets") or {}
    out = {"approved": [], "skipped": []}
    for sid, name, im in image_slots(deck):
        frm = im.get("from") or {}
        if frm.get("kind") != "territory_frame" or str(frm.get("key", "")).rsplit("-", 2)[0] != tid:
            continue
        g = (assets.get(im.get("asset")) or {}).get("guard") or {}
        if im.get("status") != "made":
            out["skipped"].append((sid, name, f"status is {im.get('status')}"))
        elif g.get("flagged"):
            out["skipped"].append((sid, name, "the guard flagged it"))
        elif not g.get("checked"):
            out["skipped"].append((sid, name, "no guard has looked at it"))
        else:
            review.setdefault("images", {}).setdefault(sid, {})[name] = {"asset": im["asset"], "decision": "approve", "by": by, "at": at}
            out["approved"].append((sid, name))
    return out


def stamp_preferences(deck: dict, pictures: str, label: str, approver: str | None, hold: dict | None = None, style_hash: str | None = None,
                      generated: bool = False, cap_usd: float | None = None) -> None:
    """Record what the build used in ``meta.preferences`` (source ``person`` for what a flag set, ``default`` for the rest): the pictures
    choice, the source (only existing pictures: nothing generated) and the label; with ``hold``, ``style_pack.hold`` too (a Style Pack
    that could not be read: the build went on and the frames keep the style they were made in)."""
    prefs = deck["meta"].setdefault("preferences", {})
    prefs["pictures"] = {"on": pictures, "source": "person" if pictures != "creative_cover" else "default"}
    prefs["picture_source"] = ({"allow": "generated", "cap_usd": cap_usd if cap_usd is not None else spec.PICTURE_CAP_USD_DEFAULT, "source": "person"} if generated
                               else {"allow": "existing", "source": "default"})
    pa = {"approver": "named" if approver else "owner", "label": label, "source": "person" if label != spec.PICTURE_LABEL or approver else "default"}
    if approver:
        pa["user"] = approver
    prefs["picture_approval"] = pa
    if hold or style_hash:
        sp = {"use": "territory", "source": "default"}
        if style_hash:
            sp["hash"] = style_hash
        if hold:
            sp["hold"] = True
            sp["hold_reason"] = str(hold.get("reason", ""))[:REASON_MAX]
        prefs["style_pack"] = sp


def to_check(im: dict) -> bool:
    """A Production picture flagged for a look (deck-more-pictures, decision 5): drawn in a review with spec.CHECK_PICTURE on its label, left
    out of a client render and a clean export."""
    k = (im.get("from") or {}).get("kind")
    # deck-picture-controls: under the picture plan (where a flagged picture is otherwise hidden), a made picture under Review's controls
    # (it has versions) that the guard flagged is shown the same way, so the person can check, change or remove it
    return im.get("status") == "flagged" and (k == "production" or (k == "generated" and spec.PICTURE_PLAN and bool(im.get("versions"))))


#: The pictures this engine makes, which its guard must check clean before any render draws one (images.may_draw).
MADE_HERE = ("generated", "territory_frame")


def may_draw(im: dict, assets: dict | None) -> bool:
    """The one rule every render path draws a picture by (owner, 2026-12-10: a flagged or unchecked picture is never drawn anywhere: the
    slide's picture box, a mock-up's poster, phone or film frame, the web deck, HyperFrames, the PDF). A picture a person approved (the approval
    names this very asset) is drawn; else never one the guard flagged (``status`` flagged, or its asset's guard flagged it) and never
    a picture made here (a generated picture or a territory frame, ``rights`` generated) that the guard did not check clean. A client's, a
    brand's or Production's picture (Production keeps its own check: its 'needs a look' arrives as flagged) and a designed panel are not
    made here, so no guard is asked of them."""
    if im.get("status") == "approved" and approval_names_asset(im):
        return True
    if im.get("status") == "flagged":
        return False
    a = (assets or {}).get(im.get("asset")) or {}
    g = a.get("guard") or {}
    if g.get("flagged"):
        return False
    made_here = (im.get("from") or {}).get("kind") in MADE_HERE and a.get("rights") == "generated"
    return not made_here or bool(g.get("checked"))


def drawn(deck: dict, audience: str) -> dict:
    """The slots a render draws, ``{(slide id, slot): image dict}``. A review render draws made and approved pictures; a client render draws
    only approved ones whose approval names the slot's own asset, and every designed panel. A ``reference_only`` asset is drawn in neither.
    Every slot passes may_draw: a flagged or unchecked picture is never drawn (owner, 2026-12-10), in a review either; Review's controls
    show it to a person, never a slide."""
    assets = deck.get("assets") or {}
    ok = ("approved",) if audience == "client" else ("made", "approved")
    out = {}
    for sid, name, im in image_slots(deck):
        # package 54 (owner, 2026-12-06): a designed panel (made in code from the deck's own look) is no picture: no yes is asked, a client render draws it
        panel = audience == "client" and is_panel(im) and im.get("status") == "made"
        if im.get("status") not in ok and not panel:
            continue
        if im.get("asset") not in assets or assets[im["asset"]].get("rights") == "reference_only":
            continue
        if audience == "client" and not approval_names_asset(im) and not panel:
            continue
        if not may_draw(im, assets):
            continue
        out[(sid, name)] = im
    return out


def unflag(drawn: dict) -> dict:
    """``drawn`` as an export shows it. A flagged picture is never drawn (may_draw, owner 2026-12-10), so none is in ``drawn``; one that
    reached here anyway is left out, never shown as a made picture."""
    return {k: im for k, im in drawn.items() if im.get("status") != "flagged"}


CHECK_REASON = (f"{spec.CHECK_PICTURE}: flagged for a look in Production, so it is left out of this export. Check it in the review deck, "
                f"or clear the flag in Production")
CHECK_REASON_MADE = (f"{spec.CHECK_PICTURE}: the guard flagged this picture, so it is left out of this export. Check it in Review: pick another "
                     f"version, change it or remove it")


def hold_flagged_for_export(deck: dict) -> list:
    """deck-more-pictures (decision 5): a clean export (``--clean-export``) carries no Production picture flagged for a look. Its slot is
    emptied with the reason (never dropped silently: the held list and the slot say why), before the layout plan, so every output agrees.
    Returns ``[{slide, slot, message}]``."""
    held = []
    for sid, name, im in list(image_slots(deck)):
        if to_check(im):
            why = CHECK_REASON if (im.get("from") or {}).get("kind") == "production" else CHECK_REASON_MADE
            deck["slides"][sid]["slots"][name] = {"kind": "image", "image": {
                "kind": im.get("kind") or "illustration", "status": "empty", "aspect": im["aspect"], "basis": im.get("basis") or "creative",
                "from": im.get("from"), "reason": why[:REASON_MAX]}}
            held.append({"slide": sid, "slot": name, "message": why})
    if held:
        prune_assets(deck)
    return held


def is_panel(im: dict) -> bool:
    """A designed panel (the image comes from a panel, ``from.kind == "panel"``) is not a picture: no export draws the picture label on it."""
    return (im.get("from") or {}).get("kind") == "panel"


def picture_label(im: dict, default: str) -> str:
    """The label a review render draws on a picture not yet approved: the fixed ``Production`` for a Production Tool picture (deck-prod-assets Q2),
    ``Production · Check this picture`` for one flagged for a look (to_check), else the deck's own label (``Illustrative`` unless the person
    set another). The renderers place it by deck-look's rule, whatever the word."""
    if to_check(im):
        return f"{spec.PRODUCTION_LABEL if (im.get('from') or {}).get('kind') == 'production' else default} · {spec.CHECK_PICTURE}"
    return spec.PRODUCTION_LABEL if (im.get("from") or {}).get("kind") == "production" else default


def flag_suffix(im: dict) -> str:
    """The word a review render adds to a flagged picture's label: ' · Flagged' (before the picture plan), never for a Production picture
    whose label already asks for a check."""
    return " · Flagged" if im.get("status") == "flagged" and not spec.PICTURE_PLAN and not to_check(im) else ""


def approval_names_asset(im: dict) -> bool:
    a = im.get("approval")
    return isinstance(a, dict) and a.get("decision") == "approve" and bool(a.get("by")) and bool(a.get("at")) and a.get("asset") == im.get("asset")


def approval_counts(deck: dict, review: dict | None = None, approver: str | None = None) -> dict:
    """Package 53 (owner, 2026-12-06: a picture is approved in place, on its slide): the pictures a person approves, counted for Review and
    the client-file line, ``{approved, of, held, not_taken}``. ``of``: the pictures a review render draws on the presented slides (a designed
    panel is no picture and needs no yes); ``approved``: those a client render draws (stamp_review stamped them); ``held``: the rest, which a
    client render leaves out until they are approved. ``not_taken``: ``{"<slide>.<slot>": why}`` for each picture a person approved for its
    own asset (``review.images``) that this build could not stamp, so Review can say so instead of showing it approved."""
    shown = set(presented(deck))
    review_draws = {k: im for k, im in drawn(deck, "review").items() if k[0] in shown and not is_panel(im)}
    client_draws = drawn(deck, "client")
    imgs = (review or {}).get("images") if isinstance(review, dict) else None
    imgs = imgs if isinstance(imgs, dict) else {}
    assets = deck.get("assets") or {}
    not_taken = {}
    for (sid, slot), im in sorted(review_draws.items()):
        d = (imgs.get(sid) or {}).get(slot) if isinstance(imgs.get(sid), dict) else None
        if (sid, slot) in client_draws or not isinstance(d, dict) or d.get("decision") != "approve" or d.get("asset") != im.get("asset"):
            continue
        if not (approver and APPROVER.match(approver)):
            why = "this deck names no picture approver, so no approval is taken"
        elif d.get("by") != approver:
            why = f"pictures on this deck are approved by {approver.removeprefix('human:')}"
        elif not d.get("at"):
            why = "the approval says no time"
        elif (im.get("guards") or {}).get("safe_messaging") is not None and not ((assets.get(im.get("asset")) or {}).get("guard") or {}).get("checked"):
            why = "the safe-messaging check has not looked at this picture yet"
        else:
            why = "this picture cannot be approved as it is"
        not_taken[f"{sid}.{slot}"] = why
    n_ok = sum(1 for k in review_draws if k in client_draws)
    return {"approved": n_ok, "of": len(review_draws), "held": len(review_draws) - n_ok, "not_taken": not_taken}


def wipe_outputs(out_dir: Path) -> None:
    """Remove what an earlier build left in a reused ``--out`` that could hold a picture: assets/, hyperframes/, png/ and the PDF. A build never
    ships bytes from another build (a client render into a folder an earlier review render used must hold no unapproved picture)."""
    import shutil
    for name in ("assets", "hyperframes", "png"):
        shutil.rmtree(Path(out_dir) / name, ignore_errors=True)
    (Path(out_dir) / "deck.pdf").unlink(missing_ok=True)


def wipe_stale(out_dir: Path) -> None:
    """Remove the repair loop's and the checks' files from an earlier build in a reused ``--out``, at the start of EVERY build: ``repair/`` (round pptx and pdf
    files that can hold unapproved pictures), ``repair.json``, ``issues.json`` and ``qa.json``. A build writes the ones it makes; none survives from another.
    ``repair_record.json`` stays: it is the replay's record, not an output."""
    import shutil
    shutil.rmtree(Path(out_dir) / "repair", ignore_errors=True)
    for name in ("repair.json", "issues.json", "qa.json"):
        (Path(out_dir) / name).unlink(missing_ok=True)


def copy_assets(deck: dict, out_dir: Path, audience: str, src_dirs=(), sources: dict | None = None) -> dict:
    """Derive (and for a review, copy) ONLY the pictures a render of this audience draws. Derived JPEGs go to ``<out_dir>/assets/derived/``: one
    per asset, re-encoded, so no EXIF, XMP, ICC or PNG text chunk of the original comes with it. A review also copies the original to
    ``<out_dir>/assets/<sha256>.<ext>`` (the asset's ``file``); a CLIENT folder holds no original at all, because an original can carry
    metadata (GPS position, camera, comments) the deck never asked to send. Sources are looked for in ``src_dirs`` (the stages folder)
    by the asset's ``file``, or at the path recorded for a supplied picture. Returns ``{asset id: derived jpeg path}``."""
    import shutil
    assets, out = deck.get("assets") or {}, {}
    sources = sources or {}
    for (sid, name), im in sorted(drawn(deck, audience).items()):
        aid = im["asset"]
        if aid in out:
            continue
        rec = assets[aid]
        cands = [Path(sources[aid])] if aid in sources else []
        cands += [Path(d) / rec["file"] for d in src_dirs]
        src = next((c for c in cands if c.is_file()), None)
        if src is None:
            raise ImageError(f"the picture for {sid}.{name} ({rec['file']}) is not on disk: looked in {', '.join(map(str, cands)) or 'nowhere'}")
        if hashlib.sha256(src.read_bytes()).hexdigest() != rec["sha256"]:
            raise ImageError(f"{src} is not the picture the deck recorded for {aid} (its sha256 differs)")
        if audience != "client":
            dst = Path(out_dir) / rec["file"]
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(src, dst)
        out[aid] = derived_jpeg(src, out_dir, rec["sha256"])
    return out


def derived_path(asset: dict) -> str:
    """Where an asset's derived JPEG lives in a run folder (relative)."""
    return f"assets/derived/{asset['sha256']}-{DERIVED_PX}.jpg"


# -------------------------------------------------------------------------------------------------- text on a picture (deck-look)
#: deck-look step 7 (spec.LOOK_V3, Fable's Q7): words are set over a picture only on a zone the finder measured calm enough, under a
#: scrim whose alpha is solved, never guessed. Every text-over slot gets at least SCRIM_FLOOR and at most SCRIM_CAP (a heavier wash makes
#: the picture murky). The floor is a visual default, NOT a readability guarantee: computed, light text on a 40% dark scrim over a white
#: picture is 2.26:1, dark text on a 40% light scrim over black 2.61:1, and even a 60% scrim gives 3.94:1, all under AA. So the only
#: guarantee is the check at RENDER time (qa_render's p10 on a text-free render, an error under LOOK_V3); a picture a person swaps in later
#: (in PowerPoint) is never re-measured and cannot be guaranteed readable. The target is AA for body text plus a
#: margin (4.5 + 0.3), held even for the display sizes, so the render (re-measured by qa_render at its 10th percentile) clears AA.
#: A zone whose luminance s.d. is over BUSY_SD takes the cap (texture under words harms reading even when contrast passes); one whose
#: texture is still over BUSY_SD under the cap's wash ((1 - SCRIM_CAP) x s.d.) is refused. No zone passes: the slide keeps its words
#: beside the picture (picture_column) and the plan says so.
TEXT_OVER_TYPES = ("title", "idea", "real_question")
SCRIM_FLOOR, SCRIM_CAP, SCRIM_STEP = 0.40, 0.60, 0.01
TEXT_ON_PICTURE_TARGET = 4.8
BUSY_SD = 0.12
#: deck-slide-size (review 5): a solid shape or a hard edge under the words, checked at 4:3 and A4 (``text_zone(shapes=True)``; 16:9 keeps
#: the zones it records today, byte for byte). The zone is cut into SHAPE_GRID cells (columns, rows) on the
#: thumbnail; when their mean luminances differ by more than SHAPE_DELTA, part of the block sits on a shape (a dark mark, a horizon), which no
#: scrim hides, so the zone is refused. Fine texture (stripes, grain) averages out inside a cell and is still the scrim's to calm.
SHAPE_GRID, SHAPE_DELTA = (6, 3), 0.15
#: The picture box of a bleed layout (inches): the full slide width, from the top edge to the footer rule's strip (the footer, the
#: section and the page number stay on the slide's ground, never on the picture). The margin and the block the finder measures.
BLEED_W, BLEED_H, BLEED_M = 13.333, 6.85, 0.65
ZONE_BLOCK = (6.6, 3.2)
#: Candidate zones in the order a tie is broken (design.pictures.zone_finder): text sits bottom-left first, as Gamma's cover does.
ZONES = ("bottom_left", "top_left", "middle_left", "bottom_right", "top_right", "middle_right")
#: How far the scrim stays solid past the text block, and how far it fades to nothing toward the picture's centre (inches).
SCRIM_PAD, SCRIM_FADE = 0.5, 3.0
_THUMB_W = 160


def zone_block(canvas=None, physical: bool = False) -> tuple:
    """deck-slide-size: the text block of a bleed at the deck's size. It keeps its physical width (6.6 in: type does not shrink with the
    slide) and its height through the body band; on the 16:9 grid that is ``ZONE_BLOCK[0] / k`` wide (``physical`` False, what the renderer
    lays out), at the size itself ``ZONE_BLOCK[0]`` (``physical`` True, what the finder measures). 16:9 or None: ZONE_BLOCK."""
    if canvas is None or canvas.identity:
        return ZONE_BLOCK
    w = min(ZONE_BLOCK[0], canvas.w_in - 2 * BLEED_M - 0.5)
    h = canvas.y(BLEED_H - 0.45) - canvas.y(BLEED_H - 0.45 - ZONE_BLOCK[1])
    return (w, h) if physical else (w / canvas.k, ZONE_BLOCK[1])


def zone_box(zone: str, block: tuple = ZONE_BLOCK, W: float = BLEED_W, H: float = BLEED_H, M: float = BLEED_M) -> tuple:
    """``(x, y, w, h)`` in inches of the text block for ``zone`` on a bleed picture of ``W`` by ``H`` (the top zones sit under the DRAFT mark)."""
    bw, bh = block
    x = M if zone.endswith("_left") else W - M - bw
    y = {"bottom": H - 0.45 - bh, "top": 0.75, "middle": (H - bh) / 2}[zone.split("_")[0]]
    return (x, y, bw, bh)


def scrim_geometry(zone: str, box: tuple, W: float = BLEED_W, H: float = BLEED_H) -> dict:
    """The scrim for a text block at ``box``: ``{solid: (x, y, w, h), fade: (x, y, w, h), toward}``. Solid under the block plus SCRIM_PAD,
    fading to nothing over SCRIM_FADE toward the picture's centre: a bottom zone fades upward across the full width, a top zone downward,
    a middle zone sideways over the full height (no hard band edge on the picture)."""
    x, y, w, h = box
    v = zone.split("_")[0]
    if v == "bottom":
        top = max(0.0, y - SCRIM_PAD)
        return {"solid": (0.0, top, W, H - top), "fade": (0.0, max(0.0, top - SCRIM_FADE), W, top - max(0.0, top - SCRIM_FADE)), "toward": "up"}
    if v == "top":
        bot = min(H, y + h + SCRIM_PAD)
        return {"solid": (0.0, 0.0, W, bot), "fade": (0.0, bot, W, min(H, bot + SCRIM_FADE) - bot), "toward": "down"}
    if zone.endswith("_left"):
        r = min(W, x + w + SCRIM_PAD)
        return {"solid": (0.0, 0.0, r, H), "fade": (r, 0.0, min(W, r + SCRIM_FADE) - r, H), "toward": "right"}
    l = max(0.0, x - SCRIM_PAD)
    return {"solid": (l, 0.0, W - l, H), "fade": (max(0.0, l - SCRIM_FADE), 0.0, l - max(0.0, l - SCRIM_FADE), H), "toward": "left"}


def label_corner(zone: str) -> str:
    """The picture label's corner: diagonal to the text block (Q8)."""
    v, side = zone.split("_")
    return ("top" if v in ("bottom", "middle") else "bottom") + "_" + ("right" if side == "left" else "left")


def _lin(c: float) -> float:
    c /= 255.0
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


_LIN = [_lin(i) for i in range(256)]


def _rel_lum(rgb) -> float:
    r, g, b = (_LIN[max(0, min(255, int(round(v))))] for v in rgb)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def _hex_rgb(h: str) -> tuple:
    h = h.lstrip("#")
    return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16))


def p10_contrast(pixels: list, text_rgb: tuple, scrim_rgb: tuple | None = None, alpha: float = 0.0) -> float:
    """The 10th-percentile WCAG contrast of ``text_rgb`` against ``pixels`` ((r, g, b) 0-255) under a scrim of ``scrim_rgb`` at ``alpha``,
    composited per channel in sRGB (as the PDF renderers composite a transparent fill), so the finder predicts what the render shows."""
    lt = _rel_lum(text_rgb)
    cs = []
    for px in pixels:
        c = px if not scrim_rgb or alpha <= 0 else tuple((1 - alpha) * p + alpha * s for p, s in zip(px, scrim_rgb))
        lb = _rel_lum(c)
        hi, lo = (lt, lb) if lt >= lb else (lb, lt)
        cs.append((hi + 0.05) / (lo + 0.05))
    if not cs:
        return 0.0
    cs.sort()
    return cs[int(0.10 * (len(cs) - 1))]


def _thumb(src, box_w: float, box_h: float, focal: dict | None):
    """The picture as it is cropped to a ``box_w`` by ``box_h`` box (cover, the recorded focal point), ``_THUMB_W`` pixels wide, RGB."""
    with Image.open(src) as im:
        im = ImageOps.exif_transpose(im).convert("RGB")
        c = im.crop(crop_box(im.width, im.height, box_w / box_h, focal))
        th = max(1, round(_THUMB_W * box_h / box_w))
        return c.resize((_THUMB_W, th), Image.BILINEAR)


def _zone_pixels(thumb, box: tuple, W: float, H: float) -> list:
    x, y, w, h = box
    tw, th = thumb.size
    x0, x1 = max(0, int(x / W * tw)), min(tw, int(round((x + w) / W * tw)))
    y0, y1 = max(0, int(y / H * th)), min(th, int(round((y + h) / H * th)))
    px = thumb.load()
    return [px[i, j] for j in range(y0, y1) for i in range(x0, x1)]


def _zone_cells(thumb, box: tuple, W: float, H: float, grid: tuple = SHAPE_GRID) -> list:
    """The mean relative luminance of each of ``grid`` cells of the zone ``box`` on the thumbnail (cells with no pixel left out)."""
    x, y, w, h = box
    tw, th = thumb.size
    x0, x1 = max(0, int(x / W * tw)), min(tw, int(round((x + w) / W * tw)))
    y0, y1 = max(0, int(y / H * th)), min(th, int(round((y + h) / H * th)))
    px = thumb.load()
    out = []
    for gi in range(grid[0]):
        for gj in range(grid[1]):
            a0, a1 = x0 + (x1 - x0) * gi // grid[0], x0 + (x1 - x0) * (gi + 1) // grid[0]
            b0, b1 = y0 + (y1 - y0) * gj // grid[1], y0 + (y1 - y0) * (gj + 1) // grid[1]
            cell = [_rel_lum(px[i, j]) for j in range(b0, b1) for i in range(a0, a1)]
            if cell:
                out.append(sum(cell) / len(cell))
    return out


#: The words never cover the product. A Production picture's focal point is its subject (the can of a key visual); the subject is taken as
#: SUBJECT_HALF of the picture's width each side of it, and a text block whose columns reach into that band is refused (the slide then
#: sets its words beside the picture, where the whole product shows). One rule for every key visual: columns, never pixels.
SUBJECT_HALF = 0.11


def subject_band(im: dict, assets: dict | None, box: tuple = (BLEED_W, BLEED_H)) -> tuple | None:
    """``(x0, x1)`` in inches across a bleed box of the columns the picture's subject takes (its focal point as the box crops the picture, plus or
    minus SUBJECT_HALF of the width), or None when the picture has no known subject (not from Production, no focal point): then nothing is held clear."""
    foc = (im or {}).get("focal")
    if not foc or ((im.get("from") or {}).get("kind") != "production"):
        return None
    W, H = box
    rec = (assets or {}).get(im.get("asset")) or {}
    if rec.get("width") and rec.get("height"):
        x0, _, x1, _ = crop_box(int(rec["width"]), int(rec["height"]), W / H, foc)
        fx = (float(foc["x"]) * int(rec["width"]) - x0) / max(1.0, x1 - x0)
    else:
        fx = float(foc["x"])
    return ((fx - SUBJECT_HALF) * W, (fx + SUBJECT_HALF) * W)


def zone_clear_of(zone: str, band: tuple | None, block: tuple = ZONE_BLOCK, W: float = BLEED_W, H: float = BLEED_H) -> bool:
    """Whether the text block of ``zone`` stays out of the subject's columns."""
    if not band:
        return True
    x, _, w, _ = zone_box(zone, block, W, H)
    return x + w <= band[0] or x >= band[1]


def text_zone(src, box: tuple = (BLEED_W, BLEED_H), focal: dict | None = None, block: tuple = ZONE_BLOCK, zones=ZONES,
              ink: str = "1B2430", paper: str = "FAF7F1", target: float = TEXT_ON_PICTURE_TARGET, shapes: bool = False,
              subject: tuple | None = None) -> dict:
    """The calm-zone finder and scrim solver (design.pictures.zone_finder), pure Pillow on a 160 px thumbnail, deterministic.

    For each candidate zone of the picture as cropped to ``box`` (inches): the words take the colour the zone already favours (ink on a
    light zone under a paper scrim, paper on a dark one under an ink scrim: the wash deepens the picture, never flips it), then the least
    scrim alpha from SCRIM_FLOOR to SCRIM_CAP at which the 10th-percentile per-pixel contrast under the block reaches ``target``. A zone
    whose luminance s.d. is over BUSY_SD starts at the cap; one still over BUSY_SD under the cap's wash is refused. Score = alpha + 2 x s.d., lowest wins, ties in
    ``zones`` order. Returns ``{zone, text, colour, alpha, p10, busy_sd, by}`` or, when no zone passes, ``{none: True, reason, best, by}``."""
    W, H = box
    thumb = _thumb(src, W, H, focal)
    ink_rgb, paper_rgb = _hex_rgb(ink), _hex_rgb(paper)
    best, tried, covered = None, [], 0
    for z in zones:
        if not zone_clear_of(z, subject, block, W, H):   # the words would cover the product
            covered += 1
            continue
        pix = _zone_pixels(thumb, zone_box(z, block, W, H), W, H)
        if not pix:
            continue
        lums = [_rel_lum(p) for p in pix]
        mean = sum(lums) / len(lums)
        sd = (sum((v - mean) ** 2 for v in lums) / len(lums)) ** 0.5
        lp, li = _rel_lum(paper_rgb), _rel_lum(ink_rgb)   # the words take the colour with more contrast against the zone's mean luminance
        on_paper = (lp + 0.05) / (mean + 0.05) >= (mean + 0.05) / (li + 0.05)
        text, scrim = (paper, ink) if on_paper else (ink, paper)
        t_rgb, s_rgb = (paper_rgb, ink_rgb) if on_paper else (ink_rgb, paper_rgb)
        rec = {"zone": z, "text": text, "colour": scrim, "busy_sd": round(sd, 3)}
        cells = _zone_cells(thumb, zone_box(z, block, W, H), W, H) if shapes else []
        if cells and max(cells) - min(cells) > SHAPE_DELTA:   # a shape or an edge under the words: no scrim makes that read
            tried.append({**rec, "alpha": SCRIM_CAP, "p10": round(p10_contrast(pix, t_rgb, s_rgb, SCRIM_CAP), 2), "why": "shapes"})
            continue
        if (1 - SCRIM_CAP) * sd > BUSY_SD:
            tried.append({**rec, "alpha": SCRIM_CAP, "p10": round(p10_contrast(pix, t_rgb, s_rgb, SCRIM_CAP), 2), "why": "too busy"})
            continue
        a = SCRIM_CAP if sd > BUSY_SD else SCRIM_FLOOR
        got = None
        while a <= SCRIM_CAP + 1e-9:
            c = p10_contrast(pix, t_rgb, s_rgb, a)
            if c >= target:
                got = (round(a, 2), round(c, 2))
                break
            a += SCRIM_STEP
        if got is None:
            tried.append({**rec, "alpha": SCRIM_CAP, "p10": round(p10_contrast(pix, t_rgb, s_rgb, SCRIM_CAP), 2), "why": "contrast"})
            continue
        cand = {**rec, "alpha": got[0], "p10": got[1], "by": "finder"}
        score = got[0] + 2 * sd
        if best is None or score < best[0] - 1e-9:
            best = (score, cand)
    if best:
        return best[1]
    top = max(tried, key=lambda r: r["p10"]) if tried else {}
    why = ("every zone would cover the product" if covered and not tried
           else "every zone is too busy under the words" if tried and all(t["why"] == "too busy" for t in tried)
           else "every zone has a shape or an edge under the words" if tried and all(t["why"] in ("shapes", "too busy") for t in tried)
           else f"no zone reaches {target:g}:1 at the {SCRIM_CAP:.0%} cap")
    return {"none": True, "reason": why, "best": {k: top[k] for k in ("zone", "text", "p10", "busy_sd") if k in top}, "by": "finder"}


def source_paths(deck: dict, audience: str, src_dirs=(), sources: dict | None = None) -> dict:
    """``{asset id: path}`` of the source file of every picture a render of this audience draws (found as ``copy_assets`` finds it; nothing
    is copied). A picture not on disk is left out (``copy_assets`` refuses it later, loudly)."""
    assets, out = deck.get("assets") or {}, {}
    for (_sid, _name), im in sorted(drawn(deck, audience).items()):
        aid = im["asset"]
        rec = assets.get(aid) or {}
        cands = ([Path((sources or {})[aid])] if aid in (sources or {}) else []) + [Path(d) / rec.get("file", "") for d in src_dirs if rec.get("file")]
        src = next((c for c in cands if c.is_file()), None)
        if src is not None:
            out[aid] = src
    return out


def solve_text_zones(deck: dict, paths: dict, ink: str = "1B2430", paper: str = "FAF7F1", canvas=None) -> list:
    """Run the finder on the picture slot of every slide of TEXT_OVER_TYPES whose picture is drawable (``paths`` holds its file) and record
    the answer on the slot as ``image.text_zone``; a slot already holding one keeps it (a repair or a person may pin it). Returns
    ``[(slide id, record)]``. The layout picker reads the record: a zone puts the words on the picture (cover_bleed, full_bleed_statement),
    none keeps them beside it and the plan reports the fallback. ``canvas`` (deck-slide-size, a theme.Canvas): at 4:3 and A4 the finder
    measures the picture as it is cropped at that size and the block as it is drawn there (the bleed box through the canvas map)."""
    out = []
    kw = {}
    if canvas is not None and not canvas.identity:
        kw = {"box": (canvas.w_in, canvas.y(BLEED_H)), "block": zone_block(canvas, physical=True), "shapes": True}
    for sid in deck["order"]:
        s = deck["slides"][sid]
        sl = (s.get("slots") or {}).get("picture")
        im = (sl or {}).get("image") if isinstance(sl, dict) else None
        if s["type"] not in TEXT_OVER_TYPES or not isinstance(im, dict) or im.get("asset") not in paths:
            continue
        if not im.get("text_zone") or (kw and (im["text_zone"].get("by") in (None, "finder"))):   # at 4:3 / A4 a zone measured at 16:9 is never kept
            im["text_zone"] = text_zone(paths[im["asset"]], focal=im.get("focal"), ink=ink, paper=paper,
                                        subject=subject_band(im, deck.get("assets"), kw.get("box", (BLEED_W, BLEED_H))), **kw)
        out.append((sid, im["text_zone"]))
    return out


# -------------------------------------------------------------------------------------------------- CLI

def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="python3 -m deck.images", description="Pictures on a Deck Maker deck (engine half).")
    sub = ap.add_subparsers(dest="cmd", required=True)
    ap_a = sub.add_parser("approve", help="the one click: approve every clean picture of one territory, by a person")
    ap_a.add_argument("--review", required=True, type=Path, help="the review JSON to write (created when missing): {pinned, images}")
    ap_a.add_argument("--deck", required=True, type=Path, help="deck.json of a build made with --pictures")
    ap_a.add_argument("--territory", required=True, help="the territory id, as in c_territories.json")
    ap_a.add_argument("--by", required=True, help="the approver: human:<id>")
    a = ap.parse_args(argv)
    try:
        deck = json.loads(a.deck.read_text())
        review = json.loads(a.review.read_text()) if a.review.is_file() else {}
        res = approve_territory(review, deck, a.territory, a.by)
    except ImageError as e:
        print(f"refused: {e}", file=sys.stderr)
        return 2
    a.review.write_text(json.dumps(review, indent=1, ensure_ascii=False))
    print(f"approved {len(res['approved'])} picture(s) of {a.territory}: " + ", ".join(f"{s}.{n}" for s, n in res["approved"]))
    for s, n, why in res["skipped"]:
        print(f"  skipped {s}.{n}: {why}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
