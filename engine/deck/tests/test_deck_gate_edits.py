"""deck-gate-edits: gates 2 and 3 edit the way gate 1's beat editor does, with #264's edit, retry and bring-your-own.

Owner (Sai, for Shrey, 2026-11-29): "Extend Shrey's editor". The person's words are applied on the gate's approval with no model call;
a retry (live only) and an own idea are asks the engine acts on once. Every model call here is a stub: no live or paid call, and the
fixtures are invented. Run from ``engine/``: ``PYTHONPATH=. python3 -m pytest -q deck/tests/test_deck_gate_edits.py``.
"""
from __future__ import annotations

import json
import shutil
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

import pytest

from deck import assemble, inputs, profiles, run_state, server as srv, show_work, validate
from deck import gate_edit as ge
from deck import storyline_edit as se

HERE = Path(__file__).parent
TYPES = HERE / "fixtures" / "types"
FERN = HERE / "fixtures" / "fernley"
FILES = {"a0": "a0_intake.json", "a": "a_requirements.json", "b": "b_storyline.json", "c": "c_territories.json", "d": "d_idea.json"}
AT = "2026-11-29T10:00:00Z"


def _st(pid: str = "agency_pitch") -> dict:
    return {k: json.loads((TYPES / pid / f).read_text()) for k, f in FILES.items() if (TYPES / pid / f).exists()}


def _raw(name: str, pid: str = "agency_pitch") -> bytes:
    return (TYPES / pid / name).read_bytes()


def _build(st: dict, pid: str = "agency_pitch") -> dict:
    inp = inputs.load(None, prompt_text=(TYPES / pid / "prompt.txt").read_text().strip())
    return assemble.build(inp, st, client="Fixture Client", project="Fixture Project", profile=profiles.load(pid))


def _terr(raw: bytes, rows: list) -> dict:
    return {"base": se.sha_bytes(raw), "territories": rows, "by": "human:sai", "at": AT}


def _idea(raw: bytes, line: str, idea: str = "") -> dict:
    return {"base": se.sha_bytes(raw), "line": line, "idea": idea, "by": "human:sai", "at": AT}


@pytest.fixture
def stages(tmp_path):
    d = tmp_path / "stages"
    shutil.copytree(FERN / "stages", d)
    return d


# ---------------------------------------------------------------- gate 1: the proposition, through the beat editor's edit

def test_the_proposition_edit_is_the_persons_line_and_shows_on_the_proposition_slide():
    st, raw = _st(), _raw("b_storyline.json")
    beats = [{"key": k, "title": st["b"][k]["title"]} for k in se.section_keys(st["b"])]
    edit = {"base": se.sha_bytes(raw), "beats": beats, "proposition": "Your tap  water, told as your story.", "by": "sai", "at": AT}
    st["b"] = se.apply(st["b"], edit, se.sha_bytes(raw))
    pr = st["b"]["proposition"]
    assert pr["line"] == "Your tap water, told as your story." and pr["person_words"] is True and pr["edited_by"] == "human:sai"
    assert pr["rtbs"], "what the person did not change stays"
    assert show_work.proposition_title(st["b"], "")[1] == "person"
    deck = _build(st)
    prop = next(s for s in deck["slides"].values() if s["type"] == "proposition")
    assert prop["title"] == "Your tap water, told as your story."
    assert "Your tap water, told as your story." in deck["meta"]["storyline"]["yours"], "no later step rewords the person's proposition"
    g = run_state.gate_payload("storyline", _write(st["b"]))
    assert g["proposition"] == {"line": "Your tap water, told as your story.", "words": "yours"}


def test_an_empty_proposition_is_refused_and_an_edit_without_one_keeps_its_old_fingerprint():
    with pytest.raises(se.EditRefused, match="proposition has no words"):
        se.check({"base": "a" * 64, "beats": [{"key": "reframe", "title": "x"}], "proposition": "  "})
    plain = {"base": "a" * 64, "beats": [{"key": "reframe", "title": "x"}]}
    assert se.edit_sha(plain) != se.edit_sha({**plain, "proposition": "y"})


def _write(b: dict) -> Path:
    import tempfile
    d = Path(tempfile.mkdtemp())
    (d / "b_storyline.json").write_text(json.dumps(b))
    return d


# ---------------------------------------------------------------- gate 2: the territories

