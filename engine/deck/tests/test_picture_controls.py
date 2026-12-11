"""deck-picture-controls (Sai, 2026-12-01): the enough-pictures check, the gap fill within the $2.00 cap (one stage g call, Production's
models, never paid twice), each slot's versions surviving a rebuild, and Review's actions (Try again, Change this picture, Apply / Keep both
/ Discard, Pick, Delete, Replace, Remove, Make final). Hermetic: Runway, the guard and stage g are the recorded fakes of test_images_gen."""
from __future__ import annotations

import io
import json
from pathlib import Path

import pytest
from PIL import Image

from deck import imagegen, picture_controls as pc
from deck import server as srv
from deck.tests.test_images_gen import FakeRunway, fake_subjects, go, hermetic, stages, wire   # noqa: F401  (fixtures)
from visuals import jobs, runway

ROOT = Path(__file__).resolve().parents[3]


def _png(path: Path, colour=(120, 80, 40), size=(160, 90)) -> dict:
    buf = io.BytesIO()
    Image.new("RGB", size, colour).save(buf, "PNG")
    path.write_bytes(buf.getvalue())
    import hashlib
    return {"sha256": hashlib.sha256(buf.getvalue()).hexdigest(), "mime": "image/png", "width": size[0], "height": size[1], "rights": "generated"}


def _report(out: Path) -> dict:
    return json.loads((Path(out) / "report.json").read_text())


def _view(out: Path) -> dict:
    return json.loads((Path(out) / pc.VIEW).read_text())


def _review(tmp_path: Path, name: str, pictures: dict) -> str:
    f = tmp_path / f"{name}.json"
    f.write_text(json.dumps({"pictures": pictures}))
    return str(f)


def _made(deck: dict) -> dict:
    """``{'<slide>.<slot>': image}`` of the generated pictures on the deck."""
    return {f"{sid}.{n}": v["image"] for sid in deck["order"] for n, v in (deck["slides"][sid].get("slots") or {}).items()
            if isinstance(v, dict) and v.get("kind") == "image" and (v["image"].get("from") or {}).get("kind") == "generated" and v["image"].get("asset")}


# ------------------------------------------------------------------------------------------------ the check (no model)

def _deck(pics: list) -> dict:
    """A small presented deck: ``pics`` is [(type, title, asset or None)], then an appendix divider."""
    order, slides, assets = [], {}, {}
    for i, (t, title, aid) in enumerate(pics, 1):
        sid = f"s{i:02d}"
        im = {"kind": "photo", "status": "made" if aid else "empty", "aspect": "16:9", "basis": "creative"}
        if aid:
            im.update(asset=aid, **{"from": {"kind": "production", "key": aid}})
            assets[aid] = {"sha256": aid[4:] * 6, "file": f"assets/{aid}.png", "mime": "image/png", "width": 1, "height": 1, "rights": "own"}
        order.append(sid)
        slides[sid] = {"type": t, "title": title, "slots": {"picture": {"kind": "image", "image": im}}}
    order.append("s99")
    slides["s99"] = {"type": "appendix", "title": "Appendix", "slots": {}}
    return {"order": order, "slides": slides, "assets": assets, "meta": {}}


def test_the_check_counts_places_distinct_pictures_repeats_and_the_short_slots():
    deck = _deck([("title", "Cover", "img_aaaaaaaaaaaa"), ("audience", "Who", "img_aaaaaaaaaaaa"), ("idea", "The idea", None),
                  ("execution", "Launch film", "img_aaaaaaaaaaaa"), ("execution", "Launch day", "img_aaaaaaaaaaaa"), ("proposition", "Prop", None)])
    chk = pc.check(deck)
    assert chk["wanted"] == 5   # the proposition is optional (never made), the appendix is not presented
    assert chk["distinct"] == 1
    # the audience repeats the cover; the first execution may reuse it (the work strip); the second sits right after it
    assert chk["repeats"] == ["s02.picture", "s05.picture"]
    assert chk["short"] == ["s02.picture", "s03.picture", "s05.picture"]
    assert pc.check(deck, "none")["wanted"] == 0
    assert "s01.picture" not in [f"{s}.{n}" for s, n in pc.wanted(deck, "creative")]   # the cover only with creative_cover


def test_the_slot_that_matters_more_keeps_a_shared_picture():
    """Lúnasa 2026-12-01: the cover took still 1 and the idea still 2; the spare fill gave the audience still 2 again. The audience gives way
    (it is the repeat, so the gap fill briefs it), never the idea, and the report names the same slot the fill briefed."""
    deck = _deck([("title", "Cover", "img_aaaaaaaaaaaa"), ("audience", "Who", "img_bbbbbbbbbbbb"), ("proposition", "Prop", None),
                  ("idea", "The idea", "img_bbbbbbbbbbbb"), ("execution", "Launch film", "img_aaaaaaaaaaaa")])
    chk = pc.check(deck)
    assert chk["wanted"] == 4 and chk["repeats"] == ["s02.picture"] and chk["short"] == ["s02.picture"]
    assert chk["by_source"] == {"production": 3}
    nxt = _deck([("idea", "The idea", "img_aaaaaaaaaaaa"), ("audience", "Who", "img_aaaaaaaaaaaa")])
    assert pc.check(nxt)["repeats"] == ["s02.picture"]   # next to each other: the audience gives way too


