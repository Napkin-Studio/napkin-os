"""The read step of a split into layers (features/delayering.clan, phase 2b): Rhea names each layer, sets its kind and
reads the words of lettering layers, in one free Claude call.

A delayer job with input.delayer {step: "read", split_job} reads the split job's Job.layers (contracts/layer-stack
.schema.json $defs.delayerResult) and answers the same result with `read` (one layerRead per layer, by z) and `read_by`.

    reader.read(req, result, fetch, *, effort=None, room_s=None)
        -> {"read": [...], "read_by": "claude" | "rules", "rationale": str, "repeats": [z, ...],
            "_model": str, "_usage": dict | None, "_latencyMs": int}

`fetch(sha256) -> bytes` reads a layer's PNG from the relay's own store only.

`LayerReader` is one call on the director's model port, in the edit planner's shape (editplan.py): its own prompt
(layer_read.v1, the header comment stripped), the schema in code, one try inside the room left (cutdowns.plan_port).
Claude sees one contact sheet (`contact_sheet`: a tile per layer, numbered by z, transparent parts on a grey
checkerboard) and, per layer, the decomposer's name, its box, and the rule's kind and words. The relay settles the answer
(`settle`): every layer once by its z, z 0 the Background, no other background (one per stack, as delayer.normalise
rules), kinds from the list, names and words cut to the contract's lengths, and a lettering layer whose words repeat a
line flagged (`repeats`) and said in the rationale. Claude off, no port, or a failed call: `PassthroughReader`
(delayer.py), read_by "rules", said plainly, with what a failed call spent.
"""

from __future__ import annotations

import io
import logging
import math
import re
import time
from pathlib import Path
from typing import Callable

from delayer import KIND_NAMES, PassthroughReader

log = logging.getLogger("relay.layerread")

PROMPT_VERSION = "layer_read.v1"
PURPOSE = "layer_read"
PROMPTS = Path(__file__).parent / "prompts"
ROOM_S = 52.0
MAX_TOKENS = 8000
EFFORT = "medium"     # absent config.director.efforts.layer_read (owner 2026-12-06: medium for every step)
NAME_MAX = 200        # layerRead.name
WORDS_MAX = 2000      # layerRead.words
TILE_PX = 300
COLS_MAX = 5
FETCH_S = 6.0
KINDS = tuple(KIND_NAMES)
_COMMENT = re.compile(r"\A\s*<!--.*?-->\s*", re.S)
_SENTENCE = re.compile(r"(?<=[.!?])\s+|\n+")


def output_schema() -> dict:
    """What the model answers: per layer, by z, its name, kind, words, whether they repeat, and how sure it is."""
    return {
        "type": "object",
        "properties": {
            "layers": {"type": "array", "maxItems": 25, "items": {
                "type": "object",
                "properties": {
                    "z": {"type": "integer", "minimum": 0, "maximum": 24},
                    "name": {"type": "string", "minLength": 1, "maxLength": NAME_MAX},
                    "kind": {"enum": list(KINDS)},
                    "words": {"type": "string", "maxLength": WORDS_MAX},
                    "repeats": {"type": "boolean"},
                    "confidence": {"enum": ["high", "medium", "low"]},
                },
                "required": ["z", "name", "kind"],
                "additionalProperties": False}},
            "rationale": {"type": "string", "maxLength": 2000},
        },
        "required": ["layers"],
        "additionalProperties": False,
    }


def repeats(words: str | None) -> bool:
    """Whether lettering repeats a line or a sentence (of 8 characters or more) that a picture shows once: Seedream can
    copy a line twice inside one layer (probe B's small print)."""
    seen = set()
    for part in _SENTENCE.split(words or ""):
        key = " ".join(re.sub(r"[^\w\s]", "", part.lower()).split())
        if len(key) < 8:
            continue
        if key in seen:
            return True
        seen.add(key)
    return False


