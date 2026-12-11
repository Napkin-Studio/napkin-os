"""UAT 2026-12-10, items 7 and 8 (offline: no model, no Runway, no picture made).

7. A 'show the logo on every execution' mandatory is carried by the mock-ups' sign-off when the deck has the Brand Clan's real logo file
   (the brand line the mock-up typed becomes that logo; never a made-up mark); with no logo file it stays open and says why.
8. The run log's picture count is the page's ('made' placed, 'sent' the Runway jobs), each held or missing picture says why (content
   moderation, refused by the check, not made), and the picture guard writes its verdict to the run log (event=guard)."""
from __future__ import annotations

import base64
import json
from types import SimpleNamespace

import pytest

from deck import imagegen, mockup, runlog, server as srv, spec
from deck import picture_controls as pc
from deck import run_deck
from visuals import guard as vguard

FONTS = {"head": "Archivo", "body": "Source Sans 3"}
BOX = (5.6, 1.9, 7.08, 4.37)
PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")
MODERATION = "Your request was blocked by this model provider's content moderation system."


@pytest.fixture
def on(monkeypatch):
    monkeypatch.setattr(spec, "MOCKUPS", True)
    monkeypatch.setattr(spec, "GRAPHICS", True)


@pytest.fixture
def lines(monkeypatch):
    got = []
    monkeypatch.setattr(runlog, "_write", got.append)
    with runlog.bind("run-1"):
        yield got


def _deck(logo=True):
    ex = lambda title: {"type": "execution", "title": title, "requirements": [], "blocks": [   # noqa: E731
        {"kind": "copy", "lines": ["Start at the sink.", "One of you starts it."]}]}
    d = {"meta": {"client": "Lumen Water", "needs_you": [{"kind": "requirement", "req": "R5",
                                                         "text": "Not answered on a presented slide: Show the Lumen Water logo on every execution."}],
                  "requirement_coverage": {"rows": [{"id": "R5", "kind": "mandatory", "text": "Show the Lumen Water logo on every execution.",
                                                     "status": "held", "slides": [], "held_in": [{"id": "rv-x", "title": "x"}]}]}},
         "requirements": {"R5": {"id": "R5", "kind": "mandatory", "text": "Show the Lumen Water logo on every execution."},
                          "R1": {"id": "R1", "kind": "mandatory", "text": "Say 'tap water' plainly."}},
         "order": ["s1", "s2", "s3", "s4"],
         "slides": {"s1": {"type": "title", "title": "Cover", "blocks": []}, "s2": ex("Bus-stop outdoor"), "s3": ex("Social"),
                    "s4": {"type": "appendix", "title": "Appendix", "blocks": []}}}
    if logo:
        d["assets"] = {"a_logo": {"file": "assets/logo.png", "width": 400, "height": 100}}
        d["meta"]["theme"] = {"logo": {"asset": "a_logo", "placement": "cover_only"}}
    return d


# ---------------------------------------------------------------------------------------------------------- 7: the logo mandatory

def test_the_logo_mandatory_is_read_from_the_mandatories_and_carried_by_the_executions_logo(on):
    d = _deck()
    assert mockup.logo_mandatories(d) == ["R5"]   # the other mandatory is not about the logo
    got = mockup.carry_logo(d)
    assert got == {"carried": ["R5"], "slides": ["s2", "s3"]}
    assert all("R5" in d["slides"][s]["requirements"] for s in ("s2", "s3"))
    row = d["meta"]["requirement_coverage"]["rows"][0]
    assert row["status"] == "answered" and row["slides"] == [2, 3] and "held_in" not in row
    assert d["meta"]["needs_you"] == []


def test_with_no_logo_file_it_stays_open_and_says_why(on):
    d = _deck(logo=False)
    got = mockup.carry_logo(d)
    assert got["open"] == ["R5"] and "no logo file" in got["why"]
    row = d["meta"]["requirement_coverage"]["rows"][0]   # UAT 2026-12-10: open with its why, never 'held in the reserve' on a slide with no logo
    assert row["status"] == "unanswered" and "held_in" not in row and row["why"] == mockup.LOGO_OPEN_WHY
    (n,) = d["meta"]["needs_you"]
    assert "client's name" in n["text"] and "Brand Clan" in n["text"] and "Show the Lumen Water logo" in n["text"]


