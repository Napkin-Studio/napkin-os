"""Stage checks (deck overhaul package 12): a model stage's reply is checked for the fields the deck cannot do without before it is
cached. A reply missing one gets ONE re-ask that names the field in plain words (counted in the stage's calls); still missing, the stage
fails as a reply that never parsed does, and nothing is written. A recorded stage file that fails its (looser) stored check is dropped and
made again on a live run, never on a replay and never when a person edited it. Every recorded fixture still loads.

Offline: the transport under brief_llm._json_call is scripted, the renderers are stubbed, no model is called. Every brief is invented."""
from __future__ import annotations

import copy
import json
from pathlib import Path

import pytest

import brief_llm as L
from deck import assemble, inputs, profiles, run_deck, spec, stages, validate

FIX = Path(__file__).parent / "fixtures"
FERN = FIX / "fernley" / "stages"
LUMEN = FIX / "lumen_water"
STAGE_FILES = {"b": "b_storyline.json", "c": "c_territories.json", "d": "d_idea.json", "insight_judge": "insight_judge.json",
               "red_team": "red_team.json"}


def _fern(name: str) -> dict:
    return json.loads((FERN / name).read_text())


# ---- what a reply must hold ------------------------------------------------------------------------------------------------------


def test_a_stage_b_reply_without_its_proposition_line_is_named():
    b = _fern("b_storyline.json")
    assert stages.missing_fields("b", b) == []
    del b["proposition"]["line"]
    assert stages.missing_fields("b", b) == ["the single-minded proposition line (proposition.line)"]
    assert stages.missing_fields("b", b, stored=True) == [], "a stored stage b is not held to the line (a person may delete the beat)"


def test_a_stage_d_reply_needs_its_executions_and_each_one_its_parts():
    d = _fern("d_idea.json")
    assert stages.missing_fields("d", d) == []
    gone = copy.deepcopy(d)
    gone.pop("executions")
    assert any("executions" in m for m in stages.missing_fields("d", gone))
    half = copy.deepcopy(d)
    half["executions"][1].pop("answer")
    assert stages.missing_fields("d", half) == ["execution 2's answer (executions[1])"]


def test_the_judge_needs_verdicts_and_the_red_team_its_objections_list():
    assert stages.missing_fields("insight_judge", {"verdicts": []})
    assert stages.missing_fields("insight_judge", _fern("insight_judge.json")) == []
    assert stages.missing_fields("red_team", {"stage": "red_team"})
    assert stages.missing_fields("red_team", {"objections": []}) == [], "a red team that finds nothing is an answer"


# ---- the re-ask, through the real _call over a scripted transport ----------------------------------------------------------------


@pytest.fixture
def transport(monkeypatch):
    """Script what each model request answers; record what each was asked."""
    asked: list[str] = []
    replies: list[str] = []

    def link(provider, model, user, system=None, max_tokens=None, json_mode=False, schema=None):
        asked.append(user)
        L._stats_call("stub", len(user))   # what a real link counts for each request it sends
        return replies.pop(0)

    monkeypatch.setattr(L, "_call_link", link)
    monkeypatch.setattr(L, "_LINK_COOLDOWN", {})
    return asked, replies


def test_a_reply_missing_the_line_is_asked_again_naming_it(transport):
    asked, replies = transport
    good = _fern("b_storyline.json")
    bad = copy.deepcopy(good)
    del bad["proposition"]["line"]
    replies += [json.dumps(bad), json.dumps(good)]
    obj, usage = stages._call("b", "<brief>invented</brief>", "system")
    assert obj["proposition"]["line"] == good["proposition"]["line"]
    assert len(asked) == 2 and "proposition.line" not in asked[0]
    assert "left out: the single-minded proposition line (proposition.line)" in asked[1]
    assert usage["calls"] == 2, "the re-ask is counted in the stage's calls, as any retry"
    assert usage["reasked"] == ["the single-minded proposition line (proposition.line)"]


def test_a_reply_still_missing_after_the_re_ask_fails_as_a_bad_reply_does(transport):
    asked, replies = transport
    bad = _fern("d_idea.json")
    bad.pop("executions")
    replies += [json.dumps(bad), json.dumps(bad)]
    with pytest.raises(L.NoClaudeAvailable) as e:
        stages._call("d", "<storyline/>", "system")
    assert len(asked) == 2, "exactly one re-ask"
    assert "executions" in str(e.value) and "re-ask" in str(e.value)
    assert e.value.usage["calls"] == 2 and e.value.transient is False   # what was spent counts against the cap; not a transport fault


def test_a_complete_reply_is_not_asked_again(transport):
    asked, replies = transport
    replies.append(json.dumps(_fern("red_team.json")))
    obj, usage = stages._call("red_team", "<deck/>", "system")
    assert len(asked) == 1 and "reasked" not in usage and obj["objections"]


# ---- a stored stage file that fails its check: dropped and made again (live only) ------------------------------------------------


@pytest.fixture
def renders(monkeypatch, tmp_path):
    monkeypatch.setattr(run_deck.render_pptx, "render", lambda *a, **k: tmp_path / "deck.pptx")
    monkeypatch.setattr(run_deck.render_web, "render", lambda *a, **k: None)
    monkeypatch.setattr(run_deck.subprocess, "run", lambda *a, **k: None)
    monkeypatch.setattr(run_deck, "_soffice", lambda: "soffice")


def _stages(tmp_path: Path, d: dict) -> Path:
    s = tmp_path / "stages"
    s.mkdir()
    for f in ("a_requirements.json", "b_storyline.json", "c_territories.json"):
        (s / f).write_text((LUMEN / f).read_text())
    (s / "d_idea.json").write_text(json.dumps(d))
    (s / "fit.json").write_text(json.dumps({"stage": "fit", "verdicts": []}))   # written after the bad stage d: made again with it
    return s


