"""Try the size planner locally on one master picture (features/art-director.clan; owner, UAT 2026-12-06).

Runs the relay's real planner (sizeplan.SizePlanner, the bundled prompt, the Runway sheet's resize models and their
ratios with every maker on) on a master, one Claude call per channel chunk as the web sends them (in parallel), and
prints per size: method, model, the share the crop takes off, line and logo boxes, the product's place, the scene and
the plan in words, then the master's own words as read (masterCopy) and each call's time. It writes an HTML contact
sheet next to the output.

    cd production-tool/relay
    uv run python scripts/size_plan_try.py --master poster.png
    uv run python scripts/size_plan_try.py --master poster.png --formats uk-48-sheet iab-728x90 --chunk 2
    uv run python scripts/size_plan_try.py --master poster.png --formats campaign-launch --wire local

What costs money:
- Plans only (the default) make one Claude call per chunk: a few cents each at Opus 5.5 medium. --wire bedrock (the
  default) bills the napkin AWS account through the `napkin` profile (log in first: aws sso login --profile napkin), the
  relay's own wire; --wire local runs on your own Claude Code login through scripts/model-local. No picture is made.
  --planner fable runs Claude Fable 5.2 (list price $8 in, $40 out a million tokens, twice Opus 5.5's) on Bedrock's
  global route: the master may be processed outside the EU, and the napkin role needs Fable and the project allowed.
- --make also draws every planned redraw on Runway through the relay's own provider job path (Relay._resize_provider_job:
  the master as the only reference, the fixed wrapping round the planner's scene), crops it to the size and puts it in
  the contact sheet. That is paid image spend, refused unless --max-usd is given; a job that would pass the cap is
  skipped, never sent. The key comes from RUNWAY_API_KEY (or RUNWAYML_API_SECRET), else ~/.config/napkin/runway.key.

Options: --formats takes format ids, pack ids or plan ids from contracts/format-packs.json (a pack or plan's films are
left out); --planner opus|fable picks the planner as the Art Director does (sizeplan.planner_route: Opus 5.5 on the EU
route, or Fable 5.2 on the global route with the X-Amzn-Bedrock-ProjectIdentifier header Bedrock needs for it); --model
and --effort override the planner's; --chunk the sizes per call
(sizeplan.MAX_SIZES); --copy-line the set's own line (none by default, as a set made from a finished poster has none).
"""

from __future__ import annotations

import argparse
import base64
import html
import io
import json
import os
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from types import SimpleNamespace
from typing import Callable, Optional

RELAY = Path(__file__).resolve().parents[1]
for _p in (RELAY, RELAY / "scripts"):  # the relay's modules; runway_common for --make
    if str(_p) not in sys.path:
        sys.path.insert(0, str(_p))

import sizeplan  # noqa: E402
from contracts_dir import contracts_dir  # noqa: E402

REPO = RELAY.parents[1]
DEFAULT_FORMATS = ["meta-reels-9x16", "meta-feed-image-1x1", "uk-48-sheet", "uk-96-sheet", "uk-6-sheet",
                   "mag-a4-full-page", "iab-300x250", "iab-728x90", "iab-160x600"]
KEY_FILE = Path.home() / ".config" / "napkin" / "runway.key"
TIMEOUT_S = 180.0  # long enough to see how long a call really takes, past the Lambda's PLAN_S


def parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(description="Run the size planner on a master picture (plans only unless --make).")
    ap.add_argument("--master", required=True, type=Path, help="the master picture (png or jpg)")
    ap.add_argument("--formats", nargs="+", default=DEFAULT_FORMATS, help="format ids, or a pack or plan id")
    ap.add_argument("--planner", choices=sizeplan.PLANNERS, default="opus",
                    help=f"the planner, as a person picks it in the Art Director (opus: {sizeplan.PLAN_MODEL}; fable: "
                         f"{sizeplan.FABLE_MODEL} on the global route, with the Bedrock project header)")
    ap.add_argument("--model", default=None, help="the planner's model (default: the --planner's)")
    ap.add_argument("--effort", default=None, choices=sizeplan.EFFORTS, help="the planner's effort (default: the --planner's)")
    ap.add_argument("--chunk", type=int, default=sizeplan.MAX_SIZES, help="sizes per plan call")
    ap.add_argument("--max-tokens", type=int, default=sizeplan.PLAN_MAX_TOKENS)
    ap.add_argument("--copy-line", default=None, help="the set's own line (default: none)")
    ap.add_argument("--room-s", type=float, default=sizeplan.ROOM_S,
                    help="the request's room each plan call has (default: the 60 s Lambda's); more to see a slow call end")
    ap.add_argument("--stack", type=Path, default=None,
                    help="the master's layer stack: a wire stack JSON, or a delayer probe fixture (tests/fixtures/delayer/"
                         "probe-B.json); every size then offers relayout and redraw, as the web sends a layered master's")
    ap.add_argument("--wire", choices=("bedrock", "local"), default="bedrock")
    ap.add_argument("--out", type=Path, default=None, help="where the contact sheet and plan.json go")
    ap.add_argument("--serial", action="store_true", help="one call after another (default: in parallel, as the web)")
    ap.add_argument("--make", action="store_true", help="also draw each planned redraw on Runway (paid)")
    ap.add_argument("--max-usd", type=float, default=None, help="the spend cap for --make (required with it)")
    return ap


# ── the sizes, as the web sends them ─────────────────────────────────────────
def _packs() -> dict:
    return json.loads((contracts_dir() / "format-packs.json").read_text())


def resolve_formats(names: list[str]) -> list[dict]:
    """Format rows (with their pack id) for format ids, pack ids or plan ids, in order, each once; films left out."""
    data = _packs()
    rows = {f["id"]: {**f, "_pack": p["id"]} for p in data["packs"] for f in p["formats"]}
    packs = {p["id"]: p for p in data["packs"]}
    plans = {p["id"]: p for p in data["plans"]}
    out: list[dict] = []
    for name in names:
        if name in rows:
            got = [rows[name]]
        elif name in packs:
            got = [rows[f["id"]] for f in packs[name]["formats"]]
        elif name in plans:
            got = [rows[i["format_id"]] for i in plans[name]["items"] if i["format_id"] in rows]
        else:
            raise SystemExit(f"size_plan_try: {name!r} is not a format, pack or plan id in format-packs.json")
        out += [r for r in got if r["_pack"] != "film" and r not in out]
    if not out:
        raise SystemExit("size_plan_try: no still formats to plan")
    return out


def safe_of(row: dict) -> dict:
    """The safe area in 0-1 of the size (the web's rowFracs: % and px exact, mm against the format's own size)."""
    sa, d = row.get("safe_area"), row["delivery_px"]
    if not sa:
        return {"x": 0, "y": 0, "w": 1, "h": 1}
    dims = {"%": (100, 100), "px": (d["width"], d["height"]), "mm": (row.get("width"), row.get("height"))}.get(sa.get("unit"))
    if not dims or not dims[0] or not dims[1] or row.get("unit") != "mm" and sa.get("unit") == "mm":
        return {"x": 0, "y": 0, "w": 1, "h": 1}
    w, h = dims
    if sa["type"] == "insets":
        l, t, r, b = sa["left"] / w, sa["top"] / h, sa["right"] / w, sa["bottom"] / h
    else:
        l = r = max(0.0, (1 - sa["width"] / w) / 2)
        t = b = max(0.0, (1 - sa["height"] / h) / 2)
    return {"x": round(l, 4), "y": round(t, 4), "w": round(max(0.01, 1 - l - r), 4), "h": round(max(0.01, 1 - t - b), 4)}


def size_id(i: int) -> str:
    return f"size_01KTRY{i:020d}"


