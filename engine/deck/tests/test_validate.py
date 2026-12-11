"""Offline tests for the deck validators (no client material, no model calls)."""
from deck.inputs import Inputs
from pathlib import Path

from deck import spec, validate


def _inp():
    """A minimal synthetic run: one pin, one verified and one rejected finding, a suicide-prevention brief."""
    return Inputs(brief={"insight": {"value": "People wait until crisis to call about suicide worries.", "mark": "", "kind": "generated"}},
                  how_to_win={}, open_questions=[],
                  facts={"f_A": {"id": "f_A", "key": "x.share", "value": 0.84, "unit": "proportion", "confidence": "low", "sources": []}},
                  findings={"fi_OK": {"id": "fi_OK", "status": "verified", "statement": "ok"},
                            "fi_NO": {"id": "fi_NO", "status": "rejected", "statement": "no", "rejection": {"reason": "irrelevant"}}})


def _deck(slide):
    """Wrap one slide in a deck."""
    return {"meta": {}, "requirements": {}, "order": ["s01"], "slides": {"s01": slide}}


def _sl(**kw):
    """A drafted insight slide with the given overrides."""
    s = {"type": "insight", "section": "Insight", "title": "A title", "blocks": [], "claims": [], "visual": {}, "status": "drafted", "requirements": []}
    s.update(kw)
    return s


def checks(deck):
    """The set of (check, level) found."""
    return {(f["check"], f["level"]) for f in validate.run(deck, _inp())}


def test_number_with_ref_passes_and_without_fails():
    ok = _sl(blocks=[{"kind": "text", "text": "84% feel safe", "refs": ["f_A"]}])
    bad = _sl(blocks=[{"kind": "text", "text": "91% feel safe"}])
    assert ("numbers_trace", "error") not in checks(_deck(ok))
    assert ("numbers_trace", "error") in checks(_deck(bad))


def test_low_confidence_pin_is_flagged():
    s = _sl(blocks=[{"kind": "text", "text": "84% feel safe", "refs": ["f_A"]}])
    assert ("unverified_fig", "warn") in checks(_deck(s))


def test_rejected_finding_never_allowed():
    s = _sl(claims=[{"text": "x", "refs": ["fi_NO"], "basis": "sourced"}])
    assert ("rejected_used", "error") in checks(_deck(s))


def test_banned_phrase_caught():
    s = _sl(blocks=[{"kind": "text", "text": "He committed suicide", "basis": "creative"}])
    assert ("banned_phrase", "error") in checks(_deck(s))


def test_bare_claim_needs_a_basis():
    s = _sl(claims=[{"text": "x", "refs": []}])
    assert ("bare_claim", "error") in checks(_deck(s))


def test_creative_numbers_are_exempt():
    s = _sl(blocks=[{"kind": "sketch", "text": "It's 2:14am", "basis": "creative"}])
    assert ("numbers_trace", "error") not in checks(_deck(s))


def checks_for(deck, audience):
    """The set of (check, level) found for an audience."""
    return {(f["check"], f["level"]) for f in validate.run(deck, _inp(), audience)}


def test_internal_id_leak_warns_in_review_and_fails_for_client():
    s = _sl(blocks=[{"kind": "text", "text": "Keep the audio plan inside t_reason."}])
    assert ("internal_leak", "warn") in checks_for(_deck(s), "review")
    assert ("internal_leak", "error") in checks_for(_deck(s), "client")


def test_internal_block_is_never_a_leak():
    s = _sl(blocks=[{"kind": "small", "text": "Ranked by: STAND-IN, to confirm at Gate 2.", "internal": True}])
    assert not {c for c in checks_for(_deck(s), "client") if c[0] == "internal_leak"}


def test_placeholders_pass_review_but_not_client():
    s = _sl(type="team", blocks=[{"kind": "bullets", "items": [
        {"text": "Proposed (not given by the client): a named person [lead]. To confirm: name.", "human": True}]}])
    assert not {c for c in checks_for(_deck(s), "review") if c[0] == "internal_leak"}
    assert ("internal_leak", "error") in checks_for(_deck(s), "client")


