"""Shapes for ships, written in numbers: hulls from station lines, deckhouses, masts, guns, launchers, radars.

Axes as in the shared kit: +X starboard, +Y forward, +Z up, metres, waterline z = 0, mid length y = 0.
A Ship collects faces for one distance version (d = 2 near, 1 middle, 0 far) and turns them into one mesh with the shared trim
picture (trim.py) and paint x baked shade in the vertex colours. Positions are given as metres from the bow: s.bow(29).
"""
import math, random, sys, os
import bpy, numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from trim import ROWS, N

def lin(h):
    c = [int(h[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    return np.array([((v + .055) / 1.055) ** 2.4 if v > .04045 else v / 12.92 for v in c])
K = 1 / lin('#cccccc')[0]                                   # the trim's mean brightness, taken out again
PAINT = {k: lin(v) * K for k, v in {
    'grey': '#87919a', 'dark': '#3b4045', 'deck': '#74443a', 'pad': '#50555a', 'black': '#202225', 'bottom': '#5a2a24', 'white': '#d8dad6',
    'glass': '#cccccc', 'radome': '#c9ccc6', 'lattice': '#8d979f', 'steel': '#6d7377', 'red': '#9c2a20', 'yellow': '#c29a34', 'canvas': '#4c5340',
    'orange': '#b5501f', 'blue': '#2f4f6b', 'navyblue': '#1f2f45', 'green': '#3d5a48', 'rngrey': '#8f999e', 'rndeck': '#555d5f', 'usgrey': '#8b949b', 'usdeck': '#4a4f54', 'cream': '#cfc8b4', 'hullblue': '#25415c', 'hullgreen': '#2d5140', 'hullred': '#7a2b22', 'hullblack': '#2b2d30', 'hatch': '#5f7a5c', 'rust': '#70483a', 'yakgreen': '#3f5f58', 'canopy': '#2c3b45', 'scorch': '#2f3235', 'scorch2': '#3c4043'}.items()}

class Ship:
    def __init__(s, length, d=2, seed=1, far=False):
        s.pal = {}; s.far = far; s.small = length * .028 if far else {2: 0, 1: .45, 0: 1.5}[d]     # the largest side of what is left out
        s.L, s.d, s.r = length, d, random.Random(seed)
        s.v, s.f, s.uv, s.col, s.sm = [], [], [], [], []
        s.M = Matrix(); s.stack = []; s.marks = []; s.parts = {}; s.name = 'hull'
    def bow(s, m): return s.L / 2 - m
    # -------- placing
    def at(s, x=0, y=0, z=0, yaw=0, pitch=0, roll=0, scale=1):
        m = Matrix.Translation((x, y, z)) @ Matrix.Rotation(math.radians(yaw), 4, 'Z') @ Matrix.Rotation(math.radians(pitch), 4, 'X') @ Matrix.Rotation(math.radians(roll), 4, 'Y') @ Matrix.Scale(scale, 4)
        s.stack.append(s.M); s.M = s.M @ m; return s
    def __enter__(s): return s
    def __exit__(s, *a): s.M = s.stack.pop()
    def mark(s, kind, x=0, y=0, z=0): s.marks.append((kind, s.M @ Vector((x, y, z))))
    class _Part:
        def __init__(p, s, name, **props): p.s, p.n, p.props = s, name, props
        def __enter__(p):
            s = p.s; p.old = (s.v, s.f, s.uv, s.col, s.sm, s.M); s.v, s.f, s.uv, s.col, s.sm = [], [], [], [], []
            p.home = s.M; s.M = Matrix(); return s
        def __exit__(p, *a):
            s = p.s; s.parts[p.n] = (s.v, s.f, s.uv, s.col, s.sm, p.home, p.props); s.v, s.f, s.uv, s.col, s.sm, s.M = p.old
    class _Plain:
        def __init__(p, s): p.s = s
        def __enter__(p): return p.s
        def __exit__(p, *a): pass
    def part(s, name, **props):
        """A turning part. The game only turns radars, so the rest stays in the one mesh, as does everything in the far versions."""
        if not props.get('spin') or s.d == 0: return Ship._Plain(s)
        return Ship._Part(s, f'ctl_{name}_{1 + sum(k.startswith(f"ctl_{name}_") for k in s.parts)}', **props)
    # -------- faces
    def face(s, pts, uvs, paint, smooth=False, thin=None):
        """thin: radius (m) of a rod, which the game keeps at least a pixel wide (goes into the colour's fourth number)."""
        c = PAINT[s.pal.get(paint, paint)] if isinstance(paint, str) else paint; c = (*c[:3], 1 if thin is None or thin > .125 else max(.02, thin / .25)); i = len(s.v); s.v += [tuple(s.M @ Vector(p)) for p in pts]
        s.f.append(tuple(range(i, i + len(pts)))); s.uv.append(uvs); s.col.append(c); s.sm.append(smooth)
    def quad(s, a, b, c, d, paint='grey', row='plain', u0=None, cell=None, smooth=False):
        """a b along the bottom, c d back along the top, seen from outside anticlockwise; the picture's top edge lies along d c."""
        a, b, c, d = (np.array(p, float) for p in (a, b, c, d)); y0, hp, mh, mw = ROWS[row]
        w = max(np.linalg.norm(b - a), np.linalg.norm(c - d)); h = max(np.linalg.norm(d - a), np.linalg.norm(c - b))
        if w < 1e-4 or h < 1e-4 or (s.far and max(w, h) < s.small * .6): return
        u0 = s.r.random() * mw if u0 is None else u0
        cell = cell or (3.0 if s.d == 2 else 9.0 if s.d == 1 else 1e9)
        nu = max(1, math.ceil(w / cell)); cuts = {0.0, h} | {k * mh for k in range(1, int(h / mh + .999)) if k * mh < h - .02}
        if s.d == 0: cuts = {0.0, h}
        cs = sorted(cuts); t = []
        for p, q in zip(cs, cs[1:]):
            n = max(1, math.ceil((q - p) / cell)); t += [p + (q - p) * k / n for k in range(n)]
        t.append(h); P = lambda i, e: (1 - e / h) * ((1 - i / nu) * d + i / nu * c) + e / h * ((1 - i / nu) * a + i / nu * b)
        for e0, e1 in zip(t, t[1:]):
            k = int((e0 + e1) / 2 / mh) if s.d else 0
            fv = lambda e: min(1, max(0, (e - k * mh) / mh)) if k % 2 == 0 else 1 - min(1, max(0, (e - k * mh) / mh))
            V = lambda e: 1 - (y0 + 3 + fv(e) * (hp - 6)) / N
            for i in range(nu):
                ua, ub = (u0 + w * i / nu) / mw, (u0 + w * (i + 1) / nu) / mw
                s.face([P(i, e1), P(i + 1, e1), P(i + 1, e0), P(i, e0)], [(ua, V(e1)), (ub, V(e1)), (ub, V(e0)), (ua, V(e0))], paint, smooth)
    # -------- solids
    def prism(s, bot, top, z0, z1, paint='grey', row='wall', roof='grey', roofrow='deck', floor=False):
        """Walls between two outlines (x, y), anticlockwise seen from above."""
        if max(max(p[0] for p in bot) - min(p[0] for p in bot), max(p[1] for p in bot) - min(p[1] for p in bot), z1 - z0) < s.small: return
        if s.far: R = lambda q: [(f(p[0] for p in q), g(p[1] for p in q)) for f, g in ((min, min), (max, min), (max, max), (min, max))]; bot, top, floor = R(bot), R(top), False
        n = len(bot); B = [(x, y, z0) for x, y in bot]; T = [(x, y, z1) for x, y in top]
        for i in range(n): s.quad(B[i], B[(i + 1) % n], T[(i + 1) % n], T[i], paint, row)
        if roof: s.cap(T, roof, roofrow)
        if floor: s.cap(B[::-1], paint, 'plain')
    def cap(s, P, paint, row='deck'):
        y0, hp, mh, mw = ROWS[row]; xs = [p[0] for p in P]; ys = [p[1] for p in P]
        if len(P) == 4: s.quad(P[0], P[1], P[2], P[3], paint, row); return
        c = np.mean(np.array(P), 0); x0, yy = min(xs), min(ys); k = min(1, mh / max(max(xs) - x0, .1))
        q = lambda p: ((p[1] - yy) * k / mw, 1 - (y0 + 3 + min(1, (p[0] - x0) * k / mh) * (hp - 6)) / N)
        for i in range(len(P)):
            a, b = P[i], P[(i + 1) % len(P)]; s.face([a, b, tuple(c)], [q(a), q(b), q(c)], paint)
    def box(s, w, l, h, x=0, y=0, z=0, paint='grey', row='plain', roof=None, slope=0, front=0, back=0, floor=False):
        """Standing on z; slope leans the sides in, front and back lean the ends in (metres at the top)."""
        if max(w, l, h) < s.small or (s.far and sorted((w, l, h))[1] < s.small * .35): return
        a, b = w / 2, l / 2
        s.prism([(x - a, y - b), (x + a, y - b), (x + a, y + b), (x - a, y + b)], [(x - a + slope, y - b + back), (x + a - slope, y - b + back), (x + a - slope, y + b - front), (x - a + slope, y + b - front)], z, z + h, paint, row, roof or paint, 'deck' if roof else 'plain', floor)
    def house(s, w, y0, y1, z0, z1, x=0, cut=0, slope=.15, front=.5, back=.1, roof='deck', windows=0, paint='grey', wrap=4, fit=True, glass='glass'):
        """A deckhouse from y0 (aft) to y1 (forward), corners cut by `cut`, with a row of bridge windows `windows` metres above z0."""
        a = w / 2; c = cut
        if hasattr(s, 'zd'):                                         # a house on the weather deck follows its sheer down
            low = min(s.zd(s.L / 2 - y0), s.zd(s.L / 2 - y1)) - .05
            if low < z0 < low + 1.5: z0 = low
        ring = lambda i, f, b: [(x - a + i, y0 + b), (x + a - i, y0 + b), (x + a - i, y1 - f - c)] + ([(x + a - i - c, y1 - f), (x - a + i + c, y1 - f)] if c else []) + [(x - a + i, y1 - f - c)] if c else [(x - a + i, y0 + b), (x + a - i, y0 + b), (x + a - i, y1 - f), (x - a + i, y1 - f)]
        B, T = ring(0, 0, 0), ring(slope, front, back); s.prism(B, T, z0, z1, paint, 'wall', roof, 'deck'); n = len(B); H = z1 - z0
        if windows: s.bridge = max(getattr(s, 'bridge', (0,)), (z0 + windows + .5, x, y1, w / 2, y0))      # for the lights
        if windows and not s.far:
            hw = 1.1; f0, f1 = windows / H, (windows + hw) / H
            for i in range(1, n):                                  # every wall but the after one
                p, q = np.array((*B[i], z0), float), np.array((*B[(i + 1) % n], z0), float); pt, qt = np.array((*T[i], z1), float), np.array((*T[(i + 1) % n], z1), float)
                o = np.cross(q - p, pt - p); o = o / np.linalg.norm(o) * .05; side = i in (1, n - 1); u = 1 if not side else min(1, wrap / max(.1, np.linalg.norm(q - p)))
                e = lambda A, At, f: A + (At - A) * f + o
                a0, a1, b0, b1 = e(p, pt, f0), e(p, pt, f1), e(q, qt, f0), e(q, qt, f1)
                if side and i == 1: a0, a1 = b0 + (a0 - b0) * u, b1 + (a1 - b1) * u
                if side and i == n - 1: b0, b1 = a0 + (b0 - a0) * u, a1 + (b1 - a1) * u
                s.quad(a0, b0, b1, a1, 'glass', 'window', u0=0)
        if s.d == 2 and fit:                                       # doors, ports, vents, pipes on the two long walls
            for sx in (-1, 1):
                y = y0 + 1.2
                while y < y1 - c - 1.5:
                    k = s.r.random(); X = x + sx * (a + .02); dz = 0
                    while z0 + dz + 2.3 < z1 + .1:
                        t = (dz + 1) / H * slope
                        if k < .22: s.box(.14, .85, 1.75, X - sx * t, y, z0 + dz + .3, 'grey')
                        elif k < .6: s.port(X - sx * (dz + 1.5) / H * slope, y, z0 + dz + 1.5, sx)
                        elif k < .75: s.box(.35, 1.1, .8, X - sx * t, y, z0 + dz + .9, 'grey', 'grille')
                        elif k < .85: s.box(.5, .7, 1.1, X - sx * t, y, z0 + dz + .1, 'grey')
                        dz += 2.5; k = s.r.random()
                    y += s.r.uniform(1.3, 2.6)
        if roof and s.d == 2: s.rail([(p[0], p[1], z1) for p in T], True)
    def port(s, x, y, z, sx):
        P = [(x + sx * .03, y + .2 * math.cos(t) * -sx, z + .2 * math.sin(t)) for t in np.linspace(0, 2 * math.pi, 8, False)]
        if s.d == 2: s.cap(P[::-1] if sx > 0 and False else P, 'black', 'plain')
    def cyl(s, r0, r1, a, b, paint='grey', n=12, caps=True, row='plain', smooth=True):
        """A round bar or cone from point a to point b."""
        a, b = Vector(a), Vector(b); ax = (b - a); L = ax.length
        if L < 1e-5 or max(L, 2 * r0, 2 * r1) < s.small or (s.far and max(r0, r1) * 2 < s.small * .22) or (s.d == 0 and max(r0, r1) < .09): return
        n = n if s.d == 2 else max(4, n // 2) if s.d == 1 else max(4, n // 3) if not s.far else 4
        q = ax.to_track_quat('Z', 'Y'); ring = lambda c, r: [c + q @ Vector((r * math.cos(t), r * math.sin(t), 0)) for t in (2 * math.pi * i / n for i in range(n))]
        A, B = ring(a, r0), ring(b, r1)
        thin = max(r0, r1) if max(r0, r1) <= .125 and L > .5 else None
        for i in range(n):
            j = (i + 1) % n
            if r1 < 1e-4: s.face([A[i], A[j], b], [(0, .2), (.02, .2), (.01, .21)], paint, smooth, thin)
            elif thin: s.face([A[i], A[j], B[j], B[i]], [(0, .2), (.01, .2), (.01, .21), (0, .21)], paint, smooth, thin)
            else: s.quad(A[i], A[j], B[j], B[i], paint, row, u0=i * 2 * math.pi * r0 / n, cell=6 if s.d == 2 else 1e9, smooth=smooth)
        if caps and r0 > .06:
            s.cap(A[::-1], paint, 'plain')
        if caps and r1 > .06: s.cap(B, paint, 'plain')
    def ball(s, r, x=0, y=0, z=0, paint='radome', squash=1, lo=-90, n=16):
        if 2 * r < s.small * (.6 if s.far else 1): return
        n = n if s.d == 2 else 10 if s.d == 1 else 6 if not s.far else 4; m = max(3, n // 2) if not s.far else 2; la = [math.radians(lo + (90 - lo) * i / m) for i in range(m + 1)]
        P = lambda i, j: (x + r * math.cos(la[i]) * math.cos(2 * math.pi * j / n), y + r * math.cos(la[i]) * math.sin(2 * math.pi * j / n), z + r * squash * math.sin(la[i]))
        y0, hp, mh, mw = ROWS['plain']; V = lambda i: 1 - (y0 + 8 + (hp - 16) * (1 - i / m)) / N
        for i in range(m):
            for j in range(n):
                q = [P(i, j), P(i, j + 1), P(i + 1, j + 1), P(i + 1, j)]; w = [(j / n * .3, V(i)), ((j + 1) / n * .3, V(i)), ((j + 1) / n * .3, V(i + 1)), (j / n * .3, V(i + 1))]
                if i == m - 1: q, w = q[:3], w[:3]
                if i == 0 and lo == -90: q, w = q[1:], w[1:]
                s.face(q, w, paint, True)
    def bar(s, a, b, r=.08, paint='grey', n=4): s.cyl(r, r, a, b, paint, n, False, smooth=False)
    def rail(s, P, closed=False, h=1.05):
        """Guard rails: posts and three wires, near version only."""
        if s.d < 2: return
        Q = P + [P[0]] if closed else P
        for a, b in zip(Q, Q[1:]):
            a, b = Vector(a), Vector(b); L = (b - a).length; n = max(1, round(L / 1.8)); up = Vector((0, 0, h))
            if L < .5: continue
            for k in (1, .55): s.ribbon(a + up * k, b + up * k, .035)
            for i in range(n + 1): p = a + (b - a) * i / n; s.ribbon(p, p + up, .05)
    def ribbon(s, a, b, w, paint='grey'):
        """A thin rod of three faces."""
        ax = (b - a).normalized(); u = ax.orthogonal().normalized() * w / 2; v = ax.cross(u); o = [u, -u * .5 + v * .87, -u * .5 - v * .87]
        for i in range(3): s.face([a + o[i], a + o[(i + 1) % 3], b + o[(i + 1) % 3], b + o[i]], [(0, .2), (.01, .2), (.01, .21), (0, .21)], paint, thin=w / 2)
    def lattice(s, w0, w1, z0, z1, x=0, y=0, bays=4, r=.11, lean=0, paint='grey', d0=None, d1=None):
        """A four-legged open mast; the top is moved aft by `lean`."""
        d0, d1 = d0 or w0, d1 or w1; C = lambda i, k: Vector((x + [-1, 1, 1, -1][k % 4] * (w0 + (w1 - w0) * i / bays) / 2, y - lean * i / bays + [-1, -1, 1, 1][k % 4] * (d0 + (d1 - d0) * i / bays) / 2, z0 + (z1 - z0) * i / bays))
        if s.far and z1 - z0 < s.small: return
        if s.d == 0: s.prism([tuple(C(0, k)[:2]) for k in range(4)], [tuple(C(bays, k)[:2]) for k in range(4)], z0, z1, PAINT[paint] * .55, 'plain'); return
        for k in range(4):
            s.bar(C(0, k), C(bays, k), r * 1.5, paint)
            for i in range(bays):
                s.bar(C(i + 1, k), C(i + 1, k + 1), r, paint)
                if s.d == 2: s.bar(C(i, k), C(i + 1, k + 1), r * .8, paint); s.bar(C(i, k + 1), C(i + 1, k), r * .8, paint)
    def text(s, t, size, x, y, z, side, paint='white'):
        """Painted numbers on the hull side: side = -1 port, 1 starboard; x is the outward distance as a function (y, z)."""
        cu = bpy.data.curves.new('t', 'FONT'); cu.body = t; cu.size = size; cu.resolution_u = 3; cu.align_x = 'CENTER'; o = bpy.data.objects.new('t', cu); me = o.to_mesh()
        for p in me.polygons:
            P = [];
            for i in p.vertices: c = me.vertices[i].co; yy = y + side * c.x; zz = z + c.y; P.append((side * (x(yy, zz) + .04), yy, zz))
            s.face(P, [(.95, .03)] * len(P), paint)
        o.to_mesh_clear(); bpy.data.objects.remove(o); bpy.data.curves.remove(cu)
    def sign(s, t, size, x, y, z, paint='white', up=False, yaw=0):
        """Words painted flat on a deck, or with up=True on a wall that faces aft."""
        if s.d < 2: return
        cu = bpy.data.curves.new('t', 'FONT'); cu.body = t; cu.size = size; cu.resolution_u = 2; cu.align_x = cu.align_y = 'CENTER'; o = bpy.data.objects.new('t', cu); me = o.to_mesh()
        with s.at(x, y, z, yaw=yaw):
            for p in me.polygons: q = [me.vertices[i].co for i in p.vertices]; s.face([(c.x, 0, c.y) if up else (c.x, c.y, 0) for c in q], [(.95, .03)] * len(q), paint)
        o.to_mesh_clear(); bpy.data.objects.remove(o); bpy.data.curves.remove(cu)
    def disc(s, r, x, y, z, paint, n=16):
        s.face([(x + r * math.cos(2 * math.pi * i / n), y + r * math.sin(2 * math.pi * i / n), z) for i in range(n)], [(.95 + .01 * math.cos(i), .03) for i in range(n)], paint)
    # -------- hull
    def hull(s, deck, half_deck, half_wl, draught, rake, transom, boot=.75, paint='grey', deckpaint='deck', bulwark=0, ncol=None, flare=1.7, knuckle=None, bottom='bottom', rails=True, boottop='black', ports=(.22, .8)):
        """deck: [(m from bow, height)], a repeated distance makes a step. half_deck, half_wl: [(share of length from the bow, half breadth)].
        rake: how far the stem at the waterline lies behind the stem head; transom: the same at the stern."""
        from numpy import interp
        L = s.L; Hd = np.array(deck, float); hd = np.array(half_deck, float); hw = np.array(half_wl, float)
        def smooth(tab, t):                                           # monotone cubic through the table
            x, y = tab[:, 0], tab[:, 1]; h = np.diff(x); m = np.diff(y) / h; g = np.zeros(len(x))
            for i in range(1, len(x) - 1): g[i] = 0 if m[i - 1] * m[i] <= 0 else 2 * m[i - 1] * m[i] / (m[i - 1] + m[i])
            g[0], g[-1] = m[0], m[-1]; i = int(np.clip(np.searchsorted(x, t) - 1, 0, len(h) - 1)); u = (t - x[i]) / h[i]
            return (1 + 2 * u) * (1 - u) ** 2 * y[i] + u * (1 - u) ** 2 * h[i] * g[i] + u * u * (3 - 2 * u) * y[i + 1] + u * u * (u - 1) * h[i] * g[i + 1]
        n = ncol or (6 if s.far else [12, 28, 60][s.d]); ts = sorted(set([round(.5 - .5 * math.cos(math.pi * (i / n) ** .9), 5) * .999 for i in range(n + 1)]))
        steps = [deck[i][0] / L for i in range(1, len(deck)) if deck[i][0] == deck[i - 1][0]]; cols = []
        for t in sorted(ts + [q - 1e-6 for q in steps] + [q + 1e-6 for q in steps]): cols.append(t)
        zdeck = lambda t: smooth(Hd[[i for i in range(len(Hd)) if i < len(Hd) - 1 and Hd[i, 0] != Hd[i + 1, 0] or i == len(Hd) - 1 or True]], t) if not steps else None
        def zd(t):
            m = t * L; segs = []; cur = [deck[0]]
            for p in deck[1:]:
                if p[0] == cur[-1][0]: segs.append(cur); cur = [p]
                else: cur.append(p)
            segs.append(cur)
            for g in segs:
                if m <= g[-1][0] + 1e-5: g = np.array(g, float); return smooth(g, m) if len(g) > 2 else float(interp(m, g[:, 0], g[:, 1]))
            return segs[-1][-1][1]
        zmax = zd(0); s.wl = (rake, transom)
        def ref(t):                                                   # abaft a step the sides keep the slope of the higher part
            m = t * L; J = [i for i in range(1, len(deck)) if deck[i][0] == deck[i - 1][0]]; h = zd(t)
            return max([h] + [deck[i - 1][1] for i in J if m > deck[i][0]] + [h + (deck[i][1] - h) * max(0, 1 - (deck[i][0] - m) / 16) for i in J if m < deck[i][0]])
        def point(t, lev, kind):
            """kind: 'w' under water, lev 0 keel to 1 waterline; 'a' above, lev 0 waterline to 1 deck."""
            H = zd(t); bw = max(0, smooth(hw, t)); bd = max(0, smooth(hd, t))
            if kind == 'a': z = H * lev; x = bw + (bd - bw) * (z / ref(t)) ** flare; k = z / zmax; sh = rake * max(0, 1 - k) ** 1.25; st = transom * (1 - min(1, z / zd(1)))
            else:
                z = -draught * (1 - lev); full = .35 + .6 * min(1, 3.2 * min(t, 1 - t * .8)); x = bw * max(0, 1 - (1 - lev) ** (1 / (1.02 - full * .9))) ; sh = rake + (1 - lev) * rake * .12; st = transom + (1 - lev) * 2.2 * transom
            y = L / 2 - sh - (L - sh - st) * t; return (x, y, z)
        a = [.0, .16, .34, .52, .68, .84, 1] if s.d == 2 else [0, .3, .65, 1] if s.d else [0, 1]
        w = [0, .12, .3, .55, .8, 1] if s.d == 2 else [0, .3, 1] if s.d else [0, 1]
        s._side = lambda yy, zz: float(interp(-yy, [-point(t, zz / zd(t), 'a')[1] for t in ts], [point(t, zz / zd(t), 'a')[0] for t in ts]))
        y0, hp, mh, mw = ROWS['hull']
        def skin(P, Q, R, S, paint, zt):                              # two columns, mirrored on both sides; v measured from the deck edge
            for m in (1, -1):
                q = [(m * p[0], p[1], p[2]) for p in (P, Q, R, S)]; e = [max(0, zt - p[2]) for p in (P, Q, R, S)]; k = int(max(e) / mh - 1e-6) if max(e) > mh else 0
                V = [1 - (y0 + 3 + (lambda g: g if k % 2 == 0 else 1 - g)(min(1, max(0, (x - k * mh) / mh))) * (hp - 6)) / N for x in e]; U = [(L / 2 - p[1]) * m / mw + (.37 if m < 0 else 0) for p in (P, Q, R, S)]
                uv = list(zip(U, V)); 
                if m > 0: q, uv = q[::-1], uv[::-1]
                s.face(q, uv, paint, True)
        edge = []
        for t0, t1 in zip(cols, cols[1:]):
            step = t1 - t0 < 1e-4; z0, z1 = zd(t0), zd(t1)
            if step:                                                    # the break of the forecastle: a bulkhead across the ship
                p, q = point(t0, 1, 'a'), point(t1, 1, 'a'); hi, lo = (p, q) if p[2] > q[2] else (q, p); xl = s._side(p[1], lo[2]) if False else min(hi[0], lo[0]); sg = 1 if p[2] > q[2] else -1
                if sg > 0: s.quad((-xl, lo[1], lo[2]), (xl, lo[1], lo[2]), (hi[0], hi[1], hi[2]), (-hi[0], hi[1], hi[2]), paint, 'wall')
                else: s.quad((xl, lo[1], lo[2]), (-xl, lo[1], lo[2]), (-hi[0], hi[1], hi[2]), (hi[0], hi[1], hi[2]), paint, 'wall')
                edge.append(None); continue
            lv = [x for x in a]; hb = boot; hl = boot + .22
            for i in range(len(lv) - 1):
                A, B, C, D = point(t0, lv[i], 'a'), point(t1, lv[i], 'a'), point(t1, lv[i + 1], 'a'), point(t0, lv[i + 1], 'a')
                if i == 0 and s.d:                                      # the black band and the white line above it
                    c = lambda t, h: point(t, h / zd(t), 'a'); E = [(0, hb, boottop), (hb, hl, 'white')]
                    for h0, h1, pc in E: skin(c(t0, h0), c(t1, h0), c(t1, h1), c(t0, h1), pc, max(z0, z1))
                    A, B = c(t0, hl), c(t1, hl)
                    if A[2] >= D[2]: continue
                elif s.d:
                    if D[2] <= hl and C[2] <= hl: continue
                    A, B = (c(t0, hl) if A[2] < hl else A), (c(t1, hl) if B[2] < hl else B)
                skin(A, B, C, D, paint, max(z0, z1))
            for i in range(0 if s.far else len(w) - 1): skin(point(t0, w[i], 'w'), point(t1, w[i], 'w'), point(t1, w[i + 1], 'w'), point(t0, w[i + 1], 'w'), bottom, 0)
            A, B = point(t0, 1, 'a'), point(t1, 1, 'a'); A, B = (A[0], A[1], A[2]), (B[0], B[1], B[2])
            s.quad((-B[0], B[1], B[2]), (B[0], B[1], B[2]), (A[0], A[1], A[2]), (-A[0], A[1], A[2]), deckpaint, 'deck', u0=0, smooth=True) if B[0] > .01 else None
            edge.append((A, B))
        last = [point(cols[-1], x, 'a') for x in a]                      # transom
        for p, q in zip(last, last[1:]): s.quad((-p[0], p[1], p[2]), (p[0], p[1], p[2]), (q[0], q[1], q[2]), (-q[0], q[1], q[2]), paint, 'hull')
        hs = [0, boot, boot + .22] + [x * zd(cols[0]) for x in a if x * zd(cols[0]) > boot + .5] if s.d else [0, zd(cols[0])]      # the narrow face of the stem, which the two sides leave open
        st = [point(cols[0], min(1, h / zd(cols[0])), 'a') for h in hs]
        for i, (p, q) in enumerate(zip(st, st[1:])): s.quad((p[0], p[1], p[2]), (-p[0], p[1], p[2]), (-q[0], q[1], q[2]), (q[0], q[1], q[2]), (boottop if i == 0 else 'white' if i == 1 else paint) if s.d else paint, 'plain', smooth=True)
        lw = [point(cols[-1], x, 'w') for x in w]
        for p, q in zip(lw, lw[1:] if not s.far else []): s.quad((-p[0], p[1], p[2]), (p[0], p[1], p[2]), (q[0], q[1], q[2]), (-q[0], q[1], q[2]), bottom, 'plain')
        s.zd = lambda m: zd(m / L); s.hb = lambda m: point(m / L, 1, 'a')[0]; s.edge = lambda m: point(m / L, 1, 'a')
        if s.d == 2 and rails:
            run = []
            def flush():
                end = s.bow(rails if rails is not True else 1e9); run[:] = [p for p in run if p[1] > end]
                for m in (1, -1): s.rail([(m * (p[0] - .12), p[1], p[2]) for p in run])
            for e in edge:
                if e is None: flush(); run = []; continue
                if e[0][0] > .4:
                    if not run: run.append(e[0])
                    if (Vector(e[1]) - Vector(run[-1])).length > 3: run.append(e[1])
            flush()
        if s.d and zd(.055) > 3.5:
            for m in (1, -1):                                            # anchors and a row of ports below the deck edge
                y = s.bow(.055 * L); z = zd(.055) - 2.2; s.box(.5, 1.3, 1.9, m * (s._side(y, z) + .1), y, z - 1, 'dark')
                if s.d == 2:
                    for k in range(int(L * ports[0]), int(L * ports[1]), 3):
                        if s.r.random() < .55: z = zd(k / L) - 1.9; x = s._side(s.bow(k), z); s.port(m * (x + .02), s.bow(k), z, m)
    # -------- finish
    def mesh(s, name, data=None):
        v, f, uv, col, sm = data or (s.v, s.f, s.uv, s.col, s.sm); me = bpy.data.meshes.new(name); me.from_pydata(v, [], f)
        lay = me.uv_layers.new(name='UVMap'); lay.data.foreach_set('uv', np.array([c for u in uv for c in u], 'f').ravel())
        ca = me.color_attributes.new('Color', 'FLOAT_COLOR', 'CORNER'); a = np.repeat(np.array(col), [len(x) for x in f], 0); ca.data.foreach_set('color', a.ravel())
        me.polygons.foreach_set('use_smooth', np.array(sm, bool)); me.validate()
        import bmesh
        bm = bmesh.new(); bm.from_mesh(me); bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=.002); bmesh.ops.dissolve_degenerate(bm, dist=.001, edges=bm.edges); bm.to_mesh(me); bm.free()
        me.set_sharp_from_angle(angle=math.radians(38)); return me

def shade(me, tree, rays=48, reach=14, seed=3, off=.07, place=Matrix()):
    """Multiplies each corner's colour by how much open sky it sees, and darkens slightly towards the sea."""
    r = np.random.default_rng(seed); k = np.arange(rays) + .5; ph = np.arccos(np.sqrt(1 - k / rays)); th = math.pi * (1 + 5 ** .5) * k
    dirs = [Vector((math.cos(t) * math.sin(p), math.sin(t) * math.sin(p), math.cos(p))) for p, t in zip(ph, th)]
    ca = me.color_attributes['Color']; buf = np.empty(len(ca.data) * 4, 'f'); ca.data.foreach_get('color', buf); buf = buf.reshape(-1, 4); nor = np.empty(len(me.loops) * 3, 'f'); me.corner_normals.foreach_get('vector', nor); nor = nor.reshape(-1, 3); seen = {}
    for p in me.polygons:
        c = place @ p.center
        for li in p.loop_indices:
            vi = me.loops[li].vertex_index; n = place.to_3x3() @ Vector(nor[li]); key = (vi, round(n.x, 1), round(n.y, 1), round(n.z, 1))
            if key not in seen:
                o = place @ me.vertices[vi].co; o = o + (c - o) * min(.25, .35 / max((c - o).length, .01)) + n * off; q = n.to_track_quat('Z', 'Y'); hit = 0
                for d in dirs:
                    h = tree.ray_cast(o, q @ d, reach)
                    if h[0] is not None: hit += 1 - (h[3] / reach) ** .7
                seen[key] = 1 - hit / rays
            buf[li, :3] *= .22 + .78 * seen[key]
    ca.data.foreach_set('color', buf.ravel())
