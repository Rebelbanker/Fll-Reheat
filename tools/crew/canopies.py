"""The four personal parachutes. Sizes: RAF manual AP3456 (GQ aeroconical 5.2 m flying diameter, steady, about 6 m/s; Irvin 24 ft flat, 5.5 to
7.5 m/s, swings); K-36 recovery parachute 28 lines, slotted (DTIC ADA321294), 60 m2 (from memory, not checked); US 28 ft flat, 28 gores.
Colours are estimated. Cloth does not stretch, so a gore keeps its length in every shape."""
import math
import numpy as np

ORANGE, WHITE, SAND, GREEN = (.80, .17, .025), (.80, .78, .72), (.47, .35, .20), (.13, .18, .075)
RISER = np.array([.235, .05, 1.22])                                     # where the lift webs of the flyer end (right; left is mirrored)
KINDS = [
    dict(name='gq', gores=20, r=2.60, gore=3.72, deep=.95, vent=.16, lines=5.2, cone=.55, pal=lambda g, t: [ORANGE, WHITE, GREEN, WHITE][(g // 5) % 4] if t < .82 else WHITE),
    dict(name='irvin', gores=24, r=2.45, gore=3.66, deep=.86, vent=.20, lines=5.6, cone=0, pal=lambda g, t: WHITE if (g // 6) % 2 else ORANGE),
    dict(name='sov', gores=28, r=2.90, gore=4.35, deep=.84, vent=.22, lines=6.4, cone=0, pal=lambda g, t: ORANGE if (g // 7) % 2 == 0 else WHITE),
    dict(name='c9', gores=28, r=2.85, gore=4.27, deep=.84, vent=.21, lines=6.1, cone=0, pal=lambda g, t: [ORANGE, WHITE, SAND, GREEN][(g // 7) % 4]),
]
ROWS, PER, LSEG = 14, 6, 8
FALLEN = {}                                                            # filled by build_crew.py, which lets the four fall side by side


def smooth(a, b, x): t = np.clip((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t)


def profile(c, r, mouth=1.0):
    """Radius and height of a seam from vent (0) to skirt (1), for a filled width r; `mouth` is the skirt's width as a share of r."""
    t = np.linspace(0, 1, 200); a = t * (math.pi * .5 + .22)
    rr = np.sin(np.minimum(a, math.pi / 2)) ** .92; tail = np.clip((a - math.pi / 2) / .22, 0, 1); rr = rr * (1 - .045 * tail ** 2)
    hh = np.cos(a) * c['deep'] * .78
    if c['cone']: hh = hh * (1 - .35 * c['cone']) + (1 - rr) * c['cone'] * .62
    rr = rr * (1 + (mouth - 1) * smooth(.35, 1, t))
    R, H = c['vent'] + rr * (r - c['vent']), hh * r
    # Stretch along the height until the seam has the length of the gore.
    def length(k): return np.hypot(np.diff(R), np.diff(H * k)).sum()
    lo, hi = .05, 12.
    for _ in range(50): k = (lo + hi) / 2; lo, hi = (k, hi) if length(k) < c['gore'] else (lo, k)
    H = H * k; s = np.r_[0, np.cumsum(np.hypot(np.diff(R), np.diff(H)))]; s /= s[-1]; q = np.linspace(0, 1, ROWS + 1)
    return np.interp(q, s, R), np.interp(q, s, H - H[-1])


def shape(c, r, mouth, puff, seed=3):
    """All the points of the cloth: gores bulge out between the seams, the skirt puckers."""
    G = c['gores']; R, H = profile(c, r, mouth); g = np.random.default_rng(seed); V = []
    jit = g.normal(size=(G, 3))
    for k in range(G):
        for j in range(PER + 1):
            u = j / PER; w = math.sin(math.pi * u); a = (k + u) / G * 2 * math.pi; n0, n1 = jit[k], jit[(k + 1) % G]
            for i in range(ROWS + 1):
                t = i / ROWS; f = math.sin(math.pi * min(1, t * 1.15) * .62)
                b = puff * R[i] * math.pi / G * f * w
                wr = .010 * puff * t * math.sin(u * 2 * math.pi * 3 + n0[1]) * math.sin(9 * t + n0[2] * 2) * w
                rad = (R[i] * (math.cos(math.pi / G) / math.cos((u - .5) * 2 * math.pi / G)) + b + wr)
                z = H[i] + .09 * puff * t ** 3 * w * R[-1] / 2.6 + .012 * puff * t * ((1 - u) * n0[0] + u * n1[0])
                V.append((math.cos(a) * rad, math.sin(a) * rad, z))
    return np.array(V)


def lines(c, V, sag=0.):
    """From each seam at the skirt to one of the four risers."""
    G = c['gores']; P, E = [], []
    for k in range(G):
        top = V[(k * (PER + 1)) * (ROWS + 1) + ROWS]; s = 1 if math.cos((k + .001) / G * 2 * math.pi) >= 0 else -1; low = RISER * (s, 1, 1) + (0, .03 * (1 if math.sin(k / G * 2 * math.pi) >= 0 else -1), 0)
        for i in range(LSEG + 1): P.append(low + (top - low) * (i / LSEG))
        E += [(k * (LSEG + 1) + i, k * (LSEG + 1) + i + 1) for i in range(LSEG)]
    return np.array(P), E


def hang(c, V):
    """Lift the cloth until the lines are as long as they are made."""
    s = V[ROWS]; rad = math.hypot(s[0], s[1]) - RISER[0]; return V + (0, .05, RISER[2] + math.sqrt(max(c['lines'] ** 2 - rad ** 2, .1)))


def faces(G):
    F = []
    for k in range(G):
        for j in range(PER):
            for i in range(ROWS): a = (k * (PER + 1) + j) * (ROWS + 1) + i; b = a + ROWS + 1; F.append((a, a + 1, b + 1, b))
    return F


def fallen(c, V, bpy):
    """Lets the real cloth fall over downwind (+x) in Blender and lie on the ground: the outline of an emptied canopy, creases and all."""
    import bmesh
    G = c['gores']; F = faces(G)
    # Weld the gores together for the simulation.
    key = {}; to = np.empty(len(V), int); W = []
    for i, p in enumerate(V):
        k = tuple(np.round(p, 4));
        if k not in key: key[k] = len(W); W.append(p)
        to[i] = key[k]
    W = np.array(W); z0 = W[:, 2].min(); W = W - (0, 0, z0 - .9)
    sc = bpy.context.scene; sc.frame_end = 230; sc.frame_set(1)
    m = bpy.data.meshes.new('c'); m.from_pydata([tuple(p) for p in W], [], [tuple(dict.fromkeys(to[list(f)])) for f in F]); o = bpy.data.objects.new('c', m); sc.collection.objects.link(o)
    gm = bpy.data.meshes.new('g'); gm.from_pydata([(-30, -30, 0), (30, -30, 0), (30, 30, 0), (-30, 30, 0)], [], [(0, 1, 2, 3)]); go = bpy.data.objects.new('g', gm); sc.collection.objects.link(go); go.modifiers.new('col', 'COLLISION'); go.collision.thickness_outer = .02; go.collision.cloth_friction = 12
    cl = o.modifiers.new('cloth', 'CLOTH'); s = cl.settings; s.quality = 6; s.mass = .012; s.air_damping = 1.0; s.tension_stiffness = 18; s.compression_stiffness = 18; s.shear_stiffness = 6; s.bending_stiffness = .004
    cl.collision_settings.use_self_collision = True; cl.collision_settings.self_distance_min = .02; cl.collision_settings.distance_min = .02; cl.point_cache.frame_end = 230
    bpy.ops.object.effector_add(type='WIND', rotation=(0, math.radians(84), 0)); wind = bpy.context.object
    wind.field.strength = 220; wind.field.noise = 2; wind.field.seed = 4
    for f in range(1, 231):
        sc.frame_set(f)
        if f == 30: wind.field.strength = 60
        if f == 90: wind.field.strength = 8
    e = o.evaluated_get(bpy.context.evaluated_depsgraph_get()); q = np.empty(len(W) * 3); e.to_mesh().vertices.foreach_get('co', q); q = q.reshape(-1, 3).copy(); e.to_mesh_clear()
    for x in (o, go, wind): bpy.data.objects.remove(x)
    return q[to]


def build(c, bpy):
    G = c['gores']; full = shape(c, c['r'], 1.0, 1.0); V = hang(c, full)
    st = hang(c, shape(c, .34, .55, .6)); bulb = hang(c, shape(c, c['r'] * .62, .42, .8))
    fall = FALLEN[c['name']] if c['name'] in FALLEN else fallen(c, full, bpy); near = fall[:, 0].min(); reach = c['lines'] * .93
    fall = fall + (reach - near, 0, -1.0)                                 # the ground is 1 m under the hips of someone standing
    low = fall[:, 2].min(); fall[:, 2] = -.985 + (fall[:, 2] - low) * min(1, .75 / (fall[:, 2].max() - low))   # the last air goes out of it
    print(c['name'], 'fallen', fall.min(0).round(2), fall.max(0).round(2), 'moved', np.abs(fall - V).mean().round(2))
    L, E = lines(c, V); LS, _ = lines(c, st); LB, _ = lines(c, bulb); LF, _ = lines(c, fall)
    i = np.tile(np.linspace(0, 1, LSEG + 1), G); g = np.random.default_rng(5); LF[:, 2] = -.985 + np.where(i == 0, .35, 0) * 1.; LF[:, 1] += np.sin(i * math.pi) * np.repeat(g.normal(size=G) * .35, LSEG + 1) * (1 + .5 * np.sin(i * 9))
    t = np.tile(np.tile(np.arange(ROWS + 1) / ROWS, PER + 1), G); k = np.repeat(np.arange(G), (PER + 1) * (ROWS + 1)); u = np.tile(np.repeat(np.arange(PER + 1) / PER, ROWS + 1), G)
    C = np.array([c['pal'](a, b) for a, b in zip(k, t)])
    return dict(V=V, F=faces(G), C=C, UV=np.c_[k + u, t], K=dict(streamer=st, bulb=bulb, ground=fall), LV=L, LE=E, LK=dict(streamer=LS, bulb=LB, ground=LF))
