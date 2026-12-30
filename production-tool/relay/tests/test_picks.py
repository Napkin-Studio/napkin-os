"""Claude picks what each job is sent (features/pt-claude-picks.clan, owner 2026-12-11): the candidates nobody asked for
ride in JobInput.offered, Dex adds those the shot needs within the room the routed model has left, the relay holds that
room after Dex and says what was left out, and without Claude a fixed rule adds the view the camera words ask for. No
network: a fake wire under the real ModelPort, and the relay on its test harness."""

import copy
import json
import re
from pathlib import Path

import pytest

import picks
from conftest import Harness, asset, ref
from director import Director
from director.base import PassthroughDirector
from director.model import ModelPort, Reply
from names import fit_refs, to_wire
from providers import load_sheet

HERE = Path(__file__).parent
PROMPTS = HERE.parent / "prompts"
FIXTURE = json.loads((HERE / "fixtures" / "director" / "frame_runway_anchor.json").read_text())
RUNWAY = load_sheet("runway")


def sha(c: str) -> str:
    return "sha256:" + c * 64


def pic(c: str) -> dict:
    return {"sha256": sha(c), "url": f"https://hack.napkin.ie/in/{sha(c)}", "mime": "image/png"}


def cand(c: str, name: str | None, role: str = "character", where: str = "view of @hero") -> dict:
    out = {"id": "ref_01K6XA6Z00000000000000" + c.upper() * 2 + "VW", "role": role, "kind": "generated",
           "asset": pic(c), "from": where}
    if name:
        out["name"] = name
    return out


def frame_input(**over) -> dict:
    payload = copy.deepcopy(FIXTURE["input"])
    payload.update(over)
    return payload


class FakeWire:
    api = "anthropic"

    def __init__(self, *replies):
        self.replies, self.calls = list(replies), []

    def send(self, **kw):
        self.calls.append(kw)
        return Reply(json.dumps(self.replies.pop(0)), "ok", (120, 60))


def dex(reply: dict, payload: dict, version: str = "director.v21"):
    wire = FakeWire(reply)
    d = Director(ModelPort(wire, "claude-haiku-4-5", timeout=5), PROMPTS, {"runway": RUNWAY}, prompt_version=version)
    return d.run("frame", to_wire("frame", payload), "runway"), wire


# ── the room ───────────────────────────────────────────────────────────────────

def test_the_room_is_the_sheet_less_the_required_refs_and_the_reserved_pictures():
    payload = frame_input()  # two required character refs, an anchor and a previous frame
    assert picks.room("frame", payload, RUNWAY) == {"total": 14 - 2 - 2, "character": 5 - 2, "object": 9 - 2}
    edit = {"refs": [ref(1, "a_front")], "image": asset(9)}
    assert picks.room("region_edit", edit, {"refs": {"max": 5, "maxCharacter": 5}})["total"] == 5 - 1 - 1
    assert picks.room("frame", {"refs": [ref(1, "a_front")]}, {"refs": {"max": 3, "maxCharacter": 1}})["character"] == 0


def test_a_sheet_with_no_limit_leaves_room_for_every_candidate():
    payload = {"refs": [ref(1, "a_front")], "offered": [cand("c", "a_back")]}
    space = picks.room("frame", payload, {})
    assert min(space.values()) >= 1


# ── what Dex is offered ────────────────────────────────────────────────────────

def test_prepare_cuts_to_the_limit_drops_what_goes_anyway_and_takes_a_named_one_as_asked():
    payload = frame_input()
    front = payload["refs"][0]
    many = [cand(c, None, "composition", "Film · Kilbeg · shot 1") for c in "0123456789cdef"] * 1
    payload["offered"] = [{**cand("a", None, "composition", "Film · x · shot 1"), "asset": payload["anchorFrame"]},
                          {**cand("1", "hero_front"), "asset": front["asset"]}, *many]
    out = picks.prepare("frame", payload, {"offerMax": 5})
    assert len(out["offered"]) == 5
    assert payload["anchorFrame"]["sha256"] not in {o["asset"]["sha256"] for o in out["offered"]}
    assert front["asset"]["sha256"] not in {o["asset"]["sha256"] for o in out["offered"]}
    assert "offered" not in picks.prepare("frame", payload, {"offerMax": 0})
    assert "offered" not in picks.prepare("view", payload, None)
    # The person's words name @hero_back: it is asked for, so it goes as a required ref.
    named = frame_input(text="her back as in @hero_back", offered=[cand("e", "hero_back")])
    out = picks.prepare("frame", named, None)
    assert "offered" not in out and out["refs"][-1]["name"] == "hero_back" and "from" not in out["refs"][-1]


