"""The Set agent's planner (features/set-plan-relay.clan; Set PLAN D6, integration-plan §5): op `set_plan`. Claude
proposes changes to a 3D set, one step of one round per job, and the relay answers a settled proposal.

The interface (service.Relay._run_set_plan calls it):

    planner.plan(req, fetch=None, *, room_s=None)
        -> {"proposal": {base_version, set, add, remove, why?, site?, scale?, phases?, cameras?}, "words": str, "dropped": [str],
            "_model": str, "_effort": str | None, "_usage": dict | None, "_latencyMs": int, "_received": dict}

`_received` (received()) is what the call got, as counts, roles, parts and kinds only: the relay's director trace logs
it, so the job's CloudWatch lines show what the Set agent read (never a word the person wrote, a name or a picture).

`req["input"]["setPlan"]` is {step, base_version, plan, issues?, words?, views?, refs?} (relay-api JobInput.setPlan).
A whole site from a brief is laid out in three steps, each its own job and its own call, so each fits the relay
Lambda's room (integration-plan §9 risk 7; UAT 2026-12-07, when one size plan call ran past it): `site` (the paths and
the fences), `units` (the structures and the generators that place them), `people` (crowds, queues, seating, trees and
the dressing: flags, banners, signs). `change` is a person's ask or a fix of an existing set. The browser applies each
proposal with the engine (applyProposalAsync), compiles, checks and renders, and sends the next round with the issues,
at most 3 rounds a step (set-agent). A round that carries issues is a fix round.

The relay checks shape only and never compiles (PLAN D6): one compiler (set-engine, TypeScript) and one place for pin
safety. settle() clamps Claude's answer to what the set can take, from the generated contracts (set-plan.schema.json
and set-kit.json, PLAN D5, so the relay and the engine cannot drift): a change to a field the item's kind does not have
or to a value its schema refuses, an id outside the item-id pattern, an unknown kind, a kind the step does not add, a
change to a pinned item's placement (pinned true leaves only its look; a list of locks leaves the rest) and the removal
of a pinned item are dropped, and said in the words. The engine refuses the same again in the browser (B4).

Claude sees the whole kit in its system prompt (set_plan.v1 then the kit, generated from set-kit.json, so the prompt is
the same on every call and cached), and the set (its site, items and cameras), the step, the issues, the person's words,
the marked views, the linked pictures (each with its role and name), the brief's spine (opReads.set_plan: every
mandatory and don't whole, the proposition, open questions and scope, then insight, audience, feel, tone, format and the
brief's named pictures as words) and the context (notes, brand rules, the brand's palette, imagery and documents) in its
input. The answer is {proposal, words}; the relay sets base_version
itself (the version the browser sent). One try within the request's room: the port's own timeout is what is left of it,
and the port's second attempt (an answer that does not match the schema) gets only what is left after the first.

Model and effort per step (owner O12, 2026-12-19): Opus 5.5 at medium for a layout, lower (low) for a fix round, unless
config.json's director block names others (setPlanModel; efforts.set_plan, efforts.set_fix). What each call spent is
booked per round on the job (agent_cost.py through Relay._agent_spend).

`PassthroughPlanner` (no model: the local relay, the offline e2e) answers from the contracts' example festival
(examples/set-plan.festival-v2.json and set-proposal.festival-v2.json): a layout step adds the festival's items of that
step's kinds, a change answers the example proposal when the set has its items. With Claude off for the agency or
flags.set off, the relay refuses the job before it is queued (not_allowed, flag_off), so nothing is spent.

Schema mode: the proposal's maps (set: {id: {field: value}}) are open objects, which no structured-output grammar
takes (every object must close with additionalProperties false), so this purpose's schema always goes in the prompt
(call_port: the port's routes say schema "prompt" for set_plan, whatever the routes file says; director/model_routes.py
is a copy of the middleware's and stays as it is) and the answer is validated against output_schema(), then settled.
"""

from __future__ import annotations

import base64
import copy
import io
import json
import math
import re
import time
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

import brief as briefs
import job_context
import pictures as linked_pictures
from contracts_dir import contracts_dir

PROMPT_VERSION = "set_plan.v1"
PURPOSE = "set_plan"
PROMPTS = Path(__file__).parent / "prompts"
_COMMENT = re.compile(r"\A\s*<!--.*?-->\s*", re.S)

STEPS = ("site", "units", "people", "change")
LAYOUT_STEPS = ("site", "units", "people")
# What each layout step may add (a change may add any kind). Every kind of the kit is in exactly one layout step
# (tests/test_set_plan.py checks it against set-kit.json).
STEP_KINDS = {
    "site": ("path", "fence", "area", "existing", "keep_out"),
    "units": ("stage", "arch", "wheel", "stall", "shop", "toilet_block", "tent", "led_wall", "deck", "prop", "ride",
              "line_array", "giant_can", "stall_grid", "shop_row", "stall_row", "row", "bridge", "truss", "portal",
              "generator", "water_point"),
    "people": ("crowd_zone", "queue", "walk", "seated", "table_rule", "tree_scatter", "bunting", "banner_row",
               "pole_row", "banner", "sign"),
}
STEP_WORDS = {"site": "the paths and the fences, and the ground as it is (areas, existing buildings, keep-outs)", "units": "the structures and the rows that place them",
              "people": "the crowds, queues, seating, trees and dressing", "change": "the change asked for"}

# The model and effort (owner O12, 2026-12-19): Opus 5.5 at medium for a layout, low for a fix round, unless config.json's
# director block names others (setPlanModel; efforts.set_plan and efforts.set_fix).
PLAN_MODEL = "eu.anthropic.claude-opus-5-5"
LAYOUT_EFFORT = "medium"
FIX_EFFORT = "low"
EFFORTS = ("low", "medium", "high", "xhigh", "max")


@dataclass(frozen=True)
class Cap:
    """What one call may take. Past `soft` the web makes the next part of that kind smaller; at `hard` the call is cut
    and the web splits the part (web src/set/needs/limits.ts). Tokens are the whole answer, thinking included."""
    soft_s: float
    hard_s: float
    soft_tokens: int
    hard_tokens: int


# Measured on UAT 2026-12-22: about 100 tokens a second; calls of 53 to 66 s, three cut off at 6,000 tokens.
CAPS = {
    "fix": Cap(20, 40, 1500, 3000),        # a fix round of a staged build: a few gaps, with numbers
    "list": Cap(40, 60, 3500, 5000),       # merge and check: ids and short sentences
    "words": Cap(40, 60, 3500, 5000),      # reading words, or pictures that are not drawings
    "drawing": Cap(70, 100, 5000, 8000),   # reading a drawing or a PDF: every place on it is counted
    "build": Cap(60, 105, 5500, 9000),     # building a stage, and the Set agent's own asks; 105 s fits a 120 s Lambda
}
MAX_TOKENS = CAPS["build"].hard_tokens
TOKENS_A_S = 90       # under the 100 measured, so an answer is cut by its length, with its cost known, before the clock
START_S = 4.0         # before the first token: the request, its pictures
MIN_TOKENS = 400      # with room for less than this, no call is made: it would be paid for and say nothing
PIXELS_A_TOKEN = 750  # a picture's tokens: its pixels over this
PICTURE_TOKENS = 5000  # a picture whose size cannot be told: the most one counts for
PAGE_TOKENS = 5000    # a page of a PDF: its picture and its words
CHARS_A_TOKEN = 3     # fewer than the usual 3.5 to 4, so an estimate is never short
ROOM_S = 52.0         # the room with no request room given (the local server, the tests): the 60 s Lambda's
SETTLE_S = 3.0        # kept back from the room for the relay to settle, book and save
MIN_CALL_S = 5.0
# What one call may carry and answer (inputs capped like sizeplan's PICTURES_MAX, integration-plan §5).
ISSUES_MAX = 40       # the last compile's issues, errors first
PICTURES_MAX = 8      # linked pictures (refs) by role: the web sends those that matter to the ask or the stage first
PICTURE_PX = 768
VIEWS_MAX = 4         # marked views of the set (ids drawn on them), uploaded first
VIEW_PX = 768
CAMERAS_MAX = 24      # the set's cameras as read (the camera-clearance check keeps their view clear)
CAMERA_FIELDS = ("name", "pos", "look", "fov", "aspect", "plan", "at", "half", "attach", "note", "phase")
CAMERA_NOTE = 300     # a shot's note as read
CAMERAS_ADD_MAX = 24  # cameras one answer may add, and may change or remove
MOVES_MAX = 12        # the set's camera moves as read (features/set-phases-more.clan), each at most MOVE_KEYS_READ keys
MOVE_KEYS_READ = 24
PICTURES_BUDGET_S = 6.0
ASK_MAX = 2000        # the person's words as read
PLAN_CHARS_MAX = 300_000  # the set as sent (1,000 items at most: set-plan.schema.json items maxProperties)
ADD_MAX = 60          # items one answer may add (a step of a festival is a few dozen)
SET_MAX = 60
REMOVE_MAX = 60
ANSWER_MAX = 2000     # what the model may write as its words; the relay keeps WORDS_MAX
WORDS_MAX = 1200
NOTE_NAMES = 3        # dropped changes named in the words, then "and N more"
DROPPED_MAX = 20      # dropped changes the job's result carries (relay-api Job.setPlan.dropped)
DROPPED_CHARS = 300
REFUSED = "The Set agent could not answer"


# ── the contracts ────────────────────────────────────────────────────────────
@lru_cache(maxsize=1)
def plan_schema() -> dict:
    """contracts/set-plan.schema.json (generated from set-engine/src/plan/schema.ts)."""
    return json.loads((contracts_dir() / "set-plan.schema.json").read_text())


@lru_cache(maxsize=1)
def kit() -> dict:
    """contracts/set-kit.json (generated with it): kinds, fields, pins, limits."""
    return json.loads((contracts_dir() / "set-kit.json").read_text())


def defs() -> dict:
    return plan_schema()["$defs"]


def kinds() -> tuple[str, ...]:
    return tuple(defs()["kind"]["enum"])


@lru_cache(maxsize=1)
def change_fields() -> frozenset[str]:
    """The fields any change may name ($defs.change), less those no proposal changes (kit proposal.notSettable)."""
    names = set(defs()["change"]["propertyNames"]["enum"])
    return frozenset(names - set(kit()["proposal"]["notSettable"]))


