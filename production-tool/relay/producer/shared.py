"""The tools every workflow has: list and search files, open a page, compare sources, calculate, working notes, ask the
person, say it is stuck; and give_points, how the Checker and the Critic hand over what they found."""

from __future__ import annotations

import ast
import math
import operator
import re

from .sources import Source, ToolError
from .tools import JUDGES, MAKERS, ROLES, Ctx, Result, Tool

NOTES, NOTE_CHARS = 30, 2_000
HITS = 40


def _obj(required: tuple[str, ...] = (), **props) -> dict:
    return {"type": "object", "properties": props, "required": list(required), "additionalProperties": False}


FILE = {"type": "string", "maxLength": 64, "description": "A file's id, as list_files gives it."}
PAGE = {"type": "integer", "minimum": 1, "description": "The page, from 1."}
TEXT = {"type": "string", "minLength": 1, "maxLength": 2_000}


def _list(ctx: Ctx, a: dict) -> Result:
    return Result([{"file": s.id, "name": s.name, "kind": s.kind, "pages": len(s.pages), **({"note": s.note} if s.note else {})}
                   for s in ctx.sources.all()])


def _lines(s: Source, page: int | None = None):
    for n, p in enumerate(s.pages, 1):
        if page in (None, n):
            for line in p.text.splitlines():
                yield n, " ".join(line.split())


def _hits(s: Source, words: str, page: int | None = None) -> list[dict]:
    want = words.casefold().split()
    return [{"page": n, "line": line[:300]} for n, line in _lines(s, page) if want and all(w in line.casefold() for w in want)]


def _search(ctx: Ctx, a: dict) -> Result:
    files = [ctx.sources.get(a["file"])] if "file" in a else ctx.sources.all()
    hits = [{"file": s.id, **h} for s in files for h in _hits(s, a["words"])]
    return Result({"found": len(hits), "shown": hits[:HITS]}, looked=tuple(s.name for s in files))


def _open(ctx: Ctx, a: dict) -> Result:
    s, n = ctx.sources.get(a["file"]), a["page"]
    if n > len(s.pages):
        raise ToolError(f"That file has {len(s.pages)} page{'s' * (len(s.pages) != 1)}.")
    p = s.pages[n - 1]
    return Result({"file": s.id, "page": n, "of": len(s.pages), "text": p.text, **({"note": s.note} if s.note else {})},
                  images=((p.image[0], p.image[1]()),) if p.image else (), looked=(f"{s.name}, page {n}",))


_NUMBER = re.compile(r"\d+(?:[.,]\d+)*")


def _compare(ctx: Ctx, a: dict) -> Result:
    out, looked = [], []
    for p in a["places"]:
        s = ctx.sources.get(p["file"])
        hits = _hits(s, a["about"], p.get("page"))[:HITS]
        out.append({"file": s.id, "name": s.name, "lines": hits,
                    "numbers": sorted({n for h in hits for n in _NUMBER.findall(h["line"])})})
        looked.append(s.name)
    said = [set(o["numbers"]) for o in out if o["lines"]]
    return Result({"about": a["about"], "places": out, "silent": [o["file"] for o in out if not o["lines"]],
                   "same_numbers": len(said) > 1 and all(x == said[0] for x in said)}, looked=tuple(looked))


# ── a calculator that is only that ──
_OPS = {ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul, ast.Div: operator.truediv,
        ast.FloorDiv: operator.floordiv, ast.Mod: operator.mod, ast.USub: operator.neg, ast.UAdd: operator.pos}
_FUNCS = {"min": min, "max": max, "round": round, "abs": abs, "ceil": math.ceil, "floor": math.floor, "sqrt": math.sqrt,
          "sum": lambda *a: sum(a)}
BIG = 1e15


