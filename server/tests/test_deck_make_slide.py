"""Package 40 (owner decisions 7 and 15) through the middleware: the person's 'Make this slide' asks on Review (run.add_slides, a reserve id
with who asked and when) reach the engine in every build request as add_slides, so a slide asked for stays in the deck. The engine is a stub
behind httpx.MockTransport."""

from napkin.handlers import build_deck as bd

from test_brief import Host
from test_deck import SCHEMA, GATE1, FakeEngine, build, deck, deck_data, use, view  # noqa: F401  (deck is a fixture)

ASK = {"id": "rv-team-1a2b3c4d", "by": "human:ann", "at": "2026-12-06T10:00:00Z"}


def test_the_asks_go_to_the_engine_on_every_build(deck, monkeypatch):
    """run.add_slides is the build request's add_slides, those three keys only; a document without one sends none."""
    fake = use(monkeypatch, FakeEngine(view("gate", gate=GATE1)))
    data = deck_data()
    data.setdefault("run", {})["add_slides"] = [{**ASK, "title": "Team", "name": "Ann"}, {"id": "rv-case_study-0f0f0f0f-2", "by": "human:bo", "at": "t"}]
    build(deck, Host(data=data, schema=SCHEMA))
    assert fake.posts[0]["add_slides"] == [ASK, {"id": "rv-case_study-0f0f0f0f-2", "by": "human:bo", "at": "t"}]
    assert "add_slides" not in fake.posts[0]["inputs"]   # not the strict --add-slide ids: the engine refuses an ask with why, never the build
    fake2 = use(monkeypatch, FakeEngine(view("gate", gate=GATE1)))
    build(deck, Host(data=deck_data(), schema=SCHEMA))
    assert "add_slides" not in fake2.posts[0]


def test_a_bad_ask_is_left_out_so_the_deck_still_builds():
    """Only a reserve id, a person and a time go; a repeat of an id keeps the first ask; never more than the 15-slide ceiling."""
    bad = [{"id": "s04", "by": "human:ann", "at": "t"}, {"id": ASK["id"], "by": "Ann", "at": "t"}, {"id": ASK["id"], "by": "human:ann", "at": ""},
           "rv-team-1a2b3c4d", None, {"id": ASK["id"], "by": "human:ann"}]
    assert bd.add_slides_of({"add_slides": bad}) == []
    assert bd.add_slides_of({"add_slides": [ASK, {**ASK, "by": "human:bo"}]}) == [ASK]
    assert bd.add_slides_of({"add_slides": "rv-team-1a2b3c4d"}) == [] and bd.add_slides_of({}) == []
    many = [{"id": f"rv-team-{i:08x}", "by": "human:ann", "at": "t"} for i in range(20)]
    assert len(bd.add_slides_of({"add_slides": many})) == bd.ADD_SLIDES_MAX == 15
