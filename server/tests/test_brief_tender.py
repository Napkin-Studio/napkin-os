"""The Brief tool's tender switch (features/brief-tender-switch): a brief made from a tender keeps every bid fact, in
the tender's own words, built by code from the capture. The tender, its buyer and its campaign are made up. The jobs run
with the test fakes, driven over HTTP as the host drives them."""

import json

import jsonschema

from napkin.brief import capture as cap_stage, checks, tender
from napkin.brief.capture import Material, cap_id

from conftest import Server
from fakes import brief_responder
from test_brief import BRIEF_SCHEMA, DOC, Host, post, retrieval, run
from test_brief_stress import drafting, notes, part, planned
from test_planned_brief import THIN

# A made-up request for tenders. Every line the stress test of 24 Dec 2026 found missing from the brief is here.
RFT = """REQUEST FOR TENDER (RFT)
Ballyrowan Regional Water Trust
RFT reference: BRWT-2027-014
Title: Provision of Creative Advertising and Public Awareness Campaign Services, "Tap Wise 2027"

1. INTRODUCTION
Ballyrowan Regional Water Trust ("the Trust") supplies drinking water to 310,000 households. The Trust invites tenders from creative agencies for a public awareness campaign on household water saving, "Tap Wise 2027". This is an open procedure under the public procurement regulations.

3. THE REQUIREMENT
The successful tenderer will develop a campaign idea and deliver one 30-second film, three 20-second radio advertisements and out-of-home posters. The campaign must launch on Monday 3 May 2027, ahead of the summer demand peak.
Target audience: householders aged 35 to 64 with gardens.
Objectives:
- Raise prompted campaign awareness from 31% to 50% by October 2027.
Mandatory requirements for the creative work: the Trust's logo must appear on every asset; the campaign must not shame or blame householders.

4. CONTRACT TERM AND VALUE
The contract will run for an initial term of 24 months from the date of award, with an option for the Trust to extend by up to a further 12 months (maximum 36 months in total).
The maximum budget for the initial term is EUR 480,000 excluding VAT, inclusive of all agency fees, production and expenses. Media buying is NOT included and is contracted separately. Tenders that exceed the budget ceiling of EUR 480,000 excluding VAT will be rejected.

5. KEY DATES
- Deadline for clarification questions: 17:00 on Monday 8 February 2027. Questions must be submitted through the tender portal messaging facility only.
- Deadline for receipt of tenders: 12:00 noon on Friday 19 February 2027. Late tenders will not be accepted under any circumstances.
- Presentations by shortlisted tenderers (up to three): Tuesday 9 March 2027, at the Trust's offices in Ballyrowan.
- Anticipated contract award: Monday 22 March 2027, following a 14-day standstill period.

6. SELECTION CRITERIA (PASS / FAIL)
Tenderers must meet all of the following to be considered:
6.1 Minimum turnover: an annual turnover of not less than EUR 750,000 in each of the last three financial years.
6.2 Insurance: Employer's Liability of EUR 13 million; Public Liability of EUR 6.5 million; Professional Indemnity of EUR 2 million. Confirmation that cover will be in place at contract award is acceptable.
6.3 Experience: two case studies of public awareness or behaviour change campaigns delivered in the last three years, each with a contract value of at least EUR 150,000.

7. MANDATORY DOCUMENTS
The following must be submitted with the tender. Failure to supply any of them will result in exclusion:
(a) a current Tax Clearance Certificate, or a Tax Clearance Access Number and tax reference number;
(b) a completed European Single Procurement Document (ESPD);
(c) a signed Declaration as to Personal Circumstances of Tenderer;
(d) a signed Tenderer's Statement and Declaration of Bona Fides;
(e) evidence of the insurance levels at 6.2, or a letter from a broker confirming they will be obtained;
(f) the completed Pricing Schedule (Appendix C).

8. AWARD CRITERIA
The contract will be awarded to the most economically advantageous tender, on the following criteria and weightings:
QUALITY: 60% (600 marks)
  8.1 Creative approach and campaign idea: 25% (250 marks)
  8.2 Strategy, insight and understanding of the audience: 15% (150 marks)
  8.3 Proposed team and resourcing: 10% (100 marks)
  8.4 Project management, delivery plan and evaluation: 10% (100 marks)
COST: 40% (400 marks)
  Scored as (lowest tendered price / tenderer's price) x 400.
Pass mark: tenderers must score at least 60% of the marks available under EACH quality sub-criterion (8.1 to 8.4). A tender that falls below the pass mark on any quality sub-criterion will be eliminated and its cost will not be scored.

9. FORMAT OF RESPONSE
The quality response must not exceed 20 A4 pages, in a font no smaller than 11 point. CVs (maximum 2 pages each) and the mandatory documents at section 7 are excluded from the page limit. Tenders must be submitted electronically through the tender portal in PDF format; tenders by email or post will not be accepted. Tenders must remain valid for 90 days from the tender deadline.

10. CONTACT
All communication must go through the tender portal. Canvassing any employee of the Trust will result in disqualification. The Trust's evaluation panel is chaired by the Head of Communications."""

