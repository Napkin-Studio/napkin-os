"""The Brief tool under stress (2026-12-24): each test is a finding of that run, with made-up clients. The planned flow
runs with the test fakes, driven over HTTP as the host drives it."""

import json

from napkin.brief import checks

from conftest import Server
from test_brief import Host, retrieval, run
from test_planned_brief import THIN, planned_model


def part(value, basis="client"):
    return {"value": value, "basis": basis, "cites": [], "builds_on_client": True, "why": "the client said so"}


def planned(tmp_path, model, **settings):
    return Server(tmp_path, model=model, retrieval=retrieval(),
                  settings_kw={"brief_flow": "planned", "runlog_dir": str(tmp_path / "runs"), **settings})


def drafting(parts, seen=None):
    """The planned fake model, whose first draft writes `parts` as given."""
    m = planned_model({} if seen is None else seen)
    base = m.overrides["draft_brief_whole"]
    m.overrides["draft_brief_whole"] = lambda p: {**base(p), **{k: v for k, v in parts.items() if k in p["parts"]}}
    return m


def notes(tmp_path, what):
    return [e for f in (tmp_path / "runs").rglob("*.jsonl") for e in map(json.loads, f.read_text().splitlines())
            if e.get("ev") == "note" and e.get("what") == what]


# ── F1: the tender filter is about the bidder's own obligations, never a word ────────────────────────────────────────
INSURER = ("Harbourlight sells home insurance in Ireland and wants more under-30 renters to buy contents cover this "
           "summer.\nBudget: EUR 200,000 for the Harbourlight home insurance launch, live 1 March 2027.")
TENDER = "Request for tenders: Tap Wise 2027, a water-saving campaign. Tenderers must submit through the portal."


def test_a_client_that_sells_insurance_or_sends_invoices_keeps_its_budget_and_legal_lines():
    kept = {
        "budget_and_scope": [
            "EUR 200,000 for the Harbourlight home insurance launch, live 1 March 2027.",
            "One 30-second TV film and six posters for Harbourlight car insurance. Budget EUR 200,000.",
            "A GDPR awareness campaign for small firms: radio and posters, EUR 90,000, live in May.",
            "Launch films for Ledgerly, the app that sends invoices for sole traders. EUR 60,000.",
            "Three 15-second social videos, six posters and a landing page for the insurance quote. Live on 1 April 2027."],
        "mandatories": [
            ["Car insurance prices quoted need the regulator's small print", "GDPR consent wording on every sign-up form",
             "Harbourlight logo on every asset"],
            ["Regulated by the Central Bank line under every payment terms claim", "Procurement teams are the secondary audience"],
            ["The insurance price shown must be the real starting price: from EUR 9 a month.",
             "The insurance disclaimer is required on every ad", "Ledgerly gets invoices paid within 3 days"]]}
    for key, values in kept.items():
        for value in values:
            whole = {key: part(value)}
            assert not checks.remove_tender_terms(whole, TENDER) and whole[key]["value"] == value, value
            assert "tender_terms" not in checks.facts(whole).get(key, {}), value


def test_the_bidders_own_obligations_are_still_tender_administration():
    admin = ["Tenderers must hold professional indemnity insurance of EUR 2m.", "Insurance cover of €2m is required.",
             "Evidence of insurance and a current tax clearance certificate.", "Invoices are due in 30 days.",
             "Payment terms are 30 days from receipt of a valid invoice.",
             "A signed conflict of interest declaration must accompany the tender submission.",
             "Tenders must be submitted as one PDF through the portal.", "The successful agency must comply with GDPR.",
             "The agency will sign a data processing agreement.", "Responses are subject to the Freedom of Information Act."]
    whole = {"mandatories": part(admin + ["Both logos on every asset"])}
    assert checks.tender_lines("\n".join(admin)) == admin
    assert checks.remove_tender_terms(whole, TENDER)
    assert whole["mandatories"]["value"] == ["Both logos on every asset"]


def test_the_tender_filter_leaves_a_brief_that_is_no_tender_alone():
    whole = {"budget_and_scope": part("Invoices are due in 30 days. Deliver a 30-second film.")}
    assert not checks.remove_tender_terms(whole, INSURER)
    assert whole["budget_and_scope"]["value"] == "Invoices are due in 30 days. Deliver a 30-second film."
    assert checks.remove_tender_terms(whole, TENDER) and whole["budget_and_scope"]["value"] == "Deliver a 30-second film."


def test_the_tender_filter_never_empties_a_part_that_had_content():
    whole = {"budget_and_scope": part("Invoices are due in 30 days."),
             "mandatories": part(["Insurance cover of €2m is required.", "Tax clearance certificate"])}
    assert not checks.remove_tender_terms(whole, TENDER)
    assert whole["budget_and_scope"]["value"] == "Invoices are due in 30 days."
    assert whole["mandatories"]["value"] == ["Insurance cover of €2m is required.", "Tax clearance certificate"]


def test_an_insurers_brief_ends_done_with_its_budget_and_mandatories_as_written(tmp_path):
    scope = "EUR 200,000 for the Harbourlight home insurance launch, live 1 March 2027."
    rules = ["Regulated by the Central Bank of Ireland line on every insurance ad", "Harbourlight logo on every asset"]
    s = planned(tmp_path, drafting({"budget_and_scope": part(scope), "mandatories": part(rules)}))
    try:
        host = Host()
        last = run(s, host, inp={"prompt": INSURER, "attachments": []})[-1]
    finally:
        s.stop()
    assert last["job"]["state"] == "done" and last["job"]["error"] is None
    assert host.data["budget_and_scope"] == scope and host.data["mandatories"] == rules
    # no change the job sent carried an emptied part over what was held
    assert all(c["data_patch"].get(k) for c in host.changes for k in ("budget_and_scope", "mandatories") if k in c["data_patch"])
    assert not notes(tmp_path, "tender_terms_omitted") and not notes(tmp_path, "parts_left_empty")
