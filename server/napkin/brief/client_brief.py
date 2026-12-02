"""Client mode of Brief Maker (feature brief-client-mode): a brand director writes the brief they send to an
agency, and the check says what an agency would flag and ask next.

Nothing here is new judgement. The check is the agency side's own:

- the BetterBriefs scorecard of a client brief (capture.run_scorecard, SCORECARD_SYSTEM), the one model call,
  made only when the page asks for it (`score`);
- the questions an agency would ask, by rule: intake.questions (the agency side's own words and order) and
  capture.core_gap_questions for the core items intake does not ask about, through questions.without_answered and
  questions.dedupe, as planned.py gathers its open questions.

The template (app/templates/brief-maker/client-template.json, its sections, which capture keys each fills and which
scorecard dimensions judge it) comes with each request, from the page that holds it: a document keeps the template
it was written with, so a page made before the template changes still checks against its own sections. It is
validated here against the capture keys, the scorecard dimensions and the brief's fields, never trusted.

The hand-off is the composed brief and the answers as text: the page stores them as two client files ("Client
brief", and intake.NAME for the answers), which draft_brief reads like any brief a client sent, and intake
recognises as answered (intake.answer_materials)."""

from __future__ import annotations

import hashlib
import logging
import re

from ..util import bad
from . import intake
from .capture import LOOP1_KEYS, SCORECARD_DIMENSIONS, Material, core_gap_questions, material_id, run_scorecard
from .fields import KEYS as BRIEF_FIELDS
from .questions import dedupe, without_answered

log = logging.getLogger("napkin.client_brief")

NAME = "Client brief"  # the hand-off material's name: what Sources and Built from show
VERDICTS = ("pass", "unchecked", "vague", "missing")  # best to worst
PRIORITY = {"blocker": 0, "important": 1, "nice_to_have": 2}
# The scorecard's dimensions, in plain words for the page.
DIMENSION_LABELS = {
    "objectives_quality": "Objectives", "audience_vividness": "Audience", "single_minded_message": "One message",
    "evaluation_criteria": "How the work is judged", "budget_interlock": "Budget fits the ambition",
    "strategic_clarity": "A clear strategic choice", "language": "Plain language",
}
MAX_SECTIONS = 20
MAX_SECTION_CHARS = 8000
MAX_ANSWER_CHARS = 2000

_ID = re.compile(r"[a-z][a-z0-9_]{0,39}")
_TOP = {"id", "version", "source", "title", "note", "sections", "whole_brief"}
_SECTION_REQUIRED = {"id", "title", "asks", "required", "guidance", "maps_to", "capture_keys", "rubric_dimensions"}
_SECTION_OPTIONAL = {"named", "placeholder"}
_NAMED = ("client", "project_name")

# The capture keys each intake question is settled by (intake.ASKS), and what an answer is filed under.
_INTAKE = {key: (settled_by, file_under, text, why, prio) for key, settled_by, file_under, text, why, prio in intake.ASKS}
# Core items intake already asks about, in its own words: core_gap_questions' wording for them is dropped.
_ASKED_BY_INTAKE = {k for settled_by, *_ in _INTAKE.values() for k in settled_by} | {"target_audience"}
_CORE = "q_core_"


# ---------------------------------------------------------------------------
# The template
# ---------------------------------------------------------------------------

def _strs(v, where: str, allowed) -> list[str]:
    if not isinstance(v, list) or not all(isinstance(x, str) for x in v):
        raise bad(f"{where} must be a list of strings")
    unknown = [x for x in v if x not in allowed]
    if unknown:
        raise bad(f"{where} names {', '.join(unknown)}, which is not one of: {', '.join(allowed)}")
    return list(dict.fromkeys(v))


