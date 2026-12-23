"""Load and normalise everything a deck is built from.

Five inputs, each optional so long as the person gave something (ADR 0028: a prompt, documents, a
brief or research, in any combination; at least a prompt, a document or a brief):

* the person's prompt text and any answers they gave to the intake questions (``prompt:<n>``, ``answer:<qid>``);
* the brief maker's ``brief_object.json`` (fields, provenance, fact_refs, how_to_win, open questions);
* a research CLAN (``shared/facts.yaml``, ``findings.yaml``, ``sources.yaml``, the decision chain,
  and the client documents' extracted text under ``human/assets/.extracted/``);
* documents the person attached (``--doc``: .docx, .pdf, .pptx, .xlsx, .txt, .md, .csv, .eml, images);
* client-document figures read from pages whose text layer is unusable (``doc_facts.json``,
  written by the vision read stage; see stages.py ``read_doc_figures``).

A Deck document's own data (``from_upstream``) is read the same way as the files. Nothing here calls a model. Coverage of every input is recorded in ``Inputs.coverage`` so a run
can report that nothing was dropped (Sai's rule: never drop input).
"""
from __future__ import annotations

import contextlib
import copy
import hashlib
import json
import re
import threading
import zipfile
from dataclasses import dataclass, field
from pathlib import Path

import yaml

#: brief_object field ids -> the deck's brief paths (brief:<path>)
BRIEF_FIELDS = ["background", "objectives", "audience", "competitor_context", "insight", "smp",
                "reasons_to_believe", "desired_response", "tone_world_assets", "budget_scope",
                "mandatories"]


@dataclass
class Inputs:
    """Everything the deck can cite, keyed the way claims reference it."""
    brief: dict                      # field id -> {value, kind, mark, fact_refs, reason?, rejected_attempt?}
    how_to_win: dict = field(default_factory=dict)   # stated_evaluation_criteria, unstated_needs, likely_landmines, ...
    open_questions: list = field(default_factory=list)   # [{question, why, priority}]
    answered: list = field(default_factory=list)     # the brief's questions it answers itself: [{question, answer}] (UAT round 4: the budget's answer)
    facts: dict = field(default_factory=dict)        # f_ id -> fact row
    findings: dict = field(default_factory=dict)     # fi_ id -> finding row (status: verified|proposed|rejected)
    sources: dict = field(default_factory=dict)      # src_ id -> source row
    docs: dict = field(default_factory=dict)         # doc key -> {name, text, chars}
    doc_facts: dict = field(default_factory=dict)    # doc:<key>#<loc> -> {value, unit, label, as_of, page}
    research_doc_id: str | None = None
    research_title: str | None = None
    rejected_pins: set = field(default_factory=set)  # pins a person marked bad
    coverage: dict = field(default_factory=dict)
    prompt_text: str = ""                            # the person's prompt, any length (cited prompt:<n>)
    answers: dict = field(default_factory=dict)      # qid -> {text|option_id, at, skipped?} (cited answer:<qid>)
    built_from: dict = field(default_factory=dict)   # intake.tier(): {tier, documents, brief, research}
    intake: dict = field(default_factory=dict)       # the a0 gaps/questions as the runner wrote them
    verified: dict = field(default_factory=dict)     # confirm ref -> {by, at}: the person's verify decisions (intake.verified.<ref>)
    production_visuals: dict | None = None           # a deck made from a Production project: what its finals are (from_production.finals_summary); the deck shows visuals only, no film
    carried_text: str = ""                           # the words of routes carried from Territories: an input, so a figure in a route's own line (Platform 4) is traced
    marks: list | None = None                        # parts a person marked Confidential: [{path, text, kind}]; None = never checked (picture generation is refused)
    brief_source: dict = field(default_factory=dict)  # finish fixes: the brief's own source sentences {n: text}, what its source_refs number (load_brief)
    brief_issues: list = field(default_factory=list)  # brief gaps: what is wrong with or missing from the brief (brief_object.brief_issues)
    ideation: dict | None = None                     # deck-carry G2: the Ideation insights and checked quotes behind the sent routes (ideation_material)
    carried_routes: dict | None = None               # deck-carry G1: the sent routes as stage c's shape, for a type that shows them without writing territories
    brand_voice: dict | None = None                  # deck-carry G4: the worn Brand Clan's voice {tone, rules}, a style guide for ad copy only (brand_voice)

    def has_brief(self) -> bool:
        """True when a brief supplied at least one field (a field an intake stage filled does not count)."""
        return any(f.get("value") and not f.get("from_intake") for f in self.brief.values())

    def has_research(self) -> bool:
        """True when a research CLAN was given. The evidence track's figures (``--evidence``, origin ``evidence``) are citable facts but not
        a research CLAN: a prompt-only run that has them is still built from a prompt (its tier and its sketch rule stand)."""
        return bool(self.findings) or any(f.get("origin") != "evidence" for f in self.facts.values())


def _unwrap(doc, key):
    """CLAN members wrap their list in a top-level key (RUNBOOK §3); accept either form."""
    if isinstance(doc, dict):
        return doc.get(key) or []
    return doc or []


def load_brief(path: Path) -> tuple[dict, dict, list, dict]:
    """Read brief_object.json into (fields, how_to_win, open_questions, coverage)."""
    b = json.loads(Path(path).read_text())
    golden = b.get("loop2_golden") or {}
    gfields = golden.get("fields") or {}
    prov = golden.get("provenance") or {}
    fields = {}
    for fid in BRIEF_FIELDS:
        f = gfields.get(fid) or {}
        p = prov.get(fid) or {}
        fields[fid] = {
            "value": f.get("value"),
            "kind": p.get("kind") or f.get("source") or "missing",
            "mark": p.get("mark") or "",
            "fact_refs": f.get("fact_refs") or [],
            "reason": f.get("reason"),
            "rejected_attempt": f.get("rejected_attempt"),
            "review": f.get("review"),
            "rival": (f.get("territory") or {}).get("rival"),
        }
    capture = b.get("loop1_capture") or {}
    htw = capture.get("how_to_win") or {}
    oq = []
    for q in (b.get("loop2_brief") or {}).get("open_questions") or []:
        oq.append({"question": q.get("question"), "why": q.get("why_it_matters", ""), "priority": q.get("priority", "normal")})
    for q in golden.get("generation_open_questions") or []:
        oq.append({"question": q.get("question"), "why": q.get("why_it_matters", ""), "priority": q.get("priority", "medium")})
    cov = {"brief_fields": len(fields), "brief_fields_filled": sum(1 for f in fields.values() if f["value"]),
           "how_to_win_points": sum(len(v) for v in htw.values() if isinstance(v, list)),
           "open_questions": len(oq), "capture_fields": len(capture.get("fields") or {})}
    src = source_sentences(capture)
    if src:
        cov["source_sentences"] = src   # popped by load() into Inputs.brief_source: never part of the recorded coverage
    if isinstance(b.get("brief_issues"), list) and b["brief_issues"]:
        cov["brief_issues"] = [i for i in b["brief_issues"] if isinstance(i, dict)]   # popped by load() into Inputs.brief_issues
    return fields, htw, oq, cov


def source_sentences(capture: dict) -> dict:
    """finish fixes: the brief tool's source sentences ``{n: text}``, rebuilt from what its capture quotes. Every captured field and every
    how-to-win point carries ``source_refs`` (sentence numbers of the client's own text) beside the words it quotes (``source_quote`` or
    ``evidence``). The stages see those numbers and cite them as ``prompt:<n>``; with no prompt in the run they resolved to nothing
    (unknown_ref on every slide citing one). A quote that splits into as many sentences as it has refs gives each its sentence; a
    number never seen whole stays unknown, so nothing is guessed."""
    from .refs import prompt_sentences
    out: dict = {}

    def walk(x):
        if isinstance(x, dict):
            refs_ = x.get("source_refs")
            quote = x.get("source_quote") or x.get("evidence")
            if isinstance(refs_, list) and refs_ and isinstance(quote, str) and all(isinstance(r, int) for r in refs_):
                parts = prompt_sentences(quote)
                if len(parts) == len(refs_):
                    for n, t in zip(refs_, parts):
                        out.setdefault(int(n), t)
            for v in x.values():
                walk(v)
        elif isinstance(x, list):
            for v in x:
                walk(v)
    walk(capture or {})
    return dict(sorted(out.items()))


def parse_research(facts, findings, sources, chain, docs=None, doc_id=None, title=None, *, chain_rejects_findings=False) -> dict:
    """The one reading of research rows: lists (or members wrapped in their top-level key) into the
    dict load_research returns. A pin a person marked bad in the decision chain is a rejected pin.
    With ``chain_rejects_findings`` a finding a person marked bad in the chain is also set to
    status ``rejected`` (a Deck document carries the chain whole, so a finding rejected upstream
    stays rejected)."""
    facts = {f["id"]: f for f in _unwrap(facts, "facts")}
    findings = {f["id"]: f for f in _unwrap(findings, "findings")}
    sources = {s["id"]: s for s in _unwrap(sources, "sources")}
    chain = _unwrap(chain, "decisions")
    rejected_pins = set()
    for d in chain:
        if d.get("kind") == "verdict" and d.get("polarity") == "bad":
            for t in d.get("targets") or []:
                tid = str(t).split("[")[-1].rstrip("]")
                if tid.startswith("f_"):
                    rejected_pins.add(tid)
                elif chain_rejects_findings and tid in findings and findings[tid].get("status") != "rejected":
                    findings[tid] = {**findings[tid], "status": "rejected",
                                     "rejection": {"reason": d.get("reason") or d.get("note") or "marked bad in the decision chain"}}
    return {"facts": facts, "findings": findings, "sources": sources, "docs": docs or {},
            "rejected_pins": rejected_pins, "doc_id": doc_id, "title": title, "chain_len": len(chain)}


