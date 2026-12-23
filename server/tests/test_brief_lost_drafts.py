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


# A failed whole draft: test_brief_never_empty.py (WP02 replaced the field writers with three group drafts).


def test_the_placeholder_check_catches_placeholders_and_leaves_plain_prose():
    from napkin.brief.checks import placeholder_in
    for t in ("Budget TBC.", "T.B.C.", "Target: [insert name]", "Sales up XX% by June", "to be finalised with the client",
              "the baseline is to be confirmed", "Budget: client to supply.", "Spend is to supply", "We need to confirm the date",
              "Target to confirm once the baseline is in", "Reach is to be set once media is booked", "[blocker] no budget",
              "[important] audience size", "Budget is for the client to set", "Awaiting client sign-off", "Date to confirm",
              "Client to provide the logo", "Awaiting confirmation of the date", "To be supplied by the client",
              "The client will advise the final date", "Final figures to confirm", "Pending confirmation", "Not yet set",
              "£XX", "XX%", "Brand name: [insert brand name]"):
        assert placeholder_in(t), t
    for t in ("they want to confirm their choice", "[B2B client segment]", "football", "pace to be set by users",
              "A flavour you really fancy is worth paying full price for.", "They want to confirm their choice before buying",
              "Retailers to supply shelf space across 300 stores", "The team will confirm once live",
              "Supplying the shelves is the retailer's job", "The date has not yet been announced to the audience",
              "The client supplies the packaging", "Her job is to confirm the booking", "They need to confirm their choice"):
        assert placeholder_in(t) is None, t


def test_placeholder_scrub_preserves_assumption_mark_and_moves_trailing_ask():
    from napkin.brief.checks import scrub_placeholders
    whole = {"budget_and_scope": {"value": "To confirm: One launch film; client to supply budget split", "basis": "assumption"}}
    changed, questions, left = scrub_placeholders(whole, lambda key: "Budget and scope")
    assert changed == {"budget_and_scope": "To confirm: One launch film."}
    assert questions == ["Budget and scope: Client to supply budget split?"]
    assert left == []


def test_placeholder_scrub_leaves_uneditable_placeholder_for_planner():
    from napkin.brief.checks import scrub_placeholders
    whole = {"insight": {"value": "To confirm: Client to supply a new audience truth.", "basis": "assumption"}}
    changed, questions, left = scrub_placeholders(whole)
    assert changed == {"insight": "To confirm: a new audience truth."}
    assert questions == ["insight: Client to supply a new audience truth?"]
    assert left == []


def test_placeholder_scrub_only_removes_a_matched_parenthetical_around_the_hit():
    from napkin.brief.checks import scrub_placeholders
    whole = {
        "insight": {"value": "An audience (which shops weekly) wants a better routine; the date to confirm) matters.", "basis": "assumption"},
        "audience": {"value": "A clear audience (client to supply the segment).", "basis": "assumption"},
    }
    changed, questions, left = scrub_placeholders(whole)
    assert changed["audience"] == "A clear audience."
    assert "to confirm" not in changed["insight"]
    assert questions[-1] == "audience: Client to supply the segment?"
    assert left == []


def test_placeholder_phrase_scan_over_stored_fixture_briefs():
    import gzip
    import json
    from pathlib import Path
    from napkin.brief.checks import placeholder_in

    fixtures = Path(__file__).parent / "fixtures"
    paths = sorted(fixtures.glob("*_brief.json.gz"))
    assert paths, "the stored brief fixture scan should not silently have no briefs"
    scanned = 0
    for path in paths:
        brief = json.loads(gzip.decompress(path.read_bytes()))["data"]
        # Source material can quote a client's TBC verbatim. Scan authored part
        # text, excluding its explicit leading assumption flag.
        for key in ("insight", "audience", "job", "single_minded_proposition", "budget_and_scope", "mandatories"):
            value = brief.get(key)
            values = value if isinstance(value, list) else [value]
            for text in values:
                if isinstance(text, str):
                    hit = placeholder_in(text)
                    scanned += 1
                    if hit:
                        # The UAT4 budget has an embedded mark after its first
                        # sentence; retain it as an explicit known fixture case.
                        marked = re.match(r"^\s*To confirm:", text, flags=re.I) or (
                            key == "budget_and_scope" and re.search(r"\.\s*To confirm:", text, flags=re.I)
                        )
                        assert marked, (
                            f"{path.name}:{key}: unmarked stored fixture placeholder {hit!r}"
                        )
    assert scanned > 0


def test_model_voice_is_measured_but_plain_brief_language_is_not():
    from napkin.brief.checks import model_voice, revisions
    assert model_voice("We infer that the audience wants more choice.") == "We infer that"
    assert model_voice("We propose a summer launch.") == "We propose"
    assert model_voice("This brief is written to align the team.") == "This brief is written to"
    assert model_voice("The audience want to confirm their choice.") is None
    sent = revisions({"insight": {"value": "We infer that people want more choice."}})
    assert len(sent) == 1 and "say it as the brief, not as the writer" in sent[0]["instruction"]


import pytest as _pytest


@_pytest.mark.parametrize("text", [
    "Budget is for the client to set.", "The client to supply the figure.", "Client to provide the date.",
    "Brand to confirm the split.", "Client to advise on timing.", "We need to confirm the budget.",
    "Target to confirm.", "Budget to confirm once signed off.", "Awaiting client sign-off.",
    "Awaiting confirmation of the date.", "Date TBA.", "Figure TBC.", "Split TBD.",
    "Client will advise the number.", "The sum is for the client to decide.",
])
def test_each_placeholder_phrase_is_found(text):
    from napkin.brief.checks import placeholder_in
    assert placeholder_in(text)


@_pytest.mark.parametrize("text", [
    "They want to confirm their choice before buying.", "Shoppers confirm their order at checkout.",
    "The audience will confirm it themselves.", "Awaiting delivery is the main frustration.",
    "A tabard is traditional.",
])
def test_placeholder_false_positives_are_not_found(text):
    from napkin.brief.checks import placeholder_in
    assert placeholder_in(text) is None


def test_scrub_removes_mid_text_to_confirm_in_lists_and_clauses():
    from napkin.brief.checks import placeholder_in, scrub_placeholders
    whole = {
        "budget_and_scope": {"value": [
            "To confirm: Budget is €90k working media, production separate (Dara to confirm the production number)",
            "Must use the new pack (to confirm)"]},
        "measurement": {"value": [
            "Attribution: compare areas with heavier and lighter radio; to confirm, not budgeted.",
            "Before and after: survey at the first stop; to confirm, not budgeted; the baseline is a client question.",
            "Brand lift: pulse survey, to confirm the sample size."]},
    }
    changed, questions, left = scrub_placeholders(whole)
    assert not left
    for k, v in changed.items():
        for item in v:
            assert placeholder_in(item.removeprefix("To confirm: ")) is None, item
    assert changed["budget_and_scope"][0].startswith("To confirm: ")
    assert "Before and after: survey at the first stop; the baseline is a client question." in changed["measurement"]
    assert questions
