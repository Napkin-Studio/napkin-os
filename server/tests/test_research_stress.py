"""What the Research stress test of 2026-12-24 found, one test (or a few) per finding: each failed before its
fix. Everything runs on the fakes: no model call, no search. The names are made up."""

import copy
import importlib.util
import json
import re
import sys
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest

from napkin import jobs
from napkin.handlers import compose_report
from napkin.model import ModelError
from napkin.pipeline import reconsider, report
from napkin.research import ResearchError
from napkin.pipeline.synthesise import run_synthesis, usable_pins
from napkin.rules import merge
from napkin.rules.cite import clean_claim
from napkin.rules.figures import allowed_numbers_for, quote_supports, usable_number, whole_quote
from napkin.rules.quotes import verbatim
from napkin.util import TaskError

from conftest import Server, contract_suite
from fakes import READ, FakeModel, FakeResearch
from test_no_halt import LABELLED, SCOPE, TONIC, MiniHost, Model, caps_for, drive, settings

from napkin.handlers import start_campaign  # noqa: E402

REPO = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("contract_test", contract_suite())
ct = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ct)


def start(store, host, model=None, research=None, jid="job_test0001", **kw):
    """test_no_halt's `start`, with the job's id given: two campaigns on one layer store need two."""
    req = SimpleNamespace(doc=host.doc, clan=host.clan(), inp=host.inp, handler="start_campaign@1.0")
    job = start_campaign.start(req, caps_for(store, model, research), settings(**kw), jid)
    job.start()
    return job


def unlisted_player_count(p):
    """The fake extraction, with the blog's player count given under a name the measure list does not have:
    the fact passes the quote check and is kept as a note, never pinned."""
    out = FakeModel.r_extract_facts(p)
    for s in p["sources"]:
        for q in s["excerpts"]:
            if (x := re.search(r"counts (\d+) players", q)):
                out["facts"] = [f for f in out["facts"] if f["key_suffix"] != "player_count"]
                out["facts"].append({"about": "category", "category": p["categories"][0]["code"], "competitor": None,
                                     "key_suffix": "x_made_up_measure", "value_number": int(x.group(1)),
                                     "value_text": None, "value_boolean": None, "unit": "count", "as_of": None,
                                     "market_specific": False,
                                     "evidence": [{"source_id": s["source_id"], "quote": x.group(0)}]})
    return out


def held_ids(host):
    """Every id the document holds that a decision may cite (the contract suite's `known`, for a MiniHost)."""
    sel = host.data.get("selection") or {}
    values = [v for c in sel.get("contested") or [] for v in c.get("values") or []]
    return ({f["id"] for f in host.facts} | {s for f in host.facts for s in f.get("sources") or []}
            | {f["id"] for f in host.findings} | {d["id"] for d in host.chain}
            | set((host.data.get("materials") or {}).keys())
            | {c.get("id") for c in sel.get("contested") or []} | {g.get("id") for g in sel.get("gaps") or []}
            | {v.get("fact_id") for v in values} | {s for v in values for s in v.get("sources") or []})


# -- F1: a research decision cites only what the document holds ---------------------------------------------

def test_a_fact_kept_as_a_note_does_not_leave_its_source_cited_by_the_run(tmp_path):
    """A source whose only fact is off the measure list reaches the document in no pin and no contest; the
    run's decision cited it all the same, and the contract suite stopped the job there ("reasoning cites
    'src_…', which does not resolve"). The suite checks every decision of every push as the host applies it."""
    srv = Server(tmp_path, model=FakeModel(overrides={"extract_facts": unlisted_player_count}))
    try:
        suite = ct.Suite(ct.Client(srv.url, None), REPO / "app" / "templates" / "campaign-research", 60)
        doc, data, inp, facts, chain = ct.start_doc(LABELLED)
        run = ct.Run(suite, ct.Host(suite, doc, data, facts, chain), inp)

        def answer(r, q):
            picks = [o for o in q.get("options", []) if "value" in o]
            return (picks[0], None) if picks else (None, "Ireland")
        run.start(answer)
        assert run.states[-1] == "done"
    finally:
        srv.stop()


