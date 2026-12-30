"""Skye's `write` op (features/script-editor.clan): internal, no spend, the text quota, crew skye,
unknown @names reach her as written, the tenant's text-model hook, a question as needs_input
that an answer resumes, base_hash echoed, and the prompt's contract with a fake model."""

from __future__ import annotations

import json
from pathlib import Path

from conftest import envelope
from contracts_dir import contracts_dir
from director import new_id
from writer import ModelWriter, PassthroughWriter, output_schema, rough_seconds, settle

BASE = "sha256:" + "d" * 64


def write_input(intent="tighten", text="@maya_front walks the waterline. The light is low and gold.", **extra) -> dict:
    return {"write": {
        "intent": intent,
        "target": {"kind": "shot", "id": new_id("shot")},
        "base_hash": BASE,
        "lines": [{"type": "action", "text": text}, {"type": "direction", "text": "Unhurried."}],
        "context": {"script_title": "First Light", "target_s": 15, "neighbours": "Shot 2: The sea.",
                    "refs": [{"name": "maya_front", "role": "character"}]},
        **extra,
    }}


def post_write(h, token, expect=200, **kw):
    req = {**envelope("write", new_id("job")), "node": {"kind": "script", "id": new_id("script")}, "input": write_input(**kw)}
    return h.call("POST", "/jobs", req, token, expect=expect)


def test_write_is_skyes_internal_job_on_the_text_quota_with_no_spend(h):
    token = h.as_person()
    _, job = post_write(h, token)
    assert job["state"] == "completed"
    assert (job["crew"], job["quotaClass"], job["op"]) == ("skye", "text", "write")
    assert "provider" not in job
    assert job["cost"]["estimate"] == 0 and job["cost"]["reserved"] == 0
    assert h.store.counters("spend").get("usd", 0) == 0
    for p in h.providers.values():
        assert p.submits == []
    [draft] = job["writes"]
    assert draft["base_hash"] == BASE  # echoed: a draft lands after a reload, and goes stale on Keep if the text moved
    assert draft["lines"][0]["text"] == "@maya_front walks the waterline."
    assert draft["note"] == "I tightened it."
    assert job["director"]["promptVersion"] == "skye.v10"


def test_a_draft_writes_from_the_instruction_not_the_items_words(h):
    # Owner's named bug (2026-11-03): a draft's brief is the instruction, never the item's prose, so
    # the prompt is never diffed as the writer's own words. The draft is a short screenplay from it.
    token = h.as_person()
    _, job = post_write(h, token, intent="draft", text="", instruction="A runner drinks Lumen water at dawn.")
    assert job["state"] == "completed"
    draft = job["writes"][0]
    assert draft["mode"] == "draft"
    # A slugline first, then the brief turned into scene action — more than one line, not an echo.
    assert draft["lines"][0]["text"] == "INT. DAWN - DAY"
    assert len(draft["lines"]) >= 2
    assert "runner drinks Lumen water" in " ".join(l["text"] for l in draft["lines"])


def test_the_mode_is_echoed_on_every_draft(h):
    token = h.as_person()
    _, revise = post_write(h, token, intent="tighten")
    assert revise["writes"][0]["mode"] == "revise"  # the default for a non-draft intent
    _, drafted_job = post_write(h, token, intent="draft", instruction="An idea.")
    assert drafted_job["writes"][0]["mode"] == "draft"


def test_fit_seconds_sets_the_length_and_add_beat_keeps_beats_inside_it(h):
    token = h.as_person()
    _, fit = post_write(h, token, intent="fit_seconds", seconds=1.6)
    assert fit["writes"][0]["duration_s"] == 1.6
    assert fit["writes"][0]["note"] == "I tightened it to fit 1.6 s."
    _, beat = post_write(h, token, intent="add_beat", seconds=0.5)
    assert beat["writes"][0]["new_beats"][0] == {"kind": "moment", "at_s": 0.5, "text": "A beat to breathe."}


def test_an_unknown_name_reaches_skye_as_written(h):
    token = h.as_person()
    _, job = post_write(h, token, intent="cut_name", text="A @jogger runs past far behind @maya_front.", name="jogger")
    assert job["state"] == "completed"
    assert job["writes"][0]["lines"][0]["text"] == "A runs past far behind @maya_front."


def test_an_agency_that_turned_claude_off_is_refused_before_quota(h):
    # tenant-limits' allow.claude is the agency's say on script text reaching the text model.
    token = h.as_person(team="red")
    tid = h.people[token]["tenant"]["id"]
    h.store.put_tenant({"tenantId": tid, "agency": "red", "enabled": True,
                        "allow": {"claude": False, "makers": ["runway", "google"]}})
    h.relay._tenants.pop(tid, None)
    _, out = post_write(h, token, expect=403)
    assert out["error"]["code"] == "not_allowed"
    assert out["error"]["message"] == "Skye writes with Claude, which your agency has turned off."


def test_a_write_without_its_input_is_invalid(h):
    token = h.as_person()
    req = {**envelope("write", new_id("job")), "input": {"text": "x"}}
    _, out = h.call("POST", "/jobs", req, token, expect=400)
    assert out["error"]["code"] == "invalid_input"


