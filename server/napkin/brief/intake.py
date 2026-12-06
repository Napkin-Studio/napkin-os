"""Intake: the few questions Brief Maker may ask before it plans (feature brief-intake-qa).

Rules over the capture, no model call: the Knowledge agent has just read what the client said, so what a core
item lacks is known. At most `cap` questions, in priority order, each a gap that one sentence from
the planner would settle. Never asked: tone, insight, barrier, proposition, objection, reasons to
believe, competitors. Those are the planner's and the Strategy agent's work (strategic-planning skill), not the
client's to supply.

An answer is the client's word, as the planner gave it: it becomes one material ("Intake answers")
and one capture item per answer, the quote the answer verbatim, so the part it feeds rests on the
client with no "To confirm:" mark. It is never a field write: a field a person holds is proposed,
not written (middleware-api.md §10.5).

A question skipped, or not answered in time, changes nothing: the part is an assumption marked
"To confirm:" and the question stays in open_questions with the wording used here."""

from __future__ import annotations

import hashlib
import re

from .capture import Material, cap_id, format_question, material_id

NAME = "Intake answers"

# (key, capture keys that settle it, capture key an answer is filed under, the question, why, priority)
# In priority order. `client` is settled by the capture's named client, or by an item filed from an Intake answers material (its
# answer: background_context is a key the capture fills from anything, so only that material's item counts).
ASKS = [
    ("client", (), "background_context", "Which client and brand is this brief for?",
     "The brief is filed under the client, and the research starts from the brand.", "blocker"),
    ("objective", ("objective", "success_metrics"), "objective",
     "What is the one thing this work must achieve, and how will you measure it?",
     "The single most important thing to achieve, with its measure: a brief without one cannot be judged.",
     "blocker"),
    ("audience", ("target_audience",), "target_audience", "Who exactly is this for?",
     "If we cannot picture them, neither can the creatives.", "blocker"),
    ("budget", ("budget",), "budget", "What is the budget, and does it include VAT and the media?",
     "Scope and ambition depend on the money; a figure is never invented for the brief.", "important"),
    ("mandatories", ("mandatories", "constraints"), "mandatories",
     "Is there a line, a hero product or a legal line that must appear, or anything to avoid?",
     "The one soft mandatory the client will not say is the one that sinks the first round.", "important"),
    ("timeline", ("timeline",), "timeline", "When does it need to be live, and by when must it be agreed?",
     "It decides what can be done and when the pitch is.", "important"),
]
KEYS = [a[0] for a in ASKS]
# What each question is about, in words: a model's question using only these (and the intake question's own
# words) is the question that was answered (questions.without_answered).
ANCHORS = {"client": "client brand name", "objective": "objective goal measure kpi success",
           "audience": "audience target", "budget": "budget", "mandatories": "mandatory appear avoid",
           "timeline": "timeline timing date deadline"}


def answer_materials(materials: dict | None) -> set:
    """The ids of the document's "Intake answers" materials: what a person answered at intake, earlier."""
    return {mid for mid, m in (materials or {}).items() if isinstance(m, dict) and m.get("name") == NAME}


def with_desk_client(named: dict | None, desk_client: str) -> dict:
    """`named` with the client the desk already knows (the document's manifest client) as a named client, so the
    client question is not asked when the app can already say who it is."""
    out = dict(named or {})
    if desk_client and not out.get("client"):
        out["client"] = {"value": desk_client, "quote": desk_client, "material_id": None}
    return out


def questions(items: dict, named: dict, cap: int, answered_in: set | frozenset = frozenset()) -> list[dict]:
    """The questions the capture leaves open, most important first, at most `cap`. `items` is every capture
    item the brief holds (this job's and the document's), so an answer given before is never asked again;
    `answered_in` is the ids of the document's intake-answer materials (answer_materials), which is how an
    answered client is told from any other background_context item on a re-draft whose text names no client."""
    have = {i.get("key") for i in (items or {}).values()}
    client_answered = any(i.get("key") == "background_context" and i.get("material_id") in answered_in
                          for i in (items or {}).values())
    out = []
    for key, settled_by, _, text, why, prio in ASKS:
        if key == "client":
            if (named or {}).get("client") or client_answered:
                continue
        elif any(k in have for k in settled_by):
            continue
        out.append({"id": f"q_{key}", "key": key, "text": text, "why": why, "priority": prio, "skippable": True})
    return out[:max(0, int(cap))]


def worded(q: dict) -> str:
    """The question as open_questions holds it: `[priority] question — why`."""
    return format_question({"question": q["text"], "why_it_matters": q["why"], "priority": q["priority"]})