def load_research(clan: Path) -> dict:
    """Read a research CLAN zip (read-only; .clan files are edited only with the clan CLI)."""
    z = zipfile.ZipFile(clan)
    names = set(z.namelist())
    rd = lambda n: yaml.safe_load(z.read(n)) if n in names else None  # noqa: E731
    docs = {}
    for n in sorted(names):
        if n.startswith("human/assets/.extracted/") and n.endswith(".txt"):
            name = n.rsplit("/", 1)[-1][:-4]
            text = z.read(n).decode("utf-8", "replace")
            key, n = _doc_key(name), 2
            while key in docs:   # names sharing a 24-character prefix must not overwrite each other
                key = f"{_doc_key(name)[:20]}_{n}"
                n += 1
            docs[key] = {"name": name, "text": text, "chars": len(text), "origin": "research"}   # the client's own material, never the agency's
    man = rd("manifest.yaml") or {}
    data = rd("shared/data.yaml") or {}
    return parse_research(rd("shared/facts.yaml"), rd("shared/findings.yaml"), rd("shared/sources.yaml"),
                          rd("agent/decision-chain.yaml"), docs, man.get("document_id") or man.get("id"),
                          (data.get("campaign") or {}).get("name") or man.get("title") or clan.stem)


def _doc_key(name: str) -> str:
    """A short stable key for a client document: 'rft', 'trd', 'qa', 'tracker' or a slug."""
    low = name.lower()
    for k, pat in (("rft", " rft"), ("trd", " trd"), ("qa", "questions and answers"), ("tracker", "nfppublic")):
        if pat in low:
            return k
    return "".join(c if c.isalnum() else "_" for c in low)[:24]


#: Brief Maker (.clan) field -> the deck's brief field id
CLAN_FIELDS = {"background": "background", "objectives": "objectives", "audience": "audience",
               "competitor_context": "competitor_context", "insight": "insight", "smp": "single_minded_proposition",
               "reasons_to_believe": "reasons_to_believe", "desired_response": "desired_response",
               "tone_world_assets": "tone_and_world", "budget_scope": "budget_and_scope", "mandatories": "mandatories"}


def is_clan(path: Path) -> bool:
    """True for a .clan or .clan.zip file (a zip with a manifest)."""
    try:
        return zipfile.is_zipfile(path) and "manifest.yaml" in zipfile.ZipFile(path).namelist()
    except OSError:
        return False


def empty_brief() -> dict:
    """Every brief field, empty: what the deck sees when no brief was given."""
    return {fid: {"value": None, "kind": "missing", "mark": "", "fact_refs": [], "reason": None,
                  "rejected_attempt": None, "review": None, "rival": None} for fid in BRIEF_FIELDS}


def _at_path(data, path: str):
    """The value at a data path such as ``objectives.commercial`` or ``mandatories[0]`` (None when absent)."""
    cur = data
    for part in re.findall(r"[^.\[\]]+", str(path)):
        if isinstance(cur, dict):
            cur = cur.get(part)
        elif isinstance(cur, list) and part.isdigit() and int(part) < len(cur):
            cur = cur[int(part)]
        else:
            return None
    return cur


def _flat(v) -> str:
    if isinstance(v, str):
        return v
    if isinstance(v, dict):
        return " ".join(_flat(x) for x in v.values())
    if isinstance(v, (list, tuple)):
        return " ".join(_flat(x) for x in v)
    return "" if v is None else str(v)


class MarksError(ValueError):
    """A mark names a part that is not there or is empty: refused, never skipped (a skipped mark would let its text reach a prompt)."""


def _field_value(v):
    """A Research Tool field carries its provenance beside its value (``{value, origin, source, ...}``): the marked text is the value."""
    return v["value"] if isinstance(v, dict) and "value" in v and "origin" in v else v


def _any_exclusion(licence) -> bool:
    """Whether a classify mark keeps its part out of any of Napkin's own sinks: one of ``no_rag``, ``no_layers``, ``no_training``, ``no_evals``,
    ``corpus: false`` (the older ``no_rag``), or a legacy ``model: false`` (Confidential). The same reading as the SDK's ``Licence::stated``,
    server/napkin/marks.py and engine/rag/exclusions.py. Provenance only: no model or picture call is gated on it."""
    lic = licence if isinstance(licence, dict) else {}
    return any(lic.get(f) is True for f in ("no_rag", "no_layers", "no_training", "no_evals")) or lic.get("corpus") is False or (
        lic.get("model") is False and not any(isinstance(lic.get(f), bool) for f in ("no_rag", "no_layers", "no_training", "no_evals")))


def marks_from_data(data: dict, chain: list | None = None, doc_id: str | None = None, docs: dict | None = None) -> list:
    """The parts a person marked Confidential, as provenance with their text: brief parts in ``confidential_fields``, parts a ``classify`` decision marked (the chain; the target is ``<document>#<path>``), and materials whose licence is
    ``client-confidential``. ``[{path, text, kind}]``; an empty list means the checks ran and found none.

    A carried chain holds marks on several documents, so a ``classify`` target is looked up only in the document it names: ``data`` when
    it names ``doc_id``, ``docs[<document>]`` (the other documents by id, e.g. a Deck's upstream research) when it names one of those,
    recorded as ``<document>#<path>``. With ``doc_id`` given, a target naming a document that is neither is refused (MarksError), like a
    mark whose part is missing or empty: never skipped. With neither ``doc_id`` nor the named document known (a lone brief .clan, whose
    own id the loader does not know), the target is looked up in ``data``, as before."""
    data = data or {}
    docs = docs or {}
    out, seen = [], set()

    def add(path, text, kind):
        text = _flat(text).strip()
        if not text:
            raise MarksError(f"the part marked Confidential at {path!r} ({kind}) resolves to nothing or is empty: fix the path or clear the mark; nothing was skipped")
        if (path, kind) not in seen:
            seen.add((path, kind))
            out.append({"path": path, "text": text, "kind": kind})
    for path in data.get("confidential_fields") or []:
        add(str(path), _at_path(data, path), "confidential_field")
    for d in chain or []:
        if not isinstance(d, dict) or d.get("kind") != "classify" or d.get("superseded_by"):
            continue
        if not _any_exclusion(d.get("licence")):
            continue
        for tg in d.get("targets") or []:
            if isinstance(tg, str) and "#" in tg:
                doc, path = tg.split("#", 1)
                if doc_id is not None and doc == doc_id:
                    add(path, _at_path(data, path), "classify")
                elif doc in docs:
                    add(f"{doc}#{path}", _field_value(_at_path(docs[doc], path)), "classify")
                elif doc_id is not None:
                    raise MarksError(f"the part marked Confidential at {tg!r} (classify) names a document this deck does not hold: "
                                     "it cannot be checked; nothing was skipped")
                else:
                    add(path, _at_path(data, path), "classify")
    mats = data.get("materials")
    for mid, m in (mats.items() if isinstance(mats, dict) else [(x.get("id"), x) for x in mats or [] if isinstance(x, dict)]):
        if isinstance(m, dict) and str(m.get("licence") or "").lower() == "client-confidential":
            add(f"materials[{mid}]", f"{m.get('name') or ''} {m.get('text') or ''}", "licence")
    return out


def _drop(node, parts: list) -> None:
    """Remove the value at ``parts`` ((key, index|None) steps) from ``node`` in place; a path that is not there is ignored."""
    key, idx = parts[0]
    if not isinstance(node, dict) or key not in node:
        return
    if len(parts) == 1:
        if idx is None:
            del node[key]
        elif isinstance(node[key], list) and 0 <= idx < len(node[key]):
            del node[key][idx]
        return
    nxt = node[key]
    if idx is not None:
        nxt = nxt[idx] if isinstance(nxt, list) and 0 <= idx < len(nxt) else None
    _drop(nxt, parts[1:])


def without_internal(data):
    """A brief's data without the parts marked Internal only (``internal_fields``, data paths like ``insight``, ``objectives.commercial``,
    ``mandatories[0]``): they never reach a deck, the deck engine, the Production tool or a hand-off. A copy; the document itself is untouched.
    Data without ``internal_fields`` is returned as it is. Confidential (``confidential_fields``) is a different mark and is not touched."""
    marked = data.get("internal_fields") if isinstance(data, dict) else None
    if not isinstance(marked, list) or not marked:
        return data
    out = copy.deepcopy(data)
    for path in marked:
        steps = []
        for seg in str(path).split("."):
            m = re.fullmatch(r"([^\[\]]+)(?:\[(\d+)\])?", seg)
            if not m:
                steps = []
                break
            steps.append((m.group(1), int(m.group(2)) if m.group(2) else None))
        if steps:
            _drop(out, steps)
    return out


def brief_from_data(data: dict, chain: list | None = None, doc_id: str | None = None,
                    docs: dict | None = None) -> tuple[dict, dict, list, dict]:
    """The one field mapping for a Brief Maker's data (``shared/data.yaml``, or ``data.upstream.<id>``
    in a Deck document): (fields, how_to_win, open_questions, coverage) via CLAN_FIELDS."""
    data = without_internal(data or {})   # parts marked Internal only never reach the deck
    fields = {fid: {"value": data.get(key), "kind": "brief-maker" if data.get(key) else "missing", "mark": "",
                    "fact_refs": [], "reason": None, "rejected_attempt": None, "review": None, "rival": None}
              for fid, key in CLAN_FIELDS.items()}
    htw = {}
    for h in (data.get("capture") or {}).get("how_to_win") or []:
        htw.setdefault(h.get("kind") or "points", []).append({"point": h.get("point"), "evidence": h.get("evidence", "")})
    oq = [{"question": q if isinstance(q, str) else q.get("question"), "why": "", "priority": "normal"} for q in data.get("open_questions") or []]
    answered = [split_answered(q["question"]) for q in oq if answered_question(q["question"])]   # kept: the deck reads them (the budget's answer)
    oq = [q for q in oq if not answered_question(q["question"])]   # a question the brief already answers is not open
    cov = {"brief_fields": len(fields), "brief_fields_filled": sum(1 for f in fields.values() if f["value"]),
           "how_to_win_points": sum(len(v) for v in htw.values()), "open_questions": len(oq), "brief_source": "brief-maker clan",
           "answered": [a for a in answered if a],   # popped into Inputs.answered by the loaders, as the marks are
           "marks": marks_from_data(data, chain, doc_id, docs)}   # popped into Inputs.marks by the loaders: marked texts never stay in the coverage that reaches a report
    return fields, htw, oq, cov


