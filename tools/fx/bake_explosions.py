"""Makes the explosion picture sequences in content/fx/ : a small smoke-and-fire solver, a renderer for light from six sides, and the packing.

    pip install numpy scipy numba etcpak pillow && python3 tools/fx/bake_explosions.py out_dir [air ground water] [--res 160]
                       python3 tools/fx/bake_explosions.py pack out_dir content/fx

Everything is made here from scratch (no footage, no third-party data), so the pictures are the project's own.

Solver: the air on a staggered grid, carried with MacCormack steps, kept free of sources by an exact pressure solve (cosine and sine transforms,
closed floor, open sides). Hot gas swells for the first moments (that is the bang), rises and cools; soot and dust ride along.
Picture 1 (rgb): cover, heat, light from above.  Picture 2 (rgb): light from the right, from the left, from the viewer's side.
64 frames of 256 px in 8 rows; the frames come quickly at first and slowly later, and each is cropped to the cloud (`span`, metres across).
"""
import json, math, sys, zlib
from pathlib import Path

import numpy as np
import scipy.fft as sf
from numba import njit, prange
from scipy.ndimage import gaussian_filter, zoom

FRAMES, GRID, CELL = 64, 8, 256
WAYS = {
    # size of the box (m), seconds, swelling, lift of hot gas, cooling, confinement, does soot fall
    'air': dict(box=(100, 100, 100), secs=8.0, lift=7.0, cool=1.0, curl=0.34, seed=4),
    'ground': dict(box=(120, 120, 120), secs=9.0, lift=15.0, cool=0.85, curl=0.34, seed=12),
    'water': dict(box=(80, 80, 100), secs=6.5, lift=0.0, cool=1.0, curl=0.16, seed=7),
}


@njit(fastmath=True, inline='always')
def pick(a, x, y, z):
    nx, ny, nz = a.shape
    x = min(max(x, 0.0), nx - 1.001); y = min(max(y, 0.0), ny - 1.001); z = min(max(z, 0.0), nz - 1.001)
    i, j, k = int(x), int(y), int(z)
    f, g, h = x - i, y - j, z - k
    return ((a[i, j, k] * (1 - h) + a[i, j, k + 1] * h) * (1 - g) + (a[i, j + 1, k] * (1 - h) + a[i, j + 1, k + 1] * h) * g) * (1 - f) + \
           ((a[i + 1, j, k] * (1 - h) + a[i + 1, j, k + 1] * h) * (1 - g) + (a[i + 1, j + 1, k] * (1 - h) + a[i + 1, j + 1, k + 1] * h) * g) * f


@njit(parallel=True, fastmath=True)
def carry(a, u, v, w, s, ox, oy, oz):
    """`a` carried by the air for `s` cells per unit of speed; ox, oy, oz: where a's samples sit in the cell (0.5 middle, 0 face)."""
    nx, ny, nz = a.shape
    one = np.empty_like(a)
    for i in prange(nx):
        for j in range(ny):
            for k in range(nz):
                X, Y, Z = i + ox, j + oy, k + oz
                vx = pick(u, X, Y - .5, Z - .5); vy = pick(v, X - .5, Y, Z - .5); vz = pick(w, X - .5, Y - .5, Z)
                mx, my, mz = X - .5 * s * vx, Y - .5 * s * vy, Z - .5 * s * vz
                vx = pick(u, mx, my - .5, mz - .5); vy = pick(v, mx - .5, my, mz - .5); vz = pick(w, mx - .5, my - .5, mz)
                one[i, j, k] = pick(a, X - s * vx - ox, Y - s * vy - oy, Z - s * vz - oz)
    out = np.empty_like(a)
    for i in prange(nx):
        for j in range(ny):
            for k in range(nz):
                X, Y, Z = i + ox, j + oy, k + oz
                vx = pick(u, X, Y - .5, Z - .5); vy = pick(v, X - .5, Y, Z - .5); vz = pick(w, X - .5, Y - .5, Z)
                back = pick(one, X + s * vx - ox, Y + s * vy - oy, Z + s * vz - oz)
                r = one[i, j, k] + .5 * (a[i, j, k] - back)
                px = min(max(X - s * vx - ox, 0.0), nx - 1.001); py = min(max(Y - s * vy - oy, 0.0), ny - 1.001); pz = min(max(Z - s * vz - oz, 0.0), nz - 1.001)
                I, J, K = int(px), int(py), int(pz)
                lo = 1e30; hi = -1e30
                for p in range(2):
                    for q in range(2):
                        for t in range(2):
                            c = a[I + p, J + q, K + t]
                            lo = min(lo, c); hi = max(hi, c)
                out[i, j, k] = min(max(r, lo), hi)
    return out


