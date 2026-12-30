"""Package 50: qa.issues in the document holds only slide ids the Deck page accepts.

A finished deck with slides held in the reserve (the ten-slide cap) was refused by the middleware with a 422: validate checks the reserve as it
checked the backup, so issues.json carried issues named ``rv-<type>-<hash>``, and run_state wrote them into qa.issues, whose slide id the
template allows only as ``sNN`` or ``deck``. A held slide is not presented, so its checks stay in the working files (issues.json,
validation.json, working_notes.md) and never reach the Review or the needs-you count; once a person asks for it (Make this slide), it is
built in under an ``sNN`` id and its issues count.

The guards below build real decks through run_deck and run_state.payload and validate what the document would receive against
app/templates/deck-maker/schema.json, so an id or field the engine writes and the page refuses fails here, not on a person's screen.
Offline, on the Lumen Water frames demo and the Fernley recording (invented clients). Run from ``engine/``.
"""
from __future__ import annotations

import json
import re
import shutil
from pathlib import Path

import pytest

from deck import inputs, issues as I, repair, run_state as rs, spec

jsonschema = pytest.importorskip("jsonschema")

TEMPLATE = json.loads((Path(__file__).resolve().parents[3] / "app" / "templates" / "deck-maker" / "schema.json").read_text())
ISSUE = TEMPLATE["properties"]["qa"]["properties"]["issues"]["additionalProperties"]
SLIDE_ID = re.compile(ISSUE["properties"]["slide"]["pattern"])
#: The document keys run_state.payload fills (``done`` goes into ``run``, as server.py hands it on).
DOC_KEYS = ("deck", "validation", "evidence", "report", "exports", "qa", "repair", "production")


def _errors(doc: dict) -> list:
    v = jsonschema.Draft7Validator({**TEMPLATE, "required": []})
    return sorted(f"{'/'.join(map(str, e.absolute_path))}: {e.message[:160]}" for e in v.iter_errors(doc))


def _loop_files(out: Path) -> tuple[dict, list]:
    """Round 0 of the repair loop as run_deck._repair writes it: the issues derived from validation.json (repair.I.derive), and a stamped
    qa.json. The build itself ran with --no-qa (no LibreOffice offline), so the rendered QA adds nothing; the validator's issues are the ones
    that name reserve slides."""
    deck = json.loads((out / "deck.json").read_text())
    iss = repair.I.derive(json.loads((out / "validation.json").read_text()), None, deck, None, 0)
    (out / "issues.json").write_text(json.dumps(iss, indent=1))
    (out / "qa.json").write_text(json.dumps({"slides": {}, "deck_sha": "0123abcd"}))
    return deck, iss


def _document(out: Path, stages: Path, inp) -> tuple[dict, dict]:
    """What the build writes into the document: run_state.payload's keys, and ``run`` from run_object with the payload's done line."""
    pay = rs.payload(out, json.loads((out / "report.json").read_text()), inp, live=False)
    doc = {k: pay[k] for k in DOC_KEYS if k in pay}
    doc["run"] = rs.run_object(state="done", stages=stages, summary=rs.inputs_summary(inp), cost=0, done=pay["done"],
                               validation={"errors": pay["validation"]["errors"], "warnings": pay["validation"]["warnings"]})
    return pay, doc


@pytest.fixture
def reserve_build(monkeypatch, demo_stages, build_demo, tmp_path):
    """The Lumen frames demo built with the ten-slide cap on (the production default), as ``(stages, out, inp)``."""
    monkeypatch.setattr(spec, "RESERVE", True)
    st = tmp_path / "st"
    shutil.copytree(demo_stages, st)
    # the shipped look leaves the held audience slide clean (its empty blocks are gone), so these guards would prove nothing: a reference that
    # resolves to nothing raises unknown_ref on a held slide in any mode (the file copy is this test's own)
    b = json.loads((st / "b_storyline.json").read_text())
    b["audience"]["refs"] = [*b["audience"]["refs"], "brief:no_such_field"]
    (st / "b_storyline.json").write_text(json.dumps(b))
    out = build_demo(st, tmp_path / "one")
    return st, out, inputs.load(st / "brief_object.json")