def validate(tpl) -> dict:
    """The template, checked: a 400 naming the first thing wrong. Its sections say which capture keys
    (capture.LOOP1_KEYS) they fill, which brief fields (fields.KEYS) they feed and which scorecard dimensions
    (capture.SCORECARD_DIMENSIONS) judge them."""
    if not isinstance(tpl, dict):
        raise bad("input.template must be an object")
    extra = set(tpl) - _TOP
    if extra:
        raise bad(f"input.template has unknown keys: {', '.join(sorted(extra))}")
    if not isinstance(tpl.get("id"), str) or not _ID.fullmatch(tpl["id"]):
        raise bad("input.template.id must be a lowercase id")
    if not isinstance(tpl.get("version"), int) or isinstance(tpl.get("version"), bool) or tpl["version"] < 1:
        raise bad("input.template.version must be a whole number from 1")
    if not isinstance(tpl.get("source"), str) or not tpl["source"].strip():
        raise bad("input.template.source must say where the sections come from")
    secs = tpl.get("sections")
    if not isinstance(secs, list) or not 1 <= len(secs) <= MAX_SECTIONS:
        raise bad(f"input.template.sections must be a list of 1 to {MAX_SECTIONS} sections")
    out, seen = [], set()
    for i, s in enumerate(secs):
        where = f"input.template.sections[{i}]"
        if not isinstance(s, dict):
            raise bad(f"{where} must be an object")
        missing = _SECTION_REQUIRED - set(s)
        if missing:
            raise bad(f"{where} lacks {', '.join(sorted(missing))}")
        extra = set(s) - _SECTION_REQUIRED - _SECTION_OPTIONAL
        if extra:
            raise bad(f"{where} has unknown keys: {', '.join(sorted(extra))}")
        if not isinstance(s["id"], str) or not _ID.fullmatch(s["id"]):
            raise bad(f"{where}.id must be a lowercase id")
        if s["id"] in seen:
            raise bad(f"{where}.id '{s['id']}' is used twice")
        seen.add(s["id"])
        for k, most in (("title", 80), ("asks", 300)):
            if not isinstance(s[k], str) or not s[k].strip() or len(s[k]) > most:
                raise bad(f"{where}.{k} must be words, at most {most} characters")
        if not isinstance(s["guidance"], str) or len(s["guidance"]) > 600:
            raise bad(f"{where}.guidance must be a string of at most 600 characters")
        if not isinstance(s["required"], bool):
            raise bad(f"{where}.required must be true or false")
        sec = {"id": s["id"], "title": s["title"].strip(), "asks": s["asks"].strip(), "required": s["required"],
               "guidance": s["guidance"].strip(),
               "maps_to": _strs(s["maps_to"], f"{where}.maps_to", BRIEF_FIELDS),
               "capture_keys": _strs(s["capture_keys"], f"{where}.capture_keys", LOOP1_KEYS),
               "rubric_dimensions": _strs(s["rubric_dimensions"], f"{where}.rubric_dimensions", SCORECARD_DIMENSIONS)}
        if "named" in s:
            if s["named"] not in _NAMED:
                raise bad(f"{where}.named must be one of: {', '.join(_NAMED)}")
            sec["named"] = s["named"]
        if "placeholder" in s:
            if not isinstance(s["placeholder"], str) or len(s["placeholder"]) > 300:
                raise bad(f"{where}.placeholder must be a string of at most 300 characters")
            sec["placeholder"] = s["placeholder"]
        out.append(sec)
    whole = _strs(tpl.get("whole_brief", []), "input.template.whole_brief", SCORECARD_DIMENSIONS)
    return {"id": tpl["id"], "version": tpl["version"], "source": tpl["source"].strip(), "sections": out,
            "whole_brief": whole}


def _texts(v, where: str, most: int, ids=None) -> dict[str, str]:
    """{id: text} with blanks dropped; a value that is not a string (or null) is refused."""
    if v is None:
        return {}
    if not isinstance(v, dict):
        raise bad(f"{where} must be an object")
    out = {}
    for k, t in v.items():
        if t is None:
            continue
        if not isinstance(t, str):
            raise bad(f"{where}.{k} must be a string")
        if len(t) > most:
            raise bad(f"{where}.{k} is over {most} characters")
        if t.strip() and (ids is None or k in ids):
            out[k] = t.strip()
    return out


# ---------------------------------------------------------------------------
# What the sections say, as the capture would hold it
# ---------------------------------------------------------------------------

def section_items(tpl: dict, sections: dict[str, str]) -> tuple[dict, dict]:
    """(capture-like items, named): a written section is a stated fact under each capture key it fills. No model
    reads it: the template already says what each section is, so the check needs no capture call."""
    items, named = {}, {}
    for s in tpl["sections"]:
        text = sections.get(s["id"])
        if not text:
            continue
        for key in s["capture_keys"]:
            items[f"cb_{s['id']}_{key}"] = {"key": key, "value": text, "status": "fact", "material_id": "client_brief",
                                            "quote": text}
        if s.get("named"):
            named[s["named"]] = {"value": text.splitlines()[0][:120], "quote": text, "material_id": "client_brief"}
    return items, named


