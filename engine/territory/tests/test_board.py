"""ideation-board: the board's engine steps (engine/territory/board.py): seed, push, combine, suggest, themes, file, redesign, shape.
Run from engine/: ``PYTHONPATH=. python -m pytest -q territory/tests/test_board.py``. No real model is called: FakeLLM answers every stage.
The documents are built here, small and inline, to the shape of docs/contracts/ideation.md §3 (the fixtures are not read)."""
from __future__ import annotations

import copy
import json
import re

import pytest

pytest.importorskip("jsonschema")

from territory import board, llm as llm_mod  # noqa: E402
from territory.llm import STAGE_MODEL, FakeLLM  # noqa: E402

AT = "2026-12-04T10:00:00Z"
PIN = "f_LINEA01"
FIND = "fi_LINEA02"
FACTS = [{"id": PIN, "key": "weekend rail trips", "value": "Weekend journeys rose by a third last year", "sources": ["s1"]}]
FINDINGS = [{"id": FIND, "statement": "People treat the train home as the end of the weekend, not part of it", "status": "verified", "cites": [PIN]}]
IN1, IN2 = "in_journey", "in_sunday"
ID_RE = {"idea": re.compile(r"^id_[0-9a-f]{6,12}$"), "theme": re.compile(r"^th_[0-9a-f]{6,12}$"), "batch": re.compile(r"^b_[0-9a-f]{6,12}$")}


def card(text, *, by="person", agent=None, kind="idea", theme=None, rests_on=None, parents=None, state="live", frm=None):
    c = {"text": text, "kind": kind, "by": by, "state": state, "at": AT}
    if agent:
        c["agent"] = agent
    if theme:
        c["theme"] = theme
    if rests_on:
        c["rests_on"] = rests_on
    if parents:
        c["parents"] = parents
    if frm:
        c["from"] = frm
    return c


def make_doc(*, linked=True, ideas=None, themes=None, territories=None):
    d = {"schema_version": 1, "title": "Linea weekend return", "crew": [], "territories": territories or [], "greenlit": [], "run": {"state": "building"},
         "board": {"ideas": ideas or {}, "themes": themes or {}}}
    if linked:
        d["upstream"] = {"doc_brief": {"title": "Linea", "insight": "The weekend ends when the train leaves.",
                                       "single_minded_proposition": "Linea makes the ride home part of the weekend.",
                                       "audience": "Couples in their thirties who go away for the weekend by rail."}}
        d["focus"] = {"sources": [{"id": s, "in_play": True} for s in ("brief:insight", "brief:smp", "brief:audience", PIN, FIND)],
                      "insights": [{"id": IN1, "kind": "tension", "text": "They want the weekend to last, but the ride home feels like Monday.",
                                    "evidence": ["brief:insight", FIND], "strength": "moderate", "by": "engine"},
                                   {"id": IN2, "kind": "truth", "text": "Sunday evening is the saddest hour of the week.",
                                    "evidence": [PIN], "strength": "thin", "by": "engine"}]}
    else:
        d["focus"] = {"sources": [], "insights": []}
    return d


def ideas_doc(linked=True):
    return make_doc(linked=linked, ideas={
        "id_aaaa0001": card("Make the carriage a Sunday lounge with the papers and a slow breakfast.", by="agent", agent="feel", rests_on=[FIND], frm=IN1),
        "id_aaaa0002": card("Count the ride home as the last hour of the trip, not the first of the week.", rests_on=[]),
        "id_aaaa0003": card("What would a weekend look like if it ended on Tuesday?", kind="question"),
        "id_aaaa0004": card("A timetable that lists sunsets instead of stations.", by="agent", agent="outside", parents=["id_aaaa0001"]),
    })


def leaf_paths(patch):
    """Every path a merge patch writes: a new card or theme is one path (``board.ideas.<id>``); a change is its leaf paths."""
    out = [k for k in patch if k != "board"]
    for m, items in (patch.get("board") or {}).items():
        for i, v in items.items():
            new = "text" in v or ("named_by" in v and "order" in v and "name" in v)
            out += [f"board.{m}.{i}"] if new else [f"board.{m}.{i}.{k}" for k in v]
    return out


def assert_named(out):
    """Every path the patch writes is named by a record's targets (the job's rule), and no record targets a path the patch does not write."""
    targets = {t for d in out["decisions"] if d["action"] != "propose" for t in d["targets"]}
    for p in leaf_paths(out["patch"]):
        if p == "territories":
            assert any(t.startswith("territories[") for t in targets)
        else:
            assert p in targets, (p, targets)
    for d in out["decisions"]:
        assert set(d) >= {"agent", "action", "targets", "cites", "rationale", "item"}
        assert d["agent"] in board.AGENTS
        assert isinstance(d["rationale"], str)


def by_agent(fn):
    """A board_seed / board_push answer that depends on who is asked."""
    def answer(user):
        return fn(json.loads(user))
    return answer


SEED_TEXT = {"core": "Say it plainly: the weekend lasts until you step off the train.",
             "feel": "The warm, slow feeling of a Sunday kept going all the way home.",
             "opposite": "A loud celebration of Monday, so the ride home is the party before it.",
             "adjacent": "Borrow the hotel late checkout: a ticket that checks you out of the weekend later.",
             "outside": "Treat the ride home like an observatory: the window is a telescope on the weekend just gone."}


