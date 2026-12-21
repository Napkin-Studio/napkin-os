"""UAT 2026-12-21 (feature uat-dec-mc-ideation): a route is developed through the brief's own media, in the client's colours, ranked with the
mandatories first, and checked again on request.

R18: an experiential brief (a cooled structure, meeting suites, mealtimes, festival reach; no TV) came back as a consumer weekend of TV, radio and
a table card. R19: a route's palette ignored the client's Brand Clan. R20: a route that fails a mandatory was Judge #1. R21: the Booth said "Push it"
re-runs the checks; there was no way to check a route again without rewriting it. No real model is called."""
from __future__ import annotations

import copy
import json

import pytest

pytest.importorskip("jsonschema")

from territory import carried, contract, world  # noqa: E402
from test_world import FACTS, FINDINGS, c_out, doc0, fake, w_out  # noqa: E402
from test_world_board import Recording  # noqa: E402

BRIEF = "5b0d3a7e-4c1f-4e2a-9a55-1d6c0f2b7e11"
#: an experiential brief's "Role of each medium", as Brief Maker writes it (a placeholder client, the shape of the UAT brief)
EXPERIENTIAL = ["Closed structure: guests pre-register their brand and see the demo work on it.",
                "Meeting suites: private one-on-ones, the format conference-goers value most.",
                "Mealtimes, around town: earn time; bring colleagues back.",
                "Festival and digital reach, our proposal: guests carry each takeaway beyond the room."]
#: a client's Brand Clan colours (red, orange, black, white): no purple, no yellow
BRAND = {"kit": {"version": 2}, "name": "Client A", "visual": {"colours": [
    {"id": "c1", "name": "Red", "hex": "#EB001B", "role": "accent"}, {"id": "c2", "name": "Orange", "hex": "#F79E1B", "role": "chart"},
    {"id": "c3", "name": "Black", "hex": "#000000", "role": "ink"}, {"id": "c4", "name": "White", "hex": "#FFFFFF", "role": "paper"}]}}


def with_media(media=EXPERIENTIAL, key="media_roles"):
    def edit(d):
        d["upstream"][BRIEF][key] = media
    return edit


def moments_out(user, edit=None):
    """The writer, answering a brief-led message: the fixture's world plus one moment per stop, with TV and radio it should not have written."""
    msg, out = json.loads(user), w_out(user)
    for w in out["worlds"]:
        w["moments"] = [{"stop": s["stop"], "when": f"Day one, 0{i + 8}:30", "line": f"Your own brand, live, at stop {i + 1}.", "scene": "arrival"}
                        for i, s in enumerate(msg.get("moments") or [])]
        if edit:
            edit(w)
    return out


def develop(edit=None, llm=None):
    llm = llm or Recording(fake(world=moments_out))
    d, info = world.develop_ex(doc0(edit), llm, facts=FACTS, findings=FINDINGS)
    assert not d["run"].get("error"), d["run"].get("error")
    return d, info, llm


def dev(d):
    return [t for t in d["territories"] if t["state"] == "developed" and t["status"] == "live"]


# ---------------------------------------------------------------- R18: the brief's media, not a media weekend


def test_media_of_reads_the_brief_s_role_of_each_medium_in_its_own_words():
    d = doc0(with_media())
    got = carried.media_of(d)
    assert [m["name"] for m in got] == ["Closed structure", "Meeting suites", "Mealtimes, around town", "Festival and digital reach, our proposal"]
    assert got[1]["role"].startswith("private one-on-ones")
    # a brief that keeps them only as a "Channels:" sentence in its scope gives the names; a brief that names none gives nothing
    d2 = doc0(lambda d: d["upstream"][BRIEF].update(budget_and_scope="Three concepts. Channels: the structure, the suites, and mealtimes. Timing: June."))
    assert [m["name"] for m in carried.media_of(d2)] == ["The structure", "The suites", "Mealtimes"]
    assert carried.media_of(doc0()) == []
    # a part marked Internal only never reaches it
    d3 = doc0(lambda d: d["upstream"][BRIEF].update(media_roles=EXPERIENTIAL, internal_fields=["media_roles"]))
    assert carried.media_of(d3) == []


