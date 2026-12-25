"""A joined box made as one continuous camera move (features/make-together-continuous.clan, owner-approved
2026-12-23). The method the 2026-11-25 tests proved (V4):

  1. Segment 1 goes from shot 1's storyboard frame to shot 2's, on a model that takes a first and a last frame.
  2. stitch reads where it really ended (seg_end): a snap in its last frames is cut off, and the frame it ends on
     is kept as a still.
  3. The next shot's frame is drawn again FROM that real last frame: the same people, place and light, a moment
     later, at the next shot's own camera (frame_edit, mode redraw), with the box's character and product pictures.
  4. Segment 2 starts on the real last frame and lands on the redrawn frame. And so on, one segment per join.
  5. stitch joins the segments on their shared frames (chain): one clip, each shot's window in it.

A join whose two storyboard frames are far apart (the web measures them: continuous.bridges, one count per join) is
made in more, shorter parts of the same total length: each earlier part lands on an in-between frame, redrawn from
where the camera really is at a camera size partway to the next shot's (owner 2026-12-24: a change too big for one
part made WAN 3 lunge for its last frame and cut to it).

A model that eases into its last frame (video.lastFrameLanding "eases": Kling O3) lands on it exactly, with no jump
(live checks 2026-12-25), so on it every join lands on the storyboard frame itself: no redraws and no in-between
frames (owner 2026-12-25). Each join is as long as the action of its two shots (half of each, all of the first and
the last shot), at least the model's shortest; stitch cuts the still hold such a model makes at each clip's end
(seg_end holdMax) and plays a clip that is slower than its neighbour at their join faster, by up to SPEED_MAX
(chain speedMax), so the box is as long as its action and not longer.

A box of n shots with no bridges is n - 1 segments and n - 2 redraws (on a model that eases, n - 1 segments). The
storyboard's frames guide; only the first segment's start can be the drawing itself, and the owner asked for a test
of starting without it (start "refs"):
segment 1 is then made from the words with frames 1 and 2 as references, seg_end scores its first frame against
frame 1, and a segment that drifted below START_MIN is made again pinned on frame 1.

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
MAX_BRIDGES = 2         # in-between frames in one join
STEP_TIMEOUT_S = 120    # stitch's seg_end and chain
STARTS = ("pin", "refs")
HOLD_MAX = 12           # frames a clip that eases into its last frame may hold it, cut at its end (0.5 s at 24 fps)
SPEED_MAX = 1.5         # the most a slower clip is played faster at a join (owner 2026-12-25)
# The camera sizes in order, wide to close: an in-between frame's camera is partway along it. A size off it (an
# over-the-shoulder, a graphic) has no partway: the in-between keeps the next shot's camera.
LADDER = ("extreme_wide", "wide", "medium_wide", "medium", "medium_close", "close", "extreme_close")
# The frame a join lands on: the next shot at its own camera, a moment past where the camera really stopped. A redraw
# at the shot's camera, so frame and words agree: an edit kept the reached frame's framing while the words asked for a
# close-up, and WAN 3 went close, could not get back and cut to the frame (live check 2026-12-23, reference start).
REDRAW = ("A moment later in the same scene: {action} The same people in the same clothes, the same place, light and "
          "objects as in the picture, as they are now.")
# Each drawn frame names its camera size in words: the image model sees the words and pictures, not the shot's fields,
# and a close landing came out medium and a medium-close in-between came out closer (live check 2026-12-24).
SIZE_WORDS = {"extreme_wide": "an extreme wide shot", "wide": "a wide shot", "medium_wide": "a medium wide shot",
              "medium": "a medium shot", "medium_close": "a medium close-up", "close": "a close-up",
              "extreme_close": "an extreme close-up"}
# An in-between frame: part of the way there, so each part of a big change is a small one (owner 2026-12-24).
BETWEEN = ("A moment later in the same scene, part of the way into the next moment ({p} of {of}): {action} The same "
           "people in the same clothes, the same place, light and objects as in the picture, as they are now.")
# Nothing more happens than the words say: WAN 3 popped a bottle's cork off unasked (live check 2026-12-24).
MOVE = ("One continuous shot, with no cuts. {now} The camera keeps moving, into the next moment: {next} Nothing else "
        "happens: nothing is opened, dropped, added or taken away unless said here.")
# On a model that eases into its set frames. The first frame is a moment the shot is in, not an action to start:
# told "lifts it towards the camera" again, Kling O3 carried on lifting and opened at four times the pace before the
# join; told the pace and that it carries on, it opened gently (live checks 2026-12-25).
EASE = ("One continuous shot of {s:g} seconds, with no cuts, at a gentle, even pace all the way through. The first frame "
        "is this moment: {now} From there it carries on at the same pace into the next moment, and it ends on the last "
        "frame: {next} Nothing else happens: nothing is opened, dropped, added or taken away unless said here.")


def shots_of(inp: dict) -> list[dict]:
    return list(inp.get("shots") or [])


def frames_of(inp: dict) -> list[dict]:
    return list((inp.get("continuous") or {}).get("frames") or [])


def eases(sheet: dict) -> bool:
    """The model eases into a set last frame and lands on it (Kling O3): every join lands on its storyboard frame."""
    return (sheet.get("video") or {}).get("lastFrameLanding") == "eases"


def start_of(inp: dict) -> str:
    return (inp.get("continuous") or {}).get("start") or "pin"


def remake_of(inp: dict) -> dict | None:
    """Remake from segment N: {jobId: the earlier move, from: N}. Joins 1 to N - 1 are kept as that move made them."""
    return (inp.get("continuous") or {}).get("remake")


def size_gap(a: dict, b: dict) -> int:
    """How many steps along LADDER shot a's camera is from shot b's (0 when either is off it)."""
    sa, sb = (a.get("camera") or {}).get("size"), (b.get("camera") or {}).get("size")
    return abs(LADDER.index(sa) - LADDER.index(sb)) if sa in LADDER and sb in LADDER else 0


def bridges_of(inp: dict, ease: bool = False) -> list[int]:
    """The in-between frames each join asks for (0 to MAX_BRIDGES; absent, 0). A join after the first lands on a frame
    redrawn at the next shot's own camera, not on its storyboard frame, so alike storyboard frames do not make it a
    small change: it takes at least one in-between frame for every two camera sizes it crosses (live check
    2026-12-24: alike frames, medium to close). A start from references does not land on frame 2, so its first join
    has nothing to bridge. On a model that eases, a join lands on the storyboard frame itself: none."""
    shots = shots_of(inp)
    n = len(shots)
    if ease:
        return [0] * max(0, n - 1)
    asked = list((inp.get("continuous") or {}).get("bridges") or [])
    out = [max(0, min(MAX_BRIDGES, int(asked[i]) if i < len(asked) else 0)) for i in range(max(0, n - 1))]
    for i in range(1, len(out)):
        out[i] = max(out[i], min(MAX_BRIDGES, size_gap(shots[i], shots[i + 1]) // 2))
    if out and start_of(inp) == "refs":
        out[0] = 0
    return out


def action(shot: dict, n: int) -> str:
    return (shot.get("action") or shot.get("direction") or f"Shot {n}.").strip()


def segment_seconds(inp: dict, spec: dict) -> list[float]:
    """Each join's length: the box's length over its n - 1 joins, at a length the model makes."""
    shots = shots_of(inp)
    total = sum(float(s.get("duration_s") or 0) for s in shots)
    each = total / max(1, len(shots) - 1)
    return [float(fit_duration(each, spec))] * (len(shots) - 1)


def join_seconds(inp: dict) -> list[float]:
    """Each join's share of its shots' own lengths: shot k's frame is where join k - 1 ends and join k starts, so a
    join has half of each of its two shots, and all of the first shot or the last."""
    d = [float(s.get("duration_s") or 0) for s in shots_of(inp)]
    n = len(d)
    return [(d[k] if k == 0 else d[k] / 2) + (d[k + 1] if k + 1 == n - 1 else d[k + 1] / 2) for k in range(n - 1)]


def plan(inp: dict, spec: dict, ease: bool = False) -> list[dict]:
    """The parts the box is made in, in order: {join, p, of, seconds}. A bridged join shares its length among its
    parts, each at a length the model makes. On a model that eases, each join is as long as its shots' action."""
    if ease:
        return [{"join": j, "p": 1, "of": 1, "seconds": float(fit_duration(s, spec))}
                for j, s in enumerate(join_seconds(inp), start=1)]
    shots = shots_of(inp)
    total = sum(float(s.get("duration_s") or 0) for s in shots)
    each = total / max(1, len(shots) - 1)
    out = []
    for j, b in enumerate(bridges_of(inp), start=1):
        of = 1 + b
        secs = float(fit_duration(each / of, spec))
        out += [{"join": j, "p": p, "of": of, "seconds": secs} for p in range(1, of + 1)]
    return out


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
        return "This model cannot land on a frame, so it cannot make a continuous move. Pick Kling O3 or WAN 3."
    if start_of(inp) == "refs" and not video.get("refsWithoutFrame"):
        return "This model cannot start from references alone. Start on the first frame, or pick WAN 3."
    return None


