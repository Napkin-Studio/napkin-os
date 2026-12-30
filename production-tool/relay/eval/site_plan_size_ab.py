"""How large must the site drawing go? A small paid A/B (features/producer-whole-brief.clan part 3, owner 2026-12-30).

The relay sends the drawing under a Set's plan at setplan.SITE_PLAN_PX (1,536 px since #588; the other pictures go at 768).
This runs the relay's real planner (setplan.SetPlanner, the bundled prompt and the kit) on two MADE-UP drawings that this
script draws itself, never client material, at four sizes, and measures in code how well each answer places the drawing's
known features and reads its labels:

  arms     SITE_PLAN_PX 512, 768, 1024 and 1536 (set here, for this process only: the relay's constant is not changed)
  drawings open: a 120 x 80 m yard with its fence, two gates, a shed, a no-build area, a fire lane, water and power
                 points, 12 labels in three text heights and 3 printed dimensions;
           dense: the same yard with 30 numbered 3 x 3 m plots (S01-S30) in 9 px text
  calls    one set_plan `site` step each ("Lay the site out from the drawing"), on the step's own model and effort
           (Opus 5.5 at medium, as in production), the drawing laid under the plan calibrated (sitePlan, yaw 0)
  count    4 arms x 2 drawings x 5 repeats = 40 calls, in rounds (every arm and drawing once a round), so a run cut short
           still compares the arms evenly
  cap      it stops before a call that could take the spend past --cap (default and most $6.00), whatever is left

Measured per call, against the drawing's truth: the fence's corner error (m), the centre error of each gate, the shed and
the no-build area (m), their size error (%), the fire lane's width; the labels read (each label's text in an added item's
name, label, note or id, or in the words), by text height; the printed dimensions taken (within 5%); the plots counted and
placed (the dense drawing); the billed tokens; the seconds. The rule, fixed before the run (the feature's test_plan):

  take the smallest size whose median centre error is within 1 m or 1.5 times the 1,536 arm's (the larger), which reads
  at least 90% of the 16 px labels and all 28 px labels, takes at least 90% of the printed dimensions, and reads no more
  than 10 points fewer 9 px labels than 1,536; else keep 1,536.

How to run (paid; on the owner's say; the napkin AWS account through the `napkin` profile, Bedrock's EU route):

    aws sso login --profile napkin
    cd production-tool/relay
    uv run python -m eval.site_plan_size_ab --out /tmp/site-plan-ab.json --drawings /tmp/site-plan-ab

  --dry-run          no model, no cost: the passthrough planner answers (checks the script end to end)
  --repeats N        fewer repeats (default 5)
  --cap USD          a lower cap (at most 6.00)
  --wire local       your own Claude Code login through scripts/model-local instead of Bedrock

It prints each call as it lands, then a table per arm and the size the rule picks. Its outcome is one constant,
setplan.SITE_PLAN_PX, and the numbers go into the feature record.
"""

from __future__ import annotations

import argparse
import io
import json
import math
import re
import statistics
import sys
import time
from dataclasses import dataclass, field
from pathlib import Path

HERE = Path(__file__).resolve().parent
RELAY = HERE.parent
if str(RELAY) not in sys.path:
    sys.path.insert(0, str(RELAY))

import agent_cost  # noqa: E402
import setplan  # noqa: E402

ARMS = (512, 768, 1024, 1536)
DRAWINGS = ("open", "dense")
REPEATS = 5
CAP_USD = 6.00
FIRST_GUESS_USD = 0.15  # what a call is taken to cost until one has been billed (the design's estimate: 0.07 to 0.12)
WORDS = "Lay the site out from the drawing."

