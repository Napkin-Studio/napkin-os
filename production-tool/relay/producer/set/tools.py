"""The Set tools (features/producer-run-host.clan). Every number comes from the Set engine in the worker (engine.py):
these only shape what goes in and cut what comes out. Reads are for every role; change_set is the Builder's and
write_needs the Reader's, and neither changes anything itself: each hands back ops the harness makes through the
workspace (workspace.py), which refuses a change whole unless the engine keeps all of it.

A tool reads the set from ctx.view, the workspace's set as it is now (a copy)."""

from __future__ import annotations

import json
from functools import lru_cache

from contracts_dir import contracts_dir

from ..shared import _obj
from ..sources import ToolError
from ..tools import ROLES, Ctx, Result, Tool
from .engine import Engine, EngineError

STAGES = ("site", "ground", "structures", "inside", "people", "cameras")
PAGE = 80
ID = {"type": "string", "pattern": "^[A-Za-z0-9_]{1,64}$", "description": "An item's id."}
WHY = {"type": "string", "minLength": 3, "maxLength": 300, "description": "Why, in one plain sentence the person can read."}
NUM = {"type": "number", "exclusiveMinimum": 0}
POINT = {"type": "array", "items": {"type": "number"}, "minItems": 2, "maxItems": 2, "description": "[x, z] in metres from the site's middle"}


@lru_cache(maxsize=1)
def kit() -> dict:
    return json.loads((contracts_dir() / "set-kit.json").read_text())


@lru_cache(maxsize=1)
def _fields() -> tuple[str, ...]:
    """Every field an item of any kind may have (set-kit.json), less pinned: only a person pins."""
    k, names = kit(), set()
    for spec in k["kinds"].values():
        names |= set(spec.get("fields") or {})
    for shape in k["common"].values():
        names |= set(shape)
    return tuple(sorted(names - {"pinned", "id", "kind", "rank"}))


def _open_fields() -> dict:
    """The fields of an item, each any value: the engine checks each against its kind (and says why it refuses)."""
    return {"type": "object", "properties": {f: {} for f in _fields()}, "additionalProperties": False,
            "description": "Fields as kit_kinds gives them for the kind. null takes a field out."}


@lru_cache(maxsize=1)
def change_input() -> dict:
    cam_fields = tuple(sorted(kit()["shapes"]["camera"]["fields"]))
    item = {"type": "object", "additionalProperties": False, "required": ["id", "kind", "why"],
            "properties": {"id": ID, "kind": {"enum": sorted(kit()["kinds"])}, "why": WHY, **{f: {} for f in _fields()}}}
    camera = {"type": "object", "additionalProperties": False, "required": ["id"],
              "properties": {"id": ID, **{f: {} for f in cam_fields}}}
    phase = _obj(("id", "name"), id=ID, name={"type": "string", "minLength": 1, "maxLength": 80},
                 start={"type": "string", "maxLength": 10}, end={"type": "string", "maxLength": 10}, note={"type": "string", "maxLength": 300})
    return _obj(
        add={"type": "array", "maxItems": 60, "items": item, "description": "New items: an id of your own, the kind and its fields."},
        change={"type": "array", "maxItems": 60, "items": _obj(("item", "fields", "why"), item=ID, fields=_open_fields(), why=WHY)},
        remove={"type": "array", "maxItems": 60, "items": _obj(("item", "why"), item=ID, why=WHY), "description": "Only items this run made."},
        site=_obj((), w=NUM, d=NUM),
        phases={"type": "array", "minItems": 1, "maxItems": 12, "items": phase, "description": "The whole list of phases, in order."},
        cameras=_obj((), add={"type": "array", "maxItems": 24, "items": camera},
                     change={"type": "array", "maxItems": 24, "items": _obj(("camera", "fields"), camera=ID, fields={
                         "type": "object", "additionalProperties": False, "properties": {f: {} for f in cam_fields}})},
                     remove={"type": "array", "maxItems": 24, "items": ID}),
        scale=_obj(("by",), by={"type": "number", "minimum": 0.01, "maximum": 100}, about=POINT),
    )


def proposal_of(a: dict) -> dict:
    """The tool's change, in the engine's proposal shape (set-plan.schema.json $defs.patch, without base_version)."""
    out, why = {}, {}
    if a.get("add"):
        out["add"] = [{k: v for k, v in x.items() if k != "why"} for x in a["add"]]
        why |= {x["id"]: x["why"] for x in a["add"]}
    if a.get("change"):
        sets: dict = {}
        for c in a["change"]:
            sets.setdefault(c["item"], {}).update(c["fields"])
            why[c["item"]] = c["why"]
        out["set"] = sets
    if a.get("remove"):
        out["remove"] = [r["item"] for r in a["remove"]]
        why |= {r["item"]: r["why"] for r in a["remove"]}
    if why:
        out["why"] = why
    for k in ("site", "phases", "scale"):
        if a.get(k):
            out[k] = a[k]
    if cams := a.get("cameras"):
        c = {}
        if cams.get("add"):
            c["add"] = cams["add"]
        if cams.get("change"):
            c["set"] = {x["camera"]: x["fields"] for x in cams["change"]}
        if cams.get("remove"):
            c["remove"] = cams["remove"]
        if c:
            out["cameras"] = c
    if not out or set(out) == {"why"}:
        raise ToolError("That would change nothing.")
    return out