class Air:
    def __init__(self, n, h, floor):
        self.n, self.h, self.floor = n, h, floor
        nx, ny, nz = n
        self.u = np.zeros((nx + 1, ny, nz), np.float32); self.v = np.zeros((nx, ny + 1, nz), np.float32); self.w = np.zeros((nx, ny, nz + 1), np.float32)
        ex = -4 * np.sin(np.arange(1, nx + 1) * np.pi / (2 * nx)) ** 2
        ey = -4 * np.sin(np.arange(1, ny + 1) * np.pi / (2 * ny)) ** 2
        ez = -4 * np.sin((np.arange(nz) + .5) * np.pi / (2 * nz)) ** 2 if floor else -4 * np.sin(np.arange(1, nz + 1) * np.pi / (2 * nz)) ** 2
        self.e = (ex[:, None, None] + ey[None, :, None] + ez[None, None, :]).astype(np.float32)

    def settle(self, swell):
        """Makes the flow leave every cell as fast as it enters, except where gas swells (`swell`, 1/s)."""
        u, v, w, h = self.u, self.v, self.w, self.h
        if self.floor: w[:, :, 0] = 0
        d = (np.diff(u, axis=0) + np.diff(v, axis=1) + np.diff(w, axis=2)) * h - swell * h * h
        zt = dict(type=4) if self.floor else dict(type=2)
        q = sf.dstn(d, type=2, axes=(0, 1), workers=-1)
        q = sf.dct(q, axis=2, workers=-1, **zt) if self.floor else sf.dst(q, axis=2, workers=-1, **zt)
        q /= self.e
        q = sf.idct(q, axis=2, workers=-1, **zt) if self.floor else sf.idst(q, axis=2, workers=-1, **zt)
        p = sf.idstn(q, type=2, axes=(0, 1), workers=-1).astype(np.float32)
        P = np.pad(p, 1)
        P[0] = -P[1]; P[-1] = -P[-2]; P[:, 0] = -P[:, 1]; P[:, -1] = -P[:, -2]; P[:, :, -1] = -P[:, :, -2]
        P[:, :, 0] = P[:, :, 1] if self.floor else -P[:, :, 1]
        u -= np.diff(P[:, 1:-1, 1:-1], axis=0) / h; v -= np.diff(P[1:-1, :, 1:-1], axis=1) / h; w -= np.diff(P[1:-1, 1:-1, :], axis=2) / h

    def push(self, fx, fy, fz, dt):
        self.u[1:-1] += .5 * dt * (fx[1:] + fx[:-1]); self.v[:, 1:-1] += .5 * dt * (fy[:, 1:] + fy[:, :-1]); self.w[:, :, 1:-1] += .5 * dt * (fz[:, :, 1:] + fz[:, :, :-1])

    def middle(self):
        return .5 * (self.u[1:] + self.u[:-1]), .5 * (self.v[:, 1:] + self.v[:, :-1]), .5 * (self.w[:, :, 1:] + self.w[:, :, :-1])

    def curls(self, k):
        """Gives back the small whirls the grid smears out (vorticity confinement)."""
        a, b, c = self.middle(); h = self.h
        g = lambda f, ax: np.gradient(f, h, axis=ax)
        ox, oy, oz = g(c, 1) - g(b, 2), g(a, 2) - g(c, 0), g(b, 0) - g(a, 1)
        m = np.sqrt(ox * ox + oy * oy + oz * oz)
        nx, ny, nz = np.gradient(m, h); q = 1 / (np.sqrt(nx * nx + ny * ny + nz * nz) + 1e-4)
        nx *= q; ny *= q; nz *= q
        return k * h * (ny * oz - nz * oy), k * h * (nz * ox - nx * oz), k * h * (nx * oy - ny * ox)

    def move(self, dt):
        s = dt / self.h; u, v, w = self.u, self.v, self.w
        self.u, self.v, self.w = carry(u, u, v, w, s, 0., .5, .5), carry(v, u, v, w, s, .5, 0., .5), carry(w, u, v, w, s, .5, .5, 0.)

    def take(self, a, dt):
        return carry(a, self.u, self.v, self.w, dt / self.h, .5, .5, .5)