def test_the_line_says_a_made_picture_the_guard_flagged_is_left_out():
    """G4 UAT (item 70): 'Pictures: 5 places, 4 made' while the log said refused=1 and one of the 4 was not on its slide. The line names the
    flagged picture apart, so it matches what the slides show."""
    deck = _deck([("title", "Cover", "img_aaaaaaaaaaaa"), ("audience", "Who", "img_bbbbbbbbbbbb"), ("idea", "The idea", "img_cccccccccccc")])
    for sid in deck["order"][:3]:
        deck["slides"][sid]["slots"]["picture"]["image"]["from"] = {"kind": "generated"}
    deck["slides"]["s02"]["slots"]["picture"]["image"]["status"] = "flagged"
    chk = pc.check(deck)
    assert chk["flagged"] == ["s02.picture"] and chk["by_source"] == {"generated": 3}
    line = pc.line(chk, 0.3, 2.0, True)
    assert "3 made" in line and "1 of those flagged by the picture check and left out until you check it (slide 2)" in line
    assert "flagged" not in pc.check(_deck([("title", "Cover", "img_aaaaaaaaaaaa")]))


def test_a_refused_brief_is_stripped_of_the_refused_words_else_the_template_is_used():
    from visuals import lint
    ck = lambda t: lint.lint_scene(t, [], {}, numbers=set())   # noqa: E731
    subj = ("A worker's hand lifts a half-drunk mug from the desk without the eyes leaving the work, medium shot from behind the shoulder, "
            "an ordinary open-plan office.")
    got, how = imagegen.rescue_subject(subj, ck(subj), ck, "audience")
    assert how == "stripped" and "half" not in got and "mug from the desk" in got and ck(got) is None
    got, how = imagegen.rescue_subject("A phone and one cup on a long kitchen table by the window.", "'one' is a number in words", ck, "idea")
    assert how == "stripped" and got == "A phone and a cup on a long kitchen table by the window."   # 'one' is 'a'; never 'phone'
    got, how = imagegen.rescue_subject("", "no scene card was written", ck, "idea")
    assert how == "template" and got == imagegen.TEMPLATES["idea"]
    assert imagegen.rescue_subject("Sale fifty fifty", "'fifty' is a number", lambda t: "refused", "idea") == (None, None)


AUDIENCE = {"type": "audience", "title": "Our drinkers already love coffee, but their afternoon cup has gone on autopilot.",
            "blocks": [{"kind": "text", "text": "Office and hybrid workers aged 25-40 in Dublin and Cork, on two or more coffees a day."},
                       {"kind": "text", "text": "Second-coffee regulars who want the afternoon break back.", "aside": "also"}]}
NAMES = {"words": {"office", "dublin", "cork", "nasa", "cold"}, "phrases": ["l nasa cold brew"]}


def _scene_ok(t):
    from visuals import lint
    return lint.lint_scene(t, [], NAMES, numbers=set())


def test_scrub_keeps_the_scene_and_takes_out_numbers_and_the_briefs_names():
    got = imagegen.scrub("Office and hybrid workers aged 25-40 in Dublin and Cork, on two or more coffees a day.", NAMES)
    assert got == "Workplace and hybrid workers on a few coffees a day." and _scene_ok(got) is None
    got = imagegen.scrub("A worker lifts a half-drunk can of Lúnasa from one desk in a cold open-plan office.", NAMES)
    assert _scene_ok(got) is None and "half" not in got and "nasa" not in got.lower() and "workplace" in got and "chilled" in got
    assert imagegen.scrub("Aoife lifts a mug.", {"words": {"aoife"}, "phrases": []}) == "A person lifts a mug."


def test_the_last_resort_scene_comes_from_the_slides_own_words_never_a_fixed_one():
    scenes = imagegen.slide_scene(AUDIENCE, "audience", NAMES)
    assert scenes[0] == "Workplace and hybrid workers on a few coffees a day, in the afternoon, at a desk. A single moment, seen as it happens."
    assert all(_scene_ok(t) is None for t in scenes)
    assert imagegen.TEMPLATES["audience"] not in scenes
    # the brief cannot be saved: the slide's own scene, not the kitchen template
    got, how = imagegen.rescue_subject("Lúnasa Lúnasa Lúnasa", "it names the client, a brand or a person of this brief",
                                       lambda t: "refused" if "nasa" in t.lower() or len(t.split()) < 4 else _scene_ok(t), "audience", NAMES, AUDIENCE)
    assert how == "slide" and "in the afternoon, at a desk" in got
    assert imagegen.rescue_subject("x", "refused", lambda t: None if t == imagegen.TEMPLATES["idea"] else "refused", "idea", NAMES, {})[1] == "template"


def test_try_again_takes_the_slots_brief_as_it_stands_now(monkeypatch, tmp_path):
    import types
    from deck import spec
    monkeypatch.setattr(spec, "PICTURE_PLAN", True)
    monkeypatch.setattr(imagegen, "style_text_for", lambda style, banned: "")
    (tmp_path / imagegen.STAGE_G_FILE).write_text(json.dumps({"stage": "g", "subjects": {"audience:audience.picture": {
        "subject": "", "refused": "it names the client, a brand or a person of this brief",
        "refused_subject": "A worker lifts a half-drunk mug in a cold open-plan office in the afternoon, medium shot from behind."}}}))
    ctx = types.SimpleNamespace(stages=tmp_path, banned_extra=[], deck={"meta": {"scene_names": ["Office", "Cold", "Dublin"]}}, names=[], style=None)
    got = imagegen.fresh_brief(ctx, "audience:audience.picture", AUDIENCE, [], set())
    assert got.startswith("A worker lifts a mug in a chilled open-plan workplace in the afternoon") and imagegen.TEMPLATES["audience"] not in got
    assert imagegen.fresh_brief(ctx, "idea:idea.picture", {**AUDIENCE, "type": "idea"}, [], set()) is None   # no record for that slot


