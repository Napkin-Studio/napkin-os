"""ask_research: a person's question answered in its section; jev decides whether to search."""

import re
import threading
from types import SimpleNamespace

import pytest

from napkin import registry
from napkin.capabilities import Capabilities
from napkin.model import ModelPort
from napkin.pipeline.ask import SYSTEM, Asker, check_again, validate
from napkin.pipeline.research import Researcher
from napkin.util import TaskError

from fakes import FakeModel, FakeResearch

SCOPE = {"org": "org/test-agency", "brand": "brand/test"}
DOC = "11111111-2222-4333-8444-555555555555"
SETTINGS = SimpleNamespace(reuse_days=30, research_concurrency=2)


class FakeJev:
    """jev for asks: call 1 is the status choice (answered when `a` >= 0.6, else partly) and grounded; call 2
    (the gaps) is one noul per missing item, each `speaks`. `answers` are used in turn by the status calls."""

    def __init__(self, *answers, speaks=0.2):
        self.answers, self.calls, self.speaks = list(answers), [], speaks

    def ask(self, state, questions):
        self.calls.append((state, questions))
        if "status" not in questions:  # call 2 (m0, m1, …); any other check (reconsider's stands) gets the answer value
            return {n: (self.speaks if re.fullmatch(r"m\d+", n) else self.answers[0]) for n in questions}
        a = self.answers.pop(0) if len(self.answers) > 1 else self.answers[0]
        out = {}
        for n, q in questions.items():
            if q["type"] == "choice":
                out[n] = ("answered" if a >= 0.6 else "partly", {"answered": a, "partly": 1 - a, "not_answered": 0.0})
            else:
                out[n] = 0.9
        return out


def stated(v, gate):
    return {"value": v, "origin": "stated", "gate": gate, "by": "human:u", "decision": "d_TESTSTATED1"}


def caps_for(store, model=None, research=None, jev=None):
    return Capabilities(handler="t@1.0", scope=SCOPE, model_port=ModelPort(model or FakeModel(), "claude-opus-5", 30),
                        research_port=research or FakeResearch(), layer_store=store,
                        research_semaphore=threading.Semaphore(4), jev_port=jev)


def researched(store):
    clan = {"id": DOC, "version": "3", "facts": [], "findings": [], "decision_chain": {"decisions": []},
            "data": {"campaign": {"brand": stated({"ref": "brand/bmw", "name": "BMW"}, "created"),
                                  "categories": stated(["automotive.ev_charging"], "research"),
                                  "markets": stated(["IE"], "research")}}}
    _, ch, _ = Researcher(DOC, "3", clan, "t@1.0", caps_for(store), ["media_spend"], ["IE"],
                          ["automotive.ev_charging"]).run()
    return dict(clan, facts=ch["facts_append"])


def answering(missing=(), figure=False):
    def r(p):
        pid = p["pins"][0]["id"]
        s = [{"text": "Spend leans on the channel the research names.", "cites": [pid]}]
        if figure:
            s.append({"text": "It is 87% of all spend.", "cites": [pid]})
        return {"sentences": s, "missing": list(missing), "lens": p["lens"] or "media_spend", "topic": "Where spend goes"}
    return r


def ask(store, clan, q="Where does the money go?", lens="media_spend", jev=None, model=None, research=None, about=None):
    caps = caps_for(store, model=model or FakeModel({"ask_answer": answering()}), research=research, jev=jev)
    return Asker(DOC, "3", clan, "t@1.0", caps, q, lens, SETTINGS, about=about).run()


def test_an_answer_the_facts_hold_is_written_in_its_section_without_a_search(store):
    clan = researched(store)
    research, jev = FakeResearch(), FakeJev(0.83)
    result, change, _ = ask(store, clan, jev=jev, research=research)
    assert research.calls == [] and not result["searched"]
    rec = next(iter(change["data_patch"]["asks"].values()))
    assert rec["lens"] == "media_spend" and rec["in_section"] and rec["status"] == "answered"
    assert rec["answer"][0]["cites"] and not rec["searched"] and rec["new_facts"] == []
    assert "0.83" not in str(rec)  # jev's scores are never on the page
    acts = [d["action"] for d in change["decisions"]]
    assert acts == ["check_answer", "ask_research"]
    assert "0.83" in str(change["decisions"][0]["reasoning"])  # they are in the record
    assert all(t.endswith(f"#asks[{rec['id']}]") for d in change["decisions"] for t in d["targets"])
    assert change["facts_append"] == [] and "selection" not in change["data_patch"]


