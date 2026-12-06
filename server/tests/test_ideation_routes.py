"""run_ideation@1's route steps and quick moves, and fetch_ideation_file@1 (docs/contracts/ideation.md §5, middleware-api.md §13a).

These were run_territories' tests (features/territories-handlers); since features/territories-removal.clan the same plumbing
(server/napkin/territories: the job, the moves, the arrival, the sends, the files) serves Ideation alone, so they run through run_ideation on
an Ideation document. The real middleware, the real runner (engine/territory), a stand-in model; every state of the document is checked against
the Ideation schema. No paid call is made."""
import base64
import copy
import hashlib
import json
import sys
import threading
import time

import pytest

from test_ideation import ROOT, EX, SCHEMA, FINDINGS, IdeaHost, board_outputs, state, step, valid   # noqa: F401  (the same host and helpers)

from territory import gates, runner                                   # noqa: E402
from test_runner import Counting, all_outputs                         # noqa: E402

from napkin.territories import delivery, job as tjob                  # noqa: E402

from conftest import Server                                           # noqa: E402
from test_brief import DOC, post                                      # noqa: E402


@pytest.fixture
def srv(tmp_path, monkeypatch):
    monkeypatch.setenv("NAPKIN_TERRITORY_DATA", str(tmp_path / "territory"))
    s = Server(tmp_path)
    s.model_calls = Counting(all_outputs(**board_outputs()))
    monkeypatch.setattr(tjob, "make_llm", lambda: s.model_calls)
    yield s
    s.stop()


class Held:
    """The stand-in model, held at its first call until the test lets it go (a model step that is running)."""

    def __init__(self, inner):
        self.inner, self.go, self.entered = inner, threading.Event(), threading.Event()

    def __call__(self, stage, system, user):
        self.entered.set()
        self.go.wait(20)
        return self.inner(stage, system, user)


def greenlight_open():
    """The sample session with its campaigns developed and nothing greenlit or sent yet: the greenlight gate is open."""
    d = state("data")
    d.update(greenlit=[], sends=[], asks=[])
    d["run"] = {**d["run"], "state": "gate", "stage": "greenlight",
                "gate": {"id": "greenlight", "n": 2, "of": 2, "agent": "approval", "dex": "Greenlight the campaigns worth making.", "checks": [],
                         "blocked_by": [{"kind": "nothing_picked", "text": "Pick at least one route to send."}]}}
    d["run"]["approvals"] = {k: v for k, v in (d["run"].get("approvals") or {}).items() if k != "greenlight"}
    d["run"]["decisions"] = [x for x in d["run"].get("decisions") or [] if x.get("gate") != "greenlight"]
    d["run"]["stages"] = [{**x, "status": {"greenlight": "now", "send": "next"}.get(x["id"], x["status"])} for x in d["run"]["stages"]]
    d["run"].pop("done", None)
    return d


def greenlight_derived_pending():
    """The greenlight gate open with three campaigns greenlit, one resting on a finding the agent derived that nobody has verified yet."""
    d, sample = greenlight_open(), state("data")
    d["greenlit"] = [{**g, "derived_resolution": "pending"} if g["rests_on_derived"] else g for g in sample["greenlit"]]
    d["asks"] = [{k: v for k, v in a.items() if k not in ("answer", "by", "at")} | {"status": "open"} for a in sample["asks"]]
    return d


def live(host):
    return [t["id"] for t in host.data["territories"] if t["status"] == "live" and t["state"] == "developed"]


def sendable(host):
    """Two live routes that rest on no derived finding (the sample's Passenger Seat does: its send waits on the ask), and the rest."""
    ids = [t for t in live(host) if t != "t_passenger"][:2]
    return ids, [t for t in live(host) if t not in ids]


# ---------------------------------------------------------------- the gates' quick moves


