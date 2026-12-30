"""First-draft checks (feature brief-first-draft-checks, ADR 0035).

The default flow writes the whole brief in one call, so the per-field rubric (judge.py) never saw a first
draft. These are the pieces of it that the whole-brief review can use: what code can measure (words against a
part's limit, sentences, a standalone 'and' in the proposition), the planning skill's tests for the parts
the Review agent judges, and the one rule about marking: an assumption says it is one.

Code decides only what it can measure. Whether an 'and' joins two thoughts, or an objection is one doubt, is
the Review agent's call, given the test."""

from __future__ import annotations

import re

from .fields import RUBRIC_FIELDS
from .rubric import _sentences, and_flag

# the app's part -> the schema's rubric field
APP_RUBRIC = {"background": "background", "audience": "audience", "budget_and_scope": "budget_scope",
              "competitor_context": "competitor_context", "insight": "insight", "single_minded_proposition": "smp",
              "tone_and_world": "tone_world_assets", "mandatories": "mandatories", "job": "job", "reasons_to_believe": "reasons_to_believe",
              "barrier": "barrier", "objection": "objection", "media_roles": "media_roles", "measurement": "measurement"}
# the parts the Review agent judges against the skill's tests, and the words the review prompt names them by
TESTED_WORDS = {"insight": "the insight", "single_minded_proposition": "the proposition", "job": "the job",
                "barrier": "the barrier", "objection": "the objection", "media_roles": "the role of each medium",
                "measurement": "how we will know it worked"}
TESTED = tuple(TESTED_WORDS)
# list parts that print as a box of their own: an assumption marks the first item, which the box reads as its tag
MARKED_LISTS = ("media_roles", "measurement")
# one sentence at most: a word or a phrase is fine (Laurence, 3 Oct), several sentences are several thoughts
ONE_SENTENCE = ("single_minded_proposition", "job", "objection")
# over its limit by more than this, a part goes back; a few words over does not
MARGIN = 1.15
MARK = "To confirm:"
# the proposition and the objection rest on the insight: when it is an assumption, so are they
INHERIT = ("single_minded_proposition", "objection")
# names the brief is filed under: a guess there is a name, not a claim, and headings and file names carry it as it is
IDENTITY = ("project_name", "client")


# a name with an ampersand ("Crust & Co", "Marks & Spencer") is one thing, not two thoughts
_NAMES = re.compile(r"\b[A-Z][\w'.-]*\s+&\s+[A-Z][\w'.-]*")


def text_of(v) -> str:
    if isinstance(v, list):
        return "; ".join(text_of(x) for x in v if text_of(x))
    return v.strip() if isinstance(v, str) else ""


_LEAD_MARK = re.compile(r"(?i)^\s*to confirm:\s*")


def _spoken(v) -> str:
    """The words of a part, without the 'To confirm:' mark: the mark is not part of what is said. A list can carry
    the mark on any of its items (a redraft or a person may put it on several), so it comes off every item."""
    if isinstance(v, list):
        return "; ".join(t for t in (_LEAD_MARK.sub("", text_of(x)) for x in v) if t)
    return _LEAD_MARK.sub("", text_of(v))


def limit(key: str) -> int | None:
    rid = APP_RUBRIC.get(key)
    return (RUBRIC_FIELDS.get(rid) or {}).get("max_words") if rid else None


def max_items(key: str) -> int | None:
    rid = APP_RUBRIC.get(key)
    return (RUBRIC_FIELDS.get(rid) or {}).get("max_items") if rid else None


def item_rule(key: str) -> str:
    """The part's own words for its item cap, from its max_items test in the schema."""
    f = RUBRIC_FIELDS.get(APP_RUBRIC.get(key) or "") or {}
    return next((c["test"].rstrip(".") for c in f.get("rubric", []) if c["id"] == "max_items"), "")


def facts(whole: dict, verbatim=()) -> dict:
    """What code measured, per part the Review agent judges or that has a limit."""
    out = {}
    for k, e in whole.items():
        t = _spoken(e.get("value"))
        if not t:
            continue
        f = {}
        own = e.get("basis") == "client"
        cap = max_items(k)
        if cap and isinstance(e.get("value"), list):
            countable = [x for x in e["value"] if text_of(x) and not (k == "mandatories" and any(
                _norm_copy(span) in _norm_copy(text_of(x)) for span in verbatim))]
            f["items"], f["max_items"] = len(countable), cap
        lim = limit(k)
        if lim:
            words = len(t.split())
            if k == "mandatories":
                normalized = _norm_copy(t)
                for span in verbatim:
                    occurrence = _norm_copy(span)
                    if occurrence and occurrence in normalized:
                        words -= len(occurrence.split())
                        normalized = normalized.replace(occurrence, "", 1)
            f["words"], f["limit"] = max(0, words), lim
        if k in ONE_SENTENCE:
            f["sentences"] = len(_sentences(t))
        if k == "single_minded_proposition":
            f["standalone_and"] = and_flag(_NAMES.sub(" ", t))
        if k in PERSON_PARTS and not own:
            who = invented_person(t)
            if who:
                f["invented_person"] = who
        if k in STATING_PARTS:
            asks = asked_in(t)
            if asks:
                f["asks"] = asks[:2]
        if k in ("mandatories", "budget_and_scope"):
            tender = tender_lines(t)
            if tender:
                f["tender_terms"] = len(tender)
        if k != "open_questions":
            ph = placeholder_in(t)
            if ph:
                f["placeholder"] = ph
            voice = model_voice(t)
            if voice:
                f["model_voice"] = voice
        if f:
            out[k] = f
    return out


