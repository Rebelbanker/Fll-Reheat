"""Convert a Sketchfab-style USDZ aircraft model into a GLB for the game, at real size and in the game's model axes.

    python3 tools/targets/usdz_to_glb.py <model.usdz> <out.glb> --length 46.2 [--drop-material Material_002] [--drop-mesh Circle_008_0]
                                         [--forward +z] [--preview shots/bear-model.png]

Model axes written (the same as the TSR-2's hull after hull.ts places it): x right, y up, -z forward, metres, origin at the middle of the
length and on the fuselage centre line. The model is scaled uniformly so its length (along the forward axis) matches --length.
Only base-colour textures are kept (no normal maps), so the file stays small; materials keep their metal/roughness numbers but are made less
mirror-like (a target is seen from far away). Needs usd-core (pip install usd-core), numpy and pillow.
"""
import io
import json
import struct
import sys
import zipfile

import numpy as np


def arg(name, default=None):
    return sys.argv[sys.argv.index(name) + 1] if name in sys.argv else default


def args(name):
    return [sys.argv[i + 1] for i, a in enumerate(sys.argv) if a == name]


def read_usdz(path, drop_materials, drop_meshes):
    from pxr import Usd, UsdGeom, UsdShade  # noqa: imported here so --help works without usd-core
    z = zipfile.ZipFile(path)
    tmp = "/tmp/usdz_to_glb"
    z.extractall(tmp)
    usdc = [n for n in z.namelist() if n.endswith((".usdc", ".usda", ".usd"))][0]
    stage = Usd.Stage.Open(f"{tmp}/{usdc}")
    mpu = UsdGeom.GetStageMetersPerUnit(stage) or 0.01
    xc = UsdGeom.XformCache()
    meta = stage.GetRootLayer().customLayerData
    mats = {}
    meshes = []
    for prim in stage.Traverse():
        if not prim.IsA(UsdGeom.Mesh):
            continue
        name = prim.GetName()
        mat = UsdShade.MaterialBindingAPI(prim).ComputeBoundMaterial()[0]
        mname = mat.GetPath().name if mat else "none"
        if name in drop_meshes or mname in drop_materials:
            continue
        if mname not in mats:
            mats[mname] = material_info(mat, tmp) if mat else {"color": [0.6, 0.6, 0.6], "texture": None, "metallic": 0.3, "roughness": 0.6, "opacity": 1.0}
        m = UsdGeom.Mesh(prim)
        pts = np.array(m.GetPointsAttr().Get(), dtype=np.float64)
        M = np.array(xc.GetLocalToWorldTransform(prim), dtype=np.float64)
        P = (np.c_[pts, np.ones(len(pts))] @ M)[:, :3] * mpu
        R = M[:3, :3]
        counts = np.array(m.GetFaceVertexCountsAttr().Get(), dtype=np.int64)
        idx = np.array(m.GetFaceVertexIndicesAttr().Get(), dtype=np.int64)
        pv = UsdGeom.PrimvarsAPI(prim)
        st = None
        st_interp = None
        for q in pv.GetPrimvars():
            if str(q.GetTypeName()).startswith(("texCoord2f", "float2")) or q.GetPrimvarName().startswith("st"):
                vals = q.ComputeFlattened()
                if vals is not None and len(vals) > 0:
                    st = np.array(vals, dtype=np.float64)
                    st_interp = q.GetInterpolation()
                    break
        nrm = m.GetNormalsAttr().Get()
        nrm = np.array(nrm, dtype=np.float64) @ R if nrm is not None and len(nrm) else None
        if nrm is not None:
            nrm /= np.maximum(np.linalg.norm(nrm, axis=1, keepdims=True), 1e-12)
        n_interp = m.GetNormalsInterpolation()
        # Unweld to face-vertex corners (handles vertex and faceVarying data alike), then fan-triangulate.
        corner_pos = P[idx]
        corner_st = None if st is None else (st[idx] if st_interp == "vertex" else st)
        corner_n = None if nrm is None else (nrm[idx] if n_interp == "vertex" else nrm if n_interp == "faceVarying" else None)
        tris = []
        start = 0
        for c in counts:
            for k in range(1, c - 1):
                tris.append((start, start + k, start + k + 1))
            start += c
        meshes.append({"name": name, "material": mname, "pos": corner_pos, "st": corner_st, "n": corner_n, "tris": np.array(tris, dtype=np.int64)})
    return meshes, mats, meta


def material_info(mat, root):
    from pxr import UsdShade
    info = {"color": [0.8, 0.8, 0.8], "texture": None, "metallic": 0.0, "roughness": 0.6, "opacity": 1.0}
    for p in mat.GetPrim().GetChildren():
        s = UsdShade.Shader(p)
        if not s or s.GetIdAttr().Get() != "UsdPreviewSurface":
            continue
        for i in s.GetInputs():
            n = i.GetBaseName()
            if n == "diffuseColor":
                if i.HasConnectedSource():
                    src = i.GetConnectedSources()[0][0].source.GetPrim()
                    f = UsdShade.Shader(src).GetInput("file").Get()
                    info["texture"] = f"{root}/{f.path}"
                else:
                    info["color"] = list(i.Get())
            elif n in ("metallic", "roughness", "opacity") and i.Get() is not None and not i.HasConnectedSource():
                info[n] = float(i.Get())
    return info


