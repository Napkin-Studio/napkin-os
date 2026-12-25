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
    assert "nothing is opened, dropped, added or taken away unless said here." in pj["prompt"]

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
    # A redraw at shot 3's own camera, so frame and words agree: an edit kept the reached framing while the words
    # asked for a close-up, and the model lunged for the frame and cut to it (live check 2026-12-23).
    assert redraw["mode"] == "redraw" and redraw["image"]["sha256"] == asset(101)["sha256"]
    assert redraw["shot"]["id"] == SHOTS[2]["id"] and redraw["text"].startswith("A moment later") and "label" in redraw["text"]
    assert "castFrame" not in redraw and "refs" not in redraw  # the box has no pictures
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


CAST = {"id": "node_01K6XA6Z0000000000000000AB", "role": "character", "kind": "drawing", "label": "barista",
        "asset": asset(40)}


def far_box() -> dict:
    """Shot 2 a medium, shot 3 a close-up, the second join far apart: one in-between frame there."""
    shots = copy.deepcopy(SHOTS)
    shots[2]["camera"] = {"size": "close", "movement": "push_in"}
    inp = box(shots=shots)
    inp["continuous"]["bridges"] = [0, 1]
    inp["refs"] = [copy.deepcopy(CAST)]
    return inp


def test_a_far_join_is_made_in_two_parts_through_a_frame_partway():
    h = harness()
    job = post(h, far_box())
    pid = job["jobId"]
    assert job["progress"] == {"step": 1, "steps": 6}  # s1; r1, b2.1, s2.1, s2.2; the join
    segment_lands(h, continuous.child_id(pid, "s1"))
    end_read(h, h.poll(h.token, pid), 1)
    h.poll(h.token, pid)
    r1 = h.store.get_job(continuous.child_id(pid, "r1"))
    assert r1["_req"]["input"]["shot"]["camera"]["size"] == "close"  # the landing: shot 3 at its own camera
    assert r1["_req"]["input"]["text"].endswith("Framed as a close-up.")
    assert [r["asset"]["sha256"] for r in r1["_req"]["input"]["refs"]] == [CAST["asset"]["sha256"]]  # with the box's pictures
    finish_provider(h, 0.07, "image/png")
    land = h.poll(h.token, r1["jobId"])["outputs"][0]

    h.poll(h.token, pid)
    b = h.store.get_job(continuous.child_id(pid, "b2.1"))
    mid = b["_req"]["input"]
    assert mid["mode"] == "redraw" and mid["image"]["sha256"] == asset(101)["sha256"]  # from where the camera really is
    assert mid["shot"]["camera"]["size"] == "medium_close" and mid["castFrame"]["sha256"] == land["sha256"]
    assert mid["text"].startswith("A moment later") and "(1 of 2)" in mid["text"]
    assert mid["text"].endswith("Framed as a medium close-up.")  # the size in words: the image model reads no fields
    finish_provider(h, 0.07, "image/png")
    between = h.poll(h.token, b["jobId"])["outputs"][0]

    h.poll(h.token, pid)
    pj = runway(h).submits[-1]
    assert (pj["firstFrame"], pj["lastFrame"], pj["durationS"]) == (asset(101)["sha256"], between["sha256"], 3)
    segment_lands(h, continuous.child_id(pid, "s2.1"))
    job = h.poll(h.token, pid)
    assert h.stitched[-1]["stillKey"].endswith("/end2.1.png")
    scratch(h, pid, "end2.1.json", {"ok": True, "takeS": 3.0, "fps": 24, "frames": 72, "endFrame": 71, "trimmed": 0,
                                     "spike": 1.1, "still": {"sha256": asset(150)["sha256"], "bytes": 10}})
    h.poll(h.token, pid)
    pj = runway(h).submits[-1]
    assert (pj["firstFrame"], pj["lastFrame"]) == (asset(150)["sha256"], land["sha256"])  # then on to the landing
    segment_lands(h, continuous.child_id(pid, "s2.2"))
    h.poll(h.token, pid)
    scratch(h, pid, "end2.2.json", {"ok": True, "takeS": 3.0, "fps": 24, "frames": 72, "endFrame": 71, "trimmed": 0,
                                     "spike": 1.0, "still": {"sha256": asset(102)["sha256"], "bytes": 10}})
    job = h.poll(h.token, pid)
    assert h.stitched[-1]["mode"] == "chain" and len(h.stitched[-1]["segments"]) == 3
    assert job["progress"] == {"step": 6, "steps": 6}
    scratch(h, pid, "chain.json", {"ok": True, "sha256": asset(200)["sha256"], "bytes": 99, "w": 1280, "h": 720, "fps": 24,
                                   "durationS": 10.9, "joins": [4.958, 7.9],
                                   "segments": [{"fromS": 0.0, "toS": 4.958}, {"fromS": 4.917, "toS": 7.917},
                                                {"fromS": 7.9, "toS": 10.9}]})
    done = h.poll(h.token, pid)
    rec = done["continuous"]
    assert [s.get("join") for s in rec["segments"]] == [1, 2, 2]
    assert rec["windows"][2]["in_s"] == round((4.917 + 10.9) / 2, 3)  # the middle of join 2, both its parts
    assert [f["shot_id"] for f in rec["filmed"]] == [SHOTS[1]["id"], SHOTS[2]["id"]]
    assert [f["asset"]["sha256"] for f in rec["filmed"]] == [asset(101)["sha256"], asset(102)["sha256"]]
    assert len(done["outputs"]) == 3  # the clip and the two frames reached; not the one partway
    assert done["cost"]["confirmed"] == round(0.5 + 0.07 + 0.07 + 0.5 + 0.5, 4)