def test_bad_input_is_a_400_before_any_job(srv):
    host = IdeaHost(greenlight_open())
    for inp in ({"step": "dance"}, {"step": "steer", "crew_id": "c", "kind": "further"}, {"step": "undo", "action_id": "a"}, {"step": "run"},
                {"step": "more"}, {"step": "frames", "ids": "t_started"}, {"step": "frames_approve"}):     # Make pictures is run_ideation's: its bad input
        st, body = post(srv, "run_ideation", inp, host.clan())
        assert st == 400, (inp, body)


def test_greenlight_and_remove_through_the_gates(srv):
    host = IdeaHost(greenlight_open())
    ids = live(host)[:2]
    for tid in ids:
        assert step(srv, host, "greenlight_route", territory_id=tid, by="Aoife")[0]["job"]["state"] == "done"
    assert [g["territory_id"] for g in host.data["greenlit"]] == ids
    assert host.data["run"]["gate"]["blocked_by"] == list(gates.blockers(host.data, "greenlight", findings=FINDINGS))
    assert step(srv, host, "remove_route", territory_id=ids[1], by="Aoife")[0]["job"]["state"] == "done"
    assert [g["territory_id"] for g in host.data["greenlit"]] == ids[:1]
    assert step(srv, host, "remove_route", territory_id=ids[1], by="Aoife")[0]["job"]["state"] == "failed"
    valid(host)


def test_a_derived_ask_is_answered_then_the_gate_is_approved(srv):
    host = IdeaHost(greenlight_derived_pending())
    ask = next(a for a in host.data["asks"] if a["kind"] == "derived_evidence" and a["status"] == "open")
    assert step(srv, host, "approve", gate="greenlight", by="Aoife")[0]["job"]["state"] == "failed"
    assert step(srv, host, "answer_ask", ask_id=ask["id"], answer="verify", by="Aoife")[0]["job"]["state"] == "done"
    assert host.data["run"]["gate"]["blocked_by"] == []
    r = step(srv, host, "approve", gate="greenlight", by="Aoife")
    assert r[0]["job"]["state"] == "done" and host.data["run"]["approvals"]["greenlight"]["by"] == "Aoife"
    valid(host)


def test_a_send_is_held_while_a_greenlit_route_rests_on_an_unanswered_derived_finding(srv):
    host = IdeaHost(greenlight_derived_pending())
    ids = [g["territory_id"] for g in host.data["greenlit"]]
    r = step(srv, host, "send_routes", to="deck-maker", territory_ids=ids, by="Aoife")
    assert r[0]["job"]["state"] == "failed" and "finding" in r[0]["job"]["error"]["message"]
    assert not host.data.get("sends")


def test_the_sensitive_review_is_recorded_by_a_named_person(srv):
    d = greenlight_open()
    d["greenlit"] = state("data")["greenlit"]           # the review is of the routes that will be sent
    d["review"] = {"sensitive": {"required": True, "status": "missing"}}
    host = IdeaHost(d)
    assert step(srv, host, "record_review", by="engine")[0]["job"]["state"] == "failed"
    assert step(srv, host, "record_review", by="Aoife")[0]["job"]["state"] == "done"
    assert host.data["review"]["sensitive"]["status"] == "done" and host.data["review"]["sensitive"]["by"] == "Aoife"


# ---------------------------------------------------------------- the sends


def test_a_send_to_a_destination_that_is_not_built_says_so_and_is_never_written_sent(srv, monkeypatch):
    host = IdeaHost(greenlight_open())
    tid = live(host)[0]
    step(srv, host, "greenlight_route", territory_id=tid, by="Aoife")
    monkeypatch.delitem(delivery.DESTINATIONS, "production-tool")   # nothing registered: the destination is not built
    r = step(srv, host, "send_routes", to="production-tool", territory_ids=[tid], not_chosen=[], by="Aoife")
    assert r[0]["job"]["state"] == "done" and "not built yet" in r[0]["result"]["summary"]
    assert [s["status"] for s in host.data["sends"]] == ["not_built"] and host.data["run"]["state"] == "gate"
    valid(host)
    assert step(srv, host, "send_routes", to="deck-maker", territory_ids=["t_nope"], by="Aoife")[0]["job"]["state"] == "failed"
    assert step(srv, host, "send_routes", to="the-moon", territory_ids=[tid], by="Aoife")[0]["job"]["state"] == "failed"