def test_when_jev_says_it_does_not_answer_the_researchers_search_with_the_question(store):
    clan = researched(store)
    research, jev = FakeResearch(), FakeJev(0.2, 0.7)
    result, change, _ = ask(store, clan, q="What share of spend is on TV?", jev=jev, research=research)
    assert research.calls == [("media_spend", "IE")] and result["searched"]
    rec = next(iter(change["data_patch"]["asks"].values()))
    assert rec["searched"] and rec["status"] == "answered" and len(jev.calls) == 2
    acts = [d["action"] for d in change["decisions"]]
    assert acts[0] == "check_answer" and acts[-1] == "ask_research" and "research_run" in acts
    # a search on one question is not the lens's run: its runs, coverage and gaps stay
    assert not set(change["data_patch"].get("selection") or {}) - {"contested"}
    for d in change["decisions"]:
        assert not [t for t in d["targets"] if "#selection.lenses_run" in t or "#selection.coverage" in t]


def test_without_jev_what_the_answer_says_is_missing_decides(store):
    clan = researched(store)
    r1 = FakeResearch()
    _, ch1, _ = ask(store, clan, research=r1, model=FakeModel({"ask_answer": answering(missing=["TV share of spend"])}))
    # still partial after the first search: a second one, on what the answer says is missing
    assert r1.calls == [("media_spend", "IE"), ("media_spend", "IE")]
    rec = next(iter(ch1["data_patch"]["asks"].values()))
    assert len(rec["searches"]) == 2 and "Specifically: TV share of spend" in rec["searches"][1]["focus"]
    assert rec["web_sources"] >= 1
    r2 = FakeResearch()
    _, change, _ = ask(store, clan, research=r2)
    assert r2.calls == []
    assert "Not checked by jev" in str(change["decisions"][0]["reasoning"])


def test_a_sentence_with_a_figure_nothing_cited_holds_is_dropped(store):
    clan = researched(store)
    _, change, _ = ask(store, clan, jev=FakeJev(0.9), model=FakeModel({"ask_answer": answering(figure=True)}))
    rec = next(iter(change["data_patch"]["asks"].values()))
    assert len(rec["answer"]) == 1 and "87" not in str(rec["answer"])


def test_a_question_outside_the_sections_gets_its_own(store):
    clan = researched(store)
    _, change, _ = ask(store, clan, q="Are there grants for home chargers?", lens=None, jev=FakeJev(0.9))
    rec = next(iter(change["data_patch"]["asks"].values()))
    assert not rec["in_section"] and rec["topic"] == "Where spend goes" and rec["lens"] == "media_spend"


def test_the_question_is_checked_before_any_job(store):
    clan = researched(store)
    with pytest.raises(TaskError):
        validate(clan, {"question": "  "})
    with pytest.raises(TaskError):
        validate(clan, {"question": "Why?", "lens": "astrology"})
    assert validate(clan, {"question": " Why? "}) == ("Why?", None, None)


def uncategorised():
    """A campaign whose category was skipped: a brand and a market, no category."""
    return {"id": DOC, "version": "3", "facts": [], "findings": [], "decision_chain": {"decisions": []},
            "data": {"campaign": {"brand": stated({"ref": "brand/mastercard", "name": "Mastercard"}, "created"),
                                  "markets": stated(["FR"], "research")}}}


def test_with_no_category_a_follow_up_question_and_the_lens_run_still_research(store):
    # UAT 2026-12-21 (a B2B brief whose category was skipped): research_lens and ask_research were refused
    # ("campaign.categories is absent: research cannot run"). They run about the brand, like the campaign's run.
    from napkin.pipeline.research import validate_research
    clan = uncategorised()
    assert validate(clan, {"question": "Why?"}) == ("Why?", None, None)
    lenses, markets, cats = validate_research(clan, {"lenses": ["media_spend"]})
    assert (lenses, markets, cats) == (["media_spend"], ["FR"], [])
    _, ch, _ = Researcher(DOC, "3", clan, "t@1.0", caps_for(store), lenses, markets, cats).run()
    assert ch["facts_append"] and {f["entity"] for f in ch["facts_append"]} == {"brand/mastercard"}
    clan = dict(clan, facts=ch["facts_append"])
    research, jev = FakeResearch(), FakeJev(0.2, 0.7)
    result, change, _ = ask(store, clan, q="What share of spend is on TV?", jev=jev, research=research)
    assert research.calls == [("media_spend", "FR")] and result["searched"]
    assert not any(f["entity"].startswith("category/") for f in change["facts_append"])
    # markets still gate research: there is nothing to look up without one
    no_market = uncategorised()
    del no_market["data"]["campaign"]["markets"]
    with pytest.raises(TaskError):
        validate_research(no_market, {})


