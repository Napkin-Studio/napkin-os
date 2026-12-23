"""Set views on the storyboard (UAT 2026-12-21: R55 the blocking render's look leaked into frames, R50 views paired by
number). A layout ref's card says what is where, never the render; a frame or picture from a layout says, in the relay's
own words, that the layout is a placeholder; a ref's `about` is accepted by the contract."""

from cards import LAYOUT_SYSTEM, SYSTEM, card_key
import cards as cards_mod
from conftest import Harness, asset, ref
from director.director import LAYOUT_PLACEHOLDER, _layout_is_a_placeholder
from providers.types import load_sheet
from test_cards import CARD, CardWire, maker, stored

RUNWAY = load_sheet("runway")


def test_a_layout_ref_gets_its_own_card_that_never_says_the_render():
    h = Harness()
    stored(h.blobs, 1)
    wire = CardWire()
    c = maker(h.blobs, wire)
    got = c.attach([ref(1, "set_shot-2", role="layout", kind="drawing")], "job_a")
    assert got.refs[0]["card"] == CARD["card"]
    assert wire.calls[0]["system"] == LAYOUT_SYSTEM
    # Its own key in the store, kind setting, so a picture's look card and its layout card never mix.
    sha = asset(1)["sha256"]
    assert h.blobs.get_json(card_key(sha, "layout"))["kind"] == "setting"
    assert h.blobs.get_json(card_key(sha)) is None
    # The same picture as a style ref is described as it looks: a second, ordinary card.
    c.attach([ref(1, "set_shot-2", role="style")], "job_b")
    assert len(wire.calls) == 2 and wire.calls[1]["system"] == SYSTEM
    # A layout again: cached.
    again = c.attach([ref(1, "set_shot-2", role="layout", kind="drawing")], "job_c")
    assert again.cached == 1 and len(wire.calls) == 2


def test_the_layout_card_prompt_never_asks_for_the_render_style():
    words = LAYOUT_SYSTEM.lower()
    assert "never describe the rendering" in words
    for w in ("low-poly", "3d render"):
        assert w in words  # named only as what never to write
    assert "rendering style" in cards_mod.SYSTEM.lower() or "rendering style" in SYSTEM.lower()


def _frame(prompt="A wide shot: the CMO walks in under the arch, laid out as @set_shot_2. Full-bleed cinematic image; no text, captions, borders or panels."):
    return {"prompt": prompt, "model": "gemini_image3_pro",
            "refs": [{"sha256": asset(1)["sha256"], "name": "cmo_front", "role": "character"},
                     {"sha256": asset(2)["sha256"], "name": "set_shot_2", "role": "object"}]}


def test_a_frame_from_a_layout_says_it_is_a_placeholder():
    payload = {"refs": [ref(1, "cmo_front"), ref(2, "set_shot-2", role="layout", kind="drawing")]}
    job = _frame()
    _layout_is_a_placeholder(job, "frame", payload, RUNWAY)
    p = job["prompt"]
    assert "@set_shot_2 is only a placeholder layout" in p and "ignore its materials, surfaces, colours" in p
    # Before the closing sentence, which stays last.
    assert p.endswith("Full-bleed cinematic image; no text, captions, borders or panels.")
    # Once.
    _layout_is_a_placeholder(job, "frame", payload, RUNWAY)
    assert job["prompt"].count("only a placeholder layout") == 1


def test_no_layout_no_line_and_not_on_an_edit():
    job = _frame("A wide shot of the arch.")
    _layout_is_a_placeholder(job, "frame", {"refs": [ref(1, "cmo_front")]}, RUNWAY)
    assert job["prompt"] == "A wide shot of the arch."
    payload = {"refs": [ref(2, "set_shot-2", role="layout", kind="drawing")]}
    _layout_is_a_placeholder(job, "frame_edit", payload, RUNWAY)
    assert job["prompt"] == "A wide shot of the arch."
    two = _frame("Two views.")
    two["refs"].append({"sha256": asset(3)["sha256"], "name": "set_shot_6", "role": "object"})
    _layout_is_a_placeholder(two, "generate", {"refs": [ref(2, "a_b", role="layout"), ref(3, "c_d", role="layout")]}, RUNWAY)
    assert "@set_shot_2 and @set_shot_6 are only a placeholder layout" in two["prompt"] and "from them" in two["prompt"]
    assert LAYOUT_PLACEHOLDER.startswith("{tags}")


def test_a_ref_may_say_what_it_shows():
    h = Harness()
    view = {**ref(2, "set_shot-6", role="layout", kind="drawing"), "about": 'Shot "Hall exit", eye level: the booking desk. In frame, nearest first: desk, exit door.'}
    errors = h.contracts.errors("relay-api.schema.json#/$defs/JobInput", {"refs": [view], "offered": [{**view, "from": "linked into the storyboard"}]})
    assert not errors, errors
    errors = h.contracts.errors("relay-api.schema.json#/$defs/JobInput", {"refs": [{**view, "about": "x" * 301}]})
    assert errors
