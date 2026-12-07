"""Package 64 (editable Deck slides) through the middleware: the person's changes on built slides (``review.edits``, an append-only log the
app writes) reach the engine inside the build request's ``review``, as the pins and the picture actions do, and the document schema takes
the log's entries and refuses one of an unknown kind. The engine is a stub behind httpx.MockTransport."""

from jsonschema import Draft7Validator

from test_brief import Host
from test_deck import SCHEMA, GATE1, FakeEngine, build, deck, deck_data, use, view  # noqa: F401  (deck is a fixture)

LOG = [{"id": "e1", "part": "s04.b2.i1", "op": "words", "before": "Warm at seven", "after": "Warm by seven", "base_sha": "0123456789ab",
        "note": None, "by": "human:sam", "at": "2026-12-06T10:00:00Z"},
       {"id": "e2", "part": "s04.title", "op": "rewrite", "after": "The bakery the street wakes up for", "note": "warmer", "by": "human:sam",
        "at": "2026-12-06T10:01:00Z"},
       {"id": "u1", "part": None, "op": "undo", "undoes": "e1", "by": "human:sam", "at": "2026-12-06T10:02:00Z"}]


def test_the_slide_edits_travel_in_the_review_whole_and_in_order(deck, monkeypatch):
    fake = use(monkeypatch, FakeEngine(view("gate", gate=GATE1)))
    data = deck_data()
    data["review"] = {"edits": LOG, "pinned": {"s03": {"by": "human:sam", "at": "t"}}}
    build(deck, Host(data=data, schema=SCHEMA))
    assert fake.posts[0]["review"]["edits"] == LOG
    assert fake.posts[0]["inputs"]["review"] == {"pinned": {"s03": {"by": "human:sam", "at": "t"}}}, "the pins still go as before"


def test_the_document_schema_takes_the_edit_log_and_refuses_an_unknown_change_or_part():
    v = Draft7Validator(SCHEMA)
    assert not list(v.iter_errors({**deck_data(), "review": {"edits": LOG}}))
    bad_op = {**deck_data(), "review": {"edits": [{**LOG[0], "op": "paint"}]}}
    assert list(v.iter_errors(bad_op))
    bad_part = {**deck_data(), "review": {"edits": [{**LOG[0], "part": "cover"}]}}
    assert list(v.iter_errors(bad_part))
    no_id = {**deck_data(), "review": {"edits": [{k: x for k, x in LOG[0].items() if k != "id"}]}}
    assert list(v.iter_errors(no_id))
    stamped = {**deck_data()}
    stamped["deck"] = {**(stamped.get("deck") or {"order": [], "slides": {}})}
    stamped["deck"]["slides"] = {"s04": {"title_person": {"edit": "e2", "at": "t"}, "blocks": [{"kind": "text", "text": "x", "person": {"edit": "e1", "at": "t"}}]}}
    assert not [e for e in v.iter_errors(stamped) if "person" in str(list(e.absolute_path))]
    stamped["deck"]["slides"]["s04"]["blocks"][0]["person"] = {"edit": "e1"}
    assert list(v.iter_errors(stamped)), "a person stamp names its edit and when"


def test_a_line_the_person_vouched_for_rides_in_the_review_as_vouched(deck, monkeypatch):
    """Package 65 (I vouch for it): the page writes intake.verified.<part id>; the middleware carries the part entries (only those) to the
    engine as review.vouched, which its checks read for the figures on that line. The document schema takes a rewrite entry by the Deck
    agent with its refs and who asked, a source attached to a line, the speaker notes and a whole-slide entry that names no version."""
    fake = use(monkeypatch, FakeEngine(view("gate", gate=GATE1)))
    data = deck_data()
    data["review"] = {"edits": LOG}
    data["intake"] = {**(data.get("intake") or {}), "verified": {"s04.b2": {"by": "human:sam", "at": "t"}, "f_12": {"by": "human:sam", "at": "t"}}}
    build(deck, Host(data=data, schema=SCHEMA))
    assert fake.posts[0]["review"]["vouched"] == {"s04.b2": {"by": "human:sam", "at": "t"}}, "a part only: a confirm ref stays the page's"
    assert fake.posts[0]["review"]["edits"] == LOG
    data2 = deck_data()
    data2["intake"] = {**(data2.get("intake") or {}), "verified": {"s04.title": {"by": "human:sam", "at": "t"}}}
    build(deck, Host(data=data2, schema=SCHEMA))
    assert fake.posts[1]["review"] == {"vouched": {"s04.title": {"by": "human:sam", "at": "t"}}}, "a review of its own when the document has none"
    v = Draft7Validator(SCHEMA)
    more = [{"id": "rw_1", "part": "s04.b2", "op": "rewrite", "before": "x", "after": "y", "refs": ["f_12"], "base_sha": "0123456789ab", "note": "",
             "by": "agent:deck", "asked_by": "human:sam", "at": "t"},
            {"id": "ed_2", "part": "s04.b2", "op": "words", "before": "y", "after": "y", "refs": ["brief:objectives"], "base_sha": "", "by": "human:sam", "at": "t"},
            {"id": "ed_3", "part": "s04.notes", "op": "words", "before": "", "after": "Say it.", "base_sha": "", "by": "human:sam", "at": "t"},
            {"id": "ed_4", "part": "s04", "op": "slide_again", "before": "T", "after": "", "base_sha": "", "by": "human:sam", "at": "t"}]
    assert not list(v.iter_errors({**deck_data(), "review": {"edits": more}}))
    assert list(v.iter_errors({**deck_data(), "review": {"edits": [{**more[3], "base_sha": "2026-12-06T09:00:00"}]}})), "hex or empty"
