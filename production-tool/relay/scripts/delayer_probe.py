#!/usr/bin/env python3
"""Delayering slice 0: the probe (features/delayering.clan, owner's yes 2026-12-06, cap $1.50).

Three Runway layer splits on two designed posters, by script against the API, never the live relay:

  A  seedream5.5_layers    at 1k, maxImages 5, automatic (no words)   holds 11 credits
  B  seedream5.5_layers    at 2k, maxImages 13, with words            holds 53 credits (the default)
  C  seedream5_pro_layers  at 2k on poster A, automatic               holds 85 credits

149 credits ($1.49) if every hold settled in full, so the three fit the cap whatever comes back. The cap is
still enforced before each submit from the holds and the settled costs: a call whose hold would pass it is
not sent. A moderated or failed task is never resubmitted.

The posters: the repo has no finished designed poster (only photos and flat drawings), so `posters`
composes two from repo fixtures: the Lumen Gate demo photos (engine/deck/tests/fixtures/lumen_gate),
the Kestrel Oat brand words (app/uat/fixtures/kestrel-shelf.png) and the relay's Archivo faces. Each has a
headline, a logo, a product, a call to action and small print, laid out as an agency's 4:5 social poster.

    uv run --frozen --python 3.12 python scripts/delayer_probe.py posters --out DIR
    uv run --frozen --python 3.12 python scripts/delayer_probe.py run --out DIR --live

`run` without --live prints the plan and the holds and sends nothing. The key comes from RUNWAY_API_KEY
(or RUNWAYML_API_SECRET), else ~/.config/napkin/runway.key, as size_plan_try.py --make finds it; it is
never printed. Each task's raw JSON (URLs without their query) and every returned PNG land in DIR, with
summary.json: per layer its pixel size, mode, alpha bounds against the model's box, and the timings.
"""

from __future__ import annotations

import argparse
import io
import json
import math
import os
import sys
import time
from pathlib import Path
from typing import Callable, Optional

import httpx
from PIL import Image, ImageDraw, ImageFilter, ImageFont

HERE = Path(__file__).resolve().parent
RELAY = HERE.parent
REPO = RELAY.parents[1]
for _p in (RELAY, HERE):
    if str(_p) not in sys.path:
        sys.path.insert(0, str(_p))

KEY_FILE = Path.home() / ".config" / "napkin" / "runway.key"
BASE_URL = "https://api.dev.runwayml.com"
VERSION = "2024-11-06"
USD_PER_CREDIT = 0.01
CAP_USD = 1.50
POLL_S = 5.0
TIMEOUT_S = 600

FONTS = RELAY / "fonts"
LUMEN = REPO / "engine" / "deck" / "tests" / "fixtures" / "lumen_gate" / "stages" / "images"
JUG = LUMEN / "j_c86c076f66141935.jpg"      # a glass jug of water on a table by an open window
KITCHEN = LUMEN / "j_375fcd815c8fdf2e.jpg"  # a family kitchen at dinner

CALLS = (
    {"id": "A", "poster": "lumen-gate", "model": "seedream5.5_layers", "resolution": "1k", "maxImages": 5},
    {"id": "B", "poster": "kestrel-oat", "model": "seedream5.5_layers", "resolution": "2k", "maxImages": 13,
     "promptText": "the oat milk carton, the headline, the logo, the button, the small print"},
    {"id": "C", "poster": "lumen-gate", "model": "seedream5_pro_layers", "resolution": "2k"},
)

# Runway's pricing page (docs.dev.runwayml.com/guides/pricing.md, read 2026-12-06): credits per returned
# image by resolution, a source charge, and the most images a task can return (its hold).
PRICE = {
    "seedream5.5_layers": {"1k": 2, "1.5k": 2, "2k": 4, "auto": 4, "source": 0.8, "max_images": 100},
    "seedream5_pro_layers": {"1k": 3, "1.5k": 3, "2k": 5, "auto": 5, "source": 0.0, "max_images": 17},
}


def hold_credits(call: dict) -> int:
    """What Runway reserves before the task starts: every image the task may return, rounded up."""
    p = PRICE[call["model"]]
    n = call.get("maxImages") or p["max_images"]
    return math.ceil(n * p[call.get("resolution") or "auto"] + p["source"])


