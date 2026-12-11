"""Stage d in parts (deck overhaul package 19). Owner, 2026-12-05: stage d never falls back to another model; retry first, then split.

Stage d is written as smaller calls on stage d's own model, effort and token cap: the idea with a plan of executions, the executions in
batches (each told which message requirements it carries), the plan, the case. Each part has its own check and one re-ask, and package
03's transport retries; a part that worked is kept in the stages folder until the whole stage is written, so a failure in a later batch
never makes an earlier one again. Then one targeted re-ask names the message requirements whose line no work carries; one still not carried
goes on the needs-a-person list, never dropped.

Offline: the transport under brief_llm._json_call is scripted from a recorded live stage d (Fizzwell, an invented client); no model is
called and the renderers are stubbed."""
from __future__ import annotations

import copy
import json
import re
import shutil
from pathlib import Path

import pytest

import brief_llm as L
from deck import run_deck, spec, stages, validate

LIVE = Path(__file__).parent / "fixtures" / "reserve_live" / "fizzwell"
FIZ = json.loads((LIVE / "stages" / "d_idea.json").read_text())
REQS = json.loads((LIVE / "stages" / "a_requirements.json").read_text())["requirements"]
MSG_IDS = [r["id"] for r in REQS if r["kind"] == "message"]
R20_LINE = next(m["line"] for m in FIZ["messages"] if m["req"] == "r20")


class Status503(Exception):
    status_code = 503


class Model:
    """The scripted transport: answers each part of stage d from the recorded Fizzwell reply, and records every request it was sent."""

    def __init__(self, mp, fail=None, carry=None):
        self.calls: list[dict] = []
        self.fail, self.carry = fail, carry
        mp.setattr(L, "_call_link", self.link)
        mp.setattr(L, "_LINK_COOLDOWN", {})

    def link(self, provider, model, user, system=None, max_tokens=None, json_mode=False, schema=None):
        names = re.findall(r'<part name="(\w+)">', user)
        part = names[-1] if names else "whole"
        self.calls.append({"model": model, "effort": getattr(L._EFFORT_TL, "effort", None), "max_tokens": max_tokens, "part": part, "user": user})
        L._stats_call("stub", len(user))
        exc = self.fail(part, user) if self.fail else None
        if exc is not None:
            raise exc
        return json.dumps(self.reply(part, user))

    def reply(self, part, user):
        if part == "idea":
            head = {k: v for k, v in FIZ.items() if k not in ("executions", "messages", "stage", "produced_by", "usage")
                    and not stages._owned({k: v}, stages.PLAN_FIELDS + stages.CASE_FIELDS)}
            return {**head,
                    "executions": [{"id": x["id"], "channel": x["channel"], "carries": []} for x in FIZ["executions"]]}
        if part == "executions":
            ids = re.search(r"ONLY executions (.+?) of the execution plan", user).group(1).split(", ")
            return {"executions": [copy.deepcopy(x) for x in FIZ["executions"] if x["id"] in ids], "messages": copy.deepcopy(FIZ["messages"])}
        if part == "plan":
            return {k: copy.deepcopy(v) for k, v in FIZ.items() if k in stages.PLAN_FIELDS or k.startswith("channel_roles_")}
        if part == "case":
            return {k: copy.deepcopy(FIZ[k]) for k in stages.CASE_FIELDS if k in FIZ}
        if part == "messages":
            return self.carry(user) if self.carry else {"executions": [], "messages": []}
        raise AssertionError(f"stage d was asked for a whole reply: {user[-200:]}")

    def parts(self):
        return [c["part"] for c in self.calls]


def _carry_r20(user):
    """A good answer to the carry re-ask: execution e1 gets a copy line that carries r20, and messages gives that line."""
    e1 = copy.deepcopy(FIZ["executions"][0])
    e1["copy"] = list(e1["copy"]) + [R20_LINE]
    return {"executions": [e1], "messages": [{"req": "r20", "line": R20_LINE}]}


# ---- the split -----------------------------------------------------------------------------------------------------------------