@lru_cache(maxsize=1)
def _patterns() -> tuple[re.Pattern, re.Pattern]:
    ids = kit()["ids"]
    return re.compile(defs()["itemId"]["pattern"]), re.compile(ids["reserved"])


def good_id(value) -> bool:
    """An item id the set can key (the patch path's characters), never one the engine keeps for unnamed pins."""
    item, reserved = _patterns()
    return isinstance(value, str) and bool(item.fullmatch(value)) and not reserved.fullmatch(value)


def _kind_def(kind: str) -> dict:
    """An item kind's definition. A kind that takes another's fields is only a $ref to it (kind.sign is kind.banner,
    kind.stall_row is kind.shop_row): followed, so a sign takes a banner's fields (UAT 2026-12-21: every move of a
    sign was dropped as `at` not being a field a sign takes)."""
    d = defs().get(f"kind.{kind}") or {}
    for _ in range(4):
        ref = d.get("$ref", "")
        if not ref.startswith("#/$defs/") or d.get("properties") or d.get("allOf"):
            break
        d = defs().get(ref.rsplit("/", 1)[1]) or {}
    return d


@lru_cache(maxsize=64)
def kind_fields(kind: str) -> frozenset[str]:
    """The fields an item of `kind` has: its own, and those of the shared blocks it takes (meta, place)."""
    d = _kind_def(kind)
    names = set((d.get("properties") or {}).keys())
    for part in d.get("allOf") or []:
        ref = part.get("$ref", "")
        if ref.startswith("#/$defs/"):
            names |= set((defs().get(ref.rsplit("/", 1)[1]) or {}).get("properties", {}).keys())
    return frozenset(names)


@lru_cache(maxsize=64)
def needed_fields(kind: str) -> frozenset[str]:
    """The fields an item of `kind` needs (kit needs: every `all`, and each field of an `any`): a change never takes
    one out."""
    out: set[str] = set()
    for need in (kit()["kinds"].get(kind) or {}).get("needs") or []:
        out |= set(need.get("all") or [])
        for alt in need.get("any") or []:
            out |= set(alt)
    return frozenset(out)


@lru_cache(maxsize=1024)
def _field_validator(kind: str, field: str):
    from jsonschema import Draft202012Validator
    d = _kind_def(kind)
    sub = (d.get("properties") or {}).get(field)
    if sub is None:
        for part in d.get("allOf") or []:
            ref = part.get("$ref", "")
            if ref.startswith("#/$defs/"):
                sub = ((defs().get(ref.rsplit("/", 1)[1]) or {}).get("properties") or {}).get(field)
                if sub is not None:
                    break
    if sub is None:
        return None
    return Draft202012Validator({**sub, "$defs": defs()})


@lru_cache(maxsize=4)
def _def_validator(name: str):
    from jsonschema import Draft202012Validator
    return Draft202012Validator({"$ref": f"#/$defs/{name}", "$defs": defs()})


def value_ok(kind: str, field: str, value) -> bool:
    """`value` is one the schema takes for `field` of an item of `kind`."""
    v = _field_validator(kind, field)
    return v is not None and v.is_valid(value)


def _why_value(kind: str, field: str, value) -> str:
    """Why `value` is not one `field` of a `kind` takes, in a few words (the schema's first complaint)."""
    v = _field_validator(kind, field)
    errs = sorted(v.iter_errors(value), key=lambda e: len(list(e.absolute_path))) if v is not None else []
    return f"a value a {kind} can't take: {errs[0].message[:120]}" if errs else f"a value a {kind} can't take"


def item_errors(item: dict) -> list[str]:
    """Why an added item is not one the set can take ($defs.newItem), at most three reasons."""
    out = []
    for e in sorted(_def_validator("newItem").iter_errors(item), key=lambda e: list(e.absolute_path))[:3]:
        where = "/".join(map(str, e.absolute_path)) or "item"
        out.append(f"{where}: {e.message[:160]}")
    return out


def proposal_errors(proposal: dict) -> list[str]:
    return [f"{'/'.join(map(str, e.absolute_path)) or '(root)'}: {e.message[:200]}"
            for e in list(_def_validator("proposal").iter_errors(proposal))[:5]]


def look_fields() -> frozenset[str]:
    return frozenset(kit()["pins"]["look_fields"])


def locked(item: dict) -> frozenset[str] | None:
    """The fields a person's pin locks on `item`: None for pinned true (everything but its look), a set for a list of
    locks (each part and every field that places it: kit pins.fields), empty when it is not pinned. A pin that is
    neither true nor a list is read as true, as the engine reads it (kit canon.unclearPinIsTrue)."""
    pin = item.get("pinned")
    if pin is None or pin is False:
        return frozenset()
    if isinstance(pin, list):
        table = kit()["pins"]["fields"]
        return frozenset(f for p in pin for f in (table.get(p) or [p]))
    return None


def is_pinned(item: dict) -> bool:
    return locked(item) != frozenset()


# An existing building (kind `existing`, features/set-production-kit.clan) is not the Producer's to move: a change to
# where it is or how big, or its removal, is kept only when the person's ask names it (its id, as the focus line
# `About: "id"` gives it, or the name they gave it). Its look (label, note, colour) is free, as under a pin.
EXISTING = "existing"


def asked_for(item_id: str, item: dict, inp: dict) -> bool:
    """Whether the person's words name this item: its id as a whole word, or its label or name (3 letters or more)."""
    words = str(inp.get("words") or "")
    if not words.strip():
        return False
    if re.search(rf"(?<![A-Za-z0-9_]){re.escape(item_id)}(?![A-Za-z0-9_])", words):
        return True
    low = words.casefold()
    return any(isinstance(n, str) and len(n.strip()) >= 3 and n.strip().casefold() in low
               for n in (item.get("label"), item.get("name")))


def stays(item_id: str, item: dict, inp: dict) -> bool:
    """An existing building the ask does not name: it stays where it is, the size it is."""
    return item.get("kind") == EXISTING and not asked_for(item_id, item, inp)


# ── phases, the site, a scale and cameras (features/set-phases.clan) ──────────
def phase_max() -> int:
    return int(kit()["phases"]["limits"]["max"])


def phases_of(plan: dict) -> list[dict]:
    """The set's phases in order, each {id, name, start?, end?}: its own (the document's map, by rank then id), else the
    kit's defaults (build, show, dismantle). What an item's phase_in and phase_out name."""
    own = plan.get("phases") if isinstance(plan, dict) else None
    rows = []
    if isinstance(own, dict):
        keyed = [(k, v) for k, v in own.items() if isinstance(v, dict) and str(v.get("name") or "").strip()]
        keyed.sort(key=lambda kv: (not isinstance(kv[1].get("rank"), str), str(kv[1].get("rank") or ""), kv[0]))
        rows = [{"id": k, **{f: v[f] for f in ("name", "start", "end") if v.get(f)}} for k, v in keyed]
    return rows or [dict(p) for p in kit()["phases"]["defaults"]]


@lru_cache(maxsize=8)
def _patch_validator(part: str):
    from jsonschema import Draft202012Validator
    return Draft202012Validator({**defs()["patch"]["properties"][part], "$defs": defs()})


def _first_error(validator, value) -> str | None:
    errs = sorted(validator.iter_errors(value), key=lambda e: len(list(e.absolute_path)))
    if not errs:
        return None
    where = "/".join(map(str, errs[0].absolute_path))
    return f"{where + ': ' if where else ''}{errs[0].message[:140]}"


def settle_phases(prop: dict, plan: dict, sets: dict, adds: list, removing: list, dropped: list[str]) -> list[dict] | None:
    """The answer's list of phases, when the set can take it whole: each a phase the schema takes, ids unique, and no
    phase dropped that an item still names once this answer's own changes are made. Else None, with the reason."""
    want = prop.get("phases")
    if want is None:
        return None
    why = _first_error(_patch_validator("phases"), want) if isinstance(want, list) and want else "it is the whole list of phases, in order"
    ids = [p.get("id") for p in want] if not why else []
    if not why and len(set(ids)) != len(ids):
        why = "two phases have the same id"
    if not why:
        items = plan.get("items") if isinstance(plan.get("items"), dict) else {}
        for iid, it in items.items():
            if iid in removing or not isinstance(it, dict):
                continue
            for f in kit()["phases"]["fields"]:
                now = (sets.get(iid) or {}).get(f, it.get(f))
                if isinstance(now, str) and now not in ids:
                    why = f"{_q(iid)} still names the phase {_q(now)}: move it to another phase in the same answer"
                    break
            if why:
                break
    if why:
        dropped.append(f"the new list of phases ({why})")
        return None
    return [{k: v for k, v in p.items() if k in ("id", "name", "start", "end", "note") and v not in (None, "")} for p in want]


def _camera_on_site(cam: dict) -> dict:
    """A free camera kept on the site as the web keeps its own (set/views/shots.ts; #570, #574): never under the kit's
    cameraMinY, and what it looks at never under the ground."""
    limits = kit()["proposal"]
    if cam.get("attach") or cam.get("plan"):
        return cam
    out = dict(cam)
    for field, low in (("pos", limits["cameraMinY"]), ("look", limits["lookMinY"])):
        v = out.get(field)
        if isinstance(v, list) and len(v) == 3 and all(isinstance(x, (int, float)) and not isinstance(x, bool) for x in v) and v[1] < low:
            out[field] = [v[0], low, v[2]]
    return out