def test_the_candidates_get_wire_tags_after_the_refs_and_the_words_name_only_the_refs():
    payload = {"text": "@hero waves", "shot": {"id": "shot_01K6XB00000000000000000003", "kind": "shot", "duration_s": 3,
                                             "camera": {"size": "medium"}, "action": "@hero waves", "refs": ["hero"]},
               "refs": [ref(1, "hero_front"), ref(2)], "offered": [cand("c", "hero_back"), cand("d", None, "composition")]}
    wired = to_wire("frame", payload)
    assert [r["tag"] for r in wired["refs"]] == ["hero_front", "in_1"]
    assert [o["tag"] for o in wired["offered"]] == ["hero_back", "in_2"]
    assert wired["shot"]["refs"] == ["hero_front"]  # a bare key brings the views asked for, never the candidates


def test_fit_refs_cuts_only_the_required_refs():
    payload = frame_input(offered=[cand(c, f"hero_{v}") for c, v in zip("cde", ("back", "three-quarter", "full"))])
    fitted, dropped = fit_refs("frame", payload, {"refs": {"max": 14, "maxCharacter": 1}})
    assert fitted["offered"] == payload["offered"] and dropped == []  # both refs are named outright


def test_dex_reads_the_candidates_by_tag_with_the_room():
    payload = frame_input(offered=[cand("c", "hero_back")])
    _, wire = dex(copy.deepcopy(FIXTURE["reply"]) | {"op": "frame"}, payload)
    ask = json.loads(wire.calls[0]["turns"][0]["text"].split("<input>\n")[1].split("\n</input>")[0])
    assert ask["input"]["offered"][0]["tag"] == "hero_back" and ask["input"]["offered"][0]["from"] == "view of @hero"
    assert ask["room"] == {"total": 10, "character": 3, "object": 7}
    assert "left" not in wire.calls[0]["schema"]["properties"]  # the relay's own field, never Dex's


# ── after Dex ──────────────────────────────────────────────────────────────────

def with_additions(names: list[str], whys: dict[str, str] | None = None):
    reply = copy.deepcopy(FIXTURE["reply"])
    reply["op"] = "frame"
    for i, n in enumerate(names):
        reply["providerJob"]["refs"].insert(2 + i, {"sha256": sha("cdef"[i]), "name": n, "role": "character"})
    reply["added"] = [{"name": n, "why": (whys or {}).get(n, f"the shot needs {n}")} for n in names]
    return reply


def test_the_room_is_held_after_dex_and_the_last_additions_past_it_go():
    """3 required character refs and 4 offered character views on Runway's 5 character slots: 2 go, in Dex's order."""
    payload = frame_input()
    payload["refs"].append({**ref(7, "hero_full"), "asset": pic("7")})
    payload["shot"]["refs"].append("hero_full")
    names = ["hero_back", "hero_3q", "hero_low", "hero_wave"]
    payload["offered"] = [cand(c, n) for c, n in zip("cdef", names)]
    reply = with_additions(names)
    reply["providerJob"]["refs"].insert(0, {"sha256": pic("7")["sha256"], "name": "hero_full", "role": "character"})
    reply["added"] = list(reversed(reply["added"]))  # Dex listed hero_wave first: it is kept first
    res, _ = dex(reply, payload)
    kept = [r["name"] for r in res.output["providerJob"]["refs"] if r["sha256"] in {sha(c) for c in "cdef"}]
    assert sorted(kept) == ["hero_low", "hero_wave"]
    assert [a["name"] for a in res.output["added"]] == ["hero_wave", "hero_low"]
    assert sum(r["role"] == "character" for r in res.output["providerJob"]["refs"]) == 5


def test_an_addition_without_a_reason_goes_and_a_named_tag_the_job_lacks_is_refused():
    payload = frame_input(offered=[cand("c", "hero_back")])
    reply = with_additions(["hero_back"])
    reply.pop("added")
    res, _ = dex(reply, payload)
    assert "hero_back" not in [r["name"] for r in res.output["providerJob"]["refs"]] and "added" not in res.output
    stray = with_additions(["hero_back"])
    stray["providerJob"]["refs"][2]["sha256"] = sha("9")
    from director import DirectorError
    with pytest.raises(DirectorError, match="not in the input"):
        dex(stray, payload)


