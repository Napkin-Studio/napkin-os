"""The harness lane's adapter types (production-tool/contracts/README.md, "The adapter interface").

The adapters (runway, mock) are written against these. The relay
sees them through providers/_seam.py, which wraps each one in the relay's own
Protocol (providers/base.py): providerJob dict in, base.Status out.

The relay owns the ledger, quotas, queue, S3 copies and routing. An adapter owns
the exact provider request: field names, mask polarity, explicit audio, and the
provider's error codes mapped onto ours (common.schema.json#/$defs/error).
"""

from __future__ import annotations

import copy
import json
import math
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Literal, Optional, Protocol

from contracts_dir import contracts_dir

# The bundled copy in the Lambda zip, else production-tool/contracts (contracts_dir.py).
CONTRACTS = contracts_dir()

IMAGE_OPS = ("generate", "view", "frame", "region_edit", "frame_edit", "upscale")
VIDEO_OPS = ("clip", "clip_edit")

StatusState = Literal["queued", "running", "done", "failed", "cancelled"]
Kind = Literal["generated", "mock"]


class CapabilityMissing(Exception):
    """The sheet rules the job out. Raised by submit, never a provider call."""


# Who has to act on a failure (features/harness-errors.clan): the provider (an outage, a limit,
# its own failure), the network between us, Napkin (a bug, our own storage) or the participant
# (their input or content). The relay and the UI read it to say whose problem it is.
SOURCES = ("provider", "network", "napkin", "input")
DEFAULT_SOURCE = {"invalid_input": "input", "moderated": "input", "internal": "napkin",
                  "capability_missing": "napkin"}


class ProviderError(Exception):
    """A provider failure, already mapped onto our error codes.

    source: who has to act (SOURCES); by default from the code, provider for the rest.
    accepted: the provider may have taken the job (a 2xx we could not read, a 409 naming
    an in-flight job), so the relay must never send it anywhere else."""

    def __init__(self, code: str, message: str, retryable: bool = False,
                 retry_after_s: Optional[int] = None, provider_code: Optional[str] = None, *,
                 source: Optional[str] = None, accepted: bool = False):
        super().__init__(message)
        self.code, self.message, self.retryable = code, message, retryable
        self.retry_after_s, self.provider_code = retry_after_s, provider_code
        self.source = source or DEFAULT_SOURCE.get(code, "provider")
        if self.source not in SOURCES:
            raise ValueError(f"unknown error source {self.source!r}")
        self.accepted = accepted

    def to_dict(self) -> dict:
        out = {"code": self.code, "message": self.message, "retryable": self.retryable, "source": self.source}
        if self.retry_after_s is not None:
            out["retryAfterS"] = self.retry_after_s
        if self.provider_code:
            out["providerCode"] = self.provider_code
        return out


@dataclass(frozen=True)
class AssetRef:
    """common.schema.json#/$defs/assetRef: an artifact with our CloudFront URL."""
    sha256: str
    url: str
    mime: str


@dataclass(frozen=True)
class Ref:
    sha256: str
    name: str
    role: str


