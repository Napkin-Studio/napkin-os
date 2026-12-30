"""Package 47, picture rescue (owner decision, 2026-12-06): a scene the lint refuses for a client, brand or person name or for a number
word is rewritten in code and used (never 'generic used' when nothing generic was); a picture that fails the fit check gets ONE second try
with a rewritten scene, inside the deck's cap; a slot still empty after that gets a designed panel from the deck's look, said in plain
words. Client names never reach a prompt sent to Runway. Hermetic: Runway, the guard, stage g and the fit check are recorded fakes; every
client and brand is invented."""
from __future__ import annotations

import io
import json
import types
from pathlib import Path

import pytest
from PIL import Image

from deck import imagegen, picture_controls as pc, spec
from deck import theme as themes
from deck.tests.test_images_gen import FakeRunway, card_id, go, hermetic, stages, wire   # noqa: F401  (fixtures)
from visuals import jobs, lint

CLIENT_WORDS = ("lumen",)   # go() builds every deck for the invented client 'Lumen Water'


@pytest.fixture
def plan_on(monkeypatch):
    monkeypatch.setattr(spec, "PICTURE_PLAN", True)


def _refused_cards(calls: list):
    """Stage g writing cards the lint refuses: the client's name and an unsourced number word, in the first call and in its one re-ask."""
    def call(req):
        calls.append(req)
        cards = {r["key"]: {"key_visual": f"a lumen bottle beside {'one' if i % 2 else 'a'} glass on a kitchen table at dawn",
                            "setting": "a quiet kitchen in soft light", "kind": "photo"} for i, r in enumerate(req["slots"])}
        return {"cards": cards}, {"usd": 0.05}
    return call


def _flow(monkeypatch, stages, tmp_path, fit_pass: bool):
    calls, looks = [], []
    fake = wire(monkeypatch, subjects=_refused_cards(calls))

    def fit(data, card):
        looks.append(card)
        return {"checked": True, "pass": fit_pass, "reason": "" if fit_pass else "the setting reads as a car park", "setting_seen": "a car park"}
    monkeypatch.setattr(imagegen, "FIT_CHECK", fit)
    _, text = go(stages, tmp_path / "o0", "--images", "subjects")
    go(stages, tmp_path / "o0", "--images", "subjects", "--yes-cost", card_id(text))
    _, plan_text = go(stages, tmp_path / "o1", "--images", "plan")
    deck, live_text = go(stages, tmp_path / "o2", "--images", "live", "--yes-cost", card_id(plan_text))
    return fake, calls, looks, plan_text, live_text, deck


def _no_client_in(fake: FakeRunway):
    prompts = [p.get("promptText") or "" for p in fake.posts]
    assert prompts, "pictures were sent"
    for p in prompts:
        assert not any(w in lint.tokens(p) for w in CLIENT_WORDS), p
        assert "beside one" not in p and "a few glass" not in p and "beside a glass" in p, p   # the number word out, the scene kept
    return prompts


def test_a_refused_scene_is_rewritten_in_code_and_used(monkeypatch, stages, tmp_path, plan_on):
    """Before: a refused card held its slot with no picture, and the card said 'generic used'. Now the names and the number word are
    taken out of the card's own scene, it is linted again and it is what is made."""
    fake, calls, looks, plan_text, live_text, deck = _flow(monkeypatch, stages, tmp_path, fit_pass=True)
    assert len(calls) == 2, "stage g and its one re-ask, nothing more"
    assert "rewritten without the refused words" in plan_text and "generic used" not in plan_text
    assert "description refused (it names the client, a brand or a person of this brief), rewritten without the refused words" in plan_text
    assert "description refused ('one' is a number in words no input states), rewritten without the refused words" in plan_text
    n = len(calls[0]["slots"])
    prompts = _no_client_in(fake)
    assert len(prompts) == n and all("A bottle beside a glass on a kitchen table at dawn" in p for p in prompts)
    made = [im for s in deck["slides"].values() for v in (s.get("slots") or {}).values() if isinstance(v, dict)
            for im in [v.get("image") or {}] if (im.get("from") or {}).get("kind") == "generated"]
    assert len(made) == n and not any((im.get("from") or {}).get("kind") == "panel" for s in deck["slides"].values()
                                      for v in (s.get("slots") or {}).values() if isinstance(v, dict) for im in [v.get("image") or {}])


