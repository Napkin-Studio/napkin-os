"""deck-carry fixes (owner, 2026-12-10: "fix the weak spots"; "I want the user to get a really good deck"), from the live all-features
build of the Lumen Water pitch: the research's answers and open questions reach the presented deck, the insight contest is fair to
Ideation, the Brand Clan voice holds the copy on every path, the idea slide carries the campaign line, the insight shows its figure, the
proposition's From is today, the graphic pick is offered only what a layout draws, a repair round draws the cover logo, and the lean word
count reads the slide as drawn. No model is called: every call is stubbed or none is made. The brief and the research are invented."""
from __future__ import annotations

import json
from pathlib import Path

from deck import assemble, designed, finish, inputs, run_deck, sourced, spec, stages, validate
from deck.refs import Resolver

VOICE = {"tone": "Warm and plain.", "rules": [
    {"id": "v1", "kind": "do", "text": "Speak to one household: 'your home', never 'consumers'."},
    {"id": "v2", "kind": "do", "text": "Use real litres and minutes, not abstract percentages, in ad lines."},
    {"id": "v3", "kind": "dont", "text": "Never guilt or shame: no 'wasting'."},
    {"id": "v4", "kind": "dont", "text": "Don't say 'every drop counts'."}]}


def _inp():
    inp = inputs.load(None, None, None, [], prompt_text="A pitch for Lumen Water.")
    inp.brief["desired_response"] = {"value": {"think": "I use more water than I thought.", "do": "Take a shorter shower this week."},
                                     "kind": "brief-maker", "mark": "", "fact_refs": []}
    inp.brief["objection"] = {"value": "My bit makes no difference; the leaks are the real waste.", "kind": "brief-maker", "mark": "", "fact_refs": []}
    inp.facts["f_GUESS"] = {"id": "f_GUESS", "key": "household.awareness.underestimate", "value": 0.68, "unit": "proportion"}
    inp.facts["f_PILOT"] = {"id": "f_PILOT", "key": "trial.feedback.use_cut", "value": 0.05, "unit": "proportion"}
    return inp


RESEARCH = {"asks": {"ask_age": {"question": "Do adults know their use?", "in_report": True, "status": "answered",
                                 "answer": [{"text": "Mostly not: 68% guessed less than half.", "cites": ["f_GUESS"]}]}},
            "report": {"confirm": [{"label": "the region the campaign covers", "why": "Inferred."}],
                       "not_researched": [{"lens": "competitor_set", "market": "IE", "reason": "No budget."}]}}


# ── 1. the research's answers and open questions ────────────────────────────────────────────────────────────────────────────────────
def test_1_a_claim_on_a_fact_a_research_answer_rests_on_cites_the_answer_too():
    inp = _inp()
    inputs.apply_research_notes(inp, "research-1", RESEARCH)
    b = {"insight": {"evidence": [{"text": "68% guessed less than half their real use.", "refs": ["f_GUESS"]},
                                  {"text": "The pilot cut use by 5%.", "refs": ["f_PILOT"]}]}}
    got = assemble.cite_answers(b, inp)
    assert got["insight"]["evidence"][0]["refs"] == ["f_GUESS", "fi_ask_ask_age"], "the answer joins its pin; the pin stays"
    assert got["insight"]["evidence"][1]["refs"] == ["f_PILOT"], "no answer rests on this pin: unchanged"
    assert b["insight"]["evidence"][0]["refs"] == ["f_GUESS"], "a copy: the recorded stage is untouched"
    assert assemble.cite_answers(b, _inp()) is b, "no research answers: nothing changes"
    key, label, _ = Resolver(inp, []).source_key("fi_ask_ask_age")
    assert key == "research_answers" and "answers to the questions asked" in label and "research-1" in label and "None" not in label


def test_1_the_research_open_questions_lead_the_close_and_the_rest_are_in_its_notes():
    inp = _inp()
    inputs.apply_research_notes(inp, "research-1", RESEARCH)
    assert assemble.research_asks(inp, "confirm") == ["Can you confirm the region the campaign covers?"]
    assert assemble.research_asks(inp, "not_researched") == ["What do you know about competitor set in IE?"]
    close = assemble._slide("next_step", "What we would like to agree today", finish.close_blocks("Every drop has a story.", None, False))
    story = [assemble._slide("title", "Lumen", []), close]
    qs = finish.client_asks(assemble.research_asks(inp, "confirm"), [], None, assemble.research_asks(inp, "not_researched"))
    assert qs == ["Can you confirm the region the campaign covers?", finish.DECISION_ASK, "What do you know about competitor set in IE?"]
    assert assemble.fold_asks(story, qs, None)
    rows = [i["text"] for i in close["blocks"][1]["items"]]
    assert rows == ["Can you confirm the region the campaign covers?", finish.DECISION_ASK], "the generic next step gives way to real asks"
    assert "Also to ask:\n- What do you know about competitor set in IE?" in close["notes"]


