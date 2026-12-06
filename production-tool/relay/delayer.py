"""Delayering (features/delayering.clan): split a flat picture into layers any tool can move, hide, re-lay and redo.

The relay's delayer op, phase 1: everything that does not touch the job ledger, so service.py can wire it in
later (phase 2) without a second design.

  the provider seam   LayerSplitter: submit a split, read its status, cancel. RunwaySplitter calls
                      seedream5.5_layers (default) or seedream5_pro_layers on POST /v1/text_to_image;
                      MockSplitter answers from the slice 0 probe's recorded bodies. A self-hosted
                      decomposer would be one more splitter (owner Q6: the October CPU tier is dropped,
                      the seam stays).
  the guards          prepare_source: PNG or JPEG only (anything else becomes PNG), at least 512x512 in
                      pixels, no side over 8,000, ratio within 1:16, within the size Runway takes by URL;
                      refused in plain words before any spend.
  the request         split_body and hold_credits: one body per model from the Runway sheet (capabilities/
                      runway.json: the models with layerSplit, priced by contracts/pricing.py), the person's
                      words as they are, else HOUSE_WORDS (probe: without words 5.5 names its layers 'Layer N').
  landing             land: copy each returned PNG to our storage before its URL expires (24-48 h), in
                      parallel, with a per-output done mark so a later poll resumes where this one stopped
                      inside the Lambda's room.
  the normaliser      normalise: what the probe settled (2026-12-06): outputs come front first and the base
                      is the one with no box; a box is [left, top, right, bottom] in the base's pixels; each
                      layer PNG is its box's region at its own, higher resolution. The visible pixels (alpha)
                      are mapped through that scale into the source picture's pixels, the PNG is cropped to
                      them, and the base becomes the guessed Background. Names that quote words give a text
                      layer its words (read_by model, unconfirmed).
  the read step       PassthroughReader: names and kinds by rule, for when Claude is off or fails. The
                      Claude reader is layerread.py (layer_read.v1).

Phase 2 (service.py) runs the op on the relay's job ledger through the provider path (providers/runway.py builds
the body with split_body; providers/mock.py answers with the probe's split), lands with normalise_layer one layer
at a time so a land resumes across polls, and reads with layerread.py.

Results match contracts/layer-stack.schema.json $defs.delayerResult. Nothing here returns a provider URL to a
caller: outputs are sha256 refs to bytes we hold.
"""

from __future__ import annotations

import hashlib
import io
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from typing import Callable, Optional, Protocol

import httpx
from PIL import Image

from providers.types import ProviderError

# ── the models: the Runway sheet's (capabilities/runway.json ops.delayer and its catalogue) ───────
# Runway's pricing page and openapi (read 2026-12-06): credits per returned image by resolution (the base
# counts), a source charge (pricing.perRequest), and how many images a task may return (layerSplit), which
# Runway holds up front. One source of truth: the sheet, priced by contracts/pricing.py.
DEFAULT_MODEL = "seedream5.5_layers"
RESOLUTIONS = ("1k", "1.5k", "2k")  # what we send (Runway's auto bills as 2k and follows the source)
DEFAULT_RESOLUTION = "2k"   # owner Q4, 2026-12-06
DEFAULT_MAX_LAYERS = 12     # owner Q4: up to 12 layers besides the background
MAX_LAYERS = 24             # the most a person may ask for (contracts delayerInput.max_layers)
WORDS_MAX = 4000            # Runway's promptText limit
HOUSE_WORDS = ("Separate each product, person, logo, headline, block of text, button and graphic as its own "
               "layer. Name each layer by what it is and quote any words it shows.")

# Runway's input limits for the layer models (docs.dev.runwayml.com/assets/inputs.md#seedream-layers-inputs).
MIN_PIXELS = 262_144        # 512 x 512
MAX_SIDE = 8000
MAX_PIXELS = 36_000_000
MAX_RATIO = 16.0
URL_BYTES = 16 * 1024 * 1024
OUT_LONG_SIDE = 4096        # a landed layer's longest side at most (2k layers reach about 4,000)
ALPHA_SEEN = 8              # alpha above this counts as visible


