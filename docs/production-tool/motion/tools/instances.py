"""Static, overlap-free instances of Geist and Geist Mono for the 3D logo.

The variable fonts draw some letters (H, and others) as overlapping contours. Canvas text fills them with the
non-zero rule and looks right, but three.js triangulates each contour on its own and the overlap comes out wrong.
Removing the overlaps once, per weight, fixes every letter. Needs fontTools and skia-pathops (build-time only).
  python tools/instances.py      writes fonts/3d/<Family>-<weight>.ttf for weights 100..900
"""
import os, sys
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

here = os.path.dirname(os.path.abspath(__file__))
fonts = os.path.join(here, '..', 'fonts')
out = os.path.join(fonts, '3d')
os.makedirs(out, exist_ok=True)
for fam, src in (('Geist', 'Geist.ttf'), ('GeistMono', 'GeistMono.ttf')):
    for w in range(100, 1000, 100):
        f = instancer.instantiateVariableFont(TTFont(os.path.join(fonts, src)), {'wght': w},
                                              overlap=instancer.OverlapMode.REMOVE)
        f.save(os.path.join(out, f'{fam}-{w}.ttf'))
print('ok', len(os.listdir(out)))