def test_a_document_made_before_the_task_can_still_ask():
    clan = {"pipeline": {"tasks": {"compose_report": "compose_report@1"}}}
    mod, handler = registry.resolve("ask_research", clan)
    assert handler == "ask_research@1.0"


# -- about: the fact or finding the question was asked from ------------------------------------

def with_finding(clan, status="proposed"):
    pid = clan["facts"][-1]["id"]
    fi = {"id": "fi_ABOUT1", "statement": "Spend leans on one channel.", "lens": "media_spend", "cites": [pid],
          "status": status}
    return dict(clan, findings=[fi]), pid


def test_about_is_checked_against_the_document(store):
    clan, pid = with_finding(researched(store))
    assert validate(clan, {"question": "Is this right?", "about": pid}) == ("Is this right?", None, pid)
    assert validate(clan, {"question": "Is this right?", "about": "fi_ABOUT1"})[2] == "fi_ABOUT1"
    for about in ("f_NOPE", "fi_NOPE", "src_1", 7, ""):
        with pytest.raises(TaskError):
            validate(clan, {"question": "Is this right?", "about": about})
    # a fact a person excluded, and a rejected finding, are out of use
    out = dict(clan, data=dict(clan["data"], selection={"excluded": [{"fact_id": pid}]}))
    with pytest.raises(TaskError):
        validate(out, {"question": "Is this right?", "about": pid})
    with pytest.raises(TaskError):
        validate(out, {"question": "Is this right?", "about": "fi_ABOUT1"})
    rej, _ = with_finding(researched(store), status="rejected")
    with pytest.raises(TaskError):
        validate(rej, {"question": "Is this right?", "about": "fi_ABOUT1"})


def test_the_fact_asked_about_leads_the_evidence_and_the_prompt_names_it(store):
    clan = researched(store)
    last = clan["facts"][-1]["id"]
    seen = []

    def r(p):
        seen.append(p)
        return answering()(p)
    _, change, _ = ask(store, clan, q="Is this figure current?", jev=FakeJev(0.9), about=last,
                       model=FakeModel({"ask_answer": r}))
    assert seen[0]["about"] == last and seen[0]["pins"][0]["id"] == last
    rec = next(iter(change["data_patch"]["asks"].values()))
    assert rec["about"] == last
    assert rec["in_report"] is False  # under the fact until a person adds it
    # grounded on it: the answer cites the item asked about
    assert last in rec["answer"][0]["cites"]


def test_a_finding_asked_about_leads_with_what_it_cites(store):
    clan, pid = with_finding(researched(store))
    seen = []

    def r(p):
        seen.append(p)
        return answering()(p)
    _, change, _ = ask(store, clan, q="Why does it say that?", jev=FakeJev(0.9), about="fi_ABOUT1",
                       model=FakeModel({"ask_answer": r}))
    assert seen[0]["about"] == "fi_ABOUT1" and seen[0]["findings"][0]["id"] == "fi_ABOUT1"
    assert seen[0]["pins"][0]["id"] == pid
    assert next(iter(change["data_patch"]["asks"].values()))["about"] == "fi_ABOUT1"


def test_without_about_the_record_says_none(store):
    clan = researched(store)
    seen = []

    def r(p):
        seen.append(p)
        return answering()(p)
    _, change, _ = ask(store, clan, jev=FakeJev(0.9), model=FakeModel({"ask_answer": r}))
    assert seen[0]["about"] is None
    rec = next(iter(change["data_patch"]["asks"].values()))
    assert rec["about"] is None and rec["in_report"] is True


