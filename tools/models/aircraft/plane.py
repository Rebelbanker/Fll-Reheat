"""Most aircraft from their three-view: tables in the drawing's own pixels, one call a part. See lightning-f6.py for the pattern.
Axes as in fr_kit; s = metres aft of the nose tip; rows of a body: (px along, py top, py bottom, half width px, py of the widest line, boxiness above, below)."""
import argparse
from fr_aircraft import *
ROOT = '/mnt/project-files/models'

class Loft(Hull):
    """Hull whose sections are superellipses: {s: (zt, zb, half width, z widest, n above, n below)}."""
    def __init__(self, y0, st, m=12, axis=0.):
        self.y0, self.m, self.ax = y0, m, axis; self.S = sorted(st); self.C = [curve([(s, st[s][k]) for s in self.S]) for k in range(6)]
    def ring(self, s):
        zt, zb, w, zc, a, b = (float(f(s)) for f in self.C); zt = max(zt, zb + 2e-3); zc = min(max(zc, zb + 1e-3), zt - 1e-3); x, z = ring(max(w, 1e-3), zt, zb, zc, a, b, self.m); r = np.stack([x, z], 1); return r, np.linspace(0, 1, self.m + 1)
    def top(self, s, x):
        r, _ = self.ring(s); k = int(np.argmax(r[:, 0])) + 1; return float(np.interp(abs(x - self.ax), r[:k, 0], r[:k, 1])) if abs(x - self.ax) <= r[:, 0].max() else -99.
    def bottom(self, s, x):
        r, _ = self.ring(s); k = int(np.argmax(r[:, 0])); q = r[k:][::-1]; return float(np.interp(abs(x - self.ax), q[:, 0], q[:, 1])) if abs(x - self.ax) <= r[:, 0].max() else 99.