def test_stage_d_is_written_in_parts_every_one_on_stage_ds_own_model_effort_and_cap(monkeypatch):
    m = Model(monkeypatch, carry=_carry_r20)
    out, usage = stages.idea_in_parts("<storyline>invented</storyline>", "system", REQS)
    # the idea first, then five executions two at a time, then the plan and the case, then the one re-ask for the line no work carries
    assert m.parts() == ["idea", "executions", "executions", "executions", "plan", "case", "messages"]
    assert {c["model"] for c in m.calls} == {stages.MODELS["d"]} == {"claude-opus-5-5"}   # never another model
    assert {c["effort"] for c in m.calls} == {stages.EFFORT["d"]} == {"high"}
    assert {c["max_tokens"] for c in m.calls} == {16000}
    assert usage["split"] is True and usage["calls"] == len(m.calls) and [p["part"] for p in usage["parts"]] == \
        ["idea", "exec_1", "exec_2", "exec_3", "plan", "case", "messages"]
    batches = [c["user"] for c in m.calls if c["part"] == "executions"]
    assert "ONLY executions e1, e2 of" in batches[0] and "ONLY executions e5 of" in batches[2]
    # every message requirement is given to one execution, and the batch is told which ones it carries, with their words
    told = [json.loads(re.search(r"<carries>(.*?)</carries>", u, re.S).group(1)) for u in batches]
    given = [r["req"] for t in told for rows in t.values() for r in rows]
    assert sorted(given) == sorted(MSG_IDS) and all(r["text"] for t in told for rows in t.values() for r in rows)


def test_the_whole_reply_keeps_the_one_reply_shape_assemble_and_validate_read(monkeypatch):
    Model(monkeypatch, carry=_carry_r20)
    out, _ = stages.idea_in_parts("<storyline>invented</storyline>", "system", REQS)
    recorded = set(FIZ) - {"stage", "produced_by", "usage"}
    assert recorded <= set(out) and set(out) - recorded == {"message_carry"}
    assert stages.missing_fields("d", out) == [] and stages.missing_fields("d", out, stored=True) == []
    assert [x["id"] for x in out["executions"]] == [x["id"] for x in FIZ["executions"]]
    for k in stages.PLAN_FIELDS + stages.CASE_FIELDS:
        if k in FIZ:
            assert out[k] == FIZ[k], k
    assert [m["req"] for m in out["messages"]] == MSG_IDS


def test_each_part_is_checked_and_asked_again_once_naming_what_it_left_out(monkeypatch):
    m = Model(monkeypatch, carry=_carry_r20)
    real = m.reply
    sent = {"n": 0}

    def reply(part, user):   # the second batch leaves out e4's answer the first time
        got = real(part, user)
        if part == "executions" and "ONLY executions e3, e4" in user:
            sent["n"] += 1
            if sent["n"] == 1:
                got["executions"][1].pop("answer")
        return got
    m.reply = reply
    out, usage = stages.idea_in_parts("<storyline>invented</storyline>", "system", REQS)
    again = [c["user"] for c in m.calls if "ONLY executions e3, e4" in c["user"]]
    assert len(again) == 2 and "left out: execution e4 in full: its answer" in again[1]
    assert out["executions"][3]["answer"] == FIZ["executions"][3]["answer"]
    assert usage["reasked"] == ["execution e4 in full: its answer (executions, id e4)"]


def test_the_part_checks_name_the_missing_piece():
    plan = [{"id": "e1", "channel": "Radio", "carries": []}, {"id": "e2", "channel": "Outdoor", "carries": []}]
    whole = {"executions": [{"id": "e1", "channel": "Radio", "role": "r", "copy": ["a"], "answer": "b"}]}
    assert stages.missing_fields("d_exec", whole, expect={"batch": plan, "plan": plan}) == \
        ["execution e2 in full: its channel, role, copy, answer (executions, id e2)"]
    assert stages.missing_fields("d_idea", {"campaign_line": "A line.", "idea": "An idea."}) == \
        ["the plan of executions (executions: a list of 3-6, each with id, channel and carries)"]
    assert stages.missing_fields("d_carry", {"executions": [], "messages": [{"req": "r1", "line": "Said here, in full."}]},
                                 expect={"reqs": ["r1", "r2"], "ids": ["e1"]}) == ["the line that carries r2 (messages, req r2)"]
    assert stages.missing_fields("d_plan", {"channel_roles": [], "measurement": [], "timeline": []}) == ["process (a list)"]
    assert stages.missing_fields("d", FIZ) == []   # the whole stage d check is unchanged