def runway_key(env: dict) -> Optional[str]:
    key = env.get("RUNWAY_API_KEY") or env.get("RUNWAYML_API_SECRET")
    if key:
        return key.strip()
    return KEY_FILE.read_text().strip() if KEY_FILE.exists() else None


def scrub(text: str) -> str:
    import re
    return re.sub(r"(https?://[^\s?'\"]+)\?[^\s'\"]*", r"\1", text)


# ── the posters ──────────────────────────────────────────────────────────────
W, H = 1080, 1350


def font(bold: bool, px: int) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(str(FONTS / ("Archivo-Bold.ttf" if bold else "Archivo-Regular.ttf")), px)


def cover(img: Image.Image, w: int, h: int) -> Image.Image:
    s = max(w / img.width, h / img.height)
    img = img.resize((math.ceil(img.width * s), math.ceil(img.height * s)), Image.LANCZOS)
    l, t = (img.width - w) // 2, (img.height - h) // 2
    return img.crop((l, t, l + w, t + h))


def pill(d: ImageDraw.ImageDraw, xy, fill, text, f, ink):
    x0, y0, x1, y1 = xy
    d.rounded_rectangle(xy, radius=(y1 - y0) // 2, fill=fill)
    tw = d.textlength(text, font=f)
    d.text(((x0 + x1 - tw) / 2, (y0 + y1) / 2), text, font=f, fill=ink, anchor="lm")


def lumen_gate() -> Image.Image:
    """A water company's poster: navy bands, the jug photo, a droplet logo, headline, button, small print."""
    navy, sky, white = (16, 42, 67), (126, 196, 230), (255, 255, 255)
    im = Image.new("RGB", (W, H), navy)
    photo = cover(Image.open(JUG).convert("RGB"), W, 640)
    im.paste(photo, (0, 170))
    d = ImageDraw.Draw(im)
    # logo: a droplet mark and the word mark, top left
    cx, cy = 92, 88
    d.ellipse((cx - 26, cy - 10, cx + 26, cy + 42), fill=sky)
    d.polygon([(cx, cy - 46), (cx - 24, cy + 6), (cx + 24, cy + 6)], fill=sky)
    d.text((136, 64), "LUMEN GATE", font=font(True, 44), fill=white)
    d.text((138, 112), "WATER", font=font(False, 22), fill=sky)
    # headline and line under the photo
    d.text((72, 850), "Every drop,", font=font(True, 96), fill=white)
    d.text((72, 952), "back home.", font=font(True, 96), fill=sky)
    d.text((74, 1076), "Clean water from the river you walk by.", font=font(False, 34), fill=white)
    pill(d, (72, 1150, 492, 1226), sky, "Find your water plan", font(True, 30), navy)
    d.text((72, 1290), "Lumen Gate Water Ltd. Plans from 1 January. Terms at lumengate.example.",
           font=font(False, 18), fill=(160, 180, 200))
    return im


def carton(w: int, h: int) -> Image.Image:
    """An oat-milk carton pack shot on transparency: gable top, shaded faces, a label with the brand."""
    im = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    top = h // 5
    front = (0, top, int(w * 0.68), h)
    side = [(front[2], top), (w, top - top // 3), (w, h - top // 3), (front[2], h)]
    d.polygon([(0, top), (front[2] // 2, 8), (front[2], top)], fill=(236, 226, 205))
    d.polygon([(front[2] // 2, 8), (w - 10, 8 - 0), (w, top - top // 3), (front[2], top)], fill=(214, 200, 172))
    d.rectangle((front[2] // 2 - 6, 0, front[2] // 2 + w // 3, 14), fill=(200, 186, 160))
    d.rectangle(front, fill=(246, 238, 220))
    d.polygon(side, fill=(212, 198, 170))
    green = (28, 60, 44)
    d.rectangle((0, top + int(h * 0.30), front[2], top + int(h * 0.52)), fill=green)
    f = font(True, max(12, w // 9))
    d.text((front[2] / 2, top + int(h * 0.41)), "KESTREL", font=f, fill=(246, 238, 220), anchor="mm")
    d.text((front[2] / 2, top + int(h * 0.60)), "OAT", font=font(True, max(12, w // 6)), fill=green, anchor="mm")
    for i in range(5):  # an oat sprig
        y = top + int(h * 0.12) + i * 14
        d.ellipse((front[2] / 2 - 18, y, front[2] / 2 - 4, y + 22), fill=(196, 160, 90))
        d.ellipse((front[2] / 2 + 4, y, front[2] / 2 + 18, y + 22), fill=(196, 160, 90))
    d.text((front[2] / 2, h - 40), "1 LITRE", font=font(False, max(10, w // 16)), fill=green, anchor="mm")
    return im


def kestrel_oat() -> Image.Image:
    """An oat-milk poster: the kitchen photo, a cream panel, a carton pack shot over the seam, words."""
    cream, green, oat = (243, 234, 219), (28, 60, 44), (196, 160, 90)
    im = Image.new("RGB", (W, H), cream)
    im.paste(cover(Image.open(KITCHEN).convert("RGB"), W, 720), (0, 0))
    pack = carton(300, 520)
    shadow = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    ImageDraw.Draw(shadow).ellipse((700, 1150, 1040, 1200), fill=(0, 0, 0, 90))
    im = Image.alpha_composite(im.convert("RGBA"), shadow.filter(ImageFilter.GaussianBlur(14)))
    im.alpha_composite(pack, (720, 660))
    d = ImageDraw.Draw(im)
    # logo: a kestrel mark (a wing) and the word mark, on the photo top left
    d.rounded_rectangle((48, 40, 336, 120), radius=16, fill=cream)
    d.polygon([(70, 98), (110, 56), (128, 70), (150, 58), (120, 102)], fill=green)
    d.text((164, 80), "Kestrel", font=font(True, 46), fill=green, anchor="lm")
    d.text((64, 780), "Oat milk that", font=font(True, 80), fill=green)
    d.text((64, 870), "tastes of oats.", font=font(True, 80), fill=green)
    d.text((66, 990), "Grown and milled in Cork.", font=font(False, 34), fill=green)
    pill(d, (64, 1070, 584, 1146), green, "Now in Dunnes Stores, Cork", font(True, 30), cream)
    d.text((64, 1290), "Kestrel Oat Ltd. Shake before use. Keep refrigerated once opened.",
           font=font(False, 18), fill=oat)
    return im.convert("RGB")


POSTERS: dict[str, Callable[[], Image.Image]] = {"lumen-gate": lumen_gate, "kestrel-oat": kestrel_oat}


def write_posters(out: Path) -> dict[str, Path]:
    out.mkdir(parents=True, exist_ok=True)
    paths = {}
    for name, make in POSTERS.items():
        p = out / f"poster-{name}.jpg"
        make().save(p, format="JPEG", quality=92)
        paths[name] = p
    return paths


# ── the calls ────────────────────────────────────────────────────────────────
def alpha_report(data: bytes) -> dict:
    """What a returned picture is: size, mode, whether it has alpha, and the bounds of its visible pixels."""
    img = Image.open(io.BytesIO(data))
    rep = {"w": img.width, "h": img.height, "mode": img.mode, "format": img.format, "bytes": len(data)}
    if img.mode in ("RGBA", "LA") or "transparency" in img.info:
        a = img.convert("RGBA").getchannel("A")
        rep["alpha"] = True
        rep["alpha_bbox"] = list(a.point(lambda v: 255 if v > 8 else 0).getbbox() or ())
        hist = a.histogram()
        rep["opaque_share"] = round(sum(hist[250:]) / (img.width * img.height), 4)
        rep["clear_share"] = round(sum(hist[:6]) / (img.width * img.height), 4)
    else:
        rep["alpha"] = False
    return rep


class Api:
    def __init__(self, key: str, client: Optional[httpx.Client] = None):
        self._key, self._c = key, client or httpx.Client(timeout=60)

    def _h(self) -> dict:
        return {"Authorization": f"Bearer {self._key}", "X-Runway-Version": VERSION}

    def upload(self, data: bytes, mime: str, filename: str) -> str:
        from runway_common import ephemeral_upload
        return ephemeral_upload(self._c, self._key, data, mime, filename)

    def submit(self, body: dict) -> str:
        r = self._c.post(BASE_URL + "/v1/text_to_image", headers=self._h(), json=body)
        if not r.is_success:
            raise RuntimeError(f"submit refused: HTTP {r.status_code} {scrub(r.text[:400])}")
        return r.json()["id"]

    def task(self, tid: str) -> dict:
        r = self._c.get(BASE_URL + f"/v1/tasks/{tid}", headers=self._h())
        r.raise_for_status()
        return r.json()

    def fetch(self, url: str) -> bytes:
        r = self._c.get(url, timeout=120)
        r.raise_for_status()
        return r.content


def body_of(call: dict, uri: str) -> dict:
    body = {"model": call["model"], "referenceImages": [{"uri": uri}], "resolution": call["resolution"]}
    for k in ("maxImages", "promptText"):
        if call.get(k):
            body[k] = call[k]
    return body


def run(out: Path, api: Optional[Api], live: bool, say: Callable[[str], None] = print,
        sleep: Callable[[float], None] = time.sleep, clock: Callable[[], float] = time.monotonic) -> dict:
    posters = write_posters(out)
    spent_credits, summary = 0, {"cap_usd": CAP_USD, "calls": []}
    say(f"Delayer probe: {len(CALLS)} calls, cap ${CAP_USD:.2f}; holds "
        + ", ".join(f"{c['id']} {hold_credits(c)}" for c in CALLS) + f" = {sum(map(hold_credits, CALLS))} credits")
    uris: dict[str, str] = {}
    for call in CALLS:
        hold = hold_credits(call)
        if (spent_credits + hold) * USD_PER_CREDIT > CAP_USD + 1e-9:
            say(f"  {call['id']}: skipped, its hold of {hold} credits would pass the cap ({spent_credits} spent)")
            summary["calls"].append({**call, "state": "skipped"})
            continue
        if not live:
            say(f"  {call['id']}: {call['model']} {call['resolution']} on {call['poster']} (dry run, nothing sent)")
            spent_credits += hold
            continue
        data = posters[call["poster"]].read_bytes()
        if call["poster"] not in uris:
            uris[call["poster"]] = api.upload(data, "image/jpeg", posters[call["poster"]].name)
        body = body_of(call, uris[call["poster"]])
        t0 = clock()
        spent_credits += hold  # counted at the hold until the task settles
        tid = api.submit(body)
        seen, task = [], {}
        while True:
            sleep(POLL_S)
            task = api.task(tid)
            seen.append([round(clock() - t0, 1), task.get("status")])
            if task.get("status") in ("SUCCEEDED", "FAILED", "CANCELLED"):
                break
            if clock() - t0 > TIMEOUT_S:
                say(f"  {call['id']}: gave up after {TIMEOUT_S} s (task {tid} left running, hold counted)")
                break
        took = round(clock() - t0, 1)
        credits = (task.get("cost") or {}).get("credits")
        if credits is not None:
            spent_credits += credits - hold
        rec = {**call, "task_id": tid, "state": task.get("status"), "seconds": took, "statuses": seen,
               "hold_credits": hold, "cost_credits": credits, "failure": task.get("failure"),
               "failureCode": task.get("failureCode"), "outputs": []}
        raw = json.loads(scrub(json.dumps(task)))
        (out / f"task-{call['id']}.json").write_text(json.dumps(raw, indent=1) + "\n")
        layers = task.get("layers") or []
        for i, url in enumerate(task.get("output") or []):
            blob = api.fetch(url)
            ext = "png" if blob[:4] == b"\x89PNG" else "jpg"
            (out / f"{call['id']}-{i:02d}.{ext}").write_bytes(blob)
            layer = layers[i] if i < len(layers) else {}
            rec["outputs"].append({"index": i, **{k: layer.get(k) for k in ("name", "zIndex", "boundingBox")},
                                   **alpha_report(blob)})
        say(f"  {call['id']}: {rec['state']} in {took} s, {len(rec['outputs'])} images, "
            f"{credits} credits (held {hold}); spent so far {spent_credits} credits")
        summary["calls"].append(rec)
    summary["spent_credits"] = spent_credits
    summary["spent_usd"] = round(spent_credits * USD_PER_CREDIT, 2)
    (out / "summary.json").write_text(json.dumps(summary, indent=1) + "\n")
    return summary


def main(argv: Optional[list[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("what", choices=("posters", "run"))
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--live", action="store_true", help="spend money: really call Runway (cap $1.50)")
    args = ap.parse_args(argv)
    if args.what == "posters":
        for name, p in write_posters(args.out).items():
            print(f"{name}: {p}")
        return 0
    api = None
    if args.live:
        key = runway_key(os.environ)
        if not key:
            print(f"delayer_probe: no Runway key (RUNWAY_API_KEY, or {KEY_FILE}); nothing sent.")
            return 2
        api = Api(key)
    run(args.out, api, args.live)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
