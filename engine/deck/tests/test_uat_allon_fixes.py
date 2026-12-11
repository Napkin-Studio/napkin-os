"""The all-features UAT build (2026-12-10, Lumen Water agency pitch): the weak spots it found, held in code.

1. Safety: a picture the guard flagged ("needs a person": brand-like bottle labels) was drawn inside the phone mock-up while the report
   said "not drawn". One rule now (images.may_draw): a flagged or unchecked picture is never drawn anywhere, by any path: the slide's
   picture box, a mock-up (poster, phone, film frame), the web deck, HyperFrames, the files copied for a render, the concept pack and the
   PDF (made from the pptx).
2. A poster's lines are on the poster (a picture-column execution is drawn as its mock-up) and the brand's name is the sign-off, never
   a copy line.
3. A line said once keeps no fragment ("HERE'S YOURS.").
4. The picture descriptions read as sentences grounded in the slide ("not no dripping tap", "People care about in the abstract").
5. The mock-ups sign off with the Brand Clan logo when one is supplied.

Offline: no model, no Runway, no LibreOffice. The brief and copy are invented."""
from __future__ import annotations

import contextlib
import io
import json
import shutil
from pathlib import Path

import pytest
from PIL import Image
from pptx import Presentation

from deck import assemble, concept_pack, imagegen, images, inputs, mockup, render_hyperframes, render_pptx, render_web, run_deck, scene, spec
from deck import from_territory
from visuals import lint

HERE = Path(__file__).parent
DEMO = HERE / "fixtures" / "frames_demo"
FLAGS = ("LOOK_V3", "RECIPES", "GRAPHICS", "FINISH", "BRIEF_GAPS", "PITCH_READY", "SHOW_WORK", "PICTURE_PLAN", "MOCKUPS", "RESERVE")   # as in service
OOH = ["You care about water. Your morning tap never told you how much.", "You guessed half. The meter knows the rest.",
       "Your week in water, in litres, from your own tap.", "Lumen Water"]
SOCIAL = ["EVERY DROP HAS A STORY. HERE'S YOURS.", "Your week in water.", "Your shower tells most of it.", "Lumen Water"]


# ---------------------------------------------------------------------------------------------------------- 1. one rule for every path

def _im(status="made", asset="img_aaaaaaaaaaaa", **kw):
    return {"kind": "photo", "status": status, "aspect": "4:5", "asset": asset, "from": {"kind": "generated", "key": "j"}, **kw}


def _assets(guard=None, rights="generated"):
    return {"img_aaaaaaaaaaaa": {"sha256": "a" * 64, "file": "assets/a.png", "rights": rights, **({"guard": guard} if guard is not None else {})}}


CLEAN = {"checked": True, "flagged": False}


@pytest.mark.parametrize("im,assets,ok", [
    (_im(), _assets(CLEAN), True),                                                            # made here, checked clean
    (_im("flagged"), _assets({"checked": True, "flagged": True}), False),                    # the guard flagged it
    (_im("made"), _assets({"checked": True, "flagged": True}), False),                       # its asset says flagged, whatever the slot says
    (_im("made"), _assets({"checked": False, "flagged": False}), False),                     # made here, never checked
    (_im("made"), _assets(None), False),                                                     # made here, no guard record at all
    (_im("made"), _assets(None, rights="own"), True),                                        # a client's own picture: no guard asked
    ({**_im("made"), "from": {"kind": "production", "key": "x"}}, _assets({"checked": False}), True),   # Production's: its own check
    ({**_im("flagged"), "from": {"kind": "production", "key": "x"}}, _assets(None, rights="own"), False),   # flagged in Production
    (_im("approved", approval={"decision": "approve", "by": "human:x", "at": "t", "asset": "img_aaaaaaaaaaaa"}),
     _assets({"checked": True, "flagged": True}), True),                                     # a person looked and approved this very picture
    (_im("approved", approval={"decision": "approve", "by": "human:x", "at": "t", "asset": "img_other"}),
     _assets({"checked": True, "flagged": True}), False),                                    # an approval of another picture does not count
])
def test_may_draw_is_the_one_rule(im, assets, ok):
    assert images.may_draw(im, assets) is ok


