"""Cutdowns and re-aspects of a film (features/campaign-formats.clan, phases 5 and 6): the relay's
`cutdown` op, in three steps (relay-api cutdown.step).

plan     Dex's beat plan for each length, and a crop of each shot for each shape, shown before
         anything renders. `ModelCutter` asks Claude (through the director's model port, as Skye
         does), who looks at three stills of each shot (in, middle, out) and answers which shots
         each length keeps, with a reason, and where the subject is in each still. The relay settles
         the rest, so the plan is the same shape whoever made it:
           windows  fit_windows: the kept shots' windows of their takes, trimmed from their tails
                    (the action's start stays) or grown into their handles, to the length less the
                    end card (a client ad carries no studio card), no window under MIN_WINDOW_S;
           crops    crop_keys: the largest box of the shape inside the take, centred on the subject;
                    a slow pan (keys at in, middle and out) only when the subject moves more than
                    PAN_MOVE of the take's width, else one box on all of it; `cuts` when the subject
                    is wider (or taller) than the box, so Aleph 2 should make the shot's new edges.
         `PassthroughCutter` answers with no model (the local relay, the tests, an agency with
         Claude off): the opening and the payoff first, then evenly through the middle, about
         2.5 s a shot; the subject is the middle 30% of the frame, so a 9:16 crop keeps it and
         nothing is outpainted unless a person asks for it.
render   stitch (mode "cutdown") renders one length at one shape; free. The type layers are drawn
         here into transparent PNGs at the film's size (typeset.py), one per timing, so stitch
         needs no font.
outpaint one take given new edges at targetRatio on Aleph 2: an ordinary paid provider job.

Pure functions; nothing here calls a provider.
"""

from __future__ import annotations

import io
import math
import time
from pathlib import Path

import brief as briefs
import job_context

MIN_WINDOW_S = 1.0    # no shot shorter than this in a cutdown
SHOT_S = 2.5          # the passthrough keeps about one shot for each 2.5 s
PAN_MOVE = 0.10       # a subject that moves more than this share of the take's width gets a pan
FRAME_S = 1 / 24      # stitch's fps
MAX_CUT_SIDE = 1920   # a cutdown is rendered at its delivery size, at most this long
# Aleph 2's targetAspectRatio values (Runway OpenAPI, video_to_video aleph2); 4:5 is made at 3:4 and cropped.
ALEPH_RATIOS = ("16:9", "4:3", "3:2", "1:1", "2:3", "3:4", "9:16", "21:9")
OUTPAINT_PROMPT = ("Continue the scene beyond its edges; keep everything inside exactly as it is. "
                   "Match its light, colour, grain and motion. No text, no letters, no logos.")
PROMPT_VERSION = "cutter.v3"  # cutter.v1 and v2 stay bundled: ModelCutter(port, prompt_version="cutter.v2") rolls back (v2: the brief; v3: the beats' timing, the supers and the brand rules, features/claude-layer.clan)
PURPOSE = "cutdown"
PROMPTS = Path(__file__).parent / "prompts"
MAX_STILLS = 36       # pictures Claude sees for one plan, at most (the model port's own MAX_IMAGES, 20, caps it again)
# The plan is one long look at up to 36 stills: the director's per-click 20 s (two tries, 41 s in all) timed it out every
# time live (UAT round 4, R4-F4). One try of up to CUT_PLAN_S, inside the relay Lambda's 60 s: never past ROOM_S less
# what the stills took to fetch, never under the port's own seconds.
CUT_PLAN_S = 45.0
ROOM_S = 52.0
STILL_PX = 384        # each still's longer side for the plan: enough to place a subject, fewer tokens to read (R4-F4)
# The plan on Opus at medium (features/claude-layer.clan, item 15): it thinks, and the thinking counts against MAX_TOKENS.
PLAN_MAX_TOKENS = 10000
PLAN_EFFORT = "medium"  # absent config.director.efforts.cutdown (owner 2026-12-06: medium for every step)
# A spoken beat's length by the band's rule (writer.rough_seconds): 2.5 words a second, never under MIN_LINE_S.
LINE_KINDS = ("line", "vo")
WORDS_PER_S = 2.5
MIN_LINE_S = 0.5
CENTRE = {"x": 0.35, "y": 0.15, "w": 0.30, "h": 0.70}  # the passthrough's subject, in 0-1 of the frame