def _sheet() -> dict:
    from providers.types import load_sheet
    global _SHEET
    if _SHEET is None:
        _SHEET = load_sheet("runway")
    return _SHEET


_SHEET: Optional[dict] = None


def models() -> dict[str, dict]:
    """The layer models of the Runway sheet, by id: {label, maxImages, mostLayers, resolutions}."""
    out = {}
    for mid, m in (_sheet().get("models") or {}).items():
        split = m.get("layerSplit")
        if split:
            out[mid] = {"label": m.get("label", mid), "maxImages": bool(split["maxImages"]),
                        "mostLayers": int(split["mostLayers"]),
                        "resolutions": [r for r in RESOLUTIONS if r in ((m.get("pricing") or {}).get("byResolution") or {})]}
    return out


def model_spec(model: Optional[str]) -> tuple[str, dict]:
    name = model or DEFAULT_MODEL
    spec = models().get(name)
    if spec is None:
        raise ProviderError("invalid_input", f"{name} cannot split a picture into layers", False)
    return name, spec


def images_for(split: Optional[dict], max_layers: int) -> int:
    """How many images a split may return, the base counted, for a catalogue entry's layerSplit ({mostLayers,
    maxImages}; none, as the mock's: 24 layers and maxImages): what Runway holds credits for."""
    most = int((split or {}).get("mostLayers") or MAX_LAYERS)
    if split is not None and not split.get("maxImages", True):
        return most + 1
    return min(most, max(1, max_layers)) + 1


def images_asked(model: str, max_layers: int) -> int:
    """How many images the task may return, the base counted: what Runway holds credits for."""
    name, spec = model_spec(model)
    return images_for(spec, max_layers)


def credits_for(model: str, images: int, resolution: str) -> int:
    """Runway's price for `images` returned images, rounded up to a whole credit (contracts/pricing.py)."""
    from contracts_dir import pricing
    name, _ = model_spec(model)
    return int(pricing().credits(_sheet(), name, {"outputs": images, "resolution": resolution}))


def hold_credits(model: str, max_layers: int = DEFAULT_MAX_LAYERS, resolution: str = DEFAULT_RESOLUTION) -> int:
    """What a split reserves before it starts (the spend hold): every image it may return."""
    return credits_for(model, images_asked(model, max_layers), resolution)


def split_body(uri: str, words: Optional[str] = None, max_layers: int = DEFAULT_MAX_LAYERS,
               resolution: str = DEFAULT_RESOLUTION, model: Optional[str] = None) -> dict:
    """The POST /v1/text_to_image body. The person's words go as they are; none: the house words."""
    name, spec = model_spec(model)
    if resolution not in spec["resolutions"]:
        raise ProviderError("invalid_input", f"{spec['label']} splits at 1k, 1.5k or 2k, not {resolution}", False)
    if not 1 <= max_layers <= MAX_LAYERS:
        raise ProviderError("invalid_input", f"Ask for 1 to {MAX_LAYERS} layers.", False)
    text = (words or "").strip() or HOUSE_WORDS
    if len(text.encode("utf-16-le")) // 2 > WORDS_MAX:
        raise ProviderError("invalid_input", f"Keep the words to {WORDS_MAX} characters.", False)
    body = {"model": name, "referenceImages": [{"uri": uri}], "resolution": resolution, "promptText": text}
    if spec["maxImages"]:
        body["maxImages"] = images_asked(name, max_layers)
    return body


# ── the guards ───────────────────────────────────────────────────────────────────────────────────
@dataclass(frozen=True)
class Source:
    data: bytes
    mime: str
    w: int
    h: int
    converted: bool = False


def _refuse(message: str) -> ProviderError:
    return ProviderError("invalid_input", message, False, source="input")


