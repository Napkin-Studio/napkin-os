"""The picture fit check names its Haiku look by an id the Bedrock table maps, so it is reachable on Bedrock."""
from __future__ import annotations

import brief_llm as L
from visuals import fit


def test_the_fit_look_uses_an_id_bedrock_maps():
    mapped = L.bedrock_model_id(fit.HAIKU_ALIAS)
    assert mapped != fit.HAIKU_ALIAS and mapped.endswith("claude-haiku-4-5-20251001-v1:0")


def test_haiku_route_sends_that_id(monkeypatch):
    seen = {}

    class Msgs:
        def create(self, **kw):
            seen.update(kw)
            raise RuntimeError("stop")

    class Client:
        messages = Msgs()

    monkeypatch.setattr(L, "_anthropic_client", lambda: Client())
    assert fit.haiku_route(b"\xff\xd8", "q") is None
    assert seen["model"] == fit.HAIKU_ALIAS
