"""The tender part of a brief (feature brief-tender-switch; middleware-api.md §10.4).

A brief made from a public tender keeps every bid fact. With the tender switch on, the capture reads the material as it
always does and says, for each item, what kind of bid fact it is. This module then builds `data.tender` in code from
those items: five groups a bid team works from, each row a fixed label, the tender's own sentence and the capture item
it came from. No model writes a word of it, so nothing is reworded or invented. A fact a bid needs that the tender does
not state becomes a question for the buyer.

The groups, the kinds, their labels and the questions are declared once, in golden_brief.schema.json `modules.tender`.
The sorting is the capture's tag when it gives one; else a rule on the tender's own words; else the item's Loop-1 key
(an award criterion, a budget line and a date are always rows), so a missing tag never loses a fact.

Nothing here reads planned._said (the first 12,000 characters): the rows come from every capture item, and the capture
reads all the material up to capture.MAX_CHARS.
"""

from __future__ import annotations

import re

from ..rules.quotes import find_quote
from . import checks
from .fields import RUBRIC

MODULE = RUBRIC["modules"]["tender"]
GROUPS = MODULE["groups"]
KINDS = {k["id"]: {**k, "group": g["id"]} for g in GROUPS for k in g["kinds"]}
NOT_STATED = MODULE["not_stated"]
MAX_ASKS = MODULE["max_asks"]
# The room the capture's answer gets with the switch on: a tender holds several times the items of a client brief, and a
# cut-off answer loses the stage (PatientModel doubles it once more).
CAPTURE_MAX_TOKENS = 24000
# A row's words: the whole sentence that holds the item's quote, unless that runs past this many characters.
WORDS_MAX = 420
# Budget & scope says what a stated value covers when it holds this share of the value sentence's content words.
COVERED = 0.8

NOTE = """
This material is a TENDER (a request for tenders, proposals or quotations). A bid team will work from your capture, so
capture EVERY bid fact as its own item with its verbatim quote, however administrative: each award criterion and
sub-criterion with its weight (price or cost included), the pass mark or minimum score, the price-scoring formula, page,
length and format limits, who marks it; each pass or fail requirement (turnover, each insurance level, case studies or
references, each mandatory document and declaration); each date (the last date for clarification questions, the
submission deadline with its time, presentations, award and standstill, contract start); the contract (its value or
ceiling with exactly what it covers, its term and extensions, lots, the procedure, the reference number, what is not
included); and how to submit (the portal or address, the file format, how long the tender must stay valid, the language,
the contact and canvassing rules). Put each under the closest key (evaluation_criteria, constraints, timeline, budget),
never under mandatories unless it binds the creative work. One fact per item; quote the tender's whole sentence or line.
Each item also carries `tender`: the kind of bid fact it is, from the list in the schema, or null when it is not a bid
fact (the campaign's objectives, audience, deliverables, tone, creative mandatories)."""

# What run_capture needs to read a tender (capture.py knows nothing else about this module).
CAPTURE = {"note": NOTE, "tags": list(KINDS), "max_tokens": CAPTURE_MAX_TOKENS}


def switch(asked, stored, text: str) -> tuple[bool, str]:
    """Whether the brief is a tender, and who said so. `asked`: draft_brief's input.tender (a person's switch) wins;
    else the choice a person stored in the brief (data.tender.set_by is "person") stands; else the material decides
    (checks.reads_as_tender). -> (on, "person" | "material")."""
    if isinstance(asked, bool):
        return asked, "person"
    if isinstance(stored, dict) and stored.get("set_by") == "person" and isinstance(stored.get("on"), bool):
        return stored["on"], "person"
    return checks.reads_as_tender(text), "material"


