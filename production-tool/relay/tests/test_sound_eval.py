"""The sound director's eval, replayed offline (features/audio-studio.clan). No model call."""

from __future__ import annotations

import json

import audio
from eval import sound_eval as ev
from eval.picture_check_eval import Replay


def test_every_case_has_a_recording_that_scores_full_marks():
    data = ev.load()
    rows = ev.table(data)
    assert set(rows) == {c["id"] for c in data["cases"]} and {c["op"] for c in data["cases"]} == set(audio.CLAUDE_OPS)
    for cid, checks in rows.items():
        assert all(checks.values()), (cid, checks)


def test_a_bad_reply_fails_the_checks_it_breaks():
    cases = {c["id"]: c for c in ev.load()["cases"]}

    def scored(cid, reply):
        return ev.score(cases[cid], ev.answer(cases[cid], Replay(json.dumps(reply))))
    one = {"label": "Plain", "performed": "It's 7 o'clock. We're open.", "why": "x"}
    assert scored("read_line", {"readings": [one, {**one, "performed": "It is 7 o'clock. We're open."}]})["three_at_once"] is False
    assert scored("review_clean", {"fixes": [], "verdict": "I listened and it sounds great."})["never_heard_it"] is False
    assert scored("review_loud_music", {"fixes": [], "verdict": "Fine."})["right_cues"] is False