def test_the_gap_fill_makes_a_picture_from_a_refused_brief_after_its_one_re_ask(monkeypatch, stages, tmp_path):
    """Under the picture plan a scene card the lint refuses is re-asked once (stage g's redo); the gap fill then takes the refused words out
    and makes the picture. The report says what was used, and it is what reached Runway."""
    from deck import spec
    monkeypatch.setattr(spec, "PICTURE_PLAN", True)
    calls = []

    def call(req):
        calls.append(req)
        cards = {r["key"]: {"key_visual": "a hand lifts a half-drunk mug from a desk", "setting": "an ordinary open-plan office", "kind": "photo"}
                 for r in req["slots"]}
        return {"cards": cards}, {"usd": 0.05}
    fake = wire(monkeypatch, subjects=call)
    out = tmp_path / "o"
    go(stages, out, "--images", "auto")
    assert len(calls) == 2, "the first call and its one re-ask, nothing more"
    assert fake.posts and len(fake.posts) == len(calls[0]["slots"])
    assert all("half" not in p["promptText"] and "mug from a desk" in p["promptText"] for p in fake.posts)
    rep = _report(out)
    assert rep["images"]["refusals"] and all(r["used"] == "the brief with the refused words taken out" for r in rep["images"]["refusals"])
    assert rep["pictures"]["made"] == len(fake.posts) and rep["pictures"]["short"] == []


def test_a_removed_slot_is_not_wanted_and_not_refilled():
    deck = _deck([("title", "Cover", None), ("idea", "The idea", None)])
    deck["slides"]["s02"]["slots"]["picture"]["image"]["removed"] = {"by": "person", "at": "t"}
    assert pc.check(deck)["short"] == ["s01.picture"]
    from deck import images
    assert images._free(deck["slides"]["s02"]["slots"]["picture"]["image"]) is False
    deck["slides"]["s02"]["type"] = "idea"
    assert all(c["sid"] != "s02" for c in imagegen.candidate_slots(deck))


def test_the_line_reads_as_the_owner_wrote_it():
    chk = {"wanted": 6, "by_source": {"production": 2, "generated": 4}, "short": []}
    assert pc.line(chk, 0.32, 2.0, True) == "Pictures: 6 places, 2 from Production, 4 made (drafts)"   # UAT 2026-12-10: never a cost on the page
    assert "$" not in pc.line({"wanted": 2, "by_source": {}, "short": []}, 0.45, 2.0, True)
    off = pc.line({"wanted": 3, "by_source": {"production": 1}, "short": ["s03.picture"]}, 0, 2.0, False)
    assert off == "Pictures: 3 places, 1 from Production, 1 still without a picture (making pictures is off)"


# ------------------------------------------------------------------------------------------------ models, prices, the cap

def test_the_models_and_prices_agree_with_productions_runway_sheet():
    sheet = ROOT / "production-tool" / "contracts" / "capabilities" / "runway.json"
    if not sheet.is_file():
        pytest.skip("production-tool/ is not in this tree (the engine image copies engine/ only)")
    r = json.loads(sheet.read_text())
    assert r["ops"]["generate"]["model"] == pc.OPS["generate"]["model"]
    assert pc.OPS["generate"]["fallback"] in [a["model"] for a in r["ops"]["generate"].get("alternates") or []]
    assert r["ops"]["frame_edit"]["model"] == pc.OPS["frame_edit"]["model"]
    assert r["ops"]["upscale"]["model"] == pc.OPS["upscale"]["model"] and r["ops"]["upscale"]["defaults"]["scaleFactor"] == pc.OPS["upscale"]["scale"]
    for m in ("gemini_image3_pro", "gemini_image3.1_flash"):
        assert r["models"][m]["pricing"]["byResolution"] == pc.CREDITS[m]
    up = r["models"]["magnific_precision_upscaler_v2"]["pricing"]
    assert (up["credits"], up["overPx"], up["overPxCredits"]) == tuple(pc.CREDITS["magnific_precision_upscaler_v2"][k] for k in ("image", "over_px", "over_px_credits"))
    assert r["usdPerCredit"] == pc.USD_PER_CREDIT
    assert runway.credits_for("gemini_image3_pro", "1K") == pc.credits_for("gemini_image3_pro")


def test_new_pictures_use_pro_and_fall_back_to_flash_only_when_only_flash_fits():
    assert pc.fill_model(2.0) == "gemini_image3_pro"
    assert pc.fill_model(0.1) == "gemini_image3.1_flash"
    assert pc.fill_model(0.05) is None
    assert pc.upscale_credits(1344, 768) == 25 and pc.upscale_credits(2400, 1792) == 150


def test_the_engine_default_cap_is_two_dollars(monkeypatch):
    monkeypatch.delenv("NAPKIN_DECK_IMAGES_MAX_USD", raising=False)
    assert jobs.CAP_DEFAULT_USD == 2.0 and jobs.CAP_MAX_USD == 2.5
    from deck import spec
    assert spec.PICTURE_CAP_USD_DEFAULT == 2.0


def test_the_palette_goes_in_as_plain_colour_words_only():
    line = pc.palette_line({"colours": {"accent": "E8A93A", "panel": "1F4D3A"}})
    assert line.startswith("Accents in ") and not any(ch.isdigit() for ch in line) and "#" not in line
    assert pc.palette_line({}) == ""


# ------------------------------------------------------------------------------------------------ the store and the free actions

