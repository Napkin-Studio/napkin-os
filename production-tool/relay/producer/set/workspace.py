"""The set a run works on: its own copy, taken when the run starts, never the project document (the person may be
editing that). Every change goes through the Set engine's pin-checked path (applyProposal) in the worker, on a copy
first; it is kept only when all of it is kept. A pinned item moved, an edit against an old version, a change the
engine keeps only in part: each is refused whole, with nothing changed.

The run ends with one proposal, the difference between the copy it started from and the copy it ends with (the web's
planDiff), which the browser applies as one undo step, as it applies a set_plan answer.

What is kept (Folder: on disk, or the run's prefix in S3), as one object so a crash leaves it whole or not at all:

    set.json    {"start": the set as it was, "set": the set now, "applied": {key: what apply gave back}}

A set is the document's Set entity as the run needs it: {name, v, site, items, cameras?, phases?, requirements?}.
The ops a tool hands back (Result.ops), one of each at most:

    {"proposal": {set?, add?, remove?, why?, site?, phases?, cameras?, scale?}}   the Builder's change of the set
    {"meets": {line id: [item ids]}}                                           which items stand for a line
    {"needs": {"put": [line, ...], "remove": [line id, ...]}}                    the Reader's list of needs"""

from __future__ import annotations

import copy
import json
from functools import lru_cache

from contracts_dir import contracts_dir

from ..folder import Folder
from ..sources import ToolError
from ..tools import Effect
from .engine import Engine

NEEDS = "needs"             # the part a person approves: no tool changes it after that
BINDINGS = "bindings"       # which items stand for a line: the Builder's, and not part of what was approved
PROPOSAL_KEYS = ("set", "add", "remove", "why", "site", "phases", "cameras", "scale")


@lru_cache(maxsize=1)
def placing() -> frozenset[str]:
    """The fields that put an item somewhere else, turn it or size it (set-kit.json pins.fields): a change to one is a move."""
    kit = json.loads((contracts_dir() / "set-kit.json").read_text())
    return frozenset(f for fields in kit["pins"]["fields"].values() for f in fields)


def as_set(plan: dict) -> dict:
    """A set-plan (contracts/set-plan.schema.json) or a Set entity, as the run keeps it."""
    if not isinstance(plan, dict) or not isinstance(plan.get("site"), dict) or not isinstance(plan.get("items"), dict):
        raise ValueError("A set is a set-plan or a Set entity: { site, items, ... } with items keyed by id.")
    out = {"name": plan.get("name") or "Set", "v": int(plan.get("v", plan.get("version", 0)) or 0), "site": plan["site"],
           "items": plan["items"]}
    for k in ("cameras", "phases", "requirements"):
        if plan.get(k):
            out[k] = plan[k]
    return copy.deepcopy(out)


def _count(changes: dict) -> int:
    cams = changes.get("cameras") or {}
    return (len(changes.get("set") or {}) + len(changes.get("add") or []) + len(changes.get("remove") or [])
            + bool(changes.get("site")) + bool(changes.get("phases"))
            + len(cams.get("set") or {}) + len(cams.get("add") or []) + len(cams.get("remove") or []))