@pytest.mark.parametrize("plan", [True, False])
def test_drawn_never_holds_a_flagged_or_unchecked_picture_in_a_review_or_for_a_client(monkeypatch, plan):
    monkeypatch.setattr(spec, "PICTURE_PLAN", plan)
    deck = {"meta": {}, "order": ["s1", "s2", "s3"], "assets": {
        "img_aaaaaaaaaaaa": {"sha256": "a" * 64, "rights": "generated", "guard": CLEAN},
        "img_bbbbbbbbbbbb": {"sha256": "b" * 64, "rights": "generated", "guard": {"checked": True, "flagged": True}},
        "img_cccccccccccc": {"sha256": "c" * 64, "rights": "generated", "guard": {"checked": False, "flagged": False}}},
        "slides": {f"s{i}": {"type": "execution", "slots": {"picture": {"kind": "image", "image": _im(st, a, versions=[{"version": 1}])}}}
                   for i, (st, a) in enumerate((("made", "img_aaaaaaaaaaaa"), ("flagged", "img_bbbbbbbbbbbb"), ("made", "img_cccccccccccc")), 1)}}
    assert set(images.drawn(deck, "review")) == {("s1", "picture")}
    assert images.drawn(deck, "client") == {}
    assert images.unflag({("x", "p"): _im("flagged")}) == {}


@pytest.mark.parametrize("title", ["Bus-stop outdoor", "Roadside billboard", "Social video", "In-store wobbler", "TV and online video",
                                   "Door drops", "Workplaces", "Customer email"])
def test_no_mockup_scene_draws_a_flagged_picture(title):
    cp = mockup.copy_of({"meta": {"client": "Tabbel"}}, {"lines": OOH[:3]})
    box = (5.6, 1.9, 7.08, 4.37)
    flagged = {"picture": _im("flagged"), "shot_1": _im("flagged"), "shot_2": _im("flagged"), "shot_3": _im("flagged")}
    sc = mockup.scene(title, box, cp, flagged, {"head": "Archivo", "body": "Source Sans 3"})
    assert sc.slots == [] and not [o for o in sc.ops if o["op"] == "pic"]
    assert mockup.scene(title, box, cp, {"picture": _im()}, {"head": "Archivo", "body": "Source Sans 3"}).slots == ["picture"]


def test_the_concept_pack_shows_no_flagged_picture():
    deck = {"order": ["s1"], "assets": _assets({"checked": True, "flagged": True}),
            "slides": {"s1": {"type": "idea", "slots": {"picture": {"kind": "image", "image": _im("made")}}}}}
    assert concept_pack._idea_picture(deck) is None
    deck["assets"] = _assets(CLEAN)
    assert concept_pack._idea_picture(deck) == "assets/a.png"


@pytest.fixture(scope="module")
def run(tmp_path_factory):
    """The demo built with the look, graphics, mock-ups and the picture plan on, its two executions given UAT-like copy (a brand-name line,
    a campaign line already said) and a picture each: both are drawn as mock-ups (a poster and a phone)."""
    mp = pytest.MonkeyPatch()
    for f in FLAGS:
        mp.setattr(spec, f, True)
    root = tmp_path_factory.mktemp("allon")
    st = root / "stages"
    st.mkdir()
    assert from_territory.main([str(DEMO / "lumen_run.json"), "--frames", str(DEMO / "lumen_run.frames" / "v1-5d1c3a90" / "manifest.json"),
                                "--stages", str(st), "--chosen", "t1", "--brief", str(DEMO / "base" / "brief_object.json")]) == 0
    for f in (DEMO / "base").glob("*.json"):
        shutil.copyfile(f, st / f.name)
    d = json.loads((st / "d_idea.json").read_text())
    d["executions"][0]["copy"], d["executions"][1]["copy"] = list(OOH), list(SOCIAL)
    (st / "d_idea.json").write_text(json.dumps(d))
    argv = ["--stages", str(st), "--brief", str(st / "brief_object.json"), "--client", "Lumen Water", "--project", "National awareness campaign",
            "--no-qa", "--density", "detailed", "--pictures", "creative"]
    saved = (run_deck.subprocess.run, run_deck._soffice)
    run_deck.subprocess.run, run_deck._soffice = (lambda *a, **k: None), (lambda: "soffice")
    try:
        with contextlib.redirect_stdout(io.StringIO()):
            run_deck.main(argv + ["--out", str(root / "plain")])
            d = json.loads((root / "plain" / "deck.json").read_text())
            ex = [sid for sid in d["order"] if d["slides"][sid]["type"] == "execution"]
            assert len(ex) == 2
            for sid in ex:
                argv += ["--image", f"{sid}.picture={DEMO / 'cover.png'}", "--image-rights", f"{sid}.picture=own"]
            run_deck.main(argv + ["--out", str(root / "o")])
    finally:
        run_deck.subprocess.run, run_deck._soffice = saved
    yield root / "o"
    mp.undo()