def _r(x: float) -> float:
    return round(x + 0.0, 3)


def aleph_ratio(w: float, h: float) -> str:
    """The Aleph 2 ratio a shape is made at: its own, else the nearest (4:5 -> 3:4)."""
    want = math.log(w / h)

    def dist(r: str) -> float:
        a, b = (int(x) for x in r.split(":"))
        return abs(math.log(a / b) - want)
    return min(ALEPH_RATIOS, key=dist)


def same_shape(a: dict, b: dict, tol: float = 0.01) -> bool:
    return abs(math.log(a["w"] / a["h"]) - math.log(b["w"] / b["h"])) <= tol


# ── windows ─────────────────────────────────────────────────────────────────
CLIENT_CARD_MAX_S = 2.0  # the film's own end card in a size: at most this, at least 1 s, a third of the picture


def client_card_s(card_len: float, length_s: float) -> float:
    """How long the film's own end card (the client's) holds in a size of length_s: its own length, at most
    CLIENT_CARD_MAX_S and a third of the length, never under 1 s (features/pt-film-r1.clan;
    web/src/campaign/film.ts clientCardS, the same rule)."""
    return _r(min(card_len, CLIENT_CARD_MAX_S, max(1.0, length_s / 3)))


MIN_PICTURE_S = 3.5   # the picture a size keeps at least: the film's card shortens for it (UAT round 3, R3-F12)
CLIENT_MIN_S = 1.0    # the film's own card at its shortest


def card_length(length_s: float | None, card_len: float | None, has_client: bool | None = None) -> float:
    """How long a size's end card (the film's own, the client's) holds: 0 when it has none; card_len its own length.
    When it would leave under MIN_PICTURE_S of picture, it shortens (to CLIENT_MIN_S at the least). A client ad
    carries no studio card (owner 2026-11-23). web/src/campaign/film.ts cardLength, the same rule."""
    client = card_len is not None if has_client is None else has_client
    if not client:
        return 0.0
    client_s = client_card_s(CLIENT_CARD_MAX_S if card_len is None else card_len, length_s if length_s is not None else math.inf)
    if length_s is None:
        return client_s
    short = MIN_PICTURE_S - (length_s - client_s)
    if short > 1e-6:
        client_s -= min(short, max(0.0, client_s - CLIENT_MIN_S))
    return _r(client_s)


