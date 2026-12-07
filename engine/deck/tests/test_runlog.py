"""Package 35: the run log. On UAT the deck sidecar's service log held only the server's start line, so a deck that failed, came out with no
pictures, or was slow could not be read from CloudWatch. Every server build now writes short ``deck_run id=<doc> event=<name> k=v`` lines
to stdout: the start with its flags, each stage's end with seconds and cost, each model call and the model layer's retries, each skipped
optional step with its reason, the picture outcome, the checks, the needs-you count, the end with cost and time, and a failure with its
class, message and frames. They never carry the prompt, the brief, the client's name, a model prompt, an API key or an AWS value.

Offline: the Fernley recording (an invented client) through the real server and the real run_deck; live runs are the fault matrix's rig
(a scripted transport under the real ``stages._call``). No model, no Runway, no LibreOffice.
"""
from __future__ import annotations

import json
import re
import sys
import time
from pathlib import Path

import pytest

from deck import runlog, server as srv, spec, stages
from deck.tests.test_fault_matrix import INPUTS as LIVE_INPUTS, Rig

FERN = Path(__file__).parent / "fixtures" / "fernley"
PROMPT = (FERN / "prompt.txt").read_text().strip()
CLIENT, PROJECT = "Fernley Drinks Ltd (FICTIONAL)", "Fernley Tea 2027"
INPUTS = {"prompt": {"text": PROMPT, "client": CLIENT, "project": PROJECT, "agency": ""}, "kind": "agency", "format": "pitch"}
GATES = ("storyline", "territories", "idea")
#: Invented secrets, set in the environment of the redaction test: none may reach a log line.
RUNWAY_SECRET = "key_" + "Zq7" * 12
AWS_SECRET = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY01"
AWS_KEY_ID = "AKIA" + "Q" * 16
LINE = re.compile(r'^deck_run id=(?P<id>\S+) event=(?P<event>\w+)(?: \w+=(?:"(?:[^"\\]|\\.)*"|\S+))*$')


def lines(text: str, doc: str | None = None) -> list[dict]:
    """The run-log lines in ``text``, each as {event, id, fields}: every line that starts with the prefix must be well formed."""
    out = []
    for ln in text.splitlines():
        if not ln.startswith(runlog.PREFIX + " "):
            continue
        assert LINE.match(ln), f"not one well-formed line: {ln!r}"
        fields = {m.group(1): (m.group(2) if m.group(2) is not None else m.group(3))
                  for m in re.finditer(r' (\w+)=(?:"((?:[^"\\]|\\.)*)"|(\S+))', ln)}
        if doc is None or fields.get("id") == doc:
            out.append({"event": fields["event"], "id": fields["id"], "f": fields, "raw": ln})
    return out


def grams(text: str, n: int = 6) -> set:
    w = re.findall(r"\w+", text.lower())
    return {tuple(w[i:i + n]) for i in range(len(w) - n + 1)}


def events(ls: list[dict]) -> list[str]:
    return [x["event"] for x in ls]


def in_order(seq: list[str], want: list[str]) -> bool:
    it = iter(seq)
    return all(any(w == s for s in it) for w in want)


def settle(s: srv.Server, doc: str, timeout: float = 60) -> dict:
    end = time.time() + timeout
    while s.docs[doc].running() and time.time() < end:
        time.sleep(0.02)
    return s.view(s.docs[doc])


def build_replay(s: srv.Server, doc: str = "doc1") -> dict:
    """Press Build the way the page does on the recording: each gate approved in turn, until the run is done or failed."""
    v, given = None, {}
    for gate in (None, *GATES):
        if gate:
            given[gate] = {"decision": "approve"}
        s.run({"doc": doc, "inputs": INPUTS, "approvals": dict(given), "mode": "replay", "render": False})
        v = settle(s, doc)
        if v["state"] != "gate":
            break
    return v


def replay_server(tmp_path, **env) -> srv.Server:
    return srv.Server(srv.Settings({"NAPKIN_DECK_DATA": str(tmp_path / "runs"), "NAPKIN_DECK_REPLAY": str(FERN / "stages"), "NAPKIN_DECK_PORT": "0", **env}))


