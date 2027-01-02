"""Full Reheat Blender kit: scripted outside models for aircraft, ships and ground vehicles.   pip install bpy==5.3.1 pillow

Everything is built from numbers, never by hand. A model is a list of Parts (plain numpy meshes). The kit lays all painted parts out in one
picture, paints that picture by position (so paint, panel lines and markings run across part joins), bakes contact shade in Cycles, makes the
distance versions, writes the GLB itself and renders pictures of it.

Axes here (Blender): x right, y forward, z up, metres. The GLB has x right, y up, -z forward. README.md has the rules every family follows.
"""
import re
import io, json, math, os, struct, sys, time
import numpy as np
import bpy
from mathutils import Vector, Matrix
from mathutils.bvhtree import BVHTree
from PIL import Image, ImageDraw, ImageFilter, ImageFont

T0 = time.time()
def say(*a): print(f'[{time.time() - T0:5.1f}s]', *a, flush=True)

def lin(h):
    """'#rrggbb' to linear light."""
    c = np.array([int(h[i:i + 2], 16) / 255 for i in (1, 3, 5)])
    return np.where(c > .04045, ((c + .055) / 1.055) ** 2.4, c / 12.92)
def srgb(c):
    c = np.clip(c, 0, 1)
    return np.where(c > .0031308, 1.055 * c ** (1 / 2.4) - .055, c * 12.92)

# ------------------------------------------------------------------ curves
def curve(pts):
    """Smooth curve through (x, y) points that never overshoots (Fritsch-Carlson). A number gives a constant."""
    if np.isscalar(pts): return lambda x, k=float(pts): np.full_like(np.asarray(x, float), k)
    p = np.array(pts, float); X, Y = p[:, 0], p[:, 1]
    if len(X) < 2: return lambda x: np.full_like(np.asarray(x, float), Y[0])
    h = np.diff(X); d = np.diff(Y) / h; m = np.zeros(len(X))
    for i in range(1, len(X) - 1):
        if d[i - 1] * d[i] > 0:
            a, b = 2 * h[i] + h[i - 1], h[i] + 2 * h[i - 1]; m[i] = (a + b) / (a / d[i - 1] + b / d[i])
    m[0], m[-1] = d[0], d[-1]
    def f(x):
        x = np.clip(np.asarray(x, float), X[0], X[-1]); i = np.clip(np.searchsorted(X, x, side='right') - 1, 0, len(h) - 1)
        t = (x - X[i]) / h[i]; t2, t3 = t * t, t ** 3
        return Y[i] * (2 * t3 - 3 * t2 + 1) + m[i] * h[i] * (t3 - 2 * t2 + t) + Y[i + 1] * (3 * t2 - 2 * t3) + m[i + 1] * h[i] * (t3 - t2)
    return f

# ------------------------------------------------------------------ parts
class Part:
    """verts (n,3); faces = list of index tuples; uv = per face, per corner (metres on the skin); par = per face, per corner (own coordinates
    for the painter: loft = (station, 0 top .. 1 bottom), wing = (0 root .. 1 tip, 0 leading .. 1 trailing edge))."""
    def __init__(self, name, verts, faces, uv, par, mat='skin', paint=None, density=1.0, sharp=35., node=None, hinge=None, hidden_ok=False, spin=False, limits=None):
        self.name, self.V, self.F, self.uv, self.par = name, np.asarray(verts, float), [tuple(f) for f in faces], uv, par
        self.mat, self.paint, self.density, self.sharp = mat, paint or name, density, sharp
        self.node, self.hinge, self.keep, self.spin, self.limits = node, hinge, hidden_ok, spin, limits
    def copy_mirror(self, name=None, node=None):
        V = self.V * [-1, 1, 1]; h = None
        if node is None and self.node == 'gear': node = 'gear'                                    # both legs fold away together
        if node is None and self.node: say('WARNING mirrored part without a node:', self.name, self.node)
        if self.hinge: h = (np.array(self.hinge[0]) * [-1, 1, 1], np.array(self.hinge[1]) * [1, -1, -1])   # same sense of turning
        # The mirrored side is its own chart, so lettering can differ: shift it far away, the packer sorts it out.
        q = Part(name or self.name, V, [f[::-1] for f in self.F], [[(a + 1000, b) for a, b in u[::-1]] for u in self.uv], [p[::-1] for p in self.par],
                 self.mat, self.paint, self.density, self.sharp, node, h, self.keep, self.spin, self.limits)
        if hasattr(self, 'far'): q.far = self.far * [-1, 1, 1]
        return q
    def moved(self, M):
        M = np.asarray(M); self.V = self.V @ M[:3, :3].T + M[:3, 3]; return self
    def volume(self):
        v = 0
        for f in self.F:
            a = self.V[f[0]]
            for i in range(1, len(f) - 1): v += np.dot(a, np.cross(self.V[f[i]], self.V[f[i + 1]]))
        return v / 6
    def outward(self):
        if self.volume() < 0: self.flip()
        return self
    def flip(self):
        self.F = [f[::-1] for f in self.F]; self.uv = [u[::-1] for u in self.uv]; self.par = [p[::-1] for p in self.par]; return self

def grid_part(name, P, par, cols_uv=None, **kw):
    """A sheet from a grid of points P[i][j] (3) with own coordinates par[i][j] (2). Laid out flat by distance along both directions."""
    P = np.asarray(P, float); par = np.asarray(par, float); a, b = P.shape[:2]
    if cols_uv is None:
        du = np.linalg.norm(np.diff(P, axis=0), axis=2).mean(1); dv = np.linalg.norm(np.diff(P, axis=1), axis=2)
        U = np.concatenate([[0], np.cumsum(du)])[:, None].repeat(b, 1); W = np.concatenate([np.zeros((a, 1)), np.cumsum(dv, 1)], 1)
        W = W - W[:, -1:] / 2
    else: U, W = cols_uv
    idx = np.arange(a * b).reshape(a, b); F, uv, pr = [], [], []
    for i in range(a - 1):
        for j in range(b - 1):
            q = [(i, j), (i + 1, j), (i + 1, j + 1), (i, j + 1)]
            keep = []
            for k in q:                                       # drop doubled corners (pointed noses)
                if not any(np.allclose(P[k], P[m], atol=1e-6) for m in keep): keep.append(k)
            if len(keep) < 3: continue
            F.append([idx[k] for k in keep]); uv.append([(U[k], W[k]) for k in keep]); pr.append([tuple(par[k]) for k in keep])
    return Part(name, P.reshape(-1, 3), F, uv, pr, **kw)

