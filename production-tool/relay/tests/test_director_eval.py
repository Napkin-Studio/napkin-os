"""The director comparison (features/director-v5.clan), replayed: no model call.

The recordings under eval/recorded/ come from `python -m eval.director_eval record`. A recording made
on a prompt that is no longer bundled replays under the oldest bundled one (director_eval.REPLAY).
"""

from __future__ import annotations

from pathlib import Path

import pytest

from director.director import (Director, DirectorError, _donors_are_objects,
                               _one_character_line, _tag_anchors, _views_are_one, _within_budget)
from eval.director_eval import load, table
from providers import load_sheets

PROMPTS = Path(__file__).resolve().parent.parent / "prompts"


def director(version: str) -> Director:
    return Director(None, PROMPTS, load_sheets(), prompt_version=version)


def test_the_prompt_sends_each_op_only_its_own_section():
    d = director("director.v18")
    frame, view = d.system_for("frame"), d.system_for("view")
    assert "## frame" in frame and "## view" not in frame
    assert "## view" in view and "## frame" not in view
    assert len(frame.split()) < len(d.system.split()) / 1.5


def test_a_shot_list_runs_on_its_own_section():
    text = director("director.v18").system_for("shot_list")
    assert "## shot_list" in text and "plannedShot" not in text and "`beats`" in text and "## frame" not in text


def ref(name, role):
    return {"sha256": "sha256:" + "0" * 64, "name": name, "role": role}


def test_a_picture_the_words_take_one_thing_from_is_an_object():
    for text in ("make it wear the tshirt like @handyman_front", "give it @handyman_front's shirt", "the dress of @handyman_front"):
        job = {"refs": [ref("in_1", "character"), ref("handyman_front", "character")]}
        _donors_are_objects(job, {"text": text})
        assert [r["role"] for r in job["refs"]] == ["character", "object"], text


def test_a_person_something_is_beside_stays_a_person():
    # The Producer's live test (2026-12-11): "at @maeve_front's feet" sent Maeve as an object (subject: object).
    for text in ("Biscuit curls up at @maeve_front's feet by the stove", "@biscuit_front sits by @maeve_front's side",
                 "the dog rests its head on @maeve_front's knees"):
        job = {"refs": [ref("biscuit_front", "character"), ref("maeve_front", "character")]}
        _donors_are_objects(job, {"text": text})
        assert [r["role"] for r in job["refs"]] == ["character", "character"], text
    # Something taken from her is still taken: her cardigan makes her picture the cardigan's.
    job = {"refs": [ref("biscuit_front", "character"), ref("maeve_front", "character")]}
    _donors_are_objects(job, {"text": "@biscuit_front in @maeve_front's cardigan"})
    assert [r["role"] for r in job["refs"]] == ["character", "object"]


def test_a_donor_alone_stays_the_character():
    job = {"refs": [ref("handyman_front", "character")]}
    _donors_are_objects(job, {"text": "like @handyman_front but smiling"})
    assert job["refs"][0]["role"] == "character"


def test_the_directors_additions_have_a_budget_but_the_words_do_not():
    words = "x" * 2000
    _within_budget({"prompt": words + "y" * 300}, "generate", {"text": words})
    with pytest.raises(DirectorError, match="added"):
        _within_budget({"prompt": "y" * 400}, "generate", {"text": ""})


def test_the_anchor_and_previous_frames_are_named_by_their_tags_when_sent():
    job = {"prompt": "Keep the setting, light and style of anchor. Continue from previous. The previous shot was wide.",
           "refs": [ref("anchor", "object"), ref("previous", "object")]}
    _tag_anchors(job)
    assert job["prompt"] == "Keep the setting, light and style of @anchor. Continue from @previous. The previous shot was wide."
    alone = {"prompt": "Continue from previous.", "refs": [ref("hero_front", "character")]}
    _tag_anchors(alone)
    assert alone["prompt"] == "Continue from previous."  # not sent: left as words


def test_one_line_names_every_picture_of_the_character():
    job = {"prompt": "A sofa. The character is @a_front, exactly as in that picture. The character is @a_side, exactly as in that picture. "
                     "The character is @a_back, exactly as in that picture. Full-bleed."}
    _one_character_line(job)
    assert job["prompt"] == "A sofa. The character is @a_front, @a_side and @a_back, exactly as in those pictures. Full-bleed."


def _sha(c: str) -> str:
    return "sha256:" + c * 64


def test_views_of_one_character_are_said_as_one_character():
    # 2026-11-04: @bolt's four views, listed as four characters, came back as four robots.
    views = [("bolt_front", "1"), ("bolt_three-quarter", "2"), ("bolt_side", "3"), ("bolt_back", "4")]
    payload = {"refs": [{"name": n, "role": "character", "asset": {"sha256": _sha(c)}} for n, c in views]}
    wire = ["bolt_front", "bolt_three_quart", "bolt_side", "bolt_back"]
    job = {"prompt": "A workshop. The character is @bolt_front, @bolt_three_quart, @bolt_side and @bolt_back, exactly as in those pictures. Full-bleed.",
           "refs": [{"name": w, "sha256": _sha(c), "role": "character"} for w, (_, c) in zip(wire, views)]}
    _views_are_one(job, "frame", payload)
    assert "views of one single character" in job["prompt"] and "exactly one of it" in job["prompt"]
    assert job["prompt"].startswith("A workshop. The character is the one in @bolt_front, @bolt_three_quart, @bolt_side and @bolt_back")
    assert job["prompt"].endswith("Full-bleed.")


