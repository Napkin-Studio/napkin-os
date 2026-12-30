"""start_campaign answers the questions the prompt asks (features/research-questions).

The report is written as before and is not held up by them; each question is
answered after it, from what the run gathered, and lands in asks[<id>] with
asked_in prompt. A question no lens covers searches the web beside the research.
"""

import threading
import time

from napkin.pipeline import ask as ask_mod, campaign

from fakes import FakeModel
from test_no_halt import MiniHost, drive, start

LABELLED = "Brand: Harbour Tonic\nLaunch the tonic in Ireland this spring."
TONIC = ["soft_drinks.carbonates"]
ASKING = LABELLED + " Does TV still carry the category? What did rivals do around the Six Nations?"


def answering(p):
    pid = next(iter(p["pins"]), {}).get("id")
    return {"sentences": [{"text": "The research here speaks to it.", "cites": [pid]}] if pid else [],
            "missing": [], "lens": p["lens"] or "media_spend", "topic": "The question"}


def model(**over):
    return FakeModel({"ask_answer": answering, **over})


def prompt_asks(host):
    return {k: v for k, v in (host.data.get("asks") or {}).items() if v.get("asked_in") == "prompt"}


def test_each_question_in_the_prompt_is_answered_after_the_report(store):
    host = MiniHost(ASKING, categories=TONIC)
    v = drive(start(store, host, model=model()), host)
    assert v["state"] == "done"
    asks = prompt_asks(host)
    assert sorted(a["question"] for a in asks.values()) == ["Does TV still carry the category?",
                                                           "What did rivals do around the Six Nations?"]
    for a in asks.values():
        assert a["in_report"] and not a["in_section"] and a["status"] in ("answered", "partial", "not_found")
    # (that the report does not wait on them: test_the_report_lands_while_the_questions_are_still_answered)
    acts = host.actions()
    assert {"report", "answer", "ask_research", "find_questions"} <= set(acts)
    msgs = host.messages()
    assert any(m.startswith("You asked: “Does TV still carry the category?”") for m in msgs)
    assert any(m.startswith("Your questions:") for m in msgs)


def test_a_question_no_lens_covers_searches_beside_the_research(store):
    host = MiniHost(ASKING, categories=TONIC)
    drive(start(store, host, model=model()), host)
    six = next(a for a in prompt_asks(host).values() if "Six Nations" in a["question"])
    assert six["searched"] and six["searches"] and six["searches"][0]["focus"].startswith("What did rivals do")


def test_a_prompt_with_no_question_runs_as_before(store):
    host = MiniHost(LABELLED, categories=TONIC)
    v = drive(start(store, host, model=model()), host)
    assert v["state"] == "done" and "report" in host.actions()
    assert not host.data.get("asks")
    assert "find_questions" not in host.actions() and "answer" not in host.actions()


def test_a_question_the_prompt_does_not_hold_is_dropped(store):
    def select(p):
        out = FakeModel.r_select(p)
        out["questions"] = [{"text": "What is the weather in Cork?", "quote": "weather in Cork", "lens": "rhythm_moments",
                             "covered": False}]
        return out
    host = MiniHost(LABELLED, categories=TONIC)
    drive(start(store, host, model=model(select=select)), host)
    assert not host.data.get("asks")


def test_the_report_lands_while_the_questions_are_still_answered(store):
    gate = threading.Event()

    def slow(p):
        gate.wait(10)
        return answering(p)
    host = MiniHost(ASKING, categories=TONIC)
    job = start(store, host, model=model(ask_answer=slow))
    t0 = time.monotonic()
    while not (host.data.get("report") and job.view()["stage"] == "answer"):
        assert time.monotonic() - t0 < 20, job.view()
        host.apply(job.reply_change(host.clan()))
        time.sleep(0.01)
    # the report is in the document; the questions are still loading
    assert job.view()["state"] == "running"
    assert {a["status"] for a in prompt_asks(host).values()} == {"pending"}
    gate.set()
    drive(job, host)
    assert "pending" not in {a["status"] for a in prompt_asks(host).values()}


def test_a_question_still_unanswered_at_the_deadline_is_written_not_answered(store, monkeypatch):
    gate = threading.Event()

    def stuck(p):
        gate.wait(5)
        return answering(p)
    host = MiniHost(ASKING, categories=TONIC)
    v = drive(start(store, host, model=model(ask_answer=stuck), answer_wait=0.3), host)
    gate.set()
    assert v["state"] == "done"
    for a in prompt_asks(host).values():
        assert a["status"] == "not_answered" and a["why"] == "it ran out of time"
    assert any("not answered in time" in m for m in host.messages())