def test_a_send_to_a_registered_destination_is_sent_approved_and_finishes_the_run(srv, monkeypatch):
    got = []
    monkeypatch.setitem(delivery.DESTINATIONS, "deck-maker", lambda doc, data, send: got.append(send) or {"status": "sent"})
    host = IdeaHost(greenlight_open())
    ids, _ = sendable(host)
    for tid in ids:
        step(srv, host, "greenlight_route", territory_id=tid, by="Aoife")
    r = step(srv, host, "send_routes", to="deck-maker", territory_ids=ids, not_chosen=[], by="Aoife")
    assert r[0]["job"]["state"] == "done" and "Sent to Deck Maker" in r[0]["result"]["summary"]
    assert got and got[0]["territory_ids"] == ids
    assert host.data["sends"][0]["status"] == "sent" and host.data["run"]["state"] == "done"
    valid(host)


def test_a_send_to_deck_maker_is_real_by_default_and_names_what_it_sent(srv):
    assert "deck-maker" in delivery.DESTINATIONS and "production-tool" in delivery.DESTINATIONS
    host = IdeaHost(greenlight_open())
    ids, rest = sendable(host)
    for tid in ids:
        step(srv, host, "greenlight_route", territory_id=tid, by="Aoife")
    r = step(srv, host, "send_routes", to="deck-maker", territory_ids=ids, not_chosen=rest, by="Aoife")
    assert r[0]["job"]["state"] == "done" and "Sent to Deck Maker" in r[0]["result"]["summary"]
    send = host.data["sends"][-1]
    assert (send["to"], send["status"], send["territory_ids"], send["not_chosen"], send["by"]) == ("deck-maker", "sent", ids, rest, "Aoife")
    assert host.data["run"]["state"] == "done" and host.data["run"]["approvals"]["greenlight"]["by"] == "Aoife"
    valid(host)


def test_the_deck_maker_destination_refuses_a_route_that_is_only_a_find_or_was_killed_or_is_gone():
    from napkin.territories import to_deck
    data = greenlight_open()
    dev, find, killed = (t["id"] for t in data["territories"][:3])
    data["territories"][1]["state"] = "found"
    data["territories"][2]["status"] = "killed"
    assert to_deck.deliver("d", data, {"territory_ids": [dev]}) == {"status": "sent"}
    for tid, words in ((find, "only a find"), (killed, "taken off the list"), ("t_nope", "not in this document")):
        with pytest.raises(delivery.Refused, match=words):
            to_deck.deliver("d", data, {"territory_ids": [dev, tid]})


def test_a_send_to_the_production_tool_is_real_and_needs_a_greenlit_route(srv):
    host = IdeaHost(greenlight_open())
    ids, rest = sendable(host)
    r = step(srv, host, "send_routes", to="production-tool", territory_ids=ids, not_chosen=rest, by="Aoife")
    assert r[0]["job"]["state"] == "failed" and "Greenlight" in r[0]["job"]["error"]["message"] and not host.data.get("sends")
    for tid in ids:
        step(srv, host, "greenlight_route", territory_id=tid, by="Aoife")
    r = step(srv, host, "send_routes", to="production-tool", territory_ids=ids, not_chosen=rest, by="Aoife")
    assert r[0]["job"]["state"] == "done" and "Sent to Production tool" in r[0]["result"]["summary"]
    send = host.data["sends"][-1]
    assert (send["to"], send["status"], send["territory_ids"], send["not_chosen"], send["by"]) == ("production-tool", "sent", ids, rest, "Aoife")
    valid(host)


