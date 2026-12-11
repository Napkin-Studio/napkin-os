"""Model stages for Deck Maker, run with ``run_deck --live`` (paid: Sai approves first). Each
stage returns (output_dict, usage) and its output is the same JSON the recorded stage files
hold, so the assembler cannot tell a live stage from a recorded one. Run live on six mock
briefs and a seed-round investor deck (2026-10-05); Lumen Water stages a-d and fit are still recorded stand-ins.

Models and effort are MODELS and EFFORT below (kickoff §4, ADR 0016). A judge never runs on
its writer's model.

| stage   | function       | job                                         | model             | effort |
|---------|----------------|---------------------------------------------|-------------------|--------|
| a0      | intake()       | fill missing brief fields, ask (<= 5 Qs)    | claude-sonnet-5-5 | medium |
| a       | requirements() | requirements + scoring read                 | claude-sonnet-5-5 | medium |
| b       | storyline()    | storyline, hero, human truth, voices        | claude-opus-5-5   | high   |
| c       | territories()  | three territories                           | claude-opus-5-5   | high   |
| c_judge | territories()  | blind territory ranking                     | claude-sonnet-5-5 | low    |
| d       | idea()         | idea, line, executions, messages: in parts (idea_in_parts), never another model | claude-opus-5-5   | high   |
| d_criterion | criterion_answer() | tender: one written answer per scored criterion, a word budget from its weight (one call each) | claude-opus-5-5 | medium |
| i       | investor()     | investor deck story (kind=investor)         | claude-opus-5-5   | high   |
| insight_judge | insight_judge() | four yes/no tests and a paraphrase on each of stage b's three insight candidates, blind | claude-sonnet-5-5 | low |
| fit     | fit()          | does each headline's evidence support it    | claude-sonnet-5-5 | medium |
| e       | copy()         | tighten over-budget slides, and narrow `not`/`partly` headlines to their evidence (one call) | claude-sonnet-5-5 | low    |
| red_team | red_team()    | a skeptical buyer's objections to the finished deck (one call, after e) | claude-sonnet-5-5 | medium |

Not built yet: a2 (figures from image-only pages) and h (visual QA on rendered slides).

Calls go through ``brief_llm`` so transport (CLI login or API), retries, the Claude-only rule
(ADR 0006) and the token ledger are the engine's own.
"""
from __future__ import annotations

import contextlib
import hashlib
import json
import os
import re
import sys
import threading
import time
from pathlib import Path

from . import profiles, spec
from .inputs import BRIEF_FIELDS

ENGINE = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ENGINE)]

PROMPTS = Path(__file__).parent / "prompts"
MODELS = {"a": "claude-sonnet-5-5", "b": "claude-opus-5-5", "c": "claude-opus-5-5",
          "c_judge": "claude-sonnet-5-5", "d": "claude-opus-5-5", "e": "claude-sonnet-5-5", "fit": "claude-sonnet-5-5"}
MODELS["e"] = "claude-sonnet-5-5"
MODELS["a0"] = "claude-sonnet-5-5"
MODELS["i"] = "claude-opus-5-5"
MODELS["red_team"] = "claude-sonnet-5-5"   # a Claude model, never the writer's (ADR 0006); a non-Claude red team is not wired here
MODELS["d_criterion"] = "claude-opus-5-5"   # one tender criterion's written answer: the writer's model, as stage d
MODELS["g"] = "claude-sonnet-5-5"   # the picture subjects (deck-image-gen): one call per deck, on its own card
MODELS["insight_judge"] = "claude-sonnet-5-5"   # never the writer's model (ADR 0006: Claude only; a non-Claude judge is not wired here)
MODELS["production_pick"] = "claude-sonnet-5-5"   # deck-prod-picker: the optional tie-break on metadata rows only (Claude only, never Gemini)
MODELS["m"] = "claude-sonnet-5-5"   # deck-simple-plan: the one map-and-fill call that writes stages b and d from the attached sources (deck/sourced.py)
MODELS["v"] = "claude-haiku-5-5"   # deck-looks: the graphic choice per slide (designed.PICK_SCHEMA); on Bedrock as global.anthropic.claude-haiku-5-5 (checked 2026-12-10)
EFFORT = {"v": "low", "m": "medium","g": "low", "a0": "medium", "a": "medium", "b": "high", "c": "high", "c_judge": "low", "d": "high", "fit": "medium", "e": "low", "i": "high", "insight_judge": "low", "red_team": "medium", "d_criterion": "medium", "production_pick": "low"}   # copy tightening is mechanical: low effort (medium cost up to $1.27 a deck)
#: Slide types whose headlines make claims the fit judge reads.
JUDGED = ("real_question", "chart", "insight", "audience", "proposition", "measurement", "innovation",
          "problem", "why_now", "solution", "product", "market", "business_model", "traction", "competition", "gtm",
          "financials", "upside", "founders", "ask", "risks", "what_we_know")
CHUNK_CHARS = 60_000       # documents are split, never clipped (Sai: never drop input)


#: What a deck type's guidance block says about itself.
HOOK = ("Guidance for this kind of deck. It adds to the rules above, never overrides one, and never allows a fact, "
        "name, figure or legal line the inputs do not give.")


def _sysmsg(name: str, stage: str, profile: dict | None = None) -> str:
    """A stage's system prompt: its prompts/<name> file, with, when the deck type (profile) has guidance for the
    stage (profiles.guidance), a <type_guidance> block of those lines placed before the file's input rule
    ("Inputs are the only source"), so the rule still has the last word. With no profile, or none for the stage, the text is the file's own."""
    text = (PROMPTS / name).read_text()
    lines = profiles.guidance(profile, stage)
    if stage == "e":   # deck-types slice 4: the lines the type's title form selects (none for claim and criterion; only with the recipes on)
        lines = lines + [x for x in profiles.title_guidance(profile) if x not in lines]
    if not lines:
        return text
    block = "<type_guidance>\n" + HOOK + "\n" + "\n".join(f"- {x}" for x in lines) + "\n</type_guidance>\n"
    body = text.rstrip("\n").split("\n")
    at = next((i for i, ln in enumerate(body) if ln.startswith("Inputs are the only source:")), len(body))
    return "\n".join(body[:at] + block.rstrip("\n").split("\n") + body[at:]) + "\n"


#: The repair call's system prompt: the bad reply goes in as data, the answer is the JSON alone.
REPAIR_SYSTEM = ("You repair a reply that was meant to be one JSON object but cannot be parsed. Return the same content as one "
                 "valid JSON object and nothing else: no prose, no code fence. Keep every field and every value as it was; "
                 "fix only the syntax (quotes, commas, brackets, truncation). Add nothing and drop nothing.")
#: How much of a bad reply the repair call is shown (the head and the tail are what break).
REPAIR_CHARS = 60_000
#: Same-prompt retries before the repair call. Was 2: an unusable reply is nearly always the same reply again (19 Nov 2026: every
#: stage b of six client runs failed three times on trailing prose after the JSON, then the repair call read it). The reader now takes
#: the one outermost object with prose around it (brief_llm._outer_value), so a retry is for a real failure, and one is enough.
RETRIES = 1
#: A transport fault (timeout, dropped connection, HTTP 408/409/429/5xx: brief_llm._is_transient) gets this many more tries on the SAME model,
#: waiting TRANSIENT_BACKOFF seconds before each, before the call counts as failed. Never another model (stage d above all: owner, 2026-12-05).
TRANSIENT_RETRIES = 2
TRANSIENT_BACKOFF = (2.0, 8.0)
#: The most one model request may take, in seconds. Was the SDK's default (600 s, not set by us) with the SDK's own 2 retries on top, so a
#: hung call could hold a stage for 30 minutes unseen; now the SDK does not retry (the engine does, above, and logs it) and the bound is
#: stated. 600 s keeps every recorded stage (the slowest, stage d, 518 s) inside it. NAPKIN_DECK_CALL_TIMEOUT overrides it.
CALL_TIMEOUT_S = float(os.environ.get("NAPKIN_DECK_CALL_TIMEOUT", "") or 600)


