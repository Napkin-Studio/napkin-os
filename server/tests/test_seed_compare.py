"""Comparing corpora built different ways."""

from __future__ import annotations

import csv
import json

from napkin.seed import compare


def fact(i, key="market.export_value", value="930000000", uri="https://celtica.ie/r", tier="tertiary", **kw):
    return {"id": f"f{i}", "entity": kw.pop("entity", "category/alcohol.irish_whiskey"), "key": key, "qualifier": None,
            "value": value, "unit": "eur", "market": "IE", "period_start": "2025-01-01", "period_end": "2025-12-31",
            "period_basis": "stated", "status": "active",
            "evidence": [{"quote": f"quote {i}", "uri": uri, "publisher": "P", "tier": tier, "published_at": None}], **kw}


A = {"facts": [fact(1), fact(2, key="consumer.penetration", value="0.79", uri="https://drinkaware.ie/x", tier="primary"),
               fact(3, status="superseded")], "cells": [{"leaf": "alcohol.irish_whiskey", "lens": "market_structure", "market": "IE",
                                                        "version": 1, "confidence": "low", "sources": 2, "summary": "s"}]}
B = {"facts": [fact(4, value="930000000", uri="https://bordbia.ie/y"), fact(5, key="market.value_growth_yoy", value="0.13")],
     "cells": []}


def test_a_profile_counts_what_is_usable_and_what_backs_it():
    p = compare.profile(A)
    assert p["facts"] == 2 and p["measures"] == 2 and p["sources"] == 2 and p["primary_share"] == 0.5
    assert p["cells"] == 1 and p["cells_by_confidence"] == {"low": 1} and p["cell_sources_median"] == 2


def test_agreement_is_by_leaf_measure_market_and_year_and_compares_the_values():
    g = compare.agreement(A, B)
    assert g["in_both"] == 1 and g["same_value"] == 1 and g["different_value"] == 0
    assert g["only_in_first"] == 1 and g["only_in_second"] == 1
    B2 = {"facts": [fact(6, value="1000000000")], "cells": []}
    assert compare.agreement(A, B2)["different_value"] == 1


def test_cost_reads_a_number_or_the_claude_cost_in_a_run_log(tmp_path):
    assert compare.cost_of("12.5") == 12.5 and compare.cost_of("0") == 0.0
    log = tmp_path / "run.log"
    log.write_text("x\n2026 INFO === run ended: " + json.dumps({"claude": {"cost_usd": 1.25},
                   "claude_fallback": {"cost_usd": 0.5}}) + "\n2026 INFO === run ended: " + json.dumps({"units": 1}) + "\n")
    assert compare.cost_of(str(log)) == 1.75 and compare.cost_of(str(tmp_path / "none.log")) is None


def test_the_blind_sheet_hides_the_corpus_and_the_score_reads_it_back(tmp_path):
    n = compare.blind_sheet({"a": A, "b": B}, 5, tmp_path)
    assert n == 4
    sheet = list(csv.DictReader((tmp_path / "handcheck_blind.csv").open()))
    assert "corpus" not in sheet[0] and set(sheet[0]) >= {"quote", "url", "correct"}
    key = {r["row"]: r["corpus"] for r in csv.DictReader((tmp_path / "handcheck_key.csv").open())}
    rows = list(csv.reader((tmp_path / "handcheck_blind.csv").open()))
    head, body = rows[0], rows[1:]
    with (tmp_path / "handcheck_blind.csv").open("w", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(head)
        for r in body:
            r[-1] = "y" if key[r[0]] == "a" else ("n" if r[2] == "market.value_growth_yoy" else "y")
            w.writerow(r)
    s = compare.score(tmp_path)
    assert s["a"] == {"marked": 2, "correct": 2, "precision": 1.0}
    assert s["b"] == {"marked": 2, "correct": 1, "precision": 0.5}


def test_the_report_command_writes_the_comparison(tmp_path, capsys):
    (tmp_path / "a.json").write_text(json.dumps(A))
    (tmp_path / "b.json").write_text(json.dumps(B))
    assert compare.main(["report", "--corpus", f"a={tmp_path / 'a.json'}", "--corpus", f"b={tmp_path / 'b.json'}",
                         "--cost", "a=0", "--cost", "b=2.0", "--out", str(tmp_path / "out")]) == 0
    rep = json.loads((tmp_path / "out" / "comparison.json").read_text())
    assert rep["profile"]["b"]["cost_per_fact_usd"] == 1.0 and rep["agreement"]["a vs b"]["in_both"] == 1
