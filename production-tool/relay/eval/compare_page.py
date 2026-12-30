"""The comparison as one page: the scores, then every task with each model's answer side by side (eval/compare.py)."""

from __future__ import annotations

import json
from html import escape
from pathlib import Path

CSS = """
:root{color-scheme:light dark;--bg:light-dark(#fff,#101418);--ink:light-dark(#101418,#f2f4f6);--soft:light-dark(#5b6670,#a3adb7);
--line:light-dark(#d9dee3,#2c343c);--key:#ffd84a;--bad:light-dark(#b3261e,#ff9d94)}
:root[data-theme=light]{color-scheme:light}:root[data-theme=dark]{color-scheme:dark}
*{box-sizing:border-box;min-width:0}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 system-ui,sans-serif;overflow-x:clip}
main{max-width:1240px;margin:auto;padding:32px 16px 64px}
h1{font-size:clamp(30px,5vw,46px);line-height:1.08;margin:0 0 8px}h2{font-size:26px;margin:48px 0 8px}h3{margin:0;font-size:18px}
p{max-width:70ch;margin:6px 0}.soft{color:var(--soft)}.bad{color:var(--bad);font-weight:600}
.arm{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:2px 16px;padding:14px 0;border-top:1px solid var(--line)}
.arm b{font-size:20px}.bar{grid-column:1/-1;height:14px;background:var(--line)}.bar i{display:block;height:100%;background:var(--key)}
.arm .soft{grid-column:1/-1;font-size:15px}
.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:15px}th,td{text-align:start;padding:8px 14px 8px 0;border-top:1px solid var(--line)}
section{border-top:2px solid var(--ink);padding:18px 0;margin-top:28px}
.side{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,270px),1fr));gap:20px;margin-top:14px}
article h4{margin:0 0 4px;font-size:15px}article p{white-space:pre-wrap;overflow-wrap:anywhere;font-size:15px}
"""


def asked(case: dict) -> str:
    """The task in a line or two: the person's words, the script or the shot; else what the case is about."""
    inp = case.get("input") or {}
    if case.get("job"):
        return f"{case['tool'].capitalize()}: {case['job'].replace('_', ' ')}"
    said = [inp.get("text") or inp.get("note"), inp.get("script"), (inp.get("shot") or {}).get("action"), case.get("about")]
    return next((s for s in said if isinstance(s, str) and s.strip()), None) or case.get("why") or case["id"]


LONGEST = 6000   # characters of one answer on the page; runs.jsonl holds it whole


def _cut(text: str) -> str:
    return text if len(text) <= LONGEST else f"{text[:LONGEST]}\n[{len(text) - LONGEST} more characters in runs.jsonl]"


def said(reply: str | None) -> str:
    """The part of an answer a person reads: the words for the model or the shots, then the reason given."""
    try:
        d = json.loads(reply or "")
    except ValueError:
        return _cut(reply or "No answer.")
    if not isinstance(d, dict):
        return _cut(reply)
    job = d.get("providerJob") or d.get("frameEdit") or {}
    parts = []
    if isinstance(job, dict) and job.get("prompt"):
        parts.append(job["prompt"])
    shots = d.get("shots") if isinstance(d.get("shots"), list) else []
    for n, s in enumerate(shots, 1):
        if not isinstance(s, dict) or not isinstance(s.get("camera") or {}, dict):
            return _cut(json.dumps(d, indent=1, ensure_ascii=False))   # another job's shots, not Dex's: shown whole
        parts.append(f"Shot {n}, {s.get('duration_s', '?')} s, {(s.get('camera') or {}).get('size', '')}: {s.get('action', '')}")
    if d.get("question"):
        parts.append("Asks: " + (d["question"] if isinstance(d["question"], str) else json.dumps(d["question"], ensure_ascii=False)))
    if not parts:
        return _cut(json.dumps(d, indent=1, ensure_ascii=False))
    return "\n\n".join(parts + ([f"Why: {d['rationale']}"] if d.get("rationale") else []))


def _mark(e: dict) -> float:
    """The arm's headline: the share the judge would use, or the share that passed the rule checks when nothing is judged."""
    return e.get("usable", e["right"])


def _arm(e: dict) -> str:
    if "right" not in e:
        return f"<div class=arm><b>{escape(e['arm'])}</b><span>no answer scored</span></div>"
    d = e.get("against")
    held = f"{d['points']:+.0f} points against the first ({d['low']:+.0f} to {d['high']:+.0f}): {d['said']}" if d else "The others are compared with this one"
    usd = "no price" if e["usd_per_100"] is None else f"${e['usd_per_100']:.2f} per 100 answers"
    lost = f" {e['unscored']} not scored." if e["unscored"] else ""
    rules = f"{e['right']:.0f}% passed the rule checks, " if "usable" in e else ""
    return (f"<div class=arm><b>{escape(e['arm'])}</b><b>{_mark(e):.0f}%</b><div class=bar><i style='width:{_mark(e):.0f}%'></i></div>"
            f"<span class=soft>{rules}{usd}, {e['secs']:.0f} s typical, {e['answers']} answers.{lost} {escape(held)}.</span></div>")