def test_a_research_run_reasons_only_from_ids_the_document_holds(store):
    """The same on the job itself: after every change is applied, each id a research decision's reasoning
    cites is a pin, a source a pin or a contested value rests on, a gap or an address on the document. The
    fact kept as a note is cited by its note, which carries the page and the quote; the run's own `cites`
    still name every source it read (they live in the layer), the note's among them."""
    host = MiniHost(LABELLED, categories=TONIC)
    job = start(store, host, model=FakeModel(overrides={"extract_facts": unlisted_player_count}))
    assert drive(job, host)["state"] == "done"
    note = next(g for g in host.data["selection"]["gaps"] if "x_made_up_measure" in (g.get("note") or ""))
    assert "blog.example.net" in note["note"] and "players" in note["note"]
    known = held_ids(host)
    runs = [d for d in host.chain if d.get("action") == "research_run"]
    assert runs
    for d in runs + [d for d in host.chain if d.get("action") in ("research_merge", "open_contest")]:
        cited = [c for p in d["reasoning"]["because"] for c in p.get("cites") or []]
        loose = [c for c in cited if c not in known and not c.startswith(host.doc + "#")]
        assert not loose, f"{d['action']} cites {loose}, which the document does not hold"
    run = next(d for d in runs if any("lenses_run[market_structure/IE]" in t for t in d["targets"]))
    passed = next(p for p in run["reasoning"]["because"] if "passed the quote check" in p["point"])
    assert note["id"] in passed["cites"]
    blog = [s for s in run["cites"] if s not in known]
    assert len(blog) == 1  # the blog's page: read, cited by the run as before, held by the layer only


# -- F4: two years of one measure are not a disagreement ----------------------------------------------------

def cand(value, as_of=None, stated=True, sources=("src_a",), run="market_structure/IE"):
    return {"entity": "category/a.b", "key": "market.value_growth_yoy", "value": value, "market": "IE",
            "unit": "proportion", "run": run, "sources": list(sources),
            **({"as_of": as_of, "as_of_from": "stated" if stated else "read"} if as_of else {})}


def test_two_years_of_one_measure_pin_the_latest_and_keep_the_earlier():
    out = merge.merge([cand(0.02, "2013-12-31"), cand(0.04, "2023-12-31")], {}, set())
    assert [p["value"] for p in out["pins"]] == [0.04] and not out["contests"]
    assert [(e["value"], e["as_of"], e["later_as_of"]) for e in out["earlier"]] == [(0.02, "2013-12-31", "2023-12-31")]
    # the order the sources came in does not matter
    out = merge.merge([cand(0.04, "2023-12-31"), cand(0.02, "2013-12-31")], {}, set())
    assert [p["value"] for p in out["pins"]] == [0.04] and [e["value"] for e in out["earlier"]] == [0.02]


def test_one_year_with_two_values_is_still_a_contest():
    out = merge.merge([cand(0.02, "2023-06-30"), cand(0.04, "2023-12-31", sources=["src_b"])], {}, set())
    assert not out["pins"] and not out["earlier"]
    assert {v["value"] for v in out["contests"][0]["values"]} == {0.02, 0.04}
    # the latest year disagrees with itself: that is the contest, and the earlier year is kept beside it
    out = merge.merge([cand(0.01, "2013-12-31"), cand(0.02, "2023-12-31"), cand(0.04, "2023-12-31", sources=["src_b"])],
                      {}, set())
    assert not out["pins"] and [e["value"] for e in out["earlier"]] == [0.01]
    assert {v["value"] for v in out["contests"][0]["values"]} == {0.02, 0.04}


def test_a_date_the_source_did_not_state_is_not_a_period():
    """An undated fact carries the day it was published or read: two such dates say nothing about which
    period each value is for, so the values still contest."""
    out = merge.merge([cand(0.02, "2024-03-01", stated=False), cand(0.04, "2026-12-01", sources=["src_b"])], {}, set())
    assert not out["pins"] and not out["earlier"] and len(out["contests"]) == 1
    out = merge.merge([cand(0.02), cand(0.04, sources=["src_b"])], {}, set())  # no date at all, as before
    assert not out["pins"] and len(out["contests"]) == 1