def test_a_territories_edit_rewords_a_route_adds_the_persons_own_and_keeps_the_rest():
    raw = (FERN / "stages" / "c_territories.json").read_bytes()
    c = json.loads(raw)
    rows = [{"id": t["id"], "name": t["name"], "thought": t.get("thought"), "why": t.get("why")} for t in c["territories"]]
    rows[1] = {**rows[1], "name": "Picture  the Sip, my way"}
    rows.append({"id": "t_own_1", "own": True, "name": "Kettle Off", "thought": "Summer starts when the kettle goes off.", "why": ""})
    new = ge.apply_territories(c, _terr(raw, rows), se.sha_bytes(raw))
    t2 = next(t for t in new["territories"] if t["id"] == "T2")
    assert t2["name"] == "Picture the Sip, my way" and t2["person_words"] == ["name"]
    assert t2["thought"] == next(t for t in c["territories"] if t["id"] == "T2")["thought"]
    own = new["territories"][-1]
    assert own["id"] == "t_own_1" and own["origin"] == "human" and own["why"] == "Brought by the agency's own team."
    assert new["chosen"] == c["chosen"], "the pick stays the approval's"
    assert new["person"]["changed"] == {"T2": ["name"]} and new["person"]["added"] == ["t_own_1"]
    assert ge.applied(new, ge.territories_sha(_terr(raw, rows))) and c["territories"][1]["name"] == "Picture the Sip", "the agents' dict is not changed"


@pytest.mark.parametrize("rows, words", [
    ([{"id": "T1", "name": "x"}, {"id": "T9", "name": "y"}, {"id": "T2", "name": "z"}, {"id": "T3", "name": "w"}], "do not have"),
    ([{"id": "T1", "name": "x"}, {"id": "T2", "name": "y"}], "cannot be taken out"),
])
def test_a_territories_edit_naming_a_missing_route_or_leaving_one_out_is_refused(rows, words):
    raw = (FERN / "stages" / "c_territories.json").read_bytes()
    with pytest.raises(ge.EditRefused, match=words):
        ge.apply_territories(json.loads(raw), _terr(raw, rows), se.sha_bytes(raw))


@pytest.mark.parametrize("edit, words", [
    (None, "must be an object"),
    ({"territories": [{"id": "T1", "name": "x"}]}, "names no file"),
    ({"base": "a" * 64, "territories": []}, "needs the routes"),
    ({"base": "a" * 64, "territories": [{"id": "T1", "name": "  "}]}, "needs a name"),
    ({"base": "a" * 64, "territories": [{"id": "x1", "own": True, "name": "n", "thought": "t"}]}, "names no route"),
    ({"base": "a" * 64, "territories": [{"id": "t_own_1", "own": True, "name": "n"}]}, "and a thought"),
    ({"base": "a" * 64, "territories": [{"id": "T1", "name": "x"}, {"id": "T1", "name": "y"}]}, "repeats"),
    ({"base": "a" * 64, "territories": [{"id": "T1", "name": "x" * (ge.TEXT_MAX + 1)}]}, "longer than"),
])
def test_a_territories_edit_that_cannot_be_applied_is_refused_in_words(edit, words):
    with pytest.raises(ge.EditRefused, match=words):
        ge.check_territories(edit)


def test_a_territories_edit_made_against_other_routes_is_stale():
    raw = (FERN / "stages" / "c_territories.json").read_bytes()
    with pytest.raises(ge.StaleEdit, match="changed since you edited them"):
        ge.apply_territories(json.loads(raw), _terr(b"other", [{"id": "T1", "name": "x"}]), se.sha_bytes(raw))


def test_gate_two_offers_the_routes_for_editing_and_marks_the_persons_words(stages):
    g = run_state.gate_payload("territories", stages)
    assert g["editable"] is True and g["base"] == se.sha_bytes((stages / "c_territories.json").read_bytes())
    raw = (stages / "c_territories.json").read_bytes()
    c = json.loads(raw)
    rows = [{"id": t["id"], "name": t["name"], "thought": t.get("thought"), "why": t.get("why")} for t in c["territories"]]
    rows[0]["thought"] = "Tea goes outside."
    rows.append({"id": "t_own_1", "own": True, "name": "Kettle Off", "thought": "Summer."})
    (stages / "c_territories.json").write_text(json.dumps(ge.apply_territories(c, _terr(raw, rows), se.sha_bytes(raw))))
    g = run_state.gate_payload("territories", stages)
    assert g["territories"][0]["person_words"] == ["thought"] and g["territories"][-1]["origin"] == "human"


# ---------------------------------------------------------------- gate 3: the idea

def test_an_idea_edit_is_the_line_and_sentence_and_the_deck_carries_the_line():
    st, raw = _st(), _raw("d_idea.json")
    st["d"] = ge.apply_idea(st["d"], _idea(raw, "Listen  to your tap.", "Each home hears its own water."), se.sha_bytes(raw))
    assert st["d"]["campaign_line"] == "Listen to your tap." and st["d"]["idea"] == "Each home hears its own water."
    assert st["d"]["person"]["fields"] == ["line", "idea"] and st["d"]["executions"], "the work stays"
    deck = _build(st)
    assert "Listen to your tap." in json.dumps(deck["slides"]) and "Every drop has a story." not in json.dumps(deck["slides"])


