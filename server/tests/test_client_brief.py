"""Brief Maker's client mode (features/brief-client-mode): the template, the gap check and the hand-off.

The template is data (app/templates/brief-maker/client-template.json), validated against the capture keys, the
scorecard dimensions and the brief's fields. The check is the agency side's own judge and questions: one scorecard
call when asked (a fake model here), the questions by rule, deduped, and an answered question never asked again.
The hand-off is two client files the unchanged draft_brief reads."""

import copy
import json
import re
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest

from napkin import registry
from napkin.brief import client_brief as cb
from napkin.brief import intake
from napkin.brief.capture import SCORECARD_DIMENSIONS, build_materials
from napkin.util import TaskError

REPO = Path(__file__).resolve().parents[2]
TEMPLATE_FILE = REPO / "app" / "templates" / "brief-maker" / "client-template.json"
PAGE = REPO / "app" / "templates" / "brief-maker" / "index.html"


def template():
    return json.loads(TEMPLATE_FILE.read_text())


class FakeView:
    """A CaptureView whose model answers the scorecard with the verdicts given, and counts its calls."""

    def __init__(self, verdicts=None, fail=False):
        self.calls, self.verdicts, self.fail = [], verdicts or {}, fail
        self.model = self

    def structured(self, purpose, system, payload, schema, max_tokens=None, **_):
        self.calls.append((purpose, payload))
        if self.fail:
            raise RuntimeError("the model is down")
        assert purpose == "scorecard" and "BetterBriefs" in system
        text = payload["materials"][0]["text"]
        return {"dimensions": [{"dimension": d, "verdict": self.verdicts.get(d, "pass"), "evidence": None,
                                "material_id": None, "fix": None if self.verdicts.get(d, "pass") == "pass" else f"Fix {d}."}
                               for d in SCORECARD_DIMENSIONS],
                "single_mindedness": {"verdict": "single", "split_into": []},
                "summary": f"Judged {len(text)} characters."}


FULL = {
    "brand": "Harbour Tonic, from Harbour Drinks. Midweek sales fell 12% in a year.",
    "problem": "Midweek drinkers are switching to low-alcohol beer. We will not cut the price.",
    "objectives": "Grow midweek volume by 8% from 1.2m litres by Q4 2026.",
    "audience": "Thirty-somethings who host friends on a Wednesday and want something grown-up without the hangover.",
    "message": "The grown-up midweek drink. Half the sugar of the leading tonic.",
    "market": "Low-alcohol beer brands are taking the midweek moment.",
    "judged": "We judge ideas on whether they own midweek; the marketing director signs off.",
    "budget": "€400k including media, excluding VAT. Live 1 March 2026. One TV ad and social cutdowns.",
    "mandatories": "The legal line on alcohol content must appear.",
    "tone": "Warm, dry wit; the green bottle.",
}


def check(sections=None, answers=None, score=True, view=None, tpl=None):
    view = view or FakeView()
    out = cb.check(view, {"template": tpl or template(), "sections": sections or {}, "answers": answers or {},
                          "score": score})
    return out, view


def by_id(out):
    return {s["id"]: s for s in out["sections"]}


# ── the template ─────────────────────────────────────────────────────────────

def test_the_repo_template_is_valid_and_marked_as_a_seed():
    t = cb.validate(template())
    assert "seed" in t["source"] and "Laurence" in t["source"]
    assert t["sections"] and len({s["id"] for s in t["sections"]}) == len(t["sections"])
    claimed = {d for s in t["sections"] for d in s["rubric_dimensions"]} | set(t["whole_brief"])
    assert claimed == set(SCORECARD_DIMENSIONS), "every BetterBriefs dimension is judged somewhere"
    assert any(s.get("named") == "client" for s in t["sections"])


def test_the_page_holds_the_same_template():
    m = re.search(r'<script type="application/json" id="clientTemplate">(.*?)</script>', PAGE.read_text(), re.S)
    assert m, "index.html carries the template in script#clientTemplate"
    assert json.loads(m.group(1)) == template(), "copy client-template.json into script#clientTemplate in index.html"