def _repair_user(bad: str) -> str:
    """The user turn of the repair call: the unusable reply, in a tag, as data."""
    bad = bad if len(bad) <= REPAIR_CHARS else bad[:REPAIR_CHARS // 2] + "\n...\n" + bad[-REPAIR_CHARS // 2:]
    return f"<unusable_reply>\n{bad}\n</unusable_reply>\nReturn that reply as one valid JSON object only."


def _call(stage: str, user: str, system: str) -> tuple[dict, dict]:
    """One JSON call on the stage's model at its effort; returns (obj, usage).

    Usage comes from a private ledger (brief_llm._stats_scope), not snapshots of the global one:
    _stats_snapshot() on a fresh process deadlocks (it takes the stats lock, then _ledger() resets
    the empty ledger under the same lock). The effort goes through brief_llm.pinned_effort, which a
    pinned-model call honours (route efforts apply to routed calls only).

    A reply is read whole (one complete outermost object; a fence or a paragraph around it is ignored, brief_llm._outer_value). A reply
    that is still not usable JSON gets RETRIES same-prompt tries, then one repair call (REPAIR_SYSTEM): the bad text goes back and valid
    JSON only is asked for (investor level A failed at stage i on this). The extra call's tokens are in the usage. ``usage['usd']`` is
    the ledger's real figure when the transport gives one, else an ESTIMATE from tokens (spec.estimate_usd, ``usd_estimated``)."""
    import brief_llm as L
    t = time.time()
    bad: list = []

    def reader(raw):
        """Read a reply as one whole JSON object, keeping the text so a repair call can be shown it."""
        bad.append(raw)
        return L._loads_lenient(raw, whole=True)

    failure: dict = {}

    def ask(text, sysmsg, retries):
        """One JSON call on the stage's model, reading replies through ``reader``: a transport fault gets TRANSIENT_RETRIES more tries
        on the same model after TRANSIENT_BACKOFF (brief_llm._json_call); the model, effort and token cap are the stage's own."""
        del bad[:]
        failure.clear()
        return L._json_call(text, system=sysmsg, model=MODELS[stage], only_model=True, parse=reader, max_tokens=16000, retries=retries,
                            transient_retries=TRANSIENT_RETRIES, backoff=TRANSIENT_BACKOFF, failure=failure)

    repaired = False
    with L.pinned_effort(EFFORT[stage]), L.call_options(timeout=CALL_TIMEOUT_S, max_retries=0), L._stats_scope() as led:
        obj = ask(user, system, RETRIES)
        if obj is None and bad and str(bad[-1]).strip():
            repaired = True
            obj = ask(_repair_user(str(bad[-1])), REPAIR_SYSTEM, 0)
        # stage checks: a reply missing a required field is asked for once more (a part of stage d is held to its part's check, _checked_as)
        obj, reasked, still = _complete(getattr(_PART, "check", None) or stage, obj, user, system, ask, getattr(_PART, "expect", None))
    usage = _usage(stage, led, t)
    if obj is None:
        why = (f"the reply from {MODELS[stage]} left out {'; '.join(still)}, and the re-ask did too" if still else
               f"no usable reply from {MODELS[stage]}" + (" (and the repair call failed)" if repaired else ""))
        err = L.NoClaudeAvailable(f"deck stage {stage}: {why}")
        # what the server and the run need: which stage, whether the last fault was a transport one (the segment may be resumed once),
        # and what the failed tries spent (the cost cap counts it)
        err.stage, err.transient, err.usage = stage, failure.get("kind") == "transient", usage
        raise err
    if repaired:
        usage["repaired"] = True
    if reasked:
        usage["reasked"] = reasked
    return obj, usage


def _usage(stage: str, led: dict, t: float) -> dict:
    """A call's usage from its private ledger: tokens, model, seconds, calls, and usd (the transport's figure, else an estimate)."""
    usage = {k: int(led.get(k, 0) or 0) for k in ("prompt_tokens", "completion_tokens", "cache_read_tokens", "cache_creation_tokens")}
    usage.update(model=MODELS[stage], secs=round(time.time() - t, 1), calls=int(led.get("calls", 0) or 0))
    real = led.get("usd") or led.get("cost_usd")
    if real:
        usage["usd"] = round(float(real), 4)
    else:
        usage.update(usd=spec.estimate_usd(MODELS[stage], usage["prompt_tokens"], usage["completion_tokens"], usage["cache_read_tokens"], usage["cache_creation_tokens"]), usd_estimated=True)
    return usage


def _prompt_block(inp) -> str:
    """The person's prompt (sentences numbered, citable as prompt:<n>) and answers (answer:<qid>) as a
    block for a stage's input; empty when there is neither, so a brief-only run sends what it always sent."""
    from .refs import answer_text, prompt_sentences
    out = ""
    if inp.prompt_text.strip():
        out += "\n<prompt>\n" + "\n".join(f"[prompt:{i}] {t}" for i, t in enumerate(prompt_sentences(inp.prompt_text), 1)) + "\n</prompt>"
    ans = [f"[answer:{q}] {answer_text(inp, q)}" for q in inp.answers if answer_text(inp, q)]
    if ans:
        out += "\n<answers>\n" + "\n".join(ans) + "\n</answers>"
    return out


def _facts_block(inp, limit=None) -> str:
    """Research pins and findings as citable lines; rejected findings are never sent. A finding's ``so_what``
    (the research's own reading of why it matters) goes beside its statement when it has one."""
    lines = [f"[{f['id']}] {f['entity']} {f['key']} = {f['value']} {f.get('unit', '')} (as of {f.get('as_of')}, {f.get('confidence')})"
             for f in inp.facts.values() if f["id"] not in inp.rejected_pins]
    for f in inp.findings.values():
        if f.get("status") == "rejected":
            continue
        so_what = str(f.get("so_what") or "").strip()   # the finding's own reading of why it matters, beside its statement
        lines.append(f"[{f['id']}] FINDING ({f['status']}): {f['statement']}" + (f" SO WHAT: {so_what}" if so_what else ""))
    for k, f in inp.doc_facts.items():
        lines.append(f"[{k}] CLIENT DOCUMENT p{f.get('page')}: {f['label']} = {f['value']} {f.get('unit', '')}")
    return "\n".join(lines[:limit] if limit else lines)


#: A field kind's rank when two parts of the intake disagree: research, then document, then prompt.
_KIND_RANK = {"research": 0, "document": 1, "prompt": 2, "proposal": 3}


def _join_value(a, b):
    """Merge two values of one brief field read from different parts: strings are joined, lists
    concatenated without repeats, dicts filled where a key is empty; anything else keeps the first."""
    if isinstance(a, str) and isinstance(b, str):
        return a if b in a else f"{a} {b}"
    if isinstance(a, list) and isinstance(b, list):
        return a + [x for x in b if x not in a]
    if isinstance(a, dict) and isinstance(b, dict):
        return {**{k: v for k, v in b.items() if v}, **{k: v for k, v in a.items() if v}}
    return a


def merge_a0(parts: list, supplied: set, kind: str = "agency", inp=None) -> dict:
    """Merge the model's reads (one per document chunk, plus one of the prompt and research) into one
    a0_intake dict, in code. A field the brief supplies is dropped; a field read twice keeps the
    higher-ranked kind (research, document, prompt, proposal), same-kind reads are joined, and a
    prompt read a document disagrees with is noted in ``conflict``. ``abstained`` is every field to
    fill that no part wrote; ``gaps`` is computed by intake.gap_report, not by the model; questions
    are deduplicated and capped at intake.MAX_QUESTIONS."""
    from . import intake
    fields, conflicts, questions, seen = {}, [], [], set()
    for part in parts:
        for fid, f in (part.get("fields") or {}).items():
            if fid not in BRIEF_FIELDS or fid in supplied or not isinstance(f, dict) or intake._empty(f.get("value")):
                continue
            f = {"value": f["value"], "kind": f.get("kind") if f.get("kind") in intake.A0_KINDS else "proposal",
                 "refs": [r for r in f.get("refs") or [] if isinstance(r, str)], **({"conflict": f["conflict"]} if f.get("conflict") else {})}
            cur = fields.get(fid)
            if not cur:
                fields[fid] = f
                continue
            hi, lo = (cur, f) if _KIND_RANK[cur["kind"]] <= _KIND_RANK[f["kind"]] else (f, cur)
            if hi["kind"] == lo["kind"]:
                hi = {**hi, "value": _join_value(hi["value"], lo["value"])}
            elif hi["value"] != lo["value"] and lo["kind"] == "prompt":
                hi = {**hi, "conflict": hi.get("conflict") or f"the prompt said: {json.dumps(lo['value'], ensure_ascii=False)[:300]}"}
            fields[fid] = {**hi, "refs": list(dict.fromkeys(hi["refs"] + lo["refs"]))}
        conflicts += [c for c in part.get("conflicts") or [] if isinstance(c, dict) and c.get("field") in BRIEF_FIELDS]
        for q in part.get("questions") or []:
            qid = str(q.get("id") or "")
            if q.get("text") and q["text"] not in seen and str(q.get("address") or "").startswith("brief."):
                seen.add(q["text"])
                qid = qid if qid.startswith("q_") else f"q_{qid}" if qid else "q_"
                used = {x["id"] for x in questions}
                if qid in used or qid == "q_":   # parts are separate model calls and may reuse an id: keep ids unique
                    n = len(questions) + 1
                    while f"q_{n}" in used:
                        n += 1
                    qid = f"q_{n}"
                questions.append({"id": qid, "text": q["text"],
                                  "options": [o for o in q.get("options") or [] if isinstance(o, dict) and o.get("id") and o.get("label")][:4],
                                  "allow_text": bool(q.get("allow_text", True)), "address": q["address"]})
    # G1 UAT (2026-12-11): each part is read alone, so the prompt's read asks for the objective a document states. A question about a
    # field the brief supplies, or one another part filled from what the person gave (not a proposal), is not asked.
    told = set(supplied) | {fid for fid, f in fields.items() if f["kind"] != "proposal"}
    questions = [q for q in questions if q["address"].split(".", 1)[1].split(".")[0] not in told]
    out = {"stage": "a0_intake", "fields": fields,
           "abstained": [f for f in BRIEF_FIELDS if f not in supplied and f not in fields],
           "gaps": {}, "questions": questions[:intake.MAX_QUESTIONS]}
    if conflicts:
        out["conflicts"] = conflicts
    if spec.BRIEF_GAPS and inp is not None and not inp.brief_issues:   # brief gaps: the brief tool's detection, on what the person gave
        raw = [i for part in parts for i in (part.get("brief_issues") or []) if isinstance(i, dict)]
        issues = brief_issues_of(inp, raw)
        if issues:
            out["brief_issues"] = issues
    if inp is not None:
        out["gaps"] = intake.gap_report(inp, out, kind)
    return out


def cover_names(parts: list, text: str) -> dict:
    """``{client, project}`` from the a0 reads' ``names``: the first of each that the given text states word for word (case aside). A name the
    inputs do not hold is never kept: the cover prints only what the person gave."""
    out, low = {}, str(text or "").lower()
    for part in parts:
        for k in ("client", "project"):
            v = " ".join(str(((part or {}).get("names") or {}).get(k) or "").split()) if isinstance((part or {}).get("names"), dict) else ""
            if v and k not in out and len(v) <= 80 and v.lower() in low:
                out[k] = v
    return out


def _docs_block(inp) -> str:
    """The attached documents as the prompt carries them, each at most inputs.DOC_TEXT_MAX characters and all of them at most
    inputs.DOCS_TEXT_MAX (inputs.load cuts them first and tells the person; this is the prompt's own guard for any other way in)."""
    from .inputs import DOC_TEXT_MAX, DOCS_TEXT_MAX   # noqa: PLC0415
    out, left = [], DOCS_TEXT_MAX
    for k, d in (inp.docs or {}).items():
        if left <= 0:
            break
        text = str(d.get("text") or "")[: min(DOC_TEXT_MAX, left)]
        left -= len(text)
        out.append(f"<document key=\"{k}\" name=\"{d['name']}\">\n{text}\n</document>")
    return "\n".join(out)


def given_text(inp) -> str:
    """What the person gave as the brief when no brief tool ran: the prompt and every attached document's text."""
    return "\n\n".join([inp.prompt_text or ""] + [d.get("text") or "" for d in (inp.docs or {}).values()]).strip()


def brief_issues_of(inp, raw=None) -> list:
    """brief gaps: the issues of a run with no brief_object list (the intake's model list ``raw``, verified, plus the rule checks) on the
    prompt and documents; the brief's own list when it has one."""
    import brief_issues
    if inp.brief_issues:
        return list(inp.brief_issues)
    if inp.has_brief():   # a brief tool ran: its list (or none, an older brief object) is the answer; an attached research
        return []         # document is never read as the brief
    text = given_text(inp)
    return brief_issues.detect(text, raw) if text else []


def intake(inp, kind: str = "agency", profile: dict | None = None) -> tuple[dict, dict]:
    """Stage a0: read the prompt, the research and EVERY document chunk (60k characters each, none
    clipped), fill only the brief fields the brief does not supply, write at most 5 skippable
    questions. One call for the prompt and research, one per document chunk; the reads are merged
    in code (merge_a0) and the gap report is computed in code. Paid when run live; the person
    answers the questions in the app and a skipped question never blocks the build."""
    from . import intake as _intake
    sysmsg = _sysmsg("a0_intake.md", "a0", profile)
    if spec.BRIEF_GAPS and not inp.brief_issues and not inp.has_brief() and given_text(inp):   # brief gaps: the brief tool's detection, here
        import brief_issues
        sysmsg = sysmsg.rstrip("\n") + "\n" + brief_issues.PROMPT + \
            '\nHere the brief is the prompt and the documents. Always return "brief_issues" as one more key of the same JSON object ' \
            '(an empty list only when the brief truly has none of these problems).\n'
    supplied = {fid for fid, f in inp.brief.items() if f.get("value") and not f.get("from_intake")}
    todo = [fid for fid in BRIEF_FIELDS if fid not in supplied]
    head = (f"<fields_to_fill>{json.dumps(todo)}</fields_to_fill>\n"
            f"<supplied_by_brief>\n{json.dumps({f: inp.brief[f]['value'] for f in sorted(supplied)}, ensure_ascii=False)}\n</supplied_by_brief>")
    parts, usage = [], []
    material = _prompt_block(inp) + (f"\n<research>\n{_facts_block(inp)}\n</research>" if inp.has_research() else "")
    if material.strip():
        obj, u = _call("a0", head + material, sysmsg)
        parts.append(obj); usage.append(u)
    for key, d in inp.docs.items():
        text = d["text"]
        for i in range(0, len(text), CHUNK_CHARS):
            part = text[i:i + CHUNK_CHARS]
            obj, u = _call("a0", head + f"\n<document key=\"{key}\" name=\"{d['name']}\" chars=\"{i}-{i + len(part)}\">\n{part}\n</document>", sysmsg)
            parts.append(obj); usage.append(u)
    out = merge_a0(parts, supplied, kind, inp)
    out["produced_by"] = f"live {MODELS['a0']}"
    names = cover_names(parts, given_text(inp))
    if names:   # pitch-ready: the client and project as the inputs state them, for the cover (pitch_ready.cover)
        out["names"] = names
    _intake.add_type_question(out, _intake.type_card_for(inp), profile)   # the deck type comes first, computed in code
    errs = _intake.validate_a0(out)
    if errs:
        raise ValueError("a0 intake output is not valid: " + "; ".join(errs[:5]))
    return out, _sum(usage)


def requirements(inp, profile: dict | None = None) -> tuple[dict, dict]:
    """Stage a: every ask, score, page limit and mandatory, read chunk by chunk, merged by id."""
    sysmsg = _sysmsg("a_requirements.md", "a", profile)
    reqs, scoring, rules, usage = [], [], [], []
    for key, d in inp.docs.items():
        text = d["text"]
        for i in range(0, len(text), CHUNK_CHARS):
            part = text[i:i + CHUNK_CHARS]
            obj, u = _call("a", f"<document key=\"{key}\" name=\"{d['name']}\" chars=\"{i}-{i + len(part)}\">\n{part}\n</document>", sysmsg)
            reqs += obj.get("requirements", []); scoring += obj.get("scoring", []); rules += obj.get("rules", [])
            usage.append(u)
    if not inp.docs:  # brief-only: the brief's own mandatories and objectives are the requirements
        brief = json.dumps({k: v["value"] for k, v in inp.brief.items() if v.get("value") not in (None, "", [], {})}, ensure_ascii=False)   # an empty field is not sent: the model once wrote '(field is null)' as a requirement
        obj, u = _call("a", f"<brief>\n{brief}\n</brief>{_prompt_block(inp)}", sysmsg)
        reqs, scoring, rules = obj.get("requirements", []), obj.get("scoring", []), obj.get("rules", [])
        usage.append(u)
    seen, merged = set(), []
    for r in reqs:
        if r.get("text") and not spec.internal_wording(r["text"]) and r["text"].lower() not in seen:
            seen.add(r["text"].lower()); merged.append(r)
    for i, r in enumerate(merged, 1):
        r.setdefault("id", f"r_{i:02d}")
    return ({"stage": "a_requirements", "produced_by": f"live {MODELS['a']}", "requirements": merged,
             "scoring": scoring, "rules": rules}, _sum(usage))


def storyline(inp, st, profile: dict | None = None, retry_reasons: list | None = None) -> tuple[dict, dict]:
    """Stage b: reframe, evidence per slide, audience, three insight candidates and the chosen insight, proposition (Gate 1
    follows). ``retry_reasons``: on the one bounded retry after every candidate failed the insight judge, the judge's reasons,
    sent in an <insight_judge_reasons> block so the writer can fix what failed."""
    brief = {k: {"value": v["value"], "provenance": v["mark"]} for k, v in inp.brief.items()}
    user = (f"<brief>\n{json.dumps(brief, ensure_ascii=False)}\n</brief>\n<how_to_win>\n{json.dumps(inp.how_to_win, ensure_ascii=False)}\n</how_to_win>\n"
            f"<requirements>\n{json.dumps((st.get('a') or {}).get('requirements', []), ensure_ascii=False)}\n</requirements>\n"
            f"<evidence>\n{_facts_block(inp)}\n</evidence>{_prompt_block(inp)}{ideation_block(inp)}")
    if retry_reasons:
        user += "\n<insight_judge_reasons>\nEvery insight candidate you wrote failed the judge. Write three new ones that fix this:\n" + "\n".join(f"- {r}" for r in retry_reasons) + "\n</insight_judge_reasons>"
    obj, u = _call("b", user, _sysmsg("b_storyline.md", "b", profile))
    obj.update(stage="b_storyline", produced_by=f"live {MODELS['b']}")
    return obj, u


def ideation_block(inp) -> str:
    """deck-carry G2: the Ideation insights and checked quotes behind the routes the person sent (inputs.ideation_material), as candidate
    material for the insight. An insight's refs are evidence ids the deck holds; a quote is context only and is never cited. Empty with none."""
    m = getattr(inp, "ideation", None)
    if not m:
        return ""
    return ("\n<ideation>\nWhat the Ideation board found behind the routes the person sent (" + ", ".join(m.get("routes") or []) + "). Its insights are "
            "candidate material: an insight candidate may grow from one, citing only the ids in its refs (an insight with no refs gives no ref). "
            "The quotes were checked against their pages but are not research pins: use them for understanding only, never as a ref or a figure.\n"
            + json.dumps({k: m[k] for k in ("insights", "quotes") if m.get(k)}, ensure_ascii=False) + "\n</ideation>")


def voice_block(inp) -> str:
    """deck-carry G4 (owner, 2026-12-10): the worn Brand Clan's voice for the executions' copy lines only (inputs.brand_voice). A style guide:
    never evidence, never a ref, never a fact, figure, claim or name. Empty with none."""
    v = getattr(inp, "brand_voice", None)
    if not v:
        return ""
    return ("\n<brand_voice>How the client's brand speaks: write the copy lines (copy[]) of these executions in this voice. It is a style guide "
            "only, for copy lines only: never evidence, never cite it, take no fact, figure, claim or name from it, and let it change no other field. "
            "Its do and don't rules bind every copy line: a line that breaks one is taken off the work. Where a figure the sources state would break a "
            "rule (a percentage where the voice asks for litres), leave that figure off the copy line; never turn it into a figure the sources do not state.\n"
            + json.dumps(v, ensure_ascii=False) + "\n</brand_voice>")


EVIDENCE_CHARS = 700   # per ref: enough for a whole finding, brief field or requirement; the notes' 140 cut left the judge answering 'no text'


def _candidate_evidence(inp, cands: list, requirements: list | None = None) -> str:
    """The text behind every ref the candidates cite (refs and from_refs), one line each through refs.Resolver.describe,
    so the judge can test 'follows'. The text is cut at EVIDENCE_CHARS, not the notes' 140, and ``requirements`` (stage a's list) lets
    a ``req:`` ref resolve to its text. A ref that resolves to nothing is listed as unresolved. Empty when there is no ``inp``."""
    if inp is None:
        return ""
    from .refs import Resolver
    R = Resolver(inp, requirements)
    ids = list(dict.fromkeys(r for c in cands for k in ("refs", "from_refs") for r in c.get(k) or [] if isinstance(r, str)))
    lines = []
    for r in ids:
        r = r.split(":", 1)[1] if r.startswith("finding:") else r   # a candidate may write 'finding:f3' for the id f3
        lines.append(R.describe(r, EVIDENCE_CHARS, texts=True) if R.kind(r) != "unknown" else f"[{r}] unresolved: no text for this ref")
    return "\n".join(lines)


def insight_judge(st, profile: dict | None = None, inp=None) -> tuple[dict, dict]:
    """The insight judge: one Sonnet call, never the writer's model. It reads the diagnosis (reframe, barrier, audience,
    from/to) and stage b's candidates BLIND (ids renamed j1.., no choice, no confidence, no swap-test text) and returns per
    candidate the four yes/no tests with a quoted reason (spec.INSIGHT_TESTS), a one-sentence paraphrase and an order. The
    pass or fail is computed in code from those answers (assemble.judge_verdicts), never taken from the model. Ids in the
    returned object are the writer's own. With ``inp`` the text behind each cited ref goes in an <evidence> block, so the
    'follows' test can be answered; without it the block says no evidence is given and the prompt makes 'follows' a no."""
    b = st.get("b") or {}
    from .assemble import name_from_refs   # noqa: PLC0415  (a retried stage b is judged with the ids its from lines name, too)
    name_from_refs(b)
    cands = _valid(b)
    blind = {f"j{i}": c for i, c in enumerate(cands, 1)}
    shown = [{"id": j, **{k: c[k] for k in ("observation", "tension", "implication", "from", "refs") if c.get(k)},
              **({"refs": list(dict.fromkeys(list(c.get("refs") or []) + list(c.get("from_refs") or [])))} if c.get("from_refs") else {})}
             for j, c in blind.items()]
    diag = {k: b.get(k) for k in ("reframe", "barrier", "audience", "from_to") if b.get(k)}
    ev = _candidate_evidence(inp, cands, (st.get("a") or {}).get("requirements")) or "(no evidence text is given)"
    user = (f"<diagnosis>\n{json.dumps(diag, ensure_ascii=False)}\n</diagnosis>\n<candidates>\n{json.dumps(shown, ensure_ascii=False)}\n</candidates>\n"
            f"<evidence>\n{ev}\n</evidence>")
    obj, u = _call("insight_judge", user, _sysmsg("insight_judge.md", "insight_judge", profile))
    back = {j: str(c["id"]) for j, c in blind.items()}
    obj["verdicts"] = [{**v, "id": back.get(str(v.get("id")), str(v.get("id")))} for v in obj.get("verdicts") or [] if isinstance(v, dict)]
    obj["order"] = [back.get(str(i), str(i)) for i in obj.get("order") or []]
    obj.update(stage="insight_judge", produced_by=f"live {MODELS['insight_judge']}")
    return obj, u


def _valid(b: dict) -> list:
    """Stage b's usable insight candidates (assemble.valid_candidates, imported late: assemble imports this package)."""
    from .assemble import valid_candidates
    return valid_candidates(b)


def territories(inp, st, profile: dict | None = None) -> tuple[dict, dict]:
    """Stage c: three distinct territories, then a blind ranking on a different model."""
    user = f"<storyline>\n{json.dumps(st.get('b'), ensure_ascii=False)}\n</storyline>"
    obj, u1 = _call("c", user, _sysmsg("c_territories.md", "c", profile))
    blind = [{"id": t["id"], "thought": t["thought"], "why": t["why"], "risks": t["risks"]} for t in obj.get("territories", [])]
    rank, u2 = _call("c_judge", f"<insight>{json.dumps((st.get('b') or {}).get('insight'), ensure_ascii=False)}</insight>\n<territories>{json.dumps(blind, ensure_ascii=False)}</territories>",
                     _sysmsg("c_judge.md", "c_judge", profile))
    obj.update(stage="c_tissue_session", produced_by=f"live {MODELS['c']}", ranking={**rank, "by": MODELS["c_judge"]},
               chosen=(rank.get("order") or [None])[0], chosen_by="default: the judge's first choice, flagged for Gate 2")
    return obj, _sum([u1, u2])


def _visuals_block(inp) -> str:
    """A deck made from a Production project shows its finished pictures and no film: what the finals are, and the rule, for stage d."""
    v = getattr(inp, "production_visuals", None)
    if not v:
        return ""
    have = []
    if v.get("key_visuals"):
        have.append("a key visual")
    if v.get("ooh_formats"):
        have.append("out-of-home sizes (" + ", ".join(str(f).replace("-", " ") for f in v["ooh_formats"]) + ")")
    if v.get("packshots"):
        have.append("a packshot")
    if v.get("storyboard_frames"):
        have.append(f"{v['storyboard_frames']} storyboard frames (stills)")
    if v.get("crops"):
        have.append("size crops")
    return ("\n<production_finals>\nThis deck is made from finished pictures Production holds: " + (", ".join(have) or "none yet") + ". "
            "Show visuals only. Write NO film, TV, video, cinema or social-film execution, and no film in a channel role, the timeline, the process or any budget or plan copy "
            "(the brief's channels may be named in strategy text, but no film is proposed or costed). Name each execution after a picture Production holds, using these words "
            "in the channel field: 'Key visual', 'Out of home', 'Packshot', 'Storyboard frames' (only those listed above). Say what the picture does, never invent one it does not have.\n</production_finals>")


def idea(inp, st, profile: dict | None = None) -> tuple[dict, dict]:
    """Stage d: the line, the idea and 3-6 executions in the channels the brief names (after Gate 2). Written in parts (idea_in_parts):
    the idea and an execution plan, the executions in batches, the plan and the case, then one targeted re-ask for any message line no work
    carries. Every part is on stage d's own model, effort and token cap; the result has the one-reply shape assemble and validate read."""
    user, reqs, fixed, chosen = idea_input(inp, st, with_brief=True)
    from . import profiles   # noqa: PLC0415
    obj, u = idea_in_parts(user, _sysmsg("d_idea.md", "d", profile), reqs, fixed, wanted=profiles.wanted_types(profile), voice=voice_block(inp))
    obj.update(stage="d_idea_and_executions", produced_by=f"live {MODELS['d']}")
    if fixed:
        obj.update(fixed)   # a route's idea is the route's: the model's framing never replaces it
        ch = obj.get("chain")
        if isinstance(ch, dict) and str(ch.get("idea_phrase") or "") not in fixed["idea"]:
            ch["idea_phrase"] = " ".join(fixed["idea"].split()[:8])   # the chain quotes the idea as it now reads
        obj["idea_from"] = {"territory": chosen["id"], "name": chosen.get("name")}
    return obj, u


def brief_block(inp) -> str:
    """The brief's filled fields as stage d reads them (``brief:<field>`` citable), its how-to-win points beside them; empty when the brief
    is. deck-carry: stage d's prompt names the brief as an input and its refs, but the brief never reached it, so the channel roles,
    measurement, budget and mandatories a carried brief states were written without it."""
    brief = {k: v["value"] for k, v in inp.brief.items() if v.get("value") not in (None, "", [], {})}
    if not brief:
        return ""
    out = f"\n<brief>{json.dumps(brief, ensure_ascii=False)}</brief>"
    if inp.how_to_win:
        out += f"\n<how_to_win>{json.dumps(inp.how_to_win, ensure_ascii=False)}</how_to_win>"
    return out


def idea_input(inp, st, keep_route: bool = True, evidence: str | None = None, with_brief: bool = False) -> tuple:
    """Stage d's one input and what it rests on: ``(user, requirements, fixed idea or None, chosen territory)``. ``keep_route`` False
    (deck-simple-plan: the person asked for the idea written fresh) leaves out the carried route's fixed line and idea. ``evidence``
    replaces the whole research (deck-simple-plan: a part written fresh reads the findings and the pins they cite, not every pin).
    ``with_brief`` adds the brief (brief_block): stage d's own call reads it; a sourced part written fresh reads its map as before."""
    chosen = next((t for t in (st.get("c") or {}).get("territories", []) if t["id"] == (st.get("c") or {}).get("chosen")), None)
    reqs = (st.get("a") or {}).get("requirements", [])
    user = (f"<storyline>{json.dumps(st.get('b'), ensure_ascii=False)}</storyline>\n<territory>{json.dumps(chosen, ensure_ascii=False)}</territory>\n"
            f"<requirements>{json.dumps(reqs, ensure_ascii=False)}</requirements>\n<evidence>\n{_facts_block(inp) if evidence is None else evidence}\n</evidence>"
            f"{brief_block(inp) if with_brief else ''}{_prompt_block(inp)}{_visuals_block(inp)}")
    fixed = carried_idea(chosen) if keep_route else None
    if fixed:
        user += (f"\n<fixed_idea>The idea belongs to the Territories route the person sent, and it is not rewritten. campaign_line is exactly "
                 f"{json.dumps(fixed['campaign_line'], ensure_ascii=False)}; idea is exactly {json.dumps(fixed['idea'], ensure_ascii=False)}. Write how_it_answers, the executions "
                 f"and the rest around it, using the route's own words in territory.their_words for headlines and copy before any new line.</fixed_idea>")
    return user, reqs, fixed, chosen


def carried_idea(chosen) -> dict | None:
    """``{campaign_line, idea}`` of a route carried from Territories (its lead line or first headline, and its one-thought proposition), else None.
    The deck makes no idea of its own for such a route (territories-spinoff-out-deck)."""
    if not (isinstance(chosen, dict) and chosen.get("from_territories")):
        return None
    words = chosen.get("their_words") or []
    line, thought = (words[0] if words else chosen.get("name")), chosen.get("thought")
    return {"campaign_line": line, "idea": thought} if line and thought else None


# ---- stage d in parts (deck overhaul package 19). Stage d was one Opus reply of about 20 KB, near its 16k-token cap (two calls on each of
# three live decks, Dec 2026). Owner (2026-12-05): stage d never falls back to another model; retry first, then split the work. So it is
# written in smaller calls, every one on stage d's own model, effort and token cap (_call("d", ...)): the idea with a plan of executions;
# the executions, EXEC_BATCH at a time, each batch told which message requirements its executions carry; the plan; the case. Each part has
# its own required-field check and one re-ask (package 12, missing_fields) and package 03's transport retries. A part that worked is kept
# as a file in the stages folder (part_files) until the whole stage is written, so a failure in batch 3 does not make batch 1 again.
# Then the message-carry pass: a message requirement whose line no work carries goes back in ONE re-ask naming just those requirements;
# one still not carried is kept in ``message_carry.unplaced`` and run_deck puts it on the needs-a-person list (never a silent drop).

EXEC_BATCH = 2
MAX_EXECUTIONS = 6
#: A kept part's file name in the stages folder: d_part_idea.json, d_part_exec_1.json, ... (removed once d_idea.json is written).
PART_PREFIX = "d_part_"
#: The keys the plan and the case parts write (their own ``<key>_refs`` / ``<key>_title`` companions too); the idea part writes the rest.
PLAN_FIELDS = ("channel_roles", "measurement_title", "measurement", "measurement_plan_title", "measurement_plan", "timeline", "process")
CASE_FIELDS = ("innovation", "chain", "risks", "competition", "concept")
#: type-flows: the slide type each plan and case field is written for. A deck type with a line-up (profiles.wanted_types) has only the fields
#: its line-up, alternatives and core slides use written; the chain (validate.chain_links) rides with any case part that is written.
FIELD_TYPE = {"channel_roles": "channel_roles", "measurement_title": "measurement", "measurement": "measurement",
              "measurement_plan_title": "measurement_plan", "measurement_plan": "measurement_plan", "timeline": "timeline", "process": "process",
              "innovation": "innovation", "risks": "risks", "competition": "competition", "concept": "concept"}


def part_fields(fields: tuple, wanted: set | None) -> list:
    """The fields of a plan or case part this deck type writes: all of them without a line-up; else those whose slide type it uses (the chain
    with any of the case's)."""
    if wanted is None:
        return list(fields)
    own = [f for f in fields if FIELD_TYPE.get(f) in wanted]
    return own + (["chain"] if "chain" in fields and own else [])
#: deck-lineup-ui (Add a slide): the slide types stage d can write one at a time, on a person's ask, after the deck is built.
REQUEST_TYPES = tuple(dict.fromkeys(FIELD_TYPE.values()))


def request_fields(slide_type: str) -> tuple:
    """``(part, check, fields)``: the stage d part that writes a slide type asked for on its own (Add a slide) and that type's fields."""
    for part, check, fields in (("plan", "d_plan", PLAN_FIELDS), ("case", "d_case", CASE_FIELDS)):
        own = [f for f in fields if FIELD_TYPE.get(f) == slide_type]
        if own:
            return part, check, own
    raise ValueError(f"{slide_type!r} is not a slide stage d writes on its own")


def write_slide(inp, st: dict, profile: dict | None, slide_type: str) -> tuple[dict, dict]:
    """Add a slide (deck-lineup-ui): ONE call on stage d's model, prompt and rules for one slide type's fields only, as idea_in_parts writes
    its plan and case parts (plan_part / case_part naming just those fields, the idea and executions already written as context, the
    part's own field check and re-ask). Returns ``(fields, usage)``: only the keys that part writes for that type (and their companions)."""
    part, check, fields = request_fields(slide_type)
    d = st.get("d") or {}
    user = idea_input(inp, st)[0]
    core = {k: d[k] for k in ("campaign_line", "idea", "how_it_answers") if d.get(k)}
    work = [{k: x.get(k) for k in ("id", "channel", "role", "copy", "answer")} for x in d.get("executions") or [] if isinstance(x, dict)]
    ctx = f"\n<idea>{json.dumps(core, ensure_ascii=False)}</idea>\n<executions>{json.dumps(work, ensure_ascii=False)}</executions>"
    if part == "case":
        meas = d.get("measurement") if isinstance(d.get("measurement"), list) else []
        ctx += f"\n<measurement>{json.dumps(meas, ensure_ascii=False)}</measurement>"
    usages: list = []
    obj = _part(f"{part}_{slide_type}", check, user + ctx + (plan_part(fields) if part == "plan" else case_part(fields)),
                _sysmsg("d_idea.md", "d", profile), usages, expect={"fields": fields})
    usage = _sum(usages)
    usage.update(calls=sum(int(u.get("calls", 1) or 0) for u in usages))
    return _owned(obj if isinstance(obj, dict) else {}, tuple(fields)), usage


#: Per thread (documents build side by side): the folder parts are kept in, and the check the next _call is held to.
_PART = threading.local()


@contextlib.contextmanager
def part_files(folder):
    """While a stage runs on this thread (run_deck's stage loop), keep stage d's parts in ``folder``; None keeps none."""
    prev = getattr(_PART, "dir", None)
    _PART.dir = Path(folder) if folder else None
    try:
        yield
    finally:
        _PART.dir = prev


@contextlib.contextmanager
def _checked_as(check: str, expect: dict | None = None):
    """The next _call on this thread is held to ``check`` (missing_fields) instead of its stage's own check; the model stays the stage's."""
    prev = (getattr(_PART, "check", None), getattr(_PART, "expect", None))
    _PART.check, _PART.expect = check, expect
    try:
        yield
    finally:
        _PART.check, _PART.expect = prev


def _part(name: str, check: str, text: str, system: str, usages: list, expect: dict | None = None) -> dict:
    """One part of stage d: its kept file when that was made from the same prompt and still passes ``check``, else one call on stage d's
    model (held to ``check``), kept as a file when part_files names a folder. Its usage goes on ``usages``."""
    folder = getattr(_PART, "dir", None)
    key = hashlib.sha256((system + "\0" + text).encode()).hexdigest()[:16]
    path = folder / f"{PART_PREFIX}{name}.json" if folder else None
    if path and path.exists():
        try:
            rec = json.loads(path.read_text())
        except ValueError:
            rec = None
        if isinstance(rec, dict) and rec.get("key") == key and isinstance(rec.get("out"), dict) and not missing_fields(check, rec["out"], expect=expect):
            usages.append({**(rec.get("usage") or {}), "part": name, "kept": True})
            return rec["out"]
    with _checked_as(check, expect):
        obj, u = _call("d", text, system)
    usages.append({**u, "part": name})
    if path:   # its top-level usage counts in the run's spend while it is kept (run_state.spent)
        path.write_text(json.dumps({"stage": "d_part", "part": name, "key": key, "out": obj, "usage": u}, indent=1, ensure_ascii=False))
    return obj


def message_requirements(reqs) -> list:
    """``[{id, text}]``: the requirements of kind message, the ones the validator holds a line of the work to (message_carried)."""
    return [{"id": str(r["id"]), "text": str(r.get("text") or "")} for r in reqs or [] if isinstance(r, dict) and r.get("kind") == "message" and r.get("id")]


def _work_text(d: dict) -> str:
    """Every line of stage d that a slide shows as the work (norm_text form): the campaign line and the idea, each execution's role and copy,
    each channel's role and each innovation point. A line found only in an answer, the concept pack or ``messages`` itself is on no slide."""
    bits = [d.get("campaign_line"), d.get("idea")]
    for x in d.get("executions") or []:
        if isinstance(x, dict):
            bits += [x.get("role")] + (list(x["copy"]) if isinstance(x.get("copy"), list) else [])
    bits += [r.get("role") for r in d.get("channel_roles") or [] if isinstance(r, dict)]
    inn = d.get("innovation")
    bits += [p.get("text") for p in (inn.get("points") or [] if isinstance(inn, dict) else []) if isinstance(p, dict)]
    return spec.norm_text(" ".join(str(b) for b in bits if b))


def unplaced_messages(d: dict | None, reqs) -> list:
    """``[{req, text, line}]``: each message requirement (stage a's list) whose line in ``d['messages']`` no work in ``d`` carries (spec.message_parts,
    as the validator matches), or that has no line at all. Empty when every one is carried, or when there is no stage d."""
    if not isinstance(d, dict) or not d:
        return []
    have = _work_text(d)
    lines = {str(m.get("req")): str(m.get("line") or "").strip() for m in d.get("messages") or [] if isinstance(m, dict)}
    out = []
    for m in message_requirements(reqs):
        ln = lines.get(m["id"], "")
        if not (ln and any(p and p in have for p in spec.message_parts(ln))):
            out.append({"req": m["id"], "text": m["text"], "line": ln})
    return out


def _exec_plan(raw, msgs: list) -> list:
    """The idea part's plan of executions, cleaned: ``[{id, channel, carries}]``, at most MAX_EXECUTIONS, unique ids (e1.. when one is missing),
    and every message requirement carried by one execution (one the plan left out goes to the execution carrying fewest)."""
    plan, seen, known, taken = [], set(), {m["id"] for m in msgs}, set()
    for x in raw if isinstance(raw, list) else []:
        if not (isinstance(x, dict) and _text(x.get("channel"))) or len(plan) == MAX_EXECUTIONS:
            continue
        i = str(x.get("id") or "").strip()
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,16}", i) or i in seen:
            i = next(f"e{n}" for n in range(1, 99) if f"e{n}" not in seen)
        seen.add(i)
        carries = [str(r) for r in (x.get("carries") or []) if str(r) in known and str(r) not in taken] if isinstance(x.get("carries"), list) else []
        taken |= set(carries)
        plan.append({"id": i, "channel": x["channel"].strip(), "carries": carries})
    for m in msgs:
        if m["id"] not in taken and plan:
            min(plan, key=lambda p: len(p["carries"]))["carries"].append(m["id"])
    return plan