def _checker(w: int, h: int, cell: int = 12):
    from PIL import Image, ImageDraw
    img = Image.new("RGB", (w, h), (214, 214, 214))
    draw = ImageDraw.Draw(img)
    for y in range(0, h, cell):
        for x in range((y // cell) % 2 * cell, w, 2 * cell):
            draw.rectangle((x, y, x + cell - 1, y + cell - 1), fill=(186, 186, 186))
    return img


def contact_sheet(result: dict, fetch: Callable[[str], bytes], tile: int = TILE_PX) -> tuple[bytes, list[int]]:
    """One JPEG: a tile per layer bottom first (z 0, the background, first), each fitted in `tile` px on a grey
    checkerboard, its z in a box in the corner. Returns the picture and the z of each tile drawn (a layer whose PNG
    cannot be read is left out)."""
    from PIL import Image, ImageDraw, ImageFont

    layers = sorted(result.get("layers") or [], key=lambda layer: layer["z"])
    tiles = []
    for layer in layers:
        try:
            img = Image.open(io.BytesIO(fetch(layer["asset"])))
            img.load()
            tiles.append((layer["z"], img.convert("RGBA")))
        except Exception as e:
            log.info("layer %s could not be read for the contact sheet (%s)", layer.get("z"), type(e).__name__)
    if not tiles:
        raise ValueError("no layer could be read")
    cols = min(COLS_MAX, len(tiles))
    rows = math.ceil(len(tiles) / cols)
    gap = 6
    sheet = Image.new("RGB", (cols * tile + (cols + 1) * gap, rows * tile + (rows + 1) * gap), (255, 255, 255))
    font = ImageFont.load_default(size=max(14, tile // 9))
    draw = ImageDraw.Draw(sheet)
    for n, (z, img) in enumerate(tiles):
        x0, y0 = gap + (n % cols) * (tile + gap), gap + (n // cols) * (tile + gap)
        cell = _checker(tile, tile)
        k = min(tile / img.width, tile / img.height)
        fitted = img.resize((max(1, round(img.width * k)), max(1, round(img.height * k))), Image.LANCZOS)
        cell.paste(fitted, ((tile - fitted.width) // 2, (tile - fitted.height) // 2), fitted)
        sheet.paste(cell, (x0, y0))
        label = str(z)
        box = draw.textbbox((0, 0), label, font=font)
        pad = 5
        draw.rectangle((x0, y0, x0 + box[2] - box[0] + 2 * pad, y0 + box[3] - box[1] + 2 * pad), fill=(220, 30, 30))
        draw.text((x0 + pad - box[0], y0 + pad - box[1]), label, fill="white", font=font)
    out = io.BytesIO()
    sheet.save(out, format="JPEG", quality=88)
    return out.getvalue(), [z for z, _ in tiles]


def settle(result: dict, answer: dict) -> tuple[list[dict], list[int], list[str]]:
    """Claude's answer made safe: (one layerRead per layer, by z; the z of lettering that repeats; what the relay
    changed, in plain words). A layer the answer left out keeps the split's own name and kind (confidence low)."""
    rules = {r["z"]: r for r in PassthroughReader().read(result)["read"]}
    given = {}
    for a in answer.get("layers") or []:
        if isinstance(a, dict) and isinstance(a.get("z"), int) and a["z"] not in given:
            given[a["z"]] = a
    read, rep, said = [], [], []
    missing = []
    for layer in sorted(result.get("layers") or [], key=lambda x: x["z"]):
        z = layer["z"]
        a = given.get(z)
        if a is None:
            missing.append(z)
            read.append(rules[z])
            if repeats(layer.get("words")):
                rep.append(z)
            continue
        name = " ".join(str(a.get("name") or "").split())[:NAME_MAX] or layer["name"]
        kind = a.get("kind") if a.get("kind") in KINDS else layer["kind"]
        if z == 0:
            kind, name = "background", "Background"
        elif kind == "background":  # one background per stack: the base
            kind = "object"
        words = str(a.get("words") or "").strip()[:WORDS_MAX] or (layer.get("words") or "")
        item = {"z": z, "name": name, "kind": kind,
                "confidence": a.get("confidence") if a.get("confidence") in ("high", "medium", "low") else "medium"}
        if words:
            item["words"] = words
        read.append(item)
        if a.get("repeats") or repeats(words):
            rep.append(z)
    if missing:
        said.append(f"Layer{'s' if len(missing) > 1 else ''} {', '.join(map(str, missing))} kept the split's own "
                    f"name{'s' if len(missing) > 1 else ''}.")
    by_z = {r["z"]: r for r in read}
    for z in rep:
        said.append(f"Layer {z} ({by_z[z]['name']}) repeats its words: check it before setting it as type.")
    return read, rep, said


def _payload(result: dict) -> dict:
    rules = {r["z"]: r for r in PassthroughReader().read(result)["read"]}
    layers = []
    for layer in sorted(result.get("layers") or [], key=lambda x: x["z"]):
        item = {"z": layer["z"], "box": layer["box"], "kind": layer["kind"], "name": rules[layer["z"]]["name"]}
        if layer.get("model_name"):
            item["modelName"] = layer["model_name"]
        if layer.get("words"):
            item["words"] = layer["words"]
        layers.append(item)
    return {"picture": 1, "source": {"w": result["w"], "h": result["h"]}, "layers": layers, "kinds": list(KINDS)}


class RulesReader:
    """No model (Claude off, or the relay has none): the split's names, the rule's kinds (delayer.PassthroughReader),
    lettering that repeats flagged by rule."""

    model = "rules"
    prompt_version = PROMPT_VERSION

    def read(self, req: dict, result: dict, fetch=None, *, effort: str | None = None, room_s: float | None = None,
             why: str | None = None) -> dict:
        out = PassthroughReader().read(result)
        rep = [layer["z"] for layer in result.get("layers") or [] if repeats(layer.get("words"))]
        said = [why or "Read by rule: the layers keep the names the split gave them."]
        by_z = {r["z"]: r for r in out["read"]}
        said += [f"Layer {z} ({by_z[z]['name']}) repeats its words: check it before setting it as type." for z in rep]
        return {**out, "repeats": rep, "rationale": " ".join(said)[:2000], "_model": self.model, "_usage": None,
                "_latencyMs": 0}


class LayerReader:
    """Rhea on the director's model port: looks at the contact sheet and names, kinds and reads every layer."""

    prompt_version = PROMPT_VERSION
    sees_images = True

    def __init__(self, port, prompt_dir: Path = PROMPTS, prompt_version: str = PROMPT_VERSION,
                 model: Callable[[], str] | None = None, clock=time.monotonic):
        """`model`: the id to ask, read at each read (make() passes the director's per-click model); None: the port's own
        route (the tests)."""
        self.port = port
        self._model = model
        self.prompt_version = prompt_version
        self.clock = clock
        self.system = _COMMENT.sub("", (prompt_dir / f"{prompt_version}.md").read_text()).rstrip() + "\n"
        self.schema = output_schema()

    @property
    def model(self) -> str:
        if self._model:
            return self._model()
        port_model = getattr(self.port, "model", None)
        return port_model if isinstance(port_model, str) else "unknown"

    def read(self, req: dict, result: dict, fetch=None, *, effort: str | None = None, room_s: float | None = None) -> dict:
        """One call; the answer settled. The call failed or ran out of room: the rules, said so, with what it spent."""
        import base64

        from cutdowns import plan_port
        from director.model import Usage

        started = self.clock()
        model = self._model() if self._model else None
        usage = Usage()
        spent = lambda: {"input_tokens": getattr(usage, "input_tokens", 0), "output_tokens": getattr(usage, "output_tokens", 0)}  # noqa: E731
        try:
            picture, _ = contact_sheet(result, fetch)
            images = [{"media_type": "image/jpeg", "data": base64.b64encode(picture).decode()}]
            room = (ROOM_S if room_s is None else room_s) - (self.clock() - started)
            port = plan_port(self.port, room)
            answer = port.call(PURPOSE, self.system, _payload(result), self.schema, usage=usage,
                               attribution=req.get("jobId", PURPOSE), images=images, vision=True,
                               max_tokens=MAX_TOKENS, effort=effort or EFFORT, **({"model": model} if model else {}))
        except Exception as e:
            log.warning("layer read %s: Rhea could not read the layers (%s); the split's names stay", req.get("jobId"),
                        type(e).__name__)
            out = RulesReader().read(req, result, why=f"Rhea could not read the layers ({type(e).__name__}), so they "
                                                     "keep the names the split gave them.")
            out.update({"_model": model or self.model, "_usage": spent(),
                        "_latencyMs": round((self.clock() - started) * 1000)})
            return out
        read, rep, said = settle(result, answer)
        rationale = " ".join([(answer.get("rationale") or "").strip(), *said]).strip()
        return {"read": read, "read_by": "claude", "repeats": rep, "rationale": rationale[:2000],
                "_model": model or self.model, "_usage": spent(), "_latencyMs": round((self.clock() - started) * 1000)}


def make(director) -> RulesReader | LayerReader:
    """The reader on the director's model port with the director's per-click model (as editplan.make does), or the rules
    when the relay has no model."""
    inner = getattr(director, "director", director)   # ClaudeDirector wraps the harness lane's Director
    port = getattr(inner, "port", None)
    if port is None:
        return RulesReader()
    return LayerReader(port, model=lambda: inner.per_click_model)
