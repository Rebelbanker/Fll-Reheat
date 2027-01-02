"""Read the aircraft's GLB and give its triangles in the sim's body axes (x forward, y right, z down, metres from the
centre of gravity), placed exactly as src/render/hull.ts places the model (a target's model, content/targets, is already placed): turn by visual.yawDeg about the vertical, scale so
its length matches geometry.lengthM, centre it sideways, put the fin tip visual.topAboveCgM above the CG and the nose
visual.noseToCgM ahead of it. Used by the radar cross section tool (rcs_po.py) and by measuring scripts."""
import gzip
import json
import os
import struct
import subprocess
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))

COMPONENT = {5126: ('f', 4), 5125: ('I', 4), 5123: ('H', 2), 5121: ('B', 1)}
NCOMP = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}


def _accessor(j, binary, index):
    a = j['accessors'][index]
    bv = j['bufferViews'][a['bufferView']]
    fmt, size = COMPONENT[a['componentType']]
    n = NCOMP[a['type']]
    stride = bv.get('byteStride', size * n)
    off = bv.get('byteOffset', 0) + a.get('byteOffset', 0)
    dtype = {'f': np.float32, 'I': np.uint32, 'H': np.uint16, 'B': np.uint8}[fmt]
    if stride == size * n:
        arr = np.frombuffer(binary, dtype=dtype, count=a['count'] * n, offset=off).reshape(a['count'], n)
    else:
        rows = [np.frombuffer(binary, dtype=dtype, count=n, offset=off + i * stride) for i in range(a['count'])]
        arr = np.stack(rows)
    return arr.astype(np.float64) if fmt == 'f' else arr.astype(np.int64)


def read_glb(path):
    data = open(path, 'rb').read()
    if data[:2] == b'\x1f\x8b':
        data = gzip.decompress(data)
    magic, _version, _length = struct.unpack_from('<III', data, 0)
    assert magic == 0x46546C67, 'not a GLB file'
    jlen, _ = struct.unpack_from('<II', data, 12)
    j = json.loads(data[20:20 + jlen])
    if 'EXT_meshopt_compression' in j.get('extensionsUsed', []):
        data = subprocess.check_output(['node', os.path.join(HERE, 'unpack_meshopt.mjs'), path])
        magic, _version, _length = struct.unpack_from('<III', data, 0)
        assert magic == 0x46546C67, 'unpacked data is not a GLB file'
        jlen, _ = struct.unpack_from('<II', data, 12)
        j = json.loads(data[20:20 + jlen])
    blen, _ = struct.unpack_from('<II', data, 20 + jlen)
    binary = data[28 + jlen:28 + jlen + blen]
    return j, binary


def model_triangles(path):
    """All triangles of every mesh (node transforms applied), in the GLB's own axes: x right, y up, -z forward."""
    j, binary = read_glb(path)
    tris = []
    normals = []

    def node_matrix(node):
        if 'matrix' in node:
            return np.array(node['matrix'], dtype=float).reshape(4, 4).T
        t = np.eye(4)
        if 'scale' in node:
            t = t @ np.diag(list(node['scale']) + [1.0])
        if 'rotation' in node:
            x, y, z, w = node['rotation']
            r = np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), 0],
                          [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), 0],
                          [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y), 0],
                          [0, 0, 0, 1]])
            t = r @ t
        if 'translation' in node:
            m = np.eye(4)
            m[:3, 3] = node['translation']
            t = m @ t
        return t

    has_lod0 = any(n.get('name') == 'lod0' for n in j.get('nodes', []))

    def walk(ni, parent, in_lod0):
        node = j['nodes'][ni]
        name = node.get('name', '')
        if has_lod0 and not in_lod0 and name.startswith('lod') and name != 'lod0':
            return
        if name == 'gear' or name.startswith('gear_') or name.startswith('at_'):
            return
        now_in = in_lod0 or (name == 'lod0')
        m = parent @ node_matrix(node)
        if 'mesh' in node and (not has_lod0 or now_in):
            for prim in j['meshes'][node['mesh']]['primitives']:
                if prim.get('mode', 4) != 4:
                    continue
                pos = _accessor(j, binary, prim['attributes']['POSITION'])
                pos = (np.c_[pos, np.ones(len(pos))] @ m.T)[:, :3]
                idx = _accessor(j, binary, prim['indices']).reshape(-1, 3) if 'indices' in prim else np.arange(len(pos)).reshape(-1, 3)
                tris.append(pos[idx])
                if 'NORMAL' in prim['attributes']:
                    nrm = _accessor(j, binary, prim['attributes']['NORMAL']) @ m[:3, :3].T
                    normals.append(nrm[idx].mean(axis=1))
                else:
                    normals.append(None)
        for c in node.get('children', []):
            walk(c, m, now_in)

    scene = j['scenes'][j.get('scene', 0)]
    for ni in scene['nodes']:
        walk(ni, np.eye(4), False)
    return tris, normals, has_lod0


def body_triangles(glb_path, aircraft_json):
    """Triangles (N x 3 x 3) in body axes and an outward normal per triangle (N x 3)."""
    spec = json.load(open(aircraft_json))
    vis = spec['visual']
    tris, normals, is_unit_lod = model_triangles(glb_path)
    t = np.concatenate(tris)
    vn = np.concatenate([n if n is not None else np.zeros((len(tt), 3)) for tt, n in zip(tris, normals)])
    if is_unit_lod or 'geometry' not in spec:
        # unitModels multi-LOD GLBs and target models are already scaled and placed in metres (x right, y up, -z forward).
        return _finish(t, vn, spec)
    yaw = np.radians(vis['yawDeg'])
    c, s = np.cos(yaw), np.sin(yaw)
    rot = np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]])  # three.js rotation about +y
    t = t @ rot.T
    vn = vn @ rot.T
    zmin, zmax = t[..., 2].min(), t[..., 2].max()
    scale = spec['geometry']['lengthM'] / (zmax - zmin)
    t = t * scale
    off = np.array([-(t[..., 0].min() + t[..., 0].max()) / 2, vis['topAboveCgM'] - t[..., 1].max(), -vis['noseToCgM'] - t[..., 2].min()])
    t = t + off
    return _finish(t, vn, spec)


def _finish(t, vn, spec):
    # Model axes (x right, y up, -z forward) to body axes (x forward, y right, z down).
    body = np.stack([-t[..., 2], t[..., 0], -t[..., 1]], axis=-1)
    vnb = np.stack([-vn[..., 2], vn[..., 0], -vn[..., 1]], axis=-1)
    e1 = body[:, 1] - body[:, 0]
    e2 = body[:, 2] - body[:, 0]
    n = np.cross(e1, e2)
    area2 = np.linalg.norm(n, axis=1)
    keep = area2 > 1e-12
    body, n, area2, vnb = body[keep], n[keep], area2[keep], vnb[keep]
    n = n / area2[:, None]
    # The model was made for looks, so its winding may not be consistent: where the file's own vertex normals disagree
    # with the winding, believe the vertex normals.
    has_vn = np.linalg.norm(vnb, axis=1) > 1e-6
    flip = has_vn & (np.einsum('ij,ij->i', n, vnb) < 0)
    n[flip] *= -1
    return body, n, area2 / 2, spec
