"""The picture check (features/pt-producer.clan): one Claude vision call says whether a picture shows what it should, and
the relay settles the answer: lists and lengths cut to the contract, a pass with no problems, a fix with nothing named
unverifiable, a fix without words given its problems as words. The picture first, then the refs' pictures; every ref's
card and the first check's problems in the JSON. A timeout, an error, an answer that is not an object or a picture that
cannot be read: unverifiable by none. A scripted fake port; no model is called."""

from __future__ import annotations

import base64
import io

import pytest
from PIL import Image

import picturecheck
from contracts import Contracts
from director import new_id
from picturecheck import NoChecker, PictureChecker, settle

CDN = "https://cdn.test/in"
CHECK = "relay-api.schema.json#/$defs/Job/properties/check"


def _png(img: Image.Image) -> bytes:
    out = io.BytesIO()
    img.save(out, "PNG")
    return out.getvalue()


def _asset(name: str) -> dict:
    return {"sha256": "sha256:" + format(abs(hash(name)) % (16 ** 12), "x").rjust(64, "0"), "url": f"{CDN}/{name}.png", "mime": "image/png"}


def store() -> dict[str, bytes]:
    return {f"{CDN}/frame.png": _png(Image.new("RGB", (1600, 900), (200, 160, 120))),
            f"{CDN}/maya.png": _png(Image.new("RGB", (800, 1000), (240, 240, 235))),
            f"{CDN}/tom.png": _png(Image.new("RGB", (800, 1000), (40, 90, 200))),
            f"{CDN}/pier.png": _png(Image.new("RGB", (1200, 800), (64, 120, 168)))}


def ref(name: str, role: str = "character", card: str | None = None) -> dict:
    out = {"id": new_id("ref"), "name": name, "role": role, "kind": "generated", "asset": _asset(name.split("_")[0])}
    if card:
        out["card"] = card
    return out


def check_req(kind="frame", refs=None, previous=None, expect="@maya and @tom on the pier at dusk, @maya laughing.") -> dict:
    chk = {"picture": _asset("frame"), "kind": kind, "expect": expect}
    if refs is not None:
        chk["refs"] = refs
    if previous is not None:
        chk["previous"] = {"problems": previous}
    return {"op": "frame", "jobId": new_id("job"), "input": {"check": chk}}


class Port:
    """The model port's call(): records what it was asked, answers with a fixture (or raises one)."""

    timeout = 20.0

    def __init__(self, answer):
        self.answer, self.calls = answer, []

    def call(self, purpose, system, payload, schema, *, usage, **kw):
        self.calls.append({"purpose": purpose, "system": system, "payload": payload, "schema": schema, **kw})
        usage.add(3000, 200)
        if isinstance(self.answer, Exception):
            raise self.answer
        return self.answer


def fetch_from(files):
    return lambda url: files[url]


PASS = {"verdict": "pass", "problems": [], "fixWords": "", "rationale": "Both on model; the pier at dusk."}
FIX = {"verdict": "fix", "problems": ["A third person stands behind @tom; nobody else was asked for."],
       "fixWords": "@maya and @tom alone on the pier at dusk, @maya laughing; nobody else in the frame.",
       "rationale": "An invented extra."}


# ── settling an answer ──────────────────────────────────────────────────────

def test_a_pass_carries_no_problems_and_no_words():
    out, said = settle({"verdict": "pass", "problems": ["The sky could be warmer."], "fixWords": "warmer"})
    assert out == {"verdict": "pass", "problems": [], "by": "claude"} and said == []


def test_a_fix_keeps_its_problems_and_words_cut_to_the_contract():
    long = "The second woman at the left is not in the shot's words and must go. " * 10
    out, _ = settle({"verdict": "fix", "problems": [long] * 11, "fixWords": "Only @maya on the pier. " * 80})
    assert out["verdict"] == "fix" and out["by"] == "claude"
    assert len(out["problems"]) == 8 and all(len(p) <= 300 for p in out["problems"])
    assert len(out["fixWords"]) <= 1000 and out["fixWords"].endswith(".")
    assert not Contracts().errors(CHECK, out)