def fit_windows(shots: list[dict], keep: set[str], length_s: float) -> tuple[list[dict], float]:
    """The kept shots' windows, in cut order, fitted to length_s less the end card; and how far over
    (a positive number) or short (negative) the windows still are when they cannot fit.

    shots: [{shotId, inS, outS, takeS?, endCard?}] (the master's windows). The end card shot is the film's
    own card (the client's), never a window: the render draws it (input clientCard) and its length (outS - inS)
    comes off the length too (features/pt-film-r1.clan); on a short size it shortens so the picture keeps
    MIN_PICTURE_S (card_length). Too long: every window is trimmed from its tail by the same share,
    none under MIN_WINDOW_S (or its own length, when shorter). Too short: windows grow into their
    handles (the take after outS) by the same share."""
    client = next((s for s in shots if s.get("endCard")), None)
    client_s = card_length(length_s, float(client["outS"]) - float(client.get("inS") or 0) if client else None)
    target = max(MIN_WINDOW_S, length_s - client_s)
    kept = [s for s in shots if s["shotId"] in keep and not s.get("endCard")]
    if not kept:
        return [], -target
    slots = [max(FRAME_S, float(s["outS"]) - float(s.get("inS") or 0)) for s in kept]
    total = sum(slots)
    lengths = list(slots)
    if total > target + 1e-6:
        floor = [min(MIN_WINDOW_S, sl) for sl in slots]
        fixed: set[int] = set()
        for _ in range(len(kept)):
            free = [i for i in range(len(kept)) if i not in fixed]
            room = target - sum(floor[i] for i in fixed)
            k = room / sum(slots[i] for i in free) if free else 0
            low = [i for i in free if slots[i] * k < floor[i]]
            if not low:
                for i in free:
                    lengths[i] = slots[i] * k
                break
            for i in low:
                fixed.add(i)
                lengths[i] = floor[i]
        else:
            lengths = floor
    elif total < target - 1e-6:
        handles = [max(0.0, float(s.get("takeS") or s["outS"]) - float(s["outS"])) for s in kept]
        spare = sum(handles)
        grow = min(spare, target - total)
        if spare > 0:
            lengths = [sl + grow * hd / spare for sl, hd in zip(slots, handles)]
    out = []
    for s, ln in zip(kept, lengths):
        ins = float(s.get("inS") or 0)
        out.append({"shotId": s["shotId"], "inS": _r(ins), "outS": _r(ins + max(FRAME_S, ln))})
    over = sum(w["outS"] - w["inS"] for w in out) - target
    return out, _r(over)


def passthrough_keep(shots: list[dict], length_s: float) -> dict[str, str]:
    """Which shots a length keeps with no model, and why: about one shot each SHOT_S. One shot: the
    payoff (the last before the end card). More: the opening and the payoff, then evenly between."""
    body = [s for s in shots if not s.get("endCard")]
    if not body:
        return {}
    # The opening and the payoff always, when there are two shots or more (UAT round 4, R4-F4: a 6 s kept the payoff
    # alone, 2.0 s of picture, while saying it kept the opening and the payoff); fit_windows trims them to the length.
    n = max(1 if len(body) == 1 else 2, min(len(body), round(length_s / SHOT_S)))
    if n >= len(body):
        return {s["shotId"]: "Kept: the whole film fits this length." for s in body}
    if n == 1:
        return {body[-1]["shotId"]: "The payoff: one idea, then the end card."}
    picks = {0: "The opening: it sets up the idea and shows the brand early.",
             len(body) - 1: "The payoff before the end card."}
    for j in range(1, n - 1):
        i = round(j * (len(body) - 1) / (n - 1))
        picks.setdefault(i, "Kept for the story's middle.")
    return {body[i]["shotId"]: why for i, why in picks.items()}