def seed_answer(u):
    a = u["agent"]
    linked = "brief" not in u
    base = SEED_TEXT[a]
    return {"cards": [{"text": f"{base} Take {n}.", "from": IN1 if linked else "in_madeup", "rests_on": [FIND] if linked else ["brief:smp"],
                       "why": "The insight says the weekend ends too soon."} for n in range(1, 5)]}


# ---------------------------------------------------------------- models and ids


def test_stage_models():
    assert STAGE_MODEL["board_seed"] == STAGE_MODEL["board_push"] == STAGE_MODEL["board_combine"] == llm_mod.IDEA_MODEL
    assert llm_mod.IDEA_MODEL in ("claude-fable-5-2",) or llm_mod.IDEA_MODEL  # NAPKIN_IDEATION_IDEA_MODEL may override
    for s in ("board_themes", "board_redesign", "board_shape"):
        assert STAGE_MODEL[s] == "claude-opus-5-5"
    for s in ("board_suggest", "board_file"):
        assert STAGE_MODEL[s] == "claude-sonnet-5-5"


def test_mint_is_hex_and_deterministic():
    for kind, rx in ID_RE.items():
        a, b = board.mint(kind, "x"), board.mint(kind, "x")
        assert a == b and rx.match(a)
    assert board.mint("idea", "x") != board.mint("idea", "y")


def test_every_prompt_exists_and_asks_for_json():
    for s in ("seed", "push", "combine", "suggest", "themes", "file", "redesign", "shape"):
        text = llm_mod.prompt(f"board_{s}")
        assert "Return JSON only" in text, s
        assert "no brief is linked" in text, s
    assert "material" in llm_mod.prompt("board_themes") and "bet" in llm_mod.prompt("board_themes")


# ---------------------------------------------------------------- seed


def test_seed_five_agents_five_batches():
    doc = make_doc(ideas={"id_aaaa0002": card("Count the ride home as the last hour of the trip.")})
    before = copy.deepcopy(doc)
    fake = FakeLLM({"board_seed": by_agent(seed_answer)})
    out = board.seed(doc, fake, facts=FACTS, findings=FINDINGS, at=AT)
    assert doc == before                                     # pure: the document is not changed
    assert fake.calls.count("board_seed") == 5 and out["error"] is None
    made = out["patch"]["board"]["ideas"]
    assert len(made) == 20                                   # 4 each (3-5 asked)
    assert len({c["batch"] for c in made.values()}) == 5
    for cid, c in made.items():
        assert ID_RE["idea"].match(cid) and ID_RE["batch"].match(c["batch"])
        assert c["by"] == "agent" and c["agent"] in board.SEED_AGENTS and c["push"] == "seed" and c["kind"] == "idea" and c["state"] == "live"
        assert c["from"] == IN1 and c["rests_on"] == [FIND] and c["at"] == AT
        assert "theme" not in c and "placed" not in c
    assert {c["agent"] for c in made.values()} == set(board.SEED_AGENTS)
    assert len(out["decisions"]) == 20 and all(d["action"] == "seed_idea" and d["cites"] == [IN1, FIND] for d in out["decisions"])
    assert_named(out)


def test_seed_reads_the_board_and_deals_insights():
    doc = make_doc(ideas={"id_aaaa0002": card("Count the ride home as the last hour of the trip.")})
    seen = []
    fake = FakeLLM({"board_seed": by_agent(lambda u: seen.append(u) or seed_answer(u))})
    board.seed(doc, fake, facts=FACTS, findings=FINDINGS)
    by = {u["agent"]: u for u in seen}
    assert by["core"]["start_from"] == [IN1] and by["feel"]["start_from"] == [IN2]
    assert by["core"]["on_the_board"][0]["text"].startswith("Count the ride home")
    assert {s["id"] for s in by["core"]["sources"]} == {"brief:insight", "brief:smp", "brief:audience", PIN, FIND}
    assert by["core"]["heading"]["go"].startswith("Stay on the proposition")
    assert len(by["core"]["others"]) == 4


def test_seed_no_brief_cites_nothing():
    doc = make_doc(linked=False)
    seen = []
    fake = FakeLLM({"board_seed": by_agent(lambda u: seen.append(u) or seed_answer(u))})
    out = board.seed(doc, fake, at=AT)
    assert all(u["brief"] == board.NO_BRIEF and "insights" not in u for u in seen)
    made = out["patch"]["board"]["ideas"]
    assert len(made) == 20
    for c in made.values():
        assert "from" not in c and "rests_on" not in c          # what the model cited anyway is taken off
    assert all(d["cites"] == [] for d in out["decisions"])


def test_seed_drops_bad_cards_and_asks_once_more():
    calls = {"n": 0}

    def answer(u):
        if u["agent"] != "core":
            return seed_answer(u)
        calls["n"] += 1
        if "redo" not in u:
            return {"cards": [{"text": "Rests on a made up pin.", "from": IN1, "rests_on": ["f_NOTREAL1"]},
                              {"text": "Mentions in_journey by its id.", "from": IN1, "rests_on": [FIND]},
                              {"text": "", "from": IN1}, "not a card",
                              {"text": "Rests on nothing at all."}]}
        return {"cards": [{"text": "Plain: the weekend lasts until you step off.", "from": IN1, "rests_on": [FIND]}]}

    out = board.seed(make_doc(), FakeLLM({"board_seed": by_agent(answer)}), facts=FACTS, findings=FINDINGS)
    assert calls["n"] == 2
    core = [c for c in out["patch"]["board"]["ideas"].values() if c["agent"] == "core"]
    assert [c["text"] for c in core] == ["Plain: the weekend lasts until you step off."]
    reasons = " ".join(d["reason"] for d in out["dropped"])
    assert "not on the board" in reasons and "internal id" in reasons and "nothing under it" in reasons