# ── sorting an item the capture did not tag ──────────────────────────────────────────────────────────────────────────
_MONTH = r"(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)"
_DATE = re.compile(rf"\b\d{{1,2}}(?:st|nd|rd|th)?\s+{_MONTH}\b|\b{_MONTH}\s+\d{{1,2}}\b|\b\d{{1,2}}[/.]\d{{1,2}}[/.]\d{{2,4}}\b|"
                   r"\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}[:.]\d{2}\s*(?:am|pm|hrs|hours)?\b|\b\d{1,2}\s*(?:am|pm)\b|\bnoon\b", re.I)
_MONEY = re.compile(r"[€£$]\s?\d|\b(?:EUR|GBP|USD)\s?\d|\b\d[\d,.]*\s?(?:euro|euros|pounds|sterling)\b", re.I)
_WEIGHT = re.compile(r"\b\d{1,3}(?:\.\d+)?\s?%|\b\d+\s+(?:marks|points)\b|\bweight\w*\b", re.I)
_BID_WORDS = re.compile(r"\b(?:tender\w*|bid(?:s|ders?)?|suppliers?|applicants?|candidates?|contractors?|submissions?|proposals?)\b", re.I)
_SENDING = r"\b(?:tenders?|responses?|submissions?|proposals?|bids?|quotations?)\b"


def _rx(pattern):
    return re.compile(pattern, re.I)


# (kind, the words that say it, what else its sentence must hold). First match wins, so the order is part of the rule:
# a sentence about the last date for questions is not the submission deadline, and "the contract will run for 24 months
# from the date of award" is the term, not the award.
_RULES = (
    ("pass_mark", _rx(r"\bpass\s*mark\b|\b(?:minimum|qualifying|threshold)\s+(?:score|marks?)\b|\bminimum\s+threshold\b"), None),
    ("price_formula", _rx(r"\bformula\b|\bscored\s+as\b|\blowest\s+(?:\w+\s+){0,2}(?:price|cost|bid)\s*(?:/|÷|divided)"), None),
    ("format_limit", _rx(r"\b\d+\s+(?:A4\s+)?(?:pages?|words)\b|\bpage\s+limit\b|\bword\s+(?:limit|count)\b|\bfont\b"), None),
    ("panel", _rx(r"\b(?:evaluation|assessment|selection|tender)\s+(?:panel|team|committee|board)\b"), None),
    ("criterion", _rx(r"\bcriteri(?:a|on)\b|\bquality\b|\bcost\b|\bprice\b"), _WEIGHT),
    ("turnover", _rx(r"\bturnover\b|\bannual\s+revenue\b"), None),
    ("insurance", _rx(r"\b(?:insurance|indemnity|liability)\b"), None),
    ("experience", _rx(r"\bcase\s+stud(?:y|ies)\b|\breferees?\b|\b(?:previous|similar|comparable)\s+(?:contracts?|projects?|work|experience)\b"), None),
    ("document", _rx(r"\btax\s+clearance\b|\bdeclarations?\b|\bESPD\b|\bprocurement\s+document\b|\bpricing\s+schedule\b|\bcertificates?\b|"
                     r"\bmust\s+be\s+(?:submitted|supplied|included|enclosed|returned)\s+with\b"), None),
    ("clarification_deadline", _rx(r"\bclarifications?\b|\bquer(?:y|ies)\b|\bquestions\b"), _DATE),
    ("presentation", _rx(r"\bpresentations?\b|\bpitch(?:es)?\b|\binterviews?\b"), None),
    ("submission_deadline", _rx(rf"(?=.*{_SENDING})(?=.*\b(?:deadline|closing\s+(?:date|time)|due|no\s+later\s+than|by|before)\b)"), _DATE),
    ("procedure", _rx(r"\b(?:open|restricted|negotiated|competitive)\s+(?:procedure|dialogue)\b|\bframework\s+agreement\b|\bmini[\s-]competition\b"), None),
    ("term", _rx(r"\b(?:contract|agreement|framework)\b.*\b(?:\d+\s+(?:months|years?)|term|extend(?:ed)?|extension)\b|"
                 r"\binitial\s+term\b.*\b\d+\s+(?:months|years?)\b|\bextend(?:ed)?\s+(?:by|for)\b"), None),
    ("contract_start", _rx(r"\b(?:contract|services?|work)\s+(?:will\s+|is\s+to\s+)?(?:start|commence|begin)s?\b|\bcommencement\b|\bstart\s+date\b"), None),
    ("award", _rx(r"\bstandstill\b|\b(?:contract\s+)?award\b|\bawarded\b"), None),
    ("excluded", _rx(r"\bnot\s+included\b|\bis\s+excluded\b|\b(?:contracted|bought|procured)\s+separately\b|\bout(?:side)?\s+(?:of\s+)?(?:the\s+)?scope\b"), None),
    ("value", _rx(r"\bbudget\b|\bceiling\b|\b(?:contract|estimated|total|maximum)\s+value\b|\bmaximum\b|\bfees?\b"), _MONEY),
    ("lots", _rx(r"\blots\b|\blot\s+\d+\b|\bdivided\s+into\s+lots?\b"), None),
    ("reference", _rx(r"\b(?:RFT|RFP|RFQ|ITT|PQQ|tender|contract|notice)\s+(?:reference|ref\b\.?|number|no\b\.?|id)\b|\breference\s+(?:number|no\b\.?)"), None),
    ("validity", _rx(r"\bremain\s+valid\b|\bvalid\s+for\b|\bvalidity\b"), None),
    ("contact", _rx(r"\bcanvass\w*\b|\ball\s+communications?\b|\blobby\w*\b"), None),
    ("how_to_send", _rx(r"\bportal\b|\bby\s+(?:e-?mail|post|hand)\b|\b(?:submitted|uploaded|sent|returned)\s+(?:electronically|through|via|to)\b|\bhard\s+cop(?:y|ies)\b"), None),
    ("file_format", _rx(r"\bPDF\b|\bfile\s+format\b"), None),
    ("language", _rx(rf"{_SENDING}.*\bin\s+(?:English|Irish|Welsh|French|German|Spanish)\b|\blanguage\s+of\s+the\s+(?:tender|response|submission)\b"), None),
)
_RULED = {kind for kind, _, _ in _RULES}
# Loop-1 keys whose items may be bid facts when the capture gave no tag, and the kind one is when no rule names it.
# None: a row only when a rule names the kind (a creative constraint is not a bid fact).
_BY_KEY = {"evaluation_criteria": "criterion", "budget": "value", "timeline": "date", "constraints": None,
           "decision_makers": None}
