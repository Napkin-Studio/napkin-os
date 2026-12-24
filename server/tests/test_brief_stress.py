"""The Brief tool under stress (2026-12-24): each test is a finding of that run, with made-up clients. The planned flow
runs with the test fakes, driven over HTTP as the host drives it."""

import base64
import hashlib
import json

import pytest

from napkin.brief import checks, intake, planned as planned_job
from napkin.brief.fields import ARRAY_KEYS
from napkin.model import ModelError

from conftest import Server
from test_brief import Host, check_change_rules, post, retrieval, run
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


# ── F3: fixed legal copy in the material, and a rewrite of another part ──────────────────────────────────────────────
LEGAL = "Representative example: 9.9% APR variable, total amount payable EUR 11,200."
HELD_COPY = "Client wording: “9.9% APR variable, total amount payable EUR 11,200.”"
REWRITTEN = "To confirm: Grow under-30 visits by a measured share this summer"


def test_fixed_copy_is_restored_only_into_a_mandatories_part_that_is_there():
    rewrite = {"objectives.commercial": part("Grow visits", "assumption")}
    assert checks.verbatim_held(rewrite, LEGAL) and list(rewrite) == ["objectives.commercial"], "a rewrite of another part gains no Mandatories"
    for nothing in ({"mandatories": None}, {}):
        checks.verbatim_held(nothing, LEGAL)
        assert not nothing.get("mandatories")
    ours = {"mandatories": part(["Show the cup in every shot"], "assumption")}
    checks.verbatim_held(ours, LEGAL)
    assert ours["mandatories"]["value"] == ["Show the cup in every shot", HELD_COPY]
    assert ours["mandatories"]["basis"] == "assumption", "the other items are still the agent's proposals"


def test_a_rewrite_of_another_part_lands_when_the_material_holds_legal_copy(tmp_path):
    rules = ["Show the Brewline cup in every shot", "No alcohol cues"]
    s = planned(tmp_path, drafting({"mandatories": part(rules)}))
    try:
        host = Host()
        last = run(s, host, inp={"prompt": THIN + "\n" + LEGAL, "attachments": []})[-1]
    finally:
        s.stop()
    assert last["job"]["state"] == "done"
    assert host.data["objectives"]["commercial"] == REWRITTEN, "the Review agent's rewrite is the saved part"
    assert host.data["mandatories"] == rules + [HELD_COPY]
    assert not notes(tmp_path, "revise_failed")
    assert [n["parts"] for n in notes(tmp_path, "revised")] == [["objectives.commercial"]], "Mandatories was not rewritten"


def test_legal_copy_is_carried_when_no_writer_gives_mandatories(tmp_path):
    s = planned(tmp_path, drafting({"mandatories": None}))
    try:
        host = Host()
        last = run(s, host, inp={"prompt": THIN + "\n" + LEGAL, "attachments": []})[-1]
    finally:
        s.stop()
    assert last["job"]["state"] == "done", last["job"]
    assert host.data["mandatories"] == [HELD_COPY]
    assert host.data["objectives"]["commercial"] == REWRITTEN and not notes(tmp_path, "revise_failed")
    wrote = next(d for d in host.chain if d.get("action") == "draft" and any(t.endswith("#mandatories") for t in d["targets"]))
    assert wrote["basis"] == "client" and set(wrote["cites"]) & set(host.data["materials"]), "it cites the material that holds the wording"
    check_change_rules(host)


def test_legal_copy_is_proposed_for_mandatories_a_person_holds(tmp_path):
    s = planned(tmp_path, drafting({"mandatories": None}))
    try:
        host = Host(data={"mandatories": ["Show the cup in every shot"]})
        replies = run(s, host, inp={"prompt": THIN + "\n" + LEGAL, "attachments": []})
    finally:
        s.stop()
    assert replies[-1]["job"]["state"] == "done", replies[-1]["job"]
    assert host.data["mandatories"] == ["Show the cup in every shot"], "a person's part is never written over"
    props = {p["field"]: p["value"] for p in replies[-1]["result"]["proposals"]}
    assert props["mandatories"] == ["Show the cup in every shot", HELD_COPY]
    assert host.data["objectives"]["commercial"] == REWRITTEN
    check_change_rules(host)


def test_legal_copy_survives_the_cap_on_rules_the_research_adds(tmp_path):
    """A Mandatories part that rests on research keeps its two strongest rules (planned._place). The client's fixed wording
    is not one of those rules: it stays, whatever the part rests on."""
    def rules(p):
        return {"value": ["Show the cup in every shot", "No alcohol cues", "Recycling mark on the lid"], "basis": "research",
                "cites": [p["facts"][0]["id"]], "builds_on_client": False, "why": "the market research"}
    m = planned_model({})
    base = m.overrides["draft_brief_whole"]
    m.overrides["draft_brief_whole"] = lambda p: {**base(p), **({"mandatories": rules(p)} if "mandatories" in p["parts"] else {})}
    s = planned(tmp_path, m)
    try:
        host = Host()
        run(s, host, inp={"prompt": THIN + "\n" + LEGAL, "attachments": []})
    finally:
        s.stop()
    wrote = next(d for d in host.chain if d.get("action") == "draft" and any(t.endswith("#mandatories") for t in d["targets"]))
    assert wrote["basis"] == "research", "the part still rests on what the agent said it rests on"
    assert host.data["mandatories"] == ["Show the cup in every shot", "No alcohol cues", HELD_COPY]


