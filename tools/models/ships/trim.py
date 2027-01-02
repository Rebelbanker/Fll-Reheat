"""Paints the one picture set that every ship shares: near-white surface detail, to be multiplied by the paint colour in the vertex colours.

  python trim.py OUTDIR      -> trim_base.png, trim_normal.png, trim_orm.png (2048 x 2048)

ROWS says where each kind of surface lies; every row repeats along the ship and mirrors up and down without a seam.
"""
import sys, numpy as np
from PIL import Image
N = 2048
#        y px, height px, metres high, metres for the whole width
ROWS = {'hull': (0, 512, 8.0, 32.0), 'wall': (512, 384, 3.0, 16.0), 'deck': (896, 384, 6.0, 32.0), 'window': (1280, 128, 1.25, 20.0),
        'grille': (1408, 128, 1.5, 24.0), 'plain': (1536, 192, 3.0, 32.0), 'lattice': (1728, 128, 2.0, 32.0), 'marks': (1856, 192, 2.0, 21.33)}

def noise(h, w, fy, fx, seed, octaves=4):
    """Smooth noise that repeats in x and, mirrored, in y."""
    r = np.random.default_rng(seed); out = np.zeros((h, w)); amp = 1; tot = 0
    for o in range(octaves):
        ny, nx = max(2, min(h, fy << o)), max(2, min(w, fx << o)); g = r.random((ny + 1, nx)); g = np.concatenate([g, g[:, :1]], 1)
        y = np.linspace(0, ny, h, endpoint=False); x = np.linspace(0, nx, w, endpoint=False)
        iy, ix = y.astype(int), x.astype(int); ty, tx = y - iy, x - ix
        ty, tx = (ty * ty * (3 - 2 * ty))[:, None], (tx * tx * (3 - 2 * tx))[None]
        a = g[iy][:, ix] * (1 - tx) + g[iy][:, ix + 1] * tx; b = g[iy + 1][:, ix] * (1 - tx) + g[iy + 1][:, ix + 1] * tx
        out += amp * (a * (1 - ty) + b * ty); tot += amp; amp *= .55
    return out / tot

def streaks(h, w, n, seed, lmin, lmax, wmax=5):
    """Rust and dirt running down from points: 0 to 1."""
    r = np.random.default_rng(seed); out = np.zeros((h, w))
    for _ in range(n):
        x, y0, L, wd, a = r.integers(w), int(r.random() ** 2.2 * h * .6), r.uniform(lmin, lmax), r.uniform(1, wmax), r.uniform(.25, 1)
        ys = np.arange(y0, min(h, int(y0 + L))); xs = np.arange(-12, 13)
        t = (ys - y0) / L; prof = np.exp(-(xs[None] / (wd * (1 - .5 * t[:, None]))) ** 2) * (a * (1 - t) ** 1.3)[:, None]
        out[np.ix_(ys, (x + xs) % w)] = np.maximum(out[np.ix_(ys, (x + xs) % w)], prof)
    return out

