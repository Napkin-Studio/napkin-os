"""Pitch-ready and evidence fixes (spec.PITCH_READY, deck/pitch_ready.py), held in code.

Blind judging of decks built from three real client briefs (20 Nov 2026): evidence 3-5/10 (nothing beyond the brief), take-to-pitch 3-6/10
(a placeholder cover, a DRAFT banner on every slide, empty picture frames, internal reference codes on client slides). So: the evidence
track's sourced figures on the insight, audience and proposition slides with a source tag; "to confirm" only beside an unverified figure;
uncited market claims softened; a real cover; a quiet footer draft tag with the list in the notes and an appendix slide; picture subjects
from the chosen territory; every internal code scrubbed, and code_leak an error in validate and in the rendered-slide QA.

Offline: no model, no LibreOffice. Every brand, brief, finding and URL is invented. The suite runs with DECK_PITCH_READY=0 (conftest), so
each test turns it on."""
from __future__ import annotations

import json
from pathlib import Path

import pytest
from pptx import Presentation

from deck import assemble, imagegen, inputs, pitch_ready as PR, profiles, qa_render, render_pptx, spec, stages, validate

HERE = Path(__file__).parent
TYPES = HERE / "fixtures" / "types" / "agency_pitch"
FILES = {"a": "a_requirements.json", "b": "b_storyline.json", "c": "c_territories.json", "d": "d_idea.json"}
EVIDENCE = {"version": 1, "market": "Ireland", "category": "public_sector", "local": 2, "short_of_local": True, "findings": [
    {"claim": "Households in Ireland used 128 litres a day per person in 2023.", "short": "Irish homes used 128 litres a person a day",
     "figure": "128 litres", "value": 128, "unit": "litres a day", "metric": "daily use", "market": "Ireland", "local": True, "year": "2023",
     "source": "Statistics Office (Water Survey 2023)", "source_kind": "statistics office", "url": "https://stats.example.ie/water",
     "supports": "insight"},
    {"claim": "Only 31% of adults could say what their household uses in a week.", "short": "31% of adults know their weekly household use",
     "figure": "31%", "value": 31, "unit": "percent", "market": "Ireland", "local": True, "year": "2024", "source": "Utility Regulator",
     "source_kind": "regulator", "url": "https://regulator.example.ie/r", "supports": "audience"},
    {"claim": "Neighbour comparison letters cut household use by 5.6%.", "figure": "5.6%", "value": 5.6, "unit": "percent",
     "market": "US figure", "local": False, "year": "2019", "source": "Example Journal", "url": "https://journal.example.org/a",
     "supports": "proposition"},
    {"claim": "No URL, never read.", "market": "Ireland"}]}


@pytest.fixture
def on(monkeypatch):
    monkeypatch.setattr(spec, "PITCH_READY", True)


def _st() -> dict:
    return {k: json.loads((TYPES / f).read_text()) for k, f in FILES.items()}


def _inp(tmp_path=None, evidence=True):
    inp = inputs.load(None, prompt_text=(TYPES / "prompt.txt").read_text().strip())
    if evidence and tmp_path is not None:
        p = tmp_path / "evidence.json"
        p.write_text(json.dumps(EVIDENCE))
        f, s = PR.load_evidence(p)
        inp.facts.update(f)
        inp.sources.update(s)
    return inp


def _deck(inp, client="Lumen Water", project="Water saving", st=None):
    return assemble.build(inp, st or _st(), client=client, project=project, profile=profiles.load("agency_pitch"))


def _pres(d) -> list:
    return [d["slides"][x] for x in validate.presented(d)]


# ------------------------------------------------------------------------------------------------ evidence