# A label that introduces fixed wording, up to where the wording starts: "Representative example: …", "Must read: …",
# "… word for word: …", "Warning: …" opening a line (or before quoted words), "This line must run on every ad: …". The
# same words in running prose are not a label (stress test, 2026-12-24: "a profit warning in March", "an early warning
# system", "a must read for the team", "the ads must run from 3 May" each put the rest of the line into Mandatories).
_VERBATIM_CUE = re.compile(
    r"\brepresentative\s+example\s*(?:(?::|[—–]|\s-\s)\s*|(?=\d))"
    r"|\b(?:must\s+read|must\s+run|word\s+for\s+word|verbatim)\s*:\s*"
    r"|^\s*(?:[-*•–]\s*|\d+[.)]\s*)?(?:(?:legal|health|safety|risk|regulatory|allergy|allergen)\s+)?warning\s*(?::|[—–]|\s-\s)\s*"
    r"|\bwarning\s*:\s*(?=[\"“‘'])"
    r"|\b(?:line|copy|wording|words|text|sentence|statement|disclaimer|small\s+print|notice)\b[^.:\n]{0,30}\bmust\s+(?:run|read|appear)\b[^.:\n]{0,40}:\s*", re.I)
_WORD_FOR_WORD = re.compile(r"\bword\s+for\s+word\b", re.I)  # with quoted words on its line: "Use “…” word for word"
# Tender administration is the bidder's own obligations: their insurance cover, their tax clearance, their invoices and
# payment terms, their declarations, how they submit. A topic word alone is never enough (stress test, 2026-12-24: a client
# that sells insurance, and an app that sends invoices, lost their budget, deliverables and legal lines to it).
_BIDDER = r"(?:tenderers?|bidders?|suppliers?|contractors?|(?:successful|appointed|winning|selected)\s+agency)"
_COVER = r"(?:insurance|indemnity|liability)"
_TENDER = re.compile("|".join((
    # what the bidder must hold, sign or send
    rf"\b{_BIDDER}\s+(?:must|shall|will|should|(?:is|are)\s+(?:required\s+)?to)\b[^;\n]*\b(?:{_COVER}|GDPR|data\s+protection|declarations?|submit)\b",
    rf"\b{_COVER}(?:\s+insurance)?(?:\s+cover)?(?:\s+of\s+[^;\n]{{1,30}}?)?\s+(?:is|are|will\s+be|must\s+be)\s+(?:required|held|maintained|in\s+place)\b",
    rf"\b(?:evidence|proof|certificates?)\s+of\s+(?:[\w']+\s+){{0,3}}?{_COVER}\b",
    rf"\bmust\s+(?:hold|maintain)\b[^;\n]*\b{_COVER}\b",
    r"\btax\s+clearance\b",
    r"\binvoices?\s+(?:is|are|will\s+be|shall\s+be|must\s+be|should\s+be)\s+(?:due|payable|paid|settled|submitted|issued|raised|sent)\b",
    r"\bpayment\s+terms?\s*(?:is|are|will\s+be|of|:)?\s*(?:net\s*|strictly\s+)?\d",
    r"\b\d+\s+days\s+(?:of|from|after)\s+(?:receipt|the\s+date|invoice)\b",
    r"\bconflicts?(?:\s+of\s+interest)?\s+declarations?\b|\bsigned\s+declarations?\b",
    r"\btender\s+submissions?\b|\btenders?\s+(?:must|should|are\s+to)\s+be\s+(?:submitted|received|uploaded)\b",
    r"\bdata\s+processing\s+agreement\b",
    r"\b(?:subject\s+to|disclos\w+\s+under)\s+(?:the\s+)?(?:freedom\s+of\s+information|FOI)\b",
    r"\bprocurement\s+(?:rules?|regulations?|process|procedures?|directives?|law)\b",
)), re.I)
_CREATIVE_INSTRUCTION = re.compile(r"\b(?:show|say|include|feature|use|avoid|must\s+appear|must\s+not|do\s+not|never|carry|display|promote|mention|collect|capture|request|obtain|secure|record|ask)\b", re.I)
# the client's material reads as a tender: only then is anything in the brief tender administration
_TENDER_MATERIAL = re.compile(r"\btender(?:er|ers|ing)\b|\b(?:invitation|request)s?\s+(?:to|for)\s+tenders?\b|\btender\s+(?:submissions?|documents?|"
                              r"process|responses?|deadline|reference|competition|portal)\b|\b(?:RFT|RFP|RFQ|ITT|PQQ)\b|\brequest\s+for\s+"
                              r"(?:proposals?|quotations?)\b|\bprocurement\b|\bbidders?\b|\baward\s+criteria\b|\bcontracting\s+authority\b", re.I)


def reads_as_tender(text: str) -> bool:
    """Whether the client's material reads as a tender: the test the tender filter uses, and what turns the brief's tender
    switch on when nobody set it (feature brief-tender-switch)."""
    return bool(_TENDER_MATERIAL.search(text or ""))


def _tender_line(line: str) -> bool:
    return bool(_TENDER.search(line)) and not _CREATIVE_INSTRUCTION.search(line)