# ── the made-up yard (metres; x east, z south, the site's middle at 0, 0, as setplan.site_plan_for reads a picture) ──
PX_A_M = 20                        # 20 px a metre
SITE_W, SITE_D = 140.0, 100.0      # the picture's ground: the yard and a 10 m margin
YARD = (-60.0, -40.0, 60.0, 40.0)  # x0, z0, x1, z1: 120 x 80 m
GATE_A = {"at": (-30.0, 40.0), "width": 4.0}   # the south edge, 30 m from the west corner
GATE_B = {"at": (60.0, 20.0), "width": 4.0}    # the east edge, 60 m from the north corner
SHED = {"at": (25.0, -5.0), "w": 18.0, "d": 12.0}
NO_BUILD = {"at": (-35.0, 0.0), "w": 15.0, "d": 10.0}
FIRE_LANE = 6.0                                 # along the north edge, inside the fence
POINTS = {"W1": (-50.0, 30.0), "W2": (40.0, 30.0), "P1": (0.0, 10.0)}
SMALL = {"SKIP BAY": (50.0, -30.0), "TAP": (-50.0, -25.0), "BIN STORE": (10.0, 32.0), "LIGHT MAST": (-10.0, -20.0)}
LABELS = {28: ["GATE A", "GATE B", "SHED", "FIRE LANE"], 16: ["NO BUILD", "W1", "W2", "P1"], 9: list(SMALL)}
DIMENSIONS = ("6.0 m", "18.0 x 12.0", "4.0 m")
PLOTS = {f"S{i + 1:02d}": (-16.0 + 4 * (i % 6), 14.0 + 4 * (i // 6)) for i in range(30)}  # 6 x 5, 3 x 3 m each


def _px(x: float, z: float) -> tuple[float, float]:
    return ((x + SITE_W / 2) * PX_A_M, (z + SITE_D / 2) * PX_A_M)


def _font(size: int):
    from PIL import ImageFont
    return ImageFont.truetype(str(RELAY / "fonts" / "Archivo-Regular.ttf"), size)


def drawing(kind: str) -> bytes:
    """The drawing as a PNG: 2,800 x 2,000 px, black on white, as a site plan is drawn."""
    from PIL import Image, ImageDraw

    im = Image.new("RGB", (int(SITE_W * PX_A_M), int(SITE_D * PX_A_M)), "white")
    g = ImageDraw.Draw(im)
    x0, z0, x1, z1 = YARD
    g.rectangle([*_px(x0, z0), *_px(x1, z1)], outline="black", width=6)  # the fence
    for gate in (GATE_A, GATE_B):  # a gate: the fence broken, its leaves drawn
        (gx, gz), half = gate["at"], gate["width"] / 2
        a, b = ((gx - half, gz), (gx + half, gz)) if gz in (z0, z1) else ((gx, gz - half), (gx, gz + half))
        g.line([*_px(*a), *_px(*b)], fill="white", width=10)
        for p in (a, b):
            g.ellipse([_px(*p)[0] - 8, _px(*p)[1] - 8, _px(*p)[0] + 8, _px(*p)[1] + 8], fill="black")
    lane = [*_px(x0, z0 + FIRE_LANE), *_px(x1, z0 + FIRE_LANE)]
    for i in range(0, int(lane[2] - lane[0]), 60):  # the fire lane's inner edge, dashed
        g.line([lane[0] + i, lane[1], lane[0] + i + 36, lane[1]], fill="black", width=3)
    sx, sz = SHED["at"]
    g.rectangle([*_px(sx - SHED["w"] / 2, sz - SHED["d"] / 2), *_px(sx + SHED["w"] / 2, sz + SHED["d"] / 2)], outline="black", width=5)
    nx, nz = NO_BUILD["at"]
    nb = [int(v) for v in (*_px(nx - NO_BUILD["w"] / 2, nz - NO_BUILD["d"] / 2), *_px(nx + NO_BUILD["w"] / 2, nz + NO_BUILD["d"] / 2))]
    hatch = Image.new("L", (nb[2] - nb[0], nb[3] - nb[1]), 255)  # hatched, drawn apart and laid in so no line leaves it
    hg = ImageDraw.Draw(hatch)
    for i in range(-hatch.height, hatch.width, 24):
        hg.line([i, hatch.height, i + hatch.height, 0], fill=0, width=2)
    im.paste((0, 0, 0), (nb[0], nb[1]), hatch.point(lambda v: 255 - v))
    g.rectangle(nb, outline="black", width=4)
    for p in [*POINTS.values(), *SMALL.values()]:
        cx, cz = _px(*p)
        g.ellipse([cx - 20, cz - 20, cx + 20, cz + 20], outline="black", width=4)

    def text(words: str, at: tuple[float, float], size: int, dx: float = 28, dz: float = -10):
        x, z = _px(*at)
        box = g.textbbox((x + dx, z + dz), words, font=_font(size))
        g.rectangle([box[0] - 4, box[1] - 3, box[2] + 4, box[3] + 3], fill="white")  # a label sits on white, as drawn
        g.text((x + dx, z + dz), words, fill="black", font=_font(size))

    text("GATE A", GATE_A["at"], 28, -50, -60)
    text("GATE B", GATE_B["at"], 28, -170, -20)
    text("SHED", SHED["at"], 28, -40, -20)
    text("FIRE LANE", (-20.0, -38.0), 28, 0, -16)
    text("NO BUILD", NO_BUILD["at"], 16, -40, -8)
    for name, p in POINTS.items():
        text(name, p, 16)
    for name, p in SMALL.items():
        text(name, p, 9)
    text("6.0 m", (-58.0, -37.0), 16, 0, -8)
    text("18.0 x 12.0", (SHED["at"][0], SHED["at"][1] + 3), 16, -50, 0)
    text("4.0 m", (GATE_A["at"][0], GATE_A["at"][1] + 2), 16, -24, 0)
    # the north arrow and the scale bar, 0-20 m
    g.polygon([(200, 60), (180, 140), (220, 140)], fill="black")
    g.text((188, 150), "N", fill="black", font=_font(28))
    g.line([200, 1900, 200 + 20 * PX_A_M, 1900], fill="black", width=6)
    for m in (0, 10, 20):
        g.line([200 + m * PX_A_M, 1885, 200 + m * PX_A_M, 1915], fill="black", width=4)
        g.text((190 + m * PX_A_M, 1925), f"{m}", fill="black", font=_font(16))
    g.text((200 + 20 * PX_A_M + 20, 1888), "m", fill="black", font=_font(16))
    if kind == "dense":
        for name, (px_, pz) in PLOTS.items():
            g.rectangle([*_px(px_ - 1.5, pz - 1.5), *_px(px_ + 1.5, pz + 1.5)], outline="black", width=2)
            text(name, (px_ - 1.2, pz - 0.3), 9, 0, 0)
    buf = io.BytesIO()
    im.save(buf, "PNG")
    return buf.getvalue()


def request(kind: str, url: str) -> dict:
    """One site step, as the browser sends it with the drawing laid under the plan, calibrated."""
    w, h = int(SITE_W * PX_A_M), int(SITE_D * PX_A_M)
    return {"jobId": f"ab-{kind}", "input": {"setPlan": {
        "step": "site", "base_version": 0, "words": WORDS,
        "plan": {"site": {"w": SITE_W, "d": SITE_D}, "items": {}},
        "refs": [{"role": "site_map", "name": "Yard site plan", "asset": {"sha256": "sha256:" + "0" * 64, "url": url, "mime": "image/png"},
                  "sitePlan": {"mPerPx": 1 / PX_A_M, "px": [w, h], "at": [0, 0], "yaw": 0, "calibrated": True}}]}}}


# ── scoring ─────────────────────────────────────────────────────────────────────────────────────────────────────────
def _dist(a, b) -> float:
    return math.hypot(a[0] - b[0], a[1] - b[1])


def _centre(it: dict) -> tuple[float, float] | None:
    z = it.get("zone") if isinstance(it.get("zone"), dict) else it
    if isinstance(z.get("at"), list) and len(z["at"]) == 2:
        return (float(z["at"][0]), float(z["at"][1]))
    pts = z.get("poly") or it.get("points")
    if isinstance(pts, list) and pts:
        return (statistics.fmean(p[0] for p in pts), statistics.fmean(p[1] for p in pts))
    return None


def _size(it: dict) -> tuple[float, float] | None:
    z = it.get("zone") if isinstance(it.get("zone"), dict) else it
    if isinstance(z.get("w"), (int, float)) and isinstance(z.get("d"), (int, float)):
        return (float(z["w"]), float(z["d"]))
    pts = z.get("poly")
    if isinstance(pts, list) and len(pts) >= 3:
        xs, zs = [p[0] for p in pts], [p[1] for p in pts]
        return (max(xs) - min(xs), max(zs) - min(zs))
    return None


def _size_error(got: tuple[float, float] | None, w: float, d: float) -> float | None:
    if not got:
        return None
    a = (abs(got[0] - w) / w + abs(got[1] - d) / d) / 2
    b = (abs(got[0] - d) / d + abs(got[1] - w) / w) / 2  # turned a quarter
    return round(100 * min(a, b), 1)


def _text(it: dict) -> str:
    return " ".join(str(it.get(k) or "") for k in ("id", "name", "label", "title", "note"))


MISSED = 99.0  # a feature not placed at all counts this far off


def score(kind: str, answer: dict) -> dict:
    """One answer against the drawing's truth."""
    adds = (answer.get("proposal") or {}).get("add") or []
    words = answer.get("words") or ""
    out: dict = {}
    fences = [a for a in adds if a.get("kind") == "fence" and isinstance(a.get("points"), list)]
    fpts = [tuple(p) for f in fences for p in f["points"]]
    x0, z0, x1, z1 = YARD
    out["fence_corner_m"] = round(statistics.fmean(min((_dist(c, p) for p in fpts), default=MISSED) for c in [(x0, z0), (x1, z0), (x1, z1), (x0, z1)]), 2)

    def nearest(cands, truth):
        best = min(((_dist(c, truth), it) for it, c in cands if c), default=(MISSED, None), key=lambda t: t[0])
        return best

    gaps = [({"width": g.get("width")}, tuple(g["at"])) for f in fences for g in f.get("gaps") or []
            if isinstance(g, dict) and isinstance(g.get("at"), list)]
    gates = gaps + [(a, _centre(a)) for a in adds if "gate" in _text(a).lower()]
    centre = {}
    for name, gate in (("gate_a", GATE_A), ("gate_b", GATE_B)):
        err, it = nearest(gates, gate["at"])
        centre[name] = err
        out[f"{name}_width_m"] = (it or {}).get("width")
    shed_err, shed = nearest([(a, _centre(a)) for a in adds if a.get("kind") == "existing"], SHED["at"])
    nb_err, nb = nearest([(a, _centre(a)) for a in adds if a.get("kind") in ("keep_out", "area")], NO_BUILD["at"])
    centre["shed"], centre["no_build"] = shed_err, nb_err
    out["centre_m"] = {k: round(v, 2) for k, v in centre.items()}
    out["median_centre_m"] = round(statistics.median(centre.values()), 2)
    out["shed_size_pct"] = _size_error(_size(shed) if shed else None, SHED["w"], SHED["d"])
    out["no_build_size_pct"] = _size_error(_size(nb) if nb else None, NO_BUILD["w"], NO_BUILD["d"])
    lanes = [a for a in adds if "fire" in _text(a).lower()]
    lane_w = None
    for a in lanes:
        if isinstance(a.get("width"), (int, float)):
            lane_w = float(a["width"])
        elif _size(a):
            lane_w = min(_size(a))
    out["fire_lane_m"] = lane_w
    said = (json.dumps([_text(a) for a in adds]) + " " + words).lower()
    out["labels"] = {str(h): sum(1 for w in ws if w.lower() in said) / len(ws) for h, ws in LABELS.items()}
    taken = 0
    taken += bool(out["shed_size_pct"] is not None and out["shed_size_pct"] <= 5)
    taken += bool(lane_w is not None and abs(lane_w - FIRE_LANE) / FIRE_LANE <= 0.05)
    ga = out.get("gate_a_width_m")
    taken += bool(isinstance(ga, (int, float)) and abs(ga - GATE_A["width"]) / GATE_A["width"] <= 0.05)
    out["dimensions"] = taken / len(DIMENSIONS)
    if kind == "dense":
        named = {m.group(0).upper(): a for a in adds for m in re.finditer(r"\bS\d\d\b", _text(a), re.I)}
        out["plots_counted"] = len(set(named) & set(PLOTS))
        out["plots_placed"] = sum(1 for k, a in named.items() if k in PLOTS and (c := _centre(a)) and _dist(c, PLOTS[k]) <= 1.5)
    return out


# ── the run ─────────────────────────────────────────────────────────────────────────────────────────────────────────
@dataclass
class Run:
    cap: float = CAP_USD
    spent: float = 0.0
    dearest: float = 0.0
    calls: list = field(default_factory=list)

    def room_for_one(self) -> bool:
        return round(self.spent + (self.dearest or FIRST_GUESS_USD), 6) <= self.cap


def plan_order(repeats: int) -> list[tuple[int, str, int]]:
    """Every arm and drawing once a round, the rounds one after another."""
    return [(px, kind, r) for r in range(repeats) for kind in DRAWINGS for px in ARMS]


def run(planner, repeats: int = REPEATS, cap: float = CAP_USD, clock=time.monotonic, say=print, drawings_dir: Path | None = None) -> Run:
    if not 0 < cap <= CAP_USD:
        raise SystemExit(f"--cap must be more than 0 and at most {CAP_USD:.2f}")
    pngs = {k: drawing(k) for k in DRAWINGS}
    if drawings_dir:
        drawings_dir.mkdir(parents=True, exist_ok=True)
        for k, b in pngs.items():
            (drawings_dir / f"{k}.png").write_bytes(b)
    state = Run(cap=cap)
    fetch = lambda url: pngs[url.rsplit("/", 1)[-1].split(".")[0]]  # noqa: E731
    keep = setplan.SITE_PLAN_PX
    try:
        for px, kind, rep in plan_order(repeats):
            if not state.room_for_one():
                say(f"stopped at ${state.spent:.2f}: the next call could pass the ${state.cap:.2f} cap")
                break
            setplan.SITE_PLAN_PX = px  # this process only
            req = request(kind, f"https://ab.invalid/{kind}.png")
            t0 = clock()
            try:
                out = planner.plan(req, fetch=fetch, room_s=170.0)
            except Exception as e:  # a failed call is billed all the same
                usage = getattr(e, "usage", None) or {}
                usd = agent_cost.usd(usage, getattr(e, "model", None) or setplan.PLAN_MODEL)
                state.spent = round(state.spent + usd, 6)
                state.dearest = max(state.dearest, usd)
                state.calls.append({"px": px, "drawing": kind, "repeat": rep, "error": str(e)[:200], "usd": usd, "usage": usage})
                say(f"{px:>5} {kind:<5} #{rep + 1}: failed ({str(e)[:80]}), ${usd:.4f}")
                continue
            secs = clock() - t0
            usd = agent_cost.usd(out.get("_usage"), out.get("_model"))
            state.spent = round(state.spent + usd, 6)
            state.dearest = max(state.dearest, usd)
            s = score(kind, out)
            state.calls.append({"px": px, "drawing": kind, "repeat": rep, "secs": round(secs, 1), "usd": usd, "usage": out.get("_usage"), "score": s})
            plots = f", plots {s['plots_placed']}/30" if kind == "dense" else ""
            say(f"{px:>5} {kind:<5} #{rep + 1}: median centre {s['median_centre_m']} m, labels 28/16/9 "
                f"{s['labels']['28']:.0%}/{s['labels']['16']:.0%}/{s['labels']['9']:.0%}, dims {s['dimensions']:.0%}"
                f"{plots}, {secs:.0f} s, ${usd:.4f} (${state.spent:.2f} in all)")
    finally:
        setplan.SITE_PLAN_PX = keep
    return state


def arms(state: Run) -> dict:
    """Per arm, over both drawings and every repeat that answered."""
    out = {}
    for px in ARMS:
        got = [c["score"] for c in state.calls if c["px"] == px and "score" in c]
        if not got:
            continue
        dense = [s for s in got if "plots_placed" in s]
        out[px] = {"calls": len(got), "median_centre_m": round(statistics.median(s["median_centre_m"] for s in got), 2),
                   **{f"labels_{h}": round(statistics.fmean(s["labels"][h] for s in got), 3) for h in ("28", "16", "9")},
                   "dimensions": round(statistics.fmean(s["dimensions"] for s in got), 3),
                   **({"plots_placed": round(statistics.fmean(s["plots_placed"] for s in dense), 1)} if dense else {}),
                   "usd": round(sum(c["usd"] for c in state.calls if c["px"] == px), 4)}
    return out


def pick(table: dict) -> int:
    """The rule, fixed before the run (module docstring)."""
    top = table.get(1536)
    if not top:
        return 1536
    within = max(1.0, 1.5 * top["median_centre_m"])
    for px in ARMS:
        a = table.get(px)
        if a and (a["median_centre_m"] <= within and a["labels_16"] >= 0.9 and a["labels_28"] >= 1.0
                  and a["dimensions"] >= 0.9 and a["labels_9"] >= top["labels_9"] - 0.10):
            return px
    return 1536


def parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(description="The site drawing's size A/B (paid: on the owner's say).")
    ap.add_argument("--repeats", type=int, default=REPEATS)
    ap.add_argument("--cap", type=float, default=CAP_USD, help=f"stop before passing this many dollars (at most {CAP_USD:.2f})")
    ap.add_argument("--wire", choices=("bedrock", "local"), default="bedrock")
    ap.add_argument("--dry-run", action="store_true", help="no model and no cost: the passthrough planner answers")
    ap.add_argument("--out", type=Path, default=None, help="write every call and the table here as JSON")
    ap.add_argument("--drawings", type=Path, default=None, help="save the two made-up drawings here to look at")
    return ap


def main(argv=None, planner=None) -> dict:
    args = parser().parse_args(argv)
    if planner is None:
        if args.dry_run:
            planner = setplan.PassthroughPlanner()
        else:
            from scripts.set_plan_try import make_port
            planner = setplan.SetPlanner(make_port(args.wire, timeout=180.0))
    state = run(planner, args.repeats, args.cap, drawings_dir=args.drawings)
    table = arms(state)
    print(f"\n{'px':>5} {'calls':>5} {'centre m':>8} {'28 px':>6} {'16 px':>6} {'9 px':>6} {'dims':>5} {'plots':>5} {'$':>7}")
    for px, a in table.items():
        print(f"{px:>5} {a['calls']:>5} {a['median_centre_m']:>8} {a['labels_28']:>6.0%} {a['labels_16']:>6.0%} {a['labels_9']:>6.0%} "
              f"{a['dimensions']:>5.0%} {a.get('plots_placed', '-'):>5} {a['usd']:>7.4f}")
    chosen = pick(table)
    print(f"\n{len(state.calls)} calls, ${state.spent:.2f} in all. The rule picks SITE_PLAN_PX = {chosen}"
          f"{' (as now)' if chosen == 1536 else ''}.")
    result = {"calls": state.calls, "arms": {str(k): v for k, v in table.items()}, "spent": round(state.spent, 4), "picks": chosen}
    if args.out:
        args.out.write_text(json.dumps(result, indent=1) + "\n")
    return result


if __name__ == "__main__":
    main()
