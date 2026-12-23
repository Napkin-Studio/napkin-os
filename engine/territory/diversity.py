"""Word overlap between two texts: how a route the distance call did not rate is measured against the brief's core (``routes.distance_of``).
Pure code, no model, so tests need no embedding service."""
from __future__ import annotations

import re


def _words(text: str) -> set:
    return set(re.findall(r"[a-z]{3,}", (text or "").lower()))


def jaccard(a: str, b: str) -> float:
    wa, wb = _words(a), _words(b)
    return len(wa & wb) / len(wa | wb) if wa and wb else 0.0
