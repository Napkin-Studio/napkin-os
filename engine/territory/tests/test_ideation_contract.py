"""The Ideation document contract (feature ideation-board, slice ideation-contract): the schema, its fixtures and board mode of the
validator (docs/contracts/ideation.md).

Run from engine/: ``PYTHONPATH=. python -m pytest -q territory/tests/test_ideation_contract.py`` (needs jsonschema).
"""
from __future__ import annotations

import copy
import json
import re
from pathlib import Path

import pytest

jsonschema = pytest.importorskip("jsonschema")

from territory import contract, ideation_build  # noqa: E402

TEMPLATES = Path(__file__).resolve().parents[3] / "app" / "templates"
FACTS, FINDINGS = contract.example("facts", board=True), contract.example("findings", board=True)
NAMES = ["data"] + contract.example_states(board=True)


def doc(name="data"):
    return copy.deepcopy(contract.example(name, board=True))


def check(d):
    return contract.check(d, facts=FACTS, findings=FINDINGS)


def rules(ps):
    return {p.rule for p in ps}


def first(d, kind="ideas", pred=lambda v: True):
    return next(k for k, v in d["board"][kind].items() if pred(v))


# ------------------------------------------------------------ the schema


def test_the_schema_is_valid_draft7_and_closed_everywhere():
    s = contract.ideation_schema()
    jsonschema.Draft7Validator.check_schema(s)

    def objects(node):
        if isinstance(node, dict):
            if node.get("type") == "object" and ("properties" in node or "patternProperties" in node):
                yield node
            for v in node.values():
                yield from objects(v)
        elif isinstance(node, list):
            for v in node:
                yield from objects(v)

    # upstream and projection are the carried sources, open by design (as in Territories); everything Ideation writes is closed
    open_ok = {id(s["properties"][k]) for k in ("upstream", "projection")}
    for node in objects(s):
        if id(node) not in open_ok:
            assert node.get("additionalProperties") is False, json.dumps(node)[:120]


def test_every_ref_resolves_and_no_definition_is_unused():
    s = contract.ideation_schema()
    refs = set(re.findall(r'"#/definitions/([A-Za-z0-9_]+)"', json.dumps(s)))
    assert refs <= set(s["definitions"])
    # brief_field and id_fact are read by code (known_cites, ID_KINDS), not by a $ref
    assert set(s["definitions"]) - refs == {"brief_field", "id_fact"}


def test_the_members_are_the_contracts():
    s = contract.ideation_schema()
    # The host starts a new document as {} and checks every write against the whole schema, so the schema requires no member: a
    # person's first card on a new board passes alone. The engine's own output is held to the full set (contract.BOARD_MEMBERS).
    assert s["required"] == [] and s["definitions"]["board"]["required"] == []
    assert contract.BOARD_MEMBERS == ("schema_version", "title", "focus", "crew", "territories", "greenlit", "run", "board")
    assert set(contract.BOARD_MEMBERS) <= set(s["properties"])
    assert not {"expeditions", "journey", "spread", "actions"} & set(s["properties"])
    assert contract.enum("gate_id", board=True) == ("campaigns", "greenlight")
    assert contract.enum("stage_id", board=True) == ("board", "campaigns", "develop", "greenlight", "send")
    assert set(s["definitions"]["run"]["properties"]["approvals"]["properties"]) == {"campaigns", "greenlight"}
    assert "ticked" not in s["definitions"]["insight"]["required"]
    assert "board" in contract.enum("origin_kind", board=True)
    assert contract.enum("idea_kind", board=True) == ("idea", "question", "line", "reference", "execution")
    assert contract.limit("board", "ideas", what="maxProperties", board=True) == 150
    assert contract.limit("board", "themes", what="maxProperties", board=True) == 12
    assert contract.limit("board", "people", what="maxProperties", board=True) == 12
    assert contract.limit("board", "undo", board=True) == 20