def test_a_double_fit_failure_retries_once_then_puts_a_designed_panel_and_says_so(monkeypatch, stages, tmp_path, plan_on):
    fake, calls, looks, plan_text, live_text, deck = _flow(monkeypatch, stages, tmp_path, fit_pass=False)
    n = len(calls[0]["slots"])
    prompts = _no_client_in(fake)
    assert len(prompts) == 2 * n, "each slot: its picture and exactly one second try"
    retries = prompts[n:]
    assert len(looks) == 2 * n and not any("lumen" in lint.tokens(json.dumps(c)) for c in looks)   # the fit card is the rewritten one too
    assert all(p.startswith("The last frame showed a car park; this must be a quiet kitchen in soft light.") for p in retries)
    panels = {f"{sid}.{k}": v["image"] for sid, s in deck["slides"].items() for k, v in (s.get("slots") or {}).items()
              if isinstance(v, dict) and (v.get("image") or {}).get("from", {}).get("kind") == "panel"}
    assert len(panels) == n
    for ref, im in panels.items():
        assert im["status"] == "made" and im["asset"] in deck["assets"] and deck["assets"][im["asset"]]["rights"] == "own"
        assert im["reason"].startswith("Picture replaced by a designed panel: the picture did not fit its scene on two tries (the setting reads as a car park)")
    assert len({im["asset"] for im in panels.values()}) == n, "no two slots share one panel"
    import jsonschema
    schema = json.loads((Path(imagegen.__file__).parent / "deck.schema.json").read_text())
    assert [e.message for e in jsonschema.Draft7Validator(schema).iter_errors(deck)] == []
    needs = [x["text"] for x in deck["meta"].get("needs_you") or []]
    assert sum("Picture replaced by a designed panel: the picture did not fit its scene on two tries" in t for t in needs) == n
    rep = json.loads((tmp_path / "o2" / "report.json").read_text())
    assert set(rep["pictures"]["panels"]) == set(panels)
    assert f"{n} replaced by a designed panel" in rep["pictures"]["line"]
    view = json.loads((tmp_path / "o2" / pc.VIEW).read_text())
    for ref in panels:
        row = view["slots"][ref]
        assert row["message"].startswith("Picture replaced by a designed panel: ")
        assert not row["can"]["try_again"] and not row["can"]["change"] and not row["can"]["final"] and row["can"]["remove"]
    assert "a designed panel takes its place" in live_text


# ---------------------------------------------------------------------------------------------------------- the one second try and the cap

CARD = {"key_visual": "an empty bowl on a shelf edge", "setting": "inside a large, bright shop", "must_not": ["not a home"]}


def _fit_ctx(tmp_path, monkeypatch, cap):
    cache = tmp_path / "cache"
    cache.mkdir()
    (cache / "a.png").write_bytes(b"first")
    manifest = {"jobs": {"j1": {"file": "a.png", "state": "saved", "model": "gemini_image3.1_flash", "tier": "draft", "table_credits": 7}}}
    monkeypatch.setattr(jobs, "state", lambda j, c: j.get("state"))
    monkeypatch.setattr(jobs, "save_manifest", lambda c, m: None)
    monkeypatch.setattr(imagegen, "style_text_for", lambda style, banned: "")
    monkeypatch.setattr(imagegen.vstyle, "sendable", lambda style: [])
    ctx = types.SimpleNamespace(manifest=manifest, cache=cache, style=None, cap=cap, ledger=None, names=["Tabbel"],
                                inp=types.SimpleNamespace(marks=[]), deck={"meta": {"scene_names": ["Purrline"]}, "slides": {"s1": {"type": "idea"}}})
    plan = {"banned_imagery": [], "slots": {"k": {"key": "k", "slide": "s1", "job": "j1", "attempt": 1, "subject": "An empty bowl on a shelf edge.",
                                                  "card": CARD, "model": "gemini_image3.1_flash", "ratio": "16:9", "kind": "photo"}}}
    return ctx, plan, manifest, cache