def tender_lines(text: str) -> list[str]:
    """Tender/procurement lines with no instruction for the creative work."""
    return [line.strip() for line in re.split(r"(?<=[.!?;])\s+|\n+", text or "") if _tender_line(line)]


def verbatim_required(text: str) -> list[str]:
    """Client copy explicitly presented as fixed wording, in its original spelling and punctuation: what follows the
    label on its line, or the quoted words there when it quotes any."""
    found = []
    for line in (text or "").splitlines():
        m = _VERBATIM_CUE.search(line)
        if not m and not _WORD_FOR_WORD.search(line):
            continue
        rest = line[m.end():] if m else line
        quoted = [q.group(1).strip() for q in _QUOTED.finditer(rest)]
        if quoted:
            found.extend(q for q in quoted if len(q.split()) >= 2)
        elif m:
            val = rest.strip().strip('"“”\'‘’ ')
            if len(val.split()) >= 2:
                found.append(val)
    return list(dict.fromkeys(found))


def _norm_copy(text: str) -> str:
    return re.sub(r"\s+", " ", text or "").strip()


def verbatim_held(whole: dict, capture: str) -> list[str]:
    """Restore any required client wording in Mandatories, where `whole` holds that part; return the spans required, for
    word-limit accounting. A `whole` without Mandatories (a rewrite of other parts) is left as it is, and the part keeps
    its basis: the other items may be the agent's own."""
    required = verbatim_required(capture)
    entry = whole.get("mandatories")
    if not required or not isinstance(entry, dict):
        return required
    value = entry.get("value")
    items = list(value) if isinstance(value, list) else ([value] if isinstance(value, str) and value.strip() else [])
    normalized = [_norm_copy(text_of(x)) for x in items]
    for span in required:
        norm = _norm_copy(span)
        if norm in " ".join(normalized):
            continue
        items.append(fixed_copy_item(span))
        normalized.append(_norm_copy(items[-1]))
    entry["value"] = items
    return required


def fixed_copy_item(span: str) -> str:
    """A Mandatories item that carries the client's fixed wording, word for word."""
    return f'Client wording: “{span}”'


def holds_fixed_copy(item, capture: str) -> bool:
    """Whether a Mandatories item carries wording the client's material fixes (verbatim_required)."""
    return any(_norm_copy(span) in _norm_copy(text_of(item)) for span in verbatim_required(capture))


def remove_tender_terms(whole: dict, material: str | None = None) -> bool:
    """Remove procurement boilerplate from Mandatories and Budget & scope unless it directs the creative work. `material`:
    the client's words, when the caller has them; nothing is removed unless they read as a tender. A part is never
    emptied: one that would be left with nothing keeps what it had."""
    if material is not None and not _TENDER_MATERIAL.search(material):
        return False
    changed = False
    for key in ("mandatories", "budget_and_scope"):
        entry = whole.get(key)
        value = entry.get("value") if isinstance(entry, dict) else None
        if isinstance(value, list):
            new = [x for x in value if not _tender_line(text_of(x))]
        elif isinstance(value, str):
            pieces = re.split(r"(?<=[.!?])\s+|\n+", value)
            kept = [x for x in pieces if not _tender_line(x)]
            new = " ".join(kept) if len(kept) != len(pieces) else value
        else:
            continue
        if new != value and text_of(new):  # never down to nothing
            entry["value"] = new
            changed = True
    return changed


# Placeholder wording inside a part (Sai, 2026-12-03: "no text saying to be decided": a part is a finished proposal; the
# assumption mark at its start is a flag the sheet draws as a tag, never words in the sentence). The leading mark itself is
# not counted: _spoken takes it off first.
_PLACEHOLDER = re.compile(
    r"(?i)(?:\b(?:to be (?:confirmed|decided|agreed|finali[sz]ed|advised|supplied)|to confirm(?=\s*(?:[:;.,)]|$))|(?-i:[A-Z][a-z]+)\s+to confirm\b|\(\s*to confirm\b|"
    r"t\.?b\.?[cda]\b\.?|not yet (?:known|decided|agreed|set)|pending (?:client|confirmation)|"
    r"awaiting (?:the\s+)?(?:client|confirmation|sign[\s-]?off)|we (?:still )?need to confirm|"
    r"(?:client|customer|brand)\s+will\s+(?:advise|provide|supply|set)|"
    r"to confirm once|to be set once\b|"
    r"(?:client|customer|brand|team)\s+to\s+(?:supply|provide|confirm|set|advise)|"
    r"to supply(?=\s*(?:[:;.,)]|once\b|$))|"
    r"(?:targets?|figures?|dates?|budgets?|splits?|numbers?)\s+to\s+confirm|"
    r"is for the (?:client|brand) to (?:set|decide|confirm))\b|"
    r"\[[^\]]{0,40}(?:confirm|tbc|tbd|tba|insert|placeholder|blocker|important|client name|brand name|project name)[^\]]{0,40}\])")
_PLACEHOLDER_FIGURE = re.compile(r"(?<![A-Za-z])(?:XX+%?|[£$€]X+)(?![A-Za-z])")  # a figure left as XX%, £X


def placeholder_in(text: str) -> str | None:
    """The first placeholder phrase in a part's spoken words, or None."""
    m = _PLACEHOLDER.search(text or "") or _PLACEHOLDER_FIGURE.search(text or "")
    return m.group(0) if m else None


