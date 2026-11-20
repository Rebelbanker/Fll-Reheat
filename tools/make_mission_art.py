#!/usr/bin/env python3
"""Turns the pictures from tools/make-mission-art.mjs (shots/art/*.png) into src/ui/missionArt.ts: small JPEGs written into the code as text,
so the mission screen needs no extra files. Run: python3 tools/make_mission_art.py"""
import base64
import glob
import io
import os
import sys

from PIL import Image

SRC = 'shots/art'
OUT = 'src/ui/missionArt.ts'
SIZES = {'a': (480, 270), 'w': (480, 270), 'p': (400, 225)}
QUALITY = 70

files = sorted(glob.glob(f'{SRC}/*.png'))
if not files:
    sys.exit(f'No pictures in {SRC}. Run: node tools/make-mission-art.mjs')

lines = []
total = 0
for f in files:
    key = os.path.basename(f)[:-4]
    size = SIZES.get(key[0])
    if size is None:
        continue
    im = Image.open(f).convert('RGB').resize(size, Image.LANCZOS)
    buf = io.BytesIO()
    im.save(buf, 'JPEG', quality=QUALITY, optimize=True)
    data = buf.getvalue()
    total += len(data)
    lines.append(f"  '{key}': 'data:image/jpeg;base64,{base64.b64encode(data).decode()}',")
    print(f'{key:22s} {len(data) / 1024:5.1f} kB')

header = """// Pictures for the mission screen: small JPEGs rendered from the game itself (tools/make-mission-art.mjs, then tools/make_mission_art.py).
// GENERATED FILE: do not edit by hand. Keys: `a-<aircraft id>`, `w-<weather id>`, `p-<place id>`.
// A card with no picture here shows a plain gradient instead.
export const MISSION_ART: Record<string, string> = {
"""
with open(OUT, 'w') as fh:
    fh.write(header + '\n'.join(lines) + '\n};\n')
print(f'wrote {OUT}: {len(lines)} pictures, {total / 1024:.0f} kB of JPEG')