# ── the line itself ─────────────────────────────────────────────────────────────────────────────────────────────────
def test_a_line_is_one_greppable_line_with_quoted_values():
    ln = runlog.format_line("doc-7", "stage_end", {"stage": "d", "secs": 12.34, "usd": 0.0123, "none": None, "reason": 'two words\nand "a quote"',
                                                    "ok": True, "cards": ["pictures", "heroes"]}, secrets=())
    assert ln == 'deck_run id=doc-7 event=stage_end stage=d secs=12.34 usd=0.0123 reason="two words and \\"a quote\\"" ok=true cards=pictures,heroes'
    assert "\n" not in runlog.format_line("d", "x", {"msg": "a\nb\r\nc" * 200}, secrets=())
    assert len(runlog.scrub("x" * 1000, secrets=())) == runlog.MAX_VALUE


def test_no_run_bound_means_no_line(capsys):
    assert runlog.event("start", kind="agency") is None
    runlog.call_start("b")
    assert capsys.readouterr().out == "", "the CLI and module tests write nothing: only a server segment binds a run"


def test_the_model_layers_retry_lines_become_retry_events(capsys):
    """brief_llm prints its retry and fallback decisions to stderr; the server's capture hands each line to the run log."""
    import io
    tap = runlog.LineTap(io.StringIO())
    with runlog.bind("doc-r"):
        runlog.call_start("d", "d_exec")
        tap.write("[i] link bedrock:claude-opus-5-5 failed (APITimeoutError); same link again in 2s (1/2).\n")
        tap.write("[i] link bedrock:claude-opus-5-5 reply hit the output cap; retrying once with 24000 tokens.")
        tap.write("\n[i] bedrock:claude-opus-5-5 unclean/unusable JSON; retrying once.\nan ordinary line\n")
    got = lines(capsys.readouterr().out, "doc-r")
    assert events(got) == ["stage_start", "call_start", "model_retry", "model_retry", "model_retry"]
    assert [x["f"]["why"] for x in got[2:]] == ["transient", "cut_off", "unusable_json"]
    assert got[2]["f"]["stage"] == "d" and got[2]["f"]["part"] == "d_exec" and got[2]["f"]["wait"] == "2" and got[2]["f"]["n"] == "1"
    assert "ordinary" in tap.getvalue(), "the run's own output still keeps every line"


def test_a_traceback_is_one_line_per_frame(capsys):
    def inner():
        raise ValueError("bad thing")
    with runlog.bind("doc-t"):
        try:
            inner()
        except ValueError as e:
            runlog.failed(e, step="d")
    got = lines(capsys.readouterr().out, "doc-t")
    assert got[0]["event"] == "failed" and got[0]["f"]["class"] == "ValueError" and got[0]["f"]["msg"] == "bad thing" and got[0]["f"]["step"] == "d"
    assert events(got[1:]) == ["trace"] * (len(got) - 1) and len(got) >= 2
    assert got[-1]["f"]["fn"] == "inner" and got[-1]["f"]["at"].startswith("tests/test_runlog.py:")


def test_secrets_and_client_text_are_scrubbed_from_any_value(monkeypatch):
    monkeypatch.setenv("RUNWAYML_API_SECRET", RUNWAY_SECRET)
    monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", AWS_SECRET)
    private = runlog.private_of(srv.validate_request({"doc": "d", "inputs": INPUTS, "mode": "replay"}, srv.Settings({"NAPKIN_DECK_REPLAY": str(FERN)})))
    first = re.split(r"(?<=[.!?])\s+", PROMPT)[0]
    msg = (f"boom {RUNWAY_SECRET} {AWS_SECRET} {AWS_KEY_ID} Authorization: Bearer abc.def sk-ant-api03-XXXXXXXXXXXX "
           f"for {CLIENT} on {PROJECT}: {first}")
    got = runlog.scrub(msg, private, runlog.env_secrets(), limit=2000)
    for bad in (RUNWAY_SECRET, AWS_SECRET, AWS_KEY_ID, "abc.def", "sk-ant-api03", CLIENT, PROJECT, first):
        assert bad not in got, bad
    assert got.startswith("boom [redacted]") and "[private]" in got
    assert runlog.scrub("trace replace grace", ("Ace",), ()) == "trace replace grace", "a short name is replaced as a whole word only"
    assert runlog.scrub("sha " + "ab12" * 16, (), ()) == "sha " + "ab12" * 16, "a hex hash is not a secret"