def test_an_execution_not_drawn_as_a_mockup_leaves_it_open(on):
    d = _deck()
    d["meta"]["preferences"] = {"size": {"canvas": "4:3"}}
    assert mockup.carry_logo(d)["open"] == ["R5"] and d["meta"]["needs_you"]


def test_no_logo_mandatory_changes_nothing(on):
    d = _deck()
    del d["requirements"]["R5"]
    assert mockup.carry_logo(d) == {}


@pytest.mark.parametrize("title", ["Bus-stop outdoor", "Roadside billboard", "Social video", "In-store wobbler", "Local radio",
                                   "TV and online video", "Door drops"])
@pytest.mark.parametrize("pic", [False, True])
@pytest.mark.parametrize("client", ["Lumen Water", "The Very Long Name Of A Regional Water Utility Company Limited"])
def test_every_mockup_signs_off_with_the_real_logo_even_when_the_name_would_not_fit(title, client, pic):
    logo = {"asset": "a_logo", "on_dark": "a_logo", "ratio": 4.0}
    cp = mockup.copy_of({"meta": {"client": client}}, {"lines": ["Start at the sink.", "One of you starts it."]})
    cp["logo"] = logo
    sc = mockup.scene(title, BOX, cp, {"picture": {"status": "made"}} if pic else {}, FONTS)
    logos = [o for o in sc.ops if o["op"] == "logo"]
    assert logos and all(o["asset"] == "a_logo" for o in logos) and mockup.signs_off(sc)
    x0, y0, w0, h0 = BOX
    assert all(x0 - 1e-6 <= o["x"] and o["x"] + o["w"] <= x0 + w0 + 1e-6 for o in logos)


# ---------------------------------------------------------------------------------------------------------- 8: the counts and the why

def _ctx(tmp_path, jobs):
    return SimpleNamespace(manifest={"jobs": jobs}, cache=tmp_path)


def test_each_slot_says_why_it_has_no_picture(tmp_path):
    (tmp_path / "j4.png").write_bytes(PNG)
    jobs = {"j8": {"tier": "draft", "slots": ["k8"], "state": "failed", "status": "FAILED", "task": "t", "error": MODERATION, "created_at": "1"},
            "j9": {"tier": "draft", "slots": ["k9"], "state": "failed", "status": "FAILED", "task": "t", "error": "timeout", "created_at": "1"},
            "j4": {"tier": "draft", "slots": ["k4"], "file": "j4.png", "guard": {"checked": True, "flagged": True, "reason": "needs a person: logos or brands: Acme"}},
            "j5": {"tier": "draft", "slots": ["k5"], "file": "j4.png", "guard": {"checked": True, "flagged": False, "reason": "clean"}}}
    plan = {"slots": {"k8": {"slide": "s08", "slot": "picture", "status": "planned"},
                      "k9": {"slide": "s09", "slot": "picture", "status": "planned"},
                      "k4": {"slide": "s04", "slot": "picture", "status": "made", "job": "j4"},
                      "k5": {"slide": "s05", "slot": "picture", "status": "made", "job": "j5"},
                      "k6": {"slide": "s06", "slot": "picture", "status": "held", "subject_refused": "names a brand"},
                      "k7": {"slide": "s07", "slot": "picture", "status": "planned"}}}
    why = imagegen.slot_reasons(_ctx(tmp_path, jobs), plan, "cap reached")
    assert why["s08.picture"].startswith("blocked by Runway's content moderation")
    assert why["s09.picture"].startswith("not made: Runway could not make it")
    assert why["s04.picture"].startswith("held by the picture check")
    assert why["s06.picture"].startswith("refused by the check") and "names a brand" in why["s06.picture"]
    assert why["s07.picture"] == "not made: cap reached"
    assert "s05.picture" not in why   # a clean made picture needs no reason


