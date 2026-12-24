"""The relay: routes, the job ledger, quotas, the fair-share queue and the spend stop.

Storage-agnostic: the Lambda handler (handler.py) and the dev server (local.py)
both build a Relay and call `Relay.http(method, path, headers, body)`.

Job life (states from common.schema.json#/$defs/jobState):
  queued      admitted (quota, in-flight and spend checked) and waiting for a
              provider slot in the global fair-share queue
  submitting  a slot is held; the director and the provider submit are running
  submitted   the provider has it (requestId saved)
  fetching    outputs are being copied to S3 and hashed
  needs_input the director asked (Job.question); uncharged, holding nothing, waiting for
              POST /jobs/{jobId}/answer from anyone in the agency (contract 3)
  completed | failed | cancelled   final
  uncertain   the provider may have taken it with no id saved: never resubmitted there

Runway is the floor of every job (features/runway-fallback.clan). A job's chain is the routing
for the op (or a pick), then Runway, always last. A provider in front of Runway that fails for a
provider or account reason, before or after submit, sends the job to Runway's default model for
the op, once (Job.fallbackFrom and fallbackReason say so). Moderation and invalid input never move.

Every route but GET /health and GET /config takes its person from the identity seam (identity.py,
features/drop-hackathon-extras.clan); no person is a 401. The person's agency is their tenant
(features/os-sign-in.clan): a tenant that is missing from the tenants table or not enabled is a 403
flag_off, the library is the tenant's (shared by everyone in the agency), and
every job carries the internal _tenant.

Each request only ever advances its own job, and the scheduled sweep advances
jobs nobody is polling, so no worker is needed.
"""

from __future__ import annotations

import contextvars
import hashlib
import inspect
import io
import json
import logging
import math
import re
import time
import unicodedata
from datetime import datetime, timezone
from urllib.parse import parse_qs, unquote

import audio
from aspect import crop_png, measure, target_aspect
import dogfood
import hearing
import identity
import jobtrace
import library
import names
import picks
import writer as writers
import connected
import cutdowns
import delayer
import docread
import mediaread
import media_send
from cards import CARD_MODEL
import editplan
import layercompose
import layerread
import picturecheck
import pictures
import sizeplan
import soften
import sameness
import sized
import time_rules
import timeline_layers
import sound
import sounddirector
import mp4
import agent_cost
from blobs import checksum_header
from contracts import Contracts, api
from contracts_dir import contracts_dir, pricing
from director.director import ROOM_S, DirectorError, say_unrecognisable
import shotfit
from director.base import Director, PassthroughDirector, PromptTooOld, fit_duration, new_id
from ledger import DayReached, Ledger, LimitReached, SpendStop
from providers import Registry
from providers.base import CapabilityMissing, Moderated, ProviderError, set_job_context
from providers.types import effective_sheet, op_models, prompt_max, quality_choice, tier_label
from runtime import with_defaults

log = logging.getLogger("relay")

PROVIDER_NAMES = {"runway": "Runway", "mock": "Mock", "elevenlabs": "ElevenLabs"}

# What to change when a step asks for more than the provider takes (features/harness-refusals.clan).
SHEET_HINTS = (
    ("character refs", "Name fewer characters in this shot, or a single view (@maya_front) instead of a whole character (@maya)."),
    (" refs", "Name fewer pictures in this shot."),
    ("needs a mask", "Paint over the area with the brush, or remove the box."),
    ("takes no mask", "Remove the painted area and use a box."),
    ("duration", "Change the shot's length."),
)


def sheet_refusal(op: str, last_error: str, either: bool = False) -> str:
    """The message for a step every provider ruled out on its sheet: what the limit is and what to change.
    Not a Napkin problem and not the person's account; sending it again cannot work.
    either: the floor ruled it out after another provider could not make it."""
    provider, _, reason = last_error.partition(": ")
    reason = reason or last_error
    for subject in (provider, op):  # "runway takes at most 5 character refs", "region_edit needs a mask"
        head, _, rest = reason.partition(" ")
        if subject and head == subject and rest.split(" ", 1)[0] in ("takes", "needs", "cannot", "returns", "does"):
            reason = "it " + rest
    hint = next((h for k, h in SHEET_HINTS if k in reason), "Change the step and send it again.")
    name = PROVIDER_NAMES.get(provider, provider or "The provider")
    if either:
        return f"{name} cannot do this step either: {reason}. {hint}"
    return f"{name} cannot do this {op.replace('_', ' ')}: {reason}. {hint}"


def could_not(provider: str, message: str) -> str:
    """Why a job left a provider for the next one in its chain (Job.fallbackReason)."""
    return f"{PROVIDER_NAMES.get(provider, provider)} could not make it: {message.rstrip('.')}."

def _common_defs() -> dict:
    from contracts_dir import contracts_dir
    return json.loads((contracts_dir() / "common.schema.json").read_text())["$defs"]


_COMMON = _common_defs()
# What every agency gets until its tenant item says otherwise (features/tenant-limits.clan): no cap,
# daily quotas off, Claude on, makers Runway and Google.
SPEND_POLICY = json.loads((contracts_dir() / "spend-policy.json").read_text())
# The plain lines for the agency's limits. No amount and no price: the UI shows none (owner, 2026-10-13).
LIMIT_REACHED = "Your agency's monthly limit is reached, so nothing new can be made this month."
BUDGET_USED = "The generation budget is used up."
CLAUDE_OFF_PLAN = "Dex plans shots with Claude, which your agency has turned off."
CLAUDE_OFF_WRITE = "Skye writes with Claude, which your agency has turned off."
CLAUDE_OFF_READ = "Nell reads files with Claude, which your agency has turned off."
CLAUDE_OFF_SOUND = "Sound is planned and reviewed with Claude, which your agency has turned off."
SOUND_OFF = "Sound is switched off for now."
SOUND_DAY = "Your agency's limit for sound today is reached, so nothing was made. It opens again tomorrow."
SOUND_JOB = "This is over the limit for a single sound, so nothing was made. Make it shorter."
SOUND_CAPS = {"jobCapUsd": 1.0, "dayCapUsd": 5.0}   # config sound, when it says nothing
NOT_OUR_SOUND = "A sound in this mix is not one of yours; upload it first."
# Auto (features/claude-layer.clan): the ops where Dex may pick the model, and what History says when the month's limit left
# room for the routed model only.
AUTO_OPS = ("generate", "frame", "region_edit", "clip")
AUTO_OFF = "Auto was off: this month's limit left room for {label} only."
# Each maker's name for the not_allowed line ("made by Google"), from the notice.
MAKER_NAMES = {e["id"]: e["name"] for e in json.loads((contracts_dir() / "subprocessors.json").read_text())["entries"]}
CONTRACT = _COMMON["contractVersion"]["const"]  # "3"
STALE_BUILD = "This build reads contract 3; reload the page."
# Each op's daily quota class (common opQuotaClass).
QUOTA_CLASS = dict(_COMMON["opQuotaClass"]["const"])
# No provider: the director, the stitch Lambda, Skye (writer.py), Nell reading a document (docread.py), the sound director
# (sounddirector.py) or the mix, which stitch makes.
INTERNAL_OPS = {"shot_list", "stitch", "write", "read", "audio_mix", *audio.CLAUDE_OPS}
# The start of the request a job is being worked in (features/claude-layer.clan): every POST /jobs runs in one Lambda, so
# each Claude step gets what is left of the request's room (REQUEST_ROOM, else director.ROOM_S). None: no request clock.
REQUEST_T0: contextvars.ContextVar[float | None] = contextvars.ContextVar("relay_request_t0", default=None)
# The room of the request being worked, in seconds from its start (UAT 2026-12-07, round 2): the Lambda's own remaining
# time less LAMBDA_RESERVE_S, set by handler.py from the invocation's context (use_lambda_room), so raising the Lambda's
# timeout gives every Claude step more room with no code change. None: director.ROOM_S (the local server, the tests).
REQUEST_ROOM: contextvars.ContextVar[float | None] = contextvars.ContextVar("relay_request_room", default=None)
# What the handler keeps of the Lambda's time for itself: the answer to write and log, after the steps' own reserves
# (60 s less this is director.ROOM_S, the room before the room came from the context).
LAMBDA_RESERVE_S = 8.0


def use_lambda_room(remaining_ms: float | int | None) -> float | None:
    """This request's room from the Lambda's remaining milliseconds (context.get_remaining_time_in_millis()), less
    LAMBDA_RESERVE_S; None (no context, a bad value) keeps director.ROOM_S. Returns the room set."""
    try:
        room = max(0.0, float(remaining_ms) / 1000.0 - LAMBDA_RESERVE_S) if remaining_ms is not None else None
    except (TypeError, ValueError):
        room = None
    REQUEST_ROOM.set(room)
    return room


def call_with(fn, *args, **kw):
    """`fn(*args, **kw)` with only the keywords it takes: an agent built before a keyword (a test double, a passthrough)
    is called as before. A function that takes **kwargs gets them all."""
    try:
        params = inspect.signature(fn).parameters.values()
    except (TypeError, ValueError):
        return fn(*args, **kw)
    if any(p.kind is inspect.Parameter.VAR_KEYWORD for p in params):
        return fn(*args, **kw)
    names_ = {p.name for p in params}
    return fn(*args, **{k: v for k, v in kw.items() if k in names_})

ASSET_HASH = re.compile(r"sha256:[0-9a-f]{64}")


def output_shas(node) -> list[str]:
    """Every sha256 a job's outputs name, nested ones (a plate, a frame) too: the hashes its agency holds."""
    if isinstance(node, dict):
        found = [node["sha256"]] if isinstance(node.get("sha256"), str) and ASSET_HASH.fullmatch(node["sha256"]) else []
        return found + [h for v in node.values() for h in output_shas(v)]
    if isinstance(node, list):
        return [h for v in node for h in output_shas(v)]
    return []


# Ops contract 3 names that this relay does not build yet: 422 capability_missing before quota or spend.
# The Image editor's Remove (relay-api input.remove; features/image-editor-masks-layers.clan, 2026-10-16):
# the person writes nothing, so the relay writes the removal. The director reads them as words that
# remove (director prompt, region_edit), and the passthrough sends them as they are.
REMOVE_WORDS = ("Remove what is inside the masked area completely and fill it with the surrounding background, "
                "continuing its light, texture and perspective, so nothing is left there and nothing new appears.")


def words_for_remove(inp: dict) -> dict:
    """A Remove's input as the director reads it: the removal in words, without the flag."""
    if not inp.get("remove"):
        return inp
    return {**{k: v for k, v in inp.items() if k != "remove"}, "text": REMOVE_WORDS}


BUILT_OPS = {"generate", "view", "shot_list", "frame", "region_edit", "frame_edit", "clip", "clip_edit", "clip_patch",
             "stitch", "write", "upscale", "resize", "cutdown", "read", "delayer", *audio.SOUND_OPS}
# cutout (Remove background) is not built: the editor no longer offers it (owner, 2026-10-16). The op stays
# in the contract for the cut-out jobs older documents hold.
# Ops whose request shows Dex the pictures it is about (features/claude-layer.clan; a frame_edit and a clip_patch fetch their
# own frame, _frame_image).
SEEN_OPS = ("region_edit", "clip", "frame")
# Ops whose job is the picture itself: no words for the director to write (features/image-editor.clan);
# a cutdown's outpaint sends fixed words that ask for new edges only (cutdowns.OUTPAINT_PROMPT).
# A split into layers (features/delayering.clan) sends the person's words to Seedream as they are (else the house words).
NO_DIRECTOR_OPS = {"upscale", "resize", "cutdown", "delayer"}
# Ops with Draft, Standard and Final (features/clip-quality.clan); Remake as Final promotes a draft within this.
QUALITY_OPS = ("clip", "clip_edit")
# Change this… (features/make-and-edit.clan): the op each change runs as, and the jobs a take can be changed from.
REMAKE_OP = {"camera.movement": "clip", "words": "clip", "ask": "clip", "moment": "clip_patch", "feel": "clip_edit"}
REMAKE_PARENTS = ("clip", "clip_edit", "clip_patch")
DRAFT_KEEP_S = 7 * 24 * 3600  # Runway keeps a Seedance 2.5 draft promotable for 7 days (openapi: draftTaskId)
UNBUILT_OPS = set(QUOTA_CLASS) - BUILT_OPS
# Ops whose models the capability sheets list for the Make all sizes method table (features/campaign-formats.clan)
# but no adapter builds yet: none since phase 6 (cutdown's outpaint runs on Aleph 2).
NO_ADAPTER_YET: set[str] = set()
RELAYOUT_NOT_OURS = ("A layer of this size is not one of this project's pictures. Split the master again, then make the "
                     "size again.")
NOT_YET_METHOD = ("{method} comes with a later build of Make all sizes. Change this size's method to Crop, Extend "
                  "or Regenerate, or keep it for when {method} lands.")


def free_request(req: dict) -> bool:
    """Make all sizes' free methods (formats.py): no provider, no spend, no quota, no in-flight place.
    A crop lands in about a second, and a campaign sends twenty at once. A film's plan and its renders
    (cutdowns.py: Dex's beats and crops, stitch's cutdown) are free the same way; only an outpaint is paid. An edit plan
    (a region_edit with input.editPlan, editplan.py; features/claude-layer.clan) is free too: Claude's cost is booked after,
    and so is a picture check (a frame with input.check, picturecheck.py; features/pt-producer.clan)."""
    import formats
    inp = req.get("input") or {}
    if req.get("op") == "region_edit" and inp.get("editPlan"):
        return True
    if req.get("op") == "frame" and inp.get("check"):
        return True
    if req.get("op") == "delayer":  # the read step names a split's layers (features/delayering.clan): Claude's cost after
        return (inp.get("delayer") or {}).get("step") == "read"
    if req.get("op") == "cutdown":
        return (inp.get("cutdown") or {}).get("step", "render") in ("plan", "render")
    rz = inp.get("resize") or {}
    # The size planner's step (features/art-director.clan, slice C) is free the same way: Claude's cost is booked after.
    # A relaid size (features/delayering.clan, phase 2c) is composed here from the master's layers: free the same way; its
    # redrawn background, when the plan asks for one, is its own paid resize (source background) before it.
    return req.get("op") == "resize" and (rz.get("step") == "plan" or rz.get("method") in (*formats.FREE_METHODS, "relayout"))


free_resize = free_request  # the name the size steps knew it by


def crew_for(op: str, inp: dict | None = None) -> str:
    """Who works an op (ui-behaviour 5.1; clan-store's attribution.crewFor). A picture check is Dex's."""
    if op == "frame" and (inp or {}).get("check"):
        return "dex"
    return {"shot_list": "dex", "frame_edit": "dex", "write": "skye", "cutout": "rhea", "upscale": "rhea",
            "region_edit": "rhea", "clip_patch": "edie", "stitch": "edie", "cutdown": "edie", "read": "ellis",
            "delayer": "rhea", "sound_plan": "dex", "readings": "dex", "sound_review": "jude", "listen": "ellis",
            "audio_mix": "edie"}.get(op, "wren")


def auto_eligible(op: str, inp: dict) -> bool:
    """Auto may pick the model (features/claude-layer.clan): generate, frame, region_edit, and a clip made alone or between
    two frames (no take, take_refs or redo window: those keep the rule's model). Never a step of an edit plan or a check."""
    if op not in AUTO_OPS or inp.get("planned") or inp.get("editPlan") or inp.get("check"):
        return False
    return op != "clip" or connected.mode_of(inp) in (None, "frames")
TERMINAL = {"completed", "failed", "cancelled", "uncertain"}

def whole_picture_models(sheet: dict, op: str) -> list[str]:
    """The models of `op` that change a picture from words alone, with no mask (sheet mask "none"), in the
    sheet's order: the op's own model first, then its alternates (features/frame-edit-or-redraw.clan)."""
    spec = (sheet.get("ops") or {}).get(op) or {}
    if not spec:
        return []
    own = spec.get("mask", sheet.get("mask", "none"))
    rows = [(spec["model"], own), *((a["model"], a.get("mask", own)) for a in spec.get("alternates", []))]
    return [m for m, mask in rows if mask == "none"]

# The provider every job falls back to, once, when the op routes to it (features/runway-fallback.clan).
FLOOR = "runway"
NO_FALLBACK = {"moderated", "invalid_input"}  # the floor would refuse the same
UNKNOWN_PRICE_USD = 1.0      # reserved for an op whose sheet has no price
# How long a queued job may wait for a free provider slot, per class, when config.json sets no queueTimeoutS.
QUEUE_TIMEOUT_S = {"image": 1800, "video": 1800, "audio": 1800}
AUDIO_TIMEOUT_S = 960        # the sound worker's 900 s and a minute (infra worker.tf), when config names none
NOT_ON = "The Production Tool is not on for your agency yet."
TENANT_TTL_S = 30
KEY = re.compile(r"^[a-z][a-z0-9]{1,23}$")
ASSET_SHA = re.compile(r"^(?:sha256:)?([0-9a-f]{64})$")
NO_PICTURE = "No such picture."
SUBMITTING_STALE_S = 120       # a submit that never came back
STITCH_BAD_CLIP = "bad_clip"   # stitch.py: a clip it could not read (the result names which)
# The stitch Lambda's limit (its timeout, STITCH_TIMEOUT_S from infra/envs/hackathon/lambda.tf) and the time after it the
# relay still waits for its result (UAT 2026-12-11, #105/#106): stitch stops ffmpeg before the limit and writes an error,
# so a render with no result by then was killed, and the relay says so instead of waiting out jobTimeoutS.
STITCH_TIMEOUT_S = 600
STITCH_REPORT_S = 60
FETCH_LEASE_S = 90
MAX_FETCH_ATTEMPTS = 3
STATUS_ERRORS = {
    "invalid_input": 400, "unauthorised": 401, "blocked": 403, "flag_off": 403, "not_allowed": 403,
    "quota_exhausted": 429, "queue_full": 429, "limit_reached": 429, "spend_stop": 503, "capability_missing": 422,
    "moderated": 422, "provider_failed": 502, "provider_unavailable": 503, "timeout": 504,
    "uncertain": 409, "conflict": 409, "internal": 500,
}

# ── Fix this moment (features/clip-moment-edit.clan) ─────────────────────────
# A clip_patch is one job in three stages: stitch reads the take (and on a cut send cuts the window out),
# the model remakes the window (a range send: the whole take, with the window as the keyframe's range,
# owner 2026-10-14), and stitch splices the window back. Each stage has its own clock.
CUT_TIMEOUT_S = 120
LOOK_STALE_S = 90  # a media read's look (one Claude call, mediaread.LOOK_S) whose process went away is taken again
SPLICE_TIMEOUT_S = 180
SPLICE_TRIES = 2  # a failed splice is tried once more, then the job fails with the model's output kept
PATCH_DEFAULTS = {"model": None, "contextS": 0, "crossfadeS": 0.25, "seamMin": 0.85}
PATCH_BUSY = "A fix is already running on this take ({window}). Wait for it to land, then fix again."
PATCH_UNAVAILABLE = ("Aleph 2 on Runway isn't available on our account right now, so nothing was made. "
                     "Try again later, or remake the whole clip.")
# Delayering (features/delayering.clan): what a split or a read of one says when it cannot be made.
SPLIT_NOT_OURS = "Rhea splits only pictures this project holds. Upload the picture first."
READ_NO_SPLIT = "Rhea reads the layers of a finished split of this project's. Split the picture first."
LAND_RESERVE_S = 8.0  # a split's land starts no new copy or layer with less than this left of the request's room
PATCH_SPLICE_FAILED = "The fix was made, but it could not be put back into the take. Fix this moment again."


def mss(s: float) -> str:
    return f"{int(s) // 60}:{int(s) % 60:02d}"


def provider_op_for(op: str, spec: dict | None) -> str:
    """The op the provider's adapter runs for a job (features/clip-moment-edit.clan): a clip_patch runs
    as clip_edit (Aleph 2 edits the cut), or as clip for a model that makes the window from its first and
    last frames (an alternate with mode first_last, Veo 3.1). Every other op runs as itself, so no
    clip_patch ever reaches an adapter, whose unknown ops fall through to its image builder."""
    if op != "clip_patch":
        return op
    return "clip" if (spec or {}).get("mode") == "first_last" else "clip_edit"



def _with_agent(cost: dict) -> float | None:
    """The job's cost as recorded: the provider's (confirmed, else reserved) plus its agents' Claude calls."""
    base = cost.get("confirmed", cost.get("reserved"))
    agent = float(cost.get("agentUsd") or 0)
    if base is None and not agent:
        return None
    return round(float(base or 0) + agent, 6)

def _usage_block(usage) -> dict | None:
    """A model call's usage as the job record keeps it (director.schema agentBlock.usage), or None."""
    if not usage:
        return None
    get = usage.get if isinstance(usage, dict) else (lambda k, d=None: getattr(usage, k, d))
    out = {}
    for src, dst in (("input_tokens", "inputTokens"), ("output_tokens", "outputTokens"),
                     ("cache_read_input_tokens", "cacheReadTokens"), ("cache_creation_input_tokens", "cacheWriteTokens")):
        v = get(src, None)
        if isinstance(v, (int, float)) and v >= 0:
            out[dst] = int(v)
    return out or None


class Raw:
    """A response that is not JSON (GET /assets/{sha}: a redirect), with its own headers."""

    def __init__(self, data: bytes, mime: str, headers: dict | None = None):
        self.data, self.mime, self.headers = data, mime, headers or {}


class ApiError(Exception):
    def __init__(self, code: str, message: str, *, retryable: bool = False,
                 retry_after: int | None = None, status: int | None = None):
        super().__init__(message)
        self.code, self.message, self.retryable, self.retry_after = code, message, retryable, retry_after
        self.status = status or STATUS_ERRORS[code]

    def body(self) -> dict:
        err = {"code": self.code, "message": self.message, "retryable": self.retryable}
        if self.retry_after is not None:
            err["retryAfterS"] = self.retry_after
        return {"error": err}


