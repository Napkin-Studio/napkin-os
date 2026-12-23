"""features/make-together-continuous.clan: a joined box made as one continuous move. The box's job runs each
segment and each redraw as a job of its own, reads where each segment really ended (stitch seg_end) and joins
them (stitch chain). The relay runs with the passthrough director and the conftest fakes: stitch is a recorder
whose results the tests write (stitch/tests/test_chain.py runs the real ffmpeg)."""

from __future__ import annotations

import copy
import json

import pytest

import continuous
from conftest import CDN, Harness, asset, base_config, envelope
from director import new_id
from providers.base import Status

F1, F2, F3 = asset(31), asset(32), asset(34)
WAN = {"provider": "runway", "model": "wan3"}


def shot(n: int, seconds: float, action: str) -> dict:
    return {"id": f"shot_01K7B00000000000000000SH{n:02d}", "kind": "shot", "duration_s": seconds,
            "camera": {"size": "medium", "movement": "push_in"}, "action": action, "refs": []}


SHOTS = [shot(1, 3, "A wide of the counter in morning light."), shot(2, 3.5, "A hand lifts the bottle."),
         shot(3, 3.5, "Close on the bottle's label.")]


def harness(on: bool = True) -> Harness:
    cfg = base_config()
    cfg["flags"]["connectedVideo"] = on
    cfg["routing"]["frame_edit"] = ["runway"]  # a redraw is a frame edit (routed to Runway by default)
    h = Harness(cfg)
    h.token = h.as_person()
    return h


def box(start: str | None = None, shots=None, frames=None) -> dict:
    cont = {"frames": copy.deepcopy(frames if frames is not None else [F1, F2, F3])}
    if start:
        cont["start"] = start
    return {"text": "Warm light on a stone counter.", "ratio": "16:9", "mode": "continuous",
            "shots": copy.deepcopy(shots or SHOTS), "continuous": cont}


def post(h, inp: dict, pick=WAN, expect=200):
    req = {**envelope("clip", new_id("job")), "input": inp, "modelChoice": pick}
    return h.call("POST", "/jobs", req, h.token, expect=expect)[1]


def runway(h):
    return h.providers["runway"]


def finish_provider(h, cost: float, mime: str = "video/mp4") -> str:
    """The last provider task succeeds with one output."""
    rid = f"runway-{len(runway(h).submits)}"
    ext = "mp4" if mime.startswith("video/") else "png"
    url = f"https://provider.test/{rid}.{ext}"
    h.blobs.remote[url] = f"bytes-{rid}".encode()
    runway(h).states[rid] = Status(state="succeeded", outputs=[{"url": url, "mime": mime, "w": 1280, "h": 720}],
                                   cost_usd=cost)
    h.clock.tick(6)
    return rid


def scratch(h, job_id: str, name: str, data: dict) -> None:
    h.blobs.put(f"ads/scratch/{job_id}/{name}", json.dumps(data).encode(), "application/json")


def segment_lands(h, child_id: str, cost: float = 0.5) -> dict:
    """A segment's provider task finishes and stitch says where it landed."""
    finish_provider(h, cost)
    h.poll(h.token, child_id)
    scratch(h, child_id, "land.json", {"ok": True, "takeS": 5.0, "fps": 24, "landS": 4.96, "landScore": 0.97})
    return h.poll(h.token, child_id)


def end_read(h, parent: dict, k: int, n: int = 31, **more) -> None:
    scratch(h, parent["jobId"], f"end{k}.json", {"ok": True, "takeS": 5.0, "fps": 24, "frames": 120, "endFrame": 118,
                                                 "trimmed": 1, "spike": 6.2, "median": 0.8,
                                                 "still": {"sha256": asset(100 + k)["sha256"], "bytes": 10}, **more})