def test_1_the_map_fill_and_storyline_prompts_stand_on_the_answers():
    for name in ("m_map_fill.md", "b_storyline.md"):
        text = (stages.PROMPTS / name).read_text()
        assert "fi_ask_" in text and "stand on" in text, name


# ── 2. a fair insight contest ───────────────────────────────────────────────────────────────────────────────────────────────────────
def _cands():
    return [{"id": "c1", "observation": "People care about water in the abstract.", "tension": "They care, yet never link it to the tap.",
             "implication": "So show each home its water.", "refs": ["brief:insight"], "from": "brief"},
            {"id": "c2", "observation": "Nobody can see the water they use, so nobody thinks their own use is the problem.",
             "tension": "Water matters, yet its use stays invisible.", "implication": "So seeing comes first.", "refs": ["f_GUESS", "f_PILOT"],
             "from": "ideation"}]


def test_2_an_ideation_insight_a_person_chose_is_preferred_when_as_well_evidenced():
    inp = _inp()
    inp.ideation = {"routes": ["Your Water"], "insights": [{"text": "Nobody can see the water they use, so nobody thinks their own use is the problem.",
                                                            "refs": ["f_GUESS"], "chosen_upstream": True}]}
    c1, c2 = _cands()
    assert assemble.upstream_pick([c1, c2], inp) == "c2", "passing, chosen upstream and better evidenced than the judge's first"
    assert assemble.upstream_pick([c2, c1], inp) == "c2"
    thin = {**c2, "refs": []}
    assert assemble.upstream_pick([{**c1, "refs": ["f_GUESS"]}, thin], inp) is None, "less evidence than the judge's first: the judge stands"
    inp.ideation["insights"][0].pop("chosen_upstream")
    assert assemble.upstream_pick([c1, c2], inp) is None, "nobody chose it upstream: the judge's order stands"


def test_2_the_slide_follows_the_upstream_pick_and_says_its_own_title():
    inp = _inp()
    inp.ideation = {"insights": [{"text": _cands()[1]["observation"], "refs": ["f_GUESS"], "behind_routes": ["Your Water"]}]}
    b = {"sourced": True, "insight_candidates": _cands(), "insight": {"chosen_candidate_id": "c1", "title": "The writer's title for c1.", "evidence": []}}
    tests = {k: {"answer": "no" if k == "generic" else "yes", "reason": ""} for k in ("generic", "human_tension", "specific", "follows")}
    judge = {"verdicts": [{"id": "c1", "tests": tests, "paraphrase": "p"}, {"id": "c2", "tests": tests, "paraphrase": "p"}], "order": ["c1", "c2"]}
    slide, rec, _ = assemble._insight(b, judge, inp)
    assert rec["chosen"] == "c2" and "Ideation insight a person chose" in rec["chosen_by"]
    assert slide["title"] == _cands()[1]["observation"], "the chosen insight's own words, not the title written for c1"
    assert "It comes from the Ideation board, behind the route sent." in slide["notes"], "UAT G5 (97): the notes say where the insight came from"


def test_2_the_ideation_material_says_which_insight_a_person_ticked_and_the_map_fill_runs_a_fair_contest():
    inp = _inp()
    doc = {"territories": [{"id": "t1", "name": "Your Water", "evidence": ["in_v"], "theme": "Visible"}],
           "focus": {"insights": [{"id": "in_v", "text": "Nobody can see it.", "evidence": ["f_GUESS"], "ticked": True, "rank": 1, "theme": "Visible"}]}}
    m = inputs.ideation_material(doc, ["t1"], inp)
    assert m["insights"][0]["chosen_upstream"] is True and m["insights"][0]["behind_routes"] == ["Your Water"]
    text = (stages.PROMPTS / "m_map_fill.md").read_text()
    assert "fair contest" in text and "unless a finding plainly contradicts it" not in text


def test_2_a_sourced_storyline_with_an_ideation_candidate_is_judged_and_never_rewritten(monkeypatch, tmp_path):
    calls = []

    def judge(st, profile=None, inp=None):
        calls.append(1)
        return {"verdicts": [], "order": []}, {"usd": 0.01}
    monkeypatch.setattr(stages, "insight_judge", judge)
    monkeypatch.setattr(stages, "storyline", lambda *a, **k: (_ for _ in ()).throw(AssertionError("a sourced storyline is never rewritten")))
    from argparse import Namespace
    a = Namespace(stages=tmp_path, live=True)
    st = {"b": {"sourced": True, "insight_candidates": _cands(), "insight": {"chosen_candidate_id": "c1"}}}
    rep = {"stages": {"b": {"source": "sourced"}}}
    monkeypatch.setattr(run_deck, "_optional", lambda a_, rep_, step, call: {"source": "live", **(call() or {})})
    run_deck._judge_insight(a, _inp(), st, {"stages": ["b"]}, rep)
    assert calls, "the blind judge read the candidates"
    st2 = {"b": {"sourced": True, "insight_candidates": [_cands()[0]], "insight": {"chosen_candidate_id": "c1"}}}
    rep2 = {"stages": {"b": {"source": "sourced"}}}
    run_deck._judge_insight(a, _inp(), st2, {"stages": ["b"]}, rep2)
    assert rep2["stages"]["insight_judge"]["source"].startswith("skipped"), "no Ideation candidate: no contest, no call"