def load_brief_clan(clan: Path) -> tuple[dict, dict, list, dict]:
    """Read a Brief Maker .clan (the brief tool's output) into (fields, how_to_win, open_questions,
    coverage), the same shape load_brief returns for a brief_object.json."""
    z = zipfile.ZipFile(clan)
    chain = yaml.safe_load(z.read("agent/decision-chain.yaml")) if "agent/decision-chain.yaml" in z.namelist() else []
    chain = chain.get("decisions") if isinstance(chain, dict) else chain
    return brief_from_data(yaml.safe_load(z.read("shared/data.yaml")) or {}, chain or [])


#: Review A: the most characters of one attached document the deck reads (server.DOC_TEXT_MAX is this number), and of all of them
#: together; past them the rest is left out and the person is told (doc_note). Before, a long PDF went into every prompt whole.
DOC_TEXT_MAX = 120_000
DOCS_TEXT_MAX = 300_000
#: Seconds pdfinfo may take on a file, and pdftotext on one page: a damaged PDF never hangs a build.
PDF_INFO_TIMEOUT_S = 30
PDF_PAGE_TIMEOUT_S = 30


def _pdf_pages(path: Path, max_chars: int | None = DOC_TEXT_MAX) -> tuple[str, int] | None:
    """A PDF page by page with pdftotext, each page opened with its [pN] locator, or None when
    pdftotext is not installed (or pdfinfo does not answer in time). Returns (text, page count). Pages past ``max_chars`` of text are
    not extracted: they would be cut (doc_cap) anyway. A page pdftotext does not finish in time reads as empty."""
    import subprocess
    try:
        info = subprocess.run(["pdfinfo", str(path)], capture_output=True, text=True, timeout=PDF_INFO_TIMEOUT_S).stdout
        pages = int(next((l.split()[-1] for l in info.splitlines() if l.startswith("Pages:")), "0"))
        parts, size = [], 0
        for n in range(1, pages + 1):
            try:
                page = subprocess.run(["pdftotext", "-layout", "-f", str(n), "-l", str(n), str(path), "-"], capture_output=True, text=True,
                                      timeout=PDF_PAGE_TIMEOUT_S).stdout
            except subprocess.TimeoutExpired:
                page = ""
            parts.append(f"[p{n}]\n" + page)
            size += len(parts[-1]) + 1
            if max_chars and size > max_chars:
                break
        text = "\n".join(parts)
    except (FileNotFoundError, subprocess.TimeoutExpired, ValueError):
        return None
    return text, pages


# ── reading the attached documents for one segment: once per file, inside the cap, an unreadable one left out ──────────────────────
#: What the server sets around run_deck.main on the segment's thread (``reading``): where read texts are kept, the cap's check and
#: spend for a paid page read, and the notes the person reads. Unset (a command-line run): no cache, no cap, notes only on the doc.
_RUN = threading.local()


@contextlib.contextmanager
def reading(cache: Path | None = None, check=None, spend=None, transcribe=None):
    """For the block, on this thread: ``cache`` a folder where each attached file's read text is kept by its content hash (a scan is read
    by the model once per document, not on every run_deck.main of a straight-through build); ``check()`` is asked before each paid page
    read (it raises to stop: the cost cap, a stop); ``spend(usd, what)`` gets each one's cost (the cap and the spend ledger);
    ``transcribe`` replaces the page reader (tests). Yields the list of notes ({key, name, kind, ...}) the reads leave for the person."""
    prev = {k: getattr(_RUN, k, None) for k in ("cache", "check", "spend", "transcribe", "notes")}
    notes: list = []
    _RUN.cache, _RUN.check, _RUN.spend, _RUN.transcribe, _RUN.notes = cache, check, spend, transcribe, notes
    try:
        yield notes
    finally:
        for k, v in prev.items():
            setattr(_RUN, k, v)


def doc_note(kind: str, name: str, pages: int | None = None, of: int | None = None, chars: int | None = None) -> str:
    """The person's one line about an attached file the deck did not read whole: ``cut`` (only the first pages or characters were read),
    ``skipped`` (it could not be read and was left out) or ``over`` (the documents before it filled what the deck reads)."""
    if kind == "skipped":
        return f"{name} could not be read and was left out."
    if kind == "over":
        return f"{name} was left out: the documents before it already fill what the deck reads at once."
    if pages:
        return f"Only the first {pages} of {of} pages of {name} were read." if of and of > pages else f"Only the first {pages} pages of {name} were read."
    return f"Only the first {chars:,} characters of {name} were read."


def doc_cap(d: dict, limit: int) -> dict | None:
    """Cut one read document to ``limit`` characters, at the start of a page where it has pages (whole pages only, unless the first page
    alone is longer). Changes ``d`` (text, chars, note, cut) and returns the note's parts, or None when nothing was cut."""
    text = d.get("text") or ""
    if len(text) <= limit:
        return None
    marks = [m.start() for m in re.finditer(r"(?m)^\[p\d+\]$", text)]
    at = max((i for i in marks if 0 < i <= limit), default=None)
    if at is not None:
        kept = text[:at].rstrip()
        parts = {"kind": "cut", "pages": sum(1 for i in marks if i < at), "of": d.get("pages") or len(marks)}
    else:
        kept = text[:limit]
        parts = {"kind": "cut", "chars": limit}
    d.update(text=kept, chars=len(kept), cut=True, note=doc_note(name=d.get("name") or "the document", **parts))
    return parts


def _note(key: str, name: str, **parts) -> None:
    notes = getattr(_RUN, "notes", None)
    if notes is not None:
        notes.append({"key": key, "name": name, **parts})


def _paid_check() -> None:
    check = getattr(_RUN, "check", None)
    if check:
        check()


def _transcriber():
    return getattr(_RUN, "transcribe", None) or claude_transcribe


def read_doc(key: str, path: Path) -> dict | None:
    """One attached document, read once per document: from the cache (by the file's content hash) when it was read before, else read
    (load_doc) and kept. An unreadable file is None, with a ``skipped`` note (it is cached too, so a scan nobody can read is not paid for
    again on every segment). A stop raised by the cap or a person goes on up."""
    path = Path(path).expanduser()
    cache = getattr(_RUN, "cache", None)
    entry = None
    if cache:
        try:
            h = hashlib.sha256(path.read_bytes()).hexdigest()
            entry = Path(cache) / f"{h}.json"
            got = json.loads(entry.read_text()) if entry.exists() else None
        except (OSError, ValueError):
            got = None
        if isinstance(got, dict) and (isinstance(got.get("text"), str) or got.get("unreadable")):
            if got.get("unreadable"):
                _note(key, path.name, kind="skipped")
                return None
            return {**got, "name": path.name}
    try:
        d = load_doc(path)
    except ValueError as e:   # no readable text: a scan nobody could read, an empty file. Left out and said, never a failed build
        print(f"[!] {path.name}: left out ({e})", file=__import__("sys").stderr)
        _keep(entry, {"unreadable": True})
        _note(key, path.name, kind="skipped")
        return None
    _keep(entry, d)
    return d


def _keep(entry: Path | None, rec: dict) -> None:
    if entry is None:
        return
    try:
        entry.parent.mkdir(parents=True, exist_ok=True)
        tmp = entry.with_suffix(f".{threading.get_ident()}.tmp")
        tmp.write_text(json.dumps(rec, ensure_ascii=False))
        tmp.replace(entry)
    except OSError:
        pass


#: Most pages of a scanned PDF that Claude transcribes (a longer scan is cut here and the note says so).
SCAN_PAGES_MAX = 20