def test_the_persons_idea_line_is_not_replaced_by_the_line_the_prompt_states():
    st, raw = _st(), _raw("d_idea.json")
    d = ge.apply_idea(st["d"], _idea(raw, "Listen to your tap."), se.sha_bytes(raw))
    assert assemble.idea_person_line(d) == "Listen to your tap."
    assert assemble.idea_person_line(st["d"]) == "", "the agents' line is not the person's"
    inp = inputs.load(None, prompt_text="Water campaign. One line: 'Drink the tap.'")
    mk = lambda dd: json.dumps(assemble.build(inp, {**st, "d": dd}, client="Fixture Client", project="Fixture Project",  # noqa: E731
                                              profile=profiles.load("agency_pitch"))["slides"])
    agents, mine = mk(st["d"]), mk(d)
    assert "Listen to your tap." in mine and "Listen to your tap." not in agents
    assert mine.count("Drink the tap.") < agents.count("Drink the tap."), "the stated line replaces the agents' line, never the person's"


@pytest.mark.parametrize("edit, words", [
    (None, "must be an object"),
    ({"line": "x"}, "names no file"),
    ({"base": "a" * 64, "line": "  "}, "line has no words"),
    ({"base": "a" * 64, "line": "x", "idea": "y" * (ge.TEXT_MAX + 1)}, "longer than"),
])
def test_an_idea_edit_that_cannot_be_applied_is_refused_in_words(edit, words):
    with pytest.raises(ge.EditRefused, match=words):
        ge.check_idea(edit)


def test_gate_three_shows_the_sentence_and_offers_the_idea_for_editing(stages):
    g = run_state.gate_payload("idea", stages)
    assert g["editable"] is True and g["idea"]["sentence"].startswith("Fernley takes the tea") and "words" not in g["idea"]
    with pytest.raises(ge.StaleEdit):
        ge.apply_idea({}, _idea(b"other", "x"), se.sha_bytes(b"this"))


# ---------------------------------------------------------------- the asks: retry and own idea

def req(rid, gate, kind, **kw):
    return {"id": rid, "gate": gate, "kind": kind, "by": "human:sai", "at": AT, **kw}


def test_a_retry_in_a_replay_is_refused_in_words_and_nothing_changes(stages):
    out = ge.act(stages, [req("r1", "territories", "retry", note="Braver, please")], "territories", live=False)
    assert out["handled"] == ["r1"] and out["dropped"] == [] and (stages / "c_territories.json").exists()
    assert "needs a live run" in ge.view(stages)["requests"]["r1"]["message"] and ge.view(stages)["requests"]["r1"]["status"] == "refused"


def test_a_live_retry_drops_the_stage_and_after_queues_the_note_once_and_acts_once(stages):
    (stages / "c_territories.agents.json").write_text("{}")
    r = req("r2", "territories", "retry", note="Braver, please")
    out = ge.act(stages, [r], "territories", live=True)
    assert set(out["dropped"]) >= {"c_territories.json", "c_territories.agents.json", "d_idea.json", "e_copy.json"}
    assert (stages / "b_storyline.json").exists(), "nothing before the retried step changes"
    assert ge.view(stages)["requests"]["r2"] == {"gate": "territories", "kind": "retry", "status": "done", "message": "the step is written again once, with your note"}
    notes = ge.take_notes(stages)
    assert "Braver, please" in notes["c"] and ge.take_notes(stages) == {}, "a note is read once"
    shutil.copy(FERN / "stages" / "c_territories.json", stages / "c_territories.json")
    assert ge.act(stages, [r], "territories", live=True)["handled"] == [], "already handled"


def test_a_request_for_a_gate_the_run_has_not_reached_waits_even_when_its_stage_file_exists(stages):
    """Codex review: d_idea.json is written but the run still holds gate 2 (or the approvals are in flight): an idea ask waits, never refused."""
    order = ("storyline", "territories", "idea")
    r = req("r7", "idea", "retry", note="braver")
    out = ge.act(stages, [r], "territories", live=True, order=order, current="territories")
    assert out["handled"] == [] and "r7" not in ge.read_ledger(stages)["requests"] and (stages / "d_idea.json").exists()
    out = ge.act(stages, [r], None, live=True, order=order, current="idea")   # stage d being written again: still waits
    assert out["handled"] == []
    out = ge.act(stages, [r], "idea", live=True, order=order, current="idea")
    assert out["handled"] == ["r7"] and ge.view(stages)["requests"]["r7"]["status"] == "done"
    ge.act(stages, [req("r8", "territories", "retry")], None, live=True, order=order, current=None)   # every gate passed: refused in words
    assert "past the territories gate" in ge.view(stages)["requests"]["r8"]["message"]