# ── 3. the brand voice holds the copy on every path ─────────────────────────────────────────────────────────────────────────────────
def test_3_the_voice_rules_code_can_test():
    vc = inputs.voice_checks(VOICE)
    assert {c.get("phrase") or c["kind"] for c in vc} == {"consumers", "percent", "wasting", "every drop counts"}, "'your home' is a do, never banned"
    assert inputs.breaks_voice("A weekly note cut use by 5% in our pilot.", vc) == VOICE["rules"][1]["text"]
    assert inputs.breaks_voice("Stop wasting water.", vc) and inputs.breaks_voice("Every drop counts.", vc)
    assert inputs.breaks_voice("This week your home used 1,204 litres.", vc) is None
    assert inputs.voice_checks(None) == [] and inputs.breaks_voice("5%", []) is None


def test_3_the_sourced_plan_picks_route_lines_in_the_voice_and_never_writes_one():
    tps = [{"key": "headlines", "label": "Posters", "lines": ["Every drop counts.", "This week your home used 1,204 litres.", "Your water, out loud."]}]
    got = sourced.keep_route_copy([{"from": "headlines", "copy": ["Every drop counts.", "Your water, out loud."]}], tps, VOICE)
    assert got[0]["copy"] == ["Your water, out loud."]
    got = sourced.keep_route_copy([{"from": "headlines", "copy": ["Every drop counts."]}], tps, VOICE)
    assert got[0]["copy"] == ["This week your home used 1,204 litres.", "Your water, out loud."], "the touchpoint's own lines, in the voice"
    assert sourced.keep_route_copy([{"from": "headlines", "copy": ["Every drop counts."]}], tps)[0]["copy"] == ["Every drop counts."], "no voice: as before"
    assert "<brand_voice>" in sourced._user({"route": {}}, VOICE) and "<brand_voice>" not in sourced._user({"route": {}})
    d = {"executions": [{"id": "e1", "from": "headlines", "copy": ["Your water, out loud."]}]}
    reqs = [{"id": "R1", "kind": "message", "text": "Say: every drop counts"}]
    assert sourced.place_messages(d, reqs, tps, VOICE) == [], "a line that breaks the voice never carries a message"


def test_3_a_line_off_the_voice_leaves_the_work_for_the_notes_and_validate_flags_any_left():
    inp = _inp()
    inp.brand_voice = VOICE
    st = {"a": {"requirements": []}, "b": {}, "c": {}, "d": {"campaign_line": "Every drop has a story.", "idea": "Show each home its water.",
          "executions": [{"id": "e1", "channel": "Posters", "role": "Near the gym.", "answer": "",
                          "copy": ["Your home used 1,204 litres this week.", "A weekly note cut use by 5% in our pilot."]},
                         {"id": "e2", "channel": "Email", "role": "The note.", "answer": "", "copy": ["Stop wasting water."]}]}}
    deck = assemble.build(inp, st, client="Lumen", project="Water")
    ex = [deck["slides"][k] for k in deck["order"] if deck["slides"][k]["type"] == "execution"]
    lines = [b["lines"] for b in ex[0]["blocks"] if b["kind"] == "copy"][0]
    assert lines == ["Your home used 1,204 litres this week."] and assemble.VOICE_NOTE in ex[0]["notes"] and "5% in our pilot" in ex[0]["notes"]
    assert [b["lines"] for b in ex[1]["blocks"] if b["kind"] == "copy"][0] == ["Stop wasting water."], "never the work's only line"
    f = [x for x in validate.run(deck, inp) if x["check"] == "copy_spec" and "client's voice" in x["message"]]
    assert f and all(x["level"] == "warn" for x in f) and "wasting" in f[0]["message"].lower()


def test_3_the_fresh_copy_parts_are_told_the_rules_bind():
    inp = _inp()
    inp.brand_voice = VOICE
    assert "bind every copy line" in stages.voice_block(inp) and "never turn it into a figure" in stages.voice_block(inp)


