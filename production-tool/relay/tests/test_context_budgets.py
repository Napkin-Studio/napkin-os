"""Each job reads enough of what is linked (features/pt-context-budgets.clan, owner 2026-12-11).

One table in the contracts (common opReads) says what each step reads of the brief and the context; the budgets are
larger; a clip reads documents and notes; a linked note is background Dex follows and never copies; and an image or a
video job never reads on-screen copy (an end line, a legal line, a super) from the brief or a linked note, except the
end card's. No model or provider is called."""

from __future__ import annotations

import json
import re
from pathlib import Path

import pytest
from test_director import fixture, make

import brief as briefs
import dogfood
import job_context
import onscreen
from director import DirectorError
from director.director import _given_words
from director.record import TOTAL_MAX, for_record
from names import to_wire
from providers.types import CONTRACTS

HERE = Path(__file__).parent
WEB = HERE.parents[1] / "web"
CASES = json.loads((CONTRACTS / "examples" / "onscreen-lines.json").read_text())
PAINT = ("generate", "frame", "frame_edit", "region_edit", "clip", "clip_edit", "clip_patch")
WRITE = ("write", "shot_list", "cutdown", "resize")
END_LINE = "End line: Stay a while."
# The live Producer test's note (2026-12-10, job_01M9HD8JKS0ET348HCVS4SDQNR): copied whole into a reference picture.
KILBEG = ("Kilbeg Tea, 'Stay a while'. A 20-second film. Maeve, a lighthouse keeper in her sixties, and Biscuit, her "
          "scruffy terrier, at a lighthouse on the west coast of Ireland. The kettle is always on. Old Tom, a fisherman, "
          "waves from his boat once. Warm, slow, coastal morning light. End line: Stay a while.")
NOTE = {"kind": "note", "title": job_context.LINKED_NOTE, "text": KILBEG}


def _sent(wire) -> dict:
    return json.loads(wire.calls[0]["turns"][0]["text"].split("<input>\n", 1)[1].rsplit("\n</input>", 1)[0])["input"]


# ── one table ────────────────────────────────────────────────────────────────

def test_the_budgets_come_from_common_op_reads():
    want_brief = {"write": 18000, "shot_list": 18000, "cutdown": 1600, "generate": 800, "frame": 1200, "clip": 1000,
                  "frame_edit": 600, "clip_edit": 500, "region_edit": 400, "clip_patch": 400, "resize": 3200, "edit_plan": 300, "set_plan": 24000}
    want_context = {"write": 4000, "shot_list": 4000, "generate": 2400, "frame": 2400, "clip": 1600, "frame_edit": 1200,
                    "region_edit": 1200, "cutdown": 1200, "clip_edit": 800, "clip_patch": 400, "resize": 2400, "edit_plan": 1600, "set_plan": 3200}
    assert {op: b[0] for op, b in briefs.BUDGET.items()} == want_brief
    assert {op: c[0] for op, c in job_context.BUDGET.items()} == want_context
    assert briefs.PAINTS == {*PAINT, "edit_plan"}
    # Every part a plan reads fits it whole, every mandatory and don't at their longest (UAT 2026-12-21 R25), and so does
    # every part the set planner reads.
    spine = json.loads((CONTRACTS / "common.schema.json").read_text())["$defs"]["briefSpine"]["properties"]
    for op in ("write", "shot_list", "set_plan"):
        most = sum(p.get("maxLength", 0) or p["items"]["maxLength"] * p["maxItems"] for k, p in spine.items() if k in briefs.parts_of(op))
        assert most <= briefs.BUDGET[op][0], op


def test_every_op_that_reads_linked_notes_lists_note():
    """The web sends linked notes as context on READS_WORDS (web/src/jobs/linkedText.ts) and the size planner; each of
    those ops keeps the note kind, or the notes would be dropped (the breakage guard against an old relay)."""
    src = (WEB / "src" / "jobs" / "linkedText.ts").read_text()
    reads = re.findall(r"'([a-z_]+)'", re.search(r"export const READS_WORDS[^=]*= \[([^\]]*)\]", src).group(1))
    assert sorted(reads) == ["clip", "frame", "generate", "shot_list", "write"]
    for op in [*reads, "resize"]:
        assert "note" in job_context.BUDGET[op][1], op


def test_a_clip_reads_documents_and_notes_and_a_frame_keeps_the_look_first():
    items = [{"kind": "document", "title": "Kilbeg Tea facts", "text": "Loose-leaf black tea, blended in Kilbeg since 1921."},
             {"kind": "note", "title": job_context.LINKED_NOTE, "text": "Biscuit trots ahead along the cliff path."},
             {"kind": "imagery", "title": "Kilbeg", "text": "Don't: no plastic cups"},
             {"kind": "palette", "title": "@kilbeg", "text": "Accents: Teal #0E6E6E"}]
    clip = [c["kind"] for c in job_context.for_op("clip", {"context": items})["context"]]
    assert clip == ["imagery", "palette", "note", "document"]
    edit = [c["kind"] for c in job_context.for_op("clip_edit", {"context": items})["context"]]
    assert edit == ["imagery", "palette", "document"]
    frame = [c["kind"] for c in job_context.for_op("frame", {"context": items})["context"]]
    assert frame == ["imagery", "palette", "note", "document"]


