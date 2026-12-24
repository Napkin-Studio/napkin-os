"""Make all sizes on the relay (features/campaign-formats.clan): the free methods of the resize op.

crop: the largest box of the size's shape inside the master, placed so every protected box (the
subject, the product) sits inside the format's safe area when the shape allows it, else centred on
them. The web works out the same box (web/src/campaign/crop.ts) to show a tile before anything is
sent; both are tested against one case table, contracts/examples/crop-cases.json.

layout (display banners): the brand colour field at the size's shape, the picture in its panel (a crop
of the master at the panel's own shape), the type layers on the field. Free, like crop.

extend and regenerate are paid (phase 4; the paid tests in
docs/production-tool/campaign-formats-tests-2026-10-16.md set them):
  extend      the master at its own pixels on a canvas of the size's shape, its edges drawn outwards,
              softened and grained round it, our mask white there (overlap_px over the master's edge);
              Ideogram 4.5 at high fills the padding (pad_plan, padded). The prompt says the bands are empty
              space to paint, continuing the picture; never the scene.
  regenerate  the planner's model with the master as its only reference, tagged @master, at the nearest of the
              model's ratios (owner, UAT 2026-12-06: a second picture, a product crop or another size, came
              back pasted into the scene; one coherent scene is drawn, nothing repeated).
Both results are cropped to the exact shape (finish).

Every result is scaled to the preview (the delivery shape, at most previewMaxPx on its longest side,
never larger than the delivery) and kept clean as the size's plate; the type layers are drawn over a
copy here (Pillow): words and the logo never go to a model. Export at full size upscales the plate
(Magnific) and draws the layers again at the delivery size (deliver).
"""

from __future__ import annotations

import io
import math
import re
from typing import Callable, Optional

from aspect import _half_up

PREVIEW_MAX_PX = 2048
FREE_METHODS = ("crop", "layout")
PAID_METHODS = ("extend", "regenerate")

# The words a paid method sends: what to do with the picture, never what is in it (the paid tests: the
# picture dominates the words, so a scene description only risks a mismatch), and never a size's type.
# UAT round 1 (IMG-9, 2026-11-20): "keep everything inside exactly as it is" read as keeping the soft bands too,
# and they came back as flat blurred bars with a hard seam. The words now say the bands are empty space to paint.
# Round 3 (stepped outpainting): the bands held a soft mirror of the picture's edge. Round 5 (S3-2): since round 4 they
# hold flat colour taken from the picture's edge, and the words say so.
EXTEND_PROMPT = ("The picture is surrounded by flat colour bands taken from its edge: they are empty space, not part of "
                 "it, only a guide to its colours, and nothing in them is to be kept. Paint new, "
                 "sharp detail there that continues the picture seamlessly across its edges: the same horizon, ground, "
                 "light, colour, grain and perspective, with no seam, blur, border or frame. Keep the picture itself "
                 "as it is. No text, no letters, no logos.")
# UAT 2026-12-06: with several pictures sent, Gemini 3 Pro collaged a finished poster (its receipt pasted twice, once on
# the laptop's screen, once small in a corner). A redraw now gets the master alone, and the words ask for one coherent
# scene: each thing once, nothing pasted, repeated or shown on a screen, and a poster's own type and the panels that
# carry it left out (our engine lays the type).
ONE_SCENE = ("Draw one coherent scene in which each thing appears once: never paste, repeat or shrink a piece of "
             "@master into it, no picture inside the picture, nothing shown on a screen, a phone or a page. Leave out "
             "any words, logo, and the panels or boxes that carry them.")
REGENERATE_PROMPT = ("Recreate @master as one new picture for a {shape} format: the same people, objects, place, light "
                     "and colours. Recompose for the shape so nothing important is cut off. " + ONE_SCENE +
                     " No text, no letters, no logos.")
# A scamp (a Drawing, a sketch area: features/resize-selection.clan) drawn as a finished picture at the shape.
REGENERATE_SKETCH_PROMPT = ("Turn the sketch @master into a finished, photographic picture for a {shape} format: keep its "
                            "layout, subjects and their poses. Recompose for the shape so nothing important is cut off. "
                            + ONE_SCENE + " No text, no letters, no logos.")


# A relaid size's own background (features/delayering.clan, phase 2c): the split master's background layer, the clean
# plate with what was lifted off it filled in, drawn again alone at the shape. Its objects, people and words go back on as
# layers afterwards, so none may be drawn here, nor a shadow of one.
REGENERATE_BACKGROUND_PROMPT = ("Recreate @master, an empty background, as one new picture for a {shape} format: the same "
                                "place, surfaces, light and colours, recomposed for the shape. Keep it empty: no objects, no "
                                "people, no words, no shadows of objects that are not there. " + ONE_SCENE +
                                " No text, no letters, no logos.")


def _wrap(model: str | None) -> dict:
    """A model's own wording from its card in contracts/image-model-guide.json (features/art-director.clan, decision C;
    the model research of 2026-12-06): how it names the master, and how it is told about type, in its own way."""
    if not model:
        return {}
    import sizeplan
    return (((sizeplan.model_guide().get("models") or {}).get(model) or {}).get("wrap")) or {}


def regenerate_prompt(model: str | None, shape: str, sketch: bool = False, background: bool = False) -> str:
    """The fixed wording of a redraw for `shape`: the model's own when its card has one (wrap.regenerate, a template with
    {shape} and @master: "@master (the first image)" for Gemini, whose tags may not reach the model; a spec with
    Constraints for GPT Image; plain sentences for Seedream), else REGENERATE_PROMPT (or the sketch's). The provider then
    names @master in the model's own way (its tagSyntax: "the first image", "Figure 1")."""
    if background:  # never the model's own redraw wording: that one keeps the master's objects
        return REGENERATE_BACKGROUND_PROMPT.format(shape=shape)
    own = _wrap(model).get("regenerate") if not sketch else None
    if own and "@master" in own and "{shape}" in own:
        return own.replace("{shape}", shape)
    return (REGENERATE_SKETCH_PROMPT if sketch else REGENERATE_PROMPT).format(shape=shape)


def extend_prompt(model: str | None) -> str:
    """The fixed wording of an extend: the mask model's own when its card has one (Ideogram: say what the new area holds,
    never "no text", which can bring it in), else EXTEND_PROMPT."""
    return _wrap(model).get("extend") or EXTEND_PROMPT


def no_type(model: str | None) -> str:
    """The closing sentence after the planner's scene: the model's own (wrap.noType; empty means none), else NO_TYPE."""
    own = _wrap(model).get("noType")
    return NO_TYPE if own is None else own


# What the person marked as "must stay" (Make all sizes), told to a regenerate in words: what each thing is and
# where it sits in @master. A model cannot be handed a box, so the words carry it.
REGENERATE_KEEP = " Keep {things} fully in frame, unchanged and not cropped."
KEEP_MAX = 8


def _where(cx: float, cy: float) -> str:
    h = "left" if cx < 0.36 else "right" if cx > 0.64 else "centre"
    v = "upper" if cy < 0.36 else "lower" if cy > 0.64 else "middle"
    if h == "centre" and v == "middle":
        return "centre"
    if h == "centre":
        return f"{v} centre"
    if v == "middle":
        return h
    return f"{v} {h}"


