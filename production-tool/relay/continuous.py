"""A joined box made as one continuous camera move (features/make-together-continuous.clan, owner-approved
2026-12-23). The method the 2026-11-25 tests proved (V4):

  1. Segment 1 goes from shot 1's storyboard frame to shot 2's, on a model that takes a first and a last frame.
  2. stitch reads where it really ended (seg_end): a snap in its last frames is cut off, and the frame it ends on
     is kept as a still.
  3. The next shot's frame is drawn again FROM that real last frame: the same photograph, a moment later, doing
     what the next shot does (frame_edit, mode edit).
  4. Segment 2 starts on the real last frame and lands on the redrawn frame. And so on, one segment per join.
  5. stitch joins the segments on their shared frames (chain): one clip, each shot's window in it.

A box of n shots is n - 1 segments and n - 2 redraws. The storyboard's frames guide; only the first segment's
start can be the drawing itself, and the owner asked for a test of starting without it (start "refs"): segment 1
is then made from the words with frames 1 and 2 as references, seg_end scores its first and last frames against
them, and a segment that drifted below START_MIN is made again pinned on frame 1.

The continuous job (op clip, input.mode continuous) never calls a provider itself: each segment and each redraw
is an ordinary job of the same project (a clip landing on a frame, a frame edit), created with a fixed id (the
box's id and the step), so a step asked again finds its own job. Admission, billing, moderation and the providers
work for every step exactly as for any job; this job reserves nothing and says what its steps cost.
"""

from __future__ import annotations

import copy
import hashlib
import math

import connected
from director.base import fit_duration

START_MIN = 0.45        # seg_end's SSIM (grey, composition) of a reference-made segment's first frame against frame 1
MAX_SHOTS = 6
STEP_TIMEOUT_S = 120    # stitch's seg_end and chain
STARTS = ("pin", "refs")
# The frame the next segment lands on: where the camera really stopped, a moment later. An edit, which keeps the
# picture's framing, not a redraw at the next shot's own camera: the redraw made the clip rush to a framing far from
# where it was, a jump in and a label popping in, and the owner chose the smooth move over the storyboard's framing
# (live check 2026-12-23). The storyboard's later frames guide; the film is not held to their framing.
REDRAW = ("The same photograph, from the same camera position with the same framing and lens, a moment later: {action} "
          "Keep the people, their clothes, the place, the light and every object exactly as they are; change only "
          "what this moment changes.")
MOVE = "One continuous shot, with no cuts. {now} The camera keeps moving, into the next moment: {next}"


def shots_of(inp: dict) -> list[dict]:
    return list(inp.get("shots") or [])


def frames_of(inp: dict) -> list[dict]:
    return list((inp.get("continuous") or {}).get("frames") or [])


def start_of(inp: dict) -> str:
    return (inp.get("continuous") or {}).get("start") or "pin"


def remake_of(inp: dict) -> dict | None:
    """Remake from segment N: {jobId: the earlier move, from: N}. Segments 1 to N - 1 are kept as that move made them."""
    return (inp.get("continuous") or {}).get("remake")


def action(shot: dict, n: int) -> str:
    return (shot.get("action") or shot.get("direction") or f"Shot {n}.").strip()


def segment_seconds(inp: dict, spec: dict) -> list[float]:
    """Each segment's length: the box's length over its n - 1 segments, at a length the model makes."""
    shots = shots_of(inp)
    total = sum(float(s.get("duration_s") or 0) for s in shots)
    each = total / max(1, len(shots) - 1)
    return [float(fit_duration(each, spec))] * (len(shots) - 1)


def problems(inp: dict, sheet: dict, spec: dict) -> str | None:
    """Why this box cannot be made as one continuous move on this model, or None."""
    shots, frames = shots_of(inp), frames_of(inp)
    if not 2 <= len(shots) <= MAX_SHOTS:
        return f"A continuous move joins 2 to {MAX_SHOTS} shots."
    if len(frames) != len(shots) or not all(connected.is_picture(f) and str(f.get("mime", "image/")).startswith("image/")
                                            for f in frames):
        return "A continuous move needs every shot's storyboard frame."
    remake = remake_of(inp)
    if remake and not 2 <= int(remake.get("from") or 0) <= len(shots) - 1:
        return f"A remake starts again at segment 2 to {len(shots) - 1}; from segment 1 is a new move."
    if start_of(inp) not in STARTS:
        return "A continuous move starts on the first frame (pin) or from the frames as references (refs)."
    video = sheet.get("video") or {}
    if not video.get("lastFrame"):
        return "This model cannot land on a frame, so it cannot make a continuous move. Pick WAN 3 or Veo 3.1 Fast."
    if start_of(inp) == "refs" and not video.get("refsWithoutFrame"):
        return "This model cannot start from references alone. Start on the first frame, or pick WAN 3."
    return None