def test_a_question_waits_in_needs_input_and_the_answer_resumes_it(h):
    token = h.as_person()
    _, job = post_write(h, token, intent="draft", text="[ask] a jogger")
    assert job["state"] == "needs_input"
    q = job["question"]
    assert q["id"].startswith("q_") and job["cost"]["reserved"] == 0
    body = {"contractVersion": "3", "questionId": q["id"], "optionId": "maya"}
    _, done = h.call("POST", f"/jobs/{job['jobId']}/answer", body, token, expect=200)
    assert done["state"] == "completed"
    assert done["writes"][0]["base_hash"] == BASE


# ── the prompt's contract, with a fake model ────────────────────────────────

class FakePort:
    """The model port's call(): records what it was asked, answers with a fixture (a list: one per call)."""

    def __init__(self, answer: dict | list[dict]):
        self.answers, self.asked = (answer if isinstance(answer, list) else [answer]), []

    def call(self, purpose, system, payload, schema, *, usage, attribution, model=None, max_tokens=None, **_):
        self.asked.append({"purpose": purpose, "system": system, "payload": payload, "schema": schema, "model": model})
        return json.loads(json.dumps(self.answers[min(len(self.asked), len(self.answers)) - 1]))


def test_the_model_writer_asks_sonnet_with_skye_v3_and_the_relay_owns_target_and_hash():
    target = {"kind": "shot", "id": new_id("shot")}
    other = {"kind": "shot", "id": new_id("shot")}
    port = FakePort({"writes": [
        {"target": target, "base_hash": "sha256:" + "0" * 64, "lines": [{"type": "action", "text": "She stops."}], "note": "I tightened it." * 30},
        {"target": other, "base_hash": BASE, "lines": [{"type": "action", "text": "Not mine."}], "note": "x"},
    ], "rationale": "Shorter verbs."})
    w = ModelWriter(port, contracts_dir())
    inp = write_input()
    inp["write"]["target"] = target
    out = w.write({"op": "write", "jobId": new_id("job"), "input": inp})
    [asked] = port.asked
    # No model of her own: the port's route (writer.make hands her the director's, below).
    assert asked["purpose"] == "writer" and asked["model"] is None
    assert asked["system"].startswith("# Skye · scripts (skye.v10)")
    assert asked["payload"]["input"]["write"]["context"]["refs"] == [{"name": "maya_front", "role": "character"}]
    assert [d["target"] for d in out["writes"]] == [target]
    assert out["writes"][0]["base_hash"] == BASE
    assert len(out["writes"][0]["note"]) == 200
    assert "price" not in asked["system"].lower().replace("no prices", "")


def test_the_output_schema_takes_writes_or_a_question_and_nothing_else():
    from jsonschema import Draft202012Validator

    v = Draft202012Validator(output_schema(contracts_dir()))
    ok = {"writes": [{"target": {"kind": "beat", "id": new_id("beat")}, "base_hash": BASE, "lines": [{"type": "dialogue", "text": "Hi."}], "note": "I said it another way."}]}
    assert not list(v.iter_errors(ok))
    assert list(v.iter_errors({"writes": [], "chat": "hello"}))
    assert list(v.iter_errors({"writes": [{**ok["writes"][0], "new_beats": [{"kind": "moment", "at_s": 0.3, "text": "x"}]}]}))


def test_every_passthrough_intent_validates_against_the_contract():
    from contracts import Contracts
    from writer import check

    c = Contracts()
    for intent in ("draft", "tighten", "fit_seconds", "add_beat", "write_vo", "rephrase", "cut_name", "instruct"):
        out = PassthroughWriter().write({"input": write_input(intent, seconds=2, name="maya_front")})
        assert out["writes"], intent
        assert check(c, out) == [], (intent, check(c, out))


def test_a_free_instruct_lands_as_a_revise_with_its_note(h):
    # The 'Tell Skye' field: a free instruction on a selection, a revise (word-diff). The passthrough
    # cannot follow it, so it returns the words unchanged; the mode is echoed for the landing code.
    token = h.as_person()
    _, job = post_write(h, token, intent="instruct", mode="revise", instruction="make her sound colder")
    assert job["state"] == "completed"
    draft = job["writes"][0]
    assert draft["mode"] == "revise"
    assert draft["note"] == "I did what you asked."


def test_the_prompt_sizes_a_page_by_the_bands_rule_and_keeps_the_spoken_lines_and_v7_still_loads():
    """Live test 2026-11-18: a 15 s film drafted at about 60 s on the band; since skye.v6 a page is sized by the band's
    rule (web script/compose.ts roughSeconds = writer.rough_seconds). UAT round 3 (R3-F7): "Make it 10 seconds" cut the
    whispered line the person had just asked for; since skye.v7 rule 11 keeps every spoken line. skye.v7 stays
    loadable for a rollback."""
    root = Path(__file__).parent.parent / "prompts"
    for v in ("skye.v7", "skye.v8"):
        text = (root / f"{v}.md").read_text()
        assert "10. Length." in text and "2.5 words a second" in text and "1 s for every 6 words" in text, v
        assert "input.write.too_long" in text and "input.brief" in text, v
        assert "11. What a shorter version keeps." in text and "word for word" in text, v
    old = ModelWriter(FakePort({"writes": []}), contracts_dir(), prompt_version="skye.v7")
    assert old.system.startswith("# Skye · scripts (skye.v7)")