def place(meshes, length_m, forward):
    """Rotate so the model's forward axis becomes -z (x right, y up), scale to length, centre on the length and the fuselage line."""
    allp = np.vstack([m["pos"] for m in meshes])
    f = {"+z": 2, "-z": 2, "+x": 0, "-x": 0}[forward]
    sign = 1 if forward.startswith("+") else -1
    if f == 2:
        rot = np.diag([-1.0, 1.0, -1.0]) if sign > 0 else np.eye(3)  # +z forward: turn 180 degrees about y
    else:
        rot = np.array([[0, 0, sign], [0, 1, 0], [-sign, 0, 0]], dtype=float).T  # +x forward -> -z
    rp = allp @ rot.T
    s = length_m / (rp[:, 2].max() - rp[:, 2].min())
    zc = (rp[:, 2].max() + rp[:, 2].min()) / 2
    # Fuselage centre line: the middle of the body's height where it is widest across (near the middle of the length).
    mid = rp[np.abs(rp[:, 2] - zc) < 0.1 * (rp[:, 2].max() - rp[:, 2].min())]
    body = mid[np.abs(mid[:, 0]) < 0.06 * (rp[:, 0].max() - rp[:, 0].min())]
    yc = (body[:, 1].max() + body[:, 1].min()) / 2 if len(body) else 0.0
    for m in meshes:
        m["pos"] = (m["pos"] @ rot.T - np.array([0.0, yc, zc])) * s
        if m["n"] is not None:
            m["n"] = m["n"] @ rot.T
    return s


def face_normals(m):
    p = m["pos"]
    t = m["tris"]
    n = np.zeros_like(p)
    fn = np.cross(p[t[:, 1]] - p[t[:, 0]], p[t[:, 2]] - p[t[:, 0]])
    for k in range(3):
        np.add.at(n, t[:, k], fn)
    return n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)


def weld(m):
    """Merge corners that share position, normal and texture position (the unwelded corners from read_usdz triple the file size)."""
    n = m["n"] if m["n"] is not None else face_normals(m)
    cols = [np.round(m["pos"], 4), np.round(n, 3)]
    if m["st"] is not None:
        cols.append(np.round(m["st"], 5))
    key = np.hstack(cols)
    _, first, inv = np.unique(key, axis=0, return_index=True, return_inverse=True)
    m["pos"] = m["pos"][first]
    m["n"] = n[first]
    if m["st"] is not None:
        m["st"] = m["st"][first]
    m["tris"] = inv.reshape(-1)[m["tris"]]


def write_glb(meshes, mats, out, meta):
    bin_parts = []
    offset = 0
    views, accessors = [], []

    def add_view(data, target=None):
        nonlocal offset
        b = data.tobytes()
        pad = (-len(b)) % 4
        bin_parts.append(b + b"\0" * pad)
        v = {"buffer": 0, "byteOffset": offset, "byteLength": len(b)}
        if target:
            v["target"] = target
        views.append(v)
        offset += len(b) + pad
        return len(views) - 1

    def add_acc(arr, typ, comp, target=None, minmax=False):
        vi = add_view(arr, target)
        a = {"bufferView": vi, "componentType": comp, "count": int(arr.shape[0]), "type": typ}
        if minmax:
            a["min"] = arr.min(axis=0).tolist()
            a["max"] = arr.max(axis=0).tolist()
        accessors.append(a)
        return len(accessors) - 1

    images, textures, materials = [], [], []
    mat_index = {}
    for name, info in mats.items():
        m = {"name": name, "pbrMetallicRoughness": {"metallicFactor": min(info["metallic"], 0.5), "roughnessFactor": max(info["roughness"], 0.45)}}
        if info["texture"]:
            data = open(info["texture"], "rb").read()
            vi = add_view(np.frombuffer(data, dtype=np.uint8))
            images.append({"bufferView": vi, "mimeType": "image/jpeg"})
            textures.append({"source": len(images) - 1})
            m["pbrMetallicRoughness"]["baseColorTexture"] = {"index": len(textures) - 1}
        else:
            m["pbrMetallicRoughness"]["baseColorFactor"] = info["color"][:3] + [info["opacity"]]
        if info["opacity"] < 1:
            m["alphaMode"] = "BLEND"
            m["pbrMetallicRoughness"]["baseColorFactor"] = info["color"][:3] + [max(info["opacity"], 0.35)]
        materials.append(m)
        mat_index[name] = len(materials) - 1

    nodes, gl_meshes = [], []
    for m in meshes:
        weld(m)
        n = m["n"]
        attrs = {
            "POSITION": add_acc(m["pos"].astype(np.float32), "VEC3", 5126, 34962, True),
            "NORMAL": add_acc(n.astype(np.float32), "VEC3", 5126, 34962),
        }
        if m["st"] is not None:
            uv = m["st"].copy()
            uv[:, 1] = 1.0 - uv[:, 1]
            attrs["TEXCOORD_0"] = add_acc(uv.astype(np.float32), "VEC2", 5126, 34962)
        ind = add_acc(m["tris"].astype(np.uint32).reshape(-1), "SCALAR", 5125, 34963)
        gl_meshes.append({"name": m["name"], "primitives": [{"attributes": attrs, "indices": ind, "material": mat_index[m["material"]]}]})
        nodes.append({"name": m["name"], "mesh": len(gl_meshes) - 1})

    gltf = {
        "asset": {"version": "2.0", "generator": "full-reheat tools/targets/usdz_to_glb.py", "copyright": f"{meta.get('author', '')} {meta.get('copyright', '')}".strip(),
                  "extras": {k: str(v) for k, v in meta.items()}},
        "scene": 0, "scenes": [{"nodes": list(range(len(nodes)))}], "nodes": nodes, "meshes": gl_meshes, "materials": materials,
        "accessors": accessors, "bufferViews": views, "buffers": [{"byteLength": offset}],
    }
    if images:
        gltf["images"] = images
        gltf["textures"] = textures
        gltf["samplers"] = [{"magFilter": 9729, "minFilter": 9987, "wrapS": 10497, "wrapT": 10497}]
        for t in textures:
            t["sampler"] = 0
    js = json.dumps(gltf, separators=(",", ":")).encode()
    js += b" " * ((-len(js)) % 4)
    binb = b"".join(bin_parts)
    total = 12 + 8 + len(js) + 8 + len(binb)
    with open(out, "wb") as f:
        f.write(struct.pack("<III", 0x46546C67, 2, total))
        f.write(struct.pack("<II", len(js), 0x4E4F534A) + js)
        f.write(struct.pack("<II", len(binb), 0x004E4942) + binb)
    return total