@dataclass
class ProviderJob:
    """director.schema.json#/$defs/providerJob plus its `op`.

    The contract's providerJob carries no `op`, yet an adapter needs it to pick an
    endpoint, so it travels beside the job. Raised with the owner (contract gap).
    """
    op: str
    provider: str
    model: str
    prompt: str
    refs: list[Ref] = field(default_factory=list)
    negative: Optional[str] = None
    first_frame: Optional[str] = None
    last_frame: Optional[str] = None
    mask: Optional[str] = None
    region: Optional[dict] = None
    keyframe: Optional[dict] = None
    angle: Optional[dict] = None
    ratio: Optional[str] = None
    duration_s: Optional[float] = None
    seed: Optional[int] = None
    audio: Optional[bool] = None
    outputs: Optional[int] = None
    strength: Optional[str] = None
    scale: Optional[int] = None  # upscale: how many times each side grows (2 or 4)
    # clip, clip_edit (features/clip-quality.clan): the level and its sheet entry ({level, tier, resolution?,
    # draft?}) the relay resolved, and a draft's Runway task id when Remake as Final promotes it.
    quality: Optional[dict] = None
    draft_task: Optional[str] = None
    # delayer (features/delayering.clan): the split's resolution tier (1k, 1.5k, 2k).
    resolution: Optional[str] = None
    # clip (features/pt-media-inputs.clan, part 2): the video and audio sent as themselves, [{id, kind, use, sha256,
    # url, seconds, window?}], set by the relay from the model's sheet `media` block.
    media: list[dict] = field(default_factory=list)
    # A sound op (features/audio-elevenlabs.clan, audio.provider_job): what the sound adapter reads, {voice, stability,
    # previousText, nextText, previousIds, language, loop, text, recording (a sha256), voices}. None on every other op.
    sound: Optional[dict] = None

    @classmethod
    def from_director(cls, op: str, job: dict) -> "ProviderJob":
        """Build from the director's camelCase providerJob. A clip_edit's source clip may come as
        `video` (director.schema.json) rather than a ref; adapters find it as the `current` ref."""
        refs = [Ref(r["sha256"], r["name"], r["role"]) for r in job.get("refs", [])]
        if job.get("video") and not any(r.sha256 == job["video"] for r in refs):
            refs.insert(0, Ref(job["video"], "current", "current"))
        return cls(
            op=op, provider=job["provider"], model=job["model"], prompt=job["prompt"],
            refs=refs,
            negative=job.get("negative"), first_frame=job.get("firstFrame"),
            last_frame=job.get("lastFrame"), mask=job.get("mask"), region=job.get("region"),
            keyframe=job.get("keyframe"), angle=job.get("angle"), ratio=job.get("ratio"),
            duration_s=job.get("durationS"), seed=job.get("seed"), audio=job.get("audio"),
            outputs=job.get("outputs"), strength=job.get("strength"), scale=job.get("scale"),
            quality=job.get("quality"), draft_task=job.get("draftTask"), resolution=job.get("resolution"),
            media=list(job.get("media") or []), sound=job.get("sound"),
        )


@dataclass
class ProviderOutput:
    """One result. `url` is the provider's (expires); the relay copies it to S3.
    `data` carries the bytes when there is no URL to fetch (the Mock)."""
    url: str
    mime: str
    w: Optional[int] = None
    h: Optional[int] = None
    duration_s: Optional[float] = None
    data: Optional[bytes] = None
    # delayer (features/delayering.clan): how the decomposer described this picture, {name, z, box, boxNorm}
    # (box [left, top, right, bottom] in the base's pixels; the base has none).
    layer: Optional[dict] = None
    size: Optional[int] = None  # in bytes, when the output is already a file in our own store (the sound worker's)


@dataclass
class Status:
    state: StatusState
    queue_position: Optional[int] = None
    outputs: list[ProviderOutput] = field(default_factory=list)
    error: Optional[ProviderError] = None
    kind: Kind = "generated"
    cost_usd: Optional[float] = None
    # A sound op (features/audio-elevenlabs.clan): what came back beside the file, {wordTimes?, heard?, voices?, voiceId?,
    # providerId?}, and the credits the provider said it took.
    facts: Optional[dict] = None
    credits: Optional[float] = None


# The relay resolves a content hash to the CloudFront URL providers read.
AssetResolver = Callable[[str], AssetRef]


class Provider(Protocol):
    name: str

    def capabilities(self) -> dict: ...

    def submit(self, job: ProviderJob) -> str:
        """Send the job and return the provider's request id. Raise CapabilityMissing
        if the sheet rules it out. Never wait for the result here."""
        ...

    def status(self, request_id: str) -> Status: ...

    def cancel(self, request_id: str) -> None: ...


def load_sheet(name: str, root: Path = CONTRACTS) -> dict:
    return json.loads((root / "capabilities" / f"{name}.json").read_text())


# What an alternate may replace at the sheet level (capabilities.schema.json ops[op].alternates).
# mask: Runway's region_edit takes a mask on ideogram_4_5 though the sheet's other models take none
# (features/image-editor.clan).
SHEET_OVERRIDES = ("tagSyntax", "refs", "series", "outputsPerCall", "video", "mask")
DURATION_FIELDS = ("durationsS", "minS", "maxS")


