"""Builds content/crew/ejection.glb in Blender: flyers in three poses (near and far), two seats, drogue, survival pack, raft and four canopies.

  python3 -I tools/crew/build_crew.py            needs bpy, numpy, scikit-image from pip; about 3 minutes
  python3 tools/crew/build_crew.py --blend x.blend   also keeps the scene, to look at

Never edit the GLB by hand. Axes: x right, y forward, z up, origin at the flyer's hips. Parts are numbers in the attribute _PART; the game
paints them by nation. Canopies carry their own colours and the shapes `streamer`, `bulb` and `ground` (shape keys)."""
import math, os, subprocess, sys, tempfile
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy, bmesh
import numpy as np
from figure import ID, POSES, mesh, paint
import canopies

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '../../content/crew/ejection.glb')
if '--fall' in sys.argv:                                                  # one canopy falling over, in a process of its own
    c = next(k for k in canopies.KINDS if k['name'] == sys.argv[sys.argv.index('--fall') + 1]); bpy.ops.wm.read_factory_settings(use_empty=True)
    np.save(sys.argv[-1], canopies.fallen(c, canopies.shape(c, c['r'], 1.0, 1.0), bpy)); sys.exit()
bpy.ops.wm.read_factory_settings(use_empty=True); COL = bpy.context.scene.collection


def obj(name, V, F, part=None, normals=None, smooth=True):
    m = bpy.data.meshes.new(name); m.from_pydata([tuple(p) for p in V], [], [tuple(int(i) for i in f) for f in F]); m.update()
    o = bpy.data.objects.new(name, m); COL.objects.link(o)
    if smooth: m.polygons.foreach_set('use_smooth', [True] * len(m.polygons))
    if part is not None: set_part(o, part)
    if normals is not None: m.normals_split_custom_set_from_vertices([tuple(n) for n in normals])
    return o


def set_part(o, part):
    a = o.data.attributes.get('_PART') or o.data.attributes.new('_PART', 'FLOAT', 'POINT'); a.data.foreach_set('value', np.broadcast_to(np.asarray(part, np.float32), len(o.data.vertices)).copy())


def decimate(o, tris):
    o.data.calc_loop_triangles(); m = o.modifiers.new('d', 'DECIMATE'); m.ratio = min(1, tris / len(o.data.loop_triangles)); apply(o)


def apply(o):
    dg = bpy.context.evaluated_depsgraph_get(); new = bpy.data.meshes.new_from_object(o.evaluated_get(dg)); o.modifiers.clear(); o.data = new; new.name = o.name


def verts(o): a = np.empty(len(o.data.vertices) * 3); o.data.vertices.foreach_get('co', a); return a.reshape(-1, 3)
def tris(o): o.data.calc_loop_triangles(); a = np.empty(len(o.data.loop_triangles) * 3, int); o.data.loop_triangles.foreach_get('vertices', a); return a.reshape(-1, 3)


def shade(V, N, T, rays=48, far=.35, seed=1):
    """How much of the sky each point sees past the rest of the body (soft shade in the creases), 0 to 1."""
    from mathutils.bvhtree import BVHTree
    from mathutils import Vector
    tree = BVHTree.FromPolygons([tuple(p) for p in V], [tuple(map(int, t)) for t in T]); g = np.random.default_rng(seed)
    d = g.normal(size=(rays, 3)); d /= np.linalg.norm(d, axis=1, keepdims=True); out = np.empty(len(V))
    for i, (p, n) in enumerate(zip(V, N)):
        q = d + n * 1.0001; q /= np.linalg.norm(q, axis=1, keepdims=True); hit = 0.
        for r in q:
            h = tree.ray_cast(Vector(p + n * .004), Vector(r), far)
            if h[0] is not None: hit += 1 - h[3] / far
        out[i] = 1 - hit / rays
    return out


def flyers():
    for pose in POSES:
        V, T = mesh(pose)
        for name, n in (('near', 15000), ('far', 1500)):
            o = obj(f'flyer_{pose}_{name}', V, T); decimate(o, n); W = verts(o); lab, N = paint(W, pose); set_part(o, lab)
            o.data.normals_split_custom_set_from_vertices([tuple(x) for x in N])
            s = o.data.attributes.new('_SHADE', 'FLOAT', 'POINT'); s.data.foreach_set('value', shade(W, N, tris(o)).astype(np.float32)); print(o.name, len(tris(o)))


