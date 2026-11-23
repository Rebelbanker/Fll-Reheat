"""Convert a ThirdWire Strike Fighters 2 (.LOD v5) model + textures into a PBR .glb for sf2-modern.

Usage:
    python3 tools/model/lod_to_glb.py <in.lod> <out.glb> \
        --tex-dir <livery_dir> [--tex-dir <base_dir>] \
        [--length 17.76] [--tex-size 1024] [--normal-size 1024] \
        [--drop-node Chute_animation] [--drop-node afterburner_] ...

Converts SF2 DirectX coordinates (+X right, +Y forward, +Z up, row-vector node transforms)
into sf2-modern / glTF coordinates (+X right, +Y up, -Z forward, metres), centred on length
and fuselage symmetry plane. Embeds diffuse, tangent-space normal (*BM), specular->PBR
metallicRoughness (*SP), and RGBA alpha-blended canopy glass textures.
Pure Python standard library + Pillow (no numpy required).
"""
import argparse
import io
import json
import math
import os
import re
import struct
import sys
from PIL import Image


def mul_vec_mat(v, R):
    """DirectX row-vector multiply: v @ R where R is 9-tuple row-major 3x3."""
    x, y, z = v
    return (
        x * R[0] + y * R[3] + z * R[6],
        x * R[1] + y * R[4] + z * R[7],
        x * R[2] + y * R[5] + z * R[8],
    )


def mul_mat_mat(A, B):
    """Row-major 3x3 matrix multiply: A @ B."""
    return tuple(
        A[r * 3 + 0] * B[0 * 3 + c] + A[r * 3 + 1] * B[1 * 3 + c] + A[r * 3 + 2] * B[2 * 3 + c]
        for r in range(3)
        for c in range(3)
    )


def world_xform(nodes, idx):
    """Compute world (R, t) for node idx so p_world = p_local @ R + t."""
    R = (1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0)
    t = (0.0, 0.0, 0.0)
    cur = idx
    while cur != 65535 and cur < len(nodes):
        Rn = nodes[cur]["rot"]
        tn = nodes[cur]["pos"]
        R = mul_mat_mat(R, Rn)
        t = mul_vec_mat(t, Rn)
        t = (t[0] + tn[0], t[1] + tn[1], t[2] + tn[2])
        cur = nodes[cur]["parent"]
    return R, t


def normalize3(v):
    l = math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2])
    return (v[0] / l, v[1] / l, v[2] / l) if l > 1e-8 else (0.0, 1.0, 0.0)