def test_versions_pick_apply_keep_both_discard_and_delete(tmp_path):
    st = pc.Store(tmp_path / "images")
    a, b, c = (_png(tmp_path / f"{n}.png", col) for n, col in (("a", (10, 10, 10)), ("b", (200, 10, 10)), ("c", (10, 200, 10))))
    v1 = pc.add_version(st, "idea:idea.picture", tmp_path / "a.png", a, kind="original", by="person", picked=True)
    v2 = pc.add_version(st, "idea:idea.picture", tmp_path / "b.png", b, kind="edited", by="person", picked=False, proposal_=True, parent=1)
    e = st.entry("idea:idea.picture")
    assert pc.current(e) is v1 and pc.proposal(e) is v2 and (st.root / v2["file"]).is_file()
    acts = [{"id": "pa_1", "ref": "s04.picture", "slide": "s04", "slot": "picture", "slot_key": "idea:idea.picture", "action": "apply", "version": 2, "by": "person", "at": "t1"}]
    pc.apply_free(st, acts, {"slides": {}, "order": []}, {})
    assert pc.current(e) is v2 and v1 in pc.live(e)   # Apply never overwrites: v1 stays
    v3 = pc.add_version(st, "idea:idea.picture", tmp_path / "c.png", c, kind="generated", by="person", picked=False, proposal_=True, parent=2)
    pc.apply_free(st, [{**acts[0], "id": "pa_2", "action": "discard", "version": 3}], {"slides": {}, "order": []}, {})
    assert v3 not in pc.live(e) and v3 in e["versions"] and pc.current(e) is v2   # discarded: out of the strip, kept in the record
    pc.apply_free(st, [{**acts[0], "id": "pa_3", "action": "delete", "version": 1}], {"slides": {}, "order": []}, {})
    assert "only a picture made here" in st.messages["s04.picture"].lower() and v1 in pc.live(e)
    pc.apply_free(st, [{**acts[0], "id": "pa_4", "action": "delete", "version": 2}], {"slides": {}, "order": []}, {})
    assert v2 not in pc.live(e) and pc.current(e) is v1   # the current one deleted: the one before is on the slide again
    st.save()
    again = pc.Store(tmp_path / "images")
    assert [v["version"] for v in again.entry("idea:idea.picture")["versions"]] == [1, 2, 3]   # a rebuild reads every version back
    assert {"pa_1", "pa_2", "pa_3", "pa_4"} <= set(again.data["done"])


def test_an_action_is_applied_once_and_a_strange_one_is_refused_in_words(tmp_path):
    st = pc.Store(tmp_path / "images")
    review = {"pictures": {"s04.picture": {"action": "remove", "by": "person", "at": "t"}, "s05.picture": {"action": "paint", "by": "person", "at": "t"},
                           "s06.picture": {"action": "pick", "version": 1}}}
    refs = {"s04.picture": "idea:idea.picture", "s05.picture": "audience:audience.picture", "s06.picture": "title:cover.picture"}
    got = pc.pending(review, refs, st)
    assert [a["ref"] for a in got] == ["s04.picture"] and got[0]["slot_key"] == "idea:idea.picture"
    assert "not a picture action" in st.messages["s05.picture"] and "who asked" in st.messages["s06.picture"]
    st.mark(got[0]["id"])
    assert pc.pending(review, refs, st) == []
    assert pc.pending({"pictures": {"s04.picture": {"action": "regenerate", "by": "human:p", "at": "t2"}}}, refs, st)[0]["action"] == "try_again"


# ------------------------------------------------------------------------------------------------ the gap fill, end to end

def test_the_gap_fill_makes_the_short_slots_with_one_subject_call_and_never_pays_twice(monkeypatch, stages, tmp_path):
    rec = []
    fake = wire(monkeypatch, subjects=fake_subjects(rec))
    out = tmp_path / "o"
    d, text = go(stages, out, "--images", "auto")
    assert len(rec) == 1, "one stage g call, batched over every short slot"
    asked = {s["key"] for s in rec[0]["slots"]}
    assert asked and len(fake.posts) == len(asked)
    assert {p["model"] for p in fake.posts} <= {"gemini_image3_pro", "gemini_image3.1_flash"} and fake.posts[0]["model"] == "gemini_image3_pro"
    p = _report(out)["pictures"]
    assert p["auto"] is True and p["cap_usd"] == 2.0 and p["made"] == len(asked) and p["short"] == [] and 0 < p["spent_usd"] <= 2.0
    assert p["line"].startswith(f"Pictures: {p['wanted']} places") and "made (drafts)" in p["line"] and "$" not in p["line"]
    made = _made(d)
    assert len(made) == len(asked)
    for im in made.values():
        assert d["assets"][im["asset"]]["rights"] == "generated" and im["versions"][0]["kind"] == "generated" and im["status"] in ("made", "flagged")
    assert "PICTURE COST CARD" not in text, "the switch on: no card waits for a click"
    go(stages, out, "--images", "auto")
    assert len(rec) == 1 and len(fake.posts) == len(asked), "an unchanged request is never paid twice"


def test_with_the_switch_off_nothing_is_made_without_a_yes(monkeypatch, stages, tmp_path):
    fake = wire(monkeypatch)
    d, text = go(stages, tmp_path / "o", "--images", "plan")
    assert fake.posts == [] and "SUBJECT CARD" in text
    p = _report(tmp_path / "o")["pictures"]
    assert p["auto"] is False and p["made"] == 0 and p["short"] and p["line"].endswith("(making pictures is off)")


def test_the_gap_fill_stops_at_the_cap_with_a_plain_word(monkeypatch, stages, tmp_path):
    fake = wire(monkeypatch)
    go(stages, tmp_path / "o", "--images", "auto", cap=0.1)   # stage g fits ($0.05); no picture does
    assert fake.posts == []
    p = _report(tmp_path / "o")["pictures"]
    assert p["stopped"].startswith("Not made: this deck's pictures have reached their cap") and p["short"]