class Kit:
    """Hard things put together from bevelled boxes and tubes."""
    def __init__(s): s.bm = bmesh.new(); s.part = []
    def _done(s, new, part): s.part += [ID[part]] * len(new)
    def box(s, c, size, part, rot=(0, 0, 0), bevel=.012):
        from mathutils import Matrix, Euler
        b = bmesh.new(); bmesh.ops.create_cube(b, size=1); bmesh.ops.scale(b, vec=size, verts=b.verts)
        bmesh.ops.bevel(b, geom=b.edges[:], offset=min(bevel, min(size) * .45), segments=2, affect='EDGES', profile=.6)
        s._merge(b, Matrix.Translation(c) @ Euler([math.radians(a) for a in rot]).to_matrix().to_4x4(), part)
    def tube(s, a, b, r, part, r2=None, seg=10):
        from mathutils import Vector, Matrix
        a, b = Vector(a), Vector(b); m = bmesh.new(); bmesh.ops.create_cone(m, cap_ends=True, segments=seg, radius1=r, radius2=r if r2 is None else r2, depth=(b - a).length)
        s._merge(m, Matrix.Translation((a + b) / 2) @ (b - a).to_track_quat('Z', 'Y').to_matrix().to_4x4(), part)
    def _merge(s, b, M, part):
        bmesh.ops.transform(b, matrix=M, verts=b.verts); t = bpy.data.meshes.new('t'); b.to_mesh(t); b.free(); n = len(s.bm.verts); s.bm.from_mesh(t); bpy.data.meshes.remove(t); s._done(range(len(s.bm.verts) - n), part)
    def done(s, name):
        m = bpy.data.meshes.new(name); s.bm.to_mesh(m); o = bpy.data.objects.new(name, m); COL.objects.link(o); set_part(o, s.part)
        m.polygons.foreach_set('use_smooth', [True] * len(m.polygons)); e = o.modifiers.new('n', 'WEIGHTED_NORMAL'); e.keep_sharp = True; apply(o)
        V = verts(o); N = np.empty(len(V) * 3); o.data.vertices.foreach_get('normal', N); a = o.data.attributes.new('_SHADE', 'FLOAT', 'POINT'); a.data.foreach_set('value', shade(V, N.reshape(-1, 3), tris(o), 32, .3).astype(np.float32)); print(name, len(tris(o))); return o


def seats():
    # Martin-Baker: two side beams, a tall gun tube, head box with the parachute, pan with the survival pack, side guards.
    k = Kit()
    for s in (1, -1):
        k.box((s * .20, -.235, .28), (.035, .10, 1.22), 'metal'); k.box((s * .245, .16, -.07), (.030, .52, .17), 'metal'); k.box((s * .255, .10, .03), (.045, .30, .05), 'harness')
        k.tube((s * .262, -.20, .10), (s * .262, -.20, .74), .030, 'metal'); k.box((s * .185, -.20, .80), (.05, .15, .20), 'metal')
        k.tube((s * .10, .40, -.09), (s * .10, .41, -.15), .012, 'metal')
    k.tube((0, -.27, -.32), (0, -.27, .98), .046, 'metal'); k.box((0, -.17, .30), (.36, .05, .70), 'harness', (-4, 0, 0), .02); k.box((0, -.19, .80), (.32, .19, .27), 'pack', bevel=.035); k.box((0, -.09, .79), (.24, .05, .17), 'harness', bevel=.02)
    k.box((0, .14, -.115), (.44, .50, .13), 'pack', bevel=.03); k.box((0, .15, -.20), (.47, .52, .06), 'metal'); k.box((0, .12, -.27), (.30, .34, .09), 'metal')
    for s in (1, -1): k.tube((s * .035, .41, -.06), (s * .035, .43, .05), .008, 'stole')
    k.tube((-.035, .43, .05), (.035, .43, .05), .008, 'stole'); k.done('seat_mb')
    # Zvezda K-36: a wider, heavier frame with a broad head box, arm guards, and two telescopic booms that carry small drogues.
    k = Kit()
    for s in (1, -1):
        k.box((s * .215, -.225, .25), (.06, .13, 1.15), 'metal'); k.box((s * .265, .14, -.06), (.035, .56, .20), 'metal'); k.box((s * .285, .10, .10), (.030, .34, .16), 'metal', (0, s * 8, 0))
        k.tube((s * .25, -.25, .80), (s * .55, -1.75, 1.15), .024, 'metal', .014); k.tube((s * .25, -.25, .30), (s * .25, -.25, .95), .036, 'metal')
        k.box((s * .12, .44, -.02), (.05, .05, .12), 'metal')
        for i in range(8):
            a, b = i * math.pi / 4, (i + 1) * math.pi / 4; c = (s * .55, -1.75, 1.15)
            k.tube(c, (c[0] + .15 * math.cos(a), c[1] - .36, c[2] + .07 + .15 * math.sin(a)), .004, 'harness', seg=4)
        k.tube((s * .55, -2.10, 1.22), (s * .55, -2.26, 1.25), .17, 'pack', .05, 14)
    k.box((0, -.19, .86), (.48, .20, .30), 'pack', bevel=.05); k.box((0, -.075, .80), (.26, .06, .20), 'harness', bevel=.025); k.box((0, -.17, .30), (.38, .06, .72), 'harness', (-4, 0, 0), .02)
    k.box((0, .14, -.115), (.46, .52, .15), 'pack', bevel=.03); k.box((0, .14, -.22), (.52, .56, .07), 'metal'); k.box((0, -.20, -.28), (.34, .16, .12), 'metal')
    for s in (1, -1): k.tube((s * .05, .41, -.04), (s * .05, .44, .06), .010, 'stole')
    k.tube((-.05, .44, .06), (.05, .44, .06), .010, 'stole'); k.done('seat_k36')
    k = Kit(); k.box((0, 0, 0), (.40, .34, .17), 'pack', bevel=.04); k.box((0, 0, 0), (.06, .36, .19), 'harness', bevel=.02); k.box((.12, 0, 0), (.03, .36, .185), 'harness', bevel=.01); k.done('survival_pack')


