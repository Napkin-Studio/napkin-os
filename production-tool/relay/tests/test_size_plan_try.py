"""scripts/size_plan_try.py offline (features/art-director.clan; owner, UAT 2026-12-06): its arguments, the sizes it
builds as the web does, the report and the HTML contact sheet, with a fake model port; and --make's provider job with a
fake Runway runner. The master is a poster drawn here with Pillow (no third-party picture). Nothing calls a model or a
provider."""

from __future__ import annotations

import io
import sys
from pathlib import Path

import pytest
from PIL import Image, ImageDraw

RELAY = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(RELAY / "scripts"))

import formats  # noqa: E402
import size_plan_try as tryit  # noqa: E402


def poster(path: Path) -> Path:
    """A finished design of our own: a headline set as type, a panel of copy and a picture of a cup."""
    im = Image.new("RGB", (800, 1000), (240, 234, 220))
    d = ImageDraw.Draw(im)
    d.rectangle((60, 60, 260, 120), fill=(20, 20, 20))                 # the logo
    d.text((60, 200), "TEA AT TEN. DONE BY NOON.", fill=(20, 20, 20))  # the headline
    d.rectangle((60, 300, 740, 760), fill=(150, 110, 80))              # the photograph: a table
    d.ellipse((330, 450, 470, 590), fill=(250, 250, 250))              # the cup
    d.rectangle((0, 820, 800, 1000), fill=(30, 30, 30))                # a panel of copy
    d.text((60, 860), "Book a table at example.org", fill=(240, 240, 240))
    im.save(path)
    return path


class FakePort:
    def __init__(self):
        self.calls = []

    def call(self, purpose, system, payload, schema, *, usage, **kw):
        self.calls.append({"payload": payload, "kw": kw})
        usage.input_tokens, usage.output_tokens = 8000, 1500
        sizes = [{"sizeId": s["sizeId"], "method": "regenerate",
                  "model": "nano_banana_2.1" if s["delivery"]["width"] > 3 * s["delivery"]["height"] else "gemini_image3_pro",
                  "scene": "A white cup on a wooden table in soft light, calm space above. A headline in big letters.",
                  "line": {"x": 0.1, "y": 0.1, "w": 0.8, "h": 0.2}, "logo": {"x": 0.8, "y": 0.8, "w": 0.1, "h": 0.1},
                  "product": {"anchor": "centre", "scale": 0.4},
                  "words": "Redrawn at its own shape; the headline at the top, the logo bottom right."} for s in payload["sizes"]]
        return {"masterCopy": {"designed": True, "line": "TEA AT TEN. DONE BY NOON.", "support": ["Book a table at example.org"]},
                "sizes": sizes}


def run(tmp_path, *argv, port=None, **kw):
    lines: list[str] = []
    port = port or FakePort()
    code = tryit.main(["--master", str(poster(tmp_path / "poster.png")), "--out", str(tmp_path / "out"), *argv],
                      port_factory=lambda wire: port, out=lines.append, **kw)
    return code, lines, port


def test_make_needs_a_spend_cap_and_a_chunk_is_at_least_one(tmp_path):
    code, lines, port = run(tmp_path, "--make")
    assert code == 2 and "--max-usd" in lines[0] and not port.calls
    code, lines, port = run(tmp_path, "--chunk", "0")
    assert code == 2 and not port.calls
    with pytest.raises(SystemExit):
        tryit.resolve_formats(["no-such-format"])


def test_the_default_formats_are_the_mixed_set_and_packs_and_plans_leave_films_out():
    assert [r["id"] for r in tryit.resolve_formats(tryit.DEFAULT_FORMATS)] == tryit.DEFAULT_FORMATS
    assert {r["_pack"] for r in tryit.resolve_formats(["campaign-launch"])} - {"social", "ooh-uk-ie", "print", "display"} == set()
    assert all(r["channel"] == "display" for r in tryit.resolve_formats(["display"]))


def test_the_sizes_are_built_as_the_web_builds_them():
    rows = {r["id"]: r for r in tryit.resolve_formats(["meta-reels-9x16", "uk-48-sheet", "iab-728x90"])}
    reels = tryit.plan_size(rows["meta-reels-9x16"], 0)
    assert reels["safe"] == {"x": 0.06, "y": 0.14, "w": 0.88, "h": 0.51} and reels["methods"] == ["regenerate"]
    assert reels["name"] == "Meta Reels 9:16" and reels["readAt"] == "phone"
    sheet = tryit.plan_size(rows["uk-48-sheet"], 1)
    assert sheet["channel"] == "ooh" and 0 < sheet["safe"]["x"] < 0.02 and sheet["readAt"] == "50m"
    assert tryit.plan_size(rows["iab-728x90"], 2)["safe"] == {"x": 0, "y": 0, "w": 1, "h": 1}
    sizes = [tryit.plan_size(r, i) for i, r in enumerate(tryit.resolve_formats(tryit.DEFAULT_FORMATS))]
    assert [len(c) for c in tryit.chunks(sizes, 2)] == [2, 2, 1, 1, 2, 1]
    assert [len(c) for c in tryit.chunks(sizes, 6)] == [2, 3, 1, 3]


