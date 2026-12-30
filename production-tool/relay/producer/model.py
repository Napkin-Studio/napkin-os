"""One turn of Claude with tools, over the relay's model port (director/model.py): its clients and credentials, its
routes (purposes producer_reader, producer_builder, ...) and its names for failures. The port's own call() returns one
JSON object and takes no tools, so the tool turn is here.

Only our tools are sent, never one the provider runs itself (web search, code execution)."""

from __future__ import annotations

import json
import re
from dataclasses import dataclass

import agent_cost
from director.model import AnthropicWire, ModelError, _anthropic_kind
from director.model_routes import Routes

IMAGE_TOKENS = 5_000        # the most one picture counts for (4,784 on the current models), rounded up
EXTRA_TOKENS = 2_000        # what the provider adds around tools
NOT_BILLED = ("auth", "not_found", "invalid_request", "rate_limited", "overloaded")
TRY_AGAIN = ("rate_limited", "overloaded", "server", "timeout")
# Claude stays in the EU (owner rule 2026-12-25): every role on Opus 5.5 through the eu. inference profile. The alias
# opus-5.5 resolves to global.anthropic.* on Bedrock, so the id is named here, not the alias.
EU_OPUS = "eu.anthropic.claude-opus-5-5"
PRODUCER_ROUTES = {"purposes": {"producer_reader": {"model": EU_OPUS, "effort": "medium"},
                                "producer_builder": {"model": EU_OPUS, "effort": "medium"},
                                "producer_critic": {"model": EU_OPUS, "effort": "medium"},
                                "producer_checker": {"model": EU_OPUS, "effort": "low"}}}
_REGION = re.compile(r"^([a-z0-9-]+)\.anthropic\.")


def outside_eu(model: str, api: str) -> bool:
    """A route outside the EU: a region prefix other than eu., or on Bedrock any id without it."""
    m = _REGION.match(model)
    if m:
        return m.group(1) != "eu"
    return api == "bedrock"


@dataclass(frozen=True)
class Turn:
    content: list[dict]
    stop: str
    usage: dict | None
    model: str


def size(value) -> tuple[int, int]:
    """(bytes of words, pictures) of a request or a part of one."""
    images = 0

    def bare(v):
        nonlocal images
        if isinstance(v, dict):
            if v.get("type") == "image":
                images += 1
                return "image"
            return {k: bare(x) for k, x in v.items()}
        return [bare(x) for x in v] if isinstance(v, list) else v
    return len(json.dumps(bare(value), ensure_ascii=False).encode()), images


class ClaudeTurns:
    def __init__(self, wire: AnthropicWire, routes: Routes, *, prices: dict | None = None, timeout: float = 540.0,
                 least: float = 120.0, max_tokens: int = 16_000):
        """`timeout`: how long one answer may take. `least`: with less time than this left, none is asked for: a call cut
        off half way is paid for and gives nothing."""
        if not isinstance(wire, AnthropicWire):
            raise ValueError("the harness needs Claude, direct or on Bedrock")
        # No silent second try by the SDK: it could be billed twice and we would hold for one.
        self.client = wire.client.with_options(max_retries=0)
        self.api = wire.api
        self.routes, self.prices, self.timeout, self.least, self.max_tokens = routes, prices, timeout, min(least, timeout), max_tokens

    def route(self, role: str):
        r = self.routes.resolve(f"producer_{role}")
        if outside_eu(r.model, self.api):
            raise ModelError(f"{r.model} is not an EU route; the Producer uses eu.anthropic.* only", "invalid_request")
        if agent_cost.price(r.model, self.prices) is None:
            raise ModelError(f"{r.model} has no price in agent_cost.py, so no limit could hold", "invalid_request")
        if "haiku-5-5" in r.model:
            raise ModelError("claude-haiku-5-5 costs five times more past 100,000 tokens, which agent_cost.py does not "
                             "know, so no limit could hold", "invalid_request")
        return r

    def request(self, role: str, system: str, tools: list[dict], messages: list[dict]) -> dict:
        r = self.route(role)
        last = messages[-1]
        # What is sent again each turn is read from the prompt cache: a mark on the system prompt and on the last block.
        tail = {**last, "content": [*last["content"][:-1], {**last["content"][-1], "cache_control": {"type": "ephemeral"}}]}
        out = dict(model=r.model, max_tokens=r.max_tokens or self.max_tokens, tools=tools, messages=[*messages[:-1], tail],
                   system=[{"type": "text", "text": system, "cache_control": {"type": "ephemeral"}}])
        if r.effort:
            out["output_config"] = {"effort": r.effort}
        return out

    def worst(self, request: dict) -> float:
        """The most this request can cost: a token is at least one byte, all of it written to the cache, and an
        answer as long as allowed."""
        words, images = size([request["system"], request["tools"], request["messages"]])
        tokens = words + images * IMAGE_TOKENS + EXTRA_TOKENS
        return agent_cost.usd({"input_tokens": tokens, "cache_write": tokens, "output_tokens": request["max_tokens"]},
                              request["model"], self.prices)

    def cost(self, turn: Turn, worst: float) -> float:
        return worst if turn.usage is None else agent_cost.usd(turn.usage, turn.model, self.prices)

    def turn(self, request: dict, timeout: float) -> Turn:
        try:
            resp = self.client.messages.create(timeout=timeout, **request)
        except Exception as e:
            raise ModelError(f"the model call failed ({type(e).__name__})", _anthropic_kind(e)) from e
        u, usage = getattr(resp, "usage", None), None
        if u is not None:
            fresh, write, read = (int(getattr(u, k, 0) or 0) for k in
                                  ("input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"))
            usage = {"input_tokens": fresh + write + read, "cache_write": write, "cache_read": read,
                     "output_tokens": int(getattr(u, "output_tokens", 0) or 0)}
        # Priced as the model asked for. Blocks go back exactly as they came, thinking included.
        content = [b if isinstance(b, dict) else b.to_dict() for b in resp.content or []]
        return Turn(content, resp.stop_reason or "", usage, request["model"])
