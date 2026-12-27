"""The pilot's arms and gloved hands: the right one on the stick, the left one over both throttle grips.

mv_uarm_l / _r have their origin at the shoulder, mv_farm_l / _r at the elbow. mv_hand_l / _r have theirs on the hinge of the lever they hold,
so the game turns a hand exactly as its lever and then bends the elbow to reach the wrist (`wrists` in the layout file).

A hand is modelled as separate fingers, palm and thumb, melted into one skin (voxel remesh), smoothed and thinned out.
Blender axes (x right, y forward, z up), eye at the origin, metres."""
import math

import bpy
import numpy as np
from mathutils import Matrix, Vector as V

from pilot_legs import Limb, finish

UPPER, FORE = .365, .325
SHOULDER = lambda s: V((s * .196, -.065, -.305))


def finger(g, pts, r0, r1, catmull, seg=12):
    """A tapering tube with a round end and slightly thicker joints."""
    p = catmull([V(q) for q in pts], 7); n = len(p); rings = []; prev = None
    for i, q in enumerate(p):
        t = (p[min(i + 1, n - 1)] - p[max(i - 1, 0)]).normalized()
        x = (prev - t * prev.dot(t)).normalized() if prev else t.orthogonal().normalized()
        prev = x; y = t.cross(x); k = i / (n - 1)
        r = (r0 + (r1 - r0) * k) * (1 + .07 * math.cos(k * math.pi * 6))
        rings.append([q + x * r * math.cos(a) + y * r * math.sin(a) for a in np.linspace(0, 2 * math.pi, seg, endpoint=False)])
        if i == n - 1:
            for e in (.5, .8, .97): rings.append([q + t * r * e + (x * math.cos(a) + y * math.sin(a)) * r * math.sqrt(1 - e * e) for a in np.linspace(0, 2 * math.pi, seg, endpoint=False)])
    g.loft(rings, 'glove')


def slab(g, path, wide, catmull):
    """The palm: flattened rounded rings along a path [(point, half width, half thickness)], `wide` is the direction across the hand."""
    P = catmull([V(q[0]) for q in path], 5); n = len(P); at = np.linspace(0, len(path) - 1, n); rings = []
    for i, q in enumerate(P):
        t = (P[min(i + 1, n - 1)] - P[max(i - 1, 0)]).normalized()
        x = (wide - t * wide.dot(t)).normalized(); y = t.cross(x)
        w, h = (float(np.interp(at[i], range(len(path)), [r[k] for r in path])) for k in (1, 2))
        rings.append([q + x * w * math.copysign(abs(math.cos(a)) ** .8, math.cos(a)) + y * h * math.copysign(abs(math.sin(a)) ** .8, math.sin(a)) for a in np.linspace(0, 2 * math.pi, 24, endpoint=False)])
    g.loft(rings, 'glove')


def melt(Geo, raw, faces):
    """One skin over all the pieces."""
    me = bpy.data.meshes.new('hand'); me.from_pydata(raw.v, [], raw.f)
    ob = bpy.data.objects.new('hand', me); bpy.context.scene.collection.objects.link(ob)
    m = ob.modifiers.new('r', 'REMESH'); m.mode = 'VOXEL'; m.voxel_size = .0017
    m = ob.modifiers.new('s', 'SMOOTH'); m.factor = .5; m.iterations = 9
    dg = bpy.context.evaluated_depsgraph_get(); n = len(ob.evaluated_get(dg).data.polygons) * 2
    m = ob.modifiers.new('d', 'DECIMATE'); m.ratio = min(1, faces / n)
    dg = bpy.context.evaluated_depsgraph_get(); done = bpy.data.meshes.new_from_object(ob.evaluated_get(dg), depsgraph=dg)
    v, f = [q.co.copy() for q in done.vertices], [list(p.vertices) for p in done.polygons]
    bpy.data.objects.remove(ob); return v, f