# ---- a failed batch keeps the batches before it; no part ever moves to another model -------------------------------------------------


def _live_args(st: Path, out: Path) -> list[str]:
    return ["--prompt-file", str(LIVE / "prompt.txt"), "--doc", f"brief={LIVE / 'brief.md'}", "--stages", str(st), "--client", "Fizzwell",
            "--project", "Lemon and lime relaunch", "--agency", "Napkin", "--images", "off", "--out", str(out), "--no-qa", "--live",
            "--confirm-stages",   # the recipes (on in production) read a stages folder with a-c but not d as a type change that needs new writing
            "--until", "d"]


@pytest.fixture
def fizz_stages(tmp_path):
    st = tmp_path / "stages"
    st.mkdir()
    for f in ("a0_intake.json", "a_requirements.json", "b_storyline.json", "insight_judge.json", "c_territories.json"):
        shutil.copy(LIVE / "stages" / f, st / f)
    return st


def test_a_failed_batch_keeps_the_batches_before_it_and_never_changes_model(monkeypatch, fizz_stages, tmp_path):
    down = lambda part, user: Status503("503 service unavailable") if "ONLY executions e3, e4" in user else None   # noqa: E731
    m = Model(monkeypatch, fail=down, carry=_carry_r20)
    with pytest.raises(L.NoClaudeAvailable) as e:
        run_deck.main(_live_args(fizz_stages, tmp_path / "out"))
    assert e.value.transient is True and e.value.stage == "d"
    assert m.parts() == ["idea", "executions"] + ["executions"] * (1 + stages.TRANSIENT_RETRIES)   # retried on the same model, then stopped
    assert {c["model"] for c in m.calls} == {"claude-opus-5-5"} and {c["effort"] for c in m.calls} == {"high"}
    kept = {p.name for p in fizz_stages.glob("d_part_*.json")}
    assert kept == {"d_part_idea.json", "d_part_exec_1.json"} and not (fizz_stages / "d_idea.json").exists()
    # the next Build: only what was not written is asked for
    m2 = Model(monkeypatch, carry=_carry_r20)
    run_deck.main(_live_args(fizz_stages, tmp_path / "out"))
    assert m2.parts() == ["executions", "executions", "plan", "case", "messages"]
    assert "ONLY executions e3, e4" in m2.calls[0]["user"]
    d = json.loads((fizz_stages / "d_idea.json").read_text())
    assert [x["id"] for x in d["executions"]] == ["e1", "e2", "e3", "e4", "e5"] and d["usage"]["model"] == "claude-opus-5-5"
    assert [p["part"] for p in d["usage"]["parts"] if p.get("kept")] == ["idea", "exec_1"]   # their cost stays in the stage's usage
    assert not list(fizz_stages.glob("d_part_*.json")), "the parts go once the whole stage is written"


def test_a_kept_part_is_used_only_for_the_same_prompt(monkeypatch, tmp_path):
    m = Model(monkeypatch)
    with stages.part_files(tmp_path):
        a = stages._part("idea", "d_idea", "<storyline>one</storyline>" + stages._idea_part_text([]), "system", [])
        stages._part("idea", "d_idea", "<storyline>one</storyline>" + stages._idea_part_text([]), "system", [])
        assert len(m.calls) == 1
        stages._part("idea", "d_idea", "<storyline>two</storyline>" + stages._idea_part_text([]), "system", [])
    assert len(m.calls) == 2 and a["campaign_line"] == FIZ["campaign_line"]


# ---- the message-carry pass --------------------------------------------------------------------------------------------------------


def test_a_message_line_no_work_carries_is_asked_for_again_by_name(monkeypatch):
    m = Model(monkeypatch, carry=_carry_r20)
    out, _ = stages.idea_in_parts("<storyline>invented</storyline>", "system", REQS)
    asked = [c["user"] for c in m.calls if c["part"] == "messages"]
    assert len(asked) == 1
    block = asked[0].split('<part name="messages">')[1]
    assert re.findall(r"^- (r\d+):", block, re.M) == ["r20"], "the re-ask names exactly the line no work carries"
    assert R20_LINE in block
    assert out["message_carry"] == {"asked_again": ["r20"], "placed": ["r20"], "unplaced": []}
    assert R20_LINE in out["executions"][0]["copy"] and stages.unplaced_messages(out, REQS) == []