class Plane:
    def __init__(self, id, length, nose_to_cg, top, k, x0, fin_y, cy, dirn=1, x0t=None, kt=None, dirt=None):
        """k = drawing pixels a metre, x0 = px of the nose tip (side view), fin_y = py of the fin's top, cy = centre line in the top view; x0t, kt, dirt = the same for the top view if they differ."""
        ap = argparse.ArgumentParser(); ap.add_argument('--out', default=f'/home/claude/work/out/{id}'); ap.add_argument('--size', type=int, default=2048); ap.add_argument('--base', type=int, default=0); ap.add_argument('--samples', type=int, default=8); self.A = ap.parse_args()
        self.id, self.y0, self.top, self.k, self.x0, self.fy, self.cy, self.d = id, nose_to_cg, top, k, x0, fin_y, cy, dirn; self.kt, self.x0t, self.dt = kt or k, x0 if x0t is None else x0t, dirt or dirn
        self.parts, self.solid, self.lofts, self.wings, self.M, self.glass, self.length = [], [], [], [], [], [], length; self.deep = []; self._b = []
    # ---- drawing to metres
    def s(self, px): return (px - self.x0) * self.d / self.k
    def st(self, px): return (px - self.x0t) * self.dt / self.kt
    def z(self, py): return self.top - (py - self.fy) / self.k
    def Y(self, s): return self.y0 - s
    def add(self, *p): self.parts.extend(p); return p[0] if p else None
    def rows(self, rows):
        return {self.s(r[0]): (self.z(r[1]), self.z(r[2]), r[3] / self.kt, self.z(r[4] if len(r) > 4 and r[4] is not None else (r[1] + r[2]) / 2), r[5] if len(r) > 5 else 2.2, r[6] if len(r) > 6 else 2.2) for r in rows}
    # ---- bodies
    def loft(self, name, rows, axis=0., m=12, step=.3, lines=(), cut=None, solid=True, both=False, along=(.25, .5, .75), sharp=35, shear=None, sway=None, metres=False, part=True, s0=None, s1=None, density=1., ends=(False, False), node=None):
        """A body. axis = centre line off to the right (engine pods), both = and its mirror; shear(s, z) = metres aft added to the points (slanted intakes). Name = paint name."""
        L = Loft(self.y0, rows if metres else self.rows(rows), m, axis); L.shear, L.sway = shear, sway; ps = []
        if part:
            p = L.part(name, s0, s1, step=step, lines=lines, cut=cut, sharp=sharp, density=density); ps.append(p)
            for e, k in zip(ends, (0, -1)):
                if e: ps.append(self.lid(L, [s0 or L.S[0], s1 or L.S[-1]][k], name, k == 0))
        sol = L.part('solid', s0, s1, step=.5); sol.closed = True
        for p in ps + [sol]: self._shear(p, L)
        if solid: self.solid.append(sol)
        self.add(*ps)
        if both: self.add(*[p.copy_mirror() for p in ps]); solid and self.solid.append(self._c(sol.copy_mirror()))
        if name not in [q[0] for q in self.lofts]: self.lofts.append((name, along))
        L.name = name; self._b.append(L); return L
    def _c(self, p): p.closed = True; return p
    def _shear(self, p, L):
        f, g = L.shear, L.sway; S = self.y0 - p.V[:, 1]
        if f: p.V[:, 1] -= [f(a, v[2]) for a, v in zip(S, p.V)]
        if g: p.V[:, 0] += [g(a) for a in S]
        return p
    def lid(self, L, s, paint, front=False, inset=0., **kw):
        r, _ = L.ring(s); c = r[:, 1].mean(); r = np.stack([np.maximum(r[:, 0] - inset * (r[:, 0] > 0), 0), c + (r[:, 1] - c) * (1 - inset / max(np.ptp(r[:, 1]) / 2, .05))], 1)
        p = cap(paint, [(x + L.ax, self.Y(s), z) for x, z in np.vstack([r, (r * [-1, 1])[::-1][1:-1]])], paint=paint, **kw); q = p.V[list(p.F[0])]
        if (np.cross(q[1] - q[0], q[2] - q[0])[1] > 0) != front: p.flip()
        return p
    def mouth(self, L, s=None, depth=1.6, lip=.022, both=False, inner='intake-in', face='engine-face'):
        """Open front end of a body: lip, duct, dark face."""
        s = L.S[0] if s is None else s; d = L.part('duct', s, s + depth, step=.5, inset=lip, paint=inner, density=.4, hidden_ok=True).flip(); d.closed = False
        ps = [d, L.rim('lip', s, lip, paint='lip', hidden_ok=True, density=.8), self.lid(L, s + depth, face, True, lip, hidden_ok=True, density=.25)]
        for p in ps: self._shear(p, L)
        ps[2].far = self._shear(self.lid(L, s + .12, face, True, lip), L).V
        # the rim must look forward
        q = ps[1].V[list(ps[1].F[0])]; np.cross(q[1] - q[0], q[2] - q[0])[1] < 0 and ps[1].flip()
        self.add(*ps); both and self.add(*[p.copy_mirror() for p in ps]); self.deep.append((s, s + depth))
    def cockpit(self, body, rows, glass, frames, eyes, spine=None, back=None, tilt=16, helmet='helmet', floor=.95, frame=.03, side=.032, width=None, m=12, screen=None, sill=None):
        """Canopy and spine in one: rows as for a body. glass = (px0, px1) see-through; frames = [(px at the sill, slant)] bars across; eyes = [(px, py)]. The body is cut open under the glass.
        screen = (px, half width px): a flat armoured pane in front, from the glass's start back to px.
        sill = [(px, py)]: lower edge of the glass as drawn; what lies between it and the body is metal, painted like the body."""; self.screen = None
        L = Loft(self.y0, self.rows(rows), m); g0, g1 = self.s(glass[0]), self.s(glass[1]); self.canopy = L; B = body
        def edge(s):  # where canopy and body meet
            a, b = 0., L.ring(s)[0][:, 0].max() * .999
            if L.top(s, 0) <= B.top(s, 0): return 0., B.top(s, 0)
            for _ in range(24): c = (a + b) / 2; a, b = (c, b) if L.top(s, c) > B.top(s, c) else (a, c)
            return a, B.top(s, a)
        S = np.linspace(g0, g1, 41); E = np.array([edge(s) for s in S]); self.ex = lambda s: np.interp(s, S, E[:, 0]); self.ez = lambda s: np.interp(s, S, E[:, 1]); self.g = (g0, g1)
        f = lambda V: self.ex(self.y0 - V[:, 1]) - .02 - np.abs(V[:, 0]) - 9 * (V[:, 2] < self.ez(self.y0 - V[:, 1]) - .35)
        for p in [q for q in self.parts if q.name == B.name]:
            split(p, f, lambda V: (self.y0 - V[:, 1] > g0 - .5) & (self.y0 - V[:, 1] < g1 + .5)); c = [p.V[list(q)].mean(0) for q in p.F]
            k = [not (g0 + .03 < self.y0 - q[1] < g1 - .03 and abs(q[0]) < self.ex(self.y0 - q[1]) - .02 and q[2] > self.ez(self.y0 - q[1]) - .35) for q in c]; p.F, p.uv, p.par = ([x for x, y in zip(l, k) if y] for l in (p.F, p.uv, p.par))
        q = L.part('canopy', g0, g1, step=.14, mat='canopy', sharp=45, density=1.8); q.closed = False
        if sill: kk = sorted((self.s(a), self.z(b)) for a, b in sill); self.sz = lambda s: np.maximum(self.ez(s), np.interp(s, *zip(*kk)))
        else: self.sz = self.ez
        over = lambda V: V[:, 2] - self.sz(self.y0 - V[:, 1]) + .01
        if sill:  # the metal rail under the glass, with an inside
            r_ = L.part(B.name, g0, g1, step=.14, sharp=45); r_.closed = False; low = lambda V: V[:, 2] - self.ez(self.y0 - V[:, 1]) + .01; split(r_, over); split(r_, low)
            k_ = [over(c[None])[0] < 0 and low(c[None])[0] > 0 for c in (r_.V[list(f)].mean(0) for f in r_.F)]; r_.F, r_.uv, r_.par = ([x for x, y in zip(l, k_) if y] for l in (r_.F, r_.uv, r_.par))
            if r_.F:
                i_ = L.part('tub', g0, g1, step=.14, paint='tub', density=.35, hidden_ok=True); i_.closed = False; split(i_, over); split(i_, low); k_ = [over(c[None])[0] < 0 and low(c[None])[0] > 0 for c in (i_.V[list(f)].mean(0) for f in i_.F)]; i_.F, i_.uv, i_.par = ([x for x, y in zip(l, k_) if y] for l in (i_.F, i_.uv, i_.par))
                i_.V = i_.V * [.975, 1, 1]; i_.flip(); self.add(r_, i_)
        self.add(q); split(q, over); k = [over(q.V[list(f)].mean(0)[None])[0] > 0 for f in q.F]; q.F, q.uv, q.par = ([x for x, y in zip(l, k) if y] for l in (q.F, q.uv, q.par))
        if screen:
            se, hw = self.s(screen[0]), screen[1] / self.kt; self.screen = (se, hw); fr = lambda V: self.y0 - V[:, 1] < se + .005; split(q, lambda V: np.abs(V[:, 0]) - hw, lambda V: self.y0 - V[:, 1] < se + .15)
            for i in np.nonzero(fr(q.V) & (np.abs(q.V[:, 0]) < hw))[0]: t = L.top(self.y0 - q.V[i, 1], hw); q.V[i, 2] = min(q.V[i, 2], t) if t > -50 else q.V[i, 2]
            q.sharp = 14
        if L.S[-1] > g1 + .05: self.add(L.part('spine', g1, None, step=.3)); self.solid.append(self._c(L.part('solid', g1, None, step=.5))); self.lofts.append(('spine', ()))
        if L.S[0] < g0 - .05: self.add(L.part('spine', None, g0, step=.2))
        # trough
        T = np.linspace(g0 + .01, g1 + .01, 8); fl = min(self.z(e[1]) for e in eyes) - floor; K = dict(density=.35, hidden_ok=True, paint='tub'); rr = np.array([[(-self.ex(s), self.Y(s), self.ez(s) + .01), (-self.ex(s) * .9, self.Y(s), fl), (self.ex(s) * .9, self.Y(s), fl), (self.ex(s), self.Y(s), self.ez(s) + .01)] for s in T])
        p = grid_part('tub', rr, [[(i, j) for j in range(4)] for i in range(8)], **K); q = p.V[list(p.F[len(p.F) // 2])]; n = np.cross(q[1] - q[0], q[2] - q[0]); n.dot([0, 0, 1]) < -1e-6 and p.flip(); p.sharp = 30
        self.add(p); [self.add(box('bulk', (-self.ex(s) * .9, self.Y(s) - .02, fl), (self.ex(s) * .9, self.Y(s), float(self.ez(s)) - .02), **K)) for s in (g1 - .08,)]
        # walls at both ends of the opening, from the floor to the top of the canopy, so that nobody looks into the hollow spine or nose
        for s_, way in ((g1, 1), (g0 + .02, -1)):
            R_ = L.ring(s_)[0]; z0_ = float(self.ez(s_)); top_ = sorted([(float(x) * .995, float(z) - .003) for x, z in R_ if z > z0_ and x > 1e-3], key=lambda q: -q[1]); x_ = max([x for x, z in top_] + [float(self.ex(s_)) * .995])
            half = [(0., max(float(L.top(s_, 0)), z0_) - .002)] + top_ + [(x_, min(z0_, half_z) - .03) for half_z in [top_[-1][1] if top_ else z0_]] + [(x_ * .95, fl)]; y_ = self.Y(s_) - .004 * way
            w_ = grid_part('tub', np.array([[(-x, y_, z), (x, y_, z)] for x, z in half]), [[(i, k) for k in range(2)] for i in range(len(half))], **K)
            if not w_.F: continue  # the opening ends in a point
            f_ = w_.V[list(w_.F[-1])]; np.cross(f_[1] - f_[0], f_[2] - f_[0])[1] * way < 0 and w_.flip(); w_.sharp = 30; w_.closed = False; self.add(w_)
        for i, (px, py) in enumerate(eyes):
            e = (0, self.Y(self.s(px)), self.z(py)); self.add(*crew(e, tilt, helmet)); self.M.append((f'at_seat_{i + 1}', e, None)); s = self.s(px) - .62; w = min(float(self.ex(s)), float(self.ex(max(s - .3, g0 + .02)))) * .8; zc = min(float(self.ez(s)) + .09, self.z(py) - .17, L.top(max(s - .3, g0), w) - .03, L.top(max(s - .3, g0), 0) - .06)
            if s > g0 + .1 and w > .05 and zc > -50: self.add(box('coaming', (-w, self.Y(s), zc - .4), (w, self.Y(s) + .3, zc), paint='black', density=.35, hidden_ok=True))
        self.glass = [(self.s(a), b) for a, b in frames]; self.frame, self.bar = side, frame; return L
    # ---- surfaces
    def wing(self, name, secs, tc=(.05, .04), kind='naca', ctl=(), metres=False, m=12, fin=None, both=True, ribs=(.25, .5, .75), spars=(.15, .45, .7), density=1., tip=True, at_x=0., cant=0., solid=False, node=None, hinge=None, n=None, blunt=.004):
        """secs = (half span px, px LE, px TE, py height) for wings; fins: fin='side' with (py height, px LE, px TE) from the side view. ctl = (u0, u1, c0, c1) outlines of moving parts in shares of span and chord."""
        q = []
        for i, a in enumerate(secs):
            t = tc[0] + (tc[1] - tc[0]) * i / max(1, len(secs) - 1)
            if metres: q.append(tuple(a) + (t,))
            elif fin: q.append((self.z(a[0]), self.Y(self.s(a[1])), self.Y(self.s(a[2])), 0, t))
            else: q.append((a[0] / self.kt, self.Y(self.st(a[1])), self.Y(self.st(a[2])), self.z(a[3]), t))
        if fin: z0 = q[0][0]; q = [(a[0] - z0,) + a[1:] for a in q]
        W = Wing(q, kind); p = W.piece(name, 0, 1, m=m, n=n, density=density, blunt=blunt); p.sharp = 40
        if fin:
            p = fin_up(p); c = math.radians(cant); p.V = np.stack([p.V[:, 0] * math.cos(c) + p.V[:, 2] * math.sin(c) + at_x, p.V[:, 1], z0 - p.V[:, 0] * math.sin(c) + p.V[:, 2] * math.cos(c)], 1)
        ps = [p] + ([p.copy_mirror()] if both and not (fin and not at_x) else []); self.add(*ps)
        if not any(w[0] == name for w in self.wings): self.wings.append((name, W, ctl, ribs, spars))
        return W
    def pod(self, name, at, prof, squash=(1, 1), both=False, n=16, axis=(0, -1, 0), **kw):
        """Turned shape in metres: at = (x, s, z), prof = (distance aft, radius)."""
        prof = [q for q in prof]; prof = ([(prof[0][0], 1e-4)] if prof[0][1] > 2e-3 else []) + prof + ([(prof[-1][0], 1e-4)] if prof[-1][1] > 2e-3 else [])     # closed ends
        p = turn(name, prof, (at[0], self.Y(at[1]), at[2]), axis, n, squash, **kw); self.add(p); both and self.add(p.copy_mirror())
    def rod(self, name, a, b, r, r2=None, n=8, both=False, **kw):
        p = tube(name, (a[0], self.Y(a[1]), a[2]), (b[0], self.Y(b[1]), b[2]), r, r2, n, **kw); self.add(p); both and self.add(p.copy_mirror())
    def plate(self, name, pts, t=.02, both=False, **kw):
        """Flat plate through 3 or 4 points (x, s, z), t thick."""
        P = np.array([(a[0], self.Y(a[1]), a[2]) for a in pts], float); n = np.cross(P[1] - P[0], P[2] - P[0]); n /= np.linalg.norm(n); m = len(P); V = np.vstack([P + n * t / 2, P - n * t / 2]); F = [tuple(range(m)), tuple(range(2 * m - 1, m - 1, -1))] + [(i, i + m, (i + 1) % m + m, (i + 1) % m) for i in range(m)]
        e = P[1] - P[0]; e /= np.linalg.norm(e); g = np.cross(n, e); uv = [[((V[i] - P[0]) @ e + 30 * (j > 0), (V[i] - P[0]) @ g) for i in f] if j < 2 else [(60 + 9 * j, 0), (60 + 9 * j, t), (61 + 9 * j, t), (61 + 9 * j, 0)] for j, f in enumerate(F)]
        p = Part(name, V, F, uv, [[(0, 0)] * len(f) for f in F], **kw).outward(); self.add(p); both and self.add(p.copy_mirror()); return p
    def pylon(self, x, s, length, z, h=.35, t=.05, both=True, hang=None, paint='pylon', lean=.1, wing='wing'):
        """Streamlined pylon from the wing (z) down by h, with a marker where the store hangs; length along, s = its front at the bottom. h=0: marker only."""
        if h:
            W = next((w[1] for w in self.wings if w[0] == wing and x > .3), None); le = -99.
            if W is not None and W.s[0, 0] <= x <= W.s[-1, 0] + .2: le = self.y0 - float(np.interp(x, W.s[:, 0], W.s[:, 1])) + .1        # the top never stands out ahead of the wing
            c = np.array([(0, .05), (.03, .45), (.12, .9), (.3, 1), (.7, 1), (.92, .5), (1, .05)]); q = np.vstack([c, (c * [1, -1])[::-1]]); P = []
            for f in (0, .45, .85, 1):
                a0, a1 = s + lean * (1 - f), s + length * (1 - .12 * f); a0 = max(a0, le + (s - .12 - le) * min(1, f / .85)) if f < .85 else max(s, le - .35); a1 = max(a1, a0 + .5 * length); P.append([(x + b * t * (.8 if f == 1 else 1), self.Y(a0 + a * (a1 - a0)), z + .05 - f * (h + .05)) for a, b in np.vstack([q, q[:1]])])
            p = grid_part(paint, P, [[(i, j / len(q)) for j in range(len(q) + 1)] for i in range(4)]); v = p.V[list(p.F[1])]; np.cross(v[1] - v[0], v[2] - v[0])[0] < 0 and p.flip(); b_ = cap(paint, np.array(P[-1])[:-1]); v = b_.V[list(b_.F[0])]; np.cross(v[1] - v[0], v[2] - v[0])[2] > 0 and b_.flip(); p = join(paint, [p, b_], sharp=40); self.add(p); both and self.add(p.copy_mirror())
        n = sum(a[0].startswith('at_station') for a in self.M); at = (x, self.Y(s + length * .5 if hang is None else hang), z - h)
        for i, q in enumerate([-x] + ([x] if both and x else [])): self.M.append((f'at_station_{n + i + 1}', (q,) + at[1:], None))
    def swing(self, names, pivot, sweep, limits):
        """Swinging wings: turns the named parts aft by `sweep` degrees about pivot (x, s) and makes them nodes swing_r, swing_l; limits = degrees from there (spread, swept)."""
        c, s_ = math.cos(math.radians(sweep)), math.sin(math.radians(sweep))
        for p in [q for q in self.parts if q.name in names]:
            k = 1 if p.V[:, 0].mean() > 0 else -1; at = np.array([k * pivot[0], self.Y(pivot[1]), 0]); d = p.V - at; p.V = np.stack([d[:, 0] * c + k * d[:, 1] * s_, -k * d[:, 0] * s_ + d[:, 1] * c, d[:, 2]], 1) + at
            p.node, p.hinge, p.limits = ('swing_r' if k > 0 else 'swing_l'), ((at[0], at[1], float(p.V[:, 2].mean())), (0, 0, -k)), limits
    def jet(self, x, s, z, r0, r1, length, depth=1.3, both=False, petals=20, squash=(1, 1), axis=(0, -1, 0), mark=True):
        ps = nozzle('nozzle', (x, self.Y(s), z), r0, r1, length, petals, depth, squash=squash, axis=axis); self.add(*ps); both and self.add(*[p.copy_mirror() for p in ps]); n = sum(a[0].startswith('at_nozzle') for a in self.M)
        for i, q in enumerate([x] + ([-x] if both else [])): mark and self.M.append((f'at_nozzle_{n + i + 1}', (q, self.Y(s), z), dict(radius=round(r1, 3))))
    def leg(self, x, s, z0, zg, r, w, wheels=1, axles=1, gap=1., lean=0., strut=.07, door=None, splay=0., pair=None, both=True):
        """Landing gear, drawn only on the ground: x, s of the wheels, z0 top of the leg, zg ground, r, w wheel; lean, splay = the leg's top moved aft, inwards."""
        K = dict(node='gear', hinge=((0, 0, 0), (1, 0, 0)), hidden_ok=True); Y = self.Y(s); za = zg + r; ps = [tube('leg', (x - splay, Y - lean, z0), (x - splay * .42, Y - lean * .42, za + (z0 - za) * .42), strut, strut, 10, density=.5, **K), tube('chrome', (x - splay * .45, Y - lean * .45, za + (z0 - za) * .45), (x, Y, za), strut * .66, None, 8, density=.4, **K), tube('leg', (x - splay * .42, Y - lean * .42 + strut, za + (z0 - za) * .42), (x - splay * .2, Y + strut * 3.2, za + (z0 - za) * .24), strut * .28, None, 5, density=.3, **K), tube('leg', (x - splay * .2, Y + strut * 3.2, za + (z0 - za) * .24), (x, Y + strut, za + r * .25), strut * .28, None, 5, density=.3, **K), tube('leg', (x - splay, Y - lean - .55, z0), (x, Y - .04, za + (z0 - za) * .35), strut * .45, None, 6, density=.4, **K)]
        pair = pair or w * 1.5; xs = [0] if wheels == 1 else [-pair / 2, pair / 2]
        for a in range(axles):
            dy = (a - (axles - 1) / 2) * gap; ps.append(tube('leg', (x - max(pair / 2, .1) if wheels > 1 else x - .1, Y - dy, za), (x + (pair / 2 if wheels > 1 else .1), Y - dy, za), strut * .6, None, 6, density=.4, **K))
            for dx in xs: ps.append(turn('tyre', [(0, r * .45), (0, r * .86), (w * .12, r * .97), (w * .5, r), (w * .88, r * .97), (w, r * .86), (w, r * .45)], (x + dx - w / 2, Y - dy, za), (1, 0, 0), 18, density=.5, **K)); ps += [turn('hub', [(w * .08, 1e-4), (w * .01, r * .47)], (x + dx - w / 2, Y - dy, za), (1, 0, 0), 12, density=.5, **K).flip(), turn('hub', [(-w * .08, 1e-4), (-w * .01, r * .47)], (x + dx + w / 2, Y - dy, za), (1, 0, 0), 12, density=.5, **K)]
        if axles > 1: ps.append(tube('leg', (x, Y + gap * (axles - 1) / 2, za), (x, Y - gap * (axles - 1) / 2, za), strut * .8, None, 6, density=.4, **K))
        if door: dx, l, h = door; ps.append(box('gear-door', (x + dx - .015, Y - l / 2 - lean, z0 - h), (x + dx + .015, Y + l / 2 - lean, z0), density=.6, **K))
        self.add(*ps); both and x and self.add(*[p.copy_mirror() for p in ps])
    def _blade(self, r0, r1, c0, c1, t, twist, sweep=0.):
        """One blade along +x in its own frame: (span, along the disc, along the axis)."""
        R = [(r0, c0 * .55, twist * 1.25), (r0 + (r1 - r0) * .25, c0, twist), (r0 + (r1 - r0) * .7, (c0 + c1) / 2, twist * .55), (r1, c1, twist * .35)]; P = []
        for r, c, a in R:
            a = math.radians(a); q = [(-.5, 0), (-.1, .5), (.5, 0), (-.1, -.5), (-.5, 0)]; w = sweep * ((r - r0) / (r1 - r0)) ** 2; P.append([(r, c * u * math.cos(a) - t * v * math.sin(a) - w, c * u * math.sin(a) + t * v * math.cos(a)) for u, v in q])
        return np.array(P)
    def _wheel(self, node, at, axis, blades, B, paint, hub, phase=0., sense=1):
        ax = np.array(axis, float); ax /= np.linalg.norm(ax); e1 = np.cross(ax, [0, 0, 1.]) if abs(ax[2]) < .9 else np.array([1., 0, 0]); e1 /= np.linalg.norm(e1); e2 = np.cross(ax, e1); K = dict(node=node, hinge=(tuple(at), tuple(ax * sense)), spin=True, hidden_ok=True, density=.5); at = np.array(at, float)
        for i in range(blades):
            a = 2 * math.pi * i / blades + phase; u, v = e1 * math.cos(a) + e2 * math.sin(a), -e1 * math.sin(a) + e2 * math.cos(a); P = at + B[..., :1] * u + B[..., 1:2] * v * sense + B[..., 2:] * ax
            q = grid_part(paint, P, [[(j / 3, k / 4) for k in range(5)] for j in range(4)], **K); q.sharp = 50; q.outward(); self.add(q); e = cap(paint, P[-1][:-1], **K); f = e.V[list(e.F[0])]; np.cross(f[1] - f[0], f[2] - f[0]).dot(u) < 0 and e.flip(); self.add(e)
        for h in hub: h.node, h.hinge, h.spin, h.keep = node, (tuple(at), tuple(ax * sense)), True, True; self.add(h)
    def prop(self, x, s, z, r, blades=4, chord=.35, hub=.35, spin=.9, both=False, contra=0., sense=1):
        """Propeller in front of a pod at (x, s, z): spinner of radius hub and length spin; contra = metres between two discs turning against each other."""
        for q in ([x, -x] if both else [x]):
            for k in range(2 if contra else 1):
                n = 1 + len({p.node for p in self.parts if p.node and p.node.startswith('prop')}); at = (q, self.Y(s + k * contra), z); prof = [(0, 1e-4), (spin * .12, hub * .42), (spin * .45, hub * .83), (spin, hub)] if k == 0 else [(0, hub), (contra, hub * 1.02)]
                self._wheel(f'prop_{n}', at, (0, 1, 0), blades, self._blade(hub * .8, r, chord, chord * .75, chord * .16, 48), 'blade', [turn('spinner', prof, (q, self.Y(s + k * contra - (spin * .6 if k == 0 else contra * .5)), z), (0, -1, 0), 14, density=.6)], sense=sense * (1 - 2 * k))
    def rotor(self, x, s, z, r, blades, chord, hub=.25, axis=(0, 0, 1), root=.16, droop=.02, sense=1, hubs=()):
        n = 1 + len({p.node for p in self.parts if p.node and p.node.startswith('rotor')}); B = self._blade(r * root, r, chord, chord, chord * .13, 9); B[..., 2] -= droop * r * (B[..., 0] / r) ** 2; B = np.concatenate([B[:1] * [0, .3, 1] + [hub * .5, 0, 0], B]); at = (x, self.Y(s), z); K = {}
        B = np.stack([B[0], B[1], B[2], B[4]]); up = np.array(axis, float); self._wheel(f'rotor_{n}', at, axis, blades, B, 'blade', [turn('rotorhub', [(-hub * .7, hub * .55), (-hub * .25, hub), (hub * .25, hub), (hub * .5, hub * .4), (hub * .55, 1e-4)], at, tuple(up), 14, density=.6)] + list(hubs), sense=sense)
    def panes(self, names, polys, view='side', frame=.03, lim=None, col='#141b1f'):
        """Painted windows: polygons in metres, (s, z) from the side or (x, z) from ahead (only where s < lim); a darker rim is the frame."""
        pt = self.pt; m0 = pt.where(*names); u, v = (self.S, self.Zz) if view == 'side' else (self.P[..., 0], self.Zz)
        if view != 'side': m0 = m0 & (self.S < lim)
        for Q in polys:
            for Q in ([Q] if view == 'side' or abs(sum(q[0] for q in Q)) < 1e-3 else [Q, [(-a, b) for a, b in Q]]):
                Q = np.array(Q, float); ar = sum(Q[i][0] * Q[(i + 1) % len(Q)][1] - Q[(i + 1) % len(Q)][0] * Q[i][1] for i in range(len(Q))); Q = Q if ar > 0 else Q[::-1]; d = np.full(u.shape, 9.)
                for a, b in zip(Q, np.roll(Q, -1, 0)): e = (b - a) / np.linalg.norm(b - a); d = np.minimum(d, e[0] * (v - a[1]) - e[1] * (u - a[0]))
                g = m0 & (d > frame); pt.flat(g, col, .06); r = m0 & (d > 0) & (d <= frame); pt.col[r] *= .6
    def ports(self, names, s0, s1, n, z, w=.28, h=.36, col='#141b1f'):
        """A row of round-cornered cabin windows along both sides."""
        pt = self.pt; m = pt.where(*names) & (np.abs(self.N[..., 0]) > .5); q = (self.S - s0) / max(1e-6, s1 - s0) * (n - 1); i = np.clip(np.round(q), 0, n - 1); ds = np.abs(self.S - (s0 + i * (s1 - s0) / max(1, n - 1))) / (w / 2); dz = np.abs(self.Zz - z) / (h / 2); d = (ds ** 4 + dz ** 4) ** .25; pt.flat(m & (d < 1), col, .06); r = m & (d >= 1) & (d < 1.25); pt.col[r] *= .7
    # ---- paint and file
    def paint(self, glass='#1d2628', alpha=.24, frame='#3a3f42', black=()):
        """Hides what is inside, lays out, bakes the shade; returns the painter with the shared things done. Then the aircraft's own paint, then finish()."""
        A = self.A; self.parts += self.solid; drop_hidden(self.parts); self.parts = [p for p in self.parts if p.name != 'solid' and p.F]
        px = lay_out(self.parts, A.size); cv = Canvas(self.parts, A.size); self.ao = bake_shade(self.parts, min(1024, A.size), A.samples); pt = self.pt = Paint(cv, px); self.P, self.N = cv.pos, cv.nrm; self.S = self.y0 - self.P[..., 1]; self.X = np.abs(self.P[..., 0]); self.Zz = self.P[..., 2]
        common(pt); w = pt.where; pt.flat(w('tyre'), '#1b1b1b', .9); pt.flat(w('hub'), self.hubs, .5, .15); hb = w('hub'); a_ = pt.cv.par[..., 1]; pt.col[hb & (np.abs(((a_ * 8) % 1) - .5) < .17) & (np.abs(pt.cv.par[..., 0]) < .035) & (np.abs(pt.cv.par[..., 0]) > .012)] *= .3; pt.flat(w('light-red'), '#b01818', .1); pt.flat(w('light-green'), '#0f8a4a', .1); pt.flat(w('light-white'), '#d8dcd8', .1); pt.flat(w('leg'), '#b9bdbd', .45, .3); pt.flat(w('chrome'), '#c9ccce', .18, .95); pt.flat(w('lip'), '#7d8385', .45, .2); pt.flat(w('blade'), '#2c2f31', .5); pt.flat(w('spinner'), '#8a8f92', .4, .3); pt.flat(w('rotorhub'), '#55585a', .5, .4); pt.flat(w('radome'), '#2a2d2f', .5); pt.flat(w('probe'), '#8b8f91', .4, .5); pt.flat(w('cone'), '#2a2d2f', .5)
        self.skin_names = [l[0] for l in self.lofts] + [q[0] for q in self.wings]; self.all = w(*self.skin_names, 'canopy', 'skin', 'gear-door', 'pylon', 'aerial'); self.glass_col, self.al, self.fc = glass, alpha, frame; say('painting'); return pt
    def camo(self, top, under=None, second=None, scale=3.5, seed=1, split=None, soft=.03, rough=.55, blotch=.5, third=None, edge=.1, metal=0.):
        """top colour all over; second (and third) in big soft-edged patches on the upper side; under on faces that look down, or below split(s) heights."""
        pt, P, m = self.pt, self.P, self.all; pt.flat(m, top, rough, metal); up = np.ones_like(self.S, bool)
        if under:
            d = ramp(-self.N[..., 2], edge, edge + .06) if split is None else ramp(split(self.S) - self.Zz, -soft, soft)
            if split is not None: wg = pt.where(*[q[0] for q in self.wings if q[1].s[0, 0] != q[1].s[-1, 0] and q[0] not in self.fins]); d = np.where(wg, ramp(-self.N[..., 2], 0, .05), d)
        for c, sd in ((second, seed), (third, seed + 7)):
            if c: k = ramp(noise(P * [1, .6, .8], scale, sd, 2) + .035 * (noise(P, .5, sd + 1, 2) - .5), blotch - soft * .045, blotch + soft * .045 + .004); pt.col[m] = mix(pt.col, lin(c), k)[m]
        if under: pt.col[m] = mix(pt.col, lin(under), d)[m]; pt.flat(pt.where('pylon', 'gear-door'), under); pt.col[pt.where('pylon')] *= .72
    def splinter(self, cols, under, n=46, seed=2, shares=None):
        """Straight-edged patches in several colours on the upper side."""
        pt, P, m = self.pt, self.P, self.all; r = np.random.default_rng(seed); lo, hi = P[m].min(0), P[m].max(0); C = r.uniform(0, 1, (n, 3)) * (hi - lo) + lo; k = r.integers(0, len(cols), n); Q = P[m]; best = np.full(len(Q), 1e9); who = np.zeros(len(Q), int)
        for i, c in enumerate(C): d = ((Q - c) ** 2 * [1, 1, 1.5]).sum(1); w = d < best; best[w] = d[w]; who[w] = i
        pt.flat(m, cols[0], .6); pt.col[m] = np.array([lin(c) for c in cols])[k[who]]; u = -self.N[..., 2] > .25; pt.flat(m & u, under, .6)
    fins = ()
    fade, busy, hubs = .1, 1., '#8d9192'
    def fittings(self, tops=(), bellies=(), tip=None, vane=None, tail=None, body=None, wing='wing'):
        """The small things that give scale. tops, bellies = blade aerials [(s, height, chord)]; tip = navigation lights at the wing tips (None = from the wing); vane = s of the angle of attack vanes; tail = (s, z) of the white light."""
        L = body or next(p for p in self.bodies); 
        for l, k in ((tops, 1), (bellies, -1)):
            for s, h, c in l:
                z = max([b.top(s, 0) for b in self.bodies if b.S[0] < s < b.S[-1] and abs(b.ax) < .01] + ([self.canopy.top(s, 0)] if getattr(self, 'canopy', None) and self.canopy.S[0] < s < self.canopy.S[-1] else [])) if k > 0 else min(b.bottom(s, 0) for b in self.bodies if b.S[0] < s < b.S[-1] and abs(b.ax) < .01)
                n = [(0, .05), (.15, .8), (.45, 1), (1, .05)]; n = np.array(n + [(a, -b) for a, b in n[::-1]]); P = [[(b * .014 * (1 - .4 * f), self.Y(s + f * h * .55 + a * c * (1 - .38 * f)), z + k * (f * h - .03 * (1 - f))) for a, b in np.vstack([n, n[:1]])] for f in (0, 1)]
                p = grid_part('aerial', P, [[(i, j / 8) for j in range(9)] for i in (0, 1)], density=.6); q = p.V[list(p.F[1])]; p = p if np.cross(q[1] - q[0], q[2] - q[0])[0] > 0 else p.flip(); e = cap('aerial', np.array(P[1])[:-1], density=.6); q = e.V[list(e.F[0])]; np.cross(q[1] - q[0], q[2] - q[0])[2] * k < 0 and e.flip(); self.add(p, e)
        if vane:
            for k in (-1, 1): x = L.x_at(vane, (L.top(vane, 0) + L.bottom(vane, 0)) / 2); zc = (L.top(vane, 0) + L.bottom(vane, 0)) / 2; self.add(turn('probe', [(0, 1e-4), (.01, .022), (.03, .02), (.09, .008), (.1, 1e-4)], (k * (x - .012), self.Y(vane), zc), (k, 0, 0), 7, density=.5), box('probe', (min(k * (x + .07), k * (x + .09)), self.Y(vane) - .1, zc - .012), (max(k * (x + .07), k * (x + .09)), self.Y(vane) + .01, zc + .012), density=.5))
        W = next((w[1] for w in self.wings if w[0] == wing), None)
        if tip is None and W is not None: t = W.s[-1]; tip = (float(t[0]), self.y0 - float(t[1]) * .6 - float(t[2]) * .4, float(t[3]))
        if tip: [self.add(turn(c, [(0, 1e-4), (.03, .022), (.1, .03), (.17, .02), (.2, 1e-4)], (k * tip[0], self.Y(tip[1]), tip[2]), (0, -1, 0), 8, density=.6)) for k, c in ((-1, 'light-red'), (1, 'light-green'))]
        if tail: self.add(turn('light-white', [(0, 1e-4), (.02, .025), (.07, .022), (.1, 1e-4)], (0, self.Y(tail[0]), tail[1]), (0, -1, 0), 8, density=.6))
    @property
    def bodies(self): return self._b
    def mark(self, img, parts, view, at, size, both=True, **kw):
        """Marking in metres: sides: at = (s, z), view 'L'/'R' set by both; top or under: at = (x, s), view 'T'/'B'."""
        a = np.asarray(img.convert('RGBA'), np.float32).copy(); g = a[..., :3].mean(-1, keepdims=True); a[..., :3] = (a[..., :3] * .8 + g * .2) * .88; a[..., 3] *= .94; img = Image.fromarray(a.astype(np.uint8), 'RGBA')      # weathered paint, never pure colours
        if view in 'TB': [self.pt.decal(img, parts, view, (x, self.Y(at[1])), size, **kw) for x in ((at[0], -at[0]) if both else (at[0],))]
        else: [self.pt.decal(img, parts, d, (self.Y(at[0]), at[1]), size, **kw) for d in ('LR' if both else view)]
    def finish(self, tone=.06, grime=.18, soot=(), lods=(3500, 900, 200), ring=(.55, 1.15), dark=.45, hot=None, seed=3):
        pt, S, X, w = self.pt, self.S, self.X, self.pt.where
        for i, (n, along) in enumerate(self.lofts): panels(pt, (n,), ring, tuple(sorted(set(along) | ({.16, .42, .7, .86} if len(along) > 1 else set()))), seed=seed + i, dark=dark)
        for n, W, ctl, ribs, spars in self.wings:
            wing_panels(pt, (n,), W, tuple(sorted(set(ribs) | {(a + b) / 2 for a, b in zip((0,) + tuple(ribs), tuple(ribs) + (1,)) if (b - a) * W.semi > .9})), spars, seed=seed + 5, dark=dark); u, c = pt.cv.par[..., 0], pt.cv.par[..., 1]; m = w(n); ch = np.interp(u, np.linspace(0, 1, 33), [W.chord(x) for x in np.linspace(0, 1, 33)])
            for a, b, c0, c1 in ctl:
                dx = np.maximum(a - u, u - b) * W.semi; dy = np.maximum(c0 - c, c - c1) * ch; d = np.where((dx < .02) & (dy < .02), np.maximum(dx, dy), 9); pt.groove(m, d, width=.02, dark=.45)
        own = tuple(self.skin_names) + ('skin',); age(pt, own, self.S, seed=seed + 20, fade=self.fade); detail(pt, tuple(self.skin_names), self.S, seed=seed + 30, amount=self.busy)
        if getattr(self, 'canopy', None):
            c = w('canopy'); g0, g1 = self.g; z = self.Zz; rise = z - self.sz(S); ht = np.maximum(.2, 0); gl = c & (rise > (self.frame if self.sz is self.ez else .004)) & (S > g0 + .06) & (S < g1 - .05); pt.flat(c, self.fc, .45)
            if self.screen: gl &= ~((np.abs(self.X - self.screen[1]) < self.bar * .9) & (S < self.screen[0])) & (np.abs(S - self.screen[0]) > self.bar)
            for s, sl in self.glass: gl &= np.abs(S - s - sl * rise) > self.bar
            pt.flat(gl, self.glass_col, .05); pt.alpha[gl] = self.al
        m = w('intake-in'); par = pt.cv.par[..., 0]; k = np.ones_like(S)
        for a, b in self.deep: q = (par >= a - .01) & (par <= b + .01); k = np.where(q, np.exp(-2.6 * (par - a) / (b - a)), k)
        pt.col[m] *= k[m][:, None]
        solid = tuple(self.skin_names) + ('skin', 'gear-door', 'pylon'); weather(pt, solid, tone=tone, grime=grime, soot=[((x, self.Y(s), z), r, a) for x, s, z, r, a in soot])
        pics = pt.finish(self.ao); o = self.A.out; os.makedirs(o, exist_ok=True)
        x = max(float(p.V[:, 0].max()) for p in self.parts if p.name == 'wing') if any(p.name == 'wing' for p in self.parts) else 0
        if x: q = np.concatenate([p.V for p in self.parts if p.name == 'wing']); q = q[q[:, 0] > x - .02].mean(0); self.M += [('at_wingtip_1', (-x, q[1], q[2]), None), ('at_wingtip_2', (x, q[1], q[2]), None)]
        return export(f'{o}/{self.id}.glb', self.parts, pics, lods, self.M)

def usa(col='#4c5660', px=420):
    """National insignia in one colour (low visibility): star in a disc with bars, drawn here."""
    im = Image.new('RGBA', (px * 2, px), (0, 0, 0, 0)); d = ImageDraw.Draw(im); c = (px, px / 2); r = px * .44; lw = int(px * .05)
    d.rectangle([px - r * 2, px / 2 - r * .5, px + r * 2, px / 2 + r * .1], outline=col, width=lw); d.ellipse([c[0] - r, c[1] - r, c[0] + r, c[1] + r], fill=col)
    q = [(c[0] + r * (1 if i % 2 == 0 else .382) * math.sin(i * math.pi / 5), c[1] - r * (1 if i % 2 == 0 else .382) * math.cos(i * math.pi / 5)) for i in range(10)]; d.polygon(q, fill=(0, 0, 0, 0)); return im
def checks(a, b, n, m, px=40):
    im = Image.new('RGBA', (n * px, m * px), a); d = ImageDraw.Draw(im); [d.rectangle([i * px, j * px, i * px + px - 1, j * px + px - 1], fill=b) for i in range(n) for j in range(m) if (i + j) % 2]; return im
