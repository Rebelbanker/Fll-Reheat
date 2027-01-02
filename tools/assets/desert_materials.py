"""Ground materials for a desert map, made from the CC0 photos of the northern maps and a drawn mud-crack pattern.

    python3 tools/assets/desert_materials.py packs/oslo-1986/world/mat packs/nevada-1986/world/mat

Writes the same slots as world/mat/ (the shader knows them by name) with desert contents:
basalt = desert pavement, pahoehoe = broken rock of the slopes, cliff = tan cliff, gravel = wash gravel, black-sand = blown sand, grass and heath = scrub floor,
moss-lava = floor of pinyon and juniper woods, wetland = dry lake (cracked clay), farmland, snow and ice as they were. Then run tools/assets/pack_bc7.py on the folder.
Each has two pictures: colour + height, and slope x, slope y, roughness, occlusion.
"""
import base64, json, sys, zlib
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
from scipy.ndimage import gaussian_filter
from scipy.spatial import cKDTree

SRC, OUT = Path(sys.argv[1]), Path(sys.argv[2])
OUT.mkdir(parents=True, exist_ok=True)
N = 1024
rng = np.random.default_rng(1986)


def read(name, part):
    t = (SRC / f'{name}_{part}.js').read_text()
    return np.frombuffer(zlib.decompress(base64.b64decode(t[t.index('","') + 3:t.rindex('"')])), 'u1').reshape(N, N, 4).astype('f4') / 255


def noise(scale, seed):
    """Smooth noise that repeats at the edges, mean 0, spread 1. `scale` in pixels."""
    g = gaussian_filter(np.random.default_rng(seed).standard_normal((N, N)), scale, mode='wrap')
    return (g - g.mean()) / g.std()


lin = lambda c: c ** 2.2
enc = lambda c: np.clip(c, 0, 1) ** (1 / 2.2)
LUM = np.array([.299, .587, .114])


def toned(img, colour, keep=.35, contrast=1.0):
    """The picture's own light and dark with another average colour; `keep` of its own hues stays."""
    c = lin(img[..., :3])
    lum = c @ LUM
    k = np.clip(lum / lum.mean(), .02, 6) ** contrast
    hue = c / np.maximum(lum, .004)[..., None]
    hue = hue / hue.mean((0, 1))
    return np.array(colour) * (k / k.mean())[..., None] * (1 + (hue - 1) * keep)


def bumps(h, strength):
    """Slope x, slope y (up the picture) as 0..1 and occlusion, from a height picture."""
    gx = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) * strength
    gy = (np.roll(h, -1, 0) - np.roll(h, 1, 0)) * strength
    n = 1 / np.sqrt(gx * gx + gy * gy + 1)
    ao = np.clip(1 + (h - gaussian_filter(h, 9, mode='wrap')) * 1.6, .45, 1)
    return -gx * n * .5 + .5, gy * n * .5 + .5, ao


def write(name, colour, height, slope, rough, ao):
    a = np.dstack([enc(colour), np.clip(height, 0, 1)])
    b = np.dstack([slope[0], slope[1], np.clip(rough, 0, 1), np.clip(ao, 0, 1)])
    for part, im in (('a', a), ('b', b)):
        raw = (np.clip(im, 0, 1) * 255 + .5).astype('u1').tobytes()
        (OUT / f'{name}_{part}.js').write_text(f'__sf2w("{name}_{part}","{base64.b64encode(zlib.compress(raw, 6)).decode()}");\n')


def mix(m, x, y):
    m = m[..., None] if x.ndim == 3 else m
    return x * (1 - m) + y * m


ga, gb = read('gravel', 'a'), read('gravel', 'b')
sa, sb = read('black-sand', 'a'), read('black-sand', 'b')
ra, rb = read('pahoehoe', 'a'), read('pahoehoe', 'b')
ba, bb = read('basalt', 'a'), read('basalt', 'b')
TAN, VARNISH, SAND, CLAY = (.33, .255, .18), (.27, .205, .15), (.40, .315, .225), (.56, .49, .39)
gravel = toned(ga, TAN, .5)
sand = toned(sa, SAND, .15, .7) * (1 + .05 * noise(26, 3))[..., None]
step = lambda x, a, b: (lambda t: t * t * (3 - 2 * t))(np.clip((x - a) / (b - a), 0, 1))


def blend(mask, top, low):
    """Two layers by a mask: (colour, height, slope x, slope y, rough, occlusion)."""
    return [mix(mask, l, t) for t, l in zip(top, low)]


def layer(a, b, colour):
    return [colour, a[..., 3], b[..., 0], b[..., 1], b[..., 2], b[..., 3]]


G, S = layer(ga, gb, gravel), layer(sa, sb, sand)
S[1] = S[1] * .3 + .12


