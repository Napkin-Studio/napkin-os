"""The sound director (relay/sounddirector.py; features/audio-studio.clan): each job reads only its own craft, a reading
that changes a word is dropped in code and asked for once more, a review names only cues that exist, and a call that fails
costs the person nothing. Scripted answers; no model call."""

from __future__ import annotations

import json
from types import SimpleNamespace

import pytest

import audio
import sounddirector as sd
from conftest import Harness, base_config

CUE = "cue_01K7A0000000000000000000A1"
OTHER = "cue_01K7A0000000000000000000B2"
TEXT = "The kettle's on. Take your time."
BRIEF = {"kind": "radio", "lengthS": 30, "lines": [{"text": TEXT, "who": "Ash"}, {"text": "Harbour Tea."}], "brand": "Harbour Tea is blended in Cork."}
REPORT = {"seconds": 30.0, "lufs": -19.0, "truePeak": -1.5, "voiceOverMusicDb": 4.0,
          "checks": {"length": True, "loudness": False, "peak": True, "clear": False}, "speech": [{"fromS": 1, "toS": 3}] * 400}
REVIEW = {"ad": BRIEF, "cues": [{"id": CUE, "kind": "music", "text": "Piano", "atS": 0, "gainDb": 0}], "report": REPORT}
GOOD = [{"label": "Letting you in", "performed": "The kettle's on. [gently] Take your time.", "why": "It feels like a friend."},
        {"label": "Daring you", "performed": "[dry] The kettle's ON. Take your time.", "why": "It teases."},
        {"label": "Plain", "performed": "The kettle's on... Take your time.", "why": "The words do it."}]
PLAN = {"casting": [{"who": "Ash", "about": "Warm, 50s", "direction": "Unhurried"}], "silence": [{"afterLine": 1, "why": "It lets the line land."}],
        "cues": [{"kind": "sfx", "text": "A kettle clicks off", "purpose": "Place", "afterLine": 0, "under": False}],
        "music": {"use": False, "brief": "", "why": "The voice is enough."}, "rationale": "Quiet."}


class Port:
    model = "claude-test"

    def __init__(self, *answers):
        self.answers, self.calls = list(answers), []

    def call(self, purpose, system, payload, schema, *, usage, **kw):
        self.calls.append({"purpose": purpose, "system": system, "payload": payload, **kw})
        usage.input_tokens += 1000
        usage.output_tokens += 100
        answer = self.answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer


def run(port, op, inp, **kw):
    return sd.SoundDirector(port).run(op, {"input": inp, "jobId": "job_x"}, **kw)


def sheet_titles(system: str) -> set[str]:
    named = {p.stem: p.read_text().splitlines()[0] for p in (sd.PROMPTS / "sound").glob("*.md")}
    return {name for name, title in named.items() if title in system.splitlines()}


def test_each_job_is_given_only_the_craft_it_needs():
    d = sd.SoundDirector(None)
    assert sheet_titles(d.system("sound_plan")) == {"casting", "sound-design", "music"}
    assert sheet_titles(d.system("sound_plan", radio=True)) == {"casting", "sound-design", "music", "radio"}
    assert sheet_titles(d.system("readings")) == {"directing-a-read"}
    assert sheet_titles(d.system("sound_review")) == {"mixing", "sound-design"}
    for op in audio.CLAUDE_OPS:
        assert "<!--" not in d.system(op) and "\u2014" not in d.system(op)
    assert "You cannot hear this ad." in d.system("sound_review")


def test_a_plan_is_settled_to_this_ad():
    port = Port({**PLAN, "music": {"use": False, "brief": "x", "why": "No."}, "cues": [
        *PLAN["cues"], {"kind": "music", "text": "Piano", "purpose": "p", "afterLine": 0},
        {"kind": "ambience", "text": "Kitchen", "purpose": "p", "afterLine": 99, "shotId": "nope", "atS": 500, "lengthS": 4}]})
    out = run(port, "sound_plan", {"soundPlan": BRIEF})
    assert [(c["kind"], c["afterLine"]) for c in out["soundPlan"]["cues"]] == [("sfx", 0), ("ambience", 2)]
    assert "shotId" not in out["soundPlan"]["cues"][1] and "atS" not in out["soundPlan"]["cues"][1]
    assert port.calls[0]["payload"]["lines"][1] == {"n": 2, "text": "Harbour Tea."} and out["rationale"] == "Quiet."


def test_three_good_readings_take_one_call():
    port = Port({"readings": GOOD})
    out = run(port, "readings", {"reading": {"text": TEXT}})
    assert [r["label"] for r in out["readings"]] == ["Letting you in", "Daring you", "Plain"] and len(port.calls) == 1
    assert all(audio.same_words(r["performed"], TEXT) for r in out["readings"])


