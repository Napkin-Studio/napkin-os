"""The Deck problems found in the 11-12 Dec 2026 UAT runs (features/uat-dec-deck.clan; triage uat-triage-2026-12-13).

One test per problem number, each failing on the code before the fix. No model call and no client material: the inputs are invented.
#27 (a stale storyline edit re-holds gate 1) is in test_deck_beat_editor.py, #111 (the routes table) in test_territories_upstream.py,
#66 in app/tests/deckMaker.test.ts and the Production side of #65 in production-tool/web/src/stages/imageEditor/apply.test.ts.
Run from ``engine/``: ``PYTHONPATH=. python3 -m pytest -q deck/tests/test_uat_dec_deck.py``.
"""
from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

import pytest

from deck import assemble, from_production as fp, imagegen, inputs, spec
from visuals import style as vstyle

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE / "fixtures" / "production_demo"))
import make_bundle as mb   # noqa: E402


def _inp(prompt: str = "", findings: dict | None = None, docs: dict | None = None):
    inp = inputs.load(None, prompt_text=prompt)
    inp.findings.update(findings or {})
    inp.docs.update(docs or {})
    return inp


# ---------------------------------------------------------------- #28: a slide count used as a place is not a limit

@pytest.mark.parametrize("prompt", [
    "Put the offer and the prices in the last 3 slides.",
    "In the first 2 slides say who we are; the final 2 slides are the ask.",
])
def test_a_slide_count_that_names_a_place_in_the_deck_is_not_a_limit(prompt):
    assert assemble._limits_in(prompt, True) == []
    assert assemble.stated_limit(_inp(prompt)) is None


def test_a_slide_count_said_as_the_decks_length_is_still_a_limit():
    assert assemble._limits_in("Make it 10 slides, with the prices in the last 3 slides.", True) == [(10, False)]
    assert assemble.stated_limit(_inp("Keep it to 8 slides."))["max_slides"] == 8


# ---------------------------------------------------------------- #29, #67, #90, #111: no 'Can you confirm Brand: X?' on the close

def test_a_research_field_record_never_becomes_a_client_question():
    inp = _inp("A launch deck.")
    data = {"report": {"confirm": [{"address": "r#campaign.brand", "label": "Brand: LEGRANT", "why": "Proposed."},
                                   {"address": "r#campaign.markets", "label": "Markets: Ireland and the US", "why": "Inferred."},
                                   {"address": "r#campaign.categories", "label": "Categories: software.", "why": "Inferred."},
                                   {"address": "r#campaign.region", "label": "the region the campaign covers", "why": "Inferred."}]},
            "asks": {}}
    inputs.apply_research_notes(inp, "research-1", data)
    asks = assemble.research_asks(inp, "confirm")
    assert asks == ["Can you confirm the region the campaign covers?"], asks
    assert not any("Brand:" in q or "Markets:" in q or "Categories:" in q for q in json.dumps(inp.open_questions).split('"'))


# ---------------------------------------------------------------- #88, #69: an added beat is the person's point, not a placeholder

def test_an_added_beat_with_nothing_in_the_inputs_is_said_as_our_view_never_a_placeholder():
    sl, = assemble._person_beats({"beats": [{"id": "p1", "title": "Shops trust a deputy more than a policy"}]}, _inp("A pitch for a security app."))
    assert sl["title"] == "Shops trust a deputy more than a policy" and sl["type"] == "person_beat"
    assert sl["status"] == "drafted" and sl["blocks"] == [] and "[what supports this]" not in json.dumps(sl)
    assert sl["section"] == "Our view" != "Proposition" and sl["beat_kept"] and sl["person_words"]
    assert sl["claims"] == [{"text": "Shops trust a deputy more than a policy", "refs": [], "basis": "opinion"}]