# From any other key (the background, say), only these: a reference number or the procedure is never creative content.
_ANYWHERE = ("reference", "procedure", "panel")


def said(words: str) -> str | None:
    """The kind of bid fact a sentence states, by rule, or None."""
    for kind, rx, also in _RULES:
        if rx.search(words) and (also is None or also.search(words)):
            return kind
    return None


def states(kind: str, words: str) -> bool:
    """Whether a sentence states this kind of bid fact, by the kind's own rule (whatever else it also states)."""
    return any(k == kind and rx.search(words) and (also is None or also.search(words)) for k, rx, also in _RULES)


def kind_of(item: dict, tag=None) -> str | None:
    """The kind of bid fact a capture item is, or None when it is not one. The capture's tag when it is one of the
    kinds; else a rule on the item's own words; else its key's default. A tag gives way only when its own rule does
    not see that kind in the words and a two-signal rule (a criterion with its weight, a value with its money, a
    deadline with its date) sees another: the real run of 24 Dec 2026 tagged "The contract will be awarded … on the
    following criteria and weightings" as how to send the tender."""
    if tag in KINDS:
        words = item.get("quote") or ""
        sure = next((k for k, rx, also in _RULES if also is not None and rx.search(words) and also.search(words)), None)
        if sure and sure != tag and tag in _RULED and not states(tag, words):
            return sure
        return tag
    if item.get("status") != "fact" or not item.get("quote"):
        return None  # an inference is never a fact of the tender
    key = item.get("key")
    kind = said(item["quote"])
    if key not in _BY_KEY:
        return kind if kind in _ANYWHERE else None
    if kind:
        return kind
    if key == "constraints":
        return "requirement" if _BID_WORDS.search(item["quote"]) else None
    return _BY_KEY[key]


