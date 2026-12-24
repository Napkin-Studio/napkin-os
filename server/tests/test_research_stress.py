"""What the Research stress test of 2026-12-24 found, one test (or a few) per finding: each failed before its
fix. Everything runs on the fakes: no model call, no search. The names are made up."""

import importlib.util
import re
from pathlib import Path

from napkin.rules import merge

from conftest import Server, contract_suite
from fakes import READ, FakeModel, FakeResearch
from test_no_halt import LABELLED, TONIC, MiniHost, drive, start

REPO = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("contract_test", contract_suite())
ct = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ct)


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


def test_a_research_run_cites_only_ids_the_document_holds(store):
    """The same on the job itself: after every change is applied, each id a research decision cites (in its
    reasoning and in its own `cites`) is a pin, a source a pin or a contested value rests on, a gap or an
    address on the document. The note's source is one the run read and nothing in the document rests on."""
    host = MiniHost(LABELLED, categories=TONIC)
    job = start(store, host, model=FakeModel(overrides={"extract_facts": unlisted_player_count}))
    assert drive(job, host)["state"] == "done"
    assert any("x_made_up_measure" in (g.get("note") or "") for g in host.data["selection"]["gaps"])
    known = held_ids(host)
    runs = [d for d in host.chain if d.get("action") == "research_run"]
    assert runs
    for d in runs + [d for d in host.chain if d.get("action") in ("research_merge", "open_contest")]:
        cited = [c for p in d["reasoning"]["because"] for c in p.get("cites") or []] + list(d.get("cites") or [])
        loose = [c for c in cited if c not in known and not c.startswith(host.doc + "#")]
        assert not loose, f"{d['action']} cites {loose}, which the document does not hold"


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
