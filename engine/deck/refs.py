"""Resolve a claim ref to what it says and where it comes from (shared by assemble, validate, render)."""
from __future__ import annotations

import ast
import operator
import re

NUM = re.compile(r"(?<![\w.])\d{1,3}(?:,\d{3})+(?:\.\d+)?|(?<![\w.])\d+(?:\.\d+)?")


def numbers_in(text: str) -> set:
    """Every number written in a piece of text, as floats (commas removed)."""
    out = set()
    for m in NUM.findall(str(text or "")):
        try:
            out.add(float(m.replace(",", "")))
        except ValueError:
            pass
    return out


_OPS = {ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul, ast.Div: operator.truediv,
        ast.Pow: operator.pow, ast.Mod: operator.mod, ast.FloorDiv: operator.floordiv}


def safe_calc(expr: str) -> float:
    """Evaluate plain arithmetic (numbers, + - * / // % **, unary minus, parentheses) by walking the
    syntax tree. Nothing else is allowed: no names, calls or attributes. Raises ValueError otherwise."""
    def go(n):
        """Evaluate one syntax node."""
        if isinstance(n, ast.Expression):
            return go(n.body)
        if isinstance(n, ast.Constant) and isinstance(n.value, (int, float)) and not isinstance(n.value, bool):
            return n.value
        if isinstance(n, ast.UnaryOp) and isinstance(n.op, (ast.USub, ast.UAdd)):
            v = go(n.operand)
            return -v if isinstance(n.op, ast.USub) else v
        if isinstance(n, ast.BinOp) and type(n.op) in _OPS:
            a, b = go(n.left), go(n.right)
            if isinstance(n.op, ast.Pow) and (abs(b) > 10 or abs(a) > 1e6):
                raise ValueError("exponent too large")
            return _OPS[type(n.op)](a, b)
        raise ValueError("not arithmetic")
    if len(expr) > 200:
        raise ValueError("expression too long")
    return go(ast.parse(expr.strip(), mode="eval"))


def prompt_sentences(text: str) -> list:
    """The sentences of the person's prompt, numbered from 1 by ``prompt:<n>``. The split is
    deterministic and simple enough to repeat in the app: break at every line end, then after
    each ``.``, ``!`` or ``?`` that is followed by white space (``5.2`` stays whole); trim and drop
    empty pieces."""
    out = []
    for line in str(text or "").splitlines():
        out += [x.strip() for x in re.split(r"(?<=[.!?])\s+", line.strip()) if x.strip()]
    return out


def answer_text(inp, qid: str) -> str:
    """What the person answered to question ``qid``: their text, or the chosen option's label and
    value. Empty when unanswered or skipped."""
    a = (inp.answers or {}).get(qid)
    if not isinstance(a, dict) or a.get("skipped"):
        return ""
    if a.get("text"):
        return str(a["text"])
    if a.get("option_id"):
        for q in (inp.intake or {}).get("questions") or []:
            if q.get("id") == qid:
                for o in q.get("options") or []:
                    if o.get("id") == a["option_id"]:
                        v = o.get("value")
                        return f"{o.get('label', '')} {v if v is not None else ''}".strip()
    return ""


def fmt(row: dict) -> str:
    """Format a fact or document figure for a slide: proportions as %, counts with commas."""
    v, unit = row.get("value"), (row.get("unit") or "")
    if unit == "proportion" and isinstance(v, (int, float)):
        pct = v * 100
        return f"{pct:.1f}%".replace(".0%", "%") if abs(pct - round(pct)) > 1e-6 else f"{round(pct)}%"
    if unit == "eur" and isinstance(v, (int, float)):
        return f"€{v:,.0f}"
    if isinstance(v, bool):
        return "yes" if v else "no"
    if isinstance(v, int) or (isinstance(v, float) and v.is_integer()):
        return f"{int(v):,}"
    return str(v)