def test_a_fix_with_nothing_named_is_unverifiable_and_a_fix_without_words_uses_its_problems():
    out, said = settle({"verdict": "fix", "problems": [], "fixWords": "Make it better."})
    assert out == {"verdict": "unverifiable", "problems": [], "by": "claude"} and "no problem named" in said[0]
    out, said = settle({"verdict": "fix", "problems": ["@tom is missing."], "fixWords": " "})
    assert out["fixWords"] == "Make it again, correcting this: @tom is missing." and "without words" in said[0]


def test_unverifiable_keeps_why_and_never_words():
    out, _ = settle({"verdict": "unverifiable", "problems": ["The picture is almost black."], "fixWords": "brighter"})
    assert out == {"verdict": "unverifiable", "problems": ["The picture is almost black."], "by": "claude"}
    assert not Contracts().errors(CHECK, out)


# ── the call ────────────────────────────────────────────────────────────────

def test_the_call_sees_the_picture_then_the_refs_and_reads_their_cards_and_the_previous_problems():
    port = Port(FIX)
    refs = [ref("maya_front", card="A woman in a white dress and a blue scarf, front view."), ref("tom_front"),
            ref("pier_wide", role="setting", card="A wooden pier over blue water, wide.")]
    req = check_req(refs=refs, previous=["A third person stands behind @tom."])
    out = PictureChecker(port, model=lambda: "eu.anthropic.claude-opus-5-5").check(req, fetch_from(store()), effort="low")
    [call] = port.calls
    assert call["purpose"] == "picture_check" and call["model"] == "eu.anthropic.claude-opus-5-5"
    assert call["effort"] == "low" and call["vision"] is True and call["max_tokens"] == picturecheck.MAX_TOKENS
    assert len(call["images"]) == 4  # the picture, then three refs
    first = Image.open(io.BytesIO(base64.b64decode(call["images"][0]["data"])))
    assert max(first.size) == 1024
    assert max(Image.open(io.BytesIO(base64.b64decode(call["images"][1]["data"]))).size) == 512
    p = call["payload"]
    assert p["kind"] == "frame" and p["picture"] == 1 and p["expect"].startswith("@maya and @tom")
    assert p["refs"] == [
        {"name": "maya_front", "role": "character", "card": "A woman in a white dress and a blue scarf, front view.", "picture": 2},
        {"name": "tom_front", "role": "character", "picture": 3},
        {"name": "pier_wide", "role": "setting", "card": "A wooden pier over blue water, wide.", "picture": 4}]
    assert p["previous"] == {"problems": ["A third person stands behind @tom."]}
    assert "picture_check.v1" in call["system"] and "<!--" not in call["system"]
    assert out["check"]["verdict"] == "fix" and out["check"]["fixWords"].startswith("@maya and @tom alone")
    assert out["_usage"] == {"input_tokens": 3000, "output_tokens": 200} and out["rationale"] == "An invented extra."


def test_a_ref_whose_picture_does_not_load_is_still_read_by_its_card():
    files = store()
    del files[f"{CDN}/tom.png"]
    port = Port(PASS)
    PictureChecker(port).check(check_req(refs=[ref("tom_front", card="A man in a blue coat.")]), fetch_from(files))
    assert port.calls[0]["payload"]["refs"] == [{"name": "tom_front", "role": "character", "card": "A man in a blue coat."}]
    assert len(port.calls[0]["images"]) == 1


def test_at_most_six_ref_pictures_are_attached_and_every_card_is_read():
    files = store()
    refs = [ref(f"p{i}_front", card=f"Person {i}.") for i in range(9)]
    for r in refs:
        files[r["asset"]["url"]] = _png(Image.new("RGB", (100, 100)))
    port = Port(PASS)
    PictureChecker(port).check(check_req(refs=refs), fetch_from(files))
    call = port.calls[0]
    assert len(call["images"]) == 1 + picturecheck.REFS_SEEN
    assert [r["card"] for r in call["payload"]["refs"]] == [f"Person {i}." for i in range(9)]
    assert sum("picture" in r for r in call["payload"]["refs"]) == picturecheck.REFS_SEEN