def test_a_whole_document_excerpt_reaches_a_frame_beside_a_long_brand_clan():
    """Before: 600 characters in all, the brand's look first, so on a frame with a Brand Clan the document got nothing."""
    clan = [{"kind": "imagery", "title": "Kilbeg v2 · imagery", "text": "Imagery: " + "natural light, real kitchens, " * 12},
            {"kind": "brand_rule", "title": "Kilbeg v2 · rule", "text": "Tone: " + "warm, unhurried, a little wry, " * 8},
            {"kind": "palette", "title": "Kilbeg v2 · colours", "text": "Accents: Teal #0E6E6E, Cream #F4EBD9"}]
    doc = {"kind": "document", "title": "Kilbeg Tea product sheet", "text": "Kilbeg Tea is loose-leaf. " * 70}
    assert len(doc["text"]) > 1700
    cut = job_context.for_op("frame", {"context": [*clan, doc]})["context"]
    assert cut[-1]["kind"] == "document" and len(cut[-1]["text"]) > 1000


# ── on-screen copy ───────────────────────────────────────────────────────────

@pytest.mark.parametrize("case", CASES["mandatories"], ids=lambda c: c["line"][:40])
def test_onscreen_lines_mandatories(case):
    """contracts/examples/onscreen-lines.json: the relay reads the same lines as copy that the web reads as an end
    line or a legal line (web brief/onscreenLines.test.ts), and as the web reads them."""
    assert onscreen.copy_of(case["line"]) == case["copy"]
    assert onscreen.end_line_of([case["line"]]) == case["endLineOf"]
    assert onscreen.legal_of([case["line"]]) == case["legalOf"]


@pytest.mark.parametrize("case", CASES["notes"], ids=lambda c: c["text"][:40])
def test_onscreen_lines_notes(case):
    assert onscreen.strip_copy(case["text"])[0] == case["paints"]


SPINE = {"tone": "Warm and slow; the line 'Stay a while' said once.", "feel": "At home", "donts": ["Don't show plastic cups"],
         "mandatories": [END_LINE, "Legal: Please drink responsibly.", "Show the kettle on the stove"],
         "proposition": "Kilbeg is the tea you stay for."}


@pytest.mark.parametrize("op", PAINT)
def test_an_op_that_paints_never_reads_the_copy_in_the_brief(op):
    cut = briefs.for_op(op, {"brief": {"title": "Kilbeg", "spine": SPINE}})["brief"]["spine"]
    words = json.dumps(cut).lower()
    assert "stay a while" not in words and "end line" not in words and "drink responsibly" not in words
    assert cut["donts"] == SPINE["donts"]
    if "mandatories" in cut:  # what is not copy stays
        assert cut["mandatories"] == ["Show the kettle on the stove"]


@pytest.mark.parametrize("op", WRITE)
def test_the_writing_ops_and_the_end_card_still_read_it(op):
    cut = briefs.for_op(op, {"brief": {"title": "Kilbeg", "spine": SPINE}})["brief"]["spine"]
    assert END_LINE in cut["mandatories"]


def test_the_end_cards_frame_and_clip_keep_the_line():
    end_card = {"id": "shot_01K6XB00000000000000000009", "kind": "end_card", "duration_s": 3, "action": "The end card."}
    for op in ("frame", "clip"):
        spine = briefs.for_op(op, {"shot": end_card, "brief": {"title": "Kilbeg", "spine": SPINE}})["brief"]["spine"]
        assert END_LINE in spine.get("mandatories", []) or op == "clip"  # a clip reads no mandatories
        ctx = job_context.for_op(op, {"shot": end_card, "context": [NOTE]})["context"]
        assert ctx[0]["text"] == KILBEG


@pytest.mark.parametrize("op", ("generate", "frame", "clip"))
def test_a_linked_notes_copy_goes_from_a_picture_or_a_video(op):
    ctx = job_context.for_op(op, {"context": [NOTE]}, briefs.copy_in(op, {"brief": {"spine": SPINE}}))["context"]
    assert len(ctx) == 1 and ctx[0]["title"] == "Linked note"
    text = ctx[0]["text"]
    assert "Stay a while" not in text and "End line" not in text
    assert text.startswith("Kilbeg Tea. A 20-second film.") and text.endswith("Warm, slow, coastal morning light.")


