"""Storyboard frames that follow on (features/pt-storyboard-continuity.clan; contracts README item 44): the relay's side
of config flags.storyboardContinuity. Off (the default), every job runs as before: a shot's staging and a check's frame
before and staging are dropped at admission, a storyboard check and a redraw carrying the storyboard's frames answer
flag_off. On, they are kept and run. No model or provider is called for real."""

from __future__ import annotations

import copy

import pytest

from conftest import Harness, asset, base_config, job_request, ref
from director import new_id
from staging import settle_plan, without_continuity

STAGING = ("Tom at the bar, centre, his coat on the stool to his left; the bar half full of unnamed drinkers; the TV "
           "above the bar shows the match. Camera behind the bar.")


def shot(**more) -> dict:
    return {"id": new_id("shot"), "kind": "shot", "duration_s": 3,
            "camera": {"size": "medium", "angle": "eye_level", "movement": "static"},
            "action": "@tom_front hangs his coat on the stool and sits at the bar.", "refs": ["tom_front"], **more}


def flagged(on: bool) -> Harness:
    cfg = base_config()
    cfg.setdefault("flags", {})["storyboardContinuity"] = on
    return Harness(cfg)


def post(h: Harness, tok: str, op: str, inp: dict, expect=200) -> dict:
    return h.call("POST", "/jobs", job_request(op, new_id("job"), **inp), tok, expect=expect)[1]


def frame_in(**more) -> dict:
    return {"shot": shot(staging=STAGING), "ratio": "16:9", "refs": [ref(1, "tom_front")],
            "anchorFrame": asset(2), "previousFrame": asset(3), **more}


def storyboard_check() -> dict:
    return {"check": {"kind": "storyboard", "script": "Tom comes in from the rain and sits at the bar.",
                      "frames": [{"n": 1, "picture": asset(2), "expect": "The pub, half full."},
                                 {"n": 2, "picture": asset(3), "expect": "@tom_front at the bar."}]}}


def redraw_in(**more) -> dict:
    return {"text": "close up on his face", "mode": "redraw", "image": asset(4), "aspect": {"w": 1344, "h": 756},
            "shot": shot(), "refs": [ref(1, "tom_front")], **more}


# ── off: as before ──────────────────────────────────────────────────────────────────────────────────

def test_the_flag_is_off_by_default():
    from runtime import DEFAULT_FLAGS
    assert DEFAULT_FLAGS["storyboardContinuity"] is False


def test_off_a_shots_staging_is_dropped_and_the_frame_runs_as_before():
    h = flagged(False)
    tok = h.as_person()
    job = post(h, tok, "frame", frame_in())
    assert job["state"] in ("submitted", "queued", "completed"), job
    kept = h.store.get_job(job["jobId"])["_req"]["input"]
    assert "staging" not in kept["shot"] and kept["previousFrame"] == asset(3)


def test_off_a_storyboard_check_answers_flag_off():
    h = flagged(False)
    out = post(h, h.as_person(), "frame", storyboard_check(), expect=403)
    assert out["error"]["code"] == "flag_off" and "storyboard" in out["error"]["message"]


@pytest.mark.parametrize("extra", [{"anchorFrame": asset(2)}, {"previousFrame": asset(3)}])
def test_off_a_redraw_with_the_storyboards_frames_answers_flag_off(extra):
    cfg = base_config()
    cfg["routing"]["frame_edit"] = ["runway"]
    h = Harness(cfg)
    out = post(h, h.as_person(), "frame_edit", redraw_in(**extra), expect=403)
    assert out["error"]["code"] == "flag_off"


def test_an_edit_with_the_storyboards_frames_is_refused_by_the_contract_whatever_the_flag():
    cfg = base_config()
    cfg["routing"]["frame_edit"] = ["runway"]
    cfg.setdefault("flags", {})["storyboardContinuity"] = True
    h = Harness(cfg)
    inp = {**redraw_in(previousFrame=asset(3)), "mode": "edit"}
    assert post(h, h.as_person(), "frame_edit", inp, expect=400)["error"]["code"] == "invalid_input"


