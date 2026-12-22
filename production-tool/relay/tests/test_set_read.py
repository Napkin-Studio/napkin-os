"""The Set's Producer reads everything linked (features/producer-reads-all.clan): set_plan's read, merge and check steps,
offline. What reaches the model, what is kept of its answer, that a kept reading is free and stays with its agency, and
that a client's words reach no log, no record and no finished job. No model is called; every name is made up."""

from __future__ import annotations

import copy
import json
import logging

import pytest

import agent_cost
import dogfood
import setplan
import setread
from conftest import tenant_id
from director.model import ModelError
from test_set_plan import Port, _asset, _png, harness, inp, post, set_request

SCHEDULE = "Lighting, row 4: Exit sign, maintained | 6 | 85\nMarquees, row 9: Food hall marquee 30 x 15 m | 1 | 9400"
FOUND = {"about": "A pricing schedule in two sheets.", "findings": [
    {"what": "Exit sign", "type": "need", "stage": "people", "kind": "sign", "basis": "stated", "count": 6, "where": "Lighting, row 4"},
    {"what": "Food hall marquee", "type": "need", "stage": "structures", "kind": "tent", "basis": "stated", "count": 1, "w": 30, "d": 15,
     "where": "Marquees, row 9"}]}


def reading(**more) -> dict:
    return {"kind": "document", "name": "Quayside schedule.xlsx", "text": SCHEDULE, **more}


def read_request(**sp) -> dict:
    body = set_request("read", plan={"site": {"w": 100, "d": 80}, "items": {}}, reading=reading(), **sp)
    body["input"]["setPlan"].pop("words", None)
    return body


def relay(answer=None, error=None):
    port = Port(answer, error)
    h, tok = harness(setplan.SetPlanner(port))
    return h, tok, port


# ── what reaches the model ──────────────────────────────────────────────────
def test_a_document_goes_whole_on_the_cards_model_and_a_drawing_large_on_the_set_agents():
    h, tok, port = relay(FOUND)
    job = post(h, tok, read_request())
    assert job["state"] == "completed", job
    call = port.calls[0]
    assert call["payload"]["text"] == SCHEDULE and call["payload"]["source"] == {"kind": "document", "name": "Quayside schedule.xlsx"}
    assert call["purpose"] == "set_read" and call["model"] == "eu.anthropic.claude-sonnet-5-5" and call["effort"] == "low"
    assert job["setPlan"]["findings"][0]["count"] == 6 and job["setPlan"]["read"]["about"] == FOUND["about"]
    drawing = {"step": "read", "reading": {"kind": "drawing", "name": "Site plan"}, "refs": []}
    assert setread.route(drawing, {}, "cards") == (setplan.PLAN_MODEL, "medium")
    assert setread.route({**drawing, "step": "merge"}, {"setPlanModel": "x", "efforts": {"set_fix": "high"}}, "cards") == ("x", "high")


def test_a_drawing_and_its_cuts_go_at_a_size_that_can_be_read(monkeypatch):
    import cards
    sizes = []
    real = cards.downscale
    monkeypatch.setattr(cards, "downscale", lambda data, side=0: sizes.append(side) or real(data, side))
    refs = [{"role": "site_map", "name": f"Plan {n}", "asset": _asset(n)} for n in (1, 2, 3)]
    body, images = setread.payload({"step": "read", "reading": {"kind": "drawing", "name": "Plan"}, "refs": refs}, lambda url: _png())
    assert sizes == [1536] * 3 and len(images) == 3 and [p["picture"] for p in body["pictures"]] == [1, 2, 3]


def test_a_source_half_seen_is_never_passed_off_as_read():
    def fetch(url):
        if "2" in url:
            raise OSError("gone")
        return _png()
    refs = [{"role": "style", "name": str(n), "asset": _asset(n)} for n in (1, 2)]
    with pytest.raises(setread.Unreadable):
        setread.payload({"step": "read", "reading": {"kind": "picture", "name": "Views"}, "refs": refs}, fetch)


def test_a_pdf_goes_as_itself_and_other_files_do_not():
    got = setread._pdf({"url": "u", "mime": "application/pdf"}, lambda url: b"%PDF-1.4 /Type /Page ")
    assert got["media_type"] == "application/pdf"
    with pytest.raises(setread.Unreadable):
        setread._pdf({"url": "u", "mime": "image/png"}, lambda url: b"")