# What a capture of it reads: (Loop-1 key, the kind of bid fact or None, the quote as the capture gave it). Some quotes
# start or stop mid-sentence, as a model's do.
FACTS = [
    ("background_context", "reference", "RFT reference: BRWT-2027-014"),
    ("background_context", None, "supplies drinking water to 310,000 households"),
    ("constraints", "procedure", "This is an open procedure under the public procurement regulations."),
    ("deliverables", None, "one 30-second film, three 20-second radio advertisements and out-of-home posters"),
    ("timeline", None, "The campaign must launch on Monday 3 May 2027, ahead of the summer demand peak."),
    ("target_audience", None, "householders aged 35 to 64 with gardens"),
    ("objective", None, "Raise prompted campaign awareness from 31% to 50% by October 2027."),
    ("mandatories", None, "the Trust's logo must appear on every asset"),
    ("mandatories", None, "the campaign must not shame or blame householders"),
    ("timeline", "term", "The contract will run for an initial term of 24 months from the date of award"),
    ("budget", "value", "EUR 480,000 excluding VAT, inclusive of all agency fees"),
    ("budget", "excluded", "Media buying is NOT included and is contracted separately."),
    ("budget", "value", "Tenders that exceed the budget ceiling of EUR 480,000 excluding VAT will be rejected."),
    ("timeline", "clarification_deadline", "Deadline for clarification questions: 17:00 on Monday 8 February 2027."),
    ("constraints", "how_to_send", "Questions must be submitted through the tender portal messaging facility only."),
    ("timeline", "submission_deadline", "Deadline for receipt of tenders: 12:00 noon on Friday 19 February 2027."),
    ("timeline", "presentation", "Presentations by shortlisted tenderers (up to three): Tuesday 9 March 2027"),
    ("timeline", "award", "Anticipated contract award: Monday 22 March 2027, following a 14-day standstill period."),
    ("constraints", "requirement", "Tenderers must meet all of the following to be considered:"),
    ("constraints", "turnover", "6.1 Minimum turnover: an annual turnover of not less than EUR 750,000 in each of the last three financial years."),
    ("constraints", "insurance", "6.2 Insurance: Employer's Liability of EUR 13 million; Public Liability of EUR 6.5 million; Professional Indemnity of EUR 2 million."),
    ("constraints", "experience", "two case studies of public awareness or behaviour change campaigns delivered in the last three years, each with a contract value of at least EUR 150,000"),
    ("constraints", "document", "The following must be submitted with the tender."),
    ("constraints", "document", "(a) a current Tax Clearance Certificate, or a Tax Clearance Access Number and tax reference number;"),
    ("constraints", "document", "(b) a completed European Single Procurement Document (ESPD);"),
    ("constraints", "document", "(c) a signed Declaration as to Personal Circumstances of Tenderer;"),
    ("constraints", "document", "(d) a signed Tenderer's Statement and Declaration of Bona Fides;"),
    ("constraints", "document", "(e) evidence of the insurance levels at 6.2, or a letter from a broker confirming they will be obtained;"),
    ("constraints", "document", "(f) the completed Pricing Schedule (Appendix C)."),
    ("evaluation_criteria", "criterion", "The contract will be awarded to the most economically advantageous tender, on the following criteria and weightings:"),
    ("evaluation_criteria", "criterion", "QUALITY: 60% (600 marks)"),
    ("evaluation_criteria", "criterion", "8.1 Creative approach and campaign idea: 25% (250 marks)"),
    ("evaluation_criteria", "criterion", "8.2 Strategy, insight and understanding of the audience: 15% (150 marks)"),
    ("evaluation_criteria", "criterion", "8.3 Proposed team and resourcing: 10% (100 marks)"),
    ("evaluation_criteria", "criterion", "8.4 Project management, delivery plan and evaluation: 10% (100 marks)"),
    ("evaluation_criteria", "criterion", "COST: 40% (400 marks)"),
    ("evaluation_criteria", "price_formula", "Scored as (lowest tendered price / tenderer's price) x 400."),
    ("evaluation_criteria", "pass_mark", "Pass mark: tenderers must score at least 60% of the marks available under EACH quality sub-criterion (8.1 to 8.4)."),
    ("constraints", "format_limit", "The quality response must not exceed 20 A4 pages, in a font no smaller than 11 point."),
    ("constraints", "format_limit", "CVs (maximum 2 pages each) and the mandatory documents at section 7 are excluded from the page limit."),
    ("constraints", "how_to_send", "Tenders must be submitted electronically through the tender portal in PDF format; tenders by email or post will not be accepted."),
    ("constraints", "validity", "Tenders must remain valid for 90 days from the tender deadline."),
    ("constraints", "contact", "Canvassing any employee of the Trust will result in disqualification."),
    ("decision_makers", "panel", "The Trust's evaluation panel is chaired by the Head of Communications."),
]
# the group each bid fact belongs in, and words its row must hold exactly as the tender wrote them
EXPECTED = {
    "marking": ["QUALITY: 60% (600 marks)", "8.1 Creative approach and campaign idea: 25% (250 marks)",
                "8.2 Strategy, insight and understanding of the audience: 15% (150 marks)",
                "8.3 Proposed team and resourcing: 10% (100 marks)",
                "8.4 Project management, delivery plan and evaluation: 10% (100 marks)", "COST: 40% (400 marks)",
                "Scored as (lowest tendered price / tenderer's price) x 400.",
                "tenderers must score at least 60% of the marks available under EACH quality sub-criterion",
                "must not exceed 20 A4 pages, in a font no smaller than 11 point", "CVs (maximum 2 pages each)",
                "evaluation panel is chaired by the Head of Communications"],
    "pass_fail": ["annual turnover of not less than EUR 750,000 in each of the last three financial years",
                  "Employer's Liability of EUR 13 million", "Public Liability of EUR 6.5 million",
                  "Professional Indemnity of EUR 2 million", "two case studies", "at least EUR 150,000",
                  "Tax Clearance Certificate", "European Single Procurement Document (ESPD)",
                  "Declaration as to Personal Circumstances of Tenderer", "Statement and Declaration of Bona Fides",
                  "evidence of the insurance levels at 6.2", "Pricing Schedule (Appendix C)"],
    "dates": ["Deadline for clarification questions: 17:00 on Monday 8 February 2027.",
              "Deadline for receipt of tenders: 12:00 noon on Friday 19 February 2027.",
              "Tuesday 9 March 2027, at the Trust's offices in Ballyrowan",
              "Monday 22 March 2027, following a 14-day standstill period"],
    "contract": ["The maximum budget for the initial term is EUR 480,000 excluding VAT, inclusive of all agency fees, "
                 "production and expenses.",
                 "Tenders that exceed the budget ceiling of EUR 480,000 excluding VAT will be rejected.",
                 "initial term of 24 months from the date of award", "extend by up to a further 12 months (maximum 36 months in total)",
                 "Media buying is NOT included and is contracted separately.", "open procedure",
                 "RFT reference: BRWT-2027-014"],
    "submit": ["submitted electronically through the tender portal in PDF format; tenders by email or post will not be accepted",
               "Tenders must remain valid for 90 days from the tender deadline.",
               "Canvassing any employee of the Trust will result in disqualification."],
}
MID = "mat_" + "ab" * 8