def claude_transcribe(png: bytes, label: str = "page") -> str:
    """One scanned page or picture as text, read by Claude (model stages are Claude-only, ADR 0006) through brief_llm's client, so
    Bedrock is used where it is set. '' when no model is reachable or the call fails: the caller says so, it never invents."""
    import base64   # noqa: PLC0415
    try:
        import brief_llm as L   # noqa: PLC0415
        from brief_ingest import _VISION_PROMPT   # noqa: PLC0415
        from visuals.fit import HAIKU_ALIAS   # noqa: PLC0415
        msg = L._anthropic_client().messages.create(model=HAIKU_ALIAS, max_tokens=4000, messages=[{"role": "user", "content": [
            {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": base64.b64encode(png).decode()}},
            {"type": "text", "text": _VISION_PROMPT}]}])
    except Exception as e:   # noqa: BLE001
        print(f"[i] {label}: Claude could not read the page: {type(e).__name__}", file=__import__("sys").stderr)
        return ""
    spend = getattr(_RUN, "spend", None)
    if spend:   # review A: a page read is a paid call: it counts in the deck's cap and its spend ledger
        try:
            import price_table   # noqa: PLC0415 (engine/price_table.py)
            u = getattr(msg, "usage", None)
            spend(price_table.usd(HAIKU_ALIAS, getattr(u, "input_tokens", 0) or 0, getattr(u, "output_tokens", 0) or 0), "transcribe")
        except (ImportError, AttributeError, TypeError, ValueError):
            pass
    return "".join(b.text for b in msg.content if getattr(b, "type", None) == "text").strip()


def scan_text(path: Path, transcribe=None) -> tuple[str, int]:
    """The text of a scanned PDF (or a picture) read page by page by Claude: ``[pN]`` per page, and the page count."""
    import io   # noqa: PLC0415
    transcribe = transcribe or _transcriber()
    if path.suffix.lower() != ".pdf":
        _paid_check()
        return "[p1]\n" + transcribe(path.read_bytes(), path.name), 1
    import pypdfium2 as pdfium   # noqa: PLC0415 (ships with pdfplumber)
    doc = pdfium.PdfDocument(str(path))
    try:
        n = len(doc)
        parts = []
        for i in range(min(n, SCAN_PAGES_MAX)):
            buf = io.BytesIO()
            doc[i].render(scale=150 / 72).to_pil().save(buf, format="PNG")
            _paid_check()   # each page is a paid call: the cap (or a stop) is asked first
            parts.append(f"[p{i + 1}]\n" + transcribe(buf.getvalue(), f"{path.name} p{i + 1}"))
    finally:
        doc.close()
    return "\n".join(parts), n


def load_doc(path: Path) -> dict:
    """A document the person attached, as text: .docx, .txt, .md, .eml and images through
    ``brief_ingest.ingest``; a PDF page by page, each page opened with its [pN] locator (cite it as
    doc:<key>#pN). A PDF with no usable text layer (a scan) is transcribed by ingest and carried
    whole under [p1], with ``transcribed`` saying so. Never drops a page: ``pages`` counts them.
    A PowerPoint is read slide by slide and an Excel workbook sheet by sheet, each a [pN] (package 61).
    A suffix ingest does not know is read as text, as it always was (check_doc says first whether it is text)."""
    path = Path(path).expanduser()
    suffix = path.suffix.lower()
    out = {"name": path.name}
    if suffix == ".pdf":
        got = _pdf_pages(path)
        text, pages = got if got else ("", 0)
        if not text.replace("\n", " ").strip() or len(re.sub(r"\[p\d+\]|\s", "", text)) < max(200, 40 * max(1, pages)):
            from brief_ingest import _INGEST_NOTES, ingest   # noqa: PLC0415 (engine module, imported only when needed)
            try:
                alt, _ = ingest(path)
            except (SystemExit, Exception):  # noqa: BLE001  (ingest exits when pdfplumber is missing: keep the text layer we have)
                alt = ""
            if len(alt.strip()) > len(re.sub(r"\[p\d+\]", "", text).strip()):
                text, pages = "[p1]\n" + alt, pages or 1
                if _INGEST_NOTES.get("transcribed"):
                    out["transcribed"] = _INGEST_NOTES["transcribed"]
            if len(re.sub(r"\[p\d+\]|\s", "", text)) < 40:   # still nothing: Claude reads the pages as pictures
                got_text, got_pages = scan_text(path)
                if len(re.sub(r"\[p\d+\]|\s", "", got_text)) > len(re.sub(r"\[p\d+\]|\s", "", text)):
                    text, pages = got_text, got_pages
                    out["transcribed"] = "Claude read the scanned pages"
                    if got_pages > SCAN_PAGES_MAX:   # the scan was read as far as SCAN_PAGES_MAX: the person is told (load)
                        out["scan_read"] = SCAN_PAGES_MAX
        out["pages"] = pages
    elif suffix == ".pptx":   # package 61: a PowerPoint slide by slide, each slide opened with its [pN] locator (cite it as doc:<key>#pN)
        text, pages = pptx_text(path)
        out["pages"] = pages
    elif suffix == ".xlsx":   # package 61: a spreadsheet sheet by sheet, each sheet one [pN]
        text, pages, cut = xlsx_text(path)
        out["pages"] = pages
        if cut:
            out["note"] = cut
    elif suffix in INGEST_SUFFIXES:
        from brief_ingest import _INGEST_NOTES, ingest   # noqa: PLC0415
        text, _ = ingest(path)
        if _INGEST_NOTES.get("transcribed"):
            out["transcribed"] = _INGEST_NOTES["transcribed"]
        if suffix in IMAGE_SUFFIXES and not text.strip():   # no NIM or local vision endpoint: Claude reads the picture
            text, _ = scan_text(path)
            out["transcribed"] = "Claude read the picture"
    else:
        text = path.read_text(encoding="utf-8", errors="replace")
    if not re.sub(r"\[p\d+\]|\s", "", text):
        raise ValueError(f"{path.name} gave no readable text (a scan Claude could not read, or an empty file): paste its text or attach a text copy")
    out.update(text=text, chars=len(text))
    return out


#: Suffixes brief_ingest.ingest reads (a PDF is read page by page above).
INGEST_SUFFIXES = (".txt", ".md", ".text", ".eml", ".docx", ".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp")
#: Package 61: what an attached file may be for the deck to read it (a PDF, Word, PowerPoint, Excel, email, picture or plain text).
IMAGE_SUFFIXES = (".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp")
TEXT_SUFFIXES = (".txt", ".text", ".md", ".markdown", ".csv", ".tsv", ".json", ".yaml", ".yml", ".log")
#: Formats a person may attach that the deck cannot read, with what to do instead.
OLD_FORMATS = {".doc": "Word 97-2003 (.doc) files cannot be read: save it as .docx or PDF",
               ".ppt": "PowerPoint 97-2003 (.ppt) files cannot be read: save it as .pptx or PDF",
               ".xls": "Excel 97-2003 (.xls) files cannot be read: save it as .xlsx or CSV",
               ".key": "Keynote files cannot be read: export it as PowerPoint (.pptx) or PDF",
               ".pages": "Pages files cannot be read: export it as Word (.docx) or PDF",
               ".numbers": "Numbers files cannot be read: export it as Excel (.xlsx) or CSV"}
#: The first bytes of an encrypted Office file (a password-protected .docx, .pptx or .xlsx is an OLE container, not a zip).
_OLE = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"
_IMAGE_MAGIC = {".png": (b"\x89PNG",), ".jpg": (b"\xff\xd8",), ".jpeg": (b"\xff\xd8",), ".gif": (b"GIF8",), ".bmp": (b"BM",), ".webp": (b"RIFF",)}
#: Most rows read of one sheet, and most cells' text of a whole workbook: past them the read says what it left out.
XLSX_ROWS_MAX = 2000
XLSX_CHARS_MAX = 400_000
#: Most bytes of a part of an Office zip that is unpacked (a zip bomb stops here, never fills the disk or memory).
_PART_MAX = 64 * 1024 * 1024


def pptx_text(path: Path) -> tuple[str, int]:
    """The words of a PowerPoint, slide by slide: each slide's text boxes, tables and speaker notes under its [pN] locator. Returns
    (text, slide count)."""
    from pptx import Presentation   # noqa: PLC0415 (the deck's own render dependency)
    prs = Presentation(str(path))
    parts, n = [], 0
    for n, slide in enumerate(prs.slides, 1):
        lines = []
        for shape in slide.shapes:
            lines += _shape_lines(shape)
        notes = slide.notes_slide.notes_text_frame.text.strip() if slide.has_notes_slide and slide.notes_slide.notes_text_frame else ""
        if notes:
            lines.append(f"Notes: {notes}")
        parts.append(f"[p{n}]\n" + "\n".join(lines))
    return "\n".join(parts), n


def _shape_lines(shape) -> list:
    """The text lines of one slide shape: a text box's paragraphs, a table's rows (cells joined with ' | '), a group's shapes in order."""
    from pptx.shapes.group import GroupShape   # noqa: PLC0415
    out = []
    if isinstance(shape, GroupShape):
        for s in shape.shapes:
            out += _shape_lines(s)
        return out
    if getattr(shape, "has_text_frame", False) and shape.has_text_frame:
        out += [p.text for p in shape.text_frame.paragraphs if p.text.strip()]
    if getattr(shape, "has_table", False) and shape.has_table:
        out += [" | ".join(c.text.strip() for c in row.cells) for row in shape.table.rows]
    return out


def xlsx_text(path: Path) -> tuple[str, int, str]:
    """The cells of an Excel workbook, sheet by sheet (stdlib only: the .xlsx zip's shared strings and sheet XML), each sheet one [pN]
    headed by its name, a row as its cells joined with tabs. Returns (text, sheet count, what was left out or '')."""
    import xml.etree.ElementTree as ET   # noqa: PLC0415
    ns = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
          "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships"}
    with zipfile.ZipFile(path) as z:
        def part(name):
            info = z.getinfo(name)
            if info.file_size > _PART_MAX:
                raise ValueError(f"a part of it is over {_PART_MAX // (1024 * 1024)} MB unpacked")
            return ET.fromstring(z.read(info))
        names = set(z.namelist())
        shared = []
        if "xl/sharedStrings.xml" in names:
            shared = ["".join(t.text or "" for t in si.iter(f"{{{ns['m']}}}t")) for si in part("xl/sharedStrings.xml").findall("m:si", ns)]
        book = part("xl/workbook.xml")
        rels = {}
        if "xl/_rels/workbook.xml.rels" in names:
            for r in part("xl/_rels/workbook.xml.rels"):
                rels[r.get("Id")] = r.get("Target", "")
        out, chars, cut, n = [], 0, "", 0
        for n, sh in enumerate(book.findall("m:sheets/m:sheet", ns), 1):
            target = rels.get(sh.get(f"{{{ns['r']}}}id"), f"worksheets/sheet{n}.xml").lstrip("/")
            target = target if target.startswith("xl/") else "xl/" + target
            rows = []
            if target in names:
                for i, row in enumerate(part(target).iter(f"{{{ns['m']}}}row")):
                    if i >= XLSX_ROWS_MAX:
                        cut = cut or f"only the first {XLSX_ROWS_MAX} rows of a sheet are read"
                        break
                    cells = []
                    for c in row.findall("m:c", ns):
                        v, t = c.find("m:v", ns), c.get("t")
                        if t == "s" and v is not None and (v.text or "").isdigit() and int(v.text) < len(shared):
                            cells.append(shared[int(v.text)])
                        elif t == "inlineStr":
                            cells.append("".join(x.text or "" for x in c.iter(f"{{{ns['m']}}}t")))
                        else:
                            cells.append(v.text if v is not None and v.text else "")
                    if any(x.strip() for x in cells):
                        rows.append("\t".join(cells).rstrip("\t"))
            block = f"[p{n}]\nSheet: {sh.get('name') or n}\n" + "\n".join(rows)
            if chars + len(block) > XLSX_CHARS_MAX:
                cut = f"only the first {XLSX_CHARS_MAX:,} characters of the workbook are read"
                block = block[:max(0, XLSX_CHARS_MAX - chars)]
            out.append(block)
            chars += len(block)
            if chars >= XLSX_CHARS_MAX:
                break
    return "\n".join(out), n, cut


def _locked(e: BaseException) -> bool:
    """True when a PDF reader's error (or one it wraps) says the file needs a password."""
    seen = set()
    while e is not None and id(e) not in seen:
        seen.add(id(e))
        if "Password" in type(e).__name__:
            return True
        e = next((a for a in getattr(e, "args", ()) if isinstance(a, BaseException)), None) or e.__cause__ or e.__context__
    return False