def test_bridges_are_read_within_bounds_and_never_on_a_reference_start():
    inp = box()
    inp["continuous"]["bridges"] = [5, -1, 1]
    assert continuous.bridges_of(inp) == [2, 0]
    inp["continuous"]["start"] = "refs"
    assert continuous.bridges_of(inp) == [0, 0]
    inp["continuous"]["start"] = "pin"
    inp["continuous"]["bridges"] = [1, 0]
    parts = continuous.plan(inp, {"minS": 2, "maxS": 30})
    assert [(p["join"], p["p"], p["seconds"]) for p in parts] == [(1, 1, 3.0), (1, 2, 3.0), (2, 1, 5.0)]
    assert continuous.steps(3, 0, [1, 0]) == 6 and continuous.steps(3, 0, [0, 2]) == 8 and continuous.steps(3, 1, [1, 1]) == 5


def test_a_first_join_bridged_lands_partway_between_the_first_two_frames():
    h = harness()
    inp = box()
    inp["continuous"]["bridges"] = [1, 0]
    job = post(h, inp)
    b = h.store.get_job(continuous.child_id(job["jobId"], "b1.1"))["_req"]["input"]
    assert b["image"]["sha256"] == F1["sha256"] and b["castFrame"]["sha256"] == F2["sha256"]
    finish_provider(h, 0.07, "image/png")
    between = h.poll(h.token, b and continuous.child_id(job["jobId"], "b1.1"))["outputs"][0]
    h.poll(h.token, job["jobId"])
    pj = runway(h).submits[-1]
    assert (pj["firstFrame"], pj["lastFrame"]) == (F1["sha256"], between["sha256"])


def test_partway_walks_the_camera_sizes():
    a, b = {"camera": {"size": "wide"}}, {"id": "x", "camera": {"size": "close", "movement": "push_in"}}
    assert [continuous.partway(a, b, p, 3)["camera"]["size"] for p in (1, 2)] == ["medium_wide", "medium_close"]
    assert continuous.partway({"camera": {"size": "over_shoulder"}}, b, 1, 2)["camera"]["size"] == "close"
    assert continuous.partway(a, b, 1, 2)["camera"]["movement"] == "push_in"