def test_one_value_in_two_years_is_one_pin_resting_on_both():
    out = merge.merge([cand(0.04, "2022-12-31"), cand(0.04, "2023-12-31", sources=["src_b"])], {}, set())
    assert len(out["pins"]) == 1 and out["pins"][0]["sources"] == ["src_a", "src_b"] and not out["earlier"]


class TwoYears(FakeResearch):
    """One page gives the category's growth for two years, in one sentence."""
    SENTENCE = "The category grew 2% in 2013 and grew 4% in 2023."

    def __init__(self, sentence=SENTENCE):
        super().__init__()
        self.sentence = sentence

    def search(self, query, lens, market, **kw):
        srcs = [] if lens != "market_structure" else [
            {"id": "s1", "url": "https://www.cso.ie/en/tonic", "publisher": "CSO", "title": "Tonic",
             "retrieved_at": READ, "published_at": "2024-03-01", "excerpts": [self.sentence]}]
        return {"sources": srcs, "trace": {"backend": "fake", "queries": [query]}}


def growth_facts(*pairs):
    """An extraction that reads each (percent, as_of) as the category's value growth, quoting the whole excerpt."""
    def extract(p):
        return {"not_found": [], "facts": [
            {"about": "category", "category": p["categories"][0]["code"], "competitor": None,
             "key_suffix": "value_growth_yoy", "value_number": pct / 100, "value_text": None, "value_boolean": None,
             "unit": "proportion", "as_of": as_of, "market_specific": True,
             "evidence": [{"source_id": s["source_id"], "quote": s["excerpts"][0]}]}
            for s in p["sources"] for pct, as_of in pairs]}
    return extract


def test_research_pins_the_latest_year_and_notes_the_earlier_one(store):
    host = MiniHost(LABELLED, categories=TONIC)
    model = FakeModel(overrides={"extract_facts": growth_facts((2, "2013-12-31"), (4, "2023-12-31"))})
    assert drive(start(store, host, model=model, research=TwoYears()), host)["state"] == "done"
    growth = [(f["value"], f["as_of"]) for f in host.facts if f["key"] == "market.value_growth_yoy"]
    assert growth == [(0.04, "2023-12-31")]
    sel = host.data["selection"]
    assert not sel.get("contested")
    note = next(g["note"] for g in sel["gaps"] if "0.02" in (g.get("note") or ""))
    assert "an earlier year" in note and "as of 2013-12-31" in note and "2023" in note
    merged = next(d for d in host.chain if d["action"] == "research_merge")
    assert any("earlier" in p["point"] for p in merged["reasoning"]["because"])


def test_research_still_contests_two_values_for_one_year(store):
    host = MiniHost(LABELLED, categories=TONIC)
    model = FakeModel(overrides={"extract_facts": growth_facts((2, "2023-12-31"), (4, "2023-12-31"))})
    research = TwoYears("One survey says it grew 2% in 2023, another that it grew 4% in 2023.")
    assert drive(start(store, host, model=model, research=research), host)["state"] == "done"
    assert not [f for f in host.facts if f["key"] == "market.value_growth_yoy"]
    (contest,) = host.data["selection"]["contested"]
    assert {v["value"] for v in contest["values"]} == {0.02, 0.04}


# -- F11: a quote takes a figure whole ----------------------------------------------------------------------

def test_a_quote_cut_out_of_a_larger_number_is_not_a_quote():
    for page, quote in (("45% of adults drink tonic daily.", "5% of adults drink tonic daily"),
                        ("The company was founded in 2012.", "12"),
                        ("Growth was 10.5% last year.", "0.5% last year"),
                        ("Sales reached 1,500 cases.", "500 cases"),
                        ("Sales reached 1,500 cases.", "Sales reached 1"),
                        ("It grew 4.25% in a year.", "It grew 4")):
        assert verbatim(page, quote) and whole_quote(page, quote) is None, (page, quote)
    # only numbers are guarded: a quote that stops before the percent sign or the scale word passes, as before
    assert whole_quote("It holds 45% of the market.", "It holds 45") == "It holds 45"
    assert whole_quote("The market is worth €9 billion.", "worth €9") == "worth €9"