def test_a_request_at_a_gate_the_run_does_not_hold_is_refused(stages):
    ge.act(stages, [req("r3", "storyline", "retry")], "idea", live=True)
    assert (stages / "b_storyline.json").exists() and "past the storyline gate" in ge.view(stages)["requests"]["r3"]["message"]


def test_a_request_whose_stage_is_not_written_yet_waits(stages):
    (stages / "d_idea.json").unlink()
    assert ge.act(stages, [req("r4", "idea", "retry")], "idea", live=True)["handled"] == []


def test_your_own_idea_live_rewrites_stage_d_around_it_and_pins_the_line_and_sentence(stages):
    own = {"line": "Kettle off, summer on.", "idea": "Fernley is what summer tastes like once the kettle is off."}
    out = ge.act(stages, [req("r5", "idea", "own", own=own)], "idea", live=True)
    assert "d_idea.json" in out["dropped"] and "fit.json" in out["dropped"]
    note = ge.take_notes(stages)["d"]
    assert "Kettle off, summer on." in note and "exactly as written" in note
    shutil.copy(FERN / "stages" / "d_idea.json", stages / "d_idea.json")   # the stubbed model wrote stage d again, with its own line
    assert ge.reapply_pins(stages) == ["campaign_line", "idea"]
    d = json.loads((stages / "d_idea.json").read_text())
    assert d["campaign_line"] == own["line"] and d["idea"] == own["idea"] and d["person"]["line"] == own["line"] and d["executions"]
    assert assemble.idea_person_line(d) == own["line"]


def test_a_rewrite_around_the_persons_edits_writes_stage_b_again_and_keeps_their_words(stages):
    """G1 UAT (2026-12-11): 'Ask the agents to rewrite around my edits' was recorded and never acted on (KINDS was retry and own). Live:
    stage b and everything after it go, stage b reads the person's beats, and once it is written again their words, their own beat and
    their order are put back over it (a beat they took out stays out). A replay refuses it in words and changes nothing."""
    b0 = json.loads((stages / "b_storyline.json").read_text())
    keys = se.section_keys(b0)
    gone, kept = keys[0], keys[1:]
    beats = [{"key": kept[-1], "title": "Summer is the moment for tea, cold.", "words": "yours"}, {"key": None, "title": "My own beat."}] + \
            [{"key": k, "title": b0[k]["title"], "words": "agents"} for k in kept[:-1]]
    r = req("r9", "storyline", "edit", beats=beats, proposition="Tea, outside.")
    out = ge.act(stages, [r], "storyline", live=False)
    assert out["dropped"] == [] and "needs a live run" in ge.view(stages)["requests"]["r9"]["message"]
    r = {**r, "id": "r10"}
    out = ge.act(stages, [r], "storyline", live=True)
    assert "b_storyline.json" in out["dropped"] and "c_territories.json" in out["dropped"]
    assert ge.view(stages)["requests"]["r10"]["status"] == "done"
    note = ge.take_notes(stages)["b"]
    assert "Summer is the moment for tea, cold." in note and "My own beat." in note and "word for word" in note
    rewritten = {**b0, **{k: {**b0[k], "title": b0[k]["title"] + " Rewritten."} for k in keys}}   # the stubbed model wrote every section again
    (stages / "b_storyline.json").write_text(json.dumps(rewritten))
    ge.reapply_pins(stages)
    b = json.loads((stages / "b_storyline.json").read_text())
    assert gone not in b, "a beat the person took out stays out"
    assert b[kept[-1]]["title"] == "Summer is the moment for tea, cold." and b[kept[-1]].get("person_words")
    assert b[kept[0]]["title"] == b0[kept[0]]["title"] + " Rewritten.", "the agents' beats are the rewritten ones"
    assert b["person"]["order"][:2] == [kept[-1], "p1"] and b["person"]["beats"] == [{"id": "p1", "title": "My own beat."}]
    assert se.proposition_line(b) == "Tea, outside."
    before = (stages / "b_storyline.json").read_bytes()
    ge.reapply_pins(stages)
    assert (stages / "b_storyline.json").read_bytes() == before, "applied once"
    with pytest.raises(ge.EditRefused, match="storyline"):
        ge.check_request(req("r11", "territories", "edit", beats=beats))


def test_your_own_idea_in_a_replay_is_refused_in_words_and_nothing_changes(stages):
    """Owner (Sai, 2026-11-29): on a replay 'Build the work around my idea' is off, like Retry; one that arrives anyway is refused."""
    before = (stages / "d_idea.json").read_bytes()
    out = ge.act(stages, [req("r6", "idea", "own", own={"line": "Kettle off.", "idea": "Summer tea."})], "idea", live=False)
    assert out["handled"] == ["r6"] and out["dropped"] == [] and (stages / "d_idea.json").read_bytes() == before
    assert (stages / "fit.json").exists() and ge.read_ledger(stages)["pins"] == {}, "no line and sentence swap, no pin"
    msg = ge.view(stages)["requests"]["r6"]
    assert msg["status"] == "refused" and "needs a live run" in msg["message"] and "needs a live run" in out["notices"][0]