def test_rough_seconds_is_the_bands_rule():
    # The same lines as web compose.test.ts ('a slugline is no speaker…'): 14/6 + 14/6 + 6/2.5 + 2 = 9.1.
    lines = [{"type": "action", "text": "INT. FARMHOUSE KITCHEN - DAWN"},
             {"type": "action", "text": "Pale blue light. Frost on the window. A tired DAD stands at the stove."},
             {"type": "action", "text": "He tears open a red Hearth Oats pack and tips oats into a pot."},
             {"type": "character", "text": "NARRATOR (V.O.)"}, {"type": "parenthetical", "text": "warmly"},
             {"type": "dialogue", "text": "Hearth Oats. Slow down, warm up."}, {"type": "action", "text": "She yawns back."}]
    assert rough_seconds(lines) == 9.1


def test_a_page_draft_far_over_its_length_makes_one_call_and_its_note_says_so():
    """features/claude-layer.clan, item 16: a draft for a 15 s scene that runs about 30 s is never asked again. The length
    rule went up front (write.lengthRule); her words stand and the note says how long it runs and what fits it."""
    long = [{"type": "action", "text": f"Beat {i}: the dad does one more slow thing at the stove while the frost melts."} for i in range(8)]
    short = [{"type": "action", "text": "Frost on the window."}, {"type": "action", "text": "Dad stirs the oats."},
             {"type": "action", "text": "She yawns. He yawns."}, {"type": "action", "text": "The red pack in the sun."}]
    port = FakePort([{"writes": [{"lines": long, "note": "I drafted it."}], "rationale": "r1"}])
    inp = write_input()
    inp["write"] = {**inp["write"], "intent": "draft", "mode": "draft", "target": {"kind": "scene", "id": inp["write"]["target"]["id"]},
                    "lines": [], "instruction": "a dad makes oats", "context": {**inp["write"]["context"], "target_s": 15}}
    out = ModelWriter(port, contracts_dir()).write({"op": "write", "jobId": new_id("job"), "input": inp})
    assert len(port.asked) == 1
    assert port.asked[0]["payload"]["input"]["write"]["lengthRule"] == {"target_s": 15, "action_words_max": 84, "dialogue_words_max": 37}
    assert "too_long" not in port.asked[0]["payload"]["input"]["write"]
    assert [x["text"] for x in out["writes"][0]["lines"]] == [x["text"] for x in long]
    about = rough_seconds(long)
    assert out["writes"][0]["note"] == f"I drafted it. This runs about {about:g} s for 15 s. Tighten or Make it 15 s will fit it."
    assert out["rationale"].startswith(f"relay: the draft runs about {about:g} s for 15 s")
    # One that fits gets no note, and a shot ask has no length rule.
    port2 = FakePort({"writes": [{"lines": short, "note": "n"}], "rationale": "r"})
    out2 = ModelWriter(port2, contracts_dir()).write({"op": "write", "jobId": new_id("job"), "input": inp})
    assert len(port2.asked) == 1 and out2["writes"][0]["note"] == "n"
    port3 = FakePort({"writes": [{"lines": short, "note": "n"}], "rationale": "r"})
    ModelWriter(port3, contracts_dir()).write({"op": "write", "jobId": new_id("job"), "input": write_input()})
    assert "lengthRule" not in port3.asked[0]["payload"]["input"]["write"]


def test_the_length_rule_is_the_bands_rule_as_numbers():
    from writer import length_rule

    scene = {"kind": "scene", "id": new_id("scene")}
    assert length_rule({"intent": "fit_seconds", "seconds": 10, "target": scene}) == {"target_s": 10, "action_words_max": 60, "dialogue_words_max": 25}
    assert length_rule({"intent": "draft", "target": scene, "context": {"target_s": 30}}) == {"target_s": 30, "action_words_max": 180, "dialogue_words_max": 75}
    assert length_rule({"intent": "tighten", "target": scene, "context": {"target_s": 30}}) is None
    assert length_rule({"intent": "fit_seconds", "seconds": 2, "target": {"kind": "shot", "id": new_id("shot")}}) is None


def test_a_long_note_never_pushes_the_relays_words_past_200_characters():
    from writer import long_note, with_note

    d = with_note({"note": "x" * 200}, long_note({"about_s": 22.5, "target_s": 15}))
    assert len(d["note"]) <= 200 and d["note"].endswith("Tighten or Make it 15 s will fit it.")


def test_settle_keeps_new_beats_inside_the_length():
    inp = write_input(seconds=1.6)
    out = settle(inp, {"writes": [{"lines": [], "note": "n", "duration_s": 1.6, "new_beats": [{"kind": "moment", "at_s": 3.0, "text": "late"}]}]})
    assert out["writes"][0]["new_beats"][0]["at_s"] == 1.5


