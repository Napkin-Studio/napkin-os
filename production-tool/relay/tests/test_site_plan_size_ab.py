"""The site drawing's size A/B (eval/site_plan_size_ab.py; features/producer-whole-brief.clan part 3), offline: the
made-up drawings, the scoring against their truth, the $6 cap, the fixed rule, and that the relay's size is left as it
was. No model is called."""

from __future__ import annotations

import io

import pytest
from PIL import Image

import setplan
from eval import site_plan_size_ab as ab


def test_the_drawings_are_made_up_and_drawn_to_scale():
    for kind in ab.DRAWINGS:
        im = Image.open(io.BytesIO(ab.drawing(kind)))
        assert im.size == (2800, 2000)
        # the fence's west edge sits 10 m in from the picture's edge, at 20 px a metre
        x, _ = ab._px(ab.YARD[0], 0)
        assert x == 200
        assert im.convert("L").getpixel((200, 1000)) < 64
    assert ab.drawing("open") != ab.drawing("dense")
    assert ab.drawing("open") == ab.drawing("open")


def test_the_request_lays_the_drawing_under_the_plan_calibrated():
    req = ab.request("open", "https://ab.invalid/open.png")
    sp = req["input"]["setPlan"]
    assert sp["step"] == "site" and sp["words"] == ab.WORDS
    plan = sp["refs"][0]["sitePlan"]
    assert plan["calibrated"] and plan["yaw"] == 0 and plan["mPerPx"] == pytest.approx(0.05)
    assert setplan.check_input(req["input"]) is None


def perfect(kind: str) -> dict:
    x0, z0, x1, z1 = ab.YARD
    add = [
        {"id": "fence", "kind": "fence", "points": [[x0, z0], [x1, z0], [x1, z1], [x0, z1], [x0, z0]],
         "gaps": [{"at": list(ab.GATE_A["at"]), "width": 4.0}, {"at": list(ab.GATE_B["at"]), "width": 4.0}]},
        {"id": "shed", "kind": "existing", "label": "SHED", "at": list(ab.SHED["at"]), "w": 18.0, "d": 12.0},
        {"id": "no_build", "kind": "keep_out", "label": "NO BUILD", "zone": {"at": list(ab.NO_BUILD["at"]), "w": 15.0, "d": 10.0}},
        {"id": "fire_lane", "kind": "path", "label": "FIRE LANE", "width": 6.0, "points": [[x0, z0 + 3], [x1, z0 + 3]]},
        *({"id": n.lower(), "kind": "existing", "label": n, "at": list(p), "w": 1, "d": 1} for n, p in ab.POINTS.items()),
        *({"id": n.lower().replace(" ", "_"), "kind": "existing", "label": n, "at": list(p), "w": 1, "d": 1} for n, p in ab.SMALL.items()),
    ]
    if kind == "dense":
        add += [{"id": n.lower(), "kind": "existing", "label": n, "at": list(p), "w": 3, "d": 3} for n, p in ab.PLOTS.items()]
    return {"proposal": {"add": add, "set": {}, "remove": []}, "words": "Gate A and Gate B kept."}


def test_a_perfect_answer_scores_perfectly_and_an_empty_one_scores_nothing():
    s = ab.score("dense", perfect("dense"))
    assert s["fence_corner_m"] == 0 and s["median_centre_m"] == 0
    assert s["shed_size_pct"] == 0 and s["no_build_size_pct"] == 0 and s["fire_lane_m"] == 6.0
    assert s["labels"] == {"28": 1.0, "16": 1.0, "9": 1.0} and s["dimensions"] == 1.0
    assert s["plots_counted"] == 30 and s["plots_placed"] == 30
    empty = ab.score("open", {"proposal": {"add": [], "set": {}, "remove": []}, "words": ""})
    assert empty["median_centre_m"] == ab.MISSED and empty["dimensions"] == 0 and "plots_placed" not in empty


def test_a_shed_turned_a_quarter_is_the_right_size_and_one_off_by_4_m_is_not():
    a = perfect("open")
    shed = next(x for x in a["proposal"]["add"] if x["id"] == "shed")
    shed.update(w=12.0, d=18.0, at=[29.0, -5.0])
    s = ab.score("open", a)
    assert s["shed_size_pct"] == 0 and s["centre_m"]["shed"] == 4.0


