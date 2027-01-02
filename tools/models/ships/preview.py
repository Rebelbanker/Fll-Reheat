"""Builds one ship, bakes its shade and draws it:  python preview.py sovremenny OUT [view ...]   (views: bow, side, top, aft, far)"""
import sys, os, time, math, importlib
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy, numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree
import shipkit as K
name, out, views = sys.argv[1], sys.argv[2], sys.argv[3:] or ['bow', 'side', 'top', 'aft']
import warnings; warnings.filterwarnings('ignore'); import signal; signal.signal(signal.SIGPIPE, signal.SIG_DFL)
mod = importlib.import_module(name); bpy.ops.wm.read_factory_settings(use_empty=True); sc = bpy.context.scene
def images():
    m = bpy.data.materials.new('skin'); m.use_nodes = True; t = m.node_tree; b = t.nodes['Principled BSDF']
    im = lambda f, c: (lambda n: (setattr(n, 'image', bpy.data.images.load(f'{out}/trim_{f}.png')), setattr(n.image.colorspace_settings, 'name', c), n)[2])(t.nodes.new('ShaderNodeTexImage'))
    c, n, o = im('base', 'sRGB'), im('normal', 'Non-Color'), im('orm', 'Non-Color'); v = t.nodes.new('ShaderNodeVertexColor'); v.layer_name = 'Color'; x = t.nodes.new('ShaderNodeMix'); x.data_type = 'RGBA'; x.blend_type = 'MULTIPLY'; x.inputs[0].default_value = 1
    L = t.links.new; L(c.outputs[0], x.inputs[6]); L(v.outputs[0], x.inputs[7]); L(x.outputs[2], b.inputs['Base Color']); nm = t.nodes.new('ShaderNodeNormalMap'); L(n.outputs[0], nm.inputs[1]); L(nm.outputs[0], b.inputs['Normal'])
    sp = t.nodes.new('ShaderNodeSeparateColor'); L(o.outputs[0], sp.inputs[0]); L(sp.outputs[1], b.inputs['Roughness']); L(sp.outputs[2], b.inputs['Metallic']); return m
t0 = time.time(); stats = []; ships = []
for d, far in ((2, 0), (1, 0), (0, 0), (0, 1)):
    s = K.Ship(mod.LENGTH, d, far=bool(far)); mod.build(s); me = s.mesh(f'lod{2 - d + far}'); obs = [(me, Matrix())] + [(s.mesh(n, p[:5]), p[5]) for n, p in s.parts.items()]
    stats.append((2 - d + far, sum(sum(len(p.vertices) - 2 for p in m.polygons) for m, _ in obs), sum(len(m.vertices) for m, _ in obs), len(obs))); ships.append(obs)
print('version, triangles, points, objects', stats, round(time.time() - t0, 1), 's')
obs = ships[int(os.environ.get('LOD', 0))]; V, F = [], []
for m, M in obs: o = len(V); V += [M @ v.co for v in m.vertices]; F += [[i + o for i in p.vertices] for p in m.polygons]
tree = BVHTree.FromPolygons(V, F); [K.shade(m, tree, place=M) for m, M in obs]; print('shaded', round(time.time() - t0, 1), 's')
mat = images()
for m, M in obs: o = bpy.data.objects.new(m.name, m); o.matrix_world = M; m.materials.append(mat); sc.collection.objects.link(o)
if views == ['none']: sys.exit()
if views == ['trial']:                                         # a throwaway file for pictures in the game's light; the shared kit makes the real one
    t = mat.node_tree; b = t.nodes['Principled BSDF']; c = next(n for n in t.nodes if n.type == 'TEX_IMAGE' and 'base' in n.image.name); t.links.new(c.outputs[0], b.inputs['Base Color'])
    for o in list(sc.collection.objects):
        k = o.data.name; 
    bpy.ops.export_scene.gltf(filepath=f'{out}/{name}-trial.glb', export_vertex_color='ACTIVE', export_image_format='AUTO', export_yup=True, export_apply=True); print('trial file', os.path.getsize(f'{out}/{name}-trial.glb')); sys.exit()
bpy.ops.mesh.primitive_plane_add(size=4000); w = bpy.context.object; wm = bpy.data.materials.new('sea'); wm.use_nodes = True; b = wm.node_tree.nodes['Principled BSDF']; b.inputs['Base Color'].default_value = (.012, .03, .04, 1); b.inputs['Roughness'].default_value = .22; w.data.materials.append(wm)
W = bpy.data.worlds.new('w'); sc.world = W; W.use_nodes = True; sky = W.node_tree.nodes.new('ShaderNodeTexSky'); sky.sun_elevation = math.radians(32); sky.sun_rotation = math.radians(115); sky.sun_intensity = .6; W.node_tree.links.new(sky.outputs[0], W.node_tree.nodes['Background'].inputs[0]); W.node_tree.nodes['Background'].inputs[1].default_value = .12
sc.render.engine = 'CYCLES'; sc.cycles.samples = 12; sc.cycles.use_denoising = True; sc.cycles.device = 'CPU'; sc.view_settings.view_transform = 'AgX'
cam = bpy.data.objects.new('c', bpy.data.cameras.new('c')); sc.collection.objects.link(cam); sc.camera = cam; cam.data.clip_end = 9000; Ln = mod.LENGTH
P = {'stem': ((38, 128, 14), (0, 70, 5), 34), 'near': ((125, 165, 95), (0, 0, 10), 34), 'bow': ((115, 120, 32), (0, 8, 8), 34), 'side': ((400, 0, 14), (0, 0, 11), 0), 'top': ((0, 0, 400), (0, 0, 0), 0), 'aft': ((-75, -120, 42), (0, -15, 7), 34), 'mid': ((52, 48, 26), (0, 15, 13), 40), 'quarter': ((40, -62, 24), (0, -42, 8), 45), 'stern': ((-38, -125, 15), (0, -62, 5), 32), 'deck': ((-16, -70, 15), (4, 0, 10), 50), 'end': ((0, 400, 14), (0, 0, 14), 0)}
for v in views:
    p, t, f = P[v]; k = Ln / 156.5 if f else 1; cam.location = Vector(p) * k; cam.rotation_euler = (Vector(t) * k - cam.location).to_track_quat('-Z', 'Y').to_euler(); cam.data.type = 'PERSP' if f else 'ORTHO'; cam.data.angle = math.radians(f or 30); cam.data.ortho_scale = Ln * 1.04 if v != 'end' else 60
    if v == 'top': cam.rotation_euler = (0, 0, math.radians(-90)) if False else (0, 0, math.radians(90))
    sc.render.resolution_x, sc.render.resolution_y = (1600, 800) if f else (1800, 560) if v == 'side' else (1800, 300) if v == 'top' else (900, 800); sc.render.filepath = f"{out}/{name}-{v}{'-lod' + os.environ['LOD'] if 'LOD' in os.environ else ''}.png"; bpy.ops.render.render(write_still=True)
print('done', round(time.time() - t0, 1), 's')