def answer_items(asked: list[dict], answers: dict) -> tuple[Material | None, dict, list[dict], list[dict]]:
    """(material, capture items, answered questions, skipped questions). A question with no answer, or a blank
    one, is skipped: it builds nothing. The material's id comes from its text, so the same answers are the same
    ids; each item's quote is the answer exactly as given, found in the material."""
    file_under = {a[0]: a[2] for a in ASKS}
    done, skipped = [], []
    for q in asked:
        a = answers.get(q["id"])
        (done if isinstance(a, str) and a.strip() else skipped).append(q)
    if not done:
        return None, {}, [], skipped
    text = "\n\n".join(f"Q: {q['text']}\nA: {answers[q['id']].strip()}" for q in done)
    sha = hashlib.sha256(text.encode()).hexdigest()
    mat = Material(material_id(sha), "other", NAME, sha, text=text, media_type="text/plain")
    items = {}
    for q in done:
        value = answers[q["id"]].strip()
        key = file_under[q["key"]]
        items[cap_id(key, value, mat.id)] = {"key": key, "value": value, "status": "fact", "material_id": mat.id,
                                             "quote": value}
    return mat, items, done, skipped


# -- a thin ask (feature brief-lost-drafts, WP02, the owner's D8 of 4 Dec 2026) ----------------------------------------
# When the person's words and files give the agents nothing to build on ("brief", a keyboard mash, a client's name and
# no more), the brief is not drafted on guesses: the agents ask first, on the same question card as intake, and the job
# waits for the answer. Thin is measured by code after the capture, never judged by a model.
NEEDS_ASK = "I need a little more to write a brief: what it is for, and the one thing the work must do."
# (id, capture key the answer is filed under, the question, why, skippable)
THIN_ASKS = [
    ("q_for", "business_problem", "What is this brief for? The product or campaign, and the one thing the work must do.",
     "The agents need something real to build on; without it every part would be a guess.", False),
    ("q_who", "target_audience", "Who is it for?",
     "If we cannot picture them, neither can the creatives.", True),
    ("q_musts", "constraints", "Anything the client has said about budget, timing or what must appear?",
     "Scope and must-haves come from the client; nothing is invented for them.", True),
]
THIN_FILED = {a[0]: a[1] for a in THIN_ASKS}
_WORD = re.compile(r"[^\W\d_]{2,}")


def thin_questions() -> list[dict]:
    """The questions a thin ask gets, the first one needing an answer."""
    return [{"id": qid, "key": key, "text": text, "why": why, "priority": "blocker" if not skip else "important",
             "skippable": skip} for qid, key, text, why, skip in THIN_ASKS]


def _norm(s) -> str:
    return " ".join(_WORD.findall(str(s or "").lower()))


def substantive(item: dict, client_names=(), facts_only: bool = True) -> bool:
    """A captured item the agents can build on: in at least two words, more than the client's name, and (unless
    `facts_only` is off) stated by the material, not the capture's own inference."""
    if not isinstance(item, dict) or (facts_only and item.get("status") != "fact"):
        return False
    v = item.get("value")
    v = " ".join(map(str, v)) if isinstance(v, list) else str(v or "")
    words = _norm(v)
    if len(words.split()) < 2:
        return False
    names = {_norm(n) for n in client_names if _norm(n)}
    return not any(words == n or (words in n) for n in names)


SHORT = 8  # an ask under this many words, with nothing the capture could take as said, is thin


def words_in(text) -> int:
    """How many words a person's text holds (letters only: a figure or a stray mark is not a word)."""
    return len(_WORD.findall(str(text or "")))


def thin(items: dict, client_names=(), attachments: int = 0, held_parts: int = 0, facts: int = 0,
         words: int = 0) -> bool:
    """True when nothing the person gave can be built on: no readable attachment, no part already written (other
    than the client and the project's name), no fact the brief holds, no substantive capture item, and either the
    capture read nothing it could use ("brief", a keyboard mash: no item beyond the client's name) or the ask is a
    few words ("Quillmoor Teas"). A longer ask the capture could only infer from still drafts: asking whenever a core
    item is missing would stop the one-line ask the tool is for (fix plan WP02, rejected option b)."""
    if attachments or held_parts or facts:
        return False
    if any(substantive(i, client_names) for i in (items or {}).values()):
        return False
    read = any(substantive(i, client_names, facts_only=False) for i in (items or {}).values())
    return not read or words < SHORT


def thin_answer_items(asked: list[dict], answers: dict):
    """(material, capture items, answered questions, skipped questions) for the thin ask's answers, as answer_items
    does for intake's: each answer is the client's word as the planner gave it."""
    done, skipped = [], []
    for q in asked:
        a = answers.get(q["id"])
        (done if isinstance(a, str) and a.strip() else skipped).append(q)
    if not done:
        return None, {}, [], skipped
    text = "\n\n".join(f"Q: {q['text']}\nA: {answers[q['id']].strip()}" for q in done)
    sha = hashlib.sha256(text.encode()).hexdigest()
    mat = Material(material_id(sha), "other", NAME, sha, text=text, media_type="text/plain")
    items = {}
    for q in done:
        value = answers[q["id"]].strip()
        key = THIN_FILED[q["id"]]
        items[cap_id(key, value, mat.id)] = {"key": key, "value": value, "status": "fact", "material_id": mat.id,
                                             "quote": value}
    return mat, items, done, skipped