def test_the_prompt_file_is_versioned_and_says_no_chat():
    for v in ("skye.v7", "skye.v8", "skye.v9", "skye.v10"):
        text = (Path(__file__).parent.parent / "prompts" / f"{v}.md").read_text()
        assert "You never chat" in text and "No prices, no costs" in text


def test_the_prompt_keeps_a_bare_key():
    """Owner 2026-10-15: @samurai stays @samurai (since skye.v2)."""
    text = (Path(__file__).parent.parent / "prompts" / "skye.v9.md").read_text()
    assert "stays `@samurai`" in text and "never turn it into one of its views" in text


def test_settle_puts_a_swapped_view_back_to_the_bare_key_the_words_name():
    inp = write_input()
    inp["write"]["lines"] = [{"type": "action", "text": "@samurai cleans the house. @maya_front watches."}]
    out = settle(inp, {"writes": [{"note": "n", "lines": [
        {"type": "action", "text": "@samurai_front sweeps; @samurai_back folds. @maya_side nods."}],
        "new_beats": [{"kind": "moment", "at_s": 0.5, "text": "@samurai_side bows."}]}]})
    w = out["writes"][0]
    # A view of the bare key goes back to @samurai; @maya_side is another picture of a key the words name
    # by one view, which only the prompt asks Skye to keep (no single bare name to go back to).
    assert w["lines"][0]["text"] == "@samurai sweeps; @samurai folds. @maya_side nods."
    assert w["new_beats"][0]["text"] == "@samurai bows."


def test_make_finds_the_model_port_inside_the_claude_director():
    # ClaudeDirector keeps the port on its inner Director; Skye fell back to the passthrough
    # whenever a model was configured until make() looked there.
    import writer
    from director.claude import ClaudeDirector

    class Inner:
        per_click_model, shot_list_model, prompt_version = "m", "m", "v"
        port = FakePort({"writes": []})

    assert isinstance(writer.make(ClaudeDirector(Inner())), ModelWriter)
    assert isinstance(writer.make(object()), PassthroughWriter)


class BedrockWire:
    """The Bedrock wire under the real ModelPort: records the model id each call sends."""
    api = "bedrock"

    def __init__(self, answer: dict):
        self.answer, self.models = answer, []

    def send(self, **kw):
        from director.model import Reply
        self.models.append(kw["model"])
        return Reply(json.dumps(self.answer), "ok", (10, 10))


def test_skye_asks_the_directors_model_on_bedrock_and_follows_config():
    # UAT 2026-11-18: Skye sent her own "claude-sonnet-5-5" verbatim to Bedrock ("The provided model identifier
    # is invalid") while the director, on its inference profile, worked. One source now: the director's
    # per-click model (config.json's director.perClickModel, else director/claude.py PER_CLICK).
    import writer
    from director.claude import PER_CLICK, make as make_director

    wire = BedrockWire({"writes": [], "rationale": "x"})
    d = make_director(wire=wire)
    w = writer.make(d)
    w.write({"op": "write", "jobId": new_id("job"), "input": write_input()})
    assert wire.models == [PER_CLICK] and PER_CLICK.startswith(("eu.anthropic.", "global.anthropic."))
    assert w.model == PER_CLICK
    d.use_config({"perClickModel": "global.anthropic.claude-sonnet-5-5"})
    w.write({"op": "write", "jobId": new_id("job"), "input": write_input()})
    assert wire.models[-1] == "global.anthropic.claude-sonnet-5-5" == w.model


def test_a_write_job_reads_config_directors_model_first(h):
    # A cold relay whose first job is a write: config.json's director block is on the director before Skye asks.
    import writer
    from director.claude import make as make_director

    wire = BedrockWire({"writes": [], "rationale": "x"})
    d = make_director(wire=wire)
    h.relay.director, h.relay.writer = d, writer.make(d)
    h.cfg["director"] = {**(h.cfg.get("director") or {}), "perClickModel": "eu.anthropic.claude-pinned"}
    post_write(h, h.as_person())
    assert wire.models == ["eu.anthropic.claude-pinned"]


# ── a question that offers no choice (owner 2026-10-15) ─────────────────────

# What Skye (skye.v2) answered to a draft from an empty script's one line: one option, restating the press.
DRAFT_IT = {"question": {"id": "q_00000000000000000000000000", "kind": "nudge", "text": "Draft the scene as written?",
                         "options": [{"id": "draft", "label": "Draft it", "value": "draft"}], "allow_text": True},
            "rationale": "Confirming before drafting."}


def drafted(target: dict) -> dict:
    return {"writes": [{"target": target, "base_hash": BASE, "lines": [{"type": "action", "text": "A samurai sweeps the hall."}],
                        "note": "I drafted the scene from your line."}], "rationale": "From the line."}


def test_a_one_option_nudge_makes_one_call_and_reaches_the_person():
    """features/claude-layer.clan, item 16: no re-ask. skye.v9 says never to ask one; if one still comes, the person's
    one press answers it through the answer path (a person's action, not a loop)."""
    inp = write_input("draft", text="A samurai cleans the house for you.")
    port = FakePort([DRAFT_IT, drafted(inp["write"]["target"])])
    out = ModelWriter(port, contracts_dir()).write({"op": "write", "jobId": new_id("job"), "input": inp})
    assert len(port.asked) == 1
    assert out["writes"] == [] and out["question"]["text"] == "Draft the scene as written?"


