"""A brief never ends empty, and every part is filled (feature brief-lost-drafts, WP02; the owner's D8 and D9, 4 Dec 2026).

Rule A: a thin ask ("brief", a keyboard mash, a client's name and no more) gets clarifying questions before any drafting,
on intake's question card, and the job waits for the answer; with nobody to ask, or nobody answering, it ends
`cancelled` with reason `needs_ask`, having written nothing. Rule B: every other ask gets all its parts proposed; what the
draft leaves out is asked for once more and the names fall back to code. A whole draft that fails is written again in
three smaller groups (D9); only a real outage ends `failed`, saying so."""

import inspect
import json
import threading
from types import SimpleNamespace

import pytest

from napkin.brief import checks, fix, intake, planned
from napkin.brief.fields import KEYS, filled, get
from napkin.brief.fix import FixPartsJob
from napkin.brief.job import BriefJob
from napkin.brief.planned import PlannedBriefJob

from conftest import Server
from test_brief import Host, check_change_rules, post, retrieval, run
from test_planned_brief import EVERYTHING, THIN, planned_model

MASH = "sdkfjh qwpoeiru zmxnvb"
REQUIRED = [k for k in KEYS if k != "open_questions"]


def server(tmp_path, m, **kw):
    return Server(tmp_path, model=m, retrieval=retrieval(),
                  settings_kw={"brief_flow": "planned", "brief_research_max": 1, "runlog_dir": str(tmp_path / "runs"),
                               **kw})


def notes(tmp_path, what):
    evs = [json.loads(x) for f in (tmp_path / "runs").rglob("*.jsonl") for x in f.read_text().splitlines()]
    return [e for e in evs if e["ev"] == "note" and e["what"] == what]


def empty_parts(data):
    return [k for k in REQUIRED if not filled(get(data, k))]


def purposes(m):
    return [p for p, _, _ in m.calls]


# -- Rule B: the prompts ------------------------------------------------------------------------------------------------
def test_the_draft_and_fix_prompts_never_ask_for_a_null_part():
    for text in (planned.DRAFT_SYSTEM, fix.FIX_NOTE):
        assert "Return null" not in text
        assert "Every part" in text and "never null" in text and 'basis\n"assumption"' in text.replace(
            'basis "assumption"', 'basis\n"assumption"')


# -- Rule B: a draft that leaves parts out ------------------------------------------------------------------------------
def test_a_draft_that_returns_null_for_eighteen_parts_ends_done_with_every_part_written(tmp_path):
    m = planned_model({})
    whole = m.overrides["draft_brief_whole"]
    first = {"n": 0}
    dropped = [k for k in REQUIRED if k not in ("client", "audience", "insight", "competitor_context", "mandatories")][:18]

    def draft(p):
        out = whole(p)
        first["n"] += 1
        if first["n"] == 1:
            for k in dropped:
                out[k] = None
        return out
    m.overrides["draft_brief_whole"] = draft
    s = server(tmp_path, m)
    try:
        host = Host()
        replies = run(s, host, inp={"prompt": THIN, "attachments": []})
    finally:
        s.stop()
    assert replies[-1]["job"]["state"] == "done"
    assert empty_parts(host.data) == []
    late = notes(tmp_path, "parts_filled_late")
    assert len(late) == 1 and set(late[0]["parts"]) == set(dropped) and late[0]["by_code"] == []
    fill_call = [p for p, payload, _ in m.calls if p == "draft_brief_whole"]
    assert len(fill_call) == 2, "one fill call, for the left-out parts only"
    check_change_rules(host)


def test_the_names_fall_back_to_code_when_no_writer_gives_them(tmp_path):
    m = planned_model({})
    whole = m.overrides["draft_brief_whole"]

    def draft(p):
        out = whole(p)
        out["client"] = out["project_name"] = None
        return out
    m.overrides["draft_brief_whole"] = draft
    s = server(tmp_path, m)
    try:
        host = Host()
        clan = host.clan
        host.clan = lambda: {**clan(), "workspace_client": {"id": "cli_1", "name": "Brewline"}}
        replies = run(s, host, inp={"prompt": THIN, "attachments": []})
    finally:
        s.stop()
    assert replies[-1]["job"]["state"] == "done"
    assert host.data["client"] in ("Brewline", f"{checks.MARK} Brewline")
    assert host.data["project_name"].endswith("Brewline brief")
    assert notes(tmp_path, "parts_filled_late")[0]["by_code"] == ["client", "project_name"]