def plan_size(row: dict, i: int, layered: bool = False) -> dict:
    """One size as the planner reads it (web campaign/make.ts planSize): every new size is a redraw; with a layered
    master, re-laid or redrawn (the rule relayout)."""
    import re
    channel = row.get("channel") if row.get("channel") in ("social", "ooh", "print", "display") else "social"
    out = {"sizeId": size_id(i), "formatId": row["id"], "name": re.sub(r"\s+", " ", re.sub(r"\s*\([^)]*\)\s*", " ", row["name"])).strip(),
           "channel": channel, "delivery": {"width": row["delivery_px"]["width"], "height": row["delivery_px"]["height"]},
           "safe": safe_of(row), "methods": ["relayout", "regenerate"] if layered else ["regenerate"],
           "rule": "relayout" if layered else "regenerate"}
    if row.get("read_at"):
        out["readAt"] = row["read_at"]
    return out


def chunks(sizes: list[dict], n: int) -> list[list[dict]]:
    """By channel, at most n a chunk (web planSizes)."""
    by: dict[str, list[dict]] = {}
    for s in sizes:
        by.setdefault(s["channel"], []).append(s)
    return [g[i:i + n] for g in by.values() for i in range(0, len(g), n)]


def load_stack(path: Path) -> dict:
    """A wire stack ({w, h, layers: [{id, rank, kind, name, box, words, visible}]}) from its JSON, or from a delayer probe
    fixture (the probe's recorded task, normalised as the relay lands it)."""
    data = json.loads(path.read_text())
    if "layers" in data and "w" in data:
        return data
    from delayer import MockSplitter, normalise
    m = MockSplitter(data)
    st = m.status(m.submit({}))
    w, h = data["source"]["w"], data["source"]["h"]
    got = normalise(st.layers, [x.data for x in st.layers], w, h)
    return {"id": "stack_try", "w": w, "h": h, "layers": [
        {"id": f"layer_{i:02d}", "rank": f"a{i:02d}", "kind": x.kind, "name": x.name, "box": x.box,
         "visible": True, **({"words": x.words} if x.words else {})} for i, x in enumerate(got)]}


def master_info(path: Path) -> tuple[bytes, int, int]:
    from PIL import Image
    data = path.read_bytes()
    with Image.open(io.BytesIO(data)) as im:
        return data, im.width, im.height


# ── the wire ─────────────────────────────────────────────────────────────────
def make_port(wire: str, timeout: float = TIMEOUT_S):
    """The director's model port on the relay's wire: Bedrock through the napkin profile, or the local backend."""
    from director.model import ModelPort, build_wire
    if wire == "bedrock":
        os.environ.setdefault("AWS_PROFILE", "napkin")
        settings = SimpleNamespace(model_api="bedrock", model_bedrock_endpoint="runtime",
                                   model_region=os.environ.get("NAPKIN_MODEL_REGION") or "eu-west-1",
                                   model_base_url=None, model_api_key=None, model_extra_body=None)
    else:
        tool = REPO / "scripts" / "model-local"
        subprocess.run([str(tool), "start"], check=True)
        env = json.loads(subprocess.run([str(tool), "env", "--json"], check=True, capture_output=True, text=True).stdout)
        settings = SimpleNamespace(model_api="anthropic", model_bedrock_endpoint="runtime", model_region=None,
                                   model_base_url=env["NAPKIN_MODEL_BASE_URL"], model_api_key=env["NAPKIN_MODEL_API_KEY"],
                                   model_extra_body=None)
    return ModelPort(build_wire(settings), sizeplan.PLAN_MODEL, timeout=timeout)


def sheet_models() -> tuple[dict[str, list[str]], dict[str, list[str]]]:
    from eval.size_plan_eval import sheet_models as every_maker_on
    return every_maker_on()


# ── planning ─────────────────────────────────────────────────────────────────
def route_of(args) -> dict:
    """The planner call as the relay makes it for --planner (sizeplan.planner_route: the model, the effort and, for
    Fable, the Bedrock project header), with --model and --effort over it."""
    route = sizeplan.planner_route(args.planner)
    return {**route, "model": args.model or route["model"], "effort": args.effort or route["effort"]}