def parse_lod(path):
    """Parse ThirdWire Strike Fighters LOD v5 (UTF-16LE) or LOD v1 (ASCII) files."""
    b = open(path, "rb").read()
    magic_u16 = b[:8].decode("utf-16le", errors="replace").rstrip("\0")
    if magic_u16 == "LOD":
        ver, _u1, _u2, _f1, _u3, n_nodes = struct.unpack_from("<IIIfII", b, 8)
        if ver != 5:
            raise ValueError(f"{path}: unsupported UTF-16LE LOD version {ver} (expected 5)")
        off = 32
        name_len = 128
        unicode_names = True
    else:
        # Legacy ThirdWire LOD v1 (ASCII 64-byte node names, 896-byte material blocks)
        n_nodes = struct.unpack_from("<I", b, 0)[0]
        if n_nodes == 0 or n_nodes > 5000:
            raise ValueError(f"{path}: unrecognized LOD format (first u32={n_nodes})")
        off = 4
        name_len = 64
        unicode_names = False

    tree = [struct.unpack_from("<HHHH", b, off + i * 8) for i in range(n_nodes)]
    off += n_nodes * 8

    nodes = []
    for i in range(n_nodes):
        raw_name = b[off : off + name_len]
        name = (raw_name.decode("utf-16le", errors="replace") if unicode_names else raw_name.decode("ascii", errors="replace")).split("\0", 1)[0]
        off += name_len
        flags, mat_idx = struct.unpack_from("<II", b, off)
        off += 8
        pos = struct.unpack_from("<3f", b, off)
        off += 12
        rot = struct.unpack_from("<9f", b, off)
        off += 36
        verts = None
        indices = None
        if flags & 1:
            _ua, _ub = struct.unpack_from("<HH", b, off)
            off += 4
            nv, ni = struct.unpack_from("<II", b, off)
            off += 8
            verts = [struct.unpack_from("<8f", b, off + k * 32) for k in range(nv)]
            off += nv * 32
            indices = struct.unpack_from(f"<{ni}H", b, off)
            off += ni * 2
        nodes.append({
            "id": i,
            "parent": tree[i][1],
            "name": name,
            "flags": flags,
            "mat": mat_idx,
            "pos": pos,
            "rot": rot,
            "verts": verts,
            "indices": indices,
        })

    n_mat = struct.unpack_from("<I", b, off)[0]
    off += 4
    materials = []
    if unicode_names:
        for m in range(n_mat):
            chunk = b[off : off + 4852]
            m_flags = struct.unpack_from("<I", chunk, 0)[0]
            c0 = struct.unpack_from("<4f", chunk, 4)
            def read_str(rel_off):
                if rel_off + 512 > len(chunk):
                    return ""
                s = chunk[rel_off : rel_off + 512].decode("utf-16le", errors="replace").split("\0", 1)[0]
                return s.strip() if re.match(r"^[A-Za-z0-9_.\- /\\]+\.[A-Za-z0-9]{2,4}$", s.strip()) else ""
            diffuse = read_str(68)
            bump = read_str(600)
            specular = read_str(1132)
            materials.append({
                "index": m,
                "flags": m_flags,
                "color": [max(0.0, min(1.0, c0[k])) for k in range(3)],
                "diffuse": diffuse,
                "bump": bump,
                "specular": specular,
            })
            off += 4852
    else:
        for m in range(n_mat):
            chunk = b[off : off + 896]
            m_flags = struct.unpack_from("<I", chunk, 0)[0]
            c0 = struct.unpack_from("<4f", chunk, 4)
            s = chunk[76:332].decode("ascii", errors="replace").split("\0", 1)[0].strip()
            diffuse = s if re.match(r"^[A-Za-z0-9_.\- /\\]+\.[A-Za-z0-9]{2,4}$", s) else ""
            materials.append({
                "index": m,
                "flags": m_flags,
                "color": [max(0.0, min(1.0, c0[k])) for k in range(3)],
                "diffuse": diffuse,
                "bump": "",
                "specular": "",
            })
            off += 896

    return nodes, materials

parse_lod_v5 = parse_lod


def find_texture(filename, tex_dirs):
    if not filename:
        return None
    target = filename.lower()
    stem = os.path.splitext(target)[0]
    for d in tex_dirs:
        if not os.path.isdir(d):
            continue
        direct = os.path.join(d, filename)
        if os.path.isfile(direct):
            return direct
        entries = os.listdir(d)
        for entry in entries:
            if entry.lower() == target:
                return os.path.join(d, entry)
        # SF2 automatically resolves .bmp <-> .jpg <-> .tga <-> .png by matching stem
        for ext in (".jpg", ".jpeg", ".png", ".tga", ".bmp"):
            for entry in entries:
                if entry.lower() == stem + ext:
                    return os.path.join(d, entry)
    return None