def captured(text=RFT, facts=FACTS, tagged=True):
    """(items, tags, materials) as run_capture leaves them for `text`."""
    items, tags = {}, {}
    for key, kind, quote in facts:
        assert quote in text, quote
        cid = cap_id(key, quote, MID)
        items[cid] = {"key": key, "value": quote, "status": "fact", "quote": quote, "material_id": MID}
        if tagged and kind:
            tags[cid] = kind
    return items, tags, [Material(MID, "prompt", "prompt", "ab" * 32, text=text)]


def words(groups, gid):
    return [r["words"] for g in groups if g["id"] == gid for r in g["rows"]]


def assert_all_kept(groups, text=RFT):
    for gid, snippets in EXPECTED.items():
        got = "\n".join(words(groups, gid))
        for snip in snippets:
            assert snip in got, f"{gid}: {snip!r} is not a row"
    for g in groups:
        for r in g["rows"]:
            assert r["words"] in text, "a row is the tender's own text"
            assert r["label"] == tender.KINDS[r["kind"]]["label"] and tender.KINDS[r["kind"]]["group"] == g["id"]


# ── the switch ───────────────────────────────────────────────────────────────────────────────────────────────────────
def test_the_switch_is_the_persons_first_then_the_materials():
    assert tender.switch(True, None, THIN) == (True, "person")
    assert tender.switch(False, None, RFT) == (False, "person")
    assert tender.switch(None, {"on": False, "set_by": "person"}, RFT) == (False, "person"), "a stored choice stands"
    assert tender.switch(None, {"on": True, "set_by": "person"}, THIN) == (True, "person")
    assert tender.switch(None, {"on": True, "set_by": "material"}, THIN) == (False, "material"), "the material decides again"
    assert tender.switch(None, None, RFT) == (True, "material")
    assert tender.switch(None, None, THIN) == (False, "material")
    assert checks.reads_as_tender(RFT) and not checks.reads_as_tender(THIN) and not checks.reads_as_tender(None)


