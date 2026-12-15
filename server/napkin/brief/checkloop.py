"""The check loop (the owner, 2026-10-01): whoever wrote the brief, jev finds the parts that
need rewriting, the Review agent says why, the Brief agent rewrites those parts.

  1. jev, one yes/no per written part: does it need rewriting before a creative team sees it?
     One more for the whole brief: does objective -> insight -> proposition -> proof hold?
     And the seven BetterBriefs dimensions as choices, for the review and a before/after score.
     Fast and cheap; its 0.5 line is provisional (never checked on Napkin data), so every
     probability is logged and every time the Review agent disagrees with a flag is logged too.
  2. The Review agent (a model call) on the flagged and the empty parts only: does it really need work, why,
     and one instruction for the Brief agent. Something only the client can supply is not rewritten.
  3. The Brief agent rewrites those parts in one call, the whole brief in view, with each part's claims as they
     stand; the caller's `clean` (provenance.clean_parts) says what each rewritten part rests on.
     The loop holds no cleaning of its own, and no claim's kind or verdict puts a part in `todo`.
  4. jev again on what changed, for the log: did the rewrite help?

What code can measure is never left to a probability (the owner, 2026-11-12): a caller may pass `code`, the parts
code sends back with their instructions (checks.revisions), and those join the rewrite set whatever jev or the
Review agent says. A caller that passes `tests` (the planning skill's tests, checks.tests) and `part_checks`
(checks.facts) has the Review agent judge the tested parts against them and say whether the brief is
single-minded, in the call it already makes.

jev not configured or not answering: the loop says so in the log and the brief stands as written.
"""
from __future__ import annotations

from ..jev import JevError, choice, noul
from ..model import ModelError, is_truncated
from .fields import KEYS, LABELS, filled
from .planned import DIMS, DRAFT_SYSTEM, REWRITE_NOTE, WHAT, _short, draft_schema

FLAG_AT = 0.5

PART_Q = "Does the part named in PART need rewriting before this brief goes to a creative team?"
PART_T = ("Yes: it is vague or generic, restates the request instead of answering it, contradicts another part, "
          "or claims something the brief and the client's words do not support.")
PART_F = ("No: it is specific, does its job for this brief, fits the other parts and claims nothing unsupported.")
CHAIN_Q = ("Do the objectives, the audience, the insight, the single-minded proposition and the reasons to believe "
           "make one argument, each following from the one before?")
DIM_Q = {
    "objectives_quality": "a handful of objectives, benchmarked and time-stamped, the commercial, behavioural and "
                          "attitudinal ones linked",
    "audience_vividness": "a vivid picture of the audience (who, habits, needs), not a bare age range, and who it is "
                          "not for",
    "single_minded_message": "one key message, with relevant proof",
    "evaluation_criteria": "how the work will be judged",
    "budget_interlock": "budget, objectives and audience feasible together",
    "strategic_clarity": "a clear strategic choice, including what not to do",
    "language": "simple, succinct language with no jargon",
}

REVIEW_SYSTEM = """You are the Review agent, the agency's brief judge. A fast checker (jev) read the creative brief and flagged the
parts it thinks need rewriting, each with its probability; some parts are empty. For each part listed:
- rework: true when a rewrite from what the brief, the client's words and the facts hold would make it
  better; false when the flag is wrong, or when only the client can supply it (a budget figure, success
  measures, mandatories they hold); then it is a question for the client, not a rewrite.
- why: one sentence, specific to this part (never a stock phrase).
- instruction: one clear instruction for the writer (empty when rework is false).
If the checker doubted that objective -> insight -> proposition -> proof holds, say in `chain` what breaks and
which parts to change; otherwise chain.issue is null.
For each BetterBriefs dimension the checker reads as missing, say in `dimensions` which parts would supply it
and give one instruction (e.g. evaluation criteria: add to the desired response how the work will be judged);
when only the client can supply it, put it in `questions` instead and leave its parts empty.
`claims` says what each part rests on. A claim of kind "derived" shows its working: it is supported by its
inputs, and a claim "to_confirm" is already marked for the client. Never ask for a rewrite only because a
claim is worked out or marked to confirm. Plain British English."""

