"""UAT RT3 (113, minor wording): internal words a person read on a re-rendered or fresh deck. Offline, invented fixtures only."""
from __future__ import annotations

from deck import assemble, run_deck


def test_a_stage_c_recorded_before_the_rename_never_says_the_old_tool_on_a_re_render():
    st = assemble._normalize({"c": {"ranking": {"reasons": {"t1": "Ranked first by the Territories judge; tier A", "t2": "Greenlit in Territories"},
                                                "by": "the Territories judge's rank"}},
                              "b": {"line": "kept as written"}})
    reasons = st["c"]["ranking"]["reasons"]
    assert reasons == {"t1": "Ranked first by the blind judge; tier A", "t2": "Greenlit in Ideation"}
    assert st["c"]["ranking"]["by"] == "the blind judge's rank"
    assert st["b"] == {"line": "kept as written"}


def test_a_fill_slides_supply_line_never_says_supply_twice():
    assert assemble._supply_line(["Supply team and personnel material (named people; roles)"]) == "Supply team and personnel material (named people; roles)."
    assert assemble._supply_line(["named people", "roles."]) == "Supply: named people; roles."


def test_working_notes_name_a_requirement_in_words_and_never_double_a_full_stop():
    deck = {"meta": {"client": "C", "requirement_coverage": {"rows": [
        {"id": "R4", "kind": "audience", "text": "Reach adults aged 25 to 54 in the county.", "status": "held",
         "held_in": [{"id": "rv-audience-1", "title": "The audience is the adult who makes the bin decision in each home."}]}]}},
        "slides": {}, "order": []}
    notes = run_deck.working_notes(deck)
    assert "R4" not in notes and "(audience)" not in notes
    assert "- Audience: Reach adults aged 25 to 54 in the county. Held in the reserve: The audience is the adult who makes the bin decision in each home." in notes
    assert ".." not in notes
