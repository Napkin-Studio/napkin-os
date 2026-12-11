"""Item 8 (G2 UAT 2026-12-10): the picture spend rose $0.25 -> $0.35 -> $0.45 over three rebuilds with no picture made. Each rebuild ran
stage g (the subject call, about $0.005 a call) and every call counted at its $0.05 card estimate, never its measured figure."""
from visuals import jobs


def _ledger(tmp_path, rows):
    led = jobs.Ledger(tmp_path / "ledger.jsonl", "doc1")
    with led.locked():
        for r in rows:
            led.append(r)
    return led


PICTURE = [{"key": "p1", "tier": "draft", "kind": "draft", "table_credits": 20, "state": "creating"},
           {"key": "p1", "tier": "draft", "kind": "draft", "table_credits": 20, "state": "done"}]


def _subject_call(key, usd):
    return [{"key": key, "tier": "subjects", "kind": "subjects", "estimate_usd": jobs.SUBJECTS_ESTIMATE_USD, "state": "creating"},
            {"key": key, "tier": "subjects", "kind": "subjects", "usd": usd, "state": "done"}]


def test_a_subject_call_counts_at_its_measured_figure_not_the_estimate(tmp_path):
    base = jobs.spent_usd({}, _ledger(tmp_path / "a", PICTURE))
    rows = PICTURE + _subject_call("g_1", 0.0054) + _subject_call("g_2", 0.0053) + _subject_call("g_3", 0.0051)
    assert jobs.spent_usd({}, _ledger(tmp_path / "b", rows)) == round(base + 0.0054 + 0.0053 + 0.0051, 4)


def test_rebuilds_with_no_new_picture_do_not_raise_the_picture_spend_by_estimates(tmp_path):
    first = PICTURE + _subject_call("g_1", 0.0054)
    later = first + _subject_call("g_2", 0.0053) + _subject_call("g_2_redo", 0.0051) + _subject_call("g_3", 0.0049)
    a, b = jobs.spent_usd({}, _ledger(tmp_path / "a", first)), jobs.spent_usd({}, _ledger(tmp_path / "b", later))
    assert b - a < 0.02   # three calls of ~$0.005, never 3 x $0.05
    manifest = {"jobs": {"g_1": {"key": "g_1", "kind": "subjects", "tier": "subjects", "usd": 0.0054, "state": "saved", "file": None}}}
    assert jobs.spent_usd(manifest, _ledger(tmp_path / "c", first)) == a   # the manifest's row of the same call adds nothing


def test_a_subject_call_with_no_answer_still_counts_at_its_estimate(tmp_path):
    rows = [{"key": "g_x", "tier": "subjects", "kind": "subjects", "estimate_usd": jobs.SUBJECTS_ESTIMATE_USD, "state": "creating"}]
    led = _ledger(tmp_path, rows)
    assert jobs.spent_usd({}, led) == jobs.SUBJECTS_ESTIMATE_USD and jobs.send_count({}, led) == 1