def test_a_later_join_crossing_camera_sizes_is_bridged_however_alike_its_frames():
    inp = box()  # all medium: nothing to bridge
    assert continuous.bridges_of(inp) == [0, 0]
    shots = continuous.shots_of(inp)
    shots[0]["camera"] = {"size": "extreme_wide"}  # the first join lands on frame 2: its frames decide
    shots[2]["camera"] = {"size": "close"}  # medium to close: two sizes, one in-between frame
    assert continuous.bridges_of(inp) == [0, 1]
    shots[2]["camera"] = {"size": "medium_close"}  # one size: none
    assert continuous.bridges_of(inp) == [0, 0]
    shots[1]["camera"], shots[2]["camera"] = {"size": "extreme_wide"}, {"size": "extreme_close"}
    assert continuous.bridges_of(inp) == [0, 2]  # never more than MAX_BRIDGES
    shots[2]["camera"] = {"size": "over_shoulder"}  # off the ladder: the frames decide
    inp["continuous"]["bridges"] = [1, 1]
    assert continuous.bridges_of(inp) == [1, 1]


def test_a_move_started_before_bridges_carries_on():
    old = {"k": 1, "phase": "redraw", "seconds": [5.0, 5.0], "ends": [{"jobId": "j", "still": F1}], "steps": ["a", "b"],
           "child": "c", "remade": False}
    up = continuous._upgrade(old)
    assert up["i"] == 1 and up["plan"][1] == {"join": 2, "p": 1, "of": 1, "seconds": 5.0} and up["ends"][0]["join"] == 1
    up = continuous._upgrade({**old, "k": 2, "phase": "segment", "land": F2})
    assert up["i"] == 1 and up["landFor"] == 2


# ── a model that eases into its last frame (Kling O3): every join lands on its storyboard frame (owner 2026-12-25) ──

KLING = {"provider": "runway", "model": "klingO3_standard"}


def test_on_a_model_that_eases_every_join_lands_on_its_storyboard_frame_with_nothing_redrawn():
    h = harness()
    inp = box()
    inp["refs"] = [copy.deepcopy({**CAST, "id": f"node_01K6XA6Z00000000000000000{k}", "asset": asset(40 + k)}) for k in range(7)]
    inp["continuous"]["bridges"] = [2, 2]  # far frames: never bridged on a model that lands on them
    job = post(h, inp, KLING)
    pid = job["jobId"]
    assert job["progress"] == {"step": 1, "steps": 3}  # two segments, then the join
    pj = runway(h).submits[-1]
    # Join 1 is all of shot 1 and half of shot 2 (3 + 1.75 s), at a length Kling makes (whole seconds, 3 or more)
    assert (pj["firstFrame"], pj["lastFrame"], pj["model"], pj["durationS"]) == (F1["sha256"], F2["sha256"], "klingO3_standard", 5)
    assert pj["prompt"].count("One continuous shot of 5 seconds") == 1 and "The first frame is this moment:" in pj["prompt"]
    assert len(pj["refs"]) == 5  # 7 pictures in all, the first and last frame among them

    segment_lands(h, continuous.child_id(pid, "s1"))
    job = h.poll(h.token, pid)
    assert h.stitched[-1]["mode"] == "seg_end" and h.stitched[-1]["holdMax"] == continuous.HOLD_MAX
    end_read(h, job, 1, held=9, endFrame=110)
    job = h.poll(h.token, pid)
    assert h.store.get_job(continuous.child_id(pid, "r1")) is None  # nothing redrawn
    pj = runway(h).submits[-1]
    # Join 2 starts where join 1 really ended (its hold cut) and lands on shot 3's own storyboard frame
    assert (pj["firstFrame"], pj["lastFrame"], pj["durationS"]) == (asset(101)["sha256"], F3["sha256"], 6)
    segment_lands(h, continuous.child_id(pid, "s2"))
    end_read(h, h.poll(h.token, pid), 2)
    job = h.poll(h.token, pid)
    chain = h.stitched[-1]
    assert chain["mode"] == "chain" and chain["speedMax"] == continuous.SPEED_MAX
    assert [s["endFrame"] for s in chain["segments"]] == [110, 118] and job["progress"] == {"step": 3, "steps": 3}
    scratch(h, pid, "chain.json", {"ok": True, "sha256": asset(200)["sha256"], "bytes": 99, "w": 1280, "h": 720, "fps": 24,
                                   "durationS": 8.0, "joins": [3.083],
                                   "segments": [{"fromS": 0.0, "toS": 3.083, "speed": 1.5}, {"fromS": 3.042, "toS": 8.0}]})
    done = h.poll(h.token, pid)
    assert done["state"] == "completed"
    seg = done["continuous"]["segments"]
    assert (seg[0]["speed"], seg[0]["heldFrames"]) == (1.5, 9) and "speed" not in seg[1] and "heldFrames" not in seg[1]
    assert done["continuous"]["windows"][-1]["out_s"] == 8.0
    # what the film reached at each later shot is still its "From the film" frame
    assert [f["shot_id"] for f in done["continuous"]["filmed"]] == [SHOTS[1]["id"], SHOTS[2]["id"]]