def test_evidence_is_read_as_cited_facts_with_their_sources(tmp_path):
    inp = _inp(tmp_path)
    assert sorted(k for k in inp.facts if k.startswith("f_ev")) == ["f_ev1", "f_ev2", "f_ev3"]   # the finding with no URL is not read
    f1 = inp.facts["f_ev1"]
    assert f1["origin"] == "evidence" and f1["confidence"] == "high" and f1["as_of"] == "2023" and f1["market"] == "Ireland"
    assert inp.facts["f_ev3"]["confidence"] == "medium" and not inp.facts["f_ev3"]["local"]
    assert inp.sources["src_ev1"]["uri"] == "https://stats.example.ie/water"
    assert not inp.has_research()   # a prompt-only run with evidence is still built from a prompt: its tier and sketch rule stand
    assert PR.source_tag(f1) == "Statistics Office, 2023, Ireland" and PR.source_tag(inp.facts["f_ev3"]) == "Example Journal, 2019, US"


def test_the_argument_slides_carry_sourced_figures_with_a_source_tag(tmp_path, on):
    inp = _inp(tmp_path)
    d = _deck(inp)
    key = lambda f: (f["check"], f["slide"], f["message"])  # noqa: E731
    before = {key(f) for f in validate.run(d, inp)}
    got = PR.attach_evidence(d, inp)
    by = {d["slides"][g["slide"]]["type"]: g["refs"] for g in got}
    assert set(by) >= {"insight", "proposition"} and all(1 <= len(v) <= PR.EVIDENCE_PER_SLIDE for v in by.values())
    assert by["insight"][0] == "f_ev1" and by["proposition"][0] == "f_ev3"   # by what each finding supports
    ins = next(s for s in _pres(d) if s["type"] == "insight")
    line = next(b for b in ins["blocks"] if b.get("evidence"))
    assert line["basis"] == "sourced" and line["refs"] == ["f_ev1"] and line["text"].endswith("(Statistics Office, 2023, Ireland)")
    assert any(c["refs"] == ["f_ev1"] for c in ins["claims"])
    src = next(s for s in d["slides"].values() if s["type"] == "appendix_sources")
    assert "https://stats.example.ie/water" in json.dumps(src["blocks"]) and ins["footnotes"]
    new = [f for f in validate.run(d, inp) if key(f) not in before]   # the figures and their tags add no finding of these kinds
    assert not [f for f in new if f["check"] in ("numbers_trace", "numbers_uncited", "source_required", "bare_claim", "repeated_line", "code_leak")]


def test_a_full_slide_takes_the_short_form_and_never_goes_without(tmp_path, on):
    f = _inp(tmp_path).facts["f_ev1"]
    assert len(PR.evidence_line(f, tight=True, cap=5).split()) <= 5 + len(PR.source_tag(f).split())
    assert "128" in PR.evidence_line(f, tight=True, cap=5)


def test_to_confirm_stays_only_beside_an_unverified_figure(tmp_path, on):
    inp = _inp(tmp_path)
    d = _deck(inp)
    ins = next(s for s in _pres(d) if s["type"] == "insight")
    ins["blocks"] += [{"kind": "small", "text": "People use 128 litres a day (to confirm).", "refs": ["prompt:1"]},
                      {"kind": "small", "text": "Leaks waste 9,999 litres a year (to confirm).", "refs": ["prompt:1"]}]
    assert PR.clear_confirmed(d, inp) == 1
    assert ins["blocks"][-2]["text"] == "People use 128 litres a day." and "f_ev1" in ins["blocks"][-2]["refs"]
    assert ins["blocks"][-1]["text"].endswith("(to confirm).")   # nothing verifies it: honesty stays


def test_uncited_market_claims_are_softened_and_bare_claims_agree(tmp_path, on):
    inp = _inp(tmp_path, evidence=False)
    d = _deck(inp)
    ins = next(s for s in _pres(d) if s["type"] == "insight")
    ins["blocks"].append({"kind": "text", "text": "Most households say they already save water."})
    ins["claims"] += [{"text": "Most households say they already save water."}, {"text": "Proposal: a monthly household count."}]
    PR.soften_uncited(d)
    assert ins["blocks"][-1]["text"] == PR.SOFT_PREFIX + "Most households say they already save water." and ins["blocks"][-1]["basis"] == "opinion"
    assert [c["basis"] for c in ins["claims"][-2:]] == ["opinion", "proposal"]
    sid = next(x for x in d["order"] if d["slides"][x] is ins)
    assert not [f for f in validate.run(d, inp) if f["check"] == "bare_claim" and f["slide"] == sid]