def calculate(text: str) -> float | int:
    """Arithmetic: numbers, + - * / // % **, brackets and a few functions. Anything else is refused, never run."""
    def value(n):
        if isinstance(n, ast.Constant) and type(n.value) in (int, float):
            out = n.value
        elif isinstance(n, ast.UnaryOp) and type(n.op) in _OPS:
            out = _OPS[type(n.op)](value(n.operand))
        elif isinstance(n, ast.BinOp) and isinstance(n.op, ast.Pow):
            out = float(value(n.left)) ** value(n.right)        # a float runs out of room at once; an int would fill the memory
        elif isinstance(n, ast.BinOp) and type(n.op) in _OPS:
            out = _OPS[type(n.op)](value(n.left), value(n.right))
        elif isinstance(n, ast.Call) and isinstance(n.func, ast.Name) and n.func.id in _FUNCS and n.args and not n.keywords:
            out = _FUNCS[n.func.id](*map(value, n.args))
        else:
            raise ToolError(f"Only arithmetic: numbers, + - * / // % ** ( ) and {', '.join(sorted(_FUNCS))}.")
        if isinstance(out, complex) or not math.isfinite(out) or abs(out) > BIG:
            raise ToolError("That number is too big to work with.")
        return out
    try:
        return value(ast.parse(text.strip(), mode="eval").body)
    except (SyntaxError, ValueError, TypeError, ArithmeticError, RecursionError, MemoryError):
        raise ToolError("That cannot be worked out.") from None


def _calculate(ctx: Ctx, a: dict) -> Result:
    return Result({"sum": a["sum"], "is": calculate(a["sum"])})


def _write_note(ctx: Ctx, a: dict) -> Result:
    if a["name"] not in ctx.notes and len(ctx.notes) >= NOTES:
        raise ToolError(f"You have {NOTES} notes, the most there can be. Write over an old one.")
    return Result("Saved.", signal={"note": [a["name"], a["text"]]})


def _points(ctx: Ctx, a: dict) -> Result:
    return Result("Handed over. You are done.", signal={"points": a["points"]})


POINT = _obj(("what", "weight"), what=TEXT, where={"type": "string", "maxLength": 200},
             weight={"enum": ["must", "could"], "description": "must: it is wrong or missing. could: it would be better."})

SHARED = (
    Tool("list_files", "The files of this campaign: ids, names, kinds and page counts. Start here.", _obj(), "read", ROLES, _list),
    Tool("search_files", "Find lines that hold all of these words, in every file or in one. Use it before opening pages.",
         _obj(("words",), words={"type": "string", "minLength": 1, "maxLength": 200}, file=FILE), "read", ROLES, _search),
    Tool("open_page", "Read one page of a file, whole, with its picture if it is one.", _obj(("file", "page"), file=FILE, page=PAGE),
         "read", ROLES, _open),
    Tool("compare_sources", "What two to six files say about the same thing, side by side, with the numbers in those lines. "
         "Use it when a size, a count or a date could differ between files.",
         _obj(("about", "places"), about={"type": "string", "minLength": 1, "maxLength": 200},
              places={"type": "array", "minItems": 2, "maxItems": 6, "items": _obj(("file",), file=FILE, page=PAGE)}),
         "read", ROLES, _compare),
    Tool("calculate", "Work out a sum, such as (30*15)/1.5. Use it for every number you did not read.",
         _obj(("sum",), sum={"type": "string", "minLength": 1, "maxLength": 300}), "read", ROLES, _calculate),
    Tool("write_note", "Save a working note under a name, or write over it. Your notes outlive this conversation: what is not in "
         "them may be lost.", _obj(("name", "text"), name={"type": "string", "minLength": 1, "maxLength": 80},
                                  text={"type": "string", "minLength": 1, "maxLength": NOTE_CHARS}), "read", ROLES, _write_note),
    Tool("read_notes", "Your working notes.", _obj(), "read", ROLES, lambda ctx, a: Result(dict(ctx.notes))),
    Tool("ask_person", "Ask the person one question only they can answer. The work waits for them, so look in the files first.",
         _obj(("question",), question=TEXT), "read", MAKERS, lambda ctx, a: Result(signal={"ask": a["question"]})),
    Tool("stuck", "Say you cannot go on: no tool does what is needed, or something needed is missing. The work stops and the person "
         "sees what you need.", _obj(("need",), need=TEXT), "read", ROLES, lambda ctx, a: Result(signal={"stuck": a["need"]})),
    Tool("give_points", "Hand over what you found, once, when you have looked at everything. An empty list means nothing is wrong.",
         _obj(("points",), points={"type": "array", "maxItems": 30, "items": POINT}), "read", JUDGES, _points),
)
NAMES = tuple(t.name for t in SHARED)
