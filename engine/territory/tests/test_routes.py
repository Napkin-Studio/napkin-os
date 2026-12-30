"""territories-engine-routes, as Ideation keeps it: a route of the contract's shape from a model's words (``shape_route``), what may be cited
(``Ctx``), and the checks every new campaign passes (``_checks``: the sort and the blind distance rating; ``_apply``).
Run from engine/: ``PYTHONPATH=. python -m pytest -q territory/tests/test_routes.py`` (needs jsonschema). No real model is called.
Territories' crew flow (five headings, the spread check, steer, cross, undo) was removed with Territories (features/territories-removal.clan);
a campaign is built from a theme by ``board.shape`` (test_board.py)."""
from __future__ import annotations

import copy
import json
import re
import threading

import pytest

pytest.importorskip("jsonschema")

from territory import contract, gates, routes  # noqa: E402
from territory.llm import FakeLLM  # noqa: E402

FACTS, FINDINGS = contract.example("facts"), contract.example("findings")
WORDS_BAD = re.compile(r"(blocked_by|derived_resolution|rests_on|_id\b|None\b|null\b|\bfield\b|Traceback|Error\()")
VERIFIED = next(f["id"] for f in FINDINGS["findings"] if f["status"] == "verified")
PROPOSED = next(f["id"] for f in FINDINGS["findings"] if f["status"] == "proposed")
PIN = FACTS["facts"][0]["id"]
ROOM = {"id": "cr_room", "direction": "yours", "name": "The room", "short": "Room"}
ORIGIN = {"kind": "board", "theme": "th_00000001"}
DIST = {"Platform": 0.2, "Sunday": 0.45, "Cruise": 0.85}


def doc(edit=None):
    """The finished session, its insights ticked: what a route's words are read against."""
    d = copy.deepcopy(contract.example("data"))
    for i in d["focus"]["insights"]:
        i["ticked"] = True
    if edit:
        edit(d)
    return d


def ctx(d=None, marks=None):
    return routes.Ctx(d or doc(), FACTS, FINDINGS, None, marks)


def raw(name="Platform Four", cites=None, **kw):
    r = {"name": name, "thought": "The weekend starts on the platform, not at the hotel.", "why": "Nobody sells the minute you sit down.",
         "tension": "They want the break sooner, but the drive makes them work for it.", "sketch": "A couple on Platform 4 with coffee.",
         "risk": "A client may find it small.", "cites": [VERIFIED, "brief:audience"] if cites is None else cites}
    r.update(kw)
    return r


def shape(r, c=None, taken=None):
    return routes.shape_route(r, ROOM, c or ctx(), ORIGIN, set(taken or ()))


def distance_fn(u):
    return {"routes": [{"id": r["id"], "distance": next((v for k, v in DIST.items() if r["name"].startswith(k)), 0.5), "reason": "x"}
                       for r in json.loads(u)["routes"]]}


def sort_fn(u):
    return {"tiers": [{"id": r["id"], "tier": "stretch", "reason": "x", "group": r["id"]} for r in json.loads(u)["territories"]]}


def outputs(**over):
    """The stand-in answers for the checks a new campaign passes (``sort``, ``distance``): what test_runner and the server tests add theirs to."""
    o = {"distance": distance_fn, "sort": sort_fn}
    o.update(over)
    return o


def plain(*texts):
    for t in texts:
        assert t and not WORDS_BAD.search(t), t


# ---------------------------------------------------------------- one route from a model's words


def test_a_shaped_route_is_the_contracts_and_has_no_text_leaks():
    t, why = shape(raw())
    assert why == "" and contract.validate_shape("territory", t) == []
    assert t["crew"] == "cr_room" and t["origin"] == ORIGIN and t["state"] == "found" and t["status"] == "live"
    assert t["id"] == contract.mint("territory", "cr_room:platform four") and contract.lint({"territories": [t]}) == []


def test_the_words_are_plain_and_inside_the_schema_lengths():
    t, _ = shape(raw(name="**Bold** `title`", thought="x" * 600 + ". " + "y", why="- a bullet\n" + "w " * 400, sketch="# heading line"))
    assert "*" not in t["name"] and "`" not in t["name"] and not t["sketch"].startswith("#")
    assert len(t["thought"]) <= 240 and len(t["why"]) <= 400
    assert contract.validate_shape("territory", t) == []


def test_a_route_naming_an_internal_id_is_dropped():
    t, why = shape(raw(thought=f"Build on {VERIFIED} for the weekend."))
    assert t is None and why == "text names an internal id"


def test_a_route_with_no_cite_or_a_cite_not_in_play_is_refused_with_a_reason():
    assert shape(raw(cites=[])) == (None, "a route with no cites is not shown")
    t, why = shape(raw(cites=["f_NOSUCH999"]))
    assert t is None and why.startswith("cites an id that is not in play")
    assert shape("not a route")[0] is None and shape(raw(name=""))[1] == "a route needs a name and a thought"


def test_a_source_marked_out_of_play_cannot_be_cited():
    c = ctx(doc(lambda x: next(s for s in x["focus"]["sources"] if s["id"] == PIN).update(in_play=False)))
    assert PIN not in {p["id"] for p in c.payload["pins"]}
    t, why = shape(raw(cites=[PIN]), c)
    assert t is None and why.startswith("cites an id that is not in play")


def test_a_pick_named_in_cites_stands_for_its_sources():
    c = ctx()
    first = c.ticked[0]
    t, _ = shape(raw(cites=[first["id"]]), c)
    assert t["evidence"] == first["evidence"]


