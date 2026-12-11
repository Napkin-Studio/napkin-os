"""deck-picture-controls through the middleware: the 'Make pictures when the deck is short' switch (look.make_pictures) and the person's
picture actions (review.pictures) reach the engine in the build request, as look.size and review do; the app reads pictures.json through
fetch_deck_file. The engine is a stub behind httpx.MockTransport."""

import base64
import json

from napkin.handlers import build_deck as bd

from test_attach_production import FileEngine
from test_brief import Host, post
from test_deck import SCHEMA, GATE1, FakeEngine, build, deck, deck_data, use, view  # noqa: F401  (deck is a fixture)


def test_the_switch_is_read_from_look_make_pictures_and_absent_means_the_engines_default():
    assert bd.make_pictures_of({"look": {"make_pictures": {"on": False, "by": "human:sam", "at": "t", "via": "start"}}}) is False
    assert bd.make_pictures_of({"look": {"make_pictures": {"on": True}}}) is True
    assert bd.make_pictures_of({}) is None and bd.make_pictures_of({"look": {"make_pictures": {"on": "yes"}}}) is None


def test_the_switch_goes_to_the_engine_beside_the_size(deck, monkeypatch):
    fake = use(monkeypatch, FakeEngine(view("gate", gate=GATE1)))
    data = deck_data()
    data["look"] = {"size": {"canvas": "4:3", "by": "human:sam", "at": "t", "via": "start"},
                    "make_pictures": {"on": False, "by": "human:sam", "at": "t", "via": "start"}}
    build(deck, Host(data=data, schema=SCHEMA))
    assert fake.posts[0]["look"] == {"size": {"canvas": "4:3"}, "make_pictures": False}
    fake2 = use(monkeypatch, FakeEngine(view("gate", gate=GATE1)))
    build(deck, Host(data=deck_data(), schema=SCHEMA))
    assert "look" not in fake2.posts[0]   # never set: the engine's default (on)


def test_the_raise_of_the_picture_limit_goes_to_the_engine_on_every_build(deck, monkeypatch):
    """Decision 14: the person's one raise (run.picture_cap_raise, written by Review's Raise the limit) is the build request's
    picture_cap_raise, those three keys only; a document without one sends none."""
    fake = use(monkeypatch, FakeEngine(view("gate", gate=GATE1)))
    data = deck_data()
    data.setdefault("run", {})["picture_cap_raise"] = {"by": "human:ann", "at": "2026-12-06T10:00:00Z", "usd": 1.0, "name": "Ann"}
    build(deck, Host(data=data, schema=SCHEMA))
    assert fake.posts[0]["picture_cap_raise"] == {"by": "human:ann", "at": "2026-12-06T10:00:00Z", "usd": 1.0}
    fake2 = use(monkeypatch, FakeEngine(view("gate", gate=GATE1)))
    build(deck, Host(data=deck_data(), schema=SCHEMA))
    assert "picture_cap_raise" not in fake2.posts[0]
    assert bd.picture_cap_raise_of({"picture_cap_raise": "1.00"}) is None


def test_the_picture_actions_travel_in_the_review(deck, monkeypatch):
    fake = use(monkeypatch, FakeEngine(view("gate", gate=GATE1)))
    data = deck_data()
    data["review"] = {"pictures": {"s04.picture": {"action": "change", "words": "Make the sky at dusk", "mode": "parts", "by": "human:sam", "at": "t1"},
                                   "s06.picture": {"action": "pick", "version": 2, "by": "human:sam", "at": "t2"},
                                   "s07.picture": {"action": "replace", "source": "production", "key": "size_01KB0000000000000000000002", "by": "human:sam", "at": "t3"}}}
    build(deck, Host(data=data, schema=SCHEMA))
    sent = fake.posts[0]["review"]["pictures"]
    assert sent["s04.picture"] == {"action": "change", "words": "Make the sky at dusk", "mode": "parts", "by": "human:sam", "at": "t1"}
    assert sent["s06.picture"]["version"] == 2 and sent["s07.picture"]["source"] == "production"