def pavement():
    dark = layer(ga, gb, toned(ga, VARNISH, .45))
    m = step(ga[..., 3] + .18 * noise(30, 5), .28, .5)
    return blend(m, dark, S)


def washes():
    return blend(step(ga[..., 3] + .22 * noise(40, 6), .2, .6), G, S)


def rubble():
    return layer(ra, rb, toned(ra, (.27, .205, .15), .25, .8))


def cliff():
    a, b = read('cliff', 'a'), read('cliff', 'b')
    return layer(a, b, toned(a, (.36, .275, .20), .3, .85))


def scrub(seed, grassy):
    """Sand and gravel with low mounds under the bushes: litter, twigs and dead grass."""
    base = washes()
    gr, gn = read('grass', 'a'), read('grass', 'b')
    straw = layer(gr, gn, toned(gr, (.30, .235, .135), .1, .8))
    f = .6 * noise(34, seed) + .5 * noise(13, seed + 1)
    mound = step(f, .9 - grassy, 1.5 - grassy)
    straw[1] = .35 + .45 * mound + .2 * gr[..., 3]
    out = blend(mound * step(gr[..., 3] + .3 * mound, .15, .5), straw, base)
    return out


def woods():
    h, hb = read('heath', 'a'), read('heath', 'b')
    litter = layer(h, hb, toned(h, (.19, .14, .095), .12, .8))
    return blend(step(.7 * noise(50, 21) + .4 * noise(15, 22), -.6, .5), litter, washes())


def playa():
    """Dried mud: plates with turned-up rims between cracks, in two sizes, pale clay."""
    yy, xx = np.mgrid[0:N, 0:N]
    wx, wy = xx + 5 * noise(12, 31) + 1.5 * noise(4, 32), yy + 5 * noise(12, 33) + 1.5 * noise(4, 34)

    def cracks(cells, seed, width):
        r = np.random.default_rng(seed)
        g = np.stack(np.meshgrid(np.arange(cells), np.arange(cells)), -1).reshape(-1, 2)
        p = (g + .12 + .76 * r.random(g.shape)) * N / cells
        wrap = np.concatenate([p + [i * N, j * N] for i in (-1, 0, 1) for j in (-1, 0, 1)])
        d, i = cKDTree(wrap).query(np.stack([wx.ravel(), wy.ravel()], -1), k=2, workers=4)
        edge = ((d[:, 1] - d[:, 0]) * .5).reshape(N, N)
        return step(edge, width * .25, width), (i[:, 0] % len(p)).reshape(N, N), edge

    p1, id1, e1 = cracks(19, 41, 2.8)
    p2, _, _ = cracks(52, 43, 1.6)
    plate = p1 * (.8 + .2 * p2)
    tone = np.random.default_rng(44).normal(0, .035, id1.max() + 1)[id1]
    rim = np.exp(-((e1 - 6) / 4) ** 2)
    h = np.clip(.52 * plate + .10 * rim + .05 * noise(20, 45) + .015 * noise(1.2, 46) + .1, 0, 1)
    c = np.array(CLAY) * ((.52 + .48 * plate) * (1 + tone + .035 * noise(3, 47) + .05 * noise(60, 48)))[..., None]
    x, y, ao = bumps(h, 5)
    return [c, h, x, y, np.full((N, N), .93), ao]


def farm():
    a, b = read('farmland', 'a'), read('farmland', 'b')
    return layer(a, b, toned(a, (.16, .17, .075), .2, .8))


JOBS = {'basalt': pavement, 'pahoehoe': rubble, 'cliff': cliff, 'gravel': washes, 'black-sand': lambda: S, 'grass': lambda: scrub(11, .25), 'heath': lambda: scrub(14, 0),
        'moss-lava': woods, 'wetland': playa, 'farmland': farm}


def run(name):
    c, h, x, y, r, ao = JOBS[name]()
    write(name, c, h, (x, y), r, ao)
    return name, c.mean((0, 1)).round(3), round(float(h.mean()), 2)


with ThreadPoolExecutor(4) as ex:
    for r in ex.map(run, JOBS):
        print(*r)
man = json.loads((SRC / 'materials.json').read_text())
for n in ('snow', 'ice'):
    for p in 'ab':
        (OUT / f'{n}_{p}.js').write_bytes((SRC / f'{n}_{p}.js').read_bytes())
for l in man['layers']:
    if l['layer'] in JOBS:
        l['id'] = f"desert-{l['layer']} (from the CC0 ambientCG photos, tools/assets/desert_materials.py)"
(OUT / 'materials.json').write_text(json.dumps(man, indent=2) + '\n')
src = (SRC / 'materials.js').read_text()
body = json.dumps(man, separators=(',', ':')).encode()
(OUT / 'materials.js').write_text(src[:src.index('","') + 3] + base64.b64encode(body).decode() + src[src.rindex('"'):])
