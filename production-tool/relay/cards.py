"""Character cards: what each reference picture shows, in a few words (features/character-cards.clan).

A card is 2-4 short factual lines about one picture (who or what, shape, colours, clothing or markings,
style, pose or view), written by one vision call (CARD_MODEL, Sonnet 5.5, or config director.cardModel;
the picture downscaled to about 768 px) the first time a job sends that picture as a ref. Dex reads the
cards of the refs it is not shown (it sees the pictures a job is about since features/claude-layer.clan),
and History's "What the director saw" shows them. It is cached for good under `cards/<hex>.json` in the relay's blob store
(the hex of the picture's sha256), and in memory, so a picture is looked at once, ever.

`Cards.attach(refs)` gives the refs a job sends (after names.fit_refs) their `card`:

- cached cards at once; missing ones made in parallel, all within one budget (6 s);
- a card not ready in time is skipped for this job. Where the relay lives on (the local dev server,
  `background=True`) the call carries on and the next job finds it. On Lambda (`background=False`)
  the call's own timeout is the budget, so nothing outlives the response by more than a moment, and
  the card is simply made on the next job;
- no model, a picture that is not ours, a vision error or a timeout: no card. A card never fails a job.

A storyboard's own frame offered to a frame or a redraw (role `composition`, features/pt-storyboard-continuity.clan, with
`frames=True`) gets a frame card instead: who is where, how full the place is, the props' state, any screen, where the
camera stands. It is made, cached and budgeted the same way, under its own key (`cards/frame-<hex>.json`), so a picture
that is also a character's reference keeps both cards.

Cost and latency go through the model port's usage and metrics (purpose `character_card`), plus one
`cards` line per job.
"""

from __future__ import annotations

import base64
import io
import json
import logging
import threading
import time
from concurrent.futures import Future, ThreadPoolExecutor, wait
from dataclasses import dataclass, field

from director.metrics import emit
from director.model import ModelError, Usage

log = logging.getLogger("relay.cards")

PURPOSE = "character_card"
KINDS = ("character", "object", "setting", "style", "other")
BUDGET_S = 6.0
# The pictures one job carries: its refs (relay-api JobInput.refs maxItems 14) and its candidates (JobInput.offered, up to
# its op's opReads `offers`, picks.OFFERS: features/pt-claude-picks.clan). A cached card costs nothing; new ones are made NEW_AT_ONCE at a time,
# and a card not ready within BUDGET_S sits out this job (the candidate is named in the director's `left`).
MAX_PER_JOB = 14 + 40
NEW_AT_ONCE = 14
SIDE_PX = 768
MAX_LINES = 4
MAX_LINE = 160
MEMO_MAX = 4096
# The cards' own model (features/claude-layer.clan): never the director's per-click model, which moved to Opus 5.5.
CARD_MODEL = "eu.anthropic.claude-sonnet-5-5"
# Sonnet 5.5 per token ($2 / $10 per million, agent_cost.py): an estimate for the log, not a bill.
USD_IN, USD_OUT = 2.0 / 1_000_000, 10.0 / 1_000_000

SYSTEM = """You write a character card: a short, factual description of one picture, for a director who cannot see it.

Write 2 to 4 short lines, each one plain fact about what is visible:
- who or what it is (a character, an object, a place, a style sample, a texture);
- shape and proportions;
- colours;
- clothing, markings or surface;
- the drawing or rendering style (rough pencil sketch, flat 2D, photo, 3D render);
- the pose or view (front, side, three-quarter, back) when it has one.

In a rough sketch, name each shape by what it plainly stands for (a rough ring or circle in the sky is the sun, a triangle on a box is a roof), never by its geometry (no "pentagon").

Describe only what is in the picture. No names, no story, no guesses about intent, no praise. Do not repeat any text written in the picture except to say that it has writing.

`kind` is what the picture mainly is: character (a person, animal or creature), object (a thing or prop), setting (a place or scene), style (a sample of a look or rendering), other (a texture, pattern, palette or anything else)."""

# The frame card (features/pt-storyboard-continuity.clan): what Dex needs to choose an earlier frame for a later one.
FRAME_ROLE = "composition"
FRAME_KIND = "setting"
FRAME_LINES = 5
FRAME_LINE = 150
FRAME_SYSTEM = """You write a frame card: a short, factual description of one storyboard frame, for a director who cannot see it and must decide whether a later frame should follow on from it.

Write 3 to 5 short lines, each one plain fact about what is visible:
- who is where: each person by what they look like and wear, and where they are in the frame (left, centre, right, foreground, behind the bar);
- how full the place is: empty, a few people, or a crowd of unnamed people in the background;
- the props and their state (a coat on a stool, a full or empty glass, a door open or shut);
- any screen or sign and what it shows, in a few words, without quoting its text;
- the place and where the camera stands: its size (wide, medium, close, insert) and angle.

Describe only what is in the picture. No names, no story, no guesses about intent, no praise. Do not repeat any text written in the picture except to say that it has writing.

`kind` is what the picture mainly is: almost always setting (a scene); character only when one person fills the frame, object only for a close insert of a thing."""