def settle_lengths(shots: list[dict], answers: list[dict], lengths: list[float], fill: bool = False) -> list[dict]:
    """Each length's beats: every shot of the master, kept or dropped with a reason, the kept ones with
    their fitted windows. `answers`: [{lengthS, why?, beats: [{shotId, keep, why}]}] from the model or the
    passthrough; a shot the answer leaves out is dropped; a length it leaves out keeps the passthrough's. `fill` (the
    passthrough's own plan, and any length it fills in): a plan short of its length keeps more shots. Dex's own short
    plan is left as he chose it; the sheet says it comes out short."""
    out = []
    ids = {s["shotId"] for s in shots}
    for length in lengths:
        ans = next((a for a in answers if abs(float(a.get("lengthS", -1)) - length) < 0.5), None)
        simple = fill
        if ans is None:
            reasons = passthrough_keep(shots, length)
            ans = {"lengthS": length, "beats": [{"shotId": k, "keep": True, "why": v} for k, v in reasons.items()]}
            simple = True
        said = {b["shotId"]: b for b in ans.get("beats") or [] if b.get("shotId") in ids}
        keep = {k for k, b in said.items() if b.get("keep")}
        windows, over = fit_windows(shots, keep, length)
        # A plan whose kept shots, grown into their handles, still leave the picture short of the length keeps more
        # shots, longest first, so the file is the size's length (UAT round 4, R4-F4: a 6 s came out 4.5 s).
        added: set[str] = set()
        spare = sorted((s for s in shots if not s.get("endCard") and s["shotId"] not in keep),
                       key=lambda s: -(float(s["outS"]) - float(s.get("inS") or 0)))
        while simple and over < -FRAME_S and spare:
            pick = spare.pop(0)
            keep.add(pick["shotId"])
            added.add(pick["shotId"])
            windows, over = fit_windows(shots, keep, length)
        # Never cut inside a spoken line (features/claude-layer.clan, item 6): a window that would is held to the line's
        # end where the take has it; otherwise its reason says so.
        windows, held, added_s = hold_lines(shots, windows)
        over = _r(over + added_s)
        win = {w["shotId"]: w for w in windows}
        beats = []
        for s in shots:
            if s.get("endCard"):
                continue
            b = said.get(s["shotId"])
            w = win.get(s["shotId"])
            why = ("Kept to fill the length." if s["shotId"] in added and w
                   else (b or {}).get("why") or ("Dropped to fit the length." if not w else "Kept."))
            if w and held.get(s["shotId"]):
                note = held[s["shotId"]]
                why = f"{why[:max(0, 299 - len(note))].rstrip()} {note}".strip()
            beats.append({"shotId": s["shotId"], "keep": bool(w), "why": why[:300],
                          "inS": w["inS"] if w else _r(float(s.get("inS") or 0)),
                          "outS": w["outS"] if w else _r(float(s["outS"]))})
        why = (ans.get("why") or "")[:300]
        if over > FRAME_S:
            why = f"{why} Over by {over:.1f} s: drop a beat.".strip()
        elif over < -FRAME_S:
            why = f"{why} The shots run {-over:.1f} s short of this length: the film comes out shorter.".strip()
        entry = {"lengthS": length, "beats": beats}
        if why:
            entry["why"] = why[:400]
        out.append(entry)
    return out


def line_span(beat: dict) -> tuple[float, float]:
    """A spoken beat's span in shot time: from its at_s for as long as its words take at WORDS_PER_S (writer's rule)."""
    start = float(beat.get("at_s") or 0)
    return start, start + max(MIN_LINE_S, len(str(beat.get("text") or "").split()) / WORDS_PER_S)


def hold_lines(shots: list[dict], windows: list[dict]) -> tuple[list[dict], dict[str, str], float]:
    """The windows with none ending inside a spoken line or VO (a `line` or `vo` beat, in shot time from the shot's
    inS): such a window is held to the line's end when the take has it (its handles), and its shot's reason says so;
    when the take ends first, the window stays and the reason says it cuts into a line. Returns the windows, a note
    per shot, and the seconds the holds added."""
    by_id = {s["shotId"]: s for s in shots}
    out, notes, added = [], {}, 0.0
    for w in windows:
        s = by_id.get(w["shotId"]) or {}
        ins = float(s.get("inS") or 0)
        take_end = float(s.get("takeS") or s.get("outS") or w["outS"])
        out_s = float(w["outS"])
        note = None
        for b in sorted((b for b in s.get("beats") or [] if b.get("kind") in LINE_KINDS), key=lambda b: float(b.get("at_s") or 0)):
            a, z = (ins + t for t in line_span(b))
            if not (a < out_s - FRAME_S and z > out_s + FRAME_S):
                continue
            words = " ".join(str(b.get("text") or "").split())
            said = f"\u201c{words[:60]}{'…' if len(words) > 60 else ''}\u201d"
            if z <= take_end + 1e-6:
                added += z - out_s
                out_s = z
                note = f"Held to the end of the line {said}."
            else:
                note = f"Cuts into a line: {said} runs past the end of the take."
                break
        out.append({**w, "outS": _r(out_s)} if out_s != float(w["outS"]) else w)
        if note:
            notes[w["shotId"]] = note
    return out, notes, _r(added)