def test_without_continuity_drops_only_the_flags_fields():
    req = {"op": "frame", "input": {"shot": shot(staging=STAGING), "shots": [shot(staging=STAGING), shot()],
                                    "check": {"kind": "frame", "picture": asset(5), "expect": "x", "before": asset(3),
                                              "staging": STAGING}}}
    out = without_continuity(copy.deepcopy(req))
    assert "staging" not in out["input"]["shot"] and all("staging" not in s for s in out["input"]["shots"])
    assert out["input"]["check"] == {"kind": "frame", "picture": asset(5), "expect": "x"}
    plain = {"op": "frame", "input": {"shot": shot()}}
    assert without_continuity(plain) is plain


# ── on: kept ────────────────────────────────────────────────────────────────────────────────────────

def test_on_a_shots_staging_is_kept():
    h = flagged(True)
    job = post(h, h.as_person(), "frame", frame_in())
    assert h.store.get_job(job["jobId"])["_req"]["input"]["shot"]["staging"] == STAGING


def test_on_a_storyboard_check_runs_and_is_unverifiable_without_a_model():
    h = flagged(True)
    job = post(h, h.as_person(), "frame", storyboard_check())
    assert job["state"] == "completed" and job["check"] == {"verdict": "unverifiable", "problems": [], "by": "none"}
    assert job["cost"]["reserved"] == 0 and job["outputs"] == []


# ── the shot list's continuity fields ──────────────────────────────────────────────────────────────

def planned(**more) -> dict:
    return {"kind": "shot", "duration_s": 3, "camera": {"size": "medium"}, "action": "x", "refs": ["tom"], **more}


def test_a_plans_continuity_fields_are_held_never_refused():
    shots = [planned(staging="  The bar, half full.  ", continues_from=1, needs_views=["tom_back"]),
             planned(continues_from=1, needs_views=["tom_back", "tom_back", "maya_side"]),
             planned(continues_from=3, staging=" ")]
    said = settle_plan(shots, continuity=True)
    assert shots[0] == planned(staging="The bar, half full.", needs_views=["tom_back"])   # shot 1 follows no one
    assert shots[1]["continues_from"] == 1 and shots[1]["needs_views"] == ["tom_back"]
    assert "continues_from" not in shots[2] and "staging" not in shots[2]
    assert len(said) == 4


def test_an_older_prompts_plan_has_no_continuity_fields():
    shots = [planned(staging="The bar.", continues_from=1, needs_views=[])]
    settle_plan(shots, continuity=False)
    assert shots == [planned()]


# ── the prompt the flag runs ───────────────────────────────────────────────────────────────────────

import json  # noqa: E402
from pathlib import Path  # noqa: E402

import picks  # noqa: E402
import picturecheck  # noqa: E402
from director.claude import CONTINUITY_PROMPT_VERSION, PROMPT_VERSION, make as make_director  # noqa: E402
from director.director import ANCHOR_LIGHT_ONLY, Director, DirectorError  # noqa: E402
from director.model import ModelPort, Reply  # noqa: E402
from names import to_wire  # noqa: E402
from providers import load_sheet  # noqa: E402

HERE = Path(__file__).parent
PROMPTS = HERE.parent / "prompts"
FIXTURE = json.loads((HERE / "fixtures" / "director" / "frame_runway_anchor.json").read_text())
RUNWAY = load_sheet("runway")
ANCHOR, PREVIOUS = FIXTURE["input"]["anchorFrame"], FIXTURE["input"]["previousFrame"]


class Wire:
    api = "anthropic"

    def __init__(self, *replies):
        self.replies, self.calls = list(replies), []

    def send(self, **kw):
        self.calls.append(kw)
        return Reply(json.dumps(self.replies.pop(0)), "ok", (120, 60))