def test_a_three_shot_box_runs_two_segments_a_redraw_and_a_join():
    h = harness()
    job = post(h, box())
    assert job["state"] == "submitted" and job["progress"] == {"step": 1, "steps": 4}
    assert job["cost"]["reserved"] == 0 and job["cost"]["estimate"] > 0
    pid = job["jobId"]
    s1 = continuous.child_id(pid, "s1")
    pj = runway(h).submits[-1]
    assert (pj["firstFrame"], pj["lastFrame"], pj["model"], pj["durationS"]) == (F1["sha256"], F2["sha256"], "wan3", 5)
    assert "One continuous shot, with no cuts." in pj["prompt"]

    assert segment_lands(h, s1, 0.5)["state"] == "completed"
    job = h.poll(h.token, pid)
    seg_end = h.stitched[-1]
    assert seg_end["mode"] == "seg_end" and seg_end["key"].startswith("out/") and "firstTargetKey" not in seg_end
    assert h.poll(h.token, pid)["state"] == "submitted"  # waits for stitch

    end_read(h, job, 1)
    job = h.poll(h.token, pid)
    r1 = continuous.child_id(pid, "r1")
    assert job["progress"]["step"] == 2 and h.store.get_job(r1)["op"] == "frame_edit"
    redraw = h.store.get_job(r1)["_req"]["input"]
    # An edit of the frame reached, keeping its framing: a redraw at shot 3's own camera made the clip rush to it.
    assert redraw["mode"] == "edit" and redraw["image"]["sha256"] == asset(101)["sha256"]
    assert redraw["shot"]["id"] == SHOTS[2]["id"] and redraw["text"].startswith("The same photograph") and "label" in redraw["text"]
    finish_provider(h, 0.07, "image/png")
    drawn = h.poll(h.token, r1)
    assert drawn["state"] == "completed"

    job = h.poll(h.token, pid)
    s2 = continuous.child_id(pid, "s2")
    pj = runway(h).submits[-1]
    assert (pj["firstFrame"], pj["lastFrame"]) == (asset(101)["sha256"], drawn["outputs"][0]["sha256"])
    segment_lands(h, s2, 0.5)
    job = h.poll(h.token, pid)
    end_read(h, job, 2)
    job = h.poll(h.token, pid)
    chain = h.stitched[-1]
    assert chain["mode"] == "chain" and [s["endFrame"] for s in chain["segments"]] == [118, 118]
    assert job["progress"] == {"step": 4, "steps": 4}

    scratch(h, pid, "chain.json", {"ok": True, "sha256": asset(200)["sha256"], "bytes": 99, "w": 1280, "h": 720, "fps": 24,
                                   "durationS": 9.875, "joins": [4.958],
                                   "segments": [{"fromS": 0.0, "toS": 4.958}, {"fromS": 4.917, "toS": 9.875}]})
    done = h.poll(h.token, pid)
    assert done["state"] == "completed" and done["outputs"][0]["url"] == f"{CDN}/ads/scratch/{pid}/move.mp4"
    rec = done["continuous"]
    assert [w["shot_id"] for w in rec["windows"]] == [s["id"] for s in SHOTS]
    assert rec["windows"][0]["in_s"] == 0 and rec["windows"][-1]["out_s"] == 9.875
    assert rec["windows"][1]["in_s"] == round(4.958 / 2, 3)
    assert [s["jobId"] for s in rec["segments"]] == [s1, s2] and rec["start"] == "pin"
    assert [f["shot_id"] for f in rec["filmed"]] == [SHOTS[1]["id"], SHOTS[2]["id"]]
    assert [o["sha256"] for o in done["outputs"][1:]] == [f["asset"]["sha256"] for f in rec["filmed"]]
    assert done["cost"]["confirmed"] == round(0.5 + 0.07 + 0.5, 4)
    assert round(h.relay.ledger.total(), 4) == round(0.5 + 0.07 + 0.5, 4)  # each step settled its own; the box adds nothing


