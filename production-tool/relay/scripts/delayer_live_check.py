#!/usr/bin/env python3
"""Delayering's phase 2 live check (features/delayering.clan): the relay's own code, in process, on Runway.

One split of a designed poster through the local relay (local.build: the FileStore ledger, LocalBlobs, the real
Runway adapter for op delayer, everything else as local.py runs it), its free read step, and four sizes re-laid
from its layers by the free relayout step (the rule's placements, the background covered: no redraw, nothing
paid). Only the split is paid: seedream5.5_layers at 2k, up to 12 layers, which Runway holds at 53 credits
($0.53) and settles to what returns. --max-usd (the remainder of the owner's approved $1.50) is checked
against that hold before anything is sent.

    uv run --frozen --python 3.12 python scripts/delayer_live_check.py --out DIR --max-usd 0.64 [--live]

Without --live it prints the plan and the hold and sends nothing. The key comes from RUNWAY_API_KEY (or
RUNWAYML_API_SECRET), else ~/.config/napkin/runway.key; it is never printed. The poster is made by
delayer_probe.py from repo fixtures. Results: DIR/summary.json and the landed pictures.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
RELAY = HERE.parent
for _p in (RELAY, HERE):
    if str(_p) not in sys.path:
        sys.path.insert(0, str(_p))

SIZES = [("4:1 billboard", 4000, 1000), ("9:16 story", 1080, 1920), ("1:1 post", 1080, 1080), ("728x90 banner", 728, 90)]
WORDS = "the oat milk carton, the headline, the logo, the button, the small print"


def _ids(prefix: str, n: int) -> str:
    return f"{prefix}_01K7D{str(n).rjust(21, '0')}"


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--max-usd", type=float, required=True)
    ap.add_argument("--live", action="store_true")
    args = ap.parse_args(argv)

    import delayer_probe
    from contracts_dir import contracts_dir
    from providers import load_sheet
    import delayer

    sheet = load_sheet("runway")
    hold_credits = delayer.hold_credits("seedream5.5_layers")
    hold_usd = hold_credits * sheet["usdPerCredit"]
    print(f"Live check: one split (seedream5.5_layers, 2k, up to 12 layers: holds {hold_credits} credits, "
          f"${hold_usd:.2f}), its read step and {len(SIZES)} relaid sizes (free). Cap ${args.max_usd:.2f}.")
    if hold_usd > args.max_usd + 1e-9:
        print(f"Stopped: the split's hold (${hold_usd:.2f}) would pass the cap. Nothing sent.")
        return 2
    if not args.live:
        print("Dry run: nothing sent.")
        return 0

    key = os.environ.get("RUNWAY_API_KEY") or os.environ.get("RUNWAYML_API_SECRET")
    if not key and delayer_probe.KEY_FILE.exists():
        key = delayer_probe.KEY_FILE.read_text().strip()
    if not key:
        print("No Runway key; nothing sent.")
        return 2
    os.environ["RUNWAY_API_KEY"] = key
    os.environ.pop("NAPKIN_MODEL_BASE_URL", None)  # Claude stays off here: the read and the plan go by rule

    data = args.out / "relay-data"
    data.mkdir(parents=True, exist_ok=True)
    cfg = json.loads((contracts_dir() / "examples" / "config.testing.json").read_text())
    cfg.setdefault("routing", {})["delayer"] = ["runway"]
    cfg.setdefault("flags", {})["layers"] = True
    cfg_file = args.out / "config.json"
    cfg_file.write_text(json.dumps(cfg))
    os.environ["LOCAL_CONFIG"] = str(cfg_file)

    import identity
    import local
    relay, blobs = local.build(8799, data)
    person = identity.local_person()

    poster = delayer_probe.write_posters(args.out)["kestrel-oat"].read_bytes()
    sha = "sha256:" + hashlib.sha256(poster).hexdigest()
    blobs.put(f"in/{sha}", poster, "image/jpeg")
    relay.store.hold(person["tenant"]["id"], sha)

    def post(req: dict) -> dict:
        status, body, _ = relay.http("POST", "/jobs", {"content-type": "application/json"}, json.dumps(req).encode())
        if status >= 300:
            raise SystemExit(f"POST /jobs answered {status}: {json.dumps(body)[:600]}")
        return body

    def wait(job: dict, limit_s: float = 600) -> dict:
        t0 = time.monotonic()
        while job["state"] not in ("completed", "failed", "cancelled") and time.monotonic() - t0 < limit_s:
            time.sleep(max(1.0, float(job.get("nextPollS") or 2)))
            status, job, _ = relay.http("GET", f"/jobs/{job['jobId']}", {}, None)
        return job

    env = {"contractVersion": "3", "projectId": _ids("proj", 1), "parentIds": []}
    summary: dict = {"poster": "kestrel-oat (delayer_probe.py)", "cap_usd": args.max_usd}
    t0 = time.monotonic()
    split = wait(post({**env, "jobId": _ids("job", 1), "nonce": "n_live_split", "op": "delayer", "purpose": "layers",
                       "node": {"kind": "frame", "id": _ids("frame", 1)},
                       "input": {"delayer": {"step": "split", "image": sha, "words": WORDS, "max_layers": 12,
                                             "resolution": "2k"}}}))
    summary["split"] = {"state": split["state"], "seconds": round(time.monotonic() - t0, 1), "cost": split.get("cost"),
                        "error": split.get("error"),
                        "layers": [{k: v for k, v in layer.items() if k in ("z", "name", "kind", "box", "px", "words")}
                                   for layer in (split.get("layers") or {}).get("layers", [])]}
    print(f"split: {split['state']} in {summary['split']['seconds']} s, cost {json.dumps(split.get('cost'))}")
    if split["state"] != "completed":
        (args.out / "summary.json").write_text(json.dumps(summary, indent=1) + "\n")
        return 1
    read = wait(post({**env, "jobId": _ids("job", 2), "nonce": "n_live_read", "op": "delayer", "purpose": "layers",
                      "node": {"kind": "frame", "id": _ids("frame", 1)},
                      "input": {"delayer": {"step": "read", "split_job": split["jobId"]}}}))
    result = read.get("layers") or split["layers"]
    summary["read"] = {"state": read["state"], "read_by": result.get("read_by"),
                       "read": result.get("read")}
    print(f"read: {read['state']} by {result.get('read_by')}")

    stack_id = _ids("lstack", 1)
    layers = []
    for i, item in enumerate(sorted(result["layers"], key=lambda x: x["z"])):
        named = next((r for r in result.get("read") or [] if r["z"] == item["z"]), {})
        layer = {"id": _ids("layer", i + 1), "rank": f"a{i}", "kind": named.get("kind", item["kind"]),
                 "name": named.get("name", item["name"]), "box": item["box"],
                 "asset": {"sha256": item["asset"], "url": blobs.public_url(f"out/{item['asset']}"), "mime": "image/png"}}
        if item.get("words"):
            layer["words"] = item["words"]
        layers.append(layer)
    stack = {"stack_id": stack_id, "w": result["w"], "h": result["h"], "layers": layers}
    summary["sizes"] = []
    for n, (label, w, h) in enumerate(SIZES):
        job = wait(post({**env, "jobId": _ids("job", 10 + n), "nonce": f"n_live_size{n}", "op": "resize",
                         "node": {"kind": "format_set", "id": _ids("fset", 1)},
                         "input": {"image": {"sha256": sha, "url": blobs.public_url(f"in/{sha}"), "mime": "image/jpeg"},
                                   "aspect": {"w": w, "h": h}, "delivery": {"width": w, "height": h},
                                   "resize": {"method": "relayout", "masterSize": {"w": result["w"], "h": result["h"]},
                                              "previewMaxPx": 2048, "stack": stack}}}), 120)
        outs = job.get("outputs") or []
        if outs:
            key = blobs.key_for_url(outs[0]["url"]) or f"out/{outs[0]['sha256']}"
            (args.out / f"size-{n}-{w}x{h}.png").write_bytes(blobs.path(key).read_bytes())
        summary["sizes"].append({"size": label, "w": w, "h": h, "state": job["state"], "cost": job.get("cost"),
                                 "error": job.get("error")})
        print(f"{label}: {job['state']} {json.dumps(job.get('cost'))}")
    (args.out / "summary.json").write_text(json.dumps(summary, indent=1, ensure_ascii=False) + "\n")
    return 0 if all(s["state"] == "completed" for s in summary["sizes"]) else 1


if __name__ == "__main__":
    raise SystemExit(main())