def settle_cameras(prop: dict, plan: dict, dropped: list[str]) -> dict:
    """The answer's camera changes the set can take: {set, add, remove, why}, each checked against the generated
    schema ($defs.newCamera is a whole camera; a change is checked on the camera it leaves)."""
    ops = prop.get("cameras") if isinstance(prop.get("cameras"), dict) else {}
    have = plan.get("cameras") if isinstance(plan.get("cameras"), dict) else {}
    limits = kit()["proposal"]
    settable = set(defs()["cameraChange"]["propertyNames"]["enum"])
    whole = _def_validator("newCamera")
    out: dict = {"set": {}, "add": [], "remove": [], "why": {}}
    for rid in ops.get("remove") or []:
        if len(out["remove"]) >= CAMERAS_ADD_MAX:
            dropped.append("camera removals past the most one answer may make")
            break
        if rid not in have:
            dropped.append(f"the removal of the camera {_q(rid)}: the set has no such camera")
        elif rid not in out["remove"]:
            out["remove"].append(rid)
    for cid, ch in (ops.get("set") or {}).items():
        if len(out["set"]) >= CAMERAS_ADD_MAX:
            dropped.append("camera changes past the most one answer may make")
            break
        if cid in out["remove"] or not isinstance(ch, dict):
            continue
        was = have.get(cid)
        if not isinstance(was, dict):
            dropped.append(f"the change to the camera {_q(cid)}: the set has no such camera")
            continue
        bad = [f for f in ch if f not in settable]
        if bad:
            dropped.append(f"the camera {_q(cid)}: {', '.join(str(b)[:40] for b in bad[:6])} (not a field of a camera a proposal changes)")
        keep = {f: copy.deepcopy(v) for f, v in ch.items() if f in settable}
        after = {k: v for k, v in {**{k: v for k, v in was.items() if k != "rank"}, **keep}.items() if v is not None}
        after = _camera_on_site(after)
        why = _first_error(whole, {"id": cid, **after}) if good_id(cid) else "not a camera id"
        if why:
            dropped.append(f"the change to the camera {_q(cid)}: {why}")
            continue
        keep = {f: after.get(f) for f in keep}
        if keep:
            out["set"][cid] = keep
    seen: set[str] = set()
    for a in ops.get("add") or []:
        if len(out["add"]) >= CAMERAS_ADD_MAX:
            dropped.append("cameras past the most one answer may add")
            break
        if not isinstance(a, dict):
            continue
        cid = a.get("id")
        if not good_id(cid):
            dropped.append(f"the new camera {_q(cid)}: not a camera id (letters, digits and _, at most 64)")
            continue
        if cid in have or cid in seen:
            dropped.append(f"the new camera {_q(cid)}: a camera with that id already exists")
            continue
        cam = _camera_on_site({k: copy.deepcopy(v) for k, v in a.items() if k != "rank" and v is not None})
        why = _first_error(whole, cam)
        if why:
            dropped.append(f"the new camera {_q(cid)}: {why}")
            continue
        seen.add(cid)
        out["add"].append(cam)
    kept = set(out["set"]) | seen | set(out["remove"])
    for wid, text in (ops.get("why") or {}).items():
        if wid in kept and isinstance(text, str) and text.strip():
            out["why"][wid] = _cut(" ".join(text.split()), limits["whyChars"])
    return {k: v for k, v in out.items() if v}


def settle_moves(prop: dict, plan: dict, cameras: dict, dropped: list[str]) -> dict:
    """The answer's camera move changes the set can take (features/set-phases-more.clan): {set, add, remove, why}, each
    move checked against the generated schema ($defs.newMove is a whole move, a change is checked on the move it
    leaves) and the kit's one-answer limits (moveAdd moves, moveKeys keys, moveSeconds long), its times going up and its
    camera one the set has once this answer's camera changes are made. A key under the ground is brought up to the
    kit's cameraMinY (its look-at to lookMinY), as the engine does. `cameras`: the answer's settled camera changes."""
    ops = prop.get("moves") if isinstance(prop.get("moves"), dict) else {}
    have = plan.get("camera_paths") if isinstance(plan.get("camera_paths"), dict) else {}
    limits = kit()["proposal"]
    cam_ids = set(plan.get("cameras") or {}) if isinstance(plan.get("cameras"), dict) else set()
    cam_ids = (cam_ids - set(cameras.get("remove") or [])) | {a.get("id") for a in cameras.get("add") or [] if isinstance(a, dict)}
    settable = set(defs()["moveChange"]["propertyNames"]["enum"])
    whole = _def_validator("newMove")
    out: dict = {"set": {}, "add": [], "remove": [], "why": {}}

    def fit(move: dict) -> tuple[dict, str | None]:
        keys = move.get("keys")
        if isinstance(keys, list):
            kept = []
            for k in keys:
                if isinstance(k, dict):
                    k = dict(k)
                    for field, low in (("pos", limits["cameraMinY"]), ("look", limits["lookMinY"])):
                        v = k.get(field)
                        if isinstance(v, list) and len(v) == 3 and all(isinstance(x, (int, float)) and not isinstance(x, bool) for x in v) and v[1] < low:
                            k[field] = [v[0], low, v[2]]
                kept.append(k)
            move = {**move, "keys": kept}
        why = _first_error(whole, move)
        if why:
            return move, why
        if move.get("camera") not in cam_ids:
            return move, f"the set has no camera {_q(move.get('camera'))}"
        ts = [k["t"] for k in move["keys"]]
        if any(b <= a for a, b in zip(ts, ts[1:])):
            return move, "its key times must go up"
        if ts[-1] - ts[0] > limits["moveSeconds"]:
            return move, f"it lasts {_n(round(ts[-1] - ts[0], 1))} s; a move is at most {limits['moveSeconds']} s"
        return move, None

    for rid in ops.get("remove") or []:
        if rid not in have:
            dropped.append(f"the removal of the camera move {_q(rid)}: the set has no such move")
        elif rid not in out["remove"]:
            out["remove"].append(rid)
    for mid, ch in (ops.get("set") or {}).items():
        if len(out["set"]) >= limits["moveAdd"]:
            dropped.append("camera move changes past the most one answer may make")
            break
        if mid in out["remove"] or not isinstance(ch, dict):
            continue
        was = have.get(mid)
        if not isinstance(was, dict):
            dropped.append(f"the change to the camera move {_q(mid)}: the set has no such move")
            continue
        bad = [f for f in ch if f not in settable]
        if bad:
            dropped.append(f"the camera move {_q(mid)}: {', '.join(str(b)[:40] for b in bad[:6])} (not a field of a move a proposal changes)")
        keep = {f: copy.deepcopy(v) for f, v in ch.items() if f in settable}
        after = {k: v for k, v in {**{k: v for k, v in was.items() if k != "rank"}, **keep}.items() if v is not None}
        after, why = fit({"id": mid, **after}) if good_id(mid) else (after, "not a move id")
        if why:
            dropped.append(f"the change to the camera move {_q(mid)}: {why}")
            continue
        keep = {f: after.get(f) for f in keep}
        if keep:
            out["set"][mid] = keep
    seen: set[str] = set()
    for a in ops.get("add") or []:
        if len(out["add"]) >= limits["moveAdd"]:
            dropped.append("camera moves past the most one answer may add")
            break
        if not isinstance(a, dict):
            continue
        mid = a.get("id")
        if not good_id(mid):
            dropped.append(f"the new camera move {_q(mid)}: not a move id (letters, digits and _, at most 64)")
            continue
        if mid in have or mid in seen:
            dropped.append(f"the new camera move {_q(mid)}: a move with that id already exists")
            continue
        move, why = fit({k: copy.deepcopy(v) for k, v in a.items() if k != "rank" and v is not None})
        if why:
            dropped.append(f"the new camera move {_q(mid)}: {why}")
            continue
        seen.add(mid)
        out["add"].append(move)
    kept = set(out["set"]) | seen | set(out["remove"])
    for wid, text in (ops.get("why") or {}).items():
        if wid in kept and isinstance(text, str) and text.strip():
            out["why"][wid] = _cut(" ".join(text.split()), limits["whyChars"])
    return {k: v for k, v in out.items() if v}


# ── what the model answers ───────────────────────────────────────────────────
def output_schema() -> dict:
    """What Claude answers: {proposal: {set, add, remove, why}, words}. The kinds come from set-plan.schema.json; every
    change and item is then checked against that schema's own definitions in settle() (one bad item is dropped, not the
    whole answer). base_version is the relay's to set."""
    whys = kit()["proposal"]["whyChars"]
    return {
        "type": "object",
        "properties": {
            "proposal": {
                "type": "object",
                "properties": {
                    "set": {"type": "object", "maxProperties": SET_MAX * 2,
                            "additionalProperties": {"type": "object"}},
                    "add": {"type": "array", "maxItems": ADD_MAX * 2, "items": {
                        "type": "object",
                        "properties": {"id": {"type": "string", "maxLength": 200}, "kind": {"enum": list(kinds())}},
                        "required": ["id", "kind"]}},
                    "remove": {"type": "array", "maxItems": REMOVE_MAX * 2, "items": {"type": "string", "maxLength": 200}},
                    "why": {"type": "object", "additionalProperties": {"type": "string", "maxLength": whys * 2}},
                    # the site, a scale, the phases and the cameras (features/set-phases.clan): each checked in settle()
                    "site": {"type": "object"},
                    "scale": {"type": "object"},
                    "phases": {"type": "array", "maxItems": phase_max() * 2, "items": {"type": "object"}},
                    "cameras": {"type": "object", "properties": {
                        "set": {"type": "object", "additionalProperties": {"type": "object"}},
                        "add": {"type": "array", "maxItems": CAMERAS_ADD_MAX * 2, "items": {"type": "object"}},
                        "remove": {"type": "array", "maxItems": CAMERAS_ADD_MAX * 2, "items": {"type": "string", "maxLength": 200}},
                        "why": {"type": "object", "additionalProperties": {"type": "string", "maxLength": whys * 2}},
                    }, "additionalProperties": False},
                    # camera moves (features/set-phases-more.clan): each checked in settle_moves()
                    "moves": {"type": "object", "properties": {
                        "set": {"type": "object", "additionalProperties": {"type": "object"}},
                        "add": {"type": "array", "maxItems": kit()["proposal"]["moveAdd"] * 2, "items": {"type": "object"}},
                        "remove": {"type": "array", "maxItems": MOVES_MAX * 2, "items": {"type": "string", "maxLength": 200}},
                        "why": {"type": "object", "additionalProperties": {"type": "string", "maxLength": whys * 2}},
                    }, "additionalProperties": False},
                },
                "additionalProperties": False,
            },
            "words": {"type": "string", "maxLength": ANSWER_MAX},
            "meets": {"type": "object", "additionalProperties": {"type": "array", "items": {"type": "string"}}},
        },
        "required": ["proposal", "words"],
        "additionalProperties": False,
    }