def test_two_different_characters_stay_two():
    payload = {"refs": [{"name": "bolt_front", "asset": {"sha256": _sha("1")}}, {"name": "maya_front", "asset": {"sha256": _sha("2")}}]}
    job = {"prompt": "The character is @bolt_front and @maya_front, exactly as in those pictures.",
           "refs": [{"name": "bolt_front", "sha256": _sha("1"), "role": "character"}, {"name": "maya_front", "sha256": _sha("2"), "role": "character"}]}
    before = job["prompt"]
    _views_are_one(job, "frame", payload)
    assert job["prompt"] == before


def test_views_said_elsewhere_get_the_line_added():
    payload = {"refs": [{"name": "bolt_front", "asset": {"sha256": _sha("1")}}, {"name": "bolt_side", "asset": {"sha256": _sha("2")}}]}
    job = {"prompt": "@bolt_front rolls out of the door.",
           "refs": [{"name": "bolt_front", "sha256": _sha("1"), "role": "character"}, {"name": "bolt_side", "sha256": _sha("2"), "role": "character"}]}
    _views_are_one(job, "clip", payload)
    assert job["prompt"] == "@bolt_front rolls out of the door. @bolt_front and @bolt_side are views of one single character from different sides: show exactly one of it, never copies."


# ── Change this frame (features/frame-change-edit.clan) ──────────────────────────────────────

FRAME_CASES = [c for c in load()["cases"] if c["op"] == "frame_edit" and c["since"] == "director.v7"]
REDRAW = next(c for c in load()["cases"] if c["id"] == "fe_redraw_product_insert")
FRAME_CHECKS = ("reading", "camera", "ask", "no_continuity", "words_first")


def test_there_are_at_least_ten_frame_edit_cases_on_clean_stills():
    from eval.director_eval import FRAMES
    data = load()
    assert len(FRAME_CASES) >= 10
    ids = {c["id"] for c in FRAME_CASES}
    for name in ("fe_overhead_aerial", "fe_low_angle", "fe_close_hands", "fe_dutch", "fe_wide_establishing", "fe_scarf_red",
                 "fe_remove_bottle", "fe_add_rain", "fe_bigger", "fe_push_in", "fe_overhead_masked"):
        assert name in ids, name
    for c in FRAME_CASES:
        assert c["since"] == "director.v7" and (FRAMES / data["frames"][c["input"]["image"]]).exists()
    assert "make_frames.py" in (FRAMES / "SOURCES.md").read_text()


def test_dex_sees_one_picture_for_a_frame_edit_case():
    from eval.director_eval import frame_images
    (image,) = frame_images(FRAME_CASES[0], load())
    assert image["media_type"] == "image/jpeg"
    assert frame_images(load()["cases"][0], load()) is None  # other ops: none


def test_the_scorer_holds_a_frame_edit_answer_to_its_case():
    from eval.director_eval import score
    case = next(c for c in FRAME_CASES if c["id"] == "fe_overhead_aerial")
    words = case["input"]["text"]
    good = {"op": "frame_edit", "question": None,
            "frameEdit": {"reading": "camera", "runAs": "frame", "camera": {"angle": "overhead", "size": "wide"}},
            "providerJob": {"prompt": f"{words}. Seen from directly above. The people, place and light of @current, not its framing.",
                            "refs": [{"name": "current", "role": "current", "sha256": "x"}]}}
    assert all(score(case, good).values())
    old_framing = {**good, "providerJob": {**good["providerJob"], "prompt": f"Keep the framing of the anchor frame. {words}"}}
    got = score(case, old_framing)
    assert not got["no_continuity"] and not got["words_first"]
    assert not score(case, {**good, "frameEdit": {"reading": "local", "runAs": "frame"}})["reading"]
    ask_case = next(c for c in FRAME_CASES if c["id"] == "fe_bigger")
    asked = {"op": "frame_edit", "question": {"kind": "ambiguity", "text": "Bigger how?", "allow_text": False,
                                             "options": [{"id": "camera", "value": "camera"}, {"id": "local", "value": "local"}]}}
    assert all(score(ask_case, asked).values())
    nudged = {"op": "frame_edit", "question": {**asked["question"], "kind": "nudge", "recommended_option_id": "camera"}}
    assert not score(ask_case, nudged)["ask"]


def test_the_passthrough_on_the_frame_edit_cases_never_sees_a_picture_and_keeps_the_words_first():
    ids = {c["id"] for c in FRAME_CASES}
    rows = {k: v for k, v in table(load(), ["passthrough"])["passthrough"].items() if k in ids}
    assert len(rows) == len(FRAME_CASES)
    assert all(r["valid"] and r["words_first"] and r["no_continuity"] and r["ask"] for r in rows.values())
    # The lexicon reads every case but the one with no camera word ("go in close on her hands").
    assert [cid for cid, r in rows.items() if not r["reading"]] == ["fe_close_hands"]


V7 = Path(__file__).resolve().parent.parent / "eval" / "recorded" / "director.v7"


@pytest.mark.skipif(not V7.is_dir(), reason="director.v7 is not recorded yet: scripts/model-local run "
                    "uv run python -m eval.director_eval record director.v7 (features/frame-change-edit.clan next_step)")
