"""Turns Fire Pro volumes into the game's two picture layers. look.py SIMDIR OUT [frames...]"""
import sys, json, math, numpy as np
from pathlib import Path
from scipy.ndimage import map_coordinates, gaussian_filter
CELL = 256
def load(d, i, info):
    nx, ny, nz = info['n']
    a = np.fromfile(d / f'{i:03d}.f32', np.float32).reshape(nz, ny, nx, 3)
    return a.transpose(2, 0, 1, 3)            # x, depth z, up y -> x, depth, up
def planes(a, h, soot=1.5, flameK=.9):
    smoke, heat, life = a[..., 0], a[..., 1], a[..., 2]
    glow = np.clip(life * 5, 0, 1)
    thick = smoke * soot * h; fthick = glow * flameK * h
    def glass(ax, back):
        l = np.flip(thick, ax) if back else thick
        s = np.cumsum(l, ax) - .5 * l
        return np.flip(s, ax) if back else s
    lit = []
    for ax, back in ((2, True), (0, True), (0, False), (1, False)):
        s = glass(ax, back); lit.append(.62 * np.exp(-s) + .38 * np.exp(-.22 * s))
    tot = thick + fthick
    before = np.cumsum(tot, 1) - tot
    T = np.exp(-before)
    share = np.exp(-(np.cumsum(thick, 1) - thick)) * (1 - np.exp(-thick))
    cover = 1 - np.exp(-tot.sum(1))
    # Fire Pro's colour rule: hotter gas shines far stronger, so brightness follows heat, not only how much flame there is.
    k = heat / (heat + 2.0)
    bright = glow * np.clip(k / .62, 0, 1.3) ** 2.4
    fire = (T * bright * 1.9 * h).sum(1)
    # soot still hot just above the flame glows dull red
    fire += (T * np.clip(smoke, 0, 1) * np.clip(heat - .8, 0, 3) * .05 * h).sum(1)
    return [cover, 1 - np.exp(-fire * 1.0)] + [(share * l).sum(1) / np.maximum(share.sum(1), 1e-4) for l in lit]
def picture(a, info, span, **k):
    h = info['voxel']; p = planes(a, h, **k); nx = info['n'][0]; nz = p[0].shape[1]
    q = (np.arange(CELL) + .5) / CELL - .5
    X = q * span / h - .5 + nx / 2; Z = (.5 - q) * span / h - .5 - span * 0 / h
    A, B = np.meshgrid(X, Z); solid = np.maximum(gaussian_filter(p[0], 2.5), 1e-4); out = []
    for i, c in enumerate(p):
        if i >= 2: c = np.where(p[0] > .02, c, gaussian_filter(c * p[0], 2.5) / solid)
        out.append(map_coordinates(c, [A, B], order=3, mode='constant' if i < 2 else 'nearest').clip(0, 1))
    edge = np.clip((.5 - np.abs(q)) * 12, 0, 1); top = np.clip((q + .5) * 3.2, 0, 1)
    top = top * top * (3 - 2 * top)
    m = np.outer(top, edge); out[0] *= m; out[1] *= m
    return out
def shade(p, bg=(.55, .6, .66)):
    c, f = p[0], p[1]; sun = (.5 * p[3] + .3 * p[2] + .4 * p[5]) ** 1.3
    body = (.05 * (.35 + 1.1 * sun))[..., None] * np.array([1, .96, .92])
    burn = np.stack([f * 2.8, f ** 1.7 * 1.7, f ** 3.8], -1) * (.95 + f[..., None] * 1.6)
    al = np.maximum(c, .9 * f)[..., None]
    g = np.array(bg) * al * 0 + np.array(bg) * (1 - al) + al * (body * (1 - np.clip(1.6 * f, 0, .92))[..., None] + burn)
    g = np.maximum(g, 0) ; g = g / (1 + .25 * g); return (np.clip(g, 0, 1) ** (1 / 2.2) * 255).astype(np.uint8)
if __name__ == '__main__':
    from PIL import Image
    d = Path(sys.argv[1]); info = json.load(open(d / 'info.json')); fr = [int(x) for x in sys.argv[3:]] or range(info['frames'])
    span = min(info['n'][1] * info['voxel'], 10)
    Image.fromarray(np.concatenate([np.concatenate([shade(p), np.repeat((np.stack([p[0]]*1,-1)*255).astype(np.uint8),3,-1), np.repeat((np.stack([p[1]],-1)*255).astype(np.uint8),3,-1)]) for p in (picture(load(d, i, info), info, span) for i in fr)], 1)).save(sys.argv[2])