def test_the_board_look_is_appearance_where_the_host_reads_it():
    # crates/napkin-host/src/ops/edit.rs clan_appearance_keys reads "x-clan-appearance": true on a property's own schema
    s = contract.ideation_schema()
    assert s["properties"]["board"] == {"$ref": "#/definitions/board"}
    # A top-level member: the host reads appearance only on top-level properties, so board_look sits beside board
    assert s["properties"]["board_look"]["x-clan-appearance"] is True
    assert s["definitions"]["look"]["x-clan-appearance"] is True
    assert "look" not in s["definitions"]["board"]["properties"]


def test_territories_is_untouched_by_board_mode():
    assert "board" not in contract.schema()["properties"]
    assert contract.enum("gate_id") == ("pick", "greenlight")
    assert contract.lock_problems() == []


# ------------------------------------------------------------ the fixtures


@pytest.mark.parametrize("name", NAMES)
def test_every_fixture_passes_the_whole_contract(name):
    d = doc(name)
    assert contract.is_board(d)
    contract.validate(d)
    assert check(d) == []


def test_the_seed_is_a_valid_blank_document():
    seed = json.loads((contract.IDEATION_TEMPLATE / "seed.json").read_text())
    contract.validate(seed)
    assert contract.check(seed) == []
    assert seed["run"]["approvals"] == {} and seed["board"] == {"ideas": {}, "themes": {}, "people": {}}


def test_the_expected_states_exist():
    assert set(contract.example_states(board=True)) == {"empty", "ideas", "themed", "built"}


def test_fixtures_are_the_builders_output_not_hand_edits():
    assert ideation_build.main.__module__
    files = {contract.IDEATION_EXAMPLE_DIR / f"{n}.json": o for n, o in ideation_build.build().items()}
    files[ideation_build.SEED] = ideation_build.seed()
    assert not [str(p) for p, o in files.items() if p.read_text() != json.dumps(o, indent=1, ensure_ascii=False) + "\n"]


def test_the_carried_research_is_territories_example_and_valid_against_the_member_schemas():
    for member, name in ((FACTS, "facts"), (FINDINGS, "findings")):
        assert member == contract.example(name)
        for tpl in ("campaign-research", "ideation"):
            jsonschema.Draft7Validator(json.loads((TEMPLATES / tpl / f"{name}.schema.json").read_text())).validate(member)


def test_the_crew_is_the_five_agents_and_the_room():
    from territory import routes
    d = doc()
    agents = {c["id"]: c for c in routes.CREW}
    for c in d["crew"]:
        if c["id"] == "cr_room":
            assert c["direction"] == "yours"
            continue
        assert (c["name"], c["short"], c["colour"], c["direction"]) == tuple(agents[c["id"]][k] for k in ("name", "short", "colour", "direction"))
    assert {c["id"] for c in d["crew"]} == set(agents) | {"cr_room"}


def test_the_finished_session_follows_the_contracts_flow():
    d = doc()
    b = d["board"]
    assert [s["id"] for s in d["run"]["stages"]] == list(contract.enum("stage_id", board=True))
    ideas = b["ideas"].values()
    assert {i["by"] for i in ideas} == {"person", "agent"}
    assert {i["agent"] for i in ideas if i["by"] == "agent"} == {"core", "feel", "opposite", "adjacent", "outside", "review"}
    assert len({i["who"] for i in ideas if i["by"] == "person"}) == 3
    assert {i["kind"] for i in ideas} >= {"idea", "question", "line", "reference"}
    assert any(len(i.get("parents", [])) > 1 for i in ideas) and any(i.get("batch") for i in ideas)
    assert sum(1 for i in ideas if i.get("placed")) == 1
    assert len(b["themes"]) == 4 and any("was" in t for t in b["themes"].values())
    assert len(d["territories"]) == 4
    assert {t["origin"]["theme"] for t in d["territories"]} == set(b["themes"])
    assert all(t["crew"] == "cr_room" and t["origin"]["kind"] == "board" and t["state"] == "developed" for t in d["territories"])
    assert [g["territory_id"] for g in d["greenlit"]] == d["sends"][0]["territory_ids"]


