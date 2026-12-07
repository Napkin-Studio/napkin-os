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
    assert st == 400 and err["error"]["type"] == "invalid_input" and "attach a document it can read" in err["error"]["message"]
    assert fake.posts == [], "nothing reaches the engine"


# ── package 61: any attached file, from the bytes the host sends with build_deck ──────────────────────────────────────────────────────────

class FilesHost(Host):
    """A Deck document whose host sends the attached files' bytes (``clan.attached_documents``) with build_deck."""

    def __init__(self, *a, attached=None, **k):
        super().__init__(*a, **k)
        self.attached = attached

    def clan(self):
        c = super().clan()
        if self.attached is not None:
            c["attached_documents"] = self.attached
        return c


PDF_B64 = "JVBERi0xLjQgaW52ZW50ZWQ="   # "%PDF-1.4 invented"


def test_a_pdf_word_and_powerpoint_go_to_the_engine_from_the_bytes_the_host_sent(deck, monkeypatch):
    fake = use(monkeypatch, FakeEngine(view("gate", gate=GATE1)))
    data = deck_data()
    data["inputs"]["documents"] = [{"name": "rate-card.pdf"}, {"name": "zestcrate-brief.txt", "text": BRIEF_TXT}, {"name": "brief.docx"},
                                   {"name": "board.pptx"}, {"name": "huge.pdf"}, {"name": "older.pdf"}]
    attached = [{"name": "rate-card.pdf", "data": PDF_B64}, {"name": "brief.docx", "data": "UEsDBA=="},
                {"name": "board.pptx", "text": "Slide one", "why": "it is over 10 MB, so only its words are read"},
                {"name": "huge.pdf", "skipped": "it is over 10 MB: attach a smaller copy"},
                {"name": "not-attached.pdf", "data": PDF_B64}]
    build(deck, FilesHost(data=data, schema=SCHEMA, attached=attached))
    assert fake.posts[0]["documents"] == [
        {"name": "rate-card.pdf", "data": PDF_B64},
        {"name": "zestcrate-brief.txt", "text": BRIEF_TXT},
        {"name": "brief.docx", "data": "UEsDBA=="},
        {"name": "board.pptx", "text": "Slide one", "why": "it is over 10 MB, so only its words are read"},
        {"name": "huge.pdf", "skipped": "it is over 10 MB: attach a smaller copy"},
    ], "in the person's order; a file the host sent nothing for (older.pdf) and one not on the deck (not-attached.pdf) are not sent"


def test_malformed_or_oversized_host_entries_are_dropped():
    attached = {"attached_documents": [{"name": "a.pdf", "data": "x" * (bd.DOC_DATA_MAX + 1)}, {"name": "b.pdf", "data": ""},
                                       {"name": "c.pdf", "text": "  "}, {"name": "d.pdf"}, "e.pdf", {"name": "f.pdf", "data": PDF_B64},
                                       {"name": "f.pdf", "data": "second"}]}
    docs = [{"name": n} for n in ("a.pdf", "b.pdf", "c.pdf", "d.pdf", "e.pdf", "f.pdf")]
    assert bd.documents_of({"documents": docs}, attached) == [{"name": "f.pdf", "data": PDF_B64}]
    assert bd.documents_of({"documents": docs}, {"attached_documents": "nope"}) == []
    many = [{"name": f"{i}.pdf"} for i in range(bd.DOC_MAX + 3)]
    sent = {"attached_documents": [{"name": f"{i}.pdf", "data": PDF_B64} for i in range(bd.DOC_MAX + 3)]}
    assert len(bd.documents_of({"documents": many}, sent)) == bd.DOC_MAX


def test_the_engines_read_report_reaches_the_document(deck, monkeypatch):
    gate = view("gate", gate=GATE1)
    gate["run"]["documents"] = [{"name": "rate-card.pdf", "read": True, "pages": 2},
                                {"name": "locked.pdf", "read": False, "why": "it is password-protected"}]
    use(monkeypatch, FakeEngine(gate))
    data = deck_data()
    data["inputs"]["documents"] = [{"name": "rate-card.pdf"}, {"name": "locked.pdf"}]
    host = FilesHost(data=data, schema=SCHEMA, attached=[{"name": "rate-card.pdf", "data": PDF_B64}, {"name": "locked.pdf", "data": PDF_B64}])
    build(deck, host)
    assert host.data["run"]["documents"] == gate["run"]["documents"]