def plan_all(port, master: bytes, mw: int, mh: int, sizes: list[dict], args, clock: Callable[[], float] = time.monotonic) -> list[dict]:
    """One plan call per chunk; each run: {sizes, plan, seconds, latencyMs, usage, error?}."""
    models, ratios = sheet_models()
    route = route_of(args)
    planner = sizeplan.SizePlanner(port, model=route["model"], effort=route["effort"], max_tokens=args.max_tokens)
    copy = {"line": args.copy_line} if args.copy_line else None
    stack = load_stack(args.stack) if getattr(args, "stack", None) else None

    def one(i_chunk: tuple[int, list[dict]]) -> dict:
        i, chunk = i_chunk
        req = {"jobId": f"try-{i}", "input": {"image": {"url": "file://master"}, "resize": {
            "step": "plan", "masterSize": {"w": mw, "h": mh}, "sizes": chunk, **({"copy": copy} if copy else {}),
            **({"stack": stack} if stack else {})}}}
        t0 = clock()
        try:
            plan = planner.plan(req, lambda _url: master, models, ratios, route=route,
                                room_s=getattr(args, "room_s", None))
        except Exception as e:  # said, never hidden: the relay would fall back to the rules here
            return {"sizes": chunk, "plan": None, "seconds": round(clock() - t0, 1), "error": f"{type(e).__name__}: {str(e)[:300]}"}
        return {"sizes": chunk, "plan": plan, "seconds": round(clock() - t0, 1), "latencyMs": plan.get("_latencyMs"),
                "usage": plan.get("_usage")}
    work = list(enumerate(chunks(sizes, max(1, args.chunk))))
    if args.serial or len(work) == 1:
        return [one(w) for w in work]
    with ThreadPoolExecutor(max_workers=len(work)) as pool:
        return list(pool.map(one, work))


def offer(size: dict, model: str | None, ratios: dict[str, list[str]]) -> dict | None:
    return sizeplan.fit(ratios.get(model or "", []), size["delivery"]) if model else None


def _box(b: dict | None) -> str:
    return "-" if not b else f"x{b['x']:.2f} y{b['y']:.2f} w{b['w']:.2f} h{b['h']:.2f}"


def report(runs: list[dict], out: Callable[[str], None] = print) -> list[dict]:
    """Print each size's plan and each call's time; the rows the contact sheet shows."""
    _, ratios = sheet_models()
    rows = []
    for k, run in enumerate(runs):
        names = ", ".join(s["name"] for s in run["sizes"])
        if run.get("error"):
            out(f"call {k + 1} ({len(run['sizes'])} sizes: {names}): FAILED after {run['seconds']} s: {run['error']}")
            rows += [{"size": s, "plan": None, "error": run["error"]} for s in run["sizes"]]
            continue
        u = run.get("usage") or {}
        out(f"call {k + 1} ({len(run['sizes'])} sizes: {names}): {run['seconds']} s "
            f"(model {run.get('latencyMs')} ms, in {u.get('input_tokens')} out {u.get('output_tokens')} tokens)")
        plans = {p["sizeId"]: p for p in run["plan"]["sizes"]}
        mc = run["plan"].get("masterCopy")
        out(f"  masterCopy: {json.dumps(mc, ensure_ascii=False) if mc else 'none (not read as a finished design)'}")
        for s in run["sizes"]:
            p = plans.get(s["sizeId"]) or {}
            f = offer(s, p.get("model"), ratios)
            boxes = p.get("boxes") or {}
            prod = p.get("product")
            out(f"  {s['name']} {s['delivery']['width']}x{s['delivery']['height']}: {p.get('method')} on {p.get('model') or '-'}, "
                f"cropped {f['cropped'] if f else '-'} (draws {f['ratio'] if f else '-'})")
            out(f"    line {_box(boxes.get('line'))}  logo {_box(boxes.get('logo'))}  product "
                f"{prod['anchor'] + ' ' + str(prod['scale']) if prod else '-'}")
            out(f"    scene: {p.get('scene') or '-'}")
            out(f"    words: {p.get('words')}")
            rows.append({"size": s, "plan": p, "fit": f, "masterCopy": mc})
    return rows


