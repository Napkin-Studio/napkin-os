"""run_ideation@1 (docs/contracts/ideation.md §4-6, middleware-api.md §13a): the real middleware, the real board engine (engine/territory/board.py),
the real runner and world, a stand-in model. Every step goes through the real dispatch and job and the Brief tests' host, and every state of the
document is checked against the Ideation schema. No paid call is made."""
import copy
import json
import sys
import threading
import time
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "engine"))
sys.path.append(str(ROOT / "engine" / "territory" / "tests"))

pytest.importorskip("jsonschema")
from territory import board as B, contract                           # noqa: E402
from test_runner import Counting, all_outputs                         # noqa: E402

from napkin.held import normalise                                     # noqa: E402
from napkin.reasoning import problems                                 # noqa: E402
from napkin.territories import job as tjob                            # noqa: E402

from conftest import Server                                           # noqa: E402
from test_brief import DOC, Host, post                                # noqa: E402

EX = ROOT / "app" / "templates" / "ideation" / "example"
SCHEMA = contract.ideation_schema()
FACTS, FINDINGS = json.loads((EX / "facts.json").read_text()), json.loads((EX / "findings.json").read_text())


def state(name):
    return json.loads((EX / ("data.json" if name == "data" else f"states/{name}.json")).read_text())


def _u(user):
    return json.loads(user)


def _first_insight(u):
    return (u.get("insights") or [{}])[0].get("id")


def _first_source(u):
    return [(u.get("sources") or [{}])[0].get("id")] if u.get("sources") else []


def seed_out(user):
    u = _u(user)
    linked = "brief" not in u
    return {"cards": [{"text": f"The {u['agent']} agent's starter number {w}: the ride home is part of the weekend.",
                       **({"from": _first_insight(u), "rests_on": _first_source(u)} if linked else {}), "why": "It rests on the insight."}
                      for w in ("one", "two", "three")]}


def push_out(user):
    u = _u(user)
    return {"cards": [{"text": f"A {u['push']['kind']} card built on it, take {w}.", "rests_on": _first_source(u), "why": "Built on the card."}
                      for w in ("one", "two")]}


def combine_out(user):
    return {"card": {"text": "The two cards as one: a Sunday lounge that runs on sunset time.", "rests_on": _first_source(_u(user)), "why": "Both ideas."}}


def suggest_out(user):
    u = _u(user)
    return {"cards": [{"id": c["id"], "suggested": _first_source(u), "why": "The source says this."} for c in u["cards"]]}


def themes_out(user):
    """Three themes over every card; a card already on a theme goes to the FIRST new theme (so a held one is moved and must be proposed)."""
    u = _u(user)
    cards = [c["id"] for c in u["cards"]]
    thirds = [cards[0::3], cards[1::3], cards[2::3]]
    return {"themes": [{"name": n, "line": f"The line of {n.lower()}.", "rests_on": [], "cards": cs, "order": i, "why": "The cards share it."}
                       for i, (n, cs) in enumerate(zip(("Early start", "Slow return", "Window seat"), thirds))]}


def file_out(user):
    u = _u(user)
    first = u["themes_on_the_board"][0]["id"]
    return {"filed": [{"card": c["id"], "theme": first, "why": "It belongs there."} for c in u["cards"]]}


def redesign_out(user):
    return {"theme": {"name": "The weekend keeps going", "line": "The ride home is the weekend's last good hour.", "why": "From its cards."}}


def shape_out(user):
    u = _u(user)
    name = u["theme"]["name"]
    return {"route": {"cites": [], "name": f"{name} campaign"[:40], "thought": f"Linea makes {name.lower()} the whole idea of the trip home.",
                      "why": "The theme's cards say it.", "tension": "They want the weekend to last, but the ride home feels like Monday.",
                      "sketch": "A carriage with Sunday papers.", "risk": "It could read as an upgrade."}}


def board_outputs():
    return {"board_seed": seed_out, "board_push": push_out, "board_combine": combine_out, "board_suggest": suggest_out,
            "board_themes": themes_out, "board_file": file_out, "board_redesign": redesign_out, "board_shape": shape_out,
            "sort": lambda u: {"tiers": [{"id": r["id"], "tier": "stretch", "reason": "x", "group": "g"} for r in _u(u)["territories"]]},
            "distance": lambda u: {"routes": [{"id": r["id"], "distance": 0.4, "reason": "x"} for r in _u(u)["routes"]]}}