def kit_text() -> str:
    """The kit as Claude reads it, one line a kind, from set-kit.json: its group, its fields with their units and
    ranges, what it needs and its art slots. The same text on every call (it rides in the cached system prompt)."""
    k = kit()
    shapes = k.get("shapes") or {}

    def field(name: str, f: dict) -> str:
        if "use" in f:
            return f"{name} <{f['use']}>"
        t = f.get("t")
        if t == "num":
            lo, hi = f.get("lo"), f.get("hi")
            lo = lo if lo is not None and lo > -1000 else None      # a coordinate's or a yaw's huge bounds say nothing
            hi = hi if hi is not None and hi < 100000 else None
            rng = f"{_n(lo)}..{_n(hi)}" if lo is not None and hi is not None else (f">={_n(lo)}" if lo is not None else
                                                                                  f"<={_n(hi)}" if hi is not None else "")
            unit = {"m": " m", "degrees": " deg"}.get(f.get("unit"), "")
            return f"{name} {'int' if f.get('int') else 'num'}{(' ' + rng) if rng else ''}{unit}"
        if t == "enum":
            return f"{name} {'|'.join(map(str, f.get('vals') or []))}"
        if t == "tuple":
            parts = f.get("ts") or []
            unit = " m" if parts and all(p.get("unit") == "m" for p in parts) else ""
            return f"{name} [{', '.join('num' for _ in parts)}]{unit}"
        if t == "list":
            return f"{name} list"
        if t == "str" and isinstance(f.get("max"), int):
            return f"{name} str <={f['max']} chars"
        if t == "any":
            return f"{name} ({f.get('what', 'see the kit')})"
        return f"{name} {t}"

    lines = ["Shared fields (every kind that takes them):",
             "  meta: " + "; ".join(field(n, f) for n, f in sorted(k["common"]["meta"].items())),
             "  place: " + "; ".join(field(n, f) for n, f in sorted(k["common"]["place"].items())),
             "Kinds:"]
    for name in sorted(k["kinds"]):
        v = k["kinds"][name]
        own = "; ".join(field(n, f) for n, f in sorted((v.get("fields") or {}).items()))
        needs = "; ".join(x.get("msg", "") for x in v.get("needs") or [] if x.get("msg"))
        slots = ", ".join(v.get("slots") or [])
        lines.append(f"- {name} ({v.get('group', '')}; takes {'+'.join(v.get('takes') or []) or 'its own fields only'}): "
                     f"{own or 'no fields of its own'}"
                     + (f". Needs: {needs}" if needs else "") + (f". Art slots: {slots}" if slots else ""))
    lines.append("Shapes:")
    for name in sorted(shapes):
        s = shapes[name]
        fs = s.get("fields") or {}
        lines.append(f"- <{name}>: " + ("; ".join(field(n, f) for n, f in sorted(fs.items())) if fs else s.get("what", json.dumps(s)[:200])))
    units = k.get("units") or {}
    if units:
        lines.append("Units (what `made_of` names; Quantities count a run or an area in them):")
        for name in sorted(units):
            u = units[name]
            size = f"{_n(u.get('w'))} x {_n(u['l'])} m, by area" if u.get("by") == "area" else f"{_n(u['l'])} m, by run"
            takers = ", ".join(sorted(kd for kd, vals in (k.get("made_of") or {}).items() if name in vals))
            lines.append(f"- {name}: {u.get('label', name)}, {size} (made_of on: {takers})")
    if k.get("production_kit"):
        lines.append("Production kit (what the person's Kit calls each piece: add it as this kind with these fields, then "
                     "place and size it):")
        for e in k["production_kit"]:
            fs = ", ".join(f"{n}: {json.dumps(v)}" for n, v in sorted((e.get("fields") or {}).items()))
            lines.append(f"- {e['label']}: {e['kind']}" + (f" {{{fs}}}" if fs else ""))
    pins = k["pins"]
    lines.append(f"Pins: pinned true locks everything but the look ({', '.join(pins['look_fields'])}); a list locks its "
                 f"parts ({', '.join(pins['parts'])}) and every field that places them.")
    return "\n".join(lines)


def _n(x) -> str:
    return str(int(x)) if isinstance(x, (int, float)) and float(x).is_integer() else str(x)


# ── a turn, in the person's words ────────────────────────────────────────────
# The set's own angle runs the other way from the words (set-engine/src/plan/geom.ts): x runs east, z runs south, and yaw
# turns an item's front from south (0) through east (90) to north (180), which on the plan (north up) is anticlockwise.
# UAT 2026-12-21: "turn it 40° clockwise" came back as yaw 40, the wrong way. So the model says how far clockwise
# (turn_cw) and this code makes the yaw, the turned zone or the turned line.
TURN = "turn_cw"
FACE_YAW = {"south": 0, "east": 90, "north": 180, "west": 270}


def _pt(v) -> bool:
    return isinstance(v, list) and len(v) == 2 and all(isinstance(x, (int, float)) and not isinstance(x, bool) for x in v)


def _tidy(x: float) -> float | int:
    r = round(x, 2)
    return int(r) if r == int(r) else r


def _turned_points(points: list, cw: float, about: tuple[float, float]) -> list:
    """`points` turned `cw` degrees clockwise as the plan shows them (x east, z south), about a centre."""
    c, s = math.cos(math.radians(cw)), math.sin(math.radians(cw))
    return [[_tidy(about[0] + (x - about[0]) * c - (z - about[1]) * s),
             _tidy(about[1] + (x - about[0]) * s + (z - about[1]) * c)] for x, z in points]


def _middle(points: list) -> tuple[float, float]:
    xs, zs = [p[0] for p in points], [p[1] for p in points]
    return (min(xs) + max(xs)) / 2, (min(zs) + max(zs)) / 2


def turned(it: dict, cw, change: dict | None = None) -> tuple[dict, str | None]:
    """The fields that turn `it` by `cw` degrees clockwise as the plan shows it, from how it stands now: a structure's yaw
    (its face goes: yaw wins over it), an area's yaw or corners, a line's points. `change`: what else the answer changes
    on it (a new zone is the one turned). Or ({}, why it can't be turned that way)."""
    change = change or {}
    if isinstance(cw, bool) or not isinstance(cw, (int, float)) or not math.isfinite(cw):
        return {}, "it is a number of degrees clockwise"
    kind = str(it.get("kind", "item"))
    points = it.get("points")
    if isinstance(points, list) and points and all(_pt(p) for p in points):
        if "points" in change:
            return {}, "its new points already say how it runs"
        about = _middle(points)
        out: dict = {"points": _turned_points(points, cw, about)}
        gaps = it.get("gaps")
        if isinstance(gaps, list) and "gaps" not in change and any(isinstance(g, dict) and _pt(g.get("at")) for g in gaps):
            out["gaps"] = [{**g, "at": _turned_points([g["at"]], cw, about)[0]} if isinstance(g, dict) and _pt(g.get("at"))
                           else g for g in gaps]
        return out, None
    was = it.get("zone")
    if isinstance(was, dict):
        zone = dict(change["zone"]) if isinstance(change.get("zone"), dict) else dict(was)
        poly = zone.get("poly")
        if isinstance(poly, list) and poly and all(_pt(p) for p in poly):
            return {"zone": {**zone, "poly": _turned_points(poly, cw, _middle(poly))}}, None
        base = was.get("yaw", 0)
        return {"zone": {**zone, "yaw": _tidy((base - cw) % 360)}}, None
    if "yaw" not in kind_fields(kind):
        return {}, f"a {kind} is not turned by an angle"
    if it.get("from") is not None and it.get("to") is not None:
        return {}, "a row between two points runs from its from to its to: change those"
    host = it.get("on") or it.get("attach") or it.get("hang")
    if host and it.get("at") is None:
        return {}, f"it turns with {_q(host)}, which it is placed on"
    face = it.get("face")
    if isinstance(it.get("yaw"), (int, float)) and not isinstance(it.get("yaw"), bool):
        base = it["yaw"]
    elif face is None:
        base = 0
    elif isinstance(face, str) and face in FACE_YAW:
        base = FACE_YAW[face]
    else:
        return {}, "it faces a path or a thing, so its angle now is not known here: give it a yaw"
    return {"yaw": _tidy((base - cw) % 360), **({"face": None} if face is not None else {})}, None


# ── settling an answer ───────────────────────────────────────────────────────
def _q(x) -> str:
    return '"' + str(x)[:40] + '"'