def steps(n: int, kept_n: int = 0) -> int:
    """The steps a box of n shots takes: n - 1 segments, n - 2 redraws and the join. Keeping the first m segments
    leaves n - 1 - m segments and as many redraws (the first lands on a frame redrawn from segment m's end)."""
    if not kept_n:
        return 2 * n - 2
    return 2 * (n - 1 - kept_n) + 1


# ── the steps' own requests ────────────────────────────────────────────────

CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"


def child_id(parent: str, step: str) -> str:
    """The step's job id: the same every time for this box and step (a step asked again finds its job), in the
    shape every job id has (prefix_ and 26 ULID characters)."""
    n = int.from_bytes(hashlib.sha256(f"{parent}/{step}".encode()).digest()[:17], "big") >> 6
    return "job_" + "".join(CROCKFORD[(n >> (5 * i)) & 31] for i in reversed(range(26)))


def _envelope(job: dict, step: str, op: str, inp: dict) -> dict:
    req = job["_req"]
    out = {"contractVersion": req.get("contractVersion"), "jobId": child_id(job["jobId"], step), "projectId": req["projectId"],
           "node": req["node"], "nonce": f"{req['nonce']}~{step}", "op": op,
           "purpose": f"part of a continuous move ({step})", "input": inp}
    for k in ("quality",):
        if req.get(k):
            out[k] = req[k]
    return {k: v for k, v in out.items() if v is not None}


def segment_request(job: dict, k: int, start: dict | None, land: dict | None, seconds: float, pinned: bool) -> dict:
    """Segment k (1-based) of the box: shot k into shot k + 1. `start`: the frame it starts on (None: from the
    references alone); `land`: the frame it ends on."""
    inp = job["_req"]["input"]
    shots, frames = shots_of(inp), frames_of(inp)
    # Silent (v1): the join keeps no sound, and one sound bed goes over the move in Edit.
    shot = {**{f: v for f, v in copy.deepcopy(shots[k - 1]).items() if f != "beats"}, "duration_s": seconds}
    words = MOVE.format(now=action(shots[k - 1], k), next=action(shots[k], k + 1))
    body: dict = {"shot": shot, "text": f"{inp['text'].strip()} {words}".strip() if inp.get("text") else words,
                  "refs": copy.deepcopy(inp.get("refs") or [])}
    if inp.get("ratio"):
        body["ratio"] = inp["ratio"]
    if start is not None:
        body.update(mode="frames", image=copy.deepcopy(start), lastFrame=copy.deepcopy(land))
    else:  # from the references: frames 1 and 2 guide, as composition pictures, after the characters
        body["mode"] = "alone"
        body["refs"] += [{"id": f"frame_{n}", "role": "composition", "kind": "generated", "label": f"Shot {n} frame",
                          "asset": copy.deepcopy(frames[n - 1])} for n in (1, 2)]
        body["refs"] = body["refs"][:14]
    req = _envelope(job, f"s{k}" + ("p" if pinned and k == 1 and start_of(inp) == "refs" else ""), "clip", body)
    if job["_req"].get("modelChoice"):
        req["modelChoice"] = copy.deepcopy(job["_req"]["modelChoice"])
    return req


def redraw_request(job: dict, k: int, last: dict) -> dict:
    """The frame segment k + 1 lands on (shot k + 2's) drawn again from segment k's real last frame (shot k + 1 as filmed)."""
    inp = job["_req"]["input"]
    shots = shots_of(inp)
    body = {"mode": "edit", "image": copy.deepcopy(last), "text": REDRAW.format(action=action(shots[k + 1], k + 2))[:1000],
            "shot": copy.deepcopy(shots[k + 1])}
    if inp.get("ratio"):
        body["ratio"] = inp["ratio"]
    return _envelope(job, f"r{k}", "frame_edit", body)