def check_doc(path: Path) -> str | None:
    """Package 61: why the deck cannot read an attached file, in words a person reads ('it is password-protected'), or None when it can.
    Opens the file as load_doc will, without any model call (a scanned PDF passes: run_deck transcribes it). Never raises."""
    path = Path(path)
    suffix = path.suffix.lower()
    try:
        head = path.read_bytes()[:8192]
    except OSError:
        return "the file could not be opened"
    if not head:
        return "the file is empty"
    if suffix in OLD_FORMATS:
        return OLD_FORMATS[suffix]
    try:
        if suffix == ".pdf":
            if not head.startswith(b"%PDF") and b"%PDF" not in head[:1024]:
                return "it is not a PDF (the file may be damaged or renamed)"
            import pdfplumber   # noqa: PLC0415 (a core dependency)
            try:
                with pdfplumber.open(str(path)) as pdf:
                    if not pdf.pages:
                        return "the PDF has no pages"
            except Exception as e:   # noqa: BLE001  (pdfplumber wraps pdfminer's password error in its own)
                if _locked(e):
                    return "it is password-protected: save a copy without the password"
                raise
            return None
        if suffix in (".docx", ".pptx", ".xlsx"):
            kind = {".docx": "Word", ".pptx": "PowerPoint", ".xlsx": "Excel"}[suffix]
            if head.startswith(_OLE):
                return f"it is password-protected or saved in an old {kind} format: save a copy without the password as {suffix}"
            if not zipfile.is_zipfile(path):
                return f"it is not a {kind} file (the file may be damaged or renamed)"
            if suffix == ".docx":
                from brief_ingest import docx_text   # noqa: PLC0415
                text = docx_text(path)
            elif suffix == ".pptx":
                text = pptx_text(path)[0]
            else:
                text = xlsx_text(path)[0]
            return None if re.sub(r"\[p\d+\]|Sheet: .*|\s", "", text) else f"no words were found in this {kind} file"
        if suffix in IMAGE_SUFFIXES:
            ok = any(head.startswith(m) for m in _IMAGE_MAGIC[suffix]) and (suffix != ".webp" or head[8:12] == b"WEBP")
            return None if ok else "it is not a picture this deck can read (the file may be damaged or renamed)"
        if suffix == ".eml" or suffix in TEXT_SUFFIXES or not suffix or suffix not in INGEST_SUFFIXES:
            if b"\x00" in head:
                known = suffix == ".eml" or suffix in TEXT_SUFFIXES
                return ("it is not a text file (the file may be damaged or renamed)" if known else
                        f"this kind of file ({suffix or 'no extension'}) cannot be read: save it as PDF, Word (.docx), PowerPoint (.pptx) or text")
            return None if path.read_text(encoding="utf-8", errors="replace").strip() else "the file has no words in it"
        return None
    except Exception as e:   # noqa: BLE001  (any reader failure is an honest 'could not read', never a crash of the build)
        return f"it could not be read ({type(e).__name__}): the file may be damaged"


def _research_coverage(inp: Inputs, chain_len: int) -> dict:
    """Coverage rows for the research parts of an Inputs."""
    return dict(facts=len(inp.facts), findings=len(inp.findings),
                findings_by_status={s: sum(1 for f in inp.findings.values() if f.get("status") == s)
                                    for s in ("verified", "proposed", "rejected")},
                sources=len(inp.sources), docs={k: d["chars"] for k, d in inp.docs.items()},
                decisions=chain_len)


def load(brief: Path | None, research: Path | None = None, doc_facts: Path | None = None, docs: list | None = None,
         prompt_text: str = "", answers: dict | None = None, intake: dict | None = None, verified: dict | None = None) -> Inputs:
    """Build the Inputs for one run and record coverage of each part. ``brief`` is the brief tool's
    output (or None: the deck builds from the prompt, documents or research): a brief_object.json,
    or a Brief Maker .clan, which also carries its research pins (used as the research when no
    --research is given). ``docs``: (key, path) documents the person attached. ``prompt_text``,
    ``answers`` and ``intake`` are the person's prompt, their answers and the a0 questions; ``verified`` is their
    verify decisions on the confirm list ({ref: {by, at}})."""
    if brief is None:
        fields, htw, oq, cov = empty_brief(), {}, [], {"brief_fields": len(BRIEF_FIELDS), "brief_fields_filled": 0,
                                                       "how_to_win_points": 0, "open_questions": 0, "brief_source": "none"}
        clan = False
    else:
        clan = is_clan(Path(brief))
        fields, htw, oq, cov = load_brief_clan(brief) if clan else load_brief(brief)
    marks = cov.pop("marks", None)
    answered = cov.pop("answered", None) or []
    src = cov.pop("source_sentences", None) or {}
    issues = cov.pop("brief_issues", None) or []
    inp = Inputs(brief=fields, how_to_win=htw, open_questions=oq, prompt_text=prompt_text or "",
                 answers=answers or {}, intake=intake or {}, verified=verified or {}, marks=marks, answered=answered, brief_source=src, brief_issues=issues)
    research = research or (brief if clan else None)
    if research:
        r = load_research(research)
        inp.facts, inp.findings, inp.sources, inp.docs = r["facts"], r["findings"], r["sources"], r["docs"]
        inp.rejected_pins, inp.research_doc_id, inp.research_title = r["rejected_pins"], r["doc_id"], r["title"]
        cov.update(_research_coverage(inp, r["chain_len"]))
    left = DOCS_TEXT_MAX
    for key, path in docs or []:
        if key in inp.docs:
            raise ValueError(f"document key {key!r} is used twice: each document needs its own key")
        d = read_doc(key, path)   # once per document (cached by content), an unreadable file left out with a note, never a failed build
        if d is None:
            continue
        name = d.get("name") or Path(path).name
        if left <= 0:   # the documents before it fill what the deck reads at once
            _note(key, name, kind="over")
            continue
        if d.get("scan_read"):
            d["note"] = doc_note("cut", name, pages=d["scan_read"], of=d.get("pages"))
            _note(key, name, kind="cut", pages=d["scan_read"], of=d.get("pages"))
        cut = doc_cap(d, min(DOC_TEXT_MAX, left))
        if cut:
            _note(key, name, **cut)
        left -= d.get("chars") or len(d.get("text") or "")
        inp.docs[key] = d
    if docs:
        cov["docs"] = {k: d["chars"] for k, d in inp.docs.items()}
    if doc_facts and Path(doc_facts).exists():
        inp.doc_facts = json.loads(Path(doc_facts).read_text()).get("figures", {})
        cov["doc_figures"] = len(inp.doc_facts)
    inp.coverage = cov
    return inp


def is_territories(d) -> bool:
    """True when an upstream entry is a Territories document (routes, greenlit, crew). It is neither the brief nor the research: its routes are stage c
    (deck.from_territory); the brief and research it was made from sit beside it in ``data.upstream``, hoisted by the spin-off."""
    return isinstance(d, dict) and isinstance(d.get("territories"), list) and isinstance(d.get("greenlit"), list) and isinstance(d.get("crew"), list)


def _is_brief_data(d: dict) -> bool:
    """True when an upstream entry is a Brief Maker's data (it holds brief fields or a capture)."""
    return isinstance(d, dict) and d.get("app") != "production-tool" and (any(k in d for k in CLAN_FIELDS.values()) or "capture" in d)


def carried_brief(doc: dict) -> tuple | None:
    """``(brief id, Brief Maker data)`` of the FULL brief a Production project carries under its own ``upstream`` (production-spinoff, owner
    2026-11-23: a spin-off carries everything but the heavy media; the Brief node keeps only the spine). The brief the project's Brief node was
    taken from (``briefs.<id>.source.document_id``, newest first) wins; else the first brief there. None when the project carries none."""
    up = {k: v for k, v in ((doc or {}).get("upstream") or {}).items() if _is_brief_data(v)}
    if not up:
        return None
    briefs = (doc or {}).get("briefs") or {}
    for bid in sorted(briefs, reverse=True):   # ULIDs sort by the time they were made
        src = str((((briefs[bid] or {}).get("source")) or {}).get("document_id") or "")
        if src in up:
            return src, up[src]
    k = next(iter(up))
    return k, up[k]


_ANSWERED = re.compile(r"[\u2014\u2013-]\s*answers?\s*:|\banswered\s*:|\(answered\b|\bresolved\s*:", re.I)


def split_answered(q) -> dict | None:
    """``{question, answer}`` of a question that carries its own answer ('Is the budget inclusive of VAT? — Answer: £200k excluding VAT'), else None."""
    m = _ANSWERED.search(str(q or ""))
    if not m:
        return None
    a = str(q)[m.end():].strip().rstrip(")").strip()
    return {"question": str(q)[:m.start()].strip(), "answer": a} if a else None


def answered_question(q) -> bool:
    """True when a brief's question carries its own answer ('What is the budget? — Answer: £150,000 including VAT'): it is settled, not open.
    The questions slide lists only open ones (full-flow UAT 2026-11-23: all seven answered questions were listed, each with its answer)."""
    return bool(_ANSWERED.search(str(q or "")))


def production_brief(data: dict) -> tuple | None:
    """The brief a carried Production project holds, as ``brief_from_data`` reads it: ``(brief id, fields, how_to_win, open_questions, coverage)``;
    None when the deck carries no Production project or it holds no brief. The FULL brief it carries under its ``upstream`` is read (objectives,
    audience, mandatories, budget, timing, all of it); only a project with none (a brief linked in, not spun off) falls back to the Brief node's
    frozen spine (``briefs``). Used only when the deck has no brief of its own."""
    from . import from_production   # noqa: PLC0415  (pulls Pillow in: only when a Production project is carried)
    got = from_production.carried(data)
    if not got:
        return None
    full = carried_brief(got[1])
    if full:
        fields, htw, oq, cov = brief_from_data(full[1], [], full[0], {})
        cov["brief_source"] = "production"
        return (full[0], fields, htw, oq, cov)
    b = from_production.brief_data(got[1])
    if not b:
        return None
    fields, htw, oq, cov = brief_from_data(b[2], [], b[0], {})
    cov["brief_source"] = "production"
    return (b[0], fields, htw, oq, cov)