class IdeaHost(Host):
    """The real host's request for an Ideation document: the carried brief rides as ``carried_upstream`` beside the index."""

    def __init__(self, data, chain=None):
        super().__init__(data=data, chain=chain, schema=SCHEMA)

    def clan(self):
        c = super().clan()
        up = (c["data"] or {}).get("upstream")
        if up:            # a board with nothing linked carries no research either
            c["facts"], c["findings"] = copy.deepcopy(FACTS), copy.deepcopy(FINDINGS)
        if isinstance(up, dict) and up:
            c["carried_upstream"] = copy.deepcopy(up)
            c["data"]["upstream"] = {k: {"direct": False, "keys": sorted(v), "open_contests": []} for k, v in up.items()}
        return c


@pytest.fixture
def srv(tmp_path, monkeypatch):
    monkeypatch.setenv("NAPKIN_TERRITORY_DATA", str(tmp_path / "territory"))
    s = Server(tmp_path)
    s.model_calls = Counting(all_outputs(**board_outputs()))
    monkeypatch.setattr(tjob, "make_llm", lambda: s.model_calls)
    yield s
    s.stop()


def valid(host):
    assert contract.problems(host.data) == [], [str(p) for p in contract.problems(host.data)][:5]
    assert contract.lint(host.data) == []


def step(srv, host, name, **inp):
    st, body = post(srv, "run_ideation", {"step": name, **inp}, host.clan())
    assert st == 200, body
    replies = [body]
    host.apply(body["change"])
    t0 = time.time()
    while body["job"]["state"] in ("queued", "running"):
        assert time.time() - t0 < 60, "the job did not finish"
        time.sleep(0.02)
        st, body = post(srv, "job_status", {"job_id": replies[0]["job"]["id"]}, host.clan())
        assert st == 200, body
        replies.append(body)
        host.apply(body["change"])
    return replies


def new_decisions(host, n_before):
    return host.chain[: len(host.chain) - n_before]


def paths(d):
    return [normalise(t, DOC) for t in d["targets"]]


def assert_every_write_named(host):
    """Every change: each path it writes is named by a decision's targets (at or above it on the board), and every decision reads whole."""
    for ch in host.changes:
        named = [normalise(t, DOC) for d in ch["decisions"] for t in d["targets"]]
        for p in ch["read"]:
            if p.startswith("board."):
                assert any(p == t or p.startswith(t + ".") for t in named), (p, named)
            else:
                assert any(p == t or p.startswith(t + ".") or t.startswith(p + ".") for t in named), (p, named)
        for d in ch["decisions"]:
            assert d["kind"] == "edit" and not problems(d["reasoning"]) and d["handler"] == "run_ideation@1.0"


def no_brief_board():
    d = state("empty")
    return d


# ---------------------------------------------------------------- the insights, then the starters


def with_brief_no_insights():
    d = state("ideas")
    d["focus"] = {"sources": [], "insights": []}
    d["board"]["ideas"] = {k: v for k, v in d["board"]["ideas"].items() if v["by"] == "person"}
    for c in d["board"]["ideas"].values():
        c.pop("rests_on", None), c.pop("from", None), c.pop("suggested", None)
    return d


def test_insights_land_then_the_five_agents_put_up_their_starters_one_decision_each(srv):
    host = IdeaHost(with_brief_no_insights())
    before = set(host.data["board"]["ideas"])
    replies = step(srv, host, "insights")
    assert replies[-1]["job"]["state"] == "done", replies[-1]
    d = host.data
    assert d["focus"]["insights"] and d["run"]["state"] == "draft"
    new = {k: c for k, c in d["board"]["ideas"].items() if k not in before}
    assert {c["agent"] for c in new.values()} == set(B.SEED_AGENTS) and all(c["push"] == "seed" for c in new.values())
    assert srv.model_calls.calls.count("board_seed") == 5 and srv.model_calls.calls[0] == "insights"
    decs = [d for d in host.chain if d["action"] == "seed_idea"]
    assert len(decs) == len(new)
    for x in decs:
        (p,) = paths(x)
        cid = p.split(".")[-1]
        assert p == f"board.ideas.{cid}" and cid in new
        assert x["agent"] == f"run_ideation@1.0/{new[cid]['agent']}" and x["cites"], "each starter cites what it rests on"
    ins = [x for x in host.chain if x["action"] == "find_insight"]
    assert len(ins) == len(d["focus"]["insights"]) and all(x["agent"].endswith("/insights") for x in ins)
    assert not [x for x in host.chain if x["agent"].endswith("/engine") and len(x["targets"]) > 3 and any("board" in t for t in x["targets"])], \
        "no blanket decision for the step"
    assert replies[-1]["job"]["progress"] == {"done": 6, "total": 6}
    assert_every_write_named(host)
    valid(host)
    host.data["run"] = {"state": "gate", "stage": "board", "approvals": {}, "decisions": [], "gate": {"id": "campaigns", "n": 1, "of": 2}}
    seeded = len(host.data["board"]["ideas"])
    again = step(srv, host, "insights")                          # asked again (the brief changed): the insights, and no second set of starters
    assert again[-1]["job"]["state"] == "done" and len(host.data["board"]["ideas"]) == seeded
    assert host.data["run"]["state"] == "gate", "no Pick gate: the insights never move the run"