def lumps(rng, n, grain):
    """Smooth random numbers about 0, spread 1, with lumps of `grain` cells and finer ones on top."""
    out = np.zeros(n, np.float32)
    for g, a in ((grain, 1.), (grain / 2, .6), (grain / 4, .35)):
        f = gaussian_filter(rng.standard_normal(n).astype(np.float32), g / 2.5, mode='wrap')
        out += a * f / f.std()
    return out / out.std()


@njit(fastmath=True)
def splat(grid, px, py, pz, wide, mass):
    """Adds soft round blobs (cells) to the grid."""
    nx, ny, nz = grid.shape
    for m in range(len(px)):
        s = wide[m]; R = int(2.2 * s) + 1; q = mass[m] / (s * s * s * 15.75)
        for i in range(max(0, int(px[m]) - R), min(nx, int(px[m]) + R + 1)):
            a = (i + .5 - px[m]) ** 2
            for j in range(max(0, int(py[m]) - R), min(ny, int(py[m]) + R + 1)):
                b = a + (j + .5 - py[m]) ** 2
                for k in range(max(0, int(pz[m]) - R), min(nz, int(pz[m]) + R + 1)):
                    grid[i, j, k] += q * math.exp(-.5 * (b + (k + .5 - pz[m]) ** 2) / (s * s))


class Spray:
    """Water or earth thrown up in fingers: each clot flies its own path (drag and gravity) and sheds a little mist as it goes."""
    def __init__(self, kind, rng):
        water = kind == 'water'
        fingers, each = (34, 520) if water else (22, 300)
        p = []
        for f in range(fingers):
            k = rng.uniform(0, 1) ** (.75 if water else .5); a = rng.uniform(0, 2 * np.pi)
            lean = k * (.55 if water else 1.05); speed = (rng.uniform(30, 66) * (1 - .4 * k)) if water else rng.uniform(26, 62) * (1 - .25 * k)
            heavy = rng.lognormal(-.2, .7); thin = .02 if water else .028
            u = rng.uniform(0, 1, each) ** .7                       # along the finger: the tip is fastest
            sp = speed * (.18 + .82 * u); th = lean + rng.normal(0, thin, each) * (1.4 - u); az = a + rng.normal(0, thin, each) * (1.4 - u) / max(math.sin(lean), .15)
            p.append(np.stack([sp * np.sin(th) * np.cos(az), sp * np.sin(th) * np.sin(az), sp * np.cos(th), .45 + .5 * u, heavy * rng.lognormal(0, .8, each) * (1.3 - .9 * u)], 1))
        ring = 1500 if water else 900                               # the low skirt that runs outward
        a = rng.uniform(0, 2 * np.pi, ring); sp = rng.uniform(5, 24, ring) * (1 + .25 * np.sin(a * 7 + 1) + .2 * np.sin(a * 13))
        p.append(np.stack([sp * np.cos(a), sp * np.sin(a), rng.uniform(.5, 8, ring), np.full(ring, .9), rng.lognormal(0, .5, ring) * .9], 1))
        self.p = np.concatenate(p); self.start = rng.normal(0, 1.5 if water else 1.3, (len(self.p), 2)); self.water = water
        self.wob = rng.normal(0, 1, (len(self.p), 3)); self.rng = rng; self.rough = None

    def grid(self, n, h, t):
        vx, vy, vz, drag, mass = self.p.T
        e = (1 - np.exp(-drag * t)) / drag
        g = np.zeros(n, np.float32)
        for mist in (0, 1):                                         # heavy drops fall back; the mist they shed hangs and thins
            fall = 9.8 if not mist else 1.6 if self.water else 1.2
            z = (vz + fall / drag) * e * (.8 if mist else 1) - fall * t / drag
            wide = .5 + 1.15 * np.sqrt(t) if mist else .38 + .28 * np.sqrt(t)
            left = mass * ((.42 * math.exp(-t / 2.6) * (1 - math.exp(-t / .3))) if mist else 1 / (1 + (t / 1.4) ** 2))
            left = left * np.clip((z + 1.2) / 1.2, 0, 1)
            swirl = self.wob * (.35 * t if mist else .12 * t)
            on = left > .01
            px = (self.start[:, 0] + vx * e + swirl[:, 0]) / h + n[0] / 2; py = (self.start[:, 1] + vy * e + swirl[:, 1]) / h + n[1] / 2; pz = (z + swirl[:, 2] * .5) / h
            splat(g, px[on], py[on], pz[on], np.full(on.sum(), max(wide / h, .7)), (left * (.65 if self.water else .9) / h ** 3)[on])
            if mist:
                if self.rough is None: self.rough = np.clip(.75 + .6 * lumps(self.rng, n, 7.0 / h), .06, 2.2)
                g *= np.roll(self.rough, int(2.0 * t / h), axis=2)
                heavy_g += g; g = heavy_g
            else: heavy_g, g = g, np.zeros(n, np.float32)
        return np.minimum(g, 3.0)