@pytest.mark.parametrize("bad, words", [
    (req("r 1", "idea", "retry"), "needs an id"),
    (req("r1", "budget", "retry"), "gate must be"),
    (req("r1", "idea", "edit", edits={"line": "x"}), "asked at the storyline"),
    (req("r1", "idea", "redo"), "retry, own or edit"),
    (req("r1", "territories", "own", own={"name": "x", "thought": "y"}), "idea gate"),
    (req("r1", "idea", "own", own={"line": "x"}), "needs line and idea"),
    (req("r1", "idea", "retry", note="x" * (ge.NOTE_MAX + 1)), "at most"),
])
def test_requests_the_engine_will_not_take_are_refused_in_words(bad, words):
    with pytest.raises(ge.EditRefused, match=words):
        ge.check_request(bad)


def test_with_notes_adds_the_note_to_the_named_stage_once_on_this_thread_only():
    from deck import stages as st
    seen = []
    orig = st._call
    st._call = lambda stage, user, system: (seen.append((stage, user)), ({}, {}))[1]
    try:
        undo = srv.Server.with_notes({"c": "\n<person_note>braver</person_note>"})
        other = threading.Thread(target=lambda: st._call("c", "another deck's routes", "sys"))
        other.start()
        other.join()
        st._call("b", "story", "sys")
        st._call("c", "routes", "sys")
        st._call("c", "routes again", "sys")
        undo()
    finally:
        st._call = orig
    assert seen == [("c", "another deck's routes"), ("b", "story"), ("c", "routes\n<person_note>braver</person_note>"), ("c", "routes again")]
    assert srv.Server.with_notes({}) is None


def test_the_persons_storyline_note_reaches_the_insight_retry_too():
    """RT1 22: 'Ask the agents to rewrite around my edits' sent the person's beats to stage b's first call only; the insight check's one
    retry (a second stage b call) wrote the storyline without them, and the beat the person added was gone. Stage b reads it on every call."""
    from deck import stages as st
    seen = []
    orig = st._call
    st._call = lambda stage, user, system: (seen.append((stage, user)), ({}, {}))[1]
    try:
        undo = srv.Server.with_notes({"b": "\n<persons_storyline>mine</persons_storyline>"})
        st._call("b", "story", "sys")
        st._call("b", "story again, fixing the insight", "sys")
        undo()
    finally:
        st._call = orig
    assert all(u.endswith("<persons_storyline>mine</persons_storyline>") for _, u in seen), seen


def test_a_live_retry_through_the_server_calls_the_stubbed_model_with_the_note(tmp_path, monkeypatch):
    """The server's whole path in live mode, with run_deck stubbed to one stubbed model call that writes stage c: no live or paid call."""
    from deck import run_deck
    from deck import stages as stg
    prompts = []
    monkeypatch.setattr(stg, "_call", lambda stage, user, system: (prompts.append((stage, user)), ({}, {"usd": 0.0}))[1])

    def fake_main(argv):
        sdir = Path(argv[argv.index("--stages") + 1])
        stg._call("c", "write the territories", "sys")
        shutil.copy(FERN / "stages" / "c_territories.json", sdir / "c_territories.json")
        return {}
    monkeypatch.setattr(run_deck, "main", fake_main)
    s = srv.Server(srv.Settings({"NAPKIN_DECK_DATA": str(tmp_path / "runs"), "NAPKIN_DECK_LIVE": "1"}))
    body = {"doc": "live1", "inputs": {"prompt": {"text": (FERN / "prompt.txt").read_text()}, "kind": "agency"}, "mode": "live", "render": False,
            "approvals": {"storyline": {"decision": "approve"}}}
    d = s.docs.setdefault("live1", srv.Doc(s.s.data / "live1", "live1"))
    d.folder = s.s.data / "live1" / srv.inputs_key(body["inputs"])
    d.stages.mkdir(parents=True)
    for f in ("a0_intake.json", "a_requirements.json", "b_storyline.json", "insight_judge.json", "c_territories.json"):
        shutil.copy(FERN / "stages" / f, d.stages / f)
    v = s.run({**body, "requests": [req("rq1", "territories", "retry", note="Make it braver")]})
    for _ in range(200):
        if not s.docs["live1"].running():
            break
        time.sleep(0.02)
    v = s.view(s.docs["live1"])
    assert v["state"] == "gate" and v["run"]["gate"]["id"] == "territories", v
    assert prompts == [("c", "write the territories\n\n<person_note gate=\"territories\">\nMake it braver\n</person_note>\nA person at the agency asked "
                              "for this step again with the note above. Follow it wherever it does not break a rule above.")]
    assert v["run"]["human"]["requests"]["rq1"]["status"] == "done"