def _ex(run) -> list:
    """The two executions' slide ids: the outdoor poster, then the social post."""
    d = json.loads((run / "deck.json").read_text())
    return [sid for sid in d["order"] if d["slides"][sid]["type"] == "execution"]


def _render(deck, src_run: Path, out: Path, pictures=None):
    """Every render of a deck from one pictures map: the pptx (and so the PDF, which is converted from it), the web deck and HyperFrames."""
    out.mkdir(parents=True, exist_ok=True)
    pics = pictures if pictures is not None else images.copy_assets(deck, out, "review", [src_run])
    inp = inputs.Inputs(brief={})
    render_pptx.render(deck, inp, out / "deck.pptx", None, [], pictures=pics, layouts_out=out / "layouts.json")
    render_web.render(deck, inp, out / "deck.html", [], pictures=pics)
    render_hyperframes.render(deck, inp, out / "hf", [], pictures=pics)
    prs = Presentation(str(out / "deck.pptx"))
    return {"pics": pics, "pptx": [[sh.name for sh in sl.shapes if sh.shape_type == 13] for sl in prs.slides],
            "html": (out / "deck.html").read_text(), "hf": (out / "hf" / "index.html").read_text()}


def _deck(run):
    return json.loads((run / "deck.json").read_text())


def _mark(deck, how):
    for sid in [s_ for s_ in deck["order"] if deck["slides"][s_]["type"] == "execution"]:
        im = deck["slides"][sid]["slots"]["picture"]["image"]
        a = deck["assets"][im["asset"]]
        if how == "flagged":
            im["status"], im["reason"] = "flagged", "needs a person: readable text"
        elif how == "guard":   # the slot says made, its asset's guard flagged it
            a["guard"] = {"checked": True, "flagged": True}
        elif how == "unchecked":   # made here, never checked
            a["rights"], a["guard"] = "generated", {"checked": False, "flagged": False}
            im["from"] = {"kind": "generated", "key": "j_unchecked"}
    return deck


def test_the_executions_are_mockups_with_their_pictures_when_clean(run, tmp_path):
    with pytest.MonkeyPatch.context() as mp:
        for f in FLAGS:
            mp.setattr(spec, f, True)
        got = _render(_deck(run), run, tmp_path / "r")
    order = _deck(run)["order"]
    for sid in _ex(run):
        assert got["pptx"][order.index(sid)] == ["Mock-up picture"]
    assert got["html"].count("<image href=") == 2


@pytest.mark.parametrize("how", ["flagged", "guard", "unchecked"])
def test_a_flagged_or_unchecked_picture_is_drawn_by_no_path(run, tmp_path, how):
    """pptx (the mock-up and every picture box; the PDF is the pptx converted), web, HyperFrames and the copied files: none draws it, even
    when the caller hands every render the picture's file."""
    with pytest.MonkeyPatch.context() as mp:
        for f in FLAGS:
            mp.setattr(spec, f, True)
        clean = _render(_deck(run), run, tmp_path / "clean")
        deck = _mark(_deck(run), how)
        aid = {deck["slides"][s]["slots"]["picture"]["image"]["asset"] for s in _ex(run)}
        assert not aid & set(images.copy_assets(deck, tmp_path / "copied", "review", [run]))   # its file is never copied for a render
        got = _render(deck, run, tmp_path / "bad", pictures=clean["pics"])   # the render is handed its file anyway
    order = deck["order"]
    for sid in _ex(run):
        assert got["pptx"][order.index(sid)] == []
    assert "<image href=" not in got["html"]
    derived = {Path(clean["pics"][a]).name for a in aid}
    assert not any(n in got["hf"] for n in derived) and not any(n in got["html"] for n in derived)
    assert not any((tmp_path / "bad" / "hf" / "assets" / n).exists() for n in derived)


def test_the_pdf_is_made_from_the_pptx_alone():
    """The PDF has no draw path of its own: run_deck converts the pptx it rendered (so the pptx's rule is the PDF's)."""
    import inspect
    src = inspect.getsource(run_deck.main)
    assert "to_pdf(pptx, a.out)" in src


# ---------------------------------------------------------------------------------------------------------- 2-3. the poster's lines

def test_the_brand_name_is_a_sign_off_and_a_said_line_leaves_whole(run):
    d = _deck(run)
    copy = lambda sid: next(b["lines"] for b in d["slides"][sid]["blocks"] if b["kind"] == "copy")   # noqa: E731
    ooh, social = _ex(run)
    assert copy(ooh) == OOH[:3]                          # 'Lumen Water' is not a line
    assert copy(social) == ["Your week in water.", "Your shower tells most of it."]   # never the fragment "HERE'S YOURS."
    assert "EVERY DROP HAS A STORY. HERE'S YOURS." in d["slides"][social]["notes"]   # the whole line, in the notes