def test_seed_one_agent_failing_keeps_the_others():
    def answer(u):
        if u["agent"] == "outside":
            raise TimeoutError("slow")
        return seed_answer(u)
    out = board.seed(make_doc(), FakeLLM({"board_seed": by_agent(answer)}), facts=FACTS, findings=FINDINGS)
    assert len(out["patch"]["board"]["ideas"]) == 16 and "far outside" in out["error"].lower()


def test_seed_respects_the_limit():
    full = make_doc(ideas={f"id_{n:08x}": card(f"Card {n}") for n in range(150)})
    with pytest.raises(board.Refused, match="150"):
        board.seed(full, FakeLLM({"board_seed": seed_answer}))
    nearly = make_doc(ideas={f"id_{n:08x}": card(f"Card {n}") for n in range(147)})
    out = board.seed(nearly, FakeLLM({"board_seed": by_agent(seed_answer)}), facts=FACTS, findings=FINDINGS)
    assert len(out["patch"]["board"]["ideas"]) == 3
    with pytest.raises(board.Refused):
        board.seed(make_doc(), FakeLLM({}), agents=["review"])


# ---------------------------------------------------------------- push and combine


def push_answer(u):
    n = 1 if u["count"] == "1" else 3
    return {"cards": [{"text": f"A {u['push']['kind']} take {i} on the slow Sunday lounge.", "rests_on": [FIND], "why": "It keeps the job."}
                      for i in range(n)]}


@pytest.mark.parametrize("cid,kind,agent", [("id_aaaa0001", "same", "feel"), ("id_aaaa0002", "same", "core"), ("id_aaaa0001", "opposite", "opposite"),
                                            ("id_aaaa0001", "next", "adjacent"), ("id_aaaa0001", "rival", "review"), ("id_aaaa0004", "words", "core")])
def test_push_agent_mapping(cid, kind, agent):
    seen = []
    fake = FakeLLM({"board_push": by_agent(lambda u: seen.append(u) or push_answer(u))})
    out = board.push(ideas_doc(), fake, cid, kind, "Make it about the dog" if kind == "words" else None, facts=FACTS, findings=FINDINGS, at=AT)
    made = out["patch"]["board"]["ideas"]
    assert seen[0]["agent"] == agent and all(c["agent"] == agent for c in made.values())
    assert len(made) == (1 if kind == "rival" else 3)
    assert len({c["batch"] for c in made.values()}) == 1
    for c in made.values():
        assert c["parents"] == [cid] and c["push"] == kind
        assert (c.get("instruction") == "Make it about the dog") == (kind == "words")
    assert all(d["action"] == "push_idea" and d["agent"] == agent for d in out["decisions"])
    assert_named(out)


def test_push_context_chain_sources_and_others():
    seen = []
    fake = FakeLLM({"board_push": by_agent(lambda u: seen.append(u) or push_answer(u))})
    board.push(ideas_doc(), fake, "id_aaaa0004", "same", facts=FACTS, findings=FINDINGS)
    u = seen[0]
    assert u["card"]["id"] == "id_aaaa0004" and [p["id"] for p in u["parents"]] == ["id_aaaa0001"]
    assert {s["id"] for s in u["card_sources"]} == {IN1, FIND}             # the parent's sources come along
    assert all("Sunset" not in o["text"] and "sunsets" not in o["text"] for o in u["on_the_board"])
    assert len(u["on_the_board"]) == 3


def test_push_refusals():
    doc = ideas_doc()
    with pytest.raises(board.Refused):
        board.push(doc, FakeLLM({}), "id_nothere1", "same")
    with pytest.raises(board.Refused):
        board.push(doc, FakeLLM({}), "id_aaaa0001", "sideways")
    with pytest.raises(board.Refused):
        board.push(doc, FakeLLM({}), "id_aaaa0001", "words")             # own words need the words
    full = make_doc(ideas={f"id_{n:08x}": card(f"Card {n}") for n in range(150)})
    with pytest.raises(board.Refused):
        board.push(full, FakeLLM({}), "id_00000001", "same")


def test_push_drops_repeats_of_the_board():
    fake = FakeLLM({"board_push": {"cards": [{"text": "A timetable that lists sunsets instead of stations."},
                                             {"text": "Fresh: the guard reads Sunday's weather report as a bedtime story."}]}})
    out = board.push(ideas_doc(), fake, "id_aaaa0001", "opposite")
    assert [c["text"] for c in out["patch"]["board"]["ideas"].values()] == ["Fresh: the guard reads Sunday's weather report as a bedtime story."]
    assert out["dropped"][0]["reason"] == "duplicate"


def test_combine():
    seen = []
    fake = FakeLLM({"board_combine": by_agent(lambda u: seen.append(u) or {"card": {"text": "A sunset timetable read aloud in a Sunday lounge.",
                                                                                     "from": IN1, "rests_on": [FIND], "why": "Both slow the end down."}})})
    out = board.combine(ideas_doc(), fake, ["id_aaaa0001", "id_aaaa0004"], "keep it gentle", facts=FACTS, findings=FINDINGS, at=AT)
    (cid, c), = out["patch"]["board"]["ideas"].items()
    assert ID_RE["idea"].match(cid) and c["parents"] == ["id_aaaa0001", "id_aaaa0004"] and c["agent"] == "core" and c["push"] == "combine"
    assert c["instruction"] == "keep it gentle" and ID_RE["batch"].match(c["batch"])
    assert out["decisions"][0]["action"] == "combine_ideas" and seen[0]["instruction"] == "keep it gentle"
    assert_named(out)
    with pytest.raises(board.Refused):
        board.combine(ideas_doc(), fake, ["id_aaaa0001"])
    with pytest.raises(board.Refused):
        board.combine(ideas_doc(), fake, ["id_aaaa0001", "id_aaaa0002", "id_aaaa0003", "id_aaaa0004", "id_aaaa0005"])


