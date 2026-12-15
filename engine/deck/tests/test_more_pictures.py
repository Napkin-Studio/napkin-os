"""deck-more-pictures (owner Sai, 2026-12-01): decks carry as many pictures as Production and the Brand Clan give them.

* With no key visual, the cover and the idea take the storyboard's stills (shot 1, then shot 2), a repeat rather than an empty slot.
* Each shot shows its final when it has one, else its pick (never 'finals only' over the whole storyboard); stage d is told that count.
* The presented audience, proposition and real question take a spare Production picture, an unused one before a repeat.
* A Production video with a still (its ``poster``, interface I-2) is offered as that still.
* A Production picture flagged for a look is shown in a review, labelled 'Check this picture', and left out of an export.
* The Brand Clan's example pictures (interface I-1) with a stated right fill the slots still free after Production.
* B1-B3: the logo is known to the layout probe, a cover with a logo keeps its picture, and a picture layout that does not fit at render falls
  to another picture layout before the flow. The client's logo also signs the close.

Offline, on the invented Lumen Water demo (fixtures/production_demo) and the Harrowgate fixture: no model, no network.
Run from engine/: ``PYTHONPATH=. python3 -m pytest deck/tests/test_more_pictures.py``."""
from __future__ import annotations

import argparse
import base64
import copy
import io
import json
import socket
import sys
from pathlib import Path

import pytest
from PIL import Image
from pptx import Presentation

from deck import from_production as fp, images, inputs, layouts, prod_picker as pp, render_pptx, run_deck, spec

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE / "fixtures" / "production_demo"))
import make_bundle as mb   # noqa: E402

sys.path.remove(str(HERE / "fixtures" / "production_demo"))

MASTER_NEW = f"{mb.FSET_NEW}#master"


@pytest.fixture(autouse=True)
def no_socket(monkeypatch):
    def refuse(*a, **k):
        raise AssertionError("deck-more-pictures opened a socket")
    monkeypatch.setattr(socket.socket, "connect", refuse)
    monkeypatch.setattr(socket.socket, "connect_ex", refuse)
    monkeypatch.setattr(socket, "getaddrinfo", refuse)


@pytest.fixture(scope="module")
def pics():
    return {k: mb.draw(*v) for k, v in mb.PICTURES.items()}


@pytest.fixture(scope="module")
def prod(tmp_path_factory):
    p = tmp_path_factory.mktemp("prod") / "napkin-lumen-water-production.zip"
    mb.build(p)
    return fp.build(p, at="2026-12-01T10:00:00+00:00")[0]


@pytest.fixture
def v3(monkeypatch):
    monkeypatch.setattr(spec, "LOOK_V3", True)
    layouts.load(force=True)
    yield
    monkeypatch.undo()
    layouts.load(force=True)


def _deck(*types, backup=()):
    """A deck of the given slide types in order (``backup``: types after an Appendix divider)."""
    slides, order = {}, []
    for n, t in enumerate(list(types) + (["appendix"] + list(backup) if backup else []), 1):
        sid = f"s{n:02d}"
        slides[sid] = {"type": t, "title": {"title": "Lumen Water", "execution": "TV film"}.get(t, f"A {t} slide")}
        order.append(sid)
    return {"meta": {"client": "Lumen Water"}, "order": order, "slides": slides}


def _im(d, sid, slot="picture"):
    return ((d["slides"][sid].get("slots") or {}).get(slot) or {}).get("image")


def _key(d, sid, slot="picture"):
    return ((_im(d, sid, slot) or {}).get("from") or {}).get("key")


def _no_key_visual(prod):
    p = copy.deepcopy(prod)
    p["format_sets"] = {}
    p["items"] = {k: it for k, it in p["items"].items() if it["role"] != "master"}
    return p


def _png(w=320, h=240, col=(30, 110, 60)) -> bytes:
    b = io.BytesIO()
    Image.new("RGB", (w, h), col).save(b, "PNG")
    return b.getvalue()


