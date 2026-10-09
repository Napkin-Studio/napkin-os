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
    assert lines[0].endswith("laya_p,correct") and len(lines) == 3