# ── a replay build through the real server ───────────────────────────────────────────────────────────────────────────
def test_a_replay_build_logs_each_segment_in_order_with_ids_stages_and_cost(tmp_path, capsys):
    v = build_replay(replay_server(tmp_path))
    assert v["state"] == "done"
    got = lines(capsys.readouterr().out)
    assert got and {x["id"] for x in got} == {"doc1"}
    seq = events(got)
    assert seq[0] == "start" and seq[-1] == "end"
    first = seq[: seq.index("end") + 1]
    assert in_order(first, ["start", "stage_end", "end"]) and "pictures" not in first, "a gate segment: no picture step"
    first_end = got[seq.index("end")]["f"]
    assert first_end["status"] == "gate" and first_end["held"] == "storyline" and "usd" in first_end and "wall_s" in first_end
    starts = [i for i, e in enumerate(seq) if e == "start"]
    last = got[starts[-1]:]
    assert in_order(events(last), ["start", "stage_end", "pictures", "validation", "needs_you", "end"])
    # straight through (autopick): the last segment starts at stage c and the engine takes gates 2 and 3 itself; otherwise it runs from the last gate to the end
    assert last[0]["f"]["until"] == ("c" if spec.AUTOPICK else "end") and last[0]["f"]["mode"] == "replay" and last[0]["f"]["kind"] == "agency"
    rows = [x["f"] for x in got if x["event"] == "stage_end"]
    assert {"a", "b", "c", "d", "fit", "e", "red_team", "validate"} <= {r["stage"] for r in rows}
    assert all("usd" in r and r.get("source") for r in rows if r["stage"] in ("a", "b", "c", "d")), "each model stage's row says its cost and source"
    end = last[-1]["f"]
    assert end["status"] == "done" and float(end["usd"]) == 0 and float(end["wall_s"]) >= 0 and int(end["slides"]) > 0
    val = next(x["f"] for x in last if x["event"] == "validation")
    assert val["errors"].isdigit() and val["warnings"].isdigit()
    assert next(x["f"] for x in last if x["event"] == "needs_you")["count"].isdigit()


def test_a_picture_step_that_makes_nothing_says_why(tmp_path, capsys):
    build_replay(replay_server(tmp_path))
    pics = [x["f"] for x in lines(capsys.readouterr().out, "doc1") if x["event"] == "pictures"]
    assert pics and pics[-1]["outcome"] == "skipped" and pics[-1]["mode"] == "off" and pics[-1]["why"] == "images_off"
    assert "cap_usd" in pics[-1] and "spent_usd" in pics[-1]
    s = replay_server(tmp_path / "keyless", NAPKIN_DECK_IMAGES="1")   # pictures on, but no Runway key: nothing can be made, and the log says so
    build_replay(s, "doc2")
    out = capsys.readouterr().out
    pics = [x["f"] for x in lines(out, "doc2") if x["event"] == "pictures"]
    assert pics[-1]["outcome"] == "skipped" and pics[-1]["why"] == "no_runway_key"
    # under autopick the last segment is not the last step (stage c): the pictures step reports no_runway_key on its own line, above
    assert [x["f"] for x in lines(out, "doc2") if x["event"] == "start"][-1]["images_why"] == ("not_last_step" if spec.AUTOPICK else "no_runway_key")