def _match(got, batch: list, plan: list) -> dict:
    """``{id: execution}`` for the planned executions of ``batch`` in a part's reply: by id; a reply that names no id is read by place (the
    batch's places, or the whole plan's when it holds every execution)."""
    xs = [x for x in got or [] if isinstance(x, dict)] if isinstance(got, list) else []
    by = {str(x.get("id")): x for x in xs if x.get("id") not in (None, "")}
    if not by:
        if len(xs) == len(batch):
            by = {p["id"]: x for p, x in zip(batch, xs)}
        elif len(xs) == len(plan):
            by = {p["id"]: x for p, x in zip(plan, xs)}
    return {p["id"]: by[p["id"]] for p in batch if p["id"] in by}


def _exec_gone(x) -> list:
    """What an execution lacks of channel, role, copy and answer (or their types), [] when it is whole."""
    gone = [f for f in ("channel", "role", "copy", "answer") if not isinstance(x, dict) or x.get(f) is None]
    if not gone and not (isinstance(x["channel"], str) and isinstance(x["role"], str) and isinstance(x["copy"], list)):
        gone = ["channel and role as text and copy as a list of lines"]
    return gone


def _owned(obj: dict, fields: tuple) -> dict:
    """The keys of a part's reply that part writes: its fields and their ``<field>_refs`` / ``<field>_title`` companions."""
    return {k: v for k, v in obj.items() if k in fields or any(k.startswith(f + "_") for f in fields)}