def _regen(manifest, cache, made):
    def regen(todo):
        for t in todo:
            made.append(t)
            (cache / f"{t['key']}.png").write_bytes(b"second")
            manifest["jobs"][t["key"]] = {"file": f"{t['key']}.png", "state": "saved"}
    return regen


def test_a_second_try_that_would_pass_the_cap_is_not_made_and_the_reason_is_kept(tmp_path, monkeypatch, plan_on):
    ctx, plan, manifest, cache = _fit_ctx(tmp_path, monkeypatch, cap=0.10)   # $0.07 spent; a second try costs $0.07
    made, logs = [], []
    fail = {"checked": True, "pass": False, "reason": "it does not show the idea", "setting_seen": "a shop"}
    out = imagegen.fit_pass(ctx, plan, ["j1"], _regen(manifest, cache, made), check=lambda d, c: dict(fail), log=logs.append)
    assert made == [] and out["dropped"] == ["j1"] and not out["retried"]
    v = manifest["jobs"]["j1"]["fit"]
    assert "picture limit" in v["no_retry"] and "$0.07 of $0.10" in v["no_retry"]
    assert plan["slots"]["k"]["fit_failed"].startswith("the picture did not fit its scene (it does not show the idea); no second try: it would pass")
    assert "a designed panel takes its place" in logs[0]
    row = {**plan["slots"]["k"], "status": "made", "job": "j1", "slot": "picture"}
    assert imagegen.panel_reasons(ctx, {"slots": {"k": row}}) == {"s1.picture": plan["slots"]["k"]["fit_failed"]}
    ctx.cap = 0.20
    manifest["jobs"]["j1"].pop("fit")
    plan["slots"]["k"].update(job="j1", attempt=1)
    out = imagegen.fit_pass(ctx, plan, ["j1"], _regen(manifest, cache, made), check=lambda d, c: dict(fail), log=logs.append)
    assert len(made) == 1 and out["retried"] == ["j1"] and out["dropped"] == [made[0]["key"]]
    assert manifest["jobs"][made[0]["key"]]["fit"]["try"] == 2
    assert plan["slots"]["k"]["fit_failed"] == "the picture did not fit its scene on two tries (it does not show the idea)"


def test_a_second_try_is_made_once_whatever_the_second_verdict(tmp_path, monkeypatch, plan_on):
    ctx, plan, manifest, cache = _fit_ctx(tmp_path, monkeypatch, cap=2.0)
    made = []
    fail = {"checked": True, "pass": False, "reason": "the setting reads as a kitchen", "setting_seen": "a kitchen"}
    imagegen.fit_pass(ctx, plan, ["j1"], _regen(manifest, cache, made), check=lambda d, c: dict(fail), log=lambda *a: None)
    assert len(made) == 1
    plan["slots"]["k"]["slide"] = "s1"
    out = imagegen.fit_pass(ctx, plan, [made[0]["key"]], _regen(manifest, cache, made), check=lambda d, c: dict(fail), log=lambda *a: None)
    assert len(made) == 1, "the slot's two tries are used: never a third"
    assert out["dropped"] == [made[0]["key"]] and "two pictures were already tried" in manifest["jobs"][made[0]["key"]]["fit"]["no_retry"]


def test_what_the_vision_model_saw_never_carries_a_name_into_the_second_try(tmp_path, monkeypatch, plan_on):
    """The correction line quotes the vision model's words on what it saw; a brief name read off a shop sign is model output and must not
    reach Runway: the rewrite is linted like every scene and the name is taken out."""
    ctx, plan, manifest, cache = _fit_ctx(tmp_path, monkeypatch, cap=2.0)
    made = []
    fail = {"checked": True, "pass": False, "reason": "the setting reads as a tabbel store", "setting_seen": "a purrline store with two tills"}
    imagegen.fit_pass(ctx, plan, ["j1"], _regen(manifest, cache, made), check=lambda d, c: dict(fail), log=lambda *a: None)
    assert len(made) == 1
    toks = lint.tokens(made[0]["prompt"])
    assert "purrline" not in toks and "tabbel" not in toks and "two" not in toks
    assert "this must be inside a large, bright shop" in made[0]["prompt"]