def hand(Geo, raw, M, name, coll, pivot, backs, catmull, seed):
    """Skin the pieces, put them in place with M, add the seams on the back and build the object with its origin on `pivot`."""
    v, f = melt(Geo, raw, 4200)
    g = Geo(); g.add([M @ q for q in v], f, 'glove')
    for pts in backs: g.tube([M @ q for q in catmull([V(p) for p in pts], 4)], .0011, 'seam', 4)
    ob = g.build(name, coll, Matrix.Translation(pivot), smooth=180)
    r = np.random.default_rng(seed); mult = {}
    for i, q in enumerate(v):      # leather: rubbed lighter where it stands out, dirty in between
        crease = max(0, math.sin((q.x - q.y) * 520 + 3 * math.sin(q.z * 160))) ** 6 * max(0, math.sin(q.z * 95 + q.x * 60))
        mult[i] = .97 - .20 * crease + .07 * math.sin(q.x * 310 + 2 * math.sin(q.y * 190)) * math.sin(q.z * 270 + seed) + r.uniform(-.02, .02)
    finish(ob, mult, seed)


def bend(a, b, la, lb, pole):
    """The elbow between a and b."""
    d = b - a; L = min(d.length, la + lb - .004); u = d.normalized()
    x = (la ** 2 - lb ** 2 + L ** 2) / (2 * L); p = (pole - u * pole.dot(u)).normalized()
    return a + u * x + p * math.sqrt(max(0, la ** 2 - x ** 2))