def test_flash_steps_in_when_only_flash_fits(monkeypatch, stages, tmp_path):
    fake = wire(monkeypatch)
    go(stages, tmp_path / "o", "--images", "auto", cap=0.13)   # $0.05 for stage g, then $0.07 for one Flash picture; Pro ($0.20) never fits
    assert [p["model"] for p in fake.posts] == ["gemini_image3.1_flash"]


# ------------------------------------------------------------------------------------------------ Review's actions, end to end

def test_review_actions_keep_versions_across_rebuilds(monkeypatch, stages, tmp_path):
    fake = wire(monkeypatch)
    out = tmp_path / "o"
    d, _ = go(stages, out, "--images", "auto")
    ref, im = next(iter(_made(d).items()))
    v1 = im["asset"]
    sent = len(fake.posts)

    # Change this picture: Production's frame_edit (the picture as @current, the words), back as a proposal; the slide keeps v1
    d, _ = go(stages, out, "--images", "auto", "--review", _review(tmp_path, "r1", {ref: {"action": "change", "words": "Make the light warmer", "mode": "parts", "by": "human:person", "at": "t1"}}))
    body = fake.posts[-1]
    assert len(fake.posts) == sent + 1 and body["model"] == "gemini_image3_pro" and "@current" in body["promptText"]
    assert "No logos, no brand names, no readable signage or text" in body["promptText"]   # the rails go with every change
    assert body["referenceImages"][0]["tag"] == "current"
    sid, slot = ref.split(".")
    im = d["slides"][sid]["slots"][slot]["image"]
    assert im["asset"] == v1 and [v["kind"] for v in im["versions"]] == ["generated", "edited"] and im["versions"][1]["proposal"] is True
    view = _view(out)["slots"][ref]
    assert view["proposal"] == 2 and "Apply, Keep both or Discard" in view["message"]
    assert not any("$" in json.dumps(v) for v in view["versions"]), "no price on any version or button"

    # Apply: v2 on the slide, v1 kept; a rebuild with no new action keeps both and pays nothing
    d, _ = go(stages, out, "--images", "auto", "--review", _review(tmp_path, "r2", {ref: {"action": "apply", "version": 2, "by": "person", "at": "t2"}}))
    im = d["slides"][sid]["slots"][slot]["image"]
    v2 = im["asset"]
    assert v2 != v1 and len(im["versions"]) == 2
    n = len(fake.posts)
    d, _ = go(stages, out, "--images", "auto", "--review", _review(tmp_path, "r2b", {ref: {"action": "apply", "version": 2, "by": "person", "at": "t2"}}))
    assert d["slides"][sid]["slots"][slot]["image"]["asset"] == v2 and len(fake.posts) == n

    # Make final: Production's upscale on the picture the person likes, applied at once
    d, _ = go(stages, out, "--images", "auto", "--review", _review(tmp_path, "r3", {ref: {"action": "final", "by": "human:person", "at": "t3"}}))
    assert fake.posts[-1].get("scaleFactor") == 2 and fake.posts[-1]["model"] == "magnific_precision_upscaler_v2"
    im = d["slides"][sid]["slots"][slot]["image"]
    assert im["versions"][-1]["edits"] == [{"op": "upscale", "params": {"scale": 2}}] and im["asset"] == im["versions"][-1]["asset"]

    # Remove: the slot is empty, the text layout returns, and the gap fill never refills it
    n = len(fake.posts)
    d, _ = go(stages, out, "--images", "auto", "--review", _review(tmp_path, "r4", {ref: {"action": "remove", "by": "person", "at": "t4"}}))
    im = d["slides"][sid]["slots"][slot]["image"]
    assert im["status"] == "empty" and im["removed"]["by"] == "person" and len(fake.posts) == n
    d, _ = go(stages, out, "--images", "auto", "--review", _review(tmp_path, "r4", {ref: {"action": "remove", "by": "person", "at": "t4"}}))
    assert d["slides"][sid]["slots"][slot]["image"]["status"] == "empty" and len(fake.posts) == n

    # Pick v1 again: free, the picture is back
    d, _ = go(stages, out, "--images", "auto", "--review", _review(tmp_path, "r5", {ref: {"action": "pick", "version": 1, "by": "person", "at": "t5"}}))
    im = d["slides"][sid]["slots"][slot]["image"]
    assert im["asset"] == v1 and not im.get("removed") and len(fake.posts) == n and len(im["versions"]) == 3


def test_try_again_and_replace(monkeypatch, stages, tmp_path):
    fake = wire(monkeypatch)
    out = tmp_path / "o"
    d, _ = go(stages, out, "--images", "auto")
    made = list(_made(d).items())
    assert len(made) >= 2
    (ref, im), (other, oim) = made[0], made[1]
    n = len(fake.posts)
    d, _ = go(stages, out, "--images", "auto", "--review", _review(tmp_path, "t1", {ref: {"action": "try_again", "by": "human:person", "at": "t1"}}))
    assert len(fake.posts) == n + 1 and fake.posts[-1]["promptText"] == im["prompt"]   # the same brief
    assert _view(out)["slots"][ref]["proposal"] == 2
    d, _ = go(stages, out, "--images", "auto", "--review", _review(tmp_path, "t2", {other: {"action": "replace", "source": "generated", "key": im["asset"], "by": "person", "at": "t2"}}))
    sid, slot = other.split(".")
    got = d["slides"][sid]["slots"][slot]["image"]
    assert got["asset"] == im["asset"] and [v["version"] for v in got["versions"]] == [1, 2] and len(fake.posts) == n + 1