def test_combine_no_brief():
    fake = FakeLLM({"board_combine": {"card": {"text": "A sunset timetable read aloud.", "rests_on": ["brief:smp"]}}})
    out = board.combine(ideas_doc(linked=False), fake, ["id_aaaa0001", "id_aaaa0004"])
    c = next(iter(out["patch"]["board"]["ideas"].values()))
    assert "rests_on" not in c and out["decisions"][0]["cites"] == []


# ---------------------------------------------------------------- suggest


def test_suggest_only_the_rooms_bare_cards():
    seen = []
    fake = FakeLLM({"board_suggest": by_agent(lambda u: seen.append(u) or {"cards": [
        {"id": "id_aaaa0002", "suggested": [FIND, "f_NOTREAL1", IN1], "why": "The finding says the ride home ends the weekend."},
        {"id": "id_aaaa0001", "suggested": [PIN]},                        # an agent's card: not asked about
        {"id": "id_aaaa0003", "suggested": ["f_NOTREAL1"]}]})})
    out = board.suggest(ideas_doc(), fake, facts=FACTS, findings=FINDINGS)
    assert {c["id"] for c in seen[0]["cards"]} == {"id_aaaa0002", "id_aaaa0003"}
    assert out["patch"] == {"board": {"ideas": {"id_aaaa0002": {"suggested": [FIND, IN1]}}}}
    assert out["decisions"][0]["action"] == "suggest_source" and out["decisions"][0]["targets"] == ["board.ideas.id_aaaa0002.suggested"]
    assert_named(out)


def test_suggest_no_brief_or_held_makes_no_call():
    fake = FakeLLM({})
    assert board.suggest(ideas_doc(linked=False), fake)["patch"] == {} and fake.calls == []
    held = {"board.ideas.id_aaaa0002.suggested", "board.ideas.id_aaaa0003.suggested"}
    assert board.suggest(ideas_doc(), fake, held=held)["patch"] == {} and fake.calls == []


# ---------------------------------------------------------------- themes


def themes_answer(u):
    return {"themes": [
        {"name": "The longer weekend", "line": "The weekend ends when you get home, not when you board.", "rests_on": [IN1, FIND], "order": 0,
         "cards": ["id_aaaa0001", "id_aaaa0002", "id_aaaa0003"], "why": "They all stretch the weekend."},
        {"name": "Sunset by rail", "line": "The ride home is the best view of the weekend.", "rests_on": [PIN], "order": 1,
         "cards": ["id_aaaa0004", "id_nothere1"]},
        {"name": "Bad theme naming in_journey", "line": "x", "cards": []},
        {"name": "Made up source", "line": "y", "rests_on": ["f_NOTREAL1"], "cards": []}]}


def test_themes_place_cards_and_respect_held():
    seen = []
    doc = ideas_doc()
    doc["board"]["ideas"]["id_aaaa0003"]["theme"] = "th_00000001"
    doc["board"]["themes"] = {"th_00000001": {"name": "Questions", "named_by": "person", "order": 0}}
    held = {"board.ideas.id_aaaa0003.theme"}
    out = board.themes(doc, FakeLLM({"board_themes": by_agent(lambda u: seen.append(u) or themes_answer(u))}), held, facts=FACTS, findings=FINDINGS)
    new = out["patch"]["board"]["themes"]
    assert len(new) == 2 and all(ID_RE["theme"].match(t) for t in new)
    assert sorted(t["order"] for t in new.values()) == [1, 2]          # order 0 is the person's theme
    assert all(t["named_by"] == "agent" for t in new.values())
    names = {t["name"]: k for k, t in new.items()}
    ideas = out["patch"]["board"]["ideas"]
    assert ideas["id_aaaa0001"] == {"theme": names["The longer weekend"]} and ideas["id_aaaa0004"] == {"theme": names["Sunset by rail"]}
    assert "id_aaaa0003" not in ideas                                    # held: never written
    prop = [d for d in out["decisions"] if d["action"] == "propose"]
    assert prop == [{"agent": "review", "action": "propose", "targets": ["board.ideas.id_aaaa0003.theme"], "cites": [IN1, FIND],
                     "rationale": prop[0]["rationale"], "item": "id_aaaa0003", "proposed_value": names["The longer weekend"]}]
    assert {d["reason"] for d in out["dropped"]} >= {"text names an internal id"}
    assert any("not on the board" in d["reason"] for d in out["dropped"])
    u = seen[0]
    mat = {c["id"]: c["material"] for c in u["cards"]}
    assert mat["id_aaaa0003"] is True and mat["id_aaaa0001"] is False
    assert next(c for c in u["cards"] if c["id"] == "id_aaaa0003")["placed_by_a_person"] is True
    assert_named(out)


