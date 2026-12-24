"""The mock middleware's run_ideation@1 stand-in (mock-middleware/server.py; docs/contracts/ideation.md §5): the board steps answer with cards
and themes, one decision per item, a proposal where a person placed a card or named a theme; the campaigns are not stood in."""
from __future__ import annotations

import importlib.util
import json
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
_spec = importlib.util.spec_from_file_location("mock_middleware_server", ROOT / "mock-middleware" / "server.py")
M = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(M)

DOC = "doc_mockboard"


def state(name: str) -> dict:
    return json.loads((ROOT / "app" / "templates" / "ideation" / "example" / "states" / f"{name}.json").read_text())


def ask(data: dict, step: str, **inp) -> dict:
    return M.handle({"request_kind": "middleware", "payload": {"task": "run_ideation", "input": {"step": step, **inp}},
                     "clan": {"id": DOC, "version": "v1", "data": data, "decision_chain": {"decisions": []}}})


class RunIdeationStub(unittest.TestCase):
    def test_registered_and_resolved(self):
        self.assertIn("run_ideation", M.TASKS)
        self.assertIn("fetch_ideation_file", M.TASKS)
        self.assertEqual(M.resolve_handler("run_ideation", {}), "run_ideation@1.0")

    def test_seed_writes_fifteen_cards_one_decision_each(self):
        r = ask(state("ideas"), "seed_ideas")
        self.assertEqual(r["job"]["state"], "done")
        ideas = r["change"]["data_patch"]["board"]["ideas"]
        self.assertEqual(len(ideas), 15)
        self.assertEqual({c["agent"] for c in ideas.values()}, set(M.IDEA_AGENTS))
        for d in r["change"]["decisions"]:
            self.assertEqual(d["kind"], "edit")
            self.assertTrue(d["agent"].startswith("run_ideation@1.0/"))
            self.assertEqual(len(d["targets"]), 1)
            self.assertIn(d["targets"][0].split("#board.ideas.")[1], ideas)
            self.assertTrue(d["reasoning"]["because"])
        self.assertIn("agent", r["job"])
        self.assertIn("reading", r["job"])

    def test_push_builds_on_the_card(self):
        data = state("ideas")
        cid = next(iter(data["board"]["ideas"]))
        r = ask(data, "push_idea", card=cid, kind="rival")
        (c,) = r["change"]["data_patch"]["board"]["ideas"].values()
        self.assertEqual(c["parents"], [cid])
        self.assertEqual(c["agent"], "review")

    def test_find_themes_proposes_for_a_placed_card(self):
        data = state("themed")
        held = next(k for k, c in data["board"]["ideas"].items() if c.get("placed"))
        r = ask(data, "find_themes")
        self.assertNotIn(held, r["change"]["data_patch"]["board"].get("ideas", {}))
        self.assertTrue(any(d["action"] == "propose" and d["targets"] == [f"{DOC}#board.ideas.{held}.theme"] for d in r["change"]["decisions"]))

    def test_redesign_keeps_a_person_named_theme(self):
        data = state("themed")
        tid = next(k for k, t in data["board"]["themes"].items() if t["named_by"] == "person")
        r = ask(data, "redesign_theme", theme=tid)
        self.assertNotIn("name", r["change"]["data_patch"]["board"]["themes"][tid])
        self.assertEqual(r["result"]["proposals"][0]["path"], f"board.themes.{tid}.name")

    def test_no_brief_insights_fail_in_words_and_campaigns_say_nothing_ran(self):
        r = ask(state("empty"), "insights")
        self.assertEqual(r["job"]["state"], "failed")
        self.assertIn("No brief", r["job"]["error"]["message"])
        r = ask(state("themed"), "build_campaigns", by="Aoife")
        self.assertIsNone(r["change"])
        self.assertIn("does not build campaigns", r["result"]["summary"])


if __name__ == "__main__":
    unittest.main()