def _args(s: Path, out: Path, *more: str) -> list[str]:
    return ["--brief", str(LUMEN / "brief_object.json"), "--stages", str(s), "--client", "Lumen Water", "--project", "Water saving",
            "--out", str(out), "--no-qa", "--until", "d", *more]


def _bad_d() -> dict:
    d = json.loads((LUMEN / "d_idea.json").read_text())
    d.pop("executions")
    return d


def test_a_bad_cached_stage_is_dropped_and_made_again_on_a_live_run(tmp_path, renders, monkeypatch):
    ran = []
    good = json.loads((LUMEN / "d_idea.json").read_text())
    monkeypatch.setattr(stages, "run_stage", lambda k, inp, st, profile: (ran.append(k), (copy.deepcopy(good), {"model": "stub", "usd": 0}))[1])
    s = _stages(tmp_path, _bad_d())
    rep = run_deck.main(_args(s, tmp_path / "out", "--live"))
    assert ran == ["d"], "only the stage that failed its check is made again"
    assert json.loads((s / "d_idea.json").read_text())["executions"] == good["executions"]
    assert not (s / "fit.json").exists(), "what was written after the bad stage goes with it"
    dropped = rep["dropped"][0]
    assert dropped["stage"] == "d" and any("executions" in m for m in dropped["missing"]) and dropped["also"] == ["fit.json"]


def test_a_replay_keeps_the_recorded_stage(tmp_path, renders, monkeypatch):
    monkeypatch.setattr(stages, "run_stage", lambda *a, **k: (_ for _ in ()).throw(AssertionError("a replay never calls the model")))
    s = _stages(tmp_path, _bad_d())
    rep = run_deck.main(_args(s, tmp_path / "out"))
    assert (s / "d_idea.json").exists() and "dropped" not in rep


def test_a_stage_a_person_edited_is_never_dropped(tmp_path, renders, monkeypatch):
    monkeypatch.setattr(stages, "run_stage", lambda *a, **k: (_ for _ in ()).throw(AssertionError("the person's file is replayed")))
    d = {**_bad_d(), "person": {"by": "human:planner", "edit_sha": "x"}}
    s = _stages(tmp_path, d)
    rep = run_deck.main(_args(s, tmp_path / "out", "--live"))
    assert json.loads((s / "d_idea.json").read_text())["person"] and "dropped" not in rep


# ---- every recorded fixture still loads -------------------------------------------------------------------------------------------


def _recordings(stage: str) -> list:
    return sorted(FIX.rglob(STAGE_FILES[stage]))


@pytest.mark.parametrize("stage", list(STAGE_FILES))
def test_every_recorded_stage_file_passes_its_stored_check(stage):
    found = _recordings(stage)
    assert found, f"no recorded {STAGE_FILES[stage]}"
    bad = {str(p.relative_to(FIX)): stages.missing_fields(stage, json.loads(p.read_text()), stored=True) for p in found}
    assert not {k: v for k, v in bad.items() if v}


def test_every_recorded_stage_b_holds_its_proposition_line():
    bad = [str(p.relative_to(FIX)) for p in _recordings("b") if stages.missing_fields("b", json.loads(p.read_text()))]
    assert not bad, f"recorded stage b without proposition.line: {bad}"


# ---- the proposition on the deck, with and without a brief that states one ----------------------------------------------------------


def _prop(d: dict) -> dict:
    return next(d["slides"][x] for x in d["order"] if d["slides"][x]["type"] == "proposition")


def _st(folder: Path) -> dict:
    return {k: json.loads((folder / f).read_text()) for k, f in (("a", "a_requirements.json"), ("b", "b_storyline.json"),
                                                                  ("c", "c_territories.json"), ("d", "d_idea.json")) if (folder / f).exists()}


def test_with_a_brief_key_message_the_deck_carries_stage_bs_line_word_for_word(monkeypatch):
    """The brief states a key message ('Every drop has a story.'); stage b's own line is the slide's title exactly, no label in it, with
    the brief's message kept beside it, and no proposition_line error."""
    monkeypatch.setattr(spec, "SHOW_WORK", True)
    inp = inputs.load(LUMEN / "brief_object.json")
    st = _st(LUMEN)
    d = assemble.build(inp, st, client="Lumen Water", project="Water saving", fmt="pitch", profile=profiles.load("agency_pitch"))
    ps = _prop(d)
    assert ps["title"] == st["b"]["proposition"]["line"] == "Water is something I look after"
    assert ps["proposition_source"] == "stage_b" and ps["brief_smp"] == "Every drop has a story."
    assert not [f for f in validate.run(d, inp) if f["check"] in ("proposition_line", "proposition_copied")]


def test_without_a_brief_stage_b_writes_its_own_line_and_the_deck_is_valid(monkeypatch):
    """A prompt alone, no brief key message: the slide's title is stage b's own line, recorded as stage b's (the agency's proposal),
    with no brief message beside it, and the brief-less deck has no proposition_line error."""
    monkeypatch.setattr(spec, "SHOW_WORK", True)
    folder = FIX / "types" / "agency_pitch"
    inp = inputs.load(None, prompt_text=(folder / "prompt.txt").read_text().strip())
    st = _st(folder)
    d = assemble.build(inp, st, client="Lumen Water", project="Water saving", profile=profiles.load("agency_pitch"))
    ps = _prop(d)
    assert ps["title"] == st["b"]["proposition"]["line"] and ps["proposition_source"] == "stage_b"
    assert "brief_smp" not in ps
    assert not [f for f in validate.run(d, inp) if f["check"] == "proposition_line"]