def test_the_production_destination_refuses_no_greenlit_route_a_find_a_killed_route_or_a_gone_one():
    from napkin.territories import to_production
    data = greenlight_open()
    dev = data["territories"][0]["id"]
    data["greenlit"] = [{"territory_id": dev, "by": "Aoife", "at": "2026-12-04T10:00:00Z", "rests_on_derived": [], "derived_resolution": "verified"}]
    assert to_production.deliver("d", data, {"territory_ids": [dev]}) == {"status": "sent"}
    with pytest.raises(delivery.Refused, match="No greenlit route"):
        to_production.deliver("d", data, {"territory_ids": []})
    with pytest.raises(delivery.Refused, match="No greenlit route"):
        to_production.deliver("d", {**data, "greenlit": []}, {"territory_ids": [dev]})
    killed = copy.deepcopy(data)
    killed["territories"][0]["status"] = "killed"
    with pytest.raises(delivery.Refused, match="taken off the list"):
        to_production.deliver("d", killed, {"territory_ids": [dev]})
    find = copy.deepcopy(data)
    find["territories"][0]["state"] = "found"
    with pytest.raises(delivery.Refused, match="only a find"):
        to_production.deliver("d", find, {"territory_ids": [dev]})


# ---------------------------------------------------------------- the file delivery path


def test_fetch_ideation_file_says_so_when_nothing_is_built(srv, monkeypatch):
    monkeypatch.setattr(delivery, "FILES", {})
    monkeypatch.setattr(delivery, "FAMILIES", {})
    host = IdeaHost(state("data"))
    st, body = post(srv, "fetch_ideation_file", {"name": "board.pdf"}, host.clan())
    assert st == 503 and body["error"]["type"] == "not_built" and "not built" in body["error"]["message"]


def test_fetch_ideation_file_hands_over_a_registered_file_and_writes_nothing(srv, monkeypatch):
    monkeypatch.setattr(delivery, "FILES", {})
    monkeypatch.setattr(delivery, "FAMILIES", {})
    delivery.register_file("board.pdf", "application/pdf", lambda doc_id, data: b"%PDF-1.4 " + doc_id.encode() + str(len(data)).encode())
    host = IdeaHost(state("data"))
    n = len(host.changes)
    st, body = post(srv, "fetch_ideation_file", {"name": "board.pdf"}, host.clan())
    assert st == 200 and body["change"] is None and body["job"]["state"] == "done"
    r = body["result"]
    raw = base64.b64decode(r["data_b64"])
    assert r["media_type"] == "application/pdf" and raw.startswith(b"%PDF-1.4 " + DOC.encode()) and r["bytes"] == len(raw)
    st, body = post(srv, "fetch_ideation_file", {"name": "nope.pdf"}, host.clan())
    assert st == 400 and "board.pdf" in body["error"]["message"]
    st, body = post(srv, "fetch_ideation_file", {}, host.clan())
    assert st == 400
    assert len(host.changes) == n


def test_a_file_that_cannot_be_made_is_words_not_a_trace(srv, monkeypatch):
    def boom(doc_id, data):
        raise RuntimeError("secret internals")
    monkeypatch.setattr(delivery, "FILES", {"board.pdf": ("application/pdf", boom)})
    host = IdeaHost(state("data"))
    st, body = post(srv, "fetch_ideation_file", {"name": "board.pdf"}, host.clan())
    assert st == 502 and "secret" not in json.dumps(body)


# ---------------------------------------------------------------- the engine is not there; what the registry declares


def test_without_the_engine_package_the_task_says_so_in_words(srv, monkeypatch):
    monkeypatch.setitem(sys.modules, "territory.runner", None)
    host = IdeaHost(state("data"))
    st, body = post(srv, "run_ideation", {"step": "seed_ideas"}, host.clan())
    assert st == 503 and body["error"]["type"] == "engine_unavailable" and "Ideation" in body["error"]["message"]


def test_the_registry_and_the_pipeline_declare_the_same_two_tasks_and_nothing_of_territories():
    from napkin import registry
    decl = registry.parse_pipeline((ROOT / "app" / "templates" / "ideation" / "app" / "pipeline.yaml").read_text())
    assert decl == {"run_ideation": "run_ideation@1", "fetch_ideation_file": "fetch_ideation_file@1"}
    for task, declared in decl.items():
        assert registry.lookup(declared, task)[0].TASK == task
    assert {"run_ideation", "fetch_ideation_file"} <= registry.LATER_TASKS
    gone = {"run_territories", "fetch_territories_file"}       # features/territories-removal.clan
    assert not gone & (set(registry.REGISTRY) | set(registry.BUILTIN_PIPELINE) | registry.TASKS | registry.LATER_TASKS)