def prepare_source(data: bytes) -> Source:
    """The picture as Runway's layer models take it, or a refusal in plain words before any spend.

    PNG and JPEG pass unchanged; anything else (WebP, which Runway refuses) becomes PNG. A picture with
    transparency is laid on white first: a transparent reference comes back with its checkerboard drawn
    (the October tests, 2026-10-23). Too big a file for a URL is sent as a JPEG."""
    try:
        img = Image.open(io.BytesIO(data))
        img.load()
    except Exception as exc:
        raise _refuse("That file is not a picture we can split.") from exc
    w, h = img.size
    if w * h < MIN_PIXELS:
        raise _refuse(f"The picture is {w}x{h}; splitting needs at least 512x512 pixels.")
    if max(w, h) > MAX_SIDE or w * h > MAX_PIXELS:
        raise _refuse(f"The picture is {w}x{h}; splitting takes at most {MAX_SIDE} pixels a side and 36 megapixels.")
    if max(w, h) / min(w, h) > MAX_RATIO:
        raise _refuse("The picture is too long and thin to split (at most 16 to 1).")
    has_alpha = img.mode in ("RGBA", "LA", "PA") or "transparency" in img.info
    if img.format in ("PNG", "JPEG") and not has_alpha and len(data) <= URL_BYTES:
        return Source(data, "image/png" if img.format == "PNG" else "image/jpeg", w, h)
    if has_alpha:
        flat = Image.new("RGBA", img.size, (255, 255, 255, 255))
        flat.alpha_composite(img.convert("RGBA"))
        img = flat
    img = img.convert("RGB")
    out = io.BytesIO()
    img.save(out, format="PNG")
    if out.tell() <= URL_BYTES:
        return Source(out.getvalue(), "image/png", w, h, True)
    out = io.BytesIO()
    img.save(out, format="JPEG", quality=92)
    return Source(out.getvalue(), "image/jpeg", w, h, True)


# ── the provider seam ────────────────────────────────────────────────────────────────────────────
@dataclass
class RawLayer:
    """One returned image as the decomposer described it."""
    url: str
    name: Optional[str] = None
    z: Optional[float] = None
    box: Optional[list[float]] = None        # absolute [left, top, right, bottom] in the base's pixels
    box_norm: Optional[list[float]] = None   # the same on 0-1000
    data: Optional[bytes] = None             # bytes when there is no URL to fetch (the mock)


@dataclass
class SplitStatus:
    state: str                               # queued | running | done | failed | cancelled
    layers: list[RawLayer] = field(default_factory=list)
    cost_usd: Optional[float] = None
    error: Optional[ProviderError] = None


class LayerSplitter(Protocol):
    name: str

    def submit(self, body: dict) -> str: ...

    def status(self, task_id: str) -> SplitStatus: ...

    def cancel(self, task_id: str) -> None: ...


def raw_layers(task: dict) -> list[RawLayer]:
    """output[] with layers[] beside it (layers[i].uri is output[i]); a task without layers[] is all base."""
    outputs = task.get("output") or []
    described = task.get("layers") or []
    out = []
    for i, url in enumerate(outputs):
        d = described[i] if i < len(described) and isinstance(described[i], dict) else {}
        bb = d.get("boundingBox") or {}
        out.append(RawLayer(url=url, name=d.get("name"), z=d.get("zIndex"), box=bb.get("absolute"),
                            box_norm=bb.get("normalized")))
    return out


