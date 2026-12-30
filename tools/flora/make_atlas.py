"""Packs the leaf sprays and bark that come with EZ-Tree into one picture for the close trees (ADR-105).

    python3 tools/flora/make_atlas.py <folder with ez-tree's textures> content/textures/tree-atlas.webp

The leaf sprays are EZ-Tree's own (MIT), the bark is Poly Haven's and TextureCan's (CC0): see ATTRIBUTION.md. The leaves lose most of their own colour, because
the game gives every tree its tint; their brightness is set to that of the older leaf pictures, so that near and far woods match.
Cells of 512, left to right. Top row: needles, birch leaves, oak leaves, ash leaves. Bottom row: birch, pine, spruce and oak bark.
"""
import sys
from pathlib import Path
import numpy as np
from PIL import Image

src, out = Path(sys.argv[1]), Path(sys.argv[2])
CELL, PAD = 512, 6
LEAVES = ['pine', 'aspen', 'oak', 'ash']
# mean linear colour wanted: needles and leaves as in flora-color.webp, bark as the older trunks were painted
LEAF_MEAN = {'pine': (0.226, 0.262, 0.186), 'aspen': (0.27, 0.34, 0.15), 'oak': (0.27, 0.34, 0.15), 'ash': (0.27, 0.34, 0.15)}
BARKS = [('birch', (0.52, 0.49, 0.44)), ('pine', (0.23, 0.12, 0.07)), ('spruce', (0.13, 0.095, 0.07)), ('oak', (0.14, 0.11, 0.075))]

lin = lambda x: np.where(x <= 0.04045, x / 12.92, ((x + 0.055) / 1.055) ** 2.4)
srgb = lambda x: np.where(x <= 0.0031308, x * 12.92, 1.055 * np.clip(x, 0, None) ** (1 / 2.4) - 0.055)

atlas = np.zeros((CELL * 2, CELL * 4, 4))
for i, name in enumerate(LEAVES):
    im = Image.open(src / f'{name}.png').convert('RGBA')
    a = np.asarray(im)[..., 3]
    ys, xs = np.where(a > 100)
    im = im.crop((xs.min() - 4, max(0, ys.min() - 4), xs.max() + 5, ys.max() + 1)).resize((CELL - 2 * PAD, CELL - PAD), Image.LANCZOS)
    p = np.asarray(im).astype(float) / 255
    rgb, alpha = lin(p[..., :3]), p[..., 3]
    solid = alpha > 0.5
    grey = rgb.mean(-1, keepdims=True)
    grey = grey / grey[solid].mean()
    hue = rgb / np.maximum(rgb.mean(-1, keepdims=True), 1e-4) / (rgb[solid].mean(0) / rgb[solid].mean())  # leaf to twig differences only
    rgb = grey ** 0.8 * (0.6 + 0.4 * np.clip(hue, 0, 2)) * np.array(LEAF_MEAN[name])
    rgb *= np.array(LEAF_MEAN[name]) / rgb[solid].mean(0)
    # spread the leaf colour into the clear pixels, so that no dark rim shows when the picture shrinks
    w = np.where(alpha > 0.6, 1.0, 0.0)[..., None]
    acc, wt, step = rgb * w, w.copy(), 1
    fill = rgb[solid].mean(0)
    while step < 128:
        for ax in (0, 1):
            acc = acc + 0.5 * (np.roll(acc, step, ax) + np.roll(acc, -step, ax))
            wt = wt + 0.5 * (np.roll(wt, step, ax) + np.roll(wt, -step, ax))
        rgb = np.where((w == 0) & (wt > 1e-6), acc / np.maximum(wt, 1e-6), rgb)
        w = np.maximum(w, (wt > 1e-6).astype(float))
        step *= 2
        acc, wt = rgb * w, w.copy()
    rgb = np.where(w > 0, rgb, fill)
    cell = np.zeros((CELL, CELL, 4))
    cell[..., :3] = fill
    cell[PAD:CELL, PAD:CELL - PAD, :3] = rgb
    cell[PAD:CELL, PAD:CELL - PAD, 3] = alpha
    atlas[:CELL, i * CELL:(i + 1) * CELL] = cell
for i, (name, mean) in enumerate(BARKS):
    p = lin(np.asarray(Image.open(src / f'bark_{name}.jpg').convert('RGB').resize((CELL, CELL), Image.LANCZOS)).astype(float) / 255)
    p = p * np.array(mean) / p.mean((0, 1))
    atlas[CELL:, i * CELL:(i + 1) * CELL, :3] = p
    atlas[CELL:, i * CELL:(i + 1) * CELL, 3] = 1
rgba = np.concatenate([np.clip(srgb(atlas[..., :3]), 0, 1), np.clip(atlas[..., 3:], 0, 1)], -1)
Image.fromarray((rgba * 255 + 0.5).astype(np.uint8), 'RGBA').save(out, quality=88, method=6, exact=True)
print(out, out.stat().st_size)