def test_a_box_from_references_that_drifts_is_made_again_pinned():
    h = harness()
    job = post(h, box("refs"))
    pid = job["jobId"]
    pj = runway(h).submits[-1]
    assert "firstFrame" not in pj and "lastFrame" not in pj
    assert {F1["sha256"], F2["sha256"]} <= {r["sha256"] for r in pj["refs"]}
    segment_one = h.store.get_job(continuous.child_id(pid, "s1"))
    finish_provider(h, 0.5)
    assert h.poll(h.token, segment_one["jobId"])["state"] == "completed"  # no last frame: no landing to read
    job = h.poll(h.token, pid)
    ev = h.stitched[-1]
    assert ev["firstTargetKey"] == f"in/{F1['sha256']}" and ev["lastTargetKey"] == f"in/{F2['sha256']}"
    end_read(h, job, 1, firstScore=0.31, lastScore=0.7)  # the first frame went too far from the drawing
    job = h.poll(h.token, pid)
    pinned = continuous.child_id(pid, "s1p")
    assert h.store.get_job(pinned) is not None and job["progress"] == {"step": 2, "steps": 5}
    pj = runway(h).submits[-1]
    assert (pj["firstFrame"], pj["lastFrame"]) == (F1["sha256"], F2["sha256"])


@pytest.mark.parametrize("last", [0.7, 0.1])  # the end is a moment past frame 2: a low end score alone is no drift
def test_a_box_from_references_that_stays_close_goes_on(last):
    h = harness()
    job = post(h, box("refs", shots=SHOTS[:2], frames=[F1, F2]))
    pid = job["jobId"]
    finish_provider(h, 0.5)
    h.poll(h.token, continuous.child_id(pid, "s1"))
    job = h.poll(h.token, pid)
    end_read(h, job, 1, firstScore=0.8, lastScore=last)
    job = h.poll(h.token, pid)
    assert h.stitched[-1]["mode"] == "chain"  # two shots: one segment, then the join
    scratch(h, pid, "chain.json", {"ok": True, "sha256": asset(201)["sha256"], "bytes": 9, "w": 1280, "h": 720, "fps": 24,
                                   "durationS": 7.0, "joins": [], "segments": [{"fromS": 0.0, "toS": 7.0}]})
    rec = h.poll(h.token, pid)["continuous"]
    assert rec["start"] == "refs" and rec["drift"] == {"firstScore": 0.8, "lastScore": last, "min": continuous.START_MIN,
                                                       "remade": False}


def test_what_cannot_be_a_continuous_move_is_a_400_before_anything_runs():
    h = harness()
    assert post(h, box(shots=SHOTS[:1], frames=[F1]), expect=400)["error"]["code"] == "invalid_input"
    assert "storyboard frame" in post(h, box(frames=[F1, F2]), expect=400)["error"]["message"]
    no_refs = post(h, box("refs"), pick={"provider": "runway", "model": "veo3.1_fast"}, expect=400)["error"]["message"]
    assert "cannot start from references alone" in no_refs
    assert runway(h).submits == []
    off = harness(on=False)
    assert post(off, box(), expect=403)["error"]["code"] == "flag_off"


def test_a_failed_segment_ends_the_box_with_its_reason():
    h = harness()
    job = post(h, box())
    s1 = continuous.child_id(job["jobId"], "s1")
    rid = f"runway-{len(runway(h).submits)}"
    runway(h).states[rid] = Status(state="failed", error_code="provider_failed", error_message="The model refused it.")
    h.clock.tick(6)
    h.poll(h.token, s1)
    out = h.poll(h.token, job["jobId"])
    assert out["state"] == "failed" and out["error"]["message"].startswith("Segment 1 could not be made")


def test_stopping_the_box_stops_the_step_running():
    h = harness()
    job = post(h, box())
    s1 = continuous.child_id(job["jobId"], "s1")
    out = h.call("DELETE", f"/jobs/{job['jobId']}", None, h.token, expect=200)[1]
    assert out["state"] == "cancelled" and h.store.get_job(s1)["state"] == "cancelled"