def test_a_real_choice_or_a_missing_fact_still_reaches_the_person():
    choice = {"question": {"kind": "nudge", "text": "Whose house is it?", "allow_text": True,
                           "options": [{"id": "his", "label": "His own", "value": "own"}, {"id": "client", "label": "A client's", "value": "client"}]}}
    fact = {"question": {"kind": "block", "text": "What is the brand called?", "options": [], "allow_text": True}}
    for answer in (choice, fact):
        port = FakePort(answer)
        out = ModelWriter(port, contracts_dir()).write({"op": "write", "jobId": new_id("job"), "input": write_input("draft")})
        assert out["question"]["text"] == answer["question"]["text"] and len(port.asked) == 1


def test_an_answered_question_is_never_answered_again_by_the_relay():
    inp = {**write_input("draft"), "answer": {"contractVersion": "3", "questionId": "q_00000000000000000000000000", "optionId": "draft"}}
    port = FakePort(DRAFT_IT)
    out = ModelWriter(port, contracts_dir()).write({"op": "write", "jobId": new_id("job"), "input": inp})
    assert out["question"]["text"] == "Draft the scene as written?" and len(port.asked) == 1


def test_the_prompt_says_never_ask_to_do_what_was_pressed():
    text = (Path(__file__).parent.parent / "prompts" / "skye.v9.md").read_text()
    assert "no question with one option" in text  # since skye.v3
    assert "Never ask a question with one option; do what was pressed." in text  # skye.v9: no relay re-ask behind it


def test_the_prompt_teaches_the_instruction_field_and_a_real_short_draft():
    text = (Path(__file__).parent.parent / "prompts" / "skye.v9.md").read_text()
    # The real draft reads the brief (instruction), never echoes it, and writes a slugline + action (since skye.v4).
    assert "input.write.instruction" in text and "never copy it back verbatim" in text
    assert "slugline" in text and "real short screenplay" in text


def test_the_passthrough_draft_is_a_short_screenplay_from_the_brief_not_an_echo(h):
    # The deterministic draft: a slugline from the brief, then action — never a single echoed line.
    token = h.as_person()
    _, job = post_write(h, token, intent="draft", text="", instruction="a man putting in work at the gym")
    assert job["state"] == "completed"
    lines = job["writes"][0]["lines"]
    assert lines[0]["text"] == "INT. GYM - DAY"
    assert len(lines) >= 2 and lines[1]["text"] != "a man putting in work at the gym"  # not a verbatim echo


def test_a_one_option_nudge_waits_for_the_person_through_the_relay(h):
    """Through the relay: one call, and the job waits in needs_input; the person's press answers it."""
    class Writer(ModelWriter):
        def write(self, req, **kw):
            self.port = FakePort([DRAFT_IT, drafted(req["input"]["write"]["target"])])
            return super().write(req, **kw)

    h.relay.writer = Writer(FakePort({}), contracts_dir())
    token = h.as_person()
    _, job = post_write(h, token, intent="draft", text="A samurai cleans the house for you.")
    assert job["state"] == "needs_input" and job["question"]["text"] == "Draft the scene as written?"
    assert h.relay.writer.port.asked and len(h.relay.writer.port.asked) == 1


def test_the_prompt_reads_the_brief_cut_to_the_write_budget():
    """features/brief-node.clan: Skye drafts for the linked brief's audience and tone, keeps its mandatories
    and never writes what a don't rules out (since skye.v5); she reads its spine cut to the write op's budget."""
    text = (Path(__file__).parent.parent / "prompts" / "skye.v9.md").read_text()
    assert "input.brief" in text and "never write what a don't rules out" in text
    port = FakePort({"writes": [{"lines": [{"kind": "action", "text": "x"}], "note": "n"}], "rationale": "r"})
    inp = write_input()
    inp["brief"] = {"title": "First Light brief", "spine": {"proposition": "P" * 150, "audience": "A" * 380, "tone": "T" * 290,
                                                             "feel": "F" * 190, "insight": "I" * 390, "mandatories": ["M" * 110] * 6}}
    ModelWriter(port, contracts_dir()).write({"op": "write", "jobId": new_id("job"), "input": inp})
    [asked] = port.asked
    spine = asked["payload"]["input"]["brief"]["spine"]
    # By priority (features/pt-film-r1.clan, UAT 2026-11-21: the end line, a mandatory, was dropped): the mandatories
    # and the proposition whole first, the rest sharing what is left.
    assert list(spine)[:2] == ["mandatories", "proposition"] and len(spine["mandatories"]) == 6
    # The write op reads the whole spine since features/pt-context-budgets.clan (3,200 characters: a full spine fits).
    assert sum(len(v) if isinstance(v, str) else sum(map(len, v)) for v in spine.values()) <= 3200
    assert spine == {k: inp["brief"]["spine"][k] for k in spine} and set(spine) == set(inp["brief"]["spine"])
    # No brief: the input goes to Skye as it came.
    port2 = FakePort({"writes": [{"lines": [{"kind": "action", "text": "x"}], "note": "n"}], "rationale": "r"})
    plain = write_input()
    ModelWriter(port2, contracts_dir()).write({"op": "write", "jobId": new_id("job"), "input": plain})
    assert port2.asked[0]["payload"]["input"] == plain