def test_an_idea_ask_sent_while_the_run_holds_gate_two_waits_and_is_acted_on_at_gate_three(tmp_path, monkeypatch):
    """Codex review, through the server: the ask is kept pending while gate 2 is held (stage d already on disk), then acted on once gate 3
    is held. One stubbed model call; no live or paid call."""
    from deck import run_deck
    from deck import stages as stg
    prompts = []
    monkeypatch.setattr(stg, "_call", lambda stage, user, system: (prompts.append((stage, user)), ({}, {"usd": 0.0}))[1])

    def fake_main(argv):
        sdir = Path(argv[argv.index("--stages") + 1])
        stg._call("d", "write the idea", "sys")
        shutil.copy(FERN / "stages" / "d_idea.json", sdir / "d_idea.json")
        return {}
    monkeypatch.setattr(run_deck, "main", fake_main)
    s = srv.Server(srv.Settings({"NAPKIN_DECK_DATA": str(tmp_path / "runs"), "NAPKIN_DECK_LIVE": "1"}))
    body = {"doc": "w1", "inputs": {"prompt": {"text": (FERN / "prompt.txt").read_text()}, "kind": "agency"}, "mode": "live", "render": False,
            "stop_at_every_step": True, "requests": [req("rq9", "idea", "retry", note="Warmer")]}
    d = s.docs.setdefault("w1", srv.Doc(s.s.data / "w1", "w1"))
    d.folder = s.s.data / "w1" / srv.inputs_key(body["inputs"])
    d.stages.mkdir(parents=True)
    for f in ("a0_intake.json", "a_requirements.json", "b_storyline.json", "insight_judge.json", "c_territories.json", "d_idea.json"):
        shutil.copy(FERN / "stages" / f, d.stages / f)
    v = s.run({**body, "approvals": {"storyline": YES}})
    assert v["state"] == "gate" and v["run"]["gate"]["id"] == "territories" and "human" not in v["run"], "the ask waits"
    s.run({**body, "approvals": {"storyline": YES, "territories": YES}})
    for _ in range(200):
        if not s.docs["w1"].running():
            break
        time.sleep(0.02)
    v = s.view(s.docs["w1"])
    assert v["state"] == "gate" and v["run"]["gate"]["id"] == "idea" and v["run"]["human"]["requests"]["rq9"]["status"] == "done", v
    assert len(prompts) == 1 and prompts[0][0] == "d" and "Warmer" in prompts[0][1]


# ---------------------------------------------------------------- over HTTP, in a replay (the Fernley recording, no model)

INPUTS = {"prompt": {"text": (FERN / "prompt.txt").read_text().strip(), "client": "Fernley Drinks Ltd (FICTIONAL)", "project": "Fernley Tea 2027", "agency": ""},
          "kind": "agency", "format": "pitch"}


@pytest.fixture
def engine(tmp_path):
    cfg = srv.Settings({"NAPKIN_DECK_DATA": str(tmp_path / "runs"), "NAPKIN_DECK_REPLAY": str(FERN / "stages"), "NAPKIN_DECK_PORT": "0"})
    httpd = srv.serve(cfg)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    yield type("E", (), {"base": f"http://127.0.0.1:{httpd.server_address[1]}", "dir": tmp_path / "runs"})
    httpd.shutdown()


def call(base, path, body=None):
    r = urllib.request.Request(base + path, data=None if body is None else json.dumps(body).encode(), method="GET" if body is None else "POST",
                               headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(r, timeout=20) as resp:
            return resp.status, json.loads(resp.read())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"{}")


def go(e, approvals=None, **kw):
    st, v = call(e.base, "/run", {"doc": "doc1", "inputs": INPUTS, "approvals": approvals or {}, "mode": "replay", "render": False, "stop_at_every_step": True, **kw})   # all three gates held (DECK_AUTOPICK passes them otherwise)
    assert st == 202, v
    end = time.time() + 20
    while time.time() < end:
        _, v = call(e.base, "/run/doc1")
        if v["state"] in ("gate", "done", "failed"):
            return v
        time.sleep(0.05)
    raise AssertionError("the run did not settle")


def stage(e, name):
    return json.loads(next((e.dir / "doc1").glob(f"*/stages/{name}")).read_text())


YES = {"decision": "approve"}