# ── 4. the idea slide carries the campaign line ─────────────────────────────────────────────────────────────────────────────────────
def test_4_a_greenlit_routes_line_is_never_cut_to_the_briefs_smp():
    inp = _inp()
    inp.brief["smp"] = {"value": "Every drop has a story.", "kind": "brief-maker", "mark": "", "fact_refs": []}
    d = {"campaign_line": "Every drop has a story. This week, here's yours.", "idea": "Show each home its water.", "idea_from": {"territory": "t1"},
         "executions": [{"id": "e1", "channel": "Posters", "role": "r", "answer": "", "copy": ["Every drop has a story. This week, here's yours."]}]}
    deck = assemble.build(inp, {"a": {"requirements": []}, "b": {}, "c": {}, "d": d}, client="Lumen", project="Water")
    idea = next(deck["slides"][k] for k in deck["order"] if deck["slides"][k]["type"] == "idea")
    assert idea["title"] == "Every drop has a story. This week, here's yours."
    deck = assemble.build(inp, {"a": {"requirements": []}, "b": {}, "c": {}, "d": {**d, "idea_from": None}}, client="Lumen", project="Water")
    idea = next(deck["slides"][k] for k in deck["order"] if deck["slides"][k]["type"] == "idea")
    assert idea["title"] != d["campaign_line"], "a line the model wrote over the brief's SMP is still cut to it"


# ── 5. the insight shows its figure ─────────────────────────────────────────────────────────────────────────────────────────────────
def test_5_the_insight_slide_keeps_its_sourced_figure_on_screen():
    b = {"insight_candidates": [_cands()[0]], "insight": {"chosen_candidate_id": "c1", "title": "T.",
                                                         "evidence": [{"text": "Few read their bill.", "refs": ["f_BILL"]},
                                                                      {"text": "68% guessed less than half their use.", "refs": ["f_GUESS"]}]}}
    slide, _, _ = assemble._insight(b, None, _inp())
    fig = [x for x in slide["blocks"] if x.get("evidence")]
    assert len(fig) == 1 and fig[0]["text"].startswith("68%") and fig[0]["refs"] == ["f_GUESS"]
    assert any(x.get("text") == spec.INSIGHT_LABEL for x in slide["blocks"]), "the label stays: the figure is the evidence below it"
    from deck import layouts
    assert all(bi != slide["blocks"].index(fig[0]) for bi, *_ in layouts._aside_moves(slide, "review")), "the plan never moves it"
    b["insight"]["evidence"] = [{"text": "Few read their bill.", "refs": ["f_BILL"]}]
    slide, _, _ = assemble._insight(b, None, _inp())
    assert not any(x.get("evidence") for x in slide["blocks"])
    b["insight"]["evidence"] = [{"text": "Campaign: spring 2027.", "refs": ["brief:background"]}]
    slide, _, _ = assemble._insight(b, None, _inp())
    assert not any(x.get("evidence") for x in slide["blocks"]), "a year is not the insight's figure"


def test_5_an_insight_sentence_opens_with_a_capital():
    c = {**_cands()[0], "implication": "so show each home its water"}
    slide, _, _ = assemble._insight({"insight_candidates": [c], "insight": {"chosen_candidate_id": "c1"}}, None, _inp())
    assert "So show each home its water." in slide["blocks"][0]["text"]


# ── 6. From is today ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
def test_6_a_desired_response_in_from_becomes_todays_belief():
    inp = _inp()
    got = assemble.today_from({"from": "I use more water than I thought.", "to": "Take a shorter shower this week.", "refs": ["brief:desired_response"]}, inp)
    assert got == {"from": "My bit makes no difference.", "to": "Take a shorter shower this week.", "refs": ["brief:desired_response", "brief:objection"]}
    ok = {"from": "I never think about my water.", "to": "I use more water than I thought.", "refs": []}
    assert assemble.today_from(ok, inp) is ok
    inp.brief.pop("objection")
    assert assemble.today_from({"from": "I use more water than I thought.", "to": "x"}, inp)["from"] == "I use more water than I thought.", \
        "no objection or barrier: as written"
    for name in ("m_map_fill.md", "b_storyline.md"):
        assert "never the from" in (stages.PROMPTS / name).read_text(), name


# ── 7. the graphic pick is offered only what the layout draws ───────────────────────────────────────────────────────────────────────
def test_7_a_slide_whose_layout_draws_no_marker_is_offered_none(monkeypatch):
    monkeypatch.setattr(validate, "presented", lambda d: list(d["order"]))
    s = {"type": "objective", "title": "T", "blocks": [{"kind": "bullets", "items": [{"text": "Cut use"}, {"text": "Change a habit"}]}],
         "layout": {"id": "emphasis_bar"}}
    deck = {"order": ["s02"], "slides": {"s02": s}}
    assert designed.pick_slides(deck)[0]["can"] == ["none"]
    got = designed.check_pick({"slides": [{"id": "s02", "graphic": "icons", "icons": [designed.allowed_icons()[0], ""], "animation": "build"}]}, deck)
    assert got == {"s02": {"graphic": "none", "icons": [], "animation": "build"}}, "the animation stands; the marker it cannot draw does not"
    s["layout"]["id"] = "numbered_points"
    assert designed.pick_slides(deck)[0]["can"] == ["icons", "numbers", "none"]
    assert "can" in (stages.PROMPTS / "v_graphics.md").read_text()