def test_themes_reuse_keeps_a_held_name():
    doc = ideas_doc()
    doc["board"]["themes"] = {"th_00000001": {"name": "Long weekend", "line": "Old line.", "named_by": "person", "order": 0}}
    held = {"board.themes.th_00000001.name"}
    ans = {"themes": [{"same_as": "th_00000001", "name": "The longer weekend", "line": "The weekend ends at home.", "rests_on": [IN1], "order": 0,
                       "cards": ["id_aaaa0001"]}]}
    out = board.themes(doc, FakeLLM({"board_themes": ans}), held, facts=FACTS, findings=FINDINGS)
    t = out["patch"]["board"]["themes"]["th_00000001"]
    assert t == {"line": "The weekend ends at home."}
    assert [d["proposed_value"] for d in out["decisions"] if d["action"] == "propose"] == ["The longer weekend"]
    assert out["patch"]["board"]["ideas"]["id_aaaa0001"] == {"theme": "th_00000001"}
    assert_named(out)


def test_themes_no_brief_and_limits():
    ans = {"themes": [{"name": "The longer weekend", "line": "Ends at home.", "rests_on": ["brief:smp"], "order": 0, "cards": ["id_aaaa0001"]}]}
    out = board.themes(ideas_doc(linked=False), FakeLLM({"board_themes": ans}), set())
    (t,) = out["patch"]["board"]["themes"].values()
    assert "rests_on" not in t
    full = ideas_doc()
    full["board"]["themes"] = {f"th_{n:08x}": {"name": f"T{n}", "named_by": "agent", "order": n} for n in range(12)}
    with pytest.raises(board.Refused, match="12"):
        board.themes(full, FakeLLM({}), set())
    with pytest.raises(board.Refused):
        board.themes(make_doc(ideas={"id_aaaa0003": card("A question?", kind="question")}), FakeLLM({}), set())


# ---------------------------------------------------------------- file


def filed_doc():
    doc = ideas_doc()
    doc["board"]["themes"] = {"th_00000001": {"name": "The longer weekend", "line": "Ends at home.", "rests_on": [IN1], "named_by": "agent", "order": 0}}
    doc["board"]["ideas"]["id_aaaa0001"]["theme"] = "th_00000001"
    return doc


def test_file_unfiled_cards_and_one_new_theme():
    seen = []
    ans = {"filed": [{"card": "id_aaaa0002", "theme": "th_00000001", "why": "It stretches the weekend."},
                     {"card": "id_aaaa0004", "theme": "new"}, {"card": "id_aaaa0001", "theme": "th_00000001"},
                     {"card": "id_aaaa0003", "theme": "th_nothere1"}],
           "new_theme": {"name": "Sunset by rail", "line": "The ride home is the best view.", "rests_on": [PIN]}}
    held = {"board.ideas.id_aaaa0003.theme"}
    out = board.file(filed_doc(), FakeLLM({"board_file": by_agent(lambda u: seen.append(u) or ans)}), held, facts=FACTS, findings=FINDINGS)
    assert {c["id"] for c in seen[0]["cards"]} == {"id_aaaa0002", "id_aaaa0004"}      # filed and held cards are not sent
    (nid, nt), = out["patch"]["board"]["themes"].items()
    assert ID_RE["theme"].match(nid) and nt["name"] == "Sunset by rail" and nt["order"] == 1
    assert out["patch"]["board"]["ideas"] == {"id_aaaa0002": {"theme": "th_00000001"}, "id_aaaa0004": {"theme": nid}}
    assert sorted(d["action"] for d in out["decisions"]) == ["file_idea", "file_idea", "find_theme"]
    assert_named(out)


def test_file_never_adds_past_twelve():
    doc = filed_doc()
    doc["board"]["themes"].update({f"th_{n:08x}": {"name": f"T{n}", "named_by": "agent", "order": n} for n in range(2, 13)})
    ans = {"filed": [{"card": "id_aaaa0002", "theme": "th_00000001"}, {"card": "id_aaaa0004", "theme": "new"}],
           "new_theme": {"name": "Sunset by rail", "line": "x"}}
    seen = []
    out = board.file(doc, FakeLLM({"board_file": by_agent(lambda u: seen.append(u) or ans)}), set())
    assert seen[0]["may_add_a_theme"] is False and "themes" not in out["patch"]["board"]
    assert out["patch"]["board"]["ideas"] == {"id_aaaa0002": {"theme": "th_00000001"}}


def test_file_nothing_to_file_makes_no_call():
    doc = filed_doc()
    for c in doc["board"]["ideas"].values():
        c["theme"] = "th_00000001"
    fake = FakeLLM({})
    assert board.file(doc, fake, set())["patch"] == {} and fake.calls == []


# ---------------------------------------------------------------- redesign


def test_redesign_name_not_held():
    ans = {"theme": {"name": "Weekend, extended", "line": "The weekend ends at your door, not on the platform.", "why": "New cards stretch it."}}
    out = board.redesign(filed_doc(), FakeLLM({"board_redesign": ans}), "th_00000001", set(), facts=FACTS, findings=FINDINGS)
    t = out["patch"]["board"]["themes"]["th_00000001"]
    assert t["name"] == "Weekend, extended" and t["line"].startswith("The weekend ends at your door")
    assert t["was"] == {"name": "The longer weekend", "line": "Ends at home."} and "named_by" not in t      # it was the agent's already
    assert out["decisions"][0]["action"] == "redesign_theme"
    assert_named(out)