def test_the_callers_own_note_and_the_plans_keep_their_words():
    review = {"kind": "note", "title": "Review flag", "text": "The legal line is painted on the mug: take it off."}
    assert job_context.for_op("region_edit", {"context": [review]})["context"] == [review]
    assert job_context.for_op("shot_list", {"context": [NOTE]})["context"] == [NOTE]
    assert job_context.for_op("write", {"context": [NOTE]})["context"] == [NOTE]


def test_a_brief_flag_for_a_stripped_line_never_lands_on_a_frame():
    payload = briefs.for_op("frame", {"brief": {"title": "Kilbeg", "spine": SPINE}})
    out = {"briefFlags": [{"kind": "mandatory", "line": END_LINE, "note": "No end line in a frame."},
                          {"kind": "dont", "line": "Don't show plastic cups", "note": "A plastic cup on the table."}]}
    briefs.settle_flags(out, payload)
    assert out["briefFlags"] == [{"kind": "dont", "line": "Don't show plastic cups", "note": "A plastic cup on the table."}]


# ── what Dex sees and what it may add ────────────────────────────────────────

PRODUCER_TEXT = ("A character reference picture of Old Tom: carries his boat. One person alone, the whole figure, facing "
                 "the camera, plain light background, even light.")


def test_the_producer_reference_generate_no_longer_shows_dex_the_end_line():
    """The 2026-12-10 jobs, as they go now: the person's words in text, the Film's note as a linked note."""
    f = fixture("generate_runway")
    d, wire = make(f["reply"])
    d.run("generate", {**to_wire("generate", f["input"]), "text": PRODUCER_TEXT, "context": [NOTE]}, "runway")
    sent = _sent(wire)
    assert sent["text"] == PRODUCER_TEXT
    said = json.dumps(sent)
    assert "Stay a while" not in said and "End line" not in said and "Linked note" in said


def test_a_linked_note_copied_into_the_prompt_counts_as_added():
    """A linked note is not the person's words: Dex copying it is adding, so a frame that pastes it is refused (the relay
    then sends the words as written)."""
    payload = {"text": "A wide shot of the lighthouse.", "context": [NOTE]}
    assert _given_words("A wide shot of the lighthouse. " + KILBEG, payload) == len("A wide shot of the lighthouse.")
    f = fixture("generate_runway")
    reply = json.loads(json.dumps(f["reply"]))
    reply["providerJob"]["prompt"] = PRODUCER_TEXT + " " + KILBEG.replace("End line: Stay a while.", "") * 2
    d, _ = make(reply)
    with pytest.raises(DirectorError, match="added"):
        d.run("generate", {**to_wire("generate", f["input"]), "text": PRODUCER_TEXT, "context": [NOTE]}, "runway")


def test_the_record_keeps_the_brief_and_the_context_last():
    payload = {"text": "x", "brief": {"title": "B", "spine": {"tone": "T" * 380}},
               "context": [{"kind": "document", "title": f"D{i}", "text": "w" * 390} for i in range(14)],
               "shots": [{"action": "a" * 390, "direction": "d" * 390} for _ in range(16)]}
    kept = for_record(payload)
    assert len(json.dumps(kept, ensure_ascii=False, separators=(",", ":")).encode()) <= TOTAL_MAX
    assert isinstance(kept["shots"], str) and kept["shots"].endswith("left out")
    assert isinstance(kept["context"], list) and isinstance(kept["brief"], dict)


def test_a_linked_note_never_reaches_the_dogfood_record():
    raw = json.dumps({"op": "frame", "input": {"text": "A wide shot", "context": [NOTE]}}).encode()
    kept, had = dogfood.without_context(raw)
    assert had and b"Kilbeg" not in kept and json.loads(kept)["input"] == {"text": "A wide shot"}


def test_with_no_claude_a_linked_note_still_reaches_the_model_without_its_copy():
    """An agency that does not allow Claude runs the passthrough: the linked note goes after the person's words, as it
    did when it joined input.text, but an image or video job still never carries its end line."""
    from director import PassthroughDirector
    from providers import load_sheet
    out = PassthroughDirector().direct({"op": "generate", "input": {"text": PRODUCER_TEXT, "context": [NOTE]}}, load_sheet("runway"))
    prompt = out["providerJob"]["prompt"]
    assert prompt.startswith(PRODUCER_TEXT) and "Maeve, a lighthouse keeper" in prompt
    assert "Stay a while" not in prompt and "End line" not in prompt
    plain = PassthroughDirector().direct({"op": "generate", "input": {"text": PRODUCER_TEXT}}, load_sheet("runway"))
    assert plain["providerJob"]["prompt"] == PRODUCER_TEXT


def test_skye_reads_the_linked_notes_as_the_persons_notes():
    """The write op reads linked notes as context now (skye.v10): as the person's notes, their end line hers to place."""
    import writer
    text = (HERE.parent / "prompts" / f"{writer.PROMPT_VERSION}.md").read_text()
    assert writer.PROMPT_VERSION == "skye.v10" and "`Linked note`" in text and "they are their notes, not background" in text