def _idea_part_text(msgs: list) -> str:
    return ("\n<part name=\"idea\">Stage d is written in several smaller replies; this is the first. Follow every rule above, but write ONLY these "
            "keys as one JSON object: campaign_line, idea, how_it_answers (with campaign_line_refs and how_it_answers_refs when they cite anything), and executions as a "
            "plan only: 3-6 entries, each {id, channel, carries}, where id is e1, e2 and so on, channel is a channel the requirements name, and "
            "carries lists the ids of the message requirements below that this execution's copy will carry. Give every message requirement to one "
            "execution. Write no role, copy, answer or visual yet: the next replies write each execution in full, then the rest of the plan.\n"
            f"<message_requirements>{json.dumps(msgs, ensure_ascii=False)}</message_requirements>\n</part>")


def _exec_part_text(batch: list, texts: dict) -> str:
    carry = {p["id"]: [{"req": r, "text": texts.get(r, "")} for r in p["carries"]] for p in batch}
    return ("\n<part name=\"executions\">Stage d is written in several smaller replies; this one writes ONLY executions "
            f"{', '.join(p['id'] for p in batch)} of the execution plan, in full. Follow every rule above. Each execution: id and channel as the plan "
            "gives them, role, copy[lines], answer, visual{kind:image_prompt|layout_hint, prompt|hint, status:\"illustrative, not final\"}. An execution "
            "that carries message requirements (below) has one copy line that carries each, in the work's own voice, and messages[{req,line}] gives "
            "each of those lines exactly as it is written in the copy (three words or more). Return one JSON object: {\"executions\": [...], "
            f"\"messages\": [...]}}.\n<carries>{json.dumps(carry, ensure_ascii=False)}</carries>\n</part>")