# ── the rows ─────────────────────────────────────────────────────────────────────────────────────────────────────────
def test_every_bid_fact_is_a_row_in_the_tenders_own_words():
    items, tags, mats = captured()
    groups = tender.build(items, tags, mats)
    assert [g["id"] for g in groups] == ["marking", "pass_fail", "dates", "contract", "submit"]
    assert [g["label"] for g in groups] == ["How we get marked", "Pass or fail", "Key dates", "The contract", "How to submit"]
    assert_all_kept(groups)
    for g in groups:
        assert not g["missing"], "this tender states everything a bid needs"
        for r in g["rows"]:
            assert items[r["cap"]]["quote"] in r["words"] and r["material_id"] == MID, "cited to its capture item"
    # the campaign's own content is the creative brief's, not the tender part's
    everything = "\n".join(r["words"] for g in groups for r in g["rows"])
    for creative in ("310,000 households", "30-second film", "aged 35 to 64", "from 31% to 50%", "logo must appear", "shame or blame"):
        assert creative not in everything, creative


def test_a_quote_cut_mid_sentence_is_carried_to_the_whole_sentence():
    whole = "The maximum budget for the initial term is EUR 480,000 excluding VAT, inclusive of all agency fees, production and expenses."
    assert tender.words_of(RFT, "EUR 480,000 excluding VAT, inclusive of all agency fees") == whole
    assert tender.words_of(RFT, "Deadline for receipt of tenders: 12:00 noon on Friday 19 February 2027.") == \
        "Deadline for receipt of tenders: 12:00 noon on Friday 19 February 2027.", "a list mark is not the tender's words"
    assert tender.words_of(RFT, "Public Liability of EUR 6.5 million").startswith("6.2 Insurance: Employer's Liability of EUR 13 million")
    assert tender.words_of(RFT, "words that are not there") is None
    long = "Fees: " + "the agency's fees for every stage of the work, " * 12 + "are capped at EUR 90,000."
    assert tender.words_of(long, "are capped at EUR 90,000.") == "are capped at EUR 90,000.", "past the limit, the quote itself"


def test_an_untagged_capture_is_sorted_by_rule_and_by_key():
    """The capture's tag is a help, not a need: without one (an older capture, a model that left it out) every bid fact
    is still a row in its group."""
    items, tags, mats = captured(tagged=False)
    assert not tags
    groups = tender.build(items, tags, mats)
    assert_all_kept(groups)
    kinds = {r["words"]: r["kind"] for g in groups for r in g["rows"]}
    assert kinds["QUALITY: 60% (600 marks)"] == "criterion" and kinds["RFT reference: BRWT-2027-014"] == "reference"
    assert kinds["Scored as (lowest tendered price / tenderer's price) x 400."] == "price_formula"
    assert kinds["Tenders must remain valid for 90 days from the tender deadline."] == "validity"
    assert kinds["The campaign must launch on Monday 3 May 2027, ahead of the summer demand peak."] == "date", "a date is always kept"
    assert not any(g["missing"] for g in groups)
    everything = "\n".join(kinds)
    for creative in ("310,000 households", "30-second film", "aged 35 to 64", "from 31% to 50%", "logo must appear", "shame or blame"):
        assert creative not in everything, creative


def test_a_tag_gives_way_only_to_a_two_signal_rule_its_own_rule_does_not_answer():
    def kind(key, tag, quote):
        return tender.kind_of({"key": key, "value": quote, "status": "fact", "quote": quote, "material_id": MID}, tag)
    award = "The contract will be awarded to the most economically advantageous tender, on the following criteria and weightings:"
    assert kind("evaluation_criteria", "how_to_send", award) == "criterion", "the real run's mistake"
    # a tag with no rule of its own stands, and so does one its own rule answers
    over = "Tenders that exceed the budget ceiling of EUR 480,000 excluding VAT will be rejected."
    assert kind("budget", "requirement", over) == "requirement" and kind("budget", "value", over) == "value"
    assert kind("constraints", "insurance", "Confirmation that cover will be in place at contract award is acceptable.") == "insurance"
    assert kind("constraints", "contact", "Questions must be submitted through the tender portal messaging facility only.") == "contact"
    assert kind("evaluation_criteria", "criterion", "A minimum score of 50% applies to quality.") == "criterion", "one signal is not enough"