SCHEMA = {
    "type": "object",
    "properties": {
        "card": {"type": "string", "minLength": 1, "maxLength": 800,
                 "description": "2-4 short factual lines, one per line."},
        "kind": {"enum": list(KINDS)},
    },
    "required": ["card", "kind"],
    "additionalProperties": False,
}


def card_key(sha256: str, frame: bool = False) -> str:
    hex_ = sha256.removeprefix("sha256:")
    return f"cards/frame-{hex_}.json" if frame else f"cards/{hex_}.json"


def tidy(text: str, frame: bool = False) -> str:
    """At most 4 lines of at most 160 characters (a frame card 5 of 150), no blank lines, no bullets."""
    most, longest = (FRAME_LINES, FRAME_LINE) if frame else (MAX_LINES, MAX_LINE)
    lines = [ln.strip().lstrip("-•* ").strip() for ln in (text or "").splitlines()]
    lines = [ln[:longest].rstrip() for ln in lines if ln][:most]
    return "\n".join(lines)


def _memo_key(sha256: str, frame: bool) -> str:
    return f"frame:{sha256}" if frame else sha256


def downscale(data: bytes, side: int = SIDE_PX) -> tuple[str, str]:
    """The picture as a JPEG whose longer side is at most `side` px, base64: (media_type, data).
    Transparency goes on white (a drawing's empty canvas). Raises on bytes that are not a picture."""
    from PIL import Image

    im = Image.open(io.BytesIO(data))
    im.seek(0)
    im.thumbnail((side, side))
    if im.mode in ("RGBA", "LA", "P"):
        im = im.convert("RGBA")
        bg = Image.new("RGB", im.size, (255, 255, 255))
        bg.paste(im, mask=im.getchannel("A"))
        im = bg
    elif im.mode != "RGB":
        im = im.convert("RGB")
    out = io.BytesIO()
    im.save(out, "JPEG", quality=85)
    return "image/jpeg", base64.b64encode(out.getvalue()).decode()


@dataclass
class Attached:
    """What attach() did for one job."""
    refs: list[dict]
    cards: list[dict] = field(default_factory=list)   # [{sha256, card, kind}] in ref order, one per picture
    cached: int = 0
    made: int = 0
    late: int = 0
    failed: int = 0
    ms: int = 0