def test_every_line_carried_makes_no_re_ask(monkeypatch):
    m = Model(monkeypatch)
    real = m.reply

    def reply(part, user):   # this time the batch writes r20's line into e1's copy itself
        got = real(part, user)
        if part == "executions" and "ONLY executions e1, e2" in user:
            got["executions"][0]["copy"].append(R20_LINE)
        return got
    m.reply = reply
    out, _ = stages.idea_in_parts("<storyline>invented</storyline>", "system", REQS)
    assert "messages" not in m.parts() and "message_carry" not in out


@pytest.mark.parametrize("carry", ["ignored", "no_reply"])
def test_a_line_still_not_carried_is_left_for_a_person_not_dropped(monkeypatch, carry):
    fail = (lambda part, user: Status503("503") if part == "messages" else None) if carry == "no_reply" else None
    Model(monkeypatch, fail=fail, carry=lambda user: {"executions": [], "messages": [{"req": "r20", "line": R20_LINE}]})
    out, usage = stages.idea_in_parts("<storyline>invented</storyline>", "system", REQS)   # the stage is still written: never failed for it
    assert out["message_carry"]["unplaced"] == [{"req": "r20", "line": R20_LINE}]
    assert {"req": "r20", "line": R20_LINE} in out["messages"], "the line is kept, so the validator still says it is on no slide"
    assert ("error" in out["message_carry"]) is (carry == "no_reply")


def test_the_recorded_fizzwell_deck_puts_r20_on_the_needs_a_person_list(monkeypatch, tmp_path):
    """Replay offline: the live Fizzwell stage d wrote r20's line in messages and on no work. The deck now lists it for a person, and the
    validator still calls it an error, because no slide (presented or held) carries it."""
    for f in ("PITCH_READY", "SHOW_WORK", "FINISH", "RESERVE"):
        monkeypatch.setattr(spec, f, True)
    monkeypatch.setattr(run_deck.render_pptx, "render", lambda *a, **k: tmp_path / "deck.pptx")
    monkeypatch.setattr(run_deck.render_web, "render", lambda *a, **k: None)
    st = tmp_path / "stages"
    shutil.copytree(LIVE / "stages", st)
    out = tmp_path / "out"
    args = [a for a in _live_args(st, out) if a != "--live"]
    rep = run_deck.main(args[:-1] + ["deck"])
    need = rep["needs_you"]
    assert [(n["kind"], n["req"], n["line"]) for n in need] == [("message_unplaced", "r20", R20_LINE)]
    deck = json.loads((out / "deck.json").read_text())
    listed = [x for x in deck["meta"]["needs_you"] if x["kind"] == "message_unplaced"]   # the reserve rule: the list is data (meta.needs_you)
    assert [x["text"] for x in listed] == [need[0]["text"]] and R20_LINE in listed[0]["text"]
    assert "r20" not in listed[0]["text"], "UAT G5 (113): the person reads the brief's message, never the requirement's id"
    assert "proudly from Northern Ireland" in need[0]["text"] and "TBC" not in need[0]["text"]
    errs = [f for f in json.loads((out / "validation.json").read_text()) if f["check"] == "message_carried" and f["level"] == "error"]
    assert [f["message"].split(":")[0] for f in errs] == ["r20"]
    assert "needs_person" not in [deck["slides"][x].get("role") for x in deck["order"]], "the list is never a slide in the client's file"
    assert need[0]["text"] in (out / "working_notes.md").read_text()
    # package 36: coverage.json no longer calls r20 answered (a slide cites it, none carries its line): it is held, listed, and counted open
    assert listed[0]["text"].startswith("Held: ") and "TBC" not in listed[0]["text"]
    cov = json.loads((out / "coverage.json").read_text())
    row = next(r for r in cov["rows"] if r["id"] == "r20")
    assert row["status"] == "held" and row["line"] == R20_LINE and row["slides"] == []
    assert cov["open"] == sum(1 for r in cov["rows"] if r["status"] in ("unanswered", "held"))
    notes = (out / "working_notes.md").read_text()
    assert "- Message: " in notes and "r20 (message)" not in notes   # UAT RT3: a requirement in words, never its id