# ── what is kept of the answer ──────────────────────────────────────────────
def test_places_are_fractions_of_a_picture_that_was_sent_and_nonsense_is_let_go():
    ok = setread.settle_finding({"what": " Hall ", "stage": "structures", "type": "need", "basis": "measured", "picture": 2, "box": [0.1, 0.2, 0.3, 1.01],
                                 "spots": [[0.5, 0.5], [3, 1], "x"], "kind": "tent", "w": 30.004, "count": 2.0}, 2)
    assert ok == {"what": "Hall", "type": "need", "stage": "structures", "basis": "measured", "kind": "tent", "count": 2, "w": 30.0,
                  "picture": 2, "box": [0.1, 0.2, 0.3, 1.0], "spots": [[0.5, 0.5]]}
    assert "box" not in setread.settle_finding({"what": "Hall", "picture": 3, "box": [0, 0, 1, 1]}, 2)
    assert "count" not in setread.settle_finding({"what": "Hall", "count": 2.5, "kind": "spaceship"}, 0)
    assert setread.settle_finding({"what": ""}, 0) is None


def test_more_than_one_read_can_carry_is_said():
    many = {"about": "Long.", "findings": [{"what": f"Thing {i}"} for i in range(95)]}
    out = setread.settle("read", many, {"step": "read"})
    assert len(out["findings"]) == 80 and out["read"]["unread"].startswith("15 more things were found")


def test_a_merge_names_each_finding_once_and_only_those_it_was_given():
    sp = {"step": "merge", "findings": [{"id": i, "source": "s", "what": "w"} for i in ("a", "b", "c")]}
    out = setread.settle("merge", {"groups": [{"ids": ["a", "b", "z"], "what": "Exit"}, {"ids": ["b", "c"], "conflict": "6 or 8"}, {"ids": ["z"]}],
                                   "questions": ["How big is the site?"]}, sp)
    assert out["groups"] == [{"ids": ["a", "b"], "what": "Exit"}, {"ids": ["c"], "conflict": "6 or 8"}]
    assert out["questions"] == ["How big is the site?"]


def test_met_with_nothing_to_point_at_is_not_met_and_every_line_gets_an_answer():
    sp = {"step": "check", "plan": {"items": {"hall": {"kind": "tent"}}}, "requirements": [{"id": i, "what": "x"} for i in ("r1", "r2", "r3")]}
    out = setread.settle("check", {"judged": [{"id": "r1", "status": "met", "why": "Surely.", "items": ["ghost"]},
                                              {"id": "r2", "status": "met", "why": "The hall.", "items": ["hall"]}]}, sp)
    by = {j["id"]: j["status"] for j in out["judged"]}
    assert by == {"r1": "unknown", "r2": "met", "r3": "unknown"}


def test_meets_names_only_lines_sent_and_items_the_set_has_after():
    sp = {"plan": {"items": {"a": {}, "b": {}}}, "requirements": [{"id": "r1", "what": "x"}]}
    got = setplan.settle_meets({"r1": ["a", "b", "new", "ghost", "a"], "r9": ["a"]}, sp, {"remove": ["b"], "add": [{"id": "new"}]})
    assert got == {"r1": ["a", "new"]}


def test_a_staged_change_carries_its_lines_and_answers_what_meets_them():
    answer = {"proposal": {"add": [{"id": "exit_1", "kind": "sign", "at": [5, 5], "text": "EXIT"}]}, "words": "An exit sign.", "meets": {"r_exit": ["exit_1"]}}
    h, tok, port = relay(answer)
    line = {"id": "r_exit", "what": "Exit sign", "count": 1, "places": [[5.04, 5]], "type": "need", "stage": "people"}
    job = post(h, tok, set_request(requirements=[line], stage="people"))
    sent = port.calls[0]["payload"]
    assert sent["requirements"][0]["places"] == [[5.0, 5]] and sent["stage"] == setplan.STAGE_WORDS["people"]
    kept = [a["id"] for a in job["setPlan"]["proposal"]["add"]]
    assert job["setPlan"].get("meets") == ({"r_exit": ["exit_1"]} if kept else None)
    assert set(setplan.STAGE_WORDS) == set(setread.STAGES)