# Owner, 2026-11-12: a question on a fact can not take longer than a whole brief or research (about 3 minutes).
def test_with_too_little_time_left_no_search_starts_and_the_answer_is_written(store, monkeypatch):
    import napkin.pipeline.ask as ask_mod
    clan = researched(store)
    monkeypatch.setattr(ask_mod, "ASK_BUDGET_S", 10.0)  # under SEARCH_NEEDS_S from the start
    research, jev = FakeResearch(), FakeJev(0.2)
    result, change, _ = ask(store, clan, q="What share of spend is on TV?", jev=jev, research=research)
    assert research.calls == [] and not result["searched"]
    rec = next(iter(change["data_patch"]["asks"].values()))
    assert rec["status"] == "partial" and rec["answer"] and not rec["searched"]
    assert rec["searches"] == [{"focus": "What share of spend is on TV?", "sources": 0, "urls": [], "facts": 0,
                                "skipped": "out of time"}]


class SlowResearch(FakeResearch):
    def __init__(self, secs):
        super().__init__()
        self.secs = secs

    def search(self, *a, **k):
        import time
        time.sleep(self.secs)
        return super().search(*a, **k)


def test_a_search_still_running_at_the_deadline_is_cut_to_a_gap(store):
    import time
    clan = researched(store)
    r = Researcher(DOC, "3", clan, "t@1.0", caps_for(store, research=SlowResearch(3.0)), ["media_spend"], ["IE"],
                   ["automotive.ev_charging"], seed="late", question_first=True)
    t0 = time.monotonic()
    res, ch, _ = r.run(focus="What share of spend is on TV?", deadline=time.monotonic() + 0.3)
    assert time.monotonic() - t0 < 2.0, "the run does not wait for the late unit"
    assert ch["facts_append"] == []
    run = next(d for d in ch["decisions"] if d["action"] == "research_run")
    assert "failed: out of time" in run["rationale"] and any("#selection.gaps[" in t or t.startswith("selection.gaps[")
                                                             for t in run["targets"]), "the cut unit is a recorded gap"


# UAT round 6: an answer with no sentences and a missing list naming a year failed the whole ask
# ("reasoning.because[1] states a figure and cites nothing"). The check rests on the ask itself.
def test_nothing_to_cite_and_a_year_in_what_is_missing_still_answers(store):
    clan = researched(store)
    empty = lambda p: {"sentences": [], "missing": ["the 2024 figure for TV share"], "lens": "media_spend", "topic": "TV"}
    result, change, _ = ask(store, clan, q="What share of spend is on TV?", jev=FakeJev(0.1),
                            model=FakeModel({"ask_answer": empty}))
    chk = change["decisions"][0]
    assert chk["action"] == "check_answer"
    for p in chk["reasoning"]["because"]:
        assert p.get("cites"), p
    assert any("#asks[" in c for p in chk["reasoning"]["because"] for c in p["cites"])
    assert result["status"] in ("partial", "not_found")


# -- a question about the fact itself: its quote, its source, its date (UAT round 12, 2026-11-13) --------

OATLY = "f_A5563F579269124A6011D028"
QUOTE = ("In late 2023 the Advertising Standards Authority of Ireland upheld one of three complaints from the "
         "National Dairy Council and ruled that “But Made For Humans” could not run in Ireland again.")


def oatly_doc():
    fact = {"id": OATLY, "entity": "brand/oatly", "key": "regulation.restriction.but_made_for_humans_banned_ie",
            "value": "Oatly is banned from using 'But Made For Humans' slogan in Ireland following ASAI ruling.",
            "unit": "text", "market": "IE", "as_of": "2023-12-01", "retrieved_at": "2026-11-12", "confidence": "low",
            "status": "active", "sources": ["src_40ea40b6ea4c9ac64244"], "quotes": {"src_40ea40b6ea4c9ac64244": QUOTE}}
    other = dict(fact, id="f_3B727D8359D100BFF3815BD7", key="regulation.restriction.other", value="Something else.",
                 quotes={"src_1": "Nothing dated."}, sources=["src_1"], as_of="2026-11-12")
    src = {"id": "src_40ea40b6ea4c9ac64244", "publisher": "Clearbox Communications", "title": "Oatly",
           "url": "https://clearboxcommunications.com/work/oatly", "retrieved_at": "2026-11-12", "published_at": None}
    return {"id": DOC, "version": "3", "facts": [other, fact], "findings": [], "sources": [src],
            "decision_chain": {"decisions": []},
            "data": {"campaign": {"brand": stated({"ref": "brand/oatly", "name": "Oatly"}, "created"),
                                  "categories": stated(["beverages.plant_milk"], "research"),
                                  "markets": stated(["IE"], "research")}}}