class RunwaySplitter:
    """Seedream layers on Runway: one POST, then GET /v1/tasks/{id} until it ends. Errors map as every Runway
    task's do (providers.runway.failure): a moderated split is billed and never retried."""

    name = "runway"

    def __init__(self, api_key: str, client: Optional[httpx.Client] = None, usd_per_credit: float = 0.01):
        self._key, self._usd = api_key, usd_per_credit
        self._client = client or httpx.Client(timeout=30)

    def _call(self, method: str, path: str, **kw) -> httpx.Response:
        from providers.runway import BASE_URL, VERSION
        headers = {"Authorization": f"Bearer {self._key}", "X-Runway-Version": VERSION}
        try:
            return self._client.request(method, BASE_URL + path, headers=headers, **kw)
        except httpx.TransportError as exc:
            raise ProviderError("provider_unavailable", f"Runway could not be reached ({type(exc).__name__})",
                                True, source="network") from exc

    def submit(self, body: dict) -> str:
        from providers.runway import _http_error
        resp = self._call("POST", "/v1/text_to_image", json=body)
        if resp.status_code >= 300:
            raise _http_error(resp)
        try:
            task_id = resp.json().get("id")
        except ValueError:
            task_id = None
        if not task_id:  # Runway has the task: whatever we cannot read must never be sent elsewhere
            raise ProviderError("provider_failed", "Runway accepted the split but sent no task id", False, accepted=True)
        return task_id

    def status(self, task_id: str) -> SplitStatus:
        from providers.runway import STATES, _http_error, failure
        resp = self._call("GET", f"/v1/tasks/{task_id}")
        if resp.status_code >= 300:
            exc = _http_error(resp)
            if exc.retryable:
                raise exc
            return SplitStatus("failed", error=exc)
        try:
            task = resp.json()
        except ValueError as exc:
            raise ProviderError("provider_unavailable", "Runway's task reply was not JSON", True) from exc
        state = STATES.get(task.get("status"))
        if state is None:
            if task.get("status") is None:
                raise ProviderError("provider_unavailable", "Runway's task reply has no status", True)
            return SplitStatus("failed", error=ProviderError(
                "provider_failed", f"unknown Runway task status {task.get('status')!r}", False))
        credits = (task.get("cost") or {}).get("credits")
        cost = None if credits is None else round(credits * self._usd, 4)
        if state == "failed":
            error, _ = failure(task.get("failureCode"), task.get("failure") or "Runway failed the split")
            return SplitStatus("failed", error=error, cost_usd=cost)
        if state == "done":
            layers = raw_layers(task)
            if not layers:
                return SplitStatus("failed", cost_usd=cost, error=ProviderError(
                    "provider_failed", "Runway finished the split with no pictures", False))
            return SplitStatus("done", layers=layers, cost_usd=cost)
        return SplitStatus(state)

    def cancel(self, task_id: str) -> None:
        from providers.runway import _http_error
        resp = self._call("DELETE", f"/v1/tasks/{task_id}")
        if resp.status_code >= 300 and resp.status_code != 404:
            raise _http_error(resp)


def synthetic_png(w: int, h: int, bbox: Optional[list[int]], seed: int = 0) -> bytes:
    """A stand-in for a returned PNG: its size, opaque inside `bbox` (or everywhere, RGB, for a base)."""
    colour = ((seed * 67) % 200 + 30, (seed * 131) % 200 + 30, (seed * 29) % 200 + 30)
    if bbox is None:
        img = Image.new("RGB", (w, h), colour)
    else:
        img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
        img.paste(Image.new("RGBA", (bbox[2] - bbox[0], bbox[3] - bbox[1]), (*colour, 255)), (bbox[0], bbox[1]))
    out = io.BytesIO()
    img.save(out, format="PNG")
    return out.getvalue()


class MockSplitter:
    """Answers every split with a recorded probe body (relay/tests/fixtures/delayer/probe-*.json), its PNGs
    made to the recorded sizes and alpha bounds: the MockRelay's and the tests' decomposer."""

    name = "mock"

    def __init__(self, probe: dict, polls_before_done: int = 0):
        self._probe, self._wait = probe, polls_before_done
        self._polls: dict[str, int] = {}
        self.bodies: list[dict] = []

    def submit(self, body: dict) -> str:
        self.bodies.append(body)
        task_id = f"mock-{len(self.bodies)}"
        self._polls[task_id] = 0
        return task_id

    def status(self, task_id: str) -> SplitStatus:
        n = self._polls.get(task_id)
        if n is None:
            return SplitStatus("failed", error=ProviderError("provider_failed", "no such mock task", False))
        self._polls[task_id] = n + 1
        if n < self._wait:
            return SplitStatus("running")
        layers = raw_layers(self._probe["task"])
        for i, (layer, png) in enumerate(zip(layers, self._probe["pngs"])):
            layer.url = f"mock://{task_id}/{i}"
            layer.data = synthetic_png(png["w"], png["h"], png.get("alpha_bbox"), i)
        credits = self._probe.get("cost_credits")
        return SplitStatus("done", layers=layers, cost_usd=None if credits is None else credits * 0.01)

    def cancel(self, task_id: str) -> None:
        self._polls.pop(task_id, None)