def simulate(kind, res):
    way = WAYS[kind]; rng = np.random.default_rng(way['seed'])
    h = max(way['box'][:2]) / res
    n = tuple(int(round(b / h)) for b in way['box'])
    air = Air(n, h, kind != 'air')
    c = [(np.arange(m) + .5) * h for m in n]
    x = (c[0] - n[0] * h / 2)[:, None, None]; y = (c[1] - n[1] * h / 2)[None, :, None]; z = (c[2] - (n[2] * h / 2 if kind == 'air' else 0))[None, None, :]
    soot = np.zeros(n, np.float32); dust = np.zeros(n, np.float32); heat = np.zeros(n, np.float32)
    grain = lumps(rng, n, 5.0 / h)
    if kind != 'water':
        lift0 = 0 if kind == 'air' else 2.0
        r = np.sqrt(x * x + y * y + (z - lift0) ** 2)
        ball = np.clip(((6.0 if kind == 'air' else 6.8) + 1.3 * grain - r) / 1.4, 0, 1)
        heat[:] = ball * np.clip(1.0 + .35 * lumps(rng, n, 3.0 / h), .2, 1.6); soot[:] = ball
        # Jets: pieces of the case tear holes and drag burning gas out with them.
        for _ in range(16):
            a = rng.uniform(0, 2 * np.pi); e = rng.uniform(-1.2, 1.3) if kind == 'air' else rng.uniform(.15, 1.4)
            d = (math.cos(a) * math.cos(e), math.sin(a) * math.cos(e), math.sin(e)); far = rng.uniform(5, 12); fat = rng.uniform(1.0, 2.0)
            along = x * d[0] + y * d[1] + (z - lift0) * d[2]
            off = np.sqrt(np.maximum(r * r - along * along, 0))
            jet = np.clip((fat * (1 - .5 * along / far) + .5 * grain - off) / .8, 0, 1) * (along > 0) * (along < far)
            heat[:] = np.maximum(heat, jet * .95); soot[:] = np.maximum(soot, jet * .9)
        if kind == 'ground':
            flat = np.sqrt(x * x + y * y)
            dust[:] = .45 * np.clip((11 + 3 * grain - flat) / 2, 0, 1) * (z < 1.3 + .5 * grain)
    kick = [lumps(rng, n, 6.0 / h) for _ in range(3)]
    fade = np.clip(1 + .75 * lumps(rng, n, 3.6 / h), .15, 3.2)       # some of the gas burns out early: dark cracks between the flames
    throw = Spray(kind, rng) if kind != 'air' else None
    if kind == 'water':
        for i in range(FRAMES):
            t = way['secs'] * (i / (FRAMES - 1)) ** 1.75 + .03
            yield i, t, soot, throw.grid(n, h, t), heat, h
        return
    times = way['secs'] * (np.arange(FRAMES) / (FRAMES - 1)) ** 1.75 + .03
    t = 0.; done = 0
    while done < FRAMES:
        fast = max(np.abs(air.u).max(), np.abs(air.v).max(), np.abs(air.w).max(), 1.)
        dt = min(2.2 * h / fast, .06, times[done] - t if times[done] - t > 1e-5 else .06)
        air.move(dt); soot, dust, heat = air.take(soot, dt), air.take(dust, dt), air.take(heat, dt)
        fade = air.take(fade, dt)
        fx, fy, fz = air.curls(way['curl'])
        fz = fz + way['lift'] * heat * 2.2 - .35 * np.minimum(soot + dust, 2)
        gust = 75 * math.exp(-t / .3) + 2.5 * math.exp(-t / 3)
        body = np.clip(soot + heat, 0, 1)
        fx = fx + gust * kick[0] * body; fy = fy + gust * kick[1] * body; fz = fz + gust * kick[2] * body
        swell = 26 * math.exp(-(t / .13) ** 1.3) * np.clip(heat, 0, 1.2) * (1 + .5 * grain)
        swell = np.maximum(swell, -5)
        air.push(fx, fy, fz, dt)
        air.settle(np.asarray(swell, np.float32))
        slow = math.exp(-dt * .8)
        air.u *= slow; air.v *= slow; air.w *= slow
        heat -= dt * way['cool'] * fade * (.75 * heat + 1.5 * heat ** 3); np.maximum(heat, 0, out=heat)
        soot += dt * .9 * np.clip(heat, 0, 1) * np.clip(soot, 0, 1)
        t += dt
        if t >= times[done] - 1e-4:
            yield done, t, soot, dust + throw.grid(n, h, t) if throw else dust, heat, h
            done += 1