TESTS_NOTE = """
`tests` holds the planning skill's tests for the parts named there (the agency's planning skill), and `part_checks` what
code measured (words against the limit, items against the cap, sentences, and whether the proposition has a
standalone 'and'). Judge each of those parts against its tests: each part that fails one goes in `failed_tests` with
the test's id and one instruction that names the test and the fix. A flagged 'and' is yours to decide: it fails when
it joins two thoughts, and passes when it sits inside one. `code_sent_back` names the parts code already sends back
and why: you need not repeat them.
single_mindedness {verdict single|multiple, split_into}: "multiple" when the brief serves more than one problem,
audience or message, or the client's input was a wish-list never narrowed to one: say in split_into what the one
choice is."""


def _obj(props):
    return {"type": "object", "additionalProperties": False, "required": list(props), "properties": props}


def review_schema(keys, tested=None):
    """The Review agent's answer on the parts in `keys`; with `tested` (a caller that passes the skill's tests), its
    verdict on each tested part and on the brief's single-mindedness too."""
    s = {"type": "string"}
    extra = {} if tested is None else {
        "failed_tests": {"type": "array", "items": _obj({"part": {"type": "string", "enum": list(tested) or [""]},
                                                          "test": s, "instruction": s})},
        "single_mindedness": _obj({"verdict": {"type": "string", "enum": ["single", "multiple"]},
                                   "split_into": {"type": "array", "items": s}})}
    return _obj({"parts": _obj({k: _obj({"rework": {"type": "boolean"}, "why": s, "instruction": s}) for k in keys}),
                 "dimensions": {"type": "array", "items": _obj({
                     "dimension": {"type": "string", "enum": DIMS}, "instruction": s,
                     "parts": {"type": "array", "items": {"type": "string", "enum": list(KEYS)}}})},
                 "chain": _obj({"issue": {"anyOf": [s, {"type": "null"}]},
                                "parts": {"type": "array", "items": {"type": "string", "enum": list(KEYS)}}}),
                 "questions": {"type": "array", "items": s}, **extra})


def text_of(v) -> str:
    return "; ".join(map(str, v)) if isinstance(v, list) else str(v or "")


def render(values: dict) -> str:
    return "\n".join(f"{LABELS.get(k, k)}: {text_of(values.get(k)) if filled(values.get(k)) else '(empty)'}"
                     for k in KEYS)


def jev_read(job, values: dict, said: str, parts: list, what: str) -> dict | None:
    """jev's answers: {"p": {part: p(needs rewriting)}, "chain": p(holds), "dims": {dim: choice}}."""
    if not job.caps.jev.configured:
        job.caps.runlog.note("jev_off", detail="no jev key is configured: the brief is not checked")
        return None
    qs = {f"part_{i:02d}": noul(PART_Q, PART_T, PART_F, part=LABELS.get(k, k), text=text_of(values[k])[:1500])
          for i, k in enumerate(parts)}
    qs["chain"] = noul(CHAIN_Q, "Yes: they make one argument.", "No: a link is missing or they pull apart.")
    for d in DIMS:
        qs[f"dim_{d}"] = choice(f"How well does the creative brief in the state meet this standard: {DIM_Q[d]}?",
                                {"pass": "It clearly meets it.", "vague": "It touches it, loosely or in part.",
                                 "missing": "It does not address it."})
    try:
        got = job.caps.jev.ask({"creative_brief": render(values)[:50_000], "client_said": said[:8000]}, qs, what)
    except JevError as e:
        job.caps.runlog.note("jev_failed", check=what, detail=str(e)[:200])
        return None
    p = {k: got[f"part_{i:02d}"] for i, k in enumerate(parts)}
    dims = {d: got[f"dim_{d}"][0] for d in DIMS}
    score = sum({"pass": 2, "vague": 1}.get(v, 0) for v in dims.values())
    job.caps.runlog.note(what, flags={k: round(x, 3) for k, x in p.items()}, chain=round(got["chain"], 3), dims=dims,
                         jev_score=score)
    return {"p": p, "chain": got["chain"], "dims": dims, "score": score}