def director(*replies, version=CONTINUITY_PROMPT_VERSION):
    wire = Wire(*replies)
    return Director(ModelPort(wire, "claude-haiku-4-5", timeout=5), PROMPTS, {"runway": RUNWAY}, prompt_version=version), wire


def asked(wire) -> dict:
    return json.loads(wire.calls[0]["turns"][0]["text"].split("<input>\n")[1].split("\n</input>")[0])


def test_the_flag_makes_v22_the_default_and_a_pin_still_wins():
    d = make_director(wire=Wire())
    d.use_config({}, continuity=True)
    assert d.director.prompt_version == CONTINUITY_PROMPT_VERSION and d.director.continuity
    d.use_config({"promptVersion": "director.v21"}, continuity=True)
    assert d.director.prompt_version == "director.v21" and not d.director.continuity
    d.use_config({})
    assert d.director.prompt_version == PROMPT_VERSION == "director.v21"


def test_v22_is_v21_with_the_continuity_rules():
    text = (PROMPTS / "director.v22.md").read_text()
    for needle in ("`staging`", "`continues_from`", "`needs_views`", "@anchor gives the light and colour only",
                   "Send it, as `previous`, only when this shot follows on from it", "an insert or a close-up of a thing",
                   "unnamed background people", "never a double of a named person", "that framing wins over the shot's camera",
                   "leave `frameEdit.camera` out", "this storyboard's own earlier frames"):
        assert needle in text, needle
    assert "Send every one of the shot's refs, @anchor and @previous." not in text


def test_only_v22_shows_dex_the_plans_continuity_fields():
    for version, has in (("director.v21", False), (CONTINUITY_PROMPT_VERSION, True)):
        d, _ = director(version=version)
        props = d.schema_sent("shot_list")["properties"]["shots"]["items"]["properties"]
        assert all((f in props) is has for f in ("staging", "continues_from", "needs_views")), version


def test_a_v22_plan_keeps_its_staging_and_drops_what_does_not_hold():
    plan = {"op": "shot_list", "question": None, "rationale": "two shots", "confidence": 0.8, "shots": [
        {"kind": "shot", "duration_s": 3, "camera": {"size": "wide"}, "action": "The pub, full for the match.", "refs": [],
         "staging": "Drinkers along the bar, none named. Camera at the door.", "continues_from": 2, "needs_views": []},
        {"kind": "shot", "duration_s": 3, "camera": {"size": "medium"}, "action": "@tom sits at the bar.", "refs": ["tom"],
         "staging": "Tom on the third stool, his back to camera.", "continues_from": 1, "needs_views": ["tom_back", "maya_side"]}]}
    d, _ = director(plan)
    inp = {"script": "The pub is full for the match. @tom sits at the bar.", "targetS": 6, "refs": [ref(1, "tom_front")]}
    out = d.run("shot_list", to_wire("shot_list", inp)).output
    first, second = out["shots"]
    assert "continues_from" not in first and first["staging"].startswith("Drinkers")
    assert second["continues_from"] == 1 and second["needs_views"] == ["tom_back"]


# ── the frame before is Claude's to send ───────────────────────────────────────────────────────────

def frame_reply(previous: bool, why: str | None = None) -> dict:
    reply = json.loads(json.dumps(FIXTURE["reply"]))
    reply["op"] = "frame"
    job = reply["providerJob"]
    job["prompt"] = ("A medium shot on the same rainy street: @hero_side and @hero_front splashes through a puddle. "
                     "@anchor gives the light and colour only: not its place, its framing or its people.")
    if not previous:
        job["refs"] = [r for r in job["refs"] if r["name"] != "previous"]
    elif why:
        reply["added"] = [{"name": "previous", "why": why}]
    return reply


