"""G3 11: the Sources slide names only what the deck was really built from (a prompt-only deck has no client's brief, no tender documents)."""
from deck.inputs import Inputs
from deck.refs import Resolver

REQS = [{"id": "r_01", "text": "Reach 5% more homes"}]


def _labels(**kw):
    r = Resolver(Inputs(**kw), REQS)
    return r.source_key("brief:objectives")[1], r.source_key("req:r_01")[1]


def test_a_prompt_only_deck_names_the_prompt():
    b, q = _labels(brief={"objectives": {"value": "grow", "from_intake": True}}, prompt_text="Lumen Water wants 5% more homes.")
    assert b == "The person's prompt, as read for the brief" and q == "Requirement list read from the person's prompt"
    assert "tender" not in q and "client's brief" not in b


def test_a_brief_and_documents_keep_their_names():
    b, q = _labels(brief={"objectives": {"value": "grow"}})
    assert b == "The client's brief" and q == "Requirement list read from the client's brief"
    b, q = _labels(brief={"objectives": {"value": "grow", "from_intake": True}}, docs={"rfp": {"name": "RFP", "text": "x", "chars": 1}})
    assert b == "The client's documents, as read for the brief" and q == "Requirement list read from the client's tender documents"