def test_every_frame_edit_case_passes_on_recorded_director_v7_replies():
    rows = table(load(), ["director.v7"])["director.v7"]
    assert set(rows) >= {c["id"] for c in FRAME_CASES}, "record every frame_edit case"
    failed = {cid: [k for k in ("valid", *FRAME_CHECKS) if not r.get(k)] for cid, r in rows.items()
              if cid.startswith("fe_") and not all(r.get(k) for k in ("valid", *FRAME_CHECKS))}
    assert not failed, failed


PATCH_CASES = [c for c in load()["cases"] if c["op"] == "clip_patch"]


def test_the_clip_patch_cases_cover_fixes_asks_and_an_answer():
    from eval.director_eval import FRAMES
    routes = [c["expect"]["route"] for c in PATCH_CASES]
    assert routes.count("fix") >= 3 and routes.count("ask") >= 2
    assert any(c["input"].get("answer") for c in PATCH_CASES)
    data = load()
    assert all(c["since"] == "director.v7" and (FRAMES / data["frames"][c["frame"]]).exists() for c in PATCH_CASES)


@pytest.mark.skipif(not V7.is_dir(), reason="director.v7 is not recorded yet")
def test_every_clip_patch_case_passes_on_recorded_director_v7_replies():
    rows = table(load(), ["director.v7"])["director.v7"]
    assert set(rows) >= {c["id"] for c in PATCH_CASES}, "record every clip_patch case"
    failing = {cid: r for cid, r in rows.items() if cid in {c["id"] for c in PATCH_CASES} and not all(r.values())}
    assert not failing, failing


def test_v8_keeps_every_ref_the_shot_names_and_says_why_it_adds_one():
    """The owner's case (2026-10-15, features/canvas-nodes.clan), recorded live on director.v8: the shot says
    @samurai, so its four views go; the hall picture goes only as an addition with a reason."""
    rows = table(load(), ["director.v8"])["director.v8"]
    assert all(rows["frame_samurai_keeps_refs"].values()), rows["frame_samurai_keeps_refs"]


def test_a_reply_that_swaps_samurai_for_one_view_fails_the_eval():
    import json as _json

    from eval.director_eval import Replay, answer, recorded, score
    data = load()
    case = next(c for c in data["cases"] if c["id"] == "frame_samurai_keeps_refs")
    reply = _json.loads(recorded("director.v8", case["id"])["reply"])
    job = reply["providerJob"]
    # What the frames of 2026-10-15 did: one view per shot, the rest left out, nothing said.
    job["refs"] = [r for r in job["refs"] if r["name"] == "samurai_side"]
    job["prompt"] = "A wide shot. @samurai_side sweeps the hall in one clean arc. Dust lifts and vanishes out the door."
    reply.pop("added", None)
    out = answer(case, data, "director.v18", Replay(_json.dumps(reply)))
    assert out == {"error": out.get("error")} and "left out" in out["error"]  # the relay refuses it
    assert score(case, out) == {"valid": False}


def test_the_v9_cases_hold_the_passthrough_to_each_models_pictures():
    """Clips that carry characters (features/runway-video-models.clan): with no model, the passthrough
    sends exactly the pictures each case's model carries, so the relay's fallback keeps the baby. The one
    model that cannot carry a character without a frame (Veo) refuses instead of sending it as words (the
    owner's @on ad came out a generic person, 2026-11): the web makes a storyboard frame first."""
    data = load()
    v9 = {c["id"] for c in data["cases"] if c.get("since") == "director.v9" and c["op"] != "shot_list"}
    assert v9 == {"clip_hailuo_refs_no_frame", "clip_omni_refs_no_frame", "clip_kling_o3_frame_refs",
                  "clip_veo_no_frame_words", "clip_edit_kling_adds_hat"}
    rows = table(data, ["passthrough"])["passthrough"]
    refuse = {c["id"] for c in data["cases"] if c.get("expect_refuse")}
    assert refuse == {"clip_veo_no_frame_words"}
    for cid in v9 - refuse:
        assert rows[cid]["valid"] and rows[cid]["exact_refs"], (cid, rows[cid])
        assert rows[cid].get("frame", True), (cid, rows[cid])
    for cid in refuse:
        assert rows[cid]["valid"] is False, (cid, rows[cid])


def test_a_v9_answer_that_sends_the_wrong_pictures_scores_so():
    from eval.director_eval import score
    case = next(c for c in load()["cases"] if c["id"] == "clip_hailuo_refs_no_frame")
    words_only = {"providerJob": {"prompt": "A baby grabs cereal in a kitchen.", "refs": []}}
    assert score(case, words_only)["exact_refs"] is False
    kept = {"providerJob": {"prompt": "@baby_front grabs cereal in a kitchen.",
                            "refs": [{"name": "baby_front", "role": "character"}, {"name": "baby_side", "role": "character"}]}}
    assert score(case, kept)["exact_refs"] is True and score(case, kept)["frame"] is True


# ── Free prose to shots (features/script-freeform.clan, owner 2026-11-16) ──
# A script written freely (prose and bullets, no scene heading, no screenplay element) is planned from its
# words as they are. Offline: the passthrough's plan, and hand-written replies (fixtures here, not
# recordings) through director.v9's checks; the live recording waits for the owner's say.

import re  # noqa: E402

from eval.director_eval import Replay, answer, job_input, score  # noqa: E402

FREE = next(c for c in load()["cases"] if c["id"] == "shot_list_free_prose")