# ================================================================================================ decision 1: stills stand in
def test_with_no_key_visual_the_cover_and_the_idea_take_the_first_two_stills(prod):
    p = _no_key_visual(prod)
    stills = images.hero_stills(p)
    assert len(stills) >= 2
    d = _deck("title", "idea")
    got = images.bind_production(d, p, "creative_cover")
    assert _key(d, "s01") == stills[0] and _key(d, "s02") == stills[1]   # distinct pictures: shot 1 on the cover, shot 2 on the idea
    assert _im(d, "s01")["status"] == "made" and _im(d, "s01")["kind"] == "frame" and _im(d, "s01")["aspect"] == "16:9"
    assert [x["slide"] for x in got["stand_in"]] == ["s01", "s02"]


def test_one_still_is_repeated_rather_than_an_empty_slot(prod):
    p = _no_key_visual(prod)
    keep = images.hero_stills(p)[0]
    p["items"] = {k: it for k, it in p["items"].items() if it["role"] != "frame" or k == keep}
    d = _deck("title", "idea")
    images.bind_production(d, p, "creative_cover")
    assert _key(d, "s01") == _key(d, "s02") == keep


def test_a_key_visual_still_comes_first(prod):
    d = _deck("title", "idea")
    images.bind_production(d, prod, "creative_cover")
    assert _key(d, "s01") == _key(d, "s02") == MASTER_NEW


# ================================================================================================ decision 2: per shot
def test_each_shot_shows_its_final_else_its_pick_and_the_strip_shows_every_shot(pics, monkeypatch):
    """Was 'finals only' (test_production_spinoff): one final dropped every other shot's pick. Now per shot."""
    monkeypatch.setattr(spec, "GRAPHICS", True)
    doc = mb.document(pics)
    f = {"id": mb.uid("final", 1), "v": 1, "field_v": {}, "of": {"kind": "frame", "id": mb.F1_OLD}, "asset": mb.sha(pics["f1_old"]),
         "at": "2026-11-22T10:01:00Z", "by": "human:demo-producer"}
    doc["finals"] = {f["id"]: f}
    meta = pp.Plan(pp.CarriedSource("doc-lumen-0001", doc)).metadata_prod()
    shots = images.production_storyboard(meta)
    assert shots == [mb.F1_OLD, mb.F2, mb.F3]   # shot 1's final, shots 2 and 3's picks (shot 4's pick is mock; the end card is not a shot)
    d = _deck("execution")
    images.bind_production(d, meta)
    assert [_key(d, "s01", f"shot_{i}") for i in (1, 2, 3)] == shots and d["slides"]["s01"]["strip"]["shots"] == [1, 2, 3]
    assert fp.finals_summary(doc)["storyboard_frames"] == 3   # stage d is told the frames the strip shows


# ================================================================================================ decision 3: spare slides
def test_the_audience_and_the_proposition_take_unused_pictures_first(prod, monkeypatch):
    monkeypatch.setattr(spec, "GRAPHICS", False)   # deck-graphics fills the spare slots with its own frame groups; this is the plain spare rule
    d = _deck("title", "audience", "idea", "proposition")
    got = images.bind_production(d, prod, "creative_cover")
    stills = images.hero_stills(prod)
    assert _key(d, "s01") == _key(d, "s03") == MASTER_NEW
    assert _key(d, "s02") == stills[0] and _key(d, "s04") == stills[1]   # the key visual is used: the stills, in shot order
    assert _im(d, "s04")["aspect"] == "4:3" and _im(d, "s04")["status"] == "made"
    assert {x["slide"] for x in got["filled"]} == {"s02", "s04"}


def test_a_spare_picture_repeats_only_when_every_one_is_used(prod):
    p = _no_key_visual(prod)
    keep = images.hero_stills(p)[:2]
    p["items"] = {k: it for k, it in p["items"].items() if it["role"] != "frame" or k in keep}
    d = _deck("title", "idea", "audience", "proposition")
    images.bind_production(d, p, "creative_cover")
    assert _key(d, "s03") and _key(d, "s04")   # both used twice now, never empty
    d2 = _deck("title", "idea", "audience", "proposition")
    images.bind_production(d2, p, "creative_cover", spare_reuse=False)   # run_deck with Brand Clan examples waiting: no repeat yet
    assert _im(d2, "s03") is None and _im(d2, "s04") is None


