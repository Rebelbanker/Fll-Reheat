"""Makes the game file of one or more ships:  python export.py OUTDIR kiev slava ...   ->  OUTDIR/<id>/<id>.glb (shared pictures stay outside, in trim/)."""
import sys, os, importlib, math
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
for p in ('../kit', '/mnt/project-files/models/kit'): sys.path.append(os.path.join(os.path.dirname(os.path.abspath(__file__)), p))
import bpy, numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree
import shipkit as K, fr_kit
class Glb(fr_kit.Glb):
    """The kit's writer with four colour numbers: the fourth is the radius of a thin rod (times 4, in metres), 1 for everything else."""
    def mesh(self, name, prims):
        out = []
        for P, N, S, mat, C in prims:
            T = P.reshape(-1, 3, 3); k = np.repeat(np.linalg.norm(np.cross(T[:, 1] - T[:, 0], T[:, 2] - T[:, 0]), axis=1) > 1e-9, 3); P, N, S, C = P[k], N[k], S[k], C[k]
            P, N = fr_kit.G(P).astype('<f4'), fr_kit.G(N).astype('<f4'); N /= np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-9); N = np.round(N * 128) / 128; P = np.round(P * 2048) / 2048
            S = (np.round(np.stack([S[:, 0], 1 - S[:, 1]], 1) * 16384) / 16384).astype('<f4'); big = C.max() > 1; C = C.round(3).astype('<f4') if big else (np.clip(C, 0, 1) * 255 + .5).astype(np.uint8)   # white paint in the sun goes above 1
            _, first, inv = np.unique(np.concatenate([P, N, S, C], 1), axis=0, return_index=True, return_inverse=True); inv = inv.ravel(); ix = inv.astype('<u2' if len(first) < 65536 else '<u4')
            a = dict(POSITION=self.acc(P[first], 'VEC3', 5126, 34962, True), NORMAL=self.acc(N[first], 'VEC3', 5126, 34962), TEXCOORD_0=self.acc(S[first], 'VEC2', 5126, 34962), COLOR_0=self.acc(C[first], 'VEC4', 5126 if big else 5121, 34962, norm=not big))
            out.append(dict(attributes=a, indices=self.acc(ix, 'SCALAR', 5123 if len(first) < 65536 else 5125, 34963), material=mat))
        self.j['meshes'].append(dict(name=name, primitives=out)); return len(self.j['meshes']) - 1
fr_kit.Glb = Glb
def rows(me, M):
    """Position, normal, picture place and colour for every triangle corner."""
    me.calc_loop_triangles(); n = len(me.loop_triangles); li = np.empty(n * 3, 'i'); me.loop_triangles.foreach_get('loops', li); vi = np.empty(len(me.loops), 'i'); me.loops.foreach_get('vertex_index', vi)
    get = lambda c, k, w, name: (lambda a: (c.foreach_get(name, a), a.reshape(-1, w))[1])(np.empty(k * w, 'f'))
    co = get(me.vertices, len(me.vertices), 3, 'co'); no = get(me.corner_normals, len(me.loops), 3, 'vector'); uv = get(me.uv_layers[0].data, len(me.loops), 2, 'uv'); cl = get(me.color_attributes['Color'].data, len(me.loops), 4, 'color').copy()
    # thin rods (fourth colour number below 1): each corner points straight out from the rod, so that the game can widen it
    rod = cl[:, 3] < .999
    if rod.any():
        fn = np.empty(len(me.polygons) * 3, 'f'); me.polygons.foreach_get('normal', fn); fn = fn.reshape(-1, 3); tot = np.empty(len(me.polygons), 'i'); me.polygons.foreach_get('loop_total', tot); ln = np.repeat(fn, tot, 0)
        out = np.zeros((len(me.vertices), 3)); np.add.at(out, vi[rod], ln[rod]); no[rod] = (out / np.maximum(np.linalg.norm(out, axis=1, keepdims=True), 1e-9))[vi[rod]]
    R = np.array(M.to_3x3()); return co[vi[li]] @ R.T + np.array(M.translation), no[li] @ R.T, uv[li], cl[li]