def test_v22_sends_the_frame_before_only_when_dex_does_and_lists_it_with_why():
    d, wire = director(frame_reply(True, "she splashes on a moment later"))
    offered = [{"id": new_id("frame"), "role": "composition", "kind": "generated", "asset": asset(7),
                "from": "this storyboard, shot 1's frame"}]
    out = d.run("frame", to_wire("frame", {**FIXTURE["input"], "offered": offered}), "runway").output
    assert "previous" in [r["name"] for r in out["providerJob"]["refs"]]
    assert out["added"] == [{"name": "previous", "why": "she splashes on a moment later"}]
    assert "@previous is the moment before" in out["providerJob"]["prompt"]
    assert asked(wire)["room"]["total"] == 14 - 2 - 1   # @anchor counts; @previous is Dex's to spend
    d, _ = director(frame_reply(False))
    out = d.run("frame", to_wire("frame", FIXTURE["input"]), "runway").output
    assert "previous" not in [r["name"] for r in out["providerJob"]["refs"]] and "added" not in out
    assert ANCHOR_LIGHT_ONLY.split(":")[0] in out["providerJob"]["prompt"]


def test_v21_still_counts_the_frame_before_as_reserved():
    assert picks.room("frame", FIXTURE["input"], RUNWAY)["total"] == 14 - 2 - 2


def test_the_room_counts_the_frame_before_only_when_it_goes():
    inp = FIXTURE["input"]
    assert picks.reserved("frame", inp, continuity=True) == 1   # before Dex: @anchor only
    assert picks.reserved("frame", inp, continuity=True, sends={ANCHOR["sha256"]}) == 1
    assert picks.reserved("frame", inp, continuity=True, sends={ANCHOR["sha256"], PREVIOUS["sha256"]}) == 2
    assert picks.reserved("frame_edit", inp, continuity=True) == 1   # the edited frame; a redraw's anchor is Dex's too
    assert picks.reserved("frame_edit", inp, continuity=True, sends={PREVIOUS["sha256"]}) == 2


def test_the_anchor_line_is_said_once_under_v22_and_never_under_v21():
    reply = frame_reply(True, "it carries on")
    reply["providerJob"]["prompt"] = "A medium shot: @hero_side and @hero_front splashes through a puddle; keep @anchor's light."
    d, _ = director(reply)
    out = d.run("frame", to_wire("frame", FIXTURE["input"]), "runway").output
    assert out["providerJob"]["prompt"].count(ANCHOR_LIGHT_ONLY) == 1
    old = json.loads(json.dumps(reply))
    old.pop("added")
    d, _ = director(old, version="director.v21")
    assert ANCHOR_LIGHT_ONLY not in d.run("frame", to_wire("frame", FIXTURE["input"]), "runway").output["providerJob"]["prompt"]


# ── a redraw offered the storyboard's frames; the camera the shot already has ─────────────────────

import io  # noqa: E402

from PIL import Image  # noqa: E402

from conftest import CDN, envelope  # noqa: E402
from director.claude import ClaudeDirector  # noqa: E402

CURRENT = asset(40)
TOM = ref(41, "tom_front")


def png() -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (320, 180), (90, 140, 200)).save(out, "PNG")
    return out.getvalue()


def redraw_harness(*replies, on=True):
    cfg = base_config()
    cfg["routing"]["frame_edit"] = ["runway"]
    cfg.setdefault("flags", {})["storyboardContinuity"] = on
    if on:
        cfg["director"].pop("promptVersion")   # the flag picks director.v22
    h = Harness(cfg)
    for a in (CURRENT, asset(2), asset(3)):
        h.blobs.objects[f"in/{a['sha256']}"] = (png(), "image/png")
    wire = Wire(*replies)
    h.relay.director = ClaudeDirector(Director(ModelPort(wire, "eu.anthropic.claude-sonnet-5-5", timeout=5), PROMPTS, {},
                                               prompt_version="director.v18"))
    return h, wire


def post_edit(h: Harness, inp: dict, expect=200) -> dict:
    body = {**envelope("frame_edit", new_id("job")), "node": {"kind": "shot", "id": inp["shot"]["id"]}, "input": inp}
    return h.call("POST", "/jobs", body, h.as_person(), expect=expect)[1]