def glass(line, axis, back):
    """How much light is left at each cell, coming along `axis` (from the far end if `back`)."""
    if back: line = np.flip(line, axis)
    s = np.cumsum(line, axis) - .5 * line
    return np.flip(s, axis) if back else s


def draw(kind, soot, dust, heat, h, cx, cz, span):
    """One frame, seen level along +y: cover, heat, light from above, right, left and the viewer's side."""
    thick = (soot * .34 + dust * (.30 if kind != 'water' else .42)) * h
    lit = []
    for axis, back in ((2, True), (0, True), (0, False), (1, False)):
        s = glass(thick, axis, back)
        lit.append(.62 * np.exp(-s) + .38 * np.exp(-.22 * s))       # straight light and light passed on from grain to grain
    before = glass(thick, 1, False)
    share = np.exp(-before) * (1 - np.exp(-thick))
    cover = 1 - np.exp(-thick.sum(1))
    glow = np.clip(heat, 0, 1.4)
    fire = (np.exp(-before * (1.3 if kind == 'air' else .9)) * glow ** 2.2 * h * .5).sum(1)
    planes = [cover, 1 - np.exp(-fire * 1.15)] + [(share * l).sum(1) / np.maximum(share.sum(1), 1e-4) for l in lit]
    out = []
    nx, nz = cover.shape
    q = (np.arange(CELL) + .5) / CELL - .5
    X = (cx + q * span) / h - .5 + nx / 2; Z = (cz - q * span) / h - .5
    from scipy.ndimage import map_coordinates
    A, B = np.meshgrid(X, Z)
    solid = np.maximum(gaussian_filter(cover, 2.5), 1e-4)
    for i, p in enumerate(planes):
        if i >= 2: p = np.where(cover > .02, p, gaussian_filter(p * cover, 2.5) / solid)    # no dark rim where there is no smoke to light
        out.append(map_coordinates(p, [A, B], order=3, mode='constant' if i < 2 else 'nearest').clip(0, 1))
    edge = np.clip((.5 - np.abs(q)) * 22, 0, 1)
    if kind == 'air': m = np.outer(edge, edge)
    else: m = np.outer(np.where(q > 0, 1, edge), edge)
    out[0] *= m; out[1] *= m
    return out