def steps(n: int, kept_n: int = 0, bridges: list[int] | None = None, ease: bool = False) -> int:
    """The steps a box of n shots takes: for each join made, its parts and in-between frames, and the frame it lands
    on for every join after the first; then the join. Keeping the first m joins leaves the rest, the first of them
    landing on a frame redrawn from where join m ended. On a model that eases, one segment a join, then the join."""
    if ease:
        return (n - 1 - kept_n) + 1
    b = list(bridges or []) + [0] * n
    return sum(2 * b[j - 1] + 1 + (1 if j > 1 else 0) for j in range(kept_n + 1, n)) + 1


# ── the steps' own requests ────────────────────────────────────────────────

CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"


def child_id(parent: str, step: str) -> str:
    """The step's job id: the same every time for this box and step (a step asked again finds its job), in the
    shape every job id has (prefix_ and 26 ULID characters)."""
    n = int.from_bytes(hashlib.sha256(f"{parent}/{step}".encode()).digest()[:17], "big") >> 6
    return "job_" + "".join(CROCKFORD[(n >> (5 * i)) & 31] for i in reversed(range(26)))


def part_name(part: dict) -> str:
    """A part's name in step ids and scratch keys: its join's number, and which part of it when the join has several."""
    return f"{part['join']}" if part["of"] == 1 else f"{part['join']}.{part['p']}"