def test_over_http_gate_two_and_three_edits_apply_on_approval_and_a_retry_in_replay_is_refused(engine):
    go(engine)
    v = go(engine, approvals={"storyline": YES})
    g = v["run"]["gate"]
    assert g["id"] == "territories" and g["editable"] is True
    rows = [{"id": t["id"], "name": t["name"], "thought": t["thought"], "why": t.get("why") or ""} for t in g["territories"]]
    rows[0]["name"] = "Tea Goes Out"
    rows.append({"id": "t_own_1", "own": True, "name": "Kettle Off", "thought": "Summer starts when the kettle goes off."})
    te = {"base": g["base"], "territories": rows, "by": "human:ana", "at": AT}
    v = go(engine, approvals={"storyline": YES}, requests=[req("rq1", "territories", "retry", note="sharper")])
    assert v["run"]["human"]["requests"]["rq1"]["status"] == "refused" and any("live run" in n for n in v["notices"])
    st, bad = call(engine.base, "/run", {"doc": "doc1", "inputs": INPUTS, "approvals": {"storyline": YES, "territories": YES}, "mode": "replay",
                                          "render": False, "stop_at_every_step": True, "territories_edit": {**te, "base": "b" * 64}})
    assert st == 409 and bad["error"]["type"] == "territories_changed"
    v = go(engine, approvals={"storyline": YES, "territories": {**YES, "picked": "T1"}}, territories_edit=te)
    assert v["run"]["gate"]["id"] == "idea" and any("Replay: your routes' words" in n for n in v["notices"])
    c = stage(engine, "c_territories.json")
    assert c["territories"][0]["name"] == "Tea Goes Out" and c["territories"][-1]["origin"] == "human"
    assert stage(engine, "c_territories.agents.json")["territories"][0]["name"] == "Tea's Day Out", "the agents' routes are kept"
    gi = v["run"]["gate"]
    own = req("rq2", "idea", "own", own={"line": "Kettle off.", "idea": "Summer tea."})
    v = go(engine, approvals={"storyline": YES, "territories": {**YES, "picked": "T1"}}, territories_edit=te, requests=[own])
    assert v["run"]["human"]["requests"]["rq2"]["status"] == "refused" and "needs a live run" in v["run"]["human"]["requests"]["rq2"]["message"]
    assert stage(engine, "d_idea.json")["campaign_line"] == "Tea's day out." and v["run"]["mode"] == "replay", "a replay never swaps the line in"
    ie = {"base": gi["base"], "line": "Kettle off, summer on.", "idea": gi["idea"]["sentence"], "by": "human:ana", "at": AT}
    v = go(engine, approvals={"storyline": YES, "territories": YES, "idea": YES}, territories_edit=te, idea_edit=ie)
    assert v["state"] == "done", v.get("error")
    assert stage(engine, "d_idea.json")["campaign_line"] == "Kettle off, summer on."
    assert "Kettle off, summer on." in json.dumps(v["payload"]["deck"]["slides"])


def test_over_http_a_bad_gate_edit_is_a_400_before_anything_runs(engine):
    st, v = call(engine.base, "/run", {"doc": "d", "inputs": INPUTS, "mode": "replay", "idea_edit": {"base": "a" * 64, "line": " "}})
    assert st == 400 and "idea_edit: the idea line has no words" in v["error"]["message"]
    st, v = call(engine.base, "/run", {"doc": "d", "inputs": INPUTS, "mode": "replay", "requests": [{"id": "x", "gate": "idea", "kind": "edit"}]})
    assert st == 400 and "asked at the storyline" in v["error"]["message"]


def test_presented_slides_never_carry_the_person_record():
    st, raw = _st(), _raw("d_idea.json")
    st["d"] = ge.apply_idea(st["d"], _idea(raw, "Listen to your tap."), se.sha_bytes(raw))
    deck = _build(st)
    assert "persons_lines" not in deck["meta"] and validate.presented(deck)


# ---------------------------------------------------------------- UAT 2026-12-11 (run eb13b300): Approve after a rewrite around the person's edits