# ---------------------------------------------------------------- pictures that arrive with a document


def _png(n):
    return bytes.fromhex("89504e470d0a1a0a") + b"made-up picture " + str(n).encode()


def _assets(*ns, **meta):
    return {"sha256:" + hashlib.sha256(_png(n)).hexdigest(): {"kind": "image", "mime": "image/png", "origin": "generated", "rights": "generated", **meta} for n in ns}


@pytest.fixture
def blobs(tmp_path, monkeypatch):
    monkeypatch.setenv("NAPKIN_TERRITORY_BLOBS", str(tmp_path / "workspace"))
    monkeypatch.setattr(delivery, "ASSET_READER", None)
    return tmp_path / "workspace"


def _reader(have):
    by = {hashlib.sha256(_png(n)).hexdigest(): _png(n) for n in have}
    return lambda doc_id, data: (lambda sha: by.get(sha))


def _with_assets(ns, base=None):
    d = copy.deepcopy(base or state("data"))
    next(iter(d["upstream"].values()))["assets"] = _assets(*ns)
    return d


def test_a_partial_arrival_is_refused_in_words_and_nothing_is_placed(srv, blobs, monkeypatch):
    monkeypatch.setattr(delivery, "ASSET_READER", _reader([1, 2]))          # 3 pictures named, 2 come
    host = IdeaHost(_with_assets((1, 2, 3)))
    r = step(srv, host, "place_pictures", territory_id=live(host)[0])
    assert r[-1]["job"]["state"] == "failed" and "2 of 3 pictures arrived" in r[-1]["job"]["error"]["message"]
    assert srv.model_calls.calls == [] and host.changes == []


def test_without_a_reader_a_picture_not_on_the_store_is_missing_never_invented(srv, blobs):
    host = IdeaHost(_with_assets((1,)))
    r = step(srv, host, "place_pictures", territory_id=live(host)[0])
    assert r[-1]["job"]["state"] == "failed" and "0 of 1 pictures arrived" in r[-1]["job"]["error"]["message"]


def test_arrived_pictures_go_onto_the_store_and_into_route_slots_by_link_once_each(srv, blobs, monkeypatch):
    monkeypatch.setattr(delivery, "ASSET_READER", _reader([1, 2]))
    host = IdeaHost(_with_assets((1, 2)))
    tid = next(t["id"] for t in host.data["territories"] if t["status"] == "live" and t["state"] == "developed" and t.get("pictures"))
    r = step(srv, host, "place_pictures", territory_id=tid)
    assert r[0]["job"]["state"] == "done" and "2 pictures placed" in r[0]["result"]["summary"]
    for n in (1, 2):
        h = hashlib.sha256(_png(n)).hexdigest()
        assert (blobs / "blobs" / h[:2] / h).read_bytes() == _png(n)
    frames = [s for t in host.data["territories"] for s in t.get("pictures") or [] if s.get("kind") == "frame"]
    assert sorted(s["sha256"] for s in frames) == sorted(hashlib.sha256(_png(n)).hexdigest() for n in (1, 2))
    assert all(s["image"] == "sha256:" + s["sha256"] and s["rights"] == "generated" for s in frames)
    r = step(srv, host, "place_pictures", territory_id=tid)           # nothing left: said in words, nothing changes
    assert r[0]["job"]["state"] == "failed" and "no picture left" in r[0]["job"]["error"]["message"]
    valid(host)