def test_a_backup_slide_and_an_evidence_slide_take_no_spare_picture(prod):
    d = _deck("title", "insight", "chart", backup=("audience", "real_question"))
    built = list(d["order"])   # deck-graphics may add Production execution slides of its own; the slides built here are what this checks
    images.bind_production(d, prod, "creative_cover")
    assert all(_im(d, sid) is None for sid in built[1:])


def test_a_persons_own_picture_and_a_held_production_slot_are_kept(prod):
    d = _deck("audience", "proposition")
    d["slides"]["s01"]["slots"] = {"picture": {"kind": "image", "image": {"kind": "photo", "status": "made", "aspect": "4:3", "asset": "img_aaaaaaaaaaaa",
                                                                         "from": {"kind": "upload"}}}}
    d["slides"]["s02"]["slots"] = {"picture": {"kind": "image", "image": {"kind": "frame", "status": "empty", "aspect": "4:3",
                                                                         "from": {"kind": "production", "key": "x"}, "reason": "Rights to supply: x"}}}
    images.bind_production(d, prod, "creative_cover")
    assert _im(d, "s01")["from"]["kind"] == "upload" and _im(d, "s02")["status"] == "empty"


def test_the_proposition_has_a_picture_slot_and_picture_layouts():
    assert images.slot_specs({"type": "proposition", "title": "x"}) == [("picture", "4:3")] and "proposition" in spec.PICTURE_SLIDE_TYPES
    lib = layouts.load(force=True)
    assert all("proposition" in lib[k]["for_types"] for k in ("image_text", "image_left", "full_bleed_statement"))


def test_the_picture_column_holds_a_propositions_from_and_to(v3):
    lib = layouts.load()
    s = {"type": "proposition", "section": "Proposition", "title": "Lumen is what the day starts with.",
         "blocks": [{"kind": "fromto", "from": "Water is just water.", "to": "Water with a story."}]}
    assert "proposition" in lib["picture_column"]["for_types"] and layouts.accepts(lib["picture_column"], s, s["blocks"], {"picture"})
    R = render_pptx.Renderer({"meta": {"client": "Lumen Water", "project": "Launch"}, "order": [], "slides": {}}, None)
    assert R.probe(s, "picture_column")["ok"]


# ================================================================================================ I-2: video stills
def _with_posters(pics, frameless_shot=True, video_master=True):
    doc = mb.document(pics)
    still, still2 = _png(1280, 720, (10, 20, 30)), _png(1920, 1080, (40, 50, 60))
    video = doc["assets"][next(k for k, a in doc["assets"].items() if a.get("kind") == "video" and a.get("duration_s") == 6)]
    for raw, vid in ((still, video), (still2, None)):
        k = mb.sha(raw)
        doc["assets"][k] = {"sha256": k, "kind": "image", "mime": "image/png", "origin": "generated", "rights": "generated", "w": 1, "h": 1,
                            **({"poster_of": vid["sha256"]} if vid else {})}
    video["poster"] = mb.sha(still)
    if frameless_shot:   # shot 2 has no frame; a clip was made for it
        doc["shots"][mb.SH2]["pick"] = {}
        gid = mb.uid("gen", 1)
        doc["generations"] = {gid: {"id": gid, "v": 1, "field_v": {}, "kind": "clip", "state": "ready", "asset": video["sha256"], "shot_ids": [mb.SH2]}}
    if video_master:   # a Format set whose key visual is a video with a still
        vk = mb.sha(b"another invented clip")
        doc["assets"][vk] = {"sha256": vk, "kind": "video", "mime": "video/mp4", "origin": "generated", "rights": "generated", "poster": mb.sha(still2)}
        doc["format_sets"][mb.FSET_NEW]["master"] = {"kind": "video", "id": "vid_kv_0001", "asset": vk}
    return doc, still, still2