def build(Geo, coll, catmull, grip, stick_pivot, throttle_pivot):
    """`grip`: the frame of the stick's grip (x right, y forward, z up its axis). `throttle_pivot`: hinge between the two levers. Returns the wrists."""
    wrists = {}
    around = lambda phi, r: (r * math.cos(math.radians(phi)), r * math.sin(math.radians(phi)))
    # ---- right hand on the stick: fingers round the front, thumb over the top left by the trim switch ----
    g = Geo()
    for z, r, end, tip in ((.093, .0100, 150, -.004), (.071, .0104, 172, -.003), (.0495, .0099, 170, -.002), (.030, .0088, 160, -.001)):
        pts = []
        for k in np.linspace(0, 1, 7):
            phi = 28 + (end - 28) * k; x, y = around(phi, .0465 - .0095 * min(1, k * 2.2)); pts.append((x * .93, y * 1.03, z + tip * k * 3 + .004 * math.sin(k * math.pi)))
        finger(g, pts, r, r * .84, catmull)
    slab(g, [((.036, -.100, .044), .029, .0205), ((.040, -.078, .050), .031, .0215), ((.046, -.042, .058), .037, .0200), ((.0475, -.005, .062), .0415, .0160), ((.0435, .018, .062), .0405, .0115), ((.040, .031, .062), .037, .0050)], V((0, 0, 1)), catmull)
    finger(g, [(.032, -.078, .062), (.016, -.056, .083), (-.006, -.046, .106), (-.026, -.036, .124), (-.034, -.014, .134)], .0155, .0098, catmull)
    M = grip; wr = M @ V((.036, -.092, .045)); wrists['r'] = wr
    hand(Geo, g, M, 'mv_hand_r', coll, stick_pivot, [[(.0600, -.050, z0), (.0640, -.012, z1), (.0560, .020, z1 + .001)] for z0, z1 in ((.066, .082), (.058, .061), (.049, .040))], catmull, 3)
    # ---- left hand over the two throttle barrels: palm on top, fingers over the front, thumb on the inside ----
    T = Matrix.Translation(throttle_pivot + V((0, 0, .250)))
    g = Geo()
    for x, r, end in ((.031, .0100, -38), (.0095, .0104, -52), (-.0125, .0099, -50), (-.0335, .0088, -38)):
        pts = []
        for k in np.linspace(0, 1, 7):
            phi = 74 + (end - 74) * k; y, z = around(phi, .0440 - .0095 * min(1, k * 2.2)); pts.append((x * (1 - .05 * k), y, z))
        finger(g, pts, r, r * .84, catmull)
    slab(g, [((-.004, -.112, .022), .029, .0205), ((-.003, -.090, .028), .031, .0215), ((-.001, -.052, .038), .037, .0200), ((-.001, -.018, .043), .0425, .0160), ((-.001, .008, .0412), .0420, .0115), ((-.001, .022, .038), .038, .0050)], V((1, 0, 0)), catmull)
    finger(g, [(.014, -.088, .020), (.036, -.064, .012), (.052, -.038, .004), (.0575, -.010, -.002), (.0560, .014, -.006)], .0155, .0098, catmull)
    wrists['l'] = T @ V((-.004, -.104, .024))
    hand(Geo, g, T, 'mv_hand_l', coll, throttle_pivot, [[(x0, -.058, .0575), (x1, -.020, .0605), (x1, .008, .0535)] for x0, x1 in ((.014, .020), (-.002, -.002), (-.018, -.024))], catmull, 6)
    # ---- sleeves ----
    for s, n, pole in ((-1, 'l', V((-.25, -.75, -1))), (1, 'r', V((1, -.35, -.75)))):
        a, w = SHOULDER(s), wrists[n]
        if (w - a).length > UPPER + FORE - .02: a = w + (a - w).normalized() * (UPPER + FORE - .02)
        e = bend(a, w, UPPER, FORE, pole)
        g, m = Geo(), {}
        U = Limb(a, e, V((0, .3, 1)), [(0, .056, .060, 'suit', 1.7), (.45, .053, .056, 'suit', 1.4), (.85, .049, .052, 'suit', 1.7), (1.0, .047, .050, 'suit', 1.2)], 51 + s)
        U.put(g, m, 34, .06, .047)
        finish(g.build('mv_uarm_' + n, coll, Matrix.Translation(a)), m, 21 + s)
        g, m = Geo(), {}
        F = Limb(e, w, V((0, .3, 1)), [(0, .047, .050, 'suit', 1.3), (.25, .049, .050, 'suit', 1.3), (.70, .040, .041, 'suit', 1.1), (.885, .036, .036, 'suit', .8), (.892, .039, .038, 'gtrim', .15), (.985, .037, .036, 'gtrim', .15), (1.0, .033, .031, 'gtrim', .1)], 61 + s)
        F.put(g, m, 40, .047, .010)
        top = F.frame(.94, math.pi / 2, .0008)      # the wrist strap's tab
        g.box((.030, .020, .003), (.012, 0, 0), 'suit', .001, top)
        if s < 0:      # a wrist watch on the left cuff, face up
            W = F.frame(.80, math.pi / 2, .001)
            g.loft([[F.at(.80 + q * .030, x, .0025) for x in np.linspace(0, 2 * math.pi, 25)[:-1]] for q in (-1, 1)], 'bezel', caps=False)
            g.lathe([(.0185, 0), (.0195, .003), (.0195, .008), (.0170, .0095), (.0165, .0088)], 28, 'steel', W); g.lathe([(.0165, .0088), (0, .0088)], 28, 'bezel', W)
            for h in range(12):
                q = 2 * math.pi * h / 12; g.box((.0010, .0034 if h % 3 else .0046, .0003), (0, .0130, .0090), 'white', 0, W @ Matrix.Rotation(q, 4, 'Z'))
            g.box((.0014, .0085, .0003), (0, .0036, .0092), 'white', 0, W @ Matrix.Rotation(-.9, 4, 'Z')); g.box((.0010, .0125, .0003), (0, .0056, .0094), 'white', 0, W @ Matrix.Rotation(-2.2, 4, 'Z'))
        finish(g.build('mv_farm_' + n, coll, Matrix.Translation(e)), m, 31 + s)
    return wrists
