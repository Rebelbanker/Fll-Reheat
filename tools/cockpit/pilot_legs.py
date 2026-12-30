"""The pilot from the waist down, in the RAF kit of 1986: olive flying suit, green anti-g trousers over it, black boots on the rudder pedals,
blue leg-restraint garters and a kneepad. The thighs, shins and boots are separate objects (mv_thigh_l, mv_shin_l, mv_boot_l and the same with
_r) with their origins at the hip, knee and ankle: the game slides the boots with the pedals and bends the knees to suit.

Everything here is in Blender axes (x right, y forward, z up), eye at the origin, metres."""
import math

import numpy as np
from mathutils import Matrix, Vector as V

SEG = 36
HIP = lambda s: V((s * .098, .130, -.712))
ANKLE = lambda s: V((s * .158, .928, -.915))
THIGH, SHIN = .440, .445


def knee_of(s):
    """Where the knee is when hip and ankle are at rest: bent upwards and a little outwards. The game keeps the same plane."""
    h, a = HIP(s), ANKLE(s)
    d = a - h; L = d.length; u = d / L
    x = (THIGH ** 2 - SHIN ** 2 + L ** 2) / (2 * L)
    pole = V((s * .30, 0, 1)); pole = (pole - u * pole.dot(u)).normalized()
    return h + u * x + pole * math.sqrt(THIGH ** 2 - x ** 2)


def folds(t, a, seed, k=1.0):
    """Creases of loose cloth: slanting ridges with soft backs and sharp valleys that come and go along and round the limb, large and small."""
    r = np.random.default_rng(seed); z = 0.0
    for i in range(8):
        big = i < 3
        f, sl, ph, q, p2 = (r.uniform(3, 6) if big else r.uniform(7, 14)), r.uniform(-1.3, 1.3), r.uniform(0, 6.3), r.uniform(0, 6.3), r.uniform(0, 1)
        x = f * t + sl * math.sin(a - ph) + p2 + .30 * math.sin(5 * t + q) + .12 * math.sin(3 * a + 9 * t + ph)
        ridge = abs(math.sin(math.pi * x)) ** .55                                    # 0 in the valley, a broad round back
        here = max(0.0, math.sin(a * (1 if big else 2) + q + (4 if big else 11) * t)) ** .9
        z -= (1 - ridge) * here * (1.0 if big else .62) * r.uniform(.6, 1)
    return (z + .40) * .0150 * k