def test_unsourced_quote_must_be_marked_creative():
    bad = _sl(blocks=[{"kind": "quote", "text": "\"There are people worse off than me.\""}])
    ok = _sl(blocks=[{"kind": "quote", "text": "\"There are people worse off than me.\"", "basis": "creative"}])
    assert ("quote_source", "error") in checks(_deck(bad))
    assert ("quote_source", "error") not in checks(_deck(ok))


def test_scored_concept_without_a_slide_is_reported():
    d = _deck(_sl(type="measurement", blocks=[{"kind": "text", "text": "x"}]))
    d["scoring"] = [{"criterion": "Strategy, part two", "weight": "25%", "ref": "doc:trd#s4",
                     "parts": [{"text": "Performance measurement, reporting and evaluation"},
                               {"text": "Innovation and impact"}]}]
    found = [f for f in validate.run(d, _inp()) if f["check"] == "criteria_map"]
    assert [f["message"].endswith("'innovation'") for f in found] == [True]


def test_team_part_naming_media_people_is_about_the_team():
    from deck.assemble import criteria_coverage
    d = _deck(_sl(type="team", blocks=[]))
    d["scoring"] = [{"criterion": "Team", "weight": "20%", "ref": "x",
                     "parts": [{"text": "Key personnel: strategic planner, media planning and buying resources"}]}]
    assert criteria_coverage(d)[0]["missing"] == []


def test_illustrative_quote_is_labelled_and_internal_dropped_for_client():
    from deck.spec import ILLUSTRATIVE_QUOTE, shown_blocks
    s = _sl(blocks=[{"kind": "quote", "text": "a line", "basis": "creative"}, {"kind": "small", "text": "note", "internal": True}])
    assert [b["text"] for b in shown_blocks(s, "client")] == ["a line", ILLUSTRATIVE_QUOTE]
    if spec.FINISH:   # finish: an internal note is never printed on the slide, in a review too; it is a speaker-notes line (spec.review_lines)
        assert [b["text"] for b in shown_blocks(s, "review")] == ["a line", ILLUSTRATIVE_QUOTE]
        assert spec.review_lines(s, "review") == ["Internal note: note"] and spec.review_lines(s, "client") == []
    else:
        assert shown_blocks(s, "review")[-1]["text"] == "Internal note: note"


def test_banned_imagery_in_an_image_prompt_fails():
    s = _sl(visual={"kind": "image_prompt", "prompt": "A young woman on a bridge at dusk"})
    ok = _sl(visual={"kind": "image_prompt", "prompt": "Warm kitchen light, a phone on the table"})
    assert ("imagery", "error") in checks(_deck(s))
    assert ("imagery", "error") not in checks(_deck(ok))


def test_channel_copy_limits():
    def ex(title, lines, answer="x"):
        return _deck(_sl(type="execution", title=title, blocks=[{"kind": "copy", "lines": lines, "answer": answer, "basis": "creative"}]))
    assert ("copy_spec", "warn") in checks(ex("Paid search", ["Query: x", "Ad: " + "word " * 25]))
    assert ("copy_spec", "warn") in checks(ex("Digital outdoor", ["Nine words is far too many for a poster line"]))
    assert ("copy_spec", "warn") in checks(ex("Streaming audio", ["word " * 40], "10 seconds"))
    assert ("copy_spec", "warn") not in checks(ex("Digital outdoor", ["Third week of 'fine'."]))


def test_too_many_paid_channels_for_a_small_budget():
    i = _inp()
    i.brief["budget_scope"] = {"value": "€140,000 total, including VAT", "mark": "", "kind": "client"}
    rows = [["Channel", "Its one job"], ["Social", "a"], ["Search", "b"], ["Audio", "c"], ["Display", "d"], ["PR", "run by their own team"]]
    d = _deck(_sl(type="channel_roles", blocks=[{"kind": "table", "rows": rows}]))
    found = {(f["check"], f["level"]) for f in validate.run(d, i)}
    assert ("budget_spread", "warn") in found
    rows[4:5] = []
    assert ("budget_spread", "warn") not in {(f["check"], f["level"]) for f in validate.run(d, i)}