def keep_words(protect: list[dict] | None, master: dict) -> str:
    """The "keep ..." clause for a regenerate prompt: "the can (centre of @master) and the model (left of @master)".
    Empty when nothing is marked. Labels are the person's words: trimmed, one line, no @ (a tag in a prompt)."""
    mw, mh = master.get("w") or 0, master.get("h") or 0
    items = []
    for b in (protect or [])[:KEEP_MAX]:
        if not (b.get("w", 0) > 0 and b.get("h", 0) > 0 and mw > 0 and mh > 0):
            continue
        label = " ".join(str(b.get("label") or "").replace("@", "").split())[:40] or {"other": "the marked area"}.get(b.get("role"), b.get("role") or "subject")
        name = label if label == "the marked area" else f"the {label}"
        items.append(f"{name} ({_where((b['x'] + b['w'] / 2) / mw, (b['y'] + b['h'] / 2) / mh)} of @master)")
    if not items:
        return ""
    things = items[0] if len(items) == 1 else ", ".join(items[:-1]) + " and " + items[-1]
    return REGENERATE_KEEP.format(things=things)


# The protected product, kept through a regenerate (features/pt-final-and-fit.clan). A model draws the picture again
# and may lose the product (UAT 2026-11-22: a 48-sheet came back with a blank can). The guard, once, when the picture
# lands (the product's own pixels no longer go with the job: UAT 2026-12-06, a second picture is pasted into the scene,
# so the master is the only reference): the relay looks for the product in it
# (Pillow only: a coarse search of the master's product crop over the result at a few scales) and
#   kept      it is there as drawn (score at most PRODUCT_KEPT): nothing is changed,
#   restored  it is there but drawn wrong (at most PRODUCT_NEAR): the master's pixels are laid back over it, scaled to
#             where it was found, on a feathered edge,
#   changed   it could not be found: nothing is pasted (a guess would double it) and the size is flagged.
PRODUCT_MAX = 2
PRODUCT_KEPT = 18.0
PRODUCT_NEAR = 38.0
PRODUCT_SCALES = (0.35, 0.42, 0.5, 0.6, 0.72, 0.86, 1.0, 1.2, 1.44, 1.7, 2.1, 2.5, 3.0)
PRODUCT_SEARCH_PX = 640
PRODUCT_TIE = 4.0


def product_boxes(protect: list[dict] | None) -> list[dict]:
    """The boxes marked as the product (role product), usable, at most PRODUCT_MAX, biggest first."""
    boxes = [b for b in (protect or []) if b.get("role") == "product" and b.get("w", 0) > 0 and b.get("h", 0) > 0]
    return sorted(boxes, key=lambda b: -b["w"] * b["h"])[:PRODUCT_MAX]


def product_crop(master_data: bytes, master_size: dict, box: dict) -> bytes:
    """The master's pixels inside a product box, as PNG: what keep_product looks for in a regenerate's picture."""
    from PIL import Image
    img = Image.open(io.BytesIO(master_data))
    img.load()
    rgb = img.convert("RGB")
    left, top, right, bottom = scaled(box, rgb.width / master_size["w"], rgb.height / master_size["h"], rgb.width, rgb.height)
    out = io.BytesIO()
    rgb.crop((left, top, right, bottom)).save(out, format="PNG")
    return out.getvalue()