def test_a_paid_action_stops_at_the_cap_whatever_the_switch(monkeypatch, stages, tmp_path):
    fake = wire(monkeypatch)
    out = tmp_path / "o"
    d, _ = go(stages, out, "--images", "auto", cap=0.3)   # stage g and one Pro picture: $0.25 of $0.30
    ref = next(iter(_made(d)))
    n = len(fake.posts)
    go(stages, out, "--images", "plan", "--review", _review(tmp_path, "c", {ref: {"action": "change", "words": "Make the light warmer", "by": "human:person", "at": "t"}}), cap=0.3)
    assert len(fake.posts) == n and _view(out)["slots"][ref]["message"].startswith("Not made: this deck's pictures have reached their cap")


# ------------------------------------------------------------------------------------------------ the engine server

def test_the_server_reads_the_switch_and_passes_auto_or_plan(tmp_path):
    assert srv.make_pictures({}) is True
    assert srv.make_pictures({"look": {"make_pictures": False}}) is False and srv.make_pictures({"look": {"make_pictures": {"on": True}}}) is True
    with pytest.raises(srv.Refused):
        srv.make_pictures({"look": {"make_pictures": "yes"}})
    assert "pictures.json" in srv.SERVED
    from deck.tests.test_server import FERN, INPUTS
    # deck-picture-rule: auto (or plan) needs a Runway key as well as NAPKIN_DECK_IMAGES=1; the key is in this server's environment
    env = {"NAPKIN_DECK_DATA": str(tmp_path / "runs"), "NAPKIN_DECK_REPLAY": str(FERN / "stages"), "NAPKIN_DECK_PORT": "0", "NAPKIN_DECK_IMAGES": "1"}
    cfg = srv.Settings({**env, "RUNWAYML_API_SECRET": "rw_TEST"})
    s = srv.Server(cfg)
    d = srv.Doc(tmp_path / "doc", "doc")
    on = srv.validate_request({"doc": "doc", "inputs": INPUTS, "mode": "replay", "render": True}, cfg)
    off = srv.validate_request({"doc": "doc", "inputs": INPUTS, "mode": "replay", "render": True, "look": {"make_pictures": False}}, cfg)
    assert s.image_args(d, on, None)[:2] == ["--images", "auto"] and s.image_args(d, off, None)[:2] == ["--images", "plan"]


def test_the_server_hands_the_picture_actions_and_the_store_to_the_build(tmp_path, monkeypatch):
    from deck.tests.test_server import FERN, INPUTS
    cfg = srv.Settings({"NAPKIN_DECK_DATA": str(tmp_path / "runs"), "NAPKIN_DECK_REPLAY": str(FERN / "stages"), "NAPKIN_DECK_PORT": "0"})
    s = srv.Server(cfg)
    d = srv.Doc(tmp_path / "doc", "doc")
    d.folder = tmp_path / "doc" / "k"
    seen = []
    monkeypatch.setattr(srv.run_deck, "main", lambda argv: seen.append(list(argv)) or {})
    pics = {"s04.picture": {"action": "remove", "by": "person", "at": "t"}}
    req = srv.validate_request({"doc": "doc", "inputs": INPUTS, "mode": "replay", "render": True, "review": {"pictures": pics}}, cfg)
    s.call_engine(d, req, None)
    argv = seen[0]
    assert json.loads(Path(argv[argv.index("--review") + 1]).read_text()) == {"pictures": pics}
    assert argv[argv.index("--pictures-store") + 1] == str(d.root / "images")   # per document: a rebuild keeps every version
    s.call_engine(d, req, "b")
    assert "--pictures-store" not in seen[1]   # only the last segment works on pictures


# ------------------------------------------------------------------------------------------------ deck-picture-rule (owner decisions 11 and 14)

def _no_calls(monkeypatch):
    """Runway and stage g as fakes that fail the test if anything calls them."""
    def boom(*a, **k):
        raise AssertionError("a picture call was made with picture making off")
    monkeypatch.setattr(imagegen, "CLIENT_FACTORY", boom)
    monkeypatch.setattr(imagegen, "SUBJECTS_CALL", boom)
    monkeypatch.setattr(runway, "Client", boom)


def test_the_check_runs_on_a_build_with_images_off_and_touches_nothing(monkeypatch, stages, tmp_path):
    """Before: report.pictures appeared only with --images plan (or auto). Now the check counts the places on every build: no slot is
    written, nothing is planned, sent or spent, and the line says making pictures is off."""
    _no_calls(monkeypatch)
    out = tmp_path / "o"
    d, text = go(stages, out)   # no --images: off
    p = _report(out)["pictures"]
    assert p["wanted"] > 0 and p["short"] and p["made"] == 0 and p["spent_usd"] == 0 and p["cap_usd"] == 2.0 and p["auto"] is False
    assert p["line"] == f"Pictures: {p['wanted']} places, {len(p['short'])} still without a picture (making pictures is off)"
    # nothing is written for the check: no picture slot exists, or (the shipped picture plan) it is an empty placeholder with no picture in it
    held = [v for s in d["slides"].values() for v in (s.get("slots") or {}).values() if isinstance(v, dict) and v.get("kind") == "image"]
    assert p["slots"] == len(held) and p["drawn"] == 0 and all((v.get("image") or {}).get("status") == "empty" for v in held)
    assert "images" not in _report(out) and not (stages.parent / "ledger.jsonl").exists() and "COST CARD" not in text
    assert not (stages.parent / "ledger.raises.jsonl").exists()