_VOICE = re.compile(r"(?i)\b(?:we infer that|we propose\b|this brief is written to)\b")


def model_voice(text: str) -> str | None:
    """The first phrase where the writer talks about writing the brief."""
    m = _VOICE.search(text or "")
    return m.group(0) if m else None


def scrub_placeholders(whole: dict, label=lambda k: k) -> tuple[dict, list[str], list[str]]:
    """Remove a trailing placeholder clause or parenthetical, preserving the stored assumption mark.

    Return changed part values, questions for the client and part keys that still need a planner's attention.
    """
    changed, questions, left = {}, [], []
    for k, entry in whole.items():
        if k == "open_questions" or not isinstance(entry, dict):
            continue
        value = entry.get("value")
        values = value if isinstance(value, list) else [value]
        output, cuts = [], []
        for item in values:
            if not isinstance(item, str):
                output.append(item)
                continue
            original = item
            mark = _LEAD_MARK.match(item)
            head = item[:mark.end()] if mark else ""
            body = item[len(head):]
            hit = _PLACEHOLDER.search(body) or _PLACEHOLDER_FIGURE.search(body)
            first_hit = hit
            for _ in range(6):  # an item may carry several placeholders; each pass removes one
                hit = _PLACEHOLDER.search(body) or _PLACEHOLDER_FIGURE.search(body)
                if not hit:
                    break
                before = body
                # Find the matched pair that actually encloses this hit. A
                # preceding clause's '(' must not pair with a later clause's ')'.
                stack, enclosing = [], None
                for pos, char in enumerate(body):
                    if char == "(":
                        stack.append(pos)
                    elif char == ")" and stack:
                        opening = stack.pop()
                        if opening < hit.start() < pos and hit.end() <= pos + 1:
                            enclosing = (opening, pos)
                if enclosing:
                    opening, closing = enclosing
                    cuts.append(body[opening + 1:closing].strip())
                    body = (body[:opening].rstrip() + body[closing + 1:]).strip()
                else:
                    separators = list(re.finditer(r"[;,—–]\s*|\s+-\s+", body[:hit.start()]))
                    tail = body[hit.end():]
                    if separators and body[:separators[-1].start()].strip() and not re.search(r"[;.!?]", tail):
                        start = separators[-1].start()
                        cuts.append(body[separators[-1].end():].strip(" .;,-—–"))
                        body = body[:start].rstrip(" ,;—–-") + "."
                    else:
                        # drop the whole ';' / sentence clause that holds the phrase, if other clauses remain
                        bounds = [0] + [m.end() for m in re.finditer(r"[;.!?]\s+", body)] + [len(body)]
                        for lo, hi in zip(bounds, bounds[1:]):
                            if lo <= hit.start() < hi:
                                clause = body[lo:hi]
                                rest = (body[:lo] + body[hi:]).strip()
                                if rest:
                                    cuts.append(clause.strip(" .;,-—–"))
                                    body = rest
                                break
                        if body == before:
                            # a single clause: take out only the phrase, keep the sentence readable
                            cuts.append(body.strip(" .;,-—–"))
                            body = (body[:hit.start()].rstrip(" ,;—–-") + " " + body[hit.end():].lstrip(" ,;—–-")).strip()
                            if not body:
                                body = before
                                break
                if not re.search(r"[.!?]$", body) and re.search(r"[;,\s]$", body):
                    body = body.rstrip(" ,;") + "."
                body = re.sub(r"\s+([.,;:])", r"\1", body)
                if body == before:
                    break
            hit = first_hit
            item = head + body
            output.append(item)
            if item == original and hit:
                left.append(k)
                # This is not safe to edit automatically. Keep the mark and
                # give the planner a concrete follow-up as well as surfacing it.
                questions.append(f"{label(k)}: resolve the placeholder '{hit.group(0)}' with the client?")
        if cuts:
            changed[k] = output if isinstance(value, list) else output[0]
            questions.extend(f"{label(k)}: {cut[:1].upper() + cut[1:]}?" for cut in cuts if cut)
        if any(isinstance(x, str) and placeholder_in(_LEAD_MARK.sub("", x)) for x in output):
            left.append(k)
    return changed, questions, list(dict.fromkeys(left))


# the parts that state what is known: a question to the client there belongs in the open questions alone (acceptance run A6,
# 2026-11-25: Budget & scope ended "Does it include VAT, and does media sit inside it?" while the same was an open
# question). The audience's own voice (insight, barrier, objection, job) may quote a question, so those are not here.
STATING_PARTS = ("background", "budget_and_scope", "mandatories", "media_roles", "measurement", "competitor_context",
                 "tone_and_world", "reasons_to_believe", "audience")
_QUOTED_SPAN = re.compile(r"[\"“‘'][^\"“”‘’']{0,200}[\"”’']")


def asked_in(text: str) -> list[str]:
    """The questions a part puts to the client: its sentences that end with '?', outside quoted words."""
    t = _QUOTED_SPAN.sub(" ", _LEAD_MARK.sub("", text or ""))
    return [x.strip() for x in re.findall(r"[^.!?;\n]+\?", t) if len(x.split()) >= 3]


