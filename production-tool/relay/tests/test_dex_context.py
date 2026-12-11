"""What Dex receives and sends (features/pt-dex-context.clan, UAT-loop Dex audit 2026-11-21): a joined take's
"follows image n" is the frame's place in the refs the provider job sends; the project's brand rules and linked
documents reach Dex as input.context, cut per op; the brief reaches generate and region_edit within small
budgets and view not at all; the dogfood record keeps neither; the bundled prompts carry those lines (since director.v15).
No model or provider is called."""

from __future__ import annotations

import json
import re
from pathlib import Path

import pytest
from test_director import PROMPTS, fixture, make

import brief as briefs
import connected
import dogfood
import job_context

HERE = Path(__file__).parent
WEB = HERE.parents[1] / "web"

CHARACTERS = [{"name": "mira_front", "role": "character"}, {"name": "mira_side", "role": "character"}]
FRAMES_IN = {"refs": [
    {"role": "character", "tag": "mira_front"}, {"role": "character", "tag": "mira_side"},
    {"role": "composition", "label": "Shot 1 frame", "tag": "in_1"},
    {"role": "composition", "label": "Shot 2 frame", "tag": "in_2"},
    {"role": "composition", "label": "Shot 3 frame", "tag": "in_3"},
]}
SENT = [*CHARACTERS, {"name": "in_1", "role": "object"}, {"name": "in_2", "role": "object"}, {"name": "in_3", "role": "object"}]
PROMPT = ("Mira on a rainy street.\n"
          "Shot 1 [0-3 s] @mira_front steps off the tram, follows image 1 (@in_1)\n"
          "Shot 2 [3-6 s] @mira_front opens an umbrella, follows image 2 (@in_2)\n"
          "Shot 3 [6-9 s] @mira_front walks past the bakery, follows image 3 (@in_3)")


# ── 1. a joined take's images are their places in the refs ───────────────────

def test_with_the_characters_first_shot_ks_frame_is_image_k_plus_two():
    assert connected.frame_images(FRAMES_IN, SENT) == {1: (3, "in_1"), 2: (4, "in_2"), 3: (5, "in_3")}


def test_dex_numbers_by_shot_are_rewritten_to_the_frames_places():
    out = connected.renumber_ties(PROMPT, FRAMES_IN, SENT)
    assert "follows image 3 (@in_1)" in out and "follows image 4 (@in_2)" in out and "follows image 5 (@in_3)" in out
    assert connected.ties_problem(out, FRAMES_IN, SENT) is None
    assert connected.ties_problem(PROMPT, FRAMES_IN, SENT) == "Shot 1 follows image 1, but its frame is image 3"
    # Already right: the same prompt back.
    assert connected.renumber_ties(out, FRAMES_IN, SENT) == out


def test_a_reordered_or_capped_ref_list_moves_or_drops_the_tie():
    # Dex sent the frames first: their places are 1 to 3.
    frames_first = [*SENT[2:], *SENT[:2]]
    assert connected.frame_images(FRAMES_IN, frames_first) == {1: (1, "in_1"), 2: (2, "in_2"), 3: (3, "in_3")}
    # The cap left shot 3's frame out: its line follows no image; the others keep theirs.
    capped = SENT[:4]
    out = connected.renumber_ties(PROMPT, FRAMES_IN, capped)
    assert out.splitlines()[3] == "Shot 3 [6-9 s] @mira_front walks past the bakery"
    assert connected.ties_problem(out, FRAMES_IN, capped) is None


def test_a_line_that_names_another_shots_frame_follows_its_own():
    wrong = PROMPT.replace("follows image 2 (@in_2)", "follows image 9 (@in_3)")
    assert "Shot 2 [3-6 s] @mira_front opens an umbrella, follows image 4 (@in_2)" in connected.renumber_ties(wrong, FRAMES_IN, SENT)


def test_the_relay_adds_no_tie_dex_did_not_write_and_leaves_other_lines_alone():
    bare = "Anchor block, follows image 7 in spirit.\nShot 1 [0-3 s] steps off\nShot 2 [3-6 s] opens, follows image 2 (@in_2)"
    out = connected.renumber_ties(bare, FRAMES_IN, SENT)
    assert out.splitlines()[0] == bare.splitlines()[0] and out.splitlines()[1] == "Shot 1 [0-3 s] steps off"
    assert out.splitlines()[2] == "Shot 2 [3-6 s] opens, follows image 4 (@in_2)"


# ── 3. input.context, cut per op ─────────────────────────────────────────────

CONTEXT = [
    {"kind": "document", "title": "Tone of voice", "text": "We speak plainly. " * 20},
    {"kind": "palette", "title": "@brand_palette", "text": "Navy #0A1F44, Sand #E8DCC4, Coral #FF6F59"},
    {"kind": "typography", "title": "@brand_type", "text": "Inter Bold (headlines)"},
    {"kind": "brand_rule", "title": "@brand_rule", "text": "Don't: never show the logo on a busy background"},
]