@pytest.mark.parametrize("mutate,says", [
    (lambda t: t.pop("sections"), "sections"),
    (lambda t: t.update(sections=[]), "sections"),
    (lambda t: t.update(version=0), "version"),
    (lambda t: t.update(source=" "), "source"),
    (lambda t: t.update(colour="red"), "unknown keys"),
    (lambda t: t["sections"][1].update(id="brand"), "used twice"),
    (lambda t: t["sections"][0].update(id="Brand Section"), "lowercase id"),
    (lambda t: t["sections"][0].pop("asks"), "lacks asks"),
    (lambda t: t["sections"][0].update(capture_keys=["vibes"]), "capture_keys names vibes"),
    (lambda t: t["sections"][0].update(rubric_dimensions=["charm"]), "rubric_dimensions names charm"),
    (lambda t: t["sections"][0].update(maps_to=["slogan"]), "maps_to names slogan"),
    (lambda t: t["sections"][0].update(required="yes"), "required"),
    (lambda t: t["sections"][0].update(named="agency"), "named"),
    (lambda t: t["sections"][0].update(colour="red"), "unknown keys"),
    (lambda t: t.update(whole_brief=["charm"]), "whole_brief"),
])
def test_a_malformed_template_is_refused_naming_what_is_wrong(mutate, says):
    t = template()
    mutate(t)
    with pytest.raises(TaskError) as e:
        cb.validate(t)
    assert e.value.etype == "invalid_input" and says in e.value.message


def test_new_sections_drop_in_without_code():
    """Laurence's sections replace the seed: any ids, titles and count; the check follows the data."""
    t = template()
    t["sections"] = [
        {"id": "ask", "title": "The ask", "asks": "What do you need?", "required": True, "guidance": "",
         "maps_to": ["background"], "capture_keys": ["business_problem", "objective"],
         "rubric_dimensions": ["objectives_quality", "strategic_clarity"]},
        {"id": "people", "title": "The people", "asks": "Who is it for?", "required": False, "guidance": "",
         "maps_to": ["audience"], "capture_keys": ["target_audience"], "rubric_dimensions": ["audience_vividness"]},
    ]
    t["whole_brief"] = []
    out, view = check({"ask": "Grow midweek volume by 8% by Q4."}, tpl=t,
                      view=FakeView({"objectives_quality": "vague"}))
    assert [s["id"] for s in out["sections"]] == ["ask", "people"]
    assert by_id(out)["ask"]["verdict"] == "vague" and by_id(out)["ask"]["fix"] == "Fix objectives_quality."
    # dimensions no section claims are judged at the brief level
    assert {d["dimension"] for d in out["brief"]} == set(SCORECARD_DIMENSIONS) - {
        "objectives_quality", "strategic_clarity", "audience_vividness"}


# ── the gap check ────────────────────────────────────────────────────────────

def test_sections_take_the_worst_verdict_of_their_dimensions_and_an_empty_one_is_missing():
    sections = {k: v for k, v in FULL.items() if k != "market"}
    out, view = check(sections, view=FakeView({"audience_vividness": "vague", "evaluation_criteria": "missing"}))
    s = by_id(out)
    assert len(view.calls) == 1, "one model call: the scorecard"
    assert s["audience"]["verdict"] == "vague" and s["audience"]["fix"] == "Fix audience_vividness."
    assert s["audience"]["dimensions"][0]["label"] == "Audience"
    # a written section the judge finds wanting is vague, never missing: the words are there
    assert s["judged"]["verdict"] == "vague" and s["judged"]["fix"] == "Fix evaluation_criteria."
    assert s["objectives"]["verdict"] == "pass" and s["objectives"]["fix"] is None
    assert s["tone"]["verdict"] == "pass", "a written section no dimension judges passes"
    market = next(x for x in template()["sections"] if x["id"] == "market")
    assert s["market"]["verdict"] == "missing" and s["market"]["fix"] == market["asks"] and not s["market"]["written"]
    assert [d["dimension"] for d in out["brief"]] == ["language"]
    assert out["scored"] is True and out["single_mindedness"]["verdict"] == "single"
    assert out["ready"] is False, "a vague section is not ready to send"


def test_the_scorecard_reads_only_the_composed_brief():
    out, view = check({"brand": FULL["brand"], "audience": FULL["audience"]})
    (purpose, payload), = view.calls
    (mat,) = payload["materials"]
    assert mat["name"] == cb.NAME and mat["text"] == out["handoff"]["client_brief"]["text"]
    assert "## The brand and where it stands" in mat["text"] and FULL["audience"] in mat["text"]
    assert "The problem to solve" not in mat["text"], "an empty section is not sent"


