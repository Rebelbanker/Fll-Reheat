"""Builds the TSR-2 GR.4 front cockpit in Blender from code, bakes its paint, and exports it for the game.

  python build_gr4.py [--bake 3072] [--samples 12] [--out DIR]      (needs `pip install bpy==5.3.1 pillow`, Python 3.13)

Writes gr4-cockpit.glb and gr4-cockpit.json (for content/aircraft/tsr2/) and gr4-cockpit.blend (to open in Blender).

Objects in the file:
  shell            everything that does not move, with one baked paint picture
  fittings         fixed bolts, bezels, switch bases, hoses (vertex colours)
  panels           the painted panel faces
  glass_*          canopy, head-up display plate and display glass
  ctl_<id>         one object per switch, knob, button, lever; its origin is the pivot; local x right, y up, z out of the panel
  grd_<id>         hinged switch covers
  mv_*             stick, throttles, rudder pedals, compass card, the pilot's limbs (origin = joint; the hands': the hinge of their lever)
  pilot_lap        the pilot's hips and belly, which stay still
Shapes follow the photograph of the museum aircraft; sizes read off one wide photo are estimates, fitted inside the game's own canopy outline.
"""
import argparse, io, json, math, os, random, struct, sys, time
import bpy, numpy as np
from mathutils import Matrix, Vector
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import gr4_layout as L
import pilot_arms, pilot_legs

ap = argparse.ArgumentParser()
ap.add_argument('--bake', type=int, default=0)
ap.add_argument('--samples', type=int, default=12)
ap.add_argument('--light', type=int, default=2048)
ap.add_argument('--out', default='/tmp/gr4')
A = ap.parse_args(sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else None)
os.makedirs(A.out, exist_ok=True)
random.seed(7)

E = lambda x, y, d: Vector((x, d, y))          # eye frame -> Blender (x right, y forward, z up)
V = Vector