# ── crops ───────────────────────────────────────────────────────────────────
def crop_box(tw: float, th: float, aw: float, ah: float, cx: float, cy: float) -> dict:
    """The largest box of shape aw:ah inside a tw x th take, centred on (cx, cy) as far as it can be."""
    r = aw / ah
    if tw / th > r:
        h, w = th, th * r
    else:
        w, h = tw, tw / r
    x = min(max(cx - w / 2, 0.0), tw - w)
    y = min(max(cy - h / 2, 0.0), th - h)
    return {"x": _r(x), "y": _r(y), "w": _r(w), "h": _r(h)}


def _union(boxes: list[dict]) -> dict:
    x0 = min(b["x"] for b in boxes)
    y0 = min(b["y"] for b in boxes)
    x1 = max(b["x"] + b["w"] for b in boxes)
    y1 = max(b["y"] + b["h"] for b in boxes)
    return {"x": x0, "y": y0, "w": x1 - x0, "h": y1 - y0}


def crop_keys(take: dict, aspect: dict, subjects: list[dict]) -> tuple[list[dict], dict, bool]:
    """(keys, subject union, cuts) for one shot at one shape. subjects: the subject box at in, middle and
    out (take pixels; one or more). A shape the take already has needs no crop."""
    tw, th = float(take["w"]), float(take["h"])
    if same_shape(take, aspect):
        whole = {"x": 0.0, "y": 0.0, "w": tw, "h": th}
        return [{"at": 0.0, "box": whole}], _union(subjects) if subjects else whole, False
    subjects = subjects or [{"x": CENTRE["x"] * tw, "y": CENTRE["y"] * th, "w": CENTRE["w"] * tw, "h": CENTRE["h"] * th}]
    union = _union(subjects)
    boxes = [crop_box(tw, th, aspect["w"], aspect["h"], b["x"] + b["w"] / 2, b["y"] + b["h"] / 2) for b in subjects]
    w, h = boxes[0]["w"], boxes[0]["h"]
    cuts = any(b["w"] > w * 1.02 or b["h"] > h * 1.02 for b in subjects)
    moves = max(b["x"] for b in boxes) - min(b["x"] for b in boxes) + max(b["y"] for b in boxes) - min(b["y"] for b in boxes)
    if len(boxes) > 1 and moves > PAN_MOVE * tw:
        ats = [0.0, 0.5, 1.0] if len(boxes) == 3 else [0.0, 1.0]
        keys = [{"at": a, "box": b} for a, b in zip(ats, boxes)]
    else:
        keys = [{"at": 0.0, "box": crop_box(tw, th, aspect["w"], aspect["h"], union["x"] + union["w"] / 2, union["y"] + union["h"] / 2)}]
    return keys, {k: _r(v) for k, v in union.items()}, cuts


def settle_crops(shots: list[dict], aspects: list[dict], subjects: dict[str, list[dict]]) -> list[dict]:
    """A crop for every shot (but the end card) at every shape. subjects: shotId -> boxes in 0-1 of the
    frame (in, middle, out), as the model saw them; a shot it did not answer gets the middle."""
    out = []
    for s in shots:
        if s.get("endCard"):
            continue
        take = s.get("takeSize") or {"w": 1920, "h": 1080}
        seen = [{"x": b["x"] * take["w"], "y": b["y"] * take["h"], "w": b["w"] * take["w"], "h": b["h"] * take["h"]}
                for b in subjects.get(s["shotId"]) or [] if b.get("w", 0) > 0 and b.get("h", 0) > 0]
        for a in aspects:
            keys, union, cuts = crop_keys(take, a, seen)
            why = ("A crop would cut the subject." if cuts
                   else "A slow pan follows the subject." if len(keys) > 1
                   else "Cropped round the subject." if seen else "Cropped round the middle.")
            out.append({"shotId": s["shotId"], "aspect": {"w": a["w"], "h": a["h"]}, "keys": keys, "subject": union,
                        "cuts": cuts, "why": why})
    return out