def test_the_line_names_each_missing_or_held_picture_and_why():
    chk = {"wanted": 5, "by_source": {"generated": 4}, "short": ["s08.picture"]}
    why = run_deck._picture_why({}, chk, {"s08.picture": "blocked by Runway's content moderation: nothing was placed",
                                          "s04.picture": "held by the picture check: needs a person"}, True)
    line = pc.line(chk, 1.1, 2.0, True, why=why)
    assert "4 made" in line and "1 still without a picture (slide 8: blocked by Runway's content moderation" in line
    assert "1 held by the picture check (slide 4: held by the picture check" in line
    assert run_deck._picture_why({}, {"short": ["s03.picture"]}, {}, True) == {"s03.picture": "not made: no picture was asked for it in this build"}
    assert run_deck._picture_why({}, {"short": ["s03.picture"]}, {"s03.picture": "not made: no scene card yet"}, False) == {}   # off: the line says so


def test_the_log_counts_what_the_page_counts_and_says_why(tmp_path, lines):
    (tmp_path / "images").mkdir()
    (tmp_path / "images" / "manifest.json").write_text(json.dumps({"jobs": {"j8": {"state": "failed", "status": "FAILED", "error": MODERATION}}}))
    rep = {"images": {"mode": "auto", "made": 5, "failed": ["j8"], "refusals": [{}, {}], "spent_usd": 1.1, "cap_usd": 2.0},
           "pictures": {"made": 4, "wanted": 5, "short": ["s08.picture"], "why": {"s08.picture": "blocked by Runway's content moderation"}}}
    me = SimpleNamespace(picture_mode=lambda req, _: ("auto", "switch_on"))
    srv.Server.log_pictures(me, SimpleNamespace(root=tmp_path), {}, rep)
    pic = next(ln for ln in lines if "event=pictures" in ln)
    assert " made=4 " in pic and " sent=5 " in pic and " moderated=1 " in pic and " failed=1 " in pic
    miss = next(ln for ln in lines if "event=picture_missing" in ln)
    assert "slot=s08.picture" in miss and "content moderation" in miss


# ---------------------------------------------------------------------------------------------------------- 8: the guard's verdict is logged

class FakeBedrock:
    def __init__(self, reply):
        self.reply, self.messages = reply, self

    def create(self, **kw):
        return SimpleNamespace(content=[SimpleNamespace(type="text", text=self.reply)], stop_reason="end_turn",
                               usage=SimpleNamespace(input_tokens=1, output_tokens=1))


@pytest.mark.parametrize("reply,verdict", [(json.dumps({"readable_text": [], "logos_or_brands": []}), "clean"),
                                           (json.dumps({"readable_text": [], "logos_or_brands": ["Acme"]}), "flagged")])
def test_the_claude_guard_logs_its_verdict_on_a_draft(lines, reply, verdict):
    cg = vguard.ClaudeGuard(client=FakeBedrock(reply))
    g = imagegen.guard_fn([], {}, claude=cg.post, mode="claude")(PNG)
    (ln,) = [x for x in lines if "event=guard" in x]
    assert f"verdict={verdict}" in ln and "mode=claude" in ln and "by=claude:" in ln and g["checked"]
    assert "Acme" not in ln   # the kinds found are counted, never the words a picture shows
    if verdict == "flagged":
        assert "found=logos_or_brands:1" in ln


def test_a_guard_that_could_not_look_is_logged_as_not_checked(lines):
    class Down:
        messages = None

        def __init__(self):
            self.messages = self

        def create(self, **kw):
            raise RuntimeError("throttled")
    g = imagegen.guard_fn([], {}, claude=vguard.ClaudeGuard(client=Down()).post, mode="claude")(PNG)
    (ln,) = [x for x in lines if "event=guard" in x]
    assert g["flagged"] and "verdict=not_checked" in ln and "RuntimeError" in ln


def test_the_draft_pictures_are_made_with_the_guard_on(monkeypatch, tmp_path):
    """make() hands jobs.generate the guard for every draft (the gap fill included), so each saved draft gets a verdict."""
    seen = {}

    def fake_generate(client, todo, cache, manifest, ledger, cap, refs_for, guard=None, **kw):
        seen["guard"] = guard
        return {"created": 0, "failed": [], "unknown": []}
    monkeypatch.setattr(imagegen.jobs, "generate", fake_generate)
    monkeypatch.setattr(imagegen.jobs, "save_manifest", lambda *a, **k: None)
    monkeypatch.setattr(imagegen.vstyle, "sendable", lambda st: [])
    monkeypatch.setattr(imagegen.vstyle, "reference_images", lambda st: [])
    monkeypatch.setattr(spec, "PICTURE_PLAN", False)
    ctx = SimpleNamespace(style=SimpleNamespace(hash="h"), extra_refs=[], manifest={"jobs": {}}, cache=tmp_path, ledger=None, cap=2.0)
    plan = {"slots": {}, "safe_messaging": {"applies": False}, "banned_imagery": []}
    imagegen.make(ctx, plan, {"kind": "drafts", "jobs": [], "id": "c", "usd": 0}, client=None)
    assert callable(seen["guard"])