def edit_job(prompt: str, refs: list[dict], **edit) -> dict:
    return {"op": "frame_edit", "frameEdit": {"runAs": "frame", **edit}, "question": None, "rationale": "x", "confidence": 0.8,
            "providerJob": {"provider": "runway", "model": "gemini_image3_pro", "prompt": prompt, "refs": refs,
                            "ratio": "1344:768", "outputs": 1}}


def test_a_redraw_sees_and_may_send_the_anchor_and_the_frame_before_and_takes_the_framing_from_the_words():
    refs = [{"sha256": CURRENT["sha256"], "name": "current", "role": "current"},
            {"sha256": TOM["asset"]["sha256"], "name": "tom_front", "role": "character"},
            {"sha256": asset(2)["sha256"], "name": "anchor", "role": "object"},
            {"sha256": asset(3)["sha256"], "name": "previous", "role": "object"}]
    prompt = ("A close-up of @tom_front at the bar, in the centre of the frame, his coat on the stool to his left. "
              "@anchor gives the light and colour only. Keep the setting, light and style of @current.")
    reply = edit_job(prompt, refs, reading="redraw", who="Tom sits at the bar in the centre; his coat is on the stool to his left.")
    reply["added"] = [{"name": "previous", "why": "the same moment at the bar"}]
    h, wire = redraw_harness(reply)
    job = post_edit(h, redraw_in(image=CURRENT, refs=[TOM], anchorFrame=asset(2), previousFrame=asset(3)))
    assert job["director"]["promptVersion"] == "director.v22", job["director"]
    (sent,) = h.providers["runway"].submits
    assert [r["name"] for r in sent["refs"]] == ["current", "tom_front", "anchor", "previous"]
    out = job["director"]["output"]
    assert out["frameEdit"]["camera"] == {"size": "close"}          # "close up" in the words, not left to Dex
    assert out["added"] == [{"name": "previous", "why": "the same moment at the bar"}]
    turn = wire.calls[0]["turns"][0]
    assert len(turn["images"]) == 3                                   # the frame, @anchor, @previous
    said = json.loads(turn["text"].split("<input>\n")[1].split("\n</input>")[0])["pictures"]
    assert [p["is"] for p in said][1:] == ["@anchor, shot 1's frame: its light and colour only",
                                          "@previous, the frame before: send it only when this shot follows on from it"]


def test_asking_for_the_camera_the_shot_has_is_no_error_under_v22():
    refs = [{"sha256": CURRENT["sha256"], "name": "current", "role": "current"},
            {"sha256": TOM["asset"]["sha256"], "name": "tom_front", "role": "character"}]
    reply = edit_job("make it a medium shot. Medium, eye level: @tom_front at the bar. The people, place and light of "
                     "@current, not its framing.", refs, reading="camera", camera={"size": "medium"})
    h, _ = redraw_harness(reply)
    inp = {"text": "make it a medium shot", "image": CURRENT, "aspect": {"w": 1344, "h": 756}, "shot": shot(), "refs": [TOM]}
    job = post_edit(h, inp)
    assert job["director"]["model"] != "passthrough" and job["director"]["output"]["frameEdit"] == {"reading": "camera", "runAs": "frame"}
    assert h.providers["runway"].ops == ["frame"]
    h2, _ = redraw_harness(reply, on=False)   # director.v21: as before, the answer goes and the words go as written
    assert post_edit(h2, inp)["director"]["model"] == "passthrough"


# ── frame cards ────────────────────────────────────────────────────────────────────────────────────

from cards import FRAME_SYSTEM, SYSTEM, Cards, card_key  # noqa: E402


class CardWire:
    api = "anthropic"

    def __init__(self):
        self.calls = []

    def send(self, **kw):
        self.calls.append(kw)
        frame = FRAME_SYSTEM in str(kw.get("system"))
        card = ("Tom at the bar, centre, back to camera\nThe bar half full, drinkers either side\nHis coat on the stool"
                "\nA TV above the bar shows a match\nMedium shot from the door") if frame else "A man in a dark coat\nFront view"
        return Reply(json.dumps({"card": card, "kind": "setting" if frame else "character"}), "ok", (900, 40))