def test_an_inference_or_an_unquoted_item_is_never_a_row():
    items, tags, mats = captured()
    guess = cap_id("budget", "Probably EUR 500,000", MID)
    items[guess] = {"key": "budget", "value": "Probably EUR 500,000", "status": "assumption", "material_id": MID}
    tags[guess] = "value"
    assert guess not in [r["cap"] for g in tender.build(items, tags, mats) for r in g["rows"]]


# ── nothing silently missing ─────────────────────────────────────────────────────────────────────────────────────────
SPARSE = ("Invitation to tender: Tap Wise 2027, a water-saving campaign for Ballyrowan Regional Water Trust.\n"
          "Tenders will be marked on quality (70%) and price (30%).\n"
          "The budget is EUR 200,000.\n"
          "A minimum score of 50% applies to quality.")
SPARSE_FACTS = [("evaluation_criteria", "criterion", "Tenders will be marked on quality (70%) and price (30%)."),
                ("budget", "value", "The budget is EUR 200,000."),
                ("evaluation_criteria", "criterion", "A minimum score of 50% applies to quality.")]  # tagged wrongly


def test_a_fact_the_tender_does_not_state_is_a_question_for_the_buyer():
    groups = tender.build(*captured(SPARSE, SPARSE_FACTS))
    by = {g["id"]: g for g in groups}
    assert by["pass_fail"]["rows"] == [] and by["dates"]["rows"] == [] and by["submit"]["rows"] == []
    missing = {m["kind"] for g in groups for m in g["missing"]}
    assert missing == {"price_formula", "format_limit", "pass_fail", "clarification_deadline", "submission_deadline",
                       "value_vat", "value_media", "term", "how_to_send"}
    assert "pass_mark" not in missing, "stated, though the capture tagged it as a criterion"
    assert "criterion" not in missing and "value" not in missing
    asked = tender.asks(groups)
    assert asked[0].startswith("What is the deadline, date and time, for sending the tender?"), "in the order of need"
    assert asked[1] == "Does the budget include VAT? — Not stated in the tender: ask the buyer."
    assert len(asked) == len(missing) and all(" — Not stated in the tender: ask the buyer." in q for q in asked)
    # a tender that states what a value covers is not asked
    full = tender.build(*captured())
    assert tender.asks(full) == []


def test_buyer_questions_are_asked_once_and_capped():
    asked = tender.asks(tender.build(*captured(SPARSE, SPARSE_FACTS)))
    have = ["What is the launch budget, does it include VAT, and does media sit inside it?", "Who signs off the work?"]
    out = tender.with_asks(have, asked)
    assert out[:2] == have and len(out) == 2 + tender.MAX_ASKS
    assert not any(q.startswith(("Does the budget include VAT?", "Does the budget include media spend?")) for q in out), \
        "already asked by the agents"
    assert out[2].startswith("What is the deadline") and tender.with_asks(out, asked, maximum=0) == out
    answered = ["What is the deadline for sending the tender? — Answer: noon on 19 February."]
    assert not any(q.startswith("What is the deadline, date and time") for q in tender.with_asks(answered, asked))


# ── Budget & scope says what the figure covers ───────────────────────────────────────────────────────────────────────
VALUE = "The maximum budget for the initial term is EUR 480,000 excluding VAT, inclusive of all agency fees, production and expenses."


def test_budget_and_scope_keeps_what_a_stated_value_covers():
    groups = tender.build(*captured())
    value_cap = next(r["cap"] for r in tender.value_rows(groups))
    assert [r["words"] for r in tender.value_rows(groups)] == [VALUE], "a rule about tenders is not the budget"
    bare = {"value": "Maximum EUR 480,000 excluding VAT; media bought separately", "basis": "client", "cites": [], "claims": []}
    assert tender.keep_value_words(bare, groups) == [value_cap]
    assert bare["value"] == f"Maximum EUR 480,000 excluding VAT; media bought separately. The tender says: “{VALUE}”"
    assert bare["cites"] == [value_cap]
    assert bare["claims"] == [{"text": f"The tender says: “{VALUE}”", "kind": "client", "cites": [value_cap], "by": "code"}]
    assert tender.keep_value_words(bare, groups) == [], "once"
    says = {"value": "One film and posters. " + VALUE, "basis": "client", "cites": [], "claims": []}
    assert tender.keep_value_words(says, groups) == [] and says["value"].count("480,000") == 1, "it already says it"
    for nothing in ({"value": ""}, {"value": None}, None):
        assert tender.keep_value_words(nothing, groups) == []