# -- D9: the fallback, end to end ---------------------------------------------------------------------------------------
def test_a_failed_whole_draft_is_written_again_in_three_groups_and_every_part_is_filled(tmp_path):
    """F35: the old fallback (the field writers) could not write the captured-class parts, and skipped the marks and
    checks. The three group drafts go through the same cleaner and the same review as the whole draft."""
    m = planned_model({})
    whole = m.overrides["draft_brief_whole"]
    groups = []

    def draft(p):
        if "brief_so_far" not in p and "brief" not in p:
            return "not json at all"  # the whole draft fails, on every try
        if "brief_so_far" in p:
            groups.append(sorted(p["parts"]))
        return whole(p)
    m.overrides["draft_brief_whole"] = draft
    s = server(tmp_path, m)
    try:
        host = Host()
        replies = run(s, host, inp={"prompt": THIN, "attachments": []})
    finally:
        s.stop()
    assert replies[-1]["job"]["state"] == "done"
    assert len(notes(tmp_path, "draft_whole_failed")) == 1 and len(groups) == 3
    assert sorted(k for g in groups for k in g) == sorted(KEYS), "every open part is in exactly one group"
    assert empty_parts(host.data) == [], "all parts written, the captured-class ones included (F35)"
    marked = [k for k in REQUIRED if str(get(host.data, k) if not isinstance(get(host.data, k), list)
                                         else get(host.data, k)[0]).startswith(checks.MARK)]
    assert marked, "an assumed part carries the stored mark, as on the whole-draft path"
    for k in REQUIRED:
        v = get(host.data, k)
        for t in (v if isinstance(v, list) else [v]):
            assert checks.placeholder_in(str(t)[len(checks.MARK):] if str(t).startswith(checks.MARK) else str(t)) is None, (k, t)
    assert "review_brief" in purposes(m), "the same review reads it"
    assert not any(p.startswith("draft_") and p != "draft_brief_whole" for p in purposes(m)), "no field writer runs"
    check_change_rules(host)


def test_a_service_that_answers_no_draft_call_ends_failed_and_keeps_what_was_read(tmp_path):
    m = planned_model({})
    m.overrides["draft_brief_whole"] = lambda p: "not json at all"
    s = server(tmp_path, m)
    try:
        host = Host()
        replies = run(s, host, inp={"prompt": THIN, "attachments": []})
    finally:
        s.stop()
    last = replies[-1]
    assert last["job"]["state"] == "failed"
    assert last["job"]["error"]["message"] == planned.OUTAGE
    assert host.data.get("materials") and host.data.get("capture"), "what was read is kept"
    assert "review_brief" not in purposes(m) and len(notes(tmp_path, "judge_skipped")) == 1
    assert not any(p.startswith("judge_") for p in purposes(m)), "never the field-by-field judge"


# -- Rule A: a thin ask -------------------------------------------------------------------------------------------------
@pytest.mark.parametrize("ask", ["brief", MASH, "Brewline"])
def test_a_thin_ask_with_intake_off_ends_needs_ask_having_written_nothing(tmp_path, ask):
    m = planned_model({})
    s = server(tmp_path, m)
    try:
        host = Host()
        replies = run(s, host, inp={"prompt": ask, "attachments": []})
    finally:
        s.stop()
    job = replies[-1]["job"]
    assert job["state"] == "cancelled" and job["reason"] == "needs_ask"
    assert job["error"] == {"type": "needs_ask", "message": intake.NEEDS_ASK}
    assert replies[-1]["result"]["summary"] == intake.NEEDS_ASK
    assert set(purposes(m)) <= {"capture", "scorecard"}, "the capture is the only work: no plan, research or draft"
    assert host.changes == [] and host.data == {}, "nothing is written"
    assert len(notes(tmp_path, "needs_ask")) == 1


def test_the_one_line_ask_is_not_thin_and_drafts_every_part(tmp_path):
    m = planned_model({})
    s = server(tmp_path, m)
    try:
        host = Host()
        replies = run(s, host, inp={"prompt": THIN, "attachments": []})
    finally:
        s.stop()
    assert replies[-1]["job"]["state"] == "done" and empty_parts(host.data) == []
    assert not notes(tmp_path, "thin_ask")