# the parts that describe people: a group, never a named person the brief does not give (schema: audience prompt)
PERSON_PARTS = ("audience",)
# "Meet Priya", "Priya, 28,", "Hannah, 25-45", "Priya (28)", "Persona: Priya", "Lead: Hannah, renting…": a first name
# with an age or an age range, or a label that introduces a person (UAT round 4: "Meet Priya, 28" and, on the re-test,
# "Lead: Hannah, 25-45, renting or newly owning")
_AGE = r"(?:aged\s+)?\d{2}(?:\s*(?:-|–|—|to)\s*\d{2})?(?:\s*(?:years?\s+old|yo|y/o))?"
_NOT_FIGURE = r"(?!\s*(?:%|per\s?cent|percent|years?\s+of)|\d|[.,]\d)"
_MEET = re.compile(r"\b(?:Meet|meet|This is|Say hello to|Persona|persona|Pen portrait|pen portrait)\s*:?\s+([A-Z][a-z]{2,})\b")
_NAME_AGE = re.compile(rf"\b([A-Z][a-z]{{2,}})(?:,\s*({_AGE})\b|\s+\(({_AGE})\)){_NOT_FIGURE}")
_LABEL_NAME = re.compile(r"\b(?:Lead|Primary|Secondary|Core|Target|Hero)\s*:\s*([A-Z][a-z]{2,})(?=,|\s+(?:is|who|was)\b)")
# plural group nouns ("Renters, 22-35", "Families, 30 to 45") are a group, not a person
_GROUP_END = re.compile(r"(?:ers|ies|ents|ants|ists|ors|ees|ians|ons|ves|men|ren|ple|les|als|ics)$")
# words that look like a name before a number but are not a person ("April, 25", "London, 30")
_NOT_NAMES = set("""January February March April May June July August September October November December
Monday Tuesday Wednesday Thursday Friday Saturday Sunday Spring Summer Autumn Winter Christmas Easter
London Dublin Manchester Leeds Glasgow Edinburgh Cardiff Belfast Bristol Yorkshire England Ireland Scotland Wales
Page Section Chapter Figure Table Step Phase Wave Gen Generation Under Over Aged Ages""".split())


def invented_person(text: str) -> str:
    """The named person a part invents ("Priya, 28" or "Meet Priya"), or '' when it names none. The audience is a
    group drawn from the brief's data; a name with an age is a persona the brief never gave (UAT round 4: "Meet Priya,
    28, who rents a one-bed flat")."""
    t = _LEAD_MARK.sub("", text or "")

    def person(name: str) -> bool:
        return name not in _NOT_NAMES and not _GROUP_END.search(name.lower())

    for m in _NAME_AGE.finditer(t):
        if person(m.group(1)):
            age = (m.group(2) or m.group(3) or "").strip()
            return f"{m.group(1)}, {age}"
    for rx in (_MEET, _LABEL_NAME):
        for m in rx.finditer(t):
            if person(m.group(1)):
                return m.group(1)
    return ""


def revisions(whole: dict, verbatim=()) -> list[dict]:
    """The parts code sends back, each with the instruction: only what it can measure."""
    out = []
    for k, f in facts(whole, verbatim=verbatim).items():
        why = []
        if f.get("limit") and f["words"] > f["limit"] * MARGIN:
            why.append(f"it is {f['words']} words and the limit is {f['limit']}: cut it to at most {f['limit']} words, keeping what matters most")
        if f.get("max_items") and f["items"] > f["max_items"]:
            rule = item_rule(k)
            why.append(f"it has {f['items']} items and the rule is '{rule}': keep the {f['max_items']} strongest and drop the rest" if rule
                       else f"it has {f['items']} items and the limit is {f['max_items']}: keep the {f['max_items']} strongest and drop the rest")
        if f.get("sentences", 0) > 1:
            why.append(f"it is {f['sentences']} sentences: say it in one (a word or a phrase is fine)")
        if f.get("standalone_and"):
            why.append("it has a standalone 'and' or '&': the proposition is one thought, so keep the one that matters and say it without 'and'")
        if f.get("asks"):
            why.append(f"it asks the client a question ('{f['asks'][0]}'): a question goes only in the open questions, so say "
                       "what is known here and leave the ask to the open questions")
        if f.get("placeholder"):
            why.append(f"it says '{f['placeholder']}': write your best complete proposal plainly, with no 'to confirm', "
                       "'TBC', 'TBD', 'to be decided' or placeholder; what only the client can answer stays in the open questions")
        if f.get("model_voice"):
            why.append(f"it says '{f['model_voice']}': say it as the brief, not as the writer")
        if f.get("invented_person"):
            why.append(f"it invents a named person ('{f['invented_person']}') the brief never gives: describe the group from the brief's "
                       "data instead, with no name, age, city or habits the brief does not state")
        if why:
            said = "; ".join(why)
            out.append({"part": k, "instruction": said[:1].upper() + said[1:] + "."})  # names keep their capitals
    return out


def tests(keys) -> dict:
    """The planning skill's judged tests for the parts in TESTED, as the schema words them."""
    out = {}
    for k in keys:
        rid = APP_RUBRIC.get(k)
        if k in TESTED and rid:
            out[k] = {c["id"]: c["test"] for c in RUBRIC_FIELDS[rid]["rubric"] if c["method"] == "llm"}
    return out


_FIGURE = re.compile(r"\d[\d,.]*\d%?|\d%?")