def test_attach_names_the_slot_and_the_picture_and_refuses_a_picture_that_did_not_arrive(srv, blobs, monkeypatch):
    monkeypatch.setattr(delivery, "ASSET_READER", _reader([1]))
    host = IdeaHost(_with_assets((1,)))
    t = next(t for t in host.data["territories"] if t.get("pictures") and t["status"] == "live")
    slot = next(s for s in t["pictures"] if s["kind"] != "frame")["id"]
    h = hashlib.sha256(_png(1)).hexdigest()
    assert step(srv, host, "place_pictures", territory_id=t["id"], slot_id=slot, sha256=h)[0]["job"]["state"] == "done"
    assert next(s for s in next(x for x in host.data["territories"] if x["id"] == t["id"])["pictures"] if s["id"] == slot)["sha256"] == h
    assert step(srv, host, "place_pictures", territory_id=t["id"], slot_id=slot, sha256=hashlib.sha256(_png(9)).hexdigest())[0]["job"]["state"] == "failed"


# ---------------------------------------------------------------- a person's choices about a world, and an engine write at the same moment


def _route_with_lines(host):
    t = next(t for t in host.data["territories"] if t["status"] == "live" and t["state"] == "developed" and len(t["world"]["lines"]) >= 2)
    return t["id"], t["world"]["lines"][0], t["world"]["lines"][1]


def _wait(srv, host, jid):
    for _ in range(300):
        st, b = post(srv, "job_status", {"job_id": jid}, host.clan())
        if b["job"]["state"] not in ("queued", "running"):
            return b
        time.sleep(0.05)
    raise AssertionError("the job did not finish")


def test_a_choice_and_an_engine_write_that_interleave_both_survive(srv, monkeypatch):
    host = IdeaHost(state("data"))
    tid, l0, l1 = _route_with_lines(host)
    held = Held(srv.model_calls)
    monkeypatch.setattr(tjob, "make_llm", lambda: held)
    st, more = post(srv, "run_ideation", {"step": "more", "territory_id": tid, "by": "Aoife"}, host.clan())
    assert st == 200 and held.entered.wait(10)                      # the engine is writing this world now
    for inp in ({"step": "star_line", "territory_id": tid, "line": l0, "on": True},
                {"step": "set_lead", "territory_id": tid, "line": l1},
                {"step": "keep_feel", "territory_id": tid, "dial_set": {"tone": 2, "energy": 3, "register": 4, "brand": 5}}):
        st, body = post(srv, "run_ideation", inp, host.clan())
        assert st == 200 and body["job"]["state"] == "done" and body["change"] is None and "kept with the step" in body["result"]["summary"]
    held.go.set()
    b = _wait(srv, host, more["job"]["id"])
    assert b["job"]["state"] == "done"
    host.apply(b["change"])
    w = next(t for t in host.data["territories"] if t["id"] == tid)["world"]
    assert "Brand new line one." in w["lines"], "the engine's write survived"
    assert w["starred"] == [l0] and w["lead"] == l1 and w["dial_set"] == {"tone": 2, "energy": 3, "register": 4, "brand": 5}, "so did the person's choices"
    valid(host)


def test_a_choice_while_a_step_runs_that_the_document_refuses_is_refused_now_in_words(srv, monkeypatch):
    host = IdeaHost(greenlight_open())
    tid, _, _ = _route_with_lines(host)
    held = Held(srv.model_calls)
    monkeypatch.setattr(tjob, "make_llm", lambda: held)
    st, more = post(srv, "run_ideation", {"step": "more", "territory_id": tid, "by": "Aoife"}, host.clan())
    assert held.entered.wait(10)
    st, body = post(srv, "run_ideation", {"step": "set_lead", "territory_id": tid, "line": "a line nobody wrote"}, host.clan())
    assert st == 200 and body["job"]["state"] == "failed" and "not in this world" in body["job"]["error"]["message"]
    st, body = post(srv, "run_ideation", {"step": "greenlight_route", "territory_id": tid, "by": "Aoife"}, host.clan())
    assert st == 409                                                  # a greenlight is not a world choice: one step at a time
    held.go.set()
    _wait(srv, host, more["job"]["id"])