def join(name, parts, **kw):
    V, F, uv, pr, n = [], [], [], [], 0
    for k, p in enumerate(parts):
        V.append(p.V); F += [tuple(i + n for i in f) for f in p.F]; n += len(p.V)
        uv += [[(a + 50 * k, b) for a, b in u] for u in p.uv]; pr += p.par
    a = dict(mat=parts[0].mat, paint=parts[0].paint, density=parts[0].density, sharp=parts[0].sharp); a.update(kw)
    return Part(name, np.concatenate(V), F, uv, pr, **a)

def weld(part, tol=1e-4):
    """Joins points that lie on each other so shading runs smoothly across the joins."""
    key = {}; remap = np.zeros(len(part.V), int); V = []
    for i, v in enumerate(part.V):
        k = tuple(np.round(v / tol).astype(int)); j = key.get(k)
        if j is None: j = key[k] = len(V); V.append(v)
        remap[i] = j
    F, uv, pr = [], [], []
    for f, u, p in zip(part.F, part.uv, part.par):
        g = [remap[i] for i in f]; keep = [i for i in range(len(g)) if g[i] != g[i - 1]]
        if len(keep) >= 3: F.append(tuple(g[i] for i in keep)); uv.append([u[i] for i in keep]); pr.append([p[i] for i in keep])
    part.V, part.F, part.uv, part.par = np.array(V), F, uv, pr
    return part

# ---- bodies
def ring(w, zt, zb, zc, nu, nl, m):
    """Half outline from top centre to bottom centre: m + 1 points, superellipse above and below the widest line zc (2 round, 4 boxy)."""
    t = np.linspace(0, 1, m + 1)
    # even spacing in angle, pulled towards the corners for boxy sections
    a = t * math.pi; x = np.zeros(m + 1); z = np.zeros(m + 1)
    for i, q in enumerate(a):
        up = q <= math.pi / 2; n = nu if up else nl; h = (zt - zc) if up else (zc - zb)
        c, s = abs(math.cos(q)), math.sin(q); r = (c ** n + s ** n) ** (-1 / n) if n > 0 else 1
        x[i] = w * s * r; z[i] = zc + (1 if up else -1) * h * c * r
    x[0] = x[-1] = 0
    return x, z

def body(name, y0, w, top, bot, mid=None, nu=2., nl=2., S=None, step=.35, m=12, xc=0., span=None, **kw):
    """Lofted body of curves along the station s (metres aft of the datum; y = y0 - s). w half width, top and bot heights, mid height of the widest
    line, nu and nl boxiness above and below. Returns right and left halves joined (two charts, seams on the centre lines)."""
    C = {k: curve(v) for k, v in dict(w=w, top=top, bot=bot, nu=nu, nl=nl, xc=xc).items()}
    mid = curve(mid) if mid is not None else None
    s0, s1 = span or (w[0][0], w[-1][0])
    if S is None:
        keys = [p[0] for c in (w, top, bot) if not np.isscalar(c) for p in c if s0 < p[0] < s1]
        S = sorted(set(np.round(np.concatenate([np.linspace(s0, s1, max(3, int((s1 - s0) / step) + 1)), keys]), 4)))
        S = [s for i, s in enumerate(S) if i == 0 or s - S[i - 1] > .03]
    R, L, par = [], [], []
    for s in S:
        zt, zb = float(C['top'](s)), float(C['bot'](s)); zc = float(mid(s)) if mid else (zt + zb) / 2
        zc = min(max(zc, zb + 1e-4), zt - 1e-4) if zt - zb > 2e-4 else (zt + zb) / 2
        x, z = ring(float(C['w'](s)), zt, zb, zc, float(C['nu'](s)), float(C['nl'](s)), m); c = float(C['xc'](s))
        R.append([(c + a, y0 - s, b) for a, b in zip(x, z)]); L.append([(c - a, y0 - s, b) for a, b in zip(x, z)])
        par.append([(s, k / m) for k in range(m + 1)])
    a = grid_part(name, R, par); b = grid_part(name, L, par).flip()
    p = weld(join(name, [a, b], **kw))
    return p.outward() if abs(p.volume()) > 1e-6 else p

def cap(name, loop, flat=True, **kw):
    """Closes a hole: a fan over a loop of points."""
    loop = np.asarray(loop, float); c = loop.mean(0); n = len(loop)
    nrm = np.linalg.svd(loop - c)[2]; e1, e2 = nrm[0], nrm[1]
    V = np.vstack([loop, c]); q = np.stack([(V - c) @ e1, (V - c) @ e2], 1)
    F = [(i, (i + 1) % n, n) for i in range(n)]
    return Part(name, V, F, [[tuple(q[k]) for k in f] for f in F], [[(0, 0)] * 3 for f in F], **kw)

def turn(name, prof, at, axis=(0, -1, 0), n=24, squash=(1, 1), smooth=True, **kw):
    """Turned shape: prof = (distance along the axis, radius) points, from `at`, along `axis`."""
    ax = Vector(axis).normalized(); M = np.array(ax.to_track_quat('Z', 'Y').to_matrix()); P, par = [], []
    for d, r in prof:
        P.append([np.array(at) + M @ np.array([r * squash[0] * math.cos(a), r * squash[1] * math.sin(a), d]) for a in np.linspace(0, 2 * math.pi, n + 1)])
        par.append([(d, k / n) for k in range(n + 1)])
    p = weld(grid_part(name, P, par, **kw)); a, b = prof[0], prof[-1]
    if (a[1] < 2e-3 and b[1] < 2e-3) or (abs(a[0] - b[0]) < 1e-9 and abs(a[1] - b[1]) < 1e-9): return p.outward()     # closed shapes
    return p if abs(a[0] - b[0]) < .3 * abs(a[1] - b[1]) else p.flip()     # open: the outside along the axis, the inside when the profile runs backwards; flat discs face along it

