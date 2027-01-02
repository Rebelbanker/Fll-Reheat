"""The ejected flyer as a field of distances: limbs, kit and harness are simple solids melted into each other, with creases in the cloth.
Each pose is its own solid, so no joint is ever stretched. Axes as in Blender: x right, y forward, z up; the hips are the origin; metres."""
import numpy as np
from skimage.measure import marching_cubes

# What a spot is made of; the game paints these by nation (src/render/crewKits.ts).
PARTS = ['suit', 'gsuit', 'skin', 'helmet', 'visor', 'mask', 'boot', 'glove', 'harness', 'stole', 'metal', 'pack']
ID = {n: i for i, n in enumerate(PARTS)}


def v(*a): return np.array(a, float)
def unit(a): return a / np.linalg.norm(a)


POSES = {
    # Hanging in the harness, hands on the risers, toes down.
    'hang': dict(lean=0.0, head=(0, .03, .745), sh=(.19, -.01, .485), el=(.335, .11, .72), wr=(.245, .09, .975), hand=(.225, .085, 1.055),
                 hip=(.095, .0, -.04), kn=((.15, .14, -.465), (.125, .20, -.435)), an=((.15, -.02, -.885), (.125, -.01, -.835)), toe=((.17, .135, -1.02), (.145, .16, -.945))),
    # In the seat, both hands on the firing handle between the thighs.
    'seated': dict(lean=-.10, head=(0, -.02, .745), sh=(.19, -.04, .485), el=(.27, .12, .24), wr=(.10, .29, .10), hand=(.045, .35, .07),
                   hip=(.095, .02, .0), kn=((.13, .45, .06), (.13, .45, .06)), an=((.13, .56, -.37), (.13, .56, -.37)), toe=((.14, .76, -.44), (.14, .76, -.44))),
    # Sitting on the ground (or in the raft), knees drawn up, arms round them.
    'sit': dict(lean=.10, head=(0, .12, .735), sh=(.19, .06, .48), el=(.30, .22, .26), wr=(.19, .43, .29), hand=(.11, .49, .30),
                hip=(.10, .02, .0), kn=((.16, .385, .25), (.14, .41, .22)), an=((.13, .62, -.11), (.12, .67, -.13)), toe=((.16, .80, -.02), (.15, .85, -.03))),
}


class Field:
    def __init__(s, P):
        s.P = P; s.d = np.full(len(P), 9.0); s.lab = np.zeros(len(P), int); s.best = np.full(len(P), 9.0)

    def add(s, d, part, k=.03):
        """Melt a solid into the rest over a width of k."""
        h = np.clip(.5 + .5 * (s.d - d) / max(k, 1e-6), 0, 1)
        s.d = s.d * (1 - h) + d * h - k * h * (1 - h)
        near = d < s.best; s.lab[near] = ID[part]; s.best = np.minimum(s.best, d)

    def over(s, mask_d, lift, part):
        """A layer worn on top: the surface swells by `lift` where mask_d < 0."""
        w = np.clip(-mask_d / .006, 0, 1)
        s.d = s.d - lift * w
        on = (mask_d < 0); s.lab[on] = ID[part]; s.best[on] = np.minimum(s.best[on], s.d[on])


def limb(P, a, b, ra, rb, fold=0., seed=0):
    """A round cone with slanting creases of loose cloth, deeper towards the joints."""
    a, b = np.asarray(a, float), np.asarray(b, float); ab = b - a; L = np.linalg.norm(ab); u = ab / L
    q = P - a; t = np.clip(q @ u / L, 0, 1); c = q - np.outer(t * L, u); r = np.linalg.norm(c, axis=1)
    R = ra + (rb - ra) * t
    if fold:
        e1 = unit(np.cross(u, [.31, .9, .2])); e2 = np.cross(u, e1); an = np.arctan2(c @ e2, c @ e1)
        g = np.random.default_rng(seed); z = 0
        for i in range(6):
            f, sl, p, q2 = g.uniform(2.5, 7.5), g.uniform(-1.2, 1.2), g.uniform(0, 1), g.uniform(0, 6.3)
            x = f * t + sl * np.sin(an - q2) + p + .2 * np.sin(4 * t + q2)
            z = z + (np.abs(np.sin(np.pi * x)) ** .6 - .7) * np.clip(np.sin(an * (1 + i % 2) + q2 + 5 * t), 0, 1)
        R = R + fold * z * (.55 + .9 * np.abs(2 * t - 1))
    return r - R


def ell(P, c, r, turn=0.):
    q = P - np.asarray(c, float); cs, sn = np.cos(turn), np.sin(turn)
    q = np.stack([q[:, 0], q[:, 1] * cs + q[:, 2] * sn, -q[:, 1] * sn + q[:, 2] * cs], 1); r = np.asarray(r, float)
    k0 = np.linalg.norm(q / r, axis=1); k1 = np.linalg.norm(q / (r * r), axis=1)
    return k0 * (k0 - 1) / np.maximum(k1, 1e-6)