def test_no_context_is_passed_on_untouched():
    inp = {"text": "a red coat", "refs": []}
    assert job_context.for_op("frame", inp) is inp


def test_each_op_reads_its_kinds_in_order_and_a_view_reads_none():
    inp = {"text": "x", "context": CONTEXT}
    def kinds(op):
        return [c["kind"] for c in job_context.for_op(op, inp).get("context", [])]
    # Picture ops read the palette before the brand's rules (features/claude-layer.clan); writing ops the rules first.
    assert kinds("frame") == ["palette", "brand_rule", "typography", "document"]
    assert kinds("region_edit") == ["palette", "brand_rule", "typography"]
    assert kinds("clip") == ["brand_rule", "palette"]
    assert kinds("clip_patch") == ["brand_rule"]
    assert kinds("shot_list") == ["brand_rule", "document"]
    assert kinds("write") == ["brand_rule", "document"]
    assert kinds("cutdown") == ["brand_rule"]
    # The size planner (art-director, slice C; decision B 2026-12-06): the brand, then the linked notes and documents.
    assert kinds("resize") == ["brand_rule", "palette", "typography", "document"]
    assert [c["kind"] for c in job_context.for_op("resize", {"context": [*CONTEXT, {"kind": "note", "text": "Keep it calm"}]})["context"]] == [
        "brand_rule", "palette", "typography", "note", "document"]
    for op in ("view", "upscale"):
        assert "context" not in job_context.for_op(op, inp), op


def test_an_edit_keeps_the_bans_the_imagery_and_the_palette_past_a_long_tone():
    """UAT audit (features/claude-layer.clan, item 2): on region_edit a 321-character tone crowded out the rest. The
    imagery (bans and style) and the palette now come first, the tone after, cut to what is left."""
    tone = {"kind": "brand_rule", "title": "Lumen", "text": "Tone: " + "calm, practical and a little dry, " * 9}
    assert len(tone["text"]) >= 300
    items = [tone,
             {"kind": "imagery", "title": "Lumen", "text": "Don't: never show the light in a hand"},
             {"kind": "imagery", "title": "Lumen", "text": "Imagery: night city, wet streets, one warm accent"},
             {"kind": "palette", "title": "@brand_palette", "text": "Ink #101820, Amber #FFB000"}]
    cut = job_context.for_op("region_edit", {"text": "x", "context": items})["context"]
    texts = [c["text"] for c in cut]
    assert texts[:3] == [items[1]["text"], items[2]["text"], items[3]["text"]]
    assert sum(len(c.get("title", "")) + len(c["text"]) for c in cut) <= job_context.BUDGET["region_edit"][0]
    # An edit's notes (the Review flag, the size plan's words) come before the brand.
    note = {"kind": "note", "title": "Review flag", "text": "The cup shows a rival's logo."}
    assert job_context.for_op("region_edit", {"context": [*items, note]})["context"][0] == note


@pytest.mark.parametrize("op", sorted(job_context.BUDGET))
def test_every_op_holds_its_budget_with_the_longest_context(op):
    longest = [{"kind": k, "title": "T" * 200, "text": "word " * 800} for k in ("brand_rule", "imagery", "palette", "typography", "note", "document")] * 2
    cut = job_context.for_op(op, {"context": longest}).get("context", [])
    assert sum(len(c.get("title", "")) + len(c["text"]) for c in cut) <= job_context.BUDGET[op][0]


def test_context_reaches_dex_cut_to_the_op():
    f = fixture("generate_runway")
    from names import to_wire
    d, wire = make(f["reply"])
    d.run("generate", {**to_wire("generate", f["input"]), "context": CONTEXT}, "runway")
    sent = json.loads(wire.calls[0]["turns"][0]["text"].split("<input>\n", 1)[1].rsplit("\n</input>", 1)[0])
    assert [c["kind"] for c in sent["input"]["context"]] == ["palette", "brand_rule", "typography", "document"]
    assert sum(len(c.get("title", "")) + len(c["text"]) for c in sent["input"]["context"]) <= job_context.BUDGET["generate"][0]


def test_a_view_never_shows_dex_the_context_or_the_brief():
    f = fixture("view_mock")
    from names import to_wire
    d, wire = make(f["reply"])
    d.run("view", {**to_wire("view", f["input"]), "context": CONTEXT,
                   "brief": {"title": "B", "spine": {"tone": "Warm", "donts": ["No gyms"]}}}, f["provider"])
    sent = json.loads(wire.calls[0]["turns"][0]["text"].split("<input>\n", 1)[1].rsplit("\n</input>", 1)[0])
    assert "context" not in sent["input"] and "brief" not in sent["input"]