class Limb:
    """A tube along p0 to p1 through stations (t, half width, half depth, paint, fold strength); a = 90 degrees is its front."""
    def __init__(self, p0, p1, front, stations, seed, bulge=None):
        self.p0, self.ax, self.len = p0, (p1 - p0).normalized(), (p1 - p0).length
        self.front = (front - self.ax * front.dot(self.ax)).normalized()
        self.side = self.front.cross(self.ax) * -1
        self.st, self.seed, self.bulge = stations, seed, bulge

    def size(self, t):
        st = self.st
        for a, b in zip(st, st[1:]):
            if t <= b[0]:
                k = (t - a[0]) / max(1e-6, b[0] - a[0]); k = k * k * (3 - 2 * k)
                return [a[i] + (b[i] - a[i]) * k for i in (1, 2, 4)]
        return [st[-1][i] for i in (1, 2, 4)]

    def paint(self, t):
        return next((b[3] for a, b in zip(self.st, self.st[1:]) if t <= b[0]), self.st[-1][3])

    def at(self, t, a, out=0.0):
        w, h, k = self.size(t); f = folds(t, a, self.seed, k)
        r = f + out + (self.bulge(t, a) if self.bulge else 0)
        return self.p0 + self.ax * (t * self.len) + self.side * math.cos(a) * (w + r) + self.front * math.sin(a) * (h + r)

    def put(self, g, mult, n, dome0=None, dome1=None):
        ts = sorted({round(x, 5) for x in [i / n * (self.st[-1][0] - self.st[0][0]) + self.st[0][0] for i in range(n + 1)] + [q[0] for q in self.st]})
        rings, shade, paints = [], [], []
        def ring(t, scale=1.0, shift=0.0):
            c = self.p0 + self.ax * (t * self.len); q, m = [], []
            k = self.size(t)[2]
            for i in range(SEG):
                a = 2 * math.pi * i / SEG
                q.append(c + (self.at(t, a) - c) * scale + self.ax * shift); m.append(max(.50, min(1.18, .98 + folds(t, a, self.seed, 1) * 22 * max(.3, min(1, k)))))
            rings.append(q); shade.append(m)
        def dome(t, r, sign):
            a = [(math.cos(x), math.sin(x) * r * sign) for x in np.linspace(math.pi / 2 * .94, 0, 6)[:-1]]
            return a if sign < 0 else a[::-1]
        if dome0:
            for c, s in dome(ts[0], dome0, -1): ring(ts[0], c, s); paints.append(self.paint(ts[0]))
        for t in ts: ring(t); paints.append(self.paint(t))
        if dome1:
            for c, s in dome(ts[-1], dome1, 1): ring(ts[-1], c, s); paints.append(self.paint(ts[-1]))
        k0 = len(g.v)
        g.loft(rings, 'suit', flip=True)
        fp = [paints[i + 1] for i in range(len(rings) - 1) for _ in range(SEG)] + [paints[0], paints[-1]]
        g.p[-len(fp):] = fp
        for i, m in enumerate(shade):
            for j, x in enumerate(m): mult[k0 + i * SEG + j] = x

    def frame(self, t, a, out=0.0):
        """Axes on the surface: x round the limb, y along it, z outwards."""
        e = .06; x = (self.at(t, a - e) - self.at(t, a + e)).normalized(); z = x.cross(self.ax).normalized()
        if z.dot(self.at(t, a) - self.p0 - self.ax * (t * self.len)) < 0: z = -z
        y = z.cross(x); p = self.at(t, a, out)
        return Matrix(((x.x, y.x, z.x, p.x), (x.y, y.y, z.y, p.y), (x.z, y.z, z.z, p.z), (0, 0, 0, 1)))


def lacing(g, limb, a, t0, t1, n, half=.13, paint='webbing', r=.0014):
    for s in (-1, 1):
        g.tube([limb.at(t0 + (t1 - t0) * i / n, a + half * s * (1 if i % 2 else -1), .0022) for i in range(n + 1)], r, paint, 4)
    for s in (-1, 1): g.tube([limb.at(t0 + (t1 - t0) * i / 8, a + s * half * 1.25, .001) for i in range(9)], .0022, 'gtrim', 5)


def finish(ob, mult, seed):
    """Cloth is never one flat colour: lighter on the worn ridges, darker in the creases, with faint patches."""
    me = ob.data; col = me.color_attributes['Col']; r = np.random.default_rng(seed)
    a = np.zeros(len(me.loops) * 4, np.float32); col.data.foreach_get('color', a); a = a.reshape(-1, 4)
    vi = np.zeros(len(me.loops), np.int32); me.loops.foreach_get('vertex_index', vi)
    co = np.zeros(len(me.vertices) * 3, np.float32); me.vertices.foreach_get('co', co); co = co.reshape(-1, 3)
    n = sum(np.sin(co @ (r.normal(size=3) * f) + r.uniform(0, 6)) for f in (22, 31, 47, 60)) * .022
    m = np.ones(len(co)); m[[k for k in mult if k < len(co)]] = [v for k, v in mult.items() if k < len(co)]
    a[:, :3] *= np.clip(m * (1 + n), .5, 1.25)[vi][:, None]
    col.data.foreach_set('color', a.ravel())


def even(me, a, rounds=2):
    """Per-corner values made one per point and blurred along the edges."""
    vi = np.zeros(len(me.loops), np.int32); me.loops.foreach_get('vertex_index', vi)
    e = np.zeros(len(me.edges) * 2, np.int32); me.edges.foreach_get('vertices', e); e = e.reshape(-1, 2); n = len(me.vertices)
    v = np.bincount(vi, a, n) / np.maximum(1, np.bincount(vi, minlength=n))
    c = np.bincount(e[:, 0], minlength=n) + np.bincount(e[:, 1], minlength=n)
    for _ in range(rounds): v = .4 * v + .6 * (np.bincount(e[:, 0], v[e[:, 1]], n) + np.bincount(e[:, 1], v[e[:, 0]], n)) / np.maximum(1, c)
    return v[vi]