# ── the cutter ──────────────────────────────────────────────────────────────
def output_schema() -> dict:
    """What the model answers: beats per length, and the subject in each still (0-1 of the frame)."""
    box = {"type": "object", "properties": {k: {"type": "number", "minimum": 0, "maximum": 1} for k in "xywh"},
           "required": list("xywh"), "additionalProperties": False}
    return {
        "type": "object",
        "properties": {
            "lengths": {"type": "array", "maxItems": 8, "items": {
                "type": "object",
                "properties": {"lengthS": {"type": "number"}, "why": {"type": "string", "maxLength": 400},
                               "beats": {"type": "array", "maxItems": 100, "items": {
                                   "type": "object",
                                   "properties": {"shotId": {"type": "string"}, "keep": {"type": "boolean"},
                                                  "why": {"type": "string", "maxLength": 300}},
                                   "required": ["shotId", "keep", "why"], "additionalProperties": False}}},
                "required": ["lengthS", "beats"], "additionalProperties": False}},
            "subjects": {"type": "array", "maxItems": 100, "items": {
                "type": "object",
                "properties": {"shotId": {"type": "string"}, "boxes": {"type": "array", "maxItems": 3, "items": box}},
                "required": ["shotId", "boxes"], "additionalProperties": False}},
            "briefFlags": {"type": "array", "maxItems": 6, "items": {
                "type": "object",
                "properties": {"kind": {"enum": ["mandatory", "dont"]}, "line": {"type": "string", "maxLength": 120},
                               "note": {"type": "string", "maxLength": 300}},
                "required": ["kind", "line", "note"], "additionalProperties": False}},
            "rationale": {"type": "string", "maxLength": 2000},
        },
        "required": ["lengths", "subjects"],
        "additionalProperties": False,
    }


def _shots_of(cut: dict) -> list[dict]:
    return [{k: v for k, v in s.items() if k != "stills"} for s in cut["shots"]]


def _settle(cut: dict, answer: dict, fill: bool = False) -> dict:
    shots = _shots_of(cut)
    lengths = [float(x) for x in cut["lengths"]]
    aspects = [a for a in cut.get("aspects") or []]
    subjects = {s["shotId"]: s.get("boxes") or [] for s in answer.get("subjects") or []}
    return {"lengths": settle_lengths(shots, answer.get("lengths") or [], lengths, fill),
            "crops": settle_crops(shots, aspects, subjects)}


class PassthroughCutter:
    """No model: the passthrough's beats and the middle of every frame (the local relay; the tests)."""

    model = "passthrough"
    prompt_version = PROMPT_VERSION
    sees_images = False

    def plan(self, req: dict, fetch=None, **_) -> dict:
        cut = req["input"]["cutdown"]
        shots = _shots_of(cut)
        answers = []
        for length in cut["lengths"]:
            reasons = passthrough_keep(shots, float(length))
            answers.append({"lengthS": float(length), "beats": [
                {"shotId": s["shotId"], "keep": s["shotId"] in reasons,
                 "why": reasons.get(s["shotId"], f"Dropped to fit {float(length):g} s.")} for s in shots if not s.get("endCard")]})
        out = _settle(cut, {"lengths": answers, "subjects": []}, fill=True)
        out["rationale"] = "passthrough: no model; the opening and the payoff first, the middle of each frame kept."
        return out