def test_skyes_claude_calls_are_priced_on_the_job_and_in_the_ledger(h):
    """UAT 2026-11-21, F21: every Dex and Skye job read $0 in the ledger."""
    inner = h.relay.writer

    class Priced:
        model = "eu.anthropic.claude-sonnet-5-5"
        prompt_version = getattr(inner, "prompt_version", "skye.v7")

        def write(self, req, **kw):
            out = dict(inner.write(req, **kw))
            out["_usage"] = {"input_tokens": 20_000, "output_tokens": 1_000}
            return out

    h.relay.writer = Priced()
    token = h.as_person()
    _, job = post_write(h, token)
    assert job["state"] == "completed"
    assert job["cost"]["agentUsd"] == 0.05
    assert round(h.store.counters("spend").get("usd", 0), 6) == 0.05


# ── UAT round 5, R5-F1: a shot ask keeps the shot's own line as its beat and its length ──────────────────────

# Round 5's request for "Make Maya funnier" on shot 5 of the 7-shot Quietboil film (job_01M7Y972F9693P4G9BGP1F30YK),
# with the web's whole-shot neighbours (script/skye.ts neighbours): shot 5's own "Good boy." under its own header.
R5_NEIGHBOURS = ("Shot 2: @maya fills the kettle, wincing at every gurgle from the tap.\n  sound: Tap gurgles\n"
                 "Shot 3: @maya flicks the switch and braces, shoulders up, eyes squeezed shut.\n"
                 "Shot 4: The kettle glows soft blue, murmurs, then clicks off. No roar at all.\n"
                 "  sound: Soft murmur of the kettle\n  sound: Click as it switches off\n"
                 "Shot 5 (this shot: its words are the lines you write; its beats below are its own and stay as they are)\n"
                 "  line MAYA (whispering, to the kettle): Good boy.\n"
                 "Shot 6: Down the hall, a flatmate's snoring carries on, undisturbed.\n  sound: Flatmate snoring behind the door\n"
                 "Shot 7: @maya grins and raises a steaming mug to the snoring door.\n  vo NARRATOR: Quietboil. Let them sleep.")


def r5_ask(instruction="Make Maya funnier", intent="instruct"):
    target = {"kind": "shot", "id": new_id("shot")}
    inp = {"write": {"intent": intent, "mode": "revise", "target": target, "base_hash": BASE, "instruction": instruction,
                     "lines": [{"type": "action", "text": "@maya whispers to the kettle."}],
                     "context": {"script_title": "Script", "target_s": 10, "neighbours": R5_NEIGHBOURS,
                                 "refs": [{"name": "maya", "role": "character"}]}}}
    return target, inp


def draft(target, text, duration=None):
    d = {"target": target, "base_hash": BASE, "lines": [{"type": "action", "text": text}], "note": "I made Maya funnier."}
    return {**d, **({"duration_s": duration} if duration is not None else {})}


def test_r5_a_shot_ask_not_about_length_keeps_the_shots_length():
    target, inp = r5_ask()
    out = settle(inp, {"writes": [draft(target, "@maya crouches and whispers to the kettle like a hostage negotiator.", 4)]})
    assert "duration_s" not in out["writes"][0]
    # A length ask, and Make it N s, still set it.
    _, longer = r5_ask("Make it 2 seconds longer")
    longer["write"]["target"] = target
    assert settle(longer, {"writes": [draft(target, "x.", 3)]})["writes"][0]["duration_s"] == 3
    _, fit = r5_ask(intent="fit_seconds")
    fit["write"]["target"] = target
    assert settle(fit, {"writes": [draft(target, "x.", 1.5)]})["writes"][0]["duration_s"] == 1.5


def test_r5_a_spoken_line_written_into_the_action_is_taken_out_with_one_call():
    """features/claude-layer.clan, item 16: no redo ask. The deterministic strip runs at once and the note says so."""
    target, inp = r5_ask()
    first = draft(target, '@maya crouches to the kettle and whispers like a hostage negotiator: "Easy now. Nobody wakes up."', 4)
    port = FakePort([{"writes": [first], "rationale": "a"}])
    out = ModelWriter(port, contracts_dir()).write({"op": "write", "jobId": new_id("job"), "input": inp})
    assert len(port.asked) == 1
    assert "redo" not in port.asked[0]["payload"]["input"]["write"]
    # The ask saw shot 5's own line under its own header, not under shot 4.
    seen = port.asked[0]["payload"]["input"]["write"]["context"]["neighbours"]
    assert seen.index("line MAYA") > seen.index("Shot 5 (this shot")
    assert out["writes"][0]["lines"] == [{"type": "action", "text": "@maya crouches to the kettle and whispers like a hostage negotiator."}]
    assert out["writes"][0]["note"] == "I made Maya funnier. Took the quoted line out of the action: a spoken line is a beat."
    assert "duration_s" not in out["writes"][0]
    assert "took the quoted speech out" in out["rationale"]
    # The prompt still says the rule.
    assert "12. A shot's own beats." in ModelWriter(port, contracts_dir()).system


