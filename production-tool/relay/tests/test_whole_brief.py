"""The whole brief and its pictures for the Set's Producer (features/producer-whole-brief.clan, owner 2026-12-30): what
set_plan reads of brief.whole, the brief first with a cache point after it, the trace's counts, the brief's pictures
labelled as from the brief, and that none of the brief's words reach Napkin's own records. No model call: fakes only."""

from __future__ import annotations

import copy
import json
from types import SimpleNamespace

import pytest

import brief as briefs
import dogfood
import setplan
from director import metrics
from director.model import AnthropicWire, ModelPort, Reply, Usage
from test_set_plan import ANSWER, Port, harness, post, req, set_request

MARK = "QUAYMARKWORD"  # a word that must never reach a record or the trace
WHOLE = {"parts": [
    {"path": "single_minded_proposition", "label": "Proposition", "text": "The slowest market on the quay."},
    {"path": "objectives.commercial", "label": "Objectives: commercial", "text": f"Lift footfall by 12% ({MARK})."},
    {"path": "background", "label": "Background", "text": "A weekend market on a working quay."},
    {"path": "budget_and_scope", "label": "Budget & scope", "text": "Build budget EUR 80,000 all in; 24 stalls of 3 x 3 m.",
     "confidential": True},
    {"path": "mandatories", "label": "Mandatories", "text": "Keep the fire lane 6 m wide\nNo neon"},
]}
BRIEF = {"title": "Quay market", "spine": {
    "proposition": "The slowest market on the quay.", "insight": "People want to linger.", "audience": "Families.",
    "tone": "Warm.", "feel": "At ease.", "format": "One weekend", "scope": "Build budget EUR 80,000 all in.",
    "mandatories": ["Keep the fire lane 6 m wide"], "donts": ["No neon"], "open_questions": ["Power on the quay?"],
    "pictures": ["texture: timber stall front"]}, "whole": WHOLE}


# ── brief.py: what set_plan reads of the whole brief ─────────────────────────
def test_set_plan_reads_the_hard_lists_and_the_whole_brief_and_not_the_soft_parts_twice():
    block = briefs.for_op("set_plan", {"brief": copy.deepcopy(BRIEF)})["brief"]
    assert block["whole"] == WHOLE
    assert set(block["spine"]) == {"mandatories", "donts", "open_questions", "pictures"}
    assert block["spine"]["mandatories"] == BRIEF["spine"]["mandatories"]
    assert briefs.ENTIRE == {"set_plan": 40000}


def test_every_other_op_reads_its_spine_exactly_as_before_whatever_the_job_carries():
    for op in briefs.BRIEF_OPS:
        if op == "set_plan":
            continue
        with_whole = briefs.for_op(op, {"brief": copy.deepcopy(BRIEF)})
        without = briefs.for_op(op, {"brief": {k: v for k, v in copy.deepcopy(BRIEF).items() if k != "whole"}})
        assert with_whole == without, op
        assert "whole" not in json.dumps(with_whole), op


def test_without_a_whole_brief_set_plan_reads_the_spine_as_before():
    spine_only = {k: v for k, v in copy.deepcopy(BRIEF).items() if k != "whole"}
    block = briefs.for_op("set_plan", {"brief": spine_only})["brief"]
    assert "whole" not in block and {"proposition", "scope", "insight"} <= set(block["spine"])


def test_a_long_brief_is_cut_only_at_its_end_within_40000_characters():
    parts = [{"path": f"p{i}", "label": f"Part {i}", "text": ("word " * 1800).strip()} for i in range(6)]  # 6 x 8,999
    got = briefs.whole_for("set_plan", {"parts": parts})
    texts = [p["text"] for p in got["parts"]]
    assert sum(map(len, texts)) <= 40000 and got["cut"] is True
    assert texts[:4] == [p["text"] for p in parts[:4]]  # whole, in order
    assert got["parts"][-1].get("cut") is True and texts[-1].endswith("…")
    assert briefs.whole_for("write", {"parts": parts}) is None