class ModelCutter:
    """Dex on the director's model port: beats and the subject in each still."""

    prompt_version = PROMPT_VERSION
    sees_images = True

    def __init__(self, port, prompt_dir: Path = PROMPTS, prompt_version: str = PROMPT_VERSION, model=None):
        """`model`: the id to ask, read at each plan (make() passes the director's per-click model, Opus); None: the
        port's own route (the tests)."""
        self.port = port
        self._model = model
        self.prompt_version = prompt_version
        self.system = (prompt_dir / f"{prompt_version}.md").read_text()
        self.schema = output_schema()

    @property
    def model(self) -> str:
        if self._model:
            return self._model()
        return getattr(self.port, "vision_model", None) or getattr(self.port, "model", "unknown")

    def plan(self, req: dict, fetch=None, *, effort: str | None = None) -> dict:
        """`effort`: config.director.efforts.cutdown, else PLAN_EFFORT."""
        from cards import downscale
        from director.model import Usage

        from director.model import MAX_IMAGES

        started = time.monotonic()
        cut = req["input"]["cutdown"]
        images, payload_shots = [], []
        # What a call may carry: one length's worth for any film (a long cut is sampled, never refused).
        limit = min(MAX_STILLS, MAX_IMAGES)
        chosen = pick_stills([len(s.get("stills") or []) for s in cut["shots"]], limit)
        for s, take in zip(cut["shots"], chosen):
            seen = []
            for i, still in enumerate(s.get("stills") or []):
                if i not in take:
                    continue
                if fetch is None or len(images) >= limit:
                    break
                try:
                    media_type, data = downscale(fetch(still["url"]), STILL_PX)
                except Exception:
                    continue
                images.append({"media_type": media_type, "data": data})
                seen.append({"picture": len(images), "at": ("in", "middle", "out")[min(i, 2)]})
            payload_shots.append({**{k: v for k, v in s.items() if k != "stills"}, "pictures": seen})
        payload = {"shots": payload_shots, "lengths": cut["lengths"],
                   "aspects": [f"{a['w']}:{a['h']}" for a in cut.get("aspects") or []]}
        # The film's on-screen words and when they show, in master time (each shot keeps its own timed beats).
        if cut.get("supers"):
            payload["supers"] = cut["supers"]
        # The brand's rules and imagery, cut to the cutdown budget (job_context.py).
        ctx = job_context.for_op("cutdown", {"context": req["input"]["context"]} if req["input"].get("context") else {})
        if ctx.get("context"):
            payload["context"] = ctx["context"]
        # A linked brief, cut to the cutdown's budget (features/brief-node.clan): its mandatories first.
        briefed = briefs.for_op("cutdown", {"brief": req["input"].get("brief")} if req["input"].get("brief") else {})
        if briefed.get("brief"):
            payload["brief"] = briefed["brief"]
        t0 = time.monotonic()
        usage = Usage()
        port = plan_port(self.port, ROOM_S - (t0 - started))
        try:
            # One try of up to CUT_PLAN_S (live R4-F4: the call timed out on the client at 20 s twice). On the per-click
            # model (Opus) at medium unless config says otherwise (features/claude-layer.clan, item 15).
            model = self._model() if self._model else None
            answer = port.call(PURPOSE, self.system, payload, self.schema, usage=usage,
                               attribution=req.get("jobId", PURPOSE), images=images or None, vision=bool(images),
                               max_tokens=PLAN_MAX_TOKENS, effort=effort or PLAN_EFFORT,
                               **({"model": model} if model else {}))
        except Exception as e:
            # What Dex spent before it failed is still Claude's cost on this job (F21; R4-F4 had none).
            e.usage = {"input_tokens": getattr(usage, "input_tokens", 0), "output_tokens": getattr(usage, "output_tokens", 0)}
            raise
        out = _settle(cut, answer)
        flags = {"briefFlags": answer["briefFlags"]} if answer.get("briefFlags") else {}
        briefs.settle_flags(flags, payload)
        out.update(flags)
        out["rationale"] = (answer.get("rationale") or "")[:2000]
        out["_latencyMs"] = round((time.monotonic() - t0) * 1000)
        out["_usage"] = {"input_tokens": getattr(usage, "input_tokens", 0), "output_tokens": getattr(usage, "output_tokens", 0)}
        return out