def test_the_cap_raise_is_one_recorded_decision_up_to_three_dollars():
    assert pc.deck_cap() == 2.0 and pc.deck_cap(None, 1.0) == 3.0 and pc.deck_cap(1.5, 0.5) == 2.0 and pc.deck_cap(2.5, 1.0) == 3.0
    ok = pc.read_raise({"by": "human:ann", "at": "2026-12-05T10:00:00Z", "usd": 1})
    assert ok == {"by": "human:ann", "at": "2026-12-05T10:00:00Z", "usd": 1.0}
    for bad in ({"by": "human:ann", "at": "t", "usd": 1.01}, {"by": "person", "at": "t", "usd": 0.5}, {"by": "human:ann", "at": "", "usd": 0.5},
                {"by": "human:ann", "at": "t", "usd": True}, {"by": "human:ann", "at": "t", "usd": 0}, "1.00"):
        with pytest.raises(pc.ControlError):
            pc.read_raise(bad)


def test_the_build_records_the_raise_once_and_refuses_a_second_or_one_past_the_ceiling(monkeypatch, stages, tmp_path):
    _no_calls(monkeypatch)
    raise_ = {"by": "human:ann", "at": "2026-12-05T10:00:00Z", "usd": 1.0}
    f = tmp_path / "raise.json"
    f.write_text(json.dumps(raise_))
    go(stages, tmp_path / "o1", "--cap-raise", str(f))
    p = _report(tmp_path / "o1")["pictures"]
    assert p["cap_usd"] == 3.0 and {k: p["cap_raise"][k] for k in ("by", "at", "usd")} == raise_ and "refused" not in p["cap_raise"]
    assert p["line"].endswith("(making pictures is off)")
    go(stages, tmp_path / "o2", "--cap-raise", str(f))   # the same decision sent again (every build sends the document): the one recorded
    assert _report(tmp_path / "o2")["pictures"]["cap_usd"] == 3.0 and "refused" not in _report(tmp_path / "o2")["pictures"]["cap_raise"]
    f.write_text(json.dumps({**raise_, "at": "2026-12-06T09:00:00Z", "usd": 0.5}))
    go(stages, tmp_path / "o3", "--cap-raise", str(f))
    p = _report(tmp_path / "o3")["pictures"]
    assert p["cap_usd"] == 3.0 and "already used" in p["cap_raise"]["refused"] and p["cap_raise"]["usd"] == 1.0
    go(stages, tmp_path / "o4")   # no raise asked: the deck keeps the one it has
    assert _report(tmp_path / "o4")["pictures"]["cap_usd"] == 3.0
    rows = [json.loads(x) for x in (stages.parent / "ledger.raises.jsonl").read_text().splitlines()]
    assert len(rows) == 1 and rows[0]["deck"] == "d1" and rows[0]["by"] == "human:ann"
    assert jobs.spent_usd({"jobs": {}}, jobs.Ledger(stages.parent / "ledger.jsonl", "d1")) == 0   # a raise is never spend
    # another deck at $2.50 (the host allows it and --cap-usd asks it): a $1.00 raise would pass $3.00, so it is refused and nothing is recorded
    monkeypatch.setenv("NAPKIN_DECK_IMAGES_MAX_USD", "2.5")
    f.write_text(json.dumps(raise_))
    go(stages, tmp_path / "o5", "--cap-raise", str(f), "--deck-id", "d2", "--cap-usd", "2.5")
    p = _report(tmp_path / "o5")["pictures"]
    assert p["cap_usd"] == 2.5 and "would pass" in p["cap_raise"]["refused"] and p["cap_raise"]["usd"] == 0
    assert len((stages.parent / "ledger.raises.jsonl").read_text().splitlines()) == 1
    f.write_text(json.dumps({**raise_, "usd": 1.5}))
    with pytest.raises(SystemExit):
        go(stages, tmp_path / "o6", "--cap-raise", str(f))


def test_the_raise_records_who_when_from_and_to_and_says_it_in_words(tmp_path):
    """Decision 14: the raise line in the deck's spend ledger says who raised the limit, when, from what and to what; a second raise is
    refused and the first stays. Nothing is spent."""
    led = tmp_path / "ledger.raises.jsonl"
    r = pc.settle_raise(led, "d9", 2.0, {"by": "human:ann", "at": "2026-12-05T10:00:00Z", "usd": 1.0})
    assert (r["by"], r["at"], r["from_usd"], r["to_usd"]) == ("human:ann", "2026-12-05T10:00:00Z", 2.0, 3.0) and "refused" not in r
    row = json.loads(led.read_text().splitlines()[0])
    assert row["kind"] == pc.RAISE_KIND and row["from_usd"] == 2.0 and row["to_usd"] == 3.0
    again = pc.settle_raise(led, "d9", 2.0, {"by": "human:bo", "at": "2026-12-06T09:00:00Z", "usd": 0.5})
    assert "already used" in again["refused"] and again["to_usd"] == 3.0 and len(led.read_text().splitlines()) == 1
    assert pc.raise_line(r) == "Picture limit raised once, from $2.00 to $3.00, by ann on 2026-12-05"
    assert pc.raise_line(None) is None and pc.raise_line({"by": None, "at": None, "usd": 0.0, "refused": "Not raised"}) is None
    # a line recorded before from and to were kept reads them from the base cap
    old = tmp_path / "old.raises.jsonl"
    ol = jobs.Ledger(old, "d8")
    with ol.locked():
        ol.append({"kind": pc.RAISE_KIND, "by": "human:ann", "decided_at": "t", "usd": 0.5})
    assert {k: pc.settle_raise(old, "d8", 2.0, None)[k] for k in ("from_usd", "to_usd")} == {"from_usd": 2.0, "to_usd": 2.5}