# ── live runs on the scripted transport ───────────────────────────────────────────────────────────────────────────────
def test_a_forced_stage_failure_logs_failed_with_its_class_message_and_frames(tmp_path, monkeypatch, capsys):
    r = Rig(tmp_path, monkeypatch, fault="http5xx", stage="d")
    v = r.go()
    assert v["state"] == "failed"
    got = lines(capsys.readouterr().out, "doc1")
    seq = events(got)
    assert in_order(seq, ["start", "stage_start", "call_start", "call_end", "stage_end"]), "the healthy stages before d"
    a = next(x["f"] for x in got if x["event"] == "call_end" and x["f"]["stage"] == "a")
    assert float(a["usd"]) == 0.01 and a["calls"] == "1"
    retries = [x["f"] for x in got if x["event"] == "model_retry"]
    assert retries and all(x["stage"] == "d" and x["part"] == "d_idea" and x["why"] == "transient" for x in retries)
    cf = [x["f"] for x in got if x["event"] == "call_failed"]
    assert cf and cf[-1]["stage"] == "d" and cf[-1]["class"] == "NoClaudeAvailable" and cf[-1]["transient"] == "true"
    assert "resume" in seq, "the transport fault was picked up again once, and the log says so"
    i = len(seq) - 1 - seq[::-1].index("failed")
    f = got[i]["f"]
    assert f["class"] == "NoClaudeAvailable" and "deck stage d" in f["msg"] and f["step"] == "d" and f["row"] == "idea" and "usd" in f and "wall_s" in f
    assert seq[i + 1:] and set(seq[i + 1:]) == {"trace"}, "after the failure: its frames, one line each, and nothing else"
    assert all(re.fullmatch(r"[\w./-]+:\d+", x["f"]["at"]) for x in got[i + 1:])


def test_an_optional_step_that_fails_logs_its_skip_with_the_reason(tmp_path, monkeypatch, capsys):
    r = Rig(tmp_path, monkeypatch, fault="badjson", stage="red_team")
    v = r.go()
    assert v["state"] == "done"
    got = lines(capsys.readouterr().out, "doc1")
    sk = [x["f"] for x in got if x["event"] == "skipped"]
    assert sk and sk[-1]["stage"] == "red_team" and sk[-1]["reason"] == r.report()["stages"]["red_team"]["reason"]
    assert events(got)[-1] == "end" and got[-1]["f"]["status"] == "done" and int(got[-1]["f"]["skipped"]) >= 1
    assert float(got[-1]["f"]["usd"]) > 0 and float(got[-1]["f"]["deck_usd"]) > 0, "a live run's end says what it spent"


def test_secrets_prompts_and_client_text_never_reach_the_service_log(tmp_path, monkeypatch, capsys):
    """Secrets in the environment, and a failure whose message carries a key, the client's name and the prompt: the run log (stdout) and
    the server's own lines (stderr: the traceback, the engine's last lines) both reach CloudWatch, and neither may carry any of it."""
    monkeypatch.setenv("RUNWAYML_API_SECRET", RUNWAY_SECRET)
    monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", AWS_SECRET)
    monkeypatch.setenv("AWS_ACCESS_KEY_ID", AWS_KEY_ID)
    r = Rig(tmp_path, monkeypatch)
    sent: list[str] = []
    healthy = stages._call

    def call(stage, user, system):
        sent.extend([user, system])
        if stage == "red_team":
            print(f"[!] about to fail with {RUNWAY_SECRET} for {CLIENT}", file=sys.stderr)
            raise RuntimeError(f"upstream said {RUNWAY_SECRET} / {AWS_SECRET} / {AWS_KEY_ID} about {CLIENT}, {PROJECT}: {PROMPT[:300]}")
        return healthy(stage, user, system)
    monkeypatch.setattr(stages, "_call", call)
    v = r.go()
    assert v["state"] == "failed"
    cap = capsys.readouterr()
    got = lines(cap.out, "doc1")
    f = next(x["f"] for x in got if x["event"] == "failed")
    assert f["class"] == "RuntimeError" and "[redacted]" in f["msg"] and "[private]" in f["msg"]
    pieces = [p.strip() for p in re.split(r"(?<=[.!?;:])\s+|\n+", LIVE_INPUTS["prompt"]["text"]) if len(p.strip()) >= 12]
    for where, text in (("stdout", cap.out), ("stderr", cap.err)):
        for bad in (RUNWAY_SECRET, AWS_SECRET, AWS_KEY_ID, CLIENT, PROJECT, *pieces):
            assert bad not in text, f"{where} carries {bad[:40]!r}"
        assert not grams(text) & grams(PROMPT), f"{where} carries a cut piece of the prompt"
    log = "\n".join(x["raw"] for x in got)
    model_text = [ln.strip() for t in sent for ln in t.splitlines() if len(ln.strip()) >= 40]
    assert model_text and not any(t in log for t in model_text), "no prompt sent to a model is in the run log"


