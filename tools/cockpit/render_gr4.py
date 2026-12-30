"""Pictures of gr4-cockpit.blend:  python render_gr4.py file.blend outprefix view[,view] [width] [samples]
Views: yaw right, pitch up, vertical field of view, and an optional eye shift (x, y, d)."""
import sys, math, bpy
from mathutils import Matrix
VIEWS = dict(front=(0, -11, 68), wide=(0, -19, 90), photo=(0, -26, 104, (0, .13, -.16)), new=(0, -13, 56), panel=(0, -31, 50), left=(-50, -42, 70), right=(50, -42, 70),
             conL=(-38, -58, 48), conR=(38, -58, 48), down=(0, -58, 80), up=(20, 30, 80), sideL=(-88, -25, 80), sideR=(88, -25, 80), stick=(0, -52, 38), seat=(180, -38, 80, (0, .15, .75)))
f, out, names = sys.argv[1:4]
W = int(sys.argv[4]) if len(sys.argv) > 4 else 960
spp = int(sys.argv[5]) if len(sys.argv) > 5 else 24
bpy.ops.wm.open_mainfile(filepath=f)
s = bpy.context.scene
s.render.engine = 'CYCLES'; s.cycles.samples = spp; s.cycles.use_denoising = True; s.cycles.max_bounces = 4
s.render.resolution_x, s.render.resolution_y = W, W * 9 // 16
s.view_settings.view_transform = 'AgX'; s.view_settings.look = 'AgX - Medium High Contrast'; s.view_settings.exposure = 1.0
w = bpy.data.worlds.new('sky'); s.world = w; w.use_nodes = True; nt = w.node_tree
bg = nt.nodes['Background']; g = nt.nodes.new('ShaderNodeTexGradient'); tc = nt.nodes.new('ShaderNodeTexCoord'); mp = nt.nodes.new('ShaderNodeMapping')
mp.inputs['Rotation'].default_value = (0, math.radians(90), 0); mp.inputs['Location'].default_value = (.5, 0, 0)
sep = nt.nodes.new('ShaderNodeSeparateXYZ'); ramp = nt.nodes.new('ShaderNodeValToRGB'); mr = nt.nodes.new('ShaderNodeMapRange')
mr.inputs['From Min'].default_value = -1
nt.links.new(tc.outputs['Generated'], sep.inputs[0]); nt.links.new(sep.outputs[2], mr.inputs[0]); nt.links.new(mr.outputs[0], ramp.inputs[0]); nt.links.new(ramp.outputs[0], bg.inputs[0])
e = ramp.color_ramp.elements; e[0].position, e[0].color = .0, (.16, .155, .14, 1); e[1].position, e[1].color = 1, (.22, .32, .50, 1)
for p, c in ((.496, (.10, .12, .13, 1)), (.503, (.62, .70, .78, 1)), (.62, (.45, .55, .72, 1))): k = e.new(p); k.color = c
bg.inputs[1].default_value = 1.6
sun = bpy.data.lights.new('sun', 'SUN'); sun.energy = 3.2; sun.angle = .01; sun.color = (1, .93, .82)
so = bpy.data.objects.new('sun', sun); so.rotation_euler = (math.radians(38), math.radians(-28), 0); s.collection.objects.link(so)
cam = bpy.data.cameras.new('eye'); co = bpy.data.objects.new('eye', cam); s.collection.objects.link(co); s.camera = co; cam.clip_start = .02
cam.sensor_fit = 'VERTICAL'
for n in names.split(','):
    v = VIEWS[n]; yaw, pitch, fov = v[:3]; e = v[3] if len(v) > 3 else (0, 0, 0)
    cam.angle = math.radians(fov)
    co.matrix_world = Matrix.Translation((e[0], e[2], e[1])) @ Matrix.Rotation(math.radians(-yaw), 4, 'Z') @ Matrix.Rotation(math.radians(90 + pitch), 4, 'X')
    s.render.filepath = f'{out}-{n}.png'; bpy.ops.render.render(write_still=True)