# ── landing: copy before the URLs expire, resumable across polls ─────────────────────────────────
@dataclass
class Landed:
    sha256: str
    bytes: int


def land(layers: list[RawLayer], fetch: Callable[[str], bytes], keep: Callable[[bytes, str], str],
         done: dict[int, Landed], room_s: float, clock: Callable[[], float] = time.monotonic,
         workers: int = 4) -> bool:
    """Copy each returned picture into our storage (keep(bytes, mime) -> sha256), marking each in `done` by
    index as it lands. Starts no new copy once `room_s` has passed; True when every picture has landed. The
    caller keeps `done` in the job between polls, so the next poll carries on (features/delayering.clan:
    up to 25 outputs inside the relay's 52 s room)."""
    start = clock()
    lock = threading.Lock()
    todo = [i for i in range(len(layers)) if i not in done]

    def one(i: int) -> None:
        if clock() - start > room_s:
            return
        raw = layers[i]
        data = raw.data if raw.data is not None else fetch(raw.url)
        sha = keep(data, "image/png" if data[:4] == b"\x89PNG" else "image/jpeg")
        with lock:
            done[i] = Landed(sha, len(data))

    if todo:
        with ThreadPoolExecutor(max_workers=max(1, min(workers, len(todo)))) as pool:
            for future in [pool.submit(one, i) for i in todo]:
                future.result()  # a failed copy raises here: the caller retries the land step
    return len(done) == len(layers)


def blob_keeper(blobs, hold: Optional[Callable[[str], None]] = None) -> Callable[[bytes, str], str]:
    """keep() for land and finish_split on the relay's storage (blobs.S3Blobs or LocalBlobs): the bytes under
    out/<sha> once, held for the job's agency (store.hold), as every made output is (service.py _fetch)."""
    def keep(data: bytes, mime: str) -> str:
        sha = sha_of(data)
        key = f"out/{sha}"
        if not blobs.exists(key):
            blobs.put(key, data, mime)
        if hold is not None:
            hold(sha)
        return sha
    return keep


# ── the normaliser ───────────────────────────────────────────────────────────────────────────────
KIND_WORDS: list[tuple[str, tuple[str, ...]]] = [
    ("logo", ("logo", "wordmark", "brand mark", "emblem")),
    ("shadow", ("shadow",)),
    ("graphic", ("button", "cta", "badge", "sticker", "banner", "band", "stripe", "shape", "frame", "border", "arrow")),
    ("text", ("headline", "subhead", "text", "words", "print", "copy", "title", "caption", "tagline", "slogan",
              "price", "legal", "disclaimer", "header")),
    ("person", ("person", "people", "woman", "man", "girl", "boy", "child", "family", "model", "face", "hand")),
    ("product", ("product", "bottle", "carton", "can", "pack", "packet", "jar", "tube", "box", "pitcher", "jug",
                 "glass", "cup", "mug", "phone", "shoe", "bag", "car")),
    ("background", ("background", "sky", "wall", "floor", "table", "surface", "window", "scenery", "landscape")),
]
QUOTED = re.compile(r"[“\"]([^”\"]+)[”\"]")
GENERIC = re.compile(r"^(layer|image)\s*\d*$", re.I)


def kind_of(name: str, has_words: bool) -> str:
    """A layer's kind by rule from its name (the read step corrects it when Claude is on)."""
    low = name.lower()
    for kind, words in KIND_WORDS:
        if any(re.search(rf"\b{re.escape(w)}", low) for w in words):
            return kind
    return "text" if has_words else "object"