class Billed:
    """A planner that answers perfectly and bills a fixed cost a call, and notes the size it was asked at."""

    def __init__(self, usd: float):
        self.usd, self.sizes = usd, []

    def plan(self, req, fetch=None, *, room_s=None):
        self.sizes.append(setplan.SITE_PLAN_PX)
        assert fetch(req["input"]["setPlan"]["refs"][0]["asset"]["url"])[:4] == b"\x89PNG"
        tokens = int(self.usd / 5 * 1_000_000)  # Opus 5.5 input at $5 a million
        return {**perfect(req["jobId"].split("-")[1]), "_usage": {"input_tokens": tokens, "output_tokens": 0}, "_model": setplan.PLAN_MODEL}


def test_every_arm_runs_in_rounds_and_the_relays_size_is_left_as_it_was(monkeypatch):
    monkeypatch.setattr(ab.agent_cost, "usd", lambda usage, model: round(usage["input_tokens"] * 5 / 1_000_000, 6))
    p = Billed(0.01)
    state = ab.run(p, repeats=2, say=lambda *_: None)
    assert len(state.calls) == 16 and p.sizes[:4] == list(ab.ARMS)
    assert setplan.SITE_PLAN_PX == 1536


def test_it_stops_before_a_call_could_pass_the_cap(monkeypatch):
    monkeypatch.setattr(ab.agent_cost, "usd", lambda usage, model: round(usage["input_tokens"] * 5 / 1_000_000, 6))
    said = []
    state = ab.run(Billed(0.40), say=said.append)
    assert state.spent <= ab.CAP_USD
    assert len(state.calls) == 15  # 15 x 0.40 = 6.00; a 16th could pass it
    assert said[-1].startswith("stopped at $6.00")
    # and the cap can only go lower
    with pytest.raises(SystemExit):
        ab.run(Billed(0.01), cap=6.5, say=lambda *_: None)


def test_a_failed_call_is_counted_at_what_it_spent(monkeypatch):
    monkeypatch.setattr(ab.agent_cost, "usd", lambda usage, model: 0.5 if usage else 0.0)

    class Fails:
        def plan(self, req, fetch=None, *, room_s=None):
            e = RuntimeError("model refused")
            e.usage, e.model = {"input_tokens": 1}, setplan.PLAN_MODEL
            raise e

    state = ab.run(Fails(), repeats=1, cap=1.0, say=lambda *_: None)
    assert state.spent == 1.0 and all("error" in c for c in state.calls)


def arm(centre, l28=1.0, l16=1.0, l9=0.5, dims=1.0):
    return {"calls": 10, "median_centre_m": centre, "labels_28": l28, "labels_16": l16, "labels_9": l9, "dimensions": dims, "usd": 1.0}


def test_the_rule_takes_the_smallest_size_that_holds_up():
    assert ab.pick({512: arm(3.0), 768: arm(0.9), 1024: arm(0.6), 1536: arm(0.5)}) == 768
    assert ab.pick({512: arm(0.5, l16=0.8), 768: arm(0.5, l9=0.3), 1024: arm(0.6), 1536: arm(0.5)}) == 1024
    # within 1 m or 1.5 times 1,536's, the larger: 2.0 m against 1.0 m is not; 1.4 m is
    assert ab.pick({512: arm(0.5, dims=0.6), 768: arm(2.0), 1024: arm(2.0), 1536: arm(1.0)}) == 1536
    assert ab.pick({512: arm(0.5, dims=0.6), 768: arm(1.4), 1024: arm(2.0), 1536: arm(1.0)}) == 768
    assert ab.pick({512: arm(0.5)}) == 1536
    assert ab.pick({}) == 1536


def test_the_dry_run_goes_end_to_end_without_a_model(tmp_path, capsys):
    out = ab.main(["--dry-run", "--repeats", "1", "--out", str(tmp_path / "ab.json"), "--drawings", str(tmp_path / "d")])
    assert out["spent"] == 0 and out["picks"] == 1536 and len(out["calls"]) == 8
    assert (tmp_path / "d" / "dense.png").exists() and (tmp_path / "ab.json").exists()
    assert "The rule picks SITE_PLAN_PX = 1536" in capsys.readouterr().out