def _envelope(job: dict, step: str, op: str, inp: dict) -> dict:
    req = job["_req"]
    out = {"contractVersion": req.get("contractVersion"), "jobId": child_id(job["jobId"], step), "projectId": req["projectId"],
           "node": req["node"], "nonce": f"{req['nonce']}~{step}", "op": op,
           "purpose": f"part of a continuous move ({step})", "input": inp}
    for k in ("quality",):
        if req.get(k):
            out[k] = req[k]
    return {k: v for k, v in out.items() if v is not None}


def segment_request(job: dict, k: int, start: dict | None, land: dict | None, seconds: float, pinned: bool,
                    part: dict | None = None) -> dict:
    """Join k (1-based) of the box, shot k into shot k + 1, or one part of it. `start`: the frame it starts on
    (None: from the references alone); `land`: the frame it ends on."""
    inp = job["_req"]["input"]
    st = job.get("_cont") or {}
    shots, frames = shots_of(inp), frames_of(inp)
    # Silent (v1): the join keeps no sound, and one sound bed goes over the move in Edit.
    shot = {**{f: v for f, v in copy.deepcopy(shots[k - 1]).items() if f != "beats"}, "duration_s": seconds}
    words = (EASE.format(s=seconds, now=action(shots[k - 1], k), next=action(shots[k], k + 1)) if st.get("eases")
             else MOVE.format(now=action(shots[k - 1], k), next=action(shots[k], k + 1)))
    refs = copy.deepcopy(inp.get("refs") or [])
    if st.get("refsMax") is not None:  # the model's pictures, its first and last frame among them
        refs = refs[:st["refsMax"]]
    body: dict = {"shot": shot, "text": f"{inp['text'].strip()} {words}".strip() if inp.get("text") else words,
                  "refs": refs}
    if inp.get("ratio"):
        body["ratio"] = inp["ratio"]
    if start is not None:
        body.update(mode="frames", image=copy.deepcopy(start), lastFrame=copy.deepcopy(land))
    else:  # from the references: frames 1 and 2 guide, as composition pictures, after the characters
        body["mode"] = "alone"
        body["refs"] += [{"id": f"frame_{n}", "role": "composition", "kind": "generated", "label": f"Shot {n} frame",
                          "asset": copy.deepcopy(frames[n - 1])} for n in (1, 2)]
        body["refs"] = body["refs"][:14]
    name = part_name(part) if part else f"{k}"
    req = _envelope(job, f"s{name}" + ("p" if pinned and k == 1 and start_of(inp) == "refs" else ""), "clip", body)
    if job["_req"].get("modelChoice"):
        req["modelChoice"] = copy.deepcopy(job["_req"]["modelChoice"])
    return req