def test_an_experiential_brief_is_developed_through_its_own_media_never_tv_or_radio():
    d, info, llm = develop(with_media())
    sent = llm.users("world")
    assert sent and all("journey" not in u and [s["where"] for s in u["moments"]][0] == "Closed structure" for u in sent)
    assert all(u["film"] is False and u["audio"] is False for u in sent)
    for t in dev(d):
        w = t["world"]
        assert [m["where"] for m in w["moments"]] == [m["name"] for m in carried.media_of(doc0(with_media()))]
        assert all(m["line"] and m["when"].startswith("Day one") and m["scene"] in world.SCENES for m in w["moments"])
        assert w["tv"] == [] and w["radio"] == []                    # the writer wrote them; the brief names no film or audio, so the code left them out
        assert contract.validate_shape("territory", t) == [], t["name"]
        assert {p["touchpoint"] for p in t["pictures"]} == {"story", "poster", "seat", "email"}
    assert any("names no film" in r["what"] for r in info["repairs"]) and any("names no audio" in r["what"] for r in info["repairs"])
    assert contract.check(d, facts=FACTS, findings=FINDINGS) == []
    for stage in ("judge", "world_checks"):                          # the checker and the judge read the moments, and no empty TV or radio
        rows = llm.users(stage)[0]["routes"]
        assert all(r["moments"][0].startswith("Closed structure: ") and "tv" not in r and "radio" not in r for r in rows), stage


def test_a_brief_that_names_film_keeps_its_tv_frames_beside_the_moments():
    d, _, llm = develop(with_media([*EXPERIENTIAL[:2], "Film: a 30-second spot for the festival screens."]))
    assert llm.users("world")[0]["film"] is True
    assert all(len(t["world"]["tv"]) >= world.CONFIG.tv_min and t["world"]["radio"] == [] and len(t["world"]["moments"]) == 3 for t in dev(d))


def test_a_brief_that_names_no_media_is_developed_through_the_weekend_as_before():
    d, _, llm = develop(None, Recording(fake()))
    assert all("moments" not in u and [j["touchpoint"] for j in u["journey"]] == [j["key"] for j in world.JOURNEY] for u in llm.users("world"))
    assert all("moments" not in t["world"] and len(t["world"]["tv"]) >= world.CONFIG.tv_min and t["world"]["radio"] for t in dev(d))
    assert all("moments" not in r and r["tv"] for r in llm.users("judge")[0]["routes"])


def test_a_world_that_answers_too_few_moments_is_refused_in_words():
    class C:
        marks: list = []
        media = carried.media_of(doc0(with_media()))
    w = copy.deepcopy(next(iter(json.loads(json.dumps(w_out(json.dumps({"routes": [{"id": "r1", "name": "x"}]}))["worlds"])))))
    with pytest.raises(world.Refused, match="moments"):
        world.shape_world({**w, "moments": [{"stop": "m1", "line": "Only one.", "scene": "arrival"}]}, C())
    got, _, rep = world.shape_world({**w, "moments": [{"stop": "m2", "line": "Second.", "scene": "table"}, {"stop": "m1", "line": "First.", "scene": "volcano"},
                                                      {"stop": "m3", "line": "Third.", "scene": "town"}]}, C())
    assert [m["where"] for m in got["moments"]] == ["Meeting suites", "Mealtimes, around town"] and any("no scene" in r for r in rep)


# ---------------------------------------------------------------- R19: the client's colours


def test_a_route_s_palette_stays_in_the_client_s_brand_clan_colours():
    def edit(d):
        with_media()(d)
        d["upstream"]["brand-0001"] = copy.deepcopy(BRAND)

    def purple(w):
        w["palette"] = {"bg": "#5B2A86", "ink": "#FFFFFF", "acc": "#F4D35E", "soft": "#7B4BA6"}
    d, info, llm = develop(edit, Recording(fake(world=lambda u: moments_out(u, purple))))
    u = llm.users("world")[0]
    assert [c["hex"] for c in u["brand_colours"]] == ["#EB001B", "#FFFFFF", "#000000", "#F79E1B"]           # role order: accent, paper, ink, chart
    assert all(r["palette_lean"].startswith("lead with the brand colour #") for r in u["routes"])
    for t in dev(d):
        p = t["world"]["palette"]
        assert p["bg"] != "#5B2A86" and p["soft"] != "#7B4BA6", p                     # the purple is gone
        assert world.on_brand(p, [c["hex"] for c in BRAND["visual"]["colours"]]) == (p, False), p    # every colour is the brand's, a tone of it, or neutral
        assert contract.contrast(p["ink"], p["bg"]) >= 4.5
    assert any("Brand Clan" in r["what"] for r in info["repairs"])


def test_on_brand_keeps_tints_and_neutrals_and_snaps_a_foreign_hue():
    brand = ["#EB001B", "#F79E1B"]
    keep = {"bg": "#FBE3E5", "ink": "#1A1A1A", "acc": "#C40017", "soft": "#F5F5F5"}          # a pale red, near black, a deep red, a grey
    assert world.on_brand(keep, brand) == (keep, False)
    got, snapped = world.on_brand({**keep, "acc": "#2E7D32"}, brand)                      # a green the client does not own
    assert snapped and got["acc"] in brand