# ── the job ──────────────────────────────────────────────────────────────────────────────────────────────────────────
def reading(facts=FACTS, parts=None, seen=None, tagged=True):
    """The planned fake model, whose capture reads `facts` out of the material (those whose quote is there), tagging
    each as a tender capture does when it is asked to."""
    m = drafting(parts or {}, seen)

    def capture(p):
        asked = "This material is a TENDER" in sent(capture_calls(m)[-1])
        items = []
        for mat in p["materials"]:
            for key, kind, quote in facts:
                if quote in mat["text"]:
                    it = {"key": key, "value": quote, "status": "fact", "quote": quote, "material_id": mat["material_id"],
                          "objective_type": "commercial" if key == "objective" else None}
                    if asked and tagged:
                        it["tender"] = kind
                    items.append(it)
        if not items:  # not this tender: the test fake's own reading of a brief
            return brief_responder(m, "capture")(p)
        mid = p["materials"][0]["material_id"]
        return {"items": items, "how_to_win": [], "open_questions": [],
                "client": {"value": "Ballyrowan Regional Water Trust", "quote": "Ballyrowan Regional Water Trust", "material_id": mid},
                "project_name": None}

    m.overrides["capture"] = capture
    return m


def capture_calls(model):
    return [kw for purpose, _, kw in model.calls if purpose == "capture"]


def sent(kw) -> str:
    return json.dumps(kw, default=str)


def go(tmp_path, model, inp, host=None):
    s = planned(tmp_path, model)
    try:
        host = host or Host()
        return host, run(s, host, inp=inp)[-1]
    finally:
        s.stop()


def test_a_tender_brief_keeps_every_bid_fact_and_says_where(tmp_path):
    seen = {}
    scope = "One film, three radio ads and posters, live 3 May 2027. Maximum EUR 480,000 excluding VAT; media bought separately."
    rules = ["The Trust's logo on every asset", "Never shame or blame householders",
             "Tenderers must hold professional indemnity insurance of EUR 2 million."]
    model = reading(parts={"budget_and_scope": part(scope), "mandatories": part(rules)}, seen=seen)
    host, last = go(tmp_path, model, {"prompt": RFT, "attachments": []})
    assert last["job"]["state"] == "done", last
    t = host.data["tender"]
    assert t["on"] is True and t["set_by"] == "material" and t["partial"] is False
    assert_all_kept(t["groups"])
    assert all(r["cap"] in host.data["capture"]["items"] and r["material_id"] in host.data["materials"]
               for g in t["groups"] for r in g["rows"]), "every row cites a capture item the brief holds"
    assert all("tender" not in i for i in host.data["capture"]["items"].values()), "the tag is not stored in the capture"
    jsonschema.Draft7Validator(BRIEF_SCHEMA).validate(host.data)
    # the capture was told it reads a tender, with room for a tender's answer
    call = capture_calls(model)[0]
    assert "This material is a TENDER" in sent(call) and call["max_tokens"] == tender.CAPTURE_MAX_TOKENS
    # one decision wrote the part, and what it cites is in the brief
    d = [d for d in host.chain if f"{DOC}#tender" in d["targets"]]
    assert len(d) == 1 and d[0]["action"] == "tender" and d[0]["agent"].endswith("/extract")
    assert "Bid rules are kept in the tender part" in d[0]["reasoning"]["attention"]
    assert "turn it off if this is not a tender" in d[0]["reasoning"]["attention"]
    for c in d[0]["cites"]:
        assert c in host.data["capture"]["items"] or c in host.data["materials"], c
    # the creative brief stays a creative brief: bidder administration out, the figure's cover kept
    assert host.data["mandatories"] == rules[:2]
    assert host.data["budget_and_scope"] == f"{scope} The tender says: “{VALUE}”"
    wrote = next(d for d in host.chain if d.get("action") == "draft" and f"{DOC}#budget_and_scope" in d["targets"])
    claim = next(c for c in wrote["claims"] if c["text"].startswith("The tender says"))
    assert claim["kind"] == "client" and claim["cites"][0] in wrote["cites"] and claim["cites"][0] in host.data["capture"]["items"]
    assert notes(tmp_path, "tender_value_kept")
    assert notes(tmp_path, "tender")[0]["rows"] == tender.counts(tender.build(*captured()))[0] == 38
    assert "It is a tender:" in last["result"]["summary"] and "kept in the tender part" in last["result"]["summary"]
    assert not any("Not stated in the tender" in q for q in host.data["open_questions"]), "it states everything"
    # the plan, the draft and the review were not told to do anything new
    assert "TENDER" not in json.dumps(seen["draft"].get("parts"))


