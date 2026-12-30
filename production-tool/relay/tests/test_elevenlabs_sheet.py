"""The ElevenLabs sheet and the requests built from it, against a trimmed copy of ElevenLabs' own OpenAPI file
(fixtures/schemas/elevenlabs/openapi.json): every call, field, value and format exists there, and every price is the one
its page gives. Offline."""

from __future__ import annotations

import json
import re
from pathlib import Path

import jsonschema
import pytest

import audio
import worker
from providers.elevenlabs import spec_for
from providers.types import AssetRef, ProviderJob, load_sheet

SHEET = load_sheet("elevenlabs")
CALLS = json.loads((Path(__file__).parent / "fixtures/schemas/elevenlabs/openapi.json").read_text())["calls"]
REC = "sha256:" + "a" * 64
VOICE = "voice1ABCdef2GHIjkl3"
JOBS = {
    "vo": dict(prompt="[dry] Hi.", seed=4, sound={"voice": VOICE, "stability": 0.4, "language": "en", "previousText": "a", "nextText": "b"}),
    "vo_ids": dict(prompt="Hi.", sound={"voice": VOICE, "previousIds": ["r1", "r2", "r3"]}),
    "sfx": dict(prompt="A door clicks", duration_s=1.5, sound={"loop": True}),
    "music": dict(prompt="Piano", duration_s=15, sound={}),
    "listen": dict(sound={"recording": REC, "text": "Open now", "language": "en"}),
    "revoice": dict(seed=4, sound={"voice": VOICE, "recording": REC, "stability": 0.4}),
    "voices": dict(sound={"voices": {"from": "own", "search": "x", "gender": "male", "age": "old", "accent": "irish", "language": "en", "useCase": "advertisement"}}),
    "voices_library": dict(sound={"voices": {"from": "library", "search": "x", "gender": "male", "age": "old", "accent": "irish", "language": "en",
                                             "useCase": "advertisement", "page": 1}}),
    "voices_add": dict(sound={"voices": {"from": "add", "ownerId": "o1", "voiceId": "v1", "name": "Elm"}}),
}


def template(method: str, path: str) -> str:
    for call in CALLS:
        if re.fullmatch(re.sub(r"\{\w+\}", r"[^/]+", call), f"{method} {path}"):
            return call
    raise AssertionError(f"{method} {path} is not in ElevenLabs' API")


@pytest.mark.parametrize("name", JOBS)
def test_every_request_is_one_the_api_describes(name):
    op = name.split("_")[0]
    job = ProviderJob(**{"op": op, "provider": "elevenlabs", "model": SHEET["ops"][op]["model"], "prompt": "", **JOBS[name]})
    spec = spec_for(job, SHEET, lambda sha: AssetRef(sha, "https://cdn.test/a.mp3", "audio/mpeg"))
    call = CALLS[template(spec["method"], spec["path"])]
    assert any(p.fullmatch(f"{spec['method']} {spec['path']}") for p in worker.CALLS)
    assert set(spec.get("query") or {}) <= set(call["query"])
    if spec.get("format"):
        assert spec["format"] in call["query"]["output_format"]["enum"]
    body = call.get("body")
    if spec.get("json") is not None:
        assert body["type"] == "application/json"
        jsonschema.validate(spec["json"], {**body["schema"], "additionalProperties": False})
    if spec.get("form") is not None:
        fields = body["schema"]["properties"]
        assert body["type"] == "multipart/form-data" and {*spec["form"], spec["file"]["field"]} <= set(fields)
        assert all(isinstance(v, str) for v in spec["form"].values())
        assert set(body["schema"]["required"]) <= {*spec["form"], spec["file"]["field"]}
        for k in ("numbers_format", "timestamps_granularity"):
            if k in spec["form"]:
                assert f'"{spec["form"][k]}"' in json.dumps(fields[k])


def test_every_price_is_the_one_on_its_page():
    per = {"Price per 1K characters": ("character", 1000), "Price per minute": ("second", 60), "Price per hour": ("second", 3600)}
    for op, spec in SHEET["ops"].items():
        price = SHEET["models"][spec["model"]]["pricing"]
        if op == "voices":
            assert price["credits"] == 0
            continue
        usd, words = price["source"][0].lstrip("$").split(" | ")
        unit, n = per[words]
        assert price["unit"] == unit and price["credits"] * SHEET["usdPerCredit"] * n == pytest.approx(float(usd), rel=1e-4), op


def test_it_covers_the_sound_a_provider_makes_and_nothing_else():
    assert set(SHEET["ops"]) == set(audio.PROVIDER_OPS)
    assert not set(load_sheet("runway")["ops"]) & set(audio.SOUND_OPS)   # no sound on Runway
