#!/usr/bin/env bash
# One-time setup to run the Motion prototype locally. Needs node 20+, python 3, and ffmpeg on PATH.
#   ./setup.sh            then:  node tools/render.cjs specs/title.json out/title.mp4 --sheet
set -euo pipefail
cd "$(dirname "$0")"
command -v ffmpeg >/dev/null || { echo "ffmpeg is not on PATH (macOS: brew install ffmpeg; Ubuntu: apt install ffmpeg)"; exit 1; }
npm install --no-audit --no-fund                     # three and playwright
npx playwright install chromium                      # the browser the engine renders in
# fonts: napkin-os's own Geist files, byte for byte (not committed twice)
mkdir -p fonts
cp '../../../fonts/Geist/Geist[wght].ttf' fonts/Geist.ttf
cp '../../../fonts/GeistMono/GeistMono[wght].ttf' fonts/GeistMono.ttf
# the 3D logo's static, overlap-free weights, cut from those fonts (fontTools + skia-pathops, build time only)
python3 -m venv .venv
.venv/bin/pip install -q fonttools skia-pathops
.venv/bin/python tools/instances.py
echo "Ready. Try: node tools/render.cjs specs/title.json out/title.mp4 --sheet"