def test_a_deck_with_reserve_slides_writes_a_document_the_deck_page_accepts(reserve_build):
    st, out, inp = reserve_build
    deck, iss = _loop_files(out)
    held = {it["id"] for it in deck["reserve"]}
    on_held = [i for i in iss if i["slide"] in held]
    assert held and on_held, "the fixture must raise checks on held slides, or this test proves nothing"
    pay, doc = _document(out, st, inp)
    assert _errors(doc) == []   # the whole document as the middleware validates it: no 422
    shown = pay["qa"]["issues"]
    assert shown and not {i["slide"] for i in shown.values()} & held
    assert all(i["slide"] == "deck" or i["slide"] in deck["slides"] for i in shown.values())
    assert set(shown) == {i["id"] for i in iss if i["slide"] not in held}   # every other issue is still there
    assert {i["id"] for i in json.loads((out / "issues.json").read_text())} >= {i["id"] for i in on_held}   # the working file keeps them
    assert pay["qa"]["summary"]["blocker"] + pay["qa"]["summary"]["major"] + pay["qa"]["summary"]["minor"] == sum(repair.counts(iss, deck).values())
    notes = (out / "working_notes.md").read_text()
    titles = {it["id"]: it.get("title") for it in deck["reserve"]}
    assert "Checks on slides held in the reserve" in notes and all(titles[i["slide"]] in notes for i in on_held)
    assert not any(f'({i["slide"]})' in notes for i in on_held), "UAT G5 (113): the slide's id is the build's, its title is the person's"


def test_a_held_slide_made_with_make_this_slide_counts_its_issues_under_its_slide_id(reserve_build, build_demo, tmp_path):
    """Make this slide (package 40, run.add_slides, run_deck --add-slide): the slide is built in under an sNN id, so the check that named it
    by its reserve id now names that slide, and the document carries and counts it."""
    st, out, inp = reserve_build
    deck, iss = _loop_files(out)
    by_held = {i["slide"]: i for i in iss if i["slide"] in {it["id"] for it in deck["reserve"]}}
    rid, before = next(iter(by_held.items()))
    title = next(it["title"] for it in deck["reserve"] if it["id"] == rid)
    out2 = build_demo(st, tmp_path / "two", "--add-slide", rid)
    deck2, _ = _loop_files(out2)
    sid = next(x for x in deck2["order"] if deck2["slides"][x].get("title") == title)
    assert SLIDE_ID.match(sid) and rid not in {it["id"] for it in deck2.get("reserve") or []}
    pay, doc = _document(out2, st, inp)
    assert _errors(doc) == []
    mine = [i for i in pay["qa"]["issues"].values() if i["slide"] == sid]
    assert any(i["check"] == before["check"] for i in mine), "the held slide's finding follows it into the deck"


@pytest.mark.parametrize("cap", [True, False], ids=["reserve", "appendix"])
def test_every_slide_id_the_validator_writes_is_a_deck_slide_a_held_slide_or_the_deck(monkeypatch, demo_stages, build_demo, tmp_path, cap):
    """The guard on new ids: doc_issues keeps a deck slide's issues and drops a held slide's. Any other id the validator could write would be
    dropped silently, so it fails here instead; and every deck slide id is one the template's qa.issues accepts."""
    monkeypatch.setattr(spec, "RESERVE", cap)
    out = build_demo(demo_stages, tmp_path / "o")
    deck = json.loads((out / "deck.json").read_text())
    held = {it["id"] for it in deck.get("reserve") or []}
    assert all(SLIDE_ID.match(s) for s in deck["slides"]) and all(SLIDE_ID.match(s) for s in deck["order"])
    written = {f.get("slide") for f in json.loads((out / "validation.json").read_text())}
    assert written - set(deck["slides"]) - held - {None, I.DECK_KEY} == set()
    assert not held or not held & set(deck["slides"])
    if not cap:   # the appendix build: backup slides are deck slides, so their issues stay in the document (sNN ids)
        assert not held


def _issue_doc(tmp_path: Path, deck: dict, iss: list) -> dict:
    (tmp_path / "issues.json").write_text(json.dumps(iss))
    (tmp_path / "qa.json").write_text(json.dumps({"slides": {}, "deck_sha": "x"}))
    return rs.repair_payload(tmp_path, deck, {})