def test_the_poster_carries_its_lines(run):
    d = _deck(run)
    cp = mockup.copy_of(d, next(b for b in d["slides"][_ex(run)[0]]["blocks"] if b["kind"] == "copy"))
    sc = mockup.scene("Outdoor", (5.6, 1.9, 7.08, 4.37), cp, {"picture": _im()}, {"head": "Archivo", "body": "Source Sans 3"})
    assert OOH[0] in sc.used and "Lumen Water" not in cp["lines"]   # the headline is on the poster; the brand signs it off
    left = [i["text"] for b in mockup.left_blocks(sc, cp) for i in b.get("items") or []]
    assert sorted(left + [x for x in cp["lines"] if x in sc.used]) == sorted(cp["lines"])   # every line once: on the poster or beside it
    assert (run / "deck.html").read_text().count("mock-svg") >= 2


def test_a_picture_column_execution_is_drawn_as_its_mockup(run):
    lay = json.loads((run / "layouts.json").read_text())["slides"]
    prs = Presentation(str(run / "deck.pptx"))
    order = _deck(run)["order"]
    for sid in _ex(run):
        assert lay[sid]["id"] == "picture_column"
        names = [sh.name for sh in prs.slides[order.index(sid)].shapes]
        assert "Mock-up picture" in names and "Mock-up headline" in names


@pytest.mark.parametrize("line,ok", [("HERE'S YOURS.", False), ("Here is yours.", False), ("Book your free leak check at lumen.ie today.", True),
                                     ("Your week in water.", True), ("You guessed half.", True), ("Yours.", False), ("", False)])
def test_what_a_line_keeps_must_stand_alone(line, ok):
    assert assemble._stands_alone(line) is ok


def test_brand_lines_leave_the_copy_but_a_brand_only_block_stays():
    S = [{"type": "execution", "blocks": [{"kind": "copy", "lines": ["Ask us.", "Lumen Water."]}]},
         {"type": "execution", "blocks": [{"kind": "copy", "lines": ["Lumen Water"]}]}]
    assert assemble._brand_sign_offs(S, "Lumen Water") == 1
    assert S[0]["blocks"][0]["lines"] == ["Ask us."] and S[1]["blocks"][0]["lines"] == ["Lumen Water"]
    assert mockup.copy_of({"meta": {"client": "Lumen Water"}}, {"lines": ["Ask us.", "Tap in.", "Lumen Water"]})["line"] == "Tap in."
    assert mockup.is_brand_line("Sign-off: Lumen Water.", "Lumen Water") and not mockup.is_brand_line("VO: Lumen Water.", "Lumen Water")   # a spoken line stays


# ---------------------------------------------------------------------------------------------------------- 4. the picture descriptions

BANNED = ["dripping taps as guilt", "cracked earth drought cliches"]


def test_a_card_never_says_not_no_and_never_names_banned_imagery():
    card = {"key_visual": "a large simple picture of a bathtub filled to the brim", "setting": "an ordinary family home",
            "props": "a white bathtub, a folded towel", "person": "no person",
            "not": ["not a shop", "no dripping tap", "dripping taps as guilt", "a field"]}
    s = scene.subject_of(card, {}, banned=BANNED)
    assert "not no" not in s and "guilt" not in s
    assert s == "A large simple picture of a bathtub filled to the brim, an ordinary family home. A white bathtub, a folded towel. No person. " \
                "Not a shop, no dripping tap, not a field."
    assert lint.lint_scene(s, BANNED) is None


def test_a_refused_subject_that_only_rules_out_banned_imagery_is_kept():
    subj = ("A wide view of a family kitchen in soft morning light, a paper note on the worktop beside the tap, an ordinary family home. "
            "No person. Not a shop, not dripping taps as guilt.")
    check = lambda t: lint.lint_scene(t, BANNED)   # noqa: E731
    got, how = imagegen.rescue_subject(subj, check(subj), check, "title")
    assert how == "stripped" and got.startswith("A wide view of a family kitchen") and "guilt" not in got and got.endswith("Not a shop.")