# ---------------- paints: linear colour, roughness, metalness, wear ----------------
def lin(h):
    c = [int(h[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    return tuple(((v + .055) / 1.055) ** 2.4 if v > .04045 else v / 12.92 for v in c)
PAINT = {
    'grey':   (lin('#696d6b'), .60, .05, 1.0),    # tub and panels
    'light':  (lin('#878b88'), .48, .10, 1.0),    # windscreen and canopy frames
    'dark':   (lin('#414342'), .70, .05, .7),
    'floor':  (lin('#616565'), .60, .05, 1.6),
    'seal':   (lin('#c9c1ab'), .85, .0, .5),
    'black':  (lin('#1c1b1a'), .90, .0, .15),     # anti-glare
    'bezel':  (lin('#222221'), .46, .05, 0),
    'knob':   (lin('#1a1918'), .40, .0, 0),
    'rubber': (lin('#1a1a1b'), .88, .0, 0),
    'steel':  (lin('#a5a6a3'), .36, .95, .4),
    'bolt':   (lin('#7d8488'), .42, .7, 0),
    'cushion':(lin('#54563f'), .95, .0, .25),
    'strap':  (lin('#3d4d66'), .92, .0, .25),
    'webbing':(lin('#6a6b57'), .95, .0, .25),
    'seat':   (lin('#43474a'), .60, .15, .9),
    'red':    (lin('#9c241c'), .45, .0, 0),
    'white':  (lin('#e2e3de'), .55, .0, 0),
    'yellow': (lin('#c99c2c'), .55, .0, 0),
    'orange': (lin('#c56a1c'), .6, .0, 0),
    'cable':  (lin('#22262a'), .75, .0, 0),
    'suit':   (lin('#565a42'), .93, .0, 0),       # the pilot: flying suit, anti-g trousers and their tapes, boots, flight card
    'gsuit':  (lin('#3e442f'), .82, .0, 0),
    'gtrim':  (lin('#2b2f22'), .88, .0, 0),
    'boot':   (lin('#232120'), .42, .0, 0),
    'glove':  (lin('#8c8269'), .66, .0, 0),       # cape leather, no longer white
    'seam':   (lin('#5f5846'), .80, .0, 0),
    'card':   (lin('#d9d6c6'), .80, .0, 0),
    'ink':    (lin('#2c2d33'), .80, .0, 0),
    'pencil': (lin('#a8341f'), .45, .0, 0),
}
CLOTH = ('suit', 'gsuit', 'gtrim', 'glove')      # the game gives these a woven grain
MATS = {}


class Geo:
    """Collects simple solids: vertices, faces, a paint per face and (for legends) texture coordinates."""
    def __init__(self, m=None):
        self.v, self.f, self.p, self.uv = [], [], [], {}
        self.m = m or Matrix.Identity(4)

    def add(self, verts, faces, paint, m=None):
        n = len(self.v)
        M = self.m @ m if m is not None else self.m
        self.v += [M @ V(q) for q in verts]
        for i, f in enumerate(faces):
            self.f.append([n + k for k in f])
            self.p.append(paint[i] if isinstance(paint, list) else paint)
        return n

    def box(self, size, c=(0, 0, 0), paint='grey', b=0.0015, m=None):
        """A box with chamfered edges."""
        h = [s / 2 for s in size]
        b = min(b, min(h) * .9)
        if b <= 0:
            vs = [(sx * h[0], sy * h[1], sz * h[2]) for sx in (-1, 1) for sy in (-1, 1) for sz in (-1, 1)]
            fs = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]
        else:
            vs, idx = [], {}
            for sx in (-1, 1):
                for sy in (-1, 1):
                    for sz in (-1, 1):
                        for ax in range(3):
                            q = [sx * (h[0] - b), sy * (h[1] - b), sz * (h[2] - b)]
                            q[ax] = (sx, sy, sz)[ax] * h[ax]
                            idx[(sx, sy, sz, ax)] = len(vs); vs.append(tuple(q))
            fs = []
            for ax in range(3):
                o = [(1, 2), (2, 0), (0, 1)][ax]
                for s in (-1, 1):
                    f = []
                    for a, d in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
                        k = [0, 0, 0]; k[ax] = s; k[o[0]] = a; k[o[1]] = d
                        f.append(idx[(*k, ax)])
                    fs.append(f if s > 0 else f[::-1])
                # edges along axis ax
                for a in (-1, 1):
                    for d in (-1, 1):
                        def K(s, which):
                            k = [0, 0, 0]; k[ax] = s; k[o[0]] = a; k[o[1]] = d
                            return idx[(*k, o[which])]
                        f = [K(-1, 0), K(1, 0), K(1, 1), K(-1, 1)]
                        fs.append(f)
            for sx in (-1, 1):
                for sy in (-1, 1):
                    for sz in (-1, 1): fs.append([idx[(sx, sy, sz, a)] for a in range(3)])
            # turn every face outwards (the box is convex round its centre)
            for i, f in enumerate(fs):
                p = [V(vs[k]) for k in f]
                n = (p[1] - p[0]).cross(p[2] - p[0])
                if n.dot(sum(p, V((0, 0, 0)))) < 0: fs[i] = list(f)[::-1]
        c = V(c)
        self.add([V(q) + c for q in vs], fs, paint, m)

    def lathe(self, prof, seg=16, paint='knob', m=None, flutes=0, depth=.0):
        """Turn a profile [(radius, height, paint?)...] round local z. Ends with radius 0 are closed to a point."""
        rings, fs, ps, vs = [], [], [], []
        for q in prof:
            r, h = q[0], q[1]
            if r <= 1e-6:
                rings.append([len(vs)]); vs.append((0, 0, h))
            else:
                ring = []
                for k in range(seg):
                    a = 2 * math.pi * k / seg
                    rr = r - (depth if flutes and (k % 2) and len(q) > 2 and q[2] == 'f' else 0)
                    ring.append(len(vs)); vs.append((rr * math.cos(a), rr * math.sin(a), h))
                rings.append(ring)
        for i in range(len(rings) - 1):
            a, b = rings[i], rings[i + 1]
            pt = prof[i + 1][3] if len(prof[i + 1]) > 3 else paint
            for k in range(seg):
                k2 = (k + 1) % seg
                if len(a) == 1 and len(b) == 1: continue
                if len(a) == 1: f = [a[0], b[k2], b[k]][::-1]; f = [a[0], b[k], b[k2]][::-1]
                elif len(b) == 1: f = [a[k], a[k2], b[0]]
                else: f = [a[k], a[k2], b[k2], b[k]]
                fs.append(f); ps.append(pt)
        self.add(vs, fs, ps, m)

    def tube(self, pts, r, paint='cable', seg=8, caps=True, ry=None, up=V((0, 0, 1))):
        """A round (or flat, with ry) pipe through points."""
        pts = [V(p) for p in pts]
        rings = []
        for i, p in enumerate(pts):
            t = (pts[min(i + 1, len(pts) - 1)] - pts[max(i - 1, 0)]).normalized()
            x = t.cross(up)
            x = x.normalized() if x.length > 1e-4 else V((1, 0, 0))
            y = x.cross(t)
            rings.append([p + x * (math.cos(a) * r) + y * (math.sin(a) * (ry or r)) for a in [2 * math.pi * k / seg for k in range(seg)]])
        self.loft(rings, paint, caps=caps)

    def loft(self, rings, paint='grey', closed=True, caps=True, m=None, flip=False):
        n = len(rings[0])
        vs = [q for r in rings for q in r]
        fs = []
        for i in range(len(rings) - 1):
            for k in range(n if closed else n - 1):
                k2 = (k + 1) % n
                f = [i * n + k, i * n + k2, (i + 1) * n + k2, (i + 1) * n + k]
                fs.append(f[::-1] if flip else f)
        if closed and caps:
            a, b = list(range(n)), list(range((len(rings) - 1) * n, len(rings) * n))
            fs += [a if flip else a[::-1], b[::-1] if flip else b]
        self.add(vs, fs, paint, m)

    def plate(self, outline, t, paint='grey', b=.0015, m=None, edge=None):
        """A flat plate cut to a 2D outline (counter-clockwise), front face at z = 0, t thick behind it, with a chamfered front edge."""
        n = len(outline)
        c = V((sum(p[0] for p in outline) / n, sum(p[1] for p in outline) / n))
        inn = []
        for i, p in enumerate(outline):
            a, q = V(outline[i - 1][:2]), V(outline[(i + 1) % n][:2]); p = V(p[:2])
            e1, e2 = (p - a).normalized(), (q - p).normalized()
            n1, n2 = V((-e1.y, e1.x)), V((-e2.y, e2.x))
            k = (n1 + n2); k = k / max(.3, 1 + n1.dot(n2))
            inn.append(p + k * b)
        r = [[(p[0], p[1], -t) for p in outline], [(p[0], p[1], -b) for p in outline], [(p[0], p[1], 0) for p in inn]]
        self.loft(r, paint, m=m)

    def build(self, name, coll, origin=None, smooth=52, kind='parts'):
        me = bpy.data.meshes.new(name)
        inv = origin.inverted() if origin is not None else None
        me.from_pydata([inv @ q for q in self.v] if inv else self.v, [], self.f)
        col = me.color_attributes.new('Col', 'FLOAT_COLOR', 'CORNER')
        prop = me.attributes.new('Prop', 'FLOAT_COLOR', 'CORNER') if kind == 'shell' else None
        rgh = me.attributes.new('_ROUGH', 'FLOAT', 'CORNER') if kind == 'parts' else None      # the game reads it: each paint has its own sheen
        uvl = me.uv_layers.new(name='UVMap')
        rgh = me.attributes.get('_ROUGH'); col = me.color_attributes['Col']; prop = me.attributes.get('Prop')      # adding a layer moves the others
        order = ['parts', 'cloth', 'metal', 'panels'] if kind == 'parts' else [kind]
        used = []
        for poly, p in zip(me.polygons, self.p):
            if kind == 'parts':
                k = 'panels' if p == 'legend' else 'metal' if PAINT[p][2] > .5 else 'cloth' if p in CLOTH else 'parts'
                if k not in used: used.append(k); me.materials.append(MATS[k])
                poly.material_index = used.index(k)
            c, r, mt, w = PAINT[p] if p in PAINT else ((1, 1, 1), .8, 0, 0)
            for li in poly.loop_indices:
                col.data[li].color = (*c, 1)
                if rgh: rgh.data[li].value = r
                if prop: prop.data[li].color = (r, mt, min(1, w / 2), 1)
        for (fi, k), uv in self.uv.items(): uvl.data[me.polygons[fi].loop_start + k].uv = uv
        if kind != 'parts': me.materials.append(MATS[kind])
        me.set_sharp_from_angle(angle=math.radians(smooth))
        me.validate()
        ob = bpy.data.objects.new(name, me)
        if origin is not None: ob.matrix_world = origin
        coll.objects.link(ob)
        return ob


# ---------------- the game's canopy outline (src/render/cockpit/canopy.ts), in the eye frame ----------------
SEC = [[4.5, .07, [[0, .36], [-.1, .47], [-.2, .56], [-.3, .62], [-.4, .66], [-.5, .68], [-.6, .69], [-.7, .70], [-.9, .70]]],
       [5.0, .053, [[0, .33], [-.1, .45], [-.2, .53], [-.3, .60], [-.4, .64], [-.5, .66], [-.6, .67], [-.7, .68], [-.9, .69]]],
       [5.5, .017, [[0, .25], [-.1, .39], [-.2, .48], [-.3, .54], [-.4, .57], [-.5, .59], [-.6, .62], [-.7, .63], [-.9, .65]]],
       [6.0, -.045, [[-.1, .29], [-.2, .40], [-.3, .47], [-.4, .52], [-.5, .55], [-.6, .57], [-.7, .59], [-.9, .61]]],
       [6.5, -.115, [[-.2, .30], [-.3, .38], [-.4, .47], [-.5, .50], [-.6, .52], [-.7, .54], [-.9, .56]]],
       [7.0, -.302, [[-.3, .18], [-.4, .29], [-.5, .38], [-.6, .44], [-.7, .47], [-.8, .49], [-.9, .51]]]]
EYE_F, EYE_UP = 6.15, -.55
SILL = -.335


def outline(d, inset, bottom, n=26):
    """Half canopy section at d ahead of the eye: points (x, y) from the bottom to the crown."""
    fx = EYE_F + d
    i = max(1, next((k for k, s in enumerate(SEC) if s[0] >= fx), len(SEC) - 1))
    a, b = SEC[i - 1], SEC[i]
    t = min(1, max(0, (fx - a[0]) / (b[0] - a[0])))
    top = a[1] + (b[1] - a[1]) * t
    def hw(s, depth):
        up = s[1] - depth
        r = sorted((-(h - s[1]), w) for h, w in s[2])
        ds = [0.0] + [q[0] for q in r]; ws = [r[0][1] * .50] + [q[1] for q in r]
        return float(np.interp(depth, ds, ws))
    out = []
    ytop = top - EYE_UP
    for k in range(n + 1):
        f = k / n
        depth = (ytop - bottom) * (1 - math.sin(f * math.pi / 2))
        out.append([hw(a, depth) * (1 - t) + hw(b, depth) * t - inset, ytop - depth - inset * min(1, f * 1.2)])
    pts = out + [[0, ytop - inset]]
    q = [0]
    for a, b in zip(pts, pts[1:]): q.append(q[-1] + math.dist(a, b))
    pts = [[float(np.interp(q[-1] * i / n, q, [p[j] for p in pts])) for j in (0, 1)] for i in range(n + 1)]
    for _ in range(14):         # even spacing, then rounded off
        q = [pts[0]]
        for i in range(1, len(pts) - 1): q.append([(pts[i - 1][j] + 2 * pts[i][j] + pts[i + 1][j]) / 4 for j in (0, 1)])
        q.append([0, (pts[-1][1] + pts[-2][1]) / 2]); pts = q
    return pts


def frame_section(d, inset, bottom, n=26):
    """Half section of the canopy frames at d ahead of the eye, as in the photo of the real cockpit: a flat top, a clear corner, then a long
    sloping shoulder down to nearly upright sides. Points (x, y) from the bottom to the middle of the top."""
    foot = float(np.interp(SILL, [q[1] for q in outline(d, 0, -1.15, 40)], [q[0] for q in outline(d, 0, -1.15, 40)]))
    top = .345 - .06 * max(0, d + .1)
    pts = [(1.0, bottom), (1.0, SILL), (.985, top - .46), (.93, top - .34), (.80, top - .20), (.62, top - .085), (.44, top - .012), (.375, top), (0, top)]
    c = catmull([(foot * x, y, 0) for x, y in pts], 10)
    q = [0]
    for a, b in zip(c, c[1:]): q.append(q[-1] + (b - a).length)
    s = [[float(np.interp(q[-1] * i / n, q, [p[j] for p in c])) for j in (0, 1)] for i in range(n + 1)]
    out = []
    for i, (x, y) in enumerate(s):
        a, b = s[max(0, i - 1)], s[min(n, i + 1)]
        tx, ty = b[0] - a[0], b[1] - a[1]; k = math.hypot(tx, ty)
        out.append([max(0, x - inset * ty / k) if i < n else 0, y + inset * tx / k])
    return out


def bow(d, inset, bottom, n=26):
    h = frame_section(d, inset, bottom, n)
    return [E(-x, y, d) for x, y in h] + [E(x, y, d) for x, y in h[::-1][1:]]


def bow_loft(g, path, prof, paint):
    """Sweep a profile [(outwards, forwards)...] along a canopy bow."""
    rings = []
    for i, p in enumerate(path):
        t = (path[min(i + 1, len(path) - 1)] - path[max(0, i - 1)]).normalized()
        out = V((-t.z, 0, t.x))
        rings.append([p + out * o + V((0, f, 0)) for o, f in prof])
    g.loft(rings, paint)
    return rings


def frame(p, u=0, v=0, w=0):
    """Matrix of a panel's own axes at (u, v, w): x right, y up, z out."""
    x, y, z = (E(*q) for q in (p.right, p.up, p.normal))
    return Matrix.Translation(E(*p.at(u, v, w))) @ Matrix((x, y, z)).transposed().to_4x4()


def beam(g, a, b, w, t, n, paint, bev=.003, over=0):
    """A bar from a to b, w wide, t thick along n."""
    y = (b - a).normalized(); z = (n - y * n.dot(y)).normalized(); x = y.cross(z)
    m = Matrix.Translation((a + b) / 2) @ Matrix((x, y, z)).transposed().to_4x4()
    g.box((w, (b - a).length + over * 2, t), (0, 0, 0), paint, bev, m)
    return m


def catmull(pts, n=6):
    pts = [V(p) for p in pts]; out = []
    for i in range(len(pts) - 1):
        p0, p1, p2, p3 = pts[max(0, i - 1)], pts[i], pts[i + 1], pts[min(len(pts) - 1, i + 2)]
        for k in range(n):
            t = k / n
            out.append(.5 * ((2 * p1) + (p2 - p0) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (3 * p1 - p0 - 3 * p2 + p3) * t ** 3))
    return out + [pts[-1]]


def rivet(g, p, n, r=.0035, paint='bolt', seg=6):
    n = n.normalized(); q = V((0, 0, 1)).rotation_difference(n)
    g.lathe([(r, 0), (r * .8, r * .35), (0, r * .5)], seg, paint, Matrix.Translation(p) @ q.to_matrix().to_4x4())


# ---------------- start ----------------
bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene
def coll(name):
    c = bpy.data.collections.new(name); sc.collection.children.link(c); return c
C_SHELL, C_CTL, C_GLASS = coll('Cockpit'), coll('Controls'), coll('Glass')
panels, controls = L.build()
P = {p.name: p for p in panels}
col_img, lit_img, nrm_img, orm_img = L.pack()
# Sizes for the game: the colour needs the detail (lettering), slopes and surface do not. The night light of the lettering goes into the
# colour picture's alpha when the file is written, so it costs no picture of its own.
COLOUR, HALF = tuple(n * 3 // 4 for n in L.ATLAS), tuple(n // 2 for n in L.ATLAS)
col_img, lit_img = col_img.resize(COLOUR, L.Image.LANCZOS), lit_img.resize(COLOUR, L.Image.LANCZOS)
nrm_img, orm_img = nrm_img.resize(HALF, L.Image.BOX), orm_img.resize(HALF, L.Image.BOX)
col_img.save(f'{A.out}/panels.png'); lit_img.save(f'{A.out}/panels-lit.png')
nrm_img.save(f'{A.out}/panels-normal.png'); orm_img.save(f'{A.out}/panels-orm.png')


def simple(name, rough, metal, vcol=True):
    m = bpy.data.materials.new(name); m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Roughness'].default_value, b.inputs['Metallic'].default_value = rough, metal
    if vcol:
        a = m.node_tree.nodes.new('ShaderNodeVertexColor'); a.layer_name = 'Col'
        m.node_tree.links.new(a.outputs['Color'], b.inputs['Base Color'])
    MATS[name] = m
    return m, b


simple('parts', .5, 0); simple('cloth', .9, 0); simple('metal', .34, .9)
m, b = simple('panels', .62, .05, False)
ti = m.node_tree.nodes.new('ShaderNodeTexImage'); ti.image = bpy.data.images.load(f'{A.out}/panels.png')
m.node_tree.links.new(ti.outputs[0], b.inputs['Base Color'])
def surface(m, b, orm, nrm):
    """Roughness and metal from the green and blue of one picture, slopes from the other."""
    nt = m.node_tree; t = []
    for im in (orm, nrm):
        n = nt.nodes.new('ShaderNodeTexImage'); n.image = im; im.colorspace_settings.name = 'Non-Color'; t.append(n)
    sp = nt.nodes.new('ShaderNodeSeparateColor'); nt.links.new(t[0].outputs[0], sp.inputs[0])
    nt.links.new(sp.outputs[1], b.inputs['Roughness']); nt.links.new(sp.outputs[2], b.inputs['Metallic'])
    nm = nt.nodes.new('ShaderNodeNormalMap'); nt.links.new(t[1].outputs[0], nm.inputs['Color']); nt.links.new(nm.outputs[0], b.inputs['Normal'])
surface(m, b, bpy.data.images.load(f'{A.out}/panels-orm.png'), bpy.data.images.load(f'{A.out}/panels-normal.png'))
def glassmat(name, alpha, rough=.03):
    m, b = simple(name, rough, 0, False)
    b.inputs['Alpha'].default_value = alpha; b.inputs['Base Color'].default_value = (.9, .95, 1, 1)
    m.surface_render_method = 'BLENDED'
glassmat('glass_canopy', .05); glassmat('glass_combiner', .06); glassmat('glass_crt', .10)

S = Geo()      # the shell
F = Geo()      # fixed fittings
FACE = Geo()   # painted panel faces

# ================= windscreen and canopy frames =================
ARCH_D, HOOP_D = .36, -.26
arch = bow(ARCH_D, .070, -.47, 40)
grey_in = [(0, .000), (.003, -.006), (.014, -.006), (.017, .0), (.017, .018), (.0, .018), (-.001, .014), (-.001, .005)]
bow_loft(S, arch, grey_in, 'light')
bow_loft(S, arch, [(.017, -.007), (.019, -.010), (.022, -.007), (.022, .014), (.017, .014)], 'seal')
rings = bow_loft(S, arch, [(.022, -.011), (.034, -.011), (.036, -.008), (.036, .014), (.022, .014)], 'light')
L_ = 0
for i in range(1, len(rings) - 1):           # bolts along the outer flange, as in the photo
    L_ += (rings[i][0] - rings[i - 1][0]).length
    if L_ > .066:
        L_ = 0; rivet(F, (rings[i][0] + rings[i][1]) / 2 + V((0, -.0005, 0)), V((0, -1, 0)), .0036, 'bolt', 8)
L_ = 0
for i in range(1, len(arch) - 1):
    L_ += (arch[i] - arch[i - 1]).length
    if L_ > .1:
        L_ = 0; t = (arch[i + 1] - arch[i - 1]).normalized(); rivet(F, arch[i] + V((-t.z, 0, t.x)) * .0085 + V((0, -.006, 0)), V((0, -1, 0)), .0020)

def arch_at(x_abs):
    """Point of the arch's right half where it crosses |x|."""
    half = arch[len(arch) // 2:]
    for a, b in zip(half, half[1:]):
        if a.x <= x_abs <= b.x: return a.lerp(b, (x_abs - a.x) / max(1e-6, b.x - a.x))
    return half[-1]
mir = lambda p, s: V((p.x * s, p.y, p.z))
BASE = E(.262, -.372, 1.10)      # the bottom of the windscreen: about 18 degrees down from the eye, so the runway shows on the approach
TOP = arch_at(.158) + V((0, .020, .004))
FOOT = E(.522, -.324, .395)      # high enough to clear the round dials at the ends of the strips
half = [p for p in arch[len(arch) // 2:] if p.x >= TOP.x and p.z >= FOOT.z]
nrm = V((0, -.6, .8))
GL = Geo()
for s in (-1, 1):
    a, b = mir(BASE, s), mir(TOP, s)
    side = V((s, 0, 0))
    n = (b - a).cross(side) * (-s); n = n if n.y < 0 else -n
    beam(S, a, b, .024, .028, n, 'light', .004, .010)
    beam(S, a + n.normalized() * .014, b + n.normalized() * .014, .011, .008, n, 'light', .002, .006)
    for k in range(9):
        p = a.lerp(b, .06 + k * .11); w = (b - a).normalized().cross(n).normalized()
        for q in (-1, 1): rivet(F, p + n.normalized() * .014 + w * q * .0088, n, .0019)
    # lower rail of the quarter-light, over the sloping strips
    f = mir(FOOT, s)
    beam(S, a, f, .022, .016, V((0, 0, 1)), 'dark', .004, .012)
    # quarter-light glass: from the post round to the arch, bowed outwards a little
    A_ = [mir(p + V((0, .028, 0)), s) for p in half][::-1]
    N = 10
    rows = []
    for i in range(N + 1):
        t = i / N
        post = a.lerp(b, t)
        q = t * (len(A_) - 1); j = min(int(q), len(A_) - 2); ar = A_[j].lerp(A_[j + 1], q - j)
        if i == 0: ar = f
        rows.append([post.lerp(ar, u / 8) + V((s * .035 * math.sin(math.pi * u / 8) * math.sin(math.pi * min(1, t + .08)), .02 * math.sin(math.pi * u / 8), 0)) for u in range(9)])
    GL.loft(rows, 'white', closed=False, caps=False, flip=s > 0)
hdr = [mir(TOP, -1), mir(TOP, 1)]
GL.loft([[mir(BASE, -1), mir(BASE, 1)], hdr], 'white', closed=False)
beam(S, mir(BASE, -1), mir(BASE, 1), .030, .026, V((0, -1, .5)), 'light', .004, .01)
beam(S, hdr[0], hdr[1], .022, .016, V((0, -.4, -1)), 'light', .004, .01)
# web between the header and the arch
S.loft([[mir(TOP, -1).lerp(mir(TOP, 1), k / 8) for k in range(9)],
        [q for q in [arch_at(.158 * abs(1 - k / 4)) if k >= 4 else mir(arch_at(.158 * (1 - k / 4)), -1) for k in range(9)]]], 'light', closed=False)
# grab lug and pipe on the header, as in the photo
F.tube(catmull([hdr[1] + V((-.02, -.02, -.015)), hdr[1] + V((-.10, -.028, -.022)), hdr[1] + V((-.16, -.02, -.012))], 5), .006, 'steel')

# canopy glass and rear bow
st = [ARCH_D - .02 + (HOOP_D - ARCH_D + .02) * k / 9 for k in range(10)]
GL.loft([bow(d, .040, SILL, 20) for d in st], 'white', closed=False)
hoop = bow(HOOP_D, .062, -.47)
bow_loft(S, hoop, [(0, -.02), (.0, .015), (.004, .02), (.034, .02), (.034, -.02)], 'light')
S.loft([bow(d, .050, -.40, 20) for d in (HOOP_D, -.40, -.56)], 'dark', closed=False)
back = bow(-.56, .05, -1.15, 20)
S.add(back, [list(range(len(back)))], 'dark')
S.box((1.4, .02, 1.6), E(0, -.35, -.59), 'dark', 0)      # closes the tub behind the seat
GL.build('glass_canopy', C_GLASS, kind='glass_canopy', smooth=60)

# sills: a channelled rail from the arch back to the rear bow, and the pressed panels below it
def wall_x(d, y): 
    o = outline(max(-.56, min(d, .85)), .045, -1.15, 40)
    ys = [q[1] for q in o]; xs = [q[0] for q in o]
    return float(np.interp(y, ys, xs))
for s in (-1, 1):
    ds = [.235, .12,      # stops short of the pods, which stand on the sill ahead of it
          0, -.12, -.26, -.40, -.56]
    rail = [E(s * wall_x(d, SILL), SILL, d) for d in ds]
    prof = [(-.052, -.022), (-.052, .000), (-.048, .004), (-.032, .004), (-.030, -.006), (-.020, -.006), (-.018, .006), (-.004, .006), (0, .002), (0, -.022)]
    S.loft([[p + V((s * x, 0, z)) for x, z in prof] for p in rail], 'light', flip=s < 0)
    # side wall, sill to console and on to the floor and nose
    ds2 = [-.56, -.40, -.20, 0, .20, .345, .41, .55, .70, .85, 1.0, 1.2]
    rows = []
    for d in ds2:
        ztop = SILL - .012 if d < .4 else -.318
        xt = L.wall_half(d) if d < .5 else .508 - max(0, d - .70) * .40      # wide enough to show all of the wing panels
        xm = xt + .030 if d < .4 or d > .75 else .574      # clear of the console and of the box on it
        rows.append([E(s * xt, ztop, d), E(s * xm, -.60, d), E(s * xm, -1.15, d)])
    S.loft(rows, 'grey', closed=False, flip=s > 0)
    for d in (-.33, .47):       # frames
        S.box((.016, .022, .24), E(s * .548, -.47, d), 'grey', .003)
    for k in range(14): rivet(F, E(s * (wall_x(-.5 + k * .06, SILL) - .042), SILL + .0045, -.5 + k * .06), V((0, 0, 1)), .003)
# floor, bulkhead
S.box((1.16, 1.80, .02), E(0, -1.155, .32), 'floor', 0)
S.box((1.16, .02, .72), E(0, -.83, 1.21), 'dark', 0)

# ================= coaming, up-front controller box, head-up display =================
ufc, sl, sr, cen = P['ufc'], P['stripL'], P['stripR'], P['centre']
top_edge = [sl.at(-sl.w / 2, .037, -.004), sl.at(sl.w / 2, .037, -.004), ufc.at(-.185, .047, -.010), ufc.at(.185, .047, -.010), sr.at(-sr.w / 2, .037, -.004), sr.at(sr.w / 2, .037, -.004)]
low = [E(*q) for q in top_edge]
hi = [mir(FOOT, -1), mir(FOOT, -1).lerp(mir(BASE, -1), .55), mir(BASE, -1), mir(BASE, 1), mir(FOOT, 1).lerp(mir(BASE, 1), .55), FOOT]
rows = []
for r in range(7):
    t = r / 6; row = []
    for i in range(5):
        for k in range(4 if i < 4 else 5):
            u = k / 4
            p = low[i].lerp(low[i + 1], u).lerp(hi[i].lerp(hi[i + 1], u), t)
            row.append(p + V((0, 0, .012 * math.sin(math.pi * t) - .004 * t)))
    rows.append(row)
S.loft(rows, 'black', closed=False)
# controller box: a deep hooded tray standing out from the panel like the photo's caption box
M = frame(ufc)
S.box((.384, .112, .150), (0, .001, -.0775), 'dark', .004, M)
for su in (-1, 1): S.box((.007, .110, .024), (su * .1855, .001, .008), 'bezel', .002, M)
S.box((.378, .007, .034), (0, .0535, .012), 'bezel', .002, M)
S.box((.378, .006, .016), (0, -.0515, .004), 'bezel', .002, M)
# HUD projector: sunk lens behind the box
HM = Matrix.Translation(E(0, -.305, .895))
S.box((.250, .200, .070), (0, 0, 0), 'black', .008, HM)
S.box((.215, .165, .012), (0, 0, .036), 'bezel', .004, HM)
F.lathe([(.066, .0), (.066, .006), (.060, .008), (.058, .002)], 28, 'bezel', HM @ Matrix.Translation((0, .01, .042)))
F.lathe([(.058, .003), (.030, .010), (0, .012)], 28, 'knob', HM @ Matrix.Translation((0, .01, .042)))
HUD_DOWN = 15.5      # as in src/render/cockpit/headUp.ts
hw = .68 * 1.12 * math.tan(math.radians(11)) + .012
yb, yt = .68 * math.tan(math.radians(-HUD_DOWN)) - .012, .68 * math.tan(math.radians(10.8)) + .012
c1 = Geo(); c1.add([E(-hw, yb, .74), E(hw, yb, .74), E(hw, yt, .80), E(-hw, yt, .80)], [(0, 1, 2, 3)], 'white')
c1.build('glass_combiner', C_GLASS, kind='glass_combiner')
for s in (-1, 1):
    a, b = E(s * (hw + .004), yb - .050, .738), E(s * (hw + .004), yt, .80)
    beam(S, a, b, .006, .012, V((0, -1, 0)), 'bezel', .0015)
    beam(S, E(s * (hw + .006), -.300, .86), E(s * (hw + .005), yb + .075, .755), .006, .016, V((0, 0, 1)), 'bezel', .0015)
    S.box((.012, .030, .030), E(s * (hw + .008), yb - .040, .748), 'bezel', .002)
beam(S, E(-hw - .006, yt + .002, .80), E(hw + .006, yt + .002, .80), .005, .010, V((0, -1, 0)), 'bezel', .0012)
# approach (AOA) indexer beside the glass
AO = Matrix.Translation(E(-hw - .032, -.166, .775)) @ Matrix.Rotation(math.radians(90 - 14), 4, 'X')
F.box((.030, .062, .034), (0, 0, -.017), 'bezel', .003, AO)

# ================= panels: slabs, faces, instrument mounts, displays =================
def face(p, outline_=None, w=.0):
    M = frame(p, 0, 0, w)
    pts = outline_ or [(-p.w / 2, -p.h / 2), (p.w / 2, -p.h / 2), (p.w / 2, p.h / 2), (-p.w / 2, p.h / 2)]
    n0 = len(FACE.f)
    FACE.add([(x, y, 0) for x, y in pts], [list(range(len(pts)))], 'legend', M)
    for k, (x, y) in enumerate(pts): FACE.uv[(n0, k)] = L.uv_at(p, x, y)
def rrect(w, h, r, n=4, dx=0, dy=0):
    out = []
    for cx, cy, a0 in ((w / 2 - r, -h / 2 + r, -90), (w / 2 - r, h / 2 - r, 0), (-w / 2 + r, h / 2 - r, 90), (-w / 2 + r, -h / 2 + r, 180)):
        for k in range(n + 1):
            a = math.radians(a0 + 90 * k / n); out.append((cx + r * math.cos(a) + dx, cy + r * math.sin(a) + dy))
    return out
for p in panels:
    rad = {'stripL': .018, 'stripR': .018, 'podL': .010, 'podR': .010}.get(p.name, .003)
    if p.name in ('conL', 'conR', 'quadrant', 'wallL', 'wallR', 'ufc'): face(p)
    else: face(p, rrect(p.w, p.h, rad))
    T = {'centre': .012, 'wingL': .012, 'wingR': .012, 'stripL': .010, 'stripR': .010, 'boxR': .02, 'podL': .02, 'podR': .02}.get(p.name)
    if T:
        S.plate(rrect(p.w + .006, p.h + .006, rad + .003), T, 'grey', .0025, frame(p, 0, 0, -.0004))
# quarter-turn fasteners in their dished seats
for p in panels:
    for u, v, r, a in p.screws:
        M = frame(p, u, v) @ Matrix.Rotation(math.radians(a), 4, 'Z')
        F.lathe([(r * 1.04, 0), (r * .98, .0007), (r * .55, .0011), (0, .0012)], 14, 'bolt', M)
        F.box((r * 1.7, r * .30, .0002), (0, 0, .00118), 'knob', 0, M)
# strips: a turned-down edge to the coaming, and the wing panels' and centre panel's mounting lugs (photo)
for s, p in ((-1, sl), (1, sr)):
    M = frame(p)
    S.box((p.w + .004, .006, .030), (0, .036, -.017), 'grey', .002, M)
    S.box((p.w + .004, .006, .030), (0, -.036, -.017), 'grey', .002, M)
    # bracket down to the wing panel
    q = P['wingL' if s < 0 else 'wingR']
    beam(S, E(*p.at(-s * -.02, -.03, -.03)), E(*q.at(0, q.h / 2 - .01, -.02)), .20, .008, E(*p.normal), 'dark', .002)
M = frame(cen)
for s in (-1, 1):
    S.plate(rrect(.052, .050, .012), .010, 'grey', .002, M @ Matrix.Translation((s * .262, -.178, -.002)))
    rivet(F, M @ V((s * .262, -.190, -.002)), E(*cen.normal), .0045, 'bolt', 8)
    beam(S, E(*cen.at(s * .318, .16, -.02)), E(*cen.at(s * .318, -.16, -.02)), .035, .010, E(*cen.normal), 'dark', .002)
S.box((.60, .30, .006), (0, 0, -.17), 'dark', 0, M)
CR = Geo()
SCREENS = []
for p in panels:
    for q in p.displays:
        sz, scr = q['size'], q['screen']
        proud = .020 if q['id'] == 'C' else .013
        q['proud'] = proud
        M = frame(p, q['u'], q['v'], 0)
        o, i0, i1 = rrect(sz, sz, .008), rrect(scr + .008, scr + .008, .005), rrect(scr, scr, .004)
        rings = [[(x, y, 0) for x, y in o], [(x, y, proud - .003) for x, y in o], [(x * .985, y * .985, proud) for x, y in o], [(x, y, proud) for x, y in i0], [(x, y, .002) for x, y in i1]]
        F.loft(rings, 'bezel', caps=False, m=M)
        S.plate(rrect(sz + .008, sz + .008, .010), .012, 'dark', .002, M @ Matrix.Translation((0, 0, .002)))
        for cu in (-1, 1):
            for cv in (-1, 1): F.lathe([(.0052, 0), (.005, .006), (.0042, .007), (0, .007)], 12, 'knob', M @ Matrix.Translation((cu * (sz / 2 - .010), cv * (sz / 2 - .010), proud)))
        n = 10; vs = []; fs = []
        for a in range(n + 1):
            for b_ in range(n + 1):
                x, y = (a / n - .5), (b_ / n - .5)
                vs.append((x * scr, y * scr, .0045 + .007 * (1 - 4 * x * x) * (1 - 4 * y * y)))
        for a in range(n):
            for b_ in range(n): fs.append((a * (n + 1) + b_, (a + 1) * (n + 1) + b_, (a + 1) * (n + 1) + b_ + 1, a * (n + 1) + b_ + 1))
        CR.add(vs, fs, 'white', M)
    for q in p.dials:
        M = frame(p, q['u'], q['v'], 0)
        r = q['w'] / 2
        if q['round']:
            if q.get('flange', True):
                k = r + .0075; c = .012
                F.plate([(k - c, -k), (k, -k + c), (k, k - c), (k - c, k), (-k + c, k), (-k, k - c), (-k, -k + c), (-k + c, -k)], .004, 'bezel', .001, M @ Matrix.Translation((0, 0, .005)))
                for a in (45, 135, 225, 315):
                    F.lathe([(.0028, 0), (.0024, .0012), (0, .0012)], 8, 'bolt', M @ Matrix.Translation((math.cos(math.radians(a)) * k * 1.16, math.sin(math.radians(a)) * k * 1.16, .005)))
            else:
                S.lathe([(r + .013, -.02), (r + .013, .004), (r + .010, .006), (r, .006)], 32, 'grey', M)
            F.lathe([(r + .006, .004), (r + .006, .009), (r + .004, .011), (r + .0005, .0105), (r - .001, .0035)], 32, 'bezel', M)
            q['proud'] = .0040
CR.build('glass_crt', C_GLASS, kind='glass_crt', smooth=60)

# ================= consoles, footwells, pedestal =================
for s in (-1, 1):
    p = P['conL' if s < 0 else 'conR']
    x0, x1 = s * .27, s * .575
    S.box((.022, 1.14, .030), E(s * .262, -.612, .06), 'light', .008)                    # rolled inner edge
    S.box((.008, 1.14, .54), E(s * .268, -.88, .06), 'grey', .001)
    S.box((.31, .012, .54), E(s * .42, -.88, .628), 'grey', .001)
    S.box((.012, 1.13, .010), E(s * .567, -.600, .06), 'grey', .002)
    for k in range(9): rivet(F, E(s * .2635, -.66, -.45 + k * .13), V((-s, 0, 0)), .004); rivet(F, E(s * .2635, -.80, -.45 + k * .13), V((-s, 0, 0)), .004)
    S.box((.006, .42, .16), E(s * .2625, -.735, .30), 'grey', .002)                      # stiffening panel
    # leg tunnel: outer wall, sloping foot plate (photo), tread
    S.loft([[E(s * .272, -.62, .62), E(s * .30, -.62, 1.20)], [E(s * .272, -1.15, .62), E(s * .30, -1.15, 1.20)]], 'grey', closed=False, flip=s < 0)
    a, b = E(s * .165, -1.115, .42), E(s * .165, -.955, 1.17)
    beam(S, a, b, .185, .010, V((0, 0, 1)), 'floor', .002)
    S.box((.185, .008, .030), E(s * .165, -1.128, .418), 'light', .002)
    for k in (-1, 1):
        for j in range(4): rivet(F, a.lerp(b, .06 + j * .28) + V((k * .082, 0, .006)), V((0, -.2, 1)), .0045, 'bolt', 8)
    # heel cup hoop
    F.tube([E(s * .165 + .058 * math.cos(t_), -.935 + .010 * math.sin(t_) , 1.02 - .055 * math.sin(t_)) for t_ in np.linspace(math.pi, 0, 12)], .0045, 'steel')
    beam(S, E(s * .30, -.62, .635), E(s * .285, -.62, 1.2), .05, .02, V((0, 0, 1)), 'dark', .003)
# pedestal between the legs, under the panel
S.box((.120, .34, .34), E(0, -.84, 1.03), 'grey', .006)
S.box((.150, .012, .16), E(0, -.715, .855), 'dark', .004)
for s in (-1, 1):
    S.box((.036, .05, .13), E(s * .062, -.73, .835), 'grey', .004)
    F.box((.016, .004, .022), E(s * .062, -.70, .808), 'bezel', .001)
    F.lathe([(.008, 0), (.008, .012), (.006, .014), (0, .014)], 12, 'knob', Matrix.Translation(E(s * .062, -.755, .810)) @ Matrix.Rotation(math.pi / 2, 4, 'X'))
# hoses and cable runs
for s in (-1, 1):
    F.tube(catmull([E(s * .085, -.90, .87), E(s * .10, -.98, .74), E(s * .085, -1.08, .62), E(s * .07, -1.10, .45)], 6), .010, 'cable', 8)
    F.tube(catmull([E(s * .515, -.37, .46), E(s * .508, -.42, .55), E(s * .506, -.47, .64), E(s * .490, -.50, .76)], 6), .009, 'cable', 8)
    F.tube(catmull([E(s * .535, -.375, .30), E(s * .515, -.395, .46), E(s * .508, -.45, .56), E(s * .506, -.50, .65), E(s * .490, -.53, .76)], 6), .006, 'cable', 8)
hose = catmull([E(.30, -.62, -.42), E(.27, -.55, -.36), E(.24, -.60, -.24), E(.215, -.70, -.12)], 12)
F.lathe([(0, 0), (.02, 0), (.02, .03), (0, .03)], 14, 'bezel', Matrix.Translation(E(.30, -.625, -.42)))
for i, q in enumerate(hose[:-1]): F.tube([q, hose[i + 1]], .0155 if i % 2 else .0125, 'rubber', 10, False)
# throttle quadrant box
q = P['quadrant']; M = frame(q)
S.box((.122, .404, .056), (0, 0, -.0285), 'dark', .004, M)
# front box of the right console (photo's grey box) and its left partner under the wing panel
q = P['boxR']
S.loft([[E(x, y, d) for y, d in ((-.602, .440), (-.592, .446), (-.5495, .596), (-.5495, .625), (-.602, .625))] for x in (.279, .558)], 'grey')
# pods on the sills
for s, n in ((-1, 'podL'), (1, 'podR')):
    M = frame(P[n]); o = rrect(.128, .118, .014)
    S.loft([[(x * .7, y * .75, -.085) for x, y in o], [(x, y, -.030) for x, y in o], [(x, y, -.004) for x, y in o], [(x * .97, y * .97, -.0005) for x, y in o]], 'light', m=M)
# arch feet: cast brackets (photo)
for s in (-1, 1):
    b_ = E(s * .528, -.405, .345)
    S.box((.050, .050, .085), b_, 'light', .010)
    F.lathe([(.013, 0), (.013, .004), (.008, .004), (.008, -.004), (0, -.004)], 14, 'bolt', Matrix.Translation(b_ + V((-s * .026, -.004, .014))) @ Matrix.Rotation(-s * math.pi / 2, 4, 'Y'))

# ================= ejection seat (Martin-Baker Mk 8 style) =================
def cushion(g, w, h, t, m, tubes, paint='cushion'):
    """A padded cushion with stitched tubes across it; lies in local xy, thick in z."""
    nx, ny = 12, tubes * 6
    vs = []
    for j in range(ny + 1):
        for i in range(nx + 1):
            x, y = i / nx * 2 - 1, j / ny * 2 - 1
            e = (1 - abs(x) ** 6) ** .5 * (1 - abs(y) ** 10) ** .5 if abs(x) < 1 and abs(y) < 1 else 0
            z = t * (.25 + .60 * e + .15 * e * abs(math.sin(j / 6 * math.pi)) ** .6)
            vs.append((x * w / 2, y * h / 2, z if e > 0 else 0))
    fs = [(j * (nx + 1) + i, j * (nx + 1) + i + 1, (j + 1) * (nx + 1) + i + 1, (j + 1) * (nx + 1) + i) for j in range(ny) for i in range(nx)]
    g.add(vs, fs, paint, m)
S.box((.47, .50, .10), E(0, -.86, .22), 'seat', .008)
cushion(S, .40, .44, .055, Matrix.Translation(E(0, -.81, .235)) @ Matrix.Rotation(math.radians(5), 4, 'X'), 5)
for s in (-1, 1):
    S.box((.022, .50, .150), E(s * .226, -.80, .22), 'seat', .006)
    S.plate(rrect(.115, .10, .012), .004, 'steel', .001, Matrix.Translation(E(s * .135, -.822, .492)) @ Matrix.Rotation(math.radians(62), 4, 'X'))   # bright thigh guards
RB = Matrix.Translation(E(0, -.80, -.035)) @ Matrix.Rotation(math.pi, 4, 'Z') @ Matrix.Rotation(math.radians(90 - 17), 4, 'X')        # back: local y up the seat, z towards the pilot
S.box((.46, .86, .06), (0, .42, -.035), 'seat', .010, RB)
cushion(S, .40, .62, .050, RB @ Matrix.Translation((0, .32, -.005)), 7)
S.box((.36, .27, .20), (0, .92, -.06), 'seat', .020, RB)
cushion(S, .27, .19, .050, RB @ Matrix.Translation((0, .90, .040)), 2)
for s in (-1, 1):
    S.box((.040, 1.12, .05), (s * .255, .56, -.05), 'dark', .006, RB)
    # parachute straps and lap straps
    def ribbon(pts, w, paint, side):
        pts = catmull(pts, 6)
        S.loft([[q - side * w / 2 + V((0, -.0015, -.0015)), q + side * w / 2 + V((0, -.0015, -.0015)), q + side * w / 2, q - side * w / 2] for q in pts], paint)
    f = lambda x, y, z: RB @ V((x, y, z))
    ribbon([f(s * .07, .82, .055), f(s * .09, .66, .058), f(s * .10, .45, .060), f(s * .11, .25, .058), f(s * .14, .09, .060)], .042, 'webbing', V((1, 0, 0)))
F.lathe([(0, 0), (.036, 0), (.036, .012), (.030, .018), (.012, .018), (.012, .022), (0, .022)], 20, 'steel', Matrix.Translation(E(0, -.572, .146)) @ Matrix.Rotation(math.radians(-62), 4, 'X'))
for s in (-1, 1): S.box((.030, .10, .055), (s * .20, .10, .02), 'seat', .006, RB)

# ================= controls: one object each, origin at the pivot =================
def stripes_bar(g, length, r, m, n=9, seg=12):
    """A round bar along local x painted in yellow and black rings."""
    R = m @ Matrix.Rotation(math.pi / 2, 4, 'Y')
    prof = [(0, -length / 2), (r, -length / 2)]
    for k in range(n): prof.append((r, -length / 2 + length * (k + 1) / n, None, 'yellow' if k % 2 == 0 else 'knob'))
    prof.append((0, length / 2, None, 'knob'))
    g.lathe(prof, seg, 'knob', R)

def legend_top(g, p, u, v, w, h, z):
    n0 = len(g.f)
    g.add([(-w / 2, -h / 2, z), (w / 2, -h / 2, z), (w / 2, h / 2, z), (-w / 2, h / 2, z)], [(0, 1, 2, 3)], 'legend')
    for k, (a, b) in enumerate(((-1, -1), (1, -1), (1, 1), (-1, 1))): g.uv[(n0, k)] = L.uv_at(p, u + a * w / 2, v + b * h / 2)

for c in controls:
    p, u, v, k = P[c['panel']], c['u'], c['v'], c['kind']
    M = frame(p, u, v)
    g = Geo()
    if k == 'toggle':
        F.lathe([(.0066, 0), (.0066, .0024), (.0052, .0024), (.0048, .0062), (.0030, .0062)], 6, 'bolt', M)
        g.lathe([(.0018, 0), (.0021, .012), (.0032, .019), (.0032, .022), (.0018, .0238), (0, .0240)], 10, 'steel')
        c['pivotOut'] = .005; M = frame(p, u, v, .005)
        ob = g.build('ctl_' + c['id'], C_CTL, kind='parts')
        n = len(c['states']); pos = c.get('pos', -1)
        ob.matrix_world = M @ Matrix.Rotation(-pos * .42, 4, 'X')
        ob.data.materials  # keep
        c['axis'], c['travel'] = 'x', .42
        if c.get('guard'):
            G = Geo(); pc = 'red'
            for s in (-1, 1): G.box((.0016, .032, .017), (s * .0088, -.016, .0085), pc, .0004)
            G.box((.0192, .032, .0016), (0, -.016, .0172), pc, .0004); G.box((.0192, .0016, .013), (0, -.0322, .0105), pc, .0004)
            if c['guard'] == 'stripe':
                for j in range(3): G.box((.0195, .005, .0004), (0, -.007 - j * .010, .0182), 'yellow', 0)
            gm = frame(p, u, v + .016, .001)
            gb = G.build('grd_' + c['id'], C_CTL); gb.matrix_world = gm
            gb['closed_rad'], gb['open_rad'] = 0.0, 1.75
        ob['control'] = c['label']; continue
    if k == 'knob':
        r, h = c['r'], c['h']
        g.lathe([(r * 1.22, 0), (r * 1.22, h * .16), (r * 1.12, h * .22), (r, h * .26, 'f'), (r * .94, h * .90, 'f'), (r * .84, h), (0, h)], 28, 'knob', flutes=1, depth=r * .09)
        g.box((r * .16, r * 1.0, .0008), (0, r * .42, h + .0003), 'white', 0)
        M = M @ Matrix.Rotation(-math.radians(c.get('angle', 0)), 4, 'Z'); c['axis'] = 'z'
    elif k in ('push',):
        w, h, d = c['w'], c['h'], c['depth']
        g.box((w, h, d), (0, 0, d / 2), 'bezel', .0007); legend_top(g, p, u, v, w - .0016, h - .0016, d + .0001); c['axis'] = 'press'
    elif k == 'osb':
        F.box((.0150, .0115, .003), (0, 0, p.displays[0] and next(q['proud'] for q in p.displays if q['id'] == c['display']) + .0005), 'knob', .0005, M)
        pr = next(q['proud'] for q in p.displays if q['id'] == c['display'])
        M = frame(p, u, v, pr); c['pivotOut'] = pr
        g.box((.0118, .0088, .006), (0, 0, .003), 'dark', .0012); c['axis'] = 'press'
    elif k == 'round_push':
        r = c['r']
        if c['collar']:
            F.lathe([(r * 1.5, 0), (r * 1.5, .004), (r * 1.38, .0055), (r * 1.12, .0055), (r * 1.08, .002)], 24, 'yellow', M)
        else: F.lathe([(r * 1.35, 0), (r * 1.35, .003), (r * 1.05, .003)], 18, 'bolt', M)
        g.lathe([(r, 0), (r, .008), (r * .86, .0098), (r * .5, .0088), (0, .0084)], 24, {'red': 'red', 'black': 'knob'}[c['col']]); c['axis'] = 'press'
    elif k in ('lever_wheel', 'lever_flap'):
        g.lathe([(.0045, -.03), (.0045, .052), (0, .052)], 12, 'steel')
        if k == 'lever_wheel':
            R = Matrix.Translation((0, 0, .064)) @ Matrix.Rotation(math.pi / 2, 4, 'Y')
            g.lathe([(0, -.007), (.010, -.007), (.010, -.0085), (.015, -.0085), (.0185, -.006), (.0195, 0), (.0185, .006), (.015, .0085), (.010, .0085), (.010, .007)], 24, 'rubber', R)
            g.lathe([(0, -.0074), (.0112, -.0074), (.0112, .0074), (0, .0074)], 20, 'white', R)
        else:
            g.box((.036, .015, .024), (0, 0, .062), 'knob', .004); g.box((.030, .0154, .003), (0, 0, .064), 'white', .0005)
        M = M @ Matrix.Rotation(.5, 4, 'X'); c['axis'], c['travel'] = 'x', .5
    elif k == 'pull':
        for s in (-1, 1): F.lathe([(.007, 0), (.006, .012), (0, .012)], 10, 'bolt', M @ Matrix.Translation((s * c['w'] * .32, 0, 0)))
        stripes_bar(g, c['w'], .0085, Matrix.Translation((0, 0, .020)), 7)
        for s in (-1, 1): g.lathe([(.0035, .004), (.0035, .016)], 8, 'steel', Matrix.Translation((s * c['w'] * .32, 0, 0)))
        c['axis'] = 'pull'
    elif k == 'bar_handle':
        M = M @ Matrix.Translation((0, 0, .016)) @ Matrix.Rotation(math.pi / 2, 4, 'Z')
        stripes_bar(g, c['length'], .0115, Matrix.Identity(4), 13, 14)
        for s in (-1, 1): F.box((.030, .020, .030), (0, s * (c['length'] / 2 + .012), .010), 'light', .004, frame(p, u, v))
        c['axis'] = 'pull'
    elif k == 'handwheel':
        r = c['r']
        F.lathe([(r * .55, 0), (r * .5, .010), (r * .2, .012)], 20, 'bolt', M)
        prof = [(r * .80, .016), (r * .88, .012), (r, .014, 'f'), (r, .024, 'f'), (r * .88, .027), (r * .80, .022), (r * .30, .020), (r * .26, .027), (0, .027)]
        g.lathe(prof, 32, 'knob', flutes=1, depth=r * .07); g.box((r * .10, r * .5, .001), (0, r * .55, .0235), 'white', 0); c['axis'] = 'z'
    elif k == 'breaker':
        F.lathe([(.0070, 0), (.0070, .002), (.0045, .002)], 12, 'bolt', M)
        g.lathe([(.0042, 0), (.0042, .008), (.0034, .0088), (0, .0088)], 10, 'knob'); c['axis'] = 'press'
    elif k in ('lamp_push', 'pad'):
        c['axis'] = 'press'; continue      # the lit window itself is drawn by the game
    if k in ('knob',) and 'pivotOut' not in c: c['pivotOut'] = 0
    ob = g.build('ctl_' + c['id'], C_CTL); ob.matrix_world = M; ob['control'] = c['label']

# ---- throttles: two bright levers with ribbed barrel grips (photo), with F-15E style thumb switches ----
qd = P['quadrant']
for s, n in ((-1, 'l'), (1, 'r')):
    piv = E(qd.c[0] + s * .020, -.70, qd.c[2] - .020)
    g = Geo()
    g.loft([[(s * o - .004, -.007, z), (s * o + .004, -.007, z), (s * o + .004, .007, z), (s * o - .004, .007, z)] for o, z in ((0, .09), (0, .175), (.006, .200), (.006, .235))], 'steel')
    R = Matrix.Translation((s * .004, 0, .250)) @ Matrix.Rotation(math.pi / 2, 4, 'Y')
    prof = [(0, -.020), (.019, -.020), (.0215, -.017)]      # short enough to stay clear of the wall and of the other lever
    for j in range(4): z = -.0145 + j * .0075; prof += [(.0225, z), (.0225, z + .0045), (.0205, z + .0055)]
    prof += [(.0225, .0165), (.019, .0195), (0, .0195)]
    g.lathe(prof, 22, 'rubber', R)
    g.box((.012, .010, .006), (s * .004, -.0225, .254), 'bolt', .001)
    if s > 0:
        g.lathe([(.006, 0), (.006, .006), (.0045, .008), (0, .008)], 12, 'bezel', Matrix.Translation((.012, -.018, .262)) @ Matrix.Rotation(math.radians(60), 4, 'X'))
        g.box((.010, .014, .005), (.004, .010, .273), 'red', .001)
        g.box((.004, .016, .022), (.0255, 0, .250), 'steel', .001)
    ob = g.build('mv_throttle_' + n, C_CTL); ob.matrix_world = Matrix.Translation(piv)

# ---- stick: a leather-textured pistol grip on a jointed column (photo), head switches for HOTAS ----
piv = E(0, -1.12, .585)
g = Geo()
g.lathe([(.075, 0), (.072, .015), (.060, .025), (.062, .035), (.050, .045), (.052, .055), (.040, .065), (.041, .075), (.026, .088), (0, .088)], 20, 'rubber')
g.tube([(0, 0, .06), (0, -.010, .16), (0, -.030, .27), (0, -.040, .345)], .0145, 'steel', 14)
g.lathe([(.024, 0), (.027, .010), (.027, .032), (.022, .040), (0, .040)], 16, 'bolt', Matrix.Translation((0, -.022, .222)) @ Matrix.Rotation(.15, 4, 'X'))
g.lathe([(.019, 0), (.022, .006), (.022, .02), (0, .02)], 16, 'bezel', Matrix.Translation((0, -.038, .335)) @ Matrix.Rotation(.08, 4, 'X'))
GR = Matrix.Translation((0, -.040, .350)) @ Matrix.Rotation(math.radians(14), 4, 'X')
rings = []
for j in range(29):
    t = j / 28; z = t * .118
    a = .0185 + .004 * math.sin(math.pi * t) + (.004 * (t - .75) / .25 if t > .75 else 0)
    b = .0245 + .003 * math.sin(math.pi * t) + (.006 * (t - .75) / .25 if t > .75 else 0)
    fr = -.0022 * abs(math.sin(t * math.pi * 4)) if .08 < t < .82 else 0
    ring = []
    for i in range(18):
        an = 2 * math.pi * i / 18; cy = math.sin(an)
        ring.append((a * math.cos(an), (b + (fr if cy > .2 else 0)) * cy + .004 * math.sin(t * 3), z))
    rings.append(ring)
g.loft(rings, 'rubber', m=GR)
g.box((.056, .062, .036), (0, .002, .134), 'bezel', .009, GR); g.box((.050, .030, .024), (0, -.022, .128), 'bezel', .008, GR)
g.box((.046, .016, .008), (0, .012, -.002), 'bezel', .003, GR)
g.build('mv_stick', C_CTL).matrix_world = Matrix.Translation(piv)
stick = bpy.data.objects['mv_stick']
def stick_ctl(id, label, build, m):
    g = Geo(); build(g); ob = g.build('ctl_' + id, C_CTL); ob.parent = stick; ob.matrix_parent_inverse = Matrix.Identity(4); ob.matrix_local = GR @ m; ob['control'] = label
    controls.append(dict(id=id, kind='stick', panel=None, label=label, action=None, states=['PRESS'], parent='mv_stick', axis='press'))
rx = lambda a: Matrix.Rotation(math.radians(a), 4, 'X')
stick_ctl('stick_trim', 'Pitch and roll trim', lambda g: g.lathe([(.0045, 0), (.0045, .005), (.0085, .006), (.009, .009), (.006, .011), (0, .010)], 12, 'knob'), Matrix.Translation((.006, -.006, .151)) @ rx(12))
stick_ctl('stick_release', 'Weapon release', lambda g: g.lathe([(.0062, 0), (.0062, .005), (.005, .0065), (0, .0062)], 14, 'red'), Matrix.Translation((-.017, -.004, .151)) @ rx(12))
stick_ctl('stick_tdc', 'Display cursor', lambda g: g.lathe([(.007, 0), (.007, .004), (.004, .006), (0, .006)], 12, 'bolt'), Matrix.Translation((.013, -.038, .138)) @ rx(80))
stick_ctl('stick_ap_cut', 'Autopilot cut-out', lambda g: g.box((.010, .006, .016), (0, 0, 0), 'yellow', .0015), Matrix.Translation((0, -.0285, .040)))
stick_ctl('stick_trigger', 'Trigger', lambda g: g.box((.010, .009, .026), (0, .002, -.012), 'steel', .003), Matrix.Translation((0, .030, .118)) @ rx(-14))
g = Geo()          # wheel-brake lever on the front of the grip, as in the photo
g.tube([(0, .036, .110), (0, .045, .075), (0, .046, .030)], .0032, 'steel', 8); 
ob = g.build('ctl_stick_brake', C_CTL); ob.parent = stick; ob.matrix_parent_inverse = Matrix.Identity(4); ob.matrix_local = GR
controls.append(dict(id='stick_brake', kind='stick', panel=None, label='Wheel brake lever', action=None, states=['OFF', 'ON'], parent='mv_stick', axis='x'))

# ---- pedals ----
for s, n in ((-1, 'l'), (1, 'r')):
    g = Geo()
    g.tube([(0, .06, .10), (0, .03, .0), (0, .0, -.085)], .010, 'steel', 10)
    PM_ = Matrix.Translation((0, -.012, -.105)) @ rx(66)
    g.box((.105, .150, .010), (0, 0, 0), 'floor', .003, PM_)
    for j in range(5): g.box((.095, .006, .005), (0, -.055 + j * .0275, .006), 'steel', .001, PM_)
    for q in (-1, 1): g.box((.005, .15, .030), (q * .054, 0, .012), 'floor', .0015, PM_)
    ob = g.build('mv_pedal_' + n, C_CTL); ob.matrix_world = Matrix.Translation(E(s * .165, -.775, 1.045))

# ---- the pilot ----
pilot_legs.build(Geo, C_CTL, C_SHELL, catmull)
wrists = pilot_arms.build(Geo, C_CTL, catmull, Matrix.Translation(E(0, -1.12, .585)) @ GR, E(0, -1.12, .585), E(qd.c[0], -.70, qd.c[2] - .020))

# ---- standby compass, hung from the right windscreen post (photo) ----
CS = .78
cp = mir(BASE, 1).lerp(TOP, .70) + V((-.030, -.035, -.045))
CPM = Matrix.Translation(cp) @ Matrix.Scale(CS, 4)
F.tube([mir(BASE, 1).lerp(TOP, .72), cp + V((.005, .0, .028))], .007, 'steel', 8)
F.lathe([(0, .030), (.018, .030), (.024, .022), (.024, .014)], 18, 'bezel', CPM)
F.lathe([(.024, -.014), (.024, -.020), (.016, -.032), (0, -.034)], 18, 'bezel', CPM)
for a in (40, 140, 270): F.box((.004, .003, .034), (.0235 * math.cos(math.radians(a)), .0235 * math.sin(math.radians(a)), 0), 'bezel', 0, CPM)
g = Geo(); g.lathe([(0, -.011), (.019, -.011), (.019, .011), (0, .011)], 24, 'knob')
for k in range(24):
    a = 2 * math.pi * k / 24; h = .008 if k % 6 == 0 else .005 if k % 2 == 0 else .003
    g.box((.0010, .0006, h), (0, .0193, -.010 + h / 2), 'white', 0, Matrix.Rotation(a, 4, 'Z'))
ob = g.build('mv_compass', C_CTL); ob.matrix_world = CPM

# ================= finish =================
FACE.build('panels', C_SHELL, kind='panels')
fit = F.build('fittings', C_SHELL)
shell_mat = bpy.data.materials.new('shell'); shell_mat.use_nodes = True; MATS['shell'] = shell_mat
nt = shell_mat.node_tree; N_ = nt.nodes; LK = nt.links.new
bsdf = N_['Principled BSDF']
def node(t, **kw):
    n = N_.new(t)
    for k, v in kw.items(): setattr(n, k, v)
    return n
def math_(op, a, b=None, clamp=False):
    n = node('ShaderNodeMath', operation=op, use_clamp=clamp)
    for i, q in enumerate((a, b)):
        if q is None: continue
        if isinstance(q, (int, float)): n.inputs[i].default_value = q
        else: LK(q, n.inputs[i])
    return n.outputs[0]
def mix(f, a, b, typ='MIX'):
    n = node('ShaderNodeMix', data_type='RGBA', blend_type=typ)
    for s, q in zip((n.inputs[0], n.inputs[6], n.inputs[7]), (f, a, b)):
        if isinstance(q, (int, float)): s.default_value = q
        elif isinstance(q, tuple): s.default_value = (*q, 1)
        else: LK(q, s)
    return n.outputs[2]
def noise(scale, detail=4, rough=.6):
    n = node('ShaderNodeTexNoise'); n.inputs['Scale'].default_value = scale; n.inputs['Detail'].default_value = detail; n.inputs['Roughness'].default_value = rough
    LK(geo.outputs['Position'], n.inputs['Vector']); return n.outputs[0]
geo = node('ShaderNodeNewGeometry')
vc = node('ShaderNodeVertexColor', layer_name='Col'); pv = node('ShaderNodeAttribute', attribute_name='Prop')
sepp = node('ShaderNodeSeparateColor'); LK(pv.outputs['Color'], sepp.inputs[0])
rough0, metal0, wear0 = sepp.outputs[0], sepp.outputs[1], sepp.outputs[2]
bev = node('ShaderNodeBevel', samples=6); bev.inputs['Radius'].default_value = .003
dp = node('ShaderNodeVectorMath', operation='DOT_PRODUCT'); LK(bev.outputs[0], dp.inputs[0]); LK(geo.outputs['Normal'], dp.inputs[1])
edge = math_('MULTIPLY', math_('SUBTRACT', 1, dp.outputs['Value']), 9, True)
ao = node('ShaderNodeAmbientOcclusion', samples=6); ao.inputs['Distance'].default_value = .16
occ = ao.outputs['AO']
big, fine, chips = noise(7), noise(160, 3), noise(48, 6, .72)
wearm = math_('MULTIPLY', math_('MULTIPLY', edge, math_('GREATER_THAN', chips, .585)), wear0, True)
wearm = math_('MULTIPLY', wearm, 1.4, True)
spots = math_('MULTIPLY', math_('GREATER_THAN', chips, .755), wear0, True)
bare = math_('MAXIMUM', wearm, math_('MULTIPLY', spots, .7))
base = mix(1.0, vc.outputs[0], mix(big, (.86, .86, .84), (1.12, 1.12, 1.11)), 'MULTIPLY')
base = mix(math_('MULTIPLY', fine, .10), base, (.5, .5, .48))
base = mix(bare, base, (.48, .49, .49))
grime = math_('MULTIPLY', math_('MULTIPLY', math_('POWER', math_('SUBTRACT', 1, occ), 1.2), .62), math_('ADD', .45, big), True)
base = mix(grime, base, (.050, .043, .034))
sepn = node('ShaderNodeSeparateXYZ'); LK(geo.outputs['Normal'], sepn.inputs[0])
dust = math_('MULTIPLY', math_('MULTIPLY', math_('SUBTRACT', sepn.outputs[2], .55), .30, True), noise(22, 5), True)
base = mix(dust, base, (.34, .31, .26))
edgeline = math_('MULTIPLY', math_('MULTIPLY', edge, wear0), .16, True)      # paint thinned and polished along edges
base = mix(edgeline, base, (.42, .42, .41))
aob = math_('ADD', math_('MULTIPLY', occ, .22), .78)       # the light itself is baked below
comb = node('ShaderNodeCombineColor'); [LK(aob, comb.inputs[i]) for i in range(3)]
albedo = mix(1.0, base, comb.outputs[0], 'MULTIPLY')
roughf = math_('ADD', math_('ADD', math_('ADD', rough0, math_('MULTIPLY', math_('SUBTRACT', noise(30, 5, .7), .5), .34)), math_('MULTIPLY', bare, -.20)), math_('MULTIPLY', dust, .8), True)
metalf = math_('MAXIMUM', metal0, math_('MULTIPLY', bare, .75))
orm = node('ShaderNodeCombineColor'); LK(occ, orm.inputs[0]); LK(roughf, orm.inputs[1]); LK(metalf, orm.inputs[2])
bump = node('ShaderNodeBump'); bump.inputs['Strength'].default_value = .16; bump.inputs['Distance'].default_value = .0012
LK(fine, bump.inputs['Height']); LK(bev.outputs[0], bump.inputs['Normal'])
LK(albedo, bsdf.inputs['Base Color']); LK(roughf, bsdf.inputs['Roughness']); LK(metalf, bsdf.inputs['Metallic']); LK(bump.outputs[0], bsdf.inputs['Normal'])
shell = S.build('shell', C_SHELL, kind='shell', smooth=35)
man = L.manifest()
man['wrists'] = {k: [round(v.x, 4), round(v.z, 4), round(-v.y, 4)] for k, v in wrists.items()}
ao_ = L.Panel('aoaIndexer', .030, .062, (-hw - .032, -.166, .775), (1, 0, 0), (0, math.cos(math.radians(14)), math.sin(math.radians(14))))
ao_.dials.append(dict(name='aoaidx', u=0, v=0, w=.024, h=.048, round=False, glow=True))
man['panels']['aoaIndexer'] = L.manifest()['panels']['aoaIndexer']
# What hides the world: flat pieces a little smaller than the solid parts, drawn before the world so that nothing behind them is shaded.
mask = []
def quad(a, b, c, d): mask.append([[round(q.x, 4), round(q.z, 4), round(-q.y, 4)] for q in (a, b, c, d)])
IN = .010
for p in panels:
    if p.name in ('podL', 'podR', 'quadrant', 'wallL', 'wallR'): continue
    u, v = p.w / 2 - IN, p.h / 2 - IN
    quad(*[E(*p.at(x, y, -.002)) for x, y in ((-u, -v), (u, -v), (u, v), (-u, v))])
for s in (-1, 1):
    ds = [-.50, -.20, .20, .34, .42, .70, 1.0, 1.18]
    for a, b in zip(ds, ds[1:]):
        wx = lambda d: (L.wall_half(d) if d < .4 else .508 - max(0, d - .70) * .40) + .004
        quad(*[E(s * x, y, d) for x, y, d in ((wx(a), -.395, a), (wx(b), -.395, b), (wx(b) + .03, -1.12, b), (wx(a) + .03, -1.12, a))])
quad(E(-.56, -1.14, -.50), E(.56, -1.14, -.50), E(.56, -1.14, 1.18), E(-.56, -1.14, 1.18))
quad(E(-.33, -1.14, 1.19), E(.33, -1.14, 1.19), E(.33, -.50, 1.19), E(-.33, -.50, 1.19))
def out_(i):
    t = (arch[min(i + 1, len(arch) - 1)] - arch[max(0, i - 1)]).normalized(); return V((-t.z, 0, t.x))
for i in range(len(arch) - 1):          # the windscreen arch, from its inner lip to the outer flange
    quad(arch[i] + out_(i) * .003, arch[i + 1] + out_(i + 1) * .003, arch[i + 1] + out_(i + 1) * .033, arch[i] + out_(i) * .033)
man['mask'] = mask
json.dump(man, open(f'{A.out}/gr4-cockpit.json', 'w'), indent=0)

def tris(o): return sum(len(p.vertices) - 2 for p in o.data.polygons)
allobs = [o for o in bpy.data.objects if o.type == 'MESH']
print('wall', [(d, round(wall_x(d, SILL), 3), round(L.wall_half(d), 3)) for d in (-.5, -.3, 0, .2, .4, .6)])
print('shell', tris(shell), 'fittings', tris(fit), 'controls', sum(tris(o) for o in C_CTL.objects), 'objects', len(allobs), 'total', sum(map(tris, allobs)))

def shrink_hidden(ob):
    """Give parts the pilot can never see (backs of boxes, under the floor) a small share of the paint picture, then pack again."""
    from mathutils.bvhtree import BVHTree
    me = ob.data
    vs = [v.co.copy() for v in me.vertices]
    bvh = BVHTree.FromPolygons(vs, [tuple(p.vertices) for p in me.polygons])
    eyes = [E(*e) for e in ((0, 0, 0), (.07, .02, 0), (-.07, .02, 0), (0, -.05, .05), (0, .06, -.04), (.09, 0, .12), (-.09, 0, .12), (0, .03, .25))]
    seen = np.zeros(len(me.polygons), bool)
    for p in me.polygons:
        c = p.center; pts = [c] + [c.lerp(vs[i], .85) for i in p.vertices]
        for e in eyes:
            if seen[p.index]: break
            if (e - c).dot(p.normal) <= 0: continue
            for q in pts:
                d = q - e
                hit = bvh.ray_cast(e, d.normalized(), d.length - .0015)
                if hit[0] is None: seen[p.index] = True; break
    uv = np.zeros(len(me.loops) * 2, np.float32); uvl = me.uv_layers.active; uvl.uv.foreach_get('vector', uv); uv = uv.reshape(-1, 2)
    par = list(range(len(me.polygons)))
    def find(a):
        while par[a] != a: par[a] = par[par[a]]; a = par[a]
        return a
    first = {}
    for p in me.polygons:
        for li in p.loop_indices:
            k = (me.loops[li].vertex_index, round(float(uv[li, 0]), 5), round(float(uv[li, 1]), 5))
            if k in first: par[find(p.index)] = find(first[k])
            else: first[k] = p.index
    isl = {}
    for p in me.polygons: isl.setdefault(find(p.index), []).append(p.index)
    n = 0
    for ps in isl.values():
        if any(seen[i] for i in ps): continue
        n += 1; li = [l for i in ps for l in me.polygons[i].loop_indices]
        c = uv[li].mean(0); uv[li] = c + (uv[li] - c) * .12
    uvl.uv.foreach_set('vector', uv.ravel())
    print('paint picture: visible faces', int(seen.sum()), 'of', len(seen), '; hidden islands', n, 'of', len(isl))
    bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_all(action='SELECT'); bpy.ops.uv.select_all(action='SELECT')
    bpy.ops.uv.pack_islands(rotate=True, scale=True, margin=.0010, shape_method='CONCAVE')
    bpy.ops.object.mode_set(mode='OBJECT')


if A.bake:
    t0 = time.time()
    sc.render.engine = 'CYCLES'; sc.cycles.device = 'CPU'; sc.cycles.samples = A.samples; sc.cycles.use_denoising = False
    for o in bpy.data.objects: o.select_set(False)
    shell.select_set(True); bpy.context.view_layer.objects.active = shell
    bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(angle_limit=math.radians(60), island_margin=.0012, area_weight=0, correct_aspect=True, scale_to_bounds=False)
    bpy.ops.object.mode_set(mode='OBJECT')
    shrink_hidden(shell)
    for o in C_GLASS.objects: o.hide_render = True
    out = N_['Material Output']; em = node('ShaderNodeEmission')
    imgs = {}
    def bake(key, sock, size, kind, samples):
        im = bpy.data.images.new('shell_' + key, size, size, alpha=False, is_data=key != 'color'); imgs[key] = im
        tn = node('ShaderNodeTexImage'); tn.image = im
        for x in N_: x.select = False
        tn.select = True; N_.active = tn
        sc.cycles.samples = samples
        if kind == 'EMIT': LK(sock, em.inputs[0]); LK(em.outputs[0], out.inputs[0])
        else: LK(bsdf.outputs[0], out.inputs[0])
        bpy.ops.object.bake(type=kind, margin=6, use_clear=True)
        im.filepath_raw = f'{A.out}/shell_{key}.png'; im.file_format = 'PNG'; im.save()
        print('baked', key, size, round(time.time() - t0), 's', flush=True)
    bake('color', albedo, A.bake, 'EMIT', A.samples)
    bake('orm', orm.outputs[0], A.bake // 2, 'EMIT', A.samples)
    bake('normal', None, A.bake // 2, 'NORMAL', 8)
    fin = bpy.data.materials.new('shell_baked'); fin.use_nodes = True; nt2 = fin.node_tree; b2 = nt2.nodes['Principled BSDF']
    def tex(key, data):
        n = nt2.nodes.new('ShaderNodeTexImage'); n.image = imgs[key]
        if data: n.image.colorspace_settings.name = 'Non-Color'
        return n
    nt2.links.new(tex('color', False).outputs[0], b2.inputs['Base Color'])
    sp = nt2.nodes.new('ShaderNodeSeparateColor'); nt2.links.new(tex('orm', True).outputs[0], sp.inputs[0])
    nt2.links.new(sp.outputs[1], b2.inputs['Roughness']); nt2.links.new(sp.outputs[2], b2.inputs['Metallic'])
    nm = nt2.nodes.new('ShaderNodeNormalMap'); nt2.links.new(tex('normal', True).outputs[0], nm.inputs['Color']); nt2.links.new(nm.outputs[0], b2.inputs['Normal'])
    shell.data.materials[0] = fin
    for o in C_GLASS.objects: o.hide_render = False

def round_edges():
    """Shade the chamfers as rounded edges: big faces keep their own direction, the narrow ones between them blend."""
    obs = [o for o in bpy.data.objects if o.type == 'MESH' and o is not shell and o.name != 'panels' and o not in list(C_GLASS.objects)]
    for o in obs:
        m = o.modifiers.new('round', 'WEIGHTED_NORMAL'); m.keep_sharp = True; m.weight = 100
    dg = bpy.context.evaluated_depsgraph_get(); done = {}
    for o in obs: done[o] = bpy.data.meshes.new_from_object(o.evaluated_get(dg), depsgraph=dg)
    for o, me in done.items(): o.modifiers.clear(); o.data = me
round_edges()


def bake_light(size, samples):
    """How much of the sky's light reaches each place, with what bounces off the cockpit round it (1 = open sky). It goes into the red of the
    shell's and panels' surface pictures and into the attribute _AO of everything else; the game multiplies its sky light by it."""
    t0 = time.time()
    sc.render.engine = 'CYCLES'; sc.cycles.device = 'CPU'; sc.cycles.use_denoising = False; sc.cycles.max_bounces = 5; sc.cycles.diffuse_bounces = 4
    w = bpy.data.worlds.new('dome'); sc.world = w; w.use_nodes = True; n = w.node_tree
    tc, se, mr = n.nodes.new('ShaderNodeTexCoord'), n.nodes.new('ShaderNodeSeparateXYZ'), n.nodes.new('ShaderNodeMapRange')
    n.links.new(tc.outputs['Generated'], se.inputs[0]); n.links.new(se.outputs[2], mr.inputs[0])
    mr.inputs['From Min'].default_value, mr.inputs['From Max'].default_value, mr.inputs['To Min'].default_value, mr.inputs['To Max'].default_value = -.05, .05, .40, 1.0
    n.links.new(mr.outputs[0], n.nodes['Background'].inputs[1]); n.nodes['Background'].inputs[0].default_value = (1, 1, 1, 1)
    def matt(name, im=None):
        m = bpy.data.materials.new(name); m.use_nodes = True; q = m.node_tree; b = q.nodes['Principled BSDF']; b.inputs['Roughness'].default_value = 1; b.inputs['Specular IOR Level'].default_value = 0
        if im: c = q.nodes.new('ShaderNodeTexImage'); c.image = im
        else: c = q.nodes.new('ShaderNodeVertexColor'); c.layer_name = 'Col'
        q.links.new(c.outputs[0], b.inputs['Base Color']); return m
    face = bpy.data.objects['panels']
    parts = [o for o in bpy.data.objects if o.type == 'MESH' and o not in (shell, face) and o not in list(C_GLASS.objects)]
    keep = {o: (o.hide_render, [m for m in o.data.materials]) for o in bpy.data.objects if o.type == 'MESH'}
    for o in list(C_GLASS.objects) + parts: o.hide_render = True
    pushes = {'ctl_' + c['id'] for c in controls if c['kind'] == 'push'}
    def stand_in(obs, name):
        v, f, c = [], [], []
        for o in obs:
            k = len(v); mw = o.matrix_world; v += [mw @ q.co for q in o.data.vertices]
            f += [[k + i for i in q.vertices] for q in o.data.polygons]
            a = np.zeros(len(o.data.loops) * 4, np.float32); o.data.color_attributes['Col'].data.foreach_get('color', a); c.append(a)
        me = bpy.data.meshes.new(name); me.from_pydata(v, [], f)
        me.color_attributes.new('Col', 'FLOAT_COLOR', 'CORNER').data.foreach_set('color', np.concatenate(c))
        me.color_attributes.new('Light', 'FLOAT_COLOR', 'CORNER')
        me.materials.append(matt(name)); ob = bpy.data.objects.new(name, me); sc.collection.objects.link(ob); return ob
    btn, rest = [o for o in parts if o.name in pushes], [o for o in parts if o.name not in pushes]
    A1, A2 = stand_in(rest, 'light_rest'), stand_in(btn, 'light_push')
    def go(ob, im=None):
        for o in bpy.data.objects: o.select_set(False)
        ob.select_set(True); bpy.context.view_layer.objects.active = ob
        if im:
            q = ob.data.materials[0].node_tree; t = q.nodes.new('ShaderNodeTexImage'); t.image = im
            for x in q.nodes: x.select = False
            t.select = True; q.nodes.active = t
        else: ob.data.color_attributes.active_color = ob.data.color_attributes['Light']
        bpy.ops.object.bake(type='DIFFUSE', pass_filter={'DIRECT', 'INDIRECT'}, margin=8, use_clear=bool(im), target='IMAGE_TEXTURES' if im else 'VERTEX_COLORS')
        print('light on', ob.name, round(time.time() - t0), 's', flush=True)
    shell.data.materials[0] = matt('light_shell', bpy.data.images['shell_color'])
    face.data.materials[0] = matt('light_face', ti.image)
    sc.cycles.samples = samples * 2
    for ob, obs in ((A1, rest), (A2, btn)):
        go(ob); a = np.zeros(len(ob.data.loops) * 4, np.float32); ob.data.color_attributes['Light'].data.foreach_get('color', a); a = a.reshape(-1, 4)[:, :3].mean(1); k = 0
        for o in obs:
            n_ = len(o.data.loops)
            if o.name.startswith(('mv_thigh', 'mv_shin', 'mv_boot', 'mv_uarm', 'mv_farm', 'mv_hand', 'pilot')):      # cloth: one value a point, evened out with its neighbours, so no facets show
                a[k:k + n_] = pilot_legs.even(o.data, a[k:k + n_])
            at = o.data.attributes.new('_AO', 'FLOAT', 'CORNER'); at.data.foreach_set('value', np.clip(a[k:k + n_], 0, 1)); k += n_
    sc.cycles.samples = samples
    A2.hide_render = True
    for ob, (w_, h_), orm_ in ((face, (size, size // 2), orm_img_), (shell, (size, size), bpy.data.images['shell_orm'])):
        im = bpy.data.images.new('light_' + ob.name, w_, h_, float_buffer=True, is_data=True); go(ob, im)
        if ob is face: A2.hide_render = False
        a = np.zeros(w_ * h_ * 4, np.float32); im.pixels.foreach_get(a); a = np.clip(a.reshape(h_, w_, 4)[..., :3].mean(2), 0, 1)
        a = L.blur(a, 1) * .7 + a * .3
        W_, H_ = orm_.size
        big = np.asarray(L.Image.fromarray(a).resize((W_, H_), L.Image.BICUBIC))
        o = np.zeros(W_ * H_ * 4, np.float32); orm_.pixels.foreach_get(o); o = o.reshape(H_, W_, 4); o[..., 0] = np.clip(big, 0, 1); orm_.pixels.foreach_set(o.ravel())
        orm_.filepath_raw = f'{A.out}/{ob.name}-orm.png'; orm_.file_format = 'PNG'; orm_.save()
        bpy.data.images.remove(im)
    for o in (A1, A2): bpy.data.objects.remove(o)
    for o, (h, ms) in keep.items():
        o.hide_render = h
        for i, m in enumerate(ms): o.data.materials[i] = m
orm_img_ = bpy.data.images['panels-orm.png']
if A.bake: bake_light(A.light, A.samples * 5)


def export():
    path = f'{A.out}/gr4-cockpit.glb'
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', export_yup=True, export_apply=False, export_animations=False,
                              export_image_format='WEBP', export_image_quality=92, export_vertex_color='ACTIVE', export_all_vertex_colors=False,
                              export_tangents=False, export_extras=False, export_attributes=True, export_cameras=False, export_lights=False)
    lettering_in_alpha(path)
    print('glb', os.path.getsize(path))


def lettering_in_alpha(path):
    """Give the panels' colour picture an alpha that says how brightly each point is lit at night: .5 dark to 1 full (never near 0, where
    some decoders throw the colour away). The material is opaque, so only the game's own shader reads it."""
    raw = open(path, 'rb').read(); n = struct.unpack('<I', raw[12:16])[0]
    j = json.loads(raw[20:20 + n]); data = raw[28 + n:]
    mat = next(q for q in j['materials'] if q['name'] == 'panels')
    tex = j['textures'][mat['pbrMetallicRoughness']['baseColorTexture']['index']]
    im = j['images'][tex['extensions']['EXT_texture_webp']['source']]
    both = col_img.convert('RGB'); both.putalpha(lit_img.point(lambda v: 128 + v // 2))
    buf = io.BytesIO(); both.save(buf, 'WEBP', quality=92, method=5, exact=True, alpha_quality=100)
    out = b''
    for i, v in enumerate(j['bufferViews']):
        q = buf.getvalue() if i == im['bufferView'] else data[v.get('byteOffset', 0):v.get('byteOffset', 0) + v['byteLength']]
        out += b'\0' * (-len(out) % 4); v['byteOffset'], v['byteLength'] = len(out), len(q); out += q
    out += b'\0' * (-len(out) % 4); j['buffers'][0]['byteLength'] = len(out)
    head = json.dumps(j, separators=(',', ':')).encode(); head += b' ' * (-len(head) % 4)
    with open(path, 'wb') as f:
        f.write(struct.pack('<4sII', b'glTF', 2, 28 + len(head) + len(out)) + struct.pack('<I4s', len(head), b'JSON') + head + struct.pack('<I4s', len(out), b'BIN\0') + out)
export()

for im in bpy.data.images:
    if im.filepath_raw and not im.packed_file and im.has_data:
        try: im.pack()
        except RuntimeError as e: print('pack', im.name, e)
bpy.ops.wm.save_as_mainfile(filepath=f'{A.out}/gr4-cockpit.blend', compress=True)
print('saved')
