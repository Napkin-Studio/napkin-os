"""The eval's storyboard stills for Change this frame (features/frame-change-edit.clan) and the picture
check (features/pt-producer.clan), drawn here from plain shapes so no client material, photo or
third-party picture is ever involved.

  uv run python eval/fixtures/frames/make_frames.py      # rewrites the PNGs next to this file

The PNGs are committed; this script is how they were made (SOURCES.md). Same code, same pixels.
"""

from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

HERE = Path(__file__).resolve().parent
W, H = 1344, 756

SKY, SEA, SAND = (247, 196, 140), (64, 120, 168), (226, 200, 150)
SKIN, HAIR, DRESS, SCARF = (214, 160, 120), (60, 40, 30), (240, 240, 235), (40, 90, 200)
WALL, TABLE, GLASS, LABEL = (236, 228, 214), (150, 100, 60), (70, 140, 90), (250, 250, 250)


def person(d: ImageDraw.ImageDraw, cx: int, base: int, scale: float, scarf: bool = True) -> None:
    """A standing figure, medium shot: head, hair, dress, a scarf at the neck, arms."""
    s = scale
    head = int(70 * s)
    d.ellipse((cx - head // 2, base - int(420 * s), cx + head // 2, base - int(420 * s) + head), fill=SKIN)
    d.pieslice((cx - head // 2 - 6, base - int(428 * s), cx + head // 2 + 6, base - int(428 * s) + head), 180, 360, fill=HAIR)
    d.polygon([(cx - int(70 * s), base), (cx + int(70 * s), base), (cx + int(45 * s), base - int(340 * s)),
               (cx - int(45 * s), base - int(340 * s))], fill=DRESS)
    d.line((cx - int(45 * s), base - int(320 * s), cx - int(95 * s), base - int(170 * s)), fill=SKIN, width=int(16 * s))
    d.line((cx + int(45 * s), base - int(320 * s), cx + int(95 * s), base - int(170 * s)), fill=SKIN, width=int(16 * s))
    if scarf:
        d.rectangle((cx - int(48 * s), base - int(352 * s), cx + int(48 * s), base - int(326 * s)), fill=SCARF)
        d.rectangle((cx + int(10 * s), base - int(330 * s), cx + int(34 * s), base - int(250 * s)), fill=SCARF)


def beach() -> Image.Image:
    im = Image.new("RGB", (W, H), SKY)
    d = ImageDraw.Draw(im)
    d.ellipse((980, 90, 1110, 220), fill=(255, 226, 150))
    d.rectangle((0, 360, W, 470), fill=SEA)
    d.rectangle((0, 470, W, H), fill=SAND)
    person(d, 640, 760, 1.25)
    return im


def kitchen() -> Image.Image:
    im = Image.new("RGB", (W, H), WALL)
    d = ImageDraw.Draw(im)
    d.rectangle((900, 80, 1180, 330), fill=(180, 210, 230), outline=(120, 110, 100), width=10)
    d.rectangle((0, 520, W, H), fill=TABLE)
    d.rectangle((630, 300, 700, 520), fill=GLASS)
    d.rectangle((648, 240, 682, 300), fill=GLASS)
    d.rectangle((630, 380, 700, 440), fill=LABEL)
    d.ellipse((380, 470, 520, 520), fill=(240, 240, 240))
    return im


def street() -> Image.Image:
    im = Image.new("RGB", (W, H), (200, 210, 220))
    d = ImageDraw.Draw(im)
    for i, x in enumerate(range(0, W, 220)):
        d.rectangle((x, 140 + (i % 3) * 40, x + 200, 560), fill=(150 + i * 8 % 60, 120, 110))
        for wy in range(190 + (i % 3) * 40, 520, 70):
            d.rectangle((x + 30, wy, x + 80, wy + 40), fill=(240, 220, 160))
    d.rectangle((0, 560, W, H), fill=(80, 80, 85))
    person(d, 420, 740, 0.9)
    return im


def beach_twice() -> Image.Image:
    """The beach with the same figure twice: one person shown twice (the picture check's lesson)."""
    im = Image.new("RGB", (W, H), SKY)
    d = ImageDraw.Draw(im)
    d.ellipse((980, 90, 1110, 220), fill=(255, 226, 150))
    d.rectangle((0, 360, W, 470), fill=SEA)
    d.rectangle((0, 470, W, H), fill=SAND)
    person(d, 420, 760, 1.25)
    person(d, 900, 760, 1.25)
    return im


def portrait_front() -> Image.Image:
    """A clean cast reference: the figure alone, front view, on a plain light background."""
    im = Image.new("RGB", (768, 1024), (236, 236, 232))
    person(ImageDraw.Draw(im), 384, 980, 2.1)
    return im


def portrait_text() -> Image.Image:
    """The same reference with words across it that nobody asked for (Pillow's bundled Aileron)."""
    im = portrait_front()
    ImageDraw.Draw(im).text((70, 880), "SUMMER SALE", fill=(200, 30, 30), font=ImageFont.load_default(size=96))
    return im


# A made-up corner pub for storyboard continuity (features/pt-storyboard-continuity.clan): the same room from the door,
# a man in a dark coat (Tom), drinkers as grey figures, a TV above the bar, and the wrong-room and behind-the-bar mistakes.
PUB_WALL, BAR, BAR_TOP, SHELF, FLOOR = (120, 60, 40), (90, 45, 25), (160, 110, 60), (70, 40, 25), (60, 50, 45)
COAT, SKIN_M, HAIR_M, CROWD = (30, 40, 60), (205, 150, 110), (40, 30, 25), (110, 110, 115)
PITCH, TV = (40, 150, 60), (20, 20, 20)


def man(d: ImageDraw.ImageDraw, cx: int, base: int, scale: float, back: bool = False) -> None:
    """Tom: a man in a long dark coat, short dark hair; from behind, no face."""
    s = scale
    head = int(64 * s)
    top = base - int(400 * s)
    d.ellipse((cx - head // 2, top, cx + head // 2, top + head), fill=HAIR_M if back else SKIN_M)
    if not back:
        d.pieslice((cx - head // 2 - 4, top - 6, cx + head // 2 + 4, top + head - 10), 180, 360, fill=HAIR_M)
    d.polygon([(cx - int(60 * s), base), (cx + int(60 * s), base), (cx + int(50 * s), top + head),
               (cx - int(50 * s), top + head)], fill=COAT)


def drinker(d: ImageDraw.ImageDraw, cx: int, base: int, scale: float) -> None:
    """An unnamed drinker in the background: a plain grey figure."""
    s = scale
    head = int(50 * s)
    top = base - int(300 * s)
    d.ellipse((cx - head // 2, top, cx + head // 2, top + head), fill=(150, 140, 135))
    d.rectangle((cx - int(40 * s), top + head, cx + int(40 * s), base), fill=CROWD)


def pub(crowd: bool = True) -> tuple[Image.Image, ImageDraw.ImageDraw]:
    """The corner pub from the door: shelves of bottles, the bar with a brass rail, the TV above it showing a pitch, and
    (crowd) unnamed drinkers standing in front of the bar, a gap left in the middle for Tom."""
    im = Image.new("RGB", (W, H), PUB_WALL)
    d = ImageDraw.Draw(im)
    d.rectangle((0, 600, W, H), fill=FLOOR)
    for y in (180, 260, 340):
        d.rectangle((200, y, 1150, y + 14), fill=SHELF)
        for x in range(220, 1140, 46):
            d.rectangle((x, y - 46, x + 18, y), fill=(60 + x % 90, 90, 70))
    d.rectangle((560, 40, 800, 170), fill=TV)
    d.rectangle((575, 52, 785, 158), fill=PITCH)
    d.line((680, 52, 680, 158), fill=(240, 240, 240), width=3)
    bar(d)
    if crowd:
        for i, x in enumerate((80, 220, 360, 480, 920, 1040, 1160, 1280)):
            drinker(d, x, 740 - (i % 2) * 20, 0.95 + (i % 3) * 0.05)
    return im, d


def bar(d: ImageDraw.ImageDraw) -> None:
    d.rectangle((0, 430, W, 460), fill=BAR_TOP)
    d.rectangle((0, 460, W, 610), fill=BAR)
    d.line((0, 590, W, 590), fill=(200, 170, 70), width=8)


def stool(d: ImageDraw.ImageDraw, cx: int, coat: bool = False) -> None:
    d.rectangle((cx - 50, 600, cx + 50, 620), fill=(50, 30, 20))
    d.rectangle((cx - 8, 620, cx + 8, H), fill=(50, 30, 20))
    if coat:
        d.polygon([(cx - 55, 600), (cx + 55, 600), (cx + 40, 700), (cx - 40, 700)], fill=COAT)


def pub_wide() -> Image.Image:
    """Shot 1: the pub from the door, drinkers along the bar, the match on the TV."""
    return pub(crowd=True)[0]


def pub_tom_bar() -> Image.Image:
    """Shot 2: Tom at the bar, his back to camera, his coat on the stool to his left; drinkers either side."""
    im, d = pub(crowd=True)
    stool(d, 600, coat=True)
    man(d, 760, 750, 1.05, back=True)
    return im


def pub_tom_empty() -> Image.Image:
    """Tom at the bar of the same pub with no one else in it (the crowd missing)."""
    im, d = pub(crowd=False)
    stool(d, 600, coat=True)
    man(d, 760, 750, 1.05, back=True)
    return im


def pub_behind_bar() -> Image.Image:
    """The same pub with Tom behind the bar, facing camera, as if he served there (a customer put behind the bar)."""
    im, d = pub(crowd=True)
    man(d, 720, 520, 0.9)
    bar(d)
    for i, x in enumerate((80, 220, 360, 480, 920, 1040, 1160, 1280)):
        drinker(d, x, 740 - (i % 2) * 20, 0.95 + (i % 3) * 0.05)
    stool(d, 600, coat=True)
    return im


def dining_room() -> Image.Image:
    """Another room: a carpeted dining room with a white tablecloth and Tom sitting at it (the wrong room)."""
    im = Image.new("RGB", (W, H), (210, 200, 170))
    d = ImageDraw.Draw(im)
    d.rectangle((0, 560, W, H), fill=(140, 40, 50))
    d.rectangle((150, 120, 450, 360), fill=(150, 190, 220), outline=(240, 240, 240), width=12)
    man(d, 760, 640, 1.0)
    d.rectangle((420, 500, 1100, 560), fill=(245, 245, 245))
    d.rectangle((460, 560, 1060, 700), fill=(235, 235, 235))
    return im


def pint_insert() -> Image.Image:
    """An insert: a pint on the bar top, the coat on the stool out of focus behind it; no one in shot."""
    im = Image.new("RGB", (W, H), PUB_WALL)
    d = ImageDraw.Draw(im)
    d.rectangle((0, 420, W, H), fill=BAR_TOP)
    d.polygon([(300, 380), (500, 380), (470, 420), (330, 420)], fill=COAT)
    d.polygon([(580, 140), (760, 140), (735, 600), (605, 600)], fill=(215, 160, 50))
    d.rectangle((580, 140, 760, 200), fill=(240, 235, 220))
    return im


def portrait_tom() -> Image.Image:
    """Tom's cast reference: the man in the dark coat alone, front view, on a plain light background."""
    im = Image.new("RGB", (768, 1024), (236, 236, 232))
    man(ImageDraw.Draw(im), 384, 980, 2.1)
    return im


FRAMES = {"beach_medium.png": beach, "kitchen_bottle.png": kitchen, "street_wide.png": street,
          "beach_twice.png": beach_twice, "portrait_front.png": portrait_front, "portrait_text.png": portrait_text,
          "pub_wide.png": pub_wide, "pub_tom_bar.png": pub_tom_bar, "pub_tom_empty.png": pub_tom_empty,
          "pub_behind_bar.png": pub_behind_bar, "dining_room.png": dining_room, "pint_insert.png": pint_insert,
          "portrait_tom.png": portrait_tom}


def main() -> None:
    for name, draw in FRAMES.items():
        draw().save(HERE / name, "PNG", optimize=True)
        print(name)


if __name__ == "__main__":
    main()