def test_a_brief_that_is_no_tender_is_written_as_before(tmp_path):
    model = reading()
    host, last = go(tmp_path, model, {"prompt": THIN, "attachments": []})
    assert last["job"]["state"] == "done"
    assert "tender" not in host.data and not any(f"{DOC}#tender" in d["targets"] for d in host.chain)
    call = capture_calls(model)[0]
    assert call["max_tokens"] == 12000 and "TENDER" not in sent(call) and '"tender"' not in sent(call)
    assert "tender" not in last["result"]["summary"].lower()
    assert not notes(tmp_path, "tender") and not notes(tmp_path, "tender_asks")


def test_the_capture_call_changes_only_when_the_switch_is_on():
    asked = []

    class View:
        class model:  # noqa: N801 - the one call run_capture makes
            @staticmethod
            def structured(purpose, system, payload, schema, max_tokens=None):
                asked.append((purpose, system, schema, max_tokens))
                return {"items": [], "how_to_win": [], "open_questions": [], "client": None, "project_name": None}

    mats = [Material(MID, "prompt", "prompt", "ab" * 32, text=RFT)]
    assert cap_stage.run_capture(View, mats)["tags"] == {}
    assert asked[-1] == ("capture", cap_stage.EXTRACTION_SYSTEM, cap_stage.CAPTURE_SCHEMA, 12000)
    cap_stage.run_capture(View, mats, tender=tender.CAPTURE)
    purpose, system, schema, room = asked[-1]
    assert purpose == "capture" and system == cap_stage.EXTRACTION_SYSTEM + tender.NOTE and room == 24000
    item = schema["properties"]["items"]["items"]
    assert item["properties"]["tender"]["anyOf"][0]["enum"] == list(tender.KINDS) and "tender" not in item["required"]
    assert "tender" not in cap_stage.CAPTURE_SCHEMA["properties"]["items"]["items"]["properties"], "the shared schema is untouched"


def test_a_person_turns_the_switch_off_and_it_stays_off(tmp_path):
    model = reading()
    host, last = go(tmp_path, model, {"prompt": RFT, "attachments": [], "tender": False})
    assert last["job"]["state"] == "done"
    assert host.data["tender"] == {"on": False, "set_by": "person"}
    assert capture_calls(model)[0]["max_tokens"] == 12000 and "This material is a TENDER" not in sent(capture_calls(model)[0])
    assert "It is a tender" not in last["result"]["summary"]
    jsonschema.Draft7Validator(BRIEF_SCHEMA).validate(host.data)
    # drafted again without the switch in the input: the person's choice stands over what the material reads as
    again = reading()
    host, last = go(tmp_path / "again", again, {"prompt": RFT, "attachments": [], "redraft": True}, host=host)
    assert last["job"]["state"] == "done" and host.data["tender"] == {"on": False, "set_by": "person"}
    assert sum(1 for d in host.chain if f"{DOC}#tender" in d["targets"]) == 1, "nothing new to record"


def test_a_person_turns_the_switch_on_for_material_that_does_not_read_as_one(tmp_path):
    model = reading()
    host, last = go(tmp_path, model, {"prompt": THIN, "attachments": [], "tender": True})
    assert last["job"]["state"] == "done"
    t = host.data["tender"]
    assert t["on"] is True and t["set_by"] == "person" and [g["id"] for g in t["groups"]] == list(EXPECTED)
    assert all(g["rows"] == [] for g in t["groups"]), "nothing stated: every group says so"
    asked = [q for q in host.data["open_questions"] if "Not stated in the tender: ask the buyer." in q]
    assert len(asked) == tender.MAX_ASKS and asked[0].startswith("What is the deadline, date and time, for sending the tender?")
    assert len(host.data["open_questions"]) <= 7 + tender.MAX_ASKS
    assert sum(len(g["missing"]) for g in t["groups"]) > tender.MAX_ASKS, "the part lists every one, whatever the questions cap"
    d = next(d for d in host.chain if f"{DOC}#tender" in d["targets"])
    assert "turn it off" not in d["reasoning"]["attention"] and "Not stated in the tender" in d["reasoning"]["attention"]
    jsonschema.Draft7Validator(BRIEF_SCHEMA).validate(host.data)