def test_fit_verdicts_and_stale_titles():
    d = _deck(_sl(title="The bar is too high."))
    d["fit"] = {"verdicts": [{"title": "The bar is too high.", "verdict": "not", "reason": "callers only"},
                             {"title": "A slide that is gone", "verdict": "partly", "reason": "x"}]}
    found = checks(d)
    assert ("claim_fit", "error") in found and ("claim_fit", "warn") in found


def test_sourced_text_must_cite_an_input():
    bad = _sl(blocks=[{"kind": "bullets", "items": [{"text": "Every line to the media advisory team", "basis": "sourced"}]}])
    ok = _sl(blocks=[{"kind": "bullets", "items": [{"text": "Say 'Lumen Water'", "refs": ["fi_OK"], "basis": "sourced"}]}])
    assert ("source_required", "error") in checks(_deck(bad))
    assert ("source_required", "error") not in checks(_deck(ok))


def test_guardrails_come_only_from_the_inputs():
    from deck.assemble import _guardrails
    i = _inp()
    i.findings["fi_REG"] = {"id": "fi_REG", "status": "verified", "lens": "regulation_clearance", "statement": "Ads must state the RCN. More detail here."}
    st = {"a": {"requirements": [{"id": "r_name", "kind": "mandatory", "text": "Say 'Lumen Water'", "ref": "doc:tracker#p7"}]}}
    items = _guardrails(i, st)["blocks"][0]["items"]
    assert [x["text"] for x in items] == ["Say 'Lumen Water'", "Ads must state the RCN. More detail here."]
    assert all(x["refs"] for x in items)


def test_pitch_arrangement_presents_the_story_and_backs_up_the_rest():
    from deck.assemble import _arrange_pitch
    from deck.spec import PITCH_MAX
    sl = lambda t, text="x": {"type": t, "title": t, "label": t, "blocks": [{"kind": "text", "text": text}], "claims": [], "requirements": [t], "status": "drafted"}
    S = [sl("title"), sl("scoring"), sl("chart"), sl("chart"), sl("territory"), sl("idea")] + \
        [sl("execution", "Role: reach") for _ in range(3)] + [sl("execution", "Role: If budget allows: late")] + \
        [sl("investment"), sl("team"), sl("credentials"), sl("next_step"), sl("questions")]
    out = _arrange_pitch(S)
    types = [x["type"] for x in out]
    cut = types.index("appendix")
    if spec.SHOW_WORK:   # show the work: the agency order, the idea and the executions, then the ask; the money and the team are backup (credentials ride with the team)
        assert types[:cut] == ["title", "chart", "idea", "execution", "execution", "execution", "next_step"]
        assert set(types[cut + 1:]) == {"scoring", "chart", "territory", "execution", "investment", "team", "questions"}
        assert "next_step" in out[cut - 1]["requirements"] and any("credentials" in x["requirements"] for x in out[cut + 1:] if x["type"] == "team")
    else:
        assert types[:cut] == ["title", "chart", "idea", "execution", "execution", "execution", "team", "investment"]
        assert set(types[cut + 1:]) == {"scoring", "chart", "territory", "execution", "questions"}
        assert "credentials" in out[cut - 2]["requirements"] and "next_step" in out[cut - 1]["requirements"]
    assert cut <= PITCH_MAX


def test_long_pitch_is_flagged():
    d = {"meta": {"format": "pitch"}, "requirements": {}, "order": [f"s{i:02d}" for i in range(1, 21)],
         "slides": {f"s{i:02d}": _sl() for i in range(1, 21)}}
    assert ("pitch_length", "warn") in checks(d)
    d["meta"]["format"] = "full"
    assert ("pitch_length", "warn") not in checks(d)


