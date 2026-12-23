"""What the engine hands the host must be what the host's schema takes (production-spinoff live test 2026-11-22: a finished, paid deck was
refused because two appendix tables ran past the schema's row cap and a QA rule id was missing from its enum)."""
from __future__ import annotations

import json
import re
from pathlib import Path

from jsonschema import Draft7Validator

from deck import assemble, profiles, spec
from deck.tests.test_core import TYPES, _brief_inp, _long_doc, _st
from deck import inputs

DECK = Path(__file__).resolve().parents[1]
TEMPLATE = json.loads((DECK.parents[1] / "app" / "templates" / "deck-maker" / "schema.json").read_text())


def _find(node, key, hits=None):
    hits = [] if hits is None else hits
    if isinstance(node, dict):
        for k, v in node.items():
            if k == key:
                hits.append(v)
            _find(v, key, hits)
    elif isinstance(node, list):
        for v in node:
            _find(v, key, hits)
    return hits


def _table_rows_cap() -> int:
    caps = [n["rows"]["maxItems"] for n in _find(TEMPLATE, "properties") if isinstance(n.get("kind"), dict) and n["kind"].get("const") == "table" and "rows" in n]
    assert caps
    return min(caps)


def _tables(deck):
    return [(sid, b) for sid in deck["order"] for b in (deck["slides"][sid] or {}).get("blocks", []) if b.get("kind") == "table"]


def test_the_long_trace_and_sources_tables_run_on_over_slides_inside_the_schema_cap():
    cap = _table_rows_cap()
    assert assemble.TABLE_DATA_ROWS + 1 <= cap
    inp = inputs.load(None, prompt_text=(TYPES / "tender_response" / "prompt.txt").read_text().strip())
    st = _st(TYPES / "tender_response")
    first = st["a"]["requirements"][0]
    st["a"]["requirements"] = st["a"]["requirements"] + [{**first, "id": f"r{i:03d}", "text": f"Extra requirement {i}"} for i in range(30)]
    deck = assemble.build(_long_doc(inp), st, client="Harbour", project="Recycling", profile=profiles.load("tender_response"))
    trace = [sid for sid in deck["order"] if deck["slides"][sid]["type"] == "requirement_trace"]
    assert len(trace) >= 4 and deck["slides"][trace[1]]["title"].endswith(", continued")
    assert all(len(b["rows"]) <= cap for _, b in _tables(deck))


def test_a_long_sources_list_is_split_into_slides_of_at_most_the_cap():
    cap = _table_rows_cap()

    class R:
        def source_key(self, ref):
            return ref, f"Source {ref}", ""

        def describe(self, ref):
            return ref

    refs = [f"doc:k{i}#p1" for i in range(20)]
    deck = {"order": ["s01"], "slides": {"s01": {"claims": [{"refs": refs}], "blocks": [], "notes": ""}}}
    slides = assemble._sources_slides(deck, R())
    assert len(slides) == 3 and all(len(s["blocks"][0]["rows"]) <= cap for s in slides)
    assert sum(len(s["blocks"][0]["rows"]) - 1 for s in slides) == 20
    assert len(assemble._sources_slides({"order": [], "slides": {}}, R())) == 1   # no source: still one slide


def test_every_check_id_the_engine_emits_is_in_the_host_schemas_rule_enum():
    enums = [n["enum"] for n in _find(TEMPLATE, "check") if isinstance(n, dict) and "enum" in n]
    assert enums
    emitted = set(spec.ISSUE_CHECKS) | set(re.findall(r'_add\(out, "([a-z_0-9]+)"', (DECK / "qa_render.py").read_text())) \
        | set(re.findall(r'\badd\("([a-z_0-9]+)", "(?:error|warn)"', (DECK / "validate.py").read_text()))
    assert "q_no_hole" in emitted
    for enum in enums:
        assert emitted <= set(enum), sorted(emitted - set(enum))


def _bullets_cap() -> int:
    """A bullets block becomes a slide's `list` slot, and the host caps that slot's items."""
    caps = [n["items"]["maxItems"] for n in _find(TEMPLATE, "properties") if isinstance(n.get("kind"), dict) and n["kind"].get("const") == "list" and "items" in n]
    assert caps
    return min(caps)