@pytest.mark.parametrize("fail", [TimeoutError("slow"), RuntimeError("bedrock said no"), "not an object"])
def test_a_timeout_a_failure_or_an_answer_that_is_not_an_object_is_unverifiable_by_none_with_what_it_spent(fail):
    port = Port(fail)
    out = PictureChecker(port, model=lambda: "m").check(check_req(), fetch_from(store()))
    # The call failing says why (the run stops on it); an answer that is not an object is no outage.
    want = {"verdict": "unverifiable", "problems": [], "by": "none"}
    assert out["check"] == (want if fail == "not an object" else {**want, "why": str(fail)})
    assert out["rationale"].startswith("No check ran: Dex could not check this picture")
    assert out["_usage"] == {"input_tokens": 3000, "output_tokens": 200} and out["_model"] == "m"


def test_a_picture_that_cannot_be_read_makes_no_call():
    files = store()
    del files[f"{CDN}/frame.png"]
    port = Port(PASS)
    out = PictureChecker(port).check(check_req(refs=[ref("maya_front")]), fetch_from(files))
    assert not port.calls and out["check"] == {"verdict": "unverifiable", "problems": [], "by": "none"}
    files[f"{CDN}/frame.png"] = b"not a picture"
    out = PictureChecker(port).check(check_req(), fetch_from(files))
    assert not port.calls and out["check"]["by"] == "none"


def test_one_try_of_up_to_40_seconds_on_a_copy_of_the_port_within_the_room_left():
    seen = []

    class Timed(Port):
        def call(self, *a, **kw):
            seen.append(self.timeout)
            return super().call(*a, **kw)

    port = Timed(PASS)
    PictureChecker(port).check(check_req(), fetch_from(store()))
    PictureChecker(port).check(check_req(), fetch_from(store()), room_s=30.0)
    assert seen[0] == picturecheck.CHECK_S and 29 <= seen[1] <= 30 and port.timeout == 20.0


def test_no_checker_and_make():
    from director.claude import ClaudeDirector

    out = NoChecker("Claude is off for this agency").check(check_req())
    assert out["check"] == {"verdict": "unverifiable", "problems": [], "by": "none"} and "Claude is off" in out["rationale"]

    class Inner:
        per_click_model, shot_list_model, prompt_version = "eu.anthropic.claude-opus-5-5", "m", "v"
        port = Port(PASS)

    checker = picturecheck.make(ClaudeDirector(Inner()))
    assert isinstance(checker, PictureChecker) and checker.model == "eu.anthropic.claude-opus-5-5"
    assert isinstance(picturecheck.make(object()), NoChecker)


def test_the_prompt_checks_the_lessons_of_the_hand_made_films_and_never_taste():
    text = (picturecheck.PROMPTS / "picture_check.v1.md").read_text()
    for needle in ("no others", "Nobody shown twice", "invented extra", "scale between people", "side of the road",
                   "reflections", "No text, letters, logos", "Style, colour grade, composition and taste",
                   "Never answer `fix` when you cannot tell", "`fixWords`", "`previous`", "`card`", "One subject", "one person or one animal", "A place shows nobody", "Apparent age", "Count partial people too"):
        assert needle in text, needle


@pytest.mark.parametrize("bad", [{"verdict": "maybe", "problems": [], "fixWords": ""}, {"verdict": "pass", "problems": []}])
def test_the_schema_refuses_a_malformed_answer(bad):
    from jsonschema import Draft202012Validator

    assert list(Draft202012Validator(picturecheck.output_schema()).iter_errors(bad))


def test_a_check_claude_could_not_answer_says_why_so_the_run_can_stop():
    # Producer live round 5 (2026-12-11): a usage limit left every check unverifiable, and nobody was told.
    from director.model import ModelError
    port = Port(ModelError("You've hit your 5-hour limit · resets 1:10pm"))
    out = PictureChecker(port, model=lambda: "m").check(check_req(), fetch_from(store()))
    assert out["check"] == {"verdict": "unverifiable", "problems": [], "by": "none", "why": "You've hit your 5-hour limit · resets 1:10pm"}
    assert not Contracts().errors(CHECK, out["check"])
    # A picture that could not be read, or no model at all, is not Claude being unavailable: no why.
    assert "why" not in NoChecker().check(check_req())["check"]