def value_numbers(row: dict) -> set:
    """The numbers a fact or figure licenses on a slide (its value in every display form)."""
    v, unit = row.get("value"), row.get("unit")
    out = set()
    if isinstance(v, bool):
        return out
    if isinstance(v, (int, float)):
        out.add(float(v))
        if unit == "proportion":
            out |= {round(v * 100, 1), float(round(v * 100))}
    else:
        out |= numbers_in(v)
    out |= numbers_in(row.get("as_of"))
    out |= numbers_in(row.get("label"))
    return out


_DOC_PROMPT = re.compile(r"^doc:prompt[#:](\d{1,3})$")


def repair_prompt_ref(ref, inp):
    """``prompt:<n>`` for a ref that names the person's prompt as if it were a document (``doc:prompt#1``, ``doc:prompt:1``), when the run
    holds no document keyed 'prompt' and the prompt has that sentence; any other ref unchanged. UAT re-test 2026-11-30: stage a, told only
    the ``doc:`` form (prompts/a_requirements.md), cited the brief-only run's prompt as ``doc:prompt#1``, which resolved to nothing, and the
    channel-roles slide that carries the scope requirements failed validate's unknown_ref."""
    m = _DOC_PROMPT.match(ref) if isinstance(ref, str) else None
    if not m or "prompt" in (getattr(inp, "docs", None) or {}) or prompt_sentence(inp, int(m.group(1))) is None:
        return ref
    return f"prompt:{int(m.group(1))}"


def repair_prompt_refs(stage_a: dict, inp) -> int:
    """Stage a's requirements, scoring and rules with their prompt refs repaired in place (``repair_prompt_ref``). Returns how many changed."""
    n = 0
    for key in ("requirements", "scoring", "rules"):
        for r in (stage_a or {}).get(key) or []:
            if isinstance(r, dict) and isinstance(r.get("ref"), str):
                new = repair_prompt_ref(r["ref"], inp)
                if new != r["ref"]:
                    r["ref"], n = new, n + 1
            for p in (r.get("parts") or []) if isinstance(r, dict) else []:
                if isinstance(p, dict) and isinstance(p.get("ref"), str):
                    new = repair_prompt_ref(p["ref"], inp)
                    if new != p["ref"]:
                        p["ref"], n = new, n + 1
    return n


def prompt_sentence(inp, n: int) -> str | None:
    """The text a ``prompt:<n>`` ref cites: the n-th sentence of the person's prompt; with no prompt in the run and the finish fixes on, the
    n-th sentence of the brief's own source (Inputs.brief_source: the numbers a brief tool's source_refs give, which the stages cite as
    prompt:<n>). None when neither holds it."""
    ps = prompt_sentences(getattr(inp, "prompt_text", "") or "")
    if ps:
        return ps[n - 1] if 1 <= n <= len(ps) else None
    from . import spec   # noqa: PLC0415 (spec imports nothing from here)
    if spec.FINISH:
        return (getattr(inp, "brief_source", None) or {}).get(n)
    return None


def prompt_from_brief(inp) -> bool:
    """True when ``prompt:<n>`` refs resolve to the brief's own source sentences (no prompt in the run)."""
    return not str(getattr(inp, "prompt_text", "") or "").strip() and bool(getattr(inp, "brief_source", None))


def has_words(v) -> bool:
    """True when a brief value holds something written: a non-blank string, a number or a yes/no, or a dict or list with such a value
    somewhere in it. None, blank strings and dicts or lists of nothing else have no words."""
    if v is None:
        return False
    if isinstance(v, str):
        return bool(v.strip())
    if isinstance(v, dict):
        return any(has_words(x) for x in v.values())
    if isinstance(v, (list, tuple)):
        return any(has_words(x) for x in v)
    return True


#: The Sources line of a ref to the brief's fields: the client's brief, in the room's words (each field's provenance stays in the speaker
#: notes' Evidence lines). It used to name the tool and 'engine run', which a blind judge read as a working draft (2026-12-05).
BRIEF_SOURCE = "The client's brief"