def test_without_score_there_is_no_model_call_and_written_sections_are_unchecked():
    out, view = check({"brand": FULL["brand"]}, score=False)
    assert view.calls == [] and out["scored"] is False
    assert by_id(out)["brand"]["verdict"] == "unchecked" and by_id(out)["problem"]["verdict"] == "missing"
    assert by_id(out)["problem"]["fix"].endswith("?") and by_id(out)["brand"]["fix"] is None and out["brief"] == []


def test_nothing_written_asks_no_model():
    out, view = check({}, score=True)
    assert view.calls == [] and out["scored"] is False and out["handoff"]["client_brief"] is None
    assert "nothing to judge" in out["note"] and out["ready"] is False


def test_a_failed_scorecard_leaves_the_rules_standing():
    out, view = check({"brand": FULL["brand"]}, view=FakeView(fail=True))
    assert len(view.calls) == 1 and out["scored"] is False and "could not be made" in out["note"]
    assert out["questions"], "the questions are by rule and still there"


def test_an_empty_brief_asks_what_intake_asks_in_its_order_then_the_core_items():
    out, _ = check({}, score=False)
    ids = [q["id"] for q in out["questions"]]
    intake_ids = [f"q_{k}" for k in intake.KEYS]
    assert [i for i in ids if i in intake_ids] == intake_ids, "intake's questions, in intake's order"
    assert {"q_core_business_problem", "q_core_key_message", "q_core_evaluation_criteria",
            "q_core_decision_makers"} <= set(ids)
    # core items intake already asks about are not asked twice in other words
    assert not {"q_core_objective", "q_core_target_audience", "q_core_budget", "q_core_timeline",
                "q_core_mandatories", "q_core_success_metrics"} & set(ids)
    pri = [q["priority"] for q in out["questions"]]
    assert pri == sorted(pri, key=cb.PRIORITY.get), "blockers first"
    texts = [q["text"] for q in out["questions"]]
    assert len(texts) == len(set(texts))
    # each question sits with the section that would answer it
    q = {x["id"]: x for x in out["questions"]}
    assert q["q_client"]["section"] == "brand" and q["q_audience"]["section"] == "audience"
    assert q["q_budget"]["section"] == "budget" and q["q_core_decision_makers"]["section"] == "judged"
    assert q["q_audience"]["text"] in by_id(out)["audience"]["asks"]


def test_a_written_section_settles_its_questions():
    out, _ = check({"brand": FULL["brand"], "audience": FULL["audience"], "budget": FULL["budget"]}, score=False)
    ids = {q["id"] for q in out["questions"]}
    assert not {"q_client", "q_audience", "q_budget", "q_timeline"} & ids
    assert {"q_objective", "q_mandatories"} <= ids


def test_the_questions_are_deduped_by_rule(monkeypatch):
    """Two questions asking for the same thing in other words are one (questions.dedupe), the first kept."""
    real = cb.core_gap_questions
    monkeypatch.setattr(cb, "core_gap_questions", lambda items: real(items) + [
        {"question": "What is the launch budget?", "why_it_matters": "x", "priority": "important"}])
    out, _ = check({}, score=False)
    texts = [q["text"] for q in out["questions"]]
    assert "What is the launch budget?" not in texts
    assert intake.ASKS[3][3] in texts, "the budget is asked once, in intake's words"


def test_an_answered_question_is_not_asked_again():
    first, _ = check({}, score=False)
    asked = {q["id"]: q for q in first["questions"]}
    answers = {"q_client": "Harbour Tonic", "q_budget": "€400k with media", "q_core_decision_makers": "The CMO"}
    out, _ = check({}, answers=answers, score=False)
    ids = {q["id"] for q in out["questions"]}
    assert not set(answers) & ids
    assert {"q_objective", "q_audience", "q_core_business_problem"} <= ids
    assert {a["id"] for a in out["answered"]} == set(answers)
    # the answers become the hand-off's intake answers, in intake's words
    text = out["handoff"]["answers"]["text"]
    assert out["handoff"]["answers"]["label"] == intake.NAME
    assert f"Q: {asked['q_budget']['text']}\nA: €400k with media" in text and "A: The CMO" in text


def test_an_unknown_or_blank_answer_changes_nothing():
    base, _ = check({}, score=False)
    out, _ = check({}, answers={"q_nonsense": "yes", "q_budget": "  "}, score=False)
    assert out["questions"] == base["questions"] and out["handoff"]["answers"] is None