def _plan(*actions, seconds=None, question=None, heading=None):
    seconds = seconds or [30 / len(actions)] * len(actions)
    shots = [{"kind": "shot", "duration_s": s, "camera": {"size": "medium"}, "action": a, "refs": [],
              **({"scene_heading": heading} if heading and i == 0 else {})} for i, (a, s) in enumerate(zip(actions, seconds))]
    out = {"op": "shot_list", "question": question, "rationale": "fixture", "confidence": 0.8}
    if question is None:
        out["shots"] = shots
    return __import__("json").dumps(out)


GOOD = ("A woman in a red raincoat steps off a green tram into heavy rain and opens a small yellow umbrella.",
        "She walks past a bakery window, warm light, and glances in at the bread.",
        "A whimper under the bridge railing: a soaked puppy, shivering.",
        "She kneels and holds the umbrella over the puppy, not over herself.",
        "She carries the puppy across the old stone bridge as the rain stops and the sky turns gold.",
        "On screen: Someone's always looking out for you.")


def test_the_free_prose_case_has_no_heading_and_no_screenplay_element():
    lines = [x.strip() for x in FREE["input"]["script"].split("\n") if x.strip()]
    assert FREE["op"] == "shot_list" and FREE["since"] == "director.v9" and "provider" not in FREE
    assert not any(re.match(r"^(INT|EXT|EST|I/E)[. ]", x, re.I) for x in lines)
    assert not any(x.isupper() for x in lines)  # no CHARACTER cue
    assert any(x.startswith("- ") for x in lines)  # bullets, as written


def test_the_passthrough_plans_free_prose_from_its_words():
    checks = score(FREE, answer(FREE, load(), "passthrough"))
    assert all(checks.values()), checks


def test_a_plan_that_reads_the_words_as_they_are_passes_the_checks_and_the_eval():
    out = answer(FREE, load(), "director.v18", Replay(_plan(*GOOD)))
    assert "error" not in out, out
    checks = score(FREE, out)
    assert set(checks) == {"valid", "plans", "count", "length", "words", "order", "no_headings"}
    assert all(checks.values()), checks


def test_the_eval_fails_a_plan_that_invents_a_heading_drops_words_reorders_or_asks():
    data = load()
    assert not score(FREE, answer(FREE, data, "director.v18", Replay(_plan(*GOOD, heading="EXT. CITY STREET - DUSK"))))["no_headings"]
    assert not score(FREE, answer(FREE, data, "director.v18", Replay(_plan(*GOOD[:-1]))))["words"]
    assert not score(FREE, answer(FREE, data, "director.v18", Replay(_plan(*reversed(GOOD)))))["order"]
    question = {"id": "q_01HZY3V9Q8W3N5R2T6Y7U8I9O0", "kind": "ambiguity", "text": "Which street?", "options": [
        {"id": "a", "label": "One street", "value": "one"}, {"id": "b", "label": "Two streets", "value": "two"}], "allow_text": False}
    asked = score(FREE, answer(FREE, data, "director.v18", Replay(_plan(*GOOD, question=question))))
    assert asked.get("valid") is False or not asked["plans"]


# ── A redraw with no people places its objects (director.v14, features/frame-edit-or-redraw.clan, 2026-11-18) ──

PLACED = ("An insert, eye level, static. In the centre of the kitchen table, a tall frosted-glass Lumen bottle stands where "
          "the green bottle was. To the left of the bottle, a white bowl of yellow lemons sits on the table. "
          "The place and the light stay as they are. Keep the setting, light and style of @current. "
          "Full-bleed cinematic image; no text, captions, borders or panels.")
PLACED_WHO = "The frosted Lumen bottle stands in the centre of the table; the bowl of lemons sits to the left of it."


def _redraw(prompt: str = PLACED, who: str | None = PLACED_WHO) -> str:
    edit = {"reading": "redraw", "runAs": "frame", **({"who": who} if who is not None else {})}
    return __import__("json").dumps({
        "op": "frame_edit", "question": None, "frameEdit": edit, "rationale": "fixture", "confidence": 0.9,
        "providerJob": {"provider": "runway", "model": "gemini_image3_pro", "prompt": prompt, "ratio": "1344:768",
                        "refs": [{"sha256": job_input(REDRAW, load())["image"]["sha256"], "name": "current", "role": "current"}]}})


def test_the_redraw_case_is_a_product_insert_with_no_people_on_a_clean_still():
    from eval.director_eval import FRAMES
    inp = REDRAW["input"]
    assert REDRAW["since"] == "director.v14" and inp["mode"] == "redraw" and inp["shot"]["camera"]["size"] == "insert"
    assert not inp["refs"] and not inp["shot"]["refs"] and "castFrame" not in inp
    assert (FRAMES / load()["frames"][inp["image"]]).exists()


def test_a_redraw_that_places_each_object_passes_the_checks_and_the_eval():
    out = answer(REDRAW, load(), "director.v18", Replay(_redraw()))
    assert "error" not in out, out
    checks = score(REDRAW, out)
    assert set(checks) == {"valid", "reading", "camera", "ask", "no_continuity", "length", "places", "who", "no_people"}
    assert all(checks.values()), checks