def _locate(result, patch) -> tuple[float, tuple[int, int, int, int]]:
    """Where `patch` (grey) best sits in `result` (grey, the search size): (mean absolute difference 0-255, the window
    x, y, w, h). The patch is tried at PRODUCT_SCALES times its size; a coarse grid first, then a fine one round the best."""
    from PIL import ImageChops, ImageStat
    found: list[tuple[float, tuple[int, int, int, int]]] = []
    rw, rh = result.size
    for k in PRODUCT_SCALES:
        pw, ph = max(1, round(patch.width * k)), max(1, round(patch.height * k))
        if pw < 6 or ph < 6 or pw > rw or ph > rh:
            continue
        p = patch.resize((pw, ph))
        sx, sy = max(1, pw // 4), max(1, ph // 4)

        def at(x: int, y: int) -> float:
            return ImageStat.Stat(ImageChops.difference(result.crop((x, y, x + pw, y + ph)), p)).mean[0]
        top = (255.0, (0, 0))
        for y in range(0, rh - ph + 1, sy):
            for x in range(0, rw - pw + 1, sx):
                d = at(x, y)
                if d < top[0]:
                    top = (d, (x, y))
        cx, cy = top[1]
        for y in range(max(0, cy - sy), min(rh - ph, cy + sy) + 1):
            for x in range(max(0, cx - sx), min(rw - pw, cx + sx) + 1):
                d = at(x, y)
                if d < top[0]:
                    top = (d, (x, y))
        found.append((top[0], (top[1][0], top[1][1], pw, ph)))
    if not found:
        return 255.0, (0, 0, 1, 1)
    # A small window inside a flat part of the product matches nearly as well as the whole of it (a blank can is one
    # colour): of the scales within PRODUCT_TIE of the best, the biggest window wins.
    low = min(f[0] for f in found)
    return max((f for f in found if f[0] <= low + PRODUCT_TIE), key=lambda f: f[1][2] * f[1][3])


def keep_product(result: bytes, master_data: bytes, master_size: dict, protect: list[dict] | None) -> tuple[bytes, dict | None]:
    """A regenerate's picture with the protected product checked and, where it came back drawn wrong, put back.
    Returns (the picture as PNG, {"state": kept|restored|changed, "score": n}) for the worst product, or (the
    picture as it was, None) when no product is marked. The score is the mean absolute difference (0-255) of the
    product against the best place for it; the picture is scaled to the master's frame only for the search."""
    from PIL import Image, ImageFilter
    boxes = product_boxes(protect)
    if not boxes:
        return result, None
    out = Image.open(io.BytesIO(result))
    out.load()
    out = out.convert("RGB")
    k = PRODUCT_SEARCH_PX / max(out.size)
    small = out.resize((max(1, round(out.width * k)), max(1, round(out.height * k))), Image.LANCZOS).convert("L")
    # The master's scale when it is laid whole inside the result: where the product's size starts from.
    fit = min(out.width / master_size["w"], out.height / master_size["h"]) * k
    order = {"kept": 0, "restored": 1, "changed": 2}
    worst: dict | None = None
    for box in boxes:
        crop = Image.open(io.BytesIO(product_crop(master_data, master_size, box)))
        crop.load()
        patch = crop.convert("L").resize((max(1, round(box["w"] * fit)), max(1, round(box["h"] * fit))), Image.LANCZOS)
        score, (x, y, w, h) = _locate(small, patch)
        state = "kept" if score <= PRODUCT_KEPT else "restored" if score <= PRODUCT_NEAR else "changed"
        if state == "restored":
            # Back at full size: the window found, the master's own pixels scaled to it, the edge feathered.
            fx0, fy0 = round(x / k), round(y / k)
            fw, fh = max(1, round(w / k)), max(1, round(h / k))
            piece = crop.convert("RGB").resize((fw, fh), Image.LANCZOS)
            f = max(2, round(min(fw, fh) * 0.06))
            mask = Image.new("L", (fw, fh), 0)
            mask.paste(255, (f, f, max(f + 1, fw - f), max(f + 1, fh - f)))
            out.paste(piece, (fx0, fy0), mask.filter(ImageFilter.GaussianBlur(f / 2)))
        mine = {"state": state, "score": round(score, 1)}
        if worst is None or order[state] > order[worst["state"]]:
            worst = mine
    buf = io.BytesIO()
    out.save(buf, format="PNG")
    return buf.getvalue(), worst


# The size planner's scene words (features/art-director.clan, slice C): Claude writes what the picture shows at this
# shape; the relay wraps them in its fixed rules (they go after the template, and the template's own "No text, no
# letters, no logos." is said again last) and cuts every sentence that asks for type in the picture, as the director's
# A53 guard does for a frame (director.without_overlays). A scene that is only that is dropped.
SCENE_TYPE = re.compile(
    r"\b(?:text|texts|lettering|letters?|words?|headlines?|taglines?|slogans?|captions?|logos?|logotype|word ?marks?|"
    r"typograph\w*|fonts?|typefaces?|titles?|call to action|cta|legal|small print|copy ?lines?|brand ?names?|signage)\b"
    r"|[\"“”]", re.I)
SCENE_SENTENCE = re.compile(r"[^.!?]+[.!?]*")
SCENE_EXTEND = " In the new space: {scene}"
SCENE_REGENERATE = " At this shape: {scene}"
NO_TYPE = " No text, no letters, no logos."
PLACE_WORDS = {"top-left": "upper left", "top": "upper middle", "top-right": "upper right", "left": "left", "centre": "centre",
               "right": "right", "bottom-left": "lower left", "bottom": "lower middle", "bottom-right": "lower right"}
PRODUCT_PLACE = " Place the product in the {where} of the picture, about {pct}% of its height."


def scene_clause(scene: object) -> str:
    """The planner's scene words without any sentence that asks for type in the picture, one line, at most 600 chars.
    Empty when nothing usable is left."""
    if not isinstance(scene, str):
        return ""
    kept = [s.strip() for s in SCENE_SENTENCE.findall(" ".join(scene.replace("@", "").split())) if s.strip() and not SCENE_TYPE.search(s)]
    out = " ".join(kept)[:600].strip()
    if out and out[-1] not in ".!?":
        out += "."
    return out


def scene_words(rz: dict, model: str | None = None) -> str:
    """What a paid size adds to its fixed template from the planner: its scene words, where the product goes, and the
    no-type rule again last, in `model`'s own words when its card has them (no_type). Empty with no plan."""
    method = rz.get("method")
    scene = scene_clause(rz.get("scene"))
    out = (SCENE_EXTEND if method == "extend" else SCENE_REGENERATE).format(scene=scene) if scene else ""
    p = rz.get("product") if method == "regenerate" else None
    if isinstance(p, dict) and p.get("anchor") in PLACE_WORDS and isinstance(p.get("scale"), (int, float)):
        out += PRODUCT_PLACE.format(where=PLACE_WORDS[p["anchor"]], pct=round(min(1.0, max(0.05, float(p["scale"]))) * 100))
    return out + no_type(model) if out else ""



# The padded canvas Ideogram edits: at most this long and this many pixels (a data URI is at most 5 MB).
EXTEND_MAX_SIDE = 3072
EXTEND_MAX_PX = 4_200_000
# The mask reaches this far over the master's edge, so the seam is redrawn: a share of the master's shorter side,
# at least EXTEND_OVERLAP px (16 px left a hard seam on a 2048 px canvas, UAT round 1 IMG-9).
EXTEND_OVERLAP = 24
# UAT round 2 (IMG-9 partly): at 3.5% a 21:9 sky kept a hard vertical seam. 6% lets the model redraw more of the edge,
# and the landing blends the master back over that overlap on a ramp (feathered), never a hard paste.
EXTEND_OVERLAP_SHARE = 0.06
# The padding is seeded with the master's edge strip (EDGE_STRIP px) drawn outwards, softened (EXTEND_BLUR) and
# grained (EXTEND_GRAIN): the model continues a picture that already lines up with the edge, instead of keeping
# the flat whole-picture blur it was given before.
EDGE_STRIP = 12
EXTEND_BLUR = 10
EXTEND_GRAIN = 18
# The seed's grain follows the master's own texture near its edge (round 2: a starry sky came back as flat haze, the
# model keeping the soft seed): the edge's fine detail, measured, sets how much noise the bands carry, within these.
TEXTURE_STRIP = 48
GRAIN_MIN, GRAIN_MAX = 4.0, 36.0

# Stepped outpainting (UAT round 3, IMG-9 third round: one Ideogram fill of a 21:9 band left a hard vertical seam with
# the seed's speckle unpainted along it). An extend grows the picture in steps, each at most STEP_GROWTH of the side it
# pads, at most EXTEND_STEPS_MAX steps; its result is laid back on a ramp over the picture it grew from before the next
# step reads it. Round 4 (S1-1: 9:16 in three steps stacked four suns and ghost legs): the bands were seeded with a
# lightly blurred mirror of the picture, the model kept the mirrored shapes, and every later step mirrored the band
# it had just painted again. The bands are now seeded with a flat colour field taken from the edge strip alone
# (_field: no shape from the picture can reach the band), and an extend that needs more than EXTEND_STEPS_MAX steps
# is not an extend at all: the web offers Redraw at that shape, and the relay refuses it (extend_fits).
STEP_GROWTH = 0.35
EXTEND_STEPS_MAX = 3
# The field: the edge strip (FIELD_STRIP px deep) averaged to one line, blurred along the edge by FIELD_BLUR of its
# length beside the edge and by FIELD_FAR of it away from the edge, the one fading into the other over FIELD_FADE
# of the band.
FIELD_STRIP = 16
FIELD_BLUR = 0.08
FIELD_FAR = 0.3
FIELD_FADE = 0.6
# Round 5 (S2-C: a 21:9 sky kept a hard vertical seam at both edges of the picture): the near field, blurred by 8 % of
# the edge, was a few levels off the edge row by row (a streak of cloud is finer than that blur), and Ideogram kept the
# step. At the boundary the band is now the edge's own outermost EDGE_MATCH_DEPTH px, blurred only EDGE_MATCH_BLUR of
# its length (the tone of each row, no fine shape), fading into the near field over EDGE_MATCH_FADE of the band.
EDGE_MATCH_DEPTH = 2
EDGE_MATCH_BLUR = 0.004
EDGE_MATCH_FADE = 0.12
# On landing (feathered), the result's tone just outside the picture is matched to the picture's edge, row by row
# (blurred TONE_BLUR of the edge's length), the correction fading out over TONE_RAMP of the band (at least TONE_RAMP_MIN
# px): whatever step the model kept at the boundary is gone, and nothing of the picture's shapes is copied.
TONE_BLUR = 0.004
TONE_RAMP = 0.35
TONE_RAMP_MIN = 32


def steps_needed(mw: int, mh: int, aw: int, ah: int) -> int:
    """How many steps of at most STEP_GROWTH an extend of a mw x mh master to aw:ah needs, uncapped (1 for none)."""
    if mw <= 0 or mh <= 0 or aw <= 0 or ah <= 0:
        return 1
    grow = max((mh * aw) / (mw * ah), (mw * ah) / (mh * aw))
    if grow <= 1.0001:
        return 1
    return max(1, math.ceil(math.log(grow) / math.log(1 + STEP_GROWTH) - 1e-9))


def extend_fits(mw: int, mh: int, aw: int, ah: int) -> bool:
    """Whether an extend reaches aw:ah in at most EXTEND_STEPS_MAX steps of STEP_GROWTH (16:9 to 21:9, 1:1 or 4:5 do;
    16:9 to 9:16 does not: redraw it instead)."""
    return steps_needed(mw, mh, aw, ah) <= EXTEND_STEPS_MAX


def step_count(mw: int, mh: int, aw: int, ah: int) -> int:
    """How many Ideogram calls an extend of a mw x mh master to aw:ah takes (1 to EXTEND_STEPS_MAX): the growth along
    the padded side, in steps of at most STEP_GROWTH. The same from any plate size (only the shapes count)."""
    return min(EXTEND_STEPS_MAX, steps_needed(mw, mh, aw, ah))


def step_plans(plan: dict, steps: int | None = None) -> list[dict]:
    """The canvases of a stepped extend that ends on `plan` (pad_plan's): one per step, each {canvas, at, step,
    steps}, `at` being where the step's input (the master, scaled, for the first; the step before's canvas after)
    sits on its canvas. Each side grows in the same proportion at every step, geometrically, so every band is
    about the same share of the picture it continues."""
    cw, ch = plan["canvas"]["w"], plan["canvas"]["h"]
    at = plan["at"]
    w0, h0 = at["w"], at["h"]
    left, top = at["x"], at["y"]
    right, bottom = cw - at["x"] - w0, ch - at["y"] - h0
    if steps is None:
        grow = max(cw / w0, ch / h0)
        steps = 1 if grow <= 1.0001 else max(1, min(EXTEND_STEPS_MAX, math.ceil(math.log(grow) / math.log(1 + STEP_GROWTH) - 1e-9)))
    steps = max(1, steps)

    def share(k: int, total_w: int, base: int, pad: int) -> int:
        if k >= steps:
            return pad
        if total_w <= base:
            return 0
        target = base * (total_w / base) ** (k / steps)
        return _half_up(pad * (target - base) / (total_w - base))

    out, prev = [], (0, 0, w0, h0)  # (left, top, w, h) of the step before, in its own canvas
    for k in range(1, steps + 1):
        lk, rk = share(k, cw, w0, left), share(k, cw, w0, right)
        tk, bk = share(k, ch, h0, top), share(k, ch, h0, bottom)
        cwk, chk = w0 + lk + rk, h0 + tk + bk
        pl, pt, pw, ph = prev
        out.append({"canvas": {"w": cwk, "h": chk}, "scale": plan.get("scale", 1.0), "step": k, "steps": steps,
                    "at": {"x": lk - pl, "y": tk - pt, "w": pw, "h": ph}})
        prev = (lk, tk, cwk, chk)
    return out


def _line(img, box, along_x: bool):
    """The strip at `box` averaged across its depth to one line (1 px high when it runs along x, else 1 px wide)."""
    from PIL import Image
    strip = img.crop(box)
    return strip.resize((strip.width, 1) if along_x else (1, strip.height), Image.BOX)


def _soft(line, along_x: bool, r: float):
    """One edge line blurred along its length by radius r, its ends held (the line's end colours padded on first)."""
    from PIL import ImageFilter, ImageOps
    n = line.width if along_x else line.height
    pad = int(r * 3) + 1
    if along_x:
        big = ImageOps.expand(line, border=(pad, 0, pad, 0))
        big.paste(line.crop((0, 0, 1, 1)).resize((pad, 1)), (0, 0))
        big.paste(line.crop((n - 1, 0, n, 1)).resize((pad, 1)), (pad + n, 0))
        return big.resize((big.width, 9)).filter(ImageFilter.GaussianBlur(r)).crop((pad, 4, pad + n, 5))
    big = ImageOps.expand(line, border=(0, pad, 0, pad))
    big.paste(line.crop((0, 0, 1, 1)).resize((1, pad)), (0, 0))
    big.paste(line.crop((0, n - 1, 1, n)).resize((1, pad)), (0, pad + n))
    return big.resize((9, big.height)).filter(ImageFilter.GaussianBlur(r)).crop((4, pad, 5, pad + n))


def _ramp_mask(size: tuple[int, int], along_x: bool, depth: int, fade: int, edge_first: bool):
    """A mask across a band: 0 at the edge, 255 from `fade` px away (the band's far side when not edge_first)."""
    from PIL import Image
    fade = max(1, fade)
    ramp = [min(255, int(255 * i / fade)) for i in range(depth)]
    if not edge_first:
        ramp = ramp[::-1]
    mask = Image.new("L", (1, depth) if along_x else (depth, 1))
    mask.putdata(ramp)
    return mask.resize(size)


def _band(line, size: tuple[int, int], along_x: bool, edge_first: bool, edge=None):
    """A band of `size` from one edge line: at the boundary, the edge's own outermost line (`edge`), barely blurred, so
    each row meets the picture in its own tone (round 5, S2-C), fading over EDGE_MATCH_FADE into the line blurred along
    the edge (FIELD_BLUR of its length: the light and the horizon's colours, no shape); away from it, the line blurred
    far more (FIELD_FAR: only the broad gradient, sky to ground), over FIELD_FADE of the band. Drawn straight across
    the band, so nothing repeats."""
    from PIL import Image
    n = line.width if along_x else line.height
    near = _soft(line, along_x, max(2.0, n * FIELD_BLUR))
    far = _soft(line, along_x, max(4.0, n * FIELD_FAR))
    depth = size[1] if along_x else size[0]
    near_band = near.resize(size, Image.BILINEAR)
    if edge is not None:
        exact = _soft(edge, along_x, max(1.0, n * EDGE_MATCH_BLUR)).resize(size, Image.BILINEAR)
        near_band = Image.composite(near_band, exact, _ramp_mask(size, along_x, depth, int(round(depth * EDGE_MATCH_FADE)), edge_first))
    mask = _ramp_mask(size, along_x, depth, int(round(depth * FIELD_FADE)), edge_first)
    return Image.composite(far.resize(size, Image.BILINEAR), near_band, mask)


def _field(base, cw: int, ch: int, x: int, y: int):
    """The canvas with `base` at (x, y) and each band a flat colour field from the edge beside it (_band): the left and
    right bands first, from the base's side strips; then the top and bottom over the whole width, from that row's
    strips. Nothing of the picture but its edge colours reaches a band, so the model has no shape to keep, and a
    later step never copies the band an earlier one painted (round 4, S1-1)."""
    from PIL import Image
    w, h = base.size
    kx, ky = max(1, min(FIELD_STRIP, w)), max(1, min(FIELD_STRIP, h))
    ex, ey = max(1, min(EDGE_MATCH_DEPTH, w)), max(1, min(EDGE_MATCH_DEPTH, h))
    row = Image.new("RGB", (cw, h))
    row.paste(base, (x, 0))
    if x > 0:
        row.paste(_band(_line(base, (0, 0, kx, h), False), (x, h), False, edge_first=False,
                        edge=_line(base, (0, 0, ex, h), False)), (0, 0))
    if x + w < cw:
        row.paste(_band(_line(base, (w - kx, 0, w, h), False), (cw - x - w, h), False, edge_first=True,
                        edge=_line(base, (w - ex, 0, w, h), False)), (x + w, 0))
    out = Image.new("RGB", (cw, ch))
    out.paste(row, (0, y))
    if y > 0:
        out.paste(_band(_line(row, (0, 0, cw, ky), True), (cw, y), True, edge_first=False,
                        edge=_line(row, (0, 0, cw, ey), True)), (0, 0))
    if y + h < ch:
        out.paste(_band(_line(row, (0, h - ky, cw, h), True), (cw, ch - y - h), True, edge_first=True,
                        edge=_line(row, (0, h - ey, cw, h), True)), (0, y + h))
    return out


def padded_step(data: bytes, plan: dict) -> tuple[bytes, bytes]:
    """One step's canvas (JPEG) and mask (PNG, white = change): the step's input at plan['at'] (resized to it when it
    is the master), its bands seeded with a flat colour field from its edges (_field), and the mask white over the
    bands and overlap_px over the input's padded edges. No grain (round 3: its speckle stayed in the sky)."""
    from PIL import Image
    img = Image.open(io.BytesIO(data))
    img.load()
    rgb = img.convert("RGB")
    cw, ch = plan["canvas"]["w"], plan["canvas"]["h"]
    at = plan["at"]
    base = rgb.resize((at["w"], at["h"]), Image.LANCZOS) if rgb.size != (at["w"], at["h"]) else rgb
    seed = _field(base, cw, ch, at["x"], at["y"])
    mask = Image.new("L", (cw, ch), 255)
    o = overlap_px(plan)
    x0 = at["x"] + (o if at["x"] > 0 else 0)
    y0 = at["y"] + (o if at["y"] > 0 else 0)
    x1 = at["x"] + at["w"] - (o if at["x"] + at["w"] < cw else 0)
    y1 = at["y"] + at["h"] - (o if at["y"] + at["h"] < ch else 0)
    if x1 > x0 and y1 > y0:
        mask.paste(0, (x0, y0, x1, y1))
    b1, b2 = io.BytesIO(), io.BytesIO()
    seed.save(b1, format="JPEG", quality=92)
    mask.save(b2, format="PNG")
    return b1.getvalue(), b2.getvalue()


# Magnific's limits (Runway OpenAPI 2024-11-06, POST /v1/image_upscale): each input side 300-8000 px,
# the output at most 25,300,000 pixels. Export at full size picks x4, or x8 for the largest print sizes.
UPSCALE_MIN_IN = 300
UPSCALE_MAX_IN = 8000
UPSCALE_MAX_OUT_PX = 25_300_000
DELIVERY_SCALES = (4, 8)


def safe_fracs(safe: Optional[dict], delivery: Optional[dict] = None) -> tuple[float, float, float, float]:
    """The safe area as (left, top, right, bottom) shares of the size. % and px are exact; mm needs the
    format's physical size, which only the web has (it sends the crop), so mm counts as no inset here."""
    if not safe:
        return 0.0, 0.0, 0.0, 0.0
    unit = safe.get("unit")
    w = (delivery or {}).get("width") or 0
    h = (delivery or {}).get("height") or 0
    if safe.get("type") == "insets":
        if unit == "%":
            return safe["left"] / 100, safe["top"] / 100, safe["right"] / 100, safe["bottom"] / 100
        if unit == "px" and w and h:
            return safe["left"] / w, safe["top"] / h, safe["right"] / w, safe["bottom"] / h
        return 0.0, 0.0, 0.0, 0.0
    if safe.get("type") == "box":
        if unit == "%":
            sx, sy = (1 - safe["width"] / 100) / 2, (1 - safe["height"] / 100) / 2
        elif unit == "px" and w and h:
            sx, sy = (1 - safe["width"] / w) / 2, (1 - safe["height"] / h) / 2
        else:
            return 0.0, 0.0, 0.0, 0.0
        sx, sy = max(0.0, sx), max(0.0, sy)
        return sx, sy, sx, sy
    return 0.0, 0.0, 0.0, 0.0


def _place(lo: float, hi: float, size: float, total: float, a: float, b: float) -> tuple[float, bool]:
    """Where a crop of `size` starts along one axis of `total`, so [lo, hi] (the protected span) sits
    inside the safe span [start + a*size, start + b*size]; and whether it does."""
    ideal = (lo + hi) / 2 - (a + b) / 2 * size
    first = hi - b * size   # the earliest start that keeps hi inside
    last = lo - a * size    # the latest start that keeps lo inside
    room = max(0.0, total - size)
    if first <= last + 1e-9:
        start = min(max(ideal, first), last)
        start = min(max(start, 0.0), room)
        fits = start >= first - 1e-6 and start <= last + 1e-6
        return start, fits
    return min(max(ideal, 0.0), room), False


def crop_box(mw: int, mh: int, aw: int, ah: int, protect: list[dict] | None = None,
             fracs: tuple[float, float, float, float] = (0.0, 0.0, 0.0, 0.0)) -> tuple[dict, bool]:
    """The crop of shape aw:ah in a mw x mh master, in master pixels, and whether every protected box is
    inside the safe area. With no protected box it is the centre crop (and fits)."""
    if mw * ah > mh * aw:  # the master is wider: keep its height
        cw, ch = min(mw, max(1, _half_up(mh * aw / ah))), mh
    else:
        cw, ch = mw, min(mh, max(1, _half_up(mw * ah / aw)))
    boxes = [b for b in (protect or []) if b.get("w", 0) > 0 and b.get("h", 0) > 0]
    if not boxes:
        return {"x": (mw - cw) // 2, "y": (mh - ch) // 2, "w": cw, "h": ch}, True
    x0 = min(b["x"] for b in boxes)
    y0 = min(b["y"] for b in boxes)
    x1 = max(b["x"] + b["w"] for b in boxes)
    y1 = max(b["y"] + b["h"] for b in boxes)
    left, top, right, bottom = fracs
    x, fx = _place(x0, x1, cw, mw, left, 1 - right)
    y, fy = _place(y0, y1, ch, mh, top, 1 - bottom)
    return {"x": _half_up(x), "y": _half_up(y), "w": cw, "h": ch}, fx and fy


def preview_size(delivery: dict, max_px: int | None = None) -> tuple[int, int]:
    """The delivery shape, at most max_px on its longest side and never larger than the delivery."""
    w, h = int(delivery["width"]), int(delivery["height"])
    cap = max_px or PREVIEW_MAX_PX
    s = min(1.0, cap / max(w, h))
    return max(1, _half_up(w * s)), max(1, _half_up(h * s))


def scaled(box: dict, sx: float, sy: float, w: int, h: int) -> tuple[int, int, int, int]:
    """A master-pixel box in the picture's own pixels (it may have been fitted for sending), clamped."""
    left = max(0, min(w - 1, math.floor(box["x"] * sx)))
    top = max(0, min(h - 1, math.floor(box["y"] * sy)))
    right = max(left + 1, min(w, math.ceil((box["x"] + box["w"]) * sx)))
    bottom = max(top + 1, min(h, math.ceil((box["y"] + box["h"]) * sy)))
    return left, top, right, bottom


def render(data: bytes, master_size: dict, crop: dict, out: tuple[int, int], layers: list[dict] | None = None,
           fetch: Optional[Callable[[str], bytes]] = None) -> tuple[bytes, bytes, int]:
    """The size as PNGs: the crop of the picture scaled to `out` (the clean plate), and the same with
    the type layers drawn over it. Returns (plate, typed, how many layers were drawn)."""
    from PIL import Image
    img = Image.open(io.BytesIO(data))
    img.load()
    rgb = img.convert("RGB")
    sx, sy = rgb.width / master_size["w"], rgb.height / master_size["h"]
    piece = rgb.crop(scaled(crop, sx, sy, rgb.width, rgb.height)).resize(out, Image.LANCZOS)
    plate = io.BytesIO()
    piece.save(plate, format="PNG", optimize=False)
    drawn = 0
    if layers:
        import typeset
        drawn = typeset.draw(piece, layers, fetch)
    buf = io.BytesIO()
    piece.save(buf, format="PNG", optimize=False)
    return plate.getvalue(), buf.getvalue(), drawn

def shape_words(w: int, h: int) -> str:
    """The size's shape in words for the regenerate prompt ("tall 9:16", "wide 4:1")."""
    g = math.gcd(int(w), int(h)) or 1
    a, b = int(w) // g, int(h) // g
    ratio = f"{a}:{b}" if max(a, b) <= 32 else f"{w / h:.2f}:1" if w >= h else f"1:{h / w:.2f}"
    r = w / h
    kind = "very wide" if r >= 2.5 else "wide" if r >= 1.2 else "square" if r > 0.84 else "tall" if r > 0.4 else "very tall"
    return f"{kind} {ratio}"


def pad_plan(mw: int, mh: int, aw: int, ah: int, protect: list[dict] | None = None,
             fracs: tuple[float, float, float, float] = (0.0, 0.0, 0.0, 0.0)) -> dict:
    """Where the master sits on the canvas an extend fills: the canvas of shape aw:ah round the master at
    its own pixels (scaled down only to stay under EXTEND_MAX_SIDE and EXTEND_MAX_PX), the master placed
    along the padded side so the protected boxes sit in the middle of the safe area, else centred.
    {canvas: {w, h}, scale, at: {x, y, w, h}} in canvas pixels."""
    if mw * ah > mh * aw:  # the master is wider than the size: pad above and below
        cw, ch = mw, max(mh, _half_up(mw * ah / aw))
    else:
        cw, ch = max(mw, _half_up(mh * aw / ah)), mh
    s = min(1.0, EXTEND_MAX_SIDE / max(cw, ch), math.sqrt(EXTEND_MAX_PX / (cw * ch)))
    cw, ch = max(1, _half_up(cw * s)), max(1, _half_up(ch * s))
    w, h = min(cw, max(1, _half_up(mw * s))), min(ch, max(1, _half_up(mh * s)))
    boxes = [b for b in (protect or []) if b.get("w", 0) > 0 and b.get("h", 0) > 0]
    left, top, right, bottom = fracs

    def along(room: int, total: int, lo: float, hi: float, a: float, b: float) -> int:
        if room <= 0:
            return 0
        if not boxes:
            return room // 2
        ideal = (a + (1 - a - b) / 2) * total - (lo + hi) / 2 * s
        return int(min(max(_half_up(ideal), 0), room))

    x0 = min((b["x"] for b in boxes), default=0)
    x1 = max((b["x"] + b["w"] for b in boxes), default=mw)
    y0 = min((b["y"] for b in boxes), default=0)
    y1 = max((b["y"] + b["h"] for b in boxes), default=mh)
    x = along(cw - w, cw, x0, x1, left, right)
    y = along(ch - h, ch, y0, y1, top, bottom)
    return {"canvas": {"w": cw, "h": ch}, "scale": s, "at": {"x": x, "y": y, "w": w, "h": h}}


def _smeared(master, cw: int, ch: int, x: int, y: int):
    """The canvas with the master at (x, y) and its outermost pixels drawn outwards over the rest: each side's
    padding is the master's edge strip (EDGE_STRIP px) stretched across it, rows first, then columns over the
    whole width, so the horizon, the ground and the light run on to the canvas edge without copying anything in
    the picture (a mirror put a second person in the bands)."""
    from PIL import Image
    w, h = master.size
    k = min(EDGE_STRIP, w, h)

    def across(strip, size):  # the strip averaged to one line (a stray dark edge column never streaks), drawn out
        line = strip.resize((1, strip.height) if size[1] == strip.height else (strip.width, 1), Image.BOX)
        return line.resize(size, Image.BILINEAR)

    row = Image.new("RGB", (cw, h))
    row.paste(master, (x, 0))
    if x > 0:
        row.paste(across(master.crop((0, 0, k, h)), (x, h)), (0, 0))
    if x + w < cw:
        row.paste(across(master.crop((w - k, 0, w, h)), (cw - x - w, h)), (x + w, 0))
    out = Image.new("RGB", (cw, ch))
    out.paste(row, (0, y))
    if y > 0:
        out.paste(across(row.crop((0, 0, cw, k)), (cw, y)), (0, 0))
    if y + h < ch:
        out.paste(across(row.crop((0, h - k, cw, h)), (cw, ch - y - h)), (0, y + h))
    return out


def edge_texture(master, plan: dict) -> float:
    """How much fine detail the master has along the sides the extend pads (its high-pass spread, 0-255 scale)."""
    from PIL import ImageChops, ImageFilter, ImageStat
    w, h = master.size
    cw, ch = plan["canvas"]["w"], plan["canvas"]["h"]
    at = plan["at"]
    k = max(1, min(TEXTURE_STRIP, w // 4, h // 4))
    strips = []
    if at["x"] > 0 or at["x"] + at["w"] < cw:
        strips += [master.crop((0, 0, k, h)), master.crop((w - k, 0, w, h))]
    if at["y"] > 0 or at["y"] + at["h"] < ch:
        strips += [master.crop((0, 0, w, k)), master.crop((0, h - k, w, h))]
    if not strips:
        return GRAIN_MIN
    spread = []
    for strip in strips:
        grey = strip.convert("L")
        detail = ImageChops.difference(grey, grey.filter(ImageFilter.GaussianBlur(2)))
        spread.append(ImageStat.Stat(detail).rms[0])
    return max(spread)


def _grained(seed, texture: float):
    """The seed with grain as strong as the master's edge detail (GRAIN_MIN..GRAIN_MAX), centred so the tone holds."""
    from PIL import Image, ImageChops
    sigma = max(GRAIN_MIN, min(GRAIN_MAX, texture * 2))
    noise = Image.effect_noise(seed.size, sigma).convert("RGB")
    lifted = ImageChops.add(seed, noise, scale=1.0, offset=-128)
    return lifted


def feathered(result: bytes, master_data: bytes, plan: dict) -> bytes:
    """An extend's result with the master laid back over it on a ramp (IMG-9): its own pixels inside, the model's
    in the bands, and across the overlap the one fading into the other, so no hard seam is left where the mask
    ended. The result is scaled to the canvas it was made on (a model may return another size), as PNG."""
    from PIL import Image, ImageChops
    out = Image.open(io.BytesIO(result))
    out.load()
    out = out.convert("RGB")
    cw, ch = plan["canvas"]["w"], plan["canvas"]["h"]
    if out.size != (cw, ch):
        out = out.resize((cw, ch), Image.LANCZOS)
    src = Image.open(io.BytesIO(master_data))
    src.load()
    at = plan["at"]
    master = src.convert("RGB").resize((at["w"], at["h"]), Image.LANCZOS)
    o = overlap_px(plan)
    w, h = at["w"], at["h"]
    alpha = Image.new("L", (w, h), 255)
    o = max(1, min(o, w // 2, h // 2))
    up = [int(255 * i / o) for i in range(o)]  # 0 at the master's edge, rising to whole o px inside
    across = Image.new("L", (o, 1))
    across.putdata(up)
    down = Image.new("L", (1, o))
    down.putdata(up)
    sides = {  # side: (its ramp, where it goes), only where the canvas was padded
        "left": (at["x"] > 0, across.resize((o, h)), (0, 0)),
        "right": (at["x"] + w < cw, across.transpose(Image.FLIP_LEFT_RIGHT).resize((o, h)), (w - o, 0)),
        "top": (at["y"] > 0, down.resize((w, o)), (0, 0)),
        "bottom": (at["y"] + h < ch, down.transpose(Image.FLIP_TOP_BOTTOM).resize((w, o)), (0, h - o)),
    }
    for padded_side, ramp, (x, y) in sides.values():
        if padded_side:
            box = (x, y, x + ramp.width, y + ramp.height)
            alpha.paste(ImageChops.darker(alpha.crop(box), ramp), box)
    out = _tone_matched(out, master, plan, o)
    out.paste(master, (at["x"], at["y"]), alpha)
    b = io.BytesIO()
    out.save(b, format="PNG")
    return b.getvalue()


def _tone_matched(out, master, plan: dict, o: int):
    """The result with its tone matched to the picture's edge at each padded side (round 5, S2-C: Ideogram kept the
    seed's step at the boundary). Per row (or column), the picture's outermost line minus the result's line just
    outside it, both blurred TONE_BLUR of the edge, is added to the band, whole at the boundary and fading to nothing
    TONE_RAMP of the band out; and the same from the result's line just inside, over the whole overlap, where the
    picture is ramped back in. Only the tone moves; the model's shapes stay, and no shape of the picture is copied out."""
    from PIL import Image, ImageChops
    cw, ch = out.size
    at = plan["at"]
    x, y, w, h = at["x"], at["y"], at["w"], at["h"]
    k = EDGE_MATCH_DEPTH

    def line(img, box, along_x: bool):
        return _line(img, box, along_x)

    def fix(box, pic_line, res_line, along_x: bool, from_start: bool | None):
        """Add (picture - result) to out over box, whole at its boundary side (start when from_start), fading out;
        whole over all of it when from_start is None (the overlap, where the picture is ramped back in)."""
        size = (box[2] - box[0], box[3] - box[1])
        if size[0] <= 0 or size[1] <= 0:
            return
        n = pic_line.width if along_x else pic_line.height
        r = max(1.0, n * TONE_BLUR)
        pic, res = _soft(pic_line, along_x, r), _soft(res_line, along_x, r)
        up = ImageChops.subtract(pic, res).resize(size, Image.BILINEAR)  # where the picture is lighter (clipped at 0)
        down = ImageChops.subtract(res, pic).resize(size, Image.BILINEAR)  # where it is darker
        moved = ImageChops.subtract(ImageChops.add(out.crop(box), up), down)
        if from_start is None:
            out.paste(moved, box)
            return
        depth = size[1] if along_x else size[0]
        out.paste(moved, box, _ramp_mask(size, along_x, depth, depth, edge_first=from_start).point(lambda v: 255 - v))

    def side(band_box, in_box, pic, outside, inside, along_x: bool, band_first: bool):
        fix(band_box, pic, outside, along_x, from_start=not band_first)
        fix(in_box, pic, inside, along_x, from_start=None)

    if x > 0:
        d = min(x, max(TONE_RAMP_MIN, int(round(x * TONE_RAMP))))
        side((x - d, y, x, y + h), (x, y, x + o, y + h), line(master, (0, 0, k, h), False),
             line(out, (x - k, y, x, y + h), False), line(out, (x, y, x + k, y + h), False), False, band_first=True)
    if x + w < cw:
        d = min(cw - x - w, max(TONE_RAMP_MIN, int(round((cw - x - w) * TONE_RAMP))))
        side((x + w, y, x + w + d, y + h), (x + w - o, y, x + w, y + h), line(master, (w - k, 0, w, h), False),
             line(out, (x + w, y, x + w + k, y + h), False), line(out, (x + w - k, y, x + w, y + h), False), False,
             band_first=False)
    if y > 0:
        d = min(y, max(TONE_RAMP_MIN, int(round(y * TONE_RAMP))))
        side((x, y - d, x + w, y), (x, y, x + w, y + o), line(master, (0, 0, w, k), True),
             line(out, (x, y - k, x + w, y), True), line(out, (x, y, x + w, y + k), True), True, band_first=True)
    if y + h < ch:
        d = min(ch - y - h, max(TONE_RAMP_MIN, int(round((ch - y - h) * TONE_RAMP))))
        side((x, y + h, x + w, y + h + d), (x, y + h - o, x + w, y + h), line(master, (0, h - k, w, h), True),
             line(out, (x, y + h, x + w, y + h + k), True), line(out, (x, y + h - k, x + w, y + h), True), True,
             band_first=False)
    return out


def overlap_px(plan: dict) -> int:
    """How far the mask reaches over the master's edge (EXTEND_OVERLAP, EXTEND_OVERLAP_SHARE)."""
    at = plan["at"]
    return max(EXTEND_OVERLAP, int(round(min(at["w"], at["h"]) * EXTEND_OVERLAP_SHARE)))


def padded(data: bytes, plan: dict) -> tuple[bytes, bytes]:
    """The canvas an extend sends (JPEG): the master at plan['at'], its edges drawn outwards over the
    padding, softened and grained (_smeared, EXTEND_BLUR, EXTEND_GRAIN); and our mask (PNG, white = change):
    white everywhere but the master, less overlap_px over its edge."""
    from PIL import Image, ImageFilter
    img = Image.open(io.BytesIO(data))
    img.load()
    rgb = img.convert("RGB")
    cw, ch = plan["canvas"]["w"], plan["canvas"]["h"]
    at = plan["at"]
    master = rgb.resize((at["w"], at["h"]), Image.LANCZOS) if rgb.size != (at["w"], at["h"]) else rgb
    seed = _smeared(master, cw, ch, at["x"], at["y"]).filter(ImageFilter.GaussianBlur(EXTEND_BLUR))
    seed = _grained(seed, edge_texture(master, plan))
    bg = seed.copy()
    bg.paste(master, (at["x"], at["y"]))
    mask = Image.new("L", (cw, ch), 255)
    o = overlap_px(plan)
    # Where the master meets the canvas edge there is nothing to blend: keep it to the edge.
    x0 = at["x"] + (o if at["x"] > 0 else 0)
    y0 = at["y"] + (o if at["y"] > 0 else 0)
    x1 = at["x"] + at["w"] - (o if at["x"] + at["w"] < cw else 0)
    y1 = at["y"] + at["h"] - (o if at["y"] + at["h"] < ch else 0)
    if x1 > x0 and y1 > y0:
        mask.paste(0, (x0, y0, x1, y1))
    b1, b2 = io.BytesIO(), io.BytesIO()
    bg.save(b1, format="JPEG", quality=90)
    mask.save(b2, format="PNG")
    return b1.getvalue(), b2.getvalue()


def finish(data: bytes, aspect: tuple[int, int], out: tuple[int, int], layers: list[dict] | None = None,
           fetch: Optional[Callable[[str], bytes]] = None) -> tuple[bytes, bytes, tuple[int, int], int]:
    """A paid method's picture as the size: centre-cropped to the exact shape (Gemini returns sizes a
    little off its ratio; an extend's canvas is rounded), scaled to `out`. Returns (the clean plate PNG,
    the PNG with the type layers drawn, the provider's own size, how many layers were drawn)."""
    from PIL import Image
    img = Image.open(io.BytesIO(data))
    img.load()
    rgb = img.convert("RGB")
    box, _ = crop_box(rgb.width, rgb.height, aspect[0], aspect[1])
    piece = rgb.crop((box["x"], box["y"], box["x"] + box["w"], box["y"] + box["h"])).resize(out, Image.LANCZOS)
    plate = io.BytesIO()
    piece.save(plate, format="PNG", optimize=False)
    drawn = 0
    if layers:
        import typeset
        drawn = typeset.draw(piece, layers, fetch)
    typed = io.BytesIO()
    piece.save(typed, format="PNG", optimize=False)
    return plate.getvalue(), typed.getvalue(), rgb.size, drawn


def layout_render(data: bytes, master_size: dict, crop: dict, out: tuple[int, int], panel: dict,
                  background: str | None, layers: list[dict] | None = None,
                  fetch: Optional[Callable[[str], bytes]] = None) -> tuple[bytes, bytes, int]:
    """layout: the brand colour field at `out`, the crop of the picture in `panel` (0-1 of the size),
    the type layers over it. Returns (the plate PNG, the PNG with the layers, how many were drawn)."""
    from PIL import Image
    import typeset
    img = Image.open(io.BytesIO(data))
    img.load()
    rgb = img.convert("RGB")
    field = Image.new("RGB", out, typeset._hex(background, (17, 17, 17)))
    px = (_half_up(panel["x"] * out[0]), _half_up(panel["y"] * out[1]))
    pw = max(1, min(out[0] - px[0], _half_up(panel["w"] * out[0])))
    ph = max(1, min(out[1] - px[1], _half_up(panel["h"] * out[1])))
    sx, sy = rgb.width / master_size["w"], rgb.height / master_size["h"]
    piece = rgb.crop(scaled(crop, sx, sy, rgb.width, rgb.height)).resize((pw, ph), Image.LANCZOS)
    field.paste(piece, px)
    plate = io.BytesIO()
    field.save(plate, format="PNG", optimize=False)
    drawn = typeset.draw(field, layers, fetch) if layers else 0
    typed = io.BytesIO()
    field.save(typed, format="PNG", optimize=False)
    return plate.getvalue(), typed.getvalue(), drawn


def delivery_input(plate: tuple[int, int], delivery: tuple[int, int], k: int) -> tuple[int, int]:
    """The size the plate goes to Magnific at for scale k: no larger than it is, no larger than the
    delivery needs (the output just covers it), and small enough that the output stays under 25.3 MP."""
    w, h = plate
    s = min(1.0, max(delivery[0] / (k * w), delivery[1] / (k * h)))
    s = min(s, math.sqrt(UPSCALE_MAX_OUT_PX / (k * k * w * h)))
    return max(1, math.floor(w * s)), max(1, math.floor(h * s))


def delivery_scale(plate: tuple[int, int], delivery: tuple[int, int]) -> Optional[int]:
    """The Magnific scale Export at full size uses for a plate: x4 when it reaches the delivery size, else
    x8; when neither does (a delivery over 25.3 MP, the 96-sheet), the one with the larger output. None
    when no upscale is needed (the plate is the delivery size) or Magnific cannot take it (a side under
    300 or over 8000 px)."""
    w, h = plate
    if w >= delivery[0] and h >= delivery[1]:
        return None
    best, area = None, 0
    for k in DELIVERY_SCALES:
        iw, ih = delivery_input(plate, delivery, k)
        if min(iw, ih) < UPSCALE_MIN_IN or max(iw, ih) > UPSCALE_MAX_IN:
            continue
        if iw * k >= delivery[0] and ih * k >= delivery[1]:
            return k
        if iw * ih * k * k > area:
            best, area = k, iw * ih * k * k
    return best


def deliver(data: bytes, delivery: tuple[int, int], layers: list[dict] | None = None,
            fetch: Optional[Callable[[str], bytes]] = None, print_spec: dict | None = None,
            title: str = "") -> tuple[bytes, int, dict | None]:
    """An upscaled plate as the delivery file: scaled to exactly the delivery size (Magnific's output is
    at least as large, or as large as its 25.3 MP allows), the type layers drawn at that size, saved as a PNG with
    an sRGB profile. With a print spec (the job's input.print, features/print-ready-48-sheet.clan) the PNG also carries
    its dpi, and the print package is made from the same picture: a PNG master and a CMYK PDF with the bleed
    (printfile.package). Returns (the PNG, how many layers were drawn, the package or None)."""
    from PIL import Image
    import printfile
    img = Image.open(io.BytesIO(data))
    img.load()
    rgb = img.convert("RGB")
    box, _ = crop_box(rgb.width, rgb.height, delivery[0], delivery[1])
    full = rgb.crop((box["x"], box["y"], box["x"] + box["w"], box["y"] + box["h"]))
    if full.size != delivery:
        full = full.resize(delivery, Image.LANCZOS)
    drawn = 0
    if layers:
        import typeset
        drawn = typeset.draw(full, layers, fetch)
    dpi = int(print_spec["dpi"]) if print_spec else None
    out = printfile.png(full, dpi)
    package = printfile.package(full, print_spec, title) if print_spec else None
    return out, drawn, package