def name_and_words(model_name: Optional[str]) -> tuple[Optional[str], Optional[str]]:
    """What a person reads, and any words the name quotes. Seedream returns ':' as '_' and quotes the words
    with curly quotes when asked to: 'Headline and subhead_ “Oat milk…” and “Grown…”'."""
    if not model_name:
        return None, None
    quoted = [q.strip() for q in QUOTED.findall(model_name) if q.strip()]
    words = "\n".join(quoted)[:2000] or None
    head = QUOTED.split(model_name)[0] if quoted else model_name
    head = re.sub(r"[_:\s]+$", "", head.replace("_", " ").strip(" _:")).strip()
    head = re.sub(r"\s+(and|with)$", "", head, flags=re.I).strip()
    if not head or GENERIC.match(head):
        return None, words
    return head[:200], words


KIND_NAMES = {"background": "Background", "product": "Product", "person": "Person", "object": "Object",
              "text": "Text", "logo": "Logo", "graphic": "Graphic", "shadow": "Shadow"}


@dataclass
class NormalLayer:
    png: bytes
    px: tuple[int, int]
    box: dict
    z: int
    name: str
    kind: str
    guessed: bool = False
    words: Optional[str] = None
    model_name: Optional[str] = None
    model_box: Optional[list[float]] = None


def _png(img: Image.Image) -> bytes:
    out = io.BytesIO()
    img.save(out, format="PNG", optimize=False)
    return out.getvalue()


def _fit_long_side(img: Image.Image, most: int = OUT_LONG_SIDE) -> Image.Image:
    k = most / max(img.size)
    if k >= 1:
        return img
    return img.resize((max(1, round(img.width * k)), max(1, round(img.height * k))), Image.LANCZOS)


def _r(x: float) -> float:
    return round(x, 2)


def layer_order(raw: list[RawLayer]) -> tuple[int, list[int]]:
    """(the base's index, the others' indexes bottom first): the outputs ordered by zIndex; the base is the one with
    no box, else the lowest."""
    if not raw:
        raise ValueError("the split returned no pictures")
    order = sorted(range(len(raw)), key=lambda i: (raw[i].z if raw[i].z is not None else -1, i))
    boxless = [i for i in order if not raw[i].box]
    base_i = boxless[0] if boxless else order[0]
    return base_i, [i for i in order if i != base_i]


def normalise_base(r: RawLayer, png: bytes, source_w: int, source_h: int) -> NormalLayer:
    """The base as the stack's guessed Background at z 0, covering the source."""
    bw, bh = Image.open(io.BytesIO(png)).size
    return NormalLayer(png=png, px=(bw, bh), box={"x": 0, "y": 0, "w": source_w, "h": source_h}, z=0,
                       name="Background", kind="background", guessed=True, model_name=r.name)


def normalise_layer(r: RawLayer, png: bytes, base_px: tuple[int, int], source_w: int, source_h: int) -> Optional[NormalLayer]:
    """One separated layer (z to be set by its place): its visible pixels (alpha) mapped through box / PNG into the
    base, then into the source, the PNG cropped to them (at most OUT_LONG_SIDE). None when nothing is visible. A layer
    with no box is taken as full-canvas."""
    bw, bh = base_px
    to_src_x, to_src_y = source_w / bw, source_h / bh
    img = Image.open(io.BytesIO(png)).convert("RGBA")
    pw, ph = img.size
    seen = img.getchannel("A").point(lambda v: 255 if v > ALPHA_SEEN else 0).getbbox()
    if not seen:
        return None
    if r.box and len(r.box) == 4 and r.box[2] > r.box[0] and r.box[3] > r.box[1]:
        left, top, right, bottom = r.box
    else:
        left, top, right, bottom = 0, 0, bw, bh
    sx, sy = (right - left) / pw, (bottom - top) / ph
    x0, y0, x1, y1 = seen
    box = {"x": _r((left + x0 * sx) * to_src_x), "y": _r((top + y0 * sy) * to_src_y),
           "w": _r((x1 - x0) * sx * to_src_x), "h": _r((y1 - y0) * sy * to_src_y)}
    if box["w"] <= 0 or box["h"] <= 0:
        return None
    crop = _fit_long_side(img.crop(seen))
    name, words = name_and_words(r.name)
    kind = kind_of(name or r.name or "", bool(words))
    if kind == "background":  # one background per stack, the base: Pro's opaque scenery pieces are objects
        kind = "object"
    return NormalLayer(png=_png(crop), px=crop.size, box=box, z=0, name=name or KIND_NAMES[kind], kind=kind,
                       words=words, model_name=(r.name or None) and r.name[:400], model_box=list(r.box) if r.box else None)


