"""Model access. The pipeline takes any ``llm(stage, system, user) -> (obj, usage)``. Tests pass ``FakeLLM``.
``LiveLLM`` wraps the engine's own call path (brief_llm: transport, retries, Claude-only rule, token
ledger; Bedrock with NAPKIN_MODEL_API=bedrock) and refuses to run unless the caller has been shown the cost and said yes."""
from __future__ import annotations

import json
import os
from pathlib import Path

PROMPTS = Path(__file__).parent / "prompts"
#: Ideation's idea stages (docs/contracts/ideation.md §5): the owner asked for the best model for the agents' ideas. A deployment that cannot
#: call it yet sets NAPKIN_IDEATION_IDEA_MODEL; a default refused as unknown falls back to IDEA_FALLBACK (LiveLLM, once, recorded in usage).
IDEA_MODEL = os.environ.get("NAPKIN_IDEATION_IDEA_MODEL", "claude-fable-5-2")
IDEA_FALLBACK = "claude-opus-5-5"
#: The Bedrock project Fable's calls name (features/ideation-fable-consent.clan): a workload boundary whose data-retention mode Fable accepts
#: (aws_review), so only the calls of clients who agreed are kept for review; the account's own mode is left alone. Unset: no project is
#: named, and on Bedrock a Fable call refused for its retention mode falls back to IDEA_FALLBACK.
FABLE_PROJECT = os.environ.get("NAPKIN_IDEATION_FABLE_PROJECT", "").strip() or None


def is_fable(model: str | None) -> bool:
    return str(model or "").startswith("claude-fable")


def idea_choice(fable_ok: bool) -> tuple[str, str | None]:
    """The idea model and Bedrock project for a board's client (features/ideation-fable-consent.clan): Fable 5.2 in its project when the
    client's ideas may use it, else Opus 5.5 on the default project. A deployment that sets another idea model keeps it for everyone."""
    if not is_fable(IDEA_MODEL):
        return IDEA_MODEL, None
    return (IDEA_MODEL, FABLE_PROJECT) if fable_ok else (IDEA_FALLBACK, None)
IDEA_STAGES = ("board_seed", "board_push", "board_combine", "board_thin")
STAGE_MODEL = {"assumed_brief": "claude-sonnet-5-5", "tensions": "claude-sonnet-5-5",
               "seeds": "claude-opus-5-5", "kill": "claude-sonnet-5-5", "sort": "claude-sonnet-5-5", "score": "claude-sonnet-5-5", "propositions": "claude-opus-5-5", "baseline": "claude-opus-5-5",
               "frames_plan": "claude-sonnet-5-5", "frames_repair": "claude-sonnet-5-5", "insights": "claude-sonnet-5-5",
               # the crew (territories-engine-routes): one stage per heading so each is cached, timed and re-run alone
               **{f"route_{d}": "claude-opus-5-5" for d in ("core", "feel", "opposite", "adjacent", "outside", "yours", "custom")},
               "distance": "claude-sonnet-5-5", "spread_repair": "claude-sonnet-5-5",
               # develop (territories-engine-develop): the writer and the blind judge are different models, on purpose
               "world": "claude-opus-5-5", "world_more": "claude-opus-5-5", "world_checks": "claude-sonnet-5-5", "judge": "claude-sonnet-5-5",
               # Ideation's board (ideation-board, engine/territory/board.py): the idea model writes cards; Opus finds, redesigns and builds
               # themes into campaigns; Sonnet suggests sources and files new cards
               **{s: IDEA_MODEL for s in IDEA_STAGES},
               "board_themes": "claude-opus-5-5", "board_redesign": "claude-opus-5-5", "board_shape": "claude-opus-5-5",
               "board_suggest": "claude-sonnet-5-5", "board_file": "claude-sonnet-5-5",
               # a picture card's caption, read from the picture (ideation-pictures): Sonnet reads pictures well and the caption is short
               "board_caption": "claude-sonnet-5-5"}


def prompt(name: str) -> str:
    return (PROMPTS / f"{name}.md").read_text()


class FakeLLM:
    """Replays recorded outputs by stage and counts calls. ``outputs`` maps stage -> dict or a callable(user) -> dict."""

    def __init__(self, outputs: dict):
        self.outputs, self.calls = outputs, []

    def __call__(self, stage: str, system: str, user: str):
        self.calls.append(stage)
        out = self.outputs[stage]
        obj = out(user) if callable(out) else out
        return json.loads(json.dumps(obj)), {"model": "fake", "calls": 1, "usd": 0.0}


#: A reply that is not usable JSON gets one repair call (the bad text goes back, valid JSON only is asked for).
REPAIR_SYSTEM = ("You repair a reply that was meant to be one JSON object but cannot be parsed. Return the same content as one "
                 "valid JSON object and nothing else: no prose, no code fence. Keep every field and every value as it was; "
                 "fix only the syntax (quotes, commas, brackets, truncation). Add nothing and drop nothing.")
REPAIR_CHARS = 60_000
EFFORT = "medium"
MAX_TOKENS = 16000


def _not_found(e: BaseException) -> bool:
    """A NotFound-type API error: the model id is unknown to (or not offered by) the endpoint. HTTP 404 / ``NotFoundError`` on the Anthropic API,
    ``ResourceNotFoundException`` or "The provided model identifier is invalid" on Bedrock. Nothing else (a timeout, a 429, a 5xx, a refusal)."""
    status = getattr(e, "status_code", None) or getattr(getattr(e, "response", None), "status_code", None)
    text = str(e).lower()
    return (status == 404 or e.__class__.__name__ in ("NotFoundError", "ResourceNotFoundException")
            or "model identifier is invalid" in text or text.startswith("http 404"))