# ── a row's words: the tender's own sentence ─────────────────────────────────────────────────────────────────────────
_SENT_END = re.compile(r"(?<=[.!?])[\"”’')]*\s+(?=[\"“‘'(]?[A-Z0-9€£$])")
_BULLET = re.compile(r"^[\s\-*•–]+")


def words_of(text: str, quote: str) -> str | None:
    """The whole sentence (or sentences) of `text` that hold `quote`, as written: a quote that starts mid-sentence is
    carried back to the sentence's start and on to its end, within its line. The quote itself when that runs past
    WORDS_MAX. None when the quote is not in the text."""
    pos = find_quote(text, quote)
    if not pos:
        return None
    start, end = pos
    lo = text.rfind("\n", 0, start) + 1
    hi = text.find("\n", end)
    hi = len(text) if hi < 0 else hi
    line = text[lo:hi]
    cuts = [0] + [m.end() for m in _SENT_END.finditer(line)] + [len(line)]
    a = max(c for c in cuts if c <= start - lo)
    b = min(c for c in cuts if c >= end - lo)
    whole = _BULLET.sub("", line[a:b]).strip()
    own = text[start:end].strip()
    return whole if own in whole and len(whole) <= max(WORDS_MAX, len(own)) else own


# ── the block ────────────────────────────────────────────────────────────────────────────────────────────────────────
# what a stated value must also say: whether VAT is in it, and whether media is
_QUALIFIED = {"value_vat": re.compile(r"\bVAT\b|\bvalue\s+added\s+tax\b", re.I), "value_media": re.compile(r"\bmedia\b", re.I)}


def build(items: dict, tags: dict, mats) -> list[dict]:
    """The five groups, in order, from the capture's items: [{id, label, rows, missing}]. A row is {kind, label, words,
    cap, material_id}; `words` is the material's own text. Rows keep the kinds' order, then the capture's. The same
    sentence under the same kind is one row. `missing`: the facts a bid needs that nothing states, each {kind, label,
    ask}."""
    text = {m.id: m.text for m in mats or [] if getattr(m, "readable", False)}
    rows, seen, facts = {g["id"]: [] for g in GROUPS}, set(), []
    for cid, it in (items or {}).items():
        if it.get("status") == "fact" and it.get("quote"):
            facts.append(it["quote"])
        kind = kind_of(it, (tags or {}).get(cid))
        if not kind or it.get("status") != "fact" or not it.get("quote"):
            continue
        words = words_of(text.get(it.get("material_id"), ""), it["quote"]) or it["quote"]
        if (kind, words) in seen:
            continue
        seen.add((kind, words))
        k = KINDS[kind]
        rows[k["group"]].append({"kind": kind, "label": k["label"], "words": words, "cap": cid,
                                 "material_id": it["material_id"]})
    out = []
    for g in GROUPS:
        order = [k["id"] for k in g["kinds"]]
        got = sorted(rows[g["id"]], key=lambda r: order.index(r["kind"]))  # stable: the capture's order within a kind
        have = {r["kind"] for r in got}
        missing = []
        for k in g["kinds"]:
            if k.get("ask") and k["id"] not in have and not any(states(k["id"], f) for f in facts):
                missing.append({"kind": k["id"], "label": k["label"], "ask": k["ask"]})
            if k["id"] in have:
                missing += [{"kind": q["id"], "label": q["label"], "ask": q["ask"]} for q in k.get("qualifiers") or []
                            if not _QUALIFIED[q["id"]].search(" ".join(r["words"] for r in got))]
        if g.get("ask") and not got:
            missing.append({"kind": g["id"], "label": g["label"], "ask": g["ask"]})
        out.append({"id": g["id"], "label": g["label"], "rows": got, "missing": missing})
    return out