# ── setplan.py: the brief first, with a cache point; counts in the trace ─────
def test_the_brief_goes_first_and_the_planner_sends_it_as_the_lead():
    r = req(refs=[])
    r["input"]["brief"] = copy.deepcopy(BRIEF)
    body, _ = setplan.payload(r)
    assert list(body)[0] == "brief" and body["brief"]["whole"] == WHOLE
    port = Port(ANSWER)
    out = setplan.SetPlanner(port).plan(r)
    call = port.calls[0]
    assert call["lead"] == {"brief": body["brief"]} and "brief" not in call["payload"]
    got = out["_received"]
    assert got["wholeChars"] == sum(len(p["text"]) for p in WHOLE["parts"]) and got["wholeParts"] == 5
    assert got["read"]["wholeParts"] == 5
    assert MARK not in json.dumps(got)


def test_a_job_without_a_brief_sends_no_lead():
    port = Port(ANSWER)
    setplan.SetPlanner(port).plan(req())
    assert "lead" not in port.calls[0]


def test_a_picture_from_the_brief_is_labelled_so_and_never_goes_as_artwork_or_a_logo():
    asset = {"sha256": "sha256:" + "a" * 64, "url": "https://cdn.example/in/a.png", "mime": "image/png"}
    refs = setplan.refs_for([{"role": "texture", "name": "Timber stall front", "asset": asset, "from": "brief"},
                             {"role": "artwork", "name": "Hero art", "asset": asset, "from": "brief"},
                             {"role": "artwork", "name": "Own art", "asset": asset}])
    assert refs[0]["from"] == "the brief" and refs[0]["role"] == "texture"
    assert refs[1]["role"] == "style" and refs[2]["role"] == "artwork" and "from" not in refs[2]
    r = req(refs=[{"role": "texture", "name": "Timber stall front", "asset": asset, "from": "brief"}])
    from test_set_plan import _png
    body, images = setplan.payload(r, fetch=lambda url: _png())
    assert body["pictures"][0]["from"] == "the brief" and len(images) == 1
    got = setplan.received(r, body)
    assert got["refsFromBrief"] == 1


def test_a_40000_character_brief_is_counted_in_the_hold_before_the_call():
    lead = "x" * 40000
    kw = {"system": "", "schema": {}, "turns": [{"role": "user", "text": "<input>{}</input>", "lead": lead, "images": []}]}
    assert setplan._input_tokens(kw) >= 40000 // setplan.CHARS_A_TOKEN
    assert setplan.CAPS["build"].hard_tokens == setplan.MAX_TOKENS  # the room the answer keeps, whatever the brief


def test_a_job_with_the_whole_brief_and_pictures_from_it_is_a_valid_set_plan_job():
    h, tok = harness(setplan.SetPlanner(Port(ANSWER)))
    body = set_request(refs=[{"role": "style", "name": "Quay mood", "from": "brief",
                              "asset": {"sha256": "sha256:" + "b" * 64, "url": "https://cdn.example/in/b.png", "mime": "image/png"}}])
    body["input"]["brief"] = copy.deepcopy(BRIEF)
    post(h, tok, body)
    old = set_request()
    old["input"]["brief"] = {k: v for k, v in copy.deepcopy(BRIEF).items() if k != "whole"}
    post(h, tok, old)
    bad = set_request()
    bad["input"]["brief"] = {**copy.deepcopy(BRIEF), "whole": {"parts": [{"path": "x", "label": "X", "text": "y", "secret": 1}]}}
    post(h, tok, bad, expect=400)


# ── the port: the lead's block and its cache point ───────────────────────────
class Wire:
    api = "anthropic"

    def __init__(self):
        self.calls = []

    def send(self, **kw):
        self.calls.append(kw)
        return Reply(json.dumps({"ok": True}), "ok", (100, 10))


def test_the_port_sends_the_lead_first_in_the_turn_and_records_it_apart():
    wire = Wire()
    port = ModelPort(wire, "m", timeout=5)
    port.call("set_plan", "sys", {"step": "site"}, {"type": "object"}, usage=Usage(), attribution="j",
              lead={"brief": {"title": "T", "spine": {}}})
    turn = wire.calls[0]["turns"][0]
    assert turn["lead"].startswith("Task: set_plan\n\n<input>\n{\"brief\"") and turn["lead"].endswith("</input>")
    assert turn["text"] == '<input>\n{"step":"site"}\n</input>'