# ------------------------------------------------------------------------------------------------ internal codes

@pytest.mark.parametrize("raw,want", [
    ("It frames the chosen insight (brief:insight via ic_feeling) as one picture (prompt:29, prompt:9).",
     "It frames the chosen insight as one picture."),
    ("The copy means more reading than prompt:32 wants.", "The copy means more reading than the brief wants."),
    ("It answers the chosen insight (IC1) directly, as candidate C2 asked.", "It answers the chosen insight directly, as an option asked."),
    ("Rests on the brief's audience [req:R4, T1].", "Rests on the brief's audience."),
    ("See https://example.org/a_b_c for more.", "See https://example.org/a_b_c for more."),
])
def test_codes_come_off_a_shown_text(raw, want):
    assert PR.scrub_codes(raw) == want
    assert PR.has_code(PR.scrub_codes(raw)) is None


def test_no_code_reaches_a_slide_and_one_left_is_an_error(tmp_path, on):
    inp = _inp(tmp_path, evidence=False)
    d = _deck(inp)
    terr = next(s for s in d["slides"].values() if s["type"] in ("territory", "territory_choice"))   # the ten-slide target holds the territory slides in the reserve
    terr["blocks"].append({"kind": "bullets", "items": [{"text": "Fits the insight (brief:insight, prompt:2) and T1."}, "Plain line (req:R4)."]})
    terr["notes"] = "Rests on prompt:2."
    assert PR.scrub_deck(d) >= 2
    assert not PR.code_findings(d) and "prompt:2" in terr["notes"]   # the notes keep the codes for the agency
    terr["blocks"].append({"kind": "text", "text": "Left over: ic_behaviour."})
    assert [f["check"] for f in validate.run(d, inp) if f["level"] == "error" and f["check"] == "code_leak"] == ["code_leak"]


def test_the_rendered_slide_qa_fails_on_a_code(on):
    out = []
    qa_render._scan_codes("The brief says so (prompt:43).", out)
    qa_render._scan_codes("Nothing internal here.", out)
    assert [f["check"] for f in out] == ["code_leak"] and out[0]["level"] == "error"


# ------------------------------------------------------------------------------------------------ the cover and the draft tag

def test_a_placeholder_cover_takes_the_brief_names_and_the_month(tmp_path, on):
    inp = _inp(tmp_path, evidence=False)
    d = _deck(inp, client="Brief 2", project="Brief 2")
    rec = PR.cover(d, _st(), "Brief 2", "Brief 2", "[Agency]", brief_meta={"client": "Brief 2", "project": None},
                   names={"client": "Lumen Water", "project": "Every Drop"})
    cov = d["slides"][d["order"][0]]
    assert cov["title"] == "Lumen Water: Every Drop" and rec["from"] == "brief"
    assert cov["blocks"] == [] and cov["status"] == "drafted"   # no placeholder line on the cover; the to-do is in the notes
    assert "who presents, and the date" in cov["notes"] and "picture" in cov["slots"]
    assert d["meta"]["cover_kicker"] == PR.month_year(d) and render_pptx._kicker(d["meta"]) == PR.month_year(d)


def test_with_no_names_the_cover_is_the_campaign_and_an_agency_is_named(tmp_path, on):
    inp = _inp(tmp_path, evidence=False)
    d = _deck(inp, client="[Client]", project="Response deck")
    PR.cover(d, _st(), "[Client]", "Response deck", "Fieldhouse")
    cov = d["slides"][d["order"][0]]
    assert cov["title"] == "The Tap Tells" and cov["blocks"][0]["text"] == "A response from Fieldhouse"
    assert d["meta"]["cover_kicker"].startswith("Fieldhouse · ")
    assert PR.is_placeholder_name("Brief 3") and PR.is_placeholder_name("[Agency]") and not PR.is_placeholder_name("Lumen Water")