def test_the_document_schema_refuses_an_unknown_picture_action():
    from jsonschema import Draft7Validator
    v = Draft7Validator(SCHEMA)
    good = {**deck_data(), "review": {"pictures": {"s04.picture": {"action": "try_again", "by": "human:sam", "at": "t"}}}}
    assert not list(v.iter_errors(good))
    bad = {**deck_data(), "review": {"pictures": {"s04.picture": {"action": "paint", "by": "human:sam", "at": "t"}}}}
    assert list(v.iter_errors(bad))
    bad_ref = {**deck_data(), "review": {"pictures": {"cover": {"action": "remove", "by": "human:sam", "at": "t"}}}}
    assert list(v.iter_errors(bad_ref))


def test_fetch_deck_file_hands_the_app_the_pictures_view(deck, monkeypatch):
    view_ = {"version": 1, "line": "Pictures: 6 places, 2 from Production, 4 made (drafts, $0.80 of $2.00)", "slots": {}}
    fake = use(monkeypatch, FileEngine(body=json.dumps(view_).encode()))
    st, body = post(deck, "fetch_deck_file", {"name": "pictures.json"}, Host(data=deck_data(), schema=SCHEMA).clan())
    assert st == 200, body
    assert json.loads(base64.b64decode(body["result"]["data_b64"]))["line"].startswith("Pictures: 6 places")
    assert body["result"]["media_type"] == "application/json" and fake.gets[0].endswith("/pictures.json")


def test_fetch_deck_file_hands_the_app_the_working_files(deck, monkeypatch):
    """The working notes and the coverage the engine keeps beside the deck (never in the client's file) are files the app may ask for."""
    clan = Host(data=deck_data(), schema=SCHEMA).clan()
    for name, media, raw in (("coverage.json", "application/json", b'{"rows": [], "answered": 0, "open": 0}'),
                             ("working_notes.md", "text/markdown; charset=utf-8", b"# Working notes")):
        fake = use(monkeypatch, FileEngine(body=raw))
        st, body = post(deck, "fetch_deck_file", {"name": name}, clan)
        assert st == 200, body
        assert base64.b64decode(body["result"]["data_b64"]) == raw and body["result"]["media_type"] == media
        assert fake.gets == [fake.gets[0]] and fake.gets[0].endswith("/" + name) and body["change"] is None
    for bad in ("working_notes.html", "coverage.json/../deck.json", "notes.md"):
        st, _ = post(deck, "fetch_deck_file", {"name": bad}, clan)
        assert st == 400, bad


def test_fetch_deck_file_hands_the_app_the_client_copy(deck, monkeypatch):
    """Package 54: the client copy (approved pictures only) the engine writes beside the working files is a file the app may ask for, by
    its flat name; nothing else under the client folder is."""
    clan = Host(data=deck_data(), schema=SCHEMA).clan()
    for name, media in (("client_deck.html", "text/html; charset=utf-8"),
                        ("client_deck.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation")):
        fake = use(monkeypatch, FileEngine(body=b"client copy"))
        st, body = post(deck, "fetch_deck_file", {"name": name}, clan)
        assert st == 200, body
        assert base64.b64decode(body["result"]["data_b64"]) == b"client copy" and body["result"]["media_type"] == media
        assert fake.gets[0].endswith("/" + name) and body["change"] is None
    for bad in ("client/deck.html", "client_deck.json", "client_deck.pdf"):
        st, _ = post(deck, "fetch_deck_file", {"name": bad}, clan)
        assert st == 400, bad


def test_the_persons_layout_picks_go_to_the_engine_with_each_slides_identity(deck, monkeypatch):
    """G3 57: a layout picked in the Booth (look.layouts) was never sent, so the slide was never drawn in it."""
    fake = use(monkeypatch, FakeEngine(view("gate", gate=GATE1)))
    data = deck_data()
    data["look"] = {"layouts": {"s03": "statement_quote", "s04": "cards"}, "layout_keys": {"s03": "kabc"}}
    build(deck, Host(data=data, schema=SCHEMA))
    assert fake.posts[0]["look"] == {"layouts": {"s03": "statement_quote", "s04": "cards"}, "layout_keys": {"s03": "kabc"}}
    assert bd.layouts_of({"look": {"layouts": {"x": "cards", "s05": "Not An Id"}}}) == ({}, {})