def box(P, c, h, rr, axes=None):
    q = P - np.asarray(c, float)
    if axes is not None: q = q @ np.asarray(axes).T
    q = np.abs(q) - (np.asarray(h) - rr)
    return np.linalg.norm(np.maximum(q, 0), axis=1) + np.minimum(q.max(1), 0) - rr


def band(P, pts, half):
    """Distance to a path of straight pieces, less half the strap's width."""
    d = np.full(len(P), 9.)
    for a, b in zip(pts, pts[1:]): d = np.minimum(d, limb(P, a, b, 0, 0))
    return d - half


def solid(P, pose):
    J = POSES[pose]; F = Field(P); M = v(-1, 1, 1); hang = pose == 'hang'
    def tl(x, y, z): return v(x, y + J['lean'] * z / .5, z)                                 # torso point, leaning with the trunk
    # Trunk.
    F.add(ell(P, tl(0, -.005, .03), (.172, .125, .15)), 'gsuit')
    F.add(ell(P, tl(0, .0, .20), (.155, .112, .18)), 'suit', .05)
    F.add(ell(P, tl(0, .005, .375), (.185, .125, .17)), 'suit', .06)
    for s, M1 in ((0, v(1, 1, 1)), (1, M)):
        S, E, W, H = (v(*J[k]) * M1 for k in ('sh', 'el', 'wr', 'hand'))
        hip, K, A, T = v(*J['hip']) * M1, v(*J['kn'][s]) * M1, v(*J['an'][s]) * M1, v(*J['toe'][s]) * M1
        F.add(ell(P, S + (0, 0, -.005), (.078, .075, .078)), 'suit', .05)
        F.add(limb(P, S, E, .066, .052, .0055, 11 + s), 'suit', .035)
        F.add(limb(P, E, W, .051, .037, .0055, 21 + s), 'suit', .02)
        # Glove with fingers closed round what it holds.
        d = unit(H - W); F.add(limb(P, W - d * .035, W + d * .01, .043, .041), 'glove', .006)
        F.add(ell(P, W + d * .055, (.036, .036, .042)), 'glove', .015)
        side = unit(np.cross(d, [0, 1, .2]))
        for i in range(4):
            c = W + d * (.045 + .018 * i) + v(0, .030, 0); F.add(limb(P, c - side * .02, c + side * .02, .0115, .0105), 'glove', .006)
        F.add(limb(P, W + d * .02 + side * M1[0] * -.028, W + d * .07 + v(0, .026, 0), .012, .010), 'glove', .008)
        # Leg: the anti-g trousers stop above the boot.
        F.add(limb(P, hip, K, .092, .064, .0060, 31 + s), 'gsuit', .05)
        F.add(limb(P, K, A + (K - A) * .22, .063, .050, .0060, 41 + s), 'gsuit', .03)
        F.add(limb(P, K + (A - K) * .74, A, .050, .046), 'boot', .010)
        f = unit(T - A); F.add(limb(P, A + v(0, -.012, 0) - f * .005, A + f * .095, .049, .043), 'boot', .02)
        F.add(limb(P, A + f * .08, T, .043, .034), 'boot', .02)
        # Thigh pocket, knee pad, leg-restraint garter.
        n = unit(np.cross(K - hip, [1, 0, 0]));
        if n[1] < 0 and n[2] < 0: n = -n
        ax = unit(K - hip); out = v(M1[0], 0, 0); out = unit(out - ax * (out @ ax)); up = np.cross(ax, out)
        F.add(box(P, hip + (K - hip) * .52 + out * .070, (.020, .050, .085), .012, [out, up, ax]), 'gsuit', .010)
        t = ((P - K) @ unit(A - K)); near = np.linalg.norm(P - (K + np.outer(np.clip(t, 0, .4), unit(A - K))), axis=1) - .085
        F.over(np.maximum(np.abs(t - .085) - .017, near), .007, 'harness')
    # Neck, head, oxygen mask, helmet, visor.
    C = v(*J['head']); F.add(limb(P, tl(0, .0, .50), C + (0, -.01, -.08), .062, .058), 'suit', .03)
    F.add(ell(P, C + (0, .012, -.012), (.078, .098, .115)), 'skin', .02)
    sh = ell(P, C + (0, -.018, .030), (.127, .148, .135)); cut = .060 + (P[:, 2] - C[2]) * .25
    shell = np.maximum(sh, np.minimum(P[:, 1] - C[1] - cut, -(P[:, 2] - C[2] - .078)))      # open at the face
    shell = np.maximum(shell, -(P[:, 2] - C[2] + .100)); F.add(shell, 'helmet', .006)
    vis = np.maximum(ell(P, C + (0, -.008, .020), (.124, .152, .128)), np.maximum(np.abs(P[:, 2] - C[2] - .030) - .058, -(P[:, 1] - C[1] - .01)))
    F.add(vis, 'visor', .002)
    F.add(box(P, C + (0, .125, .088), (.085, .022, .016), .012), 'helmet', .010)
    F.add(ell(P, C + (0, .120, -.060), (.046, .050, .052)), 'mask', .010); F.add(limb(P, C + (0, .155, -.075), C + (0, .165, -.095), .022, .020), 'mask', .008)
    for s in (1, -1):
        F.add(ell(P, C + (s * .122, -.005, -.010), (.022, .045, .052)), 'helmet', .012)
        F.add(band(P, [C + (s * .045, .125, -.055), C + (s * .120, .05, -.045)], .007), 'mask', .004)
    hose = [C + (0, .165, -.095), C + (.03, .185, -.19), tl(.085, .165, .42), tl(.11, .145, .30)]
    F.add(band(P, hose, .0155) + .002 * np.sin(P[:, 2] * 520), 'mask', .004)
    # The life jacket, blown up into a stole round the neck and down the chest.
    fat = .060 if hang or pose == 'sit' else .030
    for s in (1, -1):
        pts = [tl(0, -.085, .555), tl(s * .105, -.045, .570), tl(s * .125, .055, .535), tl(s * .088, .135, .42), tl(s * .080, .140, .27)]
        d = np.full(len(P), 9.)
        for i, (a, b) in enumerate(zip(pts, pts[1:])):
            r0, r1 = fat * [.72, .84, .95, 1.08, 1.0][i], fat * [.72, .84, .95, 1.08, 1.0][i + 1]; x = limb(P, a, b, r0, r1, .0025, 60 + i); h = np.clip(.5 + .5 * (d - x) / .02, 0, 1); d = d * (1 - h) + x * h - .02 * h * (1 - h)
        F.add(d, 'stole', .004)
    # Harness: shoulder straps, chest and lap straps, the quick-release box, and the lift webs up to the risers.
    body = ell(P, tl(0, .0, .25), (.26, .22, .40))
    for s in (1, -1):
        F.over(np.maximum(band(P, [tl(s * .165, -.14, .42), tl(s * .155, -.01, .56), tl(s * .165, .13, .34), tl(s * .05, .15, .12), tl(0, .15, .10)], .022), body), .010, 'harness')
        F.over(np.maximum(band(P, [tl(0, .15, .10), tl(s * .12, .12, .06), tl(s * .19, .0, .05), tl(s * .15, -.12, .05), tl(0, -.15, .05)], .022), body), .009, 'harness')
        if hang:
            F.add(box(P, (s * .150, .01, .60), (.022, .010, .035), .004), 'metal', .004)
            F.add(np.maximum(band(P, [v(s * .150, .01, .58), v(s * .215, .05, .98), v(s * .235, .05, 1.22)], .021), np.abs(P[:, 1] - np.interp(P[:, 2], [.58, .98, 1.22], [.01, .05, .05])) - .006), 'harness', .002)
    F.add(limb(P, tl(0, .135, .10), tl(0, .168, .10), .034, .032), 'metal', .004)
    for s in (1, -1): F.add(box(P, tl(s * .115, .150, .20), (.036, .022, .050), .010), 'suit', .010)
    if hang:                                                                                # the back pad that stays on
        F.add(box(P, (0, -.135, .33), (.13, .030, .17), .020), 'pack', .010)
    return F


def mesh(pose, step=.0065):
    lo, hi = v(-.47, -.30, -1.10), v(.47, .95 if pose != 'hang' else .36, 1.26)
    if pose != 'hang': lo[2], hi[2] = -.53, .95
    n = np.ceil((hi - lo) / step).astype(int); ax = [lo[i] + np.arange(n[i]) * step for i in range(3)]
    G = np.stack(np.meshgrid(*ax, indexing='ij'), -1).reshape(-1, 3); D = np.empty(len(G), np.float32)
    for i in range(0, len(G), 400000): D[i:i + 400000] = solid(G[i:i + 400000], pose).d
    V, T, _, _ = marching_cubes(D.reshape(n), 0, spacing=(step,) * 3); V = V + lo
    return V, T


def paint(V, pose):
    """Part and outward normal at points on the surface."""
    e = .0035; g = np.zeros_like(V); F = solid(V, pose)
    for i in range(3):
        o = np.zeros(3); o[i] = e; g[:, i] = solid(V + o, pose).d - solid(V - o, pose).d
    return F.lab, g / np.maximum(np.linalg.norm(g, axis=1, keepdims=True), 1e-9)