def test_a_job_id_client_label_still_reads_as_a_pitch_cover(tmp_path, on):
    inp = _inp(tmp_path, evidence=False)
    d = _deck(inp, client="Brief 1", project="Brief 1")
    PR.cover(d, _st(), "Brief 1", "Brief 1", "[Agency]")
    cov = d["slides"][d["order"][0]]
    assert cov["title"] == "The Tap Tells"   # the campaign is the title; the job label is never doubled into it
    assert d["meta"]["cover_kicker"] == f"Brief 1 · {PR.month_year(d)}"   # and the client label still reads on the cover
    d2 = _deck(inp, client="Project X", project="Project X Pitch")
    PR.cover(d2, _st(), "Project X", "Project X Pitch", "Fieldhouse")
    assert d2["slides"][d2["order"][0]]["title"] == "The Tap Tells" and d2["meta"]["cover_kicker"].startswith("Fieldhouse · Project X · ")
    assert PR.is_job_label("Brief 1") and PR.is_job_label("Project X") and PR.is_job_label("Job 4512") and not PR.is_job_label("Project Tidewater")
    assert PR.undouble("Brief 1: Brief 1") == "Brief 1" and PR.undouble("Brief 1 Pitch: Brief 1 pitch") == "Brief 1 Pitch"


def test_a_prompt_sentence_project_is_cut_to_its_subject_and_the_pptx_title_names_it(tmp_path, on):
    """UAT 2026-12-10: a tender's cover, files and pptx title were the raw prompt sentence ('Invitation to tender: Harbour County Council
    seeks an agency for its recycling awareness campaign'), and every other deck's pptx title said 'Client: [Project]'."""
    assert PR.short_project("Harbour County Council seeks an agency for its recycling awareness campaign") == "Recycling awareness campaign"
    assert PR.short_project("[Project]", names_project="recycling awareness campaign") == "Recycling awareness campaign"
    assert PR.short_project("Water saving") == "Water saving" and PR.short_project("[Project]") == ""
    assert PR.short_project("Lumen Water wants to be the first drink people reach for this summer") == ""   # not an ask of an agency: no guess
    assert PR.is_doc_head("Invitation to tender") and not PR.is_doc_head("Harbour County Council")
    inp = _inp(tmp_path, evidence=False)
    d = _deck(inp, client="Invitation to tender", project="Harbour County Council seeks an agency for its recycling awareness campaign")
    PR.cover(d, _st(), "Invitation to tender", "Harbour County Council seeks an agency for its recycling awareness campaign", "[Agency]",
             names={"client": "Harbour County Council", "project": "recycling awareness campaign"})
    assert d["slides"][d["order"][0]]["title"] == "Harbour County Council: Recycling awareness campaign"
    assert (d["meta"]["client"], d["meta"]["project"]) == ("Harbour County Council", "Recycling awareness campaign")
    assert render_pptx.core_title(d) == "Harbour County Council: Recycling awareness campaign"
    d2 = _deck(inp, client="Lumen Water", project="[Project]")
    assert render_pptx.core_title(d2) == d2["slides"][d2["order"][0]]["title"] and "[" not in render_pptx.core_title(d2)
    d2["meta"]["client"] = "<Client>"
    assert "<" not in render_pptx.core_title(d2)