def test_a_storyboard_frame_gets_a_frame_card_cached_apart_from_its_character_card():
    h = Harness()
    a = asset(5)
    h.blobs.put(f"in/{a['sha256']}", png(), "image/png")
    wire = CardWire()
    c = Cards(ModelPort(wire, "claude-haiku-4-5", timeout=5), h.blobs, "claude-haiku-4-5")
    frame = {"id": new_id("frame"), "role": "composition", "kind": "generated", "asset": a, "from": "this storyboard, shot 2's frame"}
    got = c.attach([frame], "job_a", frames=True)
    assert got.refs[0]["card"].count("\n") == 4 and got.cards[0]["kind"] == "setting"
    assert h.blobs.get_json(card_key(a["sha256"], frame=True))["frame"] is True
    assert h.blobs.get_json(card_key(a["sha256"])) is None
    again = c.attach([frame], "job_b", frames=True)
    assert again.cached == 1 and again.made == 0 and len(wire.calls) == 1
    plain = c.attach([frame], "job_c")                  # the flag off: a character card, as before
    assert plain.refs[0]["card"] == "A man in a dark coat\nFront view" and len(wire.calls) == 2
    assert SYSTEM in str(wire.calls[1].get("system"))


# ── the picture check, v2 ──────────────────────────────────────────────────────────────────────────

from contracts import Contracts  # noqa: E402
from picturecheck import PictureChecker, settle_storyboard  # noqa: E402

CHECK = "relay-api.schema.json#/$defs/Job/properties/check"


class CheckPort:
    timeout = 20.0

    def __init__(self, answer):
        self.answer, self.calls = answer, []

    def call(self, purpose, system, payload, schema, *, usage, **kw):
        self.calls.append({"system": system, "payload": payload, "schema": schema, **kw})
        usage.add(3000, 200)
        return self.answer


def pictures_store(*names) -> dict:
    return {f"{CDN}/{n}.png": png() for n in names}


def pic_at(name: str) -> dict:
    return {"sha256": "sha256:" + format(abs(hash(name)) % (16 ** 12), "x").rjust(64, "0"), "url": f"{CDN}/{name}.png",
            "mime": "image/png"}


def test_v2_sees_the_frame_before_after_the_picture_and_reads_the_staging():
    port = CheckPort({"verdict": "pass", "problems": [], "fixWords": ""})
    chk = {"picture": pic_at("frame"), "kind": "frame", "expect": "@tom_front at the bar.", "before": pic_at("before"),
           "staging": STAGING, "refs": [{**ref(1, "tom_front"), "asset": pic_at("tom")}]}
    PictureChecker(port, prompt_version="picture_check.v2").check({"jobId": "j", "input": {"check": chk}},
                                                                  pictures_store("frame", "before", "tom").__getitem__)
    (call,) = port.calls
    assert call["payload"]["before"] == 2 and call["payload"]["staging"] == STAGING
    assert call["payload"]["refs"][0]["picture"] == 3 and len(call["images"]) == 3
    assert "picture_check.v2" in call["system"] and "<!--" not in call["system"]
    port1 = CheckPort({"verdict": "pass", "problems": [], "fixWords": ""})   # v1 reads neither, as before
    PictureChecker(port1).check({"jobId": "j", "input": {"check": chk}}, pictures_store("frame", "before", "tom").__getitem__)
    assert "before" not in port1.calls[0]["payload"] and "staging" not in port1.calls[0]["payload"]
    assert len(port1.calls[0]["images"]) == 2


def storyboard_req(*names) -> dict:
    frames = [{"n": i, "picture": pic_at(n), "expect": f"frame {i}"} for i, n in enumerate(names, start=1)]
    return {"jobId": "j", "input": {"check": {"kind": "storyboard", "frames": frames, "script": "Tom sits at the bar.",
                                              "refs": [{**ref(1, "tom_front"), "asset": pic_at("tom")}]}}}


