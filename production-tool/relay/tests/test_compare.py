"""The model comparison's arithmetic and bookkeeping (features/model-compare.clan): no model call."""

from __future__ import annotations

import json

import pytest

from director.model import ModelError, Reply
from eval import compare
from eval.compare import Arm, Suite, difference, order, plan, quick, read, run, summary


def row(arm, case, right, rep=1, model="claude-opus-5-5", calls=None):
    return {"arm": arm, "model": model, "suite": "s", "case": case, "group": "g", "rep": rep, "secs": 2.0,
            "calls": calls or [{"input": 1000, "output": 100, "secs": 2.0}], "checks": {"valid": True, "words": right}}


class Wire:
    """Answers `yes` or `no` by model, times out for one, and notes the effort it was asked for."""
    api = "anthropic"

    def __init__(self):
        self.asked = []

    def send(self, *, model, effort, **kw):
        self.asked.append((model, effort))
        if model == "claude-down":
            raise ModelError("timed out", "timeout")
        return Reply("no" if model == "claude-wrong" else "yes", "ok", (1000, 100))


def answer(case, prompt, wire, model):
    try:
        return {"said": wire.send(model=model, effort="medium").text, "prompt": prompt}
    except ModelError as e:
        return {"error": str(e)}


SUITE = Suite([{"id": "a"}, {"id": "b"}], "p.v2", answer, lambda c, out: {"yes": out.get("said") == "yes"}, lambda c: "g")


def test_an_arm_is_a_model_an_effort_and_a_prompt():
    assert Arm.parse("opus-5.6") == Arm("opus-5.6@medium", "claude-opus-5-6", "medium", None)
    assert Arm.parse("claude-new@low:director.v20") == Arm("claude-new@low:director.v20", "claude-new", "low", "director.v20")
    for bad in ("gpt@low", "opus-5.6@huge"):
        with pytest.raises(ValueError):
            Arm.parse(bad)


def test_a_good_model_scores_all_a_wrong_one_none_and_a_timeout_is_not_scored(tmp_path):
    wire = Wire()
    arms = [Arm.parse(a) for a in ("claude-right@low", "claude-wrong", "claude-down")]
    run(plan({"s": SUITE}, arms, 2, tmp_path), arms, tmp_path, wire, workers=3)
    right, wrong, down = summary(read(tmp_path), order(tmp_path))
    assert (right["right"], wrong["right"]) == (100, 0) and right["answers"] == 4
    assert wrong["against"]["said"] == "too few tasks to say" and wrong["against"]["points"] == -100   # two tasks: never a verdict
    assert (down["answers"], down["unscored"]) == (0, 4) and "right" not in down
    assert ("claude-right", "low") in wire.asked and ("claude-wrong", "medium") in wire.asked
    assert "no answer scored" in compare.text([right, wrong, down])


def test_a_second_run_asks_only_what_is_missing(tmp_path):
    arms = [Arm.parse("claude-right"), Arm.parse("claude-down")]
    run(plan({"s": SUITE}, arms, 1, tmp_path), arms, tmp_path, Wire())
    again = Wire()
    run(plan({"s": SUITE}, arms, 1, tmp_path), arms, tmp_path, again)
    assert again.asked == [("claude-down", "medium")] * 2
    assert len(read(tmp_path)) == 4


def test_the_first_arm_asked_for_is_the_baseline_whoever_answers_first():
    rows = [row("fast", "a", True), row("today", "a", False)]
    got = summary(rows, ["today", "fast"])
    assert got[0]["arm"] == "today" and "against" not in got[0] and got[1]["against"]["points"] == 100


def test_a_small_gap_is_no_clear_difference():
    base = [row("x", str(i), True) for i in range(20)]
    near = [row("y", str(i), i != 3) for i in range(20)]
    assert difference(near, base)["said"] == "no clear difference"
    assert difference([row("y", str(i), i % 2 == 0) for i in range(20)], base)["said"] == "worse"


def test_cost_is_the_list_price_of_every_call_and_unknown_when_unpriced():
    twice = [{"input": 1_000_000, "output": 100_000, "secs": 1.0}] * 2
    assert compare.cost(row("x", "a", True, calls=twice)) == pytest.approx(12.0)
    assert compare.cost(row("x", "a", True, model="claude-new")) is None


@pytest.mark.parametrize("name", sorted(compare.OWN))
def test_every_suite_loads(name):
    s = compare.OWN[name]()
    ids = [c["id"] for c in s.cases]
    assert ids and len(ids) == len(set(ids)) and all(s.group(c) for c in s.cases)
    json.dumps(s.cases)