def test_redesign_held_name_is_a_proposal():
    doc = filed_doc()
    doc["board"]["themes"]["th_00000001"]["named_by"] = "person"
    seen = []
    ans = {"theme": {"name": "Weekend, extended", "line": "The weekend ends at your door."}}
    out = board.redesign(doc, FakeLLM({"board_redesign": by_agent(lambda u: seen.append(u) or ans)}), "th_00000001",
                         {"board.themes.th_00000001.name"})
    assert seen[0]["keep_the_name"] is True
    t = out["patch"]["board"]["themes"]["th_00000001"]
    assert "name" not in t and "named_by" not in t and t["line"] == "The weekend ends at your door." and t["was"]["name"] == "The longer weekend"
    assert [d["proposed_value"] for d in out["decisions"] if d["action"] == "propose"] == ["Weekend, extended"]
    assert_named(out)
    with pytest.raises(board.Refused):
        board.redesign(doc, FakeLLM({}), "th_nothere1", set())


def test_redesign_bad_output_is_not_written():
    fake = FakeLLM({"board_redesign": {"theme": {"name": "Weekend", "line": "Rests on th_00000001 **now**"}}})
    out = board.redesign(filed_doc(), fake, "th_00000001", set())
    assert out["patch"] == {} and out["error"] and fake.calls.count("board_redesign") == 2


# ---------------------------------------------------------------- shape


def shape_llm(route):
    return FakeLLM({"board_shape": route,
                    "sort": lambda u: {"tiers": [{"id": r["id"], "tier": "stretch", "reason": "x", "group": "g"} for r in json.loads(u)["territories"]]},
                    "distance": lambda u: {"routes": [{"id": r["id"], "distance": 0.4, "reason": "x"} for r in json.loads(u)["routes"]]}})


ROUTE = {"route": {"cites": [IN1, PIN], "name": "The Longer Weekend", "thought": "Linea makes the ride home the last good hour of the weekend.",
                   "why": "The finding says the ride home ends the weekend.", "tension": "They want the weekend to last, but Monday starts at the platform.",
                   "sketch": "A carriage with Sunday papers and a slow breakfast.", "risk": "It could read as a lounge upgrade."}}


def test_shape_one_route_through_routes():
    doc = filed_doc()
    fake = shape_llm(ROUTE)
    out = board.shape(doc, fake, "th_00000001", facts=FACTS, findings=FINDINGS)
    (r,) = out["patch"]["territories"]
    assert r["crew"] == "cr_room" and r["origin"] == {"kind": "board", "theme": "th_00000001"} and r["state"] == "found" and r["status"] == "live"
    assert r["evidence"] == ["brief:insight", FIND, PIN]                  # the insight became its sources
    assert r["distance"] == 0.4 and r["band"] == "stretch" and r["tier"] == "stretch" and r["theme"] == "The longer weekend"
    assert sorted(fake.calls) == ["board_shape", "distance", "sort"]          # no kill check on the board
    assert out["decisions"][0]["action"] == "build_campaign" and out["decisions"][0]["targets"] == [f"territories[{r['id']}]"]
    assert_named(out)


def test_shape_no_brief_rests_on_nothing():
    doc = filed_doc()
    for k in ("upstream",):
        doc.pop(k)
    doc["focus"] = {"sources": [], "insights": []}
    doc["board"]["themes"]["th_00000001"].pop("rests_on")
    seen = []
    fake = shape_llm(by_agent(lambda u: seen.append(u) or ROUTE))
    out = board.shape(doc, fake, "th_00000001")
    (r,) = out["patch"]["territories"]
    assert r["evidence"] == [] and seen[0]["brief"] == board.NO_BRIEF


def test_shape_unknown_cite_retried_then_refused():
    bad = copy.deepcopy(ROUTE)
    bad["route"]["cites"] = ["f_NOTREAL1"]
    fake = shape_llm(bad)
    out = board.shape(filed_doc(), fake, "th_00000001", facts=FACTS, findings=FINDINGS)
    assert out["patch"] == {} and out["error"] and fake.calls.count("board_shape") == 2


def test_shape_refusals():
    doc = filed_doc()
    doc["board"]["themes"]["th_00000002"] = {"name": "Empty", "named_by": "agent", "order": 1}
    with pytest.raises(board.Refused):
        board.shape(doc, FakeLLM({}), "th_00000002")
    with pytest.raises(board.Refused):
        board.shape(doc, FakeLLM({}), "th_nothere1")


# ---------------------------------------------------------------- the idea model's fallback (LiveLLM, offline)


class _NotFound(Exception):
    status_code = 404


def _live_with(monkeypatch, *, probe_error):
    import brief_llm as L
    asked = []

    def json_call(text, system=None, model=None, parse=None, **kw):
        asked.append(model)
        if model == "claude-opus-5-5":
            return parse('{"cards": []}')
        return None                                  # the link failed and _json_call swallowed why

    def call_link(provider, model, *a, **kw):
        raise probe_error

    monkeypatch.setattr(L, "_json_call", json_call)
    monkeypatch.setattr(L, "_call_link", call_link)
    monkeypatch.setitem(STAGE_MODEL, "board_seed", "claude-fable-5-2")
    return llm_mod.LiveLLM(approved=True), asked


def test_idea_stage_falls_back_on_not_found(monkeypatch):
    live, asked = _live_with(monkeypatch, probe_error=_NotFound("model: claude-fable-5-2"))
    obj, usage = live("board_seed", "s", "u")
    assert obj == {"cards": []} and asked == ["claude-fable-5-2", "claude-opus-5-5"]
    assert usage["model"] == "claude-opus-5-5" and usage["fallback_from"] == "claude-fable-5-2"