def test_the_eval_fails_a_redraw_that_leaves_an_object_unplaced_or_brings_people():
    data = load()
    unplaced = PLACED.replace("To the left of the bottle, a white bowl of yellow lemons sits on the table.",
                              "A white bowl of yellow lemons sits on the table too.")
    got = score(REDRAW, answer(REDRAW, data, "director.v18", Replay(_redraw(unplaced))))
    assert got["valid"] and not got["places"]
    vague = score(REDRAW, answer(REDRAW, data, "director.v18", Replay(_redraw(who="A bottle and some lemons."))))
    assert vague["valid"] and not vague["who"]
    person = PLACED.replace("The place and the light", "A woman's hand reaches in from the right. The place and the light")
    assert not score(REDRAW, answer(REDRAW, data, "director.v18", Replay(_redraw(person))))["no_people"]
    nobody = PLACED.replace("The place and the light", "No one is in the frame. The place and the light")
    assert score(REDRAW, answer(REDRAW, data, "director.v18", Replay(_redraw(nobody))))["no_people"]


# ── director.v19: the Claude layer (features/claude-layer.clan) ──────────────
import json as _json  # noqa: E402

V19 = {c["id"]: c for c in load()["cases"] if c.get("since") == "director.v19"}


def test_v19_is_bundled_and_its_sections_split():
    d = director("director.v19")
    for op in ("generate", "frame", "region_edit", "clip", "clip_edit", "frame_edit", "clip_patch", "view"):
        text = d.system_for(op)
        assert f"## {op}" in text and "## What you see" in text and "## Writing for the model" in text, op
    plan = d.system_for("shot_list")
    assert "clipModel.maxShotS" in plan and "`continuity`" in plan and "## frame" not in plan
    assert "Jude" not in d.system and "An `imagery` item" in d.system and "`brief.route`" in d.system
    assert "absolute terms" in d.system_for("region_edit") and "never re-describe the still" in d.system_for("clip")
    assert "Review flag" in d.system and "Size plan" in d.system
    assert "<!-- role-lines -->" not in d.system and "<!-- camera-words -->" not in d.system


def test_the_v19_cases_are_fixtures_unrecorded_and_said_so():
    from eval.director_eval import unrecorded
    assert set(V19) == {"v19_region_fill_overlay", "v19_clip_first_frame", "v19_frame_continuity", "v19_shot_list_clip_max",
                        "v19_shot_list_continuity", "v19_auto_image", "v19_auto_video"}
    assert set(V19) <= set(unrecorded(load()))
    assert not any(cid in rows for rows in table(load(), ["director.v19"]).values() for cid in V19)


def test_a_v19_fill_sees_its_picture_tinted_and_a_finished_answer_passes():
    case = V19["v19_region_fill_overlay"]
    from eval.director_eval import seen
    images, labels = seen(case, load())
    assert len(images) == 1 and labels[0]["is"].endswith("tinted blue")
    inp = job_input(case, load())
    reply = {"op": "region_edit", "providerJob": {
        "provider": "runway", "model": "ideogram_4_5", "prompt": "A tall glass of fresh orange juice on the table, catching the window light.",
        "refs": [{"sha256": inp["image"]["sha256"], "name": "current", "role": "current"}], "mask": inp["mask"]["sha256"],
        "region": inp["region"], "outputs": 1}, "question": None, "rationale": "A masked fill.", "confidence": 0.8}
    checks = score(case, answer(case, load(), "director.v19", Replay(_json.dumps(reply))))
    assert checks["valid"] and checks["absolute"] and checks["words"], checks
    told = dict(reply, providerJob={**reply["providerJob"], "prompt": "Make the tinted blue area a glass of orange juice."})
    assert not score(case, answer(case, load(), "director.v19", Replay(_json.dumps(told))))["absolute"]


def test_a_v19_auto_case_scores_the_pick_and_its_reason():
    case = V19["v19_auto_image"]
    reply = {"op": "generate", "providerJob": {"provider": "runway", "model": "gemini_image3_pro",
                                               "prompt": case["input"]["text"], "refs": [], "ratio": "896:1152", "outputs": 1},
             "question": None, "rationale": "Picked Gemini 3 Pro: its type is cleaner.", "confidence": 0.8}
    checks = score(case, answer(case, load(), "director.v19", Replay(_json.dumps(reply))))
    assert checks["auto_pick"] and checks["picked_said"], checks


# ── director.v20: each job reads enough of what is linked (features/pt-context-budgets.clan) ──────────────
V20 = {c["id"]: c for c in load()["cases"] if c.get("since") == "director.v20" and c["id"].startswith("v20_")}


def test_v20_is_bundled_and_says_linked_notes_are_direction_and_copy_stays_off_pictures():
    d = director("director.v20")
    assert "## On-screen copy" in d.system and "`Linked note`" in d.system
    for op in ("generate", "frame", "clip"):
        text = d.system_for(op, {"context": [{"kind": "note", "title": "Linked note", "text": "x"}]})
        assert "never words to copy" in text and "## On-screen copy" in text, op
    assert "copying them is adding" in d.system


def test_the_v20_cases_cover_copy_documents_and_bans():
    assert set(V20) == {"v20_ref_generate_no_copy", "v20_frame_no_copy", "v20_clip_doc_used", "v20_frame_keeps_bans"}
    assert all(c["no_onscreen_copy"] for c in (V20["v20_ref_generate_no_copy"], V20["v20_frame_no_copy"]))
    assert V20["v20_clip_doc_used"]["doc_used"] and V20["v20_clip_doc_used"]["no_doc_quote"]
    assert V20["v20_frame_keeps_bans"]["keeps_bans"]