def _question(qid: str):
    """(capture key the answer is filed under, intake key or None, the question, why, priority) for a question id
    this module gives, else None."""
    if qid.startswith("q_") and qid[2:] in _INTAKE:
        _, file_under, text, why, prio = _INTAKE[qid[2:]]
        return file_under, qid[2:], text, why, prio
    if qid.startswith(_CORE):
        key = qid[len(_CORE):]
        for q in core_gap_questions({}):
            if _core_key(q) == key:
                return key, None, q["question"], q["why_it_matters"], q["priority"]
    return None


def _core_key(q: dict) -> str:
    """The core field a core_gap_questions question is about (its wording is `What is the <key>?`, or the
    evaluation question)."""
    m = re.fullmatch(r"What is the (.+)\?", q["question"])
    return m.group(1).replace(" ", "_") if m else "evaluation_criteria"


def answer_items(answers: dict[str, str]) -> tuple[dict, dict, dict, list[dict]]:
    """(items, named, {intake key: the question}, answered questions) for the answers given in client mode: each
    a fact filed under its question's capture key, so the question it answers is settled, as intake.answer_items
    files a draft's intake answers."""
    items, named, by_intake, done = {}, {}, {}, []
    for qid, value in answers.items():
        q = _question(qid)
        if q is None:
            continue
        key, ikey, text, why, prio = q
        items[f"cb_answer_{qid}"] = {"key": key, "value": value, "status": "fact", "material_id": "client_answers",
                                     "quote": value}
        if ikey == "client":
            named["client"] = {"value": value.splitlines()[0][:120], "quote": value, "material_id": "client_answers"}
        if ikey:
            by_intake[ikey] = text
        done.append({"id": qid, "text": text, "answer": value})
    return items, named, by_intake, done


# ---------------------------------------------------------------------------
# What an agency would ask
# ---------------------------------------------------------------------------

def _section_for(tpl: dict, keys, named: str | None = None) -> str | None:
    for s in tpl["sections"]:
        if named and s.get("named") == named:
            return s["id"]
    for s in tpl["sections"]:
        if set(keys) & set(s["capture_keys"]):
            return s["id"]
    return None


def agency_questions(tpl: dict, items: dict, named: dict, by_intake: dict) -> list[dict]:
    """The questions an agency would ask next, each once, most important first: intake's (its own words), then
    the core items intake leaves to the planner, then through without_answered and dedupe."""
    qs = []
    for q in intake.questions(items, named, len(intake.ASKS)):
        settled_by = _INTAKE[q["key"]][0]
        qs.append({"id": q["id"], "key": q["key"], "text": q["text"], "why": q["why"], "priority": q["priority"],
                   "section": _section_for(tpl, settled_by or ("background_context",),
                                           "client" if q["key"] == "client" else None)})
    for q in core_gap_questions(items):
        key = _core_key(q)
        if key in _ASKED_BY_INTAKE:
            continue
        qs.append({"id": _CORE + key, "key": key, "text": q["question"], "why": q["why_it_matters"],
                   "priority": q["priority"], "section": _section_for(tpl, (key,))})
    left = set(without_answered([q["text"] for q in qs], by_intake))
    qs = [q for q in qs if q["text"] in left]
    kept: list[dict] = []
    for q in qs:  # one at a time, so each kept question keeps its id, section and priority
        got, _ = dedupe([k["text"] for k in kept] + [q["text"]])
        if len(got) > len(kept):
            kept.append({**q, "text": got[-1]})
    return sorted(kept, key=lambda q: PRIORITY.get(q["priority"], 9))


# ---------------------------------------------------------------------------
# The hand-off
# ---------------------------------------------------------------------------

def compose(tpl: dict, sections: dict[str, str]) -> str:
    """The client brief as one text, each written section under its title: what the scorecard judges and what
    the agency side reads."""
    parts = [f"## {s['title']}\n\n{sections[s['id']]}" for s in tpl["sections"] if sections.get(s["id"])]
    return ("# " + NAME + "\n\n" + "\n\n".join(parts)).strip() if parts else ""


def answers_text(done: list[dict]) -> str:
    """The answers as intake.answer_items words them, `Q: …\\nA: …`."""
    return "\n\n".join(f"Q: {q['text']}\nA: {q['answer']}" for q in done)