def test_a_reading_that_changes_a_word_is_dropped_and_asked_for_once_more():
    bad = [{"label": "x", "performed": "The kettle is on. Take your time.", "why": ""}, {"label": "y", "performed": "<break/> " + TEXT, "why": ""}]
    port = Port({"readings": [GOOD[0], *bad]}, {"readings": [GOOD[0], GOOD[1]]})
    out = run(port, "readings", {"reading": {"text": TEXT}})
    assert [r["label"] for r in out["readings"]] == ["Letting you in", "Daring you"] and len(port.calls) == 2
    again = port.calls[1]["payload"]["again"]
    assert again["need"] == 2 and len(again["dropped"]) == 2 and again["keep"][0]["label"] == "Letting you in"
    assert out["_usage"] == {"input_tokens": 2000, "output_tokens": 200}
    # No room for a second call, or a second call that breaks: what the first gave stands.
    assert len(run(Port({"readings": [GOOD[0]]}), "readings", {"reading": {"text": TEXT}}, room_s=10)["readings"]) == 1
    assert len(run(Port({"readings": [GOOD[0]]}, RuntimeError("busy")), "readings", {"reading": {"text": TEXT}})["readings"]) == 1


def test_no_usable_reading_is_no_answer_and_says_what_it_spent():
    with pytest.raises(sd.NoAnswer) as e:
        run(Port({"readings": []}, {"readings": []}), "readings", {"reading": {"text": TEXT}})
    assert e.value.usage == {"input_tokens": 2000, "output_tokens": 200}


def test_a_review_keeps_five_fixes_on_cues_that_exist():
    port = Port({"fixes": [{"cueId": OTHER, "fix": "Cut it", "why": ""}, *[{"cueId": CUE, "fix": f"Down {i} dB", "why": "Clear failed"} for i in range(7)]],
                 "verdict": "Listen to the first line."})
    out = run(port, "sound_review", {"soundReview": REVIEW})["soundReview"]
    assert len(out["fixes"]) == 5 and {f["cueId"] for f in out["fixes"]} == {CUE} and out["verdict"]
    assert len(port.calls[0]["payload"]["report"]["speech"]) == sd.SPEECH_SENT


# ── through the relay ───────────────────────────────────────────────────────

def relay(port=None) -> tuple[Harness, str]:
    cfg = base_config()
    cfg["flags"] = {**cfg["flags"], "sound": True}
    h = Harness(cfg)
    if port:
        h.relay.director = SimpleNamespace(port=port, per_click_model="claude-opus-5-5", prompt_version="director.v21")
    return h, h.as_person()


INPUTS = {"sound_plan": {"soundPlan": BRIEF}, "readings": {"reading": {"text": TEXT}}, "sound_review": {"soundReview": REVIEW}}
ANSWERS = {"sound_plan": PLAN, "readings": {"readings": GOOD}, "sound_review": {"fixes": [{"cueId": CUE, "fix": "Down 4 dB", "why": "Clear failed"}], "verdict": "Quiet."}}


@pytest.mark.parametrize("op", audio.CLAUDE_OPS)
def test_a_step_lands_its_answer_and_books_what_claude_cost(op):
    port = Port(ANSWERS[op])
    h, who = relay(port)
    _, out = h.post_job(who, op, **INPUTS[op])
    assert out["state"] == "completed" and out["outputs"] == [] and out["director"]["promptVersion"] == sd.VERSION[op]
    assert out[sd.FIELD[op]] and port.calls[0]["purpose"] == op
    assert h.store.get_job(out["jobId"])["cost"]["agentUsd"] > 0
    assert all(not p.submits for p in h.providers.values())   # it plans; it makes no sound


def test_a_step_that_fails_is_free_to_the_person_and_may_be_tried_again():
    h, who = relay(Port(RuntimeError("down")))
    _, out = h.post_job(who, "sound_plan", **INPUTS["sound_plan"])
    assert out["state"] == "failed" and out["error"]["retryable"] and out["error"]["message"] == sd.FAILED["sound_plan"]


def test_with_no_model_the_screens_still_work_and_claude_off_is_respected():
    h, who = relay()
    for op in audio.CLAUDE_OPS:
        _, out = h.post_job(who, op, **INPUTS[op])
        assert out["state"] == "completed"
    assert h.post_job(who, "readings", **INPUTS["readings"])[1]["readings"] == [{"label": "As written", "performed": TEXT}]
    h.limits("blue", allow={"claude": False, "makers": ["runway"]})
    assert h.post_job(who, "sound_plan", **INPUTS["sound_plan"])[1]["error"]["code"] == "not_allowed"


def test_a_reading_with_a_long_direction_is_dropped():
    """A long direction was read out loud by the real voice, so it never reaches a paid read."""
    text = "The kettle's on."
    good, dropped = sd.settle_readings([
        {"label": "Long", "performed": "[quietly, as if to an old friend] The kettle's on."},
        {"label": "Short", "performed": "[quietly, amused] The kettle's on."}], text)
    assert [r["label"] for r in good] == ["Short"]
    assert "read out loud" in dropped[0]["why"]


def test_a_plan_keeps_only_directions_the_voice_will_not_read_out():
    ad = {"lengthS": 30, "lines": [{"text": "The kettle's on."}]}
    cast = [{"who": "A", "about": "warm", "direction": "Half asleep, amused, as if talking to an old friend."},
            {"who": "B", "about": "dry", "direction": "As if talking to one old friend"}]
    got = sd.settle_plan({"casting": cast}, ad)["casting"]
    assert got[0]["direction"] == "Half asleep, amused"
    assert "direction" not in got[1]