class Cards:
    def __init__(self, port, blobs, model, *, budget_s: float = BUDGET_S, background: bool = True):
        """`port`: a ModelPort (director/model.py). `model`: the model id, or a callable giving it
        (the director's per-click model, which config.json may change). `background`: a late card
        may finish after the job goes on (a long-lived process); False on Lambda."""
        self.port, self.blobs, self.budget_s, self.background = port, blobs, budget_s, background
        self._model = model if callable(model) else (lambda: model)
        self.config_model: str | None = None   # config director.cardModel (use_config)
        self._memo: dict[str, dict] = {}
        self._inflight: dict[str, Future] = {}
        self._lock = threading.Lock()
        self._pool = ThreadPoolExecutor(max_workers=NEW_AT_ONCE, thread_name_prefix="card")

    def use_config(self, director: dict | None) -> None:
        """config.json's director block: cardModel, when set; removing it comes back to CARD_MODEL."""
        self.config_model = (director or {}).get("cardModel") or None

    # ── one picture ────────────────────────────────────────────────────────
    def cached(self, sha256: str, frame: bool = False) -> dict | None:
        key = _memo_key(sha256, frame)
        with self._lock:
            hit = self._memo.get(key)
        if hit:
            return hit
        try:
            got = self.blobs.get_json(card_key(sha256, frame))
        except Exception:
            log.exception("reading the card for %s failed", sha256)
            return None
        if got and got.get("card"):
            self._remember(key, got)
            return got
        return None

    def _remember(self, sha256: str, card: dict) -> None:
        with self._lock:
            if len(self._memo) >= MEMO_MAX:
                self._memo.pop(next(iter(self._memo)))
            self._memo[sha256] = card

    def _make(self, sha256: str, url: str, job_id: str, usage: Usage, frame: bool = False) -> tuple[dict | None, bool]:
        """(card, made by this call): the store's card, else one vision call. (None, False) when
        the picture is not ours. `frame`: a frame card (FRAME_SYSTEM), under its own key."""
        hit = self.cached(sha256, frame)
        if hit:
            return hit, False
        if self.blobs.key_for_url(url) is None:
            return None, False  # only pictures in our own store: never an outside fetch on a job's clock
        media_type, data = downscale(self.blobs.fetch(url))
        model = self._model()
        out = self.port.call(PURPOSE, FRAME_SYSTEM if frame else SYSTEM, {"picture": "the attached image"}, SCHEMA, usage=usage,
                             attribution=job_id or PURPOSE, images=[{"media_type": media_type, "data": data}],
                             vision=True, model=model, max_tokens=400,
                             headers={"X-Napkin-Handler": PURPOSE, "X-Napkin-Job": job_id or "-"})
        text = tidy(out["card"], frame)
        if not text:
            raise ModelError("the card came back empty", "invalid_output")
        card = {"sha256": sha256, "card": text, "kind": out["kind"], "model": model}
        if frame:
            card["frame"] = True
        self.blobs.put(card_key(sha256, frame), json.dumps(card).encode(), "application/json")
        self._remember(_memo_key(sha256, frame), card)
        return card, True

    def _start(self, sha256: str, url: str, job_id: str, usage: Usage, frame: bool = False) -> tuple[Future, bool]:
        """The future for this picture's card, and whether this job started it."""
        key = _memo_key(sha256, frame)
        with self._lock:
            f = self._inflight.get(key)
            if f is not None:
                return f, False  # another job is already looking at this picture
            f = self._pool.submit(self._make, sha256, url, job_id, usage, frame)
            self._inflight[key] = f
        f.add_done_callback(lambda _f, k=key: self._done(k))
        return f, True

    def _done(self, sha256: str) -> None:
        with self._lock:
            self._inflight.pop(sha256, None)

    # ── one job ────────────────────────────────────────────────────────────
    def attach(self, refs: list[dict], job_id: str = "", frames: bool = False) -> Attached:
        """A copy of `refs` with `card` on each ref whose card is ready within the budget. `frames`
        (flags.storyboardContinuity): a ref with role `composition` (a storyboard's own frame) gets a frame card."""
        t0 = time.monotonic()
        usage = Usage()
        pictures: dict[str, tuple[str, str, bool]] = {}   # memo key -> (sha256, url, frame card)
        for r in refs[:MAX_PER_JOB]:
            a = r.get("asset") or {}
            if isinstance(a.get("sha256"), str) and isinstance(a.get("url"), str):
                frame = frames and r.get("role") == FRAME_ROLE
                pictures.setdefault(_memo_key(a["sha256"], frame), (a["sha256"], a["url"], frame))
        ready: dict[str, dict] = {}
        futures: dict[str, Future] = {}
        mine: set[str] = set()
        res = Attached(refs=refs)
        for key, (sha, url, frame) in pictures.items():
            with self._lock:
                hit = self._memo.get(key)
            if hit:
                ready[key] = hit
                res.cached += 1
            else:
                futures[key], started = self._start(sha, url, job_id, usage, frame)
                if started:
                    mine.add(key)
        if futures:
            done, _ = wait(futures.values(), timeout=self.budget_s)
            for key, f in futures.items():
                if f not in done:
                    res.late += 1
                    continue
                try:
                    card, made = f.result()
                except Exception as e:
                    res.failed += 1
                    log.warning("job %s: no card for %s (%s: %s)", job_id, key, getattr(e, "kind", type(e).__name__), e)
                    continue
                if card is None:
                    res.failed += 1
                    continue
                ready[key] = card
                if made and key in mine:  # this job paid for it
                    res.made += 1
                else:
                    res.cached += 1
        out = []
        for r in refs:
            sha = (r.get("asset") or {}).get("sha256")
            card = ready.get(_memo_key(sha, frames and r.get("role") == FRAME_ROLE)) if isinstance(sha, str) else None
            out.append({**r, "card": card["card"]} if card else dict(r))
        for key, (sha, _, frame) in pictures.items():
            if key in ready:
                res.cards.append({"sha256": sha, "card": ready[key]["card"],
                                  "kind": FRAME_KIND if frame else ready[key]["kind"]})
        res.refs = out
        res.ms = int((time.monotonic() - t0) * 1000)
        if pictures:
            usd = usage.input_tokens * USD_IN + usage.output_tokens * USD_OUT
            log.info("cards %s: %d pictures, %d cached, %d made, %d late, %d failed in %d ms; "
                     "tokens %d in / %d out (~$%.4f, %s)", job_id, len(pictures), res.cached, res.made, res.late,
                     res.failed, res.ms, usage.input_tokens, usage.output_tokens, usd, self._model())
            emit("cards", job=job_id, pictures=len(pictures), cached=res.cached, made=res.made, late=res.late,
                 failed=res.failed, ms=res.ms, input_tokens=usage.input_tokens, output_tokens=usage.output_tokens,
                 usd_estimate=round(usd, 5), model=self._model())
        if res.late and not self.background:
            log.info("cards %s: %d late, made on a later job", job_id, res.late)
        return res


def make(director, blobs, *, background: bool) -> Cards | None:
    """Cards over the director's model port, or None when there is no model (the passthrough)."""
    inner = getattr(director, "director", None)   # ClaudeDirector wraps the harness lane's Director
    port = getattr(inner, "port", None)
    if port is None:
        return None
    from director.model import ModelPort
    # Its own port over the same wire: on Lambda a card call may not outlive the job's budget.
    timeout = BUDGET_S if not background else port.timeout
    card_port = ModelPort(port.wire, port.model, timeout=timeout, routes=port.routes)
    cards = Cards(card_port, blobs, lambda: cards.config_model or CARD_MODEL, background=background)
    return cards
