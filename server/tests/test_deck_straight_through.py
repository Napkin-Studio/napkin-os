"""The straight-through run through the middleware: the engine's run.auto (the gates it passed by itself) reaches the document, and the build
request's inputs.stop_at_every_step goes to the engine unchanged. The engine is a stub behind httpx.MockTransport."""

from test_brief import Host, post
from test_deck import SCHEMA, GATE1, FakeEngine, build, deck, deck_data, use, view  # noqa: F401  (deck is a fixture)

AUTO = {"skipped": ["territories"],
        "approvals": {"territories": {"by": "engine", "who": "engine", "at": "t1", "decision": "approve", "picked": "t2", "reason": "clear", "said": "The judge's clear first pick."}},
        "decisions": [{"gate": "territories", "kind": "approve", "by": "engine", "who": "engine", "at": "t1", "reason": "clear", "said": "The judge's clear first pick.", "picked": "t2"}]}


def test_run_auto_survives_the_copy_into_the_document(deck, monkeypatch):
    v = view("gate", gate=GATE1)
    v["run"]["auto"] = AUTO
    use(monkeypatch, FakeEngine(v))
    host = Host(data=deck_data(), schema=SCHEMA)
    build(deck, host)
    assert host.data["run"]["auto"] == AUTO


def test_stop_at_every_step_goes_to_the_engine_unchanged(deck, monkeypatch):
    for flag in (True, False):
        fake = use(monkeypatch, FakeEngine(view("gate", gate=GATE1)))
        data = deck_data()
        data["inputs"]["stop_at_every_step"] = flag
        build(deck, Host(data=data, schema=SCHEMA))
        assert fake.posts[0]["stop_at_every_step"] is flag


def test_absent_stop_at_every_step_is_not_sent(deck, monkeypatch):
    fake = use(monkeypatch, FakeEngine(view("gate", gate=GATE1)))
    build(deck, Host(data=deck_data(), schema=SCHEMA))
    assert "stop_at_every_step" not in fake.posts[0]


def test_a_non_boolean_stop_at_every_step_is_refused_before_the_engine(deck, monkeypatch):
    fake = use(monkeypatch, FakeEngine(view("gate", gate=GATE1)))
    for bad in ("yes", 1, 0, [], {}):
        data = deck_data()
        data["inputs"]["stop_at_every_step"] = bad
        st, err = post(deck, "build_deck", {}, Host(data=data, schema=SCHEMA).clan())
        assert st == 400 and err["error"]["type"] == "invalid_input" and "stop_at_every_step" in err["error"]["message"]
    assert fake.posts == []