def op_models(sheet: dict, op: str) -> list[str]:
    """The models a participant may pick for `op` on this sheet: its own first, then its alternates."""
    spec = sheet["ops"].get(op)
    if spec is None:
        return []
    return [spec["model"]] + [a["model"] for a in spec.get("alternates", [])]


def effective_sheet(sheet: dict, op: str, model: Optional[str]) -> dict:
    """The sheet as `model` running `op` sees it (features/model-choice.clan).

    For the op's own model (or its regionModel, or None) that is the sheet with the op's own
    tagSyntax, refs, series, outputsPerCall and video where the op sets them. For one of
    the op's alternates it is a copy whose ops[op] holds the alternate's fields (its durations
    replace the op's when it gives any), and whose sheet-level tagSyntax, refs, series,
    outputsPerCall, video and seed are the alternate's where it sets them. The director, the
    capability check, the estimate and the adapter all read this one view. Any other model gets
    the sheet itself."""
    spec = sheet["ops"].get(op)
    if spec is None:
        return sheet
    alt = None
    if model is not None and model not in (spec["model"], spec.get("regionModel")):
        # not a pick when unknown: the relay refuses unknown picks before this, the director checks models
        alt = next((a for a in spec.get("alternates", []) if a["model"] == model), None)
    if alt is None:
        # The op's own model: its own settings over the sheet's (features/default-models.clan).
        own = {k: spec[k] for k in SHEET_OVERRIDES if k in spec}
        if not own:
            return sheet
        out = copy.deepcopy(sheet)
        out["ops"][op] = {k: copy.deepcopy(v) for k, v in spec.items() if k not in SHEET_OVERRIDES}
        out.update(copy.deepcopy(own))
        if "seed" in spec:
            out["seed"] = spec["seed"]
        return out
    out = copy.deepcopy(sheet)
    merged = {k: copy.deepcopy(v) for k, v in alt.items() if k not in SHEET_OVERRIDES}
    if not any(k in alt for k in DURATION_FIELDS):
        merged.update({k: copy.deepcopy(spec[k]) for k in DURATION_FIELDS if k in spec})
    out["ops"][op] = merged
    for key in SHEET_OVERRIDES:
        if key in alt:
            out[key] = copy.deepcopy(alt[key])
    if "seed" in alt:
        out["seed"] = alt["seed"]
    return out


# Clip quality (features/clip-quality.clan): Draft, Standard and Final, each a size the model makes.
QUALITIES = ("draft", "standard", "final")
DEFAULT_QUALITY = "standard"  # a request that names none: today's size


def _op_entries(sheet: dict, op: str) -> list[dict]:
    spec = (sheet.get("ops") or {}).get(op)
    return [] if spec is None else [spec, *spec.get("alternates", [])]


def quality_choice(sheet: dict, op: str, model: Optional[str], level: Optional[str]) -> tuple[str, Optional[str], Optional[dict]]:
    """What runs for `level` on `model` (None: the op's own) for `op`: (model, level, its quality entry).

    A family (Kling O3 Standard and Pro) is one model in sizes: the level picks the member that makes it.
    A level the model (or its family) lacks runs at the nearest level it has. A model with no quality map
    keeps the clip's own size, or has one: (model, None, None). contracts/examples/quality-cases.json holds
    the vectors; web/src/capabilities.ts resolveQuality answers the same."""
    entries = _op_entries(sheet, op)
    if not entries:
        return model or "", None, None
    model = model or entries[0]["model"]
    own = next((e for e in entries if e["model"] == model), None)
    if own is None or not own.get("quality"):
        return model, None, None
    family = own.get("family")
    members = [e for e in entries if family and e.get("family") == family] or [own]
    offered = {lvl: (e["model"], e["quality"][lvl]) for e in members for lvl in QUALITIES if lvl in (e.get("quality") or {})}
    want = level if level in QUALITIES else DEFAULT_QUALITY
    if want not in offered:
        i = QUALITIES.index(want)
        want = min(offered, key=lambda lvl: (abs(QUALITIES.index(lvl) - i), QUALITIES.index(lvl)))
    # The asked model when it makes this level itself, else the member that does.
    run, entry = (model, own["quality"][want]) if want in own["quality"] else offered[want]
    return run, want, entry