def test_a_quick_check_takes_the_same_first_task_of_every_kind():
    cases = [{"id": i, "k": k} for i, k in enumerate("aaabbc")]
    assert [c["id"] for c in quick(cases, lambda c: c["k"])] == [0, 3, 5]
    assert [c["id"] for c in quick(cases, lambda c: c["k"], each=2)] == [0, 1, 3, 4, 5]


def test_a_big_run_asks_nothing_until_told_yes(tmp_path, capsys):
    with pytest.raises(SystemExit, match="Nothing was asked"):
        compare.main(["run", *(x for n in sorted(compare.OWN) for x in ("--suite", n)), "--arm", "opus-5.6", "--arm", "haiku-5.5",
                      "--reps", "2", "--out", str(tmp_path / "x")])
    assert "272 answers" in capsys.readouterr().out and not (tmp_path / "x").exists()


def test_an_answer_from_another_model_is_noticed(tmp_path):
    (tmp_path / "local").mkdir()
    lines = [{"alias": "claude-opus-5-6", "by_model": {"claude-opus-5-6": {}}}, {"alias": "claude-opus-5-6", "by_model": {"claude-opus-4-8": {}}}]
    (tmp_path / "local" / "metrics.jsonl").write_text("\n".join(map(json.dumps, lines)))
    assert compare.served_otherwise(tmp_path) == 1


def test_the_page_holds_every_answer_and_runs_none_of_its_words(tmp_path):
    from eval.compare_page import write
    arms = [Arm.parse("claude-right"), Arm.parse("claude-wrong")]
    run(plan({"s": SUITE}, arms, 1, tmp_path), arms, tmp_path, Wire())
    rows = read(tmp_path)
    rows[0]["calls"][-1]["reply"] = "<script>alert(1)</script>"
    (tmp_path / "runs.jsonl").write_text("".join(json.dumps(x) + "\n" for x in rows))
    page = write(tmp_path, {"s": SUITE}).read_text()
    assert "<script>alert(1)" not in page and "&lt;script&gt;alert(1)" in page
    assert page.count("<article") == 4


def test_a_new_model_is_one_line_in_the_list(tmp_path):
    p = tmp_path / "models.json"
    p.write_text(compare.MODELS_FILE.read_text())
    compare.add(p, "opus-6", "claude-opus-6", 4, 20)
    got = json.loads(p.read_text())
    assert got["opus-6"] == {"id": "claude-opus-6", "input": 4, "output": 20} and len(got) == len(compare.MODELS) + 1
    with pytest.raises(SystemExit):
        compare.add(p, "other", "gpt-9", 1, 1)


# --- every tool: the kept requests, today's models, the judge -----------------

TASK = {"tool": "deck", "job": "storyline", "id": "storyline.1", "system": "Write the storyline.", "user": "Task: storyline", "images": [],
        "schema": {"type": "object", "required": ["title"], "properties": {"title": {"type": "string"}}}, "max_tokens": 900,
        "today": {"model": "claude-sonnet-5-5", "effort": "low"}}


def test_a_kept_request_is_checked_for_an_end_json_and_its_shape():
    from eval import system
    assert system.score(TASK, {"stop": "ok", "text": '```json\n{"title": "Lumen"}\n```'}) == {"finished": True, "json": True, "shape": True}
    assert system.score(TASK, {"stop": "ok", "text": '{"name": "Lumen"}'})["shape"] is False
    assert system.score(TASK, {"stop": "ok", "text": "Here it is."}) == {"finished": True, "json": False}
    assert system.score(TASK, {"stop": "truncated", "text": '{"title": "Lu'}) == {"finished": False}
    assert system.spare({"tool": "brief", "job": "draft_smp"}) and not system.spare({"tool": "brief", "job": "draft_brief_whole"})


def test_today_is_each_jobs_own_model_and_effort(tmp_path, monkeypatch):
    import gzip

    from eval import system
    monkeypatch.setattr(system, "TASKS", tmp_path)
    with gzip.open(tmp_path / "deck.jsonl.gz", "wt") as f:
        f.write(json.dumps(TASK) + "\n")
    suite = compare.suites()["deck"]()
    assert suite.today(suite.cases[0]) == ("claude-sonnet-5-5", "low") and suite.group(suite.cases[0]) == "storyline"
    arms, wire = [Arm.parse("today"), Arm.parse("claude-right@high")], Wire()
    simple = Suite(suite.cases, "", answer, lambda c, out: {"yes": True}, suite.group, suite.today)
    run(plan({"deck": simple}, arms, 1, tmp_path / "out"), arms, tmp_path / "out", wire)
    assert sorted(wire.asked) == [("claude-right", "high"), ("claude-sonnet-5-5", "low")]
    assert {r["arm"]: r["model"] for r in read(tmp_path / "out")} == {"today": "claude-sonnet-5-5", "claude-right@high": "claude-right"}