def test_dex_never_writes_left():
    """`left` is the relay's: the schema Dex answers in has no such field, and the check takes out any Dex writes."""
    from director.director import schema_for
    full = json.loads((HERE.parents[1] / "contracts" / "director.schema.json").read_text())
    assert "left" in full["properties"] and "left" not in schema_for("frame", full)["properties"]
    d = Director(None, PROMPTS, {"runway": RUNWAY}, prompt_version="director.v21")
    out = with_additions([]) | {"left": {"count": 9}}
    payload = to_wire("frame", frame_input())
    d._check("frame", payload, "runway", RUNWAY, out)
    assert "left" not in out


def test_left_counts_what_did_not_go_and_names_the_uncarded():
    offered = [{"tag": "a_back"}, {"tag": "a_side"}, {"tag": "in_3"}]
    assert picks.left(offered, [{"name": "a_back", "why": "x"}], ["in_3"]) == {"count": 2, "uncarded": ["in_3"]}
    assert picks.left([], [], []) is None


# ── without Claude ─────────────────────────────────────────────────────────────

VIEWS = {"back": "hero_back", "side": "hero_side", "three-quarter": "hero_three-quarter"}


def one_front(action: str, **cam) -> dict:
    return {"shot": {"id": "shot_01K6XB00000000000000000003", "kind": "shot", "duration_s": 3,
                     "camera": {"size": "wide", **cam}, "action": action, "refs": ["hero"]},
            "refs": [{**ref(1, "hero_front"), "asset": pic("1")}],
            "offered": [cand(c, n) for c, n in zip("cde", VIEWS.values())] + [cand("f", "dog_front", where="on the Cast board")]}


@pytest.mark.parametrize("action,view", [
    ("From behind, @hero walks down the pier.", "back"),
    ("@hero walks away from camera towards the boats.", "back"),
    ("@hero in profile against the window.", "side"),
    ("A side-on shot of @hero cycling.", "side"),
    ("A three-quarter shot of @hero at the counter.", "three-quarter"),
])
def test_the_fixed_rule_adds_the_view_the_camera_words_ask_for(action, view):
    got = picks.fallback_picks("frame", one_front(action), RUNWAY)
    assert [p["name"] for p, _ in got] == [VIEWS[view]] and "only the front" in got[0][1]


def test_the_fixed_rule_adds_nothing_without_camera_words_and_never_past_the_room():
    assert picks.fallback_picks("frame", one_front("@hero pours the tea."), RUNWAY) == []
    full = one_front("From behind, @hero walks.")
    full["refs"] += [{**ref(n, f"p{n}_front"), "asset": pic(str(n))} for n in range(2, 6)]  # 5 character refs
    assert picks.fallback_picks("frame", full, RUNWAY) == []


def test_the_passthrough_sends_the_back_view_for_a_back_shot_and_says_why():
    payload = one_front("From behind, @hero walks down the pier.")
    out = PassthroughDirector().direct({"op": "frame", "input": to_wire("frame", payload)}, RUNWAY)
    sent = [r["name"] for r in out["providerJob"]["refs"]]
    assert sent == ["hero_front", "hero_back"] and out["added"][0]["name"] == "hero_back"
    assert sha("f") not in {r["sha256"] for r in out["providerJob"]["refs"]}  # nothing else offered goes


# ── in the relay ───────────────────────────────────────────────────────────────

class Recorder:
    """A director that is not the passthrough (so candidates without a card sit out), answering as the passthrough."""
    model, prompt_version, sees_images = "fake", "director.v21", False

    def __init__(self, add: str | None = None):
        self.asked, self.add = [], add

    def direct(self, job_request, sheet, **_):
        self.asked.append(job_request)
        out = PassthroughDirector().direct(job_request, sheet)
        out.pop("added", None)
        inp = job_request["input"]
        hit = next((o for o in inp.get("offered") or [] if o["tag"] == self.add), None)
        if hit:
            out["providerJob"]["refs"].append({"sha256": hit["asset"]["sha256"], "name": hit["tag"], "role": "character"})
            out["added"] = [{"name": hit["tag"], "why": "the shot is from behind"}]
        return out