def _tools(tools: dict[str, list[dict]], names: list[str]) -> str:
    head = "".join(f"<th>{escape(n)}</th>" for n in names)
    body = ""
    for tool, entries in tools.items():
        cells = ""
        for e in entries:
            d = {"verdict": e["against"]["said"]} if e.get("against") else None
            cells += "<td>-</td>" if "right" not in e else \
                f"<td>{_mark(e):.0f}%{f'<br><span class=soft>{escape(d['verdict'])}</span>' if d else ''}</td>"
        body += f"<tr><td>{escape(tool)}</td>{cells}</tr>"
    return f"<div class=scroll><table><thead><tr><th>Tool</th>{head}</tr></thead><tbody>{body}</tbody></table></div>"


def _answer(r: dict, verdict: dict | None) -> str:
    bad = [k for k, v in r.get("checks", {}).items() if not v]
    mark = f"<span class=bad>Not scored: {escape(str(r['unscored']))}</span>" if "unscored" in r else \
        f"<span class=bad>Missed: {escape(', '.join(bad))}</span>" if bad else "<span class=soft>Passed every check</span>"
    judged = ""
    if verdict:
        flaws = [w for w, on in (("does not follow the task", not verdict["follows"]), ("makes something up", verdict["made_up"]),
                                 ("not usable as it is", not verdict["usable"])) if on]
        judged = (f"<br><span class={'bad' if flaws else 'soft'}>Judge: place {verdict['place']}"
                  f"{', ' + ', '.join(flaws) if flaws else ''}. {escape(verdict['why'])}</span>")
    reply = r["calls"][-1].get("reply") if r["calls"] else None
    again = f" (try {r['rep']})" if r["rep"] > 1 else ""
    return f"<article><h4>{escape(r['arm'])}{again}</h4>{mark}{judged}<p>{escape(said(reply))}</p></article>"


def write(out: Path, suites: dict | None = None) -> Path:
    """`suites`: name -> Suite, for each task's title; the ones on this machine when unset."""
    from eval import compare
    rows, names, judged = compare.read(out), compare.order(out), compare.verdicts(out)
    if suites is None:
        known = compare.suites()
        suites = {n: known[n]() for n in {r["suite"] for r in rows} & known.keys()}
    entries, tools = compare.summary(rows, names, judged), compare.by_tool(rows, names, judged)
    about = {(n, c["id"]): c for n, s in suites.items() for c in s.cases}
    tasks: dict[tuple, list[dict]] = {}
    for r in rows:
        tasks.setdefault((r["suite"], r["case"]), []).append(r)

    def trouble(t) -> int:
        """Misses and flaws on a task: the ones with most come first, they are the ones worth reading."""
        seen = [v for (s, c, _), j in judged.items() if (s, c) == t for v in j["arms"].values()]
        return sum(not all(r.get("checks", {}).values()) for r in tasks[t]) + sum(not compare.usable(v) for v in seen) \
            + (len({v["place"] for v in seen}) > 1)

    blocks = []
    for t in sorted(tasks, key=lambda t: (-trouble(t), t)):
        rs = sorted(tasks[t], key=lambda r: (names.index(r["arm"]), r["rep"]))
        blocks.append(f"<section><h3>{escape(asked(about.get(t) or {'id': t[1]}))}</h3><p class=soft>{escape(t[0])}, {escape(rs[0]['group'])}: {escape(t[1])}</p>"
                      f"<div class=side>{''.join(_answer(r, judged.get((t[0], t[1], r['rep']), {}).get('arms', {}).get(r['arm'])) for r in rs)}</div></section>")
    bar = "The bar is the share of answers a blind judge would use as they are." if judged else "The bar is the share of answers that passed every rule check."
    note = "The judge is another model. Trust it only as far as its picks match your own." if judged else \
        "The checks catch broken rules, not taste: read the answers below for that."
    page = f"""<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Model comparison</title>
<meta name="claude:search" content="Claude models compared on the same made-up tasks from every Napkin OS tool: usable answers, rule checks, cost, time, and each task's answers side by side.">
<meta name="viewport" content="width=device-width">
<style>{CSS}</style></head><body><main>
<h1>How each model did</h1>
<p>{len(tasks)} made-up tasks, run {escape(out.resolve().name)}. {bar}</p>
<p class=soft>{note} Costs are list prices.</p>
{''.join(map(_arm, entries))}
<h2>By tool</h2><p class=soft>Each tool against the first model, on its own tasks.</p>{_tools(tools, names)}
<h2>The answers, side by side</h2><p class=soft>Tasks with a miss or a disagreement come first.</p>
{''.join(blocks)}
</main></body></html>
"""
    p = out / "index.html"
    p.write_text(page)
    return p