# ── 8. a repair round draws the cover logo ──────────────────────────────────────────────────────────────────────────────────────────
def test_8_a_repair_round_gets_the_deck_assets_beside_it(tmp_path):
    out, folder = tmp_path / "out", tmp_path / "out" / "repair" / "round-1"
    (out / "assets").mkdir(parents=True)
    (out / "assets" / "logo.png").write_bytes(b"png")
    deck = {"assets": {"img_1": {"file": "assets/logo.png"}, "img_2": {"file": "assets/missing.png"}, "bad": {"file": "../x.png"}}}
    assert run_deck.round_assets(out, folder, deck) == 1
    assert (folder / "assets" / "logo.png").read_bytes() == b"png"
    assert run_deck.round_assets(out, folder, deck) == 0, "never copied twice"


def test_8_the_lean_word_count_reads_the_slide_as_drawn():
    s = {"type": "execution", "title": "Poster", "blocks": [{"kind": "text", "text": "Role: near the gym."},
                                                         {"kind": "copy", "lines": ["One two three four five six."]},
                                                         {"kind": "small", "text": "A long reason for the presenter that the plan moved to the notes."},
                                                         {"kind": "small", "text": "An agency note.", "internal": True}]}
    s["layout"] = {"id": "execution", "fit": {"moved": [{"block": 2, "item": None}]}, "blocks_sha": spec.blocks_sha(s, "review")}
    assert validate.words(s) == (4 if spec.FINISH else 7), "copy, the moved block and (under the finish fixes) the agency note are off the slide"


def test_6_the_briefs_barrier_whole_in_from_is_cut_to_its_opening_clause():
    inp = _inp()
    inp.brief["barrier"] = {"value": "Nobody can see how much water they use, so nobody feels their own use is the problem.", "kind": "brief-maker",
                            "mark": "", "fact_refs": []}
    ft = {"from": "Nobody can see how much water they use, so nobody feels their own use is the problem.", "to": "Take a shorter shower.",
          "refs": ["brief:barrier"]}
    assert assemble.today_from(ft, inp) == {**ft, "from": "Nobody can see how much water they use."}
    short = {**ft, "from": "Nobody can see how much water they use."}
    assert assemble.today_from(short, inp) is short


def test_3_a_message_the_brief_says_on_a_presented_slide_is_a_warning_not_an_error():
    inp = _inp()
    st = {"a": {"requirements": [{"id": "R7", "kind": "message", "text": "Support the message with the reason to believe that Lumen Water has served the region for 40 years."},
                                 {"id": "R10", "kind": "message", "text": "Desired thought: I use more water than I thought."}]},
          "b": {"proposition": {"line": "Every drop has a story.", "rtbs": [{"text": "Lumen Water has served the region for 40 years.", "refs": ["brief:reasons_to_believe"]}]}},
          "c": {}, "d": {"campaign_line": "Every drop has a story.", "idea": "Show each home its water.", "messages": [],
                         "executions": [{"id": "e1", "channel": "Posters", "role": "r", "answer": "", "copy": ["Your week in water."]}]}}
    deck = assemble.build(inp, st, client="Lumen", project="Water")
    got = {f["message"].split(":")[0].split(" ")[0]: f["level"] for f in validate.run(deck, inp) if f["check"] == "message_carried"}
    assert got == {"R7": "warn", "R10": "error"}, got


# follow-up round (owner, 2026-12-10): one title per slide, distinct channels, no route name or capitals as a copy point, held messages honest

def _two_ooh_st():
    return {"a": {"requirements": [{"id": "R12", "kind": "message", "text": "Shorter showers are the easiest saving."}]},
            "b": {"proposition": {"line": "Every drop has a story."}},
            "c": {"chosen": "t1", "territories": [{"id": "t1", "name": "Your Water, Out Loud", "thought": "Say each home's week out loud.", "why": "It makes use visible."}]},
            "d": {"campaign_line": "Every drop has a story.", "idea": "Show each home its water.",
                  "messages": [{"req": "R12", "line": "This shower has a story."}],
                  "executions": [
                      {"id": "e1", "from": "headlines", "channel": "Out-of-home", "role": "r1", "answer": "",
                       "copy": ["This week your home told a story in 1,204 litres.", "YOUR WATER. OUT LOUD.", "LUMEN WATER KNOWS YOUR WEEK."]},
                      {"id": "e2", "from": "seat", "channel": "Out-of-home", "role": "r2", "answer": "", "copy": ["This shower has a story."]},
                      {"id": "e3", "from": "social", "channel": "Social", "role": "r3", "answer": "", "copy": ["Guess your week, then check."]},
                      {"id": "e4", "from": "tv", "channel": "Social", "role": "r4", "answer": "", "copy": ["A phone pings at breakfast."]}]}}