def test_an_attachment_or_a_written_part_is_never_thin():
    assert not intake.thin({}, attachments=1)
    assert not intake.thin({}, held_parts=1)
    assert not intake.thin({}, facts=3)
    fact = {"key": "objective", "value": "More under-30s in the cafés this summer", "status": "fact"}
    assert not intake.thin({"c": fact}, words=3)
    assert intake.thin({"c": {**fact, "status": "assumption"}}, words=3)
    assert intake.thin({"c": {**fact, "value": "Brewline"}}, ["Brewline"], words=1)
    assert intake.thin({"c": {**fact, "value": "Brewline Coffee"}}, ["Brewline Coffee"], words=2)
    assert not intake.thin({"c": {**fact, "status": "assumption"}}, words=20), "a long ask the capture read is not thin"
    assert intake.thin({}, words=40), "nothing the capture could read, however long: a mash"
    assert intake.thin({"c": {**fact, "status": "assumption", "value": "Brewline"}}, ["Brewline"], words=30), \
        "an inference that is only the client's name is not something to build on"


def _answer(s, host, answers, seen):
    def go(body):
        job = body["job"]
        if job["state"] != "needs_input" or seen:
            return
        seen.append(job)
        st, rb = post(s, "answer_question", {"job_id": job["id"], "questions_id": job["questions_id"],
                                             "answers": answers}, host.clan())
        seen.append((st, rb))
        if st == 200:
            host.apply(rb["change"])
    return go


def test_a_thin_ask_with_intake_on_asks_first_and_an_answer_drafts_every_part(tmp_path):
    m = planned_model({})
    s = server(tmp_path, m, brief_intake_wait=30)
    seen = []
    try:
        host = Host()
        go = _answer(s, host, {"q_for": "Brewline's oat iced latte launch: get under-30s in Dublin to try it this summer",
                               "q_who": None, "q_musts": None}, seen)
        replies = run(s, host, inp={"prompt": "brief", "attachments": [], "intake": True}, on_reply=go)
    finally:
        s.stop()
    asked = seen[0]
    assert [q["id"] for q in asked["questions"]] == ["q_for", "q_who", "q_musts"]
    assert asked["questions"][0]["skippable"] is False and all(q["skippable"] for q in asked["questions"][1:])
    assert asked["stage"] == "extract", "asked before anything is planned"
    assert seen[1][0] == 200
    assert replies[-1]["job"]["state"] == "done" and empty_parts(host.data) == []
    assert any(m_.get("name") == intake.NAME for m_ in host.data["materials"].values()), "the answer is a material"
    assert "plan_brief" in purposes(m)
    asks = [r for r in replies if r["job"]["state"] == "needs_input"]
    assert {r["job"]["questions_id"] for r in asks} == {asked["questions_id"]}, "intake does not ask a second time"
    check_change_rules(host)


def test_the_first_thin_question_cannot_be_skipped(tmp_path):
    m = planned_model({})
    s = server(tmp_path, m, brief_intake_wait=30)
    seen = []
    try:
        host = Host()
        go = _answer(s, host, {"q_for": "  ", "q_who": "Commuters"}, seen)
        st, body = post(s, "draft_brief", {"prompt": "brief", "attachments": [], "intake": True}, host.clan())
        jid = body["job"]["id"]
        for _ in range(500):
            st, body = post(s, "job_status", {"job_id": jid}, host.clan())
            if body["job"]["state"] == "needs_input":
                break
        go(body)
        post(s, "cancel_job", {"job_id": jid}, host.clan())
    finally:
        s.stop()
    st, rb = seen[1]
    assert st == 400 and "q_for needs an answer" in json.dumps(rb)


def test_a_thin_ask_nobody_answers_ends_needs_ask_not_a_draft_of_guesses(tmp_path, monkeypatch):
    monkeypatch.setattr(planned, "THIN_WAIT", 0.3)
    m = planned_model({})
    s = server(tmp_path, m, brief_intake_wait=0.3)
    try:
        host = Host()
        replies = run(s, host, inp={"prompt": MASH, "attachments": [], "intake": True})
    finally:
        s.stop()
    assert "needs_input" in [r["job"]["state"] for r in replies]
    job = replies[-1]["job"]
    assert job["state"] == "cancelled" and job["reason"] == "needs_ask"
    assert set(purposes(m)) <= {"capture", "scorecard"} and host.data == {}
    assert notes(tmp_path, "intake_wait")[0]["outcome"] == "unanswered"


# -- the fallback is safe -----------------------------------------------------------------------------------------------
def test_overrides_keep_their_parents_signatures():
    """F34: PlannedBriefJob._steer_points took (v, answers) where BriefJob's judge calls it with (live, answers, note)."""
    for cls in (PlannedBriefJob, FixPartsJob):
        parent = cls.__mro__[1]
        for name, fn in vars(cls).items():
            if name == "__init__" or not callable(fn) or not hasattr(parent, name):
                continue
            assert inspect.signature(fn) == inspect.signature(getattr(parent, name)), f"{cls.__name__}.{name}"
    assert "_steer_points" not in vars(PlannedBriefJob), "the field writers' _steer_points is BriefJob's own"