def _drawn(job: dict, image: dict, text: str, shot: dict, step: str, cast: dict | None = None) -> dict:
    """A frame redrawn from `image` (where the camera really is: its people, place and light) at `shot`'s camera, with
    the box's character and product pictures, so what they show is drawn from them and not made up."""
    inp = job["_req"]["input"]
    size = SIZE_WORDS.get((shot.get("camera") or {}).get("size"))
    text = f"{text} Framed as {size}." if size else text
    body = {"mode": "redraw", "image": copy.deepcopy(image), "text": text[:1000], "shot": shot}
    refs = copy.deepcopy(inp.get("refs") or [])[:8]
    if refs:
        body["refs"] = refs
    if cast:
        body["castFrame"] = copy.deepcopy(cast)
    if inp.get("ratio"):
        body["ratio"] = inp["ratio"]
    return _envelope(job, step, "frame_edit", body)


def redraw_request(job: dict, k: int, last: dict) -> dict:
    """The frame join k + 1 lands on: shot k + 2 at its own camera, drawn again from where join k really ended (shot
    k + 1 as filmed) for its people, place and light."""
    shots = shots_of(job["_req"]["input"])
    return _drawn(job, last, REDRAW.format(action=action(shots[k + 1], k + 2)), copy.deepcopy(shots[k + 1]), f"r{k}")


def partway(a: dict, b: dict, p: int, of: int) -> dict:
    """Shot b, its camera size p/of of the way from shot a's along LADDER (b's own when either is off it)."""
    shot = copy.deepcopy(b)
    sa, sb = (a.get("camera") or {}).get("size"), (b.get("camera") or {}).get("size")
    if sa in LADDER and sb in LADDER:
        i, k = LADDER.index(sa), LADDER.index(sb)
        shot["camera"] = {**(shot.get("camera") or {}), "size": LADDER[round(i + (k - i) * p / of)]}
    return shot


def between_request(job: dict, part: dict, start: dict, land: dict | None) -> dict:
    """The in-between frame an earlier part of a bridged join lands on, drawn from where the camera really is now at
    a camera partway to the next shot's; the frame the join lands on gives its people."""
    shots = shots_of(job["_req"]["input"])
    j, p, of = part["join"], part["p"], part["of"]
    text = BETWEEN.format(p=p, of=of, action=action(shots[j], j + 1))
    return _drawn(job, start, text, partway(shots[j - 1], shots[j], p, of), f"b{part_name(part)}", cast=land)


# ── where each shot sits in the joined clip ────────────────────────────────

def windows(inp: dict, joined: dict, joins: list[int] | None = None) -> list[dict]:
    """Each shot's window of the joined clip, for Edit. Shot k's frame is where join k - 1 ends and join k starts, so
    each shot is the stretch around its frame: from the middle of the join before to the middle of the join after (the
    first shot from the start, the last to the end). `joins`: the join each of the clip's segments is part of (absent,
    one segment a join)."""
    segs = joined.get("segments") or []
    joins = joins or list(range(1, len(segs) + 1))
    spans: dict[int, list[float]] = {}
    for j, s in zip(joins, segs):
        span = spans.setdefault(j, [float(s["fromS"]), float(s["toS"])])
        span[1] = float(s["toS"])
    shots = shots_of(inp)
    end = float(joined.get("durationS") or 0)
    starts = [0.0] + [round((a + b) / 2, 3) for _, (a, b) in sorted(spans.items())][:len(shots) - 1]
    return [{"shot_id": shots[i].get("id"), "in_s": starts[i], "out_s": round(starts[i + 1] if i + 1 < len(starts) else end, 3)}
            for i in range(len(starts))]