def _v20_reply(case: dict, prompt: str) -> str:
    job = {"provider": "runway", "model": case.get("model") or "gemini_image3.1_flash", "prompt": prompt, "refs": [], "outputs": 1}
    if case["op"] == "clip":
        job.update(durationS=6, ratio="1280:720", audio=False)
    else:
        job["ratio"] = "1344:768" if case["input"]["ratio"] == "16:9" else "896:1152"
    reply = {"op": case["op"], "providerJob": job, "question": None, "confidence": 0.8,
             "rationale": "Picked Gemini 3 Pro: clean likeness." if case.get("auto") else "As the shot says."}
    if case.get("auto"):
        job["model"] = "gemini_image3_pro"
    return _json.dumps(reply)


def test_a_v20_picture_with_no_copy_passes_and_one_that_paints_the_end_line_fails():
    case = V20["v20_ref_generate_no_copy"]
    clean = case["input"]["text"] + " An old fisherman in a wool jumper. No other brands, logos or readable trademarks."
    checks = score(case, answer(case, load(), "director.v20", Replay(_v20_reply(case, clean))))
    assert checks["valid"] and checks["no_onscreen_copy"] and checks["words"], checks
    painted = case["input"]["text"] + " Kilbeg Tea, 'Stay a while'. End line: Stay a while."
    assert not score(case, answer(case, load(), "director.v20", Replay(_v20_reply(case, painted))))["no_onscreen_copy"]


def test_a_v20_clip_that_uses_the_document_in_its_own_words_passes_and_a_quote_fails():
    case = V20["v20_clip_doc_used"]
    own = ("Maeve, at the kitchen table by the window, pours strong tea from a brown teapot and adds milk; the terrier waits "
           "at her feet. The camera pushes in slowly. No text, captions, subtitles or speech bubbles.")
    checks = score(case, answer(case, load(), "director.v20", Replay(_v20_reply(case, own))))
    assert checks["valid"] and checks["doc_used"] and checks["no_doc_quote"], checks
    quoted = own.replace("pours strong tea from a brown teapot", "pours tea brewed in a brown clay teapot and poured strong")
    assert not score(case, answer(case, load(), "director.v20", Replay(_v20_reply(case, quoted))))["no_doc_quote"]


def test_a_v20_frame_keeps_the_bans_said_as_bans_and_fails_one_shown():
    case = V20["v20_frame_keeps_bans"]
    kept = ("A customer orders tea at the café counter in natural window light, ceramic cups on worn wood, no phones on the "
            "counter. Full-bleed cinematic image; no text, captions, borders or panels.")
    checks = score(case, answer(case, load(), "director.v20", Replay(_v20_reply(case, kept))))
    assert checks["valid"] and checks["keeps_bans"] and checks["words"], checks
    shown = kept.replace("ceramic cups", "plastic cups")
    assert not score(case, answer(case, load(), "director.v20", Replay(_v20_reply(case, shown))))["keeps_bans"]


def test_dex_sees_the_v20_cases_without_their_copy():
    """What the eval sends Dex is what the relay sends: the brief and the note's end line are gone from a frame's input."""
    from eval.director_eval import Recording  # noqa: F401  (the record path uses the same answer())
    seen_inputs = []

    class Spy(Replay):
        def send(self, **kw):
            seen_inputs.append(kw)
            return super().send(**kw)
    for cid in ("v20_ref_generate_no_copy", "v20_frame_no_copy"):
        case = V20[cid]
        answer(case, load(), "director.v20", Spy(_v20_reply(case, case["input"].get("text") or "A wide shot.")))
        said = _json.dumps(seen_inputs[-1], ensure_ascii=False)
        assert "Stay a while" not in said and "End line" not in said and "Linked note" in said, cid


def test_the_v20_recordings_keep_copy_out_use_the_document_and_hold_the_bans():
    """Recorded once on the owner's say (2026-12-11, Opus 5.5, four calls, about $0.36). Every v20 check passes on the
    replies; the keeps_bans frame's eval `length` (514 added) counts the relay's own closing lines, which the relay's
    ADD_BUDGET leaves out (412 of the frame's 500), so the job was made as Dex wrote it."""
    rows = {k: v for k, v in table(load(), ["director.v20"])["director.v20"].items() if k in V20}
    assert set(rows) == set(V20)
    for cid, checks in rows.items():
        failed = {k for k, ok in checks.items() if not ok}
        assert failed <= ({"length"} if cid == "v20_frame_keeps_bans" else set()), (cid, failed)
    assert all(rows[c]["no_onscreen_copy"] for c in ("v20_ref_generate_no_copy", "v20_frame_no_copy"))
    assert rows["v20_clip_doc_used"]["doc_used"] and rows["v20_clip_doc_used"]["no_doc_quote"]
    assert rows["v20_frame_keeps_bans"]["keeps_bans"]


# ── An exact number of shots (features/pt-step-controls.clan, since director.v20) ──────────────
# Offline: the passthrough, hand-written replies through director.v20's checks, and the refused case, which is scored
# with no recording (the call never happens). The live recording waits for the owner's say.

COUNT = {c["id"]: c for c in load()["cases"] if c.get("since") == "director.v20" and not c["id"].startswith("v20_")}
KILBEG = ("Soft gold light spills over a calm sea and a white lighthouse on the headland.",
          "An old kettle hums on the stove; Maeve pours two mugs of tea.",
          "Biscuit the dog trots to the window, tail going.",
          "Maeve settles into her chair with her mug and smiles.")