def test_two_executions_in_one_channel_say_which_piece_each_is():
    st = _two_ooh_st()
    assert assemble.execution_titles(st["d"]["executions"]) == ["Out-of-home: posters", "Out-of-home: in-venue line", "Social: posts", "Social: film"]
    same = [{"channel": "Radio", "copy": ["One line here."]}, {"channel": "Radio", "copy": ["Another line here."]}]
    assert assemble.execution_titles(same) == ["Radio: One line here", "Radio: Another line here"]


def test_the_shown_work_prefers_a_channel_not_yet_shown_and_no_two_slides_share_a_title():
    deck = assemble.build(_inp(), _two_ooh_st(), client="Lumen Water", project="Water")
    titles = [deck["slides"][x]["title"] for x in validate.presented(deck)]
    assert len(titles) == len(set(titles)), titles
    shown = [t for x, t in zip(validate.presented(deck), titles) if deck["slides"][x]["type"] == "execution"]
    assert {t.split(":")[0] for t in shown} >= {"Out-of-home", "Social"}, shown


def test_a_presented_title_said_twice_is_an_error(monkeypatch):
    monkeypatch.setattr(spec, "LOOK_V3", True)   # the shipped look (the old look titles the proposition and the idea with one line: a warning)
    deck = assemble.build(_inp(), _two_ooh_st(), client="Lumen Water", project="Water")
    ex = [x for x in validate.presented(deck) if deck["slides"][x]["type"] == "execution"]
    deck["slides"][ex[1]]["title"] = deck["slides"][ex[0]]["title"]
    assert any(f["check"] == "repeated_line" and f["level"] == "error" and "title said twice" in f["message"] for f in validate.run(deck, _inp()))


def test_the_route_name_leaves_the_copy_and_a_copy_point_is_never_in_capitals():
    deck = assemble.build(_inp(), _two_ooh_st(), client="Lumen Water", project="Water")
    sl = next(s for s in deck["slides"].values() if s["type"] == "execution" and s["title"] == "Out-of-home: posters")
    lines = [ln for b in sl["blocks"] if b["kind"] == "copy" for ln in b["lines"]]
    assert "YOUR WATER. OUT LOUD." not in lines and any("route's name" in sl["notes"] and "YOUR WATER. OUT LOUD." in sl["notes"] for _ in [0])
    assert lines[0] == "This week your home told a story in 1,204 litres."   # the ad's headline is untouched
    assert "Lumen Water knows your week." in lines, lines   # sentence case, the client's name kept


def test_a_message_no_line_carries_is_held_honestly_not_claimed():
    inp = _inp()
    st = {"a": {"requirements": [{"id": "R10", "kind": "message", "text": "Desired thought: I use more water than I thought."}]},
          "b": {"proposition": {"line": "Every drop has a story."}}, "c": {},
          "d": {"campaign_line": "Every drop has a story.", "idea": "Show each home its water.", "messages": [],
                "executions": [{"id": "e1", "channel": "Posters", "role": "r", "answer": "", "copy": ["Your week in water."]}]}}
    deck = assemble.build(inp, st, client="Lumen", project="Water")
    needs = run_deck._honest_messages(deck, [{"req": "R10", "line": "", "text": "Held: R10"}])
    assert [n["req"] for n in needs] == ["R10"]
    assert not any("R10" in s.get("requirements", []) for s in deck["slides"].values())
    idea = next(s for s in deck["slides"].values() if s["type"] == "idea")
    assert run_deck.UNCARRIED_NOTE in idea["notes"] and "R10: Desired thought" in idea["notes"]
    got = {(f["check"], f["level"]) for f in validate.run(deck, inp) if "R10" in f["message"]}
    assert got == {("requirement_map", "warn"), ("message_carried", "warn")}, got


def test_a_route_name_that_is_the_campaign_line_stays_as_the_sign_off():
    st = _two_ooh_st()
    st["d"]["campaign_line"] = "Your water, out loud."
    deck = assemble.build(_inp(), st, client="Lumen Water", project="Water")
    sl = next(s for s in deck["slides"].values() if s["type"] == "execution" and s["title"] == "Out-of-home: posters")
    assert "route's name" not in sl["notes"]


# a slide say_once leaves with its title alone (owner, 2026-12-10: never drawn as empty cards)

def _bare_problem():
    return {"type": "problem", "section": "Problem", "title": "Farms lose water to guesswork.", "claims": [], "status": "drafted", "requirements": [],
            "footnotes": [], "notes": "", "blocks": [{"kind": "statement", "text": "Farms lose water to guesswork.", "refs": ["prompt:2"]}]}


