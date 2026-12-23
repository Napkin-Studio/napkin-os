"""Pictures for Claude: fetched together within one budget, downscaled and labelled (features/claude-layer.clan).

One place for what the size planner, Dex, Skye and the edit planner each did their own way:

- `fetch_many(fetch, urls, budget_s)` fetches every url in one pool within one budget and gives the bytes in url
  order, None where a url did not load in time or failed. `fetch` decides what may be read: the relay passes one that
  refuses any url not in its own store (blobs.key_for_url), so no picture is ever fetched from elsewhere.
- `labelled(items, fetch, max_n, px, images)` is the size planner's linked pictures (sizeplan.SizePlanner._pictures),
  generalised: up to `max_n` items with an asset, each downscaled to `px` (cards.downscale), appended to `images` (the
  model port's image parts) and described as `{picture, role, label}`, where `picture` is its place among all the
  pictures Claude sees. One that cannot be read is left out.
"""

from __future__ import annotations

import logging
import time
from concurrent.futures import ThreadPoolExecutor, wait
from typing import Callable

log = logging.getLogger("relay.pictures")

BUDGET_S = 3.0
LABEL_MAX = 80


def fetch_many(fetch: Callable[[str], bytes] | None, urls: list[str | None], budget_s: float = BUDGET_S) -> list[bytes | None]:
    """The bytes of each url, in order, within one budget for them all: None where a url is empty, failed or was not
    back in time. Never raises."""
    out: list[bytes | None] = [None] * len(urls)
    todo = [(i, u) for i, u in enumerate(urls) if u]
    if fetch is None or not todo:
        return out
    pool = ThreadPoolExecutor(max_workers=min(8, len(todo)), thread_name_prefix="pictures")
    try:
        start = time.monotonic()
        futures = {pool.submit(fetch, u): i for i, u in todo}
        done, late = wait(futures, timeout=max(0.0, budget_s))
        for f in done:
            try:
                out[futures[f]] = f.result()
            except Exception as e:
                log.info("a picture could not be read (%s)", type(e).__name__)
        if late:
            log.warning("%d of %d pictures were not back within %.1f s (%.1f s)", len(late), len(todo), budget_s,
                        time.monotonic() - start)
    finally:
        pool.shutdown(wait=False, cancel_futures=True)
    return out


def _label(text) -> str:
    return " ".join(str(text or "").replace("@", "").split())[:LABEL_MAX]


def labelled(items: list[dict], fetch: Callable[[str], bytes] | None, max_n: int, px: int, images: list[dict],
             budget_s: float = BUDGET_S, carry: tuple[str, ...] = (), px_key: str | None = None) -> list[dict]:
    """Up to `max_n` of `items` ({asset: {url}, role?, label?}) as pictures for Claude: each downscaled to `px` and
    appended to `images`, described as {picture (its 1-based place in `images`), role, label?}. One that cannot be
    fetched or read is left out. `carry`: keys of an item kept on its description as they are. `px_key`: a key the
    caller sets on an item to give it a size of its own (never a key a request can set)."""
    from cards import downscale

    chosen = [p for p in items if ((p.get("asset") or {}).get("url"))][:max(0, max_n)]
    datas = fetch_many(fetch, [p["asset"]["url"] for p in chosen], budget_s)
    out = []
    for p, data in zip(chosen, datas):
        if data is None:
            continue
        try:
            media_type, b64 = downscale(data, p[px_key] if px_key and isinstance(p.get(px_key), int) and p[px_key] > 0 else px)
        except Exception:
            continue
        images.append({"media_type": media_type, "data": b64})
        label = _label(p.get("label"))
        out.append({"picture": len(images), "role": p.get("role") or "other", **({"label": label} if label else {}),
                    **{k: p[k] for k in carry if k in p}})
    return out