def test_a_video_still_fills_a_shot_with_no_frame_and_a_video_key_visual_is_offered_as_its_still(pics):
    doc, still, still2 = _with_posters(pics)
    cands, refused, nc = fp.plan_offer(doc, fp.load_packs())
    by = {c["key"]: c for c in cands}
    p = by[f"{mb.SH2}#poster"]
    assert p["role"] == "frame" and p["poster"] is True and p["sha"] == mb.sha(still) and p["shot"] == mb.SH2 and p["rights"] == "generated"
    assert by[MASTER_NEW]["poster"] is True and by[MASTER_NEW]["sha"] == mb.sha(still2) and nc["video_masters"] == 0
    meta = pp.Plan(pp.CarriedSource("doc-lumen-0001", doc)).metadata_prod()
    assert images.production_storyboard(meta) == [mb.F1, f"{mb.SH2}#poster", mb.F3]   # in shot order, a hero candidate like any still
    assert meta["items"][f"{mb.SH2}#poster"]["poster"] is True
    rows = {r["key"]: r for r in pp.Plan(pp.CarriedSource("doc-lumen-0001", doc)).rows}
    assert "(video still)" in rows[f"{mb.SH2}#poster"]["label"]


def test_a_video_with_no_still_or_a_still_with_unknown_rights_is_not_placed(pics):
    doc, still, _ = _with_posters(pics, video_master=False)
    doc["assets"][mb.sha(still)]["rights"] = "unknown"
    cands, _, _ = fp.plan_offer(doc, fp.load_packs())
    c = next(c for c in cands if c["key"] == f"{mb.SH2}#poster")
    assert c["rights"] == "reference_only"   # held as Rights to supply, never placed
    doc2 = mb.document(pics)
    doc2["shots"][mb.SH2]["pick"] = {}
    assert not any(c["key"].endswith("#poster") for c in fp.plan_offer(doc2, fp.load_packs())[0])


# ================================================================================================ decision 5: flagged Production pictures
def _flagged_deck():
    im = {"kind": "frame", "status": "flagged", "aspect": "4:3", "asset": "img_aaaaaaaaaaaa", "reason": "Flagged by review in Production: needs a look",
          "from": {"kind": "production", "key": "frame_x"}}
    gen = {"kind": "photo", "status": "flagged", "aspect": "4:3", "asset": "img_bbbbbbbbbbbb", "from": {"kind": "generated", "key": "j"}}
    return {"meta": {"client": "Lumen Water"}, "order": ["s01", "s02"],
            "assets": {"img_aaaaaaaaaaaa": {"sha256": "a" * 64, "rights": "generated"}, "img_bbbbbbbbbbbb": {"sha256": "b" * 64, "rights": "generated"}},
            "slides": {"s01": {"type": "idea", "slots": {"picture": {"kind": "image", "image": im}}},
                       "s02": {"type": "audience", "slots": {"picture": {"kind": "image", "image": gen}}}}}


@pytest.mark.parametrize("plan", [True, False])
def test_a_flagged_picture_is_never_drawn_production_or_generated(monkeypatch, plan):
    """Owner 2026-12-10: a flagged picture is never drawn, in a review either (it was labelled 'Check this picture' before)."""
    monkeypatch.setattr(spec, "PICTURE_PLAN", plan)
    d = _flagged_deck()
    assert images.drawn(d, "review") == {} and images.drawn(d, "client") == {}
    im = _im(d, "s01")
    assert images.picture_label(im, "Illustrative") == f"{spec.PRODUCTION_LABEL} · {spec.CHECK_PICTURE}"   # Review's controls still name it


def test_a_clean_export_leaves_a_flagged_production_picture_out_and_says_why():
    d = _flagged_deck()
    held = images.hold_flagged_for_export(d)
    assert held == [{"slide": "s01", "slot": "picture", "message": images.CHECK_REASON}]
    im = _im(d, "s01")
    assert im["status"] == "empty" and "asset" not in im and im["reason"].startswith(spec.CHECK_PICTURE) and im["from"]["kind"] == "production"
    assert "img_aaaaaaaaaaaa" not in d["assets"] and _im(d, "s02")["status"] == "flagged"   # a guard-flagged picture keeps today's rule
    assert images.unflag({("x", "p"): {"status": "flagged", "from": {"kind": "production"}}}) == {}