def test_without_a_brand_clan_the_palettes_lean_round_the_wheel_as_before():
    d, _, llm = develop(with_media())
    u = llm.users("world")[0]
    assert "brand_colours" not in u and not any(r["palette_lean"].startswith("lead with") for r in u["routes"])


# ---------------------------------------------------------------- R20: a mandatory failure is not Judge #1


def _fail_first(user):
    """The checker fails the mandatory of the route the judge will put first."""
    out = c_out(user)
    out["checks"][0]["mandatory"] = {"status": "fail", "text": "It drops the opt-in the brief says is part of the mechanic."}
    return out


def test_a_route_that_fails_a_mandatory_is_listed_after_every_route_that_keeps_them():
    llm = Recording(fake(world_checks=_fail_first))
    d, _ = world.develop_ex(doc0(), llm, facts=FACTS, findings=FINDINGS)
    ts = dev(d)
    bad = [t for t in ts if world.fails_mandatory(t)]
    assert len(bad) == 1
    b = bad[0]
    assert b["rank"] == len(ts) and sorted(t["rank"] for t in ts) == list(range(1, len(ts) + 1))
    assert all(t["rank"] < b["rank"] for t in ts if t is not b)
    j = next(c for c in b["checks"] if c["kind"] == "judge")
    if "It is listed at" in j["text"]:                              # moved: the judge's own number is said, and why
        assert f"listed at {b['rank']}" in j["text"] and "fails one" in j["text"]
    assert contract.check(d, facts=FACTS, findings=FINDINGS) == []


def test_hold_mandatory_keeps_the_judge_s_order_inside_each_group():
    routes_ = [{"id": "a", "checks": [{"kind": "mandatory", "status": "fail"}]}, {"id": "b", "checks": [{"kind": "mandatory", "status": "warn"}]},
               {"id": "c", "checks": []}]
    got = world.hold_mandatory({"a": {"rank": 1}, "b": {"rank": 2}, "c": {"rank": 3}}, routes_)
    assert {k: v["rank"] for k, v in got.items()} == {"b": 1, "c": 2, "a": 3} and got["a"]["judge_rank"] == 1
    same = world.hold_mandatory({"a": {"rank": 3}, "b": {"rank": 1}, "c": {"rank": 2}}, routes_)
    assert {k: v["rank"] for k, v in same.items()} == {"a": 3, "b": 1, "c": 2} and "judge_rank" not in same["a"]


# ---------------------------------------------------------------- R21: check it again, without rewriting it


def test_recheck_runs_one_route_s_checks_again_on_its_words_and_the_judge_again():
    d, _ = world.develop_ex(doc0(), fake(world_checks=_fail_first), facts=FACTS, findings=FINDINGS)
    b = next(t for t in dev(d) if world.fails_mandatory(t))
    d["territories"] = [{**t, "world": {**t["world"], "lead": t["world"]["lines"][0]}} if t["id"] == b["id"] else t for t in d["territories"]]
    llm = Recording(fake())                                          # the checker now passes it
    out, ref = world.recheck(d, llm, b["id"], "Shrey", facts=FACTS, findings=FINDINGS)
    assert ref == [] and [s for s, _ in llm.sent] in (["world_checks", "judge"], ["judge", "world_checks"])
    assert llm.users("world_checks")[0]["routes"][0]["lead_line"] == b["world"]["lines"][0]    # the line a person leads with is what is checked
    nb = next(t for t in out["territories"] if t["id"] == b["id"])
    assert not world.fails_mandatory(nb) and nb["world"]["lines"] == b["world"]["lines"] and nb["pictures"] == b["pictures"]
    assert nb["world"]["lead"] == b["world"]["lines"][0]
    others = {t["id"]: t["world"] for t in d["territories"] if t.get("world") and t["id"] != b["id"]}
    assert all(t["world"] == others[t["id"]] for t in out["territories"] if t["id"] in others)     # no other world changes
    assert contract.check(out, facts=FACTS, findings=FINDINGS) == []


def test_recheck_refuses_in_words():
    d, _ = world.develop_ex(doc0(), fake(), facts=FACTS, findings=FINDINGS)
    found = next(t for t in doc0()["territories"] if t["status"] == "live")
    assert world.recheck(doc0(), fake(), found["id"], "Shrey")[1] == ["That route has no world yet, so there is nothing to check."]
    assert world.recheck(d, fake(), dev(d)[0]["id"], " ")[1] == ["Say who is asking, so the change is on record."]