def test_a_slide_left_bare_takes_the_stages_own_material_with_its_refs_never_a_rewording():
    st = {"i": {"sections": [{"type": "problem", "title": "Farms lose water because irrigation runs on guesswork.", "statement": "Farms lose water to guesswork.",
                              "points": [{"text": "Farms water by habit and lose a third of it.", "refs": ["doc:3"], "basis": "sourced"},
                                         {"text": "We will ask the founders how much.", "refs": [], "basis": "proposal"}], "stats": []}]}}
    spare = assemble.spare_lines(st)
    sl = _bare_problem()
    got = assemble.say_once({"order": ["s01"], "slides": {"s01": sl}}, spare)
    assert got[0]["filled"] == "Farms water by habit and lose a third of it."
    assert sl["blocks"] == [{"kind": "statement", "text": "Farms water by habit and lose a third of it.", "refs": ["doc:3"], "basis": "sourced"}]
    sl = _bare_problem()   # only the title said again in other words, or a line with no refs: the cited line stays, under a topic headline
    d = {"meta": {"client": "Fenwick Labs"}, "order": ["s01"], "slides": {"s01": sl},
         "fit": {"verdicts": [{"title": "Farms lose water to guesswork.", "verdict": "narrowed", "was": "partly"}]}}
    got = assemble.say_once(d, {"problem": [{"text": "Farms lose their water to guesswork.", "refs": ["p"]}, {"text": "Something new and unsourced here.", "refs": []}]})
    assert got[0]["kept"] == "Farms lose water to guesswork." and not got[0].get("title_only")
    assert sl["title"] == "The problem Fenwick Labs is working on"
    assert sl["blocks"] == [{"kind": "statement", "text": "Farms lose water to guesswork.", "refs": ["prompt:2"], "basis": "sourced"}]
    assert d["fit"]["verdicts"][0]["title"] == sl["title"] and d["fit"]["verdicts"][0]["verdict"] == "n/a", "the topic headline claims nothing"


def test_a_slide_left_bare_with_nothing_cited_waits_in_the_reserve_never_a_bare_headline():
    """UAT 2026-12-10 (owner: a presented slide with only a headline is never acceptable)."""
    sl = {**_bare_problem(), "blocks": [{"kind": "statement", "text": "Farms lose water to guesswork."}]}
    cover = {"type": "title", "title": "Fenwick Labs", "blocks": []}
    d = {"meta": {"client": "Fenwick Labs", "present": {"presented": 2, "reserved": 0, "movable": {"s02": "rv-x"}}}, "order": ["s01", "s02"],
         "slides": {"s01": cover, "s02": sl}, "reserve": []}
    got = assemble.say_once(d)
    assert got[0].get("title_only") and got[0].get("held")
    assert d["order"] == ["s01"] and "s02" not in d["slides"] and d["meta"]["present"]["presented"] == 1
    it = d["reserve"][0]
    assert it["held"] == "to_supply" and it["slide"] is sl and it["type"] == "problem"
    assert any(n["kind"] == "held" and n.get("reserve") == it["id"] for n in d["meta"]["needs_you"])
    bare = {**_bare_problem(), "blocks": [{"kind": "statement", "text": "Farms lose water to guesswork."}]}   # no reserve rule: left as it is
    assert assemble.say_once({"order": ["s01"], "slides": {"s01": bare}})[0] == {"slide": "s01", "dropped": ["Farms lose water to guesswork."], "title_only": True}


def test_a_title_alone_is_set_large_and_a_list_layout_never_takes_a_slide_with_nothing_on_it(monkeypatch):
    from deck import layouts
    monkeypatch.setattr(spec, "LOOK_V3", True)
    lib = layouts.load(force=True)
    sl = {**_bare_problem(), "blocks": []}
    assert layouts.pick(sl, library=lib) == "big_statement"
    assert not any(layouts._matches(lay, sl, [], frozenset()) for lay in lib.values() if lay.get("purpose") == "list")
    small = {**sl, "blocks": [{"kind": "small", "text": "Source: the brief."}]}
    assert layouts.pick(small, library=lib) not in [k for k, v in lib.items() if v.get("purpose") == "list"]
    layouts.load(force=True)


def test_the_pptx_draws_a_title_alone_large_never_as_cards(tmp_path, monkeypatch):
    from pptx import Presentation

    from deck import layouts, render_pptx
    from deck.bench import fixtures as fx
    monkeypatch.setattr(spec, "LOOK_V3", True)
    layouts.load(force=True)
    deck = json.loads((fx.FIXTURE_ROOT / "lumen_water" / "golden_deck.json").read_text())
    sid = next(x for x in deck["order"] if deck["slides"][x]["type"] == "insight")
    deck["slides"][sid]["blocks"] = []
    render_pptx.render(deck, inputs.Inputs(brief={}), tmp_path / "a.pptx", layouts_out=tmp_path / "a.json")
    rec = json.loads((tmp_path / "a.json").read_text())["slides"][sid]
    assert rec["id"] == "big_statement" and not rec.get("fallback"), rec
    sl = Presentation(str(tmp_path / "a.pptx")).slides[deck["order"].index(sid)]
    title = next(sh for sh in sl.shapes if sh.name == "Title")
    assert title.text_frame.text.lower().startswith(deck["slides"][sid]["title"].lower()[:12])
    assert max(r.font.size.pt for p in title.text_frame.paragraphs for r in p.runs if r.font.size) >= 36
    layouts.load(force=True)