def box(name, lo, hi, **kw):
    lo, hi = np.array(lo, float), np.array(hi, float); V = [[(lo, hi)[i >> k & 1][k] for k in range(3)] for i in range(8)]
    F = [(0, 2, 3, 1), (4, 5, 7, 6), (0, 1, 5, 4), (2, 6, 7, 3), (0, 4, 6, 2), (1, 3, 7, 5)]; ax = [(0, 1), (0, 1), (0, 2), (0, 2), (1, 2), (1, 2)]
    uv = [[(V[i][a] + 20 * k, V[i][b]) for i in f] for k, (f, (a, b)) in enumerate(zip(F, ax))]
    return Part(name, V, F, uv, [[(0, 0)] * 4 for _ in F], **kw).outward()

def tube(name, a, b, r, r2=None, n=10, **kw):
    a, b = np.array(a, float), np.array(b, float); d = np.linalg.norm(b - a); r2 = r if r2 is None else r2
    return turn(name, [(0, 1e-5), (0, r), (d, r2), (d, 1e-5)], a, b - a, n, **kw).outward()

# ---- wings
def foil(c, t, kind='naca'):
    """Half thickness at chord share c for thickness share t."""
    c = np.clip(c, 0, 1)
    if kind == 'sharp': return t * 2 * c * (1 - c) * (1 + .25 * (1 - c))             # thin supersonic section, sharp both ends
    return 5 * t * (.2969 * np.sqrt(c) - .1260 * c - .3516 * c ** 2 + .2843 * c ** 3 - .1036 * c ** 4)

class Wing:
    """A right-hand surface from sections: (x, y_le, y_te, z, thickness share, twist deg). Between sections edges are straight.
    `up` = direction of thickness: (0,0,1) for wings; (1,0,0) for fins (give x and z swapped with fin=True)."""
    def __init__(self, sections, kind='naca', camber=0., fin=False):
        self.s = np.array([list(q) + [0] * (6 - len(q)) for q in sections], float); self.kind, self.camber, self.fin = kind, camber, fin
        d = np.hypot(np.diff(self.s[:, 0]), np.diff(self.s[:, 3])); self.u = np.concatenate([[0], np.cumsum(d)]) / max(d.sum(), 1e-9); self.semi = d.sum()
    def at(self, u):
        return np.array([np.interp(u, self.u, self.s[:, k]) for k in range(6)])
    def frame(self, u):
        e = 1e-3; a, b = self.at(max(u - e, 0)), self.at(min(u + e, 1)); t = np.array([b[0] - a[0], 0, b[3] - a[3]]); t /= np.linalg.norm(t) + 1e-12
        return np.array([-t[2], 0, t[0]])
    def pt(self, u, c, side):
        x, le, te, z, t, tw = self.at(u); ch = le - te; h = foil(c, t, self.kind) * ch * side + self.camber * 4 * c * (1 - c) * ch
        n = self.frame(u); tw = math.radians(tw); dy = (c - .25) * ch
        return np.array([x, le - .25 * ch, z]) + np.array([0, -dy * math.cos(tw), -dy * math.sin(tw)]) + n * h
    def chord(self, u): a = self.at(u); return a[1] - a[2]
    def span_u(self, x): return float(np.interp(x, self.s[:, 0], self.u))

    def piece(self, name, u0, u1, c0=0., c1=1., n=None, m=14, gap=.0, blunt=.002, caps=(True, True), nose=False, **kw):
        """A closed piece between shares of span and chord: the fixed wing ahead of a flap, or the flap itself (c0 > 0, rounded nose)."""
        us = sorted(set([u0, u1] + [q for q in self.u if u0 < q < u1] + list(np.linspace(u0, u1, n or max(2, int((u1 - u0) * self.semi / .9) + 2)))))
        us = [q for i, q in enumerate(us) if i == 0 or q - us[i - 1] > 1e-5]
        f0, f1 = (c0 if callable(c0) else lambda u, k=c0: k), (c1 if callable(c1) else lambda u, k=c1: k)
        k = np.linspace(0, 1, m + 1); k = .5 * k + .5 * (1 - np.cos(k * math.pi / 2)) if f0(u0) == 0 else k
        up, lo, pu = [], [], []
        for u in us:
            a, b = f0(u), f1(u); cs = a + (b - a) * k
            A = [self.pt(u, c, 1) for c in cs]; B = [self.pt(u, c, -1) for c in cs]
            if b >= 1 and blunt: nn = self.frame(u) * blunt; A[-1] = A[-1] + nn; B[-1] = B[-1] - nn
            up.append(A); lo.append(B); pu.append([(u, c) for c in cs])
        up, lo = np.array(up), np.array(lo); pu = np.array(pu)
        flat = lambda P: (P[..., 1], np.array([[self.u_len(q[0]) for q in r] for r in pu]))
        ps = [grid_part(name, up, pu, flat(up)), grid_part(name, lo, pu, flat(lo)).flip()]
        strip = lambda A, B, pa: grid_part(name, np.stack([A, B], 1), np.stack([pa, pa], 1))
        if abs(f0(u0)) > 0 or nose: ps.append(strip(up[:, 0], lo[:, 0], pu[:, 0]).flip())
        ps.append(strip(up[:, -1], lo[:, -1], pu[:, -1]))
        if caps[0]: ps.append(strip(up[0], lo[0], pu[0]))
        if caps[1]: ps.append(strip(up[-1], lo[-1], pu[-1]).flip())
        p = weld(join(name, ps, **kw)); return p.outward()
    def u_len(self, u): return u * self.semi
    def hinge(self, u0, u1, c):
        """Hinge line of a surface: (middle point, direction to the right)."""
        a = (self.pt(u0, c, 1) + self.pt(u0, c, -1)) / 2; b = (self.pt(u1, c, 1) + self.pt(u1, c, -1)) / 2; d = b - a
        return (a + b) / 2, d / np.linalg.norm(d)