def test_mandated_message_needs_a_presented_line():
    d = _deck(_sl(type="proposition", title="Your bad day is reason enough to call.", blocks=[{"kind": "text", "text": "Free, day or night: 116 123"}]))
    d["requirements"] = {"r_m": {"id": "r_m", "kind": "message", "text": "24/7", "ref": "x"}, "r_b": {"id": "r_b", "kind": "message", "text": "beyond", "ref": "x"}}
    d["messages"] = [{"req": "r_m", "line": "Free, day or night: 116 123"}, {"req": "r_b", "line": "outreach, research, policy"}]
    found = [f for f in validate.run(d, _inp()) if f["check"] == "message_carried"]
    assert [f["message"].startswith("r_b") for f in found] == [True]


def test_label_titles_and_repeated_lines_are_flagged():
    line = "I can ring about a bad day, any time."
    d = {"meta": {}, "requirements": {}, "order": ["s01", "s02"],
         "slides": {"s01": _sl(title="The single thought", blocks=[{"kind": "text", "text": line}]),
                    "s02": _sl(title="People already ring about the everyday.", blocks=[{"kind": "text", "text": line}])}}
    found = checks(d)
    assert ("action_title", "warn") in found and ("repeated_line", "warn") in found


def test_pitch_presents_as_many_routes_as_the_brief_asks():
    from deck.assemble import _arrange_pitch, routes_asked
    sl = lambda t, title: {"type": t, "title": title, "label": title, "blocks": [{"kind": "text", "text": "x"}], "claims": [], "requirements": [], "status": "drafted"}
    S = [sl("title", "t"), sl("territory", "A"), sl("territory", "B"), sl("territory", "C"), sl("territory_choice", "pick"), sl("idea", "i")]
    two = routes_asked([{"text": "Deliver 2 creative directions as launch platforms"}])
    shown = lambda out: [x["title"] for x in out[:[x["type"] for x in out].index("appendix")]]
    # show the work keeps the recommendation slide in the story beside the routes asked for
    pick = ["pick"] if spec.SHOW_WORK else []
    assert two == 2 and shown(_arrange_pitch(S, routes=two)) == ["t", *pick, "A", "B", "i"]
    assert shown(_arrange_pitch(S)) == ["t", *pick, "i"]


def test_figures_in_copy_must_come_from_the_inputs():
    i = _inp()
    i.brief["background"] = {"value": "Nearly 650,000 people in Ireland live with a disability.", "mark": "", "kind": "client"}
    ok = _sl(type="execution", title="Print", blocks=[{"kind": "copy", "lines": ["Nearly 650,000 people."], "answer": "x", "basis": "creative"}])
    bad = _sl(type="execution", title="Print", blocks=[{"kind": "copy", "lines": ["Nearly 900,000 people."], "answer": "x", "basis": "creative"}])
    run = lambda sl: {(f["check"], f["level"]) for f in validate.run(_deck(sl), i)}
    assert ("copy_number", "warn") not in run(ok) and ("copy_number", "warn") in run(bad)


def test_invented_numbers_fail_but_uncited_ones_only_warn():
    i = _inp()
    i.brief["background"] = {"value": "A 30-second TV ad and 2x15s cut-downs.", "mark": "", "kind": "client"}
    s = _sl(blocks=[{"kind": "text", "text": "One 30-second ad"}, {"kind": "text", "text": "Reach 45% of adults"}])
    found = {(f["check"], f["level"]) for f in validate.run(_deck(s), i)}
    assert ("numbers_uncited", "warn") in found and ("numbers_trace", "error") in found


def test_message_line_matches_through_annotations_and_speaker_labels():
    d = _deck(_sl(type="execution", title="Radio", blocks=[{"kind": "copy", "lines": ["You've wanted one for three years."], "answer": "x", "basis": "creative"}]))
    d["requirements"] = {"R1": {"id": "R1", "kind": "message", "text": "m", "ref": "x"}}
    d["messages"] = [{"req": "R1", "line": "DECLAN (sensible voice): You've wanted one for three years. (E1, radio MVO)"}]
    assert not [f for f in validate.run(d, _inp()) if f["check"] == "message_carried"]