def plan_part(fields=PLAN_FIELDS) -> str:
    return ("\n<part name=\"plan\">Stage d is written in several smaller replies; the idea and the executions above are written. Follow every rule "
            "above, but write ONLY these keys as one JSON object: " + ", ".join(fields) + ".\n</part>")


def case_part(fields=CASE_FIELDS) -> str:
    return ("\n<part name=\"case\">Stage d is written in several smaller replies; the idea, the executions and the measures above are written. "
            "Follow every rule above, but write ONLY these keys as one JSON object: " + ", ".join(fields) + "."
            + (" chain.proof_phrase is a phrase an execution answer or a measurement how above repeats." if "chain" in fields else "") + "\n</part>")


PLAN_PART = plan_part()
CASE_PART = case_part()


def _carry_part_text(gone: list) -> str:
    lines = "\n".join(f"- {g['req']}: {g['text']}" + (f" (the line written for it, which no work carries: {json.dumps(g['line'], ensure_ascii=False)})"
                                                     if g["line"] else "") for g in gone)
    return ("\n<part name=\"messages\">These message requirements are carried by no line of the work above:\n" + lines + "\nFor each one, change ONE "
            "execution above so that one of its copy lines carries it, in the work's own voice, keeping its id, its channel and every line that "
            "already works. Return one JSON object: {\"executions\": [only the executions you changed, each whole], \"messages\": [{req, line}, one "
            "for each requirement named here, the line exactly as it is written in that execution's copy, three words or more]}.\n</part>")