def drop_hidden(parts, tol=.02):
    """Removes faces that lie wholly inside another closed part (wing roots inside the body), to save triangles and picture space."""
    solid = [(p, BVHTree.FromPolygons([tuple(v) for v in p.V], [list(f) for f in p.F])) for p in parts if p.mat == 'skin' and getattr(p, 'closed', False)]
    def inside(tree, q):
        for d in (Vector((.13, .21, .97)), Vector((-.41, .11, -.9))):
            o = Vector(q); n = 0
            while n < 40:
                h = tree.ray_cast(o, d)
                if h[0] is None: break
                n += 1; o = h[0] + d * 1e-4
            if n % 2 == 0: return False
        return tree.find_nearest(Vector(q))[3] > tol
    gone = 0
    for p in parts:
        if p.keep or not solid: continue
        others = [t for q, t in solid if q is not p and q.node is None]
        st = {}
        def hid(i):
            if i not in st: st[i] = next((k for k, t in enumerate(others) if inside(t, p.V[i])), -1)
            return st[i]
        k = [not (hid(f[0]) >= 0 and all(hid(i) == hid(f[0]) for i in f)) for f in p.F]
        gone += k.count(False)
        p.F, p.uv, p.par = ([x for x, y in zip(a, k) if y] for a in (p.F, p.uv, p.par))
    say('hidden faces removed:', gone)

# ------------------------------------------------------------------ Blender meshes, layout, shade
def to_bpy(parts, name='all'):
    V, F, uv, n = [], [], [], 0
    for p in parts:
        V.append(p.V); F += [[i + n for i in f] for f in p.F]; n += len(p.V)
    me = bpy.data.meshes.new(name); me.from_pydata(np.concatenate(V).tolist(), [], F)
    return me