def test_plans_only_prints_each_size_and_writes_the_contact_sheet(tmp_path):
    code, lines, port = run(tmp_path, "--chunk", "3", "--serial")
    assert code == 0 and len(port.calls) == 9  # one call per size inside each chunk (UAT 2026-12-07)
    call = port.calls[0]["kw"]
    assert call["model"] == "eu.anthropic.claude-opus-5-5" and call["effort"] == "medium" and len(call["images"]) == 1
    text = "\n".join(lines)
    assert "plans only, no pictures" in text and "TEA AT TEN. DONE BY NOON." in text
    assert "Leaderboard 728x90: regenerate on nano_banana_2.1, cropped 0.03" in text
    assert "A headline in big letters" not in text  # the relay's no-type rule cut that sentence from the scene
    sheet = (tmp_path / "out" / "contact-sheet.html").read_text()
    assert sheet.startswith("<!doctype html>") and "<title>Size plan try</title>" in sheet
    assert "TEA AT TEN. DONE BY NOON." in sheet and sheet.count('<figure class="card">') == 9
    assert 'class="ad' not in sheet and "prefers-color-scheme: dark" in sheet
    assert (tmp_path / "out" / "plan.json").exists()


def test_a_failed_call_is_said_and_the_rest_still_reported(tmp_path):
    class Flaky(FakePort):
        def call(self, purpose, system, payload, schema, **kw):
            if any(s["channel"] == "ooh" for s in payload["sizes"]):
                raise TimeoutError("too slow")
            return super().call(purpose, system, payload, schema, **kw)
    code, lines, _ = run(tmp_path, "--serial", port=Flaky())
    assert code == 0 and any("FAILED" in x and "TimeoutError" in x for x in lines)
    assert "failed" in (tmp_path / "out" / "contact-sheet.html").read_text()


def test_make_sends_the_master_alone_within_the_cap_and_puts_the_pictures_in_the_sheet(tmp_path, monkeypatch):
    import runway_common
    from runway_common import Assets, Budget

    sent = []

    class FakeRunner:
        def __init__(self, cap):
            self.budget = Budget(cap)

        def run(self, label, job, timeout_s=None, est=None):
            try:
                self.budget.reserve(est)
            except runway_common.BudgetExceeded as e:
                return {"state": "skipped", "reason": str(e)}
            sent.append(job)
            self.budget.settle(est, 0.15)
            return {"state": "completed", "cost_usd": 0.15, "outputs": ["https://example.invalid/out.png"]}

    out = io.BytesIO()
    Image.new("RGB", (2048, 512), (200, 180, 150)).save(out, format="PNG")
    monkeypatch.setattr(runway_common, "fetch_bytes", lambda url: out.getvalue())
    code, lines, _ = run(tmp_path, "--make", "--max-usd", "0.4", "--formats", "uk-96-sheet", "iab-728x90", "iab-300x250",
                         env={"RUNWAY_API_KEY": "test"}, runner_factory=lambda key, cap: (FakeRunner(cap), Assets()))
    assert code == 0
    assert len(sent) == 2  # the third would pass the cap
    for job in sent:
        assert [r.name for r in job.refs] == ["master"] and "each thing appears" in job.prompt.lower()
    assert any("skipped" in x or "cap" in x for x in lines)
    assert (tmp_path / "out" / "contact-sheet.html").read_text().count("<image ") == 2


def test_planner_fable_uses_the_relays_mapping_and_the_project_header(tmp_path):
    """--planner fable (features/art-director.clan, decision A): the relay's own mapping, Fable on the global route with
    the Bedrock project header; opus (the default) sends none."""
    code, lines, port = run(tmp_path, "--formats", "uk-48-sheet", "--planner", "fable")
    assert code == 0
    kw = port.calls[0]["kw"]
    assert kw["model"] == "global.anthropic.claude-fable-5-2" and kw["effort"] == "medium"
    assert kw["headers"] == {"X-Amzn-Bedrock-ProjectIdentifier": "proj_eu6ovs7konpcx6hbbxir"}
    assert "global.anthropic.claude-fable-5-2" in lines[0]
    code, _, port = run(tmp_path, "--formats", "uk-48-sheet")
    assert port.calls[0]["kw"]["model"] == "eu.anthropic.claude-opus-5-5" and "headers" not in port.calls[0]["kw"]
    with pytest.raises(SystemExit):
        tryit.parser().parse_args(["--master", "m.png", "--planner", "gpt"])


def test_a_layered_master_from_a_probe_fixture_offers_relayout_on_every_size():
    """--stack (UAT 2026-12-07, round 2): the delayer probe's recorded split, normalised as the relay lands it, is the
    master's stack; every size then lists relayout and redraw, the rule relayout, as the web sends a layered master's."""
    from pathlib import Path
    stack = tryit.load_stack(Path(__file__).parent / "fixtures" / "delayer" / "probe-B.json")
    assert (stack["w"], stack["h"]) == (1080, 1350) and len(stack["layers"]) == 6
    assert stack["layers"][0]["kind"] == "background" and any(x.get("words") for x in stack["layers"])
    assert tryit.load_stack.__doc__ and tryit.parser().parse_args(["--master", "m.png", "--room-s", "170"]).room_s == 170
    rows = {r["id"]: r for r in tryit.resolve_formats(["uk-96-sheet"])}
    size = tryit.plan_size(rows["uk-96-sheet"], 0, layered=True)
    assert size["methods"] == ["relayout", "regenerate"] and size["rule"] == "relayout"