# ── F4: fixed copy is introduced by a label, never found in running prose ────────────────────────────────────────────
def test_ordinary_words_are_not_taken_for_fixed_copy():
    for prose in ("Fernhollow issued a profit warning in March and needs to rebuild trust with dealers.",
                  "Our early warning system for floods is the product we are launching in Cork.",
                  "The founder's memo is a must read for the team before the workshop on Tuesday.",
                  "Parents say, verbatim, that they do not trust the label on the tin.",
                  "The ads must run from 3 May to 30 June on radio.",
                  "The ads must run from 3 May to 30 June: radio first, then posters.",
                  "Profit warning: sales fell in March and footfall with them.",
                  "A representative example of our work is the Brewline summer launch.",
                  "Shoppers can repeat the old jingle word for word in every town."):
        assert checks.verbatim_required(prose) == [], prose


def test_a_label_that_introduces_fixed_wording_still_holds_it():
    line = "Loans are subject to approval."
    for source in (f"Representative example: {line}", f"Representative example - {line}", f"Warning: {line}",
                   f"- Health warning: {line}", f"Must read: {line}", f"Use this word for word: {line}",
                   f"Regulatory line, word for word: \"{line}\"", f"Say this verbatim: {line}",
                   f"This line must run on every ad: {line}", f"The disclaimer must read exactly as follows: “{line}”",
                   f"Every pack carries the warning: “{line}”", f"Use “{line}” word for word on every ad."):
        assert checks.verbatim_required(source) == [line], source
    assert checks.verbatim_required("Representative example 9.9% APR variable, total EUR 11,200.") == ["9.9% APR variable, total EUR 11,200."]
    # the wording after the label, not a name quoted before it
    assert checks.verbatim_required(f"The “Summer Saver” loan. Representative example: {line}") == [line]


def test_a_profit_warning_in_the_ask_adds_nothing_to_mandatories(tmp_path):
    rules = ["Show the Brewline cup in every shot", "No alcohol cues"]
    s = planned(tmp_path, drafting({"mandatories": part(rules)}))
    try:
        host = Host()
        run(s, host, inp={"prompt": THIN + "\nBrewline issued a profit warning in March and needs footfall back.", "attachments": []})
    finally:
        s.stop()
    assert host.data["mandatories"] == rules


# ── F2, F10: a file nobody could read ────────────────────────────────────────────────────────────────────────────────
def pdf_file(name, raw=b"%PDF-1.4 garbage \x00\xff\xfe truncated"):
    return {"name": name, "sha256": hashlib.sha256(raw + name.encode()).hexdigest(), "media_type": "application/pdf",
            "document": {"media_type": "application/pdf", "data": base64.b64encode(raw).decode()}}


def unreadable(m, how):
    """`m`, whose reading of a file fails as the service does on one it cannot open ("raise"), or reads nothing ("empty")."""
    def read(p):
        if how == "raise":
            raise ModelError("read_document: the model call failed (BadRequestError: Could not process PDF)", "invalid_request")
        return {"text": "", "pages": 0}
    m.overrides["read_document"] = read
    return m


def purposes(m):
    return {c[0] for c in m.calls}


def proposing(m):
    """`m`, whose draft proposes every part asked for and needs no research fact to do it."""
    m.overrides["draft_brief_whole"] = lambda p: {k: part([f"{k} item"] if k in ARRAY_KEYS else f"The {k} for Brewline", "assumption")
                                                  for k in p["parts"]}
    return m


@pytest.mark.parametrize("how", ["raise", "empty"])
def test_a_file_nobody_could_read_as_the_only_material_ends_before_the_plan(tmp_path, how):
    """Rule A (a thin ask) covers it: nothing readable, no part written, no fact held. The door refuses an unread file
    alone (400); a PDF that proves unreadable once the job reads it ends the same way, never as a brief from nothing."""
    m = unreadable(proposing(planned_model({})), how)
    s = planned(tmp_path, m)
    try:
        host = Host()
        last = run(s, host, inp={"attachments": [pdf_file("brief.pdf")]})[-1]
    finally:
        s.stop()
    job = last["job"]
    assert job["state"] == "cancelled" and job["reason"] == "needs_ask"
    assert job["error"]["type"] == "needs_ask" and job["error"]["message"].startswith("brief.pdf could not be read")
    assert last["result"]["summary"] == job["error"]["message"]
    assert purposes(m) <= {"read_document"}, "no plan, research, draft or review from nothing"
    assert host.changes == [] and host.data == {}, "nothing is written"
    assert len(notes(tmp_path, "needs_ask")) == 1