def iso(ts: float) -> str:
    return datetime.fromtimestamp(ts, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_iso(s: str) -> float:
    return datetime.strptime(s, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc).timestamp()


def same_text(s: str) -> str:
    """One spelling for a team or a name: Unicode NFKC, case folded, runs of spaces as one, trimmed.
    'Blue Herons', 'blue  herons' and 'BLUE HERONS' are one team; 'ｔｅａｍ' is 'team'."""
    return " ".join(unicodedata.normalize("NFKC", s).casefold().split())


def participant_id(team: str, handle: str) -> str:
    """The team name and the name together, in one spelling (features/personal-workspaces.clan): two
    Mayas in different teams are two workspaces. The team only makes the workspace unique; nothing is shared."""
    return "p_" + hashlib.sha256(f"{same_text(team)}/{same_text(handle)}".encode()).hexdigest()[:10]


def blocked_keys(team: str | None, handle: str) -> list[str]:
    """What a block can name: the person (team/name), or a name in every team."""
    return [handle] + ([f"{same_text(team)}/{same_text(handle)}"] if team else [])


def asset_refs(node) -> list[dict]:
    """Every assetRef ({sha256, url, mime}) anywhere in a job input."""
    found = []
    if isinstance(node, dict):
        if isinstance(node.get("sha256"), str) and isinstance(node.get("url"), str):
            found.append(node)
        for v in node.values():
            if isinstance(v, (dict, list)):
                found += asset_refs(v)
    elif isinstance(node, list):
        for v in node:
            found += asset_refs(v)
    return found


def input_hashes(inp: dict) -> list[str]:
    """The hashes a job takes in: every assetRef, and a split's picture (input.delayer.image names it by hash alone)."""
    found = {a["sha256"] for a in asset_refs(inp)}
    image = (inp.get("delayer") or {}).get("image")
    if isinstance(image, str) and ASSET_HASH.fullmatch(image):
        found.add(image)
    return sorted(found)


def public(job: dict) -> dict:
    return {k: v for k, v in job.items() if not k.startswith("_") and v is not None}


class Relay:
    def __init__(self, *, store, blobs, registry: Registry, director: Director, config,
                 contracts: Contracts | None = None, clock=time.time, stitch=None, cards=None,
                 who=identity.who, writer=None, cutter=None, planner=None, stitch_timeout_s: int | None = None):
        """config: () -> config.json dict (cached by the caller); read through runtime.with_defaults, so
        every op is routed and every flag set (features/config-defaults.clan).
        stitch: (payload dict) -> None, starts the stitch Lambda asynchronously.
        stitch_timeout_s: the stitch Lambda's timeout (STITCH_TIMEOUT_S when None): how long a render may run.
        cards: cards.Cards, what each ref picture shows, for the director (None: no model, no cards).
        who: (method, path_and_query, headers, body) -> {"pid", "h", "t", "name"?, "tenant"} or None,
        the identity seam (identity.py).
"""
        self.store, self.blobs, self.registry, self.director = store, blobs, registry, director
        self.stitch_timeout_s = int(stitch_timeout_s or STITCH_TIMEOUT_S)
        # Skye (write): on the director's model port, or the passthrough without one (writer.py).
        self.writer = writer if writer is not None else writers.make(director)
        # Dex's cutdown plans (cutdowns.py): on the director's model port, or the passthrough without one.
        self.cutter = cutter if cutter is not None else cutdowns.make(director)
        # The size planner (sizeplan.py; features/art-director.clan): the same port, or the rules without one.
        self.planner = planner if planner is not None else sizeplan.make(director)
        # The layer bytes a relayout reads, kept while the Lambda is warm (layercompose.AssetCache; owner 2026-12-07).
        self.layer_bytes = layercompose.AssetCache(layercompose.LAYER_CACHE_MB * 1024 * 1024)
        self.config = lambda: with_defaults(config())
        self.who = who
        self.contracts = contracts or Contracts()
        self.clock = clock
        self.stitch = stitch
        self.cards = cards
        self.dogfood = dogfood.Dogfood(blobs, clock)
        self.ledger = Ledger(store, clock)
        self._tenants: dict[str, tuple[float, dict | None]] = {}

    # ── HTTP ────────────────────────────────────────────────────────────────
    def http(self, method: str, path: str, headers: dict, body: bytes | None,
             query: str = "") -> tuple[int, dict | Raw | None, dict]:
        """Returns (status, body, log fields); the body is a JSON dict, Raw bytes, or None. Never raises.
        path is the raw path the relay received, query its raw query string (no '?')."""
        start = self.clock()
        ctx: dict = {"method": method, "route": path}
        try:
            status, out = self._route(method.upper(), path, {k.lower(): v for k, v in headers.items()}, body, ctx,
                                      query)
        except ApiError as e:
            status, out = e.status, e.body()
            ctx["error"] = e.code
        except Exception:
            log.exception("internal error")
            status, out = 500, ApiError("internal", "Something went wrong in the relay.", retryable=True).body()
            ctx["error"] = "internal"
        ctx["status"] = status
        ctx["latencyMs"] = int((self.clock() - start) * 1000)
        if isinstance(out, dict) and "state" in out:
            ctx["state"] = out["state"]
            ctx.setdefault("jobId", out.get("jobId"))
            ctx.setdefault("op", out.get("op"))
            ctx["provider"] = out.get("provider")
            ctx["model"] = out.get("model")
            cost = out.get("cost") or {}
            ctx["costUsd"] = _with_agent(cost)
            if out.get("error"):
                ctx["error"] = out["error"]["code"]
            if out["state"] in TERMINAL and out.get("updatedAt"):
                ctx["jobS"] = parse_iso(out["updatedAt"]) - parse_iso(out["createdAt"])
        who = ctx.pop("_who", None)
        if who:
            self._dog_request(who, method.upper(), path, headers, body, status, out, ctx)
        return status, out, ctx

    def _route(self, method, path, headers, body, ctx, query=""):
        signed = path + (f"?{query}" if query else "")  # what napkin-web's assertion names
        if path.startswith("/api/"):
            path = path[4:]
        path = path.rstrip("/") or "/"
        if method == "GET" and path == "/config":
            return 200, self.config()
        if method == "GET" and path == "/health":
            return 200, {"ok": True}
        who = self._auth(method, signed, headers, body)
        ctx["participant"] = who["pid"]
        ctx["doc"] = who.get("doc")
        ctx["tenant"] = who["tenant"]["id"]
        self._tenant_on(who)
        ctx["_who"] = who
        if method == "GET" and path == "/me":
            return 200, self.me(who)
        if path.startswith("/dogfood/"):
            return self.dogfood_route(who, method, path, body)
        if method == "POST" and path == "/uploads":
            self._not_blocked(who)
            return 200, self.upload(who, self._json(body, "UploadRequest"))
        if method == "POST" and path == "/jobs":
            self._not_blocked(who)
            req = self._json(body, "JobRequest")
            ctx["jobId"], ctx["op"] = req["jobId"], req["op"]
            if req.get("modelChoice"):  # what the person picked, beside where it ran
                ctx["pick"] = f'{req["modelChoice"]["provider"]}:{req["modelChoice"]["model"]}'
            return 200, public(self.create_job(who, req))
        if path.startswith("/jobs/"):
            job_id, _, sub = path[len("/jobs/"):].partition("/")
            ctx["jobId"] = job_id
            job = self._tenant_job(who, job_id)
            if sub == "answer" and method == "POST":
                self._not_blocked(who)
                return self.answer(who, job, self._json(body, "JobAnswer"))
            if sub:
                raise ApiError("invalid_input", f"No route {method} {path}.", status=404)
            if method == "GET":
                return 200, public(self.advance(job))
            if method == "DELETE":
                return 200, public(self.cancel(job))
        if path == "/library" or path.startswith("/library/"):
            return 200, self.library_route(who, method, path, body, ctx)
        if method == "GET" and path.startswith("/assets/"):
            return self.asset(who, path[len("/assets/"):], query, ctx)
        if method == "POST" and path == "/log":
            entry = self._json(body, "LogEntry")
            ctx.update({"clientLevel": entry["level"], "clientMessage": entry["message"][:500],
                        "jobId": entry.get("jobId"), "node": entry.get("node"), "browser": entry.get("browser")})
            if entry.get("stack"):
                ctx["clientStack"] = entry["stack"][:2000]
            return 204, None
        raise ApiError("invalid_input", f"No route {method} {path}.", status=404)

    def _json(self, body: bytes | None, schema: str) -> dict:
        try:
            data = json.loads(body or b"null")
        except (ValueError, UnicodeDecodeError):
            raise ApiError("invalid_input", "The body is not JSON.") from None
        try:  # half an emoji (a lone surrogate) is valid JSON but not UTF-8: it broke the job later, as "uncertain"
            json.dumps(data, ensure_ascii=False).encode("utf-8")
        except UnicodeEncodeError:
            raise ApiError("invalid_input", "The text has a broken character in it (half an emoji). "
                           "Delete the last character and type it again.") from None
        # A page from an older build (contract 2) is told to reload, before its body is read any further.
        if schema in ("JobRequest", "JobAnswer") and isinstance(data, dict) and data.get("contractVersion") != CONTRACT:
            raise ApiError("invalid_input", STALE_BUILD)
        errors = self.contracts.errors(api(schema), data)
        if errors:
            raise ApiError("invalid_input", f"Invalid {schema}: {errors[0]}")
        return data

    def _auth(self, method: str, signed: str, headers: dict, body: bytes | None) -> dict:
        """The person from the identity seam; fails closed (features/drop-hackathon-extras.clan)."""
        try:
            who = self.who(method, signed, headers, body)
        except identity.Forbidden:
            raise ApiError("not_allowed", "That identity claim is not one this relay will act on.") from None
        if not who:
            raise ApiError("unauthorised", "Sign in to use the Production Tool.")
        return who

    def _tenant(self, tenant_id: str) -> dict | None:
        """The tenant's item from the tenants table, cached for 30 s (features/os-sign-in.clan).
        tenant-limits reads its cap and allowlist through here too."""
        now = self.clock()
        hit = self._tenants.get(tenant_id)
        if hit and now - hit[0] < TENANT_TTL_S:
            return hit[1]
        item = self.store.tenant(tenant_id)
        self._tenants[tenant_id] = (now, item)
        return item

    def _policy(self, tenant_id: str | None) -> dict:
        """The agency's limits and allowlist (features/tenant-limits.clan): each field from its tenant
        item when the item holds it, else contracts/spend-policy.json's. {cap, dailyQuotas, allow}."""
        item = (self._tenant(tenant_id) if tenant_id else None) or {}
        allow = item.get("allow") if isinstance(item.get("allow"), dict) else SPEND_POLICY["allow"]
        cap = item["capUsdMonthly"] if "capUsdMonthly" in item else SPEND_POLICY["capUsdMonthly"]
        return {"cap": None if cap is None else float(cap),
                "dailyQuotas": bool(item.get("dailyQuotas", SPEND_POLICY["dailyQuotas"])),
                "allow": {"claude": bool(allow.get("claude", False)),
                          "makers": [m for m in allow.get("makers") or [] if isinstance(m, str)]}}

    @staticmethod
    def _maker_on(maker: str | None, allow: dict) -> bool:
        """An unknown maker is off; Napkin's own (the mock) is always on."""
        return bool(maker) and (maker in allow["makers"] or maker in SPEND_POLICY["alwaysAllowed"])

    def _model_on(self, provider: str, model: str, allow: dict) -> bool:
        sheet = self.registry.sheet(provider) or {}
        return self._maker_on(((sheet.get("models") or {}).get(model) or {}).get("maker"), allow)

    def _run_model(self, provider: str, op: str, pick: dict | None, inp: dict, allow: dict,
                   level: str | None = None) -> str | None:
        """The model `provider` runs `op` with, for this agency: the pick on its own provider, else the
        op's own model, else the op's first alternate whose maker the agency allows. None: nothing it
        allows (the provider leaves the chain). `level` (features/clip-quality.clan) picks the member of a
        family that makes it (Kling O3 Final runs klingO3_pro)."""
        sheet = self.registry.sheet(provider)
        spec = ((sheet or {}).get("ops") or {}).get(op)
        if spec is None:
            return None
        if op == "region_edit" and not (inp.get("region") or inp.get("mask")):
            # A change to the whole picture with nothing marked runs on a model that edits from words alone.
            # A mask model (Ideogram 4.5) given no mask returned the frame unchanged, and charged for it
            # (2026-11-17; features/frame-edit-or-redraw.clan).
            whole = [m for m in whole_picture_models(sheet, op) if self._model_on(provider, m, allow)]
            if whole:
                return pick["model"] if pick and pick["provider"] == provider and pick["model"] in whole else whole[0]
        if op in audio.PROVIDER_OPS and not pick:  # a voice line names its voice's model; the mock speaks for any
            model = inp["model"] if inp.get("model") in op_models(sheet, op) else spec["model"]
            return model if self._model_on(provider, model, allow) else None
        if pick and pick["provider"] == provider:
            model = pick["model"] if self._model_on(provider, pick["model"], allow) else None
        elif op == "clip_edit" and (inp.get("region") or inp.get("mask")) and spec.get("regionModel"):
            return spec["regionModel"] if self._model_on(provider, spec["regionModel"], allow) else None
        elif op == "delayer" and (inp.get("delayer") or {}).get("model") in op_models(sheet, op):
            # A split names its model in input.delayer.model (features/delayering.clan): Seedream 5 Pro Layers, the alternate.
            named = inp["delayer"]["model"]
            return named if self._model_on(provider, named, allow) else None
        elif op == "resize":  # the size's method names the model (the op's own, or the alternate for it)
            method = (inp.get("resize") or {}).get("method")
            models = [s["model"] for s in [spec, *spec.get("alternates", [])]
                      if s.get("method") == method and s.get("model") and self._model_on(provider, s["model"], allow)]
            if not models:
                return None
            # A redraw with no model named runs on the sheet's first for the method (Gemini 3 Pro): the model is picked
            # for quality by the planner and sent as the pick, never chosen here by its ratios (owner, 2026-12-06).
            return models[0]
        else:
            model = next((m for m in op_models(sheet, op) if self._model_on(provider, m, allow)), None)
        if model is None or op not in QUALITY_OPS:
            return model
        sized = quality_choice(sheet, op, model, level)[0]
        return sized if self._model_on(provider, sized, allow) else model

    def _level(self, job: dict) -> str | None:
        return job["_req"].get("quality")

    def _picked(self, job: dict, provider: str) -> str | None:
        """What effective_sheet takes for `provider`: the model to run when it is not the op's own."""
        op = self._runs_as(job)
        model = self._run_model(provider, op, job["_req"].get("modelChoice"), job["_req"].get("input") or {},
                                self._policy(job.get("_tenant"))["allow"], self._level(job))
        spec = ((self.registry.sheet(provider) or {}).get("ops") or {}).get(op) or {}
        return None if model in (None, spec.get("model"), spec.get("regionModel")) else model

    def _tenant_on(self, who: dict) -> None:
        """Only the agencies Napkin has turned on (fail closed: a missing item is off)."""
        item = self._tenant(who["tenant"]["id"])
        if not item or not item.get("enabled"):
            raise ApiError("flag_off", NOT_ON)

    @staticmethod
    def _workspace(who: dict) -> str:
        """Where the person's library lives: their agency's (tenants/{id}/)."""
        return who["tenant"]["id"]

    def _not_blocked(self, who: dict) -> None:
        if any(self.store.is_blocked(k) for k in blocked_keys(who.get("t"), who["h"])):
            raise ApiError("blocked", "This name has been blocked.")

    def _tenant_job(self, who: dict, job_id: str) -> dict:
        """A job of the person's agency: anyone in it may read it, stop it and answer its question
        (ui-behaviour 4.3, 4.7); its cost stays on its starter's budget."""
        job = self.store.get_job(job_id)
        if not job or job.get("_tenant") != who["tenant"]["id"]:
            raise ApiError("invalid_input", "No such job.", status=404)
        return job

    # ── the beta's record (dogfood.py, features/production-tool-dogfood.clan) ──
    def _dog_on(self) -> bool:
        try:
            return self.config()["flags"]["dogfood"]
        except Exception:
            return False

    def _dog(self, write) -> None:
        """Run one write to the record; recording never fails or slows what the person asked."""
        try:
            write()
        except Exception:
            log.exception("dogfood: write failed")

    def dogfood_route(self, who: dict, method: str, path: str, body: bytes | None) -> tuple[int, dict | None]:
        if not self._dog_on():
            raise ApiError("invalid_input", "This build does not record.", status=404)
        if method == "POST" and path == "/dogfood/consent":
            self._not_blocked(who)
            self.dogfood.consent(who)
            return 204, None
        if method == "POST" and path == "/dogfood/events":
            if not self.dogfood.consented(who["pid"]):
                raise ApiError("unauthorised", "Read the beta notice first.", status=403)
            if len(body or b"") > dogfood.BATCH_BYTES:
                raise ApiError("invalid_input", "The batch is too large.", status=413)
            batch = self._json(body, "DogfoodBatch")
            self.dogfood.write_batch(who["pid"], batch["events"])
            return 204, None
        raise ApiError("invalid_input", f"No route {method} {path}.", status=404)

    def _dog_request(self, who: dict, method: str, path: str, headers: dict, body: bytes | None,
                     status: int, out: dict | None, ctx: dict) -> None:
        """What the person sent: every write and every refusal, never a read that worked (polls,
        config, the library index) and never a header."""
        route = (path[4:] if path.startswith("/api/") else path).rstrip("/") or "/"
        if route.startswith("/dogfood/") or (method == "GET" and status < 400):
            return
        if not self._dog_on() or not self.dogfood.consented(who["pid"]):
            return
        pid = who["pid"]
        heads = {k.lower(): v for k, v in headers.items()}
        if route == "/log" and status < 400:
            try:
                entry = json.loads(body or b"{}")
            except ValueError:
                entry = {}
            self._dog(lambda: self.dogfood.record(pid, "report", str(entry.get("level", "report")), entry))
            return
        if route == "/jobs" and method == "POST" and ((out or {}).get("error") or {}).get("code") == "queue_full":
            # The runner sends it again until a place frees: one 'queued' change, folded after that.
            self._dog(lambda: self.dogfood.record(pid, "job", "queued", {
                "jobId": ctx.get("jobId"), "op": ctx.get("op"), "waiting": "queue_full", "status": status}))
            return
        name = route
        project = heads.get("x-project-id")
        for prefix, label in (("/jobs/", "/jobs/{id}"), ("/library/", "/library/{shelf}/{key}"), ("/assets/", "/assets/{sha}")):
            if route.startswith(prefix):
                name = label
        if route.startswith("/jobs/") and route.endswith("/answer"):
            name = "/jobs/{id}/answer"
        data = {"status": status, "latencyMs": ctx.get("latencyMs")}
        for k in ("error", "jobId", "op", "pick", "libraryKey"):
            if ctx.get(k) is not None:
                data[k] = ctx[k]
        if route == "/jobs":
            kept, briefed = dogfood.without_brief(body or b"")
            kept, contexted = dogfood.without_context(kept)
            data["body"] = dogfood.body_value(kept)
            if briefed:
                data["brief"] = True  # a brief went with it; its words stay out of the record
            if contexted:
                data["context"] = True  # brand rules or documents went with it; their words stay out too
        elif route.startswith("/library/"):
            data["body"] = dogfood.body_value(body or b"")
        elif body:
            data["bytes"] = len(body)
        self._dog(lambda: self.dogfood.record(pid, "request", f"{method} {name}", data, project=project))

    def _dog_job(self, job: dict, before: str | None) -> None:
        """A job changed state: one event with where it ran, why it moved, and what it cost."""
        if not self._dog_on():
            return
        pid = job["participantId"]
        if not self.dogfood.consented(pid):
            return
        data: dict = {"jobId": job["jobId"], "op": job["op"], "from": before}
        pick = (job.get("_req") or {}).get("modelChoice")
        if pick:
            data["pick"] = f'{pick["provider"]}:{pick["model"]}'
        for k in ("provider", "model", "fallbackFrom", "fallbackReason", "error"):
            if job.get(k) is not None:
                data[k] = job[k]
        cost = job.get("cost") or {}
        if cost.get("confirmed") is not None or cost.get("reserved") or cost.get("agentUsd"):
            data["costUsd"] = _with_agent(cost)
        block = job.get("director")
        if block:
            data["director"] = {"model": block.get("model"), "promptVersion": block.get("promptVersion"),
                                "latencyMs": block.get("latencyMs"), "rationale": (block.get("rationale") or "")[:2000],
                                "cards": len(block.get("cards") or [])}
        if job["state"] in TERMINAL and job.get("createdAt") and job.get("updatedAt"):
            data["jobS"] = round(parse_iso(job["updatedAt"]) - parse_iso(job["createdAt"]), 1)
        self._dog(lambda: self.dogfood.record(pid, "job", job["state"], data))

    # ── the person and uploads ──────────────────────────────────────────────
    def me(self, who: dict) -> dict:
        """GET /me (relay-api.schema.json#/$defs/Me): who the seam says is asking, their tenant, and
        the agency's workspace."""
        pid = who["pid"]
        workspace = self._workspace(who)
        policy = self._policy(who["tenant"]["id"])
        out = {"participantId": pid, "handle": who["h"], "team": who.get("t") or "", "workspace": workspace,
               "tenant": dict(who["tenant"]), "allow": policy["allow"],
               "quotas": self.remaining(pid) if policy["dailyQuotas"] else None}
        if who.get("name"):
            out["name"] = who["name"]
        if self._dog_on():
            out["dogfood"] = {"consented": self.dogfood.consented(pid)}
        return out

    def _day(self) -> str:
        return iso(self.clock())[:10]

    def remaining(self, pid: str) -> dict:
        quotas = self.config()["quotas"]
        used = self.store.counters(f"{pid}#{self._day()}")
        return {c: max(0, int(quotas[c] - used.get(c, 0))) for c in ("image", "video", "render")}

    def upload(self, who: dict, req: dict) -> dict:
        """POST /uploads. An agency is told that bytes exist only when it holds them (has#: it uploaded
        them first, or the relay made them for it), so no agency learns of another's file; anyone else
        gets a PUT bound to the hash, which S3 refuses for other bytes (features/tenant-limits.clan)."""
        tenant, sha = who["tenant"]["id"], req["sha256"]
        key = f"in/{sha}"
        url = self.blobs.public_url(key)
        if self.store.holds(tenant, sha):
            if self.blobs.exists(key):
                return {"exists": True, "url": url}
            made = f"out/{sha}"  # the relay made it: the browser need not send it back
            if self.blobs.exists(made):
                return {"exists": True, "url": self.blobs.public_url(made)}
        elif not self.blobs.exists(key):
            self.store.hold(tenant, sha)  # the first upload of these bytes: its agency holds them
        return {"exists": False, "putUrl": self.blobs.presign_put(key, req["mime"], sha),
                "putHeaders": {"x-amz-checksum-sha256": checksum_header(sha)}, "url": url}

    def asset(self, who: dict, name: str, query: str, ctx: dict) -> tuple[int, Raw]:
        """GET /assets/{sha256}[?w=480|1200|2400] (features/prod-assets-route.clan): a 302 to the picture's
        URL for an agency that holds it (has#, the rule POST /uploads uses); 404 NO_PICTURE for an unknown
        hash, another agency's, or held bytes that are gone, alike, so no agency learns another's file
        exists. w: a copy at most that wide (sized.py), made once and kept at out/w<w>/<sha>."""
        m = ASSET_SHA.match(unquote(name))
        if not m:
            raise ApiError("invalid_input", NO_PICTURE, status=404)
        sha = f"sha256:{m.group(1)}"
        ctx["sha256"] = sha
        w = None
        if query:
            ws = parse_qs(query).get("w")
            if ws:
                if not ws[0].isdigit() or int(ws[0]) not in sized.WIDTHS:
                    raise ApiError("invalid_input", f"w is one of {', '.join(map(str, sized.WIDTHS))}.")
                w = int(ws[0])
        if not self.store.holds(who["tenant"]["id"], sha):
            raise ApiError("invalid_input", NO_PICTURE, status=404)
        key = next((k for k in (f"in/{sha}", f"out/{sha}") if self.blobs.exists(k)), None)
        if key is None:
            raise ApiError("invalid_input", NO_PICTURE, status=404)
        if w:
            key = self._asset_sized(key, sha, w)
        return 302, Raw(b"", "text/plain", {"Location": self._asset_url(key)})

    def _asset_url(self, key: str) -> str:
        """Where a browser reads a held picture: its CloudFront URL, as providers and the tool read in/ and
        out/ (CORS for the studio origins). The one place to switch to a presigned URL if they go private."""
        return self.blobs.public_url(key)

    def _asset_sized(self, key: str, sha: str, w: int) -> str:
        """The key of the picture at most w wide: kept from an earlier ask, else made now. A file that is
        not a picture Pillow reads (a film, a broken file) is served as it is."""
        made = sized.derived_key(sha, w)
        if self.blobs.exists(made):
            return made
        if not self.blobs.mime(key).startswith("image/"):
            return key
        out = sized.sized(self.blobs.get(key) or b"", w)
        if out is None:
            log.warning("could not size %s to %d px; serving the original", sha, w)
            return key
        self.blobs.put(made, out[0], out[1])
        return made

    # ── the workspace library ───────────────────────────────────────────────
    def library_route(self, who: dict, method: str, path: str, body: bytes | None, ctx: dict) -> dict:
        workspace = self._workspace(who)  # the agency's library, shared by everyone in it
        lib = library.Library(self.blobs, lambda: iso(self.clock()))
        parts = path[len("/library/"):].split("/") if path.startswith("/library/") else []
        if not parts:
            raise ApiError("invalid_input", "Name a shelf: /library/{shelf} (agency for what no client owns).", status=404)
        shelf, key, ver = (parts + [None, None])[:3]
        if len(parts) > 3 or not library.SHELF.match(shelf):
            raise ApiError("invalid_input", "A shelf is lowercase letters, digits, - and _, up to 64 of them.")
        if method == "GET" and key is None:
            return lib.index(workspace, shelf)
        if not KEY.match(key or "") or (ver and not ver.isdigit()):
            raise ApiError("invalid_input", "A key is lowercase letters and digits, 2 to 24 of them.")
        ctx["libraryKey"] = f"{shelf}/{key}"
        try:
            if method == "GET":
                return lib.entry(workspace, shelf, key, int(ver) if ver else None)
            if method == "POST" and not ver:
                self._not_blocked(who)
                return lib.publish(workspace, shelf, key, self._json(body, "LibraryPublish"), who["h"])
        except library.Conflict as e:
            raise ApiError("conflict", str(e)) from None
        except library.Missing as e:
            raise ApiError("invalid_input", str(e), status=404) from None
        except ValueError as e:
            raise ApiError("invalid_input", str(e)) from None
        raise ApiError("invalid_input", f"No route {method} {path}.", status=404)

    # ── admission ───────────────────────────────────────────────────────────
    def _candidates(self, cfg: dict, op: str) -> list[str]:
        return [p for p in cfg["routing"].get(op, []) if self.registry.supports(p, op)]

    def _floor(self, cfg: dict, op: str) -> str | None:
        """Runway, when the config routes the op to it: the last provider of every job's chain.
        A config that does not route the op to Runway (a single-provider pathway) has no floor."""
        if op in INTERNAL_OPS or FLOOR not in cfg["routing"].get(op, []) or not self.registry.supports(FLOOR, op):
            return None
        return FLOOR

    def _chain(self, cfg: dict, op: str, pick: dict | None, allow: dict | None = None,
               inp: dict | None = None) -> list[str]:
        """Where a job runs, in order: a pick (or the routing), then the floor. With the agency's
        allowlist, only the providers with a model it allows (features/tenant-limits.clan)."""
        if pick:
            front = [pick["provider"]] if self.registry.supports(pick["provider"], op) else []
        else:
            front = self._candidates(cfg, op)
        floor = self._floor(cfg, op)
        chain = front + ([floor] if floor and floor not in front else [])
        if allow is None:
            return chain
        return [p for p in chain if self._run_model(p, op, pick, inp or {}, allow)]

    # ── a model the person picked (features/model-choice.clan) ──────────────
    def _check_pick(self, cfg: dict, op: str, pick: dict | None, inp: dict | None = None) -> None:
        """Refuse, before any spend or quota, a pick the routing or the sheet does not allow. A size's pick must be a
        model of its method (features/art-director.clan, slice D): a mask-less Gemini on an extend is refused."""
        if pick is None:
            return
        provider, model = pick["provider"], pick["model"]
        sheet = self.registry.sheet(provider) if provider in cfg["routing"].get(op, []) else None
        if op in INTERNAL_OPS or not sheet or model not in op_models(sheet, op):
            raise ApiError("invalid_input", f"{model} on {provider} cannot make this step. Pick another model.")
        if op == "resize":
            rz = (inp or {}).get("resize") or {}
            spec = (sheet.get("ops") or {}).get("resize") or {}
            methods = {s.get("method") for s in [spec, *spec.get("alternates", [])] if s.get("model") == model}
            if rz.get("method") not in methods:
                raise ApiError("invalid_input", f"{model} cannot make a size by {rz.get('method') or 'this method'}. Pick another model.")

    def _check_allowed(self, cfg: dict, req: dict, allow: dict) -> None:
        """Refuse up front, before any quota or spend, what the agency's allowlist rules out
        (features/tenant-limits.clan): planning without Claude, a pick whose maker is off, a step no
        allowed model can make."""
        op, pick = req["op"], req.get("modelChoice")
        if op == "shot_list" and not allow["claude"]:
            raise ApiError("not_allowed", CLAUDE_OFF_PLAN)
        if op == "write" and not allow["claude"]:
            # Script text is the agency's: it goes to the text model only where the agency allows Claude.
            raise ApiError("not_allowed", CLAUDE_OFF_WRITE)
        if op in audio.CLAUDE_OPS and not allow["claude"]:
            raise ApiError("not_allowed", CLAUDE_OFF_SOUND)
        if op == "read" and not allow["claude"] and not req["input"].get("media"):
            # A media file is read with Claude off too: an audio file is heard by no model, and a video keeps its
            # stills with no card (features/pt-media-inputs.clan).
            raise ApiError("not_allowed", CLAUDE_OFF_READ)
        if hearing.wanted(req) and self._chain(cfg, "listen", None) and not self._chain(cfg, "listen", None, allow):
            raise ApiError("not_allowed", hearing.OFF_BY_AGENCY)  # features/audio-inputs.clan
        if op in INTERNAL_OPS or free_resize(req):  # a crop or a layout runs on our server, on no model
            return
        if pick and not self._model_on(pick["provider"], pick["model"], allow):
            sheet = self.registry.sheet(pick["provider"]) or {}
            model = (sheet.get("models") or {}).get(pick["model"]) or {}
            maker = MAKER_NAMES.get(model.get("maker"), model.get("maker") or "an unknown maker")
            raise ApiError("not_allowed", f"{model.get('label', pick['model'])} is made by {maker}, "
                           "which your agency has turned off. Pick another model.")
        if self._chain(cfg, op, pick) and not self._chain(cfg, op, pick, allow, req["input"]):
            raise ApiError("not_allowed", "Your agency has turned off every model that can make this step.")

    @staticmethod
    def _runs_as(job: dict) -> str:
        """The op a job runs as at a provider: its own, but a read that hears a recording runs as the listener's
        (features/audio-inputs.clan): its routing, model, price and places. Heard before, it runs as a read: free."""
        return "listen" if job["op"] == "read" and hearing.wanted(job.get("_req") or {}) and not job.get("_heardKey") else job["op"]

    def _job_candidates(self, cfg: dict, job: dict) -> list[str]:
        return self._chain(cfg, self._runs_as(job), job["_req"].get("modelChoice"), self._policy(job.get("_tenant"))["allow"],
                           job["_req"].get("input") or {})

    def _sheet(self, job: dict, provider: str | None = None) -> dict | None:
        return self.registry.sheet(provider or job.get("provider"))

    def _adapter(self, job: dict, provider: str | None = None):
        return self.registry.get(provider or job["provider"])

    def _check_flags(self, cfg: dict, req: dict) -> None:
        op, inp, flags = req["op"], req["input"], cfg["flags"]
        off = None
        if (op in audio.SOUND_OPS or (op == "stitch" and inp.get("mix"))) and not flags.get("sound"):
            off = SOUND_OFF  # features/audio-studio.clan
        elif hearing.wanted(req):  # a recording heard is sound's (features/audio-inputs.clan), whoever asks
            off = None if flags.get("sound") else SOUND_OFF
        elif op == "delayer" and not flags.get("layers"):  # features/delayering.clan: off until the owner's UAT walk
            off = "Splitting into layers is switched off for now."
        elif op == "read" and inp.get("media") and not flags.get("mediaInputs"):  # features/pt-media-inputs.clan
            off = "Video and audio files are switched off for now."
        elif op in ("clip", "clip_edit") and not flags["video"]:
            off = "Video is switched off for now."
        elif op == "clip_patch" and not flags["clipPatch"]:
            off = "Fix this moment is switched off for now."
        elif op == "clip_edit" and (inp.get("region") or inp.get("mask")) and not flags["videoRegionEdit"]:
            off = "Region edits on video are switched off for now."
        elif op == "clip_edit" and not (inp.get("region") or inp.get("mask")) and not flags["feelEdit"]:
            # A clip_edit with no region and no mask is a feel edit, with or without a feel block.
            off = "Feel edits are switched off for now."
        elif op not in INTERNAL_OPS and not free_resize(req) and not cfg["routing"].get(op):
            off = "This step is switched off for now."
        if off:
            raise ApiError("flag_off", off)

    @staticmethod
    def _settings(op: str, spec: dict, sheet: dict, inp: dict, seconds: float | None = None,
                  sized: dict | None = None) -> dict:
        """What the request says about the settings its price depends on (contracts/pricing.py):
        four options, the clip's length, an edit's input length, a clip_patch's billed seconds (the
        range or the cut, whole seconds, at least the op's minS: features/clip-moment-edit.clan).
        The rest are the op's defaults. Audio is on only where sound.py turns it on (a clip with a line, a VO or
        a sound beat, on a model with the switch)."""
        settings: dict = {}
        if op in audio.PROVIDER_OPS:
            return audio.settings(op, inp)
        if "more_options" in (inp.get("chips") or []):
            settings["outputs"] = max(spec.get("outputs") or [sheet.get("outputsPerCall", 1)])
        if op == "clip_patch":
            if seconds is not None:
                billed = max(spec.get("minS", 0), math.ceil(seconds - 1e-9))
                settings["inputS" if spec.get("mode") != "first_last" else "durationS"] = billed
            return settings
        if op == "delayer":  # every image the split may return, which Runway holds up front (features/delayering.clan)
            dl = inp.get("delayer") or {}
            split = (((sheet.get("models") or {}).get(spec.get("model")) or {}).get("layerSplit"))
            settings["outputs"] = delayer.images_for(split, int(dl.get("max_layers") or delayer.DEFAULT_MAX_LAYERS))
            if dl.get("resolution"):
                settings["resolution"] = dl["resolution"]
            return settings
        if op == "resize":  # regenerate: the ratio it is sent at sets Gemini's tier; extend: the sheet's quality
            ratio = Relay._resize_ratio(sheet, spec.get("model"), inp)
            if ratio:
                settings["ratio"] = ratio
            price = ((sheet.get("models") or {}).get(spec.get("model")) or {}).get("pricing") or {}
            if ratio and price.get("perRefPerImage"):  # GPT Image 2.6, Seedream 5.5: each picture sent is charged
                settings["refs"] = 1  # the master alone (_resize_provider_job)
            return settings
        if op == "cutdown":  # an outpaint: Aleph 2 bills the seconds of the clip it reads (minimum on the sheet)
            clip = ((inp.get("cutdown") or {}).get("clips") or [{}])[0]
            if clip.get("outS") is not None:
                settings["inputS"] = max(spec.get("minS", 0), math.ceil(float(clip["outS"]) - float(clip.get("inS") or 0) - 1e-9))
            return settings
        if op == "upscale":  # Magnific's price turns on the output's longest side (providers.md fact 7)
            settings["scaleFactor"] = inp.get("scale") or 2
            a = inp.get("aspect") or {}
            if isinstance(a.get("w"), int) and isinstance(a.get("h"), int):
                settings["inputPx"] = max(a["w"], a["h"])
                d = inp.get("delivery")
                if d:  # Export at full size: the plate goes at the size the delivery needs (formats.delivery_input)
                    import formats
                    settings["inputPx"] = max(formats.delivery_input((a["w"], a["h"]), (d["width"], d["height"]), settings["scaleFactor"]))
            return settings
        price = ((sheet.get("models") or {}).get(spec.get("model")) or {}).get("pricing") or {}
        if op == "region_edit" and ("byQuality" in price or price.get("perRefPerImage")):
            # ideogram_4_5: the image is a reference, and so is each picture the words name that goes with it (a product,
            # a logo; features/claude-layer.clan), up to what the model takes.
            limit = int(((sheet.get("refs") or {}).get("max")) or 1)
            settings["refs"] = 1 + min(len(inp.get("refs") or []), max(0, limit - 1))
            if not inp.get("region") and not inp.get("mask") and spec.get("preciseEdit"):
                settings["preciseEdit"] = True
        if op in ("clip", "clip_edit") and price.get("perRef"):
            # Hailuo 3 and Omni Flash 1.1 bill each picture the call carries (features/runway-video-models.clan):
            # reserved for every ref the request offers, up to what the model takes, and the frame.
            refs = len(inp.get("refs") or [])
            if op == "clip":
                video = sheet.get("video") or {}
                goes = video.get("firstFrameWithRefs") if inp.get("image") else video.get("refsWithoutFrame")
                settings["refs"] = connected.frames_sent(inp) + (min(refs, sheet["refs"]["max"]) if goes else 0)
            else:
                settings["refs"] = min(refs, max(0, sheet["refs"]["max"] - 1))  # the clip itself is a ref too
        if sized and sized.get("tier"):  # the quality's size (features/clip-quality.clan): its tier's price
            settings["resolution"] = sized["tier"]
        # A take is the run's shots together, a take's window its width (features/connected-video.clan).
        seconds = (connected.clip_seconds(inp) if op == "clip" else None) or (inp.get("shot") or {}).get("duration_s")
        if seconds:
            if op == "clip":
                settings["durationS"] = fit_duration(seconds, spec)
            elif op == "clip_edit":
                settings["inputS"] = seconds
        # A clip made with sound is priced with it (Veo 3.1: 40 credits a second, not 20; sound.py's one rule).
        if op == "clip" and sound.audio_on(inp, sheet):
            settings["audio"] = True
        return settings

    def _estimate(self, op: str, provider: str, model: str | None = None, inp: dict | None = None,
                  seconds: float | None = None, level: str | None = None) -> tuple[float, bool]:
        """One job's price on `provider` (and `model`, default the op's own) at the request's settings,
        from the sheet through contracts/pricing.py; (UNKNOWN_PRICE_USD, True) when it has none.
        `seconds`: a clip_patch's billed length (the range or the cut). `level`: the clip's quality, whose
        size sets the price (features/clip-quality.clan)."""
        sheet = self.registry.sheet(provider)
        if not sheet or op not in sheet.get("ops", {}):
            return UNKNOWN_PRICE_USD, True
        sized = quality_choice(sheet, op, model, level)[2] if op in QUALITY_OPS else None
        full = sheet
        sheet = effective_sheet(sheet, op, model)
        spec = sheet["ops"][op]
        settings = self._settings(op, spec, sheet, inp or {}, seconds, sized)
        if op == "clip" and (inp or {}).get("media"):  # reference video some models bill by the second (Seedance, Hailuo, Omni)
            ref = media_send.ref_video_s(inp, full, spec["model"])
            if ref:
                settings["refVideoS"] = ref
        price = pricing().op_usd(sheet, op, None, settings)
        if price is None:
            return UNKNOWN_PRICE_USD, True
        return float(price) * self._extend_calls(op, inp or {}), False

    @staticmethod
    def _extend_calls(op: str, inp: dict) -> int:
        """The provider calls a job makes: an extend runs in steps (round 3, IMG-9), each one paid; anything else one."""
        import formats
        rz = inp.get("resize") or {}
        ms, a = rz.get("masterSize") or {}, inp.get("aspect") or {}
        if op != "resize" or rz.get("method") != "extend" or not ms.get("w") or not a.get("w"):
            return 1
        return formats.step_count(ms["w"], ms["h"], a["w"], a["h"])

    @staticmethod
    def _check_extend(inp: dict) -> None:
        """An extend reaches its shape in at most formats.EXTEND_STEPS_MAX steps of 35 % (round 4, S1-1: 16:9 to 9:16
        in three bigger steps stacked mirrored suns and legs). Past that it is refused before any spend: the web
        offers Redraw at that shape instead."""
        import formats
        rz = inp.get("resize") or {}
        ms, a = rz.get("masterSize") or {}, inp.get("aspect") or {}
        if rz.get("method") != "extend" or not ms.get("w") or not a.get("w"):
            return
        if not formats.extend_fits(ms["w"], ms["h"], a["w"], a["h"]):
            shape = f"{a['w']}:{a['h']}"
            raise ApiError("invalid_input", f"{shape} is too far from this picture's shape to extend without repeating it. "
                                            f"Redraw it at {shape} instead.")

    @staticmethod
    def _cut_seconds(job: dict) -> float | None:
        """The seconds a clip_patch is billed by: the range on a range send, the cut on a cut send."""
        return (job.get("_patch") or {}).get("seconds")

    @staticmethod
    def _check_frame(req: dict) -> None:
        """A clip starts from a picture (its shot's frame), or from words alone: a clip straight from
        the script (ui-behaviour 3.5) has the shot's words and no frame. Refused here, before quota or
        spend, not later by the provider (a video as the frame reached Runway)."""
        inp = req["input"]
        if req["op"] in ("upscale", "resize"):
            image = inp.get("image")
            if not image or not str(image.get("mime", "")).startswith("image/"):
                raise ApiError("invalid_input", "Rhea needs the picture itself (input.image) for this.")
            Relay._check_extend(inp)
            return
        if req["op"] != "clip":
            return
        image = inp.get("image")
        if image and not str(image.get("mime", "")).startswith("image/"):
            raise ApiError("invalid_input", "A clip starts from a picture, and this shot's frame is not one. Draw the frame again.")
        words = str((inp.get("shot") or {}).get("action") or "").strip() or str(inp.get("text") or "").strip()
        if not image and not inp.get("refs") and not words:
            raise ApiError("invalid_input", "This shot has no frame and no words yet. Write the shot, or draw its frame first.")

    def _check_connected(self, cfg: dict, req: dict, pick: dict | None, allow: dict) -> None:
        """A clip's mode, last frame, timed cuts or take window (features/connected-video.clan): behind
        flags.connectedVideo, and only what the model it runs on can make (connected.problems: a last frame
        needs video.lastFrame, a take video.take.ok within its length and shots). Refused here, before quota
        or spend, as the person's request (400)."""
        if not cfg["flags"]["connectedVideo"]:
            raise ApiError("flag_off", "Joined shots are switched off for now.")
        inp = req["input"]
        last = inp.get("lastFrame")
        if connected.is_picture(last) and not str(last.get("mime", "")).startswith("image/"):
            raise ApiError("invalid_input", "A clip lands on a picture, and this last frame is not one.")
        for still in connected.stills_needed(inp):  # cut by stitch from our own copy of the take
            if self.blobs.key_for_url(still["asset"]["url"]) is None:
                raise ApiError("invalid_input", "The take to cut a frame from is not one of ours; upload it first.")
        chain = self._chain(cfg, "clip", pick, allow, inp)
        if not chain:
            return  # create_job says no provider can do it
        model = self._run_model(chain[0], "clip", pick, inp, allow, req.get("quality"))
        sheet = effective_sheet(self.registry.sheet(chain[0]), "clip", model)
        why = connected.problems(inp, sheet, sheet["ops"]["clip"])
        if why:
            raise ApiError("invalid_input", why)

    def _check_media(self, cfg: dict, req: dict, pick: dict | None, allow: dict) -> None:
        """A clip's video and audio sent as themselves (features/pt-media-inputs.clan, part 2): within what the model it runs
        on takes (its sheet's media block: count, seconds, words) and a voice no longer than the shot. Refused here, before
        quota or spend, in the person's words. What goes as words never refuses a job."""
        inp = req["input"]
        chain = self._chain(cfg, "clip", pick, allow, inp)
        if not chain:
            return
        model = self._run_model(chain[0], "clip", pick, inp, allow, req.get("quality"))
        why = media_send.problems(inp, self.registry.sheet(chain[0]), model, self._label_of(chain[0], model))
        if why:
            raise ApiError("invalid_input", why)

    def create_job(self, who: dict, req: dict) -> dict:
        REQUEST_T0.set(self.clock())  # this request's room starts now (director.ROOM_S)
        existing = self.store.get_job(req["jobId"])
        if existing:
            return self._existing(who, existing)
        cfg = self.config()
        op = req["op"]
        if op in UNBUILT_OPS:
            raise ApiError("capability_missing", "This step is not built yet.")
        if op == "write" and not isinstance(req["input"].get("write"), dict):
            raise ApiError("invalid_input", "A write job says what to write (input.write).")
        if op == "read" and not isinstance(req["input"].get("document"), dict) and not req["input"].get("media"):
            raise ApiError("invalid_input", "A read job says which file to read (input.document or input.media).")
        if op == "read" and req["input"].get("media") and req["input"].get("document"):
            raise ApiError("invalid_input", "A read job reads one file: a document or a media file, not both.")
        if op == "shot_list" and req["input"].get("shotCount") and req["input"].get("targetS"):
            # A count that cannot fit the length is refused before anything runs (features/pt-step-controls.clan).
            misfit = shotfit.refusal(req["input"]["shotCount"], req["input"]["targetS"])
            if misfit:
                raise ApiError("invalid_input", misfit[:1].upper() + misfit[1:])
        if op == "delayer":
            self._check_flags(cfg, req)  # off: said before anything else is looked at
            self._check_delayer(cfg, who, req)
        if req.get("promoteFrom"):  # Remake as Final: the draft's own request, at the asked level
            req = self._promotion(who, req)
        remade = None
        if req.get("remakeWith"):  # Change this… (features/make-and-edit.clan): the parent's held request, one thing changed
            req, remade = self._remake(who, req)
            op = req["op"]
        free = free_resize(req)
        if op == "resize" and not free:
            import formats
            method = str((req["input"].get("resize") or {}).get("method") or "this method")
            if method not in formats.PAID_METHODS:  # nearest, reframe, reedit: not a still's paid method
                raise ApiError("capability_missing", NOT_YET_METHOD.format(method=method.capitalize()))
        if op == "upscale":
            self._check_upscale(req["input"])
        hears = hearing.wanted(req)
        qclass = QUOTA_CLASS["listen" if hears else op]
        self._check_flags(cfg, req)
        pick = req.get("modelChoice")
        self._check_pick(cfg, op, pick, req["input"])
        tenant = who["tenant"]["id"]
        policy = self._policy(tenant)
        self._check_allowed(cfg, req, policy["allow"])
        self._check_frame(req)
        if op == "clip" and req["input"].get("media") and not cfg["flags"].get("mediaInputs"):
            # Video and audio files are off (features/pt-media-inputs.clan): nothing goes as itself; their words are in context.
            req = {**req, "input": {k: v for k, v in req["input"].items() if k != "media"}}
        if op == "clip" and pick and req["input"].get("media"):
            self._check_media(cfg, req, pick, policy["allow"])
        if op == "clip" and connected.asks_connected(req["input"]):
            self._check_connected(cfg, req, pick, policy["allow"])
        reuse = None
        if op in audio.PROVIDER_OPS:
            req, reuse = self._check_sound(cfg, tenant, req, pick, policy["allow"])
            free = reuse is not None  # made before: nothing is sent, nothing is paid
        heard_key = None
        if hears:
            req, heard_key = self._check_hearing(cfg, tenant, req, policy["allow"])
            free = heard_key is not None  # heard before: the same
        try:  # a misspelt @name is the person's to fix: say so now, not as a failed job
            if op not in audio.SOUND_OPS:  # a line may have an @ of its own, and names no pictures
                names.to_wire(op, req["input"])
        except (names.UnknownName, ValueError) as e:
            raise ApiError("invalid_input", str(e)) from None
        patch = self._patch_admit(cfg, req) if op == "clip_patch" else None
        estimate, unknown = 0.0, False
        if hears and not free:
            prices = [self._estimate("listen", p, self._run_model(p, "listen", None, {}, policy["allow"]), hearing.as_listen(req["input"]))
                      for p in self._chain(cfg, "listen", None, policy["allow"])]
            estimate, unknown = max(p for p, _ in prices), any(u for _, u in prices)
        if op not in INTERNAL_OPS and not free:
            # Reserved at the dearest provider it may run on, with the model it would run there.
            candidates = self._chain(cfg, op, pick, policy["allow"], req["input"])
            if not candidates:
                raise ApiError("capability_missing", "No provider can do this step right now.")
            level = req.get("quality")
            prices = [self._estimate(op, p, patch["model"] if patch else self._run_model(p, op, pick, req["input"], policy["allow"], level),
                                     req["input"], seconds=patch["seconds"] if patch else None, level=level)
                      for p in candidates]
            estimate = max(p for p, _ in prices)
            unknown = any(u for _, u in prices)
        # Auto (features/claude-layer.clan): with no pick, Dex picks among the models that can make it; the dearest is
        # reserved now and the reservation settles to Dex's pick before the submit (_submit, as _reserve_as does).
        auto, auto_media = None, False
        if (req.get("autoModel") and not pick and not free and policy["allow"]["claude"]
                and cfg["flags"].get("autoModel", True) and auto_eligible(op, req["input"])):
            cands = self._auto_models(cfg, op, req["input"], policy["allow"], req.get("quality"))
            wanted = media_send.wanted_kinds(req["input"]) if op == "clip" else []
            taking = [c for c in cands if wanted and all((c.get("takes") or {}).get(k) for k in wanted)]
            if taking:  # Auto may switch to a model that takes the motion or the voice themselves (owner 2026-12-11)
                auto, auto_media = taking, True
            elif len(cands) >= 2:
                auto = cands
        if op == "clip" and not pick and not auto and req["input"].get("media"):
            self._check_media(cfg, req, None, policy["allow"])  # the routed model, as it will run
        routed_estimate = estimate
        if auto:
            estimate = max(estimate, *(c["usd"] for c in auto))
        sound_day = None
        if (hears or op in audio.PROVIDER_OPS) and not free:  # both caps stop the job here, before anything is sent
            caps = {**SOUND_CAPS, **(cfg.get("sound") or {})}
            if estimate > caps["jobCapUsd"]:
                raise ApiError("limit_reached", SOUND_JOB)
            try:
                sound_day = self.ledger.reserve_sound(tenant, estimate, caps["dayCapUsd"])
            except DayReached:
                raise ApiError("limit_reached", SOUND_DAY) from None
        # Admitted only when this job fits under the agency's month and the global stop, atomically
        # (ledger.py): two batches at once cannot both take the last of either.
        pid = who["pid"]
        if patch:  # one patch per take at a time: a claim that expires, so a missed release frees itself
            self._claim_take(cfg, req["jobId"], patch["lock"])
        auto_off = None
        try:
            month = self._reserve(tenant, estimate, cfg, policy)
        except ApiError as e:
            if not (auto and e.code == "limit_reached"):
                self.ledger.adjust_sound(tenant, sound_day, -estimate)
                self._release_take(patch, req["jobId"])
                raise
            # The month has room for the routed model only: the job runs on it, and History says Auto was off.
            month = self._reserve(tenant, routed_estimate, cfg, policy)
            estimate, auto_off = routed_estimate, self._label_of(auto[0]["provider"], self._run_model(
                auto[0]["provider"], op, None, req["input"], policy["allow"], req.get("quality")))
            auto, auto_media = None, False
        if not free and not self.store.incr(f"inflight#{pid}", "n", 1, cfg["inFlightPerParticipant"]):
            self.ledger.adjust(tenant, month, -estimate)
            self.ledger.adjust_sound(tenant, sound_day, -estimate)
            self._release_take(patch, req["jobId"])
            raise ApiError("queue_full", f"You have {cfg['inFlightPerParticipant']} jobs running; wait for one to finish.",
                           retryable=True, retry_after=10)
        day = self._day()
        # Counted always, enforced only while the agency's daily quotas are on (off by default).
        counted = qclass in cfg["quotas"] and not free and op not in ("voices", "audio_mix")  # a list and a mix are free
        limit = cfg["quotas"][qclass] if counted and policy["dailyQuotas"] else None
        if counted and not self.store.incr(f"{pid}#{day}", qclass, 1, limit):
            self.store.incr(f"inflight#{pid}", "n", -1)
            self.ledger.adjust(tenant, month, -estimate)
            self.ledger.adjust_sound(tenant, sound_day, -estimate)
            self._release_take(patch, req["jobId"])
            raise ApiError("quota_exhausted", f"You have used today's {qclass} quota.")

        now = self.clock()
        job = {
            "contractVersion": CONTRACT, "jobId": req["jobId"], "participantId": pid,
            "tenantId": who["tenant"]["id"], "projectId": req["projectId"], "startedBy": f"human:{pid}",
            "crew": crew_for(op, req["input"]), "node": req["node"], "nonce": req["nonce"], "purpose": req.get("purpose"),
            "op": op, "quotaClass": qclass, "state": "queued", "inputHashes": input_hashes(req["input"]),
            "cost": {"estimate": estimate, "reserved": estimate, "currency": "USD", "unknown": unknown},
            "createdAt": iso(now), "updatedAt": iso(now),
            "_req": req, "_day": day, "_counted": counted, "_queue": "q", "_tenant": who["tenant"]["id"],
            "_released": False, "_tried": [], "_month": month,
        }
        if free:
            job["_free"] = True
        if sound_day:
            job["_soundDay"] = sound_day
        if reuse:
            job["_reuse"] = reuse
        if heard_key:
            job["_heardKey"] = heard_key
        if remade:  # what it was made from and what changed (public), and the clip request held for the next change
            job.update(remake=remade["record"], _clip=remade["clip"])
            if remade["seed"] is not None:
                job["_keepSeed"] = remade["seed"]
        if pick:  # where the job meant to run, for fallbackFrom
            job["_first"] = {"provider": pick["provider"], "model": pick["model"]}
        if auto:  # Dex picks among these on the first routed provider (_submit settles to the pick)
            job.update(_auto=[{k: c[k] for k in ("model", "label", "usd")} for c in auto], _autoProvider=auto[0]["provider"])
            if auto_media:  # only models that take the clip's motion or voice themselves (features/pt-media-inputs.clan)
                job["_autoMedia"] = True
        if auto_off:
            job["_autoOff"] = auto_off
        steps = self._extend_calls(op, req["input"])
        if steps > 1:  # a stepped extend says which step it is on (round 4, S1-1: "step 1 of 3")
            job["progress"] = {"step": 1, "steps": steps}
        if patch:  # the model is chosen before the job runs, and shown on it from the start
            job.update(model=patch["model"], patch=patch["record"], _patch=patch["settings"], _lock=patch["lock"])
        if not self.store.create_job(job):  # the same jobId raced in: undo, return theirs
            if not free:
                self.store.incr(f"inflight#{pid}", "n", -1)
            if counted:
                self.store.incr(f"{pid}#{day}", qclass, -1)
            self.ledger.adjust(tenant, month, -estimate)
            self.ledger.adjust_sound(tenant, sound_day, -estimate)
            return self._existing(who, self.store.get_job(req["jobId"]))
        self._dog_job(job, None)
        self._stage(job, "queued", quotaClass=qclass, pick=(pick or {}).get("model"))
        return self._dispatch(job, cfg)

    def _promotion(self, who: dict, req: dict) -> dict:
        """Remake as Final (features/clip-quality.clan): the request becomes the draft job's own (its input,
        and the model it ran on, so a family swaps to the member that makes the level). _submit reuses the
        draft's directed provider job, and promotes a Seedance 2.5 draft by its task id where it can."""
        draft = self.store.get_job(req["promoteFrom"])
        if (not draft or draft.get("tenantId") != who["tenant"]["id"] or draft.get("projectId") != req["projectId"]
                or draft.get("op") != req["op"] or req["op"] not in QUALITY_OPS):
            raise ApiError("invalid_input", "That take cannot be remade here: it is not a clip of this project.")
        if draft.get("state") != "completed" or not draft.get("provider") or not draft.get("model"):
            raise ApiError("invalid_input", "That take is not finished, so it cannot be remade yet.")
        old = draft.get("_req") or {}
        return {**req, "input": old.get("input") or {}, "modelChoice": {"provider": draft["provider"], "model": draft["model"]}}

    @staticmethod
    def _held_clip(job: dict) -> dict | None:
        """The clip request behind a finished job, held server-side: a clip's own (its full request, with the
        provider and model it ran on), or, for a patch or a feel made by a remake, the clip request it was made
        from. None when the relay holds none (a patch or feel made before remakes)."""
        if job.get("op") == "clip" and job.get("_req"):
            return {"req": job["_req"], "ran": {"provider": job.get("provider"), "model": job.get("model")},
                    "seed": ((job.get("director") or {}).get("output") or {}).get("providerJob", {}).get("seed")}
        return job.get("_clip")

    @staticmethod
    def _remake_shot(inp: dict, shot_id: str | None) -> tuple[dict, int | None]:
        """The shot of the held clip request a change names, and its place in a box made together."""
        shots = inp.get("shots") or []
        if shots:
            if shot_id is None and len(shots) > 1:
                raise ApiError("invalid_input", "This take shows several shots: say which shot changes (shotId).")
            for i, sh in enumerate(shots):
                if shot_id is None or sh.get("id") == shot_id:
                    return sh, i
            raise ApiError("invalid_input", "That shot is not in this take.")
        shot = inp.get("shot")
        if not shot or (shot_id is not None and shot.get("id") != shot_id):
            raise ApiError("invalid_input", "That shot is not in this take.")
        return shot, None

    def _remake(self, who: dict, req: dict) -> tuple[dict, dict]:
        """Change this… (features/make-and-edit.clan): a new take from a parent with only the delta changed.
        The request becomes the parent's held clip request with the camera movement or the words changed (op
        clip: the same frames, references, length and model, and its seed, which _submit keeps), a clip_patch
        of the parent's footage over the moment snapped to whole seconds of at least 2 s, or a clip_edit of it
        for the feel. Returns the rebuilt request and {record: Job.remake, clip: the clip request held for a
        later change, seed}. Refused before any quota or spend."""
        rw = req["remakeWith"]
        parent = self.store.get_job(rw["parentJobId"])
        if (not parent or parent.get("tenantId") != who["tenant"]["id"] or parent.get("projectId") != req["projectId"]
                or parent.get("op") not in REMAKE_PARENTS):
            raise ApiError("invalid_input", "That take cannot be changed here: it is not a clip of this project.")
        if parent.get("state") != "completed" or not parent.get("outputs"):
            raise ApiError("invalid_input", "That take is not finished, so it cannot be changed yet.")
        delta = rw["delta"]
        fields = [d["field"] for d in delta]
        if len({(d["field"], d.get("shotId")) for d in delta}) != len(delta):
            raise ApiError("invalid_input", "Each change is named once.")
        ops = {REMAKE_OP[f] for f in fields}
        if len(ops) > 1 or (ops & {"clip_patch", "clip_edit"} and len(delta) > 1):
            raise ApiError("invalid_input", "A moment or the whole feel changes on its own; the camera, the words and an ask can go together.")
        op = ops.pop()
        if req["op"] != op:
            raise ApiError("invalid_input", f"This change is made as {op}; send op {op}.")
        held = self._held_clip(parent)
        out = parent["outputs"][0]
        footage = {"sha256": out["sha256"], "url": out["url"], "mime": out.get("mime") if str(out.get("mime", "")).startswith("video/") else "video/mp4"}
        record: dict = {"parentJobId": parent["jobId"], **({"parentId": rw["parentId"]} if rw.get("parentId") else {})}
        new = {k: v for k, v in req.items() if k != "input"}
        if op == "clip":
            if not held:
                raise ApiError("invalid_input", "This take was not made from a request the relay keeps, so it cannot be remade with one change. Make a new take instead.")
            inp = json.loads(json.dumps(held["req"].get("input") or {}))
            filled = []
            for d in delta:
                if d["field"] == "ask":
                    # Tell the Camera agent (UAT round 3, R3-F5): the person's words go to the director as the job's
                    # words, read first; the shots' own words stay as they are (it pasted the ask over shot 1's words).
                    was = inp.get("text")
                    inp["text"] = str(d["to"]).strip()[:1000]
                    filled.append({**d, **({"from": was} if was else {})})
                    continue
                shot, i = self._remake_shot(inp, d.get("shotId"))
                if d["field"] == "camera.movement":
                    camera = shot.setdefault("camera", {"size": "medium"})
                    was = camera.get("movement")
                    camera["movement"] = d["to"]
                else:  # words: the shot's action, and its line in a timed take prompt
                    was = shot.get("action")
                    shot["action"] = d["to"]
                    if i is not None and i < len(inp.get("cuts") or []):
                        inp["cuts"][i]["text"] = d["to"]
                filled.append({**d, **({"from": was} if was is not None else {})})
            record["delta"] = filled
            new["input"] = inp
            new["modelChoice"] = req.get("modelChoice") or held["req"].get("modelChoice") or held["ran"]
            level = req.get("quality") or held["req"].get("quality")
            if level:
                new["quality"] = level
            ran = held["ran"]
            seed = held.get("seed") if new["modelChoice"].get("model") == ran.get("model") else None
            return new, {"record": record, "clip": held, "seed": seed}
        held_in = (held or {}).get("req", {}).get("input") or {}
        to = delta[0]["to"]
        if op == "clip_patch":
            take_s = out.get("durationS")
            if not take_s:
                raise ApiError("invalid_input", "This take's length is not known, so a moment cannot be placed on it. Remake the whole clip instead.")
            snapped = time_rules.moment_window(float(to["inS"]), float(to["outS"]), float(take_s))
            if not snapped:
                raise ApiError("invalid_input", "This take is shorter than 2 s, so a moment of it cannot be made again. Remake the whole clip instead.")
            inp = {"video": footage, "window": snapped["window"], "atS": snapped["atS"], "text": to["note"]}
            for k in ("region", "still"):
                if to.get(k):
                    inp[k] = to[k]
            shot = held_in.get("shot") or (held_in.get("shots") or [None])[0]
            if shot:  # its length is the take's, so the send is planned on the whole of it
                inp["shot"] = {**shot, "duration_s": min(30.0, float(take_s))}
            record.update(delta=[{**delta[0]}], window=snapped["window"], atS=snapped["atS"])
        else:  # clip_edit: the whole feel
            inp = {"video": footage, "feel": {"strength": to.get("strength") or "flex"}}
            if (to.get("words") or "").strip():
                inp["text"] = to["words"].strip()
            if held_in.get("ratio"):
                inp["ratio"] = held_in["ratio"]
            record["delta"] = [{**delta[0]}]
        new["input"] = inp
        return new, {"record": record, "clip": held, "seed": None}

    def _promote_job(self, job: dict, provider: str, model: str) -> tuple[dict, dict] | None:
        """The draft's directed provider job at this job's level, on `model`, and its director block; with
        draftTask when Runway can make the draft final itself (the same model, a draft the sheet promotes,
        under 7 days old). None when the draft has no directed job to reuse: Dex directs it again."""
        draft = self.store.get_job(job["_req"]["promoteFrom"]) or {}
        block = draft.get("director") or {}
        pjob = (block.get("output") or {}).get("providerJob")
        if not pjob:
            return None
        pjob = {**pjob, "model": model}
        sheet = self.registry.sheet(provider) or {}
        was = (draft.get("quality") or {}).get("level")
        drafted = (quality_choice(sheet, job["op"], draft.get("model"), was)[2] or {}).get("draft")
        promotes = ((sheet.get("models") or {}).get(model) or {}).get("draftPromote")
        fresh = self.clock() - parse_iso(draft.get("createdAt") or iso(0)) < DRAFT_KEEP_S
        how = "the same words, pictures and length"
        if (drafted and promotes and model == draft.get("model") and provider == draft.get("provider")
                and draft.get("requestId") and fresh and job["_req"].get("quality") == "final"):
            pjob["draftTask"] = draft["requestId"]
            how = "Runway makes the draft itself at full size"
        why = f"Remade at {(job['_req'].get('quality') or 'standard').title()} from {draft['jobId']}: {how}."
        return pjob, {**block, "rationale": why[:300], "latencyMs": 0}

    def _reserve(self, tenant: str, usd: float, cfg: dict, policy: dict | None = None) -> str:
        """New spend for the agency in the current month, under its cap and the global stop; the month.
        ApiError limit_reached or spend_stop, with nothing reserved."""
        policy = policy or self._policy(tenant)
        try:
            return self.ledger.reserve(tenant, usd, cap_month=policy["cap"], cap_global=cfg["spend"]["capUsd"])
        except LimitReached:
            raise ApiError("limit_reached", LIMIT_REACHED) from None
        except SpendStop:
            raise ApiError("spend_stop", BUDGET_USED) from None

    def _existing(self, who: dict, job: dict) -> dict:
        if job["participantId"] != who["pid"]:
            raise ApiError("invalid_input", "That jobId is taken.", status=409)
        return self._with_poll(job)

    # ── transitions ─────────────────────────────────────────────────────────
    def _stage(self, job: dict, stage: str, since: float | None = None, **fields) -> None:
        """One job_stage line (features/pt-relay-trace.clan): the stage, ms since `since` (the stage before)
        and totalMs since the job was made. Never raises."""
        try:
            now = self.clock()
            total = now - parse_iso(job["createdAt"]) if job.get("createdAt") else None
            jobtrace.trace("job_stage", job.get("jobId"), stage=stage, op=job.get("op"),
                           provider=fields.pop("provider", job.get("provider")), model=fields.pop("model", job.get("model")),
                           ms=jobtrace.ms(None if since is None else now - since), totalMs=jobtrace.ms(total), **fields)
        except Exception:  # a trace never fails a job
            log.warning("job_stage %s for %s could not be written", stage, job.get("jobId"))

    def _save(self, job: dict, **changes) -> dict | None:
        """Apply changes and save; None when someone else saved first."""
        trial = dict(job)
        trial.update(changes)
        trial["updatedAt"] = iso(self.clock())
        if not self.store.save_job(trial):
            return None
        if trial["state"] != job["state"]:
            self._dog_job(trial, job["state"])
        return trial

    def _reload(self, job: dict) -> dict:
        return self._with_poll(self.store.get_job(job["jobId"]))

    def _finish(self, job: dict, state: str, *, error: dict | None = None, paid: bool = True,
                refund: bool = False, **changes) -> dict:
        """Move to a final state once, then give back the in-flight place, the
        provider slot and (when nothing was paid) the reserved spend and quota."""
        cost = dict(job["cost"])
        confirmed = changes.pop("confirmed", None)
        spend_delta = 0.0
        if not paid:
            spend_delta = -cost.get("reserved", 0)
            cost["reserved"] = 0
        elif confirmed is not None:
            spend_delta = confirmed - cost.get("reserved", 0)
            cost["confirmed"] = confirmed
            cost["unknown"] = False
        if state == "completed" and job["op"] in ("frame_edit", "region_edit") and changes.get("outputs"):
            if self._came_back_same(job, changes["outputs"][0]):
                changes["unchanged"] = True
        saved = self._save(job, state=state, error=error, cost=cost, _queue=None, _released=True,
                           queuePosition=None, **changes)
        if saved is None:
            return self._reload(job)
        if state == "completed" and job.get("_tenant"):
            # Whatever kind it is, the agency that asked for it may read every picture it came to (a cropped,
            # kept or redrawn output is a new hash the provider copy's hold does not cover).
            for sha in output_shas(changes.get("outputs")):
                self.store.hold(job["_tenant"], sha)
        now = self.clock()
        self._stage(saved, "landed" if state == "completed" else state,
                    since=job.get("_fetchedAt") if state == "completed" else None,
                    taskId=job.get("requestId"), error=(error or {}).get("code"),
                    message=jobtrace.clip((error or {}).get("message"), 500),
                    outputs=len(changes.get("outputs") or []) or None,
                    sinceSubmittedMs=jobtrace.ms(now - job["_submittedAt"]) if job.get("_submittedAt") else None,
                    costUsd=_with_agent(cost) if cost.get("agentUsd") else cost.get("confirmed"))
        self._release_take(job, job["jobId"])  # a clip_patch's take is free for the next fix, whatever the end
        if not job.get("_released"):
            if not job.get("_free"):
                self.store.incr(f"inflight#{job['participantId']}", "n", -1)
            if job.get("_slot"):
                self.store.incr(job["_slot"], "n", -1)
            if refund and job.get("_counted"):
                self.store.incr(f"{job['participantId']}#{job['_day']}", job["quotaClass"], -1)
            # Settled in the month the reservation was made in, at what the provider charged, past any cap.
            self.ledger.adjust(job.get("_tenant"), job.get("_month"), spend_delta)
            self.ledger.adjust_sound(job.get("_tenant"), job.get("_soundDay"), spend_delta)
            if paid and confirmed is not None:
                log.info("job %s settled: confirmed %.4f of reserved %.4f (ratio %.2f)", job["jobId"], confirmed,
                         job["cost"].get("reserved", 0),
                         confirmed / job["cost"]["reserved"] if job["cost"].get("reserved") else 0.0)
        return self._with_poll(saved)

    def _came_back_same(self, job: dict, out: dict) -> bool:
        """The edited picture is the one sent, almost pixel for pixel (sameness.py): the client offers no
        Apply. Only pictures in our own store are read, and a picture that cannot be read is not the same."""
        inp = (job.get("_req") or {}).get("input") or {}
        sent = inp.get("image") or {}
        urls = [sent.get("url"), out.get("url")]
        if not all(urls) or any(self.blobs.key_for_url(u) is None for u in urls):
            return False
        # A region edit is judged inside the area it was sent to change (the mask's bounds).
        region = inp.get("region") if job.get("op") == "region_edit" else None
        try:
            return sameness.same_picture(self.blobs.fetch(urls[0]), self.blobs.fetch(urls[1]), region)
        except Exception as e:  # never fails the job: the person still sees the picture
            log.warning("job %s: could not compare the edit with its frame: %s", job["jobId"], e)
            return False

    def _fail(self, job: dict, code: str, message: str, *, retryable: bool = False,
              provider_code: str | None = None, **kw) -> dict:
        err = {"code": code, "message": message, "retryable": retryable}
        if provider_code:
            err["providerCode"] = provider_code
        state = "uncertain" if code == "uncertain" else "failed"
        return self._finish(job, state, error=err, **kw)

    def _with_poll(self, job: dict) -> dict:
        job = dict(job)
        if job["state"] in TERMINAL:
            job.pop("nextPollS", None)
            return job
        min_poll = 2
        if job.get("provider"):
            sheet = self._sheet(job) or {}
            min_poll = max(min_poll, math.ceil(sheet.get("results", {}).get("minPollS", 1)))
        if job["state"] == "queued":
            min_poll = max(min_poll, 3)
        if job["quotaClass"] in ("video", "render"):
            min_poll = max(min_poll, 3 if job["quotaClass"] == "render" else 5)
        job["nextPollS"] = min_poll
        return job

    def _timeout_s(self, cfg: dict, job: dict) -> int:
        t = cfg["jobTimeoutS"]
        if job["quotaClass"] == "audio":
            return t.get("audio", AUDIO_TIMEOUT_S)
        return t["image"] if job["quotaClass"] in ("image", "text") else t["video"]

    def _queue_timeout_s(self, cfg: dict, job: dict) -> int:
        """How long a job may wait for a free slot (config queueTimeoutS, else QUEUE_TIMEOUT_S), never less
        than its running limit. Separate from jobTimeoutS: in a busy room a clip waits its turn instead of
        failing after 10 minutes of queue (2026-10-09, sized for 100 people)."""
        t = cfg.get("queueTimeoutS") or QUEUE_TIMEOUT_S
        if job["quotaClass"] == "audio":
            return max(t.get("audio", QUEUE_TIMEOUT_S["audio"]), self._timeout_s(cfg, job))
        wait = t["image"] if job["quotaClass"] in ("image", "text") else t["video"]
        return max(wait, self._timeout_s(cfg, job))

    # ── the queue ───────────────────────────────────────────────────────────
    def _slot_class(self, op: str) -> str:
        """video, audio, or image for the rest: a sound never takes a picture's or a clip's place at a provider."""
        return QUOTA_CLASS[op] if QUOTA_CLASS[op] in ("video", "audio") else "image"

    def _queue_position(self, job: dict) -> int:
        """Fair share: people with fewer jobs at a provider go first, then
        the oldest job. Counted among queued jobs of the same slot class."""
        cls = self._slot_class(self._runs_as(job))
        queued = [j for j in self.store.list_active("q") if self._runs_as(j) not in INTERNAL_OPS
                  and self._slot_class(self._runs_as(j)) == cls]
        running: dict[str, int] = {}
        for j in self.store.list_active("r"):
            running[j["participantId"]] = running.get(j["participantId"], 0) + 1
        queued.sort(key=lambda j: (running.get(j["participantId"], 0), j["createdAt"], j["jobId"]))
        ids = [j["jobId"] for j in queued]
        return ids.index(job["jobId"]) if job["jobId"] in ids else 0

    def _free_slots(self, candidates: list[str], cls: str) -> int:
        free = 0
        for p in candidates:
            limit = (self.registry.sheet(p) or {}).get("concurrency", {}).get(cls, 0)
            free += max(0, int(limit - self.store.counters(f"slots#{p}#{cls}").get("n", 0)))
        return free

    def _dispatch(self, job: dict, cfg: dict) -> dict:
        if job["state"] != "queued":
            return self._with_poll(job)
        op = self._runs_as(job)
        if op == "shot_list":
            return self._run_shot_list(job, cfg)
        if op == "write":
            return self._run_write(job)
        if op == "read":
            return self._run_read(job)
        if op in audio.CLAUDE_OPS:
            return self._run_sound_step(job)
        if op == "audio_mix":
            return self._run_audio_mix(job)
        if job.get("_reuse"):
            return self._land_reused(job)
        if job.get("_free") and op == "region_edit" and job["_req"]["input"].get("editPlan"):
            return self._run_edit_plan(job, cfg)
        if job.get("_free") and op == "frame" and job["_req"]["input"].get("check"):
            return self._run_picture_check(job)
        if job.get("_free") and op == "cutdown":
            step = (job["_req"]["input"].get("cutdown") or {}).get("step", "render")
            return self._run_cutdown_plan(job) if step == "plan" else self._run_cutdown_render(job, cfg)
        if job.get("_free") and op == "resize" and (job["_req"]["input"].get("resize") or {}).get("step") == "plan":
            return self._run_size_plan(job, cfg)
        if job.get("_free") and op == "delayer":
            return self._run_layer_read(job)
        if job.get("_free"):
            return self._run_resize_free(job)
        if op == "stitch":
            return self._run_stitch(job, cfg)
        if op == "clip_patch" and not job.get("_stage"):
            return self._run_cut(job, cfg)
        if (op == "clip" and not job.get("_stage") and "_mediaCuts" not in job
                and media_send.windowed(job["_req"]["input"])):  # a video's or a voice's window, cut once (part 2)
            return self._run_media_cuts(job, cfg)
        if op == "clip" and not job.get("_stage") and connected.stills_needed(job["_req"]["input"]):
            return self._run_stills(job, cfg)
        if job.get("_notBefore", 0) > self.clock():  # its provider asked us to wait (a 429's Retry-After)
            return self._with_poll(job)
        cls = self._slot_class(op)
        candidates = [p for p in self._job_candidates(cfg, job) if p not in job["_tried"]]
        if not candidates:
            return self._fail(job, "capability_missing", "No provider can do this step right now.",
                              paid=False, refund=True)
        position = self._queue_position(job)
        if position >= self._free_slots(candidates, cls):
            return self._with_poll({**job, "queuePosition": position})
        for provider in candidates:
            limit = (self.registry.sheet(provider) or {}).get("concurrency", {}).get(cls, 0)
            slot = f"slots#{provider}#{cls}"
            if limit <= 0 or not self.store.incr(slot, "n", 1, limit):
                continue
            outcome = self._submit(job, cfg, provider, slot)
            if outcome is not None:
                return outcome
            job = self.store.get_job(job["jobId"])  # refused before acceptance: try the next one
            if job["state"] != "queued":
                return self._with_poll(job)
        if not [p for p in self._job_candidates(cfg, job) if p not in job["_tried"]]:
            return self._exhausted(job, cfg)
        return self._with_poll({**job, "queuePosition": 0})

    def _exhausted(self, job: dict, cfg: dict) -> dict:
        """Every provider in the job's chain refused it before accepting it."""
        last = job.get("_lastError") or ""
        first = job.get("fallbackReason")
        if first and last.startswith(f"{FLOOR}: "):
            # The floor refused too, after the first provider could not make it: say both.
            if job.get("_floorSheet"):  # Runway's sheet cannot do it (a masked clip_edit): sending it again cannot work
                return self._fail(job, "capability_missing", f"{first} {sheet_refusal(job['op'], last, either=True)}",
                                  paid=False, refund=True)
            return self._fail(job, "provider_unavailable",
                              f"{first} {PROVIDER_NAMES[FLOOR]} could not take it either ({last.partition(': ')[2]}). Try again.",
                              retryable=True, paid=False, refund=True)
        if job["_tried"] and job.get("_sheetOnly") and last:
            # Every provider ruled the request out on its sheet: sending it again cannot work.
            return self._fail(job, "capability_missing", sheet_refusal(job["op"], last), paid=False, refund=True)
        return self._fail(job, "provider_unavailable", "No provider could take this job. Try again.",
                          retryable=True, paid=False, refund=True)

    def _floor_admission(self, job: dict, cfg: dict, estimate: float) -> tuple[dict | None, str | None]:
        """A job holding no reservation about to run: on the floor after its first provider kept its
        reservation (it may have charged for its attempt), or resumed after an ask. Its price is new
        spend, admitted in the current month under the agency's cap and the global stop. (the failed
        job, None) when refused; (None, the month) when it may run; (None, None) when nothing is new."""
        if estimate <= 0 or job["cost"].get("reserved", 0) != 0:
            return None, None
        try:
            return None, self._reserve(job.get("_tenant"), estimate, cfg)
        except ApiError as e:
            first = job.get("fallbackReason")
            if first:
                why = "your agency's monthly limit is reached" if e.code == "limit_reached" else "the generation budget is used up"
                message = f"{first} {PROVIDER_NAMES.get(FLOOR, FLOOR)} could not make it instead: {why}."
            else:
                message = e.message
            return self._fail(job, e.code, message, paid=False, refund=True), None

    def _fall_back(self, job: dict, cfg: dict, code: str, message: str, *, paid: bool = True,
                   refund: bool = False, retryable: bool = False, provider_code: str | None = None,
                   may_charge: bool = False, **kw) -> dict:
        """A provider in front of the floor failed for a provider or account reason, before or after
        submit: make the job again on the floor's default model, once. Otherwise fail as before.
        paid: the first provider may have charged for it, so its reservation stays spent.
        may_charge: it may have the job (uncertain), so the job says it may still charge."""
        provider = job.get("provider")
        floor = self._floor(cfg, job["op"])
        if code in NO_FALLBACK or not floor or provider == floor or floor in job["_tried"]:
            return self._fail(job, code, message, retryable=retryable, provider_code=provider_code,
                              paid=paid, refund=refund, **kw)
        charge = f"{PROVIDER_NAMES.get(provider, provider)} may still charge for its attempt."
        reason = could_not(provider, message) + (f" {charge}" if may_charge else "")
        cost = dict(job["cost"])
        spend_back = 0.0 if paid else -cost.get("reserved", 0)
        cost.update(estimate=0.0, reserved=0.0)  # _submit reserves the floor's price
        front = [p for p in self._job_candidates(cfg, job) if p != floor]
        tried = job["_tried"] + [p for p in front if p not in job["_tried"]]
        log.info("job %s: %s failed (%s); making it on %s", job["jobId"], provider, code, floor)
        self._stage(job, "requeued", error=code, message=jobtrace.clip(message, 500), to=floor,
                    taskId=job.get("requestId"))
        saved = self._save(job, state="queued", provider=None, model=None, requestId=None, _slot=None, _queue="q",
                           queuePosition=None, cost=cost, _tried=tried,
                           _first=job.get("_first") or {"provider": provider, "model": job.get("model")},
                           fallbackReason=reason, _lastError=f"{provider}: {message}"[:300], _sheetOnly=False,
                           _queuedAt=self.clock(), _submittedAt=None, _nextCheckAt=None, _leaseUntil=None,
                           _fetchErrors=None, director=None)
        if saved is None:
            return self._reload(job)
        if job.get("_slot"):
            self.store.incr(job["_slot"], "n", -1)
        self.ledger.adjust(job.get("_tenant"), job.get("_month"), spend_back)
        return self._dispatch(saved, cfg)

    def _submit(self, job: dict, cfg: dict, provider: str, slot: str) -> dict | None:
        """Director, then provider submit. None means the provider refused before
        accepting and the job is back in the queue for the next provider."""
        # A picked model runs on its own provider; anywhere else (the floor) the default runs, or the
        # first alternate the agency allows when it has turned the default's maker off. A clip_patch's
        # model was chosen before the job ran (config clipPatch.model), its price by the cut's length.
        picked = job.get("model") if job["op"] == "clip_patch" else self._picked(job, provider)
        # Auto (features/claude-layer.clan): on the provider its candidates are on, Dex reads the raw sheet (every
        # candidate's entry) and the reservation stays at the dearest until Dex has picked.
        auto = job.get("_auto") if provider == job.get("_autoProvider") else None
        if auto:
            picked = None
        op, hears = self._runs_as(job), hearing.wanted(job["_req"])
        sheet = effective_sheet(self.registry.sheet(provider), op, picked)
        priced = hearing.as_listen(job["_req"]["input"]) if hears else job["_req"]["input"]
        estimate, unknown = self._estimate(op, provider, picked, priced, seconds=self._cut_seconds(job),
                                           level=self._level(job))
        if auto:
            estimate, unknown = max(estimate, *(c["usd"] for c in auto)), unknown
        refused, new_month = self._floor_admission(job, cfg, estimate)
        if refused is not None:
            self.store.incr(slot, "n", -1)
            return refused
        month = new_month or job.get("_month")
        cost = {**job["cost"], "estimate": estimate, "reserved": estimate, "unknown": unknown}
        model = sheet["ops"][op]["model"]
        first = job.get("_first") or {"provider": provider, "model": model}
        moved = {"fallbackFrom": first} if first["provider"] != provider else {}
        shape = target_aspect(job["op"], job["_req"].get("input") or {})
        saved = self._save(job, state="submitting", provider=provider, model=model, _slot=slot,
                           _queue="r", cost=cost, queuePosition=None, _first=first, _month=month,
                           _aspect={"w": shape[0], "h": shape[1]} if shape else None, **moved)
        if saved is None:
            self.store.incr(slot, "n", -1)
            if new_month:
                self.ledger.adjust(job.get("_tenant"), new_month, -estimate)
            return self._reload(job)
        if not new_month:  # the reservation it holds moves to this provider's price, in its own month
            self.ledger.adjust(job.get("_tenant"), month, estimate - job["cost"].get("reserved", 0))
            self.ledger.adjust_sound(job.get("_tenant"), job.get("_soundDay"), estimate - job["cost"].get("reserved", 0))
        job = saved

        reused = self._promote_job(job, provider, model) if job["_req"].get("promoteFrom") else None
        try:
            if hears:
                directed, block = {"providerJob": hearing.provider_job(job["_req"]["input"], provider, model)}, None
            elif job["op"] in audio.PROVIDER_OPS:  # sent as it was written: no director between the words and the voice
                directed, block = {"providerJob": audio.provider_job(job["op"], job["_req"]["input"], provider, model)}, None
            else:
                directed, block = ({"providerJob": reused[0]}, reused[1]) if reused else self._direct(job, sheet, auto=auto)
        except ApiError as e:
            return self._fail(job, e.code, e.message, paid=False, refund=True)
        if job.get("_autoOff"):
            block = {**block, "rationale": f"{AUTO_OFF.format(label=job['_autoOff'])} {block.get('rationale') or ''}".strip()}
        if directed.get("question"):
            return self._ask(job, directed["question"], block)
        routed = model
        if auto and directed.get("providerJob"):
            job, sheet, model = self._settle_auto(job, provider, auto, directed["providerJob"], model)
        # Change this frame runs as the op Dex resolved (features/frame-change-edit.clan): the adapter,
        # its sheet and its price are that op's, and a change of camera movement only draws nothing.
        run_as = op
        if job["op"] == "frame_edit":
            run_as = (directed.get("frameEdit") or {}).get("runAs") or "frame"
            if run_as == "none":
                return self._finish(job, "completed", director=block, outputs=[], kind="generated",
                                    paid=False, refund=True)
            job = self._reserve_as(job, provider, run_as)
        pjob = directed["providerJob"]
        if job.get("_keepSeed") is not None and job["op"] == "clip" and pjob.get("model") == model:
            pjob = {**pjob, "seed": job["_keepSeed"]}  # a remake keeps its parent's seed on the same model
        made = []  # the relay's own artifacts the provider reads (a clip_patch's cut and still)
        if job["op"] == "clip" and job["_req"]["input"].get("media"):
            try:
                pjob, block, sent = self._media_provider_job(job, pjob, block, provider, model,
                                                             routed if auto else None)
            except ApiError as e:
                return self._fail(job, e.code, e.message, paid=False, refund=True, director=block)
            made += sent
        if job["op"] == "clip_patch":
            try:
                run_as, pjob, made = self._patch_provider_job(job, pjob, provider)
            except ApiError as e:
                return self._fail(job, e.code, e.message, paid=False, refund=True, director=block)
        if job["op"] == "resize" or (job["op"] == "upscale" and job["_req"]["input"].get("delivery")):
            try:
                pjob, made = (self._resize_provider_job(job, pjob, provider, sheet) if job["op"] == "resize"
                              else self._delivery_provider_job(job, pjob))
            except ApiError as e:
                return self._fail(job, e.code, e.message, paid=False, refund=True, director=block)
        if job["op"] == "delayer":
            try:
                pjob, made = self._delayer_provider_job(job, provider, sheet)
            except ApiError as e:  # a picture Runway would refuse: said plainly, before any spend
                return self._fail(job, e.code, e.message, paid=False, refund=True, director=block)
        if job["op"] == "clip" and job.get("_frames"):  # a take's stills the clip starts and lands on
            made += list(job["_frames"].values())
        sized = self._sized(job, provider, model, pjob)
        set_job_context(run_as, asset_refs(job["_req"]["input"]) + made, job["jobId"])
        softened_from = None  # the words the provider's text check refused, when the job was sent again plainer
        while True:
            try:
                request_id = self._adapter(job, provider).submit(pjob)
                break
            except Moderated as e:
                if job["op"] == "clip" and not softened_from and soften.text_refusal(e.provider_code, e.message):
                    # The words were refused (Runway's text check), before any task: once more, plainer, the same job.
                    softened_from = pjob["prompt"]
                    pjob = {**pjob, "prompt": self._plainer(job, sheet, pjob)}
                    log.info(json.dumps({"kind": "softened", "jobId": job["jobId"], "providerCode": e.provider_code}))
                    continue
                if softened_from:
                    return self._fail(job, "moderated", f"{soften.TWICE} ({e.provider_code or 'moderated'}).",
                                      provider_code=e.provider_code, paid=False, director=self._softened_block(block, pjob),
                                      softened=True, _softenedFrom=softened_from)
                return self._fail(job, "moderated", e.message, provider_code=e.provider_code, paid=False,
                                  director=block)
            except ProviderError as e:
                if e.accepted:
                    return self._fall_back(job, cfg, "uncertain", "The provider may have this job; it will not be sent again.",
                                           provider_code=e.provider_code, director=block, may_charge=True)
                if job["op"] == "clip_patch" and e.provider_code in ("401", "403"):
                    # Aleph 2 not on our key (an entitlement refusal): nothing was made, so nothing is kept. Choosing
                    # another model is config clipPatch.model, before a job runs (owner, 2026-10-13).
                    return self._fail(job, "provider_failed", PATCH_UNAVAILABLE, provider_code=e.provider_code,
                                      paid=False, refund=True, director=block)
                if isinstance(e, CapabilityMissing) or e.code in ("provider_unavailable", "queue_full", "capability_missing"):
                    # A sheet refusal is about the request; an outage or a full queue is about the provider.
                    sheet = isinstance(e, CapabilityMissing) or e.code == "capability_missing"
                    sheet_only = job.get("_sheetOnly", True) and sheet
                    tried = job["_tried"] + [provider]
                    rest = [p for p in self._job_candidates(cfg, job) if p not in tried]
                    retry_after = getattr(e, "retry_after_s", None)
                    if provider == FLOOR and not rest and not sheet and e.retryable and retry_after is not None:
                        # Runway, the last of the chain, asked us to wait (a 429 with Retry-After; its adapter reads
                        # the header only there): wait in the queue and send it there again then. It failed at once
                        # before (2026-10-09); the queue timeout still bounds the wait. An outage still fails at once.
                        wait = max(1, int(retry_after))
                        back = self._save(job, state="queued", provider=None, model=None, _slot=None, _queue="q",
                                          _lastError=f"{provider}: {e.message}"[:300], _notBefore=self.clock() + wait)
                        self.store.incr(slot, "n", -1)
                        self._stage(job, "requeued", error=e.code, message=jobtrace.clip(e.message, 500), retryAfterS=wait)
                        if back is None:
                            return self._reload(job)
                        return self._with_poll(back)
                    # Why the job left this provider, for the next one. The floor is the last: no "Runway could not
                    # make it" in front of "Runway cannot do this step either" (it said Runway twice, 2026-10-09).
                    reason = job.get("fallbackReason") or (could_not(provider, e.message) if rest else None)
                    back = self._save(job, state="queued", provider=None, model=None, _slot=None, _queue="q",
                                      _tried=tried, _lastError=f"{provider}: {e.message}"[:300],
                                      _sheetOnly=sheet_only, _floorSheet=sheet, fallbackReason=reason)
                    self.store.incr(slot, "n", -1)
                    self._stage(job, "requeued", error=e.code, message=jobtrace.clip(e.message, 500), refused=True)
                    if back is None:
                        log.error("job %s: could not requeue after %s refused", job["jobId"], provider)
                    return None
                return self._fall_back(job, cfg, e.code, e.message, retryable=e.retryable, provider_code=e.provider_code,
                                       paid=False, refund=True, director=block)
            except Exception as e:  # timeout, reset: it may have been accepted
                log.exception("submit to %s raised", provider)
                return self._fall_back(job, cfg, "uncertain",
                                       f"The provider may have this job; it will not be sent again ({type(e).__name__}).",
                                       director=block, may_charge=True)
        now = self.clock()
        min_poll = (sheet.get("results") or {}).get("minPollS", 1)
        plainer = {"softened": True, "_softenedFrom": softened_from} if softened_from else {}
        saved = self._save(job, state="submitted", requestId=str(request_id),
                           director=self._softened_block(block, pjob) if softened_from else block,
                           _submittedAt=now, _nextCheckAt=now + min_poll, quality=sized, **plainer)
        self._stage(job, "submitted", since=job.get("_queuedAt") or parse_iso(job["createdAt"]), taskId=str(request_id),
                    provider=provider, model=pjob.get("model") or model, runAs=run_as if run_as != job["op"] else None,
                    softened=True if softened_from else None, lostRace=True if saved is None else None)
        if saved is None:
            log.error("job %s: provider %s accepted request %s but the ledger write lost a race",
                      job["jobId"], provider, request_id)
            return self._reload(job)
        return self._with_poll(saved)

    def _resend_plainer(self, job: dict, adapter, sheet: dict, st, now: float, min_poll: float) -> dict | None:
        """A clip whose words the provider refused after taking the task: sent again once with plainer words, the
        same provider job otherwise. None when it was already softened or cannot go again (the caller fails it)."""
        block = job.get("director") or {}
        pjob = (block.get("output") or {}).get("providerJob")
        if job.get("softened"):
            return self._fail(job, "moderated", f"{soften.TWICE} ({st.provider_code or 'moderated'}).",
                              provider_code=st.provider_code, paid=False)
        if not pjob or not pjob.get("prompt"):
            return None
        refused = pjob["prompt"]
        pjob = {**pjob, "prompt": self._plainer(job, sheet, pjob)}
        log.info(json.dumps({"kind": "softened", "jobId": job["jobId"], "providerCode": st.provider_code, "at": "status"}))
        made = list((job.get("_frames") or {}).values()) if job.get("_frames") else []
        set_job_context("clip", asset_refs(job["_req"]["input"]) + made, job["jobId"])
        try:
            request_id = adapter.submit(pjob)
        except Moderated as e:
            return self._fail(job, "moderated", f"{soften.TWICE} ({e.provider_code or 'moderated'}).",
                              provider_code=e.provider_code, paid=False, director=self._softened_block(block, pjob),
                              softened=True, _softenedFrom=refused)
        except Exception:
            log.exception("plainer resend of %s raised", job["jobId"])
            return None
        saved = self._save(job, state="submitted", requestId=str(request_id), director=self._softened_block(block, pjob),
                           _submittedAt=now, _nextCheckAt=now + min_poll, softened=True, _softenedFrom=refused)
        self._stage(job, "submitted", since=job.get("_submittedAt"), taskId=str(request_id), softened=True,
                    replaces=job.get("requestId"))
        return self._with_poll(saved or job)

    def _plainer(self, job: dict, sheet: dict, pjob: dict) -> str:
        """A refused clip's words made plainer (soften.py): Dex rewrites them, keeping every beat and a take's
        timing lines; a rewrite that loses the take's timing, or the passthrough, uses soften's word map. The word
        map then goes over whatever was written, so no weapon wording is ever sent twice."""
        refused = pjob["prompt"]
        try:
            out, _ = self._direct(job, sheet, refused=refused)
            words = ((out.get("providerJob") or {}).get("prompt") or "").strip() or refused
        except ApiError:
            words = refused
        inp = job["_req"]["input"]
        if connected.mode_of(inp) in connected.TAKE_MODES:
            _, starts, _ = connected.take_plan(inp, sheet["ops"]["clip"])
            if connected.timing_problem(words, starts, pjob.get("durationS") or 0):
                words = refused
        return soften.plain_words(words)

    @staticmethod
    def _softened_block(block: dict, pjob: dict) -> dict:
        """The director block with the words that were sent, and why they changed (the History's reason)."""
        output = dict(block.get("output") or {})
        if output.get("providerJob"):
            output["providerJob"] = {**output["providerJob"], "prompt": pjob["prompt"]}
        return {**block, "output": output, "rationale": f"{soften.NOTE} {block.get('rationale', '')}".strip()[:300]}

    def _sized(self, job: dict, provider: str, model: str, pjob: dict) -> dict | None:
        """The clip's quality on the provider job (features/clip-quality.clan): the level and its size for the
        adapter, and for an edit that takes a size, the clip's shape. Returns what the job records
        ({level, size}); None where the model keeps the clip's own size."""
        if job["op"] not in QUALITY_OPS:
            return None
        _, level, entry = quality_choice(self.registry.sheet(provider) or {}, job["op"], model, self._level(job))
        spec = effective_sheet(self.registry.sheet(provider) or {}, job["op"], model)["ops"][job["op"]]
        if not entry or spec.get("keepsSize"):
            return None
        pjob["quality"] = {"level": level, **entry}
        shape = (job["_req"].get("input") or {}).get("ratio")
        if job["op"] == "clip_edit" and shape and not pjob.get("ratio"):
            pjob["ratio"] = shape
        return {"level": level, "size": tier_label(entry["tier"])}

    def _settle_auto(self, job: dict, provider: str, auto: list[dict], pjob: dict, default: str) -> tuple[dict, dict, str]:
        """Auto, once Dex has picked (features/claude-layer.clan): the model is Dex's pick when it is a candidate, else the
        routed default; the reservation moves from the dearest to its price, and the job says it ran on Auto. Returns the
        job, the sheet it runs on and its model."""
        chosen = pjob.get("model") if pjob.get("model") in {c["model"] for c in auto} else (
            auto[0]["model"] if job.get("_autoMedia") else default)
        pjob["model"] = chosen
        estimate, unknown = self._estimate(job["op"], provider, chosen, job["_req"]["input"], level=self._level(job))
        delta = estimate - job["cost"].get("reserved", 0)
        saved = self._save(job, model=chosen, autoModel=True,
                           cost={**job["cost"], "estimate": estimate, "reserved": estimate, "unknown": unknown})
        if saved is None:
            saved = job
        elif delta:
            self.ledger.adjust(job.get("_tenant"), job.get("_month"), delta)
        self._stage(saved, "auto_picked", model=chosen, candidates=[c["model"] for c in auto])
        return saved, effective_sheet(self.registry.sheet(provider), job["op"], chosen), chosen

    def _label_of(self, provider: str, model: str | None) -> str:
        """A model's name for people: its label on the sheet, else its id."""
        m = ((self.registry.sheet(provider) or {}).get("models") or {}).get(model or "") or {}
        return m.get("familyLabel") or m.get("label") or (model or "the routed model")

    def _auto_models(self, cfg: dict, op: str, inp: dict, allow: dict, level: str | None) -> list[dict]:
        """Auto's candidates (features/claude-layer.clan): the models of `op` on its first routed provider that the agency
        allows, that can make this request, and that have a price: [{provider, model, label, usd}] in the sheet's order.
        A region_edit with a mask offers the mask models, without one the whole-picture models; a request with more refs
        than a model takes, a last frame on a model without one, or a character with no frame on a model that needs a
        frame, leaves that model out. A family (Kling O3) is one candidate, its member for the level."""
        chain = self._chain(cfg, op, None, allow, inp)
        if not chain:
            return []
        provider = chain[0]
        sheet = self.registry.sheet(provider) or {}
        models = [m for m in op_models(sheet, op) if self._model_on(provider, m, allow)]
        if op == "region_edit":
            whole = set(whole_picture_models(sheet, op))
            models = [m for m in models if (m not in whole) == bool(inp.get("mask") and inp.get("region"))]
        out: list[dict] = []
        seen: set[str] = set()
        for m in models:
            if op in QUALITY_OPS:
                m = quality_choice(sheet, op, m, level)[0]
            if m in seen or not self._model_on(provider, m, allow):
                continue
            seen.add(m)
            es = effective_sheet(sheet, op, m)
            most = (es.get("refs") or {}).get("max")
            sends = len(inp.get("refs") or []) + (1 if op == "region_edit" else 0)  # an edit sends its picture too
            if inp.get("refs") and most is not None and sends > int(most):
                continue
            if op == "clip":
                video = es.get("video") or {}
                if inp.get("lastFrame") and not video.get("lastFrame"):
                    continue
                character = any(r.get("role") == "character" for r in inp.get("refs") or [])
                if not inp.get("image") and character and not video.get("refsWithoutFrame"):
                    continue
                if connected.problems(inp, es, es["ops"]["clip"]):
                    continue
                if media_send.problems(inp, sheet, m, self._label_of(provider, m)):  # over what it takes of the media
                    continue
            usd, unknown = self._estimate(op, provider, m, inp, level=level)
            if unknown:
                continue
            cand = {"provider": provider, "model": m, "label": self._label_of(provider, m), "usd": usd}
            if op == "clip" and media_send.wanted_kinds(inp):
                cand["takes"] = media_send.takes(inp, sheet, m)
            out.append(cand)
        return out

    @staticmethod
    def _relative(auto: list[dict]) -> list[dict]:
        """Auto's candidates as Dex reads them: each price over the cheapest (for Claude only, never shown)."""
        low = min((c["usd"] for c in auto if c["usd"] > 0), default=0) or 1
        return [{"model": c["model"], "label": c["label"], "relativeCost": round(c["usd"] / low, 2)} for c in auto]

    def _reserve_as(self, job: dict, provider: str, op: str) -> dict:
        """A frame_edit reserved the dearer of its two ops; once Dex has read the words, the reservation
        follows the op it runs as, priced at the request's settings (contracts/pricing.py), and the
        agency's month in the ledger moves by the difference (features/tenant-limits.clan)."""
        estimate, unknown = self._estimate(op, provider, None, job["_req"]["input"])
        delta = estimate - job["cost"].get("reserved", 0)
        if not delta:
            return job
        saved = self._save(job, cost={**job["cost"], "estimate": estimate, "reserved": estimate, "unknown": unknown})
        if saved is None:
            return job
        self.ledger.adjust(job.get("_tenant"), job.get("_month"), delta)
        return saved

    # A frame_edit's current frame reaches Dex within this, or the words go as they are (features/frame-change-edit.clan).
    FRAME_FETCH_S = 3.0

    def _frame_image(self, job: dict, url: str | None = None) -> tuple[list | None, str | None]:
        """The current frame, downscaled as a character card's picture (cards.downscale), for a director
        that looks at it: ([image], None), or (None, why the passthrough makes the job instead). Only
        pictures in our own store, within FRAME_FETCH_S; an agency that has turned Claude off
        (tenant-limits' allow.claude) sends it nowhere."""
        if not getattr(self.director, "sees_images", False):
            return None, None
        if not self._policy(job.get("_tenant"))["allow"]["claude"]:
            return None, "your agency keeps its pictures from Claude"
        url = url or ((job["_req"].get("input") or {}).get("image") or {}).get("url") or ""
        if self.blobs.key_for_url(url) is None:
            return None, "the frame is not one of ours"
        from concurrent.futures import ThreadPoolExecutor, TimeoutError as FetchTimeout

        from cards import downscale
        pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="frame")
        try:
            data = pool.submit(self.blobs.fetch, url).result(timeout=self.FRAME_FETCH_S)
            media_type, b64 = downscale(data)
        except FetchTimeout:
            log.warning("job %s: the frame took over %ss to fetch; the words go as they are", job["jobId"], self.FRAME_FETCH_S)
            return None, f"the frame did not load within {self.FRAME_FETCH_S:g} s"
        except Exception as e:
            log.warning("job %s: could not read the frame (%s); the words go as they are", job["jobId"], e)
            return None, "the frame could not be read"
        finally:
            pool.shutdown(wait=False)
        return [{"media_type": media_type, "data": b64}], None

    def _direct(self, job: dict, sheet: dict | None, refused: str | None = None, *, auto: list | None = None,
                clip_model: dict | None = None) -> tuple[dict, dict]:
        """`refused`: words the provider's text check refused; the director makes them plainer (soften.py). `auto`: Auto's
        candidates, which Dex picks among; `clip_model`: the shot list's clip model (features/claude-layer.clan)."""
        start = self.clock()
        # An agency that turned Claude off gets the passthrough director and no cards (features/tenant-limits.clan);
        # a frame_edit Dex cannot look at gets the passthrough too (features/frame-change-edit.clan).
        claude = self._policy(job.get("_tenant"))["allow"]["claude"]
        director = self.director if claude and job["op"] not in NO_DIRECTOR_OPS else PassthroughDirector()
        if ((job["_req"].get("input") or {}).get("planned")):
            # A step of an edit plan: its words are the plan's, already Claude's and in the model's dialect, so no
            # second call per step (features/claude-layer.clan, item 11).
            director = PassthroughDirector()
        try:
            self._use_director_config(director)
            req = job["_req"]
            raw = words_for_remove(req.get("input") or {})
            if req["op"] == "clip_patch":
                # Dex writes for the cut, never the whole take: the window the relay cut out, and the frame
                # at the note's moment (the edited still when the person made one).
                cut = job.get("_cut") or {}
                raw = {**raw, "video": cut.get("video") or raw.get("video"),
                       **({"still": raw.get("still") or cut["still"]} if raw.get("still") or cut.get("still") else {})}
            if req["op"] == "clip" and job.get("_frames"):  # the stills cut from a take: the clip's first and last frames
                raw = connected.with_stills(raw, job["_frames"])
            # The candidates nobody asked for, cut to the op's limit (picks.py; features/pt-claude-picks.clan).
            raw = picks.prepare(req["op"], raw, self.config().get("director"))
            # Extra views over this provider's ref limits are left out, not refused (names.fit_refs).
            inp, dropped = names.fit_refs(req["op"], raw, sheet)
            if dropped:
                log.info("job %s: left out %s for %s's ref limits", job["jobId"], ", ".join(dropped), job.get("provider"))
            # The refs' cards and the pictures the job is about, fetched together: at most the cards' budget before Dex.
            sees = claude and getattr(director, "sees_images", False) and req["op"] in SEEN_OPS
            inp, kinds, extra_cards, (seen, labels, unseen_picture) = self._cards_and_pictures(job, inp, claude, sees)
            # The director sees wire tags (names.py); the ledger keeps the participant's names.
            wired = names.to_wire(req["op"], inp)
            offered_all = list(wired.get("offered") or [])
            uncarded: list[str] = []
            if offered_all and not isinstance(director, PassthroughDirector):
                # Dex reads a candidate's card, never the picture: one not carded in time sits out this job, named in
                # `left` ("not looked at yet"); the next job has it (cards.py makes it meanwhile).
                uncarded = [o["tag"] for o in offered_all if not o.get("card")]
                carded = [o for o in offered_all if o.get("card")]
                wired = {k: v for k, v in wired.items() if k != "offered"} | ({"offered": carded} if carded else {})
            if refused:
                wired = {**wired, "refused": refused}
            if wired.get("answer"):  # what was asked, and what the person chose, in words the director reads
                q = self._asked(job) or {}
                a = wired["answer"]
                chose = next((o for o in q.get("options", []) if o["id"] == a.get("optionId")), None)
                wired = {**wired, "answer": {**a, **({"question": q["text"]} if q.get("text") else {}),
                                              **({"chose": chose["label"]} if chose else {}),
                                              **({"value": chose["value"]} if chose and "value" in chose else {})}}
            kw, unseen = {}, None
            if req["op"] == "frame_edit" and claude:
                images, unseen = self._frame_image(job)
                cast = (inp.get("castFrame") or {}).get("url")
                if images and cast:  # a redraw's cast frame: Dex sees its people too, after the frame
                    more, _ = self._frame_image(job, cast)
                    images += more or []
                if images:
                    kw = {"images": images}
                elif unseen:  # Dex cannot see the frame: the words go as they are, and the History says why
                    director = PassthroughDirector()
            elif req["op"] == "clip_patch" and inp.get("still"):
                images, _ = self._frame_image(job, inp["still"]["url"])  # Dex looks at the moment; without it, the words
                if images:
                    kw = {"images": images}
            elif seen:
                kw = {"images": seen, "pictures": labels}
            elif req["op"] == "region_edit" and unseen_picture:
                # Dex cannot see the picture it would edit: the words go as they are, and the History says why.
                director, unseen = PassthroughDirector(), unseen_picture
            if auto and director is self.director:
                kw["auto_models"] = self._relative(auto)
            if clip_model:
                kw["clip_model"] = clip_model
            room = self._room()
            if room is not None:
                kw["room_s"] = room
            out = dict(call_with(director.direct, {**req, "input": wired}, sheet, **kw))
            say_unrecognisable(out, req["op"], raw.get("brief"), sheet, wired)  # a passthrough take had no such line (Tidewell UAT)
            if unseen:
                what = "picture" if req["op"] == "region_edit" else "frame"
                out["rationale"] = f"Dex could not look at the {what} ({unseen}), so your words went as they are."[:300]
        except PromptTooOld as e:  # a config with director.v5 under contract 3: said plainly, never run
            log.error("%s", e)
            raise ApiError("internal", str(e)) from e
        except (DirectorError, shotfit.CountRefused) as e:
            if job["op"] != "shot_list":
                log.exception("director failed")
                raise ApiError("internal", f"The director failed ({type(e).__name__}).") from e
            # A plan Dex's checks refused reaches the person as its words, with Try again (features/pt-step-controls.clan),
            # never "The director failed (DirectorError)".
            log.warning("job %s: the plan was refused: %s", job.get("jobId"), e)
            said = str(e).splitlines()[0][:300] if str(e) else "it did not pass the checks"
            raise ApiError("internal", said if getattr(e, "words", True) else f"Claude's plan could not be used ({said}). Try again.") from e
        except Exception as e:
            log.exception("director failed")
            raise ApiError("internal", f"The director failed ({type(e).__name__}).") from e
        if offered_all and "providerJob" in out:
            # What did not go, for History's "left out N" (director output `left`, the relay's own).
            gone = picks.left(offered_all, out.get("added") or [], uncarded)
            if gone:
                out["left"] = gone
        model = out.pop("_model", getattr(director, "model", "unknown"))
        usage = out.pop("_usage", None)
        fallback = out.pop("_fallback", None)  # Dex's answer could not be used, or Claude could not be reached
        self._agent_spend(job, usage, model)
        version = out.pop("_promptVersion", getattr(director, "prompt_version", "director.v0"))
        given = out.pop("_input", None)  # what Dex received (director/record.py); the passthrough has none
        errors = self.contracts.errors("director.schema.json", out)
        if errors:
            raise ApiError("internal", f"The director's answer did not match its schema: {errors[0]}")
        block = {"model": model, "promptVersion": version, "output": out,
                 "rationale": out.get("rationale", ""), "latencyMs": int((self.clock() - start) * 1000)}
        if given is not None:
            block["input"] = given
        if fallback:  # the job went on the passthrough: why, and whether Claude itself was unavailable
            block["fallback"] = fallback
        tokens = _usage_block(usage)
        if tokens:  # the director call's token counts on the job record (round 4: only the relay log had them)
            block["usage"] = tokens
        # What the director was told each picture shows (the History's "What the director saw").
        used = [{"tag": r["tag"], "sha256": r["asset"]["sha256"], "kind": kinds.get(r["asset"]["sha256"], "other"), "card": r["card"]}
                for r in wired.get("refs") or [] if r.get("card") and r.get("tag")]
        used += [c for c in extra_cards if c["sha256"] not in {u["sha256"] for u in used}]
        # The candidates Dex added, with the card it read for each (History: "Claude added @x · why").
        added_tags = {a.get("name") for a in out.get("added") or []}
        used += [{"tag": o["tag"], "sha256": o["asset"]["sha256"], "kind": kinds.get(o["asset"]["sha256"], "other"), "card": o["card"]}
                 for o in offered_all if o.get("tag") in added_tags and o.get("card")
                 and o["asset"]["sha256"] not in {u["sha256"] for u in used}]
        if used:
            block["cards"] = used
        return out, block

    def _with_cards(self, job: dict, inp: dict) -> tuple[dict, dict[str, str], list[dict]]:
        """The refs the job sends, each with its character card where one is ready (cards.py), each carded picture's
        kind, and the cards of pictures that are not refs: a region_edit's edited picture, as @current, so History's
        "What the director saw" describes it (features/claude-layer.clan). A shot list reads its refs' cards too. Never
        fails the job: without a card the director works from names, as before."""
        refs = list(inp.get("refs") or [])
        offered = list(inp.get("offered") or [])  # the candidates: Dex reads their cards (features/pt-claude-picks.clan)
        current = inp.get("image") if job["op"] == "region_edit" and isinstance(inp.get("image"), dict) else None
        if self.cards is None or not (refs or current or offered):
            return inp, {}, []
        if hasattr(self.cards, "use_config"):
            self.cards.use_config(self.config().get("director") or {})  # config director.cardModel
        extra = [{"id": "current", "role": "current", "asset": current}] if current else []
        try:
            got = self.cards.attach(refs + extra + offered, job["jobId"])
        except Exception:
            log.exception("job %s: cards failed; the director goes on without them", job["jobId"])
            return inp, {}, []
        kinds = {c["sha256"]: c["kind"] for c in got.cards}
        n, e = len(refs), len(extra)
        cards = [{"tag": "current", "sha256": r["asset"]["sha256"], "kind": kinds.get(r["asset"]["sha256"], "other"),
                  "card": r["card"]} for r in got.refs[n:n + e] if r.get("card")]
        out = dict(inp)
        if refs:
            out["refs"] = got.refs[:n]
        if offered:
            out["offered"] = got.refs[n + e:]
        return out, kinds, cards

    def _cards_and_pictures(self, job: dict, inp: dict, claude: bool, sees: bool) -> tuple:
        """The refs' cards and the pictures Dex looks at, fetched in parallel (features/claude-layer.clan): (input with
        cards, kinds, extra cards, (images, labels, why unseen)). Nothing at all when the agency keeps Claude off."""
        if not claude:
            return inp, {}, [], ([], [], None)
        from concurrent.futures import ThreadPoolExecutor
        pool = ThreadPoolExecutor(max_workers=2, thread_name_prefix="direct")
        try:
            cards = pool.submit(self._with_cards, job, inp)
            looked = pool.submit(self._pictures_for, job, inp) if sees else None
            got_inp, kinds, extra = cards.result()
            seen = looked.result() if looked else ([], [], None)
        finally:
            pool.shutdown(wait=False)
        return got_inp, kinds, extra, seen

    def _fetch_ours(self, url: str) -> bytes:
        """A picture or file from our own store only: never an outside fetch on a job's clock."""
        if not url or self.blobs.key_for_url(url) is None:
            raise ValueError("not one of ours")
        return self.blobs.fetch(url)

    def _room(self) -> float | None:
        """What is left of this request's room for Dex and the submit (the Lambda's own remaining time, REQUEST_ROOM, else
        director.ROOM_S), or None with no request clock."""
        t0 = REQUEST_T0.get()
        if t0 is None:
            return None
        room = REQUEST_ROOM.get()
        return (ROOM_S if room is None else room) - (self.clock() - t0)

    def _pictures_for(self, job: dict, inp: dict) -> tuple[list, list, str | None]:
        """The pictures a job is about, for Dex to look at (features/claude-layer.clan, items 8-10), from our own store
        within FRAME_FETCH_S for them all: (images, labels [{picture, is}], why none when it matters). A region_edit
        sends one picture: with a mask, the area tinted (image_ops.mask_overlay); a clip its first frame at 768 px and
        the frame it lands on at 512 (a take up to four of its frames at 384); a frame @anchor and @previous at 512, once
        when they are the same picture. Never raises."""
        from cards import downscale
        from region import image_ops
        op = job["op"]
        try:
            if op == "region_edit":
                image = inp.get("image") or {}
                mask = inp.get("mask") if inp.get("mask") and inp.get("region") else None
                if self.blobs.key_for_url(image.get("url") or "") is None:
                    return [], [], "the picture is not one of ours"
                got = pictures.fetch_many(self._fetch_ours, [image.get("url"), (mask or {}).get("url")], self.FRAME_FETCH_S)
                if got[0] is None:
                    return [], [], f"the picture did not load within {self.FRAME_FETCH_S:g} s"
                if mask and got[1] is not None:
                    data, said = image_ops.mask_overlay(got[0], got[1]), "the picture, with the area to change tinted blue"
                else:
                    data, said = got[0], "the picture to change"
                media_type, b64 = downscale(data, 768)
                return [{"media_type": media_type, "data": b64}], [{"picture": 1, "is": said}], None
            items: list[tuple[str, int, str]] = []
            if op == "clip":
                if (inp.get("image") or {}).get("url"):
                    items.append((inp["image"]["url"], 768, "the first frame"))
                last = inp.get("lastFrame")
                if connected.is_picture(last) and last.get("url"):
                    items.append((last["url"], 512, "the frame the clip lands on"))
                if connected.mode_of(inp) in connected.TAKE_MODES:
                    frames = [r for r in inp.get("refs") or [] if r.get("role") == "composition" and (r.get("asset") or {}).get("url")]
                    items += [(r["asset"]["url"], 384, r.get("label") or "a storyboard frame of the take") for r in frames[:4]]
            elif op == "frame":
                anchor, previous = inp.get("anchorFrame") or {}, inp.get("previousFrame") or {}
                if anchor.get("url"):
                    items.append((anchor["url"], 512, "@anchor, shot 1's frame"))
                if previous.get("url") and previous.get("sha256") != anchor.get("sha256"):
                    items.append((previous["url"], 512, "@previous, the frame before"))
                elif previous.get("url"):
                    items[-1] = (anchor["url"], 512, "@anchor and @previous, shot 1's frame and the frame before")
            got = pictures.fetch_many(self._fetch_ours, [u for u, _, _ in items], self.FRAME_FETCH_S)
            images, labels = [], []
            for (url, px, said), data in zip(items, got):
                if data is None:
                    continue
                media_type, b64 = downscale(data, px)
                images.append({"media_type": media_type, "data": b64})
                labels.append({"picture": len(images), "is": said})
            return images, labels, None
        except Exception as e:
            log.warning("job %s: the pictures for Dex could not be read (%s); the words go on", job["jobId"], e)
            return [], [], "the picture could not be read"

    def _run_shot_list(self, job: dict, cfg: dict) -> dict:
        saved = self._save(job, state="submitting", _queue="r")
        if saved is None:
            return self._reload(job)
        try:
            out, block = self._direct(saved, None, clip_model=self._plan_clip_model(cfg, self._policy(saved.get("_tenant"))["allow"]))
        except ApiError as e:
            return self._fail(saved, e.code, e.message, paid=False, refund=True)
        if out.get("question"):
            return self._ask(saved, out["question"], block)
        # Only the sound beats the script asks for (sound.py; UAT 2026-11-21, F22: each one turned sound on, at
        # Veo's doubled price, for shots that need no sound).
        shots, dropped = sound.keep_asked_sounds(out["shots"], ((saved.get("_req") or {}).get("input") or {}).get("script") or "")
        if dropped:
            log.info("job %s: left out sound beats the script does not ask for: %s", saved["jobId"], "; ".join(dropped)[:300])
        # A shot that speaks gets at least its line's spoken length (sound.py spoken_floor; UAT round 5, R5-F2).
        shots, timed = sound.spoken_floor(shots, ((saved.get("_req") or {}).get("input") or {}).get("targetS"))
        if timed:
            log.info("job %s: timed the spoken lines: %s", saved["jobId"], "; ".join(timed)[:300])
        # The continuity sheet from the same call (features/claude-layer.clan, item 12): the web keeps it on the storyboard.
        return self._finish(saved, "completed", shots=shots, director=block, outputs=[], continuity=out.get("continuity"),
                            kind="generated", paid=False)

    def _plan_clip_model(self, cfg: dict, allow: dict) -> dict | None:
        """The model a shot's clip runs on with no pick (features/claude-layer.clan, item 4): the first routed provider's,
        for this agency, as the shot list plans to it: {model, label, durationsS?, minS?, maxS?, maxShotS}. None when no
        clip can be made."""
        chain = self._chain(cfg, "clip", None, allow, {})
        if not chain:
            return None
        provider = chain[0]
        model = self._run_model(provider, "clip", None, {}, allow)
        spec = (effective_sheet(self.registry.sheet(provider) or {}, "clip", model).get("ops") or {}).get("clip") or {}
        if not spec:
            return None
        out = {"model": spec.get("model") or model, "label": self._label_of(provider, spec.get("model") or model)}
        for k in ("durationsS", "minS", "maxS"):
            if spec.get(k) is not None:
                out[k] = spec[k]
        longest = max(spec["durationsS"]) if spec.get("durationsS") else spec.get("maxS")
        if longest:
            out["maxShotS"] = longest
        return out

    def _effort(self, step: str) -> str:
        """How hard a Claude step thinks: config director.efforts, else medium (features/claude-layer.clan)."""
        got = ((self.config().get("director") or {}).get("efforts") or {}).get(step)
        return got if got in ("low", "medium", "high", "xhigh", "max") else "medium"

    def _agent_spend(self, job: dict, usage: dict | None, model: str | None) -> None:
        """An agent's Claude calls for this job, at the model's price (agent_cost.py): added to the job's
        cost.agentUsd (saved with the job's next save) and to the ledger at once (UAT 2026-11-21, F21)."""
        try:
            usd = agent_cost.usd(usage, model, (self.config().get("director") or {}).get("prices"))
        except Exception:
            log.exception("job %s: agent cost", job.get("jobId"))
            return
        if usd <= 0:
            return
        cost = dict(job.get("cost") or {"currency": "USD", "unknown": True})
        cost["agentUsd"] = round(float(cost.get("agentUsd") or 0) + usd, 6)
        job["cost"] = cost
        self.ledger.adjust(job.get("_tenant"), job.get("_month") or self.ledger.month(), usd)

    def _use_director_config(self, director) -> None:
        """config.json's director block (the model ids and prompt version) on the director, before it or
        Skye (who asks the director's per-click model, writer.make) calls the model."""
        use_config = getattr(director, "use_config", None)
        if use_config:
            use_config(self.config().get("director") or {})

    def _run_write(self, job: dict) -> dict:
        """Skye drafts: no provider, no spend; the text quota was counted at admission."""
        saved = self._save(job, state="submitting", _queue="r")
        if saved is None:
            return self._reload(job)
        req = saved["_req"]
        start = self.clock()
        try:
            self._use_director_config(self.director)
            claude = self._policy(saved.get("_tenant"))["allow"]["claude"]
            # Skye sees the cast: the named refs' cards and, on a draft, their pictures (features/claude-layer.clan, item 7).
            out = dict(self.writer.write({**req, "jobId": saved["jobId"]}, fetch=self._fetch_ours,
                                         cards=self.cards if claude else None, effort=self._effort("write")))
        except Exception as e:
            log.exception("writer failed")
            self._agent_spend(saved, getattr(e, "usage", None), getattr(self.writer, "model", None))  # what the call spent
            return self._fail(saved, "internal", f"Skye could not write this ({type(e).__name__}).", paid=False, refund=True)
        latency = out.pop("_latencyMs", int((self.clock() - start) * 1000))
        usage = out.pop("_usage", None)
        self._agent_spend(saved, usage, getattr(self.writer, "model", None))
        # The same director line every other agent call writes (UAT 2026-11-21: Skye's showed only as "model writer").
        jobtrace.trace("director", saved["jobId"], op="write", model=getattr(self.writer, "model", "unknown"),
                       promptVersion=getattr(self.writer, "prompt_version", None), latencyMs=latency, usage=usage)
        errors = writers.check(self.contracts, out)
        if errors:
            return self._fail(saved, "internal", f"Skye's draft did not match its schema: {errors[0]}", paid=False, refund=True)
        block = {"model": getattr(self.writer, "model", "unknown"), "promptVersion": getattr(self.writer, "prompt_version", "skye.v1"),
                 "output": {k: v for k, v in out.items() if k != "rationale"}, "rationale": out.get("rationale", ""), "latencyMs": latency}
        if out.get("question") and not out.get("writes"):
            return self._ask(saved, out["question"], block)
        if not out.get("writes"):
            return self._fail(saved, "internal", "Skye wrote nothing for this. Try again.", paid=False, refund=True)
        return self._finish(saved, "completed", writes=out["writes"], director=block, outputs=[], kind="generated", paid=False)

    def _run_resize_free(self, job: dict) -> dict:
        """A size made on our server (formats.py; features/campaign-formats.clan): crop, the master's clean
        plate cropped (subject-aware when the web sent no crop); layout, the crop in its panel on the brand
        colour field. Scaled to the preview, kept clean as the size's plate, type layers drawn on a copy.
        No provider, no spend, nothing counted."""
        import formats
        saved = self._save(job, state="submitting", _queue="r")
        if saved is None:
            return self._reload(job)
        inp = saved["_req"]["input"]
        rz = inp["resize"]
        start = self.clock()
        if rz["method"] == "relayout":
            return self._run_relayout(saved, start)
        try:
            data = self.blobs.fetch(inp["image"]["url"])
            ms = rz["masterSize"]
            out_w, out_h = formats.preview_size(inp["delivery"], rz.get("previewMaxPx"))
            crop = rz.get("crop")
            if rz["method"] == "layout":
                panel = rz.get("panel") or {"x": 0, "y": 0, "w": 1, "h": 1}
                if not crop:
                    pw, ph = max(1, round(panel["w"] * out_w)), max(1, round(panel["h"] * out_h))
                    crop, _ = formats.crop_box(ms["w"], ms["h"], pw, ph, rz.get("protect"))
                plate, png, drawn = formats.layout_render(data, ms, crop, (out_w, out_h), panel, rz.get("background"),
                                                          rz.get("layers"), self.blobs.fetch)
            else:
                if not crop:
                    fracs = formats.safe_fracs(inp.get("safeArea"), inp.get("delivery"))
                    crop, _ = formats.crop_box(ms["w"], ms["h"], inp["aspect"]["w"], inp["aspect"]["h"], rz.get("protect"), fracs)
                plate, png, drawn = formats.render(data, ms, crop, (out_w, out_h), rz.get("layers"), self.blobs.fetch)
        except Exception as e:
            log.exception("resize of %s failed", saved["jobId"])
            return self._fail(saved, "internal", f"Wren could not make this size ({type(e).__name__}).",
                              retryable=True, paid=False, refund=True)
        out = self._keep_png(saved, png, out_w, out_h)
        log.info("job %s: %s size %dx%d in %d ms", saved["jobId"], rz["method"], out_w, out_h, int((self.clock() - start) * 1000))
        result = {"method": rz["method"], "crop": crop, "previewPx": {"width": out_w, "height": out_h}, "layers": drawn,
                  "plate": self._keep_png(saved, plate, out_w, out_h)}
        return self._finish(saved, "completed", outputs=[out], kind="generated", paid=False, resize=result)

    def _run_relayout(self, saved: dict, start: float) -> dict:
        """A size re-laid from the master's layers (relayout.py; features/delayering.clan, phase 2c): the stack drawn as the
        size places it on its own background, the type layers over it. Every picture it reads is one the agency holds (the
        split's layers, the size's redrawn background). No provider, no spend, nothing counted."""
        import formats
        import relayout
        inp = saved["_req"]["input"]
        rz = inp["resize"]
        tenant = saved.get("_tenant")
        stack, placed = rz.get("stack") or {}, rz.get("placed")
        wanted = [((w.get("asset") or {}).get("sha256")) for w in stack.get("layers") or [] if w.get("visible", True) is not False]
        if (placed or {}).get("background"):
            wanted.append(placed["background"])
        if any(not sha or self._held_key(tenant, sha) is None for sha in wanted):
            return self._fail(saved, "invalid_input", RELAYOUT_NOT_OURS, paid=False, refund=True)

        def load(sha: str) -> bytes:
            data = self.blobs.get(self._held_key(tenant, sha) or "")
            if data is None:
                raise ValueError("a layer is gone")
            return data

        def open_asset(sha: str) -> bytes:  # every sha here is one the agency holds (checked above)
            return self.layer_bytes.get(sha, load)
        # The layers not yet in the cache are fetched together (a cold container read 6-8 PNGs one after another).
        cold = [sha for sha in dict.fromkeys(wanted) if not self.layer_bytes.has(sha)]
        if len(cold) > 1:
            import concurrent.futures as cf
            with cf.ThreadPoolExecutor(max_workers=min(8, len(cold)), thread_name_prefix="layer-fetch") as pool:
                list(pool.map(lambda sha: self._prefetch_layer(sha, load), cold))
        try:
            out_w, out_h = formats.preview_size(inp["delivery"], rz.get("previewMaxPx"))
            plate, png, drawn = relayout.render(stack, placed, inp["delivery"], (out_w, out_h), open_asset,
                                                rz.get("layers"), self.blobs.fetch)
        except Exception as e:
            log.exception("relayout of %s failed", saved["jobId"])
            return self._fail(saved, "internal", f"Wren could not lay this size out from the layers ({type(e).__name__}).",
                              retryable=True, paid=False, refund=True)
        out = self._keep_png(saved, png, out_w, out_h)
        log.info("job %s: relayout size %dx%d in %d ms", saved["jobId"], out_w, out_h, int((self.clock() - start) * 1000))
        ms = rz["masterSize"]
        result = {"method": "relayout", "crop": {"x": 0, "y": 0, "w": ms["w"], "h": ms["h"]},
                  "previewPx": {"width": out_w, "height": out_h}, "layers": drawn, "plate": self._keep_png(saved, plate, out_w, out_h)}
        return self._finish(saved, "completed", outputs=[out], kind="generated", paid=False, resize=result)

    def _prefetch_layer(self, sha: str, load) -> None:
        """One layer into the cache before the render; a failure is left for the render to meet and report."""
        try:
            self.layer_bytes.get(sha, load)
        except Exception:
            pass

    def _run_cutdown_plan(self, job: dict) -> dict:
        """Dex's plan of a film's cutdowns and shapes (cutdowns.py; features/campaign-formats.clan): the beats
        of each length and the crop of each shot at each shape, from Claude looking at stills of the shots
        (or the passthrough: no model, or an agency with Claude off). No provider, no spend, nothing counted."""
        saved = self._save(job, state="submitting", _queue="r")
        if saved is None:
            return self._reload(job)
        claude = self._policy(saved.get("_tenant"))["allow"]["claude"]
        cutter = self.cutter if claude else cutdowns.PassthroughCutter()
        start = self.clock()

        def fetch(url: str) -> bytes:
            if self.blobs.key_for_url(url) is None:
                raise ValueError("not one of ours")
            return self.blobs.fetch(url)
        try:
            out = dict(cutter.plan({**saved["_req"], "jobId": saved["jobId"]}, fetch, effort=self._effort("cutdown")))
        except Exception as e:
            log.exception("cutdown plan of %s failed", saved["jobId"])
            if cutter is self.cutter and not isinstance(cutter, cutdowns.PassthroughCutter):
                # What Dex spent before failing is still on the job (F21; UAT round 4, R4-F4 had no agentUsd).
                self._agent_spend(saved, getattr(e, "usage", None), getattr(cutter, "model", None))
                # Dex could not answer: the passthrough's plan, said so, rather than no plan at all.
                out = dict(cutdowns.PassthroughCutter().plan(saved["_req"]))
                out["rationale"] = (f"Dex could not plan this ({type(e).__name__}), so this is a simple cut: the opening "
                                    "and the payoff, fitted to each length.")
                cutter = cutdowns.PassthroughCutter()
            else:
                return self._fail(saved, "internal", f"Dex could not plan the cutdowns ({type(e).__name__}).",
                                  retryable=True, paid=False, refund=True)
        latency = out.pop("_latencyMs", int((self.clock() - start) * 1000))
        usage = out.pop("_usage", None)
        self._agent_spend(saved, usage, getattr(cutter, "model", None))
        jobtrace.trace("director", saved["jobId"], op="cutdown", step="plan", model=getattr(cutter, "model", "unknown"),
                       promptVersion=getattr(cutter, "prompt_version", None), latencyMs=latency, usage=usage)
        rationale = out.pop("rationale", "") or ""
        plan = {"lengths": out["lengths"], "crops": out["crops"]}
        errors = self.contracts.errors("relay-api.schema.json#/$defs/Job/properties/cutdownPlan", plan)
        if errors:
            return self._fail(saved, "internal", f"The plan did not match its schema: {errors[0]}", paid=False, refund=True)
        block = {"model": getattr(cutter, "model", "unknown"), "promptVersion": getattr(cutter, "prompt_version", cutdowns.PROMPT_VERSION),
                 "output": {"lengths": len(plan["lengths"]), "crops": len(plan["crops"]),
                            # the Review flags against a linked brief (features/brief-node.clan): never blocking
                            **({"briefFlags": out["briefFlags"]} if out.get("briefFlags") else {})},
                 "rationale": rationale[:2000], "latencyMs": latency}
        return self._finish(saved, "completed", cutdownPlan=plan, director=block, outputs=[], kind="generated", paid=False)

    # ── Nell reads a document (features/claude-layer.clan, item 5) ───────────
    @staticmethod
    def _excerpt_key(sha256: str) -> str:
        return f"excerpts/{sha256.removeprefix('sha256:')}.json"

    def _run_read(self, job: dict) -> dict:
        """op read: Nell reads a PDF or a text file once (docread.py) and keeps its excerpt; the excerpt of a file read
        before answers at once, for free. Our own store only, and only a file the agency holds. No provider, no spend
        on a maker; Claude's cost is booked on the job (agentUsd)."""
        if job["_req"]["input"].get("media"):
            return self._run_media_read(job)
        saved = self._save(job, state="submitting", _queue="r")
        if saved is None:
            return self._reload(job)
        req = saved["_req"]
        asset = (req["input"].get("document") or {}).get("asset") or {}
        sha = asset.get("sha256") or ""
        if self.blobs.key_for_url(asset.get("url") or "") is None or not self.store.holds(saved.get("_tenant"), sha):
            return self._fail(saved, "invalid_input", "Nell reads only files uploaded to this project. Upload it first.",
                              paid=False, refund=True)
        key = self._excerpt_key(sha)
        try:
            kept = self.blobs.get_json(key)
        except Exception:
            kept = None
        if kept and isinstance(kept.get("excerpt"), dict):
            block = {"model": kept.get("model") or "unknown", "promptVersion": kept.get("promptVersion") or docread.PROMPT_VERSION,
                     "output": {"pages": kept["excerpt"].get("pages", 0), "cached": True},
                     "rationale": "Read before: the excerpt kept then.", "latencyMs": 0}
            return self._finish(saved, "completed", excerpt=kept["excerpt"], director=block, outputs=[], kind="generated",
                                paid=False)
        reader = docread.make(self.director)
        self._use_director_config(self.director)
        start = self.clock()
        try:
            out = dict(reader.read({**req, "jobId": saved["jobId"]}, self._fetch_ours, effort=self._effort("read")))
        except docread.Unreadable as e:
            self._agent_spend(saved, getattr(e, "usage", None), getattr(reader, "model", None))
            return self._fail(saved, "invalid_input", str(e), paid=False, refund=True)
        except Exception as e:
            log.exception("read of %s failed", saved["jobId"])
            self._agent_spend(saved, getattr(e, "usage", None), getattr(reader, "model", None))
            return self._fail(saved, "internal", f"Nell could not read this file ({type(e).__name__}).", retryable=True,
                              paid=False, refund=True)
        latency = out.pop("_latencyMs", int((self.clock() - start) * 1000))
        usage = out.pop("_usage", None)
        model = out.pop("_model", None) or getattr(reader, "model", "unknown")
        self._agent_spend(saved, usage, model)
        jobtrace.trace("director", saved["jobId"], op="read", model=model,
                       promptVersion=getattr(reader, "prompt_version", None), latencyMs=latency, usage=usage)
        excerpt = out.get("excerpt") or {}
        errors = self.contracts.errors("relay-api.schema.json#/$defs/Job/properties/excerpt", excerpt)
        if errors:
            return self._fail(saved, "internal", f"Nell's excerpt did not match its schema: {errors[0]}", paid=False, refund=True)
        version = getattr(reader, "prompt_version", docread.PROMPT_VERSION)
        try:
            self.blobs.put(key, json.dumps({"excerpt": excerpt, "model": model, "promptVersion": version}).encode(),
                           "application/json")
        except Exception:
            log.exception("job %s: could not keep the excerpt", saved["jobId"])
        block = {"model": model, "promptVersion": version, "output": {"pages": excerpt.get("pages", 0)},
                 "rationale": (out.get("rationale") or "")[:2000], "latencyMs": latency}
        return self._finish(saved, "completed", excerpt=excerpt, director=block, outputs=[], kind="generated", paid=False)

    # ── Nell reads a video or audio file (features/pt-media-inputs.clan) ──────
    @staticmethod
    def _media_dir(sha256: str) -> str:
        """Where a media file's read lives: its stills (ads/: public and kept, like the ads), named by the file."""
        return f"ads/media/{sha256.removeprefix('sha256:')}"

    @staticmethod
    def _media_read_key(sha256: str) -> str:
        """What a media file's read kept, by the file (private, beside the picture cards)."""
        return f"cards/media-{sha256.removeprefix('sha256:')}.json"

    def _media_block(self, rationale: str, model: str, stills: int, latency: int = 0, cached: bool = False) -> dict:
        return {"model": model, "promptVersion": mediaread.PROMPT_VERSION,
                "output": {"stills": stills, **({"cached": True} if cached else {})},
                "rationale": rationale[:2000], "latencyMs": latency}

    def _run_media_read(self, job: dict) -> dict:
        """op read with input.media: an audio file lands its length at once (unless it is heard, which runs at the sound
        provider: _runs_as, _land_hearing; heard before, it lands here for free); a video is cut into stills by stitch (stage stills), then Claude looks at them once (stage look). A
        file read before answers from what was kept, for free. Our own store only, and only a file the agency holds; no
        provider, nothing counted; Claude's look is booked on the job (agentUsd)."""
        saved = self._save(job, state="submitting", _queue="r")
        if saved is None:
            return self._reload(job)
        item = saved["_req"]["input"]["media"][0]
        asset = item.get("asset") or {}
        sha = asset.get("sha256") or ""
        if self.blobs.key_for_url(asset.get("url") or "") is None or not self.store.holds(saved.get("_tenant"), sha):
            return self._fail(saved, "invalid_input", "Nell reads only files uploaded to this project. Upload it first.",
                              paid=False, refund=True)
        if saved.get("_heardKey"):
            return self._land_heard_before(saved)
        if item["kind"] == "audio":
            media = {"kind": "audio", "durationS": round(float(item.get("durationS") or 0), 3), "stills": []}
            block = self._media_block("No model hears audio in this read: it keeps the file's length. It is written down only "
                                      "when that is asked for.", "none", 0)
            return self._finish(saved, "completed", media=media, director=block, outputs=[], kind="generated", paid=False)
        try:
            kept = self.blobs.get_json(self._media_read_key(sha))
        except Exception:
            kept = None
        if kept and isinstance(kept.get("media"), dict):
            media = {**kept["media"], "cached": True}
            block = self._media_block("Read before: the stills and card kept then.", kept.get("model") or "unknown",
                                      len(media.get("stills") or []), cached=True)
            self._hold_stills(saved, media)
            return self._finish(saved, "completed", media=media, director=block, outputs=[], kind="generated", paid=False)
        if self.stitch is None:
            return self._fail(saved, "provider_unavailable", "Reading a video is not available here.", paid=False, refund=True)
        folder = self._media_dir(sha)
        event = {"jobId": saved["jobId"], "mode": "cut", "key": self.blobs.key_for_url(asset["url"]),
                 "stills": [{"atS": t, "key": f"{folder}/still-{i}.png"}
                            for i, t in enumerate(mediaread.still_times(item.get("durationS") or 0))],
                 "resultKey": f"{folder}/stills-{saved['jobId']}.json"}
        staged = self._save(saved, state="submitted", _stage="stills", _stageAt=self.clock(), _queue="r")
        if staged is None:
            return self._reload(saved)
        try:
            self.stitch(event)
        except Exception as e:
            log.exception("stitch media stills invoke failed")
            return self._fail(staged, "provider_unavailable", f"Taking the video's frames could not start ({type(e).__name__}).",
                              retryable=True, paid=False, refund=True)
        return self._with_poll(staged)

    def _hold_stills(self, job: dict, media: dict) -> None:
        """The agency may read the stills of a file it holds (GET /assets/{sha256})."""
        if job.get("_tenant"):
            for s in media.get("stills") or []:
                self.store.hold(job["_tenant"], s["asset"]["sha256"])

    def _advance_media_read(self, job: dict, now: float) -> dict:
        """A video read's stages: stills (stitch's result is in), then look (Claude's card, one call). A look whose
        process went away is taken again after LOOK_STALE_S."""
        item = job["_req"]["input"]["media"][0]
        sha = item["asset"]["sha256"]
        folder = self._media_dir(sha)
        if job["_stage"] == "stills":
            result = self.blobs.get_json(f"{folder}/stills-{job['jobId']}.json")
            if result is None:
                if now - job["_stageAt"] > CUT_TIMEOUT_S:
                    return self._fail(job, "timeout", "Taking the video's frames took too long. Try again.",
                                      retryable=True, paid=False, refund=True)
                return self._with_poll(job)
            if not result.get("ok"):
                return self._fail(job, "provider_failed",
                                  (result.get("error") or "This video could not be read. Export it as an H.264 MP4 and add it again.")[:300],
                                  retryable=True, paid=False, refund=True)
            times = mediaread.still_times(item.get("durationS") or 0)
            stills = []
            for i, (t, got) in enumerate(zip(times, result.get("stills") or [])):
                out = {"sha256": got["sha256"], "url": self.blobs.public_url(f"{folder}/still-{i}.png"), "mime": "image/png"}
                if got.get("bytes") is not None:
                    out["bytes"] = got["bytes"]
                if result.get("w") and result.get("h"):
                    out["w"], out["h"] = int(result["w"]), int(result["h"])
                stills.append({"asset": out, "atS": t})
            taken = float(result.get("takeS") or 0) or float(item.get("durationS") or 0)
            media = {"kind": "video", "durationS": round(taken, 3), "stills": stills}
            claimed = self._save(job, _stage="look", _stageAt=now, _media=media)
            return self._media_look(claimed, now) if claimed else self._reload(job)
        if now - job["_stageAt"] > LOOK_STALE_S:  # the look's process went away: take it again
            claimed = self._save(job, _stageAt=now)
            return self._media_look(claimed, now) if claimed else self._reload(job)
        return self._with_poll(job)

    def _media_look(self, job: dict, now: float) -> dict:
        """Claude looks at the stills once (mediaread.py) and the read lands, kept for the next read of the file. With
        Claude off for the agency, or no model here, the stills land with no card."""
        item, media = job["_req"]["input"]["media"][0], dict(job["_media"])
        claude = self._policy(job.get("_tenant"))["allow"]["claude"]
        cfg_model = lambda: (self.config().get("director") or {}).get("cardModel") or CARD_MODEL  # noqa: E731
        reader = mediaread.make(self.director, cfg_model) if claude else mediaread.PassthroughLook()
        start = self.clock()
        try:
            stills = [(s["atS"], self._fetch_ours(s["asset"]["url"])) for s in media["stills"]]
            out = dict(reader.look(item, stills, job_id=job["jobId"]))
        except mediaread.Unreadable as e:
            self._agent_spend(job, getattr(e, "usage", None), getattr(reader, "model", None))
            return self._fail(job, "invalid_input", str(e), paid=False, refund=True)
        except Exception as e:
            log.exception("media read of %s failed", job["jobId"])
            self._agent_spend(job, getattr(e, "usage", None), getattr(reader, "model", None))
            return self._fail(job, "internal", f"Nell could not read this video ({type(e).__name__}).", retryable=True,
                              paid=False, refund=True)
        latency = out.pop("_latencyMs", int((self.clock() - start) * 1000))
        usage = out.pop("_usage", None)
        model = out.pop("_model", None) or getattr(reader, "model", "unknown")
        self._agent_spend(job, usage, model)
        jobtrace.trace("director", job["jobId"], op="read", model=model, promptVersion=mediaread.PROMPT_VERSION,
                       latencyMs=latency, usage=usage)
        if out.get("card"):
            media["card"] = out["card"]
        errors = self.contracts.errors("relay-api.schema.json#/$defs/Job/properties/media", media)
        if errors:
            return self._fail(job, "internal", f"Nell's read did not match its schema: {errors[0]}", paid=False, refund=True)
        if media.get("card"):  # a read with no card (Claude off, no model) is not kept: the next read may write one
            try:
                self.blobs.put(self._media_read_key(item["asset"]["sha256"]),
                               json.dumps({"media": media, "model": model}).encode(), "application/json")
            except Exception:
                log.exception("job %s: could not keep the media read", job["jobId"])
        self._hold_stills(job, media)
        block = self._media_block(out.get("rationale") or "", model, len(media["stills"]), latency)
        return self._finish(job, "completed", media=media, director=block, outputs=[], kind="generated", paid=False,
                            _media=None)

    # ── one call plans a multi-mask edit (features/claude-layer.clan, item 11) ─
    def _edit_models(self, cfg: dict, allow: dict) -> dict[str, list[str]]:
        """The models an edit plan may use, for this agency, from the first routed provider's region_edit: those that
        change the whole picture from words (mask "none") and the mask models, each in the sheet's order."""
        chain = self._chain(cfg, "region_edit", None, allow, {})
        if not chain:
            return {"whole": [], "masked": []}
        provider = chain[0]
        sheet = self.registry.sheet(provider) or {}
        allowed = [m for m in op_models(sheet, "region_edit") if self._model_on(provider, m, allow)]
        whole = set(whole_picture_models(sheet, "region_edit"))
        return {"whole": [m for m in allowed if m in whole], "masked": [m for m in allowed if m not in whole]}

    def _run_edit_plan(self, job: dict, cfg: dict) -> dict:
        """A region_edit with input.editPlan: two or more masks planned in one call (editplan.py) as one pass on a
        whole-picture model or ordered masked steps. Claude, or the rules (one step per mask, the person's words) when
        the agency has Claude off or the call fails, said so. No provider, nothing counted; Claude's cost is the job's."""
        saved = self._save(job, state="submitting", _queue="r")
        if saved is None:
            return self._reload(job)
        allow = self._policy(saved.get("_tenant"))["allow"]
        planner = editplan.make(self.director) if allow["claude"] else editplan.PassthroughEditPlanner()
        self._use_director_config(self.director)
        models = self._edit_models(cfg, allow)
        req = {**saved["_req"], "jobId": saved["jobId"]}
        start = self.clock()
        try:
            out = dict(planner.plan(req, self._fetch_ours, models=models, effort=self._effort("edit_plan")))
        except Exception as e:
            log.exception("edit plan of %s failed", saved["jobId"])
            if isinstance(planner, editplan.PassthroughEditPlanner):
                return self._fail(saved, "internal", f"The changes could not be planned ({type(e).__name__}).",
                                  retryable=True, paid=False, refund=True)
            self._agent_spend(saved, getattr(e, "usage", None), getattr(planner, "model", None))
            planner = editplan.PassthroughEditPlanner()
            out = dict(planner.plan(req, None, models=models))
            out["rationale"] = (f"Dex could not plan these changes ({type(e).__name__}), so each mask runs as its own step, "
                                "with your words.")
        latency = out.pop("_latencyMs", None) or int((self.clock() - start) * 1000)
        usage = out.pop("_usage", None)
        model = out.pop("_model", None) or getattr(planner, "model", "unknown")
        self._agent_spend(saved, usage, model)
        jobtrace.trace("director", saved["jobId"], op="region_edit", step="plan", model=model,
                       promptVersion=getattr(planner, "prompt_version", None), latencyMs=latency, usage=usage)
        plan = out.get("editPlan") or {}
        errors = self.contracts.errors("relay-api.schema.json#/$defs/Job/properties/editPlan", plan)
        if errors:
            return self._fail(saved, "internal", f"The edit plan did not match its schema: {errors[0]}", paid=False, refund=True)
        block = {"model": model, "promptVersion": getattr(planner, "prompt_version", editplan.PROMPT_VERSION),
                 "output": {"mode": plan.get("mode"), "by": plan.get("by"), "steps": len(plan.get("steps") or [])},
                 "rationale": (out.get("rationale") or plan.get("words") or "")[:2000], "latencyMs": latency}
        return self._finish(saved, "completed", editPlan=plan, director=block, outputs=[], kind="generated", paid=False)

    # ── one call checks one picture (features/pt-producer.clan) ─────────────
    def _run_picture_check(self, job: dict) -> dict:
        """A frame with input.check: Dex looks at one picture against what it should show and its references
        (picturecheck.py) and answers Job.check. No provider, nothing counted, no picture made; Claude's cost is the
        job's. Claude off, no model, a failed or timed-out call, or an answer off the contract: unverifiable by none, and
        the job completes all the same. Never redone here: the web decides the one redo."""
        saved = self._save(job, state="submitting", _queue="r")
        if saved is None:
            return self._reload(job)
        start = self.clock()
        allow = self._policy(saved.get("_tenant"))["allow"]
        checker = picturecheck.make(self.director) if allow["claude"] else picturecheck.NoChecker("Claude is off for this agency")
        self._use_director_config(self.director)
        req = {**saved["_req"], "jobId": saved["jobId"]}
        chk = dict(req["input"]["check"])
        if isinstance(checker, picturecheck.PictureChecker) and chk.get("refs"):
            # Each ref's character card (cards.py, cached by hash), within the cards' own budget.
            carded, _, _ = self._with_cards(saved, {"refs": chk["refs"]})
            chk["refs"] = carded.get("refs") or chk["refs"]
            req = {**req, "input": {**req["input"], "check": chk}}
        room = self._room()   # what is left of this request's room (the Lambda's own), after the cards
        try:
            out = dict(checker.check(req, self._fetch_ours, effort=self._effort("picture_check"),
                                     room_s=picturecheck.ROOM_S - (self.clock() - start) if room is None else room))
        except Exception as e:  # the checker's own failures are unverifiable already; this is a bug, and still no fail
            log.exception("picture check of %s failed", saved["jobId"])
            out = {"check": picturecheck.unverifiable(), "rationale": f"No check ran ({type(e).__name__}).",
                   "_usage": getattr(e, "usage", None), "_model": getattr(checker, "model", None)}
        latency = out.pop("_latencyMs", None) or int((self.clock() - start) * 1000)
        usage = out.pop("_usage", None)
        model = out.pop("_model", None) or getattr(checker, "model", "unknown")
        self._agent_spend(saved, usage, model)
        jobtrace.trace("director", saved["jobId"], op="frame", step="check", model=model,
                       promptVersion=getattr(checker, "prompt_version", None), latencyMs=latency, usage=usage)
        check = out.get("check") or {}
        errors = self.contracts.errors("relay-api.schema.json#/$defs/Job/properties/check", check)
        rationale = out.get("rationale") or ""
        if errors:
            log.warning("picture check %s: off the contract (%s); unverifiable", saved["jobId"], errors[0])
            check, rationale = picturecheck.unverifiable(), f"No check ran: the answer did not match its schema ({errors[0]})."
        block = {"model": model, "promptVersion": getattr(checker, "prompt_version", picturecheck.PROMPT_VERSION),
                 "output": {"verdict": check["verdict"], "by": check["by"], "problems": len(check["problems"])},
                 "rationale": rationale[:2000], "latencyMs": latency}
        return self._finish(saved, "completed", check=check, director=block, outputs=[], kind="generated", paid=False)

    def _resize_models(self, cfg: dict, allow: dict) -> tuple[dict[str, list[str]], dict[str, list[str]]]:
        """The models a paid size may run on for this agency, by method, from the routed providers' sheets (the op's own
        and its alternates, each with its method), in the sheet's order; and the ratios each draws (1K and 2K tiers)."""
        models: dict[str, list[str]] = {}
        ratios: dict[str, list[str]] = {}
        for provider in self._candidates(cfg, "resize"):
            sheet = self.registry.sheet(provider) or {}
            spec = (sheet.get("ops") or {}).get("resize") or {}
            for s in [spec, *spec.get("alternates", [])]:
                m, model = s.get("method"), s.get("model")
                if not m or not model or not self._model_on(provider, model, allow) or model in models.get(m, []):
                    continue
                models.setdefault(m, []).append(model)
                ratios[model] = sizeplan.sheet_ratios(sheet, model)
        return models, ratios

    def _run_size_plan(self, job: dict, cfg: dict) -> dict:
        """The size planner (sizeplan.py; features/art-director.clan, slice C): up to 6 sizes of a set planned from the
        master, the formats, the brief and the brand. Claude, or the rules when the agency has Claude off, the kill switch
        flags.artDirectorPlan is false, the relay has no model, or the call fails (said so, with what Claude spent kept).
        No provider, no spend on a maker, nothing counted: Claude's cost is booked on the job.
        The planner is the one the set asked for (input.resize.planner, else config director.sizePlanner, else Opus;
        decision A, 2026-12-06): an allow-list, refused before any call; a Fable call that fails is made again on Opus,
        else the rules, and the plan says so."""
        saved = self._save(job, state="submitting", _queue="r")
        if saved is None:
            return self._reload(job)
        claude = self._policy(saved.get("_tenant"))["allow"]["claude"]
        on = cfg.get("flags", {}).get("artDirectorPlan", True)
        director_cfg = cfg.get("director") or {}
        try:
            route = sizeplan.planner_route((saved["_req"]["input"].get("resize") or {}).get("planner"), director_cfg)
        except sizeplan.UnknownPlanner as e:
            return self._fail(saved, "invalid_input", f"The sizes could not be planned: {e}.", paid=False, refund=True)
        planner = self.planner if claude and on else sizeplan.PassthroughPlanner()
        if hasattr(planner, "use_config"):  # director.sizePlanModel / sizePlanEffort, else Opus 5.5 at medium
            planner.use_config(director_cfg)
        allow = self._policy(saved.get("_tenant"))["allow"]
        models, ratios = self._resize_models(cfg, allow)
        req = {**saved["_req"], "jobId": saved["jobId"]}
        notes = (req["input"].get("resize") or {}).get("notes")
        start = self.clock()

        def fetch(url: str) -> bytes:
            if self.blobs.key_for_url(url) is None:
                raise ValueError("not one of ours")
            return self.blobs.fetch(url)
        note = None
        if notes and isinstance(planner, sizeplan.PassthroughPlanner):
            note = ("Your words were not used: planning with Claude is off for your agency." if not claude
                    else "Your words were not used: the size planner is switched off.")
        said = {"asked": route["planner"]}
        try:
            if isinstance(planner, sizeplan.PassthroughPlanner):
                out = dict(planner.plan(req, fetch, models, note, ratios))
            else:
                # Each size its own call, together, inside what is left of this request's room (UAT 2026-12-07).
                out = dict(call_with(planner.plan, req, fetch, models, ratios, route=route, director=director_cfg,
                                     room_s=self._room()))
        except Exception as e:
            log.exception("size plan of %s failed", saved["jobId"])
            if planner is self.planner and not isinstance(planner, sizeplan.PassthroughPlanner):
                # What Claude spent before failing is still on the job (as the cut plan's, F21): each call at its model.
                for usage, model in getattr(e, "spend", None) or [(getattr(e, "usage", None), getattr(e, "model", None) or route["model"])]:
                    self._agent_spend(saved, usage, model)
                fell = getattr(e, "planner_note", None) or f"The planner could not answer ({type(e).__name__}), so this size is made by the house rules."
                # Never to the rules silently (decision A; UAT 2026-12-07): each size's words say why.
                out = dict(sizeplan.PassthroughPlanner().plan(req, None, models, fell, ratios))
                out["rationale"] = fell
                said["note"] = fell[:300]
                planner = sizeplan.PassthroughPlanner()
            else:
                return self._fail(saved, "internal", f"The sizes could not be planned ({type(e).__name__}).",
                                  retryable=True, paid=False, refund=True)
        latency = out.pop("_latencyMs", int((self.clock() - start) * 1000))
        usage = out.pop("_usage", None)
        spend = out.pop("_spend", None)
        model = out.pop("_model", None) or getattr(planner, "model", "unknown")
        said.update(out.pop("_planner", None) or {})
        if spend is not None:
            for u, m in spend:
                self._agent_spend(saved, u, m)
        else:
            self._agent_spend(saved, usage, model)
        jobtrace.trace("director", saved["jobId"], op="resize", step="plan", model=model,
                       promptVersion=getattr(planner, "prompt_version", None), latencyMs=latency, usage=usage)
        rationale = out.pop("rationale", "") or ""
        plan = {"by": getattr(planner, "by", "rules"), "sizes": out["sizes"], "planner": said,
                # the master's own words, read off the picture (a finished poster): the web lays them when the set has none
                **({"masterCopy": out["masterCopy"]} if out.get("masterCopy") else {})}
        errors = self.contracts.errors("relay-api.schema.json#/$defs/Job/properties/sizePlan", plan)
        if errors:
            return self._fail(saved, "internal", f"The size plan did not match its schema: {errors[0]}", paid=False, refund=True)
        block = {"model": model, "promptVersion": getattr(planner, "prompt_version", sizeplan.PROMPT_VERSION),
                 "output": {"sizes": len(plan["sizes"]), "by": plan["by"], **({"masterCopy": True} if plan.get("masterCopy") else {})},
                 "rationale": rationale[:2000], "latencyMs": latency}
        return self._finish(saved, "completed", sizePlan=plan, director=block, outputs=[], kind="generated", paid=False)

    def _run_cutdown_render(self, job: dict, cfg: dict) -> dict:
        """One length of the film at one shape (cutdowns.py, stitch cutdown.py): the windows of the same takes,
        cropped per clip, the type layers drawn here into PNGs at the film's size, the end card and the mix
        trimmed with a fade, rendered by stitch. Free, like the ad's render."""
        if self.stitch is None:
            return self._fail(job, "provider_unavailable", "Stitching is not available here.", paid=False, refund=True)
        inp = job["_req"]["input"]
        cut = inp["cutdown"]
        size = cutdowns.cut_size(inp["delivery"])
        clips = []
        for c in cut["clips"]:
            key = self.blobs.key_for_url(c["asset"]["url"])
            if not key:
                return self._fail(job, "invalid_input", "A clip is not one of ours; upload it first.", paid=False, refund=True)
            clip = {"key": key, "inS": c.get("inS") or 0, "outS": c["outS"]}
            if c.get("takeSize"):
                clip["takeSize"] = [c["takeSize"]["w"], c["takeSize"]["h"]]
            for k in ("crop", "cropKeys"):
                if c.get(k):
                    clip[k] = c[k]
            clips.append(clip)
        layers = []
        try:
            for i, (png, a, b) in enumerate(cutdowns.layer_pngs(cut.get("layers") or [], size, self.blobs.fetch)):
                key = f"ads/cuts/{job['jobId']}/layer{i}.png"
                self.blobs.put(key, png, "image/png")
                layers.append({"key": key, **({"fromS": a} if a is not None else {}), **({"toS": b} if b is not None else {})})
            # The film's own end card (the client's), drawn at the size and held as the last picture
            # (features/pt-film-r1.clan, B4; a client ad carries no studio card, owner 2026-11-23).
            if cut.get("clientCard"):
                key = f"ads/cuts/{job['jobId']}/client-card.png"
                self.blobs.put(key, timeline_layers.end_card_png(cut["clientCard"], size, self.blobs.fetch), "image/png")
                clips.append({"key": key, "inS": 0, "outS": float(cut["clientCard"]["s"])})
        except Exception as e:
            log.exception("cutdown layers of %s failed", job["jobId"])
            return self._fail(job, "internal", f"Edie could not draw this film's words ({type(e).__name__}).",
                              retryable=True, paid=False, refund=True)
        now = self.clock()
        saved = self._save(job, state="submitted", model="ffmpeg", requestId=job["jobId"], _queue="r",
                           _submittedAt=now, _nextCheckAt=now + 3)
        if saved is None:
            return self._reload(job)
        event = {"jobId": job["jobId"], "mode": "cutdown", "size": list(size), "clips": clips, "layers": layers,
                 "endCard": cut.get("endCard", True), "fadeOutS": cut.get("fadeOutS", 0.5),
                 "outKey": f"ads/cuts/{job['jobId']}.mp4", "resultKey": f"ads/cuts/{job['jobId']}.json"}
        try:
            self.stitch(event)
        except Exception as e:
            log.exception("cutdown invoke failed")
            return self._fail(saved, "provider_unavailable", f"Stitching could not start ({type(e).__name__}).",
                              retryable=True, paid=False, refund=True)
        return self._with_poll(saved)

    def _keep_png(self, job: dict, png: bytes, w: int, h: int) -> dict:
        """A PNG the relay made, kept under out/<sha> for the job's agency; its assetRef."""
        return {**self._keep_file(job, png, "image/png"), "w": w, "h": h}

    def _keep_file(self, job: dict, data: bytes, mime: str) -> dict:
        """A file the relay made (a PNG, a print PDF), kept under out/<sha> for the job's agency; its output."""
        sha = "sha256:" + hashlib.sha256(data).hexdigest()
        key = f"out/{sha}"
        if not self.blobs.exists(key):
            self.blobs.put(key, data, mime)
        if job.get("_tenant"):
            self.store.hold(job["_tenant"], sha)
        return {"sha256": sha, "url": self.blobs.public_url(key), "mime": mime, "bytes": len(data)}

    # ── Make all sizes' paid methods (features/campaign-formats.clan, phase 4) ──
    @staticmethod
    def _resize_ratio(sheet: dict, model: str | None, inp: dict) -> str | None:
        """regenerate: the ratio of the model's that is nearest the size's shape, at 1K or 2K (the preview
        is at most 2048 px; Export at full size upscales). A model with no ratio list gets the shape."""
        rz = inp.get("resize") or {}
        a = inp.get("aspect") or {}
        if rz.get("method") != "regenerate" or not a.get("w") or not a.get("h"):
            return None
        ratios = [r for r in (((sheet.get("models") or {}).get(model) or {}).get("ratios") or [])
                  if re.fullmatch(r"[0-9]+:[0-9]+", r.get("ratio") or "") and r.get("tier") in sizeplan.PREVIEW_TIERS]
        if not ratios:
            g = math.gcd(int(a["w"]), int(a["h"])) or 1
            return f"{int(a['w']) // g}:{int(a['h']) // g}"
        want = math.log(a["w"] / a["h"])

        def rank(r: dict) -> tuple[float, int]:
            w, h = (int(x) for x in r["ratio"].split(":"))
            return round(abs(math.log(w / h) - want), 6), -(w * h)
        return min(ratios, key=rank)["ratio"]

    def _resize_provider_job(self, job: dict, directed: dict, provider: str, sheet: dict) -> tuple[dict, list]:
        """The provider job for a paid size, built here from the master's clean plate (input.image), never
        with a word of the size's type. extend: the padded canvas as the picture to edit and our mask
        (white = fill); regenerate: the master as @master at the nearest ratio. (providerJob, the
        relay's own assets it names). A regenerate sends the master and nothing else (owner, UAT 2026-12-06: a size
        already made, a product crop or a character's views came back pasted into the scene); the protected product is
        named in words and checked once when the picture lands (formats.keep_product)."""
        import formats
        from providers import ProviderJob, check_capabilities
        from providers.types import CapabilityMissing

        inp = job["_req"]["input"]
        rz = inp["resize"]
        aw, ah = inp["aspect"]["w"], inp["aspect"]["h"]
        model = sheet["ops"]["resize"]["model"]
        pjob = {"provider": provider, "model": model, "outputs": 1}
        made: list = []
        if rz["method"] == "extend":
            # Stepped outpainting (round 3, IMG-9): this job's step, grown from the step before (the master first).
            try:
                master = self.blobs.fetch(inp["image"]["url"])
                step = job.get("_extendStep", 0)
                plan = self._extend_steps(inp, master)[step]
                base = self.blobs.fetch(job["_extendFrom"]) if step and job.get("_extendFrom") else master
                canvas, mask = formats.padded_step(base, plan)
            except Exception as e:
                log.exception("job %s: could not pad the master", job["jobId"])
                raise ApiError("invalid_input", f"Wren could not read the master to extend it ({type(e).__name__}).") from e
            scratch = self._scratch(job)
            plate = self._put_made(f"{scratch}/canvas-{step + 1}.jpg", canvas, "image/jpeg")
            ours = self._put_made(f"{scratch}/mask-{step + 1}.png", mask, "image/png")
            # The size planner's scene words, wrapped in the fixed rules (features/art-director.clan, slice C).
            pjob.update(prompt=formats.extend_prompt(model) + formats.scene_words(rz, model), refs=[{"sha256": plate["sha256"], "name": "current", "role": "current"}],
                        mask=ours["sha256"])
            made = [plate, ours]
        else:  # regenerate
            ratio = self._resize_ratio(sheet, model, inp)
            # The model's own wrapping when its card has one (image-model-guide.json; decision C), else the house's.
            prompt = formats.regenerate_prompt(model, formats.shape_words(aw, ah), sketch=rz.get("source") == "sketch",
                                               background=rz.get("source") == "background")
            prompt += formats.keep_words(rz.get("protect"), rz.get("masterSize") or {})
            refs = [{"sha256": inp["image"]["sha256"], "name": "master", "role": "object"}]
            prompt += formats.scene_words(rz, model)  # the planner's scene and product place, the no-type rule again last
            pjob.update(prompt=prompt, refs=refs, ratio=ratio)
        try:
            check_capabilities(sheet, ProviderJob.from_director("resize", pjob))
        except CapabilityMissing as e:
            raise ApiError("capability_missing", sheet_refusal("resize", f"{provider}: {e}")) from e
        return pjob, made

    def _put_made(self, key: str, data: bytes, mime: str) -> dict:
        """A picture the relay made for a provider to read (an extend's canvas and mask): its assetRef."""
        self.blobs.put(key, data, mime)
        return {"sha256": "sha256:" + hashlib.sha256(data).hexdigest(), "url": self.blobs.public_url(key), "mime": mime}

    # ── Delayering: split a picture into layers, then name them (features/delayering.clan, phase 2b) ──
    def _held_key(self, tenant: str | None, sha: str | None) -> str | None:
        """Where a picture the agency holds lives in our store (in/ or out/), or None: as GET /assets/{sha} decides."""
        if not tenant or not isinstance(sha, str) or not ASSET_HASH.fullmatch(sha) or not self.store.holds(tenant, sha):
            return None
        return next((k for k in (f"in/{sha}", f"out/{sha}") if self.blobs.exists(k)), None)

    def _split_of(self, tenant: str | None, job_id: str | None) -> dict | None:
        """The finished split job a read names, of the same agency only, or None."""
        j = self.store.get_job(job_id) if isinstance(job_id, str) else None
        if not j or not tenant or j.get("_tenant") != tenant or j.get("op") != "delayer" or j.get("state") != "completed":
            return None
        return j if isinstance(j.get("layers"), dict) and j["layers"].get("layers") else None

    def _check_delayer(self, cfg: dict, who: dict, req: dict) -> None:
        """A split names a picture the agency holds and a model the routing offers for it; a read names a finished split
        of the agency's. Refused here, before quota or spend, as the person's request."""
        dl = req["input"].get("delayer")
        if not isinstance(dl, dict):
            raise ApiError("invalid_input", "A split says what to split (input.delayer).")
        tenant = who["tenant"]["id"]
        if dl.get("step") == "read":
            if self._split_of(tenant, dl.get("split_job")) is None:
                raise ApiError("invalid_input", READ_NO_SPLIT)
            return
        if self._held_key(tenant, dl.get("image")) is None:
            raise ApiError("invalid_input", SPLIT_NOT_OURS)
        named = dl.get("model")
        if named:
            offered = [m for p in cfg["routing"].get("delayer", []) for m in op_models(self.registry.sheet(p) or {"ops": {}}, "delayer")]
            if named not in offered:
                labels = ", ".join(self._label_of(p, m) for p in cfg["routing"].get("delayer", [])
                                   for m in op_models(self.registry.sheet(p) or {"ops": {}}, "delayer")) or "no model here"
                raise ApiError("invalid_input", f"{named} cannot split a picture into layers here. Pick one of: {labels}.")

    def _delayer_provider_job(self, job: dict, provider: str, sheet: dict) -> tuple[dict, list]:
        """The provider job for a split, built here: the picture as Runway's layer models take it (delayer.prepare_source:
        PNG or JPEG, flattened, within the size and shape limits; a refusal is the person's, before any spend), sent by our
        own URL (a converted copy is kept under the job's scratch); the person's words as they are, else the house words;
        maxImages (outputs) and the resolution the hold was priced at. (providerJob, the relay's own assets it names)"""
        from providers import ProviderJob, check_capabilities
        from providers.types import CapabilityMissing, ProviderError as SplitRefused

        dl = job["_req"]["input"]["delayer"]
        sha = dl["image"]
        key = self._held_key(job.get("_tenant"), sha)
        data = self.blobs.get(key) if key else None
        if data is None:
            raise ApiError("invalid_input", SPLIT_NOT_OURS)
        try:
            src = delayer.prepare_source(data)
        except SplitRefused as e:
            raise ApiError("invalid_input", e.message) from e
        if src.converted:  # WebP, a transparent picture or one too big for a URL: a PNG or JPEG copy goes instead
            ref = self._put_made(f"{self._scratch(job)}/source.{'png' if src.mime == 'image/png' else 'jpg'}", src.data, src.mime)
        else:
            ref = {"sha256": sha, "url": self.blobs.public_url(key), "mime": src.mime}
        spec = sheet["ops"]["delayer"]
        model = spec["model"]
        split = ((sheet.get("models") or {}).get(model) or {}).get("layerSplit")
        pjob = {"provider": provider, "model": model, "prompt": (dl.get("words") or "").strip() or delayer.HOUSE_WORDS,
                "refs": [{"sha256": ref["sha256"], "name": "source", "role": "current"}],
                "outputs": delayer.images_for(split, int(dl.get("max_layers") or delayer.DEFAULT_MAX_LAYERS)),
                "resolution": dl.get("resolution") or (spec.get("defaults") or {}).get("resolution") or delayer.DEFAULT_RESOLUTION}
        try:
            check_capabilities(sheet, ProviderJob.from_director("delayer", pjob))
        except CapabilityMissing as e:
            raise ApiError("capability_missing", sheet_refusal("delayer", f"{provider}: {e}")) from e
        # What the land maps the layers into: the person's picture, its own pixels (a converted copy keeps them).
        job["_delayer"] = {"source": sha, "w": src.w, "h": src.h, "model": model}
        self._stage(job, "delayer_source", w=src.w, h=src.h, converted=True if src.converted else None,
                    outputs=pjob["outputs"], resolution=pjob["resolution"])
        return pjob, [ref]

    def _room_left(self) -> float:
        room = self._room()
        if room is not None:
            return room
        whole = REQUEST_ROOM.get()
        return ROOM_S if whole is None else whole

    def _land_later(self, job: dict, stage: str, **changes) -> dict:
        """A split's land paused before the request's room ran out: what is done is kept on the job, and the next poll
        (a fresh status, so fresh URLs) carries on from there."""
        saved = self._save(job, state="submitted", _leaseUntil=None, _nextCheckAt=self.clock(), **changes)
        self._stage(job, "land_paused", step=stage, copied=len((changes.get("_layerCopies") or job.get("_layerCopies") or {})),
                    made=len(changes.get("_layerMade") or job.get("_layerMade") or {}))
        return self._with_poll(saved or self._reload(job))

    @staticmethod
    def _raw_layer(o: dict) -> "delayer.RawLayer":
        d = o.get("layer") or {}
        return delayer.RawLayer(url=o["url"], name=d.get("name"), z=d.get("z"), box=d.get("box"), box_norm=d.get("boxNorm"))

    def _layer_keeper(self, job: dict):
        tenant = job.get("_tenant")
        return delayer.blob_keeper(self.blobs, (lambda sha: self.store.hold(tenant, sha)) if tenant else None)

    def _fetch_layers(self, job: dict, st, now: float) -> dict:
        """A finished split: every returned picture copied to out/<sha> (in parallel, delayer.land) before its URL
        expires, each marked on the job as it lands, so a poll that runs short of room stops and the next carries on.
        Then _land_layers. The provider's bill stands whatever happens here."""
        claimed = self._save(job, state="fetching", _leaseUntil=now + FETCH_LEASE_S)
        if claimed is None:
            return self._reload(job)
        outputs = list(st.outputs or [])
        copies = dict(claimed.get("_layerCopies") or {})
        if not copies:
            self._stage(job, "provider_done", since=job.get("_submittedAt"), taskId=job.get("requestId"),
                        attempt=(job.get("_fetchErrors") or 0) + 1, costUsd=st.cost_usd, outputs=len(outputs))
        done = {int(k): delayer.Landed(v["sha256"], v["bytes"]) for k, v in copies.items()}
        try:
            if not outputs:
                raise ValueError("the provider reported success with no pictures")
            whole = delayer.land([self._raw_layer(o) for o in outputs], self.blobs.fetch, self._layer_keeper(claimed), done,
                                 room_s=max(0.0, self._room_left() - LAND_RESERVE_S), clock=self.clock)
        except Exception as e:
            copies = {str(k): {"sha256": v.sha256, "bytes": v.bytes} for k, v in done.items()}
            log.exception("copying the layers of %s failed", job["jobId"])
            self._stage(job, "fetch_failed", since=now, taskId=job.get("requestId"), error=type(e).__name__,
                        message=jobtrace.clip(str(e), 500))
            attempts = claimed.get("_fetchErrors", 0) + 1
            if attempts >= MAX_FETCH_ATTEMPTS:
                return self._fail(claimed, "provider_failed", f"Could not copy the layers ({type(e).__name__}).",
                                  retryable=True, confirmed=st.cost_usd)
            back = self._save(claimed, state="submitted", _fetchErrors=attempts, _nextCheckAt=now + 2, _leaseUntil=None,
                              _layerCopies=copies)
            return self._with_poll(back or claimed)
        copies = {str(k): {"sha256": v.sha256, "bytes": v.bytes} for k, v in done.items()}
        if not whole:
            return self._land_later(claimed, "copy", _layerCopies=copies)
        claimed["_fetchedAt"] = self.clock()
        claimed["_layerCopies"] = copies
        self._stage(claimed, "fetched", since=now, taskId=job.get("requestId"), outputs=len(outputs),
                    bytes=sum(v["bytes"] for v in copies.values()))
        return self._land_layers(claimed, outputs, st.cost_usd)

    @staticmethod
    def _made_entry(layer: "delayer.NormalLayer", sha: str) -> dict:
        out = {"sha256": sha, "px": {"w": layer.px[0], "h": layer.px[1]}, "box": layer.box, "name": layer.name,
               "kind": layer.kind, "bytes": len(layer.png)}
        for k in ("guessed", "words", "model_name", "model_box"):
            if getattr(layer, k):
                out[k] = getattr(layer, k)
        return out

    def _out_bytes(self, sha: str) -> bytes:
        data = self.blobs.get(f"out/{sha}")
        if data is None:
            raise ValueError(f"the landed picture {sha} is gone")
        return data

    def _split_source(self, job: dict, info: dict) -> bytes | None:
        """The picture a split was made from, as the agency holds it (where a button's pill the split left behind is
        found), or None (the base stands in)."""
        key = self._held_key(job.get("_tenant"), info.get("source"))
        try:
            return self.blobs.get(key) if key else None
        except Exception:
            log.warning("the source of split %s could not be read; the base stands in", job.get("jobId"))
            return None

    def _land_layers(self, job: dict, outputs: list[dict], cost_usd: float | None) -> dict:
        """The copied pictures as the stack's layers (delayer.normalise, one layer at a time and marked on the job, so a
        poll short of room stops and the next carries on): the base as the guessed Background, each other layer cropped to
        its visible pixels and kept (out/<sha>, held for the agency) with its box in the source picture's pixels. Job.layers
        is the split (contracts layer-stack delayerResult); outputs the layers' assetRefs, bottom first."""
        info = job.get("_delayer") or {}
        copies = job["_layerCopies"]
        made = dict(job.get("_layerMade") or {})
        raw = [self._raw_layer(o) for o in outputs]
        keep = self._layer_keeper(job)
        try:
            sw, sh = int(info["w"]), int(info["h"])
            base_i, others = delayer.layer_order(raw)
            if "base" not in made:
                made["base"] = self._made_entry(delayer.normalise_base(raw[base_i], self._out_bytes(copies[str(base_i)]["sha256"]),
                                                                       sw, sh), copies[str(base_i)]["sha256"])
            base_px = (made["base"]["px"]["w"], made["base"]["px"]["h"])
            for i in others:
                if str(i) in made:
                    continue
                if self._room_left() < LAND_RESERVE_S:
                    return self._land_later(job, "layers", _layerMade=made)
                layer = delayer.normalise_layer(raw[i], self._out_bytes(copies[str(i)]["sha256"]), base_px, sw, sh)
                made[str(i)] = None if layer is None else self._made_entry(layer, keep(layer.png, "image/png"))
            if self._room_left() < LAND_RESERVE_S:
                return self._land_later(job, "layers", _layerMade=made)
            entries = [made["base"], *(made[str(i)] for i in others if made.get(str(i)))]
            dropped = len(others) + 1 - len(entries)
            layers = [delayer.NormalLayer(png=self._out_bytes(e["sha256"]), px=(e["px"]["w"], e["px"]["h"]), box=e["box"],
                                          z=z, name=e["name"], kind=e["kind"], guessed=bool(e.get("guessed")),
                                          words=e.get("words"), model_name=e.get("model_name"), model_box=e.get("model_box"))
                      for z, e in enumerate(entries)]
            # a button's words and its shape as one layer (the live check, 2026-12-06): one go, deterministic, so a
            # retried land gives the same layers
            kept = {id(layer): e for layer, e in zip(layers, entries)}
            layers, joined = delayer.join_buttons(layers, sw, sh, self._split_source(job, info))
            entries = [kept.get(id(layer)) or self._made_entry(layer, keep(layer.png, "image/png")) for layer in layers]
            if joined:
                self._stage(job, "buttons_joined", joined=joined)
            result = delayer.result_of(layers, [e["sha256"] for e in entries], info["source"], sw, sh,
                                       info.get("model") or job.get("model") or "")
        except Exception as e:
            log.exception("landing the layers of %s failed", job["jobId"])
            return self._fail(job, "internal", f"Rhea split the picture but could not finish its layers ({type(e).__name__}). "
                                               "Split it again.", retryable=True, confirmed=cost_usd)
        errors = self.contracts.errors("relay-api.schema.json#/$defs/Job/properties/layers", result)
        if errors:
            return self._fail(job, "internal", f"The layers did not match their schema: {errors[0]}", retryable=True,
                              confirmed=cost_usd)
        refs = []
        for e in entries:
            data_mime = "image/png"
            refs.append({"sha256": e["sha256"], "url": self.blobs.public_url(f"out/{e['sha256']}"), "mime": data_mime,
                         "bytes": e["bytes"], "w": e["px"]["w"], "h": e["px"]["h"]})
        self._stage(job, "layers_landed", layers=len(entries), dropped=dropped or None)
        kind = "mock" if job.get("provider") == "mock" else "generated"
        return self._finish(job, "completed", outputs=refs, layers=result, kind=kind, confirmed=cost_usd,
                            _layerCopies=None, _layerMade=None)

    def _run_layer_read(self, job: dict) -> dict:
        """The read step (input.delayer.step read): Rhea names a finished split's layers, sets their kinds and reads their
        words (layerread.py, layer_read.v1), or the rules when the agency has Claude off, the relay has no model, or the call
        fails (said so, with what it spent). Free: no provider, nothing counted; Claude's cost is booked on the job. The
        job always completes: Job.layers is the split with read and read_by."""
        saved = self._save(job, state="submitting", _queue="r")
        if saved is None:
            return self._reload(job)
        split = self._split_of(saved.get("_tenant"), saved["_req"]["input"]["delayer"].get("split_job"))
        if split is None:
            return self._fail(saved, "invalid_input", READ_NO_SPLIT, paid=False, refund=True)
        result = split["layers"]
        claude = self._policy(saved.get("_tenant"))["allow"]["claude"]
        reader = layerread.make(self.director) if claude else layerread.RulesReader()
        self._use_director_config(self.director)
        start = self.clock()
        req = {**saved["_req"], "jobId": saved["jobId"]}
        try:
            out = dict(reader.read(req, result, self._out_bytes, effort=self._effort("layer_read"), room_s=self._room()))
        except Exception as e:  # never fails the job: the split's own names stay
            log.exception("layer read of %s failed", saved["jobId"])
            self._agent_spend(saved, getattr(e, "usage", None), getattr(reader, "model", None))
            reader = layerread.RulesReader()
            out = dict(reader.read(req, result, why=f"Rhea could not read the layers ({type(e).__name__}), so they keep "
                                                    "the names the split gave them."))
        latency = out.pop("_latencyMs", None) or int((self.clock() - start) * 1000)
        usage = out.pop("_usage", None)
        model = out.pop("_model", None) or getattr(reader, "model", "unknown")
        self._agent_spend(saved, usage, model)
        jobtrace.trace("director", saved["jobId"], op="delayer", step="read", model=model,
                       promptVersion=getattr(reader, "prompt_version", None), latencyMs=latency, usage=usage)
        layers = {**result, "read": out["read"], "read_by": out["read_by"]}
        errors = self.contracts.errors("relay-api.schema.json#/$defs/Job/properties/layers", layers)
        if errors:
            layers = {**result, **{k: v for k, v in layerread.RulesReader().read(req, result).items() if k in ("read", "read_by")}}
            log.error("job %s: the read did not match its schema (%s); the rules' read stands", saved["jobId"], errors[0])
        block = {"model": model, "promptVersion": layerread.PROMPT_VERSION,
                 "output": {"layers": len(layers["read"]), "text": sum(r["kind"] == "text" for r in layers["read"]),
                            "by": layers["read_by"], **({"repeats": out["repeats"]} if out.get("repeats") else {})},
                 "rationale": (out.get("rationale") or "")[:2000], "latencyMs": latency}
        return self._finish(saved, "completed", layers=layers, director=block, outputs=[], kind="generated", paid=False)

    @staticmethod
    def _extend_plan(inp: dict, data: bytes) -> dict:
        """Where an extend puts the master on its canvas (formats.pad_plan): the same at submit and at landing."""
        import formats
        from PIL import Image
        rz = inp["resize"]
        ms = rz["masterSize"]
        with Image.open(io.BytesIO(data)) as im:
            pw, ph = im.size
        k = pw / ms["w"]  # protect is in masterSize pixels; the plate may be another size
        boxes = [{**b, "x": b["x"] * k, "y": b["y"] * ph / ms["h"], "w": b["w"] * k, "h": b["h"] * ph / ms["h"]}
                 for b in rz.get("protect") or []]
        return formats.pad_plan(pw, ph, inp["aspect"]["w"], inp["aspect"]["h"], boxes,
                                formats.safe_fracs(inp.get("safeArea"), inp.get("delivery")))

    @classmethod
    def _extend_steps(cls, inp: dict, data: bytes) -> list[dict]:
        """An extend's steps (formats.step_plans of its pad plan): the same at every submit and landing."""
        import formats
        return formats.step_plans(cls._extend_plan(inp, data))

    def _next_extend_step(self, job: dict, grown: bytes, step: int, cost_usd: float | None) -> dict:
        """A step of a stepped extend landed and more are to come (round 3, IMG-9): its picture, laid back on its
        input, is kept as the next step's input, and the job queues again for the provider. The reservation already
        covers every step (_estimate); what each step cost adds up for the landing."""
        key = f"{self._scratch(job)}/step-{step + 1}.png"
        self.blobs.put(key, grown, "image/png")
        spent = job.get("_stepCost")
        spent = None if (cost_usd is None or (step and spent is None)) else (spent or 0.0) + cost_usd
        self._stage(job, "extend_step", step=step + 1, steps=job.get("_extendSteps"), costUsd=cost_usd)
        now = self.clock()
        saved = self._save(job, state="queued", provider=None, model=None, requestId=None, _slot=None, _queue="q",
                           queuePosition=None, _queuedAt=now, _submittedAt=None, _nextCheckAt=None, _leaseUntil=None,
                           _fetchErrors=None, _extendStep=step + 1, _extendFrom=self.blobs.public_url(key),
                           _stepCost=spent, progress={"step": step + 2, "steps": job.get("_extendSteps") or step + 2})
        if saved is None:
            return self._reload(job)
        if job.get("_slot"):
            self.store.incr(job["_slot"], "n", -1)
        return self._dispatch(saved, self.config())

    def _land_resize(self, job: dict, raw: dict, cost_usd: float | None) -> dict:
        """A paid size's picture: cropped to the size's exact shape, scaled to the preview, kept clean as the
        plate, the type layers drawn on a copy. The provider's bill stands whatever happens here. An extend lands
        step by step: every step but the last goes back to the provider (_next_extend_step)."""
        import formats
        inp = job["_req"]["input"]
        rz = inp["resize"]
        try:
            data = self.blobs.fetch(raw["url"])
            product = None
            if rz["method"] == "regenerate" and rz.get("source") != "sketch" and formats.product_boxes(rz.get("protect")):
                # The protected product is checked in the new picture and, drawn wrong, laid back (features/pt-final-and-fit.clan).
                try:
                    data, product = formats.keep_product(data, self.blobs.fetch(inp["image"]["url"]), rz["masterSize"], rz.get("protect"))
                except Exception:
                    log.exception("job %s: could not check the product", job["jobId"])
                    product = {"state": "changed", "score": None}
            if rz["method"] == "extend":  # each step laid back over the picture it grew from, on a ramp (IMG-9)
                master = self.blobs.fetch(inp["image"]["url"])
                steps = self._extend_steps(inp, master)
                step = job.get("_extendStep", 0)
                base = self.blobs.fetch(job["_extendFrom"]) if step and job.get("_extendFrom") else master
                data = formats.feathered(data, base, steps[step])
                if step + 1 < len(steps):
                    return self._next_extend_step({**job, "_extendSteps": len(steps)}, data, step, cost_usd)
                if step:
                    spent = job.get("_stepCost")
                    cost_usd = None if spent is None or cost_usd is None else round(spent + cost_usd, 6)
            out_w, out_h = formats.preview_size(inp["delivery"], rz.get("previewMaxPx"))
            plate, png, (rw, rh), drawn = formats.finish(data, (inp["aspect"]["w"], inp["aspect"]["h"]), (out_w, out_h),
                                                         rz.get("layers"), self.blobs.fetch)
        except Exception as e:
            log.exception("finishing the size of %s failed", job["jobId"])
            return self._fail(job, "internal", f"Wren made this size but could not finish it ({type(e).__name__}). Redo it.",
                              retryable=True, confirmed=cost_usd)
        out = self._keep_png(job, png, out_w, out_h)
        out["croppedFrom"] = {"w": rw, "h": rh}
        ms = rz["masterSize"]
        result = {"method": rz["method"], "crop": {"x": 0, "y": 0, "w": ms["w"], "h": ms["h"]},
                  "previewPx": {"width": out_w, "height": out_h}, "layers": drawn,
                  "plate": self._keep_png(job, plate, out_w, out_h)}
        if product:
            result["product"] = {k: v for k, v in product.items() if v is not None}
        kind = "mock" if job["provider"] == "mock" else "generated"
        return self._finish(job, "completed", outputs=[out], kind=kind, confirmed=cost_usd, resize=result)

    @staticmethod
    def _check_upscale(inp: dict) -> None:
        """An upscale for delivery (Export at full size): Magnific's limits, before any spend. The relay
        sends the plate at formats.delivery_input, so the output stays under 25.3 MP; each side of what
        goes must be 300 to 8000 px. input.aspect is the plate's own size."""
        import formats
        a, d, scale = inp.get("aspect") or {}, inp.get("delivery"), inp.get("scale") or 2
        if inp.get("print") and not d:
            raise ApiError("invalid_input", "A print file is made only with Export at full size (input.delivery).")
        if not d:
            return
        if not a.get("w") or not a.get("h"):
            raise ApiError("invalid_input", "An upscale for delivery says the picture's size (input.aspect).")
        iw, ih = formats.delivery_input((a["w"], a["h"]), (d["width"], d["height"]), scale)
        if min(iw, ih) < formats.UPSCALE_MIN_IN or max(iw, ih) > formats.UPSCALE_MAX_IN:
            raise ApiError("invalid_input", "Magnific takes pictures 300 to 8000 px on each side.")

    def _delivery_provider_job(self, job: dict, pjob: dict) -> tuple[dict, list]:
        """Export at full size: the plate at the size the delivery needs (formats.delivery_input), made here
        when that is smaller than the plate. (providerJob, the relay's own assets it names)."""
        import formats
        inp = job["_req"]["input"]
        a, d = inp["aspect"], inp["delivery"]
        iw, ih = formats.delivery_input((a["w"], a["h"]), (d["width"], d["height"]), inp.get("scale") or 2)
        if (iw, ih) == (a["w"], a["h"]):
            return pjob, []
        try:
            from PIL import Image
            img = Image.open(io.BytesIO(self.blobs.fetch(inp["image"]["url"])))
            img.load()
            buf = io.BytesIO()
            img.convert("RGB").resize((iw, ih), Image.LANCZOS).save(buf, format="PNG")
        except Exception as e:
            raise ApiError("invalid_input", f"The size's picture could not be read ({type(e).__name__}).") from e
        made = self._put_made(f"{self._scratch(job)}/plate.png", buf.getvalue(), "image/png")
        return {**pjob, "refs": [{"sha256": made["sha256"], "name": "current", "role": "current"}]}, [made]

    def _land_delivery(self, job: dict, raw: dict, cost_usd: float | None) -> dict:
        """Export at full size: Magnific's upscale of a size's plate, scaled to the exact delivery size and
        the type layers drawn again at that size. The upscale itself is kept as the model made it."""
        import formats
        inp = job["_req"]["input"]
        d = inp["delivery"]
        try:
            data = self.blobs.fetch(raw["url"])
            png, drawn, package = formats.deliver(data, (d["width"], d["height"]), inp.get("layers"), self.blobs.fetch,
                                                  inp.get("print"),
                                                  title=f'{(inp.get("print") or {}).get("spec") or "Export at full size"} ({job["jobId"]})')
        except Exception as e:
            log.exception("delivering %s failed", job["jobId"])
            return self._fail(job, "internal", f"The size was upscaled but could not be finished ({type(e).__name__}).",
                              retryable=True, confirmed=cost_usd)
        out = self._keep_png(job, png, d["width"], d["height"])
        if raw.get("w") and raw.get("h"):
            out["croppedFrom"] = {"w": raw["w"], "h": raw["h"]}
        kind = "mock" if job["provider"] == "mock" else "generated"
        extra = {}
        if package:  # the print package (features/print-ready-48-sheet.clan): kept beside the size's own picture
            info = package["info"]
            fp = info["filePx"]
            extra["print"] = {**info, "master": self._keep_png(job, package["master"], fp["width"], fp["height"]),
                              "pdf": self._keep_file(job, package["pdf"], "application/pdf")}
        return self._finish(job, "completed", outputs=[out], kind=kind, confirmed=cost_usd, **extra)

    # ── asks (needs_input, ui-behaviour 3.17, 5.2) ──────────────────────────
    def _ask(self, job: dict, question: dict, block: dict) -> dict:
        """The director asked instead of guessing: the job waits in needs_input, uncharged, holding no
        in-flight place and no provider slot, and never times out into a guess. The relay names the
        question (its id is the document's ask key)."""
        q = {"id": new_id("q"), **{k: v for k, v in question.items() if k != "id"}}
        if job["op"] == "frame_edit":
            # No price on an option (owner decision 2026-10-13): what the chosen change costs is recorded
            # with the job, for History. Whatever Dex wrote is dropped.
            q["options"] = [{k: v for k, v in o.items() if k != "cost"} for o in q.get("options") or []]
        if job["op"] == "clip_patch":
            q = self._patch_question(job, q)
        cost = {**job["cost"], "reserved": 0.0}
        saved = self._save(job, state="needs_input", question=q, director=block, cost=cost, _queue=None,
                           _released=True, queuePosition=None, _slot=None, provider=None, model=None,
                           requestId=None, fallbackFrom=None)
        if saved is None:
            return self._reload(job)
        self._release_take(job, job["jobId"])  # waiting for a person holds nothing, the take included
        if not job.get("_released"):
            self.store.incr(f"inflight#{job['participantId']}", "n", -1)
            if job.get("_slot"):
                self.store.incr(job["_slot"], "n", -1)
            self.ledger.adjust(job.get("_tenant"), job.get("_month"), -job["cost"].get("reserved", 0))
        return self._with_poll(saved)

    @staticmethod
    def _answer_of(body: dict) -> dict:
        return {"option_id": body["optionId"]} if "optionId" in body else {"text": body["text"]}

    def _answer_conflict(self, job: dict) -> tuple[int, dict]:
        q = job.get("question") or {}
        ans = job.get("answer") or {}
        label = next((o["label"] for o in q.get("options", []) if o["id"] == ans.get("option_id")), ans.get("text", ""))
        who = (job.get("answeredBy") or "").removeprefix("human:") or "someone"
        if not job.get("answeredBy"):
            raise ApiError("conflict", "This job is not waiting for an answer.")
        return 409, {"error": {"code": "conflict", "message": f"{who} answered first: {label}."[:300], "retryable": False},
                     "answeredBy": job["answeredBy"], "answer": ans}

    def answer(self, who: dict, job: dict, body: dict) -> tuple[int, dict]:
        """POST /jobs/{jobId}/answer: anyone in the job's agency answers; the first answer wins. The same
        job resumes, on its starter's budget (participantId and startedBy stay theirs)."""
        REQUEST_T0.set(self.clock())  # the resumed job is directed within this request's room
        if job.get("answeredBy") or job["state"] != "needs_input":
            return self._answer_conflict(job)
        q = job.get("question") or {}
        if body["questionId"] != q.get("id"):
            raise ApiError("invalid_input", "That is not this job's question.")
        if "optionId" in body and body["optionId"] not in {o["id"] for o in q.get("options", [])}:
            raise ApiError("invalid_input", "That is not one of the question's options.")
        if "text" in body and not q.get("allow_text"):
            raise ApiError("invalid_input", "This question takes one of its options, not words.")
        cfg = self.config()
        chose = next((o for o in q.get("options", []) if o["id"] == body.get("optionId")), None)
        remake = job["op"] == "clip_patch" and ((chose or {}).get("value") or {}).get("route") == "remake"
        # The Image editor's whole-frame change on a shot's frame, when the words swap who is in it: redraw the
        # frame on the Storyboard instead (features/frame-edit-or-redraw.clan). This job ends here, free.
        redraw = job["op"] == "region_edit" and (chose or {}).get("value") == "redraw"
        if job["op"] == "clip_patch" and not remake:
            self._claim_take(cfg, job["jobId"], job["_lock"])  # the take again, or 409 while another fix runs
        req = json.loads(json.dumps(job["_req"]))
        req["input"] = {**req["input"], "answer": {k: v for k, v in body.items()}}
        saved = self._save(job, answeredBy=f"human:{who['pid']}", answer=self._answer_of(body), _req=req)
        if saved is None:  # someone else's answer got in first
            return self._answer_conflict(self.store.get_job(job["jobId"]))
        if remake:  # the whole clip, through the send tray: this job ends here, free, the quota back
            return 200, public(self._cancel_waiting(saved, handoff={"op": "clip"}))
        if redraw:
            return 200, public(self._cancel_waiting(saved, handoff={"op": "frame_edit", "mode": "redraw"}))
        starter = saved["participantId"]
        if not self.store.incr(f"inflight#{starter}", "n", 1, cfg["inFlightPerParticipant"]):
            failed = self._fail(saved, "queue_full", "Its starter has too many jobs running; answer again soon.",
                                retryable=True, paid=False, refund=True)
            return 200, public(failed)
        resumed = self._save(saved, state="queued", _queue="q", _released=False, _queuedAt=self.clock(), _tried=[])
        if resumed is None:
            self.store.incr(f"inflight#{starter}", "n", -1)
            return 200, public(self._reload(saved))
        return 200, public(self._dispatch(resumed, cfg))

    def _asked(self, job: dict) -> dict | None:
        """The question an answer in this job's input settles: its own (it resumed), or its parent's (a Change)."""
        if job.get("question"):
            return job["question"]
        qid = ((job["_req"].get("input") or {}).get("answer") or {}).get("questionId")
        for pid in job["_req"].get("parentIds") or []:
            parent = self.store.get_job(pid)
            if parent and (parent.get("question") or {}).get("id") == qid:
                return parent["question"]
        return None

    # ── Fix this moment: clip_patch (features/clip-moment-edit.clan) ───────────
    def _patch_admit(self, cfg: dict, req: dict) -> dict:
        """Refuse what cannot work before any quota or spend, and plan the job: the model (config
        clipPatch.model, else the sheet's), the cut and the keyframe (time_rules.patch_plan), the
        seconds it is priced by, and the take's claim key."""
        inp = req["input"]
        a, b = inp["window"]["from_s"], inp["window"]["to_s"]
        at = float(inp["atS"])
        if b - a < time_rules.MIN_WINDOW_S:
            raise ApiError("invalid_input", f"A fix needs a window of at least {time_rules.MIN_WINDOW_S} s.")
        if not a <= at <= b:
            raise ApiError("invalid_input", f"The note's moment ({at:g} s) is outside its window ({mss(a)}-{mss(b)}).")
        video = inp["video"]
        if not str(video.get("mime", "")).startswith("video/"):
            raise ApiError("invalid_input", "Fix this moment needs the take's video.")
        if self.blobs.key_for_url(video["url"]) is None:
            raise ApiError("invalid_input", "This take is not one of ours; upload it first.")
        settings = {**PATCH_DEFAULTS, **(cfg.get("clipPatch") or {})}
        chain = self._chain(cfg, "clip_patch", None)
        sheet = self.registry.sheet(chain[0]) if chain else None
        if not sheet:
            raise ApiError("capability_missing", "No provider can do this step right now.")
        models = op_models(sheet, "clip_patch")
        model = settings["model"] or models[0]
        if model not in models:
            raise ApiError("capability_missing", f"Fix this moment's model {model} is not on {chain[0]}'s sheet.")
        spec = effective_sheet(sheet, "clip_patch", model)["ops"]["clip_patch"]
        k = int(settings["contextS"])
        first_last = spec.get("mode") == "first_last"
        if first_last:
            # It makes whole clips from a first and a last frame: the window widens, inside the shot, to the
            # shortest clip it makes, so both seams sit on the take's own frames (approved 2026-10-13).
            need, k = int((spec.get("durationsS") or [4])[0]), 0
            shot_s = (inp.get("shot") or {}).get("duration_s")
            end = math.floor(shot_s + 1e-9) if shot_s else None
            if end is not None and end < need:
                raise ApiError("invalid_input", f"This shot is shorter than {need} s; remake the whole clip instead.")
            if b - a < need:
                a = max(0, a - (need - (b - a)) // 2)
                if end is not None:
                    a = min(a, end - need)
                b = a + need
            at = min(max(at, a), b)
        if spec.get("maxS") is not None and b - a > spec["maxS"]:
            raise ApiError("invalid_input", f"A fix is at most {spec['maxS']:g} s; narrow the window.")
        # The take's length is not in the request: planned on its shot's, else as ending at the window (a range
        # send bills the range whatever the take's length), and planned again once stage 1 has read the take.
        take_s = (inp.get("shot") or {}).get("duration_s") or b + k
        asked = "frames" if first_last else settings.get("send") or "range"
        plan = time_rules.patch_plan({"from_s": a, "to_s": b}, at, max(float(take_s), b), k, edited=bool(inp.get("still")),
                                     send="cut" if first_last else asked)
        if first_last:
            plan = {**{x: v for x, v in plan.items() if x not in ("keyframeS", "range")}, "keyframe": "none", "send": "frames"}
        record = {"send": plan["send"], "window": {"from_s": a, "to_s": b}, "cut": plan["cut"], "keyframe": plan["keyframe"],
                  "model": model, **({"range": plan["range"]} if "range" in plan else {})}
        return {"model": model, "seconds": plan["seconds"], "record": record, "lock": f"patch#{video['sha256']}",
                "settings": {"send": asked, "contextS": k, "crossfadeS": float(settings["crossfadeS"]),
                             "seamMin": float(settings["seamMin"]), "atS": at, "firstLast": first_last,
                             "keyframeS": plan.get("keyframeS"), "seconds": plan["seconds"]}}

    def _patch_hold_s(self, cfg: dict) -> float:
        """How long a claim on a take may outlive a missed release: every stage's clock, end to end."""
        wait = (cfg.get("queueTimeoutS") or QUEUE_TIMEOUT_S)["video"]
        return wait + CUT_TIMEOUT_S + cfg["jobTimeoutS"]["video"] + SPLICE_TIMEOUT_S * SPLICE_TRIES + 60

    def _claim_take(self, cfg: dict, job_id: str, key: str) -> None:
        now = self.clock()
        if self.store.claim(key, job_id, now + self._patch_hold_s(cfg), now):
            return
        holder = self.store.claimed_by(key, now)
        window = ((self.store.get_job(holder) if holder else None) or {}).get("patch", {}).get("window")
        where = f"{mss(window['from_s'])}-{mss(window['to_s'])}" if window else "another moment"
        raise ApiError("conflict", PATCH_BUSY.format(window=where))

    def _release_take(self, holder: dict | None, job_id: str) -> None:
        key = (holder or {}).get("_lock") or (holder or {}).get("lock")
        if key:
            self.store.release(key, job_id)

    @staticmethod
    def _scratch(job: dict) -> str:
        """Where a clip_patch's working files go (a lifecycle rule clears ads/scratch/ after 7 days)."""
        return f"ads/scratch/{job['jobId']}"

    @staticmethod
    def _cut_result_key(job: dict) -> str:
        """Stage 1's result: cut.json, or cut-2.json for the second read of a take too long to send whole."""
        return f"ads/scratch/{job['jobId']}/" + ("cut-2.json" if job.get("_recut") else "cut.json")

    def _run_cut(self, job: dict, cfg: dict) -> dict:
        """Stage 1: stitch reads the take (its real length decides the send), grabs the still at the moment
        (the keyframe; the window's first and last frames for a first/last model), and on a cut send cuts the
        window (plus contextS) out. No provider slot is held; nothing is paid if it fails."""
        if self.stitch is None:
            return self._fail(job, "provider_unavailable", "Fixing a moment is not available here.", paid=False, refund=True)
        inp, rec, settings = job["_req"]["input"], job["patch"], job["_patch"]
        scratch = self._scratch(job)
        stills = [{"atS": settings["atS"], "key": f"{scratch}/still.png"}]
        if settings.get("firstLast"):  # the window's first and last frames, for a model that makes it from them
            stills = [{"atS": rec["window"]["from_s"], "key": f"{scratch}/still.png"},
                      {"atS": rec["window"]["to_s"], "key": f"{scratch}/last.png"}]
        event = {"jobId": job["jobId"], "mode": "cut", "key": self.blobs.key_for_url(inp["video"]["url"]),
                 "stills": stills, "resultKey": self._cut_result_key(job)}
        if rec["send"] == "cut":  # a range send goes whole, and a first/last model is sent only frames
            event["clip"] = {"fromS": rec["cut"]["from_s"], "toS": rec["cut"]["to_s"], "outKey": f"{scratch}/cut.mp4"}
        now = self.clock()
        saved = self._save(job, state="submitted", _stage="cut", _stageAt=now, _queue="r")
        if saved is None:
            return self._reload(job)
        try:
            self.stitch(event)
        except Exception as e:
            log.exception("stitch cut invoke failed")
            return self._fail(saved, "provider_unavailable", f"Getting the take ready for the fix could not start ({type(e).__name__}).",
                              retryable=True, paid=False, refund=True)
        return self._with_poll(saved)

    def _advance_patch(self, job: dict, cfg: dict, now: float) -> dict:
        scratch = self._scratch(job)
        if job["_stage"] == "cut":
            result = self.blobs.get_json(self._cut_result_key(job))
            if result is None:
                if now - job["_stageAt"] > CUT_TIMEOUT_S:
                    return self._fail(job, "timeout", "Getting the take ready for the fix took too long. Try again.",
                                      retryable=True, paid=False, refund=True)
                return self._with_poll(job)
            if not result.get("ok"):
                return self._fail(job, "provider_failed", result.get("error", "The take could not be read for the fix.")[:300],
                                  retryable=True, paid=False, refund=True)
            return self._after_cut(job, cfg, result, now)
        tries = job.get("_spliceTries", 1)
        result = self.blobs.get_json(f"{scratch}/splice-{tries}.json")
        if result is None and now - job["_stageAt"] <= SPLICE_TIMEOUT_S:
            return self._with_poll(job)
        if result and result.get("ok"):
            out = {"sha256": result["sha256"], "url": self.blobs.public_url(f"ads/patch/{job['jobId']}.mp4"),
                   "mime": "video/mp4", "bytes": result["bytes"]}
            for k in ("w", "h", "durationS"):
                if result.get(k) is not None:
                    out[k] = result[k]
            seams = [{"at_s": s["at_s"], "score": s["score"], "ok": s["ok"]} for s in result.get("seams") or []]
            patch = {**job["patch"], "exact": bool(result.get("exact")), "seams": seams}
            kind = "mock" if job.get("provider") == "mock" else "generated"
            return self._finish(job, "completed", outputs=[out], kind=kind, patch=patch, confirmed=job.get("_confirmed"))
        log.warning("job %s: splice %s failed (%s)", job["jobId"], tries,
                    (result or {}).get("error") or f"no result in {SPLICE_TIMEOUT_S} s")
        if tries < SPLICE_TRIES:
            return self._run_splice(job, job["_raw"], job.get("_confirmed"), tries + 1)
        # The model made it and Runway billed it: the charge stands (silently, owner 2026-10-13), and its
        # output stays on the job for whoever fixes this next.
        patch = {**job["patch"], "rawOutput": job["_raw"]}
        return self._fail(job, "provider_failed", PATCH_SPLICE_FAILED, retryable=True, patch=patch,
                          confirmed=job.get("_confirmed"))

    def _after_cut(self, job: dict, cfg: dict, result: dict, now: float) -> dict:
        """The take is read: the send is planned again on its real length (a take longer than Aleph takes is
        cut, and goes back to stitch once for that), the reservation is re-priced by the billed seconds, and
        the job queues for a provider slot (stage 2)."""
        scratch = self._scratch(job)
        inp = job["_req"]["input"]
        rec, settings = job["patch"], dict(job["_patch"])
        take_s = float(result["takeS"])
        cut = {"w": result.get("w"), "h": result.get("h"), "takeS": take_s}
        for name, s in zip(("still", "last"), result.get("stills") or []):
            cut[name] = {"sha256": s["sha256"], "url": self.blobs.public_url(f"{scratch}/{name}.png"), "mime": "image/png"}
        patch = dict(rec)
        if settings.get("firstLast"):  # the window is made whole from its two frames; nothing else is sent
            seconds = settings["seconds"]
        else:
            plan = time_rules.patch_plan(rec["window"], settings["atS"], take_s, settings["contextS"],
                                         edited=bool(inp.get("still")), send=settings["send"])
            if plan["send"] == "cut" and not result.get("clip"):
                # Planned whole, but the take is longer than Aleph takes: stitch cuts the window out after all.
                patch.update(send="cut", cut=plan["cut"], keyframe=plan["keyframe"])
                patch.pop("range", None)
                if "range" in plan:
                    patch["range"] = plan["range"]
                settings.update(keyframeS=plan.get("keyframeS"), seconds=plan["seconds"])
                saved = self._save(job, patch=patch, _patch=settings, _recut=True)
                return self._run_cut(saved, cfg) if saved else self._reload(job)
            if plan["send"] == "cut":  # the sub-clip stitch made: the cut is as long as it really is
                clip = result["clip"]
                frm = plan["cut"]["from_s"]
                to = round(frm + float(clip["durationS"]), 3)
                cut["video"] = {"sha256": clip["sha256"], "url": self.blobs.public_url(f"{scratch}/cut.mp4"),
                                "mime": "video/mp4"}
                plan = time_rules.patch_plan(rec["window"], settings["atS"], to, settings["contextS"],
                                             edited=bool(inp.get("still")), send="cut")
                plan["cut"], plan["seconds"] = {"from_s": frm, "to_s": to}, round(to - frm, 3)
            else:  # range: the take itself goes, and Aleph edits the window alone
                cut["video"] = {k: inp["video"][k] for k in ("sha256", "url", "mime")}
            patch.update(send=plan["send"], cut=plan["cut"], keyframe=plan["keyframe"])
            patch.pop("range", None)
            if "range" in plan:
                patch["range"] = plan["range"]
            seconds = plan["seconds"]
            settings.update(keyframeS=plan.get("keyframeS"), seconds=seconds)
        cost = dict(job["cost"])
        prices = [self._estimate("clip_patch", p, job.get("model"), seconds=seconds)
                  for p in self._job_candidates(cfg, job)]
        estimate = max((p for p, _ in prices), default=cost["reserved"])
        delta = estimate - cost.get("reserved", 0)
        cost.update(estimate=estimate, reserved=estimate)
        saved = self._save(job, state="queued", _stage="provider", _stageAt=now, _queue="q", _queuedAt=now,
                           _cut=cut, patch=patch, _patch=settings, cost=cost)
        if saved is None:
            return self._reload(job)
        if delta:
            self.ledger.adjust(job.get("_tenant"), job.get("_month"), delta)
        return self._dispatch(saved, cfg)

    def _patch_provider_job(self, job: dict, directed: dict, provider: str) -> tuple[str, dict, list]:
        """Stage 2's provider job, built by the relay from Dex's prompt: the op the adapter runs
        (provider_op_for), what is sent (the whole take on a range send, the cut on a cut send, two frames
        for a first/last model), and the keyframe the relay's policy gives (none, the edited still, or the
        frame at the moment, with the window as its range). It passes
        Director._check_keyframe and check_capabilities, which otherwise run only inside the director.
        (run_as, providerJob, the relay's own assets it names)."""
        from director.director import Director as Checks, DirectorError
        from providers import ProviderJob, check_capabilities
        from providers.types import CapabilityMissing

        model = job.get("model")
        spec = effective_sheet(self.registry.sheet(provider), "clip_patch", model)["ops"]["clip_patch"]
        run_as = provider_op_for("clip_patch", spec)
        cut, rec, settings = job["_cut"], job["patch"], job["_patch"]
        pjob = {"provider": provider, "model": model or spec["model"], "prompt": directed["prompt"]}
        made = [cut["video"]] if cut.get("video") else []
        if run_as == "clip_edit":
            pjob["refs"] = [{"sha256": cut["video"]["sha256"], "name": "current", "role": "current"}]
            if rec["keyframe"] != "none":
                image = job["_req"]["input"].get("still") if rec["keyframe"] == "edited" else cut.get("still")
                if not image:
                    raise ApiError("internal", "The still for the fix's keyframe is missing.")
                kf = {"sha256": image["sha256"], "atS": settings["keyframeS"]}
                if rec.get("range"):
                    kf.update(startS=rec["range"]["start_s"], endS=rec["range"]["end_s"])
                pjob["keyframe"] = kf
                made.append(image)
        else:  # first_last: the window made whole from its own first and last frames
            if not cut.get("still") or not cut.get("last"):
                raise ApiError("internal", "The window's first and last frames are missing.")
            from director.director import RUNWAY_CLIP_RATIOS
            from providers.types import nearest_ratio
            ratio = nearest_ratio(f"{cut.get('w') or 16}:{cut.get('h') or 9}", tuple(sorted(RUNWAY_CLIP_RATIOS)))
            pjob.update(refs=[], firstFrame=cut["still"]["sha256"], lastFrame=cut["last"]["sha256"], ratio=ratio,
                        durationS=(spec.get("durationsS") or [4])[0], audio=False)
            made += [cut["still"], cut["last"]]
        try:
            if "keyframe" in pjob:
                Checks._check_keyframe(pjob["keyframe"])
            sheet = effective_sheet(self.registry.sheet(provider), run_as, pjob["model"])
            check_capabilities(sheet, ProviderJob.from_director(run_as, pjob))
        except (DirectorError, CapabilityMissing) as e:
            raise ApiError("capability_missing", sheet_refusal("clip_patch", f"{provider}: {e}")) from e
        return run_as, pjob, made

    def _run_splice(self, job: dict, raw: dict, cost_usd: float | None, tries: int = 1) -> dict:
        """Stage 3: stitch splices the model's window back into the take. The provider's slot is free
        now; its bill (confirmed) is kept for the landing."""
        rec, settings = job["patch"], job["_patch"]
        scratch = self._scratch(job)
        if job.get("_slot"):
            self.store.incr(job["_slot"], "n", -1)
        event = {"jobId": job["jobId"], "mode": "splice", "parentKey": self.blobs.key_for_url(job["_req"]["input"]["video"]["url"]),
                 "patchKey": self.blobs.key_for_url(raw["url"]), "cutFromS": rec["cut"]["from_s"],
                 "windowFromS": rec["window"]["from_s"], "windowToS": rec["window"]["to_s"],
                 "crossfadeS": settings["crossfadeS"], "seamMin": settings["seamMin"],
                 "outKey": f"ads/patch/{job['jobId']}.mp4", "resultKey": f"{scratch}/splice-{tries}.json"}
        now = self.clock()
        saved = self._save(job, state="submitted", _stage="splice", _stageAt=now, _spliceTries=tries, _raw=raw,
                           _confirmed=cost_usd, _slot=None, _queue="r", _leaseUntil=None)
        if saved is None:
            return self._reload(job)
        try:
            self.stitch(event)
        except Exception:
            log.exception("stitch splice invoke failed")  # no result comes: the splice clock retries it
        return self._with_poll(saved)

    # ── Connected video (features/connected-video.clan): a take's stills before, its cuts after ──
    # ── Video and audio sent as themselves (features/pt-media-inputs.clan, part 2) ─────────────────────────────────
    def _media_cut_keys(self, item: dict, job_id: str) -> tuple[str, str, str, str]:
        """Where a window's cut lives, by the file's sha256 and the window (kept and reused by any job), the result one
        job waits on, the kept result, and the cut's mime."""
        w = item["window"]
        folder = self._media_dir(item["asset"]["sha256"])
        tag = f"cut-{float(w['inS']):.2f}-{float(w['outS']):.2f}"
        video = item["kind"] == "video"
        return (f"{folder}/{tag}.{'mp4' if video else 'wav'}", f"{folder}/{tag}-{job_id}.json", f"{folder}/{tag}.json",
                "video/mp4" if video else "audio/wav")

    def _media_cut_ref(self, job: dict, item: dict, result: dict, out_key: str, mime: str) -> dict:
        got = result.get("clip") if item["kind"] == "video" else result.get("audio")
        ref = {"sha256": got["sha256"], "url": self.blobs.public_url(out_key), "mime": mime}
        if job.get("_tenant"):  # the agency holds the cut, so the provider (and the agency) may read it
            self.store.hold(job["_tenant"], got["sha256"])
        return ref

    def _run_media_cuts(self, job: dict, cfg: dict) -> dict:
        """Before a clip: each motion or voice window that is not the whole file is cut once by stitch (cut mode: a video
        with its sound, an audio file as a 48 kHz WAV), kept by the file's sha256 and the window; a kept cut is reused with
        no stitch call. No provider slot is held; nothing is paid if it fails."""
        cuts: dict = {}
        pending = []
        for item in media_send.windowed(job["_req"]["input"]):
            out_key, _, kept_key, mime = self._media_cut_keys(item, job["jobId"])
            try:
                kept = self.blobs.get_json(kept_key)
            except Exception:
                kept = None
            if kept and kept.get("ok"):
                cuts[item["id"]] = self._media_cut_ref(job, item, kept, out_key, mime)
            else:
                pending.append(item)
        if not pending:
            saved = self._save(job, _mediaCuts=cuts)
            return self._dispatch(saved, cfg) if saved else self._reload(job)
        if self.stitch is None:
            return self._fail(job, "provider_unavailable", "Cutting the video or the voice to its window is not available here.",
                              paid=False, refund=True)
        saved = self._save(job, state="submitted", _stage="media_cut", _stageAt=self.clock(), _queue="r", _mediaCuts=cuts)
        if saved is None:
            return self._reload(job)
        for item in pending:
            out_key, result_key, _, _ = self._media_cut_keys(item, job["jobId"])
            w = item["window"]
            src = self.blobs.key_for_url(item["asset"]["url"])
            span = {"fromS": float(w["inS"]), "toS": float(w["outS"]), "outKey": out_key}
            event = {"jobId": job["jobId"], "mode": "cut", "key": src, "resultKey": result_key, "stills": []}
            if item["kind"] == "video":
                event["clip"] = {**span, "keepAudio": True}
            else:
                event["audio"] = span
            try:
                self.stitch(event)
            except Exception as e:
                log.exception("stitch media cut invoke failed")
                return self._fail(saved, "provider_unavailable", f"Cutting the window could not start ({type(e).__name__}).",
                                  retryable=True, paid=False, refund=True)
        return self._with_poll(saved)

    def _advance_media_cuts(self, job: dict, cfg: dict, now: float) -> dict:
        cuts = dict(job.get("_mediaCuts") or {})
        for item in media_send.windowed(job["_req"]["input"]):
            if item["id"] in cuts:
                continue
            out_key, result_key, kept_key, mime = self._media_cut_keys(item, job["jobId"])
            result = self.blobs.get_json(result_key)
            if result is None:
                if now - job["_stageAt"] > CUT_TIMEOUT_S:
                    return self._fail(job, "timeout", "Cutting the window took too long. Try again.",
                                      retryable=True, paid=False, refund=True)
                return self._with_poll(job)
            if not result.get("ok"):
                return self._fail(job, "provider_failed", (result.get("error") or "The window could not be cut.")[:300],
                                  retryable=True, paid=False, refund=True)
            cuts[item["id"]] = self._media_cut_ref(job, item, result, out_key, mime)
            try:  # kept for the next job that sends the same window
                self.blobs.put(kept_key, json.dumps(result).encode(), "application/json")
            except Exception:
                log.exception("job %s: could not keep the cut's result", job["jobId"])
        saved = self._save(job, state="queued", _stage=None, _stageAt=now, _queue="q", _queuedAt=now, _mediaCuts=cuts)
        return self._dispatch(saved, cfg) if saved else self._reload(job)

    def _media_provider_job(self, job: dict, pjob: dict, block: dict, provider: str, model: str,
                            instead: str | None) -> tuple[dict, dict, list[dict]]:
        """The clip's motion and voice that `model` takes, sent as themselves (pjob.media: each its window's cut or the
        whole file), and why in History: Auto's switch to a model that takes them, or what a picked model gets as words
        instead. Refused (invalid_input) when they are over what the model takes. Returns the provider job, the director
        block and the assetRefs the provider reads."""
        inp = job["_req"]["input"]
        full = self.registry.sheet(provider)
        why = media_send.problems(inp, full, model, self._label_of(provider, model))
        if why:
            raise ApiError("invalid_input", why)
        cuts = job.get("_mediaCuts") or {}
        items, refs = [], []
        for it in media_send.sendable(inp, full, model):
            whole = media_send.is_whole(it)
            ref = ({"sha256": it["asset"]["sha256"], "url": it["asset"]["url"], "mime": it["asset"]["mime"]} if whole
                   else cuts.get(it["id"]))
            if ref is None:
                raise ApiError("internal", "The window was not cut before the clip.")
            item = {"id": it["id"], "kind": it["kind"], "use": it["use"], "sha256": ref["sha256"], "url": ref["url"],
                    "seconds": round(media_send.seconds(it), 3)}
            if it.get("window") and not whole:
                item["window"] = {"inS": float(it["window"]["inS"]), "outS": float(it["window"]["outS"])}
            items.append(item)
            refs.append(ref)
        note = media_send.switch_reason(inp, full, model, instead) if instead and instead != model else ""
        note = note or media_send.words_note(inp, full, model)
        if items:
            pjob = {**pjob, "media": items}
        out = dict(block.get("output") or {})
        if items and out.get("providerJob"):
            out["providerJob"] = {**out["providerJob"], "media": items}
        block = {**block, "output": out}
        if note:
            block["rationale"] = f"{note} {block.get('rationale') or ''}".strip()
        return pjob, block, refs

    def _run_stills(self, job: dict, cfg: dict) -> dict:
        """Before a redo window's clip (or one landing on a take's frame): stitch cuts the lossless stills at
        the window's ends from our copy of the take (splice.py cut). No provider slot is held; nothing is paid
        if it fails."""
        if self.stitch is None:
            return self._fail(job, "provider_unavailable", "Cutting the take's frames is not available here.",
                              paid=False, refund=True)
        need = connected.stills_needed(job["_req"]["input"])
        scratch = self._scratch(job)
        event = {"jobId": job["jobId"], "mode": "cut", "key": self.blobs.key_for_url(need[0]["asset"]["url"]),
                 "stills": [{"atS": s["atS"], "key": f"{scratch}/{s['role']}.png"} for s in need],
                 "resultKey": f"{scratch}/stills.json"}
        saved = self._save(job, state="submitted", _stage="stills", _stageAt=self.clock(), _queue="r")
        if saved is None:
            return self._reload(job)
        try:
            self.stitch(event)
        except Exception as e:
            log.exception("stitch stills invoke failed")
            return self._fail(saved, "provider_unavailable", f"Cutting the take's frames could not start ({type(e).__name__}).",
                              retryable=True, paid=False, refund=True)
        return self._with_poll(saved)

    def _run_take_cuts(self, job: dict, outputs: list[dict], cost_usd: float | None) -> dict:
        """A take has landed: stitch finds where it cut (splice.py take_cuts: the strongest scene change near
        each cut the prompt planned). The provider's slot is free now; the bill is kept for the landing. A take
        stitch cannot read (the mock's still, no stitch here) lands with every found_s null."""
        inp = job["_req"]["input"]
        sheet = effective_sheet(self.registry.sheet(job["provider"]), "clip", job.get("model"))
        duration, starts, _ = connected.take_plan(inp, sheet["ops"]["clip"])
        kind = "mock" if job["provider"] == "mock" else "generated"
        key = self.blobs.key_for_url(outputs[0]["url"])
        if self.stitch is None or key is None or not str(outputs[0].get("mime", "")).startswith("video/"):
            return self._finish(job, "completed", outputs=outputs, kind=kind, confirmed=cost_usd,
                                cuts=connected.merge_cuts(starts, None))
        if job.get("_slot"):
            self.store.incr(job["_slot"], "n", -1)
        event = {"jobId": job["jobId"], "mode": "take_cuts", "key": key, "cuts": starts[1:],
                 "searchS": connected.take_search_s((sheet.get("video") or {}).get("take"), starts, duration),
                 "threshold": connected.CUT_THRESHOLD, "resultKey": f"{self._scratch(job)}/cuts.json"}
        saved = self._save(job, state="submitted", _stage="take_cuts", _stageAt=self.clock(), _landed=outputs,
                           _starts=starts, _confirmed=cost_usd, _slot=None, _queue="r", _leaseUntil=None)
        if saved is None:
            return self._reload(job)
        try:
            self.stitch(event)
        except Exception:
            log.exception("stitch take_cuts invoke failed")  # no result comes: the clock lands the take without
        return self._with_poll(saved)

    def _land_target(self, job: dict) -> dict | None:
        """The picture a clip was made to end on: its lastFrame, or the still cut for it (a redo window's end)."""
        last = (job.get("_frames") or {}).get("last") or job["_req"]["input"].get("lastFrame")
        return last if connected.is_picture(last) else None

    def _landed_at_end(self, job: dict, outputs: list[dict]) -> dict:
        """Where a clip lands when stitch cannot look: the mock's ends on its last frame (one frame before its end);
        any other says nothing, and the web keeps the clip's real end."""
        seconds = outputs[0].get("durationS")
        if job.get("provider") != "mock" or not seconds:
            return {}
        return {"landS": round(max(0.0, float(seconds) - 1 / connected.FRAME_RATE), 3)}

    def _run_land(self, job: dict, outputs: list[dict], cost_usd: float | None) -> dict:
        """A clip made to end on a given frame has landed: stitch finds the frame of its last second that best
        matches that frame (splice.py land). Models reach it a few frames early and carry on past it (veo3.1_fast,
        2026-10-19), so the web ends the clip there (landS) instead of at its real end. The provider's slot is
        free now; the bill is kept for the landing. Never fails the clip: without a result it lands as made."""
        kind = "mock" if job["provider"] == "mock" else "generated"
        key = self.blobs.key_for_url(outputs[0]["url"])
        target = self.blobs.key_for_url(self._land_target(job)["url"])
        if self.stitch is None or key is None or target is None or not str(outputs[0].get("mime", "")).startswith("video/"):
            return self._finish(job, "completed", outputs=outputs, kind=kind, confirmed=cost_usd,
                                **self._landed_at_end(job, outputs))
        if job.get("_slot"):
            self.store.incr(job["_slot"], "n", -1)
        event = {"jobId": job["jobId"], "mode": "land", "key": key, "targetKey": target,
                 "searchS": connected.LAND_SEARCH_S, "resultKey": f"{self._scratch(job)}/land.json"}
        saved = self._save(job, state="submitted", _stage="land", _stageAt=self.clock(), _landed=outputs,
                           _confirmed=cost_usd, _slot=None, _queue="r", _leaseUntil=None)
        if saved is None:
            return self._reload(job)
        try:
            self.stitch(event)
        except Exception:
            log.exception("stitch land invoke failed")  # no result comes: the clock lands the clip as made
        return self._with_poll(saved)

    def _advance_connected(self, job: dict, cfg: dict, now: float) -> dict:
        scratch = self._scratch(job)
        if job["_stage"] == "land":
            result = self.blobs.get_json(f"{scratch}/land.json")
            if result is None and now - job["_stageAt"] <= CUT_TIMEOUT_S:
                return self._with_poll(job)
            if result and result.get("ok"):
                found = {"landS": result["landS"], "landScore": result["landScore"]}
            else:  # the clip stands as made: the web uses its real end
                log.warning("job %s: land %s", job["jobId"], (result or {}).get("error") or f"no result in {CUT_TIMEOUT_S} s")
                found = self._landed_at_end(job, job["_landed"])
            kind = "mock" if job.get("provider") == "mock" else "generated"
            return self._finish(job, "completed", outputs=job["_landed"], kind=kind, confirmed=job.get("_confirmed"), **found)
        if job["_stage"] == "stills":
            result = self.blobs.get_json(f"{scratch}/stills.json")
            if result is None:
                if now - job["_stageAt"] > CUT_TIMEOUT_S:
                    return self._fail(job, "timeout", "Cutting the take's frames took too long. Try again.",
                                      retryable=True, paid=False, refund=True)
                return self._with_poll(job)
            if not result.get("ok"):
                return self._fail(job, "provider_failed", result.get("error", "The take's frames could not be cut.")[:300],
                                  retryable=True, paid=False, refund=True)
            need = connected.stills_needed(job["_req"]["input"])
            frames = {s["role"]: {"sha256": got["sha256"], "url": self.blobs.public_url(f"{scratch}/{s['role']}.png"),
                                  "mime": "image/png"} for s, got in zip(need, result.get("stills") or [])}
            saved = self._save(job, state="queued", _stage="provider", _stageAt=now, _queue="q", _queuedAt=now,
                               _frames=frames)
            return self._dispatch(saved, cfg) if saved else self._reload(job)
        result = self.blobs.get_json(f"{scratch}/cuts.json")
        if result is None and now - job["_stageAt"] <= CUT_TIMEOUT_S:
            return self._with_poll(job)
        found = None
        landed = job["_landed"]
        if result and result.get("ok"):
            found = [c.get("found_s") for c in result.get("cuts") or []]
            if result.get("takeS") and landed:  # stitch read the take's own length: it is the take's (F4)
                landed = [{**landed[0], "durationS": round(float(result["takeS"]), 3)}, *landed[1:]]
        else:  # the take stands: its cuts are the planned ones
            log.warning("job %s: take_cuts %s", job["jobId"], (result or {}).get("error") or f"no result in {CUT_TIMEOUT_S} s")
        kind = "mock" if job.get("provider") == "mock" else "generated"
        return self._finish(job, "completed", outputs=landed, kind=kind, confirmed=job.get("_confirmed"),
                            cuts=connected.merge_cuts(job["_starts"], found))

    def _patch_question(self, job: dict, q: dict) -> dict:
        """Dex judged the note to be about the whole shot: the ask is always the same two buttons and words
        (ui-behaviour 3.13), whatever the model wrote; no price on either (owner, 2026-10-13)."""
        w = job["patch"]["window"]
        out = {**q, "kind": "nudge", "allow_text": True, "recommended_option_id": "remake",
               "options": [{"id": "fix", "label": f"Fix only {mss(w['from_s'])}-{mss(w['to_s'])}", "value": {"route": "fix"}},
                           {"id": "remake", "label": "Remake the whole clip", "value": {"route": "remake"}}]}
        return out

    def _run_stitch(self, job: dict, cfg: dict) -> dict:
        if self.stitch is None:
            return self._fail(job, "provider_unavailable", "Stitching is not available here.", paid=False, refund=True)
        if job["_req"]["input"].get("timeline"):  # the ad from the Edit room's timeline (features/make-and-edit.clan)
            return self._run_timeline(job)
        clips = []
        for c in job["_req"]["input"].get("clips") or []:
            if c.get("endCard"):  # contract 3's end-card shot: stitch draws the end card itself
                continue
            key = self.blobs.key_for_url(c["asset"]["url"])
            if not key:
                return self._fail(job, "invalid_input", "A clip is not one of ours; upload it first.",
                                  paid=False, refund=True)
            # In and out points and the join into the clip (features/connected-video.clan) go as they came;
            # a clip without them is sent exactly as before.
            clips.append({"key": key, **{k: c[k] for k in ("trimS", "inS", "outS", "transition") if k in c}})
        if not clips:
            return self._fail(job, "invalid_input", "Stitch needs at least one clip.", paid=False, refund=True)
        mix = self._mix_of(job)
        if mix is False:
            return self._fail(job, "invalid_input", NOT_OUR_SOUND, paid=False, refund=True)
        now = self.clock()
        saved = self._save(job, state="submitted", model="ffmpeg", requestId=job["jobId"], _queue="r",
                           _submittedAt=now, _nextCheckAt=now + 3)
        if saved is None:
            return self._reload(job)
        try:
            self.stitch({"jobId": job["jobId"], "clips": clips, "outKey": f"ads/{job['jobId']}.mp4", "resultKey": f"ads/{job['jobId']}.json",
                         **({"mix": mix} if mix else {})})
        except Exception as e:
            log.exception("stitch invoke failed")
            return self._fail(saved, "provider_unavailable", f"Stitching could not start ({type(e).__name__}).",
                              retryable=True, paid=False, refund=True)
        return self._with_poll(saved)

    def _run_timeline(self, job: dict) -> dict:
        """Render ad from a timeline (features/make-and-edit.clan): the compiled plan as it came (clan-store
        compileTimeline), each clip's footage by its key, each text and the person's end card drawn here into
        PNGs at the film's shape (timeline_layers.py, typeset.py: no model sees the words or the logo), and
        stitch's timeline mode renders it, then the roll-up. Free and internal, like every stitch."""
        inp = job["_req"]["input"]
        plan = inp["timeline"]
        why = timeline_layers.plan_problem(plan)
        if why:
            return self._fail(job, "invalid_input", why, paid=False, refund=True)
        clips = []
        for c in plan["clips"]:
            key = self.blobs.key_for_url(c["asset"]["url"])
            if not key:
                return self._fail(job, "invalid_input", "A clip is not one of ours; upload it first.", paid=False, refund=True)
            clips.append({"key": key, **{k: c[k] for k in ("startS", "inS", "outS", "speed", "holdS", "fadeInS", "fadeOutS", "transitionIn")
                                         if c.get(k) is not None}})
        tracks = []
        for t in plan.get("tracks") or []:  # audio files under the film (features/pt-media-inputs.clan, part 3)
            key = self.blobs.key_for_url(t["asset"]["url"])
            if not key:
                return self._fail(job, "invalid_input", "A track is not one of ours; upload it first.", paid=False, refund=True)
            tracks.append({"key": key, **{k: t[k] for k in ("startS", "inS", "outS", "gainDb")}})
        mix = self._mix_of(job)  # the ad's sound (features/audio-studio.clan)
        if mix is False:
            return self._fail(job, "invalid_input", NOT_OUR_SOUND, paid=False, refund=True)
        if mix:  # a file that is a track and a layer of the mix plays once: as the mix has it
            layered = {layer["key"] for layer in mix["layers"]}
            tracks = [t for t in tracks if t["key"] not in layered]
        size = timeline_layers.film_size(inp.get("ratio"))
        texts, card = [], None
        try:
            for i, t in enumerate(plan.get("texts") or []):
                key = f"ads/{job['jobId']}/text{i}.png"
                self.blobs.put(key, timeline_layers.text_png(t, size), "image/png")
                texts.append({"key": key, **{k: t[k] for k in ("fromS", "toS", "fadeInS", "fadeOutS") if t.get(k) is not None}})
            if plan.get("endCard"):
                key = f"ads/{job['jobId']}/endcard.png"
                self.blobs.put(key, timeline_layers.end_card_png(plan["endCard"], size, self.blobs.fetch), "image/png")
                card = {"key": key, "s": plan["endCard"]["s"],
                        **({"transitionIn": plan["endCard"]["transitionIn"]} if plan["endCard"].get("transitionIn") else {})}
        except Exception as e:
            log.exception("timeline layers of %s failed", job["jobId"])
            return self._fail(job, "internal", f"Edie could not draw this film's words ({type(e).__name__}).",
                              retryable=True, paid=False, refund=True)
        now = self.clock()
        saved = self._save(job, state="submitted", model="ffmpeg", requestId=job["jobId"], _queue="r",
                           _submittedAt=now, _nextCheckAt=now + 3)
        if saved is None:
            return self._reload(job)
        # The film's size goes with it (UAT 2026-12-11, #61): stitch renders at the shape the words were drawn at, each
        # clip cropped to fill it. With no ratio stitch keeps the first clip's size, as before.
        event = {"jobId": job["jobId"], "mode": "timeline", "clips": clips, "texts": texts, **({"endCard": card} if card else {}),
                 **({"tracks": tracks} if tracks else {}), **({"size": list(size)} if inp.get("ratio") else {}),
                 **({"mix": mix} if mix else {}),
                 "lengthS": plan["lengthS"], "outKey": f"ads/{job['jobId']}.mp4", "resultKey": f"ads/{job['jobId']}.json"}
        try:
            self.stitch(event)
        except Exception as e:
            log.exception("timeline stitch invoke failed")
            return self._fail(saved, "provider_unavailable", f"Stitching could not start ({type(e).__name__}).",
                              retryable=True, paid=False, refund=True)
        return self._with_poll(saved)

    # ── sound (features/audio-studio.clan, features/audio-elevenlabs.clan) ───
    def _check_sound(self, cfg: dict, tenant: str, req: dict, pick: dict | None, allow: dict) -> tuple[dict, dict | None]:
        """A sound job before any quota or spend: (the request as it will run, the take already made for it or None).
        Refused here: words that are not the script's, a voice or a recording that is not the agency's, a length or a model
        the provider does not take. Said plainly when no sound provider is set up."""
        op, inp = req["op"], req["input"]
        why = audio.problem(op, inp)
        if why:
            raise ApiError("invalid_input", why)
        chain = self._chain(cfg, op, pick, allow, inp)
        if not chain:
            raise ApiError("capability_missing", audio.NOT_SET_UP)
        if inp.get("audio"):  # the one file sent on: the agency's, by our own address, whatever address came with it
            key = self._held_key(tenant, inp["audio"]["sha256"])
            if not key:
                raise ApiError("invalid_input", "This recording is not one of yours; upload it first.")
            inp = {**inp, "audio": {**inp["audio"], "url": self.blobs.public_url(key)}}
            req = {**req, "input": inp}
        for provider in chain:
            sheet = self.registry.sheet(provider)
            if provider != "mock":
                if inp.get("model") and inp["model"] not in op_models(sheet, op):
                    raise ApiError("invalid_input", f"{inp['model']} is not a model we can use here. Pick another.")
                if inp.get("voice") and not self._voice_on(tenant, inp["voice"]):
                    raise ApiError("invalid_input", "This voice is not one your agency has. Pick it from the list, or add it first.")
            model = self._run_model(provider, op, pick, inp, allow)
            spec = effective_sheet(sheet, op, model)["ops"][op]
            why = audio.length_problem(inp.get("durationS"), spec.get("minS"), spec.get("maxS"))
            limit = prompt_max(sheet, model)
            if limit and len(inp.get("performed") or inp.get("prompt") or "") > limit:
                why = f"These words are too long: {limit} characters at most."
            if why:
                raise ApiError("invalid_input", why)
        if op not in audio.TAKE_OPS or inp.get("again"):
            return req, None
        made = self.blobs.get_json(self._take_key(tenant, op, inp, chain[0], self._run_model(chain[0], op, pick, inp, allow)))
        return req, made if made and self._held_key(tenant, (made.get("output") or {}).get("sha256")) else None

    def _take_key(self, tenant: str, op: str, inp: dict, provider: str, model: str) -> str:
        spec = effective_sheet(self.registry.sheet(provider), op, model)["ops"][op]
        return audio.take_key(tenant, op, audio.provider_job(op, inp, provider, model), spec.get("format"))

    # ── a recording heard once (features/audio-inputs.clan; hearing.py) ──────
    def _check_hearing(self, cfg: dict, tenant: str, req: dict, allow: dict) -> tuple[dict, str | None]:
        """A read that hears, before any quota or spend: (the request as it will run, where what was heard is kept when
        the agency had this file heard with these names before, or None). Refused here: not an audio file, over an hour,
        not the agency's file, or no sound provider set up."""
        item = req["input"]["media"][0]
        why = hearing.problem(item)
        if why:
            raise ApiError("invalid_input", why)
        sha = item["asset"]["sha256"]
        key = self._held_key(tenant, sha)
        if not key:
            raise ApiError("invalid_input", "This recording is not one of yours; upload it first.")
        names = hearing.names_of(item["hear"])
        # by our own address, whatever address came with it, and with the names as they are sent
        item = {**item, "asset": {**item["asset"], "url": self.blobs.public_url(key)}, "hear": {"names": names}}
        req = {**req, "input": {**req["input"], "media": [item]}}
        kept = hearing.kept_key(tenant, sha, names)
        if self.blobs.exists(kept):
            return req, kept
        if not self._chain(cfg, "listen", None, allow):
            raise ApiError("capability_missing", audio.NOT_SET_UP)
        return req, None

    def _land_heard_before(self, job: dict) -> dict:
        kept = self.blobs.get_json(job["_heardKey"])
        if not kept:
            return self._fail(job, "internal", "What was heard before could not be read. Try again.", retryable=True, paid=False, refund=True)
        return self._finish(job, "completed", media={**kept["media"], "cached": True}, outputs=[], kind=kept.get("kind") or "generated",
                            provider=kept.get("provider"), model=kept.get("model"), paid=False)

    def _land_hearing(self, job: dict, st) -> dict:
        """A recording written down: Job.media.heard, kept for this agency so the same file and names are free next time."""
        item, tenant = job["_req"]["input"]["media"][0], job.get("_tenant")
        if st.credits is not None:
            job = {**job, "cost": {**job["cost"], "credits": st.credits}}
        names = hearing.names_of(item["hear"])
        seconds = float(st.facts.get("durationS") or item.get("durationS") or 0)
        kind = "mock" if job["provider"] == "mock" else "generated"
        try:
            media = {"kind": "audio", "durationS": round(seconds, 3), "stills": [], "heard": hearing.heard_of(st.facts, names, seconds)}
            errors = self.contracts.errors("relay-api.schema.json#/$defs/Job/properties/media", media)
            if errors:
                raise ValueError(errors[0])
        except Exception as e:
            log.exception("job %s: what was heard could not be read", job["jobId"])
            return self._fail(job, "internal", f"What was heard could not be written out ({type(e).__name__}). Try again.", retryable=True, refund=True)
        try:
            self.blobs.put(hearing.kept_key(tenant, item["asset"]["sha256"], names),
                           json.dumps({"media": media, "kind": kind, "provider": job["provider"], "model": job["model"]}, ensure_ascii=False).encode(),
                           "application/json")
        except Exception as e:  # it lands all the same; it is only not found again
            log.warning("job %s: what was heard could not be kept (%s)", job["jobId"], type(e).__name__)
        result = self._finish(job, "completed", media=media, outputs=[], kind=kind, confirmed=st.cost_usd)
        if st.credits is not None and result["state"] == "completed":
            self.ledger.took(tenant, job["provider"], st.credits)
        return result

    def _voice_on(self, tenant: str, voice: str) -> bool:
        """A voice the agency may use: one it has added, or a ready-made one its list has shown. Every agency shares one
        ElevenLabs account, so another agency's voice is refused here, never there."""
        if not audio.VOICE_ID.fullmatch(voice):
            return False
        ready = self.blobs.get_json(f"tenants/{tenant}/voices/ready.json") or {}
        return voice in (ready.get("ids") or []) or self.blobs.exists(f"tenants/{tenant}/voices/{voice}.json")

    def _land_reused(self, job: dict) -> dict:
        """The same sound was made before for this agency: that file, this cue, nothing paid."""
        made = job["_reuse"]
        sound = {**(made.get("sound") or {}), "cueId": job["_req"]["input"]["cueId"], "reused": True}
        return self._finish(job, "completed", outputs=[made["output"]], sound=sound, kind=made.get("kind") or "generated",
                            provider=made.get("provider"), model=made.get("model"), paid=False)

    def _land_sound(self, job: dict, outputs: list[dict], st) -> dict:
        """A finished sound job: the take with its word times, the word check, or the voices. What the provider took is
        recorded in its credits, and the take is noted so the same request finds it again."""
        op, inp, tenant, facts = job["op"], job["_req"]["input"], job.get("_tenant"), st.facts or {}
        kind = "mock" if job["provider"] == "mock" else "generated"
        if st.credits is not None:
            job = {**job, "cost": {**job["cost"], "credits": st.credits}}
        if op == "voices":
            result = self._finish(job, "completed", outputs=[], voices=self._voices_for(job, facts), kind=kind, confirmed=0.0)
        else:
            sound = {"cueId": inp["cueId"], **{k: facts[k] for k in ("wordTimes", "providerId", "heard") if facts.get(k)}}
            if op == "vo":
                sound["performed"] = inp["performed"]
            if op in ("vo", "revoice") and inp.get("seed") is not None:
                sound["seed"] = inp["seed"]
            if op == "listen":
                sound["check"] = audio.heard_check(inp["text"], facts.get("heard") or "")
            if outputs and op in audio.TAKE_OPS and tenant:
                note = {"output": outputs[0], "sound": {k: v for k, v in sound.items() if k != "cueId"}, "kind": kind,
                        "provider": job["provider"], "model": job["model"], "jobId": job["jobId"], "at": iso(self.clock())}
                try:
                    self.blobs.put(self._take_key(tenant, op, inp, job["provider"], job["model"]), json.dumps(note).encode(), "application/json")
                except Exception as e:  # the take is made all the same; it is only not found again
                    log.warning("job %s: the take could not be noted (%s)", job["jobId"], type(e).__name__)
            result = self._finish(job, "completed", outputs=outputs, sound=sound, kind=kind, confirmed=st.cost_usd)
        if st.credits is not None and result["state"] == "completed":
            self.ledger.took(tenant, job["provider"], st.credits)
        return result

    def _voices_for(self, job: dict, facts: dict) -> dict:
        """The voices as this agency sees them. The account is shared, so a voice that is neither ready-made nor added by
        this agency is left out; the ready-made ones seen are remembered as usable. from add: the voice is the agency's."""
        ask, base = job["_req"]["input"]["voices"], f"tenants/{job['_tenant']}/voices/"
        got = facts.get("voices") or {}
        items = got.get("items") or []
        if ask["from"] == "library":
            return {"items": items, "more": bool(got.get("more"))}
        if ask["from"] == "add":
            voice = str(facts.get("voiceId") or "")
            if not audio.VOICE_ID.fullmatch(voice):
                raise ValueError("no id for the added voice")
            self.blobs.put(f"{base}{voice}.json", json.dumps({"voiceId": voice, "source": "library", "from": ask["voiceId"], "name": ask["name"],
                           "createdBy": job["startedBy"], "createdAt": iso(self.clock())}).encode(), "application/json")
            return {"items": [{"id": voice, "name": ask["name"], "kind": "own"}]}
        ready = [v for v in items if v["kind"] == "ready"]
        known = set((self.blobs.get_json(f"{base}ready.json") or {}).get("ids") or [])
        if {v["id"] for v in ready} - known:
            self.blobs.put(f"{base}ready.json", json.dumps({"ids": sorted(known | {v["id"] for v in ready})}).encode(), "application/json")
        listed, mine = {v["id"]: v for v in items}, []
        narrowed = any(ask.get(k) for k in ("search", "gender", "age", "accent", "language", "useCase"))
        for entry in self.blobs.list_keys(base):
            voice = entry["key"][len(base):].removesuffix(".json")
            if voice == "ready" or not audio.VOICE_ID.fullmatch(voice) or (narrowed and voice not in listed):
                continue
            name = (self.blobs.get_json(entry["key"]) or {}).get("name") or "Voice"
            mine.append({**listed.get(voice, {"id": voice}), "name": name, "kind": "own"})
        own = {v["id"] for v in mine}
        return {"items": (mine + [v for v in ready if v["id"] not in own])[:200]}

    def _mix_of(self, job: dict) -> dict | bool | None:
        """The job's mix as stitch reads it; None when it has none; False when a sound in it is not the agency's."""
        mix = job["_req"]["input"].get("mix")
        if not mix:
            return None
        return audio.mix_event(mix, lambda asset: self._held_key(job.get("_tenant"), asset["sha256"])) or False

    def _run_audio_mix(self, job: dict) -> dict:
        """Every sound of an ad mixed to its loudness by stitch (stitch/mix.py): a WAV, an MP3 and, when asked, the stems.
        It has the stitch Lambda's whole time, as a film's render does."""
        if self.stitch is None:
            return self._fail(job, "provider_unavailable", "Mixing is not available here.", paid=False, refund=True)
        inp, base = job["_req"]["input"], f"ads/{job['jobId']}"
        mix = self._mix_of(job)
        if mix is False:
            return self._fail(job, "invalid_input", NOT_OUR_SOUND, paid=False, refund=True)
        now = self.clock()
        saved = self._save(job, state="submitted", model="ffmpeg", requestId=job["jobId"], _queue="r",
                           _submittedAt=now, _nextCheckAt=now + 2)
        if saved is None:
            return self._reload(job)
        event = {"jobId": job["jobId"], "mode": "audio", "mix": mix, "outKey": f"{base}.wav", "mp3Key": f"{base}.mp3", "resultKey": f"{base}.json",
                 **({"lengthS": inp["lengthS"]} if inp.get("lengthS") is not None else {}), **({"stems": True} if inp.get("stems") else {})}
        try:
            self.stitch(event)
        except Exception as e:
            log.exception("audio mix invoke failed")
            return self._fail(saved, "provider_unavailable", f"The mix could not start ({type(e).__name__}).",
                              retryable=True, paid=False, refund=True)
        return self._with_poll(saved)

    def _mixed(self, result: dict) -> dict:
        """What an audio_mix lands (Job.mix) from stitch's result. Raises when it is not on the contract."""
        seconds = result.get("durationS")

        def out(f: dict, mime: str) -> dict:
            return {"sha256": f["sha256"], "url": self.blobs.public_url(f["key"]), "mime": mime, "bytes": f["bytes"],
                    **({"durationS": seconds} if seconds is not None else {})}
        mix = {"wav": out(result["wav"], "audio/wav"), "mp3": out(result["mp3"], "audio/mpeg"), "report": result["report"]}
        if result.get("stems"):
            mix["stems"] = {k: out(f, "audio/wav") for k, f in result["stems"].items()}
        errors = self.contracts.errors("relay-api.schema.json#/$defs/Job/properties/mix", mix)
        if errors:
            raise ValueError(errors[0])
        return mix

    def _run_sound_step(self, job: dict) -> dict:
        """The sound director (sounddirector.py): a sound plan, three readings of a line, or a review of the mix from its
        numbers. No provider; Claude's cost is booked on the job. It never makes a sound, adds a voice or spends on one."""
        saved = self._save(job, state="submitting", _queue="r")
        if saved is None:
            return self._reload(job)
        op, start = saved["op"], self.clock()
        director = sounddirector.make(self.director)
        self._use_director_config(self.director)
        room = self._room()
        field = sounddirector.FIELD[op]
        try:
            out = director.run(op, {**saved["_req"], "jobId": saved["jobId"]}, effort=self._effort(op),
                               room_s=ROOM_S if room is None else room)
            errors = self.contracts.errors(f"relay-api.schema.json#/$defs/Job/properties/{field}", out[field])
            if errors:
                raise sounddirector.NoAnswer(f"off the contract: {errors[0]}", out.get("_usage"))
        except Exception as e:
            log.warning("sound step %s of %s failed: %s: %s", op, saved["jobId"], type(e).__name__, str(e)[:300])
            self._agent_spend(saved, getattr(e, "usage", None), director.model)  # what the calls spent
            return self._fail(saved, "internal", sounddirector.FAILED[op], retryable=True, paid=False, refund=True)
        latency, usage = int((self.clock() - start) * 1000), out.get("_usage")
        self._agent_spend(saved, usage, director.model)
        version = sounddirector.VERSION[op]
        jobtrace.trace("director", saved["jobId"], op=op, model=director.model, promptVersion=version, latencyMs=latency, usage=usage)
        block = {"model": director.model, "promptVersion": version, "output": {}, "rationale": out.get("rationale") or "", "latencyMs": latency}
        return self._finish(saved, "completed", director=block, outputs=[], kind="generated", paid=False, **{field: out[field]})

    # ── polling ─────────────────────────────────────────────────────────────
    def advance(self, job: dict) -> dict:
        cfg = self.config()
        now = self.clock()
        REQUEST_T0.set(now)  # a queued job dispatched here has this request's room
        state = job["state"]
        if state in TERMINAL or state == "needs_input":  # an ask waits for a person, never for a clock
            return self._with_poll(job)
        if state == "queued":  # waiting since it was made, or since it fell back to the floor
            if now - job.get("_queuedAt", parse_iso(job["createdAt"])) > self._queue_timeout_s(cfg, job):
                message = "Waited too long for a free slot. Try again."
                if job.get("_notBefore") and job.get("_lastError"):  # waiting on a busy provider: say which, and why
                    busy, _, detail = job["_lastError"].partition(": ")
                    message = f"{PROVIDER_NAMES.get(busy, busy)} could not take it in time ({detail}). Try again."
                    if job.get("fallbackReason"):
                        message = f"{job['fallbackReason']} {message}"
                return self._fail(job, "timeout", message, retryable=True, paid=False, refund=True)
            return self._dispatch(job, cfg)
        if state == "submitting":
            if now - parse_iso(job["updatedAt"]) > SUBMITTING_STALE_S:
                return self._fall_back(job, cfg, "uncertain", "The submit never came back; it will not be sent again.",
                                       may_charge=True)
            return self._with_poll(job)
        if state == "fetching" and job.get("_leaseUntil", 0) > now:
            return self._with_poll(job)
        # submitted, or fetching with an expired lease
        if job["op"] in ("stitch", "audio_mix") or (job["op"] == "cutdown" and job.get("_free")):
            return self._advance_stitch(job, cfg, now)
        if job["op"] == "clip_patch" and job.get("_stage") in ("cut", "splice"):
            return self._advance_patch(job, cfg, now)
        if job["op"] == "clip" and job.get("_stage") == "media_cut":
            return self._advance_media_cuts(job, cfg, now)
        if job["op"] == "clip" and job.get("_stage") in ("stills", "take_cuts", "land"):
            return self._advance_connected(job, cfg, now)
        if job["op"] == "read" and job.get("_stage") in ("stills", "look"):
            return self._advance_media_read(job, now)
        if now - job.get("_submittedAt", now) > self._timeout_s(cfg, job):
            # Past its time, but the provider may have finished it while nobody polled (the local relay
            # was down: features/relay-durable-jobs.clan). Ask once: a finished task lands, paid for.
            late = self._late_result(job)
            if late is not None:
                return self._fetch(job, late, now)
            try:
                self._adapter(job).cancel(job["requestId"])
            except Exception:
                log.exception("cancel after timeout failed")
            # Never seen running (it sat in the provider's queue, THROTTLED at Runway): nothing was made, so
            # neither the spend nor the person's quota is kept for it (2026-10-09).
            never_ran = {} if job.get("_ran") else {"paid": False, "refund": True}
            return self._fall_back(job, cfg, "timeout", "The provider took too long. Try again.", retryable=True,
                                   **never_ran)
        if state == "submitted" and now < job.get("_nextCheckAt", 0):
            return self._with_poll(job)
        adapter = self._adapter(job)
        if adapter is None:  # its adapter is gone from this relay: wait for one that has it
            return self._with_poll(job)
        sheet = self._sheet(job) or {}
        min_poll = (sheet.get("results") or {}).get("minPollS", 1)
        try:
            st = adapter.status(job["requestId"])
        except Exception:
            log.exception("status from %s raised", job["provider"])
            saved = self._save(job, _nextCheckAt=now + min_poll)
            return self._with_poll(saved or job)
        if st.state in ("queued", "running"):
            saved = self._save(job, state="submitted", queuePosition=st.queue_position, _nextCheckAt=now + min_poll,
                               _ran=bool(job.get("_ran")) or st.state == "running")
            return self._with_poll(saved or job)
        if self._runs_as(job) in audio.PROVIDER_OPS and st.state in ("failed", "moderated", "cancelled"):
            # The worker knows whether ElevenLabs may have billed it: cost 0 when it refused or never ran.
            free = {"paid": False, "refund": True} if st.cost_usd == 0 else {"refund": st.source != "input"}
            if st.state == "cancelled":
                return self._finish(job, "cancelled", **free)
            return self._fail(job, st.error_code if st.error_code in STATUS_ERRORS else "provider_failed",
                              st.error_message or "This sound could not be made.", retryable=bool(st.retryable),
                              provider_code=st.provider_code, **free)
        if st.state == "moderated":
            if job["op"] == "clip" and soften.text_refusal(st.provider_code, st.error_message):
                # Runway takes the task, then its text check refuses it on the next status (2026-10-19): the same
                # as a refusal at submit, so once more, plainer; a second refusal fails as twice refused.
                again = self._resend_plainer(job, adapter, sheet, st, now, min_poll)
                if again is not None:
                    return again
            return self._fail(job, "moderated", st.error_message or "The provider refused this content.",
                              provider_code=st.provider_code)
        if st.state == "cancelled":
            return self._finish(job, "cancelled")
        if st.state == "failed":
            code = st.error_code if st.error_code in STATUS_ERRORS else "provider_failed"
            # The adapter knows whether trying again can help (INTERNAL.BAD_OUTPUT cannot); it said
            # "retryable" regardless before. The provider's or our failure gives the quota back; the
            # spend stays reserved, since the provider may have billed it (2026-10-09).
            retryable = st.retryable if st.retryable is not None else code != "moderated"
            theirs = st.source != "input" and code not in ("moderated", "invalid_input")
            return self._fall_back(job, cfg, code, st.error_message or "The provider could not make this.",
                                   retryable=retryable, provider_code=st.provider_code, refund=theirs)
        return self._fetch(job, st, now)

    def _late_result(self, job: dict):
        """The provider's finished task for a job past its time, else None (still running, failed, or
        the provider could not say)."""
        adapter = self._adapter(job) if job.get("requestId") else None
        if adapter is None:
            return None
        try:
            st = adapter.status(job["requestId"])
        except Exception:
            log.exception("status from %s raised", job["provider"])
            return None
        return st if st.state == "succeeded" and (st.outputs or st.facts) else None

    def _fetch(self, job: dict, st, now: float) -> dict:
        if job["op"] == "delayer":  # every layer copied and normalised, resumable across polls (features/delayering.clan)
            return self._fetch_layers(job, st, now)
        claimed = self._save(job, state="fetching", _leaseUntil=now + FETCH_LEASE_S)
        if claimed is None:
            return self._reload(job)
        self._stage(job, "provider_done", since=job.get("_submittedAt"), taskId=job.get("requestId"),
                    attempt=(job.get("_fetchErrors") or 0) + 1, costUsd=st.cost_usd, outputs=len(st.outputs or []))
        try:
            outputs = []
            for o in st.outputs:
                kept = self.blobs.key_for_url(o["url"]) if job["op"] in audio.PROVIDER_OPS else None
                if kept and re.fullmatch(r"out/sha256:[0-9a-f]{64}", kept):  # the sound worker put it there under its own hash
                    outputs.append({"sha256": kept[4:], **{k: o[k] for k in ("url", "mime", "bytes", "durationS") if o.get(k) is not None}})
                    if job.get("_tenant"):
                        self.store.hold(job["_tenant"], kept[4:])
                    continue
                data = self.blobs.fetch(o["url"])
                sha = "sha256:" + hashlib.sha256(data).hexdigest()
                mime = o.get("mime") or "application/octet-stream"
                key = f"out/{sha}"
                if not self.blobs.exists(key):
                    self.blobs.put(key, data, mime)
                if job.get("_tenant"):  # made for this agency: it may be told these bytes exist
                    self.store.hold(job["_tenant"], sha)
                out = {"sha256": sha, "url": self.blobs.public_url(key), "mime": mime, "bytes": len(data)}
                for k in ("w", "h", "durationS"):
                    if o.get(k) is not None:
                        out[k] = o[k]
                if mime.startswith("video/") and out.get("durationS") is None:
                    seconds = mp4.duration_s(data)  # the file's own length, never the plan's (F4)
                    if seconds:
                        out["durationS"] = seconds
                if mime.startswith("audio/") and out.get("durationS") is None:
                    seconds = audio.length_s(data)
                    if seconds:
                        out["durationS"] = seconds
                if mime.startswith("image/"):
                    out = self._true_shape(out, data, job.get("_aspect"))
                outputs.append(out)
            if not outputs and not (self._runs_as(job) in ("listen", "voices") and st.facts):
                raise ValueError("the provider reported success with no outputs")
        except Exception as e:
            log.exception("copying outputs of %s failed", job["jobId"])
            self._stage(job, "fetch_failed", since=now, taskId=job.get("requestId"), error=type(e).__name__,
                        message=jobtrace.clip(str(e), 500))
            attempts = claimed.get("_fetchErrors", 0) + 1
            if attempts >= MAX_FETCH_ATTEMPTS:
                return self._fail(claimed, "provider_failed", f"Could not copy the result ({type(e).__name__}).",
                                  retryable=True)
            back = self._save(claimed, state="submitted", _fetchErrors=attempts, _nextCheckAt=now + 2)
            return self._with_poll(back or claimed)
        claimed["_fetchedAt"] = self.clock()  # kept by the next save, for landed's ms (a take's cuts land later)
        self._stage(claimed, "fetched", since=now, taskId=job.get("requestId"), outputs=len(outputs),
                    bytes=sum(o.get("bytes") or 0 for o in outputs))
        if job["op"] in audio.PROVIDER_OPS:
            return self._land_sound(claimed, outputs, st)
        if self._runs_as(job) == "listen":
            return self._land_hearing(claimed, st)
        if job["op"] == "clip_patch":  # the model's window, spliced back into the take before it lands
            return self._run_splice(claimed, outputs[0], st.cost_usd)
        if job["op"] == "resize":  # cropped to the exact shape, scaled to the preview, the type drawn
            return self._land_resize(claimed, outputs[0], st.cost_usd)
        if job["op"] == "upscale" and (job["_req"].get("input") or {}).get("delivery"):
            return self._land_delivery(claimed, outputs[0], st.cost_usd)
        if job["op"] == "clip" and connected.mode_of(job["_req"]["input"]) in connected.TAKE_MODES:
            return self._run_take_cuts(claimed, outputs, st.cost_usd)  # where the take cut, before it lands
        if job["op"] == "clip" and self._land_target(job):
            return self._run_land(claimed, outputs, st.cost_usd)  # where it reached its last frame, before it lands
        kind = "mock" if job["provider"] == "mock" else "generated"
        return self._finish(claimed, "completed", outputs=outputs, kind=kind, confirmed=st.cost_usd)

    def _true_shape(self, out: dict, data: bytes, aspect: dict | None) -> dict:
        """An image output measured, and centre-cropped to the job's shape when the provider's size
        differs (frame-aspect): the cropped PNG is the output, with croppedFrom the size it was cut
        from; the original stays under its own out/<sha>."""
        size = measure(data)
        if size:
            out["w"], out["h"] = size
        if not aspect:
            return out
        cropped = crop_png(data, (aspect["w"], aspect["h"]))
        if cropped is None:
            return out
        png, (w, h), (ow, oh) = cropped
        sha = "sha256:" + hashlib.sha256(png).hexdigest()
        key = f"out/{sha}"
        if not self.blobs.exists(key):
            self.blobs.put(key, png, "image/png")
        return {"sha256": sha, "url": self.blobs.public_url(key), "mime": "image/png", "bytes": len(png),
                "w": w, "h": h, "croppedFrom": {"w": ow, "h": oh}}

    def _advance_stitch(self, job: dict, cfg: dict, now: float) -> dict:
        # A cutdown's render sits under ads/ like the ad's and a patch's (served at /ads/ and by the CDN as they are).
        base = f"ads/cuts/{job['jobId']}" if job["op"] == "cutdown" else f"ads/{job['jobId']}"
        result = self.blobs.get_json(f"{base}.json")
        # A render that failed, timed out or was cancelled made no ad: the day's render comes back (refund).
        # No result by the stitch Lambda's limit and a little after: it was stopped before it could write one.
        if result is None:
            if now - job.get("_submittedAt", now) > self.stitch_timeout_s + STITCH_REPORT_S:
                if job["op"] == "audio_mix":
                    return self._fail(job, "timeout", "The mix took too long and was stopped. Try again.", retryable=True, paid=False, refund=True)
                minutes = max(1, round(self.stitch_timeout_s / 60))
                return self._fail(job, "timeout", f"Stitching ran past its {minutes} minutes and was stopped. Try again.",
                                  retryable=True, paid=False, refund=True)
            return self._with_poll(job)
        if not result.get("ok"):
            if result.get("code") == "bad_layer":  # a sound of the mix it cannot read or place: the same again fails the same
                return self._fail(job, "invalid_input", result.get("error", "A sound in the mix could not be read.")[:300],
                                  provider_code=f"bad_layer:{result.get('layer') or ''}"[:80], paid=False, refund=True)
            if result.get("code") == STITCH_BAD_CLIP:  # a clip it cannot read: render again fails the same way
                return self._fail(job, "invalid_input", result.get("error", "A clip could not be read.")[:300],
                                  paid=False, refund=True)
            return self._fail(job, "provider_failed", result.get("error", "Stitching failed.")[:300],
                              retryable=True, paid=False, refund=True)
        if result.get("report"):  # the detail is for the log only
            log.info(json.dumps({"kind": "sound_mix", "jobId": job["jobId"], "detail": result.get("detail")}, default=str)[:4000])
        if job["op"] == "audio_mix":
            try:
                mix = self._mixed(result)
            except (KeyError, TypeError, ValueError) as e:
                log.error("audio mix %s: stitch's answer is off the contract: %s", job["jobId"], str(e)[:300])
                return self._fail(job, "internal", "The mix came back in a way we could not read. Try again.", retryable=True, paid=False, refund=True)
            return self._finish(job, "completed", outputs=[mix["wav"], mix["mp3"]], mix=mix, kind="generated", paid=False)
        mixed = {}
        if result.get("report"):
            errors = self.contracts.errors("relay-api.schema.json#/$defs/SoundReport", result["report"])
            if errors:  # the film is made: it lands without the numbers
                log.error("stitch %s: the sound report is off the contract: %s", job["jobId"], errors[0])
            else:
                mixed = {"mix": {"report": result["report"]}}
        out = {"sha256": result["sha256"], "url": self.blobs.public_url(f"{base}.mp4"),
               "mime": "video/mp4", "bytes": result["bytes"]}
        for k in ("w", "h", "durationS"):
            if result.get(k) is not None:
                out[k] = result[k]
        if result.get("seams"):  # Jude's seam scores (connected-video phase 1): logged only, until tuned
            log.info(json.dumps({"kind": "stitch_seams", "jobId": job["jobId"], "seams": result["seams"]}))
        return self._finish(job, "completed", outputs=[out], kind="generated", paid=False, **mixed)

    def _cancel_waiting(self, job: dict, **changes) -> dict:
        """A job waiting for a person, cancelled: it held nothing but the day's quota, which comes back."""
        out = self._finish(job, "cancelled", paid=False, **changes)
        if out["state"] == "cancelled" and job.get("_counted"):
            self.store.incr(f"{job['participantId']}#{job['_day']}", job["quotaClass"], -1)
        return out

    def cancel(self, job: dict) -> dict:
        state = job["state"]
        if state == "queued":
            return self._finish(job, "cancelled", paid=False, refund=True)
        if state == "needs_input":  # holds nothing but the day's quota, which comes back
            return self._cancel_waiting(job)
        if state == "submitted" and job["op"] == "clip_patch" and job.get("_stage") == "cut":
            return self._finish(job, "cancelled", paid=False, refund=True)  # only our own cut ran: nothing to pay
        if state == "submitted" and job["op"] == "clip_patch" and job.get("_stage") == "splice":
            return self._finish(job, "cancelled", confirmed=job.get("_confirmed"))  # the model's work is done and billed
        if state == "submitted" and job["op"] == "clip" and job.get("_stage") in ("stills", "media_cut"):
            return self._finish(job, "cancelled", paid=False, refund=True)  # only our own cut ran: nothing to pay
        if state == "submitted" and job["op"] == "read" and job.get("_stage") in ("stills", "look"):
            return self._finish(job, "cancelled", paid=False, refund=True)  # a media read: our own cut and Claude's look
        if state == "submitted" and job["op"] == "clip" and job.get("_stage") in ("take_cuts", "land"):
            return self._finish(job, "cancelled", confirmed=job.get("_confirmed"))  # the take is made and billed
        if state in ("submitted", "uncertain"):
            if job["op"] in ("stitch", "audio_mix"):  # our own Lambda, no provider bill: the render comes back
                return self._finish(job, "cancelled", paid=False, refund=True)
            # Uncertain: no answer in time, so the provider may have it. Stop waiting: cancel it there
            # if we know its id, and never send it again (2026-10-09: a 30 s upload left a job
            # "Checking…" with no way out).
            if job.get("provider") and job.get("requestId"):
                try:
                    self._adapter(job).cancel(job["requestId"])
                    if self._runs_as(job) in audio.PROVIDER_OPS and self._adapter(job).status(job["requestId"]).state == "queued":
                        # The worker had not started it, and with the cancel written it never will: nothing is paid.
                        return self._finish(job, "cancelled", paid=False, refund=True)
                except Exception:
                    log.exception("provider cancel failed")
            return self._finish(job, "cancelled")
        return self._with_poll(job)  # final, or mid-submit / mid-copy: let it land

    # ── the scheduled sweep ─────────────────────────────────────────────────
    def sweep(self, limit: int = 50) -> int:
        """Advance jobs nobody is polling (closed tabs), so slots and quotas come back."""
        n = 0
        for queue in ("r", "q"):
            for job in self.store.list_active(queue):
                if n >= limit:
                    return n
                try:
                    self.advance(job)
                except Exception:
                    log.exception("sweep of %s failed", job["jobId"])
                n += 1
        return n
