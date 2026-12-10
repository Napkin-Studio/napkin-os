"""The Claude Code CLI as the seed's fallback, and as its whole model and search (--claude-only)."""

from __future__ import annotations

import json
import subprocess
from types import SimpleNamespace

import pytest

from napkin.model import ModelError, Usage
from napkin.seed import claude_cli
from napkin.seed.claude_cli import ClaudeCli, ClaudeCliError, ClaudeModelPort
from napkin.websearch import ResearchError, WebResearch


def fake_run(monkeypatch, stdout, returncode=0, stderr=""):
    calls = []

    def run(cmd, input=None, **kw):
        calls.append({"cmd": cmd, "input": input})
        return SimpleNamespace(stdout=stdout if isinstance(stdout, str) else json.dumps(stdout),
                               returncode=returncode, stderr=stderr)
    monkeypatch.setattr(subprocess, "run", run)
    return calls


def reply(result="{}", cost=0.0123, **kw):
    return {"type": "result", "is_error": False, "result": result, "total_cost_usd": cost,
            "usage": {"input_tokens": 10, "cache_read_input_tokens": 90, "cache_creation_input_tokens": 400,
                      "output_tokens": 50}, **kw}


def test_an_answer_is_parsed_priced_and_counted_by_purpose(monkeypatch):
    calls = fake_run(monkeypatch, reply('```json\n{"facts": []}\n```'))
    c = ClaudeCli("sonnet", 0.4)
    assert c.ask("sys", {"a": 1}, {"type": "object"}, purpose="extract") == {"facts": []}
    assert (c.calls, round(c.cost, 4), c.tokens_in, c.tokens_out) == (1, 0.0123, 500, 50)
    assert c.by_purpose["extract"]["calls"] == 1
    cmd = calls[0]["cmd"]
    assert cmd[:2] == ["claude", "-p"] and "--json-schema" in cmd and "--tools" in cmd and "0.4" in cmd
    assert json.loads(calls[0]["input"]) == {"a": 1}


def test_structured_output_is_preferred_over_the_text(monkeypatch):
    fake_run(monkeypatch, reply("not json", structured_output={"facts": [1]}))
    assert ClaudeCli().ask("s", {}, {}) == {"facts": [1]}


def test_search_names_pages_and_survives_a_plain_text_answer(monkeypatch):
    fake_run(monkeypatch, reply('{"pages":[{"url":"https://a.ie/x","title":"A"},{"url":"https://b.ie","title":"B"}]}'))
    assert ClaudeCli("haiku").search("irish whiskey 2025") == [{"url": "https://a.ie/x", "title": "A"},
                                                               {"url": "https://b.ie", "title": "B"}]
    fake_run(monkeypatch, reply("Here you go: https://c.ie/y and https://d.ie/z."))
    assert [p["url"] for p in ClaudeCli("haiku").search("x")] == ["https://c.ie/y", "https://d.ie/z"]


def test_a_failure_is_an_error_of_the_right_kind(monkeypatch):
    fake_run(monkeypatch, "boom", returncode=1, stderr="Claude usage limit reached")
    with pytest.raises(ClaudeCliError) as e:
        ClaudeCli().ask("s", {}, {})
    assert e.value.kind == "rate_limited"
    fake_run(monkeypatch, reply("this is not json at all"))
    with pytest.raises(ClaudeCliError) as e:
        ClaudeCli().ask("s", {}, {})
    assert e.value.kind == "invalid_output"


def test_the_model_port_speaks_the_seeds_model_interface(monkeypatch):
    fake_run(monkeypatch, reply('{"facts": [{"x": 1}]}'))
    port = ClaudeModelPort({"extract_category_facts": "haiku"}, default="sonnet")
    u = Usage()
    assert port.call("extract_category_facts", "s", {}, {}, usage=u, attribution="x", max_tokens=5) == {"facts": [{"x": 1}]}
    assert (u.calls, u.input_tokens, u.output_tokens) == (1, 500, 50)
    assert port.routes.resolve("extract_category_facts").model == "haiku"
    assert port.routes.resolve("write_dossier_cell").model == "sonnet"
    rep = port.report()
    assert rep["calls"] == 1 and rep["by_purpose"]["extract_category_facts"]["calls"] == 1 and rep["cost_usd"] == 0.0123
    fake_run(monkeypatch, "x", returncode=1, stderr="429 too many requests")
    with pytest.raises(ModelError) as e:
        port.call("write_dossier_cell", "s", {}, {})
    assert e.value.kind == "rate_limited"


def test_web_research_can_take_its_candidates_from_claude_search(monkeypatch):
    web = WebResearch(ClaudeModelPort(), None, claude_search=lambda q: [
        {"url": "https://a.ie/x", "title": "A"}, {"url": "https://a.ie/x", "title": "dup"},
        {"url": "https://www.facebook.com/p", "title": "social"}, {"url": "https://b.ie/y", "title": "B"}])
    monkeypatch.setattr(web, "_fetch", lambda u: {"url": u, "title": "t", "passages": [], "page": "text " * 100} if "b.ie" not in u else None)
    cands = web._claude_candidates("terms", "IE")
    assert [c["url"] for c in cands] == ["https://a.ie/x"]          # a duplicate, a social page and an unreadable page are gone
    web2 = WebResearch(ClaudeModelPort(), None, claude_search=lambda q: [])
    with pytest.raises(ResearchError, match="found nothing"):
        web2._claude_candidates("terms", "IE")