def test_a_storyboard_check_sees_every_frame_in_order_and_names_each_to_redraw():
    answer = {"verdict": "fix", "rationale": "the last room differs", "problems": [
        {"n": 3, "problem": "Frame 3 is a dining room, not the pub of shots 1 and 2.", "fixWords": "@tom_front at the bar of the same pub as shot 2."},
        {"n": 9, "problem": "No such frame.", "fixWords": "x"},
        {"n": 2, "problem": "@tom_front stands behind the bar; he is a customer.", "fixWords": ""}]}
    port = CheckPort(answer)
    out = PictureChecker(port, prompt_version="picture_check.v2").check(
        storyboard_req("one", "two", "three"), pictures_store("one", "two", "three", "tom").__getitem__)
    (call,) = port.calls
    assert [f["picture"] for f in call["payload"]["frames"]] == [1, 2, 3] and call["payload"]["refs"][0]["picture"] == 4
    assert call["payload"]["script"] == "Tom sits at the bar." and "picture" not in call["payload"]
    assert call["schema"]["properties"]["problems"]["items"]["required"] == ["n", "problem", "fixWords"]
    check = out["check"]
    assert [p["n"] for p in check["problems"]] == [2, 3] and check["verdict"] == "fix" and "fixWords" not in check
    assert check["problems"][0]["fixWords"].startswith("Make it again, correcting this:")
    assert not Contracts().errors(CHECK, check)


def test_a_storyboard_check_with_fewer_than_two_frames_seen_makes_no_call():
    port = CheckPort({"verdict": "pass", "problems": []})
    out = PictureChecker(port, prompt_version="picture_check.v2").check(storyboard_req("one", "gone"), pictures_store("one").__getitem__)
    assert out["check"] == {"verdict": "unverifiable", "problems": [], "by": "none"} and port.calls == []


def test_settling_a_storyboard_answer():
    assert settle_storyboard({"verdict": "pass", "problems": [{"n": 1, "problem": "x", "fixWords": "y"}]}, [1, 2])[0] == \
        {"verdict": "pass", "problems": [], "by": "claude"}
    out, said = settle_storyboard({"verdict": "fix", "problems": [{"n": 5, "problem": "x", "fixWords": "y"}]}, [1, 2])
    assert out == {"verdict": "unverifiable", "problems": [], "by": "claude"} and len(said) == 2
    out, _ = settle_storyboard({"verdict": "unverifiable", "problems": [], "reasons": ["Too dark to tell."]}, [1, 2])
    assert out == {"verdict": "unverifiable", "problems": ["Too dark to tell."], "by": "claude"}
    many = [{"n": n, "problem": "Wrong room. " * 40, "fixWords": "The same pub. " * 100} for n in range(1, 15)]
    out, _ = settle_storyboard({"verdict": "fix", "problems": many}, list(range(1, 15)))
    assert len(out["problems"]) == 12 and not Contracts().errors(CHECK, out)


def test_the_relay_runs_picture_check_v2_with_the_flag_on():
    h = flagged(True)
    job = post(h, h.as_person(), "frame", storyboard_check())
    assert job["director"]["promptVersion"] == "picture_check.v2"
    h = flagged(False)
    inp = {"check": {"picture": asset(5), "kind": "frame", "expect": "@tom_front at the bar.", "before": asset(3)}}
    job = post(h, h.as_person(), "frame", inp)
    assert job["director"]["promptVersion"] == "picture_check.v1"
    assert "before" not in h.store.get_job(job["jobId"])["_req"]["input"]["check"]


def test_picture_check_v2_reads_the_continuity_lessons():
    text = (PROMPTS / "picture_check.v2.md").read_text()
    for needle in ("`before`", "`staging`", "unnamed background people are right", "never behind it", "The camera:",
                   "## A storyboard", "`fixWords`, the words", "`reasons`", "Style, colour grade, composition and taste",
                   "Never answer `fix` when you cannot tell", "Nobody shown twice"):
        assert needle in text, needle
