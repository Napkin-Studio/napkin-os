"""Measure the advance width of every character a deck commonly sets, in the look's two fonts and in Arial, and write chars.json.

    python3 engine/deck/fonts/measure_chars.py

deck-looks (owner, 10 Dec 2026): the PowerPoint never splits a word or runs text over other text where our fonts are missing (a machine
without them draws Arial), and leaves no space where they are present. So text is wrapped letter by letter in its own font and in Arial
(``theme.wrap_em``) and takes the room of the wider of the two: no blanket margin over an average glyph. The static faces are measured
(they draw the pptx, PDF and PNGs); Liberation Sans has Arial's metrics (it was made for that), so it stands in where Arial is not
installed. A character not in the table counts as the font's capital M (a wide East Asian character as 1 em).
"""
from __future__ import annotations

import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
CHARS = "".join(chr(c) for c in range(32, 127)) + " €£¥–—‘’“”…·•éèàçñöüäßÉ×"
FILES = {
    "Arial": {"regular": ("/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf", "/System/Library/Fonts/Supplemental/Arial.ttf"),
              "bold": ("/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf", "/System/Library/Fonts/Supplemental/Arial Bold.ttf")},
    "Archivo": {"regular": (str(HERE / "Archivo/static/Archivo-Regular.ttf"),), "bold": (str(HERE / "Archivo/static/Archivo-Bold.ttf"),)},
    "Source Sans 3": {"regular": (str(HERE / "SourceSans3/static/SourceSans3-Regular.ttf"),),
                      "bold": (str(HERE / "SourceSans3/static/SourceSans3-Bold.ttf"),)},
}


def measure() -> dict:
    from PIL import ImageFont
    out = {"about": "advance widths in em (Arial: Liberation Sans metrics), measured by measure_chars.py", "fonts": {}}
    for name, faces in FILES.items():
        out["fonts"][name] = {}
        for label, paths in faces.items():
            f = ImageFont.truetype(next(p for p in paths if Path(p).exists()), 2048)
            out["fonts"][name][label] = {c: round(f.getlength(c) / 2048, 4) for c in CHARS}
    return out


if __name__ == "__main__":
    (HERE / "chars.json").write_text(json.dumps(measure(), indent=0, ensure_ascii=False) + "\n", encoding="utf-8")