# ── the contact sheet ────────────────────────────────────────────────────────
def _data_uri(data: bytes, mime: str) -> str:
    return f"data:{mime};base64,{base64.b64encode(data).decode()}"


def thumb(data: bytes, px: int = 640) -> str:
    from PIL import Image
    with Image.open(io.BytesIO(data)) as im:
        im = im.convert("RGB")
        im.thumbnail((px, px))
        buf = io.BytesIO()
        im.save(buf, format="JPEG", quality=85)
    return _data_uri(buf.getvalue(), "image/jpeg")


def _svg(row: dict, made: Optional[bytes]) -> str:
    s, p = row["size"], row.get("plan") or {}
    w, h = s["delivery"]["width"], s["delivery"]["height"]
    k = min(300 / w, 200 / h)
    W, H = round(w * k, 1), round(h * k, 1)
    parts = [f'<svg width="{W}" height="{H}" viewBox="0 0 {W} {H}" role="img" aria-label="{html.escape(s["name"])}">',
             f'<rect width="{W}" height="{H}" fill="var(--tile)"/>']
    if made:
        parts.append(f'<image href="{thumb(made, 600)}" width="{W}" height="{H}" preserveAspectRatio="xMidYMid slice"/>')
    sa = s.get("safe") or {}
    if sa:
        parts.append(f'<rect x="{sa["x"] * W}" y="{sa["y"] * H}" width="{sa["w"] * W}" height="{sa["h"] * H}" fill="none" '
                     f'stroke="var(--muted)" stroke-dasharray="4 3"/>')
    for name, colour in (("line", "var(--line)"), ("logo", "var(--logo)")):
        b = (p.get("boxes") or {}).get(name)
        if b:
            parts.append(f'<rect x="{b["x"] * W}" y="{b["y"] * H}" width="{b["w"] * W}" height="{b["h"] * H}" fill="{colour}" '
                         f'fill-opacity="0.25" stroke="{colour}"><title>{name}</title></rect>')
    prod = p.get("product")
    if prod:
        ax = {"left": 0.15, "right": 0.85}.get(prod["anchor"].split("-")[-1], 0.5)
        ay = {"top": 0.15, "bottom": 0.85}.get(prod["anchor"].split("-")[0], 0.5)
        parts.append(f'<circle cx="{ax * W}" cy="{ay * H}" r="{max(3, prod["scale"] * H / 2)}" fill="none" stroke="var(--prod)" '
                     f'stroke-width="2"><title>product</title></circle>')
    parts.append("</svg>")
    return "".join(parts)


def contact_sheet(master: bytes, rows: list[dict], runs: list[dict], args, made: dict[str, bytes] | None = None) -> str:
    made = made or {}
    e = html.escape
    mc = next((r.get("masterCopy") for r in rows if r.get("masterCopy")), None)
    calls = "".join(f"<tr><td>{i + 1}</td><td>{len(r['sizes'])}</td><td>{r['seconds']}</td>"
                    f"<td>{e(r.get('error') or 'ok')}</td></tr>" for i, r in enumerate(runs))
    cards = []
    for r in rows:
        s, p, f = r["size"], r.get("plan") or {}, r.get("fit")
        cards.append(
            f'<figure class="card">{_svg(r, made.get(s["sizeId"]))}<figcaption>'
            f'<b>{e(s["name"])}</b> <span class="dim">{s["delivery"]["width"]}x{s["delivery"]["height"]}</span><br>'
            f'{e(str(p.get("method") or "failed"))} on {e(str(p.get("model") or "-"))}, cropped {f["cropped"] if f else "-"}'
            f'<p>{e(p.get("words") or r.get("error") or "")}</p>'
            f'<p class="dim">Scene: {e(p.get("scene") or "-")}</p></figcaption></figure>')
    mc_html = ("<p>Not read as a finished design: no headline.</p>" if not mc else
               f"<p><b>Headline:</b> {e(mc['line'])}</p>"
               + "".join(f"<p class='dim'>{e(t)}</p>" for t in mc.get("support") or [])
               + (f"<p class='dim'>Legal: {e(mc['legal'])}</p>" if mc.get("legal") else ""))
    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Size plan try</title>