def test_r5_an_ask_for_a_line_may_write_one_and_a_quote_already_there_stays():
    target, inp = r5_ask("Give her a funnier line to say")
    port = FakePort({"writes": [draft(target, '@maya whispers: "Who is a quiet boy?"')], "rationale": "a"})
    ModelWriter(port, contracts_dir()).write({"op": "write", "jobId": new_id("job"), "input": inp})
    assert len(port.asked) == 1
    target, inp = r5_ask()
    inp["write"]["lines"] = [{"type": "action", "text": 'A sign reads "QUIET PLEASE".'}]
    port = FakePort({"writes": [draft(target, 'A wonky sign reads "QUIET PLEASE".')], "rationale": "a"})
    ModelWriter(port, contracts_dir()).write({"op": "write", "jobId": new_id("job"), "input": inp})
    assert len(port.asked) == 1


def test_v8_is_v7_plus_rule_12_and_the_redo_field_and_v7_still_loads():
    root = Path(__file__).parent.parent / "prompts"
    v7 = (root / "skye.v7.md").read_text()
    v8 = (root / "skye.v8.md").read_text()
    assert v8.startswith("# Skye · scripts (skye.v8)")
    rule12 = v8[v8.index("\n\n12. "):v8.index("\n\nAnswer with the JSON only")]
    redo = v8[v8.index("- `input.write.redo`"):v8.index("- `input.write.too_long`")]
    assert v8.replace(rule12, "").replace(redo, "").replace("(skye.v8)", "(skye.v7)") == v7


# ── features/claude-layer.clan, item 7: Skye sees the cast, the brand and the notes ──────────────────────────

def _png(colour=(200, 40, 40)) -> bytes:
    import io

    from PIL import Image
    buf = io.BytesIO()
    Image.new("RGB", (900, 600), colour).save(buf, "PNG")
    return buf.getvalue()


def _asset(n: int) -> dict:
    return {"sha256": "sha256:" + f"{n:x}".rjust(64, "0"), "url": f"https://cdn.example/in/{n}.png", "mime": "image/png"}


class FakeCards:
    """The relay's Cards.attach(): a card for each ref with a picture."""

    def __init__(self):
        self.seen = []

    def attach(self, refs, job_id=""):
        from cards import Attached
        self.seen.append([r["name"] for r in refs if r.get("asset")])
        return Attached(refs=[{**r, "card": f"{r['name']}: red coat, short dark hair."} if r.get("asset") else dict(r) for r in refs])


def cast_input(intent="draft", n=6) -> dict:
    inp = write_input(intent, text="@maya and her friends walk the pier.", instruction="A walk on the pier." if intent in ("draft", "instruct") else None)
    if inp["write"].get("instruction") is None:
        inp["write"].pop("instruction")
    refs = [{"name": f"cast{i}", "role": "character", "asset": _asset(i)} for i in range(n)]
    refs.append({"name": "pier", "role": "location", "label": "the pier at dusk", "asset": _asset(99)})
    refs.append({"name": "nobody", "role": "character"})
    inp["write"]["context"]["refs"] = refs
    return inp


def test_cards_reach_skye_and_no_url_or_hash_does():
    port = FakePort({"writes": [{"lines": [{"type": "action", "text": "x"}], "note": "n"}], "rationale": "r"})
    cards = FakeCards()
    out = ModelWriter(port, contracts_dir()).write({"op": "write", "jobId": new_id("job"), "input": cast_input("tighten")},
                                                  cards=cards)
    [asked] = port.asked
    refs = asked["payload"]["input"]["write"]["context"]["refs"]
    assert cards.seen == [[*(f"cast{i}" for i in range(6)), "pier"]]
    assert refs[-2] == {"name": "pier", "role": "location", "label": "the pier at dusk", "card": "pier: red coat, short dark hair."}
    assert refs[-1] == {"name": "nobody", "role": "character"}
    assert "cdn.example" not in json.dumps(asked["payload"]) and '"asset"' not in json.dumps(asked["payload"])
    assert out["rationale"].startswith("relay: Skye saw 7 cards.")


def test_four_cast_pictures_on_a_draft_and_on_an_instruct_none_on_a_tighten():
    class Port(FakePort):
        def call(self, purpose, system, payload, schema, **kw):
            self.kw = kw
            return super().call(purpose, system, payload, schema, **kw)

    fetched = []

    def fetch(url):
        fetched.append(url)
        return _png()

    for intent, want in (("draft", 4), ("instruct", 4), ("tighten", 0), ("rephrase", 0)):
        fetched.clear()
        port = Port({"writes": [{"lines": [{"type": "action", "text": "x"}], "note": "n"}], "rationale": "r"})
        ModelWriter(port, contracts_dir()).write({"op": "write", "jobId": new_id("job"), "input": cast_input(intent)}, fetch=fetch)
        payload = port.asked[0]["payload"]["input"]
        images = port.kw.get("images") or []
        assert len(images) == want, intent
        if want:
            assert payload["pictures"] == [{"picture": i + 1, "role": "character", "label": f"cast{i}"} for i in range(4)]
            assert port.kw["vision"] is True
            assert fetched == [f"https://cdn.example/in/{i}.png" for i in range(4)]  # characters only, the first four
        else:
            assert "pictures" not in payload and fetched == []