def counts(groups) -> tuple[int, int]:
    """(rows, missing) over the groups."""
    return sum(len(g["rows"]) for g in groups), sum(len(g["missing"]) for g in groups)


def asks(groups) -> list[str]:
    """The questions for the buyer, in the order of need (modules.tender.ask_order); any other, after."""
    found = {m["kind"]: m["ask"] for g in groups or [] for m in g.get("missing") or []}
    order = [k for k in MODULE["ask_order"] if k in found] + [k for k in found if k not in MODULE["ask_order"]]
    return [found[k] for k in order]


def with_asks(questions: list[str], buyer: list[str], maximum: int = MAX_ASKS) -> list[str]:
    """The open questions with the buyer's after them: each asked once (one the agents or the planner already ask is
    not asked again), at most `maximum` added. The tender part lists every missing fact whatever is cut here."""
    from .questions import same_ask  # questions reads intake, which reads capture: not at import
    out, added = list(questions or []), 0
    for q in buyer or []:
        if added >= maximum:
            break
        if any(same_ask(have, q) for have in out):
            continue
        out.append(q)
        added += 1
    return out


# ── Budget & scope keeps what a stated value covers ──────────────────────────────────────────────────────────────────
_WORD = re.compile(r"[a-z0-9][a-z0-9,.]*[a-z0-9]|[a-z0-9]")
_SMALL = set("that this with from will must shall have been than into their which were they them each".split())


def _content(words: str) -> set:
    return {w for w in _WORD.findall((words or "").lower()) if (len(w) >= 4 or any(c.isdigit() for c in w)) and w not in _SMALL}


def covers(text: str, words: str) -> bool:
    """Whether `text` already says what `words` says: it holds at least COVERED of its content words."""
    need = _content(words)
    return not need or len(need & _content(text)) / len(need) >= COVERED


def value_rows(groups) -> list[dict]:
    """The rows that state the contract's value: a money figure, and not a rule about tenders ("tenders over the ceiling
    are rejected" stays in the tender part)."""
    return [r for g in groups or [] if g["id"] == "contract" for r in g["rows"]
            if r["kind"] == "value" and _MONEY.search(r["words"]) and not _BID_WORDS.search(r["words"])]


def said_in_tender(words: str) -> str:
    """A value sentence as Budget & scope carries it: the tender's words, marked as such."""
    return f"The tender says: “{words}”"


def keep_value_words(entry: dict, groups) -> list[str]:
    """Budget & scope (`entry`, a cleaned part) keeps what a stated value covers. For each value row whose sentence the
    part does not already cover, the tender's own sentence is added after it, with a client claim citing its capture
    item. -> the cap_ ids added (none when the part says it already, or holds no words)."""
    from .provenance import sentences
    value = entry.get("value") if isinstance(entry, dict) else None
    if not isinstance(value, str) or not value.strip():
        return []
    added = []
    for r in value_rows(groups)[:2]:
        if covers(value, r["words"]):
            continue
        before = value.rstrip()
        if not re.search(r"[.!?][\"”’')]*$", before):
            before += "."
        value = f"{before} {said_in_tender(r['words'])}"
        new = sentences(value)[len(sentences(before)):]
        entry["claims"] = list(entry.get("claims") or []) + [{"text": t, "kind": "client", "cites": [r["cap"]], "by": "code"}
                                                              for t in new]
        entry["cites"] = list(dict.fromkeys(list(entry.get("cites") or []) + [r["cap"]]))
        added.append(r["cap"])
    if added:
        entry["value"] = value
    return added