def _bullets(deck):
    return [(sid, b) for sid in deck["order"] for b in (deck["slides"][sid] or {}).get("blocks", []) if b.get("kind") == "bullets"]


def test_a_brief_with_many_open_questions_keeps_every_list_inside_the_schema_cap():
    # full-flow UAT 2026-11-23 (Ferncliff): 14 open questions put 10 on one slide and the host refused every deck at Check.
    cap = _bullets_cap()
    assert assemble.LIST_ITEMS <= cap
    from deck.tests.test_core import _build
    inp = _brief_inp()
    inp.open_questions = [{"question": f"Open question number {i}?", "why": "", "priority": "high"} for i in range(14)]
    deck = _build(inp)
    assert all(len(b["items"]) <= cap for _, b in _bullets(deck))
    # the production look (reserve on) holds the questions slide in the reserve behind the presented story: look in both
    q = [deck["slides"][sid] for sid in deck["order"] if deck["slides"][sid]["type"] == "questions"] \
        + [r["slide"] for r in deck.get("reserve") or [] if r.get("slide", {}).get("type") == "questions"]
    assert all(len(b["items"]) <= cap for r in deck.get("reserve") or [] for b in r.get("slide", {}).get("blocks", []) if b.get("kind") == "bullets")
    assert q and len(q[0]["blocks"][0]["items"]) == assemble.LIST_ITEMS
    assert all(f"Open question number {i}?" in q[0]["notes"] for i in range(assemble.LIST_ITEMS, 14))   # the rest, word for word


def test_many_open_items_run_on_over_appendix_slides_inside_the_schema_cap_and_lose_none():
    from deck import export_clean
    cap = _bullets_cap()
    slides = {f"s{i:02d}": assemble._slide("insight", f"Point {i}", [{"kind": "bullets", "items": [{"text": f"To confirm: claim {i}."}]}]) for i in range(1, 71)}
    deck = {"meta": {}, "order": list(slides), "slides": slides}
    res = export_clean.scrub(deck)
    assert res["items"] == 70
    added = [deck["slides"][sid] for sid in deck["order"] if deck["slides"][sid]["title"].startswith(export_clean.OPEN_TITLE)]
    assert len(added) == export_clean.OPEN_MAX // assemble.LIST_ITEMS and added[1]["title"].endswith(", continued")
    assert all(len(b["items"]) <= cap for _, b in _bullets(deck))
    carried = " ".join(str(s["blocks"]) + s.get("notes", "") for s in added)
    assert all(f"claim {i}." in carried for i in range(1, 71))


def test_the_engines_own_choices_and_the_stop_switch_are_what_the_host_schema_takes(tmp_path):
    """Package 39: run.auto (the gates the engine passed by itself, which History says as chosen by the deck builder) and
    inputs.stop_at_every_step (the Start switch) are in the deck schema, shaped as the engine writes and reads them."""
    from deck import autopick
    (tmp_path / autopick.FILE["territories"]).write_text(json.dumps({
        "territories": [{"id": "r1", "name": "Night shift"}, {"id": "r2", "name": "Small hours"}],
        "ranking": {"order": ["r1", "r2"], "reasons": {"r1": "Ranked first by the Territories judge", "r2": "Ranked second"}}}))
    (tmp_path / autopick.FILE["idea"]).write_text(json.dumps({"campaign_line": "Sleep is the new night out.", "how_it_answers": "It moves rest into the evening plan."}))
    assert autopick.record(tmp_path, "territories") and autopick.record(tmp_path, "idea")
    auto = autopick.view(tmp_path)
    assert set(auto["skipped"]) == {"territories", "idea"}
    run_schema = TEMPLATE["properties"]["run"]["properties"]
    assert "auto" in run_schema, "run.auto is in the deck schema"
    assert not list(Draft7Validator(run_schema["auto"]).iter_errors(auto))
    assert auto["approvals"]["territories"]["said"].startswith("Chosen by the deck builder, because ")
    stop = TEMPLATE["properties"]["inputs"]["properties"]["stop_at_every_step"]
    assert stop["type"] == "boolean"   # what server.validate_request accepts (test_autopick: test_stop_at_every_step_must_be_a_boolean)