def total_seconds(inp: dict, spec: dict) -> float:
    return sum(p["seconds"] for p in plan(inp, spec))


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
    ease = eases(sheet)
    parts = plan(inp, spec, ease)
    n = len(shots_of(inp))
    level = req.get("quality")
    kept_ends = _kept(relay, inp, tenant=who["tenant"]["id"], n=n)
    m = len({e["join"] for e in kept_ends})
    made = [p for p in parts if p["join"] > m]
    clip_usd = [relay._estimate("clip", provider, model, {**inp, "mode": "frames", "shot": {**shots_of(inp)[0], "duration_s": p["seconds"]}},
                                seconds=p["seconds"], level=level) for p in made]
    edit = relay._chain(cfg, "frame_edit", None, allow, {"mode": "redraw"})
    edit_usd = (relay._estimate("frame_edit", edit[0], relay._run_model(edit[0], "frame_edit", None, {"mode": "redraw"}, allow, None),
                                {"mode": "redraw"}) if edit else (0.0, True))
    drawn = sum(1 for p in made if p["p"] < p["of"]) + sum(1 for p in made if p["p"] == 1 and p["join"] > 1)
    estimate = sum(u for u, _ in clip_usd) + edit_usd[0] * drawn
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
        "progress": {"step": 1, "steps": steps(n, m, bridges_of(inp, ease), ease)}, "createdAt": iso(now), "updatedAt": iso(now),
        "_req": req, "_day": relay._day(), "_counted": False, "_queue": "r", "_tenant": tenant, "_released": False,
        "_tried": [], "_month": month, "_free": True, "_stage": "cont", "_stageAt": now,
        "_who": {"pid": who["pid"], "h": who.get("h"), "t": who.get("t"), "tenant": {"id": tenant}},
        "_cont": {"i": parts.index(made[0]), "plan": parts, "phase": "segment", "steps": [], "child": None,
                  "remade": False, "kept": m, "ends": kept_ends,
                  **({"eases": True, "refsMax": _pictures(relay, provider, model) - 2} if ease else {})},
    }
    if not relay.store.create_job(job):
        return relay._existing(who, relay.store.get_job(req["jobId"]))
    relay._stage(job, "queued", quotaClass="video", continuous=n, kept=m or None)
    return _next(relay, job, cfg, now)


def _pictures(relay, provider: str, model: str) -> int:
    """The most pictures the model takes in one clip, frames included (Kling O3: 7)."""
    return int(((relay.registry.sheet(provider).get("models") or {}).get(model) or {}).get("imagesMax") or 16)


def _kept(relay, inp: dict, *, tenant: str, n: int) -> list[dict]:
    """The segments a remake keeps, from the earlier move's own record: only a completed move of this agency, of as
    many shots. Every part of joins 1 to N - 1 (a move made before bridges had one segment a join)."""
    from service import ApiError

    remake = remake_of(inp)
    if not remake:
        return []
    old = relay.store.get_job(remake.get("jobId") or "")
    ok = (old and old.get("_tenant") == tenant and old.get("op") == "clip" and old.get("_stage") == "cont"
          and old.get("state") == "completed" and len(shots_of(old["_req"]["input"])) == n)
    if not ok:
        raise ApiError("invalid_input", "That move cannot be remade from a segment: make it again whole.")
    ends = [{**e, "join": e.get("join", i + 1)} for i, e in enumerate(old["_cont"]["ends"])]
    return copy.deepcopy([e for e in ends if e["join"] < int(remake["from"])])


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
    inp = job["_req"]["input"]
    ease = bool(state.get("eases"))
    return steps(len(shots_of(inp)), state.get("kept", 0), bridges_of(inp, ease), ease) + (1 if state.get("remade") else 0)