def _unusable(e: BaseException) -> bool:
    """The account cannot use this model at all, so another model should answer (features/ideation-fable-consent.clan): it is unknown
    (``_not_found``), access to it is denied (no Marketplace agreement, no permission on the model or its project: HTTP 403,
    ``AccessDeniedException``), or the account's data-retention mode is one the model refuses ("data retention mode 'default' is not
    available for this model", a ValidationException on Bedrock). Never a timeout, a 429, a 5xx or a refusal of the content."""
    if _not_found(e):
        return True
    status = getattr(e, "status_code", None) or getattr(getattr(e, "response", None), "status_code", None)
    text = str(e).lower()
    if "data retention mode" in text:
        return True
    return status == 403 or e.__class__.__name__ in ("AccessDeniedException", "PermissionDeniedError") or "accessdeniedexception" in text


def _refused_as_unknown(L, model: str) -> bool:
    """Whether the account cannot use ``model`` (``_unusable``). ``brief_llm._json_call`` swallows a link's exception (it prints the class and
    returns None), so a call that got no reply at all cannot say why. Only then, this asks the one link again with a tiny message (on the
    same project, when one is pinned) and reads the exception itself. A model that answers, or fails any other way, is not given up on."""
    try:
        L._call_link(L._provider_for_model(model) or "anthropic", model, "Reply with {}.", system="Reply with {} and nothing else.", max_tokens=16)
    except Exception as e:   # noqa: BLE001: the exception is what is being read
        return _unusable(e)
    return False


def _probe(L, model: str, project: str | None) -> bool:
    with L.pinned_project(project):
        return _refused_as_unknown(L, model)


def _repair_user(bad: str) -> str:
    bad = bad if len(bad) <= REPAIR_CHARS else bad[:REPAIR_CHARS // 2] + "\n...\n" + bad[-REPAIR_CHARS // 2:]
    return f"<unusable_reply>\n{bad}\n</unusable_reply>\nReturn that reply as one valid JSON object only."


class LiveLLM:
    """Paid. Construct only after the cost card has been shown and approved (``approved=True``).

    It calls ``engine/brief_llm.py`` directly (the one transport module: the Anthropic API or the local model backend, and Claude in Amazon
    Bedrock with the task role when ``NAPKIN_MODEL_API=bedrock``, model ids mapped through server/napkin/model_routes.py ALIASES). It does NOT
    import the deck package: the middleware image carries this package and brief_llm.py only (a test holds that)."""

    def __init__(self, approved: bool = False, max_usd: float | None = None, idea_model: str | None = None, idea_project: str | None = None):
        """``idea_model`` / ``idea_project``: what the idea stages use for this board's client (``idea_choice``); unset, the stage table's."""
        if not approved:
            raise PermissionError("live model calls need the cost card shown and an explicit yes (approved=True)")
        self.usage, self.max_usd = [], max_usd
        self.idea_model, self.idea_project = idea_model, idea_project

    def spent(self) -> float:
        return sum(u.get("usd", 0) or 0 for u in self.usage)

    def __call__(self, stage: str, system: str, user: str):
        if self.max_usd is not None and self.spent() >= self.max_usd:
            raise RuntimeError(f"model cost cap reached (${self.spent():.2f} of ${self.max_usd:.2f}): no further call made")
        import time

        import brief_llm as L
        import price_table
        model = STAGE_MODEL[stage]
        project = None
        if stage in IDEA_STAGES and self.idea_model:
            model, project = self.idea_model, self.idea_project
        first = model
        t, bad = time.time(), []

        def reader(raw):
            bad.append(raw)
            return L._loads_lenient(raw, whole=True)

        def ask(text, sysmsg, retries):
            del bad[:]
            # a project only for the model it was chosen with: a fallback runs on the account's default project
            with L.pinned_project(project if model == first else None):
                return L._json_call(text, system=sysmsg, model=model, only_model=True, parse=reader, max_tokens=MAX_TOKENS, retries=retries)

        repaired = False
        with L.pinned_effort(EFFORT), L._stats_scope() as led:
            obj = ask(user, system, 2)
            # an idea stage whose model is refused as unknown (no reply text at all, and a NotFound-type error): once more on IDEA_FALLBACK
            if obj is None and not bad and stage in IDEA_STAGES and model != IDEA_FALLBACK and _probe(L, model, project):
                model = IDEA_FALLBACK
                obj = ask(user, system, 2)
            if obj is None and bad and str(bad[-1]).strip():
                repaired = True
                obj = ask(_repair_user(str(bad[-1])), REPAIR_SYSTEM, 0)
        if obj is None:
            raise L.NoClaudeAvailable(f"territory stage {stage}: no usable reply from {model}" + (" (and the repair call failed)" if repaired else ""))
        usage = {k: int(led.get(k, 0) or 0) for k in ("prompt_tokens", "completion_tokens", "cache_read_tokens", "cache_creation_tokens")}
        usage.update(model=model, secs=round(time.time() - t, 1), calls=int(led.get("calls", 0) or 0))
        if model != first:
            usage["fallback_from"] = first
            import sys
            print(f"[i] territory stage {stage}: {first} cannot be used by this account here; answered by {model}", file=sys.stderr)
        elif project:
            usage["project"] = project
        real = led.get("usd") or led.get("cost_usd")
        if real:
            usage["usd"] = round(float(real), 4)
        else:
            usage.update(usd=price_table.usd(model, usage["prompt_tokens"], usage["completion_tokens"], usage["cache_read_tokens"],
                                             usage["cache_creation_tokens"]), usd_estimated=True)
        self.usage.append(usage)
        return obj, usage
