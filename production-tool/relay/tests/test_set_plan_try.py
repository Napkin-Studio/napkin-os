"""scripts/set_plan_try.py offline (features/set-plan-relay.clan): its arguments, the steps it runs, the merge between
steps, the report and --out, with a fake model port that answers from the contracts' example festival. Nothing calls a
model."""

from __future__ import annotations

import json
import sys
from pathlib import Path

RELAY = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(RELAY / "scripts"))
sys.path.insert(0, str(RELAY))

import setplan  # noqa: E402
import set_plan_try as tryit  # noqa: E402


class FestivalPort:
    """Answers each step with the example festival's items of that step's kinds, as the model would."""

    timeout = None

    def __init__(self):
        self.calls = []

    def call(self, purpose, system, payload, schema, *, usage, **kw):
        body = json.loads(payload) if isinstance(payload, str) else payload
        self.calls.append({"purpose": purpose, "step": body["step"], "items": sorted(body["set"]["items"]), **kw})
        usage.input_tokens, usage.output_tokens = 9000, 1200
        festival = setplan.example(setplan.EXAMPLE_PLAN)["items"]
        add = [{"id": i, **{k: v for k, v in it.items() if k != "rank"}} for i, it in festival.items()
               if it["kind"] in setplan.STEP_KINDS.get(body["step"], ()) and i not in body["set"]["items"]]
        return {"proposal": {"set": {}, "add": add, "remove": [], "why": {a["id"]: "From the brief." for a in add[:2]}},
                "words": f"The {body['step']} step."}


def test_a_brief_runs_the_three_layout_steps_each_on_what_the_last_added(tmp_path, capsys):
    port = FestivalPort()
    out = tmp_path / "set.json"
    got = tryit.main(["--brief", "A food festival", "--out", str(out)], port=port)
    assert [c["step"] for c in port.calls] == ["site", "units", "people"]
    assert port.calls[0]["items"] == []
    assert set(port.calls[1]["items"]) == {a["id"] for a in got["answers"][0]["proposal"]["add"]}
    assert all(c["purpose"] == "set_plan" and c["effort"] == "medium" for c in port.calls)
    assert [a["proposal"]["base_version"] for a in got["answers"]] == [0, 1, 2]
    festival = setplan.example(setplan.EXAMPLE_PLAN)["items"]
    assert set(got["plan"]["items"]) == set(festival)
    printed = capsys.readouterr().out
    assert "== site:" in printed and "3 call(s)" in printed and "$" in printed
    assert json.loads(out.read_text())["plan"]["version"] == 3


def test_a_case_runs_its_own_step_with_its_issues_at_the_fix_effort():
    port = FestivalPort()
    got = tryit.main(["--case", "fix_fire_lane", "--effort", "low"], port=port)
    assert [c["step"] for c in port.calls] == ["change"]
    assert port.calls[0]["effort"] == "low"
    assert got["answers"][0]["proposal"]["base_version"] == 7


def test_an_ask_is_one_change_step_and_the_merge_applies_set_and_remove():
    plan = {"site": {"w": 10, "d": 10}, "version": 4,
            "items": {"a": {"rank": "a0", "kind": "sign", "text": "x"}, "b": {"rank": "a1", "kind": "sign"}}}
    merged = tryit.merge(plan, {"set": {"a": {"text": "y"}}, "remove": ["b"], "add": [{"id": "c", "kind": "sign"}]})
    assert merged["items"]["a"]["text"] == "y" and "b" not in merged["items"] and merged["items"]["c"]["kind"] == "sign"
    assert merged["version"] == 5 and plan["items"]["a"]["text"] == "x"
    args = tryit.parser().parse_args(["--ask", "Widen the lanes"])
    _, steps, words, issues = tryit.start(args)
    assert steps == ["change"] and words == "Widen the lanes" and issues == []