def _figures_of(text: str) -> set:
    return {f.replace(",", "").rstrip(".") for f in _FIGURE.findall(text or "")}


def answer_backed(item: str, answers: str) -> bool:
    """An item whose every figure is one a planner gave in an answered open question ("Judged by: 1,500 stockists, 60,000
    starter bottles, 35% repeat refill" from "Answer: … 1,500 stockists and 60,000 starter bottles …; 35% …"): the
    planner's own words, not an assumption (UAT round 4, F10). An item with no figure is never backed this way."""
    figs = _figures_of(item)
    return bool(figs) and bool(answers) and figs <= _figures_of(answers)


def _mark(k: str, e: dict, answers: str = "") -> bool:
    """Put the mark on the part's text (idempotent): the value, or for MARKED_LISTS its first item that a planner's
    answer does not already back. -> whether it marked."""
    v = e.get("value")
    if k in MARKED_LISTS and isinstance(v, list):
        items = [i for i, x in enumerate(v) if isinstance(x, str) and x.strip()]
        if any(v[i].strip().lower().startswith("to confirm") for i in items):
            return False
        first = next((i for i in items if not answer_backed(v[i], answers)), None)
        if first is not None:
            v[first] = f"{MARK} {v[first].strip()}"
            return True
    elif isinstance(v, str) and v.strip() and not v.strip().lower().startswith("to confirm"):
        e["value"] = f"{MARK} {v.strip()}"
        return True
    return False


def answers_text(open_questions) -> str:
    """The planner's answers in answered open questions ("Q? — Answer: …"), joined, for answer_backed."""
    out = []
    for x in open_questions or []:
        parts = _QA_SPLIT.split(str(x), maxsplit=1)
        if len(parts) == 2:
            out.append(parts[1])
    return " ".join(out)


def mark_assumptions(entries: dict, insight: dict | None = None, answers: str = "") -> list[str]:
    """Mark each assumption 'To confirm:' (idempotent), and the proposition and objection when the insight they
    rest on is one. Run on the Brief agent's raw output, before provenance reads the sentences, so a claim and its sentence
    stay the same text. Lists (but for MARKED_LISTS, which mark their first item a planner's answer does not back),
    client words and research stay as they are. `insight`: the insight already held, when this output does not carry
    one. `answers`: the planner's answers (answers_text). -> the parts marked now."""
    marked = []

    def put(k, e):
        if _mark(k, e, answers):
            marked.append(k)

    for k, e in entries.items():
        if k not in IDENTITY and isinstance(e, dict) and e.get("basis") == "assumption":
            put(k, e)
    ins = entries.get("insight") or insight
    if isinstance(ins, dict) and (ins.get("basis") == "assumption" or text_of(ins.get("value")).lower().startswith("to confirm")):
        for k in INHERIT:
            e = entries.get(k)
            if isinstance(e, dict) and e.get("basis") not in ("client", "person", "research"):
                put(k, e)
    return marked


def mark_downgraded(entries: dict) -> list[str]:
    """Provenance moved some parts to 'assumption' (the Brief agent said research, library or client; nothing tied the claim).
    They say so too. A part with figures is left as it is: a mark in front of its first sentence would stop the
    sentence from tying to its claim."""
    marked = []
    for k, e in entries.items():
        if k in IDENTITY or not isinstance(e, dict) or not e.get("downgraded") or e.get("basis") != "assumption":
            continue
        if not re.search(r"\d", text_of(e.get("value"))) and _mark(k, e):
            marked.append(k)
    return marked


def figure_questions(entries: dict, label=lambda k: k) -> list[str]:
    """A part provenance moved to 'assumption' that holds a figure is left unmarked (mark_downgraded: a mark would
    break the tie between its first sentence and its claim). The figure is still to confirm, so it is asked of the
    client as an open question, one per part. -> the questions, in part order."""
    out = []
    for k, e in entries.items():
        if k in IDENTITY or not isinstance(e, dict) or not e.get("downgraded") or e.get("basis") != "assumption":
            continue
        t = text_of(e.get("value"))
        m = re.search(r"\S*\d\S*", t)
        if m and not t.lower().startswith("to confirm"):
            out.append(f"Which figure in {label(k).lower()} can you stand behind ({m.group(0).strip('.,;:')}), and where does it come from?")
    return out


# ── the line the planner fixed (UAT round 4, F4) ──────────────────────────────────────────────────────────────────
# A question about the campaign's line, answered with the line to use: "Which line does the board prefer, 'Clean, without
# the plastic' or 'Refill. Not landfill'? — Answer: Refill. Not landfill. Use it word for word everywhere." The line then
# belongs in mandatories, as the end line Production's end card and the deck read (production-tool brief/model.ts
# endLineOf: "End line: '…'"), not only in the answered question.
# what the question offers a choice of: a line in any of its names, or the message / phrase / words to run (UAT round 4
# re-test: "Which message does the board prefer: 'Clean, without the plastic' or 'Refill. Not landfill'?")
_LINE_Q = re.compile(r"\b(?:line|tag[\s-]?line|strap[\s-]?line|end[\s-]?line|sign[\s-]?off|slogan|endline|message|phrase|"
                     r"headline|platform)s?\b", re.I)