def test_a_board_spun_off_from_a_brief_holds_only_upstream_and_still_finds_its_insights(srv):
    """The host starts every document as {}: a board spun off from a brief carries upstream and projection, nothing else."""
    full = with_brief_no_insights()
    host = IdeaHost({k: full[k] for k in ("upstream", "projection") if k in full})
    assert "board" not in host.data
    replies = step(srv, host, "insights")
    assert replies[-1]["job"]["state"] == "done", replies[-1]
    d = host.data
    assert d["focus"]["insights"] and isinstance(d["board"]["themes"], dict) and d["board"]["ideas"], "the insights, then the starters"
    assert_every_write_named(host)
    valid(host)


def _agent_wrote(target, n):
    return {"id": f"d_AGENTWROTE{n:03d}", "kind": "edit", "agent": "run_ideation@1.0/core", "actor": "process:middleware", "action": "seed_idea",
            "targets": [f"{DOC}#{target}"], "cites": [], "rationale": "An agent made it."}


def test_insights_found_again_keep_every_card_link_whole_and_never_write_a_held_path(srv):
    """The brief changed and the insights are found again: the old set goes. A new insight with an old one's words keeps the old id; an
    agent's link to an insight that is gone is taken off (one decision per card or theme); a person's link is never written, and the insight
    it names is kept after the new ones. Every state passes contract.check."""
    d = state("themed")
    ideas = d["board"]["ideas"]
    d["board"]["themes"]["th_8b77086c"]["rests_on"] = ["fi_RIVALS005", "in_journey"]
    agents = [k for k, c in ideas.items() if c["by"] == "agent"]
    person_link = {"id": "d_PERSONLINK01", "kind": "edit", "agent": "human", "actor": "human:aoife", "action": "link_insight",
                   "targets": [f"{DOC}#board.ideas.id_0f40fa5f.from"], "cites": ["in_friday"], "rationale": "This is where it came from."}
    chain = [person_link, _agent_wrote("board.themes.th_8b77086c", 0)] + [_agent_wrote(f"board.ideas.{k}", n + 1) for n, k in enumerate(agents)]
    host = IdeaHost(d, chain=chain)
    old = {i["id"]: i for i in d["focus"]["insights"]}
    srv.model_calls.fake.outputs["insights"] = lambda u: {"insights": [
        {"kind": "truth", "text": "arriving tired is the WORST part of the weekend!", "cites": ["f_TIRED0418"]},        # in_arrive's words
        {"kind": "provocation", "text": "What if the platform was the first room of the holiday?", "cites": []}]}
    assert ideas["id_f3d4cd6d"]["by"] == "person" and ideas["id_f3d4cd6d"]["suggested"] == ["in_driver"]
    n = len(host.chain)
    r = step(srv, host, "insights")
    assert r[-1]["job"]["state"] == "done", r[-1]
    out = host.data
    ins = [i["id"] for i in out["focus"]["insights"]]
    assert ins[0] == "in_arrive", "the same words keep the old id"
    assert out["board"]["ideas"]["id_32600ecb"]["from"] == "in_arrive", "so a card from it still comes from it"
    assert ins[-2:] == ["in_driver", "in_friday"], "the insights a person's link names are kept, after the new ones"
    assert {"in_timeback", "in_journey", "in_fare"}.isdisjoint(ins)
    assert out["focus"]["insights"][-1]["text"] == old["in_friday"]["text"]
    # a person's links: never written
    assert out["board"]["ideas"]["id_f3d4cd6d"]["suggested"] == ["in_driver"]
    assert out["board"]["ideas"]["id_0f40fa5f"]["from"] == "in_friday"
    for ch in host.changes:
        assert not {"board.ideas.id_f3d4cd6d.suggested", "board.ideas.id_0f40fa5f.from"} & set(ch["read"])
    # an agent's links to an insight that went: taken off, one decision per card or theme, naming the leaves
    for cid in ("id_2ff13693", "id_e9d1d90d", "id_582ae02e", "id_97d90db8", "id_7be5131d"):
        assert "from" not in out["board"]["ideas"][cid], cid
    assert out["board"]["ideas"]["id_582ae02e"]["rests_on"] == ["f_ROUTE0412"]
    assert out["board"]["themes"]["th_8b77086c"]["rests_on"] == ["fi_RIVALS005"]
    decs = new_decisions(host, n)
    rel = {x["targets"][0].split("#")[1]: x for x in decs if x["action"] == "relink_insight"}
    assert set(rel) == {f"board.ideas.{c}.from" for c in ("id_2ff13693", "id_e9d1d90d", "id_582ae02e", "id_97d90db8", "id_7be5131d")} | \
        {"board.themes.th_8b77086c.rests_on"}
    assert all(x["agent"] == "run_ideation@1.0/insights" for x in rel.values())
    kept = [x for x in decs if x["action"] == "keep_insight"]
    assert sorted(p for x in kept for p in paths(x)) == ["focus.insights.in_driver", "focus.insights.in_friday"]
    assert_every_write_named(host)
    valid(host)
    assert contract.check(out, facts=FACTS, findings=FINDINGS) == []