def idea_in_parts(user: str, system: str, reqs, fixed: dict | None = None, wanted: set | None = None, voice: str = "") -> tuple[dict, dict]:
    """Stage d's whole reply, written in parts (see above), and its usage. ``user`` is the stage's one input (each part adds its own block),
    ``reqs`` stage a's requirements, ``fixed`` a carried route's idea (it stands over the idea part's own). ``wanted`` (type-flows,
    profiles.wanted_types): the slide types the deck type writes; the plan and case parts write only their fields, and a part with none is
    not written at all. ``voice`` (voice_block) goes to the executions' parts only, the parts that write ad copy."""
    usages: list = []
    msgs = message_requirements(reqs)
    texts = {m["id"]: m["text"] for m in msgs}
    head = dict(_part("idea", "d_idea", user + _idea_part_text(msgs), system, usages))
    if fixed:
        head.update(fixed)
    plan = _exec_plan(head.get("executions"), msgs)
    core = {k: head[k] for k in ("campaign_line", "idea", "how_it_answers") if head.get(k)}
    ctx = f"\n<idea>{json.dumps(core, ensure_ascii=False)}</idea>\n<execution_plan>{json.dumps(plan, ensure_ascii=False)}</execution_plan>"
    written, mine, other = {}, {}, {}
    for n, i in enumerate(range(0, len(plan), EXEC_BATCH), 1):
        batch = plan[i:i + EXEC_BATCH]
        got = _part(f"exec_{n}", "d_exec", user + ctx + voice + _exec_part_text(batch, texts), system, usages, expect={"batch": batch, "plan": plan})
        for pid, x in _match(got.get("executions"), batch, plan).items():
            written[pid] = {**x, "id": pid}
        owned = {r for p in batch for r in p["carries"]}
        for m in got.get("messages") or []:
            if isinstance(m, dict) and m.get("req") and str(m.get("line") or "").strip():
                (mine if m["req"] in owned else other).setdefault(str(m["req"]), m)
    executions = [written[p["id"]] for p in plan if p["id"] in written]
    work = [{k: x.get(k) for k in ("id", "channel", "role", "copy", "answer")} for x in executions]
    ctx = f"\n<idea>{json.dumps(core, ensure_ascii=False)}</idea>\n<executions>{json.dumps(work, ensure_ascii=False)}</executions>"
    pf, cf = part_fields(PLAN_FIELDS, wanted), part_fields(CASE_FIELDS, wanted)
    plan_obj = _part("plan", "d_plan", user + ctx + (PLAN_PART if wanted is None else plan_part(pf)), system, usages,
                     expect=None if wanted is None else {"fields": pf}) if pf else {}
    meas = plan_obj.get("measurement") if isinstance(plan_obj.get("measurement"), list) else []
    case_obj = _part("case", "d_case", user + ctx + f"\n<measurement>{json.dumps(meas, ensure_ascii=False)}</measurement>"
                     + (CASE_PART if wanted is None else case_part(cf)), system, usages,
                     expect=None if wanted is None else {"fields": cf}) if cf else {}
    out = {k: v for k, v in head.items() if k not in ("executions", "messages")}
    out["executions"] = executions
    out.update(_owned(plan_obj, PLAN_FIELDS))
    out.update(_owned(case_obj, CASE_FIELDS))
    first = {str(m.get("req")): m for m in head.get("messages") or [] if isinstance(m, dict) and m.get("req")}
    lines = {**first, **other, **mine}   # the batch a requirement was given to has the last word
    out["messages"] = [lines[m["id"]] for m in msgs if m["id"] in lines] + [m for r, m in lines.items() if r not in texts]
    carry = _carry_messages(out, reqs, user + voice, system, usages)   # it may rewrite copy lines: the voice goes with it
    if carry:
        out["message_carry"] = carry
    folder = getattr(_PART, "dir", None)
    if folder:   # the whole stage is written: its parts are not kept (a gate retry writes them afresh; their cost is in this usage)
        for p in folder.glob(f"{PART_PREFIX}*.json"):
            p.unlink(missing_ok=True)
    usage = _sum(usages)
    usage.update(calls=sum(int(u.get("calls", 1) or 0) for u in usages), split=True,
                 parts=[{"part": u.get("part"), "calls": u.get("calls"), "usd": u.get("usd"), **({"kept": True} if u.get("kept") else {})} for u in usages])
    asked = [x for u in usages for x in u.get("reasked") or []]
    if asked:
        usage["reasked"] = asked
    return out, usage


def _carry_messages(out: dict, reqs, user: str, system: str, usages: list) -> dict:
    """The message-carry pass over the assembled stage d (``out``, changed in place): when a message requirement's line is carried by no work
    (unplaced_messages), ONE re-ask on stage d's model names just those requirements and may rewrite the executions that carry them. A
    requirement still not carried, or a re-ask with no usable reply, is never dropped: it is returned in ``unplaced`` with its line. Returns
    ``{}`` when every line was carried, else ``{asked_again, placed, unplaced}``."""
    import brief_llm as L
    gone = unplaced_messages(out, reqs)
    if not gone:
        return {}
    named = [g["req"] for g in gone]
    text = (user + f"\n<idea>{json.dumps({k: out[k] for k in ('campaign_line', 'idea') if out.get(k)}, ensure_ascii=False)}</idea>"
            f"\n<executions>{json.dumps(out.get('executions') or [], ensure_ascii=False)}</executions>" + _carry_part_text(gone))
    rec: dict = {"asked_again": named}
    try:
        with _checked_as("d_carry", {"reqs": named, "ids": [x.get("id") for x in out.get("executions") or []]}):
            got, u = _call("d", text, system)
        usages.append({**u, "part": "messages"})
    except L.NoClaudeAvailable as e:   # the stage is written: a re-ask with no usable reply leaves the lines for a person, never fails the deck
        usages.append({**(getattr(e, "usage", None) or {}), "part": "messages"})
        got, rec["error"] = None, str(e)[:300]
    if isinstance(got, dict):
        idx = {x.get("id"): n for n, x in enumerate(out.get("executions") or [])}
        for x in got.get("executions") or []:
            if isinstance(x, dict) and x.get("id") in idx and not _exec_gone(x):
                out["executions"][idx[x["id"]]] = {**out["executions"][idx[x["id"]]], **x}   # a field the rewrite left out (its visual) stays
        new = {str(m["req"]): m for m in got.get("messages") or [] if isinstance(m, dict) and str(m.get("req")) in named and str(m.get("line") or "").strip()}
        msgs = [new.pop(str(m.get("req")), m) if isinstance(m, dict) else m for m in out.get("messages") or []]
        out["messages"] = msgs + list(new.values())
    still = unplaced_messages(out, reqs)
    rec.update(placed=[r for r in named if r not in {s["req"] for s in still}], unplaced=[{"req": s["req"], "line": s["line"]} for s in still])
    return rec


def criterion_answer(inp, st, criterion: dict, budget: int, profile: dict | None = None) -> tuple[dict, dict]:
    """One tender criterion's written answer: a single call (stage d_criterion) for ONE scored criterion, with a word budget from its
    weight (assemble.criterion_budgets). It reads the criterion, the buyer's requirements, the storyline and idea already written, the
    evidence, the person's prompt and answers, and the agency's documents (which may fill team, credentials and fees when attached,
    each point citing the document), and the brief its prompt names as an input (brief_block, deck-carry). The output is recorded as
    d_<criterion>.json; the deck slides are derived from it."""
    user = (f"<criterion>\n{json.dumps(criterion, ensure_ascii=False)}\n</criterion>\n<word_budget>{int(budget)}</word_budget>\n"
            f"<requirements>{json.dumps((st.get('a') or {}).get('requirements', []), ensure_ascii=False)}</requirements>\n"
            f"<storyline>{json.dumps(st.get('b'), ensure_ascii=False)}</storyline>\n<idea>{json.dumps(st.get('d'), ensure_ascii=False)}</idea>\n"
            f"<evidence>\n{_facts_block(inp)}\n</evidence>{brief_block(inp)}{_prompt_block(inp)}\n"
            + _docs_block(inp))
    obj, u = _call("d_criterion", user, _sysmsg("tender_answer.md", "d", profile))
    obj.update(stage="d_criterion", criterion=str(criterion.get("criterion") or ""), word_budget=int(budget), produced_by=f"live {MODELS['d_criterion']}")
    return obj, u


