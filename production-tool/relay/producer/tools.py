"""A tool, and the gate every call passes before it runs. The model's word is never taken for who it is, whose work
this is or what a call would do: the role and the scope are ours, and what an edit does is asked of the workspace."""

from __future__ import annotations

import re
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass, field
from typing import Any

import jsonschema

from .sources import Library, Scope, ToolError

MAKERS = ("reader", "builder")
JUDGES = ("checker", "critic")
ROLES = MAKERS + JUDGES
EFFECTS = ("read", "change", "spend")
# No tool may be for these: they are a person's to do. (A name is only a first check; what counts is that no such
# tool is written, and that a tool can change things only through the workspace.)
NEVER = {"send", "share", "publish", "lock", "unlock", "email", "upload", "download", "fetch", "browse", "http", "shell",
         "bash", "exec", "eval", "deploy"}
# An input may not name whose work it is, or an address: our code says that when the run starts.
OURS = {"tenant", "client", "campaign", "brand", "workspace", "scope", "url", "uri"}
NAME = re.compile(r"[a-z][a-z0-9_]{0,63}")
WHY = {"type": "string", "minLength": 3, "maxLength": 300,
       "description": "Why you make this call, in one plain sentence. The person can read it."}


@dataclass(frozen=True)
class Result:
    data: Any = None                                    # JSON, handed to Claude
    images: tuple[tuple[str, bytes], ...] = ()          # (media type, bytes)
    looked: tuple[str, ...] = ()                        # what was looked at, for the record
    ops: list | None = None                             # the edits a change or spend tool wants made
    usd: float | None = None                            # what a spend tool really cost; None: the worst case
    signal: dict | None = None                          # for the harness itself (shared.py)


@dataclass(frozen=True)
class Ctx:
    """All a tool is given. `view` is a fresh copy: changing it changes nothing."""
    scope: Scope
    role: str
    step: str
    key: str                        # this call's own key; a spend tool sends it to the provider
    sources: Library
    approved: Mapping[str, Any]     # what the person approved, by part
    notes: Mapping[str, str]
    _view: Callable[[], Any] = field(repr=False)

    @property
    def view(self) -> Any:
        return self._view()


@dataclass(frozen=True)
class Tool:
    name: str
    description: str
    input: dict
    effect: str
    roles: tuple[str, ...]
    run: Callable[[Ctx, dict], Result]
    price: Callable[[Ctx, dict], float] | None = None               # spend: the most this call can cost, USD
    found: Callable[[Ctx, str], Result | None] | None = None        # spend: what an earlier try made, by its key
    timeout: float = 60.0


@dataclass(frozen=True)
class Effect:
    """One thing an edit would really do, said by the workspace, side effects included. Use "move" for anything that
    puts an item somewhere else. `part` is the part of the work it is in, such as the list a person approves."""
    kind: str               # make | edit | move | delete
    id: str
    part: str = ""
    pinned: bool = False


def _words(name: str) -> set[str]:
    return set(re.sub(r"([a-z])([A-Z])", r"\1_\2", name).lower().split("_"))


def _closed(schema: Any, where: str) -> None:
    """Every object in an input schema says all it takes, and none of it is ours to say."""
    if isinstance(schema, list):
        for s in schema:
            _closed(s, where)
    if not isinstance(schema, dict):
        return
    if "$ref" in schema:
        raise ValueError(f"{where}: write the input out, without $ref")
    if (schema.get("type") == "object" or "properties" in schema) and schema.get("additionalProperties") is not False:
        raise ValueError(f"{where}: every object of the input needs additionalProperties: false")
    for name, sub in (schema.get("properties") or {}).items():
        if _words(name) & OURS:
            raise ValueError(f"{where}: {name!r} is not Claude's to say; it is bound when the run starts")
        _closed(sub, where)
    for key, sub in schema.items():
        if key not in ("properties", "enum", "const", "default", "examples"):
            _closed(sub, where)


