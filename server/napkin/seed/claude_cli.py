"""Claude, called through the Claude Code CLI in print mode, as a fallback for a step the local model failed.

    ClaudeCli("sonnet").ask(system, payload, schema) -> the parsed JSON answer

One CLI process (print mode) per call, with every tool off, the schema enforced by `--json-schema`, and a dollar
cap per call (`--max-budget-usd`). The CLI reports what the call cost, which is kept here (`cost`, `calls`).
It runs on the login Claude Code has on this machine, so what it spends is that account's, not the Spark's.
"""

from __future__ import annotations

import json
import re
import subprocess
import threading
from types import SimpleNamespace

from ..model import ModelError
from ..model_routes import Route


LIMIT = re.compile(r"rate.?limit|usage limit|overloaded|too many requests|429|529|quota", re.I)


class ClaudeCliError(Exception):
    def __init__(self, message: str, kind: str = "server"):
        super().__init__(message)
        self.kind = kind


class ClaudeCli:
    def __init__(self, model: str = "sonnet", max_budget_usd: float = 0.5, timeout: float = 300.0,
                 binary: str = "claude"):
        self.model, self.max_budget_usd, self.timeout, self.binary = model, max_budget_usd, timeout, binary
        self.cost, self.calls, self.tokens_in, self.tokens_out = 0.0, 0, 0, 0
        self.by_purpose: dict[str, dict] = {}
        self._lock = threading.Lock()

    def ask(self, system: str, payload: dict, schema: dict, purpose: str = "ask") -> dict:
        return self.ask_meta(system, payload, schema, purpose)[0]

    def search(self, terms: str, n: int = 8) -> list[dict]:
        """Claude Code's own WebSearch, once, for these keywords: [{"url", "title"}]. Costs about a cent and a half on Haiku."""
        prompt = (f'Use WebSearch once for: {terms}. Reply with ONLY JSON {{"pages":[{{"url":"...","title":"..."}}]}} '
                  f"listing up to {n} result pages. Do not fetch any page.")
        d = self._run([self.binary, "-p", "--model", self.model, "--allowedTools", "WebSearch", "--output-format", "json",
                       "--no-session-persistence", "--max-budget-usd", str(self.max_budget_usd)], prompt, "search")[0]
        text = re.sub(r"^```(?:json)?\s*|\s*```$", "", str(d.get("result") or "").strip())
        try:
            pages = json.loads(text).get("pages") or []
        except (ValueError, AttributeError):
            pages = [{"url": u.rstrip(".,;"), "title": ""} for u in re.findall(r"https?://[^\s\"')>]+", text)]
        return [{"url": p["url"], "title": p.get("title", "")} for p in pages if isinstance(p, dict) and p.get("url")]

    def ask_meta(self, system: str, payload: dict, schema: dict, purpose: str = "ask") -> tuple[dict, dict]:
        cmd = [self.binary, "-p", "--model", self.model, "--output-format", "json", "--json-schema",
               json.dumps(schema), "--system-prompt", system, "--tools", "", "--no-session-persistence",
               "--max-budget-usd", str(self.max_budget_usd)]
        d, meta = self._run(cmd, json.dumps(payload), purpose)
        out = d.get("structured_output")
        if out is None:
            text = re.sub(r"^```(?:json)?\s*|\s*```$", "", str(d.get("result") or "").strip())
            try:
                out = json.loads(text)
            except ValueError:
                raise ClaudeCliError(f"claude's answer is not JSON: {text[:200]}", kind="invalid_output") from None
        if not isinstance(out, dict):
            raise ClaudeCliError("claude's answer is not a JSON object", kind="invalid_output")
        return out, meta

    def _run(self, cmd: list, prompt: str, purpose: str) -> tuple[dict, dict]:
        try:
            p = subprocess.run(cmd, input=prompt, capture_output=True, text=True, timeout=self.timeout)
        except subprocess.TimeoutExpired as e:
            raise ClaudeCliError(f"claude timed out after {self.timeout:.0f}s", kind="timeout") from e
        except OSError as e:
            raise ClaudeCliError(f"claude could not be run: {e}") from e
        try:
            d = json.loads(p.stdout)
        except ValueError:
            note = (p.stderr or p.stdout)[:200]
            raise ClaudeCliError(f"claude gave no JSON (exit {p.returncode}): {note}",
                                 kind="rate_limited" if LIMIT.search(note) else "server") from None
        usage = d.get("usage") or {}
        t_in = sum(usage.get(k, 0) or 0 for k in ("input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"))
        t_out = usage.get("output_tokens", 0) or 0
        cost = float(d.get("total_cost_usd") or 0)
        with self._lock:
            self.calls += 1
            self.cost += cost
            self.tokens_in += t_in
            self.tokens_out += t_out
            b = self.by_purpose.setdefault(purpose, {"calls": 0, "cost_usd": 0.0, "tokens_in": 0, "tokens_out": 0})
            b["calls"] += 1
            b["cost_usd"] = round(b["cost_usd"] + cost, 6)
            b["tokens_in"] += t_in
            b["tokens_out"] += t_out
        if d.get("is_error"):
            msg = str(d.get("result"))[:200]
            raise ClaudeCliError(f"claude reported an error: {msg}", kind="rate_limited" if LIMIT.search(msg) else "server")
        return d, {"input": t_in, "output": t_out, "cost": cost}


class ClaudeModelPort:
    """A ModelPort made of Claude Code CLI calls, so the seed can run with no local model: the same call() the
    seed and the web research use, one model name per purpose, every call counted and priced by the CLI."""

    def __init__(self, models: dict[str, str] | None = None, default: str = "sonnet", max_budget_usd: float = 0.5):
        self.models, self.default = models or {}, default
        self.routes = SimpleNamespace(resolve=lambda purpose, vision=False: Route(model=self.model_for(purpose),
                                                                                  effort="claude-cli"))
        self._clis: dict[str, ClaudeCli] = {}
        self.max_budget_usd = max_budget_usd

    def model_for(self, purpose: str) -> str:
        return self.models.get(purpose, self.default)

    def cli(self, model: str) -> ClaudeCli:
        return self._clis.setdefault(model, ClaudeCli(model, self.max_budget_usd))

    def call(self, purpose, system, payload, schema, *, usage=None, attribution=None, max_tokens=None,
             headers=None, **kw) -> dict:
        try:
            out, meta = self.cli(self.model_for(purpose)).ask_meta(system, payload, schema, purpose)
        except ClaudeCliError as e:
            raise ModelError(str(e), kind=e.kind) from e
        if usage is not None:
            usage.add(meta["input"], meta["output"], self.model_for(purpose))
        return out

    def report(self) -> dict:
        by: dict[str, dict] = {}
        for c in self._clis.values():
            for k, v in c.by_purpose.items():
                t = by.setdefault(k, {"calls": 0, "cost_usd": 0.0, "tokens_in": 0, "tokens_out": 0})
                for f in t:
                    t[f] += v[f]
        return {"calls": sum(c.calls for c in self._clis.values()), "tokens_in": sum(c.tokens_in for c in self._clis.values()),
                "tokens_out": sum(c.tokens_out for c in self._clis.values()), "by_purpose": by,
                "cost_usd": round(sum(c.cost for c in self._clis.values()), 4)}