def fit(deck, inp, profile: dict | None = None) -> tuple[dict, dict]:
    """Fit judge: does each claiming slide's evidence support its headline? On Sonnet, so the
    storyline's writer (Opus) never judges itself. Verdicts are keyed by slide title."""
    from .assemble import slide_refs
    from .refs import Resolver
    from .validate import _texts
    R = Resolver(inp, list(deck.get("requirements", {}).values()))
    slides = [{"title": s["title"], "type": s["type"], "shows": [str(t) for t, _ in _texts(s, internal=False)[1:] if str(t).strip()],
               "evidence": [R.describe(r) for r in slide_refs(s)]}
              for s in (deck["slides"][x] for x in deck["order"]) if s["type"] in JUDGED]
    obj, u = _call("fit", f"<slides>\n{json.dumps(slides, ensure_ascii=False)}\n</slides>", _sysmsg("fit_judge.md", "fit", profile))
    from .assemble import clean_fit
    obj = clean_fit(obj if isinstance(obj, dict) else {})   # recorded clean: every later reader keys verdicts by title (UAT round 4 KeyError)
    obj.update(stage="fit", produced_by=f"live {MODELS['fit']}")
    return obj, u


def graphics_pick(deck, profile: dict | None = None) -> tuple[dict, dict]:
    """Stage v (deck-looks, owner 10 Dec 2026): Claude (Haiku) reads each presented slide's words and returns a small spec per slide: which
    graphic (an allow-listed icon per point, numbers, a statement, the slide's own figure, or none) and which animation. Code draws it; the
    reply is checked against designed.PICK_SCHEMA and the allow-list (designed.check_pick) by the caller, and a slide whose spec fails keeps
    the keyword rules. One call per deck, recorded as v_graphics.json."""
    from . import designed   # noqa: PLC0415
    user = (f"<icons>{json.dumps(designed.allowed_icons())}</icons>\n"
            f"<slides>\n{json.dumps(designed.pick_slides(deck), ensure_ascii=False)}\n</slides>")
    obj, u = _call("v", user, _sysmsg("v_graphics.md", "v", profile))
    obj = obj if isinstance(obj, dict) else {}
    obj.update(stage="v", produced_by=f"live {MODELS['v']}")
    return obj, u


def _narrow_candidates(deck, inp) -> list:
    """Presented slides of a judged type whose fit verdict is ``not`` or ``partly``, with the headline, what the slide shows, the
    evidence lines it cites and the judge's reason: what stage e's headline narrowing is shown (one entry per slide)."""
    from .assemble import slide_refs
    from .refs import Resolver
    from .validate import _texts, presented
    verdicts = {v.get("title"): v for v in (deck.get("fit") or {}).get("verdicts", []) if isinstance(v, dict)}
    R = Resolver(inp, list(deck.get("requirements", {}).values()))
    from .sourced import keeps_brief_words   # noqa: PLC0415
    out = []
    for x in presented(deck):
        s = deck["slides"][x]
        v = verdicts.get(s["title"])
        if keeps_brief_words(deck, s, slide_refs(s)):   # deck-simple-plan: a sourced deck's insight and proposition are the brief's words
            continue
        if s["type"] in JUDGED and v and v.get("verdict") in ("not", "partly"):
            out.append({"slide": s["title"], "type": s["type"], "verdict": v["verdict"], "reason": v.get("reason", ""),
                        "shows": [str(t) for t, _ in _texts(s, internal=False)[1:] if str(t).strip()],
                        "evidence": [R.describe(r) for r in slide_refs(s)]})
    return out


def copy(deck, inp, profile: dict | None = None, lean: bool = False) -> tuple[dict, dict]:
    """Stage e, copy: tighten the presented slides whose on-screen text is past its word budget, and narrow the headline of every
    presented slide the fit judge called ``not`` or ``partly`` to what its evidence supports (one Sonnet call per deck for both).
    ``lean`` (the deck will be built at density lean, less_text.lean_applies): the budget of a presented content slide is its type's lean
    body cap (spec.lean_budget) when that is lower, so the hard lean rule (owner decision 10) is met by the copy chief's cuts first.
    Returns ``edits`` keyed by slide title and field id (assemble.apply_copy) and ``narrowed``, one rewrite per slide with its
    reason (assemble.apply_narrowing, which rejects a headline that adds a number)."""
    from . import spec
    from .assemble import copy_fields
    from .validate import presented, words
    over = []
    for x in presented(deck):
        s = deck["slides"][x]
        budget, w = s.get("budget") or spec.SLIDE_TYPES[s["type"]]["words"], words(s)
        if lean and s["type"] not in ("appendix", "close"):
            budget = min(budget, spec.lean_budget(s["type"], profile)["body"])
        fields = copy_fields(s)
        if w > budget and fields:
            over.append({"slide": s["title"], "type": s["type"], "budget": budget, "words": w,
                         "fields": [{"id": f, "text": t} for f, t in fields]})
    narrow = _narrow_candidates(deck, inp)
    if not over and not narrow:
        return {"stage": "e_copy", "produced_by": "no slide over budget", "edits": []}, {"model": None, "secs": 0, "calls": 0}
    user = f"<slides>\n{json.dumps(over, ensure_ascii=False)}\n</slides>"
    if narrow:
        user += f"\n<narrow>\n{json.dumps(narrow, ensure_ascii=False)}\n</narrow>"
    obj, u = _call("e", user, _sysmsg("e_copy.md", "e", profile))
    obj.update(stage="e_copy", produced_by=f"live {MODELS['e']}")
    if narrow:
        asked = {n["slide"] for n in narrow}
        obj["narrowed"] = [n for n in obj.get("narrowed") or [] if isinstance(n, dict) and n.get("slide") in asked][:len(asked)]
    return obj, u


def repair_copy(deck, inp, profile: dict | None = None, requests: list | None = None) -> tuple[dict, dict]:
    """The repair loop's one paid rung: condense the on-screen words of the slots that do not fit, on stage e's transport and model.
    ``requests`` is ``[{slide (title), slot, role, max_chars, max_words, fields: [{id, text}]}]``, built and filtered by code
    (repair.build_request: never a title, quote, statement, from/to, table, stats item, sourced item or placeholder). The reply may only
    DELETE words or REUSE the slide's own (prompts/e_copy.md, the <slots> paragraph); code refuses anything else (assemble.shorten_problem).
    Returns ``{"edits": [{slide, slot, field, text}]}`` and the usage."""
    user = f"<slots>\n{json.dumps(requests or [], ensure_ascii=False)}\n</slots>"
    obj, u = _call("e", user, _sysmsg("e_copy.md", "e", profile))
    obj.update(stage="e_repair", produced_by=f"live {MODELS['e']}")
    return obj, u


def red_team(deck, inp, profile: dict | None = None) -> tuple[dict, dict]:
    """The red team: one Sonnet call that reads the finished deck (the presented slides' titles and on-screen text, the client's
    requirements and the stated ask) as a skeptical buyer or investor and returns at most spec.RED_TEAM_MAX objections, each tied
    to a slide and to one suggested change (wording, order, a labelled placeholder, or a question for the person). It changes
    nothing: assemble.apply_red_team applies the few safe ones."""
    from .validate import _texts, presented
    shown = [{"slide": deck["slides"][x]["title"], "type": deck["slides"][x]["type"], "status": deck["slides"][x]["status"],
              "text": [str(t) for t, _ in _texts(deck["slides"][x], internal=False)[1:] if str(t).strip()]} for x in presented(deck)]
    reqs = [{"id": r["id"], "text": r.get("text", "")} for r in deck.get("requirements", {}).values()]
    user = (f"<deck kind=\"{deck['meta'].get('kind', '')}\">\n{json.dumps(shown, ensure_ascii=False)}\n</deck>\n"
            f"<requirements>\n{json.dumps(reqs, ensure_ascii=False)}\n</requirements>")
    obj, u = _call("red_team", user, _sysmsg("red_team.md", "red_team", profile))
    obj["objections"] = [o for o in obj.get("objections") or [] if isinstance(o, dict)][:spec.RED_TEAM_MAX]
    obj.update(stage="red_team", produced_by=f"live {MODELS['red_team']}")
    return obj, u


def image_subjects(req: dict) -> tuple[dict, dict]:
    """Stage g (deck-image-gen): the subject of every empty picture slot, from the request ``imagegen.subject_request`` built (marked parts are
    already out of it). One call; the caller records it and the ledger counts it inside the deck's cap."""
    return _call("g", json.dumps(req, ensure_ascii=False, indent=1), g_system())


#: deck-graphics slice 2 (design.mockups.generated_subject): under spec.GRAPHICS an execution's picture is the artwork itself, because the
#: deck draws the frame around it. Placed before the input rule, so that rule keeps the last word. Only the system text changes, never
#: the request: a recorded stage g stays valid.
ARTWORK_RULE = ("For a slot whose key starts with execution: describe the artwork itself, filling the picture edge to edge, as the poster, "
                "post or film frame would show it: never a photograph of a street, a bus shelter, a billboard, a phone, a screen or a room "
                "with the advert in it. The deck draws the frame around it.")


#: spec.MOCKUPS: the deck draws each presented execution in situ (deck/mockup.py), so its card is the picture inside the ad's visual area,
#: literal and in the deck's locked setting. Only the system text changes, never the request.
MOCKUP_RULE = ("For a slot whose key starts with execution: the deck draws the poster, phone, shelf, page or screen and sets the words, so the "
               "card is only the picture inside the ad's visual area. key_visual: the one literal thing this execution shows, filling the "
               "frame. setting: the scene brief's locked setting, word for word, as the place inside the picture. Never a frame, a panel, a "
               "device, a shelf card, a billboard or any words in the picture.")


def g_system() -> str:
    """Stage g's system prompt: the file's own text, plus ARTWORK_RULE (and MOCKUP_RULE under spec.MOCKUPS) before the input rule when
    spec.GRAPHICS is on."""
    text = _sysmsg("g_scene_cards.md" if spec.PICTURE_PLAN else "g_image_subjects.md", "g")   # the picture plan: scene cards as fields
    if not spec.GRAPHICS:
        return text
    body = text.rstrip("\n").split("\n")
    at = next((i for i, ln in enumerate(body) if ln.startswith("Inputs are the only source:")), len(body))
    rules = [ARTWORK_RULE] + ([MOCKUP_RULE] if spec.MOCKUPS and spec.PICTURE_PLAN else [])
    return "\n".join(body[:at] + rules + body[at:]) + "\n"