def test_pitch_presents_the_executions_that_carry_the_messages():
    from deck.assemble import _arrange_pitch
    ex = lambda title, line: {"type": "execution", "title": title, "label": title, "blocks": [{"kind": "text", "text": "Role: x"}, {"kind": "copy", "lines": [line], "answer": "y"}], "claims": [], "requirements": [], "status": "drafted"}
    S = [{"type": "title", "title": "t", "label": "t", "blocks": [], "claims": [], "requirements": [], "status": "drafted"},
         ex("A", "Nothing mandated in here."), ex("B", "Free, day or night, any time."), ex("C", "Nothing mandated here either."),
         ex("D", "Listening, not advising or counselling."), ex("E", "Confidential and anonymous, always.")]
    msgs = [{"req": "R1", "line": "Free, day or night, any time"}, {"req": "R2", "line": "Listening, not advising or counselling"}, {"req": "R3", "line": "Confidential and anonymous, always"}]
    out = _arrange_pitch(S, messages=msgs)
    shown = [x["title"] for x in out[:[x["type"] for x in out].index("appendix")] if x["type"] == "execution"]
    assert shown == ["B", "D", "E"]


def test_copy_edits_apply_by_title_and_field_and_skip_stale_ones():
    from deck.assemble import apply_copy, copy_fields
    sl = _sl(title="Measure it.", blocks=[{"kind": "text", "text": "A long sentence that says rather little."},
                                          {"kind": "bullets", "items": [{"text": "keep"}, {"text": "x", "human": True}]},
                                          {"kind": "table", "rows": [["h1", "h2"], ["a", "b"]]},
                                          {"kind": "copy", "lines": ["ad copy"], "answer": "z"}])
    assert [f for f, _ in copy_fields(sl)] == ["b0", "b1.i0", "b2.r1.c0", "b2.r1.c1"]   # no placeholder, no ad copy, no header
    d = _deck(sl)
    n = apply_copy(d, [{"slide": "Measure it.", "field": "b0", "text": "A sentence that says little."}, {"slide": "Measure it.", "field": "b2.r1.c1", "text": "B"},
                       {"slide": "Gone", "field": "b0", "text": "x"}, {"slide": "Measure it.", "field": "b3", "text": "no"}])
    # a tightening of the same point (finish also refuses an edit whose words are not the field's: the field moved since the edit was written)
    assert n == 2 and sl["blocks"][0]["text"] == "A sentence that says little." and sl["blocks"][2]["rows"][1][1] == "B" and sl["blocks"][3]["lines"] == ["ad copy"]
    if spec.FINISH:
        assert apply_copy(d, [{"slide": "Measure it.", "field": "b0", "text": "Budgets, dates and owners differ."}]) == 0   # another point: stale, skipped


def test_brief_rules_are_checked_across_the_deck_not_answered_by_a_slide():
    d = _deck(_sl(blocks=[{"kind": "text", "text": "We are the Netflix of indie film.", "basis": "creative"}]))
    d["requirements"] = {"m9": {"id": "m9", "kind": "rule", "text": "Avoid 'the Netflix of X' framing", "ref": "brief:mandatories"}}
    found = checks(d)
    assert ("rule_broken", "error") in found and ("requirement_map", "error") not in found