def test_the_states_are_the_steps_on_the_way():
    e, i, t, b = (doc(n) for n in ("empty", "ideas", "themed", "built"))
    assert "upstream" not in e and not e["focus"]["insights"] and e["board"]["ideas"] and all(c["by"] == "person" for c in e["board"]["ideas"].values())
    assert i["focus"]["insights"] and not i["board"]["themes"] and not any("theme" in c for c in i["board"]["ideas"].values())
    assert t["board"]["themes"] and t["run"]["gate"]["id"] == "campaigns" and not t["territories"]
    assert b["territories"] and all(x["state"] == "found" for x in b["territories"]) and b["run"]["stage"] == "develop"


def test_ids_are_hex_after_their_prefix_and_minted_deterministically():
    d = doc()
    for kind, name in (("ideas", "id_idea"), ("themes", "id_theme"), ("people", "id_person")):
        for k in d["board"][kind]:
            assert contract.pattern(name, board=True).fullmatch(k)
    for kind in ("idea", "theme", "person", "batch"):
        a = contract.mint(kind, "seed", board=True)
        assert a == contract.mint(kind, "seed", board=True)
        assert contract.pattern(f"id_{kind}", board=True).fullmatch(a)


# ------------------------------------------------------------ what is refused


def _unknown_parent(d):
    d["board"]["ideas"][first(d)]["parents"] = ["id_0000aa"]


def _unknown_theme_on_route(d):
    d["territories"][0]["origin"]["theme"] = "th_00ff00"


def _route_without_theme(d):
    d["territories"][0]["origin"].pop("theme")


def _agent_idea_without_agent(d):
    d["board"]["ideas"][first(d, pred=lambda v: v["by"] == "agent")].pop("agent")


def _person_idea_with_agent(d):
    d["board"]["ideas"][first(d, pred=lambda v: v["by"] == "person")]["agent"] = "core"


def _non_hex_idea_id(d):
    ideas = d["board"]["ideas"]
    k = first(d)
    ideas["id_eurozz"] = ideas.pop(k)


def _non_hex_theme_id(d):
    themes = d["board"]["themes"]
    themes["th_costly"] = themes.pop(first(d, "themes"))


def _unknown_card_theme(d):
    d["board"]["ideas"][first(d)]["theme"] = "th_abcdef"


def _unknown_person(d):
    d["board"]["ideas"][first(d, pred=lambda v: v["by"] == "person")]["who"] = "pp_abcdef"


def _unknown_insight(d):
    d["board"]["ideas"][first(d, pred=lambda v: "from" in v)]["from"] = "in_nowhere"


def _unknown_cite(d):
    d["board"]["ideas"][first(d)]["rests_on"] = ["fi_NOWHERE01"]


def _route_crew_not_in_crew(d):
    d["territories"][0]["crew"] = "cr_nobody"


def _too_many_parents(d):
    ids = list(d["board"]["ideas"])
    d["board"]["ideas"][ids[0]]["parents"] = ids[1:6]


def _unknown_member_on_a_card(d):
    d["board"]["ideas"][first(d)]["colour"] = "red"


def _long_card(d):
    d["board"]["ideas"][first(d)]["text"] = "x" * 281


def _expeditions_member(d):
    d["expeditions"] = []


def _pick_gate(d):
    d["run"]["approvals"]["pick"] = d["run"]["approvals"]["campaigns"]


TAMPER = [
    ("a card built on an unknown card", _unknown_parent, "ref"),
    ("a route naming an unknown theme", _unknown_theme_on_route, "ref"),
    ("a route built from the board without its theme", _route_without_theme, "ref"),
    ("an agent's card that does not name the agent", _agent_idea_without_agent, None),
    ("a person's card that names an agent", _person_idea_with_agent, None),
    ("a card id with letters past f", _non_hex_idea_id, None),
    ("a theme id with letters past f", _non_hex_theme_id, None),
    ("a card in an unknown theme", _unknown_card_theme, "ref"),
    ("a card said by someone not in the room", _unknown_person, "ref"),
    ("a card from an unknown insight", _unknown_insight, "ref"),
    ("a card citing what the document does not hold", _unknown_cite, "cite"),
    ("a route whose crew is not in the crew", _route_crew_not_in_crew, "ref"),
    ("a card with five parents", _too_many_parents, "maxItems"),
    ("a member a card does not have", _unknown_member_on_a_card, "additionalProperties"),
    ("a card over 280 characters", _long_card, "maxLength"),
    ("Territories' trails", _expeditions_member, "additionalProperties"),
    ("Territories' pick gate", _pick_gate, "additionalProperties"),
]