def investor(inp, st, profile: dict | None = None) -> tuple[dict, dict]:
    """Stage i: an investor (seed) deck's story in one call, from the brief, its research pins and the
    company's documents (page-marked so slides can cite doc:<key>#pN)."""
    brief = {k: v["value"] for k, v in inp.brief.items() if v["value"]}
    docs = _docs_block(inp)
    user = (f"<brief>\n{json.dumps(brief, ensure_ascii=False)}\n</brief>\n<how_to_win>\n{json.dumps(inp.how_to_win, ensure_ascii=False)}\n</how_to_win>\n"
            f"<open_questions>\n{json.dumps([q['question'] for q in inp.open_questions], ensure_ascii=False)}\n</open_questions>\n"
            f"<research>\n{_facts_block(inp)}\n</research>{_prompt_block(inp)}\n{docs}")
    obj, u = _call("i", user, _sysmsg("i_investor.md", "i", profile))
    obj.update(stage="i_investor", produced_by=f"live {MODELS['i']}")
    return obj, u


def _sum(us: list) -> dict:
    """Add up usage rows."""
    out = {"calls": len(us), "secs": round(sum(u.get("secs", 0) for u in us), 1), "model": ",".join(sorted({u.get("model", "") for u in us}))}
    for k in ("prompt_tokens", "completion_tokens", "cache_read_tokens", "cache_creation_tokens"):
        out[k] = sum(u.get(k, 0) for u in us)
    if any("usd" in u for u in us):
        out["usd"] = round(sum(u.get("usd", 0) or 0 for u in us), 4)
        if any(u.get("usd_estimated") for u in us):
            out["usd_estimated"] = True
    if any(u.get("repaired") for u in us):
        out["repaired"] = True
    return out


def run_stage(k: str, inp, st: dict, profile: dict | None = None) -> tuple[dict, dict]:
    """Dispatch one stage by key (a0, a, b, c, d, i). ``profile`` is the deck type: its guidance for the
    stage is appended to the stage's prompt, and a stage it does not run is refused."""
    if profile and not profiles.runs(profile, k):
        raise ValueError(f"deck type {profile['id']} does not run stage {k}")
    return {"a0": lambda: intake(inp) if profile is None else intake(inp, profile["kind"], profile),
            "i": lambda: investor(inp, st, profile), "a": lambda: requirements(inp, profile), "b": lambda: storyline(inp, st, profile),
            "c": lambda: territories(inp, st, profile), "d": lambda: idea(inp, st, profile)}[k]()


# ---- stage checks (deck overhaul package 12): a reply that parses but misses a field the deck cannot do without is asked for once
# more, naming the field in plain words, and never cached as a good stage when it is still missing. The fields are the ones the
# assembler indexes hard or the validator fails the deck on (show_work.findings proposition_line), nothing more.

def _text(v) -> bool:
    return isinstance(v, str) and bool(v.strip())


def _line_of(pr) -> str:
    """proposition.line as show_work.proposition_title reads it (a string, or a person's {text|line, by})."""
    raw = pr.get("line") if isinstance(pr, dict) else None
    if isinstance(raw, dict):
        raw = raw.get("text") or raw.get("line")
    return raw if _text(raw) else ""


def missing_fields(stage: str, obj, stored: bool = False, expect: dict | None = None) -> list:
    """What ``obj`` (stage ``stage``'s output) lacks, in plain words, each naming its field; [] when it holds what the deck needs.
    ``stored``: the looser check a stage file already on disk is held to (an older recording that predates a field the prompt now
    asks for still replays: 11 of the 12 recorded stage b fixtures, Fernley's among them, have no proposition.line).
    Stage d's parts (package 19, idea_in_parts) have checks of their own: d_idea, d_exec (``expect``: the batch and the plan), d_plan,
    d_case and d_carry (``expect``: the requirements named and the execution ids)."""
    if stage.startswith("d_") and stage in _PART_CHECKS:
        return _part_missing(stage, obj, expect or {}) if isinstance(obj, dict) else ["a JSON object"]
    if not isinstance(obj, dict):
        return ["a JSON object"]
    out = []
    if stage == "b" and not stored and not _line_of(obj.get("proposition")):
        out.append("the single-minded proposition line (proposition.line)")
    elif stage == "d":
        need = ("campaign_line", "idea") if not stored else (("idea",) if obj.get("campaign_line") else ())
        words = {"campaign_line": "the campaign line (campaign_line)", "idea": "the idea in one sentence (idea)"}
        out += [words[k] for k in need if not _text(obj.get(k))]
        ex = obj.get("executions")
        if not isinstance(ex, list) or (not ex and not stored):
            out.append("the executions (executions: a list, each with channel, role, copy and answer)")
        else:
            for n, x in enumerate(ex, 1):
                gone = [f for f in ("channel", "role", "copy", "answer") if not isinstance(x, dict) or x.get(f) is None]
                if not gone and not (isinstance(x["channel"], str) and isinstance(x["role"], str) and isinstance(x["copy"], list)):
                    gone = ["channel and role as text and copy as a list of lines"]
                if gone:
                    out.append(f"execution {n}'s {', '.join(gone)} (executions[{n - 1}])")
    elif stage == "c":
        ts = obj.get("territories")
        fields = ("id", "name", "thought", "why") + (() if stored else ("risks",))
        if not isinstance(ts, list) or not ts:
            out.append("the territories (territories: a list, each with id, name, thought, why and risks)")
        else:
            for n, t in enumerate(ts, 1):
                gone = [f for f in fields if not isinstance(t, dict) or t.get(f) in (None, "")]
                if gone:
                    out.append(f"territory {n}'s {', '.join(gone)} (territories[{n - 1}])")
    elif stage == "insight_judge":
        vs = obj.get("verdicts")
        if not isinstance(vs, list) or not [v for v in vs if isinstance(v, dict) and v.get("id")]:
            out.append("the verdicts, one per candidate with its id and its four tests (verdicts)")
    elif stage == "m":   # deck-simple-plan: the map-and-fill reply holds the storyline and the work
        if not isinstance(obj.get("storyline"), dict) or not obj["storyline"]:
            out.append("the storyline (storyline: an object with reframe, barrier, insight_candidates, insight, audience, proposition)")
        idea = obj.get("idea") if isinstance(obj.get("idea"), dict) else {}
        ex = idea.get("executions")
        if not isinstance(ex, list) or not any(isinstance(x, dict) and _text(x.get("from")) and isinstance(x.get("copy"), list) for x in ex):
            out.append("the executions (idea.executions: a list, each with from, channel, role, copy and answer)")
        if not _text(idea.get("how_it_answers")):
            out.append("how the route answers the brief (idea.how_it_answers)")
    elif stage == "red_team" and not isinstance(obj.get("objections"), list):
        out.append("the objections (objections: a list, empty when there are none)")
    return out


def reask_note(gone: list) -> str:
    """The user-turn addition of the one re-ask: what the last reply left out, in plain words."""
    return ("\n<missing_fields>\nYour last reply was valid JSON but left out: " + "; ".join(gone) +
            ". Answer again with the whole JSON object, including " + ("it" if len(gone) == 1 else "them") + ".\n</missing_fields>")


def _complete(stage: str, obj, user: str, system: str, ask, expect: dict | None = None) -> tuple:
    """``(obj, reasked, still)``: a parsed reply missing a required field (missing_fields) gets ONE re-ask through ``ask``, a new call
    inside the stage's ledger scope (its tokens count in the stage's usage and under the run's cap, as any retry; a transport fault on it
    gets ask's own transient retries), naming the fields. Still missing: ``obj`` is None and ``still`` names what is missing, so _call
    raises as for a reply that never parsed and nothing is cached. ``reasked`` lists the fields asked for again ([] when none was)."""
    if obj is None:
        return obj, [], []
    gone = missing_fields(stage, obj, expect=expect)
    if not gone:
        return obj, [], []
    again = ask(user + reask_note(gone), system, 0)
    still = missing_fields(stage, again, expect=expect) if again is not None else gone
    return (None, gone, still) if still else (again, gone, [])


_PART_CHECKS = ("d_idea", "d_exec", "d_plan", "d_case", "d_carry")


def _part_missing(stage: str, obj: dict, expect: dict) -> list:
    """missing_fields for one part of stage d."""
    out = []
    if stage == "d_idea":
        words = {"campaign_line": "the campaign line (campaign_line)", "idea": "the idea in one sentence (idea)"}
        out += [w for k, w in words.items() if not _text(obj.get(k))]
        ex = obj.get("executions")
        if not isinstance(ex, list) or not any(isinstance(x, dict) and _text(x.get("channel")) for x in ex):
            out.append("the plan of executions (executions: a list of 3-6, each with id, channel and carries)")
    elif stage == "d_exec":
        batch = expect.get("batch") or []
        got = _match(obj.get("executions"), batch, expect.get("plan") or batch)
        for p in batch:
            gone = _exec_gone(got.get(p["id"]))
            if gone:
                out.append(f"execution {p['id']} in full: its {', '.join(gone)} (executions, id {p['id']})")
        if not batch and not isinstance(obj.get("executions"), list):
            out.append("the executions (executions: a list)")
    elif stage == "d_plan":
        want = (expect or {}).get("fields") or PLAN_FIELDS   # type-flows: only the fields this deck type writes
        out += [f"{k} (a list)" for k in ("channel_roles", "measurement", "timeline", "process") if k in want and not isinstance(obj.get(k), list)]
    elif stage == "d_case":
        want = (expect or {}).get("fields") or CASE_FIELDS
        if "risks" in want and not isinstance(obj.get("risks"), list):
            out.append("risks (a list)")
        if "chain" in want and not isinstance(obj.get("chain"), dict):
            out.append("the chain from insight to idea to proof (chain)")
    elif stage == "d_carry":
        have = {str(m.get("req")) for m in obj.get("messages") or [] if isinstance(m, dict) and str(m.get("line") or "").strip()} \
            if isinstance(obj.get("messages"), list) else set()
        out += [f"the line that carries {r} (messages, req {r})" for r in expect.get("reqs") or [] if r not in have]
        ex = obj.get("executions", [])
        if not isinstance(ex, list):
            out.append("the executions you changed (executions: a list, empty when none changed)")
        else:
            ids = set(expect.get("ids") or [])
            for x in ex:
                gone = _exec_gone(x) + ([] if not ids or (isinstance(x, dict) and x.get("id") in ids) else ["an id from the executions above"])
                if gone:
                    out.append(f"execution {x.get('id') if isinstance(x, dict) else '?'}'s {', '.join(gone)} (executions)")
    return out