def test_a_whole_figure_still_quotes_in_every_format_that_passed():
    for page, quote, value, unit in (
            ("In all, 34% of buyers switched.", "34% of buyers", 0.34, "proportion"),
            ("They set a budget of €1.2 million for it.", "a budget of €1.2 million", 1_200_000, "eur"),
            ("Some 12,500 new EVs were registered.", "12,500 new EVs were registered", 12500, "count"),
            ("Spend reached €2bn in 2025.", "Spend reached €2bn", 2_000_000_000, "eur"),
            ("About 300k viewers tuned in.", "300k viewers", 300000, "count"),
            ("It grew between 4% and 6% a year.", "between 4% and 6% a year", 0.04, "proportion"),
            ("Prices fell 5 per cent, the report says.", "Prices fell 5 per cent", -0.05, "proportion"),
            ("It launched in March 2024.", "launched in March 2024", "2024-03", "date"),
            ("Founded in 2012. 5 stores followed.", "Founded in 2012", "2012", "date")):
        q = whole_quote(page, quote)
        assert q == quote and quote_supports(value, unit, q), (page, quote)


def test_a_quote_cut_at_one_place_and_whole_at_another_is_the_whole_one():
    page = "45% of adults drink it weekly, and 5% of adults drink it daily."
    assert whole_quote(page, "5% of adults drink it") == "5% of adults drink it"
    assert whole_quote(page, "5% of adults drink it weekly") is None
    assert whole_quote(page, "") is None and whole_quote(page, "not on the page") is None


def test_research_drops_a_fact_whose_quote_cuts_a_number(store):
    class Page(FakeResearch):
        def search(self, query, lens, market, **kw):
            srcs = [] if lens != "consumer_culture" else [
                {"id": "s1", "url": "https://www.cso.ie/en/tonic", "publisher": "CSO", "title": "Tonic",
                 "retrieved_at": READ, "published_at": "2026-03-01",
                 "excerpts": ["45% of adults drink tonic weekly; 8% of adults drink it daily."]}]
            return {"sources": srcs, "trace": {"backend": "fake", "queries": [query]}}

    def extract(p):
        def fact(who, value, quote):
            return {"about": "category", "category": p["categories"][0]["code"], "competitor": None,
                    "key_suffix": f"penetration.{who}", "value_number": value, "value_text": None,
                    "value_boolean": None, "unit": "proportion", "as_of": "2025-12-31", "market_specific": True,
                    "evidence": [{"source_id": s["source_id"], "quote": quote} for s in p["sources"]]}
        return {"not_found": [], "facts": [fact("weekly_drinkers", 0.05, "5% of adults drink tonic weekly"),
                                           fact("daily_drinkers", 0.08, "8% of adults drink it daily")]}

    host = MiniHost(LABELLED, categories=TONIC)
    job = start(store, host, model=FakeModel(overrides={"extract_facts": extract}), research=Page())
    assert drive(job, host)["state"] == "done"
    assert [(f["key"], f["value"]) for f in host.facts if "penetration" in f["key"]] == \
        [("consumer.penetration.daily_drinkers", 0.08)]
    assert "0.05" not in str(host.data["selection"])  # not pinned, not contested, not kept as a note


# -- F6: one absurd number never reaches a pin or the shared layer, and a stored one breaks nothing ---------

def absurd_growth(number):
    """The fake extraction, with every growth figure replaced by `number`."""
    def extract(p):
        out = FakeModel.r_extract_facts(p)
        for f in out["facts"]:
            if f["key_suffix"] == "value_growth_yoy":
                f["value_number"] = number
        return out
    return extract