# ================================================================================================ decision 6: Brand Clan examples
def _examples():
    return [{"id": "ex1", "name": "pour.png", "bytes": _png(col=(1, 2, 3)), "rights": "own", "note": "A slow pour at dusk"},
            {"id": "ex2", "name": "shelf.png", "bytes": _png(col=(4, 5, 6)), "rights": "client_supplied", "note": ""},
            {"id": "ex3", "name": "glass.png", "bytes": _png(col=(7, 8, 9)), "rights": "unknown", "note": ""},
            {"id": "ex4", "name": "bad.png", "bytes": b"not a picture", "rights": "licensed", "note": ""}]


def test_brand_examples_fill_the_free_slots_by_stated_rights_only(tmp_path):
    d = _deck("title", "audience", "idea", "proposition", "execution", backup=("audience",))
    got = images.bind_brand_examples(d, _examples(), tmp_path)
    assert got["examples"] == 2 and got["reference"] == 1 and [r["id"] for r in got["refused"]] == ["ex4"]
    kinds = {sid: ((_im(d, sid) or {}).get("from") or {}).get("kind") for sid in d["order"]}
    assert kinds["s01"] == kinds["s02"] == kinds["s03"] == kinds["s04"] == "brand" and kinds["s05"] is None and kinds["s07"] is None
    assert [_key(d, s) for s in ("s01", "s02", "s03", "s04")] == ["ex1", "ex2", "ex1", "ex2"]   # unused first, then repeats
    rec = d["assets"][_im(d, "s01")["asset"]]
    assert rec["rights"] == "own" and (tmp_path / rec["file"]).is_file() and _im(d, "s01")["alt"] == "A slow pour at dusk"
    assert d["assets"][_im(d, "s02")["asset"]]["rights"] == "client_supplied"
    assert not list((tmp_path / "assets").glob(".brand-*"))


def test_brand_examples_come_after_production_and_before_territory_frames(tmp_path, prod):
    d = _deck("title", "idea", "audience")
    d["slides"]["s02"]["slots"] = {"picture": {"kind": "image", "image": {"kind": "frame", "status": "made", "aspect": "4:3", "asset": "img_cccccccccccc",
                                                                         "from": {"kind": "territory_frame", "key": "t1-f4-flash"}}}}
    images.bind_production(d, _no_key_visual(prod) | {"items": {}}, "creative_cover")   # nothing from Production
    d["slides"]["s01"]["slots"] = {"picture": {"kind": "image", "image": {"kind": "frame", "status": "made", "aspect": "16:9", "asset": "img_dddddddddddd",
                                                                         "from": {"kind": "production", "key": "k"}}}}
    images.bind_brand_examples(d, _examples()[:1], tmp_path, reuse=False)
    assert _im(d, "s01")["from"]["kind"] == "production"                                   # Production first
    assert _im(d, "s02")["from"]["kind"] == "brand" and _im(d, "s03") is None              # a territory frame's proposal gives way; no repeat
    images.bind_brand_examples(d, _examples()[:1], tmp_path, reuse=True)
    assert _im(d, "s03")["from"]["kind"] == "brand"


def test_the_brand_clan_copy_reads_its_example_files_by_name(tmp_path):
    data = {"name": "Lumen", "imagery": {"examples": [{"id": "ex1", "asset": "human/assets/pour.png", "note": "A pour", "rights": "own"},
                                                      {"id": "ex2", "asset": "human/assets/missing.png", "rights": "own"},
                                                      {"id": "ex3", "asset": "human/assets/glass.png"}]}}
    files = {"human/assets/brand/b1/pour.png": b"P", "human/assets/brand/b1/glass.png": b"G"}
    got = inputs.brand_clan_copy("b1", data, lambda e: None, files.get)
    assert [(x["id"], x["bytes"], x["rights"], x["note"]) for x in got["_example_files"]] == [("ex1", b"P", "own", "A pour"), ("ex3", b"G", "unknown", "")]
    bu = tmp_path / "brand_upstream.json"
    bu.write_text(json.dumps({"id": "b1", "data": data, "logos": {}, "examples": {k: base64.b64encode(v).decode() for k, v in files.items()}}))
    ctx = run_deck._brand_upstream(argparse.Namespace(brand_upstream=bu, deck=None), None)
    assert [x["id"] for x in ctx["brand"]["_example_files"]] == ["ex1", "ex3"] and [x["id"] for x in run_deck._brand_examples(ctx)] == ["ex1"]