def test_a_picture_that_does_not_load_is_left_out_and_the_draft_goes_on():
    def fetch(url):
        if url.endswith("/1.png"):
            raise OSError("gone")
        return _png()

    port = FakePort({"writes": [{"lines": [{"type": "action", "text": "x"}], "note": "n"}], "rationale": "r"})
    ModelWriter(port, contracts_dir()).write({"op": "write", "jobId": new_id("job"), "input": cast_input("draft", n=2)}, fetch=fetch)
    assert port.asked[0]["payload"]["input"]["pictures"] == [{"picture": 1, "role": "character", "label": "cast0"}]


def test_a_card_that_fails_never_fails_the_write():
    class Broken:
        def attach(self, refs, job_id=""):
            raise RuntimeError("down")

    port = FakePort({"writes": [{"lines": [{"type": "action", "text": "x"}], "note": "n"}], "rationale": "r"})
    out = ModelWriter(port, contracts_dir()).write({"op": "write", "jobId": new_id("job"), "input": cast_input("tighten")}, cards=Broken())
    assert out["writes"] and all("card" not in r for r in port.asked[0]["payload"]["input"]["write"]["context"]["refs"])


def test_the_context_is_cut_to_the_write_budget_tone_first():
    import job_context

    port = FakePort({"writes": [{"lines": [{"type": "action", "text": "x"}], "note": "n"}], "rationale": "r"})
    inp = write_input()
    inp["text"] = "Keep Maya quiet; she never speaks."
    inp["context"] = [{"kind": "palette", "title": "Palette", "text": "#ff0000"},
                      {"kind": "document", "title": "Brief.pdf", "text": "D" * 3000},
                      {"kind": "imagery", "title": "Imagery", "text": "Never show alcohol."},
                      {"kind": "brand_rule", "title": "Tone", "text": "Warm, dry, never shouty."}]
    ModelWriter(port, contracts_dir()).write({"op": "write", "jobId": new_id("job"), "input": inp})
    sent = port.asked[0]["payload"]["input"]
    assert sent["text"] == "Keep Maya quiet; she never speaks."
    assert [c["kind"] for c in sent["context"]] == ["brand_rule", "imagery", "document"]  # no palette: a writer draws nothing
    assert sum(len(c.get("title", "")) + len(c["text"]) for c in sent["context"]) <= job_context.BUDGET["write"][0]


def test_one_call_on_one_try_with_room_for_opus_thinking_and_the_callers_effort():
    seen = []

    class Port(FakePort):
        timeout = 20.0

        def call(self, purpose, system, payload, schema, **kw):
            seen.append({**kw, "seconds": self.timeout})
            return super().call(purpose, system, payload, schema, **kw)

    port = Port({"writes": [{"lines": [{"type": "action", "text": "x"}], "note": "n"}], "rationale": "r"})
    w = ModelWriter(port, contracts_dir())
    w.write({"op": "write", "jobId": new_id("job"), "input": write_input()}, effort="low")
    assert seen[-1]["max_tokens"] == 10000 and seen[-1]["effort"] == "low"
    assert 44 <= seen[-1]["seconds"] <= 45  # one try of up to 45 s (cutdowns.plan_port), inside the Lambda's room
    w.write({"op": "write", "jobId": new_id("job"), "input": write_input()})
    assert seen[-1]["effort"] == "medium" and len(seen) == 2
    assert port.timeout == 20.0  # the shared port is untouched: the long try is on a copy


def test_a_failed_call_carries_what_it_spent():
    import pytest

    class Port:
        def call(self, purpose, system, payload, schema, *, usage, **_):
            usage.add(1200, 30)
            raise TimeoutError("slow")

    with pytest.raises(TimeoutError) as e:
        ModelWriter(Port(), contracts_dir()).write({"op": "write", "jobId": new_id("job"), "input": write_input()})
    assert e.value.usage == {"input_tokens": 1200, "output_tokens": 30}


def test_v9_teaches_the_cards_pictures_notes_brand_and_the_length_rule():
    text = (Path(__file__).parent.parent / "prompts" / "skye.v9.md").read_text()
    assert text.startswith("# Skye · scripts (skye.v9)")
    for needle in ("`card`", "input.pictures", "input.text", "input.context", "input.write.lengthRule", "13. The cast as they look.",
                   "never contradict a card", "14. The notes and the brand.", "`imagery` bans hold", "action_words_max",
                   "dialogue_words_max", "12. A shot's own beats."):
        assert needle in text, needle
    # What the relay no longer sends is no longer taught.
    assert "input.write.redo" not in text and "input.write.too_long" not in text


def test_the_passthrough_takes_the_same_call_as_the_model():
    out = PassthroughWriter().write({"input": cast_input("tighten")}, fetch=lambda u: b"", cards=FakeCards(), effort="low")
    assert out["writes"]
