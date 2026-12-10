"""A System 1 checker in shadow: Laya (or jev) scores what the seed reads and
writes, and the scores are logged beside what the pipeline decided. Nothing is
dropped or changed on them; whether they may filter is decided on a pilot's
data, after their calibration is checked against the main model and a hand check.

  screen(port, question, market, candidates) -> [{url, p}]   before research_select
  fact(port, fact, evidence) -> p | None                      after the rules pass a fact
  category(port, fact, evidence, leaf_name) -> p | None       after the model filed it under a category

`port` is a JevPort (napkin/jev.py): jev itself, or Laya served locally behind the
same POST /v1/systemone (NAPKIN_JEV_BASE_URL). A failure is "not checked", never a
verdict: screen gives p None for that page, fact gives None.
"""

from __future__ import annotations

from ..jev import JevError, noul

# Laya's English checkpoint reads 512 tokens of state: the title and the top of a page.
PAGE_CHARS = 1200
QUOTE_CHARS = 1200

ANSWERS = noul("Does this page state figures, rules or positions that answer the question for this market?",
               "it does: the page holds an answer, or part of one, for this market",
               "it does not: the page is off the question, off the market, or holds no answer")

STATES = noul("Does the quote state this fact: the same value and unit, for this period and market?",
              "it states the fact as given",
              "it does not: a different value, unit, period or market, or the quote only mentions it")


def screen(port, question: str, market: str, candidates: list[dict]) -> list[dict]:
    out = []
    for c in candidates:
        state = {"question": question, "market": market, "title": c.get("title") or "",
                 "page": (" ".join(c.get("passages") or []) or c.get("page") or "")[:PAGE_CHARS]}
        try:
            p = port.ask(state, {"answers": ANSWERS})["answers"]
        except JevError:
            p = None
        out.append({"url": c["url"], "p": None if p is None else round(p, 4)})
    return out


def _fact_state(fact: dict, evidence: list[dict]) -> dict:
    return {"fact": {k: fact.get(k) for k in ("key", "qualifier", "value", "unit", "market",
                                              "period_start", "period_end")},
            "quote": " … ".join(e["quote"] for e in evidence)[:QUOTE_CHARS]}


def fact(port, fact: dict, evidence: list[dict]) -> float | None:
    try:
        return round(port.ask(_fact_state(fact, evidence), {"states": STATES})["states"], 4)
    except JevError:
        return None


def category(port, fact: dict, evidence: list[dict], leaf_name: str) -> float | None:
    """After the main model filed a fact under a category: is its quote about that category?"""
    q = noul(f"Is the quote about {leaf_name}?",
             "it is: the quote describes this category",
             "it is not: the quote is about another category, or none")
    try:
        return round(port.ask(_fact_state(fact, evidence), {"filed": q})["filed"], 4)
    except JevError:
        return None
