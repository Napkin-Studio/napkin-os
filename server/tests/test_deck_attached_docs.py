"""Package 58: an attached plain-text file reaches the deck engine as a source. The host keeps an attached file as an asset and never sends
its bytes with the build's context, so the Deck page keeps a .txt or .md file's words in inputs.documents[].text; the build forwards them as
``documents`` and the engine reads each with --doc. The engine is a stub behind httpx.MockTransport."""

from test_brief import Host, post
from test_deck import SCHEMA, GATE1, FakeEngine, build, deck, deck_data, use, view  # noqa: F401  (deck is a fixture)

from napkin.handlers import build_deck as bd

BRIEF_TXT = "Zestcrate (FICTIONAL) client brief\nZestcrate delivers 14,000 citrus boxes a month.\nObjective: grow repeat orders by 20% in 2027.\n"


def test_a_kept_text_document_goes_to_the_engine(deck, monkeypatch):
    fake = use(monkeypatch, FakeEngine(view("gate", gate=GATE1)))
    data = deck_data()
    data["inputs"]["documents"] = [{"name": "zestcrate-brief.txt", "text": BRIEF_TXT}, {"name": "rate-card.pdf"}]
    build(deck, Host(data=data, schema=SCHEMA))
    assert fake.posts[0]["documents"] == [{"name": "zestcrate-brief.txt", "text": BRIEF_TXT}], "a file with no kept words is not sent"


def test_a_deck_with_no_readable_document_sends_none(deck, monkeypatch):
    fake = use(monkeypatch, FakeEngine(view("gate", gate=GATE1)))
    data = deck_data()
    data["inputs"]["documents"] = [{"name": "rate-card.pdf"}]
    build(deck, Host(data=data, schema=SCHEMA))
    assert "documents" not in fake.posts[0]


def test_only_well_formed_documents_within_the_cap_are_forwarded():
    docs = [{"name": "a.txt", "text": "one"}, {"name": "a.txt", "text": "again"}, {"name": "b.md", "text": "  "}, {"name": "", "text": "x"},
            {"name": "c.txt", "text": "x" * (bd.DOC_TEXT_MAX + 1)}, "d.txt", {"name": "e.md", "text": "# Notes"}]
    assert bd.documents_of({"documents": docs}) == [{"name": "a.txt", "text": "one"}, {"name": "e.md", "text": "# Notes"}]
    assert bd.documents_of({"documents": "a.txt"}) == [] and bd.documents_of({}) == []


# Package 60 (owner decision): an empty prompt with a readable document is not refused; the engine builds a polished deck of the document.
def test_an_empty_prompt_with_a_readable_document_still_builds(deck, monkeypatch):
    fake = use(monkeypatch, FakeEngine(view("gate", gate=GATE1)))
    data = deck_data()
    data["inputs"]["prompt"] = {"text": "  ", "client": "", "project": "", "agency": ""}
    data["inputs"]["documents"] = [{"name": "zestcrate-brief.txt", "text": BRIEF_TXT}]
    build(deck, Host(data=data, schema=SCHEMA))
    assert fake.posts[0]["inputs"]["prompt"]["text"] == "  ", "the engine writes the default prompt; the person's empty line is sent as it is"
    assert fake.posts[0]["documents"] == [{"name": "zestcrate-brief.txt", "text": BRIEF_TXT}]


def test_an_empty_prompt_with_only_an_unreadable_document_is_refused(deck, monkeypatch):
    fake = use(monkeypatch, FakeEngine(view("gate", gate=GATE1)))
    host = Host(data=deck_data(), schema=SCHEMA)
    host.data["inputs"]["prompt"]["text"] = ""
    host.data["inputs"]["documents"] = [{"name": "rate-card.pdf"}]
    st, err = post(deck, "build_deck", {}, host.clan())
    assert st == 400 and err["error"]["type"] == "invalid_input" and "no readable document" in err["error"]["message"]
    assert fake.posts == [], "nothing reaches the engine"