def normalise(raw: list[RawLayer], pictures: list[bytes], source_w: int, source_h: int) -> list[NormalLayer]:
    """The split as stack layers, bottom first, the background at z 0, boxes in the source's pixels.

    `pictures[i]` is the bytes of raw[i]. The base (the one with no box; else the lowest zIndex) sets the
    model's pixel space; every other PNG is its box's region at its own resolution, so its visible pixels
    (alpha) are mapped through box / PNG into the base, then into the source. A layer with nothing visible
    is dropped; a layer with no box is taken as full-canvas. (The relay's land runs the same steps one layer
    at a time, so it can resume across polls: layer_order, normalise_base, normalise_layer.)"""
    if not raw or len(raw) != len(pictures):
        raise ValueError("the split returned no pictures, or not one per layer")
    base_i, others = layer_order(raw)
    out = [normalise_base(raw[base_i], pictures[base_i], source_w, source_h)]
    for i in others:
        layer = normalise_layer(raw[i], pictures[i], out[0].px, source_w, source_h)
        if layer is not None:
            layer.z = len(out)
            out.append(layer)
    return out


def result_of(layers: list[NormalLayer], shas: list[str], source_sha: str, source_w: int, source_h: int,
              model: str) -> dict:
    """contracts/layer-stack.schema.json $defs.delayerResult for a split: what Job.layers carries."""
    items = []
    for layer, sha in zip(layers, shas):
        item = {"asset": sha, "px": {"w": layer.px[0], "h": layer.px[1]}, "box": layer.box, "z": layer.z,
                "name": layer.name, "kind": layer.kind}
        if layer.guessed:
            item["guessed"] = True
        if layer.words:
            item["words"] = layer.words
        if layer.model_name:
            item["model_name"] = layer.model_name
        if layer.model_box:
            item["model_box"] = layer.model_box
        items.append(item)
    return {"w": source_w, "h": source_h, "source": source_sha, "model": model, "layers": items}


def sha_of(data: bytes) -> str:
    return "sha256:" + hashlib.sha256(data).hexdigest()


# ── the read step ────────────────────────────────────────────────────────────────────────────────
class PassthroughReader:
    """No model: each layer keeps the decomposer's name and the rule's kind (Claude off, or the read failed).
    Words a name quoted stay for a person to confirm; nothing is read from the pixels."""

    model = "passthrough"

    def read(self, result: dict) -> dict:
        read = []
        for layer in result["layers"]:
            item = {"z": layer["z"], "name": layer["name"], "kind": layer["kind"], "confidence": "low"}
            if layer.get("words"):
                item["words"] = layer["words"]
            read.append(item)
        return {"read": read, "read_by": "rules"}


def finish_split(raw: list[RawLayer], done: dict[int, Landed], get: Callable[[str], bytes],
                 keep: Callable[[bytes, str], str], source_sha: str, source_w: int, source_h: int, model: str) -> dict:
    """After land: read each landed picture back by hash, normalise, keep each layer's cropped PNG, and give the
    job's result. Idempotent (the same bytes give the same hashes), so a retried step does no harm."""
    if len(done) != len(raw):
        raise ValueError("not every picture has landed")
    pictures = [get(done[i].sha256) for i in range(len(raw))]
    layers = normalise(raw, pictures, source_w, source_h)
    shas = [keep(layer.png, "image/png") for layer in layers]
    return result_of(layers, shas, source_sha, source_w, source_h, model)
