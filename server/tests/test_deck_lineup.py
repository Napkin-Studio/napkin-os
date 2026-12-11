"""deck-lineup-ui (step 3 of the approved deck-type-flows design) through the middleware: the person's line-up from the storyline
sign-off (run.lineup_choice), their Move out asks (run.move_out) and Add a slide asks (run.write_slides) reach the engine in every build
request; the engine's run.lineup (the type's line-up, alternatives and the slides it can add) reaches the document. The engine is a stub
behind httpx.MockTransport."""

from napkin.deck import job as deck_job
from napkin.handlers import build_deck as bd

from test_brief import Host
from test_deck import SCHEMA, GATE1, FakeEngine, build, deck, deck_data, use, view  # noqa: F401  (deck is a fixture)

BY, AT = "human:ann", "2026-12-10T10:00:00Z"
CHOICE = {"type": "creative_work", "lineup": ["title", "insight", "territory"], "by": BY, "at": AT}
OUT = {"id": "rv-insight-1a2b3c4d", "by": BY, "at": AT}
WRITE = {"type": "risks", "by": BY, "at": AT}


def test_the_persons_lineup_and_asks_go_to_the_engine_on_every_build(deck, monkeypatch):
    fake = use(monkeypatch, FakeEngine(view("gate", gate=GATE1)))
    data = deck_data()
    data["run"].update(lineup_choice={**CHOICE, "note": "x"}, move_out=[{**OUT, "title": "Insight"}], write_slides=[{**WRITE, "label": "Risks"}])
    build(deck, Host(data=data, schema=SCHEMA))
    sent = fake.posts[0]
    assert sent["lineup"] == CHOICE and sent["move_out"] == [OUT] and sent["write_slides"] == [WRITE]
    fake2 = use(monkeypatch, FakeEngine(view("gate", gate=GATE1)))
    build(deck, Host(data=deck_data(), schema=SCHEMA))
    assert not {"lineup", "move_out", "write_slides"} & set(fake2.posts[0])


def test_a_bad_entry_is_left_out_so_the_deck_still_builds():
    assert bd.lineup_of({"lineup_choice": {**CHOICE, "by": "Ann"}}) is None
    assert bd.lineup_of({"lineup_choice": {**CHOICE, "lineup": []}}) is None
    assert bd.lineup_of({"lineup_choice": {**CHOICE, "lineup": ["Title!"]}}) is None
    assert bd.lineup_of({"lineup_choice": {k: v for k, v in CHOICE.items() if k != "type"}}) == {k: v for k, v in CHOICE.items() if k != "type"}
    assert bd.lineup_of({}) is None
    assert bd.move_out_of({"move_out": [{"id": "s04", "by": BY, "at": AT}, OUT, {**OUT, "by": "human:bo"}, "x", {**OUT, "at": ""}]}) == [OUT]
    assert bd.write_slides_of({"write_slides": [{"type": "Risks", "by": BY, "at": AT}, WRITE, {**WRITE, "by": "human:bo"}, None]}) == [WRITE]
    many = [{"type": f"t{chr(97 + i)}", "by": BY, "at": AT} for i in range(10)]
    assert len(bd.write_slides_of({"write_slides": many})) == bd.WRITE_SLIDES_MAX
    assert bd.move_out_of({"move_out": "rv-insight-1a2b3c4d"}) == [] and bd.write_slides_of({}) == []


def test_the_engines_lineup_reaches_the_document(deck, monkeypatch):
    """run.lineup is the engine's (middleware-owned); the person's choice stays in run.lineup_choice, never touched here."""
    assert "lineup" in deck_job.RUN_OWNED and "lineup_choice" not in deck_job.RUN_OWNED
    lv = {"type": "creative_work", "label": "Creative work session", "lineup": [{"type": "title", "label": "Cover"}],
          "alternatives": [{"type": "audience", "label": "The audience"}], "core": [], "more": [{"type": "risks", "label": "Risks"}]}
    v = view("gate", gate=GATE1)
    v["run"]["lineup"] = lv
    use(monkeypatch, FakeEngine(v))
    data = deck_data()
    data["run"]["lineup_choice"] = CHOICE
    host = Host(data=data, schema=SCHEMA)
    build(deck, host)
    assert host.data["run"]["lineup"] == lv and host.data["run"]["lineup_choice"] == CHOICE