# ── 4. the brief per op ──────────────────────────────────────────────────────

SPINE = {"proposition": "Lumen is what the day starts with.", "audience": "Adults 25 to 40.", "tone": "Quiet, warm",
         "feel": "Calm and ready", "mandatories": ["Lumen name first"], "donts": ["Don't show a gym"]}


def test_generate_reads_donts_mandatories_tone_and_feel_and_region_edit_only_the_donts():
    gen = briefs.for_op("generate", {"brief": {"title": "B", "spine": SPINE}})["brief"]["spine"]
    # Mandatories since features/claude-layer.clan (item 6).
    assert [p for p in gen if p != "mandatories"] == ["donts", "tone", "feel"]
    assert list(gen) == [p for p in ("donts", "mandatories", "tone", "feel") if SPINE.get(p)]
    edit = briefs.for_op("region_edit", {"brief": {"title": "B", "spine": SPINE}})["brief"]["spine"]
    assert edit == {"donts": ["Don't show a gym"]}
    assert "brief" not in briefs.for_op("view", {"brief": {"title": "B", "spine": SPINE}})


def test_the_web_and_the_relay_send_the_brief_on_the_same_ops():
    src = (WEB / "src" / "brief" / "model.ts").read_text()
    web = re.search(r"export const BRIEF_OPS: readonly Op\[\] = \[([^\]]*)\]", src).group(1)
    assert sorted(re.findall(r"'([a-z_]+)'", web)) == sorted(briefs.BRIEF_OPS) == sorted(set(briefs.BUDGET) - set(briefs.NOT_OPS))


def test_the_web_sends_context_on_the_ops_the_relay_cuts():
    src = (WEB / "src" / "jobs" / "context.ts").read_text()
    web = re.search(r"export const CONTEXT_OPS: readonly Op\[\] = \[([^\]]*)\]", src).group(1)
    assert sorted(re.findall(r"'([a-z_]+)'", web)) == sorted(set(job_context.BUDGET) - set(job_context.NOT_OPS))


def test_the_web_mirrors_each_ops_context_budget_and_kinds():
    """web/src/jobs/context.ts CONTEXT_BUDGET is job_context.BUDGET, op for op: the characters and the kinds in order
    (features/art-director.clan, decision B: the planner's budget grew on both sides at once)."""
    src = (WEB / "src" / "jobs" / "context.ts").read_text()
    block = re.search(r"export const CONTEXT_BUDGET[^=]*= \{(.*?)\n\}", src, re.S).group(1)
    web = {op: (int(n), tuple(re.findall(r"'([a-z_]+)'", kinds)))
           for op, n, kinds in re.findall(r"^\s*([a-z_]+): \[(\d+), \[([^\]]*)\]\]", block, re.M)}
    assert web == job_context.BUDGET


def test_the_web_mirrors_each_ops_media_budget():
    """web/src/jobs/context.ts CONTEXT_MEDIA_BUDGET is job_context.MEDIA, op for op (features/pt-media-inputs.clan): a
    linked video or audio file's room, apart from the op's budget."""
    src = (WEB / "src" / "jobs" / "context.ts").read_text()
    block = re.search(r"export const CONTEXT_MEDIA_BUDGET[^=]*= \{(.*?)\}", src, re.S).group(1)
    web = {op: int(n) for op, n in re.findall(r"([a-z_]+): (\d+)", block)}
    assert web == job_context.MEDIA


# ── the record never keeps the client's words ────────────────────────────────

def test_the_dogfood_record_drops_the_context():
    raw = json.dumps({"op": "frame", "input": {"text": "x", "context": CONTEXT}}).encode()
    kept, had = dogfood.without_context(raw)
    assert had and "context" not in json.loads(kept)["input"] and b"plainly" not in kept
    assert dogfood.without_context(b"not json") == (b"not json", False)
    plain = json.dumps({"op": "frame", "input": {"text": "x"}}).encode()
    assert dogfood.without_context(plain) == (plain, False)


# ── the take lines (since director.v15) ─────────────────────────────────────────────────────────────

@pytest.mark.parametrize("version", ["director.v17", "director.v18"])
def test_the_prompts_carry_v15s_three_lines(version):
    lines = (PROMPTS / f"{version}.md").read_text().splitlines()
    roles = next(line for line in lines if line.startswith("- Provider roles:"))
    assert "An unnamed picture (role `other` and no `name`" in roles
    assert any(line.startswith("- A drawing with role `character`, or an unnamed drawing") for line in lines)
    take = next(line for line in lines if line.startswith("  - `take_refs`:"))
    assert "its place among the refs you send" in take and "follows image 4 (@in_2)" in take