#: Presentation kits a Deck may hold (deck-look-kits). A kit tells the deck how to look: it is never the brief,
#: never the research, and none of its words or figures is evidence (ADR 0023 as amended by ADR 0027).
BRAND_APP, STYLE_PACK_APP = "ie.napkin.brand", "ie.napkin.style-pack"
KIT_APPS = (BRAND_APP, STYLE_PACK_APP)
#: The brand layer's reference on a pin (Contract 6, section 2): ``fact://brand/<slug>/<key>@v``.
_BRAND_REF = "fact://brand/"


def apply_research(inp: "Inputs", members: dict | None) -> bool:
    """The research a Deck document carries (its merged ``facts``, ``findings``, ``sources`` and the whole decision ``decisions`` chain, each a
    list or wrapped in its top-level key) becomes the deck's evidence: the engine server is sent these beside the prompt, so the evidence panel
    and the stages know the research the person carried. A finding rejected in the chain stays rejected; a pin the brand layer owns is dropped.
    Returns whether any research was taken. Never replaces research the Inputs already hold."""
    members = dict(members or {})
    if inp.has_research() or not any(members.get(k) for k in ("facts", "findings")):
        return False
    members, _ = _drop_kit_pins(members, set(), set())
    chain = members.get("decisions") if "decisions" in members else members.get("chain")
    r = parse_research(members.get("facts"), members.get("findings"), members.get("sources"), chain, chain_rejects_findings=True)
    inp.facts, inp.findings, inp.sources = r["facts"], r["findings"], r["sources"]
    inp.rejected_pins, inp.research_doc_id, inp.research_title = r["rejected_pins"], r["doc_id"], r["title"]
    inp.coverage.update(_research_coverage(inp, r["chain_len"]))
    return inp.has_research()


def apply_upstream_brief(inp: "Inputs", doc_id: str, doc: dict, chain: list | None = None, others: dict | None = None) -> bool:
    """A deck spun off a brief (Continue in -> Deck) takes that brief, carried whole under ``data.upstream``, through the one field mapping
    (``brief_from_data``): its fields, how to win, open questions and Confidential marks. The engine server is sent it as ``brief_upstream``.
    UAT round 4 L2: it was never sent, so a brief-only deck built from an empty brief (the intake abstained on every field) and called its
    tier 'research'. Returns whether it took it. A brief of the deck's own (or one an intake stage wrote) is never replaced.

    The chain's marks are looked up in the documents they name: the brief, what the brief carried under its own ``upstream`` (its research:
    the host sends it there, read.rs ``brief_upstream``) and ``others`` (the carried Production project). 5-tool run 2026-11-26: they were
    looked up in the brief alone, so every deck from a brief with marked research was refused. A mark naming none of them is still refused."""
    if inp.has_brief() or inp.coverage.get("brief_source", "none") not in ("none", None) or not _is_brief_data(doc):
        return False
    carried = doc.get("upstream") if isinstance(doc.get("upstream"), dict) else {}
    docs = {**{k: v for k, v in carried.items() if isinstance(v, dict) and k != doc_id},
            **{k: v for k, v in (others or {}).items() if isinstance(v, dict) and k != doc_id}}
    fields, htw, oq, cov = brief_from_data(doc, chain or [], doc_id, docs)
    inp.brief, inp.how_to_win, inp.open_questions = fields, htw, oq
    inp.marks = (inp.marks or []) + (cov.pop("marks", None) or [])
    inp.answered = cov.pop("answered", None) or []
    inp.coverage.update(cov)
    return True


def apply_production_brief(inp: "Inputs", doc_id: str, doc: dict) -> bool:
    """A deck with no brief of its own takes the brief its carried Production project holds (``briefs``, a frozen spine): the fields, and the
    parts it marked Confidential as marks. Returns whether it did. A brief of the deck's own (or one an intake stage wrote) is never replaced."""
    if inp.has_brief() or inp.coverage.get("brief_source", "none") not in ("none", None):
        return False
    pb = production_brief({"upstream": {doc_id: doc}})
    if not pb:
        return False
    cov = pb[4]
    inp.brief, inp.how_to_win, inp.open_questions = pb[1], pb[2], pb[3]
    inp.marks = (inp.marks or []) + (cov.pop("marks", None) or [])
    inp.answered = cov.pop("answered", None) or []
    inp.coverage.update(cov)
    return True


def _is_kit(key: str, entry, apps: dict | None) -> bool:
    """True when an upstream entry is a kit. The runner's app map (``lineage.attached[].app_id``) decides when it
    names the entry; with no map (or an entry it does not name) the shape does: a kit holds ``kit.version``."""
    if apps and key in apps:
        return apps[key] in KIT_APPS
    return isinstance(entry, dict) and isinstance(entry.get("kit"), dict) and "version" in entry["kit"]


def _is_brand_pin(pin: dict, kit_ids: set = frozenset()) -> bool:
    """A pin the brand layer owns: its reference (compared without regard to case), its layer (any layer starting with ``brand``), or a
    source that is an attached kit's document."""
    refs = [pin.get(k) for k in ("ref", "uri", "id")]
    if any(isinstance(r, str) and r.strip().casefold().startswith(_BRAND_REF) for r in refs):
        return True
    if str(pin.get("layer") or "").strip().casefold().startswith("brand"):
        return True
    named = {pin.get("source"), pin.get("source_id"), *(pin.get("sources") or [])}
    return bool(named & set(kit_ids))


def _drop_kit_pins(members: dict, kit_pins: set, kit_ids: set = frozenset()) -> tuple[dict, list]:
    """``members`` without the pins that arrived with a kit, and without the sources only those pins cite.
    Returns (members, dropped pin ids). A Brand Clan attach merges its pins into the deck's facts; the deck's
    facts are research, so they leave here, before anything reads them."""
    rows = _unwrap(members.get("facts"), "facts")
    gone = [p for p in rows if isinstance(p, dict) and (p.get("id") in kit_pins or _is_brand_pin(p, kit_ids))]
    if not gone:
        return members, []
    gone_ids = {p.get("id") for p in gone}
    kept = [p for p in rows if p.get("id") not in gone_ids]

    def cited(pins):
        out = set()
        for p in pins:
            for k in ("source", "source_id"):
                if p.get(k):
                    out.add(p[k])
            out.update(p.get("sources") or [])
        return out

    only_brand = cited(gone) - cited(kept)
    out = {**members, "facts": kept}
    if members.get("sources") is not None:
        out["sources"] = [s for s in _unwrap(members.get("sources"), "sources") if s.get("id") not in only_brand]
    return out, sorted(i for i in gone_ids if i)


def from_upstream(data: dict, members: dict | None = None, docs: dict | None = None, doc_facts: dict | None = None,
                  apps: dict | None = None, kit_pins: set | list | None = None, self_id: str | None = None) -> Inputs:
    """Build the Inputs from a Deck document: ``data`` is its data (``upstream.<source document id>``
    frozen sources, ``inputs.prompt``, ``intake``); ``members`` its merged ``facts``, ``findings``,
    ``sources`` and ``decisions`` (the whole carried decision chain), each a list or wrapped in its
    top-level key. ``docs`` (doc key -> {name, text, chars}) and ``doc_facts`` are what the server
    extracted from the attached documents. The brief goes through ``brief_from_data`` (CLAN_FIELDS)
    and the research through ``parse_research``, so there is one mapping. A finding rejected in
    the chain stays rejected. With no brief upstream the brief fields are empty.

    ``apps`` (``{source document id: app_id}``, from ``lineage.attached``) says what each entry is. A Brand Clan
    or Style Pack is a kit: never the brief or the research, and every pin that arrived with a kit is dropped from
    the facts (``kit_pins``: the ids the runner knows came with one; a pin marked with the brand layer's reference
    is dropped too). Without ``apps`` a kit is recognised by its ``kit.version`` block.

    ``self_id`` is the Deck document's own id (its manifest's): a ``classify`` mark in the carried chain that names the Deck itself is
    read in the Deck's own data, beside marks on the brief and the research, never refused for naming a document it does not hold."""
    data, members = data or {}, members or {}
    up = data.get("upstream") or {}
    kits = [k for k, v in up.items() if _is_kit(k, v, apps)]
    prod_ids = [k for k, v in up.items() if k not in kits and (v.get("app") == "production-tool" if isinstance(v, dict) else False)]
    terr_ids = [k for k, v in up.items() if k not in kits and is_territories(v)]
    up = {k: v for k, v in up.items() if k not in kits and k not in prod_ids and k not in terr_ids}   # a Production project or a Territories document is neither the brief nor the research
    brief_id, brief_data = next(((k, v) for k, v in up.items() if _is_brief_data(v)), (None, None))
    research_id = next((k for k, v in up.items() if k != brief_id and isinstance(v, dict) and v), None)
    dropped: list = []
    kit_ids = set(kits) | {k for k, app in (apps or {}).items() if app in KIT_APPS}
    if kits or kit_ids:
        members, dropped = _drop_kit_pins(members, set(kit_pins or ()), kit_ids)
    elif kit_pins:
        members, dropped = _drop_kit_pins(members, set(kit_pins))
    chain_list = members.get("decisions") if "decisions" in members else members.get("chain")
    chain_list = chain_list.get("decisions") if isinstance(chain_list, dict) else chain_list
    if brief_data is not None:
        # The chain's marks are looked up in the documents they name (the brief, or the research beside it), never all in the brief.
        others = {k: v for k, v in up.items() if k != brief_id}
        if self_id and self_id != brief_id:
            others[self_id] = data   # a mark on the Deck document itself is read in the Deck's own data
        fields, htw, oq, cov = brief_from_data(brief_data, chain_list or [], brief_id, others)
    else:
        fields, htw, oq, cov = empty_brief(), {}, [], {"brief_fields": len(BRIEF_FIELDS), "brief_fields_filled": 0,
                                                       "how_to_win_points": 0, "open_questions": 0, "brief_source": "none"}
        if prod_ids:   # no brief of its own: the one a carried Production project holds
            pb = production_brief(data)
            if pb:
                fields, htw, oq, cov = pb[1], pb[2], pb[3], pb[4]
    if kits:
        cov["kits_ignored"] = sorted(kits)
    if dropped:
        cov["kit_pins_dropped"] = dropped
    prompt = ((data.get("inputs") or {}).get("prompt") or {})
    intake = data.get("intake") or {}
    marks = cov.pop("marks", None)
    answered = cov.pop("answered", None) or []
    if "confidential_fields" in data:   # a Deck that carries its own marks, beside any the brief carried
        # The chain's marks were read with the brief's when there is one (each in its own document); otherwise here, upstream ones there.
        marks = (marks or []) + (marks_from_data(data) if brief_data is not None else marks_from_data(data, chain_list or [], docs=up))
    inp = Inputs(brief=fields, how_to_win=htw, open_questions=oq, prompt_text=str(prompt.get("text") or ""),
                 answers=dict(intake.get("answers") or {}), intake={k: v for k, v in intake.items() if k != "answers"}, marks=marks, answered=answered)
    chain = members.get("decisions") if "decisions" in members else members.get("chain")
    if members.get("facts") or members.get("findings") or research_id:
        title = ((up.get(research_id) or {}).get("campaign") or {}).get("name") if research_id else None
        r = parse_research(members.get("facts"), members.get("findings"), members.get("sources"), chain,
                           doc_id=research_id, title=title, chain_rejects_findings=True)
        inp.facts, inp.findings, inp.sources = r["facts"], r["findings"], r["sources"]
        inp.rejected_pins, inp.research_doc_id, inp.research_title = r["rejected_pins"], r["doc_id"], r["title"]
        inp.docs = dict(docs or {})
        cov.update(_research_coverage(inp, r["chain_len"]))
    elif docs:
        inp.docs = dict(docs)
        cov["docs"] = {k: d["chars"] for k, d in inp.docs.items()}
    pages = {k: d["pages"] for k, d in inp.docs.items() if d.get("pages")}
    if pages:
        cov["doc_pages"] = pages
    if doc_facts:
        inp.doc_facts = dict(doc_facts)
        cov["doc_figures"] = len(inp.doc_facts)
    inp.coverage = cov
    return inp