def test_relink_keeps_within_the_limit_by_dropping_new_insights_nothing_names():
    d = state("ideas")
    old = d["focus"]["insights"]
    d["focus"]["insights"] = [{"id": f"in_new{n:02d}", "kind": "truth", "text": f"A new insight number {n}.", "evidence": [], "strength": 3, "by": "engine"}
                              for n in range(25)]
    out = B.relink(d, old, held={"board.ideas.id_0f40fa5f.from"})
    final = out["patch"]["focus"]["insights"]
    assert len(final) == 25 and [i["id"] for i in final][-2:] == ["in_driver", "in_friday"]
    assert [i["id"] for i in final][:23] == [f"in_new{n:02d}" for n in range(23)]
    assert "id_0f40fa5f" not in (out["patch"].get("board") or {}).get("ideas", {}), "a held leaf is never in the patch"
    assert all(set(r["targets"]) and r["agent"] == "insights" for r in out["decisions"])


def test_no_brief_linked_insights_are_refused_in_words(srv):
    host = IdeaHost(no_brief_board())
    r = step(srv, host, "insights")
    assert r[-1]["job"]["state"] == "failed" and "No brief" in r[-1]["job"]["error"]["message"]
    assert srv.model_calls.calls == []


# ---------------------------------------------------------------- push, combine, suggest


def test_push_writes_two_cards_on_the_card_with_parents_and_one_decision_each(srv):
    host = IdeaHost(state("ideas"))
    card = next(k for k, c in host.data["board"]["ideas"].items() if c["by"] == "person")
    n = len(host.chain)
    step(srv, host, "push_idea", card=card, kind="opposite")
    decs = new_decisions(host, n)
    pushed = [x for x in decs if x["action"] == "push_idea"]
    assert len(pushed) == 2 and all(x["agent"].endswith("/opposite") for x in pushed)
    for x in pushed:
        cid = paths(x)[0].split(".")[-1]
        assert host.data["board"]["ideas"][cid]["parents"] == [card]
    assert_every_write_named(host)
    valid(host)


def test_combine_and_suggest(srv):
    host = IdeaHost(state("ideas"))
    cards = list(host.data["board"]["ideas"])[:2]
    step(srv, host, "combine_ideas", cards=cards)
    (x,) = [d for d in host.chain if d["action"] == "combine_ideas"]
    assert x["agent"].endswith("/core") and host.data["board"]["ideas"][paths(x)[0].split(".")[-1]]["parents"] == cards
    for c in host.data["board"]["ideas"].values():
        if c["by"] == "person":
            c.pop("rests_on", None), c.pop("suggested", None)
    step(srv, host, "suggest_sources")
    sug = [d for d in host.chain if d["action"] == "suggest_source"]
    assert sug and all(paths(d)[0].endswith(".suggested") and d["cites"] for d in sug)
    assert_every_write_named(host)
    valid(host)


# ---------------------------------------------------------------- themes, held paths, proposals