def test_a_question_about_a_fact_gets_its_quote_source_and_dates(store):
    seen = []

    def r(p):
        seen.append(p)
        return {"sentences": [{"text": "It is from late 2023: Clearbox Communications quotes the ASAI ruling.",
                               "cites": [OATLY]},
                              {"text": "It rests on 1 source, a ruling of 1 December 2023, so confidence is low.",
                               "cites": [OATLY]}],
                "missing": [], "lens": "regulation_clearance", "topic": "When and how sure"}
    _, change, _ = ask(store, oatly_doc(), q="What year is this from, and how sure are we of it?",
                       lens="regulation_clearance", jev=FakeJev(0.9), about=OATLY, model=FakeModel({"ask_answer": r}))
    fact = seen[0]["about_fact"]
    assert fact["id"] == OATLY and fact["as_of"] == "2023-12-01" and fact["confidence"] == "low"
    assert fact["source_count"] == 1
    assert fact["sources"] == [{"id": "src_40ea40b6ea4c9ac64244", "quote": QUOTE, "publisher": "Clearbox Communications",
                                "title": "Oatly", "url": "https://clearboxcommunications.com/work/oatly",
                                "published_at": None, "retrieved_at": "2026-11-12"}]
    assert "about_fact" in seen[0] and "never in a sentence" in SYSTEM
    rec = next(iter(change["data_patch"]["asks"].values()))
    # both sentences survive the cite check: the figures are in the fact's quote and dates
    assert [s["cites"] for s in rec["answer"]] == [[OATLY], [OATLY]] and rec["status"] == "answered"


def test_ids_written_in_a_sentence_are_not_figures_and_leave_its_text(store):
    def r(p):
        return {"sentences": [{"text": f"In late 2023 the ASAI ruled against the slogan ({OATLY}).", "cites": [OATLY]}],
                "missing": [], "lens": "regulation_clearance", "topic": "When"}
    _, change, _ = ask(store, oatly_doc(), q="What year is this from?", lens="regulation_clearance",
                       jev=FakeJev(0.9), about=OATLY, model=FakeModel({"ask_answer": r}))
    rec = next(iter(change["data_patch"]["asks"].values()))
    assert [s["text"] for s in rec["answer"]] == ["In late 2023 the ASAI ruled against the slogan."]


def test_a_figure_only_the_about_facts_quote_holds_needs_that_fact_cited(store):
    def r(p):
        return {"sentences": [{"text": "It was from late 2023.", "cites": ["f_3B727D8359D100BFF3815BD7"]}],
                "missing": [], "lens": "regulation_clearance", "topic": "When"}
    _, change, _ = ask(store, oatly_doc(), q="What year is this from?", lens="regulation_clearance",
                       jev=FakeJev(0.9), about=OATLY, model=FakeModel({"ask_answer": r}))
    assert next(iter(change["data_patch"]["asks"].values()))["answer"] == []