def test_a_route_resting_on_an_unchecked_finding_says_so_in_words():
    t, _ = shape(raw(cites=[PROPOSED]))
    assert routes.UNCHECKED in t["risks"]
    t2, _ = shape(raw(cites=[VERIFIED]))
    assert routes.UNCHECKED not in t2["risks"]
    assert gates._findings_derived(FINDINGS) >= {PROPOSED}


def test_a_taken_id_is_minted_again_and_a_true_duplicate_is_refused():
    t, _ = shape(raw())
    t2, _ = shape(raw(), taken={t["id"]})
    assert t2 and t2["id"] != t["id"]
    assert shape(raw(), taken={t["id"], t2["id"]}) == (None, "duplicate")


def test_a_marked_part_is_sent_and_a_route_that_repeats_it_is_kept():
    """Confidential keeps a part out of Napkin's own RAG, layers, training and evals; Bedrock may take it (Shrey, #369; Sai for Shrey,
    2026-11-29): nothing here scrubs it from what is sent, or drops a route that repeats it."""
    secret = "the client is considering a merger in spring"

    def mark(x):
        brief = next(v for v in x["upstream"].values() if isinstance(v, dict) and "background" in v)
        brief["audience"] = f"Couples in Dublin who drive west. Confidential: {secret}. More text."
    c = ctx(doc(mark), marks=[{"path": "audience", "text": secret, "kind": "span"}])
    assert secret in json.dumps(c.payload) and c.marks == [secret]
    t, _ = shape(raw(thought=f"Say {secret} out loud."), c)
    assert t and secret in t["thought"]


def test_short_marks_are_ignored_so_a_word_does_not_empty_the_brief():
    assert routes._marks([{"text": "Linea"}, "x", {"text": "a perfectly long confidential clause"}]) == ["a perfectly long confidential clause"]


def test_start_from_deals_the_insights_round_so_not_everyone_begins_on_the_strongest():
    c = ctx()
    crew = [{"id": a} for a in ("core", "feel", "opposite", "adjacent", "outside")]
    starts = {m["id"]: routes.start_from(c, crew, m["id"]) for m in crew}
    ticked = [i["id"] for i in c.ticked]
    assert all(s and set(s) <= set(ticked) for s in starts.values())
    assert len({s[0] for s in starts.values()}) == min(5, len(ticked))


# ---------------------------------------------------------------- the checks a new route passes


def _three():
    c = ctx()
    out, taken = [], set()
    for name in ("Platform Four", "Sunday Kettle", "Cruise Lounge"):
        t, _ = shape(raw(name=name, thought=f"{name}: a thought of its own about the weekend."), c, taken)
        taken.add(t["id"])
        out.append(t)
    return c, out


def test_distance_is_measured_by_the_rating_and_sets_the_band():
    c, ts = _three()
    llm = FakeLLM(outputs())
    res = routes._checks(llm, c, ts)
    got = [routes._apply(t, res) for t in ts]
    assert [t["distance"] for t in got] == [0.2, 0.45, 0.85] and [t["band"] for t in got] == ["core", "stretch", "far_out"]
    assert sorted(llm.calls) == ["distance", "sort"] and res["unrated"] == []
    assert all(t["tier"] == "stretch" and contract.validate_shape("territory", t) == [] for t in got)


def test_a_route_the_rating_misses_is_measured_from_the_words_not_made_up():
    c, ts = _three()
    res = routes._checks(FakeLLM(outputs(distance=lambda u: {"routes": []})), c, ts)
    assert sorted(res["unrated"]) == sorted(t["id"] for t in ts)
    assert all(0.1 <= res["distance"][t["id"]] <= 0.95 for t in ts)


def test_the_sort_reads_routes_already_on_the_board_but_only_the_new_one_is_rated_for_distance():
    c, ts = _three()
    seen = {}

    def spy(stage):
        def fn(u):
            seen[stage] = [r["id"] for r in json.loads(u)["territories" if stage == "sort" else "routes"]]
            return outputs()[stage](u)
        return fn
    res = routes._checks(FakeLLM(outputs(sort=spy("sort"), distance=spy("distance"))), c, ts[2:], context=ts[:2])
    assert seen["sort"] == [t["id"] for t in ts] and seen["distance"] == [ts[2]["id"]]
    assert set(res["distance"]) == {ts[2]["id"]}


def test_an_unclear_tier_is_stretch_and_a_missing_group_is_the_routes_own():
    c, ts = _three()
    res = routes._checks(FakeLLM(outputs(sort=lambda u: {"tiers": [{"id": ts[0]["id"], "tier": "wild"}]})), c, ts)
    assert res["sort"][ts[0]["id"]] == ("stretch", ts[0]["id"]) and res["sort"][ts[1]["id"]] == ("stretch", ts[1]["id"])


def test_the_two_checks_run_at_once():
    c, ts = _three()
    both, inside = threading.Barrier(2, timeout=5), []

    def wait(stage):
        def fn(u):
            both.wait()
            inside.append(stage)
            return outputs()[stage](u)
        return fn
    routes._checks(FakeLLM(outputs(sort=wait("sort"), distance=wait("distance"))), c, ts)
    assert sorted(inside) == ["distance", "sort"]


def test_band_edges():
    for dist, band in ((0.0, "core"), (0.34, "core"), (0.35, "stretch"), (0.64, "stretch"), (0.65, "far_out"), (1.0, "far_out")):
        assert contract.band_of(dist) == band


def test_the_crew_has_five_headings_with_names_and_colours():
    assert [c["direction"] for c in routes.CREW] == ["core", "feel", "opposite", "adjacent", "outside"]
    assert all(c["name"] and c["short"] and re.fullmatch(r"#[0-9A-F]{6}", c["colour"]) for c in routes.CREW)
    plain(*(c["heading"] for c in routes.CREW))