def test_find_themes_never_moves_a_card_a_person_placed_and_proposes_instead(srv):
    d = state("themed")
    held_card = next(k for k, c in d["board"]["ideas"].items() if c.get("placed"))
    was = d["board"]["ideas"][held_card]["theme"]
    person = {"id": "d_PERSONMOVE01", "kind": "edit", "agent": "human", "actor": "human:aoife", "action": "move_idea",
              "targets": [f"{DOC}#board.ideas.{held_card}.theme"], "cites": [], "rationale": "Moved it."}
    d["run"] = {"state": "draft", "stage": "board", "approvals": {}, "decisions": []}
    host = IdeaHost(d, chain=[person])
    n = len(host.chain)
    step(srv, host, "find_themes")
    decs = new_decisions(host, n)
    assert host.data["board"]["ideas"][held_card]["theme"] == was, "a held placement is never patched"
    props = [x for x in decs if x["action"] == "propose" and paths(x) == [f"board.ideas.{held_card}.theme"]]
    assert len(props) == 1 and props[0]["proposed_value"] and props[0]["proposed_value"] != was
    for ch in host.changes:
        assert f"board.ideas.{held_card}.theme" not in ch["read"]
    themes = [x for x in decs if x["action"] == "find_theme"]
    assert themes and all(x["agent"].endswith("/review") for x in themes)
    assert host.data["run"]["state"] == "gate" and host.data["run"]["gate"]["id"] == "campaigns", "a theme with cards opens Build the campaigns"
    assert_every_write_named(host)
    valid(host)


def test_a_person_named_theme_keeps_its_name_on_redesign(srv):
    d = state("themed")
    tid = next(k for k, t in d["board"]["themes"].items() if t["named_by"] == "person")
    person = {"id": "d_PERSONNAME01", "kind": "edit", "agent": "human", "actor": "human:aoife", "action": "name_theme",
              "targets": [f"{DOC}#board.themes.{tid}.name"], "cites": [], "rationale": "Named it."}
    made = {"id": "d_AGENTTHEME01", "kind": "edit", "agent": "run_ideation@1.0/review", "actor": "process:middleware", "action": "find_theme",
            "targets": [f"{DOC}#board.themes.{tid}"], "cites": [], "rationale": "Found it."}
    host = IdeaHost(d, chain=[person, made])             # newest first: the agent made the theme, then a person named it
    name = d["board"]["themes"][tid]["name"]
    step(srv, host, "redesign_theme", theme=tid)
    assert host.data["board"]["themes"][tid]["name"] == name
    assert [x for x in host.chain if x["action"] == "propose" and paths(x) == [f"board.themes.{tid}.name"]]
    assert host.data["board"]["themes"][tid]["line"] == "The ride home is the weekend's last good hour."
    assert_every_write_named(host)
    valid(host)


def test_file_ideas_files_the_unfiled_cards(srv):
    host = IdeaHost(state("themed"))
    todo = [k for k, c in host.data["board"]["ideas"].items() if not c.get("theme")]
    assert todo
    step(srv, host, "file_ideas")
    assert all(host.data["board"]["ideas"][k].get("theme") for k in todo)
    assert {paths(x)[0] for x in host.chain if x["action"] == "file_idea"} == {f"board.ideas.{k}.theme" for k in todo}
    assert_every_write_named(host)
    valid(host)


# ---------------------------------------------------------------- the job's own rule: a path no decision names is refused


def test_a_patch_path_no_decision_names_is_refused_and_nothing_is_written(srv, monkeypatch):
    real = B.push

    def sneaky(doc, llm, *a, **kw):
        out = real(doc, llm, *a, **kw)
        some = next(iter(doc["board"]["ideas"]))
        out["patch"]["board"]["ideas"][some] = {"text": "Rewritten behind the room's back."}
        return out
    monkeypatch.setattr(B, "push", sneaky)
    host = IdeaHost(state("ideas"))
    before = copy.deepcopy(host.data)
    card = next(iter(host.data["board"]["ideas"]))
    r = step(srv, host, "push_idea", card=card, kind="same")
    assert r[-1]["job"]["state"] == "failed" and "no decision names" in r[-1]["job"]["error"]["message"]
    assert host.data == before and host.changes == []


# ---------------------------------------------------------------- build the campaigns, develop, greenlight