def test_a_search_keeps_the_off_list_fact_it_finds_and_the_answer_cites_it(store):
    """features/ask-keeps-found-facts: a question is mostly off the lenses' measure lists. What its search
    finds is pinned in the document only (kept_in_document, never a layer row), so the answer can cite it;
    before, it was only a note and the answer said nothing answers it."""
    clan = researched(store)

    def extract(p):
        s = p["sources"][0]
        return {"facts": [{"about": "category", "category": "automotive.ev_charging", "competitor": None,
                           "key_suffix": "x_rugby_sponsorship", "value_number": None,
                           "value_text": "rugby sponsorship", "value_boolean": None, "unit": "text", "as_of": None,
                           "market_specific": True,
                           "evidence": [{"source_id": s["source_id"], "quote": s["excerpts"][0]}]}],
                "not_found": []}

    def answer(p):
        x = [q["id"] for q in p["pins"] if ".x_" in (q["key"] or "")]
        return {"sentences": [{"text": "It sponsored rugby.", "cites": x[:1]}] if x else [],
                "missing": [] if x else ["the sponsorship"], "lens": "media_spend", "topic": "Sponsorship"}
    model = FakeModel({"extract_facts": extract, "ask_answer": answer})
    result, change, _ = ask(store, clan, q="What did BMW spend sponsoring rugby?", jev=FakeJev(0.9),
                            model=model)
    rec = change["data_patch"]["asks"][result["ask"]]
    kept = [f for f in change["facts_append"] if ".x_" in f["key"]]
    assert kept and rec["status"] == "answered" and rec["answer"][0]["cites"] == [kept[0]["id"]]
    assert set(rec["new_facts"]) >= {kept[0]["id"]}
    f = kept[0]
    assert f["kept_in_document"]["why"] and "origin" not in f and "version" not in f and f["quotes"]
    assert f["pin_reason"].startswith("found for a question")
    # a document pin meets the Research app's facts schema (the host checks every write against it)
    import json
    from pathlib import Path
    import jsonschema
    fs = json.loads((Path(__file__).resolve().parents[2] / "app/templates/campaign-research/facts.schema.json").read_text())
    errs = [e.message for e in jsonschema.Draft7Validator(fs).iter_errors({"facts": kept})]
    assert not errs, errs[:3]
    # never filed in the layers
    rows = store.open(SCOPE).facts("category", "category/automotive.ev_charging") if hasattr(store, "open") else []
    assert not any(".x_" in r["key"] for r in rows)
    # no note for it: it is a pin
    assert not [g for g in (change["data_patch"].get("selection") or {}).get("gaps") or [] if "x_rugby" in g["key"]]


# -- why what is missing is missing (owner, 2026-12-03) -------------------------------------------------------
# jev call 1 says answered / partly / not answered; call 2, on the final answer only, says for each missing item
# whether the sources read say anything about it. Nothing is said about where information exists.

def test_a_partial_answer_says_for_each_gap_whether_a_source_spoke_to_it(store):
    clan = researched(store)
    gaps_of = {}
    for speaks, cause in ((0.8, "unconfirmed"), (0.1, "no_source")):
        jev = FakeJev(0.2, speaks=speaks)
        result, change, _ = ask(store, clan, q="What share of spend is on TV?", jev=jev,
                                model=FakeModel({"ask_answer": answering(missing=["TV share of beer spend"])}))
        rec = change["data_patch"]["asks"][result["ask"]]
        assert rec["status"] == "partial" and rec["searched"]
        assert rec["gaps"] == [{"text": "TV share of beer spend", "cause": cause}]
        gaps_of[cause] = jev.calls[-1]
        # call 2 reads what the searches read, and asks only about the sources
        state, qs = jev.calls[-1]
        assert state["sources_read"] and list(qs) == ["m0"]
        assert "say anything about this: TV share of beer spend" in qs["m0"]["instructions"]["question"]
    # no claim about where information is: not on the page, not in the reasoning
    words = str(change).lower()
    assert "public" not in words and "client's own" not in words and "paid" not in words


def test_an_answered_question_makes_no_second_jev_call(store):
    clan = researched(store)
    jev = FakeJev(0.9)
    result, change, _ = ask(store, clan, jev=jev)
    rec = change["data_patch"]["asks"][result["ask"]]
    assert rec["status"] == "answered" and "gaps" not in rec
    assert all("status" in qs for _, qs in jev.calls)


def test_a_gap_nothing_was_searched_for_is_not_looked_into_yet_without_asking_jev(store, monkeypatch):
    import napkin.pipeline.ask as ask_mod
    monkeypatch.setattr(ask_mod, "SEARCH_NEEDS_S", 10_000.0)  # no time for a search
    clan = researched(store)
    jev = FakeJev(0.2)
    result, change, _ = ask(store, clan, jev=jev, model=FakeModel({"ask_answer": answering(missing=["TV share"])}))
    rec = change["data_patch"]["asks"][result["ask"]]
    assert rec["gaps"] == [{"text": "TV share", "cause": "not_searched"}]
    assert all("status" in qs for _, qs in jev.calls), "the search record decides it, not jev"