def test_every_field_the_issue_adapters_can_write_is_one_the_template_accepts(tmp_path):
    """The guard on fields: every check name, both levels, every source path (validator, image guard, rendered QA through deck.order), a
    slot, an over-long message, evidence with an extra key, every status and every round the loop writes, and slide ids of every kind the
    adapters meet (a deck slide, none, the deck key, a held slide, a qa.json key past the order, a key that is no number)."""
    deck = {"order": ["s01", "s02", "s03"], "meta": {}, "reserve": [{"id": "rv-idea-0123abcd", "title": "Held"}],
            "slides": {x: {"type": "idea", "status": "drafted", "title": x, "blocks": []} for x in ("s01", "s02", "s03")}}
    long = "x" * 400
    findings, qa = [], {"slides": {}}
    for n, check in enumerate(spec.ISSUE_CHECKS):
        for level in spec.ISSUE_LEVELS:
            findings.append({"check": check, "level": level, "message": long, "slide": [None, "s01", "rv-idea-0123abcd", "deck"][n % 4],
                             "slot": "body" if n % 2 else None, "evidence": {"measured": n, "limit": 1, "unit": "words", "box": [1, 2]}})
        qa["slides"].setdefault(["1", "3", "9", "deck", "x"][n % 5], []).append({"check": check, "level": "warn", "message": f"'slot:points' text {check}"})
    iss = I.derive(findings, qa, deck)
    for n, i in enumerate(iss):
        i["status"] = spec.ISSUE_STATUSES[n % len(spec.ISSUE_STATUSES)]
        i["round"] = n % (spec.REPAIR_MAX_ROUNDS + 1)
    assert {i["source"] for i in iss} == {"validate", "image_guard", "qa_render"} and any(i["slide"] == "rv-idea-0123abcd" for i in iss)
    got = _issue_doc(tmp_path, deck, iss)
    assert _errors(got) == []
    assert {i["slide"] for i in got["qa"]["issues"].values()} == {"s01", "s03", "deck"}
    assert {i["check"] for i in got["qa"]["issues"].values()} == set(spec.ISSUE_CHECKS)


def test_without_the_filter_the_template_refuses_a_held_slides_issue(tmp_path):
    """The bug as it was: a reserve id in qa.issues is a schema error (so the filter, not a loosened schema, is what keeps the page working)."""
    issue = {"id": "i_0000000a", "round": 0, "slide": "rv-idea-0123abcd", "source": "validate", "check": "empty_slot", "level": "warn",
             "severity": "minor", "message": "m", "status": "open"}
    assert _errors({"qa": {"issues": {issue["id"]: issue}}})
    deck = {"order": ["s01"], "slides": {"s01": {"type": "title"}}, "meta": {}}
    assert _issue_doc(tmp_path, deck, [issue])["qa"]["issues"] == {}


def test_the_working_notes_say_a_check_without_the_build_ids():
    """UAT G5 (113): the downloaded working notes held 'rv-real_question-09306442', 'fi_ask_ask_01M9G64T68GB55002' and
    'f_TWNEGAPD22JN (consumer.x_gen_z_consideration.coca_cola)'."""
    from deck import run_deck
    deck = {"meta": {"requirement_coverage": {"table_id": "rv-requirement_trace-a71c9243", "rows": [{"id": "r1", "kind": "objective", "text": "Grow", "status": "unanswered"}]}},
            "reserve": [{"id": "rv-chart-b91ca5ba", "title": "Gen Z consideration belongs to global colas."}]}
    found = [{"slide": "rv-chart-b91ca5ba", "check": "fact_confidence", "message": "f_TWNEGAPD22JN (consumer.x_gen_z_consideration.coca_cola) is low-confidence research"},
             {"slide": "rv-chart-b91ca5ba", "check": "finding", "message": "fi_ask_ask_01M9G64T68GB55002 is answered, not verified; '1962' is cited by no ref on this slide"}]
    notes = run_deck.working_notes(deck, found)
    assert "rv-" not in notes and "fi_" not in notes and "f_TWN" not in notes, notes
    assert "- Gen Z consideration belongs to global colas: the research figure on gen z consideration, coca cola is low-confidence research" in notes
    assert "a research finding is answered, not verified; '1962' is cited by no source on this slide" in notes
    assert "Ask for the coverage table to build it." in notes