def test_a_brief_that_holds_parts_still_goes_on_without_an_extract_that_read_nothing(tmp_path):
    """No stage halts a brief: with parts to build on, an extract that could read nothing is a gap, as before."""
    s = planned(tmp_path, unreadable(proposing(planned_model({})), "raise"))
    try:
        host = Host(data={"background": "Brewline is an Irish coffee chain with forty cafés."})
        last = run(s, host, inp={"attachments": [pdf_file("brief.pdf")]})[-1]
    finally:
        s.stop()
    assert last["job"]["state"] == "done" and last["result"]["gaps"][0]["stage"] == "extract"
    assert "Went on without: extract" in last["result"]["summary"]
    assert last["result"]["summary"].endswith("brief.pdf could not be read, so the brief was written without it.")


def test_a_thin_ask_beside_a_file_nobody_could_read_names_the_file(tmp_path):
    s = planned(tmp_path, unreadable(planned_model({}), "raise"))
    try:
        host = Host()
        job = run(s, host, inp={"prompt": "Brewline", "attachments": [pdf_file("brief.pdf")]})[-1]["job"]
    finally:
        s.stop()
    assert job["state"] == "cancelled" and job["reason"] == "needs_ask"
    assert job["error"]["message"] == intake.NEEDS_ASK + " brief.pdf could not be read."
    assert host.data == {}


def test_a_file_nobody_could_read_beside_a_real_ask_still_drafts_and_the_summary_says_so(tmp_path):
    s = planned(tmp_path, unreadable(planned_model({}), "raise"))
    try:
        host = Host()
        last = run(s, host, inp={"prompt": THIN, "attachments": [pdf_file("client-brief.pdf")]})[-1]
    finally:
        s.stop()
    assert last["job"]["state"] == "done" and host.data.get("insight")
    assert last["result"]["summary"].endswith("client-brief.pdf could not be read, so the brief was written without it.")
    captured = next(d for d in host.chain if d.get("action") == "capture")
    assert "text layer was used" not in captured["reasoning"]["attention"], "it has no text layer"
    assert "client-brief.pdf could not be read as pages" in captured["reasoning"]["attention"]


# ── F9, F11: what the job says when it ends ──────────────────────────────────────────────────────────────────────────
def test_a_part_left_empty_by_a_service_that_answered_is_not_called_an_outage(tmp_path):
    s = planned(tmp_path, drafting({"insight": None}))  # the draft and the fill both leave the insight out
    try:
        host = Host()
        job = run(s, host, inp={"prompt": THIN, "attachments": []})[-1]["job"]
    finally:
        s.stop()
    assert job["state"] == "failed" and job["error"]["type"] == "incomplete"
    assert job["error"]["message"] == "The insight came back empty. What was written is kept. Run it again to fill it."
    assert host.data.get("audience") and not host.data.get("insight"), "what was written is kept"


def test_a_saved_brief_the_job_cannot_read_is_not_called_an_outage(tmp_path):
    s = planned(tmp_path, planned_model({}))
    try:
        host = Host(data={"capture": {"items": ["x"]}})  # not the shape the middleware writes
        job = run(s, host, inp={"prompt": THIN, "attachments": []})[-1]["job"]
    finally:
        s.stop()
    assert job["state"] == "failed" and job["error"] == {"type": "incomplete", "message": planned_job.FAULT}
    assert "did not answer" not in planned_job.FAULT and "again" in planned_job.FAULT


def test_a_brief_nobody_could_review_says_so_in_the_job_summary(tmp_path):
    m = planned_model({})
    m.overrides["review_brief"] = lambda p: "not json at all"
    s = planned(tmp_path, m)
    try:
        host = Host()
        last = run(s, host, inp={"prompt": THIN, "attachments": []})[-1]
    finally:
        s.stop()
    assert last["job"]["state"] == "done" and len(notes(tmp_path, "judge_failed_placed_unreviewed")) == 1
    assert last["result"]["summary"].startswith("Brief drafted: ")
    assert last["result"]["summary"].endswith("The review could not run, so the brief stands as drafted and has not been reviewed.")


# ── F12: a document nested deeper than can be copied is a bad request, not a fault ───────────────────────────────────
def test_a_document_nested_too_deeply_is_refused_with_a_400(tmp_path):
    deep = cur = {}
    for _ in range(900):
        cur["a"] = {}
        cur = cur["a"]
    s = planned(tmp_path, planned_model({}))
    try:
        clan = Host().clan()
        clan["data"]["odd"] = deep
        st, body = post(s, "draft_brief", {"prompt": THIN, "attachments": []}, clan)
    finally:
        s.stop()
    assert st == 400 and body["error"]["type"] == "invalid_input"
    assert "nested too deeply" in body["error"]["message"]