def test_the_figure_rules_take_no_absurd_number():
    for bad in (1e308, float("inf"), float("-inf"), float("nan"), 10 ** 400):
        assert not usable_number(bad) and not quote_supports(bad, "proportion", "It grew 7% in a year")
        pins = {"f_P": {"value": bad, "unit": "proportion", "as_of": "2025-12-31"}}
        assert allowed_numbers_for(["f_P"], pins, {}) == [2025.0]  # nothing of the value; this raised before
        assert clean_claim("It grew 7% in 2025.", ["f_P"], pins, {})[0] is None
    assert usable_number(0) and usable_number(-0.2) and usable_number(186_000_000) and usable_number(9e12)
    assert not usable_number(True) and not usable_number("7")
    assert quote_supports(1_200_000, "eur", "a budget of €1.2 million")


def test_an_absurd_number_from_the_model_is_never_pinned_or_stored(store):
    for i, bad in enumerate((1e308, float("inf"), float("nan"), 5e6)):  # 5e6: a growth of 500,000,000%
        host = MiniHost(LABELLED, categories=TONIC)
        job = start(store, host, model=FakeModel(overrides={"extract_facts": absurd_growth(bad)}),
                    jid=f"job_absurd{i:04d}")
        assert drive(job, host)["state"] == "done", bad
        assert not [f for f in host.facts if f["key"] == "market.value_growth_yoy"], bad
        rows = store.open(SCOPE).facts("category", "category/" + TONIC[0], key="market.value_growth_yoy")
        assert rows == [], bad
        assert host.data.get("report") and job.reported, bad  # the other lenses still make a report


def test_an_absurd_number_already_in_the_layer_is_not_reused_and_breaks_no_later_campaign(store):
    """What the layer held before the fix: the next campaign in the category reused it, and synthesis and
    the report both stopped on it (OverflowError), for as long as the row stayed fresh."""
    layers = store.open(SCOPE)
    sid = layers.add_source({"uri": "https://www.cso.ie/en/tonic-old", "publisher": "CSO", "title": "Tonic",
                             "tier": "primary", "domain": "cso.ie", "licence": "open", "retrieved_at": READ,
                             "published_at": None})
    layers.append({"layer": "category", "entity": "category/" + TONIC[0], "key": "market.value_growth_yoy",
                   "market": "IE", "value": 1e308, "unit": "proportion", "as_of": READ, "retrieved_at": READ,
                   "sources": [sid], "quotes": {sid: "It grew 7%"}, "licence": "open", "method": "report"},
                  {"id": "d_OLDPOISON0001", "kind": "pin"})
    host = MiniHost(LABELLED, categories=TONIC)
    job = start(store, host)
    assert drive(job, host)["state"] == "done"
    assert job.summary() == "Campaign ready: the report is in the document."
    assert all(f["value"] != 1e308 for f in host.facts)
    assert host.findings and host.data["report"]["sections"]


def test_an_absurd_pin_already_in_a_document_is_skipped_by_synthesis_and_the_report(store):
    host = MiniHost(LABELLED, categories=TONIC)
    assert drive(start(store, host), host)["state"] == "done"
    growth = next(f for f in host.facts if f["key"] == "market.value_growth_yoy")
    growth["value"] = 1e308  # as a document made before the fix holds it
    clan = host.clan()
    assert growth["id"] not in {f["id"] for f in usable_pins(clan)}
    caps = caps_for(store)
    rpt, cites, _hits, _why = report.compose(host.doc, clan, "compose_report@1.0", caps)
    assert rpt["sections"] and growth["id"] not in cites
    result, change, _ = run_synthesis(host.doc, clan["version"], clan, {}, "synthesise_findings@1.0", caps)
    assert all(growth["id"] not in fi["cites"] for fi in change["findings_append"])


# -- F7: research that could not run says so ----------------------------------------------------------------

class Down(FakeResearch):
    def search(self, *a, **kw):
        raise ResearchError("research returned 502")