class Resolver:
    """Look up any ref against one run's Inputs."""

    def __init__(self, inp, requirements: list | None = None):
        self.inp = inp
        self.reqs = {r["id"]: r for r in (requirements or [])}

    def kind(self, ref: str) -> str:
        """'fact' | 'finding' | 'docfig' | 'doc' | 'brief' | 'req' | 'calc' | 'prompt' | 'answer' | 'unknown'."""
        if ref.startswith("f_"):
            return "fact" if ref in self.inp.facts else "unknown"
        if ref.startswith("fi_"):
            return "finding" if ref in self.inp.findings else "unknown"
        if ref.startswith("doc:"):
            if ref in self.inp.doc_facts:
                return "docfig"
            return "doc" if ref[4:].split("#")[0] in self.inp.docs else "unknown"
        if ref.startswith("brief:"):
            return "brief" if ref[6:].split(".")[0] in self.inp.brief else "unknown"
        if ref.startswith("req:"):
            return "req" if ref[4:] in self.reqs else "unknown"
        if ref.startswith("calc:"):
            return "calc"
        if ref.startswith("prompt:"):
            n = ref[7:]
            return "prompt" if n.isdigit() and prompt_sentence(self.inp, int(n)) is not None else "unknown"
        if ref.startswith("answer:"):
            return "answer" if answer_text(self.inp, ref[7:]) else "unknown"
        return "unknown"

    def brief_value(self, path: str):
        """The value at a brief path (brief:objectives.attitudinal)."""
        parts = path.split(".")
        v = (self.inp.brief.get(parts[0]) or {}).get("value")
        for p in parts[1:]:
            v = v.get(p) if isinstance(v, dict) else None
        return v

    def brief_empty(self, ref) -> bool:
        """True for a ref to a brief field that exists in this run and has no words in it (``has_words``): ``brief:insight`` when the
        insight is blank, ``brief:objectives.attitudinal`` when that kind is missing or blank. Such a ref supports nothing (owner decision
        2026-12-06: a missing source is a gap, never a cite). It reads ``brief_value``, as the Evidence tab does (run_state.evidence_for),
        so a sub-field of a field that is plain text is empty here as it is there. A ref to a field the run lacks is unknown_ref's, not this."""
        return isinstance(ref, str) and self.kind(ref) == "brief" and not has_words(self.brief_value(ref[6:]))

    def numbers(self, ref: str) -> set:
        """Numbers this ref licenses on a slide."""
        k = self.kind(ref)
        if k == "fact":
            return value_numbers(self.inp.facts[ref])
        if k == "docfig":
            return value_numbers(self.inp.doc_facts[ref])
        if k == "doc":
            return numbers_in(self.inp.docs[ref[4:].split("#")[0]]["text"])
        if k == "brief":
            return numbers_in(str(self.brief_value(ref[6:])))
        if k == "req":
            return numbers_in(self.reqs[ref[4:]]["text"])
        if k == "finding":
            return numbers_in(self.inp.findings[ref].get("statement"))
        if k == "prompt":
            return numbers_in(prompt_sentence(self.inp, int(ref[7:])))
        if k == "answer":
            return numbers_in(answer_text(self.inp, ref[7:]))
        if k == "calc":
            try:
                v = safe_calc(ref[5:])  # arithmetic only: a syntax-tree walk, never eval
                return {float(round(v)), round(float(v), 1)}
            except Exception:  # noqa: BLE001
                return set()
        return set()

    def source_key(self, ref: str) -> tuple:
        """(key, label, url) of the source a ref footnotes to."""
        k = self.kind(ref)
        if k == "fact":
            srcs = self.inp.facts[ref].get("sources") or []
            if srcs and srcs[0] in self.inp.sources:
                s = self.inp.sources[srcs[0]]
                return (srcs[0], f"{s.get('publisher') or s.get('domain')}, \"{s.get('title')}\" ({s.get('published_at') or s.get('retrieved_at')})", s.get("uri"))
            return (ref, f"Research pin {ref}", None)
        if k == "finding":
            f = self.inp.findings.get(ref) or {}
            title = self.inp.research_title or f.get("source_doc")
            if f.get("kind") == "research_answer":   # deck-carry fix 1: a question a person asked of the research, as its report answers it
                return ("research_answers", "The research's answers to the questions asked of it" + (f" ({title})" if title else ""), None)
            return ("research_findings", "Research findings" + (f" ({title})" if title else "") + ", reviewed by a person", None)
        if k in ("docfig", "doc"):
            dk = ref[4:].split("#")[0]
            name = self.inp.docs.get(dk, {}).get("name", dk)
            return ("doc:" + dk, f"Client document: {name}", None)
        if k == "brief":
            return ("brief", self._brief_label(), None)
        if k == "req":   # G3 11: named after what the requirements were read from; a prompt-only deck has no tender documents
            if self.inp.docs:
                return ("req", "Requirement list read from the client's tender documents", None)
            if self.inp.has_brief():
                return ("req", "Requirement list read from the client's brief", None)
            return ("req", "Requirement list read from " + self._prompt_label()[0].lower() + self._prompt_label()[1:], None)
        if k == "prompt":
            if prompt_from_brief(self.inp):
                return ("prompt", "The client's brief, as the brief tool read it (its sentences, numbered)", None)
            return ("prompt", "The person's prompt", None)
        if k == "answer":
            return (ref, "The person's answer to a question", None)
        if k == "calc":
            return ("calc", "Calculated from the figures cited on the slide", None)
        return ("unknown", ref, None)

    def _prompt_label(self) -> str:
        return "The person's prompt" if str(self.inp.prompt_text or "").strip() else "The person's answers"

    def _brief_label(self) -> str:
        """G3 11: a brief field's source, as the run has it. The client's brief only when a brief supplied fields; else the fields were
        read from what was given (the client's documents, or the person's prompt), and the Sources slide says that."""
        if self.inp.has_brief():
            return BRIEF_SOURCE
        if self.inp.docs:
            return "The client's documents, as read for the brief"
        return self._prompt_label() + ", as read for the brief"

    def describe(self, ref: str, limit: int = 140, texts: bool = False) -> str:
        """One line for speaker notes: id, value and provenance. Free text (finding, brief field, prompt sentence, answer,
        requirement, document) is cut to ``limit`` characters: 140 for notes, more for the insight judge (stages._candidate_evidence),
        which must read the evidence it is asked to check; ``texts`` also gives the text of a requirement or a client
        document (the notes list those by id only, which the golden decks pin)."""
        k = self.kind(ref)
        if k == "fact":
            f = self.inp.facts[ref]
            return f"[{ref}] {f.get('key')} = {fmt(f)} (as of {f.get('as_of')}, confidence {f.get('confidence')})"
        if k == "docfig":
            f = self.inp.doc_facts[ref]
            return f"[{ref}] {f.get('label')} = {fmt(f)} (page {f.get('page')})"
        if k == "finding":
            f = self.inp.findings[ref]
            return f"[{ref}] finding, {f.get('status')}: {str(f.get('statement'))[:limit]}"
        if k == "brief":
            b = self.inp.brief.get(ref[6:].split(".")[0], {})
            v = self.brief_value(ref[6:])
            text = " ".join(f"{k}: {x}" for k, x in v.items() if x) if isinstance(v, dict) else "; ".join(map(str, v)) if isinstance(v, list) else str(v or "")
            under = [r for r in b.get("refs") or [] if isinstance(r, str)] or [r for r in b.get("fact_refs") or [] if isinstance(r, str)]
            return (f"[{ref}] brief field ({b.get('mark') or b.get('kind')})" + (f": {text[:limit]}" if text.strip() else "")
                    + (f" (rests on {', '.join(under)})" if under else ""))
        if k == "prompt":
            return f"[{ref}] {'the brief' if prompt_from_brief(self.inp) else 'prompt'}: {prompt_sentence(self.inp, int(ref[7:]))[:limit]}"
        if k == "answer":
            return f"[{ref}] the person's answer: {answer_text(self.inp, ref[7:])[:limit]}"
        if k == "req" and texts:
            return f"[{ref}] requirement: {str(self.reqs[ref[4:]].get('text'))[:limit]}"
        if k == "doc" and texts:
            return f"[{ref}] client document: {str(self.inp.docs[ref[4:].split('#')[0]].get('text') or '')[:limit]}"
        return f"[{ref}]"