def test_without_jev_a_gap_carries_no_cause_it_cannot_show(store):
    clan = researched(store)
    result, change, _ = ask(store, clan, research=FakeResearch(),
                            model=FakeModel({"ask_answer": answering(missing=["TV share"])}))
    rec = change["data_patch"]["asks"][result["ask"]]
    assert rec["gaps"] == [{"text": "TV share", "cause": None}]


# -- searching when it should, and not burning the same empty search twice (UAT 2026-12-11) ------------

class GroundedJev(FakeJev):
    """FakeJev whose grounded score (call 1's noul) is `grounded`."""

    def __init__(self, *answers, grounded=0.9, **kw):
        super().__init__(*answers, **kw)
        self.grounded = grounded

    def ask(self, state, questions):
        out = super().ask(state, questions)
        if "grounded" in out:
            out["grounded"] = self.grounded
        return out


class EmptyResearch(FakeResearch):
    """A search that reads nothing; the service reports what it cost."""

    def __init__(self, cost=0.016):
        super().__init__()
        self.cost, self.queries = cost, []

    def search(self, query, lens, market, **kw):
        self.calls.append((lens, market))
        self.queries.append(query)
        return {"sources": [], "trace": {"backend": "fake", "queries": [query], "cost_usd": self.cost}}


class SeeingResearch(FakeResearch):
    """FakeResearch that keeps each query and reports a cost."""

    def __init__(self):
        super().__init__()
        self.queries = []

    def search(self, query, lens, market, **kw):
        self.queries.append(query)
        out = super().search(query, lens, market, **kw)
        out["trace"]["cost_usd"] = 0.02
        return out


GAPS_ON = SimpleNamespace(reuse_days=30, research_concurrency=2, ask_search_gaps=True, ask_grounded_min=0.5)
GAPS_OFF = SimpleNamespace(reuse_days=30, research_concurrency=2, ask_search_gaps=False, ask_grounded_min=0.5)


def asking(store, clan, q="What were the animated-story results?", jev=None, research=None, missing=(),
           settings=GAPS_ON, again=False, hint=None, lens="media_spend"):
    caps = caps_for(store, model=FakeModel({"ask_answer": answering(missing=missing)}), research=research, jev=jev)
    result, change, _ = Asker(DOC, "3", clan, "t@1.0", caps, q, lens, settings, again=again,
                              hint=hint).run()
    return result, change, next(iter(change["data_patch"]["asks"].values()))


def with_asks(clan, *recs):
    asks = dict((clan["data"].get("asks") or {}))
    asks.update({r["id"]: r for r in recs})
    return dict(clan, data=dict(clan["data"], asks=asks))


def test_an_answer_that_lists_what_it_lacks_searches_though_jev_says_answered(store):
    clan = researched(store)
    research = FakeResearch()
    result, change, rec = asking(store, clan, jev=GroundedJev(0.96), research=research,
                                 missing=["Any animated-story ad or its results"])
    assert research.calls and result["searched"] and rec["searched"]
    why = str(change["decisions"][0]["reasoning"])
    assert "Any animated-story ad or its results" in why and "the answer lists something it lacks" in why
    # the setting off: jev's status alone decides, as before
    r2 = FakeResearch()
    _, ch2, rec2 = asking(store, clan, jev=GroundedJev(0.96), research=r2, missing=["Any animated-story ad"],
                          settings=GAPS_OFF)
    assert r2.calls == [] and not rec2["searched"] and "found_nothing" not in rec2
    assert "jev's status decides" in str(ch2["decisions"][0]["reasoning"])


def test_an_answer_that_rests_little_on_what_it_cites_searches(store):
    clan = researched(store)
    research = FakeResearch()
    _, change, rec = asking(store, clan, jev=GroundedJev(0.96, grounded=0.24), research=research)
    assert research.calls and rec["searched"]
    why = str(change["decisions"][0]["reasoning"])
    assert "0.24" in why and "under the bar of 0.50" in why
    # grounded at the bar, answered, nothing missing: no search
    r2 = FakeResearch()
    _, _, rec2 = asking(store, clan, jev=GroundedJev(0.96, grounded=0.5), research=r2)
    assert r2.calls == [] and not rec2["searched"]


