"""The seed run on local services: research in process when no research service
is set, a model cache that names the model, and the System 1 checker in shadow."""

from __future__ import annotations

import json

import pytest

from napkin.jev import JevError
from napkin.model_routes import Route
from napkin.seed import run, shadow
from napkin.seed.control import Control


class Port:
    """A JevPort stand-in: answers every question with p, or fails."""

    def __init__(self, p=0.8, error=False):
        self.p, self.error, self.asked = p, error, []

    def ask(self, state, questions):
        self.asked.append((state, questions))
        if self.error:
            raise JevError("laya did not answer")
        return {n: self.p for n in questions}


def test_screen_scores_each_page_from_its_top():
    port = Port(0.91234)
    out = shadow.screen(port, "cider market size", "IE",
                        [{"url": "https://a", "title": "A", "passages": [], "page": "x" * 5000},
                         {"url": "https://b", "title": "B", "passages": ["one", "two"], "page": "y" * 5000}])
    assert out == [{"url": "https://a", "p": 0.9123}, {"url": "https://b", "p": 0.9123}]
    assert len(port.asked[0][0]["page"]) == shadow.PAGE_CHARS
    assert port.asked[1][0]["page"] == "one two"
    assert set(port.asked[0][1]) == {"answers"}


def test_a_checker_that_fails_is_not_checked_never_a_verdict():
    assert shadow.screen(Port(error=True), "q", "IE", [{"url": "https://a", "page": "p"}]) == \
        [{"url": "https://a", "p": None}]
    assert shadow.fact(Port(error=True), {"key": "k", "value": 1}, [{"quote": "q"}]) is None


def test_fact_is_checked_against_its_quotes():
    port = Port(0.25)
    p = shadow.fact(port, {"key": "market.size", "value": 1.2e8, "unit": "eur", "market": "IE", "id": "f_x"},
                    [{"quote": "worth €120m"}, {"quote": "in 2025"}])
    assert p == 0.25
    state = port.asked[0][0]
    assert state["quote"] == "worth €120m … in 2025"
    assert state["fact"]["value"] == 1.2e8 and "id" not in state["fact"]


class Routes:
    def __init__(self, model):
        self.model = model

    def resolve(self, purpose, vision=False):
        return Route(model=self.model, effort="medium")


class Model:
    def __init__(self, model):
        self.routes = Routes(model)

    def call(self, purpose, system, payload, schema, **kw):
        return {"answer": self.routes.model}


def seeder(tmp_path, model):
    return run.Seeder(None, Model(model), None, "IE", {}, {}, None, Control(tmp_path))


def test_two_models_in_one_run_dir_never_share_answers(tmp_path):
    a = seeder(tmp_path, "gpt-oss-120b")._model("extract_category_facts", "sys", {"x": 1}, {}, 100)
    b = seeder(tmp_path, "qwen3-next-80b")._model("extract_category_facts", "sys", {"x": 1}, {}, 100)
    again = seeder(tmp_path, "gpt-oss-120b")._model("extract_category_facts", "sys", {"x": 1}, {}, 100)
    assert (a, b, again) == ({"answer": "gpt-oss-120b"}, {"answer": "qwen3-next-80b"}, {"answer": "gpt-oss-120b"})
    assert len(list((tmp_path / "cache").iterdir())) == 2


class Reached(Exception):
    pass


