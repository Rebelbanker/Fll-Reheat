"""Converts the TSR-2 OBJ + textures supplied by Alex into one compact GLB the browser loads quickly.

  python3 tools/model/obj_to_glb.py Aircraft/TSR2/model content/aircraft/tsr2/tsr2.glb

What it does: welds the OBJ's separate position / uv / normal lists into one indexed mesh (OBJ stores them apart,
glTF wants one vertex = one of each), flips the uv origin (OBJ bottom-left, glTF top-left), and packs the
diffuse, normal and packed roughness-metal maps into a single file. Nothing is rotated or scaled here: orientation and
size are set in aircraft.json ("visual"), so they can be tuned without rebuilding the model.
Needs: numpy, pillow.
"""
import io
import json
import struct
import sys
from pathlib import Path

import numpy as np
from PIL import Image


def parse_obj(path: Path):
    pos, uv, nrm, corners = [], [], [], []
    with open(path) as fh:
        for line in fh:
            if line.startswith('v '):
                pos.append([float(t) for t in line.split()[1:4]])
            elif line.startswith('vt '):
                uv.append([float(t) for t in line.split()[1:3]])
            elif line.startswith('vn '):
                nrm.append([float(t) for t in line.split()[1:4]])
            elif line.startswith('f '):
                refs = line.split()[1:]
                idx = []
                for r in refs:
                    a = r.split('/')
                    idx.append((int(a[0]) - 1, int(a[1]) - 1 if len(a) > 1 and a[1] else -1, int(a[2]) - 1 if len(a) > 2 and a[2] else -1))
                for k in range(1, len(idx) - 1):  # fan-triangulate (this file is all triangles already)
                    corners.extend([idx[0], idx[k], idx[k + 1]])
    return np.array(pos, np.float32), np.array(uv, np.float32), np.array(nrm, np.float32), np.array(corners, np.int64)


def png_bytes(im: Image.Image) -> bytes:
    b = io.BytesIO()
    im.save(b, 'PNG', optimize=True)
    return b.getvalue()


def jpg_bytes(im: Image.Image, q=90) -> bytes:
    b = io.BytesIO()
    im.convert('RGB').save(b, 'JPEG', quality=q, subsampling=0, optimize=True)
    return b.getvalue()


def pad4(b: bytes, fill=b'\x00') -> bytes:
    return b + fill * ((4 - len(b) % 4) % 4)


def main(src_dir: Path, out: Path):
    pos, uv, nrm, corners = parse_obj(src_dir / 'base.obj')
    # One vertex per unique (position, uv, normal) triple.
    uniq, inverse = np.unique(corners, axis=0, return_inverse=True)
    inverse = inverse.reshape(-1)
    P = pos[uniq[:, 0]]
    T = uv[uniq[:, 1]] * np.array([1, -1], np.float32) + np.array([0, 1], np.float32)
    N = nrm[uniq[:, 2]]
    N /= np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-9)
    n_vert, n_idx = len(P), len(inverse)
    idx_dtype = np.uint16 if n_vert < 65535 else np.uint32
    idx = inverse.astype(idx_dtype)

    # Binary buffer: [indices][positions][normals][uvs][diffuse][pbr][normal map], each 4-byte aligned.
    parts, views = [], []

    def add(data: bytes, target=None):
        off = sum(len(p) for p in parts)
        parts.append(pad4(data))
        v = {'buffer': 0, 'byteOffset': off, 'byteLength': len(data)}
        if target:
            v['target'] = target
        views.append(v)
        return len(views) - 1

    v_idx = add(idx.tobytes(), 34963)
    v_pos = add(P.astype('<f4').tobytes(), 34962)
    v_nrm = add(N.astype('<f4').tobytes(), 34962)
    v_uv = add(T.astype('<f4').tobytes(), 34962)
    tex = src_dir
    v_dif = add(jpg_bytes(Image.open(tex / 'texture_diffuse.png')))
    v_pbr = add(png_bytes(Image.open(tex / 'texture_pbr.png').convert('RGB')))
    v_nor = add(png_bytes(Image.open(tex / 'texture_normal.png').convert('RGB')))

    gltf = {
        'asset': {'version': '2.0', 'generator': 'full-reheat tools/model/obj_to_glb.py'},
        'scene': 0,
        'scenes': [{'nodes': [0]}],
        'nodes': [{'mesh': 0, 'name': 'tsr2'}],
        'meshes': [{'name': 'tsr2', 'primitives': [{'attributes': {'POSITION': 1, 'NORMAL': 2, 'TEXCOORD_0': 3}, 'indices': 0, 'material': 0, 'mode': 4}]}],
        'materials': [{
            'name': 'tsr2',
            'pbrMetallicRoughness': {
                'baseColorTexture': {'index': 0},
                'metallicRoughnessTexture': {'index': 1},
                'metallicFactor': 1.0,
                'roughnessFactor': 1.0,
            },
            'normalTexture': {'index': 2},
        }],
        'textures': [{'source': 0, 'sampler': 0}, {'source': 1, 'sampler': 0}, {'source': 2, 'sampler': 0}],
        'samplers': [{'magFilter': 9729, 'minFilter': 9987, 'wrapS': 33071, 'wrapT': 33071}],
        'images': [
            {'bufferView': v_dif, 'mimeType': 'image/jpeg', 'name': 'diffuse'},
            {'bufferView': v_pbr, 'mimeType': 'image/png', 'name': 'roughness-metal'},
            {'bufferView': v_nor, 'mimeType': 'image/png', 'name': 'normal'},
        ],
        'accessors': [
            {'bufferView': v_idx, 'componentType': 5123 if idx_dtype == np.uint16 else 5125, 'count': n_idx, 'type': 'SCALAR'},
            {'bufferView': v_pos, 'componentType': 5126, 'count': n_vert, 'type': 'VEC3', 'min': P.min(0).tolist(), 'max': P.max(0).tolist()},
            {'bufferView': v_nrm, 'componentType': 5126, 'count': n_vert, 'type': 'VEC3'},
            {'bufferView': v_uv, 'componentType': 5126, 'count': n_vert, 'type': 'VEC2'},
        ],
        'bufferViews': views,
    }
    binary = b''.join(parts)
    gltf['buffers'] = [{'byteLength': len(binary)}]
    js = pad4(json.dumps(gltf, separators=(',', ':')).encode(), b' ')
    out.parent.mkdir(parents=True, exist_ok=True)
    with open(out, 'wb') as fh:
        total = 12 + 8 + len(js) + 8 + len(binary)
        fh.write(struct.pack('<4sII', b'glTF', 2, total))
        fh.write(struct.pack('<I4s', len(js), b'JSON')); fh.write(js)
        fh.write(struct.pack('<I4s', len(binary), b'BIN\x00')); fh.write(binary)
    print(f'{out}: {n_vert} vertices, {n_idx // 3} triangles, {total / 1e6:.2f} MB '
          f'(bbox x {P[:,0].min():.3f}..{P[:,0].max():.3f}, y {P[:,1].min():.3f}..{P[:,1].max():.3f}, z {P[:,2].min():.3f}..{P[:,2].max():.3f})')


if __name__ == '__main__':
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(Path(sys.argv[1]), Path(sys.argv[2]))