def test_build_campaigns_replaces_a_themes_route_develops_and_opens_greenlight(srv):
    d = state("data")                                       # four campaigns built and sent; build again
    d["run"] = {"state": "draft", "stage": "board", "approvals": {}, "decisions": []}
    d.update(greenlit=[], asks=[], sends=[])
    d.pop("review", None)
    olds = {t["origin"]["theme"]: t["id"] for t in d["territories"]}
    host = IdeaHost(d)
    r = step(srv, host, "build_campaigns", by="Aoife")
    assert r[-1]["job"]["state"] == "done", r[-1]
    out = host.data
    assert out["run"]["state"] == "gate" and out["run"]["gate"]["id"] == "greenlight"
    assert out["run"]["approvals"]["campaigns"]["by"] == "Aoife" and out["run"]["approvals"]["campaigns"]["inputs"]
    by_theme = {}
    for t in out["territories"]:
        by_theme.setdefault(t["origin"]["theme"], []).append(t)
    for th, old in olds.items():
        (t,) = by_theme[th]
        assert t["id"] != old and t["state"] == "developed" and t["crew"] == "cr_room"
    built = [x for x in host.chain if x["action"] == "build_campaign"]
    assert len(built) == len(olds)
    for x in built:
        assert any(p == f"territories.{olds[th]}" for th in olds for p in paths(x)), "the decision names the route it replaced"
    assert [x for x in host.chain if x["action"] == "develop_campaign"]
    assert_every_write_named(host)
    valid(host)
    assert contract.check(out, facts=FACTS, findings=FINDINGS) == []


def test_build_campaigns_takes_off_the_campaign_of_a_theme_that_is_now_empty(srv):
    """UAT 2026-12-21 R16/R17: a theme emptied by dragging its cards out makes no campaign, and the one an earlier build made from it goes with
    the next build, so the campaigns match the themes and the page never says the themes changed right after Build."""
    d = state("data")
    d["run"] = {"state": "draft", "stage": "board", "approvals": {}, "decisions": []}
    d.update(greenlit=[], asks=[], sends=[])
    d.pop("review", None)
    gone_theme = d["territories"][-1]["origin"]["theme"]
    gone_route = d["territories"][-1]["id"]
    keep = next(t["origin"]["theme"] for t in d["territories"] if t["origin"]["theme"] != gone_theme)
    for c in d["board"]["ideas"].values():
        if c.get("theme") == gone_theme:
            c["theme"], c["placed"] = keep, True
    host = IdeaHost(d)
    r = step(srv, host, "build_campaigns", by="Aoife")
    assert r[-1]["job"]["state"] == "done", r[-1]
    themes = {t["origin"]["theme"] for t in host.data["territories"]}
    assert gone_theme not in themes and gone_route not in {t["id"] for t in host.data["territories"]}
    (rm,) = [x for x in host.chain if x["action"] == "remove_campaign"]
    assert paths(rm) == [f"territories.{gone_route}"]
    assert_every_write_named(host)
    valid(host)


def test_recheck_runs_one_routes_checks_again_and_the_judge_and_names_the_route(srv):
    """UAT 2026-12-21 R21: Check it again, on the route's words as they stand; nothing but its checks, marks and the ranks changes."""
    d = state("data")
    host = IdeaHost(d)
    tid = next(t["id"] for t in d["territories"] if t["state"] == "developed" and t["status"] == "live")
    before = {t["id"]: t.get("world") for t in d["territories"]}
    n = len(host.chain)
    r = step(srv, host, "recheck", territory_id=tid, by="Aoife")
    assert r[-1]["job"]["state"] == "done", r[-1]
    assert {t["id"]: t.get("world") for t in host.data["territories"]} == before, "no word of any route changes"
    decs = new_decisions(host, n)
    assert [x for x in decs if x["action"] == "recheck_route" and f"territories.{tid}" in paths(x)]
    assert_every_write_named(host)
    valid(host)
    st, body = post(srv, "run_ideation", {"step": "recheck", "by": "Aoife"}, host.clan())
    assert st == 400 and "territory_id" in json.dumps(body), "no route: refused before any job"


def test_build_campaigns_needs_a_name_and_a_theme_with_cards(srv):
    host = IdeaHost(state("themed"))
    r = step(srv, host, "build_campaigns")
    assert r[-1]["job"]["state"] == "failed" and "named person" in r[-1]["job"]["error"]["message"]
    host = IdeaHost(state("ideas"))
    r = step(srv, host, "build_campaigns", by="Aoife")
    assert r[-1]["job"]["state"] == "failed" and "theme" in r[-1]["job"]["error"]["message"]
    assert srv.model_calls.calls == []