def turn(s):
    """The game draws only the front of a face. Looks out from the back of every face: if the sky can be seen from there and not from the front, the face is turned over; if from both, it gets a second face."""
    sets = [(s.v, s.f, s.uv, s.col, s.sm, Matrix())] + [(*p[:5], p[5]) for p in s.parts.values()]; V, F = [], []
    for v, f, _, _, _, M in sets: o = len(V); V += [M @ Vector(a) for a in v]; F += [[i + o for i in q] for q in f]
    tree = BVHTree.FromPolygons(V, [(q[0], q[i], q[i + 1]) for q in F for i in range(1, len(q) - 1)]); D = [Vector((math.cos(a) * math.cos(e), math.sin(a) * math.cos(e), math.sin(e))) for e in (-.06, .35, .9) for a in np.arange(.2, 6.4, .7)] + [Vector((.02, .03, 1))]; low = [Vector((d.x, d.y, z)).normalized() for d in D[:9] for z in (-.5, -1.5)]      # low: flared bows look down at the sea
    flipped = added = j = 0
    for v, f, uv, col, sm, M in sets:
        for i in range(len(f)):
            q = F[j]; j += 1; a, b, e = max(((q[0], q[t], q[t + 1]) for t in range(1, len(q) - 1)), key=lambda t: (V[t[1]] - V[t[0]]).cross(V[t[2]] - V[t[0]]).length); c = (V[a] + V[b] + V[e]) / 3; n = (V[b] - V[a]).cross(V[e] - V[a])      # the largest triangle: bent faces have no surface at their middle
            if col[i][3] < 1 or n.length < .02 or c.z < 0: continue      # rods, specks and what is under water
            pts = []      # where to look from: the middle of each triangle; the front of a large face also near its corners, as the middle may be hidden
            for t in range(1, len(q) - 1):
                a, b, e = V[q[0]], V[q[t]], V[q[t + 1]]; m = (b - a).cross(e - a); big = m.length > 1.5
                if m.length > .01: pts += [((a * x + b * y + e * z), m.normalized()) for x, y, z in ((1/3, 1/3, 1/3), (.8, .1, .1), (.1, .8, .1), (.1, .1, .8))[:4 if big else 1]]
            see = lambda side: max((sum(tree.ray_cast(c + n * side * .004, d)[0] is None for d in (D + low if side > 0 else D) if d.dot(n) * side > .08) for c, n in (pts if side > 0 else pts[::4 if len(pts) > len(q) - 2 else 1])), default=0)
            if see(-1) < 2: continue
            if see(1):      # both as triangles cut the same way, or the two sides of a bent face would cross
                w = M.to_3x3().inverted() @ n.normalized() * -.006; o, u = f[i], uv[i]
                for t in range(1, len(o) - 1):
                    k = (0, t, t + 1); tri, tu = tuple(o[a] for a in k), [u[a] for a in k]; m = len(v); v += [tuple(Vector(v[a]) + w) for a in tri[::-1]]
                    if t == 1: f[i], uv[i] = tri, tu
                    else: f.append(tri); uv.append(tu); col.append(col[i]); sm.append(sm[i])
                    f.append((m, m + 1, m + 2)); uv.append(tu[::-1]); col.append(col[i]); sm.append(sm[i])
                added += 1
            else: f[i] = f[i][::-1]; uv[i] = uv[i][::-1]; flipped += 1
    return flipped, added
def make(name, out):
    mod = importlib.import_module(name); lods, moving, markers = [], [], []
    for d, far in ((2, 0), (1, 0), (0, 0), (0, 1)):
        bpy.ops.wm.read_factory_settings(use_empty=True); k = 2 - d + far; s = K.Ship(mod.LENGTH, d, far=bool(far)); mod.build(s); print(name, 'lod', k, 'turned over, doubled:', turn(s)); obs = [(None, s.mesh('hull'), Matrix(), {})] + [(n, s.mesh(n, p[:5]), p[5], p[6]) for n, p in s.parts.items()]
        V, F = [], []
        for _, m, M, _ in obs: o = len(V); V += [M @ v.co for v in m.vertices]; F += [[i + o for i in p.vertices] for p in m.polygons]
        tree = BVHTree.FromPolygons(V, F)
        for n, m, M, ex in obs:
            K.shade(m, tree, place=M); r = rows(m, M)
            if n is None: lods.append(r)
            else: moving.append((n, *r, tuple(M.translation), {a: (list(b) if a == 'axis' else b) for a, b in ex.items()}, k))
        if k == 0:
            c = {}; top = max(V, key=lambda v: v.z); ys = [v.y for v in V]
            s.mark('mast', top.x, top.y, top.z + .2); s.mark('stern', 0, min(ys) + .5, (s.zd(mod.LENGTH) if hasattr(s, 'zd') else 3.5) + 2.5)
            if hasattr(s, 'wl'): s.mark('stem', 0, mod.LENGTH / 2 - s.wl[0], 0); s.mark('heel', 0, s.wl[1] - mod.LENGTH / 2, 0)      # the ends of the waterline, for the wake
            if hasattr(s, 'bridge'): z, x, y, a, y0 = s.bridge; s.mark('port', x - a - .1, max(y0, y - 3), z); s.mark('starboard', x + a + .1, max(y0, y - 3), z); s.mark('bridge', x, y + .15, z)
            for kind, at in s.marks: c[kind] = c.get(kind, 0) + 1; markers.append((f'at_{kind}_{c[kind]}', tuple(at), None))
    os.makedirs(f'{out}/{mod.ID}', exist_ok=True); return fr_kit.export_plain(f'{out}/{mod.ID}/{mod.ID}.glb', lods, moving, markers, shared='ships')
if __name__ == '__main__':
    for n in sys.argv[2:]: make(n, sys.argv[1])