@pytest.fixture
def main_env(monkeypatch, tmp_path):
    """main() up to the database: what it built is recorded, then it stops."""
    for k in ("NAPKIN_RESEARCH_URL", "NAPKIN_RESEARCH_WEB", "NAPKIN_TAVILY_API_KEY", "NAPKIN_JEV_API_KEY",
              "TYPESAFE_API_KEY", "NAPKIN_JEV_BASE_URL"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv("NAPKIN_MODEL_API", "openai")
    monkeypatch.setenv("NAPKIN_MODEL_BASE_URL", "http://vllm.local/v1")
    monkeypatch.setattr(Control, "install_signals", lambda self: None)
    built = {}

    class Store:
        def __init__(self, dsn, org):
            pass

        def connect(self):
            raise Reached()

    class Web:
        screen = None

    def web_research(settings, model):
        built["web"] = Web()
        return built["web"]

    def jev(key, model, base_url):
        built["jev"] = (key, model, base_url)
        return Port()

    monkeypatch.setattr(run, "Store", Store)
    monkeypatch.setattr(run, "web_research", web_research)
    monkeypatch.setattr(run, "JevPort", jev)
    return built, ["--dsn", "postgresql://x", "--run-dir", str(tmp_path), "--verticals", "finance"]


def test_with_no_research_service_the_seed_researches_in_process(main_env, monkeypatch):
    built, argv = main_env
    monkeypatch.setenv("NAPKIN_RESEARCH_WEB", "searxng")
    with pytest.raises(Reached):
        run.main(argv)
    assert built["web"].screen is None and "jev" not in built


def test_shadow_screens_with_a_local_laya(main_env, monkeypatch):
    built, argv = main_env
    monkeypatch.setenv("NAPKIN_RESEARCH_WEB", "searxng")
    monkeypatch.setenv("NAPKIN_JEV_API_KEY", "local")
    monkeypatch.setenv("NAPKIN_JEV_MODEL", "laya")
    monkeypatch.setenv("NAPKIN_JEV_BASE_URL", "http://localhost:8000")
    with pytest.raises(Reached):
        run.main(argv + ["--shadow"])
    assert built["jev"] == ("local", "laya", "http://localhost:8000")
    assert built["web"].screen("q", "IE", [{"url": "https://a", "page": "p"}]) == [{"url": "https://a", "p": 0.8}]


def test_no_research_at_all_is_refused(main_env):
    _, argv = main_env
    with pytest.raises(SystemExit):
        run.main(argv)


def test_shadow_without_a_checker_is_refused(main_env, monkeypatch):
    _, argv = main_env
    monkeypatch.setenv("NAPKIN_RESEARCH_WEB", "searxng")
    with pytest.raises(SystemExit):
        run.main(argv + ["--shadow"])


def unit(leaf, lens="market_structure", **kw):
    row = {"leaf": leaf, "lens": lens, "phase": "facts", "cell": "facts written", "searches": 2,
           "passages_kept": 3, "passages_dropped": 1, "facts_proposed": 3, "facts_rejected": {}, "outcomes": {},
           "error": None, "seconds": 60.0, "laya": None}
    row.update(kw)
    return row


def test_report_counts_the_last_try_of_each_unit_and_scores_the_shadow(tmp_path):
    from napkin.seed import report
    rows = [
        unit("finance.banks", cell="waiting", left_for_next_run=True, error="research: SearXNG returned 429"),
        unit("finance.banks", outcomes={"created": 2}, facts_rejected={"no value": 1}, laya={
            "pages": [{"url": "a", "p": 0.9, "chosen": True}, {"url": "b", "p": 0.2, "chosen": False},
                      {"url": "c", "p": 0.6, "chosen": False}, {"url": "d", "p": None, "chosen": False}],
            "facts": [{"fact": "f_1", "key": "market.size", "value": 5, "unit": "eur", "quotes": ["q1"], "p": 0.8},
                      {"fact": "f_2", "key": "market.size", "value": 6, "unit": "eur", "quotes": ["q2"], "p": 0.1}]}),
        unit("qsr.burgers", error="ResearchError: SearXNG found nothing (unresponsive: google)", cell=None),
    ]
    (tmp_path / "units.jsonl").write_text("\n".join(json.dumps(r) for r in rows) + "\nnot json\n")
    out = report.report(report.rows_of(tmp_path / "units.jsonl"))
    assert out["units"] == {"facts_done": 1, "cells_written": 0, "failed": 1, "left_for_next_run": 0}
    assert out["facts"]["written"] == 2 and out["facts"]["rejected"] == {"no value": 1}
    assert out["research"]["gaps"] == {"SearXNG found nothing": 1}
    assert out["shadow"]["pages"] == {"scored": 3, "chosen": 1, "auc_chosen_vs_not": 1.0, "agree_at_0_5": 0.6667}
    assert out["shadow"]["facts"]["below_0_5"] == 1
    assert report.main(["--run-dir", str(tmp_path), "--sample", "5"]) == 0
    lines = (tmp_path / "handcheck.csv").read_text().splitlines()
    assert lines[0].endswith("laya_p,laya_filing_p,correct,filed_correctly") and len(lines) == 3


# -- keyword queries for SearXNG ----------------------------------------------------------------

from napkin.websearch import WebResearch  # noqa: E402


class FakeWeb(WebResearch):
    """A WebResearch on SearXNG that answers from a list and records what it was asked."""

    def __init__(self, sources=None):
        self.searxng_url = "http://searx"
        self.sources, self.calls = sources or [], []

    def search(self, query, lens, market, entity=None, category=None, max_sources=6, attribution=None,
               search_terms=None, any_category=False):
        self.calls.append({"query": query, "terms": search_terms, "any_category": any_category})
        return {"sources": self.sources, "trace": {"candidates": len(self.sources)}}


def keyword_seeder(tmp_path, research):
    return run.Seeder(None, Model("m"), research, "IE", {}, {}, None, Control(tmp_path))


def row():
    return {"laya": None}


def test_the_keywords_are_the_leaf_the_place_the_topic_and_the_year(tmp_path):
    s = keyword_seeder(tmp_path, FakeWeb())
    assert s._terms("Mobile networks", "players and shares: the leading players, their market shares", "market_structure") \
        == "Mobile networks Ireland players and shares market 2025"
    assert s._terms("Fast food", "spend by channel: TV, radio, outdoor, digital", "media_spend") \
        == "Fast food Ireland spend by channel advertising 2025"
    # the lens word is not repeated when the topic already says it
    assert s._terms("Mortgages", "total and category advertising spend, and its growth", "media_spend") \
        == "Mortgages Ireland total and category advertising spend and its growth 2025"


def test_a_searxng_search_is_asked_the_keywords_and_the_model_keeps_the_question(tmp_path):
    web = FakeWeb([{"url": "https://a", "excerpts": ["x"]}])
    s = keyword_seeder(tmp_path, web)
    s._search("a long question with sources to try first", "market_structure", "telco.mvnos", 6, row(),
              terms="MVNOs Ireland market 2025")
    assert web.calls == [{"query": "a long question with sources to try first", "terms": "MVNOs Ireland market 2025",
                          "any_category": True}]


def test_a_changed_gate_is_a_new_search_and_the_same_one_is_cached(tmp_path):
    web = FakeWeb([{"url": "https://new", "excerpts": ["x"]}])
    s = keyword_seeder(tmp_path, web)
    s._search("the question", "market_structure", "telco.mvnos", 6, row(), terms="MVNOs Ireland market 2025")
    s._search("the question", "market_structure", "telco.mvnos", 6, row(), terms="MVNOs Ireland market 2025")
    assert len(web.calls) == 1                         # the second came from the cache
    from napkin.seed import run as r
    old = r.SELECT_SEED
    r.SELECT_SEED = old + " changed"
    try:
        s._search("the question", "market_structure", "telco.mvnos", 6, row(), terms="MVNOs Ireland market 2025")
    finally:
        r.SELECT_SEED = old
    assert len(web.calls) == 2                         # a different gate text searches again


def test_refresh_is_off_unless_asked_for(tmp_path):
    class St:
        def cell_state(self, conn, leaf, lens, market):
            return ("fresh", "old summary")

        def connect(self):
            class C:
                def rollback(self): pass
                def close(self): pass
                def commit(self): pass
            return C()
    s = run.Seeder(St(), Model("m"), None, "IE", {"a.x": "X"}, {}, None, Control(tmp_path))
    assert s.unit_cell("a.x", "market_structure")["cell"] == "skipped (fresh)"
    s2 = run.Seeder(St(), Model("m"), None, "IE", {"a.x": "X"}, {}, None, Control(tmp_path), refresh=True)
    assert s2.refresh is True


def test_a_research_service_is_not_given_keywords(tmp_path):
    class Service:
        calls = []

        def search(self, query, lens, market, **kw):
            Service.calls.append(kw)
            return {"sources": [], "trace": {}}
    s = keyword_seeder(tmp_path, Service())
    s._search("q", "market_structure", "telco.mvnos", 6, row(), terms="MVNOs Ireland market 2025")
    assert "search_terms" not in Service.calls[0]


# -- facts filed by category -----------------------------------------------------------------------

class FileModel(Model):  # noqa
    """Answers the extraction call with the given facts."""

    def __init__(self, facts):
        super().__init__("m")
        self.facts = facts


def test_the_extraction_is_offered_every_category_and_none(tmp_path):
    seen = {}

    class Spy(run.Seeder):
        def _model(self, purpose, system, payload, schema, max_tokens):
            seen.update(payload=payload, schema=schema, system=system)
            return {"facts": []}
    s = Spy(None, Model("m"), None, "IE", {"a.x": "X", "b.y": "Y"}, {}, None, Control(tmp_path))
    s._extract_write(None, "a.x", "market_structure", "X", "q", [], [{"key": "market.size", "units": ["eur"],
                     "cardinality": "one", "qualifier": "none", "definition": "d"}], {"facts_rejected": {}, "facts_proposed": 0,
                     "outcomes": {}, "filed": {"same": 0, "other": 0, "none": 0}, "measures_proposed": 0,
                     "laya": None})
    assert [c["code"] for c in seen["payload"]["categories"]] == ["a.x", "b.y"]
    enum = seen["schema"]["properties"]["facts"]["items"]["properties"]["category"]["enum"]
    assert enum == ["a.x", "b.y", "none"]
    assert "CATEGORY" in seen["system"]


class FakeStore:
    def __init__(self):
        self.appended = []

    def append(self, conn, fact, evidence, decision):
        self.appended.append(fact["entity"])
        return {"outcome": "created", "fact": fact["id"]}


class FakeConn:
    def transaction(self):
        import contextlib
        return contextlib.nullcontext()


def filing_row():
    return {"facts_rejected": {}, "facts_proposed": 0, "outcomes": {}, "measures_proposed": 0,
            "filed": {"same": 0, "other": 0, "none": 0}, "laya": None}


def a_fact(category, number):
    return {"key_suffix": "size", "proposed_key": None, "qualifier": None, "value_number": number,
            "value_text": None, "value_boolean": None, "unit": "count", "period_start": None, "period_end": None,
            "period_basis": None, "market": "IE", "market_basis": "stated", "category": category,
            "evidence": [{"source_id": "s0", "excerpt_index": 0, "quote": f"There were {number} brands"}]}


def test_facts_are_filed_under_the_category_the_model_names_and_the_rest_is_counted(tmp_path):
    store = FakeStore()
    facts = [a_fact("b.y", 37), a_fact("a.x", 38), a_fact("none", 39), a_fact("zzz", 40)]

    class Seeded(run.Seeder):
        def _model(self, purpose, system, payload, schema, max_tokens):
            return {"facts": facts}
    s = Seeded(store, Model("m"), None, "IE", {"a.x": "X", "b.y": "Y"}, {}, None, Control(tmp_path))
    srcs = [{"sid": "s0", "url": "https://x", "publisher": "P", "published_at": None,
             "excerpts": ["There were 37 brands in 2025. There were 38 brands. 39. 40."], "excerpt_ids": ["exc_1"]}]
    measures = [{"key": "market.size", "units": ["count"], "cardinality": "one", "qualifier": "none", "definition": "d"}]
    row = filing_row()
    written = s._extract_write(FakeConn(), "a.x", "market_structure", "X", "q", srcs, measures, row)
    assert store.appended == ["category/b.y", "category/a.x"]
    assert row["filed"] == {"same": 1, "other": 1, "none": 1}
    assert row["facts_rejected"] == {"unknown category": 1}
    assert sorted(srcs[0]["filed"]) == ["a.x", "b.y"]
    assert [w["filed_leaf"] for w in written] == ["b.y", "a.x"]


def test_a_cell_leaves_out_a_source_whose_facts_were_all_filed_elsewhere(tmp_path):
    s = keyword_seeder(tmp_path, FakeWeb())
    s._save_srcs("a.x", "market_structure", [
        {"sid": "s0", "filed": ["b.y"]}, {"sid": "s1", "filed": ["a.x", "b.y"]}, {"sid": "s2"}])
    assert [x["sid"] for x in s._cell_sources("a.x", "market_structure")] == ["s1", "s2"]


# -- Claude as the fallback when the local model fails ----------------------------------------------

from napkin.model import ModelError  # noqa: E402


class Failing(Model):
    def call(self, purpose, system, payload, schema, **kw):
        raise ModelError("the model's answer was not valid", kind="invalid_output")


class FakeClaude:
    model, cost, calls = "sonnet", 0.0, 0

    def ask(self, system, payload, schema):
        FakeClaude.calls += 1
        return {"facts": [{"from": "claude"}]}


def test_when_the_local_model_fails_claude_answers_and_the_answer_is_cached(tmp_path):
    FakeClaude.calls = 0
    s = run.Seeder(None, Failing("m"), None, "IE", {}, {}, None, Control(tmp_path), fallback=FakeClaude())
    assert s._model("extract_category_facts", "sys", {"a": 1}, {}, 100) == {"facts": [{"from": "claude"}]}
    assert s._model("extract_category_facts", "sys", {"a": 1}, {}, 100) == {"facts": [{"from": "claude"}]}
    assert FakeClaude.calls == 1                       # the second call came from the cache, at no cost


def test_without_the_fallback_a_local_failure_is_still_a_failure(tmp_path):
    s = run.Seeder(None, Failing("m"), None, "IE", {}, {}, None, Control(tmp_path))
    with pytest.raises(ModelError):
        s._model("extract_category_facts", "sys", {"a": 1}, {}, 100)


def test_claude_is_not_asked_when_the_local_model_answers(tmp_path):
    FakeClaude.calls = 0
    s = run.Seeder(None, Model("m"), None, "IE", {}, {}, None, Control(tmp_path), fallback=FakeClaude())
    s._model("extract_category_facts", "sys", {"a": 1}, {}, 100)
    assert FakeClaude.calls == 0