def material(text: str, name: str = NAME) -> Material:
    sha = hashlib.sha256(text.encode()).hexdigest()
    return Material(material_id(sha), "other", name, sha, text=text, media_type="text/plain")


# ---------------------------------------------------------------------------
# The check
# ---------------------------------------------------------------------------

def _worst(verdicts) -> str:
    return max(verdicts, key=VERDICTS.index, default="pass")


def check(view, inp: dict) -> dict:
    """check_client_brief@1: the sections judged and the questions an agency would ask. `view` is a CaptureView
    (the model and the job, nothing else); it is called once, for the scorecard, only when `score` is true and a
    section is written."""
    tpl = validate(inp.get("template"))
    ids = {s["id"] for s in tpl["sections"]}
    sections = _texts(inp.get("sections"), "input.sections", MAX_SECTION_CHARS, ids)
    answers = _texts(inp.get("answers"), "input.answers", MAX_ANSWER_CHARS)
    score = inp.get("score", True)
    if not isinstance(score, bool):
        raise bad("input.score must be true or false")

    s_items, s_named = section_items(tpl, sections)
    a_items, a_named, by_intake, done = answer_items(answers)
    questions = agency_questions(tpl, {**s_items, **a_items}, {**a_named, **s_named}, by_intake)
    text = compose(tpl, sections)

    card, note = None, None
    if score and text:
        try:
            card = run_scorecard(view, [material(text)])
        except Exception as e:  # noqa: BLE001 - the rules stand without the judge
            log.warning("check_client_brief: the scorecard did not answer: %s", str(e)[:200])
            note = "The check by the agency's judge could not be made just now; the gaps below are by rule."
    elif score:
        note = "Write a section first: there is nothing to judge yet."
    dims = {d["dimension"]: {**d, "label": DIMENSION_LABELS.get(d["dimension"], d["dimension"])}
            for d in (card or {}).get("dimensions", [])}

    out_sections, claimed = [], set()
    for s in tpl["sections"]:
        claimed.update(s["rubric_dimensions"])
        written = bool(sections.get(s["id"]))
        mine = [dims[d] for d in s["rubric_dimensions"] if d in dims]
        if not written:
            verdict, fix = "missing", s["asks"]
        elif card is None:
            verdict, fix = "unchecked", None
        else:
            # a written section the judge finds wanting is vague, not missing: the words are there
            verdict = _worst("vague" if d["verdict"] == "missing" else d["verdict"] for d in mine)
            fix = next((d.get("fix") for d in mine if d["verdict"] != "pass" and d.get("fix")), None)
            if verdict != "pass" and not fix:
                fix = s["guidance"] or s["asks"]
        out_sections.append({"id": s["id"], "title": s["title"], "required": s["required"], "written": written,
                             "verdict": verdict, "fix": fix, "dimensions": mine,
                             "asks": [q["text"] for q in questions if q["section"] == s["id"]]})
    brief = [dims[d] for d in SCORECARD_DIMENSIONS if d in dims and (d not in claimed or d in tpl["whole_brief"])]

    missing_req = [s["title"] for s in out_sections if s["required"] and not s["written"]]
    weak = [s for s in out_sections if s["verdict"] in ("vague", "missing") and s["written"]]
    if not text:
        summary = "Nothing written yet. Start with the sections marked required."
    elif card is None:
        summary = (f"{len(missing_req)} required section(s) still to write. " if missing_req else "Every required section is written. ") \
            + f"An agency would ask {len(questions)} question(s)."
    else:
        summary = card.get("summary") or ""
        if missing_req:
            summary = (summary + f" {len(missing_req)} required section(s) still to write.").strip()
    result = {
        "summary": summary.strip(), "template": f"{tpl['id']}@{tpl['version']}", "scored": card is not None,
        "sections": out_sections, "brief": brief, "questions": questions,
        "answered": [{"id": q["id"], "text": q["text"]} for q in done],
        "ready": card is not None and not missing_req and not weak,  # judged, every required section written, none wanting
        "handoff": {"client_brief": {"label": NAME, "text": text} if text else None,
                    "answers": {"label": intake.NAME, "text": answers_text(done)} if done else None},
    }
    if card is not None:
        result["single_mindedness"] = card["single_mindedness"]
    if note:
        result["note"] = note
    return result