# ── where each shot sits in the joined clip ────────────────────────────────

def windows(inp: dict, joined: dict) -> list[dict]:
    """Each shot's window of the joined clip, for Edit. Shot k's frame is where segment k - 1 ends and segment k
    starts, so each shot is the stretch around its frame: from the middle of the segment before to the middle of
    the segment after (the first shot from the start, the last to the end)."""
    segs = joined.get("segments") or []
    shots = shots_of(inp)
    end = float(joined.get("durationS") or 0)
    starts = [0.0] + [round((float(s["fromS"]) + float(s["toS"])) / 2, 3) for s in segs][:len(shots) - 1]
    return [{"shot_id": shots[i].get("id"), "in_s": starts[i], "out_s": round(starts[i + 1] if i + 1 < len(starts) else end, 3)}
            for i in range(len(starts))]


def total_seconds(inp: dict, spec: dict) -> float:
    return sum(segment_seconds(inp, spec))


def cost_of(jobs: list[dict]) -> float | None:
    """What the steps came to: confirmed where known, else what was reserved (None when nothing is known)."""
    usd, known = 0.0, False
    for j in jobs:
        c = j.get("cost") or {}
        v = c.get("confirmed")
        if v is None:
            v = c.get("reserved")
        if v is not None and not (isinstance(v, float) and math.isnan(v)):
            usd += float(v)
            known = True
    return round(usd, 4) if known else None


# ── the run: create, advance, cancel (the relay calls these; `relay` is service.Relay) ──────────────────

class Refused(Exception):
    """Said to the person when the box is asked for (400): (code, message)."""


def create(relay, who: dict, req: dict, cfg: dict, pick: dict | None, allow: dict, policy: dict) -> dict:
    """Check the box, say what the whole of it may cost, and start its first step. Nothing is reserved here:
    each step reserves its own as it starts; the month must have room for the whole box now."""
    from providers.types import effective_sheet
    from service import ApiError, CONTRACT, crew_for, input_hashes, iso

    if not cfg["flags"].get("connectedVideo"):
        raise ApiError("flag_off", "Joined shots are switched off for now.")
    inp = req["input"]
    chain = relay._chain(cfg, "clip", pick, allow, inp)
    if not chain:
        raise ApiError("capability_missing", "No provider can do this step right now.")
    provider = chain[0]
    model = relay._run_model(provider, "clip", pick, inp, allow, req.get("quality"))
    sheet = effective_sheet(relay.registry.sheet(provider), "clip", model)
    spec = sheet["ops"]["clip"]
    why = problems(inp, sheet, spec)
    if why:
        raise ApiError("invalid_input", why)
    for f in frames_of(inp):
        if relay.blobs.key_for_url(f["url"]) is None:
            raise ApiError("invalid_input", "A storyboard frame is not one of ours; upload it first.")
    seconds = segment_seconds(inp, spec)
    n = len(shots_of(inp))
    level = req.get("quality")
    kept_ends = _kept(relay, inp, tenant=who["tenant"]["id"], n=len(shots_of(inp)))
    m = len(kept_ends)
    clip_usd = [relay._estimate("clip", provider, model, {**inp, "mode": "frames", "shot": {**shots_of(inp)[0], "duration_s": s}},
                                seconds=s, level=level) for s in seconds[m:]]
    edit = relay._chain(cfg, "frame_edit", None, allow, {"mode": "edit"})
    edit_usd = (relay._estimate("frame_edit", edit[0], relay._run_model(edit[0], "frame_edit", None, {"mode": "edit"}, allow, None),
                                {"mode": "edit"}) if edit else (0.0, True))
    estimate = sum(u for u, _ in clip_usd) + edit_usd[0] * (n - 2 if not m else n - 1 - m)
    if start_of(inp) == "refs" and not m:  # a first segment that drifted is made again, pinned
        estimate += clip_usd[0][0]
    unknown = any(u for _, u in clip_usd) or edit_usd[1]
    tenant = who["tenant"]["id"]
    month = relay._reserve(tenant, estimate, cfg, policy)  # room for all of it now, or a 400 before anything is spent
    relay.ledger.adjust(tenant, month, -estimate)          # each step reserves its own as it starts
    now = relay.clock()
    job = {
        "contractVersion": CONTRACT, "jobId": req["jobId"], "participantId": who["pid"], "tenantId": tenant,
        "projectId": req["projectId"], "startedBy": f"human:{who['pid']}", "crew": crew_for("clip", inp), "node": req["node"],
        "nonce": req["nonce"], "purpose": req.get("purpose"), "op": "clip", "quotaClass": "video", "state": "submitted",
        "inputHashes": input_hashes(inp), "model": model, "provider": None,
        "cost": {"estimate": round(estimate, 4), "reserved": 0, "currency": "USD", "unknown": unknown},
        "progress": {"step": 1, "steps": steps(n, m)}, "createdAt": iso(now), "updatedAt": iso(now),
        "_req": req, "_day": relay._day(), "_counted": False, "_queue": "r", "_tenant": tenant, "_released": False,
        "_tried": [], "_month": month, "_free": True, "_stage": "cont", "_stageAt": now,
        "_who": {"pid": who["pid"], "h": who.get("h"), "t": who.get("t"), "tenant": {"id": tenant}},
        "_cont": {"k": m + 1, "phase": "segment", "seconds": seconds, "steps": [], "child": None, "remade": False,
                  "kept": m, "ends": kept_ends},
    }
    if not relay.store.create_job(job):
        return relay._existing(who, relay.store.get_job(req["jobId"]))
    relay._stage(job, "queued", quotaClass="video", continuous=n, kept=m or None)
    return _first(relay, job, cfg, now)