def lay_out(parts, size, margin_px=4):
    """One layout for all painted parts: each keeps its true scale times its density. Result in part.st (per face, per corner)."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    me = to_bpy(parts); layer = me.uv_layers.new(name='UVMap'); co = []
    for k, p in enumerate(parts):   # small numbers: these are stored in single precision
        o = min((a for u in p.uv for a, b in u), default=0)
        for u in p.uv: co += [((a - o) * p.density, b * p.density) for a, b in u]
    layer.data.foreach_set('uv', np.array(co, float).ravel())
    ob = bpy.data.objects.new('all', me); bpy.context.scene.collection.objects.link(ob); bpy.context.view_layer.objects.active = ob; ob.select_set(True)
    bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_all(action='SELECT'); bpy.ops.uv.select_all(action='SELECT')
    bpy.ops.uv.pack_islands(rotate=True, rotate_method='ANY', scale=True, margin_method='FRACTION', margin=margin_px / size, shape_method=os.environ.get('KIT_PACK', 'CONCAVE'))
    bpy.ops.object.mode_set(mode='OBJECT')
    st = np.zeros(len(me.loops) * 2); me.uv_layers[0].data.foreach_get('uv', st); st = st.reshape(-1, 2)
    a = np.array(co); i = 0; used = 0
    for p in parts:
        p.st = []
        for f in p.F: p.st.append(st[i:i + len(f)]); i += len(f)
    # texels per metre, from one long edge
    d0 = np.linalg.norm(a[1:] - a[:-1], axis=1); d1 = np.linalg.norm(st[1:] - st[:-1], axis=1); ok = (d0 > .2) & (d0 < 50)
    scale = float(np.median(d1[ok] / d0[ok])) * size
    bpy.data.objects.remove(ob)
    say(f'layout: {scale:.0f} texels per metre at {size}')
    return scale

class Canvas:
    """The picture being painted: for every texel its place on the model, direction, own coordinates and part."""
    def __init__(self, parts, size):
        self.size, self.parts = size, parts; n = size; self.pos = np.zeros((n, n, 3), np.float32); self.nrm = np.zeros((n, n, 3), np.float32); self.par = np.zeros((n, n, 2), np.float32)
        self.id = np.full((n, n), -1, np.int16)
        for k, p in enumerate(parts):
            for f, st, pr in zip(p.F, p.st, p.par):
                P = p.V[list(f)]; nn = np.cross(P[1] - P[0], P[2] - P[0])
                if len(f) == 4: nn = nn + np.cross(P[2] - P[0], P[3] - P[0])
                l = np.linalg.norm(nn); nn = nn / l if l > 0 else nn
                for i in range(1, len(f) - 1): self._tri(k, P[[0, i, i + 1]], np.array([st[0], st[i], st[i + 1]]), np.array([pr[0], pr[i], pr[i + 1]]), nn)
        self.mask = self.id >= 0
        for k, p in enumerate(parts):   # two places sharing the same texels show each other's lettering
            a = sum(abs(np.dot(q[:, 0], np.roll(q[:, 1], 1)) - np.dot(q[:, 1], np.roll(q[:, 0], 1))) / 2 for q in p.st) * n * n; b = (self.id == k).sum()
            if a > 800 and b < a * .8: say('WARNING overlapping layout:', p.name, int(a), int(b))
        say(f'canvas: {self.mask.mean() * 100:.0f} % of the picture used')
    def _tri(self, k, P, st, pr, nn):
        n = self.size; q = st * [n, -n] + [-.5, n - .5]
        lo = np.maximum(np.floor(q.min(0) - 1.5).astype(int), 0); hi = np.minimum(np.ceil(q.max(0) + 1.5).astype(int), n - 1)
        if (hi < lo).any(): return
        d = (q[1, 0] - q[0, 0]) * (q[2, 1] - q[0, 1]) - (q[2, 0] - q[0, 0]) * (q[1, 1] - q[0, 1])
        if abs(d) < 1e-9: return
        X, Y = np.meshgrid(np.arange(lo[0], hi[0] + 1), np.arange(lo[1], hi[1] + 1))
        b = ((X - q[0, 0]) * (q[2, 1] - q[0, 1]) - (q[2, 0] - q[0, 0]) * (Y - q[0, 1])) / d; c = ((q[1, 0] - q[0, 0]) * (Y - q[0, 1]) - (X - q[0, 0]) * (q[1, 1] - q[0, 1])) / d; a = 1 - b - c
        # one texel of bleed past the edge, never over a texel that truly belongs to a face
        e = 1.3 * max(np.linalg.norm(q[1] - q[0]), np.linalg.norm(q[2] - q[0]), np.linalg.norm(q[2] - q[1])) / abs(d)
        m0 = np.minimum(np.minimum(a, b), c); reg = (slice(lo[1], hi[1] + 1), slice(lo[0], hi[0] + 1)); own = self.__dict__.setdefault('own', np.zeros((n, n), bool))
        m = (m0 >= -1e-6) | ((m0 > -e) & ~own[reg] & (self.id[reg] < 0))
        if not m.any(): return
        w = np.stack([a[m], b[m], c[m]], 1)
        for arr, src in ((self.pos, P), (self.par, pr)): arr[reg][m] = w @ src
        self.nrm[reg][m] = nn; self.id[reg][m] = k; own[reg][m0 >= -1e-6] = True

def spread(img, mask, n=8):
    """Runs colours over the empty part of the picture so that smaller versions of it do not pick up black."""
    img = img.copy(); m = mask.copy()
    for _ in range(n):
        acc = np.zeros_like(img); cnt = np.zeros(m.shape, np.float32)
        for dy, dx in ((0, 1), (0, -1), (1, 0), (-1, 0)):
            s = np.roll(m, (dy, dx), (0, 1)); acc += np.roll(img, (dy, dx), (0, 1)) * s[..., None]; cnt += s
        new = ~m & (cnt > 0); img[new] = acc[new] / cnt[new][:, None]; m |= new
    img[~m] = img[mask].mean(0)
    return img

def bake_shade(parts, size=1024, samples=24, dist=2.5):
    """Contact shade (ambient occlusion) from Cycles, on the painted layout. Wheels, their doors and pylons that come and go leave no shade on the skin."""
    come = [p for p in parts if p.node and re.match('gear|pylon', p.node)]
    if come and len(come) < len(parts): rest = [p for p in parts if p not in come]; return np.maximum(bake_shade(rest, size, samples, dist), bake_shade(come, size // 2, samples, dist).repeat(2, 0).repeat(2, 1))
    bpy.ops.wm.read_factory_settings(use_empty=True); sc = bpy.context.scene; sc.render.engine = 'CYCLES'; sc.cycles.samples = samples; sc.cycles.device = 'CPU'
    me = to_bpy(parts); me.uv_layers.new(name='UVMap').data.foreach_set('uv', np.concatenate([np.concatenate(p.st) for p in parts]).ravel())
    ob = bpy.data.objects.new('all', me); sc.collection.objects.link(ob); bpy.context.view_layer.objects.active = ob; ob.select_set(True)
    w = bpy.data.worlds.new('w'); sc.world = w; w.light_settings.distance = dist
    im = bpy.data.images.new('ao', size, size, float_buffer=True); mt = bpy.data.materials.new('m'); mt.use_nodes = True; me.materials.append(mt)
    nd = mt.node_tree.nodes.new('ShaderNodeTexImage'); nd.image = im; mt.node_tree.nodes.active = nd
    sc.render.bake.margin = 6; bpy.ops.object.bake(type='AO')
    a = np.array(im.pixels[:], np.float32).reshape(size, size, 4)[::-1, :, 0]
    a = (a * 2 + sum(np.roll(a, d, x) for d in (1, -1) for x in (0, 1))) / 6
    say('shade baked'); return a

# ------------------------------------------------------------------ paint helpers
def noise(p, scale, seed=0, oct=3):
    """Smooth 3D noise in 0..1 at places p (..., 3); scale = metres per blob. Empty texels (0, 0, 0) are skipped; four threads."""
    from concurrent.futures import ThreadPoolExecutor
    rng = np.random.default_rng(seed); q = np.asarray(p, np.float32).reshape(-1, 3); k = np.nonzero(q.any(1))[0]; q = q[k]; G = []; a, tot = 1., 0
    for o in range(oct): G.append((rng.random((32, 32, 32), np.float32).ravel(), np.float32(rng.random(3) * 32), np.float32(scale / 2 ** o), a)); tot += a; a *= .5
    def work(c):
        out = np.zeros(len(c), np.float32)
        for g, off, sc, amp in G:
            v = c / sc + off; i = np.floor(v); f = v - i; f = f * f * (3 - 2 * f); i = i.astype(np.int32); i0 = (i & 31) * np.array([1024, 32, 1], np.int32); i1 = ((i + 1) & 31) * np.array([1024, 32, 1], np.int32); x, y, z = f.T
            t = lambda X, Y: (lambda b: g.take(b + i0[:, 2]) * (1 - z) + g.take(b + i1[:, 2]) * z)(X[:, 0] + Y[:, 1])
            out += amp * ((t(i0, i0) * (1 - y) + t(i0, i1) * y) * (1 - x) + (t(i1, i0) * (1 - y) + t(i1, i1) * y) * x)
        return out / tot
    n = max(1, len(q) // 200000); res = np.zeros(p.shape[:-1], np.float32).ravel()
    with ThreadPoolExecutor(4) as ex: res[k] = np.concatenate(list(ex.map(work, np.array_split(q, n)))) if len(q) else 0
    return res.reshape(p.shape[:-1])

def ramp(x, a, b): t = np.clip((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t)
def mix(a, b, t): return a * (1 - t[..., None]) + np.asarray(b) * t[..., None]

class Paint:
    """Colour (linear), roughness, metal, height (metres) and alpha over a Canvas."""
    def __init__(self, cv, px_m):
        n = cv.size; self.cv, self.px = cv, px_m; self.col = np.full((n, n, 3), .5, np.float32); self.rough = np.full((n, n), .5, np.float32); self.metal = np.zeros((n, n), np.float32)
        self.h = np.zeros((n, n), np.float32); self.alpha = np.ones((n, n), np.float32); self.dirt = np.zeros((n, n), np.float32)
        self.names = [p.paint for p in cv.parts]
    def where(self, *names):
        ids = [i for i, p in enumerate(self.names) if any(p == q or (q.endswith('*') and p.startswith(q[:-1])) for q in names)]; return np.isin(self.cv.id, ids)
    def flat(self, m, hexcol, rough=None, metal=None):
        self.col[m] = lin(hexcol)
        if rough is not None: self.rough[m] = rough
        if metal is not None: self.metal[m] = metal
    def groove(self, m, dist, width=.006, depth=.0012, dark=.55):
        """Panel line where |dist| (metres) is near zero. Never thinner than a texel, so lighter instead."""
        w = max(width, 1.1 / self.px); d = np.abs(dist); i = np.nonzero(m & (d < w)); k = 1 - d[i] / w; amt = min(1, width * 1.6 / w)
        self.h[i] -= k * depth; self.col[i] *= (1 - k * (1 - dark) * amt)[:, None]
    def seam(self, I, dist, width=.006, depth=.0012, dark=.55, along=None, pitch=.055):
        """groove() for a list of texels I = (rows, columns) with their distances: fast. along = metres along the seam: adds fasteners on both sides."""
        w = max(width, 1.1 / self.px); d = np.abs(dist); q = np.nonzero(d < w)[0]; i = (I[0][q], I[1][q]); k = 1 - d[q] / w; amt = min(1, width * 1.6 / w); self.h[i] -= k * depth; self.col[i] *= (1 - k * (1 - dark) * amt)[:, None]
        if along is not None:
            v = max(.0042, .5 / self.px); q = np.nonzero(np.abs(d - .026) < 1.6 * v)[0]; i = (I[0][q], I[1][q]); t = np.abs(((along[q] / pitch) % 1) - .5) * pitch; g = np.clip(1 - np.hypot(d[q] - .026, pitch / 2 - t) / (1.7 * v), 0, 1); self.h[i] -= g * .0005; self.col[i] *= (1 - g * .13)[:, None]
    def rings(self, names, stations, **kw):
        m = self.where(*names); s = self.cv.par[..., 0]
        for q in stations: self.groove(m, s - q, **kw)
    def decal(self, img, names, axis, centre, size, side=None, turn=0., strength=1., rough=None, slant=0.):
        """Puts a picture (PIL RGBA) on the parts seen along `axis`: 'L','R' (sides; centre = y, z), 'T','B' (top, bottom; centre = x, y, picture up = forward
        and right = right wing from above). size = (width, height) in metres."""
        P, N = self.cv.pos, self.cv.nrm; m = self.where(*names)
        if axis == 'L': u, v, k = -P[..., 1] + centre[0], P[..., 2] - centre[1], N[..., 0] < -.25       # seen from the left the nose points left
        elif axis == 'R': u, v, k = P[..., 1] - centre[0], P[..., 2] - centre[1], N[..., 0] > .25
        elif axis == 'T': u, v, k = P[..., 0] - centre[0], P[..., 1] - centre[1], N[..., 2] > .25
        else: u, v, k = centre[0] - P[..., 0], P[..., 1] - centre[1], N[..., 2] < -.25
        if turn: c, s = math.cos(math.radians(turn)), math.sin(math.radians(turn)); u, v = u * c + v * s, -u * s + v * c
        u = u + slant * v; m = m & k & (np.abs(u) < size[0] / 2) & (np.abs(v) < size[1] / 2)
        if side is not None: m &= (P[..., 0] > 0) == (side > 0)
        if not m.any(): say('decal missed', axis, centre); return
        im = img.convert('RGBA'); tx = (int(size[0] * self.px * 1.5) + 2, int(size[1] * self.px * 1.5) + 2)
        if tx[0] < im.width: im = im.resize((max(tx[0], 4), max(tx[1], 4)), Image.LANCZOS)
        a = np.asarray(im, np.float32) / 255; h, w = a.shape[:2]
        x = np.clip((u[m] / size[0] + .5) * w - .5, 0, w - 1.001); y = np.clip((.5 - v[m] / size[1]) * h - .5, 0, h - 1.001); i, j = x.astype(int), y.astype(int); fx, fy = (x - i)[:, None], (y - j)[:, None]
        c = (a[j, i] * (1 - fx) + a[j, i + 1] * fx) * (1 - fy) + (a[j + 1, i] * (1 - fx) + a[j + 1, i + 1] * fx) * fy
        al = c[:, 3:] * strength; r = c[:, :3]; r = np.where(r > .04045, ((r + .055) / 1.055) ** 2.4, r / 12.92)
        self.col[m] = self.col[m] * (1 - al) + r * al
        if rough is not None: self.rough[m] = self.rough[m] * (1 - al[:, 0]) + rough * al[:, 0]
    def finish(self, ao, ao_dark=.35, normal_gain=1.):
        """Returns the three pictures: base colour (RGBA), normal, occlusion/roughness/metal."""
        n = self.cv.size; m = self.cv.mask
        if ao.shape[0] != n: ao = np.asarray(Image.fromarray(ao).resize((n, n), Image.BICUBIC))
        ao = np.clip(ao, 0, 1); col = self.col * (1 - ao_dark * (1 - ao))[..., None]
        h = np.where(m, self.h, 0); gx = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) * .5 * self.px; gy = (np.roll(h, 1, 0) - np.roll(h, -1, 0)) * .5 * self.px
        ok = m & np.roll(m, 1, 0) & np.roll(m, -1, 0) & np.roll(m, 1, 1) & np.roll(m, -1, 1); gx, gy = gx * ok * normal_gain, gy * ok * normal_gain
        N = np.stack([-gx, -gy, np.ones_like(gx)], -1); N /= np.linalg.norm(N, axis=-1, keepdims=True)
        base = spread(np.concatenate([srgb(col), self.alpha[..., None]], -1).astype(np.float32), m); base[..., 3] = np.where(m, self.alpha, 1)
        orm = spread(np.stack([ao, np.clip(self.rough, .04, 1), np.clip(self.metal, 0, 1)], -1).astype(np.float32), m)
        to = lambda a: Image.fromarray((np.clip(a, 0, 1) * 255 + .5).astype(np.uint8))
        return to(base), to(N * .5 + .5), to(orm)

# ------------------------------------------------------------------ corner normals, distance versions, GLB
def corners(parts):
    """Triangles of parts with smooth shading up to each part's own angle: (pos, normal, st) per corner."""
    P, N, S = [], [], []
    for p in parts:
        me = to_bpy([p], 'tmp'); me.polygons.foreach_set('use_smooth', [True] * len(me.polygons)); me.set_sharp_from_angle(angle=math.radians(p.sharp)); me.calc_loop_triangles()
        cn = np.zeros(len(me.loops) * 3); me.corner_normals.foreach_get('vector', cn); cn = cn.reshape(-1, 3)
        vi = np.zeros(len(me.loops), int); me.loops.foreach_get('vertex_index', vi); t = np.zeros(len(me.loop_triangles) * 3, int); me.loop_triangles.foreach_get('loops', t)
        P.append(p.V[vi[t]]); N.append(cn[t]); S.append(np.concatenate(p.st)[t] if hasattr(p, 'st') and p.st else np.zeros((len(t), 2))); bpy.data.meshes.remove(me)
    return np.concatenate(P), np.concatenate(N), np.concatenate(S)