# a question about the legal or safety wording is never about the campaign's line
_LEGAL_Q = re.compile(r"\b(?:legal|disclaimer|warning|small\s+print|label|mandatory\s+copy|biocid\w*|terms)\b", re.I)
# an answer that says to keep the words exactly: the line it repeats is fixed, whatever the question called it
_VERBATIM = re.compile(r"\b(?:word\s+for\s+word|verbatim|exactly\s+as\s+(?:written|it\s+is)|as\s+written)\b", re.I)
_QUOTED = re.compile(r"(?<!\w)[\"'‘“]((?:[^\"'‘’“”]|(?<=\w)['’](?=\w)){2,120}?)[\"'’”](?!\w)")
_QA_SPLIT = re.compile(r"\s+—\s+Answer:\s*", re.I)
_END_LINE_ITEM = re.compile(r"^\s*(?:end[\s-]?line|sign[\s-]?off|tag[\s-]?line|brand\s+line)\b", re.I)
_NO = re.compile(r"^\s*(?:no|none|n/a|not yet|tbc|to be confirmed|neither)\b", re.I)


def _norm_words(s: str) -> list[str]:
    return re.findall(r"[a-z0-9]+", (s or "").lower())


def _answer_line(question: str, answer: str) -> str:
    """The line an answer fixes: the words it quotes, else the option of the question it repeats, in the answer's own
    words and punctuation. '' when it fixes none."""
    if not answer.strip() or _NO.match(answer):
        return ""
    q = _QUOTED.search(answer)
    if q:
        return q.group(1).strip()
    aw = _norm_words(answer)
    for opt in sorted((m.group(1) for m in _QUOTED.finditer(question)), key=lambda o: -len(_norm_words(o))):
        ow = _norm_words(opt)
        if ow and aw[:len(ow)] == ow:
            # the answer's own text up to the option's last word, with the full stop or mark that ends it
            seen, end = 0, 0
            for m in re.finditer(r"[A-Za-z0-9]+", answer):
                seen += 1
                if seen == len(ow):
                    end = m.end()
                    break
            tail = re.match(r"[.!?…]+", answer[end:])
            return (answer[:end] + (tail.group(0) if tail else "")).strip()
    return _stated_line(answer)


# a sentence that tells how to use the line rather than being it ("Use it word for word everywhere.")
_INSTRUCTION = re.compile(r"^(?:use|keep|run|put|always|please|make\s+sure|say|write|it|this|that|go\s+with|apply)\b|"
                          r"\b(?:word\s+for\s+word|verbatim|everywhere|exactly\s+as)\b", re.I)
LINE_WORDS = 15


def _stated_line(answer: str) -> str:
    """A new line an answer states unquoted: its leading sentence(s) before an instruction sentence ("Refill. Not
    landfill. Use it word for word everywhere." -> "Refill. Not landfill."). Only with that instruction after it: an
    answer that is all statement ("The board hasn't decided.") fixes nothing. UAT round 4, third re-test: the question
    offered only 'Clean, without the plastic.' and the board chose a line that was not among its options."""
    sents = [s.strip() for s in re.findall(r"[^.!?…]+[.!?…]*", answer) if s.strip()]
    first = next((i for i, s in enumerate(sents) if _INSTRUCTION.search(s)), None)
    if not first:  # None (no instruction) or 0 (the answer opens with one): no line stated before it
        return ""
    line = " ".join(sents[:first]).strip()
    return line if len(line.split()) <= LINE_WORDS else ""


def fixed_line(answered: list[str]) -> str:
    """The campaign line a planner fixed in an answered open question, or ''. The last such answer wins."""
    line = ""
    for item in answered or []:
        parts = _QA_SPLIT.split(str(item), maxsplit=1)
        if len(parts) == 2 and (_LINE_Q.search(parts[0]) or _VERBATIM.search(parts[1])) and not _LEGAL_Q.search(parts[0]):
            got = _answer_line(parts[0], parts[1])
            if got:
                line = got
    return line


# words that only say how to use a line ("'Refill. Not landfill.' used word for word", "Use 'X' word for word everywhere"):
# an item made of the line and these restates it, and the canonical end line takes its place
_RESTATE_WORDS = set("""use used using it its the a as line end endline tagline sign off signoff brand campaign must be is
always exactly verbatim word for everywhere every piece all pieces on in run runs carry carries written same wording
copy keep kept unchanged change don't do not""".split())


def _restates(item: str, line: str) -> bool:
    words, want = _norm_words(item), _norm_words(line)
    j = " ".join(words).find(" ".join(want))
    if not want or j < 0:
        return False
    rest = (" ".join(words)[:j] + " " + " ".join(words)[j + len(" ".join(want)):]).split()
    return all(w in _RESTATE_WORDS for w in rest)


def carry_fixed_line(mandatories, line: str):
    """``mandatories`` (a list or a string) with "End line: '<line>' (word for word)" FIRST: the form Production's end card
    reads. Another end line is replaced, and so is an item that only restates this line in other words ("'Refill. Not
    landfill.' used word for word", acceptance run A8: the model's own wording kept the canonical item out, because the
    line's words were already there). An item that does more than restate it stays. -> the new value, or None when the
    canonical item is already first and nothing restates it (or there is no line)."""
    if not line:
        return None
    items = [x for x in (mandatories if isinstance(mandatories, list) else
                         [s for s in re.split(r"\s*[;\n]\s*", mandatories or "") if s.strip()]) if text_of(x)]
    item = f"End line: '{line}' (word for word)"
    kept = [x for x in items if not _END_LINE_ITEM.match(text_of(x)) and not _restates(text_of(x), line)]
    new = [item] + kept
    return None if new == items else new