def test_when_every_search_fails_the_chat_and_the_summary_say_research_could_not_run(store):
    """Each failed search is a gap and the job goes on, as before (no stage halts a job); but the chat said
    only that nothing was found, and the summary counted one gap, the report."""
    host = MiniHost(LABELLED, categories=TONIC)
    job = start(store, host, research=Down())
    v = drive(job, host)
    assert v["state"] == "done" and v["error"] is None
    said = next(m for m in host.messages() if m.startswith("Research:"))
    assert said == ("Research: could not run: none of the 8 searches went through (the web search did not answer). "
                    "Nothing was looked up, which does not mean there is nothing to find; try again in a little while.")
    assert "502" not in " ".join(host.messages())  # the service's own words stay in the gap notes
    assert {"stage": "research", "reason": "could_not_run"} in job.gaps
    assert job.summary().startswith(("Campaign ready", "Campaign finished")) and "(research, report)" in job.summary()
    assert job.summary().endswith("each is named in the chat. Research could not run: none of the 8 searches went "
                                  "through (the web search did not answer). Nothing was looked up, which does not "
                                  "mean there is nothing to find; try again in a little while.")
    assert any("We couldn't finish looking it up" in m for m in host.messages())
    assert all("research failed: research returned 502" in g["note"] for g in host.data["selection"]["gaps"])


def test_when_every_read_of_the_pages_fails_research_says_so_in_plain_words(store):
    host = MiniHost(LABELLED, categories=TONIC)
    job = start(store, host, model=Model(refuse={"extract_facts"}))
    assert drive(job, host)["state"] == "done"
    said = next(m for m in host.messages() if m.startswith("Research:"))
    assert "could not run: the searches found pages, but none of the 8 sets could be read" in said
    assert "(the model would not answer)" in said and "refusal" not in said and "Error" not in said
    assert "each is named in the chat. Research could not run: the searches found pages" in job.summary()


def test_one_failed_search_among_others_is_still_only_a_gap(store):
    host = MiniHost(LABELLED, categories=TONIC)
    job = start(store, host, research=FakeResearch(fail_on={("media_spend", "IE")}))
    assert drive(job, host)["state"] == "done"
    said = next(m for m in host.messages() if m.startswith("Research:"))
    assert "could not run" not in said and said.startswith("Research: we looked into 8 area(s) and kept ")
    assert job.summary() == "Campaign ready: the report is in the document."


# -- F8: a report the model did not write says so; a follow-up job that fails says why ----------------------

def test_a_report_built_without_the_model_says_so_in_the_chat_and_the_summary(store):
    """The report call failed and the report built from the record was delivered as "Report ready.", the
    summary named no gap, and the decision said the cite rule had dropped a claim."""
    host = MiniHost(LABELLED, categories=TONIC)
    job = start(store, host, model=Model(refuse={"report"}))
    assert drive(job, host)["state"] == "done"
    assert host.data["report"]["layout_by"] == "built"
    said = next(m for m in host.messages() if m.startswith("Report ready"))
    assert said == ("Report ready, but the model could not write it (the model would not answer), so it is put "
                    "together from the facts and points as they stand. Refresh report tries again. The short list "
                    "under it is what to confirm before the brief.")
    assert job.summary() == ("Campaign ready: the report is in the document, with 1 gap(s) (report); each is named "
                             "in the chat.")
    rep = next(d for d in host.chain if d["action"] == "report")
    assert "was not written by the model" in rep["reasoning"]["attention"]
    assert "cite rule dropped" not in rep["reasoning"]["attention"]


def test_a_report_the_model_wrote_is_still_report_ready(store):
    host = MiniHost(LABELLED, categories=TONIC)
    job = start(store, host)
    assert drive(job, host)["state"] == "done"
    assert "Report ready. The short list under it is what to confirm before the brief." in host.messages()
    assert job.summary() == "Campaign ready: the report is in the document."