def test_a_question_whose_answer_fails_is_its_own_gap(store, monkeypatch):
    def boom(self, progress=None, prefetch=None):
        raise RuntimeError("no")
    monkeypatch.setattr(ask_mod.Asker, "run", boom)
    host = MiniHost(ASKING, categories=TONIC)
    v = drive(start(store, host, model=model()), host)
    assert v["state"] == "done" and host.data.get("report")
    for a in prompt_asks(host).values():
        assert a["status"] == "not_answered" and "RuntimeError" in a["why"]


def test_the_run_counts_the_answer_stage():
    assert campaign.STAGES[-2:] == ["report", "answer"]


class StrictHost(MiniHost):
    """Refuses a change whole when it appends a fact or source the document holds with different content,
    as napkin-host does ("shared/facts.yaml already holds f_… with different content")."""

    def __init__(self, *a, **kw):
        super().__init__(*a, **kw)
        self.sources, self.refused_why = [], []
        self.refuse = self._clash

    def _clash(self, ch):
        held = {f["id"]: f for f in self.facts}
        for f in ch.get("facts_append") or []:
            if f["id"] in held and held[f["id"]] != f:
                self.refused_why.append(f["id"])
                return True
        return False


def test_two_questions_whose_searches_find_the_same_fact_both_land(store):
    """Local run 2026-12-03: both questions searched the same lens, pinned the same fact under one id with
    different content, and the host refused the second answer whole; it stayed pending."""
    def select(p):
        out = FakeModel.r_select(p)
        for q in out["questions"]:
            q["lens"], q["covered"] = "media_spend", False  # both search the same lens, early
        # the run itself leaves media out, so what the two searches find is new to the document
        out["lenses"] = [{"lens": "media_spend", "run": False, "skip_markets": [], "reason": "Media is asked about only."}]
        return out
    def staggered(p):  # the answers land in separate polls, as they do live
        if "TV" in p["question"]:
            time.sleep(0.6)
        return answering(p)
    host = StrictHost(ASKING, categories=TONIC)
    v = drive(start(store, host, model=model(select=select, ask_answer=staggered)), host)
    assert v["state"] == "done"
    asks = prompt_asks(host)
    assert len(asks) == 2 and "pending" not in {a["status"] for a in asks.values()}, asks
    assert not host.refused_why


def test_what_the_questions_write_meets_the_research_schema(store):
    """Local run 2026-12-03: the answer stage's chat message (stage answer) was not in schema.json's stage
    enum, so the host refused the run's last change whole and the last answer never landed. The document
    after a run with questions, and every fact it pinned, must meet the app's schemas."""
    import json
    from pathlib import Path
    import jsonschema
    root = Path(__file__).resolve().parents[2] / "app/templates/campaign-research"
    host = MiniHost(ASKING, categories=TONIC)
    drive(start(store, host, model=model()), host)
    assert {m.get("stage") for m in host.data["intake"]["messages"].values()} >= {"select", "report", "answer"}
    errs = [f"{'/'.join(map(str, e.path))}: {e.message}"
            for e in jsonschema.Draft7Validator(json.loads((root / "schema.json").read_text())).iter_errors(host.data)]
    assert not errs, errs[:5]
    facts = jsonschema.Draft7Validator(json.loads((root / "facts.schema.json").read_text()))
    bad = [e.message for e in facts.iter_errors({"facts": host.facts})] if "facts" in json.loads(
        (root / "facts.schema.json").read_text()).get("properties", {}) else []
    assert not bad, bad[:5]


def test_each_question_is_its_own_field_so_a_follow_up_never_contests_the_runs_answers():
    """Local run 2026-12-03: a follow-up asked while the run answered the prompt's questions read `asks` whole;
    the run then wrote another question in it, and the host (which judges a stale write field by field
    against what was read) held the follow-up's answer as a contest. Each question is now its own field."""
    from napkin.doc import address, field_paths, read_of
    before = {"asks": {"ask_RUN1": {"status": "pending"}}}
    follow_up = {"asks": {"ask_NEW1": {"status": "answered"}}}
    assert field_paths(follow_up) == ["asks.ask_NEW1"] and address("asks.ask_NEW1") == "asks[ask_NEW1]"
    read = read_of(before, follow_up)
    assert read == {"asks.ask_NEW1": None}
    # what the host compares for the follow-up: only its own question, which the run never writes
    after_run = {"asks": {"ask_RUN1": {"status": "answered"}}}
    assert all(read[k] == read_of(after_run, follow_up)[k] for k in read)