def build(Geo, coll, still, catmull):
    """The six moving pieces go into `coll`; the lap (which never moves) into the Geo `still` is returned as its own object 'pilot_lap'."""
    up = V((0, 0, 1)); out = {}
    top = math.pi / 2
    for s, n in ((-1, 'l'), (1, 'r')):
        h, k, a = HIP(s), knee_of(s), ANKLE(s)
        inner, outer = (0.0, math.pi) if s < 0 else (math.pi, 0.0)
        gap = lambda t, a_, lo, hi, w: max(0.0, min(1.0, (t - lo) / .03, (hi - t) / .03)) * max(0.0, min(1.0, (w - abs((a_ - top + math.pi) % (2 * math.pi) - math.pi)) / .16))
        # ---- thigh ----
        T = Limb(h, k, up, [
            (-.02, .092, .086, 'suit', 1.0), (.20, .087, .083, 'suit', 1.1), (.225, .086, .083, 'suit', .6), (.232, .091, .088, 'gtrim', .25), (.255, .091, .088, 'gtrim', .25), (.262, .089, .086, 'gsuit', .8),
            (.50, .081, .080, 'gsuit', .8), (.755, .071, .072, 'gsuit', .8), (.762, .073, .074, 'gtrim', .25), (.785, .073, .074, 'gtrim', .25), (.792, .067, .067, 'suit', 1.0), (.90, .065, .066, 'suit', 1.35), (1.0, .063, .066, 'suit', .9)],
            11 + s, lambda t, a_: .0045 * gap(t, a_, .27, .75, .95))
        g, m = Geo(), {}
        T.put(g, m, 62, .05, .060)
        lacing(g, T, outer, .29, .73, 16)
        g.tube([T.at(t, inner + .15 * s, .0012) for t in np.linspace(.27, .75, 14)], .0026, 'steel', 5)
        if s < 0:      # the kneepad, on the left where the right forearm does not cover it: a board on two straps, with the flight card under its clip
            t0 = .60
            for t in (t0 - .12, t0 + .12): g.loft([[T.at(t + q * .026, x, .0035) for x in np.linspace(-.3, 2 * math.pi - .3, 25)[:-1]] for q in (-1, 1)], 'bezel', caps=False)
            M = T.frame(t0, top + .08, .0095)
            g.box((.128, .182, .007), (0, 0, 0), 'bezel', .002, M)
            g.box((.112, .160, .0014), (0, -.005, .0042), 'card', 0, M)
            g.box((.060, .014, .006), (0, .080, .006), 'steel', .0012, M)
            r = np.random.default_rng(4)
            g.box((.104, .0010, .0004), (0, .052, .0051), 'ink', 0, M); g.box((.0007, .118, .0004), (-.018, -.012, .0051), 'ink', 0, M)
            for i in range(11):
                w = r.uniform(.014, .026); g.box((w, .0013, .0004), (-.050 + w / 2, .044 - i * .0105, .0051), 'ink', 0, M)
                w = r.uniform(.020, .058); g.box((w, .0013, .0004), (-.012 + w / 2, .044 - i * .0105, .0051), 'ink', 0, M)
            g.tube([M @ V((-.061, -.066, .007)), M @ V((-.060, .056, .007))], .0032, 'pencil', 6)
        ob = g.build('mv_thigh_' + n, coll, Matrix.Translation(h)); finish(ob, m, 5 + s); out['thigh_' + n] = T
        # ---- shin ----
        S = Limb(k, a, V((0, .35, 1)), [
            (0, .063, .066, 'suit', .9), (.08, .061, .064, 'suit', 1.3), (.155, .060, .063, 'suit', .9), (.162, .064, .067, 'strap', .1), (.238, .064, .067, 'strap', .1), (.245, .063, .066, 'gsuit', .8),
            (.40, .064, .068, 'gsuit', .8), (.60, .054, .059, 'gsuit', .8), (.690, .050, .053, 'gsuit', .8), (.697, .052, .055, 'gtrim', .2), (.722, .052, .055, 'gtrim', .2), (.730, .046, .050, 'boot', .15),
            (.86, .041, .045, 'boot', .35), (1.0, .040, .046, 'boot', .3)],
            31 + s, lambda t, a_: .0040 * gap(t, a_, .26, .68, .85))
        g, m = Geo(), {}
        S.put(g, m, 54, .060, .036)
        lacing(g, S, outer, .28, .66, 13)
        g.tube([S.at(t, inner + .15 * s, .0012) for t in np.linspace(.26, .69, 12)], .0024, 'steel', 5)
        lacing(g, S, top, .75, .97, 7, .22, 'rubber', .0017)
        # garter: two rows of stitching, a steel ring at the back and the restraint cord down to the seat
        for t in (.172, .228): g.tube([S.at(t, x, .0004) for x in np.linspace(0, 2 * math.pi, 25)], .0008, 'webbing', 4, False)
        M = S.frame(.20, outer + s * .55, .004); g.box((.030, .030, .006), (0, 0, 0), 'steel', .002, M); g.box((.018, .018, .008), (0, 0, 0), 'strap', .001, M)
        q = S.at(.20, -top, .004)
        g.lathe([(.013, -.002), (.013, .002), (.009, .002), (.009, -.002), (.013, -.002)], 14, 'steel', Matrix.Translation(q) @ Matrix.Rotation(math.pi / 2, 4, 'Y'))
        g.tube(catmull([q, q + V((0, -.035, -.055)), V((s * .150, .515, -.860)), V((s * .140, .470, -.880))], 5), .005, 'strap', 6)
        ob = g.build('mv_shin_' + n, coll, Matrix.Translation(k)); finish(ob, m, 8 + s); out['shin_' + n] = S
        # ---- boot: heel on the foot plate, ball of the foot on the pedal ----
        g, m = Geo(), {}
        sole = V((s * .06, math.cos(math.radians(62)), math.sin(math.radians(62)))).normalized()
        lift = V((0, 0, 1)); lift = (lift - sole * lift.dot(sole)); lift = -lift.normalized() if lift.y > 0 else lift.normalized()
        side = sole.cross(lift)
        heel = a - sole * .058 - lift * .074
        B = Matrix(((side.x, sole.x, lift.x, heel.x), (side.y, sole.y, lift.y, heel.y), (side.z, sole.z, lift.z, heel.z), (0, 0, 0, 1)))
        st = [(0, .016, .040), (.006, .027, .062), (.022, .035, .084), (.050, .0385, .100), (.082, .0385, .101), (.110, .0390, .088), (.140, .0420, .072), (.172, .0460, .061), (.205, .0480, .053), (.235, .0465, .046), (.258, .040, .040), (.276, .029, .031), (.286, .015, .019)]
        rings = []
        for y, w, z in st:
            r = [(w * math.copysign(abs(math.cos(x)) ** .75, math.cos(x)) + (y / .29) ** 2 * -.008 * s, y + (-.004 * math.sin(x) if y < .03 else 0), .004 + z * math.sin(x) ** .85) for x in np.linspace(0, math.pi, 15)]
            rings.append(r + [(-w * .5, y, .003), (w * .5, y, .003)])
        g.loft(rings, 'boot', m=B)
        c0 = [(w * 1.07 + .002, y) for y, w, z in st]
        o = [(x - (y / .29) ** 2 * .008 * s, y) for x, y in c0] + [(-x - (y / .29) ** 2 * .008 * s, y) for x, y in reversed(c0)]
        g.loft([[(x, y - (.003 if y < .01 else 0), z) for x, y in o] for z in (-.007, .006)], 'rubber', m=B)
        g.box((.070, .066, .016), (0, .036, -.012), 'rubber', .004, B)
        top_z = lambda y: .006 + float(np.interp(y, [q[0] for q in st], [q[2] for q in st]))
        for q in (-1, 1): g.tube([B @ V((q * (.014 if i % 2 else -.014), .100 + i * .0125, top_z(.100 + i * .0125) + .001)) for i in range(7)], .0017, 'rubber', 4)
        g.tube([B @ V((w_ * math.cos(x), .212 + .010 * math.sin(x), .005 + .0525 * math.sin(x) ** .85)) for x, w_ in [(x, .0485) for x in np.linspace(.05, math.pi - .05, 13)]], .0012, 'rubber', 4)      # toe-cap seam
        ob = g.build('mv_boot_' + n, coll, Matrix.Translation(a))
    # ---- the lap: hips and belly, which stay where they are ----
    g, m = Geo(), {}
    rings, sh = [], []
    #       y forward, z up, half width, half depth (forward), half height
    path = [(.150, -.735, .120, .045), (.128, -.715, .155, .070), (.095, -.690, .176, .090), (.055, -.650, .178, .105), (.020, -.600, .172, .112), (-.012, -.545, .165, .112), (-.040, -.490, .165, .112), (-.066, -.435, .168, .112), (-.088, -.375, .176, .108), (-.100, -.315, .186, .100), (-.108, -.265, .170, .085), (-.114, -.240, .120, .060), (-.116, -.232, .05, .03)]
    for i, (y, z, w, h_) in enumerate(path):
        q = V(path[min(i + 1, len(path) - 1)][:2]) - V(path[max(i - 1, 0)][:2]); q.normalize(); f = V((0, q.y, -q.x))      # forward, square to the spine
        r, e = [], []
        for j in range(32):
            x = 2 * math.pi * j / 32; c, sn = math.cos(x), math.sin(x); k = folds(i / 10, x, 77, 1.2 if 1 < i < 10 else .3)
            r.append(V((0, y, z)) + V((math.copysign(abs(c) ** .8, c) * (w + k), 0, 0)) + f * (math.copysign(abs(sn) ** .85, sn) * (h_ + k)))
            e.append(max(.50, min(1.18, .96 + k * 24)))
        rings.append(r); sh.append(e)
    g.loft(rings, 'suit')
    for i, e in enumerate(sh):
        for j, x in enumerate(e): m[i * 32 + j] = x
    # the harness: shoulder straps down the chest, lap straps over the hips and one up between the thighs, all to the quick-release box
    def strap(pts, w, side):
        q = catmull([V(p) for p in pts], 6); n = []
        for i, p in enumerate(q): n.append((q[min(i + 1, len(q) - 1)] - q[max(i - 1, 0)]).normalized().cross(side[0] if len(side) == 1 else side[0].lerp(side[1], i / (len(q) - 1))).normalized())
        sd = [side[0] if len(side) == 1 else side[0].lerp(side[1], i / (len(q) - 1)) for i in range(len(q))]
        g.loft([[p - d * w / 2 - k * .001, p + d * w / 2 - k * .001, p + d * w / 2 + k * .001, p - d * w / 2 + k * .001] for p, d, k in zip(q, sd, n)], 'strap')
        for e in (-1, 1): g.tube([p + d * (w / 2 - .005) * e for p, d in zip(q, sd)], .0010, 'webbing', 4)
    for s in (-1, 1):
        strap([(s * .108, -.075, -.232), (s * .104, .002, -.300), (s * .098, .040, -.385), (s * .088, .104, -.462), (s * .062, .138, -.522), (s * .022, .156, -.562)], .044, [V((1, 0, 0)), V((.82, s * -.1, s * .5)).normalized()])
        strap([(s * .222, .015, -.735), (s * .205, .075, -.655), (s * .150, .140, -.605), (s * .080, .164, -.588), (s * .025, .160, -.578)], .044, [V((0, .85, -.5)).normalized(), V((0, .55, -.83)).normalized()])
        strap([(s * .016, .280, -.745), (s * .018, .232, -.690), (s * .016, .190, -.630), (s * .010, .170, -.595)], .026, [V((1, 0, 0))])
    g.tube([(0, y + .006, z) for y, z in ((-.02, -.36), (.036, -.387), (.072, -.455), (.088, -.492), (.115, -.543))], .0022, 'gtrim', 6)
    # the anti-g hose from the left hip to the console, and the front zip
    g.tube(catmull([V((-.150, .100, -.640)), V((-.205, .095, -.610)), V((-.238, .040, -.640)), V((-.252, -.050, -.700))], 8), .011, 'rubber', 10)
    ob = g.build('pilot_lap', still); finish(ob, m, 3)
    return out