def test_a_round_that_closes_a_measured_gap_is_a_fix_round():
    first, gap = [{"id": "r1", "what": "Exit"}], [{"id": "r1", "what": "Exit", "gap": "7 there, 8 needed."}]
    assert setplan.route({"requirements": first}, {})["effort"] == "medium"
    assert setplan.route({"requirements": gap}, {})["effort"] == "low"


# ── kept readings ───────────────────────────────────────────────────────────
def test_a_source_read_before_is_free_and_stays_with_its_agency():
    h, tok, port = relay(FOUND)
    first = post(h, tok, read_request())
    again = post(h, tok, read_request())
    assert len(port.calls) == 1 and again["setPlan"]["findings"] == first["setPlan"]["findings"]
    assert again["setPlan"]["read"]["cached"] and not again["cost"].get("agentUsd") and first["cost"]["agentUsd"] > 0
    post(h, h.as_person("bob", "red"), read_request())
    assert len(port.calls) == 2, "another agency reads it for itself"
    keys = [k for k in h.blobs.objects if k.startswith("cards/set-read/")]
    assert len(keys) == 2 and any(tenant_id("blue") in k for k in keys)
    changed = read_request()
    changed["input"]["setPlan"]["reading"]["text"] += "\nLighting, row 5: Tower light | 4"
    post(h, tok, changed)
    assert len(port.calls) == 3


def test_a_file_the_agency_does_not_hold_is_not_read():
    h, tok, port = relay(FOUND)
    url = h.blobs.public_url("in/" + "1" * 64 + ".png")
    body = read_request(refs=[{"role": "site_map", "name": "Plan", "asset": {**_asset(1), "url": url}}])
    job = post(h, tok, body)
    assert job["state"] == "failed" and "uploaded to this project" in job["error"]["message"] and port.calls == []


def test_out_of_time_says_so_and_can_be_asked_again_in_smaller_parts():
    h, tok, _ = relay(error=ModelError("set_read: timed out", "timeout"))
    job = post(h, tok, read_request())
    assert job["state"] == "failed" and job["error"]["code"] == "timeout" and job["error"]["retryable"]


def test_nothing_to_read_merge_or_check_is_refused():
    for sp in ({"step": "read"}, {"step": "read", "reading": {"kind": "note", "name": "n"}}, {"step": "merge"}, {"step": "check"}):
        assert setread.check_input(sp)
    h, tok, port = relay(FOUND)
    body = read_request()
    del body["input"]["setPlan"]["reading"]
    assert post(h, tok, body, expect=400)["error"]["code"] == "invalid_input" and port.calls == []


# ── a client's words stay out of the logs ───────────────────────────────────
@pytest.mark.parametrize("error", [None, ModelError(f"set_read: bad answer: {SCHEDULE}", "invalid_output")])
def test_no_log_no_record_and_no_finished_job_holds_the_sources_words(caplog, error):
    h, tok, _ = relay(FOUND, error)
    body = read_request()
    with caplog.at_level(logging.DEBUG):
        job = post(h, tok, body)
    said = "\n".join(r.getMessage() + str(r.exc_info or "") for r in caplog.records)
    assert '"set_plan"' in said
    for secret in ("Exit sign", "Quayside", "Marquees"):
        assert secret not in said
    held = json.dumps(h.store.get_job(job["jobId"])["_req"])
    assert "Exit sign" not in held and "Quayside" not in held
    assert "Quayside" not in job.get("director", {}).get("rationale", "")
    kept, went = dogfood.without_set_words(json.dumps(body).encode())
    assert went and b"Exit sign" not in kept and b'"step":"read"' in kept
    assert dogfood.without_set_words(b'{"input":{"text":"x"}}') == (b'{"input":{"text":"x"}}', False)


def test_what_came_from_the_prompt_cache_is_priced_as_it_is_billed():
    whole = agent_cost.usd({"input_tokens": 10000, "output_tokens": 0}, "claude-opus-5-5")
    cached = agent_cost.usd({"input_tokens": 10000, "output_tokens": 0, "cache_read": 8000}, "claude-opus-5-5")
    assert whole == 0.04 and cached == pytest.approx(0.0112)


def test_the_plan_is_not_changed_by_what_a_check_sends():
    sp = inp("check", requirements=[{"id": "r1", "what": "Under 3.5 m", "sources": 1}])
    before = copy.deepcopy(sp)
    body, _ = setread.payload(sp, None)
    assert sp == before and set(body["set"]) <= {"name", "site", "items"} and "sources" not in body["requirements"][0]
