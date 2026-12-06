"""Estimated sizes of one model call per stage, for the spend cap's pre-check (``spend.estimate_call``), and the price of a call from the
shared price table. The numbers are ESTIMATES from fixed per-call token sizes, scaled by a measured factor."""
from __future__ import annotations

#: stage -> (calls, prompt tokens, completion tokens, model); estimates, to be replaced by measured usage
STAGES = {
    "sort": (1, 3000, 800, "claude-sonnet-5-5"),
}


#: develop (territories-engine-develop): estimated sizes of one call each (a batch of four routes is about 7k out), for the cap's pre-check
DEVELOP = {
    "world": (1, 6000, 7000, "claude-opus-5-5"),
    "world_more": (1, 3000, 400, "claude-opus-5-5"),
    "world_checks": (1, 9000, 3500, "claude-sonnet-5-5"),
    "judge": (1, 8000, 3500, "claude-sonnet-5-5"),
}


def _price(model, tin, tout):
    """The card's dollars for one stage: the shared price table (engine/prices.json), the one every tool reads. There is no
    stand-in copy any more (it was one of three tables that disagreed)."""
    import price_table
    return round(price_table.usd(model, tin, tout), 4)


#: measured 2026-11-02: four live runs (client A, client B, client C, client D), 8 calls each, token-based
#: estimates of $0.62, $0.68, $0.86 and $0.80, mean $0.74, against an uncalibrated card of $0.43 (at the price table then;
#: after the 17 Nov 2026 price fix, Sonnet 5.5 2/10 and Opus 5.5 4/20, the same tokens and this factor give about $0.55)
CALIBRATION = 1.71
