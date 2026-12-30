"""Package 56 (review fixes): a segment let go at its deadline neither takes a newer segment's cost cap nor goes on to its next step; a Replace
never puts back a deleted or discarded version; a malformed picture action never fails the build; a raise that rounds to $0.00 is refused.
Offline: the model call, the engine and the stage helpers are stubs."""
from __future__ import annotations

import io
import threading

import pytest
from PIL import Image

from deck import picture_controls as pc
from deck import server as srv
from deck import stages


# ------------------------------------------------------------------------------------------------ the cap of a newer segment

def test_a_segment_let_go_leaves_the_newer_segments_cap_so_its_deadline_still_stops_it(tmp_path, monkeypatch):
    s = srv.Server(srv.Settings({"NAPKIN_DECK_DATA": str(tmp_path), "NAPKIN_DECK_MAX_USD": "5"}))
    monkeypatch.setattr(stages, "_call", lambda stage, user, system: ({}, {"usd": 0.1}))
    d = srv.Doc(tmp_path / "doc1", "doc1")
    d.folder = tmp_path / "doc1" / "f"
    d.gen, d.state = 1, "building"
    undo_one = s.guard_live(d, {"mode": "live"})   # segment 1, on this thread
    s.expire(d, 1)   # segment 1 runs past its deadline; the document may build again
    two_in, one_out, two_go, got = threading.Event(), threading.Event(), threading.Event(), {}

    def segment_two():
        undo = s.guard_live(d, {"mode": "live"})
        try:
            two_in.set()
            one_out.wait(5)   # segment 1 lets go while segment 2 runs
            got["cap"] = d.cap
            two_go.wait(5)
            stages._call("d", "u", "s")
            got["call"] = "ran"
        except srv.Refused as e:
            got["call"] = e.kind
        finally:
            undo()
    with s.lock:
        d.gen, d.state = 2, "building"   # run() starts segment 2
    t = threading.Thread(target=segment_two)
    t.start()
    try:
        assert two_in.wait(5)
        two_cap = d.cap
        undo_one()   # segment 1's call ends at last: its undo must not take segment 2's cap
        one_out.set()
        kept = d.cap is two_cap
        s.expire(d, 2)   # segment 2 passes its own deadline
    finally:
        one_out.set()
        two_go.set()
        t.join(5)   # the stubbed call stays in place until segment 2 is done
    assert kept and got["cap"] is two_cap, "segment 1 let go without taking segment 2's cap"
    assert got["call"] == "deadline", "segment 2's deadline stopped its next paid call"
    assert d.cap is None, "segment 2's own undo clears its cap"


# ------------------------------------------------------------------------------------------------ a let-go segment stops at its next step

@pytest.mark.parametrize("how", ["deadline", "newer"])
def test_a_segment_let_go_during_its_call_records_nothing_and_calls_nothing_more(tmp_path, monkeypatch, how):
    s = srv.Server(srv.Settings({"NAPKIN_DECK_DATA": str(tmp_path)}))
    d = srv.Doc(tmp_path / "doc1", "doc1")
    d.folder = tmp_path / "doc1" / "f"
    d.gen, d.state = 1, "building"
    calls, seeds, records = [], [], []

    class Inp:
        def has_brief(self):
            return False

    def call_engine(self, d_, req, until):
        calls.append(until)
        if len(calls) == 1:   # the call returns normally after the segment was let go
            with s.lock:
                if how == "deadline":
                    d_.expired = 1
                else:
                    d_.gen = 2
        return {}
    monkeypatch.setattr(srv.Server, "call_engine", call_engine)
    monkeypatch.setattr(srv.Server, "seed", lambda self, d_, req, until: seeds.append(until))
    monkeypatch.setattr(srv.Server, "load_inputs", lambda self, d_, req: Inp())
    monkeypatch.setattr(srv.Server, "gate_after", staticmethod(lambda req, until: ("route", "d" if until == "c" else None)))
    monkeypatch.setattr(srv.Server, "engine_goes_on", lambda self, d_, req, gate, nxt: True)
    monkeypatch.setattr(srv.rs, "inputs_summary", lambda inp, brief_given=False: {})
    monkeypatch.setattr(srv.run_deck, "_needs_intake", lambda inp: False)
    monkeypatch.setattr(srv.gate_edit, "reapply_pins", lambda p: None)
    monkeypatch.setattr(srv, "auto_gates", lambda p: frozenset())
    monkeypatch.setattr(srv.autopick, "record", lambda p, gate: records.append(gate))
    s.run_segment(d, {"kind": "pitch", "mode": "live"}, "c", 1)
    assert calls == ["c"], "no next engine call (a paid call, the picture step on the last one) after it was let go"
    assert records == [] and seeds == ["c"], "no engine choice recorded, no replay seeded for a step it will not run"
    assert d.state == "building" and d.until is None, "it never wrote the document's state"


