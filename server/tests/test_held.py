"""napkin.held: who holds a dotted path (middleware-api.md §10.5, generalised to a board's leaf paths: docs/contracts/ideation.md §4)."""
from napkin import held as H

DOC = "doc_board1"


def dec(actor, targets=None, *, action="edit", kind="edit", fields=None, did="d_x"):
    d = {"id": did, "kind": kind, "action": action, "actor": actor, "agent": actor}
    if targets is not None:
        d["targets"] = [f"{DOC}#{t}" for t in targets]
    if fields is not None:
        d["fields_changed"] = fields
    return d


DATA = {"board": {"ideas": {"id_a1": {"text": "A card", "theme": "th_1"}, "id_b2": {"text": "Bare card"}},
                  "themes": {"th_1": {"name": "Theme"}}}}


def test_normalise_reads_both_spellings():
    assert H.normalise(f"{DOC}#board.ideas[id_a1].theme", DOC) == "board.ideas.id_a1.theme"
    assert H.normalise(f"{DOC}#territories[t_x]") == "territories.t_x"
    assert H.normalise("other#board", DOC) is None and H.normalise("nohash") is None
    assert H.dotted("territories[t_x]") == "territories.t_x"


def test_a_persons_leaf_write_holds_that_leaf_only():
    chain = [dec("human:aoife", ["board.ideas.id_a1.theme"])]
    assert H.holder(DOC, DATA, chain, "board.ideas.id_a1.theme") == "a person wrote it last"
    assert H.holder(DOC, DATA, chain, "board.themes.th_1.name") == "it holds a value no decision wrote"   # no decision wrote it at all
    agent_theme = [dec("process:middleware", ["board.themes.th_1"], did="d_t"), *chain]
    assert not H.holder(DOC, DATA, agent_theme, "board.themes.th_1.name")


def test_the_newest_writer_decides_and_a_proposal_writes_nothing():
    person = dec("human:aoife", ["board.ideas.id_a1.theme"], did="d_p")
    agent = dec("process:middleware", ["board.ideas.id_a1.theme"], did="d_a")
    proposal = dec("process:middleware", ["board.ideas.id_a1.theme"], action="propose", did="d_q")
    assert H.holder(DOC, DATA, [agent, person], "board.ideas.id_a1.theme") is None          # newest first: the agent wrote after the person
    assert H.holder(DOC, DATA, [proposal, person], "board.ideas.id_a1.theme")               # a proposal does not take it back
    assert H.last_writer(DOC, [proposal, person], "board.ideas.id_a1.theme") == "d_p"


def test_a_whole_card_target_wrote_every_leaf_but_an_empty_leaf_is_free():
    chain = [dec("human:aoife", ["board.ideas.id_a1"]), dec("human:aoife", ["board.ideas.id_b2"], did="d_b")]
    assert H.holder(DOC, DATA, chain, "board.ideas.id_a1.theme")
    assert H.holder(DOC, DATA, chain, "board.ideas.id_b2.theme") is None, "a card typed with no theme can still be filed"
    named = [dec("human:aoife", ["board.ideas.id_b2.theme"], did="d_c")]
    assert H.holder(DOC, DATA, named, "board.ideas.id_b2.theme"), "a person who names the leaf holds it, empty or not"


def test_a_target_under_the_path_wrote_it():
    chain = [dec("human:aoife", ["territories[t_x]"])]
    assert H.wrote(chain[0], DOC, "territories")
    assert H.holder(DOC, {"territories": [{"id": "t_x"}]}, chain, "territories")


def test_no_targets_reads_fields_changed_and_the_action_as_brief_does():
    whole = dec("human:aoife", fields=["board"], action="move_idea")
    assert H.wrote(whole, DOC, "board.ideas.id_a1.theme"), "a person's patchData names only the top-level key: it wrote the whole board"
    assert H.holder(DOC, DATA, [whole], "board.ideas.id_a1.theme")
    assert H.holder(DOC, DATA, [whole], "board.ideas.id_b2.theme") is None
    named = dec("human:aoife", fields=["board"], action="moved board.ideas.id_b2.theme")
    assert not H.wrote(named, DOC, "board.ideas.id_a1.theme") and H.wrote(named, DOC, "board.ideas.id_b2.theme")
    assert not H.wrote(dec("human:aoife", fields=["territories"]), DOC, "board.ideas.id_a1.theme")


def test_actor_beats_agent_and_verdicts_hold_until_answered():
    d = dec("process:middleware", ["board.ideas.id_a1.theme"])
    d["agent"] = "human:claimed"
    assert not H.is_human(d)
    bad = {"id": "d_v", "kind": "verdict", "polarity": "bad", "actor": "human:aoife", "targets": [f"{DOC}#board.ideas.id_b2.theme"]}
    assert H.holder(DOC, DATA, [bad], "board.ideas.id_b2.theme") == "a person's bad verdict on it is unanswered"
    fix = dec("process:middleware", ["board.ideas.id_b2.theme"], did="d_f")
    assert H.holder(DOC, DATA, [fix, bad], "board.ideas.id_b2.theme") is None
    assert H.held(DOC, DATA, [bad], ["board.ideas.id_b2.theme", "board.ideas.id_a1.text"]) == {"board.ideas.id_b2.theme", "board.ideas.id_a1.text"}