def test_the_raise_is_offered_only_when_pictures_stopped_at_the_cap_and_it_is_unused():
    short = ["s03.picture"]
    assert pc.raise_offer(1.95, 2.0, short, None) == {"from_usd": 2.0, "to_usd": 3.0}   # no picture fits in $0.05
    assert pc.raise_offer(2.65, 2.7, short, None) == {"from_usd": 2.7, "to_usd": 3.0}   # never past the $3.00 ceiling
    assert pc.raise_offer(0.4, 2.0, short, None) is None   # a picture still fits: nothing stopped
    assert pc.raise_offer(1.95, 2.0, [], None) is None   # nothing is short
    assert pc.raise_offer(2.95, 3.0, short, {"usd": 1.0}) is None   # the one raise is used
    assert pc.raise_offer(2.95, 3.0, short, None) is None   # at the ceiling: nothing to raise to
    assert pc.raise_offer(1.95, 2.0, short, {"usd": 0.0, "refused": "Not raised"}) == {"from_usd": 2.0, "to_usd": 3.0}


def test_pictures_stopped_at_the_cap_offer_the_raise_and_after_it_the_report_records_it(monkeypatch, stages, tmp_path):
    fake = wire(monkeypatch)
    go(stages, tmp_path / "o", "--images", "auto", cap=0.1)   # stage g fits; no picture does
    p = _report(tmp_path / "o")["pictures"]
    assert fake.posts == [] and p["raise_offer"] == {"from_usd": 0.1, "to_usd": 1.1} and "cap_raise" not in p
    f = tmp_path / "raise.json"
    f.write_text(json.dumps({"by": "human:ann", "at": "2026-12-06T10:00:00Z", "usd": 1.0}))
    go(stages, tmp_path / "o2", "--images", "auto", "--cap-raise", str(f), cap=0.1)
    p = _report(tmp_path / "o2")["pictures"]
    assert p["cap_usd"] == 1.1 and (p["cap_raise"]["from_usd"], p["cap_raise"]["to_usd"]) == (0.1, 1.1) and "raise_offer" not in p
    assert p["cap_raise_line"] == "Picture limit raised once, from $0.10 to $1.10, by ann on 2026-12-06"
    assert all(x.get("kind") != pc.RAISE_KIND for x in jobs.Ledger(stages.parent / "ledger.jsonl", "d1").lines())   # a raise is never spend


def test_the_cost_card_shows_the_raise(monkeypatch, stages, tmp_path):
    wire(monkeypatch)
    f = tmp_path / "raise.json"
    f.write_text(json.dumps({"by": "human:ann", "at": "2026-12-05T10:00:00Z", "usd": 0.5}))
    _, text = go(stages, tmp_path / "o", "--images", "plan", "--cap-raise", str(f))
    said = "Picture limit raised once, from $2.00 to $2.50, by ann on 2026-12-05"
    assert "SUBJECT CARD" in text and said in text
    plan = json.loads((stages / "images" / "plan.json").read_text())
    assert plan["cards"] and all(c["cap_raised"] == said for c in plan["cards"].values())
    _, text = go(stages, tmp_path / "o3", "--images", "plan", "--deck-id", "d3")   # another deck, no raise: no line
    assert "SUBJECT CARD" in text and "raised once" not in text


def test_the_raised_cap_is_the_gap_fills_cap(monkeypatch, stages, tmp_path):
    wire(monkeypatch)
    f = tmp_path / "raise.json"
    f.write_text(json.dumps({"by": "human:ann", "at": "2026-12-05T10:00:00Z", "usd": 0.5}))
    go(stages, tmp_path / "o", "--images", "auto", "--cap-raise", str(f))
    rep = _report(tmp_path / "o")
    assert rep["images"]["cap_usd"] == 2.5 and rep["pictures"]["cap_usd"] == 2.5 and rep["pictures"]["auto"] is True


def test_the_server_always_passes_the_check_and_makes_nothing_without_a_key(tmp_path):
    from deck.tests.test_server import FERN, INPUTS
    env = {"NAPKIN_DECK_DATA": str(tmp_path / "runs"), "NAPKIN_DECK_REPLAY": str(FERN / "stages"), "NAPKIN_DECK_PORT": "0"}
    d = srv.Doc(tmp_path / "doc", "doc")
    yes = {"images": {"decision": "approve", "by": "human:ann", "at": "t", "card": "c_" + "a" * 16, "usd": 0.5}}
    for e in (env, {**env, "NAPKIN_DECK_IMAGES": "1"}, {**env, "RUNWAYML_API_SECRET": "rw_TEST"}):   # images off, or on with no key, or a key alone
        cfg = srv.Settings(e)
        req = srv.validate_request({"doc": "doc", "inputs": INPUTS, "mode": "replay", "render": True, "approvals": yes}, cfg)
        args = srv.Server(cfg).image_args(d, req, None)
        assert args[:2] == ["--images", "off"] and "--ledger" in args and args[args.index("--deck-id") + 1] == "doc", e
        assert "--yes-cost" not in args and "--hero" not in args
        assert srv.Server(cfg).image_args(d, req, "b") == []   # an earlier segment: no picture step
    cfg = srv.Settings(env)
    body = {"doc": "doc", "inputs": INPUTS, "mode": "replay", "render": True, "picture_cap_raise": {"by": "human:ann", "at": "t", "usd": 0.75}}
    args = srv.Server(cfg).image_args(d, srv.validate_request(body, cfg), None)
    assert json.loads(Path(args[args.index("--cap-raise") + 1]).read_text()) == {"by": "human:ann", "at": "t", "usd": 0.75}
    with pytest.raises(srv.Refused) as e:
        srv.validate_request({**body, "picture_cap_raise": {"by": "human:ann", "at": "t", "usd": 1.5}}, cfg)
    assert e.value.status == 400 and "at most 1.00" in e.value.message