def test_a_common_word_of_the_clients_name_is_not_a_name_alone():
    from types import SimpleNamespace
    inp = SimpleNamespace(brief={"background": {"value": "Lumen Water serves the region. Never preachy."},
                                 "tone_world_assets": {"value": ["Warm", "Plain", "Local", "Never preachy", "Harbourline"]}})
    names = scene.names_for(inp, "Lumen Water", ["Use less water"])
    assert "Water" not in names and "Never" not in names and "Lumen" in names and "Lumen Water" in names
    assert not {"Warm", "Plain", "Local"} & set(names) and "Harbourline" in names   # a tone word is no name; a real one still is
    nm = lint.name_words(names)
    t = imagegen.scrub("People care about water in the abstract but never connect it to the tap they use every morning.", nm)
    assert t == "People care about water in the abstract but never connect it to the tap they use every morning."
    assert "brief" in lint.lint_scene("a bottle of lumen water on a table.", names=nm)   # the brand itself stays out


def test_the_last_resort_scene_does_not_say_its_time_or_place_twice():
    slide = {"type": "insight", "title": "The tap",
             "blocks": [{"kind": "text", "text": "People care about water but never connect it to the tap they use every morning at home."}]}
    got = imagegen.slide_scene(slide, "insight", {"words": set(), "phrases": []})[0]
    assert "in the morning" not in got and "at home, at home" not in got and got.count("home") == 1


# ---------------------------------------------------------------------------------------------------------- 5. the logo signs the mock-up

def test_the_mockup_signs_off_with_the_supplied_logo(run, tmp_path):
    with pytest.MonkeyPatch.context() as mp:
        for f in FLAGS:
            mp.setattr(spec, f, True)
        deck = _deck(run)
        out = tmp_path / "logo"
        (out / "assets").mkdir(parents=True)
        Image.new("RGB", (300, 80), (14, 59, 67)).save(out / "assets" / "logo.png")
        deck["assets"]["img_logo00000000"] = {"sha256": "f" * 64, "file": "assets/logo.png", "mime": "image/png", "width": 300, "height": 80,
                                             "rights": "client_supplied"}
        deck["meta"].setdefault("theme", {})["logo"] = {"asset": "img_logo00000000", "placement": "cover_only"}
        got = _render(deck, run, out)
        typed = _render(_deck(run), run, tmp_path / "typed")
    order = deck["order"]
    prs = Presentation(str(out / "deck.pptx"))
    for sid in _ex(run):
        names = [sh.name for sh in prs.slides[order.index(sid)].shapes]
        assert "Mock-up logo" in names and "Mock-up brand" not in names
    assert got["html"].count('preserveAspectRatio="xMidYMid meet"') >= 2
    prs = Presentation(str(tmp_path / "typed" / "deck.pptx"))
    assert "Mock-up brand" in [sh.name for sh in prs.slides[order.index(_ex(run)[0])].shapes]   # no logo supplied: the name is typed
    assert mockup.logo_of({"meta": {}, "assets": {}}) is None


@pytest.mark.parametrize("text,word,is_name", [
    ("Show the Lumen Water logo on every execution.", "Show", False),   # an instruction: the verb leads it
    ("Use plain words in every piece.", "Use", False),
    ("Include a way to read the meter.", "Include", False),
    ("Always say litres.", "Always", False),
    ("Kind dominates the category.", "Kind", True),                     # the subject of its sentence: a brand
    ("Kind is the leader here.", "Kind", True),
    ("Will, a retired farmer, keeps a yard.", "Will", True),            # set off as a person
    ("We show it. Then Show appears on the van.", "Show", True),        # capitalised mid-sentence elsewhere
])
def test_a_sentence_first_common_word_is_a_name_only_as_its_subject(text, word, is_name):
    assert (word in lint.names_used(text)) is is_name


def test_the_customer_email_card_passes_with_the_briefs_mandatories():
    from types import SimpleNamespace
    inp = SimpleNamespace(brief={"mandatories": {"value": ["Show the Lumen Water logo on every execution.", "Use litres, never bill figures.",
                                                           "Include the helpline on the email."]},
                                 "tone_world_assets": {"value": ["Warm", "Plain", "Local", "Never preachy"]}})
    names = scene.names_for(inp, "Lumen Water", ["Use less water"])
    assert not {"Show", "Use", "Include", "Warm", "Never"} & set(names) and "Lumen" in names
    card = {"key_visual": "a warm artwork of a single sheet of paper resting on a family kitchen table, a little steam rising above it",
            "setting": "an ordinary family home", "not": ["not a shop", "no screen, inbox or words shown"]}
    s = scene.subject_of(card, {}, banned=BANNED)
    assert lint.lint_scene(s, BANNED, lint.name_words(names)) is None
