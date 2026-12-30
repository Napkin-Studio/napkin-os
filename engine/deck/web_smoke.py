"""A replay build through a running deck server (the deck-image CI job, deck-cloud).

    python -m deck.web_smoke [http://127.0.0.1:8793] [--expect web|full]

Run inside the image, which holds the Fernley recording: the server was started with NAPKIN_DECK_REPLAY on its stages. It walks the
three gates and checks the files the render mode writes. ``--expect web`` (the default; the server runs with NAPKIN_DECK_RENDER=web):
deck.pptx and deck.html written, no deck.pdf, and the report says the PowerPoint was not visually checked. ``--expect full`` (the
image's own NAPKIN_DECK_RENDER=auto with LibreOffice and poppler in it): soffice and pdftoppm are on this machine, deck.pdf is written
beside deck.pptx and deck.html, and the rendered-slide QA ran on it. Exits 1 with the reason otherwise.
"""
from __future__ import annotations

import json
import shutil
import sys
import time
import urllib.request
from pathlib import Path

FERN = Path(__file__).parent / "tests" / "fixtures" / "fernley"


def call(base: str, path: str, body: dict | None = None) -> dict:
    req = urllib.request.Request(base + path, data=None if body is None else json.dumps(body).encode(), headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read())


def main() -> int:
    args = sys.argv[1:]
    expect = "web"
    if "--expect" in args:
        i = args.index("--expect")
        expect = args[i + 1] if i + 1 < len(args) else ""
        del args[i:i + 2]
    if expect not in ("web", "full"):
        print("--expect must be web or full")
        return 2
    base = (args[0] if args else "http://127.0.0.1:8793").rstrip("/")
    if expect == "full":
        missing = [t for t in ("soffice", "pdftoppm", "pdffonts") if not shutil.which(t)]
        if missing:
            print("the full render needs", ", ".join(missing), "on this machine")
            return 1
    inputs = {"prompt": {"text": (FERN / "prompt.txt").read_text().strip(), "client": "Fernley Drinks Ltd (FICTIONAL)", "project": "Fernley Tea 2027", "agency": ""},
              "kind": "agency", "format": "pitch"}
    ok = {"decision": "approve"}
    steps = [{}, {"storyline": ok}, {"storyline": ok, "territories": ok}, {"storyline": ok, "territories": ok, "idea": ok}]
    view = {}
    for approvals in steps:
        call(base, "/run", {"doc": "smoke", "inputs": inputs, "approvals": approvals, "mode": "replay"})
        end = time.time() + 120
        while time.time() < end:
            view = call(base, "/run/smoke")
            if view["state"] in ("gate", "done", "failed"):
                break
            time.sleep(0.2)
        if view.get("state") == "failed":
            print("the run failed:", json.dumps(view)[:600])
            return 1
    if view.get("state") != "done":
        print("the run did not finish:", view.get("state"))
        return 1
    exports = set((view.get("payload") or {}).get("exports") or {})
    qa = ((view.get("payload") or {}).get("report") or {}).get("qa") or ""
    for name in ("deck.pptx", "deck.html"):
        with urllib.request.urlopen(f"{base}/file/smoke/{name}", timeout=30) as r:
            if r.status != 200 or not r.read(16):
                print(name, "is empty")
                return 1
    if expect == "full":
        with urllib.request.urlopen(f"{base}/file/smoke/deck.pdf", timeout=30) as r:
            if r.status != 200 or r.read(5) != b"%PDF-":
                print("deck.pdf is missing or not a PDF")
                return 1
        if not {"web", "pptx", "pdf"} <= exports:
            print("exports should hold web, pptx and pdf, got", sorted(exports))
            return 1
        if not qa.startswith("QA: ") or "not visually checked" in qa:
            print("the rendered-slide QA did not run on the PDF:", qa)
            return 1
        print("ok: deck.pptx, deck.html and deck.pdf written by LibreOffice;", qa)
        return 0
    # web and pptx are the decks; the working notes and the coverage file (run_deck._write_working_files) sit beside them. No pdf.
    if not {"web", "pptx"} <= exports or exports & {"pdf", "client_pdf"}:
        print("exports should hold web and pptx and no pdf, got", sorted(exports))
        return 1
    if "not visually checked" not in qa:
        print("the report does not say the PowerPoint was not checked:", qa)
        return 1
    print("ok: deck.pptx and deck.html written, no deck.pdf;", qa)
    return 0

if __name__ == "__main__":
    sys.exit(main())