def simpler(parts, target, sharp=50.):
    """One mesh of all parts, thinned out to about `target` triangles: (pos, normal, st) per corner."""
    me = to_bpy(parts); me.uv_layers.new(name='UVMap').data.foreach_set('uv', np.concatenate([np.concatenate(p.st) for p in parts]).ravel())
    ob = bpy.data.objects.new('l', me); bpy.context.scene.collection.objects.link(ob); me.calc_loop_triangles(); k = target / max(1, len(me.loop_triangles))
    if k < 1:
        d = ob.modifiers.new('d', 'DECIMATE'); d.ratio = k; d.use_collapse_triangulate = True
        ev = ob.evaluated_get(bpy.context.evaluated_depsgraph_get()); me = bpy.data.meshes.new_from_object(ev)
    me.polygons.foreach_set('use_smooth', [True] * len(me.polygons)); me.set_sharp_from_angle(angle=math.radians(sharp)); me.calc_loop_triangles()
    cn = np.zeros(len(me.loops) * 3); me.corner_normals.foreach_get('vector', cn); vi = np.zeros(len(me.loops), int); me.loops.foreach_get('vertex_index', vi)
    co = np.zeros(len(me.vertices) * 3); me.vertices.foreach_get('co', co); uv = np.zeros(len(me.loops) * 2); me.uv_layers[0].data.foreach_get('uv', uv); t = np.zeros(len(me.loop_triangles) * 3, int); me.loop_triangles.foreach_get('loops', t)
    bpy.data.objects.remove(ob); return co.reshape(-1, 3)[vi[t]], cn.reshape(-1, 3)[t], uv.reshape(-1, 2)[t]

