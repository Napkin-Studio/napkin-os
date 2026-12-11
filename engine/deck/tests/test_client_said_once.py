"""deck-simple-plan, the cover fixes (owner 2026-12-08), seen on the local Marl and Maker run (an invented brand): the client is said once in the title and the deck's name."""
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


# ---- 4. the client said once ---------------------------------------------------------------------------------------------------------

def test_the_client_is_said_once():
    assert spec.client_and("Marl and Maker", "Marl and Maker Barista Launch") == "Marl and Maker Barista Launch"
    assert spec.client_and("Marl and Maker", "Barista Launch") == "Marl and Maker: Barista Launch"
    assert spec.client_and("Marl", "Marlborough Launch") == "Marl: Marlborough Launch", "a whole word, not a prefix of one"
    assert spec.client_and("", "Launch") == "Launch" and spec.client_and("Acme", "") == "Acme"
    assert pitch_ready.undouble("Marl and Maker: Marl and Maker Barista Launch") == "Marl and Maker Barista Launch"
    assert pitch_ready.undouble("Brief 1: Brief 1") == "Brief 1"


def test_the_cover_never_repeats_the_client_the_project_names():
    """deck-looks (design 10 Dec 2026): 'Fizzwell: Fizzwell Zero Launch' becomes 'Fizzwell Zero Launch' when the project already names the
    client, wherever in the project the name sits."""
    assert spec.client_and("Fizzwell", "Fizzwell Zero Launch") == "Fizzwell Zero Launch"
    assert spec.client_and("Fizzwell", "Zero Launch for Fizzwell") == "Zero Launch for Fizzwell"
    assert spec.client_and("Harbour County Council", "Recycling awareness") == "Harbour County Council: Recycling awareness"
    assert spec.client_and("Fizz", "Fizzwell Zero Launch") == "Fizz: Fizzwell Zero Launch", "a whole word, not a part of one"
    assert pitch_ready.undouble("Fizzwell: Fizzwell Zero Launch") == "Fizzwell Zero Launch"