def settle(answer: dict | None, inp: dict) -> tuple[dict, list[str]]:
    """Claude's answer made safe for the set it was made against: (proposal, what was dropped, in words). Never raises.

    Kept: changes to items the set has, to fields their kind has, with values their schema takes, never to a pinned
    item's placement (pinned true: its look only; a list of locks: the rest); a turn said clockwise (turn_cw), made the
    set's own angle first (turned); removals of unpinned items the set has;
    added items with a good, new id, a kind the step adds and every field valid ($defs.newItem), never pinned and never
    ranked (the web ranks them after the last item); a `why` per kept id, cut to the kit's whyChars. base_version is the
    one the browser sent. An id both set and removed is removed.

    Since features/set-phases.clan: an item's phase_in and phase_out name a phase the set has (or the answer's own
    list); `site` ({w, d}) and `scale` ({by, about}) are kept when the schema takes them (the engine works a scale out,
    the relay never does); `phases` is kept whole or not at all (settle_phases); `cameras` change by change
    (settle_cameras), each camera kept above the ground and its look-at on or above it. Since
    features/set-phases-more.clan: `moves` change by change (settle_moves), each for a camera the set will have."""
    step = inp.get("step")
    plan = inp.get("plan") if isinstance(inp.get("plan"), dict) else {}
    items = plan.get("items") if isinstance(plan.get("items"), dict) else {}
    prop = (answer or {}).get("proposal") if isinstance((answer or {}).get("proposal"), dict) else {}
    limits = kit()["proposal"]
    dropped: list[str] = []
    fields_ok = change_fields()

    removing: list[str] = []
    for rid in prop.get("remove") or []:
        if len(removing) >= min(REMOVE_MAX, limits["maxRemove"]):
            dropped.append("removals past the most one answer may make")
            break
        if not good_id(rid):
            dropped.append(f"the removal of {_q(rid)}: not an item id")
        elif rid not in items:
            dropped.append(f"the removal of {_q(rid)}: the set has no such item")
        elif is_pinned(items[rid]):
            dropped.append(f"the removal of {_q(rid)}: it is pinned")
        elif stays(rid, items[rid], inp):
            dropped.append(f"the removal of {_q(rid)}: it is an existing building, and the ask does not name it")
        elif rid not in removing:
            removing.append(rid)

    # the phases an item may name: the answer's own list when it gives one that reads, else the set's
    wanted = prop.get("phases")
    phase_ids = ({p.get("id") for p in wanted if isinstance(p, dict)} if isinstance(wanted, list) and wanted
                 and not _first_error(_patch_validator("phases"), wanted) else {p["id"] for p in phases_of(plan)})
    phase_fields = set(kit()["phases"]["fields"])

    sets: dict[str, dict] = {}
    for sid, ch in (prop.get("set") or {}).items():
        if len(sets) >= min(SET_MAX, limits["maxSet"]):
            dropped.append("changes past the most one answer may make")
            break
        if not good_id(sid):
            dropped.append(f"the change to {_q(sid)}: not an item id")
            continue
        it = items.get(sid)
        if not isinstance(it, dict):
            dropped.append(f"the change to {_q(sid)}: the site is not an item (its sides go in proposal.site, as "
                           "{w, d})" if sid == "site" else f"the change to {_q(sid)}: the set has no such item")
            continue
        if sid in removing or not isinstance(ch, dict):
            continue
        if TURN in ch:
            turn, why_not = turned(it, ch[TURN], ch)
            ch = {**{f: v for f, v in ch.items() if f != TURN}, **turn}
            if why_not:
                dropped.append(f"{_q(sid)}: its turn ({why_not})")
        lock = locked(it)
        kind = it.get("kind", "")
        fixed = stays(sid, it, inp)
        keep, pinned_off, not_field, bad_value, needed, existing_off = {}, [], [], [], [], []


        keep, pinned_off, not_field, bad_value, needed, no_phase = {}, [], [], [], [], []
        for f, v in ch.items():
            if f not in fields_ok or f not in kind_fields(kind):
                not_field.append(f)
            elif f in phase_fields and v is not None and v not in phase_ids:
                no_phase.append(f)
            elif (lock is None and f not in look_fields()) or (lock and f in lock):
                pinned_off.append(f)
            elif fixed and f not in look_fields():
                existing_off.append(f)
            elif v is None:
                # null takes the field out (the engine's setFields, the web's applyPatch): never one the kind needs
                if f in needed_fields(kind):
                    needed.append(f)
                elif f in it:
                    keep[f] = None
            elif not value_ok(kind, f, v):
                bad_value.append(f)
            else:
                keep[f] = copy.deepcopy(v)
        what = it.get("kind", "item")
        if pinned_off:
            dropped.append(f"{_q(sid)} is pinned: the change to {', '.join(pinned_off[:6])}")
        if existing_off:
            dropped.append(f"{_q(sid)} is an existing building the ask does not name: the change to "
                           f"{', '.join(existing_off[:6])}")
        if not_field:
            dropped.append(f"{_q(sid)}: {', '.join(str(b)[:40] for b in not_field[:6])} (not a field a {what} takes)")
        if bad_value:
            dropped.append(f"{_q(sid)}: the new {', '.join(bad_value[:6])} ({_why_value(kind, bad_value[0], ch[bad_value[0]])})")
        if needed:
            dropped.append(f"{_q(sid)}: taking out {', '.join(needed[:6])} (a {what} needs it)")
        if no_phase:
            dropped.append(f"{_q(sid)}: its {', '.join(no_phase)} (the set has no phase {_q(ch[no_phase[0]])}; its phases "
                           f"are {', '.join(sorted(map(str, phase_ids)))})")
        if keep:
            sets[sid] = keep

    adds: list[dict] = []
    new_ids: set[str] = set()
    allowed = set(STEP_KINDS.get(step) or kinds())
    for a in prop.get("add") or []:
        if len(adds) >= min(ADD_MAX, limits["maxAdd"]):
            dropped.append("items past the most one answer may add")
            break
        if not isinstance(a, dict):
            continue
        aid, kind = a.get("id"), a.get("kind")
        if not good_id(aid):
            dropped.append(f"the new item {_q(aid)}: not an item id (letters, digits and _, at most 64)")
            continue
        if aid in items or aid in new_ids:
            dropped.append(f"the new item {_q(aid)}: an item with that id already exists")
            continue
        if kind not in kinds():
            dropped.append(f"the new item {_q(aid)}: {_q(kind)} is not a kind of the kit")
            continue
        if kind not in allowed:
            dropped.append(f"the new {kind} {_q(aid)}: this step adds {STEP_WORDS.get(step, 'other things')}")
            continue
        item = {k: copy.deepcopy(v) for k, v in a.items() if k not in ("pinned", "rank")}
        if TURN in item:
            turn, why_not = turned(item, item.pop(TURN))
            item = {k: v for k, v in {**item, **turn}.items() if v is not None or k not in turn}
            if why_not:
                dropped.append(f"the turn of the new {kind} {_q(aid)}: {why_not}")
        for f in phase_fields & set(item):
            if item[f] not in phase_ids:
                dropped.append(f"the new {kind} {_q(aid)}: its {f} (the set has no phase {_q(item[f])})")
                del item[f]
        errors = item_errors(item)
        if errors:
            dropped.append(f"the new {kind} {_q(aid)}: {errors[0]}")
            continue
        new_ids.add(aid)
        adds.append(item)

    kept_ids = set(sets) | set(removing) | new_ids
    whys = {}
    for wid, text in (prop.get("why") or {}).items():
        if wid in kept_ids and isinstance(text, str) and text.strip():
            whys[wid] = _cut(" ".join(text.split()), limits["whyChars"])
    proposal = {"base_version": int(inp.get("base_version") or 0), "set": sets, "add": adds, "remove": removing}
    if whys:
        proposal["why"] = whys
    # the site, a scale, the phases and the cameras: each whole or not at all, by the generated schema
    for part in ("site", "scale"):
        if prop.get(part) is None:
            continue
        why = _first_error(_patch_validator(part), prop[part]) if isinstance(prop[part], dict) else "it is an object"
        if why:
            dropped.append(f"the {'new site size' if part == 'site' else 'scale'} ({why})")
        else:
            proposal[part] = copy.deepcopy(prop[part])
    phases = settle_phases(prop, plan, sets, adds, removing, dropped)
    if phases:
        proposal["phases"] = phases
    cameras = settle_cameras(prop, plan, dropped) if prop.get("cameras") is not None else {}
    if cameras:
        proposal["cameras"] = cameras
    if prop.get("moves") is not None:
        moves = settle_moves(prop, plan, cameras, dropped)
        if moves:
            proposal["moves"] = moves
    return proposal, dropped


def _cut(text: str, n: int) -> str:
    if len(text) <= n:
        return text
    head = text[:n - 1]
    at = head.rfind(" ")
    return (head[:at] if at > n * 0.6 else head).rstrip(" ,;:.") + "…"


def fit_words(text: str, limit: int = WORDS_MAX) -> str:
    """`text` on one line, at most `limit` characters, cut after its last whole sentence that fits (else at a word)."""
    text = " ".join(str(text or "").split())
    if len(text) <= limit:
        return text
    head = text[:limit + 1]
    ends = [m.end() for m in re.finditer(r"[.!?](?=\s|$)", head) if m.end() <= limit]
    if ends and ends[-1] >= limit // 3:
        return head[:ends[-1]]
    return _cut(text, limit)


NOTHING_KEPT = "Nothing changed: every change in this answer was left out, so none of it was made."


def changes_in(proposal: dict) -> int:
    """How many changes a settled proposal makes (items set, added and removed)."""
    cams = proposal.get("cameras") or {}
    moves = proposal.get("moves") or {}
    return (len(proposal.get("set") or {}) + len(proposal.get("add") or []) + len(proposal.get("remove") or [])
            + sum(1 for part in ("site", "scale", "phases") if proposal.get(part))
            + len(cams.get("set") or {}) + len(cams.get("add") or []) + len(cams.get("remove") or [])
            + len(moves.get("set") or {}) + len(moves.get("add") or []) + len(moves.get("remove") or []))