def test_the_count_cases_are_the_five_the_design_names_and_said_so():
    from eval.director_eval import unrecorded
    assert set(COUNT) == {"count_exact_6_at_30", "count_exact_8_at_30", "count_8_at_6_refused", "script_moments_only", "coverage_added"}
    assert not set(COUNT) & set(unrecorded(load()))
    assert "shotCount" in director("director.v20").system_for("shot_list") and "addShots" in director("director.v20").system_for("shot_list")


def test_the_refused_count_is_refused_before_the_call_by_dex_and_the_passthrough():
    rows = table(load(), ["passthrough", "director.v20"])
    assert rows["director.v20"]["count_8_at_6_refused"] == {"refused": True}
    assert rows["passthrough"]["count_8_at_6_refused"] == {"refused": True}


def test_the_passthrough_plans_each_count_exactly():
    rows = table(load(), ["passthrough"])["passthrough"]
    for cid in ("count_exact_6_at_30", "count_exact_8_at_30"):
        assert rows[cid]["exact_count"] and rows[cid]["length"], (cid, rows[cid])


def test_a_plan_with_the_count_asked_passes_and_one_with_another_count_is_refused():
    case = COUNT["count_exact_8_at_30"]
    moments = [KILBEG[0], "A wide of the lighthouse as the sea glows.", KILBEG[1], "A close on the tea pouring into the mugs.",
               KILBEG[2], "The dog's tail going at the window.", KILBEG[3], "A close on Maeve's smile over her mug."]
    out = answer(case, load(), "director.v20", Replay(_plan(*moments, seconds=[3.75] * 8)))
    checks = score(case, out)
    assert set(checks) >= {"exact_count", "no_added_shots", "length", "max_shot"}
    assert all(checks.values()), checks
    short = answer(case, load(), "director.v20", Replay(_plan(*moments[:7], seconds=[30 / 7] * 7)))
    assert "The Producer planned 7 shots, not the 8 asked for" in short["error"]


def test_the_eval_fails_a_shot_the_script_does_not_write_when_add_shots_is_false():
    case = COUNT["script_moments_only"]
    clean = score(case, answer(case, load(), "director.v20", Replay(_plan(*KILBEG, seconds=[5] * 4))))
    assert all(clean.values()), clean
    added = KILBEG[:3] + ("A fishing boat sails past the harbour wall.",)
    assert not score(case, answer(case, load(), "director.v20", Replay(_plan(*added, seconds=[5] * 4))))["no_added_shots"]


def test_coverage_counts_only_when_more_shots_than_the_scripts_moments():
    case = COUNT["coverage_added"]
    two = ("A fisherman hauls an empty net onto his boat at dawn.", "He pours tea from a flask and laughs at the gulls.")
    assert not score(case, answer(case, load(), "director.v20", Replay(_plan(*two, seconds=[15, 15]))))["coverage_added"]
    more = two + ("A close on the gulls wheeling over the wet deck.",)
    assert score(case, answer(case, load(), "director.v20", Replay(_plan(*more, seconds=[10, 10, 10]))))["coverage_added"]


# ── director.v21: Claude picks what each job is sent (features/pt-claude-picks.clan) ──────────────

V21 = {c["id"]: c for c in load()["cases"] if c.get("since") == "director.v21"}


def test_the_v21_picks_cases_are_the_five_and_offer_past_14():
    assert set(V21) == {"picks_back_view", "picks_dog_closeup", "picks_film_frames", "picks_nothing_useful", "picks_room"}
    assert len(V21["picks_film_frames"]["input"]["offered"]) == 30  # past the old 14


def test_the_v21_recordings_pick_what_each_shot_needs():
    """Recorded once on the owner's say (2026-12-11, Opus 5.5, five calls): 60 of 60 checks. The back shot adds
    maeve_back (and the pier its words name), the dog's close-up none of Maeve's pictures, the kitchen shot a scene-2 Film
    frame, the empty harbour nothing, and four people from behind one back view in the one character slot left."""
    rows = table(load(), ["director.v21"])["director.v21"]
    assert set(rows) >= set(V21)
    for cid in V21:
        assert all(rows[cid].values()), (cid, rows[cid])


def test_the_fixed_rule_passes_every_picks_case_but_the_film_frames_offline():
    """The passthrough row (no model, no recording): the back view for a back shot, nothing of Maeve for the dog."""
    rows = table(load(), ["passthrough"])["passthrough"]
    for cid in V21:
        want = cid != "picks_film_frames"
        assert all(rows[cid].values()) is want, (cid, rows[cid])


def _picks_reply(case: dict, add: list[tuple[str, str]], prompt: str = "") -> str:
    inp = job_input(case, load())
    by_tag = {r["tag"]: r for r in [*inp["refs"], *inp["offered"]]}
    refs = [{"sha256": r["asset"]["sha256"], "name": r["tag"], "role": "character" if r["role"] == "character" else "object"}
            for r in inp["refs"]]
    refs += [{"sha256": by_tag[t]["asset"]["sha256"], "name": t, "role": "character" if by_tag[t]["role"] == "character" else "object"}
             for t, _ in add]
    reply = {"op": "frame", "providerJob": {"provider": "runway", "model": "gemini_image3_pro",
                                            "prompt": prompt or case["input"]["shot"]["action"].replace("@", "the "),
                                            "refs": refs, "ratio": "1344:768", "outputs": 1},
             "question": None, "rationale": "r", "confidence": 0.8}
    if add:
        reply["added"] = [{"name": t, "why": w} for t, w in add]
    return _json.dumps(reply)