def test_a_cancelled_step_keeps_the_choice_made_while_it_ran(srv, monkeypatch):
    host = IdeaHost(state("data"))
    tid, l0, _ = _route_with_lines(host)
    held = Held(srv.model_calls)
    monkeypatch.setattr(tjob, "make_llm", lambda: held)
    st, more = post(srv, "run_ideation", {"step": "more", "territory_id": tid, "by": "Aoife"}, host.clan())
    assert held.entered.wait(10)
    post(srv, "run_ideation", {"step": "star_line", "territory_id": tid, "line": l0, "on": True}, host.clan())
    st, c = post(srv, "cancel_job", {"job_id": more["job"]["id"]}, host.clan())
    assert c["job"]["state"] == "cancelled" and c["change"]
    host.apply(c["change"])
    held.go.set()
    assert next(t for t in host.data["territories"] if t["id"] == tid)["world"]["starred"] == [l0]
    valid(host)


def test_the_moves_without_a_running_step_apply_at_once_and_say_no_in_words(srv):
    host = IdeaHost(state("data"))
    tid, l0, l1 = _route_with_lines(host)
    r = step(srv, host, "star_line", territory_id=tid, line=l0, on=True)
    assert len(r) == 1 and r[0]["job"]["state"] == "done" and r[0]["change"]
    step(srv, host, "star_line", territory_id=tid, line=l0, on=False)
    assert l0 not in (next(t for t in host.data["territories"] if t["id"] == tid)["world"].get("starred") or [])
    step(srv, host, "set_lead", territory_id=tid, line=l1)
    step(srv, host, "set_lead", territory_id=tid, line=None)
    assert "lead" not in next(t for t in host.data["territories"] if t["id"] == tid)["world"]
    # the page's sliders run 0 to 100, which is the schema's dial: a moved slider must be kept, not refused (live walk 2026-11-23)
    assert step(srv, host, "keep_feel", territory_id=tid, dial_set={"tone": 73, "energy": 0, "register": 100, "brand": 41})[0]["job"]["state"] == "done"
    assert next(t for t in host.data["territories"] if t["id"] == tid)["world"]["dial_set"]["tone"] == 73
    valid(host)
    assert step(srv, host, "set_lead", territory_id="t_nope", line=l1)[0]["job"]["state"] == "failed"
    for bad in ({"step": "keep_feel", "territory_id": tid, "dial_set": {"tone": 101, "energy": 1, "register": 1, "brand": 1}},
                {"step": "star_line", "territory_id": tid, "line": l0}, {"step": "set_lead", "territory_id": tid, "line": 5}):
        assert post(srv, "run_ideation", bad, host.clan())[0] == 400
    valid(host)


def test_the_push_names_the_world_view_offers_become_the_engines_instruction(srv, monkeypatch):
    seen = {}
    real = runner.push

    def spy(doc, tid, by, **kw):
        seen["ins"] = kw.get("instruction")
        return real(doc, tid, by, **kw)
    monkeypatch.setattr(runner, "push", spy)
    host = IdeaHost(state("data"))
    tid, _, _ = _route_with_lines(host)
    step(srv, host, "push", territory_id=tid, by="Aoife", instruction="more proof")
    assert "evidence" in seen["ins"]


# ---------------------------------------------------------------- the pictures view's choices: final and rights, as small moves


def _with_frames(srv, monkeypatch, ns=(1, 2), base=None):
    monkeypatch.setattr(delivery, "ASSET_READER", _reader(list(ns)))
    host = IdeaHost(_with_assets(ns, base))
    tid = next(t["id"] for t in host.data["territories"] if t.get("pictures") and t["status"] == "live" and t["state"] == "developed")
    assert step(srv, host, "place_pictures", territory_id=tid)[0]["job"]["state"] == "done"
    return host, tid


def _frame(host, tid):
    return next(s for s in next(x for x in host.data["territories"] if x["id"] == tid)["pictures"] if s["kind"] == "frame")