def test_idea_stage_does_not_fall_back_on_other_errors(monkeypatch):
    import brief_llm as L
    live, asked = _live_with(monkeypatch, probe_error=TimeoutError("slow"))
    with pytest.raises(L.NoClaudeAvailable):
        live("board_seed", "s", "u")
    assert asked == ["claude-fable-5-2"]


def test_only_idea_stages_fall_back(monkeypatch):
    import brief_llm as L
    live, asked = _live_with(monkeypatch, probe_error=_NotFound("x"))
    monkeypatch.setitem(STAGE_MODEL, "board_themes", "claude-fable-5-2")
    with pytest.raises(L.NoClaudeAvailable):
        live("board_themes", "s", "u")
    assert asked == ["claude-fable-5-2"]


# ---------------------------------------------------------------- a picture's caption (ideation-pictures)

PNG = {"media_type": "image/png", "data": "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="}


def picture_doc(**extra):
    d = ideas_doc()
    d["board"]["ideas"]["id_aaaa0009"] = {**card("platform-4", kind="reference"), "picture": "board/abc-platform-4.png", **extra}
    return d


def test_caption_reads_the_picture_and_writes_it_once_as_the_review_agents_decision():
    seen = []
    fake = FakeLLM({"board_caption": lambda u: seen.append(u) or {"caption": "A crowded platform at dusk, a sign reading “Platform 4”.",
                                                                    "why": "The sign and the light."}})
    out = board.caption(picture_doc(), fake, "id_aaaa0009", PNG)
    image, text = seen[0]
    assert image == {"type": "image", "source": {"type": "base64", **PNG}}, "the picture goes to the model as an image block"
    assert json.loads(text["text"])["card"] == {"words": "platform-4", "kind": "reference"}
    assert out["patch"] == {"board": {"ideas": {"id_aaaa0009": {"caption": "A crowded platform at dusk, a sign reading “Platform 4”."}}}}
    (d,) = out["decisions"]
    assert d["agent"] == "review" and d["action"] == "caption_picture" and d["targets"] == ["board.ideas.id_aaaa0009.caption"]
    assert STAGE_MODEL["board_caption"] == "claude-sonnet-5-5"
    # written once: a card that has one is left alone, with no call
    again = FakeLLM({})
    assert board.caption(picture_doc(caption="Already said."), again, "id_aaaa0009", PNG)["patch"] == {} and again.calls == []


def test_caption_refuses_in_words_with_no_picture_and_drops_a_long_or_id_caption():
    with pytest.raises(board.Refused, match="no picture"):
        board.caption(ideas_doc(), FakeLLM({}), "id_aaaa0002", PNG)
    with pytest.raises(board.Refused, match="did not come with the request"):
        board.caption(picture_doc(), FakeLLM({}), "id_aaaa0009", {"media_type": "image/tiff", "data": "x"})
    with pytest.raises(board.Refused, match="too large"):
        board.caption(picture_doc(), FakeLLM({}), "id_aaaa0009", {"media_type": "image/png", "data": "A" * (board.CAPTION_MAX_B64 + 1)})
    fake = FakeLLM({"board_caption": {"caption": "x" * 200}})
    out = board.caption(picture_doc(), fake, "id_aaaa0009", PNG)
    assert out["patch"] == {} and out["error"] and fake.calls == ["board_caption", "board_caption"], "one more try, naming why, then words"


def test_the_agents_read_a_pictures_caption_in_its_place():
    v = board._view("id_aaaa0009", {**card("platform-4", kind="reference"), "picture": "p.png", "caption": "A crowded platform at dusk."})
    assert v["picture_shows"] == "A crowded platform at dusk."


# ---------------------------------------------------------------- thin areas (ideation-thin-areas)


def thin_doc():
    d = ideas_doc()
    d["board"]["themes"] = {"th_aaaa0001": {"name": "The longer weekend", "line": "The ride home is part of the weekend.", "named_by": "agent", "order": 0}}
    d["board"]["ideas"]["id_aaaa0002"]["theme"] = "th_aaaa0001"
    return d


def test_thin_writes_cards_in_the_thin_directions_as_their_agents_and_files_only_what_belongs():
    seen = []
    fake = FakeLLM({"board_thin": lambda u: seen.append(json.loads(u)) or {"gaps": [
        {"direction": "opposite", "why": "Every card loves the train.", "cards": [
            {"text": "Admit the train is slow, and make slowness the point of the trip.", "kind": "idea", "rests_on": [FIND], "theme": "th_aaaa0001",
             "why": "Nobody argued against the ride."},
            {"text": "A Sunday with no train at all: stay over, go in on Monday.", "kind": "idea", "rests_on": [PIN], "theme": "th_NOTREAL0"}]},
        {"direction": "outside", "why": "Nothing from outside rail.", "cards": [
            {"text": "Borrow the hotel late checkout: a late train home, as a perk.", "kind": "idea", "rests_on": [IN1]}]},
        {"direction": "nobody", "cards": [{"text": "x"}]}]}})
    out = board.thin(thin_doc(), fake, facts=FACTS, findings=FINDINGS)
    assert [d["key"] for d in seen[0]["directions"]] == list(board.SEED_AGENTS)
    assert seen[0]["themes"][0]["cards"] == [thin_doc()["board"]["ideas"]["id_aaaa0002"]["text"]]
    made = out["patch"]["board"]["ideas"]
    assert len(made) == 3 and {c["push"] for c in made.values()} == {"thin"}
    by = {c["text"][:10]: c for c in made.values()}
    assert by["Admit the "]["agent"] == "opposite" and by["Admit the "]["theme"] == "th_aaaa0001" and "placed" not in by["Admit the "]
    assert "theme" not in by["A Sunday w"], "a theme that is not on the board files nothing"
    assert by["Borrow the"]["agent"] == "outside"
    assert len({c["batch"] for c in made.values()}) == 2, "one batch per gap"
    assert {d["action"] for d in out["decisions"]} == {"thin_idea"} and {d["agent"] for d in out["decisions"]} == {"opposite", "outside"}
    assert any(x["reason"].startswith("not one of the five") for x in out["dropped"])
    assert_named(out)
    assert STAGE_MODEL["board_thin"] == llm_mod.IDEA_MODEL, "it writes ideas: the idea model, with its fallback"