def relay_offered(n: int) -> list[dict]:
    return [{"id": f"ref_01K6XA6Z000000000000{i:04d}VW", "name": f"pal{i}_front", "role": "character", "kind": "picture",
             "asset": asset(100 + i), "from": "on the linked Cast board"} for i in range(n)]


def test_a_job_with_40_candidates_goes_and_left_counts_them():
    h = Harness()
    h.relay.director = rec = Recorder(add="pal0_front")
    tok = h.as_person()
    _, job = h.post_job(tok, "generate", text="a hero waves", refs=[ref(1, kind="drawing")], offered=relay_offered(40))
    assert job["state"] == "submitted"
    # No card maker here: every candidate is uncarded, so none reached Dex and all 40 are left out.
    assert "offered" not in rec.asked[0]["input"]
    assert job["director"]["output"]["left"]["count"] == 40 and len(job["director"]["output"]["left"]["uncarded"]) == 40


def test_carded_candidates_reach_dex_and_an_addition_is_kept_with_its_card():
    from test_cards import CARD, CardWire, maker, stored
    h = Harness()
    stored(h.blobs, *range(100, 104))
    h.relay.director = rec = Recorder(add="pal1_front")
    h.relay.cards = maker(h.blobs, CardWire())
    tok = h.as_person()
    _, job = h.post_job(tok, "generate", text="a hero waves", refs=[ref(1, kind="drawing")], offered=relay_offered(4))
    seen = rec.asked[0]["input"]["offered"]
    assert [o["tag"] for o in seen] == ["pal0_front", "pal1_front", "pal2_front", "pal3_front"] and all(o["card"] == CARD["card"] for o in seen)
    out = job["director"]["output"]
    assert out["added"] == [{"name": "pal1_front", "why": "the shot is from behind"}] and out["left"] == {"count": 3}
    assert any(c["tag"] == "pal1_front" for c in job["director"]["cards"])


def test_the_passthrough_relay_adds_the_fixed_rules_view_and_records_left():
    h = Harness()
    tok = h.as_person()
    inp = one_front("From behind, @hero walks down the pier.")
    inp["refs"] = [{**ref(1, "hero_front")}]
    inp["offered"] = [{**c, "asset": asset(50 + i)} for i, c in enumerate(inp["offered"])]
    _, job = h.post_job(tok, "frame", **inp)
    out = job["director"]["output"]
    assert [a["name"] for a in out["added"]] == ["hero_back"] and out["left"] == {"count": 3}


def test_an_old_web_sending_an_optional_ref_is_refused_plainly():
    h = Harness()
    tok = h.as_person()
    status, body = h.post_job(tok, "generate", text="a hero", refs=[{**ref(1, "ab_front"), "optional": True}], expect=400)
    assert status == 400 and "optional" in json.dumps(body)


def test_config_offer_max_zero_turns_offering_off():
    h = Harness()
    h.cfg["director"] = {**(h.cfg.get("director") or {}), "offerMax": 0}
    h.relay.director = rec = Recorder()
    tok = h.as_person()
    _, job = h.post_job(tok, "generate", text="a hero waves", refs=[ref(1, kind="drawing")], offered=relay_offered(3))
    assert "offered" not in rec.asked[0]["input"] and "left" not in job["director"]["output"]


# ── one limit, one table ───────────────────────────────────────────────────────

def test_the_offer_limits_are_opreads_and_both_sides_read_them():
    """The per-op limit is the shared table's `offers` (common.schema.json opReads, pt-context-budgets' table): the relay
    and the web read it, and JobInput.offered holds the largest."""
    common = json.loads((HERE.parents[1] / "contracts" / "common.schema.json").read_text())
    table = {op: row["offers"] for op, row in common["$defs"]["opReads"]["const"].items() if "offers" in row}
    assert table == picks.OFFERS and set(table) == {"generate", "frame", "clip", "region_edit", "frame_edit", "clip_edit"}
    assert picks.offer_max("frame") == table["frame"] and picks.offer_max("view") == 0 and picks.offer_max("shot_list") == 0
    web = (HERE.parents[1] / "web" / "src" / "jobs" / "candidates.ts").read_text()
    assert "OP_READS[op as keyof typeof OP_READS]?.offers" in web and not re.search(r"OFFER_MAX = \d", web)
    schema = json.loads((HERE.parents[1] / "contracts" / "relay-api.schema.json").read_text())
    assert schema["$defs"]["JobInput"]["properties"]["offered"]["maxItems"] == picks.OFFER_MAX == max(table.values())