def test_a_join_is_as_long_as_its_two_shots_action():
    shots = [shot(1, 2, "a"), shot(2, 3, "b"), shot(3, 6, "c"), shot(4, 2, "d")]
    # half of each shot either side of its frame; all of the first and of the last
    assert continuous.join_seconds({"shots": shots}) == [3.5, 4.5, 5.0]
    assert continuous.join_seconds({"shots": shots[:2]}) == [5.0]
    spec = {"minS": 3, "maxS": 15}
    assert [p["seconds"] for p in continuous.plan({"shots": shots}, spec, ease=True)] == [4, 5, 5]
    assert [p["seconds"] for p in continuous.plan({"shots": [shot(1, 1, "a"), shot(2, 1, "b")]}, spec, ease=True)] == [3]
    assert continuous.steps(4, ease=True) == 4 and continuous.steps(4, 1, ease=True) == 3


def test_a_remake_on_a_model_that_eases_starts_where_the_kept_part_ended_and_lands_on_the_storyboard():
    h = harness()
    job = post(h, box(), KLING)
    pid = job["jobId"]
    segment_lands(h, continuous.child_id(pid, "s1"))
    end_read(h, h.poll(h.token, pid), 1)
    h.poll(h.token, pid)
    segment_lands(h, continuous.child_id(pid, "s2"))
    end_read(h, h.poll(h.token, pid), 2)
    h.poll(h.token, pid)
    scratch(h, pid, "chain.json", {"ok": True, "sha256": asset(200)["sha256"], "bytes": 99, "w": 1280, "h": 720, "fps": 24,
                                   "durationS": 10.0, "joins": [5.0], "segments": [{"fromS": 0.0, "toS": 5.0}, {"fromS": 4.958, "toS": 10.0}]})
    assert h.poll(h.token, pid)["state"] == "completed"
    seg1 = h.store.get_job(pid)["_cont"]["ends"][0]
    inp = box()
    inp["continuous"]["remake"] = {"jobId": pid, "from": 2}
    again = post(h, inp, KLING)
    assert again["progress"] == {"step": 1, "steps": 2}  # segment 2, the join
    pj = runway(h).submits[-1]
    assert (pj["firstFrame"], pj["lastFrame"]) == (seg1["still"]["sha256"], F3["sha256"])


def test_wan3_snaps_and_kling_o3_eases_on_the_sheet():
    from providers.types import effective_sheet
    h = harness()
    sheet = h.relay.registry.sheet("runway")
    assert continuous.eases(effective_sheet(sheet, "clip", "klingO3_standard"))
    assert continuous.eases(effective_sheet(sheet, "clip", "klingO3_pro"))
    assert not continuous.eases(effective_sheet(sheet, "clip", "wan3"))