def test_refresh_report_says_when_the_model_did_not_write_it(store):
    host = MiniHost(LABELLED, categories=TONIC)
    assert drive(start(store, host), host)["state"] == "done"
    req = SimpleNamespace(doc=host.doc, clan=host.clan(), base=host.clan()["version"], handler="compose_report@1.0")
    result, change, _ = compose_report.run(req, caps_for(store, model=Model(garble={"report"})), "job_refresh0001")
    (msg,) = result["messages"]
    assert msg["text"].startswith("Report refreshed, but the model could not write it (the model's answer came "
                                  "back in a form we could not use)")
    assert "Not written by the model" in result["summary"]
    result, _, _ = compose_report.run(req, caps_for(store), "job_refresh0002")
    assert result["messages"][0]["text"] == "Report refreshed from the document as it stands."
    assert result["summary"].endswith("to confirm.")


def test_a_follow_up_job_whose_model_call_fails_says_why_in_a_sentence():
    def work():
        raise ModelError("ask_answer: the model call failed (APITimeoutError: Request timed out)", "timeout")
    caps = SimpleNamespace(jobs=SimpleNamespace(progress=lambda *a: None, total=1, done=0, stop=lambda: None))
    job = jobs.LongJob("job_followup001", "ask_research", "ask_research@1.0", "doc", {}, caps, 1, work)
    job._run()
    assert job.state == "failed"
    assert job.error == {"type": "internal", "message": "We could not finish this: the model took too long to "
                                                        "answer. Nothing was changed; try again in a little while."}


def test_a_review_says_when_the_model_did_not_write_the_findings_or_the_report_parts_again(store):
    """A healthy review and one whose model calls failed gave the same summary: "the report parts resting on
    it were written again"."""
    import test_reconsider as tr
    clan, media, _m0, m1 = tr.document(store)
    clan["decision_chain"]["decisions"] = [{"id": "d_REVIEW0001", "kind": "verdict", "polarity": "bad",
                                            "rationale": "The source is a press release."}]
    events = [tr.ev("fact_rejected", media)]
    result, change, _ = tr.run(copy.deepcopy(clan), events, store, tr.model_for(m1), tr.FakeJev(0.85))
    assert result["summary"].endswith("the report parts resting on it were written again.")
    assert "could not" not in result["summary"]

    result, change, _ = tr.run(copy.deepcopy(clan), events, store,
                               Model(refuse={"rework_findings", "report_part"},
                                     overrides={"ask_answer": tr.answer_from}), tr.FakeJev(0.85))
    assert "the model could not work 1 of them out again (the model would not answer)" in result["summary"]
    assert "for the report parts resting on it, the model could not write it (the model would not answer)" in \
        result["summary"]
    assert "written again" not in result["summary"]
    why = next(d for d in change["decisions"] if d["action"] == "reconsider")["reasoning"]
    assert "could not work 1 finding(s) out again" in why["attention"]
    assert all("Error" not in p["point"] and "refus" not in p["point"] for p in why["because"])


# -- F16: the chat speaks plain words ----------------------------------------------------------------------

def test_the_research_line_in_the_chat_uses_no_internal_words(store):
    """test_no_halt holds the failure messages to "no stage names, no internal terms" ("lens x market" among
    them); the line a healthy run writes said "8 lens x market run(s): 12 fact(s) pinned, 0 contest(s) open"."""
    host = MiniHost(LABELLED, categories=TONIC)
    assert drive(start(store, host), host)["state"] == "done"
    said = next(m for m in host.messages() if m.startswith("Research:"))
    assert re.match(r"Research: we looked into 8 area\(s\) and kept \d+ fact\(s\); sources disagree on \d+ value\(s\); "
                    r"\d+ thing\(s\) are missing or set aside\. Sources by tier: ", said), said
    for word in ("lens x market", "pinned", "contest(s)", "gap(s)", "the layers"):
        assert word not in said, (word, said)