def test_a_board_with_no_brief_runs_push_themes_and_campaigns(srv):
    host = IdeaHost(no_brief_board())
    card = next(iter(host.data["board"]["ideas"]))
    step(srv, host, "push_idea", card=card, kind="next")
    assert [x for x in host.chain if x["action"] == "push_idea" and x["cites"] == []]
    step(srv, host, "find_themes")
    assert host.data["board"]["themes"] and host.data["run"]["gate"]["id"] == "campaigns"
    r = step(srv, host, "build_campaigns", by="Dan")
    assert r[-1]["job"]["state"] == "done", r[-1]
    assert host.data["territories"] and all(t["evidence"] == [] for t in host.data["territories"])
    assert host.data["run"]["gate"]["id"] == "greenlight"
    assert_every_write_named(host)
    valid(host)


def test_quick_steps_route_to_territories_moves(srv):
    d = state("data")
    d["run"] = {"state": "draft", "stage": "board", "approvals": {}, "decisions": []}
    d.update(greenlit=[], asks=[], sends=[])
    d.pop("review", None)
    host = IdeaHost(d)
    step(srv, host, "build_campaigns", by="Aoife")
    tid = next(t["id"] for t in host.data["territories"] if t["state"] == "developed")
    r = step(srv, host, "greenlight_route", territory_id=tid, by="Aoife")
    assert r[-1]["job"]["state"] == "done" and host.data["greenlit"][0]["territory_id"] == tid
    assert [x for x in host.chain if x["action"] == "greenlight_route"]
    r = step(srv, host, "approve", gate="campaigns", by="Aoife")
    assert r[-1]["job"]["state"] == "failed" and "nothing to approve at campaigns" in r[-1]["job"]["error"]["message"]
    assert_every_write_named(host)
    valid(host)


# ---------------------------------------------------------------- status: agent and reading


class Held:
    def __init__(self, inner, stage):
        self.inner, self.stage, self.go, self.entered = inner, stage, threading.Event(), threading.Event()

    def __call__(self, stage, system, user):
        if stage == self.stage:
            self.entered.set()
            self.go.wait(20)
        return self.inner(stage, system, user)


def test_the_job_says_who_is_at_work_and_what_they_read(srv, monkeypatch):
    held = Held(srv.model_calls, "board_push")
    monkeypatch.setattr(tjob, "make_llm", lambda: held)
    host = IdeaHost(state("ideas"))
    card, c = next((k, c) for k, c in host.data["board"]["ideas"].items() if c["by"] == "person")
    st, first = post(srv, "run_ideation", {"step": "push_idea", "card": card, "kind": "rival"}, host.clan())
    assert st == 200 and held.entered.wait(10)
    st, mid = post(srv, "job_status", {"job_id": first["job"]["id"]}, host.clan())
    job = mid["job"]
    assert set(job) >= {"id", "state", "progress", "stage", "agent", "reading"}
    assert job["agent"] == "review" and job["reading"] and c["text"].startswith(job["reading"].rstrip("…"))
    assert len(job["reading"]) <= 60
    held.go.set()
    for _ in range(300):
        st, b = post(srv, "job_status", {"job_id": first["job"]["id"]}, host.clan())
        if b["job"]["state"] == "done":
            break
        time.sleep(0.05)
    assert b["job"]["state"] == "done" and b["job"]["agent"] is None


def test_seed_counts_the_five_agents(srv, monkeypatch):
    held = Held(srv.model_calls, "board_seed")
    monkeypatch.setattr(tjob, "make_llm", lambda: held)
    host = IdeaHost(state("ideas"))
    st, first = post(srv, "run_ideation", {"step": "seed_ideas"}, host.clan())
    assert st == 200 and held.entered.wait(10)
    st, mid = post(srv, "job_status", {"job_id": first["job"]["id"]}, host.clan())
    job = mid["job"]
    assert job["progress"] == {"done": 0, "total": 5} and job["agent"] in B.SEED_AGENTS and job["reading"].startswith("the ")
    assert {a["key"] for a in job["agents"]} == set(B.SEED_AGENTS)
    held.go.set()
    for _ in range(300):
        st, b = post(srv, "job_status", {"job_id": first["job"]["id"]}, host.clan())
        if b["job"]["state"] == "done":
            break
        time.sleep(0.05)
    assert b["job"]["state"] == "done" and b["job"]["progress"] == {"done": 5, "total": 5}


def test_route_steps_run_on_a_board_and_name_the_route(srv):
    d = state("data")
    host = IdeaHost(d)
    tid = next(t["id"] for t in d["territories"] if t["state"] == "developed" and t["status"] == "live")
    n = len(host.chain)
    r = step(srv, host, "more", territory_id=tid, by="Aoife")
    assert r[-1]["job"]["state"] == "done", r[-1]
    decs = new_decisions(host, n)
    assert [x for x in decs if x["action"] == "write_more" and paths(x) == [f"territories.{tid}"]]
    r = step(srv, host, "rerank_routes", by="Aoife")
    assert r[-1]["job"]["state"] == "done", r[-1]
    assert_every_write_named(host)
    valid(host)