def brand_clan_copy(did: str, data: dict, read, read_example=None) -> dict:
    """The Brand Clan a deck wears, as look.brand_tokens reads it: its frozen copy, its document id, and its logo files by variant
    (``_logo_files``). Its logo files travel with it (owner 2026-11-24, "Yes it reaches deck"): the host copies each published logo to
    human/assets/brand/<brand document id>/<file> on attach and Update (napkin-host library::brand_logo_entry). ``read(entry)`` gives a
    file's bytes or None: from the deck document (--deck) or from what the middleware carried (--brand-upstream, acceptance A60).

    Its example pictures (``imagery.examples[]``, interface I-1, deck-more-pictures) travel the same way, at the same path scheme: each file
    found is matched to its example by the asset's file name for its ``rights`` and ``note`` and listed in ``_example_files`` as
    ``[{id, name, bytes, rights, note}]`` (images.brand_example_assets places only stated rights). ``read_example`` reads them (default
    ``read``: the deck document holds both)."""
    brand = {**data, "_document_id": did}
    exs = []
    for ex in ((brand.get("imagery") or {}).get("examples") or []) if isinstance(brand.get("imagery"), dict) else []:
        a = str((ex or {}).get("asset") or "") if isinstance(ex, dict) else ""
        if not a:
            continue
        name = a.rsplit("/", 1)[-1]
        got = (read_example or read)(f"human/assets/brand/{did}/{name}")
        if got:
            exs.append({"id": str(ex.get("id") or name), "name": name, "bytes": got, "rights": str(ex.get("rights") or "unknown"),
                        "note": str(ex.get("note") or "")})
    if exs:
        brand["_example_files"] = exs
    files = {}
    for lg in ((brand.get("visual") or {}).get("logos") or []):
        a = str((lg or {}).get("asset") or "")
        # "other" is what the Brand Clan editor files an uploaded logo as (app/src/shell/nui/brandClans/model.ts); look.brand_tokens
        # takes it when the Brand Clan names no logo for a dark ground (UAT 2026-11-26).
        if not a or (lg or {}).get("variant") not in ("dark", "light", "mark", "other") or lg["variant"] in files:
            continue
        got = read(f"human/assets/brand/{did}/{a.rsplit('/', 1)[-1]}")
        if got:
            files[lg["variant"]] = {"name": a.rsplit("/", 1)[-1], "bytes": got}
    if files:
        brand["_logo_files"] = files
    return brand


def from_deck_document(path: Path) -> tuple[Inputs, dict]:
    """The runner's one way into a Deck document (a ``.clan``): its Inputs through ``from_upstream`` with the app map read from
    ``lineage.attached`` (so an attached kit is never the brief or research and a Brand Clan's pins never reach the facts), and what
    the look needs: ``{apps, look (the document's look preferences), library (inputs.library.enabled), pack (Style Pack data and an
    asset reader, or None), brand (the frozen Brand Clan, or None)}``. Kits count only while ``inputs.library.enabled`` is true
    (ADR 0027); the facts filter acts always. Read on every run, so an Update (a newer frozen kit) is re-applied by construction."""
    z = zipfile.ZipFile(path)
    names = set(z.namelist())
    rd = lambda n: yaml.safe_load(z.read(n)) if n in names else None  # noqa: E731
    man, data = rd("manifest.yaml") or {}, rd("shared/data.yaml") or {}
    attached = (man.get("lineage") or {}).get("attached") or []
    # clan-sdk flattens Attached.carried into the entry, so each one names its document_id itself (manifest.rs, `#[serde(flatten)]`).
    apps = {a.get("document_id"): a.get("app_id") for a in attached if isinstance(a, dict) and a.get("document_id")}
    members = {"facts": rd("shared/facts.yaml"), "findings": rd("shared/findings.yaml"), "sources": rd("shared/sources.yaml"),
               "decisions": rd("agent/decision-chain.yaml")}
    inp = from_upstream(data, {k: v for k, v in members.items() if v is not None}, apps=apps,
                        self_id=str(man.get("document_id") or man.get("id") or "") or None)
    up = data.get("upstream") or {}
    lib = bool(((data.get("inputs") or {}).get("library") or {}).get("enabled") is True)
    pack = brand = None
    for did, app in apps.items():
        # The client's Brand Clan dresses the deck whether or not the team library is on (Brand Clan phase 2, mock e1: the library
        # is Off and the deck still wears Tidewell's look); the library gate keeps a kit's pins and pictures out of the content.
        if did in up and app == BRAND_APP and brand is None:
            brand = brand_clan_copy(did, up[did], lambda entry: z.read(entry) if entry in names else None) if isinstance(up[did], dict) else up[did]
        elif did in up and lib and app == STYLE_PACK_APP and pack is None:
            pack = (up[did], lambda p: z.read(p) if p in names else None)
    if lib is False and any(app in KIT_APPS for app in apps.values()):
        inp.coverage["kits_gated_off"] = True
    prod = next(((k, v) for k, v in up.items() if isinstance(v, dict) and v.get("app") == "production-tool"), None)   # carried whole (production-spinoff)
    terr = next(((k, v) for k, v in up.items() if is_territories(v)), None)   # carried whole (territories-spinoff-out-deck)
    return inp, {"apps": apps, "look": data.get("look") or {}, "library": lib, "pack": pack, "brand": brand, "production": prod, "territories": terr,
                 "text_mode": (data.get("inputs") or {}).get("text_mode"), "review": data.get("review") or {},
                 "deck_type": _deck_type_pick((data.get("inputs") or {}).get("deck_type"))}


def _deck_type_pick(v) -> str | None:
    """deck-types: the person's explicit pick on the type picker (``inputs.deck_type: {id, by, at}``; null or absent: no pick, 'Not sure')."""
    pid = v.get("id") if isinstance(v, dict) else None
    return pid if isinstance(pid, str) and pid else None


# ── deck-carry (owner, 2026-12-10): what the other tools made, carried into the deck ───────────────────────────────────────────
#: The research questions' statuses whose answer the deck reads (an answer with words in it); a question not answered is not evidence.
ASK_ANSWERED = ("answered", "partial")
#: The most research answers and research questions one deck takes, so a long Q&A never crowds out the findings.
ASKS_MAX, RESEARCH_QUESTIONS_MAX = 12, 8


def _ask_id(aid: str) -> str:
    return "fi_ask_" + re.sub(r"[^A-Za-z0-9_-]+", "_", str(aid))[:60]


def _answer_sentences(rec: dict) -> list:
    """An answer as ``[{text, cites}]``: the research's own sentences (ask_research writes them so), or one plain string."""
    ans = rec.get("answer")
    if isinstance(ans, str):
        return [{"text": ans.strip(), "cites": []}] if ans.strip() else []
    return [{"text": str(x.get("text") or "").strip(), "cites": [c for c in x.get("cites") or [] if isinstance(c, str)]}
            for x in ans or [] if isinstance(x, dict) and str(x.get("text") or "").strip()]


#: A research confirm label that is the research's own record of a field it filled ('Brand: LEGRANT', 'Markets: Ireland and the US'): the
#: agency confirms it in the Research tool. Asked of the client it read 'Can you confirm Brand: LEGRANT?' on the closing slide (UAT 2026-12-11
#: #29, #67, #90, #111), so it is never a client question.
_FIELD_RECORD = re.compile(r"^[A-Za-z][A-Za-z _-]{0,30}:\s*\S")