def test_the_switch_must_be_true_or_false(tmp_path):
    s = planned(tmp_path, reading())
    try:
        for bad in ("yes", 1, [], {}):
            st, body = post(s, "draft_brief", {"prompt": RFT, "attachments": [], "tender": bad}, Host().clan())
            assert st == 400 and "input.tender must be true or false" in json.dumps(body), body
    finally:
        s.stop()


def test_a_bid_fact_far_into_a_long_tender_is_still_a_row(tmp_path):
    """The plan, the draft and the review read the first 12,000 characters of the client's words (planned._said). The
    tender part does not depend on that cut: it is built from the capture, which reads all of it."""
    head, tail = RFT.split("8. AWARD CRITERIA")
    filler = "\n".join(f"2.{n} The Trust reports on water quality to the regional board every quarter." for n in range(1, 190))
    long = head + filler + "\n\n8. AWARD CRITERIA" + tail
    assert long.index("Pass mark:") > 12000
    seen = {}
    host, last = go(tmp_path, reading(seen=seen), {"prompt": long, "attachments": []})
    assert last["job"]["state"] == "done"
    assert "Pass mark:" not in seen["draft"]["client_said"], "the draft never saw it"
    groups = host.data["tender"]["groups"]
    assert_all_kept(groups, long)
    assert host.data["tender"]["partial"] is False


def test_material_longer_than_the_capture_reads_says_so(tmp_path, monkeypatch):
    monkeypatch.setattr(cap_stage, "MAX_CHARS", 3000)
    host, last = go(tmp_path, reading(), {"prompt": RFT, "attachments": []})
    assert last["job"]["state"] == "done" and host.data["tender"]["partial"] is True
    d = next(d for d in host.chain if f"{DOC}#tender" in d["targets"])
    assert "check the rest of the tender by hand" in d["reasoning"]["attention"]
    assert d["reasoning"]["certainty"]["level"] == "medium"
    marking = next(g for g in host.data["tender"]["groups"] if g["id"] == "marking")
    assert not marking["rows"], "what was not read is not a row"


def test_the_field_by_field_flow_keeps_the_tender_part_too(tmp_path):
    s = Server(tmp_path, model=reading(SPARSE_FACTS), retrieval=retrieval())
    try:
        host = Host()
        last = run(s, host, inp={"prompt": SPARSE, "attachments": []})[-1]
    finally:
        s.stop()
    assert last["job"]["state"] == "done"
    t = host.data["tender"]
    assert t["on"] is True and t["set_by"] == "material"
    assert "quality (70%) and price (30%)" in "\n".join(words(t["groups"], "marking"))
    asked = [q for q in host.data["open_questions"] if "Not stated in the tender: ask the buyer." in q]
    assert 1 <= len(asked) <= tender.MAX_ASKS
    jsonschema.Draft7Validator(BRIEF_SCHEMA).validate(host.data)


# ── one declaration ──────────────────────────────────────────────────────────────────────────────────────────────────
def test_the_kinds_the_rules_and_the_questions_come_from_one_declaration():
    declared = [k["id"] for g in tender.MODULE["groups"] for k in g["kinds"]]
    assert len(declared) == len(set(declared)) == len(tender.KINDS)
    ruled = {kind for kind, _, _ in tender._RULES}
    assert ruled <= set(declared), "a rule names a declared kind"
    asking = {k["id"] for g in tender.MODULE["groups"] for k in g["kinds"] if k.get("ask")}
    assert asking <= ruled, "a kind that asks has a rule that can tell it is stated"
    askable = asking | {q["id"] for k in tender.KINDS.values() for q in k.get("qualifiers") or []} | \
        {g["id"] for g in tender.MODULE["groups"] if g.get("ask")}
    assert set(tender.MODULE["ask_order"]) == askable
    assert set(tender._QUALIFIED) == {q["id"] for k in tender.KINDS.values() for q in k.get("qualifiers") or []}
    schema = BRIEF_SCHEMA["definitions"]["tender"]
    group = schema["properties"]["groups"]["items"]["properties"]
    assert group["id"]["enum"] == [g["id"] for g in tender.MODULE["groups"]]
    assert group["rows"]["items"]["properties"]["kind"]["enum"] == declared


def test_the_contract_copy_of_the_schema_is_the_templates():
    from test_brief import REPO
    contract = json.loads((REPO / "docs/contracts/peripherals/brief-maker.schema.json").read_text())
    assert contract["definitions"]["tender"] == BRIEF_SCHEMA["definitions"]["tender"]
    assert contract["properties"]["tender"]["$ref"] == BRIEF_SCHEMA["properties"]["tender"]["$ref"] == "#/definitions/tender"