class JudgeWire:
    """A judge that likes the answer that says `good`, whatever letter it is under."""
    api = "anthropic"

    def send(self, *, turns, **kw):
        shown = json.loads(turns[0]["text"].split("<input>\n")[1].split("\n</input>")[0])["answers"]
        good = [k for k, v in shown.items() if v == "good"]
        rest = [k for k in shown if k not in good]
        return Reply(json.dumps({"answers": [{"letter": k, "follows": True, "made_up": k not in good, "usable": k in good, "why": "w"} for k in shown],
                                 "best_to_worst": [good, rest]}), "ok", (500, 50))


def test_the_judge_never_sees_a_name_and_its_places_come_back_by_arm():
    from eval.judge import agreement, judge
    seen = []

    class Looks(JudgeWire):
        def send(self, *, turns, **kw):
            seen.append(turns[0]["text"])
            return super().send(turns=turns, **kw)

    got = judge(Looks(), "claude-fable-5-2", "deck/storyline.1/1", TASK, {"today": "fine", "opus-5.6@medium": "good", "haiku-5.5@medium": "fine"})
    assert "opus" not in seen[0] and "haiku" not in seen[0] and "today" not in seen[0]
    assert {a: v["place"] for a, v in got["arms"].items()} == {"opus-5.6@medium": 1, "today": 2, "haiku-5.5@medium": 2}
    assert got["arms"]["today"]["made_up"] and got["input"] == 500
    picks = [{"task": "t", "a": "today", "b": "opus-5.6@medium", "best": "opus-5.6@medium"}, {"task": "t", "a": "today", "b": "haiku-5.5@medium", "best": "today"}]
    assert agreement(picks, {"t": got["arms"]}) == {"pairs": 2, "agreed": 1, "share": 50}


def test_a_judged_run_is_held_against_the_baseline_by_the_judges_order(tmp_path):
    arms = [Arm.parse("claude-right"), Arm.parse("claude-wrong")]
    cases = [{"id": str(i)} for i in range(10)]
    suite = Suite(cases, "", lambda c, p, wire, model: {"said": wire.send(model=model, effort="medium", system="s", turns=[{"text": "u"}]).text},
                  lambda c, out: {"yes": True}, lambda c: "g")

    class Both(JudgeWire):
        def send(self, *, model="", turns=None, **kw):
            if "compare_judge" in (turns or [{}])[0].get("text", "") or kw.get("purpose") == "compare_judge":
                return super().send(turns=turns, **kw)
            return Reply("good" if model == "claude-wrong" else "fine", "ok", (10, 10))

    run(plan({"s": suite}, arms, 1, tmp_path), arms, tmp_path, Both())
    compare.judge_all(tmp_path, Both(), "claude-fable-5-2")
    base, other = summary(read(tmp_path), order(tmp_path), compare.verdicts(tmp_path))
    assert (base["usable"], other["usable"], other["best"]) == (0, 100, 100)
    assert other["against"] == {"points": 100, "low": 100, "high": 100, "tasks": 10, "said": "better"}
    assert "better" in compare.report(tmp_path) and "The judge" in compare.report(tmp_path)
    compare.judge_all(tmp_path, None, "claude-fable-5-2")   # nothing left to judge: the wire is never touched


def test_the_collector_keeps_the_fullest_requests_of_a_job_one_from_each_test():
    from eval.collect import choose
    rec = lambda job, user, test, tool="brief": {"tool": tool, "job": job, "system": "s", "user": user, "schema": None, "images": [],  # noqa: E731
                                                 "max_tokens": None, "model": None, "effort": None, "test": test}
    got = choose([rec("plan_brief", "a", "t1"), rec("plan_brief", "aaa", "t1"), rec("plan_brief", "aa", "t2"), rec("plan_brief", "a", "t3"),
                  rec("brand_identify", "b", "t4"), rec("director", "x", "t5", "production"), rec("sound_plan", "y", "t6", "production")])
    assert [t["user"] for t in got["brief"]] == ["aaa", "aa"] and [t["id"] for t in got["brief"]] == ["plan_brief.1", "plan_brief.2"]
    assert set(got) == {"brief", "brand", "sound"} and got["brand"][0]["today"]["model"].startswith("claude-")


def test_the_page_shows_any_jobs_answer_whatever_its_shape():
    from eval.compare_page import said
    assert "Shot 1, 4 s, wide: She runs." in said(json.dumps({"shots": [{"duration_s": 4, "camera": {"size": "wide"}, "action": "She runs."}]}))
    for other in ({"shots": [{"camera": "handheld", "action": "x"}]}, {"shots": ["one", "two"]}, {"shots": "none", "question": {"a": 1}}, [1, 2], "plain"):
        assert said(json.dumps(other))