# say_once: a near repeat (other words, the same content) goes; a line that adds a figure, a name or a clause stays

def test_a_near_repeat_goes_to_the_more_prominent_line_with_its_refs():
    sl = {"type": "objective", "title": "We are raising to build irrigation planning tools.", "claims": [],
          "blocks": [{"kind": "statement", "text": "The seed round funds building tools that help small farms plan irrigation.", "refs": ["p:1"]},
                     {"kind": "bullets", "items": [{"text": "Milestone: build tools that help small farms plan irrigation.", "refs": ["p:1", "b:bg"]}]}]}
    sol = {"type": "solution", "title": "Fenwick Labs is building tools that help small farms plan irrigation.", "claims": [],
           "blocks": [{"kind": "bullets", "items": [{"text": "Fenwick Labs builds tools that help small farms plan irrigation.", "refs": ["p:1"]}]}]}
    got = assemble.say_once({"meta": {"client": "Fenwick Labs"}, "order": ["s1", "s2"], "slides": {"s1": sl, "s2": sol}})
    assert [g["dropped"] for g in got] == [["Milestone: build tools that help small farms plan irrigation."],
                                           ["Fenwick Labs builds tools that help small farms plan irrigation."]]
    assert sl["blocks"][0]["refs"] == ["p:1", "b:bg"], "the dropped line's refs move to the statement it repeated"
    assert any(c["refs"] == ["p:1"] for c in sol["claims"]), "a point that repeated the title leaves its refs on the title"


def test_a_line_that_adds_a_figure_a_name_or_a_clause_stays():
    said = "Tools help small farms plan irrigation."
    for line in ("Tools help 12 small farms plan irrigation.",
                 "Tools help small farms in Kerry plan irrigation.",
                 "Tools help small farms plan irrigation, and cut the water they lose by a third through weekly advice.",
                 "Farms plan."):   # too short to judge
        assert not assemble.near_repeat(line, said), line
    assert assemble.near_repeat("Small farms plan their irrigation with tools.", said)
    sl = {"type": "problem", "title": said, "claims": [], "blocks": [{"kind": "bullets", "items": ["Tools help 12 small farms plan irrigation."]}]}
    assert assemble.say_once({"order": ["s1"], "slides": {"s1": sl}}) == []


def test_g5_97_the_insights_behind_a_board_route_are_carried_as_behind_it():
    """UAT G5 (97): a route Ideation built from a theme of its board cites the insights' own evidence, never the insights, so the deck never
    knew which insight was behind the route it was sent. The theme and its cards say it: those insights are carried as behind the route, and
    the board's other insights are not offered in their place."""
    inp = _inp()
    doc = {"territories": [{"id": "t1", "name": "The Pass-On Can", "evidence": ["f_GUESS"], "origin": {"kind": "board", "theme": "th_abc123"}}],
           "board": {"themes": {"th_abc123": {"name": "Local pride", "rests_on": ["in_pride"]}, "th_def456": {"name": "Other", "rests_on": ["in_other"]}},
                     "ideas": {"id_aaa111": {"text": "Pass it on", "kind": "idea", "by": "agent", "state": "live", "theme": "th_abc123", "from": "in_found",
                                             "at": "2026-12-10T00:00:00Z"},
                               "id_bbb222": {"text": "Elsewhere", "kind": "idea", "by": "agent", "state": "live", "theme": "th_def456", "from": "in_other",
                                             "at": "2026-12-10T00:00:00Z"}}},
           "focus": {"insights": [{"id": "in_other", "text": "Something else entirely.", "evidence": [], "rank": 1},
                                  {"id": "in_pride", "text": "Young adults want a drink from here.", "evidence": ["f_GUESS"], "rank": 2},
                                  {"id": "in_found", "text": "Finding it yourself is the point.", "evidence": [], "rank": 3}]}}
    assert inputs.board_insights(doc, doc["territories"][0]) == {"in_pride", "in_found"}
    m = inputs.ideation_material(doc, ["t1"], inp)
    assert [(i["text"], i.get("behind_routes")) for i in m["insights"]] == [
        ("Young adults want a drink from here.", ["The Pass-On Can"]), ("Finding it yourself is the point.", ["The Pass-On Can"])]
    assert m["insights"][0]["refs"] == ["f_GUESS"]