def test_the_draft_is_a_quiet_footer_tag_and_the_list_is_in_the_notes_and_appendix(tmp_path, on):
    inp = _inp(tmp_path, evidence=False)
    st = _st()
    st["d"]["executions"][0]["copy"] = ["Read your own tap."]   # not the campaign line: the said-once rule would take a repeated line off the execution, and this render reads its copy
    d = _deck(inp, st=st)
    PR.apply(d, inp, st, client="Lumen Water", project="Water saving", agency="[Agency]")
    lst = next((d["slides"][x] for x in d["order"] if d["slides"][x].get("role") == "needs_person"), None)
    if spec.RESERVE:   # the ten-slide target: the list is data (meta.needs_you), with no slide at all
        assert lst is None and d["meta"]["needs_you"]
    else:
        assert lst["title"] == PR.NEEDS_PERSON_TITLE and d["order"].index(next(x for x in d["order"] if d["slides"][x] is lst)) > len(validate.presented(d))
    if spec.RESERVE:   # the list is meta.needs_you (the cover's to-do, the held slides); nothing presented is marked needs a person, so no tag is drawn
        assert {x["kind"] for x in d["meta"]["needs_you"]} >= {"cover", "held"} and all(x.get("text") for x in d["meta"]["needs_you"])
        assert PR.draft_tag(d) == ""
        for sid in validate.presented(d)[:1]:
            d["slides"][sid]["status"] = "needs_human"   # a presented slide that needs a person brings the quiet tag
        assert PR.draft_tag(d) == PR.DRAFT_TAG
    else:
        assert "What still needs a person:" in d["slides"][d["order"][0]]["notes"]
        hum = next(s for s in d["slides"].values() if s["type"] == "team")
        assert "Needs a person:" in hum["notes"]
    out = render_pptx.render(d, inp, tmp_path / "d.pptx", findings=[])
    prs = Presentation(str(out if isinstance(out, (str, Path)) else tmp_path / "d.pptx"))
    marks = [(sh.top / 914400, sh.text_frame.text) for sl in prs.slides for sh in sl.shapes if sh.name == "Watermark"]
    assert marks and all(t == PR.DRAFT_TAG and top > 6.5 for top, t in marks)   # in the footer, never a banner at the top
    assert qa_render.DRAFT_MARK.fullmatch(PR.DRAFT_TAG)


# ------------------------------------------------------------------------------------------------ pictures

def test_picture_subjects_come_from_the_chosen_territory_and_pass_the_lint(on):
    terr = {"mood": "Warm and plain: like a note on the fridge.", "thought": "An older man fills a kettle at the kitchen sink on a grey morning.",
            "sketch": "Your tap, your story."}
    idea = PR.territory_subject({"type": "idea", "title": "x", "blocks": []}, terr)
    assert idea == "An older man fills a kettle at the kitchen sink on a grey morning."
    cover = PR.territory_subject({"type": "title", "title": "Lumen Water: Every Drop", "blocks": []},
                                 {"mood": "Clear, factual and calm. The look is built on one number.", "sketch": "One in twenty, Lumen."})
    assert cover.startswith("An everyday scene") and "Mood: clear, factual and calm." in cover
    from visuals import lint
    assert lint.lint_text(idea) is None and lint.lint_text(cover) is None
    assert PR.territory_subject({"type": "idea", "title": "", "blocks": []}, {"thought": "Brightwell's 5 taps."}) == \
        "An everyday scene with taps, in soft natural light."   # a name and a digit never reach a subject


def test_the_cover_idea_and_work_have_picture_slots_of_the_chosen_territory(tmp_path, on):
    inp = _inp(tmp_path, evidence=False)
    d = _deck(inp)
    st = _st()
    from deck import images
    images.add_empty_slots(d, "creative_cover")
    kinds = {d["slides"][c["sid"]]["type"] for c in imagegen.candidate_slots(d, st["c"]["territories"])}
    assert {"title", "idea", "execution"} <= kinds
    assert PR.chosen_territory(st["c"]["territories"], d)["id"] == "t1"


def test_the_intake_keeps_only_names_the_inputs_state():
    parts = [{"names": {"client": "Lumen Water", "project": "Project Riverbend"}}, {"names": {"project": "Every Drop"}}]
    assert stages.cover_names(parts, "Lumen Water asks for a campaign. Every Drop is its name.") == {"client": "Lumen Water", "project": "Every Drop"}


# ------------------------------------------------------------------------------------------------ package 3: supply wording and the Draft tag

