"""A written draft is never thrown away when a later step fails (feature brief-lost-drafts, 2026-12-03).

Seen in the Bedrock A/B (runs/metrics/bedrock-mimic-2026-12-03): the jev judge's explain_flags answer was cut off at
6000 output tokens and the whole draft was lost; a draft citing a multiplied figure raised KeyError('product')."""

import json
import re
from types import SimpleNamespace

from napkin.brief import provenance as prov

from conftest import Server
from fakes import explained
from test_brief import Host, check_change_rules, retrieval, run
from test_planned_brief import THIN, FakeJev, planned_model

STRATEGY = ("insight", "single_minded_proposition", "job")


def _purpose(kw):
    user = kw["messages"][0]["content"]
    if isinstance(user, list):
        user = next(p["text"] for p in user if p.get("type") == "text")
    return re.match(r"Task: (\w+)", user).group(1)


def cut_off(m, purposes, times):
    """Make the fake model's answers for `purposes` stop at max_tokens, the first `times` calls (None: always)."""
    orig, n = m.create, {"left": times}

    def create(**kw):
        out = orig(**kw)
        if _purpose(kw) in purposes and (n["left"] is None or n["left"] > 0):
            if n["left"] is not None:
                n["left"] -= 1
            return SimpleNamespace(content=out.content, stop_reason="max_tokens", usage=out.usage)
        return out
    m.create = create
    return m


def notes(tmp_path, what):
    evs = [json.loads(x) for f in (tmp_path / "runs").rglob("*.jsonl") for x in f.read_text().splitlines()]
    return [e for e in evs if e["ev"] == "note" and e["what"] == what]


def _explain(p):
    return explained(p, {"parts": {k: {"rework": False, "why": "fine", "instruction": ""}
                                   for k in list(p["flagged"]) + p["empty"]},
                         "chain": {"issue": None, "parts": []}, "dimensions": [], "questions": []}, "single")


def _run(tmp_path, m):
    s = Server(tmp_path, model=m, retrieval=retrieval(), jev=FakeJev(),
               settings_kw={"brief_flow": "planned", "brief_judge": "jev", "runlog_dir": str(tmp_path / "runs")})
    try:
        host = Host()
        run(s, host, inp={"prompt": THIN, "attachments": []})
    finally:
        s.stop()
    return host


def test_a_cut_off_review_is_asked_once_more_with_room(tmp_path):
    m = planned_model({})
    m.overrides["explain_flags"] = _explain
    cut_off(m, {"explain_flags"}, times=1)
    host = _run(tmp_path, m)
    caps = [kw["max_tokens"] for purpose, _, kw in m.calls if purpose == "explain_flags"]
    assert caps[:2] == [6000, 16000]
    assert len(notes(tmp_path, "explain_flags_retry")) == 1
    assert all(host.data.get(k) for k in STRATEGY)
    check_change_rules(host)


def test_a_failing_check_loop_hands_the_draft_to_the_review_agent(tmp_path):
    m = planned_model({})
    m.overrides["explain_flags"] = _explain
    cut_off(m, {"explain_flags"}, times=None)
    host = _run(tmp_path, m)
    assert "review_brief" in [purpose for purpose, _, _ in m.calls]
    assert len(notes(tmp_path, "check_loop_failed")) == 1
    assert all(host.data.get(k) for k in STRATEGY)
    check_change_rules(host)


def test_when_every_judge_fails_the_draft_is_placed_not_reviewed(tmp_path):
    m = planned_model({})
    m.overrides["explain_flags"] = _explain
    cut_off(m, {"explain_flags", "review_brief"}, times=None)
    host = _run(tmp_path, m)
    assert len(notes(tmp_path, "judge_failed_placed_unreviewed")) == 1
    assert all(host.data.get(k) for k in STRATEGY)  # the draft is kept, not thrown away
    sc = host.data["review"]["scorecard"]
    assert "not been reviewed" in sc["summary"] and sc["single_mindedness"]["verdict"] == "unchecked"
    assert {d["verdict"] for d in sc["dimensions"]} == {"vague"}
    check_change_rules(host)


def test_a_figure_worked_out_by_multiplying_two_facts_is_recomputed():
    """KeyError('product') on 2026-12-03: _recompute passes op 'product' to _derive_span, whose symbols lacked it."""
    from napkin.rules import derive
    span = [x for x in derive.spans("Across the chain that comes to 3,000 bars.") if x.value == 3000][0]
    inps = [SimpleNamespace(id="f_A", numbers=[12.0]), SimpleNamespace(id="f_B", numbers=[250.0])]
    got = prov._derive_span(span, inps, ops=("product",))
    assert got["op"] == "product" and got["inputs"] == ["f_A", "f_B"]
    assert got["working"] == "12 × 250 = 3000"


def test_placeholder_wording_in_a_part_is_sent_back():
    """Sai, 2026-12-03: no 'to be decided' text in a part; the leading assumption mark is a flag, not words."""
    from napkin.brief import checks
    whole = {"budget_and_scope": {"value": "Budget TBC; one film and social cut-downs", "basis": "assumption"},
             "insight": {"value": "To confirm: People want a treat without being told off for it.", "basis": "assumption"},
             "objectives.commercial": {"value": "Lift sales 15 percent by June 2027; the baseline is to be confirmed",
                                       "basis": "client"}}
    sent = {x["part"]: x["instruction"] for x in checks.revisions(whole)}
    assert "budget_and_scope" in sent and "'TBC'" in sent["budget_and_scope"]
    assert "objectives.commercial" in sent
    assert "insight" not in sent  # the leading mark alone is the assumption flag, not placeholder wording


def test_a_failed_whole_draft_is_written_part_by_part(tmp_path):
    m = planned_model({})
    m.overrides["explain_flags"] = _explain

    def broken(p):
        return "not json at all"
    m.overrides["draft_brief_whole"] = broken
    host = _run(tmp_path, m)
    assert len(notes(tmp_path, "draft_whole_failed")) == 1
    assert any(host.data.get(k) for k in STRATEGY)  # the field writers drafted the brief


def test_the_placeholder_check_catches_placeholders_and_leaves_plain_prose():
    from napkin.brief.checks import placeholder_in
    for t in ("Budget TBC.", "T.B.C.", "Target: [insert name]", "Sales up XX% by June", "to be finalised with the client",
              "the baseline is to be confirmed"):
        assert placeholder_in(t), t
    for t in ("they want to confirm their choice", "[B2B client segment]", "football", "pace to be set by users",
              "A flavour you really fancy is worth paying full price for."):
        assert placeholder_in(t) is None, t
