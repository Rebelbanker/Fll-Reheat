"""Puts pictures of the game's displays into the Blender file so it looks alive:  python add_displays.py in.blend displays.json out.blend"""
import base64, json, os, sys, tempfile, bpy
bpy.ops.wm.open_mainfile(filepath=sys.argv[1])
C = bpy.data.collections.new('Displays (pictures from the game)'); bpy.context.scene.collection.children.link(C)
tmp = tempfile.mkdtemp()
for i, q in enumerate(json.load(open(sys.argv[2]))):
    f = f'{tmp}/display_{i:02d}.png'; open(f, 'wb').write(base64.b64decode(q['png'].split(',')[1]))
    p, n = q['pos'], len(q['pos']) // 3
    me = bpy.data.meshes.new(f'display_{i:02d}')
    me.from_pydata([(p[k * 3], -p[k * 3 + 2], p[k * 3 + 1]) for k in range(n)], [], [(k, k + 1, k + 2) for k in range(0, n, 3)])
    uv = me.uv_layers.new(name='UVMap')
    for l in me.loops: uv.data[l.index].uv = (q['uv'][l.vertex_index * 2], q['uv'][l.vertex_index * 2 + 1])
    m = bpy.data.materials.new(me.name); m.use_nodes = True; nt = m.node_tree; nt.nodes.clear()
    t = nt.nodes.new('ShaderNodeTexImage'); t.image = bpy.data.images.load(f); t.image.pack()
    e = nt.nodes.new('ShaderNodeEmission'); e.inputs[1].default_value = 1.6 if q['hud'] else .75 if q['glow'] else .30
    nt.links.new(t.outputs[0], e.inputs[0]); o = nt.nodes.new('ShaderNodeOutputMaterial')
    if q['hud']:
        a = nt.nodes.new('ShaderNodeMixShader'); nt.links.new(t.outputs[1], a.inputs[0]); nt.links.new(nt.nodes.new('ShaderNodeBsdfTransparent').outputs[0], a.inputs[1])
        nt.links.new(e.outputs[0], a.inputs[2]); nt.links.new(a.outputs[0], o.inputs[0]); m.surface_render_method = 'BLENDED'
    else: nt.links.new(e.outputs[0], o.inputs[0])
    me.materials.append(m); C.objects.link(bpy.data.objects.new(me.name, me))
bpy.ops.wm.save_as_mainfile(filepath=sys.argv[3], compress=True)