def test_approve_after_a_rewrite_around_edits_and_more_beats_builds_past_the_limit(tmp_path, monkeypatch):
    """The tester's sequence on a credentials deck: gate 1; 'Ask the agents to rewrite around my edits' (beat 3 reworded, beats added; the
    stubbed rewrite stands in for stage b written live again, the pin puts the words back); a beat added again and moved up; Approve to the
    end. The person's beats are never moved by the cap, so the story ran past the deck's limit and the reserve step refused with 'no room:
    ... 0 more asked for' (a SystemExit the server reported as run_deck's --dev WARNING). The deck is built with every beat of theirs, the
    length is said as their beats' doing, and no model is called."""
    from deck import spec, stages as stg
    monkeypatch.setattr(spec, "RESERVE", True)
    monkeypatch.setattr(spec, "RECIPES", True)
    monkeypatch.setattr(spec, "AUTOPICK", False)
    monkeypatch.setattr(stg, "_call", lambda *a, **k: (_ for _ in ()).throw(AssertionError("no model call")))
    cred = TYPES / "credentials"
    s = srv.Server(srv.Settings({"NAPKIN_DECK_DATA": str(tmp_path / "runs"), "NAPKIN_DECK_REPLAY": str(cred)}))
    inp = {"prompt": {"text": (cred / "prompt.txt").read_text().strip(), "client": "Fixture Client", "project": "Fixture Project", "agency": ""},
           "kind": "agency", "format": "pitch", "deck_type": {"id": "credentials"}}
    body = {"doc": "u1", "inputs": inp, "mode": "replay", "render": False, "stop_at_every_step": True}

    def settle():
        for _ in range(600):
            if not s.docs["u1"].running():
                return s.view(s.docs["u1"])
            time.sleep(0.02)
        raise AssertionError("the run did not settle")
    s.run({**body, "approvals": {}})
    assert settle()["run"]["gate"]["id"] == "storyline"
    st = next((tmp_path / "runs" / "u1").glob("*/stages"))
    b0 = json.loads((st / "b_storyline.json").read_text())
    keys = se.section_keys(b0)
    beats = [{"key": k, "title": se.clean_title(b0[k]["title"]), "words": "agents"} for k in keys]
    beats[2] = {**beats[2], "title": "Our third beat, in our words.", "words": "yours"}
    beats += [{"key": None, "title": f"Our own point {c}."} for c in "ABC"]
    r = req("r1", "storyline", "edit", beats=beats)
    assert ge.act(st, [r], "storyline", live=True)["dropped"] == ["b_storyline.json"]
    ge.take_notes(st)
    (st / "b_storyline.json").write_text(json.dumps({**b0, **{k: {**b0[k], "title": se.clean_title(b0[k]["title"]) + " Rewritten."} for k in keys}}))
    assert ge.reapply_pins(st) is not None and json.loads((st / "b_storyline.json").read_text())["person"]["beats"]
    s.run({**body, "approvals": {}, "requests": [r]})
    g = settle()["run"]["gate"]
    eb = [{"key": x["key"], "title": x["title"]} for x in g["beats"]]
    eb.insert(1, {"key": None, "title": "One more point of ours."})   # added again and moved up
    edit = {"base": g["base"], "beats": eb, "by": "human:sai", "at": AT}
    s.run({**body, "approvals": {"storyline": YES}, "storyline_edit": edit, "requests": [r]})
    v = settle()
    assert v["state"] == "done", v.get("error")
    deck = v["payload"]["deck"]
    titles = [deck["slides"][x]["title"] for x in validate.presented(deck)]
    mine = ["One more point of ours.", "Our third beat, in our words."] + [f"Our own point {c}." for c in "ABC"]
    assert all(t in titles for t in mine), titles
    assert titles.index("One more point of ours.") < titles.index("Our own point A."), "moved up"
    pr = deck["meta"]["present"]
    assert pr["presented"] > pr["limit"] and pr["past_limit"] == "beats" and "your own storyline beats" in pr["why"]


def test_a_refusal_is_reported_in_its_own_words_never_as_the_dev_warning():
    """UAT 2026-12-11 (eb13b300): the server reported the engine's last stderr line, run_deck's --dev WARNING, and lost the refusal."""
    warn = "WARNING: --dev: the spend ledger or deck id was set by hand.\n"
    assert srv.refusal_reason(SystemExit("refused: no room"), warn) == "refused: no room"
    assert srv.refusal_reason(SystemExit(2), "usage: run_deck ...\nrun_deck: error: --until x: no such stage\n" + warn) == "run_deck: error: --until x: no such stage"
    assert srv.refusal_reason(SystemExit(3), warn) == "the engine stopped (exit 3)"


def test_the_server_passes_hosted_so_the_dev_warning_is_not_said_on_every_run(tmp_path, capsys):
    from deck import run_deck
    s = srv.Server(srv.Settings({"NAPKIN_DECK_DATA": str(tmp_path / "runs")}))
    d = srv.Doc(tmp_path / "runs" / "x", "x")
    argv = s.image_args(d, {"approvals": {}}, None)
    assert argv[argv.index("--dev"):argv.index("--dev") + 2] == ["--dev", "--hosted"]
    for extra, said in ((["--hosted"], False), ([], True)):
        with pytest.raises(SystemExit):   # --yes-cost with pictures off is refused just after the warning would be said
            run_deck.main(["--prompt-text", "x", "--stages", str(tmp_path / "st"), "--client", "c", "--project", "p", "--out", str(tmp_path / "o"),
                           "--dev", "--deck-id", "x", "--images", "off",
                           "--yes-cost", "c1", *extra])
        assert ("Never use this for a real run" in capsys.readouterr().err) is said