def bake(kind, res, out):
    kept = []
    for i, t, soot, dust, heat, h in simulate(kind, res):
        mass = (soot + dust).sum(1); nx, nz = mass.shape
        xs = np.abs((np.arange(nx) + .5) - nx / 2) * h; zs = (np.arange(nz) + .5) * h
        on = mass * h > .10
        wide = xs[on.any(1)].max() + 1.5 * h; top = zs[on.any(0)].max() + 1.5 * h; low = zs[on.any(0)].min() - 1.5 * h
        if kind == 'air': cz = (top + low) / 2; span = max(2 * wide, top - low)
        else: span = max(2 * wide, top); cz = span / 2
        kept.append((t, soot.copy().astype(np.float16), dust.copy().astype(np.float16), heat.copy().astype(np.float16), cz, span * 1.04, h))
        if i % 8 == 0: print(kind, i, f'{t:.2f} s, {span:.0f} m, heat {heat.max():.2f}', flush=True)
    spans = gaussian_filter(np.array([k[5] for k in kept]), 1.0, mode='nearest'); spans = np.maximum(spans, [k[5] * .97 for k in kept])
    czs = spans / 2 if kind != 'air' else gaussian_filter(np.array([k[4] for k in kept]), 1.0, mode='nearest')
    one = np.zeros((GRID * CELL, GRID * CELL, 4), np.uint8); two = one.copy(); one[..., 3] = two[..., 3] = 255
    for i, (t, soot, dust, heat, _, _, h) in enumerate(kept):
        p = draw(kind, soot.astype(np.float32), dust.astype(np.float32), heat.astype(np.float32), h, 0, czs[i], spans[i])
        r, c = divmod(i, GRID); at = (slice(r * CELL, (r + 1) * CELL), slice(c * CELL, (c + 1) * CELL))
        for k in range(3): one[at][..., k] = (p[k] * 255 + .5).astype(np.uint8); two[at][..., k] = (p[3 + k] * 255 + .5).astype(np.uint8)
    out.mkdir(parents=True, exist_ok=True)
    from PIL import Image
    Image.fromarray(one[..., :3]).save(out / f'{kind}-1.png'); Image.fromarray(two[..., :3]).save(out / f'{kind}-2.png')
    mid = WAYS[kind]['box'][2] / 2 if kind == 'air' else 0
    json.dump(dict(t=[round(float(k[0]), 3) for k in kept], span=[round(float(s), 2) for s in spans], up=[round(float(c - mid), 2) for c in czs]), open(out / f'{kind}.json', 'w'))


def pack(folder, content):
    """Writes content/fx/blasts.bin (BC7, six pictures, mip levels 2048 to 64, zlib) and blasts.json (when each frame is due, its size and height)."""
    import etcpak
    from PIL import Image
    par = etcpak.BC7CompressBlockParams(); par.m_uber_level = 2; par.m_perceptual = False
    levels = [[] for _ in range(6)]
    for kind in WAYS:
        for part in (1, 2):
            img = np.asarray(Image.open(folder / f'{kind}-{part}.png').convert('RGBA'))
            for l in range(6):
                levels[l].append(etcpak.compress_bc7(np.ascontiguousarray(img).tobytes(), img.shape[1], img.shape[0], par))
                q = img.astype(np.uint16); img = ((q[0::2, 0::2] + q[1::2, 0::2] + q[0::2, 1::2] + q[1::2, 1::2] + 2) >> 2).astype(np.uint8)
    raw = b''.join(b''.join(l) for l in levels)
    content.mkdir(parents=True, exist_ok=True)
    (content / 'blasts.bin').write_bytes(zlib.compress(raw, 9))
    (content / 'blasts.json').write_text(json.dumps({k: json.load(open(folder / f'{k}.json')) for k in WAYS}) + '\n')
    print(f'{len(raw) / 2**20:.1f} MB on the chip, file {(content / "blasts.bin").stat().st_size / 2**20:.1f} MB')


if __name__ == '__main__':
    if sys.argv[1] == 'pack':
        pack(Path(sys.argv[2]), Path(sys.argv[3])); sys.exit()
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    res = int(args.pop(args.index(sys.argv[sys.argv.index('--res') + 1]))) if '--res' in sys.argv else 160
    for kind in args[1:] or list(WAYS):
        bake(kind, res, Path(args[0]))
