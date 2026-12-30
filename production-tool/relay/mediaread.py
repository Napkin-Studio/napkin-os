"""The media reader: Nell reads a video or audio file the person brought, once (features/pt-media-inputs.clan; op `read`
with input.media).

The relay's side of a read (service.py _run_read):

- an audio file: nothing is called and the read keeps its length. With `hear` (features/audio-inputs.clan) it is not read
  here at all: ElevenLabs writes it down (hearing.py). The words a person types (document media.words) always win;
- a video: stitch cuts STILLS lossless stills at even times inside its length (splice.py cut, `still_times`), then
  `look` asks Claude once to describe them as a card of at most CARD_MAX characters (what happens, camera, pace, look,
  words on screen, whether anyone is seen speaking; Claude cannot hear the sound). Each still goes downscaled to SIDE_PX
  on its long side, on the card model (cards.CARD_MODEL, Sonnet 5.5, or config director.cardModel), prompt media_read.v1.

The interface:

    reader.look(media, stills, *, job_id) -> {"card": str | None, "rationale": str, "_model": str,
                                              "_usage": dict | None, "_latencyMs": int}

`media` is the request's input.media[0] ({kind, fileName, title?, durationS, ...}); `stills` is [(atS, png bytes)].
A look that cannot be done raises `Unreadable` with words for the person (and, after a model call, what it spent as
`e.usage`). `PassthroughLook` (no model, or Claude off for the agency) keeps the stills with no card.
"""

from __future__ import annotations

import re
import time
from pathlib import Path

PROMPT_VERSION = "media_read.v1"
PURPOSE = "media_read"
STILLS = 6
SIDE_PX = 512
CARD_MAX = 600
ANSWER_MAX = 1200    # what the model may answer; the relay cuts at a sentence within CARD_MAX
LOOK_S = 40.0        # one try of up to this, inside the relay Lambda's 60 s
MAX_TOKENS = 600
PROMPTS = Path(__file__).parent / "prompts"


class Unreadable(ValueError):
    """The file could not be read; the message is for the person."""


def still_times(duration_s: float, n: int = STILLS) -> list[float]:
    """n times spread evenly inside the file's length, each in the middle of its own n-th (none at the very start or
    end, where a fade or a black frame sits); stitch clamps a time past the last frame to it."""
    d = max(0.0, float(duration_s or 0))
    return [round((i + 0.5) * d / n, 3) for i in range(n)]


def card_of(text: str, limit: int = CARD_MAX) -> str:
    """The card: whitespace folded, cut at the last sentence end within `limit` (else the last space)."""
    from docread import cut_at_sentence

    return cut_at_sentence(re.sub(r"\s+", " ", text or "").strip(), limit)


def output_schema() -> dict:
    return {
        "type": "object",
        "properties": {
            "card": {"type": "string", "maxLength": ANSWER_MAX},
            "rationale": {"type": "string", "maxLength": 600},
        },
        "required": ["card"],
        "additionalProperties": False,
    }


class PassthroughLook:
    """No model: the stills are kept and no card is written."""

    model = "passthrough"
    prompt_version = PROMPT_VERSION

    def look(self, media: dict, stills: list[tuple[float, bytes]], *, job_id: str = "", **_) -> dict:
        return {"card": None, "rationale": "No model here: the stills are kept with no card.", "_model": self.model,
                "_usage": None, "_latencyMs": 0}


class MediaLook:
    """Nell on the director's model port: one look over a video's stills, kept as its card."""

    prompt_version = PROMPT_VERSION

    def __init__(self, port, model, prompt_dir: Path = PROMPTS, prompt_version: str = PROMPT_VERSION,
                 clock=time.monotonic):
        """`model`: the model id, or a callable giving it (config director.cardModel, else cards.CARD_MODEL)."""
        self.port = port
        self._model = model if callable(model) else (lambda: model)
        self.prompt_version = prompt_version
        self.clock = clock
        self.system = (prompt_dir / f"{prompt_version}.md").read_text()
        self.schema = output_schema()

    @property
    def model(self) -> str:
        return self._model()

    def look(self, media: dict, stills: list[tuple[float, bytes]], *, job_id: str = "", **_) -> dict:
        from cards import downscale
        from cutdowns import plan_port
        from director.model import ModelError, Usage

        if not stills:
            raise Unreadable("No frames could be taken from this video. Export it as an H.264 MP4 and add it again.")
        try:
            images = [dict(zip(("media_type", "data"), downscale(png, SIDE_PX))) for _, png in stills]
        except Exception as e:
            raise Unreadable("The frames of this video could not be read. Export it as an H.264 MP4 and add it again.") from e
        payload = {"file": {"fileName": media.get("fileName"), **({"title": media["title"]} if media.get("title") else {}),
                            "durationS": media.get("durationS")},
                   "stills": [{"image": i + 1, "atS": at} for i, (at, _) in enumerate(stills)],
                   "cardMax": CARD_MAX}
        model = self.model
        usage = Usage()
        t0 = self.clock()
        spent = lambda: {"input_tokens": getattr(usage, "input_tokens", 0), "output_tokens": getattr(usage, "output_tokens", 0)}  # noqa: E731
        try:
            answer = plan_port(self.port, LOOK_S).call(
                PURPOSE, self.system, payload, self.schema, usage=usage, attribution=job_id or PURPOSE, images=images,
                vision=True, model=model, max_tokens=MAX_TOKENS,
                headers={"X-Napkin-Handler": PURPOSE, "X-Napkin-Job": job_id or "-"})
        except Exception as e:
            kind = getattr(e, "kind", None)
            if isinstance(e, TimeoutError) or kind in ("timeout", "truncated"):
                err = Unreadable("Looking at this video took too long. Try Read again.")
            elif isinstance(e, ModelError) and kind == "refusal":
                err = Unreadable("Nell could not describe this video.")
            else:
                raise
            err.usage = spent()
            raise err from e
        card = card_of(answer.get("card") or "")
        if not card:
            err = Unreadable("Nell found nothing to say about this video.")
            err.usage = spent()
            raise err
        return {"card": card, "rationale": (answer.get("rationale") or "")[:2000], "_model": model, "_usage": spent(),
                "_latencyMs": round((self.clock() - t0) * 1000)}


def make(director, card_model) -> PassthroughLook | MediaLook:
    """The look on the director's model port with `card_model` (a callable: config director.cardModel, else
    cards.CARD_MODEL), or the passthrough when the relay has no model."""
    inner = getattr(director, "director", director)   # ClaudeDirector wraps the harness lane's Director
    port = getattr(inner, "port", None)
    if port is None:
        return PassthroughLook()
    return MediaLook(port, card_model)