def tier_label(tier: Optional[str]) -> Optional[str]:
    """A tier as people read it: 360p, 1080p, 2K, 4K."""
    return None if tier is None else tier[:-1] + "K" if tier.lower().endswith("k") else tier


def nearest_ratio(ratio: str, allowed: tuple[str, ...]) -> str:
    """The allowed W:H closest in shape to `ratio` (plain 4:5 or pixels 896:1152), for endpoints
    that take a fixed list (Gemini 3 Pro's sizes)."""
    if ratio in allowed:
        return ratio
    try:
        w, h = (float(x) for x in ratio.split(":"))
        target = math.log(w / h)
    except (ValueError, ZeroDivisionError):
        return allowed[0]

    def shape(r: str) -> float:
        a, b = (float(x) for x in r.split(":"))
        return abs(math.log(a / b) - target)
    return min(allowed, key=shape)


def check_capabilities(sheet: dict, job: ProviderJob) -> None:
    """Refuse early what the sheet rules out (the director should never ask)."""
    op = sheet["ops"].get(job.op)
    if op is None:
        raise CapabilityMissing(f"{sheet['provider']} does not support {job.op}")
    if job.mask and sheet["mask"] == "none":
        raise CapabilityMissing(f"{sheet['provider']} takes no mask")
    if job.seed is not None and not sheet["seed"]:
        raise CapabilityMissing(f"{sheet['provider']} takes no seed")
    if job.angle and not sheet["angles"]:
        raise CapabilityMissing(f"{sheet['provider']} cannot set a camera angle")
    if job.last_frame and not sheet["video"]["lastFrame"]:
        raise CapabilityMissing(f"{sheet['provider']} takes no last frame")
    if job.first_frame and job.refs and not sheet["video"]["firstFrameWithRefs"] and job.op == "clip":
        raise CapabilityMissing(f"{sheet['provider']} cannot take a first frame together with refs")
    if len(job.refs) > sheet["refs"]["max"]:
        raise CapabilityMissing(f"{sheet['provider']} takes at most {sheet['refs']['max']} refs")
    if sum(r.role == "character" for r in job.refs) > sheet["refs"]["maxCharacter"]:
        raise CapabilityMissing(f"{sheet['provider']} takes at most {sheet['refs']['maxCharacter']} character refs")
    max_object = sheet["refs"].get("maxObject")
    if max_object is not None and sum(r.role != "character" for r in job.refs) > max_object:
        raise CapabilityMissing(f"{sheet['provider']} takes at most {max_object} object refs")
    if job.outputs and job.outputs > sheet["outputsPerCall"]:
        raise CapabilityMissing(f"{sheet['provider']} returns at most {sheet['outputsPerCall']} outputs per call")
    if job.duration_s is not None:
        if "durationsS" in op and job.duration_s not in op["durationsS"]:
            raise CapabilityMissing(f"{job.op} duration must be one of {op['durationsS']}")
        if "minS" in op and job.duration_s < op["minS"] or "maxS" in op and job.duration_s > op["maxS"]:
            raise CapabilityMissing(f"{job.op} duration must be {op.get('minS')}-{op.get('maxS')} s")


def utf16_units(text: str) -> int:
    """A prompt's length as Runway measures it: UTF-16 code units (an emoji outside the BMP is 2).
    The sheet's models[m].promptMax is in these units (promptUnit utf16)."""
    return len(text.encode("utf-16-le")) // 2


def prompt_max(sheet: dict, model: str) -> Optional[int]:
    """The model's prompt limit from the catalogue, or None when the sheet gives none."""
    return ((sheet.get("models") or {}).get(model) or {}).get("promptMax")


def video_audio(job: ProviderJob) -> bool:
    """Audio is always sent explicitly: the job's own switch (relay/sound.py sets it: on only for a clip whose
    shots have a line, a VO or a sound beat, on a model with the switch), else off."""
    return bool(getattr(job, "audio", False))