def pick_stills(counts: list[int], limit: int) -> list[list[int]]:
    """Which of each shot's stills (counts[i] of them: in, middle, out) the plan looks at, `limit` pictures at most:
    every one when they fit (UAT walkthrough 2026-11-21: a 9-shot film sent 27 stills, over the model's 20-image limit,
    and Dex fell back to an opening and payoff cut). Else the same number of each shot, as many as fit (the in and
    out, then the middle alone), and past one a shot the shots are sampled evenly, the first and the last kept."""
    n = len(counts)
    if sum(counts) <= limit:
        return [list(range(c)) for c in counts]
    per = limit // n if n else 0
    out: list[list[int]] = [[] for _ in counts]
    if per >= 1:
        for i, c in enumerate(counts):
            if c <= 0:
                continue
            if per >= 3:
                out[i] = list(range(c))[:per]
            elif per == 2 and c >= 2:
                out[i] = [0, c - 1]
            else:
                out[i] = [min(1, c - 1)]
        return out
    have = [i for i, c in enumerate(counts) if c > 0]
    if len(have) > limit and limit > 0:
        step = (len(have) - 1) / max(1, limit - 1)
        have = sorted({have[round(k * step)] for k in range(limit)})
    for i in have[:limit]:
        out[i] = [min(1, counts[i] - 1)]
    return out


def plan_port(port, room_s: float):
    """The model port for one cut plan: one try of up to CUT_PLAN_S, inside the room left (R4-F4). A port with no
    timeout of its own (a test double) is used as it is."""
    import copy

    from director.model import AnthropicWire
    base = getattr(port, "timeout", None)
    if not isinstance(base, (int, float)):
        return port
    seconds = max(float(base), min(CUT_PLAN_S, room_s))
    if seconds <= base:
        return port
    out = copy.copy(port)
    out.timeout = seconds
    wire = getattr(port, "wire", None)
    client = getattr(wire, "client", None)
    if isinstance(wire, AnthropicWire) and client is not None and hasattr(client, "with_options"):
        one = copy.copy(wire)
        one.client = client.with_options(max_retries=0)
        out.wire = one
    return out


def make(director) -> PassthroughCutter | ModelCutter:
    """Dex's cutter on the director's model port, or the passthrough when the relay has no model."""
    inner = getattr(director, "director", director)
    port = getattr(inner, "port", None)
    return PassthroughCutter() if port is None else ModelCutter(port, model=lambda: inner.per_click_model)


# ── type layers for a film ──────────────────────────────────────────────────
def layer_pngs(layers: list[dict], size: tuple[int, int], fetch=None) -> list[tuple[bytes, float | None, float | None]]:
    """The film's type layers as transparent PNGs at its size, one per timing: (png, fromS, toS). Layers
    with no timing are drawn together on one."""
    from PIL import Image

    import typeset

    groups: dict[tuple, list[dict]] = {}
    for layer in layers:
        key = (layer.get("fromS"), layer.get("toS"))
        groups.setdefault(key, []).append(layer)
    out = []
    for (a, b), group in groups.items():
        img = Image.new("RGBA", size, (0, 0, 0, 0))
        if not typeset.draw(img, group, fetch):
            continue
        buf = io.BytesIO()
        img.save(buf, format="PNG")
        out.append((buf.getvalue(), a, b))
    return out


def cut_size(delivery: dict, aspect: dict | None = None) -> tuple[int, int]:
    """The size a cutdown renders at: its delivery size, at most MAX_CUT_SIDE long, even sides."""
    w, h = int(delivery["width"]), int(delivery["height"])
    k = min(1.0, MAX_CUT_SIDE / max(w, h))
    return max(2, int(w * k) // 2 * 2), max(2, int(h * k) // 2 * 2)