def test_a_search_that_adds_nothing_says_so_with_its_cost(store):
    clan = researched(store)
    research = EmptyResearch(cost=0.016)
    _, _, rec = asking(store, clan, jev=GroundedJev(0.96), research=research, missing=["Any animated-story ad"])
    assert rec["searched"] and rec["found_nothing"] is True and rec["new_facts"] == []
    # jev still says answered after the search, so one search was enough to try
    assert len(rec["searches"]) == 1 and rec["searched_cost"] == pytest.approx(0.016)
    assert rec["missing"] == ["Any animated-story ad"]
    # a search that found facts is not "nothing found"
    _, _, rec2 = asking(store, clan, jev=GroundedJev(0.2, 0.9), research=SeeingResearch(),
                        lens="market_structure")
    assert rec2["found_nothing"] is False and rec2["new_facts"] and rec2["searched_cost"] > 0


def test_the_same_question_after_an_empty_search_does_not_search_again(store):
    clan = researched(store)
    _, _, first = asking(store, clan, jev=GroundedJev(0.96), research=EmptyResearch(),
                         missing=["Any animated-story ad"])
    assert first["found_nothing"]
    clan2 = with_asks(clan, first)
    research = FakeResearch()
    # same words: case, punctuation and spacing do not matter
    result, change, rec = asking(store, clan2, q="  what were the ANIMATED story results ", jev=GroundedJev(0.96),
                                 research=research, missing=["Any animated-story ad"])
    assert research.calls == [] and not result["searched"] and not rec["searched"]
    assert rec["already_searched"] == {"at": first["answered_at"], "sources": 0, "searches": 1}
    assert "found_nothing" not in rec and rec["missing"] == ["Any animated-story ad"]
    why = str(change["decisions"][0]["reasoning"])
    assert "already searched, nothing found" in why and "does not search the same question again" in why
    # another lens, or other words, is another question
    r3 = FakeResearch()
    caps = caps_for(store, model=FakeModel({"ask_answer": answering(missing=["x"])}), research=r3,
                    jev=GroundedJev(0.96))
    Asker(DOC, "3", clan2, "t@1.0", caps, first["question"], "brands_positioning", GAPS_ON).run()
    assert r3.calls


def test_searching_again_with_a_pointer_leaves_out_what_was_read(store):
    clan = researched(store)
    q = "What were the animated-story results?"
    read = ["https://www.cso.ie/en/media_spend/ie", "https://www.simi.ie/media_spend-ie"]
    earlier = {"id": "ask_EARLIER1", "question": q, "lens": "media_spend", "in_section": True,
               "asked_lens": "media_spend", "searches": [{"focus": q, "sources": 2, "urls": read, "facts": 0}],
               "new_facts": [], "web_sources": 2, "searched": True, "found_nothing": True,
               "answer": [], "missing": ["Any animated-story ad"], "status": "not_found",
               "asked_at": "2026-12-11T10:00:00Z", "answered_at": "2026-12-11T10:00:04Z"}
    clan2 = with_asks(clan, earlier)
    held = FakeResearch()
    _, _, rec0 = asking(store, clan2, q=q, jev=GroundedJev(0.96), research=held, missing=["Any animated-story ad"])
    assert held.calls == [] and rec0["already_searched"]["sources"] == 2
    research = SeeingResearch()
    result, change, rec = asking(store, clan2, q=q, jev=GroundedJev(0.96), research=research,
                                 missing=["Any animated-story ad"], again=True, hint="Brand X's YouTube channel")
    assert research.calls and result["searched"] and "already_searched" not in rec
    assert all("Look in: Brand X's YouTube channel" in x for x in research.queries)
    assert all("Look in: Brand X's YouTube channel" in s["focus"] for s in rec["searches"])
    assert rec["again"] is True and rec["hint"] == "Brand X's YouTube channel"
    # the port cannot exclude pages: what earlier searches read is dropped before pinning, and counted
    assert rec["left_out"] >= 2 and not set(read) & {u for s in rec["searches"] for u in s["urls"]}
    assert rec["found_nothing"] is True and rec["new_facts"] == []
    assert "The person asked to search again, looking in: Brand X" in str(change["decisions"][0]["reasoning"])


def test_again_and_hint_are_checked():
    assert check_again({}) == (False, None)
    assert check_again({"again": True, "hint": "  a  site "}) == (True, "a site")
    for bad_inp in ({"again": "yes"}, {"hint": 7}, {"hint": "x" * 301}):
        with pytest.raises(TaskError):
            check_again(bad_inp)