LINE_FACTS = dict(kind={"type": "string", "maxLength": 40, "description": "The kit kind that would stand for it, if one does."},
                  count={"type": "integer", "minimum": 0, "maximum": 100_000}, w=NUM, d=NUM, h=NUM, qty=NUM, unit={"enum": ["m", "m²"]},
                  at=POINT, places={"type": "array", "maxItems": 130, "items": POINT}, points={"type": "array", "maxItems": 200, "items": POINT})
LINE = _obj(("id", "what", "type", "stage", "basis", "file", "page"),
            id={"type": "string", "pattern": "^r_[a-z0-9_]{1,60}$", "description": "r_ and a short name of your own, e.g. r_main_stage."},
            what={"type": "string", "minLength": 2, "maxLength": 200}, type={"enum": ["need", "rule", "cannot", "conflict"]},
            stage={"enum": list(STAGES)}, basis={"enum": ["stated", "measured", "assumed"]},
            file={"type": "string", "maxLength": 64, "description": "The file it comes from, as list_files gives it."},
            page={"type": "integer", "minimum": 1}, says={"type": "string", "maxLength": 300, "description": "What the file says, in its own words."},
            why={"type": "string", "maxLength": 300}, **LINE_FACTS)


def _line(ctx: Ctx, line: dict) -> dict:
    """A line as the set keeps it (set.schema.json $defs.requirement), with the file and page it is from."""
    s = ctx.sources.get(line["file"])
    if line["page"] > len(s.pages):
        raise ToolError(f"{line['id']}: {s.name} has {len(s.pages)} pages.")
    out = {k: v for k, v in line.items() if k not in ("file", "page", "says")}
    out["sources"] = [{"name": s.name[:200], "where": f"page {line['page']}", **({"says": line["says"]} if line.get("says") else {}),
                       "file": s.id, "page": line["page"]}]
    return out