<style>
:root {{ --bg:#f6f5f2; --fg:#1d1d1b; --muted:#8a877f; --tile:#e4e1da; --line:#2b6cb0; --logo:#c05621; --prod:#2f855a; }}
@media (prefers-color-scheme: dark) {{ :root {{ --bg:#191917; --fg:#ecebe6; --muted:#8f8c84; --tile:#2a2926; }} }}
body {{ background:var(--bg); color:var(--fg); font:14px/1.45 system-ui, sans-serif; margin:24px 16px; }}
header {{ display:flex; gap:24px; flex-wrap:wrap; align-items:flex-start; }}
header img {{ max-width:320px; max-height:320px; }}
.grid {{ display:grid; grid-template-columns:repeat(auto-fill, minmax(320px, 1fr)); gap:20px; margin-top:24px; }}
.card {{ margin:0; }} .dim {{ color:var(--muted); }} table {{ border-collapse:collapse; }} td, th {{ padding:2px 10px; text-align:left; }}
</style></head><body>
<header><img src="{thumb(master)}" alt="The master">
<div><h1>Size plan try</h1>
<p class="dim">{e(args.model)} at {e(args.effort)}, {e(str(args.chunk))} sizes a call, wire {e(args.wire)}</p>
<h2>The master's own words</h2>{mc_html}
<h2>Calls</h2><table><tr><th>Call</th><th>Sizes</th><th>Seconds</th><th>Result</th></tr>{calls}</table></div></header>
<div class="grid">{''.join(cards)}</div>
</body></html>
"""


# ── --make: paid, through the relay's own provider job path ─────────────────
def runway_key(env: dict) -> str | None:
    key = env.get("RUNWAY_API_KEY") or env.get("RUNWAYML_API_SECRET")
    if key:
        return key.strip()
    return KEY_FILE.read_text().strip() if KEY_FILE.exists() else None


class _Blobs:
    """What _resize_provider_job reads and writes: the master, and the pictures it makes for the provider."""

    def __init__(self, master: bytes, assets):
        self.master, self.assets, self.kept = master, assets, {}

    def fetch(self, url: str) -> bytes:
        return self.master if url == "file://master" else self.kept[url]

    def put(self, key: str, data: bytes, mime: str) -> None:
        self.kept[f"file://{key}"] = data
        self.assets.upload(data, mime)

    def public_url(self, key: str) -> str:
        return f"file://{key}"


def make_sizes(master: bytes, mw: int, mh: int, rows: list[dict], max_usd: float, runner, assets,
               out: Callable[[str], None] = print) -> dict[str, bytes]:
    """Each planned redraw drawn once on Runway (no retry), within max_usd; the cropped picture per sizeId."""
    import formats
    from contracts_dir import pricing
    from providers import ProviderJob, load_sheet
    from providers.types import effective_sheet
    from runway_common import fetch_bytes, fit_image, timeout_for
    from service import Relay

    sent, mime = fit_image(master)
    ref = assets.upload(sent, mime)
    blobs = _Blobs(master, assets)
    stub = SimpleNamespace(blobs=blobs, _resize_ratio=Relay._resize_ratio, _scratch=Relay._scratch)
    stub._put_made = lambda key, data, m: Relay._put_made(stub, key, data, m)
    base = load_sheet("runway")
    made: dict[str, bytes] = {}
    for r in rows:
        s, p = r["size"], r.get("plan") or {}
        if p.get("method") != "regenerate" or not p.get("model"):
            continue
        sheet = effective_sheet(base, "resize", p["model"])
        d = s["delivery"]
        job = {"jobId": f"try-{s['sizeId']}", "_req": {"input": {
            "image": {"sha256": ref.sha256, "url": "file://master", "mime": ref.mime}, "aspect": {"w": d["width"], "h": d["height"]},
            "delivery": d, "resize": {"method": "regenerate", "masterSize": {"w": mw, "h": mh},
                                      **{k: p[k] for k in ("scene", "product") if p.get(k)}}}}}
        pjob, _ = Relay._resize_provider_job(stub, job, {}, "runway", sheet)
        est = pricing().op_usd(sheet, "resize", None, {"ratio": pjob.get("ratio")}) or 1.0
        rec = runner.run(s["name"], ProviderJob.from_director("resize", pjob), timeout_for(sheet, "resize"), est)
        out(f"  make {s['name']} on {p['model']} at {pjob.get('ratio')}: {rec['state']}"
            f"{' $' + format(rec['cost_usd'], '.2f') if rec.get('cost_usd') is not None else ''} {rec.get('reason') or ''}")
        if rec.get("state") == "completed" and rec.get("outputs"):
            data = fetch_bytes(rec["outputs"][0])
            plate, _png, _, _ = formats.finish(data, (d["width"], d["height"]), formats.preview_size(d, 1024))
            made[s["sizeId"]] = plate
        if runner.budget.spent >= max_usd:
            out(f"  the cap of ${max_usd:.2f} is reached: no more sizes are made")
            break
    return made


def default_runner(key: str, max_usd: float):
    from runway_common import Assets, Budget, Runner, Tap, default_factory
    assets, tap = Assets(), Tap()
    return Runner(default_factory(key, assets, tap), Budget(max_usd), tap=tap), assets


# ── main ─────────────────────────────────────────────────────────────────────
def main(argv: Optional[list[str]] = None, port_factory: Callable[[str], object] = make_port,
         out: Callable[[str], None] = print, env: Optional[dict] = None, runner_factory=default_runner) -> int:
    args = parser().parse_args(argv)
    env = os.environ if env is None else env
    if args.make and args.max_usd is None:
        out("size_plan_try: --make draws pictures on Runway, which is paid: give --max-usd too.")
        return 2
    if args.chunk < 1:
        out("size_plan_try: --chunk must be at least 1.")
        return 2
    route = route_of(args)
    args.model, args.effort = route["model"], route["effort"]
    master, mw, mh = master_info(args.master)
    sizes = [plan_size(row, i, bool(args.stack)) for i, row in enumerate(resolve_formats(args.formats))]
    out(f"Planning {len(sizes)} sizes of {args.master.name} ({mw}x{mh}) on {args.model} at {args.effort}, "
        f"{args.chunk} a call, wire {args.wire}{' (plans only, no pictures)' if not args.make else ''}.")
    runs = plan_all(port_factory(args.wire), master, mw, mh, sizes, args)
    rows = report(runs, out)
    times = [r["seconds"] for r in runs if not r.get("error")]
    if times:
        out(f"Calls: {len(runs)}, slowest {max(times)} s, mean {round(sum(times) / len(times), 1)} s "
            f"(the relay allows {sizeplan.PLAN_S:.0f} s a call).")
    made: dict[str, bytes] = {}
    if args.make:
        key = runway_key(env)
        if not key:
            out(f"size_plan_try: no Runway key (RUNWAY_API_KEY, or {KEY_FILE}); no picture made.")
            return 2
        runner, assets = runner_factory(key, args.max_usd)
        made = make_sizes(master, mw, mh, rows, args.max_usd, runner, assets, out)
    folder = args.out or Path(f"size-plan-try-{time.strftime('%Y%m%d-%H%M%S')}")
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "plan.json").write_text(json.dumps([{k: v for k, v in r.items() if k != "plan"} | {"plan": r.get("plan")}
                                                  for r in runs], indent=1, ensure_ascii=False, default=str) + "\n")
    (folder / "contact-sheet.html").write_text(contact_sheet(master, rows, runs, args, made))
    out(f"Contact sheet: {(folder / 'contact-sheet.html').resolve()}")
    return 0 if times else 1


if __name__ == "__main__":
    raise SystemExit(main())