def test_set_rights_and_set_final_are_small_moves_through_territory_pictures(srv, blobs, monkeypatch):
    host, tid = _with_frames(srv, monkeypatch)
    t = next(x for x in host.data["territories"] if x["id"] == tid)
    slot = _frame(host, tid)
    h = slot["sha256"]
    assert step(srv, host, "set_rights", sha256=h, rights="licensed", by="Aoife")[0]["job"]["state"] == "done"
    assert step(srv, host, "set_final", territory_id=tid, slot_id=slot["id"], on=True, by="Aoife")[0]["job"]["state"] == "done"
    s2 = next(s for s in next(x for x in host.data["territories"] if x["id"] == tid)["pictures"] if s["id"] == slot["id"])
    assert s2["rights"] == "licensed" and s2["final"] is True
    assert step(srv, host, "set_final", territory_id=tid, sha256=h, on=False, by="Aoife")[0]["job"]["state"] == "done"
    assert "final" not in next(s for s in next(x for x in host.data["territories"] if x["id"] == tid)["pictures"] if s["id"] == slot["id"])
    assert step(srv, host, "set_rights", sha256=hashlib.sha256(b"nothing").hexdigest(), rights="own", by="Aoife")[0]["job"]["state"] == "failed"
    assert step(srv, host, "set_final", territory_id=tid, slot_id=next(s for s in t["pictures"] if s["kind"] != "frame")["id"], on=True,
                by="Aoife")[0]["job"]["state"] == "failed"
    for bad in ({"step": "set_rights", "sha256": h, "rights": "client_supplied"}, {"step": "set_final", "territory_id": tid, "picture_id": h},
                {"step": "set_rights", "rights": "own"}):
        assert post(srv, "run_ideation", bad, host.clan())[0] == 400
    valid(host)


def test_a_final_with_no_stated_rights_holds_the_gate_until_the_rights_move(srv, blobs, monkeypatch):
    host, tid = _with_frames(srv, monkeypatch, base=greenlight_open())
    step(srv, host, "greenlight_route", territory_id=tid, by="Aoife")
    slot = _frame(host, tid)
    step(srv, host, "set_rights", sha256=slot["sha256"], rights="unknown", by="Aoife")
    step(srv, host, "set_final", territory_id=tid, slot_id=slot["id"], on=True, by="Aoife")
    assert any(b["kind"] == "picture_rights" for b in host.data["run"]["gate"]["blocked_by"])
    step(srv, host, "set_rights", sha256=slot["sha256"], rights="own", by="Aoife")
    assert not any(b["kind"] == "picture_rights" for b in host.data["run"]["gate"]["blocked_by"])


def test_a_picture_choice_interleaves_with_a_running_step(srv, blobs, monkeypatch):
    host, tid = _with_frames(srv, monkeypatch)
    slot = _frame(host, tid)
    held = Held(srv.model_calls)
    monkeypatch.setattr(tjob, "make_llm", lambda: held)
    st, more = post(srv, "run_ideation", {"step": "more", "territory_id": tid, "by": "Aoife"}, host.clan())
    assert st == 200 and held.entered.wait(10)
    st, body = post(srv, "run_ideation", {"step": "set_rights", "sha256": slot["sha256"], "rights": "licensed", "by": "Aoife"}, host.clan())
    assert st == 200 and body["job"]["state"] == "done" and body["change"] is None
    held.go.set()
    b = _wait(srv, host, more["job"]["id"])
    host.apply(b["change"])
    t2 = next(x for x in host.data["territories"] if x["id"] == tid)
    assert next(s for s in t2["pictures"] if s["id"] == slot["id"])["rights"] == "licensed"


def test_the_pictures_view_names_the_slot_by_picture_id(srv, blobs, monkeypatch):
    host, tid = _with_frames(srv, monkeypatch)
    slot = _frame(host, tid)
    assert step(srv, host, "set_rights", territory_id=tid, picture_id=slot["id"], rights="own", by="Aoife")[0]["job"]["state"] == "done"
    assert step(srv, host, "set_final", territory_id=tid, picture_id=slot["id"], on=True, by="Aoife")[0]["job"]["state"] == "done"
    s2 = next(s for s in next(x for x in host.data["territories"] if x["id"] == tid)["pictures"] if s["id"] == slot["id"])
    assert s2["rights"] == "own" and s2["final"] is True