def _next(relay, job: dict, cfg: dict, now: float) -> dict:
    """Start the next step of the current part: the frame its join lands on (a join after the first), its in-between
    frame (an earlier part of a bridged join), or the part itself."""
    st = job["_cont"]
    part = st["plan"][st["i"]]
    j, p, of = part["join"], part["p"], part["of"]
    inp = job["_req"]["input"]
    frames = frames_of(inp)
    pinned = start_of(inp) == "pin" or st["remade"]
    start = (frames[0] if pinned else None) if j == 1 and p == 1 else st["ends"][-1]["still"]
    if st.get("eases"):  # lands on the storyboard frame itself: nothing redrawn, nothing in between
        land = frames[j] if start is not None else None
        req = segment_request(job, j, start, land, part["seconds"], start is not None, part)
        return _start(relay, job, cfg, now, req, "segment")
    if j == 1:
        land = frames[1] if pinned else None
    elif st.get("landFor") != j:
        return _start(relay, job, cfg, now, redraw_request(job, j - 1, start), "redraw")
    else:
        land = st["land"]
    if p < of:
        if st.get("toFor") != part_name(part):
            return _start(relay, job, cfg, now, between_request(job, part, start, land), "between")
        land = st["to"]
    req = segment_request(job, j, start, land if start is not None else None, part["seconds"], start is not None, part)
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


def _picture(out: dict) -> dict:
    return {"sha256": out["sha256"], "url": out["url"], "mime": out.get("mime") or "image/png"}


def _upgrade(st: dict) -> dict:
    """A move started by the relay before bridges (one segment a join, `k` and `seconds`), as this one runs it."""
    if "plan" in st:
        return st
    k = st["k"]
    parts = [{"join": i + 1, "p": 1, "of": 1, "seconds": s} for i, s in enumerate(st["seconds"])]
    ends = [{**e, "join": e.get("join", i + 1)} for i, e in enumerate(st["ends"])]
    out = {**st, "plan": parts, "ends": ends, "i": (k if st["phase"] == "redraw" else k - 1)}
    if st.get("land") and st["phase"] != "redraw":
        out["landFor"] = k
    return out


