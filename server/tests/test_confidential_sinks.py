"""Confidential keeps a part out of Napkin's own knowledge layers, never out of a model call (the split mark,
features/confidential-means-napkin-never-sees.clan, Sai for Shrey 2026-11-29). Each layer writer reads `no_layers`."""

import hashlib
import json
import threading

from napkin.capabilities import Capabilities
from napkin.doc import Material
from napkin.model import ModelPort
from napkin.pipeline.research import KEPT_OUT_WRITE, Researcher

from fakes import FakeModel, FakeResearch

SCOPE = {"org": "org/test-agency", "brand": "brand/test"}
DOC = "11111111-2222-4333-8444-555555555555"
CAT = "beverages.soft_drinks"
STAT = "The market_structure indicator for IE stood at 41% in 2025."
CONFIDENTIAL = {"model": True, "export": True, "corpus": False, "no_rag": True, "no_layers": True,
                "no_training": True, "no_evals": True}


def material(text=f"Client deck. {STAT} More."):
    sha = "sha256:" + hashlib.sha256(text.encode()).hexdigest()
    return Material("mat_" + sha[7:17], text, "Client deck.pdf", "document", sha, False)


def classify(did, target, licence):
    return {"id": did, "kind": "classify", "agent": "human", "actor": "human:1", "action": "classify",
            "targets": [target], "licence": licence}


def clan(decisions=()):
    return {"id": DOC, "version": "3", "facts": [], "findings": [], "decision_chain": {"decisions": list(decisions)},
            "data": {"campaign": {}}}


class NoWeb(FakeResearch):
    def search(self, *a, **kw):
        return {"sources": [], "trace": {"backend": "fake", "queries": []}}


def run(store, decisions=(), web=None):
    seen = []
    model = FakeModel()
    inner = model.r_extract_facts

    def spy(p):
        seen.append(json.dumps(p))
        return inner(p)
    model.r_extract_facts = spy
    caps = Capabilities(handler="t@1.0", scope=SCOPE, model_port=ModelPort(model, "claude-opus-5", 30),
                        research_port=web or NoWeb(), layer_store=store, research_semaphore=threading.Semaphore(4))
    m = material()
    result, change, _ = Researcher(DOC, "3", clan(decisions), "t@1.0", caps, ["market_structure"], ["IE"], [CAT],
                                   materials=[m]).run()
    return m, change, seen


def layer_writes(store):
    return [(r.method, r.url.path, r.content.decode()) for r in store.service.requests if r.method == "POST"]


def test_an_unmarked_material_and_its_fact_reach_the_layers(store):
    m, change, seen = run(store)
    writes = layer_writes(store)
    assert any(p == "/v1/layers/sources" and m.sha in body for _, p, body in writes)
    assert any(p == "/v1/layers/facts" for _, p, _b in writes)
    assert [f["key"] for f in change["facts_append"]] == ["market.value_growth_yoy"]


def test_a_material_marked_confidential_is_read_by_the_model_but_never_written_to_the_layers(store):
    m = material()
    _, change, seen = run(store, [classify("d_CONF00001", f"{DOC}#materials[{m.id}]", CONFIDENTIAL)])
    assert any(STAT in s for s in seen), "the model still reads the marked material"
    writes = layer_writes(store)
    assert not any(m.sha in body for _, _p, body in writes), "the material is never recorded as a layer source"
    assert not any(p == "/v1/layers/facts" for _, p, _b in writes), "no fact resting on it is written"
    assert change["facts_append"] == []
    notes = [g["note"] for g in change["data_patch"]["selection"]["gaps"]]
    assert any(n.startswith(KEPT_OUT_WRITE) and "0.41" in n for n in notes), notes


def test_a_legacy_model_false_mark_keeps_the_material_out_of_the_layers_too(store):
    m = material()
    legacy = {"model": False, "export": True, "corpus": False}
    _, change, seen = run(store, [classify("d_OLD00001", f"{DOC}#materials[{m.id}]", legacy)])
    assert any(STAT in s for s in seen), "legacy model:false no longer keeps it from the model"
    assert not any(p == "/v1/layers/facts" for _, p, _b in layer_writes(store))


def test_a_rag_only_mark_does_not_keep_a_fact_out_of_the_layers(store):
    m = material()
    rag_only = {"model": True, "export": True, "corpus": False}          # a legacy RAG-only mark
    _, change, _ = run(store, [classify("d_RAG00001", f"{DOC}#materials[{m.id}]", rag_only)])
    assert [f["key"] for f in change["facts_append"]] == ["market.value_growth_yoy"]


def test_a_newer_unmark_on_the_same_material_lets_it_reach_the_layers(store):
    m = material()
    unmark = {"model": True, "export": True, "corpus": True, "no_rag": False, "no_layers": False,
              "no_training": False, "no_evals": False}
    chain = [classify("d_OPEN00001", f"{DOC}#materials[{m.id}]", unmark),
             classify("d_CONF00001", f"{DOC}#materials[{m.id}]", CONFIDENTIAL)]   # newest first
    _, change, _ = run(store, chain)
    assert [f["key"] for f in change["facts_append"]] == ["market.value_growth_yoy"]


def test_a_whole_document_mark_keeps_every_fact_of_the_run_out_of_the_layers(store):
    _, change, seen = run(store, [classify("d_DOC00001", DOC, CONFIDENTIAL)], web=FakeResearch())
    assert seen, "the research still runs and the model still reads"
    assert not any(p == "/v1/layers/facts" for _, p, _b in layer_writes(store))
    assert change["facts_append"] == []


def test_a_confirmed_category_marked_confidential_is_not_written_to_the_roster():
    from napkin.pipeline.campaign import CampaignJob
    job = CampaignJob.__new__(CampaignJob)
    job.doc = DOC
    job.W = {"campaign": {}}
    job.clan = {"decision_chain": {"decisions": [classify("d_CAT00001", f"{DOC}#campaign.categories",
                                                            CONFIDENTIAL)]}}
    assert job.roster_kept_out()
    job.clan = {"decision_chain": {"decisions": [classify("d_CAT00002", f"{DOC}#campaign.brand", CONFIDENTIAL)]}}
    assert not job.roster_kept_out()
    job.clan = {"decision_chain": {"decisions": []}}
    job.W = {"campaign": {}, "confidential_fields": ["campaign.categories"]}
    assert job.roster_kept_out()