# ── candidate lines the client could not choose between (UAT round 4, L1) ─────────────────────────────────────────
# "MESSAGE: "Clean, without the plastic." or "Refill. Not landfill." Board can't decide." A first draft that keeps neither
# line and asks nothing about them leaves the fixed-line step nothing to act on, so code asks the question itself.
_LINE_LABEL = re.compile(r"^\s*[-*•]?\s*(?:the\s+)?(?:message|line|tag[\s-]?line|strap[\s-]?line|slogan|end[\s-]?line|"
                         r"sign[\s-]?off|endline|campaign\s+line|headline|platform)s?\s*[:\-–—]", re.I)
_UNDECIDED = re.compile(r"\b(?:can'?t|cannot|can\s+not|couldn'?t)\s+(?:decide|choose|agree|pick)|\bundecided\b|"
                        r"\b(?:choose|choosing|deciding|torn)\s+between\b|\bnot\s+sure\s+which\b|\beither\b", re.I)
_DQUOTED = re.compile(r"[\"“]([^\"“”]{2,120}?)[\"”]|(?<!\w)[‘']((?:[^‘’']|(?<=\w)['’](?=\w)){2,120}?)[’'](?!\w)")


CANDIDATE_WORDS = 15


def candidate_lines(text: str) -> list[str]:
    """The lines the client's words offer as a choice: two or more quoted options on a MESSAGE / LINE / TAGLINE line, or
    two or more quoted options joined by 'or' where the client says they cannot decide. [] when it offers none."""
    out: list[str] = []
    for row in re.split(r"\n+", text or ""):
        opts = [(a or b).strip() for a, b in _DQUOTED.findall(row)]
        opts = [o for o in opts if 1 <= len(o.split()) <= CANDIDATE_WORDS]
        if len(opts) < 2:
            continue
        joined = re.search(r"[\"”’']\s*,?\s*or\s+[\"“‘']", row, re.I)
        if _LINE_LABEL.search(row) or (joined and _UNDECIDED.search(row)):
            out += [o for o in opts if o not in out]
    return out


def line_question(candidates: list[str]) -> str:
    """The question code asks when the client named candidate lines and the draft settled none."""
    return f"Which line does the board prefer: the client's {_quote_list(candidates)}? — It is the end line every piece carries, word for word."


def _names(ask: str, line: str) -> bool:
    return " ".join(_norm_words(line)) in " ".join(_norm_words(ask))


def _quote_list(xs: list[str]) -> str:
    q = [f"'{x}'" for x in xs]
    return q[0] if len(q) == 1 else f"{', '.join(q[:-1])} or {q[-1]}"


def rewrite_line_question(question: str, candidates: list[str]) -> str:
    """A line question the agents asked without the client's own candidate lines, asked again so it names them, with the
    agency's own suggestion(s) kept as an extra option (owner, 2026-11-24: "Go for it"). "Which line does the board prefer,
    given we recommend 'The last spray bottle you'll ever need to buy'?" -> "Which line does the board prefer: the client's
    'Clean, without the plastic.' or 'Refill. Not landfill.', or our suggestion 'The last spray bottle you'll ever need to
    buy'?". Its "— why" clause, if any, stays."""
    ask, _, why = question.partition(" — ")
    ours = [(a or b).strip() for a, b in _DQUOTED.findall(ask)]
    ours = [o for o in dict.fromkeys(ours) if not any(_norm_words(o) == _norm_words(c) for c in candidates)
            and 1 <= len(o.split()) <= CANDIDATE_WORDS]
    head = f"Which line does the board prefer: the client's {_quote_list(candidates)}"
    if ours:
        head += f", or our suggestion{'s' if len(ours) > 1 else ''} {_quote_list(ours)}"
    return head + "?" + (f" — {why}" if why else "")


def settle_line_question(candidates: list[str], mandatories, questions: list[str], answered: int = 0) -> list[str] | None:
    """The questions with the client's candidate lines asked about, or None when nothing changes. No candidates, an end
    line already in mandatories, or a line question already answered: unchanged. A line question that names every
    candidate: unchanged. One that does not: rewritten in place to name them (rewrite_line_question), never a second
    question. None at all: the code's own question goes in after the first `answered` items (the planner's answers)."""
    if not candidates:
        return None
    items = [text_of(x) for x in (mandatories if isinstance(mandatories, list) else [mandatories or ""])]
    if any(_END_LINE_ITEM.match(t) for t in items):
        return None
    for i, q in enumerate(questions or []):
        ask, sep, _ = str(q).partition(" — Answer:")
        ask = ask.split(" — Left open:")[0]
        is_line = (_LINE_Q.search(ask) or any(_names(ask, c) for c in candidates)) and not _LEGAL_Q.search(ask)
        if not is_line:
            continue
        if sep or " — Left open:" in str(q):
            return None  # answered (or left open with why): the fixed-line step reads it
        if all(_names(ask, c) for c in candidates):
            return None
        out = list(questions)
        out[i] = rewrite_line_question(str(q), candidates)
        return out
    out = list(questions or [])
    out.insert(min(answered, len(out)), line_question(candidates))
    return out