def apply_research_notes(inp: "Inputs", doc_id: str, data: dict) -> dict:
    """G3: what a carried Research document says beyond its facts and findings. Each question a person asked about the research whose
    answer is in its report (``asks.<id>``, ``in_report`` and answered or partly answered) becomes a finding the deck can cite
    (``fi_ask_<id>``, kind ``research_answer``, the research document named), its cites kept only where the deck holds them: an id is never
    invented. The report's "confirm" list (but a 'Field: value' record, _FIELD_RECORD) and what was not researched join the open questions, each saying it came from the research.
    Never replaces a finding or a question already there. Returns ``{answers, questions}`` counts. The middleware sends nothing of it when
    the person unticks Research on Start, so then this is never called."""
    data = without_internal(data or {})
    got = {"answers": 0, "questions": 0}
    asks = data.get("asks") if isinstance(data.get("asks"), dict) else {}
    for aid, rec in asks.items():
        if got["answers"] >= ASKS_MAX:
            break
        if not (isinstance(rec, dict) and rec.get("in_report") and rec.get("status") in ASK_ANSWERED and str(rec.get("question") or "").strip()):
            continue
        sents = _answer_sentences(rec)
        fid = _ask_id(aid)
        if not sents or fid in inp.findings:
            continue
        cites = [c for c in dict.fromkeys(c for x in sents for c in x["cites"]) if c in inp.facts or c in inp.findings]
        inp.findings[fid] = {"id": fid, "statement": f"Asked of the research: {str(rec['question']).strip()} Answer: " + " ".join(x["text"] for x in sents),
                             "status": "answered" if rec.get("status") == "answered" else "partly answered", "cites": cites, "kind": "research_answer",
                             "source_doc": str(doc_id), **({"so_what": "Only partly answered: " + "; ".join(str(m) for m in rec.get("missing") or [])[:300]}
                                                            if rec.get("status") == "partial" and rec.get("missing") else {})}
        got["answers"] += 1
    rep = data.get("report") if isinstance(data.get("report"), dict) else {}
    have = {str(q.get("question") or "").strip().casefold() for q in inp.open_questions if isinstance(q, dict)}
    qs = []
    for c in rep.get("confirm") or []:
        if isinstance(c, dict) and str(c.get("label") or "").strip() and not _FIELD_RECORD.match(str(c["label"]).strip()):   # UAT #29: not 'Brand: X'
            qs.append({"question": f"Can you confirm {str(c['label']).strip().rstrip('.?')}?", "why": f"Research: not yet confirmed. {str(c.get('why') or '').strip()}".strip(),
                       "priority": "normal", "from": "research", "ask": "confirm"})
    for n in rep.get("not_researched") or []:
        if isinstance(n, dict) and str(n.get("lens") or "").strip():
            where = f" in {str(n['market']).strip()}" if str(n.get("market") or "").strip() else ""
            lens = str(n["lens"]).replace("_", " ").strip()
            qs.append({"question": f"What do you know about {lens}{where}?", "why": f"Research did not cover it: {str(n.get('reason') or '').strip()}".strip().rstrip(":"),
                       "priority": "normal", "from": "research", "ask": "not_researched"})
    for q in qs:
        if got["questions"] >= RESEARCH_QUESTIONS_MAX:
            break
        if q["question"].casefold() not in have:
            have.add(q["question"].casefold())
            inp.open_questions.append(q)
            got["questions"] += 1
    if any(got.values()):
        inp.coverage["research_notes"] = dict(got)
    return got


#: The most Ideation insights and checked quotes stage b is given.
IDEATION_INSIGHTS_MAX, IDEATION_FINDS_MAX = 6, 6


def board_insights(doc: dict, route: dict) -> set:
    """The ids of the insights behind a route Ideation built from a theme of its board (engine/territory/board.py: ``origin`` {kind: board,
    theme}): the insights the theme rests on, and those its cards came from or rest on. The route's own ``evidence`` holds only the cites those
    insights expand to (brief:, f_, fi_, x_), so before this a deck never knew which insight was behind a route it was sent (UAT G5, 97). Empty
    for a route that names no theme of the board."""
    origin = route.get("origin") if isinstance(route.get("origin"), dict) else {}
    th = origin.get("theme") if origin.get("kind") == "board" else None
    board = doc.get("board") if isinstance(doc.get("board"), dict) else {}
    themes = board.get("themes") if isinstance(board.get("themes"), dict) else {}
    if not isinstance(th, str) or not isinstance(themes.get(th), dict):
        return set()
    ins = lambda xs: {x for x in xs or [] if isinstance(x, str) and x.startswith("in_")}   # noqa: E731
    out = ins(themes[th].get("rests_on"))
    for c in (board.get("ideas") or {}).values() if isinstance(board.get("ideas"), dict) else []:
        if isinstance(c, dict) and c.get("theme") == th and c.get("state", "live") == "live":
            out |= ins([c.get("from")]) | ins(c.get("rests_on"))
    return out


def ideation_material(doc: dict, route_ids: list, inp: "Inputs") -> dict | None:
    """G2: the ranked insights and the checked quotes behind the routes the person sent from Ideation, as candidate material for the storyline.
    An insight is behind a route when the route's evidence names it or the route and the insight share a theme; with none linked, the board's
    ranked insights are. Each keeps only the evidence ids the deck holds (``refs``; an id is never invented), and one resting on a derived
    finding says so. A checked quote (``quote_checked``) the route names, or one in play, is context only: it is no research pin, so it has no
    ref and is never cited. None when there is nothing."""
    if not isinstance(doc, dict):
        return None
    terr = {t.get("id"): t for t in doc.get("territories") or [] if isinstance(t, dict)}
    routes = [terr[i] for i in route_ids if i in terr]
    named = {e for t in routes for e in t.get("evidence") or [] if isinstance(e, str)}
    on_board = {id(t): board_insights(doc, t) for t in routes}   # UAT G5 (97): a board route's evidence never names an insight (in_ ids are expanded)
    named |= {i for ids in on_board.values() for i in ids}
    themes = {str(t.get("theme") or "").strip().casefold() for t in routes} - {""}
    pool = [i for i in ((doc.get("focus") or {}).get("insights") or []) if isinstance(i, dict) and str(i.get("text") or "").strip()]
    linked = [i for i in pool if i.get("id") in named or str(i.get("theme") or "").strip().casefold() in themes]
    rank = lambda i: (i.get("rank") if isinstance(i.get("rank"), int) else 99)   # noqa: E731
    insights = []
    for i in sorted(linked or pool, key=rank)[:IDEATION_INSIGHTS_MAX]:
        refs = [e for e in i.get("evidence") or [] if isinstance(e, str) and (e in inp.facts or e in inp.findings) and e not in inp.rejected_pins]
        behind = [str(t.get("name") or t.get("id")) for t in routes if i.get("id") in (t.get("evidence") or []) or i.get("id") in on_board[id(t)]]
        insights.append({k: v for k, v in {"text": str(i["text"]).strip(), "kind": i.get("kind"), "strength": i.get("strength"), "refs": refs,
                                           "derived": True if i.get("derived") else None,
                                           "chosen_upstream": True if i.get("ticked") else None,   # deck-carry fix 2: a person ticked it on the board
                                           "behind_routes": behind or None}.items() if v})
    finds = []
    for f in doc.get("finds") or []:
        if len(finds) >= IDEATION_FINDS_MAX:
            break
        if isinstance(f, dict) and f.get("quote_checked") and (f.get("id") in named or f.get("in_play")) and str(f.get("text") or "").strip():
            finds.append({k: v for k, v in {"quote": str(f["text"]).strip(), "source": f.get("source"), "date": f.get("date")}.items() if v})
    names = [str(t.get("name") or t.get("id")) for t in routes]
    return {"routes": names, "insights": insights, "quotes": finds} if insights or finds else None


def brand_voice(brand: dict | None) -> dict | None:
    """G4 (owner, 2026-12-10, changing deck-look-kits for ad copy only): the worn Brand Clan's voice, ``{tone, rules[{kind, text}]}``, a style
    guide for the executions' copy lines. Never evidence, never on any other slide; a Brand Clan with no voice gives None. The brand untick on
    Start keeps the Brand Clan, and so its voice, out."""
    v = (brand or {}).get("voice") if isinstance(brand, dict) else None
    if not isinstance(v, dict):
        return None
    tone = str(v.get("tone") or "").strip()
    rules = [{"kind": r.get("kind") if r.get("kind") in ("do", "dont") else "do", "text": str(r["text"]).strip()}
             for r in v.get("rules") or [] if isinstance(r, dict) and str(r.get("text") or "").strip()][:16]
    return {k: x for k, x in {"tone": tone, "rules": rules}.items() if x} or None


#: A quoted phrase in a voice rule: 'x', "x", ‘x’ or “x”.
_VOICE_QUOTED = re.compile(r"(?<!\w)[\"“‘']([^\"“”‘’]{2,60}?)[\"”’'](?!\w)")
#: Words before a quoted phrase that make it banned in a 'do' rule ("…, never 'consumers'").
_VOICE_NEG = re.compile(r"(?i)\b(?:never|not|no|don't|do not|avoid|without)\b[^\"“‘']{0,24}$")
#: A rule that asks for no percentages in the copy ("real litres, not abstract percentages").
_VOICE_NO_PERCENT = re.compile(r"(?i)\b(?:not|no|never|avoid|without|instead of)\b[^.;]{0,30}\bpercent(?:ages?|s)?\b")
_PERCENT = re.compile(r"\d\s*%|\bper\s?cent\b|\bpercent\b", re.I)


def voice_checks(voice: dict | None) -> list:
    """deck-carry fix 3 (owner, 2026-12-10: the voice's rules are part of the check copy is held to): what code can test of a Brand Clan's voice
    rules, ``[{rule, kind: "phrase"|"percent", phrase?}]``. A 'dont' rule bans every phrase it quotes; a 'do' rule bans a phrase it quotes
    after never/not/no ("your home, never 'consumers'"); a rule that asks for no percentages bans a percentage in a copy line. A rule code
    cannot test (tone, warmth) is left to the writer's prompt. Empty with no voice."""
    out = []
    for r in (voice or {}).get("rules") or []:
        text = str(r.get("text") or "")
        for m in _VOICE_QUOTED.finditer(text):
            ph = m.group(1).strip()
            if ph and (r.get("kind") == "dont" or _VOICE_NEG.search(text[:m.start()])):
                out.append({"rule": text, "kind": "phrase", "phrase": ph})
        if _VOICE_NO_PERCENT.search(text):
            out.append({"rule": text, "kind": "percent"})
    return out


def breaks_voice(line: str, checks: list) -> str | None:
    """The voice rule a copy line breaks (voice_checks), or None."""
    s = str(line or "")
    for c in checks or []:
        if c["kind"] == "percent" and _PERCENT.search(s):
            return c["rule"]
        if c["kind"] == "phrase" and re.search(r"(?i)(?<!\w)" + re.escape(c["phrase"]) + r"(?!\w)", s):
            return c["rule"]
    return None