def test_segments_share_the_box_length_at_lengths_the_model_makes():
    spec = {"minS": 2, "maxS": 30}
    assert continuous.segment_seconds(box(), spec) == [5.0, 5.0]
    assert continuous.segment_seconds(box(), {"durationsS": [4, 6, 8]}) == [6.0, 6.0]
    assert continuous.steps(3) == 4 and continuous.steps(2) == 2


def run_whole(h, inp=None) -> dict:
    """A three-shot box made to the end."""
    job = post(h, inp or box())
    pid = job["jobId"]
    segment_lands(h, continuous.child_id(pid, "s1"))
    end_read(h, h.poll(h.token, pid), 1)
    h.poll(h.token, pid)
    finish_provider(h, 0.07, "image/png")
    h.poll(h.token, continuous.child_id(pid, "r1"))
    h.poll(h.token, pid)
    segment_lands(h, continuous.child_id(pid, "s2"))
    end_read(h, h.poll(h.token, pid), 2)
    h.poll(h.token, pid)
    scratch(h, pid, "chain.json", {"ok": True, "sha256": asset(200)["sha256"], "bytes": 99, "w": 1280, "h": 720, "fps": 24,
                                   "durationS": 9.875, "joins": [4.958],
                                   "segments": [{"fromS": 0.0, "toS": 4.958}, {"fromS": 4.917, "toS": 9.875}]})
    done = h.poll(h.token, pid)
    assert done["state"] == "completed"
    return done


def test_a_remake_keeps_the_first_segments_and_starts_from_where_the_last_ended():
    h = harness()
    old = run_whole(h)
    seg1 = h.store.get_job(old["jobId"])["_cont"]["ends"][0]
    inp = box()
    inp["continuous"]["remake"] = {"jobId": old["jobId"], "from": 2}
    job = post(h, inp)
    pid = job["jobId"]
    assert job["progress"] == {"step": 1, "steps": 3}  # the redraw, segment 2, the join
    first = h.store.get_job(continuous.child_id(pid, "r1"))
    assert first["op"] == "frame_edit" and first["_req"]["input"]["image"]["sha256"] == seg1["still"]["sha256"]
    finish_provider(h, 0.07, "image/png")
    drawn = h.poll(h.token, first["jobId"])
    h.poll(h.token, pid)
    pj = runway(h).submits[-1]
    assert (pj["firstFrame"], pj["lastFrame"]) == (seg1["still"]["sha256"], drawn["outputs"][0]["sha256"])
    segment_lands(h, continuous.child_id(pid, "s2"))
    end_read(h, h.poll(h.token, pid), 2)
    h.poll(h.token, pid)
    chain = h.stitched[-1]
    assert chain["segments"][0] == {"key": seg1["key"], "endFrame": seg1["endFrame"]} and len(chain["segments"]) == 2


def test_only_a_finished_move_of_the_agency_can_be_remade_from_a_segment():
    h = harness()
    inp = box()
    inp["continuous"]["remake"] = {"jobId": new_id("job"), "from": 2}
    assert "make it again whole" in post(h, inp, expect=400)["error"]["message"]
    inp["continuous"]["remake"] = {"jobId": new_id("job"), "from": 3}
    assert "segment 2 to 2" in post(h, inp, expect=400)["error"]["message"]


def test_segments_are_made_silent():
    h = harness()
    shots = copy.deepcopy(SHOTS)
    shots[0]["beats"] = [{"kind": "line", "text": "Morning.", "at_s": 0.5}]
    job = post(h, box(shots=shots))
    seg = h.store.get_job(continuous.child_id(job["jobId"], "s1"))["_req"]["input"]
    assert "beats" not in seg["shot"] and runway(h).submits[-1].get("audio") in (None, False)