def test_a_job_with_nothing_drafted_never_reaches_the_field_by_field_judge(monkeypatch):
    called = []
    monkeypatch.setattr(BriefJob, "stage_judge", lambda self: called.append(self))
    rl = SimpleNamespace(note=lambda *a, **k: called.append(("note", a)))
    for cls in (PlannedBriefJob, FixPartsJob):
        job = cls.__new__(cls)
        job.whole, job.caps = {}, SimpleNamespace(runlog=rl)
        assert job.stage_judge() is None
    assert not [c for c in called if not isinstance(c, tuple)], "BriefJob.stage_judge was called"


# -- a passing model error never loses the brief (limit tests F36/F38) --------------------------------------------------
def test_a_passing_model_error_is_asked_again_with_a_growing_wait_and_then_gives_up():
    from napkin.brief.job import BACKOFF, PatientModel
    from napkin.model import ModelError
    waits, calls = [], []

    class Flaky:
        model_id = "m"

        def __init__(self, errors):
            self.errors = list(errors)

        def structured(self, purpose, system, payload, schema, max_tokens=None, **kw):
            calls.append((purpose, max_tokens))
            if self.errors:
                raise ModelError("x", self.errors.pop(0))
            return {"ok": True}
    log = SimpleNamespace(note=lambda *a, **k: None)
    pm = PatientModel(Flaky(["rate_limited", "server", "overloaded"]), None, lambda: log, sleep=waits.append)
    assert pm.structured("capture", "s", {}, {}, max_tokens=12000) == {"ok": True} and waits == list(BACKOFF)
    assert pm.model_id == "m", "everything else is the model's own"
    waits.clear()
    pm = PatientModel(Flaky(["timeout", "timeout", "timeout"]), None, lambda: log, sleep=waits.append)
    with pytest.raises(ModelError):
        pm.structured("plan_brief", "s", {}, {})
    assert waits == list(BACKOFF[:2]), "a time-out is tried at most twice more"
    calls.clear()
    pm = PatientModel(Flaky(["truncated"]), None, lambda: log, sleep=waits.append)
    assert pm.structured("capture", "s", {}, {}, max_tokens=12000) == {"ok": True}
    assert calls == [("capture", 12000), ("capture", 24000)], "a cut-off reply gets twice the room once"
    calls.clear()
    pm = PatientModel(Flaky(["truncated"]), None, lambda: log, sleep=waits.append)
    with pytest.raises(ModelError):
        pm.structured("draft_brief_whole", "s", {}, {}, max_tokens=16000)  # the draft gives itself room, and says so
    for kind in ("invalid_output", "refusal", "auth"):
        pm = PatientModel(Flaky([kind]), None, lambda: log, sleep=waits.append)
        with pytest.raises(ModelError):
            pm.structured("capture", "s", {}, {})


# -- Finish the brief: a run cut short, then only the empty parts written (UAT 2026-12-21, #565) -------------------------
class _Restart(Exception):
    pass


def _cut_short(tmp_path):
    """A brief as a service restart leaves it: the material read, what it says written, and the draft never reached."""
    m, gone = planned_model({}), threading.Event()
    whole = m.overrides["draft_brief_whole"]
    m.overrides["draft_brief_whole"] = lambda p: gone.wait(20) and whole(p)
    s = server(tmp_path / "first", m)

    def restart(body):
        if body["job"]["stage"] == "draft":
            raise _Restart
    host = Host()
    try:
        with pytest.raises(_Restart):
            run(s, host, inp={"prompt": EVERYTHING, "attachments": []}, on_reply=restart)
    finally:
        s.stop()
        gone.set()
    return host, {k: get(host.data, k) for k in REQUIRED if filled(get(host.data, k))}