# ---------------------------------------------------------------------------------------------------------- the audience requirement

def _aud_deck(line="Audience: adults aged 25 to 54 in Lumen's region.", refs=("brief:audience", "req:R3"), aside="evidence"):
    ins = {"type": "insight", "title": "The ask stops sounding like a lecture.", "requirements": [], "status": "drafted", "blocks": [
        {"kind": "statement", "text": "Suppliers are expected to want more use, yet Lumen signs for less.", "refs": ["prompt:1"]},
        {"kind": "small", "text": line, "refs": list(refs), **({"aside": aside} if aside else {})}]}
    aud = {"type": "audience", "title": "Who it is for", "requirements": ["R3"], "status": "drafted", "blocks": []}
    reqs = [{"id": "R3", "kind": "audience", "text": "Reach adults aged 25 to 54 in the region.", "ref": "brief:audience"}]
    return ins, aud, reqs


def test_an_audience_held_in_the_reserve_is_answered_by_the_presented_slide_that_states_it():
    """UAT 2026-12-10: 'Reach adults aged 25 to 54' was held in the reserve while the presented insight slide stated it in an evidence aside
    the lean plan moved to the notes. The line now stays on the slide, and once the plan has kept it there the requirement is answered."""
    from deck import assemble
    ins, aud, reqs = _aud_deck()
    assert assemble.pin_audience_line([{"type": "title", "title": "C", "blocks": []}, ins], reqs) == [ins["title"]]
    assert "aside" not in ins["blocks"][1] and ins["blocks"][1]["kept_for"] == "R3"
    d = {"meta": {"needs_you": [{"kind": "requirement", "req": "R3", "text": "Not answered on a presented slide: Reach adults aged 25 to 54."}],
                  "requirement_coverage": {"rows": [{"id": "R3", "kind": "audience", "text": reqs[0]["text"], "status": "held", "slides": [],
                                                     "held_in": [{"id": "rv-a", "title": "Who it is for"}]}]}},
         "requirements": {"R3": reqs[0]}, "order": ["s1", "s2"], "slides": {"s1": {"type": "title", "title": "C", "blocks": []}, "s2": ins}}
    assert mockup.carry_audience(d) == {"carried": ["R3"], "slides": ["s2"]}
    row = d["meta"]["requirement_coverage"]["rows"][0]
    assert row["status"] == "answered" and row["slides"] == [2] and "held_in" not in row and d["meta"]["needs_you"] == []
    assert "R3" in ins["requirements"]


def test_an_audience_line_the_plan_moved_or_a_near_miss_never_answers_it():
    from deck import assemble
    for line, refs in (("Audience: adults in the region.", ("brief:audience",)),                    # the ages are not stated
                       ("Audience: adults aged 25 to 54 in Lumen's region.", ("prompt:1",))):      # not its source
        ins, _, reqs = _aud_deck(line, refs)
        assert assemble.pin_audience_line([ins], reqs) == [] and ins["blocks"][1]["aside"] == "evidence"
    ins, _, reqs = _aud_deck()
    ins["blocks"][0]["text"] = " ".join(["word"] * 20)   # kept on screen it would put the insight over its lean word budget: never pinned
    assert assemble.pin_audience_line([ins], reqs) == [] and ins["blocks"][1]["aside"] == "evidence"
    ins, _, reqs = _aud_deck()
    ins["layout"] = {"fit": {"moved": [{"block": 1, "item": None}]}}   # the plan moved it to the notes: not on the slide
    d = {"meta": {"requirement_coverage": {"rows": [{"id": "R3", "kind": "audience", "text": reqs[0]["text"], "status": "held", "slides": []}]}},
         "requirements": {"R3": reqs[0]}, "order": ["s1"], "slides": {"s1": ins}}
    assert mockup.carry_audience(d) == {} and d["meta"]["requirement_coverage"]["rows"][0]["status"] == "held"