def set_tools(engine: Engine) -> list[Tool]:
    def call(op, **args):
        try:
            return engine.call(op, **args)
        except EngineError as e:
            raise ToolError(str(e)) from None

    def overview(ctx, a):
        v, m = call("view", set=ctx.view), call("measure", set=ctx.view)
        groups: dict = {}
        for it in v["items"]:
            groups[it.get("group") or "other"] = groups.get(it.get("group") or "other", 0) + 1
        return Result({"version": v["version"], "site": v["site"], "site_needed": m["site_needed"], "items": len(v["items"]),
                       "by_group": groups, "cameras": v["cameras"], "phases": v["phases"], "people": v["people"],
                       "issues": v["issues"], "needs": m["tally"]}, looked=("the set",))

    def list_items(ctx, a):
        items = [it for it in call("view", set=ctx.view)["items"]
                 if a.get("kind") in (None, it["kind"]) and a.get("group") in (None, it.get("group"))]
        start = a.get("start", 0)
        return Result({"found": len(items), "start": start, "items": items[start:start + PAGE]}, looked=("the set",))

    def read_item(ctx, a):
        it = ctx.view["items"].get(a["item"])
        if it is None:
            raise ToolError("There is no item with that id. Use list_items.")
        built = next((x for x in call("view", set=ctx.view)["items"] if x["id"] == a["item"]), {})
        issues = [i for i in call("check", set=ctx.view)["issues"] if i["id"] == a["item"] or a["item"] in (i.get("ids") or [])]
        return Result({"id": a["item"], **it, "built": {k: built.get(k) for k in ("group", "facts", "h")}, "issues": issues[:10]},
                      looked=(f"item {a['item']}",))

    def kit_kinds(ctx, a):
        k = kit()
        if a.get("kind"):
            spec = k["kinds"].get(a["kind"])
            if spec is None:
                raise ToolError("There is no such kind. Use kit_kinds without a kind to see them.")
            takes = {t: k["common"][t] for t in spec.get("takes") or [] if t in k["common"]}
            return Result({"kind": a["kind"], **spec, "common": takes, "pins": "only a person pins"})
        return Result({"kinds": {n: s.get("group") for n, s in k["kinds"].items()},
                       "production_kit": [{x2: e[x2] for x2 in ("id", "kind", "label", "catalog", "fields")} for e in k["production_kit"]],
                       "site": "metres; x east, z south, from the site's middle; the site is w by d"})

    def check_set(ctx, a):
        return Result(call("check", set=ctx.view), looked=("the engine's checks",))

    def measure_needs(ctx, a):
        m = call("measure", set=ctx.view, **({"stage": a["stage"]} if a.get("stage") else {}))
        return Result(m, looked=("the list of needs, measured",))

    def measure_gap(ctx, a):
        m = call("measure", set=ctx.view)
        line = next((x for x in m["lines"] if x["id"] == a["line"]), None)
        if line is None:
            raise ToolError("There is no line with that id. Use measure_needs.")
        return Result(line, looked=(f"line {a['line']}",))

    def quantities(ctx, a):
        return Result(call("quantities", set=ctx.view, **({"ids": a["items"]} if a.get("items") else {})), looked=("quantities",))

    def try_change(ctx, a):
        proposal = proposal_of(a)
        out = call("apply", set=ctx.view, proposal={**proposal, "base_version": ctx.view["v"]})
        after = None
        if out["applied"] and not out["stale"]:
            before = {x["id"]: x["status"] for x in call("measure", set=ctx.view)["lines"]}
            now = call("measure", set=out["set"])["lines"]
            after = [{"line": x["id"], "was": before.get(x["id"]), "now": x["status"], "why": x["why"]} for x in now if before.get(x["id"]) != x["status"]]
        kept = not out["stale"] and not out["refused"] and out["applied"] > 0
        return Result({"would_be_made": kept, "stale": out["stale"], "refused": out["refused"], "changes": out["changes"],
                       "issues_after": out["after"], "needs_that_change": after,
                       "note": "Nothing was changed. change_set makes it only if all of it is kept."}, looked=("a dry run",))

    def change_set(ctx, a):
        ops = []
        if any(a.get(k) for k in ("add", "change", "remove", "site", "phases", "cameras", "scale")):
            ops.append({"proposal": proposal_of(a)})
        if a.get("meets"):
            ops.append({"meets": {m["line"]: m["items"] for m in a["meets"]}})
        if not ops:
            raise ToolError("That would change nothing.")
        return Result("Sent to the engine.", ops=ops)

    def write_needs(ctx, a):
        put = [_line(ctx, line) | {"id": line["id"]} for line in a.get("put") or []]
        if not put and not a.get("remove"):
            raise ToolError("That would change nothing.")
        return Result("Written.", ops=[{"needs": {"put": put, "remove": a.get("remove") or []}}])

    meets = {"type": "array", "maxItems": 60, "items": _obj(("line", "items"), line={"type": "string", "maxLength": 64},
                                                              items={"type": "array", "minItems": 1, "maxItems": 60, "items": ID}),
             "description": "Which items stand for a line of the list (measure_needs shows the lines)."}
    change = change_input()
    return [
        Tool("set_overview", "The set at a glance: its site, how many items of each group, cameras, phases, the engine's issue "
             "count, and the list of needs measured (met, partly, missing). Start here.", _obj(), "read", ROLES, overview),
        Tool("list_items", f"The items of the set, {PAGE} at a time: id, kind, name, facts as built, place, pinned.",
             _obj((), kind={"type": "string", "maxLength": 40}, group={"enum": ["structures", "rows", "paths", "people", "dressing"]},
                  start={"type": "integer", "minimum": 0}), "read", ROLES, list_items),
        Tool("read_item", "One item whole: every field, what was built of it, and the engine's issues about it.",
             _obj(("item",), item=ID), "read", ROLES, read_item),
        Tool("kit_kinds", "The kit: every kind and the production kit's pieces; with a kind, its fields, units and limits.",
             _obj((), kind={"type": "string", "maxLength": 40}), "read", ROLES, kit_kinds),
        Tool("check_set", "The engine's checks of the set as built (lanes, overlaps, the site edge, crowds), errors first, each "
             "with its fix when it has one.", _obj(), "read", ROLES, check_set),
        Tool("measure_needs", "Each line of the list of needs measured against the set as built: met, partly, missing or unknown "
             "(nothing can measure it), and why. Also the site size the list needs.",
             _obj((), stage={"enum": list(STAGES)}), "read", ROLES, measure_needs),
        Tool("measure_gap", "One line of the list measured: what it asks for, what is there, and the gap.",
             _obj(("line",), line={"type": "string", "maxLength": 64}), "read", ROLES, measure_gap),
        Tool("quantities", "What the set needs, counted by the engine (panels, metres, pieces), for the whole set or some items.",
             _obj((), items={"type": "array", "maxItems": 200, "items": ID}), "read", ROLES, quantities),
        Tool("try_change", "A dry run of a change: what the engine would keep and refuse, the issues after it, and which lines of "
             "the list it would change. Nothing is changed.", change, "read", ROLES, try_change),
        Tool("change_set", "Change the set: add items, change fields, remove items this run made, the site size, the phases, the "
             "cameras or a scale; and say which items stand for a line (meets). All of it is made, or none: a pinned item, an "
             "old version or a change the engine would keep only in part refuses the whole call.",
             {**change, "properties": {**change["properties"], "meets": meets}}, "change", ("builder",), change_set),
        Tool("write_needs", "Write lines of the list of needs: each one thing the job needs, with its numbers, the stage it is "
             "built in, and the file and page it comes from. A line with the same id is written over.",
             _obj((), put={"type": "array", "maxItems": 60, "items": LINE}, remove={"type": "array", "maxItems": 60, "items": {"type": "string", "maxLength": 64}}),
             "change", ("reader",), write_needs),
    ]


NAMES = ("set_overview", "list_items", "read_item", "kit_kinds", "check_set", "measure_needs", "measure_gap", "quantities", "try_change")