def raft():
    V, F, P = [], [], []; n, m = 48, 14
    def tube(z, rx, ry, r, part):
        b = len(V)
        for i in range(n):
            a = i / n * 2 * math.pi; c = np.array([math.cos(a) * rx, math.sin(a) * ry + (.10 * math.sin(a)), 0]); u = np.array([math.cos(a) / rx, math.sin(a) / ry, 0]); u /= np.linalg.norm(u)
            rr = r * (1.0 + .04 * (math.sin(a) < -.5)) * (1 - .035 * (i % 6 == 0))
            for j in range(m): t = j / m * 2 * math.pi; V.append(c + u * rr * math.cos(t) + np.array([0, 0, z + rr * math.sin(t)])); P.append(ID[part])
        for i in range(n):
            for j in range(m): F.append((b + i * m + j, b + ((i + 1) % n) * m + j, b + ((i + 1) % n) * m + (j + 1) % m, b + i * m + (j + 1) % m))
    tube(.13, .40, .80, .135, 'stole'); b = len(V)
    for i in range(n): a = i / n * 2 * math.pi; V.append(np.array([math.cos(a) * .40, math.sin(a) * .90, .07])); P.append(ID['harness'])
    V.append(np.array([0, 0, .05])); P.append(ID['harness'])
    for i in range(n): F.append((b + i, b + (i + 1) % n, b + n))
    o = obj('raft', V, F, P); a = o.data.attributes.new('_SHADE', 'FLOAT', 'POINT'); a.data.foreach_set('value', [1.] * len(V))


def chutes():
    with tempfile.TemporaryDirectory() as tmp:
        jobs = [(c['name'], subprocess.Popen([sys.executable, __file__, '--fall', c['name'], f"{tmp}/{c['name']}.npy"], stdout=subprocess.DEVNULL)) for c in canopies.KINDS]
        for n, j in jobs: assert j.wait() == 0; canopies.FALLEN[n] = np.load(f'{tmp}/{n}.npy')
    for c in canopies.KINDS:
        d = canopies.build(c, bpy); name = c['name']
        o = obj(f'canopy_{name}', d['V'], d['F']); col = o.data.color_attributes.new('Color', 'FLOAT_COLOR', 'POINT')
        col.data.foreach_set('color', np.c_[d['C'], np.ones(len(d['C']))].astype(np.float32).ravel()); uv = o.data.uv_layers.new(name='UVMap'); li = np.empty(len(o.data.loops), int); o.data.loops.foreach_get('vertex_index', li); uv.data.foreach_set('uv', d['UV'][li].astype(np.float32).ravel())
        if d['K']:
            o.shape_key_add(name='Basis')
            for k, W in d['K'].items(): s = o.shape_key_add(name=k, from_mix=False); s.points.foreach_set('co', W.astype(np.float32).ravel()); s.value = 0
        m = bpy.data.meshes.new(f'lines_{name}'); m.from_pydata([tuple(p) for p in d['LV']], [tuple(map(int, e)) for e in d['LE']], []); lo = bpy.data.objects.new(f'lines_{name}', m); COL.objects.link(lo)
        if d['K']:
            lo.shape_key_add(name='Basis')
            for k, W in d['LK'].items(): s = lo.shape_key_add(name=k, from_mix=False); s.points.foreach_set('co', W.astype(np.float32).ravel()); s.value = 0
        print(o.name, len(tris(o)))


only = [a for a in sys.argv if a.startswith('--only=')]; want = only[0][7:].split(',') if only else ['flyers', 'seats', 'raft', 'chutes']
if 'flyers' in want: flyers()
if 'seats' in want: seats()
if 'raft' in want: raft()
if 'chutes' in want: chutes()
if '--out' in sys.argv: OUT = sys.argv[sys.argv.index('--out') + 1]
if '--blend' in sys.argv: bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(sys.argv[sys.argv.index('--blend') + 1]))
bpy.ops.export_scene.gltf(filepath=os.path.abspath(OUT), export_format='GLB', export_yup=True, export_attributes=True, export_materials='NONE', export_normals=True, export_morph=True, export_morph_normal=True,
                          export_vertex_color='ACTIVE', use_mesh_edges=True, export_animations=False, export_apply=False)
print('wrote', OUT, os.path.getsize(OUT))