def test_a_mandatory_banned_phrase_is_on_no_slide_even_quoted():
    """UAT 2026-12-10: a tender's 'Avoid the phrase 'zero waste'' arrived as a mandatory, and the guardrails slide and the requirements
    table printed it; the check read rules only and skipped both slides. Now scrub_banned rewrites a quoted mention, and any left is an error."""
    from deck import assemble
    guard = _sl(type="guardrails", title="What the work must never do", requirements=["r6"],
                blocks=[{"kind": "bullets", "items": [{"text": "avoid the phrase 'zero waste' in all material", "refs": ["prompt:6"]}]}],
                notes="[prompt:6] prompt: avoid the phrase 'zero waste' in all material.")
    trace = _sl(type="requirement_trace", title="Your requirements", blocks=[{"kind": "table", "rows": [["avoid the phrase 'zero waste' in all material", "1"]]}])
    d = {"meta": {}, "order": ["s01", "s02"], "slides": {"s01": guard, "s02": trace},
         "requirements": {"r6": {"id": "r6", "kind": "mandatory", "text": "Avoid the phrase 'zero waste' in all material", "ref": "prompt:6"}}}
    assert assemble.brief_banned(d) == ["zero waste"]
    assert ("rule_broken", "error") in checks(d)   # before the scrub: the guardrails and the trace no longer pass for quoting it
    assert assemble.scrub_banned(d) == ["s01", "s02"]
    import json
    assert "zero waste" not in json.dumps(d["slides"]).lower()
    assert guard["blocks"][0]["items"][0]["text"] == "avoid the banned phrase in all material"
    assert ("rule_broken", "error") not in checks(d)
    own = _sl(blocks=[{"kind": "text", "text": "Towards zero waste homes.", "basis": "creative"}])   # the deck's own words: an error, never reworded
    d2 = {"meta": {}, "order": ["s01"], "slides": {"s01": own}, "requirements": d["requirements"]}
    assert assemble.scrub_banned(d2) == [] and ("rule_broken", "error") in checks(d2)
    keep = {"r1": {"id": "r1", "kind": "mandatory", "text": "Use the line 'Every drop counts' on every execution"}}
    assert assemble.brief_banned({"requirements": keep}) == []   # a phrase the brief asks for is not banned


def test_thousands_of_a_cited_figure_are_licensed():
    i = _inp()
    i.docs["deck"] = {"name": "d", "text": "GMV 0.788 ($M)", "chars": 14}
    s = _sl(blocks=[{"kind": "table", "rows": [["Y", "GMV"], ["Y2", "$788K"]], "refs": ["doc:deck#p1"]}])
    assert ("numbers_trace", "error") not in {(f["check"], f["level"]) for f in validate.run(_deck(s), i)}


def test_objective_quant_by_date_needs_a_real_month_quarter_or_year():
    """'by marketing', 'by deciding' and 'by Mayor' are not dates; 'by May', 'by Q3 2027' and 'by 2027' are."""
    from deck.validate import _FROM_TO
    for t in ("Grow awareness by marketing across 3 channels", "Reach people by deciding on 5 things", "Led by Mayor Smith on 3 sites"):
        assert not _FROM_TO.search(t), t
    for t in ("Reach 5,000 homes by May", "Reach 5,000 homes by Q3 2027", "Reach 5,000 homes by 2027", "Reach 5,000 homes by end of September 2027"):
        assert _FROM_TO.search(t), t


# ---------------------------------------------------------------- picture checks (deck-frames-in)

def _pic_deck(status="made", rights="generated", asset="img_aaaaaaaaaaaa", assets="ok", guard=None, approval=None, prompt=None, subject=None, brief=None):
    im = {"kind": "frame", "status": status, "aspect": "16:9", "asset": asset, "alt": "A kettle."}
    if approval is not None:
        im["approval"] = approval
    if prompt:
        im["prompt"] = prompt
    if subject:
        im["subject"] = subject
    d = _deck(_sl(type="territory", section="Creative", slots={"frame_1": {"kind": "image", "image": im}}))
    d["meta"] = {"built_from": {"territory_run": {"same_brief": brief}}} if brief else {}
    if assets == "ok":
        d["assets"] = {"img_aaaaaaaaaaaa": {"sha256": "a" * 64, "file": "assets/a.png", "mime": "image/png", "width": 9, "height": 9, "rights": rights,
                                            "guard": guard or {"checked": True, "flagged": False}}}
    return d


def _found(deck, audience="review"):
    return {(f["check"], f["level"]) for f in validate.run(deck, _inp(), audience)}


def test_image_unapproved_is_an_error_for_a_client_and_absent_for_a_review():
    assert ("image_unapproved", "error") in _found(_pic_deck(), "client")
    assert not {c for c, _ in _found(_pic_deck(), "review")} & {"image_unapproved"}
    ok = {"asset": "img_aaaaaaaaaaaa", "decision": "approve", "by": "human:ann", "at": "2026-11-17T10:00:00+00:00"}
    assert ("image_unapproved", "error") not in _found(_pic_deck("approved", approval=ok), "client")
    other = {**ok, "asset": "img_bbbbbbbbbbbb"}   # an approval for another picture is not one for this slot
    assert ("image_unapproved", "error") in _found(_pic_deck("approved", approval=other), "client")
    assert ("image_unapproved", "error") in _found(_pic_deck("approved", approval=None), "client")