def test_thin_needs_themes_and_says_nothing_is_thin_in_words():
    with pytest.raises(board.Refused, match="Find the themes first"):
        board.thin(ideas_doc(), FakeLLM({}))
    out = board.thin(thin_doc(), FakeLLM({"board_thin": {"gaps": []}}), facts=FACTS, findings=FINDINGS)
    assert out["patch"] == {} and out["error"] is None, "nothing thin: nothing written, no error"


# ---------------------------------------------------------------- Fable per client (features/ideation-fable-consent.clan)


class _AccessDenied(Exception):
    status_code = 403


class _Retention(Exception):
    pass


def test_idea_stage_falls_back_when_the_account_cannot_use_fable(monkeypatch):
    for err in (_AccessDenied("You don't have access to the model with the specified model ID."),
                _Retention("ValidationException: data retention mode 'default' is not available for this model")):
        live, asked = _live_with(monkeypatch, probe_error=err)
        obj, usage = live("board_seed", "s", "u")
        assert asked == ["claude-fable-5-2", "claude-opus-5-5"], err
        assert usage["model"] == "claude-opus-5-5" and usage["fallback_from"] == "claude-fable-5-2"


def test_idea_choice_follows_the_clients_setting(monkeypatch):
    monkeypatch.setattr(llm_mod, "IDEA_MODEL", "claude-fable-5-2")
    monkeypatch.setattr(llm_mod, "FABLE_PROJECT", "napkin-fable")
    assert llm_mod.idea_choice(True) == ("claude-fable-5-2", "napkin-fable")
    assert llm_mod.idea_choice(False) == ("claude-opus-5-5", None), "the client said no: Opus, no project"
    monkeypatch.setattr(llm_mod, "FABLE_PROJECT", None)
    assert llm_mod.idea_choice(True) == ("claude-fable-5-2", None)
    monkeypatch.setattr(llm_mod, "IDEA_MODEL", "claude-opus-5-5")
    assert llm_mod.idea_choice(True) == ("claude-opus-5-5", None), "a deployment that chose another idea model keeps it"


def test_the_clients_idea_model_and_project_reach_the_transport_for_idea_stages_only(monkeypatch):
    import brief_llm as L
    seen = []

    def json_call(text, system=None, model=None, parse=None, **kw):
        seen.append((model, getattr(L._PROJECT_TL, "project", None)))
        return parse('{"cards": []}')
    monkeypatch.setattr(L, "_json_call", json_call)
    live = llm_mod.LiveLLM(approved=True, idea_model="claude-fable-5-2", idea_project="napkin-fable")
    _, usage = live("board_push", "s", "u")
    live("board_themes", "s", "u")
    no = llm_mod.LiveLLM(approved=True, idea_model="claude-opus-5-5")
    no("board_seed", "s", "u")
    assert seen == [("claude-fable-5-2", "napkin-fable"), (STAGE_MODEL["board_themes"], None), ("claude-opus-5-5", None)]
    assert usage["project"] == "napkin-fable"
    assert getattr(L._PROJECT_TL, "project", None) is None, "nothing pinned after the call"


def test_the_project_header_goes_only_to_bedrock(monkeypatch):
    import brief_llm as L
    with L.pinned_project("napkin-fable"):
        monkeypatch.setenv("NAPKIN_MODEL_API", "bedrock")
        assert L.project_headers() == {"X-Amzn-Bedrock-ProjectIdentifier": "napkin-fable"}
        monkeypatch.setenv("NAPKIN_MODEL_API", "anthropic")
        assert L.project_headers() == {}, "the Anthropic API and model-local have no projects"
    monkeypatch.setenv("NAPKIN_MODEL_API", "bedrock")
    assert L.project_headers() == {}


def test_the_anthropic_link_sends_the_project_header_on_bedrock(monkeypatch):
    import types
    import brief_llm as L
    sent = []

    class Msgs:
        def create(self, **kw):
            sent.append(kw)
            return types.SimpleNamespace(content=[types.SimpleNamespace(type="text", text="{}")], usage=None)
    monkeypatch.setattr(L, "_anthropic_client", lambda: types.SimpleNamespace(messages=Msgs()))
    monkeypatch.setenv("NAPKIN_MODEL_API", "bedrock")
    with L.pinned_project("napkin-fable"):
        L._chat_anthropic("u", system="s", max_tokens=16, model="claude-fable-5-2")
    L._chat_anthropic("u", system="s", max_tokens=16, model="claude-opus-5-5")
    assert sent[0]["extra_headers"] == {"X-Amzn-Bedrock-ProjectIdentifier": "napkin-fable"}
    assert "extra_headers" not in sent[1]