def test_an_added_beat_cites_the_input_lines_that_say_the_same_thing():
    prompt = ("BreachDeputy watches a small shop's card terminal day and night. "
              "BreachDeputy is not an insurer and does not sell policies. The weather in Dublin was grey.")
    findings = {"fi_1": {"id": "fi_1", "statement": "Small shops say an insurer pays out late and a policy does not stop a breach.", "status": "verified"},
                "fi_2": {"id": "fi_2", "statement": "Insurer policies are dull, says a rejected line.", "status": "rejected"}}
    docs = {"site": {"name": "site.txt", "text": "[p1]\nWelcome.\n[p2]\nBreachDeputy is not an insurer: it stops the breach before it costs you.", "chars": 90}}
    sl, = assemble._person_beats({"beats": [{"id": "p1", "title": "BreachDeputy is not an insurer"}]}, _inp(prompt, findings, docs))
    items = sl["blocks"][0]["items"]
    assert sl["status"] == "from_source" and len(items) == assemble.BEAT_EVIDENCE_MAX
    assert {i["refs"][0] for i in items} <= {"prompt:2", "doc:site#p2", "fi_1"}, items
    assert all(i["basis"] == "sourced" and i["text"] in prompt + findings["fi_1"]["statement"] + docs["site"]["text"] for i in items)
    assert not any(i["refs"] == ["fi_2"] or "weather" in i["text"] for i in items)
    assert sl["claims"][0]["basis"] == "opinion" and all(c["basis"] == "sourced" for c in sl["claims"][1:])


# ---------------------------------------------------------------- #65, #89: an image-editor version keeps its source's rights

def _doc():
    doc = mb.document({k: mb.draw(*v) for k, v in mb.PICTURES.items()})
    sha = {k: "sha256:" + hashlib.sha256(mb.draw(*v)).hexdigest() for k, v in mb.PICTURES.items()}
    return doc, sha


def test_an_edited_frame_with_no_rights_stated_takes_its_source_pictures_stated_rights():
    doc, sha = _doc()
    doc["assets"][sha["f3"]].pop("rights")   # as Production's image editor saved it before the fix: origin edited, none stated
    assert fp.rights_of(doc, sha["f3"]) == ("generated", "an edit of a picture made in Production")
    doc["assets"][sha["f3_gen"]]["rights"] = "licensed"
    assert fp.rights_of(doc, sha["f3"])[0] == "licensed"


def test_an_edit_never_gets_rights_its_source_does_not_state():
    doc, sha = _doc()
    assert fp.rights_of(doc, sha["fn1"])[0] == "reference_only"   # an edit of an upload whose rights are unknown: still to supply
    assert fp.rights_of(doc, sha["orphan"])[0] == "reference_only"   # no frame chain
    doc["assets"][sha["f3"]].pop("rights")
    doc["assets"][sha["f3_gen"]].pop("rights")   # the source states none: never read from its origin
    assert fp.rights_of(doc, sha["f3"])[0] == "reference_only"
    doc["assets"][sha["f3_gen"]].update(origin="mock", rights="generated")
    assert fp.rights_of(doc, sha["f3"])[0] == "mock"   # an edit of mock output is still refused first


def test_the_storyboard_counts_edited_frames_once_their_source_states_rights():
    doc, sha = _doc()
    before = fp.finals_summary(doc)["storyboard_frames"]
    for f in doc["frames"].values():   # every shot frame becomes an image-editor version of a generated picture, none stated
        a = doc["assets"].get(f.get("asset")) or {}
        if f.get("kind") == "edited" and f.get("shot_id") and a.get("origin") == "edited":
            a.pop("rights", None)
    assert fp.finals_summary(doc)["storyboard_frames"] == before


# ---------------------------------------------------------------- #108: an apostrophe in a word is not a quotation mark

def test_a_possessive_in_the_banned_imagery_reaches_the_picture_model():
    style = vstyle.Style(look=["warm morning light"], banned_imagery=["crowds"])
    block = imagegen.style_text_for(style, ["other companies' logos", "the bakery's rivals", "a shop that doesn't exist"])
    assert "Never show:" in block and "companies' logos" in block


def test_a_real_quotation_still_stops_and_the_refusal_names_the_part_to_fix():
    style = vstyle.Style(look=["warm morning light"])
    with pytest.raises(imagegen.GenError, match=r"never show' words \(the banned imagery.*holds a quotation mark"):
        imagegen.style_text_for(style, ["the word 'fresh' painted on a wall"])


def test_the_persons_beat_is_never_moved_by_the_cap_and_keeps_its_type():
    assert "person_beat" in spec.TARGET_KEEPS and spec.SLIDE_TYPES["person_beat"]["section"] == "Our view"
