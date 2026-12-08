"""deck-simple-plan, the cover fixes (owner 2026-12-08), seen on the local Marl and Maker run (an invented brand): a Brand Clan's vendored face reaches the web deck."""
from __future__ import annotations

import copy
import io
import json
from pathlib import Path
from types import SimpleNamespace

from PIL import Image, ImageDraw

from deck import finish, inputs, look, numfmt, pitch_ready, render_pptx, render_web, sourced, spec, stages
from deck import from_territory as ft

INK, PAPER = "2E402E", "E8DCBE"


def _png(fill_main, fill_mark="E8DCBE") -> bytes:
    """A wordmark like the one that vanished: a big shape in ``fill_main`` and a small mark, on transparency."""
    im = Image.new("RGBA", (300, 120), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    rgb = lambda h: tuple(int(h[i:i + 2], 16) for i in (0, 2, 4)) + (255,)   # noqa: E731
    d.rectangle((90, 30, 290, 60), fill=rgb(fill_main))
    d.ellipse((10, 10, 80, 110), fill=rgb(fill_main))
    d.ellipse((25, 25, 65, 95), fill=rgb(fill_mark))
    buf = io.BytesIO()
    im.save(buf, "PNG")
    return buf.getvalue()


# ---- 2. the Brand Clan's face reaches the web deck -----------------------------------------------------------------------------------

def test_newsreader_is_embedded_when_the_deck_names_it():
    css = render_web.brand_font_faces("Newsreader, 'Archivo', Arial", "'Source Sans 3', Arial")
    assert css.count("@font-face{font-family:'Newsreader'") == 2 and "data:font/ttf;base64," in css
    assert render_web.brand_font_faces("Georgia, 'Archivo'") == "", "a face we do not carry falls back, said in fonts/README.md"
    assert "font-family:'Newsreader'" in render_web.theme_css(head="Newsreader")


def test_the_vendored_files_are_the_ones_the_licence_list_pins():
    import hashlib
    root = Path(__file__).resolve().parents[3]
    toml = (root / "licences" / "fonts.toml").read_text()
    for _, faces in render_web.BRAND_FONTS.values():
        for _, _, rel in faces:
            sha = hashlib.sha256((Path(render_web.__file__).parent / "fonts" / rel).read_bytes()).hexdigest()
            assert sha in toml, rel