def test_finish_writes_only_the_empty_parts_and_keeps_every_written_one(tmp_path):
    host, kept = _cut_short(tmp_path)
    assert kept and empty_parts(host.data), "part of a brief, as the person found it"
    assert not [d for d in host.chain if d["action"] == "review"], "no review: how the host knows the draft never finished"
    seen, planned, m = [], {}, planned_model({})
    plan = m.overrides["plan_brief"]
    m.overrides["plan_brief"] = lambda p: planned.update(p) or {**plan(p), "ask_client": []}
    whole = m.overrides["draft_brief_whole"]
    # a writer that rewrites everything it is shown: the kept parts are not the writer's to give
    m.overrides["draft_brief_whole"] = lambda p: seen.append(p) or whole(p)
    s = server(tmp_path, m)
    try:
        before = len(host.chain)
        replies = run(s, host, inp={"prompt": EVERYTHING, "attachments": [], "only_empty": True})
    finally:
        s.stop()
    last = replies[-1]
    assert last["job"]["state"] == "done" and last["job"]["redraft"] is True, "it runs in place, as a redraft does"
    assert empty_parts(host.data) == []
    assert {k: get(host.data, k) for k in kept} == kept
    assert set(seen[0]["parts"]) == set(KEYS) - set(kept), "the writer is asked for the empty parts (and the open questions)"
    assert seen[0]["brief"] == planned["brief"] == kept, "and it and the planner read what is written"
    assert {last["result"]["fields"][k]["state"] for k in kept} == {"kept"}
    new = host.chain[:len(host.chain) - before]
    wrote = {t.split("#", 1)[1] for d in new if d["action"] in ("draft", "propose", "extract") for t in d["targets"]}
    assert not wrote & set(kept)
    review = [d for d in new if d["action"] == "review"]
    assert len(review) == 1 and "incomplete" not in review[0], "a finished draft no longer holds the lock"
    check_change_rules(host)


def test_finish_is_refused_when_nothing_is_empty_or_the_flag_is_not_a_flag(tmp_path):
    m = planned_model({})
    s = server(tmp_path, m)
    try:
        host = Host()
        run(s, host, inp={"prompt": THIN, "attachments": []})
        st, body = post(s, "draft_brief", {"prompt": THIN, "attachments": [], "only_empty": True}, host.clan())
        assert st == 400 and "already written" in json.dumps(body)
        st, body = post(s, "draft_brief", {"prompt": THIN, "attachments": [], "only_empty": "yes"}, Host().clan())
        assert st == 400 and "only_empty" in json.dumps(body)
    finally:
        s.stop()


def test_a_review_of_a_brief_with_parts_still_empty_says_so(tmp_path):
    """The service answers the draft for some parts and never for the rest: the job fails, and the record says the
    brief is not finished, so the host does not offer the lock on it."""
    m = planned_model({})
    whole = m.overrides["draft_brief_whole"]

    def draft(p):
        return {**whole(p), "insight": None, "media_roles": None}
    m.overrides["draft_brief_whole"] = draft
    s = server(tmp_path, m)
    try:
        host = Host()
        replies = run(s, host, inp={"prompt": THIN, "attachments": []})
    finally:
        s.stop()
    assert replies[-1]["job"]["state"] == "failed" and empty_parts(host.data) == ["insight", "media_roles"]
    (review,) = [d for d in host.chain if d["action"] == "review"]
    assert review["incomplete"] is True


# -- how long a question waits (#567) ------------------------------------------------------------------------------------
def test_a_question_waits_half_an_hour_and_never_longer():
    from napkin.brief import job as J
    from napkin.config import Settings
    assert Settings.__dataclass_fields__["brief_intake_wait"].default == J.ASK_MAX == 1800
    assert J.ASK_MAX * 2 <= J.STAGE_TIMEOUT, "the stage that asks still has as long again to do its work"


@pytest.mark.parametrize("wait,longest", [(1800, 1800), (600, 1800), (900, 1800), (30, 90)])
def test_wait_for_me_never_takes_a_wait_past_the_longest(monkeypatch, wait, longest):
    from napkin.brief import job as J
    now = [1000.0]
    monkeypatch.setattr(J.time, "monotonic", lambda: now[0])
    job = BriefJob.__new__(BriefJob)
    job.lock = threading.RLock()
    job.state, job.doc, job.id, job.unattended = "running", "doc", "job_1", False

    class Cond:  # each wait: press "Wait for me" for as long as it adds time, then let it run out
        def wait(self, timeout):
            for _ in range(9):
                job.answer({}, {"questions_id": job.questions_id, "extend": True})
            job.longest = job.ask_end - 1000.0
            now[0] = job.ask_end

        def notify_all(self):
            pass
    job.cond = Cond()
    answers, timed_out = job.ask([{"id": "q_a", "text": "x"}], wait)
    assert timed_out and answers == {} and job.longest == longest and job.state == "running"


def test_the_app_declares_every_part_a_finished_draft_writes():
    """The host holds the lock by the schema's list (os-layer §7.2 item 7), so the list and KEYS move together."""
    from conftest import REPO
    schema = json.loads((REPO / "app/templates/brief-maker/schema.json").read_text())
    assert schema["x-clan-drafted"]["task"] == "draft_brief"
    assert sorted(schema["x-clan-drafted"]["parts"]) == sorted(REQUIRED)