G = lambda a: np.stack([a[..., 0], a[..., 2], -a[..., 1]], -1)        # Blender to game axes

class Glb:
    def __init__(self): self.j = dict(asset=dict(version='2.0', generator='Full Reheat kit'), scene=0, scenes=[dict(nodes=[])], nodes=[], meshes=[], accessors=[], bufferViews=[], materials=[], buffers=[]); self.b = bytearray()
    def view(self, raw, target=None):
        while len(self.b) % 4: self.b.append(0)
        v = dict(buffer=0, byteOffset=len(self.b), byteLength=len(raw)); self.b += raw
        if target: v['target'] = target
        self.j['bufferViews'].append(v); return len(self.j['bufferViews']) - 1
    def acc(self, a, typ, ct, target=None, mm=False, norm=False):
        d = dict(bufferView=self.view(a.tobytes(), target), componentType=ct, count=len(a), type=typ)
        if norm: d['normalized'] = True
        if mm: d['min'], d['max'] = a.min(0).tolist(), a.max(0).tolist()
        self.j['accessors'].append(d); return len(self.j['accessors']) - 1
    def picture(self, im, q=88, lossless=False):
        f = io.BytesIO(); im.save(f, 'WEBP', quality=q, lossless=lossless, method=5); j = self.j
        j.setdefault('images', []).append(dict(bufferView=self.view(f.getvalue()), mimeType='image/webp')); j.setdefault('textures', []).append(dict(extensions=dict(EXT_texture_webp=dict(source=len(j['images']) - 1))))
        j['extensionsUsed'] = j['extensionsRequired'] = ['EXT_texture_webp']; return len(j['textures']) - 1
    def material(self, **m): self.j['materials'].append(m); return len(self.j['materials']) - 1
    def mesh(self, name, prims):
        """prims: list of (pos, normal, st or None, material, colour or None), one row per triangle corner; equal corners are shared."""
        out = []
        for P, N, S, mat, C in prims:
            # no slivers of no size: they have no direction
            T = P.reshape(-1, 3, 3); ok = np.linalg.norm(np.cross(T[:, 1] - T[:, 0], T[:, 2] - T[:, 0]), axis=1) > 1e-9; k = np.repeat(ok, 3); P, N = P[k], N[k]; S = S[k] if S is not None else None; C = C[k] if C is not None else None
            P, N = G(P).astype('<f4'), G(N).astype('<f4'); N /= np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-9); N = np.round(N * 128) / 128; P = np.round(P * 2048) / 2048; cols = [P, N]   # round binary numbers: same size in memory, about half the size once zipped
            if S is not None: S = (np.round(np.stack([S[:, 0], 1 - S[:, 1]], 1) * 16384) / 16384).astype('<f4'); cols.append(S)
            if C is not None: cols.append(C.round(3))
            _, first, inv = np.unique(np.concatenate(cols, 1), axis=0, return_index=True, return_inverse=True); inv = inv.ravel()
            a = dict(POSITION=self.acc(P[first], 'VEC3', 5126, 34962, True), NORMAL=self.acc(N[first], 'VEC3', 5126, 34962))
            if S is not None: a['TEXCOORD_0'] = self.acc(S[first], 'VEC2', 5126, 34962)
            if C is not None: a['COLOR_0'] = self.acc(C[first].astype('<f4'), 'VEC3', 5126, 34962) if C.max() > 1 else self.acc(np.concatenate([np.clip(C[first], 0, 1) * 255 + .5, np.full((len(first), 1), 255)], 1).astype(np.uint8), 'VEC4', 5121, 34962, norm=True)
            ix = inv.astype('<u2' if len(first) < 65536 else '<u4'); out.append(dict(attributes=a, indices=self.acc(ix, 'SCALAR', 5123 if len(first) < 65536 else 5125, 34963), material=mat))
        self.j['meshes'].append(dict(name=name, primitives=out)); return len(self.j['meshes']) - 1
    def node(self, name, parent=None, mesh=None, at=None, extras=None):
        n = dict(name=name)
        if mesh is not None: n['mesh'] = mesh
        if at is not None: n['translation'] = G(np.array(at, float)).tolist()
        if extras: n['extras'] = extras
        self.j['nodes'].append(n); i = len(self.j['nodes']) - 1
        if parent is None: self.j['scenes'][0]['nodes'].append(i)
        else: self.j['nodes'][parent].setdefault('children', []).append(i)
        return i
    def save(self, path):
        while len(self.b) % 4: self.b.append(0)
        self.j['buffers'] = [dict(byteLength=len(self.b))]; h = json.dumps(self.j, separators=(',', ':')).encode(); h += b' ' * (-len(h) % 4)
        with open(path, 'wb') as f: f.write(struct.pack('<4sII', b'glTF', 2, 28 + len(h) + len(self.b)) + struct.pack('<I4s', len(h), b'JSON') + h + struct.pack('<I4s', len(self.b), b'BIN\0') + self.b)