class SetWorkspace:
    def __init__(self, folder: Folder, engine: Engine, start: dict | None = None):
        self.folder, self.engine = folder, engine
        raw = folder.read("set.json")
        if raw is None:
            if start is None:
                raise ValueError("This run has no set yet: give the set it starts from.")
            s = as_set(start)
            self.data = {"start": s, "set": copy.deepcopy(s), "applied": {}}
            self._save()
        else:
            self.data = json.loads(raw)

    def _save(self) -> None:
        self.folder.write("set.json", json.dumps(self.data, ensure_ascii=False, allow_nan=False).encode())

    @property
    def set(self) -> dict:
        return self.data["set"]

    # ── workflow.Workspace ──
    def version(self) -> str:
        return str(self.set["v"])

    def view(self) -> dict:
        return self.set

    def applied(self, key: str):
        return self.data["applied"].get(key)

    def effects(self, ops: list) -> list[Effect]:
        out: list[Effect] = []
        now = self.set
        for op in self._read(ops):
            if "proposal" in op:
                now, made = self._try(now, op["proposal"], keep=True)
                out += self._proposal_effects(made)
            elif "meets" in op:
                out += self._meets(now, op["meets"], None)
            else:
                out += self._needs(now, op["needs"], None)
        return out

    def apply(self, ops: list, key: str, version: str):
        if key in self.data["applied"]:
            return self.data["applied"][key]
        if version != self.version():
            raise ToolError("The set changed after you looked at it. Look again, then make your change. Nothing was changed.")
        now, said = copy.deepcopy(self.set), []
        for op in self._read(ops):
            if "proposal" in op:
                got, out = self._try(now, op["proposal"], keep=True)
                now = got
                said.append(f"{out['applied']} change{'s' * (out['applied'] != 1)} made")
                if out.get("after"):
                    said.append(f"the engine now finds {out['after']['issues']['error']} errors and {out['after']['issues']['warn']} warnings")
            elif "meets" in op:
                self._meets(now, op["meets"], now)
                said.append("the lines are bound")
            else:
                self._needs(now, op["needs"], now)
                said.append("the list is written")
        # one version on, whatever changed, so a change made against the old one is refused
        now["v"] = int(self.set["v"]) + 1
        self.data = {**self.data, "set": now, "applied": {**self.data["applied"], key: "; ".join(said) + "."}}
        self._save()
        return self.data["applied"][key]

    # ── what the run hands back ──
    def result(self) -> dict:
        """One proposal against the set the run started from, and the list of needs as the run left it."""
        proposal = self.engine.call("diff", before=self.data["start"], after=self.set)
        needs = {}
        for lid, line in (self.set.get("requirements") or {}).items():
            needs[lid] = {**line, "sources": [{k: v for k, v in s.items() if k not in ("file", "page")} for s in line.get("sources") or []]}
        return {"proposal": proposal, "requirements": needs}

    # ── the parts ──
    @staticmethod
    def _read(ops) -> list[dict]:
        if not isinstance(ops, list) or not ops:
            raise ToolError("That would change nothing.")
        for op in ops:
            if not isinstance(op, dict) or len(op) != 1 or next(iter(op)) not in ("proposal", "meets", "needs"):
                raise ToolError("That change cannot be read, so nothing was changed.")
        return ops

    def _try(self, at: dict, proposal: dict, keep: bool = False) -> tuple[dict, dict]:
        """The proposal made on a copy by the engine; refused whole unless all of it is kept."""
        if not isinstance(proposal, dict) or set(proposal) - set(PROPOSAL_KEYS):
            raise ToolError("That change cannot be read, so nothing was changed.")
        out = self.engine.call("apply" if keep else "effects", set=at, proposal={**proposal, "base_version": at["v"]})
        if out["stale"]:
            raise ToolError("The set changed after you looked at it. Look again, then make your change. Nothing was changed.")
        if out["refused"]:
            why = "; ".join(i["msg"] for i in out["refused"][:6])
            raise ToolError(f"The engine refused part of it, so none of it was made: {why}")
        if not out["applied"]:
            raise ToolError("That would change nothing.")
        want = {k: proposal[k] for k in ("set", "add", "remove", "site", "phases", "cameras") if proposal.get(k)}
        if not proposal.get("scale") and _count(out["changes"]) < _count(want):
            raise ToolError("The engine would keep only part of it, so none of it was made. Change less at a time, "
                            "or look at what try_change says.")
        return (out.get("set") if keep else at), out

    def _proposal_effects(self, out: dict) -> list[Effect]:
        items, ch, effects = self.set["items"], out["changes"], []
        for iid, fields in (ch.get("set") or {}).items():
            pinned = bool(items.get(iid, {}).get("pinned"))
            effects.append(Effect("move" if set(fields) & placing() else "edit", iid, "set", pinned))
        effects += [Effect("make", a["id"], "set") for a in ch.get("add") or []]
        effects += [Effect("delete", iid, "set", bool(items.get(iid, {}).get("pinned"))) for iid in ch.get("remove") or []]
        if ch.get("site"):
            effects.append(Effect("edit", "@site", "set"))
        if ch.get("phases"):
            effects.append(Effect("edit", "@phases", "set"))
        cams = ch.get("cameras") or {}
        effects += [Effect("move", f"@cam:{c}", "set") for c in cams.get("set") or {}]
        effects += [Effect("make", f"@cam:{c['id']}", "set") for c in cams.get("add") or []]
        effects += [Effect("delete", f"@cam:{c}", "set") for c in cams.get("remove") or []]
        return effects

    @staticmethod
    def _meets(at: dict, meets: dict, write: dict | None) -> list[Effect]:
        needs = at.get("requirements") or {}
        out = []
        for lid, ids in meets.items():
            if lid not in needs:
                raise ToolError(f"There is no line {lid[:80]} on the list. Nothing was changed.")
            gone = [i for i in ids if i not in at["items"] and i not in (at.get("cameras") or {})]
            if gone:
                raise ToolError(f"{', '.join(gone[:5])}: not in the set. Nothing was changed.")
            out.append(Effect("edit", lid, BINDINGS))
            if write is not None:
                write["requirements"][lid]["items"] = list(dict.fromkeys(ids))[:60]
        return out

    @staticmethod
    def _needs(at: dict, needs: dict, write: dict | None) -> list[Effect]:
        have = at.get("requirements") or {}
        out = [Effect("edit" if line["id"] in have else "make", line["id"], NEEDS) for line in needs.get("put") or []]
        for lid in needs.get("remove") or []:
            if lid not in have:
                raise ToolError(f"There is no line {lid[:80]} on the list. Nothing was changed.")
            out.append(Effect("delete", lid, NEEDS))
        if write is not None:
            lines = dict(write.get("requirements") or {})
            for lid in needs.get("remove") or []:
                lines.pop(lid, None)
            for line in needs.get("put") or []:
                lid = line["id"]
                lines[lid] = {**({"items": lines[lid]["items"]} if lines.get(lid, {}).get("items") else {}),
                              **{k: v for k, v in line.items() if k != "id"}}
            write["requirements"] = lines
        return out
