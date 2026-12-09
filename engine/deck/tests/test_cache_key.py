"""The cache key follows the upstream documents a request carries (brief, research, Production project, Brand Clan, Territories)."""
import copy
from pathlib import Path

from deck import server

HERE = Path(__file__).parent
BASE_INPUTS = {"prompt": {"text": "x", "client": "Acme", "project": "p", "agency": ""}, "kind": "agency", "format": "pitch"}


def _body(**extra):
    b = {"doc": "d", "inputs": copy.deepcopy(BASE_INPUTS),
         "brief_upstream": {"id": "b1", "data": {"client": "Acme", "objective": "sell more", "capture": {"built_at": "2026-12-01T10:00:00Z"}}},
         "members": {"facts": [{"id": "f1", "claim": "one", "retrieved_at": "2026-12-01"}], "findings": [], "sources": [], "decisions": []},
         "production_upstream": {"id": "p1", "data": {"app": "production-tool", "beats": {"b1": {"line": "open on the glass"}}}},
         "brand_upstream": {"id": "k1", "version": 2, "data": {"colours": {"primary": "#112233"}, "updated_at": "t1"}, "logos": {}}}
    b.update(extra)
    return b


def _key(body):
    req = server.validate_request(body, server.Settings({"NAPKIN_DECK_REPLAY": str(HERE)}))
    return server.inputs_key(req["inputs"], req)


def test_same_inputs_same_key():
    assert _key(_body()) == _key(_body())


def test_an_edited_brief_changes_the_key():
    b = _body()
    b["brief_upstream"]["data"]["objective"] = "sell much more"
    assert _key(b) != _key(_body())


def test_edited_research_production_or_brand_changes_the_key():
    base = _key(_body())
    r = _body(); r["members"]["facts"][0]["claim"] = "two"
    p = _body(); p["production_upstream"]["data"]["beats"]["b1"]["line"] = "open on the bottle"
    k = _body(); k["brand_upstream"]["data"]["colours"]["primary"] = "#445566"
    lg = _body(); lg["brand_upstream"]["logos"] = {"human/assets/brand/k1/logo.png": "AAAA"}
    keys = {_key(x) for x in (r, p, k, lg)}
    assert base not in keys and len(keys) == 4


def test_dropping_an_upstream_changes_the_key():
    b = _body(); del b["brand_upstream"]
    assert _key(b) != _key(_body())


def test_save_times_do_not_change_the_key():
    b = _body()
    b["brief_upstream"]["data"]["capture"]["built_at"] = "2026-12-05T09:00:00Z"
    b["brand_upstream"]["data"]["updated_at"] = "t2"
    b["brief_upstream"]["data"] = dict(reversed(list(b["brief_upstream"]["data"].items())))   # key order is not content
    assert _key(b) == _key(_body())


def test_a_deck_type_change_keeps_the_key():
    t = _body(); t["inputs"]["deck_type"] = {"id": "credentials", "by": "person", "at": "t"}
    u = _body(); u["inputs"]["deck_type"] = {"id": "agency_pitch", "by": "person", "at": "t2"}
    assert _key(t) == _key(u) == _key(_body())


def test_a_decision_the_engine_does_not_read_keeps_the_key():
    # approving a gate appends a decision to the carried chain: it must not open a fresh run folder (fix-deck-approval-loop)
    e = _body(); e["members"]["decisions"].append({"id": "dc_1", "kind": "edit", "by": "human:sai", "targets": ["deck#inputs.approvals"]})
    a = _body(); a["members"]["decisions"] = {"decisions": [{"id": "dc_2", "kind": "approve", "by": "human:sai"}]}   # wrapped form too
    assert _key(e) == _key(a) == _key(_body())


def test_a_verdict_or_classify_decision_changes_the_key():
    base = _key(_body())
    v = _body(); v["members"]["decisions"].append({"id": "dc_1", "kind": "verdict", "polarity": "bad", "targets": ["f1"]})
    c = _body(); c["members"]["decisions"].append({"id": "dc_2", "kind": "classify", "licence": {"exclusion": True}, "targets": ["b1#objective"]})
    both = _body(); both["members"]["decisions"] += [*v["members"]["decisions"], {"id": "dc_3", "kind": "edit"}]
    keys = {_key(x) for x in (v, c)}
    assert base not in keys and len(keys) == 2
    assert _key(both) == _key(v), "an edit beside a verdict counts only the verdict"


def test_a_request_with_no_upstream_keeps_the_old_key():
    assert server.inputs_key(BASE_INPUTS) == server.inputs_key(BASE_INPUTS, {"inputs": BASE_INPUTS})
    assert server.inputs_key(BASE_INPUTS) == server.inputs_key(BASE_INPUTS, _plain())


def _plain():
    return server.validate_request({"doc": "d", "inputs": BASE_INPUTS}, server.Settings({"NAPKIN_DECK_REPLAY": str(HERE)}))
