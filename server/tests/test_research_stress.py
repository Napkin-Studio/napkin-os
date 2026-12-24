"""What the Research stress test of 2026-12-24 found, one test (or a few) per finding: each failed before its
fix. Everything runs on the fakes: no model call, no search. The names are made up."""

import importlib.util
import re
from pathlib import Path

from conftest import Server, contract_suite
from fakes import FakeModel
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
