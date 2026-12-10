"""Measure the advance width of every character a deck commonly sets, in Arial's metrics, and write arial_chars.json.

    python3 engine/deck/fonts/measure_arial_chars.py

deck-looks (owner, 10 Dec 2026): the PowerPoint names Archivo and Source Sans 3 without embedding them; a machine without them draws
Arial, so the fit is made against Arial. widths.json holds averages over a sentence (spaces counted), which run narrower than one long
word ('awareness' sets 0.57 em a letter in Arial Bold against a 0.49 average), so a word fitted on the average could still split where the
font is missing. This table lets ``theme.word_em`` measure a word letter by letter. Liberation Sans has Arial's metrics (it was made for
that), so it is measured where Arial is not installed. A character not in the table counts as a capital M.
"""
from __future__ import annotations

import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
CHARS = "".join(chr(c) for c in range(32, 127)) + "€£¥–—‘’“”…·•éèàçñöüäßÉ×"
FILES = {"regular": ("/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf", "/System/Library/Fonts/Supplemental/Arial.ttf"),
         "bold": ("/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf", "/System/Library/Fonts/Supplemental/Arial Bold.ttf")}


def measure() -> dict:
    from PIL import ImageFont
    out = {"about": "advance widths in em, Arial metrics (Liberation Sans), measured by measure_arial_chars.py", "chars": {}}
    for label, paths in FILES.items():
        path = next(p for p in paths if Path(p).exists())
        f = ImageFont.truetype(path, 2048)
        out["chars"][label] = {c: round(f.getlength(c) / 2048, 4) for c in CHARS}
    return out


if __name__ == "__main__":
    (HERE / "arial_chars.json").write_text(json.dumps(measure(), indent=0, ensure_ascii=False) + "\n")
