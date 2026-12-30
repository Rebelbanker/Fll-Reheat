"""Cuts a small copy of the world folder around one point, for a preview link that cannot carry the whole country.

    python3 tools/world/make_subset.py <world> <out> [--radius 40000] [--x -900] [--y 0]

Keeps every land tile whose nearest point is within the radius (metres, in the sim's local plane) of the centre (default: the
middle of the Keflavik runway) and rewrites index.js, ov.js, shore.js, roads.js and buildings.js to hold only those, and copies their
ground-cover files (lc/). The country-wide coarse height
grid (and the line-of-sight grid coarsemax.js, if present) is copied whole (it is a few MB), so the sim can still ask for a height anywhere; tiles outside the cut are simply not drawn.
"""
import json
import math
import os
import shutil
import struct
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import TILE_M, X0, Y1, read_blob, write_blob  # noqa: E402


def arg(name: str, default: float) -> float:
    return float(sys.argv[sys.argv.index(name) + 1]) if name in sys.argv else default


def main() -> None:
    world, out = sys.argv[1], sys.argv[2]
    radius, cx, cy = arg("--radius", 40000.0), arg("--x", -900.0), arg("--y", 0.0)

    index = json.loads(read_blob(f"{world}/index.js"))

    def dist(tx: int, ty: int) -> float:
        west, north = X0 + tx * TILE_M, Y1 - ty * TILE_M
        dx = max(west - cx, 0.0, cx - (west + TILE_M))
        dy = max(north - TILE_M - cy, 0.0, cy - north)
        return math.hypot(dx, dy)

    keep = {k: v for k, v in index["tiles"].items() if dist(*map(int, k.split("_"))) < radius}
    index["tiles"] = keep
    os.makedirs(out, exist_ok=True)
    for sub in ("h", "i", "lc"):
        shutil.rmtree(f"{out}/{sub}", ignore_errors=True)
        os.makedirs(f"{out}/{sub}")
    write_blob(f"{out}/index.js", "index", json.dumps(index, separators=(",", ":")).encode())
    shutil.copy(f"{world}/coarse.js", f"{out}/coarse.js")
    # The line-of-sight grid (W0, tools/world/build_los_grid.py) is country-wide too, and only a few MB.
    if os.path.exists(f"{world}/coarsemax.js"):
        shutil.copy(f"{world}/coarsemax.js", f"{out}/coarsemax.js")
    for k in keep:
        for sub, prefix in (("h", "h"), ("i", "i"), ("lc", "lc")):
            src = f"{world}/{sub}/{prefix}_{k}.js"
            if os.path.exists(src):
                shutil.copy(src, f"{out}/{sub}/{prefix}_{k}.js")

    # Overview photos, shoreline maps and roads share one layout: u32 header length, JSON header {"tiles": {"tx_ty": [offset, length]}},
    # then the blobs back to back.
    for name in ("ov", "shore", "roads"):
        if not os.path.exists(f"{world}/{name}.js"):
            continue
        raw = read_blob(f"{world}/{name}.js")
        hlen = struct.unpack_from("<I", raw, 0)[0]
        header = json.loads(raw[4 : 4 + hlen])["tiles"]
        body, new_header, at = [], {}, 0
        for k, (off, length) in header.items():
            if k in keep:
                body.append(raw[4 + hlen + off : 4 + hlen + off + length])
                new_header[k] = [at, length]
                at += length
        head = json.dumps({"tiles": new_header}, separators=(",", ":")).encode()
        write_blob(f"{out}/{name}.js", name, struct.pack("<I", len(head)) + head + b"".join(body))

    # Buildings: u32 count, then per tile u8 tx, u8 ty, u32 length, zlib bytes.
    raw = read_blob(f"{world}/buildings.js")
    count = struct.unpack_from("<I", raw, 0)[0]
    at, parts = 4, []
    for _ in range(count):
        tx, ty, length = struct.unpack_from("<BBI", raw, at)
        chunk = raw[at : at + 6 + length]
        at += 6 + length
        if f"{tx}_{ty}" in keep:
            parts.append(chunk)
    write_blob(f"{out}/buildings.js", "buildings", struct.pack("<I", len(parts)) + b"".join(parts))

    total = sum(os.path.getsize(os.path.join(d, f)) for d, _, fs in os.walk(out) for f in fs)
    print(f"{len(keep)} land tiles within {radius / 1000:.0f} km, {len(parts)} with buildings; {total / 1048576:.1f} MB in {out}")


if __name__ == "__main__":
    main()