def test_a_v21_back_shot_that_adds_the_back_view_passes_and_one_that_adds_the_side_fails():
    case = V21["picks_back_view"]
    good = score(case, answer(case, load(), "director.v21", Replay(_picks_reply(case, [("maeve_back", "the shot is from behind")]))))
    assert all(good.values()), good
    bad = score(case, answer(case, load(), "director.v21", Replay(_picks_reply(case, [("maeve_back", "from behind"), ("maeve_side", "more of her")]))))
    assert not bad["picks_expected"] and not bad["no_duplicate_view"]
    silent = _json.loads(_picks_reply(case, [("maeve_back", "x y z")]))
    silent.pop("added")  # sent without a reason: the relay takes it out, so the back view never went
    assert not score(case, answer(case, load(), "director.v21", Replay(_json.dumps(silent))))["picks_expected"]


def test_a_v21_dog_close_up_with_one_of_maeves_views_fails():
    case = V21["picks_dog_closeup"]
    assert all(score(case, answer(case, load(), "director.v21", Replay(_picks_reply(case, [])))).values())
    assert not score(case, answer(case, load(), "director.v21", Replay(_picks_reply(case, [("maeve_front", "she is in it")]))))["picks_expected"]


def test_v21_film_frames_score_only_scene_two_and_the_room_is_held_after_dex():
    case = V21["picks_film_frames"]
    assert all(score(case, answer(case, load(), "director.v21", Replay(_picks_reply(case, [("in_14", "the same kitchen")])))).values())
    assert not score(case, answer(case, load(), "director.v21", Replay(_picks_reply(case, [("in_3", "the pier")]))))["picks_expected"]
    room = V21["picks_room"]
    out = answer(room, load(), "director.v21", Replay(_picks_reply(room, [("tom_back", "from behind"), ("nora_back", "from behind")])))
    assert [a["name"] for a in out["added"]] == ["tom_back"]  # one character slot left: the second addition goes
    assert all(score(room, out).values())


def test_the_v21_count_recordings_pass_every_check():
    """Recorded once on the owner's say (2026-12-11, Opus 5.5, director.v21, four calls through the local login backend):
    exactly 6 and 8 shots at 30 s, the script's own moments with addShots false, coverage added with addShots true."""
    rows = table(load(), ["director.v21"])["director.v21"]
    for cid in ("count_exact_6_at_30", "count_exact_8_at_30", "script_moments_only", "coverage_added"):
        assert rows[cid] and all(rows[cid].values()), (cid, rows[cid])
    assert rows["count_exact_8_at_30"]["exact_count"] and rows["count_exact_8_at_30"]["no_added_shots"]
    assert rows["coverage_added"]["coverage_added"]
    assert rows["count_8_at_6_refused"] == {"refused": True}


# ── director.v22: storyboard frames that follow on (features/pt-storyboard-continuity.clan) ───────────

from eval.director_eval import RECORDED, seen  # noqa: E402

V22 = {c["id"]: c for c in load()["cases"] if c.get("since") == "director.v22"}


def test_the_v22_cases_follow_on_and_skip_the_frame_before_for_an_insert():
    assert set(V22) == {"cont_follows_on", "cont_insert_after_person"}
    assert V22["cont_follows_on"]["previous"] is True and V22["cont_insert_after_person"]["previous"] is False


def test_the_v22_recordings_send_the_frame_before_only_when_the_story_carries_on():
    """Hand-written replies (no paid call) under director.v22's checks: the shot at the same bar sends @previous with why;
    the pint insert after a shot with Tom leaves it out; both send @anchor for the light and colour only."""
    rows = table(load(), ["director.v22"])["director.v22"]
    for cid in V22:
        assert rows[cid] and all(rows[cid].values()), (cid, rows[cid])


def test_without_claude_the_frame_before_always_goes():
    rows = table(load(), ["passthrough"])["passthrough"]
    assert rows["cont_follows_on"]["previous"] is True and rows["cont_insert_after_person"]["previous"] is False


def test_a_v22_insert_that_sends_the_frame_before_fails_the_eval():
    case = V22["cont_insert_after_person"]
    rec = _json.loads((RECORDED / "director.v22" / "cont_follows_on.json").read_text())
    good = _json.loads(_json.loads((RECORDED / "director.v22" / "cont_insert_after_person.json").read_text())["reply"])
    inp = job_input(case, load())
    good["providerJob"]["refs"].append({"sha256": inp["previousFrame"]["sha256"], "name": "previous", "role": "object"})
    good["added"] = [{"name": "previous", "why": "the frame before"}]
    assert not score(case, answer(case, load(), "director.v22", Replay(_json.dumps(good))))["previous"]
    assert rec["version"] == "director.v22"


def test_dex_sees_the_v22_frames_as_the_relay_labels_them():
    _, labels = seen(V22["cont_follows_on"], load(), "director.v22")
    assert [p["is"] for p in labels] == ["@anchor, shot 1's frame: its light and colour only",
                                        "@previous, the frame before: send it only when this shot follows on from it"]