def advance(relay, job: dict, cfg: dict, now: float) -> dict:
    st = _upgrade(job["_cont"])
    job = {**job, "_cont": st}
    phase = st["phase"]
    part = st["plan"][st["i"]]
    j, name = part["join"], part_name(part)
    first = j == 1 and part["p"] == 1
    scratch = relay._scratch(job)
    inp = job["_req"]["input"]
    if not st.get("child"):  # its first step could not start yet (the person's jobs were full)
        return _next(relay, job, cfg, now)
    if phase in ("segment", "redraw", "between"):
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
            what = {"segment": f"Segment {name}",
                    "redraw": f"Shot {j + 1}'s frame, redrawn from where segment {j - 1} ended,",
                    "between": f"The frame partway into shot {j + 1} ({part['p']} of {part['of']})"}[phase]
            return _fail(relay, job, "provider_failed", f"{what} could not be made: {end}")
        out = (child.get("outputs") or [{}])[0]
        if phase == "redraw":
            land = _picture(out)
            job = {**job, "_cont": {**st, "land": land, "landFor": j, "redrawn": [*st.get("redrawn", []), land]}}
            return _next(relay, job, cfg, now)
        if phase == "between":
            to = _picture(out)
            job = {**job, "_cont": {**st, "to": to, "toFor": name, "between": [*st.get("between", []), to]}}
            return _next(relay, job, cfg, now)
        key = relay.blobs.key_for_url(out.get("url") or "")
        if relay.stitch is None or key is None or not str(out.get("mime", "")).startswith("video/"):
            return _fail(relay, job, "provider_unavailable", "Reading where a segment ended is not available here.")
        event = {"jobId": job["jobId"], "mode": "seg_end", "key": key, "stillKey": f"{scratch}/end{name}.png",
                 "resultKey": f"{scratch}/end{name}{'p' if st['remade'] and first else ''}.json",
                 **({"holdMax": HOLD_MAX} if st.get("eases") else {})}
        if first and start_of(inp) == "refs" and not st["remade"]:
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
                return _fail(relay, job, "timeout", f"Reading where segment {name} ended took too long. Try again.")
            return relay._with_poll(job)
        if not result.get("ok"):
            return _fail(relay, job, "provider_failed", result.get("error") or f"Segment {name}'s end could not be read.")
        drift = None
        if "firstScore" in result:
            drift = {"firstScore": result["firstScore"], "lastScore": result.get("lastScore"), "min": START_MIN}
            # Judged on the start alone: the end is a moment past frame 2 by design (the camera keeps moving), so a
            # pinned segment's end scores as low against it as a drifted one (live check 2026-12-23); it is kept
            # in the record for the person.
            if result["firstScore"] < START_MIN:  # too far from the drawing
                job = {**job, "_cont": {**st, "remade": True, "drift": {**drift, "remade": True}}}
                return _next(relay, job, cfg, now)
        still_key = f"{scratch}/end{name}.png"
        relay.store.hold(job["_tenant"], result["still"]["sha256"])
        still = {"sha256": result["still"]["sha256"], "url": relay.blobs.public_url(still_key), "mime": "image/png"}
        seg = st["segment"]
        ends = [*st["ends"], {"jobId": st["child"], "join": j, "key": relay.blobs.key_for_url(seg["url"]), "url": seg["url"],
                              "endFrame": result["endFrame"], "trimmed": result.get("trimmed", 0),
                              "held": result.get("held", 0), "spike": result.get("spike"), "still": still}]
        st = {**st, "ends": ends, **({"drift": {**drift, "remade": st["remade"]}} if drift else {})}
        if st["i"] + 1 < len(st["plan"]):
            job = {**job, "_cont": {**st, "i": st["i"] + 1}}
            return _next(relay, job, cfg, now)
        event = {"jobId": job["jobId"], "mode": "chain", "segments": [{"key": e["key"], "endFrame": e["endFrame"]} for e in ends],
                 "outKey": f"{scratch}/move.mp4", "resultKey": f"{scratch}/chain.json",
                 **({"speedMax": SPEED_MAX} if st.get("eases") else {})}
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
    joins = [e["join"] for e in st["ends"]]
    # The frame each later shot really reached: where the last part of the join into it ended.
    reached = [e for i, e in enumerate(st["ends"]) if i + 1 == len(joins) or joins[i + 1] != e["join"]]
    bridged = len(set(joins)) != len(joins)
    record = {
        "windows": windows(inp, result, joins),
        "segments": [{"jobId": e["jobId"], **w, "trimmedFrames": e["trimmed"], "spike": e.get("spike"),
                      **({"heldFrames": e["held"]} if e.get("held") else {}), **({"join": e["join"]} if bridged else {})}
                     for w, e in zip(result["segments"], st["ends"])],
        # What was filmed at each later shot (the storyboard's "From the film").
        "filmed": [{"shot_id": shots[e["join"]].get("id"), "asset": e["still"]} for e in reached],
        "start": "refs" if start_of(inp) == "refs" and not st["remade"] else "pin",
    }
    if st.get("drift"):
        record["drift"] = st["drift"]
    spent = cost_of([relay.store.get_job(j) or {} for j in st["steps"]])
    job = {**job, "cost": {**job["cost"], "confirmed": spent if spent is not None else 0.0, "unknown": spent is None}}
    kind = "mock" if any((relay.store.get_job(j) or {}).get("provider") == "mock" for j in st["steps"]) else "generated"
    # The frames the film reached go after the clip, so the page keeps them as it keeps every output (the storyboard's
    # "From the film"); record.filmed says which shot each is.
    stills = [{**e["still"], "mime": "image/png"} for e in reached]
    return relay._finish(job, "completed", outputs=[output, *stills], kind=kind, continuous=record)


def cancel(relay, job: dict) -> dict:
    """Stop the box: the step running now is cancelled as any job is; what is made stays paid for."""
    child = relay.store.get_job((job.get("_cont") or {}).get("child") or "")
    if child and child.get("state") not in ("completed", "failed", "cancelled", "uncertain"):
        relay.cancel(child)
    spent = cost_of([relay.store.get_job(j) or {} for j in (job.get("_cont") or {}).get("steps") or []])
    job = {**job, "cost": {**job["cost"], "confirmed": spent if spent is not None else 0.0, "unknown": spent is None}}
    return relay._finish(job, "cancelled", paid=True)