class Registry:
    def __init__(self, tools: Iterable[Tool]):
        self.tools: dict[str, Tool] = {}
        for t in tools:
            if not NAME.fullmatch(t.name) or t.name in self.tools:
                raise ValueError(f"{t.name!r}: a tool needs a plain name of its own")
            if _words(t.name) & NEVER:
                raise ValueError(f"{t.name}: Claude never does this")
            if t.effect not in EFFECTS or not t.roles or not set(t.roles) <= set(ROLES):
                raise ValueError(f"{t.name}: say its effect ({', '.join(EFFECTS)}) and its roles ({', '.join(ROLES)})")
            if t.effect != "read" and set(t.roles) & set(JUDGES):
                raise ValueError(f"{t.name}: the Checker and the Critic only read")
            if (t.effect == "spend") != (t.price is not None):
                raise ValueError(f"{t.name}: a tool that spends, and only that, says its worst price")
            if t.input.get("type") != "object" or "why" in (t.input.get("properties") or {}):
                raise ValueError(f"{t.name}: the input is an object, and `why` is added to it here")
            _closed(t.input, t.name)
            jsonschema.Draft202012Validator.check_schema(t.input)
            self.tools[t.name] = t

    def offered(self, role: str, names: Iterable[str]) -> list[Tool]:
        """The tools of these names this role may use, always in the same order (the prompt cache, and Claude's
        thinking, are tied to it)."""
        return sorted((self.tools[n] for n in set(names) if role in self.tools[n].roles), key=lambda t: t.name)

    def check(self, role: str, offered: Iterable[Tool], name: str, given: Any) -> tuple[Tool, dict, str]:
        """The gate: the tool, its input and the reason given, or a ToolError saying why not."""
        tool = self.tools.get(name)
        if tool is None:
            raise ToolError(f"There is no tool called {name[:80]}. If nothing here does what you need, use stuck.")
        if role not in tool.roles:
            raise ToolError(f"{name} is not a tool the {role.capitalize()} may use.")
        if tool not in offered:
            raise ToolError(f"{name} is not used in this step.")
        errors = sorted(jsonschema.Draft202012Validator(with_why(tool.input)).iter_errors(given), key=lambda e: list(e.path))
        if errors:
            said = "; ".join(f"{'/'.join(map(str, e.path)) or 'input'}: {e.message[:200]}" for e in errors[:4])
            raise ToolError(f"The input is not right, so nothing was done. {said}")
        return tool, {k: v for k, v in given.items() if k != "why"}, given["why"]


def with_why(schema: dict) -> dict:
    return {**schema, "properties": {**(schema.get("properties") or {}), "why": WHY},
            "required": [*(schema.get("required") or []), "why"]}


def definition(t: Tool) -> dict:
    return {"name": t.name, "description": t.description, "input_schema": with_why(t.input)}


def refuse(effects: Iterable[Effect], *, role: str, made: set[str], approved: Iterable[str]) -> None:
    """Raise a ToolError when an edit would do something Claude never does. All of it is refused, not a part."""
    effects = list(effects)
    if role not in MAKERS:
        raise ToolError(f"The {role.capitalize()} only reads. Nothing was changed.")
    if not effects:
        raise ToolError("That would change nothing.")
    for e in effects:
        if e.kind not in ("make", "edit", "move", "delete"):
            raise ToolError(f"{e.id}: this kind of change is not known, so it was not made.")
        if e.part and e.part in approved:
            raise ToolError(f"A person approved the {e.part}, so only a person changes it. Use ask_person. Nothing was changed.")
        if e.pinned and e.kind in ("move", "delete"):
            raise ToolError(f"{e.id} is pinned by a person, so it stays where it is. Nothing was changed.")
        if e.kind == "delete" and e.id not in made:
            raise ToolError(f"{e.id} was not made in this run, so it is not yours to delete. Nothing was changed.")