def test_the_cost_cap_stop_names_the_stage_it_stopped_before(tmp_path, monkeypatch, capsys):
    r = Rig(tmp_path, monkeypatch, fault="cost_cap", stage="red_team")   # stage e spends the whole cap; red_team's call is refused
    v = r.go()
    assert v["state"] == "failed"
    got = lines(capsys.readouterr().out, "doc1")
    cap = [x["f"] for x in got if x["event"] == "cost_cap"]
    assert cap and cap[0]["stage"] == "red_team" and float(cap[0]["spent_usd"]) >= float(cap[0]["cap_usd"])
    f = [x["f"] for x in got if x["event"] == "failed"]
    assert f and f[-1]["class"] == "Refused" and f[-1]["kind"] == "cost_cap" and f[-1]["retryable"] == "false"


def test_a_build_refused_at_the_cap_before_it_starts_is_logged(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(spec, "AUTOPICK", False)   # a straight-through run fails mid-run instead (the test above); "refused before it starts" is the gate-by-gate flow
    r = Rig(tmp_path, monkeypatch, fault="cost_cap", stage="d")   # the territories step spends the whole cap: the next segment never starts
    v = r.go()
    assert v["state"] == "refused"
    got = lines(capsys.readouterr().out, "doc1")
    ref = [x["f"] for x in got if x["event"] == "refused"]
    assert ref and ref[-1]["kind"] == "cost_cap" and float(ref[-1]["spent_usd"]) >= float(ref[-1]["cap_usd"])


def test_a_runway_error_is_logged_with_its_words_and_without_the_key(tmp_path, monkeypatch, capsys):
    """A picture job Runway failed (or left unknown) in this build: the log names the job, its state and Runway's words, never the key."""
    monkeypatch.setenv("RUNWAYML_API_SECRET", RUNWAY_SECRET)
    s = srv.Server(srv.Settings({"NAPKIN_DECK_DATA": str(tmp_path), "NAPKIN_DECK_IMAGES": "1", "RUNWAYML_API_SECRET": RUNWAY_SECRET}))
    d = srv.Doc(tmp_path / "doc-p", "doc-p")
    (d.root / "images").mkdir(parents=True)
    (d.root / "images" / "manifest.json").write_text(json.dumps({"jobs": {
        "s07_picture_1": {"state": "failed", "status": "FAILED", "error": f"401 bad key {RUNWAY_SECRET}"},
        "s08_picture_1": {"state": "unknown", "error": "TimeoutError"}}}))
    rep = {"images": {"mode": "auto", "cards": {}, "made": 0, "failed": ["s07_picture_1"], "unknown": ["s08_picture_1"], "spent_usd": 0.4, "cap_usd": 2.0,
                      "stopped": "Runway refused the request (401: key, credit or access): nothing else tried", "held": [], "refusals": []},
           "pictures": {"wanted": 3, "short": ["s07.picture", "s08.picture"]}}
    with runlog.bind("doc-p"):
        s.log_pictures(d, {"approvals": {}, "make_pictures": True}, rep)
    out = capsys.readouterr().out
    got = lines(out, "doc-p")
    assert events(got) == ["pictures", "runway_error", "runway_error"]
    p = got[0]["f"]
    assert p["outcome"] == "none" and p["mode"] == "auto" and p["why"] == "switch_on" and p["failed"] == "1" and p["unknown"] == "1"
    assert p["spent_usd"] == "0.4" and p["cap_usd"] == "2" and p["stopped"].startswith("Runway refused the request (401")
    assert got[1]["f"]["job"] == "s07_picture_1" and got[1]["f"]["state"] == "failed" and got[1]["f"]["msg"] == "401 bad key [redacted]"
    assert got[2]["f"]["state"] == "unknown" and got[2]["f"]["msg"] == "TimeoutError"
    assert RUNWAY_SECRET not in out