def test_a_planning_call_that_fails_does_not_print_the_error_into_the_chat(store):
    class TimedOut(FakeModel):
        def create(self, **kw):
            user = kw["messages"][0]["content"]
            if isinstance(user, str) and user.startswith("Task: select"):
                raise TimeoutError("Request timed out or interrupted. This could be due to a network timeout")
            return super().create(**kw)

    host = MiniHost(LABELLED, categories=TONIC)
    assert drive(start(store, host, model=TimedOut()), host)["state"] == "done"
    said = next(m for m in host.messages() if "could not plan the research" in m)
    assert "We could not plan the research: " in said and "Every lens runs in every market, the default." in said
    for leak in ("Error", "Request timed out", "select:", "the model call failed ("):
        assert leak not in said, (leak, said)
    sel = next(d for d in host.chain if d["action"] == "select")
    assert "could not plan the research" in sel["reasoning"]["attention"]  # the detail stays with the decision


# -- F17: odd input is refused with a clear 400, never a 500 ------------------------------------------------

def test_a_malformed_request_is_a_clear_400(server):
    ok = {"request_kind": "middleware", "payload": {"task": "start_campaign", "input": {"prompt": "x"}},
          "clan": {"id": "11111111-2222-4333-8444-555555555555", "version": "1", "data": {}}}
    deep = '{"request_kind": "middleware", "payload": ' + '{"a": ' * 100_000 + "1" + "}" * 100_000 + "}"
    surrogate = json.dumps(dict(ok, payload={"task": "start_campaign", "input": {"prompt": "Brand: X \ud800"}}))
    assert "\\ud800" in surrogate
    for name, raw, said in (("payload is a string", json.dumps(dict(ok, payload="start_campaign")), "payload must be"),
                            ("payload is a list", json.dumps(dict(ok, payload=["start_campaign"])), "payload must be"),
                            ("nested 100,000 deep", deep, "nested too deeply"),
                            ("a lone surrogate", surrogate, "not valid Unicode")):
        r = httpx.post(server.url + "/v1/tasks", content=raw.encode(), headers={"content-type": "application/json"},
                       timeout=30)
        assert r.status_code == 400, (name, r.status_code, r.text[:200])
        assert r.json()["error"]["type"] == "invalid_input" and said in r.json()["error"]["message"], (name, r.text)
    # a pair of surrogates written as escapes is one ordinary character, and is taken
    emoji = dict(ok, payload={"task": "no_such_task", "input": {"prompt": "\U0001F375"}})
    r = httpx.post(server.url + "/v1/tasks", content=json.dumps(emoji).encode(), timeout=30)
    assert r.status_code == 400 and r.json()["error"]["type"] == "unknown_task"


def test_a_review_whose_id_is_not_a_string_is_refused_in_words():
    clan = {"id": "d", "facts": [{"id": "f_AAAAAA1"}], "findings": [{"id": "fi_AAAAAA1"}]}
    for event in ({"kind": "fact_verified", "id": ["f_AAAAAA1"], "decision": "d_REVIEW0001"},
                  {"kind": "finding_rejected", "id": {"a": 1}, "decision": "d_REVIEW0001"},
                  {"kind": "fact_corrected", "id": "f_AAAAAA1", "replaced_by": ["f_AAAAAA1"], "decision": "d_REVIEW0001"}):
        with pytest.raises(TaskError) as e:
            reconsider.validate(clan, {"events": [event]})
        assert e.value.status == 400 and "input.events[0]" in e.value.message


# -- F18: the sample runner answers the question it was asked -----------------------------------------------

def test_the_sample_runner_gives_ireland_only_to_the_markets_question():
    sys.path.insert(0, str(REPO / "server" / "tools"))
    import run_sample
    assert run_sample.typed_answer({}, "markets", "Which markets?") == "Ireland"
    assert run_sample.typed_answer({"markets": "Ireland and GB"}, "markets", "Which markets?") == "Ireland and GB"
    assert run_sample.typed_answer({"categories": "Soft drinks"}, "categories", "Which category is it?") == "Soft drinks"
    for field in ("categories", "brand"):
        with pytest.raises(SystemExit) as e:
            run_sample.typed_answer({}, field, "Which is it? Type it.")
        assert f'"{field}"' in str(e.value) and "--answers" in str(e.value)