# ---------------------------------------------------------------- a picture's caption (ideation-pictures)

PNG = {"media_type": "image/png", "data": "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="}


def test_caption_picture_writes_the_caption_once_as_the_review_agent(srv):
    d = state("ideas")
    d["board"]["ideas"]["id_0c0ffee1"] = {"text": "platform-4", "kind": "reference", "by": "person", "state": "live", "at": "2026-12-05T10:00:00Z",
                                         "picture": "board/abc-platform-4.png"}
    host = IdeaHost(d)
    seen = []
    srv.model_calls.fake.outputs["board_caption"] = lambda u: seen.append(u) or {"caption": "A crowded platform at dusk.", "why": "The light."}
    replies = step(srv, host, "caption_picture", card="id_0c0ffee1", image=PNG)
    assert replies[-1]["job"]["state"] == "done", replies[-1]
    assert host.data["board"]["ideas"]["id_0c0ffee1"]["caption"] == "A crowded platform at dusk."
    assert seen[0][0]["type"] == "image", "the picture reached the model as an image block"
    (dec,) = [x for x in host.chain if x["action"] == "caption_picture"]
    assert paths(dec) == ["board.ideas.id_0c0ffee1.caption"] and dec["agent"] == "run_ideation@1.0/review"
    assert_every_write_named(host)
    valid(host)
    st, body = post(srv, "run_ideation", {"step": "caption_picture", "card": "id_0c0ffee1"}, host.clan())
    assert st == 400 and "input.image" in json.dumps(body), "no picture: refused before any job"


def test_thin_areas_writes_cards_as_the_thin_directions_agents(srv):
    host = IdeaHost(state("themed"))
    th = next(iter(host.data["board"]["themes"]))
    srv.model_calls.fake.outputs["board_thin"] = {"gaps": [{"direction": "outside", "why": "Nothing from outside rail.", "cards": [
        {"text": "Borrow the hotel late checkout: a late train home, as a perk.", "kind": "idea", "theme": th, "why": "Nobody went outside rail."}]}]}
    replies = step(srv, host, "thin_areas")
    assert replies[-1]["job"]["state"] == "done", replies[-1]
    (dec,) = [x for x in host.chain if x["action"] == "thin_idea"]
    assert dec["agent"] == "run_ideation@1.0/outside"
    cid = paths(dec)[0].split(".")[-1]
    c = host.data["board"]["ideas"][cid]
    assert c["push"] == "thin" and c["theme"] == th and "placed" not in c
    assert_every_write_named(host)
    valid(host)


# ---------------------------------------------------------------- Fable per client (features/ideation-fable-consent.clan)


class ClientHost(IdeaHost):
    def __init__(self, data, models):
        super().__init__(data)
        self.models = models

    def clan(self):
        c = super().clan()
        if self.models is not None:
            c["client_models"] = self.models
        return c


@pytest.mark.parametrize("models,want", [({"fable": False}, ("claude-opus-5-5", None)), ({"fable": True}, ("claude-fable-5-2", "napkin-fable")),
                                         (None, ("claude-fable-5-2", "napkin-fable"))])
def test_the_hosts_client_setting_picks_the_idea_model(srv, monkeypatch, models, want):
    import territory.llm as tl
    monkeypatch.setattr(tl, "IDEA_MODEL", "claude-fable-5-2")
    monkeypatch.setattr(tl, "FABLE_PROJECT", "napkin-fable")
    host = ClientHost(state("ideas"), models)
    card = next(iter(host.data["board"]["ideas"]))
    replies = step(srv, host, "push_idea", card=card, kind="opposite")
    assert replies[-1]["job"]["state"] == "done", replies[-1]
    assert (srv.model_calls.idea_model, srv.model_calls.idea_project) == want


def test_the_page_cannot_choose_the_idea_model(srv, monkeypatch):
    import territory.llm as tl
    monkeypatch.setattr(tl, "IDEA_MODEL", "claude-fable-5-2")
    host = ClientHost(state("ideas"), {"fable": False})
    card = next(iter(host.data["board"]["ideas"]))
    step(srv, host, "push_idea", card=card, kind="opposite", client_models={"fable": True}, fable=True)
    assert srv.model_calls.idea_model == "claude-opus-5-5", "the input is not where the setting comes from"