def preview(meshes, out):
    """Flat-shaded pictures (side, top, front three-quarter) drawn with a painter's algorithm, to check the placing by eye."""
    from PIL import Image, ImageDraw
    tri = np.vstack([m["pos"][m["tris"]].reshape(-1, 3, 3) for m in meshes])
    views = [("side (nose left)", np.array([[0, 0, 1], [0, 1, 0], [-1, 0, 0]])), ("top (nose up)", np.array([[1, 0, 0], [0, 0, -1], [0, 1, 0]])),
             ("3/4 front", None)]
    W, H = 900, 520
    img = Image.new("RGB", (W * 3, H), (235, 238, 242))
    d = ImageDraw.Draw(img)
    light = np.array([0.3, 0.8, 0.5])
    light /= np.linalg.norm(light)
    for k, (label, M) in enumerate(views):
        if M is None:
            a, e = np.radians(35), np.radians(20)
            Ry = np.array([[np.cos(a), 0, np.sin(a)], [0, 1, 0], [-np.sin(a), 0, np.cos(a)]])
            Rx = np.array([[1, 0, 0], [0, np.cos(e), -np.sin(e)], [0, np.sin(e), np.cos(e)]])
            M = Rx @ Ry
        v = tri @ M.T
        ext = np.abs(v[..., :2]).max() * 1.08
        sc = min(W, H) / (2 * ext)
        fn = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
        fn /= np.maximum(np.linalg.norm(fn, axis=1, keepdims=True), 1e-12)
        shade = 0.35 + 0.65 * np.abs(fn @ light)
        order = np.argsort(v[:, :, 2].mean(axis=1))
        for i in order:
            pts = [(W * k + W / 2 + p[0] * sc, H / 2 - p[1] * sc) for p in v[i]]
            g = int(200 * shade[i])
            d.polygon(pts, fill=(g, g, g + 10))
        d.text((W * k + 10, 10), label, fill=(0, 0, 0))
    img.save(out)


def main():
    src, out = sys.argv[1], sys.argv[2]
    length = float(arg("--length", "0"))
    meshes, mats, meta = read_usdz(src, set(args("--drop-material")), set(args("--drop-mesh")))
    s = place(meshes, length, arg("--forward", "+z"))
    allp = np.vstack([m["pos"] for m in meshes])
    size = allp.max(axis=0) - allp.min(axis=0)
    total = write_glb(meshes, mats, out, meta)
    ntri = sum(len(m["tris"]) for m in meshes)
    print(f"{src} -> {out}: {len(meshes)} meshes, {ntri} triangles, scale x{s:.4f}, span {size[0]:.2f} m, height {size[1]:.2f} m, length {size[2]:.2f} m, {total/1e6:.2f} MB")
    print("bounds min", np.round(allp.min(axis=0), 2).tolist(), "max", np.round(allp.max(axis=0), 2).tolist())
    print("credit:", meta.get("author"), "|", meta.get("copyright"), "|", meta.get("url"))
    if arg("--preview"):
        preview(meshes, arg("--preview"))


if __name__ == "__main__":
    main()