def _first(relay, job: dict, cfg: dict, now: float) -> dict:
    """The box's first step: segment 1, or for a remake the frame its first new segment lands on, redrawn from
    where the last kept segment ended."""
    m = job["_cont"].get("kept", 0)
    if m:
        return _start(relay, job, cfg, now, redraw_request(job, m, job["_cont"]["ends"][-1]["still"]), "redraw", k=m)
    return _next(relay, job, cfg, now)


def _kept(relay, inp: dict, *, tenant: str, n: int) -> list[dict]:
    """The segments a remake keeps, from the earlier move's own record: only a completed move of this agency, of as
    many shots."""
    from service import ApiError

    remake = remake_of(inp)
    if not remake:
        return []
    old = relay.store.get_job(remake.get("jobId") or "")
    ok = (old and old.get("_tenant") == tenant and old.get("op") == "clip" and old.get("_stage") == "cont"
          and old.get("state") == "completed" and len(shots_of(old["_req"]["input"])) == n)
    if not ok:
        raise ApiError("invalid_input", "That move cannot be remade from a segment: make it again whole.")
    return copy.deepcopy(old["_cont"]["ends"][: int(remake["from"]) - 1])


def _child(relay, job: dict, req: dict) -> dict:
    """The step's job: made now, or found (its id is fixed, so asking again finds it)."""
    got = relay.store.get_job(req["jobId"])
    if got:
        return got
    return relay.create_job(job["_who"], req)


def _start(relay, job: dict, cfg: dict, now: float, req: dict, phase: str, **cont) -> dict:
    from service import ApiError

    try:
        child = _child(relay, job, req)
    except ApiError as e:
        if e.retryable:  # the person's jobs are all running, or a provider is full: the next poll asks again
            return relay._with_poll(job)
        return _fail(relay, job, e.code, e.message)
    state = {**job["_cont"], **cont, "phase": phase, "child": child["jobId"],
             "steps": [*job["_cont"]["steps"], child["jobId"]]}
    saved = relay._save(job, _cont=state, _stageAt=now, progress={"step": len(state["steps"]), "steps": _steps(job, state)})
    return relay._with_poll(saved) if saved else relay._reload(job)


def _steps(job: dict, state: dict) -> int:
    return steps(len(shots_of(job["_req"]["input"])), state.get("kept", 0)) + (1 if state.get("remade") else 0)


def _next(relay, job: dict, cfg: dict, now: float) -> dict:
    """Start segment k of the box."""
    st = job["_cont"]
    k, inp = st["k"], job["_req"]["input"]
    frames = frames_of(inp)
    seconds = st["seconds"][k - 1]
    if k == 1:
        pinned = start_of(inp) == "pin" or st["remade"]
        start = frames[0] if pinned else None
        req = segment_request(job, 1, start, frames[1] if pinned else None, seconds, pinned)
    else:
        req = segment_request(job, k, st["ends"][-1]["still"], st["land"], seconds, True)
    return _start(relay, job, cfg, now, req, "segment")