# ================================================================================================ B1, B2, B3 and the close logo
def _logo_deck(tmp_path, logo=True):
    (tmp_path / "assets").mkdir(exist_ok=True)
    (tmp_path / "assets" / "logo.png").write_bytes(_png(200, 80, (240, 240, 240)))
    meta = {"client": "Lumen Water", "project": "Launch", "audience": "review"}
    d = {"meta": meta, "order": [], "slides": {}}
    if logo:
        meta["theme"] = {"logo": {"asset": "img_eeeeeeeeeeee", "placement": "cover_only"}}
        d["assets"] = {"img_eeeeeeeeeeee": {"sha256": "e" * 64, "file": "assets/logo.png", "mime": "image/png", "width": 200, "height": 80, "rights": "own"}}
    return d


def test_the_probe_knows_the_logo_so_the_cover_keeps_its_picture_column(tmp_path, v3):
    cover = {"type": "title", "section": "Opening", "title": "Lumen Water: the tap tells", "blocks": [],
             "slots": {"picture": {"kind": "image", "image": {"kind": "frame", "status": "made", "aspect": "16:9", "asset": "img_x",
                                                              "text_zone": {"zone": "bottom_left", "text": "FAF7F1", "colour": "1B2430", "alpha": 0.4}}}}}
    plain = render_pptx.Renderer(_logo_deck(tmp_path, logo=False), None)
    assert plain.probe(cover, "cover_bleed")["ok"]
    R = render_pptx.Renderer(_logo_deck(tmp_path), None)
    assert R.assets_dir is None and R._logo_file() is None and R._has_logo()   # B1: no AttributeError before the run folder is set
    assert not R.probe(cover, "cover_bleed")["ok"] and R.probe(cover, "cover_image")["ok"]   # B2: the plan takes the picture column


def test_a_picture_layout_that_does_not_fit_falls_to_another_picture_layout(tmp_path, v3):
    R = render_pptx.Renderer(_logo_deck(tmp_path), None)
    assert R._picture_fallbacks({"type": "title", "blocks": []}, "cover_bleed", {"picture"}) == ["cover_image"]
    idea = {"type": "idea", "blocks": [{"kind": "statement", "text": "Every drop has a story."}]}
    fb = R._picture_fallbacks(idea, "full_bleed_statement", {"picture"})
    assert fb and fb[0] == "picture_column" and not any((layouts.load()[a].get("when") or {}).get("test") == "bleed_ready" for a in fb)   # B3
    assert R._picture_fallbacks(idea, "full_bleed_statement", set()) == [] and R._picture_fallbacks(idea, "big_statement", {"picture"}) == []


def test_the_close_is_signed_with_the_clients_logo(tmp_path, v3):
    d = _logo_deck(tmp_path)
    d["order"] = ["s01"]
    d["slides"]["s01"] = {"type": "next_step", "section": "Next", "title": "What we would like to agree today", "claims": [], "visual": {},
                          "status": "drafted", "requirements": [], "blocks": [{"kind": "text", "text": "Agree the platform and the next session."}]}
    out = render_pptx.render(d, inputs.Inputs(brief={}), tmp_path / "d.pptx", None, [])
    names = [sh.name for sh in Presentation(str(out)).slides[0].shapes]
    assert "Logo" in names
    (tmp_path / "n").mkdir()
    d2 = _logo_deck(tmp_path / "n", logo=False)
    d2["order"], d2["slides"] = ["s01"], {"s01": d["slides"]["s01"]}
    out2 = render_pptx.render(d2, inputs.Inputs(brief={}), tmp_path / "n" / "d.pptx", None, [])
    assert "Logo" not in [sh.name for sh in Presentation(str(out2)).slides[0].shapes]