def test_image_flagged_warns_in_a_review():
    d = _pic_deck("flagged", guard={"checked": True, "flagged": True})
    assert ("image_flagged", "warn") in _found(d)
    assert ("image_flagged", "warn") not in _found(_pic_deck())


def test_image_rights_and_image_missing_are_errors():
    assert ("image_rights", "error") in _found(_pic_deck(rights="reference_only"))
    assert ("image_missing", "error") in _found(_pic_deck(assets="none"))
    assert not {c for c, _ in _found(_pic_deck())} & {"image_rights", "image_missing"}


def test_an_empty_slot_is_not_a_finding():
    d = _pic_deck("empty", asset=None, assets="none")
    d["slides"]["s01"]["slots"]["frame_1"]["image"].pop("asset")
    assert not {c for c, _ in _found(d, "client")} & {"image_unapproved", "image_missing", "image_flagged", "image_rights"}


def test_an_unverified_territory_run_warns():
    assert ("image_rights", "warn") in _found(_pic_deck(brief="unverified"))
    assert ("image_rights", "warn") not in _found(_pic_deck(brief="verified"))


def test_the_imagery_check_reads_an_image_slots_prompt_and_subject():
    d = _pic_deck(prompt="A person on the railway line at dusk")
    assert ("imagery", "error") in _found(d)
    assert ("imagery", "error") in _found(_pic_deck(subject="the railway line at dusk"))
    assert ("imagery", "error") not in _found(_pic_deck(prompt="A kettle on a stove"))


# ---- numbers_uncited: a time, a name's digits and a cover year are not figures; a real unsourced figure still is

def _uncited(deck, inp=None):
    """The numbers_uncited / numbers_trace findings' messages."""
    return [f["message"] for f in validate.run(deck, inp or _inp()) if f["check"] in ("numbers_uncited", "numbers_trace")]


def test_minutes_of_a_time_are_not_uncited_figures():
    i = _inp()
    i.brief["background"] = {"value": "The journey takes 1 hour 05 today, 2 hours 10 before. Also 9:05 am start.", "mark": "", "kind": "client"}
    s = _sl(blocks=[{"kind": "text", "text": "Ashcombe to Mereholm in 1 hour 05 minutes, from 2 hours 10, from 9:05 am"}])
    found = _uncited(_deck(s), i)
    assert not [m for m in found if "'5'" in m or "'10'" in m or "'9'" in m], found
    assert [m for m in found if "'2'" in m]   # the hours figure of a duration is a figure: it still needs a ref


def test_a_genuine_uncited_figure_next_to_a_time_is_still_caught():
    i = _inp()
    i.brief["background"] = {"value": "In 1 hour 05 minutes. 61% of residents do not know the service.", "mark": "", "kind": "client"}
    s = _sl(blocks=[{"kind": "text", "text": "61% of residents, 1 hour 05 minutes"}, {"kind": "text", "text": "Reach 88% of adults"}])
    found = _uncited(_deck(s), i)
    assert any("'61'" in m for m in found) and any("'88'" in m for m in found) and not any("'5'" in m for m in found)
    assert ("numbers_uncited", "warn") in {(f["check"], f["level"]) for f in validate.run(_deck(s), i)}
    assert ("numbers_trace", "error") in {(f["check"], f["level"]) for f in validate.run(_deck(s), i)}   # 88 is in no input