def words_with(words: str, dropped: list[str], changed: bool = True) -> str:
    """The proposal's words, with what settle() left out said after them (the first NOTE_NAMES, then a count).

    `changed` False (settle() kept nothing): the model's words describe changes none of which were made, so they are
    not shown at all (UAT 2026-12-21: "All eight exit signs move to their exit openings" over a round that changed
    nothing, every move left out). The person reads that nothing changed and what was left out."""
    if not dropped:
        return fit_words(words)
    named = "; ".join(dropped[:NOTE_NAMES]) + (f"; and {len(dropped) - NOTE_NAMES} more" if len(dropped) > NOTE_NAMES else "")
    note = f"Left out: {named}."
    if not changed:
        return fit_words(f"{NOTHING_KEPT} {_cut(note, WORDS_MAX - len(NOTHING_KEPT) - 1)}")
    note = _cut(note, WORDS_MAX // 2)
    return f"{fit_words(words, WORDS_MAX - len(note) - 1)} {note}".strip()


# ── the input ────────────────────────────────────────────────────────────────
def check_input(inp: dict) -> str | None:
    """Why a set_plan job can't run, in the person's words, or None. Shape only (the request schema checks the rest)."""
    sp = inp.get("setPlan")
    if not isinstance(sp, dict):
        return "A set_plan job says what to plan (input.setPlan)."
    if sp.get("step") not in STEPS:
        return f"A set_plan step is one of {', '.join(STEPS)}."
    if not isinstance(sp.get("base_version"), int) or isinstance(sp.get("base_version"), bool) or sp["base_version"] < 0:
        return "A set_plan job names the set's version (base_version)."
    plan = sp.get("plan")
    if not isinstance(plan, dict) or not isinstance(plan.get("items", {}), dict):
        return "A set_plan job sends the set it plans (plan, with its items by id)."
    if len(json.dumps(plan, separators=(",", ":"))) > PLAN_CHARS_MAX:
        return "This set is too big to send to the Set agent in one go. Ask about part of it."
    if sp["step"] == "change" and not (sp.get("words") or "").strip() and not sp.get("issues"):
        return "Say what to change, or send the checks to fix."
    return None


_STICKS_OUT = re.compile(r"is meant to be (?:inside|on) .* but sticks out")


def placement_failed(issue: dict) -> bool:
    """A warning that is as much a must-fix as an error (UAT 2026-12-21 R29; the web's loop.ts placementFailed): a
    crowd, table, queue or walk rule that placed under half of what it asked for ("placed 0 of 3", "no area to stand
    in (0 m²): left out 20 people"), or an item meant to be inside or on another that sticks out of it."""
    if not isinstance(issue, dict) or issue.get("level") == "info":
        return False
    if issue.get("check") in ("crowd_density", "rule_unsatisfiable"):
        wanted = issue.get("wanted", issue.get("want"))
        placed = issue.get("placed")
        num = (int, float)
        return (isinstance(wanted, num) and isinstance(placed, num) and not isinstance(wanted, bool)
                and wanted > 0 and placed * 2 < wanted)
    return issue.get("check") == "overlap" and bool(_STICKS_OUT.search(str(issue.get("msg") or "")))


def issues_for(issues) -> list[dict]:
    """The last compile's issues as Claude reads them: errors first, then the placement failures (marked must_fix:
    placement_failed), then warnings, then notes, at most ISSUES_MAX."""
    rows = [x for x in issues or [] if isinstance(x, dict)]
    rank = lambda x: 0 if x.get("level") == "error" else 1 if placement_failed(x) else {"warn": 2, "info": 3}.get(x.get("level"), 4)
    rows.sort(key=rank)
    keep = ("check", "id", "ids", "level", "msg", "fix", "fix_patch", "field", "gap", "need", "depth", "count",
            "placed", "wanted", "left_out")
    return [{**{k: x[k] for k in keep if k in x}, **({"must_fix": True} if placement_failed(x) else {})}
            for x in rows[:ISSUES_MAX]]


_REPAIR = re.compile(r"\bRound \d+:")


def issues_are(words) -> str:
    """Whose checks a round carries. The browser sends the set's own checks with a first round too, as they stood
    before the ask, and the prompt read them all as the last answer's to fix (UAT 2026-12-21: warnings nobody asked about
    were taken up, and the words said the person asked to leave them). A repair round says so in its words ("Round 2: ",
    web set/agent/loop.ts fixWords, repairWords)."""
    return "from building your last answer" if _REPAIR.search(str(words or "")) else "already in the set before this ask"


def names_of(items) -> dict:
    """What the person calls the items they named: {id: its label, else its name}. The id stays as it was made (prop_1),
    so without this the Producer talks of "prop_1", not the plant it stands for (UAT 2026-12-21)."""
    out = {}
    for iid, it in (items or {}).items():
        said = " ".join(str(it.get("label") or it.get("name") or "").split()) if isinstance(it, dict) else ""
        if said and said != iid:
            out[iid] = said[:200]
    return out


def fixing(inp: dict) -> bool:
    """A fix round: the browser sent the last compile's issues back, or what it measured as missing on a line of the list
    (features/producer-reads-all.clan)."""
    return bool(inp.get("issues")) or any(isinstance(x, dict) and x.get("gap") for x in inp.get("requirements") or [])


def route(inp: dict, director: dict | None, defaults: tuple[str, str, str] | None = None) -> dict:
    """The model and effort for this call (owner O12): config director.setPlanModel, else Opus 5.5; config
    director.efforts.set_plan for a layout or a change (else medium), efforts.set_fix for a fix round (else low)."""
    d = director or {}
    model, layout, fix = defaults or (PLAN_MODEL, LAYOUT_EFFORT, FIX_EFFORT)
    efforts = d.get("efforts") or {}
    if fixing(inp):
        effort = efforts.get("set_fix") if efforts.get("set_fix") in EFFORTS else fix
    else:
        effort = efforts.get("set_plan") if efforts.get("set_plan") in EFFORTS else layout
    return {"model": d.get("setPlanModel") or model, "effort": effort}


def cameras_for(cameras) -> dict:
    """The set's cameras as Claude reads them: where each stands and looks (the camera-clearance check keeps the view
    from them clear), at most CAMERAS_MAX, without their notes or ranks, numbers to 0.1 m."""
    if not isinstance(cameras, dict):
        return {}
    out: dict = {}
    for cid, cam in list(cameras.items())[:CAMERAS_MAX]:
        if not isinstance(cam, dict):
            continue
        out[cid] = {k: (str(cam[k])[:CAMERA_NOTE] if k == "note" else _round(cam[k])) for k in CAMERA_FIELDS if k in cam}
    return out


def moves_for(moves) -> dict:
    """The set's camera moves as Claude reads them (features/set-phases-more.clan): the camera each is for, its name and
    its keys (t, pos, look, fov) to 0.1, at most MOVES_MAX moves of MOVE_KEYS_READ keys (a longer move says how many it
    has), without ranks or notes."""
    if not isinstance(moves, dict):
        return {}
    out: dict = {}
    for mid, m in list(moves.items())[:MOVES_MAX]:
        if not isinstance(m, dict) or not isinstance(m.get("keys"), list):
            continue
        keys = [{f: _round(k[f]) for f in ("t", "pos", "look", "fov") if f in k} for k in m["keys"][:MOVE_KEYS_READ] if isinstance(k, dict)]
        out[mid] = {**{f: m[f] for f in ("camera", "name") if isinstance(m.get(f), str)}, "keys": keys,
                    **({"keysInAll": len(m["keys"])} if len(m["keys"]) > MOVE_KEYS_READ else {})}
    return out


def phase_shown(sp: dict, plan: dict) -> dict | None:
    """The phase the person is looking at, as Claude reads it (features/set-phases-more.clan), or None when it is All
    or not one of the set's phases."""
    pid = sp.get("phase")
    phase = next((p for p in phases_of(plan) if p["id"] == pid), None) if isinstance(pid, str) else None
    if not phase:
        return None
    return {"id": phase["id"], "name": phase["name"],
            "words": f"The person is looking at the phase {phase['name']}: this round's checks are of what stands in "
                     f"{phase['name']} only (its items, and the shots that show it or no phase). Fix what they find "
                     f"there without breaking another phase."}


def _round(v):
    if isinstance(v, bool):
        return v
    if isinstance(v, float):
        return round(v, 1)
    if isinstance(v, list):
        return [_round(x) for x in v]
    return v


# What the Set agent takes from a linked picture, by the role it reads (UAT 2026-12-21 R26: five set references went
# as "character", the Director's role for a person, and the model was told nothing of what each was for). A role that
# means nothing on a set (character, pose, wardrobe, composition, lighting, other, …: a picture named with the
# default role) is read as a style picture: a look reference for the part of the set its label names.
PICTURE_USE = {
    "site_map": "the ground to lay the set out on: follow where things stand, not how they look",
    "layout": "where things sit: follow the arrangement, not the look",
    "location": "the place the set stands in: fit the set and its look to it",
    "style": "a look reference for the part of the set its label names (an arrival, a demo zone, a hospitality "
             "area, a kit of parts): take that part's structures, materials, colours, dressing and mood from it; "
             "it is not a plan of where things stand",
    "texture": "a surface and material for the part of the set its label names: its colours and finish for the look "
               "fields (color, tint, wrap, awning) and the notes",
    "colour": "colours to take for the look fields",
    "palette": "colours to keep to for the look fields",
    "artwork": "a picture to put on a surface as it is: an art slot's image takes its ref id",
    "logo": "the brand's mark for signs and banners, as it is, never redrawn",
    "prop": "an object to stand in the set as it looks (a prop)",
    "product": "the product, kept exactly as it looks (a prop or a giant item)",
}


def picture_role(role) -> str:
    """The role the Set agent reads a linked picture as: its own when it means something on a set, else style."""
    return role if role in PICTURE_USE else "style"


# The drawing under the set's plan (features/set-underlay.clan; issues #550, #551): the one linked picture that carries
# `sitePlan` (relay-api setPlan.refs) is the whole site, laid on the ground by a person, and usually calibrated on a
# known length. It goes larger than the other pictures (positions are read off it) and with where it lies on the
# ground; any other plan is then a detail of a part of it.
SITE_PLAN_PX = 1536
DETAIL_PX = 1536      # a cut of the site drawing, and any other plan: dimensions and labels have to be legible
SITE_PLAN_USE = ("the site drawing the person laid under the plan: the whole site, at the scale its sitePlan gives. "
                 "Take positions and sizes from it (sitePlan.corners), the site's edge, gates, exits and roads first")
CUT_USE = ("a closer cut of the site drawing, showing only the part its sitePlan gives: read exact positions and sizes off it "
           "the same way (its own sitePlan.corners). It shows what the site drawing shows, larger: nothing on it is a second thing")
DETAIL_USE = ("a detail plan: one part of the site drawn larger. Find that part on the site drawing (the picture "
              "with sitePlan) and place its things there, at the sizes this detail gives; it is never the whole site")


def site_plan_for(sp) -> dict | None:
    """Where the site drawing lies on the ground, as the Set agent reads it: its size in metres, its middle, its
    turn, and the ground point [x, z] of each corner of the picture (so a position is read as a fraction across and
    down the picture, whatever size the picture is sent at). None when the numbers are not usable."""
    try:
        mpp = float(sp["mPerPx"])
        w, h = (float(v) for v in sp["px"])
        cx, cz = (float(v) for v in sp["at"])
        deg = float(sp.get("yaw") or 0)
    except (KeyError, TypeError, ValueError):
        return None
    if not (mpp > 0 and w > 0 and h > 0 and all(math.isfinite(v) for v in (mpp, w, h, cx, cz, deg))):
        return None
    c, s = math.cos(math.radians(deg)), math.sin(math.radians(deg))

    def ground(px: float, py: float) -> list[float]:
        # as the set turns an item (set-engine geom): a step right and down the picture, turned by yaw
        lx, lz = (px - w / 2) * mpp, (py - h / 2) * mpp
        return [round(cx + lx * c + lz * s, 1), round(cz - lx * s + lz * c, 1)]

    return {"widthM": round(w * mpp, 1), "heightM": round(h * mpp, 1), "centre": [round(cx, 1), round(cz, 1)],
            "turnDeg": round(deg, 1), "metresPerPixel": float(f"{mpp:.6g}"), "pixels": [int(w), int(h)],
            "corners": {"topLeft": ground(0, 0), "topRight": ground(w, 0), "bottomRight": ground(w, h),
                        "bottomLeft": ground(0, h)},
            "calibrated": bool(sp.get("calibrated")), **({"part": True} if sp.get("part") else {})}


def refs_for(refs) -> list[dict]:
    """The pictures linked into the set as pictures.labelled reads them: each one's name (relay-api setPlan.refs name:
    the ref's label, and its id when an art slot's image may name it) goes as its label, and its role as the Set agent
    reads it (picture_role). The first one with a usable sitePlan is the site drawing: a site_map, sent larger."""
    out = []
    drawn = False
    for r in refs or []:
        if isinstance(r, dict) and isinstance(r.get("asset"), dict):
            plan = site_plan_for(r.get("sitePlan")) if isinstance(r.get("sitePlan"), dict) else None
            if plan and not plan.get("part"):
                plan, drawn = (None if drawn else plan), True
            role = "site_map" if plan else picture_role(r.get("role"))
            out.append({"asset": r["asset"], "role": role,
                        **({"label": r["name"]} if r.get("name") else {}),
                        **({"sitePlan": plan, "_px": SITE_PLAN_PX} if plan else {"_px": DETAIL_PX} if role in ("site_map", "layout") else {})})
    return out


def pictures_for(refs: list[dict]) -> list[dict]:
    """The linked pictures as the payload says them: each with its `use`. With a site drawing among them, any other
    plan (a site map or a layout) is read as a detail of it."""
    drawn = any(p.get("sitePlan") for p in refs)
    out = []
    for p in refs:
        if p.get("sitePlan"):
            out.append({**p, "use": CUT_USE if p["sitePlan"].get("part") else SITE_PLAN_USE})
        elif drawn and p.get("role") in ("site_map", "layout"):
            out.append({**p, "use": DETAIL_USE})
        elif p.get("role") in PICTURE_USE:
            out.append({**p, "use": PICTURE_USE[p["role"]]})
        else:
            out.append(p)
    return out


# A staged build (features/producer-reads-all.clan): what each stage is for, as the model reads it.
STAGE_WORDS = {
    "site": "the site itself: its edge, water, gates and exits, roads, paths, bridges, car parks, existing buildings, keep-outs",
    "ground": "the ground and services: ground protection, trackway, power, water points, toilets",
    "structures": "the structures: stages, tents, halls, decks and other large pieces",
    "inside": "what stands inside and along them: stands, stalls, bars, counters, tables",
    "people": "the people, signs and dressing: crowds, queues, signs, trees, flags",
    "cameras": "the cameras: the views the list asks for, or when it asks for none 3 that show the site, its entrance and its main part",
}
NEEDS_MAX = 80
NEED_FIELDS = ("id", "what", "type", "kind", "basis", "count", "w", "d", "h", "qty", "unit", "at", "places", "points", "on",
               "from", "items", "gap")


def needs_for(lines) -> list[dict]:
    """The lines of the set's list this call must satisfy, as the model reads them (numbers to 0.1 m)."""
    return [{k: _round(x[k]) for k in NEED_FIELDS if x.get(k) not in (None, [], "")}
            for x in (lines or [])[:NEEDS_MAX] if isinstance(x, dict)]


def settle_meets(meets, sp: dict, proposal: dict) -> dict:
    """Which items the answer says stand for each line: only lines that were sent and items the set has once the
    proposal is made. A claim of which, never of how many or how big: the web measures those."""
    lines = {x.get("id") for x in sp.get("requirements") or [] if isinstance(x, dict)}
    gone = set(proposal.get("remove") or [])
    have = (set((sp.get("plan") or {}).get("items") or {}) - gone) | {a["id"] for a in proposal.get("add") or []}
    have |= set((sp.get("plan") or {}).get("cameras") or {}) | {a["id"] for a in (proposal.get("cameras") or {}).get("add") or []}
    out = {}
    for lid, ids in (meets or {}).items() if isinstance(meets, dict) else ():
        kept = [i for i in dict.fromkeys(ids if isinstance(ids, list) else []) if isinstance(i, str) and i in have][:60]
        if lid in lines and kept:
            out[lid] = kept
    return out


def spent(usage, port=None) -> dict:
    """A call's tokens, with what came from the prompt cache and went to it (agent_cost prices those as they are billed).
    A send the provider never reported (it ran out of time, and is billed all the same) is added at the most it can have
    come to, and marked `estimated`."""
    keys = ("input_tokens", "output_tokens", "cache_read", "cache_write")
    got = {k: int(getattr(usage, k, 0) or 0) for k in keys}
    lost_in, lost_out = getattr(getattr(port, "wire", None), "lost", (0, 0))
    got["input_tokens"] += lost_in
    got["output_tokens"] += lost_out
    return {**{k: v for k, v in got.items() if v or k in keys[:2]}, **({"estimated": True} if lost_out else {})}


# ── what one call may take ───────────────────────────────────────────────────
def fits(seconds: float) -> int:
    """How long an answer comes back in this time."""
    return max(0, int((seconds - START_S) * TOKENS_A_S))


def cap_name(sp: dict) -> str:
    """The row of CAPS for a set_plan call."""
    step = sp.get("step")
    if step == "read":
        r = sp.get("reading") or {}
        return "drawing" if r.get("kind") == "drawing" or r.get("file") else "words"
    if step in ("merge", "check"):
        return "list"
    return "fix" if sp.get("stage") and fixing(sp) else "build"


def cap_for(sp: dict, room_s: float) -> Cap:
    """The step's caps in the room there is: never more seconds than are left, never more tokens than come back in them.
    The soft ones shrink by as much, so the web hears early that its parts are too big for this room."""
    c = CAPS[cap_name(sp)]
    hard_s = max(MIN_CALL_S, min(c.hard_s, room_s))
    hard_tokens = min(c.hard_tokens, fits(hard_s))
    return Cap(c.soft_s * hard_s / c.hard_s, hard_s, round(c.soft_tokens * hard_tokens / c.hard_tokens), hard_tokens)


def length_words(cap: Cap) -> str:
    """The soft length, as the model is told it."""
    return f"Keep the whole answer, thinking included, under about {max(MIN_TOKENS, round(cap.soft_tokens, -2))} tokens."


def is_over(cap: Cap, seconds: float, usage: dict | None) -> bool:
    """Past a soft cap: the next part of this kind should be smaller."""
    return seconds > cap.soft_s or int((usage or {}).get("output_tokens") or 0) > cap.soft_tokens


def payload(req: dict, fetch=None) -> tuple[dict, list[dict]]:
    """What Claude reads for one call, and the pictures attached (the marked views first, then the linked pictures)."""
    inp = req["input"]
    sp = inp["setPlan"]
    plan = sp.get("plan") or {}
    images: list[dict] = []
    views = linked_pictures.labelled([{**v, "role": "view"} if isinstance(v, dict) and "asset" in v else
                                      {"asset": v, "role": "view"} for v in (sp.get("views") or [])],
                                     fetch, VIEWS_MAX, VIEW_PX, images, budget_s=PICTURES_BUDGET_S)
    refs = linked_pictures.labelled(refs_for(sp.get("refs")), fetch, PICTURES_MAX, PICTURE_PX, images,
                                    budget_s=PICTURES_BUDGET_S, carry=("sitePlan",), px_key="_px")
    step = sp["step"]
    cameras = cameras_for(plan.get("cameras"))
    moves = moves_for(plan.get("camera_paths"))
    out: dict = {
        "step": step,
        "stepAdds": list(STEP_KINDS.get(step) or kinds()),
        "set": {**{k: plan[k] for k in ("name", "title", "note", "style", "site", "items") if k in plan},
                "phases": phases_of(plan),
                **({"cameras": cameras} if cameras else {}),
                **({"moves": moves} if moves else {})},
        "limits": {"add": ADD_MAX, "set": SET_MAX, "remove": REMOVE_MAX, "why": kit()["proposal"]["whyChars"],
                   "words": WORDS_MAX, "cameras": CAMERAS_ADD_MAX, "phases": phase_max(),
                   "moves": kit()["proposal"]["moveAdd"], "moveKeys": kit()["proposal"]["moveKeys"],
                   "moveSeconds": kit()["proposal"]["moveSeconds"]},
    }
    shown = phase_shown(sp, plan)
    if shown:
        out["phaseShown"] = shown
    names = names_of(plan.get("items"))
    if names:
        out["names"] = names
    if sp.get("round"):
        out["round"] = sp["round"]
    if (sp.get("words") or "").strip():
        out["ask"] = str(sp["words"])[:ASK_MAX]
    if sp.get("issues"):
        out["issues"] = issues_for(sp["issues"])
        out["issuesAre"] = issues_are(sp.get("words"))
    if views:
        out["views"] = views
    if refs:
        out["pictures"] = pictures_for(refs)
    lines = needs_for(sp.get("requirements"))
    if lines:
        out["requirements"] = lines
    if sp.get("stage") in STAGE_WORDS:
        out["stage"] = STAGE_WORDS[sp["stage"]]
    briefed = briefs.for_op(PURPOSE, {"brief": inp.get("brief")} if inp.get("brief") else {})
    if briefed.get("brief"):
        out["brief"] = briefed["brief"]
    ctx = job_context.for_op(PURPOSE, {"context": inp.get("context")} if inp.get("context") else {})
    if ctx.get("context"):
        out["context"] = ctx["context"]
    return out, images


def _kinds(items) -> dict:
    counts: dict = {}
    for c in items or []:
        if isinstance(c, dict):
            counts[str(c.get("kind"))] = counts.get(str(c.get("kind")), 0) + 1
    return counts


def received(req: dict, body: dict | None = None) -> dict:
    """What one set_plan call got, for the job's trace (CloudWatch): counts, roles, parts and kinds only, never a word
    the person wrote, a name or a picture. `body`: the payload Claude read (what was kept after the cuts and the
    picture fetches)."""
    inp = req.get("input") or {}
    sp = inp.get("setPlan") or {}
    plan = sp.get("plan") or {}
    spine = ((inp.get("brief") or {}).get("spine") or {}) if isinstance(inp.get("brief"), dict) else {}
    out: dict = {
        "items": len(plan.get("items") or {}),
        "cameras": len(plan.get("cameras") or {}) if isinstance(plan.get("cameras"), dict) else 0,
        "moves": len(plan.get("camera_paths") or {}) if isinstance(plan.get("camera_paths"), dict) else 0,
        "phase": bool(sp.get("phase")),
        "issues": len(sp.get("issues") or []),
        "ask": bool((sp.get("words") or "").strip()),
        "refs": len(sp.get("refs") or []),
        "refRoles": [str(r.get("role")) for r in sp.get("refs") or [] if isinstance(r, dict)],
        "views": len(sp.get("views") or []),
        **({"lines": len(sp["requirements"])} if sp.get("requirements") else {}),
        **({"stage": sp["stage"]} if sp.get("stage") else {}),
        "briefParts": sorted(k for k, v in spine.items() if v),
        "briefRoute": bool(isinstance(inp.get("brief"), dict) and (inp["brief"].get("route") or {}).get("name")),
        "context": _kinds(inp.get("context")),
    }
    if body is not None:
        out["read"] = {
            "refs": len(body.get("pictures") or []),
            "views": len(body.get("views") or []),
            "cameras": len((body.get("set") or {}).get("cameras") or {}),
            "moves": len((body.get("set") or {}).get("moves") or {}),
            "briefParts": sorted(((body.get("brief") or {}).get("spine") or {}).keys()),
            "context": _kinds(body.get("context")),
        }
    return out


def system_prompt(prompt_dir: Path = PROMPTS, prompt_version: str = PROMPT_VERSION) -> str:
    """The prompt file (without its source header), then the kit (kit_text): the same on every call."""
    body = _COMMENT.sub("", (prompt_dir / f"{prompt_version}.md").read_text()).rstrip()
    return f"{body}\n\n## The kit (set-kit.json)\n\n{kit_text()}\n"


# ── the planners ─────────────────────────────────────────────────────────────
EXAMPLE_PLAN = "set-plan.festival-v2.json"
EXAMPLE_PROPOSAL = "set-proposal.festival-v2.json"


@lru_cache(maxsize=4)
def example(name: str) -> dict:
    return json.loads((contracts_dir() / "examples" / name).read_text())


class PassthroughPlanner:
    """No model: the contracts' example festival (the local relay, the offline e2e). A layout step adds the festival's
    items of that step's kinds the set does not have yet; a change answers the example proposal when the set has every
    item it names, else nothing."""

    model = "passthrough"
    prompt_version = PROMPT_VERSION
    by = "rules"

    def plan(self, req: dict, fetch=None, *, room_s: float | None = None, director: dict | None = None) -> dict:
        sp = req["input"]["setPlan"]
        step = sp["step"]
        items = (sp.get("plan") or {}).get("items") or {}
        if step in LAYOUT_STEPS:
            festival = example(EXAMPLE_PLAN)["items"]
            add = [{"id": k, **{f: v for f, v in it.items() if f not in ("rank", "pinned")}}
                   for k, it in festival.items() if it.get("kind") in STEP_KINDS[step] and k not in items]
            answer = {"proposal": {"add": add}, "words": f"No model here: {STEP_WORDS[step]} of the example festival."}
        else:
            ex = example(EXAMPLE_PROPOSAL)
            named = set(ex.get("set") or {}) | set(ex.get("remove") or [])
            if named <= set(items):
                answer = {"proposal": {k: v for k, v in ex.items() if k != "base_version"},
                          "words": "No model here: the example festival's proposal."}
            else:
                answer = {"proposal": {}, "words": "No model here: nothing proposed for this set."}
        proposal, dropped = settle(answer, sp)
        return {"proposal": proposal, "words": words_with(answer["words"], dropped, bool(changes_in(proposal))),
                "dropped": dropped,
                "_model": self.model, "_effort": None, "_usage": None, "_latencyMs": 0,
                "_received": received(req, payload(req, None)[0])}


class SetPlanner:
    """Claude on the director's model port: one call a step of a round, inside what is left of the request's room."""

    prompt_version = PROMPT_VERSION
    by = "claude"

    def __init__(self, port, prompt_dir: Path = PROMPTS, prompt_version: str = PROMPT_VERSION, model: str | None = None,
                 effort: str | None = None, fix_effort: str | None = None, max_tokens: int = MAX_TOKENS,
                 clock=time.monotonic):
        self.port = port
        self.prompt_version = prompt_version
        self.defaults = (model or PLAN_MODEL, effort or LAYOUT_EFFORT, fix_effort or FIX_EFFORT)
        self.director: dict = {}
        self.max_tokens = max_tokens
        self.clock = clock
        self.system = system_prompt(prompt_dir, prompt_version)
        self.schema = output_schema()

    @property
    def model(self) -> str:
        return self.director.get("setPlanModel") or self.defaults[0]

    def use_config(self, director: dict | None) -> None:
        """config.json's director block (setPlanModel, efforts.set_plan, efforts.set_fix); absent, the defaults."""
        self.director = dict(director or {})

    def plan(self, req: dict, fetch=None, *, room_s: float | None = None, director: dict | None = None) -> dict:
        """One call. A failure is raised with what it spent (e.usage) and its model (e.model)."""
        from director.model import Usage

        started = self.clock()
        deadline = started + (ROOM_S if room_s is None else float(room_s))
        sp = req["input"]["setPlan"]
        if director is not None:
            self.use_config(director)
        used = route(sp, self.director, self.defaults)
        body, images = payload(req, fetch)
        t0 = self.clock()
        cap = cap_for(sp, deadline - SETTLE_S - t0)
        if sp.get("stage"):
            body["length"] = length_words(cap)
        got = received(req, body)
        usage = Usage()
        port = call_port(self.port, min(deadline - SETTLE_S, t0 + cap.hard_s), self.clock, cap.hard_tokens)
        try:
            answer = port.call(PURPOSE, self.system, body, self.schema, usage=usage,
                               attribution=req.get("jobId", PURPOSE), images=images or None, vision=bool(images),
                               model=used["model"], max_tokens=min(self.max_tokens, CAPS[cap_name(sp)].hard_tokens),
                               effort=used["effort"])
        except Exception as e:
            e.usage = spent(usage, port)
            e.model = used["model"]
            e.received = got
            raise
        secs, tokens = self.clock() - t0, spent(usage, port)
        proposal, dropped = settle(answer, sp)
        return {"proposal": proposal, "words": words_with(answer.get("words") or "", dropped, bool(changes_in(proposal))),
                "dropped": dropped, "meets": settle_meets(answer.get("meets"), sp, proposal),
                "_model": used["model"], "_effort": used["effort"], "_usage": tokens,
                "_latencyMs": round(secs * 1000), "_received": got, "_over": is_over(cap, secs, tokens)}


PROMPT_SCHEMA = (PURPOSE, "set_read", "set_merge", "set_check")


class _PromptSchema:
    """A port's routes, with the schema in the prompt for the Set agent's calls (open maps: no grammar takes them)."""

    def __init__(self, routes):
        self.routes = routes

    def resolve(self, purpose: str, vision: bool = False):
        import dataclasses
        route = self.routes.resolve(purpose, vision=vision)
        return dataclasses.replace(route, schema="prompt") if purpose in PROMPT_SCHEMA else route

    def __getattr__(self, name):
        return getattr(self.routes, name)


def _input_tokens(kw: dict) -> int:
    """About what a send's input comes to, on the high side."""
    chars = len(kw.get("system") or "") + len(json.dumps(kw.get("schema") or {})) + sum(len(t.get("text") or "") for t in kw.get("turns") or [])
    return chars // CHARS_A_TOKEN + sum(_picture_tokens(im) for t in kw.get("turns") or [] for im in t.get("images") or [])


def _picture_tokens(im: dict) -> int:
    from PIL import Image

    from docread import PDF, count_pages
    try:
        data = base64.b64decode(im["data"])
        if im["media_type"] == PDF:
            return max(1, count_pages(data)) * PAGE_TOKENS
        w, h = Image.open(io.BytesIO(data)).size
        return min(PICTURE_TOKENS, math.ceil(w * h / PIXELS_A_TOKEN))
    except Exception:
        return PICTURE_TOKENS


class _CappedWire:
    """One job's sends on the port's wire. The port asks a second time when an answer does not match its schema: the
    answers stay under the job's token cap together, and each is kept to what comes back in the time it is given. `lost`:
    (tokens in, tokens out) of the sends no usage came back for, at the most they can be (spent)."""

    def __init__(self, wire, most: int):
        self.inner, self.api = wire, wire.api
        self.left, self.lost = most, (0, 0)

    def __getattr__(self, name):
        return getattr(self.inner, name)

    def send(self, **kw):
        from director.model import ModelError

        most = min(int(kw["max_tokens"]), self.left, fits(kw["timeout"]))
        if most < MIN_TOKENS:
            raise ModelError(f"{kw.get('purpose')}: no room is left for an answer", "timeout")
        worst = (self.lost[0] + _input_tokens(kw), self.lost[1] + most)
        try:
            reply = self.inner.send(**{**kw, "max_tokens": most})
        except Exception as e:
            if isinstance(e, TimeoutError) or getattr(e, "kind", None) == "timeout":
                self.lost = worst
            raise
        if reply.usage is None:
            self.lost = worst
        self.left -= int(reply.usage[1]) if reply.usage else most
        return reply


def call_port(port, deadline: float, clock=time.monotonic, most: int = MAX_TOKENS):
    """The model port for one call that must end by `deadline` (on `clock`): each attempt's timeout is what is left
    (never under MIN_CALL_S), its answer is no longer than comes back in that, and all of them than `most` (_CappedWire), the SDK makes no retries of its
    own (a retry would run past the room), and the schema goes in the prompt (_PromptSchema). A port with no timeout of
    its own (a test double) is used as it is."""
    from director.model import AnthropicWire

    if not isinstance(getattr(port, "timeout", None), (int, float)):
        return port
    out = copy.copy(port)
    if getattr(port, "routes", None) is not None:
        out.routes = _PromptSchema(port.routes)

    def call(self, *a, max_tokens: int = most, **kw):  # (so the port's own log says the cap that held)
        return type(port).call(self, *a, max_tokens=max(1, min(max_tokens, fits(self.timeout))), **kw)

    left = type(f"Deadline{type(port).__name__}", (type(port),),
                {"timeout": property(lambda self: max(MIN_CALL_S, deadline - clock()), lambda self, v: None), "call": call})
    out.__class__ = left
    out.__dict__.pop("timeout", None)
    wire = getattr(port, "wire", None)
    client = getattr(wire, "client", None)
    if isinstance(wire, AnthropicWire) and client is not None and hasattr(client, "with_options"):
        one = copy.copy(wire)
        one.client = client.with_options(max_retries=0)
        out.wire = one
    if wire is not None:
        out.wire = _CappedWire(out.wire, most)
    return out


def make(director) -> PassthroughPlanner | SetPlanner:
    """The planner on the director's model port, or the passthrough when the relay has no model."""
    inner = getattr(director, "director", director)
    port = getattr(inner, "port", None)
    return PassthroughPlanner() if port is None else SetPlanner(port)