def skin_material(g, base, normal, orm, name='skin', blend=False, tex=None):
    t = tex or (g.picture(base, 88), g.picture(normal, 90), g.picture(orm, 85))
    m = dict(name=name, pbrMetallicRoughness=dict(baseColorTexture=dict(index=t[0]), metallicRoughnessTexture=dict(index=t[2])), normalTexture=dict(index=t[1]), occlusionTexture=dict(index=t[2]))
    if blend: m['alphaMode'] = 'BLEND'
    return g.material(**m), t

def plugs(parts, P, N, S):
    """Simpler versions have no intake duct: its dark end face (Part.far = the same corners just inside the lip) closes the hole."""
    for p in parts:
        if not hasattr(p, 'far'): continue
        V, p.V = p.V, p.far; a, b, c = corners([p]); p.V = V; P, N, S = np.concatenate([P, a]), np.concatenate([N, b]), np.concatenate([S, c])
    return P, N, S

def export(path, parts, pictures, lods=(6000, 900, 200), markers=(), colours=None):
    """Writes lod0 (moving parts on their hinges), lod1 and lod2 (one mesh each), and the markers. Parts with mat 'canopy' share the skin's pictures but are see-through."""
    g = Glb(); skin, tex = skin_material(g, *pictures); info = {}
    glass = [p for p in parts if p.mat == 'canopy']; clear = skin_material(g, *pictures, name='canopy', blend=True, tex=tex)[0] if glass else None
    root = g.node('lod0'); still = [p for p in parts if p.node is None and p.mat == 'skin']
    prims = [(*corners(still), skin, None)]
    if glass: prims.append((*corners(glass), clear, None))
    g.node('hull', root, g.mesh('hull', prims)); n0 = sum(len(q[0]) for q in prims) // 3
    for node in dict.fromkeys(p.node for p in parts if p.node):
        ps = [p for p in parts if p.node == node]; at, ax = ps[0].hinge; P, N, S = corners(ps); n0 += len(P) // 3
        ex = dict(axis=[round(float(v), 5) for v in G(np.array(ax, float))])
        if ps[0].spin: ex['spin'] = True
        if ps[0].limits: ex['min'], ex['max'] = ps[0].limits
        g.node(node, root, g.mesh(node, [(P - np.array(at), N, S, skin, None)]), at, ex)
    info['lod0'] = n0
    # wheels, swinging wings, propellers and rotors stay parts of their own in lod1 too
    near = list(dict.fromkeys(p.node for p in parts if p.node and re.match(r'gear|swing|prop|rotor|deployed|stowed', p.node))); far = [p for p in parts if (not p.keep or p.mat == 'canopy') and p.node != 'gear']
    for k, t in enumerate(lods, 1):
        own = near if k == 1 else []; top_ = g.node(f'lod{k}'); ps = [p for p in far if p.node not in own]; P, N, S = simpler(ps, t, (50, 60, 80)[min(k, 3) - 1]); P, N, S = plugs(parts, P, N, S); g.node('hull', top_, g.mesh(f'lod{k}', [(P, N, S, skin, None)])); info[f'lod{k}'] = len(P) // 3
        for node in own:
            q = [p for p in parts if p.node == node]; at, ax = q[0].hinge; n_ = sum(len(f) - 2 for p in q for f in p.F); P, N, S = simpler(q, max(60, n_ * .35), 50)
            g.node(node, top_, g.mesh(node + '_1', [(P - np.array(at), N, S, skin, None)]), at, {**dict(axis=[round(float(v), 5) for v in G(np.array(ax, float))]), **({'spin': True} if q[0].spin else {}), **(dict(min=q[0].limits[0], max=q[0].limits[1]) if q[0].limits else {})}); info['lod1'] += len(P) // 3
    for name, at, ex in markers: g.node(name, None, None, at, ex)
    g.save(path); info['bytes'] = os.path.getsize(path); say('wrote', path, info); return info

def export_plain(path, lods, moving=(), markers=(), pictures=None, shared=None):
    """For families that do their own layout and share one picture set (ships, vehicles).
    lods = [(pos, normal, st or None, colour or None), ...] rows per triangle corner, Blender axes, lod0 first.
    moving = [(node name, pos, normal, st, colour, place on the hinge, dict(axis=[x, y, z] in GAME axes, spin/min/max...), lod number)], positions in model axes.
    markers = [(name, place, dict or None)]. pictures = (base, normal, orm) PIL pictures to put in the file; or shared = 'ships': no pictures in the
    file, the game's loader gives material `skin:ships` the family's shared set. Colours may go above 1 (kept as floats)."""
    g = Glb()
    if pictures: mat = skin_material(g, *pictures)[0]
    else: mat = g.material(name='skin' if not shared else f'skin:{shared}', pbrMetallicRoughness=dict(metallicFactor=0, roughnessFactor=.6))
    root, info = [], {}
    for k, (P, N, S, C) in enumerate(lods):
        r = g.node(f'lod{k}'); root.append(r); g.node('hull', r, g.mesh(f'lod{k}', [(np.asarray(P), np.asarray(N), S, mat, C)])); info[f'lod{k}'] = len(P) // 3
    for name, P, N, S, C, at, ex, k in moving: g.node(name, root[k], g.mesh(name, [(np.asarray(P) - np.array(at), np.asarray(N), S, mat, C)]), at, ex); info[f'lod{k}'] += len(P) // 3
    for name, at, ex in markers: g.node(name, None, None, at, ex)
    g.save(path); info['bytes'] = os.path.getsize(path); say('wrote', path, info); return info