# The Review agent's answer: thinking counts against the cap, so a cut-off answer is asked for once more with room
# instead of failing the judge (2026-12-03: at default effort 2 of 10 briefs hit 6000 and lost their whole draft).
EXPLAIN_MAX_TOKENS, EXPLAIN_RETRY_MAX_TOKENS = 6000, 16000


def _explain(job, system, payload, schema):
    try:
        return job.caps.model.structured("explain_flags", system, payload, schema, max_tokens=EXPLAIN_MAX_TOKENS)
    except ModelError as e:
        if not is_truncated(e):
            raise
        job.caps.runlog.note("explain_flags_retry", detail=f"cut off at {EXPLAIN_MAX_TOKENS} output tokens: asked "
                                                           f"once more with {EXPLAIN_RETRY_MAX_TOKENS}")
        return job.caps.model.structured("explain_flags", system, payload, schema, max_tokens=EXPLAIN_RETRY_MAX_TOKENS)


def run(job, values: dict, said: str, open_keys: list, evidence: dict, library: list, plan=None, *, clean,
        claims=None, code=None, tests=None, part_checks=None) -> dict:
    """The loop over the brief as it stands. Returns {"before", "after", "jude", "rewritten", "todo"}:
    rewritten = `clean(the Brief agent's answer, the parts)` (provenance.clean_parts), `why` being the Review agent's. `claims`:
    each part's claims as they stand, for the Review agent and the rewrite. `code`: {part: instruction} that code
    sends back (each is rewritten). `tests`, `part_checks`: the skill's tests and what code measured, for the
    Review agent (module docstring)."""
    claims = claims or {}
    code = {k: v for k, v in (code or {}).items() if k in open_keys and k != "open_questions"}
    rl = job.caps.runlog
    written = [k for k in open_keys if filled(values.get(k)) and k != "open_questions"]
    empty = [k for k in open_keys if not filled(values.get(k)) and k != "open_questions"]
    before = jev_read(job, values, said, written, "jev_before")
    out = {"before": before, "after": None, "jude": {}, "rewritten": {}, "todo": {}, "questions": []}
    if before is None and not empty and not code:
        return out
    flagged = [k for k in written if before and before["p"][k] >= FLAG_AT]
    chain_doubt = bool(before and before["chain"] < FLAG_AT)
    missing = [d for d in DIMS if before and before["dims"].get(d) == "missing"]
    ask = flagged + empty
    if not ask and not chain_doubt and not missing and not code:
        if tests is None:
            rl.note("check_clean", detail="jev flagged nothing, code sends nothing back and every part is written")
            return out
        # Owner, 2026-11-12: every brief is judged by the skill's tests, a clean one too (one Review agent call),
        # so its single-mindedness is a verdict, never "unchecked".
        rl.note("check_clean", detail="jev flagged nothing and code sends nothing back; the Review agent still judges "
                                      "the skill's tests")
    payload = {"brief": {k: values.get(k) for k in KEYS if filled(values.get(k))}, "client_said": said[:8000],
               "flagged": {k: round(before["p"][k], 3) for k in flagged} if before else {},
               "empty": empty, "chain_holds": round(before["chain"], 3) if before else None,
               "missing_dimensions": {d: DIM_Q[d] for d in missing},
               "facts": evidence.get("facts") or [], "findings": evidence.get("findings") or [],
               "claims": {k: [{x: c[x] for x in ("text", "kind", "cites", "working") if x in c} for c in cs]
                          for k, cs in claims.items() if cs}}
    system, tested = REVIEW_SYSTEM, None
    if tests is not None:
        tested = [k for k in tests if filled(values.get(k))]
        payload.update(tests={k: tests[k] for k in tested}, part_checks=part_checks or {}, code_sent_back=code)
        system = REVIEW_SYSTEM + TESTS_NOTE
    jude = _explain(job, system, payload, review_schema(ask, tested))
    out["jude"] = jude
    todo = {k: v["instruction"] for k, v in (jude.get("parts") or {}).items()
            if k in ask and v.get("rework") and str(v.get("instruction") or "").strip()}
    failed = [x for x in jude.get("failed_tests") or []
              if x.get("part") in (tested or []) and str(x.get("instruction") or "").strip()]
    for x in failed:  # a part that fails one of the skill's tests goes back, the test named in its instruction
        k = x["part"]
        todo[k] = (todo[k] + " Also: " + x["instruction"]) if k in todo else x["instruction"]
    chain = jude.get("chain") or {}
    if chain.get("issue"):
        for k in chain.get("parts") or []:
            if k in open_keys and k != "open_questions":
                todo.setdefault(k, f"Make it follow the brief's one argument: {chain['issue']}")
    for dfix in jude.get("dimensions") or []:
        ins = str(dfix.get("instruction") or "").strip()
        for k in dfix.get("parts") or []:
            if ins and k in open_keys and k != "open_questions":
                todo[k] = (todo[k] + " Also: " + ins) if k in todo else ins
    for k, ins in code.items():  # what code measured goes back whatever jev or the Review agent said
        todo.setdefault(k, ins)
    out["questions"] = list(jude.get("questions") or [])
    disagreed = [k for k in flagged if not (jude.get("parts") or {}).get(k, {}).get("rework")]
    rl.note("jude_on_flags", flagged=flagged, empty=empty, rework=sorted(todo), disagreed_with_jev=disagreed,
            chain_issue=bool(chain.get("issue")), missing_dimensions=missing,
            dimension_fixes=[{"dimension": x.get("dimension"), "parts": x.get("parts")} for x in jude.get("dimensions") or []],
            **({"code_sent_back": sorted(code), "failed_tests": [{"part": x["part"], "test": x.get("test")} for x in failed],
                "single_mindedness": (jude.get("single_mindedness") or {}).get("verdict")} if tested is not None else {}))
    out["todo"] = todo
    if not todo:
        return out
    pay = {"client_said": said[:8000], "plan": plan, "brief": {k: values.get(k) for k in KEYS if filled(values.get(k))},
           "rewrite": todo, "prior_claims": {k: claims.get(k) or [] for k in todo},
           "facts": evidence.get("facts") or [], "findings": evidence.get("findings") or [],
           "research_upstream": evidence.get("research") or [], "library": library,
           "parts": {k: WHAT.get(k, LABELS.get(k, k)) for k in todo}}
    got = job.caps.model.structured("rewrite_brief_parts", DRAFT_SYSTEM + REWRITE_NOTE, pay,
                                    draft_schema(list(todo)), max_tokens=8000)
    for k, v in clean(got, list(todo)).items():
        why = (((jude.get("parts") or {}).get(k) or {}).get("why") or chain.get("issue")
               or next((f"it fails the planning skill's test {x.get('test')}" for x in failed if x["part"] == k), "")
               or ("code measured it: " + code[k] if k in code else ""))
        out["rewritten"][k] = {**v, "why": _short(f"Rewritten on the Review agent's note: {why}", 300), "revised": True,
                               # placing records the loop: the Review agent's note, in its words, on the draft it sent back
                               "sent_back": {"instruction": _short(todo[k], 400), "why": _short(why, 400)}}
    after_vals = {**values, **{k: v["value"] for k, v in out["rewritten"].items()}}
    out["after"] = jev_read(job, after_vals, said, [k for k in open_keys if filled(after_vals.get(k))
                                                     and k != "open_questions"], "jev_after")
    if before and out["after"]:
        rl.note("check_result", score_before=before["score"], score_after=out["after"]["score"],
                rewritten=sorted(out["rewritten"]),
                flags_after={k: round(out["after"]["p"].get(k, 0), 3) for k in out["rewritten"]})
    return out
