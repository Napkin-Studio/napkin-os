"""Money, time and steps, for the run and for each step. The worst a call can cost is held before it is made, so a cap
cannot be passed by the call that reaches it. What is held and spent lives in the record (record.py)."""

from __future__ import annotations

import math
from dataclasses import dataclass

from ledger import Ledger, LimitReached, SpendStop

from .record import Record


@dataclass(frozen=True)
class Limits:
    usd: float
    seconds: float      # worked, not waited for a person
    turns: int          # times the model is asked
    calls: int          # tools it may ask for

    def __post_init__(self):
        if not all(math.isfinite(x) and x > 0 for x in (self.usd, self.seconds, self.turns, self.calls)):
            raise ValueError("every limit is a number above 0")


class LimitHit(Exception):
    pass


@dataclass(frozen=True)
class Purse:
    """On the server, the agency's own caps too (ledger.py)."""
    ledger: Ledger
    tenant: str
    cap_month: float | None
    cap_global: float


class Budget:
    def __init__(self, record: Record, limits: Limits, purse: Purse | None = None):
        self.record, self.limits, self.purse = record, limits, purse

    def _scopes(self, step: str, limits: Limits | None):
        yield "the run", None, self.limits, 0.0
        if limits:
            yield "this step", step, limits, self.record.get("step", step)["active"]

    def seconds_left(self, step: str, limits: Limits | None) -> float:
        return min(lim.seconds - (self.record.active - since) for _, _, lim, since in self._scopes(step, limits))

    def check(self, step: str, limits: Limits | None, one_more: str, asked: int = 0) -> None:
        """Before one more of `turns` or `calls`; `asked`: those let through and not recorded yet."""
        if self.record.overrun:
            raise LimitHit("Something cost more than the most it said it could, so its prices cannot be trusted.")
        for name, only, lim, since in self._scopes(step, limits):
            if self.record.active - since >= lim.seconds:
                raise LimitHit(f"The time for {name} is used up ({lim.seconds:g} seconds).")
            if self.record.count(one_more, only) + asked >= getattr(lim, one_more):
                what = "times the model may be asked" if one_more == "turns" else "tool calls"
                raise LimitHit(f"The number of {what} in {name} is used up ({getattr(lim, one_more)}).")

    def hold(self, key: str, step: str, limits: Limits | None, paid: str, worst: float, approved: float | None = None) -> None:
        """Hold `worst` USD for a call by the model or by a tool. `approved`: the cost a person said yes to."""
        if not (math.isfinite(worst) and worst >= 0):
            raise LimitHit("The most this call can cost is not known, so it was not made.")
        for name, only, lim, _ in self._scopes(step, limits):
            if self.record.usd(only) + worst > lim.usd + 1e-9:
                raise LimitHit(f"The next call could cost up to ${worst:.2f}, more than is left of ${lim.usd:.2f} for {name}.")
        if approved is not None and self.record.usd(paid="tool") + worst > approved + 1e-9:
            raise LimitHit(f"The next call could cost up to ${worst:.2f}, more than is left of the ${approved:.2f} a person approved.")
        month = None
        if self.purse:
            try:
                month = self.purse.ledger.reserve(self.purse.tenant, worst, cap_month=self.purse.cap_month,
                                                  cap_global=self.purse.cap_global)
            except (LimitReached, SpendStop):
                raise LimitHit("The agency's spending limit is reached.") from None
        self.record.add("hold", key, step=step, paid=paid, usd=worst, month=month)

    def settle(self, held: str, usd: float, kind: str, key: str, **fields) -> dict:
        """Write what a call came to and what it really cost, as one event."""
        hold = self.record.get("hold", held)
        e = self.record.add(kind, key, settles=held, usd=usd, **fields)
        if self.purse:
            self.purse.ledger.adjust(self.purse.tenant, hold["month"], usd - hold["usd"])
        return e