# ---------------------------------------------------------------------------------------------------------- the rewrite and the panel

NAMES = lint.name_words(["Tessaly Health", "Calmora Night launch", "Calmora", "Night", "Blue"])


def test_the_rewrite_strips_names_and_number_words_and_keeps_the_scene():
    chk = lambda t: lint.lint_scene(t, [], NAMES, numbers=set())   # noqa: E731
    named = "A wide view of a pharmacy counter at the edge of evening, muted night-blue shelves behind, an empty space by the till."
    assert "names the client" in chk(named)
    got = imagegen.rewrite_scene(named, chk(named), chk, NAMES)
    assert got and chk(got) is None and "night" not in got.lower() and "pharmacy counter" in got and "empty space by the till" in got
    counted = "A calm image of the pharmacy counter and one plain blank card by the till turned towards it."
    got = imagegen.rewrite_scene(counted, chk(counted), chk, NAMES)
    assert got and chk(got) is None and "one" not in lint.tokens(got) and "plain blank card by the till" in got
    assert not imagegen.REWRITABLE.search("it names banned imagery (pills)")   # banned imagery is never rewritten around
    assert not imagegen.REWRITABLE.search("it asks for the style of someone")


def test_a_scene_no_rewrite_can_save_gets_a_panel_reason():
    ctx = types.SimpleNamespace(manifest={"jobs": {}})
    plan = {"slots": {"k1": {"slide": "s01", "slot": "picture", "status": "held", "subject_refused": "it names banned imagery (pills)",
                             "reason": "no picture: the scene was refused (it names banned imagery (pills))"},
                      "k2": {"slide": "s02", "slot": "picture", "status": "held", "reason": "no scene card yet: stage g writes it"},
                      "k3": {"slide": "s03", "slot": "picture", "status": "planned"}}}
    got = imagegen.panel_reasons(ctx, plan)
    assert got == {"s01.picture": "the scene was refused (it names banned imagery (pills)) and no rewrite of it passed"}


def test_the_panel_is_the_decks_own_colours_and_two_slots_never_share_one():
    th = themes.get_theme(themes.DEFAULT, {"colors": {"accent": "2A5C8F"}})
    a, w, h = imagegen.panel_png(th, "16:9", "d1:s01.picture")
    b, _, _ = imagegen.panel_png(th, "16:9", "d1:s07.picture")
    assert a != b and (w, h) == (1920, 1080)
    im = Image.open(io.BytesIO(a)).convert("RGB")
    assert im.getpixel((int(w * 0.10), int(h * 0.30))) == (0x2A, 0x5C, 0x8F)   # the left side: the brand's accent, flat
    assert imagegen.panel_png(th, "9:16", "x")[1:] == (1080, 1920)


def test_a_panel_fills_only_a_slot_still_empty(tmp_path):
    deck = {"meta": {}, "order": ["s01", "s02"], "slides": {
        "s01": {"type": "title", "title": "A cover", "slots": {"picture": {"kind": "image", "image": {"kind": "photo", "status": "empty", "aspect": "16:9", "basis": "creative"}}}},
        "s02": {"type": "idea", "title": "The idea", "slots": {"picture": {"kind": "image", "image": {"kind": "photo", "status": "empty", "aspect": "4:3", "basis": "creative",
                                                                                                    "removed": {"by": "human:ann", "at": "t"}}}}}}}
    got = imagegen.place_panels(deck, {"s01.picture": "why one", "s02.picture": "why two"}, tmp_path)
    assert got == ["s01.picture"]
    im = deck["slides"]["s01"]["slots"]["picture"]["image"]
    assert im["from"] == {"kind": "panel"} and (tmp_path / deck["assets"][im["asset"]]["file"]).is_file()
    assert deck["slides"]["s02"]["slots"]["picture"]["image"]["status"] == "empty"   # a person removed it: it stays removed
    assert deck["meta"]["needs_you"] == [{"kind": "check", "text": "A cover: Picture replaced by a designed panel: why one", "slide": "s01", "check": "picture_panel"}]