def encode_diffuse(path, max_size, is_alpha):
    im = Image.open(path)
    if is_alpha or im.mode in ("RGBA", "LA") or path.lower().endswith(".tga"):
        im = im.convert("RGBA")
        if max(im.size) > min(max_size, 512):
            im.thumbnail((min(max_size, 512), min(max_size, 512)), Image.Resampling.LANCZOS)
        buf = io.BytesIO()
        im.save(buf, format="PNG", optimize=True)
        return buf.getvalue(), "image/png", True
    im = im.convert("RGB")
    if max(im.size) > max_size:
        im.thumbnail((max_size, max_size), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    im.save(buf, format="JPEG", quality=88, optimize=True)
    return buf.getvalue(), "image/jpeg", False


def encode_normal(path, max_size, flip_y=True):
    im = Image.open(path).convert("RGB")
    if max(im.size) > max_size:
        im.thumbnail((max_size, max_size), Image.Resampling.LANCZOS)
    if flip_y:
        r, g, b = im.split()
        g = g.point(lambda v: 255 - v)
        im = Image.merge("RGB", (r, g, b))
    buf = io.BytesIO()
    im.save(buf, format="JPEG", quality=86, optimize=True)
    return buf.getvalue(), "image/jpeg"


def encode_metallic_roughness(spec_path, max_size, metallic_boost=0.0):
    """Build glTF metallicRoughness texture (G = roughness, B = metallic) from SF2 specular map."""
    im = Image.open(spec_path).convert("L")
    sz = min(max_size, 512)
    if max(im.size) > sz:
        im.thumbnail((sz, sz), Image.Resampling.LANCZOS)
    # R unused (255), G = roughness (higher spec -> smoother), B = metallic (bright spec metal panels -> metallic)
    r_ch = Image.new("L", im.size, 255)
    g_ch = im.point(lambda s: max(38, min(232, int(235 - s * 0.72))))
    b_ch = im.point(lambda s: max(18, min(225, int(max(0.0, (s / 255.0 - 0.30) * 1.18 + metallic_boost) * 255))))
    mr = Image.merge("RGB", (r_ch, g_ch, b_ch))
    buf = io.BytesIO()
    mr.save(buf, format="JPEG", quality=85, optimize=True)
    return buf.getvalue(), "image/jpeg"


def main():
    ap = argparse.ArgumentParser(description="Convert SF2 .LOD v5 to PBR .glb")
    ap.add_argument("input_lod")
    ap.add_argument("output_glb")
    ap.add_argument("--tex-dir", action="append", default=[], help="Texture search directory (first match wins)")
    ap.add_argument("--length", type=float, default=0.0, help="Target length along forward axis in metres (0 = keep LOD metres)")
    ap.add_argument("--tex-size", type=int, default=1024, help="Max diffuse texture size (px)")
    ap.add_argument("--normal-size", type=int, default=1024, help="Max normal map size (px, 0 to omit)")
    ap.add_argument("--drop-node", action="append", default=[], help="Drop node and subtree if name contains substring (case-insensitive)")
    ap.add_argument("--drop-exact", action="append", default=[], help="Drop node and subtree if name matches exactly (case-insensitive)")
    ap.add_argument("--animate-node", action="append", default=[], help="Export node subtree as a hinged glTF child node: role=ExactNodeName[:X|Y|Z]")
    ap.add_argument("--no-flip-normal-y", action="store_true", help="Do not invert green channel on SF2 bump/normal maps")
    ap.add_argument("--no-center", action="store_true", help="Preserve exact LOD origin (essential for 3D cockpits where 0,0,0 = pilot eye)")
    ap.add_argument("--center-y", action="store_true", help="Also center Y to bounding box midpoint (useful for symmetric weapons/pods)")
    ap.add_argument("--probe-node", action="append", default=[], help="Print centered glTF bounds for matching node names")
    args = ap.parse_args()

    nodes, materials = parse_lod(args.input_lod)
    drop_subs = [s.lower() for s in args.drop_node]
    drop_exact = {s.lower() for s in args.drop_exact}

    # Mark dropped subtrees
    dropped = set()
    def is_dropped(idx):
        cur = idx
        while cur != 65535 and cur < len(nodes):
            nm = nodes[cur]["name"].lower()
            if nm in drop_exact or any(sub in nm for sub in drop_subs):
                return True
            cur = nodes[cur]["parent"]
        return False

    for n in nodes:
        if is_dropped(n["id"]):
            dropped.add(n["id"])

    # Parse --animate-node role=ExactNodeName[:axis] specs
    anim_specs = {}  # lod_node_id -> {role, axis_key, name, pivot_gltf, axis_gltf, parent_anim_id}
    by_lower = {n["name"].lower(): n for n in nodes if n["id"] not in dropped}
    for spec_str in args.animate_node:
        if "=" not in spec_str:
            raise ValueError(f"Invalid --animate-node '{spec_str}', expected role=NodeName[:X|Y|Z]")
        role, rhs = spec_str.split("=", 1)
        if ":" in rhs:
            node_name, axis_key = rhs.rsplit(":", 1)
            axis_key = axis_key.upper()
        else:
            node_name, axis_key = rhs, "X"
        match = by_lower.get(node_name.lower())
        if not match:
            print(f"WARNING: --animate-node '{spec_str}' did not match any kept LOD node!", file=sys.stderr)
            continue
        R_w, t_w = world_xform(nodes, match["id"])
        pivot_gltf = (t_w[0], t_w[2], -t_w[1])
        row = 0 if axis_key == "X" else (1 if axis_key == "Y" else 2)
        raw_sf2_ax = (R_w[row * 3 + 0], R_w[row * 3 + 1], R_w[row * 3 + 2])
        ax = normalize3((raw_sf2_ax[0], raw_sf2_ax[2], -raw_sf2_ax[1]))
        # Canonicalize axis direction so runtime controls never have to guess mirrored left/right halves:
        #   X (pitch/flap/aileron/airbrake): prefer +X (or +Y if near-vertical like F-4J swept rudder)
        #   Y (roll/bay-door/fore-aft): prefer +Z (or +Y if vertical)
        #   Z (yaw/vertical fin): prefer +Y
        if axis_key == "X":
            if ax[0] < -1e-4 or (abs(ax[0]) <= 1e-4 and ax[1] < 0):
                ax = (-ax[0], -ax[1], -ax[2])
        elif axis_key == "Y":
            if ax[2] < -1e-4 or (abs(ax[2]) <= 1e-4 and ax[1] < 0):
                ax = (-ax[0], -ax[1], -ax[2])
        else:
            if ax[1] < -1e-4:
                ax = (-ax[0], -ax[1], -ax[2])
        anim_specs[match["id"]] = {
            "id": match["id"],
            "role": role,
            "axis_key": axis_key,
            "name": match["name"],
            "pivot_gltf": pivot_gltf,
            "axis_gltf": ax,
            "parent_anim_id": None,
        }

    # Resolve kinematic parent among animated nodes (e.g. Stick_Base01 -> Stick_Base, L_Aileron_Droop -> L_Aileron)
    for aid, info in anim_specs.items():
        cur = nodes[aid]["parent"]
        while cur != 65535 and cur < len(nodes):
            if cur in anim_specs:
                info["parent_anim_id"] = cur
                break
            cur = nodes[cur]["parent"]

    def owner_anim_id(idx):
        cur = idx
        while cur != 65535 and cur < len(nodes):
            if cur in anim_specs:
                return cur
            cur = nodes[cur]["parent"]
        return None

    # Transform all kept node vertices/normals into SF2 world space, then to glTF (+X right, +Y up, -Z forward).
    # Geometry is grouped by owner_key (None = static Airframe, or anim_node_id) -> lod_mat_idx -> vertex arrays.
    groups_by_mat = {None: {}}
    for aid in anim_specs:
        groups_by_mat[aid] = {}

    probe_pts = {}
    all_min = [1e9, 1e9, 1e9]
    all_max = [-1e9, -1e9, -1e9]
    kept_nodes = 0
    dropped_nodes = 0

    for n in nodes:
        if n["id"] in dropped:
            dropped_nodes += 1
            continue
        if not n["verts"] or not n["indices"]:
            continue
        kept_nodes += 1
        # Collect ancestor chain (child -> parent -> ... -> root)
        chain = []
        cur = n["id"]
        while cur != 65535 and cur < len(nodes):
            chain.append((nodes[cur]["rot"], nodes[cur]["pos"]))
            cur = nodes[cur]["parent"]

        owner = owner_anim_id(n["id"])
        mat_idx = n["mat"]
        bucket = groups_by_mat[owner].setdefault(mat_idx, {"pos": [], "nrm": [], "uv": [], "idx": []})
        base_v = len(bucket["pos"])

        node_glb_pts = []
        for vx, vy, vz, nx, ny, nz, u, v in n["verts"]:
            p = (vx, vy, vz)
            nm = (nx, ny, nz)
            for R, t in chain:
                p = mul_vec_mat(p, R)
                p = (p[0] + t[0], p[1] + t[1], p[2] + t[2])
                nm = mul_vec_mat(nm, R)
            nm = normalize3(nm)
            # SF2 (X right, Y forward, Z up) -> glTF (X right, Y up, -Z forward)
            gp = (p[0], p[2], -p[1])
            gn = (nm[0], nm[2], -nm[1])
            bucket["pos"].append(gp)
            bucket["nrm"].append(gn)
            bucket["uv"].append((u, v))
            for a in range(3):
                if gp[a] < all_min[a]: all_min[a] = gp[a]
                if gp[a] > all_max[a]: all_max[a] = gp[a]
            if args.probe_node and any(pr.lower() in n["name"].lower() for pr in args.probe_node):
                node_glb_pts.append(gp)

        if node_glb_pts:
            probe_pts[n["name"]] = node_glb_pts

        for idx in n["indices"]:
            bucket["idx"].append(base_v + idx)

    raw_len = all_max[2] - all_min[2]
    scale = (args.length / raw_len) if args.length > 0 else 1.0
    if args.no_center:
        cx = cy = cz = 0.0
    else:
        cx = 0.5 * (all_min[0] + all_max[0])
        cz = 0.5 * (all_min[2] + all_max[2])
        cy = 0.5 * (all_min[1] + all_max[1]) if args.center_y else 0.0

    # Apply centering + uniform scale; animated nodes store vertices relative to their scaled hinge pivot
    final_min = [1e9, 1e9, 1e9]
    final_max = [-1e9, -1e9, -1e9]
    total_v = 0
    total_t = 0
    used_lod_mats = set()

    for owner, by_mat in groups_by_mat.items():
        if owner is None:
            px = py = pz = 0.0
        else:
            piv = anim_specs[owner]["pivot_gltf"]
            px = (piv[0] - cx) * scale
            py = (piv[1] - cy) * scale
            pz = (piv[2] - cz) * scale
        for mat_idx, bucket in by_mat.items():
            used_lod_mats.add(mat_idx)
            scaled_pos = []
            for x, y, z in bucket["pos"]:
                wp = ((x - cx) * scale, (y - cy) * scale, (z - cz) * scale)
                for a in range(3):
                    if wp[a] < final_min[a]: final_min[a] = wp[a]
                    if wp[a] > final_max[a]: final_max[a] = wp[a]
                scaled_pos.append((wp[0] - px, wp[1] - py, wp[2] - pz))
            bucket["pos"] = scaled_pos
            total_v += len(scaled_pos)
            total_t += len(bucket["idx"]) // 3

    print(f"Kept {kept_nodes} mesh nodes (dropped {dropped_nodes}), {total_v:,} verts, {total_t:,} tris, {len(used_lod_mats)} materials, {len(anim_specs)} animated controls")
    print(f"Final bounds (m): X=[{final_min[0]:.3f}, {final_max[0]:.3f}] (span={final_max[0]-final_min[0]:.3f} m)  "
          f"Y=[{final_min[1]:.3f}, {final_max[1]:.3f}] (height={final_max[1]-final_min[1]:.3f} m)  "
          f"Z=[{final_min[2]:.3f}, {final_max[2]:.3f}] (len={final_max[2]-final_min[2]:.3f} m)")
    for aid, info in anim_specs.items():
        piv = info["pivot_gltf"]
        spiv = ((piv[0] - cx) * scale, (piv[1] - cy) * scale, (piv[2] - cz) * scale)
        tris_a = sum(len(b["idx"]) // 3 for b in groups_by_mat[aid].values())
        ax = info["axis_gltf"]
        print(f"  ctrl sf2_ctrl_{info['role']:18s} ({info['name']:20s}) tris={tris_a:4d} pivot=({spiv[0]:+.3f},{spiv[1]:+.3f},{spiv[2]:+.3f}) axis=({ax[0]:+.2f},{ax[1]:+.2f},{ax[2]:+.2f})")
    for pname, pts in probe_pts.items():
        spts = [((x - cx) * scale, (y - cy) * scale, (z - cz) * scale) for x, y, z in pts]
        avg = tuple(sum(p[a] for p in spts) / len(spts) for a in range(3))
        print(f"  probe {pname:26s} center=({avg[0]:+.3f}, {avg[1]:+.3f}, {avg[2]:+.3f})")

    # Build GLB binary blob & JSON
    bin_chunks = bytearray()
    buffer_views = []
    accessors = []
    images = []
    textures = []
    gltf_materials = []

    def add_view(data_bytes, target=None):
        pad = (4 - (len(bin_chunks) % 4)) % 4
        if pad:
            bin_chunks.extend(b"\x00" * pad)
        offset = len(bin_chunks)
        bin_chunks.extend(data_bytes)
        bv = {"buffer": 0, "byteOffset": offset, "byteLength": len(data_bytes)}
        if target is not None:
            bv["target"] = target
        idx = len(buffer_views)
        buffer_views.append(bv)
        return idx

    tex_cache = {}
    def add_image_tex(cache_key, data_bytes, mime):
        if cache_key in tex_cache:
            return tex_cache[cache_key]
        bv = add_view(data_bytes)
        img_idx = len(images)
        images.append({"bufferView": bv, "mimeType": mime})
        tex_idx = len(textures)
        textures.append({"sampler": 0, "source": img_idx})
        tex_cache[cache_key] = tex_idx
        return tex_idx

    mat_index_map = {}
    for lod_mat_idx in sorted(used_lod_mats):
        m = materials[lod_mat_idx] if lod_mat_idx < len(materials) else {"diffuse": "", "bump": "", "specular": "", "flags": 0}
        diff_path = find_texture(m["diffuse"], args.tex_dir)
        bump_path = find_texture(m["bump"], args.tex_dir) if args.normal_size > 0 else None
        spec_path = find_texture(m["specular"], args.tex_dir)

        is_glass = "glass" in m["diffuse"].lower() or "reflec" in m["diffuse"].lower() or m["diffuse"].lower().endswith(".tga")
        is_tail_metal = "tail" in m["diffuse"].lower() and lod_mat_idx in (5, 10)

        base_rgb = m.get("color") if not diff_path and m.get("color") else [1.0, 1.0, 1.0]
        pbr = {"baseColorFactor": [base_rgb[0], base_rgb[1], base_rgb[2], 1.0]}
        gmat = {"name": m["diffuse"] or f"mat_{lod_mat_idx}", "pbrMetallicRoughness": pbr}

        if diff_path:
            dbytes, dmime, has_alpha = encode_diffuse(diff_path, args.tex_size, is_glass)
            tidx = add_image_tex(("diff", diff_path, args.tex_size, is_glass), dbytes, dmime)
            pbr["baseColorTexture"] = {"index": tidx}
            if has_alpha or is_glass:
                gmat["alphaMode"] = "BLEND"
                gmat["doubleSided"] = True
                pbr["roughnessFactor"] = 0.06
                pbr["metallicFactor"] = 0.12
        if not is_glass:
            if spec_path:
                boost = 0.22 if is_tail_metal else 0.0
                mr_bytes, mr_mime = encode_metallic_roughness(spec_path, args.tex_size, metallic_boost=boost)
                mr_tidx = add_image_tex(("mr", spec_path, args.tex_size, boost), mr_bytes, mr_mime)
                pbr["metallicRoughnessTexture"] = {"index": mr_tidx}
                pbr["metallicFactor"] = 1.0
                pbr["roughnessFactor"] = 1.0
            else:
                pbr["metallicFactor"] = 0.25 if is_tail_metal else 0.10
                pbr["roughnessFactor"] = 0.45 if is_tail_metal else 0.62
            if bump_path:
                n_bytes, n_mime = encode_normal(bump_path, args.normal_size, flip_y=not args.no_flip_normal_y)
                n_tidx = add_image_tex(("nrm", bump_path, args.normal_size), n_bytes, n_mime)
                gmat["normalTexture"] = {"index": n_tidx, "scale": 0.85}

        mat_index_map[lod_mat_idx] = len(gltf_materials)
        gltf_materials.append(gmat)

    def build_primitives(by_mat):
        prims = []
        for lod_mat_idx in sorted(by_mat.keys()):
            bucket = by_mat[lod_mat_idx]
            pos = bucket["pos"]
            nrm = bucket["nrm"]
            uv = bucket["uv"]
            idxs = bucket["idx"]
            if not pos or not idxs:
                continue

            pmin = [min(p[a] for p in pos) for a in range(3)]
            pmax = [max(p[a] for p in pos) for a in range(3)]
            pos_bytes = b"".join(struct.pack("<3f", *p) for p in pos)
            nrm_bytes = b"".join(struct.pack("<3f", *n) for n in nrm)
            uv_bytes = b"".join(struct.pack("<2f", *t) for t in uv)

            bv_pos = add_view(pos_bytes, 34962)
            bv_nrm = add_view(nrm_bytes, 34962)
            bv_uv = add_view(uv_bytes, 34962)

            acc_pos = len(accessors)
            accessors.append({"bufferView": bv_pos, "componentType": 5126, "count": len(pos), "type": "VEC3", "min": pmin, "max": pmax})
            acc_nrm = len(accessors)
            accessors.append({"bufferView": bv_nrm, "componentType": 5126, "count": len(nrm), "type": "VEC3"})
            acc_uv = len(accessors)
            accessors.append({"bufferView": bv_uv, "componentType": 5126, "count": len(uv), "type": "VEC2"})

            if len(pos) > 65535:
                idx_bytes = struct.pack(f"<{len(idxs)}I", *idxs)
                comp_type = 5125
            else:
                idx_bytes = struct.pack(f"<{len(idxs)}H", *idxs)
                comp_type = 5123
            bv_idx = add_view(idx_bytes, 34963)
            acc_idx = len(accessors)
            accessors.append({"bufferView": bv_idx, "componentType": comp_type, "count": len(idxs), "type": "SCALAR"})

            prims.append({
                "attributes": {"POSITION": acc_pos, "NORMAL": acc_nrm, "TEXCOORD_0": acc_uv},
                "indices": acc_idx,
                "material": mat_index_map[lod_mat_idx],
            })
        return prims

    gltf_nodes = []
    gltf_meshes = []

    root_prims = build_primitives(groups_by_mat[None])
    gltf_meshes.append({"name": "Airframe", "primitives": root_prims})
    gltf_nodes.append({"name": "Airframe", "mesh": 0})

    anim_gltf_idx = {}
    for aid, info in anim_specs.items():
        node_idx = len(gltf_nodes)
        anim_gltf_idx[aid] = node_idx
        piv = info["pivot_gltf"]
        spiv = ((piv[0] - cx) * scale, (piv[1] - cy) * scale, (piv[2] - cz) * scale)
        p_aid = info["parent_anim_id"]
        if p_aid is not None:
            ppiv = anim_specs[p_aid]["pivot_gltf"]
            spp = ((ppiv[0] - cx) * scale, (ppiv[1] - cy) * scale, (ppiv[2] - cz) * scale)
            rel = [spiv[0] - spp[0], spiv[1] - spp[1], spiv[2] - spp[2]]
        else:
            rel = [spiv[0], spiv[1], spiv[2]]

        gnode = {
            "name": f"sf2_ctrl_{info['role']}",
            "translation": rel,
            "extras": {
                "sf2Control": info["role"],
                "axis": [round(info["axis_gltf"][0], 5), round(info["axis_gltf"][1], 5), round(info["axis_gltf"][2], 5)],
                "sourceNode": info["name"],
            },
        }
        prims = build_primitives(groups_by_mat[aid])
        if prims:
            mesh_idx = len(gltf_meshes)
            gltf_meshes.append({"name": f"sf2_ctrl_{info['role']}", "primitives": prims})
            gnode["mesh"] = mesh_idx
        gltf_nodes.append(gnode)

    # Wire parent -> children relationships in glTF
    for aid, info in anim_specs.items():
        parent_gidx = anim_gltf_idx[info["parent_anim_id"]] if info["parent_anim_id"] is not None else 0
        gltf_nodes[parent_gidx].setdefault("children", []).append(anim_gltf_idx[aid])

    pad = (4 - (len(bin_chunks) % 4)) % 4
    if pad:
        bin_chunks.extend(b"\x00" * pad)

    gltf = {
        "asset": {"version": "2.0", "generator": "sf2-modern lod_to_glb.py"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": gltf_nodes,
        "meshes": gltf_meshes,
        "materials": gltf_materials,
        "samplers": [{"magFilter": 9729, "minFilter": 9987, "wrapS": 10497, "wrapT": 10497}],
        "textures": textures,
        "images": images,
        "accessors": accessors,
        "bufferViews": buffer_views,
        "buffers": [{"byteLength": len(bin_chunks)}],
    }

    json_bytes = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    jpad = (4 - (len(json_bytes) % 4)) % 4
    if jpad:
        json_bytes += b" " * jpad

    total_len = 12 + 8 + len(json_bytes) + 8 + len(bin_chunks)
    os.makedirs(os.path.dirname(os.path.abspath(args.output_glb)), exist_ok=True)
    with open(args.output_glb, "wb") as f:
        f.write(struct.pack("<III", 0x46546C67, 2, total_len))
        f.write(struct.pack("<II", len(json_bytes), 0x4E4F534A))
        f.write(json_bytes)
        f.write(struct.pack("<II", len(bin_chunks), 0x004E4942))
        f.write(bin_chunks)

    print(f"Wrote {args.output_glb} ({total_len / (1024*1024):.2f} MB)")


if __name__ == "__main__":
    main()