# ------------------------------------------------------------------------------------------------ Replace from a deleted version

def _png(path, colour):
    buf = io.BytesIO()
    Image.new("RGB", (160, 90), colour).save(buf, "PNG")
    path.write_bytes(buf.getvalue())
    import hashlib
    return {"sha256": hashlib.sha256(buf.getvalue()).hexdigest(), "mime": "image/png", "width": 160, "height": 90, "rights": "generated"}


@pytest.mark.parametrize("gone", ["deleted", "discarded"])
def test_replace_never_puts_back_a_deleted_or_discarded_version_and_a_removed_slot_stays_removed(tmp_path, gone):
    st = pc.Store(tmp_path / "images")
    key = "idea:idea.picture"
    a, b = _png(tmp_path / "a.png", (10, 10, 10)), _png(tmp_path / "b.png", (200, 10, 10))
    v1 = pc.add_version(st, key, tmp_path / "a.png", a, kind="generated", by="engine", picked=True)
    pc.add_version(st, key, tmp_path / "b.png", b, kind="generated", by="engine", picked=True)
    v1[gone] = {"by": "human:ann", "at": "t1"}
    e = st.entry(key)
    e["removed"] = {"by": "human:ann", "at": "t2"}
    deck = {"order": ["s04"], "slides": {"s04": {"type": "idea", "slots": {"picture": {"kind": "image", "image": {"status": "empty", "aspect": "16:9"}}}}}}
    act = {"id": "pa_r", "ref": "s04.picture", "slide": "s04", "slot": "picture", "slot_key": key, "action": "replace", "source": "version",
           "key": "1", "by": "human:ann", "at": "t3"}
    pc.apply_free(st, [act], deck, {})
    assert not st.messages["s04.picture"].startswith("Replaced") and "no version 1" in st.messages["s04.picture"]
    assert e.get("removed") == {"by": "human:ann", "at": "t2"}, "the gap fill stays off a slot the person removed"
    assert not v1.get("picked_by", "").startswith("human:")


# ------------------------------------------------------------------------------------------------ a malformed action, a $0.00 raise

@pytest.mark.parametrize("bad", [["try_again"], {"do": "final"}, 3])
def test_a_picture_action_that_is_not_a_word_is_refused_in_words_and_never_fails_the_build(tmp_path, bad):
    st = pc.Store(tmp_path / "images")
    refs = {"s04.picture": "idea:idea.picture", "s05.picture": "audience:audience.picture"}
    review = {"pictures": {"s04.picture": {"action": bad, "by": "human:ann", "at": "t"},
                           "s05.picture": {"action": "remove", "by": "human:ann", "at": "t"}}}
    got = pc.pending(review, refs, st)
    assert [a["ref"] for a in got] == ["s05.picture"], "the other slot's action still applies"
    assert "not a picture action" in st.messages["s04.picture"]


@pytest.mark.parametrize("usd", [0.004, 0.001])
def test_a_raise_that_rounds_to_nothing_is_refused_and_does_not_use_the_one_raise(usd):
    with pytest.raises(pc.ControlError, match="above 0"):
        pc.read_raise({"by": "human:ann", "at": "2026-12-05T10:00:00Z", "usd": usd})
    assert pc.read_raise({"by": "human:ann", "at": "2026-12-05T10:00:00Z", "usd": 0.01})["usd"] == 0.01


@pytest.mark.parametrize("act", ["try_again", "change", "final", "regenerate"])
@pytest.mark.parametrize("by", ["person", "p", "human:", "engine", ["human:ann"]])
def test_a_paid_picture_action_runs_only_for_a_signed_in_person(tmp_path, act, by):
    st = pc.Store(tmp_path / "images")
    refs = {"s04.picture": "idea:idea.picture"}
    row = {"action": act, "words": "Make the light warmer", "by": by, "at": "t"}
    assert pc.pending({"pictures": {"s04.picture": row}}, refs, st) == []
    assert "signed-in person" in st.messages["s04.picture"] and "nothing was sent" in st.messages["s04.picture"]
    got = pc.pending({"pictures": {"s04.picture": {**row, "by": "human:ann"}}}, refs, pc.Store(tmp_path / "other"))
    assert [a["by"] for a in got] == ["human:ann"]


def test_a_free_picture_action_keeps_taking_any_named_asker(tmp_path):
    st = pc.Store(tmp_path / "images")
    got = pc.pending({"pictures": {"s04.picture": {"action": "remove", "by": "person", "at": "t"}}}, {"s04.picture": "idea:idea.picture"}, st)
    assert [a["action"] for a in got] == ["remove"]