@pytest.mark.parametrize("label,fn,rule", TAMPER, ids=[t[0] for t in TAMPER])
def test_tampered_boards_are_refused(label, fn, rule):
    d = doc()
    fn(d)
    ps = check(d)
    assert ps, label
    if rule:
        assert rule in rules(ps), (label, ps)
    for p in ps:
        # words for a person ("the board" is the person's word too), never a member name or a path
        assert not re.search(r"\b(ideas|origin|parents|named_by|rests_on)\b|board\.\w", p.words), p.words


def test_a_card_with_no_theme_yet_is_fine():
    d = doc()
    d["board"]["ideas"][first(d)]["theme"] = None
    assert check(d) == []


# ------------------------------------------------------------ lint: what a person typed is theirs


@pytest.mark.parametrize("words", ["TODO: ask Dan", "**big** idea", "Weekend returns from €29", "null", "# headline"])
def test_lint_ignores_what_a_person_typed(words):
    d = doc()
    b = d["board"]
    b["ideas"][first(d)]["text"] = words
    b["ideas"][first(d, pred=lambda v: "instruction" in v)]["instruction"] = words
    th = first(d, "themes")
    b["themes"][th]["name"] = words[:60]
    b["themes"][th]["line"] = words
    b["people"][first(d, "people")]["name"] = words[:40]
    assert contract.lint(d) == []
    assert check(d) == []


def test_lint_still_reads_what_an_agent_wrote():
    d = doc()
    d["territories"][0]["thought"] = "TODO write the thought"
    d["notes"][0]["text"] = "(to confirm)"
    assert {p.path for p in contract.lint(d)} == {"territories[0].thought", "notes[0].text"}


# ------------------------------------------------------------ the lock walks into a card


def test_snapshot_walks_the_maps_into_a_card():
    snap = contract.snapshot(board=True)
    paths = snap["paths"]
    for p in ("board.ideas.*", "board.ideas.*.text", "board.ideas.*.parents[]", "board.themes.*.was.name", "board.people.*.name",
              "board_look.cards.*.x", "board.undo[].writes[].path", "territories[].origin.theme"):
        assert p in paths, p
    assert sorted(paths["board.ideas.*.kind"]["enum"]) == sorted(contract.enum("idea_kind", board=True))
    assert snap["required"]["board.ideas.*"] == ["at", "by", "kind", "state", "text"]
    # Territories' lock is unchanged by the walk: it has no maps
    assert not [p for p in contract.snapshot()["paths"] if ".*" in p]


def test_the_greenlight_inputs_do_not_read_the_board():
    from territory import gates
    d = doc()
    before = gates.inputs_hash(d, "greenlight")
    d["board"]["ideas"]["id_abcdef12"] = {"text": "A new card", "kind": "idea", "by": "person", "state": "live", "at": "2026-12-04T12:00:00Z"}
    d["board_look"]["zoom"] = 2
    assert gates.inputs_hash(d, "greenlight") == before


def test_a_new_board_takes_a_persons_first_card_and_the_engine_still_needs_every_member():
    first = {"board": {"ideas": {"id_0a1b2c": {"text": "Two coffees, one ticket", "kind": "line", "by": "person", "state": "live",
                                                "at": "2026-12-05T10:00:00Z"}}}}
    assert contract.problems(first) == [], "what the host checks against the Ideation schema: a bare board passes"
    ps = contract.check(first)
    assert {p.words for p in ps} >= {"The document has no crew.", "The board has no themes."}, "what the engine checks: every member"
    from territory import runner
    assert contract.check(runner.prepare(first)) == [], "runner.prepare fills the rest"