class Client:
    """An Anthropic client double: refuses a cache point in a turn once when `refuse` is set."""

    def __init__(self, refuse=False):
        self.refuse, self.sent = refuse, []
        self.messages = SimpleNamespace(create=self.create)

    def with_options(self, **kw):
        return self

    def create(self, **kw):
        self.sent.append(kw)
        marked = any(isinstance(m["content"], list) and any("cache_control" in b for b in m["content"]) for m in kw["messages"])
        if self.refuse and marked:
            e = Exception("messages.0.content.0.cache_control: not supported here")
            e.status_code, e.message = 400, str(e)
            raise e
        usage = SimpleNamespace(input_tokens=10, output_tokens=5, cache_creation_input_tokens=0, cache_read_input_tokens=0)
        return SimpleNamespace(usage=usage, content=[SimpleNamespace(type="text", text="{}")], stop_reason="end_turn")


TURN = {"role": "user", "lead": "LEAD", "text": "REST", "images": [{"media_type": "image/png", "data": "QQ=="}]}
SEND = dict(model="m", system="s", schema={}, purpose="set_plan", max_tokens=10, effort=None, timeout=5, schema_mode="prompt")


def test_the_lead_is_the_first_block_with_a_cache_point_then_the_pictures_then_the_rest():
    client = Client()
    AnthropicWire(client).send(turns=[TURN], **SEND)
    content = client.sent[0]["messages"][0]["content"]
    assert content[0] == {"type": "text", "text": "LEAD", "cache_control": {"type": "ephemeral"}}
    assert content[1]["type"] == "image" and content[-1] == {"type": "text", "text": "REST"}


def test_an_endpoint_that_refuses_the_cache_point_gets_the_lead_without_one_from_then_on():
    client = Client(refuse=True)
    wire = AnthropicWire(client, api="bedrock")
    reply = wire.send(turns=[TURN], **SEND)
    assert reply.stop == "ok" and len(client.sent) == 2 and wire.lead_cache is False
    assert "cache_control" not in client.sent[1]["messages"][0]["content"][0]
    wire.send(turns=[TURN], **SEND)
    assert len(client.sent) == 3  # no second refusal


# ── never into Napkin's own records ──────────────────────────────────────────
def _text(payload: dict) -> str:
    return f"<input>\n{json.dumps(payload, separators=(',', ':'))}\n</input>"


def test_the_recording_leaves_out_a_whole_brief_an_empty_spine_and_a_read_of_the_brief():
    cases = [
        {"step": "site", "brief": {"title": "T", "spine": {}, "whole": WHOLE}},
        {"step": "site", "brief": {"title": "T", "whole": WHOLE}},
        {"step": "site", "brief": {"title": "T", "spine": {}}},
        {"source": {"kind": "brief", "name": "Quay brief"}, "text": f"Objectives: {MARK}"},
        {"setPlan": {"step": "read", "reading": {"kind": "brief", "name": "Quay brief", "text": f"Objectives: {MARK}"}}},
    ]
    for c in cases:
        text, n = metrics.without_briefs(_text(c))
        assert n == 1 and MARK not in text and "Lift footfall" not in text, c
    kept, n = metrics.without_briefs(_text({"source": {"kind": "note", "name": "N"}, "text": "a note"}))
    assert n == 0 and "a note" in kept


def test_a_recorded_call_with_the_brief_as_its_lead_holds_none_of_its_words(tmp_path, monkeypatch):
    monkeypatch.setenv("NAPKIN_RECORD_DIR", str(tmp_path))
    port = ModelPort(Wire(), "m", timeout=5)
    port.call("set_plan", "sys", {"step": "site"}, {"type": "object"}, usage=Usage(), attribution="j",
              lead={"brief": copy.deepcopy(BRIEF)})
    line = (tmp_path / "model_calls.jsonl").read_text()
    assert MARK not in line and "EUR 80,000" not in line
    assert json.loads(line)["briefs_left_out"] == 1


def test_the_dogfood_record_drops_a_brief_with_the_whole_brief():
    body = set_request()
    body["input"]["brief"] = copy.deepcopy(BRIEF)
    raw, went = dogfood.without_brief(json.dumps(body).encode())
    assert went and MARK.encode() not in raw and b"whole" not in raw


@pytest.mark.parametrize("word", ["`brief.whole`", "the brief", "never give a cost or a price of your own"])
def test_the_prompt_says_how_to_read_the_whole_brief_and_its_pictures(word):
    assert word in setplan.system_prompt()