def make(out):
    col = np.full((N, N, 3), .80); hgt = np.zeros((N, N)); rough = np.full((N, N), .62); metal = np.zeros((N, N)); ao = np.ones((N, N)); scale = np.ones((N, N))
    rust = np.array([.42, .22, .11])
    def put(name, c, h, r, m=0, a=None):
        y, H, mh, mw = ROWS[name]; s = slice(y, y + H)
        col[s] = c; hgt[s] = h; rough[s] = r; metal[s] = m; scale[s] = N / mw
        if a is not None: ao[s] = a
    def base(H, seed, lo=.06):
        return .80 + lo * (noise(H, N, 4, 16, seed) - .5) * 2 + .03 * (noise(H, N, 24, 200, seed + 1, 2) - .5) * 2
    def seams(H, mh, mw, ph, pw, width=2.2):
        y = np.arange(H) * mh / H; x = np.arange(N) * mw / N; k = np.minimum(y % ph, ph - y % ph) * H / mh
        band = (y // ph).astype(int); X = x[None] + (band % 2)[:, None] * pw / 2; v = np.minimum(X % pw, pw - X % pw) * N / mw
        return np.maximum(np.exp(-(k / width) ** 2)[:, None] * np.ones(N)[None], np.exp(-(v / width) ** 2)), y, X
    # hull side: plates 2 m x 8 m, frames showing through as shallow dents, streaks from the deck edge
    H, mh, mw = 512, 8, 32; s, y, X = seams(H, mh, mw, 2, 8)
    dent = np.sin(np.pi * ((X * 1) % 1)) ** 2 * np.sin(np.pi * ((y[:, None] / 2) % 1)) ** 2 * (.5 + noise(H, N, 6, 32, 5))
    st = streaks(H, N, 110, 3, 60, 360); g = base(H, 1, .07) - .05 * s * .8
    c = g[..., None] * np.array([1, 1, 1]); salt = np.clip(noise(H, N, 3, 40, 9) - .52, 0, 1) * .5
    c = c * (1 - .38 * st[..., None]) + rust * .38 * st[..., None]; c += salt[..., None] * .18
    put('hull', c, .004 * s - .012 * dent, .55 + .2 * (noise(H, N, 8, 60, 11) - .5) + .18 * st)
    # superstructure wall: 1.5 m x 4 m plates, conduits, small fittings, fine streaks
    H, mh, mw = 384, 3, 16; s, y, X = seams(H, mh, mw, 1.5, 4, 1.6); r = np.random.default_rng(21)
    h = .003 * s - .006 * np.sin(np.pi * (X % 1)) ** 2 * np.sin(np.pi * ((y[:, None] / 1.5) % 1)) ** 2; dark = np.zeros((H, N))
    for _ in range(12):                                            # vertical pipes and cable runs
        x0, w0 = r.integers(N), r.integers(3, 8); xs = (x0 + np.arange(-w0, w0 + 1)) % N; h[:, xs] += .03 * np.sqrt(1 - (np.arange(-w0, w0 + 1) / (w0 + .5)) ** 2); dark[:, (x0 + w0 + np.arange(1, 5)) % N] = .3
    for _ in range(46):                                            # boxes, lamps, covers
        x0, y0, w0, h0 = r.integers(N), r.integers(20, H - 70), r.integers(8, 34), r.integers(8, 40); xs = (x0 + np.arange(w0)) % N
        h[np.ix_(np.arange(y0, y0 + h0), xs)] += r.uniform(.01, .05); dark[np.ix_(np.arange(y0 + h0, y0 + h0 + 5), xs)] = .45
    st = streaks(H, N, 120, 23, 30, 200, 3); g = base(H, 24, .04) - .05 * s
    c = g[..., None] * (1 - .30 * st[..., None]) + rust * .30 * st[..., None]; c *= 1 - dark[..., None] * .5
    put('wall', c, h, .56 + .15 * st, 0, 1 - dark)
    # deck: worn paint, weld seams, tie-downs, traffic wear
    H, mh, mw = 384, 6, 32; s, y, X = seams(H, mh, mw, 2, 6, 1.5); w = noise(H, N, 5, 30, 31); w2 = noise(H, N, 40, 260, 33, 3)
    g = .80 + .16 * (w - .5) * 2 + .10 * (w2 - .5) * 2 - .10 * s; c = g[..., None] * np.ones(3); wear = np.clip(w - .62, 0, 1)[..., None] * 1.1; c = c * (1 - wear) + np.array([.72, .74, .76]) * wear
    put('deck', c, .003 * s + .0015 * w2, .86 - .12 * w)
    # bridge windows: 0.8 m panes in frames
    H, mh, mw = 128, 1.25, 20; x = (np.arange(N) * mw / N) % .8; y = np.arange(H) * mh / H
    pane = (np.minimum(x, .8 - x) > .06)[None] & ((y > .16) & (y < 1.09))[:, None]; sky = np.linspace(.20, .07, H)[:, None]
    g = np.where(pane, sky, .80); put('window', g[..., None] * np.where(pane[..., None], np.array([.8, 1, 1.1]), 1), np.where(pane, -.05, 0), np.where(pane, .07, .55), np.where(pane, .35, 0))
    # grilles and louvres
    H, mh, mw = 128, 1.5, 24; x = (np.arange(N) * mw / N) % 1.5; y = np.arange(H) * mh / H; lou = (y * 8) % 1
    inn = (np.minimum(x, 1.5 - x) > .1)[None] & (np.minimum(y, 1.5 - y) > .1)[:, None]
    g = np.where(inn, .22 + .45 * lou[:, None], .78); put('grille', g[..., None] * np.ones(3), np.where(inn, -.03 + .04 * lou[:, None], 0), .7, 0, np.where(inn, .5 + .5 * lou[:, None], 1))
    # plain paint for guns, masts and small parts
    H = 192; st = streaks(H, N, 60, 41, 20, 90, 3); g = base(H, 42, .05); put('plain', g[..., None] * (1 - .2 * st[..., None]) + rust * .2 * st[..., None], .0015 * noise(H, N, 20, 200, 44), .52 + .1 * st)
    # open steelwork seen as bright bars over dark: radar faces
    H, mh, mw = 128, 2, 32; x = np.arange(N) * mw / N; y = np.arange(H) * mh / H; a = np.minimum(x % .25, .25 - x % .25); b = np.minimum(y % .25, .25 - y % .25)
    bar = np.maximum(np.exp(-(a / .03) ** 2)[None], np.exp(-(b / .03) ** 2)[:, None]); g = .40 + .45 * bar; put('lattice', g[..., None] * np.ones(3), .03 * bar, .5, .2, .4 + .6 * bar)
    # marks: white cells 2 m square, two per thing: 0-9, then a full white cell
    from PIL import ImageDraw, ImageFont
    im = Image.new('L', (N, 192), 0); d = ImageDraw.Draw(im); f = ImageFont.load_default(200)
    for i in range(10): d.text((i * 192 + 96, 96), str(i), 255, f, anchor='mm')
    d.rectangle((1920, 0, 2048, 192), fill=255)
    put('marks', np.repeat((np.asarray(im) / 255 * .8)[..., None], 3, 2), 0, .6)
    gx = np.zeros((N, N)); gy = np.zeros((N, N))                   # green-up normals, row by row
    for y, H, _, _ in ROWS.values():
        h = hgt[y:y + H]; gx[y:y + H] = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) / 2; p = np.pad(h, ((1, 1), (0, 0)), 'edge'); gy[y:y + H] = (p[2:] - p[:-2]) / 2
    n = np.dstack([-gx * scale, gy * scale, np.ones((N, N))]); n /= np.linalg.norm(n, axis=2, keepdims=True)
    sv = lambda a, f: Image.fromarray((np.clip(a, 0, 1) * 255 + .5).astype('uint8')).save(f'{out}/{f}.png')
    sv(col, 'trim_base'); sv(n * .5 + .5, 'trim_normal'); sv(np.dstack([ao, rough, metal]), 'trim_orm')
if __name__ == '__main__': make(sys.argv[1])