@pytest.mark.parametrize("inp,says", [
    ({"sections": []}, "input.sections"), ({"sections": {"brand": 3}}, "input.sections.brand"),
    ({"answers": {"q_budget": ["x"]}}, "input.answers.q_budget"), ({"score": "yes"}, "input.score"),
    ({"sections": {"brand": "x" * 9000}}, "over"), ({"template": None}, "input.template"),
])
def test_bad_input_is_refused(inp, says):
    with pytest.raises(TaskError) as e:
        cb.check(FakeView(), {"template": template(), **inp})
    assert says in e.value.message


def test_sections_the_template_does_not_have_are_ignored():
    out, view = check({"brand": FULL["brand"], "slogan": "Buy it"}, score=False)
    assert "Buy it" not in out["handoff"]["client_brief"]["text"]


# ── the hand-off ─────────────────────────────────────────────────────────────

def test_the_handoff_files_are_read_by_draft_brief_as_client_material():
    """The page stores the two texts as client files and sends them as draft_brief attachments (name, label,
    sha256, the host's extracted text): one readable material named Client brief, one named Intake answers,
    which intake recognises as answered."""
    import hashlib
    out, _ = check(FULL, answers={"q_core_decision_makers": "The CMO"}, score=False)
    assert out["ready"] is False, "unchecked is not ready: the agency's judge has not read it"
    atts = []
    for i, f in enumerate((out["handoff"]["client_brief"], out["handoff"]["answers"])):
        body = f["text"].encode()
        atts.append({"name": f"document-1-{i}.txt", "label": f["label"], "sha256": hashlib.sha256(body).hexdigest(),
                     "media_type": "text/plain", "text": f["text"].strip()})
    mats = build_materials({"prompt": "", "attachments": atts}, {})
    assert [m.name for m in mats] == [cb.NAME, intake.NAME] and all(m.readable for m in mats)
    assert all(FULL[k] in mats[0].text for k in FULL)
    stored = {m.id: m.entry("2026-12-02T09:00:00Z") for m in mats}
    assert intake.answer_materials(stored) == {mats[1].id}
    # the material id is the one the server's own material() gives the same text
    assert mats[0].id == cb.material(out["handoff"]["client_brief"]["text"]).id


def test_a_fully_passing_brief_is_ready():
    out, _ = check(FULL)
    assert out["ready"] is True and all(s["verdict"] == "pass" for s in out["sections"])
    assert out["questions"] == [] or all(q["priority"] != "blocker" for q in out["questions"])


# ── the task ─────────────────────────────────────────────────────────────────

def test_the_task_is_registered_declared_and_short():
    mod, handler = registry.resolve("check_client_brief", {})
    assert handler == "check_client_brief@1.0" and mod.KIND == "short"
    path = REPO / "app" / "templates" / "brief-maker" / "app" / "pipeline.yaml"
    assert registry.parse_pipeline(path.read_text())["check_client_brief"] == "check_client_brief@1"
    # a brief whose pipeline predates the task still reaches it
    assert registry.resolve("check_client_brief", {"pipeline": {"tasks": {"draft_brief": {"handler": "draft_brief@1"}}}})[1] \
        == "check_client_brief@1.0"


def test_the_task_over_http_replies_once_with_no_change(server):
    clan = {"id": "doc_cb", "version": "v1", "data": {}}
    body = {"request_kind": "middleware", "clan": clan,
            "payload": {"task": "check_client_brief",
                        "input": {"template": template(), "sections": {"brand": FULL["brand"]}, "score": True}}}
    r = httpx.post(server.url + "/v1/tasks", json=body, timeout=30)
    assert r.status_code == 200, r.text
    b = r.json()
    assert b["task"] == "check_client_brief" and b["change"] is None and b["job"]["state"] == "done"
    assert b["result"]["scored"] is True and by_id(b["result"])["brand"]["written"]
    assert [c[0] for c in server.model.calls] == ["scorecard"], "one model call, the scorecard"
    bad = copy.deepcopy(body)
    bad["payload"]["input"]["template"]["sections"][0]["capture_keys"] = ["vibes"]
    r = httpx.post(server.url + "/v1/tasks", json=bad, timeout=30)
    assert r.status_code == 400 and "vibes" in r.text
