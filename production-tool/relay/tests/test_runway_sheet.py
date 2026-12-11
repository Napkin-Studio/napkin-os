"""The Runway capability sheet held to what Runway publishes (features/runway-sheet-sync.clan).

Offline: it reads the committed snapshots of openapi.json (tests/fixtures/schemas/runway) and of
guides/pricing.md (tests/fixtures/pricing/runway.json), which scripts/refresh_provider_schemas.py
writes and the weekly runway-sheet-sync workflow re-fetches. Every catalogue model's limits must
equal its schema branch, and every price must have been entered from the verbatim rows it cites.
The same checks refuse a mutated sheet, so they cannot pass by accident. The price vectors in
contracts/examples/pricing-cases.json run here too.
"""

from __future__ import annotations

import copy
import json
from pathlib import Path

import pytest

from contracts_dir import contracts_dir, pricing
from providers import load_sheet

FIXTURES = Path(__file__).parent / "fixtures"
NUMBER_WORDS = {"one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "nine": 9}


def snapshot(endpoint: str) -> dict:
    path = endpoint.split(" ", 1)[-1].strip("/").replace("/", "__")
    return json.loads((FIXTURES / "schemas" / "runway" / f"{path}.json").read_text())


def price_rows() -> dict:
    return json.loads((FIXTURES / "pricing" / "runway.json").read_text())


def branch(endpoint: str, model: str) -> dict | None:
    schema = snapshot(endpoint)["schema"]
    for b in schema.get("oneOf") or schema.get("anyOf") or [schema]:
        if (b.get("properties", {}).get("model") or {}).get("const") == model:
            return b["properties"]
    return None


def tier_by_pixels(ratio: str, video: bool = False) -> str:
    """An image's tier (512, 1K, 2K, 4K), or a clip's (360p, 480p, 720p, 1080p, 4K; auto_<n>p is its own)."""
    if ratio.startswith("auto_"):
        return ratio[5:]
    w, h = (int(x) for x in ratio.split(":"))
    mp = w * h / 1e6
    if video:
        return "360p" if mp < 0.3 else "480p" if mp < 0.6 else "720p" if mp < 1.5 else "1080p" if mp < 4 else "4K"
    # 1.5K (Seedream 5.5's 1536:1536, about 2.4 MP) and a 4K from 7.5 MP (its 3264:2448 is 7.99 MP) added 2026-12-06.
    return "512" if mp < 0.5 else "1K" if mp < 2 else "1.5K" if mp < 3 else "2K" if mp < 7.5 else "4K"


# GPT Image 2.5 and 2.6 price by their own named sizes, not by pixels (1920:1920 is their 1K): pricing.md's GPT Image 2.5
# tables list each tier's sizes by aspect column ("2.6 ... at the same resolutions as GPT Image 2.5"). Copied here by
# hand from that page (2026-12-06), so the sheet is held to the page, not to itself.
GPT_SIZES = {
    "1K": {"1:1": ["1920:1920"], "4:5": ["1536:1920", "1920:1536"], "3:4": ["1440:1920", "1920:1440"],
           "2:3": ["1280:1920", "1920:1280"], "9:16": ["1088:1920", "1920:1088"], "21:9": ["2048:880"]},
    "2K": {"1:1": ["2560:2560"], "4:5": ["2048:2560", "2560:2048"], "3:4": ["1920:2560", "2560:1920"],
           "2:3": ["1712:2560", "2560:1712"], "9:16": ["1440:2560", "2560:1440"], "21:9": ["2912:1248"]},
    "4K": {"1:1": ["2880:2880"], "4:5": ["2560:3200", "3200:2560"], "3:4": ["2448:3264", "3264:2448"],
           "2:3": ["2336:3504", "3504:2336"], "9:16": ["2160:3840", "3840:2160"], "21:9": ["3840:1648"]},
}
GPT_TIER = {r: (tier, aspect) for tier, cols in GPT_SIZES.items() for aspect, rs in cols.items() for r in rs}


def _min_max(p: dict) -> tuple:
    """A duration's integer range, from the schema's integer branch."""
    d = p.get("duration") or {}
    for b in d.get("anyOf") or [d]:
        if b.get("type") == "integer":
            return b.get("minimum"), b.get("maximum")
    return None, None


def video_problems(sheet: dict) -> list[str]:
    """The clip and clip_edit models (features/runway-video-models.clan) held to their schema branches: the
    request's audio and negativePrompt fields, the pictures a clip takes with and without a frame, the
    lengths, and how each edit model takes the clip."""
    out = []
    for name, m in sheet["models"].items():
        if m.get("endpoint") != "POST /v1/image_to_video":
            continue
        p = branch(m["endpoint"], name) or {}
        if "audioParam" in m and m["audioParam"] != ("audio" in p):
            out.append(f"{name}: audioParam {m['audioParam']} but the schema {'has' if 'audio' in p else 'lacks'} audio")
        if bool(m.get("negativePrompt")) != ("negativePrompt" in p):
            out.append(f"{name}: negativePrompt {m.get('negativePrompt')} disagrees with the schema")
        if m.get("imagesMax") and f"(up to {m['imagesMax']})" not in (p.get("references") or {}).get("description", ""):
            out.append(f"{name}: imagesMax {m['imagesMax']} is not the references description's")
        if m.get("keyframeRatio") == "auto_tier" and "auto_720p" not in (p.get("ratio") or {}).get("enum", []):
            out.append(f"{name}: keyframeRatio auto_tier but the schema has no auto_* ratio")
        if "v2v" in m:
            v = branch("POST /v1/video_to_video", name) or {}
            if bool(m["v2v"].get("audioParam")) != ("audio" in v):
                out.append(f"{name}: v2v.audioParam disagrees with its video_to_video schema's audio")
            if m["v2v"]["videoField"] not in v:
                out.append(f"{name}: v2v.videoField {m['v2v']['videoField']} is not in its video_to_video schema")
            if m["v2v"].get("mode") and m["v2v"]["mode"] not in (v.get("mode") or {}).get("enum", []):
                out.append(f"{name}: v2v.mode {m['v2v']['mode']} is not one the schema takes")
            if m["v2v"].get("keepOriginalSound") and "keepOriginalSound" not in (
                    (v.get("providerSettings") or {}).get("properties") or {}):
                out.append(f"{name}: v2v.keepOriginalSound but the schema has no such setting")
            refs = v.get("references") or {}
            said = refs.get("maxItems") or next((int(w) for w in refs.get("description", "").replace(")", " ").split()
                                                 if w.isdigit()), 0)
            if m["v2v"]["refsMax"] != said:
                out.append(f"{name}: v2v.refsMax {m['v2v']['refsMax']} != the schema's {said}")
    out += quality_problems(sheet)
    for op in ("clip", "clip_edit"):
        for a in sheet["ops"][op].get("alternates", []):
            name, video = a["model"], a.get("video") or sheet["video"]
            if "refs" not in a:  # Veo 3.1 Fast: frames only, as the sheet's own model
                continue
            if op == "clip":
                p = branch("POST /v1/image_to_video", name) or {}
                t = branch(a["textEndpoint"], name) or {}
                lo, hi = _min_max(p)
                if "minS" in a and (a["minS"], a["maxS"]) != (lo, hi):
                    out.append(f"ops.clip: {name} lengths {a['minS']}-{a['maxS']} != the schema's {lo}-{hi}")
                takes = (t.get("references") or {}).get("maxItems")
                if bool(video.get("refsWithoutFrame")) != bool(takes):
                    out.append(f"ops.clip: {name} refsWithoutFrame disagrees with its text_to_video references")
                if video.get("refsWithoutFrame") and a["refs"]["max"] != takes:
                    out.append(f"ops.clip: {name} refs.max {a['refs']['max']} != text_to_video references {takes}")
                if video["firstFrameWithRefs"] != ("references" in p):
                    out.append(f"ops.clip: {name} firstFrameWithRefs disagrees with its image_to_video references")
                if video["firstFrameWithRefs"] and a["refs"]["max"] != sheet["models"][name]["imagesMax"] - 1:
                    out.append(f"ops.clip: {name} refs.max is not imagesMax less the first frame")
                if not video["firstFrameWithRefs"] and not video.get("refsWithoutFrame") and a["refs"]["max"]:
                    out.append(f"ops.clip: {name} takes no pictures but refs.max is {a['refs']['max']}")
            else:
                v2v = sheet["models"][name]["v2v"]
                if a["refs"]["max"] != v2v["refsMax"] + 1:  # the clip itself is a ref too (current)
                    out.append(f"ops.clip_edit: {name} refs.max is not v2v.refsMax plus the clip")
                if a.get("maxS") != v2v.get("inputMaxS"):
                    out.append(f"ops.clip_edit: {name} maxS {a.get('maxS')} != v2v.inputMaxS {v2v.get('inputMaxS')}")
    return out


def quality_problems(sheet: dict) -> list[str]:
    """Clip quality (features/clip-quality.clan) held to the schemas: a draft level only where the model's
    clip request takes `draft`, draftPromote exactly where text_to_video takes `draftTaskId`, an edit's
    size (v2v.ratio) only where its edit mode takes a ratio, and keepsSize where the edit mode refuses one."""
    out = []
    for name, m in sheet["models"].items():
        if m.get("endpoint") != "POST /v1/image_to_video":
            continue
        t = branch("POST /v1/text_to_video", name) or {}
        if bool(m.get("draftPromote")) != ("draftTaskId" in t):
            out.append(f"{name}: draftPromote {m.get('draftPromote')} disagrees with text_to_video's draftTaskId")
        v2v = m.get("v2v") or {}
        if v2v:
            v = branch("POST /v1/video_to_video", name) or {}
            refuses = "does not accept `ratio`" in (v.get("mode") or {}).get("description", "")
            takes = "ratio" in v and not v["ratio"].get("deprecated") and not refuses
            if v2v.get("ratio") and not takes:
                out.append(f"{name}: v2v.ratio but its edit takes no ratio")
    for op in ("clip", "clip_edit"):
        spec = sheet["ops"][op]
        for s in [spec, *spec.get("alternates", [])]:
            name, q = s["model"], s.get("quality") or {}
            drafts = [lvl for lvl, e in q.items() if e.get("draft")]
            if drafts:
                for endpoint in (s["endpoint"], s.get("textEndpoint")):
                    if endpoint and "draft" not in (branch(endpoint, name) or {}):
                        out.append(f"ops.{op}: {name} drafts, but {endpoint} takes no draft")
            if s.get("keepsSize"):
                v = branch("POST /v1/video_to_video", name) or {}
                if "does not accept `ratio`" not in (v.get("mode") or {}).get("description", ""):
                    out.append(f"ops.{op}: {name} keepsSize, but its edit mode is not said to refuse a ratio")
            m = sheet["models"].get(name) or {}
            for lvl, e in q.items():
                if e.get("resolution") and e["resolution"] not in (m.get("resolutions") or []):
                    out.append(f"ops.{op}: {name} {lvl} resolution {e['resolution']} is not in the schema's")
    return out


def problems(sheet: dict) -> list[str]:
    """Every way the sheet's catalogue disagrees with the snapshots."""
    out = []
    rows = price_rows()
    credit = rows.get("credit") or ""
    if f"${sheet['usdPerCredit']:g} per credit" not in credit:
        out.append(f"usdPerCredit {sheet['usdPerCredit']} is not what pricing.md says: {credit!r}")
    for name, m in sheet["models"].items():
        if not m.get("endpoint"):
            out.append(f"{name}: no endpoint")
            continue
        p = branch(m["endpoint"], name)
        if p is None:
            out.append(f"{name}: not in the {m['endpoint']} snapshot's oneOf")
            continue
        if "ratios" in m:
            ours = [r["ratio"] for r in m["ratios"]]
            if ours != p.get("ratio", {}).get("enum"):
                out.append(f"{name}: ratios {ours} != the snapshot's {p.get('ratio', {}).get('enum')}")
            for r in m["ratios"]:
                video = m["endpoint"] in ("POST /v1/image_to_video", "POST /v1/text_to_video")
                if "byTierQualityAspect" in m.get("pricing", {}):  # GPT Image: the page's named sizes
                    want = GPT_TIER.get(r["ratio"])
                    if (r.get("tier"), r.get("aspect")) != (want or (None, None)):
                        out.append(f"{name}: {r['ratio']} is {want} on the price page, not {(r.get('tier'), r.get('aspect'))}")
                elif "tier" in r and r["tier"] != tier_by_pixels(r["ratio"], video):
                    out.append(f"{name}: {r['ratio']} is tier {tier_by_pixels(r['ratio'], video)}, not {r['tier']}")
        if "durationsS" in m and m["durationsS"] != p.get("duration", {}).get("enum"):
            out.append(f"{name}: durations {m['durationsS']} != {p.get('duration', {}).get('enum')}")
        if "promptMax" in m and m["promptMax"] != p.get("promptText", {}).get("maxLength"):
            out.append(f"{name}: promptMax {m['promptMax']} != {p.get('promptText', {}).get('maxLength')}")
        if m.get("promptUnit") == "utf16" and "promptMax" not in m:
            out.append(f"{name}: a promptUnit with no promptMax")
        if "refs" in m:
            ref = p.get("referenceImages") or {}
            if m["refs"]["max"] != ref.get("maxItems"):
                out.append(f"{name}: refs.max {m['refs']['max']} != {ref.get('maxItems')}")
            if "maxCharacter" in m["refs"]:
                said = ref.get("description", "").lower()
                n = next((v for w, v in NUMBER_WORDS.items() if f"up to {w} of those images can pass `subject: \"human\"`" in said), None)
                if n != m["refs"]["maxCharacter"]:
                    out.append(f"{name}: refs.maxCharacter {m['refs']['maxCharacter']} != the description's {n}")
        # How each picture is addressed (features/art-director.clan, 2026-12-06): the item fields the request takes, and
        # a model that reads pictures by order (no tag field, or "Tags are not sent to the model") never by @tag.
        # (ideogram's own builder sends the uri alone: preciseEdit models are not held to refFields)
        if m.get("endpoint") == "POST /v1/text_to_image" and "referenceImages" in p and not m.get("preciseEdit"):
            item = (p["referenceImages"].get("items") or {}).get("properties") or {}
            theirs_fields = sorted(k for k in item if k != "uri")
            if sorted(m.get("refFields", ["tag", "subject"])) != theirs_fields:
                out.append(f"{name}: refFields {m.get('refFields', ['tag', 'subject'])} != the schema's item fields {theirs_fields}")
            by_order = "tag" not in item or "Tags are not sent to the model" in (item.get("tag") or {}).get("description", "")
            for op, spec in sheet["ops"].items():
                for s in spec.get("alternates", []):
                    # (ideogram names no picture at all: its own builder sends the uri alone, the first picture edited)
                    if s["model"] == name and s.get("tagSyntax", sheet["tagSyntax"]) == "at_tag" and by_order and not m.get("preciseEdit"):
                        out.append(f"ops.{op}: {name} reads its pictures by order but is sent @tags")
        if "outputs" in m:
            oc = p.get("outputCount") or {}
            theirs = oc.get("enum") or list(range(oc.get("minimum", 1), oc.get("maximum", 0) + 1))
            if m["outputs"] != theirs:
                out.append(f"{name}: outputs {m['outputs']} != {theirs}")
        # Mask polarity is read from the words: Runway says which colour is edited.
        words = (p.get("maskUri") or {}).get("description", "")
        want_mask = ("png_black_edit" if "Black areas are edited" in words else
                     "png_white_edit" if "White areas are edited" in words else "none")
        if m.get("mask", "none") != want_mask:
            out.append(f"{name}: mask {m.get('mask', 'none')} but the schema says {want_mask}")
        if bool(m.get("preciseEdit")) != ("preciseEdit" in p):
            out.append(f"{name}: preciseEdit {m.get('preciseEdit')} but the schema {'has' if 'preciseEdit' in p else 'lacks'} it")
        if "keyframes" in m:
            kf = p.get("keyframes") or {}
            if m["keyframes"]["max"] != kf.get("maxItems"):
                out.append(f"{name}: keyframes.max {m['keyframes']['max']} != {kf.get('maxItems')}")
            variants = kf.get("items", {}).get("anyOf") or [kf.get("items", {})]
            ranged = [v["properties"]["range"] for v in variants if "range" in v.get("properties", {})]
            whole_exclusive = bool(ranged) and all(
                r["properties"]["start_seconds"]["type"] == "integer" and "exclusive" in r["properties"]["end_seconds"]["description"]
                for r in ranged)
            if (m["keyframes"].get("range") == "whole_seconds_end_exclusive") != whole_exclusive:
                out.append(f"{name}: keyframes.range does not match the schema's")
        if "targetAspectRatios" in m and m["targetAspectRatios"] != (p.get("targetAspectRatio") or {}).get("enum"):
            out.append(f"{name}: targetAspectRatios {m['targetAspectRatios']} != {(p.get('targetAspectRatio') or {}).get('enum')}")
        if "audioDefault" in m and m["audioDefault"] != (p.get("audio") or {}).get("default"):
            out.append(f"{name}: audioDefault {m['audioDefault']} != {(p.get('audio') or {}).get('default')}")
        if m.get("firstLastFrame"):
            arrays = [a for a in (p.get("promptImage") or {}).get("anyOf", []) if a.get("type") == "array"]
            positions = arrays[0]["items"]["properties"]["position"]["enum"] if arrays else []
            if sorted(positions) != ["first", "last"] or arrays[0].get("maxItems") != 2:
                out.append(f"{name}: firstLastFrame but the schema takes no first and last frame")
        if "scaleFactors" in m and m["scaleFactors"] != (p.get("scaleFactor") or {}).get("enum"):
            out.append(f"{name}: scaleFactors {m['scaleFactors']} != {(p.get('scaleFactor') or {}).get('enum')}")
        if "resolutions" in m and m["resolutions"] != (p.get("resolution") or {}).get("enum"):
            out.append(f"{name}: resolutions {m['resolutions']} != {(p.get('resolution') or {}).get('enum')}")
        if "inputS" in m and "max" in m["inputS"]:
            said = (p.get("videoUri") or {}).get("description", "")
            if f"{m['inputS']['max']:g} seconds" not in said:
                out.append(f"{name}: inputS.max {m['inputS']['max']} is not in the videoUri description {said!r}")
        # The price: entered from exactly the rows pricing.md has for the model, never invented.
        theirs = rows["rows"].get(name)
        if not theirs:
            out.append(f"{name}: pricing.md has no row for it (never treated as free)")
        elif m["pricing"]["source"] != theirs:
            out.append(f"{name}: pricing.source differs from pricing.md's rows {theirs}")
    out += media_problems(sheet)
    for op, spec in sheet["ops"].items():
        for s in [spec, *spec.get("alternates", [])]:
            if s["model"] not in sheet["models"]:
                out.append(f"ops.{op}: {s['model']} is not in the catalogue")
            # A clip from words alone (ui-behaviour 3.5) goes to the textEndpoint, which must take the model.
            if s.get("textEndpoint") and branch(s["textEndpoint"], s["model"]) is None:
                out.append(f"ops.{op}: {s['model']} is not in the {s['textEndpoint']} snapshot's oneOf (textEndpoint)")
    return out + video_problems(sheet)


MEDIA_FIELDS = {"video": "referenceVideos", "audio": "referenceAudio"}


def _total_s(desc: str) -> float | None:
    import re
    m = re.search(r"(?:must not exceed|must be less than|less than)\s+(\d+(?:\.\d+)?)\s+seconds", desc)
    return float(m.group(1)) if m else None


def media_problems(sheet: dict) -> list[str]:
    """Each clip model's `media` block (features/pt-media-inputs.clan, part 2) is what its image_to_video (withFrame) and
    text_to_video (withoutFrame) branches take as referenceVideos / referenceAudio: max, total seconds, words."""
    out = []
    for name, m in sheet["models"].items():
        if m.get("endpoint") not in ("POST /v1/image_to_video", "POST /v1/text_to_video"):
            continue
        i2v, t2v = branch("POST /v1/image_to_video", name) or {}, branch("POST /v1/text_to_video", name) or {}
        block = m.get("media") or {}
        for kind, fld in MEDIA_FIELDS.items():
            b, a, t = block.get(kind), i2v.get(fld), t2v.get(fld)
            if not a and not t:
                if b:
                    out.append(f"{name}: media.{kind} but neither endpoint takes {fld}")
                continue
            if not b:
                out.append(f"{name}: its schema takes {fld} but the sheet has no media.{kind}")
                continue
            src = a or t
            if b["withFrame"] != bool(a) or b["withoutFrame"] != bool(t):
                out.append(f"{name}: media.{kind} withFrame/withoutFrame {b['withFrame']}/{b['withoutFrame']} != the schema's {bool(a)}/{bool(t)}")
            if b["max"] != src.get("maxItems"):
                out.append(f"{name}: media.{kind}.max {b['max']} != {src.get('maxItems')}")
            # (Omni Flash 1.1's says no length: the sheet keeps its own limit there, never more than the model makes)
            said = _total_s(src.get("description", ""))
            if said is not None and b["totalS"] != said:
                out.append(f"{name}: media.{kind}.totalS {b['totalS']} != the description's {_total_s(src.get('description', ''))}")
            if bool(b.get("needsWords")) != ("require a text prompt" in src.get("description", "")):
                out.append(f"{name}: media.{kind}.needsWords {b.get('needsWords')} disagrees with the description")
    return out


def test_the_media_blocks_match_the_snapshots():
    sheet = load_sheet("runway")
    assert media_problems(sheet) == []
    assert sheet["models"]["wan3"]["media"]["video"] == {"max": 5, "totalS": 15, "withFrame": True, "withoutFrame": True}
    bad = copy.deepcopy(sheet)
    bad["models"]["wan3"]["media"]["video"]["totalS"] = 30
    del bad["models"]["seedance2_5"]["media"]["audio"]
    said = " ".join(media_problems(bad))
    assert "wan3: media.video.totalS 30" in said and "seedance2_5: its schema takes referenceAudio" in said


def test_the_runway_catalogue_matches_the_snapshots():
    assert problems(load_sheet("runway")) == []


def test_the_catalogue_covers_what_the_overhaul_features_need():
    need = {"gemini_image3_pro", "gemini_image3.1_flash", "veo3.1", "veo3.1_fast", "aleph2", "ideogram_4_5",
            "magnific_precision_upscaler_v2", "magnific_video_upscaler_creative"}
    assert need <= set(load_sheet("runway")["models"])


def test_the_facts_the_design_relies_on():
    m = load_sheet("runway")["models"]
    assert m["ideogram_4_5"]["mask"] == "png_black_edit" and m["ideogram_4_5"]["preciseEdit"] is True
    assert "4:5" not in m["aleph2"]["targetAspectRatios"] and len(m["aleph2"]["targetAspectRatios"]) == 8
    assert m["aleph2"]["keyframes"] == {"max": 5, "range": "whole_seconds_end_exclusive"}
    assert m["veo3.1"]["audioDefault"] is True and m["veo3.1"]["durationsS"] == [4, 6, 8]
    assert {k: m[k]["promptMax"] for k in ("gemini_image3_pro", "veo3.1", "aleph2", "ideogram_4_5")} == \
        {"gemini_image3_pro": 5500, "veo3.1": 1000, "aleph2": 1000, "ideogram_4_5": 10000}
    # The redraw models Claude may pick (features/art-director.clan, 2026-12-06), each naming its pictures its own way.
    alts = {a["model"]: a for a in load_sheet("runway")["ops"]["resize"]["alternates"]}
    assert {k: alts[k].get("tagSyntax") for k in ("gpt_image_2_6_sunburst", "seedream5.5", "nano_banana_2.1")} == \
        {"gpt_image_2_6_sunburst": "order_image", "seedream5.5": "order_figure", "nano_banana_2.1": None}
    assert {k: m[k]["refs"]["max"] for k in ("gpt_image_2_6_sunburst", "seedream5.5", "nano_banana_2.1")} == \
        {"gpt_image_2_6_sunburst": 16, "seedream5.5": 10, "nano_banana_2.1": 14}
    assert m["magnific_precision_upscaler_v2"]["scaleFactors"] == [2, 4, 8, 16]


def _mutated(change) -> dict:
    sheet = copy.deepcopy(load_sheet("runway"))
    change(sheet)
    return sheet


@pytest.mark.parametrize("change,says", [
    (lambda s: s["models"]["gemini_image3_pro"]["ratios"].append({"ratio": "1280:720", "tier": "1K"}), "ratios"),
    (lambda s: s["models"]["veo3.1"]["pricing"]["source"].__setitem__(0, "`veo3.1 (audio)` | 30 credits per second"), "pricing.source"),
    (lambda s: s["models"]["ideogram_4_5"].__setitem__("mask", "png_white_edit"), "mask"),
    (lambda s: s["models"]["aleph2"]["targetAspectRatios"].append("4:5"), "targetAspectRatios"),
    (lambda s: s["models"]["veo3.1"].__setitem__("promptMax", 2000), "promptMax"),
    (lambda s: s["models"]["gemini_image3_pro"]["refs"].__setitem__("maxCharacter", 9), "maxCharacter"),
    (lambda s: s["models"]["gemini_image3.1_flash"]["ratios"][0].__setitem__("tier", "1K"), "tier"),
    (lambda s: s["models"].__setitem__("kling3.0_pro", {**s["models"]["veo3.1"], "label": "Kling"}), "kling3.0_pro"),
    (lambda s: s.__setitem__("usdPerCredit", 0.02), "usdPerCredit"),
    (lambda s: s["ops"]["clip"].__setitem__("model", "gen4.5"), "not in the catalogue"),
    (lambda s: s["ops"]["clip"].__setitem__("textEndpoint", "POST /v1/text_to_image"), "textEndpoint"),
    (lambda s: s["models"]["hailuo3"].__setitem__("audioParam", True), "audioParam"),
    # clip quality (features/clip-quality.clan)
    (lambda s: s["models"]["wan3"].__setitem__("draftPromote", True), "draftPromote"),
    (lambda s: s["models"]["seedance2_5"]["v2v"].__setitem__("ratio", True), "v2v.ratio"),
    (lambda s: s["models"]["klingO3_pro"]["v2v"].__setitem__("ratio", True), "v2v.ratio"),
    (lambda s: s["ops"]["clip"]["alternates"][6]["quality"]["draft"].__setitem__("draft", True), "takes no draft"),
    (lambda s: s["ops"]["clip_edit"]["alternates"][2].__setitem__("keepsSize", True), "keepsSize"),
    (lambda s: s["models"]["klingO3_pro"].__setitem__("imagesMax", 9), "imagesMax"),
    (lambda s: s["models"]["seedance2_5"]["v2v"].__setitem__("refsMax", 9), "refsMax"),
    (lambda s: s["ops"]["clip"]["alternates"][3]["video"].__setitem__("refsWithoutFrame", True), "refsWithoutFrame"),
    (lambda s: s["ops"]["clip"]["alternates"][5].__setitem__("maxS", 20), "lengths"),
    (lambda s: s["models"]["wan3"]["ratios"][6].__setitem__("tier", "1080p"), "tier"),
    # the redraw models (features/art-director.clan, 2026-12-06)
    (lambda s: s["models"]["seedream5.5"].__setitem__("refFields", ["tag"]), "refFields"),
    (lambda s: s["models"]["gpt_image_2_6_sunburst"]["ratios"][0].__setitem__("aspect", "1:1"), "price page"),
    (lambda s: s["ops"]["resize"]["alternates"][2].pop("tagSyntax"), "by order"),
])
def test_a_sheet_that_disagrees_with_runway_is_refused(change, says):
    found = problems(_mutated(change))
    assert found and any(says in p for p in found), found


@pytest.mark.parametrize("case", json.loads((contracts_dir() / "examples" / "pricing-cases.json").read_text())["cases"],
                         ids=lambda c: f"{c['sheet']}:{c['model']}:{json.dumps(c['settings'], sort_keys=True)}")
def test_the_price_vectors(case):
    sheet = load_sheet(case["sheet"])
    if case.get("refused"):
        with pytest.raises(pricing().PriceError):
            pricing().credits(sheet, case["model"], case["settings"])
    else:
        assert pricing().credits(sheet, case["model"], case["settings"]) == case["credits"]


def test_usd_is_credits_times_the_sheet_rate():
    sheet = load_sheet("runway")
    assert pricing().usd(sheet, "aleph2", {"inputS": 30}) == 8.4
    assert pricing().op_usd(sheet, "clip") == 1.2 and pricing().op_usd(sheet, "clip", "veo3.1_fast") == 0.6
    assert pricing().op_usd(sheet, "clip_edit") == 1.4
    assert {op: pricing().op_usd(sheet, op) for op in ("generate", "view", "frame")} == \
        {"generate": 0.2, "view": 0.2, "frame": 0.2}
    # region_edit on ideogram_4_5 (features/image-editor.clan): a mask edit with the frame as its reference
    # is medium (8 cr), a preciseEdit high (25 cr); the Gemini 3 Pro alternate 20 cr. Upscale 25 / 150 cr.
    assert pricing().op_usd(sheet, "region_edit") == 0.08
    assert pricing().op_usd(sheet, "region_edit", settings={"preciseEdit": True}) == 0.25
    assert pricing().op_usd(sheet, "region_edit", "gemini_image3_pro") == 0.2
    assert pricing().op_usd(sheet, "upscale") == 0.25
    assert pricing().op_usd(sheet, "upscale", settings={"scaleFactor": 4}) == 1.5
    assert pricing().op_usd(sheet, "frame", "gemini_image3.1_flash") == 0.07
    assert pricing().op_usd(sheet, "clip", "not-offered") is None


def test_the_relay_bundle_carries_the_price_function():
    """The relay's Lambda zip copies the contracts it reads (deploy-production-tool.yml): the sheets and
    pricing.py, without which every reservation would be the unknown price."""
    workflow = (contracts_dir().parents[1] / ".github" / "workflows" / "deploy-production-tool.yml").read_text()
    assert 'cp production-tool/contracts/pricing.py "$build/pkg/contracts/"' in workflow
    assert 'cp -r production-tool/contracts/capabilities "$build/pkg/contracts/"' in workflow
    # each agency's defaults and the makers' names (features/tenant-limits.clan): the relay reads both at import
    assert ('cp production-tool/contracts/spend-policy.json production-tool/contracts/subprocessors.json '
            '"$build/pkg/contracts/"') in workflow
    # what each size needs, for the size planner (features/art-director.clan, 2026-12-06)
    assert 'cp production-tool/contracts/format-guide.json "$build/pkg/contracts/"' in workflow