def _fail(relay, job: dict, code: str, message: str) -> dict:
    """The box stops. What its steps cost stands (each settled its own); nothing here was reserved."""
    spent = cost_of([relay.store.get_job(j) or {} for j in job["_cont"]["steps"]])
    job = {**job, "cost": {**job["cost"], "confirmed": spent if spent is not None else 0.0, "unknown": spent is None}}
    return relay._fail(job, code, message[:300], paid=True)


def _done(child: dict) -> str | None:
    """None while the step runs; else its end: completed, or a reason it failed."""
    s = child.get("state")
    if s == "completed":
        return "completed"
    if s in ("failed", "cancelled", "uncertain"):
        return ((child.get("error") or {}).get("message") or f"It was {s}.")
    if s == "needs_input":
        return "It asked a question, and a step of a continuous move cannot wait for an answer."
    return None


def advance(relay, job: dict, cfg: dict, now: float) -> dict:
    st = job["_cont"]
    phase, k = st["phase"], st["k"]
    scratch = relay._scratch(job)
    inp = job["_req"]["input"]
    n = len(shots_of(inp))
    if not st.get("child"):  # its first step could not start yet (the person's jobs were full)
        return _first(relay, job, cfg, now)
    if phase in ("segment", "redraw"):
        child = relay.store.get_job(st["child"])
        if child is None:
            return _fail(relay, job, "internal", "A step of the move went missing.")
        if child["state"] not in ("completed", "failed", "cancelled", "uncertain", "needs_input"):
            child = relay.advance(child)
        end = _done(child)
        if end is None:
            return relay._with_poll(job)
        if end != "completed":
            if child["state"] == "needs_input":
                relay.cancel(child)
            what = f"Segment {k}" if phase == "segment" else f"Shot {k + 2}'s frame, redrawn from where segment {k} ended,"
            return _fail(relay, job, "provider_failed", f"{what} could not be made: {end}")
        out = (child.get("outputs") or [{}])[0]
        if phase == "redraw":
            land = {"sha256": out["sha256"], "url": out["url"], "mime": out.get("mime") or "image/png"}
            job = {**job, "_cont": {**st, "k": k + 1, "land": land, "redrawn": [*st.get("redrawn", []), land]}}
            return _next(relay, job, cfg, now)
        key = relay.blobs.key_for_url(out.get("url") or "")
        if relay.stitch is None or key is None or not str(out.get("mime", "")).startswith("video/"):
            return _fail(relay, job, "provider_unavailable", "Reading where a segment ended is not available here.")
        event = {"jobId": job["jobId"], "mode": "seg_end", "key": key, "stillKey": f"{scratch}/end{k}.png",
                 "resultKey": f"{scratch}/end{k}{'p' if st['remade'] and k == 1 else ''}.json"}
        if k == 1 and start_of(inp) == "refs" and not st["remade"]:
            frames = frames_of(inp)
            event.update(firstTargetKey=relay.blobs.key_for_url(frames[0]["url"]),
                         lastTargetKey=relay.blobs.key_for_url(frames[1]["url"]))
        saved = relay._save(job, _cont={**st, "phase": "end", "segment": out, "event": event["resultKey"]}, _stageAt=now)
        if saved is None:
            return relay._reload(job)
        try:
            relay.stitch(event)
        except Exception:
            return _fail(relay, saved, "provider_unavailable", "Reading where a segment ended could not start.")
        return relay._with_poll(saved)
    if phase == "end":
        result = relay.blobs.get_json(st["event"])
        if result is None:
            if now - job["_stageAt"] > STEP_TIMEOUT_S:
                return _fail(relay, job, "timeout", f"Reading where segment {k} ended took too long. Try again.")
            return relay._with_poll(job)
        if not result.get("ok"):
            return _fail(relay, job, "provider_failed", result.get("error") or f"Segment {k}'s end could not be read.")
        drift = None
        if "firstScore" in result:
            drift = {"firstScore": result["firstScore"], "lastScore": result.get("lastScore"), "min": START_MIN}
            # Judged on the start alone: the end is a moment past frame 2 by design (the camera keeps moving), so a
            # pinned segment's end scores as low against it as a drifted one (live check 2026-12-23); it is kept
            # in the record for the person.
            if result["firstScore"] < START_MIN:  # too far from the drawing
                job = {**job, "_cont": {**st, "remade": True, "drift": {**drift, "remade": True}}}
                return _next(relay, job, cfg, now)
        still_key = f"{scratch}/end{k}.png"
        relay.store.hold(job["_tenant"], result["still"]["sha256"])
        still = {"sha256": result["still"]["sha256"], "url": relay.blobs.public_url(still_key), "mime": "image/png"}
        seg = st["segment"]
        ends = [*st["ends"], {"jobId": st["child"], "key": relay.blobs.key_for_url(seg["url"]), "url": seg["url"],
                              "endFrame": result["endFrame"],
                              "trimmed": result.get("trimmed", 0), "spike": result.get("spike"), "still": still}]
        st = {**st, "ends": ends, **({"drift": {**drift, "remade": st["remade"]}} if drift else {})}
        if k < n - 1:
            job = {**job, "_cont": st}
            return _start(relay, job, cfg, now, redraw_request(job, k, still), "redraw")
        event = {"jobId": job["jobId"], "mode": "chain", "segments": [{"key": e["key"], "endFrame": e["endFrame"]} for e in ends],
                 "outKey": f"{scratch}/move.mp4", "resultKey": f"{scratch}/chain.json"}
        progress = {"step": _steps(job, st), "steps": _steps(job, st)}
        saved = relay._save(job, _cont={**st, "phase": "chain"}, _stageAt=now, progress=progress)
        if saved is None:
            return relay._reload(job)
        try:
            relay.stitch(event)
        except Exception:
            return _fail(relay, saved, "provider_unavailable", "Joining the segments could not start.")
        return relay._with_poll(saved)
    # phase chain
    result = relay.blobs.get_json(f"{scratch}/chain.json")
    if result is None:
        if now - job["_stageAt"] > STEP_TIMEOUT_S:
            return _fail(relay, job, "timeout", "Joining the segments took too long. Try again.")
        return relay._with_poll(job)
    if not result.get("ok"):
        return _fail(relay, job, "provider_failed", result.get("error") or "The segments could not be joined.")
    relay.store.hold(job["_tenant"], result["sha256"])
    output = {"url": relay.blobs.public_url(f"{scratch}/move.mp4"), "sha256": result["sha256"], "mime": "video/mp4",
              "w": result["w"], "h": result["h"], "durationS": result["durationS"]}
    shots = shots_of(inp)
    record = {
        "windows": windows(inp, result),
        "segments": [{"jobId": e["jobId"], **w, "trimmedFrames": e["trimmed"], "spike": e.get("spike")}
                     for w, e in zip(result["segments"], st["ends"])],
        # What was filmed at each later shot: where the segment into it really ended (the storyboard's "From the film").
        "filmed": [{"shot_id": shots[i + 1].get("id"), "asset": e["still"]} for i, e in enumerate(st["ends"])],
        "start": "refs" if start_of(inp) == "refs" and not st["remade"] else "pin",
    }
    if st.get("drift"):
        record["drift"] = st["drift"]
    spent = cost_of([relay.store.get_job(j) or {} for j in st["steps"]])
    job = {**job, "cost": {**job["cost"], "confirmed": spent if spent is not None else 0.0, "unknown": spent is None}}
    kind = "mock" if any((relay.store.get_job(j) or {}).get("provider") == "mock" for j in st["steps"]) else "generated"
    # The frames the film reached go after the clip, so the page keeps them as it keeps every output (the storyboard's
    # "From the film"); record.filmed says which shot each is.
    stills = [{**e["still"], "mime": "image/png"} for e in st["ends"]]
    return relay._finish(job, "completed", outputs=[output, *stills], kind=kind, continuous=record)


def cancel(relay, job: dict) -> dict:
    """Stop the box: the step running now is cancelled as any job is; what is made stays paid for."""
    child = relay.store.get_job((job.get("_cont") or {}).get("child") or "")
    if child and child.get("state") not in ("completed", "failed", "cancelled", "uncertain"):
        relay.cancel(child)
    spent = cost_of([relay.store.get_job(j) or {} for j in (job.get("_cont") or {}).get("steps") or []])
    job = {**job, "cost": {**job["cost"], "confirmed": spent if spent is not None else 0.0, "unknown": spent is None}}
    return relay._finish(job, "cancelled", paid=True)