def test_digits_in_the_client_or_project_name_and_a_cover_year_are_not_figures():
    i = _inp()
    cover = _sl(type="title", title="Test client 03: Test project 03 (NX 2027)", blocks=[])
    d = _deck(cover)
    d["meta"] = {"client": "Test client 03", "project": "Test project 03"}
    found = _uncited(d, i)
    assert not any("'3'" in m for m in found) and not any("'2027'" in m for m in found), found
    # the same year on a content slide, and a digit that is not in a name, are still figures
    body = _sl(title="Launch in 2027 with 7 sites", blocks=[])
    d2 = _deck(body)
    d2["meta"] = {"client": "Test client 03", "project": "Test project 03"}
    assert any("'2027'" in m or "'7'" in m for m in _uncited(d2, i))


def test_a_brief_instruction_to_the_agency_is_kept_in_the_notes_never_on_the_guardrails_slide():
    """UAT G6 106: the tender's guardrails slide printed 'Avoid the phrase 'zero waste' in all material'. A banned phrase or the
    presentation's own form is the brief's instruction to the agency: a rule for the whole deck, in the notes; the work's own
    mandatories stay on the slide."""
    from types import SimpleNamespace
    from deck import assemble
    reqs = [{"id": "R5", "kind": "mandatory", "text": "Avoid the phrase 'zero waste' in all material", "ref": "prompt:6"},
            {"id": "R6", "kind": "mandatory", "text": "Presentation must not exceed 20 slides", "ref": "prompt:7"},
            {"id": "R7", "kind": "mandatory", "text": "Every execution carries the council crest", "ref": "prompt:8"}]
    assert [assemble.is_work_rule(r) for r in reqs] == [True, True, False]
    assert assemble.as_work_rule(reqs[0])["kind"] == "rule" and assemble.as_work_rule(reqs[0])["given_kind"] == "mandatory"
    assert assemble.as_work_rule(reqs[2]) is reqs[2]
    sl = assemble._guardrails(SimpleNamespace(findings={}), {"a": {"requirements": reqs}})
    shown = [i["text"] for b in sl["blocks"] for i in b.get("items") or []]
    assert shown == ["Every execution carries the council crest"]
    assert "zero waste" in sl["notes"] and "exceed 20 slides" in sl["notes"]


def test_a_figure_the_person_stated_in_the_prompt_is_cited_to_the_prompt_never_no_source():
    """UAT G6 110: the tender idea slide's 'reports progress against the council's 8% target throughout the 12 months' cited nothing, so
    the Booth said 'no source' though the prompt states both. The line now cites the prompt sentence that states them; a figure the
    prompt does not state as written (40% of homes, 8 bins) is left uncited and its check stands."""
    from deck import assemble
    i = _inp()
    i.prompt_text = "Invitation to tender for a recycling campaign. Raise household recycling by 8% in 12 months. Reach adults."
    line = {"kind": "text", "text": "It reports progress against the council's 8% target throughout the 12 months.", "aside": "why"}
    other = {"kind": "text", "text": "It reaches 40% of homes."}
    bins = {"kind": "bullets", "items": [{"text": "Put 8 bins in every street."}]}
    d = _deck(_sl(type="idea", blocks=[line, other, bins]))
    assert ("numbers_trace", "error") in {(f["check"], f["level"]) for f in validate.run(d, i)}
    assert assemble.cite_stated_figures(d, i) == ["s01"]
    assert line["refs"] == ["prompt:2"] and "basis" not in line
    assert "refs" not in other and "refs" not in bins["items"][0]   # 40% and '8 bins' are not the prompt's figures as written
    found = {(f["check"], f["level"], f["message"][:12]) for f in validate.run(d, i) if f["check"].startswith("numbers")}
    assert not any("'8'" in m or "'12'" in m for _, _, m in found)


def test_rt2_a_placeholder_name_is_no_name_and_an_empty_block_is_said_plainly():
    """RT2: the PDF title read 'UAT … Lumen Water: [Project]', and the working notes said 'empty text block (dropped at render)'."""
    from deck import spec as _spec
    assert _spec.client_and("Lumen Water", "[Project]") == "Lumen Water" and _spec.client_and("[Client]", "First Light") == "First Light"
    src = (Path(__file__).parent.parent / "validate.py").read_text()
    assert "dropped at render" not in src and "block, left off the slide" in src