def test_supply_wording_comes_off_the_slide_and_the_figure_goes_on_needs_you(tmp_path, on):
    """A blind judge read '(client to supply the figure)' as a working draft. The bracket (and '(to confirm)' beside a figure nothing
    verifies) comes off every shown text; the sentence keeps its number and its refs; the figure is on meta.needs_you to check."""
    inp = _inp(tmp_path, evidence=False)
    d = _deck(inp)
    ins = next(s for s in _pres(d) if s["type"] == "insight")
    sid = next(x for x in validate.presented(d) if d["slides"][x] is ins)
    ins["blocks"] += [{"kind": "small", "text": "Lumen pays 94% of claims within five days (client to supply the figure).", "refs": ["prompt:1"]},
                      {"kind": "bullets", "items": [{"text": "Leaks waste 9,999 litres a year, to confirm.", "refs": ["prompt:1"]}]}]
    PR.apply(d, inp, _st(), client="Lumen Water", project="Water saving", agency="Fieldhouse")
    assert ins["blocks"][-2]["text"] == "Lumen pays 94% of claims within five days." and ins["blocks"][-2]["refs"] == ["prompt:1"]
    assert ins["blocks"][-1]["items"][0]["text"] == "Leaks waste 9,999 litres a year."
    shown = " ".join(str(t) for s in _pres(d) for t, _ in validate._texts(s, internal=False, human=False))
    assert not PR._SUPPLY_WORDS_RE.search(shown)
    figs = [x for x in d["meta"]["needs_you"] if x["kind"] == "figure_check"]
    assert any("94%" in x["text"] and "client to supply the figure" in x["text"] and x["slide"] == sid for x in figs)
    assert any("9,999" in x["text"] for x in figs)
    assert PR.strip_supply_text("A daft line (easy to check).") == ("A daft line (easy to check).", [])   # a bracket that waits for no one stays


def test_the_draft_tag_reads_the_presented_story_and_never_reaches_a_clean_or_client_file(tmp_path, on):
    """The Draft tag counts only presented slides that need a person, and only the review render draws it: never a clean export, never a
    client file (a blind judge marked 'Draft' in every footer down)."""
    import re as _re

    from deck import render_web
    inp = _inp(tmp_path, evidence=False)
    st = _st()
    st["d"]["executions"][0]["copy"] = ["Read your own tap."]   # not the campaign line: the said-once rule would take a repeated line off the execution, and this render reads its copy
    d = _deck(inp, st=st)
    pres = validate.presented(d)
    for sid in d["order"]:
        d["slides"][sid]["status"] = "drafted" if sid in pres else d["slides"][sid]["status"]
        for b in d["slides"][sid]["blocks"]:
            b.pop("human", None) if sid in pres else None
    behind = [x for x in d["order"] if x not in pres]
    assert behind
    d["slides"][behind[0]]["status"] = "needs_human"
    assert PR.draft_tag(d) == ""   # a slide behind the story needs a person: the deck shown does not
    d["slides"][pres[3]]["status"] = "needs_human"
    assert PR.draft_tag(d) == PR.DRAFT_TAG and PR.draft_tag(d, clean=True) == ""
    marks = lambda p: [sh for sl in Presentation(str(p)).slides for sh in sl.shapes if sh.name == "Watermark"]   # noqa: E731
    render_pptx.render(d, inp, tmp_path / "review.pptx", findings=[])
    assert marks(tmp_path / "review.pptx")
    render_pptx.render(d, inp, tmp_path / "clean.pptx", findings=[], clean=True)
    assert not marks(tmp_path / "clean.pptx")
    assert "draft-tag" in render_web.render(d, inp, tmp_path / "r.html", []).read_text()
    assert not _re.search(r'class="src draft-tag"', render_web.render(d, inp, tmp_path / "c.html", [], clean=True).read_text())
    d["meta"]["audience"] = "client"
    assert PR.draft_tag(d) == ""
    render_pptx.render(d, inp, tmp_path / "client.pptx", findings=[])
    assert not marks(tmp_path / "client.pptx")
